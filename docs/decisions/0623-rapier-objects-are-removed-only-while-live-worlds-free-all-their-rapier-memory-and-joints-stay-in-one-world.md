# 0623. Rapier objects are removed only while live, worlds free all their Rapier memory, and joints stay in one World

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0005, 0032, 0045, 0092, 0137

## Context

The Rapier backends (`plugins/physics-rapier/runtime/rapier2d.ts`, `rapier3d.ts`, ADR 0137) guarded each removal with a lookup: `if (world.getCollider(handle)) world.removeCollider(...)`, the same for joints and bodies, so that removing something Rapier had already taken out (a collider or joint goes with its body) did nothing. Rapier's JavaScript lookups (`Coarena`) go by the handle's slot alone, not its generation. Once the slot is reused, the lookup answers the newer object: the 2D collider guard then removed the newer collider, and a stale joint removal took the newer joint's wrapper out of Rapier's map, so that joint could never be removed afterwards (it stayed in the simulation after its Component was destroyed).

Each backend world also made Rapier memory that `World.free()` doesn't free: the `EventQueue` it steps with (2D and 3D), and in 3D the two raw vectors its allocation-free `raycast` reuses. Every disposed physics World (scene switch, World teardown) leaked them.

A joint's `connectedBody` is a `GameObject` field. The scene loader and `addBehavior` refuse a node of another World (ADR 0032), but a script's plain assignment doesn't, and the core handed that node's backend body to its own backend world, which would join this body to whichever of its own bodies had the same handle.

## Decision

- A backend removes a body, collider or joint only when the world's lookup by its handle answers **the same wrapper object** it created (`isLive(found, object)` in `rapierShared.ts`): Rapier keeps one wrapper per slot, so the same object means the same, live, thing. An object Rapier already removed is left alone, and so is whatever now holds its slot.
- A backend world's `free()` frees everything it made in Rapier's memory: the world, its event queue, and (3D) the ray's raw vectors.
- The physics core joins a body only to a body of its own World (`PhysicsCore.pushJoint`): a connected body in another World is treated as no connection (no joint is made, not even to the world), with a warning once per joint naming the other node.

## Alternatives considered

- **Compare generations by decoding the handle** — Rapier packs index and generation into an f64; decoding it relies on an undocumented layout. The wrapper identity says the same thing through the public lookup.
- **Throw on a cross-World connection in the field setter** — would make Joint fields special among `GameObject` fields; the engine's general field rule is out of this area. Warning and not joining matches how the core treats a connected node without a body.

## Consequences

**Positive**
- Destroying physics objects in any order can't remove or orphan an unrelated, newer one.
- A disposed physics World leaves nothing behind in Rapier's WebAssembly memory.
- A cross-World `connectedBody` is reported instead of silently joining a wrong body.

**Negative / costs**
- None measurable: one identity comparison per removal, and three frees per world.

## Deprecates

Nothing.

## Open questions

None.

## References

- Tests: `plugins/physics-rapier/runtime/rapierLifecycle.test.ts` (stale collider and joint removals, event queue freed, 2D and 3D), `plugins/physics/core.test.ts` ("joins no body to one in another World").
