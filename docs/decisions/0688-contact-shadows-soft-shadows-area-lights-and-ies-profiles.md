# 0688. Lights get area shapes, IES profiles, soft (PCSS) shadows and screen-space contact shadows

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0043, 0053, 0079, 0110, 0222, 0274, 0686

## Context

`Light` has four types (directional, point, spot, ambient). Shadows are PCF at medium quality with fixed bias
(`frameGraph.ts`, `shadowTask`): every shadow has the same edge however far the caster is from the receiver, small
contact details (a cup on a table, feet on the ground) vanish below the shadow map's texel size, and there are no
light shapes or photometric profiles. Unreal and HDRP offer rectangle/disc/tube area lights, IES profiles, PCSS-style
contact-hardening shadows and screen-space contact shadows. Babylon 9.32 has `RectAreaLight` (linearly transformed
cosines, LTC), IES profiles on spot lights (`iesProfileTexture`, `Lights/IES/iesLoader`), and `FILTER_PCSS` for plain
and cascaded shadow generators.

## Decision

**Area lights.** `LightType` gains `"area"`: a rectangle `width` × `height` metres (1 × 1) facing the node's +Z, drawn
with Babylon's `RectAreaLight` (LTC). Babylon fetches its LTC tables from `assets.babylonjs.com`; we ship the table in
the engine (`src/engine/render/babylon/ltc/areaLightsLTC.bin`, Apache-2.0, listed in `THIRD_PARTY_NOTICES.md`) and fill
`scene._ltcTextures` ourselves, so exported and offline games never reach the network. Area lights don't cast shadow
maps in this version; contact shadows apply to them. They are not clustered (Babylon clusters point and spot only), so
the tier gains `areaLights` (most per camera, nearest first: 0/4/8/16).

**IES profiles.** `Light` gains `iesProfile` (an asset ref of the new kind `ies`, `.ies` files, LM-63) for spot and
point lights. Spot lights use Babylon's `iesProfileTexture`. Babylon has no IES for point lights, so a point light's
profile (its full sphere, as a 2D texture over polar and azimuth angles) is applied in the light falloff through
`pbrInjection.ts` (a `lightAttenuation` point), oriented by the node. Photometric intensity from the file is
used when the light's `unit` is `candela` (ADR 0686).

**Soft shadows.** `Light` gains `shadowSoftness` (0 hard … 1; default 0.3) and `shadowQuality` (`"pcf" | "pcss"`,
default `"pcf"`). With `pcss` the shadow generator uses `FILTER_PCSS` (blocker search, penumbra from the light's angular
size: `lightSize` degrees for directional, `sourceRadius` metres for point/spot), so shadows harden at contact and soften
with distance. Bias and normal bias become `shadowBias` (0.0005) and `shadowNormalBias` (0.02) on the light. The tier
gains `softShadows: boolean` (Low and Medium false: PCSS falls back to PCF).

**Contact shadows.** `Light` gains `contactShadows` (off) and `contactShadowLength` (0.3 m). For the sun and up to 4
other lights per camera with it on, a short screen-space ray march from each pixel towards the light through the scene
depth (16 steps, ADR 0109's depth) writes a contact shadow mask (one channel per light, RGBA8) before the render pass;
the PBR shader multiplies the light's shadow by its channel (`pbrInjection.ts`, a `lightShadow` point). The tier gains
`contactShadows: boolean` (Low false).

**As built (amended 2026-12-06).**
- The LTC table loads from the engine's file by URL (`new URL(…, import.meta.url)`, shipped beside the engine
  bundle like the UI font), not inlined; if it can't load, Babylon's own CDN fetch runs as a fallback. Area lights
  draw once it has loaded. The rectangle's edges are `width` along the node's X and `height` along its Y, in metres
  whatever the node's scale. Area lights past the tier's slots are never made; ones that had a slot stay, dark.
- **Point-light IES is deferred.** Babylon's light loop is unrolled per light index and point lights mostly live in
  the clustered container, so a per-light profile through a `lightAttenuation` point needs per-index samplers and a
  container path; not built. `iesProfile` shows for spot lights only; a spot light with a profile is kept out of the
  clustered container (its shader has no IES). Babylon's spot IES replaces the cone's edge and is rotationally
  symmetric (the profile is averaged around the axis). Using the file's candela with `unit: "candela"` waits for
  ADR 0686's `unit` field; the parsed profile carries `maxCandela` for it.
