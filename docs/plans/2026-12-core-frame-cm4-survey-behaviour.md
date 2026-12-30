# CM4 survey: what today's engine does for lighting inputs

> **The coordinator's note (2026-12-30).** A read-only agent's survey, kept as the source of CM4's briefs; the briefs
> and the rulings made with them decide where it and they differ. Not re-read line by line. What it marks *(inf)* or
> *(UE)* is to be checked by the task that uses it.

**Status.** Read-only: nothing edited, built, tested, committed or rendered. Read at 8bfeda5fb; HEAD is now 1becbed55, which changes only two CM3 docs. Nothing here came from memory notes.

**Conventions.** Paths are under `src/engine/render/` unless noted. `B/` = `babylon/`. "BF" = Babylon-free. Tiers are L/M/H/U = Low/Medium/High/Ultra (`src/engine/core/graphics.ts:439-442`). *(inf)* = my inference. *(UE)* = my knowledge of Unreal, not checked in a source here.

**Checked by grep.** Outside `B/`, no non-test file imports `@babylonjs`, and only `createRenderSurface.ts` and `core/batchFeed.bench.ts` import `B/`. So `lights/`, `vsm/`, `gi/`, `manyLights/`, `distanceField/`, `clouds/`, `sky/`, `lightmaps/`, `probeVolume/` and `gpuKernels/` can all be used by the core.

**The main reuse facts**
- `vsm/`, `manyLights/`, `gi/` and `distanceField/` are raw WebGPU, take a device, and record into an encoder. They can be hosted as they are.
- The rest of the BF code is KSL (`shaderSource(...)`). It gives WGSL text plus a JavaScript twin.
- `B/` plugins already declare `slotContribution()` with the composer's slot names.
- The Rust slot table has the lighting slots (`native/render/crates/render-shader/src/slots.rs:91-103`, contexts `fill.rs:125-140`), but `placed.rs:91-98` marks them `later(…, UNTIL_LIGHTING)`.
- `core/frame/cannotDraw.ts` lists every key CM4 must clear.

---

## 1. D9′ light grid

**(a) Files**
- `B/clusteredLightCulling.ts` (499, Babylon-bound). It can already take the core's `LIGHTS` stage lists.
- BF: `manyLights/lightGrid.ts` (449), `gridMath.ts` (127), `layout.ts` (365), `lightTable.ts` (175).

**(b) Behaviour**
- Babylon's container: 64×64 tiles, 16 log slices, max range 16383 (`clusteredLightContainer.pure.js:184-194`). Slice = `log(z)·scale + bias`. A raster proxy per light fills a tile mask. Light data is 5 vec4 per light.
- Only unshadowed point and spot lights enter it. Excluded: any with a shadow map, IES profile, contact shadow, cookie or non-default `cullingMask` (`B/lighting.ts:1030`). Shadowed and contact-shadow lights do enter while many lights traces them.
- The compute grid in `manyLights/`: 32 px tiles × 32 exponential slices over a coarse 8×8×8 pass, with a capped index pool.

**(c) Consumed** in the light loop, so in `totals`.

**(d) WGSL.** `lightGrid.ts` and `GRID_MATH` carry nearly as they are. Babylon's loop does not. Its reach early-out (`B/babylonShaderFixes.ts:22-24`) must be kept.

**(e) Oracles.** `native/render/testdata/lights/lights.vectors.ts` (B9), `gridMath.test.ts`, `lightGrid.test.ts`, `clusteredLightCulling.test.ts`. Samples: techdemo, nightcity. **New fixture `lights3d`:** about 200 point and spot lights, some behind the camera, some with range 0.

**(f) Faults**
- Clustered lights cannot carry layers, IES, cookies or shadows; those fall into an 8-light loop (section 2).
- **Recommend:** one compute grid holding every local light, with flags per row, and all features read from the row, as Unreal does *(UE)*. Keep B9's lists as the CPU oracle for "which lights reach a cell", not as the runtime structure.

## 2. D9″ lighting rig

**(a) Files**
- Babylon: `B/lighting.ts` (1304), `cookieLights.ts` (275), `cookieAtlas.ts` (292), `areaLightShapes.ts` (210), `areaLightTables.ts` (99), `iesTextures.ts` (68), `layerMasks.ts`.
- BF, with exports:

