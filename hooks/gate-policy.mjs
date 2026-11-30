// Lazarus Crew gate policy: the one deterministic evaluator behind the PreToolUse guardrail hook
// (hooks/pretooluse-lazarus-gate.mjs) and the dashboard's "Test PreToolUse Hook" control.
//
// Pure ESM, no npm dependency and no `node:` import, so Node runs it as is and the Vite build can bundle it into the dashboard.
// The detectors are text heuristics, not a parser: they blank comments and string contents, then look for the two legacy risks
// Lazarus reports as SARIF rules. The Lazarus Studio's AST audit stays the authority; this gate is the cheap last line before a write.
//
//   LAZ008  an assignment to an undeclared name (leaks onto the global object in sloppy ES5, throws in strict ES2022)
//   LAZ009  an unguarded key-copy loop (for (k in src) dst[k] = ...) or a direct __proto__ / constructor.prototype write
//   LAZ011  new Buffer(...) (DEP0005: uninitialized memory and a guessed argument type)
//   LAZ012  eval(...), new Function(...) or Function(...) (dynamic code injection)
//   LAZ013  a regex with a catastrophic nested quantifier such as /^([a-z0-9]+)+$/ (RegexDenialOfService, CWE-1333); always on
// LAZ011 and LAZ012 follow the Crew Memory flags (blockDeprecatedBufferCtor, blockDynamicEval); both are on unless a flag is explicitly false.

export const GATE_ID = "lazarus-pretooluse/1";
export const MAX_SCAN_CHARS = 2_000_000;
const MAX_DEPTH = 6;

/** Keys of a tool input whose string values are scanned as code. */
export const CODE_KEYS = ["content", "file_text", "fileText", "new_str", "newStr", "text", "code", "source", "patch", "diff", "body", "legacyCode", "modernCode"];
const PATH_KEYS = ["path", "file_path", "filePath", "filename", "target", "destination", "output"];
const TOOL_KEYS = ["tool_name", "toolName", "tool", "name"];
const INPUT_KEYS = ["tool_input", "toolInput", "input", "arguments", "args", "parameters"];

const WRITE_TOOL = /write|edit|create|replace|append|patch|insert|save|export|bundle|commit|push/i;
const EXPORT_TOOL = /export|bundle|zip/i;
const EXPORT_PATH = /(^|[\\/])(resurrected\.(ts|mjs)|resurrection\.patch)$|\.zip$/i;

const NOT_LEAKS = new Set(["module", "exports", "require", "globalThis", "window", "self", "global", "this", "arguments", "undefined", "NaN", "Infinity"]);
const CONTROL_HEADS = new Set(["if", "for", "while", "switch", "with", "return", "typeof", "catch"]);

