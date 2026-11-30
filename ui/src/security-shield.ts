import { evaluateGate } from "../../hooks/gate-policy.mjs";
import type { VerifyReport } from "./lazarus-client.js";
import { significant, tokenize, type Token } from "./syntax.js";
export type RuleId = "LAZ001" | "LAZ002" | "LAZ003" | "LAZ004" | "LAZ005" | "LAZ006" | "LAZ007" | "LAZ008" | "LAZ009" | "LAZ010" | "LAZ011" | "LAZ012" | "LAZ013";
export type PillarId = "memory-buffer" | "prototype-leaks" | "redos-eval" | "bitwise-types";
export type RuleSeverity = "high" | "medium" | "low";
export interface RuleMeta {
  readonly name: string;
  readonly severity: RuleSeverity;
  readonly pillar: PillarId;
}
/** Rule names follow the Lazarus audit table. The pillar is a display grouping: every rule is in exactly one. */
export const RULE_META: Readonly<Record<RuleId, RuleMeta>> = {
  LAZ001: { name: "BitwiseTruncation", severity: "medium", pillar: "bitwise-types" },
  LAZ002: { name: "ErrorFirstCallback", severity: "medium", pillar: "bitwise-types" },
  LAZ003: { name: "PrototypeChain", severity: "medium", pillar: "prototype-leaks" },
  LAZ004: { name: "VarOrArgumentsHoisting", severity: "medium", pillar: "memory-buffer" },
  LAZ005: { name: "CircularOrUnresolvableRequire", severity: "medium", pillar: "prototype-leaks" },
  LAZ006: { name: "UnparseableFile", severity: "high", pillar: "memory-buffer" },
  LAZ007: { name: "PromiseChain", severity: "medium", pillar: "bitwise-types" },
  LAZ008: { name: "GlobalLeak", severity: "high", pillar: "prototype-leaks" },
  LAZ009: { name: "PrototypePollution", severity: "high", pillar: "prototype-leaks" },
  LAZ010: { name: "LooseEqualityCoercion", severity: "low", pillar: "bitwise-types" },
  LAZ011: { name: "DeprecatedBufferConstructor", severity: "high", pillar: "memory-buffer" },
  LAZ012: { name: "DynamicEval", severity: "high", pillar: "redos-eval" },
  LAZ013: { name: "RegexDenialOfService", severity: "high", pillar: "redos-eval" },
};
export const RULE_IDS = Object.keys(RULE_META) as RuleId[];
export const PENALTY: Readonly<Record<RuleSeverity, number>> = { high: 25, medium: 12, low: 6 };
export interface Pillar {
  readonly id: PillarId;
  readonly label: string;
  readonly rules: readonly RuleId[];
}
const rulesOf = (id: PillarId): RuleId[] => RULE_IDS.filter((r) => RULE_META[r].pillar === id);
export const PILLARS: readonly Pillar[] = [
  { id: "memory-buffer", label: "Memory & Buffer", rules: rulesOf("memory-buffer") },
  { id: "prototype-leaks", label: "Prototype & Leaks", rules: rulesOf("prototype-leaks") },
  { id: "redos-eval", label: "ReDoS & Eval", rules: rulesOf("redos-eval") },
  { id: "bitwise-types", label: "Bitwise & Types", rules: rulesOf("bitwise-types") },
];
const BITWISE = new Set(["|", "&", "^", "~", "<<", ">>", ">>>", "|=", "&=", "^=", "<<=", ">>=", ">>>="]);
const CALLBACK_NAMES = new Set(["cb", "callback", "done"]);
const ERROR_FIRST_ARGS = new Set(["null", "err", "error", "new"]);
const isHookRule = (r: string): r is RuleId => (RULE_IDS as readonly string[]).includes(r);
/** The rules the PreToolUse hook itself detects (LAZ008, LAZ009, LAZ011, LAZ012, LAZ013): the same `evaluateGate` the hook runs. */
function hookRules(code: string): RuleId[] {
  const verdict = evaluateGate({ tool_name: "Write", tool_input: { path: "specimen.js", content: code } }, { event: "PreToolUse" });
  return verdict.findings.map((f) => f.rule).filter(isHookRule);
}
/** True for unbalanced brackets or a string, template or block comment that never closes. */
function unparseable(all: readonly Token[]): boolean {
  if (all.some((t) => t.unterminated === true)) return true;
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const stack: string[] = [];
  for (const t of all) {
    if (t.type !== "punct") continue;
    if (t.text === "(" || t.text === "[" || t.text === "{") stack.push(t.text);
    else if (pairs[t.text] !== undefined && stack.pop() !== pairs[t.text]) return true;
  }
  return stack.length > 0;
}
/** LAZ001 to LAZ007 and LAZ010 from the tokens (comments and string contents never match). */
function tokenRules(code: string): RuleId[] {
  const all = tokenize(code);
  const s = significant(all);
  const found = new Set<RuleId>();
  s.forEach((t, k) => {
    const prev = s[k - 1]?.text;
    const next = s[k + 1]?.text;
    if (t.type === "punct" && BITWISE.has(t.text)) found.add("LAZ001");
    if (CALLBACK_NAMES.has(t.text) && prev !== "." && next === "(" && ERROR_FIRST_ARGS.has(s[k + 2]?.text ?? "")) found.add("LAZ002");
    if (t.text === "prototype" && prev === ".") found.add("LAZ003");
    if (t.text === "create" && prev === "." && s[k - 2]?.text === "Object") found.add("LAZ003");
    if (t.text === "var" && t.type === "keyword") found.add("LAZ004");
    if (t.text === "arguments" && prev !== ".") found.add("LAZ004");
    if (t.text === "require" && prev !== "." && next === "(") {
      const arg = s[k + 2];
      if (arg?.type === "string" && /^["'`]\.{1,2}\//.test(arg.text)) found.add("LAZ005");
    }
    if (t.text === "Promise" && prev === "new") found.add("LAZ007");
    if (t.text === "then" && prev === "." && next === "(") found.add("LAZ007");
    if (t.type === "punct" && (t.text === "==" || t.text === "!=")) found.add("LAZ010");
  });
  if (unparseable(all)) found.add("LAZ006");
  return [...found];
}
/** Every rule from LAZ001 to LAZ013 that fires on `code`, in rule order. A local static scan: nothing is executed. */
export function detectRules(code: string): RuleId[] {
  const hits = new Set<RuleId>([...hookRules(code), ...tokenRules(code)]);
  return RULE_IDS.filter((r) => hits.has(r));
}
/** `100` minus the penalty of each distinct rule that fires (high 25, medium 12, low 6), never below 0. */
export function scoreOf(rules: Iterable<RuleId>): number {
  let score = 100;
  for (const r of new Set(rules)) score -= PENALTY[RULE_META[r].severity];
  return Math.max(0, score);
}
export const RULE_RANGE = "LAZ001\u2013LAZ013";
/** The distinct rule ids from LAZ001 to LAZ013 named in `text`, in rule order (for the Hook Tester chips). */
export function ruleIdsIn(text: string): RuleId[] {
  const named = new Set(text.match(/\bLAZ\d{3}\b/g) ?? []);
  return RULE_IDS.filter((r) => named.has(r));
}
export type PillarState = "clear" | "warn" | "risk";
export interface PillarStatus {
  readonly id: PillarId;
  readonly label: string;
  /** Every rule of the pillar. */
  readonly rules: readonly RuleId[];
  /** The rules lit right now. */
  readonly firing: readonly RuleId[];
  readonly state: PillarState;
  /** `CLEAR`, `WARNING` or `CRITICAL`. */
  readonly word: "CLEAR" | "WARNING" | "CRITICAL";
  /** The legacy code tripped a rule of this pillar and the verified rewrite removed it. */
  readonly fixed: boolean;
}
export type ShieldMode = "legacy" | "verified" | "unproven";
export interface ShieldView {
  readonly mode: ShieldMode;
  readonly beforeRules: readonly RuleId[];
  readonly afterRules: readonly RuleId[] | null;
  readonly beforeScore: number;
  readonly afterScore: number | null;
  readonly pillars: readonly PillarStatus[];
}
/**
 * The security view of the active specimen. Before a live run it shows the legacy code. With a run whose parity is proven it shows
 * the resurrected code. Bitwise operations that remain in a proven rewrite do not light LAZ001, because Lazarus keeps int32
 * semantics on purpose and proves them with exact Object.is parity. With a run whose parity is not proven it keeps the legacy state.
 */
export function shieldOf(input: { readonly legacyCode: string; readonly report: VerifyReport | null }): ShieldView {
  const beforeRules = detectRules(input.legacyCode);
  const { report } = input;
  const mode: ShieldMode = report === null ? "legacy" : report.success ? "verified" : "unproven";
  const afterRules = mode === "verified" && report !== null ? detectRules(report.modernCode).filter((r) => r !== "LAZ001") : null;
  const lit = afterRules ?? beforeRules;
  const pillars = PILLARS.map((p): PillarStatus => {
    const firing = p.rules.filter((r) => lit.includes(r));
    const state: PillarState = firing.some((r) => RULE_META[r].severity === "high") ? "risk" : firing.length > 0 ? "warn" : "clear";
    const fixed = mode === "verified" && firing.length === 0 && p.rules.some((r) => beforeRules.includes(r));
    return { id: p.id, label: p.label, rules: p.rules, firing, state, word: state === "risk" ? "CRITICAL" : state === "warn" ? "WARNING" : "CLEAR", fixed };
  });
  return { mode, beforeRules, afterRules, beforeScore: scoreOf(beforeRules), afterScore: afterRules === null ? null : scoreOf(afterRules), pillars };
}
