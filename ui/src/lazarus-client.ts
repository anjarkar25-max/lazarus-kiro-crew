// Client for a Lazarus Studio (https://github.com/anjarkar25-max/lazarus). No React, no SDK: the dashboard page and the
// tests both import it. Every request has its own timeout and honours the caller's AbortSignal. Failures are typed and
// carry their cause; nothing is ever filled in when the Studio did not answer.

import { FetchTimeoutError, resilientBudgetMs, resilientFetch, type FetchLike, type ResilientFetchOptions } from "./resilient-fetch.js";

export type { FetchLike };

export type StudioErrorKind = "invalid-url" | "invalid-input" | "timeout" | "aborted" | "http" | "network" | "protocol";

export class StudioError extends Error {
  constructor(
    readonly kind: StudioErrorKind,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "StudioError";
  }
}

export const DEFAULT_STUDIO_URL = "https://lazarus-yf0a.onrender.com";
export const TIMEOUTS = { health: 5_000, scan: 10_000, resurrect: 60_000, audit: 45_000, naive: 45_000, certificate: 10_000, perf: 20_000, sarif: 25_000 } as const;
export const MAX_SPECIMEN_CHARS = 64_000;
export const MAX_LINK_CHARS = 4096;

/** Origin of a Studio URL: https only (plain http just for localhost), no credentials. Throws invalid-url. */
export function normalizeStudioUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") throw new StudioError("invalid-url", "Set a Lazarus Studio URL first.");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new StudioError("invalid-url", `"${raw}" is not a valid URL.`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new StudioError("invalid-url", "The Lazarus Studio URL must use https:// (http:// is allowed only for localhost).");
  }
  if (url.username !== "" || url.password !== "") throw new StudioError("invalid-url", "The Lazarus Studio URL must not contain credentials.");
  return url.origin;
}

interface CallOptions {
  readonly fetch?: FetchLike;
  readonly signal?: AbortSignal;
  /**
   * Retry through resilientFetch (3 retries, 3 s / 6 s / 10 s backoff, 45 s per attempt). On by default for the real `fetch`.
   * With an injected `fetch` it is off, so a test that simulates a failure sees it at once, unless it passes `true` or options here.
   */
  readonly resilient?: boolean | ResilientFetchOptions;
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

/** The fetch a call uses, and the extra time its deadline gets to cover retries and backoff waits. */
function transportOf(opts: CallOptions): { readonly fetch: FetchLike; readonly extraMs: number } {
  const base = opts.fetch ?? defaultFetch;
  const wanted = opts.resilient ?? opts.fetch === undefined;
  if (wanted === false) return { fetch: base, extraMs: 0 };
  const options: ResilientFetchOptions = typeof wanted === "object" ? wanted : {};
  return { fetch: (input, init) => resilientFetch(input, init, { ...options, fetch: base }), extraMs: resilientBudgetMs(options) };
}

/** Runs `work` with a signal that aborts after `ms` or when `parent` aborts; maps the abort to timeout / aborted. */
async function withDeadline<T>(ms: number, what: string, parent: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const onParentAbort = (): void => controller.abort();
  if (parent !== undefined) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  try {
    return await work(controller.signal);
  } catch (err: unknown) {
    if (err instanceof StudioError) throw err;
    if (err instanceof FetchTimeoutError) throw new StudioError("timeout", `${what}: ${err.message}.`);
    if (timedOut) throw new StudioError("timeout", `${what}: no answer within ${Math.round(ms / 1000)} s.`);
    if (controller.signal.aborted) throw new StudioError("aborted", `${what} was cancelled.`);
    const detail = err instanceof Error ? err.message : String(err);
    throw new StudioError(
      "network",
      `${what} failed: the Studio is unreachable, or the browser blocked the request because the Studio does not allow cross-origin calls (CORS). (${detail})`
    );
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParentAbort);
  }
}

