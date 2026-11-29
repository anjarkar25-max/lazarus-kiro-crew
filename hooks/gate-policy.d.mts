export const GATE_ID: string;
export const MAX_SCAN_CHARS: number;
export const CODE_KEYS: readonly string[];
export interface LeakFinding {
  readonly name: string;
  readonly line: number;
}
export interface PollutionFinding {
  readonly line: number;
  readonly message: string;
}
export interface GateFinding {
  readonly rule: "LAZ008" | "LAZ009";
  readonly line: number;
  readonly message: string;
}
export interface GateVerdict {
  /** True only when nothing blocked the call. */
  readonly allow: boolean;
  /** 0 to allow, 2 to deny. */
  readonly exitCode: 0 | 2;
  /** Why the call is blocked (empty when allowed). */
  readonly reasons: readonly string[];
  readonly findings: readonly GateFinding[];
  readonly tool: string;
  /** A write or export tool whose code payload was scanned. */
  readonly scanned: boolean;
  readonly exportsBundle: boolean;
  /** Set when KIROCREW_HOOK_EVENT is not PreToolUse. */
  readonly skipped?: string;
}
export interface GateOptions {
  /** KIROCREW_HOOK_EVENT */
  readonly event?: string | undefined;
  /** KIROCREW_HOOK_CONTEXT */
  readonly context?: string | undefined;
}
export function blank(code: string, keepStrings: boolean): string;
export function findGlobalLeaks(code: string): LeakFinding[];
export function findProtoPollution(code: string): PollutionFinding[];
export function evaluateGate(event: unknown, opts?: GateOptions): GateVerdict;
