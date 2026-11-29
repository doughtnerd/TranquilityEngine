/**
 * Lobbies (ADR 0068): snapshots and the wire format shared by the lobby server (`server.ts`) and
 * the lobby client (`client.ts`). The lobby's options are part of the core's Worlds config
 * (`core/lobbyOptions.ts`, ADR 0503).
 *
 * ## Wire
 *
 * Two registered message kinds on the reliable channel (`wire.ts`): `lobby.c2s` from a lobby client
 * World to the lobby server World, and `lobby.s2c` back. Each body starts with a varuint op code;
 * strings are the codec's (UTF-8, varuint length), maps are a varuint count then key/value pairs.
 *
 * Client to server: `HELLO name`, `QUICK settings`, `CREATE name public settings`, `JOIN code`,
 * `LEAVE`, `READY bool`, `SET key value`, `KICK slot`, `START`.
 *
 * Server to client: `STATE` (the client's whole view: public rooms, its room, its slot; sent when it
 * changes), `ERROR reason` (a refused action), `MATCH id transport address path ticket
 * clientTemplate` (a match started: join it) and `MATCH_END id results`.
 */
import type { BitReader, BitWriter } from "../codec";

/** Where the client side of the lobby is (ADR 0068). */
export type LobbyState = "offline" | "connecting" | "lobby" | "room" | "starting" | "match";

/** A room's phase: waiting for players, counting down to start, or playing a match. */
export type LobbyRoomState = "waiting" | "countdown" | "playing";

/** A public room, as `Lobby.rooms` lists it. */
export interface LobbyRoomInfo {
  readonly code: string;
  readonly name: string;
  /** How many members it has. */
  readonly members: number;
  readonly maxPlayers: number;
  readonly state: LobbyRoomState;
  readonly settings: Readonly<Record<string, string>>;
}

/** A room member. */
export interface LobbyMember {
  readonly slot: number;
  readonly name: string;
  readonly ready: boolean;
  readonly host: boolean;
}

/** The room the player is in, as `Lobby.room` shows it. */
export interface LobbyRoom {
  readonly id: number;
  /** The 5-letter join code. */
  readonly code: string;
  readonly name: string;
  readonly public: boolean;
  /** Made by quick match: it starts on its own after `quickMatchWait`, until a member readies up or the host changes a setting. */
  readonly quick: boolean;
  /** The host's slot. */
  readonly hostSlot: number;
  readonly maxPlayers: number;
  readonly minPlayers: number;
  readonly state: LobbyRoomState;
  /** Whole seconds left before the match starts, while `state` is `"countdown"`; else 0. */
  readonly countdown: number;
  readonly settings: Readonly<Record<string, string>>;
  /** Members by slot. */
  readonly members: readonly LobbyMember[];
  /** What the last match in this room passed to `Match.current.end(results)`, or null. */
  readonly results: Readonly<Record<string, string>> | null;
}

/** The player's place in their room, as `Lobby.me` shows it. */
export interface LobbyMe {
  readonly slot: number;
  readonly host: boolean;
  readonly name: string;
}

// --- wire ---------------------------------------------------------------------------------------

/** Client-to-server op codes. */
export const C2S = { hello: 1, quick: 2, create: 3, join: 4, leave: 5, ready: 6, set: 7, kick: 8, start: 9 } as const;
/** Server-to-client op codes. */
export const S2C = { state: 1, error: 2, match: 3, matchEnd: 4 } as const;

const ROOM_STATES: readonly LobbyRoomState[] = ["waiting", "countdown", "playing"];

/** Longest player or room name, in characters. */
export const MAX_NAME_LENGTH = 32;

/** A name as the lobby keeps it: trimmed, control characters dropped, at most `MAX_NAME_LENGTH` characters; `fallback` if empty. */
export function cleanName(name: unknown, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const text = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  return [...text].slice(0, MAX_NAME_LENGTH).join("") || fallback;
}

export function writeMap(w: BitWriter, map: Readonly<Record<string, string>>): void {
  const entries = Object.entries(map);
  w.writeVarUint(entries.length);
  for (const [k, v] of entries) {
    w.writeString(k);
    w.writeString(v);
  }
}

export function readMap(r: BitReader): Record<string, string> {
  const n = r.readVarUint();
  if (n > 256) throw new RangeError("too many map entries");
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) {
    const k = r.readString();
    out[k] = r.readString();
  }
  return out;
}

