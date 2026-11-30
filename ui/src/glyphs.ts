import { PALETTE } from "./crest.js";
import type { PillarId, PillarState } from "./security-shield.js";
import { el, type SvgNode } from "./svg-nodes.js";
import type { StageStatus } from "./lazarus-client.js";
export const STATE_COLOR: Record<PillarState, string> = { clear: PALETTE.emerald, warn: PALETTE.amber, risk: PALETTE.crimson };
export const STATUS_COLOR: Record<StageStatus, string> = { pending: "#6b7280", running: PALETTE.violet, done: PALETTE.emerald, warn: PALETTE.amber, failed: PALETTE.crimson };
const SHIELD_24 = "M12 2 L21 5 V12 C21 17 17 21 12 22 C7 21 3 17 3 12 V5 Z";
/** A 24x24 shield outline with one glyph per pillar, drawn in the pillar's state color. */
export function pillarIconNode(id: PillarId, state: PillarState): SvgNode {
  const c = STATE_COLOR[state];
  const stroke = { fill: "none", stroke: c, "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" } as const;
  const glyph: SvgNode[] =
    id === "memory-buffer"
      ? [el("path", { d: "M8 9.5 H16 M8 12.5 H16 M8 15.5 H13", ...stroke })]
      : id === "prototype-leaks"
        ? [el("path", { d: "M9 9 L12 12 L15 9 M12 12 V16", ...stroke }), el("circle", { cx: 9, cy: 9, r: 1.2, fill: c }), el("circle", { cx: 15, cy: 9, r: 1.2, fill: c }), el("circle", { cx: 12, cy: 16, r: 1.2, fill: c })]
        : id === "redos-eval"
          ? [el("path", { d: "M15.5 10.5 A3.8 3.8 0 1 0 15.8 14", ...stroke }), el("path", { d: "M15.8 8.2 V10.8 H13.2", ...stroke })]
          : [el("text", { x: 12, y: 15, "text-anchor": "middle", "font-size": 7.5, "font-weight": 700, fill: c, "font-family": "ui-monospace,Consolas,monospace" }, "01")];
  return el("svg", { viewBox: "0 0 24 24", width: 24, height: 24, "aria-hidden": "true", "data-pillar-icon": id }, el("path", { d: SHIELD_24, fill: c, "fill-opacity": 0.12, stroke: c, "stroke-width": 1.4, "stroke-linejoin": "round" }), ...glyph);
}
/** A 28x28 timeline node: a soft halo (pulsing while the stage runs), a ring, and the stage number, a check or a cross. */
export function stageNodeNode(index: number, status: StageStatus): SvgNode {
  const c = STATUS_COLOR[status];
  const mark =
    status === "done"
      ? el("path", { d: "M9.5 14.5 L12.5 17.5 L18.5 10.5", fill: "none", stroke: c, "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" })
      : status === "failed"
        ? el("path", { d: "M10 10 L18 18 M18 10 L10 18", fill: "none", stroke: c, "stroke-width": 2, "stroke-linecap": "round" })
        : el("text", { x: 14, y: 18, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: c }, status === "warn" ? "!" : String(index + 1));
  return el(
    "svg",
    { viewBox: "0 0 28 28", width: 28, height: 28, class: "lz-node", "aria-hidden": "true", "data-node-status": status },
    el("circle", { cx: 14, cy: 14, r: 13, fill: c, "fill-opacity": status === "pending" ? 0.1 : 0.22, class: "lz-node-halo" }),
    el("circle", { cx: 14, cy: 14, r: 9.5, fill: "#070b14", stroke: c, "stroke-width": 1.6 }),
    mark
  );
}
/** The connector between two stages: a line and an arrowhead in the color of the stage it leaves (dashed until that stage is done). */
export function stageLinkNode(from: StageStatus): SvgNode {
  const c = STATUS_COLOR[from];
  return el(
    "svg",
    { viewBox: "0 0 40 24", width: 40, height: 24, class: "lz-link", "aria-hidden": "true", "data-link-from": from },
    el("path", { d: "M3 12 H29", fill: "none", stroke: c, "stroke-width": 2, "stroke-linecap": "round", ...(from === "done" ? {} : { "stroke-dasharray": "3 4" }) }),
    el("path", { d: "M27 6 L36 12 L27 18 Z", fill: c, "fill-opacity": from === "pending" ? 0.5 : 1 })
  );
}
