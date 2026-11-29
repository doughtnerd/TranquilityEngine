# 0518. The net session is composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0033 (netcode), 0036, 0102 (joining Worlds), 0311 (the session answers net questions), 0457 (catalogue), 0471

## Context

`src/engine/net/session.ts` had grown to 1266 lines doing six jobs: connection bookkeeping (`NetPeer`), the session wire format (header varuints, the welcome, ping, pong and RPC bodies, tick positions), the hello and its refusal rule, a client's clock sync (RTT and offset smoothing, outstanding pings, the `serverTick` and interpolation timeline), the receive queues (registered-kind messages and RPC rows kept per fixed step and frame), and the functions that join Worlds (`connectWorlds`, `listenWorld`, `connectWorld`). Every part read and wrote the session's fields directly; the RTT was written to the peer and its `Connection` node in three places.

Two bugs sat in the connection lifetime:
- **A kicked client's messages still arrived.** A server kicks by destroying the connection node. The session noticed only after polling its transports, then closed the link and waited for the close event, so whatever that client had sent in the meantime was routed: RPC rows and queued messages whose `connection` was a destroyed node, and the peer stayed in `openPeers()` (and answered `ownerPeer`) until the close event came back.
- **A disconnected client kept its old RTT.** The timeline reset on disconnect cleared the tick estimate but left `time.network.rtt` at the lost link's value.

## Decision

We will keep `session.ts` as the World's net owner and its one interface (`netSession`, `ensureSession`, `NetSession`, `NetPeer` and the constants keep their names and module), and compose it from parts, each told what it needs:

- **`net/peer.ts`**: `NetPeer` (re-exported by the session), `NetTraffic`, `Outgoing`. A peer numbers kinds and RPCs (`number`), becomes open (`opened(id, state)`), names wire kinds (`wireKindName`) and counts traffic (`countSent`, `countReceived`); `rtt` and `lastAckedTick` are accessors that keep the node's `Connection` in step.
- **`net/frames.ts`**: the session's own wire kinds (`MSG_*`, `FIRST_REGISTERED`, `MAX_HEADER_BYTES`), `encodeFrame`/`decodeFrame`, and encoders/decoders for the welcome, ping, pong and RPC bodies, plus `toBytes`. Nothing else knows those layouts.
- **`net/handshake.ts`**: `NET_PROTOCOL_VERSION`, `encodeHello`/`decodeHello` and `helloRefusal(hello, serverName, tickRate, set)`, the one rule for refusing a client (version, tick rate, RPC, input and engine kind mismatches).
- **`net/clientClock.ts`**: `ClientClock(time, tickMs)`. The session tells it `helloSent`, `welcomed`, `ping`/`pingDue`, `ponged`, `heard(tick)`, `update(position)` and `reset()`, passing the World's own tick position; the clock owns the smoothing, the offset, outstanding pings and `time.network`'s client fields. The session exposes `estimatedServerTick`, `newestServerTick`, `interpolationMs` and `commandSlack` as read-only getters over it.
- **`net/inbox.ts`**: `MessageInbox` (per-kind queues capped at `MAX_QUEUED`, `drain`) and `RpcInbox(frameClock)` (`push`, `read`, `prune` by fixed step and frame). `NetMessage` lives here (re-exported by the session).
- **`net/links.ts`**: `connectWorlds`, `listenWorld`, `connectWorld`. Their callers (`boot/WorldHandle.ts`, `boot/linkApplier.ts`, `server/run.ts`) import them from here; `links.ts` depends on the session, never the reverse.

The session keeps roles, transports and listeners, the peer map, routing, timeouts, the net questions of ADR 0311 and the built-in systems.

## Alternatives considered

- **Leave the file whole** — it is not one algorithm or one table: the clock sync and the frame layouts change for different reasons than connection bookkeeping, and the tests of one part had to drive all of it.
- **Re-export the link functions from the session** — keeps three importers unchanged but leaves the session's interface wider than its job; the importers were few.

## Consequences

**Positive**
- `session.ts` drops from 1266 to about 850 lines; each part needs one or two collaborators and no `World` but what it is passed.
- One place each for the wire layouts, the refusal rule, the RTT write to a peer and the clock model.

**Negative / costs**
- Seven files instead of one for the session's behaviour.

**Behaviour changed on purpose (bug fixes)**
- A connection whose node was destroyed is closed and forgotten at the start of the next receive, before polling: nothing more is read from it, it leaves `openPeers()` at once, and the client's close reason is the same.
- A client's `time.network.rtt` reads 0 once its connection is lost (and when it connects again) until the new link measures a round trip, like a new connection's `Connection.rtt`.

## Deprecates

The session's private wire helpers (`varuints`, `readVaruints`, `concat`, `writePosition`, `readPosition`, `readStrings`, `setMismatch`, `wireKindName`), its `resetTimeline`, `sample`, `ping`, `pong`, `ponged`, `pushRow` and `pruneRows`, and the public writable fields `interpolationMs`, `commandSlack`, `estimatedServerTick` and `newestServerTick` (now getters): removed or moved into the parts above.

## Open questions

None.

## As built (2026-11-29)

- Tests: `engine/tests/session.test.ts` "RPCs (T10) never arrive from a kicked client once the server destroyed its connection node" (failed before: a row from the destroyed node arrived) and "removes the client's connection node when the server World is destroyed" (now also checks the RTT reads 0 afterwards; failed before with the old link's RTT). The rest of the session, netcode and lobby suites run unchanged through the same interface.
