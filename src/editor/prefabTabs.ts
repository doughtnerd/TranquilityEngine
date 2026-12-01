// Open Prefab from an instance (ADR 0122): the prefab opens in its own scene tab, with the node
// that was selected in the instance selected in it, and a bar leads back to the scene.
import { signal } from "@preact/signals";
import type { NodePath } from "./document";
import { keyExists } from "./nodeKey";
import { prefabTarget } from "./prefabs";
import { switchScene } from "./session";
import { openScene, openScenes, status, type OpenScene } from "./state";
import { select } from "./inspectorTarget";

/**
 * Prefab tabs opened from an instance: the prefab's tab → the path of the tab it was opened from. Keyed by the tab
 * itself, not its path, so closing the prefab's tab forgets it: the prefab opened again some other way has no Back.
 */
const prefabOrigins = signal<ReadonlyMap<OpenScene, string>>(new Map());

/** `prefabOrigins` with `tab`'s entry set (or removed, for null), dropping tabs that have closed. */
function withOrigin(tab: OpenScene, from: string | null): ReadonlyMap<OpenScene, string> {
  const open = openScenes.peek();
  const next = new Map([...prefabOrigins.peek()].filter(([t]) => t !== tab && open.includes(t)));
  if (from !== null) next.set(tab, from);
  return next;
}

/** The tab the open prefab was opened from, if it was opened with Open Prefab and that tab is still open. */
export function prefabOrigin(): string | null {
  const scene = openScene.value;
  if (!scene) return null;
  const from = prefabOrigins.value.get(scene);
  return from && openScenes.value.some((s) => s.path === from) ? from : null;
}

/** Open the prefab of the instance at `path` (or of the instance a node at `path` is inside) in its tab. */
export async function openPrefabFrom(path: NodePath): Promise<void> {
  const scene = openScene.peek();
  const target = scene ? prefabTarget(scene.doc, path) : null;
  if (!scene || !target) return;
  if (target.prefab === scene.path) return;
  await switchScene(target.prefab);
  const opened = openScene.peek();
  if (opened?.path !== target.prefab) return; // it didn't open (the status bar says why)
  prefabOrigins.value = withOrigin(opened, scene.path);
  if (target.select && keyExists(opened.doc, target.select)) select([target.select]);
  status.value = { kind: "info", text: `Editing ${target.prefab}. Save writes the prefab; Back returns to ${scene.path.split("/").pop()}.` };
}

/** Go back to the tab the open prefab was opened from (one level up). */
export async function backFromPrefab(): Promise<void> {
  const scene = openScene.peek();
  const from = scene ? prefabOrigins.peek().get(scene) : undefined;
  if (!scene || !from) return;
  prefabOrigins.value = withOrigin(scene, null);
  await switchScene(from);
}
