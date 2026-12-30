# CM4 spike SP1: the engine's own GPU modules in the render core

**Status:** a spike's findings, 2026-12-30, read at `1715e91ba`. Nothing the engine uses was changed. The brief is SP1's
in [the CM4 plan](2026-12-core-frame-cm4.md). Paths are under `src/engine/render/` unless they start with `native/` or
`docs/`. Days are estimates throughout.

**In short.** Run the four modules as Rust pass specs whose WGSL, bindings and constants are **generated from the
TypeScript**, committed, and held to it by a test (way b, with two changes: section 2, way d). Port the schedules to Rust
and hold them by vectors. One seam in the runner comes first. The whole is about 27 days against the plan's 12.5.

## How this was counted

A script (not kept) bundled the four modules and ran their own constructors and frames on a recording `GpuDevice` (no
GPU), at 1707 × 960, for every tier: `createVirtualShadows` with `VsmRaster`, `VsmProjection` and `VsmClusterPairs`;
`createDistanceField`; `createManyLights`; `createGlobalIllumination`. Bindings are the layouts the modules make; for
global illumination, whose pipelines have `layout: "auto"`, they are the module's own tables of what each entry point
binds (`GI_ENTRY_BINDINGS`, `GI_VIEW_ENTRY_BINDINGS`), their kinds read from the composed WGSL; naga's list of what each
entry uses is the same. Not recorded: the debug, reference and energy kernels, and `gi/colorHistory.ts` (two small
kernels, a copy and its mips).

| | VSM | Distance field | Many lights | GI |
|---|---|---|---|---|
| Compute pipelines / modules | 26 / 26 | 1 / 1 | 33 / 15 | 17 / 2 |
| Render pipelines | 7 (three a mesh's streams) | 0 | 0 | 0 |
| Compute pipelines with more than 12 bindings | 1 | 1 | 16 | 6 |
| Most bindings of one | 14 | 21 | 21 | 23 |
| With more than 8 storage buffers | 0 | 0 | 12 (9 to 11) | 3 (9) |
| In more than one bind group | 3 | 0 | 0 | 8 |
| Largest module | 42 KB | 23 KB | 92 KB | 125 KB |
| Text as compiled / each block once | 902 / 100 KB | 24 / 24 KB | 793 / 145 KB | 194 / 128 KB |
| Buffers at High | 41 MB | 11 MB | 151 MB a view | 104 MB with one view |

**What a tier changes in the text:** nothing in VSM, the field or GI, whose tier sizes are parameters and buffer sizes. In
many lights, the denoiser's text differs by quality (3 texts), and the trace and the volume have a text for each
combination of virtual maps and distance field (4 each).

## 1. What they are

U uniform, R storage read, W storage read and written, T sampled, S storage texture. "V" is the number of views.

### Virtual shadow maps (`vsm/`)

One module a kernel, one entry point (`main`), binding 0 the parameters: a uniform of 512 bytes with a dynamic offset,
slot 0 the frame's and slot `1 + view` a view's.

| Kernel | R | W | Other | Workgroups |
|---|---|---|---|---|
| *frame:* frame entries | maps | pageTable lists pages physical counters | | 342 × maps |
| invalidate (dirty casters only) | maps dirty | pageTable counters | | dirty ÷ 64 × maps |
| coarse | maps | requests | | maps |
| *view, marking:* mark | maps lights | requests tileMasks | T depth, group 1 | the size ÷ 8 |
| mark froxels | maps | requests | T depth, group 1 | columns ÷ 8, rows ÷ 8 |
| *view, pages:* reset, finish | | lists buckets bins mapWork; lists quadArgs counters | | 1 |
| view entries | maps | pageTable requests physical lists items counters | | 342 × maps |
| age count, prefix, scatter | physical lists | buckets lists pages | | pages ÷ 256; 1; the same |
| arm (6 times a view) | lists | dispatch | | 1 |
| allocate | pages | lists items physical pageTable counters | | **indirect** |
| render count, prefix, scatter | lists items maps | buckets lists items pageTable mapWork counters | | **indirect**; 1; **indirect** |
| compose | | lists items pageTable counters | | **indirect** |
| cull, cull movers | items maps casters moverIds | lists flatPairs bins | | **indirect** × 2 |
| bin prefix, bin scatter | lists flatPairs casters | bins drawArgs pairs | | 1; **indirect** |
| cluster prep, pairs, finish | the cluster kind's args, instances, clusters, visible; lists items maps | header dispatch pairs drawArgs | | 1; **indirect**; 1 |
| *after the raster:* min max | lists items pageTable | staticMinMax compositeMinMax | T both pools | pages × 2 |
| **project** | 8: lists items pageTable maps both min/max lights tileMasks | | T both pools, depth; S `rgba8unorm`, `rg32uint` | the size ÷ 8 |

**The raster** is two render passes a view, depth alone, into two `depth32float` pools (High 4096² and 2048²), every draw
indirect: quads that clear pages, quads that copy a page's still depth (`frag_depth`), casters a bin (opaque, cutout,
heightfield; indexed, one or two vertex streams), cluster pairs (pulled), and the merge of pages Babylon drew. 4 to 7
storage buffers in the vertex stage. **It is not a pass spec:** it has a depth attachment, vertex buffers and materials.

