# 0532. The replication server and the graph compiler are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0033 (netcode), 0100, 0121, 0334, 0402, 0405 (replication), 0518 (net session split), 0372 (animation graphs), 0371

## Context

Two files ran past 1000 lines doing several jobs each.

`src/engine/net/replication/server.ts` (1028 lines) held the ghost registry (which nodes are ghosts, their spawns, layouts, sibling order and structures), relevancy, per-connection bookkeeping and ack handling, the lifecycle message writer and the snapshot writer with its part planning. Every part read the class's maps. The ack's wire format was written inline in `client.ts` and parsed inline in `server.ts`; the "which loaded copy of a scene" rule was spelled four times (twice per side).

`src/engine/animation/graphCompile.ts` (1031 lines) held one `Compiler` class: parameters, node ordering and checks, node parameter packing (the catalogue's `NodePacker`), state machines, condition programs, layers and the file's section layout. The Humanoid role list was a copy of the plugin's `boneMap.ts` list, and the graph's edge rule (which nodes a node evaluates: inputs, state roots, bridges, chooser results) was written once in the compiler and again in the editor's `graphEditLogic.ts`.

Three bugs:
- **A ghost made under an unspawnable Replicated node never appeared.** Ids were handed to every Replicated component found in a tick before checking whether clients could find it, so a prefab instantiated under a `GameObject.create` node with `Replicated` (both new in one tick) spawned with a parent naming a ghost id that never came; clients waited for it forever. Sibling orders and nested spawns could name such ids too.
- **Split snapshots planned from dead ghosts' sizes.** The per-connection size table (`lastCosts`) kept entries for ghosts that despawned or left while snapshots stayed split, growing without bound (and fed to `Math.max(...)`, which throws past ~100k entries), and an unmeasured ghost was costed as the largest size ever measured, gone or not.
- **A layer node named the wrong layer after a dropped layer.** `mixing/layer`'s `layer` parameter resolved to the source index, but a layer with an unknown root or a repeated name doesn't compile, so later layers' compiled indices are lower: the node read another layer's weight, or one past the end.

## Decision

We will keep both entry files and their exported names, and compose them from parts, each passed what it needs.

Replication server (`net/replication/`):
- **`ghosts.ts`**: `GhostRegistry(world)` with `update(tick)` (despawned ids), `readStates()`, `values()`, `get(id)`, `ofNode(node)`; `ServerGhost`. Spawns are worked out before anything names an id: unspawnable components (and nested ones under them) are dropped until none drops.
- **`relevancy.ts`**: `interestFrame(world, ghosts, ghostOf)` and `relevantTo(world, frame, viewer)`, where the viewer is `{ interest, owns(ownerId), isKnown(id) }`; `LEAVE_HYSTERESIS` (re-exported by `server.ts`).
- **`peerRecords.ts`**: `PeerState` and its records, `newPeerState()`, `updateKnown(ps, tick, ids, despawned, relevant)` (despawns and leaves; prunes sizes of ghosts no longer known), `lifecycleAcked(ps, tick)`, `partsAcked(ps, tick, parts)`.
- **`lifecycleWriter.ts`**: `writeLifecycle(ps, ghostOf, tick, despawns, leaves, budgetBits)` → bytes or null.
- **`snapshotWriter.ts`**: `writeSnapshot({ records, lastAckedTick, datagramBodyBytes }, ghostOf, tick, budgetBytes)` → parts; `PART_HEADER_BITS`.
- **`wire.ts`** gains `writeAck`/`readAck` (`SnapshotAck`) and `writeIdGaps`/`readIdGaps`, used by both halves; **`scenes.ts`** owns `sceneSourceOf`, `sceneOccurrence`, `sceneByOccurrence`, used by both halves.
- `server.ts` keeps the protocol documentation, `ServerReplication` (acks, the send loop, `peerState`, settings) and `serverReplication`.

Graph compiler (`animation/graphCompiler/`):
- **`context.ts`**: `CompileContext` (problems, string table, asset bindings), `ParameterTable`, `CompileProblem`, `GraphBinding` (re-exported by `graphCompile.ts`).
- **`parameters.ts`** `compileParameters(ctx, parameters)`; **`conditions.ts`** `ConditionPrograms(ctx, params)`; **`machines.ts`** `MachineTables(ctx, conditions).add(node, at, nodeIndex, empty)`; **`packer.ts`** `packNode(ctx, env, node, schema, at, inputCount)` with `env = { params, layers, rig, bones, poseDatabaseTags }`; **`topoOrder.ts`** `stableTopoOrder(children)`; **`container.ts`** `writeGraphFile(tables)` (the only place that knows record layouts and section kinds).
- `graphCompile.ts` keeps `compileAnimGraph`, `compileAnimGraphSource`, `AUDIO_FADE_SHAPE` and the result types, and does the node pass: references, input counts, cycles, reachability, lowering in order, slots, linked graphs, choosers and layers.
- **`animGraph.ts`** gains `sideReferences(node)` and `nodeDependencies(node)`, the one edge rule; the compiler and the editor's `reaches`/`subGraph` use it. A transition's `bridge` counts only on a bridge transition, a machine or chooser only on its own kind (the compiler's rule, now the editor's too).
- **`animation/humanoidRoles.ts`** holds `HUMANOID_ROLES`; the compiler and the animation and ragdoll plugins import it (the plugin's copy in `boneMap.ts` is gone).

Cohesive parts stay whole: the lifecycle writer and the snapshot writer (each one format and its bookkeeping), the packer (one implementation of the catalogue's `NodePacker`), the machine pass (one table group with its reachability check).

## Alternatives considered

- **Leave the files whole** — neither is one algorithm: the registry, relevancy and writers change for different reasons, and each compiler pass needed only a slice of the `Compiler`'s state.
- **Put the edge rule and Humanoid roles in the editor or plugin** — the engine can't import plugins; the engine's graph model and animation folder are the stable side both already depend on.

## Consequences

**Positive**
- `server.ts` 1028 → 254 lines, imports 12 → 9, none from `core/` but `World` (core and scene now only in `ghosts.ts`, `relevancy.ts`, `scenes.ts`). `graphCompile.ts` 1031 → 369 lines; its parts import 3–5 modules each.
- One copy each of the ack format, the id-gap list, the scene-occurrence rule, the graph's edge rule and the Humanoid roles.

**Negative / costs**
- Fourteen files instead of two.

**Behaviour changed on purpose (bug fixes)**
- A Replicated node clients can't find is never named as a ghost: a ghost under it spawns under their active scene (as when it moves under one later), and siblings' orders skip it.
- A connection's snapshot size plan keeps only ghosts it still has; an unmeasured ghost is costed as the largest of those.
- A `mixing/layer` node's `layer` resolves to the compiled layer index; naming a dropped layer is "isn't a layer of this graph" (none).
- The editor's cycle check ignores a stale `bridge` on a non-bridge transition (never produced by parse or edits).

## Deprecates

`ServerReplication`'s public `ghosts` map and private helpers, the `Compiler` and `Packer` classes inside `graphCompile.ts`, `graphEditLogic.ts`'s `dependencies` export, and `HUMANOID_ROLES` exported from `plugins/animation/runtime/core/boneMap.ts`: removed or moved as above.

## Open questions

None.

## As built (2026-11-29)

- Tests: `engine/tests/replicationStructure.test.ts` "spawns a ghost made under a Replicated node clients can't find, in the same tick, under their active scene" (failed before: the ghost never spawned); `engine/tests/replicationParts.test.ts` "plans split snapshots only from the sizes of ghosts the connection still has" (failed before: sizes of despawned ghosts stayed); `animation/graphCompile.test.ts` "gives a layer node the compiled index of the layer it names, after a dropped layer" (failed before: index 1, no problem for the dropped layer's name). Everything else runs unchanged through `compileAnimGraph`, `serverReplication` and the replication suites.
- Moved: `HUMANOID_ROLES` from `plugins/animation/runtime/core/boneMap.ts` to `engine/animation/humanoidRoles.ts`.
