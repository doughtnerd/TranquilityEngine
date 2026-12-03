/**
 * Network sessions (ADR 0033, T10): everything a networked World does with its transports. Each
 * networked World has one session. A server World's session listens (one transport per transport
 * name and address, shared by every client that connects there); a client World's session has one
 * connection, to its server. A World can't be both yet (a relay).
 *
 * The session owns its transports (created with `createWorldTransport`, so they close with the
 * World), its connections, the handshake, tick sync and message routing. Game code never sees it:
 * connections are nodes with a `net.Connection` data component (`connection.ts`), RPCs are buffer
 * rows (`rpc.ts`), and ticks are `world.time.network`.
 *
 * Its parts (ADR 0518), each behind a small interface the session passes what it needs:
 * `peer.ts` (one connection: numbering, RTT, traffic counters), `frames.ts` (the header and the
 * session's own message bodies), `handshake.ts` (the hello and the refusal rule), `clientClock.ts`
 * (a client's server-tick estimate and `time.network` timeline), `inbox.ts` (received messages and
 * RPC rows until read). `links.ts` joins Worlds through their sessions.
 *
 * ## Wire format
 *
 * Every transport message is one session message: a header of two LEB128 varuints, the message
 * kind and the sender's tick (its `time.network.serverTick` when the message was queued: the
 * server's tick, or the server tick a client predicts), then the body.
 *
 * ## Handshake (reliable channel)
 *
 * When the transport opens, the client sends `hello`: the protocol version, its tick rate, its
 * World's name, and the RPCs and message kinds it defines (with their schemas). The server either
 * accepts with `welcome` (the connection's id and its current tick) or closes the connection with
 * a reason: a version, tick-rate, RPC or message-kind mismatch. Both ends then number RPCs and
 * message kinds the same way (sorted by name), so the wire carries small numbers. What's listed and
 * numbered is the message catalogue's `handshakeSet()` (`catalogue.ts`, ADR 0457): what's defined
 * now, captured once per connection (a client when it sends its hello, a server when it checks it).
 *
 * ## Ticks (ADR 0033 §7)
 *
 * Networked Worlds count their fixed steps from when the session started. Servers: `tick`, and
 * `serverTick` = `interpolationTick` = `tick`. Clients estimate the server's tick from ping/pong
 * on the unreliable channel (every `PING_INTERVAL_MS`): each pong carries the server's tick
 * position when it was sent, and the client takes it as the server's position RTT/2 ago. The
 * estimate is a smoothed offset between the client's tick and the server's, so it advances by one
 * per fixed step. `serverTick` is that estimate plus RTT/2 plus the command slack (the prediction
 * timeline; the slack is explained below);
 * `interpolationTick` (+ `interpolationFraction`) is the newest server tick that should have
 * arrived by now (the estimate minus RTT/2) minus the interpolation buffer (`interpolationMs`, a
 * link option, default 100). Neither goes backwards. The client's simulation rate isn't adjusted
 * (prediction's time adjustment is T13).
 *
 * Command slack (T12, Unity's `TargetCommandSlack`): a client's inputs (`input.ts`) are tagged with
 * its `serverTick`. At exactly estimate + RTT/2 they'd reach the server just as it simulates that
 * tick, so any jitter would make them late. `serverTick` therefore runs `commandSlack` ticks
 * further ahead (a link option, default `DEFAULT_COMMAND_SLACK_TICKS`), and inputs arrive that
 * much before the tick they're for.
 *
 * ## System order
 *
 * - `engine.NetReceiveTick` (fixedUpdate, before the fixedUpdate scripts and so before physics
 *   and game systems): advances the tick, polls the transports (handshakes, pings, routing) and
 *   updates `time.network`. So game systems and scripts in fixedUpdate see this tick's messages.
 * - `engine.NetReceive` (update, before the update scripts): polls again, so frames without a
 *   fixed step still receive, and updates `time.network` with the frame's fraction.
 * - `engine.NetSend` (lateUpdate, after the lateUpdate scripts): sends everything queued this
 *   frame, and pings. Anything queued after it (a later lateUpdate system, code between frames) is
 *   sent at the start of the next frame's first receive.
 * All three do nothing in Worlds without a session.
 *
 * ## Worlds that don't step (ADR 0615)
 *
 * A held, activating or paused World runs none of its systems, so the session follows its lifecycle
 * (`_observeWorldLifecycle`, at the end of this file) instead. Each Engine frame, `idleFrame` pumps
 * it: sends what's queued, polls (handshakes, pings and pongs, so the clock stays read), times out
 * quiet connections, updates `time.network`, and pings. Meanwhile received RPC rows are held in
 * order, and registered-kind messages queue in the inbox: reliable ones all, in order (uncapped);
 * unreliable ones only the newest tick's (`MessageInbox.pushIdle`). Held and activating client
 * Worlds have replication drain and apply the newest state each idle frame (`replication/systems.ts`);
 * paused ones keep it for when they play. Entering `playing` resyncs the clock (a ping at once; its
 * sample replaces the offset) and rebases `time.network` on it; the first receive pass, before the
 * first fixed step's systems, delivers the held RPC rows.
 *
 * ## The internal message API (for replication, T11, and inputs, T12)
 *
 * ```ts
 * // Once, at module level: a message kind, by a name unique across the engine (`catalogue.ts`).
 * const SNAPSHOT = defineMessage("net.snapshot");
 *
 * // Sending, in a system of a networked World (sent at the end of the frame):
 * const session = netSession(world);              // null if the World isn't networked
 * for (const peer of session?.openPeers() ?? []) {
 *   session!.send(SNAPSHOT, peer, "unreliable", (w) => writeSnapshot(w, peer));
 * }
 * session.send(INPUT, "server", "unreliable", bytes);  // a client's one connection
 *
 * // Receiving, in a system that runs after engine.NetReceiveTick: drain the queue each frame.
 * for (const m of session.drain(SNAPSHOT)) applySnapshot(m.peer, m.tick, m.reader());
 * ```
 *
 * - `defineMessage(name): number` (`catalogue.ts`): a local kind id. Both ends must define the same
 *   names (checked in the handshake).
 * - `netSession(world): NetSession | null`.
 * - `session.send(kind, to, channel, body, tick?)`: `to` is a `NetPeer`, a connection node,
 *   `"all"` (every open connection) or `"server"`; `body` is bytes or a function that writes it
 *   with a `BitWriter`; `tick` defaults to the World's `time.network.serverTick`. Messages to a
 *   client's connection queued before its handshake completes wait for it.
 * - `session.drain(kind): NetMessage[]`: everything received of that kind since the last drain,
 *   in arrival order, each with its `peer`, connection `node`, `tick` (the sender's), `channel`,
 *   `data` (the body) and `reader()`. Undrained queues are capped at `MAX_QUEUED` (the oldest unreliable message dropped first, ADR 0629).
 * - `session.openPeers()`, `session.peerOf(node)`, `session.isServer`, `session.isClient`,
 *   `session.tick`, `session.tickRate`; per peer, `id`, `node`, `rtt` and `lastAckedTick` (whose
 *   setter also writes the node's `Connection`).
 *
 * ## The World's net questions (ADR 0311)
 *
 * The session is the World's net owner (`World._net`), so the other net modules ask it rather than
 * each other:
 * - **who owns a node**: `owns(peer, ownerId)` is the one ownership rule (the id names an open
 *   connection); `ownerPeer(ownerId)` and `ownsLocally(ownerId)` build on it. Input streams map a
 *   node to the connection it stands for with `connectionOf(node)` (ADR 0471), `Replicated.isOwnedLocally` and server relevancy use it;
 * - **which tick is simulated**: prediction runs catch-up and re-simulated ticks inside
 *   `replay(tick, …)`; `replayTick` and `simulatedTick` answer input streams and `predictedTick()`.
 *   Prediction reports each fixed step's pass (`reportPredictedPass`), and the scheduler asks
 *   `predictedRun()` how the predicted group runs its systems;
 * - **whether a ghost is relevant to a connection**: each peer keeps its `interest` (set by
 *   `Interest`) and the ghost ids server replication sends it (`relevantGhosts`); `isRelevant`
 *   answers `Interest.isRelevant`.
 */
