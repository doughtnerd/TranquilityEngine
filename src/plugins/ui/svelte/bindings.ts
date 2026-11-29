/**
 * Svelte's element bindings under the renderer (the patch's `bind` hook; ADR 0428, 0429): `bind:value` on fields,
 * sliders, text areas and selects, `bind:checked`/`indeterminate`/`group` on checkboxes and radios, and an editable
 * text's `bind:textContent`/`innerText`/`innerHTML`, each read back on its event and after its form's reset.
 */
import { tick } from "svelte";
import { uiHostFocused } from "../../../engine/ui/host/UIHost";
import { chooseBound, rawOptionValue } from "./formDefaults";
import type { UIRenderElement } from "./nodes";

/**
 * ADR 0429: `bind:textContent`, `bind:innerText` and `bind:innerHTML` on an editable text element: the bound value written
 * to its content when it differs (or, when the value is unset, the content read into it), and read back on each `input`.
 */
export function bindContent(node: UIRenderElement, name: "textContent" | "innerText" | "innerHTML", get: () => unknown, set: (value: unknown) => void): () => void {
  const read = () => node[name];
  const v = get();
  if (v === undefined || v === null) set(read());
  else if (String(v) !== read()) node[name] = String(v);
  return listen(node, "input", () => set(read()));
}

/** Listen for `type` on `node` while a binding lasts: the binding's cleanup. */
export function listen(node: UIRenderElement, type: string, fn: () => void, onFormReset: () => void = fn): () => void {
  // A capture listener runs first at its target: the bound state is set before the element's own handlers read it (as a
  // DOM binding's listener runs before Svelte's delegated handlers).
  node.addEventListener(type, fn, true);
  // ADR 0428: its form's reset puts it back without its own events; the binding reads it once the reset is done (as
  // Svelte's DOM bindings do, a microtask later).
  const form = node.form;
  const onReset = () => queueMicrotask(() => {
    if (node.isConnected) onFormReset();
  });
  form?.addEventListener("reset", onReset);
  return () => {
    node.removeEventListener(type, fn, true);
    form?.removeEventListener("reset", onReset);
  };
}

/** Whether `node` has its World's UI focus. */
function isFocused(node: UIRenderElement): boolean {
  const hosted = node._hosted;
  return !!hosted && uiHostFocused(hosted.tree.world) === hosted;
}

/** Nodes bound once already (Svelte re-binds on each change of the bound value; what happens at first happens once). */
const bound = new WeakSet<UIRenderElement>();

/** Svelte's number coercion for `bind:value` on number and range inputs: "" is null, anything else a number. */
const toNumber = (text: string): number | null => (text === "" ? null : +text);

/**
 * `bind:value`: a field's text (a number, or null when empty, for `type="number"`), a slider's number, a text area's
 * text, a select's chosen option's value (its `value` attribute as given, any type) or, with `multiple`, an array of them.
 */
export function bindValue(node: UIRenderElement, get: () => unknown, set: (value: unknown) => void, ownChange?: () => boolean): () => void {
  if (node._uiTag === "Select") return bindSelect(node, get, set, ownChange);
  const numeric = () => node._uiTag === "Slider" || (node._uiTag === "InputField" && String(node.getAttribute("type")).toLowerCase() === "number");
  let value = get();
  // Bound to nothing at first while the field shows a value (its `defaultValue`): the state takes it (Svelte's DOM binding).
  if (!bound.has(node) && (value === null || value === undefined) && node.value !== "") {
    value = numeric() ? toNumber(node.value) : node.value;
    set(value);
  }
  bound.add(node);
  const text = value === null || value === undefined ? "" : String(value);
  // As Svelte's DOM binding: a focused field isn't rewritten with a value from its own change's batch (an update
  // deferred by async work that depends on it), and a number field keeps its text while it means the value ("1.0").
  const keep = (isFocused(node) && !!ownChange?.()) || (numeric() && value === toNumber(node.value));
  if (!keep && node.value !== text) node.value = text;
  // `numeric` is read at each change: the type can change while bound (Svelte's DOM binding checks it each time too).
  return listen(node, "input", () => {
    const sent = numeric() ? toNumber(node.value) : node.value;
    set(sent);
    // As Svelte's DOM binding, a tick later: a setter that changed the value (`(v) => text = v.toUpperCase()`) is
    // shown even in a focused field, which the re-bind above leaves as typed while the change is its own.
    void tick().then(() => {
      const now = get();
      if (now !== sent) node.value = now === null || now === undefined ? "" : String(now);
    });
  });
}

/** ADR 0428: `bind:value` on a select: the option with the bound value is chosen; choosing sets it (an array with `multiple`). */
function bindSelect(node: UIRenderElement, get: () => unknown, set: (value: unknown) => void, ownChange?: () => boolean): () => void {
  const multiple = node.hasAttribute("multiple");
  const value = get();
  const options = node.options;
  const mounting = !bound.has(node);
  bound.add(node);
  node._bound = { value };
  if (isFocused(node) && ownChange?.()) {
    // Focused, and the value is from its own change's batch: left as chosen (Svelte's DOM binding).
  } else if (value === undefined && mounting) {
    // Nothing bound yet: the bound state takes what's chosen (a single select shows its first option), as Svelte's DOM binding does.
    const chosen = options.filter((o) => o.selected);
    if (multiple) set(chosen.map(rawOptionValue));
    else if (chosen[0] ?? options[0]) set(rawOptionValue(chosen[0] ?? options[0]));
  } else chooseBound(node, value, mounting);
  return listen(node, "change", () => {
    const chosen = node.options.filter((o) => o.selected).map(rawOptionValue);
    const now = multiple ? chosen : chosen[0];
    node._bound = { value: now };
    set(now);
  });
}

/** ADR 0428: `bind:checked` and `bind:indeterminate` on a checkbox (and `checked` on a radio). */
export function bindState(node: UIRenderElement, name: "checked" | "indeterminate", get: () => unknown, set: (value: unknown) => void): () => void {
  // Bound to nothing at first: the state takes the checkbox's (its `defaultChecked`), as Svelte's DOM binding does.
  if (name === "checked" && !bound.has(node) && (get() === null || get() === undefined)) set(node.checked);
  bound.add(node);
  const on = !!get();
  if (node[name] !== on) node[name] = on;
  return listen(node, "change", () => set(node[name]));
}

/** A checkbox's or radio's value as given: its `value` attribute's own value (any type), else "on". */
function rawControlValue(node: UIRenderElement): unknown {
  return node._attrs.has("value") ? node._attrs.get("value") : "on";
}

/**
 * ADR 0428: `bind:group`: a radio is checked while the bound value is its value, and checking it sets it; a checkbox is
 * checked while the bound array holds its value, and toggling it adds or removes it.
 */
export function bindGroup(node: UIRenderElement, get: () => unknown, set: (value: unknown) => void): () => void {
  const value = get();
  const mine = rawControlValue(node);
  if (node._uiTag === "Radio") {
    const on = value === mine;
    if (node.checked !== on) node.checked = on;
    return listen(
      node,
      "change",
      () => {
        if (node.checked) set(rawControlValue(node));
      },
      () => set(null), // Svelte's DOM binding: a reset group is bound to nothing (null; [] for checkboxes)
    );
  }
  const list = Array.isArray(value) ? value : [];
  const on = list.includes(mine);
  if (node.checked !== on) node.checked = on;
  return listen(node, "change", () => {
    const now = Array.isArray(get()) ? (get() as unknown[]) : [];
    const v = rawControlValue(node);
    const without = now.filter((x) => x !== v);
    set(node.checked ? [...without, v] : without);
  }, () => set([]));
}
