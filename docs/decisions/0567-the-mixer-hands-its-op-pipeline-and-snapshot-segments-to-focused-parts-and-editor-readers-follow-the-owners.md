# 0567. The mixer hands its op pipeline and snapshot segments to focused parts, and editor readers follow the owners

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0175, 0344, 0529, 0559, 0563, 0108, 0233

## Context

- ADR 0529 left `engine/audio/mixer.ts` (1,137 lines) whole: the op pipeline, snapshot planning, lanes and `resolve`
  "share one state". A second look found two parts that don't:
  - **The op pipeline** (`apply`, `applyOld`, `applyProject`, `notSent`; ADR 0175, 0344) is a policy: refusal, class,
    capability rules, the project op's old-op diff and its answer. Of the mixer it reads the settings, the project and
    whether a bus has state, and commits a new project; everything else (`opClass`, `opRefusal`, `diffOps`,
    `projectOpRefusal`, `liveRuleAnswer`, `unsupportedAnswer`) was imported only for it.
  - **Snapshot planning's maths** (segment end, gain targets at and before the break, ramp lengths, the from-blend
    values) reads only the `SnapshotPlayer` and an effect-parameter base; only the lane writes need the bus states.
- ADR 0563 open: the Studio Library's generator rows (`generatorEntries.libraryGenerators`) parsed the saved file, so a
  generator's unsaved edit showed its kind and preset only once written.
- ADR 0559 open: the editor's camera wireframe drew a pixel-perfect camera at `orthographicSize`, not the whole-number
  zoom size its projection uses.

## Decision

| Module | Interface | Used by |
|---|---|---|
| `engine/audio/mixOpPipeline.ts` | `MixOpTarget` (moved; `mixer.ts` re-exports it), `MixOpModel { settings, project, hasBus, setOcclusionCurves, commitProject(next, renames, send) }`, `applyMixOp(model, target, op)` | `Mixer.apply` (the mixer implements the model port privately) |
| `engine/audio/snapshotSegment.ts` | `SNAPSHOT_SEGMENT_MS` (moved; re-exported), `SnapshotBase`, `SnapshotSegment { end, seconds, gainSeconds, effects, effectsNow, gain(name), gainNow(name) }`, `planSnapshotSegment(player, now, minSeconds, fromBlend, base, maxGain)` | `Mixer.planSnapshots`, which writes the lanes |
| `Camera._orthographicSizeOn(canvas)` | the half-height the camera draws at on a canvas (`_effectiveOrthographicSize` for its rectangle's height there) | the editor's camera wireframe (`editorIcons.ts`) |
| `generatorScreen.libraryGeneratorRows(query)` | the Library's rows, read through `loadGenerator` (`readAsset`); a listed file with no saved value has no kind | `GeneratorLibraryPanel` |

`libraryGenerators(files, query, load)` now takes the current `GeneratorBody | null` per path (as `addItems` does)
instead of raw JSON.

**Left in `Mixer`, cohesive:** the lanes (`retarget`, `lane`, `ramp`) need the heard clock, the stamp clock, the
sequence counter, the capture tap and the change flag, and their ramps live in the bus states that `setClock`,
`update`, `resolve` and `laneGain` also walk: a `Lanes` class would take all of those back as callbacks. `resolve`
reads every lane, the solo tree and the duck source of the same states. `_applyLive`/`lift`/`setProject` mutate the
bus maps and slot tombstones.

## Consequences

**Positive**
- `mixer.ts` 1,137 → 1,050 lines; the pipeline (113 lines, 6 imports) and the segment plan (70 lines, 3 imports)
  are testable alone (`snapshotSegment.test.ts`). The mixer no longer imports `busCapability`.
- One owner for a camera's drawn size: the wireframe and the projection agree for pixel-perfect cameras.

**Negative / costs**
- `mixer.ts` imports 22 files (21 before: `busCapability` gone, the two parts added). Two more files.

**Behaviour changed on purpose (bugs, each with a failing-first test):**
- The editor draws a pixel-perfect camera's frustum at its whole-number zoom size on the display
  (`babylonEditorDrawing.test.ts` "draws a pixel-perfect camera's frustum…").
- The Studio Library's generator rows show an open generator's unsaved kind and preset at once
  (`generatorScreen.test.ts`).

## Deprecates

`Mixer`'s private `applyOld`, `applyProject`, `notSent` and `BREAK_EPSILON` (now the modules above).

## Open questions

- `usesOf` reference scans still read saved files (ADR 0563).

## References

- As built: `src/engine/audio/mixOpPipeline.ts`, `src/engine/audio/snapshotSegment.ts`, `src/engine/render/camera.ts`,
  `src/studio/screens/playlists/generator/generatorScreen.ts`.