import { World } from "../core/World";
import { _observeWorldLifecycle } from "../core/worldLifecycle";
import { _runAfterIdlePump } from "./idlePump";
import type { PredictedRun } from "./predictedGroup";
import { defineBuiltinSystem, FixedStepSimulationSystemGroup, PresentationSystemGroup, SimulationSystemGroup } from "../core/systems";
import type { GameObject } from "../core/GameObject";
import { handshakeSet, kindName, type RpcEntry } from "./catalogue";
import { createBitReader, type BitWriter } from "./codec";
import { ClientClock, type MutableNetworkTime } from "./clientClock";
import { Connection, ConnectionState } from "./connection";
import {
  FIRST_REGISTERED,
  MSG_HELLO,
  MSG_PING,
  MSG_PONG,
  MSG_RPC,
  MSG_WELCOME,
  decodeFrame,
  decodePing,
  decodePong,
  decodeRpc,
  decodeWelcome,
  encodeFrame,
  encodePing,
  encodePong,
  encodeRpc,
  encodeWelcome,
  toBytes,
} from "./frames";
import { decodeHello, encodeHello, helloRefusal } from "./handshake";
import { MessageInbox, RpcInbox, type NetMessage } from "./inbox";
import { NetPeer, type Outgoing } from "./peer";
import { createWorldTransport, type Channel, type Transport, type TransportConnection, type TransportEvent } from "./Transport";
import { listenTarget, type ListenTarget } from "./listenTarget";
import { Replicated } from "./Replicated";
// The built-in transports register themselves; links and `WorldHandle.connect` find them by name.
import "./transport/loopback";
import "./transport/websocket";

export { NetPeer, type NetTraffic } from "./peer";
export { MAX_QUEUED, type NetMessage } from "./inbox";
export { DEFAULT_COMMAND_SLACK_TICKS, DEFAULT_INTERPOLATION_MS, PING_INTERVAL_MS } from "./clientClock";

/** A connection that hasn't finished its handshake this long after opening is closed (link option `handshakeTimeoutMs`). */
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;
/**
 * A connection nothing has arrived on for this long is closed as lost (link option `idleTimeoutMs`).
 * Clients ping every 100 ms and servers answer, so a live link is never quiet this long. Held and
 * paused Worlds are pumped (ADR 0615), so they keep answering; a World frozen by the editor's
 * debugger stops, so its peers time out after this.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 15_000;
/** Connections a server accepts at once, counting ones still in their handshake (listen option `maxConnections`). */
export const DEFAULT_MAX_CONNECTIONS = 64;

