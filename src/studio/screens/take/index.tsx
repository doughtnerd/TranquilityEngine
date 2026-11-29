// The Take screen's panels (ADR 0348 "The Take screen", ADR 0341 "The shell", ADR 0530; the prototype's Take): Takes
// and Playlists in this take (left), the Timeline (the fixed panel, which also starts what the screen does while it
// shows), the Inspector (right), the Mixer strip (bottom) and History (on demand: the notes' undo tree). The state is
// `takeScreen.ts`, the actions `takeActions.ts`, the readers `takeReaders.ts`; the views are the panel files.
import type { ComponentChildren } from "preact";
import type { StudioPanel } from "../../shell/studioPanels";
import { historyPanel } from "../placeholder";
import { InspectorPanel } from "./TakeInspectorPanel";
import { MixerPanel } from "./TakeMixerPanel";
import { takeScreen } from "./takeScreen";
import { PlaylistsPanel, TakesPanel } from "./TakeSidePanels";
import { TimelinePanel } from "./TakeTimelinePanel";
import "./take.css";

/** The open take's notes document scope: focus or a press inside makes it the active history (Undo, Redo, History). */
function DocScope(props: { children: ComponentChildren }) {
  return (
    <div class="tk-doc" data-asset-document={takeScreen().notes.value?.path}>
      {props.children}
    </div>
  );
}

const inDoc = (body: () => ComponentChildren) => () => <DocScope>{body()}</DocScope>;

/** The screen's panels, in the prototype's places. */
export const TAKE_PANELS: readonly StudioPanel[] = [
  { id: "take-list", title: "Takes", dock: "left", view: () => <TakesPanel /> },
  // "In this take": short enough that both tabs of the left dock show at its default width (the full name is too long).
  { id: "take-playlists", title: "In this take", dock: "left", view: () => <PlaylistsPanel /> },
  { id: "take-timeline", title: "Take", dock: "fill", fixed: true, view: inDoc(() => <TimelinePanel />) },
  { id: "take-inspector", title: "Inspector", dock: "right", view: inDoc(() => <InspectorPanel />) },
  { id: "take-mixer", title: "Mixer", dock: "bottom", view: () => <MixerPanel /> },
  historyPanel("take"),
];