**Lives across frames:** pageTable, physical, pages, lists (the free stack's count), requests, both pools, both min/max
buffers. Four need **first contents** (`pool.ts`). **Feeds:** the caster table (112 bytes a row, uploaded as rows change),
map rows (14 KB a frame), light rows, view rows, the cluster kind's buffers. **Reads back** the counters, which drive the
level bias under pool pressure. A steady frame of one view: 5 compute passes, 2 render passes, 30 dispatches, 8 indirect.

### Distance field (`distanceField/`)

One kernel, `merge`: U parameters (a dynamic offset a clipmap), R instances entries bricks pairs heightmaps heights, W
stash counters, T **8 atlas pages** (3D, 256³, `r8unorm`, made as they fill) and a sampler, S **3 mips of the clipmap**
(3D, `r8unorm`). One dispatch a clipmap with bricks to merge, direct. **Lives across frames:** 4 clipmaps (128³, 192³ or
256³, 3 mips), the atlas, the stash. **Feeds:** instance rows (a mesh's field, a shape or a heightmap, its box and
matrix), the fields' voxels into the atlas, heights; the first camera's eye. A still frame uploads 288 bytes and
dispatches nothing.

### Many lights (`manyLights/`), a view

| Kernel | Storage R / W | Other | Workgroups |
|---|---|---|---|
| depth chain: 6 entries | 1 / 1 | T depth | by pixels |
| light grid: 6 entries | 4 / 6 | | by cells and tiles |
| sampling | 6 / 2 | T depth normal reflectivity cookies, a sampler | by sample pixels |
| VSM requests | 5 / 2 | T depth normal | the same |
| trace, 4 texts | 3 to 8 / 2 or 3 | U field; T 2 to 8: depth normal, both pools, 4 clipmaps | the same |
| shade | 4 / 1 | T 4, a sampler | by pixels |
| denoise: temporal, spatial | 4 / 3 | T 4; S 2 × `rgba16float` | by pixels |
| volume: 2 entries, 4 texts | 4 to 9 / 1 or 2 | U field; T 1 to 7; S 1 × `rgba16float` | by froxels |

All direct, from sizes the CPU knows. Its parameters are bound as storage, not as a uniform. **The virtual maps' page work
and raster run in the middle of it:** after the requests, before the trace. **Lives across frames, a view:** samples, two
histories, their geometry, the lists. **Feeds:** the light table, cookies, the view and the view before; constants (blue
noise, the LTC tables). Uploads about 400 bytes a frame besides lights that changed. Reads back counters (statistics
alone).

### Global illumination (`gi/`)

Two modules with an entry point a step; the view's holds the world's text. Three bind groups: 0 the world (numbers up to
33), 1 the field's trace (4 clipmaps, sampler, uniform, counters), 2 the view.

| Entry | Bindings | What does not fit | Workgroups |
|---|---|---|---|
| `lightGrid`, when lights or the grid moved | 3: U, 1 R, 1 W | | cells ÷ 64 |
| `voxelSurface`, when bricks merged | 17: U, 6 R, 1 W, T 8 atlas pages, a sampler | bindings | bricks |
| `voxelLight` | 18: 2 U, 2 R, 7 W, T cookies and 4 clipmaps, 2 samplers | bindings; 9 storage | faces ÷ 64 |
| `probeTrace` | 18: 2 U, 3 R, 6 W, T sky (cube) and 4 clipmaps, 2 samplers | bindings; 9 storage | probes of the frame |
| `probePublish` | 6: U, 1 W, S 4 volumes (3D) | | probes ÷ 64 |
| *view:* `screenProbePlace`, `…Adaptive` (High) | 5: U, 2 W, T 2 | | by probes |
| `screenProbeTrace` | 21: 3 U, 1 R, 8 W, T sky, 4 clipmaps, depth, last colour, 2 samplers | bindings; 9 storage | by probes |
| `screenProbeFilter` | 4: U, 1 R, 2 W | | by probes |
| `gatherIntegrate` | 12: 2 U, 1 R, 4 W, T 3, S 2 | | by pixels |
| `reflectionTrace` | 23: 3 U, 1 R, 6 W, T 9, S 2, 2 samplers | bindings | by pixels |
| `reflectionResolve`, `reflectionBilateral` | 8 and 6: U, T 6 and 4, S 1 | | by pixels |
| `gatherHistory`, `diffuseBilateral` | 11 and 6: U, T 6 and 4, S 2 and 1 | | by pixels |
| `giDebugWorld`, `giDebugView` | 17 and 11 | the first's bindings | by pixels |

Reflections are `reflectionTrace`, `reflectionResolve` and `reflectionBilateral`; the rest of the view's entries are the
gather. All dispatches are direct, wrapped to two axes. **Lives across frames:** the world's voxel surface (starts as all
ones), radiance, stamps, probes, 4 probe volumes (3D `rgba16float`); a view's two histories of two textures, probe records
and maps, 11 textures of the view's size. **Feeds:** the light table, a colour and emission a field instance, sun, sky
cube, cookies, the merged bricks of the frame, the view, the last frame's colour with its mips. Uploads 9 to 18 KB a
frame.