/** Who a message goes to. */
export type NetTarget = NetPeer | GameObject | readonly (NetPeer | GameObject)[] | "all" | "server";

/** A listening transport of a server session. */
interface Listener {
  readonly transport: Transport;
  /** The transport's registered name. */
  readonly transportName: string;
  /** The address it was asked to listen at (before the transport resolved it, e.g. "7777" or "engine-1/Server"). */
  readonly listenedAt: string;
  /** Resolves with the address clients in this process connect to. */
  ready: Promise<string>;
  /** Set once listening (synchronously, for transports that can). */
  address: string | null;
}

/** @internal The World's session, or null if it isn't networked. */
export function netSession(world: World = World.require()): NetSession | null {
  const net = world._net;
  return net instanceof NetSession ? net : null;
}

/** How predicted systems run on a client before prediction reports a pass: not at all. */
const NO_PREDICTED_PASS: PredictedRun = { run: false, includes: () => false };

/** @internal A World's network session. See the top of this file. */
export class NetSession {
  /** Fixed steps since the session started. */
  tick = 0;
  /** Fixed ticks per second, fixed when the session starts (the World's rate). */
  readonly tickRate: number;
  /** What the World's `time.network` shows. */
  readonly time: MutableNetworkTime;
  /** Recently closed connections and why (newest last, at most 16), for logs and tools. */
  readonly closed: { id: number; reason: string }[] = [];
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS;
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
  /** Server: connections accepted at once. */
  maxConnections = DEFAULT_MAX_CONNECTIONS;
  /**
   * @internal Server (ADR 0068): checks a client's join ticket during the handshake; returns a
   * refusal reason, or null to accept. Null (the default): every ticket, or none, is accepted.
   */
  admit: ((ticket: string, peer: NetPeer) => string | null) | null = null;

  private role: "server" | "client" | null = null;
  private readonly transports: Transport[] = [];
  private readonly peers = new Map<TransportConnection, NetPeer>();
  private readonly listeners = new Map<string, Listener>();
  private nextConnectionId = 1;
  private readonly messages = new MessageInbox();
  private readonly rpcs: RpcInbox;
  /** Client: the server-tick estimate and `time.network`'s client timeline. */
  private readonly clock: ClientClock;
  /** Which readers `readRpc` serves: fixedUpdate's (during fixed steps) or update's. */
  private phase: "fixed" | "frame" = "frame";
  private closedForGood = false;
  /** ADR 0615: the World doesn't step; set by `idleFrame`, cleared by the next `receive`. */
  private idle = false;
  /** RPC rows received while idle, in order, delivered by the first receive pass once the World plays. */
  private readonly heldRpcs: { id: string; row: Readonly<Record<string, unknown>> }[] = [];

  // Client timeline (ADR 0311): what prediction reports.
  private predictedPass: PredictedRun = NO_PREDICTED_PASS;
  private replaying: number | null = null;

  constructor(readonly world: World) {
    this.tickRate = 1 / world.time.fixedDeltaTime;
    this.time = { tick: 0, serverTick: 0, interpolationTick: 0, interpolationFraction: 0, rtt: 0, tickRate: this.tickRate };
    this.clock = new ClientClock(this.time, this.tickMs);
    this.rpcs = new RpcInbox(world.time);
  }

  get isServer(): boolean {
    return this.role === "server";
  }

  get isClient(): boolean {
    return this.role === "client";
  }

  /** Milliseconds per tick. */
  get tickMs(): number {
    return 1000 / this.tickRate;
  }

  /** Client: the newest server tick received in any message. -1 before the first. */
  get newestServerTick(): number {
    return this.clock.newestServerTick;
  }

  /** Client: the server's tick right now, as estimated (fractional). */
  get estimatedServerTick(): number {
    return this.clock.estimatedServerTick;
  }

  /** Client: the interpolation buffer in ms. */
  get interpolationMs(): number {
    return this.clock.interpolationMs;
  }

  /** Client (T12): extra ticks `serverTick` runs ahead, so inputs arrive before their tick. See the top of this file. */
  get commandSlack(): number {
    return this.clock.commandSlack;
  }

  /** Connections whose handshake is complete. */
  openPeers(): NetPeer[] {
    return [...this.peers.values()].filter((p) => p.state === "open");
  }

  /** The client's connection to its server, if it has one. */
  get serverPeer(): NetPeer | null {
    if (this.role !== "client") return null;
    for (const p of this.peers.values()) return p;
    return null;
  }

  /** @internal Editor: where this server listens, per transport (the Worlds panel matches clients to it, ADR 0062). */
  listening(): { transport: string; address: string; listenedAt: string }[] {
    return [...this.listeners.values()].flatMap((l) => (l.address === null ? [] : [{ transport: l.transportName, address: l.address, listenedAt: l.listenedAt }]));
  }

  /**
   * @internal Whether this session listens, or is starting to, over any transport (ADR 0323): a
   * WebSocket listen in Node has no address until it's bound, so `listening()` leaves it out until then.
   * The dedicated server asks before listening for a World its code may have listened for already.
   */
  listens(): boolean {
    return this.listeners.size > 0;
  }

