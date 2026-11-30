// The Scene view's host over the Spatial screen's state and actions (ADR 0347, 0557): what `SceneView` reads and calls,
// built from `spatialScreen.ts`, `spatialAudition.ts` and `soundActions.ts`, so the view takes one object.
import { ownedAttenuation, whyNotEditAttenuation } from "./attenuationModel";
import type { SceneHost } from "./sceneHost";
import { editAttenuation, ownerOf } from "./soundActions";
import { listenHere, mute, playAllFrom, silenced, solo } from "./spatialAudition";
import {
  audition, baseImport, deleteSelected, editScene, endDrag, fit, hover, mix, motion, openPath, placeAt, playing, readOnly, renaming, scene, selected, setViewportSize, sideView, slab, tools, view, voices,
} from "./spatialScreen";

/** The project's Listening settings (audio.json): HRTF for the nearest N, the ambisonic bed distance. */
function listeningSettings(): { hrtf: number; bedBeyond: number | null } | undefined {
  const m = mix.value;
  return m ? { hrtf: m.settings.voices.hrtf, bedBeyond: m.settings.bedBeyond } : undefined;
}

/** The Scene view's host while a scene is open, else null. Reads the screen's signals (call it while rendering). */
export function sceneHost(): SceneHost | null {
  const s = scene.value;
  const path = openPath.value;
  if (!s || !path) return null;
  return {
    scene: s,
    base: baseImport.value,
    path,
    readOnly: readOnly.value,
    selected: selected.value,
    select: (id) => (selected.value = id),
    tools: tools.value,
    setTools: (t) => (tools.value = t),
    view: view.value,
    setView: (v) => (view.value = v),
    setSize: setViewportSize,
    fit,
    slab: slab.value,
    setSlab: (x) => (slab.value = x),
    sideView: sideView.value,
    setSideView: (on) => (sideView.value = on),
    hover: hover.value,
    setHover: (id) => (hover.value = id),
    renaming: renaming.value,
    setRenaming: (id) => (renaming.value = id),
    playing: playing.value,
    voices: voices.value,
    motion: motion.value,
    silenced: (id) => silenced(id),
    solo: audition.value.solo,
    edit: editScene,
    endDrag,
    place: placeAt,
    remove: (id) => void deleteSelected(id),
    soloToggle: solo,
    muteToggle: mute,
    editAttenuation: (id) => editAttenuation(id),
    whyNotEditAttenuation: (id) => {
      const owner = ownerOf(id);
      return owner ? whyNotEditAttenuation(owner) : "Only an emitter has attenuation";
    },
    playAll: playAllFrom,
    listenHere,
    listening: listeningSettings(),
    attenuationRange: (id) => {
      const owner = ownerOf(id);
      const a = owner ? ownedAttenuation(owner) : null;
      return a ? { min: a.minDistance, max: a.maxDistance } : null;
    },
  };
}