### Against the core's limits

| Limit (where) | Does not fit | What it takes |
|---|---|---|
| `BINDINGS_MOST` 12 (`graph/spec/mod.rs`) | project 14, merge 21, 16 of many lights (13 to 21), 6 of GI (17 to 23) | 24: the bind-group cache already holds 32 (`gpu/bind.rs`; the comment that says 16 is old) |
| `STAGE_STORAGE_MOST` 8 (`mod.rs`), the null device's 8 (`rules.rs`) | the light grid 10; trace and volume with virtual maps 10 or 11; `voxelLight`, `probeTrace`, `screenProbeTrace` 9 | A capability: the device already asks for the adapter's own limits. One below it does without that feature |
| One bind group, 0 | mark, mark froxels, project, 8 of GI | The generator renumbers them into group 0 |
| Storage textures by format (`render-device/src/format.rs`) | merge: `r8unorm` | A capability for `texture-formats-tier1`, as TypeScript requires it today |
| A spec is one graph pass and one submitted encoder | VSM: 28 dispatches a view and up to 3 a frame | A chain: several specs in one pass (below) |
| One storage-texture part for every repetition | merge: another clipmap a dispatch | Four specs of one text in a chain; no change |
| A repetition's offset starts at 0 | VSM: a view's slot is `1 + view` | The first repetition as an argument |
| Samplers clamp, nearest between mips | GI's sky (linear between mips) | One more field |
| No word for first contents | 4 buffers of VSM, 1 of GI | The run says when a persistent buffer is new |
| The module is one `&str` | 1.9 MB of text in the wasm; each block once is 397 KB (103 KB deflated) | A list of parts |
| No depth attachment, no vertices | the page raster | Its own pass module over `caster_draws.rs`, not a spec |
| `room.rs`: 9 passes for VSM, 5 and 8 for lights and GI | VSM with a chain: 6 a view, 2 a frame; lights and GI a view | Raise the lines; the compile-time sum has 127 passes to spare |
| The null device compiles by naga | 1 of the 51 modules: `mark froxels` (section 4) | Two lines of `vsm/marking.ts` |
| Pools' room before they grow: 64 buffers, 96 textures (`gpu/mod.rs`) | The four add about 100 buffers and 30 textures with one view | Raise both, or a frame allocates; `MAX_OWN` in `scene.rs` follows the second |

