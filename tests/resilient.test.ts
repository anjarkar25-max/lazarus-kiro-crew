import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioError, checkStudio, compareNaive, verifySpecimen, warmUpStudio } from "../ui/src/lazarus-client.js";
import {
  ATTEMPT_TIMEOUT_MS,
  FetchTimeoutError,
  RETRYABLE_STATUSES,
  RETRY_DELAYS_MS,
  WAKE_MESSAGE,
  isWaking,
  resilientBudgetMs,
  resilientFetch,
  subscribeWaking,
  type FetchLike,
} from "../ui/src/resilient-fetch.js";
import { WakeBanner } from "../ui/src/wake-banner.js";

// GET /health, resilientFetch (retry, backoff, timeout, wake state) and how the Studio client and the dashboard use them.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
interface Running {
  url: string;
  close(): Promise<void>;
}
interface ServerModule {
  HEALTH_BODY: Record<string, unknown>;
  startServer(options: { port?: number; host?: string; staticDir?: string }): Promise<Running>;
}
const mod = (await import(pathToFileURL(path.join(root, "scripts", "server.mjs")).href)) as ServerModule;
// react-dom has no type declarations at the repo root, so it is loaded by a computed specifier and typed locally.
const serverModule = "react-dom/server";
const reactModule = "react";
const { renderToStaticMarkup } = (await import(serverModule)) as { renderToStaticMarkup(element: unknown): string };
const { createElement } = (await import(reactModule)) as { createElement(type: unknown, props: unknown): unknown };

const BASE = "https://lazarus.example";
const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const instant = async (): Promise<void> => undefined;
/** A sleep that records the requested delay and returns at once. */
function recordingSleep(): { sleeps: number[]; sleep: (ms: number) => Promise<void> } {
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
}
const abortError = (): Error => new DOMException("aborted", "AbortError");
type Step = number | Error | "hang";
/** A fetch that plays `steps` in order and repeats the last one: a number is an HTTP status, an Error is thrown, "hang" waits for the abort signal. */
function scripted(steps: readonly Step[]): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: FetchLike = (url, init) => {
    calls.push(url);
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step === "hang") {
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) return reject(abortError());
        signal?.addEventListener("abort", () => reject(abortError()), { once: true });
      });
    }
    if (step instanceof Error) return Promise.reject(step);
    return Promise.resolve(new Response(step === 200 ? JSON.stringify({ ok: true }) : "wake page", { status: step ?? 200 }));
  };
  return { fetch: fetchImpl, calls };
}
const down = (): Error => new TypeError("Failed to fetch");

