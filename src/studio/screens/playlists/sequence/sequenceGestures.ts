// What the Sequence view's pointer gestures edit (ADR 0343, 0517; proto A3–A5, A12): a clip moved, trimmed or split, a
// clip's Amp envelope handle, automation keys, a loop, a marker and the sequence's end dragged, a loop drawn on the
// Loops row, a track's volume scrubbed, and drops from the
// Library (samples) and the Playlists tree (playlists) on a track or below the last one. Each gives the edit and its
// undo label; the view snaps the pointer's time, previews the edit while dragging and commits it once on release. Pure.
import type { CurveKey } from "../../../../engine/core/curve";
import type { Clip, PlaylistBody, SequenceLoop, SequenceSettings } from "../../../../engine/audio/playlist/types";
import { adsrHandleSpots, clipAdsr, dragAdsr, type AdsrHandle } from "./adsrModel";
import { movePoints, ownerOf, targetSpec, type AutomationOwner } from "./automationEdits";
import { accept } from "../../../../editor/editResult";
import { addLoop, moveLoop, moveMarker, setLoopEdge } from "./loopMarkerEdits";
import { addPlaylistClip, addSampleClip, addSampleOnNewTrack, moveClips, newTrack, setClipEffects, setClipLength, setSequenceLength, setTrack, splitClip, trimClipStart } from "./sequenceEdits";
import { clipLength, findClip, fitsTrack, kindRefusal, plural, type SeqEdit, type SourceFacts, type SourceOf } from "./sequenceModel";
import { playlistTitle } from "../playlistPaths";

/** An edit a gesture makes, with its undo label. */
export interface Gesture {
  readonly label: string;
  readonly edit: SeqEdit;
}

/** A part of a clip, a loop or a marker the pointer took. */
export type ClipPart = "body" | "start" | "end";

/**
 * A clip dragged: its body moves the clips `ids` so `clipId` starts at `to` and `rows` tracks down (a move to another
 * track says so); its start trims it to `to`; its end sets its length to end at `to`.
 */
export function clipDrag(seq: SequenceSettings, clipId: string, part: ClipPart, ids: readonly string[], to: number, rows: number, sourceOf: SourceOf): Gesture | null {
  const f = findClip(seq, clipId);
  if (!f) return null;
  if (part === "start") return { label: "Trim clip start", edit: (x) => trimClipStart(x, clipId, to, sourceOf) };
  if (part === "end") return { label: "Set clip length", edit: (x) => setClipLength(x, clipId, to - f.clip.at) };
  const dt = to - f.clip.at;
  const moved = moveClips(seq, ids, dt, rows);
  const changedTrack = "next" in moved && findClip(moved.next, clipId)?.ti !== f.ti;
  return { label: changedTrack ? "Move clip to track" : `Move ${plural(ids.length, "clip")}`, edit: (x) => moveClips(x, ids, dt, rows) };
}

/** The razor at `t` on a clip: split it there, refused outside it. */
export function razorSplit(seq: SequenceSettings, clipId: string, t: number, sourceOf: SourceOf): Gesture | { readonly refused: string } | null {
  const f = findClip(seq, clipId);
  if (!f) return null;
  const len = clipLength(f.clip, sourceOf(f.clip));
  if (t <= f.clip.at || t >= f.clip.at + len) return { refused: "Split point must be inside the clip" };
  return { label: "Split clip", edit: (x) => splitClip(x, clipId, t, sourceOf) };
}

/**
 * An Amp envelope handle of a clip drawn `box` big: the gesture for a drag of (dx, dy) px from where the handle is drawn
 * (the stages as the clip plays them; Hold kept clear of Attack, so the drag starts under the pointer). Null without an
 * Amp envelope.
 */
export function adsrDrag(clip: Clip, length: number, handle: AdsrHandle, box: { readonly width: number; readonly height: number }): ((dx: number, dy: number) => Gesture) | null {
  const env = clipAdsr(clip.effects);
  if (!env) return null;
  const w = Math.max(1, box.width);
  const spot = adsrHandleSpots(env.adsr, length, w)[handle];
  const start = [(spot[0] / w) * length, spot[1]] as const;
  return (dx, dy) => {
    const x = start[0] + (dx / w) * length;
    const y = start[1] - dy / Math.max(1, box.height - 20);
    const patch = dragAdsr(env.adsr, handle, x, Math.max(0, Math.min(1, y)), length);
    const effects = clip.effects.map((fx) => (fx.id === env.effect.id ? { ...fx, params: { ...fx.params, ...patch } } : fx));
    return { label: "Amp envelope", edit: (q) => setClipEffects(q, clip.id, effects) };
  };
}

/**
 * Keys `keys` of a lane dragged by key `index` (drawn `laneHeight` px tall): where that key is, where its owner starts
 * (a clip's lane is in clip time), and the gesture moving the keys so it lands at x, `dy` px up or down (a bool lane
 * steps on and off past a quarter of the lane). Null when the lane is gone.
 */
