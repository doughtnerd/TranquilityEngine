# Render program: from HDRP parity to Unreal-class rendering (2026-12)

Owner's brief (2026-12-16): "Build it all. Don't stop until everything that possibly can be built is complete, well
architected, highly performant, and rivals unreal. If it's useful to reference Godot source code, do so. I trust you to
make decisions necessary to achieve our goals." The success measure the owner named: a game like Cyberpunk 2077 running
at its High setting.

**Standing rules for this program:**
- Every rendering ADR cites its reference: a Godot file and lines, Unreal or HDRP docs, or a paper (ADR 0779 §6).
- The coordinator accepts records and makes calls in line with the brief, and logs each one in
  [the decision log](2026-12-render-program-decisions.md).
- Workers follow [the ground rules](2026-12-render-program-ground-rules.md).
- Progress is recorded in [the build log](2026-12-render-program-log.md).

## Platform limits that shape the program

These are real limits, not tripwires: the engine renders through WebGPU and WebGL2 in a browser or a Tauri webview.
- **No hardware ray tracing in WebGPU.** Unreal's hardware Lumen and RT shadows are out of reach. Tracing runs in compute
  against distance fields, screen space or software BVHs.
- **No 64-bit atomics in core WebGPU.** The 2026-11 spec draft adds an optional `atomic-vec2u-min-max` feature
  (64-bit min/max on storage buffers), but adapters expose it unevenly. A Nanite-style visibility buffer therefore
  needs depth and id in 32 bits, or a depth pass then an id pass; ADR 0781 draws forward bins instead.
- **No mesh shaders.** Cluster culling writes indirect draw arguments from compute.
- **No multi-draw indirect in core WebGPU** (Chrome has one behind a flag since Chrome 131). Use one indirect draw per batch, and
  merge geometry into shared buffers so batches are few.
- **One main thread for script and scene sync** (rendering has its own thread, ADR 0754).

## Milestones

Each milestone starts with a record (or set of records) written against its reference, then waves. Order is by what
unblocks quality and frame time the most.

| M | What | Reference | Records |
|---|---|---|---|
| M1 | Render queues: one queue module, one surface description, sorting, priority, decals before finishing, sky last, transmissive queue with scene-colour copy and refraction, transparent depth prepass, 3D blend modes | Godot Forward+ | 0779 |
| M2 | Performance foundation: temporal upscaling (TSR-class) and dynamic resolution; a "night city" benchmark sample with frame-time gates | Unreal TSR docs, FSR 2 (MIT) | new |
| M3 | GPU-driven geometry: cluster (meshlet) culling, two-phase HZB occlusion, cluster LOD (Nanite-lite), indirect draws, merged geometry buffers | Nanite talks (Karis 2021), meshoptimizer (MIT), Bevy meshlets | new |
| M4 | Virtual shadow maps: paged shadow atlas for the sun and local lights, cached pages | Unreal VSM docs, Bevy | new |
| M5 | Many lights: stochastic light sampling with traced shadows (MegaLights-class), ReSTIR-style reuse and denoise | MegaLights talk (2025), ReSTIR papers | new |
| M6 | Dynamic GI and reflections: global distance field, surface cache or radiance cascades, screen probes (software-Lumen-class) | Lumen talks (Wright 2022), Godot SDFGI (MIT) | new |
| M7 | HDRP gaps: planar reflections, light cookies, disc and tube area lights, lens flares, film grain, Panini projection, diffusion profiles, decals as surface modifiers (DBuffer-class) | HDRP docs, Godot decals | new |
| M8 | World scale: streaming cells, HLOD, large-world precision, crowd animation on the GPU | Unreal World Partition docs | new |

M1 is fully planned below; later milestones are planned when they start, from their records.

## M1: render queues (ADR 0779)

**Contracts (committed before wave 1):** `src/engine/render/renderQueue.ts` (queues, `takesPart`, `compareBlended`,
`Surface`) and `src/engine/render/babylon/queues.ts` (`stampSurface`, `surfaceOfMaterial`).

**Wave 1** (parallel):
- **T1: queue decisions and sorting.** Leave nothing deciding by transparency outside `babylon/queues.ts`.
  - Fill `queues.ts`: queue and `takesPart` per draw, cached per material.
  - Move the decision call sites (audit list) to it: `scenePasses.ts`, `ambientOcclusionMaterial.ts`,
    `contactShadowMaterial.ts`, `heightFog.ts`, `overdrawView.ts`, `warmUp.ts`, `meshBatches.ts`, `replayedDraws.ts`,
    `hairMaterial.ts:411`, `visibility/occlusion/occluders.ts`, `plugins/lightmaps/editor/bake.ts`.
  - Install the shared blended compare (`scene.setRenderingOrder`), with priority and `MeshRenderer.sortingOffset`.
  - Particles' `renderOrder` becomes priority (`layeredQuads.ts` `placeParticles`).
  - Guard test.
- **T2: one surface description.**
  - Material, graph, shader-asset and model settings gain `cutout`, `blend`, `depthPrepass` and `renderPriority`;
    `mask` loads as `cutout`.
  - The mapping modules stamp the surface: `builtinMaterials.ts`, `graphMaterial.ts`, `shaderGraph/compile.ts`,
    `modelMaterials.ts`, `models/surfaces.ts`, `materialOverrides.ts`, `scriptMaterials.ts`, `glass.ts`, `water.ts`,
    `decals.ts`, `gpuParticles.ts`, `particleDraw.ts`, `materials2D.ts`, `layeredQuads.ts` (material setup only),
    `uiWorldCanvas.ts`, `spriteGraphMaterial.ts`, `dynamicMeshes.ts`.
  - 3D blend modes.
  - The override rule (audit #4).
  - Inspectors.
- **Hotspot:** `layeredQuads.ts`. T1 owns `placeParticles` and the alphaIndex code; T2 only adds a `stampSurface` call in
  material setup (`:55-65`). `water.ts` is T2's alone.

**Wave 2:** pass order (`frameGraph.ts`, `scenePasses.ts`, `geometryPasses.ts` have one writer, the lead).
- Decals draw after the opaque pass and before the finishing passes.
- The sky draws last in the opaque queue.
- The scene-colour copy and the transmissive queue: glass refracts (thickness, IOR, roughness blur from the copy's
  mips), and a graph Refraction output enables distortion.
- `depthPrepass` transparents draw into the geometry pass and the shadow maps.

**Wave 3:** the audit's to-verify items, with a capture or a unit test each: distance fog plus the volumetric apply,
LOD fade in shadow maps, graph clip in shadow maps, water shadows. Then the e2e captures for M1.

**Exit:**
- Every audit finding fixed or ticketed.
- The guard test is green.
- Affected e2e specs pass.
- Implementation status updated.
