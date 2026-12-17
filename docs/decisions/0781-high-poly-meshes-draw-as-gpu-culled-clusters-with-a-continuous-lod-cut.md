# 0781. High-poly meshes draw as GPU-culled clusters with a continuous LOD cut, through forward indirect bins on WebGPU

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; budgets are provisional until the wave-0 spikes)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0090, 0108, 0109, 0542, 0543, 0544, 0545 (this is its stage 4's "cluster LOD" record), 0553, 0710,
  0715, 0732, 0734, 0737, 0739, 0740, 0741, 0743, 0754, 0760, 0770, 0776, 0779

## Glossary

- **Cluster (meshlet):** a patch of at most 128 triangles and 255 vertices, with its own bounds. The unit the GPU culls
  and draws.
- **Group:** 8–32 neighbouring clusters that were merged and simplified together. All of a group's clusters switch
  level together, which is what keeps the surface free of cracks.
- **Cluster DAG:** the hierarchy that results. Simplifying a group gives new, coarser clusters, which are grouped again
  with *other* neighbours, so a coarse cluster has several finer parents-of-detail. It is a graph, not a tree.
- **LOD cut:** the set of clusters drawn for one view: for every part of the surface, the coarsest clusters whose error
  is under a pixel.
- **HZB / depth pyramid:** the farthest depth of each part of the view at several resolutions. A box behind it
  everywhere it covers is hidden.
- **Bin:** every visible cluster drawn with one material and one pipeline state. One indirect draw draws a bin.
- **Vertex pulling:** the vertex shader reads positions and attributes from storage buffers by index instead of from
  vertex attributes, so one draw can cover clusters of many meshes.
- **Visibility buffer:** a screen-sized texture of ids (which cluster, which triangle) instead of colours. Materials
  are then shaded per pixel from the ids.

## Context

**What exists.**
- **LOD levels and impostors.** A model gets discrete levels at import (meshoptimizer, ADR 0542) and an octahedral
  impostor as its last level (0770). An `LODGroup` chooses one level per object per view, with a dithered crossfade.
- **Batches culled on the GPU (0740).** `visibility/gpuCulling.ts` uploads an instance once when it changes
  (`INSTANCE_FLOATS = 44`, `:28`), tests each against a view's planes and a 512 × 256 depth pyramid held in a storage
  buffer (`:43-45`, `behind()` `:137-170`), and writes survivors and the instance count of the batch's indirect
  arguments (`main` `:178-195`). `babylon/gpuDraws.ts` records it into Babylon's upload encoder at each flush (`:41-53`)
  and builds the pyramid from the geometry pass's depth (`:152-159`). **The test is one phase, a frame late:** boxes grow
  by the camera's movement, and what was hidden last frame and isn't now appears a frame late.
- **Played-back draws (0734, 0737).** An unchanged draw replays a render bundle and Babylon doesn't run. The geometry
  pass sends 46 draws a frame through Babylon instead of 234.
- **Shared depth (0743).** The render pass tests the geometry pass's depth, so a hidden surface isn't lit. The town's
  main pass went from 14.7 to 8.7 ms with it.
- **The software occlusion buffer (0543)** still answers `LODGroup.visibility` and hides what isn't an instance.
- **The render thread (0754)** applies render proxies from a frame packet; visibility runs there.

**What's measured.**
- **The frame is bound by per-object CPU work, not draws** (0715): every frame-graph pass together is about 12 ms of a
  45 ms frame; hiding 1,426 static meshes took the frame from 44 to 26 ms. After 0733–0753 the tech demo runs 23–24 ms
  on Cinematic with 21–22 ms of it main-thread JavaScript (0754).
- **Scale today:** the harbour view draws 1,012 of 1,369 instances (0740). The scene has 1,866 meshes.
- **Each indirect draw has a cost of its own:** Chrome validates an indirect draw's arguments on the GPU
  (`babylon/drawBundles.ts:13-15`), so only draws that need one are indirect.
- **Nothing is measured yet for clusters.** Every number under "Targets" is a budget for the spikes to confirm.

**What the gap is.** A level is chosen per object. A building half in view at arm's length draws all of LOD0, the part
behind the camera and the far end included, and a 2-million-triangle hero mesh costs 2 million triangles whenever it is
near. Cost grows with what is *in the scene*. Unreal's Nanite makes it grow with what is *on the screen*: clusters are
culled and LOD-selected one by one, so triangle count follows pixel count.

**What the platform allows** (checked 2026-12-16; the device enables every adapter feature and the maximum limits,
`babylon/createEngine.ts:32`):

| | State | What it means here |
|---|---|---|
| `drawIndirect`, `drawIndexedIndirect`, `dispatchWorkgroupsIndirect` | Core WebGPU | The GPU can choose how much a draw or a compute pass does |
| `indirect-first-instance` | Optional feature in the spec; Babylon names it (`webgpuConstants.js:21`) | Without it an indirect draw's `firstInstance` must be 0, so a draw can't be told where its bin starts |
| Multi-draw indirect | Not in the spec's feature list (CRD 2026-11-16). Chrome has had `chromium-experimental-multi-draw-indirect` behind a flag since Chrome 131 | One draw per cluster is out. One draw per bin is the unit |
| Mesh shaders | None | Clusters are culled in compute and drawn by vertex pulling |
| 64-bit atomics | **Changed.** The spec's feature list now has `atomic-vec2u-min-max` (gpuweb proposal `atomic-64-min-max`, merged): `atomicStoreMax`/`atomicStoreMin` on `atomic<vec2u>` in storage buffers, compute and fragment stages. Optional, and uneven: Vulkan needs `shaderBufferInt64Atomics` (the proposal cites 31 % of Android), Metal the Apple 8/9 families | A compute rasteriser is possible where the feature exists. It can't be the only path. The program plan's limit ("no 64-bit atomics in core") still holds for core |
| `subgroups` | Optional feature in the spec | Not needed by this design |
| Storage buffers in the vertex stage | 8 by default (`maxStorageBuffersInVertexStage`); 0 in compatibility mode | Vertex pulling has room: this design uses 4 |
| Bind groups | 4 (`maxBindGroups`) | To verify: Babylon's layouts must leave one free (spike S3) |
| Babylon 9.32 | Draws indirectly from `drawContext.indirectDrawBuffer`; our patch adds the offset (`webgpuEngine.pure.js:2986-2989`). Its WGSL processor copies vertex inputs into a private `vertexInputs` at the top of `main` (`webgpuShaderProcessorsWGSL.pure.js:348-366`) | One patched place can fill `vertexInputs` from storage buffers instead of attributes |

**References read for this record.**
- **Bevy's meshlet renderer** (`crates/bevy_pbr/src/meshlet/`, `main` at `79896718`). The closest analogue, with one
  caveat: it **does not run on WebGPU**. It needs 64-bit texture atomics and 64-bit integers (`mod.rs:94-127`), and its
  visibility buffer is a 64-bit atomic max of depth and ids, in the hardware path too
  (`visibility_buffer_hardware_raster.wesl:58-66`).
- **meshoptimizer** (`master` at `67a14bf`): `meshopt_buildMeshletsFlex`, `meshopt_simplifyWithAttributes`,
  `meshopt_partitionClusters` (`src/meshoptimizer.h:748`, `:541`, `:856`) and the `demo/clusterlod.h` reference builder.
- **Karis, Stubbe, Wihlidal, "Nanite: A Deep Dive"** (SIGGRAPH 2021): the cluster DAG, the error rule, two-pass
  occlusion, streaming.

## Decision

We will add **cluster meshes**: an opt-in import of a model into a cluster DAG, drawn on WebGPU by a GPU pipeline that
culls instances, then clusters, cuts the LOD per cluster by screen-space error, and draws each material's visible
clusters with one indirect draw through the material's own shaders. Everything else keeps the classic path.

### 1. The build, at import

- **The algorithm is meshoptimizer's `clusterlod`** (`demo/clusterlod.h`, MIT), ported to TypeScript in
  `src/engine/models/clusters/build.ts` over the meshoptimizer wasm modules we already ship in the editor (0542):
  1. Split the mesh into clusters with `buildMeshletsFlex`: at most 128 triangles and 255 vertices, at least 42
     triangles (`clodDefaultConfig`, `clusterlod.h:702-730`). 128 triangles is a 7-bit triangle id, as Nanite and Bevy
     use (`from_mesh.rs:375`).
  2. Partition clusters into groups of about 16 by shared boundary with `partitionClusters` (`clusterlod.h:308`).
  3. Lock the vertices on each group's border (`:366`), merge the group, and simplify it to half its triangles with
     `simplifyWithAttributes` (normals, UVs and colours weighted; `Sparse`, `ErrorAbsolute`, `Permissive` with UV-seam
     protection). A group that won't drop below 85 % is terminal.
  4. **Make the error monotonic:** a group's error is the larger of its simplification error and its clusters' own
     errors, and its bounding sphere encloses theirs (`:822-836`). Bevy does the same (`from_mesh.rs:146-151`).
  5. Split the simplified group into new clusters, which remember the group they came from, and repeat until one
     cluster is left (`:748-870`).
  6. Build a BVH with 8 children a node over the groups, level by level (`clodBuildHierarchy`, `:886`; Bevy's BVH8,
     `asset.rs:66-75`).
- **No METIS.** Bevy partitions with METIS (`from_mesh.rs:341-351`), a C library we would have to compile to wasm.
  `meshopt_partitionClusters` does the job and is already in the library we use.
- **One vendored file.** The npm `meshoptimizer` 1.3.0 we pin has no `partitionClusters` binding; upstream's
  `js/meshopt_clusterizer.js` has it (`meshopt_clusterizer.d.ts:70-75` at `67a14bf`). We vendor that one MIT file under
  `src/engine/models/vendor/` until a release carries it, with a row in `THIRD_PARTY_NOTICES.md`.
- **Where it runs:** in the editor's import worker (`models/lod/worker.ts`, a new `clusters` request beside `lods` and
  `lightmapUvs`) and inline in the export, cached by the mesh's hash and the settings like LOD levels (`lod/cache.ts`).
  Games never load the builder.
