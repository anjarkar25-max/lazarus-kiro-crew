import { blank, findDeprecatedBuffer, findRedos } from "../../hooks/gate-policy.mjs";
import { evaluatePolicy, type CrewPolicy, type PolicyRun, type PolicyVerdict } from "./lazarus-client.js";

/**
 * Crew Memory: the team's cross-session migration rules. Pure and deterministic (no I/O, no clock, no randomness): the dashboard
 * stores the object in the app config through its one `persistConfig` call, and `evaluateWithMemory` and the PreToolUse hook read it.
 */
export interface CrewMemory {
  /** Policy Gate: block when the measured branch coverage of the resurrected code is below this percentage (0 to 100). */
  readonly minBranchCoveragePct: number;
  /** LAZ011: block `new Buffer(...)` (Policy Gate on the resurrected code, PreToolUse hook on every write). */
  readonly blockDeprecatedBufferCtor: boolean;
  /** LAZ012: block `eval(...)` and `new Function(...)` at the PreToolUse hook. */
  readonly blockDynamicEval: boolean;
  /** Policy Gate: legacy int32 bit operations (`| 0`, `>>>`, `<<`, `&`) must survive in the resurrected code. */
  readonly preserveBitwiseInt32Ops: boolean;
  /** Free-text rules written by the team, shown to every session. */
  readonly notes: readonly string[];
}
export type MemoryFlag = "blockDeprecatedBufferCtor" | "blockDynamicEval" | "preserveBitwiseInt32Ops";
export const MEMORY_LIMITS = { maxNotes: 20, maxNoteChars: 200 } as const;
export const DEFAULT_MEMORY: CrewMemory = { minBranchCoveragePct: 80, blockDeprecatedBufferCtor: true, blockDynamicEval: true, preserveBitwiseInt32Ops: true, notes: [] };
/** The outcome of an edit: the new memory, or why it was refused (the old memory then stays as it is). */
export type MemoryResult = { readonly ok: true; readonly memory: CrewMemory } | { readonly ok: false; readonly error: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const flag = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
const normalizeNote = (text: string): string => text.replace(/\s+/g, " ").trim();
const sameNote = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A threshold typed by a person: a number, or a string holding one. Blank and non-numeric input give undefined. */
function parseThreshold(raw: unknown): number | undefined {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  return Number.isFinite(n) ? Math.round(n) : undefined;
}
/** The `memory` field of the saved app config. Anything missing or malformed falls back to its default; bad notes are dropped. */
export function readMemory(v: unknown): CrewMemory {
  if (!isRecord(v)) return DEFAULT_MEMORY;
  const threshold = parseThreshold(v["minBranchCoveragePct"]);
  const notes: string[] = [];
  if (Array.isArray(v["notes"])) {
    for (const raw of v["notes"] as unknown[]) {
      if (typeof raw !== "string") continue;
      const note = normalizeNote(raw);
      if (note === "" || note.length > MEMORY_LIMITS.maxNoteChars || notes.some((n) => sameNote(n, note))) continue;
      if (notes.length < MEMORY_LIMITS.maxNotes) notes.push(note);
    }
  }
  return {
    minBranchCoveragePct: threshold !== undefined && threshold >= 0 && threshold <= 100 ? threshold : DEFAULT_MEMORY.minBranchCoveragePct,
    blockDeprecatedBufferCtor: flag(v["blockDeprecatedBufferCtor"], DEFAULT_MEMORY.blockDeprecatedBufferCtor),
    blockDynamicEval: flag(v["blockDynamicEval"], DEFAULT_MEMORY.blockDynamicEval),
    preserveBitwiseInt32Ops: flag(v["preserveBitwiseInt32Ops"], DEFAULT_MEMORY.preserveBitwiseInt32Ops),
    notes,
  };
}

export function setThreshold(memory: CrewMemory, raw: unknown): MemoryResult {
  const n = parseThreshold(raw);
  if (n === undefined) return { ok: false, error: "The minimum branch coverage must be a number from 0 to 100." };
  if (n < 0 || n > 100) return { ok: false, error: `The minimum branch coverage must be from 0 to 100, not ${n}.` };
  return { ok: true, memory: { ...memory, minBranchCoveragePct: n } };
}
export function setFlag(memory: CrewMemory, key: MemoryFlag, on: boolean): CrewMemory {
  return { ...memory, [key]: on };
}
/** Validates a note against the others (`skip` is the index being edited). Returns the cleaned text or the refusal. */
function checkNote(memory: CrewMemory, text: string, skip: number): { readonly note: string } | { readonly error: string } {
  const note = normalizeNote(text);
  if (note === "") return { error: "A rule note cannot be empty." };
  if (note.length > MEMORY_LIMITS.maxNoteChars) return { error: `A rule note is at most ${MEMORY_LIMITS.maxNoteChars} characters (this one has ${note.length}).` };
  if (memory.notes.some((n, i) => i !== skip && sameNote(n, note))) return { error: "That rule note already exists." };
  return { note };
}
export function addNote(memory: CrewMemory, text: string): MemoryResult {
  if (memory.notes.length >= MEMORY_LIMITS.maxNotes) return { ok: false, error: `Crew Memory holds at most ${MEMORY_LIMITS.maxNotes} rule notes.` };
  const checked = checkNote(memory, text, -1);
  return "error" in checked ? { ok: false, error: checked.error } : { ok: true, memory: { ...memory, notes: [...memory.notes, checked.note] } };
}
export function editNote(memory: CrewMemory, index: number, text: string): MemoryResult {
  if (!Number.isInteger(index) || index < 0 || index >= memory.notes.length) return { ok: false, error: "That rule note does not exist." };
  const checked = checkNote(memory, text, index);
  return "error" in checked ? { ok: false, error: checked.error } : { ok: true, memory: { ...memory, notes: memory.notes.map((n, i) => (i === index ? checked.note : n)) } };
}
export function deleteNote(memory: CrewMemory, index: number): MemoryResult {
  if (!Number.isInteger(index) || index < 0 || index >= memory.notes.length) return { ok: false, error: "That rule note does not exist." };
  return { ok: true, memory: { ...memory, notes: memory.notes.filter((_, i) => i !== index) } };
}

/** The JSON the PreToolUse hook reads from its LAZARUS_CREW_MEMORY environment variable (only the flags the hook enforces). */
export function memoryHookEnv(memory: CrewMemory): string {
  return JSON.stringify({ blockDeprecatedBufferCtor: memory.blockDeprecatedBufferCtor, blockDynamicEval: memory.blockDynamicEval });
}

/** True when the code uses a 32-bit bit operation: `|`, `&`, `^`, `~`, `<<` or `>>` (also `>>>`), outside comments and strings. */
export function usesInt32Ops(code: string): boolean {
  return /<<|>>|(?<![|&])[|&^](?![|&])|~/.test(blank(code, false));
}

export interface MemoryRun extends PolicyRun {
  /** The legacy source of the specimen that was verified. */
  readonly legacyCode: string;
}
/**
 * The Policy Gate with Crew Memory: `evaluatePolicy` plus the memory rules, judged against what the live run returned. Memory rules
 * apply only to a proven resurrection (a run without parity is blocked anyway). Branch coverage that the Studio did not measure is a
 * note, not a block: a threshold cannot be broken by a number that does not exist.
 */
export function evaluateWithMemory(policy: CrewPolicy, memory: CrewMemory, run: MemoryRun): PolicyVerdict {
  const base = evaluatePolicy(policy, run);
  const { report } = run;
  if (!report.success) return base;
  const reasons = [...base.reasons];
  const notes = [...base.notes];
  const cov = report.branchCoverage;
  if (cov !== undefined) {
    if (cov.hit * 100 < memory.minBranchCoveragePct * cov.total) {
      reasons.push(`branch coverage ${cov.hit}/${cov.total} (${cov.percentage}%) is below the Crew Memory minimum of ${memory.minBranchCoveragePct}%`);
    }
  } else if (memory.minBranchCoveragePct > 0) {
    notes.push("branch coverage: n/a (the Studio measured none for this specimen)");
  }
  if (memory.blockDeprecatedBufferCtor) {
    const hit = findDeprecatedBuffer(report.modernCode)[0];
    if (hit !== undefined) reasons.push(`LAZ011 new Buffer(...) is still in the resurrected code (line ${hit.line})`);
  }
  const redos = findRedos(report.modernCode)[0];
  if (redos !== undefined) reasons.push(`LAZ013 catastrophic nested-quantifier regex is still in the resurrected code (line ${redos.line})`);
  if (memory.preserveBitwiseInt32Ops && usesInt32Ops(run.legacyCode) && !usesInt32Ops(report.modernCode)) {
    reasons.push("Crew Memory preserves bitwise int32 operations, but the resurrected code has none");
  }
  const pass = reasons.length === 0;
  return { pass, reasons, notes, label: pass ? "Policy Gate: PASS" : `Policy Gate: BLOCKED (${reasons.join("; ")})` };
}