- **Soft shadows:** PCSS applies to directional and spot lights; point lights stay PCF (Babylon samples cube maps with
  Poisson discs). `shadowSoftness` picks PCF's kernel (below 0.15 low, up to 0.6 medium, above high; the default 0.3
  is the old medium) and scales PCSS's light size (0.3 = the light's physical size). `lightSize` defaults to 0.53°
  and `sourceRadius` to 0.05 m. Filter, kernel, biases and light size reach the shadow task every frame; Babylon's
  task forwards each change to its generator, so changing them recompiles lit materials but never rebuilds the graph.
- **Contact shadows:** four channels in all, the sun included (the sun first, then the nearest point, spot and area
  lights), as RGBA8 holds four, not the sun and four others. The mask is full resolution (one RGBA8 texture per camera), not half: a half-res mask read at
  full res would blur or block across depth edges. The pass marches the geometry pass's view depth in the camera's
  forward view space, 16 steps from a per-pixel offset (interleaved gradient noise), and a hit at a share f of the
  march leaves f² of the light (the shadow fades toward `contactShadowLength`); the thickness tolerance is
  `max(0.1, contactShadowLength) + 0.02 × depth` metres. The channel count (not which lights) is in the pass plan's
  key. The `lightShadow` point multiplies Babylon's per-light `shadow` (1 without a map) just before Babylon adds it
  to its totals and scales the light's diffuse, specular, clear coat and sheen, in WGSL and GLSL; it is found per light
  by the `aggShadow` line and the light index of the `SHADOWCSMDEBUG` block after it. A light's index in the shader is
  its place in the mesh's `lightSources`, so each draw writes the channel → index table (`hardBindForSubMesh`). The
  clustered container's lights have no index, so a point or spot Light with `contactShadows` on (where the tier has
  them) is a light of the scene's own, not clustered. Meshes that don't receive shadows don't take contact shadows,
  and a draw into a target of another size (a probe, a half-res pass) reads no mask.
- **Shadow bias by texel (2026-12-06).** Babylon gives a cascaded generator one normal bias in metres for every
  cascade. On Medium (a 1024 map, 2 cascades over 50 m) the far cascade's texels span about 8 cm, and 2 cm of normal
  bias left the sun-lit ground shadowing itself in diagonal bands (acne). TAA had hidden this on High. Each cascade
  now gets the Light's `shadowNormalBias` plus 1, 1.5 or 2 of its own texels (low, medium and high PCF kernel; PCSS
  as medium), set as that cascade renders (`render/babylon/cascadeBias.ts`, `cascadeNormalBias` in
  `render/lights/lightRules.ts`). Single maps (spot, a non-cascaded sun) keep the Light's bias. The contact-shadow
  march also takes a slope-scaled bias: the surface's own depth change over one texel, which grows with depth squared
  along the ray. A step reads its texel's centre, and on ground seen at a grazing angle that texel is much nearer, so
  a fixed bias let the ground shadow itself.

**Pure rules** (which lights get contact-shadow channels and area-light slots, unit conversion, IES parsing into a
renderer-neutral profile) live in `render/lights/`, unit-tested.

## Alternatives considered

- **Shadowed area lights** — need many-view shadow maps or ray tracing; HDRP itself caps them. Later.
- **Virtual shadow maps (Unreal)** — need GPU-driven page allocation; out of scope until ADR 0545's render scene.
- **Contact shadows only for the sun** — cheaper, but indoor scenes are lit by local lights.

## Consequences

**Positive**
- Soft studio and architectural lighting; real fixture profiles; grounded small objects.

**Negative / costs**
- PCSS costs several times PCF per pixel; gated by tier.
- One more pass and texture per camera with contact shadows; one LTC table (≈ 80 KB) in the engine bundle.

## Deprecates

The fixed bias in `frameGraph.ts`'s shadow task moves to light fields with the same defaults.

## Open questions

- Disc and tube area lights (Babylon has rectangles only).
- Shadow-map caching for static lights.

## References

- Heitz et al., "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines", 2016
- Fernando, "Percentage-Closer Soft Shadows", 2005; IES LM-63-2002
- Babylon `Lights/rectAreaLight`, `Lights/IES/iesLoader`, `Lights/Shadows/shadowGenerator` (`FILTER_PCSS`)
