// What the Spatial screen's emitters play (ADR 0347, 0362, 0526): the sound picker's items, who owns an emitter's
// attenuation, "Make it 3D", "Edit attenuation…" (one step per Apply on the owning playlist or preset), the rolloff
// presets, and the Scene settings' occlusion curves (on `audio.json` or the scene file).
import { openAssetDocument, readAsset, type AssetDocument } from "../../../editor/assetDocuments";
import { createAsset } from "../../../editor/assetKindHost";
import { currentProject, docVersion, status } from "../../../editor/state";
import { openCurveEditorDialog } from "../../../editor/widgets/curves/openCurveEditorDialog";
import { applyEdit } from "../../../editor/sdk/editResult";
import { ATTENUATION_FORMAT, type Attenuation, type AttenuationAsset } from "../../../engine/audio/attenuation/types";
import type { PlaylistAsset } from "../../../engine/audio/playlist/types";
import { isSamplePath } from "../../../engine/audio/audioFiles";
import type { SoundItem } from "../../components/soundPickerModel";
import { playlistBadge, sampleBadge } from "../../components/typeBadgeModel";
import { openRoute } from "../../shell/studioServices";
import { setSpatial } from "../playlists/playlistEdits";
import { attenuationDialog, attenuationFromResult, attenuationOwner, NEW_SPATIAL, newAttenuation, occlusionOn, presetNameFor, PRESET_FOLDER, whyNotEditAttenuation, type AttenuationOwner } from "./attenuationModel";
import { effectiveOcclusionCurves, OCCLUSION_CONTEXT, OCCLUSION_TARGET, occlusionDialog, occlusionFromResult, setProjectOcclusionCurves, setSceneOcclusionCurves } from "./occlusionCurvesModel";
import { activeListener, findObject, positionOf, type EditResult } from "./sceneEdits";
import { attenuationChoice, editMix, editScene, mix, scene, voices } from "./spatialScreen";

const writable = () => !!currentProject.peek()?.canSave;

/** A playlist file's value, or null. Tracks. */
export function loadPlaylist(path: string): PlaylistAsset | null {
  const p = currentProject.value;
  void docVersion.value;
  if (!p || !p.files.includes(path)) return null;
  try {
    return readAsset<PlaylistAsset>(p, path, "playlist").value;
  } catch {
    return null;
  }
}

/** An attenuation preset's value, or null. Tracks. */
export function loadPreset(path: string): Attenuation | null {
  const p = currentProject.value;
  void docVersion.value;
  if (!p || !p.files.includes(path)) return null;
  try {
    return readAsset<AttenuationAsset>(p, path, "attenuation").value;
  } catch {
    return null;
  }
}

/** The sounds the picker offers: playlists (with their type badge) and samples. */
export function soundItems(): SoundItem[] {
  const files = currentProject.peek()?.files ?? [];
  const out: SoundItem[] = [];
  for (const f of files) {
    if (f.toLowerCase().endsWith(".playlist.json")) {
      const p = loadPlaylist(f);
      out.push({ path: f, kind: "playlist", badge: p ? playlistBadge(p.type, p.blend?.axes.length === 2 ? 2 : 1).code : "QUE" });
    } else if (isSamplePath(f)) out.push({ path: f, kind: "sample", badge: sampleBadge().code });
  }
  return out;
}

// --- attenuation -----------------------------------------------------------------------------------------------------

/** Who owns emitter `id`'s attenuation. */
export function ownerOf(id: string): AttenuationOwner | null {
  const s = scene.value;
  const o = s ? findObject(s, id) : null;
  if (!o || o.kind !== "emitter") return null;
  return attenuationOwner(o.obj.sound, loadPlaylist, loadPreset);
}

/** Whether emitter `id`'s sound is traced for occlusion (false: its playlist's spatial block turns it off). */
export function occlusionOnFor(id: string): boolean {
  const s = scene.value;
  const o = s ? findObject(s, id) : null;
  return !o || o.kind !== "emitter" || occlusionOn(o.obj.sound, loadPlaylist);
}

/**
 * "Make it 3D" (J9.2): give the flat playlist emitter `id` plays a spatial block (`NEW_SPATIAL`), one step on the
 * playlist, so it is heard in place and Edit attenuation… opens. False when it isn't a flat playlist or can't change.
 */
export function makeSpatial(id: string): boolean {
  const owner = ownerOf(id);
  if (owner?.kind !== "flat") return false;
  const doc = playlistDoc(owner.playlist);
  if (!doc) return false;
  const name = owner.playlist.slice(owner.playlist.lastIndexOf("/") + 1);
  if (!writable() || doc.readOnly) {
    status.value = { kind: "info", text: `Can't make ${name} 3D: the project is read-only.` };
    return false;
  }
  const before = doc.value.peek();
  return applyEdit(setSpatial(before, { ...NEW_SPATIAL }) as EditResult<PlaylistAsset>, "Make it 3D", (next) => doc.edit(next, { label: "Make it 3D" }), before);
}

/** The emitter's distance from the active listener now (the readout's, else from the plan). */
function distanceNow(id: string): number | undefined {
  const row = voices.peek().find((r) => r.id === id);
  if (row?.distance != null) return row.distance;
  const s = scene.peek();
  const o = s ? findObject(s, id) : null;
  const p = o ? positionOf(o) : null;
  if (!s || !p) return undefined;
  const l = activeListener(s).position;
  return Math.hypot(p.x - l.x, p.y - l.y, p.z - l.z);
}

