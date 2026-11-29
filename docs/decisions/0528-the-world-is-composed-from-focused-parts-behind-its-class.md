# 0528. The World is composed from focused parts behind its class

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0007, 0011, 0012, 0016, 0017, 0018, 0026, 0064, 0125, 0303, 0503, 0509

## Context

`engine/core/World.ts` (1302 lines) is imported almost everywhere. It did these jobs in one class:

1. entity storage, the hierarchy and transforms (ADR 0012): generational indices, typed arrays per node, linking, activation, world matrices, propagation;
2. the frame (ADR 0011, 0239): clock, fixed steps, phases, render sync, end-of-frame work;
3. component storage: each node's list, the by-type index and the creation sequence;
4. the behaviour lifecycle (ADR 0007, 0018, 0026, 0303): awake/onEnable/onDisable/onDestroy transitions, the start queue, the hook lists in execution order, batches, waits, messages, and the rules every hook call shares;
5. script reload (ADR 0125): replacing component instances and carrying their state over;
6. data components, buffers and query row buffers (ADR 0017, 0064);
7. isolation checks and the prefab-loader and surface ports (0032, 0503, 0509).

Jobs 3 to 6 share no typed array with job 1; they only ask it whether a node is live, in edit mode, and where it sits in the tree. Copied knowledge: the active-to-inactive sequence (built-in deactivation unless in edit mode, then onDisable) was written out three times (refresh, removal, reload); walking a component's classes to index it, four times; registering and unregistering frame hooks, twice each; the "scene node not being destroyed" test, twice.

A bug: a component's state change inside `_batch` (the scene loader's) was dropped unless the component was created in that batch. `_refreshComponent` returned early while suspended, and only components added during the batch were brought up to date when it ended, so an existing behaviour whose node was deactivated (or which was disabled) inside a batch stayed active: no onDisable, and its `update` kept running on an inactive node.

## Decision

We will keep `World` as the class callers use, with every member name unchanged, and compose it from focused core modules (all `@internal`, none exported from `myco`):

- `core/componentIndex.ts` — `ComponentIndex`: `of(e)`, `ofType(type)`, `all()`, `reset(e)`, `add(e, c)` (assigns the sequence number), `remove(c)`, `replace(old, next)`, `reorder(e, ordered)`.
- `core/behaviourLifecycle.ts` — `BehaviourLifecycle` over a port the World implements:
  ```ts
  interface LifecycleHost { isNodeLive(e): boolean; inEditMode(e): boolean; treeOrder(): Int32Array }
  ```
  with `waits`, `track(c)`, `refresh(c)`, `batch(fn)`, `removing(c)`, `retiring(old)`, `replaced(old, next)`, `orderChanged()`, `runPendingStarts()`, `runHook(hook)`, `resolveWaits(phase, time)`, `sendMessage(nodes, componentsOf, name, args)`. The deactivation sequence, hook invocation and async cancellation live here once.
- `core/scriptSwap.ts` — `ScriptSwap`: plans the replacements (`replaced`), `carryStatics()`, `carryState(old, next)` with references re-pointed.
- `core/worldData.ts` — `WorldData`: `store`, `single`, `definitionsOn`, `buffer`, `clearBuffers`, `rowBuffer`, `remove`, `grow`, `swapDefinitions`. Which nodes a query accepts stays the World's (`_query`).
- `core/removeItem.ts` — the list helper the index and the lifecycle share.

The World keeps entity storage, the hierarchy, transforms, the frame, isolation and the ports, and orchestrates the parts (`_addComponent`, `_swapScriptTypes`, removal, destruction). It tracks tree-order dirtiness itself (`treeChanged`, `treeOrder`) and tells the lifecycle, which keeps its own "needs sorting" flag.

The lifecycle's `refresh` inside a batch now defers the component (a set, so each is brought up to date once, in tree order, when the batch ends) instead of dropping the change.

## Alternatives considered

- **Move entity storage and the hierarchy out too.** Transforms, GameObject, rows and many systems read `world.parentOf`, `world.tPos`, `world.alive`… directly on hot paths; moving them means forwarding getters on every read and changing a heavily used interface. They share one capacity and `grow`, and are the World's own data (ADR 0012).
- **Pass the World to each part.** The parts would reach into a big object again; the three-method port is what the lifecycle actually needs.
- **Leave the file whole.** It held four separable jobs and the copies above.

## Consequences

**Positive**
- `World.ts` 1302 → 1037 lines (core files imported 13 → 16); the lifecycle (246), component index (87), data (87) and reload (70) are each one job behind a small interface, and none imports anything but core.
- One copy of the deactivation sequence, the class walk, hook registration and the live-scene test.
- **Behaviour change (bug fix):** a component whose node is deactivated, reparented or disabled inside `World._batch` gets its transition when the batch ends, in tree order, like the components the batch created. Test: `engine/tests/lifecycle.test.ts` "lifecycle changes inside a batch".
- The hook lists are re-sorted after a batch that adds behaviours; before, the batch's tree-order recompute cleared the shared dirty flag, so a batch that only added behaviours left them unsorted until something else dirtied it.

**Negative / costs**
- `World._waits` is now a getter over the lifecycle's list (the only writer, `Waits`, pushes to it).

## Deprecates

Nothing. No public or importer-facing name changed; no file moved.

## Open questions

- The clock and fixed-step loop (`advanceClock`, step 4) could become their own module if the frame grows.

## References

- `src/engine/core/World.ts`, `componentIndex.ts`, `behaviourLifecycle.ts`, `scriptSwap.ts`, `worldData.ts`, `removeItem.ts`
- Tests: `src/engine/tests/lifecycle.test.ts`, `coreImports.test.ts`

## As built

Measured with `npm run deps -- metrics`: core's outward edges stay 0; World.ts 1302 → 1037 lines (still the biggest core file); no file moved.
