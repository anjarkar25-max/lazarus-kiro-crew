import { evaluateGate } from "../../hooks/gate-policy.mjs";
import { EXPORT_PATH, EXPORT_TOOL, side, type HookSide } from "./hook-gate.js";
import { RULE_IDS, type RuleId } from "./security-shield.js";
import { SPECIMENS } from "./specimens.js";
/**
 * Inbound Live Studio Bridge. The Lazarus Studio opens this page with `?specimen=&parity=&rules=&source=lazarus-studio`.
 * Every value is untrusted: it is length-capped and checked against an allowlist here, and the banner renders the result as
 * React text nodes only (never markup). A value that fails its check is dropped, not repaired.
 */
export const STUDIO_URL = "https://lazarus-yf0a.onrender.com";
export const HANDOFF_SOURCE = "lazarus-studio";
/** Longest raw query value that is looked at; anything longer is ignored whole. */
export const MAX_PARAM_CHARS = 256;
export const MAX_RULES = RULE_IDS.length;
const SPECIMEN_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const PARITY_RE = /^(\d{1,3})(?:\.(\d{1,2}))?%?$/;
export interface Handoff {
  /** True when `source=lazarus-studio` was sent. */
  readonly fromStudio: boolean;
  /** A specimen id that passed the allowlist, else null. */
  readonly specimen: string | null;
  /** A `specimen` parameter was sent but rejected, so the banner can say so without echoing it. */
  readonly specimenRejected: boolean;
  /** Normalized parity such as `100%` or `99.5%`, else null. */
  readonly parity: string | null;
  /** Distinct, known rule ids in rule order. */
  readonly rules: readonly RuleId[];
}
function param(params: URLSearchParams, key: string): string | null {
  const raw = params.get(key);
  if (raw === null) return null;
  const value = raw.trim();
  return value.length > MAX_PARAM_CHARS ? "" : value;
}
export function parseParity(raw: string): string | null {
  const m = PARITY_RE.exec(raw);
  if (m === null) return null;
  const value = Number(`${m[1]}${m[2] !== undefined ? `.${m[2]}` : ""}`);
  return value >= 0 && value <= 100 ? `${value}%` : null;
}
export function parseRules(raw: string): RuleId[] {
  const named = new Set(
    raw
      .split(",", MAX_RULES * 2)
      .map((t) => t.trim().toUpperCase())
      .filter((t) => (RULE_IDS as readonly string[]).includes(t)),
  );
  return RULE_IDS.filter((r) => named.has(r));
}
/** Parses `window.location.search`. Returns null (no banner) when there is neither `source=lazarus-studio` nor a `specimen` parameter. */
export function parseHandoff(search: string): Handoff | null {
  const params = new URLSearchParams(search.length > 4096 ? "" : search);
  const source = param(params, "source");
  const specimenRaw = param(params, "specimen");
  const fromStudio = source === HANDOFF_SOURCE;
  const specimenSent = specimenRaw !== null && specimenRaw !== "";
  if (!fromStudio && !specimenSent) return null;
  const specimen = specimenRaw !== null && SPECIMEN_RE.test(specimenRaw) ? specimenRaw : null;
  const parityRaw = param(params, "parity");
  const rulesRaw = param(params, "rules");
  return {
    fromStudio,
    specimen,
    specimenRejected: specimenSent && specimen === null,
    parity: parityRaw === null ? null : parseParity(parityRaw),
    rules: rulesRaw === null ? [] : parseRules(rulesRaw),
  };
}
/** The built-in specimen named by the handoff (case-insensitive id match), if any. */
export function findSpecimen(id: string | null): (typeof SPECIMENS)[number] | undefined {
  if (id === null) return undefined;
  const wanted = id.toLowerCase();
  return SPECIMENS.find((s) => s.id.toLowerCase() === wanted);
}
export interface HandoffGate {
  readonly side: HookSide;
  /** Flagged rules that the gate itself reported, in rule order. */
  readonly confirmed: readonly RuleId[];
}
/**
 * Runs the PreToolUse evaluator (the function the hook runs) on a legacy export of `code` and checks which of the incoming
 * rules it confirms. Local and in memory: no network, no worker.
 */
export function runHandoffGate(code: string, flagged: readonly RuleId[]): HandoffGate {
  const verdict = evaluateGate({ tool_name: EXPORT_TOOL, tool_input: { path: EXPORT_PATH, content: code } }, { event: "PreToolUse" });
  const text = verdict.reasons.join(" ");
  return { side: side(verdict, undefined), confirmed: flagged.filter((r) => text.includes(r)) };
}
