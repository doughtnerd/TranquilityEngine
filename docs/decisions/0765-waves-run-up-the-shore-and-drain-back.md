# 0765. Waves run up the shore and drain back

- **Status:** Proposed (built, awaiting acceptance); amended by 0768 (the sheet's foam), amended by 0772 (shore foam follows the swash; the timing wobbles along the shore)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0072, 0663, 0755

## Context

Since 0755 the waves fade out over the last `waveMaskDepth` metres to the shore line, so troughs and crests no longer
cut through the sand. The water's edge is then where the rest plane meets the terrain, and it never moves: only the
0663 swash foam band, placed by the open-sea wave phase, suggests surf. The owner: "the water should flow towards and
away from the shore depending on the waves, just like with real fluid dynamics."

On a real beach each broken wave runs up the slope as a thin sheet (uprush), slows to a stop and drains back
(backwash); the waterline moves up and down the beach once a wave period, faster up than back. Games draw this without
a fluid solver: Crest and HDRP water raise the water near shore with a run-up term tied to the incoming waves; Sea of
Thieves and the Assassin's Creed seas animate a swash sheet over the beach with foam on its leading edge.

What exists to build on: the water grid is a square over the whole surface, land included (it lies under the
terrain), and the baked shore map (0663 §2) gives each point its depth (negative on land: the ground's height above
rest) and its signed distance to the shore line, whose gradient points out to sea. The tech demo's beaches slope
about 1:25 (from its baked map).

## Decision

We will raise the water near shores by a **run-up level** that follows the arrival of the waves, written once in KSL
(`render/water/swash.ts`, `SWASH_SHADER`) with its CPU twin (`swashLevel`) step for step.

- **`WaterSurface.swash`** (m, default `0.2`; 0: off): how high above rest level each wave runs up, at `waveScale` 1.
  It is scaled by `waveScale`, so calm water runs up nothing and a storm further. On a 1:25 beach 0.2 m is about 5 m.
  It needs the shore map: without one every point is far from shore and nothing changes. The tech demo's sea sets 0.25
  (about 6 m up its beaches).
- **Timing:** the surface's dominant wave (largest amplitude; `swashUniform` picks it on the CPU) sets the period. A
  point's cycle position is that wave's phase at its foot on the shore line (the rest position moved along the shore
  distance's gradient by the shore distance), so all of one stretch of swash rises and falls together, crests sweep
  along a beach they meet at an angle, and each run-up starts as the wave's open-sea crest reaches the shore line.
- **Profile:** the sheet runs up over the first 30 % of the cycle (`sin`, easing to a stop at the top) and drains back
  over the rest (`1 − u²`: slow to start, then faster), from 0 back to 0.
- **Extent:** the full level over the beach out to a reach inland of the shore line (`50 × height + 4` m), fading to
  nothing over another half reach, and fading out to sea over one reach. The raised water meets the real terrain
  wherever its height reaches (depth tested at full resolution, not at the map's texels), so the drawn waterline is
  where the level crosses the beach and the sheet thins toward it; ground higher than the level stays dry.
- **Shader:** the vertex rises by `mycoSwashAt(rest)` (the shore site read at the rest position, three depth map
  reads, only while the run-up is on; uniform `mycoRunup` = height, dominant wave, reach, direction). The fragment
  works the level out again per pixel: the shallow colour, the transparent surface's opacity fade and the foam use the
  sheet's thickness (level + depth) instead of the rest depth; foam rides the leading edge (`mycoSwashFoamCover`: the
  last `max(0.03, 0.35 × height)` m of sheet, full while it advances and thinning to 40 % as it drains); and the 0663
  swash band, which stood in for a run-up, is left out while the run-up is on. WGSL and GLSL come from the same KSL.
- **Buoyancy:** `sampleSurface` adds the level at the found rest point (read by `sampleShoreSite`, the CPU twin of the
  shader's `mycoShoreAt`, with the same one-texel forward differences) to the height, and its time derivative to the
  vertical velocity. The 0755 rule holds: `swash` is a surface field, not a graphics setting, so buoyancy floats on
  what is drawn on every tier.
- **Normals:** the run-up moves the surface up and down only; its slope (centimetres over metres) is left out of the
  normal, on the GPU and the CPU alike.

## Alternatives considered

- **A thin sheet that follows the ground** (`ground + k × (level − ground)`) — reads as a sheet, but the map's texels
  (4 m in the demo) are far coarser than the terrain, so it would poke through or float above the sand. A level
  surface cut by the real terrain thins toward its edge by itself, at full resolution.
- **A per-shore swash period independent of the waves** — simpler, but the run-up would not follow the crests the
  player sees arrive, and would need its own setting.
- **Choosing the most shore-facing wave per point** — follows the incoming direction better, but the choice flips
  along curved shores and the run-up's timing jumps there (a visible step in the surface). One dominant wave for the
  whole surface has no seams.
- **A shallow-water (height field) solver for the surf zone** — real fluid dynamics, but a simulation per surface
  around the camera, servers and buoyancy would need it too, and 0663's wake field already costs ~1 ms on the CPU.
- **Horizontal run-up distance as the setting** — designers think in metres up the beach, but the same distance means
  very different heights on different slopes; a height is what run-up formulas (Hunt's `R = ξH`) give.

## Consequences

**Positive**
- The waterline advances up the beach with each wave and drains back, with foam on its leading edge, on WebGPU and
  WebGL2; floating things rise and fall with it.
- One property with a default that suits gentle beaches; 0 turns it off. Surfaces without a map are unchanged.

**Negative / costs**
- Three more depth map reads per vertex (while on) and one more wave-phase loop per pixel.
- The level is the same along a whole stretch of swash: the sheet is a moving level, not a flow; it doesn't drain
  downhill or split around rocks. A pocket of land lower than the run-up height within its reach of the shore (behind a
  dune) floods with it.
- Rocks and walls in the water get the same rise and fall along their shore line (read as surge against them).
- The run-up's level is not in the water's motion vectors: the water has no per-vertex motion of its own (its waves
  aren't either; it writes only camera motion when written back, ADR 0685).
- Beaches flatter than about 1:50 see the run-up stop at its reach rather than at its height.

## Deprecates

Nothing. The 0663 swash band (`mycoSwash`) stays for surfaces with `swash` 0.

## Open questions

- **Wet sand:** a darker band on the sand left by the retreating sheet needs the terrain to read the water's run-up
  (a wetness term in the terrain material); out of scope here.
- Whether the run-up should also follow the other waves (a sum of profiles) rather than the dominant one alone.
- Whether rocks and walls (where the map's impact points are) should get less run-up than beaches.

## References

- Crest Ocean System and HDRP Water: shoreline run-up and depth-driven attenuation.
- Hunt (1959), run-up on slopes, `R = ξ H` with the Iribarren number `ξ`.
- ADR 0663 §2 (the shore map, surf and the swash band), 0755 (the wave fade at the shore line).
