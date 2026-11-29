/**
 * Joining Worlds (ADR 0033, 0036, 0102, 0518): the operations bootstrap links, `WorldHandle` and
 * the dedicated server use to make a World listen, connect, or both at once. Each works through
 * the Worlds' sessions (`session.ts`), creating them when needed; the checks that span two Worlds
 * (roles, an in-page WebSocket link falling back to loopback) live here.
 */
import type { World } from "../core/World";
import { ensureSession, netSession } from "./session";
import { transportCanListen } from "./Transport";

/**
 * @internal Join `client` to `server` over a transport: the server listens (once per transport
 * and address) and the client connects. Throws at once for what can be checked at once (roles,
 * a missing port); the promise rejects if listening fails. For loopback, the client is connecting
 * when this returns.
 */
export function connectWorlds(client: World, server: World, transportName: string, options: Record<string, unknown> = {}): Promise<void> {
  if (client === server) throw new Error(`Can't connect World "${client.name}" to itself.`);
  const clientSession = netSession(client);
  if (clientSession?.isServer) throw new Error(`World "${client.name}" is already a network server; a World can't be both a server and a client yet.`);
  if (clientSession?.serverPeer) throw new Error(`World "${client.name}" is already connected to a server; a client World has one connection.`);
  if (netSession(server)?.isClient) throw new Error(`World "${server.name}" is already a network client; a World can't be both a server and a client yet.`);
  // ADR 0102: both Worlds are in this process, and this transport can't listen here (the browser
  // WebSocket transport): connect them over loopback, which is what the link would mean in a page.
  if (!transportCanListen(transportName)) {
    const { address: _a, port: _p, host: _h, url: _u, ...rest } = options;
    console.info(
      `[myco] Worlds "${client.name}" → "${server.name}": "${transportName}" can't listen here (a browser page can't open a server socket), ` +
        `so these two Worlds of one page connect over "loopback" instead. A dedicated server (npm run server) still listens over "${transportName}".`,
    );
    transportName = "loopback";
    options = rest;
  }
  const listener = ensureSession(server).listen(transportName, options);
  if (listener.address !== null) {
    ensureSession(client).connect(transportName, listener.address, options);
    return Promise.resolve();
  }
  return listener.ready.then((address) => {
    // Either World may have been destroyed while the server started listening.
    if (isDestroyed(client) || isDestroyed(server)) return;
    ensureSession(client).connect(transportName, address, options);
  });
}

/**
 * @internal Server only: listen over a transport without a client World in this Engine (a
 * dedicated server, or clients in another Engine). Resolves with the address clients in this
 * process can connect to.
 */
export function listenWorld(server: World, transportName: string, options: Record<string, unknown> = {}): Promise<string> {
  const listener = ensureSession(server).listen(transportName, options);
  return listener.address !== null ? Promise.resolve(listener.address) : listener.ready;
}

/** @internal Client only: connect to a server by address (`options.url`, else `options.address`), with no server World in this Engine. */
export function connectWorld(client: World, transportName: string, options: Record<string, unknown>): void {
  const address = typeof options.url === "string" ? options.url : typeof options.address === "string" ? options.address : undefined;
  if (address === undefined) throw new Error(`Connecting World "${client.name}" over "${transportName}" needs options.url or options.address.`);
  ensureSession(client).connect(transportName, address, options);
}

/** A World its owner dropped (destroyed, ADR 0281). A World no owner has (made directly, in a test) counts as alive. */
function isDestroyed(world: World): boolean {
  return world._owner !== null && world._owner._handleOf(world) === null;
}