What fits as it is: 16 steps, 4 storage textures a stage, 256 graph resources, 3D textures and views of one mip,
`rg32uint` and `rgba16float` as storage, 16 sampled textures a stage (the most here is 9), indirect dispatch, persistent
and history resources, readbacks, copies between textures.

**Why a chain.** A VSM view runs 21 dispatches of 16 kernels in one compute pass, and six times one kernel writes the size
the next is dispatched by. They cannot become steps of one spec: that binds `dispatch` for writing in a dispatch that
reads its size from it, which WebGPU refuses, and binds 18 storage buffers. As a spec each they work (section 4), at 30
graph passes and as many encoders and submits a view: 123 passes with four views, nearly all there is to spare. A chain
declares each buffer once, by its strongest use and records one pass, a bind group a kernel. The TypeScript does the same.

## 2. The ways

1. **The text is not a file.** It is composed: 30 source files give KSL (`shaderSource`), one text that expands to WGSL
   **and runs as JavaScript** in 27 test files; the structs come from the same tables the CPU writes its rows by
   (`vsmWgsl()`). There is no `.wgsl` in the four folders.
2. **The bindings are data already** (`VsmKernelSpec`, `GpuKernelSpec`, `GI_ENTRY_BINDINGS`), so a program can write them
   out.
3. **`vsm/manage.ts` is not a schedule.** It is GPU kernels alone. VSM's work on the CPU is `maps.ts` (sun levels, their
   bases and depth range, local maps' rows), `casters.ts`, `locals.ts` (slots) and `pressure.ts`.

**The CPU's work a frame**

| Schedule | Lines | A frame |
|---|---|---|
| `distanceField/mergeSchedule.ts` | 601 | The clipmaps' scroll, boxes that changed, moving instances, the queue of bricks, **each instance's box against the merged bricks** |
| `distanceField/atlas.ts`, `instances.ts` | 737 | Which fields are resident, uploads; rows that changed |
| `gi/worldSchedule.ts` | 239 | Probe scroll, the rotation: at most 4,096 words |
| `vsm/maps.ts`, `casters.ts`, `locals.ts`, `pressure.ts` | 1,119 | About 110 map rows, the caster rows that changed, slots, one rule on the last counters |

| | (a) Text moved to `.wgsl` | (b) Text generated | (c) Host passes widened | (d) = (b) changed |
|---|---|---|---|---|
| Source of the text | `native/render/shaders/` | The TypeScript | The TypeScript | The TypeScript until the cut-over, then the owner's choice |
| Who runs the schedules | Rust | Rust | The page, in TypeScript | Rust, held by vectors |
| In a worker | The core alone | The core alone | The core; the page schedules a frame or two behind the counters | The core alone |
| Extra to build | A WGSL reader, or Rust twins for 27 test files | Generator, seam | Textures, volumes, uniforms, history, views, draws in the pass record and the worker's protocol; the core's caster and cluster buffers given to the page | Generator, chain |
| At the cut-over | TypeScript drivers go | The same; the TypeScript texts stay | Everything stays on the page | Drivers and feeds go |
| Days, all four modules | 35 | 29 | 22, and again at any later port | 27 |
| Risk | High: 397 KB of tested text rewritten by hand | Low | High: see below | Low |

- **(a)** makes the core's files the source at the price of the tests. KSL would lose its JavaScript half, and layouts
  would be stated twice.
- **(c)** looks cheapest and is not. A host pass today has at most 8 buffers, 8 passes and 64 KiB of text (6 texts of many
  lights and both of GI are larger), and no texture it writes, no uniform, no history, no view. The raster needs every
  kind's draws, which only the core has. R153 allows it: the feature runs on the page. But the page would decide pool
  pressure on counters a frame or two old, and would believe work done that the core left out while a pipeline compiled;
  the modules rely on knowing (`merge.ts` keeps its bricks pending until the kernel is ready).
