# Requirements: V13 Crew Live Preview and Sync

Brings the Kiro Crew app (`lazarus-crew`) in line with Lazarus V13 (https://lazarus-yf0a.onrender.com, 995 tests, 23 specs)
and adds a dev-only local browser preview of the real dashboard. Constraints for every requirement: `app.json` gains no
dependency and no permission, `ui/dist/index.mjs` stays one valid ESM file that imports only `react`, `react/jsx-runtime`,
`lucide-react`, `@kirocrew/app-sdk` and `@kirocrew/app-sdk/ui`, and the existing tests keep passing.

## R1. Studio client and dashboard sync with Lazarus V13

1. `compareNaive(url, specimen)` calls `POST /api/compare-naive` and returns either a trap (`counterexample` with the input,
   the legacy output, the Naive AI output and the reason, for example `-0` or 32-bit overflow) or a "no trap over the fuzzed
   domain" note. It also returns the naive rewrites.
2. `verifyCertificate(url, ...)` calls `POST /api/verify-certificate` with the signature block from `certificate.signature`
   (returned by `/api/resurrect` on V13) and the resurrected code. The dashboard shows `Ed25519 VERIFIED` or `TAMPER DETECTED`.
3. `testTamper(...)` verifies the intact code, flips exactly one character of a copy, verifies again, and reports whether the
   tampered copy was rejected. The dashboard exposes it as a **Test 1-Byte Tamper** button.
4. A Studio without signatures (older than V13) is reported as `unsigned`, never as verified.
5. `verifySpecimen` keeps its exact request sequence (`/api/scan`, `/api/resurrect`, `/api/mutation-audit`) and step list.
   It only adds `certificate` (the signature block) to its report when the Studio sent one. The new calls are separate functions
   that the dashboard runs after a successful verification. A failure of either is shown, and does not hide the parity result.
6. `legacyReadConfigCb` is a built-in specimen (error-first callback to `async/await`), appended after the existing two.
   It carries its fuzz schema (`{ "text": "string" }`). The mutation audit and the Naive AI comparison are skipped for it
   with a stated reason, because they apply to synchronous specimens.
7. Skills: `resurrect-repo` and `prove-parity-and-mutants` mention `lazarus audit <dir>`, `POST /api/compare-naive`,
   `POST /api/verify-certificate` and `legacyReadConfigCb`.

## R2. Dev-only local browser preview (`npm run preview`)

1. `scripts/preview.mjs` starts a Vite dev server (the Vite installed in `ui/`) on `http://localhost:4173` (`--port` to change it).
2. It mounts the real `ui/src/App.tsx` in a Kiro Crew dark-frame shell. `@kirocrew/app-sdk` and `@kirocrew/app-sdk/ui` are
   aliased to local mocks in `ui/preview/`. `react`, `react-dom` are root devDependencies used only by the preview.
3. The Studio is `https://lazarus-yf0a.onrender.com` by default, or `--target http://localhost:3000` / `LAZARUS_STUDIO_TARGET`.
   The public Studio sends no CORS headers, so the preview server proxies `/health` and `/api/*` to the target (including the
   SSE stream). The mock app config points the dashboard at the preview origin.
4. The preview never touches the shipped bundle: no file under `ui/src/`, nothing under `ui/dist/`, no dependency in `app.json`
   or `ui/package.json`, and no `preview` or mock text in `ui/dist/index.mjs`.
5. Clicking **Verify live on Lazarus Studio** shows the live SSE resurrection, the Naive AI trap, the Ed25519 verification and
   the mutation audit, so they can be inspected, recorded and screenshotted in a browser.

## R3. Build and verification

1. `ui/dist/index.mjs` is rebuilt (`cd ui && npm run build`) and is newer than every file in `ui/src/`.
2. New Vitest coverage: the client methods, the new specimen, the preview harness (mock SDK, proxy, shell, class coverage) and
   the existing `app.json` and bundle externalization invariants.
3. `npx tsc --noEmit -p ui` has 0 errors, `npm test` is green, and every task in `tasks.md` is ticked.
