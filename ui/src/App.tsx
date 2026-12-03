import { useAppApi, useAppEvents, useAppInfo, useChatLauncher, useNotify } from "@kirocrew/app-sdk";
import { Badge, Btn, Card, CardTitle, EmptyState, Input, PageHeader, StatCard } from "@kirocrew/app-sdk/ui";
import { Activity, CalendarClock, ChevronDown, ChevronRight, Download, Send, ShieldCheck, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_POLICY,
  DEFAULT_STUDIO_URL,
  LEDGER_FILE,
  SARIF_EXAMPLES,
  SARIF_FILE,
  StudioError,
  appendLedger,
  auditSarif,
  branchesProvenText,
  buildLedgerEntry,
  checkStudio,
  compareNaive,
  groupFindings,
  handoffOf,
  isFlatSchema,
  ledgerJson,
  normalizeStudioUrl,
  perfLabel,
  perfParity,
  purityLine,
  purityVerdict,
  readLedger,
  readPolicy,
  sarifFileText,
  studioLabLink,
  testTamper,
  typesInferredText,
  verifyCertificate,
  verifyLedger,
  verifySpecimen,
  warmUpStudio,
  type CertificateVerdict,
  type CrewPolicy,
  type Extra,
  type FindingSeverity,
  type FlatSchema,
  type HandoffStage,
  type LedgerEntry,
  type NaiveComparison,
  type PerfParity,
  type PolicyVerdict,
  type SarifAudit,
  type SarifFinding,
  type StudioHealth,
  type TamperTest,
  type VerifyReport,
  type VerifyStep,
} from "./lazarus-client.js";
import { simulateHookGate, type HookGateResult } from "./hook-gate.js";
import { shieldOf } from "./security-shield.js";
import { CARD_CLASS, CARD_PLAIN } from "./theme.js";
import { CodeCompare, HandoffTimeline, HookResultRow, MissionHeader, SecurityPanel, ThemeRoot } from "./visuals.js";
import {
  DEFAULT_MEMORY,
  MEMORY_LIMITS,
  addNote,
  deleteNote,
  editNote,
  evaluateWithMemory,
  memoryHookEnv,
  readMemory,
  setFlag,
  setThreshold,
  type CrewMemory,
  type MemoryFlag,
  type MemoryResult,
} from "./memory.js";
import { HandoffBanner } from "./handoff-banner.js";
import { WakeBanner } from "./wake-banner.js";
import { findSpecimen, parseHandoff } from "./handoff.js";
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
  policy: CrewPolicy;
  /** Crew Memory (Cross-Session Rules): saved with the other settings, in the same config object. */
  memory: CrewMemory;
}
const DEFAULT_CONFIG: AppConfig = { lazarusStudioUrl: DEFAULT_STUDIO_URL, targetLegacyDir: "./src", policy: DEFAULT_POLICY, memory: DEFAULT_MEMORY };
const LEDGER_KEY = "lazarus-crew:audit-ledger:v1";
/** The ledger kept in this browser, when the host allows localStorage; a missing or broken copy is an empty ledger. */
function loadLedger(): LedgerEntry[] {
  try {
    const text = globalThis.localStorage?.getItem(LEDGER_KEY);
    return text === null || text === undefined ? [] : readLedger(JSON.parse(text) as unknown);
  } catch {
    return [];
  }
}
function storeLedger(entries: readonly LedgerEntry[]): void {
  try {
    if (entries.length === 0) globalThis.localStorage?.removeItem(LEDGER_KEY);
    else globalThis.localStorage?.setItem(LEDGER_KEY, JSON.stringify(entries));
  } catch {
    /* storage is not available: the ledger stays in memory and can still be exported */
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The config endpoint's body shape is not documented; accept the config object itself or `{ config: {...} }`. */
function readConfig(data: unknown): AppConfig {
  const src = isRecord(data) && isRecord(data["config"]) ? data["config"] : data;
  if (!isRecord(src)) return DEFAULT_CONFIG;
  return {
    lazarusStudioUrl: typeof src["lazarusStudioUrl"] === "string" && src["lazarusStudioUrl"] !== "" ? src["lazarusStudioUrl"] : DEFAULT_CONFIG.lazarusStudioUrl,
    targetLegacyDir: typeof src["targetLegacyDir"] === "string" && src["targetLegacyDir"] !== "" ? src["targetLegacyDir"] : DEFAULT_CONFIG.targetLegacyDir,
    policy: readPolicy(src["policy"]),
    memory: readMemory(src["memory"]),
  };
}

interface CronView {
  readonly found: boolean;
  readonly paused: boolean;
  readonly schedule: string;
  readonly nextRun?: string;
  /** The scheduled audit's prompt, when the cron list reports it (the Policy Gate checks it is read-only). */
  readonly message?: string;
}
/** Finds this app's audit cron in GET /api/crons (an array, or an object holding one). */
function readCron(data: unknown): CronView {
  const list = Array.isArray(data) ? data : isRecord(data) ? (Object.values(data).find(Array.isArray) ?? []) : [];
  const job = (list as unknown[]).find((j) => isRecord(j) && typeof j["name"] === "string" && j["name"].includes(CRON_NAME));
  if (!isRecord(job)) return { found: false, paused: true, schedule: CRON_EXPR };
  const paused = job["enabled"] === false || job["paused"] === true || job["status"] === "paused";
  const next = job["next_run"] ?? job["nextRun"];
  const message = job["message"] ?? job["prompt"];
  return { found: true, paused, schedule: typeof job["cron_expr"] === "string" ? job["cron_expr"] : CRON_EXPR, ...(typeof next === "string" ? { nextRun: next } : {}), ...(typeof message === "string" && message !== "" ? { message } : {}) };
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

  // Inbound Live Studio Bridge: parsed once from the page URL; a known specimen id is preloaded into the launcher.
  const [handoff] = useState(() => (typeof window === "undefined" ? null : parseHandoff(window.location.search)));
  const [handoffShown, setHandoffShown] = useState(true);
  const firstSpecimen = findSpecimen(handoff?.specimen ?? null) ?? SPECIMENS[0];
  const [name, setName] = useState<string>(firstSpecimen?.name ?? "");
  const [code, setCode] = useState<string>(firstSpecimen?.code ?? "");
  const [step, setStep] = useState<VerifyStep | null>(null);
  const [schema, setSchema] = useState<FlatSchema | undefined>(firstSpecimen?.schema);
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
  const [gate, setGate] = useState<PolicyVerdict | null>(null);
  const [policyNote, setPolicyNote] = useState("");
  const [memoryNote, setMemoryNote] = useState("");
  const [hookTested, setHookTested] = useState(false);
  const [ledger, setLedger] = useState<LedgerEntry[]>(loadLedger);
  const [ledgerNote, setLedgerNote] = useState("");
  const [ledgerIntact, setLedgerIntact] = useState(true);
  const ledgerRef = useRef<LedgerEntry[]>(ledger);
  const sarifLatest = useRef<Extra<SarifAudit>>(sarif);
  sarifLatest.current = sarif;
  const sarifCodeRef = useRef<string | null>(null);
  const policyRef = useRef(config.policy);
  policyRef.current = config.policy;
  const memoryRef = useRef(config.memory);
  memoryRef.current = config.memory;
  const nightlyRef = useRef<string | undefined>(undefined);
  nightlyRef.current = cron.state === "ok" ? cron.value.message : undefined;
  useEffect(() => {
    let live = true;
    void verifyLedger(ledger).then((v) => live && setLedgerIntact(v.intact));
    return () => {
      live = false;
    };
  }, [ledger]);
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
  const warmRef = useRef<AbortController | null>(null);
  /**
   * A silent warm-up (GET /health with retries) runs first, so a sleeping Render Studio can start; the wake banner shows
   * while it waits. The visible health check runs once the warm-up settles, and reports whatever the Studio then answers.
   */
  const refreshHealth = useCallback((url: string) => {
    const mine = ++healthSeq.current;
    setHealth(null);
    warmRef.current?.abort();
    const warm = new AbortController();
    warmRef.current = warm;
    void warmUpStudio(url, { signal: warm.signal }).then(() => {
      if (mine !== healthSeq.current) return;
      void checkStudio(url).then((h) => {
        if (mine === healthSeq.current) setHealth(h);
      });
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
      warmRef.current?.abort();
      abortRef.current?.abort();
      extrasRef.current?.abort();
      sarifRef.current?.abort();
    };
  }, [refreshHealth]);

  /** The one place the settings are written (the URL, the folder and the guardrail policies share one config object). */
  async function persistConfig(next: AppConfig): Promise<void> {
    await apiRef.current.put(CONFIG_PATH, next);
  }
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
    const next = { lazarusStudioUrl: url, targetLegacyDir: dir, policy: config.policy, memory: config.memory };
    try {
      await persistConfig(next);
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
    setGate(null);
    setHookTested(false);
  }
  /** Naive AI trap and Ed25519 verification: separate Studio calls that follow a successful verification. */
  async function runExtras(r: VerifyReport, url: string): Promise<void> {
    extrasRef.current?.abort();
    const ctl = new AbortController();
    extrasRef.current = ctl;
    const specimen = { name, code, ...(schema !== undefined ? { schema } : {}) };
    const live = (): boolean => !ctl.signal.aborted;
    let perfFinal: Extra<PerfParity> = IDLE;
    let certFinal: Extra<CertificateVerdict> = IDLE;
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
        perfFinal = { state: "ok", value };
        if (live()) setPerf(perfFinal);
      } catch (err: unknown) {
        if (live()) setPerf({ state: "error", error: errorText(err) });
      }
    }
    if (r.certificate === undefined) {
      if (live()) setCert({ state: "skipped", reason: "This Studio sent no Ed25519 signature (it predates Lazarus V13), so the certificate cannot be verified." });
      certFinal = { state: "skipped", reason: "unsigned" };
      if (live()) await finishRun(r, certFinal, perfFinal);
      return;
    }
    if (live()) setCert({ state: "running" });
    try {
      const value = await verifyCertificate(url, { signature: r.certificate, resurrectedCode: r.modernCode, legacyCode: code }, { signal: ctl.signal });
      certFinal = { state: "ok", value };
      if (live()) setCert(certFinal);
    } catch (err: unknown) {
      certFinal = { state: "error", error: errorText(err) };
      if (live()) setCert(certFinal);
    }
    if (live()) await finishRun(r, certFinal, perfFinal);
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

  /** Runs once per verification, after the follow-up checks: evaluates the Crew policies, then appends the signed ledger entry. */
  async function finishRun(r: VerifyReport, certFinal: Extra<CertificateVerdict>, perfFinal: Extra<PerfParity>): Promise<void> {
    const verdict = evaluateWithMemory(policyRef.current, memoryRef.current, { report: r, legacyCode: code, nightlyPrompt: nightlyRef.current });
    setGate(verdict);
    const audit = sarifLatest.current;
    const sarifFindings = audit.state === "ok" && audit.value.source.kind === "code" && sarifCodeRef.current === code ? audit.value.total : null;
    const specimenId = SPECIMENS.find((s) => s.code === code)?.id ?? `custom:${name.trim() || "specimen"}`;
    try {
      const fields = buildLedgerEntry({ now: new Date(), specimenId, report: r, cert: certFinal, perf: perfFinal, sarifFindings, gate: verdict });
      const next = await appendLedger(ledgerRef.current, fields);
      ledgerRef.current = next;
      setLedger(next);
      storeLedger(next);
      setLedgerNote("");
    } catch (err: unknown) {
      setLedgerNote("Ledger entry not written: " + errorText(err));
    }
  }
  async function savePolicy(key: keyof CrewPolicy, on: boolean): Promise<void> {
    const policy: CrewPolicy = { ...config.policy, [key]: on };
    const next = { ...config, policy };
    setConfig(next);
    setDraft((d) => ({ ...d, policy }));
    try {
      await persistConfig(next);
      setPolicyNote("Saved with the app settings.");
    } catch (err: unknown) {
      setPolicyNote("Applied for this session only, could not save: " + errorText(err));
    }
  }
  /** Saves Crew Memory with the app settings (the same persistConfig as every other setting). */
  async function saveMemory(memory: CrewMemory): Promise<void> {
    const next = { ...config, memory };
    setConfig(next);
    setDraft((d) => ({ ...d, memory }));
    try {
      await persistConfig(next);
      setMemoryNote("Saved with the app settings.");
    } catch (err: unknown) {
      setMemoryNote("Applied for this session only, could not save: " + errorText(err));
    }
  }
  /** Applies an edit that may be refused; returns whether it was accepted. */
  function changeMemory(result: MemoryResult): boolean {
    if (!result.ok) {
      setMemoryNote(result.error);
      return false;
    }
    void saveMemory(result.memory);
    return true;
  }
  function exportLedger(): void {
    const url = URL.createObjectURL(new Blob([ledgerJson(ledgerRef.current)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = LEDGER_FILE;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function clearLedger(): void {
    ledgerRef.current = [];
    setLedger([]);
    storeLedger([]);
    setLedgerNote("Ledger cleared.");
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
      else void finishRun(r, { state: "skipped", reason: "parity not proven, nothing was signed" }, IDLE);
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
    sarifCodeRef.current = sarifSource === "specimen" ? code : null;
    try {
      const value = await auditSarif(config.lazarusStudioUrl, sarifSource === "specimen" ? { code } : { example: sarifSource }, { signal: ctl.signal });
      if (!ctl.signal.aborted) setSarif({ state: "ok", value });
    } catch (err: unknown) {
      if (!ctl.signal.aborted) setSarif({ state: "error", error: errorText(err) });
    }
  }

  const shield = useMemo(() => shieldOf({ legacyCode: code, report }), [code, report]);
  const busy = step !== null;
  const stages = handoffOf({ started, busy, reached, error: verifyError, report, naive, perf, cert, tamper, policy: gate ?? undefined });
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
        <ThemeRoot>
        <WakeBanner />
        {handoff !== null && handoffShown && <HandoffBanner handoff={handoff} code={code} onDismiss={() => setHandoffShown(false)} />}
        <MissionHeader specimens={SPECIMENS.length} />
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

        <Card className={CARD_CLASS}>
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
          {report !== null && gate !== null && <PolicyBadge gate={gate} />}
          {report !== null && <VerifyResult report={report} naive={naive} perf={perf} cert={cert} tamper={tamper} onTamper={() => void runTamper()} />}
        </Card>

        <Card className={CARD_CLASS}>
          <CardTitle>
            <ShieldCheck size={16} className="inline mr-2" />
            Security Score and 4-Pillar Shield
          </CardTitle>
          <SecurityPanel view={shield} />
        </Card>

        <Card className={CARD_CLASS}>
          <CardTitle>Specimen Code: Before / After</CardTitle>
          <CodeCompare before={code} after={report !== null && report.modernCode !== "" ? report.modernCode : null} />
        </Card>

        <Card className={CARD_CLASS}>
          <CardTitle>
            <Btn onClick={() => setSarifOpen((o) => !o)} aria-expanded={sarifOpen} aria-controls="sarif-panel">
              {sarifOpen ? <ChevronDown size={14} className="inline mr-1" /> : <ChevronRight size={14} className="inline mr-1" />}
              SARIF 2.1.0 Risk Audit
            </Btn>
          </CardTitle>
          {sarifOpen && <SarifPanel id="sarif-panel" source={sarifSource} onSource={setSarifSource} audit={sarif} onRun={() => void runSarif()} />}
        </Card>

        <Card className={CARD_CLASS}>
          <CardTitle>
            <ShieldCheck size={16} className="inline mr-2" />
            Crew Guardrail Policies
          </CardTitle>
          <PolicyPanel policy={config.policy} onChange={(key, on) => void savePolicy(key, on)} note={policyNote} />
          <HookGateTester
            hasReport={report !== null}
            certPending={cert.state === "idle" || cert.state === "running"}
            result={hookTested && report !== null ? simulateHookGate({ legacyCode: code, report, cert, policy: config.policy, memory: config.memory }) : null}
            onTest={() => setHookTested(true)}
          />
        </Card>

        <Card className={CARD_CLASS}>
          <CardTitle>Crew Memory (Cross-Session Rules)</CardTitle>
          <MemoryPanel
            memory={config.memory}
            note={memoryNote}
            onThreshold={(raw) => changeMemory(setThreshold(config.memory, raw))}
            onFlag={(key, on) => void saveMemory(setFlag(config.memory, key, on))}
            onAdd={(text) => changeMemory(addNote(config.memory, text))}
            onEdit={(index, text) => changeMemory(editNote(config.memory, index, text))}
            onDelete={(index) => changeMemory(deleteNote(config.memory, index))}
          />
        </Card>

        <Card className={CARD_CLASS}>
          <CardTitle>Signed Verification Audit Ledger</CardTitle>
          <LedgerPanel entries={ledger} intact={ledgerIntact} note={ledgerNote} onExport={exportLedger} onClear={clearLedger} />
        </Card>

        <div className="grid gap-3.5 grid-cols-[repeat(auto-fit,minmax(320px,1fr))]">
          <Card className={CARD_PLAIN}>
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
          <Card className={CARD_PLAIN}>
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
        </ThemeRoot>
      </div>
    </>
  );
}

const V21_NA = "The Studio sent no V21 metric for this run (async and multi-export specimens, or a Studio older than Lazarus V21).";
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
/** Archaeologist -> Necromancer -> Exorcist, with the facts each stage produced (SVG connectors and status halos live in visuals.tsx). */
function HandoffBar({ stages }: { stages: readonly HandoffStage[] }) {
  return <HandoffTimeline stages={stages} />;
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
      <div className="flex flex-wrap gap-2" data-testid="v21-badges">
        <Badge title={report.branchCoverage === undefined ? V21_NA : "Every if/else arm, ternary arm, short-circuit operand, loop body, switch case and catch clause of the resurrected code, counted in the Studio sandbox during the fuzz run."}>
          {branchesProvenText(report.branchCoverage)}
        </Badge>
        <Badge title={report.typeInference === undefined ? V21_NA : `${report.typeInference.jsdocTagsUsed} JSDoc tag(s) and ${report.typeInference.typeofGuardsUsed} typeof guard(s) mined from the legacy code; ${report.typeInference.anyCount} explicit any.`}>
          {typesInferredText(report.typeInference)}
        </Badge>
      </div>
      {report.counterexample !== undefined && <p style={{ color: "#ef4444" }}>Counterexample: {report.counterexample}</p>}
      {m.ran && !m.baselineVerified && <p style={{ color: "#ef4444" }}>Audit baseline not verified: the unmutated code already differed, so no mutant was judged.</p>}
      {m.ran && m.survived > 0 && <p className="text-muted">{m.survived} mutant(s) survived: each one is a finding to explain or a reason to widen the fuzz schema.</p>}
      {!m.ran && <p className="text-muted">{m.reason}</p>}
      <NaiveTrap naive={naive} />
      <PerfParityBlock perf={perf} />
      <PurityBlock report={report} />
      <Signature report={report} cert={cert} tamper={tamper} onTamper={onTamper} />
      <p className="text-muted text-xs">Schema: {JSON.stringify(report.schema)}</p>
      {report.modernCode !== "" && <p className="text-muted text-xs">The resurrected code is in the Before / After view above.</p>}
    </div>
  );
}
const POLICIES: ReadonlyArray<{ readonly key: keyof CrewPolicy; readonly label: string; readonly hint: string }> = [
  { key: "requireFullMutantKill", label: "Require 100% mutant kill before PR export", hint: "Blocks the gate when a mutant survives, the audit baseline is unverified or the audit failed. Async and multi-export specimens are not audited by the Studio." },
  { key: "blockOnGlobalLeaks", label: "Flag/fail if undeclared global leaks remain unfixed", hint: "Blocks when the purity proof says a leaked global is still there, or when a synchronous specimen has no purity proof (a Studio older than V18)." },
  { key: "readOnlyNightlyAudit", label: "Keep scheduled weekday audit strictly read-only", hint: "Blocks when the nightly audit's prompt asks for anything but reading (the prompt must say Do not modify and ask for no write action)." },
];
function PolicyPanel({ policy, onChange, note }: { policy: CrewPolicy; onChange: (key: keyof CrewPolicy, on: boolean) => void; note: string }) {
  return (
    <div className="text-sm space-y-2" data-testid="policy-panel">
      <p className="text-xs text-muted">Evaluated after every live verification against what the Studio returned. Saved with the app settings.</p>
      {POLICIES.map((p) => (
        <label key={p.key} className="flex items-start gap-2 text-xs" title={p.hint}>
          <input type="checkbox" checked={policy[p.key]} onChange={(e) => onChange(p.key, e.target.checked)} aria-label={p.label} />
          <span>
            <span className="font-bold">{p.label}</span>
            <span className="block text-muted">{p.hint}</span>
          </span>
        </label>
      ))}
      {note !== "" && <p className="text-xs text-muted">{note}</p>}
    </div>
  );
}
/**
 * `Test PreToolUse Hook`: runs the evaluator of hooks/pretooluse-lazarus-gate.mjs on the active specimen, once as the legacy code
 * (no proof flags) and once as the resurrected code with the live run's proof flags.
 */
function HookGateTester({ hasReport, certPending, result, onTest }: { hasReport: boolean; certPending: boolean; result: HookGateResult | null; onTest: () => void }) {
  return (
    <div className="mt-3 text-xs space-y-1" data-testid="hook-gate">
      <div className="flex flex-wrap gap-2 items-center">
        <Btn onClick={onTest} disabled={!hasReport} title="Runs the same policy as hooks/pretooluse-lazarus-gate.mjs on this specimen">
          Test PreToolUse Hook
        </Btn>
        <span className="text-muted">Matcher * · node hooks/pretooluse-lazarus-gate.mjs · fails closed</span>
      </div>
      {!hasReport && <p className="text-muted">Verify the specimen live first: the test needs the resurrected code and its proofs.</p>}
      {result !== null && (
        <div className="space-y-1" data-testid="hook-gate-result">
          <HookResultRow testId="hook-gate-before" label="Before Resurrection:" side={result.before} />
          <HookResultRow testId="hook-gate-after" label="After Resurrection:" side={result.after} />
          {certPending && <p className="text-muted">The Ed25519 check is still running; test again when it finishes.</p>}
        </div>
      )}
    </div>
  );
}
const MEMORY_FLAGS: ReadonlyArray<{ readonly key: MemoryFlag; readonly label: string; readonly hint: string }> = [
  { key: "blockDeprecatedBufferCtor", label: "Block new Buffer(...) (LAZ011)", hint: "Policy Gate blocks when the resurrected code still calls new Buffer(...); the PreToolUse hook blocks any write that contains it." },
  { key: "blockDynamicEval", label: "Block eval(...) and new Function(...) (LAZ012)", hint: "The PreToolUse hook blocks any write that contains dynamic code evaluation." },
  { key: "preserveBitwiseInt32Ops", label: "Preserve bitwise int32 operations", hint: "Policy Gate blocks when the legacy code uses | 0, >>>, << or & and the resurrected code has no bit operation left." },
];
/** Crew Memory: the active cross-session rules, editable in place. Every change is saved with the app settings. */
function MemoryPanel({
  memory,
  note,
  onThreshold,
  onFlag,
  onAdd,
  onEdit,
  onDelete,
}: {
  memory: CrewMemory;
  note: string;
  onThreshold: (raw: string) => boolean;
  onFlag: (key: MemoryFlag, on: boolean) => void;
  onAdd: (text: string) => boolean;
  onEdit: (index: number, text: string) => boolean;
  onDelete: (index: number) => boolean;
}) {
  const [threshold, setThresholdText] = useState(String(memory.minBranchCoveragePct));
  const [draftNote, setDraftNote] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  useEffect(() => setThresholdText(String(memory.minBranchCoveragePct)), [memory.minBranchCoveragePct]);
  return (
    <div className="text-sm space-y-2" data-testid="memory-panel">
      <p className="text-xs text-muted">
        Rules the whole team keeps across sessions. They feed the Policy Gate after every live verification and the PreToolUse hook. Saved with the app settings.
      </p>
      <div className="flex flex-wrap gap-2 items-center text-xs">
        <label className="flex items-center gap-2">
          <span className="font-bold">Minimum branch coverage (%)</span>
          <input
            type="number"
            min={0}
            max={100}
            step={1}
            value={threshold}
            onChange={(e) => setThresholdText(e.target.value)}
            aria-label="Minimum branch coverage percent"
            className="w-24 text-xs rounded-md border border-border bg-transparent p-2"
          />
        </label>
        <Btn onClick={() => onThreshold(threshold)} disabled={threshold === String(memory.minBranchCoveragePct)}>
          Apply
        </Btn>
        <span className="text-muted">Active: {memory.minBranchCoveragePct}% (minBranchCoveragePct)</span>
      </div>
      {MEMORY_FLAGS.map((f) => (
        <label key={f.key} className="flex items-start gap-2 text-xs" title={f.hint}>
          <input type="checkbox" checked={memory[f.key]} onChange={(e) => onFlag(f.key, e.target.checked)} aria-label={f.label} />
          <span>
            <span className="font-bold">{f.label}</span>
            <span className="block text-muted">{f.hint}</span>
          </span>
        </label>
      ))}
      <div className="text-xs space-y-1" data-testid="memory-notes">
        <span className="font-bold">
          Custom rule notes ({memory.notes.length}/{MEMORY_LIMITS.maxNotes})
        </span>
        {memory.notes.length === 0 && <p className="text-muted">No custom notes yet.</p>}
        <ul className="space-y-1">
          {memory.notes.map((n, i) => (
            <li key={n} className="flex flex-wrap gap-2 items-center" data-testid="memory-note">
              {editing === i ? (
                <>
                  <Input value={editText} onChange={(e) => setEditText(e.target.value)} aria-label="Edit rule note" maxLength={MEMORY_LIMITS.maxNoteChars} />
                  <Btn
                    onClick={() => {
                      if (onEdit(i, editText)) setEditing(null);
                    }}
                  >
                    Save
                  </Btn>
                  <Btn onClick={() => setEditing(null)}>Cancel</Btn>
                </>
              ) : (
                <>
                  <span className="flex-1 min-w-0 break-all">{n}</span>
                  <Btn
                    onClick={() => {
                      setEditing(i);
                      setEditText(n);
                    }}
                  >
                    Edit
                  </Btn>
                  <Btn onClick={() => onDelete(i)}>Delete</Btn>
                </>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2 items-center">
          <Input value={draftNote} onChange={(e) => setDraftNote(e.target.value)} placeholder="Add a team rule, e.g. Never ship a rewrite without a counterexample" aria-label="New rule note" maxLength={MEMORY_LIMITS.maxNoteChars} />
          <Btn
            onClick={() => {
              if (onAdd(draftNote)) setDraftNote("");
            }}
            disabled={draftNote.trim() === ""}
          >
            Add rule
          </Btn>
        </div>
      </div>
      <p className="text-xs text-muted">
        PreToolUse hook: set this in the hook's environment to apply the LAZ011 and LAZ012 rules there.
      </p>
      <code className="block font-mono text-xs break-all rounded-md border border-border p-2" data-testid="memory-hook-env">
        LAZARUS_CREW_MEMORY={memoryHookEnv(memory)}
      </code>
      {note !== "" && <p className="text-xs text-muted">{note}</p>}
    </div>
  );
}
/** `Policy Gate: PASS` or `Policy Gate: BLOCKED (reason)`, with the rules that did not apply as the tooltip. */
function PolicyBadge({ gate }: { gate: PolicyVerdict }) {
  return (
    <div className="flex flex-wrap gap-2 items-center mt-3" data-testid="policy-gate" data-pass={gate.pass ? "true" : "false"}>
      <Badge title={gate.notes.join("; ")}>{gate.label}</Badge>
    </div>
  );
}
/** The fifth proof pillar, next to Exact Parity, Mutant Kill, Perf Parity, Naive AI Trap and Ed25519. */
function PurityBlock({ report }: { report: VerifyReport }) {
  const verdict = purityVerdict(report);
  const p = report.purity;
  return (
    <div className="text-xs space-y-1" data-testid="purity">
      <div className="flex flex-wrap gap-2">
        <Badge title="Global leaks, prototype safety and input-mutation parity, measured in the Studio sandbox">{`Purity: ${verdict}`}</Badge>
        {p !== undefined && <Badge>{p.globalLeaksEliminated ? `leaks eliminated (${p.globalLeaksDetected.length} detected)` : "leaks NOT eliminated"}</Badge>}
        {p !== undefined && <Badge>{p.prototypeSafe ? "prototypes safe" : "prototype polluted"}</Badge>}
        {p !== undefined && <Badge>{p.inputMutationParity ? "input mutation parity" : "input state differs"}</Badge>}
      </div>
      {p !== undefined && <p className="text-muted">{purityLine(p)} {DOT} {p.samples} sandboxed samples</p>}
      {p === undefined && verdict === "not measured" && <p className="text-muted">This Studio sent no purity proof (it predates Lazarus V18), so the pillar is not measured.</p>}
      {p === undefined && verdict === "n/a" && <p className="text-muted">The purity audit covers synchronous specimens.</p>}
    </div>
  );
}
function LedgerPanel({ entries, intact, note, onExport, onClear }: { entries: readonly LedgerEntry[]; intact: boolean; note: string; onExport: () => void; onClear: () => void }) {
  return (
    <div className="text-sm space-y-2" data-testid="ledger">
      <p className="text-xs text-muted">
        One hash-chained entry per live verification: {entries.length} recorded{entries.length > 0 ? (intact ? ", chain intact" : ", CHAIN BROKEN") : ""}. Kept in this browser only.
      </p>
      <div className="flex flex-wrap gap-2 items-center">
        <Btn onClick={onExport} disabled={entries.length === 0}>
          <Download size={14} className="inline mr-1" />
          Export Ledger (.json)
        </Btn>
        <Btn onClick={onClear} disabled={entries.length === 0}>
          Clear
        </Btn>
        {note !== "" && <span className="text-xs text-muted">{note}</span>}
      </div>
      {entries.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="text-muted">
                {["#", "Time", "Specimen", "Parity", "Purity", "Mutants", "Branches", "Types", "Perf", "SARIF", "Ed25519", "Policy Gate"].map((h) => (
                  <th key={h} className="pr-3 py-1 whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...entries].reverse().slice(0, 12).map((e) => (
                <tr key={e.seq} data-testid="ledger-row">
                  <td className="pr-3 py-1">{e.seq}</td>
                  <td className="pr-3 py-1 whitespace-nowrap">{e.timestamp.slice(11, 19)}</td>
                  <td className="pr-3 py-1 whitespace-nowrap">{e.specimenId}</td>
                  <td className="pr-3 py-1">{e.parity}</td>
                  <td className="pr-3 py-1">{e.purity}</td>
                  <td className="pr-3 py-1">{e.mutantKill ?? "-"}</td>
                  <td className="pr-3 py-1 whitespace-nowrap">{e.branches ?? "n/a"}</td>
                  <td className="pr-3 py-1 whitespace-nowrap">{e.types ?? "n/a"}</td>
                  <td className="pr-3 py-1">{e.perfRatio === null ? "-" : `${e.perfRatio.toFixed(2)}x`}</td>
                  <td className="pr-3 py-1">{e.sarifFindings ?? "-"}</td>
                  <td className="pr-3 py-1 whitespace-nowrap">
                    {e.keyId ?? "-"} {e.signature}
                  </td>
                  <td className="pr-3 py-1" title={e.policyDetail}>
                    {e.policyGate}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
