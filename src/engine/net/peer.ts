/**
 * One connection of a network session (ADR 0033, 0518): the transport connection, its node, the
 * way both ends number RPCs and message kinds once the handshake completes, and its traffic
 * counters. The session (`session.ts`) creates and closes peers; the other net modules read them.
 */
import type { GameObject } from "../core/GameObject";
import type { HandshakeSet, RpcEntry } from "./catalogue";
import { kindName } from "./catalogue";
import { Connection } from "./connection";
import { FIRST_REGISTERED, MAX_HEADER_BYTES, builtinKindName } from "./frames";
import type { Channel, Transport, TransportConnection } from "./Transport";

/** A message waiting to be sent (until the end of the frame, or until the handshake completes). */
export interface Outgoing {
  readonly channel: Channel;
  /** A registered kind's local id, or the RPC it carries. */
  readonly kind: number | RpcEntry;
  readonly tick: number;
  readonly body: Uint8Array;
}

/** @internal Bytes and messages one way on a connection, in total and per message kind (by name). */
export interface NetTraffic {
  bytes: number;
  messages: number;
  /** By kind: `net.hello`, `net.welcome`, `net.ping`, `net.pong`, `net.rpc`, or a registered kind's name (`net.snapshot`, `net.input:…`). */
  readonly byKind: Map<string, { bytes: number; messages: number }>;
}

function newTraffic(): NetTraffic {
  return { bytes: 0, messages: 0, byKind: new Map() };
}

function count(traffic: NetTraffic, kind: string, bytes: number): void {
  traffic.bytes += bytes;
  traffic.messages++;
  let entry = traffic.byKind.get(kind);
  if (!entry) traffic.byKind.set(kind, (entry = { bytes: 0, messages: 0 }));
  entry.bytes += bytes;
  entry.messages++;
}

/** @internal One connection of a session: the transport connection, its node and its numbering. */
export class NetPeer {
  /** The id the server assigned (0 on a client until the handshake completes). */
  id = 0;
  /** `handshake` until accepted; `closed` once the transport closed. */
  state: "handshake" | "open" | "closed" = "handshake";
  /** Its `net.Connection` node; null on a server until the handshake is accepted. */
  node: GameObject | null = null;
  /** Smoothed RTT in ms: measured on a client, reported by the client on a server. */
  private rttMs = 0;
  /** Queued for sending, in order. */
  readonly outbox: Outgoing[] = [];
  /** When the connection started (the session's clock, ms), for the handshake timeout. */
  openedAt = 0;
  /** When anything last arrived on it, for the idle timeout. */
  heardAt = 0;
  /**
   * The join ticket the client's `hello` carried ("" for none; ADR 0068: a match World admits
   * only connections with a ticket it issued). On a client, the ticket it sends.
   */
  ticket = "";
  private ackedTick = 0;
  /** RPC wire numbers by id, and RPCs by wire number. Filled when the handshake completes. */
  rpcOut = new Map<string, number>();
  rpcIn: RpcEntry[] = [];
  /** Registered kinds: local id → wire number, and wire number - FIRST_REGISTERED → local id. */
  kindOut = new Map<number, number>();
  kindIn: number[] = [];
  // T15 tools: traffic counters (additive; the editor's Network panel reads them). Whole session
  // messages, header included, as handed to and received from the transport.
  /** @internal What this end sent on the connection: totals and per message kind. */
  readonly sent: NetTraffic = newTraffic();
  /** @internal What arrived on the connection: totals and per message kind. */
  readonly received: NetTraffic = newTraffic();
  /** Server (ADR 0121, 0311): the interest groups this connection is in and its viewpoint, as `Interest` sets them. */
  readonly interest: { readonly groups: Set<string>; viewer: GameObject | null } = { groups: new Set(), viewer: null };
  /** Server (ADR 0311): the ghost ids in this connection's snapshots, as server replication reports them. */
  relevantGhosts: { has(ghostId: number): boolean } = new Set<number>();
  /** Client: the catalogue as its hello listed it, which it numbers with once welcomed. */
  hello: HandshakeSet | null = null;

  constructor(
    readonly link: TransportConnection,
    readonly transport: Transport,
  ) {}

  /** The node's `Connection` data while the node lives. */
  private get data() {
    return this.node?.isValid ? this.node.getData(Connection) : null;
  }

  /** Smoothed RTT in ms. Writing it updates the node's `Connection`. */
  get rtt(): number {
    return this.rttMs;
  }

  set rtt(ms: number) {
    this.rttMs = ms;
    const data = this.data;
    if (data) data.rtt = ms;
  }

  /** The newest tick the other end has acknowledged (replication, T11). Writing it updates the node's `Connection`. */
  get lastAckedTick(): number {
    return this.ackedTick;
  }

  set lastAckedTick(tick: number) {
    this.ackedTick = tick;
    const data = this.data;
    if (data) data.lastAckedTick = tick;
  }

  /**
   * While the transport sends unreliable messages as lossy datagrams (ADR 0333): the largest
   * message body that still fits one, after the session's header (kind and tick, as varuints).
   */
  get datagramBodyBytes(): number | undefined {
    const max = this.link.maxDatagramBytes;
    return max === undefined ? undefined : max - MAX_HEADER_BYTES;
  }

  /** Number RPCs and message kinds the same way on both ends: as the handshake listed them, sorted by name. */
  number(set: HandshakeSet): void {
    this.rpcIn = [...set.rpcs];
    this.rpcOut = new Map(set.rpcs.map((r, i) => [r.id, i]));
    this.kindIn = [...set.kinds];
    this.kindOut = new Map(set.kinds.map((local, i) => [local, FIRST_REGISTERED + i]));
  }

  /** The handshake accepted it as connection `id`: open now, and its node says so. */
  opened(id: number, state: number): void {
    this.id = id;
    this.state = "open";
    const data = this.data;
    if (data) {
      data.id = id;
      data.state = state;
    }
  }

  /** The name of a wire kind number on this connection (registered kinds are numbered per connection). */
  wireKindName(kind: number): string {
    if (kind < FIRST_REGISTERED) return builtinKindName(kind) ?? `net.unknown(${kind})`;
    const local = this.kindIn[kind - FIRST_REGISTERED];
    return (local === undefined ? undefined : kindName(local)) ?? `net.unknown(${kind})`;
  }

  /** T15 tools: count a whole session message this end sent. */
  countSent(kind: number, bytes: number): void {
    count(this.sent, this.wireKindName(kind), bytes);
  }

  /** T15 tools: count a whole session message that arrived. */
  countReceived(kind: number, bytes: number): void {
    count(this.received, this.wireKindName(kind), bytes);
  }
}