const ID = "[A-Za-z_$][\\w$]*";
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------------------
// Source preparation: blank comments (and optionally string contents) without moving any offset
// ---------------------------------------------------------------------------
/** A copy of `code` with comments replaced by spaces, and string and template contents too when `keepStrings` is false. Offsets and newlines are kept. */
export function blank(code, keepStrings) {
  let out = "";
  let i = 0;
  const n = code.length;
  const pad = (ch) => (ch === "\n" || ch === "\r" ? ch : " ");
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

/** Index of the bracket that closes the one at `open`, or -1. */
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

// ---------------------------------------------------------------------------
// LAZ008: undeclared global leaks
// ---------------------------------------------------------------------------
const CONTINUES = ",=+-*/%&|^<>?:(";

function declaredNames(s) {
  const declared = new Set();
  for (const m of s.matchAll(new RegExp(`\\bfunction\\s*\\*?\\s*(${ID})?\\s*\\(([^)]*)\\)`, "g"))) {
    if (m[1] !== undefined) declared.add(m[1]);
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

/** Reads `a = 1, b, {c, d} = e` after a var / let / const keyword. */
function readDeclarators(s, from, declared) {
  let i = from;
  const n = s.length;
  for (;;) {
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

/** LAZ008: every undeclared name that the code assigns. Returns `{ name, line }`, one per name. */
export function findGlobalLeaks(code) {
  const s = blank(code, false);
  const declared = declaredNames(s);
  const found = new Map();
  const assign = new RegExp(`(^|[;{}\\n)]|\\belse\\b|\\bdo\\b)[ \\t\\r\\n]*(${ID})[ \\t]*(?:\\*\\*=|<<=|>>>=|>>=|[+\\-*/%&|^]=|=(?![=>]))`, "g");
  for (const m of s.matchAll(assign)) {
    const name = m[2];
    if (name === undefined || declared.has(name) || NOT_LEAKS.has(name) || found.has(name)) continue;
    const at = m.index + m[0].indexOf(name, m[1].length);
    found.set(name, lineAt(s, at));
  }
  return [...found].map(([name, line]) => ({ name, line }));
}

// ---------------------------------------------------------------------------
// LAZ009: prototype pollution
// ---------------------------------------------------------------------------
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

/** LAZ009: unguarded key-copy loops and direct writes to `__proto__` or a constructor prototype. Returns `{ line, message }`. */
export function findProtoPollution(code) {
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
    [/\bObject\s*\.\s*prototype\s*\.\s*[\w$]+\s*=(?![=>])/g, s, "a write onto Object.prototype"],
  ];
  for (const [re, text, message] of direct) for (const m of text.matchAll(re)) out.push({ line: lineAt(text, m.index), message });
  return out.sort((a, b) => a.line - b.line);
}

// ---------------------------------------------------------------------------
// LAZ011: deprecated Buffer constructor, LAZ012: dynamic eval
// ---------------------------------------------------------------------------
/** LAZ011: every `new Buffer(...)` call (comments and string contents ignored). Returns `{ line }`. */
export function findDeprecatedBuffer(code) {
  const s = blank(code, false);
  return [...s.matchAll(/(?<![\w$.])new\s+Buffer\s*\(/g)].map((m) => ({ line: lineAt(s, m.index) }));
}
/** LAZ012: `eval(...)`, `new Function(...)` and `Function(...)` calls, not member calls such as `x.eval(`. Returns `{ line, call }`. */
export function findDynamicEval(code) {
  const s = blank(code, false);
  const out = [];
  for (const m of s.matchAll(/(?<![\w$.])(?<!function\s+)(?:(eval)|(?:new\s+)?(Function))\s*\(/g)) out.push({ line: lineAt(s, m.index), call: `${m[1] ?? m[2]}(...)` });
  return out;
}
// ---------------------------------------------------------------------------
// LAZ013: catastrophic nested-quantifier regex (RegexDenialOfService, CWE-1333)
// ---------------------------------------------------------------------------
const MAX_REGEX_CHARS = 4000;
const MAX_REGEX_DEPTH = 40;
const REGEX_PREFIX_KEYWORDS = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await"]);
/** Reads a quantifier at `i`: `*`, `+`, `?`, `{n}`, `{n,}` or `{n,m}`, plus an optional lazy `?`. Returns `{ min, max, end }` or undefined. */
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
    if (m === null) return undefined;
    min = Number(m[1]);
    max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
    end = i + m[0].length;
  } else return undefined;
  if (p[end] === "?") end++;
  return { min, max, end };
}
/** Parses a regex source into `{ alts }`, each alternative a list of consuming atoms `{ min, max, alts? }`. Zero-width atoms are dropped. Returns undefined when it is too deep. */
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
      if (q !== undefined) {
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
    return undefined;
  }
}
const canEndUnbounded = (atom) => atom.max === Infinity || (atom.alts !== undefined && atom.alts.some(altEndsUnbounded));
/** True when the alternative can finish inside an unbounded repeat, with nothing mandatory after it and no fixed delimiter before it. */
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
      if (atom.alts === undefined) continue;
      if (atom.max === Infinity && atom.alts.some(altEndsUnbounded)) return true;
      if (hasNestedQuantifier(atom.alts)) return true;
    }
  }
  return false;
}
/** True when `pattern` (a regex source) has a group repeated without bound around an inner unbounded repeat, e.g. `(a+)+`, `([a-z0-9]+)*`, `(\w+\s?)+`. */
export function isCatastrophicRegex(pattern) {
  if (pattern.length > MAX_REGEX_CHARS) return false;
  const alts = parseRegexSource(pattern);
  return alts !== undefined && hasNestedQuantifier(alts);
}
/**
 * LAZ013: every regex literal and `RegExp("...")` string whose pattern has a catastrophic nested quantifier. Comments are skipped, and
 * strings are skipped unless they are the first argument of RegExp(...). Returns `{ line, pattern, via }`.
 */
