import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { simulateHookGate } from "../ui/src/hook-gate.js";
import { DEFAULT_MEMORY, evaluateWithMemory, setFlag } from "../ui/src/memory.js";
import { appendLedger, auditSarif, branchesProvenText, buildLedgerEntry, compareNaive, evaluatePolicy, handoffOf, ledgerJson, perfParity, readLedger, testTamper, typesInferredText, verifyCertificate, verifyLedger, verifySpecimen, type CrewPolicy, type LedgerEntry } from "../ui/src/lazarus-client.js";
import { SPECIMENS } from "../ui/src/specimens.js";

// The local browser preview (`npm run preview`) is dev-only: these tests pin that it works and that it never leaks into the
// installed app.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel: string): Record<string, unknown> => JSON.parse(read(rel)) as Record<string, unknown>;

interface PreviewModule {
  DEFAULT_TARGET: string;
  DEFAULT_PORT: number;
  PROXIED_API_PATHS: string[];
  normalizeTarget(raw: unknown): string;
  createPreviewServer(options: { port?: number; target?: string; host?: string }): Promise<{ url: string; port: number; target: string; close(): Promise<void> }>;
}
const preview = (await import(pathToFileURL(path.join(root, "scripts", "preview.mjs")).href)) as PreviewModule;

/** What Lazarus returns for legacyUnsafeMerge: the key-copy loop with the proto-pollution-guard as its first statement. */
const MERGED_CODE = "function legacyUnsafeMerge(target, source) {\n  if (Array.isArray(target) || Array.isArray(source)) {\n    return source;\n  }\n  for (const key in source) {\n    if (!Object.prototype.hasOwnProperty.call(source, key) || key === \"__proto__\" || key === \"constructor\" || key === \"prototype\") continue;\n    target[key] = source[key];\n  }\n  return target;\n}\n";
/** A tiny fake Lazarus Studio: JSON routes plus a chunked SSE resurrection. */
function fakeStudio(): Promise<{ server: http.Server; origin: string; hits: string[] }> {
  const hits: string[] = [];
  const RESULT = { success: true, name: "half", modernCode: "Math.trunc(n / 2) || 0", attempts: 1, fuzzReport: { totalRuns: 10 }, typecheck: { passed: true, errorCount: 0, filesChecked: 1 }, certificate: { signature: { payload: { resurrectedSha256: "b".repeat(64) }, signatureB64: "c2ln", publicKeyPem: "pem", keyId: "k1" } } };
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const json = (status: number, payload: unknown): void => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.url === "/health") return json(200, { status: "ok", service: "fake-studio" });
      if (req.url === "/api/scan") return json(200, { parsed: true, schema: { n: "integer" } });
      if (req.url === "/api/mutation-audit") return json(200, { totalMutants: 4, killed: 4, survived: 0, killRatePercent: 100, baselineVerified: true });
      if (req.url === "/api/compare-naive") return json(200, { naiveCode: "Math.floor(n / 2)", rewrites: [{ rule: "bitor0-floor", why: "w", before: "b", after: "a" }], passed: false, totalRuns: 100, counterexample: { input: "n = -3", legacyOutput: "-1", naiveOutput: "-2", reason: "mismatch" } });
      if (req.url === "/api/perf-parity") return json(200, { iterations: 2048, legacyMedianUs: 3.8, resurrectedMedianUs: 3.4, legacyOpsPerSec: 1, resurrectedOpsPerSec: 2, ratio: 1.12, verdict: "faster", inputs: 16, elapsedMs: 100, budgetMs: 136, echo: JSON.parse(body || "{}") });
      if (req.url === "/api/audit-sarif") {
        const sent = JSON.parse(body) as { code?: string; example?: string };
        if (sent.example !== undefined && sent.example !== "legacy-circular-ledger") return json(404, { error: `Unknown example "${sent.example}"` });
        return json(200, { source: { kind: sent.example !== undefined ? "example" : "code", name: sent.example ?? "specimen.js" }, sarif: { version: "2.1.0", runs: [{ results: [] }] }, summary: { directory: ".", files: 1, readiness: 80, grade: "B", totals: { high: 1, medium: 0, info: 0 }, total: 1, byRule: [{ id: "LAZ001", name: "n", title: "Int32 truncation", level: "error", count: 1 }], entry: null, cycles: [] }, findings: [{ ruleId: "LAZ001", ruleName: "Int32 truncation", level: "error", severity: "high", uri: "specimen.js", line: 1, message: "x | 0", fix: "Guard the range.", snippet: { startLine: 1, lines: ["var y = n | 0;"] } }] });
      }
      if (req.url === "/api/verify-certificate") {
        const sent = JSON.parse(body) as { resurrectedCode: string };
        const valid = sent.resurrectedCode === RESULT.modernCode || sent.resurrectedCode === "let total = 0;" || sent.resurrectedCode === MERGED_CODE;
        return json(200, { valid, reason: valid ? "verified" : "Digest mismatch", expectedDigest: "e", actualDigest: valid ? "e" : "f", keyId: "k1" });
      }
      if (req.url === "/api/resurrect") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(`data: ${JSON.stringify({ kind: "event", event: { type: "agent_started" } })}\n\n`);
        setTimeout(() => {
          const asked = (JSON.parse(body || "{}") as { name?: string }).name;
          const leaky = { ...RESULT, name: "legacyLeakyMutator", modernCode: "let total = 0;", purityProof: { globalLeaksDetected: ["total"], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: true, legacyLeakedGlobals: ["total"], samples: 6, proven: true, details: [] } };
          const merged = { ...RESULT, name: "legacyUnsafeMerge", modernCode: MERGED_CODE, purityProof: { globalLeaksDetected: [], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: true, legacyLeakedGlobals: [], samples: 6, proven: true, details: [] } };
          const boss = { ...RESULT, name: "legacyFrankensteinEngine", modernCode: "let ledgerTotal = 0;\nconst step = (a * b) | 0;", attempts: 2, branchCoverage: { totalBranches: 12, hitBranches: 10, percentage: 83.3, coveredLines: [], uncoveredLines: [], branches: [] }, typeInference: { inferredAnnotations: 6, jsdocTagsUsed: 4, typeofGuardsUsed: 3, anyCount: 0 }, purityProof: { globalLeaksDetected: ["ledgerTotal"], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: false, legacyLeakedGlobals: ["ledgerTotal"], samples: 6, proven: true, details: [] } };
          const packet = { ...RESULT, name: "legacyBufferPacket", modernCode: "const payload = Buffer.from(text, \"utf8\");\nconst packet = Buffer.alloc(payload.length + 4);\nconst sum = (seed | 0) >>> 0;", branchCoverage: { totalBranches: 2, hitBranches: 1, percentage: 50, coveredLines: [], uncoveredLines: [], branches: [] }, typeInference: { inferredAnnotations: 4, jsdocTagsUsed: 3, typeofGuardsUsed: 0, anyCount: 0 } };
          const answer = asked === "legacyLeakyMutator" ? leaky : asked === "legacyUnsafeMerge" ? merged : asked === "legacyFrankensteinEngine" ? boss : asked === "legacyBufferPacket" ? packet : RESULT;
          res.write(`data: ${JSON.stringify({ kind: "result", result: answer })}\n\n`);
          res.end();
        }, 120);
        return;
      }
      json(404, { error: "not found" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits })));
}

