// One rule turns a click, press or box gesture into a selection (ADR 0468), for every selectable
// view: the scene view, the hierarchy, the Assets panel, the graph canvases (Shader Graph, Particle
// Graph, the animation graphs) and the dope sheets. Shift adds, Ctrl/Cmd toggles (and wins over
// Shift), no modifier replaces. Pure, with no editor imports, so the graph view and plugins use it. A click in a
// list with a Shift anchor (the hierarchy, the Assets panel, the refine list) is `clickSelection`.

/** How a box or click combines with the current selection: replace it, add to it (Shift), or toggle (Ctrl/Cmd). */
export type SelectMode = "replace" | "add" | "toggle";

/** The selection mode for a gesture's modifier keys. Ctrl/Cmd wins over Shift. */
export function selectModeFor(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): SelectMode {
  return e.ctrlKey || e.metaKey ? "toggle" : e.shiftKey ? "add" : "replace";
}

/** `current` combined with `hits` under `mode`, keeping selection order (new keys go last). */
export function combineSelection(current: readonly string[], hits: readonly string[], mode: SelectMode): string[] {
  if (mode === "replace") return [...new Set(hits)];
  if (mode === "add") return [...new Set([...current, ...hits])];
  const toggled = new Set(hits);
  return [...current.filter((k) => !toggled.has(k)), ...[...toggled].filter((k) => !current.includes(k))];
}

/**
 * The selection after pressing item `id` (ADR 0468): Shift adds it, Ctrl/Cmd toggles it, and a plain
 * press selects just it, unless it is already selected, when the selection stays (so a drag that
 * follows moves every selected item). Returns `selected` itself when the press changes nothing.
 */
export function pressSelection(selected: readonly string[], id: string, mode: SelectMode): readonly string[] {
  if (mode === "replace") return selected.includes(id) ? selected : [id];
  if (mode === "add" && selected.includes(id)) return selected;
  return combineSelection(selected, [id], mode);
}

/** A list click's modifier keys: Shift (a range from the anchor) and Ctrl, or Cmd on macOS (toggle). */
export interface ClickModifiers {
  readonly shift: boolean;
  readonly toggle: boolean;
}

/**
 * The selection after clicking `item` among `items` (in display order) in a list with a Shift anchor: a plain click
 * selects it alone; Ctrl/Cmd toggles it; Shift selects the range from the anchor (with Ctrl/Cmd, adding the range to
 * the selection). A Shift+click with no anchor among `items` (none yet, or its row deleted or filtered out) acts as
 * the click without Shift, so the clicked item becomes the anchor. Returns the new selection and anchor.
 */
export function clickSelection(items: readonly string[], selected: readonly string[], anchor: string | null, item: string, mods: ClickModifiers): { selected: string[]; anchor: string } {
  const from = anchor === null ? -1 : items.indexOf(anchor), to = items.indexOf(item);
  if (mods.shift && from >= 0 && to >= 0) {
    const range = items.slice(Math.min(from, to), Math.max(from, to) + 1);
    return { selected: mods.toggle ? combineSelection(selected, range, "add") : range, anchor: anchor! };
  }
  if (mods.toggle) return { selected: combineSelection(selected, [item], "toggle"), anchor: item };
  return { selected: [item], anchor: item };
}
