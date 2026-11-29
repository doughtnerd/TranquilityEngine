/**
 * Form fields on the renderer's nodes (ADR 0428, 0538): an input's, select's or option's value and its checked,
 * indeterminate and selected state, read from and written to the hosted control once it's made, and kept on the node
 * before it's made and after it's gone (so a binding or a script can set them first, and what the player changed comes
 * back when the node is made again); a select's options; HTML's `stepUp`/`stepDown`; the form a control is in.
 *
 * `UIRenderElement`'s form members (`value`, `checked`, `stepUp`, `options`, `form`…) delegate here, so the node class
 * keeps the DOM's surface and this module owns how a field's state lives across its hosted control.
 */
import { stepDecimals } from "../../../engine/core/snap";
import { UIForm, UIOption, UIRadio } from "../../../engine/ui/components";
import { checkRadio, chooseOption, selectOf } from "../../../engine/ui/formControls";
import type { UITag } from "../../../engine/ui/document/types";
import { collapse } from "./htmlRules";
import type { UIRenderElement } from "./nodes";

export type FieldState = "checked" | "indeterminate" | "selected";

/** Controls whose value is the player's (kept on the node while it isn't hosted). */
const VALUE_TAGS: ReadonlySet<UITag> = new Set(["InputField", "TextArea", "Slider", "Select"]);
/** Controls the player checks (their checked and indeterminate state is kept on the node while it isn't hosted). */
const CHECKABLE_TAGS: ReadonlySet<UITag> = new Set(["Toggle", "Radio"]);

/**
 * A field's value: what the player typed; a select's chosen option's value ("" with none chosen); an option's `value`
 * attribute, else its text; a checkbox's or radio's `value` ("on" without one) until it's hosted.
 */
export function fieldValue(node: UIRenderElement): string {
  if (node._uiTag === "Option") return node.getAttribute("value") ?? collapse(node.textContent);
  if (node._uiTag === "Select") return selectOptions(node).find((o) => o.selected)?.value ?? "";
  if (CHECKABLE_TAGS.has(node._uiTag) && !node._hosted) return node.getAttribute("value") ?? "on";
  return node._hosted?.value ?? node._pendingValue ?? node.getAttribute("value") ?? "";
}

/** Write a field's current value (not marking it dirty): on its control, else kept until it's made; a select chooses its first option with that value. */
export function writeFieldValue(node: UIRenderElement, value: unknown): void {
  const v = value === null || value === undefined ? "" : String(value);
  if (node._uiTag === "Select") {
    // The DOM's select: the first option with that value is chosen at once and every other one isn't (none: none is).
    const options = selectOptions(node);
    const match = options.find((o) => o.value === v);
    for (const o of options) if (o !== match && o.selected) o.selected = false;
    if (match) match.selected = true;
    return;
  }
  if (node._hosted) node._hosted.value = v;
  else node._pendingValue = v;
}

/** The hosted control's `checked`, `indeterminate` or `selected`, else what was set before it was made, else the attribute. */
export function fieldState(node: UIRenderElement, name: FieldState): boolean {
  const c = node._hosted?.component as unknown as Record<string, unknown> | undefined;
  if (c && typeof c[name] === "boolean") return c[name] as boolean;
  return node._pendingState[name] ?? node.hasAttribute(name);
}

/** Set a field's state (not marking it dirty): a radio checked unchecks its group, an option chosen in a single select unchooses the rest. */
export function writeFieldState(node: UIRenderElement, name: FieldState, on: boolean): void {
  const c = node._hosted?.component;
  if (!c) {
    node._pendingState[name] = on;
    return;
  }
  if (name === "checked" && c instanceof UIRadio && on) checkRadio(c);
  else if (name === "selected" && c instanceof UIOption && on) {
    const select = selectOf(c);
    if (select && !select.multiple) chooseOption(select, c);
    else c.selected = true;
  } else if (name in c) (c as unknown as Record<string, boolean>)[name] = on;
}

