/**
 * Zero-dependency JS/TS tokenizer and line diff for the specimen views.
 *
 * Contract: every character of the input belongs to exactly one token, in order, so `tokens.map((t) => t.text).join("") === code`
 * for any string. The tokenizer never throws and makes one linear pass. It is a highlighter, not a parser: it can mis-color
 * exotic input (nested templates, a regex after `}`), but it never drops, adds or reorders a character.
 */
export type TokenType = "comment" | "string" | "regex" | "number" | "keyword" | "constant" | "function" | "property" | "type" | "ident" | "punct" | "ws" | "other";
export interface Token {
  readonly type: TokenType;
  readonly text: string;
  /** A string, template or block comment that reached the end of its line or of the input without closing. */
  readonly unterminated?: true;
}
const KEYWORDS = new Set([
  "abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "declare", "default", "delete", "do", "else", "enum",
  "export", "extends", "finally", "for", "function", "if", "implements", "import", "in", "instanceof", "interface", "keyof", "let", "namespace", "new", "of",
  "package", "private", "protected", "public", "readonly", "return", "satisfies", "static", "super", "switch", "this", "throw", "try", "typeof", "var", "void",
  "while", "with", "yield",
]);
const CONSTANTS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const PRIMITIVE_TYPES = new Set(["string", "number", "boolean", "unknown", "never", "any", "object", "symbol", "bigint"]);
const TYPE_CONTEXT = new Set([":", "<", "|", "&", "as", "extends", "keyof"]);
/** Operators, longest first, so the first prefix match is the longest match. */
const OPERATORS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=",
  "&=", "|=", "^=", "<<", ">>", "**",
];
const NUMBER = /0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?/y;
const isIdentStart = (c: string): boolean => /[A-Za-z_$]/.test(c) || c.charCodeAt(0) > 127;
const isIdentPart = (c: string): boolean => /[\w$]/.test(c) || c.charCodeAt(0) > 127;
const isSpace = (c: string): boolean => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v" || c === "\u00a0" || c === "\ufeff" || c === "\u2028" || c === "\u2029";

/** End index (exclusive) of a quoted string that starts at `start`; stops before an unescaped line break. */
function scanString(code: string, start: number): { end: number; closed: boolean } {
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
/** A template literal runs to the closing backtick. `${...}` is not parsed, and may span lines. */
function scanTemplate(code: string, start: number): { end: number; closed: boolean } {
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
/** End of a regex literal that starts at `start`, or -1 when no closing slash exists on the same line. */
function scanRegex(code: string, start: number): number {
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
const clampEnd = (end: number, length: number): number => Math.min(end, length);

export function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  const n = code.length;
  // `as` keeps TypeScript from narrowing `prev` to `undefined`: it is only assigned inside `push`.
  let prev = undefined as Token | undefined;
  const push = (token: Token): void => {
    tokens.push(token);
    if (token.type !== "ws" && token.type !== "comment") prev = token;
  };
  const nextSignificant = (from: number): string => {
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
    } else if (/\d/.test(c) || (c === "." && /\d/.test(code[i + 1] ?? ""))) {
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
      let type: TokenType;
      if (afterDot) type = call ? "function" : "property";
      else if (KEYWORDS.has(word)) type = "keyword";
      else if (CONSTANTS.has(word)) type = "constant";
      else if (PRIMITIVE_TYPES.has(word) && prev !== undefined && TYPE_CONTEXT.has(prev.text)) type = "type";
      else if (call) type = "function";
      else if (/^[A-Z]/.test(word)) type = "type";
      else type = "ident";
      push({ type, text: word });
      i = j;
    } else {
      let done = false;
      if (c === "/") {
        const valueBefore =
          prev !== undefined &&
          ((prev.type !== "punct" && prev.type !== "keyword") || prev.text === ")" || prev.text === "]" || prev.text === "}" || (prev.type === "keyword" && prev.text === "this"));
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
        if (op !== undefined) {
          push({ type: "punct", text: op });
          i += op.length;
        } else if (/[{}()[\];,.<>+\-*/%&|^!~?:=]/.test(c)) {
          push({ type: "punct", text: c });
          i += 1;
        } else {
          const cp = code.codePointAt(i) ?? 0;
          const len = cp > 0xffff ? 2 : 1;
          push({ type: "other", text: code.slice(i, i + len) });
          i += len;
        }
      }
    }
  }
  return tokens;
}

/** The tokens that carry meaning: no whitespace, no comments. */
export const significant = (tokens: readonly Token[]): Token[] => tokens.filter((t) => t.type !== "ws" && t.type !== "comment");

/** The class a token renders with: `tok-keyword`, `tok-string`, ... Whitespace and plain identifiers have none. */
export function tokenClass(type: TokenType): string | undefined {
  return type === "ws" || type === "ident" ? undefined : `tok-${type}`;
}

export interface HighlightedLine {
  readonly tokens: readonly Token[];
}
/** Splits the tokens at every `\n` (a multi-line comment or template is cut, each piece keeps its type). The line breaks themselves are not in any line. */
export function highlightLines(code: string): HighlightedLine[] {
  const lines: Token[][] = [[]];
  for (const token of tokenize(code)) {
    const parts = token.text.split("\n");
    parts.forEach((part, j) => {
      if (j > 0) lines.push([]);
      if (part !== "") lines[lines.length - 1]?.push({ ...token, text: part });
    });
  }
  return lines.map((tokens) => ({ tokens }));
}
/** The raw text of highlighted lines: exactly the input. */
export const linesText = (lines: readonly HighlightedLine[]): string => lines.map((l) => l.tokens.map((t) => t.text).join("")).join("\n");

export type LineMark = "same" | "del" | "add";
export interface LineDiff {
  readonly before: readonly LineMark[];
  readonly after: readonly LineMark[];
  /** True when an input was over the limit and no line was marked. */
  readonly skipped: boolean;
}
export const DIFF_MAX_LINES = 400;
/** Line-level LCS diff. Lines are compared without surrounding whitespace. Returns one mark per line of each side. */
export function diffLines(beforeCode: string, afterCode: string): LineDiff {
  const a = beforeCode.split("\n").map((l) => l.trim());
  const b = afterCode.split("\n").map((l) => l.trim());
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) return { before: a.map(() => "same"), after: b.map(() => "same"), skipped: true };
  const w = b.length + 1;
  const table = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * w + j] = a[i] === b[j] ? (table[(i + 1) * w + j + 1] ?? 0) + 1 : Math.max(table[(i + 1) * w + j] ?? 0, table[i * w + j + 1] ?? 0);
    }
  }
  const before: LineMark[] = a.map(() => "del");
  const after: LineMark[] = b.map(() => "add");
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
