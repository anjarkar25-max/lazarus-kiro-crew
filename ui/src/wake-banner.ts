import { createElement as h, useSyncExternalStore, type ReactElement } from "react";
import { WAKE_MESSAGE, isWaking, subscribeWaking } from "./resilient-fetch.js";
/**
 * The calm status line shown while a request waits out a Render cold start (see resilient-fetch.ts). It renders nothing
 * otherwise. Written with createElement (no JSX) so the root tests can render it. The text is a constant.
 */
export function WakeBanner(): ReactElement | null {
  const waking = useSyncExternalStore(subscribeWaking, isWaking, isWaking);
  if (!waking) return null;
  return h(
    "div",
    { className: "lz-wake", role: "status", "aria-live": "polite", "data-wake": "true" },
    h("span", { className: "lz-wake-dot", "aria-hidden": "true" }),
    h("span", null, WAKE_MESSAGE)
  );
}