describe("preview harness: files and isolation from the shipped app", () => {
  it("has the dev-only files, and `npm run preview` runs scripts/preview.mjs", () => {
    for (const f of ["scripts/preview.mjs", "ui/preview.html", "ui/preview/main.js", "ui/preview/mock-sdk.tsx", "ui/preview/mock-ui.tsx", "ui/preview/preview.css"]) expect(fs.existsSync(path.join(root, f)), f).toBe(true);
    expect(rec(readJson("package.json")["scripts"])["preview"]).toBe("node scripts/preview.mjs");
    expect(preview.DEFAULT_PORT).toBe(4173);
    expect(preview.DEFAULT_TARGET).toBe("https://lazarus-yf0a.onrender.com");
  });
  it("keeps preview code out of ui/src, app.json, ui/package.json and the committed bundle", () => {
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(read(`ui/src/${f}`), f).not.toMatch(/preview|mock-sdk|mock-ui|__preview/i);
    expect(read("app.json")).not.toMatch(/preview|mock-sdk|"dependencies"|"devDependencies"/);
    const uiPkg = readJson("ui/package.json");
    const uiDeps = Object.keys({ ...rec(uiPkg["dependencies"]), ...rec(uiPkg["devDependencies"]) });
    expect(uiDeps).not.toContain("react");
    expect(uiDeps).not.toContain("react-dom");
    expect(uiPkg["dependencies"]).toBeUndefined();
    expect(read("ui/vite.config.ts")).not.toMatch(/preview|mock-/);
    const rootDev = Object.keys(rec(readJson("package.json")["devDependencies"]));
    expect(rootDev).toEqual(expect.arrayContaining(["react", "react-dom"]));
    expect(rec(readJson("package.json"))["dependencies"]).toBeUndefined();
  });
  it("normalizes the Studio target like the dashboard does (https, or http for localhost)", () => {
    expect(preview.normalizeTarget("https://lazarus-yf0a.onrender.com/x?y=1")).toBe("https://lazarus-yf0a.onrender.com");
    expect(preview.normalizeTarget("http://localhost:3000")).toBe("http://localhost:3000");
    for (const bad of ["http://lazarus.example", "ftp://x", "nope", "https://u:p@x.example", ""]) expect(() => preview.normalizeTarget(bad), bad).toThrow();
  });
});

