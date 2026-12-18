# 0803. The distance field keeps its inside

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (corrects 0784 §2's instance bound)
- **Related:** 0784, 0792, 0801, 0802

## Context

An instance's distance in the merged field was its local distance bounded below by its world box's distance,
`max(local, boxDistance)`. Inside the box the box's distance is 0, so every point inside a surface read 0, not a negative
distance, and 0 is stored as byte 128, a hair above the surface. A radiance ray hits where a sample is at or under the
surface, so none ever did. Counters read in the Night City bench (Ultra): 611,218 radiance rays a frame, 611,218 missed;
screen probes answered 84 % of their rays from the world probes and none from the field, and the world probes' own rays
never met a wall, so the GI's off-screen light came from beyond the field. Found while checking the trace stages for ray
compaction (the record's same-image GPU work).

## Decision

Inside its box an instance's distance is its local distance (times its smallest scale), negative inside the surface;
outside, it is still bounded below by the box's distance (a lower bound for sphere tracing, Lumen p. 42).

## Consequences

- Radiance rays hit: about 10 % of the screen probes' rays are answered by the field and the world probes see the walls
  around them. Facades, pavements and cars take their colour from the street's light bounced off nearby surfaces
  instead of from far probes. Shadow rays through the field (voxel lighting, many lights) see the inside of walls.
- GPU at Ultra: screen-probe trace 1.73 -> 2.06 ms (hits are lit), world-probe trace 2.0 -> 1.75 ms (rays stop at
  walls); the frame is unchanged within noise.
