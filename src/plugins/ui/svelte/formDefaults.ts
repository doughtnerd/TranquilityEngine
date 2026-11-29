/**
 * HTML's defaults, what a form reset puts back (ADR 0428): a field's `defaultValue`, a checkbox's `defaultChecked`, an
 * option's `selected` attribute, a select's default (Svelte's), with HTML's dirty flags; and HTML's selectedness
 * algorithm as a select's options come and go.
 */
import { setUIDefaults } from "../../../engine/ui/formControls";
import type { UITag } from "../../../engine/ui/document/types";
import { collapse } from "./htmlRules";
import { writeFieldState, writeFieldValue } from "./formFields";
import { UIRenderElement, UIRenderText, type UINode } from "./nodes";

/** The default properties Svelte hands a renderer as attributes, by lower-case name. */
export const DEFAULT_KEYS: ReadonlyMap<string, "defaultValue" | "defaultChecked" | "defaultSelected"> = new Map([["defaultvalue", "defaultValue"], ["defaultchecked", "defaultChecked"], ["defaultselected", "defaultSelected"]]);

/** Controls with HTML defaults. */
export const DEFAULTED_TAGS: ReadonlySet<UITag> = new Set(["InputField", "TextArea", "Slider", "Toggle", "Radio", "Option"]);

/**
 * A control's defaults, handed to its UI element (`setUIDefaults`) for its form's reset: a field without a default
 * value resets to "", a checkbox without one unchecked, an option without `selected` unchosen (HTML's). A slider without
 * one keeps the UI core's (its value as built: HTML's default is the middle of its range).
 */
export function pushDefaults(el: UIRenderElement): void {
  const c = el._hosted?.component;
  if (!c) return;
  if (el._uiTag === "Option") setUIDefaults(c, { selected: el.hasAttribute("selected") });
  else setUIDefaults(c, { value: el._defaults.value ?? (el._uiTag === "Slider" ? undefined : ""), checked: el._defaults.checked ?? false });
}

/**
 * `defaultValue`, `defaultChecked` or `defaultSelected` (as Svelte hands them to a renderer, attributes): the default
 * changes, and so does the current value or state while nothing has changed it (HTML's dirty flags). A select's
 * `defaultValue` is Svelte's (`selectDefault`).
 */
export function setDefault(el: UIRenderElement, key: "defaultValue" | "defaultChecked" | "defaultSelected", value: unknown): void {
  if (key === "defaultSelected") return void (el.defaultSelected = value === "" || !!value);
  if (key === "defaultValue" && el._uiTag === "Select") return selectDefault(el, value);
  if (key === "defaultValue") {
    const text = value === null || value === undefined ? "" : String(value);
    // A field the player typed in is dirty too (its value isn't its last default any more).
    const textAreaContent = el._uiTag === "TextArea" && el._children.some((c) => c instanceof UIRenderText && c.data !== "");
    const changed = el._templateDefault.value || textAreaContent || el._dirty.value || (el._defaults.value !== undefined && el.value !== el._defaults.value);
    el._defaults.value = text;
    if (!changed) writeFieldValue(el, text);
  } else {
    const on = value === "" || (!!value && value !== "false");
    const changed = el._templateDefault.checked || el._dirty.checked || (el._defaults.checked !== undefined && el.checked !== el._defaults.checked);
    el._defaults.checked = on;
    if (!changed) writeFieldState(el, "checked", on);
  }
  pushDefaults(el);
}

/** A text area's text content is its default value (HTML's), and its value while nothing has changed it. */
export function textAreaContentChanged(el: UIRenderElement): void {
  const text = el._children.map((c) => (c instanceof UIRenderText ? c.data : "")).join("");
  const changed = el._dirty.value || (el._defaults.value !== undefined && el.value !== el._defaults.value);
  el._defaults.value = text;
  if (!changed) writeFieldValue(el, text);
  pushDefaults(el);
}

/** An option's `selected` attribute came or went: its default, and its state while nothing has chosen it (HTML's). */
export function optionDefaultChanged(option: UIRenderElement): void {
  const on = option.hasAttribute("selected");
  if (!option._dirty.selected && option.selected !== on) {
    if (on) writeFieldState(option, "selected", true);
    else if (option.selected) writeFieldState(option, "selected", false);
  }
  askForReset(selectAround(option));
  pushDefaults(option);
}

