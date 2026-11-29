# 0535. The audio package, sequence and clip registry runtimes are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0157, 0162, 0343, 0350, 0351, 0354, 0362, 0508, 0514, 0524, 0525

## Context

After waves 9–12 the three biggest files of the audio plugin runtime were `media/packages.ts` (1,048 lines, 21 imported
files), `playlists/sequence.ts` (1,044, 22) and `core/clipRegistry.ts` (1,039, 13). Each held several jobs:

- `packages.ts`: which packages exist and what each holds (media table or `audio.json`), the unit lifecycle, the clips
  loaded packages hold with their voices and finishing sweep, the package fetch, the handles, Worlds' references and
  the play rules.
- `sequence.ts`: one class building the arrangement, planning the playhead, the clip voices, the clip-map questions
  (mirrored for reversed clips), the whole musical clock (about 200 lines) and hot reload.
- `clipRegistry.ts`: the K9 contract, the slot table and decode, the wire records, the paced upload, the reserved
  (HRIR/MagLS) clips as a second registry inside it, and the ambisonic rules with their per-path memos.

A survey of copied knowledge found:

- **The package contents rule.** Over the sources the runtime had its own closure (exact includes plus their
  dependencies, globs matched live). The export and the Studio use `packageContents`, which also takes folder includes
  and the dependencies of glob-matched files. So at editor Play a sound a package pulls in through a folder include or a
  glob-matched playlist was in no package and played unloaded, while the build refused it: the strict rule did not show
  before export as ADR 0351 §7 promises.
- **A sound's runtime memory** (ADR 0351 §3) written three times: `packages.ts` `entryMemory`, `export/audio.ts`
  `memoryOf`, `studio/encoding/estimate.ts` `runtimeMemory`. Which entries live in the clip arena was a fourth rule
  beside `packMedia.ts` `streamsFromPack`.
- **A clip's bytes by format**: the registry's `adpcmBytes` and `bytesPerSample`, the reserved blobs' `reservedWordBytes`,
  and the worklet shell's `clipChunkBytes` / `clipSampleBytes` (in `coreMemory.ts`). CLIP_CHUNK's padded size was a
  literal three times; CLIP_UNLOAD was written three times and CLIP_BEGIN twice.
- **Loop rules**: a `parameter` binding's test (`op === ">" ? value > threshold : value < threshold`) in `sequence.ts`,
  `sampleVoice.ts` and `playlists/sampleLoops.ts`; a clip's loop override applied field by field in `sequence.ts` and by
  a spread in the Studio's `clipGeometry.ts`.
- **A bug in the copy**: the sequence copied only five override fields and `sampleFacts` dropped the sample loop's
  shapes, and `onJump` read the exit shape only from sequence loops. A sync clip's loop left by an `exit: "crossfade"`
  always crossfaded equal power, ignoring its sample loop's `exitShape` and the clip's override of it (ADR 0350).

## Decision

We will split each file along its jobs behind the same exported names, handing each part what it needs.

**Packages** (`media/`): `packages.ts` keeps unit lifecycles, the language switch, handles, Worlds and the play rules.

| Module | Interface | Needs |
|---|---|---|
| `packageDefinitions.ts` | `definitions()`, `holdersOf(path)`, `partCodeFor`, `partKey`, `packageOfUnit`, `isPartKey`, `unitLabel`, `unitInMessage`, `forgetDefinitions` | `Assets`, the media table, `packageContents` |
| `packageClips.ts` | `PackageClips` (`hold`, `trackVoice`, `letGo(name, paths, finish, pack)`, `memoryOf`, `packedSound`, `reset`), `PACKAGE_UNLOAD_FADE`, `objectUrlOf`, `revokeUrl`, `releaseDecoderPack` | `invalidateCached(path)` |
| `packageFetch.ts` | `fetchPackage(url, expected, progress)`, `ownBuffer` | — |
| `engine/audio/packaging/memory.ts` | `soundMemoryBytes(load, codec, frames, channels, bytes, headFrames)`, `packEntryMemoryBytes(entry)` | — (also the export and the Studio) |
| `core/packMedia.ts` | gains `inClipArena(entry)` beside `streamsFromPack` | — |

Over the sources a package holds what `packageContents` says over the files `Assets` lists (plus what it has without
listing), and a glob include still matches a file added later.

**Sequence** (`playlists/`): `SequenceNode` keeps building, planning, clip voices and reload.

- `sequenceClip.ts` — `SeqClip` (was the private `ClipRt`), `clipLoopOf(clip, facts)`, `pieceRun`, `pieceEnd`,
  `markerTimes`, `syncExitAfter`, `withoutEnvelopes`. Pure.
- `sequenceClock.ts` — `SequenceClock` over a `SequenceClockHost` (grid, clips, markers, history, playhead, `isActive`,
  clock): `hasGrid`, `hasExits`, `nextBoundary`, `secondsPerBeat`, `positionAt`, `nextGrid`; `moveEnd`. The node's
  `MusicalSource` members delegate (adding the stopped checks); `seek` stays on the node.
