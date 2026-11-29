// Panel-local edit histories (ADR 0145, 0506): a panel or dialog registers its own undo history on its root element, and
// while the editor focus (focus or the last press, in any editor window, ADR 0174) is inside that root, that history is
// the one Undo and Redo act on. `activeHistory.ts` resolves the active history and asks this module first. Nothing
// here knows the scene or the asset documents, so reusable widgets (src/editor/widgets/) can use it.
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { HistoryState } from "./document";
import { editorFocus } from "./windows/editorFocus";

/** A history tree the History panel can draw and jump through (ADR 0027). */
export interface HistoryTree {
  /** Every state, oldest first. */
  readonly states: readonly HistoryState[];
  readonly current: number;
  /** The state matching the file as last written (-1 if none does). */
  readonly saved: number;
  jumpTo(seq: number): void;
  /** Bumped on every change to the tree, if it isn't followed through `docVersion`. */
  readonly version?: ReadonlySignal<number>;
}

/**
 * One edit history, as Undo and Redo see it. Getters may read signals, so the Edit menu and the
 * History panel follow changes; a history whose state isn't in signals re-registers when it changes.
 */
export interface UndoHistory {
  /** What it's the history of, for the History panel ("Worlds", "Sprite Editor"). */
  readonly name?: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The name of the step undo / redo would revert or make, or null. */
  readonly undoLabel?: string | null;
  readonly redoLabel?: string | null;
  undo(): void;
  redo(): void;
  /** Step through states in creation order (Vim's g- / g+); histories without branches leave these out. */
  back?(): void;
  forward?(): void;
  /** Its tree, when it's one (scenes and asset documents). */
  readonly tree?: HistoryTree;
}

const panels = new Map<Element, UndoHistory>();
const panelsVersion = signal(0);

/** The registered root `el` is in, if any. */
function rootOf(el: Element | null): Element | null {
  for (let n = el; n; n = n.parentElement) if (panels.has(n)) return n;
  return null;
}

/** The registered root the editor focus (focus or the last press, in any editor window) is in, or null. */
const focusedRoot = computed(() => (panelsVersion.value, rootOf(editorFocus.value)));

/**
 * While the editor focus (focus or the last press, in any editor window; clicks in
 * KEEPS_HISTORY_FOCUS keep it) is inside `root`, `history` is the active one. It wins over an asset
 * document marked on the same root, so a panel can wrap its document's undo. Focus already inside
 * `root` when it registers counts. Returns the unregister. Registering again for the same root
 * replaces the history.
 */
export function providePanelHistory(root: Element, history: UndoHistory): () => void {
  panels.set(root, history);
  panelsVersion.value++;
  return () => {
    if (panels.get(root) !== history) return;
    panels.delete(root);
    panelsVersion.value++;
  };
}

/**
 * `providePanelHistory` on `ref`'s element while the component is mounted, following the element (it
 * may appear on a later render) and `history` (pass a new object to re-register, e.g. when a history
 * kept in component state changes, so the Edit menu follows). Null: none. It registers as the render
 * commits (a layout effect), so the history is active as soon as its panel is on the page: a press or a
 * focus that lands before the next frame (a plain effect waits for one, and a background page's frames
 * are throttled) finds it.
 */
export function usePanelHistory(ref: { readonly current: Element | null }, history: UndoHistory | null): void {
  const registered = useRef<{ el: Element | null; history: UndoHistory | null; stop?: () => void }>({ el: null, history: null });
  useLayoutEffect(() => {
    const el = ref.current;
    const was = registered.current;
    if (was.el === el && was.history === history) return;
    was.stop?.();
    registered.current = { el, history, stop: el && history ? providePanelHistory(el, history) : undefined };
  });
  useLayoutEffect(() => () => registered.current.stop?.(), []);
}

/** The history registered on the root the editor focus is in (a root still on the page), or null. */
export const focusedPanelHistory: ReadonlySignal<UndoHistory | null> = computed(() => {
  const root = focusedRoot.value;
  const panel = root ? panels.get(root) : undefined;
  return panel && root!.isConnected !== false ? panel : null;
});
