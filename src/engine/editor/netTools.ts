/**
 * The Network and Worlds panels' view of a running Engine's networking (ADR 0033 §9, 0062, 0541): every networked
 * World's connections and counters, simulated link conditions, input streams and thin clients' synthetic input, and
 * the live client-to-server links between the Engine's own Worlds.
 */
import type { Engine } from "../boot/Engine";
import type { Schema } from "../core/data";
import { World } from "../core/World";
import { _writeSyntheticInput, definedInputs } from "../net/input";
import { clientReplication } from "../net/replication/client";
import { predictionStats, type PredictionStats } from "../net/prediction";
import { serverReplication } from "../net/replication/server";
import { netSession, type NetPeer, type NetTraffic } from "../net/session";
import type { LinkConditions } from "../net/Transport";
import { liveWorlds } from "./engineWorlds";

/** Bytes and messages one way on a connection, copied: totals and per message kind (`net.snapshot`, `net.input:…`, `net.rpc`, `net.ping`…). */
export interface NetTrafficInfo {
  readonly bytes: number;
  readonly messages: number;
  readonly byKind: Readonly<Record<string, { readonly bytes: number; readonly messages: number }>>;
}

/** One connection of a networked World, as the Network panel shows it. */
export interface NetPeerInfo {
  /** The connection id the server assigned (0 on a client before the handshake). */
  readonly id: number;
  readonly state: "handshake" | "open" | "closed";
  /** The other end's address, as the transport names it. */
  readonly remote: string;
  /** Smoothed round trip in ms (measured by the client, reported to the server). */
  readonly rtt: number;
  readonly sent: NetTrafficInfo;
  readonly received: NetTrafficInfo;
  /** Server: the size of the last tick's replication on this connection, in bytes (its snapshot parts and lifecycle message, ADR 0402); null on a client. */
  readonly snapshotBytes: number | null;
  /** Server: how many parts (datagrams, ADR 0334) the last snapshot took; null on a client. */
  readonly snapshotParts: number | null;
  /** Server: the ghosts this connection has been told about; null on a client. */
  readonly ghosts: number | null;
  /** Server: this connection's counters per input stream (only streams it has sent input on). */
  readonly inputs: readonly { readonly id: string; readonly received: number; readonly repeated: number; readonly late: number }[];
  /**
   * Server: bytes sent on this connection per ghost type since it opened (each ghost's spawn and
   * states in the snapshots sent; snapshot headers and despawns aren't counted). A type is a
   * prefab path, or a scene ghost's `scene#node/path`. Empty on a client.
   */
  readonly ghostTypes: readonly { readonly type: string; readonly bytes: number }[];
}

/** A networked World of an Engine, as the Network panel shows it. */
export interface NetWorldInfo {
  readonly world: string;
  readonly role: "server" | "client";
  readonly tick: number;
  readonly serverTick: number;
  readonly interpolationTick: number;
  /** The client's smoothed RTT in ms (0 on a server). */
  readonly rtt: number;
  readonly peers: readonly NetPeerInfo[];
  /** Client: the ghosts it has; null on a server. */
  readonly ghosts: number | null;
  /** Recently closed connections and why, newest last. */
  readonly closed: readonly { readonly id: number; readonly reason: string }[];
  /** Client prediction's counters (T13); null for a World that isn't a network client or hasn't predicted yet. */
  readonly prediction: Readonly<PredictionStats> | null;
}

const copyTraffic = (t: NetTraffic): NetTrafficInfo => ({ bytes: t.bytes, messages: t.messages, byKind: Object.fromEntries([...t.byKind].map(([k, v]) => [k, { ...v }])) });

/** Every networked World of `engine`, with its connections and counters: a snapshot to show. */
export function netWorldInfo(engine: Engine): NetWorldInfo[] {
  const out: NetWorldInfo[] = [];
  for (const world of liveWorlds(engine)) {
    const session = netSession(world);
    if (!session || (!session.isServer && !session.isClient)) continue;
    const server = session.isServer ? serverReplication(world) : null;
    const inputs = session.isServer ? definedInputs() : [];
    const peerInfo = (peer: NetPeer): NetPeerInfo => {
      const ps = server?.peerState(peer);
      const node = peer.node;
      return {
        id: peer.id,
        state: peer.state,
        remote: peer.link.remote,
        rtt: peer.rtt,
        sent: copyTraffic(peer.sent),
        received: copyTraffic(peer.received),
        snapshotBytes: session.isServer ? (ps ? ps.lastBytes + ps.lastLifecycleBytes : 0) : null,
        snapshotParts: session.isServer ? (ps?.lastParts ?? 0) : null,
        ghosts: session.isServer ? (ps?.known.size ?? 0) : null,
        ghostTypes: ps ? [...ps.typeBits].map(([type, bits]) => ({ type, bytes: bits / 8 })) : [],
        inputs: node?.isValid ? inputs.flatMap((def) => {
          const stats = World._runIn(world, () => def.stats(node));
          return stats ? [{ id: def.id, ...stats }] : [];
        }) : [],
      };
    };
    const t = session.time;
    out.push({
      world: world.name,
      role: session.isServer ? "server" : "client",
      tick: session.tick,
      serverTick: t.serverTick,
      interpolationTick: t.interpolationTick,
      rtt: session.isClient ? t.rtt : 0,
      peers: session.allPeers().map(peerInfo),
      ghosts: session.isClient ? (clientReplication(world)?.ghosts.size ?? 0) : null,
      closed: session.closed.map((c) => ({ ...c })),
      prediction: predictionStats(world),
    });
  }
  return out;
}

