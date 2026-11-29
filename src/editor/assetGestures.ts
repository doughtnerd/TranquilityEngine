// How the Assets panel's gestures change its selection and run its commands (ADR 0550): a press and a click on a
// tile, a box dragged on empty space, and the list's keys. The selection rules are the editor's (`clickSelection`,
// `combineSelection`, `arrowSelection`); the commands are assetActions.ts's (ADR 0241). `ui/Assets.tsx` reads the
// DOM (which tiles a box covers, how many columns the grid has) and calls these.
import { assetKeyCommand, runAsset } from "./assetActions";
import { arrowSelection, assetAnchor, assetCursor, listedSelection, renamingAsset, selectedAssets, type AssetBrowserView } from "./assetSelection";
import { previewAssets, selectAssets } from "./inspectorTarget";
import type { PointerDragEnd } from "./pointerDrag";
import { parentFolder } from "./projectPath";
import type { EditorProject } from "./projects";
import { clickSelection, combineSelection, type ClickModifiers, type SelectMode } from "./selectMode";

/**
 * A press on the tile `entry` among the `listed` entries: the right button selects it alone unless it's selected (the
 * menu then acts on the selection); a plain left press selects it alone unless it's selected, so dragging it drags
 * just it. Returns the entries a drag from here moves, or null when the press starts no drag (Shift or Ctrl/Cmd, the
 * right button, a tile being renamed).
 */
export function pressAsset(listed: readonly string[], entry: string, how: ClickModifiers & { readonly button: number }): string[] | null {
  const selected = listedSelection(listed);
  if (how.button === 2) {
    if (!selected.includes(entry)) selectAssets([entry]);
    return null;
  }
  if (how.button !== 0 || renamingAsset.peek() === entry || how.shift || how.toggle) return null;
  if (!selected.includes(entry)) selectAssets([entry]);
  return listedSelection(listed);
}

/** A click on the tile `entry` (the one list click rule): selecting one asset with an inspector shows it, in place of the selected node (ADR 0040, 0242). */
export function clickAsset(listed: readonly string[], entry: string, mods: ClickModifiers): void {
  const next = clickSelection(listed, listedSelection(listed), assetAnchor.peek(), entry, mods);
  selectAssets(next.selected, entry, next.anchor);
}

/**
 * A box dragged on empty space among the `listed` entries, combining with the selection it starts from by `mode`
 * (Shift adds, Ctrl/Cmd toggles): the selection shows the box's tiles as it moves, the Inspector follows once it's let
 * go, Escape puts the selection back, and a click (no drag) with no modifier clears it.
 */
export function boxSelect(listed: readonly string[], mode: SelectMode): { move(hits: readonly string[]): void; end(how: PointerDragEnd): void } {
  const before = listedSelection(listed);
  return {
    move: (hits) => previewAssets(combineSelection(before, hits, mode)),
    end: (how) => {
      if (how === "cancel") previewAssets(before);
      else if (how === "drop") selectAssets(selectedAssets.peek());
      else if (mode === "replace") selectAssets([]);
    },
  };
}

/** A key as the list reads it. */
export interface AssetListKey {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}

/**
 * A key pressed in the Assets panel's list of `listed` entries, laid out `columns` wide: Alt+←/→/↑ go back, forward
 * and up a folder in `browser`; the arrows, Home and End move the cursor and select (Shift: a range); Ctrl/Cmd+A
 * selects all; a command's key runs it on the selection; Escape clears it. Returns null when the key isn't the
 * panel's (it goes on to the editor's shortcuts), else the entry to focus, if any. A mapped key is the panel's even
 * when its command refuses (it says why), so a refused Delete never reaches the editor's delete-node shortcut.
 */
export function assetListKey(project: EditorProject, browser: AssetBrowserView, listed: readonly string[], e: AssetListKey, columns: number): { focus: string | null } | null {
  const done = { focus: null };
  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp")) {
    if (e.key === "ArrowLeft") browser.goBack();
    else if (e.key === "ArrowRight") browser.goForward();
    else if (browser.folder.value !== "") browser.openFolder(parentFolder(browser.folder.value) ?? "");
    return done;
  }
  const moved = arrowSelection(listed, assetCursor.peek(), assetAnchor.peek(), e.key, columns, e.shiftKey);
  if (moved) {
    selectAssets(moved.selected, moved.focus, moved.anchor);
    return { focus: moved.focus };
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key ?? "").toLowerCase() === "a") {
    selectAssets(listed, assetCursor.peek());
    return done;
  }
  const selected = listedSelection(listed);
  const command = assetKeyCommand(e);
  if (command) {
    void runAsset(command, { project, entries: selected });
    return done;
  }
  if (e.key === "Escape" && selected.length > 0) {
    selectAssets([]);
    return done;
  }
  return null;
}
