/**
 * What a hosted element's attributes are (ADR 0077, 0428, 0519): content attributes written straight to their field
 * (typed text stays as typed), and the rest, with the inline `style`'s declarations after them, as the markup the
 * cascade reads (ADR 0077 §2: attributes beat rules; an inline style beats attributes).
 */
import type { UIComponentType } from "../components";
import type { MarkupAttribute, MarkupElement, UITag } from "../document/types";
import { inlineDeclarations } from "../document/inlineStyle";
import { defaultOf, type ComponentClass } from "./hostValues";

/** Attributes that are content, written straight to their field (never converted as style, so typed text stays as typed). */
const CONTENT_ATTRIBUTES: Readonly<Partial<Record<UITag, readonly string[]>>> = {
  InputField: ["value", "placeholder"],
  Text: ["text"],
  // ADR 0428: what the player changes, written only when the attribute does (so a toggle or a drag stays until then).
  TextArea: ["value", "placeholder"],
  Toggle: ["checked", "indeterminate"],
  Radio: ["checked"],
  Slider: ["value"],
  Select: ["value"],
  Option: ["selected"],
};

const NONE: readonly string[] = [];
const ZERO = { start: 0, end: 0 };

/** The content attributes of an element kind (fields the cascade never styles). */
export function contentAttributesOf(uiTag: UITag): readonly string[] {
  return CONTENT_ATTRIBUTES[uiTag] ?? NONE;
}

/**
 * Write `attributes`' content attributes to `comp` when they changed since `last` (the ones last written, updated
 * here), so a player's typing stays until the component sets the attribute again; one that went resets its field.
 */
export function writeContentAttributes(comp: UIComponentType, uiTag: UITag, attributes: ReadonlyMap<string, string>, last: Map<string, string>): void {
  const fields = comp as unknown as Record<string, unknown>;
  for (const name of contentAttributesOf(uiTag)) {
    const value = attributes.get(name);
    const before = last.get(name);
    if (value !== undefined && value !== before) fields[name] = contentValue(fields[name], value);
    else if (value === undefined && before !== undefined) fields[name] = defaultOf(comp.constructor as ComponentClass, name);
    if (value === undefined) last.delete(name);
    else last.set(name, value);
  }
}

/** What the cascade reads an element's attributes from: all but content and `style`, then the inline style's declarations. */
export function markupOf(uiTag: UITag, attributes: ReadonlyMap<string, string>, file: string): MarkupElement {
  const attrs: MarkupAttribute[] = [];
  const content = contentAttributesOf(uiTag);
  for (const [name, value] of attributes) {
    if (name === "style" || content.includes(name)) continue;
    attrs.push({ name, value, span: ZERO, valueSpan: ZERO });
  }
  const style = attributes.get("style");
  if (style) {
    for (const decl of inlineDeclarations(style)) attrs.push({ name: decl.name, value: decl.value, span: ZERO, valueSpan: ZERO });
  }
  return { tag: uiTag, attributes: attrs, file };
}

/**
 * A content attribute's text as its field's value, by the field's current type (ADR 0428): a boolean is true unless
 * written `false` (a bare `checked` is ""), a number is read as one (unreadable keeps the field's), text is itself.
 */
function contentValue(current: unknown, text: string): unknown {
  if (typeof current === "boolean") return text !== "false";
  if (typeof current === "number") {
    const n = Number(text);
    return text.trim() !== "" && Number.isFinite(n) ? n : current;
  }
  return text;
}
