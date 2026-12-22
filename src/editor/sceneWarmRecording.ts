// A scene's recorded warm-up in the editor (ADR 0616 §3): when play stops, what the warm-up missed is merged into
// `<scene>.warm.json` beside each played scene, through the project's own file writing; the Assets panel's
// "Clear Recorded Warm-up" deletes the file. The file is an ordinary project file (ADR 0254): loads warm it
// (`warmSet`), exports ship it.
import { mergeWarmFile, readWarmFile, warmFileOf, WARM_FILE_FORMAT, type SceneWarmRecord, type WarmFile, type WarmRecord } from "../engine/editor";
import { formatJson } from "../engine/core/jsonText";
import type { AssetMenuItem } from "./assetActions";
import { assetKind } from "./assetKindLookup";
import { entryPath, fileEntries, type AssetEntry } from "./assetEntry";
import { whyNotEdit } from "./editGate";
import type { EditorProject } from "./projects";

/** What a warm file holds now, read from the project's text of it (null: none, or not a warm file). */
function currentFile(project: EditorProject, path: string): WarmFile | null {
  const text = project.textOf(path);
  if (text === undefined) return project.files.includes(path) ? readWarmFile(project.assets.get(path)) : null;
  try {
    return readWarmFile(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Records for the same scene, from several Worlds, as one. */
function byScene(records: readonly SceneWarmRecord[]): Map<string, WarmRecord> {
  const out = new Map<string, WarmRecord>();
  for (const { scene, record } of records) {
    const had = out.get(scene);
    if (!had) {
      out.set(scene, record);
      continue;
    }
    const { format: _, ...both } = mergeWarmFile({ format: WARM_FILE_FORMAT, ...had }, record, () => true);
    out.set(scene, both);
  }
  return out;
}

const hasItems = (r: WarmRecord) => r.meshes.length > 0 || r.effects.length > 0 || r.worldUI || !!r.skinned?.length;

/**
 * Merge what play recorded into each played scene's warm file (deduped, items whose files are gone dropped) and write
 * the files that changed. A scene with nothing new and no file yet gets none (its phase times alone don't make one).
 * Nothing is written in a project that can't save, or for a scene that isn't one of its files. Resolves to the paths
 * written.
 */
export async function saveWarmRecords(project: EditorProject, records: readonly SceneWarmRecord[]): Promise<string[]> {
  if (!project.canSave) return [];
  const written: string[] = [];
  const exists = (file: string) => project.files.includes(file);
  for (const [scene, record] of byScene(records)) {
    if (!exists(scene)) continue;
    const path = warmFileOf(scene);
    const previous = currentFile(project, path);
    if (!previous && !hasItems(record)) continue;
    const merged = mergeWarmFile(previous, record, exists);
    const text = formatJson(merged);
    if (previous && text === project.textOf(path)) continue;
    await project.writeFile(path, text);
    written.push(path);
  }
  return written;
}

/** The scene a menu target names: a single scene file, or null. */
function sceneOf(entries: readonly AssetEntry[]): string | null {
  const files = fileEntries(entries);
  if (files.length !== 1 || files.length !== entries.length) return null;
  const path = entryPath(files[0]);
  return assetKind(path) === "scene" ? path : null;
}

/** Delete the scene's warm file, if it has one. Resolves to whether there was one. */
export async function clearRecordedWarmUp(project: EditorProject, scene: string): Promise<boolean> {
  const path = warmFileOf(scene);
  if (!project.files.includes(path)) return false;
  await project.deleteFile(path);
  return true;
}

/**
 * The Assets panel's item for a single scene: "Clear Recorded Warm-up", which deletes its warm file. Unavailable when
 * nothing has been recorded or the project is read-only. `done` reports the outcome (the panel's status bar).
 */
export function warmUpAssetItems(project: EditorProject, entries: readonly AssetEntry[], done: (error: unknown | null, scene: string) => void): AssetMenuItem[] {
  const scene = sceneOf(entries);
  if (scene === null) return [];
  const recorded = project.files.includes(warmFileOf(scene));
  const whyNot = !recorded ? "nothing has been recorded for this scene yet" : whyNotEdit({ kind: "project-files", project }, "change its files");
  return [{ label: "Clear Recorded Warm-up", whyNot, run: () => void clearRecordedWarmUp(project, scene).then(() => done(null, scene), (err) => done(err, scene)) }];
}
