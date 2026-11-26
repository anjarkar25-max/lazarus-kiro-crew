---
name: prove-parity-and-mutants
description: Verify a Lazarus resurrection the Exorcist way - exact Object.is parity (-0, NaN, 32-bit | 0 overflow), the Prove the Proof mutation audit and the tsc --strict gate - before approving a PR export.
triggers: [parity, mutation, exorcist, fuzz, tsc]
always: false
---
# Prove parity, then prove the proof

A green fuzz run only matters if it would have caught a broken rewrite. Check parity exactly, run the mutation audit,
gate on the compiler, and report numbers exactly as Lazarus returns them.

## Exact parity invariants
Lazarus compares outcomes with `Object.is` on tagged values (`-0`, `NaN`, `±Infinity` and `undefined` survive the
sandbox boundary). A throw on one side only is a divergence. When both sides throw, the input counts as matching,
and the error type is not compared.

- **`-0`:** `(-0.5) | 0` is `0`, but `Math.trunc(-0.5)` is `-0`. That is why Lazarus rewrites `x | 0` as
  `Math.trunc(x) || 0`, which maps `-0` to `0`.
- **`NaN`:** `NaN | 0` is `0`, while `Math.trunc(NaN)` is `NaN`. `|| 0` restores the original result. Comparisons
  with `NaN` are always false, so a rewritten guard such as `!(x > 0)` vs `x <= 0` differs exactly at `NaN`.
- **32-bit `| 0` overflow:** `x | 0` wraps modulo `2^32`, so `(2 ** 31) | 0` is `-2147483648` and `Infinity | 0` is
  `0`. `Math.trunc(x) || 0` matches only for `|x| < 2^31`. The rule is therefore speculative. In hash and checksum
  loops such as `h = (h * 31 + c) | 0`, expect it to be rolled back.
- **Boundary corpus:** exact runs always include boundary values.
  - `integer` gets `0`, `-0`, `±1`, `2^31 - 1`, `-2^31` and `2^31`.
  - `number` adds `NaN`, `±Infinity`, `±0.5`, `2^32` and `Number.MAX_SAFE_INTEGER`.
  - An `integer` parameter never receives `NaN` or `Infinity`, so a proof over that schema says nothing about them.
- **Scope:** parity is verified over the fuzz runs that were made. Never call it equivalence for all inputs.

## Prove the Proof: the mutation audit
1. Call `POST <studio>/api/mutation-audit` with
   `{ "legacyCode": "<legacy source>", "modernCode": "<verified code>", "schema": { "n": "integer" }, "seed": 1337 }`.
   You can also click **ATTACK MY OWN PROOF** in the Studio. Use the same schema the resurrection used (at most 16
   parameters).
2. Lazarus generates up to 5 mutants with these AST operators:
   - `truncation-sabotage` (`Math.trunc` to `Math.floor`);
   - `boundary-flip` (`<` to `<=`);
   - `arithmetic-flip` (`+` to `-`);
   - `guard-sabotage`;
   - `equality-flip` (`===` to `!==`).

   It then fuzzes each mutant against the legacy original in the sandbox.
3. Check `baselineVerified` first. If it is `false`, the unmutated code already differed and no mutant was judged.
   Send the module back to lazarus-necromancer.
4. Report `killed/total` and `killRatePercent`. Treat every `SURVIVED` mutant as a finding:
   - either explain why it is equivalent over the fuzz domain (for example `Math.floor` vs `Math.trunc` when every
     input is non-negative);
   - or widen the schema or raise the runs, resurrect again and re-audit.

   Never hide a survivor. `totalMutants: 0` means nothing could be mutated. It does not mean 100%.

## tsc --strict gate and approval
- Approve a PR export only when all three hold: parity is proven, Lazarus reports `tsc --strict: 0 errors`, and every
  mutant is killed or explained.
- The Resurrection Certificate (from `POST /api/export-bundle`, or `SPEC.md` from the CLI) has the ID `LZ-` plus the
  first 12 hex characters of the SHA-256 digest. The digest covers the legacy source, with line endings normalized to
  LF. It is not a signature.

## Report
Include these:
- the parity mode and the number of runs;
- `killed/total`, with each survivor's operator and your explanation;
- the `tsc --strict` error count;
- the certificate ID.
