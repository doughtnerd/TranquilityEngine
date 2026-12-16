# 0763. Parallax fades out at grazing angles and with distance

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0691 (§1, amends), 0751 (amends)

## Context

Parallax occlusion mapping (`MycoParallax`, `render/babylon/parallax.ts`) hands the march Babylon's maximum offset,
`normalize(view.xy) * (length(view.xy) / view.z) * scale`. The factor `length(view.xy) / view.z` is the tangent of the
view angle: it grows without bound as the view grazes the surface. The march (ADR 0751) takes at most two steps per
texel of its mip, so a long offset is marched with many steps in the best case and, at the loop's bound, strides over many
texels per step. The result seen in the techdemo town: house walls seen from below show vertical stripes, roofs near the
ridge smear, cobbled paving shows lines, and the streaks shimmer under TAA jitter. Offset parallax (the tier's 0 steps,
Babylon's `parallaxOffset`, `scale * view.xy * height`) is bounded by the unit view vector, but at a grazing view its
shift is at its largest and smears the same way.

Unreal (parallax occlusion node, "max view angle"), HDRP (PPD: the offset is scaled by a distance fade and the view
vector is clamped) and CryEngine limit the offset and fade the effect to nothing towards grazing, so a surface reads as
its normal map there.

## Decision

We will limit and fade the parallax inside the replaced march and the offset shift, in WGSL and GLSL alike (named,
documented values in `PARALLAX_LIMITS`):

- **Cap:** the offset's tangent `length(view.xy) / view.z` is limited to 3 (about 72 degrees from the normal), by scaling
  Babylon's `vMaxOffset` by `min(1, 3 / tangent)`.
- **Fade to grazing:** a smoothstep of `abs(dot(view, normal))`, whole at 0.25 and above (about 75 degrees) and none at
  0.08 and below (about 85 degrees), scales the offset.
- **Fade with distance:** a smoothstep of the march's own mip (`mycoLod`, the pixel's footprint in texels) from 2 to 4
  takes the offset to nothing, as HDRP's PPD LOD threshold: where a texel is a fraction of a pixel the shift can't show.
- A fully faded pixel returns a zero offset before it marches (after the derivatives: WGSL's uniform control flow).
  The step count is worked out from the limited offset, so a faded pixel takes fewer steps.
- **Offset parallax** multiplies its shift by the same grazing smoothstep (of `abs(viewDir.z)`, its tangent-space view
  vector being unit; the distance fade needs a mip the offset path doesn't compute and its shift is bounded, so it has
  none).
- **The composed map is an ordinary texture** (found while checking this record on a GPU): the normal + height map
  (`ParallaxMaps`) was drawn into a render target and sampled from it. On WebGPU that streaked every parallax surface
  wherever it took a lower mip at a slant (the walls' "dirt lines", roofs and the plaza's paving), though its mips read
  back right; the same pixels in an ordinary texture draw clean, with or without the parallax. The map is still drawn
  on the GPU, then read back once at load into an ordinary mipmapped texture (`compose`). An engine that can't read a
  texture back (Babylon's NullEngine) keeps the render target. Cost: one read-back and upload per pair, at load.

## Alternatives considered

- **Cap only** — still streaks at the cap's angle and keeps the full cost; the fade is what hides the transition.
- **Raise the step count at grazing** — costs the work at the pixels that need it least; the surface there is nearly
  edge-on and the effect hardly visible.
- **Clamp the view vector's z** (as `view.z + bias`, "offset limiting") — alters the offset direction as well and gives no
  way to fade out.

## Consequences

**Positive**
- No streaks or shimmer at grazing views; a grazing surface reads as its normal map.
- Fewer marching steps for distant and grazing pixels.

**Negative / costs**
- Relief at grazing angles (a brick wall seen at a shallow angle) is flatter than Babylon's unbounded parallax.
- The constants are tuned by eye only; they live in one table so they can be moved.

## Deprecates

Nothing.

## Open questions

- Per-material overrides of the limits, if a sample needs the full effect at low angles.

## References

- `src/engine/render/babylon/parallax.ts` (`PARALLAX_LIMITS`, `MARCH`), `src/engine/tests/parallax.test.ts`.