  /** @internal Whether this session already listens (or is starting to) over `transportName` at the address `options` give. */
  listensAt(transportName: string, options: Record<string, unknown>): boolean {
    return this.listeners.has(`${transportName}|${worldListenTarget(this.world, transportName, options).address}`);
  }

  /** The peer whose connection node is `node`, or null. */
  peerOf(node: GameObject): NetPeer | null {
    for (const p of this.peers.values()) if (p.node === node) return p;
    return null;
  }

  /** The open connection with id `id`, or null. */
  openPeer(id: number): NetPeer | null {
    for (const p of this.peers.values()) if (p.state === "open" && p.id === id) return p;
    return null;
  }

  // --- what the World's net modules ask (ADR 0311) ----------------------------------------------

  /**
   * The ownership rule (ADR 0311): `peer` owns what carries `ownerId` (`Replicated.ownerId`) when
   * the id names it and its connection is open. 0 names the server, never a peer.
   */
  owns(peer: NetPeer, ownerId: number): boolean {
    return ownerId !== 0 && peer.state === "open" && peer.id === ownerId;
  }

  /**
   * The connection that owns what carries `ownerId`: on a server, that open connection; on a
   * client, its connection to the server if the id is its own. Null for 0 (the server) or no match.
   */
  ownerPeer(ownerId: number): NetPeer | null {
    if (ownerId === 0) return null;
    if (this.role === "server") return this.openPeer(ownerId);
    const peer = this.serverPeer;
    return peer && this.owns(peer, ownerId) ? peer : null;
  }

  /**
   * The connection `node` stands for (ADR 0471): its own if it is a connection node (`peerOf`), else the one that owns
   * it by its `Replicated.ownerId` (`ownerPeer`). Null for a node owned by the server, or one no connection owns.
   */
  connectionOf(node: GameObject): NetPeer | null {
    return this.peerOf(node) ?? this.ownerPeer((node.isValid && node.getBehavior(Replicated)?.ownerId) || 0);
  }

  /** Whether this World owns what carries `ownerId`: a server owns 0, a client its connection's id, a World with no role yet everything. */
  ownsLocally(ownerId: number): boolean {
    if (this.role === "server") return ownerId === 0;
    if (this.role === "client") return this.ownerPeer(ownerId) !== null;
    return true;
  }

  /** Whether the ghost `ghostId` is in connection `connectionId`'s snapshots, as server replication reported it (`Interest.isRelevant`). */
  isRelevant(connectionId: number, ghostId: number): boolean {
    return ghostId !== 0 && (this.openPeer(connectionId)?.relevantGhosts.has(ghostId) ?? false);
  }

  /** The predicted group asks (`predictedGroup.ts`): on a client, how this fixed step's pass runs predicted systems, as prediction reported it; elsewhere null (like any other system). */
  predictedRun(): PredictedRun | null {
    return this.role === "client" ? this.predictedPass : null;
  }

  /** @internal Prediction (`engine.PredictionTick`) reports how this fixed step's pass runs predicted systems. */
  reportPredictedPass(pass: PredictedRun): void {
    this.predictedPass = pass;
  }

  /**
   * @internal Prediction: run `simulate` as tick `tick` (catch-up, re-simulation). Meanwhile
   * `replayTick` is `tick`, so input streams return that tick's input and `predictedTick()` says so.
   */
  replay<T>(tick: number, simulate: () => T): T {
    const outer = this.replaying;
    this.replaying = tick;
    try {
      return simulate();
    } finally {
      this.replaying = outer;
    }
  }

  /** The tick prediction is replaying, or null when it isn't (then the current tick is `time.serverTick`). */
  get replayTick(): number | null {
    return this.replaying;
  }

  /** The tick predicted systems are simulating: the replayed one, else `time.serverTick` (on a server, its tick). */
  get simulatedTick(): number {
    return this.replaying ?? this.time.serverTick;
  }

  // --- roles and links --------------------------------------------------------------------------

  /** @internal Take on a role, or throw if the World already has the other one. `check`: only throw. */
  claim(role: "server" | "client", check = false): void {
    if (this.closedForGood) throw new Error(`World "${this.world.name}"'s network session is closed.`);
    if (this.role === role) return;
    if (this.role !== null) {
      throw new Error(`World "${this.world.name}" is already a network ${this.role}; a World can't be both a server and a client yet.`);
    }
    if (check) return;
    this.role = role;
    this.world.time.network = this.time; // a networked World from now on
  }

