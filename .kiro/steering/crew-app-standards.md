---
inclusion: always
---
# Kiro Crew App Standards (lazarus-crew)
- Manifest: `app.json` follows https://kiro.dev/docs/crew/apps/manifest.md. `name` is kebab-case, `version` is `X.Y.Z`, and the required fields are non-empty. Every path in `agents`, `skills`, `sops`, `ui.entry` and `ui.pages[].entryPoint` is relative and stays inside the app root (no absolute paths, no `..`). Crons use `cron_expr` or `every`, plus `message`; `enabled` is a JSON boolean and ships `false` for jobs that need configuration. Cmd+K commands go under `contributes.commands` (`id`, `title`, `prompt`).
- Permissions: declare only what the app uses. `permissions.api` is the enforced allowlist, so it must list exactly the Gateway paths the UI calls.
- UI bundling: never install or bundle `@kirocrew/app-sdk`. The host provides it, React and lucide-react through its import map. Keep `react`, `react-dom`, `react/jsx-runtime`, `lucide-react`, `@kirocrew/app-sdk` and `@kirocrew/app-sdk/ui` external, and type the SDK with the ambient declarations in `ui/src/kirocrew-sdk.d.ts`. Commit the built `ui/dist/index.mjs` and never git-ignore `ui/dist/`; rebuild it with `cd ui && npm run build` after every UI change.
- Security: no secrets in the manifest, the bundle or agent prompts. Outbound calls go only to the configured Lazarus Studio (`https://`, or `http://localhost` for development), with a timeout and an abort on each. Render remote data as text only. Agents never execute legacy code on the host, because Lazarus runs it only inside its sandbox. Never report parity, mutation scores or `tsc --strict` results that a run did not produce.
- Verification: `npm test` and `npx tsc --noEmit` (root and `ui/`) must pass with 0 errors before a commit.
