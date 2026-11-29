# 0499. Editor, plugin and studio compares use deepEqual

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0483, 0498

## Context

[0483](0483-one-structural-equality.md) made `deepEqual` (`src/engine/core/deepEqual.ts`) the engine's one structural
equality and left an open question: about forty `JSON.stringify(a) === JSON.stringify(b)` compares, and local
`same`/`sameJson`/`sameValue`/`sameCurve` helpers, remained in `src/editor`, `src/plugins` and `src/studio`. Most are
no-op checks in edit paths ("did this edit change anything?"). Comparing JSON text counts key order, so a value equal to
the stored one with its keys in another order became a change: an undo step, a dirty scene, a rewritten file section or
a re-sent runtime update.

## Decision

We will answer "is this the same data?" with `deepEqual` everywhere in those trees. The local helpers are deleted and
their callers call `deepEqual`. A domain helper that compares more than data (`hoistModel.ts` `sameEffect`: type, `on`,
then the parameters) keeps its name and uses `deepEqual` for the data part.

We keep a JSON text compare only where the question is "would the serialised text be the same?".

Routed (36 files): editor `componentField.ts` (2), `overrideWriter.ts` (helper), `projectSettingsModel.ts`
(`withSettings`), `projectSettingsSection.ts`, `settingsSection.ts`, `runtimeInspect.ts`, `graph/document.ts`,
`layout/model.ts`, `sdk/parameterList.ts` (helper), `ui/WorldsPanel.tsx` (helper), `ui/curves/curveEditorModel.ts`,
`ui/curves/CurveField.tsx`; particles `ui/particleGraph/layout.ts`, `particleGraph/graphEdit.ts`, `assetDocs.ts`; audio
runtime `playlists/sequence.ts`, `localisation/lineRegistry.ts`, `core/busIndex.ts`; ragdoll `ragdollLogic.ts`;
animation `curveLanesLogic.ts`, `recordLogic.ts`, `graphEditLogic.ts` (helpers), `parameterLogic.ts`, `machineLogic.ts`
(2); studio `mixer/voicesAndBeds.ts`, `mixer/automationCurves.ts` (3), `mixer/mixEdits.ts`, `packages/packagesModel.ts`,
`spatial/audition.ts` (helper), `playlists/BlendView.tsx`, `playlists/weightCurves.ts`,
`playlists/sequence/sequenceSelection.ts`, `playlists/effectAutomation.ts` (2), `playlists/hoistModel.ts`,
`playlists/voiceCurves.ts` (3), `samples/sampleAutomation.ts`.

Kept, with the reason:

- `editor/document/format.ts` `unchanged()`: it reuses a node's original file text when the node's data serialises the
  same. The reused text stands in for the node's serialisation, so its key order has to match what would be written.
- `animation/editor/skeleton/chainLogic.ts`, `clipImport/clipImportLogic.ts`, `poseDatabase/poseDbLogic.ts`
  (`validated`): each compares the writer's output (`skeletonProfileToJson`, `modelAnimationToJson`,
  `poseDatabaseToJson`) of the parsed and the current value. They ask "would the saved file be the same?", like
  `audio/projectOps.ts` `sameProject` (0483).

Not compares, left alone: cache and request keys built from `JSON.stringify` (`liveMappingValue.ts`,
`RetargetPreview.tsx`, network `server.ts`/`client.ts`, `PhysicsCore.ts`, `particlesFeature.ts`, …), the history
checksum in `historyStore.ts`, and save formatting (0498).

## Alternatives considered

- **Leave the text compares.** Rejected: they keep the spurious-change bug and two equalities.
- **Keep each local helper, re-implemented on `deepEqual`.** Rejected: a one-line alias per file says nothing the
  shared name doesn't.

## Consequences

**Positive**
- Fixed: writing a component field a value equal to the stored one with its keys in another order (an Inspector section
  or plugin building the object in its own order) no longer records an undo step or dirties the scene
  (`componentField.test.ts`, "skips a value equal to the stored one with its keys in another order").
- Fixed: saving project settings no longer rewrites a section of `project.json` whose draft differs from the file only in
  key order (`projectSettingsModel.test.ts`, "leaves a section's text alone when only its key order differs"). Both tests
  fail on the JSON compare.
- The same holds at every routed site: no spurious override writes, graph edits, playlist reloads, bus-effect re-sends
  or studio edits from key order alone.

**Negative / costs**
- Behaviour change, as in 0483: at each routed site NaN no longer equals `null`, and `[undefined]` no longer equals
  `[null]`.

## Deprecates

The local helpers `same` (`overrideWriter.ts`, `sdk/parameterList.ts`, `recordLogic.ts`, `spatial/audition.ts`),
`sameJson` (`WorldsPanel.tsx`), `sameValue` (`graphEditLogic.ts`) and `sameCurve` (`curveLanesLogic.ts`): removed.
Resolves 0483's open question.

## Open questions

None.

## As built

- `CurveField.tsx` kept the opened curve as a value instead of its JSON text and compares it with `deepEqual`.
- Navigation (`src/plugins/navigation/`) was not searched or changed (frozen).
