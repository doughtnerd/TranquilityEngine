// The Spatial screen's panels (ADR 0347, 0341 "The shell", 0349, 0557; the prototype's layout, B.4): Scenes and Outline
// on the left, the Scene view in the middle (fixed, which also starts what the screen does while it shows), the
// Inspector and Scene settings on the right, Voices at the bottom, and History on demand. The state is
// `spatialScreen.ts`, its actions `sceneFiles.ts`, `spatialAudition.ts` and `soundActions.ts`, the Scene view's host
// `spatialHost.ts`, what the screen does while it shows `spatialShown.tsx`; the views are the panel files.
import type { StudioPanel } from "../../shell/studioPanels";
import { ensureAudioProjectKind } from "../mixer/mixerDocument";
import { historyPanel } from "../placeholder";
import { ensureSceneKind } from "./sceneKind";
import { InspectorListPanel, SettingsListPanel } from "./SpatialInspectorPanels";
import { OutlineListPanel, ScenesListPanel } from "./SpatialListPanels";
import { ScenePanel, VoicesListPanel } from "./SpatialScenePanel";
import "../playlists/playlists.css";
import "./spatial.css";

// The document kinds this screen opens, registered when the page loads its screens (not inside a computed signal).
ensureSceneKind();
ensureAudioProjectKind();

/** The screen's panels, in the prototype's places. */
export const SPATIAL_PANELS: readonly StudioPanel[] = [
  { id: "spatial-scenes", title: "Scenes", dock: "left", view: () => <ScenesListPanel /> },
  { id: "spatial-outline", title: "Outline", dock: "left", view: () => <OutlineListPanel /> },
  { id: "spatial-scene", title: "Scene", dock: "fill", fixed: true, view: () => <ScenePanel /> },
  { id: "spatial-inspector", title: "Inspector", dock: "right", view: () => <InspectorListPanel /> },
  { id: "spatial-settings", title: "Scene settings", dock: "right", view: () => <SettingsListPanel /> },
  { id: "spatial-voices", title: "Voices", dock: "bottom", view: () => <VoicesListPanel /> },
  historyPanel("spatial"),
];