  /**
   * @internal Start listening over `transportName` (once per transport and address). Returns the
   * listener: `address` is set already for transports that listen synchronously (loopback).
   */
  listen(transportName: string, options: Record<string, unknown>): Listener {
    const defaults = this.world._owner?._listenDefaults(transportName)?.options;
    if (defaults) options = { ...defaults, ...options };
    const address = worldListenTarget(this.world, transportName, options).address;
    const key = `${transportName}|${address}`;
    const existing = this.listeners.get(key);
    if (existing) return existing;
    this.claim("server", true);
    const transport = createWorldTransport(this.world, transportName, options);
    this.claim("server");
    this.applyOptions(options);
    if (typeof options.maxConnections === "number" && options.maxConnections >= 1) this.maxConnections = Math.floor(options.maxConnections);
    this.transports.push(transport);
    const listener: Listener = { transport, transportName, listenedAt: address, ready: Promise.resolve(address), address: null };
    this.listeners.set(key, listener);
    listener.ready = (async () => {
      try {
        await transport.listen(address);
      } catch (err) {
        this.listeners.delete(key);
        this.dropTransport(transport);
        throw new Error(`World "${this.world.name}" can't listen over "${transportName}" at "${address}": ${(err as Error).message}`);
      }
      // A transport that knows a URL for itself (the Node WebSocket server) gives that to clients.
      const url = (transport as { address?: { url?: unknown } | null }).address?.url;
      listener.address = typeof options.url === "string" ? options.url : typeof url === "string" ? url : address;
      return listener.address;
    })();
    listener.ready.catch(() => {}); // reported to whoever awaits `ready`
    // Loopback listens synchronously; connecting at once lets `WorldHandle.connect` and the next
    // `engine.step()` happen without an await in between.
    if ((transport as { listening?: unknown }).listening === address) listener.address = typeof options.url === "string" ? options.url : address;
    return listener;
  }

  /** @internal Client: connect to `address` over `transportName`. The connection node appears now, `connecting`. */
  connect(transportName: string, address: string, options: Record<string, unknown>): void {
    if (this.role === "client" && this.peers.size > 0) throw new Error(`World "${this.world.name}" is already connected to a server; a client World has one connection.`);
    this.claim("client", true);
    const transport = createWorldTransport(this.world, transportName, options);
    this.claim("client");
    if (typeof options.interpolationMs === "number" && options.interpolationMs >= 0) this.clock.interpolationMs = options.interpolationMs;
    if (typeof options.commandSlack === "number" && options.commandSlack >= 0) this.clock.commandSlack = options.commandSlack; // T12
    this.applyOptions(options);
    this.transports.push(transport);
    const link = transport.connect(address);
    const peer = new NetPeer(link, transport);
    if (typeof options.ticket === "string") peer.ticket = options.ticket; // ADR 0068: sent in hello
    peer.openedAt = peer.heardAt = this.nowMs();
    peer.node = this.createNode("Connection (server)", 0, ConnectionState.connecting);
    this.peers.set(link, peer);
    this.clock.reset(); // a new server (perhaps restarted, at tick 0): start its timeline afresh
  }

  /** Timeouts from link or listen options. */
  private applyOptions(options: Record<string, unknown>): void {
    if (typeof options.handshakeTimeoutMs === "number" && options.handshakeTimeoutMs > 0) this.handshakeTimeoutMs = options.handshakeTimeoutMs;
    if (typeof options.idleTimeoutMs === "number" && options.idleTimeoutMs > 0) this.idleTimeoutMs = options.idleTimeoutMs;
  }

  /** Close every connection and transport; the World is going. */
  close(): void {
    if (this.closedForGood) return;
    this.closedForGood = true;
    for (const peer of [...this.peers.values()]) {
      if (peer.link.state !== "closed") peer.link.close(`World "${this.world.name}" was closed.`);
      this.removePeer(peer, `World "${this.world.name}" was closed.`, false);
    }
    for (const t of this.transports.splice(0)) t.close();
    this.listeners.clear();
    if (this.world.time.network === this.time) this.world.time.network = undefined;
    if (this.world._net === this) this.world._net = null;
  }

  // --- sending ----------------------------------------------------------------------------------

  /** Queue a registered-kind message (see the top of this file). */
  send(kind: number, to: NetTarget, channel: Channel, body: Uint8Array | ((writer: BitWriter) => void), tick = this.time.serverTick): void {
    const name = kindName(kind);
    if (name === undefined) throw new Error(`Unknown net message kind ${kind}; define it with defineMessage first.`);
    this.queue(this.targets(to, `message "${name}"`), { channel, kind, tick, body: toBytes(body) });
  }

  /** @internal Queue an RPC (`RpcDef.send`). */
  sendRpc(entry: RpcEntry, body: Uint8Array, to: NetTarget | undefined): void {
    const target = to ?? (this.role === "client" ? "server" : "all");
    this.queue(this.targets(target, `RPC "${entry.id}"`), { channel: "reliable", kind: entry, tick: this.time.serverTick, body });
  }

  private queue(peers: NetPeer[], message: Outgoing): void {
    for (const p of peers) p.outbox.push(message);
  }

  private targets(to: NetTarget, what: string): NetPeer[] {
    if (to === "all") {
      if (this.role === "client") return this.peers.size ? [...this.peers.values()] : [];
      return this.openPeers();
    }
    if (to === "server") {
      if (this.role !== "client") throw new Error(`Can't send ${what} to "server" from World "${this.world.name}": it isn't a network client.`);
      const peer = this.serverPeer;
      if (!peer) throw new Error(`Can't send ${what} from World "${this.world.name}": it isn't connected to a server.`);
      return [peer];
    }
    if (Array.isArray(to)) return [...new Set(to.flatMap((t: NetPeer | GameObject) => this.targets(t, what)))];
    if (to instanceof NetPeer) return [to];
    const peer = this.peerOf(to as GameObject);
    if (!peer) throw new Error(`Can't send ${what} to ${String(to)}: it isn't a connection node of World "${this.world.name}".`);
    return [peer];
  }