/** A client's whole view of the lobby (the `STATE` message). */
export interface LobbyView {
  readonly rooms: readonly LobbyRoomInfo[];
  readonly room: LobbyRoom | null;
  /** The player's slot in `room`, or -1. */
  readonly slot: number;
  /** The player's name, as the lobby has it. */
  readonly name: string;
}

export function writeView(w: BitWriter, view: LobbyView): void {
  w.writeVarUint(S2C.state);
  w.writeString(view.name);
  w.writeVarUint(view.rooms.length);
  for (const r of view.rooms) {
    w.writeString(r.code);
    w.writeString(r.name);
    w.writeVarUint(r.members);
    w.writeVarUint(r.maxPlayers);
    w.writeVarUint(ROOM_STATES.indexOf(r.state));
    writeMap(w, r.settings);
  }
  const room = view.room;
  w.writeBool(room !== null);
  if (!room) return;
  w.writeVarUint(view.slot);
  w.writeVarUint(room.id);
  w.writeString(room.code);
  w.writeString(room.name);
  w.writeBool(room.public);
  w.writeBool(room.quick);
  w.writeVarUint(room.hostSlot);
  w.writeVarUint(room.maxPlayers);
  w.writeVarUint(room.minPlayers);
  w.writeVarUint(ROOM_STATES.indexOf(room.state));
  w.writeVarUint(room.countdown);
  writeMap(w, room.settings);
  w.writeVarUint(room.members.length);
  for (const m of room.members) {
    w.writeVarUint(m.slot);
    w.writeString(m.name);
    w.writeBool(m.ready);
  }
  w.writeBool(room.results !== null);
  if (room.results) writeMap(w, room.results);
}

/** Read a `STATE` body (after its op code). */
export function readView(r: BitReader): LobbyView {
  const name = r.readString();
  const roomCount = r.readVarUint();
  if (roomCount > 100_000) throw new RangeError("too many rooms");
  const rooms: LobbyRoomInfo[] = [];
  for (let i = 0; i < roomCount; i++) {
    rooms.push({ code: r.readString(), name: r.readString(), members: r.readVarUint(), maxPlayers: r.readVarUint(), state: roomState(r.readVarUint()), settings: readMap(r) });
  }
  if (!r.readBool()) return { rooms, room: null, slot: -1, name };
  const slot = r.readVarUint();
  const id = r.readVarUint();
  const code = r.readString();
  const roomName = r.readString();
  const isPublic = r.readBool();
  const quick = r.readBool();
  const hostSlot = r.readVarUint();
  const maxPlayers = r.readVarUint();
  const minPlayers = r.readVarUint();
  const state = roomState(r.readVarUint());
  const countdown = r.readVarUint();
  const settings = readMap(r);
  const memberCount = r.readVarUint();
  if (memberCount > 64) throw new RangeError("too many members");
  const members: LobbyMember[] = [];
  for (let i = 0; i < memberCount; i++) {
    const s = r.readVarUint();
    members.push({ slot: s, name: r.readString(), ready: r.readBool(), host: s === hostSlot });
  }
  const results = r.readBool() ? readMap(r) : null;
  return { rooms, room: { id, code, name: roomName, public: isPublic, quick, hostSlot, maxPlayers, minPlayers, state, countdown, settings, members, results }, slot, name };
}

function roomState(i: number): LobbyRoomState {
  const s = ROOM_STATES[i];
  if (!s) throw new RangeError(`unknown room state ${i}`);
  return s;
}

/** A match to join (the `MATCH` message). */
export interface MatchTicket {
  readonly matchId: number;
  /** The transport the lobby (and so the match) listens over. */
  readonly transport: string;
  /** The match's address as the server knows it. */
  readonly address: string;
  /** Its path on the lobby's port (`/match/<id>`): clients joined to the lobby by URL resolve it against that. */
  readonly path: string;
  readonly ticket: string;
  readonly clientTemplate: string;
}

export function writeMatch(w: BitWriter, m: MatchTicket): void {
  w.writeVarUint(S2C.match);
  w.writeVarUint(m.matchId);
  w.writeString(m.transport);
  w.writeString(m.address);
  w.writeString(m.path);
  w.writeString(m.ticket);
  w.writeString(m.clientTemplate);
}

export function readMatch(r: BitReader): MatchTicket {
  return { matchId: r.readVarUint(), transport: r.readString(), address: r.readString(), path: r.readString(), ticket: r.readString(), clientTemplate: r.readString() };
}
