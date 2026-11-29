import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GATE_MEMORY_DEFAULTS, evaluateGate, findDeprecatedBuffer, findDynamicEval, readGateMemory } from "../hooks/gate-policy.mjs";
import { simulateHookGate } from "../ui/src/hook-gate.js";
import {
  DEFAULT_POLICY,
  appendLedger,
  branchesProvenText,
  buildLedgerEntry,
  evaluatePolicy,
  readBranchCoverage,
  readLedger,
  readTypeInference,
  sha256Hex,
  typesInferredText,
  verifyLedger,
  verifySpecimen,
  type BranchCoverageSummary,
  type CrewPolicy,
  type FetchLike,
  type LedgerFields,
  type VerifyReport,
} from "../ui/src/lazarus-client.js";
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
  usesInt32Ops,
  type CrewMemory,
  type MemoryResult,
} from "../ui/src/memory.js";
import { SPECIMENS } from "../ui/src/specimens.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join("hooks", "pretooluse-lazarus-gate.mjs");
const readText = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");

const specimen = (id: string): string => SPECIMENS.find((s) => s.id === id)?.code ?? "";
const PACKET = specimen("legacyBufferPacket");
const BUFFER_FIXED = PACKET.replace('new Buffer(text, "utf8")', 'Buffer.from(text, "utf8")').replace("new Buffer(payload.length + 4)", "Buffer.alloc(payload.length + 4)");
const PROVEN = { parity: true, purity: true, ed25519: true };
const write = (content: string): unknown => ({ tool_name: "fs_write", tool_input: { path: "src/packet.js", content } });
const OFF = { blockDeprecatedBufferCtor: false, blockDynamicEval: false };

function ok(r: MemoryResult): CrewMemory {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.memory;
}
function refused(r: MemoryResult): string {
  if (r.ok) throw new Error("expected a refusal");
  return r.error;
}

describe("Crew Memory: defaults and the saved shape", () => {
  it("ships the documented defaults", () => {
    expect(DEFAULT_MEMORY).toEqual({ minBranchCoveragePct: 80, blockDeprecatedBufferCtor: true, blockDynamicEval: true, preserveBitwiseInt32Ops: true, notes: [] });
    expect(MEMORY_LIMITS).toEqual({ maxNotes: 20, maxNoteChars: 200 });
    expect(GATE_MEMORY_DEFAULTS).toEqual({ blockDeprecatedBufferCtor: true, blockDynamicEval: true });
  });
  it("readMemory falls back to a default for anything missing or malformed and never throws", () => {
    for (const bad of [undefined, null, 5, "x", [], true]) expect(readMemory(bad), String(bad)).toEqual(DEFAULT_MEMORY);
    expect(readMemory({ minBranchCoveragePct: "abc", blockDeprecatedBufferCtor: "yes", blockDynamicEval: 0, preserveBitwiseInt32Ops: null, notes: "no" })).toEqual(DEFAULT_MEMORY);
    expect(readMemory({ minBranchCoveragePct: 101 }).minBranchCoveragePct).toBe(80);
    expect(readMemory({ minBranchCoveragePct: -1 }).minBranchCoveragePct).toBe(80);
    expect(readMemory({ minBranchCoveragePct: 92.4 }).minBranchCoveragePct).toBe(92);
    expect(readMemory({ minBranchCoveragePct: "95" }).minBranchCoveragePct).toBe(95);
    expect(readMemory({ blockDeprecatedBufferCtor: false, blockDynamicEval: false, preserveBitwiseInt32Ops: false })).toMatchObject({ blockDeprecatedBufferCtor: false, blockDynamicEval: false, preserveBitwiseInt32Ops: false });
  });
  it("readMemory cleans the notes: trims, collapses spaces, drops blanks, non-strings, duplicates and over-long ones, and caps the list", () => {
    const long = "x".repeat(MEMORY_LIMITS.maxNoteChars + 1);
    const many = Array.from({ length: MEMORY_LIMITS.maxNotes + 5 }, (_, i) => `rule ${i}`);
    expect(readMemory({ notes: ["  keep   me ", "", "   ", 7, null, "Keep me", long, "second"] }).notes).toEqual(["keep me", "second"]);
    expect(readMemory({ notes: many }).notes).toEqual(many.slice(0, MEMORY_LIMITS.maxNotes));
  });
  it("survives the app config round trip through JSON unchanged", () => {
    const m = ok(addNote(ok(setThreshold(setFlag(DEFAULT_MEMORY, "blockDynamicEval", false), 91)), "Always attach a counterexample"));
    expect(readMemory(JSON.parse(JSON.stringify({ memory: m })).memory)).toEqual(m);
  });
});