- **Why not Rust in `native/`.** The repo's native cores are pure Rust. The Rust `meshopt` crate wraps the C++ library,
  so a wasm build needs a C++-to-wasm toolchain (wasi-sdk) that nothing here has, and a pure-Rust simplifier would be a
  rewrite of meshoptimizer. If spike S1 finds the build too slow in wasm, a native build in the Tauri shell is the next
  step, not a port.
- **Opt-in per model.** `ImportSettings.clusters: ClusterSettings | null` (`scene/importSettings.ts`), null by default,
  beside `lod`, `occluder` and `impostor`:
  ```jsonc
  "clusters": { "maxError": 0, "attributes": true, "minTriangles": 20000 }
  ```
  A mesh under `minTriangles` isn't worth clusters and stays classic. The import panel's switch turns `lod` on with it,
  because the classic levels are the fallback (part 7).
- **What qualifies.** Static triangle meshes with opaque or cutout surfaces (0779). Skinned meshes, morph targets,
  blended surfaces and materials that move vertices (wind, displacement) don't: see part 7.

### 2. The stored format

- **A file of its own beside the baked model:** `models/robot.fbx.mycoclusters` next to `models/robot.fbx.mycomesh`
  (0090). The `.mycomesh` is unchanged apart from naming the file and its hash, so its version rises to 7.
- **Layout** (little-endian, as `.mycomesh`): the magic `MYCOCLUS`, a u32 version (1), a u32 JSON length, the JSON,
  then binary sections every offset points into:
  - **Resident section**, always loaded: per mesh its bounds, BVH nodes, group records and cluster records
    (part 3). About 48 bytes a cluster.
  - **Pages**, loaded on demand: each holds the vertices and indices of whole groups of one DAG level that are near
    each other, up to 128 KB. A page table gives each page's byte range and the pages it depends on.
- **Pages from version 1, streaming later.** The first build loads every page. The format doesn't change when
  streaming arrives (part 6).
