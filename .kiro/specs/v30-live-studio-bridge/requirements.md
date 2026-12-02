# Requirements: V30 Live Studio Bridge (inbound)

Clicking "Open Specimen in Live Kiro Crew" on https://lazarus-yf0a.onrender.com opens Mission Control at
https://lazarus-kiro-crew.onrender.com with `?specimen=&parity=&rules=&source=lazarus-studio`.

1. On load, Mission Control parses `window.location.search` for `specimen`, `parity`, `rules` and `source`.
2. When `source=lazarus-studio` or a `specimen` parameter is present, a banner `#studioHandoffBanner` ("Live Handoff from Lazarus Studio") shows the specimen badge, the parity pill, one chip per flagged rule, a `Return to Lazarus Studio` link, a `Dismiss` button and a `Run PreToolUse Gate for This Specimen` button.
3. The gate button runs the same fail-closed evaluator as `hooks/pretooluse-lazarus-gate.mjs` on the specimen's legacy code and shows `EXIT 2 / EXIT 0`; rule chips confirmed by the gate are highlighted.
4. A known specimen id (case-insensitive) is preloaded into the launcher.
5. With no query parameters the banner is not rendered at all.
6. Query values are untrusted. Each is length-capped and allowlisted: `specimen` `[A-Za-z][A-Za-z0-9_-]{0,63}`, `parity` a number 0..100 with an optional `%`, `rules` only `LAZ001`..`LAZ013`, `source` only `lazarus-studio`. Anything else is dropped. Values reach the DOM only as React text nodes (no `innerHTML`, no `dangerouslySetInnerHTML`). The return link is a constant.
7. No new runtime dependency, no new worker, `/health`, `render.yaml`, all tabs and the 304 existing tests are unchanged.
