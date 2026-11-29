# Design: V22 Crew Memory and V21 Sync
## Data flow
```
App.tsx config {lazarusStudioUrl, targetLegacyDir, policy, memory}
   | persistConfig (the only PUT)
   v
memory.ts  --evaluateWithMemory--> Policy Gate label + ledger row
   |  \--memoryHookEnv--> LAZARUS_CREW_MEMORY (shown in the card; set it where the hook runs)
   v
hook-gate.ts --evaluateGate(event, { memory })--> Test PreToolUse Hook
hooks/pretooluse-lazarus-gate.mjs --readGateMemory(env)--> evaluateGate
```
## Decisions
- **Shared detectors.** `findDeprecatedBuffer` (`LAZ011`) and `findDynamicEval` (`LAZ012`) live in `hooks/gate-policy.mjs` beside the `LAZ008` and `LAZ009` detectors. They reuse `blank()`, so comments and string contents never match. `memory.ts` imports `findDeprecatedBuffer` for the Policy Gate, so one detector serves the hook and the dashboard.
- **Hook memory transport.** The hook is a separate process and cannot reach the app config (the app's API allowlist is unchanged). It reads `LAZARUS_CREW_MEMORY`. `readGateMemory` turns off a flag only for an explicit boolean `false`, so a typo keeps the stricter default. Invalid JSON or a non-object blocks.
- **Policy Gate wrapper.** `evaluatePolicy` stays untouched (its callers and tests keep working). `evaluateWithMemory` calls it and appends memory reasons, then rebuilds the same `Policy Gate: PASS` / `Policy Gate: BLOCKED (a; b)` label.
- **Unmeasured coverage is a note.** A threshold cannot be violated by a number the Studio did not send. Async specimens and a pre-V21 Studio therefore pass this rule with a note. Parity failure still blocks.
- **`preserveBitwiseInt32Ops`.** When on, a legacy int32 bit operation (`| 0`, `>>>`, `<<`, `&` and so on, found on comment- and string-blanked text) must still appear in the resurrected code. This blocks a kept `Math.trunc` rewrite of `x | 0`.
- **Ledger compatibility.** `branches` and `types` are optional fields. `chainText` adds them only when present, so an old entry hashes exactly as before. `buildLedgerEntry` sets them only when the Studio sent the metric.
- **V21 field readers.** `readBranchCoverage` accepts the Studio's `{ hitBranches, totalBranches }` and rejects anything non-integer or with `hit > total`. Percentage is `round(hit / total * 1000) / 10`, 100 when there are no branches (the Studio's formula).
- **UI.** The memory card reuses existing utility classes where it can. New classes go into `ui/preview/preview.css`. The word "preview" never appears in `ui/src`, `hooks` or the bundle (a test pins that).
## Files
`hooks/gate-policy.mjs` and `.d.mts`, `hooks/pretooluse-lazarus-gate.mjs`, `ui/src/{specimens,lazarus-client,memory,hook-gate,App}.ts(x)`, `ui/preview/preview.css`, `ui/dist/index.mjs`, `tests/memory.test.ts`, `tests/{app,preview,pretooluse-hook}.test.ts`, `README.md`.
