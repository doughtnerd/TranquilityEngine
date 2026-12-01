# 0646. Says and lines belong to their World and ask for its audio key

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0355, 0354, 0615, 0626, 0644, 0076, 0351

## Context

ADR 0644 scoped dialogue by World key and left three gaps (its open questions):

- A World with no AudioSource or AudioListener has no audio service, so `audioWorldKey` is 0. `Audio.say` and
  `Audio.line` from its scripts played under key 0, and its unload (`PlaylistHost.stopWorld`, which skips 0) never
  reached them. ADR 0626 closed the same gap for components attached in code by asking for the service first.
- `Audio.line` subtitle-only lines (no file: no playlist instance) had no World at all, so an unload left them running.
- A queued say (and a pending `onInterrupted`) read `World.active` when its channel freed, so it started under whichever
  World was active then (and drew from that World's generator), not the World it was said in.

Wave 32's second look also found four small bugs elsewhere, recorded in As built.

## Decision

- **A say or line asks for its World's key.** `claimAudioWorldKey(world)` (`core/service.ts`) starts the World's
  `myco.audio` service when it isn't running or starting, as an AudioSource attached in code does, then returns
  `audioWorldKey(world)` — the running service's key, or the early key the starting service will take (0626).
- **A say keeps its World.** `SayRecord` holds the World it was said in (`scene`: the say's `node`'s World, else
  `World.active`, the calling script's) and that World's key. Its chance roll, picks and take state draw from that key's
  generator. A queued say and a pending `onInterrupted` start in that World: `startLine(handle, loc, options, trigger,
  world)` takes the World (default `World.active`), checks that World plays and plays under its key.
- **A line knows its World.** `LineHandle.worldKey` (internal) is set as it starts. The lines runtime implements
  `HostedRuntime.stopWorld`: an unload stops that World's `Audio.line` lines (subtitle-only ones included). Said lines stay
  the dialogue system's to stop, so their ends don't pump queued says into the next World.

## Alternatives considered

- **Re-stamp key-0 says when the World's service starts** — rejected by 0626 for voices (no per-World record of what
  played); the same applies to lines.
- **Hold a queued say until its World is active** — a World that stays loaded but inactive (an overlay's World behind
  another) would never speak its queue; the World gate (0615) already silences a World that isn't heard.

## Consequences

**Positive**
- A World's unload takes every say and line its scripts started, whether or not its scene has an audio component.
- A queued say speaks with its own World's key and generator. Tests: `dialogue.test.ts` "a World with no audio
  component…" and "a queued say starts in the World it was said in…" (both failed before: key 0).

**Negative / costs**
- The first say or line in a World with a view starts that World's audio service (on the Babylon fallback it holds
  only the World key and the Play-stop signal). A World that never says anything is unchanged.
- `Audio.play` one-shots still read `audioWorldKey` (0626's remaining gap); not changed here.

## Deprecates

Nothing.

## As built

- `src/plugins/audio/runtime/core/service.ts` (`claimAudioWorldKey`), `dialogue/dialogueSystem.ts` (`SayRecord.scene`,
  `rngOf`, `say(…, world)`), `localisation/lines.ts` (`LineHandle.worldKey`, `startLine(…, world)`, the runtime's
  `stopWorld`). Test: `dialogue/dialogue.test.ts`.
- Same wave, notes:
  - **UI fonts** (`engine/ui/fonts.ts`): a project font that failed to load is tried again on the first request after a
    wait that doubles per failure in a row (1 s to 60 s), and at once when its file changes (`Assets.onChanged`).
    `FrameBackoff` (0641) didn't fit: font requests aren't per-frame, so the wait is in milliseconds. Test:
    `engine/ui/fonts.test.ts`.
  - **Studio plan** (`studio/encoding/studioPlan.ts`): `renderOwners` reads a sample's render (`sample.source`) from
    the open sidecar document when there is one, not the saved JSON. Test: `encoding.test.ts` "the Studio's plan".
  - **Conversion cache facts** (`export/audioCacheFacts.ts`, new): the `<key>.json` facts file (`CACHE_EXT`,
    `parseCachedFacts`) and the Opus-on-more-than-two-channels fallback (`codecAfterDecode`, `notesOfCached`), shared
    by the export and the Studio's conversions instead of two copies. Facts gain `sourceChannels` when the fallback
    was taken, so a cache hit reports the same note (it reported none, in the Studio and in the export's report).
    Tests: `encoding.test.ts`, `export/audio.test.ts`.
  - **Escaped wildcards in package includes** (`engine/audio/encoding/pathGlob.ts` `literalPath`): the one path a
    wildcard-free include names, escapes resolved (`a\*.wav` names `a*.wav`). `packageContents`, the runtime's package
    sources (`packageDefinitions.ts`, which also missed an unlisted file named that way) and the Packages screen's
    own-entry check use it, so such an entry is the sound's own (removable, not added twice). Tests:
    `packagesModels.test.ts`, `pathGlob.test.ts`.

## References

ADR 0644 open questions; ADR 0626.
