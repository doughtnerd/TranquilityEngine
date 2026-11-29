/**
 * What the server keeps per connection (ADR 0121, 0334, 0402, 0405; the rules are at the top of `server.ts`): which
 * ghosts it's been told about and in which stay, what each unacked lifecycle message and snapshot part carried, and
 * the baselines its acks made. The writers (`lifecycleWriter.ts`, `snapshotWriter.ts`) fill it in as they send; this
 * module turns relevancy and acks into its changes.
 */
import type { GhostState } from "./layout";
import { StringTableOut } from "./wire";

/** @internal What one connection has been told about one ghost. */
export interface PeerGhost {
  /**
   * The tick it (last) became relevant to the connection: acks of messages from before it carried
   * an earlier stay (before it left), whose spawn, states and structures the client has forgotten.
   */
  readonly since: number;
  /** Its spawn went in a lifecycle message (ADR 0402). */
  spawnSent: boolean;
  /** The client acked the lifecycle message with its spawn: snapshots may carry its state. */
  spawnAcked: boolean;
  /** The state in the newest acked message (a spawn, relayout or snapshot part) that included this ghost, and that message's tick. */
  baseline: GhostState | null;
  baselineTick: number;
  /** The last tick its state was in a snapshot (for priority). */
  lastSentTick: number;
  /** The newest structure version sent (ADR 0100), in a spawn or a structure change; -1: none. */
  structureSent: number;
  /** The layout version of `baseline` (ADR 0121): a baseline in an older layout isn't used. */
  baselineLayout: number;
  /** The newest layout version sent (in a spawn or relayout); -1: none. */
  layoutSent: number;
  /** The newest layout version the client acked; snapshots carry its state only in that layout. */
  layoutAcked: number;
}

/** @internal What one snapshot part carried (states only, ADR 0402), kept until acked or too old. */
export interface Sent {
  readonly states: Map<number, GhostState>;
  /** The layout version of each state. */
  readonly layouts: Map<number, number>;
}

/**
 * @internal What one lifecycle message carried that matters once it's acked (ADR 0402): the full state each spawn and
 * relayout sent, which becomes the ghost's baseline, in which layout version.
 */
export interface Lifecycle {
  readonly states: { readonly id: number; readonly layout: number; readonly state: GhostState; readonly spawn: boolean }[];
}

/** @internal The server's records of one connection. */
export interface PeerState {
  /** Ghosts relevant to this connection, by id; `spawnSent` says whether it has been sent their spawn. */
  readonly known: Map<number, PeerGhost>;
  /**
   * Ghosts that left: a despawn is still sent if they go. Clients keep scene and nested ones
   * deactivated, and keep a prefab one's strings.
   */
  readonly dormant: Set<number>;
  /** What each part of a sent tick carried (ADR 0334); a part is nulled once acked. */
  readonly history: Map<number, (Sent | null)[]>;
  /** Lifecycle messages not yet acked, by tick, oldest first (ADR 0402). */
  readonly lifecycle: Map<number, Lifecycle>;
  /** Bytes of the last tick's snapshot, all its parts (for tests and tools). */
  lastBytes: number;
  /** Bytes of the last tick's lifecycle message (ADR 0402), 0 when it had none. */
  lastLifecycleBytes: number;
  /** How many parts the last tick's snapshot took (ADR 0334). */
  lastParts: number;
  /** Bits each relevant ghost's state took when last written for this connection, to plan before writing when it's over a part. */
  lastCosts: Map<number, number>;
  /** Bits of the last snapshot written whole (before splitting), or 0. */
  lastFullBits: number;
  /**
   * Bits sent on this connection per ghost type (`ServerGhost.type`) since it opened: each ghost's
   * spawn and state in the snapshots actually sent (tools: bandwidth per ghost type).
   */
  readonly typeBits: Map<string, number>;
  /** Strings in lifecycle messages, by index once the client has them (ADR 0100). */
  readonly table: StringTableOut;
}