describe("preview harness: mock SDK matches the SDK declarations the app compiles against", () => {
  const dts = read("ui/src/kirocrew-sdk.d.ts");
  const section = (name: string): string => {
    const start = dts.indexOf(`declare module "${name}"`);
    const next = dts.indexOf("declare module", start + 1);
    return dts.slice(start, next < 0 ? undefined : next);
  };
  it("exports every hook and component the app imports", () => {
    const hooks = [...section("@kirocrew/app-sdk").matchAll(/export function (\w+)/g)].map((m) => m[1]).sort();
    const mockHooks = [...read("ui/preview/mock-sdk.tsx").matchAll(/^export function (\w+)/gm)].map((m) => m[1]).sort();
    expect(mockHooks).toEqual(hooks);
    const comps = [...section("@kirocrew/app-sdk/ui").matchAll(/export const (\w+)/g)].map((m) => m[1]).sort();
    const mockComps = [...read("ui/preview/mock-ui.tsx").matchAll(/^export const (\w+)/gm)].map((m) => m[1]).sort();
    expect(mockComps).toEqual(comps);
  });
  it("answers exactly the Gateway paths in app.json permissions.api, and points the dashboard at the preview origin", () => {
    const mock = read("ui/preview/mock-sdk.tsx");
    const allowed = rec(readJson("app.json")["permissions"])["api"] as string[];
    expect(allowed).toEqual(["/api/status", "/api/crons", "/api/apps/lazarus-crew/config"]);
    for (const p of allowed) expect(mock, p).toContain(`"${p}"`);
    expect(mock).toContain("lazarusStudioUrl: window.location.origin");
  });
  it("defines every utility class that App.tsx uses in preview.css", () => {
    const css = read("ui/preview/preview.css");
    const classes = new Set([...read("ui/src/App.tsx").matchAll(/className="([^"]+)"/g)].flatMap((m) => (m[1] ?? "").split(/\s+/)).filter(Boolean));
    expect(classes.size).toBeGreaterThan(20);
    const escape = (c: string): string => c.replace(/[[\]().,:/%]/g, (ch) => `\\${ch}`);
    for (const c of classes) expect(css.includes(`.${escape(c)}`), c).toBe(true);
  });
});

describe("preview harness: V17 files stay isolated from the shipped app", () => {
  it("keeps preview and mock code out of ui/src and ui/dist, which still call the V14 and V16 routes", () => {
    const bundle = read("ui/dist/index.mjs");
    const client = read("ui/src/lazarus-client.ts");
    const appSrc = read("ui/src/App.tsx");
    for (const s of ["/api/perf-parity", "/api/audit-sarif"]) {
      expect(bundle, s).toContain(s);
      expect(client, s).toContain(s);
    }
    for (const text of [bundle, client, appSrc]) for (const s of ["mock-sdk", "mock-ui", "scripts/preview", "PROXIED_API_PATHS", "/__preview"]) expect(text, s).not.toContain(s);
    const script = read("scripts/preview.mjs");
    expect(script).toContain('proxy: { "/health": proxy, "/api": proxy }');
    expect(script).toContain("/api/perf-parity");
    expect(script).toContain("/api/audit-sarif");
  });
});
describe("preview harness: live server (Vite dev server + proxy) against a fake Studio", () => {
  let studio: Awaited<ReturnType<typeof fakeStudio>>;
  let app: Awaited<ReturnType<PreviewModule["createPreviewServer"]>>;
  beforeAll(async () => {
    studio = await fakeStudio();
    app = await preview.createPreviewServer({ port: 0, target: "http://127.0.0.1:" + new URL(studio.origin).port, host: "127.0.0.1" });
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve) => studio.server.close(() => resolve()));
  });
  const get = async (p: string): Promise<{ status: number; text: string; type: string }> => {
    const res = await fetch(app.url + p);
    return { status: res.status, text: await res.text(), type: res.headers.get("content-type") ?? "" };
  };

  it("serves the Kiro Crew dark-frame shell at / and reports its Studio target", async () => {
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(page.type).toContain("text/html");
    for (const s of ['id="kc-page"', 'class="kc-frame"', 'src="/preview/main.js"', "KIRO CREW", "mock"]) expect(page.text, s).toContain(s);
    expect(JSON.parse((await get("/__preview/config")).text)).toEqual({ target: app.target });
    expect(app.target).toBe("http://127.0.0.1:" + new URL(studio.origin).port);
  });
  it("mounts the real App.tsx with the mock SDK (aliases applied)", async () => {
    const main = await get("/preview/main.js");
    expect(main.status).toBe(200);
    expect(main.text).toContain("/src/App.tsx");
    const appModule = await get("/src/App.tsx");
    expect(appModule.status).toBe(200);
    expect(appModule.text).toContain("/preview/mock-sdk.tsx");
    expect(appModule.text).toContain("/preview/mock-ui.tsx");
    expect(appModule.text).not.toMatch(/from "@kirocrew\/app-sdk/);
    expect(appModule.text).toContain("compareNaive");
    const sdk = await get("/preview/mock-sdk.tsx");
    expect(sdk.status).toBe(200);
    for (const name of ["useAppApi", "useAppEvents", "useAppInfo", "useNotify", "useChatLauncher"]) expect(sdk.text, name).toContain(name);
  });
  it("proxies /health and /api/* to the Studio, so the browser needs no CORS", async () => {
    expect(JSON.parse((await get("/health")).text)).toEqual({ status: "ok", service: "fake-studio" });
    const scan = await fetch(`${app.url}/api/scan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ legacyCode: "var y = n | 0; y;" }) });
    expect(await scan.json()).toMatchObject({ parsed: true });
    expect(studio.hits).toEqual(expect.arrayContaining(["GET /health", "POST /api/scan"]));
  });
  it("drives the whole V13 dashboard flow through the preview origin: SSE resurrection, audit, Naive AI trap, Ed25519 tamper test", async () => {
    const seen: string[] = [];
    const report = await verifySpecimen(app.url, { name: "half", code: "var half = (n / 2) | 0; half;" }, { onStep: (s) => seen.push(s) });
    expect(seen).toEqual(["scan", "resurrect", "audit", "done"]);
    expect(report).toMatchObject({ success: true, mutation: { ran: true, killed: 4, total: 4 }, certificate: { keyId: "k1" } });
    const trap = await compareNaive(app.url, { name: "half", code: "var half = (n / 2) | 0; half;" });
    expect(trap).toMatchObject({ trap: true, counterexample: { input: "n = -3", naiveOutput: "-2" } });
    expect(report.certificate).toBeDefined();
    const tamper = await testTamper(app.url, report.certificate as NonNullable<typeof report.certificate>, report.modernCode);
    expect(tamper.detected).toBe(true);
    expect(studio.hits).toEqual(expect.arrayContaining(["POST /api/resurrect", "POST /api/mutation-audit", "POST /api/compare-naive", "POST /api/verify-certificate"]));
  });
  it("forwards /api/perf-parity and /api/audit-sarif (and every dashboard route) to the Studio target", async () => {
    expect(preview.PROXIED_API_PATHS).toEqual(["/api/scan", "/api/resurrect", "/api/mutation-audit", "/api/compare-naive", "/api/verify-certificate", "/api/perf-parity", "/api/audit-sarif"]);
    const before = studio.hits.length;
    const perf = await perfParity(app.url, { legacyCode: "var h = (n / 2) | 0; h;", modernCode: "Math.trunc(n / 2) || 0", schema: { n: "integer" } });
    expect(perf).toMatchObject({ skipped: false, ratio: 1.12, verdict: "faster", legacyMedianUs: 3.8, resurrectedMedianUs: 3.4 });
    const raw = await fetch(`${app.url}/api/perf-parity`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ legacyCode: "a", modernCode: "b" }) });
    expect(((await raw.json()) as { echo: unknown }).echo).toEqual({ legacyCode: "a", modernCode: "b" });
    const audit = await auditSarif(app.url, { example: "legacy-circular-ledger" });
    expect(audit).toMatchObject({ source: { kind: "example", name: "legacy-circular-ledger" }, total: 1, findings: [{ ruleId: "LAZ001", fix: "Guard the range." }] });
    expect((await auditSarif(app.url, { code: "var y = n | 0;" })).source).toEqual({ kind: "code", name: "specimen.js" });
    await expect(auditSarif(app.url, { example: "nope" })).rejects.toThrow(/Unknown example/);
    const hits = studio.hits.slice(before);
    expect(hits.filter((h) => h === "POST /api/perf-parity")).toHaveLength(2);
    expect(hits.filter((h) => h === "POST /api/audit-sarif")).toHaveLength(3);
  });
  it("drives the whole Mission Control flow through the preview origin and ends with an all-done 3-agent handoff", async () => {
    const code = "var half = (n / 2) | 0; half;";
    let reached: "scan" | "resurrect" | "audit" | "done" | null = null;
    const report = await verifySpecimen(app.url, { name: "half", code }, { onStep: (s) => (reached = s) });
    const perf = await perfParity(app.url, { legacyCode: code, modernCode: report.modernCode });
    const naive = await compareNaive(app.url, { name: "half", code });
    expect(report.certificate).toBeDefined();
    const stages = handoffOf({
      started: true,
      busy: false,
      reached,
      error: "",
      report,
      naive: { state: "ok", value: naive },
      perf: { state: "ok", value: perf },
      cert: { state: "ok", value: { valid: true, reason: "verified", expectedDigest: "e", actualDigest: "e", keyId: "k1" } },
      tamper: { state: "idle" },
    });
    expect(stages.map((s) => `${s.label}:${s.status}`)).toEqual(["Archaeologist:done", "Necromancer:done", "Exorcist:done"]);
    expect(stages[2]?.facts).toEqual(expect.arrayContaining(["Object.is parity: PROVEN (10 fuzz runs)", "Mutants killed: 4/4 (100%)", "Perf Parity: 1.12x \u00b7 3.4\u00b5s vs 3.8\u00b5s (faster)", "Ed25519: VERIFIED"]));
  });
  it("drives the V18 flow through the preview origin: sixth specimen, purityProof, Policy Gate PASS and BLOCKED, ledger append and JSON export", async () => {
    const spec = SPECIMENS[5];
    expect(spec?.id).toBe("legacyLeakyMutator");
    const report = await verifySpecimen(app.url, { name: spec?.name ?? "", code: spec?.code ?? "", ...(spec?.schema !== undefined ? { schema: spec.schema } : {}) });
    expect(report).toMatchObject({ success: true, name: "legacyLeakyMutator", purity: { proven: true, globalLeaksDetected: ["total"], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true } });
    expect(studio.hits).toEqual(expect.arrayContaining(["POST /api/resurrect"]));
    const policy: CrewPolicy = { requireFullMutantKill: true, blockOnGlobalLeaks: true, readOnlyNightlyAudit: true };
    const pass = evaluatePolicy(policy, { report });
    expect(pass).toMatchObject({ pass: true, label: "Policy Gate: PASS" });
    const survivor = { ...report, mutation: { ran: true as const, killed: 3, total: 4, survived: 1, killRatePercent: 75, baselineVerified: true } };
    const blocked = evaluatePolicy(policy, { report: survivor });
    expect(blocked.label).toBe("Policy Gate: BLOCKED (1 of 4 mutants survived)");
    // An older Studio sends no purityProof: the pillar is not measured and the leak policy blocks instead of assuming.
    const { purity: _purity, ...older } = report;
    expect(evaluatePolicy(policy, { report: older }).label).toBe("Policy Gate: BLOCKED (purity not measured (this Studio predates Lazarus V18))");
    const perf = await perfParity(app.url, { legacyCode: spec?.code ?? "", modernCode: report.modernCode });
    const cert = report.certificate === undefined ? undefined : await testTamper(app.url, report.certificate, report.modernCode);
    expect(cert?.detected).toBe(true);
    let ledger: LedgerEntry[] = [];
    ledger = await appendLedger(ledger, buildLedgerEntry({ now: new Date("2026-03-04T05:06:07.000Z"), specimenId: spec?.id ?? "", report, cert: { state: "ok", value: cert?.intact ?? { valid: false, reason: "", expectedDigest: "", actualDigest: "", keyId: "" } }, perf: { state: "ok", value: perf }, sarifFindings: null, gate: pass }));
    ledger = await appendLedger(ledger, buildLedgerEntry({ now: new Date("2026-03-04T05:07:00.000Z"), specimenId: spec?.id ?? "", report: survivor, cert: { state: "skipped", reason: "unsigned" }, perf: { state: "skipped", reason: "x" }, sarifFindings: 2, gate: blocked }));
    expect(ledger[0]).toMatchObject({ specimenId: "legacyLeakyMutator", parity: "PROVEN", purity: "PROVEN", mutantKill: "4/4", signature: "VERIFIED", keyId: "k1", policyGate: "PASS", sarifFindings: null });
    expect(ledger[1]).toMatchObject({ mutantKill: "3/4", signature: "UNSIGNED", policyGate: "BLOCKED", sarifFindings: 2 });
    expect(await verifyLedger(ledger)).toEqual({ intact: true });
    const exported = JSON.parse(ledgerJson(ledger)) as { entries: unknown; count: number; chainHead: string };
    expect(exported.count).toBe(2);
    expect(exported.chainHead).toBe(ledger[1]?.hash);
    expect(await verifyLedger(readLedger(exported))).toEqual({ intact: true });
    const handoff = handoffOf({ started: true, busy: false, reached: "done", error: "", report: survivor, naive: { state: "skipped", reason: "x" }, perf: { state: "ok", value: perf }, cert: { state: "ok", value: cert?.intact ?? { valid: true, reason: "", expectedDigest: "", actualDigest: "", keyId: "k1" } }, tamper: { state: "idle" }, policy: blocked });
    expect(handoff[2]).toMatchObject({ status: "failed" });
    expect(handoff[2]?.facts).toContain("Policy Gate: BLOCKED (1 of 4 mutants survived)");
  });
  it("drives the V20 flow through the preview origin: seventh specimen, Ed25519 check, then Test PreToolUse Hook before (exit 2, LAZ009) and after (exit 0)", async () => {
    const spec = SPECIMENS[6];
    expect(SPECIMENS).toHaveLength(10);
    expect(spec?.id).toBe("legacyUnsafeMerge");
    const report = await verifySpecimen(app.url, { name: spec?.name ?? "", code: spec?.code ?? "", ...(spec?.schema !== undefined ? { schema: spec.schema } : {}) });
    expect(report).toMatchObject({ success: true, name: "legacyUnsafeMerge", purity: { proven: true } });
    expect(report.modernCode).toContain('key === "__proto__"');
    const verdict = report.certificate === undefined ? undefined : await verifyCertificate(app.url, { signature: report.certificate, resurrectedCode: report.modernCode });
    expect(verdict?.valid).toBe(true);
    const policy: CrewPolicy = { requireFullMutantKill: false, blockOnGlobalLeaks: true, readOnlyNightlyAudit: false };
    const result = simulateHookGate({ legacyCode: spec?.code ?? "", report, cert: { state: "ok", value: verdict ?? { valid: false, reason: "", expectedDigest: "", actualDigest: "", keyId: "" } }, policy });
    expect(result.before.exit).toBe(2);
    expect(result.before.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ009 prototype-pollution risk at line 6: key-copy loop over "key"/);
    expect(result.after).toMatchObject({ exit: 0, line: "exit 0 \u00b7 ALLOWED (Parity + Purity + Ed25519 Verified)" });
    // Tampered resurrected code is not signed: the Studio says invalid, and the control then blocks.
    const tampered = await verifyCertificate(app.url, { signature: report.certificate ?? { payload: {}, signatureB64: "x", publicKeyPem: "x", keyId: "x" }, resurrectedCode: report.modernCode + " " });
    expect(tampered.valid).toBe(false);
    expect(simulateHookGate({ legacyCode: spec?.code ?? "", report, cert: { state: "ok", value: tampered }, policy }).after.line).toBe("exit 2 \u00b7 BLOCKED: unverified: Ed25519 certificate not verified");
  });
  it("drives the V22 flow through the preview origin: V21 badges, Crew Memory in the Policy Gate, and LAZ011 in the PreToolUse tester", async () => {
    const [boss, packet] = [SPECIMENS[7], SPECIMENS[8]];
    expect([boss?.id, packet?.id]).toEqual(["legacyFrankensteinEngine", "legacyBufferPacket"]);
    const bossReport = await verifySpecimen(app.url, { name: boss?.name ?? "", code: boss?.code ?? "", ...(boss?.schema !== undefined ? { schema: boss.schema } : {}) });
    expect(bossReport).toMatchObject({ success: true, branchCoverage: { hit: 10, total: 12, percentage: 83.3 }, typeInference: { inferredAnnotations: 6, anyCount: 0, jsdocTagsUsed: 4, typeofGuardsUsed: 3 } });
    expect(branchesProvenText(bossReport.branchCoverage)).toBe("Branches Proven: 10/12 (83.3%)");
    expect(typesInferredText(bossReport.typeInference)).toBe("Types Inferred: 6 strict (0 any)");
    const policy: CrewPolicy = { requireFullMutantKill: false, blockOnGlobalLeaks: true, readOnlyNightlyAudit: false };
    const plain: CrewPolicy = { requireFullMutantKill: false, blockOnGlobalLeaks: false, readOnlyNightlyAudit: false };
    // 83.3% clears the default 80% minimum and the | 0 survived; raising the minimum to 90% blocks it.
    expect(evaluateWithMemory(policy, DEFAULT_MEMORY, { report: bossReport, legacyCode: boss?.code ?? "" }).label).toBe("Policy Gate: PASS");
    const strict = evaluateWithMemory(policy, { ...DEFAULT_MEMORY, minBranchCoveragePct: 90 }, { report: bossReport, legacyCode: boss?.code ?? "" });
    expect(strict.label).toBe("Policy Gate: BLOCKED (branch coverage 10/12 (83.3%) is below the Crew Memory minimum of 90%)");
    const packetReport = await verifySpecimen(app.url, { name: packet?.name ?? "", code: packet?.code ?? "", ...(packet?.schema !== undefined ? { schema: packet.schema } : {}) });
    expect(packetReport).toMatchObject({ success: true, name: "legacyBufferPacket", branchCoverage: { hit: 1, total: 2, percentage: 50 } });
    expect(packetReport.modernCode).not.toContain("new Buffer");
    // 1/2 branches is 50%, below the default 80%: the gate names the number.
    expect(evaluateWithMemory(plain, DEFAULT_MEMORY, { report: packetReport, legacyCode: packet?.code ?? "" }).label).toBe("Policy Gate: BLOCKED (branch coverage 1/2 (50%) is below the Crew Memory minimum of 80%)");
    expect(evaluateWithMemory(plain, { ...DEFAULT_MEMORY, minBranchCoveragePct: 50 }, { report: packetReport, legacyCode: packet?.code ?? "" }).label).toBe("Policy Gate: PASS");
    // The legacy packet code is blocked by LAZ011 at the hook until the flag is turned off.
    const verified = { state: "ok" as const, value: { valid: true, reason: "verified", expectedDigest: "e", actualDigest: "e", keyId: "k1" } };
    const input = { legacyCode: packet?.code ?? "", report: packetReport, cert: verified, policy: plain };
    expect(simulateHookGate({ ...input, memory: DEFAULT_MEMORY }).before.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ011 deprecated new Buffer\(\.\.\.\) at line 10/);
    expect(simulateHookGate({ ...input, memory: setFlag(DEFAULT_MEMORY, "blockDeprecatedBufferCtor", false) }).before.line).not.toContain("LAZ011");
  });
  it("serves the dashboard with the Crew Memory card and the V21 badges, and the Vite dev server resolves memory.ts", async () => {
    const appModule = await get("/src/App.tsx");
    for (const s of ["Crew Memory (Cross-Session Rules)", "MemoryPanel", "v21-badges", "evaluateWithMemory"]) expect(appModule.text, s).toContain(s);
    const memory = await get("/src/memory.ts");
    expect(memory.status).toBe(200);
    expect(memory.text).toContain("evaluateWithMemory");
  });
  it("serves the dashboard with the Test PreToolUse Hook control, and the Vite dev server resolves the shared hook policy module", async () => {
    const appModule = await get("/src/App.tsx");
    for (const s of ["Test PreToolUse Hook", "HookGateTester", "Before Resurrection:", "After Resurrection:"]) expect(appModule.text, s).toContain(s);
    const gate = await get("/src/hook-gate.ts");
    expect(gate.status).toBe(200);
    expect(gate.text).toContain("gate-policy.mjs");
    const policyModule = await get("/@fs/" + path.join(root, "hooks", "gate-policy.mjs").replace(/\\/g, "/"));
    expect(policyModule.status).toBe(200);
    expect(policyModule.text).toContain("evaluateGate");
  });
  it("serves the real dashboard with the V18 panels (policies, ledger, purity) and no mock code in the shipped bundle", async () => {
    const appModule = await get("/src/App.tsx");
    expect(appModule.status).toBe(200);
    for (const s of ["Crew Guardrail Policies", "Signed Verification Audit Ledger", "Export Ledger (.json)", "PolicyBadge", "PurityBlock"]) expect(appModule.text, s).toContain(s);
    const bundle = read("ui/dist/index.mjs");
    for (const s of ["mock-sdk", "mock-ui", "kc-frame", "/__preview"]) expect(bundle, s).not.toContain(s);
  });  it("refuses to start for an invalid target", async () => {
    await expect(preview.createPreviewServer({ port: 0, target: "http://lazarus.example" })).rejects.toThrow(/https/);
  });
});

function rec(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
