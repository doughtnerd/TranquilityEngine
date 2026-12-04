# 0679. Systems are classes in update groups, with any number of queries; `defineSystem` stays as the shorthand

- **Status:** Accepted; partly superseded by [0682](0682-queries-type-their-rows-from-their-terms-and-systems-get-the-query.md) (`Query.rows()` and `onUpdate(rows)`: queries are typed and a `defineSystem` gets its query)
- **Date:** 2026-12-03
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0011, 0017, 0032 (amends), 0064, 0135, 0336, 0397 (amends), 0582, 0678 (amends)

## Context

A system today (0017, 0678) is an object passed to `defineSystem`: one `phase` of four (`input`, `fixedUpdate`,
`update`, `lateUpdate`), `after`/`before` lists of names, at most **one** `query`, and `onCreate`/`onUpdate`/`onDestroy`.
Two limits show up in real systems:

- **One query per system.** A system that needs two sets of entities (ships and wind zones, views and the ships they
  show) either splits into several systems that pass data through singletons, or walks the World by hand. More code
  than the problem needs.
- **Flat ordering.** Every system orders against a list of names, 45 of them engine built-ins (`engine.UpdateScripts`,
  `engine.UIHostFlush`…). There is no way to say "in the UI step" or "with physics", or to switch a set of systems
  off together. `predicted: true` is a flag that is really a place in the frame.

The owner's earlier ECS (another repo) wrote systems as classes, ordered into groups as Unity ECS does:

```ts
@updateInGroup(TransformSystemGroup)
export class TransformSystem implements ISystem {
  onCreate(state: SystemState): void {}
  onUpdate(state: SystemState): void { state.world.queryComponents(Transform).forEach(this.propagate); }
  onDestroy(): void {}
}
```

and a definition that caches anything per World (its queries, a scratch buffer) today needs a `WeakMap` keyed by
World. The repo already compiles standard
decorators (`typescriptTranspile()`, `oxc: false`) and uses them for components (`@behavior("game.Id")`).

## Decision

**1. A system is a class, one instance per World.**

```ts
@system("game.Steering", { worlds: ["default", "local"] })
@updateInGroup(SimulationSystemGroup)
@updateAfter(InputSystemGroup)
export class SteeringSystem implements ISystem {
  private ships!: Query;
  private zones!: Query;

  onCreate(state: SystemState): void {
    this.ships = state.query(Transform, Velocity, Ship);
    this.zones = state.query(WindZone, Transform);
  }

  onUpdate(state: SystemState): void {
    for (const ship of this.ships) for (const zone of this.zones) { /* … */ }
  }

  onDestroy(state: SystemState): void {}
}
```

- `@system(id, options?)` registers the class under a stable id, as `@behavior` does for components (class names don't
  survive minified script builds, and World configs and the editor name systems in data). Options: `worlds` (0032's
  filter, same default).
- **Decorator order doesn't matter.** Standard decorators apply bottom-up, so `@updateInGroup` and friends only record
  metadata (in a module-private `WeakMap` keyed by the class); `@system` registers the class with whatever was
  recorded, using `context.addInitializer` so it runs after every decorator on the class. No `Symbol.metadata`
  polyfill.
