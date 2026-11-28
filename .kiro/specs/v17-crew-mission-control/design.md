# Design: V17 Crew Mission Control
## Client (`ui/src/lazarus-client.ts`, additive)
- `TIMEOUTS` gains `perf` (15 s) and `sarif` (20 s). New exports: `PerfParity`, `perfParity`, `SARIF_EXAMPLES`, `SarifSource`,
  `SarifFinding`, `SarifAudit`, `auditSarif`, `groupFindings`, `sarifFileText`, `SARIF_FILE`, `handoffOf`.
- Responses are validated by shape (`isRecord`, typeof) like the existing calls. `perfParity` returns a discriminated union on
  `skipped`. `auditSarif` rejects a body with neither or both of `code` / `example` before sending, and turns HTTP 404 into
  "needs Lazarus V16".
- `VerifyReport` gains optional `rules` (applied and rolled back rule names) read from the resurrect result when present.
## Handoff (`handoffOf`, pure)
Input: the run state (`step`, `report`, `naive`, `cert`, `perf`). Output: three stages with `status`
(`pending | running | done | warn | failed`) and `facts: string[]`.
- Archaeologist: scan done once the `scan` step has been passed; facts: the schema it found.
- Necromancer: running during `resurrect`; done when `success`; failed otherwise; facts: attempts, rules applied / rolled back
  when reported, `tsc --strict: N errors`.
- Exorcist: running while `audit`, Naive AI, Performance Parity or the certificate are in flight; done when parity holds,
  mutants (when run) all die and the signature verifies; warn when something was skipped or a mutant survived; failed when
  parity is not proven or the tamper check fails. Facts: `Object.is` parity, mutants killed, Perf Parity, Ed25519 status.
## Dashboard (`App.tsx`)
- `HandoffBar`, `PerfParityBlock` and `SarifPanel` are components next to `VerifyResult`. `runExtras` adds the Performance
  Parity call after Naive AI and before the certificate (separate `Extra<PerfParity>` state, own abort via `extrasRef`).
- SARIF panel state is independent of verification. The download builds a `Blob` and a temporary `<a download>` and revokes the
  object URL. No `dangerouslySetInnerHTML`.
## Preview
`scripts/preview.mjs` already proxies `/health` and every `/api/*`. It gains the exported list `PROXIED_API_PATHS` (documentation
and test anchor) and keeps the same single proxy rule. Nothing is imported by `ui/src`.
## Bundle
Rebuilt last. Bundle tests check the new strings exist and that `preview`, `mock-sdk`, `mock-ui` do not.