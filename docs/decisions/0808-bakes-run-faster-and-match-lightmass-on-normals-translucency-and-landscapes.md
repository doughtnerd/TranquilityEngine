# 0808. Bakes run faster, and match Lightmass on normals, translucency and landscapes

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-19
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0690 "Static scenes bake lightmaps": §3 the core's traversal and materials, §6 what receives
  lightmaps, §7 the runtime; amends 0790's thread count; extends 0807)
- **Related:** 0690, 0784, 0790, 0807

## Context

After 0807 the tech demo's lightmaps still disagreed with the GI reference mode, and a full bake took almost ten
minutes. Six things were open.

1. **A house front was 0.44 stops darker than the reference.** The cause was the bake's normal transform. The bake
   multiplied normals by the transpose of the cofactor matrix (the determinant times the inverse) instead of by the
   cofactor matrix itself (the determinant times the inverse transpose). For a rotation the inverse is the transpose,
   so a mesh turned about Y had its normals turned the other way. Each triangle's front, which follows its vertices'
   normals, then faced into the house. Rays leaving the wall hit the backs of its own faces and counted as
   inside-geometry. Any lightmapped mesh rotated at an angle that isn't a multiple of 180° was affected (for example,
   House 10 is turned about 100°). The terrain's surface had the same transform.