describe("Crew Memory: CRUD is deterministic and never mutates", () => {
  it("sets the branch coverage threshold from a number or a typed string, and refuses anything else", () => {
    expect(ok(setThreshold(DEFAULT_MEMORY, 95)).minBranchCoveragePct).toBe(95);
    expect(ok(setThreshold(DEFAULT_MEMORY, " 60 ")).minBranchCoveragePct).toBe(60);
    expect(ok(setThreshold(DEFAULT_MEMORY, "0")).minBranchCoveragePct).toBe(0);
    expect(ok(setThreshold(DEFAULT_MEMORY, 100)).minBranchCoveragePct).toBe(100);
    expect(ok(setThreshold(DEFAULT_MEMORY, 79.6)).minBranchCoveragePct).toBe(80);
    for (const bad of ["", "  ", "abc", Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}]) expect(refused(setThreshold(DEFAULT_MEMORY, bad)), String(bad)).toMatch(/must be a number from 0 to 100/);
    expect(refused(setThreshold(DEFAULT_MEMORY, 101))).toBe("The minimum branch coverage must be from 0 to 100, not 101.");
    expect(refused(setThreshold(DEFAULT_MEMORY, -5))).toMatch(/from 0 to 100, not -5/);
  });
  it("toggles each flag on and off", () => {
    for (const key of ["blockDeprecatedBufferCtor", "blockDynamicEval", "preserveBitwiseInt32Ops"] as const) {
      const off = setFlag(DEFAULT_MEMORY, key, false);
      expect(off[key]).toBe(false);
      expect(setFlag(off, key, true)).toEqual(DEFAULT_MEMORY);
    }
  });
  it("adds, edits and deletes notes with cleaned text", () => {
    let m = ok(addNote(DEFAULT_MEMORY, "  Never   ship without a seed  "));
    m = ok(addNote(m, "Keep PR bundles under 1 MB"));
    expect(m.notes).toEqual(["Never ship without a seed", "Keep PR bundles under 1 MB"]);
    m = ok(editNote(m, 1, "Keep   PR bundles under 2 MB"));
    expect(m.notes).toEqual(["Never ship without a seed", "Keep PR bundles under 2 MB"]);
    expect(ok(editNote(m, 0, "NEVER ship without a seed")).notes[0]).toBe("NEVER ship without a seed");
    m = ok(deleteNote(m, 0));
    expect(m.notes).toEqual(["Keep PR bundles under 2 MB"]);
    expect(ok(deleteNote(m, 0)).notes).toEqual([]);
  });
  it("refuses blank, duplicate, over-long and out-of-range notes and leaves the memory as it was", () => {
    const m = ok(addNote(DEFAULT_MEMORY, "alpha"));
    const before = JSON.stringify(m);
    expect(refused(addNote(m, "   "))).toBe("A rule note cannot be empty.");
    expect(refused(addNote(m, "ALPHA"))).toBe("That rule note already exists.");
    expect(refused(addNote(m, "y".repeat(MEMORY_LIMITS.maxNoteChars + 1)))).toMatch(/at most 200 characters \(this one has 201\)/);
    expect(ok(addNote(m, "z".repeat(MEMORY_LIMITS.maxNoteChars))).notes).toHaveLength(2);
    const beta = ok(addNote(m, "beta"));
    expect(refused(editNote(beta, 1, "alpha"))).toBe("That rule note already exists.");
    expect(refused(editNote(beta, 0, ""))).toBe("A rule note cannot be empty.");
    for (const index of [-1, 2, 1.5, Number.NaN]) {
      expect(refused(editNote(beta, index, "x")), String(index)).toBe("That rule note does not exist.");
      expect(refused(deleteNote(beta, index)), String(index)).toBe("That rule note does not exist.");
    }
    let full = DEFAULT_MEMORY;
    for (let i = 0; i < MEMORY_LIMITS.maxNotes; i++) full = ok(addNote(full, `rule ${i}`));
    expect(refused(addNote(full, "one more"))).toBe("Crew Memory holds at most 20 rule notes.");
    expect(JSON.stringify(m)).toBe(before);
  });
  it("is pure: frozen input is accepted, the same input gives the same output, and the input object is untouched", () => {
    const frozen: CrewMemory = Object.freeze({ ...DEFAULT_MEMORY, notes: Object.freeze(["a"]) as readonly string[] });
    const run = (): CrewMemory[] => [ok(setThreshold(frozen, 70)), setFlag(frozen, "blockDynamicEval", false), ok(addNote(frozen, "b")), ok(editNote(frozen, 0, "c")), ok(deleteNote(frozen, 0))];
    expect(run()).toEqual(run());
    expect(frozen).toEqual({ ...DEFAULT_MEMORY, notes: ["a"] });
    expect(memoryHookEnv(frozen)).toBe(memoryHookEnv({ ...frozen }));
  });
  it("hands the hook only the flags it enforces", () => {
    expect(memoryHookEnv(DEFAULT_MEMORY)).toBe('{"blockDeprecatedBufferCtor":true,"blockDynamicEval":true}');
    expect(memoryHookEnv(ok(addNote(setFlag(DEFAULT_MEMORY, "blockDynamicEval", false), "n")))).toBe('{"blockDeprecatedBufferCtor":true,"blockDynamicEval":false}');
  });
});

