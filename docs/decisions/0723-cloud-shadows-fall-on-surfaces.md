# 0723. Volumetric clouds' shadows fall on surfaces, not on the whole scene's sun

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** 0689 (its cloud shadow as one value dimming the sun)
- **Related:** 0688, 0689, 0713, 0720

## Context

Volumetric clouds (0689) draw a top-down shadow map, 512² over 16 km around the camera, then read back its centre
texels and dim the whole sun by them. The whole world brightened and darkened together as a cloud crossed the camera,
and no cloud shadow ever drifted across the ground. Unreal ("cloud shadow on surface") and HDRP project the cloud
shadow map onto every lit surface instead.

Checking that value against the map itself showed it was wrong on WebGPU as well: the camera's value was 0.20 where
the map's centre held 0.80. Babylon's WebGPU `readPixels` copies the GPU buffer's rows, padded to 256 bytes, into the
buffer it's given and only then packs them. The 4 × 4 read gave it a packed-size buffer (64 bytes), so it kept the first
row and its padding, and the average came out at a quarter. Every cloud-shadowed sun since 0689 was about four times
too dim on WebGPU, which is what "the old layer let nothing through" in the tech demo's build log was.

## Decision

- **A PBR material plugin, `MycoCloudShadowPlugin`** (`render/babylon/cloudShadowMaterial.ts`), compiles in while the
  sky's sun has a cloud shadow map and the mesh receives shadows. A fragment at world P reads the map at the ground point
  on its sun ray, G = P.xz − sun.xz · P.y / sun.y, and multiplies the sun's `shadow` at the `lightShadow` point (only
  the sun's light index, as contact shadows, 0688). Outside the map it takes the shadow at the camera.
- **The sky contributes the map with its sun** (`SunContribution.cloudShadow`: texture, centre, extent, the shadow at
  the camera). The light's intensity is no longer dimmed by the clouds; the lighting rig binds the map to the light the
  sky drives (`setCloudShadow`). Until the first read-back the sun is dimmed as before.
- **Readers without a surface take the shadow at the camera:** the analytic fog's light (`fogLight.ts`), and the main
  light colour that volumetric fog and graph materials' Main Light nodes read (`cloudShadowAtCamera`).
- **The read-back's buffer holds whole padded rows** (`max(256, READ·4) · READ` bytes, `BabylonClouds.ts`).

## Alternatives considered

- **Keep the camera value, fixed.** Correct brightness, but still the whole scene pulsing together, unlike either engine.
- **Sample the map in volumetric fog's froxels.** Unreal does; left for later, the camera value stands in.
- **A cookie on the directional light.** Babylon only projects textures from spot lights.

## Consequences

**Positive**
- Cloud shadows drift over terrain and buildings; sunlit and shaded patches sit side by side.
- The sun is as bright as the clouds actually let through on WebGPU.

**Negative / costs**
- One more texture in every lit opaque material while clouds are on (counted by the sampler budget, 0709).
- The ground is height 0 for the projection; terrain far above or below it shifts its cloud shadow slightly.

## Deprecates

0689's dimming of the sun light by the camera's cloud shadow, while a map is available.

## References

- `src/engine/render/babylon/cloudShadowMaterial.ts`, `sky/BabylonClouds.ts`, `sky/BabylonSky.ts`, `lighting.ts`,
  `fogLight.ts`; `src/engine/tests/cloudShadows.test.ts`
- Unreal Engine, Volumetric Cloud: "Cloud Shadow on Surface"; HDRP Volumetric Clouds shadows.
