// The Sequence view (ADR 0343; the owner's prototype Sequencer timeline, proto A1–A8, A12, A13): the toolbar (add track
// split button, add loop, add hold point, razor, Write, the Playlists link; the Waveform and Spectrogram views, Tempo
// and the Snap split button), the header block (Markers and Loops rows, the playhead readout with its Time display
// menu, the ruler with the past-end shading, the end handle and the playhead), the Tempo lane in the bars display, the
// track headers and clip lanes with their automation lanes, the guides over every track (loop bands, hold and marker
// lines, crossfade zones, past-end shading, razor, marquee, playhead), the fill row, the zoom strip with its view bar,
// and the readout. Every gesture of the prototype: drops from the Library and the Playlists tree, moves, trims, splits,
// marquee, envelope and ADSR points, loops, markers, the sequence's end, track reorder, copy and paste, the keyboard.
// Each gesture is one labelled edit through `onEdit` (a drag previews locally and commits once on release); a refusal
// shows as a toast. The selection, playhead and modes live in `sequenceState.ts`, shared with the Inspector and the
// transport.
import { markerColourCss } from "./markerLook";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import type { PlaylistLint } from "../../../../engine/audio/playlist/lint";
import type { Clip, PlaylistBody, SequenceSettings } from "../../../../engine/audio/playlist/types";
import { ContextMenu, tidyEntries, type MenuEntry } from "../../../../editor/widgets/ContextMenu";
import type { PopoverPoint } from "../../../../editor/widgets/popover";
import type { PeakMips } from "../../../../plugins/audio/editor/music/peaksMip";
import { Icon } from "../../../components/Icon";
import { effectiveFormat, formatTime } from "../../../components/timeRulerModel";
import { useElementWidth } from "../../../components/useElementWidth";
import type { Pcm } from "../../samples/seam";
import { sampleFromDrag } from "../libraryModel";
import type { AdsrHandle } from "./adsrModel";
import { addPoint, addVolumeEnvelope, deletePoints, isTimeInput, parameterLaneRange, removeAutomation, setDrivenBy, targetSpec, writeAutomation, type AutomationOwner } from "./automationEdits";
import { liveAutomationValue, type LiveInputs } from "./automationLive";
import { AutomationLaneRow } from "./AutomationLaneRow";
import { clipFollows, clipPlan, loopBand } from "./clipGeometry";
import { ClipHoverCard } from "./ClipHoverCard";
import { yToValue } from "./CurveOverlay";
import { addLoop, renameMarker } from "./loopMarkerEdits";
import { beginDrag } from "./pointerDrag";
import { openSequenceCurves } from "./openSequenceCurves";
import { sequenceReadout } from "./readoutModel";
import { clipMenu as clipMenuOf, laneMenu as laneMenuOf, loopMenu as loopMenuOf, markerMenu as markerMenuOf, pointMenu as pointMenuOf, sequenceCommands, sequenceKey, trackMenu as trackMenuOf, type SequenceCommandContext, type SequenceMenu } from "./sequenceCommands";
import { moveTrack, setMeter, setSequenceLength, setTempo, setTrack } from "./sequenceEdits";
import { adsrDrag, clipDrag, dropHint, endDrag, loopDrag, markerDrag, playlistDrop, pointDrag, razorSplit, sampleDrop, type Gesture } from "./sequenceGestures";
import { nudgeStep, snapSpan, snapTime, timeContextOf } from "./sequenceGrid";
import { allClips, clipLength, clipName, findClip, sequenceLength, type BodyEdit, type SourceOf } from "./sequenceModel";
import { sequenceRunner } from "./sequenceRunner";
import { clickClip, clickPoint, EMPTY_SELECTION, marqueeSelect, pressClip, selectLoop, selectMarker, selectTrack, type SeqSelection } from "./sequenceSelection";
import { bindSequence, playback, seqAudioView, seqOpenLanes, seqPlayhead, seqRazor, seqSelection, seqShownCurve, seqSnap, seqTimeFormat, seqTransport, seqView, seqWrite, seqWriting, touchWrite, transportMessage } from "./sequenceState";
import { SequenceRuler, SequenceToolbar, TimeDisplay } from "./SequenceToolbar";
import { TimelineClip } from "./TimelineClip";
import { crossfadeZones, voicePosition } from "./timelineOverlays";
import { LoopsRow, MarkersRow } from "./TimelineRows";
import { TimelineZoomStrip } from "./TimelineZoomStrip";
import { clampTimeline, fitTimeline, followView, HEADER_WIDTH, pxToTime, rowAt, scrollLimit, snapEdges, timeToPx, trackIndexAt, trackRows, wheelTimeline, zoomTimeline, zoomToSpan } from "./timelineLayout";
import { TrackHeader } from "./TrackHeader";
import "./sequence.css";

export interface SequenceViewProps {
  readonly body: PlaylistBody;
  readonly writable: boolean;
  /** The file the sequence lives in (playlist clips that contain it are refused). */
  readonly file: string | null;
  /** The sequence is embedded in another playlist of that file (it plays with its parent). */
  readonly embedded?: boolean;
  /** Distinguishes open sequences (the view's state resets when it changes). */
  readonly stateKey: string;
  readonly title: string;
  /** Where the body sits in its file, for matching lints. */
  readonly where: string;
  readonly lints: readonly PlaylistLint[];
  readonly sourceOf: SourceOf;
  peaksOf(path: string): PeakMips | null;
  /** A sample's decoded audio, for the spectrogram (absent or null: no spectrogram yet). */
  pcmOf?(path: string): Pcm | null;
  loadPlaylist(path: string): PlaylistBody | null;
  readonly parameters: readonly ParameterDef[];
  /** The game parameters' test values (a parameter lane's live marker, the readout's conditions). */
  readonly parameterValues?: Readonly<Record<string, number>>;
  /** "+ New parameter…" in the curves' Driven by (J6.5): make a game parameter. */
  onNewParameter?(kind?: "numeric" | "labelled"): Promise<ParameterDef | null>;
  readonly buses: readonly string[];
  /** The parent playlist, when the sequence is nested (the toolbar's link back). */
  readonly back?: { readonly name: string; open(): void };
  /** Open sample in Samples (the clip menu, Ctrl+1). */
  onOpenSample?(sample: string): void;
  /** Open a linked playlist (double-click a playlist clip). */
  onOpenPlaylist?(path: string): void;
  onEdit(label: string, edit: BodyEdit): void;
  /** A refusal or a hint, as a toast. */
  onNotify(text: string): void;
}

