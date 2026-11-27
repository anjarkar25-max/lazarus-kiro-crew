// Client for a Lazarus Studio (https://github.com/anjarkar25-max/lazarus). No React, no SDK: the dashboard page and the
// tests both import it. Every request has its own timeout and honours the caller's AbortSignal. Failures are typed and
// carry their cause; nothing is ever filled in when the Studio did not answer.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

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
export const TIMEOUTS = { health: 5_000, scan: 10_000, resurrect: 60_000, audit: 45_000, naive: 45_000, certificate: 10_000 } as const;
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
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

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
  const fetchImpl = opts.fetch ?? defaultFetch;
  return withDeadline(ms, what, opts.signal, async (signal) => {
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
  /** The specimen was an error-first callback converted to async/await (the Studio reports `asyncCallback`). */
  readonly asyncCallback?: boolean;
}

const KINDS: readonly string[] = ["integer", "number", "string", "boolean", "json"];
const isFlatSchema = (v: unknown): v is FlatSchema => isRecord(v) && Object.values(v).every((k) => typeof k === "string" && KINDS.includes(k));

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
  const fetchImpl = opts.fetch ?? defaultFetch;
  const result = await withDeadline(TIMEOUTS.resurrect, "Resurrection", opts.signal, async (signal) => {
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
}// ---------------------------------------------------------------------------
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
