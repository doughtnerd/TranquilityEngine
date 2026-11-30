// The Mixer screen's panels (ADR 0344, 0341 "The shell", 0562; the prototype's layout): Snapshots and Gain lanes (left),
// Buses (the fixed panel), the Inspector, Game parameters (test values) and Global parameters (their definitions) on the
// right, Loudness (bottom) and History on demand. They share one session over `audio.json`'s document
// (`mixerScreen.ts`), made for the open project by `mixerSessionHost.ts`.
import { useEffect } from "preact/hooks";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { Icon } from "../../components/Icon";
import type { StudioPanel } from "../../shell/studioPanels";
import { historyPanel } from "../placeholder";
import { BusesPanel } from "./BusesPanel";
import { GlobalParametersPanel } from "./GlobalParametersPanel";
import { sessionParametersHost } from "./globalParametersHost";
import { renameParameterOutside } from "./globalParametersPanels";
import { MixerInspector } from "./MixerInspector";
import type { MixerSession } from "./mixerScreen";
import { mixerSession } from "./mixerSessionHost";
import { NewGlobalParameterHost } from "./newGlobalParameter";
import { GainLanesPanel, LoudnessPanel, ParametersPanel } from "./SidePanels";
import { SnapshotsPanel } from "./SnapshotsPanel";
import { TriggerDialogHost } from "./TriggerDialog";
import "./mixer.css";

function NoProject() {
  return <EmptyState compact icon={<Icon name="mixer" size={28} />} title="No project open" body="Open a project to mix its buses, returns, VCAs and snapshots." />;
}

/** A panel's frame around `view` with the session, or the no-project state. */
const mixPanel = (id: string, title: string, dock: StudioPanel["dock"], view: (s: MixerSession) => preact.JSX.Element, extra: Partial<StudioPanel> = {}): StudioPanel => ({
  id,
  title,
  dock,
  ...extra,
  view: () => {
    const session = mixerSession();
    return <Panel bodyClass={`mx-panel-body ${id}`}>{session ? view(session) : <NoProject />}</Panel>;
  },
});

function BoardView(props: { session: MixerSession }) {
  // Leaving the screen ends a solo (monitor controls are never kept).
  useEffect(() => () => { if (props.session.soloed.peek() !== null) props.session.toggleSolo(props.session.soloed.peek()!); }, [props.session]);
  return (
    <>
      <BusesPanel session={props.session} />
      <TriggerDialogHost />
      <NewGlobalParameterHost />
    </>
  );
}

export const MIXER_PANELS: readonly StudioPanel[] = [
  mixPanel("mixer-snapshots", "Snapshots", "left", (s) => <SnapshotsPanel session={s} />),
  mixPanel("mixer-gain", "Gain lanes", "left", (s) => <GainLanesPanel session={s} />),
  mixPanel("mixer-board", "Buses", "fill", (s) => <BoardView session={s} />, { fixed: true }),
  mixPanel("mixer-inspector", "Inspector", "right", (s) => <MixerInspector session={s} />),
  mixPanel("mixer-parameters", "Game parameters", "right", (s) => <ParametersPanel session={s} />),
  mixPanel("mixer-global-parameters", "Global parameters", "right", (s) => <GlobalParametersPanel host={sessionParametersHost(s, renameParameterOutside)} />),
  mixPanel("mixer-loudness", "Loudness · Master", "bottom", (s) => <LoudnessPanel session={s} />),
  historyPanel("mixer"),
];