| File (lines) | Exports |
|---|---|
| `sunLight.ts` (71) | `worldSun`, `towardLight`, `skyPlacedBySun`, `skyInWorld` |
| `exposure.ts` (164) | `lightIntensityScale`, `effectiveLightUnit` |
| `lights/lightRules.ts` (150) | `selectNearest`, `shadowFilterFor`, `cascadeNormalBias`, `pcssLightSizeUV`, `contactShadowChannels` |
| `lights/areaShapes.ts` (621) | `AREA_SHAPE_FUNCTIONS`, `ltcIntegrate`, `samplePoint` |
| `lights/cookies.ts` (191) | `COOKIE_PROJECTIONS`, `spotCookieUv`, `pointCookieUv`, `directionalCookieUv` |
| `lights/cookieRows.ts` (199) | `writeCookieRow`, `COOKIE_LOOKUP`, `AREA_COOKIE_LOOKUP` |
| `lights/cookieAtlas.ts` (185), `cookieTexels.ts` (391), `cookieCopy.ts` (239) | allocator; `cookieLevels`; `COOKIE_COPY` |
| `lights/ies.ts` (157), `iesAtlas.ts` (101) | `parseIes`, `sampleIes`, `iesSpotRow`; atlas rows |
| `studioRoom.ts` (25) | `studioRadiance` |
| `manyLights/lightEval.ts` (315) | one light at one point, as Babylon's PBR lights it |

**(b) Behaviour**
- **Sun:** the flagged light, else the brightest directional. The sky's contribution overrides its direction, colour and intensity.
- **No lights in the World:** ambient 0.35, a sun of 1 along normalize(-4,-10,6), and the studio room at 0.4.
- **Directional lights:** cascaded lights 1/1/2/4; the others use plain maps (≥1024).
- **Falloff** (glTF, `pbrDirectLightingFalloffFunctions.js`):
  - distance: `1/max(d²,ε) · sat(1 − (d²/r²)²)²`
  - cone: `sat(cd·scale + offset)²`; outer angle clamped to 1–179°, inner = angle × (1 − softness)
- **Area lights:** nearest 0/4/8/16; LTC tables from `B/ltc/areaLightsLTC.bin` (4096 texels × 8 half floats). Disc and tube replace the LTC integral at `areaLighting`.
- **Cookies:** atlas 1024/2048/2048/4096; at most 4/8/16/32 lights, directional first, then nearest. Border 4, longest side 512. Value is `rgb·a`, multiplying the light but not its shadow.
- **IES:** spot only; one row of 180 samples, 8-bit; candela × peak.
- **Layers:** `cullingMask` bit test per mesh.
- **`bakeMode: "baked"`** lights turn off while lightmaps are active (`lighting.ts:963`), and come back while GI runs.

**(c) Consumed:** cookies multiply each lobe at `lightShadow`; shapes at `areaLighting`; everything lands in `totals`.

**(d) WGSL.** All the KSL above carries as is. Tied to Babylon: the LTC rectangle evaluation and its Fresnel (LTC2) terms, and the unrolled `light{X}` uniforms.

**(e) Oracles.** `areaShapes.test.ts` (numeric integration), `cookies`, `cookieTexels`, `cookieCopy`, `ies`, `iesAtlas`, `lightRules`, `lightEval`, `lightCookies` tests; `worldSun` vectors in B9. Samples: nightcity (cookie, tube), techdemo (IES `lights/tavern_bar.ies`, area). `lightRows.ts` writes no area, cookie or IES rows and no default rig today. **New fixtures:** `lightrig3d` (area shapes, cookie of each kind, IES, layers, two suns) and `nolights3d` (default rig and studio).

**(f) Faults**
- **8-light limit** per material (`B/enginePbr.ts:25`; also `graphMaterial.ts:795`, `water.ts:695`). A ninth non-clustered light silently does nothing. Do not copy.
- **Ambient light is treated as direct light.** It is a `HemisphericLight` summed into `diffuseBase`, so SSAO never darkens it. Its engine-side `specular = 0` (`lighting.ts:1120`) has no effect: Babylon's only `computeSpecularLighting` call takes `diffuse{X}.rgb`, so ambient has a false highlight about +Y. `colour.wgsl:715-718` copies that. **Recommend** adding it to environment irradiance, with no lobe of its own.
- **Colours** are linearised with a 2.2 power; R131 says exact sRGB.
- **IES** is spot-only and averaged round the axis. Unreal allows point lights and full 2D profiles *(UE)*. Keep spot-only for parity; a wider use is a public change.

## 3. Receiving local shadow maps

