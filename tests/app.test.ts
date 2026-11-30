import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  DEFAULT_STUDIO_URL,
  MAX_LINK_CHARS,
  SARIF_EXAMPLES,
  SARIF_FILE,
  StudioError,
  auditSarif,
  checkStudio,
  compareNaive,
  flipOneChar,
  groupFindings,
  handoffOf,
  perfLabel,
  perfParity,
  readRules,
  readSignature,
  sarifFileText,
  testTamper,
  verifyCertificate,
  normalizeStudioUrl,
  readResurrectStream,
  studioLabLink,
  verifySpecimen,
  type FetchLike,
  type CrewPolicy,
  type HandoffInput,
  type LedgerEntry,
  type LedgerRun,
  type PuritySummary,
  DEFAULT_POLICY,
  LEDGER_FILE,
  LEDGER_FORMAT,
  LEDGER_GENESIS,
  LEDGER_MAX_ENTRIES,
  NIGHTLY_AUDIT_PROMPT,
  appendLedger,
  buildLedgerEntry,
  evaluatePolicy,
  isReadOnlyPrompt,
  ledgerJson,
  purityLine,
  purityVerdict,
  readLedger,
  readPolicy,
  readPurity,
  verifyLedger,
  type VerifyReport,
} from "../ui/src/lazarus-client.js";
import { SPECIMENS } from "../ui/src/specimens.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readText = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel: string): Record<string, unknown> => JSON.parse(readText(rel)) as Record<string, unknown>;
const app = readJson("app.json");
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The documented install-time rule: relative, no "..", and inside the app root after canonical resolve. */
function insideAppRoot(p: unknown): boolean {
  if (typeof p !== "string" || p === "") return false;
  if (path.isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith("\\") || p.startsWith("/")) return false;
  if (p.split(/[\\/]/).includes("..")) return false;
  const resolved = path.resolve(root, p);
  return resolved.startsWith(root + path.sep);
}

