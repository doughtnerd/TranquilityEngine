// WebSocket upgrade plumbing shared by the Node servers (ADR 0489): the game server's WebSocket transport
// (websocketServer.ts) and the debug link's rendezvous (rendezvousService.ts, which the dev server mounts through
// src/vite/rendezvousPlugin.ts). Node only.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

/**
 * The path an upgrade request asks for: its URL without the query, percent-decoded (a client asking for "/my room"
 * sends "/my%20room"), "/" when empty. A path that doesn't decode is compared as sent.
 */
export function upgradePath(request: IncomingMessage): string {
  const raw = request.url ?? "/";
  const q = raw.indexOf("?");
  const path = q >= 0 ? raw.slice(0, q) : raw;
  try {
    return decodeURIComponent(path) || "/";
  } catch {
    return path || "/";
  }
}

/** Answer an upgrade request with a plain HTTP error (`status` and `text`) and close its socket. */
export function refuseUpgrade(socket: Duplex, status: number, text: string): void {
  try {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  } catch {
    // The socket is already gone.
  }
  socket.destroy();
}

/** An HTTP server that only speaks WebSocket: a plain request gets 426 Upgrade Required. Not listening yet. */
export function upgradeOnlyServer(): Server {
  return createServer((_request, response) => {
    response.writeHead(426, { "Content-Type": "text/plain" });
    response.end("Upgrade Required");
  });
}

/**
 * `ws://host:port/path` for clients on this machine reaching a server bound at `bound`: wildcard hosts become
 * localhost, IPv6 hosts are bracketed, each path segment is percent-encoded (so a "?" or "#" in it stays part of the
 * path `upgradePath` decodes, not a query or fragment), and "/" adds nothing.
 */
export function localWsUrl(bound: AddressInfo, path: string): string {
  const host = bound.address === "0.0.0.0" || bound.address === "::" ? "localhost" : bound.family === "IPv6" ? `[${bound.address}]` : bound.address;
  return `ws://${host}:${bound.port}${path === "/" ? "" : path.split("/").map(encodeURIComponent).join("/")}`;
}
