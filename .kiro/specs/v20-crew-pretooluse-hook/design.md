# Design: V20 Crew PreToolUse Hook

## Files
- `hooks/gate-policy.mjs` (+ `gate-policy.d.mts`): pure evaluator `evaluateGate(event, env)`, detectors `findGlobalLeaks(code)` and `findProtoPollution(code)`. No `node:` imports.
- `hooks/pretooluse-lazarus-gate.mjs`: reads stdin, calls the evaluator, maps the verdict to an exit code. The evaluator is loaded with a dynamic `import()` inside the same `try`, so a missing sibling file also fails closed.
- `ui/src/hook-gate.ts`: `simulateHookGate(...)` builds the synthetic `PreToolUse` events and formats the two result lines. `App.tsx` only renders them.

## Event handling
The payload keys are read leniently (`tool_name` / `toolName` / `tool`, `tool_input` / `toolInput` / `input`). If the payload has no tool name, `KIROCREW_HOOK_CONTEXT` supplies one when it is a single token. A tool is a *write* tool when its name matches `write|edit|create|replace|append|patch|insert|save|export|bundle|commit|push`, and a *PR export* when the name or the target path says bundle, zip, `resurrected.ts` or `resurrection.patch`. Other tools (reads, searches, shell) are allowed with an audit line, because scanning their strings would flag unrelated text.

Scanned strings are the values under the code keys `content`, `file_text`, `new_str`, `newStr`, `text`, `code`, `source`, `patch`, `diff`, `body`, `legacyCode`, `modernCode`, found at any depth (depth limit 6, 2 MB total).

## Detectors (heuristic, no parser)
Comments are blanked and string contents are blanked (a second copy keeps strings so a `"__proto__"` guard is visible).
- **LAZ008:** every `var|let|const` declarator, function name, parameter, catch parameter and class name is collected as declared. A bare `name =` / `name +=` at a statement start (after `;`, `{`, `}`, a newline, `else` or `)`) whose name is not declared and not `module`, `exports`, `require`, `globalThis`, `window`, `self` or `this` is a leak.
- **LAZ009:** a `for (k in src)` loop, or `Object.keys(src).forEach(k => ...)`, whose body writes `x[k] =` without mentioning `__proto__` is unguarded. A direct `.__proto__ =`, `["__proto__"] =` or `constructor.prototype` write also counts.

## Exit contract
| Case | Exit | Output |
| --- | --- | --- |
| allowed | 0 | one JSON line on stdout (`decision`, `tool`, `checks`) |
| LAZ008, LAZ009 or unverified PR export | 2 | `BLOCKED: <reason; reason>` on stderr |
| bad stdin, bad import, exception | 2 | `BLOCKED: gate failed closed (...)` on stderr |

Exit codes are set with `process.exitCode`, never an early `process.exit`, so piped stderr is flushed on Windows.

## Dashboard
`Test PreToolUse Hook` sits in the Crew Guardrail Policies card. Before: a `fs_write` event with the legacy code and no verification flags. After: an `export_bundle` event with the resurrected code and flags from the live run (`parity` = `report.success`, `purity` = proof proven, or `"n/a"` for async and multi-export specimens, `ed25519` = the certificate check passed). The active `blockOnGlobalLeaks` policy is passed through as `lazarus.policy`.

## Decisions
- Share one module instead of copying the policy into the UI: a test then proves the hook and the dashboard cannot diverge.
- `app.json` is unchanged: the manifest has no hook field, hooks are registered in the Hooks page of Kiro Crew.
- The existing six-specimen assertions become seven. No other existing assertion changes.
