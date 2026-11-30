import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evaluateGate, findRedos, isCatastrophicRegex } from "../hooks/gate-policy.mjs";
import { simulateHookGate } from "../ui/src/hook-gate.js";
import type { VerifyReport } from "../ui/src/lazarus-client.js";
import { SPECIMENS } from "../ui/src/specimens.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join("hooks", "pretooluse-lazarus-gate.mjs");
const runHook = (stdin: string): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync(process.execPath, [HOOK], {
    cwd: root,
    input: stdin,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, KIROCREW_HOOK_EVENT: "PreToolUse", KIROCREW_HOOK_CONTEXT: "", LAZARUS_CREW_MEMORY: "" },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const write = (content: string): unknown => ({ tool_name: "fs_write", tool_input: { path: "legacy.cjs", content } });
const validator = SPECIMENS.find((s) => s.id === "legacyRedosValidator");
const LEGACY = validator?.code ?? "";
const FIXED = LEGACY.replace("/^([a-z0-9]+)+$/i", "/^([a-z0-9]+)$/i");

describe("LAZ013: isCatastrophicRegex", () => {
  it("flags a group repeated without bound around an unbounded repeat", () => {
    for (const p of ["^([a-z0-9]+)+$", "(a+)+", "(a*)*", "(?:a+)+b", "(\\w+\\s?)+$", "(a+|b)+", "((ab)+)+", "(a+){2,}", "(?<id>\\d+)*x", "(x+x+)+y"]) {
      expect(isCatastrophicRegex(p), p).toBe(true);
    }
  });
  it("leaves linear and bounded patterns alone", () => {
    for (const p of ["^([a-z0-9]+)$", "a+", "(a|b)+", "(\\d+\\.)+\\d+", "(,\\s*)+", "(\\s*,\\s*)+", "(a+){2}", "(a{1,3})+", "(?=(a+))b", "[(a+)+]", "\\(a+\\)+", "^[a-z0-9]+$", "(ab)+"]) {
      expect(isCatastrophicRegex(p), p).toBe(false);
    }
  });
  it("never throws on odd input", () => {
    for (const p of ["", "(", ")", "((((", "[", "\\", "a{", "a{2,1}", "(".repeat(200) + "a+" + ")+".repeat(200), "a".repeat(5000) + "+"]) {
      expect(() => isCatastrophicRegex(p), p.slice(0, 12)).not.toThrow();
    }
  });
});

describe("LAZ013: findRedos", () => {
  it("finds regex literals and RegExp strings with their line", () => {
    const code = "var ok = /^[a-z]+$/;\nvar bad = /^(\\w+\\s?)*$/i;\nvar via = new RegExp('(a+)+$');\nvar via2 = RegExp(\"^(x*)*$\");";
    expect(findRedos(code)).toEqual([
      { line: 2, pattern: "^(\\w+\\s?)*$", via: "regex literal" },
      { line: 3, pattern: "(a+)+$", via: "RegExp(...)" },
      { line: 4, pattern: "^(x*)*$", via: "RegExp(...)" },
    ]);
  });
  it("ignores comments, ordinary strings, division and a regex-like template", () => {
    const code = ["// var a = /(a+)+/;", "/* var b = /(b+)+/; */", 'var s = "/(c+)+/";', "var t = `/(d+)+/`;", "var half = (n / 2) / (m / 3);", "var q = n / x + y / z;"].join("\n");
    expect(findRedos(code)).toEqual([]);
  });
  it("sees a regex after return, a bracket class holding a slash, and keeps counting lines through comments", () => {
    const code = "/* one\ntwo */\nfunction f(s) {\n  return /^([/a-z]+)+$/.test(s);\n}";
    expect(findRedos(code)).toEqual([{ line: 4, pattern: "^([/a-z]+)+$", via: "regex literal" }]);
  });
});

describe("LAZ013: the PreToolUse gate fails closed", () => {
  it("blocks a write that contains a nested-quantifier regex, with exit code 2 and a reason naming the rule", () => {
    const v = evaluateGate(write("var re = /^([a-z0-9]+)+$/i;"));
    expect(v).toMatchObject({ allow: false, exitCode: 2, findings: [{ rule: "LAZ013", line: 1 }] });
    expect(v.reasons[0]).toMatch(/^LAZ013 catastrophic nested-quantifier regex \(RegexDenialOfService\) at line 1: \/\^\(\[a-z0-9\]\+\)\+\$\/i? /);
    expect(evaluateGate(write("var re = /^([a-z0-9]+)$/i;"))).toMatchObject({ allow: true, exitCode: 0 });
  });
  it("has no Crew Memory flag to switch it off", () => {
    const code = "var re = /(a+)+$/;";
    for (const memory of [{}, { blockDeprecatedBufferCtor: false, blockDynamicEval: false }, { blockRegexDos: false }]) {
      expect(evaluateGate(write(code), { memory }).findings.map((f) => f.rule), JSON.stringify(memory)).toEqual(["LAZ013"]);
    }
  });
  it("the real hook process exits 2 with BLOCKED: LAZ013 on stderr and exits 0 for the linear regex", () => {
    const bad = runHook(JSON.stringify(write("module.exports = function (t) { return /^(\\w+\\s?)*$/.test(t); };")));
    expect(bad.status).toBe(2);
    expect(bad.stdout).toBe("");
    expect(bad.stderr).toMatch(/^BLOCKED: LAZ013 catastrophic nested-quantifier regex \(RegexDenialOfService\) at line 1: /);
    const dynamic = runHook(JSON.stringify(write("var re = new RegExp('(a+)+$');")));
    expect([dynamic.status, dynamic.stderr.startsWith("BLOCKED: LAZ013")]).toEqual([2, true]);
    const good = runHook(JSON.stringify(write("module.exports = function (t) { return /^([a-z0-9]+)$/i.test(t); };")));
    expect(good.status).toBe(0);
    expect(good.stderr).toBe("");
  });
  it("combines with the other rules in one reason list", () => {
    const v = evaluateGate(write("var f = eval('1');\nvar re = /(a+)+/;"));
    expect(v.findings.map((f) => f.rule)).toEqual(["LAZ013", "LAZ012"]);
    expect(v.exitCode).toBe(2);
  });
});

describe("legacyRedosValidator, the 10th built-in specimen", () => {
  it("is last in the list with the Studio preset's code and schema", () => {
    expect(SPECIMENS).toHaveLength(10);
    expect(SPECIMENS[9]?.id).toBe("legacyRedosValidator");
    expect(validator?.name).toBe("legacyRedosValidator");
    expect(validator?.schema).toEqual({ token: "string", tags: "string" });
    expect(LEGACY).toContain("var TOKEN_RE = /^([a-z0-9]+)+$/i;");
    expect(LEGACY).toContain("module.exports = legacyRedosValidator;");
    expect(validator?.note).toMatch(/LAZ013/);
    expect(FIXED).not.toBe(LEGACY);
  });
  it("is blocked by LAZ013 before the fix and allowed after it", () => {
    expect(evaluateGate(write(LEGACY)).findings.map((f) => f.rule)).toEqual(["LAZ013"]);
    expect(evaluateGate(write(FIXED))).toMatchObject({ allow: true, exitCode: 0, findings: [] });
  });
  it("the dashboard's hook tester shows exit 2 BLOCKED before and exit 0 ALLOWED after a proven resurrection", () => {
    const report: VerifyReport = {
      name: "legacyRedosValidator",
      schema: { token: "string", tags: "string" },
      success: true,
      attempts: 1,
      fuzzRuns: 100,
      mutation: { ran: true, killed: 4, total: 4, survived: 0, killRatePercent: 100, baselineVerified: true },
      modernCode: FIXED,
      purity: { globalLeaksDetected: [], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: false, samples: 6, proven: true },
    };
    const cert = { state: "ok" as const, value: { valid: true, reason: "verified", expectedDigest: "e", actualDigest: "e", keyId: "k1" } };
    const r = simulateHookGate({ legacyCode: LEGACY, report, cert, policy: { requireFullMutantKill: false, blockOnGlobalLeaks: true, readOnlyNightlyAudit: false } });
    expect(r.before.exit).toBe(2);
    expect(r.before.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ013 catastrophic nested-quantifier regex \(RegexDenialOfService\) at line 9: /);
    expect(r.after).toMatchObject({ exit: 0, line: "exit 0 \u00b7 ALLOWED (Parity + Purity + Ed25519 Verified)" });
  });
  it("the fixed regex runs in linear time: under 5 ms on a 30-character attack string, with the legacy answer on valid input", () => {
    const fixed = /^([a-z0-9]+)$/i;
    const attack = `${"a".repeat(30)}!`;
    fixed.test(attack);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) fixed.test(attack);
    const each = (performance.now() - t0) / 100;
    expect(each).toBeLessThan(5);
    const legacy = /^([a-z0-9]+)+$/i;
    for (const s of ["release2024", "A", "", "ab cd", "a-b", "x".repeat(20)]) expect(fixed.test(s), s).toBe(legacy.test(s));
    const run = (code: string, token: string, tags: string): string => (new Function("module", `${code}; return module.exports;`)({ exports: {} }) as (a: string, b: string) => string)(token, tags);
    expect(run(FIXED, "release2024", "alpha, beta, no good")).toBe(run(LEGACY, "release2024", "alpha, beta, no good"));
    expect(run(FIXED, "release2024", "alpha, beta, no good")).toBe("valid:2:alpha|beta");
  });
});
