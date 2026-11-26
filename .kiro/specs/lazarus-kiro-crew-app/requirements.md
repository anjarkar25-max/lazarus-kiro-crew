# Requirements: Lazarus Kiro Crew App
## Introduction
An installable Kiro Crew app (`lazarus-crew`) that brings the Lazarus Resurrection Engine
(https://github.com/anjarkar25-max/lazarus, live Studio https://lazarus-yf0a.onrender.com) into Kiro Crew: three
agents, two triggered skills, a paused nightly audit cron, two Cmd+K commands and a dashboard page.
Sources (Kiro Crew App Kit): https://kiro.dev/docs/crew/apps/manifest.md, https://kiro.dev/docs/crew/apps/sdk.md,
https://kiro.dev/docs/crew/apps/build-first-app.md, https://kiro.dev/docs/crew/apps/publishing.md,
https://kiro.dev/docs/crew/capabilities/skills.md, https://kiro.dev/docs/crew/features/cron.md.

Where the request and the documented App Kit differ, the documented format wins (the request asks to follow the spec
strictly):
- a cron's prompt is the documented `message` field (there is no `prompt` field on a cron);
- Cmd+K commands are declared under `contributes.commands` (each needs `id`, `title`, `prompt`), not a root
  `commands` field.
## Requirements
### R1. Manifest (`app.json`)
1. Required fields: `name` `lazarus-crew` (matches `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`), `version` `1.0.0` (semver
   `X.Y.Z`), `displayName` `Lazarus Resurrection Crew`, and a short `description` (autonomous ES5/CommonJS
   resurrection inside Kiro Crew, exact `Object.is` parity, AST mutation audits, `tsc --strict`). All non-empty strings.
2. Recommended fields: `author` `Ashlesha Anjarkar`, `license` `MIT`, `minKiroCrewVersion` `0.13.0` (the first version
   that installs from a git URL), `tags` = `legacy`, `commonjs`, `typescript`, `modernization`, `fuzzing`,
   `mutation-testing`, `lazarus`. Store listing: `repo`, `highlights`.
3. Resources: `agents` = the three files in `agents/`; `skills` = `skills/resurrect-repo`,
   `skills/prove-parity-and-mutants`.
4. `crons`: one job `nightly-legacy-audit`, `cron_expr` `0 3 * * 1-5`, `agent` `lazarus-archaeologist`, `enabled`
   `false` (JSON boolean, registers paused until the user configures it), and a `message` that tells the agent what to
   audit and to report without changing files.
5. `contributes.commands`: two Cmd+K entries, each with `id`, `title`, `prompt` and a text `argument`: resurrect a
   legacy CommonJS file or snippet, and run a mutation + `tsc --strict` parity audit.
6. `ui`: `entry` `dist/index.mjs`, one page `{ route: "/apps/lazarus-crew", label: "Lazarus Crew", icon: "Zap" }`,
   `sidebar` `{ section: "Apps", order: 10 }`.
7. `setup.configSchema`: a JSON Schema object with `lazarusStudioUrl` (HTTPS URI, default
   `https://lazarus-yf0a.onrender.com`) and `targetLegacyDir` (default `./src`).
8. `permissions` (declare only what is used): `api` = `/api/status`, `/api/crons`, `/api/apps/lazarus-crew/config`;
   `events` = `notification`, `slots`; `mcpTools` = `cron_list`, `cron_add`; `storage`, `cron`, `network` = `true`.
9. Every path in `agents`, `skills` and `ui.entry` is relative, has no `..` segment, resolves inside the app root and
   exists on disk. No absolute paths anywhere in the manifest.
### R2. Agents (`agents/*.json`)
1. `lazarus-archaeologist`, `lazarus-necromancer`, `lazarus-exorcist`: each has `name` (equal to the file name),
   `model` `auto`, `description`, `prompt`, and `tools` `["@kirocrew-core"]`.
2. Archaeologist: scans legacy CommonJS/ES5, maps `require('./...')` graphs, flags `| 0` and prototype patterns,
   dispatches work to the Necromancer. Necromancer: modernizes to ES2022/strict TypeScript, accepts only
   `tsc --strict: 0 errors`, rolls back a rewrite when the Exorcist reports a counterexample. Exorcist: exact
   `Object.is` parity (`-0`, `NaN`, 32-bit overflow) and mutation kill strength before approving a PR export.
3. Prompts never claim parity that a run did not prove, and never tell an agent to execute legacy code on the host.
### R3. Skills (`skills/*/SKILL.md`)
1. YAML frontmatter with `name` (equal to the folder), `description`, `triggers` (list) and `always: false`:
   `resurrect-repo` with `[resurrect, legacy, commonjs, es5, modernize]`; `prove-parity-and-mutants` with
   `[parity, mutation, exorcist, fuzz, tsc]`.
2. `resurrect-repo`: audit a legacy directory, verify parity through the Lazarus Studio or CLI, produce a typed PR
   bundle, using the real Lazarus commands and routes.
3. `prove-parity-and-mutants`: the `-0`, `NaN` and 32-bit `| 0` invariants and how to run "Prove the Proof"
   (`POST /api/mutation-audit`), with honest reading of survivors.
### R4. Dashboard (`ui/src/App.tsx` -> committed `ui/dist/index.mjs`)
1. React + TypeScript, default-exported page component, using `useAppApi`, `useAppEvents`, `useChatLauncher`,
   `useNotify`, `useAppInfo` and `PageHeader`, `Card`, `CardTitle`, `Btn`, `Badge`, `StatCard`, `Input`, `EmptyState`.
2. `@kirocrew/app-sdk` is not installed: `ui/src/kirocrew-sdk.d.ts` declares the hooks and components. Vite library
   mode emits ESM `ui/dist/index.mjs` with `react`, `react-dom`, `react/jsx-runtime`, `lucide-react`,
   `@kirocrew/app-sdk` and `@kirocrew/app-sdk/ui` external.
3. Stat cards: Crew status (`GET /api/status`), the nightly audit cron (`GET /api/crons`, found by name), and the
   Lazarus Engine connection (`GET <studio>/health`).
4. Quick Legacy Resurrection Launcher: paste a snippet or pick `stringHash32` / `legacy-int-halve`, then either
   - dispatch it to `lazarus-archaeologist` or `lazarus-necromancer` with `useChatLauncher()`, or
   - verify it live against the configured Studio: `POST /api/scan` (schema), `POST /api/resurrect` (SSE), then
     `POST /api/mutation-audit`, each with its own timeout and abort, showing parity, attempts, the mutation kill score
     and the `tsc --strict` result inline. Every failure (timeout, HTTP error, unreachable or blocked by the browser,
     malformed stream) is shown with its cause; nothing is fabricated.
5. Crew roster and nightly audit panel: the 3 agents, 2 skills and the cron schedule, shown as paused until resumed.
   Studio URL and target directory are read from and saved to `/api/apps/lazarus-crew/config`.
6. The Studio URL must be `https://` (or `http://localhost` / `127.0.0.1` for local development).
7. `ui/dist/` is committed (not git-ignored).
### R5. Repository
1. MIT `LICENSE` (Copyright 2026 Ashlesha Anjarkar), `README.md` (architecture, `kirocrew app install
   https://github.com/anjarkar25-max/lazarus-kiro-crew.git --ref main`, the local REST install, a screenshot
   placeholder, link to `anjarkar25-max/lazarus`), `.kiro/steering/crew-app-standards.md`.
2. Root `package.json` with Vitest + TypeScript; `tests/app.test.ts` checks R1-R4: manifest validation rules, agents,
   skill frontmatter, the bundle (exists, non-empty, parses as ESM, imports the SDK and React as externals and contains
   no bundled copy of them), the live-verify client logic with an injected `fetch`, and the `ui` type check.
3. `npm test` and `npx tsc --noEmit` (root and `ui/`) pass with 0 errors.