- The engine makes **one instance per World** the system runs in, before its `onCreate` there, and drops it after
  `onDestroy` (0678's timing is unchanged). Instance fields hold what the system itself needs to run: cached queries,
  scratch buffers, subscriptions and handles it releases in `onDestroy`. No `WeakMap`s.
- **Game state doesn't live in systems.** Per-World state (a spawn timer, a score, a match phase) belongs in a
  component in the World, usually on a singleton entity (`state.single(def)`), so queries, replication, saves, the
  editor and other systems can see it. A system may keep state on its instance, but that is the exception for data no
  one else needs, not the pattern.
- `onUpdate` is required; `onCreate` and `onDestroy` are optional. No `onStartRunning`/`onStopRunning` for now.

**2. `SystemState`: what a system gets.** One object per system per World, passed to every hook:

| Member | |
|---|---|
| `world` | the World |
| `time`, `dt` | the World's clock; `dt` is the group's step (`fixedDeltaTime` in fixed-step groups) |
| `query(...terms): Query` | a query over `Transform` and data components, cached by its terms: calling it again with the same terms returns the same `Query`, so inline use in `onUpdate` is fine |
| `single(def)` | the first node's view of `def`, or null (as today) |
| `enabled` | read/write: a disabled system skips `onUpdate` (it stays created) |

A `Query` is reusable across frames. Iterating it (or calling `rows()`) matches the nodes **now** and yields `Row`s as
today; `rows()` also gives typed-array columns (`column(def)`, ADR 0064). Several queries in one system are just
several `Query` fields.

**The run context, not the query, carries filters.** A `Query` is cached and reused, inside and outside prediction's
re-simulation, so it holds no per-run filter. A group's run context gives its systems' queries any row filter it needs
(the predicted group's "only locally predicted ghosts", 0033); the query applies it when iterated in that run.

**Zero allocation.** Core engine systems aim to allocate nothing per frame, and the system machinery must not get in
the way: `SystemState` is made once per system per World; iterating a `Query` reuses its row buffer, its `Row` object
and its iterator (no generator, no per-loop object); `rows()` returns a reused view. A frame of systems that only read
and write numeric fields allocates nothing.

**3. Update groups.** A group is a class that holds systems and other groups:

```ts
@systemGroup("game.Combat")
@updateInGroup(SimulationSystemGroup)
export class CombatSystemGroup extends SystemGroup {}
```

- `@updateInGroup(G)`, `@updateBefore(X)`, `@updateAfter(X)` take classes (or ids, for systems defined in data or
  another plugin). Before/after order **siblings** in one group; naming a system in another group is a warning and is
  ignored (Unity's rule): order the groups instead. Loops are handled as 0397 says, per group.
- **Root groups replace phases**, at the same places in the frame (0011, 0335):

| Was phase | Root group | Notes |
|---|---|---|
| `input` | `InitializationSystemGroup` | input snapshot, before behaviours' `start()` |
| `fixedUpdate` | `FixedStepSimulationSystemGroup` | runs once per fixed step |
| `update` | `SimulationSystemGroup` | default for systems that name no group |
| `lateUpdate` | `PresentationSystemGroup` | before transform propagation and rendering |

  The steps between them (behaviours' `start()`, fixed-step accumulation, transform propagation) stay the World loop's.
- **Groups own their update loop.** `SystemGroup.onUpdate(state, runChildren)` defaults to running its children once;
  a group may override it to run them conditionally, several times, or with a row filter (Unity's
  `ComponentSystemGroup.OnUpdate`). The scheduler is a generic tree walk that knows no special groups:
  - `FixedStepSimulationSystemGroup` runs its children once per accumulated fixed step (the accumulation moves from
    `World.step` into the group; `start()` and transform propagation stay the World loop's).
  - `PredictedSimulationSystemGroup` lives in `engine/net/` (`predicted: true` becomes membership of it), nested in the
    fixed-step group after `engine.PredictionTick`. It runs its children once per predicted tick, again for each
    re-simulated tick (0033 §6), with the "locally predicted" row filter. The scheduler's `WorldNet.predictedRun`
    special case goes away; a guard test keeps `core/systems*` from importing `engine/net/`.
- **Engine groups are a core contract.** Core declares every engine group (ids and classes) in one module,
  `core/systemGroups.ts`: the roots plus `InputSystemGroup`, `ScriptSystemGroup` per root (the behaviour hooks),
  `PhysicsSystemGroup`, `NetworkReceiveSystemGroup`/`NetworkSendSystemGroup`, `UISystemGroup`, `AudioSystemGroup`…
  (the exact list comes from the 45 built-ins during the build). Plugins place their built-ins in them through 0135's
  contribution point (`registerEngineSystems`); a group's update override that needs a domain (the predicted group)
  is supplied by that domain through the same point. Games and plugins order against these core classes or by id,
  never by importing another plugin's group. The module is added to `CONTRACTS` in `tools/depmap/graph.mjs`.
- A group's `enabled` switches off everything inside it. World configs' `systems.include`/`exclude` (0032) take
  system and group ids.

**4. The shorthand stays.** `defineSystem` is sugar for a one-class system, for the common simple case:

```ts
defineSystem({
  name: "game.Scroll",
  group: FixedStepSimulationSystemGroup,   // default SimulationSystemGroup; replaces `phase`
  after: [InputSystemGroup],               // classes or ids
  query: [Transform, Scroll],              // optional: the rows `onUpdate` gets
  onUpdate(rows, state) { for (const r of rows) r.transform.position.x -= r.scroll.speed * state.dt; },
});
```

- Signature: `onCreate?(state)`, `onUpdate(rows, state)`, `onDestroy?(state)`; `state` is the `SystemState` above, so
  a shorthand system can still make more queries with `state.query(...)`. `ctx: SystemContext` becomes `state`.
- `phase` and `predicted` are removed in favour of `group` (replaced, not deprecated; every sample, test, template and
  guide migrates, as 0678 did with `run`).
- The shorthand keeps no instance fields; a system that caches queries or buffers is a class. Game state goes in
  components either way.

**5. One internal shape.** The scheduler handles exactly one kind of system: an `ISystem` instance with
`SystemState`. The shorthand compiles to a class through a small adapter (`onUpdate(state)` runs the shorthand's query
and calls its `onUpdate(rows, state)`), and engine built-ins are `ISystem`s too; `BuiltinSystem` and its
`(world, dt)` signature are removed.

**6. Modules.** `core/systems.ts` (567 lines today) splits by job as the build adds groups:
- `systemCatalog.ts`: registration, ids, hot reload (`_isReplacingRegistrations`), `listSystemCatalog`;
- `systemOrder.ts`: per-group topological order and 0397's loop handling;
- `scheduler.ts`: the per-World runtime (instances, `SystemState`, lifecycle, the tree walk, error containment);
- `systemDecorators.ts`: `@system`, `@systemGroup`, `@updateInGroup`/`Before`/`After`, `defineSystem`'s adapter;
- `systemGroups.ts`: the engine group contract (above).

## Alternatives considered

- **Keep one query per system.** Encourages small systems, but forces singleton plumbing between systems that are one
  piece of logic. The shorthand keeps the one-query case short; classes cover the rest.
- **Keep phases, add tags for grouping.** Smaller change, but no nesting, no group-level enable, and `predicted` stays a
  flag. Groups are what Unity users know.
- **Systems named by class name.** No extra decorator argument, but minified script builds rename classes and World
  configs name systems in JSON. An explicit id matches `@behavior`.
- **Cross-group before/after.** Convenient, but makes group order depend on its members' constraints and hides cycles;
  Unity forbids it for the same reason.
- **Replace `defineSystem` with classes only.** One way to write a system, but simple systems get longer. The owner
  prefers keeping the shorthand.

## Consequences

**Positive**
- Systems that need several entity sets are one system. What a system caches lives on its instance; game state stays in
  components.
- Ordering reads as structure ("in Physics, after Input") instead of lists of engine names; sets of systems switch off
  together.
- The predicted timeline and the fixed step are groups with their own loops; the scheduler knows nothing of networking.
- One system shape internally; the catalog, ordering and runtime are separate modules.

**Negative / costs**
- Breaking: `phase`, `predicted` and `ctx` are replaced across every system (about 60 files, plus guides and the
  script template).
- The scheduler becomes a tree of groups; the editor's Worlds panel (`WorldsPanel.tsx`, `WorldsDetails.tsx`) shows
  groups instead of phases.
- Engine built-ins need grouping and their `after`/`before` lists rewritten against groups.

## Deprecates

`SystemDef.phase`, `SystemDef.predicted`, `SystemContext` (becomes `SystemState`) and the `Phase` type in the public
API: removed, migrated. Internally, `BuiltinSystem`, `WorldNet.predictedRun` and the scheduler's predicted special
case are removed. `PHASES` stays internal as the four root groups' slots.

## Open questions

- The final list of engine groups and which built-ins go in each (decided while building).
- Rate managers on groups other than the fixed step (Unity's `RateManager`): not now.
- `RequireForUpdate` (skip a system until a query matches): not now; `enabled` covers manual cases.

## As built (2026-12-03)

- **Engine groups.** Core declares the four roots, `InputSystemGroup` (every built-in of the old `input` phase but
  `water.DepthMaps`) and `UISystemGroup` (UI host flush and sync, media, UI animation, after `engine.LateUpdateScripts`),
  plus the id of `PredictedSimulationSystemGroup`, whose class `engine/net/predictedGroup.ts` supplies. Other built-ins
  (physics, network, audio, scripts) sit directly in their root group, ordered by id as before: their name constraints
  are already between siblings. More groups (physics, network, audio) can be carved out when something needs to order
  against them as a whole.
- **Predicted group placement.** After `engine.FixedUpdateScripts`, `engine.NavWriteBack` and `engine.PredictionTick`;
  before `animation.FixedEvaluate` and the physics pushes. Defined predicted systems used to run last in the fixed step
  (after physics) by default; now they run before physics, as in Unity. `engine.InputNetReplay` (a no-op outside
  re-simulation) and `animation.PredictedRootMotion` are its built-in members. A fixed-step system that writes input
  the predicted systems read orders itself `before: [PredictedSimulationSystemGroup]`.
- **Fixed step.** `FixedStepSimulationSystemGroup.onUpdate` calls `World._runFixedSteps(runChildren)`, which keeps the
  accumulator, `maxSubSteps`, `fixedTime`, fixed waits and `fixedAlpha`; `RunChildren` takes `(filter?, dt?)`.
- **Engine built-ins** are `EngineSystem`s (an `ISystem` object with `name` and `group`; one shared object for every
  World). The pre-0679 `(world, dt)` shape stays only behind `registerEngineSystems` for the navigation plugin, which is
  frozen until its upstream merge; it is adapted to an `EngineSystem` on registration.
- `Scheduler.order(group)` still accepts the old phase names as the roots' slots (tests and tools); `Scheduler.tree()`
  gives the group tree. `listSystemCatalog()` entries carry `kind`, `group` and `root` instead of `phase`.
- `World._net` stays as the session's slot (typed `object`); `WorldNet`, `PredictedRun` in core and
  `Scheduler.runPredicted` are gone (`Scheduler.runChildrenOf(group, dt, filter)` re-simulates).

## References

- `src/engine/core/systems.ts` (`SystemDef`, `BuiltinSystem`, `Scheduler`), `src/engine/core/World.ts` (`step`),
  `src/engine/core/rows.ts` (`Rows`), `src/engine/core/registry.ts` (`@behavior`).
- Architecture review (2026-12-03): group update loops, core group contract, one internal shape, module split,
  decorator order, filters on the run context.
- Unity Entities: `ISystem`, `SystemState`, `ComponentSystemGroup`, `UpdateInGroup`/`UpdateBefore`/`UpdateAfter`.
