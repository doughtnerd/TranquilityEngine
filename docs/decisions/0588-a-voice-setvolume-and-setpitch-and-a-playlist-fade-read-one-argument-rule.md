# 0588. A voice's setVolume and setPitch, and a playlist handle's fade, read one argument rule

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0098, 0343, 0508, 0524

## Context

ADR 0508 put the argument rules of a voice's `fade` and `stop` in `voiceArgs.ts` so both backends behind the seam read a value the same way. The seam's `setVolume` and `setPitch` stayed written twice, and differed:

- The core (`core/voices.ts`) ignored a non-finite volume or pitch, floored the volume at 0 and clamped the pitch to the voice range (1/16..16).
- The Babylon fallback (`babylonVoice.ts`) stored the value raw. `babylonMapping.ts` then read a `NaN` volume as **1**: `AudioSource.volume = NaN` played the voice at full volume on the fallback and left it unchanged on the core. A `NaN` pitch played at rate 1, and the pitch was not clamped to the voice range.

The playlist handle's `fade` (`playlists/handle.ts`, ADR 0343) clamped `to` with `Math.min(4, Math.max(0, to))`, which lets `NaN` through. `PlaylistInstance.fade` stored it as the instance's fade gain. `voiceLevels.apply` doesn't see a `NaN` change, so nothing moved at once. But the next ramp started from `NaN`, so every voice of the playback went to `NaN` volume until an immediate fade. The event handle ignores such a target, with one warning (ADR 0508).

## Decision

We will read `setVolume` and `setPitch` through `voiceArgs.ts` on both backends, and read the playlist handle's `fade` through the event handle's rules.

- `voiceArgs.ts` adds `voiceVolume(v): number | null`, which returns null for a non-finite value (the call is ignored) and otherwise `max(0, v)`. It also adds `voicePitch(rate): number | null`, which returns null for a non-finite rate and otherwise clamps it with `clampVoicePitch`. `CoreVoices.setVolume`/`setPitch` and `BabylonVoice.setVolume`/`setPitch` call them. The copies are deleted.
- `AudioPlaylistHandle.fade(to, seconds)` reads `fadeGain(to, warnOnce)` and `fadeDuration(seconds, warnOnce)`. A non-finite `to` is ignored with one warning. A value outside 0..4 is clamped with one warning. A bad duration becomes 0 with one warning.
- `PlaylistInstance.fade` ignores a non-finite `to`. This covers callers that bypass the handle, such as `AudioSource`'s volume sync.

## Alternatives considered

- **Guard only in `babylonMapping.soundVolume`.** This would map `NaN` to "keep the last value", but the mapping has no previous value to keep. It would also leave the pitch range and the playlist fade as they were.

## Consequences

**Positive**
- A `NaN` volume or pitch is a no-op on both backends. The fallback no longer plays it at full volume.
- The fallback clamps pitch to 1/16..16, as the core does.
- A playlist handle's `fade(NaN, …)` no longer turns later ramps into `NaN`.

**Negative / costs**
- Behaviour change on the Babylon fallback: `setPitch(100)` now plays at 16, and `setPitch(0)` at 1/16 (was 1).
- Behaviour change on playlist handles: an out-of-range or non-finite `fade` argument now warns once, as on event handles.

## Deprecates

The inline guards in `CoreVoices.setVolume`/`setPitch` and the clamp in `PlaylistHandle.fade` are removed. Nothing public changes.

## As built

- Tests: `babylonBackend.test.ts` "reads setVolume and setPitch by the seam's rules" and `playlists/lifecycle.test.ts` "the playlist handle's fade (ADR 0588)". Both fail without the fix. `lifecycle.test.ts` "a NaN volume leaves the playlist's level where it was" pins the `AudioSource` path. It passes either way, because `voiceLevels.apply` drops a `NaN` change, so the instance guard is defensive.