**(a) Files.** Babylon: `B/localShadows.ts` (879), `shadowPasses.ts` (547), `cascadeBias.ts` (62), `cascadeCache.ts` (396), `cubeFaceCopy.ts` (91), `shadowBudget.ts` (115). BF: `lights/lightRules.ts`, `casterMotion.ts` (57), `cachedCascade.ts` (152), `shadowFit.ts` (76). The core already draws the maps (C7a, C20: `native/render/shaders/local_caster.wgsl`, `render-core/src/casters/local.rs`).

**(b) Behaviour**
- Map per light, no atlas. Spot: max(256, size/2); point: max(256, size/4) per face; size 512/1024/2048/4096.
- Depth range is 0.05 m to the light's range.
- **Spot:** PCF, or PCSS where the tier has soft shadows (H, U). Kernel by softness: <0.15 low, ≤0.6 medium, else high.
- **Point:** a half-float cube of distances with **4 Poisson taps**, no hardware compare. `pcss` is ignored for points (`shadowFilterFor`).
- Cache per face: static casters kept, movers over a restored copy, 30 settle frames.
- `shadowBias` 0.0005 (normalised depth), `shadowNormalBias` 0.02 m. Only directional maps get the extra texel-sized normal bias (`cascadeNormalBias`).

**(c) Consumed** as `light.shadow` before the `lightShadow` slot.

**(d) WGSL.** `csm_pcf1/3/5` and `csm_pcss` in `colour.wgsl` can serve a spot. Babylon's cube Poisson should not be carried.

**(e) Oracles.** `testdata/casters/local.vectors` covers drawing only; `lightRules.test.ts`, `babylonLocalShadows.test.ts`. **New fixture `localshadows3d`:** a point light with casters in several faces, a spot, a mover, a wall near the range's end.

**(f) Faults**
- Four taps on a cube give banded edges and no penumbra.
- Depth bias is a constant in normalised depth, so its size in metres grows with range (same root as S9).
- `shadowBudget.ts` drops the farthest lights' shadows to fit 16 textures. An atlas removes the need.
- Shader-animated casters (wind) hold still in local maps, except instances of a batch.
- R107 already lists point-face and first-load faults as "not the reference".
- **Recommend:** a depth32 atlas with six 2D faces per point light, PCF/PCSS through the same functions as spots, bias in world units scaled by texel and distance.
- C22's `(d − near)/(far − near)` should give way to standard projected depth. The caster pass must change with it.

## 4. D13 environment, probes, planar

**(a) Files**
- Babylon: `B/environmentRig.ts` (247), `studioCube.ts` (72), `probes.ts` (595), `probeCapture.ts` (319), `probeBlend.ts` (168), `probeCopies.ts` (163), `planarReflections.ts` (1297), `planarReceiver.ts` (280), `probeVolumes.ts` (456), `probeVolumePlugin.ts` (338).
- BF: `probeBoxes.ts` (63: `pickProbe`, `blendProbes`, `PROBE_RESOLUTION`), `planarReflection.ts` (372: `mirrorMatrix`, `obliqueProjectionFor`, `rankProbes`, `planarViewSize`…), `planarSample.ts` (197: `packPlanarProbe`, `PLANAR_SAMPLE_KSL`), `probeVolume/*` (717), `worldSky.ts` (29).

**(b) Behaviour**
- **Formats** (`environmentKind`): hdr, exr, png/jpg, env/dds, `.cubemap.json`, `.sky.json`. **There is no KTX2 environment today.**
- **Equirect to cube:** CPU, 256² per face, nearest texel, supersample off (`environmentRig.ts:209-212`).
- **Prefilter:** RGBA16F, GGX importance sampling, 4096 samples (faces and probe bakes 1024, sky and studio 256); lod = `log2(size·alphaG)·0.8`.
- **Diffuse:** L2 SH from a GPU readback, texels clamped at 4096 (sky bakes unclamped).
- **Intensity** × map (or 0.4 for the studio). Rotation about Y is `−rotation`. The skybox draws last in the opaque pass with its own intensity and blur, dimmed by `skyFog`.
- **Probes:** 0/128/256/512 per face; three capture frames; `everyFrame` probes take turns, one a frame. The probe is chosen **per mesh by its bounds centre**, smallest box first. Blend weight is rounded to 1/8.
- **Planar:** views 0/1/2/4 at scale .25/.25/.5/.75; RGBA16F atlas with box mips; up to 8 receiver records × 10 vec4; edge fade 0.05; 4 taps. Coplanar probes share a view.
- **Probe volumes:** L1 SH in one RGBA16F 3D texture `3nx×ny×nz` each, up to 4, smallest first.

