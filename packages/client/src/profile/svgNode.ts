/**
 * A drawing as plain data: SVG elements with their attributes, built by pure
 * functions (`avatarArt.ts`, `emoteArt.ts`) and turned into React elements here.
 *
 * The avatars are ported from a design sheet that built its SVG as strings, with
 * attribute names as SVG spells them (`stroke-width`) and numbers rounded to two
 * places. Keeping that shape lets the port read line for line against the sheet,
 * and lets `toMarkup` print the same markup the sheet did, which is how the port
 * was checked.
 */
import { createElement, type CSSProperties, type ReactElement } from "react";

export type SvgAttrs = Readonly<Record<string, string | number | undefined>>;

/** An element: a leaf (no `kids`) or a group of others. */
export interface SvgNode {
  readonly tag: string;
  readonly at: SvgAttrs;
  readonly kids?: readonly SvgNode[];
}

/** A number as the sheet wrote it: at most two decimal places. */
export function n(v: number): number {
  return +v.toFixed(2);
}

/** A leaf element. */
export function el(tag: string, at: SvgAttrs): SvgNode {
  return { tag, at };
}

/** An element holding others. */
export function grp(tag: string, at: SvgAttrs, kids: readonly SvgNode[]): SvgNode {
  return { tag, at, kids };
}

/** Collects elements in drawing order, as the sheet's builder did. */
export class Bld {
  readonly out: SvgNode[] = [];
  add(tag: string, at: SvgAttrs): void {
    this.out.push(el(tag, at));
  }
  push(...nodes: SvgNode[]): void {
    this.out.push(...nodes);
  }
}

function attrText(at: SvgAttrs): string {
  let s = "";
  for (const [k, v] of Object.entries(at)) {
    if (v !== undefined) s += ` ${k}="${typeof v === "number" ? n(v) : v}"`;
  }
  return s;
}

/** The markup of a drawing, as the sheet would have printed it. */
export function toMarkup(node: SvgNode): string {
  const open = `<${node.tag}${attrText(node.at)}`;
  return node.kids ? `${open}>${node.kids.map(toMarkup).join("")}</${node.tag}>` : `${open}/>`;
}

/** A `style` attribute's text as React's style object (custom properties kept as they are). */
function styleObject(text: string): CSSProperties {
  const out: Record<string, string> = {};
  for (const decl of text.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    const name = decl.slice(0, at).trim();
    out[name.startsWith("--") ? name : camel(name)] = decl.slice(at + 1).trim();
  }
  return out as CSSProperties;
}

function camel(name: string): string {
  return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

/** React's name for an SVG attribute: `class` and the hyphenated presentation attributes. */
function propName(name: string): string {
  if (name === "class") return "className";
  if (name.startsWith("aria-") || name.startsWith("data-")) return name;
  return camel(name);
}

/** A drawing as React elements. */
export function renderSvg(node: SvgNode, key?: number): ReactElement {
  const props: Record<string, unknown> = key === undefined ? {} : { key };
  for (const [k, v] of Object.entries(node.at)) {
    if (v === undefined) continue;
    if (k === "style") props.style = styleObject(String(v));
    else props[propName(k)] = typeof v === "number" ? n(v) : v;
  }
  return createElement(node.tag, props, ...(node.kids ?? []).map((kid, i) => renderSvg(kid, i)));
}
