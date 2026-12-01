// The editor's debug link, the parts without state (ADR 0376): where it listens (this machine only, or the LAN when
// Preferences allow it) and how the connected-builds menu and the accept prompt read. Which connecting builds are local
// (accepted without asking) is `engine/debugLink/remote.ts`'s, the reading both listening sides use. Pure.
import { DEBUG_LINK_PATH, DEFAULT_DEBUG_LINK_PORT, MAX_DEBUG_PORT, isDebugPort } from "../../engine/debugLink/config";
import { remoteHost, sameMachineRemote } from "../../engine/debugLink/remote";

/** The editor's debug link preferences. */
export interface DebugLinkPreferences {
  /** Listen for builds at all (default on). */
  readonly listen: boolean;
  /** Listen on every interface, so builds on other machines can connect (default off). */
  readonly lan: boolean;
  /** The port (default 7790). */
  readonly port: number;
  /**
   * A rendezvous's WebSocket URL (`ws://` or `wss://`) for room codes when no machine on the network hosts one (default
   * empty). Optional in the type: a value written before it existed reads as empty.
   */
  readonly rendezvous?: string;
  /** STUN/TURN URLs (`stun:`, `turn:`, `turns:`) for networks beyond this one (default none). Optional, as `rendezvous`. */
  readonly iceServers?: readonly string[];
}

export const DEFAULT_DEBUG_LINK_PREFERENCES: DebugLinkPreferences = { listen: true, lan: false, port: DEFAULT_DEBUG_LINK_PORT, rendezvous: "", iceServers: [] };

/** A stored preferences value read leniently (anything bad falls back to the default). */
export function cleanPreferences(raw: unknown): DebugLinkPreferences {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    listen: typeof r.listen === "boolean" ? r.listen : DEFAULT_DEBUG_LINK_PREFERENCES.listen,
    lan: typeof r.lan === "boolean" ? r.lan : DEFAULT_DEBUG_LINK_PREFERENCES.lan,
    port: cleanPort(r.port),
    rendezvous: cleanRendezvous(r.rendezvous),
    iceServers: cleanIceServers(r.iceServers),
  };
}

/** A rendezvous URL from a field: empty, or a `ws://` or `wss://` URL with a host (trimmed); else empty. */
export function cleanRendezvous(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "";
  try {
    const url = new URL(s);
    return (url.protocol === "ws:" || url.protocol === "wss:") && url.hostname ? s : "";
  } catch {
    return "";
  }
}

/** Whether a line is a STUN or TURN URL (`stun:`, `turn:` or `turns:`, then an address). */
export function isIceServerUrl(raw: string): boolean {
  return /^(stun|turns?):\S+$/i.test(raw.trim());
}

/** The ICE server URLs kept from a list (trimmed; blanks and anything that isn't a STUN or TURN URL are dropped). */
export function cleanIceServers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((u): u is string => typeof u === "string" && isIceServerUrl(u)).map((u) => u.trim());
}

/** The lowest port the editor listens on (below it are the system's ports). */
export const MIN_EDITOR_DEBUG_PORT = 1024;
/**
 * The highest port the editor listens on (ADR 0490, 0502): the editor's Play listens from the next port up and tries the
 * nine after that, like a build, so the next port must still be one a listening build may start from.
 */
export const MAX_EDITOR_DEBUG_PORT = MAX_DEBUG_PORT - 1;

/** A port from a field: an integer `MIN_EDITOR_DEBUG_PORT`..`MAX_EDITOR_DEBUG_PORT` (65525), else the default. */
export function cleanPort(raw: unknown): number {
  const n = typeof raw === "string" ? Number(raw.trim()) : raw;
  // Play's first port is the next one up, so it must be a port a build may start from (`isDebugPort`).
  return typeof n === "number" && n >= MIN_EDITOR_DEBUG_PORT && isDebugPort(n + 1) ? n : DEFAULT_DEBUG_LINK_PORT;
}

/** The transport address the editor listens at: loopback only, or every interface with `lan`. */
export function listenAddress(p: DebugLinkPreferences): string {
  return `ws://${p.lan ? "0.0.0.0" : "127.0.0.1"}:${p.port}${DEBUG_LINK_PATH}`;
}

/** The address a build on this machine connects to (shown in Preferences, written by exports). */
export function connectAddress(p: DebugLinkPreferences): string {
  return `ws://localhost:${p.port}${DEBUG_LINK_PATH}`;
}

/** A connected build as the menu lists it. */
export interface BuildEntry {
  readonly id: number;
  readonly name: string;
  readonly platform: string;
  readonly remote: string;
}

/** The menu's line for a build: its name, then where it runs when it isn't this machine. */
export function buildLabel(b: BuildEntry): string {
  // A build reached through a rendezvous room (ADR 0404) is named by the room's URL, which carries the room and its
  // token: show only where the rendezvous is.
  if (b.remote.includes("://")) {
    let host = "";
    try {
      host = new URL(b.remote).hostname.replace(/^\[|\]$/g, "");
    } catch {
      host = "";
    }
    const room = host === "" ? "a room" : sameMachineRemote(host) ? "this machine, through a room" : `${host}, through a room`;
    return `${b.name} (${b.platform}, ${room})`;
  }
  const where = sameMachineRemote(b.remote) ? "this machine" : remoteHost(b.remote);
  return `${b.name} (${b.platform}, ${where})`;
}

/** The status bar button's text. */
export function buildsButtonText(count: number, listening: boolean): string {
  if (count > 0) return count === 1 ? "1 build" : `${count} builds`;
  return listening ? "No builds" : "Debug link off";
}

/** The accept prompt's message for a build from another machine. */
export function acceptMessage(b: Pick<BuildEntry, "name" | "platform" | "remote">): string {
  return `"${b.name}" (${b.platform}) on ${remoteHost(b.remote)} wants to connect to this editor's debug link. A connected build can be inspected, and its live values changed, from this editor.`;
}
