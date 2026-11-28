# Requirements: V17 Crew Mission Control
Brings the Kiro Crew app (`lazarus-crew`) to parity with Lazarus V14 to V16 (https://lazarus-yf0a.onrender.com). Constraints for
every requirement: `app.json` is unchanged (no new dependency, permission or UI field), `ui/dist/index.mjs` stays one valid ESM
file that imports only `react`, `react/jsx-runtime`, `lucide-react`, `@kirocrew/app-sdk` and `@kirocrew/app-sdk/ui` and contains
no preview or mock code, there is no new runtime dependency, and the 79 existing tests keep passing (the only edit to an
existing assertion is the built-in specimen id list, which grows from 3 to 5).
## R1. Studio client and specimens sync with V14 to V16
1. `perfParity(url, input)` calls `POST /api/perf-parity` with `{ legacyCode, modernCode, schema? }` and returns either
   `{ skipped: false, ratio, legacyMedianUs, resurrectedMedianUs, verdict, ... }` or `{ skipped: true, reason }` when the Studio
   skips the benchmark. `verdict` is `faster`, `parity` or `slower`; any other value is a protocol error. Numbers the Studio
   did not send are never filled in.
2. `auditSarif(url, source)` calls `POST /api/audit-sarif` with exactly one of `{ code }` (the active specimen) or
   `{ example }` (`legacy-circular-ledger`, `legacy-invoice-engine`, `legacy-text-pipeline`). It returns the findings (rule id
   `LAZ001` to `LAZ007`, severity `high` / `medium` / `info`, file, line, message, fix note, snippet), the per-rule counts, the
   totals, and the SARIF 2.1.0 log. A Studio that predates V16 (HTTP 404) gives a clear "needs Lazarus V16" error.
3. `sarifFileText(sarif)` renders the log for download (`lazarus-crew-audit.sarif`) and `groupFindings(findings)` groups by
   severity, then by rule id.
4. `legacySubclassMeter` (ES5 prototype inheritance, `Object.create`, `Parent.call`, `arguments.apply`) and `legacyPromiseChain`
   (`.then().catch()` to `async/await`) are appended to the built-in specimens, after `legacyReadConfigCb`, each with its fuzz
   schema. Specimen order: `stringHash32`, `legacy-int-halve`, `legacyReadConfigCb`, `legacySubclassMeter`, `legacyPromiseChain`.
5. `verifySpecimen` keeps its request sequence and step list. Promise-chain results (the Studio sends `asyncCallback`) skip
   the mutation audit, the Naive AI trap and Performance Parity with a stated reason.
6. Skills `resurrect-repo` and `prove-parity-and-mutants` mention `--sarif`, `POST /api/audit-sarif`, `POST /api/perf-parity`,
   circular CommonJS resolution and the ES5 idiom and Promise-chain lifters.
## R2. Mission Control dashboard (`ui/src/App.tsx`)
1. After **Verify live on Lazarus Studio**, a 3-step handoff bar shows Archaeologist, Necromancer and Exorcist, each
   `pending`, `running`, `done`, `warn` or `failed`, with the facts the run produced: AST scan result, rules applied and rolled
   back (when the Studio reports them), `Object.is` parity, mutants killed, Performance Parity, Ed25519 status. A fact the run
   did not produce is shown as not run, never invented.
2. Performance Parity (ratio, legacy median vs resurrected median in microseconds, verdict) is shown next to Exact Parity,
   Mutant Audit, Naive AI Trap and Ed25519 Verification. Its failure does not hide the parity result.
3. A toggleable **SARIF 2.1.0 Risk Audit** section: a source selector (the active specimen or one of the three example repos),
   **Run SARIF Audit**, rule chips, findings grouped by severity and rule id, a click-to-expand finding with its snippet and fix
   note, and **Download .sarif** (`lazarus-crew-audit.sarif`). Remote text is rendered as text only.
4. The dev-only preview proxy forwards `/api/perf-parity` and `/api/audit-sarif` (and every other `/api/*` path) to the
   Studio target. `ui/dist/index.mjs` stays free of preview and mock code.
## R3. Bundle, tests and verification
1. `ui/dist/index.mjs` is rebuilt with `cd ui && npm run build` after the last `ui/src` edit and is newer than every `ui/src` file.
2. `tests/app.test.ts` and `tests/preview.test.ts` cover the five specimens, `/api/perf-parity`, `/api/audit-sarif`, the handoff
   state and the preview proxy forwarding.
3. `npm run typecheck` reports 0 errors, `npm test` is green, no temporary file is left and every task is ticked.