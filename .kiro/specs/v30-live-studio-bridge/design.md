# Design: V30 Live Studio Bridge

- `ui/src/handoff.ts` (pure, no React): `parseHandoff(search)` returns `Handoff | null`; `runHandoffGate(code)` runs `evaluateGate` (same function as the hook) on a `export_bundle` event; `findSpecimen(id)`.
- `ui/src/handoff-banner.ts` (React via `createElement`, so root tests can import it): `HandoffBanner` renders only text nodes.
- `ui/src/App.tsx`: reads `window.location.search` once (lazy `useState`), preloads a known specimen, renders the banner above `MissionHeader`.
- `ui/src/theme.ts`: dark-glass `.lz-handoff` styles under `.lz-root`.
- Client-only: no server change, so `/health` and the Render config are untouched. Dismiss only hides the banner in memory.