- **(d)** is (b) with the schedules decided, the chain in place of a pass a kernel, and the check a comparison of the
  whole text in `npm test` instead of a hash, which says which line changed.

## 3. The recommendation

**Way (d).** The text and its bindings are tested data that a program can copy, while the schedules are small, need the
rows the core already holds, and must run where the counters arrive.

- **Generated and committed**, a folder a module: the WGSL as parts stored once, the binding tables, buffer sizes a tier,
  first contents, record strides. The generator writes when asked and otherwise compares every line, as
  `native/render/testdata/*/` does. Those run by hand today; this one must be in `npm test`, or the hybrid frame and the
  core drift while both live.
- **Ported by hand, held by vectors:** the four schedules, `maps`, `casters`, `locals`, `pressure`, and the rows' writers.
  The TypeScript tests' own cases are exported as inputs and answers, as `testdata/lights` does.
- **At the cut-over** the TypeScript's drivers, feeds and Babylon tasks go (`shadows.ts`, `create.ts`, `merge.ts`,
  `babylon/*`). The text files and their JavaScript twins can stay as the source, unbundled, with their tests; or the
  generated WGSL becomes the source and the twins go. Staying is the recommendation: it costs nothing at run time.

### The cut into tasks

| Task | Days | After | What |
|---|---|---|---|
| **S4** the runner's seam | 3 | S3 | The limits below, the generator over all four modules, the layout's missing rows |
| **D8b2** VSM pages | 4 | S4 | Marking to finish: 17 kernels, 3 chains; `maps`, `locals`, `pressure`, the counters' readback |
| **D8b3** VSM raster and masks | 7 | D8b2 | The caster table and cull, the paged casters, clusters, min/max, project, `virtual_shadow` in `screen.wgsl` |
| **D8c1** distance field | 5 | S4 | `merge`; the merge schedule, the atlas and its uploads, instance rows, terrain and HLOD rows |
| **D8c2** many lights | 3 | S4; its last day after D8b3 and D8c1 | The kernels a view, histories, the light table, `many_lights` |
| **D8c3** GI and reflections | 5 | D8c1 | The world, the probe schedule, the gather, reflections, colour history, `screen_irradiance`, `screen_radiance` |

**Side by side:** D8b2 with D8c1; then D8b3, D8c2 and D8c3 together. D8c2 begins with the text that reads neither the maps
nor the field; the texts that do are the same specs with more bindings. The longest line is S4, D8b2, D8b3 and D8c2's last
day: about 15 days. **The plan has 12.5 for all of this**, 2.5, 5 and 5.

**Files.** Each task has its own folder under `native/render/crates/render-core/src/passes/` (`virtual_shadows/`,
`distance_field/`, `many_lights/`, `global_illumination/`) and its own generated folder. Shared: `graph/spec/` and
`room.rs` (S4 alone), `shaders/lighting/screen.wgsl` (each its named functions), the scan `cannotDraw.ts` (each its own
keys), `caster.wgsl` and `caster_draws.rs` (D8b3 alone; D9s must have merged).

### What S4 raises first

1. `BINDINGS_MOST` 24, and the generator's renumbering into group 0. 0.25 day.
2. `Caps::max_storage_buffers`, read by the spec's check and by both devices in place of the constant 8. A spec states
   what it needs; a feature whose spec does not fit is off and named. Many lights needs 11, GI 9, the maps and the field
   8. 0.5 day.
3. **The chain:** an ordered list of specs recorded in one graph pass, each buffer declared once by its strongest use,
   uploads and readbacks as today. `declare.rs` must let one compute pass write a buffer and read dispatch sizes from it
   in different dispatches; the null device already judges each dispatch by itself. 1 day.
4. A run's first repetition; "new this frame" for persistent resources; linear between mips. 0.25 day.
5. `R8Unorm` as storage behind a capability for `texture-formats-tier1`, in both devices. 0.25 day.
6. A module as a list of parts, and the generator over the four modules. 0.5 day.
7. **Layout.** Revision 15 has the settings and no content: nothing carries a mesh's field (its voxels, box and size), a
   built-in mesh's shape, or an instance's mean colour and emission. 0.25 day, and the host's rows are the tasks'.

