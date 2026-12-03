import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DEFAULT_MEMORY, MEMORY_LIMITS, addNote, readMemory } from "../ui/src/memory.js";
import { SPECIMENS } from "../ui/src/specimens.js";
// Render deployment: the production server (scripts/server.mjs), its public-hosting guardrails and the render.yaml blueprint.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel: string): Record<string, unknown> => JSON.parse(read(rel)) as Record<string, unknown>;
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
interface Running {
  url: string;
  port: number;
  host: string;
  runner: { readonly active: number };
  close(): Promise<void>;
}
interface ServerModule {
  HEALTH_BODY: Record<string, unknown>;
  MAX_HOOK_BODY_BYTES: number;
  MAX_PROXY_BODY_BYTES: number;
  HOOK_TIMEOUT_MS: number;
  NO_CACHE: string;
  listenOptions(env: Record<string, string | undefined>): { host: string; port: number };
  parseHookRequest(text: string): { event?: unknown; memory?: Record<string, boolean>; error?: string };
  startServer(options: { port?: number; host?: string; staticDir?: string; target?: string; hookTimeoutMs?: number }): Promise<Running>;
}
const mod = (await import(pathToFileURL(path.join(root, "scripts", "server.mjs")).href)) as ServerModule;
const PROVEN = { parity: true, purity: true, ed25519: true, policy: { blockOnGlobalLeaks: true } };
const EXPORT_EVENT = (content: string, lazarus: unknown = PROVEN): unknown => ({ tool_name: "export_bundle", tool_input: { path: "resurrected.ts", content, lazarus } });
const WRITE_EVENT = (content: string): unknown => ({ tool_name: "write_file", tool_input: { path: "src/a.ts", content } });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lazarus-crew-deploy-"));
const PAGE_HTML = "<!doctype html><title>Mission Control test page</title>";
fs.writeFileSync(path.join(tmp, "preview.html"), PAGE_HTML);
fs.mkdirSync(path.join(tmp, "assets"));
fs.writeFileSync(path.join(tmp, "assets", "app-abc123.js"), "export {};\n");
fs.writeFileSync(path.join(path.dirname(tmp), "lazarus-crew-secret.txt"), "outside");
const hits: string[] = [];
let studio: http.Server;
let studioOrigin = "";
let app: Running;
let emptyApp: Running;
const request = (base: string, pathname: string, init?: RequestInit): Promise<Response> => fetch(`${base}${pathname}`, init);
const hookPost = (body: string, headers: Record<string, string> = { "Content-Type": "application/json" }): Promise<Response> => request(app.url, "/api/hook-test", { method: "POST", headers, body });
beforeAll(async () => {
  studio = http.createServer((req, res) => {
    let size = 0;
    req.on("data", (c: Buffer) => (size += c.length));
    req.on("end", () => {
      hits.push(`${req.method} ${req.url} ${size}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ parsed: true, via: "fake-studio" }));
    });
  });
  await new Promise<void>((resolve) => studio.listen(0, "127.0.0.1", resolve));
  studioOrigin = `http://127.0.0.1:${(studio.address() as AddressInfo).port}`;
  app = await mod.startServer({ port: 0, host: "127.0.0.1", staticDir: tmp, target: studioOrigin });
  emptyApp = await mod.startServer({ port: 0, host: "127.0.0.1", staticDir: path.join(tmp, "missing"), target: studioOrigin });
});
afterAll(async () => {
  await Promise.all([app?.close(), emptyApp?.close()]);
  await new Promise<void>((resolve) => (studio ? studio.close(() => resolve()) : resolve()));
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(tmp), "lazarus-crew-secret.txt"), { force: true });
});
describe("production server: binding and scripts", () => {
  it("binds HOST || 0.0.0.0 and Number(PORT) || 3001", () => {
    expect(mod.listenOptions({})).toEqual({ host: "0.0.0.0", port: 3001 });
    expect(mod.listenOptions({ PORT: "10000" })).toEqual({ host: "0.0.0.0", port: 10000 });
    expect(mod.listenOptions({ HOST: "127.0.0.1", PORT: "8080" })).toEqual({ host: "127.0.0.1", port: 8080 });
    expect(mod.listenOptions({ HOST: "", PORT: "not-a-number" })).toEqual({ host: "0.0.0.0", port: 3001 });
  });
  it("has a clean start script, keeps preview, and adds no dependency", () => {
    const scripts = rec(readJson("package.json")["scripts"]);
    expect(scripts["start"]).toBe("node scripts/server.mjs");
    expect(scripts["preview"]).toBe("node scripts/preview.mjs");
    expect(String(scripts["start"])).not.toMatch(/vite|watch|tsx|dev/);
    expect(readJson("package.json")["dependencies"]).toBeUndefined();
    expect(readJson("ui/package.json")["dependencies"]).toBeUndefined();
    expect(String(scripts["build:render"])).toContain("build:ui");
    expect(String(scripts["build:render"])).toContain("build:web");
  });
  it("imports only Node built-ins and local files (no npm package at run time)", () => {
    for (const f of ["scripts/server.mjs", "scripts/hook-test-worker.mjs"]) {
      const specifiers = [...read(f).matchAll(/from "([^"]+)"/g)].map((m) => m[1] ?? "");
      expect(specifiers.length, f).toBeGreaterThan(0);
      for (const s of specifiers) expect(s.startsWith("node:") || s.startsWith("."), `${f}: ${s}`).toBe(true);
    }
  });
  it("git-ignores the hosted build but not the committed ui/dist bundle", () => {
    const ignore = read(".gitignore").split(/\r?\n/).map((l) => l.trim());
    expect(ignore).toContain("ui/web-dist/");
    expect(ignore).not.toContain("ui/dist/");
  });
});
describe("production server: GET /health", () => {
  it("answers 200 JSON with the Mission Control summary", async () => {
    const res = await request(app.url, "/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ status: "ok", service: "lazarus-kiro-crew", app: "lazarus-kiro-crew", specimens: 10, rules: "LAZ001-LAZ013", hookGate: "fail-closed" });
    expect(mod.HEALTH_BODY["specimens"]).toBe(SPECIMENS.length);
  });
  it("answers HEAD and still answers when the UI is not built", async () => {
    expect((await request(app.url, "/health", { method: "HEAD" })).status).toBe(200);
    const res = await request(emptyApp.url, "/health");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("ok");
  });
  it("passes the dashboard's own health check shape (status: ok)", async () => {
    expect(((await (await request(app.url, "/health")).json()) as { status: string }).status).toBe("ok");
  });
});
describe("production server: pages and caching", () => {
  it("serves / and /index.html with Cache-Control no-cache, no-store, must-revalidate", async () => {
    for (const p of ["/", "/index.html"]) {
      const res = await request(app.url, p);
      expect(res.status, p).toBe(200);
      expect(res.headers.get("cache-control"), p).toBe("no-cache, no-store, must-revalidate");
      expect(res.headers.get("content-type"), p).toMatch(/^text\/html/);
      expect(await res.text(), p).toBe(PAGE_HTML);
    }
    expect(mod.NO_CACHE).toBe("no-cache, no-store, must-revalidate");
  });
  it("serves hashed assets as immutable and refuses paths outside the static dir", async () => {
    const asset = await request(app.url, "/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(asset.headers.get("content-type")).toMatch(/javascript/);
    for (const p of ["/../lazarus-crew-secret.txt", "/%2e%2e/lazarus-crew-secret.txt", "/assets/..%2f..%2flazarus-crew-secret.txt", "/%00", "/nope.txt"]) {
      const res = await request(app.url, p);
      expect([400, 404], p).toContain(res.status);
      expect(await res.text(), p).not.toContain("outside");
    }
  });
  it("answers JSON 503 for the page when the UI is not built, JSON 404 and 405 elsewhere", async () => {
    const res = await request(emptyApp.url, "/");
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/build:web/);
    expect((await request(app.url, "/api/unknown")).status).toBe(404);
    const post = await request(app.url, "/", { method: "POST", body: "x" });
    expect(post.status).toBe(405);
    expect(((await post.json()) as { status: number }).status).toBe(405);
    expect((await request(app.url, "/health", { method: "POST", body: "x" })).status).toBe(405);
  });
  it("tells the page which Studio it verifies against", async () => {
    expect(await (await request(app.url, "/__preview/config")).json()).toEqual({ target: studioOrigin });
  });
});
describe("production server: POST /api/hook-test", () => {
  it("blocks a risky export (exit 2) and allows a clean one (exit 0)", async () => {
    const bad = await hookPost(JSON.stringify({ event: EXPORT_EVENT("var x = new Buffer(8); eval(code);") }));
    expect(bad.status).toBe(200);
    const badBody = (await bad.json()) as { exit: number; allow: boolean; reasons: string[] };
    expect(badBody.exit).toBe(2);
    expect(badBody.allow).toBe(false);
    expect(badBody.reasons.join(" ")).toMatch(/LAZ011/);
    expect(badBody.reasons.join(" ")).toMatch(/LAZ012/);
    const good = await hookPost(JSON.stringify({ event: EXPORT_EVENT("export const half = (n: number): number => Math.trunc(n / 2);") }));
    expect(((await good.json()) as { exit: number }).exit).toBe(0);
  });
  it("honours the two Crew Memory gate flags, and rejects any other memory", async () => {
    const event = WRITE_EVENT("const b = new Buffer(8);");
    const off = await hookPost(JSON.stringify({ event, memory: { blockDeprecatedBufferCtor: false } }));
    expect(((await off.json()) as { exit: number }).exit).toBe(0);
    for (const memory of [{ notes: ["x"] }, { blockDynamicEval: "no" }, [], "x"]) {
      const res = await hookPost(JSON.stringify({ event, memory }));
      expect(res.status, JSON.stringify(memory)).toBe(400);
    }
  });
  it("answers 400 JSON for malformed or wrongly shaped input", async () => {
    for (const body of ["", "{", "not json", "null", "[]", "42", "{}", '{"event":null}', '{"event":[]}', '{"event":"x"}']) {
      const res = await hookPost(body);
      expect(res.status, body).toBe(400);
      expect(res.headers.get("content-type"), body).toMatch(/^application\/json/);
      const json = (await res.json()) as { error: string; status: number };
      expect(json.status).toBe(400);
      expect(json.error.length).toBeGreaterThan(0);
    }
    expect((await request(app.url, "/api/hook-test")).status).toBe(405);
  });
  it("answers 413 JSON above 32 KB and stays up", async () => {
    expect(mod.MAX_HOOK_BODY_BYTES).toBe(32 * 1024);
    const exact = JSON.stringify({ event: EXPORT_EVENT("x".repeat(mod.MAX_HOOK_BODY_BYTES - 200)) });
    expect(Buffer.byteLength(exact)).toBeLessThanOrEqual(mod.MAX_HOOK_BODY_BYTES);
    expect((await hookPost(exact)).status).toBe(200);
    const big = JSON.stringify({ event: EXPORT_EVENT("x".repeat(mod.MAX_HOOK_BODY_BYTES + 1)) });
    const res = await hookPost(big);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { limitBytes: number }).limitBytes).toBe(mod.MAX_HOOK_BODY_BYTES);
    const huge = await hookPost("y".repeat(5 * 1024 * 1024)).catch(() => undefined);
    if (huge !== undefined) expect(huge.status).toBe(413);
    expect((await request(app.url, "/health")).status).toBe(200);
  });
  it("answers 413 for a chunked body that exceeds the cap without a Content-Length", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(`${app.url}/api/hook-test`, { method: "POST", headers: { "Content-Type": "application/json", "Transfer-Encoding": "chunked" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      for (let i = 0; i < 6; i++) req.write("z".repeat(8 * 1024));
      req.end();
    });
    expect(status).toBe(413);
    expect((await request(app.url, "/health")).status).toBe(200);
  });
  it("evaluates in memory only: no file is created in the static dir or the temp dir", async () => {
    const before = [fs.readdirSync(tmp).sort(), fs.readdirSync(os.tmpdir()).length];
    const res = await hookPost(JSON.stringify({ event: EXPORT_EVENT("export const payloadMarker = 1;") }));
    expect(res.status).toBe(200);
    expect(fs.readdirSync(tmp).sort()).toEqual(before[0]);
    expect(fs.readdirSync(os.tmpdir()).length).toBe(before[1]);
    expect(read("scripts/server.mjs") + read("scripts/hook-test-worker.mjs")).not.toMatch(/writeFile|appendFile|createWriteStream|mkdtemp|writeSync/);
  });
  it("stops an evaluation that exceeds the timeout (408, fail closed) and serves the next request", async () => {
    expect(mod.HOOK_TIMEOUT_MS).toBeLessThanOrEqual(5000);
    const slow = await mod.startServer({ port: 0, host: "127.0.0.1", staticDir: tmp, target: studioOrigin, hookTimeoutMs: 1 });
    try {
      // 1 ms is shorter than a worker can start, so the timer always wins.
      const res = await request(slow.url, "/api/hook-test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: EXPORT_EVENT("export const a = 1;") }) });
      expect(res.status).toBe(408);
      expect(await res.json()).toMatchObject({ exit: 2, allow: false });
      expect(slow.runner.active).toBe(0);
      expect((await request(slow.url, "/health")).status).toBe(200);
    } finally {
      await slow.close();
    }
    expect((await hookPost(JSON.stringify({ event: EXPORT_EVENT("export const a = 1;") }))).status).toBe(200);
  });
  it("caps concurrent evaluations with a JSON 429, then recovers", async () => {
    const body = JSON.stringify({ event: EXPORT_EVENT("export const a = 1;") });
    const results = await Promise.all(Array.from({ length: 12 }, () => hookPost(body)));
    const statuses = results.map((r) => r.status);
    expect(statuses.every((s) => s === 200 || s === 429)).toBe(true);
    expect(statuses).toContain(200);
    for (const r of results) if (r.status === 429) expect(((await r.json()) as { error: string }).error).toMatch(/too many/);
    expect(app.runner.active).toBe(0);
    expect((await hookPost(body)).status).toBe(200);
  });
  it("validates requests in a pure function too", () => {
    expect(mod.parseHookRequest('{"event":{"tool_name":"x"}}')).toEqual({ event: { tool_name: "x" }, memory: undefined });
    expect(mod.parseHookRequest('{"event":{},"memory":{"blockDynamicEval":false}}').memory).toEqual({ blockDynamicEval: false });
    expect(mod.parseHookRequest("{").error).toMatch(/malformed/);
  });
});
describe("production server: Studio proxy", () => {
  it("forwards the allowlisted routes to the Studio target, and nothing else", async () => {
    hits.length = 0;
    const res = await request(app.url, "/api/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ legacyCode: "var a = 1;" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ parsed: true, via: "fake-studio" });
    expect(hits).toEqual([`POST /api/scan ${JSON.stringify({ legacyCode: "var a = 1;" }).length}`]);
    hits.length = 0;
    for (const p of ["/api/admin", "/api/apps/lazarus-crew/config", "/api/scan/../x"]) expect((await request(app.url, p, { method: "POST", body: "{}" })).status, p).toBe(404);
    expect((await request(app.url, "/api/scan")).status).toBe(405);
    expect(hits).toEqual([]);
  });
  it("answers 413 for a proxy body above 256 KB and 502 when the Studio is down", async () => {
    expect(mod.MAX_PROXY_BODY_BYTES).toBe(256 * 1024);
    const res = await request(app.url, "/api/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "a".repeat(mod.MAX_PROXY_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    const dead = await mod.startServer({ port: 0, host: "127.0.0.1", staticDir: tmp, target: "http://127.0.0.1:1" });
    try {
      const down = await request(dead.url, "/api/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(down.status).toBe(502);
      expect(((await down.json()) as { status: number }).status).toBe(502);
    } finally {
      await dead.close();
    }
  });
  it("rejects an insecure Studio target at start", async () => {
    await expect(mod.startServer({ port: 0, host: "127.0.0.1", staticDir: tmp, target: "http://lazarus.example" })).rejects.toThrow(/https/);
  });
});
describe("Crew Memory stays bounded for a public demo", () => {
  it("caps notes at 20 x 200 characters and falls back to the default state", () => {
    expect(MEMORY_LIMITS).toEqual({ maxNotes: 20, maxNoteChars: 200 });
    const flood = readMemory({ notes: Array.from({ length: 500 }, (_, i) => `rule ${i}`) });
    expect(flood.notes).toHaveLength(MEMORY_LIMITS.maxNotes);
    expect(readMemory({ notes: ["x".repeat(MEMORY_LIMITS.maxNoteChars + 1)] }).notes).toEqual([]);
    const full = readMemory({ notes: Array.from({ length: 20 }, (_, i) => `rule ${i}`) });
    expect(addNote(full, "one more")).toMatchObject({ ok: false });
    expect(addNote(DEFAULT_MEMORY, "y".repeat(MEMORY_LIMITS.maxNoteChars + 1))).toMatchObject({ ok: false });
    expect(readMemory(undefined)).toEqual(DEFAULT_MEMORY);
    expect(readMemory("garbage")).toEqual(DEFAULT_MEMORY);
  });
  it("keeps hosted page memory in the page, so a reload restores the default", () => {
    const mock = read("ui/preview/mock-sdk.tsx");
    expect(mock).toMatch(/let config: Record<string, unknown> = \{/);
    expect(mock).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
});
describe("render.yaml", () => {
  const doc = rec(parse(read("render.yaml")));
  const services = (doc["services"] as unknown[]).map(rec);
  const service = services[0] ?? {};
  it("defines one free Node web service with the /health check", () => {
    expect(services).toHaveLength(1);
    expect(service["type"]).toBe("web");
    expect(service["name"]).toBe("lazarus-kiro-crew");
    expect(service["runtime"]).toBe("node");
    expect(service["plan"]).toBe("free");
    expect(service["healthCheckPath"]).toBe("/health");
    expect(service["startCommand"]).toBe("npm start");
  });
  it("builds ui/dist/index.mjs and the hosted page with dev dependencies installed", () => {
    const build = String(service["buildCommand"]);
    expect(build).toMatch(/^npm install/);
    expect(build).toContain("build:render");
    const scripts = rec(readJson("package.json")["scripts"]);
    const chain = String(scripts["build:render"]);
    for (const name of chain.match(/build:\w+/g) ?? []) expect(scripts[name], name).toBeDefined();
    expect(String(scripts["build:ui"])).toContain("npm run build");
    expect(read("ui/vite.config.ts")).toContain('fileName: () => "index.mjs"');
    const env = Object.fromEntries((service["envVars"] as unknown[]).map(rec).map((e) => [e["key"], e["value"]]));
    expect(env["NPM_CONFIG_INCLUDE"]).toBe("dev");
    expect(env["LAZARUS_STUDIO_TARGET"]).toMatch(/^https:\/\//);
  });
  it("sets no PORT or secret (Render provides PORT)", () => {
    const keys = ((service["envVars"] as unknown[]).map(rec)).map((e) => String(e["key"]));
    expect(keys).not.toContain("PORT");
    expect(read("render.yaml")).not.toMatch(/secret|token|password/i);
  });
});
