// ADR 0343 "Sequence" (the musical clock), split out of `sequence.ts` by ADR 0535: a playing sequence's answers as a
// `MusicalSource`, read from its playhead's moves (the kept past, the plan, then a prediction on a clone): the sequence's
// tempo (else a forward sync clip's sample tempo where one plays), the position heard at a time, the next grid point,
// and `exit`, the next sequence `exit` marker or Exit marker of a forward sync clip's sample, else the next loop wrap.
// The sequence node hands it what it reads through `SequenceClockHost` (the node rebuilds these on a reload) and keeps
// `seek`, which moves its playhead.
import { nextGridSeconds, type SegmentGrid } from "../../../../engine/audio/musicGrid";
import type { GridSpec } from "../../../../engine/core/musicEvents";
import type { SequenceMarker } from "../../../../engine/audio/playlist/types";
import { clipTimesOf, pieceAt } from "./clipMap";
import type { MusicalBoundary, MusicalPosition } from "./musical";
import { EPS, type SeqClip } from "./sequenceClip";
import type { Playhead, PlayheadMove } from "./sequencePlayhead";
import { positionOn } from "./voiceMusical";

/** How far a boundary question looks ahead of the plan, heard seconds. */
const PREDICT_SECONDS = 256;

/** Heard seconds a playhead move ends at. */
export function moveEnd(m: PlayheadMove): number {
  return m.kind === "run" ? m.at + (m.to - m.from) : m.at;
}

/** What the clock reads of its sequence, as it is now. */
export interface SequenceClockHost {
  /** The sequence's own tempo grid, or null. */
  grid(): SegmentGrid | null;
  clips(): readonly SeqClip[];
  /** The sequence's markers. */
  markers(): readonly SequenceMarker[];
  /** The playhead's kept past and plan, oldest first. */
  history(): readonly PlayheadMove[];
  playhead(): Playhead;
  /** Whether playhead loop `i` is active (the prediction advances a clone with it). */
  isActive(i: number): boolean;
  /** The heard clock now. */
  clock(): number;
}

/** A sequence's musical clock. */
export class SequenceClock {
  private readonly scratch: number[] = [];

  constructor(private readonly host: SequenceClockHost) {}

  /** A tempo: the sequence's own, else a sync clip's sample tempo (ADR 0343: "its sequence's tempo, else its sync sample's"). */
  get hasGrid(): boolean {
    return this.host.grid() !== null || this.host.clips().some((c) => c.sync && !c.reversed && c.facts?.grid);
  }

  /** Whether an `exit` boundary comes from Exit markers (the sequence's, or a forward sync clip's sample's). */
  hasExits(): boolean {
    if (this.host.markers().some((m) => m.type === "exit")) return true;
    return this.host.clips().some((c) => c.sync && !c.reversed && c.markers.some((m) => m.type === "exit"));
  }

  nextBoundary(kind: MusicalBoundary, from: number): number | null {
    if (kind === "exit") {
      if (this.hasExits()) return this.firstHeard(from, (s) => this.nextExit(s));
      // No Exit marker: the next loop wrap.
      let out: number | null = null;
      this.walk(from, (m) => (m.kind === "jump" && m.why === "wrap" && m.at >= from - EPS ? ((out = m.at), true) : false));
      return out;
    }
    if (!this.hasGrid) return null;
    return this.firstHeard(from, (s) => this.nextPoint(s, kind));
  }

  secondsPerBeat(): number | null {
    const grid = this.host.grid();
    if (grid) return 60 / grid.bpm[0]!;
    const p = this.hasGrid ? this.positionAt(this.host.clock()) : null;
    return p && p.tempo > 0 ? 60 / p.tempo : null;
  }

  positionAt(time: number): MusicalPosition | null {
    if (!this.hasGrid) return null;
    const s = this.sequenceAt(time);
    return Number.isFinite(s) ? this.positionAtSeq(s) : null;
  }

  nextGrid(spec: GridSpec, from: number): { time: number; bar: number; beat: number } | null {
    if (!this.hasGrid) return null;
    let point = Number.NaN;
    const t = this.firstHeard(from, (s) => (point = this.nextPoint(s, spec)));
    if (t === null) return null;
    const p = this.positionAtSeq(point + 1e-9);
    return p ? { time: t, bar: p.bar, beat: p.beat } : null;
  }

  /** The sync clip with a sample tempo holding sequence time `s` (the higher track first), else the next one after `s`. */
  private tempoClip(s: number, after: boolean): SeqClip | null {
    let next: SeqClip | null = null;
    for (const c of this.host.clips()) {
      if (!c.sync || !c.geo || !c.facts?.grid || c.reversed) continue;
      if (s >= c.start - EPS && s < c.end - EPS) return c;
      if (after && c.start > s && (!next || c.start < next.start)) next = c;
    }
    return next;
  }