  /** Send what's queued to every open connection (those still in their handshake keep theirs). */
  flush(): void {
    for (const peer of this.peers.values()) {
      if (peer.state !== "open" || peer.outbox.length === 0) continue;
      for (const m of peer.outbox.splice(0)) {
        const kind = typeof m.kind === "number" ? peer.kindOut.get(m.kind) : MSG_RPC;
        if (kind === undefined) {
          console.error(`[myco] Net message "${kindName(m.kind as number)}" was defined after World "${this.world.name}" connected; it can't be sent on that connection.`);
          continue;
        }
        let body = m.body;
        if (typeof m.kind !== "number") {
          const index = peer.rpcOut.get(m.kind.id);
          if (index === undefined) {
            console.error(`[myco] RPC "${m.kind.id}" was defined after World "${this.world.name}" connected; it can't be sent on that connection.`);
            continue;
          }
          body = encodeRpc(index, m.body);
        }
        if (!this.transmit(peer, m.channel, kind, m.tick, body)) break;
      }
    }
  }

  /** Send one message now. False if the connection has closed. */
  private transmit(peer: NetPeer, channel: Channel, kind: number, tick: number, body: Uint8Array): boolean {
    if (peer.link.state === "closed") return false;
    try {
      const data = encodeFrame(kind, tick, body);
      peer.link.send(channel, data);
      peer.countSent(kind, data.byteLength); // T15 tools
      return true;
    } catch {
      return false; // closed under us; its close event follows
    }
  }

  // --- receiving --------------------------------------------------------------------------------

  /** @internal Drain a registered kind's queue. */
  drain(kind: number): NetMessage[] {
    return this.messages.drain(kind);
  }

  /** @internal RPC rows for the current reader: this fixed step's in fixedUpdate, this frame's otherwise. */
  readRpc(id: string): Readonly<Record<string, unknown>>[] {
    return this.rpcs.read(id, this.phase === "fixed");
  }

  /**
   * @internal One receive pass (the network systems). `fixed`: at the start of a fixed step, after
   * advancing the tick.
   */
  receive(fixed: boolean): void {
    if (fixed) this.tick++;
    this.phase = fixed ? "fixed" : "frame";
    if (this.idle) this.wake();
    this.flush();
    this.rpcs.prune();
    this.poll();
    this.updateTime(fixed);
  }

  /**
   * @internal ADR 0615: an Engine frame of a World that doesn't step (held, activating, paused). Keeps
   * its connections alive both ways without running its systems: no tick advances. See the top of this file.
   */
  idleFrame(): void {
    this.idle = true;
    this.phase = "frame";
    this.flush();
    this.poll();
    this.updateTime(false);
    this.endFrame();
  }

  /** @internal ADR 0615: the World entered `playing` from a state that doesn't step: resync the clock and rebase `time.network`. */
  resumed(): void {
    if (this.role !== "client") return;
    this.clock.resync(this.nowMs());
    this.updateTime(false);
  }

  /** The World steps again: the RPC rows held meanwhile go to this pass's readers, in order. */
  private wake(): void {
    this.idle = false;
    for (const { id, row } of this.heldRpcs) this.rpcs.push(id, row, this.phase === "fixed");
    this.heldRpcs.length = 0;
  }

  /** Read every transport, then time out stalled and quiet connections. */
  private poll(): void {
    // A connection whose node was destroyed is closed before anything more is read from it: a
    // server kicks a client this way, and nothing that client sent may arrive after the kick.
    for (const peer of [...this.peers.values()]) {
      if (peer.state === "open" && peer.node && !peer.node.isValid) this.drop(peer, "The connection node was destroyed.");
    }
    for (const transport of [...this.transports]) {
      let events: TransportEvent[];
      try {
        events = transport.poll();
      } catch (err) {
        console.error(`[myco] World "${this.world.name}": polling a transport failed:`, err);
        continue;
      }
      for (const event of events) this.handle(transport, event);
    }
    // Quiet and stalled connections time out.
    const now = this.nowMs();
    for (const peer of [...this.peers.values()]) {
      if (peer.state === "handshake" && now - peer.openedAt > this.handshakeTimeoutMs) this.drop(peer, `The handshake didn't finish within ${this.handshakeTimeoutMs} ms.`);
      else if (peer.state === "open" && now - peer.heardAt > this.idleTimeoutMs) this.drop(peer, `Nothing arrived for ${this.idleTimeoutMs} ms; the connection is lost.`);
    }
  }

  /** @internal End of frame (`engine.NetSend`): pings, then everything queued. */
  endFrame(): void {
    const peer = this.serverPeer;
    const now = this.nowMs();
    if (peer && peer.state === "open" && this.clock.pingDue(now)) {
      const { seq, rtt } = this.clock.ping(now);
      this.transmit(peer, "unreliable", MSG_PING, this.time.serverTick, encodePing(seq, rtt));
    }
    this.flush();
  }

