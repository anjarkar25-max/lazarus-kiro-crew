# Tasks: Lazarus Kiro Crew App
- [x] 1. `app.json` per the documented App Kit manifest (crons `message`, `contributes.commands`, `setup.configSchema`, minimal permissions).
- [x] 2. Agents: `lazarus-archaeologist`, `lazarus-necromancer`, `lazarus-exorcist`.
- [x] 3. Skills: `resurrect-repo`, `prove-parity-and-mutants`.
- [x] 4. UI: SDK declarations, `lazarus-client.ts`, specimens, `App.tsx`, Vite library build with externals; commit `ui/dist/index.mjs`.
- [x] 5. Repository: `LICENSE`, `README.md`, `.kiro/steering/crew-app-standards.md`, root `package.json`, `tsconfig.json`, `.gitignore` (keeps `ui/dist/`).
- [x] 6. `tests/app.test.ts`: manifest rules, agents, skills, bundle externals, client logic, `ui` type check.
- [x] 7. Verify: `cd ui && npm install && npm run build`, `npx tsc --noEmit` (root and `ui`), `npm test`, live Studio check, leak check.
