// ADR 0343 "Sequence", ADR 0362, split out of `sequence.ts` by ADR 0535: one clip of a playing sequence (`SeqClip`) and
// the questions about its timing that read nothing but the clip: the loop it plays (the sample's first loop with the
// clip's override, `withLoopOverride`), and on its clip map (`clipMap.ts`), mirrored for a reversed clip, the stretch a
// voice plays from a clip time without a jump, where that piece ends, where a sample time is heard, and where a sync
// clip's inactive `finish` loop leaves. Pure: the sequence node keeps the clip's voices and the playhead.
import type { AmpStages } from "../../../../engine/audio/effects/ampEnvelope";
import type { Effect } from "../../../../engine/audio/effects/types";
import { withLoopOverride } from "../../../../engine/audio/playlist/loopBehaviour";
import type { Clip, LoopBehaviour, Track } from "../../../../engine/audio/playlist/types";
import { clipTimesOf, pieceAt, type ClipGeometry } from "./clipMap";
import type { TimeAuto } from "./levelAutomation";
import type { Ctx, LiveNode, PVoice } from "./liveNode";
import type { FactMarker, SampleFacts } from "./sampleFacts";

/** Float noise allowed comparing seconds. */
export const EPS = 1e-9;
/** ADR 0362: how far before a mirrored clip time a reversed clip looks up its forward piece (the piece it reads down through). */
const MIRROR = 1e-7;

/** A clip's loop as it plays: region (sample seconds) and behaviour. */
export interface SeqClipLoop {
  readonly start: number;
  readonly end: number;
  readonly behaviour: LoopBehaviour;
}

/** One clip of a playing sequence. */
export interface SeqClip {
  readonly clip: Clip;
  readonly track: Track;
  /** Its place among the sequence's clips, in file order over all tracks. */
  readonly index: number;
  /** Sequence seconds the clip starts and ends at (end Infinity: a playlist clip of its natural length). */
  readonly start: number;
  readonly end: number;
  readonly sync: boolean;
  readonly audible: boolean;
  readonly facts: SampleFacts | null;
  readonly geo: ClipGeometry | null;
  /** The clip's first loop with its override, or null. */
  readonly loop: SeqClipLoop | null;
  /** Visible sample markers. */
  readonly markers: readonly FactMarker[];
  readonly ctx: Ctx;
  readonly time: readonly TimeAuto[];
  /** The playhead is inside the clip (its voices are managed). */
  inside: boolean;
  voice: PVoice | null;
  /** Sequence seconds the current piece ends at (sync sample clips). */
  pieceTo: number;
  node: LiveNode | null;
  /** The playhead loop it drives, -1: none. */
  driving: number;
  /** ADR 0362: a sample clip played backwards. */
  readonly reversed: boolean;
  /** ADR 0362: its first enabled Amp envelope's stages, or null. */
  readonly envelope: AmpStages | null;
}

/** The loop a sample clip plays: its sample's first loop with the clip's override of it (null without loops). */
export function clipLoopOf(clip: Clip, facts: SampleFacts): SeqClipLoop | null {
  const first = facts.loops[0];
  if (!first) return null;
  const merged = withLoopOverride({ ...first.behaviour, start: first.start, end: first.end }, clip.loops[first.id]);
  const { start, end, ...behaviour } = merged;
  return { start, end, behaviour };
}

/**
 * The stretch of sample a sync clip's voice plays from clip time `u` without a jump: its `trim` (source seconds, read
 * from `trim[0]` up, or for a reversed clip from `trim[1]` down) and the clip time it ends at; null where the clip
 * plays nothing there (silence, a hold). A reversed clip mirrors the map: clip time `u` plays the forward map at
 * `length - u`, backwards (ADR 0362).
 */
export function pieceRun(c: SeqClip, u: number): { trim: [number, number]; to: number } | null {
  const g = c.geo!;
  if (!c.reversed) {
    const piece = pieceAt(g, u);
    if (!piece || piece.sample === null) return null;
    const from = piece.sample + (u - piece.from);
    return { trim: [from, piece.sample + (piece.to - piece.from)], to: piece.to };
  }
  // The sample's length not known yet (its data still loading): read down from its end.
  if (!Number.isFinite(g.length)) return { trim: [g.offset, Number.POSITIVE_INFINITY], to: Number.POSITIVE_INFINITY };
  const v = g.length - u - MIRROR;
  const piece = pieceAt(g, v);
  if (!piece || piece.sample === null) return null;
  return { trim: [piece.sample, piece.sample + (v + MIRROR - piece.from)], to: g.length - piece.from };
}

/** The clip time a sync clip's current piece ends at, from clip time `u` (Infinity outside the clip). */
export function pieceEnd(c: SeqClip, u: number): number {
  const g = c.geo!;
  if (!c.reversed) {
    const piece = pieceAt(g, u);
    return piece ? piece.to : Number.POSITIVE_INFINITY;
  }
  const piece = Number.isFinite(g.length) ? pieceAt(g, g.length - u - MIRROR) : null;
  return piece ? g.length - piece.from : Number.POSITIVE_INFINITY;
}

/**
 * The clip times in `[u0, u1)` where sample time `at` of clip `c` is heard (ADR 0362: mirrored for a reversed clip), in
 * order. Written into `scratch` (cleared first) for a forward clip.
 */
export function markerTimes(c: SeqClip, at: number, u0: number, u1: number, scratch: number[]): number[] {
  scratch.length = 0;
  if (!c.reversed) return clipTimesOf(c.geo!, at, u0, u1, scratch);
  const L = c.geo!.length;
  return clipTimesOf(c.geo!, at, L - u1, L - u0, scratch).map((u) => L - u).filter((u) => u >= u0 - EPS && u < u1 - EPS).sort((x, y) => x - y);
}

/**
 * The next sequence time at or after `from` where a sync clip's inactive `finish` loop leaves: an Exit marker in the
 * pass, else the pass's end.
 */
export function syncExitAfter(c: SeqClip, from: number, scratch: number[]): number {
  const g = c.geo!;
  const passLen = g.loop!.end - g.loop!.start;
  // ADR 0362: reversed, the passes the loop wraps on run from the mirrored tail's end to the mirrored first pass.
  const last = c.reversed ? g.length - g.firstPassEnd : g.tailStart;
  let best = c.start + last;
  for (let k = 0; k <= g.extraPasses; k++) {
    const b = c.start + (c.reversed ? g.length - g.tailStart + k * passLen : g.firstPassEnd + k * passLen);
    if (b >= from - EPS && b < best) best = b;
  }
  const u = from - c.start;
  for (const m of c.markers) {
    if (m.type !== "exit" || m.at < g.loop!.start - EPS || m.at >= g.loop!.end - EPS) continue;
    for (const t of markerTimes(c, m.at, u, last, scratch)) if (c.start + t < best) best = c.start + t;
  }
  return best;
}

const envelopeless = new WeakMap<readonly Effect[], readonly Effect[]>();
/** A clip's chain without its Amp envelopes (they run on its voices), the same list while it holds none (by identity). */
export function withoutEnvelopes(effects: readonly Effect[]): readonly Effect[] {
  if (!effects.some((e) => e.type === "envelope")) return effects;
  let hit = envelopeless.get(effects);
  if (!hit) envelopeless.set(effects, (hit = effects.filter((e) => e.type !== "envelope")));
  return hit;
}
