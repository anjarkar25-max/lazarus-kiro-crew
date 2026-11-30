import { PALETTE } from "./crest.js";
import { el, type SvgNode } from "./svg-nodes.js";
export type ScoreBand = "clear" | "warn" | "risk";
/** Emerald from 90, amber from 70, crimson below. */
export function scoreBand(score: number): ScoreBand {
  return score >= 90 ? "clear" : score >= 70 ? "warn" : "risk";
}
export const BAND_COLOR: Record<ScoreBand, string> = { clear: PALETTE.emerald, warn: PALETTE.amber, risk: PALETTE.crimson };
export interface GaugeView {
  /** Score of the legacy code, 0 to 100. */
  readonly before: number;
  /** Score of the resurrected code, or null while there is no live run. */
  readonly after: number | null;
  /** The live run proved parity. */
  readonly verified: boolean;
}
export const GAUGE_SWEEP_DEG = 270;
export const GAUGE_RADII = { after: 50, before: 38 } as const;
const clampScore = (n: number): number => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);
const fmt = (n: number): string => String(Math.round(n * 100) / 100);
/** The dash pair that draws `score` percent of the 270 degree arc on a circle of radius `r`. */
export function arcDash(r: number, score: number): { readonly dash: string; readonly length: number; readonly circumference: number } {
  const circumference = 2 * Math.PI * r;
  const length = circumference * (GAUGE_SWEEP_DEG / 360) * (clampScore(score) / 100);
  return { dash: `${fmt(length)} ${fmt(circumference)}`, length, circumference };
}
/**
 * The radial gauge, 120x120. The outer arc is the resurrected score, the inner arc the legacy score; both start at 7:30 o'clock
 * and sweep 270 degrees clockwise. With no live run only the inner arc is drawn and the center shows the legacy score.
 */
export function gaugeNode(view: GaugeView, size = 168): SvgNode {
  const before = clampScore(view.before);
  const after = view.after === null ? null : clampScore(view.after);
  const shown = after ?? before;
  const color = BAND_COLOR[scoreBand(shown)];
  const arc = (r: number, score: number, width: number, stroke: string, opacity: number, kind: string): SvgNode =>
    el("circle", {
      cx: 60,
      cy: 60,
      r,
      fill: "none",
      stroke,
      "stroke-width": width,
      "stroke-linecap": "round",
      "stroke-dasharray": arcDash(r, score).dash,
      "stroke-opacity": opacity,
      transform: "rotate(135 60 60)",
      "data-arc": kind,
    });
  const track = (r: number, width: number): SvgNode =>
    el("circle", { cx: 60, cy: 60, r, fill: "none", stroke: PALETTE.slate700, "stroke-width": width, "stroke-linecap": "round", "stroke-dasharray": arcDash(r, 100).dash, "stroke-opacity": 0.7, transform: "rotate(135 60 60)" });
  const label =
    after === null
      ? `Security score: legacy risk ${fmt(before)} of 100, not resurrected yet`
      : `Security score: legacy risk ${fmt(before)} to resurrected ${fmt(after)} of 100${view.verified ? ", verified" : ", parity not proven"}`;
  return el(
    "svg",
    { viewBox: "0 0 120 120", width: size, height: size, role: "img", "aria-label": label, "data-gauge": "radial", "data-before": fmt(before), "data-after": after === null ? "none" : fmt(after) },
    el("title", {}, label),
    track(GAUGE_RADII.after, 9),
    track(GAUGE_RADII.before, 6),
    before > 0 ? arc(GAUGE_RADII.before, before, 6, BAND_COLOR[scoreBand(before)], 0.55, "before") : el("g", {}),
    after !== null && after > 0 ? arc(GAUGE_RADII.after, after, 9, BAND_COLOR[scoreBand(after)], 1, "after") : el("g", {}),
    el("text", { x: 60, y: 62, "text-anchor": "middle", "font-size": 26, "font-weight": 700, fill: color, class: "lz-gauge-num" }, fmt(shown)),
    el("text", { x: 60, y: 76, "text-anchor": "middle", "font-size": 7, fill: PALETTE.muted, class: "lz-gauge-cap" }, after === null ? "LEGACY RISK" : view.verified ? "VERIFIED" : "NOT PROVEN")
  );
}
