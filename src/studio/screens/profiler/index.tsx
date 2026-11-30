// The Profiler screen's panels (ADR 0348 "The Profiler screen", ADR 0341 "The shell", ADR 0557; the prototype's layout):
// Captures (left), the Timeline (the fixed panel, which also starts what the screen does while it shows), At cursor and
// Voice (right), Messages, Why it played and Plugins (bottom). The state is the screen's store (`profilerScreen.ts`),
// what the panels read besides it `profilerReaders.ts`, what the screen does while it shows `profilerShown.tsx`; the
// views are the panel files.
import type { StudioPanel } from "../../shell/studioPanels";
import { CapturesPanel } from "./ProfilerCapturesPanel";
import { CursorPanel, MessagesPanel, PluginsPanel, VoicePanel, WhyPanel } from "./ProfilerDetailPanels";
import { TimelinePanel } from "./ProfilerTimelinePanel";
import "./profiler.css";

/** The screen's panels, in the prototype's places. */
export const PROFILER_PANELS: readonly StudioPanel[] = [
  { id: "profiler-captures", title: "Captures", dock: "left", view: () => <CapturesPanel /> },
  { id: "profiler-timeline", title: "Timeline", dock: "fill", fixed: true, view: () => <TimelinePanel /> },
  { id: "profiler-cursor", title: "At cursor", dock: "right", view: () => <CursorPanel /> },
  { id: "profiler-voice", title: "Voice", dock: "right", view: () => <VoicePanel /> },
  // Spec §4.6.1: Why it played sits below, with Messages, so Voice and Why show together (the right dock keeps At cursor
  // and Voice, whose tabs fit it).
  { id: "profiler-messages", title: "Messages", dock: "bottom", view: () => <MessagesPanel /> },
  { id: "profiler-why", title: "Why it played", dock: "bottom", view: () => <WhyPanel /> },
  { id: "profiler-plugins", title: "Plugins", dock: "bottom", view: () => <PluginsPanel /> },
];