- **Vertices are not compressed in version 1:** 32 bytes a vertex (position 3 × f32, normal and tangent
  octahedral-encoded, UV 2 × f32, lightmap UV 2 × unorm16), indices one byte each. Vertex colours are an optional
  stream. Bevy's per-cluster bit-packed positions (`asset.rs:81-108`) are version 2, once memory is measured.
- **Size, estimated:** a DAG holds about twice LOD0's triangles. A 1-million-triangle mesh is roughly 50 MB before
  compression; Nanite reports about 14 bytes a triangle with it. This is the largest known cost of version 1.

### 3. GPU data

All of it is raw WebGPU storage buffers owned by a renderer-neutral module, `src/engine/render/clusters/`, built on
`render/gpuKernels/` as `visibility/gpuCulling.ts` is. Its record layouts are one contract file
(`render/clusters/layout.ts`) that also generates the WGSL structs.

| Buffer | Holds | Changes |
|---|---|---|
| **Geometry pool** | Every resident page's vertex records and index bytes, in ranges from a `RangeAllocator`. Meshes share it, so one draw can read any of them | When a page loads or is evicted |
| **Cull data** | Per mesh: BVH nodes (8 children: box, parent error, error sphere, child offset), group records, cluster records (box, own error and sphere, where its geometry is in the pool, triangle count, surface slot, whether its finer group is resident) | When a mesh loads; residency bits with pages |
| **Instance table** | World matrix, last frame's, lightmap scale-offset, world box, mesh, first bin, flags (casts, may be occluded, hidden, mirrored, layer) | A row when its instance changes, as 0740 |
| **View table** | Planes, eye, projection scale, pixel error, the pyramid's matrix | A row a frame per view |
| **Work queues** | BVH nodes and clusters waiting to be tested, per view and phase | Every frame, GPU only |
| **Visible clusters** | `(instance, cluster)` pairs, sorted by bin, per view | Every frame, GPU only |
| **Bin table and indirect arguments** | Per bin and view: count, start; `vertexCount = 384`, `instanceCount`, `firstInstance` | Counts every frame, GPU only |

- **The CPU uploads only what changed.** A still scene uploads nothing, and per-frame JavaScript doesn't depend on the
  number of instances, clusters or triangles (0715's finding, and the zero-allocation goal).
- **Fixed capacities, set per quality tier:** instances, visible-cluster slots (at most 2^25, the id's 25 bits, as
  Bevy, `mod.rs:107-115`) and pool bytes. A queue that fills drops work and raises a counter the Profiler shows; it
  never writes out of range.

### 4. Each frame, per view

1. **Instances** (compute). Each instance's box is tested against the view's planes, the smallest size to draw (0710)
   and the depth pyramid. Survivors push their mesh's BVH root (Bevy `cull_instances.wesl:40-74`).
2. **BVH** (compute, one indirect dispatch per level). A node is dropped if it is outside the view, hidden, or **its
   parent error is already under a pixel**, since something coarser is good enough (`cull_bvh.wesl:27-109`). Leaves
   push their group's clusters.
3. **Clusters** (compute). A cluster is drawn when **its own error is under a pixel, or its finer group isn't
   resident**, and it is in view and not hidden (`cull_clusters.wesl:27-92`). Steps 2 and 3 together are Nanite's rule:
   draw a cluster when its parent's error is too large and its own isn't. Each cluster decides alone, so the cut is
   found in parallel, and monotonic errors make it crack-free.
4. **The error in pixels** is `error / max(distance − radius, near) × projection scale × viewport height`, with the
   group's sphere so every cluster of a group gets the same answer (`clusterlod.h:102-105`, `cull_shared.wesl:13-38`).
   An orthographic view (a sun cascade) uses `error / view height`.
   - **The threshold is one pixel of the internal render resolution**, scaled by the tier's LOD bias. Bevy measures
     against the output resolution (`cull_shared.wesl:18-19`). We don't, because under M2's upscaling that asks for
     triangles smaller than a rendered pixel, which a hardware rasteriser draws badly (part 5).
5. **Binning** (compute). Count visible clusters per bin, prefix-sum the counts into each bin's start, scatter the
   pairs into bin order, and write each bin's indirect arguments.
6. **Draw.** Each bin is one `drawIndirect` of 384 vertices per instance, where an instance is one visible cluster.
   The vertex shader takes `instance_index` to the `(instance, cluster)` pair and `vertex_index` to a triangle corner,
   reads the index and the vertex from the pool, and gives triangles past the cluster's count a NaN position, which the
   rasteriser discards (Bevy `visibility_buffer_hardware_raster.wesl:28-45`, `:68-78`).

**Two-phase occlusion**, replacing the frame-late test for cluster meshes (Nanite's persistent culling; Bevy
`visibility_buffer_raster_node.rs:106-200`):
- **Early phase:** steps 1–3 test against last frame's pyramid, with last frame's transforms. What passes is drawn
  into the geometry pass. What fails only that test is queued.
- **The pyramid is rebuilt** from the depth just drawn (the classic draws included).
- **Late phase:** the queued instances, nodes and clusters are tested against the new pyramid, and what passes is
  drawn into the geometry pass too. Then the pyramid is built once more, for the next frame and for 0740's instances.
- A merge pass puts early and late in one list per bin, so the render pass draws each bin once.
- **The existing pyramid is reused** (`PYRAMID_KERNEL`, 512 × 256). Whether clusters need it finer is spike S2's to
  measure. The box growth by camera movement is no longer needed for cluster meshes, since the late phase catches what
  the early one missed.
- **Order of building:** one phase against the existing pyramid first (wave 2), two phases after (wave 3).

### 5. Output: forward bins, not a visibility buffer, for now

**We will shade clusters with the material's own shaders in the passes that exist**: the geometry pass (depth,
normals, motion, reflectivity, albedo) and the render pass over its depth. A visibility buffer with a material resolve
pass is deferred to a later record, behind a measured gate.

The reasoning:
- **A hidden surface is already not shaded.** The render pass tests the geometry pass's depth (0743, measured:
  14.7 → 8.7 ms with 0744). That is most of what a visibility buffer buys in a forward renderer. What is left is quad
  overshading on small triangles: a 2 × 2 pixel quad is shaded for every triangle that touches it.
