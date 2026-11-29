# Tasks: V20 Crew PreToolUse Hook
- [x] 1. Policy module `hooks/gate-policy.mjs` and `gate-policy.d.mts`: LAZ008 and LAZ009 detectors, `evaluateGate`.
- [x] 2. Executable hook `hooks/pretooluse-lazarus-gate.mjs`: stdin, env, exit 0 and exit 2, fail closed.
- [x] 3. Specimens: append `legacyUnsafeMerge` (7th).
- [x] 4. `ui/src/hook-gate.ts` and the `Test PreToolUse Hook` control in the Crew Guardrail Policies card.
- [x] 5. Docs: README and `skills/resurrect-repo/SKILL.md` hook registration.
- [x] 6. Preview CSS for new utility classes; rebuild `ui/dist/index.mjs`.
- [x] 7. Tests: `tests/pretooluse-hook.test.ts`, seven specimens, Hook Gate Tester output, bundle invariants.
- [x] 8. Verify: `npm run typecheck`, `npm test`, temp-file cleanup.
