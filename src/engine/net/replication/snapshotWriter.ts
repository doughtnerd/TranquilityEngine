/**
 * One connection's snapshot for a sent tick (ADR 0334, 0402; the layout and the budget rules are at the top of
 * `server.ts`): the states of the ghosts whose spawn and current layout the client acked, delta-coded against each
 * one's baseline, in one part, or in several when they don't fit one datagram (filled first-fit by priority from last
 * tick's sizes). It records what each part carried in the connection's records, for the acks.
 */
import { BitWriterImpl } from "../bits";
import type { ServerGhost } from "./ghosts";
import { sameState } from "./layout";
import type { PeerState, Sent } from "./peerRecords";
import { BASELINE_WINDOW, MAX_SNAPSHOT_PARTS } from "./wire";

/** What a part's header can take besides its states: the part index, the baseline gap and the count. */
export const PART_HEADER_BITS = 12 * 8;
/** How many of the newest parts a planned item may go in. */
const FIT_LOOKBACK = 4;
/** Slack per ghost in a plan: its id gap in a part can be a byte longer than in the whole snapshot. */
const ID_SLACK_BITS = 8;

/** @internal What the snapshot writer needs of the connection it writes for. */
export interface SnapshotTarget {
  readonly records: PeerState;
  /** The newest snapshot tick the client acked (0: none). */
  readonly lastAckedTick: number;
  /** The largest body one datagram carries, or undefined when unreliable messages go over a stream (ADR 0333). */
  readonly datagramBodyBytes: number | undefined;
}

/** One written part: its bytes and bits, each ghost's bits, and what it carried. */
interface Written {
  readonly bytes: Uint8Array;
  readonly bits: number;
  readonly costs: Map<number, number>;
  readonly sent: Sent;
  readonly ghosts: readonly ServerGhost[];
}

/**
 * @internal Write one connection's snapshot parts for `tick` within `budgetBytes` (at least one part, maybe empty),
 * and remember what each carried.
 */
export function writeSnapshot(target: SnapshotTarget, ghostOf: (id: number) => ServerGhost | undefined, tick: number, budgetBytes: number): Uint8Array[] {
  const ps = target.records;
  const ack = target.lastAckedTick;
  const base = ack > 0 && tick - ack <= BASELINE_WINDOW ? ack : 0;
  const all: ServerGhost[] = [];
  for (const [id, pg] of ps.known) {
    const g = ghostOf(id);
    if (g && pg.spawnAcked && pg.layoutAcked >= g.layoutVersion) all.push(g);
  }
  all.sort((a, b) => a.id - b.id); // ghosts back in relevance were added out of order
  // A part fits one datagram while the connection has a datagram path (ADR 0333); a tick holds
  // at most the budget in all. Without one, a tick is one part of up to the budget.
  const datagram = target.datagramBodyBytes;
  const partBits = Math.min(budgetBytes, datagram ?? Infinity) * 8;
  const maxParts = datagram === undefined ? 1 : Math.min(MAX_SNAPSHOT_PARTS, Math.max(1, Math.floor((budgetBytes * 8) / partBits)));

  let parts: Written[] | null = null;
  if (!(ps.lastFullBits > partBits && ps.lastCosts.size > 0)) {
    // Write it whole: the common case, one part. Its sizes plan the parts if it doesn't fit.
    const full = write(ps, tick, base, 0, all);
    ps.lastFullBits = full.bits;
    ps.lastCosts = new Map(full.costs);
    if (full.bits <= partBits) parts = [full];
  }
  if (!parts) {
    // Over a part last time too: plan from last tick's sizes (a ghost not measured then is costed
    // as the largest one, to stay safe), instead of writing everything to measure.
    let fallback = 0;
    for (const bits of ps.lastCosts.values()) if (bits > fallback) fallback = bits;
    const plan = pack(ps, tick, all, fallback, partBits, maxParts);
    parts = plan.plans.map((p, i) => writeWithin(ps, tick, base, i, p, partBits, plan.rank));
    const placedAll = plan.placed === all.length && parts.every((part, i) => part.ghosts.length === plan.plans[i].length);
    for (const part of parts) for (const [id, bits] of part.costs) ps.lastCosts.set(id, bits);
    // Everything went: what it took is what a whole write would (about), so once it fits a part
    // again the next tick writes it whole, in one part.
    if (placedAll) ps.lastFullBits = parts.reduce((n, part) => n + part.bits, 0) - (parts.length - 1) * PART_HEADER_BITS;
  }
  for (const part of parts) {
    for (const id of part.sent.states.keys()) {
      ps.known.get(id)!.lastSentTick = tick;
      const g = ghostOf(id);
      if (g) ps.typeBits.set(g.type, (ps.typeBits.get(g.type) ?? 0) + (part.costs.get(id) ?? 0));
    }
  }
  ps.history.set(tick, parts.map((part) => part.sent));
  for (const t of ps.history.keys()) if (t < tick - BASELINE_WINDOW) ps.history.delete(t);
  return parts.map((part) => part.bytes);
}