async function readJson(response: Response, what: string): Promise<unknown> {
  const text = await response.text();
  let data: unknown;
  try {
    data = text === "" ? null : JSON.parse(text);
  } catch {
    throw new StudioError(
      response.ok ? "protocol" : "http",
      `${what}: ${response.ok ? "the Studio returned a non-JSON body" : `HTTP ${response.status}`} (${text.slice(0, 120).trim() || "empty"})`,
      response.status
    );
  }
  if (!response.ok) {
    const message = isRecord(data) && typeof data["error"] === "string" ? data["error"] : "no error message";
    throw new StudioError("http", `${what}: HTTP ${response.status}: ${message}`, response.status);
  }
  return data;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

async function postJson(base: string, path: string, body: unknown, ms: number, what: string, opts: CallOptions): Promise<unknown> {
  const { fetch: fetchImpl, extraMs } = transportOf(opts);
  return withDeadline(ms + extraMs, what, opts.signal, async (signal) => {
    const response = await fetchImpl(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    return readJson(response, what);
  });
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
export type StudioHealth =
  | { readonly state: "online"; readonly service: string; readonly ms: number }
  /** The Studio answered, but without CORS headers, so the browser hid the body. Live verification will be blocked. */
  | { readonly state: "reachable-no-cors"; readonly ms: number }
  | { readonly state: "offline"; readonly error: string };

export async function checkStudio(rawUrl: unknown, opts: CallOptions & { readonly timeoutMs?: number } = {}): Promise<StudioHealth> {
  let base: string;
  try {
    base = normalizeStudioUrl(rawUrl);
  } catch (err: unknown) {
    return { state: "offline", error: err instanceof Error ? err.message : String(err) };
  }
  const fetchImpl = opts.fetch ?? defaultFetch;
  const ms = opts.timeoutMs ?? TIMEOUTS.health;
  const started = Date.now();
  try {
    const data = await withDeadline(ms, "Health check", opts.signal, async (signal) => readJson(await fetchImpl(`${base}/health`, { signal }), "Health check"));
    const service = isRecord(data) && typeof data["service"] === "string" ? data["service"] : "lazarus";
    if (!isRecord(data) || data["status"] !== "ok") return { state: "offline", error: "Health check: unexpected answer from /health" };
    return { state: "online", service, ms: Date.now() - started };
  } catch (err: unknown) {
    if (!(err instanceof StudioError) || err.kind !== "network") return { state: "offline", error: err instanceof Error ? err.message : String(err) };
  }
  // A CORS rejection and an unreachable host look the same to a script. An opaque no-cors request tells them apart:
  // it resolves only if the server actually answered.
  try {
    await withDeadline(ms, "Health check", opts.signal, (signal) => fetchImpl(`${base}/health`, { signal, mode: "no-cors" }));
    return { state: "reachable-no-cors", ms: Date.now() - started };
  } catch (err: unknown) {
    return { state: "offline", error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Silent cold-start warm-up: `GET /health` through resilientFetch, so a sleeping Render service gets time to start before the
 * dashboard's visible health check runs. It never throws and sets no state of its own (the wake banner is driven by resilientFetch).
 * Resolves true when the Studio answered with a 2xx, false for anything else, including an invalid URL or an abort.
 */
export async function warmUpStudio(rawUrl: unknown, opts: CallOptions = {}): Promise<boolean> {
  let base: string;
  try {
    base = normalizeStudioUrl(rawUrl);
  } catch {
    return false;
  }
  const { fetch: fetchImpl } = transportOf({ ...opts, resilient: opts.resilient ?? true });
  try {
    const response = await fetchImpl(`${base}/health`, opts.signal === undefined ? {} : { signal: opts.signal });
    void response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Live verification: scan -> resurrect (SSE) -> mutation audit
// ---------------------------------------------------------------------------
export type ParamKind = "integer" | "number" | "string" | "boolean" | "json";
export type FlatSchema = Record<string, ParamKind>;

export interface Specimen {
  readonly name: string;
  readonly code: string;
  /** Fuzz schema to use instead of the scanner's suggestion (the error-first callback specimen needs it). */
  readonly schema?: FlatSchema;
}

export type VerifyStep = "scan" | "resurrect" | "audit" | "done";

export interface TypecheckSummary {
  readonly passed: boolean;
  readonly errorCount: number;
  readonly filesChecked: number;
}

export type MutationSummary =
  | { readonly ran: true; readonly killed: number; readonly total: number; readonly survived: number; readonly killRatePercent: number; readonly baselineVerified: boolean }
  | { readonly ran: false; readonly reason: string };

export interface VerifyReport {
  readonly name: string;
  readonly schema: FlatSchema | Record<string, FlatSchema>;
  readonly success: boolean;
  readonly attempts: number;
  readonly fuzzRuns: number;
  /** Why parity failed, as the Studio reported it. */
  readonly counterexample?: string;
  readonly typecheck?: TypecheckSummary;
  readonly mutation: MutationSummary;
  readonly modernCode: string;
  /** The Ed25519 signature block of the Resurrection Certificate, when the Studio (V13 or later) sent one. */
  readonly certificate?: CertificateSignature;
  /** The specimen was an error-first callback or Promise chain converted to async/await (the Studio reports `asyncCallback`). */
  readonly asyncCallback?: boolean;
  /** The AST rules the Studio kept and rolled back (Rule Blame), when it reported them (V15 or later). */
  readonly rules?: RuleSummary;
  /** The purity proof (V18): global leaks, prototype safety and input-mutation parity. Absent for an older Studio, async and multi-export specimens. */
  readonly purity?: PuritySummary;
  /** V21 AST branch coverage of the resurrected code over the proof inputs. Absent for an older Studio and for async and multi-export specimens. */
  readonly branchCoverage?: BranchCoverageSummary;
  /** V21 Type Alchemist V2 summary of the exported TypeScript. Absent for an older Studio and for async and multi-export specimens. */
  readonly typeInference?: TypeInferenceSummary;
}

// ---------------------------------------------------------------------------
// Lazarus V21: Branch Coverage and the Type Alchemist V2 (additive fields of POST /api/resurrect)
// ---------------------------------------------------------------------------
export interface BranchCoverageSummary {
  readonly hit: number;
  readonly total: number;
  /** 0 to 100, one decimal; 100 when the code has no branch (the Studio's formula). */
  readonly percentage: number;
}
export interface TypeInferenceSummary {
  /** Parameters and return types that were inferred as something more precise than unknown. */
  readonly inferredAnnotations: number;
  readonly jsdocTagsUsed: number;
  readonly typeofGuardsUsed: number;
  /** Explicit any annotations and casts in the exported TypeScript. */
  readonly anyCount: number;
}
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
/** `branchCoverage` of a result (`hitBranches` / `totalBranches`, or `hit` / `total`), or undefined when absent or malformed. */
export function readBranchCoverage(v: unknown): BranchCoverageSummary | undefined {
  if (!isRecord(v)) return undefined;
  const hit = v["hitBranches"] ?? v["hit"];
  const total = v["totalBranches"] ?? v["total"];
  if (!count(hit) || !count(total) || hit > total) return undefined;
  return { hit, total, percentage: total === 0 ? 100 : Math.round((hit / total) * 1000) / 10 };
}
/** `typeInference` of a result, or undefined when absent or malformed. */
export function readTypeInference(v: unknown): TypeInferenceSummary | undefined {
  if (!isRecord(v)) return undefined;
  const { inferredAnnotations, anyCount } = v;
  if (!count(inferredAnnotations) || !count(anyCount)) return undefined;
  return { inferredAnnotations, anyCount, jsdocTagsUsed: count(v["jsdocTagsUsed"]) ? v["jsdocTagsUsed"] : 0, typeofGuardsUsed: count(v["typeofGuardsUsed"]) ? v["typeofGuardsUsed"] : 0 };
}
/** `Branches Proven: 7/7 (100%)`, the Studio's wording; `Branches Proven: n/a` when the run measured none. */
export function branchesProvenText(c: BranchCoverageSummary | undefined): string {
  return c === undefined ? "Branches Proven: n/a" : `Branches Proven: ${c.hit}/${c.total} (${c.percentage}%)`;
}
/** `Types Inferred: 6 strict (0 any)`, the Studio's wording; `Types Inferred: n/a` when the run reported none. */
export function typesInferredText(t: TypeInferenceSummary | undefined): string {
  return t === undefined ? "Types Inferred: n/a" : `Types Inferred: ${t.inferredAnnotations} strict (${t.anyCount} any)`;
}

export interface RuleSummary {
  readonly applied: readonly string[];
  readonly rolledBack: readonly string[];
}
/** Rule names from `result.ruleBlame` (V15): kept rules and the ones the Exorcist rolled back. Undefined when absent. */
export function readRules(v: unknown): RuleSummary | undefined {
  if (!Array.isArray(v)) return undefined;
  const applied: string[] = [];
  const rolledBack: string[] = [];
  for (const e of v) {
    if (!isRecord(e) || typeof e["rule"] !== "string") continue;
    if (e["status"] === "applied" && !applied.includes(e["rule"])) applied.push(e["rule"]);
    else if (e["status"] === "rolled-back" && !rolledBack.includes(e["rule"])) rolledBack.push(e["rule"]);
  }
  return { applied, rolledBack };
}

const KINDS: readonly string[] = ["integer", "number", "string", "boolean", "json"];
export const isFlatSchema = (v: unknown): v is FlatSchema => isRecord(v) && Object.values(v).every((k) => typeof k === "string" && KINDS.includes(k));

/** Reads a server-sent event stream and returns the first `result` frame; `error` frames and missing results throw. */
export async function readResurrectStream(response: Response, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (!response.ok) {
    await readJson(response, "Resurrection");
    throw new StudioError("http", `Resurrection: HTTP ${response.status}`, response.status);
  }
  if (response.body === null) throw new StudioError("protocol", "Resurrection: the Studio sent no event stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const frame = (raw: string): Record<string, unknown> | undefined => {
    const data = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data === "") return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      throw new StudioError("protocol", `Resurrection: malformed event (${data.slice(0, 80)})`);
    }
    if (!isRecord(parsed)) throw new StudioError("protocol", "Resurrection: malformed event");
    if (parsed["kind"] === "error") throw new StudioError("http", `Resurrection failed on the Studio: ${typeof parsed["message"] === "string" ? parsed["message"] : "unknown error"}`);
    if (parsed["kind"] === "result") {
      if (!isRecord(parsed["result"])) throw new StudioError("protocol", "Resurrection: the result frame has no result");
      return parsed["result"];
    }
    return undefined;
  };
  try {
    for (;;) {
      if (signal?.aborted) throw new StudioError("aborted", "Resurrection was cancelled.");
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = done ? "" : (parts.pop() ?? "");
      for (const part of parts) {
        const result = frame(part);
        if (result !== undefined) return result;
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  throw new StudioError("protocol", "Resurrection: the stream ended without a result.");
}

function summarizeTypecheck(v: unknown): TypecheckSummary | undefined {
  if (!isRecord(v) || typeof v["errorCount"] !== "number") return undefined;
  return { passed: v["passed"] === true || v["errorCount"] === 0, errorCount: v["errorCount"], filesChecked: typeof v["filesChecked"] === "number" ? v["filesChecked"] : 0 };
}

/** Scans, resurrects and audits one specimen on the Studio. `onStep` reports progress. */
export async function verifySpecimen(rawUrl: unknown, specimen: Specimen, opts: CallOptions & { readonly onStep?: (step: VerifyStep) => void } = {}): Promise<VerifyReport> {
  const base = normalizeStudioUrl(rawUrl);
  const code = specimen.code;
  if (code.trim() === "") throw new StudioError("invalid-input", "Paste a legacy snippet or pick a built-in specimen first.");
  if (code.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The snippet is ${code.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);

  opts.onStep?.("scan");
  const scan = await postJson(base, "/api/scan", { legacyCode: code }, TIMEOUTS.scan, "Scan", opts);
  if (!isRecord(scan)) throw new StudioError("protocol", "Scan: unexpected answer");
  if (scan["parsed"] !== true) throw new StudioError("invalid-input", `The snippet does not parse: ${typeof scan["parseError"] === "string" ? scan["parseError"] : "syntax error"}`);
  const rawSchema = specimen.schema ?? scan["schema"];
  const schema: FlatSchema | Record<string, FlatSchema> | undefined = isFlatSchema(rawSchema)
    ? rawSchema
    : isRecord(rawSchema) && Object.values(rawSchema).every(isFlatSchema)
      ? (rawSchema as Record<string, FlatSchema>)
      : undefined;
  if (schema === undefined || Object.keys(schema).length === 0) throw new StudioError("invalid-input", "Scan: Lazarus found no function or input to fuzz in this snippet.");
  const name = specimen.name.trim() !== "" ? specimen.name.trim() : typeof scan["functionName"] === "string" ? scan["functionName"] : "specimen";

  opts.onStep?.("resurrect");
  const { fetch: fetchImpl, extraMs } = transportOf(opts);
  const result = await withDeadline(TIMEOUTS.resurrect + extraMs, "Resurrection", opts.signal, async (signal) => {
    const response = await fetchImpl(`${base}/api/resurrect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, legacyCode: code, schema, provenance: { kind: "paste", label: "Kiro Crew: lazarus-crew" } }),
      signal,
    });
    return readResurrectStream(response, signal);
  });
  const fuzz = isRecord(result["fuzzReport"]) ? result["fuzzReport"] : {};
  const counterexample = isRecord(fuzz["counterexample"]) && typeof fuzz["counterexample"]["reason"] === "string" ? fuzz["counterexample"]["reason"] : undefined;
  const success = result["success"] === true;
  const modernCode = typeof result["modernCode"] === "string" ? result["modernCode"] : "";
  const typecheck = summarizeTypecheck(result["typecheck"]);

  const signature = isRecord(result["certificate"]) ? readSignature(result["certificate"]["signature"]) : undefined;
  const asyncCallback = isRecord(result["asyncCallback"]);
  const rules = readRules(result["ruleBlame"]);
  const purity = readPurity(result["purityProof"]);
  const branchCoverage = success ? readBranchCoverage(result["branchCoverage"]) : undefined;
  const typeInference = success ? readTypeInference(result["typeInference"]) : undefined;
  let mutation: MutationSummary;
  if (!success) {
    mutation = { ran: false, reason: "Parity was not proven, so there is no verified code to attack." };
  } else if (asyncCallback) {
    mutation = { ran: false, reason: "Error-first callback specimen: the mutation audit covers synchronous specimens." };
  } else if (!isFlatSchema(schema)) {
    mutation = { ran: false, reason: "Multi-export module: run the audit per function in the Studio." };
  } else if (Object.keys(schema).length > 16) {
    mutation = { ran: false, reason: "The audit accepts at most 16 parameters." };
  } else {
    opts.onStep?.("audit");
    try {
      const audit = await postJson(base, "/api/mutation-audit", { legacyCode: code, modernCode, schema, seed: 1337 }, TIMEOUTS.audit, "Mutation audit", opts);
      if (!isRecord(audit) || typeof audit["killed"] !== "number" || typeof audit["totalMutants"] !== "number") throw new StudioError("protocol", "Mutation audit: unexpected answer");
      mutation = {
        ran: true,
        killed: audit["killed"],
        total: audit["totalMutants"],
        survived: typeof audit["survived"] === "number" ? audit["survived"] : audit["totalMutants"] - audit["killed"],
        killRatePercent: typeof audit["killRatePercent"] === "number" ? audit["killRatePercent"] : 0,
        baselineVerified: audit["baselineVerified"] === true,
      };
    } catch (err: unknown) {
      if (err instanceof StudioError && err.kind === "aborted") throw err;
      mutation = { ran: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }
  opts.onStep?.("done");
  return {
    name,
    schema,
    success,
    attempts: typeof result["attempts"] === "number" ? result["attempts"] : 0,
    fuzzRuns: typeof fuzz["totalRuns"] === "number" ? fuzz["totalRuns"] : 0,
    ...(counterexample !== undefined ? { counterexample } : {}),
    ...(typecheck !== undefined ? { typecheck } : {}),
    mutation,
    modernCode,
    ...(signature !== undefined ? { certificate: signature } : {}),
    ...(asyncCallback ? { asyncCallback: true } : {}),
    ...(rules !== undefined ? { rules } : {}),
    ...(purity !== undefined ? { purity } : {}),
    ...(branchCoverage !== undefined ? { branchCoverage } : {}),
    ...(typeInference !== undefined ? { typeInference } : {}),
  };
}

// ---------------------------------------------------------------------------
// Lazarus V13: Naive AI trap (POST /api/compare-naive)
// ---------------------------------------------------------------------------
export interface NaiveRewrite {
  readonly rule: string;
  readonly why: string;
  readonly before: string;
  readonly after: string;
}
export interface NaiveCounterexample {
  /** The input as the Studio formats it, for example `n = -0`. */
  readonly input: string;
  readonly legacyOutput: string;
  readonly naiveOutput: string;
  readonly reason: string;
}
export type NaiveComparison =
  | { readonly trap: true; readonly counterexample: NaiveCounterexample; readonly naiveCode: string; readonly rewrites: readonly NaiveRewrite[]; readonly totalRuns: number }
  | { readonly trap: false; readonly note: string; readonly naiveCode: string; readonly rewrites: readonly NaiveRewrite[]; readonly totalRuns: number };
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
function readRewrites(v: unknown): NaiveRewrite[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r: unknown) => (isRecord(r) && typeof r["rule"] === "string" ? [{ rule: r["rule"], why: str(r["why"]), before: str(r["before"]), after: str(r["after"]) }] : []));
}
/** Runs a deterministic naive (LLM-style) rewrite of the specimen through the same exact Object.is fuzzer. */
export async function compareNaive(rawUrl: unknown, specimen: Specimen, opts: CallOptions = {}): Promise<NaiveComparison> {
  const base = normalizeStudioUrl(rawUrl);
  if (specimen.code.trim() === "") throw new StudioError("invalid-input", "Paste a legacy snippet or pick a built-in specimen first.");
  if (specimen.code.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The snippet is ${specimen.code.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  const body = { legacyCode: specimen.code, seed: 1337, ...(specimen.schema !== undefined ? { schema: specimen.schema } : {}) };
  const data = await postJson(base, "/api/compare-naive", body, TIMEOUTS.naive, "Naive AI comparison", opts);
  if (!isRecord(data) || typeof data["passed"] !== "boolean") throw new StudioError("protocol", "Naive AI comparison: unexpected answer");
  const common = { naiveCode: str(data["naiveCode"]), rewrites: readRewrites(data["rewrites"]), totalRuns: typeof data["totalRuns"] === "number" ? data["totalRuns"] : 0 };
  const cx = data["counterexample"];
  if (!data["passed"] && isRecord(cx)) {
    return { trap: true, ...common, counterexample: { input: str(cx["input"], "unknown input"), legacyOutput: str(cx["legacyOutput"], "unknown"), naiveOutput: str(cx["naiveOutput"], "unknown"), reason: str(cx["reason"]) } };
  }
  if (!data["passed"]) throw new StudioError("protocol", "Naive AI comparison: the Studio reported a divergence without a counterexample");
  return { trap: false, ...common, note: str(data["note"], "The naive rewrite matched the legacy code over the fuzzed domain.") };
}
// ---------------------------------------------------------------------------
// Lazarus V13: Ed25519 certificate verification (POST /api/verify-certificate)
// ---------------------------------------------------------------------------
export interface CertificateSignature {
  readonly payload: Record<string, unknown>;
  readonly signatureB64: string;
  readonly publicKeyPem: string;
  readonly keyId: string;
}
export interface CertificateVerdict {
  readonly valid: boolean;
  readonly reason: string;
  readonly expectedDigest: string;
  readonly actualDigest: string;
  readonly keyId: string;
  /** The signing key is the Studio's own key. Absent when the Studio did not say. */
  readonly trustedKey?: boolean;
}
/** The signature block of `result.certificate.signature`, or undefined when it is absent or malformed. */
export function readSignature(v: unknown): CertificateSignature | undefined {
  if (!isRecord(v) || !isRecord(v["payload"])) return undefined;
  const { signatureB64, publicKeyPem, keyId } = v;
  if (typeof signatureB64 !== "string" || signatureB64 === "" || typeof publicKeyPem !== "string" || publicKeyPem === "" || typeof keyId !== "string") return undefined;
  return { payload: v["payload"], signatureB64, publicKeyPem, keyId };
}
/** Asks the Studio to verify `resurrectedCode` against a signature block. */
export async function verifyCertificate(
  rawUrl: unknown,
  input: { readonly signature: CertificateSignature; readonly resurrectedCode: string; readonly legacyCode?: string },
  opts: CallOptions = {}
): Promise<CertificateVerdict> {
  const base = normalizeStudioUrl(rawUrl);
  const { signature } = input;
  if (input.resurrectedCode.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The code is ${input.resurrectedCode.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  const body = {
    payload: signature.payload,
    signatureB64: signature.signatureB64,
    publicKeyPem: signature.publicKeyPem,
    resurrectedCode: input.resurrectedCode,
    ...(input.legacyCode !== undefined ? { legacyCode: input.legacyCode } : {}),
  };
  const data = await postJson(base, "/api/verify-certificate", body, TIMEOUTS.certificate, "Certificate verification", opts);
  if (!isRecord(data) || typeof data["valid"] !== "boolean") throw new StudioError("protocol", "Certificate verification: unexpected answer");
  return {
    valid: data["valid"],
    reason: str(data["reason"]),
    expectedDigest: str(data["expectedDigest"]),
    actualDigest: str(data["actualDigest"]),
    keyId: str(data["keyId"]),
    ...(typeof data["trustedKey"] === "boolean" ? { trustedKey: data["trustedKey"] } : {}),
  };
}
/** A copy of `code` with exactly one character changed (same length). Empty input gets one space. */
export function flipOneChar(code: string): string {
  const i = code.search(/[A-Za-z0-9]/);
  if (i < 0) return code === "" ? " " : `${code.slice(0, 1) === "x" ? "y" : "x"}${code.slice(1)}`;
  const ch = code.charAt(i);
  const next = ch === "z" ? "a" : ch === "Z" ? "A" : ch === "9" ? "0" : String.fromCharCode(ch.charCodeAt(0) + 1);
  return code.slice(0, i) + next + code.slice(i + 1);
}
export interface TamperTest {
  readonly intact: CertificateVerdict;
  readonly tampered: CertificateVerdict;
  /** The intact code verified AND the one-character change was rejected. */
  readonly detected: boolean;
}
/** Verifies the code as issued, then with one character changed. Nothing local is modified. */
export async function testTamper(rawUrl: unknown, signature: CertificateSignature, resurrectedCode: string, opts: CallOptions = {}): Promise<TamperTest> {
  const intact = await verifyCertificate(rawUrl, { signature, resurrectedCode }, opts);
  const tampered = await verifyCertificate(rawUrl, { signature, resurrectedCode: flipOneChar(resurrectedCode) }, opts);
  return { intact, tampered, detected: intact.valid && !tampered.valid };
}
// ---------------------------------------------------------------------------
// Lazarus V14: runtime Performance Parity (POST /api/perf-parity)
// ---------------------------------------------------------------------------
export type PerfVerdict = "faster" | "parity" | "slower";
export type PerfParity =
  | {
      readonly skipped: false;
      /** legacy time / resurrected time per call: above 1 means the resurrected code is faster. */
      readonly ratio: number;
      readonly legacyMedianUs: number;
      readonly resurrectedMedianUs: number;
      readonly verdict: PerfVerdict;
      readonly iterations: number;
      readonly inputs: number;
    }
  | { readonly skipped: true; readonly reason: string };
const PERF_VERDICTS: readonly string[] = ["faster", "parity", "slower"];
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Benchmarks the legacy code against the resurrected code in the Studio's sandbox. A skip is a result, not an error. */
export async function perfParity(rawUrl: unknown, input: { readonly legacyCode: string; readonly modernCode: string; readonly schema?: FlatSchema }, opts: CallOptions = {}): Promise<PerfParity> {
  const base = normalizeStudioUrl(rawUrl);
  if (input.legacyCode.trim() === "" || input.modernCode.trim() === "") throw new StudioError("invalid-input", "Performance Parity needs the legacy code and the resurrected code.");
  if (input.legacyCode.length > MAX_SPECIMEN_CHARS || input.modernCode.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The code is longer than the ${MAX_SPECIMEN_CHARS} characters the Studio accepts.`);
  const body = { legacyCode: input.legacyCode, modernCode: input.modernCode, ...(input.schema !== undefined ? { schema: input.schema } : {}) };
  const data = await postJson(base, "/api/perf-parity", body, TIMEOUTS.perf, "Performance Parity", opts);
  if (!isRecord(data)) throw new StudioError("protocol", "Performance Parity: unexpected answer");
  if (data["skipped"] === true) return { skipped: true, reason: str(data["reason"], "The Studio skipped the benchmark.") };
  if (!finite(data["ratio"]) || !finite(data["legacyMedianUs"]) || !finite(data["resurrectedMedianUs"]) || typeof data["verdict"] !== "string" || !PERF_VERDICTS.includes(data["verdict"])) {
    throw new StudioError("protocol", "Performance Parity: the answer has no ratio, medians or verdict");
  }
  return {
    skipped: false,
    ratio: data["ratio"],
    legacyMedianUs: data["legacyMedianUs"],
    resurrectedMedianUs: data["resurrectedMedianUs"],
    verdict: data["verdict"] as PerfVerdict,
    iterations: finite(data["iterations"]) ? data["iterations"] : 0,
    inputs: finite(data["inputs"]) ? data["inputs"] : 0,
  };
}
/** `1.12x · 3.4µs vs 3.8µs` (ratio, resurrected time vs legacy time per call). */
export function perfLabel(p: Extract<PerfParity, { skipped: false }>): string {
  const us = (n: number): string => `${n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2)}\u00b5s`;
  return `${p.ratio.toFixed(2)}x \u00b7 ${us(p.resurrectedMedianUs)} vs ${us(p.legacyMedianUs)}`;
}

// ---------------------------------------------------------------------------
// Lazarus V16: SARIF 2.1.0 Risk Audit (POST /api/audit-sarif)
// ---------------------------------------------------------------------------
export const SARIF_EXAMPLES = ["legacy-circular-ledger", "legacy-invoice-engine", "legacy-text-pipeline"] as const;
export type SarifExample = (typeof SARIF_EXAMPLES)[number];
export const SARIF_FILE = "lazarus-crew-audit.sarif";
export type SarifSource = { readonly code: string } | { readonly example: string };
export type FindingSeverity = "high" | "medium" | "info";
export interface SarifFinding {
  readonly ruleId: string;
  readonly ruleName: string;
  readonly severity: FindingSeverity;
  readonly uri: string;
  readonly line: number;
  readonly message: string;
  /** Fix guidance for the rule. */
  readonly fix: string;
  readonly snippet: { readonly startLine: number; readonly lines: readonly string[] };
}
export interface SarifRuleCount {
  readonly id: string;
  readonly title: string;
  readonly severity: FindingSeverity;
  readonly count: number;
}
export interface SarifAudit {
  readonly source: { readonly kind: "code" | "example"; readonly name: string };
  readonly findings: readonly SarifFinding[];
  readonly byRule: readonly SarifRuleCount[];
  readonly totals: { readonly high: number; readonly medium: number; readonly info: number };
  readonly total: number;
  readonly files: number;
  readonly readiness: number;
  readonly grade: string;
  /** The SARIF 2.1.0 log exactly as the Studio sent it. */
  readonly sarif: Record<string, unknown>;
}
const SEVERITIES: readonly string[] = ["high", "medium", "info"];
const LEVEL_SEVERITY: Record<string, FindingSeverity> = { error: "high", warning: "medium", note: "info" };
const sev = (v: unknown, level: unknown): FindingSeverity => (typeof v === "string" && SEVERITIES.includes(v) ? (v as FindingSeverity) : (LEVEL_SEVERITY[String(level)] ?? "info"));
function readFinding(v: unknown): SarifFinding[] {
  if (!isRecord(v) || typeof v["ruleId"] !== "string" || !isRecord(v["snippet"])) return [];
  const lines = Array.isArray(v["snippet"]["lines"]) ? v["snippet"]["lines"].filter((l): l is string => typeof l === "string") : [];
  return [{ ruleId: v["ruleId"], ruleName: str(v["ruleName"]), severity: sev(v["severity"], v["level"]), uri: str(v["uri"], "specimen.js"), line: finite(v["line"]) ? v["line"] : 1, message: str(v["message"]), fix: str(v["fix"]), snippet: { startLine: finite(v["snippet"]["startLine"]) ? v["snippet"]["startLine"] : 1, lines } }];
}
/** Runs the Studio's static risk audit (never executes the code) on pasted code or one of the example repos. */
export async function auditSarif(rawUrl: unknown, source: SarifSource, opts: CallOptions = {}): Promise<SarifAudit> {
  const base = normalizeStudioUrl(rawUrl);
  const hasCode = "code" in source;
  const hasExample = "example" in source;
  if (hasCode === hasExample) throw new StudioError("invalid-input", "Audit either the specimen code or one example repository.");
  if ("code" in source) {
    if (source.code.trim() === "") throw new StudioError("invalid-input", "Paste a legacy snippet or pick a built-in specimen first.");
    if (source.code.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The snippet is ${source.code.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  }
  let data: unknown;
  try {
    data = await postJson(base, "/api/audit-sarif", "code" in source ? { code: source.code } : { example: source.example }, TIMEOUTS.sarif, "SARIF audit", opts);
  } catch (err: unknown) {
    if (err instanceof StudioError && err.kind === "http" && err.status === 404 && !/example/i.test(err.message)) throw new StudioError("http", "SARIF audit: this Studio has no POST /api/audit-sarif (it needs Lazarus V16).", 404);
    throw err;
  }
  if (!isRecord(data) || !isRecord(data["sarif"]) || !isRecord(data["summary"]) || !Array.isArray(data["findings"]) || !isRecord(data["source"])) throw new StudioError("protocol", "SARIF audit: unexpected answer");
  const summary = data["summary"];
  const totals = isRecord(summary["totals"]) ? summary["totals"] : {};
  const count = (k: string): number => (finite(totals[k]) ? totals[k] : 0);
  const findings = data["findings"].flatMap(readFinding);
  const byRule = Array.isArray(summary["byRule"])
    ? summary["byRule"].flatMap((r: unknown): SarifRuleCount[] => (isRecord(r) && typeof r["id"] === "string" ? [{ id: r["id"], title: str(r["title"], str(r["name"])), severity: sev(undefined, r["level"]), count: finite(r["count"]) ? r["count"] : 0 }] : []))
    : [];
  return {
    source: { kind: data["source"]["kind"] === "example" ? "example" : "code", name: str(data["source"]["name"], "specimen.js") },
    findings,
    byRule,
    totals: { high: count("high"), medium: count("medium"), info: count("info") },
    total: finite(summary["total"]) ? summary["total"] : findings.length,
    files: finite(summary["files"]) ? summary["files"] : 0,
    readiness: finite(summary["readiness"]) ? summary["readiness"] : 0,
    grade: str(summary["grade"]),
    sarif: data["sarif"],
  };
}
export interface FindingGroup {
  readonly severity: FindingSeverity;
  readonly label: string;
  readonly count: number;
  readonly rules: ReadonlyArray<{ readonly ruleId: string; readonly ruleName: string; readonly findings: readonly SarifFinding[] }>;
}
const SEVERITY_LABEL: ReadonlyArray<readonly [FindingSeverity, string]> = [
  ["high", "High \u00b7 error"],
  ["medium", "Medium \u00b7 warning"],
  ["info", "Info \u00b7 note"],
];
/** Findings grouped by severity (high, medium, info), then by rule id, then by file and line. Empty groups are left out. */
export function groupFindings(findings: readonly SarifFinding[]): FindingGroup[] {
  const groups: FindingGroup[] = [];
  for (const [severity, label] of SEVERITY_LABEL) {
    const inSeverity = findings.filter((f) => f.severity === severity);
    if (inSeverity.length === 0) continue;
    const ids = [...new Set(inSeverity.map((f) => f.ruleId))].sort();
    groups.push({
      severity,
      label,
      count: inSeverity.length,
      rules: ids.map((ruleId) => {
        const items = inSeverity.filter((f) => f.ruleId === ruleId).sort((a, b) => (a.uri === b.uri ? a.line - b.line : a.uri < b.uri ? -1 : 1));
        return { ruleId, ruleName: items[0]?.ruleName ?? ruleId, findings: items };
      }),
    });
  }
  return groups;
}
/** The text of the downloaded `.sarif` file: the Studio's log, pretty-printed. */
export function sarifFileText(sarif: Record<string, unknown>): string {
  return `${JSON.stringify(sarif, null, 2)}\n`;
}
// ---------------------------------------------------------------------------
// Mission Control: the Archaeologist -> Necromancer -> Exorcist handoff, derived from what the runs actually returned
// ---------------------------------------------------------------------------
/** A follow-up check that runs after a verification: it can be skipped (with a reason) or fail without hiding the parity result. */
export type Extra<T> =
  | { readonly state: "idle" }
  | { readonly state: "running" }
  | { readonly state: "ok"; readonly value: T }
  | { readonly state: "skipped"; readonly reason: string }
  | { readonly state: "error"; readonly error: string };
export type StageStatus = "pending" | "running" | "done" | "warn" | "failed";
export interface HandoffStage {
  readonly id: "archaeologist" | "necromancer" | "exorcist";
  readonly label: "Archaeologist" | "Necromancer" | "Exorcist";
  readonly status: StageStatus;
  /** Facts the runs produced, one short line each. A check that did not run says so; nothing is invented. */
  readonly facts: readonly string[];
}
export interface HandoffInput {
  /** A live verification was started (and not reset since). */
  readonly started: boolean;
  /** The verification is still running. */
  readonly busy: boolean;
  /** The last step the verification reported (kept after a failure, so the failing stage is known). */
  readonly reached: VerifyStep | null;
  readonly error: string;
  readonly report: VerifyReport | null;
  readonly naive: Extra<NaiveComparison>;
  readonly perf: Extra<PerfParity>;
  readonly cert: Extra<CertificateVerdict>;
  readonly tamper: Extra<TamperTest>;
  /** The Crew Policy Gate verdict of this run, once evaluated. A blocked gate fails the Exorcist step. */
  readonly policy?: PolicyVerdict | undefined;
}
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** The three-agent handoff bar: exact status and facts per stage. Pure, so the dashboard and the tests share it. */
export function handoffOf(input: HandoffInput): HandoffStage[] {
  const { started, busy, reached, error, report } = input;
  // Not running any more and no report: the run failed (its error) or was cancelled.
  const failedNow = !busy && report === null;
  const why = error !== "" ? error : "Cancelled before a result";
  const pendingStage = (id: HandoffStage["id"], label: HandoffStage["label"]): HandoffStage => ({ id, label, status: "pending", facts: [] });
  if (!started) return [pendingStage("archaeologist", "Archaeologist"), pendingStage("necromancer", "Necromancer"), pendingStage("exorcist", "Exorcist")];

  // Archaeologist: POST /api/scan
  const scanned = reached !== null && reached !== "scan";
  const archaeologist: HandoffStage = {
    id: "archaeologist",
    label: "Archaeologist",
    status: scanned ? "done" : failedNow ? "failed" : "running",
    facts: scanned ? ["AST scanned: the snippet parses", ...(report !== undefined && report !== null ? [`fuzz schema ${JSON.stringify(report.schema)}`] : [])] : failedNow ? [why] : ["Scanning (POST /api/scan)"],
  };

  // Necromancer: POST /api/resurrect
  let necromancer: HandoffStage;
  if (!scanned) necromancer = pendingStage("necromancer", "Necromancer");
  else if (report === null) {
    const resurrecting = reached === "resurrect";
    necromancer = { id: "necromancer", label: "Necromancer", status: failedNow && resurrecting ? "failed" : "running", facts: failedNow && resurrecting ? [why] : ["Resurrecting and fuzzing (POST /api/resurrect)"] };
  } else {
    const facts = [plural(report.attempts, "attempt"), report.typecheck === undefined ? "tsc --strict: not reported" : `tsc --strict: ${plural(report.typecheck.errorCount, "error")}`];
    if (report.rules !== undefined) facts.push(`rules applied: ${report.rules.applied.join(", ") || "none"}`, `rules rolled back: ${report.rules.rolledBack.join(", ") || "none"}`);
    else facts.push("rules applied / rolled back: not reported by this Studio");
    necromancer = { id: "necromancer", label: "Necromancer", status: report.success ? "done" : "failed", facts };
  }

  // Exorcist: exact Object.is parity, mutants, Naive AI, Performance Parity, Ed25519
  let exorcist: HandoffStage;
  if (report === null) exorcist = pendingStage("exorcist", "Exorcist");
  else if (!report.success) {
    exorcist = { id: "exorcist", label: "Exorcist", status: "failed", facts: ["Object.is parity: NOT PROVEN", ...(report.counterexample !== undefined ? [`counterexample: ${report.counterexample}`] : []), ...(input.policy !== undefined ? [input.policy.label] : [])] };
  } else {
    const m = report.mutation;
    const { naive, perf, cert, tamper } = input;
    const facts = [`Object.is parity: PROVEN (${plural(report.fuzzRuns, "fuzz run")})`];
    facts.push(m.ran ? `Mutants killed: ${m.killed}/${m.total} (${m.killRatePercent}%)` : `Mutants: not run (${m.reason})`);
    facts.push(naive.state === "ok" ? (naive.value.trap ? "Naive AI trap: caught" : "Naive AI trap: none over the fuzzed domain") : `Naive AI trap: ${naive.state === "skipped" ? `not run (${naive.reason})` : naive.state === "error" ? `unavailable (${naive.error})` : "checking"}`);
    facts.push(perf.state === "ok" ? (perf.value.skipped ? `Perf Parity: skipped (${perf.value.reason})` : `Perf Parity: ${perfLabel(perf.value)} (${perf.value.verdict})`) : `Perf Parity: ${perf.state === "skipped" ? `not run (${perf.reason})` : perf.state === "error" ? `unavailable (${perf.error})` : "measuring"}`);
    facts.push(cert.state === "ok" ? (cert.value.valid ? "Ed25519: VERIFIED" : "Ed25519: TAMPER DETECTED") : cert.state === "skipped" ? "Ed25519: UNSIGNED" : cert.state === "error" ? `Ed25519: unavailable (${cert.error})` : "Ed25519: verifying");
    if (tamper.state === "ok") facts.push(tamper.value.detected ? "1-byte tamper: detected" : "1-byte tamper: NOT detected");
    facts.push(report.purity !== undefined ? `Purity: ${report.purity.proven ? "PROVEN" : "NOT PROVEN"} (${purityLine(report.purity)})` : `Purity: ${purityVerdict(report)}`);
    if (input.policy !== undefined) facts.push(input.policy.label);
    const inFlight = busy || [naive, perf, cert].some((e) => e.state === "running" || e.state === "idle");
    const bad = (cert.state === "ok" && !cert.value.valid) || (m.ran && !m.baselineVerified) || (tamper.state === "ok" && !tamper.value.detected) || (report.purity !== undefined && !report.purity.proven) || (input.policy !== undefined && !input.policy.pass);
    const warn = (m.ran && m.survived > 0) || cert.state === "skipped" || cert.state === "error" || naive.state === "error" || perf.state === "error" || (perf.state === "ok" && !perf.value.skipped && perf.value.verdict === "slower");
    exorcist = { id: "exorcist", label: "Exorcist", status: inFlight ? "running" : bad ? "failed" : warn ? "warn" : "done", facts };
  }
  return [archaeologist, necromancer, exorcist];
}
// ---------------------------------------------------------------------------
// "Open in Lazarus Studio": the Studio's #specimen= lab link (same encoding as its Copy Lab Link button)
// ---------------------------------------------------------------------------
/** `<studio>/#specimen=<base64url UTF-8 JSON>`, or undefined when the URL is invalid or the link would exceed 4 KB. */
export function studioLabLink(rawUrl: unknown, specimen: Specimen): string | undefined {
  let base: string;
  try {
    base = normalizeStudioUrl(rawUrl);
  } catch {
    return undefined;
  }
  if (specimen.code.trim() === "") return undefined;
  const name = /^[A-Za-z0-9_$.-]{0,80}$/.test(specimen.name) ? specimen.name : "";
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, name, code: specimen.code }));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const hash = "#specimen=" + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return hash.length > MAX_LINK_CHARS ? undefined : `${base}/${hash}`;
}

// ---------------------------------------------------------------------------
// Lazarus V18: the fifth proof pillar, purity (`purityProof` of POST /api/resurrect)
// ---------------------------------------------------------------------------
export interface PuritySummary {
  /** Undeclared globals the legacy code assigns (found in its AST, plus any new global its run created). */
  readonly globalLeaksDetected: readonly string[];
  /** The resurrected code runs under "use strict" with every leak declared and adds nothing to globalThis. */
  readonly globalLeaksEliminated: boolean;
  /** Object.prototype and Array.prototype are untouched after both runs. */
  readonly prototypeSafe: boolean;
  /** Every input has the identical (Object.is) state after the legacy call and after the resurrected call. */
  readonly inputMutationParity: boolean;
  /** Information: the legacy code changed one of its inputs. */
  readonly legacyMutatesInput: boolean;
  readonly samples: number;
  readonly proven: boolean;
}
/** The `purityProof` of a result, or undefined when the Studio sent none (older than V18, async, multi-export) or it is malformed. */
export function readPurity(v: unknown): PuritySummary | undefined {
  if (!isRecord(v)) return undefined;
  const leaks = v["globalLeaksDetected"];
  if (!Array.isArray(leaks) || !leaks.every((x) => typeof x === "string")) return undefined;
  const flag = (k: string): boolean | undefined => (typeof v[k] === "boolean" ? (v[k] as boolean) : undefined);
  const eliminated = flag("globalLeaksEliminated");
  const prototypeSafe = flag("prototypeSafe");
  const mutationParity = flag("inputMutationParity");
  if (eliminated === undefined || prototypeSafe === undefined || mutationParity === undefined) return undefined;
  return {
    globalLeaksDetected: leaks as string[],
    globalLeaksEliminated: eliminated,
    prototypeSafe,
    inputMutationParity: mutationParity,
    legacyMutatesInput: v["legacyMutatesInput"] === true,
    samples: finite(v["samples"]) ? v["samples"] : 0,
    proven: v["proven"] === true && eliminated && prototypeSafe && mutationParity,
  };
}
/** Async and multi-export specimens are not purity-audited by the Studio. */
export function purityApplies(report: VerifyReport): boolean {
  return report.asyncCallback !== true && !(!report.mutation.ran && /^Multi-export module/.test(report.mutation.reason));
}
/** `PROVEN`, `NOT PROVEN`, `not measured` (a synchronous specimen without a proof) or `n/a` (async / multi-export). */
export function purityVerdict(report: VerifyReport): "PROVEN" | "NOT PROVEN" | "not measured" | "n/a" {
  if (report.purity !== undefined) return report.purity.proven ? "PROVEN" : "NOT PROVEN";
  return purityApplies(report) ? "not measured" : "n/a";
}
/** One line for the dashboard: `Fixed 1 leak (total) \u00b7 prototypes untouched \u00b7 inputs identical`. */
export function purityLine(p: PuritySummary): string {
  const n = p.globalLeaksDetected.length;
  const leaks = n === 0 ? "No global leak" : `${p.globalLeaksEliminated ? "Fixed" : "STILL LEAKING"} ${n} leak${n === 1 ? "" : "s"} (${p.globalLeaksDetected.join(", ")})`;
  return `${leaks} \u00b7 prototypes ${p.prototypeSafe ? "untouched" : "POLLUTED"} \u00b7 inputs ${p.inputMutationParity ? "identical" : "DIFFER"}${p.legacyMutatesInput ? " (legacy mutates them)" : ""}`;
}

// ---------------------------------------------------------------------------
// Crew Guardrail Policies and the Policy Gate
// ---------------------------------------------------------------------------
export interface CrewPolicy {
  /** Require 100% mutant kill before PR export. */
  readonly requireFullMutantKill: boolean;
  /** Flag / fail if undeclared global leaks remain unfixed. */
  readonly blockOnGlobalLeaks: boolean;
  /** Keep the scheduled weekday audit strictly read-only. */
  readonly readOnlyNightlyAudit: boolean;
}
export const DEFAULT_POLICY: CrewPolicy = { requireFullMutantKill: false, blockOnGlobalLeaks: false, readOnlyNightlyAudit: false };
/** The `policy` field of the saved app config; anything missing or not exactly `true` is off. */
export function readPolicy(v: unknown): CrewPolicy {
  if (!isRecord(v)) return DEFAULT_POLICY;
  return { requireFullMutantKill: v["requireFullMutantKill"] === true, blockOnGlobalLeaks: v["blockOnGlobalLeaks"] === true, readOnlyNightlyAudit: v["readOnlyNightlyAudit"] === true };
}
/** The scheduled audit's prompt as shipped in app.json (a test keeps the two equal). Used when /api/crons does not report the prompt. */
export const NIGHTLY_AUDIT_PROMPT =
  "Run the nightly Lazarus legacy audit. Read the lazarus-crew app config (targetLegacyDir, lazarusStudioUrl). Scan every .js and .cjs file under targetLegacyDir (skip node_modules): list the files that still use var, x | 0 truncation, constructor + prototype pairs, arguments, loose == or require()/module.exports, and map the relative require('./...') graph. Flag files that require packages or Node built-ins, because they cannot run in the Lazarus sandbox. Do not modify any file and do not run legacy code on this machine. Post a short report: counts per pattern, the riskiest files first, and the next files to hand to lazarus-necromancer.";
const WRITE_ACTION = /\b(commit|push|delete|overwrite|rewrite the|write (to|the|a) (file|files)|apply (the )?patch|git (add|commit|push)|create a (pull request|pr)|open a (pull request|pr))\b/i;
/** A prompt is read-only when it says so ("Do not modify") and asks for no write action. */
export function isReadOnlyPrompt(text: string): boolean {
  return /do not modify/i.test(text) && !WRITE_ACTION.test(text);
}
export interface PolicyRun {
  readonly report: VerifyReport;
  /** The scheduled audit's prompt when the Studio's cron list reported it; the shipped prompt is used otherwise. */
  readonly nightlyPrompt?: string | undefined;
}
export interface PolicyVerdict {
  readonly pass: boolean;
  /** Why the gate is blocked (empty when it passes). */
  readonly reasons: readonly string[];
  /** Rules that did not apply to this specimen, for the dashboard tooltip. */
  readonly notes: readonly string[];
  /** `Policy Gate: PASS` or `Policy Gate: BLOCKED (reason; reason)`. */
  readonly label: string;
}
/**
 * Evaluates the active policies against what the live Studio run actually returned. Parity that was not proven always blocks.
 * Nothing is assumed: a check the run could not make is a reason to block when the policy needs it, and a note when the specimen
 * kind (async, multi-export) is outside what the Studio measures.
 */
export function evaluatePolicy(policy: CrewPolicy, run: PolicyRun): PolicyVerdict {
  const { report } = run;
  const reasons: string[] = [];
  const notes: string[] = [];
  if (!report.success) reasons.push("parity not proven");
  const m = report.mutation;
  if (policy.requireFullMutantKill && report.success) {
    if (m.ran) {
      if (!m.baselineVerified) reasons.push("mutant audit baseline not verified");
      else if (m.total === 0) reasons.push("no mutant could be generated, so 100% kill is unproven");
      else if (m.killed < m.total) reasons.push(`${m.total - m.killed} of ${m.total} mutants survived`);
    } else if (report.asyncCallback === true || /^Multi-export module/.test(m.reason)) {
      notes.push("mutant kill: not applicable (the Studio audits single synchronous functions)");
    } else {
      reasons.push(`mutant audit not run (${m.reason})`);
    }
  }
  if (policy.blockOnGlobalLeaks && report.success) {
    if (report.purity !== undefined) {
      if (!report.purity.globalLeaksEliminated) reasons.push(`undeclared global leak remains: ${report.purity.globalLeaksDetected.join(", ") || "unknown"}`);
    } else if (purityApplies(report)) {
      reasons.push("purity not measured (this Studio predates Lazarus V18)");
    } else {
      notes.push("global leaks: not applicable (async or multi-export specimen)");
    }
  }
  if (policy.readOnlyNightlyAudit) {
    const prompt = run.nightlyPrompt ?? NIGHTLY_AUDIT_PROMPT;
    if (!isReadOnlyPrompt(prompt)) reasons.push("the nightly audit prompt is not read-only");
  }
  const pass = reasons.length === 0;
  return { pass, reasons, notes, label: pass ? "Policy Gate: PASS" : `Policy Gate: BLOCKED (${reasons.join("; ")})` };
}

// ---------------------------------------------------------------------------
// Signed Verification Audit Ledger: append-only, hash-chained, exportable
// ---------------------------------------------------------------------------
export const LEDGER_FILE = "lazarus-audit-ledger.json";
export const LEDGER_FORMAT = "lazarus-crew-ledger/v1";
export const LEDGER_GENESIS = "0".repeat(64);
export const LEDGER_MAX_ENTRIES = 500;
export type SignatureStatus = "VERIFIED" | "TAMPER DETECTED" | "UNSIGNED" | "unavailable";
export interface LedgerFields {
  readonly timestamp: string;
  readonly specimenId: string;
  readonly parity: "PROVEN" | "NOT PROVEN";
  readonly purity: "PROVEN" | "NOT PROVEN" | "not measured" | "n/a";
  /** `killed/total`, or null when the mutation audit did not run. */
  readonly mutantKill: string | null;
  readonly perfRatio: number | null;
  /** Findings of a SARIF audit of the same code, or null when none was run. */
  readonly sarifFindings: number | null;
  readonly keyId: string | null;
  readonly signature: SignatureStatus;
  readonly policyGate: "PASS" | "BLOCKED";
  readonly policyDetail: string;
  /** `7/7 (100%)`, set only when the Studio measured V21 branch coverage. A row without it shows n/a. */
  readonly branches?: string;
  /** `6 strict (0 any)`, set only when the Studio reported the V21 type inference. A row without it shows n/a. */
  readonly types?: string;
}
export interface LedgerEntry extends LedgerFields {
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
}
export interface LedgerRun {
  readonly now: Date;
  readonly specimenId: string;
  readonly report: VerifyReport;
  readonly cert: Extra<CertificateVerdict>;
  readonly perf: Extra<PerfParity>;
  readonly sarifFindings: number | null;
  readonly gate: PolicyVerdict;
}
/** The ledger fields of one finished verification: only what the run produced. */
export function buildLedgerEntry(run: LedgerRun): LedgerFields {
  const { report, cert, perf } = run;
  const signature: SignatureStatus = cert.state === "ok" ? (cert.value.valid ? "VERIFIED" : "TAMPER DETECTED") : cert.state === "skipped" ? "UNSIGNED" : "unavailable";
  const keyId = cert.state === "ok" && cert.value.keyId !== "" ? cert.value.keyId : (report.certificate?.keyId ?? null);
  return {
    timestamp: run.now.toISOString(),
    specimenId: run.specimenId,
    parity: report.success ? "PROVEN" : "NOT PROVEN",
    purity: purityVerdict(report),
    mutantKill: report.mutation.ran ? `${report.mutation.killed}/${report.mutation.total}` : null,
    perfRatio: perf.state === "ok" && !perf.value.skipped ? perf.value.ratio : null,
    sarifFindings: run.sarifFindings,
    keyId: keyId === "" ? null : keyId,
    signature,
    policyGate: run.gate.pass ? "PASS" : "BLOCKED",
    policyDetail: run.gate.label,
    ...(report.branchCoverage !== undefined ? { branches: `${report.branchCoverage.hit}/${report.branchCoverage.total} (${report.branchCoverage.percentage}%)` } : {}),
    ...(report.typeInference !== undefined ? { types: `${report.typeInference.inferredAnnotations} strict (${report.typeInference.anyCount} any)` } : {}),
  };
}
/** SHA-256 hex through WebCrypto (browsers, the Kiro Crew host and Node 20+). */
export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) throw new StudioError("invalid-input", "This environment has no WebCrypto, so the ledger cannot be hash-chained.");
  const digest = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
// The V21 fields join the hash only when present, so an entry written before them keeps its hash and an old ledger still verifies.
const chainText = (e: LedgerFields & { readonly seq: number; readonly prevHash: string }): string =>
  JSON.stringify([
    e.seq, e.timestamp, e.specimenId, e.parity, e.purity, e.mutantKill, e.perfRatio, e.sarifFindings, e.keyId, e.signature, e.policyGate, e.policyDetail,
    ...(e.branches !== undefined || e.types !== undefined ? [e.branches ?? null, e.types ?? null] : []),
    e.prevHash,
  ]);
/** Appends one entry, chained to the last: `hash` = SHA-256 of its fields and `prevHash`. Never mutates `entries`. */
export async function appendLedger(entries: readonly LedgerEntry[], fields: LedgerFields): Promise<LedgerEntry[]> {
  const last = entries[entries.length - 1];
  const base = { ...fields, seq: (last?.seq ?? 0) + 1, prevHash: last?.hash ?? LEDGER_GENESIS };
  const next: LedgerEntry = { ...base, hash: await sha256Hex(chainText(base)) };
  return [...entries, next].slice(-LEDGER_MAX_ENTRIES);
}
/** Recomputes the chain: an edited, reordered or removed entry (other than the oldest ones trimmed away) breaks it. */
export async function verifyLedger(entries: readonly LedgerEntry[]): Promise<{ readonly intact: boolean; readonly brokenAt?: number }> {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e === undefined) continue;
    const expectedPrev = i === 0 ? e.prevHash : (entries[i - 1]?.hash ?? "");
    if (e.prevHash !== expectedPrev || (i > 0 && e.seq !== (entries[i - 1]?.seq ?? 0) + 1) || e.hash !== (await sha256Hex(chainText(e)))) return { intact: false, brokenAt: e.seq };
  }
  return { intact: true };
}
/** The downloadable ledger: format, export time, chain head and every entry. */
export function ledgerJson(entries: readonly LedgerEntry[], now: Date = new Date()): string {
  return `${JSON.stringify({ format: LEDGER_FORMAT, exportedAt: now.toISOString(), count: entries.length, chainHead: entries[entries.length - 1]?.hash ?? LEDGER_GENESIS, entries }, null, 2)}\n`;
}
const SIGNATURE_STATUSES: readonly string[] = ["VERIFIED", "TAMPER DETECTED", "UNSIGNED", "unavailable"];
/** Entries saved earlier (localStorage): only well-formed ones are kept. */
export function readLedger(raw: unknown): LedgerEntry[] {
  const list = isRecord(raw) && Array.isArray(raw["entries"]) ? raw["entries"] : Array.isArray(raw) ? raw : [];
  const out: LedgerEntry[] = [];
  for (const e of list) {
    if (!isRecord(e)) continue;
    const ok =
      finite(e["seq"]) && typeof e["timestamp"] === "string" && typeof e["specimenId"] === "string" && (e["parity"] === "PROVEN" || e["parity"] === "NOT PROVEN") && typeof e["purity"] === "string" &&
      (e["mutantKill"] === null || typeof e["mutantKill"] === "string") && (e["perfRatio"] === null || finite(e["perfRatio"])) && (e["sarifFindings"] === null || finite(e["sarifFindings"])) &&
      (e["keyId"] === null || typeof e["keyId"] === "string") && typeof e["signature"] === "string" && SIGNATURE_STATUSES.includes(e["signature"]) && (e["policyGate"] === "PASS" || e["policyGate"] === "BLOCKED") &&
      typeof e["policyDetail"] === "string" && (e["branches"] === undefined || typeof e["branches"] === "string") && (e["types"] === undefined || typeof e["types"] === "string") && typeof e["prevHash"] === "string" && typeof e["hash"] === "string";
    if (ok) out.push(e as unknown as LedgerEntry);
  }
  return out.slice(-LEDGER_MAX_ENTRIES);
}
