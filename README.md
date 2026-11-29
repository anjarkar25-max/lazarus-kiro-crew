# Lazarus Resurrection Crew

An installable [Kiro Crew](https://kiro.dev/docs/crew/apps.md) app for
**[Lazarus](https://github.com/anjarkar25-max/lazarus)**, the engine that resurrects legacy ES5 / CommonJS code into
ES2022 and strict TypeScript, and proves the rewrite is behaviour-preserving:
- exact `Object.is` differential fuzzing in an isolated sandbox, with speculative AST-rule rollback;
- AST mutation audits that attack the proof itself ("Prove the Proof");
- a `tsc --strict: 0 errors` gate on every export.

Live Lazarus Studio: https://lazarus-yf0a.onrender.com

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
specimens: `stringHash32`, `legacy-int-halve`, `legacyReadConfigCb`, `legacySubclassMeter`, `legacyPromiseChain`.
Performance Parity needs a Studio with V14 and the SARIF audit needs V16; an older Studio is reported as such.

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
### Local browser preview (dev only)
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
