import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { evaluateGate, findGlobalLeaks, findProtoPollution } from "../hooks/gate-policy.mjs";
import { simulateHookGate } from "../ui/src/hook-gate.js";
import type { VerifyReport } from "../ui/src/lazarus-client.js";
import { SPECIMENS } from "../ui/src/specimens.js";

// The real hook, run as a child process the way Kiro Crew runs it: event JSON on stdin, KIROCREW_HOOK_* in the environment.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join("hooks", "pretooluse-lazarus-gate.mjs");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
function runHook(stdin: string, env: Record<string, string> = {}): Run {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd: root,
    input: stdin,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, KIROCREW_HOOK_EVENT: "PreToolUse", KIROCREW_HOOK_CONTEXT: "", LAZARUS_CREW_MEMORY: "", ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const event = (tool: string, input: Record<string, unknown>): string => JSON.stringify({ tool_name: tool, tool_input: input });
const PROVEN = { parity: true, purity: true, ed25519: true };

const LEAKY = "function sum(list) {\n  total = 0;\n  for (var i = 0; i < list.length; i++) {\n    total = total + list[i];\n  }\n  return total;\n}\n";
const FIXED = LEAKY.replace("total = 0;", "let total = 0;");
const MERGE = "function merge(target, source) {\n  for (var key in source) {\n    target[key] = source[key];\n  }\n  return target;\n}\n";
const GUARDED = MERGE.replace("    target[key] = source[key];", '    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;\n    target[key] = source[key];');

describe("hooks/pretooluse-lazarus-gate.mjs: the real child process", () => {
  it("exits 0 with a JSON audit line for a safe, verified payload", () => {
    const r = runHook(event("export_bundle", { path: "resurrected.ts", content: FIXED + GUARDED, lazarus: PROVEN }));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ gate: "lazarus-pretooluse/1", decision: "allow", tool: "export_bundle", scanned: true, exportsBundle: true });
  });
  it("exits 0 for a clean write and for read-only tools, which are not scanned", () => {
    expect(runHook(event("fs_write", { path: "a.js", content: "const x = 1;\n" })).status).toBe(0);
    const read = runHook(event("fs_read", { path: "legacy.cjs", content: LEAKY }));
    expect(read.status).toBe(0);
    expect(JSON.parse(read.stdout)).toMatchObject({ decision: "allow", scanned: false });
  });
  it("exits 2 with BLOCKED on stderr for a LAZ008 global leak", () => {
    const r = runHook(event("fs_write", { path: "src/sum.js", content: LEAKY }));
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^BLOCKED: LAZ008 undeclared global leak \(total\) at line 2/);
  });
  it("exits 2 with BLOCKED on stderr for a LAZ009 prototype-pollution loop", () => {
    const r = runHook(event("str_replace", { path: "src/merge.js", new_str: MERGE }));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^BLOCKED: LAZ009 prototype-pollution risk at line 2/);
  });
  it("blocks a PR bundle export that has no verification flags, or a flag that is false", () => {
    const none = runHook(event("export_bundle", { path: "resurrected.ts", content: FIXED }));
    expect(none.status).toBe(2);
    expect(none.stderr).toContain("BLOCKED: PR bundle export without Lazarus verification flags");
    const unproven = runHook(event("fs_write", { path: "out/resurrected.ts", content: FIXED, lazarus: { parity: true, purity: false, ed25519: false } }));
    expect(unproven.status).toBe(2);
    expect(unproven.stderr).toContain("unverified: purity not proven");
    expect(unproven.stderr).toContain("unverified: Ed25519 certificate not verified");
    const strict = runHook(event("export_zip", { path: "out.zip", lazarus: { parity: true, purity: "n/a", ed25519: true, policy: { blockOnGlobalLeaks: true } } }));
    expect(strict.status).toBe(2);
    expect(strict.stderr).toContain("blockOnGlobalLeaks needs a proven purity flag");
    expect(runHook(event("export_zip", { path: "out.zip", lazarus: { parity: true, purity: "n/a", ed25519: "verified" } })).status).toBe(0);
  });
  it("fails closed on malformed stdin JSON", () => {
    for (const bad of ["{nope", '{"tool_name": ', "not json at all"]) {
      const r = runHook(bad);
      expect(r.status, bad).toBe(2);
      expect(r.stdout, bad).toBe("");
      expect(r.stderr, bad).toMatch(/^BLOCKED: malformed stdin JSON/);
    }
  });
  it("fails closed on empty stdin, a payload that is not an object and an event without a tool name", () => {
    expect(runHook("")).toMatchObject({ status: 2, stderr: expect.stringMatching(/^BLOCKED: empty stdin/) });
    expect(runHook("   \n")).toMatchObject({ status: 2 });
    for (const bad of ["[]", "42", "null", '"text"']) expect(runHook(bad), bad).toMatchObject({ status: 2, stderr: expect.stringMatching(/^BLOCKED: malformed event/) });
    expect(runHook("{}")).toMatchObject({ status: 2, stderr: expect.stringContaining("no tool name") });
  });
  it("fails closed on a payload over the stdin limit", () => {
    const r = runHook(event("fs_write", { path: "a.js", content: "x".repeat(4 * 1024 * 1024 + 10) }));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^BLOCKED: gate failed closed \(stdin is larger than/);
  });
  it("fails closed when the policy module is missing", () => {
    const dir = fs.mkdtempSync(path.join(root, "tmp-hook-"));
    try {
      fs.copyFileSync(path.join(root, HOOK), path.join(dir, "hook.mjs"));
      const r = spawnSync(process.execPath, [path.join(dir, "hook.mjs")], { input: event("fs_read", { path: "a" }), encoding: "utf8", timeout: 30_000 });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/^BLOCKED: gate failed closed/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("uses KIROCREW_HOOK_CONTEXT as the tool name only when the payload has none, and skips events that are not PreToolUse", () => {
    expect(runHook(JSON.stringify({ tool_input: { content: LEAKY } }), { KIROCREW_HOOK_CONTEXT: "fs_write" })).toMatchObject({ status: 2, stderr: expect.stringContaining("LAZ008") });
    const other = runHook("{}", { KIROCREW_HOOK_EVENT: "PostToolUse" });
    expect(other.status).toBe(0);
    expect(JSON.parse(other.stdout)).toMatchObject({ decision: "allow", skipped: "event PostToolUse is not PreToolUse" });
  });
  it("accepts camelCase event keys", () => {
    expect(runHook(JSON.stringify({ toolName: "fs_write", toolInput: { filePath: "a.js", content: LEAKY } })).status).toBe(2);
  });
});

describe("hooks/gate-policy.mjs detectors", () => {
  it("LAZ008 finds undeclared assignments and ignores declared names, properties, module exports and comments", () => {
    expect(findGlobalLeaks(LEAKY)).toEqual([{ name: "total", line: 2 }]);
    expect(findGlobalLeaks(FIXED)).toEqual([]);
    expect(findGlobalLeaks("var a = 1,\n  b = 2;\nb = a;\nmodule.exports = a;\nthis.x = 1;\nobj.y = 2;\nfunction f(p, q) { p = q; }\nvar g = (r) => { r = 1; };\ntry {} catch (e) { e = 1; }\n// leaked = 1;\nvar s = \"leaked2 = 2\";")).toEqual([]);
    expect(findGlobalLeaks("function f() {\n  a = 1;\n  b += 2;\n  c = d = 3;\n}")).toEqual([
      { name: "a", line: 2 },
      { name: "b", line: 3 },
      { name: "c", line: 4 },
    ]);
    expect(findGlobalLeaks("if (x == 1) { y === 2; }")).toEqual([]);
  });
  it("LAZ009 finds unguarded key-copy loops and direct prototype writes, and accepts the Lazarus guard", () => {
    expect(findProtoPollution(MERGE)).toHaveLength(1);
    expect(findProtoPollution(MERGE)[0]?.line).toBe(2);
    expect(findProtoPollution(GUARDED)).toEqual([]);
    expect(findProtoPollution("Object.keys(src).forEach(function (k) { dst[k] = src[k]; });")).toHaveLength(1);
    expect(findProtoPollution("Object.keys(src).forEach((k) => { dst[k][0] = src[k]; });")).toHaveLength(1);
    expect(findProtoPollution("for (const k of Object.keys(src)) dst[k] = src[k];")).toHaveLength(1);
    for (const direct of ["o.__proto__ = p;", 'o["__proto__"] = p;', "x.constructor.prototype.polluted = 1;", "Object.prototype.polluted = 1;", "o.__proto__.polluted = 1;"]) expect(findProtoPollution(direct), direct).toHaveLength(1);
    expect(findProtoPollution('if (key === "__proto__") continue; var ok = Object.prototype.hasOwnProperty.call(a, b);')).toEqual([]);
    expect(findProtoPollution("for (var i in list) { total = total + list[i]; }")).toEqual([]);
  });
  it("evaluateGate never allows a shape it cannot read", () => {
    for (const bad of [undefined, null, 1, "x", [], true]) expect(evaluateGate(bad), String(bad)).toMatchObject({ allow: false, exitCode: 2 });
    expect(evaluateGate({ tool_name: "fs_write", tool_input: { content: LEAKY } })).toMatchObject({ allow: false, exitCode: 2, scanned: true });
    expect(evaluateGate({ tool_name: "fs_write", tool_input: { content: "const ok = 1;" } })).toMatchObject({ allow: true, exitCode: 0, reasons: [] });
  });
});

describe("the 10 specimens through the hook policy", () => {
  it("blocks exactly the LAZ008, LAZ009, LAZ011 and LAZ013 specimens before resurrection", () => {
    expect(SPECIMENS).toHaveLength(10);
    const rules = Object.fromEntries(
      SPECIMENS.map((s) => [s.id, evaluateGate({ tool_name: "fs_write", tool_input: { path: "legacy.cjs", content: s.code } }).findings.map((f) => f.rule)])
    );
    expect(rules).toEqual({
      stringHash32: [],
      "legacy-int-halve": [],
      legacyReadConfigCb: [],
      legacySubclassMeter: [],
      legacyPromiseChain: [],
      legacyLeakyMutator: ["LAZ008"],
      legacyUnsafeMerge: ["LAZ009"],
      legacyFrankensteinEngine: ["LAZ008", "LAZ009"],
      legacyBufferPacket: ["LAZ011", "LAZ011"],
      legacyRedosValidator: ["LAZ013"],
    });
    for (const s of SPECIMENS) expect(() => parse(s.code, { ecmaVersion: "latest", sourceType: "script" }), s.id).not.toThrow();
  });
  it("the real hook agrees with the evaluator for every specimen", () => {
    for (const s of SPECIMENS) {
      const input = event("export_bundle", { path: "resurrected.ts", content: s.code });
      const direct = evaluateGate(JSON.parse(input) as unknown);
      const spawned = runHook(input);
      expect(spawned.status, s.id).toBe(direct.exitCode);
      if (!direct.allow) expect(spawned.stderr.trim(), s.id).toBe(`BLOCKED: ${direct.reasons.join("; ")}`);
    }
  });
});

describe("simulateHookGate: the dashboard control runs the same evaluator", () => {
  const report = (over: Partial<VerifyReport>): VerifyReport => ({
    name: "legacyLeakyMutator",
    schema: { list: "json", factor: "integer" },
    success: true,
    attempts: 1,
    fuzzRuns: 100,
    mutation: { ran: true, killed: 4, total: 4, survived: 0, killRatePercent: 100, baselineVerified: true },
    modernCode: FIXED,
    purity: { globalLeaksDetected: ["total"], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: true, samples: 6, proven: true },
    ...over,
  });
  const verified = { state: "ok" as const, value: { valid: true, reason: "verified", expectedDigest: "e", actualDigest: "e", keyId: "k1" } };
  const policy = { requireFullMutantKill: false, blockOnGlobalLeaks: true, readOnlyNightlyAudit: false };
  const leaky = SPECIMENS.find((s) => s.id === "legacyLeakyMutator")?.code ?? "";
  const unsafe = SPECIMENS.find((s) => s.id === "legacyUnsafeMerge")?.code ?? "";

  it("shows exit 2 BLOCKED before and exit 0 ALLOWED after a proven resurrection", () => {
    const r = simulateHookGate({ legacyCode: leaky, report: report({}), cert: verified, policy });
    expect(r.before.exit).toBe(2);
    expect(r.before.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ008 undeclared global leak \(total\)/);
    expect(r.after).toMatchObject({ exit: 0, line: "exit 0 \u00b7 ALLOWED (Parity + Purity + Ed25519 Verified)" });
    const m = simulateHookGate({ legacyCode: unsafe, report: report({ name: "legacyUnsafeMerge", modernCode: GUARDED }), cert: verified, policy });
    expect(m.before.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ009 prototype-pollution risk at line 6/);
    expect(m.after.line).toBe("exit 0 \u00b7 ALLOWED (Parity + Purity + Ed25519 Verified)");
  });
  it("names an unverified reason when the legacy code has no LAZ finding", () => {
    const halve = SPECIMENS.find((s) => s.id === "legacy-int-halve")?.code ?? "";
    const r = simulateHookGate({ legacyCode: halve, report: report({ name: "legacy-int-halve", modernCode: "const half = Math.trunc(n / 2) || 0;" }), cert: verified, policy });
    expect(r.before.line).toBe("exit 2 \u00b7 BLOCKED: PR bundle export without Lazarus verification flags (lazarus.parity, lazarus.purity, lazarus.ed25519)");
    expect(r.after.exit).toBe(0);
  });
  it("never allows the after side without parity, a proven purity or a verified signature", () => {
    const run = (over: Partial<VerifyReport>, cert: Parameters<typeof simulateHookGate>[0]["cert"]) => simulateHookGate({ legacyCode: leaky, report: report(over), cert, policy }).after;
    expect(run({ success: false }, verified).line).toBe("exit 2 \u00b7 BLOCKED: unverified: exact Object.is parity not proven");
    expect(run({}, { state: "skipped", reason: "x" }).line).toBe("exit 2 \u00b7 BLOCKED: unverified: Ed25519 certificate not verified");
    expect(run({}, { state: "ok", value: { ...verified.value, valid: false } }).exit).toBe(2);
    expect(run({ purity: { globalLeaksDetected: ["total"], globalLeaksEliminated: false, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: true, samples: 6, proven: false } }, verified).line).toBe("exit 2 \u00b7 BLOCKED: unverified: purity not proven");
    const { purity: _purity, ...older } = report({});
    expect(simulateHookGate({ legacyCode: leaky, report: older, cert: verified, policy }).after.line).toBe("exit 2 \u00b7 BLOCKED: unverified: purity not proven");
    expect(run({ modernCode: LEAKY }, verified).line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ008/);
  });
  it("labels the purity n/a case honestly for async specimens", () => {
    const { purity: _purity, ...rest } = report({ asyncCallback: true });
    const r = simulateHookGate({ legacyCode: "x", report: rest, cert: verified, policy: { ...policy, blockOnGlobalLeaks: false } });
    expect(r.after.line).toBe("exit 0 \u00b7 ALLOWED (Parity + Ed25519 Verified, Purity n/a)");
    expect(simulateHookGate({ legacyCode: "x", report: rest, cert: verified, policy }).after.exit).toBe(2);
  });
});

describe("hook files, registration docs and bundle", () => {
  it("the hook is dependency-free ESM that parses, and the policy module has no node: import", () => {
    for (const f of ["hooks/pretooluse-lazarus-gate.mjs", "hooks/gate-policy.mjs"]) expect(() => parse(read(f), { ecmaVersion: "latest", sourceType: "module", allowHashBang: true }), f).not.toThrow();
    expect(read("hooks/gate-policy.mjs")).not.toMatch(/\bimport\b[^\n]*\bfrom\b|require\(/);
    expect(read("hooks/pretooluse-lazarus-gate.mjs")).not.toMatch(/from\s+["'](?!\.\/)/);
    expect(read("hooks/pretooluse-lazarus-gate.mjs")).toContain('import("./gate-policy.mjs")');
    expect(read("hooks/pretooluse-lazarus-gate.mjs")).not.toMatch(/process\.exit\(/);
  });
  it("README and the resurrect-repo skill document the PreToolUse registration", () => {
    for (const doc of ["README.md", "skills/resurrect-repo/SKILL.md"]) {
      const text = read(doc);
      for (const s of ["PreToolUse", "node hooks/pretooluse-lazarus-gate.mjs", "BLOCKED:", "LAZ008", "LAZ009"]) expect(text, `${doc}: ${s}`).toContain(s);
      expect(text, doc).toMatch(/matcher[^\n]*`\*`/i);
    }
  });
  it("app.json stays install-compliant: no new dependency and no hook field", () => {
    const app = JSON.parse(read("app.json")) as Record<string, unknown>;
    expect(app).not.toHaveProperty("hooks");
    expect(app).not.toHaveProperty("dependencies");
    const pkg = JSON.parse(read("package.json")) as Record<string, unknown>;
    expect(pkg["dependencies"]).toBeUndefined();
  });
  it("the bundle contains the shared evaluator and the tester, still with only the host modules external", () => {
    const code = read("ui/dist/index.mjs");
    const ast = parse(code, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const s of ["Test PreToolUse Hook", "Before Resurrection:", "After Resurrection:", "findProtoPollution", "legacyUnsafeMerge"]) expect(code, s).toContain(s);
    for (const s of ["node:", "preview", "mock-sdk", "mock-ui"]) expect(code, s).not.toContain(s);
    const built = fs.statSync(path.join(root, "ui", "dist", "index.mjs")).mtimeMs;
    for (const f of fs.readdirSync(path.join(root, "ui", "src"))) expect(fs.statSync(path.join(root, "ui", "src", f)).mtimeMs, f).toBeLessThanOrEqual(built + 2000);
    expect(fs.statSync(path.join(root, "hooks", "gate-policy.mjs")).mtimeMs).toBeLessThanOrEqual(built + 2000);
  });
});
