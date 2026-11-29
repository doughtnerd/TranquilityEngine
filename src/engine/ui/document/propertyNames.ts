/**
 * How CSS property and markup attribute names map onto UI component fields (ADR 0077, 0422; split out of the cascade by
 * ADR 0520): kebab-case and camelCase, the aliases (`position` is `positionType`), and the attributes that aren't fields.
 */
import type { MarkupAttribute } from "./types";

/** `background-color` → `backgroundColor`; camelCase stays. */
export function camelCase(name: string): string {
  return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

/** `backgroundColor` → `background-color`, a field's name as a CSS property; kebab-case stays. */
export function kebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** Property and attribute names (camelCase) that name another field: CSS's `position` is `positionType`. */
const ALIASES: Readonly<Record<string, string>> = { position: "positionType", fontFamily: "font", textDecorationLine: "textDecoration" };

/** The field a property or attribute sets: its camelCase name (`flex-direction` → `flexDirection`), or the field an alias names (`position` → `positionType`). */
export function propertyField(name: string): string {
  const field = camelCase(name);
  return ALIASES[field] ?? field;
}

/** Attributes that aren't fields (HTML's `translate`). */
const NOT_FIELDS: ReadonlySet<string> = new Set(["id", "class", "translate"]);
/** Node reference fields an attribute sets by naming another element's id (ADR 0340): the UI host resolves them in its tree. */
const REFERENCE_FIELDS: ReadonlySet<string> = new Set(["navUp", "navDown", "navLeft", "navRight", "firstSelected"]);

/**
 * The field an attribute sets (`flex-direction` and `flexDirection` both name `flexDirection`; `position` names
 * `positionType`), or null for `id`, `class`, `translate` and key attributes (`t:text`, see `keyAttributeField`).
 */
export function attributeField(attribute: MarkupAttribute): string | null {
  if (NOT_FIELDS.has(attribute.name)) return null;
  const field = propertyField(attribute.name);
  return REFERENCE_FIELDS.has(field) ? null : field;
}

/** The node reference field an attribute names by an element id (`nav-up="play"` → `navUp`, `first-selected` → `firstSelected`), or null. */
export function referenceField(attribute: MarkupAttribute): string | null {
  const field = propertyField(attribute.name);
  return REFERENCE_FIELDS.has(field) ? field : null;
}
