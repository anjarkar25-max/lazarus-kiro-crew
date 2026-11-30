import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { PALETTE, CREST_TITLE, crestNode } from "../ui/src/crest.js";
import { BAND_COLOR, GAUGE_RADII, arcDash, gaugeNode, scoreBand } from "../ui/src/gauge.js";
import { pillarIconNode, stageLinkNode, stageNodeNode } from "../ui/src/glyphs.js";
import type { VerifyReport } from "../ui/src/lazarus-client.js";
import { PILLARS, PENALTY, RULE_IDS, RULE_META, RULE_RANGE, detectRules, ruleIdsIn, scoreOf, shieldOf, type RuleId } from "../ui/src/security-shield.js";
import { SPECIMENS } from "../ui/src/specimens.js";
import { DIFF_MAX_LINES, diffLines, highlightLines, linesText, significant, tokenClass, tokenize } from "../ui/src/syntax.js";
import { reactAttrName, serializeSvg, svgText, type SvgNode } from "../ui/src/svg-nodes.js";
import { CARD_CLASS, THEME_CSS } from "../ui/src/theme.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
const walk = (node: SvgNode | string): SvgNode[] => (typeof node === "string" ? [] : [node, ...node.children.flatMap(walk)]);
const spec = (id: string): string => SPECIMENS.find((s) => s.id === id)?.code ?? "";
/** A minimal XML well-formedness check: balanced, properly nested tags and quoted attributes. */
function wellFormed(xml: string): string | null {
  const body = xml.replace(/<\?xml[^>]*\?>/, "").replace(/<!--[\s\S]*?-->/g, "");
  const stack: string[] = [];
  const tag = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g;
  let last = 0;
  for (let m = tag.exec(body); m !== null; m = tag.exec(body)) {
    if (/[<>]/.test(body.slice(last, m.index))) return `stray angle bracket before offset ${m.index}`;
    last = m.index + m[0].length;
    if (m[4] === "/") continue;
    if (m[1] === "/") {
      if (stack.pop() !== m[2]) return `unbalanced </${m[2]}> at offset ${m.index}`;
    } else stack.push(m[2] ?? "");
  }
  if (/[<>]/.test(body.slice(last))) return "stray angle bracket after the last tag";
  return stack.length === 0 ? null : `unclosed <${stack[stack.length - 1]}>`;
}
const partialReport = (over: Partial<VerifyReport>): VerifyReport =>
  ({ name: "x", schema: {}, success: true, attempts: 1, fuzzRuns: 10, mutation: { ran: false, reason: "n/a" }, modernCode: "", ...over }) as VerifyReport;