describe("GET /health", () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "lazarus-crew-health-"));
  let app: Running;
  beforeAll(async () => {
    // No built UI in this directory: /health must not depend on it.
    app = await mod.startServer({ port: 0, host: "127.0.0.1", staticDir: emptyDir });
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });

  it("answers 200 with status ok and service lazarus-kiro-crew", async () => {
    const res = await fetch(`${app.url}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toMatchObject({ status: "ok", service: "lazarus-kiro-crew" });
  });
  it("is never cached, so a keep-alive ping or a warm-up always reaches the process", async () => {
    expect((await fetch(`${app.url}/health`)).headers.get("cache-control")).toBe("no-store");
  });
  it("sends the same body every time, the one HEALTH_BODY exports", async () => {
    const bodies = await Promise.all([1, 2, 3, 4, 5].map(async () => (await fetch(`${app.url}/health`)).text()));
    for (const body of bodies) expect(JSON.parse(body)).toEqual(mod.HEALTH_BODY);
    expect(new Set(bodies).size).toBe(1);
  });
  it("answers HEAD with the right length and no body, and rejects POST", async () => {
    const get = await (await fetch(`${app.url}/health`)).text();
    const head = await fetch(`${app.url}/health`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(get)));
    expect(await head.text()).toBe("");
    expect((await fetch(`${app.url}/health`, { method: "POST", body: "x" })).status).toBe(405);
  });
  it("is the check the dashboard's checkStudio accepts as online, under the service name", async () => {
    expect(await checkStudio(app.url, { fetch: (u, i) => fetch(u, i) })).toMatchObject({ state: "online", service: "lazarus-kiro-crew" });
  });
});

describe("resilientFetch: the policy", () => {
  it("defaults to 3 retries after 3 s, 6 s and 10 s, a 45 s attempt timeout, and retries only gateway statuses", () => {
    expect(RETRY_DELAYS_MS).toEqual([3_000, 6_000, 10_000]);
    expect(ATTEMPT_TIMEOUT_MS).toBe(45_000);
    expect(RETRYABLE_STATUSES).toEqual([502, 503, 504]);
    expect(WAKE_MESSAGE).toBe("Waking up Kiro Crew Mission Control...");
    expect(resilientBudgetMs()).toBe(4 * 45_000 + 19_000);
  });
  it("returns the first answer without waiting or retrying", async () => {
    const s = scripted([200]);
    const r = recordingSleep();
    const res = await resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: r.sleep });
    expect(res.status).toBe(200);
    expect(s.calls).toHaveLength(1);
    expect(r.sleeps).toEqual([]);
  });
  it("recovers after two network failures, waiting 3 s then 6 s", async () => {
    const s = scripted([down(), down(), 200]);
    const r = recordingSleep();
    const res = await resilientFetch(`${BASE}/api/scan`, { method: "POST", body: "{}" }, { fetch: s.fetch, sleep: r.sleep });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(s.calls).toHaveLength(3);
    expect(r.sleeps).toEqual([3_000, 6_000]);
  });
  it("recovers after cold-start gateway answers (503, 502, 504)", async () => {
    const s = scripted([503, 502, 504, 200]);
    const r = recordingSleep();
    const res = await resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: r.sleep });
    expect(res.status).toBe(200);
    expect(r.sleeps).toEqual([3_000, 6_000, 10_000]);
  });
  it("makes 4 attempts in all, then throws the last network error", async () => {
    const s = scripted([down()]);
    const r = recordingSleep();
    await expect(resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: r.sleep })).rejects.toThrow("Failed to fetch");
    expect(s.calls).toHaveLength(4);
    expect(r.sleeps).toEqual([3_000, 6_000, 10_000]);
  });
  it("hands back the last 503 when the service never wakes, so the caller reports the real status", async () => {
    const s = scripted([503]);
    const r = recordingSleep();
    const res = await resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: r.sleep });
    expect(res.status).toBe(503);
    expect(s.calls).toHaveLength(4);
  });
  it.each([400, 401, 404, 429, 500])("does not retry HTTP %i", async (status) => {
    const s = scripted([status, 200]);
    const r = recordingSleep();
    const res = await resilientFetch(`${BASE}/api/scan`, {}, { fetch: s.fetch, sleep: r.sleep });
    expect(res.status).toBe(status);
    expect(s.calls).toHaveLength(1);
    expect(r.sleeps).toEqual([]);
  });
  it("honours custom delays: their count is the retry count", async () => {
    const s = scripted([down()]);
    const r = recordingSleep();
    await expect(resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: r.sleep, retryDelaysMs: [5] })).rejects.toThrow();
    expect(s.calls).toHaveLength(2);
    expect(r.sleeps).toEqual([5]);
    const none = scripted([down()]);
    await expect(resilientFetch(`${BASE}/health`, {}, { fetch: none.fetch, sleep: r.sleep, retryDelaysMs: [] })).rejects.toThrow();
    expect(none.calls).toHaveLength(1);
  });
});

describe("resilientFetch: the 45 s attempt timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("cuts an attempt off at 45 s, not before", async () => {
    vi.useFakeTimers();
    const s = scripted(["hang"]);
    const ctl = new AbortController();
    const done = resilientFetch(`${BASE}/health`, { signal: ctl.signal }, { fetch: s.fetch, sleep: instant, retryDelaysMs: [1] }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(s.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.calls).toHaveLength(2);
    ctl.abort();
    expect(await done).toMatchObject({ name: "AbortError" });
  });
  it("retries a hung attempt and recovers", async () => {
    const s = scripted(["hang", "hang", 200]);
    const r = recordingSleep();
    const res = await resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: r.sleep, timeoutMs: 15 });
    expect(res.status).toBe(200);
    expect(s.calls).toHaveLength(3);
    expect(r.sleeps).toEqual([3_000, 6_000]);
  });
  it("throws a TimeoutError naming the attempts when every attempt hangs", async () => {
    const s = scripted(["hang"]);
    const err = await resilientFetch(`${BASE}/health`, {}, { fetch: s.fetch, sleep: instant, timeoutMs: 10, retryDelaysMs: [1, 1] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchTimeoutError);
    expect(err).toMatchObject({ name: "TimeoutError", attempts: 3, timeoutMs: 10 });
    expect(s.calls).toHaveLength(3);
  });
});

describe("resilientFetch: the caller's AbortSignal", () => {
  it("is not retried when the caller aborts an attempt", async () => {
    const s = scripted(["hang"]);
    const r = recordingSleep();
    const ctl = new AbortController();
    const done = resilientFetch(`${BASE}/health`, { signal: ctl.signal }, { fetch: s.fetch, sleep: r.sleep }).catch((e: unknown) => e);
    await tick();
    ctl.abort();
    expect(await done).toMatchObject({ name: "AbortError" });
    expect(s.calls).toHaveLength(1);
    expect(r.sleeps).toEqual([]);
    expect(isWaking()).toBe(false);
  });
  it("interrupts the backoff wait", async () => {
    const s = scripted([down()]);
    const ctl = new AbortController();
    const done = resilientFetch(`${BASE}/health`, { signal: ctl.signal }, { fetch: s.fetch, retryDelaysMs: [60_000] }).catch((e: unknown) => e);
    await tick();
    expect(isWaking()).toBe(true);
    ctl.abort();
    expect(await done).toMatchObject({ name: "AbortError" });
    expect(s.calls).toHaveLength(1);
    expect(isWaking()).toBe(false);
  });
  it("makes no request when the signal is already aborted", async () => {
    const s = scripted([200]);
    const ctl = new AbortController();
    ctl.abort();
    await expect(resilientFetch(`${BASE}/health`, { signal: ctl.signal }, { fetch: s.fetch })).rejects.toMatchObject({ name: "AbortError" });
    expect(s.calls).toHaveLength(0);
  });
  it("keeps the caller's abort wired to a returned response, so a streaming body can still be cancelled", async () => {
    let seen: AbortSignal | undefined;
    const ctl = new AbortController();
    const fetchImpl: FetchLike = async (_url, init) => {
      seen = init?.signal ?? undefined;
      return new Response("stream", { status: 200 });
    };
    await resilientFetch(`${BASE}/api/resurrect`, { signal: ctl.signal }, { fetch: fetchImpl });
    expect(seen?.aborted).toBe(false);
    ctl.abort();
    expect(seen?.aborted).toBe(true);
  });
});

describe("resilientFetch: wake state", () => {
  it("is on while a cold start is being waited out and off once the request settles", async () => {
    let release: () => void = () => undefined;
    const sleep = (): Promise<void> => new Promise((resolve) => (release = resolve));
    const seen: boolean[] = [];
    const off = subscribeWaking(() => seen.push(isWaking()));
    const done = resilientFetch(`${BASE}/health`, {}, { fetch: scripted([down(), 200]).fetch, sleep });
    await tick();
    expect(isWaking()).toBe(true);
    release();
    expect((await done).status).toBe(200);
    expect(isWaking()).toBe(false);
    expect(seen).toEqual([true, false]);
    off();
  });
  it("is off after the retries run out", async () => {
    await resilientFetch(`${BASE}/health`, {}, { fetch: scripted([503]).fetch, sleep: instant });
    expect(isWaking()).toBe(false);
    await expect(resilientFetch(`${BASE}/health`, {}, { fetch: scripted([down()]).fetch, sleep: instant })).rejects.toThrow();
    expect(isWaking()).toBe(false);
  });
  it("turns on for an attempt that is still pending after slowAfterMs, the usual cold-start shape", async () => {
    const fetchImpl: FetchLike = async () => {
      await tick(60);
      return new Response("{}", { status: 200 });
    };
    const done = resilientFetch(`${BASE}/health`, {}, { fetch: fetchImpl, slowAfterMs: 15 });
    await tick(30);
    expect(isWaking()).toBe(true);
    await done;
    expect(isWaking()).toBe(false);
  });
  it("never turns on for a fast answer", async () => {
    let changes = 0;
    const off = subscribeWaking(() => changes++);
    await resilientFetch(`${BASE}/health`, {}, { fetch: scripted([200]).fetch });
    await tick(30);
    expect(changes).toBe(0);
    off();
  });
  it("is two requests wide: stays on until the last of them settles", async () => {
    let release: () => void = () => undefined;
    const sleep = (): Promise<void> => new Promise((resolve) => (release = resolve));
    const first = resilientFetch(`${BASE}/health`, {}, { fetch: scripted([down(), 200]).fetch, sleep });
    await tick();
    const second = resilientFetch(`${BASE}/health`, {}, { fetch: scripted([200]).fetch });
    await second;
    expect(isWaking()).toBe(true);
    release();
    await first;
    expect(isWaking()).toBe(false);
  });
});

describe("the wake banner", () => {
  it("renders nothing while idle", () => {
    expect(renderToStaticMarkup(createElement(WakeBanner, null))).toBe("");
  });
  it("shows the calm message as a polite status while a request is waking the service", async () => {
    let release: () => void = () => undefined;
    const sleep = (): Promise<void> => new Promise((resolve) => (release = resolve));
    const done = resilientFetch(`${BASE}/health`, {}, { fetch: scripted([503, 200]).fetch, sleep });
    await tick();
    const html = renderToStaticMarkup(createElement(WakeBanner, null));
    expect(html).toContain("Waking up Kiro Crew Mission Control...");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    release();
    await done;
    expect(renderToStaticMarkup(createElement(WakeBanner, null))).toBe("");
  });
});

describe("Studio client: retry recovery", () => {
  /** A fake Studio on top of `scripted`-style failures: the first `failScan` scan calls and the first `failResurrect` resurrect calls fail. */
  function flakyStudio(failScan: Step[], failResurrect: Step[]): { fetch: FetchLike; hits: string[] } {
    const hits: string[] = [];
    let scanCalls = 0;
    let resurrectCalls = 0;
    const json = (data: unknown): Response => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
    const fetchImpl: FetchLike = async (url) => {
      const pathname = new URL(url).pathname;
      hits.push(pathname);
      if (pathname === "/api/scan") {
        const step = failScan[scanCalls++];
        if (step instanceof Error) throw step;
        if (typeof step === "number") return new Response("wake page", { status: step });
        return json({ parsed: true, functionName: "half", schema: { n: "integer" } });
      }
      if (pathname === "/api/resurrect") {
        const step = failResurrect[resurrectCalls++];
        if (step instanceof Error) throw step;
        if (typeof step === "number") return new Response("wake page", { status: step });
        const result = { success: false, attempts: 1, modernCode: "", fuzzReport: { totalRuns: 7, counterexample: { reason: "diverged on n = -0" } } };
        return new Response(`data: ${JSON.stringify({ kind: "result", result })}\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("{}", { status: 404 });
    };
    return { fetch: fetchImpl, hits };
  }
  const specimen = { name: "half", code: "var half = (n / 2) | 0; half;" };

  it("verifySpecimen survives a failing scan and a 503 on resurrect, then reports the Studio's real answer", async () => {
    const studio = flakyStudio([down(), 503], [503]);
    const r = recordingSleep();
    const report = await verifySpecimen(BASE, specimen, { fetch: studio.fetch, resilient: { sleep: r.sleep } });
    expect(report).toMatchObject({ name: "half", success: false, fuzzRuns: 7, counterexample: "diverged on n = -0" });
    expect(studio.hits).toEqual(["/api/scan", "/api/scan", "/api/scan", "/api/resurrect", "/api/resurrect"]);
    expect(r.sleeps).toEqual([3_000, 6_000, 3_000]);
  });
  it("compareNaive recovers the same way", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      if (++calls < 3) throw down();
      return new Response(JSON.stringify({ passed: true, naiveCode: "x", rewrites: [], totalRuns: 3 }), { status: 200 });
    };
    const r = recordingSleep();
    expect(await compareNaive(BASE, specimen, { fetch: fetchImpl, resilient: { sleep: r.sleep } })).toMatchObject({ trap: false, totalRuns: 3 });
    expect(calls).toBe(3);
  });
  it("reports the Studio as unreachable once the retries are spent", async () => {
    const s = scripted([down()]);
    const err = await compareNaive(BASE, specimen, { fetch: s.fetch, resilient: { sleep: instant } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StudioError);
    expect(err).toMatchObject({ kind: "network" });
    expect(s.calls).toHaveLength(4);
  });
  it("maps a call whose every attempt timed out to a timeout error", async () => {
    const s = scripted(["hang"]);
    const err = await compareNaive(BASE, specimen, { fetch: s.fetch, resilient: { sleep: instant, timeoutMs: 10, retryDelaysMs: [1] } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "timeout" });
    expect((err as Error).message).toMatch(/no answer within .* on each of 2 attempts/);
  });
  it("leaves an injected fetch alone unless asked, so simulated failures still surface at once", async () => {
    const s = scripted([down()]);
    await expect(compareNaive(BASE, specimen, { fetch: s.fetch })).rejects.toMatchObject({ kind: "network" });
    expect(s.calls).toHaveLength(1);
  });
  it("lets a caller turn retries off with resilient: false", async () => {
    const s = scripted([503]);
    await expect(compareNaive(BASE, specimen, { fetch: s.fetch, resilient: false })).rejects.toMatchObject({ kind: "http", status: 503 });
    expect(s.calls).toHaveLength(1);
  });
  it("keeps the health probe single-shot: the warm-up, not the probe, absorbs the cold start", async () => {
    const s = scripted([down()]);
    expect(await checkStudio(BASE, { fetch: s.fetch })).toMatchObject({ state: "offline" });
    // One CORS-mode request and one no-cors request: no retry loop, so the answer is not delayed by backoff.
    expect(s.calls).toHaveLength(2);
  });
});