  private handle(transport: Transport, event: TransportEvent): void {
    const link = event.connection;
    if (event.kind === "open") {
      if (this.role === "client") {
        const peer = this.peers.get(link);
        if (peer) this.sendHello(peer);
      } else if (!this.peers.has(link)) {
        if (this.peers.size >= this.maxConnections) {
          link.close(`The server World "${this.world.name}" is full (${this.maxConnections} connections).`);
          return;
        }
        const peer = new NetPeer(link, transport);
        peer.openedAt = peer.heardAt = this.nowMs();
        this.peers.set(link, peer);
      }
      return;
    }
    const peer = this.peers.get(link);
    if (!peer) return;
    peer.heardAt = this.nowMs();
    if (event.kind === "close") {
      this.removePeer(peer, event.reason, true);
      return;
    }
    try {
      this.route(peer, event.channel, event.data);
    } catch (err) {
      this.drop(peer, `protocol error: ${(err as Error).message}`);
    }
  }

  private route(peer: NetPeer, channel: Channel, data: Uint8Array): void {
    const { kind, tick, body } = decodeFrame(data);
    peer.countReceived(kind, data.byteLength); // T15 tools
    if (this.role === "client" && peer.state === "open") this.clock.heard(tick);

    if (peer.state === "handshake") {
      if (this.role === "server" && kind === MSG_HELLO) return this.accept(peer, body);
      if (this.role === "client" && kind === MSG_WELCOME) return this.welcomed(peer, tick, body);
      // The server sends unreliably (snapshots) once it has accepted, so those can overtake a
      // delayed or retransmitted welcome: drop them, as if lost.
      if (this.role === "client" && channel === "unreliable") return;
      throw new Error(`message ${kind} before the handshake completed`);
    }
    switch (kind) {
      case MSG_PING: {
        // Server: answer at once with its tick position; note the client's RTT.
        const { seq, rtt } = decodePing(body);
        peer.rtt = rtt;
        this.transmit(peer, "unreliable", MSG_PONG, this.tick, encodePong(seq, this.position(this.phase === "fixed")));
        return;
      }
      case MSG_PONG: {
        const { seq, serverPosition } = decodePong(body);
        if (this.clock.ponged(this.nowMs(), seq, serverPosition, this.position(this.phase === "fixed"))) peer.rtt = this.time.rtt;
        return;
      }
      case MSG_RPC: {
        const { index, values } = decodeRpc(body);
        const entry = peer.rpcIn[index];
        if (!entry) throw new Error(`unknown RPC number ${index}`);
        const row = { ...entry.decode(values), connection: peer.node };
        if (this.idle) this.heldRpcs.push({ id: entry.id, row });
        else this.rpcs.push(entry.id, row, this.phase === "fixed");
        return;
      }
      default: {
        const local = peer.kindIn[kind - FIRST_REGISTERED];
        if (local === undefined) throw new Error(`unknown message kind ${kind}`);
        const message: NetMessage = { peer, node: peer.node!, tick, channel, data: body, reader: () => createBitReader(body) };
        if (this.idle) this.messages.pushIdle(local, message);
        else this.messages.push(local, message);
      }
    }
  }

  // --- handshake --------------------------------------------------------------------------------

  private sendHello(peer: NetPeer): void {
    const set = (peer.hello = handshakeSet());
    this.clock.helloSent(this.nowMs());
    this.transmit(peer, "reliable", MSG_HELLO, 0, encodeHello(this.world.name, this.tickRate, set, peer.ticket));
  }

  /** Server: check a client's hello; accept it or close with the reason. */
  private accept(peer: NetPeer, body: Uint8Array): void {
    const hello = decodeHello(body);
    peer.ticket = hello.ticket;
    const set = handshakeSet();
    let reason = helloRefusal(hello, this.world.name, this.tickRate, set);
    if (!reason && this.admit) {
      try {
        reason = this.admit(peer.ticket, peer) ?? "";
      } catch (err) {
        reason = `The server World "${this.world.name}" couldn't check the join ticket: ${(err as Error).message}`;
      }
    }
    if (reason) return this.drop(peer, reason);
    peer.opened(this.nextConnectionId++, ConnectionState.open);
    peer.number(set);
    peer.node = this.createNode(`Connection ${peer.id}`, peer.id, ConnectionState.open);
    this.transmit(peer, "reliable", MSG_WELCOME, this.tick, encodeWelcome(peer.id, this.position(this.phase === "fixed")));
  }

  /** Client: the server accepted. */
  private welcomed(peer: NetPeer, tick: number, body: Uint8Array): void {
    const { id, serverPosition } = decodeWelcome(body);
    peer.opened(id, ConnectionState.open);
    peer.number(peer.hello ?? handshakeSet());
    if (peer.node?.isValid) peer.node.name = `Connection ${peer.id} (server)`;
    this.clock.welcomed(this.nowMs(), tick, serverPosition, this.position(this.phase === "fixed"));
    peer.rtt = this.time.rtt;
  }

  // --- ticks ------------------------------------------------------------------------------------

  /**
   * This World's position on its tick timeline right now, in ticks: at the start of a fixed step,
   * `tick` plus the time the Engine still has to catch up on; in update, `tick` plus `fixedAlpha`.
   */
  private position(fixed: boolean): number {
    const t = this.world.time;
    return fixed ? this.tick + this.world._accumulator / t.fixedDeltaTime - 1 : this.tick + t.fixedAlpha;
  }

