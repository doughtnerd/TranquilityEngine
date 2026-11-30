// The Spatial screen's scene files (ADR 0347, 0526): opening one (the route follows, and following the route opens one),
// and making, renaming, duplicating, deleting and refoldering them (a rename is the Studio's, ADR 0341 and 0554).
import { effect } from "@preact/signals";
import { assetDocumentsDeleted } from "../../../editor/assetDocuments";
import { whyNotDeletable } from "../../../editor/assetDelete";
import { errorStatus } from "../../../editor/messages";
import { createAsset } from "../../../editor/assetKindHost";
import { duplicateAssets } from "../../../editor/assetOps";
import { renameStudioAsset } from "../../boot/studioAssetOps";
import { currentProject, docVersion, status } from "../../../editor/state";
import { AUDIO_SCENE_SUFFIX, type AudioTestScene } from "../../../engine/audio/spatial/testSceneTypes";
import { openTakeFile } from "../../../plugins/audio/runtime/capture/takeFile";
import { openRoute, toasts } from "../../shell/studioServices";
import { blankScene, copyScene, gameScene, sceneFromTake, type NewSceneKind } from "./newScene";
import { SCENE_KIND, ensureSceneKind } from "./sceneKind";
import { isScenePath, sceneAfter, sceneName, type FolderChange } from "./sceneTree";
import { docFor, fit, loadScene, newDialog, openPath, renaming, scene, sceneEntries, selected, tools } from "./spatialScreen";
import { stopAudition } from "./spatialAudition";
import { INITIAL_TOOLS } from "./tools";

// --- opening ---------------------------------------------------------------------------------------------------------

/** Open scene `path` (the route follows); the camera frames it. */
export function openScene(path: string): void {
  stopAudition();
  openPath.value = path;
  selected.value = null;
  tools.value = INITIAL_TOOLS;
  renaming.value = null;
  queueMicrotask(fit);
  openRoute({ screen: "spatial", asset: path });
}

/** Follow the route: a scene it names that isn't open opens; `select` selects an object. Returns the stop. */
export function followRoute(route: { readonly value: { asset?: string; select?: string } }): () => void {
  return effect(() => {
    const r = route.value;
    if (!r.asset || !isScenePath(r.asset)) return;
    if (openPath.peek() !== r.asset) {
      stopAudition();
      openPath.value = r.asset;
      selected.value = null;
      tools.value = INITIAL_TOOLS;
      queueMicrotask(fit);
    }
    if (r.select) selected.value = r.select;
  });
}

// --- scene files -----------------------------------------------------------------------------------------------------

const folderOfFile = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** Where a new scene file goes: beside the open one, else the kind's folder. */
function fileFolder(): string | undefined {
  const open = openPath.peek();
  return open ? folderOfFile(open) : undefined;
}

/** Make a scene file holding `value` named `name`, and open it. */
async function createScene(name: string, value: AudioTestScene): Promise<string | null> {
  ensureSceneKind();
  const path = await createAsset<AudioTestScene>(SCENE_KIND, { folder: fileFolder(), name, value });
  if (path) openScene(path);
  return path;
}

/** The New menu: Blank, From current, From open game scene (asks), From take (asks). */
export function newScene(kind: NewSceneKind, folder: string): void {
  if (kind === "blank") void createScene("New scene", blankScene(folder));
  else if (kind === "current") {
    const s = scene.peek();
    const open = openPath.peek();
    if (s && open) void createScene(`${sceneName(open)} copy`, copyScene(s, folder));
  } else newDialog.value = { kind, folder };
}

/** From open game scene: a blank scene over game scene `base`. */
export function newFromGameScene(base: string, folder: string): void {
  newDialog.value = null;
  const name = base.slice(base.lastIndexOf("/") + 1).replace(/\.scene\.json$/i, "");
  void createScene(name || "Game scene", gameScene(base, folder));
}