**(c) Consumed.** `irradiance` slot: SH, or probe volume, or lightmap, or GI (exclusive). `probeReflection` slot: environment or probe → probe blend → planar over it → probe-volume darkening where GI's gather is absent.

**(d) WGSL.** `PLANAR_SAMPLE_KSL` as is. Box projection, SH evaluation, prefilter and cube copy are Babylon's and must be written.

**(e) Oracles.** `planarReflection`, `planarSample`, `probeVolume`, `normalisation` tests; `blendProbes` in B9; `studioRadiance` is analytic. No sample has a `.hdr` or `.exr`. Samples: techdemo (`main.probes/*.env`, `probes.lpv`), nightcity (planar). **New fixtures:** `environment3d` (small committed HDR and EXR, metal/rough sphere grid, rotated), `probes3d` (two overlapping boxes, box projection), `planar3d`.

**(f) Faults**
- **Runtime captures are not prefiltered:** `CubeCopier.copy` box-filters mips; only `bake` runs the GGX filter. Rough reflections from live probes are wrong. Unreal filters captures *(UE)*.
- Nearest-texel equirect drops small bright sources from large maps.
- Per-mesh probe choice makes long walls pop; diffuse SH never blends (`probeBlend.ts` header); a probe never fades to the sky.
- Diffuse arrives frames late through readback.
- **Recommend:** GPU equirect with area filtering; GPU prefilter for every cube; SH by compute; per-pixel probe choice from the light grid with continuous weights, blending diffuse too. Keep `ENV_SIZE` 256 as the minimum.

## 5. D11c SSAO and contact shadows

**(a) Files.** `B/ambientOcclusionPass.ts` (218), `ambientOcclusionMaterial.ts` (176), `contactShadowPass.ts` (124), `contactShadowMaterial.ts` (233). BF: `lights/contactShadowMarch.ts` (222: `CONTACT_SHADOW_SHADER`, `packContactShadowView`), `postEffects.ts:444` (`AO_SETTINGS`).

**(b) Behaviour**
- **SSAO:** off/off/medium/high = –/–/16/32 samples, always half resolution, RGBA16F, three passes (SSAO2, blur X, blur Y), no history. Default radius 1, intensity 2. Reads view depth and the **decal-patched** normal.
- **Contact:** L off, M/H/U on. 16 steps; mask RGBA8, full size; four channels (sun first, then nearest). Bias `0.0005 + 0.002z + slope·grow²`, thickness `max(0.1, len) + 0.02z`, a hit returns `f²`.

**(c) Consumed**
- AO at `finalDiffuse`: multiplies `finalAmbient`, `finalIrradiance`, and radiance through `mycoSpecularOcclusion` (`ambientOcclusionMaterial.ts:85-99`). Not direct light; clear-coat radiance is not occluded *(inf)*.
- Contact multiplies `light.shadow` at `lightShadow`. Both are opaque-only.

**(d) WGSL.** Contact march: carry as is. SSAO2 is Babylon's: rewrite.

**(e) Oracles.** `contactShadowMarch.test.ts` (JavaScript twin), `contactShadows.test.ts`; `ambientOcclusionPass.test.ts` checks wiring, not values. Sample: techdemo. **New fixture `occlusion3d`:** crease, thin post, grazing floor.

**(f) Recommend** GTAO with bent-normal-free horizon search, spatial and temporal filter, at the same half-resolution or better *(UE uses GTAO)*. AO cannot be compared pixel by pixel with Babylon's: check it against a ray-marched reference on the fixture.

## 6. D12a froxel volumetric fog

**(a) Files.** `B/volumetricFog.ts` (1099), `froxelPasses.ts` (881), `froxelLookup.ts` (98), `fogMedia.ts` (201), `particleFog.ts` (334), `manyLightsFroxel.ts` (48). BF: `volumetricGrid.ts` (438: `froxelGridFor`, `froxelViewGrid`, `sliceDepth`, `sliceOf`, `cellJitter`, `slicePoints`, `binSpheres`…), `manyLights/volume.ts` (557). The KSL text in `froxelPasses.ts` and `froxelLookup.ts` is neutral but sits under `B/`: **move it out first**.

