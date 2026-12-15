# 0758. Buoyancy footprints follow the real submersion

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0072, 0663 (§1, which this amends), 0665

## Context

The docked ship at the tech demo's station 2 churned the water violently. Its prefab has a kinematic `Buoyancy` with
six points at the waterline and a `WaterDisturber` (strength 0.6, radius 3, depth 2). `Buoyancy` pushes a footprint
only for a point under water, and `tuneWaterFootprint` replaced the footprint's depth with the disturber's: a point 1 cm
under pressed a 2 m deep disc, and 1 cm above pressed nothing. The points cross the surface about 2.7 times a second,
so the zero-sum stamp (0665) switched a rim of about 2 m on and off every few frames, and its rate made foam.

The shoreline bake (0663 §2) also counted the ship's meshes as static shore geometry: a kinematic `Buoyancy` floats its
node without a `RigidBody`, and the bake only skipped bodies and character controllers.

## Decision

We will make a footprint's depth continuous through the water line:

- A `WaterDisturber`'s `depth`, when above 0, **caps** the depth worked out from the collider slice or sample point
  (`min(worked out, depth)`), instead of replacing it. Its `radius` still replaces the size. A point 1 cm under presses
  1 cm; the footprint grows from nothing as the point goes in and shrinks to nothing as it comes out, so no fade-in is
  needed.
- The shoreline bake treats a node with a `Buoyancy`, or under one, as moving: its meshes are not shore.
- The demo's ship cap is lowered from 2 m to 0.4 m (its waterline points dip at most about 0.9 m below the plane they
  are fitted to).

## Alternatives considered

- **Fade footprints in over time by key** — hides the step but keeps a 2 m stamp for a 1 cm dip; still wrong for slow
  bobbing.
- **Scale the radius with submersion too** — the volume already goes to 0 with the depth; changing the size would also
  move the rim.
- **Keep replacing, but only above a submersion threshold** — still a step at the threshold.

## Consequences

**Positive**
- Floating hulls ease in and out of the water; the wake field and its foam follow the real motion.
- The bake no longer bakes floating ships into the shore.

**Negative / costs**
- A disturber that relied on `depth` to make a shallow collider press deeper no longer can; raise `strength` instead.

## Deprecates

`WaterDisturber.depth` as a replacement depth on nodes with a collider or `Buoyancy` (it is a cap now). On a node
without a collider it still sets how far the body reaches.

## Open questions

None.

## References

- `src/engine/render/water/disturbances.ts` (`tuneWaterFootprint`), `src/plugins/physics/runtime/Buoyancy.ts`,
  `src/plugins/water/editor/shorelineBake.ts`.
