// The Take screen's fixed panel (ADR 0348, 0408, 0530): the toolbar, the open take's timeline (or why there is none), and
// while a build is connected the take recording on it. It also starts what the screen does while it shows
// (`takeScreenShown.tsx`). A view: it renders the store and the replay and calls `takeActions.ts`.
import { useEffect, useMemo, useRef } from "preact/hooks";
import { emptyTakeNotes } from "../../../engine/audio/take/notes";
import { currentProject } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { Icon } from "../../components/Icon";
import { HeatmapToggle, heatmapOn } from "../../components/heatmapToggle";
import { takeOnShow, type LiveTake } from "../../runtime/buildSession";
import { replayStore } from "../../shell/replay";
import { openRoute } from "../../shell/studioServices";
import { importInto } from "../profiler/runFileActions";
import { moveNote } from "./notesEdits";
import { addMarkerAt, addRegionAtPlayhead, notesOf, openInstance, selectInstance } from "./takeActions";
import { takeEmptyCopy, takeFiles } from "./takeFiles";
import { laneWords } from "./takeReaders";
import { takeFileKind, takeScreen } from "./takeScreen";
import { showTakeScreen } from "./takeScreenShown";
import { findInstance, pathTitle, takeTimeline } from "./takeTimeline";
import { TakeTimelineView } from "./TakeTimelineView";