export function pointDrag(seq: SequenceSettings, owner: AutomationOwner, automation: string, index: number, keys: readonly number[], laneHeight: number):
  { readonly key: CurveKey; readonly origin: number; gesture(x: number, dy: number): Gesture } | null {
  const view = ownerOf(seq, owner);
  const lane = view?.automation.find((a) => a.id === automation);
  const spec = lane ? targetSpec(lane.target, view!.effects) : null;
  const key = lane?.curve[index];
  if (!lane || !spec || !key) return null;
  const label = keys.length > 1 ? "Move automation points" : "Move automation point";
  return {
    key,
    origin: "clip" in owner ? (findClip(seq, owner.clip)?.clip.at ?? 0) : 0,
    gesture: (x, dy) => {
      const dv = spec.bool ? (dy < -laneHeight / 4 ? 1 : dy > laneHeight / 4 ? -1 : 0) : (-dy / Math.max(1, laneHeight - 8)) * (spec.max - spec.min);
      return { label, edit: (q) => movePoints(q, owner, automation, keys, x - key[0], dv) };
    },
  };
}

/** A sequence loop dragged: its body to start at `to`, an edge to `to`. */
export function loopDrag(loop: SequenceLoop, part: ClipPart, to: number): Gesture {
  if (part === "body") return { label: "Move loop", edit: (q) => moveLoop(q, loop.id, to - loop.start) };
  return { label: "Resize loop", edit: (q) => setLoopEdge(q, loop.id, part, to) };
}

export const markerDrag = (id: string, at: number): Gesture => ({ label: "Move marker", edit: (q) => moveMarker(q, id, at) });
export const endDrag = (to: number): Gesture => ({ label: "Sequence length", edit: (q) => setSequenceLength(q, to) });

/** A loop drawn on the Loops row from `a` to `b` (the view previews it; its release adds it through the commands, selected). */
export const loopRowDrag = (a: number, b: number): Gesture => ({
  label: "Add loop",
  edit: (q) => {
    const r = addLoop(q, a, b);
    return "refused" in r ? r : accept(r.next.seq);
  },
});

/** A track header's volume scrubbed to `volume` dB. */
export const volumeDrag = (trackId: string, volume: number): Gesture => ({ label: "Track volume", edit: (q) => setTrack(q, trackId, { volume }) });

/** Where a drop lands: a track by index, or a new track below the last. */
export type DropRow = number | "new";

/** What a drop of a sample or a playlist over `row` would do, as the ghost says it (a track of the other kind refuses). */
export function dropHint(seq: SequenceSettings, row: DropRow, kind: "sample" | "playlist"): { readonly ok: boolean; readonly text: string } {
  const what = kind === "sample" ? { sample: "" } : { playlist: "" };
  const t = row === "new" ? null : seq.tracks[row];
  if (t && !fitsTrack(what, t)) return { ok: false, text: kindRefusal(t) };
  if (kind === "sample") return { ok: true, text: row === "new" ? "New audio track" : "Add clip" };
  return { ok: true, text: row === "new" ? "New playlist track" : "Add playlist clip" };
}

/** A drop's edit: its gesture and the clip it adds (to select), or why it's refused. */
export type DropResult = { readonly gesture: Gesture; added(next: SequenceSettings): { readonly clip: string; readonly track: string } | null } | { readonly refused: string };

/** A sample dropped at `at` on `row` (below the last track: on a new audio track). */
export function sampleDrop(seq: SequenceSettings, row: DropRow, sample: string, at: number, src: SourceFacts | null): DropResult {
  if (row === "new") {
    return {
      gesture: { label: "Add clip", edit: (q) => addSampleOnNewTrack(q, sample, at, src) },
      added: (x) => { const t = x.tracks[x.tracks.length - 1]; return t?.clips[0] ? { clip: t.clips[0].id, track: t.id } : null; },
    };
  }
  const t = seq.tracks[row];
  if (!t) return { refused: "that track isn't there" };
  if (t.kind === "playlist") return { refused: kindRefusal(t) };
  return {
    gesture: { label: "Add clip", edit: (q) => addSampleClip(q, t.id, sample, at, src) },
    added: (x) => { const nt = x.tracks[row]; const c = nt?.clips[nt.clips.length - 1]; return nt && c ? { clip: c.id, track: nt.id } : null; },
  };
}

/** A playlist dropped at `at` on `row` (below the last track: on a new playlist track); `self` is the sequence's file. */
export function playlistDrop(seq: SequenceSettings, row: DropRow, path: string, at: number, self: string, load: (path: string) => PlaylistBody | null): Gesture | { readonly refused: string } {
  if (row === "new") {
    return {
      label: "Add playlist clip",
      edit: (q) => {
        const t = newTrack(q, "playlist", playlistTitle(path));
        return addPlaylistClip({ ...q, tracks: [...q.tracks, t] }, t.id, path, at, self, load);
      },
    };
  }
  const t = seq.tracks[row];
  if (!t) return { refused: "that track isn't there" };
  if (t.kind !== "playlist") return { refused: kindRefusal(t) };
  return { label: "Add playlist clip", edit: (q) => addPlaylistClip(q, t.id, path, at, self, load) };
}
