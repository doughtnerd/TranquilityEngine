// What the Sequence view's menus and keys do (ADR 0343, 0517; proto A6–A8, A13): the context menus of a clip, an empty
// lane, a loop, a marker, a track and an automation point, the commands they share with the keyboard (copy, paste,
// duplicate, enable, delete, add a track or loop, automate a target), the edits the view's gestures and the Inspector's
// fields share with them (a track's toggles and order, automation points and lanes, a marker's name, the tempo, meter and
// length, a curve shown on a clip, a track's lanes opened), and the keyboard map. Each change is one labelled edit
// through the view's `SequenceRunner`, its label written here once; the selection, clipboard, razor and Write live in
// `sequenceState.ts`. No DOM: the view says where a menu opens and what its zoom and rename gestures do.
import type { CurveInterp } from "../../../../engine/core/curve";
import type { Automation, CurveInput, SequenceSettings } from "../../../../engine/audio/playlist/types";
import { accept } from "../../../../editor/editResult";
import { SEPARATOR, type MenuEntry } from "../../../../editor/widgets/ContextMenu";
import { addAutomation, addPoint, addVolumeEnvelope, deletePoints, ownerOf, removeAutomation, setDrivenBy, setPointShape, SHAPES, targetSpecs, writeAutomation, type AutomationOwner } from "./automationEdits";
import { clipFollows } from "./clipGeometry";
import { addLoop, addMarker, deleteLoops, deleteMarkers, makeHoldPoint, nudgeLoopsAndMarkers, renameMarker, setMarkerType } from "./loopMarkerEdits";
import { copySelection, paste, pasteLabel } from "./sequenceClipboard";
import {
  addTrack, deleteClips, duplicateClips, duplicateTrack, makeAsync, moveClips, moveClipsToAdjacentTrack, moveTrack, nudgeClipEdge, removeTracks, setMeter, setSequenceLength, setTempo, setTrack, splitClip,
  toggleClipsEnabled, trimToPlayhead,
} from "./sequenceEdits";
import { beatSeconds, beatsPerBar, MAX_BPM, MIN_BPM, nudgeStep, typedTempo, type SnapSetting } from "./sequenceGrid";
import { clipLength, clipName, findClip, plural, type SourceOf } from "./sequenceModel";
import type { SequenceRunner } from "./sequenceRunner";
import { clickClip, clickPoint, EMPTY_SELECTION, selectAll, selectLoop, selectMarker, selectTrack, type SeqSelection } from "./sequenceSelection";
import { playback, seqClipboard, seqOpenLanes, seqPlayhead, seqRazor, seqShownCurve, seqWrite } from "./sequenceState";
import { loopName } from "./timelineOverlays";

/** What the commands work on: the document's sequence, the selection, and where edits, selections and notes go. */
export interface SequenceCommandContext {
  readonly seq: SequenceSettings;
  readonly sel: SeqSelection;
  readonly writable: boolean;
  readonly sourceOf: SourceOf;
  readonly playhead: number;
  /** The sequence's length (a track's curves span it). */
  readonly length: number;
  readonly snap: SnapSetting;
  readonly runner: SequenceRunner;
  select(next: SeqSelection): void;
  notify(text: string): void;
  /** Open a curve owner's curves in the curve editor. */
  openCurves(owner: AutomationOwner, curveLength: number, title: string, lane?: string): void;
  /** Open sample in Samples (absent: not offered). */
  openSample?(sample: string): void;
}