export function TimelinePanel() {
  useEffect(showTakeScreen, []);
  const store = takeScreen();
  const importPick = useRef<HTMLInputElement>(null);
  const s = store.state.value;
  const open = replayStore().open.value;
  const timeline = store.timeline.value;
  const doc = store.notes.value;
  const sel = store.selected.value;
  const instance = sel?.kind === "instance" && timeline ? findInstance(timeline, sel.key) : null;
  const writable = !!doc && !doc.readOnly;
  const words = laneWords(timeline);
  const toolbar = open ? (
    <div class="tk-toolbar">
      <strong class="tk-toolbar-title" title={instance ? instance.path : "Scrub to audition the whole mix · click an instance to inspect it"}>
        {instance ? pathTitle(instance.path) : open.title}
      </strong>
      <span class="tk-toolbar-gap" />
      <button type="button" class="tk-icon-btn" disabled={!writable} aria-label="Add marker" title="Add a note marker at the playhead (M)" onClick={() => addMarkerAt(open.replay.time.peek())}>
        <Icon name="marker" size={14} />
      </button>
      <button type="button" class="tk-icon-btn" disabled={!writable} aria-label="Add region" title="Add a note region from the playhead" onClick={addRegionAtPlayhead}>
        <Icon name="region" size={14} />
      </button>
      <HeatmapToggle class="tk-icon-btn" />
      <button type="button" class="tk-icon-btn" aria-label="Show profile" title="Show profile: the engine's profile this take recorded in the game, on the Profiler at the playhead" onClick={() => store.showProfile()}>
        <Icon name="profiler" size={14} />
      </button>
    </div>
  ) : undefined;
  let body;
  // ADR 0408: while a game build is connected the Take screen is live: the take recording on the build grows here, and
  // between recordings the last one shows; saved recordings open once it disconnects.
  const show = takeOnShow.value;
  if (show.kind === "live") {
    const live = show.take;
    body = live ? (
      <LiveTakeView live={live} />
    ) : (
      <EmptyState
        title={`Live from ${show.build}`}
        icon={<Icon name="take" size={28} />}
        body={<p>Press Record session in the player bar (or F10 in the game) to record a take. It shows here as it records.</p>}
      />
    );
    return (
      <Panel toolbar={live ? <div class="tk-toolbar"><strong class="tk-toolbar-title">{live.state === "recording" ? `● Recording on ${show.build}` : `Last take from ${show.build}`}</strong><span class="tk-toolbar-gap" /><HeatmapToggle class="tk-icon-btn" /></div> : undefined} bodyClass="tk-panel-body tk-timeline-body">
        {body}
      </Panel>
    );
  }
  if (s.kind === "opening") body = <p class="tk-note" role="status">Opening {s.path}…</p>;
  else if (s.kind === "failed") body = <p class="tk-error" role="alert">Can't open {s.path}: {s.message}</p>;
  else if (s.kind === "noTake")
    body = (
      <EmptyState
        title="No take data in this capture"
        body={`${s.path} holds the engine's profile only, not what the game asked of audio, so there's nothing to replay. The Profiler shows it.`}
        action={{ label: "Open in Profiler", run: () => openRoute({ screen: "profiler", asset: s.path }) }}
      />
    );
  else if (!open || !timeline) {
    const project = currentProject.value;
    const copy = takeEmptyCopy(takeFiles(project?.files ?? []).length > 0);
    const canImport = !!project?.canSave && !!project.fileSystem;
    body = (
      <EmptyState
        title={copy.title}
        icon={<Icon name="take" size={28} />}
        body={<p>{copy.line}</p>}
        action={{ label: "Open take file…", title: canImport ? "Copy a .sporesample into the project's recordings folder and open it" : "This project is read-only", disabled: !canImport, run: () => importPick.current?.click() }}
      >
        <input
          ref={importPick}
          type="file"
          accept=".sporesample"
          hidden
          aria-label="Take file to open"
          onChange={(e) => {
            const input = e.currentTarget as HTMLInputElement;
            const chosen = [...(input.files ?? [])];
            input.value = "";
            if (chosen.length) void importInto(takeFileKind, chosen, store.folder.peek());
          }}
        />
      </EmptyState>
    );
  } else
    body = (
      <>
        {open.replay.note.value && <p class="tk-hint" role="status">{open.replay.note.value}</p>}
        <TakeTimelineView
          timeline={timeline}
          heatmap={heatmapOn.value}
          name={open.title}
          viewKey={open.path}
          onPicture={(t) => {
            // A picture shows the game at its moment: the Inspector's playhead view (not a selected instance) shows it large.
            open.replay.seek(t);
            store.selected.value = null;
          }}
          time={open.replay.time.value}
          playing={open.replay.playing.value}
          selected={sel}
          notes={notesOf()}
          notesWritable={writable}
          plays={words.plays}
          drives={words.drives}
          muted={open.replay.muted.value}
          soloed={open.replay.soloed.value}
          onMute={(path, on) => open.replay.setMuted(path, on)}
          onSolo={(path, on) => open.replay.setSoloed(path, on)}
          hovered={store.hovered.value}
          onHover={(p) => (store.hovered.value = p)}
          onSeek={(t) => open.replay.seek(t)}
          onSelectInstance={(key) => selectInstance(key, timeline)}
          onOpenInstance={(key) => openInstance(timeline, key)}
          onSelectNote={(id) => (store.selected.value = { kind: "note", id })}
          onMoveNote={(id, at, done) => store.commitNotes(moveNote(notesOf(), id, at, timeline.duration), { coalesce: !done })}
          onAddMarker={addMarkerAt}
        />
      </>
    );
  return (
    <Panel toolbar={toolbar} bodyClass="tk-panel-body tk-timeline-body">
      {body}
    </Panel>
  );
}

const NO_NOTES = emptyTakeNotes();
const NONE: ReadonlySet<string> = new Set();

/**
 * ADR 0408: the take recording on the connected build, as it grows (the build session's live take): the timeline with its playhead at the
 * newest moment, read-only (no replay, no notes). Instances can still be selected for the Inspector.
 */
function LiveTakeView(props: { readonly live: LiveTake }) {
  const take = props.live.take;
  const timeline = useMemo(() => takeTimeline(take, () => null), [take]);
  const store = takeScreen();
  return (
    <TakeTimelineView
      timeline={timeline}
      heatmap={heatmapOn.value}
      name={props.live.state === "recording" ? "Recording…" : "Last take"}
      time={take.duration}
      playing={props.live.state === "recording"}
      selected={store.selected.value}
      notes={NO_NOTES}
      notesWritable={false}
      muted={NONE}
      soloed={NONE}
      hovered={store.hovered.value}
      onHover={(p) => (store.hovered.value = p)}
      onSeek={() => {}}
      onSelectInstance={(key) => selectInstance(key)}
      onOpenInstance={(key) => openInstance(timeline, key)}
      onSelectNote={() => {}}
      onMoveNote={() => {}}
      onAddMarker={() => {}}
    />
  );
}
