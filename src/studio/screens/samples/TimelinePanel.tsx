// The Sample panel (the screen's fixed panel; the prototype's timeline, spec §4.1.5–4.1.6; ADR 0530): the toolbar row
// (`TimelineToolbar.tsx`), the changed-on-disk banner, then tracks with a 168 px header column: Markers
// (`TimelineMarkers.tsx`), the ruler with the big playhead readout, its Time display caret and the tempo button, the
// loop row and the trim row (`TimelineRanges.tsx`; they get a `LaneContext`), and the Audio lane (Waveform and/or Spectrogram with `AudioLaneOverlays.tsx`), dotted guides from every marker and loop edge,
// then the zoom group, the readout strip and the warnings (`TimelineFooter.tsx`). Everything is drawn in timeline time
// (closed gaps removed, `sampleTime.ts`); edits store source time. Drags are one coalesced step; what a drag, a key or
// a menu edits is `timelineGestures.ts`'s and `timelineMenus.ts`'s.
import { useRef, useState } from "preact/hooks";
import type { ReservedRange, SampleEdits } from "../../../engine/audio/sample/types";
import type { DetectKind } from "../../../engine/audio/sample/detect/detect";
import { timeToPx } from "../../../engine/core/timeWindow";
import { currentProject } from "../../../editor/state";
import { ContextMenu } from "../../../editor/widgets/ContextMenu";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { Icon } from "../../components/Icon";
import { TimeRuler } from "../../components/TimeRuler";
import { formatTime, type TimeContext } from "../../components/timeRulerModel";
import { useElementWidth } from "../../components/useElementWidth";
import { fitView, sampleTimeline } from "../../components/waveformModel";
import { AudioTrack, shownAudio } from "./AudioTrack";
import { InlineEdit } from "./InlineEdit";
import { onItemKey, timeAt } from "./laneInput";
import * as act from "./sampleActions";
import { detectInto } from "./sampleDetect";
import { diskChange } from "./sampleDisk";
import { isHold, sourceTime, viewTime, type SampleEdit } from "./sampleEditing";
import { fileName } from "../../../editor/projectPath";
import { lengthOf, pcmNow, pcmOf, peaksFailure, peaksOf, type SampleSession } from "./sampleSession";
import { dialog, openSession, playheadTime, razorOn, savedColours, select, selection, snapSetting, timeFormat, viewSpan } from "./samplesState";
import { editedLength, trimOf } from "./sampleTime";
import { TempoPopover, TimeDisplayCaret } from "./SampleTools";
import { playing } from "./sampleTransport";
import { estimateLabelWidth, liveSelection, MARKER_ROWS_SHOWN, markerColour, packMarkerRows, sampleWarnings, selectionSpan, shortSeconds, snapTime } from "./sampleView";
import { nearestZeroCrossing, seamJump } from "./seam";
import { Readout, Warnings, ZoomBar } from "./TimelineFooter";
import { nudgeSeconds } from "./timelineGestures";
import type { LaneContext } from "./timelineLane";
import { MarkerArea, ROW_PX } from "./TimelineMarkers";
import { loopMenu, markerMenu, renameMarker, reservedMenu, snippetMenuOf, type TimelineMenu, type TimelineMenuContext } from "./timelineMenus";
import { LoopRow, TrimRow } from "./TimelineRanges";
import { levelAt, playScopeText } from "./timelineReadout";
import { TimelineToolbar } from "./TimelineToolbar";

/** The marker area: three rows and a 4 px top pad (more rows scroll). */
const MARKER_AREA_PX = MARKER_ROWS_SHOWN * ROW_PX + 4;
const RULER_PX = 30;
const RESERVED_ROW_PX = 20;

export function TimelinePanel() {
  const session = openSession.value;
  const project = currentProject.value;
  if (!session || !project) {
    return (
      <Panel bodyClass="studio-panel-body">
        <EmptyState compact title="No sample open" icon={<Icon name="samples" size={28} />} body="Pick a sample in the Samples panel." />
      </Panel>
    );
  }
  return <Timeline session={session} />;
}

type At = { x: number; y: number };

