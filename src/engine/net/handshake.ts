/**
 * The session handshake's hello (ADR 0033, 0457, 0518): what a client tells its server when the
 * transport opens, and the one rule for whether the server refuses it. The session sends and
 * reads hellos through this module and decides what to do with a refusal (close, with the reason).
 */
import { describeKind, type HandshakeSet } from "./catalogue";
import { createBitReader, createBitWriter, type BitReader } from "./codec";

/**
 * Bumped whenever the wire format or handshake changes; both ends must match. (2: field shapes in
 * replication spawns. 3: a join ticket at the end of `hello`, `str` RPC fields and replicated
 * string behavior fields, ADR 0067/0068. 4: a string table, active flags and parents in
 * replication, ADR 0100. 5: relevancy leaves, relayouts, sibling order and disabled components,
 * ADR 0121. 6: ghost spawns, despawns, leaves, relayouts and structure changes in a reliable
 * lifecycle message, snapshots carry states only, ADR 0402. 7: acks name late snapshot parts of
 * older ticks, which the client reads, ADR 0405. 8: field shapes take 4 bits of type for the data
 * component field kinds of ADR 0680, f64, i8, i16, u16, u32 and bool. 9: a data component's `ref(…)` field
 * sends the ghost id it points at, ADR 0683.)
 */
export const NET_PROTOCOL_VERSION = 9;

/** What a client's hello says. */
export interface Hello {
  readonly version: number;
  readonly tickRate: number;
  /** The client World's name, for refusal reasons. */
  readonly world: string;
  /** Its RPC descriptors and message kind names, as `handshakeSet()` lists them. */
  readonly rpcs: readonly string[];
  readonly kinds: readonly string[];
  /** Its join ticket (ADR 0068), "" for none. */
  readonly ticket: string;
}

/** A client's hello for its World and catalogue capture, at this end's protocol version. */
export function encodeHello(world: string, tickRate: number, set: HandshakeSet, ticket: string): Uint8Array {
  const w = createBitWriter();
  w.writeVarUint(NET_PROTOCOL_VERSION);
  w.writeFloat32(tickRate);
  w.writeString(world);
  w.writeVarUint(set.rpcDescriptors.length);
  for (const d of set.rpcDescriptors) w.writeString(d);
  w.writeVarUint(set.kindNames.length);
  for (const k of set.kindNames) w.writeString(k);
  w.writeString(ticket); // ADR 0068: a match World's join ticket ("" for none)
  return w.finish();
}

export function decodeHello(body: Uint8Array): Hello {
  const r = createBitReader(body);
  const version = r.readVarUint();
  const tickRate = r.readFloat32();
  const world = r.readString();
  const rpcs = readStrings(r);
  const kinds = readStrings(r);
  // The ticket is optional on the wire: a hello written without one ends here.
  const ticket = r.remaining >= 8 ? r.readString() : "";
  return { version, tickRate, world, rpcs, kinds, ticket };
}

/**
 * Why the server World `server` (at `tickRate`, defining `set`) refuses `hello`, or "" to accept:
 * a protocol version, tick rate, RPC, input or message kind mismatch.
 */
export function helloRefusal(hello: Hello, server: string, tickRate: number, set: HandshakeSet): string {
  const who = `World "${hello.world}"`;
  if (hello.version !== NET_PROTOCOL_VERSION) {
    return `Protocol version mismatch: ${who} speaks netcode version ${hello.version}, the server World "${server}" version ${NET_PROTOCOL_VERSION}.`;
  }
  if (Math.abs(hello.tickRate - tickRate) > tickRate * 1e-4) {
    return `Tick rate mismatch: ${who} runs at ${round(hello.tickRate)} ticks per second, the server World "${server}" at ${round(tickRate)}. Linked Worlds must use the same tick rate.`;
  }
  // Input streams carry their schema in their kind's name: a difference there is the game's
  // definitions, like an RPC's, not the engine's.
  const family = (names: readonly string[], f: "input" | "engine") => names.map(describeKind).filter((d) => d.family === f).map((d) => d.descriptor);
  return (
    setMismatch("RPC", hello.rpcs, set.rpcDescriptors) ||
    setMismatch("input", family(hello.kinds, "input"), family(set.kindNames, "input")) ||
    setMismatch("message kind", family(hello.kinds, "engine"), family(set.kindNames, "engine"), " (the client and server run different engine versions)")
  );
}

function readStrings(r: BitReader): string[] {
  const n = r.readVarUint();
  if (n > 100_000) throw new RangeError("too many strings");
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(r.readString());
  return out;
}

/** "" if the client's and server's lists hold the same things; otherwise what differs, as a reason. */
function setMismatch(what: string, client: readonly string[], server: readonly string[], hint = ""): string {
  const name = (descriptor: string) => descriptor.replace(/\(.*$/, "");
  const serverByName = new Map(server.map((d) => [name(d), d]));
  const clientByName = new Map(client.map((d) => [name(d), d]));
  const problems: string[] = [];
  const onlyClient = [...clientByName.keys()].filter((n) => !serverByName.has(n));
  const onlyServer = [...serverByName.keys()].filter((n) => !clientByName.has(n));
  if (onlyClient.length) problems.push(`only the client defines ${onlyClient.map((n) => `"${n}"`).join(", ")}`);
  if (onlyServer.length) problems.push(`only the server defines ${onlyServer.map((n) => `"${n}"`).join(", ")}`);
  for (const [n, d] of clientByName) {
    const s = serverByName.get(n);
    if (s !== undefined && s !== d) problems.push(`"${n}" differs (client ${d}, server ${s})`);
  }
  return problems.length ? `${what[0].toUpperCase()}${what.slice(1)} mismatch: ${problems.join("; ")}${hint}. Both ends must define the same ${what}s.` : "";
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
