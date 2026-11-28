# Requirements: V18 Crew Policy and Audit Log
Brings the Kiro Crew app (`lazarus-crew`) to Lazarus V18 (purity pillar, offline report) and adds team controls. Constraints for
every requirement: `app.json` is unchanged (no new dependency, permission or UI field), `ui/dist/index.mjs` stays one valid ESM file
that imports only `react`, `react/jsx-runtime`, `lucide-react`, `@kirocrew/app-sdk` and `@kirocrew/app-sdk/ui` and contains no
preview or mock code, there is no new runtime dependency, and the 109 existing tests keep passing (the only edit to an existing
assertion is the built-in specimen id list, which grows from 5 to 6).
## R1. Studio client and specimens sync with Lazarus V18
1. `legacyLeakyMutator` is the 6th built-in specimen (after `legacyPromiseChain`), with its fuzz schema `{ list: "json", factor: "integer" }`.
2. `readPurity` reads the additive `purityProof` of `/api/resurrect` into `VerifyReport.purity`: leaks detected and eliminated,
   prototype safety, input-mutation parity, whether the legacy code mutates its input, the sample count and `proven`. A Studio older
   than V18 sends none: the pillar is "not measured", never "proven".
3. The dashboard shows Purity beside Exact Parity, Mutant Kill, Perf Parity, the Naive AI Trap and Ed25519 Verification, and in
   the Exorcist handoff step.
4. Skills `resurrect-repo` and `prove-parity-and-mutants` document the fifth pillar (`global-leak-fix`, `purityProof`, `LAZ008`) and
   the offline `RESURRECTION_REPORT.html`.
## R2. Crew Guardrail Policies and the Policy Gate
1. Three toggles, saved with the app settings (`PUT /api/apps/lazarus-crew/config`, field `policy`) and read back on load:
   `requireFullMutantKill`, `blockOnGlobalLeaks`, `readOnlyNightlyAudit`.
2. `evaluatePolicy(policy, run)` is pure and honest. Parity not proven always blocks. `requireFullMutantKill` blocks on a surviving
   mutant, an unverified baseline or a failed audit; async and multi-export specimens, which the Studio does not mutate, are not
   applicable. `blockOnGlobalLeaks` blocks when the purity proof says a leak remains, and when a synchronous specimen has no purity
   proof (an older Studio). `readOnlyNightlyAudit` blocks when the scheduled audit's prompt (from `/api/crons`, else the shipped one)
   is not read-only.
3. After every live verification the dashboard shows `Policy Gate: PASS` or `Policy Gate: BLOCKED (<reason>)` on the verification
   card and on the Exorcist handoff step (a blocked gate fails that step).
## R3. Signed Verification Audit Ledger
1. Each finished verification appends one entry: timestamp, specimen id, parity, purity, mutant kill ratio, perf ratio, SARIF
   findings count (when an audit of the same code ran), Ed25519 key id and verification status, and the Policy Gate result.
2. Entries are chained (`prevHash`, `hash` = SHA-256 of the entry and the previous hash), so an edited or removed entry is detected
   by `verifyLedger`. The ledger is kept in memory and in `localStorage` when the host allows it.
3. **Export Ledger (.json)** downloads `lazarus-audit-ledger.json`; **Clear** empties the ledger and the stored copy.
## R4. Bundle, tests and verification
1. `ui/dist/index.mjs` is rebuilt after the last `ui/src` edit and is newer than every `ui/src` file; `ui/preview/preview.css`
   defines every utility class `App.tsx` uses.
2. `tests/app.test.ts` and `tests/preview.test.ts` cover the six specimens, `purityProof`, Policy Gate PASS and BLOCKED, and the
   ledger append, chain check and JSON export.
3. `npm run typecheck` reports 0 errors, `npm test` is green, no temporary file is left, every task is ticked.