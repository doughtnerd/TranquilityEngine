// The Spatial screen's state over the real page (ADR 0347, 0341, 0349, 0526): which test scene is open (mirrored in the
// route: the file as `asset`), the selection, the tool, the camera, the elevation slab, the clipboard and the edits. Scene
// edits go to the open scene's asset document as one labelled undo step each (`applyEdit`; drags coalesce into one step);
// the project settings shown here are edited on `audio.json` through the Mixer's document. The other actions sit beside
// it, each owning one job: `sceneFiles.ts` (opening, the route, making, renaming, duplicating and deleting scene files),
// `spatialAudition.ts` (the test scene player in the Studio's runtime World) and `soundActions.ts` (what emitters play:
// the sound picker, attenuation and occlusion curves). The panels read these signals and call those actions; the rules
// are the pure models beside this file.
import { computed, signal } from "@preact/signals";
import { openAssetDocument, readAsset, type AssetDocument } from "../../../editor/assetDocuments";
import { currentProject, docVersion, status } from "../../../editor/state";
import type { AudioProject } from "../../../engine/audio/project/types";
import { importBaseScene, type BaseSceneImport } from "../../../engine/audio/spatial/baseScene";
import type { AudioTestScene } from "../../../engine/audio/spatial/testSceneTypes";
import { applyEdit } from "../../../editor/sdk/editResult";
import type { TestSceneMotionRow, TestSceneVoiceRow } from "../../../plugins/audio/runtime/testScene/player";
import { openMixDocument } from "../mixer/mixerDocument";
import { baseFramePoints } from "./baseLayer";
import { NO_AUDITION, type AuditionState } from "./audition";
import { INITIAL_SLAB, type Slab } from "./elevation";
import { boundsOf, type P2 } from "./geometry";
import { deleteObject, framePoints, duplicateObject, findObject, KIND_NOUN, pasteObject, type EditResult, type SceneObject } from "./sceneEdits";
import { SCENE_KIND, ensureSceneKind } from "./sceneKind";
import { isScenePath, sceneNote, type SceneEntry } from "./sceneTree";
import { escape as escapeTool, INITIAL_TOOLS, afterPlace, place, placeLabel, type Tool, type ToolState } from "./tools";
import { DEFAULT_VIEW, fitView, type Size, type View } from "./viewTransform";

// --- state -----------------------------------------------------------------------------------------------------------

/** The open scene file (null: none). */
export const openPath = signal<string | null>(null);
/** The selected object's id. */
export const selected = signal<string | null>(null);
export const tools = signal<ToolState>(INITIAL_TOOLS);
export const view = signal<View>(DEFAULT_VIEW);
/** The viewport's size, set by the Scene view (Fit needs it). */
export const viewportSize = signal<Size>({ width: 800, height: 600 });
export const slab = signal<Slab>(INITIAL_SLAB);
export const sideView = signal(false);
export const audition = signal<AuditionState>(NO_AUDITION);
/** The screen's Play is on. */
export const playing = signal(false);
/** The player's readout, polled while playing. */
export const voices = signal<readonly TestSceneVoiceRow[]>([]);
/** Where each emitter is now, read every animation frame while playing (empty when stopped: the plan shows the authored start). */
export const motion = signal<readonly TestSceneMotionRow[]>([]);
/** Folders made in this session that hold no scene yet. */
export const extraFolders = signal<readonly string[]>([]);
/** A dialog of the New menu that needs a choice (a game scene, a take and a time). */
export const newDialog = signal<{ kind: "game" | "take"; folder: string } | null>(null);
/** "Edit attenuation…" on a playlist without any: Create preset or Inline. */
export const attenuationChoice = signal<{ emitter: string; playlist: string } | null>(null);
/** The node being renamed in place on the plan. */
export const renaming = signal<string | null>(null);
/** An object hovered in the Outline (highlighted on the plan). */
export const hover = signal<string | null>(null);

let clipboard: SceneObject | null = null;

const project = () => currentProject.value;

/** The document of a scene file. */
export function docFor(path: string): AssetDocument<AudioTestScene> | null {
  const p = currentProject.peek();
  if (!p) return null;
  ensureSceneKind();
  return openAssetDocument<AudioTestScene>(p, path, SCENE_KIND);
}

/** A scene file's value (an open document's, edits included), or null. Tracks. */
export function loadScene(path: string): AudioTestScene | null {
  const p = project();
  void docVersion.value;
  if (!p || !p.files.includes(path)) return null;
  ensureSceneKind();
  try {
    return readAsset<AudioTestScene>(p, path, SCENE_KIND).value;
  } catch {
    return null;
  }
}

export const openDoc = computed(() => (openPath.value && loadScene(openPath.value) ? docFor(openPath.value) : null));
export const scene = computed<AudioTestScene | null>(() => openDoc.value?.value.value ?? null);
export const readOnly = computed(() => !project()?.canSave || !!openDoc.value?.readOnly);

/**
 * The open scene's base game scene as imported (ADR 0347: its audio components and colliders, read-only underneath), or
 * null when it names none. Read from the project's files (the game scene's latest saved content). Tracks.
 */
export const baseImport = computed<BaseSceneImport | null>(() => {
  const base = scene.value?.base;
  void docVersion.value;
  if (!base) return null;
  if (!project()?.files.includes(base)) return importBaseScene(base, { read: () => undefined }); // missing: the warning
  return importBaseScene(base);
});

