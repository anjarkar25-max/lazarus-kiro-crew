# Requirements: V20 Crew PreToolUse Hook

Scope: the `lazarus-kiro-crew` app. No new runtime npm dependency, no change to `app.json` fields that the install-time validation reads, and all 136 existing tests stay green (assertions that pinned the old six-specimen list change to seven).

## R1. Fail-closed `PreToolUse` guardrail hook
1. `hooks/pretooluse-lazarus-gate.mjs` is a Node ESM script with no npm dependency. It follows the Kiro Crew `PreToolUse` contract: event JSON on stdin, `KIROCREW_HOOK_EVENT` and `KIROCREW_HOOK_CONTEXT` in the environment, exit `0` to allow, exit `2` with a `BLOCKED: <reason>` line on stderr to deny.
2. For a write or export tool call it scans the code payload and blocks `LAZ008` (undeclared global leak) and `LAZ009` (an unguarded `for (k in src) dst[k] = ...` copy loop or a direct `__proto__` / `constructor.prototype` write).
3. A PR-bundle write or export (`resurrected.ts`, `resurrection.patch`, `export-bundle`, `export-zip` and similar) is blocked unless the call carries `lazarus.parity`, `lazarus.purity` and `lazarus.ed25519` verification flags. With `lazarus.policy.blockOnGlobalLeaks` the purity flag must be `true`, not `"n/a"`.
4. Fail closed: empty or malformed stdin, a payload that is not a JSON object, an oversized payload, a failed import and any unexpected exception exit `2` with `BLOCKED:` on stderr. The gate never fails open.
5. The policy lives in one pure module, `hooks/gate-policy.mjs`, shared by the hook and the dashboard. It has no `node:` import, so the UI bundle can contain it.
6. README and `skills/resurrect-repo/SKILL.md` document the registration: trigger `PreToolUse`, matcher `*`, command `node hooks/pretooluse-lazarus-gate.mjs`.

## R2. Hook Gate Tester and V20 specimen sync
1. `ui/src/specimens.ts` gains `legacyUnsafeMerge` (`LAZ009`) as the seventh built-in specimen, schema `{ target: json, source: json }`.
2. The Crew Guardrail Policies card gets a `Test PreToolUse Hook` control. It evaluates the same `hooks/gate-policy.mjs` evaluator on the active specimen's legacy code and on the resurrected code of the last live run, and shows `Before Resurrection: exit 2 · BLOCKED: <reason>` and `After Resurrection: exit 0 · ALLOWED (Parity + Purity + Ed25519 Verified)`.
3. The "after" side is allowed only when the live run proved parity, the purity proof (when the specimen has one) and the Ed25519 certificate check. Anything else shows its own `exit 2 · BLOCKED:` reason. Without a live run the control says to verify first.
4. `ui/preview/preview.css` covers every utility class that `App.tsx` uses. `ui/dist/index.mjs` contains no mock or preview code, and React, `lucide-react` and `@kirocrew/app-sdk` stay external.

## R3. Build, tests and verification
1. `ui/dist/index.mjs` is rebuilt with `cd ui && npm run build` and is newer than every `ui/src/*` file.
2. `tests/pretooluse-hook.test.ts` spawns the real hook and checks: a safe, verified payload exits 0; `LAZ008` and `LAZ009` payloads exit 2 with `BLOCKED:` on stderr; malformed stdin fails closed.
3. `tests/app.test.ts` and `tests/preview.test.ts` cover all seven specimens and the `Test PreToolUse Hook` output.
4. `npm run typecheck` reports 0 errors and `npm test` is green.
