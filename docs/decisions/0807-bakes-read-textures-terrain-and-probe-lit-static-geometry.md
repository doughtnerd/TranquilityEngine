# 0807. Bakes read textures per texel, trace the terrain, and let static geometry be lit by probes

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-19
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0690 "Static scenes bake lightmaps": §1 what a bake traces, §5 the orchestration's materials)
- **Related:** 0690, 0695, 0790, 0784

## Context

The tech demo's golden-hour lightmaps disagreed with the GI reference mode by up to ×1.8 on shaded walls. Two causes:

1. **The bake traced too little.** Only Mesh Renderers with `contributeGI` were in the bake's scene. The terrain (the
   bay's ground and seabed), the cliffs, rocks, trees, the lighthouse, the pier and most props were missing, so light
   that the ground bounces onto a wall, and the shadows the cliffs cast, were not in the lightmaps. Runtime GI has them.
2. **Materials bounced as their tint.** `bake.ts` gave the core one constant colour per material: a plaster wall
   with a pale tint and a dark texture bounced the tint. The core could already read per-texel albedo and emission
   (`atlasMaterials`) and per-vertex colours, but nothing supplied them.

Unreal's Lightmass is the target. Every Static primitive and the Landscape take part in the bake. Lightmass exports
each material's diffuse and emissive per lightmap texel and traces the landscape at a static-lighting LOD. Unity's
meta pass does the same per texel, and its **Receive Global Illumination: Light Probes** lets a static renderer
cast shadows and bounce light in the bake while it is lit by the light probes rather than by texels of its own.

## Decision

1. **A meta pass (`plugins/lightmaps/editor/metaPass.ts`).** For each atlas the bake rasterises every lightmapped
   triangle in UV2 and fills each texel with that surface's albedo (the material colour × its texture, sampled at a mip
   level matched to the texel's footprint in UV0), its alpha and its emission. It sends them to the core as
   `atlasMaterials`, so a ray that hits a lightmapped surface reads the texel it hits. Texels touched by a triangle's
   edge are covered too, and filled texels are grown 3 texels into empty ones, so bilinear reads at chart edges
   don't pick up black. Unlit materials put their colour in emission. Textures are decoded once each, in linear light,
   through an `ImageDecoder` (`surfaceImages.ts`): PNG through `core/png`, other formats through `createImageBitmap`.
   The Node tool passes `sharp` instead. Each image is capped at 1,024 px on a side.
2. **Constant colours are texture means.** Geometry without texels of its own (occluders, probe-lit renderers, the
   terrain) bounces its material colour × the mean of its texture, not the bare tint.
3. **Baked surfaces (`render/lightmaps/bakedSurfaceSource.ts`).** This is a port for components that are not Mesh
   Renderers but are static geometry. Such a component has `contributeGI`, `bakedSurfaceSignature()` (for the input
   hash) and `bakedSurface(spacing)` (world-space positions, normals and indices, and per-vertex weights over its
   materials). `Terrain` implements it. `Terrain.contributeGI` is on by default, as a Landscape's is. Its grid is
   decimated to the largest power-of-two stride whose cells are no wider than the spacing (2 m, Lightmass's
   static-lighting LOD). The splat weights are averaged over each vertex's cells. Each vertex's colour is
   Σ weight × layer tint × layer texture mean. The bake traces the surface as an occluder and bouncer with vertex
   colours. The scene inputs list these sources (`SceneInputs.surfaces`). A source whose node has no lightmap key is
   reported as a problem.
4. **`MeshRenderer.receiveGI`** (`"lightmaps"` | `"lightProbes"`, shown when `contributeGI` is on), as in Unity. With
   `"lightProbes"` the renderer is traced (it shadows and bounces light) but gets no chart, needs no UV2 and has no
   entry in the bake file, so at runtime it is lit by the probes. It suits large or far geometry whose texels would
   cost more than they show (cliffs, scanned rocks with LOD levels, trees).
5. **The input hash is `myco.lightmaps.inputs@2`.** It adds the baked surfaces and each renderer's `receiveGI`, so
   every bake made before this change reads as out of date. A baked surface's signature is the same in every session
   for the same surface (a terrain's: an FNV-1a hash of its heights and weights, its size, height and layers, and its
   placement), and a bake first waits for every surface to load (`bakedSurfaceReady`, `staticSurfacesReady`), so a
   bake made where no frame runs (`tools/bake-lightmaps.mjs`) reads as current in the editor.
