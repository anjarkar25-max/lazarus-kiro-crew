import { useAppApi, useAppEvents, useAppInfo, useChatLauncher, useNotify } from "@kirocrew/app-sdk";
import { Badge, Btn, Card, CardTitle, EmptyState, Input, PageHeader, StatCard } from "@kirocrew/app-sdk/ui";
import { Activity, CalendarClock, ChevronDown, ChevronRight, Download, Send, ShieldCheck, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_STUDIO_URL,
  SARIF_EXAMPLES,
  SARIF_FILE,
  StudioError,
  auditSarif,
  checkStudio,
  compareNaive,
  groupFindings,
  handoffOf,
  isFlatSchema,
  normalizeStudioUrl,
  perfLabel,
  perfParity,
  sarifFileText,
  studioLabLink,
  testTamper,
  verifyCertificate,
  verifySpecimen,
  type CertificateVerdict,
  type Extra,
  type FindingSeverity,
  type FlatSchema,
  type HandoffStage,
  type NaiveComparison,
  type PerfParity,
  type SarifAudit,
  type SarifFinding,
  type StageStatus,
  type StudioHealth,
  type TamperTest,
  type VerifyReport,
  type VerifyStep,
} from "./lazarus-client.js";
import { SPECIMENS } from "./specimens.js";

const APP = "lazarus-crew";
const CONFIG_PATH = `/api/apps/${APP}/config`;
const CRON_NAME = "nightly-legacy-audit";
const CRON_EXPR = "0 3 * * 1-5";

const AGENTS = [
  { name: "lazarus-archaeologist", role: "Scans legacy CommonJS / ES5, maps require('./...') graphs, flags | 0 and prototype risks." },
  { name: "lazarus-necromancer", role: "Modernizes to ES2022 + strict TypeScript; accepts only tsc --strict: 0 errors; rolls back on counterexamples." },
  { name: "lazarus-exorcist", role: "Enforces exact Object.is parity (-0, NaN, 32-bit overflow) and mutation kill strength before PR export." },
] as const;
const SKILLS = [
  { name: "resurrect-repo", triggers: "resurrect, legacy, commonjs, es5, modernize" },
  { name: "prove-parity-and-mutants", triggers: "parity, mutation, exorcist, fuzz, tsc" },
] as const;

