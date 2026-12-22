# 0784. On WebGPU, indirect light and reflections are traced each frame against a global distance field: mesh distance fields built at import and merged into camera clipmaps, voxel lighting and world probes lit by the sun, the sampled lights, the sky and emissive surfaces, a screen-probe final gather at internal resolution, and reflections traced screen first; lightmaps, probe volumes, SSGI and SSR stay for WebGL2 and the lower tiers

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; budgets provisional until the wave-0 spikes and the program frame-budget gate, decision D10); amended by 0821 (a draw compiles the gather in by its camera's plan, not by the gather's first output)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** — (on WebGPU with the tier's `globalIllumination` on, it replaces 0687's SSGI pass and its sampling of
  baked probe volumes, 0690's lightmap irradiance, and, with `tracedReflections` on, 0687's SSR pass; all stay in force
  on WebGL2 and with the settings off. It fills the contract of 0783 §8.)
- **Related:** 0010, 0054, 0079, 0109, 0110, 0222, 0542, 0675, 0686, 0687, 0690, 0695, 0697, 0707, 0725, 0727, 0728,
  0730, 0741, 0743, 0752, 0754, 0764, 0771, 0778, 0779, 0780, 0781, 0782, 0783

## Glossary

- **Signed distance field (SDF):** a volume whose every voxel holds the distance to the nearest surface, negative
  inside. A ray can step by that distance without missing anything (**sphere tracing**).
- **Narrow band:** distances are stored only up to a few voxels from a surface and clamped beyond, so one byte is enough.
- **Mesh field:** the distance field of one mesh, in its own space, built at import.
- **Global field:** every mesh field around the camera merged into one volume per clipmap. Rays trace this, not meshes.
- **Clipmap:** a fixed-size grid centred on the camera; each next one covers twice the distance at half the detail.
- **Brick:** 8 × 8 × 8 voxels of a clipmap, the unit that is updated.
- **Hit lighting:** the light leaving the surface a ray hit. A distance field knows where a ray hit and the surface's
  normal, not its material or its light, so something else must hold those.
- **Voxel lighting:** a coarse clipmap that holds, for each of a voxel's six faces, the light leaving it.
- **World probe:** a point of a world-space clipmap grid that stores the light arriving from every direction, traced a
  few probes a frame.
- **Screen probe:** a probe placed on a visible pixel every 16 pixels; it traces this frame's rays for its
  neighbourhood.
- **Octahedral map:** a square texture that covers the sphere of directions; 8 × 8 is 64 directions.
- **Final gather:** the last bounce, from the scene's light to the pixels on screen. It is where most quality is won or
  lost.
- **rpp:** rays per (internal) pixel a frame.

## Context

**What exists** for indirect light and reflections (WebGPU and WebGL2 alike):