/** The select an option (or optgroup) is in, or null. */
export function selectAround(node: UINode): UIRenderElement | null {
  for (let n = node._parent; n instanceof UIRenderElement && !n._tree; n = n._parent) if (n._uiTag === "Select") return n;
  return null;
}

/**
 * Svelte's `defaultValue` on a select: its options with that value (with `multiple`, in that array) get the `selected`
 * attribute, so a reset restores them; the first time it also chooses them unless a value is bound, later it leaves the
 * choice alone (Svelte's `set_default_select_value`).
 */
function selectDefault(select: UIRenderElement, value: unknown): void {
  const mounting = select._selectDefault === null;
  if (!mounting && Object.is(select._selectDefault!.value, value)) return;
  select._selectDefault = { value };
  applySelectDefault(select, !mounting || select._bound !== null);
}

function applySelectDefault(select: UIRenderElement, preserve: boolean): void {
  const value = select._selectDefault?.value;
  const multiple = select.hasAttribute("multiple");
  const values = multiple ? (value ?? []) : null;
  if (multiple && !Array.isArray(values)) return;
  const options = select.options;
  const index = select.selectedIndex;
  const was = preserve && multiple ? new Set(select.selectedOptions) : null;
  for (const o of options) {
    const v = rawOptionValue(o);
    const on = multiple ? (values as unknown[]).includes(v) : Object.is(v, value);
    if (on && !o.hasAttribute("selected")) o.setAttribute("selected", "");
    else if (!on) o.removeAttribute("selected");
  }
  if (!preserve) return;
  if (was) {
    for (const o of options) if (o.selected !== was.has(o)) writeFieldState(o, "selected", was.has(o));
  } else if (select.selectedIndex !== index) {
    const keep = options[index];
    if (keep) writeFieldState(keep, "selected", true);
    else for (const o of options) if (o.selected) writeFieldState(o, "selected", false);
  }
}

/**
 * HTML's selectedness setting algorithm, run when a single select's options come or go or an option's `selected`
 * attribute changes: none chosen chooses the first that isn't disabled, several keep the last.
 */
function askForReset(select: UIRenderElement | null): void {
  if (!select || select.hasAttribute("multiple")) return;
  const options = select.options;
  const chosen = options.filter((o) => o.selected);
  if (chosen.length > 1) for (const o of chosen.slice(0, -1)) writeFieldState(o, "selected", false);
  else if (chosen.length === 0) {
    const first = options.find((o) => !o.hasAttribute("disabled"));
    if (first) writeFieldState(first, "selected", true);
  }
}

/**
 * An option came into or left `select`: its default applies again and a bound value chooses again (Svelte's DOM path
 * does it from a `MutationObserver`; here at once, so a default given before the options arrived chooses them).
 */
export function selectOptionsChanged(select: UIRenderElement | null): void {
  if (!select) return;
  askForReset(select);
  if (select._selectDefault) applySelectDefault(select, false);
  if (select._bound) chooseBound(select, select._bound.value);
}

/** Choose a select's options by a bound value, as Svelte's `select_option` (none matching: none chosen, past mounting). */
export function chooseBound(select: UIRenderElement, value: unknown, mounting = false): void {
  const options = select.options;
  if (select.hasAttribute("multiple")) {
    if (value === undefined || value === null || !Array.isArray(value)) return;
    for (const o of options) {
      const on = value.includes(rawOptionValue(o));
      if (o.selected !== on) o.selected = on;
    }
    return;
  }
  const match = options.find((o) => Object.is(rawOptionValue(o), value));
  if (match) {
    match.selected = true;
  } else if (!mounting || value !== undefined) {
    for (const o of options) if (o.selected) o.selected = false;
  }
}

/** An option node's value as given: its `value` attribute's own value (any type), else its text. */
export function rawOptionValue(o: UIRenderElement): unknown {
  return o._attrs.has("value") ? o._attrs.get("value") : collapse(o.textContent);
}