const coverage = (hit: number, total: number): BranchCoverageSummary => ({ hit, total, percentage: total === 0 ? 100 : Math.round((hit / total) * 1000) / 10 });
const PURITY = { globalLeaksDetected: [], globalLeaksEliminated: true, prototypeSafe: true, inputMutationParity: true, legacyMutatesInput: false, samples: 6, proven: true };
const report = (over: Partial<VerifyReport> = {}): VerifyReport => ({
  name: "legacyBufferPacket",
  schema: { type: "integer", text: "string", seed: "integer" },
  success: true,
  attempts: 1,
  fuzzRuns: 100,
  mutation: { ran: true, killed: 5, total: 5, survived: 0, killRatePercent: 100, baselineVerified: true },
  modernCode: BUFFER_FIXED,
  branchCoverage: coverage(10, 10),
  purity: PURITY,
  ...over,
});
const gate = (memory: CrewMemory, over: Partial<VerifyReport> = {}, policy: CrewPolicy = DEFAULT_POLICY, legacyCode = PACKET) => evaluateWithMemory(policy, memory, { report: report(over), legacyCode });

describe("Crew Memory: Policy Gate enforcement (evaluateWithMemory)", () => {
  it("passes a proven run whose coverage meets the threshold and whose code has no new Buffer", () => {
    expect(gate(DEFAULT_MEMORY)).toMatchObject({ pass: true, reasons: [], label: "Policy Gate: PASS" });
  });
  it("blocks when branch coverage is below minBranchCoveragePct and passes exactly at the threshold", () => {
    const low = gate(DEFAULT_MEMORY, { branchCoverage: coverage(7, 10) });
    expect(low.pass).toBe(false);
    expect(low.label).toBe("Policy Gate: BLOCKED (branch coverage 7/10 (70%) is below the Crew Memory minimum of 80%)");
    expect(gate(DEFAULT_MEMORY, { branchCoverage: coverage(8, 10) }).pass).toBe(true);
    expect(gate(DEFAULT_MEMORY, { branchCoverage: coverage(79, 100) }).pass).toBe(false);
    expect(gate(DEFAULT_MEMORY, { branchCoverage: coverage(80, 100) }).pass).toBe(true);
  });
  it("follows an edited threshold: raising it blocks, lowering it to 0 passes, and 100 needs every branch", () => {
    const partial = { branchCoverage: coverage(9, 10) };
    expect(gate(DEFAULT_MEMORY, partial).pass).toBe(true);
    expect(gate(ok(setThreshold(DEFAULT_MEMORY, 95)), partial).reasons).toEqual(["branch coverage 9/10 (90%) is below the Crew Memory minimum of 95%"]);
    expect(gate(ok(setThreshold(DEFAULT_MEMORY, 0)), { branchCoverage: coverage(0, 10) }).pass).toBe(true);
    expect(gate(ok(setThreshold(DEFAULT_MEMORY, 100)), { branchCoverage: coverage(10, 10) }).pass).toBe(true);
    expect(gate(ok(setThreshold(DEFAULT_MEMORY, 100)), { branchCoverage: coverage(2999, 3000) }).pass).toBe(false);
  });
  it("treats code with no branches (0/0, 100%) as covered", () => {
    expect(gate(ok(setThreshold(DEFAULT_MEMORY, 100)), { branchCoverage: coverage(0, 0) }).pass).toBe(true);
  });
  it("does not block on coverage the Studio did not measure: it adds a note (async specimens, an older Studio)", () => {
    const { branchCoverage: _drop, ...none } = report();
    const g = evaluateWithMemory(DEFAULT_POLICY, DEFAULT_MEMORY, { report: none, legacyCode: PACKET });
    expect(g.pass).toBe(true);
    expect(g.notes).toEqual(["branch coverage: n/a (the Studio measured none for this specimen)"]);
    expect(evaluateWithMemory(DEFAULT_POLICY, ok(setThreshold(DEFAULT_MEMORY, 0)), { report: none, legacyCode: PACKET }).notes).toEqual([]);
  });
  it("blocks while LAZ011 new Buffer(...) remains in the resurrected code, and passes with the flag off or Buffer.alloc / Buffer.from", () => {
    const g = gate(DEFAULT_MEMORY, { modernCode: PACKET });
    expect(g.label).toMatch(/^Policy Gate: BLOCKED \(LAZ011 new Buffer\(\.\.\.\) is still in the resurrected code \(line 10\)/);
    expect(gate(setFlag(DEFAULT_MEMORY, "blockDeprecatedBufferCtor", false), { modernCode: PACKET }).pass).toBe(true);
    expect(gate(DEFAULT_MEMORY, { modernCode: "const b = Buffer.alloc(8); // new Buffer(8)\nconst s = 'new Buffer(2)'; const t = b[0] & 0xff;" }).pass).toBe(true);
  });
  it("blocks when preserveBitwiseInt32Ops is on and the legacy | 0 became Math.trunc, and not when it is off or the bit operation survived", () => {
    const halve = "var half = (n / 2) | 0; half;";
    const naive = "const half = Math.trunc(n / 2) || 0;";
    const run = (memory: CrewMemory, modernCode: string, legacyCode = halve) => evaluateWithMemory(DEFAULT_POLICY, memory, { report: report({ modernCode }), legacyCode });
    expect(run(DEFAULT_MEMORY, naive).reasons).toEqual(["Crew Memory preserves bitwise int32 operations, but the resurrected code has none"]);
    expect(run(DEFAULT_MEMORY, "const half = (n / 2) | 0;").pass).toBe(true);
    expect(run(setFlag(DEFAULT_MEMORY, "preserveBitwiseInt32Ops", false), naive).pass).toBe(true);
    expect(run(DEFAULT_MEMORY, "const y = x + 1;", "var y = x + 1;").pass).toBe(true);
    expect(run(DEFAULT_MEMORY, naive, "var s = '| 0'; // x | 0\nvar t = a || b && c;").pass).toBe(true);
    expect(usesInt32Ops("a || b && c")).toBe(false);
    for (const code of ["a | 0", "a >>> 0", "a << 2", "a & 0xff", "a ^ b", "~a", "x |= 1"]) expect(usesInt32Ops(code), code).toBe(true);
  });
  it("keeps the existing policy reasons and adds the memory ones, in that order", () => {
    const strict: CrewPolicy = { requireFullMutantKill: true, blockOnGlobalLeaks: false, readOnlyNightlyAudit: false };
    const g = gate(DEFAULT_MEMORY, { mutation: { ran: true, killed: 3, total: 4, survived: 1, killRatePercent: 75, baselineVerified: true }, branchCoverage: coverage(1, 2), modernCode: PACKET }, strict);
    expect(g.reasons).toEqual([
      "1 of 4 mutants survived",
      "branch coverage 1/2 (50%) is below the Crew Memory minimum of 80%",
      "LAZ011 new Buffer(...) is still in the resurrected code (line 10)",
    ]);
    expect(g.label).toBe(`Policy Gate: BLOCKED (${g.reasons.join("; ")})`);
  });
  it("leaves an unproven run to evaluatePolicy: parity not proven is the only reason", () => {
    const failed = { success: false, branchCoverage: coverage(0, 10), modernCode: PACKET };
    expect(gate(DEFAULT_MEMORY, failed).reasons).toEqual(["parity not proven"]);
    expect(gate(DEFAULT_MEMORY, failed)).toEqual(evaluatePolicy(DEFAULT_POLICY, { report: report(failed) }));
  });
});

describe("Crew Memory: LAZ011 and LAZ012 in the gate evaluator", () => {
  it("detects new Buffer(...) and eval / new Function / Function calls, but not comments, strings, members or declarations", () => {
    expect(findDeprecatedBuffer("var a = new Buffer(3);\n// new Buffer(1)\nvar s = 'new Buffer(2)';\nBuffer.from(1); var c = new  Buffer (4);")).toEqual([{ line: 1 }, { line: 4 }]);
    expect(findDynamicEval("eval(a);\nnew Function('a', 'return a');\nFunction('return 1')").map((f) => f.call)).toEqual(["eval(...)", "Function(...)", "Function(...)"]);
    expect(findDynamicEval("o.eval(1); function eval(x) {} var f = function eval() {}; // eval(1)\nvar s = 'eval(2)'; myeval(3); x.Function(4);")).toEqual([]);
  });
  it("blocks LAZ011 and LAZ012 by default with exit code 2 and a reason naming the rule", () => {
    const buffer = evaluateGate(write("var b = new Buffer(8);\n"));
    expect(buffer).toMatchObject({ allow: false, exitCode: 2, findings: [{ rule: "LAZ011", line: 1 }] });
    expect(buffer.reasons[0]).toBe("LAZ011 deprecated new Buffer(...) at line 1: use Buffer.alloc(size) or Buffer.from(data)");
    const dynamic = evaluateGate(write("\nvar r = eval(text);\n"));
    expect(dynamic).toMatchObject({ allow: false, exitCode: 2, findings: [{ rule: "LAZ012", line: 2 }] });
    expect(dynamic.reasons[0]).toBe("LAZ012 dynamic eval(...) at line 2: replace it with a parser or a lookup table");
    expect(evaluateGate(write("var f = new Function('a', 'return a');")).reasons[0]).toMatch(/^LAZ012 dynamic Function\(\.\.\.\) at line 1/);
    expect(evaluateGate(write("var b = Buffer.alloc(8); var s = JSON.parse(text);")).allow).toBe(true);
  });
  it("follows each memory flag on its own, and only an explicit false turns one off", () => {
    const code = "var b = new Buffer(8);\neval(x);\n";
    expect(evaluateGate(write(code), { memory: { blockDeprecatedBufferCtor: false } }).findings.map((f) => f.rule)).toEqual(["LAZ012"]);
    expect(evaluateGate(write(code), { memory: { blockDynamicEval: false } }).findings.map((f) => f.rule)).toEqual(["LAZ011"]);
    expect(evaluateGate(write(code), { memory: OFF })).toMatchObject({ allow: true, exitCode: 0, findings: [] });
    expect(evaluateGate(write(code), { memory: { blockDeprecatedBufferCtor: "no", blockDynamicEval: 0 } }).findings.map((f) => f.rule)).toEqual(["LAZ011", "LAZ012"]);
    expect(evaluateGate(write(code), { memory: {} }).findings.map((f) => f.rule)).toEqual(["LAZ011", "LAZ012"]);
    expect(readGateMemory(undefined)).toEqual(GATE_MEMORY_DEFAULTS);
    expect(readGateMemory(DEFAULT_MEMORY)).toEqual(GATE_MEMORY_DEFAULTS);
  });
  it("fails closed on a memory value that is not an object", () => {
    for (const bad of [5, "x", [], true]) expect(evaluateGate(write("const ok = 1;"), { memory: bad }), String(bad)).toMatchObject({ allow: false, exitCode: 2, reasons: ["invalid Crew Memory: Crew Memory must be a JSON object"] });
    expect(() => readGateMemory(5)).toThrow(/JSON object/);
  });
  it("does not scan read-only tools, and the Test PreToolUse Hook control follows the live memory", () => {
    expect(evaluateGate({ tool_name: "fs_read", tool_input: { content: "eval(x)" } }).allow).toBe(true);
    const verified = { state: "ok" as const, value: { valid: true, reason: "verified", expectedDigest: "e", actualDigest: "e", keyId: "k1" } };
    const input = { legacyCode: PACKET, report: report(), cert: verified, policy: DEFAULT_POLICY };
    const on = simulateHookGate({ ...input, memory: DEFAULT_MEMORY });
    expect(on.before.exit).toBe(2);
    expect(on.before.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ011 deprecated new Buffer\(\.\.\.\) at line 10/);
    expect(on.after.line).toMatch(/^exit 0 \u00b7 ALLOWED/);
    expect(simulateHookGate(input).before.line).toBe(on.before.line);
    const off = simulateHookGate({ ...input, memory: setFlag(DEFAULT_MEMORY, "blockDeprecatedBufferCtor", false) });
    expect(off.before.line).not.toContain("LAZ011");
    const stillBuffer = simulateHookGate({ ...input, report: report({ modernCode: PACKET }), memory: DEFAULT_MEMORY });
    expect(stillBuffer.after.line).toMatch(/^exit 2 \u00b7 BLOCKED: LAZ011/);
  });
});

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
/** The real hook as Kiro Crew runs it: event JSON on stdin, KIROCREW_HOOK_* and LAZARUS_CREW_MEMORY in the environment. */
function runHook(stdin: string, memory?: string): Run {
  const env: Record<string, string | undefined> = { ...process.env, KIROCREW_HOOK_EVENT: "PreToolUse", KIROCREW_HOOK_CONTEXT: "", LAZARUS_CREW_MEMORY: memory ?? "" };
  const r = spawnSync(process.execPath, [HOOK], { cwd: root, input: stdin, encoding: "utf8", timeout: 30_000, env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const event = (tool: string, input: Record<string, unknown>): string => JSON.stringify({ tool_name: tool, tool_input: input });

describe("Crew Memory: the spawned PreToolUse hook (LAZ011 / LAZ012)", () => {
  it("exits 2 with BLOCKED: LAZ011 for new Buffer(...) when no memory is set (the default is on)", () => {
    const r = runHook(event("fs_write", { path: "src/packet.js", content: "var p = new Buffer(text, 'utf8');\n" }));
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("BLOCKED: LAZ011 deprecated new Buffer(...) at line 1: use Buffer.alloc(size) or Buffer.from(data)\n");
  });
  it("exits 2 with BLOCKED: LAZ012 for eval(...) and new Function(...)", () => {
    const e = runHook(event("str_replace", { path: "src/run.js", new_str: "function run(code) {\n  return eval(code);\n}\n" }));
    expect(e.status).toBe(2);
    expect(e.stderr).toBe("BLOCKED: LAZ012 dynamic eval(...) at line 2: replace it with a parser or a lookup table\n");
    const f = runHook(event("fs_write", { path: "src/run.js", content: "var f = new Function('a', 'return a');" }));
    expect(f.status).toBe(2);
    expect(f.stderr).toMatch(/^BLOCKED: LAZ012 dynamic Function\(\.\.\.\) at line 1/);
  });
  it("reports every blocked rule in one line", () => {
    const r = runHook(event("fs_write", { path: "a.js", content: "var b = new Buffer(2);\neval(b);" }));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^BLOCKED: LAZ011 .*; LAZ012 /);
  });
  it("exits 0 with the audit line for Buffer.alloc / Buffer.from code", () => {
    const r = runHook(event("fs_write", { path: "src/packet.js", content: BUFFER_FIXED }));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ gate: "lazarus-pretooluse/1", decision: "allow", scanned: true });
  });
  it("lets LAZARUS_CREW_MEMORY turn one rule off without touching the other", () => {
    const buffer = event("fs_write", { path: "a.js", content: "var b = new Buffer(2);" });
    const evalCall = event("fs_write", { path: "a.js", content: "eval(x);" });
    const noBuffer = JSON.stringify({ blockDeprecatedBufferCtor: false });
    expect(runHook(buffer, noBuffer).status).toBe(0);
    expect(runHook(evalCall, noBuffer).status).toBe(2);
    const noEval = JSON.stringify({ blockDynamicEval: false });
    expect(runHook(evalCall, noEval).status).toBe(0);
    expect(runHook(buffer, noEval).status).toBe(2);
    expect(runHook(buffer, memoryHookEnv(setFlag(setFlag(DEFAULT_MEMORY, "blockDeprecatedBufferCtor", false), "blockDynamicEval", false))).status).toBe(0);
    expect(runHook(evalCall, memoryHookEnv(setFlag(setFlag(DEFAULT_MEMORY, "blockDeprecatedBufferCtor", false), "blockDynamicEval", false))).status).toBe(0);
    // The dashboard's value for the default memory keeps both rules on.
    expect(runHook(buffer, memoryHookEnv(DEFAULT_MEMORY)).status).toBe(2);
    expect(runHook(evalCall, memoryHookEnv(DEFAULT_MEMORY)).status).toBe(2);
    // Only an explicit false turns a rule off.
    expect(runHook(buffer, JSON.stringify({ blockDeprecatedBufferCtor: "false" })).status).toBe(2);
  });
  it("still blocks LAZ008 and LAZ009 with the memory rules off", () => {
    const leak = runHook(event("fs_write", { path: "a.js", content: "function f() {\n  total = 0;\n}\n" }), JSON.stringify(OFF));
    expect(leak.status).toBe(2);
    expect(leak.stderr).toMatch(/^BLOCKED: LAZ008/);
  });
  it("fails closed on a malformed LAZARUS_CREW_MEMORY: bad JSON, an array, a number", () => {
    const safe = event("fs_write", { path: "a.js", content: "const ok = 1;" });
    expect(runHook(safe, "{").status).toBe(2);
    expect(runHook(safe, "{").stderr).toMatch(/^BLOCKED: malformed LAZARUS_CREW_MEMORY/);
    for (const bad of ["[]", "5", "null", '"x"']) {
      const r = runHook(safe, bad);
      expect(r.status, bad).toBe(2);
      expect(r.stderr, bad).toBe("BLOCKED: LAZARUS_CREW_MEMORY must be a JSON object\n");
    }
    expect(runHook(safe, "   ").status).toBe(0);
  });
  it("agrees with the evaluator for every built-in specimen, including the two new ones", () => {
    for (const s of SPECIMENS) {
      const input = event("fs_write", { path: "legacy.cjs", content: s.code });
      const direct = evaluateGate(JSON.parse(input) as unknown);
      const spawned = runHook(input);
      expect(spawned.status, s.id).toBe(direct.exitCode);
      if (!direct.allow) expect(spawned.stderr.trim(), s.id).toBe(`BLOCKED: ${direct.reasons.join("; ")}`);
    }
    expect(runHook(event("fs_write", { path: "legacy.cjs", content: PACKET })).stderr).toMatch(/^BLOCKED: LAZ011 deprecated new Buffer\(\.\.\.\) at line 10/);
    expect(runHook(event("fs_write", { path: "legacy.cjs", content: PACKET }), JSON.stringify(OFF)).status).toBe(0);
  });
});

describe("V21 fields: branchCoverage and typeInference", () => {
  it("reads the Studio's shape and rejects anything malformed", () => {
    expect(readBranchCoverage({ totalBranches: 7, hitBranches: 7, percentage: 100, coveredLines: [], uncoveredLines: [], branches: [] })).toEqual({ hit: 7, total: 7, percentage: 100 });
    expect(readBranchCoverage({ hit: 2, total: 3 })).toEqual({ hit: 2, total: 3, percentage: 66.7 });
    expect(readBranchCoverage({ hitBranches: 0, totalBranches: 0 })).toEqual({ hit: 0, total: 0, percentage: 100 });
    for (const bad of [undefined, null, 3, "x", [], {}, { hitBranches: 8, totalBranches: 7 }, { hitBranches: -1, totalBranches: 2 }, { hitBranches: 1.5, totalBranches: 2 }, { hitBranches: "1", totalBranches: 2 }]) expect(readBranchCoverage(bad), JSON.stringify(bad)).toBeUndefined();
    expect(readTypeInference({ inferredAnnotations: 6, jsdocTagsUsed: 4, typeofGuardsUsed: 3, anyCount: 0 })).toEqual({ inferredAnnotations: 6, jsdocTagsUsed: 4, typeofGuardsUsed: 3, anyCount: 0 });
    expect(readTypeInference({ inferredAnnotations: 2, anyCount: 1 })).toEqual({ inferredAnnotations: 2, jsdocTagsUsed: 0, typeofGuardsUsed: 0, anyCount: 1 });
    for (const bad of [undefined, null, {}, { inferredAnnotations: 2 }, { anyCount: 0 }, { inferredAnnotations: -1, anyCount: 0 }, { inferredAnnotations: "2", anyCount: 0 }]) expect(readTypeInference(bad), JSON.stringify(bad)).toBeUndefined();
  });
  it("words the badges like the Studio and says n/a when there is no metric", () => {
    expect(branchesProvenText(readBranchCoverage({ hitBranches: 7, totalBranches: 7 }))).toBe("Branches Proven: 7/7 (100%)");
    expect(branchesProvenText(readBranchCoverage({ hitBranches: 5, totalBranches: 6 }))).toBe("Branches Proven: 5/6 (83.3%)");
    expect(branchesProvenText(undefined)).toBe("Branches Proven: n/a");
    expect(typesInferredText(readTypeInference({ inferredAnnotations: 6, anyCount: 0 }))).toBe("Types Inferred: 6 strict (0 any)");
    expect(typesInferredText(undefined)).toBe("Types Inferred: n/a");
  });

  const sse = (result: Record<string, unknown>): Response => new Response(`data: ${JSON.stringify({ kind: "result", result })}\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const studio = (result: Record<string, unknown>): FetchLike => async (url) => {
    if (url.endsWith("/api/scan")) return json({ parsed: true, schema: { qty: "integer" } });
    if (url.endsWith("/api/resurrect")) return sse({ success: true, attempts: 2, fuzzReport: { totalRuns: 100 }, modernCode: "const x = 1;", ...result });
    if (url.endsWith("/api/mutation-audit")) return json({ totalMutants: 4, killed: 4, survived: 0, killRatePercent: 100, baselineVerified: true });
    return new Response("{}", { status: 404 });
  };
  const verify = (result: Record<string, unknown>) => verifySpecimen("https://lazarus.example", { name: "legacyFrankensteinEngine", code: "var a = 1;" }, { fetch: studio(result) });

  it("verifySpecimen carries both V21 fields into the report", async () => {
    const r = await verify({ branchCoverage: { totalBranches: 12, hitBranches: 12, percentage: 100, coveredLines: [], uncoveredLines: [], branches: [] }, typeInference: { inferredAnnotations: 6, jsdocTagsUsed: 4, typeofGuardsUsed: 3, anyCount: 0 } });
    expect(r.branchCoverage).toEqual({ hit: 12, total: 12, percentage: 100 });
    expect(r.typeInference).toEqual({ inferredAnnotations: 6, jsdocTagsUsed: 4, typeofGuardsUsed: 3, anyCount: 0 });
  });
  it("leaves both undefined for an async specimen, an older Studio, a malformed field or an unproven run", async () => {
    const plain = await verify({});
    expect(plain.branchCoverage).toBeUndefined();
    expect(plain.typeInference).toBeUndefined();
    expect("branchCoverage" in plain).toBe(false);
    const bad = await verify({ branchCoverage: { totalBranches: 1, hitBranches: 2 }, typeInference: "x" });
    expect(bad.branchCoverage).toBeUndefined();
    expect(bad.typeInference).toBeUndefined();
    const failed = await verify({ success: false, branchCoverage: { totalBranches: 2, hitBranches: 1 }, typeInference: { inferredAnnotations: 1, anyCount: 0 } });
    expect(failed.branchCoverage).toBeUndefined();
    expect(failed.typeInference).toBeUndefined();
  });
});

describe("V21 fields in the Audit Ledger", () => {
  const fields = (over: Partial<LedgerFields> = {}): LedgerFields => ({
    timestamp: "2026-03-04T05:06:07.000Z", specimenId: "legacyBufferPacket", parity: "PROVEN", purity: "PROVEN", mutantKill: "5/5", perfRatio: 1.1, sarifFindings: null,
    keyId: "k1", signature: "VERIFIED", policyGate: "PASS", policyDetail: "Policy Gate: PASS", ...over,
  });
  const run = (r: VerifyReport) => ({
    now: new Date("2026-03-04T05:06:07.000Z"), specimenId: "legacyBufferPacket", report: r, cert: { state: "skipped" as const, reason: "x" }, perf: { state: "skipped" as const, reason: "x" }, sarifFindings: null, gate: gate(DEFAULT_MEMORY),
  });
  it("records branches and types only when the Studio sent them", () => {
    const full = buildLedgerEntry(run(report({ branchCoverage: coverage(5, 6), typeInference: { inferredAnnotations: 6, jsdocTagsUsed: 1, typeofGuardsUsed: 1, anyCount: 0 } })));
    expect(full).toMatchObject({ branches: "5/6 (83.3%)", types: "6 strict (0 any)" });
    const { branchCoverage: _b, ...bare } = report();
    const none = buildLedgerEntry(run(bare));
    expect("branches" in none).toBe(false);
    expect("types" in none).toBe(false);
  });
  it("keeps the hash of an entry written before V21, so an existing ledger still verifies", async () => {
    const [entry] = await appendLedger([], fields());
    const old = JSON.stringify([1, "2026-03-04T05:06:07.000Z", "legacyBufferPacket", "PROVEN", "PROVEN", "5/5", 1.1, null, "k1", "VERIFIED", "PASS", "Policy Gate: PASS", "0".repeat(64)]);
    expect(entry?.hash).toBe(await sha256Hex(old));
    expect(await verifyLedger(readLedger([entry]))).toEqual({ intact: true });
  });
  it("chains the V21 fields: they verify, a tampered value breaks the chain, and a malformed one is not read", async () => {
    let ledger = await appendLedger([], fields());
    ledger = await appendLedger(ledger, fields({ branches: "12/12 (100%)", types: "6 strict (0 any)" }));
    expect(await verifyLedger(readLedger(ledger))).toEqual({ intact: true });
    expect(ledger[0]?.hash).not.toBe(ledger[1]?.hash);
    const tampered = ledger.map((e) => (e.seq === 2 ? { ...e, branches: "1/12 (8.3%)" } : e));
    expect(await verifyLedger(tampered)).toEqual({ intact: false, brokenAt: 2 });
    expect(readLedger([{ ...ledger[1], branches: 7 }])).toEqual([]);
    expect(readLedger([{ ...ledger[1], types: {} }])).toEqual([]);
  });
});

describe("dashboard source and bundle", () => {
  const src = readText("ui/src/App.tsx");
  it("renders the Crew Memory card with its controls, the V21 badges and the ledger columns", () => {
    for (const s of ["Crew Memory (Cross-Session Rules)", "MemoryPanel", "memory-panel", "Minimum branch coverage", "Block new Buffer(...) (LAZ011)", "Block eval(...) and new Function(...) (LAZ012)", "Preserve bitwise int32 operations", "Add rule", "Custom rule notes", "LAZARUS_CREW_MEMORY=", "memoryHookEnv(", "branchesProvenText(report.branchCoverage)", "typesInferredText(report.typeInference)", "v21-badges", '"Branches", "Types"', 'e.branches ?? "n/a"', 'e.types ?? "n/a"', "evaluateWithMemory(", "readMemory(src[\"memory\"])", "memory: config.memory"]) expect(src, s).toContain(s);
    expect(src.indexOf("<MemoryPanel")).toBeGreaterThan(src.indexOf("<HookGateTester"));
    expect(src.indexOf("<MemoryPanel")).toBeLessThan(src.indexOf("Signed Verification Audit Ledger"));
    expect(src).not.toContain("dangerouslySetInnerHTML");
  });
  it("writes the app config from exactly one call site, shared by settings, policies and memory", () => {
    expect([...src.matchAll(/\.put\(/g)]).toHaveLength(1);
    expect(src).toContain("apiRef.current.put(CONFIG_PATH, next)");
    expect([...src.matchAll(/persistConfig\(next\)/g)].length).toBeGreaterThanOrEqual(3);
    expect(src).toContain("const next = { ...config, memory };");
  });
  it("keeps memory.ts free of I/O, time, randomness, node imports and preview or mock words", () => {
    const memory = readText("ui/src/memory.ts");
    for (const s of ["fetch(", "Date.now", "new Date", "Math.random", "localStorage", "node:", "process.", "require("]) expect(memory, s).not.toContain(s);
    expect(memory).not.toMatch(/preview|mock-sdk|mock-ui|\bany\b/i);
    expect(memory).toContain('from "../../hooks/gate-policy.mjs"');
  });
  it("adds no runtime dependency and leaves app.json and its permissions alone", () => {
    expect(JSON.parse(readText("package.json"))).not.toHaveProperty("dependencies");
    expect(JSON.parse(readText("ui/package.json"))).not.toHaveProperty("dependencies");
    const app = JSON.parse(readText("app.json")) as Record<string, unknown>;
    expect(app["permissions"]).toEqual({ api: ["/api/status", "/api/crons", "/api/apps/lazarus-crew/config"], events: ["notification", "slots"], mcpTools: ["cron_list", "cron_add"], storage: true, cron: true, network: true });
  });
  it("the bundle has the memory card, the V21 badges, the LAZ011 / LAZ012 gate and the nine specimens, and no mock or preview code", () => {
    const code = readText("ui/dist/index.mjs");
    for (const s of ["Crew Memory (Cross-Session Rules)", "Branches Proven: ", "Types Inferred: ", "LAZARUS_CREW_MEMORY=", "legacyFrankensteinEngine", "legacyBufferPacket", "LAZ011", "LAZ012", "minBranchCoveragePct"]) expect(code, s).toContain(s);
    for (const s of ["mock-sdk", "mock-ui", "preview", "kc-frame", "/__preview", "react-dom", "PROXIED_API_PATHS", "node:"]) expect(code, s).not.toContain(s);
  });
});
