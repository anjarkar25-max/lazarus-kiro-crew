// PRODUCTION server for the Mission Control page (Render free tier). `npm start` -> node scripts/server.mjs
//
//   HOST (default 0.0.0.0)   PORT (default 3001)   LAZARUS_STUDIO_TARGET (default https://lazarus-yf0a.onrender.com)
//
// Node built-ins only. It serves the static build in ui/web-dist (npm run build:web) and answers:
//   GET  /health            liveness JSON for Render health checks and keep-alive pings
//   GET  /, /index.html     the page, never cached
//   POST /api/hook-test     the PreToolUse gate on one event: <= 32 KB body, <= 5 s, in memory only
//   POST /api/<studio>      allowlisted proxy to the Lazarus Studio (what the dashboard's "Verify live" calls)
// The dev-only harness stays in scripts/preview.mjs (Vite, port 4173).
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { DEFAULT_TARGET, normalizeTarget, PROXIED_API_PATHS } from "./preview.mjs";

export const DEFAULT_PORT = 3001;
export const DEFAULT_HOST = "0.0.0.0";
export const MAX_HOOK_BODY_BYTES = 32 * 1024;
export const MAX_PROXY_BODY_BYTES = 256 * 1024;
export const HOOK_TIMEOUT_MS = 5000;
export const MAX_CONCURRENT_HOOK_TESTS = 4;
export const HEALTH_BODY = Object.freeze({ status: "ok", service: "lazarus-kiro-crew", app: "lazarus-kiro-crew", specimens: 10, rules: "LAZ001-LAZ013", hookGate: "fail-closed" });
// Serialized once: /health does no per-request work beyond writing these bytes, so it stays fast while a cold instance is busy.
const HEALTH_JSON = Buffer.from(JSON.stringify(HEALTH_BODY));
export const NO_CACHE = "no-cache, no-store, must-revalidate";

const repoRoot = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_STATIC_DIR = nodePath.join(repoRoot, "ui", "web-dist");
const WORKER_FILE = nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "hook-test-worker.mjs");
const PAGE = "preview.html";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".map": "application/json; charset=utf-8", ".ico": "image/x-icon", ".png": "image/png", ".woff2": "font/woff2" };
const BASE_HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const GATE_FLAGS = ["blockDeprecatedBufferCtor", "blockDynamicEval"];

/** The listen options for the environment: `HOST || "0.0.0.0"`, `Number(PORT) || 3001`. */
export function listenOptions(env = process.env) {
  return { host: env.HOST || DEFAULT_HOST, port: Number(env.PORT) || DEFAULT_PORT };
}

function sendJson(res, status, payload, extra = {}) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store", ...extra });
  res.end(body);
}
const fail = (res, status, error, extra = {}) => sendJson(res, status, { error, status, ...extra }, status === 413 ? { Connection: "close" } : {});

class BodyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Reads a request body of at most `limit` bytes. Rejects with a BodyError (413) as soon as the limit is crossed. */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) return reject(new BodyError(413, `request body is larger than ${limit} bytes`));
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        finish(reject, new BodyError(413, `request body is larger than ${limit} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(resolve, Buffer.concat(chunks)));
    req.on("error", () => finish(reject, new BodyError(400, "request body could not be read")));
    req.on("aborted", () => finish(reject, new BodyError(400, "request aborted")));
  });
}

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates the hook-test payload. Returns `{ event, memory }` or `{ error }`. */
export function parseHookRequest(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "malformed JSON body" };
  }
  if (!isRecord(data)) return { error: "the body must be a JSON object { event, memory? }" };
  if (!isRecord(data.event)) return { error: "event must be a JSON object (the PreToolUse event)" };
  let memory;
  if (data.memory !== undefined) {
    if (!isRecord(data.memory)) return { error: "memory must be a JSON object" };
    memory = {};
    for (const [key, value] of Object.entries(data.memory)) {
      if (!GATE_FLAGS.includes(key)) return { error: `memory.${key.slice(0, 40)} is not a gate flag (${GATE_FLAGS.join(", ")})` };
      if (typeof value !== "boolean") return { error: `memory.${key} must be true or false` };
      memory[key] = value;
    }
  }
  return { event: data.event, memory };
}

function createHookRunner(timeoutMs) {
  let active = 0;
  return {
    get active() {
      return active;
    },
    run(event, memory) {
      return new Promise((resolve) => {
        if (active >= MAX_CONCURRENT_HOOK_TESTS) return resolve({ kind: "busy" });
        active++;
        let settled = false;
        let worker;
        const settle = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          active--;
          if (worker !== undefined) void worker.terminate();
          resolve(result);
        };
        const timer = setTimeout(() => settle({ kind: "timeout" }), timeoutMs);
        try {
          worker = new Worker(WORKER_FILE, { workerData: { event, memory }, resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 } });
        } catch (err) {
          return settle({ kind: "error", error: err instanceof Error ? err.message : "worker failed to start" });
        }
        worker.once("message", (m) => settle(m.ok ? { kind: "ok", verdict: m.verdict } : { kind: "error", error: m.error }));
        worker.once("error", (err) => settle({ kind: "error", error: err instanceof Error ? err.message : "worker failed" }));
        worker.once("exit", () => settle({ kind: "error", error: "worker exited without a result" }));
      });
    },
  };
}

async function handleHookTest(req, res, runner) {
  if (req.method !== "POST") return fail(res, 405, "use POST", { allow: "POST" });
  let raw;
  try {
    raw = await readBody(req, MAX_HOOK_BODY_BYTES);
  } catch (err) {
    const status = err instanceof BodyError ? err.status : 400;
    return fail(res, status, err instanceof Error ? err.message : "bad request", { limitBytes: MAX_HOOK_BODY_BYTES });
  }
  const parsed = parseHookRequest(raw.toString("utf8"));
  if ("error" in parsed) return fail(res, 400, parsed.error);
  const result = await runner.run(parsed.event, parsed.memory);
  if (result.kind === "ok") {
    const verdict = result.verdict;
    return sendJson(res, 200, { exit: verdict.exitCode, allow: verdict.allow, reasons: verdict.reasons, verdict });
  }
  if (result.kind === "busy") return fail(res, 429, "too many hook tests running, retry shortly", { retryAfterSeconds: 1 });
  if (result.kind === "timeout") return fail(res, 408, "the hook test took longer than the limit and was stopped (fail closed)", { exit: 2, allow: false });
  return fail(res, 500, "the hook test failed (fail closed)", { exit: 2, allow: false });
}

function proxyStudio(req, res, studio, pathAndQuery) {
  readBody(req, MAX_PROXY_BODY_BYTES).then(
    (body) => {
      const url = new URL(pathAndQuery, studio);
      const client = url.protocol === "https:" ? https : http;
      const headers = { "Content-Type": req.headers["content-type"] ?? "application/json", "Content-Length": body.length, Accept: req.headers.accept ?? "*/*" };
      const upstream = client.request(url, { method: "POST", headers, timeout: 120_000 }, (up) => {
        res.writeHead(up.statusCode ?? 502, { ...BASE_HEADERS, "Content-Type": up.headers["content-type"] ?? "application/octet-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
        up.pipe(res);
        up.on("error", () => res.destroy());
      });
      upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
      upstream.on("error", () => fail(res, 502, "the Lazarus Studio did not answer"));
      res.on("close", () => upstream.destroy());
      upstream.end(body);
    },
    (err) => fail(res, err instanceof BodyError ? err.status : 400, err instanceof Error ? err.message : "bad request", { limitBytes: MAX_PROXY_BODY_BYTES }),
  );
}

function serveFile(req, res, file, { noCache }) {
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return fail(res, 404, "not found");
    const type = MIME[nodePath.extname(file).toLowerCase()] ?? "application/octet-stream";
    const cache = noCache ? NO_CACHE : file.includes(`${nodePath.sep}assets${nodePath.sep}`) ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, { ...BASE_HEADERS, "Content-Type": type, "Content-Length": stat.size, "Cache-Control": cache });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(file);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  });
}

/**
 * Creates (but does not start) the production server. `staticDir` holds the built page; `target` is the Studio the dashboard
 * verifies against. Resolves nothing: call `.listen` or use `startServer`.
 */
export function createProductionServer({ staticDir = DEFAULT_STATIC_DIR, target = process.env.LAZARUS_STUDIO_TARGET || DEFAULT_TARGET, hookTimeoutMs = HOOK_TIMEOUT_MS } = {}) {
  const studio = normalizeTarget(target);
  const root = nodePath.resolve(staticDir);
  const runner = createHookRunner(hookTimeoutMs);
  const server = http.createServer((req, res) => {
    try {
      const [pathname = "/", query] = (req.url ?? "/").split("?");
      const isRead = req.method === "GET" || req.method === "HEAD";
      if (pathname === "/health") {
        if (!isRead) return fail(res, 405, "use GET", { allow: "GET, HEAD" });
        res.writeHead(200, { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Length": HEALTH_JSON.length, "Cache-Control": "no-store" });
        return res.end(req.method === "HEAD" ? undefined : HEALTH_JSON);
      }
      if (pathname === "/api/hook-test") return void handleHookTest(req, res, runner).catch(() => fail(res, 500, "internal error"));
      if (PROXIED_API_PATHS.includes(pathname)) {
        if (req.method !== "POST") return fail(res, 405, "use POST", { allow: "POST" });
        return proxyStudio(req, res, studio, query === undefined ? pathname : `${pathname}?${query}`);
      }
      if (pathname === "/__preview/config" && isRead) return sendJson(res, 200, { target: studio });
      if (pathname.startsWith("/api/")) return fail(res, 404, "not found");
      if (!isRead) return fail(res, 405, "use GET", { allow: "GET, HEAD" });
      if (pathname === "/" || pathname === "/index.html") {
        if (!fs.existsSync(nodePath.join(root, PAGE))) return fail(res, 503, "the UI is not built; run npm run build:web");
        return serveFile(req, res, nodePath.join(root, PAGE), { noCache: true });
      }
      let decoded;
      try {
        decoded = decodeURIComponent(pathname);
      } catch {
        return fail(res, 400, "malformed path");
      }
      const file = nodePath.resolve(root, `.${decoded}`);
      if (decoded.includes("\0") || (file !== root && !file.startsWith(root + nodePath.sep))) return fail(res, 404, "not found");
      return serveFile(req, res, file, { noCache: false });
    } catch {
      return fail(res, 500, "internal error");
    }
  });
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.on("clientError", (_err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"error\":\"bad request\",\"status\":400}");
    else socket.destroy();
  });
  return { server, runner, target: studio, staticDir: root };
}

/** Creates and starts the server. `port: 0` picks a free port (tests). Resolves `{ server, url, host, port, close }`. */
export async function startServer(options = {}) {
  const { host, port } = { ...listenOptions(), ...(options.host !== undefined ? { host: options.host } : {}), ...(options.port !== undefined ? { port: options.port } : {}) };
  const app = createProductionServer(options);
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(port, host, resolve);
  });
  const address = app.server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : port;
  const close = () =>
    new Promise((resolve) => {
      app.server.close(() => resolve(undefined));
      app.server.closeAllConnections();
    });
  return { ...app, host, port: boundPort, url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${boundPort}`, close };
}

const isMain = process.argv[1] !== undefined && nodePath.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const running = await startServer();
    console.log(`Lazarus Crew Mission Control listening on ${running.host}:${running.port} (Studio target ${running.target})`);
    if (!fs.existsSync(nodePath.join(running.staticDir, PAGE))) console.warn("warning: ui/web-dist is missing; run `npm run build:web`. /health still works.");
    const stop = () => void running.close().then(() => process.exit(0));
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } catch (err) {
    console.error(`server: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