/** The project's scene files with their folders, for the Scenes tree. Tracks. */
export const sceneEntries = computed<SceneEntry[]>(() => {
  const p = project();
  void docVersion.value;
  if (!p) return [];
  return p.files.filter(isScenePath).map((path) => {
    const s = loadScene(path);
    return { path, folder: s?.folder ?? "", ...(s ? { note: sceneNote(s) } : {}) };
  });
});

/** The project's mix (`audio.json`), through the Mixer's document. Tracks. */
export const mixDoc = computed(() => openMixDocument(project()));
export const mix = computed<AudioProject | null>(() => mixDoc.value?.value.value ?? null);
export const busNames = computed(() => (mix.value?.buses ?? []).map((b) => b.name));
export const materials = computed(() => mix.value?.settings.occlusion.materials ?? []);

// --- edits -----------------------------------------------------------------------------------------------------------

/** Apply an edit of the open scene as one undo step labelled `label` (a drag coalesces until `endDrag`). */
export function editScene(label: string, edit: (s: AudioTestScene) => EditResult<AudioTestScene>, drag = false): boolean {
  const doc = openDoc.peek();
  if (!doc) return false;
  const before = doc.value.peek();
  return applyEdit(edit(before), label, (next) => doc.edit(next, drag ? { label, coalesce: true } : { label }), before);
}

/** End a drag: its coalesced edits become one step now. */
export function endDrag(): void {
  void openDoc.peek()?.flush();
}

/** Edit `audio.json` (the project's settings) as one undo step of the mix document. */
export function editMix(label: string, edit: (p: AudioProject) => EditResult<AudioProject>, drag = false): boolean {
  const doc = mixDoc.peek();
  if (!doc) return false;
  const before = doc.value.peek();
  return applyEdit(edit(before), label, (next) => doc.edit(next, drag ? { label, coalesce: true } : { label }), before);
}


/** Place `tool`'s object at `at`: one step, selected; Select comes back (a moving emitter opens its path). */
export function placeAt(tool: Exclude<Tool, "select">, at: P2, slabLow: number): void {
  const s = scene.peek();
  const m = mix.peek();
  if (!s) return;
  const r = place(s, tool, at, { slabLow, material: m?.settings.occlusion.defaultMaterial ?? "concrete", buses: busNames.peek() });
  if ("refused" in r) {
    editScene(placeLabel(tool), () => r);
    return;
  }
  if (editScene(placeLabel(tool), () => ({ next: r.next.scene }))) {
    selected.value = r.next.id;
    tools.value = afterPlace(tool, r.next.id);
  }
}

/** Copy the selection. */
export function copySelection(): boolean {
  const s = scene.peek();
  const o = s && selected.peek() ? findObject(s, selected.peek()!) : null;
  if (!o) return false;
  clipboard = structuredClone(o);
  status.value = { kind: "info", text: `Copied ${o.obj.name}.` };
  return true;
}

/** Paste the clipboard 3 m along; the copy is selected. */
export function pasteClipboard(): boolean {
  const c = clipboard;
  if (!c || !scene.peek()) return false;
  let id: string | null = null;
  const ok = editScene(`Paste ${KIND_NOUN[c.kind]}`, (s) => {
    const r = pasteObject(s, c);
    if ("refused" in r) return r;
    id = r.next.id;
    return { next: r.next.scene };
  });
  if (ok && id) selected.value = id;
  return ok;
}

/** Duplicate the selection beside itself; the copy is selected. */
export function duplicateSelection(): boolean {
  const sel = selected.peek();
  const s = scene.peek();
  const o = s && sel ? findObject(s, sel) : null;
  if (!o) return false;
  let id: string | null = null;
  const ok = editScene(`Duplicate ${o.obj.name}`, (x) => {
    const r = duplicateObject(x, o.obj.id);
    if ("refused" in r) return r;
    id = r.next.id;
    return { next: r.next.scene };
  });
  if (ok && id) selected.value = id;
  return ok;
}

/** Delete object `id` (default: the selection). */
export function deleteSelected(id = selected.peek()): boolean {
  const s = scene.peek();
  const o = s && id ? findObject(s, id) : null;
  if (!o) return false;
  const ok = editScene(`Delete ${o.obj.name}`, (x) => deleteObject(x, o.obj.id));
  if (ok) {
    if (selected.peek() === o.obj.id) selected.value = null;
    if (tools.peek().pathEdit === o.obj.id) tools.value = INITIAL_TOOLS;
  }
  return ok;
}

/** Esc in the Scene view. */
export function escapeKey(): void {
  renaming.value = null;
  const r = escapeTool(tools.peek());
  tools.value = r.state;
  if (r.deselect) selected.value = null;
}

// --- camera ----------------------------------------------------------------------------------------------------------

let measured = false;

/**
 * The Scene view measured its viewport. The first measure frames the open scene (it was framed for the default size);
 * later ones keep the view, whatever the size (ADR 0557: a viewport of exactly the default size reframed on every resize).
 */
export function setViewportSize(size: Size): void {
  const first = !measured;
  measured = true;
  viewportSize.value = size;
  if (first) fit();
}

/** Frame the open scene. */
export function fit(): void {
  const s = scene.peek();
  // At least 60 m across: a new scene (one listener) opens framed like a scene, not zoomed onto the listener.
  const b = s ? boundsOf([...framePoints(s), ...baseFramePoints(baseImport.peek())], 60) : null;
  view.value = b ? fitView(b, viewportSize.peek()) : DEFAULT_VIEW;
}