- `engine/audio/playlist/loopBehaviour.ts` gains `withLoopOverride(loop, override)` (also the Studio's `clipLoops`) and
  `loopBindingHolds(binding, value)` (also `sampleVoice.ts` and `sampleLoops.ts`).

**Clip registry** (`core/`): `clipRegistry.ts` keeps the K9 interface, the slot table, each clip's lifecycle and decode.

| Module | Interface |
|---|---|
| `clipTypes.ts` | `ClipState`, `ClipFailure`, `ClipInfo`, `ClipResidentListener`, `ReservedClipData` (re-exported by `clipRegistry.ts`; its importers are unchanged) |
| `clipWire.ts` | `createClipWire(send, nextSeq)` → `begin`, `chunk`, `unload` |
| `clipUploader.ts` | `ClipUploader` (`enqueuePcm`, `enqueueAdpcm`, `enqueueBlob`, `cancel`): the pacer and the pending data |
| `reservedClips.ts` | `ReservedClips` (`acquire`, `update`, `release`, `state`, `info`, `onResident`, `applyClipEvent`, `resend`, `readyIds`), `RESERVED_CLIP_LAST` |
| `ambisonicClips.ts` | `admitAmbisonic`, `checkAmbisonic`, `ambisonicImportGain`, `ambisonicStreamsByDefault`, `AMBISONIC_STREAM_OVER_SECONDS` |
| `clipBytes.ts` | `clipSampleBytes(format)`, `clipChunkBytes(format, channels, frames)` (moved from `worklet/coreMemory.ts`; worklet-safe) |
| `recordBytes.ts` | gains `clipChunkRecordBytes(payload)` |

No public `myco` API changes; none of these is a contract other domains import.

## Alternatives considered

- **Move the runtime clip map into `engine/audio/playlist/` for the Studio too.** The Studio's `clipPlan` fills a
  remainder with a partial pass where the runtime plays whole passes then silence; unifying them changes what the
  Studio draws and needs its own decision (see Open questions).
- **Re-export the ambisonic functions and `clipChunkBytes` from their old homes.** Two names for one thing (ADR 0525);
  their importers were few and were updated. The registry's value types are re-exported because 25 files import them
  as part of the K9 contract.
- **Split the package play rules (`mediaRefusal`, `mediaSource`, `mediaPlay`) out too.** They read unit state and start
  lenient loads, so they would need most of the lifecycle handed in.

## Consequences

**Positive** (lines / imported files): see As built.
- One rule each for what a package holds (runtime, export, Studio), a sound's runtime memory, a clip's bytes by format
  (registry and worklet shell), a CLIP_CHUNK's size, a binding's test and a clip's loop override.

**Negative / costs**
- Thirteen more files. `SequenceNode` reaches its clock through a host of closures.

**Behaviour changed on purpose (bugs, each with a failing-first test):**
- **Editor Play holds what the build packs.** A sound a package reaches through a folder include, or as a dependency of a
  glob-matched playlist, is refused while the package is unloaded under strict packaging, as in the build
  (`packages.test.ts` "holds what the export packs: a folder include and a glob-matched playlist's samples").
- **A sync clip's loop exits in its shape.** An `exit: "crossfade"` of a sync clip's loop crossfades in the sample
  loop's `exitShape`, or the clip's override of it (`sequence.test.ts` "a sync clip's crossfade exit takes its loop's
  exit shape").
- A `stream` package entry without a prefetch record (the export never writes one) counts 0 bytes of fallback memory
  (the shared rule), not its decoded size.

## Deprecates

`packages.ts`'s private `entryMemory`, `arenaResident`, `sourceHolds` closure and the clip helpers (moved);
`export/audio.ts` `memoryOf` (uses `soundMemoryBytes`); `clipRegistry.ts` `adpcmBytes`, `reservedWordBytes`, the
`importGains`/`longAmbisonic` memos and its exports `ambisonicImportGain`, `ambisonicStreamsByDefault`, `checkAmbisonic`,
`AMBISONIC_STREAM_OVER_SECONDS`, `RESERVED_CLIP_LAST` (now in their modules); `coreMemory.ts`'s `clipChunkBytes` and
`clipSampleBytes` (now `clipBytes.ts`); `sequence.ts`'s `ClipRt`, `MIRROR`, `withoutEnvelopes`, `moveEnd`.

## Open questions

- The Studio's sequence clip drawing (`studio/screens/playlists/sequence/clipGeometry.ts`) keeps its own clip map: it
  picks the first loop ending after the clip's start (the runtime: the sample's first loop) and fills a remainder with a
  partial pass (the runtime: whole passes, then silence after the tail). What plays and what is drawn differ for those
  clips; one map shared by both needs a decision on which rule is right.

## As built

- Lines / imported files: `packages.ts` 1,048/21 → 705/19 (`packageDefinitions` 157/10, `packageClips` 249/4,
  `packageFetch` 31/1); `sequence.ts` 1,044/22 → 809/23 (`sequenceClip` 142/8, `sequenceClock` 199/8; the node gained the
  two part imports and lost the clock's); `clipRegistry.ts` 1,039/13 → 698/15 (`clipTypes` 47/0, `clipWire` 51/2,
  `clipUploader` 130/5, `reservedClips` 190/5, `ambisonicClips` 93/3, `clipBytes` 35/1).
- `clipBytes.ts`, `clipWire.ts` and `recordBytes.ts` import only generated constants (no `TextEncoder`): the worklet
  shell imports `clipBytes.ts`.
- The bytes the registry sends are unchanged (the clip registry, span, worker, rebuild and HRIR/MagLS tests pass as before).
