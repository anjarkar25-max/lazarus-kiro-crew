![Lazarus Kiro Crew: 3 Autonomous Agents, Fail-Closed PreToolUse Hook LAZ001–LAZ013, 10 Specimens, Signed Audit Ledger, Cross-Session Memory](docs/crew-banner.svg)

# Lazarus Resurrection Crew

An installable [Kiro Crew](https://kiro.dev/docs/crew/apps.md) app for
**[Lazarus](https://github.com/anjarkar25-max/lazarus)**, the engine that resurrects legacy ES5 / CommonJS code into
ES2022 and strict TypeScript, and proves the rewrite is behaviour-preserving:
- exact `Object.is` differential fuzzing in an isolated sandbox, with speculative AST-rule rollback;
- AST mutation audits that attack the proof itself ("Prove the Proof");
- a `tsc --strict: 0 errors` gate on every export.

Live Lazarus Studio: https://lazarus-yf0a.onrender.com

**385 passing tests** (`npm test`: the 337 earlier tests plus 48 for `/health` and cold-start retries). Together with the **1,975** tests of `lazarus` (Lazarus Studio) that is **2,360 combined**, backed by **804** live headless-browser E2E checks and **40** Kiro Specs in the Studio. `npm run typecheck`: 0 errors.

## 30-Second Judge Verification Guide
1. **Tests and types (about 10 s).** `npm install && (cd ui && npm install)`, then `npm test` (385 passed, 0 failed) and `npm run typecheck` (0 errors).
2. **Fail-closed hook, offline (about 5 s).** The hook needs no Studio and no network. In PowerShell:
   ```powershell
   '{"tool_name":"Write","tool_input":{"path":"a.js","content":"var b = new Buffer(8);"}}' | node hooks/pretooluse-lazarus-gate.mjs   # BLOCKED: LAZ011 ..., exit 2
   '{"tool_name":"Write","tool_input":{"path":"a.js","content":"const b = Buffer.alloc(8);"}}' | node hooks/pretooluse-lazarus-gate.mjs # allow, exit 0
   ```
3. **Dashboard (about 15 s).** `npm run preview`, open <http://localhost:4173>. The header shows the crest and the pills `10 Specimens`, `LAZ001–LAZ013`, `Fail-Closed PreToolUse`, `Ed25519 Signed`. Pick `legacyUnsafeMerge`: the *Prototype & Leaks* pillar lights crimson with a `LAZ009` chip and the gauge shows the legacy score (63). The *Specimen Code: Before / After* card shows the highlighted code.
4. **Proof (needs the live Studio).** Click *Verify live on Lazarus Studio*. The pillar turns emerald `CLEAR` when the resurrected code no longer trips the rule, the gauge adds the *Resurrected Verified* arc, and *Test PreToolUse Hook* shows `EXIT 2 · BLOCKED` (before) and `EXIT 0 · ALLOWED` (after).

The security score is a local static heuristic over `LAZ001–LAZ013` (100 minus 25 per high, 12 per medium, 6 per low rule). It is not a Studio metric. The Studio's proofs (parity, mutants, purity, Ed25519) are shown as before.

> **Screenshot placeholder:** a capture of the `/apps/lazarus-crew` page goes here (`docs/screenshot.png`).
<!-- Replace the line above with ![Lazarus Crew dashboard](docs/screenshot.png) once the image is committed. -->


## What it adds to Kiro Crew
| Piece | What it does |
|---|---|
| `agents/lazarus-archaeologist.json` | Scans legacy CommonJS / ES5, maps `require('./...')` graphs, flags `x \| 0` and prototype patterns, and hands modules to the Necromancer. |
| `agents/lazarus-necromancer.json` | Modernizes with Lazarus to ES2022 + strict TypeScript, accepts only `tsc --strict: 0 errors`, and rolls a rule back on a counterexample. |
| `agents/lazarus-exorcist.json` | Enforces exact `Object.is` parity (`-0`, `NaN`, 32-bit overflow) and mutation kill strength before approving a PR export. |
| `skills/resurrect-repo` | Triggered by *resurrect, legacy, commonjs, es5, modernize*: audit a folder, verify parity with the Lazarus CLI or Studio, export a typed PR bundle. |
| `skills/prove-parity-and-mutants` | Triggered by *parity, mutation, exorcist, fuzz, tsc*: the `-0` / `NaN` / `\| 0` invariants and the mutation audit. |
| Cron `nightly-legacy-audit` | `0 3 * * 1-5`, run by the Archaeologist. Read-only report on `targetLegacyDir`. Ships **paused** (`enabled: false`): resume it in Crew's cron list once it is configured. |
| Cmd+K commands | *Lazarus: Resurrect legacy CommonJS* and *Lazarus: Mutation + tsc --strict parity audit*. |
| Page `/apps/lazarus-crew` | Crew status, cron and engine stat cards; the Quick Legacy Resurrection Launcher; the crew roster; settings. |

## Architecture
```
Kiro Crew Gateway ──loads──> app.json ──registers──> agents/ · skills/ · crons · Cmd+K commands
        │
        └─ dashboard ──imports──> ui/dist/index.mjs  (React, lucide-react and @kirocrew/app-sdk come from the host import map)
                                   │  useAppApi: GET /api/status, GET /api/crons, GET|PUT /api/apps/lazarus-crew/config
                                   │  useChatLauncher: dispatch a specimen to lazarus-archaeologist / lazarus-necromancer
                                   └─ fetch ──> Lazarus Studio: POST /api/scan → /api/resurrect (SSE) → /api/mutation-audit
```
- `ui/src/App.tsx` is the page (default export). `ui/src/lazarus-client.ts` is the Studio client with no React: URL
  checks, per-request timeouts, SSE parsing and typed errors.
- `ui/src/kirocrew-sdk.d.ts` declares the SDK. The SDK is never installed or bundled.
- `ui/vite.config.ts` builds one ESM file, `ui/dist/index.mjs`, with the host modules external. The bundle is
  committed because Kiro Crew loads it as is.

### Mission Control (V17)

After **Verify live on Lazarus Studio** the dashboard shows a three-step handoff (Archaeologist, Necromancer, Exorcist) with
the facts each stage produced: AST scan, rules applied and rolled back, `Object.is` parity, mutants killed, Performance Parity
(`POST /api/perf-parity`), the Naive AI trap and the Ed25519 status. The **SARIF 2.1.0 Risk Audit** section runs
`POST /api/audit-sarif` on the active specimen or an example repository and saves `lazarus-crew-audit.sarif`. Five built-in
specimens: `stringHash32`, `legacy-int-halve`, `legacyReadConfigCb`, `legacySubclassMeter`, `legacyPromiseChain` (later versions add
four more, nine in total: see V22 below). Performance Parity needs a Studio with V14 and the SARIF audit needs V16; an older Studio is reported as such.

### Guardrail policies and the audit ledger (V18)

The dashboard shows Lazarus V18's purity pillar (`purityProof`: global leaks, prototype safety, input-mutation parity) next to the other
proofs, and a sixth built-in specimen, `legacyLeakyMutator`. **Crew Guardrail Policies** (require 100% mutant kill, block on global
leaks, keep the nightly audit read-only) are saved with the app settings and evaluated after every live verification:
`Policy Gate: PASS` or `Policy Gate: BLOCKED (reason)`. The **Signed Verification Audit Ledger** appends a hash-chained entry per
verification (parity, purity, mutants, perf ratio, SARIF count, Ed25519 key id and status, gate) and exports as
`lazarus-audit-ledger.json`. The ledger is kept in this browser only.

### PreToolUse guardrail hook (V20)
`hooks/pretooluse-lazarus-gate.mjs` is a fail-closed [PreToolUse hook](https://kiro.dev/docs/crew/capabilities/hooks/) for every tool
call a crew agent makes. It needs only Node (no npm install) and works on Windows, macOS and Linux. Register it once in Kiro Crew,
**Agent Capabilities > Hooks > New Hook**:

| Field | Value |
| --- | --- |
| Trigger | `PreToolUse` |
| Matcher | `*` |
| Command | `node hooks/pretooluse-lazarus-gate.mjs` |

(`app.json` has no hook field, so the hook is registered in the Hooks page, and the command runs from the app folder. Use an
absolute path to the script if your Gateway starts hooks elsewhere.)

The hook reads the event JSON from stdin, with `KIROCREW_HOOK_EVENT` and `KIROCREW_HOOK_CONTEXT` in the environment.
- **Exit `0`** allows the call and prints one JSON audit line. Read-only tools pass without a scan.
- **Exit `2`** denies it and writes `BLOCKED: <reason>` to stderr. A write or export tool is denied when its code payload has an
  undeclared global leak (`LAZ008`) or an unguarded `for (k in src) dst[k] = ...` loop or direct `__proto__` write (`LAZ009`).
  A PR-bundle export (`export_bundle`, `resurrected.ts`, `resurrection.patch`, a `.zip`) is denied unless the call carries
  `lazarus.parity`, `lazarus.purity` and `lazarus.ed25519` proof flags. With `lazarus.policy.blockOnGlobalLeaks: true`, purity
  must be `true`, not `"n/a"`.
- **Fail closed:** empty or malformed stdin, a non-object payload, an oversized payload, a missing `gate-policy.mjs` or any
  exception also exits `2` with `BLOCKED:` on stderr.

The detectors are text heuristics; the Studio's AST audit (`lazarus audit`, `POST /api/audit-sarif`) stays the authority.
The dashboard's **Test PreToolUse Hook** button (in Crew Guardrail Policies) runs the same `hooks/gate-policy.mjs` on the active
specimen after a live verification: before resurrection it shows `exit 2 · BLOCKED: <reason>`, after it shows
`exit 0 · ALLOWED (Parity + Purity + Ed25519 Verified)`. The seventh built-in specimen, `legacyUnsafeMerge`, is the `LAZ009` case.
### Crew Memory and V21 / V22 sync (V22)

The dashboard stays in step with Lazarus Studio V21 and V22. **Nine built-in specimens** now match the Studio presets:
`stringHash32`, `legacy-int-halve`, `legacyReadConfigCb`, `legacySubclassMeter`, `legacyPromiseChain`, `legacyLeakyMutator`, `legacyUnsafeMerge`,
`legacyFrankensteinEngine` (the boss: `| 0`, a `LAZ008` global leak, `LAZ009` prototype pollution and JSDoc `typeof` guards) and
`legacyBufferPacket` (`new Buffer()` DEP0005, `LAZ011`, plus a bitwise packet checksum).

**Branch Coverage and Type Alchemist V2 badges.** The live verification summary reads the additive V21 fields of `POST /api/resurrect` and
shows `Branches Proven: X/Y (P%)` and `Types Inferred: N strict (A any)`, in the Studio's own wording. The Audit Ledger gets a Branches and
a Types column. Async specimens and an older Studio send neither field, and the badge and the ledger cell then read `n/a`. A ledger written
before V22 keeps its hashes and still verifies.

**Crew Memory (Cross-Session Rules).** The card below the guardrail policies stores the team's migration rules in the app config, next to the
policies, through the same single save call:

| Rule | Default | Enforced by |
| --- | --- | --- |
| `minBranchCoveragePct` | `80` | Policy Gate: `BLOCKED` when the measured branch coverage is lower. Coverage the Studio did not measure is a note, not a block. |
| `blockDeprecatedBufferCtor` (`LAZ011`) | on | Policy Gate (`new Buffer(...)` left in the resurrected code) and the PreToolUse hook. |
| `blockDynamicEval` (`LAZ012`) | on | PreToolUse hook: `eval(...)`, `new Function(...)`, `Function(...)`. |
| `preserveBitwiseInt32Ops` | on | Policy Gate: `BLOCKED` when the legacy `\| 0`, `>>>`, `<<` or `&` operations are gone from the resurrected code. |
| Custom notes | none | Shown to every session. Add, edit and delete up to 20 notes of 200 characters. |

The hook is a separate process, so it cannot read the app config. The card shows the value to set in the hook's environment:
`LAZARUS_CREW_MEMORY={"blockDeprecatedBufferCtor":true,"blockDynamicEval":true}`. Without the variable both rules are on, only an explicit
`false` turns one off, and a value that is not a JSON object fails closed (`exit 2`, `BLOCKED:`). The **Test PreToolUse Hook** button uses
the live memory, so `legacyBufferPacket` shows `exit 2 · BLOCKED: LAZ011 ...` before resurrection and `exit 0` after it.

### ReDoS sync with Lazarus V28 (LAZ013)
The PreToolUse hook (`hooks/pretooluse-lazarus-gate.mjs`, policy in `hooks/gate-policy.mjs`) now also blocks catastrophic nested-quantifier regexes (`LAZ013`, `RegexDenialOfService`, CWE-1333) with `exit 2`: regex literals and `RegExp("...")` strings such as `/^([a-z0-9]+)+$/i`, `/(a+)+$/` or `/^(\w+\s?)*$/`. The rule has no Crew Memory flag and always blocks. The Policy Gate also blocks a resurrected export that still contains one. The check is a dependency-free text heuristic; the Lazarus Studio's AST audit stays the authority.
The **tenth built-in specimen**, `legacyRedosValidator` (the Studio preset of the same name), shows `exit 2 · BLOCKED: LAZ013 ...` before resurrection and `exit 0` after Lazarus rewrites the regex to the linear `/^([a-z0-9]+)$/i`, which answers a 30-character attack string in under 5 ms.
### Visual design (V29)
The dashboard has a Lazarus Brand Crest header, a radial security gauge with a 4-pillar shield strip (*Memory & Buffer*, *Prototype & Leaks*, *ReDoS & Eval*, *Bitwise & Types*), Tokyo-Night syntax highlighting with a line diff on the Before / After code, and a 3-agent handoff timeline with SVG connectors. The Hook Tester shows `EXIT 2 · BLOCKED` and `EXIT 0 · ALLOWED` badges with `LAZ001`–`LAZ013` rule chips. Everything is inline SVG and one `<style>` element: no new npm dependency, no image, font or CDN URL. The pure parts are `ui/src/{svg-nodes,crest,gauge,glyphs,security-shield,syntax,theme}.ts`; `ui/src/visuals.tsx` renders them. `docs/crew-banner.svg` is the 1200x400 banner above.### Local browser preview (dev only)
```bash
npm install            # react and react-dom are root devDependencies used only by the preview
cd ui && npm install   # Vite and the type packages
cd .. && npm run preview            # http://localhost:4173 -> https://lazarus-yf0a.onrender.com
npm run preview -- --target http://localhost:3000 --port 4173
```
`scripts/preview.mjs` mounts the real `ui/src/App.tsx` in a Kiro Crew dark frame with a mock `@kirocrew/app-sdk`
(`ui/preview/`). It proxies `/health` and `/api/*` (including the SSE stream) to the Studio, so the public Studio works
without CORS headers. Click **Verify live on Lazarus Studio** to see the live resurrection, mutation audit, Naive AI trap
(`POST /api/compare-naive`) and Ed25519 verification (`POST /api/verify-certificate`, plus **Test 1-Byte Tamper**).
Nothing in `ui/preview/` or `scripts/` is imported by `ui/src` or included in `ui/dist/index.mjs`, and the app gains no dependency.
### Live verification and CORS
**Verify live on Lazarus Studio** calls the configured Studio from the dashboard in the browser. The public Studio
does not send CORS headers today, so the browser blocks those calls from the Crew dashboard's origin. The page detects
this and says so: the engine card shows *Reachable*, and the launcher reports a network/CORS error. You still have two
working paths:
- **Dispatch to Archaeologist / Necromancer:** the agents run Lazarus through its CLI.
- **Open in Lazarus Studio:** this opens the same specimen in the Studio through its `#specimen=` lab link.

Live verification works when the Studio allows the dashboard's origin. That can be a local Studio
(`http://localhost:3000` with CORS enabled) or a future Studio release with CORS.

### Deploy Mission Control on Render (free tier)
`render.yaml` is a Blueprint for one free Node web service (`lazarus-kiro-crew`, health check `/health`). Render runs
`npm install && npm run build:render` (builds `ui/dist/index.mjs` and the hosted page in `ui/web-dist/`), then `npm start`.
`npm run build:render && npm start` does the same locally (<http://localhost:3001>).
`scripts/server.mjs` uses only Node built-ins and binds `HOST` (default `0.0.0.0`) and `PORT` (default `3001`).
- `GET /health` returns `{"status":"ok","service":"lazarus-kiro-crew","app":"lazarus-kiro-crew","specimens":10,"rules":"LAZ001-LAZ013","hookGate":"fail-closed"}` from a body serialized once at startup, so it answers fast even when the instance is busy.
- Cold starts: the dashboard warms the Studio with a silent `GET /health` on mount, and every Studio call goes through `resilientFetch()` (`ui/src/resilient-fetch.ts`): 45 s per attempt, 3 retries after 3 s, 6 s and 10 s, on network errors, timeouts and HTTP 502/503/504. While it waits, the page shows "Waking up Kiro Crew Mission Control...".
- `GET /` and `/index.html` send `Cache-Control: no-cache, no-store, must-revalidate`; hashed assets are immutable.
- `POST /api/hook-test` with `{ "event": {...}, "memory": { "blockDynamicEval": true } }` runs the PreToolUse gate. The body is at
  most 32 KB (`413`), must be a JSON object (`400`), and the evaluation runs in a worker stopped after 5 s (`408`, fail closed).
  At most 4 run at once (`429`). Nothing is written to disk.
- `POST /api/scan`, `/api/resurrect` and the other Studio routes are proxied to `LAZARUS_STUDIO_TARGET` (body at most 256 KB), so
  **Verify live** works from the hosted page.
- Crew Memory is capped at 20 notes of 200 characters and lives in the page only; reloading restores the default state.
`npm run preview` is unchanged (dev only, port 4173).

## Live Studio Bridge (V30)
[Lazarus Studio](https://lazarus-yf0a.onrender.com) links its *Open Specimen in Live Kiro Crew* button to this app
(<https://lazarus-kiro-crew.onrender.com>) with the specimen's proof in the query string:

```
https://lazarus-kiro-crew.onrender.com/?source=lazarus-studio&specimen=legacyFrankensteinEngine&parity=100&rules=LAZ009,LAZ011,LAZ013
```

Mission Control reads `specimen`, `parity`, `rules` and `source` on load. With `source=lazarus-studio` or a `specimen`, the
**Live Handoff from Lazarus Studio** banner (`#studioHandoffBanner`) appears above the header: specimen badge, parity pill,
clickable rule chips, **Return to Lazarus Studio**, **Dismiss** and **Run PreToolUse Gate for This Specimen**. A known specimen id
is preloaded into the launcher. The gate button runs the same fail-closed evaluator as `hooks/pretooluse-lazarus-gate.mjs` on the
legacy code (an unverified export exits 2) and highlights the flagged rules the gate confirms. With no query string nothing is
rendered and the page looks as before.

Query values are untrusted. `specimen` must match `[A-Za-z][A-Za-z0-9_-]{0,63}`, `parity` must be a number from 0 to 100 (optional `%`),
`rules` keeps only `LAZ001` to `LAZ013`, `source` only `lazarus-studio`, and values over 256 characters are ignored. Everything is
rendered as React text nodes (no `innerHTML`); the return link is a constant. It is client-side only: no new dependency, no worker,
and `/health` and `render.yaml` are unchanged.
## Install
Requires Kiro Crew 0.13.0 or later. The app installs disabled, so enable it afterwards.
```bash
kirocrew app install https://github.com/anjarkar25-max/lazarus-kiro-crew.git --ref main
kirocrew app enable lazarus-crew
```
From a local checkout, using the Gateway REST API:
```bash
curl -X POST http://localhost:5476/api/apps/install -H 'Content-Type: application/json' -d '{"source": "./lazarus-kiro-crew"}'
curl -X POST http://localhost:5476/api/apps/lazarus-crew/enable
```
Settings, on the app page or in `setup.configSchema`:
- `lazarusStudioUrl`: default `https://lazarus-yf0a.onrender.com`.
- `targetLegacyDir`: default `./src`.

The agents run Lazarus from a checkout:
`git clone https://github.com/anjarkar25-max/lazarus && cd lazarus && npm install`.

## Develop
```bash
npm install                          # root: Vitest, TypeScript, acorn, yaml
cd ui && npm install && npm run build # type-checks, then writes ui/dist/index.mjs
cd .. && npm test                    # manifest rules, agents, skills, bundle externals, Studio client, ui type check
npx tsc --noEmit && npx tsc --noEmit -p ui
```
Rebuild `ui/dist/index.mjs` after every UI change and commit it. A test fails when the bundle is older than the
sources.

## License
MIT © 2026 Ashlesha Anjarkar. See [LICENSE](LICENSE).
