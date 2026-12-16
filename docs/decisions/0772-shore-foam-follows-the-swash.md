# 0772. Shore foam follows the swash

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0250, 0663, 0765 (amended), 0768 (amended)

## Context

In the tech demo the beach had a fixed white band along the waterline that never moved. It was the 0663 shore-line
foam (`mycoShoreLineFoam`): full cover within 30% of `shoreFoam` metres of the still shore line, fading out to
`shoreFoam` (2.5 m in the demo). It depends only on the baked shore distance, so it is the same every frame. 0768 made
it fade up the beach as well as out to sea under the run-up (`abs(shore)`) and kept it, because turning it off left
a hard line. The run-up's water moved while its foam band stood still. The only moving foam was the thin lace on the
sheet's edge, and the noise that broke the foam up drifted slowly in place.

Real shore foam comes from breaking waves. Each bore brings foam in and the uprush carries it up the beach. It lingers
and tears into lace as the sheet drains, then the next wave renews it. Unreal's Water plugin drives its shoreline foam
from the wave phase against the distance field. Crest and HDRP water keep foam that decays over seconds and advect
its texture with the flow, using two scrolling, distorted samples so the pattern never repeats in place.

## Decision

With the run-up on (`swash` above 0 and a depth map), we will drive the shore foam from the swash cycle that drives
the water sheet (ADR 0765), so foam and water move together:

- **Foam is born where the bore or the sheet's edge passes and decays behind it** (`mycoSwashFoam` in `swash.ts`).
  Up the beach, the sheet's edge reaches a point once the run-up level has climbed the bed's height there. That
  happens at `asin(-depth / (h × weight)) × SWASH_UPRUSH / (π/2)` of the cycle, and points above the run-up's reach
  get no foam. Out to sea the foam is the bore's, made as the dominant wave's open-sea crest passes the point and
  fading out over `shoreFoam` metres. Cover is `exp(-age × SWASH_FOAM_DECAY)`, where the age is the time in cycles
  since the bore or edge passed. With `SWASH_FOAM_DECAY` = 3 the foam is about a third gone after a third of a cycle
  (about 1.7 s for the demo's 42 m swell) and nearly gone when the next wave arrives. The two cases meet at the shore
  line with the same age, so there is no line where the foam changes. The 0768 edge lace stays on top.
- **The still shore line gets no foam of its own under the run-up.** The fragment passes a far shore distance to
  `mycoWhiteWater`, which drops the static band. Surfaces without a run-up keep the 0663 band and swash stand-in.
- **The foam's pattern moves with the water** (`mycoSwashGrain` in `babylon/water.ts`):
  - The pattern is read where the foam was before the sheet carried it: the rest position moved seaward by
    `mycoSwashDrift`, which is the swash profile × `h` × `SWASH_DRIFT_PER_METRE` (25, a 1:25 beach). The pattern
    therefore rides up the beach with the uprush and back down with the backwash.
  - It is two samples of the foam noise (`mycoWakeGrain`) at different scales and angles. Each scrolls on the water
    clock, and a slow noise warps their domain.
  - The mean is stretched back to a single sample's spread and tears the cover into patches through
    `mycoFoamBreakup`.
- **The timing wobbles along the shore** (`mycoSwashJitter`, ±`SWASH_JITTER` = 0.12 of a cycle). It comes from two
  slow sines of the foot position on the shore line, less than 1/60 of a cycle per metre. It goes into
  `mycoSwashTheta`, which the vertex's run-up level, the edge lace and the new foam all use, and into the CPU twin
  `swashLevel`, so buoyancy still floats on the water as drawn. Stretches of beach run up a little ahead of or behind
  their neighbours, so neither the waterline nor the foam moves as one straight line. The wobble does not change
  with time, so the level's rate keeps its formula.
- `mycoSwashTheta` is split into `mycoSwashCycle(p)` (the dominant wave's unwrapped cycle at p) and the wobble, and
  the bore timing out to sea reuses them.

Everything is KSL (ADR 0250), so the same text runs on WebGPU, WebGL2 and in the tests.

## Alternatives considered

- **Keep the static band and only scroll its noise.** The band would still stand still while the water ran up and
  down past it, and the user's complaint was the band itself.
- **Simulate foam in a texture (advected and decayed each frame, like the wake field).** This would be closest to
  Crest, but it needs a render target covering every shore, which is too much for a long beach on the low tier. The
  swash is periodic, so the age since the front passed can be worked out exactly in closed form.
- **Decay in seconds rather than cycles.** That would need the dominant wave's frequency in another uniform.
  `mycoRunup` is full, and since each wave renews the foam, a cycle is the natural clock.
- **Vary the run-up height along the shore as well as its timing (beach cusps).** This would change the level and
  break the existing reach checks. The timing wobble alone breaks up the straight line.

## Consequences

**Positive**
- The shore foam rises with each run-up, lingers and thins to lace as the sheet drains, and its pattern rides up and
  back with the water. The bore's foam comes in from the sea just ahead of each run-up.
- Foam and water share one clock, so the foam never runs ahead of or behind the sheet.

**Negative / costs**
- A few more ALU per shore pixel: two more noise samples, a warp, an `asin` and an `exp`. These run only where the
  run-up is on and the foam cover is above zero.
- With a run-up on, `shoreFoam` now means how far out to sea the bore's foam reaches, not the width of a band either
  side of the still line.
- Buoyancy's run-up timing changes by up to 0.12 of a cycle along a shore, to match what is drawn.

## Deprecates

The 0768 rule that shore-line foam fades both ways (`abs(shore)`) under the run-up. Under the run-up the still-line
band is now gone. Without a run-up it is unchanged.

## Open questions

- Foam from a texture asset (an artist-made foam albedo) in place of the procedural grain.
- Decay in seconds if a surface ever needs it independent of the swell's period.

## References

- `src/engine/render/water/swash.ts` (`mycoSwashCycle`, `mycoSwashJitter`, `mycoSwashFoam`, `mycoSwashDrift`,
  `swashLevel`), `src/engine/render/babylon/water.ts` (`mycoSwashGrain`, `mycoWhiteWaterAt`),
  `src/engine/render/water/WaterSurface.ts` (`shoreFoam`'s doc); tests in `src/engine/render/water/swash.test.ts`.
- Unreal Engine Water plugin (shoreline wave phase and distance field), Crest Ocean System and HDRP Water (foam
  persistence and advected foam textures).
