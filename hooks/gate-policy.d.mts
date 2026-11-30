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
  readonly rule: "LAZ008" | "LAZ009" | "LAZ011" | "LAZ012" | "LAZ013";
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
  /** Crew Memory flags (see readGateMemory). Both gate flags are on when this is omitted. */
  readonly memory?: unknown;
}
export interface GateMemory {
  /** LAZ011: block new Buffer(...). */
  readonly blockDeprecatedBufferCtor: boolean;
  /** LAZ012: block eval(...), new Function(...) and Function(...). */
  readonly blockDynamicEval: boolean;
}
export interface DynamicEvalFinding {
  readonly line: number;
  readonly call: string;
}
export const GATE_MEMORY_DEFAULTS: GateMemory;
/** Only an explicit `false` turns a flag off. Throws for a value that is neither undefined, null nor an object. */
export function readGateMemory(raw: unknown): GateMemory;
export interface RedosFinding {
  readonly line: number;
  /** The regex source, without slashes or flags. */
  readonly pattern: string;
  readonly via: "regex literal" | "RegExp(...)";
}
/** True for a regex source with a group repeated without bound around an inner unbounded repeat, e.g. (a+)+. */
export function isCatastrophicRegex(pattern: string): boolean;
/** LAZ013: regex literals and RegExp("...") strings with a catastrophic nested quantifier. */
export function findRedos(code: string): RedosFinding[];
export function findDeprecatedBuffer(code: string): Array<{ readonly line: number }>;
export function findDynamicEval(code: string): DynamicEvalFinding[];
export function blank(code: string, keepStrings: boolean): string;
export function findGlobalLeaks(code: string): LeakFinding[];
export function findProtoPollution(code: string): PollutionFinding[];
export function evaluateGate(event: unknown, opts?: GateOptions): GateVerdict;
