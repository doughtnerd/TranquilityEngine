# Render queue audit (2026-12-16)

This audit compares the engine as it is today with [ADR 0779](../decisions/0779-every-draw-belongs-to-one-render-queue-whose-rules-follow-godots-forward-plus.md),
whose rules come from Godot 4's Forward+. Line numbers are as of this date. Paths without a folder are in
`src/engine/render/babylon/`.

**Severity:**
- **High:** wrong output, or the missing piece that causes drift.
- **Medium:** inconsistent, or a feature the reference has.
- **Low:** a difference without visible errors today.

## Findings

| # | Sev. | Finding | Where | ADR 0779 rule | Fix |
|---|---|---|---|---|---|
| 1 | High | No single rule decides a draw's queue. About 30 call sites decide transparency themselves (list below). | below | §1 | `renderQueue.ts` plus `queues.ts`, call sites move to them, guard test |
| 2 | High | Particles with `renderOrder > 0` all get `alphaIndex = +Infinity`, so two positive orders sort by distance, not by order. | `layeredQuads.ts:102-106` | §5 | Render order becomes priority in the shared compare |
| 3 | High | Decals are blended boxes drawn in the transparent pass. In the split path that is after SSR, SSGI and the fog apply, so SSR doesn't reflect them. Multiply and additive decals are left out of fog on purpose (`decals.ts:404-407`), so additive decals glow through fog. | `scenePasses.ts:186-205`, `decals.ts:268-281` | §2 step 5; open question | Draw decals after the opaque pass, before the finishing passes. Later: decals as surface modifiers |
| 4 | Medium | Runtime colour alpha < 1 switches an explicitly opaque or cutout material to blending on the renderer-copy path, but only an `auto` material on the slot path. | `materialOverrides.ts:100` vs `:225` | §3 last bullet | Both use the slot rule |
| 5 | Medium | Every material source authors its surface differently (`auto/opaque/blend/mask`, `opaque/transparent` + `alphaClip`, no clip on shader assets, models `opaque/mask/blend`; hair ignores `alphaMode`). | `scene/material.ts:17`, `scene/shaderGraph.ts:39`, `scene/shaderAsset.ts:38`, `scene/models.ts:72`, `builtinMaterials.ts:58-60` | §3 | One surface description and a migration |
| 6 | Medium | 3D meshes have no render priority or sorting offset. 3D transparents keep `alphaIndex = MAX_VALUE`, sort only by bounding-sphere distance, and always draw after all 2D content. | `meshRenderer.ts:22-63`; Babylon `defaultTransparentSortCompare` | §3, §5 | `renderPriority`, `sortingOffset`, shared compare |
| 7 | Medium | No scene-colour copy and no transmissive queue, so glass can't refract and nothing can distort (deferred in ADR 0764). | `glass.ts:1-8`; ADR 0764 | §2 steps 7–8 | Copy before transmissive, only when one is visible |
| 8 | Medium | 3D materials blend with alpha only. Additive, premultiplied and multiply exist only for particles, decals and 2D quads. | `builtinMaterials.ts:110-123`, `graphMaterial.ts:614-616` | §3 `blend` | `blend` on every source |
| 9 | Medium | Transparent surfaces can't opt into a depth prepass. Babylon's `needDepthPrePass` is honoured by `replayedDraws.ts:277` but never set. | (none set) | §3 `depthPrepass` | `depthPrepass` draws into the geometry pass and the shadow maps |
| 10 | Low | The sky is in the opaque list in Babylon's material order, not last. With the shared prepass depth (ADR 0743) it is depth-culled anyway. Under MSAA or the overdraw view, where depth isn't shared, it overdraws. | `sky/BabylonSky.ts:100-112` | §2 step 4 | Sky last in the opaque queue |
| 11 | Low | Built-in `auto` ignores texture alpha. OBJ/FBX blending ignores texture alpha. | `builtinMaterials.ts:117`, `modelMaterials.ts:98-102` | §3 `auto` | Resolve `auto` from colour and texture alpha |
| 12 | Low | Double-sided transparent surfaces don't draw back faces before front faces (`separateCullingPass` unused). Godot doesn't either; HDRP offers it. | (none) | open question | Decide in a later record |

## To verify (couldn't be decided from the code)

These need a capture or a unit test through the module's interface:

