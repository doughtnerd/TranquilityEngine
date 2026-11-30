# 0551. Components are numbered by exact type in one place

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0033, 0047, 0048, 0121, 0548

## Context

A node can hold several components of one type, and two subsystems name them as "component #n of type T": the editor (`listComponents`, `writeField`, the component gizmos' edit modes) and replication (a layout's behaviors, replicated strings, ADR 0121's disabled list, a ghost's component reconciliation). ADR 0548 found `writeField` resolved #n with `getBehaviors(T)[n]`, which also matches subclasses, while `listComponents` numbers by exact type; it fixed that one place.

Replication had the same split. The server numbers a layout's behaviors by exact class (`specOf`, `readStrings`), but `readState`, `bind`, `disabledOf`, `applyOrderAndEnabled` and the string writer looked #n up with `getBehaviors`. On a node with a `Boss extends Enemy` before an `Enemy`, Enemy #0 resolved to the Boss: the server sent the Boss's values in the Enemy's slot, and a ghost's reconciliation counted the Boss as an Enemy, saw one too many and removed the real Enemy. The audio reverb zone and collider gizmos also used `getBehaviors(T)[index]` with the Inspector's exact-type index.

## Decision

We will number components in one place, `engine/core/componentNumbering.ts`:

```ts
componentsOfExactly(node, type): T[]          // entry n is component #n of `type`
componentAt(node, type, index): T | undefined  // component #index of exactly `type`
numberComponents(components): { component, index }[]  // each with its number among its exact class
```

Replication (`layout.ts`, `ghosts.ts`, `client.ts`, `strings.ts`) and the editor (`sceneNodes.ts`) use only these. `engine/editor` re-exports `componentAt` for editor plugins; the reverb zone and collider gizmos use it.

`listComponents` now groups by class rather than by the registered id string; the two differ only for two unregistered classes sharing a name, where the old numbering could not be resolved by `writeField` anyway.

## Consequences

**Positive**
- Server, client and editor agree on which component #n is; a subclass beside its base class replicates correctly (`engine/tests/replicationSubclass.test.ts`, which failed before: the ghost lost its Enemy).

**Negative / costs**
- None known; `getBehaviors` keeps its documented subclass-matching meaning for game code.

## Deprecates

The `getBehaviors(T)[n]` idiom for naming a component by index (removed from engine and plugins).

## As built (wave 14)

Survey of three large files in the same wave:
- `render/shaderGraph/nodes.ts` (925 lines): the node table is cohesive and the editor's node search, layout and find read it directly (no copies). Two different jobs moved out behind their existing names: the WGSL helper library (`HelperName`, `HELPERS_WGSL`, `HELPER_DEPS`) to `wgslHelpers.ts`, which the compiler emits, and sub-graph file reading (`resolveSubGraph`, `ResolvedSubGraph`, the `Assets` access and parse cache) to `subGraphs.ts`.
- `render/particles/gpu/kernelSteps.ts` (906): cohesive on purpose (ADR 0251: each step's KSL beside its JavaScript, kept equal by `kernelSteps.test.ts`); unchanged but a stale comment.
- `plugins/audio/runtime/core/musicOps.ts` (915): one state machine over a `MusicBackend`'s groups; not split. Its two copies of "the level of a stamped ramp at a frame from the voice table's log" (`fadeLevelAt`, `gainLevelAt`) are one `rampLevelAt` (gain ramps have start phase 0, so the results are unchanged).
