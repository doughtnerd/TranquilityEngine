# 0753. Fixed particle bounds follow the node in either space

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0670 (§3, which this amends), 0671, 0675

## Context

A particle system that runs on the GPU is culled by the camera only with fixed bounds (0670 §3). Its particles aren't
read back, so there is no live box. 0670 put fixed bounds in the system's space: around the node for a local system,
in world coordinates for a world one.

Almost every effect is in world space (smoke, fire, spray: particles stay where they were born). World coordinates
can't be authored in an effect asset that many nodes play: each chimney is somewhere else. So none of the tech demo's
GPU effects had bounds. Its eleven chimney smokes and the water's splashes were drawn, simulated and sorted in every
view. Their effect type's off-screen culling (0671) never acted either, as it needs the bounds.

## Decision

- **Fixed bounds are a box around the node in either space,** moved, turned and scaled with it, as Niagara's fixed
  bounds are. A world-space system's particles stay in the world, but its box moves with the node.
- The tech demo's chimney smoke and brazier sparks, and the engine's water splash and impact effects, have fixed
  bounds. They were recorded by running each effect on the CPU executor with many seeds, and at the water bursts'
  smallest and largest scale, then padded. The chimney's box is the same on every side, as its drift follows the wind
  in the world and a chimney may be turned.

## Alternatives considered

- **Bounds worked out by the engine for GPU systems,** read back from the GPU like Unity's automatic bounds. It needs
  a read-back each frame, a frame or more late, and simulation even while culled. Unreal asks for fixed bounds too.
- **A new "relative to node" choice beside 0670's meaning.** No asset used fixed bounds in world space, and Unreal has
  only one meaning.

## Consequences

**Positive**
- The town no longer draws or steps the splashes out of view, and chimneys out of view pause after three seconds.
- The froxel fog skips systems whose box is far from it (0675).

**Negative / costs**
- A world-space effect that leaves its node far behind (a smoke trail from a moving ship) needs a box big enough for
  the whole trail.
- In the two measured views nearly every chimney is in sight, so frame time didn't change there (build log).

## Deprecates

0670 §3's "in the system's space" for world-space systems.

## Open questions

- Showing the box in the Particle Graph preview and the scene view (0670's open question).
- A "Record bounds" button in the Particle Graph, as Unity's Bounds Recording.

## References

- Unreal Engine: Niagara emitter properties, Fixed Bounds.
- Unity: VFX Graph, Bounds Setting Mode and Bounds Recording.
- Build log, "JavaScript after the GPU work" (2026-12-14).
