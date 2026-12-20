# 0810. Skipped lights add nothing, view texels count up from the bottom, and voxels are lit as Lambert

- **Status:** Proposed
- **Date:** 2026-12-20
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0222, 0688, 0782, 0783, 0784, 0809

## Context

ADR 0809 left one question open: under the tech demo's 11° sun the renderer drew a grey floor about 1.6× brighter
than Lambert (albedo × E × cos θ / π), while GI's voxel lighting read the floor as Lambert. Unreal, Unity and Godot
all draw a sunlit Lambert surface at exactly that value, so the renderer was wrong. Probes written into the floor's
compiled shader tracked it to two separate bugs.

1. **Skipped lights added the previous light again.** The many-lights pass (0783 §1) takes the clustered container's
   lights, and the area lights while the rig feeds them, out of Babylon's light loop. Its `lightSkip` point joined a
   condition to the `#if` that opens each light's body in Babylon's `lightFragment`. Babylon's current
   `lightFragment` keeps each light's totals (`diffuseBase += info.diffuse * shadow`, the specular, clear coat,
   sheen and translucency) outside that `#if`, under their own `#ifndef SHADOWONLY`. A skipped light therefore still
   added `info`, which still held the previous light's values. On the test floor the sun is light 0 and lights 1–4
   (the container and three window area lights) were skipped, so the sun was counted five times: `diffuseBase` read
   16,200 where the sun alone gives 3,190. This applied to every opaque PBR draw under the many-lights pass (tiers
   High and above), for every skipped light that followed another light.
2. **The virtual shadow maps read the view's rows top-down.** Babylon's WebGPU engine draws render targets
   Y-flipped (`webgpuEngine`'s `yFactor`, WebGL's texture convention), so a render target's row 0 is the bottom of
   the view. Many lights (`manyLights/layout.ts`) and GI (`gi/viewLayout.ts`) already count rows up from the bottom.
   VSM marking and projection (0782 §2, §5) counted them down (`vsmPixelNdc(…, down = true)`), and so did the local
   lights' tile rectangles (`VsmViewLocals.texels`). Each pixel rebuilt its world position from its own depth along
   the ray of the pixel mirrored about the view's centre. Above the centre that point fell below the surface, and
   the sun's mask read it as shadowed: a band of false shadow across the upper half of the view, on the floor and on
   the tops of upright panels, with pages marked for the wrong places. A lookup at the fragment's own position agreed
   with the mask once the rows counted up.

With both fixed, the floor rendered at Lambert and GI's wall check (0809) overshot instead: the wall's top read
0.21 of the floor where the analytic bounce is 0.105. That exposed a third bug, hidden until then by the first:

3. **Voxel lighting left out the 1 / π.** GI's probes, its gather and Babylon's environment irradiance all hold
   irradiance over π (E / π), which a Lambert surface multiplies by its albedo. Voxel lighting (0784 §4) added the
   sun's and the local lights' E (lux × cos θ, falloff × cos θ) to the probes' E / π and multiplied the sum by the
   albedo, so a sunlit face left π times the light the materials draw. 0809's check had read the floor's voxels as
   "albedo × E × cos θ", which looked like a match only because the renderer drew the floor 5 / π ≈ 1.6 times too
   bright.

## Decision

We will make a skipped light add nothing, and count the VSM passes' view texels up from the bottom.

- `lightSkip` (`pbrInjection.ts`) matches two `#if`s per light, both carrying the light's index: the one opening its
  body (as before), and its totals' `#ifndef SHADOWONLY`. The second becomes `#if defined(SHADOWONLY) || <condition>`
  with an empty branch and the totals in its `#else` (the block has no `#else` of its own). It is matched through
  the light's `#elif defined(LIGHTMAP) && defined(LIGHTMAPEXCLUDED{X})`, a few lines on, which carries the index.
  Babylon's preprocessor has no `!( … )`, so the condition is joined with `||` the same way in both places. A
  skipped light still counts in `aggShadow` and `numLights`, as Babylon's own skipped lights (`LIGHTMAPEXCLUDED`)
  do.
- `vsmPixelNdc` drops its `down` flag: a texel's ndc is `2 (p + ½ − origin) / size − 1` on both axes, row 0 the
  bottom of the view. `VsmViewLocals.texels` puts ndc y −1 at row 0. The masks stay where they were (written at the
  depth texel, read at the fragment's position, both bottom-up), so the lit materials and the debug views are
  unchanged.
- The rule for every compute pass that reads a Babylon render target by texel: row 0 is the bottom of the view.
- A voxel face's light is `giFaceRadiance(albedo, direct, bounced)` = albedo × (direct / π + bounced): the lights
  give E, the probes E / π, as the materials take them.

## Alternatives considered

- **Zero `info` before each light.** It would stop the double count but leave every skipped light's shadow, contact
  and cloud code running. Compiling the totals out is what the point promised.
- **Negate the condition (`#if !defined(SHADOWONLY) && !(…)`).** Babylon's `#if` parser has no negated groups; the
  `#if … #else` shape needs none.
- **Flip the depth into a top-down copy for VSM.** A copy and a pass for nothing: the other passes already read the
  depth bottom-up.

## Consequences

**Positive**
- The sun's direct light on a grey floor under the 11° sun matches Lambert exactly in the frame (0.0144 at exposure
  10⁻⁵ against 0.4423 × 53,708 × 0.191 / π × 10⁻⁵ = 0.0144), and so does every lit pixel of a test view (diffuse over
  N·L × E / π = 1.00 across 347,000 pixels).
- The sun's shadow mask agrees with a lookup at each fragment's own position; the false band is gone and pages are
  marked where the view sees.
- The renderer's direct light now matches the lightmap bake and GI's voxel lighting, which were already Lambert.

**Negative / costs**
- Scenes on High and above get darker where several lights were skipped after a bright one. They were wrong before;
  any exposure or light intensity tuned against the double count needs a second look.

## Deprecates

Nothing.

## Open questions

- The tech demo's look should be checked again by eye on a GPU now that its sun is counted once.

## References

- `docs/design/lightmaps/build-log.md`, 2026-12-20.
- Babylon.js `Engines/webgpuEngine.pure.js` (`_draw`: "Render targets are rendered Y-flipped (yFactor = -1) so a
  later-sampled RTT matches the WebGL texture-space convention") and `ShadersWGSL/ShadersInclude/lightFragment.js`.
