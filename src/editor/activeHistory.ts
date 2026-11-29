// The active history (ADR 0145): the one edit history that Undo and Redo act on right now, wherever
// they come from (Edit menu, Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z / Ctrl+Y, Ctrl/Cmd+Alt(+Shift)+Z, the
// History panel). It follows the editor focus (`editorFocus`, windows/editorFocus.ts: focus or the
// last press, in any editor window, ADR 0174):
//
// 1. a panel-local history, while focus or the last click is inside the root a panel registered it
//    on (`providePanelHistory` / `usePanelHistory`: Project Settings, Worlds, the Sprite Editor, the
//    Particle Graph);
// 2. otherwise the focused asset document's (`focusedAssetDocument`: an editor root marked
//    `data-asset-document`, such as Sky, a material, a shader graph, a formation or a tileset);
// 3. otherwise the open scene's CommandStack.
//
// Clicks and focus in the History panel and the menu bar keep the current choice (KEEPS_HISTORY_FOCUS,
// applied by the editor focus).
// The histories keep their own implementations; this module only sees them through `UndoHistory`. The panel-local
// registry and the `UndoHistory` shape live in panelHistory.ts, which needs nothing of the app, so reusable widgets
// (the curve editor dialog) can register a history without depending on the scene or the asset documents.
import { computed, type ReadonlySignal } from "@preact/signals";
import { focusedAssetDocument, type AssetDocument } from "./assetDocuments";
import type { CommandStack } from "./document";
import { docVersion, openScene } from "./state";
import { editorDocuments } from "./windows/editorWindows";
import { focusedPanelHistory, type UndoHistory } from "./panelHistory";

export interface ActiveHistory {
  readonly kind: "panel" | "asset" | "scene";
  readonly history: UndoHistory;
  /** The asset document's or scene's file. */
  readonly path?: string;
}

// --- the scene and asset documents as histories ---------------------------------------------------

const sceneHistories = new WeakMap<CommandStack, UndoHistory>();

/** The scene's CommandStack as an UndoHistory (it changes `docVersion`, which the getters read). */
function sceneHistory(stack: CommandStack): UndoHistory {
  let h = sceneHistories.get(stack);
  if (h) return h;
  const read = () => (docVersion.value, stack);
  h = {
    get canUndo() {
      return read().canUndo;
    },
    get canRedo() {
      return read().canRedo;
    },
    get undoLabel() {
      return read().undoLabel;
    },
    get redoLabel() {
      return read().redoLabel;
    },
    undo: () => void stack.undo(),
    redo: () => void stack.redo(),
    back: () => void stack.back(),
    forward: () => void stack.forward(),
    tree: {
      get states() {
        return read().allStates;
      },
      get current() {
        return read().current;
      },
      get saved() {
        return read().saved;
      },
      jumpTo: (seq) => void stack.jumpTo(seq),
    },
  };
  sceneHistories.set(stack, h);
  return h;
}

const documentHistories = new WeakMap<AssetDocument<unknown>, UndoHistory>();

/** An asset document as an UndoHistory: nothing to undo on a read-only project, which refuses edits. */
function assetDocumentHistory(doc: AssetDocument<unknown>): UndoHistory {
  let h = documentHistories.get(doc);
  if (h) return h;
  h = {
    get canUndo() {
      return !doc.readOnly && doc.canUndo.value;
    },
    get canRedo() {
      return !doc.readOnly && doc.canRedo.value;
    },
    get undoLabel() {
      return doc.undoLabel.value;
    },
    get redoLabel() {
      return doc.redoLabel.value;
    },
    undo: () => doc.undo(),
    redo: () => doc.redo(),
    back: () => doc.history.back(),
    forward: () => doc.history.forward(),
    tree: doc.history,
  };
  documentHistories.set(doc, h);
  return h;
}

// --- resolving ------------------------------------------------------------------------------------

/**
 * The asset document's editor is still on a page, in any editor window (a replaced inspector doesn't
 * leave its history active; an editor in a detached panel window counts, ADR 0174).
 */
function editorShown(path: string): boolean {
  const docs = editorDocuments().filter((d) => typeof d.querySelector === "function");
  if (docs.length === 0) return true; // no page to look in
  const selector = `[data-asset-document=${JSON.stringify(path)}]`;
  return docs.some((d) => d.querySelector(selector) !== null);
}

function resolve(): ActiveHistory | null {
  const panel = focusedPanelHistory.value;
  if (panel) return { kind: "panel", history: panel };
  const doc = focusedAssetDocument.value;
  if (doc && editorShown(doc.path)) return { kind: "asset", history: assetDocumentHistory(doc), path: doc.path };
  const scene = openScene.value;
  return scene ? { kind: "scene", history: sceneHistory(scene.stack), path: scene.path } : null;
}

/**
 * An asset document's history as the active one would be when its editor has focus: for a toolbar's Undo, Redo and
 * History that belong to one document whatever is focused (the Audio Studio's Samples toolbar, which acts on the open
 * sample from the moment it opens).
 */
export function assetHistory(doc: AssetDocument<unknown>): ActiveHistory {
  return { kind: "asset", history: assetDocumentHistory(doc), path: doc.path };
}

/** The history Undo and Redo act on now, or null (no scene open and no editor with a history focused). */
export const activeHistory: ReadonlySignal<ActiveHistory | null> = computed(resolve);

/** Undo in the active history; false if there was nothing to undo. Resolved afresh, so a just-closed editor isn't used. */
export function undo(): boolean {
  const h = resolve()?.history;
  if (!h?.canUndo) return false;
  h.undo();
  return true;
}

export function redo(): boolean {
  const h = resolve()?.history;
  if (!h?.canRedo) return false;
  h.redo();
  return true;
}

/** The previous state in creation order (Vim's g-), where the active history has branches. */
export function stepBack(): void {
  resolve()?.history.back?.();
}

export function stepForward(): void {
  resolve()?.history.forward?.();
}