interface Draft {
  readonly seq: SequenceSettings;
}
interface Ghost {
  readonly ti: number | "new";
  readonly at: number;
  readonly length: number;
  readonly ok: boolean;
  readonly text: string;
}
interface Marquee {
  readonly t0: number;
  readonly t1: number;
  readonly r0: number;
  readonly r1: number;
}

/** A clip of `sample` to ask `sourceOf` about before it exists. */
const probeClip = (sample: string): Clip => ({ id: "", sample, at: 0, length: 0, offset: 0, gain: 0, pitch: 0, pan: 0, reverse: false, sync: false, enabled: true, loops: {}, hiddenMarkers: [], effects: [], automation: [] });
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("input, select, textarea, [contenteditable]");

export function SequenceView(props: SequenceViewProps) {
  const { writable, sourceOf } = props;
  const docSeq = props.body.sequence!;
  const [draft, setDraft] = useState<Draft | null>(null);
  const s = draft?.seq ?? docSeq;
  const sel = seqSelection.value;
  const playhead = seqPlayhead.value;
  const playing = playback.value;
  const snap = seqSnap.value;
  const length = sequenceLength(s, sourceOf);
  const limit = scrollLimit(length);
  const view = clampTimeline(seqView.value ?? fitTimeline(length), limit);
  const span = view.end - view.start;
  const lanesRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(lanesRef);
  const { rows, height } = trackRows(s, seqOpenLanes.value);
  const toPx = (t: number) => timeToPx(t, view, width);
  const toT = (px: number) => pxToTime(px, view, width);
  const dxToT = (dx: number) => (dx / Math.max(1, width)) * span;
  const [menu, setMenu] = useState<{ at: PopoverPoint | Element; entries: MenuEntry[]; label: string } | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const [hover, setHover] = useState<{ clip: string; x: number; y: number } | null>(null);
  const [razorAt, setRazorAt] = useState<number | null>(null);
  const [renamingMarker, setRenamingMarker] = useState<string | null>(null);
  const [taps, setTaps] = useState<number[]>([]);
  const [fillOver, setFillOver] = useState(false);
  const [reorder, setReorder] = useState<{ from: number; to: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const values = props.parameterValues ?? {};
  const live: LiveInputs = { playhead, values, parameters: props.parameters };
  const rawFormat = seqTimeFormat.value;
  const timeCtx = timeContextOf(s.tempo);
  const format = effectiveFormat(rawFormat, timeCtx);
  const fmt = (t: number) => formatTime(t, format, timeCtx);

  useEffect(() => {
    bindSequence(props.stateKey, { file: props.embedded ? null : props.file, title: props.title, seq: docSeq, plays: props.body.playback.plays, sourceOf });
  });

  // Follow the playhead while playing.
  useEffect(() => {
    if (playing && seqTransport.peek().follow) {
      const next = followView(view, playhead, limit);
      if (next !== view) seqView.value = next;
    }
  }, [playhead, !!playing]);

  // --- applying edits --------------------------------------------------------------------------------------------

  const runner = sequenceRunner(docSeq, writable, props.onEdit, props.onNotify);
  const { run, runSeq, runWith } = runner;
  const select = (next: SeqSelection) => (seqSelection.value = next);
  const openCurves = (owner: AutomationOwner, curveLength: number, title: string, lane?: string) =>
    openSequenceCurves({
      doc: rootRef.current?.ownerDocument ?? document, seq: docSeq, owner, length: curveLength, name: title, context: props.title, parameters: props.parameters, newParameter: props.onNewParameter, lane,
      playhead: "clip" in owner ? Math.max(0, playhead - (findClip(docSeq, owner.clip)?.clip.at ?? 0)) : playhead,
      commit: (label, edit) => runSeq(label, edit),
    });
  const ctx: SequenceCommandContext = { seq: docSeq, sel, writable, sourceOf, playhead, length, snap, runner, select, notify: props.onNotify, openCurves, openSample: props.onOpenSample };
  const cmd = sequenceCommands(ctx);
  /** Open a menu where the pointer is (or at an element), the hover card gone. */
  const openMenu = (at: PopoverPoint | Element, m: SequenceMenu | null) => {
    if (!m) return;
    clearHover();
    setMenu({ at, label: m.label, entries: tidyEntries(m.entries) });
  };
  const pointer = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY });

  // --- geometry from events ------------------------------------------------------------------------------------------

  const xIn = (e: { clientX: number }) => e.clientX - (lanesRef.current?.getBoundingClientRect().left ?? 0);
  const yIn = (e: { clientY: number }) => e.clientY - (rowsRef.current?.getBoundingClientRect().top ?? 0);
  const timeAt = (e: { clientX: number }) => Math.max(0, toT(xIn(e)));
  const ctxFor = (edges: number[], free = false) => ({ snap, tempo: s.tempo, span, edges, free: free || snap.mode === "off" && !snap.edges });
  const snapAt = (t: number, e?: { altKey?: boolean }, exclude: { clips?: string[]; loop?: string; marker?: string } = {}) =>
    snapTime(t, ctxFor(snapEdges(docSeq, sourceOf, length, { exclude: exclude.clips, excludeLoop: exclude.loop, excludeMarker: exclude.marker, playhead }), !!e?.altKey));
  const focusRoot = () => rootRef.current?.focus({ preventScroll: true });
  const drag = (e: PointerEvent, h: Parameters<typeof beginDrag>[1]) => {
    beginDrag(e, {
      ...h,
      move: (dx, dy, ev) => {
        setDragging(true);
        h.move(dx, dy, ev);
      },
      up: (dragged, ev) => {
        setDragging(false);
        h.up(dragged, ev);
      },
    });
  };

  /** A drag that previews `gesture`'s edit as it goes and commits it once on release (`after` either way). */
  const dragGesture = (e: PointerEvent, gesture: (dx: number, dy: number, ev: PointerEvent) => Gesture | null, after?: (dragged: boolean) => void) => {
    let cur: Gesture | null = null;
    drag(e, {
      move: (dx, dy, ev) => {
        cur = gesture(dx, dy, ev);
        const r = cur?.edit(docSeq);
        if (r && "next" in r) setDraft({ seq: r.next });
      },
      up: (dragged) => {
        setDraft(null);
        if (dragged && cur) runSeq(cur.label, cur.edit);
        after?.(dragged);
      },
    });
  };

  // --- clips -----------------------------------------------------------------------------------------------------------

  const pressOnClip = (e: PointerEvent, clipId: string, part: "body" | "start" | "end") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    focusRoot();
    clearHover();
    const f = findClip(docSeq, clipId);
    if (!f) return;
    const trackId = f.track.id;
    if (seqRazor.peek() && part === "body") {
      const cut = razorSplit(docSeq, clipId, snapAt(timeAt(e), e), sourceOf);
      if (cut && "refused" in cut) props.onNotify(cut.refused);
      else if (cut) runSeq(cut.label, cut.edit);
      return;
    }
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    const next = pressClip(sel, clipId, trackId, mods);
    select(next);
    if (!writable) return;
    const len = clipLength(f.clip, sourceOf(f.clip));
    const ids = next.clips.includes(clipId) ? [...next.clips] : [clipId];
    dragGesture(e, (dx, _dy, ev) => {
      const dt = dxToT(dx);
      if (part === "start") return clipDrag(docSeq, clipId, part, ids, snapAt(f.clip.at + dt, ev, { clips: [clipId] }), 0, sourceOf);
      if (part === "end") return clipDrag(docSeq, clipId, part, ids, snapAt(f.clip.at + len + dt, ev, { clips: [clipId] }), 0, sourceOf);
      const at = snapSpan(f.clip.at + dt, len, ctxFor(snapEdges(docSeq, sourceOf, length, { exclude: ids, playhead }), ev.altKey));
      return clipDrag(docSeq, clipId, part, ids, at, trackIndexAt(rows, yIn(ev)) - f.ti, sourceOf);
    }, (dragged) => !dragged && part === "body" && !mods.shift && !mods.ctrl && select(clickClip(next, clipId, trackId)));
  };

  /** The curve a clip shows: the chosen one, else its first time curve. */
  const shownCurve = (clipId: string) => {
    const f = findClip(s, clipId);
    if (!f) return null;
    const id = seqShownCurve.value[clipId];
    const a = f.clip.automation.find((x) => x.id === id && isTimeInput(x.input)) ?? f.clip.automation.find((x) => isTimeInput(x.input));
    if (!a) return null;
    const spec = targetSpec(a.target, f.clip.effects);
    return spec ? { automation: a, spec } : null;
  };

  const dblClickClip = (e: MouseEvent, clipId: string) => {
    if (seqRazor.peek()) return;
    const f = findClip(docSeq, clipId);
    if (!f) return;
    if (typeof f.clip.playlist === "string" && props.onOpenPlaylist) return props.onOpenPlaylist(f.clip.playlist);
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const len = clipLength(f.clip, sourceOf(f.clip));
    const x = Math.max(0, Math.min(len, ((e.clientX - box.left) / Math.max(1, box.width)) * len));
    const shown = shownCurve(clipId);
    if (shown) {
      const y = yToValue(e.clientY - box.top, shown.spec, box.height);
      runWith("Add automation point", (q) => addPoint(q, { clip: clipId }, shown.automation.id, x, y), (r) => select(clickPoint(EMPTY_SELECTION, { clip: clipId }, shown.automation.id, r.index)));
    } else {
      const y = yToValue(e.clientY - box.top, targetSpec("volume", [])!, box.height);
      runWith("Add volume envelope", (q) => addVolumeEnvelope(q, clipId, x, y, len), (r) => (seqShownCurve.value = { ...seqShownCurve.peek(), [clipId]: r.id }));
    }
  };

  /** An ADSR handle on a clip: drag sets the Amp envelope's stages, one step on release. */
  const pressAdsr = (e: PointerEvent, clipId: string, handle: AdsrHandle, box: { width: number; height: number }) => {
    if (e.button !== 0 || !writable) return;
    e.stopPropagation();
    const f = findClip(docSeq, clipId);
    const gesture = f ? adsrDrag(f.clip, clipLength(f.clip, sourceOf(f.clip)), handle, box) : null;
    if (gesture) dragGesture(e, (dx, dy) => gesture(dx, dy));
  };

  /** Points of a lane: press selects, drag moves (snapped in time), all as one step. */
  const pressPoint = (e: PointerEvent, owner: AutomationOwner, automation: string, index: number, laneHeight: number, xScale?: (dx: number) => number) => {
    if (e.button !== 0) return;
    focusRoot();
    const next = clickPoint(sel, owner, automation, index, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
    select(next);
    if (!writable || !next.points) return;
    const d = pointDrag(docSeq, owner, automation, index, [...next.points.keys], laneHeight);
    if (!d) return;
    const k = d.key;
    dragGesture(e, (dx, dy, ev) => d.gesture(xScale ? k[0] + xScale(dx) : ev.altKey ? k[0] + dxToT(dx) : snapAt(d.origin + k[0] + dxToT(dx), ev) - d.origin, dy));
  };

  const pointMenu = (e: MouseEvent, owner: AutomationOwner, automation: string, index: number, title: string, curveLength: number) => openMenu(pointer(e), pointMenuOf(ctx, owner, automation, index, title, curveLength));
  const clipMenu = (e: MouseEvent, clipId: string) => openMenu(pointer(e), clipMenuOf(ctx, cmd, clipId, snapAt(timeAt(e), e)));

  function clearHover() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setHover(null);
  }
  const hoverClip = (e: PointerEvent | null, clipId: string) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (!e) return setHover(null);
    const x = e.clientX, y = e.clientY;
    hoverTimer.current = setTimeout(() => setHover({ clip: clipId, x, y }), 450);
  };

  // --- empty lane: marquee, focus, playhead, its menu ----------------------------------------------------------------

  const pressLane = (e: PointerEvent, ti: number) => {
    if (e.button !== 0) return;
    focusRoot();
    const t0 = timeAt(e);
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    drag(e, {
      move: (_dx, _dy, ev) => setMarquee({ t0, t1: timeAt(ev), r0: ti, r1: trackIndexAt(rows, yIn(ev)) }),
      up: (dragged, ev) => {
        setMarquee(null);
        if (dragged) select(marqueeSelect(docSeq, sourceOf, sel, t0, timeAt(ev), ti, trackIndexAt(rows, yIn(ev)), add));
        else {
          select({ ...EMPTY_SELECTION, focus: "track", track: s.tracks[ti]?.id ?? null });
          if (!playback.peek()) seqPlayhead.value = snapAt(t0, ev);
        }
      },
    });
  };

  const laneMenu = (e: MouseEvent, ti: number) => {
    // A clip, marker or curve key on the lane opened its own menu (and took the default) first; the lane's doesn't replace it.
    if (e.defaultPrevented) return;
    e.preventDefault();
    openMenu(pointer(e), laneMenuOf(ctx, cmd, ti, snapAt(timeAt(e), e)));
  };

  // --- lanes (track automation) --------------------------------------------------------------------------------------

  const dblClickLane = (e: MouseEvent, trackId: string, automation: string) => {
    const t = s.tracks.find((x) => x.id === trackId);
    const a = t?.automation.find((x) => x.id === automation);
    if (!t || !a) return;
    const spec = targetSpec(a.target, t.effects);
    if (!spec) return;
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const range = parameterLaneRange(a.input, a.curve, props.parameters);
    const x = range ? range.min + ((e.clientX - box.left) / Math.max(1, box.width)) * (range.max - range.min) : snapAt(timeAt(e), e);
    runWith("Add automation point", (q) => addPoint(q, { track: trackId }, automation, x, yToValue(e.clientY - box.top, spec, box.height)), (r) => select(clickPoint(EMPTY_SELECTION, { track: trackId }, automation, r.index)));
  };

  // --- Loops row, Markers row, end handle ----------------------------------------------------------------------------

  const pressLoopsRow = (e: PointerEvent) => {
    if (e.button !== 0 || !writable) return;
    const a = snapAt(timeAt(e), e);
    let b = a;
    drag(e, {
      move: (_dx, _dy, ev) => {
        b = snapAt(timeAt(ev), ev);
        const r = addLoop(docSeq, a, b);
        if ("next" in r) setDraft({ seq: r.next.seq });
      },
      up: (dragged) => {
        setDraft(null);
        if (dragged && Math.abs(b - a) > 1e-6) runWith("Add loop", (q) => addLoop(q, a, b), (r) => select(selectLoop(sel, r.id)));
      },
    });
  };

  const pressLoop = (e: PointerEvent, id: string, part: "body" | "start" | "end") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    focusRoot();
    select(selectLoop(sel, id));
    const l = docSeq.loops.find((x) => x.id === id);
    if (!l || !writable) return;
    dragGesture(e, (dx, _dy, ev) => loopDrag(l, part, snapAt((part === "end" ? l.end : l.start) + dxToT(dx), ev, { loop: id })));
  };

  const loopMenu = (e: MouseEvent, id: string) => openMenu(pointer(e), loopMenuOf(ctx, id));

  const pressMarker = (e: PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    focusRoot();
    select(selectMarker(sel, id));
    const m = docSeq.markers.find((x) => x.id === id);
    if (!m || !writable) return;
    dragGesture(e, (dx, _dy, ev) => markerDrag(id, snapAt(m.at + dxToT(dx), ev, { marker: id })));
  };

  const markerMenu = (e: MouseEvent, id: string) => openMenu(pointer(e), markerMenuOf(ctx, id, setRenamingMarker));

  const pressEnd = (e: PointerEvent) => {
    if (e.button !== 0 || !writable) return;
    e.stopPropagation();
    dragGesture(e, (dx, _dy, ev) => endDrag(Math.max(0.1, snapAt(length + dxToT(dx), ev))));
  };

  // --- tracks ----------------------------------------------------------------------------------------------------------

  const trackMenu = (e: MouseEvent, trackId: string) => openMenu(e.type === "contextmenu" ? pointer(e) : (e.currentTarget as Element), trackMenuOf(ctx, cmd, trackId));

  /** A header pressed: a click selects it; a vertical drag reorders the tracks (one step, "Reorder tracks"). */
  const pressHeader = (e: PointerEvent, ti: number) => {
    if (e.button !== 0) return;
    focusRoot();
    const t = s.tracks[ti];
    if (!t) return;
    select(selectTrack(t.id));
    if (!writable) return;
    let to = ti;
    drag(e, {
      move: (_dx, _dy, ev) => {
        to = Math.max(0, Math.min(s.tracks.length - 1, trackIndexAt(rows, yIn(ev))));
        setReorder({ from: ti, to });
      },
      up: (dragged) => {
        setReorder(null);
        if (dragged && to !== ti) runSeq("Reorder tracks", (q) => moveTrack(q, t.id, to));
      },
    });
  };

  /** The header's volume: typed or scrubbed; with Write armed while playing, it writes the curve instead. */
  const onVolume = (trackId: string, value: number, dragging_: boolean) => {
    const w = touchWrite(`${trackId}:volume`, value, dragging_);
    if (w === null) return;
    if (w !== "plain") {
      runWith("Write Volume automation", (q) => writeAutomation(q, { track: trackId }, "volume", w), () => (seqOpenLanes.value = new Set([...seqOpenLanes.peek(), trackId])));
      return;
    }
    if (dragging_) {
      const r = setTrack(docSeq, trackId, { volume: value });
      if ("next" in r) setDraft({ seq: r.next });
      return;
    }
    setDraft(null);
    runSeq("Track volume", (q) => setTrack(q, trackId, { volume: value }));
  };

  // --- drops: Library samples (HTML drag) and Playlists tree rows (pointer drag) -----------------------------------

  const hitFor = (e: { clientX: number; clientY: number }, length0: number): Ghost => {
    const at = snapSpan(timeAt(e), length0, ctxFor(snapEdges(docSeq, sourceOf, length, { playhead })));
    const h = rowAt(rows, yIn(e));
    if (h.kind === "below") return { ti: "new", at, length: length0, ok: true, text: "New track" };
    return { ti: h.ti, at, length: length0, ok: true, text: "" };
  };

  const onDragOver = (e: DragEvent) => {
    if (!writable || ![...(e.dataTransfer?.types ?? [])].includes("text/plain")) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    const g = hitFor(e, 1);
    setFillOver(g.ti === "new");
    setGhost({ ...g, ...dropHint(s, g.ti, "sample") });
  };

  const onDrop = (e: DragEvent) => {
    setGhost(null);
    setFillOver(false);
    const sample = sampleFromDrag(e.dataTransfer?.getData("text/plain"));
    if (!sample || !writable) return;
    e.preventDefault();
    const src = sourceOf(probeClip(sample));
    const g = hitFor(e, src?.length ?? 1);
    const d = sampleDrop(docSeq, g.ti, sample, g.at, src);
    if ("refused" in d) return props.onNotify(d.refused);
    runSeq(d.gesture.label, d.gesture.edit, (x) => {
      const added = d.added(x);
      if (added) select(clickClip(EMPTY_SELECTION, added.clip, added.track));
    });
  };

  // The Playlists tree drags rows with the pointer (not HTML drag): watch its presses, show a ghost over the lanes,
  // and add a playlist clip on release here.
  const latest = useRef({ docSeq, rows, writable, run, hitFor, props });
  latest.current = { docSeq, rows, writable, run, hitFor, props };
  useEffect(() => {
    const doc = rootRef.current?.ownerDocument ?? document;
    const down = (e: PointerEvent) => {
      const row = (e.target as Element | null)?.closest?.("[data-pl-key]") as HTMLElement | null;
      const key = row?.dataset.plKey ?? "";
      if (!key.startsWith("p:") || e.button !== 0 || !latest.current.writable) return;
      const path = key.slice(2);
      const over = (ev: PointerEvent) => {
        const r = rowsRef.current?.getBoundingClientRect();
        return !!r && ev.clientX >= r.left + HEADER_WIDTH && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      };
      const move = (ev: PointerEvent) => {
        if (!over(ev)) return setGhost(null);
        const g = latest.current.hitFor(ev, 2);
        setGhost({ ...g, ...dropHint(latest.current.docSeq, g.ti, "playlist") });
      };
      const up = (ev: PointerEvent) => {
        doc.removeEventListener("pointermove", move);
        doc.removeEventListener("pointerup", up);
        setGhost(null);
        if (!over(ev)) return;
        const g = latest.current.hitFor(ev, 2);
        const d = playlistDrop(latest.current.docSeq, g.ti, path, g.at, latest.current.props.file ?? "", latest.current.props.loadPlaylist);
        if ("refused" in d) return latest.current.props.onNotify(d.refused);
        latest.current.run(d.label, d.edit, (x) => x);
      };
      doc.addEventListener("pointermove", move);
      doc.addEventListener("pointerup", up);
    };
    doc.addEventListener("pointerdown", down, true);
    return () => doc.removeEventListener("pointerdown", down, true);
  }, []);

  // --- toolbar actions ---------------------------------------------------------------------------------------------

  const zoom = (factor: number) => (seqView.value = zoomTimeline(view, factor, playing || (playhead >= view.start && playhead <= view.end) ? playhead : (view.start + view.end) / 2, limit));
  const fit = () => (seqView.value = null);
  const zoomSel = () => {
    const picked = allClips(s).filter((c) => sel.clips.includes(c.clip.id));
    const loop = sel.loop ? s.loops.find((l) => l.id === sel.loop) : undefined;
    if (loop && loop.end > loop.start) return (seqView.value = zoomToSpan(loop.start, loop.end, limit));
    if (!picked.length) return fit();
    seqView.value = zoomToSpan(Math.min(...picked.map((p) => p.clip.at)), Math.max(...picked.map((p) => p.clip.at + clipLength(p.clip, sourceOf(p.clip)))), limit);
  };
  const tap = () => setTaps(runner.tap(taps, performance.now()));

  // --- keyboard ----------------------------------------------------------------------------------------------------

  const onKeyDown = (e: KeyboardEvent) => {
    if (isTyping(e.target)) return;
    const handled = sequenceKey(ctx, cmd, { key: e.key, mod: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey }, {
      zoom, fit, zoomToSelection: zoomSel, renameMarker: setRenamingMarker, razorToggled: clearHover,
      closeMenu: () => (menu ? (setMenu(null), true) : false),
    });
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // --- drawing -------------------------------------------------------------------------------------------------------

  const hoverClipAt = hover && !dragging && !menu && !seqRazor.value ? findClip(s, hover.clip) : null;
  const shownTrackLane = (trackId: string, automation: string): readonly number[] => sel.points && "track" in sel.points.owner && sel.points.owner.track === trackId && sel.points.automation === automation ? sel.points.keys : [];
  const endX = toPx(length);
  const visible = (a: number, b: number) => b >= view.start && a <= view.end;
  const anySolo = s.tracks.some((t) => t.solo);
  const readout = sequenceReadout(s, sourceOf, playhead, length, props.body.playback.plays, { playing: !!playing, released: !!playing?.released, writing: seqWrite.value && (!!playing || seqWriting.value), values });
  const audioView = seqAudioView.value;
  const elapsedNow = playing ? playhead : null;

  return (
    <div class={`sq-view${seqRazor.value ? " razor-mode" : ""}`} ref={rootRef} tabIndex={0} onKeyDown={onKeyDown} aria-label={`Sequence ${props.title}`}>
      <SequenceToolbar
        s={s}
        writable={writable}
        format={format}
        back={props.back}
        taps={taps.length}
        onAddTrack={cmd.addTrackOf}
        onAddLoop={() => cmd.addLoopAtPlayhead(false)}
        onAddHold={() => cmd.addLoopAtPlayhead(true)}
        onTempo={(bpm) => runSeq(bpm === null ? "No tempo" : "Tempo", (q) => setTempo(q, bpm))}
        onTap={tap}
        onMeter={(m) => runSeq("Meter", (q) => setMeter(q, m))}
      />
      {transportMessage.value && <p class="sq-message" role="status">{transportMessage.value}</p>}
      <div class="sq-body" onDragOver={onDragOver} onDragLeave={(e) => e.currentTarget === e.target && (setGhost(null), setFillOver(false))} onDrop={onDrop}
        onWheel={(e) => {
          const next = wheelTimeline(view, e, timeAt(e), width, limit);
          if (next) { e.preventDefault(); seqView.value = next; }
        }}>
        <div class="sq-top">
          <div class="sq-top-head">
            <span class="sq-row-label markers">Markers</span>
            <span class="sq-row-label loops" title="Sequence loops and hold points">Loops</span>
            <TimeDisplay format={format} rawFormat={rawFormat} text={fmt(playhead)} hasTempo={!!s.tempo} timeCtx={timeCtx} />
          </div>
          <div class="sq-top-lanes" ref={lanesRef}>
            <MarkersRow s={s} sel={sel} writable={writable} toPx={toPx} visible={visible} fmt={fmt} length={length} renaming={renamingMarker}
              onAdd={(e) => cmd.addMarkerAt(snapAt(timeAt(e), e))} onPress={pressMarker} onMenu={markerMenu} onSelect={(id) => select(selectMarker(sel, id))}
              onRenamed={(id, name) => { setRenamingMarker(null); if (name !== null) runSeq("Rename marker", (q) => renameMarker(q, id, name)); }} />
            <LoopsRow s={s} sel={sel} writable={writable} toPx={toPx} visible={visible} fmt={fmt}
              onPressRow={pressLoopsRow} onAddHold={(e) => cmd.addHoldAt(snapAt(timeAt(e), e))} onPress={pressLoop} onMenu={loopMenu} onSelect={(id) => select(selectLoop(sel, id))} />
            <SequenceRuler view={view} width={width} format={format} timeCtx={timeCtx} length={length} onScrub={(t) => !playback.peek() && (seqPlayhead.value = Math.max(0, t))} />
            {endX <= width && <div class="sq-pastend top" style={{ left: `${Math.max(0, endX)}px` }} aria-hidden="true" />}
            {endX >= 0 && endX <= width && (
              <div class="sq-end-handle" style={{ left: `${endX}px` }} role="slider" tabIndex={0} aria-label="Sequence end" aria-valuemin={0.1} aria-valuenow={length} aria-valuetext={fmt(length)}
                title={`Sequence end ${fmt(length)} · drag to change`} onPointerDown={pressEnd}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  e.stopPropagation();
                  const d = nudgeStep(snap, s.tempo) * (e.shiftKey ? 10 : 1) * (e.key === "ArrowLeft" ? -1 : 1);
                  runSeq("Sequence length", (q) => setSequenceLength(q, Math.max(0.1, length + d)));
                }} />
            )}
            {playhead >= view.start && playhead <= view.end && (
              <>
                <div class="sq-ph-line" style={{ left: `${toPx(playhead)}px` }} aria-hidden="true" />
                <div class="sq-ph-tri" style={{ left: `${toPx(playhead)}px` }} aria-hidden="true" />
              </>
            )}
          </div>
        </div>
        {format === "bars" && s.tempo && (
          <div class="sq-row sq-tempo-row">
            <div class="sq-tempo-head"><span class="sq-cap-text">Tempo</span></div>
            <div class="sq-lane sq-tempo-lane">
              <div class="sq-tempo-line" aria-hidden="true" />
              <span class="sq-tempo-text">{s.tempo.bpm} BPM · {s.tempo.meter}</span>
            </div>
          </div>
        )}
        <div class="sq-rows" ref={rowsRef}>
          {rows.map((r) => {
            const t = r.track;
            const silent = t.mute || (anySolo && !t.solo);
            const vol = t.automation.find((a) => a.target === "volume" && !a.bypass);
            const zones = crossfadeZones(t, sourceOf);
            return (
              <div key={t.id} class={`sq-track-block${reorder?.from === r.ti ? " dragging" : ""}${reorder && reorder.to === r.ti && reorder.from !== r.ti ? (reorder.to > reorder.from ? " drop-after" : " drop-before") : ""}`}>
                <div class="sq-row" style={{ height: `${r.h}px` }}>
                  <TrackHeader
                    track={t}
                    selected={(sel.focus === "track" && sel.track === t.id) || sel.clips.some((id) => findClip(s, id)?.track.id === t.id)}
                    writable={writable}
                    lanesOpen={seqOpenLanes.value.has(t.id)}
                    height={r.h}
                    volumeNow={vol ? { value: liveAutomationValue(vol, live), by: isTimeInput(vol.input) ? "the timeline" : (vol.input as { parameter: string }).parameter } : null}
                    onPress={(e) => pressHeader(e, r.ti)}
                    onMenu={(e) => trackMenu(e, t.id)}
                    onToggle={(field) => runSeq(field === "enabled" ? (t.enabled ? "Disable track" : "Enable track") : field === "mute" ? (t.mute ? "Unmute" : "Mute") : t.solo ? "Unsolo" : "Solo", (q) => setTrack(q, t.id, { [field]: !t[field] }))}
                    onToggleLanes={() => {
                      const next = new Set(seqOpenLanes.peek());
                      if (next.has(t.id)) next.delete(t.id);
                      else next.add(t.id);
                      seqOpenLanes.value = next;
                    }}
                    onVolume={(v, d) => onVolume(t.id, v, d)}
                    onDelete={() => cmd.deleteTrack(t.id)}
                  />
                  <div class={`sq-lane${t.enabled ? "" : " disabled"}`} onPointerDown={(e) => pressLane(e, r.ti)} onContextMenu={(e) => laneMenu(e, r.ti)}
                    onPointerMove={(e) => seqRazor.value && setRazorAt(snapAt(timeAt(e), e))} onPointerLeave={() => setRazorAt(null)}>
                    {t.clips.map((c) => {
                      const src = sourceOf(c);
                      const len = clipLength(c, src);
                      if (!visible(c.at, c.at + len)) return null;
                      const x = toPx(c.at);
                      const shown = shownCurve(c.id);
                      const plan = clipPlan(c, src);
                      const band = loopBand(plan);
                      const looping = !!band && (band.active === "always" || (band.active === "held" && !playing?.released) || band.active === "parameter");
                      const voice = elapsedNow !== null && !c.sync && c.enabled && t.enabled && c.sample !== undefined ? voicePosition(c, src, elapsedNow - c.at, looping) : null;
                      return (
                        <TimelineClip
                          key={c.id}
                          clip={c}
                          track={t}
                          src={src}
                          peaks={c.sample !== undefined && audioView.wave ? props.peaksOf(c.sample) : null}
                          pcm={c.sample !== undefined && audioView.spec && props.pcmOf ? props.pcmOf(c.sample) : null}
                          view={audioView}
                          left={x}
                          width={toPx(c.at + len) - x}
                          height={r.h - 6}
                          selected={sel.clips.includes(c.id)}
                          silent={silent}
                          follows={!!clipFollows(s, c.id, sourceOf)}
                          razor={seqRazor.value}
                          playingHere={!!playing && playhead >= c.at && playhead < c.at + len}
                          voice={voice}
                          playlistType={typeof c.playlist === "string" ? props.loadPlaylist(c.playlist)?.type ?? null : typeof c.playlist === "object" ? c.playlist.type : null}
                          playlistCount={typeof c.playlist === "object" ? c.playlist.entries.length : null}
                          curve={shown ? { ...shown, keys: sel.points && "clip" in sel.points.owner && sel.points.owner.clip === c.id && sel.points.automation === shown.automation.id ? sel.points.keys : [] } : null}
                          onPress={(e, part) => pressOnClip(e, c.id, part)}
                          onDoubleClick={(e) => dblClickClip(e, c.id)}
                          onMenu={(e) => clipMenu(e, c.id)}
                          onHover={(e) => hoverClip(e, c.id)}
                          onPointPress={(i, e) => shown && pressPoint(e, { clip: c.id }, shown.automation.id, i, r.h - 6)}
                          onPointDoubleClick={(i) => shown && runSeq("Delete automation point", (q) => deletePoints(q, { clip: c.id }, shown.automation.id, [i]))}
                          onPointMenu={(i, e) => shown && pointMenu(e, { clip: c.id }, shown.automation.id, i, clipName(c), len)}
                          onAdsrPress={(h, e, box) => pressAdsr(e, c.id, h, box)}
                          onKeySelect={(add) => select(clickClip(sel, c.id, t.id, { ctrl: add }))}
                        />
                      );
                    })}
                    {zones.map((z) => visible(z.from, z.to) && (
                      <div key={`${z.a}-${z.b}`} class="sq-xfade" style={{ left: `${toPx(z.from)}px`, width: `${Math.max(2, toPx(z.to) - toPx(z.from))}px` }}
                        title={`Crossfade ${Math.round((z.to - z.from) * 1000)} ms: ${clipName(t.clips.find((c) => c.id === z.a)!)} → ${clipName(t.clips.find((c) => c.id === z.b)!)}`}>
                        <svg viewBox="0 0 10 10" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0L10 10M10 0L0 10" vector-effect="non-scaling-stroke" /></svg>
                      </div>
                    ))}
                    {ghost && ghost.ti === r.ti && <div class={`sq-ghost${ghost.ok ? "" : " refused"}`} style={{ left: `${toPx(ghost.at)}px`, width: `${Math.max(8, toPx(ghost.at + ghost.length) - toPx(ghost.at))}px` }}>{ghost.text}</div>}
                  </div>
                </div>
                {r.lanes.map((lane) => (
                  <AutomationLaneRow key={lane.automation} track={t} automation={t.automation.find((x) => x.id === lane.automation)!} height={lane.h} width={width} toX={toPx} fromX={toT}
                    inputs={live} length={length} writable={writable} selected={shownTrackLane(t.id, lane.automation)}
                    onEditCurve={() => openCurves({ track: t.id }, length, t.name, t.automation.find((x) => x.id === lane.automation)!.target)}
                    onDelete={() => runSeq("Delete automation", (q) => removeAutomation(q, { track: t.id }, lane.automation))}
                    onDrivenBy={(label, input, min, max) => runSeq(label, (q) => setDrivenBy(q, { track: t.id }, lane.automation, input, min, max))}
                    onAddPoint={(e) => dblClickLane(e, t.id, lane.automation)}
                    onPointPress={(i, e, xScale) => pressPoint(e, { track: t.id }, lane.automation, i, lane.h, xScale)}
                    onPointDoubleClick={(i) => runSeq("Delete automation point", (q) => deletePoints(q, { track: t.id }, lane.automation, [i]))}
                    onPointMenu={(i, e) => pointMenu(e, { track: t.id }, lane.automation, i, t.name, length)} />
                ))}
              </div>
            );
          })}
          <div class="sq-overlay" style={{ left: `${HEADER_WIDTH}px`, height: `${Math.max(height, 1)}px` }}>
            {s.loops.map((l) => visible(l.start, l.end) && (l.start === l.end
              ? <div key={l.id} class={`sq-g-hold${sel.loop === l.id ? " on" : ""}`} style={{ left: `${toPx(l.start)}px` }} />
              : <div key={l.id} class={`sq-g-loop${sel.loop === l.id ? " on" : ""}`} style={{ left: `${toPx(l.start)}px`, width: `${toPx(l.end) - toPx(l.start)}px` }} />))}
            {s.markers.map((m) => visible(m.at, m.at) && <div key={m.id} class={`sq-g-marker ${m.type ?? "note"}`} style={{ left: `${toPx(m.at)}px`, ...(m.colour ? { borderColor: markerColourCss(m) } : {}) }} />)}
            {endX <= width && <div class="sq-pastend" style={{ left: `${Math.max(0, endX)}px` }} />}
            {playhead >= view.start && playhead <= view.end && <div class={`sq-ph-line${playing ? " playing" : ""}`} style={{ left: `${toPx(playhead)}px` }} />}
            {seqRazor.value && razorAt !== null && <div class="sq-razor-line" style={{ left: `${toPx(razorAt)}px` }} />}
            {marquee && (() => {
              const [a, b] = marquee.t0 <= marquee.t1 ? [marquee.t0, marquee.t1] : [marquee.t1, marquee.t0];
              const [lo, hi] = marquee.r0 <= marquee.r1 ? [marquee.r0, marquee.r1] : [marquee.r1, marquee.r0];
              const top = rows[lo]?.y ?? 0, bottom = (rows[hi]?.y ?? 0) + (rows[hi]?.h ?? 0);
              return <div class="sq-marquee" style={{ left: `${toPx(a)}px`, width: `${toPx(b) - toPx(a)}px`, top: `${top}px`, height: `${bottom - top}px` }} />;
            })()}
          </div>
        </div>
        <div class={`sq-fill${fillOver ? " over" : ""}`} title="Drop a sample here to add it on a new track" onPointerDown={(e) => e.button === 0 && select({ ...EMPTY_SELECTION })}>
          <div class="sq-fill-head">
            <button type="button" class="sq-ibtn" aria-label="Add audio track" title="Add audio track" disabled={!writable} onPointerDown={(e) => e.stopPropagation()} onClick={() => cmd.addTrackOf("audio")}><Icon name="plus" size={14} /></button>
          </div>
          <div class="sq-fill-lane">
            {s.tracks.length === 0 && <span class="sq-faint sq-fill-hint">No tracks. Drop a sample here, or add a track with +.</span>}
            {endX <= width && <div class="sq-pastend" style={{ left: `${Math.max(0, endX)}px` }} />}
            {ghost && ghost.ti === "new" && <div class="sq-ghost new" style={{ left: `${toPx(ghost.at)}px`, width: `${Math.max(40, toPx(ghost.at + ghost.length) - toPx(ghost.at))}px` }}>{ghost.text}</div>}
          </div>
        </div>
      </div>
      <TimelineZoomStrip view={view} limit={limit} length={length} zoomed={!!seqView.value} fmt={fmt} zoom={zoom} zoomToSelection={zoomSel} fit={fit} onView={(v) => (seqView.value = v)} />
      <div class="sq-readout" role="status" aria-label="At the playhead">
        {/* The colon only leads into something said about the playhead ("At 00:00.000:" and nothing after it, D22). */}
        <span class="sq-faint">At {fmt(playhead)}{readout.writing || readout.run || (playing && readout.tracks.length > 0) ? ":" : ""}</span>
        {readout.writing && <span class="sq-chip-r danger">● Writing automation</span>}
        {readout.run && <span class="sq-chip-r accent">{readout.run}</span>}
        {playing && readout.tracks.map((t, i) => (
          <span key={i} class={`sq-ro-track ${t.tone}`}><strong>{t.name}</strong> {t.state}</span>
        ))}
      </div>
      {hover && hoverClipAt && (
        <ClipHoverCard clip={hoverClipAt.clip} track={hoverClipAt.track} src={sourceOf(hoverClipAt.clip)} follows={!!clipFollows(s, hoverClipAt.clip.id, sourceOf)} x={hover.x} y={hover.y} time={fmt} />
      )}
      {menu && <ContextMenu entries={menu.entries} at={menu.at} label={menu.label} onClose={() => setMenu(null)} />}
    </div>
  );
}
