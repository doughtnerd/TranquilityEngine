/**
 * The server half of replication (ADR 0033 §3, T11): ghosts, per-connection snapshots, acks.
 *
 * ## Ghosts
 *
 * Every node with an enabled-or-not, attached `net.Replicated` component in a server World is a
 * ghost. The server gives it an id (1, 2, …, never reused) the first time `engine.ReplicationSend`
 * sees it, and from then on sends it to every open connection. Clients find or make its node by
 * its spawn (`wire.ts`):
 * - **Prefab** (`kind 0`): the root of a prefab instantiated at runtime (`GameObject.instantiate`)
 *   spawns on clients by prefab path, under the parent its structure names (below).
 * - **Nested** (`kind 2`): a replicated node inside such an instance (not its root) matches the
 *   node at the same id path inside the client's instance of the root ghost. The root must be
 *   replicated too.
 * - **Scene** (`kind 1`): a node placed in a scene (directly or inside a sub-scene or a prefab
 *   placed in the scene) matches by the scene file, which loaded copy of it (for a scene loaded
 *   twice additively) and the node id path from the scene node: pre-spawned ghosts, since both
 *   Worlds load the same scene (ADR 0032). Clients don't spawn these; one whose scene the client
 *   hasn't loaded waits until it has.
 * - Anything else (a node made with `GameObject.create`, or inside an instance whose root isn't
 *   replicated) can't be found on clients: it's skipped, with a warning once.
 * A ghost's layout (what's sent, `layout.ts`) is worked out when it's first seen, and again when
 * its components change (ADR 0121): a changed layout bumps its `layoutVersion` and goes to
 * connections in a relayout section. When its node or `Replicated` component is destroyed, it
 * despawns.
 *
 * ## Relevancy (ADR 0121)
 *
 * A connection is sent only the ghosts relevant to it: a ghost passes for a connection that owns
 * it, or when its `group` is "" or one the connection joined (`Interest.join`) and its
 * `relevantDistance` is 0 or reaches one of the connection's viewpoints (`Interest.setViewer`, else
 * the root ghosts it owns), with 10% hysteresis on leaving. It's relevant when it and every ghost
 * above it pass. A ghost that stops being relevant goes in that tick's lifecycle message as a leave
 * (clients destroy prefab ghosts and deactivate scene and nested ones); one that becomes relevant
 * again is spawned afresh in a later one, and acks of messages from before it came back no longer
 * count for it (the client forgot that stay). One that's destroyed after it left is still
 * despawned, so clients destroy a deactivated scene or nested ghost and forget its strings.
 *
 * ## Structure (ADR 0100)
 *
 * A ghost's node's own active flag and its parent, plus (ADR 0121) its order among sibling
 * ghosts (`after`) and its layout's disabled behaviors, versioned: the version goes up (with the
 * tick) on each sent tick that finds any of them changed. The parent is the World root, a ghost's node or a
 * node with ids below one (a weapon under a player's "Hand"), a scene-placed node, or, for a
 * parent clients can't find (a node made with `GameObject.create`; warned once), their active
 * scene. A scene or nested ghost has no parent in its structure until it's moved (clients find it
 * where it is). Spawns carry the current structure (so a late joiner's ghost spawns under its
 * current parent); later changes go in a lifecycle message's structure section, once. Clients show
 * a change when their interpolation tick reaches its tick (owned predicted ghosts at once) and
 * don't interpolate across a move.
 *
 * ## The string table (ADR 0100)
 *
 * Strings in lifecycle messages (prefab paths, scene files, node ids, component ids) go through a
 * per-connection table (`StringTableOut` in `wire.ts`): inline with an index the first time, then
 * the index alone (a byte or two). Lifecycle messages are reliable and in order, so a string is the
 * client's from the moment it's written.
 *
 * ## Lifecycle messages (reliable, `net.ghosts`, tagged with the server tick; ADR 0402)
 *
 * Creation goes reliably and apart from per-tick state, as Unreal's actor channels open with a
 * reliable bunch: on a sent tick with any, each connection gets one message of its lifecycle events:
 *
 * ```
 * varuint  despawn count, then ghost ids (ascending, each as the gap from the previous)
 * varuint  leave count,   then ghost ids (ADR 0121: no longer relevant to this connection)
 * varuint  relayout count, then per ghost: id gap, layout version, layout spec, the codec's full record (ADR 0121)
 * varuint  structure change count, then per ghost: id gap, its structure
 * per spawn: 1 bit (1), id gap, the spawn and layout spec, layout version, its structure (wire.ts),
 *            the codec's full record; then 1 bit (0)
 * ```
 *
 * Each event is sent once. Spawns go in id order while the tick's budget lasts (at least one); the
 * rest wait for the next tick. Relayouts and structure changes are only for ghosts whose spawn
 * went before; a spawn carries the current layout and structure. Despawns and leaves always go.
 *
 * ## Snapshots (unreliable, `net.snapshot`, tagged with the server tick)
 *
 * Once per tick that advanced since the last one (or at `sendRate`), each open connection gets
 * one snapshot, in one part or more (ADR 0334, below), of ghost states only. It carries a ghost's
 * state only once the client has acked the lifecycle message with its spawn, and since its last
 * relayout only once it acked that relayout (ADR 0402): so a client never reads a state before its
 * ghost's spawn, or in a layout it doesn't have yet. Each part is:
 *
 * ```
 * varuint  part index (0, 1, …)
 * varuint  baseline: server tick − the connection's newest acked tick (0: none, or too old)
 * varuint  state count,   then per ghost: id gap,
 *            1 bit   uses the snapshot's baseline; if not, 1 bit has a baseline, and if it
 *                    does, varuint server tick − its baseline tick
 *            with a baseline: 1 bit changed, and if so the codec's delta against it
 *            without one: the codec's full record
 * ```
 *
 * A ghost's baseline is the state in the newest acked message that included it: the full state of
 * its spawn or relayout (once that lifecycle message is acked), or its state in an acked snapshot
 * part. Both ends keep what was sent per tick (the server for `BASELINE_WINDOW` ticks), so an
 * unchanged ghost costs its id gap and two bits, about a byte. A baseline is only used while it has
 * the ghost's current layout.
 *
 * ## Parts and the budget (ADR 0334)
 *
 * A tick's replication to a connection is at most `maxSnapshotBytes` (64 KiB): its lifecycle
 * message first, then snapshot parts in what's left. Over a plain stream (loopback, a WebSocket
 * without a data channel) the snapshot is one part. While the connection's transport sends
 * unreliable messages as lossy datagrams (ADR 0333), each part fits one datagram, and a tick has
 * as many as the budget allows; losing one loses only its ghosts' states. A snapshot that fits one
 * part is written once. Otherwise parts are filled first-fit with ghosts by priority (the ghosts
 * unsent longest, times their `importance`); what doesn't fit goes next tick. A ghost whose state
 * alone is bigger than a datagram still goes, alone, by the transport's slower reliable path. When
 * the next tick's datagrams overtake it, the client still reads it (ADR 0405): its states are filed
 * in tick order, and it's acked like any part, so a ghost whose state is always that big keeps
 * updating, a little behind, instead of starving.
 *
 * ## Acks (unreliable, `net.snapshotAck`)
 *
 * A client that read lifecycle messages or snapshot parts in a frame sends, at the end of it, the
 * newest lifecycle tick it applied, the newest snapshot tick it read and every part of that tick it
 * has read, then older ticks it read a late part of lately, each repeated by a few acks (ADR 0405):
 * `varuint lifecycle tick, varuint tick count`, then per tick (the newest, then each older one as the
 * gap back from the one before) `varuint part count`, the first part index and the gaps between the
 * rest. Lifecycle messages arrive in order, so the first tick
 * acks every one up to it: their spawns and relayouts' full states become baselines and their
 * ghosts' states may go in snapshots. For each snapshot part not acked before, the server makes its
 * states the baselines where they're newer than the ghost's (a late part's may not be: a baseline
 * never goes back). It sets the connection's `lastAckedTick` (which shows on its `Connection`
 * node) to the newest snapshot tick acked.
 *
 * ## Modules
 *
 * This file runs replication's send system and holds each connection's records; the jobs are focused modules (ADR
 * 0532): `ghosts.ts` (which nodes are ghosts, their spawns, layouts and structures), `relevancy.ts`, `peerRecords.ts`
 * (what a connection has been told, and what its acks change), `lifecycleWriter.ts` and `snapshotWriter.ts`, with the
 * formats in `wire.ts` (the ack's too, which the client writes) and scene naming in `scenes.ts`.
 */
