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
   `lazarus resurrect` command to run next.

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

## Report
For each module, give the fuzz runs and attempts, the rules kept and rolled back, the `tsc --strict` result and the
files written. List what was not resurrected and why.
