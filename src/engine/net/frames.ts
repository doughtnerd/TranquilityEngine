/**
 * Session frames (ADR 0033, 0518): how one session message travels. Every transport message is a
 * header of two LEB128 varuints, the message kind and the sender's tick, then the body. Kinds below
 * `FIRST_REGISTERED` are the session's own (handshake, ping, pong, RPC); registered kinds
 * (`catalogue.ts`) are numbered from it per connection. This module also owns the bodies of the
 * session's own messages but the hello (`handshake.ts`), so nothing else knows their layout.
 */
import { createBitReader, createBitWriter, type BitReader, type BitWriter } from "./codec";

export const MSG_HELLO = 0;
export const MSG_WELCOME = 1;
export const MSG_PING = 2;
export const MSG_PONG = 3;
export const MSG_RPC = 4;
/** Registered message kinds are numbered from here on the wire. */
export const FIRST_REGISTERED = 8;

/** The most a message's header (its kind and tick, as varuints: up to 3 and 5 bytes) takes. */
export const MAX_HEADER_BYTES = 8;

const BUILTIN_KIND_NAMES = ["net.hello", "net.welcome", "net.ping", "net.pong", "net.rpc"];

/** The name of one of the session's own kinds (`net.hello` …), or undefined. */
export function builtinKindName(kind: number): string | undefined {
  return BUILTIN_KIND_NAMES[kind];
}

/** A whole session message: the header (the tick floored, never negative), then the body. */
export function encodeFrame(kind: number, tick: number, body: Uint8Array): Uint8Array {
  return concat(varuints(kind, Math.max(0, Math.floor(tick))), body);
}

/** Split a session message into its header and body. Throws a `RangeError` for a malformed header. */
export function decodeFrame(data: Uint8Array): { kind: number; tick: number; body: Uint8Array } {
  const [[kind, tick], at] = readVaruints(data, 2, "message header");
  return { kind, tick, body: data.subarray(at) };
}

/** An RPC message's body: its wire number, then its encoded values. */
export function encodeRpc(index: number, values: Uint8Array): Uint8Array {
  return concat(varuints(index), values);
}

export function decodeRpc(body: Uint8Array): { index: number; values: Uint8Array } {
  const [[index], at] = readVaruints(body, 1, "RPC number");
  return { index, values: body.subarray(at) };
}

/** The server's welcome: the connection's id and the server's tick position when it sent it. */
export function encodeWelcome(id: number, serverPosition: number): Uint8Array {
  const w = createBitWriter();
  w.writeVarUint(id);
  writePosition(w, serverPosition);
  return w.finish();
}

export function decodeWelcome(body: Uint8Array): { id: number; serverPosition: number } {
  const r = createBitReader(body);
  return { id: r.readVarUint(), serverPosition: readPosition(r) };
}

/** A client's ping: its sequence number and its smoothed RTT (whole ms), which the server shows on the connection. */
export function encodePing(seq: number, rtt: number): Uint8Array {
  const w = createBitWriter();
  w.writeVarUint(seq);
  w.writeVarUint(Math.round(rtt));
  return w.finish();
}

export function decodePing(body: Uint8Array): { seq: number; rtt: number } {
  const r = createBitReader(body);
  return { seq: r.readVarUint(), rtt: r.readVarUint() };
}

/** The server's pong: the ping's sequence number and the server's tick position when it answered. */
export function encodePong(seq: number, serverPosition: number): Uint8Array {
  const w = createBitWriter();
  w.writeVarUint(seq);
  writePosition(w, serverPosition);
  return w.finish();
}

export function decodePong(body: Uint8Array): { seq: number; serverPosition: number } {
  const r = createBitReader(body);
  return { seq: r.readVarUint(), serverPosition: readPosition(r) };
}

/** A message body as bytes: a copy of the given bytes, or what the function writes. */
export function toBytes(body: Uint8Array | ((writer: BitWriter) => void)): Uint8Array {
  if (body instanceof Uint8Array) return body.slice();
  const w = createBitWriter();
  body(w);
  return w.finish();
}

/** A tick position: whole ticks as a varuint, the fraction in 8 bits. */
function writePosition(w: BitWriter, position: number): void {
  const p = Math.max(0, position);
  const whole = Math.floor(p);
  w.writeVarUint(whole);
  w.writeBits(Math.min(255, Math.round((p - whole) * 256)), 8);
}

function readPosition(r: BitReader): number {
  return r.readVarUint() + r.readBits(8) / 256;
}

/** Varuints as whole bytes (LEB128: written from the start of a fresh writer, each 8-bit group is one byte). */
function varuints(...values: number[]): Uint8Array {
  const w = createBitWriter();
  for (const v of values) w.writeVarUint(v);
  return w.finish();
}

/** Read `count` varuints at the start of `data` (`what`, for the error): the values and the byte offset after them. */
function readVaruints(data: Uint8Array, count: number, what: string): [number[], number] {
  const r = createBitReader(data);
  const values: number[] = [];
  try {
    for (let i = 0; i < count; i++) values.push(r.readVarUint());
  } catch (err) {
    throw new RangeError(`malformed ${what}: ${(err as Error).message}`);
  }
  return [values, data.length - r.remaining / 8]; // whole bytes read: `remaining` counts bits
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
