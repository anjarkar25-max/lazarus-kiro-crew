# Design: Lazarus Kiro Crew App
## Layout
```
app.json
agents/lazarus-{archaeologist,necromancer,exorcist}.json
skills/resurrect-repo/SKILL.md
skills/prove-parity-and-mutants/SKILL.md
ui/package.json, ui/tsconfig.json, ui/vite.config.ts
ui/src/App.tsx            page (default export)
ui/src/lazarus-client.ts  pure Studio client: URL check, timeouts, SSE parsing, result mapping (no React)
ui/src/specimens.ts       built-in specimens
ui/src/kirocrew-sdk.d.ts  ambient declarations for @kirocrew/app-sdk and @kirocrew/app-sdk/ui
ui/dist/index.mjs         committed build output
tests/app.test.ts, package.json, tsconfig.json, vitest.config.ts
.kiro/steering/crew-app-standards.md, LICENSE, README.md
```
## Manifest decisions
- `ui.entry` is `dist/index.mjs`, built from `ui/`, as in the App Kit's "Build your first app" example (the host
  serves `/apps/<name>/ui/`). The page component is the bundle's default export, as in that example. No `mount`
  function is exported: it would need `react-dom/client`, which the host's import map is not documented to provide.
- No `platform` field: the documented default (`macos`, `linux`) applies.
- `permissions.api` is the only enforced field, so it lists exactly the three paths the page calls.
## SDK declarations
- Signatures are documented only by name and example. `useAppApi()` returns `{ get, post, put, patch, del }`
  resolving to parsed JSON (the example does `api.get('/api/status').then(setData)`). Component props are declared
  minimally (children, className, standard button and input attributes, `title`/`subtitle`, `label`/`value`/`accent`)
  and only those are used.
- `useChatLauncher()` is declared as `(opts: { agent?: string; message?: string }) => void`, the documented purpose
  ("navigate to chat with optional agent + message"); the exact parameter shape is not documented.
## Live verification (`lazarus-client.ts`)
- `normalizeStudioUrl`: `https:` only (plus `http://localhost|127.0.0.1`), no credentials, origin only.
- Each request gets its own `AbortController` and timeout: health 5 s, scan 10 s, resurrect 60 s, audit 45 s. A caller
  signal aborts all of them.
- `readSse(response, onFrame)` splits on blank lines and parses `data:` frames; the resurrect result is the `result`
  frame, an `error` frame becomes an error, and a stream that ends without a result is an error.
- Failures are typed: `timeout`, `http` (status + server error), `network` (unreachable, offline, or blocked by the
  browser's CORS policy: a browser cannot tell these apart), `protocol` (malformed body).
- The Studio sends no CORS headers today, so a browser call from the Crew dashboard origin is expected to be blocked
  unless the Studio adds them or the app gains a backend proxy. The page reports this honestly and offers the agent
  dispatch and an "Open in Lazarus Studio" link (`#specimen=` permalink) instead.
## Tests
- Manifest rules are re-implemented from the documented validation list (canonical resolve + containment).
- The bundle is parsed with acorn as a module; its import declarations must include `react/jsx-runtime` and
  `@kirocrew/app-sdk(/ui)`, and the text must not contain React's or the SDK's internals.
- `lazarus-client.ts` is imported directly by Vitest and exercised with an injected `fetch`.
- The `ui` type check runs `tsc --noEmit -p ui`.
