# Design: V18 Crew Policy and Audit Log
## Client (`ui/src/lazarus-client.ts`, additive)
- `PuritySummary`, `readPurity(v)`; `VerifyReport.purity?`.
- `CrewPolicy`, `DEFAULT_POLICY`, `readPolicy(v)` (unknown or missing fields default to off), `NIGHTLY_AUDIT_PROMPT` (equal to the
  `app.json` cron message, asserted by a test), `isReadOnlyPrompt(text)`, `evaluatePolicy(policy, run)` returning
  `{ pass, reasons, label }` with `label` = `Policy Gate: PASS` or `Policy Gate: BLOCKED (reason; reason)`.
- Ledger: `LedgerEntry`, `buildLedgerEntry(run)`, `appendLedger(entries, entry)` (async, SHA-256 through `crypto.subtle`),
  `verifyLedger(entries)`, `ledgerJson(entries)`, `LEDGER_FILE`.
- `HandoffInput.policy?`: a blocked gate marks the Exorcist `failed` and adds the BLOCKED fact; a pass adds the PASS fact.
## Dashboard (`App.tsx`)
`PolicyPanel` (three checkboxes, saved through the config PUT), `PolicyBadge` on the verification card, `LedgerPanel` (compact
table, Export, Clear). `finishRun(report, extras)` runs once per verification, after the follow-up checks: it evaluates the policy,
appends the ledger entry and stores the gate. `readCron` also keeps the job's `message`.
## Preview CSS
Only classes that already exist plus the few new ones listed in the CSS coverage test are used; new ones are added to `preview.css`.