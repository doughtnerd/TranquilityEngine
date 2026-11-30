// What the Spatial screen does while it shows (ADR 0347, 0557; as `take/takeScreenShown.tsx`): following the route, the
// Scene view's keys, Space to play, and the player bar's slots (Play scene / Stop, "plays the scene from the active
// listener"). Stopping it stops the audition.
import { effect } from "@preact/signals";
import { TransportButton } from "../../components/PlayerBar";
import { whyNotPlayable } from "../../runtime/studioAudioHost";
import { audioHost, keymap, setPlayerSlots, studioRouter } from "../../shell/studioServices";
import { followRoute } from "./sceneFiles";
import { SCENE_KEYS, type SceneAction } from "./sceneKeys";
import { ensureSceneKind } from "./sceneKind";
import { sceneName } from "./sceneTree";
import { auditionStatus, stopAudition, togglePlay } from "./spatialAudition";
import { copySelection, deleteSelected, duplicateSelection, escapeKey, fit, openPath, pasteClipboard, playing, readOnly, scene, view, viewportSize } from "./spatialScreen";
import { viewKey } from "./viewTransform";

/** A Scene view key's action on the open scene; false leaves the key to the page. */
function runSceneAction(a: SceneAction): boolean | void {
  if (!scene.peek()) return false;
  switch (a.kind) {
    case "copy":
      return copySelection();
    case "paste":
      return !readOnly.peek() && pasteClipboard();
    case "duplicate":
      return !readOnly.peek() && duplicateSelection();
    case "delete":
      return !readOnly.peek() && deleteSelected();
    case "view":
      view.value = viewKey(view.peek(), viewportSize.peek(), a.key, a.big);
      return;
    case "reset":
      return fit();
    case "escape":
      return escapeKey();
  }
}

/** Start what the screen does while it shows; returns what stops it. */
export function showSpatialScreen(): () => void {
  ensureSceneKind();
  const stops = [
    followRoute(studioRouter().route),
    ...SCENE_KEYS.map((k) => keymap.register({ id: k.id, keys: k.keys, label: k.label, group: "Scene view", scope: { panel: "spatial-scene" }, run: () => runSceneAction(k.action) })),
    // In the Scene view, holding Space pans with the pointer (the viewport follows the key itself); elsewhere it plays.
    keymap.register({ id: "spatial.spacePan", keys: ["Space"], label: "Hold and drag to pan", group: "Scene view", scope: { panel: "spatial-scene" }, run: () => true }),
    keymap.register({ id: "spatial.play", keys: ["Space"], label: "Play / stop the scene", scope: { screen: "spatial" }, run: () => (scene.peek() ? togglePlay() : false) }),
    effect(() => {
      const s = scene.value;
      const path = openPath.value;
      const on = playing.value;
      const blocked = whyNotPlayable(audioHost().state.value);
      if (!s || !path) return setPlayerSlots("spatial", null);
      setPlayerSlots("spatial", {
        nowPlaying: { art: "3D", title: sceneName(path), subtitle: "Test scene · plays the scene from the active listener" },
        transport: (
          <TransportButton icon={on ? "stop" : "play"} label={on ? "Stop" : "Play scene"} title={blocked ?? (on ? "Stop (Space)" : "Play the scene from the active listener (Space)")} primary disabled={!on && !!blocked} onClick={togglePlay} />
        ),
        status: auditionStatus() ?? (blocked ? undefined : "Plays the scene from the active listener"),
      });
    }),
  ];
  return () => {
    for (const stop of stops) stop();
    stopAudition();
    setPlayerSlots("spatial", null);
  };
}
