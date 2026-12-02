/**
 * What HTML says that the Svelte renderer (ADR 0423) follows, as data: tags, attributes and namespaces HTML defines,
 * its escaping and its white-space collapsing, and which UI elements are focusable controls or leaves. No state.
 */
import type { UITag } from "../../../engine/ui/document/types";

/** Tags that belong in a page's head (`<svelte:head>`), not in a UI. */
export const HEAD_TAGS = new Set(["head", "meta", "link", "base", "script", "style", "noscript", "title"]);

/** Attributes HTML has that aren't UI fields: kept on the node (getAttribute sees them), never given to the cascade. */
export const HTML_ONLY = new Set(["type", "name", "for", "alt", "title", "role", "tabindex", "autocomplete", "lang", "dir", "hidden", "spellcheck", "inputmode", "autofocus", "form", "method", "action",
  // ADR 0429: a link's and an inline element's attributes stay on the node (a game handles a link's click itself).
  "href", "target", "rel", "download", "hreflang", "cite", "datetime"]);

/** Elements HTML writes with no closing tag. */
export const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
export const NAMESPACE_HTML = "http://www.w3.org/1999/xhtml";
export const NAMESPACE_SVG = "http://www.w3.org/2000/svg";
export const NAMESPACE_MATHML = "http://www.w3.org/1998/Math/MathML";
/** The `<input>` types HTML knows (what `input.type` reads back; anything else reads as `text`). */
export const INPUT_TYPES = new Set(["text", "search", "tel", "url", "email", "password", "date", "month", "week", "time", "datetime-local", "number", "range", "color", "checkbox", "radio", "file", "submit", "image", "reset", "button", "hidden"]);
/** HTML's boolean attributes (present or absent; Svelte's list). */
const BOOLEAN_ATTRIBUTES = new Set(["allowfullscreen", "async", "autofocus", "autoplay", "checked", "controls", "default", "disabled", "formnovalidate", "indeterminate", "inert", "ismap", "loop", "multiple", "muted", "nomodule", "novalidate", "open", "playsinline", "readonly", "required", "reversed", "seamless", "selected", "webkitdirectory", "defer", "disablepictureinpicture", "disableremoteplayback", "hidden"]);

/** Whether `name` is a boolean attribute on `el`: one of HTML's, on an HTML element that isn't a custom element. */
export function isBooleanAttribute(el: { readonly localName: string; readonly namespaceURI: string }, name: string): boolean {
  return BOOLEAN_ATTRIBUTES.has(name.toLowerCase()) && !el.localName.includes("-") && el.namespaceURI === NAMESPACE_HTML;
}

/** Enumerated attributes whose DOM property is a boolean: the keywords for false and true. */
export const BOOLEAN_KEYWORDS: Readonly<Record<string, readonly [string, string]>> = { translate: ["no", "yes"], draggable: ["false", "true"], spellcheck: ["false", "true"] };
export const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** ADR 0428: the UI elements HTML's `disabled` applies to (it makes them not interactable). */
export const FOCUSABLE_TAGS: ReadonlySet<UITag> = new Set(["Button", "InputField", "TextArea", "Toggle", "Radio", "Slider", "Select", "Option"]);

/** Elements with no children (ADR 0428: the form controls but a select, a label and a form; ADR 0430: an <svg>'s shapes are its document, and media). */
export const LEAF_TAGS: ReadonlySet<UITag> = new Set(["Image", "InputField", "TextArea", "Toggle", "Radio", "Slider", "Progress", "Meter", "Svg", "Video", "Audio", "CanvasElement"]);

/** Text with whitespace collapsed as UI markup does (runs of spaces, tabs and line breaks become one space, trimmed; U+00A0 kept). */
export function collapse(text: string): string {
  return text.replace(/[ \t\n\r\f]+/g, " ").trim();
}