**(b) Behaviour**
- off / 16 px·64 slices / 12·96 / 8·128.
- Slice depth `start + (2^(w/32) − 1)/B`.
- RGBA16F 2D **atlas** of slices, plus an RGBA8 cell mask for GPU particles.
- Passes: cells → media and lighting → temporal (0.9 history, clamped to 6 neighbours) → scan of ⌈log₂Z⌉ passes (or a compute integrate) → apply.
- Media: height fog, up to 8 volumes, up to 4 fog graphs, spheres.
- Light: sun × Henyey-Greenstein × shadow (cascades or VSM) × cloud shadow; up to 8 local lights, or many-lights samples; ambient from probe volumes.

**(c) Consumed.** Opaque: a full-screen apply after SSGI/SSR, `colour·T + S`. Transparents read the atlas in their own shader at `beforeOutput`.

**(d) WGSL.** Nearly all carries. Tied: shadow and probe sampler declarations, the uniform wrapper.

**(e) Oracles.** `testdata/lights/fog.vectors.ts`, `volumetricGrid.test.ts`, `volumetricFog.test.ts`, `manyLights/volume.test.ts`. Samples: pirates, techdemo. **New fixture `volumetric3d`:** sun shafts, one spot, one volume.

**(f) Faults**
- Local lights in the 8-light path cast **no shadow** in fog (`mycoVolLocalLights`, `froxelPasses.ts:484`).
- **Recommend** true 3D storage textures (the atlas exists for WebGL2), all lights from the grid, and shadows for them.

## 7. D12b height fog, volumes, indoor, clouds, sky

**(a) Files.** `B/fog.ts` (394), `heightFog.ts` (723), `fogLight.ts` (78), `sky/BabylonSky.ts` (650), `sky/BabylonClouds.ts` (441), `cloudShadowMaterial.ts` (196). BF: `fogVolumes.ts` (81), `indoorFog.ts` (52), `sky/skySource.ts` (333: `SKY`), `skyUniforms.ts` (172: `packSkyUniforms`, `SKY_QUALITY`), `skyFog.ts` (39), `cpuSky.ts` (30), `clouds/cloudShader.ts` (416: `CLOUD_KERNELS`), `cloudFrame.ts` (273), `src/engine/sky/skyMath.ts` (`SkyBakeScheduler`). The core has `core/plugins/cloudShadow.ts`.

**(b) Behaviour**
- **Distance fog:** Babylon's own block, linear or exp². Density is divided by √2.2 to undo Babylon's 2.2 power on the factor (`fog.ts`, ADR 0708).
- **Height fog:** `1 − exp(−density(eye)·dist·(1 − e^(−f·Δy))/(f·Δy))`, plus a sun lobe when lit (`heightFog.ts:178-208`). Volumes are a closed-form cubic integral, 8 at most (4 on low particle quality). Order: distance → height → volumes.
- **Indoor:** scales density by `1 − weight·(1 − factor)` for the camera; skipped while volumetric runs.
- **Clouds:** off/48/64/96 steps, half size each way, RGBA16F, history blend 0.12. Noise atlases RGBA8. Shadow map 512² RGBA8 over 16 km, every 8 frames.
- **Sky bake:** `bakeSize` 128 by default, capped 64/128/512 by shader level; at most every 0.5 s, or each 0.25 h of the sky's clock.

**(c) Consumed.** Fog is applied **in the colour pass** at the end of each surface's shader, except that volumetric fog moves height fog and volumes to the apply pass. Distance fog stays in the colour pass even then, so it lands under the froxel fog. Clouds are composited inside the sky by direction.

**(d) WGSL.** Sky, clouds, height fog, volumes: carry as is. `heightFog.ts`'s KSL must also move out of `B/`.

**(e) Oracles.** `clouds`, `skyFog`, `sky`, `skyAtmosphere`, `heightFog`, `fogVolumes`, `indoorFog` tests, all twins; `cpuSky` for the bake. Samples: playground3d, pirates, nightcity, techdemo. **New fixtures:** `fog3d` (each mode, volume, indoor), `sky3d` (sky, clouds, baked environment).

**(f) Faults**
- Clouds assume nothing is inside the shell.
- `HEIGHT_FOG` clamps `p.y − base` at 0 for density at the eye, but the integral's `k` does not, so a ray crossing below the base is inexact *(inf)*.
- **Recommend** one fog pass over opaque for all fog, so fog is applied once, after AO, GI and SSR, as Unreal does *(UE)*.

## 8. D15a DBuffer decals

