# Design: V29 Mission Control Visual Upgrade
## Module split
React components need `@types/react`, which only `ui/` installs, and the root `tsc` (tests) has no JSX setting. So everything a test must exercise is a plain `.ts` module, and `.tsx` stays thin.
| File | Kind | Role |
|---|---|---|
| `ui/src/svg-nodes.ts` | pure | `SvgNode` tree, `el()` builder, `serializeSvg()` (used by tests). |
| `ui/src/crest.ts` | pure | `crestNode()`: the Brand Crest as an `SvgNode`. |
| `ui/src/gauge.ts` | pure | `gaugeNode(view)`: radial arc gauge from circle `stroke-dasharray` (270 degree sweep), `scoreBand()`. |
| `ui/src/security-shield.ts` | pure | `PILLARS`, `RULE_META`, `detectRules(code)`, `scoreOf(rules)`, `shieldOf({ legacyCode, report })`. |
| `ui/src/syntax.ts` | pure | `tokenize(code)`, `highlightLines(code)`, `diffLines(a, b)`. |
| `ui/src/theme.ts` | pure | `THEME_CSS`, `CARD_CLASS`. |
| `ui/src/visuals.tsx` | React | `SvgView` (SvgNode to elements), `MissionHeader`, `SecurityPanel`, `CodeView`, `CodeCompare`, `HandoffTimeline`, `ExitBadge`, `RuleChips`. |
`App.tsx` wires them in. It keeps `HandoffBar`, `HookGateTester` and the `data-*` hooks that tests and the preview flow use.
## Why a node tree instead of JSX for SVG
Tests can serialize the same tree the page renders and check geometry, colors and text without a DOM. `SvgView` maps kebab attributes (`stroke-width`) to React props. `dangerouslySetInnerHTML` stays banned.
## Security score
`score = max(0, 100 - sum(penalty of each distinct rule that fires))`. Penalty: high 25 (LAZ006, LAZ008, LAZ009, LAZ011, LAZ012, LAZ013), medium 12 (LAZ001 to LAZ005, LAZ007), low 6 (LAZ010). Band: >= 90 emerald, >= 70 amber, else crimson. The page labels it `local static heuristic`.
## Rule detection
- Hook rules: `evaluateGate({ tool_name: "Write", ... })` findings (default memory, all flags on).
- Token rules (comments and strings skipped):
  - LAZ001: a bitwise operator (`| & ^ ~ << >> >>>`).
  - LAZ002: a call of `cb`, `callback` or `done` whose first argument is `null`, `err`, `error` or `new`.
  - LAZ003: `.prototype` or `Object.create`.
  - LAZ004: `var` or `arguments`.
  - LAZ005: `require("./...")` or `require("../...")`.
  - LAZ006: unbalanced brackets or an unterminated string, template or block comment.
  - LAZ007: `new Promise` or `.then(`.
  - LAZ010: `==` or `!=`.
- Pillars (display grouping; each rule in exactly one):
  - Memory & Buffer: LAZ004, LAZ006, LAZ011.
  - Prototype & Leaks: LAZ003, LAZ005, LAZ008, LAZ009.
  - ReDoS & Eval: LAZ012, LAZ013.
  - Bitwise & Types: LAZ001, LAZ002, LAZ007, LAZ010.
## Tokenizer
One pass over the string with a cursor. Token types: `comment`, `string`, `template`, `regex`, `number`, `keyword`, `ident`, `punct`, `ws`, `other`. A `/` starts a regex only when the previous significant token is not an identifier, number, string, `)` or `]` and a closing `/` exists on the same line. Template literals are one token (`${}` is not parsed). Unterminated strings, templates and block comments run to the end of the input and set `unterminated`. Every input character belongs to exactly one token, so `tokens.map(t => t.text).join("") === code`.
## Diff
Line LCS over at most 400 lines per side (larger inputs return no marks). Output: per-side line arrays flagged `same`, `del` (Before) or `add` (After).
## Styles
`THEME_CSS` is scoped under `.lz-root`. Selectors use two classes so they win over host utility classes. `CARD_CLASS` is `"mb-6 lz-card"`, held in a constant, so `preview.css` does not need an `lz-*` class for each name. `prefers-reduced-motion` turns animation off. No `url()`, no `@import`, no font file: the font stacks are system stacks.
## Banner
`docs/crew-banner.svg` is hand-written SVG 1200x400 (`viewBox="0 0 1200 400"`), with the same crest geometry and the same palette.
