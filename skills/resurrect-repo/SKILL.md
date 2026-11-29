---
name: resurrect-repo
description: Audit a folder of legacy ES5 / CommonJS JavaScript and resurrect it with Lazarus into ES2022 and strict TypeScript, proving exact Object.is parity and exporting a typed PR bundle.
triggers: [resurrect, legacy, commonjs, es5, modernize]
always: false
---
# Resurrect a legacy repository with Lazarus

Lazarus (https://github.com/anjarkar25-max/lazarus) parses legacy code with acorn, rewrites it with AST rules, and
accepts a rewrite only when differential fuzzing in an isolated sandbox finds no input where legacy and resurrected
code disagree under exact `Object.is`. Report real outputs only. Never run legacy code on this machine yourself.

## Where Lazarus runs
- **Checkout:** `git clone https://github.com/anjarkar25-max/lazarus && cd lazarus && npm install`. The CLI below
  runs from there.
- **Studio:** the app config's `lazarusStudioUrl` (default https://lazarus-yf0a.onrender.com). It has the same HTTP
  routes, and the Lazarus Crew dashboard page can call them.

## 1. Audit the folder (lazarus-archaeologist)
1. Read the `targetLegacyDir` setting from the app config, or use the folder the user named.
2. List the `.js` and `.cjs` files, skipping `node_modules`. Map the relative `require('./...')` graph. The entry
   module is a root file (required by no other file) that requires others.
3. Flag these patterns:
   - `x | 0` truncation;
   - constructor + `prototype` pairs;
   - `var` hoisting, `arguments`, `fn.apply` and loose `==`.
4. Flag every `require()` of a package or Node built-in. Those files cannot run in the sandbox. Report them, and
   never stub them.
5. To see the schema Lazarus infers without running anything, call `POST <studio>/api/scan` with
   `{ "legacyCode": "<source>" }`.
6. For a whole folder, run the static Legacy Risk Report first: `lazarus audit <dir>` (from a checkout:
   `npm run audit -- <dir> [--json]`). It parses files with acorn, never executes them, and recommends the exact
   `lazarus resurrect` command to run next. Add `--sarif` (with `--out <file>` to write it; from a checkout:
   `npm run audit -- <dir> --sarif --out lazarus-report.sarif`) for a SARIF 2.1.0 log with rules `LAZ001` to `LAZ007` that GitHub code scanning reads. A
   `require()` cycle is reported as a finding, and the report lists the cycles it found.
7. For a pasted snippet or one of the example repositories (`legacy-circular-ledger`, `legacy-invoice-engine`,
   `legacy-text-pipeline`), call `POST <studio>/api/audit-sarif` with `{ "code": "<source>" }` or `{ "example": "<dir>" }`. It
   returns the SARIF log, counts per rule id, and every finding with its severity, line, snippet and fix guidance.
   Group your report by severity (high, medium, info), then by rule id.

## 2. Resurrect and verify (lazarus-necromancer)
- **One file:** `npm run resurrect -- ./legacy/money.cjs --out ./resurrected-out`. Useful options:
  - `--function <name>` when the file exports several functions;
  - `--schema '{"n":"integer"}'` to override the inferred schema;
  - `--runs <n>` and `--seed <n>` for a reproducible run.
- **A folder as one dependency graph:** `npm run resurrect -- ./legacy --out ./resurrected-out`. Use
  `--entry <file>` to pick the entry module. Lazarus resurrects leaves first, then fuzzes the stitched ES module graph
  end to end.
- **Studio:** `POST /api/resurrect` with `{ "name", "legacyCode", "schema" }`, which streams server-sent events
  ending in a `result` frame. For a multi-file project use `POST /api/resurrect-graph` with
  `{ "name", "files": { "path": "source" } }`.
- **Exit codes:** `0` parity proven, `1` not resurrected, `2` bad usage. On `1`, report the counterexample exactly as
  printed: the inputs, the legacy outcome and the candidate outcome.
- **Error-first callbacks:** a Node.js `cb(err, value)` function is converted to `async/await` and both settlements
  (resolved and rejected) are fuzzed. The built-in specimen `legacyReadConfigCb` shows it. The mutation audit and
  `POST /api/compare-naive` apply to synchronous specimens only, so say that they were skipped instead of reporting a score.
- **Circular CommonJS:** when files `require` each other in a cycle, Lazarus finds the strongly connected components,
  links them with live bindings and fuzzes the stitched module graph (the built-in example is `legacy-circular-ledger`).
  Report the cycles as printed.
- **ES5 idioms:** the idiom lifter rewrites prototype inheritance (`Object.create`, `Parent.call`), `arguments` and
  `fn.apply` to classes, rest parameters and spread. The built-in specimen `legacySubclassMeter` shows it.
- **Promise chains:** a `.then().catch()` chain is converted to `async/await` with `try/catch`, and both settlements are
  fuzzed. The built-in specimen `legacyPromiseChain` shows it. Like error-first callbacks, it skips the mutation audit,
  the Naive AI trap and Performance Parity: say so instead of reporting a score. `npm run resurrect` and the MCP tool
  `resurrect_legacy` route both async shapes the same way.
- **Global leaks (Lazarus V18):** a function that assigns an undeclared variable (`total = 0;`) leaks onto the global object in sloppy ES5
  and throws a `ReferenceError` in strict ES2022. The Necromancer rule `global-leak-fix` turns a leak that is private to one function
  into `let total = 0;`; any other leak is kept and flagged, never guessed. `lazarus audit` and `POST /api/audit-sarif` report the leaks
  as `LAZ008` (`UndeclaredGlobalLeak`). The built-in specimen `legacyLeakyMutator` (a leaked accumulator plus an array it mutates) shows
  it: a naive strict-mode rewrite throws, Lazarus declares the variable and proves parity.
- Speculative rules (`x | 0` to `Math.trunc(x) || 0`, prototype to class) are rolled back automatically when the
  fuzzer blames them. Explain which rules were kept and which were rolled back.

## 3. Gate on tsc --strict
Accept a module only when Lazarus reports `tsc --strict: 0 errors`, found in `SPEC.md` and in the certificate. Fuzz
parity alone is not enough.

## 4. Export the typed PR bundle
- **Single file:** the CLI writes `resurrected.ts`, a fast-check parity suite `resurrected.test.ts`, `SPEC.md` and
  `resurrection.patch`. When the CommonJS to ESM conversion is exact it also writes `resurrected.mjs`, `legacy.cjs`
  and `resurrected.esm.test.ts`.
- **Folder:** the CLI writes `src/`, `legacy/`, the test, `SPEC.md`, a CI workflow and the patch, or nothing at all
  when parity fails.
- **Studio:** `POST /api/export-bundle` or `POST /api/export-zip`.
- Before opening a PR, hand the result to lazarus-exorcist (the `prove-parity-and-mutants` skill).

**Offline report:** a Studio export (`POST /api/export-zip`, **Download .zip PR Archive**) also contains `RESURRECTION_REPORT.html`: one
file with no script or link that shows the five-pillar scorecard, the side-by-side diff, the rollback trace, the mutant autopsy and the
`tsc --strict` result. Hand it to reviewers who have no Studio. **PR Preview** in the Studio shows the pull request before it is opened.

## Guardrail hook (Lazarus Crew V20)
The app ships `hooks/pretooluse-lazarus-gate.mjs`, a fail-closed `PreToolUse` hook. Register it in Kiro Crew under Agent Capabilities,
Hooks: trigger `PreToolUse`, matcher `*`, command `node hooks/pretooluse-lazarus-gate.mjs`. It exits `2` with `BLOCKED: <reason>` on
stderr when a write or export tool call carries an undeclared global leak (`LAZ008`), an unguarded key-copy loop or `__proto__` write
(`LAZ009`), or a PR-bundle export without the `lazarus.parity`, `lazarus.purity` and `lazarus.ed25519` proof flags, and when its
input is malformed. When a tool call is blocked, do not retry it unchanged: resurrect the code with Lazarus first (the leak becomes
`let total = 0;`, the merge loop gets `proto-pollution-guard`), then export with the real proof flags. Never invent a flag.

With Crew Memory (the dashboard's Crew Memory card, handed to the hook as `LAZARUS_CREW_MEMORY`) the hook also blocks `new Buffer(...)`
(`LAZ011`, resurrect it so it becomes `Buffer.alloc` or `Buffer.from`) and `eval(...)` / `new Function(...)` (`LAZ012`, Lazarus reports it but
does not rewrite it, so replace it with a parser or a lookup table yourself).

## Report
For each module, give the fuzz runs and attempts, the rules kept and rolled back, the `tsc --strict` result and the
files written. List what was not resurrected and why.
