# Design: V13 Crew Live Preview and Sync

## Client (`ui/src/lazarus-client.ts`, no React)
- `TIMEOUTS` gains `naive` (45 s) and `certificate` (10 s).
- `Specimen` gets an optional `schema` (used instead of the scan result when given, needed by the callback specimen).
- `compareNaive(url, specimen, opts)` -> `NaiveComparison`: `{ trap: true, counterexample: { input, legacyOutput, naiveOutput, reason }, naiveCode, rewrites, totalRuns }`
  or `{ trap: false, note, naiveCode, rewrites, totalRuns }`. Validates the answer shape (`passed` must be boolean).
- `readSignature(value)` validates a `certificate.signature` block (payload object, `signatureB64`, `publicKeyPem`, `keyId`).
- `verifyCertificate(url, { signature, resurrectedCode, legacyCode? }, opts)` -> `CertificateVerdict`
  `{ valid, reason, expectedDigest, actualDigest, keyId, trustedKey? }`.
- `flipOneChar(code)` changes exactly one character (same length) and never returns the input unchanged.
- `testTamper(...)` -> `{ intact, tampered, detected }`; `detected` is true only when the intact copy verified and the tampered copy was rejected.
- `verifySpecimen` is unchanged on the wire. For the async callback specimen the result has `asyncCallback`, so the audit is skipped with a reason.
  `VerifyReport.certificate` is set when `result.certificate.signature` is valid.

## Dashboard (`ui/src/App.tsx`)
After `verifySpecimen` succeeds, the page runs, in order and independently: `compareNaive` (skipped for async), `verifyCertificate`.
State: `extras = { naive, signature }`, each `idle | running | ok | error`. UI: a Naive AI Trap block (crimson counterexample, or "no trap" note),
an Ed25519 badge (`Ed25519 Signed - VERIFIED` / `TAMPER DETECTED` / `UNSIGNED (Studio older than V13)`) and a **Test 1-Byte Tamper** button
that shows the verdict of both checks. All remote text is rendered as text.

## Specimens (`ui/src/specimens.ts`)
`legacyReadConfigCb` is appended (code and schema identical to the Studio preset of the same name).

## Preview harness (dev only)
```
scripts/preview.mjs            Vite createServer (from ui/node_modules), port 4173, proxy /health + /api -> target
ui/preview.html                shell: dark frame, Kiro Crew chrome, #root
ui/preview/main.js             mounts ui/src/App.tsx with react-dom/client
ui/preview/mock-sdk.tsx        @kirocrew/app-sdk: useAppApi (status, crons, config), useAppEvents, useAppInfo, useNotify, useChatLauncher
ui/preview/mock-ui.tsx         @kirocrew/app-sdk/ui: PageHeader, Card, CardTitle, Btn, Badge, StatCard, Input, EmptyState
ui/preview/preview.css         dark theme + the Tailwind-style utility classes App.tsx uses
```
- `ui/preview/` is outside `ui/src/`, so the bundle freshness rule and `vite build` (entry `src/App.tsx`) never see it. `ui/tsconfig.json` type-checks the `.tsx` mocks.
- Vite aliases: `@kirocrew/app-sdk/ui` before `@kirocrew/app-sdk`, `react` and `react-dom` deduped to the root copy. JSX uses esbuild's automatic runtime (no plugin).
- The mock config returns `lazarusStudioUrl: location.origin` (an `http://localhost` origin is accepted by `normalizeStudioUrl`), so the existing client code runs unchanged.
- `createPreviewServer({ port, target })` is exported for tests; the script only listens when run directly.

## Tests (`tests/app.test.ts`, `tests/preview.test.ts`)
Client tests use an injected `fetch` like the existing ones. Preview tests start the server on port 0 against a fake Studio on port 0.
