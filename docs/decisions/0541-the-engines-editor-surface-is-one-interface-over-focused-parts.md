# 0541. The engine's editor surface is one interface over focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0030, 0032, 0033, 0061, 0062, 0125, 0128, 0510, 0511

## Context

`src/engine/editor/index.ts` (ADR 0026) is the engine's editor-facing surface, imported by about 125 editor, plugin
and test files. At 896 lines with a fan-out of 29 (the folder's own `inputDebug.ts` aside) it did eight unrelated
jobs in one file: listing nodes and components and writing fields; the add-component catalog; the viewport handle
and editor overlays; node geometry (poses, bounds, mesh triangles); play mode's hold on an Engine's Worlds; loading
and hot-swapping project scripts; the Network and Worlds panels' net views; asset thumbnails. Every job saw every
collaborator (core registry internals, scene loader, render, seven net modules).

Copied knowledge: "the live Worlds of an Engine" (`engine.worlds().flatMap((h) => engine._world(h.name) ?? [])`)
was written out twice in the file and again in `editor/sdk/scene.ts` and `editor/playGizmos.ts` (and twice in the
Animation plugin's runtime). The bounding-box loop was written twice.

Bug: `writeField(node, type, index, …)` picked the component with `node.getBehaviors(cls)[index]`, which matches
subclasses too (`instanceof`), while `listComponents` numbers components by their exact registered type. On a node
with a `Boss extends Enemy` before an `Enemy`, a write to `Enemy` #0 (as the live Inspector lists it) went to the
Boss.

`src/editor/contributions.ts` (900 lines, ADR 0510) was examined too; see Alternatives.

## Decision

We will keep `engine/editor/index.ts` as the folder's one interface, with the same exported names, and put each job
in its own module behind it:

| Module | Job | Imports |
| --- | --- | --- |
| `sceneNodes.ts` | `listNodes`, `nodeCount`, `listComponents`, `writeField`, `instantiateDocument`/`Nodes`, `destroyNow`, `applyDestroys`, `moveNode`, `setSiblingIndex`, `setEditMode`, `instantiatedPrefabOf`, `sceneSourceOf` | core, scene loader |
| `componentCatalog.ts` | `componentCatalog`, `isEditableComponent`, `isDataComponent` | core registries |
| `viewport.ts` | `viewport`, `viewportCanvas`, `renderDiagnostics`, `resumeEditorWorld`, editor overlays and their filter | render viewport, input |
| `spatial.ts` | `localPoseUnder`, `localPositionFor`, `meshLocalBounds`, `meshTriangleData`, `worldBounds` | math, gizmo math, models, `viewport` |
| `engineWorlds.ts` | `liveWorlds`, `engineWorld`, views, input focus, stepping, redraw, timing, variant report | boot Engine types |
| `scripts.ts` | `withScriptRegistrations`, `unregisterScripts`, `captureScriptTypes`, `swapScriptTypes`, `setScriptAssetRefs` | core registries, net input/rpc undefine, warm-up |
| `netTools.ts` | `netWorldInfo`, `setNetConditions`, `netConditions`, `inputStreams`, `writeWorldInput`, `liveLinks` | net |
| `thumbnails.ts` | `createThumbnailRenderer`, preview renderers | render previews, `sceneNodes` |

`index.ts` re-exports named lists (no `export *`), so the surface stays deliberate. One name is added:
`liveWorlds(engine)`, the one definition of "an Engine's live Worlds", used by `scripts`, `netTools`,
`editor/sdk/scene.ts` and `editor/playGizmos.ts`. `writeField` now picks among components of exactly `type`, as
`listComponents` numbers them.

The surface keeps reaching into domain files (net, render, scene) rather than through public modules: those domains
have none, and this folder is the privileged app over the engine (ADR 0026, 0511), using `_` internals by design.

## Alternatives considered

- **Split `editor/contributions.ts` by area** (assets, settings and names, viewport tools, inspector and hierarchy,
  panels and toolbars) — left as one module. It is a catalog: about 60 declarations of contribution-point types plus 25
  one-line registries made by the same `createRegistry`, and one lookup (`componentWireframe`). It holds no behaviour
  that changes for different reasons, the SDK re-exports it whole (`export * from "../contributions"`, ADR 0510) and
  its ~100 importers use it as one table. Splitting would shrink the file without giving any part fewer reasons to
  change.
- **Leave `engine/editor/index.ts` whole** — every job would keep seeing all 29 collaborators.

## Consequences

**Positive**
- `index.ts` 896 → 151 lines, fan-out 29 → 9 (all its own folder). Largest part 244 lines; parts import 2–10 modules.
- One definition of an Engine's live Worlds; one bounding-box helper.
- Behaviour change (bug fix): `writeField` no longer writes to a subclass instance listed under another type.
  Test: `src/engine/tests/editor.test.ts` "writes to the component listComponents numbered, not to a subclass…".

**Negative / costs**
- Nine files instead of two to read for the whole surface; the index's header names each part's job.

## Deprecates

Nothing. Importers are unchanged.

## Open questions

- `engine/net` has no diagnostics module: `netTools.ts` reads seven net files. A net-owned stats port would let it
  read one.
- The net replication code (`net/replication/{layout,ghosts,client,strings}.ts`) indexes components with
  `getBehaviors(type)[index]` too; whether its numbering matches the scene's for subclassed components is unchecked.
- The Animation plugin's runtime still spells out the live-Worlds expression twice (frozen for this round).

## References

- `npm run deps -- metrics`, before and after this change.
