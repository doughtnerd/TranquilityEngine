# 0563. Take replay plays each snapshot request as recorded, and Studio readers see unsaved sample edits

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0233, 0342, 0344, 0348, 0561

## Context

- A take's MIX records hold four snapshot requests (`plugins/audio/runtime/mix/scriptMix.ts`): the shorthand
  `Audio.snapshot(name, s)` (`snapshotStart`, value 1), a handle's `start(s?)` (`snapshotStart`, value 2, seconds -1 for
  "its own fade"), a handle's `stop(s?)` (`snapshotStop` naming the snapshot) and `Audio.clearSnapshot(s)`
  (`snapshotStop`, target ""). Take replay (`studio/runtime/takeReplay.ts`) had only `snapshot` and `clearSnapshot`:
  a named stop cleared every script snapshot, a handle's start faded the others out and its "own fade" became 0 s, and a
  seek put back only the last snapshot started (ADR 0561's open question).
- The Sequence view's sources (`sequenceSources.ts`), the Samples list's meta line (`libraryActions.ts`), its thumbnail
  (`MiniWave.tsx`) and the Inspector's forks list read sample sidecars and derived samples from the saved file
  (`project.assets.get`), so a Samples-screen edit showed there only once its write landed. Two of them also held
  their own copy of the "a sample's edits" rule, which differed (the Sequence view ignored a sidecar's legacy loop).

## Decision

- `ReplayTarget` gains `startSnapshot(name, seconds?)` and `stopSnapshot(name, seconds?)` beside `snapshot` (the
  shorthand) and `clearSnapshot`; replay issues each recorded request as the one the game made (seconds -1 passed as
  absent). A seek rebuilds the set of snapshots on at that time, in start order: the first through the shorthand (it
  fades out what replay had on), the rest with `startSnapshot`; none on clears them. `studioReplayTarget` maps the two
  new calls to `Audio.snapshot(name).start/stop`.
- `studio/screens/samples/sampleRead.ts` owns how the Studio reads a sample's edits: `readSample(project, path)` →
  `{ file, base, edits, derived }` through `readAsset`, so open documents' unsaved edits show at once. Audio file:
  the sidecar's `sample` block or legacy loop (`sampleEditsFromSidecar`), none of either null, a saved sidecar that
  doesn't parse undefined (unknown). Derived sample: its source, range start and block; one not read yet unknown.
  The Sequence view, the meta line and the thumbnail use it; the Inspector's forks read lineage with `readAsset`.

## Consequences

- Bug fixed: replay stops only the named snapshot; a handle's start keeps the others and uses its own fade; a seek
  restores every snapshot on (`takeReplay.test.ts`, two tests that failed before).
- Bug fixed: an unsaved Samples edit (kind, trim, loops, tempo) shows in the Sequence view, the lint's tempo and the
  Samples row before the write (`sequenceSources.test.ts`, `libraryActions.test.ts`, failing before).
- On purpose: the Sequence view now shows a sidecar's legacy loop (as the Samples screen does); a derived sample with
  no lineage reads its source as its parent (the engine's parse), so it lists as a fork of that file.
- The "value 2 = a handle's start" convention lives in `scriptMix.ts` and `takeReplay.ts`; the take format doesn't
  name it.

## Deprecates

`sequenceSources.ts`'s `resolveSample`, `libraryActions.ts`'s `editsOf`.

## Open questions

- Name the snapshot-start kinds in the take format (`engine/audio/take/types.ts`) so writer and replay share them.
- Other Studio readers still read saved files: `generatorEntries.libraryGenerators` (row kind/preset),
  `usesOf` reference scans, `projectPlanSource.json` (the export plan, which should read what is saved).

## References

- As built: `src/studio/runtime/takeReplay.ts`, `src/studio/screens/samples/sampleRead.ts`.
