import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { HandoffBanner } from "../ui/src/handoff-banner.js";
import { MAX_PARAM_CHARS, STUDIO_URL, findSpecimen, parseHandoff, parseParity, parseRules, runHandoffGate, type Handoff } from "../ui/src/handoff.js";
import { SPECIMENS } from "../ui/src/specimens.js";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
interface Server {
  renderToStaticMarkup(element: unknown): string;
}
// react-dom has no type declarations at the repo root, so it is loaded by a computed specifier and typed locally.
const serverModule = "react-dom/server";
const reactModule = "react";
const { renderToStaticMarkup } = (await import(serverModule)) as Server;
const { createElement } = (await import(reactModule)) as { createElement(type: unknown, props: unknown): unknown };
const html = (h: Handoff): string => renderToStaticMarkup(createElement(HandoffBanner, { handoff: h, code: "var a = 1;", onDismiss: () => undefined }));
const must = (search: string): Handoff => {
  const h = parseHandoff(search);
  if (h === null) throw new Error(`expected a handoff for ${search}`);
  return h;
};
describe("query parsing", () => {
  it("parses the full Studio handoff", () => {
    const h = must("?specimen=legacyFrankensteinEngine&parity=100&rules=LAZ009,LAZ011,LAZ013&source=lazarus-studio");
    expect(h).toEqual({ fromStudio: true, specimen: "legacyFrankensteinEngine", specimenRejected: false, parity: "100%", rules: ["LAZ009", "LAZ011", "LAZ013"] });
  });
  it("accepts 100%, decimals and lower-case rule ids, and orders and de-duplicates rules", () => {
    expect(parseParity("100%")).toBe("100%");
    expect(parseParity("99.5")).toBe("99.5%");
    expect(parseParity("0")).toBe("0%");
    expect(parseRules("laz013, LAZ009,LAZ009 ,LAZ001")).toEqual(["LAZ001", "LAZ009", "LAZ013"]);
  });
  it("rejects out-of-range or malformed parity", () => {
    for (const bad of ["101", "100.123", "-5", "1e2", "abc", "", "100%%", "<b>100</b>"]) expect(parseParity(bad)).toBeNull();
  });
  it("drops unknown rule ids", () => {
    expect(parseRules("LAZ014,LAZ000,LAZ9,<script>,LAZ011")).toEqual(["LAZ011"]);
  });
  it("shows the banner for source alone or for a specimen alone", () => {
    expect(parseHandoff("?source=lazarus-studio")).toMatchObject({ fromStudio: true, specimen: null, parity: null, rules: [] });
    expect(parseHandoff("?specimen=stringHash32")).toMatchObject({ fromStudio: false, specimen: "stringHash32" });
  });
  it("ignores an unknown source value", () => {
    expect(parseHandoff("?source=evil&parity=100")).toBeNull();
  });
  it("preloads a known specimen case-insensitively and ignores unknown ids", () => {
    expect(findSpecimen("legacyfrankensteinengine")?.id).toBe("legacyFrankensteinEngine");
    expect(findSpecimen("notASpecimen")).toBeUndefined();
    expect(findSpecimen(null)).toBeUndefined();
  });
});
describe("no query parameters", () => {
  it("returns no handoff, so no banner is rendered", () => {
    for (const s of ["", "?", "?foo=bar", "?parity=100&rules=LAZ009", "?specimen="]) expect(parseHandoff(s)).toBeNull();
  });
  it("App.tsx renders the banner only for a non-null handoff and keeps the default launcher specimen", () => {
    const app = read("ui/src/App.tsx");
    expect(app).toContain("handoff !== null && handoffShown &&");
    expect(app).toContain("?? SPECIMENS[0]");
    expect(app).toContain("window.location.search");
  });
});
describe("XSS sanitization", () => {
  const attacks = [
    "<script>alert(1)</script>",
    "x\" onmouseover=\"alert(1)",
    "\" onmouseover=alert(1) x=\"",
    "<img src=x onerror=alert(1)>",
    "javascript:alert(1)",
    "a b",
    "a/../b",
    "legacy<b>x</b>",
  ];
  it.each(attacks)("never accepts %s as a specimen", (attack) => {
    const h = must(`?source=lazarus-studio&specimen=${encodeURIComponent(attack)}`);
    expect(h.specimen).toBeNull();
    expect(h.specimenRejected).toBe(true);
    const out = html(h);
    expect(out).not.toContain("<script");
    expect(out).not.toContain("onmouseover");
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("alert(1)");
    expect(out).toContain("specimen name rejected");
  });
  it.each(attacks)("never accepts %s as rules or parity", (attack) => {
    const h = must(`?source=lazarus-studio&rules=${encodeURIComponent(`LAZ009,${attack}`)}&parity=${encodeURIComponent(attack)}`);
    expect(h.rules).toEqual(["LAZ009"]);
    expect(h.parity).toBeNull();
    const out = html(h);
    expect(out).not.toMatch(/<script|onmouseover|onerror|alert\(1\)/);
  });
  it("ignores values over the length cap", () => {
    const long = "a".repeat(MAX_PARAM_CHARS + 1);
    expect(parseHandoff(`?specimen=${long}`)).toBeNull();
    expect(must(`?source=lazarus-studio&specimen=${long}`).specimen).toBeNull();
    expect(parseHandoff(`?source=lazarus-studio&x=${"a".repeat(5000)}`)).toBeNull();
  });
  it("renders only allowlisted text, with a constant return link", () => {
    const out = html(must("?specimen=legacyFrankensteinEngine&parity=100%25&rules=LAZ009,LAZ011,LAZ013&source=lazarus-studio&return=https://evil.example"));
    expect(out).toContain('id="studioHandoffBanner"');
    expect(out).toContain("Live Handoff from Lazarus Studio");
    expect(out).toContain(">legacyFrankensteinEngine<");
    expect(out).toContain("100% parity");
    for (const r of ["LAZ009", "LAZ011", "LAZ013"]) expect(out).toContain(`data-rule="${r}"`);
    expect(out).toContain(`href="${STUDIO_URL}"`);
    expect(out).toContain("\u2190 Return to Lazarus Studio");
    expect(out).toContain("Dismiss");
    expect(out).toContain("Run PreToolUse Gate for This Specimen");
    expect(out).not.toContain("evil.example");
    expect(out.match(/href="/g)).toHaveLength(1);
  });
  it("uses no raw-HTML sink in the bridge sources", () => {
    for (const rel of ["ui/src/handoff.ts", "ui/src/handoff-banner.ts"]) {
      const src = read(rel);
      expect(src).not.toMatch(/innerHTML|outerHTML|dangerouslySetInnerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    }
    expect(read("ui/src/App.tsx")).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });
});
describe("PreToolUse gate quick action", () => {
  it("blocks the Frankenstein specimen with EXIT 2 and confirms flagged rules the hook detects", () => {
    const code = findSpecimen("legacyFrankensteinEngine")?.code ?? "";
    const gate = runHandoffGate(code, ["LAZ008", "LAZ009", "LAZ013"]);
    expect(gate.side.exit).toBe(2);
    expect(gate.side.line).toContain("BLOCKED");
    expect(gate.confirmed).toContain("LAZ008");
    expect(gate.confirmed).not.toContain("LAZ013");
  });
  it("blocks the Buffer specimen on LAZ011 and fails closed on an unverified export", () => {
    const buffer = findSpecimen("legacyBufferPacket")?.code ?? "";
    expect(runHandoffGate(buffer, ["LAZ011"]).confirmed).toEqual(["LAZ011"]);
    const clean = runHandoffGate("export const a = 1;", ["LAZ011"]);
    expect(clean.side.exit).toBe(2);
    expect(clean.confirmed).toEqual([]);
  });
  it("every built-in specimen can be preloaded by id", () => {
    for (const s of SPECIMENS) expect(findSpecimen(s.id)?.code).toBe(s.code);
  });
});
describe("deployment is unchanged", () => {
  it("adds no runtime dependency", () => {
    const pkg = JSON.parse(read("package.json")) as Record<string, unknown>;
    expect(pkg["dependencies"]).toBeUndefined();
  });
  it("keeps /health and render.yaml", async () => {
    const render = read("render.yaml");
    expect(render).toContain("healthCheckPath: /health");
    expect(render).toContain("plan: free");
    const mod = (await import(pathToFileURL(path.join(root, "scripts", "server.mjs")).href)) as { startServer(o: { port: number; host: string }): Promise<{ url: string; close(): Promise<void> }> };
    const app = await mod.startServer({ port: 0, host: "127.0.0.1" });
    try {
      const body = await new Promise<string>((resolve, reject) => {
        http.get(`${app.url}/health`, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve(`${res.statusCode ?? 0} ${Buffer.concat(chunks).toString("utf8")}`));
        }).on("error", reject);
      });
      expect(body.startsWith("200 ")).toBe(true);
      expect(JSON.parse(body.slice(4))).toMatchObject({ status: "ok", app: "lazarus-kiro-crew", hookGate: "fail-closed" });
    } finally {
      await app.close();
    }
  });
});
