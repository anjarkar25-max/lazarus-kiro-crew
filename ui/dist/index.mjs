import { jsxs, jsx, Fragment as Fragment$1 } from "react/jsx-runtime";
import { useAppApi, useAppInfo, useNotify, useChatLauncher, useAppEvents } from "@kirocrew/app-sdk";
import { PageHeader, StatCard, Card, CardTitle, Btn, Input, Badge, EmptyState } from "@kirocrew/app-sdk/ui";
import { Zap, Send, ShieldCheck, Activity, ChevronDown, ChevronRight, CalendarClock, Download } from "lucide-react";
import { useMemo, Fragment, useState, createElement, useSyncExternalStore, useRef, useEffect, useCallback } from "react";
const RETRY_DELAYS_MS = [3e3, 6e3, 1e4];
const ATTEMPT_TIMEOUT_MS = 45e3;
const SLOW_ATTEMPT_MS = 5e3;
const RETRYABLE_STATUSES = [502, 503, 504];
const WAKE_MESSAGE = "Waking up Kiro Crew Mission Control...";
class FetchTimeoutError extends Error {
  constructor(timeoutMs, attempts) {
    super(`no answer within ${Math.round(timeoutMs / 1e3)} s${attempts > 1 ? ` on each of ${attempts} attempts` : ""}`);
    this.timeoutMs = timeoutMs;
    this.attempts = attempts;
    this.name = "TimeoutError";
  }
  timeoutMs;
  attempts;
}
const wakingRequests = /* @__PURE__ */ new Set();
const listeners = /* @__PURE__ */ new Set();
const isWaking = () => wakingRequests.size > 0;
function subscribeWaking(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function setWaking(request, on) {
  const before = isWaking();
  if (on) wakingRequests.add(request);
  else wakingRequests.delete(request);
  if (before !== isWaking()) for (const listener of [...listeners]) listener();
}
const abortError = () => new DOMException("The operation was aborted.", "AbortError");
function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function resilientBudgetMs(options = {}) {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  return (delays.length + 1) * (options.timeoutMs ?? ATTEMPT_TIMEOUT_MS) + delays.reduce((sum, d) => sum + d, 0);
}
async function resilientFetch(input, init = {}, options = {}) {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const timeoutMs = options.timeoutMs ?? ATTEMPT_TIMEOUT_MS;
  const slowAfterMs = options.slowAfterMs ?? SLOW_ATTEMPT_MS;
  const doFetch = options.fetch ?? ((url, opts) => fetch(url, opts));
  const sleep = options.sleep ?? defaultSleep;
  const caller = init.signal ?? void 0;
  const me = {};
  try {
    for (let attempt = 0; ; attempt++) {
      if (caller?.aborted) throw abortError();
      const controller = new AbortController();
      let timedOut = false;
      const onCallerAbort = () => controller.abort();
      caller?.addEventListener("abort", onCallerAbort, { once: true });
      const cutoff = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const slow = setTimeout(() => setWaking(me, true), slowAfterMs);
      let response;
      let failure;
      try {
        response = await doFetch(input, { ...init, signal: controller.signal });
      } catch (err) {
        if (caller?.aborted) throw err;
        failure = timedOut ? new FetchTimeoutError(timeoutMs, attempt + 1) : err;
      } finally {
        clearTimeout(cutoff);
        clearTimeout(slow);
      }
      const retryable = response === void 0 || RETRYABLE_STATUSES.includes(response.status);
      if (!retryable || attempt >= delays.length) {
        if (response !== void 0) return response;
        caller?.removeEventListener("abort", onCallerAbort);
        throw failure;
      }
      caller?.removeEventListener("abort", onCallerAbort);
      void response?.body?.cancel().catch(() => void 0);
      setWaking(me, true);
      await sleep(delays[attempt] ?? 0, caller);
    }
  } finally {
    setWaking(me, false);
  }
}
class StudioError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.name = "StudioError";
  }
  kind;
  status;
}
const DEFAULT_STUDIO_URL = "https://lazarus-yf0a.onrender.com";
const TIMEOUTS = { health: 5e3, scan: 1e4, resurrect: 6e4, audit: 45e3, naive: 45e3, certificate: 1e4, perf: 2e4, sarif: 25e3 };
const MAX_SPECIMEN_CHARS = 64e3;
const MAX_LINK_CHARS = 4096;
function normalizeStudioUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") throw new StudioError("invalid-url", "Set a Lazarus Studio URL first.");
  let url;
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
const defaultFetch = (input, init) => fetch(input, init);
function transportOf(opts) {
  const base = opts.fetch ?? defaultFetch;
  const wanted = opts.resilient ?? opts.fetch === void 0;
  if (wanted === false) return { fetch: base, extraMs: 0 };
  const options = typeof wanted === "object" ? wanted : {};
  return { fetch: (input, init) => resilientFetch(input, init, { ...options, fetch: base }), extraMs: resilientBudgetMs(options) };
}
async function withDeadline(ms, what, parent, work) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const onParentAbort = () => controller.abort();
  if (parent !== void 0) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  try {
    return await work(controller.signal);
  } catch (err) {
    if (err instanceof StudioError) throw err;
    if (err instanceof FetchTimeoutError) throw new StudioError("timeout", `${what}: ${err.message}.`);
    if (timedOut) throw new StudioError("timeout", `${what}: no answer within ${Math.round(ms / 1e3)} s.`);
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
async function readJson(response, what) {
  const text = await response.text();
  let data;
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
    const message = isRecord$3(data) && typeof data["error"] === "string" ? data["error"] : "no error message";
    throw new StudioError("http", `${what}: HTTP ${response.status}: ${message}`, response.status);
  }
  return data;
}
const isRecord$3 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
async function postJson(base, path, body, ms, what, opts) {
  const { fetch: fetchImpl, extraMs } = transportOf(opts);
  return withDeadline(ms + extraMs, what, opts.signal, async (signal) => {
    const response = await fetchImpl(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    return readJson(response, what);
  });
}
async function checkStudio(rawUrl, opts = {}) {
  let base;
  try {
    base = normalizeStudioUrl(rawUrl);
  } catch (err) {
    return { state: "offline", error: err instanceof Error ? err.message : String(err) };
  }
  const fetchImpl = opts.fetch ?? defaultFetch;
  const ms = opts.timeoutMs ?? TIMEOUTS.health;
  const started = Date.now();
  try {
    const data = await withDeadline(ms, "Health check", opts.signal, async (signal) => readJson(await fetchImpl(`${base}/health`, { signal }), "Health check"));
    const service = isRecord$3(data) && typeof data["service"] === "string" ? data["service"] : "lazarus";
    if (!isRecord$3(data) || data["status"] !== "ok") return { state: "offline", error: "Health check: unexpected answer from /health" };
    return { state: "online", service, ms: Date.now() - started };
  } catch (err) {
    if (!(err instanceof StudioError) || err.kind !== "network") return { state: "offline", error: err instanceof Error ? err.message : String(err) };
  }
  try {
    await withDeadline(ms, "Health check", opts.signal, (signal) => fetchImpl(`${base}/health`, { signal, mode: "no-cors" }));
    return { state: "reachable-no-cors", ms: Date.now() - started };
  } catch (err) {
    return { state: "offline", error: err instanceof Error ? err.message : String(err) };
  }
}
async function warmUpStudio(rawUrl, opts = {}) {
  let base;
  try {
    base = normalizeStudioUrl(rawUrl);
  } catch {
    return false;
  }
  const { fetch: fetchImpl } = transportOf({ ...opts, resilient: opts.resilient ?? true });
  try {
    const response = await fetchImpl(`${base}/health`, opts.signal === void 0 ? {} : { signal: opts.signal });
    void response.body?.cancel().catch(() => void 0);
    return response.ok;
  } catch {
    return false;
  }
}
const count = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0;
function readBranchCoverage(v) {
  if (!isRecord$3(v)) return void 0;
  const hit = v["hitBranches"] ?? v["hit"];
  const total = v["totalBranches"] ?? v["total"];
  if (!count(hit) || !count(total) || hit > total) return void 0;
  return { hit, total, percentage: total === 0 ? 100 : Math.round(hit / total * 1e3) / 10 };
}
function readTypeInference(v) {
  if (!isRecord$3(v)) return void 0;
  const { inferredAnnotations, anyCount } = v;
  if (!count(inferredAnnotations) || !count(anyCount)) return void 0;
  return { inferredAnnotations, anyCount, jsdocTagsUsed: count(v["jsdocTagsUsed"]) ? v["jsdocTagsUsed"] : 0, typeofGuardsUsed: count(v["typeofGuardsUsed"]) ? v["typeofGuardsUsed"] : 0 };
}
function branchesProvenText(c) {
  return c === void 0 ? "Branches Proven: n/a" : `Branches Proven: ${c.hit}/${c.total} (${c.percentage}%)`;
}
function typesInferredText(t) {
  return t === void 0 ? "Types Inferred: n/a" : `Types Inferred: ${t.inferredAnnotations} strict (${t.anyCount} any)`;
}
function readRules(v) {
  if (!Array.isArray(v)) return void 0;
  const applied = [];
  const rolledBack = [];
  for (const e of v) {
    if (!isRecord$3(e) || typeof e["rule"] !== "string") continue;
    if (e["status"] === "applied" && !applied.includes(e["rule"])) applied.push(e["rule"]);
    else if (e["status"] === "rolled-back" && !rolledBack.includes(e["rule"])) rolledBack.push(e["rule"]);
  }
  return { applied, rolledBack };
}
const KINDS = ["integer", "number", "string", "boolean", "json"];
const isFlatSchema = (v) => isRecord$3(v) && Object.values(v).every((k) => typeof k === "string" && KINDS.includes(k));
async function readResurrectStream(response, signal) {
  if (!response.ok) {
    await readJson(response, "Resurrection");
    throw new StudioError("http", `Resurrection: HTTP ${response.status}`, response.status);
  }
  if (response.body === null) throw new StudioError("protocol", "Resurrection: the Studio sent no event stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const frame = (raw) => {
    const data = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
    if (data === "") return void 0;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      throw new StudioError("protocol", `Resurrection: malformed event (${data.slice(0, 80)})`);
    }
    if (!isRecord$3(parsed)) throw new StudioError("protocol", "Resurrection: malformed event");
    if (parsed["kind"] === "error") throw new StudioError("http", `Resurrection failed on the Studio: ${typeof parsed["message"] === "string" ? parsed["message"] : "unknown error"}`);
    if (parsed["kind"] === "result") {
      if (!isRecord$3(parsed["result"])) throw new StudioError("protocol", "Resurrection: the result frame has no result");
      return parsed["result"];
    }
    return void 0;
  };
  try {
    for (; ; ) {
      if (signal?.aborted) throw new StudioError("aborted", "Resurrection was cancelled.");
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = done ? "" : parts.pop() ?? "";
      for (const part of parts) {
        const result = frame(part);
        if (result !== void 0) return result;
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => void 0);
  }
  throw new StudioError("protocol", "Resurrection: the stream ended without a result.");
}
function summarizeTypecheck(v) {
  if (!isRecord$3(v) || typeof v["errorCount"] !== "number") return void 0;
  return { passed: v["passed"] === true || v["errorCount"] === 0, errorCount: v["errorCount"], filesChecked: typeof v["filesChecked"] === "number" ? v["filesChecked"] : 0 };
}
async function verifySpecimen(rawUrl, specimen, opts = {}) {
  const base = normalizeStudioUrl(rawUrl);
  const code = specimen.code;
  if (code.trim() === "") throw new StudioError("invalid-input", "Paste a legacy snippet or pick a built-in specimen first.");
  if (code.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The snippet is ${code.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  opts.onStep?.("scan");
  const scan = await postJson(base, "/api/scan", { legacyCode: code }, TIMEOUTS.scan, "Scan", opts);
  if (!isRecord$3(scan)) throw new StudioError("protocol", "Scan: unexpected answer");
  if (scan["parsed"] !== true) throw new StudioError("invalid-input", `The snippet does not parse: ${typeof scan["parseError"] === "string" ? scan["parseError"] : "syntax error"}`);
  const rawSchema = specimen.schema ?? scan["schema"];
  const schema = isFlatSchema(rawSchema) ? rawSchema : isRecord$3(rawSchema) && Object.values(rawSchema).every(isFlatSchema) ? rawSchema : void 0;
  if (schema === void 0 || Object.keys(schema).length === 0) throw new StudioError("invalid-input", "Scan: Lazarus found no function or input to fuzz in this snippet.");
  const name = specimen.name.trim() !== "" ? specimen.name.trim() : typeof scan["functionName"] === "string" ? scan["functionName"] : "specimen";
  opts.onStep?.("resurrect");
  const { fetch: fetchImpl, extraMs } = transportOf(opts);
  const result = await withDeadline(TIMEOUTS.resurrect + extraMs, "Resurrection", opts.signal, async (signal) => {
    const response = await fetchImpl(`${base}/api/resurrect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, legacyCode: code, schema, provenance: { kind: "paste", label: "Kiro Crew: lazarus-crew" } }),
      signal
    });
    return readResurrectStream(response, signal);
  });
  const fuzz = isRecord$3(result["fuzzReport"]) ? result["fuzzReport"] : {};
  const counterexample = isRecord$3(fuzz["counterexample"]) && typeof fuzz["counterexample"]["reason"] === "string" ? fuzz["counterexample"]["reason"] : void 0;
  const success = result["success"] === true;
  const modernCode = typeof result["modernCode"] === "string" ? result["modernCode"] : "";
  const typecheck = summarizeTypecheck(result["typecheck"]);
  const signature = isRecord$3(result["certificate"]) ? readSignature(result["certificate"]["signature"]) : void 0;
  const asyncCallback = isRecord$3(result["asyncCallback"]);
  const rules = readRules(result["ruleBlame"]);
  const purity = readPurity(result["purityProof"]);
  const branchCoverage = success ? readBranchCoverage(result["branchCoverage"]) : void 0;
  const typeInference = success ? readTypeInference(result["typeInference"]) : void 0;
  let mutation;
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
      if (!isRecord$3(audit) || typeof audit["killed"] !== "number" || typeof audit["totalMutants"] !== "number") throw new StudioError("protocol", "Mutation audit: unexpected answer");
      mutation = {
        ran: true,
        killed: audit["killed"],
        total: audit["totalMutants"],
        survived: typeof audit["survived"] === "number" ? audit["survived"] : audit["totalMutants"] - audit["killed"],
        killRatePercent: typeof audit["killRatePercent"] === "number" ? audit["killRatePercent"] : 0,
        baselineVerified: audit["baselineVerified"] === true
      };
    } catch (err) {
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
    ...counterexample !== void 0 ? { counterexample } : {},
    ...typecheck !== void 0 ? { typecheck } : {},
    mutation,
    modernCode,
    ...signature !== void 0 ? { certificate: signature } : {},
    ...asyncCallback ? { asyncCallback: true } : {},
    ...rules !== void 0 ? { rules } : {},
    ...purity !== void 0 ? { purity } : {},
    ...branchCoverage !== void 0 ? { branchCoverage } : {},
    ...typeInference !== void 0 ? { typeInference } : {}
  };
}
const str = (v, fallback = "") => typeof v === "string" ? v : fallback;
function readRewrites(v) {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r) => isRecord$3(r) && typeof r["rule"] === "string" ? [{ rule: r["rule"], why: str(r["why"]), before: str(r["before"]), after: str(r["after"]) }] : []);
}
async function compareNaive(rawUrl, specimen, opts = {}) {
  const base = normalizeStudioUrl(rawUrl);
  if (specimen.code.trim() === "") throw new StudioError("invalid-input", "Paste a legacy snippet or pick a built-in specimen first.");
  if (specimen.code.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The snippet is ${specimen.code.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  const body = { legacyCode: specimen.code, seed: 1337, ...specimen.schema !== void 0 ? { schema: specimen.schema } : {} };
  const data = await postJson(base, "/api/compare-naive", body, TIMEOUTS.naive, "Naive AI comparison", opts);
  if (!isRecord$3(data) || typeof data["passed"] !== "boolean") throw new StudioError("protocol", "Naive AI comparison: unexpected answer");
  const common = { naiveCode: str(data["naiveCode"]), rewrites: readRewrites(data["rewrites"]), totalRuns: typeof data["totalRuns"] === "number" ? data["totalRuns"] : 0 };
  const cx = data["counterexample"];
  if (!data["passed"] && isRecord$3(cx)) {
    return { trap: true, ...common, counterexample: { input: str(cx["input"], "unknown input"), legacyOutput: str(cx["legacyOutput"], "unknown"), naiveOutput: str(cx["naiveOutput"], "unknown"), reason: str(cx["reason"]) } };
  }
  if (!data["passed"]) throw new StudioError("protocol", "Naive AI comparison: the Studio reported a divergence without a counterexample");
  return { trap: false, ...common, note: str(data["note"], "The naive rewrite matched the legacy code over the fuzzed domain.") };
}
function readSignature(v) {
  if (!isRecord$3(v) || !isRecord$3(v["payload"])) return void 0;
  const { signatureB64, publicKeyPem, keyId } = v;
  if (typeof signatureB64 !== "string" || signatureB64 === "" || typeof publicKeyPem !== "string" || publicKeyPem === "" || typeof keyId !== "string") return void 0;
  return { payload: v["payload"], signatureB64, publicKeyPem, keyId };
}
async function verifyCertificate(rawUrl, input, opts = {}) {
  const base = normalizeStudioUrl(rawUrl);
  const { signature } = input;
  if (input.resurrectedCode.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The code is ${input.resurrectedCode.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  const body = {
    payload: signature.payload,
    signatureB64: signature.signatureB64,
    publicKeyPem: signature.publicKeyPem,
    resurrectedCode: input.resurrectedCode,
    ...input.legacyCode !== void 0 ? { legacyCode: input.legacyCode } : {}
  };
  const data = await postJson(base, "/api/verify-certificate", body, TIMEOUTS.certificate, "Certificate verification", opts);
  if (!isRecord$3(data) || typeof data["valid"] !== "boolean") throw new StudioError("protocol", "Certificate verification: unexpected answer");
  return {
    valid: data["valid"],
    reason: str(data["reason"]),
    expectedDigest: str(data["expectedDigest"]),
    actualDigest: str(data["actualDigest"]),
    keyId: str(data["keyId"]),
    ...typeof data["trustedKey"] === "boolean" ? { trustedKey: data["trustedKey"] } : {}
  };
}
function flipOneChar(code) {
  const i = code.search(/[A-Za-z0-9]/);
  if (i < 0) return code === "" ? " " : `${code.slice(0, 1) === "x" ? "y" : "x"}${code.slice(1)}`;
  const ch = code.charAt(i);
  const next = ch === "z" ? "a" : ch === "Z" ? "A" : ch === "9" ? "0" : String.fromCharCode(ch.charCodeAt(0) + 1);
  return code.slice(0, i) + next + code.slice(i + 1);
}
async function testTamper(rawUrl, signature, resurrectedCode, opts = {}) {
  const intact = await verifyCertificate(rawUrl, { signature, resurrectedCode }, opts);
  const tampered = await verifyCertificate(rawUrl, { signature, resurrectedCode: flipOneChar(resurrectedCode) }, opts);
  return { intact, tampered, detected: intact.valid && !tampered.valid };
}
const PERF_VERDICTS = ["faster", "parity", "slower"];
const finite = (v) => typeof v === "number" && Number.isFinite(v);
async function perfParity(rawUrl, input, opts = {}) {
  const base = normalizeStudioUrl(rawUrl);
  if (input.legacyCode.trim() === "" || input.modernCode.trim() === "") throw new StudioError("invalid-input", "Performance Parity needs the legacy code and the resurrected code.");
  if (input.legacyCode.length > MAX_SPECIMEN_CHARS || input.modernCode.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The code is longer than the ${MAX_SPECIMEN_CHARS} characters the Studio accepts.`);
  const body = { legacyCode: input.legacyCode, modernCode: input.modernCode, ...input.schema !== void 0 ? { schema: input.schema } : {} };
  const data = await postJson(base, "/api/perf-parity", body, TIMEOUTS.perf, "Performance Parity", opts);
  if (!isRecord$3(data)) throw new StudioError("protocol", "Performance Parity: unexpected answer");
  if (data["skipped"] === true) return { skipped: true, reason: str(data["reason"], "The Studio skipped the benchmark.") };
  if (!finite(data["ratio"]) || !finite(data["legacyMedianUs"]) || !finite(data["resurrectedMedianUs"]) || typeof data["verdict"] !== "string" || !PERF_VERDICTS.includes(data["verdict"])) {
    throw new StudioError("protocol", "Performance Parity: the answer has no ratio, medians or verdict");
  }
  return {
    skipped: false,
    ratio: data["ratio"],
    legacyMedianUs: data["legacyMedianUs"],
    resurrectedMedianUs: data["resurrectedMedianUs"],
    verdict: data["verdict"],
    iterations: finite(data["iterations"]) ? data["iterations"] : 0,
    inputs: finite(data["inputs"]) ? data["inputs"] : 0
  };
}
function perfLabel(p) {
  const us = (n) => `${n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2)}µs`;
  return `${p.ratio.toFixed(2)}x · ${us(p.resurrectedMedianUs)} vs ${us(p.legacyMedianUs)}`;
}
const SARIF_EXAMPLES = ["legacy-circular-ledger", "legacy-invoice-engine", "legacy-text-pipeline"];
const SARIF_FILE = "lazarus-crew-audit.sarif";
const SEVERITIES = ["high", "medium", "info"];
const LEVEL_SEVERITY = { error: "high", warning: "medium", note: "info" };
const sev = (v, level) => typeof v === "string" && SEVERITIES.includes(v) ? v : LEVEL_SEVERITY[String(level)] ?? "info";
function readFinding(v) {
  if (!isRecord$3(v) || typeof v["ruleId"] !== "string" || !isRecord$3(v["snippet"])) return [];
  const lines = Array.isArray(v["snippet"]["lines"]) ? v["snippet"]["lines"].filter((l) => typeof l === "string") : [];
  return [{ ruleId: v["ruleId"], ruleName: str(v["ruleName"]), severity: sev(v["severity"], v["level"]), uri: str(v["uri"], "specimen.js"), line: finite(v["line"]) ? v["line"] : 1, message: str(v["message"]), fix: str(v["fix"]), snippet: { startLine: finite(v["snippet"]["startLine"]) ? v["snippet"]["startLine"] : 1, lines } }];
}
async function auditSarif(rawUrl, source, opts = {}) {
  const base = normalizeStudioUrl(rawUrl);
  const hasCode = "code" in source;
  const hasExample = "example" in source;
  if (hasCode === hasExample) throw new StudioError("invalid-input", "Audit either the specimen code or one example repository.");
  if ("code" in source) {
    if (source.code.trim() === "") throw new StudioError("invalid-input", "Paste a legacy snippet or pick a built-in specimen first.");
    if (source.code.length > MAX_SPECIMEN_CHARS) throw new StudioError("invalid-input", `The snippet is ${source.code.length} characters; the Studio accepts at most ${MAX_SPECIMEN_CHARS}.`);
  }
  let data;
  try {
    data = await postJson(base, "/api/audit-sarif", "code" in source ? { code: source.code } : { example: source.example }, TIMEOUTS.sarif, "SARIF audit", opts);
  } catch (err) {
    if (err instanceof StudioError && err.kind === "http" && err.status === 404 && !/example/i.test(err.message)) throw new StudioError("http", "SARIF audit: this Studio has no POST /api/audit-sarif (it needs Lazarus V16).", 404);
    throw err;
  }
  if (!isRecord$3(data) || !isRecord$3(data["sarif"]) || !isRecord$3(data["summary"]) || !Array.isArray(data["findings"]) || !isRecord$3(data["source"])) throw new StudioError("protocol", "SARIF audit: unexpected answer");
  const summary = data["summary"];
  const totals = isRecord$3(summary["totals"]) ? summary["totals"] : {};
  const count2 = (k) => finite(totals[k]) ? totals[k] : 0;
  const findings = data["findings"].flatMap(readFinding);
  const byRule = Array.isArray(summary["byRule"]) ? summary["byRule"].flatMap((r) => isRecord$3(r) && typeof r["id"] === "string" ? [{ id: r["id"], title: str(r["title"], str(r["name"])), severity: sev(void 0, r["level"]), count: finite(r["count"]) ? r["count"] : 0 }] : []) : [];
  return {
    source: { kind: data["source"]["kind"] === "example" ? "example" : "code", name: str(data["source"]["name"], "specimen.js") },
    findings,
    byRule,
    totals: { high: count2("high"), medium: count2("medium"), info: count2("info") },
    total: finite(summary["total"]) ? summary["total"] : findings.length,
    files: finite(summary["files"]) ? summary["files"] : 0,
    readiness: finite(summary["readiness"]) ? summary["readiness"] : 0,
    grade: str(summary["grade"]),
    sarif: data["sarif"]
  };
}
const SEVERITY_LABEL = [
  ["high", "High · error"],
  ["medium", "Medium · warning"],
  ["info", "Info · note"]
];
function groupFindings(findings) {
  const groups = [];
  for (const [severity, label] of SEVERITY_LABEL) {
    const inSeverity = findings.filter((f) => f.severity === severity);
    if (inSeverity.length === 0) continue;
    const ids = [...new Set(inSeverity.map((f) => f.ruleId))].sort();
    groups.push({
      severity,
      label,
      count: inSeverity.length,
      rules: ids.map((ruleId) => {
        const items = inSeverity.filter((f) => f.ruleId === ruleId).sort((a, b) => a.uri === b.uri ? a.line - b.line : a.uri < b.uri ? -1 : 1);
        return { ruleId, ruleName: items[0]?.ruleName ?? ruleId, findings: items };
      })
    });
  }
  return groups;
}
function sarifFileText(sarif) {
  return `${JSON.stringify(sarif, null, 2)}
`;
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function handoffOf(input) {
  const { started, busy, reached, error, report } = input;
  const failedNow = !busy && report === null;
  const why = error !== "" ? error : "Cancelled before a result";
  const pendingStage = (id, label) => ({ id, label, status: "pending", facts: [] });
  if (!started) return [pendingStage("archaeologist", "Archaeologist"), pendingStage("necromancer", "Necromancer"), pendingStage("exorcist", "Exorcist")];
  const scanned = reached !== null && reached !== "scan";
  const archaeologist = {
    id: "archaeologist",
    label: "Archaeologist",
    status: scanned ? "done" : failedNow ? "failed" : "running",
    facts: scanned ? ["AST scanned: the snippet parses", ...report !== void 0 && report !== null ? [`fuzz schema ${JSON.stringify(report.schema)}`] : []] : failedNow ? [why] : ["Scanning (POST /api/scan)"]
  };
  let necromancer;
  if (!scanned) necromancer = pendingStage("necromancer", "Necromancer");
  else if (report === null) {
    const resurrecting = reached === "resurrect";
    necromancer = { id: "necromancer", label: "Necromancer", status: failedNow && resurrecting ? "failed" : "running", facts: failedNow && resurrecting ? [why] : ["Resurrecting and fuzzing (POST /api/resurrect)"] };
  } else {
    const facts = [plural(report.attempts, "attempt"), report.typecheck === void 0 ? "tsc --strict: not reported" : `tsc --strict: ${plural(report.typecheck.errorCount, "error")}`];
    if (report.rules !== void 0) facts.push(`rules applied: ${report.rules.applied.join(", ") || "none"}`, `rules rolled back: ${report.rules.rolledBack.join(", ") || "none"}`);
    else facts.push("rules applied / rolled back: not reported by this Studio");
    necromancer = { id: "necromancer", label: "Necromancer", status: report.success ? "done" : "failed", facts };
  }
  let exorcist;
  if (report === null) exorcist = pendingStage("exorcist", "Exorcist");
  else if (!report.success) {
    exorcist = { id: "exorcist", label: "Exorcist", status: "failed", facts: ["Object.is parity: NOT PROVEN", ...report.counterexample !== void 0 ? [`counterexample: ${report.counterexample}`] : [], ...input.policy !== void 0 ? [input.policy.label] : []] };
  } else {
    const m = report.mutation;
    const { naive, perf, cert, tamper } = input;
    const facts = [`Object.is parity: PROVEN (${plural(report.fuzzRuns, "fuzz run")})`];
    facts.push(m.ran ? `Mutants killed: ${m.killed}/${m.total} (${m.killRatePercent}%)` : `Mutants: not run (${m.reason})`);
    facts.push(naive.state === "ok" ? naive.value.trap ? "Naive AI trap: caught" : "Naive AI trap: none over the fuzzed domain" : `Naive AI trap: ${naive.state === "skipped" ? `not run (${naive.reason})` : naive.state === "error" ? `unavailable (${naive.error})` : "checking"}`);
    facts.push(perf.state === "ok" ? perf.value.skipped ? `Perf Parity: skipped (${perf.value.reason})` : `Perf Parity: ${perfLabel(perf.value)} (${perf.value.verdict})` : `Perf Parity: ${perf.state === "skipped" ? `not run (${perf.reason})` : perf.state === "error" ? `unavailable (${perf.error})` : "measuring"}`);
    facts.push(cert.state === "ok" ? cert.value.valid ? "Ed25519: VERIFIED" : "Ed25519: TAMPER DETECTED" : cert.state === "skipped" ? "Ed25519: UNSIGNED" : cert.state === "error" ? `Ed25519: unavailable (${cert.error})` : "Ed25519: verifying");
    if (tamper.state === "ok") facts.push(tamper.value.detected ? "1-byte tamper: detected" : "1-byte tamper: NOT detected");
    facts.push(report.purity !== void 0 ? `Purity: ${report.purity.proven ? "PROVEN" : "NOT PROVEN"} (${purityLine(report.purity)})` : `Purity: ${purityVerdict(report)}`);
    if (input.policy !== void 0) facts.push(input.policy.label);
    const inFlight = busy || [naive, perf, cert].some((e) => e.state === "running" || e.state === "idle");
    const bad = cert.state === "ok" && !cert.value.valid || m.ran && !m.baselineVerified || tamper.state === "ok" && !tamper.value.detected || report.purity !== void 0 && !report.purity.proven || input.policy !== void 0 && !input.policy.pass;
    const warn = m.ran && m.survived > 0 || cert.state === "skipped" || cert.state === "error" || naive.state === "error" || perf.state === "error" || perf.state === "ok" && !perf.value.skipped && perf.value.verdict === "slower";
    exorcist = { id: "exorcist", label: "Exorcist", status: inFlight ? "running" : bad ? "failed" : warn ? "warn" : "done", facts };
  }
  return [archaeologist, necromancer, exorcist];
}
function studioLabLink(rawUrl, specimen) {
  let base;
  try {
    base = normalizeStudioUrl(rawUrl);
  } catch {
    return void 0;
  }
  if (specimen.code.trim() === "") return void 0;
  const name = /^[A-Za-z0-9_$.-]{0,80}$/.test(specimen.name) ? specimen.name : "";
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, name, code: specimen.code }));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const hash = "#specimen=" + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return hash.length > MAX_LINK_CHARS ? void 0 : `${base}/${hash}`;
}
function readPurity(v) {
  if (!isRecord$3(v)) return void 0;
  const leaks = v["globalLeaksDetected"];
  if (!Array.isArray(leaks) || !leaks.every((x) => typeof x === "string")) return void 0;
  const flag2 = (k) => typeof v[k] === "boolean" ? v[k] : void 0;
  const eliminated = flag2("globalLeaksEliminated");
  const prototypeSafe = flag2("prototypeSafe");
  const mutationParity = flag2("inputMutationParity");
  if (eliminated === void 0 || prototypeSafe === void 0 || mutationParity === void 0) return void 0;
  return {
    globalLeaksDetected: leaks,
    globalLeaksEliminated: eliminated,
    prototypeSafe,
    inputMutationParity: mutationParity,
    legacyMutatesInput: v["legacyMutatesInput"] === true,
    samples: finite(v["samples"]) ? v["samples"] : 0,
    proven: v["proven"] === true && eliminated && prototypeSafe && mutationParity
  };
}
function purityApplies(report) {
  return report.asyncCallback !== true && !(!report.mutation.ran && /^Multi-export module/.test(report.mutation.reason));
}
function purityVerdict(report) {
  if (report.purity !== void 0) return report.purity.proven ? "PROVEN" : "NOT PROVEN";
  return purityApplies(report) ? "not measured" : "n/a";
}
function purityLine(p) {
  const n = p.globalLeaksDetected.length;
  const leaks = n === 0 ? "No global leak" : `${p.globalLeaksEliminated ? "Fixed" : "STILL LEAKING"} ${n} leak${n === 1 ? "" : "s"} (${p.globalLeaksDetected.join(", ")})`;
  return `${leaks} · prototypes ${p.prototypeSafe ? "untouched" : "POLLUTED"} · inputs ${p.inputMutationParity ? "identical" : "DIFFER"}${p.legacyMutatesInput ? " (legacy mutates them)" : ""}`;
}
const DEFAULT_POLICY = { requireFullMutantKill: false, blockOnGlobalLeaks: false, readOnlyNightlyAudit: false };
function readPolicy(v) {
  if (!isRecord$3(v)) return DEFAULT_POLICY;
  return { requireFullMutantKill: v["requireFullMutantKill"] === true, blockOnGlobalLeaks: v["blockOnGlobalLeaks"] === true, readOnlyNightlyAudit: v["readOnlyNightlyAudit"] === true };
}
const NIGHTLY_AUDIT_PROMPT = "Run the nightly Lazarus legacy audit. Read the lazarus-crew app config (targetLegacyDir, lazarusStudioUrl). Scan every .js and .cjs file under targetLegacyDir (skip node_modules): list the files that still use var, x | 0 truncation, constructor + prototype pairs, arguments, loose == or require()/module.exports, and map the relative require('./...') graph. Flag files that require packages or Node built-ins, because they cannot run in the Lazarus sandbox. Do not modify any file and do not run legacy code on this machine. Post a short report: counts per pattern, the riskiest files first, and the next files to hand to lazarus-necromancer.";
const WRITE_ACTION = /\b(commit|push|delete|overwrite|rewrite the|write (to|the|a) (file|files)|apply (the )?patch|git (add|commit|push)|create a (pull request|pr)|open a (pull request|pr))\b/i;
function isReadOnlyPrompt(text) {
  return /do not modify/i.test(text) && !WRITE_ACTION.test(text);
}
function evaluatePolicy(policy, run) {
  const { report } = run;
  const reasons = [];
  const notes = [];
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
    if (report.purity !== void 0) {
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
const LEDGER_FILE = "lazarus-audit-ledger.json";
const LEDGER_FORMAT = "lazarus-crew-ledger/v1";
const LEDGER_GENESIS = "0".repeat(64);
function buildLedgerEntry(run) {
  const { report, cert, perf } = run;
  const signature = cert.state === "ok" ? cert.value.valid ? "VERIFIED" : "TAMPER DETECTED" : cert.state === "skipped" ? "UNSIGNED" : "unavailable";
  const keyId = cert.state === "ok" && cert.value.keyId !== "" ? cert.value.keyId : report.certificate?.keyId ?? null;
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
    ...report.branchCoverage !== void 0 ? { branches: `${report.branchCoverage.hit}/${report.branchCoverage.total} (${report.branchCoverage.percentage}%)` } : {},
    ...report.typeInference !== void 0 ? { types: `${report.typeInference.inferredAnnotations} strict (${report.typeInference.anyCount} any)` } : {}
  };
}
async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === void 0) throw new StudioError("invalid-input", "This environment has no WebCrypto, so the ledger cannot be hash-chained.");
  const digest = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
const chainText = (e) => JSON.stringify([
  e.seq,
  e.timestamp,
  e.specimenId,
  e.parity,
  e.purity,
  e.mutantKill,
  e.perfRatio,
  e.sarifFindings,
  e.keyId,
  e.signature,
  e.policyGate,
  e.policyDetail,
  ...e.branches !== void 0 || e.types !== void 0 ? [e.branches ?? null, e.types ?? null] : [],
  e.prevHash
]);
async function appendLedger(entries, fields) {
  const last = entries[entries.length - 1];
  const base = { ...fields, seq: (last?.seq ?? 0) + 1, prevHash: last?.hash ?? LEDGER_GENESIS };
  const next = { ...base, hash: await sha256Hex(chainText(base)) };
  return [...entries, next].slice(-500);
}
async function verifyLedger(entries) {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e === void 0) continue;
    const expectedPrev = i === 0 ? e.prevHash : entries[i - 1]?.hash ?? "";
    if (e.prevHash !== expectedPrev || i > 0 && e.seq !== (entries[i - 1]?.seq ?? 0) + 1 || e.hash !== await sha256Hex(chainText(e))) return { intact: false, brokenAt: e.seq };
  }
  return { intact: true };
}
function ledgerJson(entries, now = /* @__PURE__ */ new Date()) {
  return `${JSON.stringify({ format: LEDGER_FORMAT, exportedAt: now.toISOString(), count: entries.length, chainHead: entries[entries.length - 1]?.hash ?? LEDGER_GENESIS, entries }, null, 2)}
`;
}
const SIGNATURE_STATUSES = ["VERIFIED", "TAMPER DETECTED", "UNSIGNED", "unavailable"];
function readLedger(raw) {
  const list = isRecord$3(raw) && Array.isArray(raw["entries"]) ? raw["entries"] : Array.isArray(raw) ? raw : [];
  const out = [];
  for (const e of list) {
    if (!isRecord$3(e)) continue;
    const ok = finite(e["seq"]) && typeof e["timestamp"] === "string" && typeof e["specimenId"] === "string" && (e["parity"] === "PROVEN" || e["parity"] === "NOT PROVEN") && typeof e["purity"] === "string" && (e["mutantKill"] === null || typeof e["mutantKill"] === "string") && (e["perfRatio"] === null || finite(e["perfRatio"])) && (e["sarifFindings"] === null || finite(e["sarifFindings"])) && (e["keyId"] === null || typeof e["keyId"] === "string") && typeof e["signature"] === "string" && SIGNATURE_STATUSES.includes(e["signature"]) && (e["policyGate"] === "PASS" || e["policyGate"] === "BLOCKED") && typeof e["policyDetail"] === "string" && (e["branches"] === void 0 || typeof e["branches"] === "string") && (e["types"] === void 0 || typeof e["types"] === "string") && typeof e["prevHash"] === "string" && typeof e["hash"] === "string";
    if (ok) out.push(e);
  }
  return out.slice(-500);
}
const MAX_SCAN_CHARS = 2e6;
const MAX_DEPTH = 6;
const CODE_KEYS = ["content", "file_text", "fileText", "new_str", "newStr", "text", "code", "source", "patch", "diff", "body", "legacyCode", "modernCode"];
const PATH_KEYS = ["path", "file_path", "filePath", "filename", "target", "destination", "output"];
const TOOL_KEYS = ["tool_name", "toolName", "tool", "name"];
const INPUT_KEYS = ["tool_input", "toolInput", "input", "arguments", "args", "parameters"];
const WRITE_TOOL = /write|edit|create|replace|append|patch|insert|save|export|bundle|commit|push/i;
const EXPORT_TOOL$1 = /export|bundle|zip/i;
const EXPORT_PATH$1 = /(^|[\\/])(resurrected\.(ts|mjs)|resurrection\.patch)$|\.zip$/i;
const NOT_LEAKS = /* @__PURE__ */ new Set(["module", "exports", "require", "globalThis", "window", "self", "global", "this", "arguments", "undefined", "NaN", "Infinity"]);
const CONTROL_HEADS = /* @__PURE__ */ new Set(["if", "for", "while", "switch", "with", "return", "typeof", "catch"]);
const ID = "[A-Za-z_$][\\w$]*";
const isRecord$2 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function blank(code, keepStrings) {
  let out = "";
  let i = 0;
  const n = code.length;
  const pad = (ch) => ch === "\n" || ch === "\r" ? ch : " ";
  while (i < n) {
    const c = code[i];
    const d = code[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && code[i] !== "\n") out += pad(code[i++]);
    } else if (c === "/" && d === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) out += pad(code[i++]);
      if (i < n) {
        out += "  ";
        i += 2;
      }
    } else if (c === '"' || c === "'" || c === "`") {
      out += c;
      i++;
      while (i < n && code[i] !== c) {
        if (code[i] === "\\" && i + 1 < n) {
          out += keepStrings ? code[i] + code[i + 1] : "  ";
          i += 2;
        } else if (c !== "`" && code[i] === "\n") {
          break;
        } else {
          out += keepStrings ? code[i] : pad(code[i]);
          i++;
        }
      }
      if (i < n && code[i] === c) {
        out += c;
        i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
const lineAt = (text, index) => {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
};
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
function addIdents(text, into) {
  for (const m of text.matchAll(new RegExp(ID, "g"))) into.add(m[0]);
}
function addParams(list, into) {
  for (const piece of splitTop(list)) {
    const eq = piece.search(/=(?![=>])/);
    addIdents(eq < 0 ? piece : piece.slice(0, eq), into);
  }
}
function matching(text, open) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const close = pairs[text[open]];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === text[open]) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}
const CONTINUES = ",=+-*/%&|^<>?:(";
function declaredNames(s) {
  const declared = /* @__PURE__ */ new Set();
  for (const m of s.matchAll(new RegExp(`\\bfunction\\s*\\*?\\s*(${ID})?\\s*\\(([^)]*)\\)`, "g"))) {
    if (m[1] !== void 0) declared.add(m[1]);
    addParams(m[2] ?? "", declared);
  }
  for (const m of s.matchAll(/\(([^()]*)\)\s*=>/g)) addParams(m[1] ?? "", declared);
  for (const m of s.matchAll(new RegExp(`(${ID})\\s*=>`, "g"))) declared.add(m[1]);
  for (const m of s.matchAll(new RegExp(`(${ID})\\s*\\(([^()]*)\\)\\s*\\{`, "g"))) {
    if (!CONTROL_HEADS.has(m[1])) addParams(m[2] ?? "", declared);
  }
  for (const m of s.matchAll(new RegExp(`\\bcatch\\s*\\(\\s*(${ID})`, "g"))) declared.add(m[1]);
  for (const m of s.matchAll(new RegExp(`\\bclass\\s+(${ID})`, "g"))) declared.add(m[1]);
  for (const m of s.matchAll(/\b(?:var|let|const)\b/g)) readDeclarators(s, m.index + m[0].length, declared);
  return declared;
}
function readDeclarators(s, from, declared) {
  let i = from;
  const n = s.length;
  for (; ; ) {
    while (i < n && /\s/.test(s[i])) i++;
    if (s[i] === "{" || s[i] === "[") {
      const end = matching(s, i);
      if (end < 0) return;
      addIdents(s.slice(i, end + 1), declared);
      i = end + 1;
    } else {
      const m = new RegExp(`^${ID}`).exec(s.slice(i, i + 200));
      if (m === null) return;
      declared.add(m[0]);
      i += m[0].length;
    }
    while (i < n && /\s/.test(s[i])) i++;
    if (/^(in|of)\b/.test(s.slice(i, i + 3))) return;
    if (s[i] !== "=" || s[i + 1] === "=") {
      if (s[i] === ",") {
        i++;
        continue;
      }
      return;
    }
    i++;
    let depth = 0;
    let last = "=";
    for (; i < n; i++) {
      const c = s[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) return;
        depth--;
      } else if (depth === 0 && c === ",") break;
      else if (depth === 0 && c === ";") return;
      else if (depth === 0 && c === "\n" && !CONTINUES.includes(last)) {
        let j = i + 1;
        while (j < n && /\s/.test(s[j])) j++;
        if (!CONTINUES.includes(s[j] ?? ";") || s[j] === "(") return;
      }
      if (!/\s/.test(c)) last = c;
    }
    if (s[i] !== ",") return;
    i++;
  }
}
function findGlobalLeaks(code) {
  const s = blank(code, false);
  const declared = declaredNames(s);
  const found = /* @__PURE__ */ new Map();
  const assign = new RegExp(`(^|[;{}\\n)]|\\belse\\b|\\bdo\\b)[ \\t\\r\\n]*(${ID})[ \\t]*(?:\\*\\*=|<<=|>>>=|>>=|[+\\-*/%&|^]=|=(?![=>]))`, "g");
  for (const m of s.matchAll(assign)) {
    const name = m[2];
    if (name === void 0 || declared.has(name) || NOT_LEAKS.has(name) || found.has(name)) continue;
    const at = m.index + m[0].indexOf(name, m[1].length);
    found.set(name, lineAt(s, at));
  }
  return [...found].map(([name, line]) => ({ name, line }));
}
function loopBodies(s) {
  const bodies = [];
  const push = (key, from) => {
    let i = from;
    while (i < s.length && /\s/.test(s[i])) i++;
    let end;
    if (s[i] === "{") {
      end = matching(s, i);
      if (end < 0) end = s.length - 1;
    } else {
      end = s.indexOf(";", i);
      if (end < 0) end = s.length - 1;
    }
    bodies.push({ key, start: from, end: end + 1, at: i });
  };
  for (const m of s.matchAll(new RegExp(`\\bfor\\s*\\(\\s*(?:var|let|const)?\\s*(${ID})\\s+in\\s+[^)]*\\)`, "g"))) push(m[1], m.index + m[0].length);
  for (const m of s.matchAll(new RegExp(`\\bfor\\s*\\(\\s*(?:var|let|const)\\s+(${ID})\\s+of\\s+Object\\s*\\.\\s*keys\\s*\\([^)]*\\)\\s*\\)`, "g"))) push(m[1], m.index + m[0].length);
  const each = new RegExp(`Object\\s*\\.\\s*keys\\s*\\([^)]*\\)\\s*\\.\\s*forEach\\s*\\(\\s*(?:function\\s*\\(\\s*(${ID})[^)]*\\)|\\(?\\s*(${ID})[^)=]*\\)?\\s*=>)`, "g");
  for (const m of s.matchAll(each)) push(m[1] ?? m[2], m.index + m[0].length);
  return bodies;
}
function findProtoPollution(code) {
  const s = blank(code, false);
  const k = blank(code, true);
  const out = [];
  for (const b of loopBodies(s)) {
    const body = s.slice(b.start, b.end);
    const writes = new RegExp(`[\\w$\\])]\\s*\\[\\s*${b.key.replace(/\$/g, "\\$")}\\s*\\](?:\\s*\\[[^\\]]*\\])*\\s*(?:=(?![=>])|[+\\-*/%&|^]=)`);
    if (!writes.test(body)) continue;
    if (/__proto__/.test(k.slice(b.start, b.end))) continue;
    out.push({ line: lineAt(s, b.at), message: `key-copy loop over "${b.key}" writes target[${b.key}] without skipping __proto__ / constructor / prototype` });
  }
  const direct = [
    [/\.\s*__proto__\s*(?:\.\s*[\w$]+\s*)?=(?![=>])/g, s, "a direct write through __proto__"],
    [/\[\s*["']__proto__["']\s*\]\s*(?:\[[^\]]*\]\s*)*=(?![=>])/g, k, 'a direct write through ["__proto__"]'],
    [/\bconstructor\s*\.\s*prototype\s*\.\s*[\w$]+\s*=(?![=>])/g, s, "a write onto constructor.prototype"],
    [/\bObject\s*\.\s*prototype\s*\.\s*[\w$]+\s*=(?![=>])/g, s, "a write onto Object.prototype"]
  ];
  for (const [re, text, message] of direct) for (const m of text.matchAll(re)) out.push({ line: lineAt(text, m.index), message });
  return out.sort((a, b) => a.line - b.line);
}
function findDeprecatedBuffer(code) {
  const s = blank(code, false);
  return [...s.matchAll(new RegExp("(?<![\\w$.])new\\s+Buffer\\s*\\(", "g"))].map((m) => ({ line: lineAt(s, m.index) }));
}
function findDynamicEval(code) {
  const s = blank(code, false);
  const out = [];
  for (const m of s.matchAll(new RegExp("(?<![\\w$.])(?<!function\\s+)(?:(eval)|(?:new\\s+)?(Function))\\s*\\(", "g"))) out.push({ line: lineAt(s, m.index), call: `${m[1] ?? m[2]}(...)` });
  return out;
}
const MAX_REGEX_CHARS = 4e3;
const MAX_REGEX_DEPTH = 40;
const REGEX_PREFIX_KEYWORDS = /* @__PURE__ */ new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await"]);
function readQuantifier(p, i) {
  const c = p[i];
  let min;
  let max;
  let end = i + 1;
  if (c === "*") [min, max] = [0, Infinity];
  else if (c === "+") [min, max] = [1, Infinity];
  else if (c === "?") [min, max] = [0, 1];
  else if (c === "{") {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i, i + 24));
    if (m === null) return void 0;
    min = Number(m[1]);
    max = m[2] === void 0 ? min : m[3] === "" ? Infinity : Number(m[3]);
    end = i + m[0].length;
  } else return void 0;
  if (p[end] === "?") end++;
  return { min, max, end };
}
function parseRegexSource(p) {
  let i = 0;
  const parseAlts = (depth) => {
    if (depth > MAX_REGEX_DEPTH) throw new RangeError("regex nesting too deep");
    const alts = [[]];
    while (i < p.length) {
      const c = p[i];
      if (c === ")") break;
      if (c === "|") {
        alts.push([]);
        i++;
        continue;
      }
      let atom;
      let zeroWidth = false;
      if (c === "\\") {
        zeroWidth = /^\\[bB]/.test(p.slice(i, i + 2));
        i += 2;
        atom = { min: 1, max: 1 };
      } else if (c === "[") {
        i++;
        while (i < p.length && p[i] !== "]") i += p[i] === "\\" ? 2 : 1;
        i++;
        atom = { min: 1, max: 1 };
      } else if (c === "(") {
        i++;
        if (p[i] === "?") {
          const look = /^\?(<=|<!|=|!)/.exec(p.slice(i, i + 3));
          if (look !== null) {
            zeroWidth = true;
            i += 1 + look[1].length;
          } else if (p[i + 1] === ":") {
            i += 2;
          } else {
            const named = /^\?<[^>]*>/.exec(p.slice(i, i + 80));
            i += named === null ? 1 : named[0].length;
          }
        }
        const inner = parseAlts(depth + 1);
        if (p[i] === ")") i++;
        atom = { min: 1, max: 1, alts: inner };
      } else {
        zeroWidth = c === "^" || c === "$";
        i++;
        atom = { min: 1, max: 1 };
      }
      const q = readQuantifier(p, i);
      if (q !== void 0) {
        atom.min = q.min;
        atom.max = q.max;
        i = q.end;
      }
      if (!zeroWidth) alts[alts.length - 1].push(atom);
    }
    return alts;
  };
  try {
    return parseAlts(0);
  } catch {
    return void 0;
  }
}
const canEndUnbounded = (atom) => atom.max === Infinity || atom.alts !== void 0 && atom.alts.some(altEndsUnbounded);
function altEndsUnbounded(alt) {
  for (let k = alt.length - 1; k >= 0; k--) {
    const atom = alt[k];
    const ends = canEndUnbounded(atom);
    if (ends) {
      for (let j = 0; j < k; j++) if (alt[j].min >= 1 && !canEndUnbounded(alt[j])) return false;
      return true;
    }
    if (atom.min >= 1) return false;
  }
  return false;
}
function hasNestedQuantifier(alts) {
  for (const alt of alts) {
    for (const atom of alt) {
      if (atom.alts === void 0) continue;
      if (atom.max === Infinity && atom.alts.some(altEndsUnbounded)) return true;
      if (hasNestedQuantifier(atom.alts)) return true;
    }
  }
  return false;
}
function isCatastrophicRegex(pattern) {
  if (pattern.length > MAX_REGEX_CHARS) return false;
  const alts = parseRegexSource(pattern);
  return alts !== void 0 && hasNestedQuantifier(alts);
}
function findRedos(code) {
  const out = [];
  const n = code.length;
  let i = 0;
  let line = 1;
  let prev = "";
  const addLines = (from, to) => {
    for (let j = from; j < to; j++) if (code[j] === "\n") line++;
  };
  while (i < n) {
    const c = code[i];
    if (c === "\n") {
      line++;
      i++;
    } else if (/\s/.test(c)) {
      i++;
    } else if (c === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
    } else if (c === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      addLines(i, stop);
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      const start = i;
      i++;
      while (i < n && code[i] !== c) {
        if (code[i] === "\\") i++;
        else if (c !== "`" && code[i] === "\n") break;
        i++;
      }
      const body = code.slice(start + 1, Math.min(i, n));
      if (c !== "`" && /\bRegExp\s*\(\s*$/.test(code.slice(Math.max(0, start - 40), start)) && isCatastrophicRegex(body.replace(/\\([\\'"])/g, "$1"))) {
        out.push({ line, pattern: body.replace(/\\([\\'"])/g, "$1"), via: "RegExp(...)" });
      }
      addLines(start, Math.min(i, n));
      i++;
      prev = c;
    } else if (c === "/") {
      const word = /([A-Za-z_$][\w$]*)$/.exec(code.slice(Math.max(0, i - 12), i).trimEnd());
      const isRegex = prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || word !== null && REGEX_PREFIX_KEYWORDS.has(word[1]);
      let j = i + 1;
      let inClass = false;
      let closed = false;
      if (isRegex) {
        for (; j < n && code[j] !== "\n"; j++) {
          if (code[j] === "\\") j++;
          else if (code[j] === "[") inClass = true;
          else if (code[j] === "]") inClass = false;
          else if (code[j] === "/" && !inClass) {
            closed = true;
            break;
          }
        }
      }
      if (closed && j > i + 1) {
        const source = code.slice(i + 1, j);
        if (isCatastrophicRegex(source)) out.push({ line, pattern: source, via: "regex literal" });
        i = j + 1;
        while (i < n && /[a-z]/i.test(code[i])) i++;
        prev = "a";
      } else {
        i++;
        prev = "/";
      }
    } else {
      prev = c;
      i++;
    }
  }
  return out;
}
const clip = (s) => s.length > 60 ? `/${s.slice(0, 57)}.../` : `/${s}/`;
const GATE_MEMORY_DEFAULTS = Object.freeze({ blockDeprecatedBufferCtor: true, blockDynamicEval: true });
function readGateMemory(raw) {
  if (raw === void 0 || raw === null) return { ...GATE_MEMORY_DEFAULTS };
  if (!isRecord$2(raw)) throw new Error("Crew Memory must be a JSON object");
  return { blockDeprecatedBufferCtor: raw["blockDeprecatedBufferCtor"] !== false, blockDynamicEval: raw["blockDynamicEval"] !== false };
}
function firstString(obj, keys) {
  for (const key of keys) if (typeof obj[key] === "string" && obj[key] !== "") return obj[key];
  return void 0;
}
function collectCode(value, depth, into, budget) {
  if (depth > MAX_DEPTH || budget.left <= 0) return;
  if (Array.isArray(value)) {
    for (const v of value) collectCode(v, depth + 1, into, budget);
  } else if (isRecord$2(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (typeof v === "string" && CODE_KEYS.includes(key)) {
        budget.left -= v.length;
        if (budget.left >= 0) into.push(v);
        else into.truncated = true;
      } else if (typeof v === "object" && v !== null) {
        collectCode(v, depth + 1, into, budget);
      }
    }
  }
}
const verifiedFlag = (v) => v === true || typeof v === "string" && /^verified$/i.test(v);
function evaluateGate(event, opts = {}) {
  const base = { allow: false, exitCode: 2, reasons: [], findings: [], tool: "", scanned: false, exportsBundle: false };
  const block = (reasons2, extra = {}) => ({ ...base, ...extra, reasons: reasons2 });
  if (typeof opts.event === "string" && opts.event !== "" && !/^pretooluse$/i.test(opts.event)) {
    return { ...base, allow: true, exitCode: 0, tool: "", skipped: `event ${opts.event} is not PreToolUse` };
  }
  if (!isRecord$2(event)) return block(["malformed event: expected a JSON object"]);
  let tool = firstString(event, TOOL_KEYS);
  if (tool === void 0 && typeof opts.context === "string" && /^[\w.:-]{1,80}$/.test(opts.context)) tool = opts.context;
  if (tool === void 0) return block(["malformed event: no tool name (tool_name)"]);
  const rawInput = INPUT_KEYS.map((k) => event[k]).find((v) => isRecord$2(v));
  const input = rawInput ?? {};
  const target = firstString(input, PATH_KEYS) ?? "";
  const writes = WRITE_TOOL.test(tool);
  const exportsBundle = writes && (EXPORT_TOOL$1.test(tool) || EXPORT_PATH$1.test(target));
  if (!writes) return { ...base, allow: true, exitCode: 0, tool };
  const snippets = [];
  snippets.truncated = false;
  collectCode(input, 0, snippets, { left: MAX_SCAN_CHARS });
  let memory;
  try {
    memory = readGateMemory(opts.memory);
  } catch (err) {
    return block([`invalid Crew Memory: ${err instanceof Error ? err.message : "unreadable"}`]);
  }
  const reasons = [];
  const findings = [];
  if (snippets.truncated) reasons.push(`code payload larger than ${MAX_SCAN_CHARS} characters could not be scanned`);
  for (const code of snippets) {
    const leaks = findGlobalLeaks(code);
    if (leaks.length > 0) {
      findings.push(...leaks.map((l) => ({ rule: "LAZ008", line: l.line, message: `undeclared global leak (${l.name})` })));
      reasons.push(`LAZ008 undeclared global leak (${leaks.map((l) => l.name).join(", ")}) at line ${leaks[0]?.line}`);
    }
    const pollution = findProtoPollution(code);
    if (pollution.length > 0) {
      findings.push(...pollution.map((p) => ({ rule: "LAZ009", line: p.line, message: p.message })));
      reasons.push(`LAZ009 prototype-pollution risk at line ${pollution[0]?.line}: ${pollution[0]?.message}`);
    }
    const buffers = memory.blockDeprecatedBufferCtor ? findDeprecatedBuffer(code) : [];
    if (buffers.length > 0) {
      findings.push(...buffers.map((b) => ({ rule: "LAZ011", line: b.line, message: "deprecated new Buffer(...) constructor (DEP0005)" })));
      reasons.push(`LAZ011 deprecated new Buffer(...) at line ${buffers[0]?.line}: use Buffer.alloc(size) or Buffer.from(data)`);
    }
    const redos = findRedos(code);
    if (redos.length > 0) {
      findings.push(...redos.map((r) => ({ rule: "LAZ013", line: r.line, message: `catastrophic nested-quantifier regex (RegexDenialOfService, CWE-1333): ${clip(r.pattern)}` })));
      reasons.push(`LAZ013 catastrophic nested-quantifier regex (RegexDenialOfService) at line ${redos[0]?.line}: ${clip(redos[0]?.pattern ?? "")} backtracks exponentially, use one linear quantifier like ([a-z0-9]+)`);
    }
    const evals = memory.blockDynamicEval ? findDynamicEval(code) : [];
    if (evals.length > 0) {
      findings.push(...evals.map((e) => ({ rule: "LAZ012", line: e.line, message: `dynamic code injection hazard (${e.call})` })));
      reasons.push(`LAZ012 dynamic ${evals[0]?.call} at line ${evals[0]?.line}: replace it with a parser or a lookup table`);
    }
  }
  if (exportsBundle) {
    const lz = isRecord$2(input["lazarus"]) ? input["lazarus"] : isRecord$2(event["lazarus"]) ? event["lazarus"] : void 0;
    if (lz === void 0) {
      reasons.push("PR bundle export without Lazarus verification flags (lazarus.parity, lazarus.purity, lazarus.ed25519)");
    } else {
      const strict = isRecord$2(lz["policy"]) && lz["policy"]["blockOnGlobalLeaks"] === true;
      if (lz["parity"] !== true) reasons.push("unverified: exact Object.is parity not proven");
      if (lz["purity"] === true) ;
      else if (lz["purity"] === "n/a" && !strict) ;
      else if (lz["purity"] === "n/a") {
        reasons.push("unverified: blockOnGlobalLeaks needs a proven purity flag, not n/a");
      } else {
        reasons.push("unverified: purity not proven");
      }
      if (!verifiedFlag(lz["ed25519"])) reasons.push("unverified: Ed25519 certificate not verified");
    }
  }
  const allow = reasons.length === 0;
  return { allow, exitCode: allow ? 0 : 2, reasons, findings, tool, scanned: true, exportsBundle };
}
const EXPORT_TOOL = "export_bundle";
const EXPORT_PATH = "resurrected.ts";
function verificationFlags(report, cert, policy) {
  const purity = report.purity !== void 0 ? report.purity.proven : purityApplies(report) ? false : "n/a";
  return {
    parity: report.success,
    purity,
    ed25519: cert.state === "ok" && cert.value.valid,
    policy: { blockOnGlobalLeaks: policy.blockOnGlobalLeaks }
  };
}
function side(verdict, flags) {
  if (!verdict.allow) return { exit: 2, line: `exit 2 · BLOCKED: ${verdict.reasons.join("; ")}`, reasons: verdict.reasons, verdict };
  const purity = flags?.["purity"] === "n/a" ? "Parity + Ed25519 Verified, Purity n/a" : "Parity + Purity + Ed25519 Verified";
  return { exit: 0, line: `exit 0 · ALLOWED (${purity})`, reasons: [], verdict };
}
function simulateHookGate(input) {
  const event = (code, lazarus) => ({
    tool_name: EXPORT_TOOL,
    tool_input: { path: EXPORT_PATH, content: code, ...lazarus !== void 0 ? { lazarus } : {} }
  });
  const flags = verificationFlags(input.report, input.cert, input.policy);
  const before = evaluateGate(event(input.legacyCode), { event: "PreToolUse", memory: input.memory });
  const after = evaluateGate(event(input.report.modernCode, flags), { event: "PreToolUse", memory: input.memory });
  return { before: side(before, void 0), after: side(after, flags) };
}
const KEYWORDS = /* @__PURE__ */ new Set([
  "abstract",
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "keyof",
  "let",
  "namespace",
  "new",
  "of",
  "package",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "satisfies",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield"
]);
const CONSTANTS = /* @__PURE__ */ new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const PRIMITIVE_TYPES = /* @__PURE__ */ new Set(["string", "number", "boolean", "unknown", "never", "any", "object", "symbol", "bigint"]);
const TYPE_CONTEXT = /* @__PURE__ */ new Set([":", "<", "|", "&", "as", "extends", "keyof"]);
const OPERATORS = [
  ">>>=",
  "...",
  "===",
  "!==",
  "**=",
  "<<=",
  ">>=",
  ">>>",
  "&&=",
  "||=",
  "??=",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<",
  ">>",
  "**"
];
const NUMBER = /0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?/y;
const isIdentStart = (c) => /[A-Za-z_$]/.test(c) || c.charCodeAt(0) > 127;
const isIdentPart = (c) => /[\w$]/.test(c) || c.charCodeAt(0) > 127;
const isSpace = (c) => c === " " || c === "	" || c === "\n" || c === "\r" || c === "\f" || c === "\v" || c === " " || c === "\uFEFF" || c === "\u2028" || c === "\u2029";
function scanString(code, start) {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length) {
    const c = code[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === quote) return { end: i + 1, closed: true };
    if (c === "\n") return { end: i, closed: false };
    i++;
  }
  return { end: code.length, closed: false };
}
function scanTemplate(code, start) {
  let i = start + 1;
  while (i < code.length) {
    const c = code[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") return { end: i + 1, closed: true };
    i++;
  }
  return { end: code.length, closed: false };
}
function scanRegex(code, start) {
  let i = start + 1;
  let inClass = false;
  while (i < code.length) {
    const c = code[i];
    if (c === "\n" || c === "\r") return -1;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      i++;
      while (i < code.length && /[a-z]/.test(code[i] ?? "")) i++;
      return i;
    }
    i++;
  }
  return -1;
}
const clampEnd = (end, length) => Math.min(end, length);
function tokenize(code) {
  const tokens = [];
  const n = code.length;
  let prev = void 0;
  const push = (token) => {
    tokens.push(token);
    if (token.type !== "ws" && token.type !== "comment") prev = token;
  };
  const nextSignificant = (from) => {
    let j = from;
    while (j < n && isSpace(code[j] ?? "")) j++;
    return code[j] ?? "";
  };
  let i = 0;
  while (i < n) {
    const c = code[i] ?? "";
    const two = code.slice(i, i + 2);
    if (isSpace(c)) {
      let j = i + 1;
      while (j < n && isSpace(code[j] ?? "")) j++;
      push({ type: "ws", text: code.slice(i, j) });
      i = j;
    } else if (two === "//") {
      let j = i + 2;
      while (j < n && code[j] !== "\n") j++;
      push({ type: "comment", text: code.slice(i, j) });
      i = j;
    } else if (two === "/*") {
      const close = code.indexOf("*/", i + 2);
      const end = close < 0 ? n : close + 2;
      push(close < 0 ? { type: "comment", text: code.slice(i, end), unterminated: true } : { type: "comment", text: code.slice(i, end) });
      i = end;
    } else if (c === '"' || c === "'") {
      const { end, closed } = scanString(code, i);
      const e = Math.max(clampEnd(end, n), i + 1);
      push(closed ? { type: "string", text: code.slice(i, e) } : { type: "string", text: code.slice(i, e), unterminated: true });
      i = e;
    } else if (c === "`") {
      const { end, closed } = scanTemplate(code, i);
      const e = clampEnd(end, n);
      push(closed ? { type: "string", text: code.slice(i, e) } : { type: "string", text: code.slice(i, e), unterminated: true });
      i = e;
    } else if (/\d/.test(c) || c === "." && /\d/.test(code[i + 1] ?? "")) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(code);
      const end = m !== null && m[0].length > 0 ? i + m[0].length : i + 1;
      push({ type: "number", text: code.slice(i, end) });
      i = end;
    } else if (isIdentStart(c)) {
      let j = i + 1;
      while (j < n && isIdentPart(code[j] ?? "")) j++;
      const word = code.slice(i, j);
      const afterDot = prev?.type === "punct" && (prev.text === "." || prev.text === "?.");
      const call = nextSignificant(j) === "(";
      let type;
      if (afterDot) type = call ? "function" : "property";
      else if (KEYWORDS.has(word)) type = "keyword";
      else if (CONSTANTS.has(word)) type = "constant";
      else if (PRIMITIVE_TYPES.has(word) && prev !== void 0 && TYPE_CONTEXT.has(prev.text)) type = "type";
      else if (call) type = "function";
      else if (/^[A-Z]/.test(word)) type = "type";
      else type = "ident";
      push({ type, text: word });
      i = j;
    } else {
      let done = false;
      if (c === "/") {
        const valueBefore = prev !== void 0 && (prev.type !== "punct" && prev.type !== "keyword" || prev.text === ")" || prev.text === "]" || prev.text === "}" || prev.type === "keyword" && prev.text === "this");
        if (!valueBefore) {
          const end = scanRegex(code, i);
          if (end > 0) {
            push({ type: "regex", text: code.slice(i, end) });
            i = end;
            done = true;
          }
        }
      }
      if (!done) {
        const op = OPERATORS.find((o) => code.startsWith(o, i));
        if (op !== void 0) {
          push({ type: "punct", text: op });
          i += op.length;
        } else if (/[{}()[\];,.<>+\-*/%&|^!~?:=]/.test(c)) {
          push({ type: "punct", text: c });
          i += 1;
        } else {
          const cp = code.codePointAt(i) ?? 0;
          const len = cp > 65535 ? 2 : 1;
          push({ type: "other", text: code.slice(i, i + len) });
          i += len;
        }
      }
    }
  }
  return tokens;
}
const significant = (tokens) => tokens.filter((t) => t.type !== "ws" && t.type !== "comment");
function tokenClass(type) {
  return type === "ws" || type === "ident" ? void 0 : `tok-${type}`;
}
function highlightLines(code) {
  const lines = [[]];
  for (const token of tokenize(code)) {
    const parts = token.text.split("\n");
    parts.forEach((part, j) => {
      if (j > 0) lines.push([]);
      if (part !== "") lines[lines.length - 1]?.push({ ...token, text: part });
    });
  }
  return lines.map((tokens) => ({ tokens }));
}
const DIFF_MAX_LINES = 400;
function diffLines(beforeCode, afterCode) {
  const a = beforeCode.split("\n").map((l) => l.trim());
  const b = afterCode.split("\n").map((l) => l.trim());
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) return { before: a.map(() => "same"), after: b.map(() => "same"), skipped: true };
  const w = b.length + 1;
  const table = new Uint16Array((a.length + 1) * w);
  for (let i2 = a.length - 1; i2 >= 0; i2--) {
    for (let j2 = b.length - 1; j2 >= 0; j2--) {
      table[i2 * w + j2] = a[i2] === b[j2] ? (table[(i2 + 1) * w + j2 + 1] ?? 0) + 1 : Math.max(table[(i2 + 1) * w + j2] ?? 0, table[i2 * w + j2 + 1] ?? 0);
    }
  }
  const before = a.map(() => "del");
  const after = b.map(() => "add");
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      before[i] = "same";
      after[j] = "same";
      i++;
      j++;
    } else if ((table[(i + 1) * w + j] ?? 0) >= (table[i * w + j + 1] ?? 0)) i++;
    else j++;
  }
  return { before, after, skipped: false };
}
const RULE_META = {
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
  LAZ013: { name: "RegexDenialOfService", severity: "high", pillar: "redos-eval" }
};
const RULE_IDS = Object.keys(RULE_META);
const PENALTY = { high: 25, medium: 12, low: 6 };
const rulesOf = (id) => RULE_IDS.filter((r) => RULE_META[r].pillar === id);
const PILLARS = [
  { id: "memory-buffer", label: "Memory & Buffer", rules: rulesOf("memory-buffer") },
  { id: "prototype-leaks", label: "Prototype & Leaks", rules: rulesOf("prototype-leaks") },
  { id: "redos-eval", label: "ReDoS & Eval", rules: rulesOf("redos-eval") },
  { id: "bitwise-types", label: "Bitwise & Types", rules: rulesOf("bitwise-types") }
];
const BITWISE = /* @__PURE__ */ new Set(["|", "&", "^", "~", "<<", ">>", ">>>", "|=", "&=", "^=", "<<=", ">>=", ">>>="]);
const CALLBACK_NAMES = /* @__PURE__ */ new Set(["cb", "callback", "done"]);
const ERROR_FIRST_ARGS = /* @__PURE__ */ new Set(["null", "err", "error", "new"]);
const isHookRule = (r) => RULE_IDS.includes(r);
function hookRules(code) {
  const verdict = evaluateGate({ tool_name: "Write", tool_input: { path: "specimen.js", content: code } }, { event: "PreToolUse" });
  return verdict.findings.map((f) => f.rule).filter(isHookRule);
}
function unparseable(all) {
  if (all.some((t) => t.unterminated === true)) return true;
  const pairs = { ")": "(", "]": "[", "}": "{" };
  const stack = [];
  for (const t of all) {
    if (t.type !== "punct") continue;
    if (t.text === "(" || t.text === "[" || t.text === "{") stack.push(t.text);
    else if (pairs[t.text] !== void 0 && stack.pop() !== pairs[t.text]) return true;
  }
  return stack.length > 0;
}
function tokenRules(code) {
  const all = tokenize(code);
  const s = significant(all);
  const found = /* @__PURE__ */ new Set();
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
function detectRules(code) {
  const hits = /* @__PURE__ */ new Set([...hookRules(code), ...tokenRules(code)]);
  return RULE_IDS.filter((r) => hits.has(r));
}
function scoreOf(rules) {
  let score = 100;
  for (const r of new Set(rules)) score -= PENALTY[RULE_META[r].severity];
  return Math.max(0, score);
}
const RULE_RANGE = "LAZ001–LAZ013";
function ruleIdsIn(text) {
  const named = new Set(text.match(/\bLAZ\d{3}\b/g) ?? []);
  return RULE_IDS.filter((r) => named.has(r));
}
function shieldOf(input) {
  const beforeRules = detectRules(input.legacyCode);
  const { report } = input;
  const mode = report === null ? "legacy" : report.success ? "verified" : "unproven";
  const afterRules = mode === "verified" && report !== null ? detectRules(report.modernCode).filter((r) => r !== "LAZ001") : null;
  const lit = afterRules ?? beforeRules;
  const pillars = PILLARS.map((p) => {
    const firing = p.rules.filter((r) => lit.includes(r));
    const state = firing.some((r) => RULE_META[r].severity === "high") ? "risk" : firing.length > 0 ? "warn" : "clear";
    const fixed = mode === "verified" && firing.length === 0 && p.rules.some((r) => beforeRules.includes(r));
    return { id: p.id, label: p.label, rules: p.rules, firing, state, word: state === "risk" ? "CRITICAL" : state === "warn" ? "WARNING" : "CLEAR", fixed };
  });
  return { mode, beforeRules, afterRules, beforeScore: scoreOf(beforeRules), afterScore: afterRules === null ? null : scoreOf(afterRules), pillars };
}
const CARD_CLASS = "mb-6 lz-card";
const CARD_PLAIN = "lz-card";
const THEME_CSS = `
.lz-root{--lz-bg:#070b14;--lz-s1:#0d1424;--lz-s2:#121a2e;--lz-line:rgba(148,163,184,.16);--lz-spec:rgba(255,255,255,.07);--lz-text:#e5e7eb;--lz-muted:#94a3b8;--lz-violet:#8b5cf6;--lz-emerald:#10b981;--lz-amber:#f59e0b;--lz-crimson:#ef4444;--lz-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--lz-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-family:var(--lz-sans)}
.lz-root .font-mono,.lz-root pre,.lz-root code{font-family:var(--lz-mono)}
.lz-root .lz-card{background:linear-gradient(180deg,var(--lz-s2) 0%,var(--lz-s1) 100%);border:1px solid var(--lz-line);border-radius:12px;box-shadow:inset 0 1px 0 var(--lz-spec),0 1px 2px rgba(0,0,0,.5),0 12px 28px -16px rgba(0,0,0,.7)}
.lz-root .lz-header{display:flex;flex-wrap:wrap;align-items:center;gap:16px;margin:4px 0 18px;padding:14px 18px;background:linear-gradient(135deg,rgba(139,92,246,.14) 0%,rgba(16,185,129,.08) 100%),var(--lz-s1);border:1px solid var(--lz-line);border-radius:14px;box-shadow:inset 0 1px 0 var(--lz-spec),0 14px 32px -18px rgba(0,0,0,.8)}
.lz-root .lz-crest{flex:0 0 auto;display:block;filter:drop-shadow(0 4px 10px rgba(139,92,246,.35))}
.lz-root .lz-brand{flex:1 1 260px;min-width:0}
.lz-root .lz-brand-name{font-size:18px;font-weight:700;letter-spacing:.2px;color:var(--lz-text)}
.lz-root .lz-brand-sub{margin-top:2px;font-size:12px;color:var(--lz-muted)}
.lz-root .lz-pills{display:flex;flex-wrap:wrap;gap:8px}
.lz-root .lz-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;border:1px solid var(--lz-line);background:rgba(7,11,20,.7);box-shadow:inset 0 1px 0 var(--lz-spec);font-family:var(--lz-mono);font-size:11px;font-weight:600;color:#cbd5e1;white-space:nowrap}
.lz-root .lz-pill[data-tone="violet"]{border-color:rgba(139,92,246,.55);color:#ddd6fe}
.lz-root .lz-pill[data-tone="emerald"]{border-color:rgba(16,185,129,.55);color:#a7f3d0}
.lz-root .lz-pill[data-tone="crimson"]{border-color:rgba(239,68,68,.55);color:#fecaca}
.lz-root .lz-dot{width:6px;height:6px;border-radius:50%;background:currentColor}
.lz-root .lz-security{display:grid;grid-template-columns:minmax(190px,230px) minmax(0,1fr);gap:18px;align-items:center}
.lz-root .lz-gauge-box{display:grid;justify-items:center;gap:6px}
.lz-root .lz-gauge-flow{display:flex;flex-direction:column;align-items:center;gap:2px;font-family:var(--lz-mono);font-size:11px;color:var(--lz-muted)}
.lz-root .lz-gauge-flow b{color:var(--lz-text)}
.lz-root .lz-shield{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}
.lz-root .lz-pillar{position:relative;padding:10px 12px;border-radius:10px;border:1px solid var(--lz-line);background:linear-gradient(180deg,rgba(255,255,255,.03),rgba(255,255,255,0)),var(--lz-bg);box-shadow:inset 0 1px 0 var(--lz-spec)}
.lz-root .lz-pillar svg{display:block}
.lz-root .lz-pillar-head{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:var(--lz-text)}
.lz-root .lz-pillar-word{margin-top:6px;font-family:var(--lz-mono);font-size:12px;font-weight:700;letter-spacing:.8px}
.lz-root .lz-pillar-rules{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.lz-root .lz-pillar-note{margin-top:4px;font-size:11px;color:var(--lz-muted)}
.lz-root .lz-pillar[data-state="clear"]{border-color:rgba(16,185,129,.45)}
.lz-root .lz-pillar[data-state="clear"] .lz-pillar-word{color:var(--lz-emerald)}
.lz-root .lz-pillar[data-state="warn"]{border-color:rgba(245,158,11,.6);box-shadow:inset 0 1px 0 var(--lz-spec),0 0 18px -6px rgba(245,158,11,.55)}
.lz-root .lz-pillar[data-state="warn"] .lz-pillar-word{color:var(--lz-amber)}
.lz-root .lz-pillar[data-state="risk"]{border-color:rgba(239,68,68,.65);box-shadow:inset 0 1px 0 var(--lz-spec),0 0 18px -6px rgba(239,68,68,.6)}
.lz-root .lz-pillar[data-state="risk"] .lz-pillar-word{color:var(--lz-crimson)}
.lz-root .lz-chip{display:inline-block;padding:1px 7px;border-radius:6px;border:1px solid var(--lz-line);background:rgba(7,11,20,.8);font-family:var(--lz-mono);font-size:10.5px;font-weight:700;color:#cbd5e1}
.lz-root .lz-chip[data-tone="risk"]{border-color:rgba(239,68,68,.6);color:#fecaca;background:rgba(239,68,68,.12)}
.lz-root .lz-chip[data-tone="warn"]{border-color:rgba(245,158,11,.6);color:#fde68a;background:rgba(245,158,11,.12)}
.lz-root .lz-chip[data-tone="clear"]{border-color:rgba(16,185,129,.55);color:#a7f3d0;background:rgba(16,185,129,.12)}
.lz-root .lz-fineprint{margin-top:10px;font-size:11px;color:var(--lz-muted)}
.lz-root .lz-compare{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;margin-top:14px}
.lz-root .lz-codebox{min-width:0;border:1px solid var(--lz-line);border-radius:10px;overflow:hidden;background:#0a0f1c;box-shadow:inset 0 1px 0 var(--lz-spec)}
.lz-root .lz-codebar{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--lz-line);background:rgba(255,255,255,.03);font-size:11px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--lz-muted)}
.lz-root .lz-codebar button{margin-left:auto;padding:2px 10px;border-radius:6px;border:1px solid var(--lz-line);background:transparent;color:var(--lz-text);font:inherit;font-size:11px;letter-spacing:0;text-transform:none;cursor:pointer}
.lz-root .lz-codebar button:hover{border-color:var(--lz-violet)}
.lz-root .lz-code{margin:0;padding:10px 0;max-height:18rem;overflow:auto;font-size:12px;line-height:1.55;color:#c0caf5;background:transparent;tab-size:2}
.lz-root .lz-line{display:block;min-height:1.55em;padding:0 12px;white-space:pre;border-left:2px solid transparent}
.lz-root .lz-line[data-mark="del"]{background:rgba(239,68,68,.12);border-left-color:var(--lz-crimson)}
.lz-root .lz-line[data-mark="add"]{background:rgba(16,185,129,.12);border-left-color:var(--lz-emerald)}
.lz-root .tok-comment{color:#565f89;font-style:italic}
.lz-root .tok-string{color:#9ece6a}
.lz-root .tok-regex{color:#b4f9f8}
.lz-root .tok-number,.lz-root .tok-constant{color:#ff9e64}
.lz-root .tok-keyword{color:#bb9af7}
.lz-root .tok-function{color:#7aa2f7}
.lz-root .tok-property{color:#73daca}
.lz-root .tok-type{color:#2ac3de}
.lz-root .tok-punct{color:#89ddff}
.lz-root .tok-other{color:#f7768e}
.lz-root .lz-timeline{display:flex;flex-wrap:wrap;align-items:stretch;gap:0;margin-top:16px}
.lz-root .lz-stage{flex:1 1 220px;min-width:0;padding:10px 12px;border:1px solid var(--lz-line);border-radius:10px;background:var(--lz-bg);box-shadow:inset 0 1px 0 var(--lz-spec);font-size:12px}
.lz-root .lz-stage-head{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.lz-root .lz-node{flex:0 0 auto;display:block;overflow:visible}
.lz-root .lz-node-halo{transform-origin:center;transform-box:fill-box}
.lz-root .lz-stage[data-status="running"] .lz-node-halo{animation:lz-pulse 1.4s ease-in-out infinite}
.lz-root .lz-link{flex:0 0 40px;align-self:center;display:block}
.lz-root .lz-stage-status{margin-left:auto;font-family:var(--lz-mono);font-size:11px;font-weight:700}
.lz-root .lz-exit{display:inline-flex;align-items:center;padding:2px 10px;border-radius:6px;font-family:var(--lz-mono);font-size:11px;font-weight:800;letter-spacing:.8px;border:1px solid}
.lz-root .lz-exit[data-exit="2"]{color:#fff;background:rgba(239,68,68,.9);border-color:#fca5a5;box-shadow:0 0 14px -4px rgba(239,68,68,.8)}
.lz-root .lz-exit[data-exit="0"]{color:#022c22;background:rgba(16,185,129,.95);border-color:#6ee7b7;box-shadow:0 0 14px -4px rgba(16,185,129,.8)}
.lz-root .lz-hook-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lz-root .lz-hook-row b{min-width:132px}
.lz-root .lz-handoff{display:grid;gap:10px;margin:4px 0 14px;padding:12px 16px;background:linear-gradient(135deg,rgba(139,92,246,.18) 0%,rgba(16,185,129,.1) 100%),rgba(13,20,36,.72);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid rgba(139,92,246,.45);border-radius:14px;box-shadow:inset 0 1px 0 var(--lz-spec),0 14px 32px -18px rgba(139,92,246,.6)}
.lz-root .lz-handoff-top,.lz-root .lz-handoff-actions,.lz-root .lz-handoff-chips{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lz-root .lz-handoff-title{font-size:13px;letter-spacing:.3px;color:var(--lz-text)}
.lz-root .lz-handoff-link{margin-left:auto;font-size:12px;color:#ddd6fe;text-decoration:underline}
.lz-root .lz-handoff-chip{cursor:pointer}
.lz-root .lz-handoff-chip[aria-pressed="true"]{outline:2px solid var(--lz-violet);outline-offset:1px}
.lz-root .lz-handoff-chip[data-confirmed="true"]{box-shadow:0 0 12px -3px rgba(239,68,68,.8)}
.lz-root .lz-handoff-btn{padding:4px 12px;border-radius:8px;border:1px solid var(--lz-line);background:rgba(7,11,20,.7);color:var(--lz-text);font-size:12px;font-weight:600;cursor:pointer}
.lz-root .lz-handoff-btn:hover{border-color:rgba(139,92,246,.7)}
.lz-root .lz-handoff-note{font-family:var(--lz-mono);font-size:11px;color:var(--lz-muted)}
.lz-root .lz-wake{display:flex;align-items:center;gap:10px;margin:4px 0 14px;padding:10px 16px;background:rgba(13,20,36,.72);border:1px solid rgba(139,92,246,.35);border-radius:12px;font-size:13px;color:var(--lz-text)}
.lz-root .lz-wake-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--lz-emerald);animation:lz-pulse 2.4s ease-in-out infinite}
@keyframes lz-pulse{0%,100%{opacity:.35;transform:scale(1)}50%{opacity:.9;transform:scale(1.25)}}
@media (max-width:900px){.lz-root .lz-security{grid-template-columns:1fr}.lz-root .lz-link{display:none}.lz-root .lz-stage{margin-bottom:8px}}
@media (prefers-reduced-motion:reduce){.lz-root .lz-stage[data-status="running"] .lz-node-halo,.lz-root .lz-wake-dot{animation:none}}
`;
function el(tag, attrs = {}, ...children) {
  return { tag, attrs, children };
}
function reactAttrName(name) {
  if (name === "class") return "className";
  if (/^(data|aria)-/.test(name)) return name;
  return name.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
}
const PALETTE = {
  slate950: "#070b14",
  slate700: "#1f2937",
  violet: "#8b5cf6",
  violetSoft: "#c4b5fd",
  emerald: "#10b981",
  emeraldSoft: "#6ee7b7",
  amber: "#f59e0b",
  crimson: "#ef4444",
  text: "#e5e7eb",
  muted: "#94a3b8"
};
const CREST_TITLE = "Lazarus Brand Crest";
const SHIELD = "M32 3 L57 11 V32 C57 46 46 56 32 61 C18 56 7 46 7 32 V11 Z";
const WING_L = "M30 24 C22 22 15 26 11 34 C17 31 22 32 26 36 C22 36 19 38 17 42 C23 40 27 41 30 46 Z";
const WING_R = "M34 24 C42 22 49 26 53 34 C47 31 42 32 38 36 C42 36 45 38 47 42 C41 40 37 41 34 46 Z";
function crestNode(size = 44, idPrefix = "lz-crest") {
  const bg = `${idPrefix}-bg`;
  const ring = `${idPrefix}-ring`;
  const bird = `${idPrefix}-bird`;
  return el(
    "svg",
    { viewBox: "0 0 64 64", width: size, height: size, role: "img", "aria-label": CREST_TITLE, "data-crest": "lazarus" },
    el("title", {}, CREST_TITLE),
    el(
      "defs",
      {},
      el("linearGradient", { id: bg, x1: 0, y1: 0, x2: 0, y2: 1 }, el("stop", { offset: 0, "stop-color": "#151d33" }), el("stop", { offset: 1, "stop-color": PALETTE.slate950 })),
      el("linearGradient", { id: ring, x1: 0, y1: 0, x2: 1, y2: 1 }, el("stop", { offset: 0, "stop-color": PALETTE.violet }), el("stop", { offset: 1, "stop-color": PALETTE.emerald })),
      el("linearGradient", { id: bird, x1: 0, y1: 0, x2: 0, y2: 1 }, el("stop", { offset: 0, "stop-color": PALETTE.violetSoft }), el("stop", { offset: 1, "stop-color": PALETTE.emerald }))
    ),
    el("path", { d: SHIELD, fill: `url(#${bg})`, stroke: `url(#${ring})`, "stroke-width": 2, "stroke-linejoin": "round" }),
    el("path", { d: "M32 6.5 L54 13.4 V32 C54 44 44.6 53 32 57.5", fill: "none", stroke: "#ffffff", "stroke-opacity": 0.1, "stroke-width": 1 }),
    el("path", { d: WING_L, fill: `url(#${bird})`, "fill-opacity": 0.92 }),
    el("path", { d: WING_R, fill: `url(#${bird})`, "fill-opacity": 0.92 }),
    el("path", { d: "M32 14 L35.2 22 L32 46 L28.8 22 Z", fill: PALETTE.text }),
    el("path", { d: "M32 46 L28 55 M32 46 L32 57 M32 46 L36 55", fill: "none", stroke: PALETTE.emerald, "stroke-width": 1.6, "stroke-linecap": "round" }),
    el("path", { d: "M17 42 H12 M47 42 H52 M20 33 H15 V29 M44 33 H49 V29", fill: "none", stroke: PALETTE.emeraldSoft, "stroke-width": 1, "stroke-linecap": "round", "stroke-linejoin": "round" }),
    el("circle", { cx: 12, cy: 42, r: 1.5, fill: PALETTE.emerald }),
    el("circle", { cx: 52, cy: 42, r: 1.5, fill: PALETTE.emerald }),
    el("circle", { cx: 15, cy: 29, r: 1.5, fill: PALETTE.violetSoft }),
    el("circle", { cx: 49, cy: 29, r: 1.5, fill: PALETTE.violetSoft }),
    el("circle", { cx: 32, cy: 19, r: 1.4, fill: PALETTE.slate950 })
  );
}
function scoreBand(score) {
  return score >= 90 ? "clear" : score >= 70 ? "warn" : "risk";
}
const BAND_COLOR = { clear: PALETTE.emerald, warn: PALETTE.amber, risk: PALETTE.crimson };
const GAUGE_SWEEP_DEG = 270;
const GAUGE_RADII = { after: 50, before: 38 };
const clampScore = (n) => Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
const fmt = (n) => String(Math.round(n * 100) / 100);
function arcDash(r, score) {
  const circumference = 2 * Math.PI * r;
  const length = circumference * (GAUGE_SWEEP_DEG / 360) * (clampScore(score) / 100);
  return { dash: `${fmt(length)} ${fmt(circumference)}`, length, circumference };
}
function gaugeNode(view, size = 168) {
  const before = clampScore(view.before);
  const after = view.after === null ? null : clampScore(view.after);
  const shown = after ?? before;
  const color = BAND_COLOR[scoreBand(shown)];
  const arc = (r, score, width, stroke, opacity, kind) => el("circle", {
    cx: 60,
    cy: 60,
    r,
    fill: "none",
    stroke,
    "stroke-width": width,
    "stroke-linecap": "round",
    "stroke-dasharray": arcDash(r, score).dash,
    "stroke-opacity": opacity,
    transform: "rotate(135 60 60)",
    "data-arc": kind
  });
  const track = (r, width) => el("circle", { cx: 60, cy: 60, r, fill: "none", stroke: PALETTE.slate700, "stroke-width": width, "stroke-linecap": "round", "stroke-dasharray": arcDash(r, 100).dash, "stroke-opacity": 0.7, transform: "rotate(135 60 60)" });
  const label = after === null ? `Security score: legacy risk ${fmt(before)} of 100, not resurrected yet` : `Security score: legacy risk ${fmt(before)} to resurrected ${fmt(after)} of 100${view.verified ? ", verified" : ", parity not proven"}`;
  return el(
    "svg",
    { viewBox: "0 0 120 120", width: size, height: size, role: "img", "aria-label": label, "data-gauge": "radial", "data-before": fmt(before), "data-after": after === null ? "none" : fmt(after) },
    el("title", {}, label),
    track(GAUGE_RADII.after, 9),
    track(GAUGE_RADII.before, 6),
    before > 0 ? arc(GAUGE_RADII.before, before, 6, BAND_COLOR[scoreBand(before)], 0.55, "before") : el("g", {}),
    after !== null && after > 0 ? arc(GAUGE_RADII.after, after, 9, BAND_COLOR[scoreBand(after)], 1, "after") : el("g", {}),
    el("text", { x: 60, y: 62, "text-anchor": "middle", "font-size": 26, "font-weight": 700, fill: color, class: "lz-gauge-num" }, fmt(shown)),
    el("text", { x: 60, y: 76, "text-anchor": "middle", "font-size": 7, fill: PALETTE.muted, class: "lz-gauge-cap" }, after === null ? "LEGACY RISK" : view.verified ? "VERIFIED" : "NOT PROVEN")
  );
}
const STATE_COLOR = { clear: PALETTE.emerald, warn: PALETTE.amber, risk: PALETTE.crimson };
const STATUS_COLOR = { pending: "#6b7280", running: PALETTE.violet, done: PALETTE.emerald, warn: PALETTE.amber, failed: PALETTE.crimson };
const SHIELD_24 = "M12 2 L21 5 V12 C21 17 17 21 12 22 C7 21 3 17 3 12 V5 Z";
function pillarIconNode(id, state) {
  const c = STATE_COLOR[state];
  const stroke = { fill: "none", stroke: c, "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" };
  const glyph = id === "memory-buffer" ? [el("path", { d: "M8 9.5 H16 M8 12.5 H16 M8 15.5 H13", ...stroke })] : id === "prototype-leaks" ? [el("path", { d: "M9 9 L12 12 L15 9 M12 12 V16", ...stroke }), el("circle", { cx: 9, cy: 9, r: 1.2, fill: c }), el("circle", { cx: 15, cy: 9, r: 1.2, fill: c }), el("circle", { cx: 12, cy: 16, r: 1.2, fill: c })] : id === "redos-eval" ? [el("path", { d: "M15.5 10.5 A3.8 3.8 0 1 0 15.8 14", ...stroke }), el("path", { d: "M15.8 8.2 V10.8 H13.2", ...stroke })] : [el("text", { x: 12, y: 15, "text-anchor": "middle", "font-size": 7.5, "font-weight": 700, fill: c, "font-family": "ui-monospace,Consolas,monospace" }, "01")];
  return el("svg", { viewBox: "0 0 24 24", width: 24, height: 24, "aria-hidden": "true", "data-pillar-icon": id }, el("path", { d: SHIELD_24, fill: c, "fill-opacity": 0.12, stroke: c, "stroke-width": 1.4, "stroke-linejoin": "round" }), ...glyph);
}
function stageNodeNode(index, status) {
  const c = STATUS_COLOR[status];
  const mark = status === "done" ? el("path", { d: "M9.5 14.5 L12.5 17.5 L18.5 10.5", fill: "none", stroke: c, "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" }) : status === "failed" ? el("path", { d: "M10 10 L18 18 M18 10 L10 18", fill: "none", stroke: c, "stroke-width": 2, "stroke-linecap": "round" }) : el("text", { x: 14, y: 18, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: c }, status === "warn" ? "!" : String(index + 1));
  return el(
    "svg",
    { viewBox: "0 0 28 28", width: 28, height: 28, class: "lz-node", "aria-hidden": "true", "data-node-status": status },
    el("circle", { cx: 14, cy: 14, r: 13, fill: c, "fill-opacity": status === "pending" ? 0.1 : 0.22, class: "lz-node-halo" }),
    el("circle", { cx: 14, cy: 14, r: 9.5, fill: "#070b14", stroke: c, "stroke-width": 1.6 }),
    mark
  );
}
function stageLinkNode(from) {
  const c = STATUS_COLOR[from];
  return el(
    "svg",
    { viewBox: "0 0 40 24", width: 40, height: 24, class: "lz-link", "aria-hidden": "true", "data-link-from": from },
    el("path", { d: "M3 12 H29", fill: "none", stroke: c, "stroke-width": 2, "stroke-linecap": "round", ...from === "done" ? {} : { "stroke-dasharray": "3 4" } }),
    el("path", { d: "M27 6 L36 12 L27 18 Z", fill: c, "fill-opacity": from === "pending" ? 0.5 : 1 })
  );
}
const DOT$1 = "·";
const ARROW = "→";
function renderNode(node, key) {
  if (typeof node === "string") return node;
  const props = { key };
  for (const [name, value] of Object.entries(node.attrs)) props[reactAttrName(name)] = value;
  return createElement(node.tag, props, ...node.children.map((c, i) => renderNode(c, i)));
}
function SvgView({ tree }) {
  return /* @__PURE__ */ jsx(Fragment, { children: renderNode(tree, 0) });
}
function ThemeStyle() {
  return /* @__PURE__ */ jsx("style", { "data-lazarus-theme": "v29", children: THEME_CSS });
}
function ThemeRoot({ children }) {
  return /* @__PURE__ */ jsxs("div", { className: "lz-root", children: [
    /* @__PURE__ */ jsx(ThemeStyle, {}),
    children
  ] });
}
function MissionHeader({ specimens }) {
  return /* @__PURE__ */ jsxs("header", { className: "lz-header", "data-testid": "mission-header", children: [
    /* @__PURE__ */ jsx("span", { className: "lz-crest", "data-testid": "brand-crest", children: /* @__PURE__ */ jsx(SvgView, { tree: crestNode(52) }) }),
    /* @__PURE__ */ jsxs("div", { className: "lz-brand", children: [
      /* @__PURE__ */ jsxs("div", { className: "lz-brand-name", children: [
        "Lazarus Kiro Crew ",
        DOT$1,
        " Mission Control"
      ] }),
      /* @__PURE__ */ jsx("div", { className: "lz-brand-sub", children: "Three agents resurrect legacy JavaScript. A fail-closed hook and a signed ledger prove it." })
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "lz-pills", "data-testid": "header-pills", children: [
      /* @__PURE__ */ jsxs("span", { className: "lz-pill", "data-tone": "violet", children: [
        /* @__PURE__ */ jsx("span", { className: "lz-dot" }),
        specimens,
        " Specimens"
      ] }),
      /* @__PURE__ */ jsx("span", { className: "lz-pill", "data-tone": "emerald", children: RULE_RANGE }),
      /* @__PURE__ */ jsx("span", { className: "lz-pill", "data-tone": "crimson", children: "Fail-Closed PreToolUse" }),
      /* @__PURE__ */ jsx("span", { className: "lz-pill", "data-tone": "emerald", children: "Ed25519 Signed" })
    ] })
  ] });
}
function RuleChip({ rule, tone }) {
  return /* @__PURE__ */ jsx("span", { className: "lz-chip", "data-tone": tone, "data-rule": rule, title: `${rule} ${RULE_META[rule].name}`, children: rule });
}
function SecurityPanel({ view }) {
  const gauge = gaugeNode({ before: view.beforeScore, after: view.afterScore, verified: view.mode === "verified" });
  const afterText = view.afterScore !== null ? String(view.afterScore) : view.mode === "unproven" ? "not proven" : "pending";
  return /* @__PURE__ */ jsxs("div", { "data-testid": "security-panel", "data-mode": view.mode, children: [
    /* @__PURE__ */ jsxs("div", { className: "lz-security", children: [
      /* @__PURE__ */ jsxs("div", { className: "lz-gauge-box", "data-testid": "security-gauge", children: [
        /* @__PURE__ */ jsx(SvgView, { tree: gauge }),
        /* @__PURE__ */ jsxs("div", { className: "lz-gauge-flow", children: [
          /* @__PURE__ */ jsxs("span", { children: [
            "Legacy Risk ",
            /* @__PURE__ */ jsx("b", { children: view.beforeScore })
          ] }),
          /* @__PURE__ */ jsx("span", { "aria-hidden": "true", children: ARROW }),
          /* @__PURE__ */ jsxs("span", { children: [
            "Resurrected Verified ",
            /* @__PURE__ */ jsx("b", { children: afterText })
          ] })
        ] })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "lz-shield", "data-testid": "shield-strip", children: view.pillars.map((p) => /* @__PURE__ */ jsxs("div", { className: "lz-pillar", "data-pillar": p.id, "data-state": p.state, "data-fixed": p.fixed ? "true" : "false", children: [
        /* @__PURE__ */ jsxs("div", { className: "lz-pillar-head", children: [
          /* @__PURE__ */ jsx(SvgView, { tree: pillarIconNode(p.id, p.state) }),
          /* @__PURE__ */ jsx("span", { children: p.label })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "lz-pillar-word", style: { color: STATE_COLOR[p.state] }, children: p.word }),
        /* @__PURE__ */ jsxs("div", { className: "lz-pillar-rules", children: [
          p.firing.map((r) => /* @__PURE__ */ jsx(RuleChip, { rule: r, tone: RULE_META[r].severity === "high" ? "risk" : "warn" }, r)),
          p.fixed && view.beforeRules.filter((r) => p.rules.includes(r)).map((r) => /* @__PURE__ */ jsx(RuleChip, { rule: r, tone: "clear" }, r))
        ] }),
        /* @__PURE__ */ jsx("div", { className: "lz-pillar-note", children: p.fixed ? "fixed by the verified rewrite" : p.firing.length > 0 ? "fires on this code" : p.rules.join(` ${DOT$1} `) })
      ] }, p.id)) })
    ] }),
    /* @__PURE__ */ jsxs("p", { className: "lz-fineprint", children: [
      "Local static heuristic over ",
      RULE_RANGE,
      ": 100 minus 25 per high, 12 per medium and 6 per low rule that fires. It is not a Studio metric.",
      view.mode === "legacy" && " Verify live to score the resurrected code.",
      view.mode === "unproven" && " Parity is not proven, so the strip keeps the legacy state."
    ] })
  ] });
}
function CodeView({ code, label, testId, marks }) {
  const lines = useMemo(() => highlightLines(code), [code]);
  const [copied, setCopied] = useState("");
  function copy() {
    const clip2 = globalThis.navigator?.clipboard;
    if (clip2 === void 0) {
      setCopied("Clipboard unavailable");
      return;
    }
    clip2.writeText(code).then(
      () => setCopied("Copied"),
      () => setCopied("Copy blocked")
    );
  }
  return /* @__PURE__ */ jsxs("div", { className: "lz-codebox", "data-testid": testId, children: [
    /* @__PURE__ */ jsxs("div", { className: "lz-codebar", children: [
      /* @__PURE__ */ jsx("span", { children: label }),
      copied !== "" && /* @__PURE__ */ jsx("span", { role: "status", children: copied }),
      /* @__PURE__ */ jsx("button", { type: "button", onClick: copy, "aria-label": `Copy ${label} code`, children: "Copy" })
    ] }),
    /* @__PURE__ */ jsx("pre", { className: "lz-code", tabIndex: 0, "aria-label": `${label} code`, children: lines.map((line, i) => /* @__PURE__ */ jsxs("span", { className: "lz-line", "data-mark": marks?.[i] ?? "same", children: [
      line.tokens.map((t, j) => {
        const cls = tokenClass(t.type);
        return cls === void 0 ? /* @__PURE__ */ jsx(Fragment, { children: t.text }, j) : /* @__PURE__ */ jsx("span", { className: cls, children: t.text }, j);
      }),
      i < lines.length - 1 ? "\n" : ""
    ] }, i)) })
  ] });
}
function CodeCompare({ before, after }) {
  const diff = useMemo(() => after === null ? null : diffLines(before, after), [before, after]);
  return /* @__PURE__ */ jsxs("div", { className: "lz-compare", "data-testid": "code-compare", children: [
    /* @__PURE__ */ jsx(CodeView, { code: before, label: "Before: legacy ES5", testId: "code-before", ...diff !== null && !diff.skipped ? { marks: diff.before } : {} }),
    after !== null ? /* @__PURE__ */ jsx(CodeView, { code: after, label: "After: resurrected ES2022", testId: "code-after", ...diff !== null && !diff.skipped ? { marks: diff.after } : {} }) : /* @__PURE__ */ jsxs("div", { className: "lz-codebox", "data-testid": "code-after-empty", children: [
      /* @__PURE__ */ jsx("div", { className: "lz-codebar", children: /* @__PURE__ */ jsx("span", { children: "After: resurrected ES2022" }) }),
      /* @__PURE__ */ jsx("p", { className: "lz-fineprint", style: { padding: "0 12px 12px" }, children: "Verify the specimen live to see the resurrected code here." })
    ] })
  ] });
}
const STATUS_TEXT = { pending: "pending", running: "running", done: "done", warn: "needs attention", failed: "failed" };
function HandoffTimeline({ stages }) {
  return /* @__PURE__ */ jsx("div", { className: "lz-timeline", "data-testid": "handoff", "aria-label": "Agent handoff", children: stages.map((st, i) => /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsxs("div", { className: "lz-stage", style: { borderColor: STATUS_COLOR[st.status] }, "data-stage": st.id, "data-status": st.status, children: [
      /* @__PURE__ */ jsxs("div", { className: "lz-stage-head", children: [
        /* @__PURE__ */ jsx(SvgView, { tree: stageNodeNode(i, st.status) }),
        /* @__PURE__ */ jsx("b", { children: st.label }),
        /* @__PURE__ */ jsx("span", { className: "lz-stage-status", style: { color: STATUS_COLOR[st.status] }, children: STATUS_TEXT[st.status] })
      ] }),
      /* @__PURE__ */ jsx("ul", { className: "space-y-0.5 text-muted", children: st.facts.map((f) => /* @__PURE__ */ jsx("li", { children: f }, f)) })
    ] }),
    i < stages.length - 1 && /* @__PURE__ */ jsx(SvgView, { tree: stageLinkNode(st.status) })
  ] }, st.id)) });
}
function ExitBadge({ exit }) {
  return /* @__PURE__ */ jsxs("span", { className: "lz-exit", "data-exit": String(exit), children: [
    "EXIT ",
    exit,
    " ",
    DOT$1,
    " ",
    exit === 2 ? "BLOCKED" : "ALLOWED"
  ] });
}
function RuleChips({ reasons }) {
  const ids = ruleIdsIn(reasons.join(" "));
  return /* @__PURE__ */ jsx(Fragment$1, { children: ids.map((r) => /* @__PURE__ */ jsx(RuleChip, { rule: r, tone: RULE_META[r].severity === "high" ? "risk" : "warn" }, r)) });
}
function HookResultRow({ testId, label, side: side2 }) {
  return /* @__PURE__ */ jsxs("div", { className: "lz-hook-row", "data-testid": testId, "data-exit": String(side2.exit), children: [
    /* @__PURE__ */ jsx("b", { children: label }),
    /* @__PURE__ */ jsx(ExitBadge, { exit: side2.exit }),
    /* @__PURE__ */ jsx(RuleChips, { reasons: side2.reasons }),
    /* @__PURE__ */ jsx("span", { className: "font-mono text-muted", title: "What the hook prints", children: side2.line })
  ] });
}
const MEMORY_LIMITS = { maxNotes: 20, maxNoteChars: 200 };
const DEFAULT_MEMORY = { minBranchCoveragePct: 80, blockDeprecatedBufferCtor: true, blockDynamicEval: true, preserveBitwiseInt32Ops: true, notes: [] };
const isRecord$1 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const flag = (v, fallback) => typeof v === "boolean" ? v : fallback;
const normalizeNote = (text) => text.replace(/\s+/g, " ").trim();
const sameNote = (a, b) => a.toLowerCase() === b.toLowerCase();
function parseThreshold(raw) {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  return Number.isFinite(n) ? Math.round(n) : void 0;
}
function readMemory(v) {
  if (!isRecord$1(v)) return DEFAULT_MEMORY;
  const threshold = parseThreshold(v["minBranchCoveragePct"]);
  const notes = [];
  if (Array.isArray(v["notes"])) {
    for (const raw of v["notes"]) {
      if (typeof raw !== "string") continue;
      const note = normalizeNote(raw);
      if (note === "" || note.length > MEMORY_LIMITS.maxNoteChars || notes.some((n) => sameNote(n, note))) continue;
      if (notes.length < MEMORY_LIMITS.maxNotes) notes.push(note);
    }
  }
  return {
    minBranchCoveragePct: threshold !== void 0 && threshold >= 0 && threshold <= 100 ? threshold : DEFAULT_MEMORY.minBranchCoveragePct,
    blockDeprecatedBufferCtor: flag(v["blockDeprecatedBufferCtor"], DEFAULT_MEMORY.blockDeprecatedBufferCtor),
    blockDynamicEval: flag(v["blockDynamicEval"], DEFAULT_MEMORY.blockDynamicEval),
    preserveBitwiseInt32Ops: flag(v["preserveBitwiseInt32Ops"], DEFAULT_MEMORY.preserveBitwiseInt32Ops),
    notes
  };
}
function setThreshold(memory, raw) {
  const n = parseThreshold(raw);
  if (n === void 0) return { ok: false, error: "The minimum branch coverage must be a number from 0 to 100." };
  if (n < 0 || n > 100) return { ok: false, error: `The minimum branch coverage must be from 0 to 100, not ${n}.` };
  return { ok: true, memory: { ...memory, minBranchCoveragePct: n } };
}
function setFlag(memory, key, on) {
  return { ...memory, [key]: on };
}
function checkNote(memory, text, skip) {
  const note = normalizeNote(text);
  if (note === "") return { error: "A rule note cannot be empty." };
  if (note.length > MEMORY_LIMITS.maxNoteChars) return { error: `A rule note is at most ${MEMORY_LIMITS.maxNoteChars} characters (this one has ${note.length}).` };
  if (memory.notes.some((n, i) => i !== skip && sameNote(n, note))) return { error: "That rule note already exists." };
  return { note };
}
function addNote(memory, text) {
  if (memory.notes.length >= MEMORY_LIMITS.maxNotes) return { ok: false, error: `Crew Memory holds at most ${MEMORY_LIMITS.maxNotes} rule notes.` };
  const checked = checkNote(memory, text, -1);
  return "error" in checked ? { ok: false, error: checked.error } : { ok: true, memory: { ...memory, notes: [...memory.notes, checked.note] } };
}
function editNote(memory, index, text) {
  if (!Number.isInteger(index) || index < 0 || index >= memory.notes.length) return { ok: false, error: "That rule note does not exist." };
  const checked = checkNote(memory, text, index);
  return "error" in checked ? { ok: false, error: checked.error } : { ok: true, memory: { ...memory, notes: memory.notes.map((n, i) => i === index ? checked.note : n) } };
}
function deleteNote(memory, index) {
  if (!Number.isInteger(index) || index < 0 || index >= memory.notes.length) return { ok: false, error: "That rule note does not exist." };
  return { ok: true, memory: { ...memory, notes: memory.notes.filter((_, i) => i !== index) } };
}
function memoryHookEnv(memory) {
  return JSON.stringify({ blockDeprecatedBufferCtor: memory.blockDeprecatedBufferCtor, blockDynamicEval: memory.blockDynamicEval });
}
function usesInt32Ops(code) {
  return new RegExp("<<|>>|(?<![|&])[|&^](?![|&])|~").test(blank(code, false));
}
function evaluateWithMemory(policy, memory, run) {
  const base = evaluatePolicy(policy, run);
  const { report } = run;
  if (!report.success) return base;
  const reasons = [...base.reasons];
  const notes = [...base.notes];
  const cov = report.branchCoverage;
  if (cov !== void 0) {
    if (cov.hit * 100 < memory.minBranchCoveragePct * cov.total) {
      reasons.push(`branch coverage ${cov.hit}/${cov.total} (${cov.percentage}%) is below the Crew Memory minimum of ${memory.minBranchCoveragePct}%`);
    }
  } else if (memory.minBranchCoveragePct > 0) {
    notes.push("branch coverage: n/a (the Studio measured none for this specimen)");
  }
  if (memory.blockDeprecatedBufferCtor) {
    const hit = findDeprecatedBuffer(report.modernCode)[0];
    if (hit !== void 0) reasons.push(`LAZ011 new Buffer(...) is still in the resurrected code (line ${hit.line})`);
  }
  const redos = findRedos(report.modernCode)[0];
  if (redos !== void 0) reasons.push(`LAZ013 catastrophic nested-quantifier regex is still in the resurrected code (line ${redos.line})`);
  if (memory.preserveBitwiseInt32Ops && usesInt32Ops(run.legacyCode) && !usesInt32Ops(report.modernCode)) {
    reasons.push("Crew Memory preserves bitwise int32 operations, but the resurrected code has none");
  }
  const pass = reasons.length === 0;
  return { pass, reasons, notes, label: pass ? "Policy Gate: PASS" : `Policy Gate: BLOCKED (${reasons.join("; ")})` };
}
const SPECIMENS = [
  {
    id: "stringHash32",
    label: "stringHash32",
    name: "stringHash32",
    code: "var h = 0; for (var i = 0; i < text.length; i++) { h = (h * 31 + text.charCodeAt(i)) | 0; } h;",
    note: "32-bit string hash: the | 0 truncation rule must be rolled back because the loop depends on int32 wrap-around."
  },
  {
    id: "legacy-int-halve",
    label: "legacy-int-halve",
    name: "legacy-int-halve",
    code: "var half = (n / 2) | 0; half;",
    note: "ES5 integer halving: (n / 2) | 0 truncates toward zero and maps -0 to 0."
  },
  {
    id: "legacyReadConfigCb",
    label: "legacyReadConfigCb",
    name: "legacyReadConfigCb",
    code: 'function parsePort(raw, cb) {\n  var text = String(raw).trim();\n  if (text.indexOf("port=") === 0) text = text.slice(5);\n  var port = parseInt(text, 10);\n  if (isNaN(port)) return cb(new TypeError("Port must be a number: " + JSON.stringify(raw)));\n  if (port < 1 || port > 65535) return cb(new RangeError("Port out of range: " + port));\n  cb(null, port);\n}\n\nfunction legacyReadConfigCb(text, cb) {\n  if (typeof text !== "string") return cb(new TypeError("Config must be a string"));\n  parsePort(text, function (err, port) {\n    if (err) return cb(err);\n    var config = { port: port, secure: port === 443 || port === 8443, source: "legacy-ini" };\n    setTimeout(function () {\n      cb(null, config);\n    }, 0);\n  });\n}\n\nmodule.exports = legacyReadConfigCb;',
    schema: { text: "string" },
    note: "Node.js error-first callback (cb(err, config)) becomes async/await; both the resolved and the rejected settlements are fuzzed. The mutation audit and the Naive AI trap apply to synchronous specimens only."
  },
  {
    id: "legacySubclassMeter",
    label: "legacySubclassMeter",
    name: "legacySubclassMeter",
    code: '// ES5 inheritance meter: Object.create + Parent.call + scope-safe constructor, arguments and apply\nfunction Meter(unit) {\n  if (!(this instanceof Meter)) return new Meter(unit);\n  this.unit = unit;\n  this.readings = [];\n}\nMeter.prototype.record = function () {\n  var values = Array.prototype.slice.call(arguments);\n  for (var i = 0; i < values.length; i++) {\n    this.readings.push(values[i]);\n  }\n  return this;\n};\nMeter.prototype.total = function () {\n  var sum = 0;\n  for (var i = 0; i < this.readings.length; i++) {\n    sum += this.readings[i];\n  }\n  return sum;\n};\nfunction ScaledMeter(unit, factor) {\n  if (!(this instanceof ScaledMeter)) return new ScaledMeter(unit, factor);\n  Meter.call(this, unit);\n  this.factor = factor;\n}\nScaledMeter.prototype = Object.create(Meter.prototype);\nScaledMeter.prototype.constructor = ScaledMeter;\nScaledMeter.prototype.scaled = function () {\n  return this.total() * this.factor;\n};\nfunction peak() {\n  return Math.max.apply(null, Array.prototype.slice.call(arguments));\n}\nvar meter = new ScaledMeter("kWh", factor);\nmeter.record(a, b, a + b);\npeak(meter.scaled(), meter.total(), a);',
    schema: { factor: "integer", a: "integer", b: "integer" },
    note: "ES5 prototype inheritance (Object.create, Parent.call) and arguments.apply: the idiom lifter rewrites them to a class, rest parameters and spread, and the fuzzer proves exact Object.is parity."
  },
  {
    id: "legacyPromiseChain",
    label: "legacyPromiseChain",
    name: "legacyPromiseChain",
    code: '// Legacy Promise chain (ES2015 era): load a level, format it, and recover from a range error with .catch\nfunction loadLevel(raw) {\n  return new Promise(function (resolve, reject) {\n    var level = parseInt(raw, 10);\n    if (isNaN(level)) reject(new TypeError("Level must be a number: " + raw));\n    else if (level < 0 || level > 100) reject(new RangeError("Level out of range: " + level));\n    else setTimeout(function () { resolve(level); }, 0);\n  });\n}\n\nfunction legacyPromiseChain(text) {\n  if (typeof text !== "string") return Promise.reject(new TypeError("Level must be a string"));\n  return loadLevel(text)\n    .then(function (level) {\n      return { level: level, band: level >= 50 ? "high" : "low" };\n    })\n    .catch(function (err) {\n      if (err instanceof RangeError) return { level: 100, band: "clamped" };\n      throw err;\n    });\n}\n\nmodule.exports = legacyPromiseChain;',
    schema: { text: "string" },
    note: "A .then().catch() Promise chain becomes async/await with try/catch; both the resolved and the rejected settlements are fuzzed. The mutation audit, the Naive AI trap and Performance Parity apply to synchronous specimens only."
  },
  {
    id: "legacyLeakyMutator",
    label: "legacyLeakyMutator",
    name: "legacyLeakyMutator",
    code: "// ES5 reducer: leaks its accumulator onto the global object and mutates the array it was given\nfunction legacyLeakyMutator(list, factor) {\n  total = 0;\n  if (!Array.isArray(list)) return total;\n  for (var i = 0; i < list.length; i++) {\n    list[i] = list[i] * factor;\n    total = total + list[i];\n  }\n  return total;\n}\n\nmodule.exports = legacyLeakyMutator;",
    schema: { list: "json", factor: "integer" },
    note: "ES5 purity trap: total = 0 leaks onto the global object (a ReferenceError in strict ES2022) and the loop mutates the array it was given. Lazarus declares the variable with let (global-leak-fix) and proves Object.is parity, zero global leaks, untouched prototypes and identical input state. The Naive AI strict-mode rewrite throws."
  },
  {
    id: "legacyUnsafeMerge",
    label: "legacyUnsafeMerge",
    name: "legacyUnsafeMerge",
    code: '// ES5 deep merge: copies every key of source onto target and recurses into nested objects\nfunction legacyUnsafeMerge(target, source) {\n  if (Array.isArray(target) || Array.isArray(source)) {\n    return source;\n  }\n  for (var key in source) {\n    if (typeof source[key] === "object" && source[key] !== null) {\n      if (typeof target[key] !== "object" || target[key] === null) {\n        target[key] = {};\n      }\n      legacyUnsafeMerge(target[key], source[key]);\n    } else {\n      target[key] = source[key];\n    }\n  }\n  return target;\n}\n\nmodule.exports = legacyUnsafeMerge;',
    schema: { target: "json", source: "json" },
    note: "ES5 prototype-pollution trap (LAZ009): the key-copy loop writes __proto__ and constructor onto its target, so a JSON.parse payload reaches Object.prototype. Lazarus adds the proto-pollution-guard (skip inherited keys and those three names) and proves Object.is parity."
  },
  {
    id: "legacyFrankensteinEngine",
    label: "legacyFrankensteinEngine",
    name: "legacyFrankensteinEngine",
    code: '// ES5 pricing ledger: hoisted vars, 32-bit truncation, a leaked accumulator, an unguarded metadata copy\n/**\n * Prices one ledger line and folds a metadata record into the receipt.\n * @param {number} qty units sold (negative for a refund)\n * @param {number} rate unit price in cents\n * @param {string|number} tag customer tag or discount code\n * @param {Object} meta extra metadata copied onto the receipt\n * @returns {number} the receipt total in cents, truncated to 32 bits\n */\nfunction legacyFrankensteinEngine(qty, rate, tag, meta) {\n  ledgerTotal = 0;\n  var bonus = 0;\n  if (typeof tag === "string") {\n    try {\n      bonus = JSON.parse(tag) | 0;\n    } catch (e) {\n      bonus = tag.length;\n    }\n  } else if (typeof tag === "number") {\n    bonus = tag > 0 ? 3 : 4;\n  } else {\n    bonus = 5;\n  }\n  var copy = {};\n  var keys = 0;\n  if (typeof meta === "object" && meta !== null) {\n    for (var key in meta) {\n      copy[key] = meta[key];\n      keys = keys + 1;\n    }\n  }\n  var step = 0;\n  for (var i = 0; i < 3; i++) {\n    step = (qty * rate + bonus * (i + keys)) | 0;\n    ledgerTotal = (ledgerTotal + step) | 0;\n  }\n  var tier;\n  switch (step % 3) {\n    case 0:\n      tier = 1;\n      break;\n    case 1:\n      tier = 2;\n      break;\n    default:\n      tier = 3;\n  }\n  var total = (ledgerTotal * tier + keys + i) | 0;\n  return qty < 0 ? 0 - total : total;\n}\n\nmodule.exports = legacyFrankensteinEngine;',
    schema: { qty: "integer", rate: "integer", tag: "json", meta: "json" },
    note: "V21 Frankenstein Boss Fight: one pricing ledger with every single-file pillar at once. The | 0 truncation rule is rolled back (the 32-bit wrap-around is real), the leaked accumulator (LAZ008) gets a let declaration, the unguarded for..in metadata copy (LAZ009) gets the proto-pollution-guard, and the JSDoc tags and typeof guards feed the Type Alchemist V2. Expect Branches Proven and Types Inferred badges."
  },
  {
    id: "legacyBufferPacket",
    label: "legacyBufferPacket",
    name: "legacyBufferPacket",
    code: '// ES5 binary packet encoder (Node.js 0.10 era): [type][length hi][length lo][payload...][checksum]\n/**\n * Encodes one message as a hex packet followed by its 32-bit checksum.\n * @param {number} type message type (only the low byte is sent)\n * @param {string} text payload, sent as UTF-8\n * @param {number} seed checksum seed\n * @returns {string} the packet as hex, a colon and the unsigned 32-bit checksum\n */\nfunction legacyBufferPacket(type, text, seed) {\n  var payload = new Buffer(text, "utf8");\n  var packet = new Buffer(payload.length + 4);\n  var sum = seed | 0;\n  packet[0] = type & 0xff;\n  packet[1] = (payload.length >> 8) & 0xff;\n  packet[2] = payload.length & 0xff;\n  for (var i = 0; i < payload.length; i++) {\n    packet[3 + i] = payload[i];\n    sum = ((sum << 5) - sum + payload[i]) | 0;\n  }\n  packet[packet.length - 1] = (sum + text.length) & 0xff;\n  return packet.toString("hex") + ":" + (sum >>> 0);\n}\n\nmodule.exports = legacyBufferPacket;',
    schema: { type: "integer", text: "string", seed: "integer" },
    note: "V22 Buffer CVE Exorcist (LAZ011): new Buffer(size) hands out uninitialized memory and new Buffer(text) guesses its argument type (DEP0005). Lazarus rewrites them to Buffer.alloc and Buffer.from and proves Object.is parity of the hex packet and its 32-bit checksum. Crew Memory blocks the legacy code at the PreToolUse hook."
  },
  {
    id: "legacyRedosValidator",
    label: "legacyRedosValidator",
    name: "legacyRedosValidator",
    code: '// ES5 token and tag validator (CMS plugin era): slug tokens and comma-separated tags, checked with the house regex\n/**\n * Checks a token and a comma-separated tag list against the house slug format.\n * @param {string} token slug such as "release2024" (letters and digits, at most 32 characters)\n * @param {string} tags comma-separated tags such as "alpha, beta"\n * @returns {string} "valid" or "invalid" for the token, the number of valid tags, and those tags lower-cased and joined by a pipe\n */\nfunction legacyRedosValidator(token, tags) {\n  var TOKEN_RE = /^([a-z0-9]+)+$/i;\n  var label = "invalid";\n  var kept = [];\n  var parts = String(tags).split(",");\n  for (var i = 0; i < parts.length; i++) {\n    var tag = parts[i].trim();\n    if (tag.length > 0 && tag.length <= 32 && TOKEN_RE.test(tag)) {\n      kept.push(tag.toLowerCase());\n    }\n  }\n  if (token.length <= 32 && TOKEN_RE.test(token)) {\n    label = "valid";\n  }\n  return label + ":" + kept.length + ":" + kept.join("|");\n}\n\nmodule.exports = legacyRedosValidator;',
    schema: { token: "string", tags: "string" },
    note: "V24 ReDoS CVE Exorcist (LAZ013, RegexDenialOfService, CWE-1333): the house regex /^([a-z0-9]+)+$/i nests one quantifier inside another, so a failing 30-character token needs billions of backtracking steps. The PreToolUse hook blocks the legacy code with exit 2. Lazarus rewrites it to the linear /^([a-z0-9]+)$/i, proves Object.is parity and shows the fixed regex answering in under 5 ms; the hook then exits 0."
  }
];
const STUDIO_URL = "https://lazarus-yf0a.onrender.com";
const HANDOFF_SOURCE = "lazarus-studio";
const MAX_PARAM_CHARS = 256;
const MAX_RULES = RULE_IDS.length;
const SPECIMEN_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const PARITY_RE = /^(\d{1,3})(?:\.(\d{1,2}))?%?$/;
function param(params, key) {
  const raw = params.get(key);
  if (raw === null) return null;
  const value = raw.trim();
  return value.length > MAX_PARAM_CHARS ? "" : value;
}
function parseParity(raw) {
  const m = PARITY_RE.exec(raw);
  if (m === null) return null;
  const value = Number(`${m[1]}${m[2] !== void 0 ? `.${m[2]}` : ""}`);
  return value >= 0 && value <= 100 ? `${value}%` : null;
}
function parseRules(raw) {
  const named = new Set(
    raw.split(",", MAX_RULES * 2).map((t) => t.trim().toUpperCase()).filter((t) => RULE_IDS.includes(t))
  );
  return RULE_IDS.filter((r) => named.has(r));
}
function parseHandoff(search) {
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
    rules: rulesRaw === null ? [] : parseRules(rulesRaw)
  };
}
function findSpecimen(id) {
  if (id === null) return void 0;
  const wanted = id.toLowerCase();
  return SPECIMENS.find((s) => s.id.toLowerCase() === wanted);
}
function runHandoffGate(code, flagged) {
  const verdict = evaluateGate({ tool_name: EXPORT_TOOL, tool_input: { path: EXPORT_PATH, content: code } }, { event: "PreToolUse" });
  const text = verdict.reasons.join(" ");
  return { side: side(verdict, void 0), confirmed: flagged.filter((r) => text.includes(r)) };
}
function HandoffBanner({ handoff, code, onDismiss }) {
  const [gate, setGate] = useState(null);
  const [active, setActive] = useState(null);
  const chips = handoff.rules.map((rule) => {
    const confirmed = gate?.confirmed.includes(rule) === true;
    return createElement(
      "button",
      {
        key: rule,
        type: "button",
        className: "lz-chip lz-handoff-chip",
        "data-rule": rule,
        "data-tone": confirmed ? "risk" : "warn",
        "data-confirmed": String(confirmed),
        "aria-pressed": active === rule,
        title: `${rule} ${RULE_META[rule].name}`,
        onClick: () => setActive(active === rule ? null : rule)
      },
      rule
    );
  });
  const activeMeta = active === null ? null : RULE_META[active];
  return createElement(
    "section",
    { id: "studioHandoffBanner", className: "lz-handoff", "data-testid": "studio-handoff", "aria-label": "Live handoff from Lazarus Studio" },
    createElement(
      "div",
      { className: "lz-handoff-top" },
      createElement("b", { className: "lz-handoff-title" }, "Live Handoff from Lazarus Studio"),
      handoff.specimen !== null && createElement("span", { className: "lz-pill", "data-tone": "violet", "data-testid": "handoff-specimen" }, handoff.specimen),
      handoff.specimenRejected && createElement("span", { className: "lz-pill", "data-tone": "crimson", "data-testid": "handoff-specimen-rejected" }, "specimen name rejected"),
      handoff.parity !== null && createElement("span", { className: "lz-pill", "data-tone": "emerald", "data-testid": "handoff-parity" }, `${handoff.parity} parity`),
      createElement("span", { className: "lz-handoff-chips", "data-testid": "handoff-rules" }, chips),
      createElement("a", { className: "lz-handoff-link", href: STUDIO_URL, rel: "noopener noreferrer", "data-testid": "handoff-return" }, "← Return to Lazarus Studio")
    ),
    createElement(
      "div",
      { className: "lz-handoff-actions" },
      createElement("button", { type: "button", className: "lz-handoff-btn", "data-testid": "handoff-run-gate", onClick: () => setGate(runHandoffGate(code, handoff.rules)) }, "Run PreToolUse Gate for This Specimen"),
      createElement("button", { type: "button", className: "lz-handoff-btn", "data-testid": "handoff-dismiss", onClick: onDismiss }, "Dismiss"),
      activeMeta !== null && active !== null && createElement("span", { className: "lz-handoff-note", "data-testid": "handoff-rule-note" }, `${active} ${activeMeta.name} (${activeMeta.severity} severity, ${activeMeta.pillar})`)
    ),
    gate !== null && createElement(
      "div",
      { className: "lz-hook-row", "data-testid": "handoff-gate-result", "data-exit": String(gate.side.exit) },
      createElement("span", { className: "lz-exit", "data-exit": String(gate.side.exit) }, `EXIT ${gate.side.exit} · ${gate.side.exit === 2 ? "BLOCKED" : "ALLOWED"}`),
      createElement("span", { className: "font-mono text-muted", "data-testid": "handoff-gate-line" }, gate.side.line),
      handoff.rules.length > 0 && createElement("span", { className: "text-muted", "data-testid": "handoff-gate-confirmed" }, `${gate.confirmed.length} of ${handoff.rules.length} flagged rules confirmed by the gate`)
    )
  );
}
function WakeBanner() {
  const waking = useSyncExternalStore(subscribeWaking, isWaking, isWaking);
  if (!waking) return null;
  return createElement(
    "div",
    { className: "lz-wake", role: "status", "aria-live": "polite", "data-wake": "true" },
    createElement("span", { className: "lz-wake-dot", "aria-hidden": "true" }),
    createElement("span", null, WAKE_MESSAGE)
  );
}
const APP = "lazarus-crew";
const CONFIG_PATH = `/api/apps/${APP}/config`;
const CRON_NAME = "nightly-legacy-audit";
const CRON_EXPR = "0 3 * * 1-5";
const AGENTS = [
  { name: "lazarus-archaeologist", role: "Scans legacy CommonJS / ES5, maps require('./...') graphs, flags | 0 and prototype risks." },
  { name: "lazarus-necromancer", role: "Modernizes to ES2022 + strict TypeScript; accepts only tsc --strict: 0 errors; rolls back on counterexamples." },
  { name: "lazarus-exorcist", role: "Enforces exact Object.is parity (-0, NaN, 32-bit overflow) and mutation kill strength before PR export." }
];
const SKILLS = [
  { name: "resurrect-repo", triggers: "resurrect, legacy, commonjs, es5, modernize" },
  { name: "prove-parity-and-mutants", triggers: "parity, mutation, exorcist, fuzz, tsc" }
];
const DEFAULT_CONFIG = { lazarusStudioUrl: DEFAULT_STUDIO_URL, targetLegacyDir: "./src", policy: DEFAULT_POLICY, memory: DEFAULT_MEMORY };
const LEDGER_KEY = "lazarus-crew:audit-ledger:v1";
function loadLedger() {
  try {
    const text = globalThis.localStorage?.getItem(LEDGER_KEY);
    return text === null || text === void 0 ? [] : readLedger(JSON.parse(text));
  } catch {
    return [];
  }
}
function storeLedger(entries) {
  try {
    if (entries.length === 0) globalThis.localStorage?.removeItem(LEDGER_KEY);
    else globalThis.localStorage?.setItem(LEDGER_KEY, JSON.stringify(entries));
  } catch {
  }
}
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const errorText = (err) => err instanceof Error ? err.message : String(err);
function readConfig(data) {
  const src = isRecord(data) && isRecord(data["config"]) ? data["config"] : data;
  if (!isRecord(src)) return DEFAULT_CONFIG;
  return {
    lazarusStudioUrl: typeof src["lazarusStudioUrl"] === "string" && src["lazarusStudioUrl"] !== "" ? src["lazarusStudioUrl"] : DEFAULT_CONFIG.lazarusStudioUrl,
    targetLegacyDir: typeof src["targetLegacyDir"] === "string" && src["targetLegacyDir"] !== "" ? src["targetLegacyDir"] : DEFAULT_CONFIG.targetLegacyDir,
    policy: readPolicy(src["policy"]),
    memory: readMemory(src["memory"])
  };
}
function readCron(data) {
  const list = Array.isArray(data) ? data : isRecord(data) ? Object.values(data).find(Array.isArray) ?? [] : [];
  const job = list.find((j) => isRecord(j) && typeof j["name"] === "string" && j["name"].includes(CRON_NAME));
  if (!isRecord(job)) return { found: false, paused: true, schedule: CRON_EXPR };
  const paused = job["enabled"] === false || job["paused"] === true || job["status"] === "paused";
  const next = job["next_run"] ?? job["nextRun"];
  const message = job["message"] ?? job["prompt"];
  return { found: true, paused, schedule: typeof job["cron_expr"] === "string" ? job["cron_expr"] : CRON_EXPR, ...typeof next === "string" ? { nextRun: next } : {}, ...typeof message === "string" && message !== "" ? { message } : {} };
}
const IDLE = { state: "idle" };
const STEP_LABEL = { scan: "Scanning (POST /api/scan)", resurrect: "Resurrecting + fuzzing (POST /api/resurrect)", audit: "Mutation audit (POST /api/mutation-audit)", done: "Done" };
function LazarusCrewPage() {
  const api = useAppApi();
  const info = useAppInfo();
  const notify = useNotify();
  const launch = useChatLauncher();
  const [status, setStatus] = useState({ state: "loading" });
  const [cron, setCron] = useState({ state: "loading" });
  const [health, setHealth] = useState(null);
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [draft, setDraft] = useState(DEFAULT_CONFIG);
  const [configNote, setConfigNote] = useState("");
  const [notifications, setNotifications] = useState(0);
  const [sessionEvents, setSessionEvents] = useState(0);
  const [handoff] = useState(() => typeof window === "undefined" ? null : parseHandoff(window.location.search));
  const [handoffShown, setHandoffShown] = useState(true);
  const firstSpecimen = findSpecimen(handoff?.specimen ?? null) ?? SPECIMENS[0];
  const [name, setName] = useState(firstSpecimen?.name ?? "");
  const [code, setCode] = useState(firstSpecimen?.code ?? "");
  const [step, setStep] = useState(null);
  const [schema, setSchema] = useState(firstSpecimen?.schema);
  const [report, setReport] = useState(null);
  const [verifyError, setVerifyError] = useState("");
  const [naive, setNaive] = useState(IDLE);
  const [cert, setCert] = useState(IDLE);
  const [tamper, setTamper] = useState(IDLE);
  const [perf, setPerf] = useState(IDLE);
  const [started, setStarted] = useState(false);
  const [reached, setReached] = useState(null);
  const [sarifOpen, setSarifOpen] = useState(false);
  const [sarifSource, setSarifSource] = useState("specimen");
  const [sarif, setSarif] = useState(IDLE);
  const [gate, setGate] = useState(null);
  const [policyNote, setPolicyNote] = useState("");
  const [memoryNote, setMemoryNote] = useState("");
  const [hookTested, setHookTested] = useState(false);
  const [ledger, setLedger] = useState(loadLedger);
  const [ledgerNote, setLedgerNote] = useState("");
  const [ledgerIntact, setLedgerIntact] = useState(true);
  const ledgerRef = useRef(ledger);
  const sarifLatest = useRef(sarif);
  sarifLatest.current = sarif;
  const sarifCodeRef = useRef(null);
  const policyRef = useRef(config.policy);
  policyRef.current = config.policy;
  const memoryRef = useRef(config.memory);
  memoryRef.current = config.memory;
  const nightlyRef = useRef(void 0);
  nightlyRef.current = cron.state === "ok" ? cron.value.message : void 0;
  useEffect(() => {
    let live = true;
    void verifyLedger(ledger).then((v) => live && setLedgerIntact(v.intact));
    return () => {
      live = false;
    };
  }, [ledger]);
  const sarifRef = useRef(null);
  const abortRef = useRef(null);
  const extrasRef = useRef(null);
  useAppEvents("notification", () => setNotifications((n) => n + 1));
  useAppEvents("slots", () => setSessionEvents((n) => n + 1));
  const apiRef = useRef(api);
  apiRef.current = api;
  const healthSeq = useRef(0);
  const warmRef = useRef(null);
  const refreshHealth = useCallback((url) => {
    const mine = ++healthSeq.current;
    setHealth(null);
    warmRef.current?.abort();
    const warm = new AbortController();
    warmRef.current = warm;
    void warmUpStudio(url, { signal: warm.signal }).then(() => {
      if (mine !== healthSeq.current) return;
      void checkStudio(url).then((h) => {
        if (mine === healthSeq.current) setHealth(h);
      });
    });
  }, []);
  useEffect(() => {
    let live = true;
    const client = apiRef.current;
    client.get("/api/status").then(
      (v) => live && setStatus({ state: "ok", value: isRecord(v) ? v : {} }),
      (e) => live && setStatus({ state: "error", error: errorText(e) })
    );
    client.get("/api/crons").then(
      (v) => live && setCron({ state: "ok", value: readCron(v) }),
      (e) => live && setCron({ state: "error", error: errorText(e) })
    );
    client.get(CONFIG_PATH).then(
      (v) => {
        if (!live) return;
        const c = readConfig(v);
        setConfig(c);
        setDraft(c);
        refreshHealth(c.lazarusStudioUrl);
      },
      () => live && refreshHealth(DEFAULT_CONFIG.lazarusStudioUrl)
    );
    return () => {
      live = false;
      healthSeq.current++;
      warmRef.current?.abort();
      abortRef.current?.abort();
      extrasRef.current?.abort();
      sarifRef.current?.abort();
    };
  }, [refreshHealth]);
  async function persistConfig(next) {
    await apiRef.current.put(CONFIG_PATH, next);
  }
  async function saveConfig() {
    let url;
    try {
      url = normalizeStudioUrl(draft.lazarusStudioUrl);
    } catch (err) {
      setConfigNote(errorText(err));
      return;
    }
    const dir = draft.targetLegacyDir.trim() || "./src";
    if (dir.startsWith("/") || /^[A-Za-z]:/.test(dir) || dir.split(/[\\/]/).includes("..")) {
      setConfigNote("targetLegacyDir must be a relative path inside the project (no .. segments).");
      return;
    }
    const next = { lazarusStudioUrl: url, targetLegacyDir: dir, policy: config.policy, memory: config.memory };
    try {
      await persistConfig(next);
      setConfig(next);
      setDraft(next);
      setConfigNote("Saved.");
      notify("Lazarus Crew settings saved");
      refreshHealth(url);
    } catch (err) {
      setConfigNote("Could not save: " + errorText(err));
    }
  }
  function pickSpecimen(id) {
    const s = SPECIMENS.find((x) => x.id === id);
    if (!s) return;
    setName(s.name);
    setCode(s.code);
    setSchema(s.schema);
    resetResults();
  }
  function resetResults() {
    extrasRef.current?.abort();
    setReport(null);
    setVerifyError("");
    setNaive(IDLE);
    setPerf(IDLE);
    setCert(IDLE);
    setTamper(IDLE);
    setStarted(false);
    setReached(null);
    setGate(null);
    setHookTested(false);
  }
  async function runExtras(r, url) {
    extrasRef.current?.abort();
    const ctl = new AbortController();
    extrasRef.current = ctl;
    const specimen = { name, code, ...schema !== void 0 ? { schema } : {} };
    const live = () => !ctl.signal.aborted;
    let perfFinal = IDLE;
    let certFinal = IDLE;
    if (r.asyncCallback === true) setNaive({ state: "skipped", reason: "Error-first callback specimen: the Naive AI comparison covers synchronous specimens." });
    else {
      setNaive({ state: "running" });
      try {
        const value = await compareNaive(url, specimen, { signal: ctl.signal });
        if (live()) setNaive({ state: "ok", value });
      } catch (err) {
        if (live()) setNaive({ state: "error", error: errorText(err) });
      }
    }
    if (r.asyncCallback === true) setPerf({ state: "skipped", reason: "Error-first callback and Promise-chain specimens settle asynchronously: Performance Parity covers synchronous specimens." });
    else {
      setPerf({ state: "running" });
      try {
        const value = await perfParity(url, { legacyCode: code, modernCode: r.modernCode, ...isFlatSchema(r.schema) ? { schema: r.schema } : {} }, { signal: ctl.signal });
        perfFinal = { state: "ok", value };
        if (live()) setPerf(perfFinal);
      } catch (err) {
        if (live()) setPerf({ state: "error", error: errorText(err) });
      }
    }
    if (r.certificate === void 0) {
      if (live()) setCert({ state: "skipped", reason: "This Studio sent no Ed25519 signature (it predates Lazarus V13), so the certificate cannot be verified." });
      certFinal = { state: "skipped", reason: "unsigned" };
      if (live()) await finishRun(r, certFinal, perfFinal);
      return;
    }
    if (live()) setCert({ state: "running" });
    try {
      const value = await verifyCertificate(url, { signature: r.certificate, resurrectedCode: r.modernCode, legacyCode: code }, { signal: ctl.signal });
      certFinal = { state: "ok", value };
      if (live()) setCert(certFinal);
    } catch (err) {
      certFinal = { state: "error", error: errorText(err) };
      if (live()) setCert(certFinal);
    }
    if (live()) await finishRun(r, certFinal, perfFinal);
  }
  async function runTamper() {
    if (report === null || report.certificate === void 0) return;
    const ctl = new AbortController();
    extrasRef.current?.abort();
    extrasRef.current = ctl;
    setTamper({ state: "running" });
    try {
      const value = await testTamper(config.lazarusStudioUrl, report.certificate, report.modernCode, { signal: ctl.signal });
      if (!ctl.signal.aborted) setTamper({ state: "ok", value });
    } catch (err) {
      if (!ctl.signal.aborted) setTamper({ state: "error", error: errorText(err) });
    }
  }
  async function finishRun(r, certFinal, perfFinal) {
    const verdict = evaluateWithMemory(policyRef.current, memoryRef.current, { report: r, legacyCode: code, nightlyPrompt: nightlyRef.current });
    setGate(verdict);
    const audit = sarifLatest.current;
    const sarifFindings = audit.state === "ok" && audit.value.source.kind === "code" && sarifCodeRef.current === code ? audit.value.total : null;
    const specimenId = SPECIMENS.find((s) => s.code === code)?.id ?? `custom:${name.trim() || "specimen"}`;
    try {
      const fields = buildLedgerEntry({ now: /* @__PURE__ */ new Date(), specimenId, report: r, cert: certFinal, perf: perfFinal, sarifFindings, gate: verdict });
      const next = await appendLedger(ledgerRef.current, fields);
      ledgerRef.current = next;
      setLedger(next);
      storeLedger(next);
      setLedgerNote("");
    } catch (err) {
      setLedgerNote("Ledger entry not written: " + errorText(err));
    }
  }
  async function savePolicy(key, on) {
    const policy = { ...config.policy, [key]: on };
    const next = { ...config, policy };
    setConfig(next);
    setDraft((d) => ({ ...d, policy }));
    try {
      await persistConfig(next);
      setPolicyNote("Saved with the app settings.");
    } catch (err) {
      setPolicyNote("Applied for this session only, could not save: " + errorText(err));
    }
  }
  async function saveMemory(memory) {
    const next = { ...config, memory };
    setConfig(next);
    setDraft((d) => ({ ...d, memory }));
    try {
      await persistConfig(next);
      setMemoryNote("Saved with the app settings.");
    } catch (err) {
      setMemoryNote("Applied for this session only, could not save: " + errorText(err));
    }
  }
  function changeMemory(result) {
    if (!result.ok) {
      setMemoryNote(result.error);
      return false;
    }
    void saveMemory(result.memory);
    return true;
  }
  function exportLedger() {
    const url = URL.createObjectURL(new Blob([ledgerJson(ledgerRef.current)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = LEDGER_FILE;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4e3);
  }
  function clearLedger() {
    ledgerRef.current = [];
    setLedger([]);
    storeLedger([]);
    setLedgerNote("Ledger cleared.");
  }
  function dispatch(agent) {
    if (code.trim() === "") {
      setVerifyError("Paste a legacy snippet or pick a built-in specimen first.");
      return;
    }
    const message = agent === "lazarus-archaeologist" ? `Scan this legacy specimen "${name || "specimen"}" for risky patterns (| 0, prototypes, var, require) and suggest a fuzz schema, then hand it to lazarus-necromancer:

\`\`\`js
${code}
\`\`\`` : `Resurrect this legacy specimen "${name || "specimen"}" with Lazarus (resurrect-repo skill). Prove exact Object.is parity and report tsc --strict:

\`\`\`js
${code}
\`\`\``;
    launch({ agent, message });
  }
  async function verify() {
    abortRef.current?.abort();
    const ctl = new AbortController();
    abortRef.current = ctl;
    resetResults();
    setStarted(true);
    try {
      const r = await verifySpecimen(
        config.lazarusStudioUrl,
        { name, code, ...schema !== void 0 ? { schema } : {} },
        {
          signal: ctl.signal,
          onStep: (s) => {
            setStep(s);
            setReached(s);
          }
        }
      );
      if (ctl.signal.aborted) return;
      setReport(r);
      notify(r.success ? `Parity proven for ${r.name}` : `Parity NOT proven for ${r.name}`);
      if (r.success) void runExtras(r, config.lazarusStudioUrl);
      else void finishRun(r, { state: "skipped", reason: "parity not proven, nothing was signed" }, IDLE);
    } catch (err) {
      if (ctl.signal.aborted && !(err instanceof StudioError && err.kind === "timeout")) return;
      setVerifyError(errorText(err));
    } finally {
      if (abortRef.current === ctl) {
        abortRef.current = null;
        setStep(null);
      }
    }
  }
  async function runSarif() {
    sarifRef.current?.abort();
    const ctl = new AbortController();
    sarifRef.current = ctl;
    setSarif({ state: "running" });
    sarifCodeRef.current = sarifSource === "specimen" ? code : null;
    try {
      const value = await auditSarif(config.lazarusStudioUrl, sarifSource === "specimen" ? { code } : { example: sarifSource }, { signal: ctl.signal });
      if (!ctl.signal.aborted) setSarif({ state: "ok", value });
    } catch (err) {
      if (!ctl.signal.aborted) setSarif({ state: "error", error: errorText(err) });
    }
  }
  const shield = useMemo(() => shieldOf({ legacyCode: code, report }), [code, report]);
  const busy = step !== null;
  const stages = handoffOf({ started, busy, reached, error: verifyError, report, naive, perf, cert, tamper, policy: gate ?? void 0 });
  const link = studioLabLink(config.lazarusStudioUrl, { name, code });
  const statusValue = status.state === "loading" ? "..." : status.state === "error" ? "Unavailable" : "Online";
  const statusDetail = status.state === "ok" ? [typeof status.value["version"] === "string" ? `v${status.value["version"]}` : "", typeof status.value["provider"] === "string" ? status.value["provider"] : ""].filter(Boolean).join(" · ") : status.state === "error" ? status.error : "";
  const cronValue = cron.state === "loading" ? "..." : cron.state === "error" ? "Unavailable" : !cron.value.found ? "Not registered" : cron.value.paused ? "Paused" : "Active";
  const engineValue = health === null ? "Checking..." : health.state === "online" ? "Connected" : health.state === "reachable-no-cors" ? "Reachable" : "Offline";
  return /* @__PURE__ */ jsxs(Fragment$1, { children: [
    /* @__PURE__ */ jsx(PageHeader, { title: "Lazarus Resurrection Crew", subtitle: `Legacy ES5 / CommonJS → ES2022 + strict TypeScript with exact Object.is parity · ${info.name} v${info.version}` }),
    /* @__PURE__ */ jsx("div", { className: "px-6 pb-8 overflow-y-auto flex-1 min-h-0", children: /* @__PURE__ */ jsxs(ThemeRoot, { children: [
      /* @__PURE__ */ jsx(WakeBanner, {}),
      handoff !== null && handoffShown && /* @__PURE__ */ jsx(HandoffBanner, { handoff, code, onDismiss: () => setHandoffShown(false) }),
      /* @__PURE__ */ jsx(MissionHeader, { specimens: SPECIMENS.length }),
      /* @__PURE__ */ jsxs("div", { className: "grid gap-3.5 grid-cols-[repeat(auto-fit,minmax(180px,1fr))] mb-6", children: [
        /* @__PURE__ */ jsx(StatCard, { label: "Crew status", value: statusValue, accent: status.state === "ok" }),
        /* @__PURE__ */ jsx(StatCard, { label: "Nightly legacy audit", value: cronValue, accent: cron.state === "ok" && cron.value.found && !cron.value.paused }),
        /* @__PURE__ */ jsx(StatCard, { label: "Lazarus Engine", value: engineValue, accent: health?.state === "online" }),
        /* @__PURE__ */ jsx(StatCard, { label: "Notifications · session events", value: `${notifications} · ${sessionEvents}` })
      ] }),
      /* @__PURE__ */ jsxs("p", { className: "text-xs text-muted mb-6", children: [
        statusDetail ? `Crew: ${statusDetail}. ` : "",
        health?.state === "online" && `Engine: ${health.service} at ${config.lazarusStudioUrl} answered in ${health.ms} ms. `,
        health?.state === "reachable-no-cors" && `Engine: ${config.lazarusStudioUrl} answered, but it sends no CORS headers, so the browser blocks live verification from this page. Dispatch to an agent or open the specimen in the Studio instead. `,
        health?.state === "offline" && `Engine: ${health.error} `
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsxs(CardTitle, { children: [
          /* @__PURE__ */ jsx(Zap, { size: 16, className: "inline mr-2" }),
          "Quick Legacy Resurrection Launcher"
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center mb-3", children: [
          SPECIMENS.map((s) => /* @__PURE__ */ jsx(Btn, { onClick: () => pickSpecimen(s.id), title: s.note, disabled: busy, children: s.label }, s.id)),
          /* @__PURE__ */ jsx(Input, { value: name, onChange: (e) => setName(e.target.value), placeholder: "Specimen name", "aria-label": "Specimen name" })
        ] }),
        /* @__PURE__ */ jsx(
          "textarea",
          {
            value: code,
            onChange: (e) => {
              setCode(e.target.value);
              setSchema(void 0);
              resetResults();
            },
            spellCheck: false,
            rows: 6,
            "aria-label": "Legacy JavaScript",
            placeholder: "Paste a legacy ES5 / CommonJS snippet, e.g. var half = (n / 2) | 0; half;",
            className: "w-full font-mono text-xs rounded-md border border-border bg-transparent p-3 mb-3"
          }
        ),
        /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
          /* @__PURE__ */ jsxs(Btn, { onClick: () => dispatch("lazarus-archaeologist"), disabled: busy, children: [
            /* @__PURE__ */ jsx(Send, { size: 14, className: "inline mr-1" }),
            "Dispatch to Archaeologist"
          ] }),
          /* @__PURE__ */ jsxs(Btn, { onClick: () => dispatch("lazarus-necromancer"), disabled: busy, children: [
            /* @__PURE__ */ jsx(Send, { size: 14, className: "inline mr-1" }),
            "Dispatch to Necromancer"
          ] }),
          /* @__PURE__ */ jsxs(Btn, { onClick: () => void verify(), disabled: busy || code.trim() === "", children: [
            /* @__PURE__ */ jsx(ShieldCheck, { size: 14, className: "inline mr-1" }),
            "Verify live on Lazarus Studio"
          ] }),
          busy && /* @__PURE__ */ jsx(Btn, { onClick: () => abortRef.current?.abort(), children: "Cancel" }),
          link !== void 0 && /* @__PURE__ */ jsx("a", { href: link, target: "_blank", rel: "noopener noreferrer", className: "text-xs underline", children: "Open in Lazarus Studio" })
        ] }),
        busy && step !== null && /* @__PURE__ */ jsxs("p", { className: "text-xs text-muted mt-3", role: "status", children: [
          /* @__PURE__ */ jsx(Activity, { size: 12, className: "inline mr-1" }),
          STEP_LABEL[step],
          "..."
        ] }),
        verifyError !== "" && /* @__PURE__ */ jsx("p", { className: "text-xs mt-3", role: "alert", style: { color: "#ef4444" }, children: verifyError }),
        started && /* @__PURE__ */ jsx(HandoffBar, { stages }),
        report !== null && gate !== null && /* @__PURE__ */ jsx(PolicyBadge, { gate }),
        report !== null && /* @__PURE__ */ jsx(VerifyResult, { report, naive, perf, cert, tamper, onTamper: () => void runTamper() })
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsxs(CardTitle, { children: [
          /* @__PURE__ */ jsx(ShieldCheck, { size: 16, className: "inline mr-2" }),
          "Security Score and 4-Pillar Shield"
        ] }),
        /* @__PURE__ */ jsx(SecurityPanel, { view: shield })
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsx(CardTitle, { children: "Specimen Code: Before / After" }),
        /* @__PURE__ */ jsx(CodeCompare, { before: code, after: report !== null && report.modernCode !== "" ? report.modernCode : null })
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsx(CardTitle, { children: /* @__PURE__ */ jsxs(Btn, { onClick: () => setSarifOpen((o) => !o), "aria-expanded": sarifOpen, "aria-controls": "sarif-panel", children: [
          sarifOpen ? /* @__PURE__ */ jsx(ChevronDown, { size: 14, className: "inline mr-1" }) : /* @__PURE__ */ jsx(ChevronRight, { size: 14, className: "inline mr-1" }),
          "SARIF 2.1.0 Risk Audit"
        ] }) }),
        sarifOpen && /* @__PURE__ */ jsx(SarifPanel, { id: "sarif-panel", source: sarifSource, onSource: setSarifSource, audit: sarif, onRun: () => void runSarif() })
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsxs(CardTitle, { children: [
          /* @__PURE__ */ jsx(ShieldCheck, { size: 16, className: "inline mr-2" }),
          "Crew Guardrail Policies"
        ] }),
        /* @__PURE__ */ jsx(PolicyPanel, { policy: config.policy, onChange: (key, on) => void savePolicy(key, on), note: policyNote }),
        /* @__PURE__ */ jsx(
          HookGateTester,
          {
            hasReport: report !== null,
            certPending: cert.state === "idle" || cert.state === "running",
            result: hookTested && report !== null ? simulateHookGate({ legacyCode: code, report, cert, policy: config.policy, memory: config.memory }) : null,
            onTest: () => setHookTested(true)
          }
        )
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsx(CardTitle, { children: "Crew Memory (Cross-Session Rules)" }),
        /* @__PURE__ */ jsx(
          MemoryPanel,
          {
            memory: config.memory,
            note: memoryNote,
            onThreshold: (raw) => changeMemory(setThreshold(config.memory, raw)),
            onFlag: (key, on) => void saveMemory(setFlag(config.memory, key, on)),
            onAdd: (text) => changeMemory(addNote(config.memory, text)),
            onEdit: (index, text) => changeMemory(editNote(config.memory, index, text)),
            onDelete: (index) => changeMemory(deleteNote(config.memory, index))
          }
        )
      ] }),
      /* @__PURE__ */ jsxs(Card, { className: CARD_CLASS, children: [
        /* @__PURE__ */ jsx(CardTitle, { children: "Signed Verification Audit Ledger" }),
        /* @__PURE__ */ jsx(LedgerPanel, { entries: ledger, intact: ledgerIntact, note: ledgerNote, onExport: exportLedger, onClear: clearLedger })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "grid gap-3.5 grid-cols-[repeat(auto-fit,minmax(320px,1fr))]", children: [
        /* @__PURE__ */ jsxs(Card, { className: CARD_PLAIN, children: [
          /* @__PURE__ */ jsx(CardTitle, { children: "Crew roster" }),
          /* @__PURE__ */ jsx("ul", { className: "text-sm space-y-2 mb-4", children: AGENTS.map((a) => /* @__PURE__ */ jsxs("li", { children: [
            /* @__PURE__ */ jsx(Badge, { children: a.name }),
            " ",
            /* @__PURE__ */ jsx("span", { className: "text-muted", children: a.role })
          ] }, a.name)) }),
          /* @__PURE__ */ jsx(CardTitle, { children: "Skills" }),
          /* @__PURE__ */ jsx("ul", { className: "text-sm space-y-2", children: SKILLS.map((s) => /* @__PURE__ */ jsxs("li", { children: [
            /* @__PURE__ */ jsx(Badge, { children: s.name }),
            " ",
            /* @__PURE__ */ jsxs("span", { className: "text-muted", children: [
              "triggers: ",
              s.triggers
            ] })
          ] }, s.name)) })
        ] }),
        /* @__PURE__ */ jsxs(Card, { className: CARD_PLAIN, children: [
          /* @__PURE__ */ jsxs(CardTitle, { children: [
            /* @__PURE__ */ jsx(CalendarClock, { size: 16, className: "inline mr-2" }),
            "Nightly legacy audit"
          ] }),
          cron.state === "error" ? /* @__PURE__ */ jsx(EmptyState, { title: "Cron list unavailable", description: cron.error }) : /* @__PURE__ */ jsxs("div", { className: "text-sm space-y-2 mb-4", children: [
            /* @__PURE__ */ jsxs("div", { children: [
              /* @__PURE__ */ jsx(Badge, { children: CRON_NAME }),
              " ",
              /* @__PURE__ */ jsx(Badge, { children: cron.state === "ok" ? cron.value.schedule : CRON_EXPR }),
              " ",
              /* @__PURE__ */ jsx(Badge, { children: cron.state === "ok" && cron.value.found && !cron.value.paused ? "active" : "paused" })
            ] }),
            /* @__PURE__ */ jsxs("p", { className: "text-muted", children: [
              "Weekdays at 03:00, run by lazarus-archaeologist. Read-only: it reports risky files and never changes code. It ships paused; resume it in Crew's cron list once the settings below are right.",
              cron.state === "ok" && cron.value.nextRun ? ` Next run: ${cron.value.nextRun}.` : ""
            ] })
          ] }),
          /* @__PURE__ */ jsx(CardTitle, { children: "Settings" }),
          /* @__PURE__ */ jsxs("div", { className: "space-y-2 text-sm", children: [
            /* @__PURE__ */ jsxs("label", { className: "block", children: [
              /* @__PURE__ */ jsx("span", { className: "text-muted text-xs", children: "Lazarus Studio URL" }),
              /* @__PURE__ */ jsx(Input, { value: draft.lazarusStudioUrl, onChange: (e) => setDraft({ ...draft, lazarusStudioUrl: e.target.value }), "aria-label": "Lazarus Studio URL" })
            ] }),
            /* @__PURE__ */ jsxs("label", { className: "block", children: [
              /* @__PURE__ */ jsx("span", { className: "text-muted text-xs", children: "Target legacy folder" }),
              /* @__PURE__ */ jsx(Input, { value: draft.targetLegacyDir, onChange: (e) => setDraft({ ...draft, targetLegacyDir: e.target.value }), "aria-label": "Target legacy folder" })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "flex gap-2 items-center", children: [
              /* @__PURE__ */ jsx(Btn, { onClick: () => void saveConfig(), children: "Save settings" }),
              configNote !== "" && /* @__PURE__ */ jsx("span", { className: "text-xs text-muted", children: configNote })
            ] })
          ] })
        ] })
      ] })
    ] }) })
  ] });
}
const V21_NA = "The Studio sent no V21 metric for this run (async and multi-export specimens, or a Studio older than Lazarus V21).";
const RED = { color: "#ef4444" };
const GREEN = { color: "#10b981" };
const DOT = "·";
function NaiveTrap({ naive }) {
  if (naive.state === "idle") return null;
  if (naive.state === "running") return /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "Naive AI trap (POST /api/compare-naive)..." });
  if (naive.state === "skipped") return /* @__PURE__ */ jsx("p", { className: "text-muted text-xs", children: naive.reason });
  if (naive.state === "error") return /* @__PURE__ */ jsxs("p", { className: "text-xs", style: RED, children: [
    "Naive AI comparison unavailable: ",
    naive.error
  ] });
  const n = naive.value;
  return /* @__PURE__ */ jsxs("div", { className: "text-xs space-y-1", "data-testid": "naive-trap", children: [
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2", children: [
      /* @__PURE__ */ jsx(Badge, { children: n.trap ? "NAIVE AI TRAP CAUGHT" : "No trap over the fuzzed domain" }),
      /* @__PURE__ */ jsxs(Badge, { children: [
        n.totalRuns,
        " exact Object.is runs"
      ] }),
      n.rewrites.map((w) => /* @__PURE__ */ jsx(Badge, { title: w.why, children: w.rule }, w.rule))
    ] }),
    n.trap ? /* @__PURE__ */ jsxs("div", { style: RED, children: [
      /* @__PURE__ */ jsxs("div", { children: [
        "Counterexample: ",
        n.counterexample.input
      ] }),
      /* @__PURE__ */ jsxs("div", { children: [
        "Legacy: ",
        n.counterexample.legacyOutput,
        " ",
        DOT,
        " Naive AI: ",
        n.counterexample.naiveOutput,
        " ",
        DOT,
        " Lazarus keeps the legacy result"
      ] }),
      n.counterexample.reason !== "" && /* @__PURE__ */ jsx("div", { children: n.counterexample.reason })
    ] }) : /* @__PURE__ */ jsx("p", { className: "text-muted", children: n.note })
  ] });
}
function PerfParityBlock({ perf }) {
  if (perf.state === "idle") return null;
  if (perf.state === "running") return /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "Performance Parity (POST /api/perf-parity)..." });
  if (perf.state === "skipped") return /* @__PURE__ */ jsxs("p", { className: "text-muted text-xs", children: [
    "Performance Parity not run: ",
    perf.reason
  ] });
  if (perf.state === "error") return /* @__PURE__ */ jsxs("p", { className: "text-xs", style: RED, children: [
    "Performance Parity unavailable: ",
    perf.error
  ] });
  const p = perf.value;
  if (p.skipped) return /* @__PURE__ */ jsxs("p", { className: "text-muted text-xs", children: [
    "Performance Parity skipped by the Studio: ",
    p.reason
  ] });
  return /* @__PURE__ */ jsx("div", { className: "text-xs space-y-1", "data-testid": "perf-parity", children: /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2", children: [
    /* @__PURE__ */ jsxs(Badge, { title: "legacy time / resurrected time per call; above 1 the resurrected code is faster", children: [
      "Perf Parity: ",
      perfLabel(p)
    ] }),
    /* @__PURE__ */ jsxs(Badge, { children: [
      "verdict: ",
      p.verdict
    ] }),
    /* @__PURE__ */ jsxs(Badge, { children: [
      "ratio ",
      p.ratio.toFixed(2),
      " ",
      DOT,
      " legacy median ",
      p.legacyMedianUs,
      "µs ",
      DOT,
      " resurrected median ",
      p.resurrectedMedianUs,
      "µs"
    ] })
  ] }) });
}
function HandoffBar({ stages }) {
  return /* @__PURE__ */ jsx(HandoffTimeline, { stages });
}
const SEVERITY_COLOR = { high: "#ef4444", medium: "#f59e0b", info: "#8b5cf6" };
function downloadSarif(audit) {
  const url = URL.createObjectURL(new Blob([sarifFileText(audit.sarif)], { type: "application/sarif+json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = SARIF_FILE;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4e3);
}
function FindingRow({ f }) {
  const [open, setOpen] = useState(false);
  return /* @__PURE__ */ jsxs("li", { children: [
    /* @__PURE__ */ jsxs(Btn, { onClick: () => setOpen((o) => !o), "aria-expanded": open, title: f.message, children: [
      f.uri,
      ":",
      f.line,
      " ",
      f.message
    ] }),
    open && /* @__PURE__ */ jsxs("div", { className: "text-xs mt-1 ml-2", children: [
      /* @__PURE__ */ jsx("pre", { className: "font-mono overflow-auto rounded-md border border-border p-2", children: f.snippet.lines.map((l, i) => `${String(f.snippet.startLine + i).padStart(4, " ")}  ${l}`).join("\n") }),
      /* @__PURE__ */ jsxs("p", { style: { color: "#10b981" }, children: [
        "Fix: ",
        f.fix
      ] })
    ] })
  ] });
}
function SarifPanel({ id, source, onSource, audit, onRun }) {
  const a = audit.state === "ok" ? audit.value : void 0;
  return /* @__PURE__ */ jsxs("div", { id, className: "text-sm space-y-3", "data-testid": "sarif-panel", children: [
    /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "Static audit (POST /api/audit-sarif): the Studio parses the code, it never runs it. Rules LAZ001 to LAZ007." }),
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
      /* @__PURE__ */ jsxs("select", { value: source, onChange: (e) => onSource(e.target.value), "aria-label": "What to audit", className: "text-xs rounded-md border border-border bg-transparent p-2", children: [
        /* @__PURE__ */ jsx("option", { value: "specimen", children: "Active specimen" }),
        SARIF_EXAMPLES.map((ex) => /* @__PURE__ */ jsxs("option", { value: ex, children: [
          "Example repo: ",
          ex
        ] }, ex))
      ] }),
      /* @__PURE__ */ jsx(Btn, { onClick: onRun, disabled: audit.state === "running", children: "Run SARIF Audit" }),
      /* @__PURE__ */ jsxs(Btn, { onClick: () => a !== void 0 && downloadSarif(a), disabled: a === void 0, children: [
        /* @__PURE__ */ jsx(Download, { size: 14, className: "inline mr-1" }),
        "Download .sarif"
      ] })
    ] }),
    audit.state === "running" && /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "Auditing..." }),
    audit.state === "error" && /* @__PURE__ */ jsxs("p", { className: "text-xs", style: RED, children: [
      "SARIF audit unavailable: ",
      audit.error
    ] }),
    a !== void 0 && /* @__PURE__ */ jsxs("div", { className: "space-y-2", role: "status", children: [
      /* @__PURE__ */ jsxs("p", { className: "text-xs", children: [
        a.source.name,
        ": ",
        a.total,
        " finding",
        a.total === 1 ? "" : "s",
        " (",
        a.totals.high,
        " high, ",
        a.totals.medium,
        " medium, ",
        a.totals.info,
        " info) ",
        DOT,
        " ",
        a.files,
        " file",
        a.files === 1 ? "" : "s",
        " ",
        DOT,
        " migration readiness ",
        a.readiness,
        "/100 (grade ",
        a.grade,
        ")"
      ] }),
      /* @__PURE__ */ jsx("div", { className: "flex flex-wrap gap-2", children: a.byRule.map((r) => /* @__PURE__ */ jsxs(Badge, { title: r.title, children: [
        r.id,
        " ",
        DOT,
        " ",
        r.count
      ] }, r.id)) }),
      a.total === 0 && /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "No risky patterns found." }),
      groupFindings(a.findings).map((g) => /* @__PURE__ */ jsxs("div", { "data-severity": g.severity, children: [
        /* @__PURE__ */ jsxs("h4", { className: "text-xs font-bold", style: { color: SEVERITY_COLOR[g.severity] }, children: [
          g.label,
          " (",
          g.count,
          ")"
        ] }),
        g.rules.map((r) => /* @__PURE__ */ jsxs("div", { className: "ml-2 mb-2", children: [
          /* @__PURE__ */ jsxs("div", { className: "text-xs text-muted", children: [
            r.ruleId,
            " ",
            DOT,
            " ",
            r.ruleName,
            " (",
            r.findings.length,
            ")"
          ] }),
          /* @__PURE__ */ jsx("ul", { className: "space-y-1", children: r.findings.map((f) => /* @__PURE__ */ jsx(FindingRow, { f }, `${f.uri}:${f.line}:${f.ruleId}`)) })
        ] }, r.ruleId))
      ] }, g.severity))
    ] })
  ] });
}
function Signature({ report, cert, tamper, onTamper }) {
  if (cert.state === "idle") return null;
  const signed = report.certificate !== void 0;
  return /* @__PURE__ */ jsxs("div", { className: "text-xs space-y-1", "data-testid": "signature", children: [
    cert.state === "running" && /* @__PURE__ */ jsx("p", { className: "text-muted", children: "Ed25519 certificate verification (POST /api/verify-certificate)..." }),
    cert.state === "skipped" && /* @__PURE__ */ jsxs("p", { className: "text-muted", children: [
      "UNSIGNED: ",
      cert.reason
    ] }),
    cert.state === "error" && /* @__PURE__ */ jsxs("p", { style: RED, children: [
      "Certificate verification unavailable: ",
      cert.error
    ] }),
    cert.state === "ok" && /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
      /* @__PURE__ */ jsx(Badge, { title: cert.value.reason, children: cert.value.valid ? `Ed25519 Signed ${DOT} VERIFIED` : "TAMPER DETECTED (Digest / Signature Mismatch)" }),
      /* @__PURE__ */ jsxs(Badge, { children: [
        "key ",
        cert.value.keyId
      ] })
    ] }),
    signed && cert.state !== "running" && cert.state !== "skipped" && /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
      /* @__PURE__ */ jsx(Btn, { onClick: onTamper, disabled: tamper.state === "running", children: "Test 1-Byte Tamper" }),
      tamper.state === "running" && /* @__PURE__ */ jsx("span", { className: "text-muted", children: "Verifying the intact and the tampered copy..." }),
      tamper.state === "error" && /* @__PURE__ */ jsxs("span", { style: RED, children: [
        "Tamper test unavailable: ",
        tamper.error
      ] }),
      tamper.state === "ok" && /* @__PURE__ */ jsx("span", { style: tamper.value.detected ? GREEN : RED, children: tamper.value.detected ? `Intact copy VERIFIED ${DOT} one changed character: TAMPER DETECTED (expected ${tamper.value.tampered.expectedDigest.slice(0, 12)}, got ${tamper.value.tampered.actualDigest.slice(0, 12)})` : tamper.value.intact.valid ? "The tampered copy was NOT rejected by the Studio." : "The intact copy did not verify, so the tamper test proves nothing." })
    ] })
  ] });
}
function VerifyResult({
  report,
  naive,
  perf,
  cert,
  tamper,
  onTamper
}) {
  const m = report.mutation;
  const tc = report.typecheck;
  return /* @__PURE__ */ jsxs("div", { className: "mt-4 text-sm space-y-2", role: "status", children: [
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2", children: [
      /* @__PURE__ */ jsx(Badge, { children: report.success ? "100% PARITY PROVEN (exact Object.is)" : "PARITY NOT PROVEN" }),
      /* @__PURE__ */ jsxs(Badge, { children: [
        report.fuzzRuns,
        " fuzz runs · ",
        report.attempts,
        " attempt",
        report.attempts === 1 ? "" : "s"
      ] }),
      /* @__PURE__ */ jsx(Badge, { children: m.ran ? `${m.killed}/${m.total} mutants killed (${m.killRatePercent}%)` : "mutation audit not run" }),
      /* @__PURE__ */ jsx(Badge, { children: tc === void 0 ? "tsc --strict: not reported" : `tsc --strict: ${tc.errorCount} error${tc.errorCount === 1 ? "" : "s"}` })
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2", "data-testid": "v21-badges", children: [
      /* @__PURE__ */ jsx(Badge, { title: report.branchCoverage === void 0 ? V21_NA : "Every if/else arm, ternary arm, short-circuit operand, loop body, switch case and catch clause of the resurrected code, counted in the Studio sandbox during the fuzz run.", children: branchesProvenText(report.branchCoverage) }),
      /* @__PURE__ */ jsx(Badge, { title: report.typeInference === void 0 ? V21_NA : `${report.typeInference.jsdocTagsUsed} JSDoc tag(s) and ${report.typeInference.typeofGuardsUsed} typeof guard(s) mined from the legacy code; ${report.typeInference.anyCount} explicit any.`, children: typesInferredText(report.typeInference) })
    ] }),
    report.counterexample !== void 0 && /* @__PURE__ */ jsxs("p", { style: { color: "#ef4444" }, children: [
      "Counterexample: ",
      report.counterexample
    ] }),
    m.ran && !m.baselineVerified && /* @__PURE__ */ jsx("p", { style: { color: "#ef4444" }, children: "Audit baseline not verified: the unmutated code already differed, so no mutant was judged." }),
    m.ran && m.survived > 0 && /* @__PURE__ */ jsxs("p", { className: "text-muted", children: [
      m.survived,
      " mutant(s) survived: each one is a finding to explain or a reason to widen the fuzz schema."
    ] }),
    !m.ran && /* @__PURE__ */ jsx("p", { className: "text-muted", children: m.reason }),
    /* @__PURE__ */ jsx(NaiveTrap, { naive }),
    /* @__PURE__ */ jsx(PerfParityBlock, { perf }),
    /* @__PURE__ */ jsx(PurityBlock, { report }),
    /* @__PURE__ */ jsx(Signature, { report, cert, tamper, onTamper }),
    /* @__PURE__ */ jsxs("p", { className: "text-muted text-xs", children: [
      "Schema: ",
      JSON.stringify(report.schema)
    ] }),
    report.modernCode !== "" && /* @__PURE__ */ jsx("p", { className: "text-muted text-xs", children: "The resurrected code is in the Before / After view above." })
  ] });
}
const POLICIES = [
  { key: "requireFullMutantKill", label: "Require 100% mutant kill before PR export", hint: "Blocks the gate when a mutant survives, the audit baseline is unverified or the audit failed. Async and multi-export specimens are not audited by the Studio." },
  { key: "blockOnGlobalLeaks", label: "Flag/fail if undeclared global leaks remain unfixed", hint: "Blocks when the purity proof says a leaked global is still there, or when a synchronous specimen has no purity proof (a Studio older than V18)." },
  { key: "readOnlyNightlyAudit", label: "Keep scheduled weekday audit strictly read-only", hint: "Blocks when the nightly audit's prompt asks for anything but reading (the prompt must say Do not modify and ask for no write action)." }
];
function PolicyPanel({ policy, onChange, note }) {
  return /* @__PURE__ */ jsxs("div", { className: "text-sm space-y-2", "data-testid": "policy-panel", children: [
    /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "Evaluated after every live verification against what the Studio returned. Saved with the app settings." }),
    POLICIES.map((p) => /* @__PURE__ */ jsxs("label", { className: "flex items-start gap-2 text-xs", title: p.hint, children: [
      /* @__PURE__ */ jsx("input", { type: "checkbox", checked: policy[p.key], onChange: (e) => onChange(p.key, e.target.checked), "aria-label": p.label }),
      /* @__PURE__ */ jsxs("span", { children: [
        /* @__PURE__ */ jsx("span", { className: "font-bold", children: p.label }),
        /* @__PURE__ */ jsx("span", { className: "block text-muted", children: p.hint })
      ] })
    ] }, p.key)),
    note !== "" && /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: note })
  ] });
}
function HookGateTester({ hasReport, certPending, result, onTest }) {
  return /* @__PURE__ */ jsxs("div", { className: "mt-3 text-xs space-y-1", "data-testid": "hook-gate", children: [
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
      /* @__PURE__ */ jsx(Btn, { onClick: onTest, disabled: !hasReport, title: "Runs the same policy as hooks/pretooluse-lazarus-gate.mjs on this specimen", children: "Test PreToolUse Hook" }),
      /* @__PURE__ */ jsx("span", { className: "text-muted", children: "Matcher * · node hooks/pretooluse-lazarus-gate.mjs · fails closed" })
    ] }),
    !hasReport && /* @__PURE__ */ jsx("p", { className: "text-muted", children: "Verify the specimen live first: the test needs the resurrected code and its proofs." }),
    result !== null && /* @__PURE__ */ jsxs("div", { className: "space-y-1", "data-testid": "hook-gate-result", children: [
      /* @__PURE__ */ jsx(HookResultRow, { testId: "hook-gate-before", label: "Before Resurrection:", side: result.before }),
      /* @__PURE__ */ jsx(HookResultRow, { testId: "hook-gate-after", label: "After Resurrection:", side: result.after }),
      certPending && /* @__PURE__ */ jsx("p", { className: "text-muted", children: "The Ed25519 check is still running; test again when it finishes." })
    ] })
  ] });
}
const MEMORY_FLAGS = [
  { key: "blockDeprecatedBufferCtor", label: "Block new Buffer(...) (LAZ011)", hint: "Policy Gate blocks when the resurrected code still calls new Buffer(...); the PreToolUse hook blocks any write that contains it." },
  { key: "blockDynamicEval", label: "Block eval(...) and new Function(...) (LAZ012)", hint: "The PreToolUse hook blocks any write that contains dynamic code evaluation." },
  { key: "preserveBitwiseInt32Ops", label: "Preserve bitwise int32 operations", hint: "Policy Gate blocks when the legacy code uses | 0, >>>, << or & and the resurrected code has no bit operation left." }
];
function MemoryPanel({
  memory,
  note,
  onThreshold,
  onFlag,
  onAdd,
  onEdit,
  onDelete
}) {
  const [threshold, setThresholdText] = useState(String(memory.minBranchCoveragePct));
  const [draftNote, setDraftNote] = useState("");
  const [editing, setEditing] = useState(null);
  const [editText, setEditText] = useState("");
  useEffect(() => setThresholdText(String(memory.minBranchCoveragePct)), [memory.minBranchCoveragePct]);
  return /* @__PURE__ */ jsxs("div", { className: "text-sm space-y-2", "data-testid": "memory-panel", children: [
    /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "Rules the whole team keeps across sessions. They feed the Policy Gate after every live verification and the PreToolUse hook. Saved with the app settings." }),
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center text-xs", children: [
      /* @__PURE__ */ jsxs("label", { className: "flex items-center gap-2", children: [
        /* @__PURE__ */ jsx("span", { className: "font-bold", children: "Minimum branch coverage (%)" }),
        /* @__PURE__ */ jsx(
          "input",
          {
            type: "number",
            min: 0,
            max: 100,
            step: 1,
            value: threshold,
            onChange: (e) => setThresholdText(e.target.value),
            "aria-label": "Minimum branch coverage percent",
            className: "w-24 text-xs rounded-md border border-border bg-transparent p-2"
          }
        )
      ] }),
      /* @__PURE__ */ jsx(Btn, { onClick: () => onThreshold(threshold), disabled: threshold === String(memory.minBranchCoveragePct), children: "Apply" }),
      /* @__PURE__ */ jsxs("span", { className: "text-muted", children: [
        "Active: ",
        memory.minBranchCoveragePct,
        "% (minBranchCoveragePct)"
      ] })
    ] }),
    MEMORY_FLAGS.map((f) => /* @__PURE__ */ jsxs("label", { className: "flex items-start gap-2 text-xs", title: f.hint, children: [
      /* @__PURE__ */ jsx("input", { type: "checkbox", checked: memory[f.key], onChange: (e) => onFlag(f.key, e.target.checked), "aria-label": f.label }),
      /* @__PURE__ */ jsxs("span", { children: [
        /* @__PURE__ */ jsx("span", { className: "font-bold", children: f.label }),
        /* @__PURE__ */ jsx("span", { className: "block text-muted", children: f.hint })
      ] })
    ] }, f.key)),
    /* @__PURE__ */ jsxs("div", { className: "text-xs space-y-1", "data-testid": "memory-notes", children: [
      /* @__PURE__ */ jsxs("span", { className: "font-bold", children: [
        "Custom rule notes (",
        memory.notes.length,
        "/",
        MEMORY_LIMITS.maxNotes,
        ")"
      ] }),
      memory.notes.length === 0 && /* @__PURE__ */ jsx("p", { className: "text-muted", children: "No custom notes yet." }),
      /* @__PURE__ */ jsx("ul", { className: "space-y-1", children: memory.notes.map((n, i) => /* @__PURE__ */ jsx("li", { className: "flex flex-wrap gap-2 items-center", "data-testid": "memory-note", children: editing === i ? /* @__PURE__ */ jsxs(Fragment$1, { children: [
        /* @__PURE__ */ jsx(Input, { value: editText, onChange: (e) => setEditText(e.target.value), "aria-label": "Edit rule note", maxLength: MEMORY_LIMITS.maxNoteChars }),
        /* @__PURE__ */ jsx(
          Btn,
          {
            onClick: () => {
              if (onEdit(i, editText)) setEditing(null);
            },
            children: "Save"
          }
        ),
        /* @__PURE__ */ jsx(Btn, { onClick: () => setEditing(null), children: "Cancel" })
      ] }) : /* @__PURE__ */ jsxs(Fragment$1, { children: [
        /* @__PURE__ */ jsx("span", { className: "flex-1 min-w-0 break-all", children: n }),
        /* @__PURE__ */ jsx(
          Btn,
          {
            onClick: () => {
              setEditing(i);
              setEditText(n);
            },
            children: "Edit"
          }
        ),
        /* @__PURE__ */ jsx(Btn, { onClick: () => onDelete(i), children: "Delete" })
      ] }) }, n)) }),
      /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
        /* @__PURE__ */ jsx(Input, { value: draftNote, onChange: (e) => setDraftNote(e.target.value), placeholder: "Add a team rule, e.g. Never ship a rewrite without a counterexample", "aria-label": "New rule note", maxLength: MEMORY_LIMITS.maxNoteChars }),
        /* @__PURE__ */ jsx(
          Btn,
          {
            onClick: () => {
              if (onAdd(draftNote)) setDraftNote("");
            },
            disabled: draftNote.trim() === "",
            children: "Add rule"
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: "PreToolUse hook: set this in the hook's environment to apply the LAZ011 and LAZ012 rules there." }),
    /* @__PURE__ */ jsxs("code", { className: "block font-mono text-xs break-all rounded-md border border-border p-2", "data-testid": "memory-hook-env", children: [
      "LAZARUS_CREW_MEMORY=",
      memoryHookEnv(memory)
    ] }),
    note !== "" && /* @__PURE__ */ jsx("p", { className: "text-xs text-muted", children: note })
  ] });
}
function PolicyBadge({ gate }) {
  return /* @__PURE__ */ jsx("div", { className: "flex flex-wrap gap-2 items-center mt-3", "data-testid": "policy-gate", "data-pass": gate.pass ? "true" : "false", children: /* @__PURE__ */ jsx(Badge, { title: gate.notes.join("; "), children: gate.label }) });
}
function PurityBlock({ report }) {
  const verdict = purityVerdict(report);
  const p = report.purity;
  return /* @__PURE__ */ jsxs("div", { className: "text-xs space-y-1", "data-testid": "purity", children: [
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2", children: [
      /* @__PURE__ */ jsx(Badge, { title: "Global leaks, prototype safety and input-mutation parity, measured in the Studio sandbox", children: `Purity: ${verdict}` }),
      p !== void 0 && /* @__PURE__ */ jsx(Badge, { children: p.globalLeaksEliminated ? `leaks eliminated (${p.globalLeaksDetected.length} detected)` : "leaks NOT eliminated" }),
      p !== void 0 && /* @__PURE__ */ jsx(Badge, { children: p.prototypeSafe ? "prototypes safe" : "prototype polluted" }),
      p !== void 0 && /* @__PURE__ */ jsx(Badge, { children: p.inputMutationParity ? "input mutation parity" : "input state differs" })
    ] }),
    p !== void 0 && /* @__PURE__ */ jsxs("p", { className: "text-muted", children: [
      purityLine(p),
      " ",
      DOT,
      " ",
      p.samples,
      " sandboxed samples"
    ] }),
    p === void 0 && verdict === "not measured" && /* @__PURE__ */ jsx("p", { className: "text-muted", children: "This Studio sent no purity proof (it predates Lazarus V18), so the pillar is not measured." }),
    p === void 0 && verdict === "n/a" && /* @__PURE__ */ jsx("p", { className: "text-muted", children: "The purity audit covers synchronous specimens." })
  ] });
}
function LedgerPanel({ entries, intact, note, onExport, onClear }) {
  return /* @__PURE__ */ jsxs("div", { className: "text-sm space-y-2", "data-testid": "ledger", children: [
    /* @__PURE__ */ jsxs("p", { className: "text-xs text-muted", children: [
      "One hash-chained entry per live verification: ",
      entries.length,
      " recorded",
      entries.length > 0 ? intact ? ", chain intact" : ", CHAIN BROKEN" : "",
      ". Kept in this browser only."
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-2 items-center", children: [
      /* @__PURE__ */ jsxs(Btn, { onClick: onExport, disabled: entries.length === 0, children: [
        /* @__PURE__ */ jsx(Download, { size: 14, className: "inline mr-1" }),
        "Export Ledger (.json)"
      ] }),
      /* @__PURE__ */ jsx(Btn, { onClick: onClear, disabled: entries.length === 0, children: "Clear" }),
      note !== "" && /* @__PURE__ */ jsx("span", { className: "text-xs text-muted", children: note })
    ] }),
    entries.length > 0 && /* @__PURE__ */ jsx("div", { className: "overflow-x-auto", children: /* @__PURE__ */ jsxs("table", { className: "w-full text-xs text-left", children: [
      /* @__PURE__ */ jsx("thead", { children: /* @__PURE__ */ jsx("tr", { className: "text-muted", children: ["#", "Time", "Specimen", "Parity", "Purity", "Mutants", "Branches", "Types", "Perf", "SARIF", "Ed25519", "Policy Gate"].map((h) => /* @__PURE__ */ jsx("th", { className: "pr-3 py-1 whitespace-nowrap", children: h }, h)) }) }),
      /* @__PURE__ */ jsx("tbody", { children: [...entries].reverse().slice(0, 12).map((e) => /* @__PURE__ */ jsxs("tr", { "data-testid": "ledger-row", children: [
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", children: e.seq }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1 whitespace-nowrap", children: e.timestamp.slice(11, 19) }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1 whitespace-nowrap", children: e.specimenId }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", children: e.parity }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", children: e.purity }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", children: e.mutantKill ?? "-" }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1 whitespace-nowrap", children: e.branches ?? "n/a" }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1 whitespace-nowrap", children: e.types ?? "n/a" }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", children: e.perfRatio === null ? "-" : `${e.perfRatio.toFixed(2)}x` }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", children: e.sarifFindings ?? "-" }),
        /* @__PURE__ */ jsxs("td", { className: "pr-3 py-1 whitespace-nowrap", children: [
          e.keyId ?? "-",
          " ",
          e.signature
        ] }),
        /* @__PURE__ */ jsx("td", { className: "pr-3 py-1", title: e.policyDetail, children: e.policyGate })
      ] }, e.seq)) })
    ] }) })
  ] });
}
export {
  LazarusCrewPage as default
};