**(a) Files.** `B/decalBuffer.ts` (449), `decalSurface.ts` (187), `decals.ts` (868). BF: `decals.ts` (152: `DBUFFER_LAYOUT`), `decalPacking.ts` (208: `DBUFFER_SOURCE`, `packDBuffer`, `unpackDBuffer`), `geometryFlags.ts` (32).

**(b) Behaviour.** After the geometry pass, boxes draw into db0 (`rgba8unorm-srgb`) and db1–db3 (`rgba8unorm`), blend one / 1−srcA, db3 multiply. A resolve packs them into one `rgba32uint` and **patches the geometry pass's normal, reflectivity and albedo**. Kept 120 frames after the last decal. Additive decals are a separate blended pass (F23).

**(c) Consumed before lighting.** `albedo·tint·w₀ + A`; `normalize(N·w₁ + Nd)`; `(metallic, AO, roughness)·w₂ + Md`. SSAO, GI, many lights and reflections all see the decal.

**(d) WGSL.** Pack and unpack carry as is; the box projection lives in the Babylon plugin.

**(e) Oracles.** `decalPacking.test.ts`, `decals.test.ts`, `dbufferDecals.test.ts`. I found no sample scene that stores a Decal component by that name. **New fixture `decals3d`:** alpha, multiply, normal-only and stacked decals, one non-receiver.

**(f) Recommend.** If the core's colour pass reads a G-buffer, patching it is enough and the packed texture is unnecessary. If it re-evaluates materials, keep the packed texel.

## 9. D8b virtual shadow maps

**(a) Files.** All BF in `vsm/`: `raster` 963, `project` 862, `layout` 579, `pageMath` 555, `shadows` 554, `manage` 443, `index` 400, `maps` 389, `locals` 382, `receiver` 345, `cull` 343, `rules` 340, `pageDraws` 304, `casters` 295, `clusterPairs` 258, `marking` 237. Rules: `lights/virtualShadowRules.ts` (293). Babylon side: `virtualShadowTask` 858, `Casters` 1162, `Material` 298, `PageDraws` 202, `Clusters` 186.

**(b) Tier table** (M/H/U; off on L)

| | M | H | U |
|---|---|---|---|
| static / composite pages | 256 / 128 | 1024 / 256 | 2048 / 512 |
| sun and local LOD bias | 1 | 0 | 0 |
| pages a frame | 64 | 256 | 512 |
| sun rays × steps | 2×4 | 4×6 | 8×8 |
| local rays × steps | 1×4 | 2×4 | 4×6 |

- 128² texel pages, 128 pages a side, sun levels 2–15, 16 local slots, mark stride 2.
- Order: frame start → invalidate → coarse pages → mark (pixels, froxels) → allocate and list → cull → raster (two `depth32float` pools) → min/max → project.
- Masks: `rgba8unorm` for the sun, `rg32uint` (4 bits a slot) for local lights.
- PCF 3×3 bilinear; SMRT with an adaptive ray count.
- Bias: normal × (**0.5 texel** + `shadowNormalBias`), then one texel of depth (`project.ts:142, 369, 347`).

**(c) Consumed** at `lightShadow`: mask for opaque, forward lookup (`receiver.ts`) for blended draws.

**(d) WGSL.** All of it carries. The core must supply a caster feed (D8b″) and drop the Babylon page-draw path for its own vertex kinds.

**(e) Oracles.** 14 `vsm/*.test.ts` files, `virtualShadowRules.test.ts`. Fixtures `clusters3d`, `clustershadows3d`, `shadows3d`, `terrain3d` at High; **new:** `localshadows3d` as above.

**(f) K78, a lead and not a finding.** The caster cut is made to about one *footprint* of error (`clusterPairs.ts:87-91`; `clusterPixelError` is 1.5/1/1 on M/H/U), and `vsmSunLevel` floors, so a level's texel is between half and one footprint. Caster error can therefore reach about two texels, while the receiver moves only half a texel plus 0.02 m and one texel of depth. The camera's own cluster cut is a different one. A ridge lit at 38° would then shadow itself. Cascades add a full kernel-sized texel bias. **Test:** `clusters3d` at High with `clusterPixelError` 0.25; if the dark area shrinks, this is it. The fix would be error measured against the page's texel, not a bigger bias.

## 10. D8c″ GI, many lights, distance field, traced reflections

**(a) Files.** All BF: `gi/` (6283), `manyLights/` (6624), `distanceField/` (4290), `lights/manyLightRules.ts` (123). Babylon feeds: `manyLightsTask` 696, `distanceFieldFeed` 619, `manyLightsMaterial` 457, `giMaterialFeed` 451, `giTask` 421, `giWorldTask` 338, `giMaterial` 238, `manyLightsFeed` 227, `giLightFeed` 116.