2. **Translucent surfaces cast full shadows.** Blended materials were traced as opaque. Lightmass passes light
   through them, tinted: its transmission is `lerp(1, base colour, opacity)` per surface crossed (Epic, "Using
   Colored Translucent Shadows"). For an unlit material the base colour is its emission.
3. **The terrain received no lightmap.** It shadowed and bounced light (0807) but was lit by probes and the sky.
   Unreal gives landscapes lightmaps, at one texel per landscape quad by default (Static Lighting Resolution 1).
   Unity bakes terrain lightmaps too.
4. **Runtime GI's terrain colour was a constant 0.25.** Every mesh row in GI's material table is the area mean of
   what it draws (ADR 0784 §4), but terrain rows were not.
5. **Bakes were slow.** On atlas 0 of the demo (2048², 3,631 tiles) trace time was about 470 s of the 578 s total.
   Per path, the binary BVH walk took 30–40 node visits. Shadow rays were also traced toward light samples below the
   surface's horizon, which contribute nothing.
6. **The pool started 14 workers on a 32-core machine.** Each worker loads its own copy of the scene. The thread rule
   assumed three scene blobs per worker in a quarter of memory. The demo measures 3.4 blobs: 275 MB of blob, 432 MB
   of native scene and an 83 MB load peak.

## Decision

1. **Normals by the cofactor matrix.** `bake.ts` `toWorld` and `bakedTerrain.ts` multiply a normal by the cofactor
   matrix (`cRC` is the cofactor of row R, column C, and a normal is the rows times n). They flip it under a negative
   determinant so a mirror keeps the front. The instanced path (`lb-core/src/instances.rs`) already used the inverse
   transpose. `bake.test.ts` "lights a turned mesh on the side its normals face in the world" checks this.
2. **Translucent transmission (Lightmass's rule).** Material float 9 is `translucent`: 0 for opaque, 1 for blended
   (filtering by the albedo), 2 for blended and unlit (filtering by the emission). The editor sets it for materials in
   a blended queue (`transmissive`, `transparent`). In the core, a translucent hit neither stops nor reflects a ray.
   Shadow rays collect the product of `lerp(1, base, alpha)` over the translucent triangles they cross
   (`Scene::transmittance`; each triangle is met once, since the BVH holds each once). Path rays find the closest
   solid hit, then take a second walk up to it to collect what lies in front. With no translucent material, both
   paths are the plain occlusion test. A ray through a shared edge of a translucent mesh may count both triangles,
   one or neither (Möller–Trumbore isn't watertight), and that set has measure zero. ADR 0809 adds what such
   surfaces give off: a path ray crossing one gains its emission times its opacity.
3. **Landscape lightmaps.**
   - `BakedSurface` gains `uv` (the metres its materials' textures repeat over) and an optional `lightmap`: its UVs in
     [0, 1]² and its texels a side.
   - A Terrain has `receiveGI` (`lightmaps` by default, or `lightProbes`) and `lightmapScale`, its texels per
     heightmap cell. The default of 1 matches Unreal's default of one texel per quad. The terrain's lightmap UV is the
     heightmap's own UV, the one the terrain shader already interpolates (`vMycoTerrain.xy`).
   - The bake packs the terrain as one chart of exactly that size (`LightmapChart.texelsPerUv`) and writes its
     placement under the node's key.
   - The meta pass fills its texels with each splat layer's texture at the layer's tiling, weighted by the vertices'
     splat weights (`MetaMesh.blend`). A ray that hits the terrain therefore reads the drawn ground's colour, as it
     does on lightmapped meshes.
   - At runtime, `WorldLightmaps.surfaceSlot(node)` resolves the placement, with the same moved-at-runtime fallback
     as renderers. The terrain feature hands it to its drawing through `TerrainDrawingPort.setLightmap`.
   - `lightmapPlugin.ts` draws terrain patches with `MYCO_LIGHTMAP_TERRAIN`: the UV is the heightmap UV times a
     per-terrain uniform scale-offset, with no UV2 and no per-instance attribute. Probe volumes compile out on the
     terrain as they do on lightmapped meshes. Only terrain materials declare that uniform: one more uniform in every
     PBR material's buffer made cluster draws (ADR 0781) lose their albedo, so the lightmapped pier drew white.
4. **GI's terrain colour from its layers.** `render/gi/terrainAlbedo.ts` (pure) takes each layer's linear tint times
   its texture's sRGB-decoded mean and weights it by the layer's share of the splat weights. An unpainted texel
   counts as the first layer, as the shader reads it. The terrain drawing computes the colour when its layers, their
   images or its splat change. It sends the colour with its heightmap row (`setSceneFieldTerrain`'s `albedo`), and
   `GiMaterialFeed` writes it to the terrain's row. `TERRAIN_ALBEDO` remains only for free rows and for a terrain
   whose colour isn't known yet.
5. **Faster tracing, same image.**
   - **4-wide BVH.** The binary SAH build is collapsed into a 4-wide BVH: each node holds four child boxes as SIMD
     lanes, and the largest-area interior child is opened until a node has four (Dammertz et al. 2008, "Shallow
     Bounding Volume Hierarchies"; Embree's BVH4). The walk tests the four slabs together, visits reached children
     nearest first, and skips a stacked child whose entry lies beyond the closest hit.
   - **Horizon cull.** `sample_light` drops a light sample below the geometric or shading horizon before its shadow
     ray. The same random numbers are drawn either way, so every other sample is unchanged.
   - **Result.** On the measured subset of the demo (atlas 0, every 40th tile, 16 samples, 4 bounces), wasm went from
     6.29 s to 2.12 s per thread, and native from 3.06 s to 1.85 s. Texels match the old build except for 10–13 of
     78k exact ray-hit ties (under 0.2%; the mean ratio is 1.00000). The full demo bake fell from 578 s to 272 s.
     With the terrain's 512² chart added it is 219 s (5,050 M rays, 20 threads, an idle machine).
6. **The thread rule.** `bakeThreads` gives the pool as many workers as half the memory holds at four blobs' worth
   each, still capped by the core count. On the demo this is 28 workers on 32 cores (30 M rays/s in total, against
   19 M with 14). 0790's Threads line is amended.

## Alternatives

- **Normals: invert the cofactor sign or flip faces after the fact.** That hides the mismatch on some meshes and keeps
  it on others; the inverse transpose is what every renderer and Lightmass use.
- **Translucency: treat blended materials as cutout at 0.5 alpha** (Unity's Progressive Lightmapper option for
  "transparent" in the meta pass). This gives no tint and a hard edge. Unreal's tinted transmission is the stated
  target.
- **Terrain: bake it into a shared atlas at the scene's texels per unit.** At 20 texels a metre, the demo's 1 km² bay
  would need over 400 M texels. Unreal sizes landscape lightmaps per quad, independent of the scene's density.
- **Terrain: a UV2 vertex stream on the patch meshes.** Terrain patches are one unit grid stretched by thin instances,
  so a UV2 stream would be wrong for every patch but one. The heightmap UV is already interpolated.
- **Speed: 8-wide nodes, or packet tracing.** Wasm SIMD is 128 bits wide, so four lanes fill it. Incoherent path rays
  give packets little to share.
- **Speed: fewer samples or bounces.** This lowers quality and was ruled out.

## Consequences

- Every bake made before this record has wrong normals on rotated meshes, so the tech demo is rebaked. A terrain that
  receives GI now takes an atlas region: 512² on the demo, whose bake grows by that many texels.
- The core's material layout gains a field (float 9). The layout was 0 there before, so old blobs read as opaque.
- The lightmap plugin carries one more uniform on terrain materials.
- Translucent lightmapped surfaces still get texels of their own, as Unity gives them. Unreal lights translucency
  with volumetric lightmaps instead. Its texels are lit from both sides of what is behind it.
- Lightmapped copies of one mesh (the pier's planks) are still flattened into world space, one copy each, because each
  copy needs texels of its own. Instancing them for tracing would save load memory, not time.
