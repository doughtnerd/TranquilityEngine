# 0489. One WebSocket upgrade plumbing for the Node servers

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0033, 0035, 0067, 0403, 0404

## Context

Two Node servers answer WebSocket upgrade requests themselves: the game server's WebSocket transport
(`src/server/websocketServer.ts`, ADR 0033, 0067) and the debug link's rendezvous (`src/server/rendezvousService.ts`,
ADR 0403, 0404), which the dev server also mounts through `src/vite/rendezvousPlugin.ts`. The rendezvous was written by
copying the transport's plumbing, and the copies had drifted:

- Reading the request's path: the transport percent-decoded it (`requestPath`), the rendezvous didn't (`pathOf`). A
  rendezvous at a path with a space, which clients send as `%20`, never matched and every client got 404.
- Refusing an upgrade with a plain HTTP status, and the 426 "Upgrade Required" server for plain requests: two copies each.
- The local `ws://` URL: the transport bracketed IPv6, encoded the path and dropped a lone `/`; the rendezvous wrote the
  path raw.

## Decision

We will keep the upgrade plumbing in one Node module, `src/server/httpUpgrade.ts`, and both servers use it:

```ts
upgradePath(request): string                    // URL path without the query, percent-decoded; "/" when empty; as sent if it won't decode
refuseUpgrade(socket, status, text): void        // plain HTTP status reply, then destroy the socket
upgradeOnlyServer(): http.Server                 // plain requests get 426 Upgrade Required; not listening yet
localWsUrl(bound: AddressInfo, path): string     // ws://host:port/path; wildcard → localhost, IPv6 bracketed, path encodeURI'd, "/" adds nothing
```

The transport's behaviour is the canonical one in every case.

## Consequences

**Positive**
- Fixed: a rendezvous at a path with a space accepts clients (`rendezvousService.test.ts`, "answers at a path with a
  space"). The dev server's rendezvous plugin gets the fix too, since it runs the same service.

**Negative / costs**
- Behaviour change: `RunningRendezvous.url` is now percent-encoded (`/my%20room`), and a rendezvous at `/` reports
  `ws://host:port` without the trailing slash. Both name the same endpoint as before.

## Deprecates

Removed: `requestPath` and `refuse` in `websocketServer.ts`, `pathOf` and `refuse` in `rendezvousService.ts`, and both
inline 426 handlers and URL builders.

## As built

- `src/server/httpUpgrade.ts`.
- Callers: `src/server/websocketServer.ts` (all four), `src/server/rendezvousService.ts` (all four).
- Test: `src/server/rendezvousService.test.ts` (fails before the change: the clients never join).
