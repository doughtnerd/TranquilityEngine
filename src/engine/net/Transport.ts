/**
 * Transports (ADR 0033): how bytes move between Worlds. Internal to the engine; game code sees
 * connections and RPCs, never sockets. Transports are polled once per World frame instead of
 * calling back, which fits the frame loop and the engine's no-event-system rule (ADR 0017).
 *
 * Implementations: loopback (T7), WebSocket (T9), which carries unreliable messages over a WebRTC
 * data channel beside its socket when both ends can (ADR 0333).
 */

/**
 * `reliable`: every message arrives, in order (RPCs, spawns, acks).
 * `unreliable`: messages may be lost; stale ones (older than the newest received) are dropped
 * (snapshots, inputs).
 */
export type Channel = "reliable" | "unreliable";

export type ConnectionState = "connecting" | "open" | "closed";

/** One end of a connection between two Worlds. */
export interface TransportConnection {
  /** Unique per transport instance. */
  readonly id: number;
  /** Human-readable peer address, for logs and the network panel. */
  readonly remote: string;
  readonly state: ConnectionState;
  /**
   * While set, an unreliable message of up to this many bytes travels as one lossy datagram (ADR
   * 0333); a bigger one still arrives, by a slower reliable path. Netcode sizes snapshots to fit.
   * Unset when unreliable messages share a stream with reliable ones (loopback, a plain WebSocket).
   */
  readonly maxDatagramBytes?: number;
  /**
   * Bytes sent on this connection that the network hasn't taken yet (ADR 0661): what waits in the socket's or the
   * reliable data channel's send buffer (`bufferedAmount`), plus anything the connection queues itself (messages sent
   * while connecting, fragments waiting for the channel to drain). 0 where sending never waits (loopback). A sender of
   * large or many reliable messages holds the next one back while this is over its high-water mark, instead of growing
   * the backlog until the transport closes the connection as too slow.
   */
  readonly bufferedBytes: number;
  /** Queue a message. Throws if the connection is closed. Large reliable messages are split by the transport. */
  send(channel: Channel, data: Uint8Array): void;
  close(reason?: string): void;
}

/** What happened since the last `poll()`. */
export type TransportEvent =
  | { kind: "open"; connection: TransportConnection }
  | { kind: "data"; connection: TransportConnection; channel: Channel; data: Uint8Array }
  | { kind: "close"; connection: TransportConnection; reason: string };

/** A transport endpoint owned by one World. A server listens; a client connects. */
export interface Transport {
  /** Server side: start accepting connections at `address` (meaning is transport-specific). */
  listen(address: string): Promise<void>;
  /** Client side: start connecting. The connection opens later (an `open` event from `poll`). */
  connect(address: string): TransportConnection;
  /** Everything that happened since the last call, in order. Called once per World frame. */
  poll(): TransportEvent[];
  /** Close every connection and stop listening. */
  close(): void;
}

/** Simulated network conditions (the loopback, and the editor's network sliders). */
export interface LinkConditions {
  /** One-way delay in milliseconds. */
  latencyMs?: number;
  /** Random extra delay, 0..jitterMs. */
  jitterMs?: number;
  /** Probability 0..1 that an unreliable message is dropped. Reliable ones are delayed instead (as by a retransmit). */
  loss?: number;
}

export type TransportFactory = (options: Record<string, unknown>) => Transport;

/** What a registered transport can do (ADR 0102). */
export interface TransportCapabilities {
  /**
   * Whether its transports can `listen` here. Default true. The browser WebSocket transport
   * can't (a page can't open a server socket), so links between two Worlds of one page that name
   * it connect over loopback instead.
   */
  readonly listen?: boolean;
}

const factories = new Map<string, TransportFactory>();
const capabilities = new Map<string, TransportCapabilities>();

/** Make a transport available by name to bootstrap links and `WorldHandle.connect`. */
export function registerTransport(name: string, factory: TransportFactory, caps: TransportCapabilities = {}): void {
  factories.set(name, factory);
  capabilities.set(name, caps);
}

/** @internal Whether transports registered as `name` can listen in this process (unknown names: true, so creating one reports the real error). */
export function transportCanListen(name: string): boolean {
  return capabilities.get(name)?.listen !== false;
}

/** Create a transport by name. Throws, naming the registered ones, if there's no such transport. */
export function createTransport(name: string, options: Record<string, unknown> = {}): Transport {
  const factory = factories.get(name);
  if (!factory) throw new Error(`There's no transport "${name}" (registered: ${[...factories.keys()].join(", ") || "none"}).`);
  return factory(options);
}

/**
 * Create a transport owned by a World: it's closed when the World is destroyed (or its Engine
 * disposed), so connections and listen addresses never outlive it. Netcode creates transports this
 * way; `createTransport` alone leaves closing to the caller.
 */
export function createWorldTransport(world: { readonly _transports: Set<{ close(): void }> }, name: string, options: Record<string, unknown> = {}): Transport {
  const transport = createTransport(name, options);
  world._transports.add(transport);
  return transport;
}

/** @internal Registered transport names (for the Worlds panel). */
export function listTransports(): string[] {
  return [...factories.keys()];
}