- Whether distance fog (Babylon's per-material `FOG`) still applies while the volumetric fog apply runs, which would fog
  twice (`fog.ts:121-131`, `heightFog.ts:381-388`).
- Whether the LOD fade dither (`lodFade.ts`) discards in shadow maps.
- Whether a shader graph's `alphaClip` discards in shadow maps. Babylon's shadow shader doesn't run the graph's code;
  ADR 0760 covers built-ins and models (`cutout.ts:16`), but graphs clip in their own code (`graphMaterial.ts:229`).
- Whether water casts shadows in each mode.
- Whether `setAlphaMode`'s depth-write rule in the pinned Babylon 9.32.0 matches the `master` read for ADR 0779.

## Already as Godot does

- Blended surfaces write no depth (Babylon's `setAlphaMode`) and are not in the geometry pass (`hairMaterial.ts:411-413`,
  ADR 0395).
- Blended surfaces cast no shadows: Babylon's generator skips them, and `transparencyShadow` is never set
  (`scenePasses.ts:209-210`, ADR 0764).
- No SSAO, contact shadows, SSR or SSGI on blended surfaces (`ambientOcclusionMaterial.ts:128`,
  `contactShadowMaterial.ts:136`, ADR 0778).
- No velocity for blended surfaces; TAA's variance clip handles them (`taaShaders.ts:5-10`).
- The cutout test is the material's own in the geometry pass too, hashed under TAA (`geometryOnly.ts:2-4`,
  `cutout.ts:5-16`). Shadow maps test at the plain cutoff, which ADR 0779 keeps on purpose (cached cascades, ADR 0741).
- In the split path, transparent surfaces draw over the finished opaque image and read the froxel fog themselves
  (`scenePasses.ts:155-178`, `heightFog.ts:385`).

## Call sites that decide by transparency (move to `queues.ts`)

- `scenePasses.ts:203` (`blends`), `:161-162`, `:174-176`: the split passes' lists
- `ambientOcclusionMaterial.ts:128`: SSAO
- `contactShadowMaterial.ts:136`: contact shadows
- `heightFog.ts:385`, `:594`: height fog vs froxels
- `overdrawView.ts:94`, `:107`: the overdraw count
- `warmUp.ts:517`, `:675`: blended warm-up variants
- `meshBatches.ts:957`: GPU culling views
- `replayedDraws.ts:268-287`: transparent sort and the depth prepass replay
- `builtinMaterials.ts:113-122`, `:166-167`: built-in surface mapping
- `modelMaterials.ts:94-112`: model surfaces
- `materialOverrides.ts:100`, `:213`, `:225`: override rules
- `glass.ts:64`: glass
- `water.ts:592-594`, `:762-763`: water
- `hairMaterial.ts:411`, `:507`: hair
- `graphMaterial.ts:616`, `:711`: graphs
- `decals.ts:272-276`: decals
- `gpuParticles.ts:898-904`, `particleDraw.ts:166-167`, `materials2D.ts:187,193`: particles and 2D
- `uiWorldCanvas.ts:44`, `layeredQuads.ts:59-61`, `spriteGraphMaterial.ts:37-39`, `dynamicMeshes.ts:74`: forced blending
- `steadyMaterials.ts:145`, `drawStamps.ts:295-304`: replayed draw state
- `scriptMaterials.ts:111`: script resets
- `render/visibility/occlusion/occluders.ts:74,83`: occluders
- `src/engine/models/surfaces.ts:94-96`: import
- `src/plugins/meshes/editor/surfaceMaterial.ts:33,51-52`: editor conversion
- `src/plugins/lightmaps/editor/bake.ts:136,140`: lightmap baker
- `src/plugins/materials/editor/MaterialInspector.tsx:326,333`: the inspector's cutoff field

The material-mapping and draw-state sites (built-ins, models, graphs, decals, particles) stay where they are, because
they *set* a surface. They read the surface from the shared description (§3) instead of choosing a Babylon mode on their own.

## Features HDRP has that aren't built (outside ADR 0779)

- Planar reflections
- Light cookies
- Disc and tube area lights (rectangle only, ADR 0688)
- Lens flares
- Film grain
- Panini projection
- Dynamic resolution and upscaling (top tiers render native, ADR 0730)
- Per-material subsurface diffusion profiles
- Decals that write normal, smoothness and AO
- Back-then-front double-sided transparency

Ray tracing and HDRP's path tracer aren't reachable in the browser; the Rust lightmap baker (ADR 0690) covers baked
lighting.
