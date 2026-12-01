# 0626. A World has its audio key before its audio service starts

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0157, 0234, 0347, 0615, 0162

## Context

Every voice carries its World's key (the voice table's `world` byte, architecture §3.9). The key comes from the World's
`myco.audio` service: its host share, or a local key on the fallback. `worldKeyOf(world)` returned 0 while the service
didn't exist yet. The service's `load` is asynchronous (dynamic imports). A scene load awaits it, but a component attached
in code doesn't: the Studio's test scene player, a script adding an AudioSource. A source that played in that gap kept key 0
for good. Its World's key then became 1 or more, and the listener frame used that key. So Doppler, zones and occlusion (which
skip voices whose `world` isn't `frame.worldKey`), the World gate (0615) and World release never reached the voice. The
movingDoppler loopback rig showed it: depending on module-cache timing the shift was heard throughout, or never.

## Decision

A World gets its key at the first ask, and the service adopts it.

- `audioWorldKey(world)` in `core/service.ts` (what `worldKeyOf` returns) gives the running service's key. A World whose
  service is **starting** gets an **early key** from the same pool as the fallback's local keys (top of the range).
  Starting means asked for and not loaded yet: `_worldServiceStarting(world, id)`, new in `engine/core/worldServices.ts`.
  An AudioSource or AudioListener attached in code asks before its own `onEnable` runs, and so does the pending core's
  first frame. The early key is remembered per World and given back if the World is destroyed before its service starts.
  A World whose service isn't running or starting still gets 0. So a World that never starts the service keeps
  `audio.seed`'s own generator (key 0), as before.
- The service's constructor takes the early key (`takeEarlyKey`). On the fallback it becomes the local key. With a host it
  is passed to `AudioHost.attachWorld(owner, preferred)`, which gives the preferred key when it is free, else the lowest
  free key as before. The key stays out of the local pool until the service is disposed.
- A World that never asked before its service started gets the key it got before (the lowest free share key).

## Alternatives considered

- **Re-stamp the early voices when the service starts.** Voices don't know their World, only a key. Re-stamping would need a
  per-World record of every voice and playlist instance started in the gap, and a rekey on the voice table, the selection
  state and the playlist host. More state, more places to keep in step.
- **Defer plays until the service exists.** `play()` would return with nothing playing (`isPlaying` false), which breaks
  scripts that play and read straight away. A one-shot would also start late.

## Consequences

**Positive**
- A voice started while its World's service loads is that World's from its first frame. Tests: `audioLifecycle.test.ts`
  "a World's key while its service starts" covers the host share, the fallback, and a World destroyed first. The first two
  failed before the change: the key was 0.
- The loopback rigs no longer depend on when the service's load finishes.

**Negative / costs**
- A World that asks for its key before its service starts holds a key from the top of the range. Share keys then aren't
  strictly the lowest free ones.
- If the host has already given the early key to another World (only near 255 Worlds), the share gets another key and the
  early voices stay apart, as before.
- A script's one-shot in a World with no AudioSource or AudioListener, played before anything asked for the service, still
  carries 0. Nothing is starting yet, so there is no service to adopt a key.

## Deprecates

Nothing.

## As built

- `src/plugins/audio/runtime/core/service.ts` (`audioWorldKey`, `takeEarlyKey`, `heldLocalKey`), `core/context.ts`
  (`attachWorld`'s `preferred`), `AudioSource.ts` (`worldKeyOf` delegates), `engine/core/worldServices.ts`
  (`_worldServiceStarting`).
- Same wave, recorded here as notes: the rendezvous server caps connections at `RENDEZVOUS_MAX_CONNECTIONS` (every room's
  two seats plus 64); a connection past it gets `full` and is closed. Test: `rendezvous/server.test.ts`.
- Same wave, recorded here as notes: `time.network.rtt` keeps counting held-up round trips (0629's open question). A
  simulation of `ClientClock` (60 Hz, pings every 100 ms) compared it with leaving out samples longer than the window minimum
  plus 2 ticks. Filtering removed the overshoot after a 600 ms hold-up: peak RTT 209 → 64 ms, extra interpolation lag
  96 → 29 ms. But it made more inputs late after a lasting rise in latency (50 → 300 ms RTT: 115 → 205 late frames; up leg
  only: 123 → 183) and under 0–60 ms jitter (38 → 97). A late input is dropped by the server. The overshoot after a burst
  is the safe direction, so the smoothed RTT is unchanged.

## References

- `src/plugins/audio/runtime/testScene/movingDoppler.loopback.test.ts` (the rig that showed the race).
