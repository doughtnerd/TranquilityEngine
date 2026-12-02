/**
 * The attributes a node's hosted UI element gets (ADR 0077, 0428, 0430): HTML-only ones dropped, HTML's names mapped
 * onto UI fields, typed values as CSS text; and every attribute as written, which attribute selectors match.
 */
import { Color, Vector2 } from "../../../engine/core/math";
import { uiTagOfInput } from "../../../engine/ui/host/htmlTags";
import type { UIHostSource } from "../../../engine/ui/host/UIHost";
import { FOCUSABLE_TAGS, HTML_ONLY } from "./htmlRules";
import type { UIRenderElement } from "./nodes";
import { isRun } from "./tree";
import { warnOnce } from "./warn";

/** An attribute's value as CSS text (a `Color` as `rgba(…)`, a `Vector2` as `x y`); null: absent. */
export function cssText(value: unknown): string | null {
  if (value === null || value === undefined || value === false) return null;
  if (value === true) return "";
  if (value instanceof Color) return `rgba(${Math.round(value.r * 255)}, ${Math.round(value.g * 255)}, ${Math.round(value.b * 255)}, ${value.a})`;
  if (value instanceof Vector2) return `${value.x} ${value.y}`;
  return String(value);
}

/** The attributes the hosted element gets: HTML-only ones dropped, HTML's names mapped onto fields. */
export function hostAttributes(el: UIRenderElement): Map<string, string> {
  const out = new Map<string, string>();
  // ADR 0430: an <svg>'s own attributes are its SVG document's (`refreshSvg`), but for its size and the cascade's.
  if (el._uiTag === "Svg") {
    for (const k of ["id", "class", "style", "width", "height"]) {
      const s = cssText(el._attrs.get(k));
      if (s === null) continue;
      out.set(k, (k === "width" || k === "height") && /^\s*-?[\d.]+px\s*$/.test(s) ? String(parseFloat(s)) : s);
    }
    return out;
  }
  // ADR 0430: media: `src` (or its first <source>'s), and HTML's boolean attributes as fields.
  if (el._uiTag === "Video" || el._uiTag === "Audio") {
    for (const k of ["id", "class", "style", "width", "height"]) {
      const s = cssText(el._attrs.get(k));
      if (s !== null) out.set(k, s);
    }
    const source = el.children.find((c) => c.localName.toLowerCase() === "source" && c.getAttribute("src"));
    const src = el.getAttribute("src") ?? source?.getAttribute("src") ?? null;
    if (src !== null) out.set("src", src);
    for (const k of ["autoplay", "loop", "muted"]) if (el.hasAttribute(k)) out.set(k, "true");
    if (el.hasAttribute("controls")) warnOnce(`<${el.localName} controls>: UI media elements have no built-in controls; draw your own with play() and pause().`);
    return out;
  }
  const tag = el._uiTag;
  // ADR 0667: a <canvas>'s `width` and `height` are its drawing's size in pixels, and its box's unless styles set it (as in HTML).
  if (tag === "CanvasElement") {
    for (const k of ["width", "height"]) {
      const s = cssText(el._attrs.get(k));
      const n = s === null ? NaN : parseFloat(s);
      if (!Number.isFinite(n) || n < 0) continue;
      out.set(k, String(Math.floor(n)));
      out.set(`pixel-${k}`, String(Math.floor(n)));
    }
  }
  for (const [k, v] of el._attrs) {
    if (tag === "CanvasElement" && (k === "width" || k === "height")) continue;
    const s = cssText(v);
    if (s === null || k.startsWith("aria-") || k.startsWith("data-")) continue;
    // ADR 0428: HTML attributes that are form elements' fields.
    if (k === "type") {
      if (tag === "Button") out.set("type", s);
      else if (tag === "InputField") out.set("type", uiTagOfInput(s).fieldType);
      continue;
    }
    // ADR 0429: an editable text element.
    if (k === "contenteditable") {
      if (tag === "Text" && !isRun(el)) out.set("content-editable", s === "false" ? "false" : "true");
      else if (!isRun(el)) warnOnce(`contenteditable on <${el.localName}>: only a text element (<p>, <span>, <h1>…) is editable in a game's UI.`);
      continue;
    }
    if (k === "name" && (tag === "Toggle" || tag === "Radio")) out.set("name", s);
    else if (k === "for" && tag === "Label") out.set("for", s);
    else if (k === "wrap" && tag === "TextArea") out.set("wrap", s === "off" ? "off" : "soft");
    else if (k === "maxlength" && (tag === "InputField" || tag === "TextArea")) out.set("max-length", s);
    else if (k === "value" && tag === "Progress" && s === "") continue;
    else if (k === "value" && tag === "Button") continue; // an <input type="submit">'s label (`inputButtonLabel`)
    else if (k === "dir") {
      // ADR 0432: `dir="ltr|rtl"` is the element's direction (`auto` and others: its parent's).
      const d = s.toLowerCase();
      if (d === "ltr" || d === "rtl") out.set("direction", d);
    } else if (HTML_ONLY.has(k)) continue;
    else if (k === "src" && tag === "Image") out.set("image", s);
    else if (k === "inert") out.set("inert", "true"); // HTML's boolean attribute (present: inert)
    else if (k === "disabled") {
      if (FOCUSABLE_TAGS.has(tag)) out.set("interactable", "false");
    } else out.set(k, s);
  }
  return out;
}

/** Every attribute as written (HTML-only, `data-*` and `aria-*` ones too), which attribute selectors match (ADR 0422 wave 5). */
export function writtenAttributes(el: UIRenderElement): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of el._attrs) {
    const s = cssText(v);
    if (s !== null) out.set(k, s);
  }
  return out;
}

/** Where in its component a node was written (Svelte's dev `__svelte_meta`), for the inspector. */
export function sourceOf(el: UIRenderElement): UIHostSource | null {
  const meta = (el as unknown as { __svelte_meta?: { loc?: UIHostSource } }).__svelte_meta;
  return meta?.loc ? { file: meta.loc.file, line: meta.loc.line, column: meta.loc.column } : null;
}

/** Give `el`'s hosted element (if it has one) its attributes again, after they (or a media element's `<source>`) changed. */
export function rewriteHostAttributes(el: UIRenderElement): void {
  if (el._hosted) el._hosted.tree.setAttributes(el._hosted, hostAttributes(el), writtenAttributes(el));
}
