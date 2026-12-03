# 0678. Systems have onCreate, onUpdate and onDestroy, run once per World

- **Status:** Accepted, amended by [0679](0679-systems-are-classes-in-update-groups-with-any-number-of-queries.md) (systems are classes with `SystemState`; per-World state lives in components, so `onCreate` returning state is dropped)
- **Date:** 2026-12-03
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0011, 0017, 0032, 0135, 0397, 0582, 0668

## Context

A defined system (0017) had one method, `run(rows, ctx)`, and engine systems (`BuiltinSystem`, 0135) had
`run(world, dt)`. A system that needs per-World setup or cleanup (allocate a buffer, subscribe to a service, release
it when the World goes) had nowhere to put it: it lazily initialised inside `run` and kept a `WeakMap<World, …>`, and
nothing told it when a World was torn down, a system was removed from a World, or a script reload replaced it.
UI services (0668) grew their own `create`/`update`/`dispose` lifecycle for exactly this reason. Unity's `ISystem`
has `OnCreate`/`OnUpdate`/`OnDestroy`; this engine's scripting follows Unity's naming (`GameBehavior.onDestroy`).

## Decision

We will give every system, defined and built-in, three lifecycle methods:

- **`onUpdate`** (required) replaces `run`, with the same arguments: `(rows, ctx)` for a defined system,
  `(world, dt)` for an engine system. `defineSystem` throws for a system without one. `run` is removed, not
  deprecated: every sample, test, template and guide is migrated.
- **`onCreate`** (optional) runs once per World the system runs in, before its first `onUpdate` there. A defined
  system gets `SystemLifecycleContext` (`world`, `time`, `single`; `SystemContext` extends it with `dt`); an engine
  system gets the World.
- **`onDestroy`** (optional) runs once per World `onCreate` ran in, when the system stops running there.

**When.** The scheduler (`Scheduler`, `core/systems.ts`) syncs a World's created systems with its membership just
before it runs a phase (`prepare`), after any rebuild of its order:
- systems that left (removed by name, undefined, their `worlds` filter changed, replaced by a script reload) get
  `onDestroy`, newest first;
- systems that joined (the World's first frame, defined later, added by name, the new definition after a reload) get
  `onCreate`, in execution order (phase by phase, ordered as they run);
- a reload therefore runs the old definition's `onDestroy`, then the new one's `onCreate`.
Asking a World for its systems (`systems()`, `order()`) creates nothing; a World that never runs creates nothing.

**Teardown.** `World._destroyAll` calls `Scheduler.dispose()` first, while the World's nodes still exist: every created
system's `onDestroy`, in reverse creation order. A disposed scheduler creates nothing more.

**Errors** are contained like `onUpdate` (0582): a defined system's are logged as `System "x" threw in onCreate:`;
an engine system's go through the once-per-message warner. A throwing `onCreate` doesn't stop the system updating.
A defined system's hooks run with `_running.system` set (0435), like `onUpdate`.

**State.** One definition serves every World, so per-World state still lives outside the definition object (a
`WeakMap` keyed by `ctx.world`, or a singleton data component). The lifecycle says when to make and free it.

## Alternatives considered

- **Keep `run` as a deprecated alias.** Saved projects keep running, but two names for one method linger and every
  example must say which one. Rejected by the owner: replace it everywhere.
- **Make `onCreate`/`onDestroy` required.** Most systems need neither; empty methods are noise. Optional, as
  `GameBehavior` hooks are.
- **`onCreate` returns per-World state passed to `onUpdate`.** Typed and tidy, but changes `onUpdate`'s signature
  for every system to serve the few that keep state. Left open.
- **Create at `defineSystem` time.** No World exists yet, and one definition runs in several Worlds. Per World it is.

## Consequences

**Positive**
- Systems set up and clean up per World without lazy checks, and hot reload cleans up after the old definition.
- One lifecycle vocabulary across systems and behaviors (`onCreate`/`onUpdate`/`onDestroy`, `onDestroy` on both).

**Negative / costs**
- Breaking: a project's `run` systems fail at `defineSystem` until renamed to `onUpdate`.
- The scheduler keeps a list of created systems per World and walks it after each rebuild (rare: catalog or
  membership changes).

## Deprecates

`SystemDef.run` and `BuiltinSystem.run`: removed, renamed to `onUpdate` across the engine, plugins, samples, tests,
the editor's script template and the wiki guides. Accepted records that show `run` stay as written.

## Open questions

- Should `defineUIService` (0668) become a system with `onCreate`/`onUpdate`/`onDestroy` plus a model registration
  for its component file? The lifecycle now overlaps; what remains different is lazy creation at the first mount,
  per-player instances and the `model` handed to views.
- Per-World state returned from `onCreate` (above).

## References

- `src/engine/core/systems.ts` (`SystemDef`, `BuiltinSystem`, `Scheduler.prepare`/`dispose`), `src/engine/core/World.ts`
  (`_destroyAll`).
- Tests: `src/engine/tests/systemLifecycle.test.ts`.