/**
 * Fill parts first-fit in priority order (ADR 0334): the ghosts unsent longest, times their
 * importance. Sizes come from `ps.lastCosts` (`fallback` for a ghost not in it).
 */
function pack(ps: PeerState, tick: number, all: readonly ServerGhost[], fallback: number, partBits: number, maxParts: number) {
  const cap = partBits * 0.95;
  interface Bin {
    readonly ghosts: ServerGhost[];
    used: number;
  }
  const bins: Bin[] = [];
  const open = (): Bin | null => {
    if (bins.length >= maxParts) return null;
    const bin: Bin = { ghosts: [], used: PART_HEADER_BITS };
    bins.push(bin);
    return bin;
  };
  // First fit among the last few parts only: earlier ones are about full, and scanning them all
  // for every ghost is quadratic in the part count.
  const fit = (cost: number): Bin | null => {
    for (let i = Math.max(0, bins.length - FIT_LOOKBACK); i < bins.length; i++) if (bins[i].used + cost <= cap) return bins[i];
    const bin = open();
    return bin && bin.used + cost <= cap ? bin : null;
  };
  // Sort keys worked out once: staleness times importance.
  const keyed = all.map((g) => ({ g, score: (tick - ps.known.get(g.id)!.lastSentTick) * Math.max(0, g.rep.importance) }));
  keyed.sort((a, b) => b.score - a.score || a.g.id - b.g.id);
  const ranked = keyed.map((k) => k.g);
  const rank = new Map(ranked.map((g, i) => [g.id, i]));
  let placed = 0;
  for (const g of ranked) {
    const cost = (ps.lastCosts.get(g.id) ?? fallback) + ID_SLACK_BITS;
    let bin = fit(cost);
    // Always at least one ghost, even one bigger than a part (that message goes over the socket,
    // ADR 0333; if it arrives after the next tick's datagrams it's stale and dropped, ADR 0402).
    if (!bin && placed === 0) bin = bins.find((b) => b.used === PART_HEADER_BITS) ?? open() ?? bins[0];
    if (!bin) continue;
    bin.ghosts.push(g);
    bin.used += cost;
    placed++;
  }
  const plans: ServerGhost[][] = bins.filter((b) => b.ghosts.length > 0).map((b) => b.ghosts.sort((x, y) => x.id - y.id));
  if (plans.length === 0) plans.push([]); // a tick always sends one
  return { plans, rank, placed };
}

/**
 * Write part `part` with `ghosts`; one that comes out over `partBits` (the plan's sizes were off)
 * sheds its lowest-priority ghosts (`rank`) and is written again. A single ghost is kept, however big.
 */
function writeWithin(ps: PeerState, tick: number, base: number, part: number, ghosts: readonly ServerGhost[], partBits: number, rank: ReadonlyMap<number, number>): Written {
  let written = write(ps, tick, base, part, ghosts);
  for (let tries = 0; written.bits > partBits && ghosts.length > 1 && tries < 3; tries++) {
    let excess = written.bits - partBits * 0.95;
    const keep = new Set(ghosts);
    for (const g of [...ghosts].sort((a, b) => rank.get(b.id)! - rank.get(a.id)!)) {
      if (excess <= 0 || keep.size <= 1) break;
      keep.delete(g);
      excess -= written.costs.get(g.id) ?? 0;
    }
    ghosts = ghosts.filter((g) => keep.has(g));
    written = write(ps, tick, base, part, ghosts);
  }
  return written;
}

/** Write one snapshot part (the layout at the top of `server.ts`): `ghosts`' states. Each ghost's bits are in `costs`. */
function write(ps: PeerState, tick: number, base: number, part: number, ghosts: readonly ServerGhost[]): Written {
  const w = new BitWriterImpl(256);
  const sent: Sent = { states: new Map(), layouts: new Map() };
  const costs = new Map<number, number>();
  w.writeVarUint(part);
  w.writeVarUint(base ? tick - base : 0);
  w.writeVarUint(ghosts.length);
  let previous = 0;
  for (const g of ghosts) {
    const start = w.length;
    const pg = ps.known.get(g.id)!;
    w.writeVarUint(g.id - previous);
    previous = g.id;
    const baseline = pg.baseline && tick - pg.baselineTick <= BASELINE_WINDOW && pg.baselineLayout === g.layoutVersion ? pg.baseline : null;
    const values = g.state as unknown as Record<string, number>;
    if (baseline) {
      if (pg.baselineTick === base) {
        w.writeBits(1, 1);
      } else {
        w.writeBits(0, 1);
        w.writeBits(1, 1);
        w.writeVarUint(tick - pg.baselineTick);
      }
      const stateChanged = !sameState(g.layout, g.state, baseline);
      w.writeBool(stateChanged);
      if (stateChanged) g.layout.codec.write(w, values, baseline as unknown as Record<string, number>);
    } else {
      w.writeBits(0, 2);
      g.layout.codec.write(w, values);
    }
    costs.set(g.id, w.length - start);
    sent.states.set(g.id, g.state);
    sent.layouts.set(g.id, g.layoutVersion);
  }
  return { bytes: w.finish(), bits: w.length, costs, sent, ghosts };
}
