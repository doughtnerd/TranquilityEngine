# 0782. On WebGPU, the sun and shadowed local lights cast through virtual shadow maps: 16k clipmap levels and mip-mapped local maps, paged into one cached depth pool, marked from the depth buffer and drawn only where dirty; cascades and plain maps stay on WebGL2

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; budgets are provisional until the wave-0 spikes), amended by 0823 (a heightfield, the terrain, is lifted and drawn by the raster and no longer takes §4's Babylon path)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** — (on WebGPU with the tier's `virtualShadows` on, it replaces 0741's cascade cache and 0702/0711's local
  map caching; those stay in force on WebGL2 and with the setting off)
- **Related:** 0053, 0110, 0370, 0688, 0702, 0709, 0710, 0711, 0713, 0719, 0723, 0728, 0732, 0733, 0739, 0740, 0741,
  0743, 0746, 0754, 0759, 0771, 0779, 0780, 0781

## Glossary

- **Virtual shadow map (VSM):** a shadow map far larger than any texture (here 16,384 texels a side), of which only the
  parts the screen needs exist. It is split into **pages** of 128 × 128 texels.
- **Page table:** for each virtual page, which physical page holds it, if any.
- **Physical pool:** one ordinary depth texture holding every resident page of every light, side by side. WebGPU has no
  sparse textures, so the page table is the indirection.
- **Clipmap level:** one 16k virtual map of the sun covering a square around the camera. Each level covers twice the
  width of the one before, so near surfaces read a fine level and far ones a coarse level.
- **Marking:** working out, from the depth buffer, which pages the visible pixels need.
- **Caching:** a page keeps its depth across frames until something that casts into it changes.
- **Pair:** one caster instance (or cluster) × one page it must be drawn into.
- **SMRT (shadow map ray tracing):** Unreal's soft-shadow filter: a few rays from the receiver toward points on the
  light, each marched through the shadow map in a few steps.

## Context

**What exists** (WebGPU and WebGL2 alike unless said):

- **Sun: Babylon's cascaded generator**, up to 4 cascades over `shadowDistance` (Low 30 m, Medium 50, High 120, Ultra
  200; `core/graphics.ts:310-313`) at `SHADOW_MAP_SIZE` per cascade (512 to 4096, `core/graphics.ts:23`), one task per
  light (`babylon/shadowPasses.ts:50-66`). Around it the engine built:
  - per-cascade caster culling by box, by size (0710, Unreal's `r.Shadow.RadiusThreshold`) and by the view (0733), in
    WebAssembly (0739), and per instance on the GPU for batches (0740);
  - **0741's cache (WebGPU):** still casters drawn once per cascade, movers drawn over them, cascades drawn 10 % wider
    and kept until the view leaves them (`lights/cachedCascade.ts`, `babylon/cascadeCache.ts`, `cascadeCopy.ts`). It
    took the harbour's shadow pass from 2.0 ms of GPU to under 0.1 ms with a still camera, and **gained nothing while
    the camera circles the town at 8 m/s** (+1.0 ± 2.5 ms): the cascades move every few frames and each move redraws
    and recopies them;
  - each cascade's normal bias in its own texels (0688 as built, `cascadeBias.ts`).
- **Local lights: one Babylon map each.** Spot maps are half the tier's size, point cube faces a quarter
  (`localShadowMapSize`, `babylon/lighting.ts:87-91`). They draw only casters in reach and only on change, per cube face
  (0702, 0711), with movers over a cached copy (`localShadows.ts`, `cubeFaceCopy.ts`). Resolution is fixed per light
  whatever its distance from the camera: a spot 2 m from the camera and one 80 m away get the same 2048².
- **Receivers.** Babylon's PBR shader samples each shadowed light's map (two samplers with PCSS). WebGPU and WebGL2 allow
  16 textures and 16 samplers a stage; shadow maps were the reason draws went over (0709, 0713), fixed by a budget that
  drops shadows (`shadowBudget.ts`) and by sharing shadow samplers in the Babylon patch.
- **What else reads the sun's map:** volumetric fog binds the cascades (`volumetricFog.ts:707-733`); cloud shadows (0723)
  and contact shadows (0688) multiply each light's `shadow` at the `lightShadow` injection point, which the
  contact-shadow plugin owns (`contactShadowMaterial.ts:179-181`, `cloudShadowMaterial.ts:130-139`,
  `pbrInjection.ts:205-210`).
- **Memory at Ultra:** 4 cascades × 4096² × 4 bytes = 256 MB, plus 96 MB for 0741's copies once movers enter, plus each
  point light's cube (0709 §4 measured a full-size one at about 400 MB, hence the quarter size).
- **What the geometry pass gives us** (0732, 0743, 0759): before the render pass, every camera has its view depth (32-bit
  on WebGPU) and view normals at internal resolution (0780). Contact shadows already march it (`frameGraph.ts:473-474`).

**The gaps** against the program's measure (a Cyberpunk-class night city at High):

1. Texel density is set per cascade, not per pixel: shadows stop at `shadowDistance` and soften toward it.
2. A moving camera redraws whole cascades (0741's negative result), and every local map is a fixed size.
3. Memory and samplers grow with the number of shadowed lights.

**What the platform allows** (the device asks for every adapter feature and the maximum limits,
`babylon/createEngine.ts:32`):

| | State | Consequence |
|---|---|---|
| Sparse / tiled textures | None in WebGPU | An atlas with a page table in a storage buffer |
| Texture atomics | None in core | No `atomicMin` raster into the pool (EEVEE's and Unreal's Nanite way); hardware depth into a depth atlas instead |
| Storage-buffer atomics in compute and fragment | Core | Marking and allocation are compute |
| Copying part of a depth texture | Not allowed (whole subresources only; 0741 hit it) | Pages are copied by a quad writing `frag_depth` |
| A texture as attachment and binding in one pass | Not allowed | Static and composited pages live in two textures |
| `clip-distances` | Optional feature, Babylon names it (`webgpuConstants.js:27`) | Clip a triangle to its page; else a fragment `discard` |
| Multiview / viewport arrays / multi-draw indirect | None in core | One draw renders every page it touches by routing instances to pages, not one draw per page |
| `indirect-first-instance` | Optional | Not needed: a draw's first pair comes from a uniform |
| `maxTextureDimension2D` | 8192 guaranteed | Pool textures at most 8192 a side |
| Read-write storage textures | `r32uint`/`r32float`/`r32sint` only (core) | Masks packed into `r32uint` |

**References read for this record** (2026-12-16):

- **Unreal Engine, [Virtual Shadow Maps](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine)**
  (5.x docs): 16k virtual maps in 128² pages; sun clipmaps where each level doubles the radius, levels 6–22 by default
  (`r.Shadow.Virtual.Clipmap.FirstLevel/LastLevel`); spot lights one 16k map with a mip chain, point lights six;
  one shared physical pool (`r.Shadow.Virtual.MaxPhysicalPages`); pages marked from the depth buffer; **coarse pages**
  for volumetric fog and forward translucency (`r.Shadow.Virtual.MarkCoarsePages*`); caching on by default with
  invalidation by caster bounds, every frame for WPO, skinning and tessellation, all of a light's pages when it moves;
  **separate static caching** (a static and a dynamic depth copy); SMRT with `RayCount*` and `SamplesPerRay*` (8 and 8
  at Shadows Epic) and penumbra clamps; `ResolutionLodBias*` (each −1 doubles resolution); visualise modes `mask`,
  `mip`, `vpage`, `cache` (green cached, red uncached, blue static-cached); stats Allocated, Cleared, Cached,
  Invalidated; non-Nanite meshes "very expensive in small pages" without LODs, and `r.Shadow.RadiusThreshold` for them;
  per-light Shadow Bias does not apply; `r.Shadow.Virtual.NormalBias` 0.5. Unreal's source is under Epic's EULA and was
  not read (0779 §6).
- **Lauritzen and Olsson, "Virtual Shadow Maps in Fortnite Battle Royale Chapter 4"** (Unreal tech blog, 2023-01). The
  page refused automated fetches; from its published summary: Fortnite lowered the sun's effective resolution to about
  half of Epic's earlier demos to hold 60 fps, terrain was the largest shadow-depth cost, and Epic added a control that
  treats directional pages as never cached. Used for direction only; no number below depends on it.
- **poqpoq Sundial** (MIT, `increasinglyHuman/poqpoq-sundial` at `124a4fd`): paged sun shadows for **Babylon.js 9** and
  three.js on WebGPU, in production since 2026-09. The closest prior art, and on our stack:
  - `README.md` "How it works": 7 levels × 16 × 16 pages of 128² (2048 texels a level), one 4096² `depth32float` pool
    (1,024 pages, 64 MiB) plus a same-size static pool, toroidal addressing, ~1 KB of uploads a frame, three indirect
    draws in all; measured static-depth production ~0.05 ms, marking 0.03 ms (RTX 5060) to 0.3–0.4 ms (Xe-LPG), and a
    frame 25–32 % faster than Babylon's cascades at 3 × 2048² on an Intel iGPU.
  - `src/core/raster.ts:36-41, 42-77`: each instance of one draw is a (cluster, page) pair; the vertex shader places the
    triangle in its page's atlas rectangle and clips it with `clip_distances`, else discards; `:135-137` copies a static
    page with `frag_depth`.
  - `src/core/kernels.ts:678-707`: marking from camera depth, the level from the pixel's footprint, falling back coarser
    when the point is outside a level's window; `:41`, `:367` evicts pages unrequested for 30 frames.
  - `src/core/PagedShadowCore.ts:345, 1871`: a level keeps its light basis until the sun turns past
    `0.05° × 2^level`; `:613` uses `clip-distances` when present.
  - `src/core/minmax.ts:1-20`: a per-page min/max depth that lets 60–79 % of receiver fragments skip PCF.
  - `src/babylon/SundialBabylon.ts:1163-1177`: a PBR plugin reading the page table from a storage buffer and the pool
    with `textureLoad` (no sampler added); "Rulings learned the hard way" (README): receivers must not write storage
    (+13 ms: it disables early depth), and an indexed 4 × 4 array spilled on Intel.
- **Blender EEVEE (Next)** (GPL; read for ideas only, nothing ported), `blender/blender` at `c863909`,
  `source/blender/draw/engines/eevee/`: tile maps of 32 × 32 pages of 256² (`eevee_defines.hh:78-111`), up to 8,192
  physical pages and 64 render views (`:118-124`); pages written by `atomicMin` on an `R32UI` image from an empty
  framebuffer (`shaders/eevee_surf_shadow.bsl.hh:5-11`), which WebGPU can't do; usage tagged from opaque depth and,
  separately, from transparent surfaces (`shaders/eevee_shadow_tag_usage_transparent.bsl.hh`); shadow-map ray tracing
  with ray and step counts (`shaders/eevee_shadow_tracing.bsl.hh`, `eevee_shadow.cc:597-598`).
- **Bevy:** no virtual shadow maps (GitHub search of `bevyengine/bevy`, 2026-12-16: no issue, one unrelated PR). Its
  cluster renderer is 0781's reference.
- **Fernando, Fernandez, Bala, Greenberg, "Adaptive Shadow Maps"** (SIGGRAPH 2001) and **Lefohn, Sengupta, Owens,
  "Resolution-Matched Shadow Maps"** (ACM TOG 2007): the paging idea, resolution matched to screen.

## Decision

On WebGPU, with the tier's `virtualShadows` on, **the sun and up to 16 shadowed spot and point lights per camera cast
through virtual shadow maps** in the shape Unreal documents: 16k × 16k virtual maps in 128² pages, sun clipmap levels,
one spot map with mips, six point faces with mips, one physical pool shared by all. Pages are marked from each camera's
geometry-pass depth in the same frame, allocated and invalidated on the GPU, and **only pages that are new or dirty are
drawn**. A screen-space projection pass turns them into shadow masks that the lit materials read. WebGL2, and WebGPU
with the setting off, keep today's cascades and maps unchanged.

The engine-side code is a renderer-neutral, raw-WebGPU module, `src/engine/render/vsm/`, beside `render/clusters/`
(0781) and built on `render/gpuKernels/` as `visibility/gpuCulling.ts` is. The Babylon side is a frame-graph task, a
caster feed and the receiver code.

### 1. Virtual maps and their pages

**The sun: clipmap levels.**
- Level *k* is a 16,384-texel square of half-width 2^*k* metres around the camera, so its texel is 2^(*k*−13) m.
- Levels `firstLevel`…`lastLevel` exist; defaults 2…15: a 4 m half-width with 0.5 mm texels up to 32 km with 4 m texels.
  A level whose pages are never marked costs only its page table (128² entries × 8 bytes = 128 KB).
- **Why 16k a level, not Sundial's 2048.** A pixel at distance *d* has a footprint of *d*·θ (θ = 2 tan(fov/2) / height
  in pixels). The level whose texel matches it has half-width *N*·*d*·θ/2 for *N* texels a side. It must hold the point
  (half-width ≥ *d*), so *N* ≥ 2/θ. At 1440p output and 60°, θ = 8.0 × 10⁻⁴: *N* ≥ 2,500 at bias 0 and 5,000 at bias
  −1; at 4K, 6,900 and 13,800. With 2048 texels the matched level can't hold the point and the lookup falls back a
  level, as Sundial's marking does (`kernels.ts:704-707`): half the resolution asked for. 16,384 leaves room for 4K at
  −1, and costs only page-table bytes, since unmarked pages don't exist.
- **Placement.** Each level's centre snaps to whole pages in the light's view, so pages are anchored to the world and
  survive camera motion. Page-table addressing is **toroidal** (Sundial `wgsl.ts:76`): a page keeps its slot as the
  window scrolls past it, and a walking camera exposes only a strip of new pages.
- **Depth range:** orthographic, from the light-space extent of every caster's world box (the caster table, §4) plus
  a margin. It changes only when the world's caster bounds grow past the margin, which invalidates the light (a level
  load, not a frame).
