# Requirements: V29 Render Deployment (free tier)
Scope: `scripts/server.mjs`, `scripts/hook-test-worker.mjs`, `ui/web.vite.config.mjs`, `package.json` scripts, `render.yaml`, `.gitignore`, `tests/deploy.test.ts`, `README.md`. No new runtime or dev npm dependency, no change to `ui/src`, `app.json` or `scripts/preview.mjs`, and all 276 existing tests stay green.
## R1. Production server
1. `npm start` runs `node scripts/server.mjs`, which binds `process.env.HOST || "0.0.0.0"` and `Number(process.env.PORT) || 3001`. It needs no watcher and no dev dependency at run time (Node built-ins and `hooks/gate-policy.mjs` only).
2. `GET /health` answers `200` JSON `{ status: "ok", app: "lazarus-kiro-crew", specimens: 10, rules: "LAZ001-LAZ013", hookGate: "fail-closed" }`. It is served even when the UI is not built.
3. `GET /` and `GET /index.html` serve the built Mission Control page with `Cache-Control: no-cache, no-store, must-revalidate`.
4. `/__preview/config` and the allowlisted `POST /api/*` Studio routes (`PROXIED_API_PATHS`) work as in `npm run preview`, so the dashboard's "Verify live" works on the hosted page. Any other path is a JSON 404, any other method a JSON 405.
## R2. Public-hosting guardrails
1. `POST /api/hook-test` takes `{ event, memory? }` and returns the `evaluateGate` verdict. The body is at most 32 KB (413 above that, also when the stream is longer than its Content-Length), must be JSON (400 otherwise), `event` must be an object, `memory` may only hold the two boolean gate flags.
2. Evaluation runs in a worker thread that is terminated after 5 s (408 JSON). At most 4 run at once (429 JSON). Nothing is written to disk; the payload lives in memory only.
3. The Studio proxy caps the request body at 256 KB and forwards only to the configured https (or localhost) target.
4. Every error is a JSON `{ error, ... }` body. A bad request never ends the process.
## R3. Crew Memory bounds
1. Crew Memory keeps its caps (20 notes, 200 characters per note) and `readMemory` falls back to `DEFAULT_MEMORY` on bad input. The hosted page keeps memory in the page only, so a reload restores the default state.
## R4. Render blueprint
1. `render.yaml` defines one Node web service `lazarus-kiro-crew`, `plan: free`, `healthCheckPath: /health`, a build command that installs dependencies (dev included) and builds `ui/dist/index.mjs` and the hosted page, and start command `npm start`.
## R5. Verification
1. New tests cover `/health`, the `Cache-Control` header, hook-tester 400/413/408/429 paths, the Studio proxy allowlist and `render.yaml`. `npm run typecheck` has 0 errors and `npm test` has 0 failures and leaves no process behind.
