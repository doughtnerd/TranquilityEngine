// The Dialogue screen (ADR 0354 §9, 0355 §7, 0357 §6, 0530; Wwise's Voice Profiler and dialogue events, FMOD's audio
// tables): the fixed panel with the Lines, Languages, Report and Events tabs, the Line inspector (right) and History.
// Every edit is a labelled step of its file's asset document — line tables, string tables, translations, dialogue files,
// `audio.json` and `project.json` (languages, only while no editor holds the project) — and sidecars through the Samples
// screen's sessions; the panels carry `data-asset-document` so Ctrl+Z and the History panel act on the document in
// focus. Auditions play the line's file on the table's bus through the Studio's audio host; the test bench decides with
// the engine's pure `decide` over a seeded generator. The screen is `dialogueScreen.ts`, the actions `*Actions.ts` and
// `dialogueAudition.ts`, the views `DialoguePanels.tsx` and the tab files.
import type { StudioPanel } from "../../shell/studioPanels";
import { historyPanel } from "../placeholder";
import { InspectorPanel, MainPanel } from "./DialoguePanels";
import "../samples/samples.css";
import "./dialogue.css";

export const DIALOGUE_PANELS: readonly StudioPanel[] = [
  { id: "dialogue-main", title: "Dialogue", dock: "fill", fixed: true, view: () => <MainPanel /> },
  { id: "dialogue-inspector", title: "Line", dock: "right", view: () => <InspectorPanel /> },
  historyPanel("dialogue"),
];