**(b) Tiers.** `globalIllumination` off/low/medium/high; `manyLights` and `tracedReflections` off/off/medium/high.
- **Field:** 4 clipmaps of 128/192/256³ `r8unorm` (needs `texture-formats-tier1`), atlas 32/64/96 MB.
- **World probes:** 24×12×24, 32×16×32, 32×16×32 a clipmap; 1024/2048/4096 a frame; 32/32/64 rays.
- **Gather** (medium, high): half or all of 64 directions, 16/32 screen steps, 4 m of field. History up to 16 frames.
- **Reflections:** quarter or full rays, roughness ≤ 0.4, 60 m.
- **Many lights:** one sample pixel per 2×2; 4 samples; 16/24 screen steps; needs `taa` and WebGPU.
- Outputs: `rgba16float`. GI on turns lightmaps and baked volumes off; medium and up replace SSGI; traced reflections replace SSR.

**(c) Consumed.** GI diffuse replaces `irradiance`; GI specular replaces `probeReflection` and the clear-coat radiance, each divided by the environment intensity Babylon multiplies back. Many lights adds to `totals` at `lightTotals`, replacing the clustered loop; materials with extra lobes keep the loop and take a shadow ratio instead.

**(d) WGSL.** All of it carries. The feeds must be rewritten on the core's rows.

**(e) Oracles.** Tests in all three folders, `reference.ts` and `energy.ts` for many lights, `traceMath.ts` for the field. **New fixture `gi3d`:** a coloured box room with one emissive and 30 lights.

**(f) Known gaps (ADR 0821).** 37 is open: world probes are traced in a dense rotation; Unreal traces only where screen probes ask. 14 is partly open: specular after a cut without traced reflections. 5 is closed: compile by plan, not by data ready; keep that. **Recommend** hosting the modules unchanged in CM4 and leaving gap 37 to its own task.

## 11. F24 depth write-back

- **Files:** `B/geometryPasses.ts` (364), `sceneDepthRegistry.ts` (214); no BF part.
- **Behaviour:** view depth is linear metres, R32F where filterable, else R16F, cleared to far. Kept-out surfaces (water) are drawn into it after a copy named `depthBehind` is taken in the same format.
- **Readers of the written depth:** AO, DoF, contact shadows, VSM marking, fog apply. **Reader of the copy:** water's contact foam only (`water.ts:391`).
- **Fixture:** `writeback3d`: a transparent-queue sheet with an object through it. Sample: pirates.
- **Recommend:** the same two textures, made only when a write-back surface exists.

## 12. Lightmaps

- **Files:** `B/lightmapPlugin.ts` (422). BF: `lightmaps/rgbd.ts` (70), `directional.ts` (67), `format.ts` (157), `worldLightmaps.ts` (492).
- **Decode:** `E = rgb^2.2 / max(a, 1/255) · scale`. Directional: `E·(dot(n,d)·0.5 + 0.5)/max(w, 1e-4)`. Level 0; no mips. UV2 × scale-offset per instance; terrain uses its heightmap UV and one rect.
- **Consumed** at `irradiance`: replaces environment and probe-volume diffuse. Realtime and `mixed` lights add on top; specular is untouched.
- **Oracles:** `lightmaps.test.ts`, `lightmapShader.test.ts`, `decodeRGBD`, `shadeDirectional`. Fixture `lightmap3d` exists; add a directional atlas and a `baked` light to it.
- **The 2.2 power here is the file's encoding, not a colour error:** keep it despite R131.
- **Fault:** no mips, so distant lightmaps shimmer.

---

## Order of terms in the final lit colour today
1. Surface: material, then DBuffer mix (albedo, normal, metallic/AO/roughness).
2. Per light: attenuation, cone, IES; LTC for area lights.
3. × cookie, per lobe.
4. × shadow: map or VSM, × contact, × cloud (sun only).
5. Sum into `diffuseBase`, `specularBase`. The ambient light is here.
6. `lightTotals`: + many lights.
7. Irradiance: SH, or probe volume, or lightmap, or GI.
8. Radiance: environment or probe → blend → planar; or GI specular → planar.
9. × energy conservation, albedo, environment BRDF, material AO, intensity.
10. × SSAO on irradiance and ambient; × specular occlusion on radiance.
11. Sum: irradiance + direct specular + sheen + coat + radiance + refraction + ambient + direct diffuse.
12. + emissive.
13. Distance fog; `max(0)`.
14. Height fog, then volumes (skipped for opaque under volumetric).
15. Output clamp 65000.
16. After the pass: additive decals → subsurface → SSGI → SSR → volumetric apply → scene colour copy → transparents (they fog themselves).

