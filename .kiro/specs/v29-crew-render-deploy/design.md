# Design: V29 Render Deployment
- `npm run preview` is a Vite dev server (port 4173) and stays as it is. Production uses a static build of the same page: `ui/web.vite.config.mjs` builds `ui/preview.html` with the mock SDK aliases into `ui/web-dist/` (git-ignored, built on Render).
- `scripts/server.mjs` exports `createProductionServer({ port, host, staticDir, target, hookTimeoutMs })` and starts it when run directly. Plain `node:http`. Routes: `/health`, `/`, `/index.html` (no-store), `/__preview/config`, static files under `staticDir` (resolved path must stay inside it), `POST /api/hook-test`, allowlisted Studio proxy.
- Body reading is shared: `readBody(req, limit)` rejects early on Content-Length and again while streaming, then the response carries `Connection: close`.
- Hook evaluation: `scripts/hook-test-worker.mjs` imports `hooks/gate-policy.mjs` and posts the verdict back. The server terminates it after the timeout (this also stops a ReDoS in user code). An active-worker counter caps concurrency.
- Server timeouts: `requestTimeout` 30 s, `keepAliveTimeout` 65 s (above Render's proxy), SIGTERM closes the server.
- Render: `NPM_CONFIG_INCLUDE=dev` keeps dev dependencies installed although Render sets `NODE_ENV=production`.
- Node 18+ built-ins only; no `any`, no JSON-RPC (this is a browser HTTP surface, not the orchestrator/sandbox IPC).
