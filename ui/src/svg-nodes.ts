/**
 * A tiny declarative SVG tree. The dashboard renders it with React (`SvgView` in visuals.tsx) and the tests serialize the same
 * tree, so geometry, colors and text can be checked without a DOM. Attribute names are written the SVG way (`stroke-width`).
 */
export type SvgAttrs = Readonly<Record<string, string | number>>;
export interface SvgNode {
  readonly tag: string;
  readonly attrs: SvgAttrs;
  readonly children: readonly (SvgNode | string)[];
}
/** Builds one element. Children are nodes or text. */
export function el(tag: string, attrs: SvgAttrs = {}, ...children: Array<SvgNode | string>): SvgNode {
  return { tag, attrs, children };
}
const escapeText = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string): string => escapeText(s).replace(/"/g, "&quot;");
/** Markup for a node: attributes in insertion order, text and attribute values escaped. */
export function serializeSvg(node: SvgNode | string): string {
  if (typeof node === "string") return escapeText(node);
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${escapeAttr(String(v))}"`)
    .join("");
  if (node.children.length === 0) return `<${node.tag}${attrs}/>`;
  return `<${node.tag}${attrs}>${node.children.map(serializeSvg).join("")}</${node.tag}>`;
}
/** Every text string under a node, in document order. */
export function svgText(node: SvgNode | string): string[] {
  if (typeof node === "string") return [node];
  return node.children.flatMap(svgText);
}
/** The React prop name for an SVG attribute: `stroke-width` becomes `strokeWidth`, `class` becomes `className`; `data-*` and `aria-*` stay. */
export function reactAttrName(name: string): string {
  if (name === "class") return "className";
  if (/^(data|aria)-/.test(name)) return name;
  return name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
}
