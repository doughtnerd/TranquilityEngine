# 0495. Always-numbered ids, free sample paths and one natural order

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0465, 0342, 0348

## Context

`uniqueName` (ADR 0465) returns the base when it is free, then numbers it. The Studio's and the audio formats' ids
always carry their number (`fx1`, `a1`, `c4`, `m2`, `emitter1`), so a dozen modules hand-rolled
`for (let n = 1; ; n++) if (!used.has(prefix + n))`: `nextEffectId`, effect automation's `freeId`, the sequence's
`nextId`, the sample's `freeId` and its merge's `fresh`, the spatial scene's `freshId`, `freeEffectId`, `freeNoteId`,
`IdScope.fresh`, the graph's `freeId`, the loop migration's `.loop<n>` paths, Flatten's `.flat<n>.wav` and the
Profiler's `capture_NN`.

`freeSamplePath` copied `freeFilePath` but compared paths case-sensitively and ignored scripts: with
`Brake.sample.json` present, the base `brake` returned `brake.sample.json`, which collides on macOS and Windows.

The Captures tree sorted folders and files with plain `localeCompare` ("Take 10" before "Take 9") while the playlist,
sample and snapshot trees each built their own numeric `Intl.Collator`.

## Decision

- `Numbering` gains `always?: boolean`: the base is never returned bare. `NUMBERED` (`fx1`, `fx2`…, from 1, always) is
  the preset for ids; a call with its own format sets `always` too (`capture_01`). Every copy above is
  `uniqueName(prefix, taken, NUMBERED)` (a path is the stem numbered, then the suffix appended, as `freeFilePath` does).
- `freeSamplePath(project, folder, base)` is `freeFilePath(project, folder, base, ".sample.json")`.
- `src/engine/core/naturalOrder.ts` exports `naturalOrder(a, b)`, a sort comparator (numbers by value, case and
  accents ignored, "en" collation). The Captures, playlist, sample library, sample outline and snapshot trees use it.

## Consequences

**Positive**
- Fixed: a derived sample can no longer be given a path that differs only in case from a file, folder or script
  (`sampleWrites.test.ts`). Captures folders and files sort "Take 9" before "Take 10" (`profilerModels.test.ts`).
- A new always-numbered id is one call.

**Negative / costs**
- Behaviour change: the playlist tree's collator used the runtime's default locale; it now uses "en" like the others.
  Captures search results also sort naturally.

## Deprecates

The hand-rolled loops above (removed). The functions keep their names and signatures.

## As built

- Out of scope, left as they are: `PlaylistInspector`'s `param<n>` (owned elsewhere this wave), `ClipRows`'s
  `Curve <n>` (spaced, from 1), the layout file's `-<n>`, the generator bake's `.baked<n>`, and
  `inputDialogFiles.freeFilePath` (a file-list copy that is case-sensitive, like the sample one was; it takes a list,
  not a project). flipbookLogic keeps its own `naturalCompare` (a tie-break by plain comparison that its order relies on).
