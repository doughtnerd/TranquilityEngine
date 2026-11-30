/**
 * A playlist instance's stingers (ADR 0343 "Stingers"): finding the one a trigger names (the playlist's, else an
 * embedded playlist's), the musical point it lands on (now, the next beat, bar or exit, or its Hit marker on the next
 * bar), the music runtime's decision table (`stingerPolicy.ts`: late, skip, repeat, steal), the stingers still sounding
 * and the outcome counts.
 */
import type { Entry, PlaylistAsset, PlaylistBody, SampleEntry, Stinger } from "../../../../engine/audio/playlist/types";
import { warnOnce } from "../core/handle";
import { decideStinger } from "../music/stingerPolicy";
import type { LiveNode } from "./liveNode";
import { linkedPlaylist } from "./loader";
import { MUSICAL_FALLBACK_NOTE, type MusicalClock } from "./musical";
import { sampleFacts } from "./sampleFacts";

/** What became of a stinger trigger: on its point, late (`ifLate`), skipped (`ifLate: "skip"`), dropped (a repeat or no point). */
export type StingerOutcome = "played" | "late" | "skipped" | "dropped";

/** What the stingers need of their instance. */
export interface StingerHost {
  readonly asset: PlaylistAsset;
  readonly path: string;
  readonly musical: MusicalClock;
  clock(): number;
  startOf(at: number | null): number;
  /** Resolves the stinger's entry to play from instance time `at` (named `where`); null when it plays nothing. */
  play(entry: Entry, at: number, where: string): LiveNode | null;
  /** A trigger's outcome, for the session's totals. */
  noteStinger(outcome: StingerOutcome): void;
}

export class InstanceStingers {
  private readonly live: { name: string; node: LiveNode; at: number }[] = [];
  private readonly lastPlayed = new Map<string, number>();
  /** Stinger outcomes since the instance started (`Audio.debug().music[].stingers`). */
  readonly counts: Record<StingerOutcome, number> = { played: 0, late: 0, skipped: 0, dropped: 0 };

  constructor(private readonly host: StingerHost) {}

  /** Any stinger still sounding. */
  get sounding(): boolean {
    for (const s of this.live) if (s.node.sounding) return true;
    return false;
  }

  /** The stingers accepted and still to end: each one's name and start. */
  queued(): readonly { readonly name: string; readonly at: number }[] {
    return this.live.filter((s) => s.node.sounding);
  }

  /**
   * Fires the stinger named `name` at `now`, or the playing entry's next `beat`, `bar` or `exit`, or with `hit` its
   * sample's Hit marker landing on the next bar; a point too close to play goes by `ifLate`, a repeat within
   * `dontRepeat` is dropped. With no musical clock a timed stinger plays at once (as a timed Switch change does). True
   * when it was accepted.
   */
  trigger(name: string): boolean {
    const host = this.host;
    const s = findStinger(host.asset, name, 0);
    if (!s) {
      warnOnce(`playlist:stinger:${host.path}:${name}`, `AudioPlaylistHandle.trigger: the playlist "${host.path}" has no stinger "${name}".`);
      return false;
    }
    const now = host.clock();
    const earliest = host.startOf(null);
    let point = earliest, nextPoint = Number.NaN;
    if (s.at !== "now") {
      const kind = s.at === "hit" ? "bar" : s.at;
      const lead = s.at === "hit" ? hitOffset(s.playlist, [host.path]) : 0;
      const clock = host.musical;
      const p1 = clock.nextBoundary(kind, earliest + lead);
      // The boundary the trigger meant is the first at or after now; when it can't be reached any more `ifLate` decides,
      // even when no boundary follows it (the playing entry's last beat or bar: `nextGrid` then has none to move to).
      const prev = clock.nextBoundary(kind, now);
      if (prev !== null && prev - lead < earliest - 1e-9) {
        point = prev - lead;
        nextPoint = p1 === null ? Number.NaN : p1 - lead;
      } else if (p1 === null) warnOnce(`playlist:stinger-when:${host.path}:${name}`, `[myco] ${host.path}: the stinger "${name}" at the next ${s.at} ${MUSICAL_FALLBACK_NOTE}.`);
      else {
        point = p1 - lead;
        const p2 = clock.nextBoundary(kind, p1 + 1e-4);
        nextPoint = p2 === null ? Number.NaN : p2 - lead;
      }
    }
    for (let k = this.live.length - 1; k >= 0; k--) if (!this.live[k]!.node.sounding) this.live.splice(k, 1);
    const d = decideStinger({
      now, earliest, point, nextPoint, ifTooLate: s.ifLate, dontRepeat: s.dontRepeat,
      lastPlayed: this.lastPlayed.get(name) ?? Number.NaN, sounding: this.live.length,
    });
    if (!d.play) { this.count(d.reason === "skip" ? "skipped" : "dropped"); return false; }
    if (d.steal) this.live.shift()?.node.stop(0.04);
    const node = host.play(s.playlist, d.at, `${host.path}/stinger:${name}`);
    if (!node) return false;
    this.lastPlayed.set(name, d.at);
    this.live.push({ name, node, at: d.at });
    this.count(d.late ? "late" : "played");
    return true;
  }

  update(now: number, dt: number): void {
    for (const s of this.live) s.node.update(now, dt);
  }

  release(): void {
    for (const s of this.live) s.node.release();
  }

  stop(fadeSeconds: number): void {
    for (const s of this.live) s.node.stop(fadeSeconds);
  }

  private count(outcome: StingerOutcome): void {
    this.counts[outcome]++;
    this.host.noteStinger(outcome);
  }
}

/** The stinger whose trigger is `name`: the playlist's own, else the first embedded playlist's (depth first). */
function findStinger(b: PlaylistBody, name: string, depth: number): Stinger | null {
  const own = b.stingers.find((s) => s.trigger === name);
  if (own || depth > 16) return own ?? null;
  for (const e of b.entries) {
    if (e.kind !== "embedded") continue;
    const s = findStinger(e.embedded, name, depth + 1);
    if (s) return s;
  }
  return null;
}

/** Seconds from the start of the first sample `entry` plays to its Hit marker (ADR 0342), 0 (one warning) without one. */
function hitOffset(entry: Entry, chain: readonly string[]): number {
  const sample = firstSample(entry, chain, 0);
  if (sample) {
    const facts = sampleFacts(sample.sample);
    const hit = facts.markers.find((m) => m.type === "hit");
    const from = sample.trim ? sample.trim[0] : facts.from;
    if (hit && hit.at >= from) return hit.at - from;
  }
  warnOnce(`playlist:stinger-hit:${chain[0]}`, `[myco] ${chain[0]}: a stinger at "hit" plays a sample without a Hit marker; it starts on the bar.`);
  return 0;
}

function firstSample(entry: Entry, chain: readonly string[], depth: number): SampleEntry | null {
  if (depth > 16) return null;
  if (entry.kind === "sample") return entry;
  if (entry.kind === "line") return null; // ADR 0354 §5: its file is known only when it is picked
  if (entry.kind === "generator") return null; // ADR 0360: a generator has no sample (nor a Hit marker)
  const body = entry.kind === "embedded" ? entry.embedded : linkedPlaylist(entry.playlist, chain);
  if (!body) return null;
  const next = entry.kind === "linked" ? [...chain, entry.playlist] : chain;
  for (const e of body.entries) {
    const s = firstSample(e, next, depth + 1);
    if (s) return s;
  }
  return null;
}
