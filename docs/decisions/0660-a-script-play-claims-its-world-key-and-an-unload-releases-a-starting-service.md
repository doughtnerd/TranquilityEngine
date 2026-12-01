# 0660. A script's play claims its World's key, and an unload releases a service still starting

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0135, 0615, 0626, 0646

## Context

Wave 35 took a second look at the World lifecycle, scene loading and readiness. Three gaps had the same root: work a World
owns before its `myco.audio` service has started.

- **`Audio.play` and `Audio.playOneShot` got key 0** in a World with no AudioSource or AudioListener (ADR 0626's remaining
  gap; 0646 closed it for says and lines only). Such voices and playlist instances belonged to no World: its unload, gate
  and release never reached them.
- **An unload while a service was starting released nothing of it.** `_releaseWorldServices` released only running
  services. A World that played under its early key (0626) and was unloaded before its service's asynchronous load
  finished was torn down first, the late load was dropped, and the early-key voices and playlist instances played on. The
  key then went back to the pool, so the next World given it inherited them. Whether a test hit this depended on
  module-cache timing (the dialogue test passed only because earlier tests had warmed the dynamic imports).
- **A World destroyed before its service started** (`destroy()`, Engine dispose, a teardown without `unload()`) gave its
  early key back without stopping what played under it.

## Decision

- **Every play claims its World's key** with `claimAudioWorldKey(world)` (0646), as says and lines do: `Audio.play`,
  `Audio.playOneShot`, `AudioSource.play` and `AudioZone`'s sound. A World that runs the service but hasn't started it
  starts it now, and the play carries the key the service will take. (`AudioZone` isn't in the service's `neededBy`, so a
  scene whose only audio component was a zone played under key 0; an AudioSource in a World given its view after its load
  did too.) The take's seed (`capture/takeSeed.ts`) reads and reseeds the same claimed key, so it records the generator
  plays draw from.
- **`_releaseWorldServices` releases a service that is still starting** once it has started, within the same one-second
  limit as the running ones (`engine/core/worldServices.ts`). A start that fails or yields nothing has nothing to release.
  `WorldHandle.unload()` therefore waits for it before tearing the World down, so the service is created, releases (the
  audio fade, which reaches every voice, playlist instance, line and queued say under the key), then is disposed.
- **An early key whose World is destroyed first** fades out what played under it (the release fade the hostless service
  uses, 10 ms) before it returns to the pool (`core/service.ts`).

## Alternatives considered

- **Refuse plays until the service exists** — rejected by 0626: `play()` would return nothing playing.
- **Let the audio plugin track its own early plays and stop them on unload** — a per-World record of voices and instances,
  which 0626 rejected; the key already identifies them, and the generic service release is the place an unload waits.

## Consequences

**Positive**
- Every play a World's scripts start is that World's, whether or not its scene has an audio component; its unload takes it.
- An unload never leaves early-key sound behind, whatever the timing of the service's load. Tests:
  `src/plugins/audio/runtime/scriptPlayWorld.test.ts` (key 0 before), `src/engine/tests/worldServices.test.ts` "an unload
  while a service is starting…" (nothing created or released before: the load was dropped after teardown),
  `src/plugins/audio/runtime/core/audioLifecycle.test.ts` "a World destroyed before its service starts fades out…" (no
  fade before).

**Negative / costs**
- A play's pick generator is its World key's (`worldSeed(audio.seed, key)`), so a World that used to play under key 0
  without an audio component now draws from its allocated key's stream. Reproducible for a given order of World creation,
  as Worlds with audio components already were; tests that leaked Engines between boots drifted (the playlist test kit now
  disposes its Engine).
- The first play in a World with a view starts its audio service (on the Babylon fallback it holds only
  the World key and the Play-stop signal), as a say already did.
- An unload during a service's load waits for that load, at most one second, before the World is torn down.

## Deprecates

Nothing.

## As built

- `src/plugins/audio/runtime/oneShot.ts`, `playlists/scriptPlay.ts`, `AudioSource.ts`, `AudioZone.ts`,
  `capture/takeSeed.ts` (`claimAudioWorldKey`), `playlists/testKit.ts` (disposes its Engine), `core/service.ts` (the early
  key's destroyed listener fades), `src/engine/core/worldServices.ts` (`_releaseWorldServices`).
- A claimed key makes a play hold its clip for the World (the registry's `holders`, kept for replays until the World is
  released); key 0 never held. An invalidated clip (an edited file, a package unloaded) can't be acquired again, so
  `clipRegistry.invalidate` now drops its holds, and a package's arena-committed clip (`packageClips.free`) is invalidated
  after its hold goes. Before, an unloaded package's sound stayed in the arena while its World lived. Tests:
  `clipRegistry.test.ts` "invalidate drops Worlds' holds…", `media/packLoopback.test.ts` (the ADPCM package's arena is
  freed on unload).
- Docs: `WorldHandle.onChange` says when it is called (a state change at the end of the World's frame, the loading flags when
  a load begins or settles; it said "at the end of a frame" for both), and `pause()` names the activating refusal; the
  Worlds guide's handle table matches.