interface AppConfig {
  lazarusStudioUrl: string;
  targetLegacyDir: string;
}
const DEFAULT_CONFIG: AppConfig = { lazarusStudioUrl: DEFAULT_STUDIO_URL, targetLegacyDir: "./src" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The config endpoint's body shape is not documented; accept the config object itself or `{ config: {...} }`. */
function readConfig(data: unknown): AppConfig {
  const src = isRecord(data) && isRecord(data["config"]) ? data["config"] : data;
  if (!isRecord(src)) return DEFAULT_CONFIG;
  return {
    lazarusStudioUrl: typeof src["lazarusStudioUrl"] === "string" && src["lazarusStudioUrl"] !== "" ? src["lazarusStudioUrl"] : DEFAULT_CONFIG.lazarusStudioUrl,
    targetLegacyDir: typeof src["targetLegacyDir"] === "string" && src["targetLegacyDir"] !== "" ? src["targetLegacyDir"] : DEFAULT_CONFIG.targetLegacyDir,
  };
}

interface CronView {
  readonly found: boolean;
  readonly paused: boolean;
  readonly schedule: string;
  readonly nextRun?: string;
}
/** Finds this app's audit cron in GET /api/crons (an array, or an object holding one). */
function readCron(data: unknown): CronView {
  const list = Array.isArray(data) ? data : isRecord(data) ? (Object.values(data).find(Array.isArray) ?? []) : [];
  const job = (list as unknown[]).find((j) => isRecord(j) && typeof j["name"] === "string" && j["name"].includes(CRON_NAME));
  if (!isRecord(job)) return { found: false, paused: true, schedule: CRON_EXPR };
  const paused = job["enabled"] === false || job["paused"] === true || job["status"] === "paused";
  const next = job["next_run"] ?? job["nextRun"];
  return { found: true, paused, schedule: typeof job["cron_expr"] === "string" ? job["cron_expr"] : CRON_EXPR, ...(typeof next === "string" ? { nextRun: next } : {}) };
}

type Load<T> = { readonly state: "loading" } | { readonly state: "ok"; readonly value: T } | { readonly state: "error"; readonly error: string };

const IDLE = { state: "idle" } as const;
const STEP_LABEL: Record<VerifyStep, string> = { scan: "Scanning (POST /api/scan)", resurrect: "Resurrecting + fuzzing (POST /api/resurrect)", audit: "Mutation audit (POST /api/mutation-audit)", done: "Done" };

export default function LazarusCrewPage() {
  const api = useAppApi();
  const info = useAppInfo();
  const notify = useNotify();
  const launch = useChatLauncher();

  const [status, setStatus] = useState<Load<Record<string, unknown>>>({ state: "loading" });
  const [cron, setCron] = useState<Load<CronView>>({ state: "loading" });
  const [health, setHealth] = useState<StudioHealth | null>(null);
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [draft, setDraft] = useState<AppConfig>(DEFAULT_CONFIG);
  const [configNote, setConfigNote] = useState("");
  const [notifications, setNotifications] = useState(0);
  const [sessionEvents, setSessionEvents] = useState(0);

  const [name, setName] = useState<string>(SPECIMENS[0]?.name ?? "");
  const [code, setCode] = useState<string>(SPECIMENS[0]?.code ?? "");
  const [step, setStep] = useState<VerifyStep | null>(null);
  const [schema, setSchema] = useState<FlatSchema | undefined>(SPECIMENS[0]?.schema);
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [verifyError, setVerifyError] = useState<string>("");
  const [naive, setNaive] = useState<Extra<NaiveComparison>>(IDLE);
  const [cert, setCert] = useState<Extra<CertificateVerdict>>(IDLE);
  const [tamper, setTamper] = useState<Extra<TamperTest>>(IDLE);
  const [perf, setPerf] = useState<Extra<PerfParity>>(IDLE);
  const [started, setStarted] = useState(false);
  const [reached, setReached] = useState<VerifyStep | null>(null);
  const [sarifOpen, setSarifOpen] = useState(false);
  const [sarifSource, setSarifSource] = useState<string>("specimen");
  const [sarif, setSarif] = useState<Extra<SarifAudit>>(IDLE);
  const sarifRef = useRef<AbortController | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const extrasRef = useRef<AbortController | null>(null);

  useAppEvents("notification", () => setNotifications((n) => n + 1));
  useAppEvents("slots", () => setSessionEvents((n) => n + 1));

  // The SDK does not document whether useAppApi() returns a stable object, so effects read it through a ref and the
  // initial load runs exactly once (depending on `api` would refetch on every render if it is not memoized).
  const apiRef = useRef(api);
  apiRef.current = api;
  const healthSeq = useRef(0);

  const refreshHealth = useCallback((url: string) => {
    const mine = ++healthSeq.current;
    setHealth(null);
    void checkStudio(url).then((h) => {
      if (mine === healthSeq.current) setHealth(h);
    });
  }, []);

  useEffect(() => {
    let live = true;
    const client = apiRef.current;
    client.get("/api/status").then(
      (v) => live && setStatus({ state: "ok", value: isRecord(v) ? v : {} }),
      (e: unknown) => live && setStatus({ state: "error", error: errorText(e) })
    );
    client.get("/api/crons").then(
      (v) => live && setCron({ state: "ok", value: readCron(v) }),
      (e: unknown) => live && setCron({ state: "error", error: errorText(e) })
    );
    client.get(CONFIG_PATH).then(
      (v) => {
        if (!live) return;
        const c = readConfig(v);
        setConfig(c);
        setDraft(c);
        refreshHealth(c.lazarusStudioUrl);
      },
      () => live && refreshHealth(DEFAULT_CONFIG.lazarusStudioUrl)
    );
    return () => {
      live = false;
      healthSeq.current++;
      abortRef.current?.abort();
      extrasRef.current?.abort();
      sarifRef.current?.abort();
    };
  }, [refreshHealth]);

  async function saveConfig(): Promise<void> {
    let url: string;
    try {
      url = normalizeStudioUrl(draft.lazarusStudioUrl);
    } catch (err: unknown) {
      setConfigNote(errorText(err));
      return;
    }
    const dir = draft.targetLegacyDir.trim() || "./src";
    if (dir.startsWith("/") || /^[A-Za-z]:/.test(dir) || dir.split(/[\\/]/).includes("..")) {
      setConfigNote("targetLegacyDir must be a relative path inside the project (no .. segments).");
      return;
    }
    const next = { lazarusStudioUrl: url, targetLegacyDir: dir };
    try {
      await apiRef.current.put(CONFIG_PATH, next);
      setConfig(next);
      setDraft(next);
      setConfigNote("Saved.");
      notify("Lazarus Crew settings saved");
      refreshHealth(url);
    } catch (err: unknown) {
      setConfigNote("Could not save: " + errorText(err));
    }
  }

  function pickSpecimen(id: string): void {
    const s = SPECIMENS.find((x) => x.id === id);
    if (!s) return;
    setName(s.name);
    setCode(s.code);
    setSchema(s.schema);
    resetResults();
  }
  function resetResults(): void {
    extrasRef.current?.abort();
    setReport(null);
    setVerifyError("");
    setNaive(IDLE);
    setPerf(IDLE);
    setCert(IDLE);
    setTamper(IDLE);
    setStarted(false);
    setReached(null);
  }
  /** Naive AI trap and Ed25519 verification: separate Studio calls that follow a successful verification. */
  async function runExtras(r: VerifyReport, url: string): Promise<void> {
    extrasRef.current?.abort();
    const ctl = new AbortController();
    extrasRef.current = ctl;
    const specimen = { name, code, ...(schema !== undefined ? { schema } : {}) };
    const live = (): boolean => !ctl.signal.aborted;
    if (r.asyncCallback === true) setNaive({ state: "skipped", reason: "Error-first callback specimen: the Naive AI comparison covers synchronous specimens." });
    else {
      setNaive({ state: "running" });
      try {
        const value = await compareNaive(url, specimen, { signal: ctl.signal });
        if (live()) setNaive({ state: "ok", value });
      } catch (err: unknown) {
        if (live()) setNaive({ state: "error", error: errorText(err) });
      }
    }
    if (r.asyncCallback === true) setPerf({ state: "skipped", reason: "Error-first callback and Promise-chain specimens settle asynchronously: Performance Parity covers synchronous specimens." });
    else {
      setPerf({ state: "running" });
      try {
        const value = await perfParity(url, { legacyCode: code, modernCode: r.modernCode, ...(isFlatSchema(r.schema) ? { schema: r.schema } : {}) }, { signal: ctl.signal });
        if (live()) setPerf({ state: "ok", value });
      } catch (err: unknown) {
        if (live()) setPerf({ state: "error", error: errorText(err) });
      }
    }
    if (r.certificate === undefined) {
      if (live()) setCert({ state: "skipped", reason: "This Studio sent no Ed25519 signature (it predates Lazarus V13), so the certificate cannot be verified." });
      return;
    }
    if (live()) setCert({ state: "running" });
    try {
      const value = await verifyCertificate(url, { signature: r.certificate, resurrectedCode: r.modernCode, legacyCode: code }, { signal: ctl.signal });
      if (live()) setCert({ state: "ok", value });
    } catch (err: unknown) {
      if (live()) setCert({ state: "error", error: errorText(err) });
    }
  }
  async function runTamper(): Promise<void> {
    if (report === null || report.certificate === undefined) return;
    const ctl = new AbortController();
    extrasRef.current?.abort();
    extrasRef.current = ctl;
    setTamper({ state: "running" });
    try {
      const value = await testTamper(config.lazarusStudioUrl, report.certificate, report.modernCode, { signal: ctl.signal });
      if (!ctl.signal.aborted) setTamper({ state: "ok", value });
    } catch (err: unknown) {
      if (!ctl.signal.aborted) setTamper({ state: "error", error: errorText(err) });
    }
  }

  function dispatch(agent: "lazarus-archaeologist" | "lazarus-necromancer"): void {
    if (code.trim() === "") {
      setVerifyError("Paste a legacy snippet or pick a built-in specimen first.");
      return;
    }
    const message =
      agent === "lazarus-archaeologist"
        ? `Scan this legacy specimen "${name || "specimen"}" for risky patterns (| 0, prototypes, var, require) and suggest a fuzz schema, then hand it to lazarus-necromancer:\n\n\`\`\`js\n${code}\n\`\`\``
        : `Resurrect this legacy specimen "${name || "specimen"}" with Lazarus (resurrect-repo skill). Prove exact Object.is parity and report tsc --strict:\n\n\`\`\`js\n${code}\n\`\`\``;
    launch({ agent, message });
  }

  async function verify(): Promise<void> {
    abortRef.current?.abort();
    const ctl = new AbortController();
    abortRef.current = ctl;
    resetResults();
    setStarted(true);
    try {
      const r = await verifySpecimen(
        config.lazarusStudioUrl,
        { name, code, ...(schema !== undefined ? { schema } : {}) },
        {
          signal: ctl.signal,
          onStep: (s) => {
            setStep(s);
            setReached(s);
          },
        }
      );
      if (ctl.signal.aborted) return;
      setReport(r);
      notify(r.success ? `Parity proven for ${r.name}` : `Parity NOT proven for ${r.name}`);
      if (r.success) void runExtras(r, config.lazarusStudioUrl);
    } catch (err: unknown) {
      if (ctl.signal.aborted && !(err instanceof StudioError && err.kind === "timeout")) return;
      setVerifyError(errorText(err));
    } finally {
      if (abortRef.current === ctl) {
        abortRef.current = null;
        setStep(null);
      }
    }
  }

  async function runSarif(): Promise<void> {
    sarifRef.current?.abort();
    const ctl = new AbortController();
    sarifRef.current = ctl;
    setSarif({ state: "running" });
    try {
      const value = await auditSarif(config.lazarusStudioUrl, sarifSource === "specimen" ? { code } : { example: sarifSource }, { signal: ctl.signal });
      if (!ctl.signal.aborted) setSarif({ state: "ok", value });
    } catch (err: unknown) {
      if (!ctl.signal.aborted) setSarif({ state: "error", error: errorText(err) });
    }
  }

  const busy = step !== null;
  const stages = handoffOf({ started, busy, reached, error: verifyError, report, naive, perf, cert, tamper });
  const link = studioLabLink(config.lazarusStudioUrl, { name, code });
  const statusValue = status.state === "loading" ? "..." : status.state === "error" ? "Unavailable" : "Online";
  const statusDetail =
    status.state === "ok"
      ? [typeof status.value["version"] === "string" ? `v${status.value["version"]}` : "", typeof status.value["provider"] === "string" ? status.value["provider"] : ""].filter(Boolean).join(" · ")
      : status.state === "error"
        ? status.error
        : "";
  const cronValue = cron.state === "loading" ? "..." : cron.state === "error" ? "Unavailable" : !cron.value.found ? "Not registered" : cron.value.paused ? "Paused" : "Active";
  const engineValue = health === null ? "Checking..." : health.state === "online" ? "Connected" : health.state === "reachable-no-cors" ? "Reachable" : "Offline";

  return (
    <>
      <PageHeader title="Lazarus Resurrection Crew" subtitle={`Legacy ES5 / CommonJS → ES2022 + strict TypeScript with exact Object.is parity · ${info.name} v${info.version}`} />
      <div className="px-6 pb-8 overflow-y-auto flex-1 min-h-0">
        <div className="grid gap-3.5 grid-cols-[repeat(auto-fit,minmax(180px,1fr))] mb-6">
          <StatCard label="Crew status" value={statusValue} accent={status.state === "ok"} />
          <StatCard label="Nightly legacy audit" value={cronValue} accent={cron.state === "ok" && cron.value.found && !cron.value.paused} />
          <StatCard label="Lazarus Engine" value={engineValue} accent={health?.state === "online"} />
          <StatCard label="Notifications · session events" value={`${notifications} · ${sessionEvents}`} />
        </div>
        <p className="text-xs text-muted mb-6">
          {statusDetail ? `Crew: ${statusDetail}. ` : ""}
          {health?.state === "online" && `Engine: ${health.service} at ${config.lazarusStudioUrl} answered in ${health.ms} ms. `}
          {health?.state === "reachable-no-cors" &&
            `Engine: ${config.lazarusStudioUrl} answered, but it sends no CORS headers, so the browser blocks live verification from this page. Dispatch to an agent or open the specimen in the Studio instead. `}
          {health?.state === "offline" && `Engine: ${health.error} `}
        </p>

        <Card className="mb-6">
          <CardTitle>
            <Zap size={16} className="inline mr-2" />
            Quick Legacy Resurrection Launcher
          </CardTitle>
          <div className="flex flex-wrap gap-2 items-center mb-3">
            {SPECIMENS.map((s) => (
              <Btn key={s.id} onClick={() => pickSpecimen(s.id)} title={s.note} disabled={busy}>
                {s.label}
              </Btn>
            ))}
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Specimen name" aria-label="Specimen name" />
          </div>
          <textarea
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setSchema(undefined);
              resetResults();
            }}
            spellCheck={false}
            rows={6}
            aria-label="Legacy JavaScript"
            placeholder="Paste a legacy ES5 / CommonJS snippet, e.g. var half = (n / 2) | 0; half;"
            className="w-full font-mono text-xs rounded-md border border-border bg-transparent p-3 mb-3"
          />
          <div className="flex flex-wrap gap-2 items-center">
            <Btn onClick={() => dispatch("lazarus-archaeologist")} disabled={busy}>
              <Send size={14} className="inline mr-1" />
              Dispatch to Archaeologist
            </Btn>
            <Btn onClick={() => dispatch("lazarus-necromancer")} disabled={busy}>
              <Send size={14} className="inline mr-1" />
              Dispatch to Necromancer
            </Btn>
            <Btn onClick={() => void verify()} disabled={busy || code.trim() === ""}>
              <ShieldCheck size={14} className="inline mr-1" />
              Verify live on Lazarus Studio
            </Btn>
            {busy && <Btn onClick={() => abortRef.current?.abort()}>Cancel</Btn>}
            {link !== undefined && (
              <a href={link} target="_blank" rel="noopener noreferrer" className="text-xs underline">
                Open in Lazarus Studio
              </a>
            )}
          </div>
          {busy && step !== null && (
            <p className="text-xs text-muted mt-3" role="status">
              <Activity size={12} className="inline mr-1" />
              {STEP_LABEL[step]}...
            </p>
          )}
          {verifyError !== "" && (
            <p className="text-xs mt-3" role="alert" style={{ color: "#ef4444" }}>
              {verifyError}
            </p>
          )}
          {started && <HandoffBar stages={stages} />}
          {report !== null && <VerifyResult report={report} naive={naive} perf={perf} cert={cert} tamper={tamper} onTamper={() => void runTamper()} />}
        </Card>

        <Card className="mb-6">
          <CardTitle>
            <Btn onClick={() => setSarifOpen((o) => !o)} aria-expanded={sarifOpen} aria-controls="sarif-panel">
              {sarifOpen ? <ChevronDown size={14} className="inline mr-1" /> : <ChevronRight size={14} className="inline mr-1" />}
              SARIF 2.1.0 Risk Audit
            </Btn>
          </CardTitle>
          {sarifOpen && <SarifPanel id="sarif-panel" source={sarifSource} onSource={setSarifSource} audit={sarif} onRun={() => void runSarif()} />}
        </Card>

        <div className="grid gap-3.5 grid-cols-[repeat(auto-fit,minmax(320px,1fr))]">
          <Card>
            <CardTitle>Crew roster</CardTitle>
            <ul className="text-sm space-y-2 mb-4">
              {AGENTS.map((a) => (
                <li key={a.name}>
                  <Badge>{a.name}</Badge> <span className="text-muted">{a.role}</span>
                </li>
              ))}
            </ul>
            <CardTitle>Skills</CardTitle>
            <ul className="text-sm space-y-2">
              {SKILLS.map((s) => (
                <li key={s.name}>
                  <Badge>{s.name}</Badge> <span className="text-muted">triggers: {s.triggers}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <CardTitle>
              <CalendarClock size={16} className="inline mr-2" />
              Nightly legacy audit
            </CardTitle>
            {cron.state === "error" ? (
              <EmptyState title="Cron list unavailable" description={cron.error} />
            ) : (
              <div className="text-sm space-y-2 mb-4">
                <div>
                  <Badge>{CRON_NAME}</Badge> <Badge>{cron.state === "ok" ? cron.value.schedule : CRON_EXPR}</Badge>{" "}
                  <Badge>{cron.state === "ok" && cron.value.found && !cron.value.paused ? "active" : "paused"}</Badge>
                </div>
                <p className="text-muted">
                  Weekdays at 03:00, run by lazarus-archaeologist. Read-only: it reports risky files and never changes code. It ships paused; resume it
                  in Crew's cron list once the settings below are right.
                  {cron.state === "ok" && cron.value.nextRun ? ` Next run: ${cron.value.nextRun}.` : ""}
                </p>
              </div>
            )}
            <CardTitle>Settings</CardTitle>
            <div className="space-y-2 text-sm">
              <label className="block">
                <span className="text-muted text-xs">Lazarus Studio URL</span>
                <Input value={draft.lazarusStudioUrl} onChange={(e) => setDraft({ ...draft, lazarusStudioUrl: e.target.value })} aria-label="Lazarus Studio URL" />
              </label>
              <label className="block">
                <span className="text-muted text-xs">Target legacy folder</span>
                <Input value={draft.targetLegacyDir} onChange={(e) => setDraft({ ...draft, targetLegacyDir: e.target.value })} aria-label="Target legacy folder" />
              </label>
              <div className="flex gap-2 items-center">
                <Btn onClick={() => void saveConfig()}>Save settings</Btn>
                {configNote !== "" && <span className="text-xs text-muted">{configNote}</span>}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

const RED = { color: "#ef4444" } as const;
const GREEN = { color: "#10b981" } as const;
const DOT = "\u00b7";
/** The Studio's own wording for a Naive AI counterexample, as text only. */
function NaiveTrap({ naive }: { naive: Extra<NaiveComparison> }) {
  if (naive.state === "idle") return null;
  if (naive.state === "running") return <p className="text-xs text-muted">Naive AI trap (POST /api/compare-naive)...</p>;
  if (naive.state === "skipped") return <p className="text-muted text-xs">{naive.reason}</p>;
  if (naive.state === "error") return <p className="text-xs" style={RED}>Naive AI comparison unavailable: {naive.error}</p>;
  const n = naive.value;
  return (
    <div className="text-xs space-y-1" data-testid="naive-trap">
      <div className="flex flex-wrap gap-2">
        <Badge>{n.trap ? "NAIVE AI TRAP CAUGHT" : "No trap over the fuzzed domain"}</Badge>
        <Badge>{n.totalRuns} exact Object.is runs</Badge>
        {n.rewrites.map((w) => (
          <Badge key={w.rule} title={w.why}>
            {w.rule}
          </Badge>
        ))}
      </div>
      {n.trap ? (
        <div style={RED}>
          <div>Counterexample: {n.counterexample.input}</div>
          <div>
            Legacy: {n.counterexample.legacyOutput} {DOT} Naive AI: {n.counterexample.naiveOutput} {DOT} Lazarus keeps the legacy result
          </div>
          {n.counterexample.reason !== "" && <div>{n.counterexample.reason}</div>}
        </div>
      ) : (
        <p className="text-muted">{n.note}</p>
      )}
    </div>
  );
}
function PerfParityBlock({ perf }: { perf: Extra<PerfParity> }) {
  if (perf.state === "idle") return null;
  if (perf.state === "running") return <p className="text-xs text-muted">Performance Parity (POST /api/perf-parity)...</p>;
  if (perf.state === "skipped") return <p className="text-muted text-xs">Performance Parity not run: {perf.reason}</p>;
  if (perf.state === "error") return <p className="text-xs" style={RED}>Performance Parity unavailable: {perf.error}</p>;
  const p = perf.value;
  if (p.skipped) return <p className="text-muted text-xs">Performance Parity skipped by the Studio: {p.reason}</p>;
  return (
    <div className="text-xs space-y-1" data-testid="perf-parity">
      <div className="flex flex-wrap gap-2">
        <Badge title="legacy time / resurrected time per call; above 1 the resurrected code is faster">Perf Parity: {perfLabel(p)}</Badge>
        <Badge>verdict: {p.verdict}</Badge>
        <Badge>
          ratio {p.ratio.toFixed(2)} {DOT} legacy median {p.legacyMedianUs}µs {DOT} resurrected median {p.resurrectedMedianUs}µs
        </Badge>
      </div>
    </div>
  );
}
const STATUS_COLOR: Record<StageStatus, string> = { pending: "#6b7280", running: "#8b5cf6", done: "#10b981", warn: "#f59e0b", failed: "#ef4444" };
const STATUS_TEXT: Record<StageStatus, string> = { pending: "pending", running: "running", done: "done", warn: "needs attention", failed: "failed" };
/** Archaeologist -> Necromancer -> Exorcist, with the facts each stage produced. */
function HandoffBar({ stages }: { stages: readonly HandoffStage[] }) {
  return (
    <div className="mt-4 grid gap-2 grid-cols-[repeat(auto-fit,minmax(220px,1fr))]" data-testid="handoff" aria-label="Agent handoff">
      {stages.map((st, i) => (
        <div key={st.id} className="rounded-md border border-border p-3 text-xs" style={{ borderColor: STATUS_COLOR[st.status] }} data-stage={st.id} data-status={st.status}>
          <div className="flex items-center gap-2 mb-1">
            <span aria-hidden="true">{i + 1}</span>
            <b>{st.label}</b>
            <span style={{ color: STATUS_COLOR[st.status] }}>{STATUS_TEXT[st.status]}</span>
            {i < stages.length - 1 && <span aria-hidden="true" className="ml-auto text-muted">→</span>}
          </div>
          <ul className="space-y-0.5 text-muted">
            {st.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
const SEVERITY_COLOR: Record<FindingSeverity, string> = { high: "#ef4444", medium: "#f59e0b", info: "#8b5cf6" };
function downloadSarif(audit: SarifAudit): void {
  const url = URL.createObjectURL(new Blob([sarifFileText(audit.sarif)], { type: "application/sarif+json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = SARIF_FILE;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function FindingRow({ f }: { f: SarifFinding }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <Btn onClick={() => setOpen((o) => !o)} aria-expanded={open} title={f.message}>
        {f.uri}:{f.line} {f.message}
      </Btn>
      {open && (
        <div className="text-xs mt-1 ml-2">
          <pre className="font-mono overflow-auto rounded-md border border-border p-2">
            {f.snippet.lines.map((l, i) => `${String(f.snippet.startLine + i).padStart(4, " ")}  ${l}`).join("\n")}
          </pre>
          <p style={{ color: "#10b981" }}>Fix: {f.fix}</p>
        </div>
      )}
    </li>
  );
}
function SarifPanel({ id, source, onSource, audit, onRun }: { id: string; source: string; onSource: (v: string) => void; audit: Extra<SarifAudit>; onRun: () => void }) {
  const a = audit.state === "ok" ? audit.value : undefined;
  return (
    <div id={id} className="text-sm space-y-3" data-testid="sarif-panel">
      <p className="text-xs text-muted">Static audit (POST /api/audit-sarif): the Studio parses the code, it never runs it. Rules LAZ001 to LAZ007.</p>
      <div className="flex flex-wrap gap-2 items-center">
        <select value={source} onChange={(e) => onSource(e.target.value)} aria-label="What to audit" className="text-xs rounded-md border border-border bg-transparent p-2">
          <option value="specimen">Active specimen</option>
          {SARIF_EXAMPLES.map((ex) => (
            <option key={ex} value={ex}>
              Example repo: {ex}
            </option>
          ))}
        </select>
        <Btn onClick={onRun} disabled={audit.state === "running"}>
          Run SARIF Audit
        </Btn>
        <Btn onClick={() => a !== undefined && downloadSarif(a)} disabled={a === undefined}>
          <Download size={14} className="inline mr-1" />
          Download .sarif
        </Btn>
      </div>
      {audit.state === "running" && <p className="text-xs text-muted">Auditing...</p>}
      {audit.state === "error" && (
        <p className="text-xs" style={RED}>
          SARIF audit unavailable: {audit.error}
        </p>
      )}
      {a !== undefined && (
        <div className="space-y-2" role="status">
          <p className="text-xs">
            {a.source.name}: {a.total} finding{a.total === 1 ? "" : "s"} ({a.totals.high} high, {a.totals.medium} medium, {a.totals.info} info) {DOT} {a.files} file{a.files === 1 ? "" : "s"} {DOT} migration readiness {a.readiness}/100 (grade {a.grade})
          </p>
          <div className="flex flex-wrap gap-2">
            {a.byRule.map((r) => (
              <Badge key={r.id} title={r.title}>
                {r.id} {DOT} {r.count}
              </Badge>
            ))}
          </div>
          {a.total === 0 && <p className="text-xs text-muted">No risky patterns found.</p>}
          {groupFindings(a.findings).map((g) => (
            <div key={g.severity} data-severity={g.severity}>
              <h4 className="text-xs font-bold" style={{ color: SEVERITY_COLOR[g.severity] }}>
                {g.label} ({g.count})
              </h4>
              {g.rules.map((r) => (
                <div key={r.ruleId} className="ml-2 mb-2">
                  <div className="text-xs text-muted">
                    {r.ruleId} {DOT} {r.ruleName} ({r.findings.length})
                  </div>
                  <ul className="space-y-1">
                    {r.findings.map((f) => (
                      <FindingRow key={`${f.uri}:${f.line}:${f.ruleId}`} f={f} />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function Signature({ report, cert, tamper, onTamper }: { report: VerifyReport; cert: Extra<CertificateVerdict>; tamper: Extra<TamperTest>; onTamper: () => void }) {
  if (cert.state === "idle") return null;
  const signed = report.certificate !== undefined;
  return (
    <div className="text-xs space-y-1" data-testid="signature">
      {cert.state === "running" && <p className="text-muted">Ed25519 certificate verification (POST /api/verify-certificate)...</p>}
      {cert.state === "skipped" && <p className="text-muted">UNSIGNED: {cert.reason}</p>}
      {cert.state === "error" && (
        <p style={RED}>Certificate verification unavailable: {cert.error}</p>
      )}
      {cert.state === "ok" && (
        <div className="flex flex-wrap gap-2 items-center">
          <Badge title={cert.value.reason}>{cert.value.valid ? `Ed25519 Signed ${DOT} VERIFIED` : "TAMPER DETECTED (Digest / Signature Mismatch)"}</Badge>
          <Badge>key {cert.value.keyId}</Badge>
        </div>
      )}
      {signed && cert.state !== "running" && cert.state !== "skipped" && (
        <div className="flex flex-wrap gap-2 items-center">
          <Btn onClick={onTamper} disabled={tamper.state === "running"}>
            Test 1-Byte Tamper
          </Btn>
          {tamper.state === "running" && <span className="text-muted">Verifying the intact and the tampered copy...</span>}
          {tamper.state === "error" && <span style={RED}>Tamper test unavailable: {tamper.error}</span>}
          {tamper.state === "ok" && (
            <span style={tamper.value.detected ? GREEN : RED}>
              {tamper.value.detected
                ? `Intact copy VERIFIED ${DOT} one changed character: TAMPER DETECTED (expected ${tamper.value.tampered.expectedDigest.slice(0, 12)}, got ${tamper.value.tampered.actualDigest.slice(0, 12)})`
                : tamper.value.intact.valid
                  ? "The tampered copy was NOT rejected by the Studio."
                  : "The intact copy did not verify, so the tamper test proves nothing."}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
function VerifyResult({
  report,
  naive,
  perf,
  cert,
  tamper,
  onTamper,
}: {
  report: VerifyReport;
  naive: Extra<NaiveComparison>;
  perf: Extra<PerfParity>;
  cert: Extra<CertificateVerdict>;
  tamper: Extra<TamperTest>;
  onTamper: () => void;
}) {
  const m = report.mutation;
  const tc = report.typecheck;
  return (
    <div className="mt-4 text-sm space-y-2" role="status">
      <div className="flex flex-wrap gap-2">
        <Badge>{report.success ? "100% PARITY PROVEN (exact Object.is)" : "PARITY NOT PROVEN"}</Badge>
        <Badge>
          {report.fuzzRuns} fuzz runs · {report.attempts} attempt{report.attempts === 1 ? "" : "s"}
        </Badge>
        <Badge>{m.ran ? `${m.killed}/${m.total} mutants killed (${m.killRatePercent}%)` : "mutation audit not run"}</Badge>
        <Badge>{tc === undefined ? "tsc --strict: not reported" : `tsc --strict: ${tc.errorCount} error${tc.errorCount === 1 ? "" : "s"}`}</Badge>
      </div>
      {report.counterexample !== undefined && <p style={{ color: "#ef4444" }}>Counterexample: {report.counterexample}</p>}
      {m.ran && !m.baselineVerified && <p style={{ color: "#ef4444" }}>Audit baseline not verified: the unmutated code already differed, so no mutant was judged.</p>}
      {m.ran && m.survived > 0 && <p className="text-muted">{m.survived} mutant(s) survived: each one is a finding to explain or a reason to widen the fuzz schema.</p>}
      {!m.ran && <p className="text-muted">{m.reason}</p>}
      <NaiveTrap naive={naive} />
      <PerfParityBlock perf={perf} />
      <Signature report={report} cert={cert} tamper={tamper} onTamper={onTamper} />
      <p className="text-muted text-xs">Schema: {JSON.stringify(report.schema)}</p>
      {report.modernCode !== "" && <pre className="text-xs font-mono overflow-auto max-h-64 rounded-md border border-border p-3">{report.modernCode}</pre>}
    </div>
  );
}