/** The node was just hosted: the value and state set before it was made go onto its control. */
export function applyPendingValue(node: UIRenderElement): void {
  if (node._pendingValue === null || !node._hosted) return;
  node._hosted.value = node._pendingValue;
  node._pendingValue = null;
}

export function applyPendingState(node: UIRenderElement): void {
  const pending = node._pendingState;
  node._pendingState = {};
  for (const k of ["checked", "indeterminate", "selected"] as const) if (pending[k] !== undefined) writeFieldState(node, k, pending[k]!);
}

/** The node's control is about to go: what the player changed (a value, a checked state) stays with the node, for when it's made again. */
export function keepFieldState(node: UIRenderElement): void {
  if (!node._hosted) return;
  if (VALUE_TAGS.has(node._uiTag)) node._pendingValue = node._hosted.value;
  if (CHECKABLE_TAGS.has(node._uiTag)) node._pendingState = { checked: fieldState(node, "checked"), indeterminate: fieldState(node, "indeterminate") };
}

/** A select's options (as nodes), through groups but not into a nested select. */
export function selectOptions(node: UIRenderElement): UIRenderElement[] {
  const out: UIRenderElement[] = [];
  const walk = (el: UIRenderElement) => {
    for (const c of el.children) {
      if (c._uiTag === "Option") out.push(c);
      else if (c._uiTag !== "Select") walk(c);
    }
  };
  walk(node);
  return out;
}

/** The form a control is in, within its view (null outside forms). */
export function formOf(node: UIRenderElement): UIRenderElement | null {
  for (let n = node._parent; n && "_uiTag" in n && !n._tree; n = n._parent) if (n._uiTag === "Form") return n;
  return null;
}

/** The hosted form, for `requestSubmit` and `reset` (null before it's made, or not a form). */
export function hostedForm(node: UIRenderElement): UIForm | null {
  const c = node._hosted?.component;
  return c instanceof UIForm ? c : null;
}

/**
 * HTML's `stepUp(n)` (`n` < 0: down) on a number field or slider: its value `n` steps on, on its step from `min`, within
 * `min`..`max`; a value off the step moves only to the nearest step that way. Nothing when `min` is above `max`, or when
 * the clamp would move the value the other way (HTML's). Throws for other types and
 * `step="any"`, as the DOM does.
 */
export function stepField(node: UIRenderElement, n: number): void {
  const type = node.type;
  const stepText = node.getAttribute("step");
  if ((type !== "number" && type !== "range") || stepText?.toLowerCase() === "any") throw new Error(`InvalidStateError: stepUp() and stepDown() apply to number and range inputs with a step (this is type="${type}"${stepText ? ` step="${stepText}"` : ""})`);
  const step = parseFloat(stepText ?? "") > 0 ? parseFloat(stepText!) : 1;
  const range = type === "range";
  const min = parseFloat(node.getAttribute("min") ?? "");
  const max = parseFloat(node.getAttribute("max") ?? "");
  const lo = Number.isFinite(min) ? min : range ? 0 : -Infinity;
  const hi = Number.isFinite(max) ? max : range ? 100 : Infinity;
  if (lo > hi) return;
  const base = Number.isFinite(min) ? min : 0;
  // The step base is min when there is one, so a step always lies in min..max.
  const first = base + Math.ceil((lo - base) / step) * step;
  const last = base + Math.floor((hi - base) / step) * step;
  const number = node.valueAsNumber;
  const current = Number.isFinite(number) ? number : 0;
  const k = (current - base) / step;
  const onStep = Math.abs(k - Math.round(k)) < 1e-9;
  let next = onStep ? current + n * step : base + (n > 0 ? Math.ceil(k) : Math.floor(k)) * step;
  if (next > hi) next = last;
  if (next < lo) next = first;
  if ((n > 0 && next < current) || (n < 0 && next > current)) return;
  node.value = String(Number(next.toFixed(Math.min(100, Math.max(stepDecimals(step), stepDecimals(base))))));
}