  private updateTime(fixed: boolean): void {
    const time = this.time;
    time.tick = this.tick;
    if (this.role !== "client") {
      time.serverTick = time.interpolationTick = this.tick;
      time.interpolationFraction = 0;
      return;
    }
    // Fixed steps use the step's own position, so serverTick advances by one per step.
    this.clock.update(fixed ? this.tick : this.position(false));
  }

  // --- nodes and bookkeeping --------------------------------------------------------------------

  private createNode(name: string, id: number, state: number): GameObject {
    const world = this.world;
    const node = world._createNode(name, world.root.entity, { transform: false });
    node.addData(Connection, { id, state, rtt: 0, lastAckedTick: 0 });
    return node;
  }

  private removePeer(peer: NetPeer, reason: string, log: boolean): void {
    if (peer.state === "closed") return;
    const wasOpen = peer.state === "open";
    peer.state = "closed";
    this.peers.delete(peer.link);
    const node = peer.node;
    if (node?.isValid) {
      const data = node.getData(Connection);
      if (data) data.state = ConnectionState.closing;
      this.world._destroyNode(node.entity);
    }
    this.closed.push({ id: peer.id, reason });
    if (this.closed.length > 16) this.closed.shift();
    if (this.role === "client") this.clock.reset();
    if (log && (this.role === "client" || !wasOpen)) {
      const what = this.role === "client" ? "its connection to the server" : `a connection from ${peer.link.remote}`;
      console.warn(`[myco] World "${this.world.name}" ${wasOpen ? "lost" : "couldn't open"} ${what}: ${reason}`);
    }
  }

  /** Close a connection from this end, with a reason both ends see, and forget it at once. */
  private drop(peer: NetPeer, reason: string): void {
    if (peer.link.state !== "closed") peer.link.close(reason);
    this.removePeer(peer, reason, true);
  }

  private dropTransport(transport: Transport): void {
    const i = this.transports.indexOf(transport);
    if (i >= 0) this.transports.splice(i, 1);
    transport.close();
  }

  private nowMs(): number {
    return this.world.time.realtimeSinceStartup * 1000;
  }

  // --- T15 tools (additive): what the editor's Network panel and conditions sliders read --------

  /** @internal Every connection, those still in their handshake included. */
  allPeers(): NetPeer[] {
    return [...this.peers.values()];
  }

  /** @internal The session's transports (listening and connecting), e.g. to set loopback conditions. */
  transportList(): readonly Transport[] {
    return this.transports;
  }
}

/** @internal The World's session, created (and set to close with the World) if it has none. */
export function ensureSession(world: World): NetSession {
  let session = netSession(world);
  if (!session) {
    session = new NetSession(world);
    world._net = session;
    world._transports.add(session); // closed when the World is destroyed, like its transports
  }
  return session;
}

/** Loopback prefixes for Worlds no owner has (made directly, in tests); an owned World's comes from its owner (`_loopbackPrefix`). */
const ownerlessPrefixes = new WeakMap<World, string>();
let nextOwnerless = 1;

/** Where `world` listens over `transportName` with `options` (ADR 0255). Throws if a network transport has no port. */
function worldListenTarget(world: World, transportName: string, options: Record<string, unknown>): ListenTarget {
  const owner = world._owner;
  const engineName = () => {
    if (owner) return owner._loopbackPrefix;
    let prefix = ownerlessPrefixes.get(world);
    if (prefix === undefined) ownerlessPrefixes.set(world, (prefix = `world-${nextOwnerless++}`));
    return prefix;
  };
  const target = listenTarget(transportName, options, {
    // The owner's defaults (ADR 0067, 0255): the dedicated server's port for Worlds created at runtime.
    defaults: owner?._listenDefaults(transportName),
    // A path just makes a loopback name unique (ADR 0067): "engine-1/match/3".
    loopbackPrefix: engineName,
    loopbackName: () => `${engineName()}/${world.name}`,
  });
  if (!target) throw new Error(`World "${world.name}" can't listen over "${transportName}" without an address: give the link options.port or options.address.`);
  return target;
}

// --- the World's lifecycle (ADR 0615) -------------------------------------------------------------

_observeWorldLifecycle<World>({
  // Held, activating and paused Worlds: their systems don't run, so the session is pumped here, then what reads it.
  idleFrame: (world) => {
    const session = netSession(world);
    if (!session) return;
    session.idleFrame();
    _runAfterIdlePump(world); // what reads the pump (`idlePump.ts`): replication's newest state for held Worlds
  },
  onChange: (world, change) => {
    if (change.state === "playing" && change.previous !== "playing") netSession(world)?.resumed();
  },
});

// --- built-in systems ---------------------------------------------------------------------------

defineBuiltinSystem({
  name: "engine.NetReceiveTick",
  group: FixedStepSimulationSystemGroup,
  before: ["engine.FixedUpdateScripts"],
  onUpdate: ({ world }) => netSession(world)?.receive(true),
});
defineBuiltinSystem({
  name: "engine.NetReceive",
  group: SimulationSystemGroup,
  before: ["engine.UpdateScripts"],
  onUpdate: ({ world }) => netSession(world)?.receive(false),
});
defineBuiltinSystem({
  name: "engine.NetSend",
  group: PresentationSystemGroup,
  after: ["engine.LateUpdateScripts"],
  onUpdate: ({ world }) => netSession(world)?.endFrame(),
});
