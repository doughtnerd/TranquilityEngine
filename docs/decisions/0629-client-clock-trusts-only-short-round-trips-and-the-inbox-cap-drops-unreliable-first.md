# 0629. The client clock trusts only short round trips, and the inbox cap drops unreliable messages first

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0033, 0518, 0615, 0405

## Context

Wave 28 reviewed the netcode (`src/engine/net/`, `src/server/`) after PR #251 and found two places where one bad
moment corrupted state for longer than the moment lasted.

1. **Clock sync.** `ClientClock` (0518) turns every pong into a clock-offset sample:
   `serverPosition + rtt / 2 - localPosition`. That assumes the server answered halfway through the round trip. When
   one leg is held up (head-of-line blocking on the WebSocket's TCP stream after a lost segment, or a long local
   frame) the assumption is off by half the delay. A delay of 600 ms put the server-tick estimate more than 2 ticks
   off, and it then took seconds to smooth back. The offset snaps when a sample is more than 4 ticks off, so a larger
   delay moves `serverTick` and `interpolationTick` by the full error. Both are monotonic, so a jump forward is
   followed by a stall.
2. **Inbox cap.** `MessageInbox.push` capped each undrained kind at `MAX_QUEUED` (1024) by dropping the oldest message,
   whatever its channel. A kind can travel on both channels: a snapshot part too big for a datagram goes reliably
   (0405), and game kinds may mix them. So a burst of unreliable messages could push out a reliable one that came
   before it.

## Decision

- **Only short round trips set the clock offset.** `ClientClock` keeps the last `MIN_RTT_WINDOW` (16, about 1.6 s of
  pings) round trips. A sample longer than the shortest of them plus `OFFSET_RTT_SLACK_TICKS` (2 ticks) still updates
  the smoothed RTT (`time.network.rtt`, unchanged behaviour) but leaves the offset alone. The first sample after a
  connect, and the sample after a resync (0615), are taken whatever their length. A lasting rise in latency counts
  again once the window has moved past the old minimum. While it does, the offset doesn't need it: a rise that is the
  same both ways doesn't move the offset. `reset()` clears the window.
- **The inbox cap drops unreliable messages first.** When a kind's queue is full, `MessageInbox.push` drops its oldest
  *unreliable* message. Only a queue holding nothing but reliable messages drops its oldest reliable one. That keeps
  memory bounded against a peer that floods a kind nobody drains. `pushIdle` (0615) is unchanged.

The interfaces stay the same: `ClientClock`'s methods and `MessageInbox.push`/`drain`.

## Alternatives considered

- **Reject samples above a multiple of the smoothed RTT.** Tried first. A burst of held-up pongs raises the smoothed
  RTT quickly, so the later pongs in the burst passed the test with an error of several ticks.
- **Also leave held-up samples out of the smoothed RTT.** That would also keep `serverTick`'s RTT/2 term from
  overshooting after a burst. But it changes how fast `time.network.rtt` follows a real rise in latency, which input
  timing depends on. Left for its own decision.
- **Close the connection when a reliable message would be dropped.** That is stricter, but it blames whichever peer
  happens to push last, and a kind nobody drains would then disconnect players. Not done.

## Consequences

**Positive**
- A latency spike on the server-to-client path no longer moves the server-tick estimate. Its error stays within a tick.
  Test: `session.test.ts` "keeps the server-tick estimate when what the server sends is held up 600 ms". Before this
  change the error reached 2.2 ticks.
- A reliable message survives an unreliable flood of its kind. Test: `session.test.ts` "keeps an undrained reliable
  message when unreliable ones of its kind overflow the queue". Before this change the reliable message was dropped.

**Negative / costs**
- The offset follows a real one-way latency change only after up to `MIN_RTT_WINDOW` pings.
- A full queue now scans for its oldest unreliable message, O(n) per push. That only happens past the cap.
- The smoothed RTT still overshoots after a burst, so `serverTick` runs a few ticks further ahead for a second or two
  (unchanged).

## Deprecates

Nothing.

## Open questions

- Whether `time.network.rtt` should also discount held-up samples (see the second alternative).

## References

- `src/engine/net/clientClock.ts`, `src/engine/net/inbox.ts`; tests in `src/engine/tests/session.test.ts`.
