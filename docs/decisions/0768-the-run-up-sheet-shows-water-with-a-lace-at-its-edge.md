# 0768. The run-up sheet shows water with a lace at its edge

- **Status:** Proposed (built, awaiting acceptance); amended by 0772 (shore foam under the run-up follows the swash, the still-line band is gone)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0663, 0765

## Context

With 0765 built, the water ran up and down the beach, but on the GPU the whole run-up band was an opaque pale plate with
a jagged edge. Turning foam off one kind at a time found three causes, each white on its own:

- **The swash lace** (`mycoSwashFoamCover`) covered sheet up to `0.35 × run-up height` thick: on a 1:25 beach that is
  about a third of the band.
- **Contact foam** (`mycoContactFoam`) saw the sand under the thin sheet as "something in the water" a few
  centimetres behind it, so the whole sheet foamed.
- **Shore-line foam** (`mycoShoreLineFoam`) treats every point inland of the still shore line (negative distance) as
  on the line, so all of the sheet up the beach was full foam.

## Decision

- **Lace:** the leading-edge foam ends where the sheet is `max(0.012, 0.1 × h)` m thick (`SWASH_FOAM_MIN`,
  `SWASH_FOAM_PER_METRE` in `swash.ts`): a band of about half a metre to a metre on the demo's beaches.
- **Contact foam skips the bed:** in `mycoWhiteWater` the scene behind the water counts only if it stands nearer than
  the water is deep there, less 0.15 m (`BED_MARGIN`). Rocks, posts and hulls keep their foam.
- **Shore-line foam fades both ways:** with the run-up on, the water's fragment gives the shore foam the distance from
  the still shore line either side (`abs(shore)`), so it fades up the beach as it does out to sea.

Opaque water still doesn't fade in the shallows (0663); the sheet now reads as water, not foam.

## Alternatives considered

- **Make the demo sea slightly transparent so the shallows fade.** Transparent water drops out of SSR and the depth
  prepass; not needed once the foam was right.
- **Turn shore-line foam off under the run-up.** Tried: the foam band ended in a hard line where the sheet crossed the
  still shore line.

## Consequences

- **Positive:** blue water runs up the sand with a thin white lace; seen on WebGPU and WebGL2.
- **Negative / costs:** the bed test reads the depth map's depth at the fragment, so contact foam on something lying
  flat on the bed under shallow water (a plank on the sand) no longer shows.

## Deprecates

Nothing.

## Open questions

- An Unreal-style opacity fade at the waterline for opaque water.

## References

- `src/engine/render/water/swash.ts`, `shoreShader.ts`, `src/engine/render/babylon/water.ts`; tests `swash.test.ts`,
  `shoreShader.test.ts`.
