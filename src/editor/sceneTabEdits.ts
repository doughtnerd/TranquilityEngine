// Scene and prefab files open in tabs as owners of edits made outside the tab (ADR 0302, 0645, 0652): the open
// tabs one per path, and a file's tab taking a change its file took, as one undo step, so no tab shows a file as it
// was or saves over a change made underneath it. The project file edit loop (`projectFileEdits.ts`) and Apply
// (`prefabs.ts`, which writes a prefab file) both go through here.
import { assetPathKey } from "../engine/scene/assetPath";
import { ReplaceDocument, type SceneFile } from "./document";
import { openScene, openScenes, type OpenScene } from "./state";

/** The scene tabs, one per path: the active one (whose instances follow a changed prefab) first, then the ones put aside. */
export function sceneTabsByPath(): { active: OpenScene | null; tabs: OpenScene[] } {
  const active = openScene.peek();
  const byPath = new Map<string, OpenScene>();
  for (const tab of [...(active ? [active] : []), ...openScenes.peek()]) if (!byPath.has(tab.path)) byPath.set(tab.path, tab);
  return { active, tabs: [...byPath.values()] };
}

/**
 * Change `tab`'s document with `change` (null: no change) as one undo step labelled `label`. A tab put aside has no
 * nodes in the Editor World: its document changes, and its nodes are built from it when it's shown. Returns whether
 * the document changed.
 */
export function editSceneTab(tab: OpenScene, change: (file: SceneFile) => SceneFile | null, label: string): boolean {
  const next = change(tab.doc.toJSON());
  if (!next) return false;
  tab.stack.execute(new ReplaceDocument(next, label));
  return true;
}

/**
 * The file at `path` was just written with `change` applied by an edit that isn't the tab's own (Apply writing a
 * prefab, ADR 0087): its tab, if one is open, takes the same change to its document as one undo step, so its next
 * save keeps the change instead of writing over it. A tab with no unsaved changes held the file as it was, so it
 * holds the file as written now and stays saved. Returns whether a tab changed.
 */
export function followInSceneTab(path: string, change: (file: SceneFile) => SceneFile | null, label: string): boolean {
  const key = assetPathKey(path);
  const tab = sceneTabsByPath().tabs.find((t) => assetPathKey(t.path) === key);
  if (!tab) return false;
  const clean = !tab.stack.dirty;
  if (!editSceneTab(tab, change, label)) return false;
  if (clean) tab.stack.markSaved();
  return true;
}
