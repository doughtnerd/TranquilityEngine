# 0719. Ambient occlusion darkens indirect light only, and a sun's single shadow map follows the camera

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Related:** 0051, 0053, 0110, 0686, 0688, 0718. Supersedes 0051's ambient occlusion as a post effect, and 0053's
  plain directional shadow map fixed to the light's node when a camera draws the view.

## Context

In the tech demo, buildings and stalls seemed to cast no shadow on the ground, and corners had no contact darkening.

- **Ambient occlusion** ran as Babylon's SSAO2 pipeline after TAA: it multiplied the finished image, sunlit and
  emissive pixels as much as shaded ones. At its strength it was all but invisible on sky-lit ground, and at a strength
  that showed it also darkened lit faces and world-space UI (the station plaques, ADR 0718).
- **The sun's plain shadow map** (tiers with one cascade: Low) covered a fixed `shadowArea` box around the light's node,
  250 m in the demo, in 512 texels: half a metre a texel. At a low sun the lit ground shadowed itself in diagonal bands,
  and small casters left no shadow.
- **The cascades' reach** at High was 80 m, while tour shots sit 50–70 m from what they frame, so their far shadows fell
  in the last, coarsest cascade or beyond it.

HDRP and Unreal apply screen-space AO to indirect lighting (ambient, sky and reflections), never to direct light. Unity
fits a single shadow cascade around the camera's view out to its shadow distance and snaps it to texels; URP sizes the
main light's map apart from the other lights'.

## Decision

1. **AO is a lighting input.** A camera with ambient occlusion runs SSAO and its two blur passes
   (`ambientOcclusionPass.ts`, on Babylon's `ThinSSAO2RenderingPipeline`, without its combine) after the geometry pass
   and before the render pass. Every lit PBR material carries a plugin (`ambientOcclusionMaterial.ts`) that multiplies
   its ambient colour and environment irradiance by the occlusion, and its environment specular by Lagarde's specular
   occlusion worked out from it. Direct light, emission and unlit materials are untouched. Blended materials compile
   without it (the occlusion is of the opaque depth). The plugin compiles in while some camera has the pass; a draw into
   a target of another size gets a white texture. The tier's `ambientOcclusion` and the effect's intensity, radius and
   quality mean what they did.
2. **A sun's single map follows the camera.** With a perspective camera and no cascades, a directional light's map is
   fitted to the bounding sphere of the camera's frustum out to the tier's `shadowDistance`, at most `shadowArea` wide,
   its centre snapped to whole texels across the light's view (`render/lights/shadowFit.ts`). Its depth reaches
   `shadowArea` / 2 (at least the box's width) toward and away from the light, so casters out of view still shadow.
   Without a perspective camera it covers the box around the node, as before.
3. **The sun's map is at least 1024 texels**, on every tier with shadows.
4. **A plain directional map's normal bias grows with its texel**, by the rule each cascade's does
   (`cascadeNormalBias`).
5. **The default tiers' shadow distances** go from 80 m to 120 m at High and from 120 m to 200 m at Ultra.

## Consequences

- AO shows where sky light is all a surface gets (under stalls, at wall feet, between barrels), and leaves sunlit faces
  and world canvases alone. It no longer darkens a scene lit only by direct lights at all.
- Turning AO on or off recompiles lit materials once (a define), as contact shadows do.
- The AO texture is read behind the frame graph's back by the render pass (named as a read), like the contact-shadow
  mask.
- A Low-tier sun's shadows are sharp near the camera and end at `shadowDistance`, where before they reached the whole
  `shadowArea` box at a coarse texel. A game that wanted the fixed box (a static 2.5D scene) gets the camera-fitted one
  whenever its view camera is perspective.
- `shadowArea` now also caps the camera-fitted box and sets how far toward the sun casters are gathered.
- Low draws a 1024 map for its sun where it drew 512: 3 MB more depth memory.
- Projects that set their own tiers keep their shadow distances.

## Alternatives considered

- **Keeping AO a post effect and raising its strength:** the darkening grows on lit faces and UI as much as in shade.
- **Babylon's PBR ambient occlusion texture slot:** per material and baked; it can't take a per-frame screen texture.
- **Cascades on Low:** costs a shadow pass per cascade on the weakest devices; one fitted map gives most of it.
- **A larger plain map over the whole `shadowArea`:** 4096 texels still leaves 6 cm texels at 250 m and four times the
  memory.
