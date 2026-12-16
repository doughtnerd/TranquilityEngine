# 0774. A volumetric cloud layer's coverage is the share of its shell holding cloud

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0689, 0703, 0720, 0723, 0725

## Context

The tech demo's golden-hour sky has a volumetric layer, and on the Cinematic tier (`volumetricClouds: "high"`) the march
runs for the game camera, yet no cloud showed at all. The march, the resolve and the sky's composite worked; the layer's
density was zero everywhere.

ADR 0689 shapes density as Schneider (Horizon Zero Dawn) does: the base noise's Perlin-Worley channel remapped by its
Worley octaves (`base_cloud`), then cut by coverage, `remap(base, 1 - coverage, 1, 0, 1)`, and multiplied by coverage.
The generated base shape is nearly normal with mean 0.831 and standard deviation 0.036: almost all of it lies between
0.75 and 0.90. Cut straight against it, coverage below about 0.2 draws nothing, 0.35 draws scattered wisps (about 4% of
the sky opaque, measured with the generated noise through the kernels' JavaScript output), and from 0.4 to 0.5 the sky
goes from wisps to nearly closed. The extra multiplication by coverage made low-coverage clouds thin as well as few.
The demo's layer had coverage 0.2 over a 600 m shell, so it drew nothing; the sky format documents `coverage` as "how
much of the sky is covered, 0–1". Horizon's coverage comes from a weather map authored against its noise; here coverage
is a single slider that has to mean what it says.

## Decision

- Before coverage cuts it, the base shape goes through `smoothstep(0.763, 0.899, shape)` (`CLOUD_BASE_RANGE` in
  `render/clouds/cloudFrame.ts`): the mean ± 1.88 deviations, where a smoothstep has the normal distribution's slope at
  its middle, so it stands in for the shape's cumulative distribution and spreads it about evenly over 0–1. A layer's
  `coverage` is then about the share of the shell's area holding cloud (within 0.1 at 0.2, 0.45 and 0.7, checked
  against the generated noise in `clouds.test.ts`).
- The cut density is no longer multiplied by coverage: a cloud's edge is 0 and its core rises to 1 at any coverage,
  and `density` alone sets how thick and opaque the clouds are (the two sliders are independent, as in Unreal's cloud
  material, where coverage and density are separate inputs).
- The same density function serves the march, the sky bake's inline march and the cloud shadow map, so the ground's
  shadow, the sky's reflections and the drawn clouds stay in step.
- The tech demo's layer is retuned to scattered golden-hour cumulus: coverage 0.4, density 0.25, scale 2, a shell from
  1,500 to 3,300 m, wind towards 260°; its flat cirrus layer goes from 0.3 to 0.38. With these values the harbour (all
  within 200 m of the origin) stays out of the clouds' shadow for at least 40 minutes of wind drift, while about two
  fifths of the sky is cloud, and the sun's own ray is clear.

## Alternatives considered

- **Raise the demo's coverage only** — would fix the demo, but every sky author would keep finding that 0–0.3 does
  nothing and 0.4–0.5 does everything, against the format's own description.
- **A linear stretch of 0.75–0.90** — tried first; the shape is bell-shaped, so a linear stretch still left the
  coverage curve an S (0.2 covered about 12%, 0.45 about 65%).
- **Regenerate the noise to a flatter distribution** — changes the cloud shapes themselves and every kernel's
  generator; the stretch leaves the shapes and only moves where coverage cuts them.
- **A weather map (Unreal's, Horizon's)** — the right next step for authored coverage across a map, out of scope here.

## Consequences

**Positive**
- Coverage reads as the share of sky with cloud; the demo shows lit, drifting cumulus.

**Negative / costs**
- Existing volumetric layers look cloudier at the same coverage (only the tech demo has one). One smoothstep more per
  density sample.
- The stretch's edges are measured from the generator; changing the noise generator means measuring them again.

## Deprecates

Nothing.

## Open questions

- A weather map (coverage and cloud type varying over the ground) and a per-layer noise offset, so an author can place
  clouds rather than tune the wind until the scene's spot is sunlit.

## References

- Schneider, "The Real-Time Volumetric Cloudscapes of Horizon Zero Dawn", SIGGRAPH 2015
- `src/engine/render/clouds/cloudShader.ts` (`cvDensity`), `src/engine/render/clouds/cloudFrame.ts`
  (`CLOUD_BASE_RANGE`), `samples/techdemo/skies/golden-hour.sky.json`
