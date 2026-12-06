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