6. **Instanced occluders (`lb-core/src/instances.rs`).** Geometry without texels of its own (probe-lit renderers,
   meshes without UV2) goes to the core as meshes in their own space and instances (a 3 × 4 matrix and a range of a
   slot table naming each draw group's material), traced through a two-level hierarchy: a BVH over the instances'
   world boxes, each leaf a ray moved into its mesh's space and that mesh's own BVH. Each model's mesh is stored
   once, however many renderers draw it. The scene blob gains an instance section and a material texture section.
   **Material textures over UV0:** where a hit has UV0 (an instanced mesh), the material's albedo texture (at most
   512² texels, divided by its mean) multiplies its constants. A masked material's alpha then cuts the hit out, as
   Lightmass reads a masked material's opacity. So a tree's leaf cards cast leaf shadows, not card shadows.
7. **The ray offset follows the coordinates' size, not the scene's.** It was 2 × 10⁻⁵ of the scene's diagonal: about
   3 cm with the bay's terrain, which lifted rays past contact shadows. The seam stitcher quantises at 4× the offset,
   so at that scale it welded the seams of unrelated small props (and its pair list grew past the wasm's 4 GB). It is
   now 2 × 10⁻⁶ of the farthest coordinate (a few float steps), at least 0.1 mm. The seam stitcher lists edges as
   (triangle, edge) sorted by key, not a map of vectors, and keeps its texel footprints inline.

The tech demo follows Unreal's mobility rule (`samples/techdemo/tools/staticGI.mjs`, run by every prefab writer):
every Mesh Renderer in a prefab contributes GI unless something moves it, or its material is translucent or uses a
shader the baker can't read. Movers are dynamic or kinematic bodies, joints, buoyancy, animators, skinned meshes,
trails, nav agents and the demo's posing scripts. Excluded shaders are the CRT, skin and hair. The scanned cliffs,
rocks and meadow trees are probe-lit.

## Alternatives considered

- **A GPU meta pass (Unity's).** Render each lightmapped mesh in UV2 space with its real shader into an albedo and
  emission target. This matches custom shaders, but it needs a GPU in the Node bake and a meta variant of every
  shader. The CPU pass reads the same maps for `lit`, `physical` and `unlit`, and renderers with other shaders stay
  out of the bake.
- **Texture means everywhere.** This is cheaper, but a textured wall bounces its average colour into the texels
  beside it, while Lightmass bounces what is drawn there. Means are kept only where there are no texels to read.
- **Terrain at full resolution.** This is exact, but the bay's 1,025² grid is 2 M triangles that the BVH must hold
  in every worker. Lightmass's landscape LOD for static lighting makes the same trade.

## Consequences

- The tech demo's lightmaps now include the light that the ground and the cliffs bounce and the shadows they cast.
  Its bake is larger and slower: more charts (the lighthouse, pier, curio shop, props), a terrain of about 0.5 M
  triangles (513² vertices at a 2 m step), and about 5 M instanced triangles (20 cliffs, 14 trees, rocks), each model's stored once.
- The lightbake wasm grows to 158 KB; its size tripwire goes from 131 KB to 174 KB (`build-log.md`).
- A material change still rebakes only through its hash. A texture's pixels are not hashed (they weren't before
  either), so editing a texture file in place does not mark the bake out of date.
- The terrain casts and bounces in the bake, but it does not receive lightmaps. It is still lit by the probes and
  runtime GI.

## Open questions

- **Terrain receiving lightmaps** (Unreal's landscape lightmaps). This needs a lightmap UV for the terrain mesh and
  the lightmap plugin on the terrain shader.
- **Runtime GI's terrain albedo** (`giMaterialFeed.ts`'s `TERRAIN_ALBEDO = 0.25`) should use the same splat-weighted
  layer means, so that runtime GI and the bake see the same ground.
- **Translucent shadows.** Lightmass attenuates light through translucent surfaces. This bake leaves translucent
  renderers out entirely.
- **Lightmapped instances.** Lightmapped geometry is still written out in world space: the pier's 30 sections are
  1.5 M triangles. Instancing them needs the texel rasteriser and seam stitcher to read instances.
- **Textures on world-space occluders.** Meshes written out in world space (lightmapped ones, read through their atlas
  texels, and the terrain, through vertex colours) don't carry UV0, so a hit on the back of a lightmapped mesh
  outside its atlas reads its material's mean.
- **The sky's lower hemisphere.** Unreal's sky light defaults to a black lower hemisphere. Ours is the CPU sky's
  ground colour.
- **Emissive surfaces.** Unreal bakes emission only when a primitive has "Use Emissive for Static Lighting" on (off
  by default). Ours always bakes it. This matches runtime GI, which reads emission too.

## References

- Unreal Engine, *Lightmass Global Illumination*: material export of diffuse and emissive, landscape static
  lighting LOD.
- Unity, *Lightmapping: Meta pass*; *Mesh Renderer: Receive Global Illumination*.
