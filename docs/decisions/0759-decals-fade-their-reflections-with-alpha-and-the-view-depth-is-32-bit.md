# 0759. Decals fade their reflections with their alpha, and the view depth is 32-bit float

- **Status:** Proposed (built, awaiting acceptance); amended by 0775 (the eaves' flicker was the wall lying on the decal box's face)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0109, 0395, 0685, 0743

## Context

In the tech demo, from a moderate distance and at an angle, every house wall showed dark flickering arcs in a band
under the eaves. They came from the eaves' dirt decal (`Leaking012A`, alpha blend, 73% of its texels fully
transparent), through two faults:

- **Reflections over alpha.** Babylon's PBR material keeps specular and radiance over alpha by default
  (`useSpecularOverAlpha`, `useRadianceOverAlpha`, made for glass). A decal's transparent texels still drew their
  reflection; at grazing angles Fresnel takes it towards 1, so the decal drew as an opaque, dark sheet.
- **Half-float view depth.** A projector decal rebuilds the surface behind it from the geometry pass's view depth
  (ADR 0109, 0395), and its normal from that position's screen derivatives. The view depth was half float (11-bit
  mantissa): steps of 3 cm at 40 m. On a wall seen at an angle the rebuilt surface was a staircase, its normal swung
  between the wall's and the view axis, and the decal's Fresnel and angle fade followed the steps. TAA's jitter moved
  the steps every frame: the arcs flickered.

Turning the decals off removed the arcs; so did the decal's reflections off. A render-pass-only depth bias and every
screen-space effect off did not.

## Decision

- **Decals fade everything with their alpha.** `asDecalMaterial` sets `useSpecularOverAlpha` and
  `useRadianceOverAlpha` to false for built-in and material-asset decals. Unreal's and Unity's decals blend their
  whole result by opacity; so do ours.
- **The view depth is 32-bit float where the device can render and filter it** (`textureFloatRender` and
  `textureFloatLinearFiltering`; on WebGPU the `float32-filterable` feature), else half float as before. So is the
  copy behind written-back meshes (`depthBehind`). `viewDepthType` in `geometryPasses.ts` decides.

## Alternatives considered

- **Keep half float and widen the decal's normal stencil** (positions several pixels apart) — smaller steps, still
  steps; every other reader of the depth (contact shadows, SSR, soft particles) keeps them.
- **Read the geometry pass's normals in the decal** — right normals, but the decal's position and box test would
  still be quantized, and a camera without a normals target would need one.
- **Sample the hardware depth (DEPTH32F) instead** — the render pass has it bound as its depth attachment; Babylon has
  no read-only depth attachment to sample it in the same pass.

## Consequences

**Positive**
- The arcs are gone; the dirt streaks draw as streaks from every angle.
- Every reader of the view depth gets 32-bit positions: contact shadows, SSR, soft particles, depth of field, fog.

**Negative / costs**
- The view depth target doubles: 8 MB instead of 4 MB at 1080p, and that much more bandwidth where it is written and
  read.
- A decal's transparent texels no longer show reflections, which a "wet" decal might want; it can use a material asset
  with its own settings later.

## Deprecates

Nothing.

## Open questions

- Whether low-end Android (half float only) shows the staircase on decals; if so, the decal could widen its stencil
  there.

## References

- `src/engine/render/babylon/decals.ts` (`asDecalMaterial`), `src/engine/render/babylon/geometryPasses.ts`
  (`viewDepthType`); test in `src/engine/tests/babylonDecalsAndRibbons.test.ts`.
- `docs/design/techdemo/build-log.md`, the bug round of 2026-12-15.