const playlistDoc = (path: string): AssetDocument<PlaylistAsset> | null => {
  const p = currentProject.peek();
  return p ? openAssetDocument<PlaylistAsset>(p, path, "playlist") : null;
};
const presetDoc = (path: string): AssetDocument<AttenuationAsset> | null => {
  const p = currentProject.peek();
  return p ? openAssetDocument<AttenuationAsset>(p, path, "attenuation") : null;
};

/** Set a playlist's attenuation (a preset path or an inline object) as one step on the playlist. */
function setPlaylistAttenuation(playlist: string, attenuation: string | Attenuation, label: string): boolean {
  const doc = playlistDoc(playlist);
  if (!doc) return false;
  const before = doc.value.peek();
  return applyEdit(setSpatial(before, { attenuation }) as EditResult<PlaylistAsset>, label, (next) => doc.edit(next, { label }), before);
}

/** "Edit attenuation…": the curve editor on the owner's attenuation; one step per Apply on the owning document. */
export function editAttenuation(id: string, doc: Document = document): void {
  const owner = ownerOf(id);
  if (!owner) return;
  const s = scene.peek();
  const name = s ? (findObject(s, id)?.obj.name ?? "") : "";
  const open = (att: Attenuation, target: string, apply: (next: Attenuation) => void) => {
    openCurveEditorDialog(doc, {
      ...attenuationDialog(att, distanceNow(id)),
      target,
      // "Distance curves · footstep · Campfire · Attenuation · metres from the listening player" (the prototype's title).
      context: `${name ? `${name} · ` : ""}Attenuation · metres from the listening player`,
      onCancel: () => {},
      onApply: (result) => apply(attenuationFromResult(att, result)),
    });
  };
  const fileName = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.(playlist|attenuation)\.json$/i, "");
  if (owner.kind === "preset" && owner.attenuation) {
    const preset = owner.preset;
    open(owner.attenuation, fileName(preset), (next) => {
      const d = presetDoc(preset);
      if (!d) return;
      if (!writable() || d.readOnly) return void (status.value = { kind: "info", text: `Can't change ${fileName(preset)}: the project is read-only.` });
      d.edit({ format: ATTENUATION_FORMAT, ...next }, { label: "Edit attenuation" });
    });
  } else if (owner.kind === "inline") {
    open(owner.attenuation, fileName(owner.playlist), (next) => void setPlaylistAttenuation(owner.playlist, next, "Edit attenuation"));
  } else if (owner.kind === "none") {
    attenuationChoice.value = { emitter: id, playlist: owner.playlist };
  } else {
    status.value = { kind: "info", text: `Can't edit attenuation: ${whyNotEditAttenuation(owner) ?? "there's none to edit"}.` };
  }
}

/** The choice for a playlist without attenuation: a new shared preset it names, or inline curves; then the editor opens. */
export async function chooseAttenuation(how: "preset" | "inline", doc: Document = document): Promise<void> {
  const c = attenuationChoice.peek();
  attenuationChoice.value = null;
  if (!c) return;
  const value = newAttenuation();
  if (how === "inline") {
    if (setPlaylistAttenuation(c.playlist, value, "Inline attenuation")) editAttenuation(c.emitter, doc);
    return;
  }
  const folders = currentProject.peek()?.folders ?? [];
  const path = await createAsset<AttenuationAsset>("attenuation", { folder: folders.includes(PRESET_FOLDER) ? PRESET_FOLDER : undefined, name: presetNameFor(c.playlist), value: { format: ATTENUATION_FORMAT, ...value } });
  if (path && setPlaylistAttenuation(c.playlist, path, "Use attenuation preset")) editAttenuation(c.emitter, doc);
}

/** Apply a rolloff preset (the format's) to the owner's volume curve: one step on the owner. */
export function applyRolloff(id: string, next: (a: Attenuation) => Attenuation): void {
  const owner = ownerOf(id);
  if (!owner) return;
  if (owner.kind === "preset" && owner.attenuation) {
    const d = presetDoc(owner.preset);
    if (d && !d.readOnly) d.edit({ format: ATTENUATION_FORMAT, ...next(owner.attenuation) }, { label: "Attenuation preset" });
  } else if (owner.kind === "inline") setPlaylistAttenuation(owner.playlist, next(owner.attenuation), "Attenuation preset");
}

/** Open a playlist on the Playlists screen. */
export const openPlaylist = (path: string): void => openRoute({ screen: "playlists", asset: path });

// --- occlusion curves (ADR 0362 item 6) -------------------------------------------------------------------------------

/**
 * The Scene settings' Curves chip: the Curves window in its Occlusion mode on the curves the open scene hears (its own
 * when it keeps them, else the project's; none yet: a starting point). Apply writes them back where they came from, one
 * undo step on that document (`audio.json` or the scene file); a playing scene hears them at once.
 */
export function editOcclusionCurves(doc: Document = document): void {
  const s = scene.peek();
  const m = mix.peek();
  if (!m) return;
  const own = !!s?.settings?.occlusion?.curves;
  openCurveEditorDialog(doc, {
    ...occlusionDialog(effectiveOcclusionCurves(m, s)),
    target: OCCLUSION_TARGET,
    context: own ? `${OCCLUSION_CONTEXT} · this scene's own` : OCCLUSION_CONTEXT,
    onCancel: () => {},
    onApply: (result) => {
      const curves = occlusionFromResult(result);
      if (own) editScene("Occlusion curves", (sc) => setSceneOcclusionCurves(sc, curves));
      else editMix("Occlusion curves", (p) => setProjectOcclusionCurves(p, curves));
    },
  });
}