/** @internal A new connection's records. */
export function newPeerState(): PeerState {
  return { known: new Map(), dormant: new Set(), history: new Map(), lifecycle: new Map(), lastBytes: 0, lastLifecycleBytes: 0, lastParts: 0, lastCosts: new Map(), lastFullBits: 0, typeBits: new Map(), table: new StringTableOut() };
}

/**
 * @internal Bring a connection's known ghosts up to this sent tick: drop the `despawned` ones (returned as its
 * despawns), move the ones no longer `relevant` to dormant (its leaves), and add every ghost of `ids` it doesn't know
 * that is relevant (`relevant` null: all are), to be spawned afresh.
 */
export function updateKnown(ps: PeerState, tick: number, ids: Iterable<number>, despawned: readonly number[], relevant: ReadonlySet<number> | null): { despawns: number[]; leaves: number[] } {
  const despawns: number[] = [];
  for (const id of despawned) if (ps.known.delete(id) || ps.dormant.delete(id)) despawns.push(id);
  const leaves: number[] = [];
  if (relevant) {
    for (const id of [...ps.known.keys()]) {
      if (relevant.has(id)) continue;
      ps.known.delete(id);
      leaves.push(id);
      ps.dormant.add(id);
    }
  }
  for (const id of ids) {
    if (ps.known.has(id) || (relevant && !relevant.has(id))) continue;
    // Back after leaving: spawned afresh (the client applies the leave, then this spawn, in order).
    ps.known.set(id, { since: tick, spawnSent: false, spawnAcked: false, baseline: null, baselineTick: 0, lastSentTick: -1, structureSent: -1, baselineLayout: -1, layoutSent: -1, layoutAcked: -1 });
    ps.dormant.delete(id);
  }
  // Sizes measured for ghosts it no longer knows plan nothing (and would grow without bound as ghosts come and go).
  for (const id of ps.lastCosts.keys()) if (!ps.known.has(id)) ps.lastCosts.delete(id);
  return { despawns, leaves };
}

/**
 * @internal The client applied every lifecycle message up to `tick` (ADR 0402; they're reliable and in order, so one
 * tick says it all): their spawns are there, so snapshots may carry those ghosts' states, and each spawn's and
 * relayout's full state is a baseline the client has.
 */
export function lifecycleAcked(ps: PeerState, tick: number): void {
  for (const [t, record] of ps.lifecycle) {
    if (t > tick) break;
    ps.lifecycle.delete(t);
    for (const { id, layout, state, spawn } of record.states) {
      // Only for the ghost's current stay: one that left and came back since is spawned afresh.
      const pg = ps.known.get(id);
      if (!pg || t < pg.since) continue;
      if (spawn) pg.spawnAcked = true;
      if (layout > pg.layoutAcked) pg.layoutAcked = layout;
      if (!pg.baseline || t > pg.baselineTick) {
        pg.baseline = state;
        pg.baselineTick = t;
        pg.baselineLayout = layout;
      }
    }
  }
}

/**
 * @internal The client read these parts of `tick` (ADR 0334): their states become baselines, once, where they're
 * newer than the ghost's baseline. The tick may be older than the newest acked: a part that came late by the reliable
 * path (ADR 0405), which the client kept whole. Records are kept for `BASELINE_WINDOW` ticks (pruned when snapshots
 * are written), each part's until it's acked.
 */
export function partsAcked(ps: PeerState, tick: number, parts: readonly number[]): void {
  const records = ps.history.get(tick);
  for (const part of parts) {
    const sent = records?.[part];
    if (!sent) continue;
    records[part] = null;
    for (const [id, state] of sent.states) {
      // Only for the stay it was sent in: the ghost may have left and come back since.
      const pg = ps.known.get(id);
      if (pg && tick >= pg.since && tick > pg.baselineTick) {
        pg.baseline = state;
        pg.baselineTick = tick;
        pg.baselineLayout = sent.layouts.get(id) ?? -1;
      }
    }
  }
}