- **Small triangles are out of reach anyway.** Nanite's pixel-sized triangles depend on its compute rasteriser, which
  Karis reports as about 3× faster than hardware for them, and which needs 64-bit atomics. With a hardware rasteriser
  we hold triangles at several pixels (one pixel of *error* with 128-triangle clusters), where overshading is modest.
  How modest is spike S2's main number.
- **A resolve pass needs every material written a second way.** A resolve shader has no neighbouring pixels of the
  same triangle to take derivatives from, so it computes barycentrics and UV derivatives itself and samples every
  texture with explicit gradients (Bevy `visibility_buffer_resolve.wesl:39-80`), and Bevy materials need a separate
  meshlet fragment shader (`asset.rs:36-38`). Our materials are Babylon effects from seven sources (built-ins, graphs,
  shader assets, models, skin, hair and eye, water) with plugins for lightmaps, fog and decals. Rewriting their
  fragment stages is 0545's stage 5 (our own GPU layer), not this milestone.
- **Draw count doesn't decide it.** A bin's commands never change, only the arguments the GPU writes, so a bin's draw
  is a played-back bundle (0734) and costs the main thread nothing. Cutout materials need their alpha in a visibility
  pass too, so that pass would have per-material draws as well.
- **Bevy's hardware path can't be copied as it is:** its fragment shader does a 64-bit atomic max into a storage
  texture (`visibility_buffer_hardware_raster.wesl:58-66`). The WebGPU form is a plain `r32uint` colour target with the
  depth buffer doing the comparison.

**How a bin is drawn.**
- **A bin is a material, a pass kind and a winding** (mirrored instances are a bin of their own). Bins sort by the
  material's render priority, then by material, as 0779 §5 says for opaque and cutout.
- **A material gets a cluster variant:** the same effect with a `MYCO_CLUSTERS` define. Our patch of Babylon's WGSL
  processor then fills `vertexInputs` (position, normal, tangent, UVs, colour, the instance's world and previous world
  matrices, lightmap scale-offset) from the pool and the instance table instead of from vertex attributes. The rest
  of the vertex shader and the whole fragment shader are untouched, so lighting, lightmaps, fog, hashed cutout (0760)
  and plugins behave as on the classic path. Warm-up compiles the variant with the material's others (0698).