- **A turning sun.** A level keeps the light basis it was drawn with until the light has turned more than
  `0.05° × 2^(k − firstLevel)` (Sundial's band rule, `PagedShadowCore.ts:345, 1871`). Then the level is redrawn in the
  new basis, at most one level a frame, finest first. A shadow 10 m above its receiver moves 9 mm within the finest
  band: under a texel of the level that draws it. A sun that jumps (a cut, a script) invalidates every level at once.

**Spot lights: one 16k map with mips.** Its frustum is the cone's square; mip *m* has 128/2^*m* pages a side, down to
one page (8 mips, 21,845 entries). Mip 0's texel at distance *r* from the light is *r*·2 tan(angle/2)/16,384.

**Point lights: six such maps**, one per cube face (90°), as 0711 already draws faces apart. Face order follows the
light's own `getShadowDirection`, as 0711 does.

**Virtual map table.** One record per map (sun level, spot, point face): its light-to-clip transform, kind, level or
face, its page table's offset and its window origin. Page tables are ranges of one storage buffer from a
`RangeAllocator` (`gpuKernels/rangeAllocator.ts`), allocated when a light gets a slot (§7) and freed when it loses it.

**Page table entry** (`vec2u`): `x` the static physical page and flags (allocated, valid, rendered this frame, its
min/max is current), `y` the composited physical page or none (§3). A receiver reads `y` when set, else `x`.

### 2. Marking, at internal resolution, in the same frame

- **When:** after each camera's geometry pass and before its render pass, where contact shadows march today. The
  geometry pass is already a depth prepass (0743), so the same frame's depth costs nothing extra (Unreal marks the
  same frame; Sundial marks from last frame's and accepts a frame's lag).
- **Kernel** (`vsm/marking.ts`, compute, 8 × 8): for each pixel of the view depth (0759) inside the camera's internal
  viewport (0780 §2.2), rebuild the world position; for the sun, the level is `ceil(log2(footprint / texel(firstLevel))
  + lodBias)`, clamped, and the first level whose window holds the point; for each local light whose range holds it
  (looped from a per-8 × 8-tile list of ≤ 16 lights built from their screen rectangles), the face and the mip from the
  same footprint rule. Set the page's bit in a **request bitmask** (one bit per virtual page, `atomicOr`).
- **The footprint uses the upscaling mode's scale, not dynamic resolution's current one** (0780 §2.1). Pages then
  never churn as the controller moves the scale; at a lower scale they are a little finer than needed, which is
  cheaper than redrawing them.
- **Stride.** One pixel per 2 × 2 cell, rotating through the cell over 4 frames (Sundial `kernels.ts:679-690`), on
  Medium; every pixel on High and Ultra. A page is evicted only after 30 frames unrequested (Sundial `kernels.ts:41`),
  so a pixel missed one frame keeps its page.