import type { World } from "../../core/World";
import { netSession, type NetPeer, type NetSession } from "../session";
import { GhostRegistry } from "./ghosts";
import { writeLifecycle } from "./lifecycleWriter";
import { lifecycleAcked, newPeerState, partsAcked, updateKnown, type PeerState } from "./peerRecords";
import { interestFrame, relevantTo } from "./relevancy";
import { PART_HEADER_BITS, writeSnapshot } from "./snapshotWriter";
import { ServerStrings } from "./strings";
import { ACK, DEFAULT_MAX_SNAPSHOT_BYTES, GHOSTS, SNAPSHOT, readAck, type SnapshotAck } from "./wire";

export { LEAVE_HYSTERESIS } from "./relevancy";

/** @internal Replication settings of a server World. */
export interface ReplicationOptions {
  /** Snapshots per second (at most the tick rate). Default: the tick rate. */
  sendRate?: number;
  /** Snapshot budget in bytes. Default 64 KiB. */
  maxSnapshotBytes?: number;
}

/** @internal A server World's replication state. */
export class ServerReplication {
  sendRate: number;
  maxSnapshotBytes = DEFAULT_MAX_SNAPSHOT_BYTES;
  private readonly ghosts: GhostRegistry;
  private lastSentTick = -1;
  private readonly peers = new WeakMap<NetPeer, PeerState>();
  /** String behavior fields (ADR 0068), sent whole when they change. */
  private readonly strings = new ServerStrings();