describe("warmUpStudio: the silent /health warm-up", () => {
  it("sends GET /health and resolves true on a 2xx", async () => {
    const seen: { url: string; method: string | undefined }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      seen.push({ url, method: init?.method });
      return new Response("{}", { status: 200 });
    };
    expect(await warmUpStudio(`${BASE}/ignored/path`, { fetch: fetchImpl })).toBe(true);
    expect(seen).toEqual([{ url: `${BASE}/health`, method: undefined }]);
  });
  it("retries until the service is up, even with an injected fetch", async () => {
    const s = scripted([503, down(), 200]);
    const r = recordingSleep();
    expect(await warmUpStudio(BASE, { fetch: s.fetch, resilient: { sleep: r.sleep } })).toBe(true);
    expect(s.calls).toHaveLength(3);
    expect(r.sleeps).toEqual([3_000, 6_000]);
  });
  it("never throws: it resolves false when the Studio stays down, stays asleep, or the URL is invalid", async () => {
    expect(await warmUpStudio(BASE, { fetch: scripted([down()]).fetch, resilient: { sleep: instant } })).toBe(false);
    expect(await warmUpStudio(BASE, { fetch: scripted([503]).fetch, resilient: { sleep: instant } })).toBe(false);
    const never = scripted([200]);
    expect(await warmUpStudio("http://evil.example", { fetch: never.fetch })).toBe(false);
    expect(await warmUpStudio(undefined)).toBe(false);
    expect(never.calls).toHaveLength(0);
  });
  it("resolves false when aborted", async () => {
    const ctl = new AbortController();
    const s = scripted(["hang"]);
    const done = warmUpStudio(BASE, { fetch: s.fetch, signal: ctl.signal });
    await tick();
    ctl.abort();
    expect(await done).toBe(false);
  });
});