- **Coarse pages** (Unreal's): for volumetric fog, forward-shaded transparents and anything else that samples where no
  depth was drawn, the sun's level whose pages are `shadowDistance / 4` wide is marked whole within `shadowDistance` of
  the camera: 8 × 8 = 64 pages, always resident. For `shadowDistance` 200 m that is 39 cm texels. Each local map's last
  mip (one page) is always resident. Every lookup falls back to these, so **a missing page never reads as lit**.
- **Several views a frame** (the editor's scene view, a second camera, a probe with a geometry pass) mark into the same
  bitmask after their own geometry pass; pages earlier views needed this frame are already drawn.

### 3. The physical pool, allocation and caching

**Textures** (`depth32float`; sizes by the tier's `shadows`, §9):

| | Static pool | Composite pool |
|---|---|---|
| Holds | Every resident page, with still casters only | A second copy of pages with a mover in them: the static depth plus the movers |
| Medium | 2048² = 256 pages, 16 MB | 1024 × 2048 = 128 pages, 8 MB |
| High | 4096² = 1,024 pages, 64 MB | 2048² = 256 pages, 16 MB |
| Ultra | 4096 × 8192 = 2,048 pages, 128 MB | 2048 × 4096 = 512 pages, 32 MB |

- **Why two textures:** WebGPU can't sample a texture it is drawing into, nor copy part of a depth texture. Unreal's
  separate static caching keeps two full copies; Sundial two equal pools. Only pages with movers need the second copy,
  so it is smaller.
- **Per-page min/max depth** (`rg32float`, one texel per 4 × 4 of the pool), rebuilt for pages drawn this frame
  (Sundial `minmax.ts`): the projection pass skips filtering where a footprint is wholly in front of or behind it.

**Each frame, on the GPU** (`vsm/manage.ts`, a fixed list of compute passes, most dispatched indirectly):
1. **Invalidate.** The CPU uploads the boxes (old and new) of still casters that came, went or changed, and of every
   mover (§4). A kernel projects each box into every map it can reach and clears the `valid` flag of the static pages
   under it, or flags the page as needing composition when the box is a mover's. A light that moved, changed range or
   angle invalidates its maps; a sun past its band invalidates its level (§1).
2. **Allocate.** Requested pages that are resident and valid are touched (frame stamp). Requested pages that are not are
   given a physical page: from the free list, else the least recently requested page older than 30 frames (LRU). A
   page that is requested but can't be given one counts as a failure and reads the next coarser level.
3. **Render lists.** Pages to draw from scratch (new or invalid) into the static pool, coarsest first, at most
   `pagesPerFrame` (§9; the rest wait a frame and read coarser, which is what a camera cut looks like for 2–3 frames).
   Then pages to compose: valid pages with a mover in them this frame or last, given a composite page, at most the
   composite pool's size.
4. **Pool pressure.** When failures pass 1 % of requests for 8 frames, the sun's and local lights' `lodBias` rises by
   0.5 for the next frames (and falls back by 0.25 after 120 frames without failures). This is dynamic resolution's
   rule (0780 §2.3) applied to pages: resolution drops before anything turns unshadowed. Unreal's docs give the same
   advice by hand ("lower shadow resolution").

**What 0741's still-caster cache becomes.** 0741 kept a cascade's still casters and drew movers over them; here a
*page* is kept. The mover rule is 0741's unchanged: a caster with a skeleton or morph targets, a material whose vertices
move with time (`shadowMoves`), or one that moved in the last 30 frames, with the doubling settle for one that fidgets
(`CASCADE_SETTLE_FRAMES`, `settleAgain`, `cachedCascade.ts:16-18`; `CasterWatch`, `cascadeCache.ts:61`). The rule moves
to `render/lights/casterMotion.ts` (renderer-neutral) so both paths use it. 0741's 240-frame refresh is dropped:
material edits invalidate the casters that use them (the caster row holds a material version).

**Why a moving camera now gains.** Pages are anchored to the world, so a moving camera only draws pages that come into
view. A level matched to a pixel at distance *d* has pages 128·*d*·θ wide: at 1440p Quality (θ ≈ 1.2 × 10⁻³ at the
internal height of 960) that is 1.5 m at 10 m and 15 m at 100 m. At 8 m/s the 10 m band crosses 5 page widths a second,
about 1/12 of a page a frame. Estimated, a walking camera draws 1–5 % of resident pages a frame: 10–40 pages of 128²,
against 0741 redrawing 4 cascades of up to 4096² each time they move. Wave 0 measures it.

### 4. Drawing only dirty pages

**The caster table** (`vsm/casters.ts`, storage buffer, a row per caster instance): world matrix, world box, previous
box, geometry id, material id and version, flags (opaque / cutout, mover, casts, mirrored, too small, 0710). It is fed
by the Babylon side (§6) from what already exists: 0739's caster boxes, 0740's instance table rows for batches, the
skinning bounds of 0370 (`render/skinning/skinBounds.ts`). A row is uploaded when it changes, so a still scene uploads
nothing (0740's rule, and the zero-allocation goal).

**Culling into pairs** (`vsm/cull.ts`, compute): for each caster and each map, the caster's box gives a rectangle of
pages; for each page in it that is on this frame's render or compose list, a pair is appended (`instance, page`) to its
geometry's bin. Tested per caster as today: the size rule (0710) against the camera, cutout casters only where their
material is ready. Then a prefix sum gives each bin's start and writes its indirect arguments (0781's binning, step 5).
Capacity: 65,536 pairs on Medium and High, 131,072 on Ultra; overflow drops pairs and raises a counter, never writes out
of range.

**Raster** (`vsm/raster.ts`): raw WebGPU pipelines on Babylon's render encoder (as `cascadeCopy.ts` and
`visibility/gpuCulling.ts` already do), one render pass per pool:
- **Clear:** one instanced draw of a quad per page to draw, writing the far depth (depth compare `always`).
- **Compose:** one instanced draw of a quad per composed page, writing the static page's depth with `frag_depth`
  (Sundial `raster.ts:135-137`; 0741 restores rectangles the same way).
- **Casters:** per bin, one `drawIndexedIndirect` whose instances are the bin's pairs. The vertex shader reads the
  pair, the caster's world matrix and the page's map, transforms the vertex into the map's clip space, scales and
  offsets it into the page's 128² rectangle of the pool, and writes four **clip distances** against the rectangle's
  edges (Sundial `raster.ts:36-77`). Without the `clip-distances` feature the pipeline has a fragment stage that
  discards outside the rectangle. Depth compare `less`, so the hardware depth test, early depth and compression all
  work.
- **Bins and pipelines on the classic path** (M3 not built):
  - **Opaque rigid casters:** a position-only pipeline that reads **Babylon's own vertex and index buffers** (the
    `GPUBuffer`s under a mesh's position `VertexBuffer` and its index buffer). One bin per geometry; pipelines cached
    per vertex layout (stride, offset, format), of which the tech demo has a handful.
  - **Cutout casters:** + the UV buffer and the material's alpha source (albedo or opacity texture, cutoff), one bin
    per (geometry, material); the plain threshold, as cascades use (0779 §3).
  - **Skinned and morphed casters:** positions from the engine skinning kernel's output storage buffer (0370), so
    they are rigid draws of this frame's pose.
  - **Babylon-path casters**, which no raw pipeline can draw: graph materials that move vertices or clip by their own
    graph. They draw through Babylon's shadow-depth effect into each dirty page with a viewport and scissor per page,
    as cascades draw today, at most `babylonPageDraws` (128) draws a frame; past it they wait a frame. Beyond
    `shadowMovesDistance` of the camera (tier, 30–80 m) a `shadowMoves` caster counts as rigid and takes the raw path
    in its rest pose (Unreal's "World Position Offset Disable Distance").
- **Draw count, CPU side:** one draw per bin that has pairs, recorded once into a `GPURenderBundle` per pool and
  replayed while the bin set doesn't change (GPU-written arguments, 0734's rule). A still scene: the bundles replay
  with zero instances (or the pass is skipped when the GPU-read counters show no pages, a frame late). Per-frame
  JavaScript: the parameter upload (~2 KB), the changed rows, and a fixed number of dispatches.
- **Level of detail:** a classic caster draws the LOD level its `LODGroup` chose for the main camera when its page is
  drawn. A later LOD switch doesn't invalidate the page (Unreal's default; its `r.Nanite.VSMInvalidateOnLODDelta` is
  experimental).

**The cluster path, when 0781 is built** (its §7: "M4 gets a depth-only draw of any view's cut, culled per page"):
- Cluster instances are rows of 0781's instance table, not ours.
- Cull pairs are (visible cluster, page): the BVH and cluster tests of 0781 §4 run per map with the orthographic
  error at **one texel of the page's level** (or mip), so coarse pages draw coarse clusters; the page's rectangle
  replaces the view frustum.
- One opaque bin for all cluster casters (0781's raw depth-only pipeline with the page routing above), cutout bins per
  material. Same clear, compose and clip rules.
- Classic casters keep the classic bins; both draw into the same pages.

### 5. Sampling

**The projection pass** (`vsm/project.ts`, compute at internal resolution, per camera, after marking and the raster,
before the render pass). From the geometry pass's view depth and normals it computes, per pixel:
- **the sun's shadow** into `vsmSun` (`r8unorm`);
- **up to 16 local lights' shadows**, 4 bits each, into `vsmLocal` (two `r32uint`), for the lights whose screen
  rectangle and depth range the pixel's 8 × 8 tile overlaps (one pass over all lights, as Unreal's
  `r.Shadow.Virtual.OnePassProjection`). A light's slot is its place in the camera's slot list (§7).

Why a screen pass, not a lookup in every material:
- **Cost follows pixels, not overdraw**, and the expensive filter runs once per pixel.
- **No new samplers or textures in opaque materials:** they read two mask textures, and lose a shadow map (two
  samplers with PCSS) per shadowed light. That removes 0709's and 0713's sampler pressure for these lights.
- **Materials stay read-only** (Sundial's ruling 1: a storage write in a material costs early depth).

**The filter, per light, from the Light's existing settings (0688), no new public fields:**
- `shadowQuality: "pcss"` (where the tier has `softShadows`) → **SMRT**, as Unreal: rays from the receiver toward
  points on the light (a cone of `lightSize` degrees for the sun, a sphere of `sourceRadius` for local lights,
  scaled by `shadowSoftness` as 0688 does), each marched in steps through the map at the receiver's level (falling
  back coarser where a page is missing), with Unreal's clamps on ray angle and length. A ray is blocked where a step
  passes behind the stored depth by more than the step's thickness. The light's visibility is the share of rays not
  blocked. Ray directions use interleaved gradient noise rotated each frame (the noise 0688's contact shadows use),
  and the upscaler's accumulation (0780) resolves it, as TSR does for Unreal.
- `shadowQuality: "pcf"` → a hard shadow: a 3 × 3 PCF (four point loads per tap row, separable weights, Sundial's
  ruling 3), skipped where the page's min/max says the footprint is all lit or all shadowed (Sundial `minmax.ts`).
- **Bias:** the receiver moves along its geometric normal by `normalBias` texels of the level it reads (default 0.5,
  Unreal's `r.Shadow.Virtual.NormalBias`) plus the Light's `shadowNormalBias` metres; a constant depth bias of one
  texel of depth. The Light's `shadowBias` doesn't apply, as in Unreal. 0688's per-cascade texel bias has no place:
  every level's bias is already in its own texels.
- **Why SMRT over 0688's PCSS:** PCSS searches blockers in one continuous map. In a paged map its search region
  crosses pages and levels, every tap through the page table, and its penumbra is estimated from an average blocker
  depth, which leaks under thin casters. SMRT's taps are point loads (cheap through a page table), its steps can change
  level, and its cost is set exactly by rays × steps. PCSS stays the WebGL2 path.
- **Ray and step counts** by the tier's `shadows`: Medium 2 × 4, High 4 × 6, Ultra 8 × 8 (Unreal's Epic), for the sun;
  local lights one step lower.

**Forward lookups** (`vsm/receiver.ts`, a WGSL library): one 2 × 2 compare through the page table, at the marking rule's
level with the coarse fallback. Used by:
- blended and transmissive materials (they have no geometry-pass depth), water, and any draw into a target of another
  size (probes, half-res transparents, render-texture cameras), which read no mask (0688's rule for contact shadows).
  They bind the page table (a storage buffer, `effect.setStorageBuffer`, `webgpuEngine.pure.js:3341`) and the pools
  with `textureLoad`, adding no sampler (Sundial `SundialBabylon.ts:1163-1177`);
- volumetric fog: `volumetricFog.ts`'s `bindShadow` gets a virtual branch that samples the coarse level at each froxel
  (Unreal's coarse pages for fog), so froxel shadows have 39 cm texels within 200 m, about what the far cascade gives
  now.

**Receivers in the material** (`contactShadowMaterial.ts`, which owns the `lightShadow` point and appends the cloud
shadow's code, gains the VSM code beside it, since Babylon would duplicate the light loop for a second plugin there):
- opaque and cutout: `shadow *= mask(slot of light X)`, with the light-index table written per draw as contact
  shadows already do (`hardBindForSubMesh`);
- blended and other-size targets: `shadow *= vsmLookup(light X)` under `MYCO_VSM_DIRECT`;
- cloud and contact shadows multiply as before.

### 6. How it fits Babylon and the rest

- **Lights.** `lighting.ts` emits a `VirtualShadowRequest` instead of a `ShadowRequest` for lights in a VSM slot. Their
  Babylon lights keep `shadowEnabled` false, so no shadow generator, task, render target or shadow define exists for
  them; their materials compile without shadow samplers. A slot change is a uniform (the slot table), not a recompile.
  Turning the tier setting on or off recompiles lit materials once, as contact shadows do.
- **The frame graph** (`frameGraph.ts`, one writer): one `FrameGraphMycoVirtualShadowTask` per frame graph
  (`babylon/virtualShadowTask.ts`), with per-view steps after each geometry pass: mark, manage, cull, raster,
  project. `updateShadowTasks` and the cascade cache are not built for VSM lights. Plan key: whether VSM is on, the pool
  sizes and the local slot count, never which lights or pages.
- **The caster feed** (`babylon/virtualShadowCasters.ts`): Babylon meshes, 0740 batches and skinned meshes to caster
  rows and geometry ids; mover flags from `casterMotion.ts`; boxes from 0739 and 0370. On the render thread (0754) it
  is the gather half's output, like other render proxies.
- **Warm-up (0698, 0769):** the raw pipelines compile at engine start (a handful). After a load, the warm-up renders
  until no page is pending, so the first frame isn't the coarse fallback.
- **WebGL2: nothing changes.** Cascades (0053, 0110), 0741's cache and 0702/0711's maps stay its path. WebGPU in
  compatibility mode (no storage buffers in the vertex stage) takes it too. The renderer warns once.
- **Babylon internals relied on:** the device, the render encoder and `_endCurrentRenderPass` (as `cascadeCopy.ts`),
  the `GPUBuffer`s under vertex and index buffers. No change to the Babylon patch is expected; spike S2 confirms.
- **Public API (0010):** `QualityTier.virtualShadows` and `RenderStats` page counters. Nothing Babylon.

### 7. Which local lights get a virtual map

- Per camera, the shadow-casting spot and point lights whose range meets the view, nearest first by the distance from
  the camera to their sphere, take at most 16 slots (`render/lights/virtualShadowRules.ts`, pure).
- A light keeps its slot until it is 25 % farther than the 16th light (hysteresis), so slots don't trade every frame.
- Lights past 16 in a camera's view are lit unshadowed there, as 0709 drops the farthest shadows past its budget.
- Area lights stay unshadowed (0688).

### 8. Debug views and counters

- **Views** (`DebugView`, `renderPolicy.ts:63`, and the editor's view menu), drawn by
  `babylon/virtualShadowDebugView.ts`:
  - `vsmLevel`: each pixel tinted by the clipmap level or mip it reads (Unreal `mip`, `clipmapvirtual`);
  - `vsmPage`: the virtual page grid over the image (`vpage`);
  - `vsmCache`: green cached, red drawn this frame, blue composited (static cached, movers drawn) (`cache`);
  - `vsmPool`: the static and composite pools as thumbnails, with occupancy;
  - `vsmRays`: SMRT rays that ran per pixel after the min/max skip (`raycount`).
- **Counters** (read back a few frames late, `vsm/counters.ts`): requested, resident, allocated, drawn, composited,
  invalidated, evicted, allocation failures, pairs, pairs dropped, the current `lodBias` offset. Profiler rows, and
  `RenderStats.shadowPages` for games and the benchmark.
- **GPU time per step** (mark, manage, cull, raster, project) with timestamp queries where the adapter has them.

### 9. Settings, memory and time budgets

**`QualityTier.virtualShadows: boolean`**: Low false, Medium, High, Ultra true; migrates through `RENDERING_KEYS`
(`core/graphics.ts:324`), a stored tier reads false so projects look as they do. Everything else follows the tier's
`shadows` (`render/lights/virtualShadowRules.ts`):

| `shadows` | Pools (static / composite) | `lodBias` | Pages a frame | Sun SMRT | Mark stride |
|---|---|---|---|---|---|
| medium | 256 / 128 pages | +1 | 64 | 2 × 4 | 2 |
| high | 1,024 / 256 | 0 | 256 | 4 × 6 | 1 |
| ultra | 2,048 / 512 | 0 | 512 | 8 × 8 | 1 |

`shadowDistance` keeps its meaning for the coarse pages and the WebGL2 path; the sun's virtual maps shadow to the
horizon (level 15, 32 km).

**Memory** against today's sun cascades (local maps not counted on either side):

| | Today (WebGPU) | VSM |
|---|---|---|
| High | 3 × 2048² = 48 MB, + 0741's copies | 80 MB pools + 2 MB sun tables + 15 MB masks at 1440p Quality = 97 MB |
| Ultra | 4 × 4096² = 256 MB, + 96 MB copies | 160 MB pools + 2 MB sun tables + 33 MB masks at native 1440p = 195 MB |

Local lights then cost page-table bytes (21,845 entries × 8 bytes = 175 KB a spot, 1 MB a point light; 17 MB for 16
point lights at most) and
pages from the shared pool, instead of a 1024–2048² map or a cube each.

**Will 1,024 pages hold a 1440p frame?** With the level matched to the footprint, a page's texels are 0.5–1 of a
pixel's footprint, so a page covers about 128² × 0.5 ≈ 8,000 pixels facing both camera and light; with typical
obliquity, about 4,000. At 1440p Quality (1.64 M internal pixels) that is ~410 pages, ~600 with level and page
fragmentation, plus 64 coarse: ~670, under High's 1,024. Native 4K at Ultra would need ~3,100 against 2,048, and the
pool-pressure rule raises `lodBias` by about 0.5. Sundial's lab holds a 1600 × 900 frame in the same 1,024. Spike S2
measures it.

**Time budgets** (GPU, the owner's Radeon 8060S, 1440p output, High with upscaling Quality, night city):

| Step | Budget | Basis |
|---|---|---|
| Mark | 0.15 ms | Sundial 0.03 ms on an RTX 5060, 0.3–0.4 ms on an Intel iGPU, at 1.44 M pixels |
| Invalidate, allocate, lists, cull | 0.25 ms | ~12 fixed dispatches over ≤ 230 k page entries and the caster table |
| Raster, still camera | 0.05 ms | Sundial ~0.05 ms static; ours replays empty bundles |
| Raster, walking camera with crowds | 0.5 ms | 10–40 new pages plus composed pages with movers |
| Raster, camera cut | ≤ 3 ms a frame for 2–3 frames | `pagesPerFrame` caps it |
| Projection, sun SMRT 4 × 6 | 0.8 ms | 1.64 M px × 24 steps × 2 loads; min/max skip of 60–79 % (Sundial) not counted |
| Projection, 16 local lights | 0.5 ms | Only pixels in each light's rectangle and range |
| **Total, walking** | **≤ 2.2 ms** | Against the cascades' 3.6 ms of the town before 0741 (345 draws), and 0741's +1.0 ms while moving |

**CPU (render thread):** ≤ 0.2 ms a frame for VSM, the same with 1,000 and 100,000 casters when they are still; zero
per-frame allocation.

### 10. How it is measured on the night city (0780 Part 3)

- **A/B flag:** `shadows=vsm|cascades` in the bench URL, same tier, same path; runs paired and reported with their
  spread (0740's method).
- **Stations added to the path:**
  1. still camera on a plaza (the cache: raster should be ~0);
  2. street walk at 1.5 m/s with the crowds (movers);
  3. a car at 15 m/s along an avenue (page churn);
  4. a 180° turn in 0.5 s (marking and allocation);
  5. a cut to the rooftops (the `pagesPerFrame` cap, frames to converge);
  6. the moon sweeping 1°/s (band refreshes);
  7. the 16 shadowed spots in view at once (slots, local projection).
- **Recorded per station:** frame, CPU and GPU ms (p50, p95, p99), GPU ms per VSM step where timestamps exist, and
  the page counters (§8).
- **Gates:**
  - **Container (SwiftShader):** pages requested and drawn, and pairs, at the 8 fixed poses within ±3 % (they are
    deterministic, like 0780's draw counts); `cpuMs` p50 ≤ ×1.25 baseline.
  - **Owner's machine:** with `vsm`, GPU p95 at every station no worse than with `cascades` on the same tier, and the
    total VSM steps within §9's budget at stations 1–3; allocation failures 0 at High after convergence; at most 3
    frames of coarse fallback after the cut.
  - **Look:** e2e captures of the tech demo's harbour and the night city's plaza in both modes, compared by eye by the
    coordinator for acne, peter-panning and leaks (run once, by the coordinator).

## Alternatives considered

- **Better cascades with caching only** (scroll 0741's cascades as Unreal's old cached CSM did, and keep local maps).
  Works on WebGL2 and builds on what exists. But resolution stays per cascade (at Ultra the far cascade's texels are
  about 6 cm over 250 m whatever the screen), shadows still end at `shadowDistance`, scrolling needs two clipped strip
  draws per step and does nothing for local lights, and memory stays 256–352 MB at Ultra plus a map per local light.
  It remains the WebGL2 path.
- **A shadow atlas of tiles without virtual paging** (HDRP's and URP's: each light gets a tile sized by its screen
  coverage, cached per light). Simple and good for small local lights, but the sun still needs cascades, a tile has one
  resolution over its whole frustum (a big spot near the camera is coarse where it matters), and a moving caster
  redraws the whole tile. Once the sun's pages, pool and invalidation exist, a spot map is a page table with mips: the
  marginal cost of virtual local maps is small, and they share the pool's memory.
- **Adopt Sundial (`@poqpoq/sundial`, MIT, Babylon 9 adapter) as a dependency.** Proven on our stack and measured. Not
  chosen: one directional light only; 2048 texels a level, which under-resolves at 1440p and above (§1); its own caster
  registry and geometry copies beside 0740's and 0781's tables and the render thread (0754); a `createTexture` patch on
  Babylon's device; receivers injected at `CUSTOM_LIGHT{k}_COLOR`, beside our `lightShadow` point; no fog, no SMRT, no
  local lights. Its ideas are ported with attribution (routing, compose, min/max, stride, bands), and spike S1 runs it
  as a measured reference.
- **Atomic raster into the pool** (EEVEE: `atomicMin` into an `R32UI` image; Unreal's Nanite VSM path). WebGPU core has
  no texture atomics; a storage-buffer pool with `atomicMin` from fragments loses early and hierarchical depth, the
  depth compression and the comparison sampler, and every fragment pays a global atomic. Reconsidered only if a
  compute rasteriser arrives with 0781's visibility-buffer gate.
- **One draw per (caster, page) with a scissored viewport through Babylon**, the shape cascades use today. On a cut,
  ~700 pages × ~20 casters each is ~14,000 draws at about 25 µs of JavaScript each (0710): 350 ms. Kept only for
  Babylon-path casters, capped at 128 a frame.
- **Mark from last frame's depth** (Sundial). One frame of lag on new pages; our geometry pass already gives this
  frame's depth before shadows are needed.
- **A lookup in every material instead of a projection pass.** No mask textures, but SMRT's cost would multiply by
  overdraw and the materials would bind a storage buffer and two pools. Kept for blended draws only.
- **PCSS (0688) on virtual maps.** See §5: blocker searches across pages and levels, and leaks under thin casters.
- **One 16k texture per level.** 1 GB of depth a level.

## Consequences

**Positive**
- Shadow texels follow screen pixels from 0.5 mm near the camera to the horizon, for the sun and for local lights.
- A still or slowly moving camera draws almost no shadow depth; a moving one draws only the pages it uncovers, where
  0741 redrew whole cascades.
- Movers cost their own draws over cached pages, whatever stands still under them.
- Local lights take pool pages, not a map each; no shadow sampler in opaque materials for any VSM light, so 0709's and
  0713's limits stop biting for them.
- Soft shadows harden at contact physically (SMRT), and their cost is set by a tier table.
- Shadow cost is independent of the number of still casters, and per-frame JavaScript of the number of casters.
- The cluster path (0781) plugs in as one more pair source.

**Negative / costs**
- **A second shadow system** beside the WebGL2 one, both kept working and looking alike; e2e captures in both.
- **A large raw-WebGPU module** with ~12 kernels and its own pipelines, checkable only in a browser beyond its pure math.
- **Babylon internals** (the encoder, buffers under vertex buffers) to re-check on each upgrade.
- **Coarse frames after a cut**: up to 2–3 frames of coarser shadows while pages are drawn.
- **SMRT noise** depends on the upscaler's accumulation; with upscaling off (Medium's SMAA) Medium uses 2 × 4 and may
  show grain at penumbrae.
- **Forward-shaded transparents** read a 2 × 2 lookup, and fog the coarse level, coarser than opaque surfaces.
- **Vertex-animated graph materials** near the camera draw through Babylon per page, capped; far ones cast their rest
  pose.
- **A LOD switch doesn't redraw** a page, so a cached shadow can show the LOD of when it was drawn.
- **Memory floor:** the pools exist even in a small scene (16–160 MB by tier).
- **Terrain** (0689) will likely be the largest depth cost, as Fortnite found; its tiles are ordinary casters here.

## Deprecates

On WebGPU with `virtualShadows` on: Babylon's shadow generators and tasks for VSM lights, 0741's cascade cache, 0702 and
0711's caching of local maps, `cascadeBias.ts`, the shadow budget's dropping for VSM lights (they bring no map for
`shadowBudget.ts` to drop). All stay for WebGL2 and for the setting off; nothing is removed. The mover rule moves from
`babylon/cascadeCache.ts` to `render/lights/casterMotion.ts`, used by both.

## Open questions

- **Page HZB culling** (Unreal's "HZB Culled" non-Nanite stat): culling pairs against last frame's page depth.
- **Finer transparent marking** (EEVEE's transparent usage tagging) instead of coarse pages for blended surfaces.
- **Skipping marking for back-facing pixels** (N·L < 0): saves pages, but skin and foliage translucency (0767) read
  shadows from behind.
- **A per-object invalidation setting** (Unreal's Shadow Cache Invalidation Behavior: Auto, Always, Rigid, Static).
- **Far non-cluster casters**: distance-field shadows (Unreal) or dropping classic casters from coarse pages.
- **Large worlds** (M8): the depth range from the world's caster bounds won't scale to streamed kilometres.
- **M5 (many lights):** whether stochastic traced shadows replace local virtual maps past the 16 slots.
- **`clip-distances` coverage** across target browsers (spike S2 records it); the discard fallback's cost.
- **`lodBias` per tier** is a guess anchored on Unreal's advice and Fortnite's halving; G0 sets it.

## Build plan

Starts after M2's benchmark exists (0780 Part 3). Independent of M3; wave 5 needs 0781's wave 3.

**Wave 0: spikes** (parallel, in `spikes/`, nothing in `src/`; numbers to the build log).
- **S1, reference:** Sundial's Babylon adapter in the night city on the owner's machine and the container: its pass
  times, pages, and frame against our cascades at the same tier. Calibrates §9.
- **S2, raster and pool:** in Babylon's encoder, a 4096² `depth32float` pool; page-routed instanced draws from
  Babylon's own vertex and index buffers for the tech demo's caster layouts; clip distances against discard; compose
  by `frag_depth`; bundle replay over GPU-written arguments; marking at 1440p; pages a frame for stations 1–5; which
  target browsers expose `clip-distances` and `timestamp-query`.
- **S3, receivers:** the mask read at the `lightShadow` point and a storage buffer plus two pools in a blended PBR
  material through the WGSL processor (bind groups, samplers unchanged); SMRT at 2 × 4, 4 × 6, 8 × 8 at 1440p Quality.
- **Gate G0:** the coordinator corrects §9's budgets, pool sizes and `lodBias` from S1–S3. If S2's raw pipelines can't
  read Babylon's buffers, the fallback is copying caster positions into a shared buffer at load (0781's pool, early),
  as an amendment.

**Contracts** (the lead commits these before wave 1):
- `render/vsm/layout.ts`: every record (page entry, map, caster row, pair, bin, params, counters) as words, and the WGSL
  structs generated from them, with a test.
- `render/vsm/pageMath.ts`: signatures and constants of the pure page math (level placement and snapping, toroidal
  slots, footprint to level and mip, box to page rectangle, band rule), mirrored into WGSL from the same constants.
- `render/vsm/index.ts`: the port the Babylon side calls (`VirtualShadows`: `setMaps`, `setCasters`, `markView`,
  `encodeFrame`, `encodeView`, `counters`).
- `render/lights/virtualShadowRules.ts`: `VirtualShadowRequest`, the tier table type, slot types.
- `core/graphics.ts`: the `virtualShadows` field's type only.

**Wave 1** (parallel; no file shared; renderer-neutral):

| Task | Files | Model |
|---|---|---|
| T1 Page math, tested against hand cases (snapping, wrap, levels, mips, faces) | `vsm/pageMath.ts`, test | Large |
| T2 Layout and WGSL structs | `vsm/layout.ts`, test | **Small** |
| T3 Pool, free list, LRU, allocation and render lists | `vsm/pool.ts`, `vsm/manage.ts` | Lead |
| T4 Marking, coarse pages, local-light tile lists | `vsm/marking.ts` | Large |
| T5 Caster table uploads and invalidation kernel | `vsm/casters.ts`, `vsm/invalidate.ts`, tests | Large |
| T6 Pair culling, binning, indirect arguments | `vsm/cull.ts` | Lead |
| T7 Tier field, parsing, migration, inspector | `core/graphics.ts` (one writer), tier inspector | **Small** |
| T8 Counters and readback | `vsm/counters.ts` | **Small** |
| T9 Slot rules and tier table | `render/lights/virtualShadowRules.ts`, test | **Small** |
| T10 Mover rule moved out of the cascade cache | `render/lights/casterMotion.ts`, `babylon/cascadeCache.ts` | **Small** |

**Wave 2: the sun on the classic path** (parallel):

| Task | Files | Model |
|---|---|---|
| T11 Raster: clear, compose, opaque, cutout and skinned pipelines, clip and discard variants, bundles | `vsm/raster.ts` | Lead |
| T12 The frame-graph task and wiring; `VirtualShadowRequest` in the rig | `babylon/virtualShadowTask.ts`, `frameGraph.ts`, `shadowPasses.ts`, `lighting.ts` (one writer each) | Lead |
| T13 The caster feed: meshes, batches, skinned buffers, geometry ids | `babylon/virtualShadowCasters.ts` | Large |
| T14 Projection (hard PCF, min/max), masks, the receiver code at `lightShadow` | `vsm/project.ts`, `vsm/receiver.ts`, `contactShadowMaterial.ts` (one writer) | Lead |
| T15 Forward lookups for blended and other-size draws | `babylon/virtualShadowMaterial.ts` | Large |

Exit: sun shadows through VSM on WebGPU, hard, cached; the first A/B on the night city in the build log.

**Wave 3: quality and tooling** (parallel):

| Task | Files | Model |
|---|---|---|
| T16 SMRT | `vsm/project.ts` | Lead |
| T17 Volumetric fog through coarse pages | `volumetricFog.ts` (one writer) | Large |
| T18 Debug views | `babylon/virtualShadowDebugView.ts`, `renderPolicy.ts` | Large |
| T19 The view menu entries and Profiler rows | `editor/sceneTools.ts`, `editor/ui/SceneTools.tsx`, the Profiler's rows | **Small** |
| T20 Sun bands and the pool-pressure bias | `vsm/manage.ts` (after T3), `vsm/pageMath.ts` | Large |
| T21 Benchmark stations, `shadows=` flag and gates | the night-city sample's bench scripts, `tools/nightcity-bench/compare.mjs` | **Small** |

**Wave 4: local lights** (parallel):

| Task | Files | Model |
|---|---|---|
| T22 Spot and point maps: mips, faces, marking and invalidation for them | `vsm/pageMath.ts`, `vsm/marking.ts`, `vsm/invalidate.ts` | Lead |
| T23 Slots per camera, local masks, SMRT for local lights | `vsm/project.ts`, `babylon/virtualShadowTask.ts` | Large |
| T24 The rig gives local lights VSM requests and no Babylon maps | `lighting.ts` (one writer) | Large |

**Wave 5: clusters and the finish** (after 0781 wave 3): T25 cluster pairs with per-page error through 0781's
depth-only pipeline (`render/clusters/` through its port only, `vsm/cull.ts`; Lead); T26 Babylon-path casters with
scissored per-page draws, capped (`babylon/virtualShadowCasters.ts`; Large); the e2e captures, run once by the
coordinator; implementation status; the gates recorded.

**Hotspots (one writer each):** `frameGraph.ts`, `shadowPasses.ts`, `lighting.ts`, `contactShadowMaterial.ts`,
`volumetricFog.ts`, `core/graphics.ts`, `vsm/manage.ts`, `vsm/project.ts`.

**Small-model tasks** are those whose contract fixes the answer: T2, T7, T8, T9, T10, T19, T21. Kernels, raster,
projection and anything in the frame graph stay with leads.

**Guard:** `render/vsm/` imports no Babylon (the existing `babylonImports` guard, extended to the folder).

## As built: wave 3

Built without a GPU: kernel decisions are KSL rules tested as JavaScript, every module's WGSL validated with naga,
wiring tested on NullEngine or a recording device. The numbers a GPU spike would set use this record's defaults and
are listed under "To tune on GPU".

- **T10, the mover rule** is `lights/casterMotion.ts` (`stepCasterMotion`, `resetCasterMotion`,
  `CASTER_SETTLE_FRAMES`, `settleAgain`), shared by `cascadeCache.ts` and `virtualShadowCasters.ts`
  (`cachedCascade.ts` re-exports it). Moving it fixed the VSM caster feed's doubling, which never fired; a fidgeter's
  first move there now lasts 60 frames, as on the cascades.
- **The stale composite index** (wave 2's open item): `vsm/manage.ts` clears `pageTable[].composite` at each frame's
  start and when a page is reclaimed.
- **T20, sun bands and pool pressure (§1, §3).** Each level keeps its own band angle and base; `pageMath.ts`'s
  `bandLevel` picks the one level re-based a frame (the level most out of band, by ratio), and a turn larger than
  `SUN_JUMP_DEGREES` (1°) re-bases them all. `vsm/maps.ts` writes a base and a depth range per level. Pool pressure is
  `vsm/pressure.ts`, stepped on the CPU from the read-back counters (`counters.arrivals`): failures above 1% of
  requests for 8 frames add 0.5 to `lodBias`, 120 clean frames take 0.25 off, up to 2; it reaches marking, projection
  and receivers through `PARAMS.PRESSURE_BIAS` and `material.sunBias`. Under the 0780 tiers' level ranges
  (decision D46), levels 14 and up are never re-based on a turn alone.
- **T16, SMRT (§5)** is in `vsm/project.ts` with its rules in `vsm/rules.ts` (`vsmTraces`, `vsmRayOffset`,
  `vsmRayLength`, `vsmRayStep`, `vsmRayBlocked`, `vsmRayReach`, `vsmRaysClear`, `vsmRaysLit`). Rays run for `pcss`
  with a cone above 0 (clamped to `VSM_MAX_CONE_DEGREES`, 10°): a golden-angle spiral rotated by interleaved gradient
  noise that turns each frame, geometric steps from 2 texels out to the casters' nearest depth (`MAP.CASTERS_NEAR`),
  a coarser level where a page is missing, and the lit skip over the min/max blocks when the rays reach 12 texels or
  less. Rays × steps per tier: Medium 2 × 4, High 4 × 6, Ultra 8 × 8; `pcf` and hard suns take the hard filter.
- **T17, volumetric fog (§5).** Under virtual shadows (`volumetricLayout`'s `shadow: "virtual"`, define
  `VOL_SUN_VSM`, WGSL only), the media pass reads the sun through `vsm/receiver.ts`'s `mycoVsmSun` at a footprint of
  1.5 × the coarse level's texel, so the fog reads the always-resident coarse pages; the coarse level is
  `virtualShadowMaterialState(scene).coarseLevel`. The pass binds the two pools (14 textures in all) and the page
  table, maps, lists and items as storage.
- **T18, debug views (§8)** are `babylon/virtualShadowDebugView.ts`: one raw WebGPU full-screen pass after the frame,
  as `giDebugView.ts`, over the camera's rectangle, with the colours as KSL in `vsm/debugColours.ts`. The projection
  mask carries what they show, so the views cost nothing when hidden: r the sun, g the share of rays that ran, b the
  level read from the first (0: no page), a `vsmDebugCode` (the cache state, `vsmCacheState`, and a hash of the
  physical page). `vsmCache` shows composite pages yellow, not blue, so they stand apart from `vsmRays`' blue.
  `vsmPool` lays the static then the composite pool side by side at one scale. `DebugView` gains the five views
  (`renderPolicy.ts`, `isVirtualShadowDebugView`).
- **T19, editor.** The View menu's five "Shadow …" entries are disabled with the reason
  (`virtualShadowViewsUnsupported`: WebGL2, or a tier whose shadows aren't virtual) through the viewport port's
  `virtualShadowViewsUnavailable()`. The Profiler's "Shadow pages" row shows requested pages, with resident, drawn and
  composed beside them, and failures and the pool-pressure bias when there are any; `RenderStats` carries them as
  six `vsm*` fields rather than one `shadowPages` object.
- **Not built in wave 3:** per-step GPU timestamps (§8), legends for the five views, the counters for invalidated,
  evicted and pairs in the row.

**To tune on GPU:** `SUN_JUMP_DEGREES`; `VSM_MAX_CONE_DEGREES`; the lit skip's 12-texel reach; the 2-texel first
step; the pressure constants; rays and steps per tier; the fog's 1.5 × coarse texel; the debug colours and their
alpha. Also to check on GPU: the mask's orientation in the debug views (top-left against bottom-up).

**References for wave 3:** Unreal Engine's VSM documentation (`r.Shadow.Virtual.SMRT.*`, the visualisation modes);
poqpoq Sundial (above); Blender EEVEE's shadow tracing (`eevee_shadow_tracing.bsl.hh`, ideas only); Jimenez,
"Next Generation Post Processing in Call of Duty: Advanced Warfare", SIGGRAPH 2014 (interleaved gradient noise).

## As built: wave 4

Local lights, built without a GPU as wave 3 was (KSL rules tested as JavaScript, every VSM module's WGSL and the lit
material's local-mask code validated with naga 31, wiring tested on NullEngine or a recording device).

- **T22, local maps (§1).** `vsm/pageMath.ts` makes a local map's world-to-clip (`localClip`, `spotClip`,
  `pointClip`: a square frustum per map, depth 0 at `LOCAL_NEAR` (0.05 m) and 1 at the range, point faces in
  `cubeFace` order) from a typed-array pose (`LOCAL_POSE`), and its mip-0 texel (`localTexel`). A box's pages in a
  local map are `vsmLocalBounds` (KSL): the part of the box in front of the light's plane (corners and the edges'
  crossings), within its range, clamped to the map; `vsmBoxBounds` takes it for local maps, so invalidation and pair
  culling no longer take a whole face for a box behind it. Marking (§2) and the coarse last mip were already in place.
- **T23, slots, maps and masks (§2, §5, §7).** `vsm/locals.ts`: `VsmLocalLights` (the frame's drawn shadowed local
  lights), `VsmViewLocals` (a view's 16 slots through `VirtualShadowSlots`; candidates are the lights whose sphere's
  box the view sees, `localScreenRect`, by distance to the sphere; each slot's rectangle in depth texels and depth
  range for marking's tiles), `VsmLocalMaps` (the union of every view's slotted lights as `VsmLocalState`s, a light's
  pages invalidated when its pose, range, angle or kind changed). The task works every view's slots out when the
  frame begins, so all views' lights have maps before the first view marks. The projection writes each tile's slots
  into a `rg32uint` local mask, 4 bits a slot (`vsmLocalPack`/`vsmLocalUnpack`, `vsm/rules.ts`): the footprint's mip
  or coarser, the normal bias of `VsmLight.normalBias` plus `normalBias` texels, then SMRT toward the light's sphere
  (`vsmLocalTanHalf`, the cone clamped to `VSM_MAX_LOCAL_CONE_DEGREES`, 30°; rays and steps the tier's `localRays`,
  `localSteps`) or the 3 × 3 PCF. `VsmLight`'s two pad words carry the slot's softness and normal bias. Lit materials
  read their light's slot of the mask at `lightShadow` (`mycoVsmSlots0/1`: the slot of each of the mesh's first eight
  lights, −1 none).
- **T24, the lighting rig.** Under `Graphics.virtualShadows` on WebGPU, shadow-casting spot and point lights get a
  VSM request and no Babylon shadow map; a parked light drops its map. A local light's softness is SMRT's sphere,
  `sourceRadius × shadowSoftness / 0.3` (`PHYSICAL_SOFTNESS`), for `pcss` on a tier with soft shadows, point lights
  included (SMRT has no cube-map limit); otherwise PCF.
- **Capacities.** `LOCAL_LIGHTS` 16 maps at once for all views together (page-table memory, §9): a second view's other
  lights past it are lit unshadowed. A light without a range reaches `LOCAL_MAX_RANGE` (1 km).
- **For 0783.** `VsmBuffers.requests` is the port for sample-driven page requests (T20): a pass may set bits for a
  view's lights between `markView` and `encodeView`. Under `manyLights` (T22) the task gives marking empty slot
  rectangles and the projection no slots, keeping the maps.
- **Not built in wave 4:** the forward lookup for local lights (`vsm/receiver.ts` has the sun only): blended draws,
  and draws into a target of another size (probes), light spot and point lights unshadowed under virtual shadows. A
  light that is off drops its maps (its pages are drawn again when it comes back on). Per-light page counters.

**To tune on GPU:** `VSM_MAX_LOCAL_CONE_DEGREES`; `LOCAL_NEAR`; the local normal bias (texels and the one-texel step
toward the light); the local rays and steps per tier; the 16-light map capacity; the slot rectangles' widening.
Also check: point faces' seams, spot frustum edges, a light behind and beside the camera, a moving light's pages
redrawn, a slot traded with hysteresis.

**References for wave 4:** Unreal Engine's VSM documentation (local lights: a map with mips per spot light, six per
point light, pages invalidated when the light moves; SMRT for local lights toward the source radius).

## As built: local lights' forward lookup (after wave 4)

Wave 4's open item: blended draws and draws into a target of another size (probe faces, half-resolution passes) lit
virtually shadowed spot and point lights unshadowed. Built without a GPU as waves 3 and 4 (KSL rules run as JavaScript,
the receiver's and the lit material's WGSL validated with naga 31, wiring tested on NullEngine and the fake device).

- **Forward records.** The core writes the frame's local lights (`setMaps`' order) after the views' slots in
  `VsmBuffers.lights`, from `VirtualShadows.firstForwardLight`: position, range, first map, kind and the Light's
  `shadowNormalBias` (`VsmLocalState.normalBias`, from `VsmLocalMaps.normalBias`, which redraws no page). A light the
  map table refused, and every row past the frame's lights, has `FIRST_MAP` `NONE`. The rows are view-independent, so
  any camera and every probe face reads them; the buffer grows by `localLights` rows (1 KB).
- **The lookup** is `vsm/receiver.ts`'s `mycoVsmLocalLight` (`VSM_RECEIVER_LOCAL_DECLARATIONS`,
  `VSM_RECEIVER_LOCAL_FUNCTIONS`, kept apart from the sun's so volumetric fog binds nothing more): the projection's
  `vsmLocalShadow` up to the filter (the face from the direction, the footprint's mip plus `localLodBias` and pool
  pressure, the first mip with a valid page, the normal bias in that mip's texels plus the Light's, one texel toward the
  light), then one 2 × 2 compare in place of PCF or SMRT. Its rules are KSL in `vsm/rules.ts`'s `VSM_LOCAL_MAPS`
  (`vsmLocalReaches`: no maps or out of range reads lit, never black; `vsmLocalPageTexel`; `vsmBilinear`; with
  `vsmLocalMap` and `vsmLocalTexel` moved there), which the kernels and the receiver share.
- **The material** (`virtualShadowMaterial.ts`): where the mask doesn't fit (blended, or another target size),
  `mycoVsmSlots0/1` hold each of the mesh's first eight lights' forward row (`VsmMaterialState.forwardLight`, −1 none),
  `mycoVsm.z` the local mip bias, and the draw binds the light records as `mycoVsmLights` (five storage buffers in the
  fragment stage). The mask's slots are read only where it fits.
- **Footprint of other targets.** A draw into a target that isn't its camera's size took the camera's footprint (finer
  than a probe face's); it now takes its own, from the scene's projection that draw and the target's height, for the sun's
  lookup too.
- **Cost a pixel, per shadowed local light:** 3 record reads, the first face's transform and texel (5 vec4 reads, one
  transform), then per mip tried the face's transform (4 reads, one transform), a table read, a page-table read (3 more
  on a composite page) and 4 depth loads: about 17 reads and 4 loads at the first mip, the common case; up to 8 mips.
  No sampler.
- **Limits.** A light in no view's slots has no maps, so a probe or blended draw lights it unshadowed (as an opaque draw
  does); an opaque draw lights a light it has no slot for unshadowed even when another view gave it maps. Probe captures
  run before the frame's VSM task, so they read the frame before's maps and rows (both of the same frame). Forward
  draws mark no pages: they read what the views marked, else coarser, down to the always-resident last mip. A hard
  2 × 2 compare: no soft shadows forward.

**To tune on GPU:** whether forward draws want the 3 × 3 PCF (16 loads) over the 2 × 2; the forward mip bias. Check:
a glass pane and particles under a spot and a point light (shadow matches the opaque surface behind at the same depth),
a probe capture beside a shadowed lamp (shadows in the reflection; no black faces), point faces' seams in a blended
draw, a light parked or past the 16-light capacity (lit, not black).

## As built: wave 5 (T25, T26)

Built without a GPU as waves 3 and 4 (KSL rules run as JavaScript, every new module's WGSL validated with naga 31,
wiring tested on NullEngine and the fake device).

- **T25, cluster casters** (`vsm/clusterPairs.ts`, kernels in `vsm/cull.ts`, the raster's cluster program,
  `babylon/virtualShadowClusters.ts`). Deviation from §4's "per map": **one cluster shadow view per virtual view**, culled
  with no planes and no occlusion, the error measured from the camera's eye in texels of the level marking picks at each
  cluster's distance (`pixelScale = 1 / (footprint · 2^bias)`, `vsmSunLevel`'s rule; orthographic views: the base
  footprint). A cut per map would run the culling up to 110 times a view; this puts every cluster at about one texel of
  the pages its own neighbourhood reads, for the sun and local maps together, as a classic caster draws the level its
  `LODGroup` chose for the camera (§4 "Level of detail"). Each view: `CLUSTER_PREP` (the view's still and moving opaque
  shadow bins' visible counts and first slots from the cluster draw arguments, through `render/clusters/`'s port only),
  `CLUSTER_PAIRS` (indirect: visible clusters × render then compose items, box over page, still clusters into render
  pages, movers into compose pages; static pairs from the front half of the buffer, composite from the back; overflow
  dropped and counted), `CLUSTER_FINISH` (two `drawIndirect` records). The raster draws each pool's pairs after its
  bins, vertices pulled by `clusterPull`, placed and clipped as classic vertices. Invalidation: `ClusterShadows` sends
  its still casters' changes and movers' boxes to the new `VirtualShadows.dirtyBox`. Cutout cluster surfaces cast through
  their classic levels under virtual maps (no cutout cluster pairs). The cluster culling's view capacity is 8 (cameras,
  four cascades, a view per virtual view).
- **T26, Babylon-path casters** (`vsm/pageDraws.ts`, the raster's merge, `babylon/virtualShadowPageDraws.ts`, the feed).
  A part whose material has its own shadow-depth shader (`shadowDepthWrapper`: a graph's vertex offset or alpha) keeps
  its row, hidden from the raw raster and moving, so its pages are composed; past `shadowMovesDistance` a moving graph
  without alpha draws raw and rigid (`vsmBabylonPath`). The GPU decides which pages exist and the CPU can't wait for it,
  so the CPU places the draws: the sun levels marking picks from the caster's nearest to one past its farthest distance,
  the pages its light-space box covers there (`VirtualShadows.sunLevel` gives the levels' rows), one 128² slot of a
  scratch atlas a page, shared by every caster over it, at most `babylonPageDraws` draws a frame (casters in turn; one
  that doesn't fit whole waits a frame). A hidden `ShadowGenerator` (PCF, on a directional light the scene doesn't list)
  draws each caster per slot with the slot's viewport and page matrix as the scene's view-projection, once a frame. Last
  in the composite pass, a quad per composed page that a slot holds keeps the slot's nearer depth. Sun only: local maps
  draw these casters raw (rest pose).
- **Not built:** leaving cluster-casting instances' classic casters out of the virtual maps' caster feed (both draw today:
  correct depth, extra cost; the cascades' expander can't serve the feed, whose rows are thin instances of batch
  sources); Babylon-path draws into local maps; a page whose receivers are far from the caster at a level outside the
  planned range misses its Babylon-path shadow.

**To tune on GPU:** the cluster error under virtual maps (`clusterPixelError` × `2^bias` texels) against classic LOD;
the visible-cluster capacity a virtual view needs (no planes: the whole scene's cut); the cluster pairs' capacity
(`tier.pairs`); the planned level range for Babylon-path casters (nearest to farthest + 1) and the 128-draw cap against a
forest of graph foliage; the atlas's depth convention under reversed depth and its viewport rows on WebGPU. Check: a
cluster rock's shadow on terrain near and far (no gaps between levels, no acne against its own cluster receivers), a
cluster mover's shadow composed each frame, wind-swayed graph grass and alpha-clipped graph leaves within and past
`shadowMovesDistance`, more Babylon-path casters than the cap (they take turns, no permanent loss).

## As built: the render-program leftovers (after wave 5)

Built without a GPU, as wave 5 (`claude/render-leftovers`).

- **Cluster-casting instances leave the caster feed.** The cascades' expander answers per instance after all
  (`CascadeExpander.clusterVersion` and `castsThroughClusters`, `meshBatches.ts`: an instance of a batch source is
  `p.list[i]` of its caster pass, whose `clustered` flag the cluster draws set; `CascadeUnion` forwards them). The feed
  (`virtualShadowCasters.ts`) takes them as `VsmClusteredCasters`, rewrites a mesh's rows when its version changes, and
  hides a row whose instance casts through clusters. Only while the cluster casters are drawn into the virtual maps
  (`virtualShadowClustersDrawn`: uploading, the culling not lost); `frameGraph.ts` hands the view the expander.
- **Babylon-path casters into local maps** (`vsm/pageDraws.ts`, `babylon/virtualShadowPageDraws.ts`). Each live local
  face (`VirtualShadows.localFace`: the face's table, texel and light-to-clip matrix) after the sun levels: the box's
  rectangle and depth range in the face's clip (`vsm/pageMath.ts`' `localRect`, the CPU mirror of `vsmLocalBounds`),
  mips from the nearest distance's to one past the farthest's (`localMip` with the tier's `localLodBias` plus the
  shadow's), the pages of each, and each page's clip (`localPageMatrix`: the face's perspective matrix scaled into the
  page, z or w−z under reversed depth, w the distance). The same 128² slots, cap and merge as the sun's.
- **Fixed:** a slot named its page by the level-local entry while compose items carry the global one
  (`table + entry`), so only the first sun level's Babylon-path draws merged; `VsmSunLevel` gains `table`.

**Check on GPU:** a cluster rock under a sun and a spot (one shadow, not doubled, no gap the frame clusters start or stop
casting); graph grass and alpha-clipped leaves in a spot's and a point light's virtual maps, near and far, under reversed
depth; Babylon-path casters at the second and later sun levels (merged, which they weren't).

## References

- **Unreal Engine documentation:**
  [Virtual Shadow Maps](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine)
  (cvars and behaviour quoted in Context and §1–§8).
- **Lauritzen, Olsson**, [Virtual Shadow Maps in Fortnite Battle Royale Chapter 4](https://www.unrealengine.com/en-US/tech-blog/virtual-shadow-maps-in-fortnite-battle-royale-chapter-4),
  Unreal Engine tech blog, 2023.
- **poqpoq Sundial** (MIT), [increasinglyHuman/poqpoq-sundial](https://github.com/increasinglyHuman/poqpoq-sundial) at
  `124a4fd`: `README.md` ("How it works", "Rulings learned the hard way", results), `src/core/raster.ts:36-77, 135-137`,
  `src/core/kernels.ts:41, 367, 678-707`, `src/core/wgsl.ts:76`, `src/core/minmax.ts:1-20`,
  `src/core/PagedShadowCore.ts:345, 599-613, 631, 1871`, `src/babylon/SundialBabylon.ts:1163-1177`.
- **Blender EEVEE** (GPL, ideas only), [blender/blender](https://github.com/blender/blender) at `c863909`,
  `source/blender/draw/engines/eevee/`: `eevee_defines.hh:78-126`, `shaders/eevee_surf_shadow.bsl.hh:5-11`,
  `shaders/eevee_shadow_tag_usage_transparent.bsl.hh`, `shaders/eevee_shadow_tracing.bsl.hh`, `eevee_shadow.cc:597-598`.
- **Fernando, Fernandez, Bala, Greenberg**, "Adaptive Shadow Maps", SIGGRAPH 2001. **Lefohn, Sengupta, Owens**,
  "Resolution-Matched Shadow Maps", ACM TOG 26(4), 2007.
- **WebGPU** (W3C CRD 2026-11-16): optional `clip-distances`; copies of depth formats are whole-subresource; read-write
  storage textures limited to `r32` formats; `maxTextureDimension2D` 8192.
- **Babylon.js 9.32.0:** `Engines/WebGPU/webgpuConstants.js:27`, `Engines/webgpuEngine.pure.js:3341`.
- **This repo:** `render/babylon/shadowPasses.ts:50-108`, `render/lights/cachedCascade.ts:14-28`,
  `render/babylon/cascadeCache.ts:61`, `cascadeCopy.ts`, `localShadows.ts`, `lighting.ts:80-91`,
  `contactShadowMaterial.ts:179-181`, `cloudShadowMaterial.ts:130-139`, `pbrInjection.ts:205-210`,
  `volumetricFog.ts:707-733`, `frameGraph.ts:430, 473-474, 578`, `geometryPasses.ts:235-245`,
  `visibility/gpuCulling.ts`, `gpuKernels/rangeAllocator.ts`, `render/skinning/skinBounds.ts`,
  `render/renderPolicy.ts:63`, `core/graphics.ts:23, 310-324`, `babylon/createEngine.ts:32`;
  [the render program](../plans/2026-12-render-program.md).