/** Every string in a JSON value, with its JSON path. */
function strings(value: unknown, at = "$"): Array<[string, string]> {
  if (typeof value === "string") return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${at}[${i}]`));
  if (isRecord(value)) return Object.entries(value).flatMap(([k, v]) => strings(v, `${at}.${k}`));
  return [];
}

describe("app.json: Kiro Crew install-time validation", () => {
  it("has the required fields as non-empty strings, with a kebab-case name and a semver version", () => {
    for (const field of ["name", "version", "displayName", "description"]) {
      expect(typeof app[field], field).toBe("string");
      expect(String(app[field]).trim(), field).not.toBe("");
    }
    expect(app["name"]).toBe("lazarus-crew");
    expect(String(app["name"])).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(app["version"]).toBe("1.0.0");
    expect(String(app["version"])).toMatch(/^\d+\.\d+\.\d+$/);
    expect(app["displayName"]).toBe("Lazarus Resurrection Crew");
    for (const phrase of ["ES5", "CommonJS", "Kiro Crew", "Object.is", "mutation audits", "tsc --strict"]) expect(String(app["description"])).toContain(phrase);
  });

  it("has the recommended identity fields", () => {
    expect(app["author"]).toBe("Ashlesha Anjarkar");
    expect(app["license"]).toBe("MIT");
    expect(String(app["minKiroCrewVersion"])).toMatch(/^\d+\.\d+\.\d+$/);
    expect(app["tags"]).toEqual(["legacy", "commonjs", "typescript", "modernization", "fuzzing", "mutation-testing", "lazarus"]);
  });

  it("lists the three agents and two skills, every path relative, inside the app root and present on disk", () => {
    expect(app["agents"]).toEqual(["agents/lazarus-archaeologist.json", "agents/lazarus-necromancer.json", "agents/lazarus-exorcist.json"]);
    expect(app["skills"]).toEqual(["skills/resurrect-repo", "skills/prove-parity-and-mutants"]);
    const ui = rec(app["ui"]);
    const paths = [...arr(app["agents"]), ...arr(app["skills"]), ...arr(app["sops"]), ui["entry"], ...arr(ui["pages"]).map((p) => rec(p)["entryPoint"]).filter((p) => p !== undefined)];
    for (const p of paths) expect(insideAppRoot(p), String(p)).toBe(true);
    for (const p of [...arr(app["agents"]), ...arr(app["skills"])]) expect(fs.existsSync(path.join(root, String(p))), String(p)).toBe(true);
    // ui.entry is resolved against the app's ui/ folder, where the bundle is built.
    expect(fs.existsSync(path.join(root, "ui", String(ui["entry"])))).toBe(true);
  });

  it("contains no absolute paths or .. traversal anywhere", () => {
    for (const [at, s] of strings(app)) {
      if (/^https?:\/\//.test(s)) continue;
      expect(/(^|[\s"'(])(\/(etc|usr|home|Users|tmp|var)\/|[A-Za-z]:\\)/.test(s), `${at}: ${s}`).toBe(false);
      expect(/(^|[\\/])\.\.([\\/]|$)/.test(s), `${at}: ${s}`).toBe(false);
    }
    expect(insideAppRoot("../lazarus/app.json")).toBe(false);
    expect(insideAppRoot("/etc/passwd")).toBe(false);
    expect(insideAppRoot("C:\\Windows\\win.ini")).toBe(false);
    expect(insideAppRoot("agents/../../x.json")).toBe(false);
    expect(insideAppRoot("")).toBe(false);
  });

  it("registers the nightly audit cron paused, with a valid schedule and a JSON boolean enabled", () => {
    const crons = arr(app["crons"]).map(rec);
    expect(crons).toHaveLength(1);
    const job = crons[0] ?? {};
    expect(job["name"]).toBe("nightly-legacy-audit");
    expect(job["cron_expr"]).toBe("0 3 * * 1-5");
    expect(job["every"]).toBeUndefined();
    expect(job["agent"]).toBe("lazarus-archaeologist");
    expect(job["enabled"]).toBe(false);
    expect(typeof job["enabled"]).toBe("boolean");
    expect(String(job["message"])).toContain("targetLegacyDir");
    expect(String(job["message"])).toContain("Do not modify any file");
    // Five fields: minute hour day-of-month month day-of-week.
    expect(String(job["cron_expr"]).split(" ")).toHaveLength(5);
    // Every cron names an agent the app ships.
    const agentNames = arr(app["agents"]).map((p) => path.basename(String(p), ".json"));
    for (const c of crons) expect(c["every"] !== undefined || c["cron_expr"] !== undefined).toBe(true);
    for (const c of crons) if (c["agent"] !== undefined) expect(agentNames).toContain(c["agent"]);
  });

  it("contributes two Cmd+K commands with id, title and an interpolated prompt", () => {
    const commands = arr(rec(app["contributes"])["commands"]).map(rec);
    expect(commands.map((c) => c["id"])).toEqual(["lazarus-resurrect", "lazarus-parity-audit"]);
    for (const c of commands) {
      for (const f of ["id", "title", "prompt"]) expect(String(c[f]).trim(), f).not.toBe("");
      expect(String(c["prompt"])).toContain("{argument}");
      expect(rec(c["argument"])["kind"]).toBe("text");
      expect(rec(c["argument"])["hosts"]).toBeUndefined();
    }
    expect(String(commands[0]?.["prompt"])).toContain("resurrect-repo");
    expect(String(commands[1]?.["prompt"])).toContain("tsc --strict");
    expect(String(commands[1]?.["prompt"])).toContain("mutation audit");
  });

  it("declares the UI page, sidebar and config schema", () => {
    expect(app["ui"]).toEqual({
      entry: "dist/index.mjs",
      pages: [{ route: "/apps/lazarus-crew", label: "Lazarus Crew", icon: "Zap" }],
      sidebar: { section: "Apps", order: 10 },
    });
    const schema = rec(rec(app["setup"])["configSchema"]);
    expect(schema["type"]).toBe("object");
    const props = rec(schema["properties"]);
    expect(rec(props["lazarusStudioUrl"])["default"]).toBe("https://lazarus-yf0a.onrender.com");
    expect(rec(props["lazarusStudioUrl"])["pattern"]).toBe("^https://");
    expect(rec(props["targetLegacyDir"])["default"]).toBe("./src");
    expect(DEFAULT_STUDIO_URL).toBe(rec(props["lazarusStudioUrl"])["default"]);
  });

  it("asks for minimal, exact permissions, and the UI calls only the allowlisted Gateway paths", () => {
    expect(app["permissions"]).toEqual({
      api: ["/api/status", "/api/crons", "/api/apps/lazarus-crew/config"],
      events: ["notification", "slots"],
      mcpTools: ["cron_list", "cron_add"],
      storage: true,
      cron: true,
      network: true,
    });
    const src = readText("ui/src/App.tsx");
    const called = [...src.matchAll(/\b(?:api|client|apiRef\.current)\.(get|post|put|patch|del)\(\s*("[^"]*"|`[^`]*`|[A-Z_]+)/g)].map((m) => m[2] ?? "");
    // status, crons and config are read; config is written.
    expect(called.sort()).toEqual(['"/api/crons"', '"/api/status"', "CONFIG_PATH", "CONFIG_PATH"]);
    const resolved = called.map((c) => (c === "CONFIG_PATH" ? "/api/apps/lazarus-crew/config" : c.replace(/^["`]|["`]$/g, "").replace("${APP}", "lazarus-crew")));
    expect(resolved.length).toBeGreaterThan(0);
    const allowed = arr(rec(app["permissions"])["api"]).map(String);
    for (const p of resolved) expect(allowed.some((a) => p === a || p.startsWith(a + "/")), p).toBe(true);
    for (const e of [...src.matchAll(/useAppEvents\("([^"]+)"/g)].map((m) => m[1] ?? "")) expect(arr(rec(app["permissions"])["events"])).toContain(e);
  });
});

describe("agents/*.json", () => {
  const files = fs.readdirSync(path.join(root, "agents")).filter((f) => f.endsWith(".json")).sort();

  it("ships exactly the three manifest agents", () => {
    expect(files).toEqual(["lazarus-archaeologist.json", "lazarus-exorcist.json", "lazarus-necromancer.json"]);
  });

  it.each(files)("%s parses and uses model auto with @kirocrew-core", (file) => {
    const a = readJson(`agents/${file}`);
    expect(a["name"]).toBe(file.replace(/\.json$/, ""));
    expect(a["model"]).toBe("auto");
    expect(a["tools"]).toEqual(["@kirocrew-core"]);
    expect(String(a["description"]).length).toBeGreaterThan(40);
    expect(String(a["prompt"]).length).toBeGreaterThan(200);
  });

  it("gives each agent its documented responsibility and the honesty rules", () => {
    const prompt = (n: string): string => String(readJson(`agents/${n}.json`)["prompt"]);
    expect(prompt("lazarus-archaeologist")).toContain("require('./...')");
    expect(prompt("lazarus-archaeologist")).toContain("x | 0");
    expect(prompt("lazarus-archaeologist")).toContain("prototype");
    expect(prompt("lazarus-archaeologist")).toContain("lazarus-necromancer");
    expect(prompt("lazarus-archaeologist")).toContain("Never execute legacy code on this machine");
    expect(prompt("lazarus-necromancer")).toContain("tsc --strict: 0 errors");
    expect(prompt("lazarus-necromancer")).toContain("roll the blamed rule back");
    expect(prompt("lazarus-exorcist")).toContain("Object.is");
    expect(prompt("lazarus-exorcist")).toContain("-0");
    expect(prompt("lazarus-exorcist")).toContain("NaN");
    expect(prompt("lazarus-exorcist")).toContain("2^32");
    expect(prompt("lazarus-exorcist")).toContain("mutation audit");
    expect(prompt("lazarus-exorcist")).toContain("Approve a PR export only when");
  });
});

describe("skills/*/SKILL.md", () => {
  const expected: Record<string, string[]> = {
    "resurrect-repo": ["resurrect", "legacy", "commonjs", "es5", "modernize"],
    "prove-parity-and-mutants": ["parity", "mutation", "exorcist", "fuzz", "tsc"],
  };
  const dirs = fs.readdirSync(path.join(root, "skills"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

  it("ships exactly the two manifest skills", () => {
    expect(dirs).toEqual(Object.keys(expected).sort());
  });

  it.each(Object.keys(expected))("%s has valid YAML frontmatter: name, description, triggers, always", (dir) => {
    const text = readText(`skills/${dir}/SKILL.md`);
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    expect(m, "frontmatter block").not.toBeNull();
    const fm = rec(parseYaml(m?.[1] ?? ""));
    expect(Object.keys(fm).sort()).toEqual(["always", "description", "name", "triggers"]);
    expect(fm["name"]).toBe(dir);
    expect(typeof fm["description"]).toBe("string");
    expect(String(fm["description"]).length).toBeGreaterThan(40);
    expect(fm["triggers"]).toEqual(expected[dir]);
    expect(fm["always"]).toBe(false);
    expect(text.slice(m?.[0].length ?? 0).trim().length).toBeGreaterThan(500);
  });

  it("documents the real Lazarus workflow and invariants", () => {
    const repo = readText("skills/resurrect-repo/SKILL.md");
    for (const s of ["npm run resurrect --", "--entry <file>", "POST /api/resurrect", "POST /api/resurrect-graph", "tsc --strict: 0 errors", "POST /api/export-bundle"]) expect(repo).toContain(s);
    const proof = readText("skills/prove-parity-and-mutants/SKILL.md");
    for (const s of ["`-0`", "`NaN`", "32-bit `| 0` overflow", "POST <studio>/api/mutation-audit", "baselineVerified", "truncation-sabotage", "equality-flip"]) expect(proof).toContain(s);
    // The invariants it states hold in this engine.
    expect(Object.is((-0.5) | 0, 0)).toBe(true);
    expect(Object.is(Math.trunc(-0.5), -0)).toBe(true);
    expect(Object.is(Math.trunc(-0.5) || 0, 0)).toBe(true);
    expect(Number.NaN | 0).toBe(0);
    expect(2 ** 31 | 0).toBe(-2147483648);
    expect(Infinity | 0).toBe(0);
  });
});

describe("ui/dist/index.mjs (committed ESM bundle)", () => {
  const bundlePath = path.join(root, "ui", "dist", "index.mjs");
  const EXTERNAL = new Set(["react", "react-dom", "react/jsx-runtime", "lucide-react", "@kirocrew/app-sdk", "@kirocrew/app-sdk/ui"]);

  it("exists, is non-empty and parses as an ES module", () => {
    expect(fs.existsSync(bundlePath)).toBe(true);
    const code = fs.readFileSync(bundlePath, "utf8");
    expect(code.length).toBeGreaterThan(1000);
    expect(() => parse(code, { ecmaVersion: "latest", sourceType: "module" })).not.toThrow();
  });

  it("imports React and the SDK from the host and bundles neither", () => {
    const code = fs.readFileSync(bundlePath, "utf8");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    const imports = ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value));
    expect(imports.sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const i of imports) expect(EXTERNAL.has(i), i).toBe(true);
    // No dynamic imports, no relative chunks: the host loads exactly one file.
    expect(code).not.toMatch(/\bimport\s*\(/);
    // Fingerprints of a bundled React or a bundled copy of the SDK.
    for (const marker of ["__SECRET_INTERNALS", "__CLIENT_INTERNALS", "react.production", "react.development", "react-jsx-runtime", "ReactCurrentOwner", "window.__kirocrew_modules"]) expect(code, marker).not.toContain(marker);
    // Exactly one export: the page component as default.
    const exports = ast.body.filter((n) => n.type === "ExportNamedDeclaration" || n.type === "ExportDefaultDeclaration");
    expect(exports).toHaveLength(1);
    expect(code).toMatch(/export \{\s*LazarusCrewPage as default\s*\};/);
  });

  it("is up to date with the sources (rebuild with cd ui && npm run build)", () => {
    const built = fs.statSync(bundlePath).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) {
      if (f.endsWith(".d.ts")) continue;
      expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    }
  });

  it("vite.config.ts keeps every host module external", () => {
    const cfg = readText("ui/vite.config.ts");
    for (const e of EXTERNAL) expect(cfg).toContain(`"${e}"`);
    expect(cfg).toContain('fileName: () => "index.mjs"');
    expect(cfg).toContain('formats: ["es"]');
  });

  it("is committed: ui/dist is not git-ignored and the SDK is not a dependency", () => {
    const ignore = readText(".gitignore").split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
    for (const l of ignore) expect(["dist", "dist/", "ui/dist", "ui/dist/", "*.mjs"]).not.toContain(l);
    const pkg = readJson("ui/package.json");
    const deps = { ...rec(pkg["dependencies"]), ...rec(pkg["devDependencies"]) };
    expect(Object.keys(deps).some((d) => d.startsWith("@kirocrew/"))).toBe(false);
    expect(fs.existsSync(path.join(root, "ui", "node_modules", "@kirocrew"))).toBe(false);
  });
});

describe("ui TypeScript", () => {
  it("npx tsc --noEmit -p ui passes with 0 errors", () => {
    const tsc = path.join(root, "ui", "node_modules", "typescript", "bin", "tsc");
    expect(fs.existsSync(tsc), "run cd ui && npm install first").toBe(true);
    const r = spawnSync(process.execPath, [tsc, "--noEmit", "-p", "ui"], { cwd: root, encoding: "utf8", timeout: 120_000 });
    expect(r.stdout + r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Studio client (ui/src/lazarus-client.ts), offline with an injected fetch
// ---------------------------------------------------------------------------
describe("ui/src/App.tsx", () => {
  it("never re-runs its initial load because of an unstable SDK client (no fetch loop)", () => {
    const src = readText("ui/src/App.tsx");
    // Effects must not depend on the object returned by useAppApi(): the SDK does not document it as memoized.
    for (const m of src.matchAll(/useEffect\(\(\) => \{[\s\S]*?\}, \[([^\]]*)\]\);/g)) expect((m[1] ?? "").split(",").map((d) => d.trim())).not.toContain("api");
    expect(src).toContain("const apiRef = useRef(api);");
    expect(src).not.toMatch(/\bapi\.(get|post|put|patch|del)\(/);
  });
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sse = (frames: unknown[], split = 7): Response => {
  const text = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("");
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < text.length; i += split) c.enqueue(enc.encode(text.slice(i, i + split)));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
};
const BASE = "https://studio.example";
function studio(routes: Record<string, (init: RequestInit | undefined) => Response | Promise<Response>>): { fetch: FetchLike; calls: Array<{ url: string; body: unknown }> } {
  const calls: Array<{ url: string; body: unknown }> = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      const route = routes[url.replace(BASE, "")];
      return route === undefined ? json({ error: "not found" }, 404) : route(init);
    },
  };
}
const RESULT = {
  success: true,
  name: "legacy-int-halve",
  modernCode: "const half = Math.trunc(n / 2) || 0;\nhalf;",
  attempts: 2,
  fuzzReport: { totalRuns: 100 },
  typecheck: { passed: true, errorCount: 0, filesChecked: 1, tsVersion: "7.0.2" },
};

describe("lazarus-client", () => {
  it("normalizes the Studio URL: https only (http for localhost), no credentials", () => {
    expect(normalizeStudioUrl("https://lazarus-yf0a.onrender.com/some/path?x=1")).toBe("https://lazarus-yf0a.onrender.com");
    expect(normalizeStudioUrl("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeStudioUrl("http://127.0.0.1:3000/")).toBe("http://127.0.0.1:3000");
    for (const bad of ["", "   ", "not a url", "http://lazarus.example", "ftp://x", "javascript:alert(1)", "file:///etc/passwd", "https://u:p@lazarus.example", 5, null]) {
      expect(() => normalizeStudioUrl(bad), String(bad)).toThrow(StudioError);
    }
  });

  it("verifies a specimen live: scan -> resurrect (SSE) -> mutation audit", async () => {
    const steps: string[] = [];
    const s = studio({
      "/api/scan": () => json({ parsed: true, kind: "script", schema: { n: "integer" }, signatures: ["n: number"] }),
      "/api/resurrect": () => sse([{ kind: "event", event: { type: "agent_started" } }, { kind: "result", result: RESULT }]),
      "/api/mutation-audit": () => json({ totalMutants: 3, killed: 3, survived: 0, killRatePercent: 100, baselineVerified: true, mutants: [] }),
    });
    const r = await verifySpecimen(BASE, { name: "legacy-int-halve", code: "var half = (n / 2) | 0; half;" }, { fetch: s.fetch, onStep: (x) => steps.push(x) });
    expect(steps).toEqual(["scan", "resurrect", "audit", "done"]);
    expect(r).toMatchObject({
      name: "legacy-int-halve",
      success: true,
      attempts: 2,
      fuzzRuns: 100,
      schema: { n: "integer" },
      typecheck: { passed: true, errorCount: 0, filesChecked: 1 },
      mutation: { ran: true, killed: 3, total: 3, survived: 0, killRatePercent: 100, baselineVerified: true },
    });
    expect(s.calls.map((c) => c.url)).toEqual([`${BASE}/api/scan`, `${BASE}/api/resurrect`, `${BASE}/api/mutation-audit`]);
    expect(s.calls[1]?.body).toMatchObject({ name: "legacy-int-halve", legacyCode: "var half = (n / 2) | 0; half;", schema: { n: "integer" } });
    expect(s.calls[2]?.body).toEqual({ legacyCode: "var half = (n / 2) | 0; half;", modernCode: RESULT.modernCode, schema: { n: "integer" }, seed: 1337 });
  });

  it("reports a failed parity with its counterexample and skips the audit", async () => {
    const s = studio({
      "/api/scan": () => json({ parsed: true, schema: { text: "string" } }),
      "/api/resurrect": () => sse([{ kind: "result", result: { ...RESULT, success: false, fuzzReport: { totalRuns: 37, counterexample: { reason: "Output mismatch: legacy=0 vs modern=-0" } } } }]),
    });
    const r = await verifySpecimen(BASE, { name: "x", code: "var y = 1; y;" }, { fetch: s.fetch });
    expect(r).toMatchObject({ success: false, fuzzRuns: 37, counterexample: "Output mismatch: legacy=0 vs modern=-0", mutation: { ran: false } });
    expect(s.calls.some((c) => c.url.endsWith("/api/mutation-audit"))).toBe(false);
  });

  it("keeps the parity result when only the audit fails, and says why", async () => {
    const s = studio({
      "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }),
      "/api/resurrect": () => sse([{ kind: "result", result: RESULT }]),
      "/api/mutation-audit": () => json({ error: "Another mutation audit is running" }, 429),
    });
    const r = await verifySpecimen(BASE, { name: "x", code: "var h = (n / 2) | 0; h;" }, { fetch: s.fetch });
    expect(r.success).toBe(true);
    expect(r.mutation).toEqual({ ran: false, reason: "Mutation audit: HTTP 429: Another mutation audit is running" });
  });

  it.each([
    ["an unparseable snippet", { "/api/scan": () => json({ parsed: false, parseError: "Unexpected token (1:4)" }) }, "invalid-input", "does not parse"],
    ["a snippet with nothing to fuzz", { "/api/scan": () => json({ parsed: true, schema: {} }) }, "invalid-input", "no function or input"],
    ["an HTTP error with a message", { "/api/scan": () => json({ error: "Body must be { legacyCode: string }" }, 400) }, "http", "HTTP 400: Body must be"],
    ["a proxy error page", { "/api/scan": () => new Response("<html>502 Bad Gateway</html>", { status: 502 }) }, "http", "HTTP 502"],
    ["a stream error frame", { "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }), "/api/resurrect": () => sse([{ kind: "error", message: "sandbox crashed" }]) }, "http", "sandbox crashed"],
    ["a stream without a result", { "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }), "/api/resurrect": () => sse([{ kind: "event", event: {} }]) }, "protocol", "ended without a result"],
    ["a malformed stream", { "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }), "/api/resurrect": () => new Response("data: {nope\n\n", { status: 200 }) }, "protocol", "malformed event"],
    ["a resurrect HTTP error", { "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }), "/api/resurrect": () => json({ error: "legacyCode and schema are required" }, 400) }, "http", "legacyCode and schema are required"],
  ] as const)("fails cleanly on %s", async (_label, routes, kind, text) => {
    const s = studio(routes as Record<string, () => Response>);
    let error: unknown;
    try {
      await verifySpecimen(BASE, { name: "x", code: "var y = n | 0; y;" }, { fetch: s.fetch });
    } catch (err: unknown) {
      error = err;
    }
    expect(error).toBeInstanceOf(StudioError);
    expect((error as StudioError).kind).toBe(kind);
    expect((error as StudioError).message).toContain(text);
  });

  it("maps a browser-blocked (CORS) or unreachable call to a network error that says so", async () => {
    const blocked: FetchLike = async () => {
      throw new TypeError("Failed to fetch");
    };
    const err = await verifySpecimen(BASE, { name: "x", code: "var y = 1; y;" }, { fetch: blocked }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StudioError);
    expect((err as StudioError).kind).toBe("network");
    expect((err as StudioError).message).toContain("CORS");
  });

  it("refuses an invalid URL or an empty / oversized snippet before any request", async () => {
    const s = studio({});
    for (const [url, code] of [["http://lazarus.example", "var y = 1; y;"], [BASE, "   "], [BASE, "x".repeat(64_001)]] as const) {
      await expect(verifySpecimen(url, { name: "x", code }, { fetch: s.fetch })).rejects.toBeInstanceOf(StudioError);
    }
    expect(s.calls).toEqual([]);
  });

  it("times out a hung resurrection and aborts the request", async () => {
    let signal: AbortSignal | undefined;
    const s: FetchLike = async (url, init) => {
      if (url.endsWith("/api/scan")) return json({ parsed: true, schema: { n: "integer" } });
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    };
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 50);
    const err = await verifySpecimen(BASE, { name: "x", code: "var y = n | 0; y;" }, { fetch: s, signal: ctl.signal }).catch((e: unknown) => e);
    expect((err as StudioError).kind).toBe("aborted");
    expect(signal?.aborted).toBe(true);
  });

  it("parses SSE frames split across arbitrary chunk boundaries and CRLF line endings", async () => {
    for (const split of [1, 3, 11, 1000]) {
      expect(await readResurrectStream(sse([{ kind: "event", event: { n: 1 } }, { kind: "result", result: { ok: split } }], split))).toEqual({ ok: split });
    }
    const crlf = new Response(`data: ${JSON.stringify({ kind: "result", result: { crlf: true } })}\r\n\r\n`, { status: 200 });
    expect(await readResurrectStream(crlf)).toEqual({ crlf: true });
  });

  it("health: online, reachable without CORS, or offline", async () => {
    expect(await checkStudio(BASE, { fetch: async () => json({ status: "ok", service: "lazarus-operating-table" }) })).toMatchObject({ state: "online", service: "lazarus-operating-table" });
    const noCors: FetchLike = async (_url, init) => {
      if (init?.mode === "no-cors") return new Response(null, { status: 200 });
      throw new TypeError("Failed to fetch");
    };
    expect(await checkStudio(BASE, { fetch: noCors })).toMatchObject({ state: "reachable-no-cors" });
    const down: FetchLike = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect((await checkStudio(BASE, { fetch: down })).state).toBe("offline");
    expect(await checkStudio("http://evil.example", { fetch: down })).toMatchObject({ state: "offline" });
    expect((await checkStudio(BASE, { fetch: async () => json({ status: "down" }) })).state).toBe("offline");
  });

  it("builds the Studio's #specimen= lab link for the built-in specimens, capped at 4 KB", () => {
    expect(SPECIMENS.map((s) => s.id).slice(0, 7)).toEqual(["stringHash32", "legacy-int-halve", "legacyReadConfigCb", "legacySubclassMeter", "legacyPromiseChain", "legacyLeakyMutator", "legacyUnsafeMerge"]);
    for (const s of SPECIMENS) {
      const link = studioLabLink(DEFAULT_STUDIO_URL, s);
      expect(link?.startsWith("https://lazarus-yf0a.onrender.com/#specimen=")).toBe(true);
      const b64 = (link ?? "").split("#specimen=")[1] ?? "";
      expect(b64).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(JSON.parse(Buffer.from(b64, "base64url").toString("utf8"))).toEqual({ v: 1, name: s.name, code: s.code });
    }
    expect(studioLabLink(DEFAULT_STUDIO_URL, { name: "big", code: "var x = 1;\n".repeat(400) })).toBeUndefined();
    expect(studioLabLink("http://evil.example", SPECIMENS[0] ?? { name: "", code: "" })).toBeUndefined();
    expect(studioLabLink(DEFAULT_STUDIO_URL, { name: "<b>x</b>", code: "1;" })).toContain("#specimen=");
    expect(MAX_LINK_CHARS).toBe(4096);
  });
});

describe("repository", () => {
  it("has an MIT LICENSE for Ashlesha Anjarkar, 2026", () => {
    const license = readText("LICENSE");
    expect(license.startsWith("MIT License")).toBe(true);
    expect(license).toContain("Copyright (c) 2026 Ashlesha Anjarkar");
  });

  it("README has the install commands, a screenshot placeholder and the link back to Lazarus", () => {
    const readme = readText("README.md");
    expect(readme).toContain("kirocrew app install https://github.com/anjarkar25-max/lazarus-kiro-crew.git --ref main");
    expect(readme).toContain("http://localhost:5476/api/apps/install");
    expect(readme).toContain("https://github.com/anjarkar25-max/lazarus");
    expect(readme).toMatch(/screenshot/i);
  });

  it("has the crew-app-standards steering file", () => {
    const steering = readText(".kiro/steering/crew-app-standards.md");
    for (const s of ["app.json", "external", "ui/dist/index.mjs", "permissions.api"]) expect(steering).toContain(s);
  });
});

// ---------------------------------------------------------------------------
// Lazarus V13 sync: Naive AI trap, Ed25519 certificate verification, error-first callback specimen
// ---------------------------------------------------------------------------
const SIGNATURE = { payload: { legacySha256: "a".repeat(64), resurrectedSha256: "b".repeat(64), paritySummary: "exact Object.is parity, 100 fuzz runs, 2 attempts", mutantsKilled: null, tscStrictErrors: 0, issuedAt: "2026-01-01T00:00:00.000Z" }, signatureB64: "c2ln", publicKeyPem: "-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n", keyId: "0e3366a1c87de918" };
/** A Studio whose /api/verify-certificate accepts exactly one resurrected code, like the real one. */
const verifyRoute = (goodCode: string) => (init: RequestInit | undefined): Response => {
  const body = JSON.parse(String(init?.body)) as { resurrectedCode: string };
  const valid = body.resurrectedCode === goodCode;
  return json({ valid, reason: valid ? "Ed25519 signature and SHA-256 digest verified" : "Digest mismatch: the code differs from the signed SHA-256", expectedDigest: "e".repeat(64), actualDigest: valid ? "e".repeat(64) : "f".repeat(64), keyId: SIGNATURE.keyId, trustedKey: true });
};
describe("lazarus-client: POST /api/compare-naive (Naive AI trap)", () => {
  const TRAP = {
    naiveCode: "let half = Math.floor(n / 2);\nhalf;",
    rewrites: [{ rule: "bitor0-floor", why: "Math.floor rounds toward -Infinity", before: "n / 2 | 0", after: "Math.floor(n / 2)" }],
    passed: false,
    totalRuns: 100,
    schema: { n: "integer" },
    counterexample: { input: "n = -3", inputs: { n: -3 }, legacyOutput: "-1", naiveOutput: "-2", reason: "Output mismatch: legacy=-1 vs modern=-2" },
  };
  it("maps a failed parity to a trap, and sends the legacy code, a seed and an optional schema", async () => {
    const s = studio({ "/api/compare-naive": () => json(TRAP) });
    const r = await compareNaive(BASE, { name: "h", code: "var half = (n / 2) | 0; half;", schema: { n: "integer" } }, { fetch: s.fetch });
    expect(r).toMatchObject({ trap: true, totalRuns: 100, naiveCode: TRAP.naiveCode, counterexample: { input: "n = -3", legacyOutput: "-1", naiveOutput: "-2" } });
    expect(r.rewrites).toEqual(TRAP.rewrites);
    expect(s.calls).toEqual([{ url: `${BASE}/api/compare-naive`, body: { legacyCode: "var half = (n / 2) | 0; half;", seed: 1337, schema: { n: "integer" } } }]);
  });
  it("reports a -0 and a 32-bit overflow counterexample exactly as the Studio formats it", async () => {
    const minusZero = { ...TRAP, counterexample: { ...TRAP.counterexample, input: "n = -0", legacyOutput: "+0", naiveOutput: "-0" } };
    const overflow = { ...TRAP, counterexample: { ...TRAP.counterexample, input: 'text = "0000000000000000000000000000000000000000"', legacyOutput: "338917376", naiveOutput: "7.220840233776351e+59" } };
    for (const [answer, out] of [[minusZero, "-0"], [overflow, "7.220840233776351e+59"]] as const) {
      const r = await compareNaive(BASE, { name: "x", code: "var y = n | 0; y;" }, { fetch: studio({ "/api/compare-naive": () => json(answer) }).fetch });
      expect(r.trap && r.counterexample.naiveOutput).toBe(out);
    }
  });
  it("reports no trap when the naive rewrite matched, and omits the schema when none was given", async () => {
    const s = studio({ "/api/compare-naive": () => json({ naiveCode: "x", rewrites: [], passed: true, totalRuns: 0, note: "No naive-trap pattern in this specimen" }) });
    const r = await compareNaive(BASE, { name: "x", code: "var y = 1; y;" }, { fetch: s.fetch });
    expect(r).toMatchObject({ trap: false, note: "No naive-trap pattern in this specimen", rewrites: [] });
    expect(s.calls[0]?.body).toEqual({ legacyCode: "var y = 1; y;", seed: 1337 });
  });
  it.each([
    ["an HTTP error with a message", () => json({ error: "A naive comparison is already running", code: "BUSY" }, 429), "http", "HTTP 429: A naive comparison is already running"],
    ["an unexpected answer", () => json({ nope: true }), "protocol", "unexpected answer"],
    ["a divergence without a counterexample", () => json({ passed: false, rewrites: [], naiveCode: "x" }), "protocol", "without a counterexample"],
  ] as const)("fails cleanly on %s", async (_label, route, kind, text) => {
    const err = await compareNaive(BASE, { name: "x", code: "var y = n | 0; y;" }, { fetch: studio({ "/api/compare-naive": route }).fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StudioError);
    expect((err as StudioError).kind).toBe(kind);
    expect((err as StudioError).message).toContain(text);
  });
  it("refuses an invalid URL or an empty snippet before any request", async () => {
    const s = studio({});
    await expect(compareNaive("http://lazarus.example", { name: "x", code: "1;" }, { fetch: s.fetch })).rejects.toBeInstanceOf(StudioError);
    await expect(compareNaive(BASE, { name: "x", code: "  " }, { fetch: s.fetch })).rejects.toBeInstanceOf(StudioError);
    expect(s.calls).toEqual([]);
  });
});
describe("lazarus-client: POST /api/verify-certificate (Ed25519) and the 1-byte tamper test", () => {
  const CODE = "const half = Math.trunc(n / 2) || 0;\nhalf;";
  it("reads a signature block and rejects malformed ones", () => {
    expect(readSignature(SIGNATURE)).toEqual(SIGNATURE);
    for (const bad of [undefined, null, "x", {}, { ...SIGNATURE, payload: "p" }, { ...SIGNATURE, signatureB64: "" }, { ...SIGNATURE, publicKeyPem: 5 }, { ...SIGNATURE, keyId: undefined }]) expect(readSignature(bad), JSON.stringify(bad)).toBeUndefined();
  });
  it("posts the payload, signature, key and code, and returns the Studio's verdict", async () => {
    const s = studio({ "/api/verify-certificate": verifyRoute(CODE) });
    const ok = await verifyCertificate(BASE, { signature: SIGNATURE, resurrectedCode: CODE, legacyCode: "var h = 1;" }, { fetch: s.fetch });
    expect(ok).toMatchObject({ valid: true, keyId: SIGNATURE.keyId, trustedKey: true });
    expect(s.calls[0]).toEqual({ url: `${BASE}/api/verify-certificate`, body: { payload: SIGNATURE.payload, signatureB64: SIGNATURE.signatureB64, publicKeyPem: SIGNATURE.publicKeyPem, resurrectedCode: CODE, legacyCode: "var h = 1;" } });
    const bad = await verifyCertificate(BASE, { signature: SIGNATURE, resurrectedCode: `${CODE} ` }, { fetch: s.fetch });
    expect(bad).toMatchObject({ valid: false, reason: expect.stringContaining("Digest mismatch") });
    expect(bad.expectedDigest).not.toBe(bad.actualDigest);
    expect(s.calls[1]?.body).not.toHaveProperty("legacyCode");
  });
  it.each([
    ["a 400 for a bad request", () => json({ error: "Invalid verification request: signatureB64: Too small" }, 400), "http", "HTTP 400"],
    ["a non-JSON answer", () => new Response("<html>old studio</html>", { status: 404 }), "http", "HTTP 404"],
    ["an unexpected answer", () => json({ ok: true }), "protocol", "unexpected answer"],
  ] as const)("fails cleanly on %s", async (_label, route, kind, text) => {
    const err = await verifyCertificate(BASE, { signature: SIGNATURE, resurrectedCode: CODE }, { fetch: studio({ "/api/verify-certificate": route }).fetch }).catch((e: unknown) => e);
    expect((err as StudioError).kind).toBe(kind);
    expect((err as StudioError).message).toContain(text);
  });
  it("flipOneChar changes exactly one character and keeps the length", () => {
    for (const code of [CODE, "9", "z", "Z", "// only punctuation: ;;;", "x", "", "   "]) {
      const flipped = flipOneChar(code);
      expect(flipped, JSON.stringify(code)).not.toBe(code);
      if (code !== "") {
        expect(flipped.length).toBe(code.length);
        let diff = 0;
        for (let i = 0; i < code.length; i++) if (code[i] !== flipped[i]) diff++;
        expect(diff).toBe(1);
      }
    }
  });
  it("testTamper: detected when the intact copy verifies and the changed copy is rejected", async () => {
    const s = studio({ "/api/verify-certificate": verifyRoute(CODE) });
    const t = await testTamper(BASE, SIGNATURE, CODE, { fetch: s.fetch });
    expect(t.detected).toBe(true);
    expect(t.intact.valid).toBe(true);
    expect(t.tampered.valid).toBe(false);
    const sent = s.calls.map((c) => (c.body as { resurrectedCode: string }).resurrectedCode);
    expect(sent[0]).toBe(CODE);
    expect(sent[1]).toBe(flipOneChar(CODE));
  });
  it("testTamper: not detected when a Studio accepts the changed copy, or when the intact copy fails", async () => {
    const lax = studio({ "/api/verify-certificate": () => json({ valid: true, reason: "ok", expectedDigest: "a", actualDigest: "a", keyId: "k" }) });
    expect((await testTamper(BASE, SIGNATURE, CODE, { fetch: lax.fetch })).detected).toBe(false);
    const wrongCode = studio({ "/api/verify-certificate": verifyRoute("something else") });
    expect((await testTamper(BASE, SIGNATURE, CODE, { fetch: wrongCode.fetch })).detected).toBe(false);
  });
});
describe("lazarus-client: verifySpecimen with V13 results", () => {
  it("keeps the exact request sequence and attaches the signature block when the Studio sent one", async () => {
    const s = studio({
      "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }),
      "/api/resurrect": () => sse([{ kind: "result", result: { ...RESULT, certificate: { id: "LZ-1", signature: SIGNATURE } } }]),
      "/api/mutation-audit": () => json({ totalMutants: 2, killed: 2, survived: 0, killRatePercent: 100, baselineVerified: true }),
    });
    const r = await verifySpecimen(BASE, { name: "legacy-int-halve", code: "var half = (n / 2) | 0; half;" }, { fetch: s.fetch });
    expect(r.certificate).toEqual(SIGNATURE);
    expect(r.asyncCallback).toBeUndefined();
    expect(s.calls.map((c) => c.url)).toEqual([`${BASE}/api/scan`, `${BASE}/api/resurrect`, `${BASE}/api/mutation-audit`]);
  });
  it("leaves certificate unset for a Studio that does not sign (older than V13)", async () => {
    const s = studio({ "/api/scan": () => json({ parsed: true, schema: { n: "integer" } }), "/api/resurrect": () => sse([{ kind: "result", result: RESULT }]), "/api/mutation-audit": () => json({ totalMutants: 1, killed: 1, baselineVerified: true }) });
    expect((await verifySpecimen(BASE, { name: "x", code: "var h = (n / 2) | 0; h;" }, { fetch: s.fetch })).certificate).toBeUndefined();
  });
  it("resurrects legacyReadConfigCb with its own schema and skips the synchronous-only mutation audit", async () => {
    const specimen = SPECIMENS.find((x) => x.id === "legacyReadConfigCb");
    expect(specimen).toBeDefined();
    const s = studio({
      "/api/scan": () => json({ parsed: true, schema: { text: "string", cb: "json" } }),
      "/api/resurrect": () => sse([{ kind: "result", result: { ...RESULT, name: "legacyReadConfigCb", attempts: 1, asyncCallback: { entry: "legacyReadConfigCb", params: ["text"] }, certificate: { signature: SIGNATURE } } }]),
    });
    const r = await verifySpecimen(BASE, { name: specimen?.name ?? "", code: specimen?.code ?? "", ...(specimen?.schema !== undefined ? { schema: specimen.schema } : {}) }, { fetch: s.fetch });
    expect(r).toMatchObject({ success: true, asyncCallback: true, schema: { text: "string" }, mutation: { ran: false } });
    expect(r.mutation.ran === false && r.mutation.reason).toContain("Error-first callback");
    expect(s.calls.some((c) => c.url.endsWith("/api/mutation-audit"))).toBe(false);
    expect(s.calls[1]?.body).toMatchObject({ name: "legacyReadConfigCb", schema: { text: "string" } });
  });
});
describe("V13 specimens, skills, dashboard and bundle invariants", () => {
  it("ships legacyReadConfigCb as a built-in specimen after the existing two, and it parses", () => {
    const s = SPECIMENS[2];
    expect(s?.id).toBe("legacyReadConfigCb");
    expect(s?.schema).toEqual({ text: "string" });
    expect(s?.code).toContain("module.exports = legacyReadConfigCb;");
    expect(s?.code).toContain("function legacyReadConfigCb(text, cb)");
    expect(() => parse(s?.code ?? "", { ecmaVersion: "latest", sourceType: "script" })).not.toThrow();
    expect(new Set(SPECIMENS.map((x) => x.id)).size).toBe(SPECIMENS.length);
  });
  it("skills reference lazarus audit, /api/compare-naive, /api/verify-certificate and legacyReadConfigCb", () => {
    const repo = readText("skills/resurrect-repo/SKILL.md");
    const proof = readText("skills/prove-parity-and-mutants/SKILL.md");
    for (const s of ["lazarus audit <dir>", "legacyReadConfigCb", "POST /api/compare-naive"]) expect(repo, s).toContain(s);
    for (const s of ["lazarus audit", "POST <studio>/api/compare-naive", "POST <studio>/api/verify-certificate", "legacyReadConfigCb", "TAMPER DETECTED"]) expect(proof, s).toContain(s);
  });
  it("the dashboard exposes the Naive AI trap, the Ed25519 status and the 1-byte tamper test", () => {
    const src = readText("ui/src/App.tsx");
    for (const s of ["compareNaive(", "verifyCertificate(", "testTamper(", "Test 1-Byte Tamper", "TAMPER DETECTED", "VERIFIED", "NAIVE AI TRAP CAUGHT", "UNSIGNED"]) expect(src, s).toContain(s);
    expect(src).not.toContain("dangerouslySetInnerHTML");
  });
  it("app.json gained no dependency, permission or UI field for V13", () => {
    expect(Object.keys(app).sort()).toEqual(["agents", "author", "contributes", "crons", "description", "displayName", "highlights", "license", "minKiroCrewVersion", "name", "permissions", "repo", "setup", "skills", "tags", "ui", "version"]);
    expect(app["permissions"]).toEqual({ api: ["/api/status", "/api/crons", "/api/apps/lazarus-crew/config"], events: ["notification", "slots"], mcpTools: ["cron_list", "cron_add"], storage: true, cron: true, network: true });
    expect(rec(app["ui"])["entry"]).toBe("dist/index.mjs");
  });
  it("the rebuilt bundle is newer than every ui/src file, imports only host modules and contains no preview code", () => {
    const bundlePath = path.join(root, "ui", "dist", "index.mjs");
    const built = fs.statSync(bundlePath).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    const code = fs.readFileSync(bundlePath, "utf8");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const s of ["compareNaive", "/api/compare-naive", "/api/verify-certificate", "Test 1-Byte Tamper", "legacyReadConfigCb"]) expect(code, s).toContain(s);
    for (const s of ["mock-sdk", "mock-ui", "preview", "kc-frame", "/__preview", "react-dom"]) expect(code, s).not.toContain(s);
  });
});

// ---------------------------------------------------------------------------
// V17 Crew Mission Control: Lazarus V14 to V16 parity
// ---------------------------------------------------------------------------
const PERF = { iterations: 4096, legacyMedianUs: 3.8, resurrectedMedianUs: 3.4, legacyOpsPerSec: 263157, resurrectedOpsPerSec: 294117, ratio: 1.12, verdict: "faster", inputs: 16, elapsedMs: 140, budgetMs: 136 };
const FINDINGS = [
  { ruleId: "LAZ003", ruleName: "Prototype inheritance", level: "warning", severity: "medium", uri: "ledger.cjs", line: 12, message: "prototype assignment", fix: "Use a class.", snippet: { startLine: 11, lines: ["a", "b", "c"] } },
  { ruleId: "LAZ001", ruleName: "Int32 truncation", level: "error", severity: "high", uri: "ledger.cjs", line: 30, message: "x | 0 truncation", fix: "Math.trunc(x) || 0 is not equivalent past 2^31.", snippet: { startLine: 29, lines: ["d", "e", "f"] } },
  { ruleId: "LAZ001", ruleName: "Int32 truncation", level: "error", severity: "high", uri: "audit.cjs", line: 4, message: "x | 0 truncation", fix: "Math.trunc(x) || 0 is not equivalent past 2^31.", snippet: { startLine: 3, lines: ["g", "h"] } },
  { ruleId: "LAZ006", ruleName: "Require cycle", level: "note", severity: "info", uri: "index.cjs", line: 1, message: "cycle", fix: "Break the cycle.", snippet: { startLine: 1, lines: ["i"] } },
];
const SARIF_LOG = { version: "2.1.0", $schema: "https://json.schemastore.org/sarif-2.1.0.json", runs: [{ tool: { driver: { name: "lazarus" } }, results: [] }] };
const AUDIT = {
  source: { kind: "example", name: "legacy-circular-ledger" },
  sarif: SARIF_LOG,
  summary: {
    directory: "legacy-circular-ledger",
    files: 3,
    readiness: 61,
    grade: "C",
    totals: { high: 2, medium: 1, info: 1 },
    total: 4,
    byRule: ["LAZ001", "LAZ002", "LAZ003", "LAZ004", "LAZ005", "LAZ006", "LAZ007"].map((id, i) => ({ id, name: id, title: `Rule ${id}`, level: i === 0 ? "error" : "warning", count: id === "LAZ001" ? 2 : id === "LAZ003" || id === "LAZ006" ? 1 : 0 })),
    entry: "index.cjs",
    cycles: [["a.cjs", "b.cjs"]],
  },
  findings: FINDINGS,
};
describe("V17 specimens: five built-ins in order, with their schemas", () => {
  it("appends legacySubclassMeter and legacyPromiseChain after legacyReadConfigCb", () => {
    expect(SPECIMENS.map((x) => x.id).slice(0, 7)).toEqual(["stringHash32", "legacy-int-halve", "legacyReadConfigCb", "legacySubclassMeter", "legacyPromiseChain", "legacyLeakyMutator", "legacyUnsafeMerge"]);
    const meter = SPECIMENS[3];
    const chain = SPECIMENS[4];
    expect(meter?.schema).toEqual({ factor: "integer", a: "integer", b: "integer" });
    expect(meter?.code).toContain("Object.create(Meter.prototype)");
    expect(meter?.code).toContain("Meter.call(this, unit)");
    expect(meter?.code).toContain("Math.max.apply(null");
    expect(chain?.schema).toEqual({ text: "string" });
    expect(chain?.code).toContain(".then(function (level)");
    expect(chain?.code).toContain(".catch(function (err)");
    expect(chain?.code).toContain("module.exports = legacyPromiseChain;");
    for (const x of SPECIMENS) {
      expect(() => parse(x.code, { ecmaVersion: "latest", sourceType: "script" }), x.id).not.toThrow();
      expect(studioLabLink(DEFAULT_STUDIO_URL, x), x.id).toBeDefined();
    }
  });
  it("resurrects legacyPromiseChain with its schema, skips the synchronous-only audit and keeps the V13 request sequence", async () => {
    const x = SPECIMENS.find((v) => v.id === "legacyPromiseChain");
    const s = studio({
      "/api/scan": () => json({ parsed: true, schema: { text: "string", extra: "json" } }),
      "/api/resurrect": () => sse([{ kind: "result", result: { ...RESULT, name: "legacyPromiseChain", asyncCallback: { kind: "promise-chain", entry: "legacyPromiseChain" }, ruleBlame: [{ rule: "promise-async", status: "applied", sites: 1, reason: "r", legacyLines: [], resurrectedLines: [] }] } }]),
    });
    const r = await verifySpecimen(BASE, { name: x?.name ?? "", code: x?.code ?? "", ...(x?.schema !== undefined ? { schema: x.schema } : {}) }, { fetch: s.fetch });
    expect(r).toMatchObject({ success: true, asyncCallback: true, schema: { text: "string" }, mutation: { ran: false }, rules: { applied: ["promise-async"], rolledBack: [] } });
    expect(s.calls.map((c) => c.url)).toEqual([`${BASE}/api/scan`, `${BASE}/api/resurrect`]);
  });
  it("runs the mutation audit for legacySubclassMeter (synchronous) with its three-parameter schema", async () => {
    const x = SPECIMENS.find((v) => v.id === "legacySubclassMeter");
    const s = studio({
      "/api/scan": () => json({ parsed: true, schema: { factor: "integer" } }),
      "/api/resurrect": () => sse([{ kind: "result", result: { ...RESULT, name: "legacySubclassMeter" } }]),
      "/api/mutation-audit": () => json({ totalMutants: 3, killed: 3, survived: 0, killRatePercent: 100, baselineVerified: true }),
    });
    const r = await verifySpecimen(BASE, { name: x?.name ?? "", code: x?.code ?? "", ...(x?.schema !== undefined ? { schema: x.schema } : {}) }, { fetch: s.fetch });
    expect(r.mutation).toMatchObject({ ran: true, killed: 3, total: 3 });
    expect(s.calls[2]?.body).toMatchObject({ schema: { factor: "integer", a: "integer", b: "integer" } });
  });
  it("readRules separates kept rules from rolled-back ones and ignores malformed entries", () => {
    expect(readRules([{ rule: "bitor-trunc", status: "rolled-back" }, { rule: "var-const", status: "applied" }, { rule: "var-const", status: "applied" }, { nope: 1 }, "x"])).toEqual({ applied: ["var-const"], rolledBack: ["bitor-trunc"] });
    expect(readRules(undefined)).toBeUndefined();
  });
});
describe("lazarus-client: POST /api/perf-parity (Performance Parity)", () => {
  it("sends the legacy and resurrected code with the schema and returns ratio, medians and verdict", async () => {
    const s = studio({ "/api/perf-parity": () => json(PERF) });
    const p = await perfParity(BASE, { legacyCode: "var h = (n / 2) | 0; h;", modernCode: "Math.trunc(n / 2) || 0", schema: { n: "integer" } }, { fetch: s.fetch });
    expect(p).toMatchObject({ skipped: false, ratio: 1.12, legacyMedianUs: 3.8, resurrectedMedianUs: 3.4, verdict: "faster", iterations: 4096, inputs: 16 });
    expect(s.calls).toEqual([{ url: `${BASE}/api/perf-parity`, body: { legacyCode: "var h = (n / 2) | 0; h;", modernCode: "Math.trunc(n / 2) || 0", schema: { n: "integer" } } }]);
    if (!p.skipped) expect(perfLabel(p)).toBe("1.12x \u00b7 3.4\u00b5s vs 3.8\u00b5s");
  });
  it("omits the schema when none is given, and reports a skip as a result", async () => {
    const s = studio({ "/api/perf-parity": () => json({ skipped: true, reason: "The code is not a benchmarkable function." }) });
    expect(await perfParity(BASE, { legacyCode: "a", modernCode: "b" }, { fetch: s.fetch })).toEqual({ skipped: true, reason: "The code is not a benchmarkable function." });
    expect(s.calls[0]?.body).toEqual({ legacyCode: "a", modernCode: "b" });
  });
  it("rejects invalid input before any request, and an answer without numbers or with an unknown verdict", async () => {
    const s = studio({ "/api/perf-parity": () => json({ ...PERF, verdict: "blazing" }) });
    await expect(perfParity(BASE, { legacyCode: " ", modernCode: "b" }, { fetch: s.fetch })).rejects.toMatchObject({ kind: "invalid-input" });
    await expect(perfParity(BASE, { legacyCode: "a", modernCode: "x".repeat(64_001) }, { fetch: s.fetch })).rejects.toMatchObject({ kind: "invalid-input" });
    expect(s.calls).toHaveLength(0);
    await expect(perfParity(BASE, { legacyCode: "a", modernCode: "b" }, { fetch: s.fetch })).rejects.toMatchObject({ kind: "protocol" });
    const noNumbers = studio({ "/api/perf-parity": () => json({ verdict: "parity" }) });
    await expect(perfParity(BASE, { legacyCode: "a", modernCode: "b" }, { fetch: noNumbers.fetch })).rejects.toMatchObject({ kind: "protocol" });
  });
  it("maps HTTP and network failures to typed errors and refuses an unsafe Studio URL", async () => {
    const busy = studio({ "/api/perf-parity": () => json({ error: "A performance benchmark is already running" }, 429) });
    await expect(perfParity(BASE, { legacyCode: "a", modernCode: "b" }, { fetch: busy.fetch })).rejects.toMatchObject({ kind: "http", status: 429 });
    const down: FetchLike = () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(perfParity(BASE, { legacyCode: "a", modernCode: "b" }, { fetch: down })).rejects.toMatchObject({ kind: "network" });
    await expect(perfParity("http://evil.example", { legacyCode: "a", modernCode: "b" })).rejects.toMatchObject({ kind: "invalid-url" });
  });
});
describe("lazarus-client: POST /api/audit-sarif (SARIF 2.1.0 Risk Audit)", () => {
  it("lists the three example repositories and the download file name", () => {
    expect([...SARIF_EXAMPLES]).toEqual(["legacy-circular-ledger", "legacy-invoice-engine", "legacy-text-pipeline"]);
    expect(SARIF_FILE).toBe("lazarus-crew-audit.sarif");
  });
  it("audits an example repository: sends only { example } and reads findings, counts and the SARIF log", async () => {
    const s = studio({ "/api/audit-sarif": () => json(AUDIT) });
    const a = await auditSarif(BASE, { example: "legacy-circular-ledger" }, { fetch: s.fetch });
    expect(s.calls[0]?.body).toEqual({ example: "legacy-circular-ledger" });
    expect(a).toMatchObject({ source: { kind: "example", name: "legacy-circular-ledger" }, total: 4, files: 3, readiness: 61, grade: "C", totals: { high: 2, medium: 1, info: 1 } });
    expect(a.byRule.map((r) => r.id)).toEqual(["LAZ001", "LAZ002", "LAZ003", "LAZ004", "LAZ005", "LAZ006", "LAZ007"]);
    expect(a.findings).toHaveLength(4);
    expect(a.sarif).toEqual(SARIF_LOG);
  });
  it("audits the active specimen code: sends only { code }", async () => {
    const s = studio({ "/api/audit-sarif": () => json({ ...AUDIT, source: { kind: "code", name: "specimen.js" } }) });
    const a = await auditSarif(BASE, { code: "var h = (n / 2) | 0;" }, { fetch: s.fetch });
    expect(s.calls[0]?.body).toEqual({ code: "var h = (n / 2) | 0;" });
    expect(a.source).toEqual({ kind: "code", name: "specimen.js" });
  });
  it("rejects bad sources before any request", async () => {
    const s = studio({ "/api/audit-sarif": () => json(AUDIT) });
    await expect(auditSarif(BASE, { code: "  " }, { fetch: s.fetch })).rejects.toMatchObject({ kind: "invalid-input" });
    await expect(auditSarif(BASE, { code: "x".repeat(64_001) }, { fetch: s.fetch })).rejects.toMatchObject({ kind: "invalid-input" });
    await expect(auditSarif(BASE, { code: "a", example: "legacy-circular-ledger" } as never, { fetch: s.fetch })).rejects.toMatchObject({ kind: "invalid-input" });
    await expect(auditSarif(BASE, {} as never, { fetch: s.fetch })).rejects.toMatchObject({ kind: "invalid-input" });
    expect(s.calls).toHaveLength(0);
  });
  it("says a Studio without the route needs V16, and passes an unknown-example 404 through", async () => {
    const old = studio({});
    await expect(auditSarif(BASE, { code: "var a;" }, { fetch: old.fetch })).rejects.toThrow(/needs Lazarus V16/);
    const unknown = studio({ "/api/audit-sarif": () => json({ error: 'Unknown example "nope"' }, 404) });
    await expect(auditSarif(BASE, { example: "nope" }, { fetch: unknown.fetch })).rejects.toThrow(/Unknown example/);
    const bad = studio({ "/api/audit-sarif": () => json({ nothing: true }) });
    await expect(auditSarif(BASE, { code: "var a;" }, { fetch: bad.fetch })).rejects.toMatchObject({ kind: "protocol" });
  });
  it("groups findings by severity, then rule id, then file and line; and renders the .sarif text", async () => {
    const s = studio({ "/api/audit-sarif": () => json(AUDIT) });
    const a = await auditSarif(BASE, { example: "legacy-circular-ledger" }, { fetch: s.fetch });
    const groups = groupFindings(a.findings);
    expect(groups.map((g) => [g.severity, g.count])).toEqual([["high", 2], ["medium", 1], ["info", 1]]);
    expect(groups[0]?.rules.map((r) => r.ruleId)).toEqual(["LAZ001"]);
    expect(groups[0]?.rules[0]?.findings.map((f) => f.uri)).toEqual(["audit.cjs", "ledger.cjs"]);
    expect(groupFindings([])).toEqual([]);
    const text = sarifFileText(a.sarif);
    expect(text.endsWith("}\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(SARIF_LOG);
  });
});
describe("V17 handoff state (Archaeologist -> Necromancer -> Exorcist)", () => {
  const report = (over: Partial<VerifyReport> = {}): VerifyReport => ({
    name: "half", schema: { n: "integer" }, success: true, attempts: 2, fuzzRuns: 100, typecheck: { passed: true, errorCount: 0, filesChecked: 1 },
    mutation: { ran: true, killed: 4, total: 4, survived: 0, killRatePercent: 100, baselineVerified: true }, modernCode: "Math.trunc(n / 2) || 0",
    rules: { applied: ["var-const"], rolledBack: ["bitor-trunc"] }, ...over,
  });
  const base: HandoffInput = { started: true, busy: false, reached: "done", error: "", report: report(), naive: { state: "ok", value: { trap: true, counterexample: { input: "n = -0", legacyOutput: "0", naiveOutput: "-0", reason: "r" }, naiveCode: "", rewrites: [], totalRuns: 100 } }, perf: { state: "ok", value: { skipped: false, ratio: 1.12, legacyMedianUs: 3.8, resurrectedMedianUs: 3.4, verdict: "faster", iterations: 1, inputs: 1 } }, cert: { state: "ok", value: { valid: true, reason: "ok", expectedDigest: "e", actualDigest: "e", keyId: "k" } }, tamper: { state: "idle" } };
  const status = (i: HandoffInput): string[] => handoffOf(i).map((s) => s.status);
  it("is three pending stages before a verification starts", () => {
    const stages = handoffOf({ ...base, started: false, report: null, reached: null });
    expect(stages.map((s) => s.label)).toEqual(["Archaeologist", "Necromancer", "Exorcist"]);
    expect(stages.map((s) => s.status)).toEqual(["pending", "pending", "pending"]);
    expect(stages.every((s) => s.facts.length === 0)).toBe(true);
  });
  it("follows the run step by step", () => {
    const running = (reached: HandoffInput["reached"]): HandoffInput => ({ ...base, busy: true, reached, report: null, naive: { state: "idle" }, perf: { state: "idle" }, cert: { state: "idle" } });
    expect(status(running("scan"))).toEqual(["running", "pending", "pending"]);
    expect(status(running("resurrect"))).toEqual(["done", "running", "pending"]);
    expect(status(running("audit"))).toEqual(["done", "running", "pending"]);
  });
  it("is all done with every fact when the run is complete: parity, rules, mutants, Perf Parity, Naive AI trap and Ed25519", () => {
    const stages = handoffOf(base);
    expect(stages.map((s) => s.status)).toEqual(["done", "done", "done"]);
    expect(stages[0]?.facts[0]).toBe("AST scanned: the snippet parses");
    expect(stages[1]?.facts).toEqual(["2 attempts", "tsc --strict: 0 errors", "rules applied: var-const", "rules rolled back: bitor-trunc"]);
    const ex = stages[2]?.facts ?? [];
    expect(ex).toEqual(expect.arrayContaining(["Object.is parity: PROVEN (100 fuzz runs)", "Mutants killed: 4/4 (100%)", "Naive AI trap: caught", "Perf Parity: 1.12x \u00b7 3.4\u00b5s vs 3.8\u00b5s (faster)", "Ed25519: VERIFIED"]));
  });
  it("shows the Exorcist running while the follow-up checks are in flight", () => {
    expect(status({ ...base, perf: { state: "running" } })[2]).toBe("running");
    expect(status({ ...base, naive: { state: "running" } })[2]).toBe("running");
  });
  it("warns for a survivor, a slower rewrite or an unsigned Studio, and does not warn when a check is skipped by design", () => {
    const survivor = report({ mutation: { ran: true, killed: 3, total: 4, survived: 1, killRatePercent: 75, baselineVerified: true } });
    expect(status({ ...base, report: survivor })[2]).toBe("warn");
    expect(status({ ...base, perf: { state: "ok", value: { skipped: false, ratio: 0.6, legacyMedianUs: 1, resurrectedMedianUs: 1.6, verdict: "slower", iterations: 1, inputs: 1 } } })[2]).toBe("warn");
    expect(status({ ...base, cert: { state: "skipped", reason: "unsigned" } })[2]).toBe("warn");
    expect(handoffOf({ ...base, cert: { state: "skipped", reason: "unsigned" } })[2]?.facts).toContain("Ed25519: UNSIGNED");
    const asyncRun: HandoffInput = { ...base, report: report({ asyncCallback: true, mutation: { ran: false, reason: "async" } }), naive: { state: "skipped", reason: "sync only" }, perf: { state: "skipped", reason: "sync only" } };
    expect(status(asyncRun)).toEqual(["done", "done", "done"]);
    expect(handoffOf(asyncRun)[2]?.facts).toEqual(expect.arrayContaining(["Mutants: not run (async)", "Naive AI trap: not run (sync only)", "Perf Parity: not run (sync only)"]));
  });
  it("fails the Exorcist for unproven parity, a rejected signature, an unverified baseline or an undetected tamper", () => {
    const bad = handoffOf({ ...base, report: report({ success: false, counterexample: "n = -0" }) });
    expect(bad.map((s) => s.status)).toEqual(["done", "failed", "failed"]);
    expect(bad[2]?.facts).toEqual(["Object.is parity: NOT PROVEN", "counterexample: n = -0"]);
    expect(status({ ...base, cert: { state: "ok", value: { valid: false, reason: "r", expectedDigest: "e", actualDigest: "f", keyId: "k" } } })[2]).toBe("failed");
    expect(status({ ...base, report: report({ mutation: { ran: true, killed: 0, total: 3, survived: 3, killRatePercent: 0, baselineVerified: false } }) })[2]).toBe("failed");
    const intact = { valid: true, reason: "r", expectedDigest: "e", actualDigest: "e", keyId: "k" };
    expect(status({ ...base, tamper: { state: "ok", value: { intact, tampered: intact, detected: false } } })[2]).toBe("failed");
    expect(handoffOf({ ...base, tamper: { state: "ok", value: { intact, tampered: { ...intact, valid: false }, detected: true } } })[2]?.facts).toContain("1-byte tamper: detected");
  });
  it("marks the stage that failed or was cancelled, with the error as the fact", () => {
    const scanFail = handoffOf({ ...base, report: null, reached: "scan", error: "The snippet does not parse: x", naive: { state: "idle" }, perf: { state: "idle" }, cert: { state: "idle" } });
    expect(scanFail.map((s) => s.status)).toEqual(["failed", "pending", "pending"]);
    expect(scanFail[0]?.facts).toEqual(["The snippet does not parse: x"]);
    const resurrectFail = handoffOf({ ...base, report: null, reached: "resurrect", error: "Resurrection: no answer within 60 s." });
    expect(resurrectFail.map((s) => s.status)).toEqual(["done", "failed", "pending"]);
    const cancelled = handoffOf({ ...base, report: null, reached: "resurrect", error: "" });
    expect(cancelled[1]?.facts).toEqual(["Cancelled before a result"]);
  });
  it("never invents rules for a Studio older than V15", () => {
    expect(handoffOf({ ...base, report: report({ rules: undefined as never }) })[1]?.facts).toContain("rules applied / rolled back: not reported by this Studio");
  });
});
describe("V17 dashboard, skills and bundle invariants", () => {
  const src = readText("ui/src/App.tsx");
  it("the dashboard has the handoff bar, Performance Parity next to the other checks, and the SARIF panel with download", () => {
    for (const s of ["handoffOf(", "HandoffBar", "perfParity(", "PerfParityBlock", "Perf Parity:", "auditSarif(", "SARIF 2.1.0 Risk Audit", "Run SARIF Audit", "Download .sarif", "SARIF_FILE", "createObjectURL", "revokeObjectURL", "groupFindings(", "SARIF_EXAMPLES", "Active specimen", "aria-expanded"]) expect(src, s).toContain(s);
    expect(src).not.toContain("dangerouslySetInnerHTML");
    expect(src.indexOf("<NaiveTrap")).toBeLessThan(src.indexOf("<PerfParityBlock"));
    expect(src.indexOf("<PerfParityBlock")).toBeLessThan(src.indexOf("<Signature"));
    expect(src.indexOf("{started && <HandoffBar")).toBeLessThan(src.indexOf("<VerifyResult report"));
  });
  it("the five specimen buttons come from SPECIMENS and the Studio calls stay at https or localhost only", () => {
    expect(src).toContain("SPECIMENS.map((s) =>");
    expect(readText("ui/src/lazarus-client.ts")).toContain('"/api/perf-parity"');
    expect(readText("ui/src/lazarus-client.ts")).toContain('"/api/audit-sarif"');
  });
  it("skills mention --sarif, /api/audit-sarif, /api/perf-parity, circular CommonJS and the ES5 idiom and Promise-chain lifters", () => {
    const repo = readText("skills/resurrect-repo/SKILL.md");
    const proof = readText("skills/prove-parity-and-mutants/SKILL.md");
    for (const s of ["--sarif", "POST <studio>/api/audit-sarif", "Circular CommonJS", "ES5 idioms", "Promise chains", "legacySubclassMeter", "legacyPromiseChain", "legacy-circular-ledger"]) expect(repo, s).toContain(s);
    for (const s of ["--sarif", "POST <studio>/api/perf-parity", "POST <studio>/api/audit-sarif", "circular CommonJS", "legacySubclassMeter", "legacyPromiseChain", "legacyReadConfigCb"]) expect(proof, s).toContain(s);
  });
  it("app.json is unchanged in shape: no new permission, dependency or UI field", () => {
    expect(app["permissions"]).toEqual({ api: ["/api/status", "/api/crons", "/api/apps/lazarus-crew/config"], events: ["notification", "slots"], mcpTools: ["cron_list", "cron_add"], storage: true, cron: true, network: true });
    expect(rec(app["ui"])["entry"]).toBe("dist/index.mjs");
    const pkg = readJson("package.json");
    expect(Object.keys(rec(pkg["dependencies"]))).toEqual([]);
    expect(Object.keys(rec(pkg["devDependencies"])).sort()).toEqual(["@types/node", "acorn", "react", "react-dom", "typescript", "vitest", "yaml"]);
  });
  it("the rebuilt bundle is newer than every ui/src file, keeps the host modules external and has no preview code", () => {
    const bundlePath = path.join(root, "ui", "dist", "index.mjs");
    const built = fs.statSync(bundlePath).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    const code = fs.readFileSync(bundlePath, "utf8");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const s of ["/api/perf-parity", "/api/audit-sarif", "lazarus-crew-audit.sarif", "Run SARIF Audit", "Download .sarif", "legacySubclassMeter", "legacyPromiseChain", "Archaeologist", "Necromancer", "Exorcist"]) expect(code, s).toContain(s);
    for (const s of ["mock-sdk", "mock-ui", "preview", "kc-frame", "/__preview", "react-dom", "PROXIED_API_PATHS"]) expect(code, s).not.toContain(s);
  });
});

// ---------------------------------------------------------------------------
// V18 Crew Policy and Audit Log: purity pillar, Policy Gate, Signed Verification Audit Ledger
// ---------------------------------------------------------------------------
const PURITY = { globalLeaksDetected: ["total"], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: true, legacyLeakedGlobals: ["total"], samples: 6, proven: true, details: ["x"] };
const GOOD_MUTATION = { ran: true, killed: 5, total: 5, survived: 0, killRatePercent: 100, baselineVerified: true } as const;
type ReportOverride = { [K in keyof VerifyReport]?: VerifyReport[K] | undefined };
const makeReport = (over: ReportOverride = {}): VerifyReport => {
  const merged: Record<string, unknown> = { name: "legacyLeakyMutator", schema: { list: "json", factor: "integer" }, success: true, attempts: 1, fuzzRuns: 80, mutation: GOOD_MUTATION, modernCode: "let total = 0;", purity: readPurity(PURITY), ...over };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return merged as unknown as VerifyReport;
};
const ALL_ON: CrewPolicy = { requireFullMutantKill: true, blockOnGlobalLeaks: true, readOnlyNightlyAudit: true };

describe("V18 specimens: six built-ins, the sixth is legacyLeakyMutator", () => {
  it("appends legacyLeakyMutator after legacyPromiseChain with its schema, and the source still parses and leaks", () => {
    expect(SPECIMENS.map((x) => x.id).slice(0, 7)).toEqual(["stringHash32", "legacy-int-halve", "legacyReadConfigCb", "legacySubclassMeter", "legacyPromiseChain", "legacyLeakyMutator", "legacyUnsafeMerge"]);
    const s = SPECIMENS[5];
    expect(s?.schema).toEqual({ list: "json", factor: "integer" });
    expect(s?.code).toContain("total = 0;");
    expect(s?.code).toContain("list[i] = list[i] * factor;");
    expect(s?.code).toContain("module.exports = legacyLeakyMutator;");
    expect(() => parse(s?.code ?? "", { ecmaVersion: "latest", sourceType: "script" })).not.toThrow();
    for (const x of SPECIMENS) expect(studioLabLink(DEFAULT_STUDIO_URL, x), x.id).toBeDefined();
    expect(new Set(SPECIMENS.map((x) => x.id)).size).toBe(SPECIMENS.length);
  });
});
describe("lazarus-client V18: the purityProof of /api/resurrect", () => {
  it("reads a proven proof, and reports leaks that were not eliminated", () => {
    expect(readPurity(PURITY)).toEqual({ globalLeaksDetected: ["total"], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: true, samples: 6, proven: true });
    expect(readPurity({ ...PURITY, globalLeaksEliminated: false, proven: true })?.proven).toBe(false);
    expect(readPurity({ ...PURITY, prototypeSafe: false })?.proven).toBe(false);
    expect(readPurity({ ...PURITY, proven: false })?.proven).toBe(false);
  });
  it("ignores a missing or malformed proof instead of inventing one", () => {
    for (const bad of [undefined, null, "x", [], {}, { ...PURITY, globalLeaksDetected: [1] }, { ...PURITY, prototypeSafe: "yes" }, { globalLeaksDetected: [], globalLeaksEliminated: true, prototypeSafe: true }]) expect(readPurity(bad), JSON.stringify(bad)).toBeUndefined();
  });
  it("attaches the proof to the verification report only when the Studio sent one, and keeps the request sequence", async () => {
    const routes = (extra: Record<string, unknown>) =>
      studio({
        "/api/scan": () => json({ parsed: true, schema: { list: "json", factor: "integer" } }),
        "/api/resurrect": () => sse([{ kind: "result", result: { ...RESULT, name: "legacyLeakyMutator", ...extra } }]),
        "/api/mutation-audit": () => json({ totalMutants: 5, killed: 5, survived: 0, killRatePercent: 100, baselineVerified: true }),
      });
    const spec = SPECIMENS[5];
    const withProof = routes({ purityProof: PURITY });
    const r = await verifySpecimen(BASE, { name: spec?.name ?? "", code: spec?.code ?? "", ...(spec?.schema !== undefined ? { schema: spec.schema } : {}) }, { fetch: withProof.fetch });
    expect(r.purity).toMatchObject({ proven: true, globalLeaksDetected: ["total"], samples: 6 });
    expect(withProof.calls.map((c) => c.url)).toEqual([`${BASE}/api/scan`, `${BASE}/api/resurrect`, `${BASE}/api/mutation-audit`]);
    expect(withProof.calls[1]?.body).toMatchObject({ name: "legacyLeakyMutator", schema: { list: "json", factor: "integer" } });
    const older = routes({});
    const r2 = await verifySpecimen(BASE, { name: "x", code: "var h = (n / 2) | 0; h;" }, { fetch: older.fetch });
    expect(r2.purity).toBeUndefined();
  });
  it("names the verdict: PROVEN, NOT PROVEN, not measured (sync without a proof) and n/a (async, multi-export)", () => {
    expect(purityVerdict(makeReport())).toBe("PROVEN");
    expect(purityVerdict(makeReport({ purity: { ...(readPurity(PURITY) as PuritySummary), proven: false } }))).toBe("NOT PROVEN");
    expect(purityVerdict(makeReport({ purity: undefined }))).toBe("not measured");
    expect(purityVerdict(makeReport({ purity: undefined, asyncCallback: true }))).toBe("n/a");
    expect(purityVerdict(makeReport({ purity: undefined, mutation: { ran: false, reason: "Multi-export module: run the audit per function in the Studio." } }))).toBe("n/a");
    expect(purityLine(readPurity(PURITY) as PuritySummary)).toBe("Fixed 1 leak (total) \u00b7 prototypes untouched \u00b7 inputs identical (legacy mutates them)");
    expect(purityLine({ ...(readPurity(PURITY) as PuritySummary), globalLeaksDetected: [], legacyMutatesInput: false })).toBe("No global leak \u00b7 prototypes untouched \u00b7 inputs identical");
    expect(purityLine({ ...(readPurity(PURITY) as PuritySummary), globalLeaksEliminated: false, prototypeSafe: false, inputMutationParity: false })).toContain("STILL LEAKING");
  });
});
describe("Crew Guardrail Policies and the Policy Gate (evaluatePolicy)", () => {
  it("reads the saved policy: only an exact true turns a toggle on", () => {
    expect(readPolicy({ requireFullMutantKill: true, blockOnGlobalLeaks: "yes", readOnlyNightlyAudit: 1 })).toEqual({ requireFullMutantKill: true, blockOnGlobalLeaks: false, readOnlyNightlyAudit: false });
    expect(readPolicy(undefined)).toEqual(DEFAULT_POLICY);
    expect(readPolicy("x")).toEqual({ requireFullMutantKill: false, blockOnGlobalLeaks: false, readOnlyNightlyAudit: false });
  });
  it("PASSES a proven run with every policy on", () => {
    const v = evaluatePolicy(ALL_ON, { report: makeReport() });
    expect(v).toMatchObject({ pass: true, reasons: [], label: "Policy Gate: PASS" });
  });
  it("blocks on unproven parity whatever the policy says", () => {
    const v = evaluatePolicy(DEFAULT_POLICY, { report: makeReport({ success: false }) });
    expect(v).toMatchObject({ pass: false, label: "Policy Gate: BLOCKED (parity not proven)" });
  });
  it("requireFullMutantKill: blocks on a survivor, an unverified baseline, no mutants or a failed audit; skips async and multi-export", () => {
    const policy: CrewPolicy = { ...DEFAULT_POLICY, requireFullMutantKill: true };
    const gate = (mutation: VerifyReport["mutation"], extra: Partial<VerifyReport> = {}) => evaluatePolicy(policy, { report: makeReport({ mutation, ...extra }) });
    expect(gate({ ...GOOD_MUTATION, killed: 4, survived: 1 }).label).toBe("Policy Gate: BLOCKED (1 of 5 mutants survived)");
    expect(gate({ ...GOOD_MUTATION, baselineVerified: false }).reasons).toEqual(["mutant audit baseline not verified"]);
    expect(gate({ ...GOOD_MUTATION, killed: 0, total: 0 }).reasons[0]).toContain("no mutant could be generated");
    expect(gate({ ran: false, reason: "Mutation audit: HTTP 500" }).label).toBe("Policy Gate: BLOCKED (mutant audit not run (Mutation audit: HTTP 500))");
    expect(gate({ ran: false, reason: "x" }, { asyncCallback: true })).toMatchObject({ pass: true });
    expect(gate({ ran: false, reason: "x" }, { asyncCallback: true }).notes[0]).toContain("not applicable");
    expect(gate({ ran: false, reason: "Multi-export module: run the audit per function in the Studio." }).pass).toBe(true);
    expect(gate(GOOD_MUTATION).pass).toBe(true);
    // The policy is off: a survivor does not block.
    expect(evaluatePolicy(DEFAULT_POLICY, { report: makeReport({ mutation: { ...GOOD_MUTATION, killed: 4, survived: 1 } }) }).pass).toBe(true);
  });
  it("blockOnGlobalLeaks: blocks a leak that remains and a synchronous run without a purity proof; skips async", () => {
    const policy: CrewPolicy = { ...DEFAULT_POLICY, blockOnGlobalLeaks: true };
    const leaking = makeReport({ purity: { ...(readPurity(PURITY) as PuritySummary), globalLeaksEliminated: false, proven: false } });
    expect(evaluatePolicy(policy, { report: leaking }).label).toBe("Policy Gate: BLOCKED (undeclared global leak remains: total)");
    expect(evaluatePolicy(policy, { report: makeReport({ purity: undefined }) }).reasons).toEqual(["purity not measured (this Studio predates Lazarus V18)"]);
    expect(evaluatePolicy(policy, { report: makeReport({ purity: undefined, asyncCallback: true }) })).toMatchObject({ pass: true });
    expect(evaluatePolicy(policy, { report: makeReport({ purity: undefined, asyncCallback: true }) }).notes[0]).toContain("not applicable");
    expect(evaluatePolicy(policy, { report: makeReport() }).pass).toBe(true);
    // Fixed leaks pass: detected but eliminated.
    expect(evaluatePolicy(policy, { report: makeReport({ purity: { ...(readPurity(PURITY) as PuritySummary), globalLeaksDetected: ["a", "b"] } }) }).pass).toBe(true);
  });
  it("readOnlyNightlyAudit: the shipped prompt passes, a prompt that asks for writes blocks", () => {
    const policy: CrewPolicy = { ...DEFAULT_POLICY, readOnlyNightlyAudit: true };
    expect(evaluatePolicy(policy, { report: makeReport() }).pass).toBe(true);
    expect(evaluatePolicy(policy, { report: makeReport(), nightlyPrompt: "Scan the folder. Do not modify any file." }).pass).toBe(true);
    expect(evaluatePolicy(policy, { report: makeReport(), nightlyPrompt: "Resurrect every file and commit the result." }).label).toBe("Policy Gate: BLOCKED (the nightly audit prompt is not read-only)");
    expect(evaluatePolicy(policy, { report: makeReport(), nightlyPrompt: "Scan the files. Do not modify any file, then push the report to main." }).pass).toBe(false);
    expect(evaluatePolicy(DEFAULT_POLICY, { report: makeReport(), nightlyPrompt: "commit everything" }).pass).toBe(true);
  });
  it("joins every reason in one BLOCKED label, in a fixed order", () => {
    const v = evaluatePolicy(ALL_ON, { report: makeReport({ mutation: { ...GOOD_MUTATION, killed: 3, survived: 2 }, purity: { ...(readPurity(PURITY) as PuritySummary), globalLeaksEliminated: false, proven: false } }), nightlyPrompt: "write the files" });
    expect(v.reasons).toEqual(["2 of 5 mutants survived", "undeclared global leak remains: total", "the nightly audit prompt is not read-only"]);
    expect(v.label).toBe("Policy Gate: BLOCKED (2 of 5 mutants survived; undeclared global leak remains: total; the nightly audit prompt is not read-only)");
  });
  it("the shipped prompt in the client is the cron message of app.json, and it is read-only", () => {
    const crons = arr(app["crons"]);
    expect(rec(crons[0])["message"]).toBe(NIGHTLY_AUDIT_PROMPT);
    expect(isReadOnlyPrompt(NIGHTLY_AUDIT_PROMPT)).toBe(true);
    expect(isReadOnlyPrompt("Scan everything")).toBe(false);
  });
  it("a blocked gate fails the Exorcist handoff step with the BLOCKED fact; a pass adds the PASS fact; purity is shown", () => {
    const base: HandoffInput = {
      started: true, busy: false, reached: "done", error: "", report: makeReport(),
      naive: { state: "skipped", reason: "x" }, perf: { state: "skipped", reason: "x" }, cert: { state: "ok", value: { valid: true, reason: "ok", expectedDigest: "e", actualDigest: "e", keyId: "k" } }, tamper: { state: "idle" },
    };
    const pass = handoffOf({ ...base, policy: evaluatePolicy(ALL_ON, { report: makeReport() }) });
    expect(pass[2]?.status).toBe("done");
    expect(pass[2]?.facts).toEqual(expect.arrayContaining(["Policy Gate: PASS", expect.stringContaining("Purity: PROVEN (Fixed 1 leak (total)")]));
    const blocked = handoffOf({ ...base, policy: evaluatePolicy(ALL_ON, { report: makeReport({ mutation: { ...GOOD_MUTATION, killed: 4, survived: 1 } }) }) });
    expect(blocked[2]?.status).toBe("failed");
    expect(blocked[2]?.facts).toContain("Policy Gate: BLOCKED (1 of 5 mutants survived)");
    const unproven = handoffOf({ ...base, report: makeReport({ success: false }), policy: evaluatePolicy(DEFAULT_POLICY, { report: makeReport({ success: false }) }) });
    expect(unproven[2]?.facts).toContain("Policy Gate: BLOCKED (parity not proven)");
    expect(handoffOf({ ...base, report: makeReport({ purity: { ...(readPurity(PURITY) as PuritySummary), proven: false } }) })[2]?.status).toBe("failed");
    expect(handoffOf({ ...base, report: makeReport({ purity: undefined }) })[2]?.facts).toContain("Purity: not measured");
  });
});
describe("Signed Verification Audit Ledger", () => {
  const gatePass = evaluatePolicy(ALL_ON, { report: makeReport() });
  const run = (over: Partial<LedgerRun> = {}): LedgerRun => ({
    now: new Date("2026-03-04T05:06:07.000Z"), specimenId: "legacyLeakyMutator", report: makeReport(),
    cert: { state: "ok", value: { valid: true, reason: "ok", expectedDigest: "e", actualDigest: "e", keyId: "0e3366a1c87de918" } },
    perf: { state: "ok", value: { skipped: false, ratio: 1.12, legacyMedianUs: 3.8, resurrectedMedianUs: 3.4, verdict: "faster", iterations: 1, inputs: 1 } },
    sarifFindings: 3, gate: gatePass, ...over,
  });
  it("records what the run produced: timestamp, specimen, parity, purity, mutants, perf, SARIF, Ed25519 key and status, gate", () => {
    expect(buildLedgerEntry(run())).toEqual({
      timestamp: "2026-03-04T05:06:07.000Z", specimenId: "legacyLeakyMutator", parity: "PROVEN", purity: "PROVEN", mutantKill: "5/5", perfRatio: 1.12, sarifFindings: 3,
      keyId: "0e3366a1c87de918", signature: "VERIFIED", policyGate: "PASS", policyDetail: "Policy Gate: PASS",
    });
  });
  it("never fills in a check that did not run: no mutants, no perf, no SARIF, unsigned, tamper, blocked", () => {
    const blocked = evaluatePolicy(ALL_ON, { report: makeReport({ success: false }) });
    const e = buildLedgerEntry(run({ report: makeReport({ success: false, mutation: { ran: false, reason: "x" }, purity: undefined }), cert: { state: "skipped", reason: "u" }, perf: { state: "skipped", reason: "x" }, sarifFindings: null, gate: blocked }));
    expect(e).toMatchObject({ parity: "NOT PROVEN", purity: "not measured", mutantKill: null, perfRatio: null, sarifFindings: null, signature: "UNSIGNED", policyGate: "BLOCKED", policyDetail: "Policy Gate: BLOCKED (parity not proven)" });
    expect(buildLedgerEntry(run({ cert: { state: "ok", value: { valid: false, reason: "r", expectedDigest: "e", actualDigest: "f", keyId: "k9" } } }))).toMatchObject({ signature: "TAMPER DETECTED", keyId: "k9" });
    expect(buildLedgerEntry(run({ cert: { state: "error", error: "down" } })).signature).toBe("unavailable");
    expect(buildLedgerEntry(run({ perf: { state: "ok", value: { skipped: true, reason: "x" } } })).perfRatio).toBeNull();
  });
  it("chains entries: each hash covers its fields and the previous hash, and the chain verifies", async () => {
    let ledger: LedgerEntry[] = [];
    for (let i = 0; i < 3; i++) ledger = await appendLedger(ledger, buildLedgerEntry(run({ specimenId: `s${i}` })));
    expect(ledger.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(ledger[0]?.prevHash).toBe(LEDGER_GENESIS);
    expect(ledger[1]?.prevHash).toBe(ledger[0]?.hash);
    expect(ledger[2]?.prevHash).toBe(ledger[1]?.hash);
    expect(new Set(ledger.map((e) => e.hash)).size).toBe(3);
    for (const e of ledger) expect(e.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyLedger(ledger)).toEqual({ intact: true });
    expect(await verifyLedger([])).toEqual({ intact: true });
    // Appending never mutates the ledger it was given.
    const before = JSON.stringify(ledger);
    await appendLedger(ledger, buildLedgerEntry(run()));
    expect(JSON.stringify(ledger)).toBe(before);
  });
  it("detects an edited entry, a removed middle entry and a reordered pair", async () => {
    let ledger: LedgerEntry[] = [];
    for (let i = 0; i < 4; i++) ledger = await appendLedger(ledger, buildLedgerEntry(run({ specimenId: `s${i}` })));
    const edited = ledger.map((e) => (e.seq === 2 ? { ...e, parity: "NOT PROVEN" as const } : e));
    expect(await verifyLedger(edited)).toEqual({ intact: false, brokenAt: 2 });
    const removed = ledger.filter((e) => e.seq !== 2);
    expect((await verifyLedger(removed)).intact).toBe(false);
    const swapped = [ledger[0], ledger[2], ledger[1], ledger[3]] as LedgerEntry[];
    expect((await verifyLedger(swapped)).intact).toBe(false);
    const gateFlipped = ledger.map((e) => (e.seq === 3 ? { ...e, policyGate: "BLOCKED" as const } : e));
    expect(await verifyLedger(gateFlipped)).toEqual({ intact: false, brokenAt: 3 });
  });
  it("keeps the newest 500 entries and the chain stays verifiable from the oldest kept one", async () => {
    let ledger: LedgerEntry[] = [];
    for (let i = 0; i < LEDGER_MAX_ENTRIES + 3; i++) ledger = await appendLedger(ledger, buildLedgerEntry(run({ specimenId: `s${i}` })));
    expect(ledger).toHaveLength(LEDGER_MAX_ENTRIES);
    expect(ledger[0]?.seq).toBe(4);
    expect(await verifyLedger(ledger)).toEqual({ intact: true });
  }, 60_000);
  it("exports the whole trail as JSON: format, count, chain head and every entry", async () => {
    let ledger: LedgerEntry[] = [];
    ledger = await appendLedger(ledger, buildLedgerEntry(run()));
    ledger = await appendLedger(ledger, buildLedgerEntry(run({ specimenId: "stringHash32" })));
    const text = ledgerJson(ledger, new Date("2026-03-04T06:00:00.000Z"));
    expect(text.endsWith("}\n")).toBe(true);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed).toMatchObject({ format: LEDGER_FORMAT, exportedAt: "2026-03-04T06:00:00.000Z", count: 2, chainHead: ledger[1]?.hash });
    expect(parsed["entries"]).toEqual(ledger);
    expect(LEDGER_FILE).toBe("lazarus-audit-ledger.json");
    expect(JSON.parse(ledgerJson([]))).toMatchObject({ count: 0, chainHead: LEDGER_GENESIS, entries: [] });
    // An export reads back and still verifies.
    expect(await verifyLedger(readLedger(parsed))).toEqual({ intact: true });
  });
  it("readLedger keeps only well-formed entries", async () => {
    const good = await appendLedger([], buildLedgerEntry(run()));
    expect(readLedger(good)).toEqual(good);
    expect(readLedger({ entries: [...good, { seq: "x" }, null, "y"] })).toEqual(good);
    expect(readLedger({ entries: [{ ...good[0], signature: "maybe" }] })).toEqual([]);
    expect(readLedger("nope")).toEqual([]);
    expect(readLedger(undefined)).toEqual([]);
  });
});
describe("V18 dashboard, skills, preview CSS and bundle invariants", () => {
  const src = readText("ui/src/App.tsx");
  it("the dashboard has the policy panel with the three toggles, the gate badge, the purity block and the ledger with export and clear", () => {
    for (const s of ["Crew Guardrail Policies", "Require 100% mutant kill before PR export", "Flag/fail if undeclared global leaks remain unfixed", "Keep scheduled weekday audit strictly read-only", "evaluateWithMemory(", "PolicyBadge", "PurityBlock", "Purity: ${verdict}", "Signed Verification Audit Ledger", "Export Ledger (.json)", "Clear", "appendLedger(", "buildLedgerEntry(", "verifyLedger(", "ledgerJson(", "LEDGER_FILE", "finishRun", "policy: gate ?? undefined", "readPolicy(src[\"policy\"])", "persistConfig(next)", "apiRef.current.put(CONFIG_PATH, next)"]) expect(src, s).toContain(s);
    expect(src).not.toContain("dangerouslySetInnerHTML");
    expect(src.indexOf("<PurityBlock")).toBeGreaterThan(src.indexOf("<PerfParityBlock"));
    expect(src.indexOf("<PurityBlock")).toBeLessThan(src.indexOf("<Signature"));
    for (const key of ["requireFullMutantKill", "blockOnGlobalLeaks", "readOnlyNightlyAudit"]) expect(src, key).toContain(key);
  });
  it("skills document the fifth pillar (global-leak-fix, purityProof, LAZ008) and the offline report", () => {
    const repo = readText("skills/resurrect-repo/SKILL.md");
    const proof = readText("skills/prove-parity-and-mutants/SKILL.md");
    for (const s of ["global-leak-fix", "LAZ008", "legacyLeakyMutator", "RESURRECTION_REPORT.html"]) expect(repo, s).toContain(s);
    for (const s of ["purityProof", "global-leak-fix", "LAZ008", "prototypeSafe", "inputMutationParity", "globalLeaksEliminated", "RESURRECTION_REPORT.html", "legacyLeakyMutator"]) expect(proof, s).toContain(s);
  });
  it("app.json gained no dependency, permission or UI field", () => {
    expect(Object.keys(app).sort()).toEqual(["agents", "author", "contributes", "crons", "description", "displayName", "highlights", "license", "minKiroCrewVersion", "name", "permissions", "repo", "setup", "skills", "tags", "ui", "version"]);
    expect(app["permissions"]).toEqual({ api: ["/api/status", "/api/crons", "/api/apps/lazarus-crew/config"], events: ["notification", "slots"], mcpTools: ["cron_list", "cron_add"], storage: true, cron: true, network: true });
    const pkg = readJson("package.json");
    expect(Object.keys(rec(pkg["dependencies"]))).toEqual([]);
  });
  it("the rebuilt bundle is newer than every ui/src file, keeps the host modules external and has no preview or mock code", () => {
    const bundlePath = path.join(root, "ui", "dist", "index.mjs");
    const built = fs.statSync(bundlePath).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    const code = fs.readFileSync(bundlePath, "utf8");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const s of ["Crew Guardrail Policies", "Signed Verification Audit Ledger", "Export Ledger (.json)", "lazarus-audit-ledger.json", "Policy Gate: PASS", "Policy Gate: BLOCKED", "legacyLeakyMutator", "purityProof", "blockOnGlobalLeaks"]) expect(code, s).toContain(s);
    for (const s of ["mock-sdk", "mock-ui", "preview", "kc-frame", "/__preview", "react-dom", "PROXIED_API_PATHS"]) expect(code, s).not.toContain(s);
  });
});
describe("V20 specimens: seven built-ins, the seventh is legacyUnsafeMerge", () => {
  it("appends legacyUnsafeMerge after legacyLeakyMutator with its schema, and the source parses and has the unguarded loop", () => {
    expect(SPECIMENS.map((x) => x.id).slice(0, 7)).toEqual(["stringHash32", "legacy-int-halve", "legacyReadConfigCb", "legacySubclassMeter", "legacyPromiseChain", "legacyLeakyMutator", "legacyUnsafeMerge"]);
    const s = SPECIMENS[6];
    expect(s?.name).toBe("legacyUnsafeMerge");
    expect(s?.schema).toEqual({ target: "json", source: "json" });
    expect(s?.code).toContain("for (var key in source)");
    expect(s?.code).toContain("target[key] = source[key];");
    expect(s?.code).toContain("module.exports = legacyUnsafeMerge;");
    expect(s?.code).not.toContain("__proto__");
    expect(s?.note).toContain("LAZ009");
    expect(() => parse(s?.code ?? "", { ecmaVersion: "latest", sourceType: "script" })).not.toThrow();
    for (const x of SPECIMENS) expect(studioLabLink(DEFAULT_STUDIO_URL, x), x.id).toBeDefined();
    expect(new Set(SPECIMENS.map((x) => x.id)).size).toBe(SPECIMENS.length);
  });
  it("is the same code as the Lazarus Studio preset (kept in step with the main repository)", () => {
    const s = SPECIMENS[6];
    expect(s?.code.split("\n")[0]).toBe("// ES5 deep merge: copies every key of source onto target and recurses into nested objects");
    expect(s?.code.split("\n")).toHaveLength(19);
  });
});

describe("V20 dashboard: Test PreToolUse Hook control, bundle and docs", () => {
  const src = readText("ui/src/App.tsx");
  it("puts the Hook Gate Tester inside the Crew Guardrail Policies card and renders both exit lines from simulateHookGate", () => {
    for (const s of ["Test PreToolUse Hook", "HookGateTester", "simulateHookGate(", "Before Resurrection:", "After Resurrection:", "hook-gate-before", "hook-gate-after", "pretooluse-lazarus-gate.mjs"]) expect(src, s).toContain(s);
    expect(src.indexOf("<HookGateTester")).toBeGreaterThan(src.indexOf("Crew Guardrail Policies"));
    expect(src.indexOf("<HookGateTester")).toBeLessThan(src.indexOf("Signed Verification Audit Ledger"));
    expect(src).not.toContain("dangerouslySetInnerHTML");
    const gate = readText("ui/src/hook-gate.ts");
    expect(gate).toContain('from "../../hooks/gate-policy.mjs"');
    expect(gate).toContain("evaluateGate(");
    expect(gate).toContain("exit 2 \\u00b7 BLOCKED: ");
    expect(gate).toContain("exit 0 \\u00b7 ALLOWED (");
  });
  it("shares one policy module between the hook and the dashboard, with no mock or preview code in ui/src", () => {
    const hook = readText("hooks/pretooluse-lazarus-gate.mjs");
    expect(hook).toContain('import("./gate-policy.mjs")');
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(readText(`ui/src/${f}`), f).not.toMatch(/preview|mock-sdk|mock-ui|__preview/i);
    expect(readText("hooks/gate-policy.mjs")).not.toMatch(/preview|mock-sdk|mock-ui/i);
  });
  it("the rebuilt bundle is newer than every ui/src file, keeps the host modules external and has the tester but no preview or mock code", () => {
    const bundlePath = path.join(root, "ui", "dist", "index.mjs");
    const built = fs.statSync(bundlePath).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    const code = fs.readFileSync(bundlePath, "utf8");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const s of ["Test PreToolUse Hook", "legacyUnsafeMerge", "evaluateGate", "Crew Guardrail Policies"]) expect(code, s).toContain(s);
    for (const s of ["mock-sdk", "mock-ui", "preview", "kc-frame", "/__preview", "react-dom", "PROXIED_API_PATHS"]) expect(code, s).not.toContain(s);
  });
  it("app.json keeps its manifest keys and permissions", () => {
    expect(Object.keys(app).sort()).toEqual(["agents", "author", "contributes", "crons", "description", "displayName", "highlights", "license", "minKiroCrewVersion", "name", "permissions", "repo", "setup", "skills", "tags", "ui", "version"]);
    expect(app["ui"]).toMatchObject({ entry: "dist/index.mjs" });
  });
});
describe("V22 specimens: nine built-ins, the eighth and ninth are the Studio's V21 and V22 presets", () => {
  it("lists the nine ids in order with their schemas", () => {
    expect(SPECIMENS).toHaveLength(10);
    expect(SPECIMENS.map((x) => x.id)).toEqual(["stringHash32", "legacy-int-halve", "legacyReadConfigCb", "legacySubclassMeter", "legacyPromiseChain", "legacyLeakyMutator", "legacyUnsafeMerge", "legacyFrankensteinEngine", "legacyBufferPacket", "legacyRedosValidator"]);
    expect(new Set(SPECIMENS.map((x) => x.id)).size).toBe(10);
    for (const x of SPECIMENS) {
      expect(x.name, x.id).toBe(x.id);
      expect(x.label, x.id).toBe(x.id);
      expect(studioLabLink(DEFAULT_STUDIO_URL, x), x.id).toBeDefined();
      expect(() => parse(x.code, { ecmaVersion: "latest", sourceType: "script" }), x.id).not.toThrow();
    }
    expect(SPECIMENS[7]?.schema).toEqual({ qty: "integer", rate: "integer", tag: "json", meta: "json" });
    expect(SPECIMENS[8]?.schema).toEqual({ type: "integer", text: "string", seed: "integer" });
  });
  it("legacyFrankensteinEngine combines | 0, the LAZ008 leak, the LAZ009 copy loop and JSDoc typeof guards, as the Studio preset does", () => {
    const s = SPECIMENS[7];
    expect(s?.code.split("\n")[0]).toBe("// ES5 pricing ledger: hoisted vars, 32-bit truncation, a leaked accumulator, an unguarded metadata copy");
    expect(s?.code.split("\n")).toHaveLength(52);
    for (const part of ["  ledgerTotal = 0;", "for (var key in meta)", "copy[key] = meta[key];", "keys + i) | 0", "@param {string|number} tag", 'typeof tag === "string"', "@returns {number}", "module.exports = legacyFrankensteinEngine;"]) expect(s?.code, part).toContain(part);
    expect(s?.code).not.toMatch(/\b(let|const|async|await|class)\b|=>/);
    expect(s?.note).toMatch(/LAZ008/);
    expect(s?.note).toMatch(/LAZ009/);
  });
  it("legacyBufferPacket has the DEP0005 new Buffer() calls and the bitwise checksum, as the Studio preset does", () => {
    const s = SPECIMENS[8];
    expect(s?.code.split("\n")[0]).toBe("// ES5 binary packet encoder (Node.js 0.10 era): [type][length hi][length lo][payload...][checksum]");
    expect(s?.code.split("\n")).toHaveLength(24);
    expect([...(s?.code ?? "").matchAll(/new Buffer\(/g)]).toHaveLength(2);
    for (const part of ['new Buffer(text, "utf8")', "new Buffer(payload.length + 4)", "((sum << 5) - sum + payload[i]) | 0", "(payload.length >> 8) & 0xff", "(sum >>> 0)", "module.exports = legacyBufferPacket;"]) expect(s?.code, part).toContain(part);
    expect(s?.note).toContain("LAZ011");
  });
});
describe("V22 dashboard: Branch Coverage and Type Alchemist V2 badges, Crew Memory, bundle and docs", () => {
  const src = readText("ui/src/App.tsx");
  const readme = readText("README.md");
  it("shows both V21 badges in the live summary and both ledger columns, with n/a for a missing metric", () => {
    for (const s of ["branchesProvenText(report.branchCoverage)", "typesInferredText(report.typeInference)", 'data-testid="v21-badges"', '"Branches", "Types"', 'e.branches ?? "n/a"', 'e.types ?? "n/a"']) expect(src, s).toContain(s);
    const client = readText("ui/src/lazarus-client.ts");
    for (const s of ["Branches Proven: n/a", "Types Inferred: n/a", "Types Inferred: ${t.inferredAnnotations} strict (${t.anyCount} any)", 'result["branchCoverage"]', 'result["typeInference"]']) expect(client, s).toContain(s);
  });
  it("renders the Crew Memory card and feeds the live memory to the Policy Gate and to the PreToolUse hook control", () => {
    for (const s of ["Crew Memory (Cross-Session Rules)", "MemoryPanel", "evaluateWithMemory(", "memoryRef.current", "simulateHookGate({ legacyCode: code, report, cert, policy: config.policy, memory: config.memory })"]) expect(src, s).toContain(s);
    expect(readText("ui/src/hook-gate.ts")).toContain("memory: input.memory");
    for (const key of ["minBranchCoveragePct", "blockDeprecatedBufferCtor", "blockDynamicEval", "preserveBitwiseInt32Ops"]) expect(readText("ui/src/memory.ts"), key).toContain(key);
  });
  it("preview.css defines the utility classes the Crew Memory card added", () => {
    const css = readText("ui/preview/preview.css");
    for (const c of ["break-all", "min-w-0", "w-24"]) expect(css, c).toContain(`.${c} {`);
  });
  it("the README documents nine specimens, both V21 badges, Crew Memory and the hook environment variable", () => {
    for (const s of ["legacyFrankensteinEngine", "legacyBufferPacket", "Branches Proven", "Types Inferred", "Crew Memory (Cross-Session Rules)", "minBranchCoveragePct", "LAZ011", "LAZ012", "LAZARUS_CREW_MEMORY", "nine"]) expect(readme, s).toContain(s);
  });
  it("the rebuilt bundle is newer than every ui/src file, keeps the host modules external and has the memory card but no preview or mock code", () => {
    const bundlePath = path.join(root, "ui", "dist", "index.mjs");
    const built = fs.statSync(bundlePath).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    const code = fs.readFileSync(bundlePath, "utf8");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    expect(ast.body.filter((n) => n.type === "ExportNamedDeclaration" || n.type === "ExportDefaultDeclaration")).toHaveLength(1);
    expect(code).not.toMatch(/\bimport\s*\(/);
    for (const s of ["Crew Memory (Cross-Session Rules)", "Branches Proven: ", "Types Inferred: ", "legacyFrankensteinEngine", "legacyBufferPacket", "Policy Gate: BLOCKED", "minBranchCoveragePct"]) expect(code, s).toContain(s);
    for (const s of ["mock-sdk", "mock-ui", "preview", "kc-frame", "/__preview", "react-dom", "PROXIED_API_PATHS", "node:"]) expect(code, s).not.toContain(s);
  });
  it("app.json is unchanged in shape and still points at dist/index.mjs", () => {
    expect(Object.keys(app).sort()).toEqual(["agents", "author", "contributes", "crons", "description", "displayName", "highlights", "license", "minKiroCrewVersion", "name", "permissions", "repo", "setup", "skills", "tags", "ui", "version"]);
    expect(app["ui"]).toMatchObject({ entry: "dist/index.mjs" });
    expect(Object.keys(rec(readJson("package.json")["dependencies"]))).toEqual([]);
  });
});