- **Diffuse:** the environment's irradiance; replaced inside baked **light probe volumes** (0687: L1 SH every 2 m,
  one RGBA16F 3D texture per volume, at most 4 a view, read at the `irradiance` point of `pbrInjection.ts`); replaced on
  lightmapped meshes by **lightmaps** (0690, 0695, 0727: a Rust path tracer, `native/lightbake/`, run in a worker and
  natively in the desktop editor); plus **SSGI** on High and Ultra (0687: 8-step rays in the depth buffer gathering last
  frame's lit colour, `babylon/ssgiPasses.ts`, added to the image after the opaque pass).
- **Specular:** reflection probes (0054, 0110, 0697: cube captures, box projection, blending, baked `.env`) and
  Babylon's **SSR** task (0687, trimmed by 0752 to roughness under 0.6), after SSGI.
- **Fog** takes its ambient from the probe volumes per froxel (0728).
- **None of it is dynamic past the screen.** A door opening, a sign switching on behind the camera, a car's headlights
  on a wall the camera can't see, or a time-of-day change needs a bake, or isn't there. Probe volumes are 2 m apart and
  leak; SSGI and SSR lose everything off screen.
- **The geometry pass** gives each camera depth, normals, velocity, reflectivity (specular colour and roughness) and
  8-bit albedo before the render pass, at internal resolution (`babylon/geometryPasses.ts:157-159`, 0780 §1.1).
- **0783** (accepted) traces local lights' shadow rays and asks M6 for a global distance field behind one WGSL function
  (§8). Until then its unknown rays count as lit.
- **The night city** (0780 Part 3) has about 300 emissive signs, 600 buildings with emissive windows, 6,000 instanced
  props, 250 skinned characters, wet streets and fog. Its signs don't light the street today.

**What the platform allows.** Compute, storage buffers, 32-bit atomics. No hardware ray tracing (the program plan).
Storage textures can be written in `rgba8unorm`, `rgba16float` and the 32-bit formats; `r8unorm` only with the optional
`texture-formats-tier1` feature. `maxTextureDimension3D` defaults to 256. A 3D texture's slices can be render targets
(`depthSlice`). These shape §2 and are measured in spike S1.

**References read for this record** (2026-12-16). Unreal's source is under Epic's EULA and was not read (0779 §6).

- **Wright, Narkowicz, Kelly, "Lumen: Real-time Global Illumination in Unreal Engine 5"**, SIGGRAPH 2022 Advances in
  Real-Time Rendering in Games (slides with notes; page numbers are the PDF's). The main reference:
  - *Rays* (p. 22–30): screen traces first, through a hierarchical depth buffer, then a more reliable method, handing
    off at the last unoccluded position.
  - *Mesh distance fields* (p. 34–36): built at import from a point query on the triangles, the sign from 64 rays per
    voxel counting back faces; sparse 8³ bricks, a narrow band of −4 to +4 voxels in one byte; streamed into a 320 MB
    pool.
  - *Global field* (p. 38–43): a BVH or grid over mesh fields is "too slow with long incoherent rays"; instead 4
    clipmaps of 256³ merged at run time, static and moving objects cached apart, only modified bricks updated, farther
    clipmaps less often; a quarter-resolution coarse mip to skip empty space; non-uniform scale handled by bounding
    the distance with the object's box.
  - *Leaks and bias* (p. 47–53): one-sided meshes closed by a virtual surface after 4 voxels; thin meshes fixed by
    expanding the surface half a voxel, the expand growing with distance along the ray; for reflections
    `expand = min(maxExpand, distanceToSurface)`; a coverage value for foliage.
  - *Surface cache* (p. 57–79): axis-aligned cards per mesh (12 by default, the documentation), captured at run time into a 4096² atlas of 128²
    pages (albedo, opacity, depth, normal, emissive), lit in texture space on a budget of 1024² texels of direct light
    and 512² of indirect a frame, the first 8 lights of an 8 × 8 tile, multi-bounce by feeding back last frame.
  - *Voxel lighting* (p. 80–83): "Global SDF can't sample surface cache", so cards are merged into 4 clipmaps of 64³
    voxels with radiance for 6 directions, built by tracing 6 rays a voxel into a visibility buffer (24-bit mesh index,
    8-bit hit distance) that is shaded every frame. Its limit: "voxel lighting is too coarse".
  - *Final gather* (p. 138–169): one path per pixel is unaffordable and screen-space denoisers cost full resolution;
    instead screen probes at 1/16 resolution with 8 × 8 directions, a world radiance cache (32 × 32 directions) for
    distant light, filtering in probe space, a temporal filter, and occlusion within 16 pixels applied after it.
  - *Emissive* (p. 18, 164, 197): emissive surfaces light the scene through the gather, "there is a limit to how small
    and bright"; the night mode of "The Matrix Awakens" is lit only by emissive meshes and is "an absolute stress
    test", answered by the world cache; "explicit sampling of emissive" is future work.
  - *Reflections* (p. 175–190): stochastic rays with spatial reuse, temporal accumulation and a bilateral filter;
    roughness 0.4 to 1 reuses the screen probes (50–70 % of the reflection cost saved); glossy rays are shortened and
    finish in the world cache; glass gets a front-layer pass, other translucent layers read the world cache.
  - *Cost* (p. 192–194), PlayStation 5, 1080p internal, global field only:

    | | High, 1/16 rpp gather, 1/4 rpp reflections | Epic, 1/4 and 1 rpp |
    |---|---|---|
    | "Lumen in the Land of Nanite" | surface cache 0.47, gather 2.07, reflections 0.23: **2.77 ms** | **4.63 ms** |
    | "Lyra" | 0.36, 1.65, 2.28: **4.29 ms** | **8.70 ms** |

    Tracing alone (p. 134–136): the final gather's rays 0.94–1.83 ms, reflection rays 0.04–1.76 ms.
- **Wright, "Radiance Caching for Real-time Global Illumination"**, SIGGRAPH 2021 Advances (slide numbers): probes
  placed on pixels every 16, refined to 8 and 4 where interpolation fails (s. 34–36); rays guided by last frame's probe
  radiance times the BRDF (s. 43–52); a 3 × 3 filter in probe space stands for 48 × 48 on screen (s. 57); world probes
  connected by shortening screen-probe rays, with a sphere-parallax correction and a depth test against leaks
  (s. 67–82); cost at 1/2 rpp, PlayStation 5, 1080p: world cache 0.53, placement 0.13, ray generation 0.35, tracing
  1.07, probe filter 0.24, interpolate and integrate 0.62, temporal 0.32, bent normal 0.39: **3.74 ms**; at 1/8 rpp
  **2.15 ms** (s. 102–103).
- **Unreal Engine documentation.** [Lumen Technical Details](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine):
  the global field alone is the default software mode; the scene covers 200 m; walls under 10 cm leak; only rigid
  meshes and landscape are in it; "Lumen Global Illumination cannot be used with Static Lighting in lightmaps"; "Lumen
  is not compatible with Forward Shading"; view modes. [Lumen Performance Guide](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-performance-guide-for-unreal-engine):
  8 ms and 4 ms budgets at 1080p for 30 and 60 fps; each quality level costs about half the one above; **Medium uses
  an Irradiance Field Gather** (world probes with pre-computed irradiance and probe occlusion) and SSR plus "rough
  specular from Lumen GI"; pixels under roughness 0.4 trace reflection rays; the field "caches movable and static
  objects separately".
- **Godot 4 SDFGI** (MIT; `master` at `06540d0`, the commit 0783 read), `servers/rendering/renderer_rd/`:
  `environment/gi.h:560-569` (128³ cascades, a probe every 8 cells, 6 × 6 octahedral probes), `gi.cpp:434, 481-496`
  (an `R8` distance volume; light as RGBE in `R32_UINT` with two anisotropy textures), `gi.cpp:1194-1249` (cascades
  scroll with the camera and redraw only the entering region), `gi.cpp:1286-1300` (dynamic lights spread over 1 to 16
  frames), `gi.cpp:1324` (4 to 128 rays a probe), `gi.cpp:2065-2110` and `shaders/environment/sdfgi_preprocess.glsl:275-445`
  (the field comes from **rasterising geometry into voxels**, then jump flooding),
  `sdfgi_integrate.glsl:189-235, 271-287` (probe rays sphere-trace cascade by cascade and read the sky on a miss),
  `gi.glsl:192-286, 368` (pixels blend probes; reflections under roughness 0.2 trace the field). Its documentation:
  "supports dynamic lights, but not dynamic occluders or dynamic emissive surfaces"; "sharp reflections are only
  visible on opaque materials".
- **Godot VoxelGI** (`gi.glsl:485-531`, `voxel_gi.glsl`): cone tracing through a baked voxel volume placed by hand.
- **Majercik et al., "Dynamic Diffuse Global Illumination with Ray-Traced Irradiance Fields"** (JCGT 8(2), 2019) and
  **RTXGI** (`NVIDIAGameWorks/RTXGI-DDGI` at `f33e496`, `docs/DDGIVolume.md`): irradiance in 6 × 6 octahedral texels
  with a border and distance moments in 16 × 16 per probe, 256 rays a probe in its examples, relocation and
  classification of probes, scrolling volumes. Licence: NVIDIA RTX SDKs, not MIT: ideas only.
- **AMD FidelityFX Brixelizer and Brixelizer GI** (FidelityFX SDK `v1.1.4`, MIT; `docs/techniques/brixelizer.md`,
  `brixelizer-gi.md`): sparse distance-field cascades built from triangles each frame; because the field has no
  materials, "an internal radiance cache … populated by the previous frames' lighting output"; 8 × 8 screen probes
  feeding SH per brick. From `v2` the SDK's newer pieces ship as binaries (0783's note); `v1.1.4`'s HLSL is MIT.
  **GI-1.0** (Capsaicin) is a hardware-ray-traced two-level cache and doesn't apply.
- **Sannikov, "Radiance Cascades"** (draft, 2025-04 build): §4.5 and §5: the shipped form (Path of Exile 2) is
  screen-space only, 3 ms on a GTX 1050; with world-space intervals traced through an analytic SDF "each frame takes
  about 30–50 ms … on RTX3060", and world-space intervals cost "an order of magnitude" more than screen-space ones.
- **Brinck et al., "Global Illumination Based on Surfels"** (EA SEED, SIGGRAPH 2021 Advances): surfels are spawned
  from the G-buffer as geometry comes into view (p. 14–17) and lit with hardware rays (p. 62); about 7 ms on a
  PlayStation 5 in a large scene (p. 186).

## Decision

On WebGPU, with the tier's `globalIllumination` on, **indirect diffuse light, sky light and reflections are computed
each frame by tracing rays against a global distance field**, in the shape of Lumen's software path at its 60 fps
setting (global field only), with Lumen 5.0's voxel lighting as hit lighting, in our forward renderer:

1. **Mesh fields** are built at import by a Rust core (§1).
2. **The global field** merges them into 4 camera clipmaps on the GPU, updating only what scrolled in or moved (§2).
   It serves this record, 0783's shadow rays (§3), and later fog, particles and anything else that asks.
3. **Voxel lighting** holds the light leaving the scene's surfaces, lit a share a frame by the sun, the local lights,
   the sky, emissive materials and last frame's bounce (§4).
4. **World probes** gather that light on a clipmap grid. They are the whole of the `low` setting, the distant light of
   the higher ones, and what blended surfaces and fog read (§5).
5. **Screen probes** gather it per pixel neighbourhood at internal resolution into two lighting textures that opaque
   materials read (§6).
6. **Reflections** trace screen first, then the field (§7).

Baked lightmaps, baked probe volumes, SSGI and SSR are the WebGL2 path and the path of the lower tiers; nothing is
removed (§8).

Two renderer-neutral, raw-WebGPU modules on `render/gpuKernels/`, beside `render/vsm/`, `render/clusters/` and
`render/manyLights/`: **`src/engine/render/distanceField/`** (the field: stable, and imported by `gi/` and
`manyLights/`, never the reverse) and **`src/engine/render/gi/`** (lighting, probes, gather, reflections). The import
side is `src/engine/models/distanceField/` over `native/meshsdf/`. The Babylon side is two frame-graph tasks, two
feeds and the receiver plugin.

**Why this can run in a forward renderer** when Lumen can't: the geometry pass already gives depth, normals, roughness
and specular colour before shading, so the gather is a pre-pass that writes lighting textures the forward materials
read, the form 0783 §1 chose for local lights.

### 1. Mesh fields, at import

- **Where:** a pure-Rust core, `native/meshsdf/` (crates `msdf-core`, `msdf-wasm`), its own Cargo workspace like the
  other cores. It runs in the editor's import worker (`models/lod/worker.ts`, a `distanceField` request beside `lods`,
  `lightmapUvs` and 0781's `clusters`), inline in the export, and natively and threaded in the desktop editor, the
  way the lightmap baker runs (0690, 0695; `native/lightbake/Cargo.toml:1-9`). `npm run build:meshsdf` writes
  `src/engine/models/distanceField/wasm/`, committed. Games never load the builder.
- **Why Rust here when 0781 chose TypeScript:** 0781's builder wraps a C++ library; this one is our own loop over a
  BVH, and the repo already has that BVH in pure Rust (`lb-core/src/bvh.rs`: binned SAH, depth-first, Möller–Trumbore
  triangles). `msdf-core` depends on `lb-core` by path for `bvh` and `math`, and `lb-core` gains one function, the
  closest point on the triangles to a point. If that coupling is unwanted, the BVH moves to `native/common/`.
- **The build** (Lumen p. 34, 47):
  1. Voxel size `max(longest side / resolution, 0.05 m)`; `resolution` defaults to 64 and never passes 128.
  2. Per voxel, the distance to the nearest triangle by a closest-point walk of the BVH.
  3. The sign: 64 rays from the voxel; inside where more than half hit back faces. A mesh with open or one-sided
     parts gets a virtual surface 4 voxels behind its faces. Cutout and two-sided submeshes are marked in a per-mesh
     `coverage` (§2, foliage).
  4. Stored as one byte per voxel, −4 to +4 voxels, plus one half-resolution mip.
- **Stored** beside the model as `<model>.sdf` (format `myco.meshsdf@1`, an import companion like `.lightmapuv`,
  0695 §1: committed, moved and deleted with its model, hidden from the Assets panel), one entry per mesh keyed by the
  mesh's hash and the settings, the bytes coded with meshoptimizer's codec. The export puts it in `.mycomesh`. A game
  loading a model from its file reads the companion; a mesh without a current entry is left out of the field with one
  warning (0695 §2's rule).
- **Import setting** `ImportSettings.distanceField: { resolution: number; twoSided: boolean } | "off"`, default
  `{ resolution: 64, twoSided: false }`. It is on by default, unlike clusters (0781): a mesh missing from the field is
  a hole light leaks through.
- **What gets a mesh field:** static triangle meshes with opaque or cutout surfaces. Skinned meshes, morph targets
  and vertex-animated materials don't (Lumen: rigid meshes only). Built-in shapes (cube, sphere, cylinder, capsule,
  plane) are **analytic**: a formula in the merge kernel, no volume (`distanceField/shapes.ts`, a WGSL library with a
  JavaScript mirror). **Terrain** is merged from its heightmap (Lumen's second primitive, p. 33, 37).
- **Which renderers are in the field:** every enabled `MeshRenderer` whose mesh has a field, unless its new
  `distanceField: boolean` (default true; Unreal's "Affect Distance Field Lighting") is off. Detail meshes (grass) are
  off by rule.
- **Size, estimated:** a 64³ mesh is 262 KB raw; boxes and walls stay exact at any resolution, because the distance
  to a plane is linear and trilinear filtering reproduces it. Spike S0 measures build time and bytes for the tech
  demo's and the night city's meshes.

### 2. The global field

`distanceField/` holds an instance table, an atlas of mesh fields and the clipmaps.

- **Clipmaps:** 4, of `fieldSize`³ voxels (tier; 256 on High and Ultra), `r8unorm`, −4 to +4 voxels, with mips 1 and
  2. Voxels of 0.2, 0.4, 0.8 and 1.6 m: clipmap 0 is 51 m across, clipmap 3 reaches 205 m from the camera (Lumen's
  200 m). Each is addressed toroidally (a world voxel always lives at the same texel, as 0782's sun levels), so a
  camera step re-merges only the bricks that entered. A clipmap's origin snaps to whole bricks. Mip 2 is the coarse
  field that skips empty space (Lumen's quarter-resolution mip, p. 42).
- **Dense, not sparse.** Lumen stores sparse bricks behind a page table. Dense costs 77 MB at 256³ against an
  estimated 10–20 MB sparse, and saves a table read at every step of every ray, which is where the frame's time goes
  (§10). S1 measures both; sparse is an open question, not a change of contract.
- **Instance table** (`distanceField/instances.ts`, a storage buffer, one 96-byte row an instance): the inverse world
  matrix, the mesh field's atlas box or the analytic shape and its size, the largest and smallest scale, `coverage`,
  flags, and the row of its GI material (§4). Fed by the render scene's proxies on the render thread (0754,
  `babylon/distanceFieldFeed.ts`); a row is uploaded when it changes.
- **Mesh-field atlas** (`distanceField/atlas.ts`): `r8unorm` 3D textures of at most 256³ each (the default limit),
  boxes placed by a shelf allocator; a mesh is uploaded when its first instance comes within the field and dropped
  when the last leaves (Lumen's streaming, p. 35). Budget by tier (64 MB on High); over budget, the farthest meshes
  drop to their half-resolution mip, then out, with a counter.
- **Merging** (`distanceField/merge.ts`, per dirty brick): the instances overlapping the update region are culled on
  the render thread from the scene's flat arrays; a GPU pass culls them again per brick (box against brick, then the
  mesh field sampled at the brick's centre, Lumen's "sample SDF for fine culling", p. 41); each voxel takes the
  minimum over its brick's instances of the mesh field (or shape, or heightmap) at the voxel, times the instance's
  smallest scale, bounded below by the distance to the instance's box (Lumen's rule for non-uniform scale, p. 42).
  Clipmaps 2 and 3 read the mesh fields' mips and skip instances smaller than a voxel.
- **Moving objects.** No flag marks an object static. An instance is *still* until its row's matrix changes, then
  *moving* until it has been still for 30 frames (the rule 0741 and 0782 use for casters). A brick that a moving
  instance touches has its still content copied once into a **stash** (a pool of bricks) and is from then on rebuilt
  each frame as *stash, then the moving instances over it*: the cost of a moving car is its own bricks, not the
  buildings around it. This is Lumen's separate static and movable caches (p. 41), kept only where something moves:
  about 8 MB for 16,384 stashed bricks in place of a second copy of every clipmap. When the last mover leaves, the
  stash is copied back and freed.
- **A still instance that is added, removed or teleported** dirties its bricks' still content; they re-merge from
  scratch.
- **Budgets a frame** (tier): `bricksPerFrame`. Over it, clipmaps update nearest first and far clipmaps on alternate
  frames (Lumen, p. 41). A camera cut rebuilds everything over several frames (67 M voxels at 256³; estimated 15–20
  frames at the High budget), nearest clipmap first; until a brick is valid, rays through it answer *unknown* (§3).
- **Writing `r8unorm` from compute** needs `texture-formats-tier1`. Without it the merge runs as render passes into
  the clipmap's slices (a quad per slice, scissored to the dirty bricks), or writes a staging buffer copied in with
  `copyBufferToTexture`. S1 picks; the kernel's maths is shared.
- **Skinned characters** are not in the field. They shadow and occlude through screen traces (§6) and virtual shadow
  maps (0782), as in Lumen (p. 24). Capsules for them are an open question.
- **Foliage and cutout:** an instance's `coverage` under 1 lowers the expand of §3 and lets rays pass stochastically
  (Lumen p. 53). First build: cutout meshes write full coverage and detail meshes are out.

### 3. Tracing, and what 0783 gets

`distanceField/traceShader.ts` is a WGSL library with its bind-group entries declared by a layout object a caller
appends to its own group (4 clipmap textures, one linear sampler, one uniform block: each clipmap's snapped origin,
voxel size and valid box). It replaces the stub of 0783's `manyLights/visibility.ts`.

```wgsl
// Distance to the nearest surface in metres at a world point, from the finest valid clipmap; large outside the field.
fn fieldDistance(p: vec3f) -> f32
// The voxel size of the clipmap fieldDistance reads at p (0783 §4a: its screen trace covers the first two voxels).
fn fieldVoxelSize(p: vec3f) -> f32
// The surface normal near p, from 6 taps.
fn fieldNormal(p: vec3f) -> vec3f
// 0783 §8. A shadow ray from origin to target. `blocked` is 0..1: the smallest distance / travelled seen along the
// ray against coneTan (Unreal's distance-field soft shadow); `known` is false where the ray left the field or
// crossed bricks that are not yet valid.
struct FieldVisibility { blocked: f32, known: bool }
fn traceDistanceField(origin: vec3f, target: vec3f, coneTan: f32) -> FieldVisibility
// A radiance ray. `t` is the hit distance; `hit` false means it left the field (the caller reads the sky) or ran out
// of steps past maxT.
struct FieldHit { t: f32, hit: bool, steps: u32 }
fn traceFieldHit(origin: vec3f, dir: vec3f, maxT: f32, expand: f32) -> FieldHit
```

- **The march:** clipmap by clipmap from the finest that holds the point (Lumen p. 43; Godot
  `sdfgi_integrate.glsl:206-235`); each step reads the coarse mip and, within its band, the fine level; a step is
  never under half a voxel; at most `fieldSteps` (64; 32 at `low`).
- **Bias** (Lumen p. 49–51): rays start outside the surface by the caller's offset; the surface is expanded by up to
  half a voxel, growing linearly from zero at the origin so contact isn't lost; reflection rays use
  `min(maxExpand, distance to surface)`. Shadow rays fade the expand out before the target.
- **What is in it,** for 0783: still and moving rigid meshes, analytic shapes and terrain; not skinned meshes, not
  detail meshes. Its extent: clipmap 3's box. Its finest voxel: 0.2 m near the camera, so 0783's screen trace is
  0.4 m there.
- **0783's budget** (about 1.6 M rays of at most 64 steps in 1.2 ms): **not confirmed, see §10.** Lumen's gather
  traces a quarter to a half of that many long rays in 0.94–1.83 ms on a PlayStation 5 (p. 134–136, 192). Shadow rays
  are shorter and stop at any hit, so 1.2 ms is the low end of an estimate of 1.2–2.4 ms. Spike S2 measures it; the
  levers are `fieldSteps`, and reading only the coarse mip past 8 m.
- **Other callers** get the same library: fog and particles may read `fieldDistance` later.

### 4. Voxel lighting: the light leaving surfaces

A field hit has no material. Lumen's answer is the surface cache; where its global field is hit it reads voxel
lighting merged from the cache (p. 80). We build the voxel lighting directly, and leave cards for later (see
Alternatives and wave 6).

- **Clipmaps:** 4, aligned with the field's, `voxelSize`³ voxels (tier; 64 on High: voxels of 0.8, 1.6, 3.2 and
  6.4 m), **six faces a voxel** (±X, ±Y, ±Z, as Lumen p. 80 and Godot's anisotropy textures), so the two sides of a
  wall thinner than a voxel hold different light. Two volumes each, the faces' slabs side by side:
  - **`voxelSurface`** (`r32uint`): which instance a face sees and how deep, 24-bit instance and 8-bit depth, Lumen's
    visibility buffer (p. 81). Written with the field: when a brick is merged, each face of its lighting voxels
    traces one ray inward through the field and the brick's instances are tested at the hit for the nearest. Cached
    exactly as the field is, stash included.
  - **`voxelRadiance`** (`rgba16float`, filtered by the sampler): the diffuse light leaving the face, pre-exposed
    (0707), with a coverage weight in alpha (Lumen p. 80: "normalize using weights from alpha").
- **GI materials** (`gi/materials.ts`, a storage buffer row per instance): albedo, emissive radiance and flags. The
  rule for a material's two colours is the lightmap baker's (`plugins/lightmaps/editor/sceneInputs.ts:79-94`: its
  constant colours), moved into an engine library both use, extended with the average of the albedo and emissive
  textures computed once per texture. An instance with several materials takes their area-weighted mean. A row is
  uploaded when a material value changes, so **a flickering sign or a tinted instance costs one row**, not a
  re-voxelisation: the surface volume names the instance, and the light is computed from its row at lighting time.
- **Lighting** (`gi/voxelLighting.ts`, compute, a share of the faces a frame): clipmap 0 every 2 frames, 1 every 4,
  2 every 8, 3 every 16 (Godot spreads its lights over 1 to 16 frames the same way, `gi.cpp:1286-1300`), empty faces
  skipped at the first load; about 150,000 lit faces a frame on High, estimated. For each face:
  - **The sun:** its irradiance times one field shadow ray (a cone of the light's `lightSize`) times the cloud shadow
    map (0723). Virtual shadow pages aren't used: they exist only where the screen needs them.
  - **Local lights:** the rows of 0783's light table (`manyLights/lightTable.ts`, fed whenever either system is on),
    binned into a world grid per clipmap (`gi/worldLightGrid.ts`); each face samples `voxelLights` of its cell's
    lights by 0783's reservoir pick (`manyLights/samplingMath.ts`) and traces a field shadow ray for each; the result
    is blended into the face over frames. Lumen takes the first 8 lights of a tile (p. 75); a sampled pick keeps the
    cost flat at 1,000 lights.
  - **Emissive:** the instance row's emissive radiance.
  - **Bounce and sky:** the irradiance of the world probes (§5) at the face, so each frame adds a bounce (Lumen's
    feedback, p. 76; Godot's `bounce_feedback`).
  - `voxelRadiance = albedo × (sun + lights + probes' irradiance) + emissive`, lights in the frame's units (0686).
- **Reading it** (`gi/hitLighting.ts`, WGSL): at a hit, three filtered samples of the faces the hit's normal looks
  out of, weighted by the normal and normalised by coverage (Lumen p. 80). A hit with no coverage returns the world
  probes' irradiance at the point in grey: lost energy rather than a leak (Lumen p. 7).
- **Emissive response:** a row change marks its instance's faces for the next update, ahead of the rotation.

### 5. World probes

`gi/worldProbes.ts`. Four clipmaps of `probeGrid` probes (tier; 32 × 16 × 32 on High), one every 8 field voxels
(Godot's `PROBE_DIVISOR`): 1.6 m apart in clipmap 0, half as tall as wide (Godot's Y scale exists for the same
reason).

- **A probe stores** radiance and hit distance in an 8 × 8 octahedral map with a border (`rgba16float`), the same 64
  directions as a screen probe so the two connect texel to texel (Wright 2021 s. 33), and its irradiance as L1 SH.
- **Updating** (Lumen p. 163; Wright 2021 s. 77–79): each frame `probesPerFrame` probes are chosen by a GPU priority
  (new after a scroll first, then near surfaces and in or near the view, then the longest unvisited), each traces
  `probeRays` field rays with `traceFieldHit`, reads `hitLighting` or the sky, and blends into its map with a
  hysteresis that shortens where the new light differs (DDGI's). Fixed cost, variable latency.
- **Placement** (DDGI's relocation and classification; Lumen's Medium debug view shows the same): a probe inside
  geometry (`fieldDistance < 0`) moves along the field's normal by up to half a spacing; one that stays inside is
  invalid, isn't traced, and is left out of interpolation. Probes farther than two spacings from any surface are
  traced at a quarter of the rate.
- **The sky:** a ray that leaves the field reads the scene's environment (the map Babylon binds; a physical sky's,
  0725) at a mip matched to the ray's solid angle (Godot reads mip 2, `sdfgi_integrate.glsl:278`). Sky occlusion is
  therefore traced, not baked.
- **They present themselves as probe volumes.** Each clipmap publishes its SH as one `RGBA16F` 3D texture in 0687's
  packed layout (`render/probeVolume/pack.ts`), and `render/probeVolume/selection.ts` gains a source port: baked
  volumes, or the 4 clipmaps. Everything that reads probe volumes today then reads dynamic light with no new shader
  code and no new sampler: **blended and transmissive surfaces, water, particles, other-size targets**
  (`probeVolumePlugin.ts`, at most 4 volumes: the 4 clipmaps) and **volumetric fog** (0728's per-froxel ambient).
- **Leaks:** the forward lookup keeps 0687's normal offset, and invalid probes are filled from valid neighbours as
  baked ones are. The compute gathers (§6) also test the probe's stored hit distance toward the point (Wright 2021
  s. 82).

### 6. The final gather

**`low`: world probes only** (Lumen's Medium, the Irradiance Field Gather). No screen pass: opaque materials read the
clipmap volumes through the forward lookup of §5 like every other surface. It needs no temporal accumulation, so it
runs with SMAA. Specular stays with reflection probes and SSR, the probes normalised as in §7.

**`medium` and `high`: screen probes** (`gi/screenProbes.ts`, `gi/gather.ts`; per camera, before its render pass, at
internal resolution, after 0783's pass):

- **Placement** (Wright 2021 s. 34–37): one probe on a pixel of every 16 × 16 cell, the pixel jittered each frame; at
  `high`, extra probes at 8 pixels where a pixel's four neighbours fail the plane-distance test, up to half as many
  again, stored after the grid. 6,420 grid probes at 1707 × 960.
- **Rays:** an 8 × 8 octahedron a probe. `medium` traces half of each probe's directions a frame (1/8 rpp, about
  205,000 rays), `high` all (1/4 rpp and up). Directions are chosen by the product of the BRDF's and last frame's
  reprojected probe radiance, culling the least likely and supersampling the most (s. 43–52). This is what makes a
  small bright sign findable: once seen, it is sampled every frame.
- **Tracing,** each ray in order (Lumen p. 22–27, 46):
  1. **Screen trace** through 0783's depth chain (`manyLights/depthChain.ts`), at most `screenSteps`, reading last
     frame's finished opaque colour at the hit, reprojected. It catches what the field lacks: skinned characters,
     detail, contact. It stops at the last unoccluded point when it passes behind a surface or leaves the screen.
  2. **Field trace** from there, to `probeTraceDistance` (tier; 16 m on High, Lumen's 2–16 m range, p. 168): a hit
     reads `hitLighting`.
  3. **World probes** past that distance: the radiance of the nearest probes in the ray's direction, corrected for
     parallax and tested against their hit distance (s. 70–82).
  4. **Sky** when the ray left the field.
- **Probe-space filter:** each probe's map gathers the matching texels of its 3 × 3 neighbours, weighted by depth and
  by the angle error of the neighbour's hit seen from this probe (s. 57–58).
- **Interpolate and integrate** (full internal resolution): each pixel takes its four probes weighted by plane
  distance, with a per-pixel jitter (s. 39), and integrates the 64 directions against its normal for diffuse; for
  roughness above `maxRoughnessToTrace` it also importance-samples its GGX lobe from the same maps for specular
  (Lumen p. 183).
- **Temporal filter:** reprojected by the geometry pass's velocity, rejected on depth and normal, faster where rays
  hit fast-moving things or the light changed (s. 98–100). Histories reset on a cut (`render/temporalHistory.ts`) and
  are viewport-aware (0780 §2.2).
- **Contact detail** stays with the ambient occlusion pass we already run, which multiplies the irradiance in the
  material (Lumen's own short-range term is a screen bent normal, s. 94–95; ours is an open question).
- **Outputs,** pre-exposed, `rg11b10ufloat` where renderable, else `rgba16float`: **`giDiffuse`** (irradiance, no
  albedo) and **`giSpecular`** (incoming radiance for the pixel's lobe, no BRDF; §7 writes it for smooth pixels).
- **Receivers** (`babylon/giMaterial.ts`): opaque and cutout materials replace the environment's irradiance with
  `giDiffuse` at the `irradiance` point and the environment's radiance with `giSpecular` at `probeReflection`
  (`pbrInjection.ts`), so Babylon's energy conservation, albedo, ambient occlusion and environment BRDF apply as they
  do to probes. Hair, skin and eye take the same irradiance. A second specular lobe (clear coat) uses `giSpecular`
  too; see Open questions.
- **The finished opaque colour is kept for the next frame** with a mip chain (`babylon/sceneColorHistory.ts`),
  replacing SSGI's own history copy. 0779's scene-colour copy is the same image when a transmissive draw exists.
- **The upscaler** (0780) is the last filter, as for 0783.

### 7. Reflections

`QualityTier.tracedReflections`, `gi/reflections.ts`, the same pre-pass, after the gather.

- **By roughness** (Lumen p. 182–184; the performance guide's 0.4):
  - above `maxRoughnessToTrace` (0.4): no ray; the gather's maps (§6);
  - at or below it: one ray a pixel at `high`, one per 2 × 2 at `medium`, GGX-sampled (visible normals), in 8 × 8
    tiles that are skipped where no pixel qualifies (p. 186).
- **Each ray:** screen trace first (the depth chain, last frame's colour, mips by roughness and distance); then the
  field with the reflection expand of §3; a hit reads `hitLighting` plus the hit instance's emissive; past
  `reflectionTraceDistance` or on a glossy ray's miss, the world probes (p. 184); then the sky.
- **Denoise** (p. 175–181): spatial reuse of neighbours' hits weighted by this pixel's BRDF, temporal accumulation
  reprojected by the hit's distance, a bilateral pass where variance is high or history is new, into `giSpecular`.
- **What a field hit looks like:** coarse. Voxel lighting is 0.8 m at best, so an off-screen building reflects as
  blocks of its mean colour. That is right for glossy and rough surfaces and wrong for mirrors (Lumen says the same of
  its software path, p. 55, 133). On-screen reflections are exact through the screen trace.
- **With `tracedReflections` off** and GI on: Babylon's SSR task stays as it is (0687, 0752), and its misses fall on
  the gather's rough specular or the normalised probes (Lumen's Medium: SSR plus rough specular from GI).
- **Blended surfaces, glass and water** (0779 §4: no SSR or SSGI; 0764; 0778): no rays. Diffuse from the world probes
  (§5). Specular from their reflection probe or the environment as today, added over alpha (0778), **scaled by the
  world probes' irradiance over the cube's own irradiance in the reflected direction** (HDRP's reflection probe
  normalisation), so a baked cube darkens when the lights go out. A front-layer pass for glass (Lumen p. 189) is not
  built, the call 0783 §7 made; it is one open question for both records.
- **Reflection probes stay** (0054, 0110, 0697): the sharp source for blended surfaces, the WebGL2 path, and `low`.
  Their captures read the world probes through the forward lookup.

### 8. How it composes with what exists

| | WebGL2, or `globalIllumination` off | `low` | `medium`, `high` |
|---|---|---|---|
| Lightmaps (0690) | read | **not read** | **not read** |
| `baked` lights | in the lightmap | lit at run time | lit at run time |
| Baked probe volumes (0687) | read | replaced by the clipmaps | replaced by the clipmaps |
| SSGI (0687) | by tier | not planned | not planned (its job is the gather's screen trace) |
| SSR (0687, 0752) | by tier | by tier | by tier, or not planned with `tracedReflections` |
| Reflection probes | read | read, normalised | blended surfaces and misses, normalised |
| Ambient occlusion | as today | as today | as today, on `giDiffuse` |
| Fog ambient (0728) | baked volumes | clipmaps | clipmaps |
| The sun, local lights | 0782, 0783, 0079 | unchanged | unchanged |

- **Lightmaps and dynamic GI don't mix**, Unreal's rule. A lightmap holds bounced light and, for `baked` lights, the
  direct light too; adding traced light to it counts both twice. With GI on, a scene's lightmaps are inactive for the
  frame graph: materials compile without `MYCO_LIGHTMAP`, and the rig lights `baked` lights at run time
  (`babylon/lighting.ts:581-583`'s test gains the condition).
- **A scene can keep its bake:** `Environment.indirectLighting: "auto" | "baked"` (default `auto`). `baked` turns
  dynamic GI off for that scene on every tier, for a scene whose bake was tuned (the tech demo's tavern). The field
  still exists there for 0783.
- **Cameras without the pass** (render-texture cameras, probe captures, orthographic and MSAA cameras, 0783 §1's
  list) read the clipmaps through the forward lookup.
- **One field per frame graph,** centred on its first camera that has the pass (the game camera; the scene view when
  it is alone). Other cameras read it where they overlap it.
- **Requires** the geometry pass with normals and reflectivity; `medium` and `high` require antialias `taa` (the
  upscaler). The plan asks for them.
- **Pass order** (0779 §2): step 3 gains, after 0783's pass, `gi` then `giReflections`; step 6 loses `ssgi` and, with
  traced reflections, `ssr` (`passPlan.ts:169-170`). The field's and the world's updates (`distanceField`,
  `voxelLighting`, `worldProbes`) run once a frame before the first camera.

### 9. Settings

**`QualityTier.globalIllumination: "off" | "low" | "medium" | "high"`** and **`QualityTier.tracedReflections`** of the
same type (`ScreenEffectQuality`, `core/graphics.ts:30`). Defaults: Low `off`, `off`; Medium `low`, `off`; High
`medium`, `medium`; Ultra `high`, `high`. A stored tier reads `off` for both, so projects look as they do; both
migrate through `RENDERING_KEYS` (`core/graphics.ts:324`). On WebGL2 both read as `off`. The rest follows
(`render/gi/giRules.ts`):

| | Field | Mesh atlas | Voxel lighting | World probes: grid, a frame × rays | Screen probes | Reflections |
|---|---|---|---|---|---|---|
| `low` | 4 × 128³ | 32 MB | 48³ | 24 × 12 × 24, 1,024 × 32 | — | — |
| `medium` | 4 × 256³ | 64 MB | 64³ | 32 × 16 × 32, 2,048 × 32 | 16 px, 1/8 rpp | 1 ray per 2 × 2 |
| `high` | 4 × 256³ | 96 MB | 80³ | 32 × 16 × 32, 4,096 × 64 | 16 px + adaptive, 1/4 rpp and up | 1 ray a pixel |

When only 0783 needs the field (GI off, `manyLights` on), the field runs at 4 × 128³ with no voxel lighting or probes.

### 10. Budgets (estimates until the wave-0 spikes)

**Rays a frame against the field,** `medium`, 1707 × 960 internal:

| Caller | Rays | Length |
|---|---|---|
| 0783's shadow rays (its §8) | about 1,600,000 | to the light, mostly under 20 m |
| Voxel lighting's shadow rays | about 450,000 (150,000 faces × sun and 2 lights) | to the light |
| Screen probes | about 205,000 | 16 m, then probes |
| World probes | 65,536 | 205 m |
| Reflections | up to 410,000; 10–40 % of that on a street | 60 m |

0783's rays are two thirds of the field's work. The field's resolution and step cap are set by them first.

**Time,** GPU, the owner's Radeon 8060S (0730), 1440p output, upscaling Quality, `medium`, night city. Basis: the two
talks' PlayStation 5 figures at 1080p, taken as they are (21 % fewer pixels here, set against WebGPU's missing wave
operations and async compute), as 0783 §9 did.

| Step | Estimate | Basis |
|---|---|---|
| Field: scroll and movers, walking | 0.3 ms | No published figure; 1–2 M voxels a frame over at most 8 instances each |
| Field: camera cut | ≤ 1.0 ms a frame for 15–20 frames | `bricksPerFrame` caps it |
| Voxel lighting | 0.5 | Lumen's surface cache: 0.36–0.47 (p. 193–194) |
| World probes | 0.5 | Wright 2021: 0.53 (s. 102) |
| Screen probes: place, generate, trace, filter | 1.3 | s. 102: 0.13 + 0.35 + 1.07 + 0.24 at 1/2 rpp; s. 103: 2.15 in all at 1/8 |
| Interpolate and integrate | 0.6 | s. 102: 0.62 |
| Temporal filter | 0.3 | s. 102: 0.32 |
| **Diffuse total** | **≤ 3.5 ms** | Lumen High: 2.0–2.5 for surface cache and gather |
| Reflections | 0.3 (dry, rough) to 2.3 (wet street) | Lumen High: 0.23 and 2.28 (p. 193–194) |
| **Total** | **3.8 to 5.8 ms** | Lumen High: 2.77 to 4.29 |
| Scene-colour history and mips | 0.2 | |

`high` at Ultra's native 1440p (2.25 times the pixels, four times the rays): Lumen's Epic figures scaled give 8–15 ms.
Ultra is not a 60 fps setting with reflections on a wet street; dynamic resolution (0780 Part 2) is the valve.

**What it removes** (not yet measured, spike S4): the SSGI pass, Babylon's SSR task, 4 probe-volume samplers in every
lit material, and on lightmapped meshes two atlas reads.

**The three systems together.** 0782 budgets 2.2 ms, 0783 5.0 ms with the field, this 3.8–5.8 ms: 11–13 ms of a
16.6 ms frame before geometry, shading and post. A PlayStation 5 holds 60 fps with Lumen at 4 ms. The program has to
find its 60 fps setting across the three, and G0 is where it starts.

**CPU (render thread):** ≤ 0.3 ms: changed instance and material rows, the region cull for dirty bricks, atlas
uploads spread over frames, a fixed list of dispatches; no per-frame allocation.

**Memory, estimates,** `medium` at 1707 × 960:

| | MB |
|---|---|
| Field, 4 × 256³ with mips | 77 |
| Brick stash | 8 |
| Mesh-field atlas (budget) | 64 |
| Voxel lighting, 4 × 64³ × 6 faces: surface 25, radiance 50 | 75 |
| World probes: 65,536 × 800 bytes, and SH | 54 |
| Screen probes: traced, filtered, last frame | 15 |
| Screen textures: `giDiffuse`, `giSpecular`, their histories, moments, reflection rays, scene-colour history | 55, or 95 without `rg11b10ufloat-renderable` |
| **Total** | **about 350 to 390 MB** |

That is beside 0782's 97 MB and 0783's 105–145 MB. `low` is about 85 MB. The field alone for 0783 is 9 MB plus the
atlas. Trims G0 can choose: a 192³ field (33 MB), a sparse field, a 32 MB atlas, 48³ voxel lighting (32 MB).

### 11. Debug views and counters

- **Views** (`DebugView`, `renderPolicy.ts:63`, the editor's view menu; `babylon/giDebugView.ts`), named after
  Unreal's where one exists:
  - `fieldDistance`: the global field ray-marched and shaded by its normal (Global Distance Field, Geometry Normals);
  - `fieldMeshes`: each instance's mesh field in a hashed colour, instances with no field in red;
  - `fieldUpdate`: bricks merged this frame, stashed bricks, bricks not yet valid;
  - `giScene`: the field shaded with voxel lighting, faces with no coverage in pink (Lumen Scene, Surface Cache);
  - `giWorldProbes`: probes as spheres showing their radiance; moved probes green, invalid red;
  - `giScreenProbes`: probe positions and their octahedral maps;
  - `giTrace`: which source answered each gather ray: screen, field, world probe, sky;
  - `giDiffuse`, `giSpecular`: the lighting textures alone; `giHistory`: accumulated frames;
  - `giReflectionRays`: pixels that trace a reflection ray in green, others red (Dedicated Reflection Rays).
- **Reference mode** (bench and editor): on a still camera, 256 frames accumulated at 1 ray a pixel with the filters
  off, as 0783 §10's.
- **Counters** (`distanceField/counters.ts`, `gi/counters.ts`, read back late): instances in the field and without a
  mesh field, atlas bytes and meshes dropped, bricks merged, stashed and pending, voxel faces lit, probes traced,
  moved and invalid, rays by caller and by answering source, mean steps a ray, history resets. Profiler rows;
  `RenderStats.fieldInstances`; GPU time per step with timestamp queries.

### 12. How it is measured on the night city (0780 Part 3)

- **A/B flags:** `gi=off|low|medium|high`, `reflections=off|medium|high`, same tier, runs paired with their spread
  (0740's method).
- **Stations,** numbered after 0783 §11's seven:
  8. **Signs only:** the moon, lamps and windows off; the street lit by emissive signs alone (the Matrix night mode,
     Lumen p. 164). Error against reference mode; the noise of small bright emitters.
  9. **Still plaza, everything on:** convergence and steady cost.
  10. **Street walk at 1.5 m/s:** scroll cost; the crowd in screen traces only.
  11. **A car at 15 m/s along an avenue:** bricks merged a frame, pending bricks, light lag at the field's edge.
  12. **A 180° turn in 0.5 s:** screen history lost; frames until 90 % of the reference's energy (the world probes
      should hold it).
  13. **The neon block, a third of its signs flickering:** frames for the street's luminance to follow a sign.
  14. **The wet avenue:** reflection cost at its worst share of smooth pixels.
  15. **A garage door opening onto a lit interior, and 40 moving cars:** the stash; light through the opening.
  16. **A teleport:** frames until the field and probes are valid.
  17. **The fog street:** froxel ambient from the clipmaps.
- **Recorded:** frame, CPU and GPU ms (p50, p95, p99), GPU ms per step, the counters, and at still poses the relative
  RMSE of `giDiffuse` and `giSpecular` against reference mode (recorded, not gated until a first run sets it).
- **Gates:**
  - **Container (SwiftShader):** field instances, bricks merged and probes traced at the 8 fixed poses within ±3 %
    (fixed seeds); `cpuMs` p50 ≤ ×1.25 baseline.
  - **Owner's machine:** the steps' total within §10 at stations 9–11; station 11 with no pending bricks in clipmap
    0; at most 16 frames to 90 % at station 12; at most 20 frames for station 13's street to reach 90 % of a sign's
    change.
  - **Look:** e2e captures of the plaza, station 8 and the wet avenue with GI off and on, and of `giScene` and
    `giTrace`, compared by eye by the coordinator for leaks, blotches, ghosting and lag (run once, by the
    coordinator).

## Alternatives considered

- **DDGI only** (world probes, nothing per pixel). It is this record's `low`, and Lumen's Medium. As the top setting
  it has the look the 2021 talk describes (s. 17): irradiance computed at the probe, not the pixel, so leaks or
  over-occlusion near walls, no indirect shadows finer than the 1.6 m grid, slow response. It also gives no
  reflections. Kept as the cheap tier and the distant light, not the answer.
- **Godot's SDFGI as it is.** Portable (MIT) and proven on mid GPUs. Three things rule it out as the whole design: its
  field is rasterised voxels, so every material would need a voxelising variant drawn into 3D targets and occluders
  can't move ("not dynamic occluders or dynamic emissive surfaces"); its gather is the probe grid, the flat look
  above; and its cascades redraw the scene when the camera moves. We take its cascade bookkeeping, probe spacing,
  light spreading and sky read (cited in §2, §4, §5).
- **VoxelGI** (voxel cone tracing). A baked, hand-placed volume; cones leak or over-occlude by construction (Lumen
  tried cone tracing and dropped it for that, p. 139–141). 0687 rejected it for the same reason.
- **Radiance cascades.** Their strength is no temporal accumulation and no noise. The form that ships (Path of Exile
  2) traces screen space only, which SSGI already does; with world-space intervals the paper's own demo takes
  30–50 ms a frame on an RTX 3060 against an analytic SDF and still accumulates over 0.1–0.5 s (§4.5, §5). In ray
  count: cascade 0 alone at half resolution with 16 directions is 6.5 M short rays, thirty times the gather's
  205,000. A screen-space cascade for the near field (in place of ambient occlusion and the gather's screen trace) is
  an open question.
- **Baked only** (lightmaps and probe volumes, more of them). The highest quality per millisecond for static scenes,
  and it stays, per scene. It can't light a night city whose signs flicker, doors open and cars move, and it is what
  the milestone is for.
- **Lumen's surface cache** (cards in a virtual atlas, captured at run time, lit in texture space) as hit lighting.
  The higher-quality answer, and what makes Lumen's reflections textured. It needs a card builder, a capture path
  through Babylon's materials for every mesh, a paged atlas with GPU feedback, and a way to find the card from a
  global-field hit, which Lumen 5.0 itself didn't have (p. 80: it read voxel lighting). Voxel lighting is the part
  that is needed either way; cards feed it later (wave 6) without changing a contract.
- **Brixelizer GI's radiance cache fed from the screen** (MIT at `v1.1.4`). No materials needed at all: the cache
  learns from last frame's lit pixels. But a surface never seen is never lit: a sign behind the camera wouldn't light
  the street. Rejected for the night city's first requirement. Its brick-and-AABB-tree field built from triangles
  each frame is an alternative to mesh fields that S1 can compare if the merge is slow.
- **Surfels** (GIBS). Spawned from the G-buffer, so the same blindness to what was never seen, and it is built on
  hardware rays.
- **One path per pixel with a ReSTIR GI or SVGF denoiser.** 1.6 M long rays and a full-resolution denoiser a frame;
  both talks give the case against (2021 s. 18–19; 2022 p. 144).
- **A triangle BVH traced in compute.** Exact hits with UVs, so true hit lighting. Long incoherent rays through a
  two-level BVH are the slow case even with hardware (Lumen p. 4, 38), moving objects need refits, and 0781's
  clusters would need a proxy. Not at this ray count.
- **A sparse field from the start.** A quarter of the memory; a page-table read on every step. Open question, after
  S1.
- **Runtime field building on the GPU** (voxelise and jump-flood each mesh at load). No import step or file, but a
  load-time cost for every mesh and a second builder to keep equal to the first. Kept as the open question for
  procedural meshes.

## Consequences

**Positive**
- Indirect light, sky occlusion and reflections follow the scene: doors, time of day, lights switching, moving cars.
- Emissive surfaces light the scene with no placed lights; a flickering sign costs one buffer row.
- 0783's lights get off-screen shadows; its "unknown, so lit" leak closes inside 200 m.
- No bake step for scenes that use it; lightmaps and probe volumes become a choice per scene, not a need.
- Fog, glass, water and particles get dynamic ambient light through the code they already run.
- One field serves shadows, GI and reflections, and later fog and particles.
- Four probe-volume samplers and the lightmap reads leave lit materials on these tiers.

**Negative / costs**
- **About 350–390 MB** of GPU memory at `medium`, beside 0782 and 0783.
- **3.8–5.8 ms** at `medium`; the three lighting systems together take most of a 60 fps frame (§10).
- **Everything in the field is rigid.** Characters bounce and block light only where they are on screen.
- **Coarse hit lighting.** Off-screen reflections are 0.8 m blocks of mean colour; a material's texture never reaches
  the bounce; an instance with several materials averages them.
- **Leaks** through walls thinner than about two voxels (0.4 m near the camera, more with distance), and
  over-occlusion from the expand that fights them. Unreal asks for 10 cm walls at a finer field; ours asks for more.
- **Small bright emitters are noisy** until the gather has found them, and lag by the probes' history when they
  flicker.
- **Lag:** light changes take frames to cross the voxel lighting, the probes and the temporal filter; a camera cut
  takes 15–20 frames to rebuild the field.
- **Lighting from geometry-pass data** at internal resolution, softened under upscaling as 0783 notes of its own.
- **An import step and a file for every model** (seconds a model, cached; `.sdf` bytes in the repository), and a new
  Rust core with a wasm module to keep built.
- **Two more raw-WebGPU modules,** about 20 kernels, checkable only in a browser beyond their pure maths.
- **Three looks to keep alike:** baked, `low`, and the screen gather.
- **New public fields:** `MeshRenderer.distanceField`, `ImportSettings.distanceField`,
  `Environment.indirectLighting`, two tier fields.
- **Mesh fields must be authored for:** a building imported as one closed mesh with its rooms inside is a solid block
  to the field (Unreal's "walls, floors and ceilings should be separate meshes").

## Deprecates

On WebGPU with `globalIllumination` on, for cameras with the pass: the SSGI pass, materials' reads of baked probe
volumes and lightmaps, and, with `tracedReflections` on, Babylon's SSR task; the stub in 0783's
`manyLights/visibility.ts`. All stay for WebGL2, for the settings off, and for scenes set to `baked`; nothing is
removed.

## Open questions

- **Dense or sparse field,** and 192³ against 256³: S1 and S2.
- **Skinned characters in the field:** one capsule a character merged as a mover (cheap, grounds the crowd under
  lamps, risks dark blobs), or screen traces only. 0783 asks the same.
- **Emissive meshes as sampled lights** (0783's open question; Lumen's future work, p. 197): a small bright emitter
  becomes a rectangle in 0783's light table and its emissive is left out of diffuse gathers so it isn't counted
  twice. `voxelSurface`'s instance flags carry the bit now; the feature waits for station 8's numbers.
- **Cards** (baked at import by the same Rust core: six orthographic albedo and emissive textures a mesh, found
  through `voxelSurface`'s instance): how much of the reflection and colour-bleed detail they recover.
- **Mirror detail off screen:** the reflection probe's cube looked up through the field hit's position and scaled by
  the voxel lighting there, or nothing.
- **A front-layer pass for glass,** shared with 0783.
- **The second specular lobe** (clear coat) and anisotropy: their own rays, or `giSpecular` as now.
- **A screen bent normal** in place of ambient occlusion on `giDiffuse`, or a screen-space radiance cascade for the
  near field.
- **Foliage:** coverage and stochastic transparency in the field (Lumen p. 53); trees are trunks until then.
- **Procedural and dynamic meshes** (`dynamicMeshes.ts`): a GPU builder at run time, or analytic shapes only.
- **Split screen and several game cameras:** one field per camera, or one shared.
- **Far field** past 205 m (Lumen's is HLOD geometry with hardware rays): a fifth clipmap, or M8's HLOD.
- **Lightmaps as a source:** a lightmapped scene's baked bounce feeding voxel lighting in place of traced bounce.
- **Sharing the depth chain** with 0781 and 0783 (0783's own question), now with a third reader.

## Build plan

Needs 0780's upscaler and benchmark and 0779's split pass. Waves 1 and 2 need nothing else, and wave 2 is what
0783's wave 5 waits for. Wave 3 needs 0783's wave 1 (the light table and sampling maths). Wave 4 needs 0783's wave 2
(the depth chain).

**Wave 0: spikes** (parallel, in `spikes/`, nothing in `src/`; numbers to the build log).
- **S0, mesh fields:** a prototype of the Rust build on the tech demo's and night city's meshes: seconds and bytes
  per mesh in wasm and natively; the sign on open and one-sided meshes.
- **S1, the field:** the three ways to write `r8unorm` 3D (§2) and which adapters expose `texture-formats-tier1` and
  a `maxTextureDimension3D` above 256; the merge at the night city's 6,600 instances: a scroll step, 40 movers, a
  camera cut; dense against sparse sampling.
- **S2, rays:** rays a millisecond for 0783's shadow rays (1.6 M, 64 and 32 steps) and for 16 m and 205 m radiance
  rays, at 256³, 192³ and 128³; leak and over-occlusion captures with the expand rule.
- **S3, the gather:** screen probes at 1/16, 1/8 and 1/4 rpp over the field with emissive-only hit lighting in the
  night city (station 8): noise, and how fast guiding finds a sign; the `low` look.
- **S4, receivers:** opaque PBR reading `giDiffuse` and `giSpecular` at the two points; the clipmaps through
  `probeVolumePlugin.ts`; the cost of what §10 says is removed.
- **S5, reflections:** 1 ray per 2 × 2 and per pixel on the wet avenue with voxel-lit hits; the probe normalisation
  on glass.
- **Gate G0:** the coordinator corrects §9 and §10, picks the field's size and form, answers 0783 §8's budget, and
  sets the three systems' 60 fps setting.

**Contracts** (the lead commits these before wave 1):
- `native/meshsdf/crates/msdf-core/src/lib.rs`: the build's signature and the packed result.
- `models/distanceField/format.ts` (`myco.meshsdf@1`) and `settings.ts` (the import setting's type).
- `render/distanceField/layout.ts`: every record (instance row, clipmap block, brick entry, stash entry, counters) as
  words, and the WGSL structs generated from them, with a test.
- `render/distanceField/index.ts`: the port (`DistanceField`: `setInstances`, `setMeshField`, `encodeFrame`,
  `bindings`, `counters`).
- `render/distanceField/traceShader.ts`: §3's functions, each answering unknown or no hit until wave 2.
- `render/gi/layout.ts`, `render/gi/index.ts` (`GlobalIllumination`: `setMaterials`, `encodeFrame`, `encodeView`,
  `outputs`, `probeVolumes`, `counters`), `render/gi/giRules.ts` (the tier table's type).
- `render/probeVolume/selection.ts`: the source port's type. `core/graphics.ts`: the two fields' types.
  `render/passPlan.ts`: `PassKind` `gi` and `giReflections`, `CameraPassPlan.gi` (types; bodies in T40).

**Wave 1: import and foundations** (parallel; no file shared; new or renderer-neutral files):

| Task | Files | Model |
|---|---|---|
| T1 Field and GI layouts, WGSL structs | `distanceField/layout.ts`, `gi/layout.ts`, tests | **Small** |
| T2 The Rust build: closest point, sign, band, mip, tests | `native/meshsdf/`, `lb-core/src/bvh.rs` (one function) | Lead |
| T3 wasm boundary, build script, worker request, cache | `msdf-wasm`, `native/meshsdf/build.mjs`, `models/distanceField/build.ts`, `models/lod/worker.ts` (one writer) | Large |
| T4 The file format, reader and writer | `models/distanceField/format.ts`, test | **Small** |
| T5 Import setting, companion-path rules, import panel | `scene/importSettings.ts` (one writer), the import panel | **Small** |
| T6 Analytic shapes and the heightmap distance, WGSL with a JavaScript mirror | `distanceField/shapes.ts`, test | **Small** |
| T7 Clipmap maths, pure and mirrored in WGSL: snapping, toroidal addresses, entering bricks, valid boxes | `distanceField/clipmapMath.ts`, test | Large |
| T8 Atlas allocator and streaming rule | `distanceField/atlas.ts`, test | Large |
| T9 Instance table: rows, change tracking, still and moving | `distanceField/instances.ts`, test | Large |
| T10 Octahedral and SH maths, WGSL with a mirror | `gi/octahedral.ts`, test (SH from `probeVolume/sh.ts`) | **Small** |
| T11 Tier fields, parsing, migration, inspector | `core/graphics.ts` (one writer), tier inspector | **Small** |
| T12 Rules and tier table | `render/gi/giRules.ts`, test | **Small** |
| T13 Counters and readback | `distanceField/counters.ts`, `gi/counters.ts` | **Small** |
| T14 `MeshRenderer.distanceField` and its inspector text | `render/meshRenderer.ts` (one writer) | **Small** |
| T15 The export writes fields into `.mycomesh`; games read the companion | `models/bake.ts`, `models/bakedModel.ts`, `models/parse.ts` (one writer each) | Large |

**Wave 2: the field** (parallel; its exit unblocks 0783's wave 5):

| Task | Files | Model |
|---|---|---|
| T16 Merge: region cull, brick cull, voxel write, scroll, stash, budgets | `distanceField/merge.ts` | Lead |
| T17 The trace library, tested against a JavaScript march on analytic scenes | `distanceField/traceShader.ts`, `distanceField/traceMath.ts`, test | Lead |
| T18 The feed: render proxies to instances, terrain, mesh-field loads | `babylon/distanceFieldFeed.ts` | Large |
| T19 The frame-graph task and wiring | `babylon/distanceFieldTask.ts`, `frameGraph.ts` (one writer) | Lead |
| T20 Field debug views | `babylon/giDebugView.ts`, `renderPolicy.ts` (one writer) | Large |
| T21 View menu entries, Profiler rows | `editor/sceneTools.ts`, `editor/ui/SceneTools.tsx`, the Profiler's rows | **Small** |

Exit: the night city's field in `fieldDistance`; counters gated; 0783's T31 can start.

**Wave 3: lighting the world; `low` ships** (parallel):

| Task | Files | Model |
|---|---|---|
| T22 Voxel surface: face rays and nearest instance, with the merge | `gi/voxelSurface.ts`, `distanceField/merge.ts` (a hook T16's writer adds) | Lead |
| T23 GI material colours as an engine library; the bake uses it | `render/gi/materialColors.ts`, test, `plugins/lightmaps/editor/sceneInputs.ts` | **Small** |
| T24 Material rows and their feed | `gi/materials.ts`, `babylon/giMaterialFeed.ts` | Large |
| T25 World light grid | `gi/worldLightGrid.ts` | Large |
| T26 Voxel lighting: sun, sampled lights, emissive, bounce | `gi/voxelLighting.ts`, `gi/hitLighting.ts` | Lead |
| T27 World probes: priority, placement, trace, blend, SH, scroll | `gi/worldProbes.ts` | Lead |
| T28 The probe-volume source port and its two readers | `render/probeVolume/selection.ts`, `babylon/probeVolumes.ts`, `babylon/probeVolumePlugin.ts` (one writer) | Large |
| T29 Lightmaps inactive and `baked` lights live under GI | `babylon/lightmapPlugin.ts`, `babylon/lighting.ts` (one writer, after 0783's T18) | Large |
| T30 `Environment.indirectLighting` and its inspector text | `render/components.ts` (one writer, after 0783's T12) | **Small** |
| T31 The world task; `giScene` and `giWorldProbes` views | `babylon/giWorldTask.ts`, `babylon/giDebugView.ts` (after T20) | Large |
| T32 Benchmark flags, stations 8–17, gates | the night-city bench scripts, `tools/nightcity-bench/compare.mjs` | **Small** |

Exit: `low` on WebGPU; fog and blended surfaces lit by the clipmaps; the first A/B in the build log.

*As built (wave 3, without a GPU; numbers to tune on one):*
- *Files differ from the table:* T25–T27 are one WGSL module, `gi/worldKernels.ts` (entries `lightGrid`,
  `voxelSurface`, `voxelLight`, `probeTrace`, `probePublish`), with the KSL rules in `gi/worldRules.ts`, the light rows
  in `gi/lights.ts`, the round-robin in `gi/worldSchedule.ts` and the port's factory in `gi/create.ts`
  (`createGlobalIllumination`). T22's instance distance moved from `merge.ts` into a library,
  `distanceField/instanceDistance.ts`, and `DistanceField` gained a read-only `merge` (this frame's merged bricks,
  clipmap origins and the instance buffers). T28 put the source port in `probeVolumePlugin.ts`
  (`setProbeVolumeSource`); T31's lights come through `babylon/giLightFeed.ts` from `lighting.ts`'s light loop.
  `giScene` and `giWorldProbes` aren't built.
- *Voxel lighting* sits in the field's bricks, `voxelsPerBrick` field voxels to a lighting voxel: 48³ for `low`
  and `medium`, 64³ for `high` (not §4's 48/64/80, so a lighting voxel is a whole number of field voxels); surface
  and radiance buffers are 21 MB at 48³ and 50 MB at 64³. Radiance is packed as log2 11/11/10 bits; emissive is added
  where a hit is read, not stored.
- *Defaults until G0:* a 32 × 16 × 32 light grid of 32 lights a cell, probe hysteresis 0.9, terrain albedo 0.25,
  the sun's cone 0.0047 rad. Area lights are points; pre-exposure is 1.
- *Open:* surfaces in stashed or restored bricks keep their values (movers aren't voxel-lit); the counters aren't
  read back by the task; probe priority is round-robin with entered probes first; T32's page side (the stations in
  `FeatureStation.ts` and a public GI switch beside `Graphics.manyLights`) isn't built, so `--station gi` has its gates
  in `compare.mjs` but no page to run.

**Wave 4: the screen gather; `medium` and `high`** (parallel):

| Task | Files | Model |
|---|---|---|
| T33 Probe placement, adaptive probes, reprojection | `gi/screenProbes.ts` | Lead |
| T34 Ray generation and guiding | `gi/probeRays.ts`, `gi/probeRayMath.ts`, test | Lead |
| T35 Probe tracing: screen, field, world probes, sky | `gi/probeTrace.ts` | Lead |
| T36 Probe-space filter | `gi/probeFilter.ts` | Large |
| T37 Interpolate, integrate, rough specular | `gi/gather.ts` | Lead |
| T38 Temporal filter and histories | `gi/gatherHistory.ts` | Large |
| T39 Scene-colour history and mips | `babylon/sceneColorHistory.ts` | Large |
| T40 The camera task, the plan's body, SSGI's removal from the plan | `babylon/giTask.ts`, `frameGraph.ts`, `passPlan.ts` (one writer each) | Lead |
| T41 Receivers | `babylon/giMaterial.ts`, `pbrInjection.ts` (one writer, after 0783's T19) | Lead |
| T42 Views: `giScreenProbes`, `giTrace`, `giDiffuse`, `giHistory`; reference mode | `babylon/giDebugView.ts` (after T31) | Large |

**Wave 5: reflections** (parallel):

| Task | Files | Model |
|---|---|---|
| T43 Tile classification and ray generation | `gi/reflectionRays.ts`, test for the GGX maths | Large |
| T44 Reflection tracing and hit lighting | `gi/reflections.ts` | Lead |
| T45 Spatial reuse, temporal, bilateral | `gi/reflectionDenoise.ts` | Lead |
| T46 SSR out of the plan with traced reflections | `passPlan.ts` (after T40), test | **Small** |
| T47 Reflection-probe normalisation for blended surfaces | `babylon/probes.ts`, `babylon/probeBlend.ts` (one writer) | Large |
| T48 Views: `giSpecular`, `giReflectionRays` | `babylon/giDebugView.ts` (after T42) | **Small** |

*As built (waves 4–5, without a GPU; every kernel validated with naga, numbers to tune on one):*
- *Kernels* (`render/gi/`, one module `giViewKernelWgsl()` of ten entries, `viewKernels.ts`): `screenProbePlace` and
  `screenProbeAdaptive` (T33, `screenProbes.ts`: a probe every 16 px on the nearest non-sky pixel of its cell, jittered
  per frame; a second level every 8 px where the corners' planes disagree, `GI_ADAPTIVE_THRESHOLD`); `screenProbeTrace`
  (T34–T35, `probeRayMath.ts`, `probeTrace.ts`: last frame's probe map reprojected through velocity and plane weights
  guides 75 % of the rays by a workgroup CDF, the rest uniform; each ray screen first, then the field, then the world
  probes, then the sky; counters per source); `screenProbeFilter` (T36, `probeFilter.ts`: 3 × 3 neighbours by plane and
  15° angle weights, then L1 SH); `gatherIntegrate` (T37, `gather.ts`: SH diffuse and the rough specular from the
  probe maps, world probes where no probe covers a pixel); `reflectionTrace` and `reflectionResolve` (T43–T45,
  `reflectionRays.ts`, `reflections.ts`, `reflectionDenoise.ts`: 8 × 8 tile skip above `maxRoughnessToTrace`, a VNDF
  sample (Heitz 2018), a ratio estimator over 3 × 3, or 5 × 5 at the quarter rate); `gatherHistory` (T38,
  `gatherHistory.ts`: velocity reprojection, depth rejection, a 3 × 3 clamp, 16 frames, 256 in reference mode; a
  smooth pixel's specular history read at its reflection's virtual image). Decisions are KSL rules tested as JS
  (`gatherRules.test.ts`, `reflectionRays.test.ts`); the views' side of the port (`viewPass.ts`) is tested on a fake
  device (`create.test.ts`: entries, bindings, dispatch counts, ping-pong, no device call and no allocation on a steady
  frame).
- *T39* is `gi/colorHistory.ts` (renderer-neutral) driven from `babylon/giTask.ts`, not `babylon/sceneColorHistory.ts`:
  the scene colour copy's level 0 into a kept `rgba16float` texture, 5 box-filtered mips, before the blended queues'
  pass (which keeps the copy alive: `scenePasses.ts`' `afterSceneColor`); a GI camera always splits and copies.
- *T40* `babylon/giTask.ts`: the `"gi"` frame-pass slot (`framePasses.ts`) after 0783's; `passPlan.ts` adds `gi`,
  `giReflections`, drops SSGI with the gather and SSR with traced reflections (T46), forces normals, reflectivity,
  motion and the opaque copy; cameras by `giCameraPlan` (`gi/giRules.ts`). GI's textures are storage `rgba16float` raw
  textures (`giWorldTask.ts`' `viewTexture`); the counters are read back through frame commands (wave 3's open item).
- *T41* `babylon/giMaterial.ts`: layer 2 at `irradiance` and `probeReflection`, divided by the material's environment
  intensity. Babylon puts a higher layer's code of an "after" point first, so the probe volumes' replacement and a
  probe copy's blend compile out under `MYCO_GI` (`probeVolumePlugin.ts`, `probeBlend.ts`); planar reflections still mix
  over the gather's specular. Hair, skin and eye materials are 0783's files and don't read it yet.
- *T42, T48* and the world views: draw modes `giScene`, `giWorldProbes`, `giScreenProbes`, `giTrace`, `giDiffuse`,
  `giSpecular`, `giHistory`, `giReflectionRays`, `giReference` (`renderPolicy.ts`, `editor/drawModes.ts`), the image
  drawn by `babylon/giViewDebug.ts`. At `low` the scene view's camera runs the pass for the world views alone.
- *Public:* `Graphics.globalIllumination` and `Graphics.tracedReflections` (booleans, default on, unsaved; off forces the
  tier's setting `off`; GI off forces traced reflections off), and the night city's GI station (`--station gi`).
- *Deviations:* the screen trace marches depth linearly (0783's depth chain is in `manyLights/`, which `gi/` may not
  import); solid angles per texel are approximated in the kernel (a ninth storage buffer); outputs are `rgba16float`
  (compute writes them) and linear, not pre-exposed; no bilateral pass after the reflections' resolve; the colour history
  is read with this frame's view size under a dynamic resolution change.
- *Open:* T47 (reflection-probe normalisation) isn't built; the editor menu has no GI-specific reason for disabling the
  views (`drawModeChoices`' `giReason` is wired to nothing yet); the world's `encodeFrame` still allocates about 0.5 KB a
  frame under Vitest (wave 3's `writeFrame`, `placeGrid`); probe priority is still round-robin and stashed bricks' surfaces
  aren't relit; every constant (`GI_RAY_GUIDE`, thresholds, history lengths, step counts) wants a GPU.

**Wave 6: detail and the finish:** whichever of cards, emissive lights and capsules G0 and the stations choose, each
with its own short record or an amendment here; warm-up of both modules' pipelines (0698); the e2e captures, run once
by the coordinator; §10 re-measured; implementation status; the gates recorded.

**Hotspots (one writer each):** `frameGraph.ts`, `passPlan.ts`, `core/graphics.ts`, `renderPolicy.ts`,
`pbrInjection.ts`, `lighting.ts`, `render/components.ts`, `render/meshRenderer.ts`, `scene/importSettings.ts`, `models/lod/worker.ts`,
`models/parse.ts`, `probeVolumePlugin.ts`, `probeVolumes.ts`, `probeVolume/selection.ts`, `distanceField/merge.ts`,
`babylon/giDebugView.ts`, `lb-core/src/bvh.rs`.
- **Shared with 0780–0783:** `frameGraph.ts`, `passPlan.ts`, `core/graphics.ts`, `renderPolicy.ts` (all four),
  `pbrInjection.ts` and `lighting.ts` (0782, 0783), `render/components.ts` (0783), `scene/importSettings.ts` and `models/lod/worker.ts` (0781). M6's
  edits to them wait for those records' writers to have merged.
- **Owned by 0783, read here:** `manyLights/lightTable.ts`, `manyLights/samplingMath.ts`, `manyLights/depthChain.ts`,
  `manyLights/visibility.ts` (0783's T31 swaps its stub for `distanceField/traceShader.ts`). If a third reader makes
  the depth chain and light table shared kernels, their move out of `manyLights/` is 0783's lead's to make.

**Small-model tasks** are those whose contract fixes the answer: T1, T4, T5, T6, T10, T11, T12, T13, T14, T21, T23,
T30, T32, T46, T48. Kernels, filters, the Rust build, receivers and anything in the frame graph stay with leads.

**Guards:** `render/distanceField/` and `render/gi/` import no Babylon (the `babylonImports` guard, extended to both);
`render/distanceField/` imports nothing from `render/gi/` or `render/manyLights/`.

## As built: the render-program leftovers (after wave 5)

Built without a GPU (`claude/render-leftovers`); the view module's WGSL validated with naga.

- **T47, reflection-probe normalisation** (`probeVolume/normalisation.ts`, `babylon/probeVolumePlugin.ts`). While the
  probe volumes are GI's world probes (`setProbeVolumeSource` with a dynamic source: `MYCO_PV_NORMALISE`, and the
  scene's materials recompile when it comes or goes), a PBR material GI's screen pass doesn't gather (not `MYCO_GI`:
  blended surfaces, and every surface at `low`) scales `reflectionOut.environmentRadiance` at the `irradiance` point,
  after a probe copy's blend: the world probes' irradiance in the reflected direction over the cube's own spherical
  harmonics there (Babylon's `computeEnvironmentIrradiance`, the cube's colour and intensity; the direction taken into
  the cube's space as Babylon takes the normal), a luminance ratio clamped to [0, 2], 1 for a black cube; outside every
  volume the lookup falls back to the cube's irradiance, so the scale is 1 (Unity HDRP, Adaptive Probe Volumes'
  reflection probe normalisation). *Deviations:* only where the cube's harmonics are in the fragment (not under
  `REALTIME_FILTERING`); a probe copy's neighbour is scaled by the primary's harmonics; water, particles and other
  non-PBR blended surfaces aren't normalised.
- **T45, the bilateral pass** (`gi/reflectionDenoise.ts`' `reflectionBilateral`, after `gatherHistory` while reflections
  are traced). A traced pixel whose history is new (under `GI_BILATERAL_FRAMES` = 4) or whose 3 × 3 neighbourhood is
  noisy (luminance deviation over mean past `GI_BILATERAL_DEVIATION` = 0.5) blends, by `giBilateralAmount`, toward a
  5 × 5 average weighted by `giBilateralWeight` (a 1.5 px Gaussian, the reuse's depth and normal likeness, a luminance
  edge stop). Its result (a tenth view texture, `filtered`) is the view's specular; the history keeps the unfiltered
  accumulation.
- **Hair, skin and eye under the gather.** Their diffuse was the gather's already (Babylon's irradiance). Under
  `MYCO_GI` hair's two highlights read the gather's specular instead of sampling the cube twice, and skin's (and the
  sclera's) second lobe isn't read from the cube, so the gather's specular serves both. *Not built:* the eye's cornea
  (Babylon's clear coat) still reflects the cube: its radiance has no injection point and its reflectance isn't kept.
- **The editor's GI views** say why they're greyed (`giViewsUnsupported`, `EditorViewport.giViewsUnavailable`, wired to
  `drawModeChoices`' `giReason`): no WebGPU device, `Graphics.globalIllumination` off, a tier without dynamic GI, an
  Environment that keeps its bake, or a tier without TAA.
- **The world's `encodeFrame` allocates nothing** (`gi/worldSteadyFrame.test.ts`: V8's heap profiler over 2000 steady
  frames with the eye walking, the clipmaps scrolling, probes scheduled and a light, finds no bytes in `render/gi/`).
  The 0.5 KB noted in wave 3 was the test runner's heap in a `heapUsed` check, not GI's.

**Check on GPU:** a baked reflection probe in a room whose lights go out under GI (the glass and `low`'s surfaces
darken with the world probes; a probe captured dark doesn't bloom past twice); a rough-ish traced floor right after a
cut (the bilateral hides the first frames' noise, no smearing across edges); hair and skin under GI at night (no
environment highlight from a sky the gather doesn't see). Tune `NORMALISE_MAX`, `GI_BILATERAL_FRAMES`,
`GI_BILATERAL_DEVIATION`.

## As built: the cornea under the gather (render leftovers 2)

- **A clear-coat point** (`babylon/pbrInjection.ts`' `clearcoatRadiance`, WGSL and GLSL): after Babylon's clear coat
  reads its environment radiance. Under `MYCO_GI`, `giMaterial.ts` replaces it with the gather's specular, so clear coats
  (the eye's cornea, car paint) reflect what GI traces instead of the cube. *Deviation:* the gather's specular lobe is
  the base layer's roughness, not the coat's; a smooth coat over a rough base reflects too blurred.

**Check on GPU:** an eye and a clear-coated car under GI at night and indoors (no sky in the cornea, the coat's
highlight follows the room's lights).

## As built: screen probes' irradiance maps (2026-12-19)

- **Diffuse from an octahedral irradiance map** (§6's "integrates the 64 directions against its normal"): the probe
  filter writes each screen probe's 64 directions, integrated against each texel's direction, into an 8 × 8 map with a
  border, and the gather reads it bilinearly at the pixel's normal (Lumen's default `IrradianceFormat`, at 6 × 6
  there). It replaces the L1 SH the gather read, which spread a low sun's sky onto the faces turned from it (about
  three times the integral on a wall at 90° to a golden-hour sun). World probes keep L1, as 0687's volumes do.

## References

- **Wright, Narkowicz, Kelly**, [Lumen: Real-time Global Illumination in Unreal Engine 5](https://advances.realtimerendering.com/s2022/SIGGRAPH2022-Advances-Lumen-Wright%20et%20al.pdf),
  SIGGRAPH 2022 Advances in Real-Time Rendering in Games; PDF pages as cited in Context and §1–§12.
- **Wright**, [Radiance Caching for Real-time Global Illumination](http://advances.realtimerendering.com/s2021/Radiance%20Caching%20for%20real-time%20Global%20Illumination%20(SIGGRAPH%202021).pptx),
  SIGGRAPH 2021 Advances; slide numbers as cited.
- **Unreal Engine documentation:**
  [Lumen Technical Details](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details-in-unreal-engine),
  [Lumen Performance Guide](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-performance-guide-for-unreal-engine),
  [Distance Field Soft Shadows](https://dev.epicgames.com/documentation/en-us/unreal-engine/distance-field-soft-shadows-in-unreal-engine)
  (read 2026-12-16).
- **Godot 4** (MIT), [godotengine/godot](https://github.com/godotengine/godot) at `06540d0`,
  `servers/rendering/renderer_rd/`: `environment/gi.h:560-569, 571-620, 709-712`, `environment/gi.cpp:414-546,
  1194-1249, 1286-1300, 1324, 2065-2110`, `shaders/environment/sdfgi_preprocess.glsl:275-445, 484, 948`,
  `sdfgi_integrate.glsl:189-235, 271-287, 338-345`, `sdfgi_direct_light.glsl:179-185`, `gi.glsl:192-286, 368,
  485-531`; documentation: [Using SDFGI](https://docs.godotengine.org/en/stable/tutorials/3d/global_illumination/using_sdfgi.html).
- **Majercik, Guertin, Nowrouzezahrai, McGuire**, "Dynamic Diffuse Global Illumination with Ray-Traced Irradiance
  Fields", JCGT 8(2), 2019. **RTXGI**, [NVIDIAGameWorks/RTXGI-DDGI](https://github.com/NVIDIAGameWorks/RTXGI-DDGI) at
  `f33e496`: `docs/DDGIVolume.md` (probe layout, relocation, classification, scrolling), `License.txt` (NVIDIA RTX
  SDKs licence; ideas only).
- **AMD FidelityFX SDK** `v1.1.4` (MIT), [GPUOpen-LibrariesAndSDKs/FidelityFX-SDK](https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK):
  `docs/techniques/brixelizer.md`, `docs/techniques/brixelizer-gi.md`, `LICENSE.txt`. **GI-1.0**: Boissé et al.,
  "GI-1.0: A Fast Scalable Two-Level Radiance Caching Scheme for Real-Time Global Illumination", AMD, 2022
  ([Capsaicin](https://github.com/GPUOpen-LibrariesAndSDKs/Capsaicin)).
- **Sannikov**, [Radiance Cascades: A Novel Approach to Calculating Global Illumination](https://github.com/Raikiri/RadianceCascadesPaper)
  (work in progress; the PDF built 2025-04-27), §2.5, §4.5, §5.
- **Brinck, Bei, Halen, Hayward**, [Global Illumination Based on Surfels](http://advances.realtimerendering.com/s2021/SIGGRAPH%20Advances%202021%20-%20Surfel%20GI.pdf),
  SIGGRAPH 2021 Advances; PDF pages as cited.
- **Aaltonen**, "GPU-based clay simulation and ray-tracing tech in Claybook", GDC 2018 (mip-stepped field marching,
  through Lumen p. 36, 42). **Wright**, "Dynamic Occlusion with Signed Distance Fields", SIGGRAPH 2015 Advances.
  **Křivánek et al.** 2007 (hierarchical refinement of probe placement, as cited by Wright 2021 s. 34).
  **Stachowiak**, "Stochastic Screen-Space Reflections", SIGGRAPH 2015 Advances. **Uludag**, "Hi-Z Screen-Space
  Cone-Traced Reflections", GPU Pro 5, 2014. **Unity HDRP**, Adaptive Probe Volumes documentation (reflection probe
  normalisation).
- **WebGPU:** the `texture-formats-tier1` feature, `maxTextureDimension3D`, `GPURenderPassColorAttachment.depthSlice`,
  the storage-texture format table ([gpuweb specification](https://www.w3.org/TR/webgpu/)); to be confirmed per
  adapter in S1.
- **This repo:** `render/babylon/ssgiPasses.ts`, `ssrShaders.ts`, `probeVolumes.ts`, `probeVolumePlugin.ts`,
  `probes.ts`, `lightmapPlugin.ts`, `geometryPasses.ts:157-159`, `pbrInjection.ts` (points `irradiance`,
  `probeReflection`), `lighting.ts:581-583`, `render/probeVolume/pack.ts`, `selection.ts`, `render/passPlan.ts:15,
  169-170`, `render/renderPolicy.ts:63`, `render/components.ts:423`, `render/meshRenderer.ts:36, 61`, `core/graphics.ts:30, 229-231, 310-313,
  324`, `models/lod/worker.ts`, `plugins/lightmaps/editor/sceneInputs.ts:79-94`, `bakeWorker.ts`,
  `native/lightbake/Cargo.toml:1-9`, `native/lightbake/crates/lb-core/src/bvh.rs:1-3`; ADRs 0687, 0690, 0695, 0728,
  0779 (§2, §4, §6), 0780 (§1.1, §2.2, Part 3), 0782 (§2), 0783 (§4, §8, §9, §11);
  [the render program](../plans/2026-12-render-program.md).
