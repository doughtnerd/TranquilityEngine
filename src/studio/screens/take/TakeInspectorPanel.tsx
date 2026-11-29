// The Take screen's Inspector (ADR 0348, 0408, 0411, 0530): a selected instance (its playlist's cards, emitter and
// authored-versus-live parameters), a selected note, or the take at the playhead; while a build is connected, the live
// take's newest moment. A view over the store, the replay and the models (`takeInspectorModel.ts`, `takeReaders.ts`).
import { useMemo } from "preact/hooks";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { takeOnShow, type LiveTake } from "../../runtime/buildSession";
import { replayStore } from "../../shell/replay";
import { editNote, moveNote, setRegionSpan } from "./notesEdits";
import { InstanceDetails, NoteDetails, PlayheadValues } from "./TakeInspector";
import { deleteSelectedNote, notesOf, selectInstance } from "./takeActions";
import { globalValuesAt, instanceParametersAt, parameterRows, playheadSummary, recordedOn, valuesAt } from "./takeInspectorModel";
import { trackCards } from "./takeReaders";
import { openSource, takeScreen } from "./takeScreen";
import { findInstance, takeTimeline } from "./takeTimeline";

export function InspectorPanel() {
  // ADR 0411: while a build is connected the Take screen is live; the Inspector shows its take at the newest moment.
  const show = takeOnShow.value;
  if (show.kind === "live") return <LiveInspector live={show.take} />;
  return <ReplayInspector />;
}

/** The live take's newest moment: the latest picture of the game, what sounds now, and the game's values. */
function LiveInspector(props: { readonly live: LiveTake | null }) {
  const store = takeScreen();
  const take = props.live?.take ?? null;
  const timeline = useMemo(() => (take ? takeTimeline(take, () => null) : null), [take]);
  if (!take || !timeline) {
    return (
      <Panel bodyClass="tk-panel-body">
        <EmptyState compact title="No take recording" body="Press Record session in the player bar (or F10 in the game). The game's picture and what sounds show here as it records." />
      </Panel>
    );
  }
  const t = take.duration;
  return (
    <Panel bodyClass="tk-panel-body">
      <PlayheadValues
        open
        time={t}
        picture={take.frames.at(-1) ?? null}
        values={globalValuesAt(timeline, t)}
        track={null}
        summary={playheadSummary(timeline, take.meta, t)}
        recorded={recordedOn(take.meta)}
        hovered={store.hovered.value}
        onHover={(p) => (store.hovered.value = p)}
        onOpenSource={openSource}
      />
    </Panel>
  );
}

function ReplayInspector() {
  const store = takeScreen();
  const open = replayStore().open.value;
  const timeline = store.timeline.value;
  const sel = store.selected.value;
  const t = open?.replay.time.value ?? 0;
  void open?.replay.instances.value; // the live instances change as the take replays
  const hover = { hovered: store.hovered.value, onHover: (p: string | null) => (store.hovered.value = p) };
  let body;
  if (open && timeline && sel?.kind === "instance") {
    const i = findInstance(timeline, sel.key);
    if (i) {
      const live = open.replay.instance(i.instance);
      const sounding = !!live && Math.abs(live.started - i.start) < 1e-6 && !!live.handle?.playing;
      const handle = sounding ? live!.handle : null;
      const rows = parameterRows(instanceParametersAt(open.take, i, t), handle?.getParameter ? (n) => handle.getParameter!(n) : null);
      const track = trackCards(i.path, valuesAt(open.take, timeline, t, i));
      body = (
        <InstanceDetails
          instance={i}
          kind={track.kind}
          cards={track.cards}
          emitterName={i.emitter === null ? null : (open.take.meta.emitters[i.emitter] ?? null)}
          emitterPose={i.emitter === null ? null : open.replay.poseAt(i.emitter, t)}
          rows={rows}
          live={sounding}
          {...hover}
          onOpenSource={() => openSource(i.path)}
        />
      );
    }
  } else if (open && sel?.kind === "note") {
    const notes = notesOf();
    const marker = notes.markers.find((m) => m.id === sel.id);
    const region = notes.regions.find((r) => r.id === sel.id);
    const doc = store.notes.value;
    const d = open.take.duration;
    if (marker || region)
      body = (
        <NoteDetails
          note={marker ? { kind: "marker", ...marker } : { kind: "region", ...region! }}
          writable={!!doc && !doc.readOnly}
          onText={(text) => store.commitNotes(editNote(notesOf(), sel.id, { text }))}
          onColour={(color) => store.commitNotes(editNote(notesOf(), sel.id, { color }))}
          onTime={(at) => store.commitNotes(moveNote(notesOf(), sel.id, at, d))}
          onSpan={(from, to) => store.commitNotes(setRegionSpan(notesOf(), sel.id, from, to, d))}
          onDelete={deleteSelectedNote}
          onGoTo={() => open.replay.seek(marker ? marker.at : region!.from)}
        />
      );
  }
  // The picture and the take at the playhead stay in view under a selected instance or note.
  const playhead = (below: boolean, track: Parameters<typeof PlayheadValues>[0]["track"]) => (
    <PlayheadValues
      open={!!timeline}
      below={below}
      time={t}
      picture={open?.take.frameAt(t) ?? open?.take.frames[0] ?? null}
      values={timeline ? globalValuesAt(timeline, t) : []}
      track={track}
      summary={open && timeline ? playheadSummary(timeline, open.take.meta, t) : null}
      recorded={below ? null : open ? recordedOn(open.take.meta) : null}
      {...hover}
      onOpenSource={openSource}
      onSelectInstance={(key) => selectInstance(key)}
      onSeek={(at) => open?.replay.seek(at)}
    />
  );
  if (body) body = (
    <>
      {body}
      {playhead(true, null)}
    </>
  );
  else {
    const focus = timeline ? (timeline.lanes.find((l) => l.path === store.focusPath.value) ?? timeline.lanes[0] ?? null) : null;
    const track = open && timeline && focus ? { path: focus.path, ...trackCards(focus.path, valuesAt(open.take, timeline, t, null)) } : null;
    body = playhead(false, track && track.kind ? track : null);
  }
  return <Panel bodyClass="tk-panel-body">{body}</Panel>;
}