describe("V29 Lazarus Brand Crest (inline SVG)", () => {
  const crest = crestNode(52);
  const markup = serializeSvg(crest);
  it("is a titled, labelled 64x64 vector with the violet and emerald palette", () => {
    expect(crest.tag).toBe("svg");
    expect(crest.attrs).toMatchObject({ viewBox: "0 0 64 64", width: 52, height: 52, role: "img", "aria-label": CREST_TITLE, "data-crest": "lazarus" });
    expect(svgText(crest)).toEqual([CREST_TITLE]);
    for (const c of [PALETTE.violet, PALETTE.emerald, PALETTE.slate950]) expect(markup, c).toContain(c);
    expect(walk(crest).filter((n) => n.tag === "path").length).toBeGreaterThanOrEqual(6);
    expect(walk(crest).filter((n) => n.tag === "circle").length).toBeGreaterThanOrEqual(4);
  });
  it("is well-formed, has no external reference, and every url(#id) points at a gradient it defines", () => {
    expect(wellFormed(markup)).toBeNull();
    expect(markup).not.toMatch(/https?:|href|<image|<script|@import|url\((?!#)/);
    const ids = new Set(walk(crest).flatMap((n) => (typeof n.attrs["id"] === "string" ? [n.attrs["id"]] : [])));
    const refs = [...markup.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(ids.has(r ?? ""), String(r)).toBe(true);
  });
  it("prefixes its gradient ids so two crests can share a page", () => {
    const other = serializeSvg(crestNode(24, "second"));
    expect(other).toContain('id="second-bg"');
    expect(other).not.toContain('id="lz-crest-bg"');
  });
  it("escapes text and attributes and maps SVG attribute names to React props", () => {
    expect(serializeSvg({ tag: "text", attrs: { title: 'a"b' }, children: ["<&>"] })).toBe('<text title="a&quot;b">&lt;&amp;&gt;</text>');
    expect(reactAttrName("stroke-width")).toBe("strokeWidth");
    expect(reactAttrName("class")).toBe("className");
    expect(reactAttrName("data-crest")).toBe("data-crest");
    expect(reactAttrName("aria-label")).toBe("aria-label");
    expect(reactAttrName("viewBox")).toBe("viewBox");
  });
});

describe("V29 Radial Security Gauge (inline SVG)", () => {
  it("draws a 270 degree arc: the full track is three quarters of the circumference and the dash scales with the score", () => {
    const full = arcDash(GAUGE_RADII.after, 100);
    expect(full.length).toBeCloseTo(2 * Math.PI * GAUGE_RADII.after * 0.75, 9);
    expect(arcDash(GAUGE_RADII.after, 50).length).toBeCloseTo(full.length / 2, 9);
    expect(arcDash(GAUGE_RADII.after, 0).length).toBe(0);
    expect(arcDash(GAUGE_RADII.after, 250).length).toBeCloseTo(full.length, 9);
    expect(arcDash(GAUGE_RADII.after, -5).length).toBe(0);
    expect(arcDash(GAUGE_RADII.after, Number.NaN).length).toBe(0);
  });
  it("bands the score: emerald from 90, amber from 70, crimson below", () => {
    expect([100, 90, 89, 70, 69, 0].map(scoreBand)).toEqual(["clear", "clear", "warn", "warn", "risk", "risk"]);
    expect(BAND_COLOR).toEqual({ clear: PALETTE.emerald, warn: PALETTE.amber, risk: PALETTE.crimson });
  });
  it("shows only the legacy arc before a live run, and both arcs after a verified run", () => {
    const legacy = gaugeNode({ before: 63, after: null, verified: false });
    expect(legacy.attrs).toMatchObject({ "data-gauge": "radial", "data-before": "63", "data-after": "none", role: "img" });
    expect(walk(legacy).filter((n) => n.attrs["data-arc"] !== undefined).map((n) => n.attrs["data-arc"])).toEqual(["before"]);
    expect(svgText(legacy)).toEqual(expect.arrayContaining(["63", "LEGACY RISK"]));
    const done = gaugeNode({ before: 26, after: 100, verified: true });
    expect(walk(done).filter((n) => n.attrs["data-arc"] !== undefined).map((n) => n.attrs["data-arc"])).toEqual(["before", "after"]);
    expect(svgText(done)).toEqual(expect.arrayContaining(["100", "VERIFIED"]));
    expect(String(done.attrs["aria-label"])).toContain("legacy risk 26 to resurrected 100");
    const after = walk(done).find((n) => n.attrs["data-arc"] === "after");
    expect(after?.attrs["stroke"]).toBe(PALETTE.emerald);
    expect(walk(done).find((n) => n.attrs["data-arc"] === "before")?.attrs["stroke"]).toBe(PALETTE.crimson);
    expect(wellFormed(serializeSvg(done))).toBeNull();
  });
  it("labels an unproven rewrite and a zero score without drawing a stray dot", () => {
    const unproven = gaugeNode({ before: 40, after: 40, verified: false });
    expect(svgText(unproven)).toContain("NOT PROVEN");
    const zero = gaugeNode({ before: 0, after: 0, verified: true });
    expect(walk(zero).some((n) => n.attrs["data-arc"] !== undefined)).toBe(false);
  });
  it("draws the glyphs of the shield strip and the timeline in the state colors", () => {
    for (const p of PILLARS) expect(serializeSvg(pillarIconNode(p.id, "risk")), p.id).toContain(PALETTE.crimson);
    expect(serializeSvg(pillarIconNode("memory-buffer", "clear"))).toContain(PALETTE.emerald);
    expect(serializeSvg(pillarIconNode("redos-eval", "warn"))).toContain(PALETTE.amber);
    expect(serializeSvg(stageNodeNode(0, "running"))).toContain("lz-node-halo");
    expect(svgText(stageNodeNode(1, "pending"))).toEqual(["2"]);
    expect(svgText(stageNodeNode(2, "done"))).toEqual([]);
    expect(stageLinkNode("done").attrs["data-link-from"]).toBe("done");
    expect(serializeSvg(stageLinkNode("pending"))).toContain("stroke-dasharray");
    expect(serializeSvg(stageLinkNode("done"))).not.toContain("stroke-dasharray");
  });
});

describe("V29 4-pillar Security Shield mapping (LAZ001 to LAZ013)", () => {
  it("has the four pillars, and every rule is in exactly one of them", () => {
    expect(PILLARS.map((p) => p.label)).toEqual(["Memory & Buffer", "Prototype & Leaks", "ReDoS & Eval", "Bitwise & Types"]);
    expect(RULE_IDS).toHaveLength(13);
    expect(RULE_IDS[0]).toBe("LAZ001");
    expect(RULE_IDS[12]).toBe("LAZ013");
    expect(RULE_RANGE).toBe("LAZ001\u2013LAZ013");
    const all = PILLARS.flatMap((p) => p.rules);
    expect([...all].sort()).toEqual([...RULE_IDS].sort());
    expect(new Set(all).size).toBe(13);
    for (const p of PILLARS) for (const r of p.rules) expect(RULE_META[r].pillar).toBe(p.id);
    expect(PILLARS.find((p) => p.id === "memory-buffer")?.rules).toContain("LAZ011");
    expect(PILLARS.find((p) => p.id === "prototype-leaks")?.rules).toEqual(expect.arrayContaining(["LAZ008", "LAZ009"]));
    expect(PILLARS.find((p) => p.id === "redos-eval")?.rules).toEqual(["LAZ012", "LAZ013"]);
    expect(PILLARS.find((p) => p.id === "bitwise-types")?.rules).toEqual(expect.arrayContaining(["LAZ001", "LAZ010"]));
  });
  it("detects every rule from a minimal snippet", () => {
    const cases: Record<RuleId, string> = {
      LAZ001: "x = n | 0;",
      LAZ002: "function f(cb) { cb(null, 1); }",
      LAZ003: "Meter.prototype.go = 1;",
      LAZ004: "var a = 1;",
      LAZ005: 'const m = require("./other");',
      LAZ006: "function f( { return 1;",
      LAZ007: "p.then(function (v) { return v; });",
      LAZ008: "function f() { total = 1; return total; }",
      LAZ009: "for (var k in s) { t[k] = s[k]; }",
      LAZ010: "if (a == b) {}",
      LAZ011: "const b = new Buffer(8);",
      LAZ012: "eval(code);",
      LAZ013: "const re = /^([a-z0-9]+)+$/;",
    };
    for (const id of RULE_IDS) expect(detectRules(cases[id]), id).toContain(id);
    expect(detectRules("const b = Buffer.alloc(8); const total = [1, 2].reduce((a, c) => a + c, 0); total === 3;")).toEqual([]);
  });
  it("ignores rule-like text in comments and strings", () => {
    expect(detectRules('// var x = a | 0; new Buffer(1); eval(x)\nconst s = "var a == b | 0 .prototype eval(x)";\nconst t = `new Buffer(8)`;')).toEqual([]);
  });
  it("scores 100 minus 25 per high, 12 per medium and 6 per low rule, counted once, never below 0", () => {
    expect(PENALTY).toEqual({ high: 25, medium: 12, low: 6 });
    expect(scoreOf([])).toBe(100);
    expect(scoreOf(["LAZ009"])).toBe(75);
    expect(scoreOf(["LAZ001", "LAZ001"])).toBe(88);
    expect(scoreOf(["LAZ010"])).toBe(94);
    expect(scoreOf(RULE_IDS)).toBe(0);
  });
  it("reads each built-in specimen: its signature rule fires in the right pillar", () => {
    expect(detectRules(spec("legacyLeakyMutator"))).toContain("LAZ008");
    expect(detectRules(spec("legacyUnsafeMerge"))).toContain("LAZ009");
    expect(detectRules(spec("legacyBufferPacket"))).toContain("LAZ011");
    expect(detectRules(spec("legacyRedosValidator"))).toContain("LAZ013");
    expect(detectRules(spec("stringHash32"))).toContain("LAZ001");
    expect(detectRules(spec("legacyReadConfigCb"))).toContain("LAZ002");
    expect(detectRules(spec("legacySubclassMeter"))).toContain("LAZ003");
    expect(detectRules(spec("legacyPromiseChain"))).toContain("LAZ007");
    for (const s of SPECIMENS) expect(detectRules(s.code), `${s.id} must tokenize as balanced, parseable code`).not.toContain("LAZ006");
    expect(shieldOf({ legacyCode: spec("legacyRedosValidator"), report: null }).pillars.find((p) => p.id === "redos-eval")).toMatchObject({ state: "risk", word: "CRITICAL", firing: ["LAZ013"] });
  });
  it("lights pillars amber or crimson while rules fire, and the other pillars stay emerald CLEAR", () => {
    const v = shieldOf({ legacyCode: "var x = (n / 2) | 0; x;", report: null });
    expect(v.mode).toBe("legacy");
    expect(v.afterScore).toBeNull();
    expect(v.beforeScore).toBe(76);
    const by = Object.fromEntries(v.pillars.map((p) => [p.id, p]));
    expect(by["memory-buffer"]).toMatchObject({ state: "warn", word: "WARNING", firing: ["LAZ004"] });
    expect(by["bitwise-types"]).toMatchObject({ state: "warn", firing: ["LAZ001"] });
    expect(by["prototype-leaks"]).toMatchObject({ state: "clear", word: "CLEAR", fixed: false });
    expect(by["redos-eval"]).toMatchObject({ state: "clear", word: "CLEAR" });
    const crimson = shieldOf({ legacyCode: spec("legacyBufferPacket"), report: null });
    expect(crimson.pillars.find((p) => p.id === "memory-buffer")).toMatchObject({ state: "risk", word: "CRITICAL" });
  });
  it("turns emerald CLEAR (fixed) after a proven rewrite, and scores the resurrected code", () => {
    const merge = spec("legacyUnsafeMerge");
    const guarded = 'function merge(t, s) {\n  for (const key in s) {\n    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;\n    t[key] = s[key];\n  }\n  return t;\n}\n';
    const v = shieldOf({ legacyCode: merge, report: partialReport({ success: true, modernCode: guarded }) });
    expect(v.mode).toBe("verified");
    expect(v.beforeRules).toContain("LAZ009");
    expect(v.afterRules).not.toContain("LAZ009");
    expect(v.afterScore).toBeGreaterThan(v.beforeScore);
    expect(v.pillars.find((p) => p.id === "prototype-leaks")).toMatchObject({ state: "clear", word: "CLEAR", fixed: true, firing: [] });
    const clean = shieldOf({ legacyCode: merge, report: partialReport({ success: true, modernCode: "export const ok = 1;\n" }) });
    expect(clean.afterScore).toBe(100);
    expect(clean.pillars.every((p) => p.state === "clear")).toBe(true);
  });
  it("keeps a pillar lit when the rewrite still has the problem, and keeps the legacy state when parity is not proven", () => {
    const still = shieldOf({ legacyCode: "total = 0;", report: partialReport({ success: true, modernCode: "total = 0;" }) });
    expect(still.pillars.find((p) => p.id === "prototype-leaks")).toMatchObject({ state: "risk", fixed: false, firing: ["LAZ008"] });
    const unproven = shieldOf({ legacyCode: "total = 0;", report: partialReport({ success: false, modernCode: "let total = 0;" }) });
    expect(unproven.mode).toBe("unproven");
    expect(unproven.afterScore).toBeNull();
    expect(unproven.afterRules).toBeNull();
    expect(unproven.pillars.find((p) => p.id === "prototype-leaks")).toMatchObject({ state: "risk", fixed: false });
  });
  it("does not keep LAZ001 lit for int32 operations that a proven rewrite preserves", () => {
    const v = shieldOf({ legacyCode: spec("stringHash32"), report: partialReport({ success: true, modernCode: "let h = 0;\nfor (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;\nh;\n" }) });
    expect(v.beforeRules).toContain("LAZ001");
    expect(v.afterRules).not.toContain("LAZ001");
    expect(v.pillars.find((p) => p.id === "bitwise-types")).toMatchObject({ state: "clear", fixed: true });
  });
  it("names the rule ids in hook reasons, in rule order, once each", () => {
    expect(ruleIdsIn("LAZ013 catastrophic ... and LAZ009 prototype, LAZ009 again, LAZ099, XLAZ011")).toEqual(["LAZ009", "LAZ013"]);
    expect(ruleIdsIn("")).toEqual([]);
    expect(ruleIdsIn("exit 0 \u00b7 ALLOWED (Parity + Purity + Ed25519 Verified)")).toEqual([]);
  });
});

describe("V29 syntax highlighter: tokens wrap the code and never change its text", () => {
  const SAMPLES = [
    ...SPECIMENS.map((s) => s.code),
    "",
    "\n\n",
    "a\r\nb\r\n",
    "const re = /ab+c/gi, d = a / b / c;",
    "return /x/.test(s) ? a / 2 : 1 / 3;",
    "const t = `line1\n${a + `nested ${b}`}\nline3`;",
    'const s = "unterminated\nnext();',
    "/* never closed",
    "`never closed",
    "x = 0x1F + 1_000n + .5e-3 + 1e10;",
    "caf\u00e9 = '\u{1F600}'; \u{1F600};",
    "#!/usr/bin/env node\n@decorator class A<T> { x: Map<string, number> = new Map(); }",
    "a?.b ?? c; a ||= b; a >>>= 1; x ** y; ...rest; (a) => a",
    "\\ \u0000 \u2028 \ufeff",
  ];
  it("is lossless for every specimen and for hostile samples (whole tokens and line-split tokens)", () => {
    for (const code of SAMPLES) {
      expect(tokenize(code).map((t) => t.text).join(""), JSON.stringify(code.slice(0, 40))).toBe(code);
      expect(linesText(highlightLines(code)), JSON.stringify(code.slice(0, 40))).toBe(code);
      for (const t of tokenize(code)) expect(t.text.length).toBeGreaterThan(0);
    }
  });
  it("is lossless and never throws for 1,000 seeded random strings", () => {
    const alphabet = "\"'`/*\\\n\r\t {}()[]<>=!+-.,;:?|&^~%$#@0123456789abcxyz_\u00e9\u{1F600}";
    let seed = 20240229;
    const next = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let n = 0; n < 1000; n++) {
      const chars = Array.from(alphabet);
      const len = next() % 90;
      let code = "";
      for (let i = 0; i < len; i++) code += chars[next() % chars.length] ?? "";
      expect(tokenize(code).map((t) => t.text).join(""), JSON.stringify(code)).toBe(code);
      expect(linesText(highlightLines(code)), JSON.stringify(code)).toBe(code);
    }
  });
  it("classifies the common JavaScript and TypeScript tokens", () => {
    const types = (code: string): string[] => significant(tokenize(code)).map((t) => `${t.type}:${t.text}`);
    expect(types("const n = 42; // note")).toEqual(["keyword:const", "ident:n", "punct:=", "number:42", "punct:;"]);
    expect(types("return /a[/]b/g.test(x)")).toEqual(["keyword:return", "regex:/a[/]b/g", "punct:.", "function:test", "punct:(", "ident:x", "punct:)"]);
    expect(types("a / b / c")).toEqual(["ident:a", "punct:/", "ident:b", "punct:/", "ident:c"]);
    expect(types("(a + b) / 2")).toContain("punct:/");
    expect(types("x.length + y(1)")).toEqual(["ident:x", "punct:.", "property:length", "punct:+", "function:y", "punct:(", "number:1", "punct:)"]);
    expect(types("let v: string = null;")).toEqual(["keyword:let", "ident:v", "punct::", "type:string", "punct:=", "constant:null", "punct:;"]);
    expect(types("new Map()")).toEqual(["keyword:new", "function:Map", "punct:(", "punct:)"]);
    expect(types('a >>> 0 === "x"')).toEqual(["ident:a", "punct:>>>", "number:0", "punct:===", 'string:"x"']);
    expect(tokenize("// c\n/* d */").filter((t) => t.type === "comment").map((t) => t.text)).toEqual(["// c", "/* d */"]);
    expect(tokenize("'a\\'b'")).toEqual([{ type: "string", text: "'a\\'b'" }]);
    expect(tokenize("`a\nb`")).toEqual([{ type: "string", text: "`a\nb`" }]);
  });
  it("flags unterminated strings, templates and block comments, and nothing else", () => {
    expect(tokenize('"open').some((t) => t.unterminated === true)).toBe(true);
    expect(tokenize("`open").some((t) => t.unterminated === true)).toBe(true);
    expect(tokenize("/* open").some((t) => t.unterminated === true)).toBe(true);
    expect(tokenize('"closed" `closed` /* closed */').some((t) => t.unterminated === true)).toBe(false);
  });
  it("maps token types to .tok-* classes (whitespace and plain identifiers have none)", () => {
    expect(tokenClass("keyword")).toBe("tok-keyword");
    expect(tokenClass("string")).toBe("tok-string");
    expect(tokenClass("comment")).toBe("tok-comment");
    expect(tokenClass("ws")).toBeUndefined();
    expect(tokenClass("ident")).toBeUndefined();
    for (const cls of ["keyword", "string", "comment", "number", "regex", "function", "property", "type", "constant", "punct"]) expect(THEME_CSS, cls).toContain(`.tok-${cls}`);
  });
  it("uses the Tokyo Night palette", () => {
    for (const [cls, color] of [["keyword", "#bb9af7"], ["string", "#9ece6a"], ["function", "#7aa2f7"], ["comment", "#565f89"], ["number", "#ff9e64"], ["type", "#2ac3de"], ["property", "#73daca"]] as const) {
      expect(THEME_CSS, cls).toMatch(new RegExp(`\\.tok-${cls}[^{]*\\{[^}]*color:${color}`));
    }
  });
  it("splits a multi-line token at its line breaks and keeps its type on every piece", () => {
    const lines = highlightLines("/* a\nb */\nx");
    expect(lines).toHaveLength(3);
    expect(lines[0]?.tokens).toEqual([{ type: "comment", text: "/* a" }]);
    expect(lines[1]?.tokens).toEqual([{ type: "comment", text: "b */" }]);
    expect(lines[2]?.tokens.map((t) => t.text)).toEqual(["x"]);
  });
  it("tokenizes a 64,000 character specimen in well under a second", () => {
    const big = "var a = (n / 2) | 0; // x\n".repeat(2500);
    expect(big.length).toBeGreaterThan(60_000);
    const t0 = performance.now();
    expect(tokenize(big).map((t) => t.text).join("")).toBe(big);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("V29 line diff for the Before / After view", () => {
  it("marks removed lines in Before and added lines in After, and ignores indentation", () => {
    const d = diffLines("a\nb\nc", "a\n  b\nx\nc");
    expect(d.skipped).toBe(false);
    expect(d.before).toEqual(["same", "same", "same"]);
    expect(d.after).toEqual(["same", "same", "add", "same"]);
    const e = diffLines("var x = 1;\nreturn x;", "const x = 1;\nreturn x;");
    expect(e.before).toEqual(["del", "same"]);
    expect(e.after).toEqual(["add", "same"]);
  });
  it("returns one mark per line, all equal for equal input, and skips oversized input", () => {
    const code = spec("legacyLeakyMutator");
    const same = diffLines(code, code);
    expect(same.before.every((m) => m === "same")).toBe(true);
    expect(same.before).toHaveLength(code.split("\n").length);
    const big = "x\n".repeat(DIFF_MAX_LINES + 1);
    expect(diffLines(big, "y")).toMatchObject({ skipped: true });
    expect(diffLines("", "")).toEqual({ before: ["same"], after: ["same"], skipped: false });
  });
});

describe("V29 docs/crew-banner.svg", () => {
  const svg = read("docs/crew-banner.svg");
  it("is a well-formed 1200x400 SVG with a title and description", () => {
    expect(wellFormed(svg)).toBeNull();
    expect(svg).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<svg /);
    expect(svg).toContain('width="1200"');
    expect(svg).toContain('height="400"');
    expect(svg).toContain('viewBox="0 0 1200 400"');
    expect(svg).toContain("<title");
    expect(svg).toContain("<desc");
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
  });
  it("says what the README promises", () => {
    for (const s of ["Lazarus Kiro Crew", "3 Autonomous Agents", "Fail-Closed PreToolUse Hook LAZ001\u2013LAZ013", "10 Specimens", "Signed Audit Ledger", "Cross-Session Memory"]) expect(svg, s).toContain(s);
    expect(SPECIMENS).toHaveLength(10);
  });
  it("is dark-mode, self-contained vector art: no script, image, font file, link or external reference", () => {
    expect(svg).toContain("#070b14");
    expect(svg).not.toMatch(/<script|<image|<foreignObject|<style|@import|@font-face|<a[\s>]|href=|xlink:|on\w+=|url\((?!#)/i);
    const urls = [...svg.matchAll(/https?:\/\/[^\s"')]+/g)].map((m) => m[0]);
    expect(urls).toEqual(["http://www.w3.org/2000/svg"]);
    const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of svg.matchAll(/url\(#([^)]+)\)/g)) expect(ids.has(m[1] ?? ""), String(m[1])).toBe(true);
    expect(svg.length).toBeLessThan(20_000);
  });
  it("keeps every pill inside the canvas", () => {
    for (const m of svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" rx="23"/g)) {
      expect(Number(m[1]) + Number(m[3])).toBeLessThanOrEqual(1200 - 64);
      expect(Number(m[2]) + Number(m[4])).toBeLessThanOrEqual(400);
    }
  });
});

describe("V29 wiring: dashboard source, bundle, styles and docs", () => {
  const app = read("ui/src/App.tsx");
  const visuals = read("ui/src/visuals.tsx");
  const bundle = read("ui/dist/index.mjs");
  const NEW_SRC = ["crest.ts", "gauge.ts", "glyphs.ts", "security-shield.ts", "svg-nodes.ts", "syntax.ts", "theme.ts", "visuals.tsx"];
  it("adds no runtime or dev dependency and no external resource", () => {
    expect(Object.keys((JSON.parse(read("package.json")) as { dependencies?: object }).dependencies ?? {})).toEqual([]);
    expect(Object.keys((JSON.parse(read("ui/package.json")) as { devDependencies: object }).devDependencies).sort()).toEqual(["@types/react", "@vitejs/plugin-react", "lucide-react", "typescript", "vite"]);
    for (const f of NEW_SRC) {
      const text = read(`ui/src/${f}`);
      expect(text, f).not.toMatch(/https?:\/\/|@import|@font-face|\burl\((?!#)|dangerouslySetInnerHTML|@ts-ignore|:\s*any\b|<any>/);
      expect(text, f).not.toMatch(/preview|mock-sdk|mock-ui/i);
    }
    expect(THEME_CSS).not.toMatch(/url\(|@import|@font-face/);
  });
  it("the page renders the header with the four pills, the crest, the gauge and shield, the code views and the timeline", () => {
    for (const s of ["<ThemeRoot>", "<MissionHeader specimens={SPECIMENS.length} />", "<SecurityPanel view={shield} />", "shieldOf({ legacyCode: code, report })", "<CodeCompare before={code}", "<HandoffTimeline stages={stages} />", "<HookResultRow testId=\"hook-gate-before\"", "<HookResultRow testId=\"hook-gate-after\""]) expect(app, s).toContain(s);
    for (const s of ["{specimens} Specimens", "{RULE_RANGE}", "Fail-Closed PreToolUse", "Ed25519 Signed", "crestNode(", 'data-testid="brand-crest"', "EXIT {exit}", 'exit === 2 ? "BLOCKED" : "ALLOWED"', "Legacy Risk", "Resurrected Verified", "data-pillar={p.id}", "data-state={p.state}", "navigator?.clipboard", "writeText(code)"]) expect(visuals, s).toContain(s);
    expect(app).not.toContain("dangerouslySetInnerHTML");
    expect(CARD_CLASS).toBe("mb-6 lz-card");
  });
  it("keeps the raw code in the DOM: the highlighted <pre> holds only the tokens and line breaks, and Copy writes the raw string", () => {
    const view = visuals.slice(visuals.indexOf("export function CodeView"), visuals.indexOf("export function CodeCompare"));
    expect(view).toContain("{t.text}");
    expect(view).toContain('{i < lines.length - 1 ? "\\n" : ""}');
    expect(view).toContain("writeText(code)");
    expect(view).not.toMatch(/replace\(|trim\(|toUpperCase/);
  });
  it("styles the exit badges crimson and emerald and has the surface, halo and reduced-motion rules", () => {
    expect(THEME_CSS).toMatch(/\.lz-exit\[data-exit="2"\]\{[^}]*239,68,68/);
    expect(THEME_CSS).toMatch(/\.lz-exit\[data-exit="0"\]\{[^}]*16,185,129/);
    expect(THEME_CSS).toMatch(/\.lz-card\{[^}]*inset 0 1px 0/);
    expect(THEME_CSS).toContain("prefers-reduced-motion");
    expect(THEME_CSS).toContain("@keyframes lz-pulse");
    expect(THEME_CSS).toMatch(/\.lz-pillar\[data-state="warn"\]/);
    expect(THEME_CSS).toMatch(/\.lz-pillar\[data-state="risk"\]/);
    expect(THEME_CSS).toMatch(/\.lz-pillar\[data-state="clear"\]/);
    expect(THEME_CSS).toContain("minmax(");
  });
  it("the committed bundle carries the V29 UI, stays one ES module with external host imports, and has no external URL", () => {
    const ast = parse(bundle, { ecmaVersion: "latest", sourceType: "module" });
    expect(ast.body.filter((n) => n.type === "ImportDeclaration").map((n) => String(n.source.value)).sort()).toEqual(["@kirocrew/app-sdk", "@kirocrew/app-sdk/ui", "lucide-react", "react", "react/jsx-runtime"]);
    for (const s of ["Lazarus Brand Crest", "Fail-Closed PreToolUse", "Ed25519 Signed", "Legacy Risk", "Resurrected Verified", "Memory & Buffer", "Prototype & Leaks", "ReDoS & Eval", "Bitwise & Types", "tok-", "lz-exit", "lz-timeline", "BLOCKED", "ALLOWED", "LAZ001\u2013LAZ013"]) expect(bundle, s).toContain(s);
    expect(bundle).not.toMatch(/@import|@font-face|\burl\((?!#)/);
    const external = [...bundle.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]);
    expect(external.filter((u) => !/lazarus-yf0a\.onrender\.com|localhost|127\.0\.0\.1|kiro\.dev|github\.com|studio\.example|lazarus\.example/.test(u))).toEqual([]);
  });
  it("README embeds the banner at the top and has the 30-Second Judge Verification Guide and an exact test count", () => {
    const readme = read("README.md");
    expect(readme.indexOf("docs/crew-banner.svg")).toBeGreaterThan(-1);
    expect(readme.indexOf("docs/crew-banner.svg")).toBeLessThan(readme.indexOf("An installable"));
    expect(readme).toMatch(/!\[Lazarus Kiro Crew[^\]]*\]\(docs\/crew-banner\.svg\)/);
    expect(readme).toContain("30-Second Judge Verification Guide");
    expect(readme).toMatch(/\*\*\d+ passing tests\*\*/);
    for (const s of ["npm test", "npm run typecheck", "npm run preview", "EXIT 2", "EXIT 0"]) expect(readme, s).toContain(s);
    expect(fs.existsSync(path.join(root, "docs", "crew-banner.svg"))).toBe(true);
  });
});