  constructor(
    readonly world: World,
    readonly session: NetSession,
  ) {
    this.ghosts = new GhostRegistry(world);
    this.sendRate = session.tickRate;
    // ADR 0101: the World config's `replication` settings.
    const settings = world._owner?._worldConfig(world.name)?.replication;
    if (settings) applyReplicationOptions(this, settings);
  }

  /** @internal The per-connection state, for tests and tools. */
  peerState(peer: NetPeer): PeerState | undefined {
    return this.peers.get(peer);
  }

  /** `engine.ReplicationSend`: acks, then (on a new tick) one snapshot per open connection. */
  run(): void {
    const session = this.session;
    for (const m of session.drain(ACK)) {
      let ack: SnapshotAck;
      try {
        ack = readAck(m.reader());
      } catch {
        continue; // A malformed ack is ignored; the next one will do.
      }
      const ps = this.peers.get(m.peer);
      if (!ps) continue;
      const sent = (tick: number) => tick > 0 && tick <= session.tick;
      if (sent(ack.lifecycleTick)) lifecycleAcked(ps, ack.lifecycleTick);
      for (const { tick, parts } of ack.ticks) {
        if (!sent(tick)) continue;
        if (tick > m.peer.lastAckedTick) m.peer.lastAckedTick = tick;
        partsAcked(ps, tick, parts);
      }
    }
    const tick = session.tick;
    if (tick === 0 || tick === this.lastSentTick) return;
    const interval = Math.max(1, Math.round(session.tickRate / Math.max(1e-6, this.sendRate)));
    if (this.lastSentTick >= 0 && tick - this.lastSentTick < interval) return;
    this.lastSentTick = tick;

    const ghosts = this.ghosts;
    const despawned = ghosts.update(tick);
    ghosts.readStates();
    const ids = [...ghosts.values()].map((g) => g.id);
    const ghostOf = (id: number) => ghosts.get(id);
    const interest = interestFrame(this.world, ghosts.values(), (node) => ghosts.ofNode(node));
    // Spawns in a lifecycle message stop at the budget less room for an empty snapshot part.
    const spawnBudgetBits = (this.maxSnapshotBytes - PART_HEADER_BITS / 8) * 8;
    for (const peer of session.openPeers()) {
      let ps = this.peers.get(peer);
      if (!ps) {
        this.peers.set(peer, (ps = newPeerState()));
        peer.relevantGhosts = ps.known; // what Interest.isRelevant answers from (ADR 0311)
      }
      const known = ps.known;
      const relevant = interest ? relevantTo(this.world, interest, { interest: peer.interest, owns: (owner) => session.owns(peer, owner), isKnown: (id) => known.has(id) }) : null;
      const { despawns, leaves } = updateKnown(ps, tick, ids, despawned, relevant);
      // Lifecycle first, reliably (ADR 0402); then the states that fit what the budget has left.
      const lifecycle = writeLifecycle(ps, ghostOf, tick, despawns, leaves, spawnBudgetBits);
      if (lifecycle) session.send(GHOSTS, peer, "reliable", lifecycle, tick);
      const lifecycleBytes = lifecycle?.byteLength ?? 0;
      const target = { records: ps, lastAckedTick: peer.lastAckedTick, datagramBodyBytes: peer.datagramBodyBytes };
      const parts = writeSnapshot(target, ghostOf, tick, Math.max(PART_HEADER_BITS / 8, this.maxSnapshotBytes - lifecycleBytes));
      ps.lastLifecycleBytes = lifecycleBytes;
      ps.lastBytes = parts.reduce((n, part) => n + part.byteLength, 0);
      ps.lastParts = parts.length;
      for (const part of parts) session.send(SNAPSHOT, peer, "unreliable", part, tick);
    }
    this.strings.send(session, ghosts.values(), despawned, (peer, id) => this.peers.get(peer)?.known.has(id) ?? false);
  }
}

const servers = new WeakMap<World, ServerReplication>();

/** @internal A server World's replication, created on first use; null if the World isn't a network server. */
export function serverReplication(world: World): ServerReplication | null {
  const session = netSession(world);
  if (!session?.isServer) return null;
  let r = servers.get(world);
  if (!r || r.session !== session) servers.set(world, (r = new ServerReplication(world, session)));
  return r;
}

function applyReplicationOptions(r: ServerReplication, options: ReplicationOptions): void {
  if (options.sendRate !== undefined) r.sendRate = Math.max(1e-6, options.sendRate);
  if (options.maxSnapshotBytes !== undefined) r.maxSnapshotBytes = Math.max(64, options.maxSnapshotBytes);
}