- **Both passes use it**, so a vertex gets exactly the same position in each (0743's `ForceVertexOutputInvariant`).
- **Requires `indirect-first-instance`**, so `instance_index` starts at the bin's start. An adapter without it uses the
  classic path.
- **Cost accepted:** a pulled draw isn't indexed, so the vertex shader runs three times a triangle, with no reuse of
  shared vertices. Bevy accepts the same. If multi-draw indirect reaches the spec, clusters can become indexed draws.

**The id pass.** `render/clusters/` also has one raw pipeline of its own that draws every bin into an `r32uint` target
as `visible-cluster slot << 7 | triangle`. It runs only on demand: the editor's cluster, triangle and LOD-level views,
and editor picking. It is the visibility buffer's raster half, kept working so that the deferred resolve has a start.

**The gate for a visibility buffer.** Its own record is written when either holds on the benchmark:
- the cluster bins' share of the render pass is more than 1.5× what the id pass plus a resolve of the same pixels is
  measured or estimated to cost; or
- `atomic-vec2u-min-max` is exposed by the browsers we ship on for most of our users, which makes a compute rasteriser
  and sub-pixel triangles possible.

### 6. Streaming

- **The resident section is always in memory**, so the cut can always be decided. Only geometry is paged.
- **The rule that keeps the cut whole:** a group's page is resident only if every coarser group above it is. Pages
  load from the top down and are evicted from the bottom up. Then "my finer group isn't resident" in step 3 is enough:
  the coarser cluster draws, and nothing below it can.
- **The GPU says what it wanted.** Where step 3 draws a cluster only because its finer group is missing, it marks that
  group in a small buffer; it also marks groups it drew from. The CPU reads the marks back a few frames late
  (`GpuReadback`), fetches the wanted pages by HTTP range from the `.mycoclusters` file (on the render thread, 0754),
  and evicts the least recently drawn pages when the pool passes the tier's budget.
- **Until a page arrives the coarser clusters draw**, so a late page shows as less detail and never as a hole.
- **Built last** (wave 4). Before it, every page of a loaded model is resident.

### 7. How it fits the rest

- **Render queues (0779).** Only the `opaque` and `cutout` queues can be clusters. `takesPart` and the pass order
  don't change: cluster bins are draws of those queues, in the geometry pass and the opaque pass, before the sky.
  Transparent, transmissive, decal and overlay draws stay classic.
- **The geometry pass and velocity.** Bins draw into the geometry pass with the material's geometry-only variant
  (0732). Motion vectors come from the instance table's previous matrix; a cluster is rigid, so last frame's cut
  doesn't matter.
- **Shadows.**
  - **Sun cascades** are views of the cluster pipeline, with the orthographic error at one shadow texel. That error
    doesn't depend on the camera, so a cascade's kept still casters (0741) stay valid while the camera moves.
  - **Opaque casters of every material draw as one bin per cascade** through a raw depth-only pipeline in
    `render/clusters/`. Cutout casters keep a bin per material, tested at the plain threshold (0779 §3).
  - Cascades test occlusion in one phase or not at all, as today.
  - **Local lights' shadows, probe captures, render-texture cameras and the editor's scene view** draw a cluster
    mesh's classic levels at first (0740 made the same choice). They move over in wave 5.
  - **M4** (virtual shadow maps) gets what it needs from this: a depth-only draw of any view's cut, culled per page.
- **LODGroup, impostors, crossfade.** A cluster mesh is one level to its `LODGroup`: no discrete levels are chosen and
  no crossfade runs, because a cluster's switch is under a pixel. The impostor (0770) stays the last level; when the
  CPU chooses it, the instance's `hidden` flag is set and the impostor draws classically. `LODGroup.visibility` keeps
  its answer from the software buffer (0543).
- **Skinned and deforming meshes: out of scope.** Skinned meshes, morph targets and materials that displace vertices
  stay classic. A cluster's bounds and error assume a rigid mesh. Nanite added skinning years later with per-cluster
  bone bounds; that would be a record of its own.
- **WebGL2, and anything that doesn't qualify: the classic path.** A cluster model still carries its discrete levels
  (part 1). They are drawn on WebGL2, while the cluster shaders compile, on an adapter without
  `indirect-first-instance`, for a blended material override on a cluster mesh, and in the views listed above.
- **The render thread (0754).** A cluster instance is a render proxy: its gather half sends creation, changes and
  removal, and the transform block updates its row. Culling, drawing and page fetches are on the render thread.
- **Stats.** `RenderStats` gains visible instances, visible clusters and triangles drawn for cluster meshes, read back
  a few frames late. This also answers 0740's open question for these draws.

### 8. Babylon: used for materials and passes, bypassed for culling and data

- **Raw WebGPU, no Babylon:** every buffer, every compute pass, the pyramid, the id pass and the depth-only shadow
  draw. They live in `src/engine/render/clusters/` and take a raw device and encoder, like `visibility/gpuCulling.ts`.
- **Babylon:** the frame graph and its passes, and material shading. `render/babylon/clusterDraws.ts` (after
  `gpuDraws.ts`) gives each bin a carrier mesh with no vertex buffers, binds the cluster buffers as the draw's fourth
  bind group, and points the draw at the bin's indirect arguments. Compute is recorded into Babylon's encoders at the
  points 0740 already uses (`_uploadEncoder` at a flush, `_renderEncoder` between passes).
- **The patch grows in two places:** the WGSL processor's vertex-input code (the `MYCO_CLUSTERS` pull) and the draw's
  extra bind group. Both are checked again on each Babylon upgrade, like the rest of the patch.
- **Nothing reaches the public API** (0010). What a project sees is the model's `clusters` import setting, tier
  settings (`clusterPixelError`, `clusterMemory`), and the new `RenderStats` fields.

### 9. Targets, and how they're measured

Budgets, on the M2 benchmark machine and tier at a 1080p internal resolution. Spikes S1–S3 confirm or correct them
before wave 1 starts.

| | Budget |
|---|---|
| Cluster instances in a scene | 250,000 |
| Clusters in resident DAGs | 2 million (about 100 MB of cull data) |
| Source triangles, counting instances | over 1 billion |
| Visible clusters, main view | 40,000 typical, 131,072 slots |
| Triangles drawn, main view | 3–4 million, about flat as the scene grows |
| Culling, both phases, main view | 1.0 ms GPU |
| Pyramid, both builds | 0.3 ms GPU |
| Geometry pass, cluster bins | 2.0 ms GPU |
| Main-thread JavaScript for cluster meshes, still scene | 0.3 ms, the same at 1,000 and 250,000 instances |
| Geometry pool | 256 MB, 512 MB, 1 GB by tier |
| Build | 1 million triangles in under 60 s in the worker |

- **The benchmark.** M2's "night city" sample gains a cluster station: its buildings and props imported as cluster
  meshes, with a camera path through dense blocks, a still camera and a fast turn (the worst case for occlusion).
- **A/B in one run.** The same scene with `clusters` off draws the classic levels. Runs are paired and reported with
  their spread, as 0740 did (−5.1 ± 3.8 ms).
- **What is recorded:** frame time, main-thread time, GPU time per pass where the adapter has `timestamp-query`, and
  the counters above. On the built player with warm-up finished (0715's method).
- **Gates:** the cluster station must hold M2's frame-time gate; with clusters on, no station may be slower than
  with them off; triangles drawn must stay within 1.5× from the emptiest to the densest view.

## Alternatives considered

- **Classic LOD levels and instancing only (what exists).** No new format or shaders, and it works on WebGL2. But a
  level is per object, so a large or near mesh pays for all of itself, and discrete levels pop or need a crossfade
  that draws both. It stays as the fallback and for everything that doesn't qualify.
- **A visibility buffer with a per-material resolve now** (hardware-rasterised 32-bit ids, then one fullscreen draw
  per material, as Bevy's `material_shade_nodes.rs:98-109`). It shades each pixel exactly once and makes geometry
  cost independent of material count. It needs every material's fragment stage rewritten for explicit derivatives,
  which is 0545's stage 5. Deferred behind the gate in part 5; the id pass keeps its raster half alive.
- **A compute rasteriser with 32-bit packed atomics.** Depth and id share 32 bits: at 16 and 16 it has too little
  depth precision and 65,536 ids, and a depth pass followed by an id pass rasterises everything twice in compute.
  With `atomic-vec2u-min-max` the 64-bit form is possible on some devices, never all, so it could only ever be a
  second path. Reconsidered at the gate.
- **A full Nanite clone** (compute and hardware rasterisers chosen per cluster, a deferred material pass, compressed
  pages, displacement, skinning, virtual shadow maps together). Its parts depend on mesh shaders or 64-bit atomics or
  a deferred renderer we don't have, and it is several milestones at once. This record takes the parts WebGPU can do
  today and names the rest.
- **Build with METIS, as Bevy.** A C dependency to compile to wasm for a partition meshoptimizer already does.
- **A Rust builder in `native/clusters/`.** Needs a C++-to-wasm toolchain or a rewrite of meshoptimizer (part 1).
- **Compacted index buffers** (compute copies each visible cluster's indices into one index buffer per bin). Keeps
  indexed draws and ordinary vertex attributes, but copies up to 384 indices per visible cluster every frame and
  can't carry which instance a triangle belongs to.
- **Per-cluster draws with multi-draw indirect.** Not in WebGPU; Chrome's is behind a flag.
- **Choose discrete levels on the GPU** (0740's rejected alternative). It saves 0.09 ms and still pays per object.

## Consequences

**Positive**
- Triangle cost follows the screen, not the scene: a mesh costs what its visible, near parts need.
- No popping and no crossfade for cluster meshes, and no LOD heights to tune.
- Occlusion is exact to the frame for cluster meshes (two phases) and works per cluster, not per object.
- Per-frame JavaScript for static cluster meshes is near constant, which is what 0715 and 0754 found the frame needs.
- Every material keeps one fragment shader. Lighting, fog, lightmaps and cutout rules are the classic path's.
- Sun shadows of opaque cluster meshes are one draw a cascade, and M4 gets a culled depth-only draw of any view.
- The format has pages from the start, so streaming doesn't change files.

**Negative / costs**
- **A second geometry path** to keep working beside batches, with its own file format, shaders and patch.
- **Memory.** Uncompressed, a cluster mesh is about twice LOD0 at 32 bytes a vertex, and a cluster model still carries
  its classic levels. A game with many hero meshes needs version 2's compression and streaming before it fits.
- **Vertex work is tripled per triangle** (no index reuse), in every pass that draws the bin.
- **Up to 255 degenerate triangles' worth of vertices per cluster** are run and discarded when a cluster is small.
- **More of Babylon is patched**, and a material whose vertex stage doesn't go through the WGSL processor can't be a
  cluster material.
- **About 60 indirect compute dispatches a frame** (10 per view and phase), plus bins × passes indirect draws. Chrome's
  per-indirect-draw validation cost is unmeasured for non-indexed draws.
- **The editor's scene view doesn't show clusters** until wave 5; the game view does.
- **Build time** is added to import for models that opt in.
- **The shaders can only be checked in a browser**, as with 0740: unit tests cover the build, the file, the tables and
  the uploads.

## Deprecates

Nothing. For cluster meshes on WebGPU, the box growth of 0740's frame-late occlusion test is unused; it stays for
classic batches.

## Open questions

- **Internal or output resolution for the pixel error** under M2's upscaler. This record says internal. A tier
  setting could offer both once the upscaler's sharpness is seen.
- **Whether a WebGPU-only build can leave LOD0 out of `.mycomesh`** for cluster models. Colliders, WebGL2 and the
  classic views read it today.
- **The pyramid's size** for cluster-sized boxes: 512 × 256 in a buffer, or a mip chain at half resolution.
- **Cluster meshes in lightmap bakes** (0690): the baker reads LOD0 and is unaffected, but should a bake draw the cut?
- **Terrain** (0689) has its own quadtree LOD. Whether its tiles become cluster meshes is M8's.
- **Skinned clusters**, and **displacement**, each as a later record.
- **The program plan's limits list** should mention `atomic-vec2u-min-max`. The plan is the coordinator's file.
- **0740's software buffer** still runs for `LODGroup.visibility`. With two-phase GPU occlusion, can that answer come
  from a readback and the buffer shrink further?

## Build plan

Starts after M1 and M2 have merged: M1's wave 1 is editing `meshBatches.ts` and `replayedDraws.ts`, and the benchmark
is M2's.

**Wave 0: spikes** (parallel, in `spikes/`, nothing in `src/`). Each ends with numbers in the build log.
- **S1, build:** `clusterlod` over the vendored clusterizer on the tech demo's largest models and one scan of 1–2
  million triangles. Build time in the worker, file bytes, clusters, DAG depth, stuck groups.
- **S2, raw WebGPU page:** cull, bin and pulled `drawIndirect` of a generated city. Vertex cost of unindexed pulled
  draws, degenerate triangles, overshading at 1, 2 and 4 pixels of error, cost per indirect draw and dispatch, the
  pyramid's size, and which of `indirect-first-instance`, `timestamp-query`, `atomic-vec2u-min-max` and the multi-draw
  flag each target browser exposes.
- **S3, Babylon:** one PBR material with pulled vertex inputs through the patched processor, the fourth bind group,
  and a played-back bundle over GPU-written arguments, in the geometry pass and the render pass.
- **Gate G0.** The coordinator corrects this record's budgets from the numbers. If S3 fails, the fallback is raw
  pipelines for the geometry pass and a narrower set of materials, as an amendment.

**Contracts** (the lead commits these before wave 1):
- `src/engine/scene/clusters/types.ts`: `ClusterSettings`, defaults.
- `src/engine/models/clusters/types.ts`: the built mesh in memory (`ClusterMesh`: clusters, groups, BVH, pages).
- `src/engine/models/clusters/clusterFile.ts`: the header's types, magic and version; functions as stubs.
- `src/engine/render/clusters/layout.ts`: every record's words and the WGSL structs generated from them, with a test.
- `src/engine/render/clusters/index.ts`: the port the Babylon side calls (`ClusterScene`: meshes, instances, views,
  bins, `encodeEarly`, `encodeLate`, counters).

**Wave 1** (parallel; no file shared):

| Task | Files | Model |
|---|---|---|
| T1 The builder: clusters, groups, simplify, monotonic errors, invariants tested through its output | `models/clusters/build.ts`, `build.test.ts`, `models/vendor/meshopt_clusterizer.*` | Lead |
| T2 The BVH and the page split | `models/clusters/hierarchy.ts`, `pages.ts`, tests | Large |
| T3 Reading and writing the file | `models/clusters/clusterFile.ts`, test | **Small** |
| T4 The pool and the tables: ranges, uploads of what changed, capacities | `render/clusters/pool.ts`, `tables.ts`, tests | Large |
| T5 The culling kernels, one phase: instances, BVH levels, clusters, binning | `render/clusters/culling.ts`, `kernels/*.ts` | Lead |
| T6 The import setting, its parsing and sidecar JSON | `scene/importSettings.ts` (one writer), `scene/clusters/types.ts` | **Small** |
| T7 The worker request and cache key | `models/lod/workerGenerator.ts`, `models/lod/cache.ts` | **Small** |

**Wave 2** (parallel after wave 1):

| Task | Files | Model |
|---|---|---|
| T8 The pulled vertex inputs: the patch, the WGSL prelude, the define | `patches/@babylonjs+core+9.32.0.patch` (one writer), `babylon/clusterVertexPull.ts` | Lead |
| T9 Bins as draws: carriers, bind group, arguments, both passes, routing renderers that qualify | `babylon/clusterDraws.ts`, `babylon/meshBatches.ts` and `babylon/meshes.ts` (one writer) | Lead |
| T10 Bake, export and load: `.mycoclusters` beside `.mycomesh`, version 7 | `models/bake.ts`, `models/bakedModel.ts`, `models/install.ts` | Large |
| T11 The import panel's switch and its problems list | the editor's model import panel | **Small** |
| T12 Counters: readback, `RenderStats`, Profiler rows | `render/clusters/counters.ts`, `render/stats` files | **Small** |

Exit: a static scene draws through clusters in the game view with one-phase occlusion, everything resident; the first
A/B on the benchmark is in the build log.

**Wave 3** (parallel):

| Task | Files | Model |
|---|---|---|
| T13 Two phases: queues, the late pass, the merge, the pyramid rebuilt between | `render/clusters/culling.ts`, `kernels/*`, `babylon/clusterDraws.ts`, `babylon/gpuDraws.ts` | Lead |
| T14 Sun cascades: orthographic error, the merged depth-only draw, cutout bins, kept casters | `render/clusters/depthDraw.ts`, `babylon/clusterShadows.ts`, `babylon/shadowPasses.ts` (one writer) | Lead |
| T15 The id pass and the editor's cluster, triangle and level views | `render/clusters/idPass.ts`, `babylon/clusterDebugView.ts`, the view menu | Large |
| T16 Render-thread proxies for cluster instances | the mesh feature's gather and apply halves | Large |
| T17 The benchmark's cluster station and its gates | M2's sample and its gate script | **Small** |

T13 and T14 both touch the culling module: T13 owns `culling.ts`; T14 adds views through the port only.

**Wave 4: streaming and memory** (parallel):

| Task | Files | Model |
|---|---|---|
| T18 Residency, the top-down rule, wanted and drawn marks, eviction by budget | `render/clusters/streaming.ts`, test | Lead |
| T19 Range fetches, and ranges in the game server | `models/clusters/pageSource.ts`, `serve.mjs` | **Small** |
| T20 Vertex compression, file version 2 | `models/clusters/quantize.ts`, `clusterFile.ts`, the pull prelude | Large |
| T21 Tier settings for error and memory, with inspectors | the quality tier files | **Small** |

**Wave 5: the other views and the finish:** local lights' shadows, probe captures, render-texture cameras and the
scene view (picking through the id pass); the affected e2e captures, run once by the coordinator; implementation
status; the benchmark gates recorded.

**Hotspots (one writer each):** the Babylon patch, `meshBatches.ts`, `frameGraph.ts`, `geometryPasses.ts`,
`shadowPasses.ts`, `scene/importSettings.ts`, `render/clusters/culling.ts`.

**Small-model tasks** are the ones whose contract fixes the answer: T3, T6, T7, T11, T12, T17, T19, T21. The kernels,
the patch and anything in the frame graph stay with leads.

## As built: wave 5 (in part)

- **Render-texture cameras** draw clusters as game cameras do (`meshes.ts`'s `drawsClusters`: kinds `camera` and
  `texture`; occlusion as the view asks, which is off for render textures by default).
- **Probe captures** draw clusters: a capture has no camera, so `ClusterDraws.useView` takes a view found by its
  visibility key (all round, the error at the capture's resolution and 90° faces, every layer, no occlusion), and the
  probes' `capture` names the capture drawing (`clusterCapture`) so its carriers arm that view's arguments instead of the
  active camera's.
- **The virtual shadow maps' cluster casters** (0782 T25) are a shadow view per virtual view; the culling holds 8 views.
- **Not built:** local lights' shadows (Babylon spot and point maps when virtual maps are off: perspective and cube
  views, and the point maps' distance depth, in the raw depth draw); the editor's scene view (its picking is synchronous
  and goes through the renderers' drawn meshes, which a cluster-drawn renderer doesn't have: the id pass's `readId` is
  asynchronous, so picking would need an asynchronous pick or classic meshes kept for picking: an owner decision).

**Check on GPU:** a mirror (render texture) and a reflection probe capture of a cluster rock (detail as the game view's
at that distance, nothing missing on any cube face), a probe recaptured while the camera looks away.

## As built: the render-program leftovers (after wave 5)

- **Local lights' shadows, the depth draw's part** (`clusters/depthDraw.ts`): a slot's light may be a position
  (`ClusterDepthState.lightPosition`, the slot's fourth light word), so the normal bias leans toward the light as
  Babylon's does for spot and point lights (`SM_DIRECTIONINLIGHTDATA 0`); a spot's PCF map is a plain (unclamped) target
  drawn with its perspective matrix. A `distance` target (`ClusterDepthTarget.distance`, a float colour format) is a
  point light's Poisson cube face: the fragment writes Babylon's distance metric (`SM_USEDISTANCE`, `SM_FLOAT`) into the
  colour attachment and the depth keeps the nearest, with no depth bias. Every variant naga-validated.
- **Still not built** (with VSM off): following spot and point generators in `ClusterShadows` (a perspective shadow view
  a spot map, six a point map: `pixelScale` the map size × `projection[1][1] / 2`, error distance from the light; the
  culling's 8 views would need raising for point lights), drawing into `localShadows.ts`' modes (ADR 0702's redraw on
  change, fed by `ClusterShadows.note`; ADR 0711's per-face keep, static cache and min-blended movers), and leaving
  cluster-casting instances out of the local maps' classic render lists (the expander route `localShadowFrame` would
  take: `CascadeExpander.castsThroughClusters`, built for 0782). The editor's scene view is unchanged (picking: an owner
  decision).

## As built: local lights' shadows through clusters (render leftovers 2)

Built without a GPU (`claude/render-leftovers2`); with VSM off, a spot or point light's map draws the scene's cluster
casters through the same depth draw as the cascades.

- **The port.** `localShadows.ts` defines `LocalShadowClusters`; `ClusterShadows` implements it, and `shadowPasses.ts`
  hands the scene's (`clusterShadowsOf`) and an expander to `localShadowFrame`. `canDraw` says whether a generator can
  draw clusters now: a WebGPU map, bins to draw, a filter the depth draw has (a spot's PCF or PCSS, a point's Poisson or
  none: the distance cube), its pipelines made (a kept cube's movers get their own, blended by the minimum,
  `ClusterDepthTarget.minBlend`).
- **Views from a pool.** `claim` grants each face drawn this frame a perspective culling view of its own from a pool of
  eight a frame (`LOCAL_VIEWS`), made as needed; each face needs its own because `writeBuffer`'s values land before the
  frame's commands run. A map whose faces don't fit is drawn classic for the frame, every face. The culling holds 16
  views (`clusterDraws.ts`' `CAPACITIES.views`, was 8): about 8 MiB of culling buffers a view, so 64 MiB more.
- **Culling and drawing a face.** At Babylon's `onBeforeRender` for a face (`beforeFace`): its view-projection's six
  planes, the error at `settings.pixelError` texels with `pixelScale` the map size × `|projection[1][1]| / 2` and the
  eye at the light (`_cachedPosition`), the near plane at the light's min Z, the planes pushed out by the normal bias
  and two texels; it ends Babylon's pass and encodes the early cull. After the face (`afterFace`) its bins draw in a pass
  of their own on the face's depth layer (and a cube's colour layer), with a depth slot per view (16 + view).
- **The modes.** ADR 0702's redraw on change: cluster casters' change boxes (`ClusterShadows.note`, handed once a frame
  by `frameBoxes`) redraw the faces they reach (a spot's cone); a caster whose clustered instances changed redraws (its
  key's `clusterVersion`); faces that missed a cutout texture redraw. ADR 0711's per-face keep: cluster movers draw in
  the split map's movers pass, min-blended over the static cache; an unsplit map redraws a face movers are in, and once
  after they leave.
- **Classic lists.** Cluster-casting instances leave the local maps' render lists through the expander
  (`CascadeExpander`, `castsThroughClusters`), as the cascades' do.
- **Allocation:** a steady frame of decisions and draws allocates nothing (`clusterShadows.test.ts`,
  `babylonLocalShadows.test.ts`).
- **Not built:** the editor's scene view (picking: an owner decision, as before). An owner decision: the pool of eight
  faces a frame and the 16 views are constants; per-tier values would trade memory for more lights' faces.

**Check on GPU:** a point light's cube and a spot over a cluster rock (no missing or doubled faces, no acne or peter-
panning against Babylon's own casters), a moving cluster caster under a kept cube (min blend over the cache, no trail
after it leaves), the render-pass order (the early cull encoded at `onBeforeRender` lands before Babylon's draws), the
cube's per-face depth and colour layer views, nine or more faces a frame (the overflow map draws classic).

## References

- **Karis, Stubbe, Wihlidal, "Nanite: A Deep Dive"**, SIGGRAPH 2021, Advances in Real-Time Rendering in Games: cluster
  and group sizes, the DAG and locked group borders, the parallel cut rule (parent error over the threshold, own error
  under it), monotonic errors, two-pass occlusion against the previous frame's HZB, hardware and compute rasterisers
  by cluster size, material shading from the visibility buffer, pages with the hierarchy resident. Ideas only: Unreal's
  source is not read or copied (0779 §6).
- **Bevy** (MIT/Apache-2.0), `main` at `79896718`, `crates/bevy_pbr/src/meshlet/`:
  - `from_mesh.rs`: group size and the stuck threshold `:23-27`, the level loop `:94-195`, monotonic error `:146-151`,
    METIS `:341-351`, clusters of 256 vertices and 128 triangles `:375`, group simplification `:526-570`.
  - `asset.rs`: material limits `:36-38`, the asset `:41-64`, BVH8 `:66-75`, the packed cluster `:81-108`.
  - `cull_shared.wesl`: the error test `:13-38`, frustum `:46-66`, projected box `:86-123`, HZB test `:146-170`.
  - `cull_instances.wesl:40-74`, `cull_bvh.wesl:27-109`, `cull_clusters.wesl:27-92`.
  - `visibility_buffer_hardware_raster.wesl`: vertex pulling `:28-45`, the id `:50`, the 64-bit atomic `:58-66`.
  - `visibility_buffer_raster_node.rs:106-200` (two passes with the pyramid between), `mod.rs:94-127` (required
    features; Vulkan and Metal only), `material_shade_nodes.rs:98-109`, `resolve_render_targets.wesl:26-38`,
    `visibility_buffer_resolve.wesl:39-80`.
  - **Where we differ:** no 64-bit visibility buffer and no compute rasteriser; forward bins through material shaders
    instead of a resolve; `partitionClusters` instead of METIS; the error in internal-resolution pixels; streaming.
- **meshoptimizer** (MIT), `master` at `67a14bf`:
  - `src/meshoptimizer.h`: `meshopt_simplifyWithAttributes` `:541`, `meshopt_buildMeshlets` `:731`,
    `meshopt_buildMeshletsFlex` `:748`, `meshopt_computeMeshletBounds` `:822`, `meshopt_partitionClusters` `:856`.
  - `demo/clusterlod.h`: configuration `:15-64`, the error projection and bounds `:102-116`, the draw rule for groups
    `:134-146` and for BVH nodes `:152-164`, defaults `:702-730`, `clodBuild` `:748-870`, `clodBuildHierarchy` `:886`.
  - `js/meshopt_clusterizer.d.ts:70-75`: `partitionClusters`, absent from npm 1.3.0.
- **WebGPU**: the W3C Candidate Recommendation Draft of 2026-11-16 (feature list; `maxStorageBuffersInVertexStage`,
  `maxBindGroups`); gpuweb proposal `atomic-64-min-max` (issue 5071, spec change 5610); Chrome's "What's New in WebGPU"
  for Chrome 131 (experimental multi-draw indirect).
- **Babylon.js 9.32.0** (pinned, patched): `Engines/webgpuEngine.pure.js:2986-2989`,
  `Engines/WebGPU/webgpuShaderProcessorsWGSL.pure.js:348-366`, `Engines/WebGPU/webgpuConstants.js:21,29`.
- **This repo:** `src/engine/render/visibility/gpuCulling.ts`, `src/engine/render/babylon/gpuDraws.ts`,
  `drawBundles.ts`, `cascadeCopy.ts` (raw passes in Babylon's encoder), `createEngine.ts:32`,
  `src/engine/models/lod/` (the import worker and cache), `src/engine/models/bakedModel.ts`;
  [the render program](../plans/2026-12-render-program.md).
