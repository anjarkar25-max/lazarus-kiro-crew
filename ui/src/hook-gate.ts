import { evaluateGate, type GateVerdict } from "../../hooks/gate-policy.mjs";
import { purityApplies, type CertificateVerdict, type CrewPolicy, type Extra, type VerifyReport } from "./lazarus-client.js";
import type { CrewMemory } from "./memory.js";

/**
 * The dashboard's "Test PreToolUse Hook" control. It builds the PreToolUse event a Kiro Crew agent would send when it exports the
 * PR bundle, and runs it through `evaluateGate`, the same function hooks/pretooluse-lazarus-gate.mjs runs for every tool call.
 * Nothing is mocked: the "after" side uses the resurrected code and the proof flags of the live run.
 */
export interface HookSide {
  readonly exit: 0 | 2;
  /** `exit 2 · BLOCKED: <reason>` or `exit 0 · ALLOWED (...)`, exactly what the hook prints. */
  readonly line: string;
  readonly reasons: readonly string[];
  readonly verdict: GateVerdict;
}
export interface HookGateResult {
  readonly before: HookSide;
  readonly after: HookSide;
}
export interface HookGateInput {
  readonly legacyCode: string;
  readonly report: VerifyReport;
  readonly cert: Extra<CertificateVerdict>;
  readonly policy: CrewPolicy;
  /** The live Crew Memory: its LAZ011 and LAZ012 flags reach the evaluator as LAZARUS_CREW_MEMORY reaches the hook. */
  readonly memory?: CrewMemory;
}
export const EXPORT_TOOL = "export_bundle";
export const EXPORT_PATH = "resurrected.ts";

/** The verification flags of a live run: parity, purity (`"n/a"` for async and multi-export specimens) and the Ed25519 check. */
export function verificationFlags(report: VerifyReport, cert: Extra<CertificateVerdict>, policy: CrewPolicy): Record<string, unknown> {
  const purity: boolean | "n/a" = report.purity !== undefined ? report.purity.proven : purityApplies(report) ? false : "n/a";
  return {
    parity: report.success,
    purity,
    ed25519: cert.state === "ok" && cert.value.valid,
    policy: { blockOnGlobalLeaks: policy.blockOnGlobalLeaks },
  };
}

export function side(verdict: GateVerdict, flags: Record<string, unknown> | undefined): HookSide {
  if (!verdict.allow) return { exit: 2, line: `exit 2 \u00b7 BLOCKED: ${verdict.reasons.join("; ")}`, reasons: verdict.reasons, verdict };
  const purity = flags?.["purity"] === "n/a" ? "Parity + Ed25519 Verified, Purity n/a" : "Parity + Purity + Ed25519 Verified";
  return { exit: 0, line: `exit 0 \u00b7 ALLOWED (${purity})`, reasons: [], verdict };
}

/** Runs the legacy export and the resurrected export through the hook's evaluator. */
export function simulateHookGate(input: HookGateInput): HookGateResult {
  const event = (code: string, lazarus?: Record<string, unknown>): unknown => ({
    tool_name: EXPORT_TOOL,
    tool_input: { path: EXPORT_PATH, content: code, ...(lazarus !== undefined ? { lazarus } : {}) },
  });
  const flags = verificationFlags(input.report, input.cert, input.policy);
  const before = evaluateGate(event(input.legacyCode), { event: "PreToolUse", memory: input.memory });
  const after = evaluateGate(event(input.report.modernCode, flags), { event: "PreToolUse", memory: input.memory });
  return { before: side(before, undefined), after: side(after, flags) };
}
