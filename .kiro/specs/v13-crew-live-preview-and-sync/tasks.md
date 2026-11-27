# Tasks: V13 Crew Live Preview and Sync
- [x] 1. Client: `compareNaive`, `readSignature`, `verifyCertificate`, `flipOneChar`, `testTamper`, optional specimen schema, `certificate` on the report, async skip reasons.
- [x] 2. Specimens: append `legacyReadConfigCb`.
- [x] 3. Dashboard: Naive AI Trap block, Ed25519 badge, **Test 1-Byte Tamper**.
- [x] 4. Skills: `resurrect-repo` and `prove-parity-and-mutants` reference `lazarus audit`, `/api/compare-naive`, `/api/verify-certificate`, `legacyReadConfigCb`.
- [x] 5. Preview harness: `scripts/preview.mjs`, `ui/preview.html`, `ui/preview/*`, `npm run preview`, root devDependencies `react` and `react-dom`.
- [x] 6. Rebuild `ui/dist/index.mjs`; confirm it is newer than `ui/src/*` and still externalizes the host modules.
- [x] 7. Tests: client V13 methods, specimen, preview harness, bundle and `app.json` invariants.
- [x] 8. Verify: `npx tsc --noEmit -p ui`, `npm test`, live preview run against the Studio, README note, leak check.
