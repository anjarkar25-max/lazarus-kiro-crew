/** Class list of every dashboard card: the spacing utility the page already used plus the V29 surface. */
export const CARD_CLASS = "mb-6 lz-card";
/** The surface class alone, for cards that sit in a grid and take no bottom margin. */
export const CARD_PLAIN = "lz-card";
/**
 * The dashboard styles, rendered once as a `<style>` element by the page. Everything sits under `.lz-root` with two-class selectors,
 * so the host's single-class utilities do not override it. System font stacks only: no font file, no image reference and no stylesheet import.
 */
export const THEME_CSS = `
.lz-root{--lz-bg:#070b14;--lz-s1:#0d1424;--lz-s2:#121a2e;--lz-line:rgba(148,163,184,.16);--lz-spec:rgba(255,255,255,.07);--lz-text:#e5e7eb;--lz-muted:#94a3b8;--lz-violet:#8b5cf6;--lz-emerald:#10b981;--lz-amber:#f59e0b;--lz-crimson:#ef4444;--lz-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--lz-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-family:var(--lz-sans)}
.lz-root .font-mono,.lz-root pre,.lz-root code{font-family:var(--lz-mono)}
.lz-root .lz-card{background:linear-gradient(180deg,var(--lz-s2) 0%,var(--lz-s1) 100%);border:1px solid var(--lz-line);border-radius:12px;box-shadow:inset 0 1px 0 var(--lz-spec),0 1px 2px rgba(0,0,0,.5),0 12px 28px -16px rgba(0,0,0,.7)}
.lz-root .lz-header{display:flex;flex-wrap:wrap;align-items:center;gap:16px;margin:4px 0 18px;padding:14px 18px;background:linear-gradient(135deg,rgba(139,92,246,.14) 0%,rgba(16,185,129,.08) 100%),var(--lz-s1);border:1px solid var(--lz-line);border-radius:14px;box-shadow:inset 0 1px 0 var(--lz-spec),0 14px 32px -18px rgba(0,0,0,.8)}
.lz-root .lz-crest{flex:0 0 auto;display:block;filter:drop-shadow(0 4px 10px rgba(139,92,246,.35))}
.lz-root .lz-brand{flex:1 1 260px;min-width:0}
.lz-root .lz-brand-name{font-size:18px;font-weight:700;letter-spacing:.2px;color:var(--lz-text)}
.lz-root .lz-brand-sub{margin-top:2px;font-size:12px;color:var(--lz-muted)}
.lz-root .lz-pills{display:flex;flex-wrap:wrap;gap:8px}
.lz-root .lz-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;border:1px solid var(--lz-line);background:rgba(7,11,20,.7);box-shadow:inset 0 1px 0 var(--lz-spec);font-family:var(--lz-mono);font-size:11px;font-weight:600;color:#cbd5e1;white-space:nowrap}
.lz-root .lz-pill[data-tone="violet"]{border-color:rgba(139,92,246,.55);color:#ddd6fe}
.lz-root .lz-pill[data-tone="emerald"]{border-color:rgba(16,185,129,.55);color:#a7f3d0}
.lz-root .lz-pill[data-tone="crimson"]{border-color:rgba(239,68,68,.55);color:#fecaca}
.lz-root .lz-dot{width:6px;height:6px;border-radius:50%;background:currentColor}
.lz-root .lz-security{display:grid;grid-template-columns:minmax(190px,230px) minmax(0,1fr);gap:18px;align-items:center}
.lz-root .lz-gauge-box{display:grid;justify-items:center;gap:6px}
.lz-root .lz-gauge-flow{display:flex;flex-direction:column;align-items:center;gap:2px;font-family:var(--lz-mono);font-size:11px;color:var(--lz-muted)}
.lz-root .lz-gauge-flow b{color:var(--lz-text)}
.lz-root .lz-shield{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}
.lz-root .lz-pillar{position:relative;padding:10px 12px;border-radius:10px;border:1px solid var(--lz-line);background:linear-gradient(180deg,rgba(255,255,255,.03),rgba(255,255,255,0)),var(--lz-bg);box-shadow:inset 0 1px 0 var(--lz-spec)}
.lz-root .lz-pillar svg{display:block}
.lz-root .lz-pillar-head{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:var(--lz-text)}
.lz-root .lz-pillar-word{margin-top:6px;font-family:var(--lz-mono);font-size:12px;font-weight:700;letter-spacing:.8px}
.lz-root .lz-pillar-rules{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.lz-root .lz-pillar-note{margin-top:4px;font-size:11px;color:var(--lz-muted)}
.lz-root .lz-pillar[data-state="clear"]{border-color:rgba(16,185,129,.45)}
.lz-root .lz-pillar[data-state="clear"] .lz-pillar-word{color:var(--lz-emerald)}
.lz-root .lz-pillar[data-state="warn"]{border-color:rgba(245,158,11,.6);box-shadow:inset 0 1px 0 var(--lz-spec),0 0 18px -6px rgba(245,158,11,.55)}
.lz-root .lz-pillar[data-state="warn"] .lz-pillar-word{color:var(--lz-amber)}
.lz-root .lz-pillar[data-state="risk"]{border-color:rgba(239,68,68,.65);box-shadow:inset 0 1px 0 var(--lz-spec),0 0 18px -6px rgba(239,68,68,.6)}
.lz-root .lz-pillar[data-state="risk"] .lz-pillar-word{color:var(--lz-crimson)}
.lz-root .lz-chip{display:inline-block;padding:1px 7px;border-radius:6px;border:1px solid var(--lz-line);background:rgba(7,11,20,.8);font-family:var(--lz-mono);font-size:10.5px;font-weight:700;color:#cbd5e1}
.lz-root .lz-chip[data-tone="risk"]{border-color:rgba(239,68,68,.6);color:#fecaca;background:rgba(239,68,68,.12)}
.lz-root .lz-chip[data-tone="warn"]{border-color:rgba(245,158,11,.6);color:#fde68a;background:rgba(245,158,11,.12)}
.lz-root .lz-chip[data-tone="clear"]{border-color:rgba(16,185,129,.55);color:#a7f3d0;background:rgba(16,185,129,.12)}
.lz-root .lz-fineprint{margin-top:10px;font-size:11px;color:var(--lz-muted)}
.lz-root .lz-compare{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;margin-top:14px}
.lz-root .lz-codebox{min-width:0;border:1px solid var(--lz-line);border-radius:10px;overflow:hidden;background:#0a0f1c;box-shadow:inset 0 1px 0 var(--lz-spec)}
.lz-root .lz-codebar{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--lz-line);background:rgba(255,255,255,.03);font-size:11px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--lz-muted)}
.lz-root .lz-codebar button{margin-left:auto;padding:2px 10px;border-radius:6px;border:1px solid var(--lz-line);background:transparent;color:var(--lz-text);font:inherit;font-size:11px;letter-spacing:0;text-transform:none;cursor:pointer}
.lz-root .lz-codebar button:hover{border-color:var(--lz-violet)}
.lz-root .lz-code{margin:0;padding:10px 0;max-height:18rem;overflow:auto;font-size:12px;line-height:1.55;color:#c0caf5;background:transparent;tab-size:2}
.lz-root .lz-line{display:block;min-height:1.55em;padding:0 12px;white-space:pre;border-left:2px solid transparent}
.lz-root .lz-line[data-mark="del"]{background:rgba(239,68,68,.12);border-left-color:var(--lz-crimson)}
.lz-root .lz-line[data-mark="add"]{background:rgba(16,185,129,.12);border-left-color:var(--lz-emerald)}
.lz-root .tok-comment{color:#565f89;font-style:italic}
.lz-root .tok-string{color:#9ece6a}
.lz-root .tok-regex{color:#b4f9f8}
.lz-root .tok-number,.lz-root .tok-constant{color:#ff9e64}
.lz-root .tok-keyword{color:#bb9af7}
.lz-root .tok-function{color:#7aa2f7}
.lz-root .tok-property{color:#73daca}
.lz-root .tok-type{color:#2ac3de}
.lz-root .tok-punct{color:#89ddff}
.lz-root .tok-other{color:#f7768e}
.lz-root .lz-timeline{display:flex;flex-wrap:wrap;align-items:stretch;gap:0;margin-top:16px}
.lz-root .lz-stage{flex:1 1 220px;min-width:0;padding:10px 12px;border:1px solid var(--lz-line);border-radius:10px;background:var(--lz-bg);box-shadow:inset 0 1px 0 var(--lz-spec);font-size:12px}
.lz-root .lz-stage-head{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.lz-root .lz-node{flex:0 0 auto;display:block;overflow:visible}
.lz-root .lz-node-halo{transform-origin:center;transform-box:fill-box}
.lz-root .lz-stage[data-status="running"] .lz-node-halo{animation:lz-pulse 1.4s ease-in-out infinite}
.lz-root .lz-link{flex:0 0 40px;align-self:center;display:block}
.lz-root .lz-stage-status{margin-left:auto;font-family:var(--lz-mono);font-size:11px;font-weight:700}
.lz-root .lz-exit{display:inline-flex;align-items:center;padding:2px 10px;border-radius:6px;font-family:var(--lz-mono);font-size:11px;font-weight:800;letter-spacing:.8px;border:1px solid}
.lz-root .lz-exit[data-exit="2"]{color:#fff;background:rgba(239,68,68,.9);border-color:#fca5a5;box-shadow:0 0 14px -4px rgba(239,68,68,.8)}
.lz-root .lz-exit[data-exit="0"]{color:#022c22;background:rgba(16,185,129,.95);border-color:#6ee7b7;box-shadow:0 0 14px -4px rgba(16,185,129,.8)}
.lz-root .lz-hook-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lz-root .lz-hook-row b{min-width:132px}
.lz-root .lz-handoff{display:grid;gap:10px;margin:4px 0 14px;padding:12px 16px;background:linear-gradient(135deg,rgba(139,92,246,.18) 0%,rgba(16,185,129,.1) 100%),rgba(13,20,36,.72);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid rgba(139,92,246,.45);border-radius:14px;box-shadow:inset 0 1px 0 var(--lz-spec),0 14px 32px -18px rgba(139,92,246,.6)}
.lz-root .lz-handoff-top,.lz-root .lz-handoff-actions,.lz-root .lz-handoff-chips{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lz-root .lz-handoff-title{font-size:13px;letter-spacing:.3px;color:var(--lz-text)}
.lz-root .lz-handoff-link{margin-left:auto;font-size:12px;color:#ddd6fe;text-decoration:underline}
.lz-root .lz-handoff-chip{cursor:pointer}
.lz-root .lz-handoff-chip[aria-pressed="true"]{outline:2px solid var(--lz-violet);outline-offset:1px}
.lz-root .lz-handoff-chip[data-confirmed="true"]{box-shadow:0 0 12px -3px rgba(239,68,68,.8)}
.lz-root .lz-handoff-btn{padding:4px 12px;border-radius:8px;border:1px solid var(--lz-line);background:rgba(7,11,20,.7);color:var(--lz-text);font-size:12px;font-weight:600;cursor:pointer}
.lz-root .lz-handoff-btn:hover{border-color:rgba(139,92,246,.7)}
.lz-root .lz-handoff-note{font-family:var(--lz-mono);font-size:11px;color:var(--lz-muted)}
.lz-root .lz-wake{display:flex;align-items:center;gap:10px;margin:4px 0 14px;padding:10px 16px;background:rgba(13,20,36,.72);border:1px solid rgba(139,92,246,.35);border-radius:12px;font-size:13px;color:var(--lz-text)}
.lz-root .lz-wake-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--lz-emerald);animation:lz-pulse 2.4s ease-in-out infinite}
@keyframes lz-pulse{0%,100%{opacity:.35;transform:scale(1)}50%{opacity:.9;transform:scale(1.25)}}
@media (max-width:900px){.lz-root .lz-security{grid-template-columns:1fr}.lz-root .lz-link{display:none}.lz-root .lz-stage{margin-bottom:8px}}
@media (prefers-reduced-motion:reduce){.lz-root .lz-stage[data-status="running"] .lz-node-halo,.lz-root .lz-wake-dot{animation:none}}
`;
