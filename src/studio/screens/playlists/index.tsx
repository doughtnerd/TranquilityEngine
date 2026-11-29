// The Playlists screen's panels (ADR 0343, 0341 "The shell", 0349, 0517; the prototype's layout): Playlists (the tree)
// and Library on the left, the Playlist panel in the middle (fixed), the Inspector on the right over Plays now and
// Voices, Parameters (a wide view; they're in the Inspector too), History and Global parameters (the Mixer's panel over
// `audio.json`) on demand. Each panel is a view over the screen's state (`playlistsScreen.ts`) and actions
// (`playlistFiles.ts`, `playlistAudition.ts`, `entryActions.ts`, `treeActions.ts`).
import type { StudioPanel } from "../../shell/studioPanels";
import { historyPanel } from "../placeholder";
import { renameTestValue } from "../mixer/globalParametersHost";
import { globalParametersPanel } from "../mixer/globalParametersPanels";
import { NewGlobalParameterHost } from "../mixer/newGlobalParameter";
import { EditorPanel } from "./EditorPanel";
import { InspectorPanel, ParametersPanel } from "./InspectorPanel";
import { PlaysNowPanel, VoicesLogPanel } from "./LivePanels";
import { testValues } from "./playlistsScreen";
import { LibraryPanel, TreePanel } from "./SidePanels";
import "./playlists.css";

/** The screen's panels, in the prototype's places (the right column: Inspector over Plays now | Voices). */
export const PLAYLISTS_PANELS: readonly StudioPanel[] = [
  { id: "playlists-library", title: "Playlists", dock: "left", view: () => <TreePanel /> },
  { id: "playlists-samples", title: "Library", dock: "left", view: () => <LibraryPanel /> },
  // The New parameter dialog ("+ New parameter…" in this screen's parameter selects) renders into the body from here.
  { id: "playlists-editor", title: "Playlist", dock: "fill", fixed: true, view: () => <><EditorPanel /><NewGlobalParameterHost /></> },
  { id: "playlists-inspector", title: "Inspector", dock: "right", view: () => <InspectorPanel /> },
  { id: "playlists-voices", title: "Plays now", dock: "right", view: () => <PlaysNowPanel /> },
  { id: "playlists-voice-log", title: "Voices", dock: "right", view: () => <VoicesLogPanel /> },
  // Parameters live in the Inspector (spec 4.2.7); a wide view of them is on demand.
  { id: "playlists-parameters", title: "Parameters", dock: "bottom", onDemand: true, view: () => <ParametersPanel /> },
  globalParametersPanel({ id: "playlists-global-parameters", dock: "right", onDemand: true, renamed: (from, to) => void (testValues.value = renameTestValue(testValues.peek(), from, to)) }),
  historyPanel("playlists"),
];
