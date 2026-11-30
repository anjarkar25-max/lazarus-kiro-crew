import { el, type SvgNode } from "./svg-nodes.js";
/** The Lazarus palette shared by the crest, the gauge and the styles. */
export const PALETTE = {
  slate950: "#070b14",
  slate900: "#0b1020",
  slate800: "#111827",
  slate700: "#1f2937",
  violet: "#8b5cf6",
  violetSoft: "#c4b5fd",
  emerald: "#10b981",
  emeraldSoft: "#6ee7b7",
  amber: "#f59e0b",
  crimson: "#ef4444",
  text: "#e5e7eb",
  muted: "#94a3b8",
} as const;
export const CREST_TITLE = "Lazarus Brand Crest";
const SHIELD = "M32 3 L57 11 V32 C57 46 46 56 32 61 C18 56 7 46 7 32 V11 Z";
const WING_L = "M30 24 C22 22 15 26 11 34 C17 31 22 32 26 36 C22 36 19 38 17 42 C23 40 27 41 30 46 Z";
const WING_R = "M34 24 C42 22 49 26 53 34 C47 31 42 32 38 36 C42 36 45 38 47 42 C41 40 37 41 34 46 Z";
/**
 * The crest: a dark-slate shield with a violet to emerald edge and a circuit-phoenix (two wings, a body, a three-line tail and
 * circuit traces that end in nodes). 64x64 viewBox. `idPrefix` keeps the gradient ids unique when two crests share a page.
 */
export function crestNode(size = 44, idPrefix = "lz-crest"): SvgNode {
  const bg = `${idPrefix}-bg`;
  const ring = `${idPrefix}-ring`;
  const bird = `${idPrefix}-bird`;
  return el(
    "svg",
    { viewBox: "0 0 64 64", width: size, height: size, role: "img", "aria-label": CREST_TITLE, "data-crest": "lazarus" },
    el("title", {}, CREST_TITLE),
    el(
      "defs",
      {},
      el("linearGradient", { id: bg, x1: 0, y1: 0, x2: 0, y2: 1 }, el("stop", { offset: 0, "stop-color": "#151d33" }), el("stop", { offset: 1, "stop-color": PALETTE.slate950 })),
      el("linearGradient", { id: ring, x1: 0, y1: 0, x2: 1, y2: 1 }, el("stop", { offset: 0, "stop-color": PALETTE.violet }), el("stop", { offset: 1, "stop-color": PALETTE.emerald })),
      el("linearGradient", { id: bird, x1: 0, y1: 0, x2: 0, y2: 1 }, el("stop", { offset: 0, "stop-color": PALETTE.violetSoft }), el("stop", { offset: 1, "stop-color": PALETTE.emerald }))
    ),
    el("path", { d: SHIELD, fill: `url(#${bg})`, stroke: `url(#${ring})`, "stroke-width": 2, "stroke-linejoin": "round" }),
    el("path", { d: "M32 6.5 L54 13.4 V32 C54 44 44.6 53 32 57.5", fill: "none", stroke: "#ffffff", "stroke-opacity": 0.1, "stroke-width": 1 }),
    el("path", { d: WING_L, fill: `url(#${bird})`, "fill-opacity": 0.92 }),
    el("path", { d: WING_R, fill: `url(#${bird})`, "fill-opacity": 0.92 }),
    el("path", { d: "M32 14 L35.2 22 L32 46 L28.8 22 Z", fill: PALETTE.text }),
    el("path", { d: "M32 46 L28 55 M32 46 L32 57 M32 46 L36 55", fill: "none", stroke: PALETTE.emerald, "stroke-width": 1.6, "stroke-linecap": "round" }),
    el("path", { d: "M17 42 H12 M47 42 H52 M20 33 H15 V29 M44 33 H49 V29", fill: "none", stroke: PALETTE.emeraldSoft, "stroke-width": 1, "stroke-linecap": "round", "stroke-linejoin": "round" }),
    el("circle", { cx: 12, cy: 42, r: 1.5, fill: PALETTE.emerald }),
    el("circle", { cx: 52, cy: 42, r: 1.5, fill: PALETTE.emerald }),
    el("circle", { cx: 15, cy: 29, r: 1.5, fill: PALETTE.violetSoft }),
    el("circle", { cx: 49, cy: 29, r: 1.5, fill: PALETTE.violetSoft }),
    el("circle", { cx: 32, cy: 19, r: 1.4, fill: PALETTE.slate950 })
  );
}
