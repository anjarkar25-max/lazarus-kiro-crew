import { createElement, Fragment, useMemo, useState, type ReactNode } from "react";
import { crestNode } from "./crest.js";
import type { HookSide } from "./hook-gate.js";
import { gaugeNode } from "./gauge.js";
import { STATE_COLOR, STATUS_COLOR, pillarIconNode, stageLinkNode, stageNodeNode } from "./glyphs.js";
import type { HandoffStage, StageStatus } from "./lazarus-client.js";
import { RULE_META, RULE_RANGE, ruleIdsIn, type RuleId, type ShieldView } from "./security-shield.js";
import { diffLines, highlightLines, tokenClass, type LineMark } from "./syntax.js";
import { reactAttrName, type SvgNode } from "./svg-nodes.js";
import { THEME_CSS } from "./theme.js";

const DOT = "\u00b7";
const ARROW = "\u2192";
/** Renders an SvgNode tree as React elements (text only, never markup strings). */
function renderNode(node: SvgNode | string, key: number): ReactNode {
  if (typeof node === "string") return node;
  const props: Record<string, string | number> = { key };
  for (const [name, value] of Object.entries(node.attrs)) props[reactAttrName(name)] = value;
  return createElement(node.tag, props, ...node.children.map((c, i) => renderNode(c, i)));
}
export function SvgView({ tree }: { tree: SvgNode }) {
  return <Fragment>{renderNode(tree, 0)}</Fragment>;
}
/** The page styles as one element. */
export function ThemeStyle() {
  return <style data-lazarus-theme="v29">{THEME_CSS}</style>;
}
/** The scope of every V29 style: wraps the page body and carries the `<style>` element. */
export function ThemeRoot({ children }: { children: ReactNode }) {
  return (
    <div className="lz-root">
      <ThemeStyle />
      {children}
    </div>
  );
}
export function MissionHeader({ specimens }: { specimens: number }) {
  return (
    <header className="lz-header" data-testid="mission-header">
      <span className="lz-crest" data-testid="brand-crest">
        <SvgView tree={crestNode(52)} />
      </span>
      <div className="lz-brand">
        <div className="lz-brand-name">Lazarus Kiro Crew {DOT} Mission Control</div>
        <div className="lz-brand-sub">Three agents resurrect legacy JavaScript. A fail-closed hook and a signed ledger prove it.</div>
      </div>
      <div className="lz-pills" data-testid="header-pills">
        <span className="lz-pill" data-tone="violet">
          <span className="lz-dot" />
          {specimens} Specimens
        </span>
        <span className="lz-pill" data-tone="emerald">
          {RULE_RANGE}
        </span>
        <span className="lz-pill" data-tone="crimson">
          Fail-Closed PreToolUse
        </span>
        <span className="lz-pill" data-tone="emerald">
          Ed25519 Signed
        </span>
      </div>
    </header>
  );
}
function RuleChip({ rule, tone }: { rule: RuleId; tone: "risk" | "warn" | "clear" }) {
  return (
    <span className="lz-chip" data-tone={tone} data-rule={rule} title={`${rule} ${RULE_META[rule].name}`}>
      {rule}
    </span>
  );
}
/** The security gauge plus the 4-pillar shield strip for the active specimen. */
export function SecurityPanel({ view }: { view: ShieldView }) {
  const gauge = gaugeNode({ before: view.beforeScore, after: view.afterScore, verified: view.mode === "verified" });
  const afterText = view.afterScore !== null ? String(view.afterScore) : view.mode === "unproven" ? "not proven" : "pending";
  return (
    <div data-testid="security-panel" data-mode={view.mode}>
      <div className="lz-security">
        <div className="lz-gauge-box" data-testid="security-gauge">
          <SvgView tree={gauge} />
          <div className="lz-gauge-flow">
            <span>
              Legacy Risk <b>{view.beforeScore}</b>
            </span>
            <span aria-hidden="true">{ARROW}</span>
            <span>
              Resurrected Verified <b>{afterText}</b>
            </span>
          </div>
        </div>
        <div className="lz-shield" data-testid="shield-strip">
          {view.pillars.map((p) => (
            <div key={p.id} className="lz-pillar" data-pillar={p.id} data-state={p.state} data-fixed={p.fixed ? "true" : "false"}>
              <div className="lz-pillar-head">
                <SvgView tree={pillarIconNode(p.id, p.state)} />
                <span>{p.label}</span>
              </div>
              <div className="lz-pillar-word" style={{ color: STATE_COLOR[p.state] }}>
                {p.word}
              </div>
              <div className="lz-pillar-rules">
                {p.firing.map((r) => (
                  <RuleChip key={r} rule={r} tone={RULE_META[r].severity === "high" ? "risk" : "warn"} />
                ))}
                {p.fixed && view.beforeRules.filter((r) => p.rules.includes(r)).map((r) => <RuleChip key={r} rule={r} tone="clear" />)}
              </div>
              <div className="lz-pillar-note">{p.fixed ? "fixed by the verified rewrite" : p.firing.length > 0 ? "fires on this code" : p.rules.join(` ${DOT} `)}</div>
            </div>
          ))}
        </div>
      </div>
      <p className="lz-fineprint">
        Local static heuristic over {RULE_RANGE}: 100 minus 25 per high, 12 per medium and 6 per low rule that fires. It is not a Studio metric.
        {view.mode === "legacy" && " Verify live to score the resurrected code."}
        {view.mode === "unproven" && " Parity is not proven, so the strip keeps the legacy state."}
      </p>
    </div>
  );
}
/** Raw text in, highlighted `<pre>` out. The textContent of the `<pre>` is exactly `code`. */
export function CodeView({ code, label, testId, marks }: { code: string; label: string; testId: string; marks?: readonly LineMark[] }) {
  const lines = useMemo(() => highlightLines(code), [code]);
  const [copied, setCopied] = useState("");
  function copy(): void {
    const clip = globalThis.navigator?.clipboard;
    if (clip === undefined) {
      setCopied("Clipboard unavailable");
      return;
    }
    clip.writeText(code).then(
      () => setCopied("Copied"),
      () => setCopied("Copy blocked")
    );
  }
  return (
    <div className="lz-codebox" data-testid={testId}>
      <div className="lz-codebar">
        <span>{label}</span>
        {copied !== "" && <span role="status">{copied}</span>}
        <button type="button" onClick={copy} aria-label={`Copy ${label} code`}>
          Copy
        </button>
      </div>
      <pre className="lz-code" tabIndex={0} aria-label={`${label} code`}>
        {lines.map((line, i) => (
          <span key={i} className="lz-line" data-mark={marks?.[i] ?? "same"}>
            {line.tokens.map((t, j) => {
              const cls = tokenClass(t.type);
              return cls === undefined ? <Fragment key={j}>{t.text}</Fragment> : <span key={j} className={cls}>{t.text}</span>;
            })}
            {i < lines.length - 1 ? "\n" : ""}
          </span>
        ))}
      </pre>
    </div>
  );
}
/** The legacy code and the resurrected code side by side, with removed and added lines marked. */
export function CodeCompare({ before, after }: { before: string; after: string | null }) {
  const diff = useMemo(() => (after === null ? null : diffLines(before, after)), [before, after]);
  return (
    <div className="lz-compare" data-testid="code-compare">
      <CodeView code={before} label="Before: legacy ES5" testId="code-before" {...(diff !== null && !diff.skipped ? { marks: diff.before } : {})} />
      {after !== null ? (
        <CodeView code={after} label="After: resurrected ES2022" testId="code-after" {...(diff !== null && !diff.skipped ? { marks: diff.after } : {})} />
      ) : (
        <div className="lz-codebox" data-testid="code-after-empty">
          <div className="lz-codebar">
            <span>After: resurrected ES2022</span>
          </div>
          <p className="lz-fineprint" style={{ padding: "0 12px 12px" }}>
            Verify the specimen live to see the resurrected code here.
          </p>
        </div>
      )}
    </div>
  );
}
const STATUS_TEXT: Record<StageStatus, string> = { pending: "pending", running: "running", done: "done", warn: "needs attention", failed: "failed" };
/** Archaeologist, Necromancer, Exorcist: a node with a status halo per stage and an SVG connector between them. */
export function HandoffTimeline({ stages }: { stages: readonly HandoffStage[] }) {
  return (
    <div className="lz-timeline" data-testid="handoff" aria-label="Agent handoff">
      {stages.map((st, i) => (
        <Fragment key={st.id}>
          <div className="lz-stage" style={{ borderColor: STATUS_COLOR[st.status] }} data-stage={st.id} data-status={st.status}>
            <div className="lz-stage-head">
              <SvgView tree={stageNodeNode(i, st.status)} />
              <b>{st.label}</b>
              <span className="lz-stage-status" style={{ color: STATUS_COLOR[st.status] }}>
                {STATUS_TEXT[st.status]}
              </span>
            </div>
            <ul className="space-y-0.5 text-muted">
              {st.facts.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
          {i < stages.length - 1 && <SvgView tree={stageLinkNode(st.status)} />}
        </Fragment>
      ))}
    </div>
  );
}
/** `EXIT 2 · BLOCKED` (crimson) or `EXIT 0 · ALLOWED` (emerald). */
export function ExitBadge({ exit }: { exit: 0 | 2 }) {
  return (
    <span className="lz-exit" data-exit={String(exit)}>
      EXIT {exit} {DOT} {exit === 2 ? "BLOCKED" : "ALLOWED"}
    </span>
  );
}
/** One chip per LAZ001 to LAZ013 rule id named in the hook's reasons. */
export function RuleChips({ reasons }: { reasons: readonly string[] }) {
  const ids = ruleIdsIn(reasons.join(" "));
  return (
    <>
      {ids.map((r) => (
        <RuleChip key={r} rule={r} tone={RULE_META[r].severity === "high" ? "risk" : "warn"} />
      ))}
    </>
  );
}
/** One Hook Tester line: label, exit badge, rule chips and the exact line the hook prints. */
export function HookResultRow({ testId, label, side }: { testId: string; label: string; side: HookSide }) {
  return (
    <div className="lz-hook-row" data-testid={testId} data-exit={String(side.exit)}>
      <b>{label}</b>
      <ExitBadge exit={side.exit} />
      <RuleChips reasons={side.reasons} />
      <span className="font-mono text-muted" title="What the hook prints">
        {side.line}
      </span>
    </div>
  );
}