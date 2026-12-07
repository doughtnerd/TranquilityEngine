# Tech demo build log ("Golden Hour Harbour")

What was built per milestone of [plan.md](plan.md), what was found, and the reasons for any gate raised. Newest first.

## M0 + M1: skeleton, asset pipeline, outdoor base (2026-12-07)

### Built
- `samples/techdemo/`: `project.json` (every first-party plugin on, `plugins.disabled: []`; the four default tiers written out in full plus **Cinematic** above Ultra, plan §3; `defaultTier` Ultra, `platformDefaults` desktop Cinematic / web Ultra / mobile High, `autoDetect` off), `sample.json`, `scenes/main.scene.json`.
- Tools, run by hand (none is part of the build):
  - `tools/prepare-assets.mjs`: downloads with plain curl (Poly Haven API, ambientCG API), decimates with meshoptimizer, compresses with `EXT_meshopt_compression` + `KHR_mesh_quantization`, re-encodes textures to WebP (`EXT_texture_webp`) with sharp, writes `.glb` + import sidecar (LOD levels, occluder), and regenerates the table in `LICENSES.md`. It writes the GLB itself (no gltf-transform, no gltfpack): meshoptimizer and sharp are already dependencies, so no new package and no ADR.
  - `tools/bay.mjs` (the bay's height function), `tools/terrain.mjs` (heightmap, splat, terrain asset, sea shore map), `tools/scene.mjs` (the M1 layout: writes the scene and the scan prefabs; a starting point, not to be re-run over hand edits).
- Scene (stations 1 and 10): terrain (1024 m, 513², four splat layers: ambientCG Ground054 sand, Grass004, Rock064 cliff rock, Ground037 moss; triplanar above 38°; `TerrainCollider`), the sea (`WaterSurface` 2048 m / 1024 verts, calm westerly swell, shore map), the golden-hour sky (sun 6° up due west, volumetric cumulus 1400–3600 m + flat cirrus, physical units), sun `Light` (lux, PCSS, contact shadows, cascades per tier), height + volumetric fog (jittered supersampled) with three `FogVolume` mist banks, sea cliffs (coastal_cliff_01/02) round both headlands, sea stacks, rock shelves, beach rocks, a copse of island_tree_01 on the north headland meadow; every scan is a prefab with `MeshRenderer` (occluder / occludee roles) + `LODGroup` (crossfade). Main camera: AgX, automatic exposure, bloom, AO, SSR, SSGI, vignette, DoF off; TAA, cascades and the rest from the tier. `techdemo.FreeFlyCamera` (WASD, Q/E, right-drag, Shift, wheel).

### Spike 1: is a far-away 2D sub-scene in the same World isolated? (read from the engine code)
**No, not fully.** Three things reach it; 3D lights don't.
- **3D lights: isolated.** 2D draws (sprites, tiles, 2D lines and decals) use an unlit PBR material (`render/babylon/layeredQuads.ts`); only `Light2D`s on their sorting layers light them.
- **Sky / skybox: leaks.** The Environment's skybox (with the procedural sky and volumetric clouds) is one Babylon mesh fitted to *every* camera before it draws (`BabylonRenderer` → `lighting.fit(camera)`, `environmentRig.ts`), render-texture cameras included. `Camera.backgroundColor` only sets the clear colour; the skybox still draws over it. The mini-scene needs a full-frame opaque backdrop to hide it.
- **Fog: leaks.** Distance fog, height fog and fog volumes are scene-wide and applied to sprites and tiles (`heightFog.ts` puts the plugin on every PBR material; `"fog": false` only reaches `MeshRenderer` draws through `materials.fogless`, never 2D draws). Volumetric fog does not leak: the froxel grid is per camera and only cameras with effects (the main one) get one; the render-texture camera falls back to analytic fog (`mycoVolInfo.x = 0`).
  - **"About 1 km below the seabed" (the plan's placement) is the worst place:** height fog grows as `e^(−falloff·(y − base))` below its base, so at y ≈ −1000 m the mini-scene would be fogged solid.
  - Placed high above the bay instead (height fog ≈ 0 there), only distance fog over the ortho camera's ~10–20 m remains: with this scene's exponential density 0.0006 that is about 1 %; linear fog with `near` beyond the camera's reach is 0.
- **2D lights: shared by sorting layer.** A global `Light2D` lights every sprite on its target layers in every camera; give the arcade its own sorting layer (and shadow layer).
- Also: keep the ortho camera's `far` short so it can't see the 3D world, and keep the mini-scene out of the main camera's view (high and far off; the main camera's `far` is 6000 m here).

**Recommendation:** the arcade can ship with the workaround (high placement, opaque backdrop, its own sorting layer), but a clean fix is engine work for M6: a camera culling/layer mask or a per-camera "no environment, no fog" option (the plan's camera-layer ADR), or the fog opt-out extended to 2D materials. Not built here.

### Asset budget (tripwire 60 MB)
After compression: models ≈ 15 MB (23 GLBs, LOD0 decimated: cliffs 120k triangles, rock shelves 50–90k, tree 87k, ships 60–70k, props ≤ 17k), terrain textures ≈ 2.8 MB, terrain + shore map ≈ 1.5 MB: **≈ 20 MB in all**. The raw downloads were ≈ 230 MB. The models decode through the importer headless (`techdemoSample.test.ts`).
- The 1k glTF of island_tree_01 ships the leaves' colour as JPG without alpha; the tool merges Poly Haven's separate `leaves_alpha` map into the WebP and draws the leaves alpha-tested (MASK) rather than blended. Decimating 1.6 M triangles to 87k uses meshoptimizer's `Prune`, which thins the canopy: check by eye.
- Prepared but not yet placed (later milestones): dutch_ship_medium, ship_pinnace, modular_wooden_pier and the props.
- Not used: the per-tier `parallaxSteps` / `sssSamples` fields of plan §3 (ADR 0691 hasn't added them; `parseGraphics` would report them as unknown). The golden-hour LUT (plan §3) is left for a later milestone.

### Engine gaps found (reported, not worked around in engine code)
1. **The shoreline bake ignores terrain.** "Bake shoreline" (`plugins/water/editor/shorelineBake.ts`) casts only against `MeshRenderer`s, so a bay made of `Terrain` bakes as open water. `tools/terrain.mjs` builds the shore map from the same height function with the engine's own `buildWaterDepthMap` instead; the Inspector will call it out of date (its hash isn't the editor's).
2. **2D sub-scene isolation** (spike 1 above): skybox and fog reach render-texture cameras; no camera mask.
3. **Fog opt-out doesn't reach 2D draws** (part of 2).
4. Terrain isn't an occluder (occlusion culling takes `MeshRenderer` occluders only), so the headlands' terrain doesn't hide what's behind it; the cliff scans (role `occluder`) do part of that job.
5. Tier `anisotropy` still not applied by the backend (known, plan §3).

### Not done in M1
- No colliders on the scans (the free-roam walker arrives in M3; a 120k-triangle `MeshCollider` per cliff would be costly; use the occluder/LOD level or simple shapes then).
- The sea is one 2048 m surface with a 512² shore map (4 m texels): surf near the beach is coarse. M3 (surf, wakes) may want a finer bay surface.
