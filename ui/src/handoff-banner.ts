import { createElement as h, useState, type ReactElement } from "react";
import { STUDIO_URL, runHandoffGate, type Handoff, type HandoffGate } from "./handoff.js";
import { RULE_META, type RuleId } from "./security-shield.js";
/**
 * The "Live Handoff from Lazarus Studio" banner. Written with createElement (no JSX) so the root tests can render it.
 * Every query-derived value is a React child string, which React inserts as a text node: there is no markup path.
 * The return link is the constant STUDIO_URL, never a query value.
 */
export interface HandoffBannerProps {
  readonly handoff: Handoff;
  /** The specimen code currently in the launcher: the gate runs on it. */
  readonly code: string;
  readonly onDismiss: () => void;
}
export function HandoffBanner({ handoff, code, onDismiss }: HandoffBannerProps): ReactElement {
  const [gate, setGate] = useState<HandoffGate | null>(null);
  const [active, setActive] = useState<RuleId | null>(null);
  const chips = handoff.rules.map((rule) => {
    const confirmed = gate?.confirmed.includes(rule) === true;
    return h(
      "button",
      {
        key: rule,
        type: "button",
        className: "lz-chip lz-handoff-chip",
        "data-rule": rule,
        "data-tone": confirmed ? "risk" : "warn",
        "data-confirmed": String(confirmed),
        "aria-pressed": active === rule,
        title: `${rule} ${RULE_META[rule].name}`,
        onClick: () => setActive(active === rule ? null : rule),
      },
      rule,
    );
  });
  const activeMeta = active === null ? null : RULE_META[active];
  return h(
    "section",
    { id: "studioHandoffBanner", className: "lz-handoff", "data-testid": "studio-handoff", "aria-label": "Live handoff from Lazarus Studio" },
    h(
      "div",
      { className: "lz-handoff-top" },
      h("b", { className: "lz-handoff-title" }, "Live Handoff from Lazarus Studio"),
      handoff.specimen !== null && h("span", { className: "lz-pill", "data-tone": "violet", "data-testid": "handoff-specimen" }, handoff.specimen),
      handoff.specimenRejected && h("span", { className: "lz-pill", "data-tone": "crimson", "data-testid": "handoff-specimen-rejected" }, "specimen name rejected"),
      handoff.parity !== null && h("span", { className: "lz-pill", "data-tone": "emerald", "data-testid": "handoff-parity" }, `${handoff.parity} parity`),
      h("span", { className: "lz-handoff-chips", "data-testid": "handoff-rules" }, chips),
      h("a", { className: "lz-handoff-link", href: STUDIO_URL, rel: "noopener noreferrer", "data-testid": "handoff-return" }, "\u2190 Return to Lazarus Studio"),
    ),
    h(
      "div",
      { className: "lz-handoff-actions" },
      h("button", { type: "button", className: "lz-handoff-btn", "data-testid": "handoff-run-gate", onClick: () => setGate(runHandoffGate(code, handoff.rules)) }, "Run PreToolUse Gate for This Specimen"),
      h("button", { type: "button", className: "lz-handoff-btn", "data-testid": "handoff-dismiss", onClick: onDismiss }, "Dismiss"),
      activeMeta !== null && active !== null && h("span", { className: "lz-handoff-note", "data-testid": "handoff-rule-note" }, `${active} ${activeMeta.name} (${activeMeta.severity} severity, ${activeMeta.pillar})`),
    ),
    gate !== null &&
      h(
        "div",
        { className: "lz-hook-row", "data-testid": "handoff-gate-result", "data-exit": String(gate.side.exit) },
        h("span", { className: "lz-exit", "data-exit": String(gate.side.exit) }, `EXIT ${gate.side.exit} \u00b7 ${gate.side.exit === 2 ? "BLOCKED" : "ALLOWED"}`),
        h("span", { className: "font-mono text-muted", "data-testid": "handoff-gate-line" }, gate.side.line),
        handoff.rules.length > 0 && h("span", { className: "text-muted", "data-testid": "handoff-gate-confirmed" }, `${gate.confirmed.length} of ${handoff.rules.length} flagged rules confirmed by the gate`),
      ),
  );
}