export function findRedos(code) {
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
      const isRegex = prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || (word !== null && REGEX_PREFIX_KEYWORDS.has(word[1]));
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
/** The Crew Memory flags the gate reads. Both default to on. */
const clip = (s) => (s.length > 60 ? `/${s.slice(0, 57)}.../` : `/${s}/`);
export const GATE_MEMORY_DEFAULTS = Object.freeze({ blockDeprecatedBufferCtor: true, blockDynamicEval: true });
/**
 * Reads the gate flags from a Crew Memory object. Only an explicit `false` turns a flag off, so a typo or a wrong type keeps the
 * stricter default. Anything that is not an object throws (the hook then fails closed).
 */
export function readGateMemory(raw) {
  if (raw === undefined || raw === null) return { ...GATE_MEMORY_DEFAULTS };
  if (!isRecord(raw)) throw new Error("Crew Memory must be a JSON object");
  return { blockDeprecatedBufferCtor: raw["blockDeprecatedBufferCtor"] !== false, blockDynamicEval: raw["blockDynamicEval"] !== false };
}
// ---------------------------------------------------------------------------
// The PreToolUse event
// ---------------------------------------------------------------------------
function firstString(obj, keys) {
  for (const key of keys) if (typeof obj[key] === "string" && obj[key] !== "") return obj[key];
  return undefined;
}

function collectCode(value, depth, into, budget) {
  if (depth > MAX_DEPTH || budget.left <= 0) return;
  if (Array.isArray(value)) {
    for (const v of value) collectCode(v, depth + 1, into, budget);
  } else if (isRecord(value)) {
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

const verifiedFlag = (v) => v === true || (typeof v === "string" && /^verified$/i.test(v));

/**
 * Decides one PreToolUse event. Returns `{ allow, exitCode, reasons, findings, tool, scanned, exportsBundle }`.
 * `allow` is true only when nothing blocked it; every unexpected shape blocks (fail closed).
 * `opts.event` is KIROCREW_HOOK_EVENT and `opts.context` is KIROCREW_HOOK_CONTEXT. `opts.memory` holds the Crew Memory flags (see readGateMemory).
 */
export function evaluateGate(event, opts = {}) {
  const base = { allow: false, exitCode: 2, reasons: [], findings: [], tool: "", scanned: false, exportsBundle: false };
  const block = (reasons, extra = {}) => ({ ...base, ...extra, reasons });
  if (typeof opts.event === "string" && opts.event !== "" && !/^pretooluse$/i.test(opts.event)) {
    return { ...base, allow: true, exitCode: 0, tool: "", skipped: `event ${opts.event} is not PreToolUse` };
  }
  if (!isRecord(event)) return block(["malformed event: expected a JSON object"]);
  let tool = firstString(event, TOOL_KEYS);
  if (tool === undefined && typeof opts.context === "string" && /^[\w.:-]{1,80}$/.test(opts.context)) tool = opts.context;
  if (tool === undefined) return block(["malformed event: no tool name (tool_name)"]);
  const rawInput = INPUT_KEYS.map((k) => event[k]).find((v) => isRecord(v));
  const input = rawInput ?? {};
  const target = firstString(input, PATH_KEYS) ?? "";
  const writes = WRITE_TOOL.test(tool);
  const exportsBundle = writes && (EXPORT_TOOL.test(tool) || EXPORT_PATH.test(target));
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
    const lz = isRecord(input["lazarus"]) ? input["lazarus"] : isRecord(event["lazarus"]) ? event["lazarus"] : undefined;
    if (lz === undefined) {
      reasons.push("PR bundle export without Lazarus verification flags (lazarus.parity, lazarus.purity, lazarus.ed25519)");
    } else {
      const strict = isRecord(lz["policy"]) && lz["policy"]["blockOnGlobalLeaks"] === true;
      if (lz["parity"] !== true) reasons.push("unverified: exact Object.is parity not proven");
      if (lz["purity"] === true) {
        // proven
      } else if (lz["purity"] === "n/a" && !strict) {
        // async and multi-export specimens are outside the purity audit
      } else if (lz["purity"] === "n/a") {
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