describe("resilientFetch against a real server that wakes up late", () => {
  let sleeper: http.Server;
  let url = "";
  let connections = 0;
  beforeAll(async () => {
    // Drops the first two connections (a sleeping instance), answers 503 once (the Render edge), then serves /health.
    sleeper = http.createServer((req, res) => {
      connections++;
      if (connections <= 2) return void req.socket.destroy();
      if (connections === 3) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        return void res.end("Service waking up");
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: "lazarus-kiro-crew" }));
    });
    await new Promise<void>((resolve) => sleeper.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(sleeper.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    sleeper.closeAllConnections();
    await new Promise<void>((resolve) => sleeper.close(() => resolve()));
  });
  it("recovers with the global fetch once the server answers, and warmUpStudio reports it warm", async () => {
    const res = await resilientFetch(`${url}/health`, {}, { retryDelaysMs: [5, 5, 5] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "lazarus-kiro-crew" });
    expect(connections).toBe(4);
    expect(isWaking()).toBe(false);
    expect(await warmUpStudio(url, { resilient: { retryDelaysMs: [5] } })).toBe(true);
  });
});

describe("dashboard wiring", () => {
  const app = read("ui/src/App.tsx");
  it("warms the Studio before the visible health check, and cancels the warm-up on unmount", () => {
    const refresh = app.slice(app.indexOf("const refreshHealth"), app.indexOf("}, []);", app.indexOf("const refreshHealth")));
    expect(refresh.indexOf("warmUpStudio(url")).toBeGreaterThan(-1);
    expect(refresh.indexOf("checkStudio(url")).toBeGreaterThan(refresh.indexOf("warmUpStudio(url"));
    expect(app).toContain("warmRef.current?.abort();");
  });
  it("renders the wake banner at the top of the themed page", () => {
    expect(app).toContain('import { WakeBanner } from "./wake-banner.js";');
    expect(app.indexOf("<WakeBanner />")).toBeGreaterThan(app.indexOf("<ThemeRoot>"));
    expect(app.indexOf("<WakeBanner />")).toBeLessThan(app.indexOf("<MissionHeader"));
  });
  it("sends every Studio POST through resilientFetch and keeps resilient-fetch.ts free of imports", () => {
    const client = read("ui/src/lazarus-client.ts");
    expect(client).toContain("resilientFetch(input, init, { ...options, fetch: base })");
    expect(client).toContain("const { fetch: fetchImpl, extraMs } = transportOf(opts);");
    expect(read("ui/src/resilient-fetch.ts")).not.toMatch(/^import /m);
  });
  it("styles the banner under .lz-root and stills its pulse for reduced motion", () => {
    const css = read("ui/src/theme.ts");
    expect(css).toContain(".lz-root .lz-wake{");
    expect(css).toMatch(/prefers-reduced-motion:reduce\)\{[^@]*\.lz-wake-dot\{animation:none\}/);
  });
  it("ships the change in the committed ui/dist/index.mjs bundle", () => {
    const bundle = read("ui/dist/index.mjs");
    for (const s of ["Waking up Kiro Crew Mission Control...", "warmUpStudio", "resilientFetch", "lz-wake"]) expect(bundle, s).toContain(s);
  });
});
