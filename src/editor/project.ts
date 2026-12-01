// Saving scenes (ADR 0026). Opening them is the scene tabs' (sceneTabs.ts); `openSceneFile` is
// re-exported here for the headless tests and tools that open one scene. Writing the file is `sceneFileWrite.ts`.
import { idChangesBetween } from "./document";
import { followIdChanges } from "./instanceIdChanges";
import { writeSceneFile } from "./sceneFileWrite";
import { currentProject, openScene } from "./state";

export { openSceneFile } from "./sceneTabs";

/**
 * Write the open scene to its file in the current project. Node ids changed since the file was last saved (Change Id)
 * are then followed into the overrides of its instances in other scenes and prefabs (ADR 0648). Returns the files that
 * took them, a tab's as "<path> (unsaved)".
 */
export async function saveOpenScene(): Promise<string[]> {
  const scene = openScene.value, project = currentProject.value;
  if (!scene || !project) return [];
  const since = scene.stack.written; // not `saved`, which a save made mid-gesture leaves at no state
  const written = scene.stack.current; // edits made while the file is written stay unsaved
  await writeSceneFile(project, scene.path, scene.doc.toJSON());
  scene.stack.markSaved(written);
  const ids = idChangesBetween(scene.stack.allStates, since, written);
  if (ids.size === 0) return [];
  try {
    return await followIdChanges(project, scene.path, ids);
  } catch (err) {
    throw new Error(`${scene.path} was saved, but its instances elsewhere still use the old ids: ${err instanceof Error ? err.message : String(err)}`);
  }
}