/** A context menu's title and items. */
export interface SequenceMenu {
  readonly label: string;
  readonly entries: MenuEntry[];
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** What Enable/Disable does to the clips `ids`, as its menu item says it. */
function enableVerb(seq: SequenceSettings, ids: readonly string[]): "Enable" | "Disable" {
  const r = toggleClipsEnabled(seq, ids);
  return "next" in r && r.next.enabled ? "Enable" : "Disable";
}

/** The commands the menus and the keyboard share. */
export function sequenceCommands(ctx: SequenceCommandContext) {
  const { seq, sel, runner, select } = ctx;
  const { runSeq, runWith } = runner;

  const copyClips = (ids: readonly string[]) => {
    seqClipboard.value = copySelection(seq, { ...sel, focus: "clips", clips: [...ids] });
    const one = ids.length === 1 ? findClip(seq, ids[0]!) : null;
    ctx.notify(one ? `Copied ${clipName(one.clip)}` : `Copied ${ids.length} clips`);
  };

  /** Paste the clipboard on `track` at `at` (the selected lane takes copied curves); the pasted items are selected. */
  const pasteAt = (track: string | null, at: number) => {
    const c = seqClipboard.peek();
    if (!c) return;
    const lane = sel.points ? { owner: sel.points.owner, automation: sel.points.automation } : null;
    runWith(pasteLabel(c), (q) => paste(q, c, { playhead: at, track, lane }), (r) => {
      if (r.clips.length) select({ ...EMPTY_SELECTION, focus: "clips", clips: r.clips, track });
      else if (r.loop) select(selectLoop(sel, r.loop));
      else if (r.marker) select(selectMarker(sel, r.marker));
    });
  };

  const duplicate = (ids: readonly string[]) =>
    runWith(ids.length > 1 ? "Duplicate clips" : "Duplicate clip", (q) => {
      const r = duplicateClips(q, ids, ctx.sourceOf);
      return "refused" in r ? r : accept({ seq: r.next.seq, ids: r.next.ids });
    }, (r) => select({ ...EMPTY_SELECTION, focus: "clips", clips: r.ids, track: sel.track }));

  const toggleEnabled = (ids: readonly string[]) => {
    runWith(`${enableVerb(seq, ids)} ${plural(ids.length, "clip")}`, (q) => {
      const x = toggleClipsEnabled(q, ids);
      return "refused" in x ? x : accept({ seq: x.next.seq });
    });
  };

  const removeClips = (ids: readonly string[]) => {
    if (runSeq(ids.length > 1 ? "Delete clips" : "Delete clip", (q) => deleteClips(q, ids))) {
      select({ ...EMPTY_SELECTION, track: sel.track });
      ctx.notify(`Deleted ${plural(ids.length, "clip")} (Ctrl+Z to undo).`);
    }
  };

  const deleteTrack = (trackId: string) => {
    const t = seq.tracks.find((x) => x.id === trackId);
    if (t && runSeq("Delete track", (q) => removeTracks(q, [trackId]))) {
      select(EMPTY_SELECTION);
      ctx.notify(`Deleted ${t.name} (Ctrl+Z to undo).`);
    }
  };

  const addTrackOf = (kind: "audio" | "playlist") => runSeq(kind === "audio" ? "Add audio track" : "Add playlist track", (q) => addTrack(q, kind), (x) => select(selectTrack(x.tracks[x.tracks.length - 1]!.id)));

  /** A loop a bar long at the playhead, or a hold point there. */
  /** A loop from `a` to `b` (a hold point when they're the same); it becomes the selection. */
  const addLoopSpan = (a: number, b: number) => runWith(a === b ? "Add hold point" : "Add loop", (q) => addLoop(q, a, b), (r) => select(selectLoop(sel, r.id)));
  const addLoopAtPlayhead = (hold: boolean) => {
    const a = ctx.playhead;
    addLoopSpan(a, hold ? a : a + beatSeconds(seq.tempo) * beatsPerBar(seq.tempo));
  };

  const addMarkerAt = (t: number) => runWith("Add marker", (q) => addMarker(q, t), (r) => select(selectMarker(sel, r.id)));
  const addHoldAt = (t: number) => addLoopSpan(t, t);

  /** "Automate X" items for an owner (the targets it hasn't automated yet). */
  const automateItems = (owner: AutomationOwner, curveLength: number, only?: readonly string[]): MenuEntry[] => {
    const v = ownerOf(seq, owner);
    if (!v) return [];
    return targetSpecs(v.effects).filter((t) => !only || only.includes(t.target)).map((t) => ({
      id: `auto-${t.target}`,
      label: `Automate ${lowerFirst(t.name)}`,
      disabled: !ctx.writable || v.automation.some((a) => a.target === t.target),
      run: () => runWith(`Automate ${t.name}`, (q) => addAutomation(q, owner, t.target, curveLength), (r) => {
        if ("track" in owner) openLanes(owner.track);
        else showCurve(owner.clip, r.id);
      }),
    }));
  };

  /** Show curve `id` on clip `clipId` (drawn over the clip, its points editable there). */
  const showCurve = (clipId: string, id: string) => (seqShownCurve.value = { ...seqShownCurve.peek(), [clipId]: id });
  /** Open a track's automation lanes under it. */
  const openLanes = (trackId: string) => (seqOpenLanes.value = new Set([...seqOpenLanes.peek(), trackId]));
  const toggleLanes = (trackId: string) => {
    const next = new Set(seqOpenLanes.peek());
    if (next.has(trackId)) next.delete(trackId);
    else next.add(trackId);
    seqOpenLanes.value = next;
  };

  /** A volume envelope on a clip `length` long, its first point at (x, y); it shows on the clip. */
  const addEnvelope = (clipId: string, x: number, y: number, length: number) =>
    runWith("Add volume envelope", (q) => addVolumeEnvelope(q, clipId, x, y, length), (r) => showCurve(clipId, r.id));
  /** A point added to a curve at (x, y); it becomes the selection. */
  const addPointAt = (owner: AutomationOwner, automation: string, x: number, y: number) =>
    runWith("Add automation point", (q) => addPoint(q, owner, automation, x, y), (r) => select(clickPoint(EMPTY_SELECTION, owner, automation, r.index)));
  const removePoints = (owner: AutomationOwner, automation: string, keys: readonly number[]) =>
    runSeq(keys.length > 1 ? "Delete automation points" : "Delete automation point", (q) => deletePoints(q, owner, automation, keys));
  /** The segment shape after the points `keys`. */
  const shapePoints = (owner: AutomationOwner, automation: string, keys: readonly number[], shape: CurveInterp) =>
    runSeq(`Curve shape: ${SHAPES.find((x) => x.shape === shape)?.label ?? shape}`, (q) => setPointShape(q, owner, automation, keys, shape));
  const removeLane = (owner: AutomationOwner, automation: string) => runSeq("Delete automation", (q) => removeAutomation(q, owner, automation));
  const drivenBy = (owner: AutomationOwner, automation: string, label: string, input: CurveInput, min: number, max: number) =>
    runSeq(label, (q) => setDrivenBy(q, owner, automation, input, min, max));
  /** A control moved with Write armed while playing: the samples `w` written into its curve. True when it ran. */
  const writeCurve = (owner: AutomationOwner, target: Automation["target"], name: string, w: readonly (readonly [number, number])[]) =>
    runWith(`Write ${name} automation`, (q) => writeAutomation(q, owner, target, w));

  /** A track's Enabled, Mute or Solo flipped. */
  const toggleTrack = (trackId: string, field: "enabled" | "mute" | "solo") => {
    const t = seq.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const label = field === "enabled" ? (t.enabled ? "Disable track" : "Enable track") : field === "mute" ? (t.mute ? "Unmute" : "Mute") : t.solo ? "Unsolo" : "Solo";
    runSeq(label, (q) => setTrack(q, trackId, { [field]: !t[field] }));
  };
  const reorderTrack = (trackId: string, to: number) => runSeq("Reorder tracks", (q) => moveTrack(q, trackId, to));
  const renameMarkerTo = (id: string, name: string) => runSeq("Rename marker", (q) => renameMarker(q, id, name));
  const tempo = (bpm: number | null) => runSeq(bpm === null ? "No tempo" : "Tempo", (q) => setTempo(q, bpm));
  /** A tempo typed in a field: empty for none, else a BPM in range (anything else is a toast). */
  const typeTempo = (text: string) => {
    const typed = typedTempo(text);
    if (!typed) ctx.notify(`Not a valid tempo (${MIN_BPM}–${MAX_BPM} BPM)`);
    else if (typed.bpm !== null || seq.tempo) tempo(typed.bpm);
  };
  const meter = (m: string) => runSeq("Meter", (q) => setMeter(q, m));
  /** The sequence's end at `t` (at least 0.1 s). */
  const endAt = (t: number) => runSeq("Sequence length", (q) => setSequenceLength(q, Math.max(0.1, t)));
  /** The sequence's end a grid step (`big`: ten) earlier or later. */
  const nudgeEnd = (dir: -1 | 1, big: boolean) => endAt(ctx.length + nudgeStep(ctx.snap, seq.tempo) * (big ? 10 : 1) * dir);

  /** Delete what the selection focuses: points, a loop, a marker, the clips or the track. False with nothing to delete. */
  const deleteSelection = (): boolean => {
    if (sel.focus === "points" && sel.points) removePoints(sel.points.owner, sel.points.automation, sel.points.keys);
    else if (sel.focus === "loop" && sel.loop) runSeq("Delete loop", (q) => deleteLoops(q, [sel.loop!]));
    else if (sel.focus === "marker" && sel.marker) runSeq("Delete marker", (q) => deleteMarkers(q, [sel.marker!]));
    else if (sel.clips.length) removeClips(sel.clips);
    else if (sel.focus === "track" && sel.track) deleteTrack(sel.track);
    else return false;
    return true;
  };

  /** Nudge what the selection focuses by `dt` (Alt: a clip edge by one grid step; nothing selected: the playhead). */
  const nudge = (dir: -1 | 1, big: boolean, edge: "start" | "end" | null) => {
    const one = nudgeStep(ctx.snap, seq.tempo);
    const step = one * (big ? 10 : 1);
    if (edge && sel.clips.length) runSeq(edge === "start" ? "Trim clip start" : "Set clip length", (q) => nudgeClipEdge(q, sel.clips, edge, dir * one, ctx.sourceOf));
    else if (sel.focus === "clips" && sel.clips.length) runSeq("Nudge", (q) => moveClips(q, sel.clips, dir * step));
    else if (sel.focus === "loop" && sel.loop) runSeq("Nudge", (q) => nudgeLoopsAndMarkers(q, [sel.loop!], [], dir * step));
    else if (sel.focus === "marker" && sel.marker) runSeq("Nudge", (q) => nudgeLoopsAndMarkers(q, [], [sel.marker!], dir * step));
    else if (!playback.peek()) seqPlayhead.value = Math.max(0, ctx.playhead + dir * step);
  };

  return {
    copyClips, pasteAt, duplicate, toggleEnabled, removeClips, deleteTrack, addTrackOf, addLoopAtPlayhead, addMarkerAt, addHoldAt, addLoopSpan, automateItems, deleteSelection, nudge,
    showCurve, openLanes, toggleLanes, addEnvelope, addPointAt, removePoints, shapePoints, removeLane, drivenBy, writeCurve,
    toggleTrack, reorderTrack, renameMarkerTo, tempo, typeTempo, meter, endAt, nudgeEnd,
  };
}

export type SequenceCommands = ReturnType<typeof sequenceCommands>;

// --- context menus -------------------------------------------------------------------------------------------------------

/** A clip's menu at time `t` (the clip joins the selection unless it's in it). */
export function clipMenu(ctx: SequenceCommandContext, cmd: SequenceCommands, clipId: string, t: number): SequenceMenu | null {
  const { seq, sel, writable, sourceOf, runner } = ctx;
  const f = findClip(seq, clipId);
  if (!f) return null;
  const ids = sel.clips.includes(clipId) ? [...sel.clips] : [clipId];
  if (!sel.clips.includes(clipId)) ctx.select(clickClip(sel, clipId, f.track.id));
  const len = clipLength(f.clip, sourceOf(f.clip));
  const follows = !!clipFollows(seq, clipId, sourceOf);
  const open = ctx.openSample;
  return {
    label: "Clip",
    entries: [
      { kind: "group", label: ids.length > 1 ? `${ids.length} clips` : clipName(f.clip) },
      { id: "copy", label: "Copy", hint: "Ctrl+C", run: () => cmd.copyClips(ids) },
      { id: "paste", label: "Paste", hint: "Ctrl+V", disabled: !writable || !seqClipboard.peek(), run: () => cmd.pasteAt(f.track.id, t) },
      { id: "dup", label: "Duplicate", hint: "Ctrl+D", disabled: !writable, run: () => cmd.duplicate(ids) },
      { id: "split", label: "Split here", hint: "C", disabled: !writable || ids.length > 1, run: () => runner.runSeq("Split clip", (q) => splitClip(q, clipId, t, sourceOf)) },
      { id: "en", label: enableVerb(seq, ids), hint: "E", disabled: !writable, run: () => cmd.toggleEnabled(ids) },
      { id: "del", label: "Delete", hint: "Del", danger: true, disabled: !writable, run: () => cmd.removeClips(ids) },
      SEPARATOR,
      ...(f.clip.sample !== undefined && open ? [{ id: "samples", label: "Open sample in Samples", hint: "Ctrl+1", run: () => open(f.clip.sample!) }] : []),
      ...(follows ? [{ id: "async", label: "Make Async", title: "Let this clip loop on its own clock instead of following the clip before it on this track", disabled: !writable, run: () => runner.runSeq("Clip async", (q) => makeAsync(q, clipId)) }] : []),
      SEPARATOR,
      { id: "env", label: "Add volume envelope", disabled: !writable || f.clip.automation.some((a) => a.target === "volume"), run: () => cmd.addEnvelope(clipId, len / 2, 0, len) },
      { id: "automate", label: "Automate", submenu: cmd.automateItems({ clip: clipId }, len), run: () => {} },
      { id: "curves", label: "Edit curves…", run: () => ctx.openCurves({ clip: clipId }, len, clipName(f.clip)) },
    ],
  };
}

/** An empty lane's menu at time `t`: paste, add a marker or a hold point there. */
export function laneMenu(ctx: SequenceCommandContext, cmd: SequenceCommands, ti: number, t: number): SequenceMenu {
  const track = ctx.seq.tracks[ti];
  return {
    label: "Lane",
    entries: [
      { kind: "group", label: track?.name ?? "Lane" },
      { id: "paste", label: "Paste here", hint: "Ctrl+V", disabled: !ctx.writable || !seqClipboard.peek(), run: () => cmd.pasteAt(track?.id ?? null, t) },
      { id: "marker", label: "Add marker here", disabled: !ctx.writable, run: () => cmd.addMarkerAt(t) },
      { id: "hold", label: "Add hold point here", disabled: !ctx.writable, run: () => cmd.addHoldAt(t) },
    ],
  };
}

/** A sequence loop's or hold point's menu (it becomes the selection). */
export function loopMenu(ctx: SequenceCommandContext, id: string): SequenceMenu | null {
  const { seq, writable, runner } = ctx;
  const l = seq.loops.find((x) => x.id === id);
  if (!l) return null;
  ctx.select(selectLoop(ctx.sel, id));
  return {
    label: "Loop",
    entries: [
      { kind: "group", label: loopName(seq, id) },
      { id: "hold", label: "Make hold point", disabled: !writable || l.start === l.end, run: () => runner.runSeq("Make hold point", (q) => makeHoldPoint(q, id)) },
      { id: "copy", label: "Copy", hint: "Ctrl+C", run: () => { seqClipboard.value = copySelection(seq, selectLoop(EMPTY_SELECTION, id)); ctx.notify(`Copied ${loopName(seq, id)}`); } },
      SEPARATOR,
      { id: "del", label: l.start === l.end ? "Delete hold point" : "Delete loop", hint: "Del", danger: true, disabled: !writable, run: () => runner.runSeq("Delete loop", (q) => deleteLoops(q, [id])) },
    ],
  };
}

/** A marker's menu (it becomes the selection); Rename starts the view's rename field. */
export function markerMenu(ctx: SequenceCommandContext, id: string, rename: (id: string) => void): SequenceMenu | null {
  const { seq, writable, runner } = ctx;
  const m = seq.markers.find((x) => x.id === id);
  if (!m) return null;
  ctx.select(selectMarker(ctx.sel, id));
  const type = (t: "note" | "cue" | "exit" | "entry", label: string): MenuEntry => ({ id: t, label, checked: (m.type ?? "note") === t, disabled: !writable, run: () => runner.runSeq("Marker type", (q) => setMarkerType(q, id, t)) });
  return {
    label: "Marker",
    entries: [
      { kind: "group", label: m.name },
      { id: "rename", label: "Rename", hint: "F2", disabled: !writable, run: () => rename(id) },
      type("note", "Note"), type("cue", "Cue (reported to the game)"), type("exit", "Exit (music may leave here)"), type("entry", "Entry (lands on the Switch's beat or bar)"),
      { id: "copy", label: "Copy", hint: "Ctrl+C", run: () => { seqClipboard.value = copySelection(seq, selectMarker(EMPTY_SELECTION, id)); ctx.notify(`Copied marker ${m.name}`); } },
      SEPARATOR,
      { id: "del", label: "Delete marker", hint: "Del", danger: true, disabled: !writable, run: () => runner.runSeq("Delete marker", (q) => deleteMarkers(q, [id])) },
    ],
  };
}

/** A track's menu (it becomes the selection): enable, automate, duplicate, reorder, delete, add a track. */
export function trackMenu(ctx: SequenceCommandContext, cmd: SequenceCommands, trackId: string): SequenceMenu | null {
  const { seq, writable, runner } = ctx;
  const ti = seq.tracks.findIndex((t) => t.id === trackId);
  const t = seq.tracks[ti];
  if (!t) return null;
  ctx.select(selectTrack(trackId));
  const all = cmd.automateItems({ track: trackId }, ctx.length);
  return {
    label: "Track",
    entries: [
      { kind: "group", label: t.name },
      { id: "enable", label: t.enabled ? "Disable track" : "Enable track", disabled: !writable, run: () => cmd.toggleTrack(t.id, "enabled") },
      ...cmd.automateItems({ track: trackId }, ctx.length, ["enabled", "volume"]),
      { id: "automate", label: "Automate", submenu: all.filter((x) => !("id" in x) || (x.id !== "auto-enabled" && x.id !== "auto-volume")), run: () => {} },
      SEPARATOR,
      { id: "dup", label: "Duplicate track", disabled: !writable, run: () => runner.runSeq("Duplicate track", (q) => duplicateTrack(q, trackId)) },
      { id: "up", label: "Move up", hint: "drag the header", disabled: !writable || ti === 0, run: () => cmd.reorderTrack(trackId, ti - 1) },
      { id: "down", label: "Move down", disabled: !writable || ti === seq.tracks.length - 1, run: () => cmd.reorderTrack(trackId, ti + 1) },
      { id: "del", label: "Delete track", hint: "Del", danger: true, disabled: !writable, run: () => cmd.deleteTrack(trackId) },
      SEPARATOR,
      { id: "add", label: "Add audio track", disabled: !writable, run: () => cmd.addTrackOf("audio") },
    ],
  };
}

/** An automation point's menu: the segment shape of it (or of the selected points around it), the curve editor, copy, delete. */
export function pointMenu(ctx: SequenceCommandContext, cmd: SequenceCommands, owner: AutomationOwner, automation: string, index: number, title: string, curveLength: number): SequenceMenu {
  const { seq, sel, writable } = ctx;
  const keys = sel.points && sel.points.automation === automation && sel.points.keys.includes(index) ? sel.points.keys : [index];
  if (!(sel.points?.keys.includes(index))) ctx.select(clickPoint(sel, owner, automation, index));
  const shape = (sh: CurveInterp, label: string): MenuEntry => ({ id: sh, label, disabled: !writable, run: () => cmd.shapePoints(owner, automation, keys, sh) });
  return {
    label: "Segment shape",
    entries: [
      { kind: "group", label: keys.length > 1 ? `Shape · ${keys.length} points` : "Segment shape" },
      ...SHAPES.map((x) => shape(x.shape, x.label)),
      SEPARATOR,
      { id: "curves", label: "Open in curve editor…", run: () => ctx.openCurves(owner, curveLength, title) },
      { id: "copy", label: "Copy", hint: "Ctrl+C", run: () => (seqClipboard.value = copySelection(seq, { ...clickPoint(EMPTY_SELECTION, owner, automation, index), points: { owner, automation, keys: [...keys] } })) },
      { id: "delete", label: "Delete", hint: "Del", danger: true, disabled: !writable, run: () => cmd.removePoints(owner, automation, keys) },
    ],
  };
}

// --- the keyboard ------------------------------------------------------------------------------------------------------

/** A key press, as the timeline reads it. */
export interface SequenceKey {
  readonly key: string;
  /** Ctrl or ⌘. */
  readonly mod: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

/** The view's own gestures the keys reach: zoom, the menu (Escape closes it), the razor's hover, a marker's rename field. */
export interface SequenceKeyView {
  zoom(factor: number): void;
  fit(): void;
  zoomToSelection(): void;
  /** Close the open menu; false when none is open. */
  closeMenu(): boolean;
  /** The razor turned on or off (the hover card goes). */
  razorToggled(): void;
  renameMarker(id: string): void;
}

/** Do what `k` does on the timeline; false when it does nothing (the key goes on to the page). */
export function sequenceKey(ctx: SequenceCommandContext, cmd: SequenceCommands, k: SequenceKey, view: SequenceKeyView): boolean {
  const { seq, sel, runner, playhead } = ctx;
  const key = k.key;
  const lower = key.toLowerCase();
  if (k.mod) {
    if (lower === "a") return ctx.select(selectAll(seq, sel)), true;
    if (lower === "c") {
      const c = copySelection(seq, sel);
      if (c) {
        seqClipboard.value = c;
        if (sel.focus === "clips" && sel.clips.length) cmd.copyClips(sel.clips);
      }
      return true;
    }
    if (lower === "v") {
      cmd.pasteAt(sel.track ?? (sel.clips[0] ? findClip(seq, sel.clips[0])?.track.id ?? null : null), playhead);
      return true;
    }
    if (lower === "d") return sel.clips.length ? (cmd.duplicate(sel.clips), true) : false;
    if (key === "1" && sel.clips.length === 1 && ctx.openSample) {
      const c = findClip(seq, sel.clips[0]!)?.clip;
      if (c?.sample !== undefined) return ctx.openSample(c.sample), true;
    }
    return false;
  }
  if (key === "Delete" || key === "Backspace") return cmd.deleteSelection();
  if (key === "Escape") {
    // The prototype's cascade: points, then a menu, then razor, then the selection.
    if (sel.points) ctx.select({ ...sel, points: null, focus: sel.clips.length ? "clips" : sel.track ? "track" : "sequence" });
    else if (view.closeMenu()) return true;
    else if (seqRazor.peek()) seqRazor.value = false;
    else ctx.select({ ...EMPTY_SELECTION });
    return true;
  }
  if (lower === "c" && !k.alt) return (seqRazor.value = !seqRazor.peek()), view.razorToggled(), true;
  if (lower === "w" && !k.alt) return (seqWrite.value = !seqWrite.peek()), true;
  if (lower === "e" && sel.clips.length) return cmd.toggleEnabled(sel.clips), true;
  if (key === "F2" && sel.focus === "marker" && sel.marker) return view.renameMarker(sel.marker), true;
  if (key === "[" && sel.clips.length === 1) return runner.runSeq("Trim start to playhead", (q) => trimToPlayhead(q, sel.clips[0]!, playhead, "start", ctx.sourceOf)), true;
  if (key === "]" && sel.clips.length === 1) return runner.runSeq("Trim end to playhead", (q) => trimToPlayhead(q, sel.clips[0]!, playhead, "end", ctx.sourceOf)), true;
  if (key === "=" || key === "+") return view.zoom(1.5), true;
  if (key === "-") return view.zoom(1 / 1.5), true;
  if (key === "0") return view.fit(), true;
  if (lower === "z") return view.zoomToSelection(), true;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    cmd.nudge(key === "ArrowLeft" ? -1 : 1, k.shift, k.alt ? (k.shift ? "start" : "end") : null);
    return true;
  }
  if ((key === "ArrowUp" || key === "ArrowDown") && sel.clips.length) return runner.runSeq("Move clip to track", (q) => moveClipsToAdjacentTrack(q, sel.clips, key === "ArrowUp" ? -1 : 1)), true;
  return false;
}