  /** Sequence seconds of the first grid point of `spec` at or after `s` (NaN: none). */
  private nextPoint(s: number, spec: GridSpec): number {
    const grid = this.host.grid();
    if (grid) return nextGridSeconds(grid, s, spec);
    const c = this.tempoClip(s, true);
    if (!c) return Number.NaN;
    const g = c.facts!.grid!;
    let u = Math.max(0, s - c.start);
    for (let guard = 0; guard < 4096; guard++) {
      const p = pieceAt(c.geo!, u);
      if (!p) return Number.NaN;
      if (p.sample !== null) {
        const x = nextGridSeconds(g, p.sample + (u - p.from), spec);
        if (x < p.sample + (p.to - p.from) - EPS) return c.start + p.from + (x - p.sample);
      }
      u = p.to;
    }
    return Number.NaN;
  }

  /** The musical position at sequence seconds `s`. */
  private positionAtSeq(s: number): MusicalPosition | null {
    const grid = this.host.grid();
    if (grid) return positionOn(grid, s);
    const c = this.tempoClip(s, false);
    if (!c) return null;
    const p = pieceAt(c.geo!, s - c.start);
    return p && p.sample !== null ? positionOn(c.facts!.grid!, p.sample + (s - c.start - p.from)) : null;
  }

  /** Walks the playhead's moves at or after heard `from` (the kept past, the plan, then a prediction) until `visit` says stop. */
  private walk(from: number, visit: (m: PlayheadMove) => boolean): void {
    for (const m of this.host.history()) if (moveEnd(m) >= from - EPS && visit(m)) return;
    const p = this.host.playhead().clone();
    const moves: PlayheadMove[] = [];
    const isActive = (i: number) => this.host.isActive(i);
    for (let k = 0; k < PREDICT_SECONDS / 4 && !p.ended; k++) {
      moves.length = 0;
      p.advance(p.time + 4, isActive, moves);
      for (const m of moves) if (moveEnd(m) >= from - EPS && visit(m)) return;
    }
  }

  /** The first heard time at or after `from` whose sequence time is a point of `next` (sequence seconds at or after s; NaN none). */
  private firstHeard(from: number, next: (s: number) => number): number | null {
    let out: number | null = null;
    this.walk(from, (m) => {
      if (m.kind !== "run") return false;
      const a = Math.max(from, m.at);
      const s = m.from + (a - m.at);
      if (s >= m.to - EPS) return false;
      const p = next(s);
      // A point at the run's very end counts (an Exit marker at the sequence's end, or at a loop's end where it wraps).
      if (Number.isFinite(p) && p <= m.to + EPS) { out = m.at + (p - m.from); return true; }
      return false;
    });
    return out;
  }

  /** Sequence seconds of the first Exit point at or after `s`: sequence `exit` markers and sync clips' sample Exit markers. */
  private nextExit(s: number): number {
    let best = Number.POSITIVE_INFINITY;
    for (const mk of this.host.markers()) if (mk.type === "exit" && mk.at >= s - EPS && mk.at < best) best = mk.at;
    for (const c of this.host.clips()) {
      if (!c.sync || !c.geo || c.end < s || c.reversed) continue;
      for (const mk of c.markers) {
        if (mk.type !== "exit") continue;
        this.scratch.length = 0;
        for (const u of clipTimesOf(c.geo, mk.at, Math.max(0, s - c.start), c.geo.length, this.scratch)) if (c.start + u < best) best = c.start + u;
      }
    }
    return best;
  }

  /** Sequence seconds heard at `time`, NaN when unknown (before the kept past, or past the end). */
  private sequenceAt(time: number): number {
    const history = this.host.history();
    const first = history[0];
    if (!first || time < first.at - EPS) return Number.NaN;
    if (time <= this.host.playhead().time + EPS) {
      // The kept past and the plan: the last move at or before `time` says where the playhead is.
      let s = Number.NaN;
      for (const m of history) {
        if (m.at > time + EPS) break;
        if (m.kind === "run") s = time <= moveEnd(m) ? m.from + (time - m.at) : m.to;
        else s = m.kind === "jump" ? m.to : m.position;
      }
      return s;
    }
    let s = Number.NaN;
    this.walk(time, (m) => {
      if (m.kind === "run" && time >= m.at - EPS && time <= moveEnd(m) + EPS) { s = m.from + (time - m.at); return true; }
      if (m.kind === "park" && time >= m.at - EPS) { s = m.position; return true; }
      return m.at > time + EPS;
    });
    return s;
  }
}