It also raises the room: VSM's line to 26 passes for four views (9 now), and the pools' slots.

### The casters of the virtual maps

**One paged variant of the caster template serves every kind.** Babylon needed three paths: its own shaders for plain
meshes, a scratch atlas for materials with their own vertex or alpha code (`virtualShadowPageDraws.ts`), and cluster
pairs. In the core the kinds already plan casters as `DrawRecord`s with their vertex chunks and material slots
(`caster_range_draws`, `caster_draws`). A `PAGED` flag in `caster.wgsl` changes two things: the instance index names a
**pair** (caster, page) and not an instance, and the projected position is placed in the page's rectangle and cut there.
The scratch atlas is not ported. A **bin** is a caster record; its instance count is the GPU's. The device starts indirect
draws at instance 0, so a bin finds its first pair through its own number, as the TypeScript's `bins` buffer does already.

- **Meshes, instances, terrain, HLOD proxies, impostors:** a row a caster in a persistent table: matrix, box, bin, still
  or moving. The core knows which rows changed; a row that moved marks its old and new pages, then settles as in
  `virtualShadowCasters.ts`.
- **Skins:** a bin a skinned mesh, always moving, over the vertices the skin kind wrote.
- **Crowds and grass:** their instances are written on the GPU, so the CPU has no row. Their shadow cull must write into
  the pair list itself: a source of pairs of its own, as clusters are. Until then a crowd casts by one box a cell. Not
  designed here.
- **Clusters:** the kind's cull with a view of the maps, then `cluster prep`, `pairs`, `finish`. Today the core's clusters
  cast into cascades only (K49).
- **K78, read from the code and not measured.** The cut allows `clusterPixelError` (1.5, 1, 1) *footprints* of error at a
  cluster's distance (`clusterCasterView`). `vsmSunLevel` floors, so a page's texel is half to one footprint, and the
  error reaches 2 texels (3 on Medium). The receiver steps back half a texel, the normal bias and one texel of depth, so a
  surface can shadow itself. The error must be measured against the page's texel. Cheap: take the texel as half a
  footprint, for up to twice the clusters. Exact: a cut a level: a page's level follows the *receiver's* distance, so a
  far hill that shades near ground is drawn into fine pages by a coarse cut, cheap fix or not. **First** run the
  one-setting test on Babylon's arm: `clusters3d` at High with `clusterPixelError` 0.25. If the dark area does not shrink,
  K78 is something else.

## 4. The proof

On the branch `cm4/sp1-kernels`, not for merging: `vsm arm` and `vsm allocate` carried through way (d). Arm writes the
size allocate is dispatched by. `testdata/kernels/vsm.kernels.ts` writes `render-core/tests/vsm_generated/` from the
TypeScript: both texts, bindings, High's sizes, the lists' first contents.

- **Shown** (`vsm_generated_specs.rs`, null device): both run each frame as pass specs, two views at offsets 0 and 512, in
  order, allocate sized by the buffer arm wrote, over the same 8 buffers each frame; naga accepts texts and bindings. In
  `kernels_vsm_generated.rs` six rules of the texts give the TypeScript's answers in 274 cases.
- **Shown beside it:** 50 of the 51 modules pass the null device's naga. It refuses `froxelSunEntry` (`vsm/marking.ts`):
  no return after its last `loop`. Written as a `for` it passes; D8b2 changes it.
- **Not shown:** a kernel's result (no GPU; the null device runs none), a chain, a texture, a storage texture, more than 7
  bindings, the raster, any time or memory measured.

## 5. Open

- **Not determined:** the GPU time of the core's arm against Babylon's; whether K78 is the cause; how crowds make pairs;
  what an adapter with exactly 8 storage buffers does with many lights and GI today; whether `forward` draws need the
  receiver's lookup in this milestone; the two kernels of `gi/colorHistory.ts`.
- **For the owner:** 27 days against 12.5 (or GI and its reflections, 5, after CM4); and at the cut-over, whether the
  TypeScript texts stay as the source.