function Timeline(props: { session: SampleSession }) {
  const { session } = props;
  const project = session.project;
  const source = session.source.value;
  const e = session.edits.value;
  const sourceMips = peaksOf(project, source);
  const length = lengthOf(project, source);
  const failed = peaksFailure(project, source);
  const lanes = useRef<HTMLDivElement>(null);
  const width = useElementWidth(lanes);
  const [menu, setMenu] = useState<(TimelineMenu & At) | null>(null);
  const [editing, setEditing] = useState<{ x: number; y: number; label: string; value: string; multiline?: boolean; keep(text: string): void } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  if (length === null) {
    return (
      <Panel bodyClass="studio-panel-body">
        <EmptyState compact title={fileName(session.path)} body={failed ? `Couldn't read the audio: ${failed}` : "Reading the audio…"} />
      </Panel>
    );
  }
  const ro = session.readOnly;
  const len = editedLength(length, e.closedGaps);
  const view = sampleTimeline.clamp(viewSpan.value ?? fitView(len), len);
  const sel = liveSelection(selection.value, e, length);
  const ctx: TimeContext = { rate: sourceMips?.rate ?? 48000, bpm: e.tempo?.bpm, meter: e.tempo?.meter };
  const fmt = timeFormat.value;
  const v = (t: number) => viewTime(e, t);
  const x = (t: number) => timeToPx(v(t), view, width);
  const timeText = (t: number) => formatTime(v(t), fmt, ctx);
  const pcm = e.snapToZero ? pcmNow(project, source) : null;
  /** A pointer's timeline time to a snapped source time. */
  const toSrc = (vt: number, zero = false) => {
    const t = sourceTime(e, snapTime(vt, snapSetting.value, ctx));
    return zero && pcm ? nearestZeroCrossing(pcm, t) : t;
  };
  const commit = (r: SampleEdit, coalesce = false) => session.commit(r, { coalesce });
  /** Detect (the Tempo and Root note popovers): the source audio, analysed on the detection worker, committed as one step. */
  const detect = async (kind: DetectKind) => detectInto(session, await pcmOf(project, session.source.peek()), kind);
  const [ta, tb] = trimOf(e, length);
  const seamPcm = pcmNow(project, source);
  const seams = new Map(seamPcm ? e.loops.filter((l) => !isHold(l)).map((l) => [l.id, seamJump(seamPcm, l.start, l.end)] as const) : []);
  const warnings = sampleWarnings(e, length, seams);
  const rows = packMarkerRows(e.markers, (t) => x(t), estimateLabelWidth);
  const rowCount = Math.max(MARKER_ROWS_SHOWN, ...[...rows.values()].map((r) => r + 1));
  const hiddenRows = Math.max(0, rowCount - MARKER_ROWS_SHOWN);
  const play = playing.value;
  const mine = play && play.path === session.path ? play : null;
  const playT = playheadTime.value;
  const disk = diskChange.value?.path === source ? diskChange.value : null;
  const audio = shownAudio(session, e, sourceMips);

  // --- menus ---------------------------------------------------------------------------------------------------------

  const menus: TimelineMenuContext = {
    edits: e,
    length,
    readOnly: ro,
    savedColours: savedColours.value,
    now: () => session.edits.peek(),
    commit: (r) => void commit(r),
    select,
    editText: (at, label, value, keep, multiline) => setEditing({ ...at, label, value, multiline, keep: (t) => (keep(t), setEditing(null)) }),
    focusRangeNote: (range: ReservedRange) => {
      select({ kind: range });
      const name = { trim: "Trim", pickup: "Pickup", tail: "Tail" }[range];
      requestAnimationFrame(() => (lanes.current?.ownerDocument ?? document).querySelector<HTMLElement>(`[aria-label="${name} note"]`)?.focus());
    },
    timeText,
    play: (s) => void act.togglePlay(s),
    zoomToSelection: () => void act.zoomToSelection(),
    addLoopHere: (t) => void act.addLoopHere(t),
    saveSnippet: (index) => (dialog.value = { kind: "snippet", index }),
    closeGap: act.closeSnippetGap,
  };
  const openMenu = (m: TimelineMenu, at: At) => setMenu({ ...m, ...at });

  // --- what the rows get (markers, loops, trim) --------------------------------------------------------------------------

  const lane: LaneContext = {
    edits: e,
    length,
    view,
    width,
    readOnly: ro,
    selection: sel,
    trim: [ta, tb],
    v,
    x,
    timeText,
    lengthText: (seconds) => formatTime(seconds, fmt, ctx),
    lane: () => lanes.current!,
    laneTime: (ev) => timeAt(ev, lanes.current!, view),
    toSrc,
    now: () => session.edits.peek(),
    commit,
    select,
    keys: (ev, item) => onItemKey(ev, item, nudgeSeconds(snapSetting.value, ctx), act.movePlayhead),
    markerMenu: (m, at) => (select({ kind: "marker", id: m.id }), openMenu(markerMenu(menus, m, at), at)),
    loopMenu: (l, at) => (select({ kind: "loop", id: l.id }), openMenu(loopMenu(menus, l, at), at)),
    reservedMenu: (s, at) => (select(s), openMenu(reservedMenu(menus, s), at)),
    renameMarker: (m, at) => renameMarker(menus, m, at, "Name"),
  };
  const trimOn = sel.kind === "trim";

  // --- guides (dotted lines from each item's edges through the waveform) ----------------------------------------------

  const guides: { x: number; top: number; color: string; on: boolean }[] = [];
  const visibleTop = (row: number) => Math.max(0, Math.min(MARKER_AREA_PX, row * ROW_PX + 4 - scrollTop));
  for (const m of e.markers) {
    const on = sel.kind === "marker" && sel.id === m.id;
    const top = visibleTop((rows.get(m.id) ?? 0) + 1);
    for (const t of m.end !== undefined ? [m.at, m.end] : [m.at]) guides.push({ x: x(t), top, color: markerColour(m), on });
  }
  for (const l of e.loops) {
    const on = sel.kind === "loop" && sel.id === l.id;
    for (const t of isHold(l) ? [l.start] : [l.start, l.end]) guides.push({ x: x(t), top: MARKER_AREA_PX + RULER_PX + RESERVED_ROW_PX, color: "var(--range-loop)", on });
  }
  if (e.trim) for (const t of [ta, tb]) guides.push({ x: x(t), top: MARKER_AREA_PX + RULER_PX + 2 * RESERVED_ROW_PX, color: "var(--range-trim)", on: trimOn });

  return (
    <Panel class="smp-timeline" toolbar={<TimelineToolbar session={session} edits={e} length={length} commit={(r) => commit(r)} detect={detect} />}>
      <div class="smp-tl" data-asset-document={session.documentPath} data-keyscope="samples-timeline" tabIndex={0} aria-label={`${fileName(session.path)} timeline`}
        onKeyDown={(ev) => {
          if (ev.key === "Escape" && razorOn.value) {
            razorOn.value = false;
            ev.preventDefault();
          }
        }}>
        {disk && (
          <div class="smp-banner" role="status">
            <Icon name="warning" />
            <b>{fileName(source)} changed on disk.</b>
            <span class="smp-banner-text">{disk.summary ? disk.summary.charAt(0).toUpperCase() + disk.summary.slice(1) : ""}</span>
            <button type="button" class="smp-sm2" onClick={() => (dialog.value = { kind: "merge" })}>Review changes…</button>
            <button type="button" class="smp-sm2" title="Keep everything as it is in the project" onClick={() => (diskChange.value = null)}>Ignore</button>
          </div>
        )}
        <div class="smp-sheet">
          <div class="smp-trk">
            <div class="smp-th smp-th-top">
              <div class="smp-mrl" style={{ height: `${MARKER_AREA_PX}px` }}>
                <span>Markers</span>
                {hiddenRows > 0 && <span class="smp-mrl-more">{rowCount} rows · scroll</span>}
              </div>
              <div class="smp-phrow" style={{ height: `${RULER_PX}px` }}>
                <span class="smp-phread" title="Playhead">{timeText(playT)}</span>
                <TimeDisplayCaret value={fmt} at={v(playT)} ctx={ctx} onChange={(f) => (timeFormat.value = f)} />
              </div>
              <div class="smp-temporow" style={{ height: `${2 * RESERVED_ROW_PX}px` }}>
                <TempoPopover edits={e} commit={(r) => commit(r)} detect={detect} disabled={ro} />
              </div>
            </div>
            <div class="smp-lanecol" ref={lanes}>
              <MarkerArea lane={lane} rows={rows} rowCount={rowCount} hiddenRows={hiddenRows} height={MARKER_AREA_PX} onScroll={setScrollTop} />
              <div class="smp-ruler" style={{ height: `${RULER_PX}px` }} title="Click or drag to move the playhead">
                <TimeRuler view={view} format={fmt} context={ctx} position={v(playT)} length={len} label="Playhead" labelOf={fmt === "timecode" ? shortSeconds : undefined} onScrub={(vt) => act.movePlayhead(sourceTime(e, vt))} />
                {v(playT) >= view.start && v(playT) <= view.end && <span class="smp-phead" style={{ left: `${x(playT)}px` }} aria-hidden="true" />}
              </div>
              <LoopRow lane={lane} />
              <TrimRow lane={lane} />
            </div>
          </div>
          <AudioTrack
            session={session}
            lane={lane}
            len={len}
            sourceMips={sourceMips}
            audio={audio}
            failed={failed}
            ctx={ctx}
            playing={mine ? { start: mine.plan.from, end: mine.plan.to } : null}
            onSnippetMenu={(index, at) => openMenu(snippetMenuOf(menus, index), at)}
          />
          <div class="smp-guides" aria-hidden="true">
            {guides.filter((g) => g.x >= 0 && g.x <= width).map((g, i) => (
              <span key={i} class={`smp-guide${g.on ? " on" : ""}`} style={{ left: `${g.x}px`, top: `${g.top}px`, "--gc": g.color }} />
            ))}
            {v(playT) >= view.start && v(playT) <= view.end && <span class={`smp-playline${mine ? " playing" : ""}`} style={{ left: `${x(playT)}px`, top: `${MARKER_AREA_PX}px` }} />}
          </div>
        </div>

        <ZoomBar view={view} length={len} selection={sel} rangeLabel={`${formatTime(view.start, fmt, ctx)} – ${formatTime(view.end, fmt, ctx)}`} />
        <Readout
          edits={e}
          length={length}
          playhead={playT}
          play={playScopeText(mine, selectionSpan(sel, e, length), sel.kind, timeText)}
          level={levelAt(audio.shown, v(playT), playT >= ta && playT <= tb)}
        />
        <Warnings edits={e} length={length} warnings={warnings} commit={(r) => commit(r)} />
      </div>
      {menu && <ContextMenu entries={menu.entries} at={{ x: menu.x, y: menu.y }} label={menu.label} onClose={() => setMenu(null)} />}
      {editing && <InlineEdit at={{ x: editing.x, y: editing.y }} label={editing.label} value={editing.value} multiline={editing.multiline} onKeep={editing.keep} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

export type { SampleEdits };
