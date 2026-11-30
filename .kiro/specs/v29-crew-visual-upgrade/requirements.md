# Requirements: V29 Mission Control Visual Upgrade
Scope: the `lazarus-kiro-crew` dashboard (`ui/src/*`, `ui/dist/index.mjs`), `docs/crew-banner.svg` and `README.md`. No new runtime or dev npm dependency, no external image, font or CDN URL, no change to `app.json`, and all 237 existing tests stay green.
## R1. Brand crest and executive header
1. A Lazarus Brand Crest (inline SVG, dark-slate shield, violet and emerald circuit-phoenix) sits in the Mission Control header.
2. The header shows four status pills: `{SPECIMENS.length} Specimens` (10), `LAZ001–LAZ013`, `Fail-Closed PreToolUse`, `Ed25519 Signed`.
3. Cards use layered dark-slate surfaces with a 1px specular border and one monospace plus sans type scale. The layout holds at 1366x768 and 1920x1080 (auto-fit grids, no fixed widths over 100%).
4. Styles ship inside the bundle as one `<style>` element rendered by the page (no stylesheet file, no `@import`, no `url()`).
## R2. Radial security gauge and 4-pillar shield strip
1. A radial arc gauge shows the active specimen's security score before (legacy code) and after (resurrected code, once a live run exists). The score is a local static heuristic over rules LAZ001 to LAZ013 and is labelled as such; it is not a Studio metric.
2. Rules LAZ008, LAZ009, LAZ011, LAZ012 and LAZ013 are detected by the same functions the PreToolUse hook runs (`evaluateGate`). LAZ001 to LAZ007 and LAZ010 use a deterministic token scan. Each rule belongs to exactly one pillar: Memory & Buffer, Prototype & Leaks, ReDoS & Eval, Bitwise & Types.
3. A pillar is amber (only medium or low rules fired) or crimson (a high rule fired) while its rules fire, and emerald `CLEAR` when none fire or when the verified rewrite removed them. Without a verified run the strip shows the legacy code's state. If parity is not proven, the pillars keep the legacy state and read `NOT PROVEN`.
4. Bitwise operations that remain in a rewrite with proven parity do not keep LAZ001 lit (Lazarus keeps int32 semantics on purpose and proves them).
## R3. Syntax highlighting and diff view
1. `ui/src/syntax.ts` is a deterministic, dependency-free JS/TS tokenizer. The concatenated token texts equal the input for every input (lossless), it never throws, and it runs in linear time.
2. Tokens render as `<span class="tok-*">` with a Tokyo-Night palette. The `textContent` of a highlighted view equals the raw code, so text assertions and copy buttons see the original text.
3. A Before / After code view highlights the legacy code and the resurrected code, marks removed and added lines (line diff), and has a Copy button per side that copies the raw text.
4. The resurrected code appears once, in the highlighted Before / After view (the old plain block is removed).
## R4. Handoff timeline and Hook Tester
1. The 3-agent handoff keeps `data-testid="handoff"`, `data-stage` and `data-status`, and adds SVG connectors between stages and a status halo on each stage node (pulse only for `running`, disabled under `prefers-reduced-motion`).
2. The Hook Tester result shows `EXIT 2 · BLOCKED` (crimson) or `EXIT 0 · ALLOWED` (emerald) badges and a chip for each rule id (`LAZ001`–`LAZ013`) found in the reasons. The original `exit N · ...` line stays in the DOM.
## R5. Build, tests, banner and docs
1. `ui/dist/index.mjs` is rebuilt with `cd ui && npm run build`. `npm run preview` mounts the same `ui/src` code.
2. `docs/crew-banner.svg` is a 1200x400 dark-mode vector with the title, `3 Autonomous Agents`, `Fail-Closed PreToolUse Hook LAZ001–LAZ013`, `10 Specimens`, `Signed Audit Ledger` and `Cross-Session Memory`. It has no script, no `<image>`, no `<foreignObject>`, no external reference and no font file.
3. `README.md` embeds the banner at the top and adds a 30-Second Judge Verification Guide and the exact test count.
4. New tests cover the crest, gauge, shield mapping, highlighter preservation, diff, hook badges, header pills and the banner file. `npm run typecheck` reports 0 errors and `npm test` has 0 failures.