/** A transport or connection that simulates conditions (loopback). */
type Conditioned = { setConditions(c: LinkConditions): void; readonly conditions: Readonly<LinkConditions> };
const conditioned = (t: object): t is Conditioned => typeof (t as Partial<Conditioned>).setConditions === "function" && typeof (t as Partial<Conditioned>).conditions === "object";

/**
 * Simulate `conditions` on every link of `engine` whose transport can (loopback), both ways: on
 * the servers' listening transports (what servers send) and the clients' (what clients send).
 * Connections with conditions of their own get them too. Applies to messages sent from now on.
 * Returns how many transports took them.
 */
export function setNetConditions(engine: Engine, conditions: LinkConditions): number {
  let n = 0;
  for (const world of liveWorlds(engine)) {
    const session = netSession(world);
    if (!session) continue;
    for (const t of session.transportList()) {
      if (!conditioned(t)) continue;
      t.setConditions(conditions);
      n++;
    }
    for (const peer of session.allPeers()) {
      // Only links with an override of their own; the rest follow their transport.
      const link = peer.link as object;
      if (conditioned(link) && link.conditions !== (peer.transport as Partial<Conditioned>).conditions) link.setConditions(conditions);
    }
  }
  return n;
}

/** The conditions a conditioned transport of `engine` simulates (a client's first, so what clients send), or null if it has none. */
export function netConditions(engine: Engine): Readonly<LinkConditions> | null {
  const worlds = liveWorlds(engine);
  for (const world of [...worlds.filter((w) => netSession(w)?.isClient), ...worlds]) {
    for (const t of netSession(world)?.transportList() ?? []) if (conditioned(t)) return { ...t.conditions };
  }
  return null;
}

/** A defined input stream (ADR 0033 §5): its id and fields with their scalar kinds. */
export interface InputStreamInfo {
  readonly id: string;
  readonly fields: readonly { readonly name: string; readonly kind: "f32" | "i32" | "u8" }[];
}

/** Every input stream the engine and the project's scripts define. */
export function inputStreams(): InputStreamInfo[] {
  return definedInputs().map((def) => ({ id: def.id, fields: Object.entries(def.schema as Schema).map(([name, type]) => ({ name, kind: type.kind })) }));
}

/**
 * Write input in a client World of `engine` for it: thin clients' synthetic input. From then on the
 * World's own writes to that stream are ignored (`Move.write` from a system reading the keyboard),
 * so the synthetic input is what's sent and predicted. False if it can't (no such World or stream, or a server).
 */
export function writeWorldInput(engine: Engine, worldName: string, streamId: string, values: Readonly<Record<string, number>>): boolean {
  const world = engine._world(worldName);
  const def = definedInputs().find((d) => d.id === streamId);
  if (!world || !def || netSession(world)?.isServer) return false;
  return _writeSyntheticInput(world, streamId, values);
}

// --- Worlds panel: live connections (ADR 0062) -----------------------------------------------------

/** A live client-to-server connection between two Worlds of one Engine, as the Worlds panel draws it in play. */
export interface LiveLink {
  readonly from: string;
  readonly to: string;
  readonly transport: string;
  readonly state: "handshake" | "open" | "closed";
}

/**
 * Every client World of `engine` connected (or connecting) to a server World of the same Engine,
 * however the connection was made: a bootstrap link or a script's `connect`. Clients connected to
 * a server outside the Engine (a dedicated server) aren't listed.
 */
export function liveLinks(engine: Engine): LiveLink[] {
  const worlds = liveWorlds(engine);
  const servers = worlds.flatMap((w) => {
    const session = netSession(w);
    return session?.isServer ? session.listening().map((l) => ({ world: w.name, ...l })) : [];
  });
  const out: LiveLink[] = [];
  for (const w of worlds) {
    const peer = netSession(w)?.serverPeer;
    if (!peer) continue;
    const server = servers.find((s) => s.address === peer.link.remote);
    if (server) out.push({ from: w.name, to: server.world, transport: server.transport, state: peer.state });
  }
  return out;
}