## Textures the lit material samples

| Name | Dim | Format | Sampler |
|---|---|---|---|
| `environmentBrdf` | 2D | not read | linear *(inf)* |
| `reflectionSampler` (environment/probe) | cube, mips | RGBA16F (`.env`: its own) | trilinear |
| `mycoBlendSampler` | cube, mips | RGBA16F | trilinear |
| `mycoPlanarAtlas` | 2D, mips | RGBA16F | trilinear, clamp *(inf)* |
| `shadowTexture{X}` cascades | 2D array | depth32F *(inf)* | compare; + plain for PCSS |
| `shadowTexture{X}` spot / plain | 2D | depth32F *(inf)* | compare; + plain |
| `shadowTexture{X}` point | cube | R16F *(inf: "half float")* | filtered |
| `mycoContactMask` | 2D | RGBA8 | load |
| VSM sun mask / local mask | 2D | RGBA8 / RG32Uint | load |
| VSM static and composite pools (blended) | 2D | depth32F | load |
| cloud shadow map | 2D | RGBA8 | linear *(inf)* |
| `mycoCookieAtlas` | 2D, mips | RGBA8 sRGB | trilinear, clamp |
| IES profile | 2D, 180×1 | R8 | bilinear |
| LTC1, LTC2 | 2D, 64² | RGBA16F | bilinear |
| clustered light data / tile mask | 2D / buffer | RGBA32F *(inf)* | load |
| many-lights diffuse, specular | 2D | RGBA16F | load |
| GI diffuse, specular | 2D | RGBA16F | load |
| probe volumes ×4 | 3D | RGBA16F | bilinear |
| lightmap, direction | 2D | RGBA8, linear | linear *(inf)* |
| SSAO | 2D, half size | RGBA16F | linear |
| `mycoDecalDBuffer` | 2D | RGBA32Uint | load |
| `mycoVolumetricFog` (blended) | 2D atlas | RGBA16F | bilinear |

## Questions to rule on
1. **Is Babylon the reference for lighting inputs?** Recommend: only for the light formulas, LTC, cookies, IES, fog, sky, clouds, lightmaps, VSM and GI. Not for point-light filtering, live probe prefiltering, equirect sampling, AO, the 8-light limit or the ambient lobe. Add these to R107's list.
2. **Ambient light: direct or indirect?** Recommend indirect, no lobe, darkened by AO. It changes the look of every existing fixture (they all have an ambient light), so make it one commit that updates them together.
3. **One light grid for all features?** Recommend yes, compute; B9 lists stay as an oracle.
4. **Local shadows: atlas or a map per light?** Recommend an atlas with 2D faces and projected depth; decide C22's constants with it.
5. **S9, shadow bias.** Recommend world-unit bias scaled by texel and range for cascades and local maps together.
6. **Fog in the colour pass or after?** Recommend one pass after SSR for opaque; transparents keep reading it themselves.
7. **Probe choice per pixel?** Recommend yes. No public field changes, but results differ from Babylon at box edges.
8. **KTX2 environments:** the design names them, today has none. A new accepted file type is a public change: recommend a decision record or leaving it out of CM4.
9. **K78:** recommend the one-setting test above before D8b‴ starts.
10. **Where shared KSL moves:** `froxelPasses`, `froxelLookup`, `heightFog` out of `B/`. Recommend a first, behaviour-neutral task, so D12a and D12b don't collide on it.
11. **Baked lights under GI:** they come back live. Recommend keeping it.
12. **R121 lightmap rect precision:** unmeasured; keep it as CM4's task.

## Not determined
- K78's cause (a lead only); no GPU run was made.
- The exact formats marked *(inf)* in the table.
- `B/localShadows.ts` beyond about line 480, and the bodies of the VSM, GI, many-lights and field kernels: I read headers, tier tables and the bias code.
- Babylon's rectangle LTC and PCSS constants line by line.
- Whether Unreal's current source matches the points marked *(UE)*.
- Fixture coverage was judged from fixture names and `clusters3d.mjs`, not by opening each one.
- The Rust side, beyond the slot tables and `colour.wgsl`.