/** A project file's bytes (its asset URL fetched). */
async function readProjectBytes(path: string): Promise<Uint8Array> {
  const url = currentProject.peek()?.assets.get(path);
  if (typeof url !== "string") throw new Error(`${path} isn't in the project`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`couldn't read ${path} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Open a take for From take: its duration and a scene maker. */
export async function openTake(path: string): Promise<{ duration: number; at(t: number, folder: string): AudioTestScene }> {
  const { take } = await openTakeFile(await readProjectBytes(path));
  return { duration: take.duration, at: (t, folder) => sceneFromTake({ meta: take.meta, requests: take.requests }, t, folder) };
}

/** From take: positions at `t` of take `path`. */
export function newFromTake(path: string, scene: AudioTestScene, t: number): void {
  newDialog.value = null;
  const name = `${path.slice(path.lastIndexOf("/") + 1).replace(/\.sporesample$/i, "")} @ ${Math.floor(t / 60)}m${String(Math.floor(t % 60)).padStart(2, "0")}s`;
  void createScene(name, scene);
}

/** Rename a scene file (the open path follows). */
export async function renameScene(path: string, name: string): Promise<void> {
  const clean = name.trim().replace(/\.audioscene\.json$/i, "");
  if (!clean || clean === sceneName(path)) return;
  const next = `${folderOfFile(path) ? `${folderOfFile(path)}/` : ""}${clean}${AUDIO_SCENE_SUFFIX}`;
  if ((await renameStudioAsset(path, `${clean}${AUDIO_SCENE_SUFFIX}`)) && openPath.peek() === path) openScene(next);
}

export async function duplicateScene(path: string): Promise<void> {
  const made = await duplicateAssets([path]);
  if (made[0]) openScene(made[0]);
}

/** Delete scene files (the engine asks first); an undo toast writes them back. */
/**
 * Delete test scenes at once, without asking: the toast that follows undoes it by writing them back (D27; the
 * prototype's "Deleted <name> · Undo"), so a "can't be undone" question would be untrue. Nothing refers to a test scene,
 * so there are no references to clean. Refused (read-only, play, gone) with the reason in the status bar.
 */
export async function deleteScenes(paths: readonly string[]): Promise<void> {
  const p = currentProject.peek();
  if (!p || paths.length === 0) return;
  const name = paths.length === 1 ? sceneName(paths[0]!) : `${paths.length} scenes`;
  const refused = whyNotDeletable(p, paths);
  if (refused) return void (status.value = { kind: "info", text: `Can't delete ${name}: ${refused}.` });
  const saved = paths.map((path) => ({ path, value: loadScene(path) })).filter((x): x is { path: string; value: AudioTestScene } => x.value !== null);
  // Deleting the open scene opens the next one in the tree (the prototype's), once the files are gone.
  const next = paths.includes(openPath.peek() ?? "") ? sceneAfter(sceneEntries.peek(), paths) : null;
  if (paths.includes(openPath.peek() ?? "")) {
    stopAudition();
    openPath.value = null;
    selected.value = null;
  }
  const gone: string[] = [];
  try {
    for (const path of paths) {
      await p.deleteFile(path);
      gone.push(path);
    }
  } catch (err) {
    status.value = errorStatus(`Couldn't delete ${name}`, err);
  }
  await assetDocumentsDeleted(gone); // their open documents go, with their undo (the toast brings the scene back)
  docVersion.value++;
  if (gone.length === 0) return;
  if (next && !gone.includes(next) && openPath.peek() === null) openScene(next);
  const back = saved.filter((s) => gone.includes(s.path));
  toasts.show({
    text: `Deleted ${gone.length === 1 ? sceneName(gone[0]!) : `${gone.length} scenes`}.`,
    undo: () => {
      for (const s of back) void createAsset<AudioTestScene>(SCENE_KIND, { folder: folderOfFile(s.path), name: sceneName(s.path), value: s.value });
    },
  });
}

/** Change scenes' `folder` fields: one step on each scene's document. */
export function applyFolderChanges(changes: readonly FolderChange[], label: string): void {
  for (const c of changes) {
    const doc = docFor(c.path);
    if (!doc) continue;
    const before = doc.value.peek();
    if (before.folder !== c.folder) doc.edit({ ...before, folder: c.folder }, { label });
  }
}

