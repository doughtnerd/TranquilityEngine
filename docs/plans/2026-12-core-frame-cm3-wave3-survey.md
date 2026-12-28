# CM3 wave 3: survey of files, seams and collisions

> **The coordinator's notes (2026-12-28).** A read-only agent's survey, kept as the source of wave 3's briefs; the
> briefs and the rulings made with them decide where it and they differ. It was written **before step 2's GPU
> batch** (no laptop was shared yet), from the tree at `1aa94f8b5`, with nothing built or run: what the batch
> finds may add a fix round before step 0 and may move line numbers. Not re-read line by line by the
> coordinator; sections 2, 3, 4 and 6 were.
>
> **Answers to its questions for the coordinator, to become rulings with the briefs** (each by the design's goals
> and Unreal's practice, R107): **C1** R132 stays through wave 3 (a displacement does not move a crowd's or a
> cluster's vertex: their culling boxes and kept shadows would have to allow for it; a gap recorded for CM4).
> **C2** F25 culls no casters: the CPU's caster lists are exact and the kept layers need them exact. **C3** (a):
> terrain chooses its patches a cascade by the shadow's texel (R113 holds). **C4** a kept layer is redrawn until
> the pages it wanted were all present once, then kept. **C5** open until W12b's brief: read what the worker
> needs to run the two drawers' features first. **C6** skinned meshes keep a previous position (motion vectors
> are not traded for memory). **C7** a frame late is accepted for plain meshes, as the plan says. **C8** yes:
> shader registrations, host passes and cluster bytes are W12b's (the worker draws what the page draws).
> **For the owner:** O1 (D29), O2 (D20), O3 (D22) are asked in the session's status; until answered, D29 and D20
> stay as noted and D22 publishes no name (no public API change in CM3).

Read at commit `1aa94f8b5` (2026-12-28), branch `claude/quirky-bell-s3hug7`, tree clean. Read only: nothing was built, run or tested. No sub-agent was used, so no line reference carries "~". Statements marked *(inferred)* are my reading of the code, not something a test or a document states. Estimates not in the plan are not given.

Short paths: **RC** `native/render/crates/render-core/src`, **RP** `native/render/crates/render-plan/src`, **RS** `native/render/crates/render-shader`, **SH** `native/render/shaders`, **FR** `src/engine/render/core/frame`, **WK** `src/engine/render/core/worker`, **BB** `src/engine/render/babylon`. **Plan** is `docs/plans/2026-12-core-frame-cm3.md`; **register** is `docs/plans/2026-12-core-frame-cm3-review-findings.md`.

## 0. What wave 2 gives

### Kinds (`RC/passes/kinds/mod.rs`)

| API | Line | What a wave 3 task gets |
|---|---|---|
| `trait Kind` | 876 | One kind is one file plus one line in the built-in list. |
| `reserve`, `passes_wanted`, `setup(before, …)`, `execute` | 892, 901, 909, 912 | Declare and run compute passes before a named frame pass. |
| `range_draws`, `view_draws` | 918, 923 | Claim a batch range, or add draws of the kind's own, in a view. |
| `caster_range_draws`, `caster_draws` | 926, 931 | The same for shadow passes. |
| `hooks`, `shaders`, `host_buffers`, `stream_layout`, `data_layout` | 934–970 | WGSL chunks, registered shaders, host buffers, vertex layout, group 2 data. |
| `DrawRecord` (128 bytes) and its `with_*` builders | 481, 557–685 | Everything a draw states, a texture of its own included (`with_textures`, 663). |
| `Instances::{Packed, Buffers}` | 406 | Instances from the core's stream, or from up to two buffers a kernel wrote. |
| `Call::{Direct, Indirect}` | 423 | Indirect draws. `RC/passes/scene.rs:1641–1645` and `caster_draws.rs:530–534` already record them. |

- Limits: 4 data buffers a kind (group 2, bindings 8–11), 64 buffer slots a plan, one `raster::LATE` pass a frame (227), which the clusters have.
- Built-in order: Registry, Skin, ClusterShadowCull, CrowdShadowCull, InstanceCull, ClustersEarly, Pyramid, ClustersLate, Crowds, CrowdAnimated, CrowdCards, Terrain, TerrainDetails, HairPrepass, Objects, Instanced.
- `key::IMPOSTORS` (12, line 168) has no built-in line. `STATIC_BLOCKS` 15 and `HLOD_PROXIES` 16 (176, 178) are named and unused.
- Stubs waiting: `skin.rs` (before Shadows), `instance_cull.rs` (before Gbuffer), `cluster_shadow_cull.rs` (before Shadows), `terrain.rs` (before Gbuffer), `terrain_details.rs`. `hair_prepass.rs` stays a stub (R124).

### Slots and contexts

- Six kind hooks: `RS/src/kind.rs:55`. The frame around a material's vertex code: `SlotFrame` at 135, `around_vertex_code` at 164. The composer wraps it at `RS/src/frame.rs:605–637`, with the define `KIND_WORLD` (110).
- Contexts have `uv2`, `tangent`, `own0`, `own1`, `inst_st` (`SH/geometry.wgsl:102–112`). Varyings: 9 `uv2`, 10 tangent, 11 and 12 own, 13 on a kind's (R119).

### Layout, keys, graph, worker

| Thing | State |
|---|---|
| Layout | Revision 12, `ABI_VERSION` 0x634ed689, 31 tables. A 32nd table needs `Diagnostics.rows_live_high` to grow. View is full (32 columns). |
| Free bits | `pass_flags` 2 up, `cascade_flags` 6 up, `caster_flags` 6 up, `batch_flags` 11 up, `frame_flags` 12 up. `drawable_flags` is full. |
| Free words | `FrameSettings` 45 reserved, `Diagnostics.reserved_kinds` 4. |
| Already there, unused | `frame_flags::GPU_CULLING` 11, `batch_flags::{GPU_CULLED 7, IMPOSTOR 8, INDIRECT 10}`, `shading_model` 7 (impostor), counters `gpu_culled_instances`, `indirect_draws`, `skinned_vertices`, `terrain_patches`, `terrain_tiles`, `host_refusals`. |
| Pipeline key | `RC/pipeline/keys.rs`: pass id 8 bits, index 14, echo 10. `FULL_KEYS_MOST` 16,382 (257). Pass ids 18 to 254 free. `FullKey` (262) keeps the kind and `state` outside the echo. Geometry variant bit 15 is free (`RS/src/geometry.rs:242`). |
| Caster keys | Caster bits 11 to 15 are all taken. The caster module key uses 11 of its 16 bits. |
| Graph | `RC/graph/mod.rs:265–277`: 256 passes, 256 resources, 1024 accesses. Resources used by a full frame: **not determined**. The module's notes give 62 for shared targets, shadow maps and six cameras' targets, before the kinds. Pools hold 72 textures and 64 buffers before they grow once. |
| Worker protocol | 11, `WK/protocol.ts:57`. Uploads: mesh, meshFree, texture, textureFree, buffer, bufferFree, worldGone, readback. |

### Shadow casters

- The caster stage makes the cascade lists by box tests on the CPU: `RC/casters/cascades.rs` `build`, about 185–350.
- The plan owns the kept maps: `ShadowPlanner::{reserve 237, feed 265, forget_layers 272, forget_local 280, forget_all 289}` and `plan_shadow_rows` (805) in `RP/shadows/mod.rs`.
- Changes reach the plan by the caster feed: drawables through `state.motion`, crowds through `state.crowds.feed` (`RC/casters/mod.rs`, both about 694–700).
- The casters' box takes drawable rows and crowds' boxes: `RC/frame.rs`, `casters_box`, about 645.

### Pyramid (`RC/passes/kinds/pyramid.rs`)

- `PYRAMID` (59), `lay_out` (146), `Pyramid::{first 203, size 208, valid 214}`; it runs before Colour (200).
- Its views come from `clusters::plan::cluster_views` (`RC/clusters/plan.rs:597`), at most 16. `lay_out` is also called by `clusters_early`, so both must see the same views.
- The kept copy `clusters.pyramidBefore` (`clusters_early.rs:133`) is **created by the early cluster kind (583) and filled by the late one** (`clusters_late.rs`, `KEEP_PASS`). A scene without clusters has neither.

## 1. The tasks

### F25. Occlusion with the pyramid

**Exists.**
- The CPU side: ranges, `Call::Indirect`, `Instances::Buffers`, table bits and counters.
- The host already flags every opaque batch `GPU_CULLED` (`FR/worldRows.ts:602`, `1002`).
- `RC/batch/lists.rs:432–440` already lists a hidden row in a `GPU_CULLED` batch when its pass lacks `SEEN_ONLY`.
- `FR/viewRows.ts:277–283` sets `SEEN_ONLY` on every view and says F25 clears it.
- CPU software occlusion (`RC/occlusion/mod.rs`, 1248 lines) works and stays (task O1).

**Missing.**
- The cull kernel, its instance, view and argument buffers, and the compaction.
- Setting `GPU_CULLING`; clearing `SEEN_ONLY` for the views the GPU culls.
- A kept pyramid that does not depend on clusters.
- `gpu_culled_instances` and `indirect_draws`; triangles stated by the pass (`Drawn::indirect`).

**Files.** New: `RC/instance_cull/{mod,plan,kernels,twin}.rs`, `SH/kinds/instance_cull.wgsl`. Existing: `instance_cull.rs`, `pyramid.rs`, `clusters_early.rs` and `clusters_late.rs` (only the kept copy's name and owner), `clusters/plan.rs::cluster_views`, `batch/lists.rs` if at all, `FR/viewRows.ts`, `src/engine/render/core/CoreHost.ts` (the frame flags, about 809–815; `requestStages` as `LightWriter.ts:101` uses it).

**Tests and guards.** `render-core/tests/{kinds_table,kinds_seam,kinds_allocations,kinds_data*,batch*,occlusion*,list_room,pass_spec*}.rs`; `clusters_{frame,wgsl,twin}.rs` when the copy moves; the `viewRows` tests.

**Replaces in Babylon.** `src/engine/render/visibility/{gpuCulling,pyramid}.ts`, `BB/gpuDraws.ts`. Behaviour: tests each instance against the last pyramid with its box grown by the camera's motion; what was off the old picture's edge is drawn.

**Risks.**
- A frame-late test with no late pass can leave a hole for one frame when something is uncovered quickly. The clusters avoid this by their late phase. A late phase for instances wants a second late pass, and there is one a frame.
- The compaction must keep crossfade, lightmap rectangle, mirrored splits and the draw's per-draw word. A multi-material batch packs its instances once per value of the geometry flags.
- Capture tools and a view's first frame need the "no pyramid yet" case drawn whole.

**Plan against code.**
- The plan's hotspot table gives F25 `gbuffer.rs`, `colour.rs`, `shadows.rs`, `local_shadows.rs`. The draw records already carry indirect draws, so **I found no need to edit those four**. Leave them unowned, or give them to R131 and D8b4 where those need them.
- "Casters" in F25's line is unclear. A kept shadow layer must hold exactly the casters its box reaches (R113), and there is no pyramid from the light. I found no useful GPU test for casters beyond what the CPU already does. See question C2.

### Vertex seam (R132)

**Exists.** R132 as amended: a kind's position, normal and motion win over a material's vertex code; the code runs for its varyings; a displacement is not applied and that is said once. FX1b built the caster half for crowds.

**How it works today, and what is wrong with it.**
- `slots_vertex` (`SH/geometry.wgsl:397–431`) fills the context from `instances[in.instance]`, not from the kind. A kind patches the context at three points by its own statements: `SH/kinds/crowd_slots.wgsl:26–40`, `clusters_slots.wgsl:31–45`.
- `project` (435) then writes the varyings, and `kind_varyings` overwrites position, world, depth, motion, flags, fade, normal and tangent once more.
- Both kinds set `inst_st` to 0 in the slots, so a lightmap rectangle never reaches them.
- `caster.wgsl` repeats it: `slots_vertex` 181, `project` 229 and 233. `kind_hashed` (225, used at 321) is filled by crowds only (`crowd_caster.wgsl:15`).

**The change.** One struct, filled once by the kind before any slot (section 3 has it). The template reads it wherever it now reads `instances[in.instance]`, and writes every varying from the slots' result. `kind_varyings` keeps only the kind's own varyings and the left-out triangle.

| Where | What changes |
|---|---|
| `SH/geometry.wgsl` | `slots_vertex`, `project`; the contract comment. `colour.wgsl` takes it as a library, so it changes with it. |
| `SH/caster.wgsl`, `SH/local_caster.wgsl` | `slots_vertex`, `project`, `kind_hashed`. |
| `RS/src/kind.rs`, `RS/src/frame.rs` | `SlotFrame`, `around_vertex_code`, `KIND_WORLD` go; the `Vertex` and `CasterVertex` hooks' contract changes. |
| `RS/src/context.rs` | Only if a context field is added. I see none needed. |
| Crowds | `RC/crowds/kernels.rs:26`; chunks `crowd_{slots,scene,caster,skinned,animated,cards,pull}.wgsl`. |
| Clusters | `RC/clusters/kernels.rs:59`; chunks `clusters_{slots,scene,caster,pull}.wgsl`. |
| Host | The said-once lines in `FR/crowdRows.ts` and `FR/worldRows.ts` `tellClusters` (785) change or go. |

**What each kind would then hand over.**
- *Crowds:* the posed vertex, the agent's matrix, the rest position for the hash.
- *Clusters:* the pulled vertex and the instance's two matrices. The tangent (**K18**) is already on the pages: `STREAM_TANGENT` in `RC/clusters/layout.rs:268–272`; `clusters_pull.wgsl` does not read it.
- *Crowds' tangent (K20):* the bake has none, so it needs a stream in `crowds/layout.rs`, `FR/crowdBake.ts` and `crowd_records.wgsl`.
- *D14's skinned meshes:* the kernel's output replaces the vertex buffer, so the slots see the deformed vertex without a hook. They need it only for the rest position and the previous position.

**Tests.** `RS/tests/{kind_hooks,kinds_instance,kinds_clusters,kinds_crowds,geometry_outputs}.rs`; `render-core/tests/{crowds_code,clusters_code,crowds_wgsl,clusters_wgsl}.rs`. Text, hash and goldens of a module without a kind must not change.

**Recommendation: its own task, before D14, D8b4 and D17a.** It is the only wave 3 work that rewrites the three templates, and all three tasks write chunks against its contract. It closes K18 for clusters and K29's hash, and lets D14 meet K30.

**Open in it.** Handing the slots the deformed vertex makes a displacement *possible*. R132 rules it is not applied. Whether it now is, is question C1.

### D14. Skinning, morphs, impostors

**Exists.**
- `RC/skin/mod.rs`: the palette arena on the CPU; nothing uploads it.
- `src/engine/render/core/Palettes.ts`: allocate, free, flush; no caller.
- Layout: streams `JOINTS`, `JOINTS_8`, `MORPHS`; `SkinInstance` and morph weight tables; `Drawable.skin_mesh_instance`.
- Crowds do their own skinning (R125).

**Missing.**
- The kernel and its output buffers.
- The mesh streams: `FR/meshBytes.ts` writes only tangent, second UV and colour. Storage usage for them in `RC/passes/geometry.rs`.
- The host's writers of the skin and morph rows.
- **The core half of `SkinHost`** (`src/engine/render/feature/host.ts`, 144–250). `FR/CoreRenderHost.ts` `builtin` (346–355) answers every drawer with "drawn elsewhere" or "missing": there is no way to supply one.
- The impostor kind.
- `cellFade`'s reader.

**Files.**
- New: `RC/skin/{plan,kernels,twin}.rs`, `RC/passes/kinds/impostors.rs`, `SH/kinds/{skin,impostor*}.wgsl`, `FR/skinDrawer.ts`, `FR/impostorRows.ts`.
- Existing: `RC/skin/mod.rs`, `kinds/skin.rs`, `kinds/mesh.rs` `view_range` (55) and `caster_range` (262), `passes/geometry.rs`, `FR/meshBytes.ts`, `FR/worldRows.ts` (level choice near 602, header 23), `FR/staticBlockRows.ts`, `Palettes.ts`.

**Tests.** `render-core/tests/{skin,kinds_table,kinds_allocations,stage_stubs}.rs`, `coreFramePath.test.ts`, `pluginRenderFeatureImports.test.ts`, the `meshBytes` tests.

**Replaces.**
- `BB/skinnedMeshes.ts`, `BB/builtinSkinning.ts`, `BB/impostorMaterial.ts`.
- The kernel's behaviour is in `src/engine/render/skinning/skinKernel.ts` (316 lines): morphs, then 4 or 8 weights, normalised; zero weights keep the rest pose; the tangent's handedness is kept.

**Impostors.** `BB/impostorMaterial.ts` blends three baked views with parallax and dithered coverage; the shading is in `src/engine/render/impostorShading.ts`. The core today draws the last mesh level in place (`FR/cannotDraw.ts:93`). `crowd_cards` is the nearest existing kind.

**Fade twins.** `cellFade` is computed in `src/engine/render/hlod/selection.ts` and read by no renderer, Babylon's included (log, line 1592–1594). A block's own fade already flows through the batch lists, so the host has to write it and make the twin batch. There is no Babylon picture to compare it with.

**Risks.**
- **No previous position is laid out for a skinned mesh.** `SkinInstance.output` is one range. A second range is core-side and needs no table change, but doubles the memory. Without it skinned meshes have wrong motion vectors.
- **Q34 (allocation failure)** matters more here, since the output buffers grow with content.
- The hash of a hashed cutout must be taken before the pose (K30; `layouts.md:2885`), so the rest position has to be bound as a stream beside the deformed one.
- D14 is named by the plan as likely to run over. It is two separable parts: skinning with morphs, and impostors with the fade twins.

**Plan against code.**
- "Can the kernel's source be reused from Rust?" (plan, "Not checked"). **No**: TypeScript builds it for other table packing. Its behaviour can be tested against vectors from the same source's CPU path.
- **D14 needs no crowd-style mover feed.** A skinned drawable has a drawable row, and the caster stage already treats it as moving.

### D8b4. Clusters' shadows

**Exists.** The kernels, the twin, the bins and the view block (`VIEW_ORTHOGRAPHIC`, `BIN_SET_SHADOW`, 12 planes: `RC/clusters/layout.rs`). The rule that leaves a clustered instance's plain mesh out when a shadow row has `pass_flags::CLUSTERS` is in `cascades.rs`. Nothing sets that flag.

**R133's four needs, against the code.**

| Need | Where | What it takes |
|---|---|---|
| Shadow rows flagged | `RP/shadows/mod.rs:557–561` writes `flags[i] = 0` for every row | Set `CLUSTERS` for cascade rows when the clusters can draw this frame. |
| Culls before the shadow passes | `clusters_early.rs` creates every buffer before Gbuffer; the shadow cull runs before Shadows; the graph refuses that (`CreatedAfterUse`) | Move the frame's and the store's upload passes before Shadows. Shared: `INSTANCES`, `BIN_MAP`, `NODES`, `GROUPS`, `RECORDS`, the pool, `COUNTED`. |
| Still and moving | The split exists per drawable in the caster stage; the cluster instance record has none | One bit in the instance flags (bits 4 up are free) and a test by view. View words 106 and 107 are free. |
| Room by need | `clusters/plan.rs:36–49`: fixed rooms a view; `VIEWS_MOST` 16; `BINS_A_FRAME` divides by it | A pool of shadow slots of its own, sized by last frame's counts. |

**Slot count.** Cascades alone can be 16 layers (4 lights of 4), each with up to three rows (all, still, moving). Cameras use the same 16 slots. Shadow views need slots of their own.

**Files.** `cluster_shadow_cull.rs`, `clusters_early.rs`, `clusters/{plan,layout,kernels,twin,store}.rs`, `casters/{cascades,mod}.rs`, `RP/shadows/mod.rs`, `SH/kinds/clusters_caster.wgsl` and the cull chunks, `FR/clusterRows.ts`.

**Tests.** `clusters_{code,drops,frame,store,twin,wgsl}.rs`, `casters_*.rs`, `shadows_one_map.rs`, `kinds_{seam,data*}.rs`. `clusters_code.rs:142` pins that a clustered instance casts by its plain mesh and moves by the material's code (**K-b**): this task turns it round.

**K29.** A cluster's hashed cutout needs `kind_hashed`; the seam provides it. A cluster vertex has no pose, so its hash position is the pulled position.

**Replaces.** `BB/clusterShadows.ts` (972 lines): error of one shadow texel, planes padded by two texels, one bin for opaque and one a cutout material, twice for still and moving. Local lights use 8 pooled faces and otherwise the plain mesh. Plain directional maps, and cutouts on the second UV set, use the plain mesh.

**Risks.**
- **A kept layer goes stale when a page arrives.** The layer was drawn with coarser clusters. Babylon does not redraw either. See question C4.
- A layer drawn by plain mesh because clusters were not ready must be forgotten once they are (`forget_layers`).
- Shadow views should mark pages wanted, or an object seen only by its shadow never refines.
- The plan says "in cascades" only. Local lights' faces are then plain meshes: state it in the brief.

### D17a. Terrain and details

**Exists.** Tables 28 to 30, wind in the frame settings, keys 9 and 10, two stubs, counters. The quadtree is in the plugin (`src/plugins/terrain/runtime/quadtree.ts`) behind the port `src/engine/render/feature/terrain.ts` (154 lines). Layer tints already arrive linear by the exact curve (`terrainRenderer.ts:230`, `linearTint` 325), so R131 does not touch them.

**Missing.** Both kinds, both host drawers, and:
- **Array textures.** The terrain row names an albedo and a normal *array*. `RC/gpu/textures.rs` (568, 629) makes one-layer textures only, the write call takes no layer, and material slots are plain 2D. `texture_alloc` already takes a depth. `RS/src/layout.rs:51` has the array dimension.
- **A caster feed for what has no drawable row**: `RC/casters/mod.rs` 694–700 and `casters_box`.

**Files.**
- New: `RC/terrain/{mod,plan,kernels}.rs`, `SH/kinds/terrain*.wgsl`, `SH/kinds/terrain_details*.wgsl`, `FR/terrainRows.ts`, `FR/terrainDetailRows.ts`.
- Existing: `kinds/terrain.rs`, `kinds/terrain_details.rs`, `RC/gpu/textures.rs`, the texture exports of `render-wasm`, `casters/mod.rs`, `frame.rs`, `RP/shadows/mod.rs` (`reserve`).

**Tests.** `kinds_*`, `pass_spec*`, `casters_*`, `packet*`; `coreFramePath`, `pluginRenderFeatureImports`; the terrain plugin's own tests must not change.

**Replaces.** `BB/terrain/{terrainDrawing (570), terrainMaterial (331), detailDrawing (608), detailMaterial, heightfieldCasters}.ts`: 16 stitch meshes, 8 layers, two splat maps, triplanar on slopes, details with wind, thinning and distance fade.

**Risks.**
- **Shadows and kept cascades.** Babylon casts the patches *the camera* chose and redraws kept maps whenever they change. R113 says a kept layer is a function of its box and its casters only. Terrain as Babylon draws it breaks that. See question C3.
- 12.5 days in one task. Terrain and details split cleanly after the first draw works.
- **Terrain needs five textures and a draw has room for two of its own.** It reads the height, two splat maps and two arrays; `DRAW_TEXTURES` is 2 (`RS/src/geometry.rs:100`, slots 10 and 11), and 12 of 16 fragment textures are used in the geometry pass. One way that fits: the two arrays in the draw's two slots, height and splats as storage buffers of the kind (4 allowed).

**Plan against code.** `layouts.md` §13's audit says D17a "needs nothing more". True of the tables; not of the texture calls.

### D22. Old shader assets

**Exists.** `FR/graphShaders.ts` (429 lines) already compiles shader graphs *and* shader assets for the core. `FR/graphPlacement.ts:52–80` finds Babylon's names and refuses the whole material, naming D22. `src/engine/render/shaderGraph/wgslNames.ts` has the token tool.

**Missing** (`docs/design/0827-render-core/api-and-models.md` §6.7, lines 940–958): rewrite the shared uniforms (`uMycoTime`, `uMycoResolution`, `uMycoMainLightDir`, `uMycoMainLightColor`) and five Babylon names at load, each reported once with file and line; any other Babylon name an error with file and line; the count over samples; parameter layout and capture tests.

**Files.** New `FR/shaderAssetNames.ts`; `FR/graphPlacement.ts`; `graphPlacement.test.ts:284`, which pins today's refusal. Possibly one editor file for the report.

**Findings.**
- I searched `.json` and `.wgsl` under samples, tools and `src/editor` for the names: **no user of any of them.** The rewrite serves other people's projects only.
- The two main light names cannot be rewritten before CM4 (R120): they stay refused by name.

**Decision record.** The names' fate is already decided in §6.7, so the rewrite needs no record *(my reading)*. A record is needed only if the replacement names become documented for people to write themselves: that is public API.

### W12b. The worker's remaining kinds and bytes

**Already crosses:** mesh streams, materials' textures and values, crowds' bakes, lightmaps, host buffers, readbacks (`WK/workerAssets.ts:34–44`; protocol 11).

**Does not cross:**

| What | Evidence | In the plan's list? |
|---|---|---|
| Terrain textures, detail instances | No columns in the map of `workerAssets.ts:34–44` | Yes |
| Occluder declarations | `src/engine/render/core/Occluders.ts` calls exports the page module lacks | Yes |
| Skin palettes | The arena is not in the packet | Under D14 only |
| Shaders, plugins, features | `FR/shaderRegistry.ts:46`, `651` name W12b | **No** |
| Host passes | `FR/hostPasses.ts:34`, `272`; `CoreRenderHost.ts:34` | **No** |
| Cluster records, pages, state | `FR/clusterRows.ts:70`, `149` | **No** |
| `Results.hostRefusals` | `Results.ts:113` | **No** |

**Stale in the plan's text.** "Readbacks" and "crowd buffers" are done. "V7's rest" is done: its worker half merged with FX20, its memos with FX22 (register, line 104).

**Render features do not run in a worker** (`WK/pageFrame.ts:316–318`, "task W2"). Terrain and skinning are drawn by features. Their core halves would never be driven there, so their smoke cases cannot pass until the page half runs them. See question C5.

**Q42.** `workerAssets.ts:176–194`: `texture()` ignores the write's answer and drops the texture when staging returns 0. **Q43.** The three paused-World cases live in `WK/WorkerSurface.ts`: `framed` 630, `owe` about 698, `stopped` about 717, `render` about 822.

**Files.** `WK/**`, `native/render/crates/render-page/src/**`, `RC/scene/packet.rs` and `scene/packet/merge.rs` only if a packet section is added. I recommend **uploads, not packet sections**, for registrations, passes, cluster bytes and occluders: they change rarely and need order, not a row a frame.

**Tests.** `WK/{WorkerSurface,workerAssets,workerTables,pageFrame}.test.ts`, `render-core/tests/packet*.rs`, `tests/e2e/render-core-w12a.spec.ts:93` (its fixture list is `instances3d`, `static3d`; one name added a kind).

### Smaller items

- **R131, exact sRGB for authored colours.** Every power-2.2 decode I found:
  - TypeScript: `FR/materialRows.ts:369` and 1346–1355; `FR/hairSkinEye.ts:86`, 124–126, 219–221; `FR/lightRows.ts:111`, 119, 312.
  - Rust: `RC/lights/fog.rs:71–83`; `RC/lights/mod.rs:322` (main light ranking; must move together with `lightRows.ts:119`); `RC/passes/colour.rs:460–474` (clear colour).
  - Stay: the lightmap's own encoding, the AGX curve (`SH/tonemap.wgsl:87`), the fog factor (`fog.rs:49`).
  - The exact function exists: `src/engine/core/colorSpace.ts:58`. Rust needs one.
  - Tests that pin 2.2: `hairSkinEye`, `lightRows`, `materialRows`, `materialRows.kinds`; `colour_pass.rs`, `camera_targets.rs`, in-file tests of fog, lights, colour. Harness generators that use it: `terrain3d`, `vertexcolour3d`, `lightmap3d`, `instances3d`, `shadows/lib`, `page.test`.
  - It moves almost every captured picture. Do it alone, after the comparison run, with its not-the-reference entry.
- **Kind-neutral mover feed (R129).** Terrain is its reason, not D14 or clusters: both have drawable rows. A seam piece (section 3).
- **K12, clusters' lightmap.** The second UV set is on the pages and the rectangle's words are in the instance record. The colour pass reads lightmaps only from CM4. Defer to CM4; let the seam stop zeroing `inst_st` so that nothing else is owed.
- **P9.** 1,024 crowd bins over all views (`RC/crowds/plan.rs`); the rest is left out and said. Nothing in wave 3 needs it. Leave it.
- **Q34, allocation failure.** No error scope exists in the device crates (`render-wgpu/src/backend.rs:43`, `checks.rs`; `RC/passes/geometry.rs:63` says so). It needs a device-trait addition in `render-device`, `render-wgpu` and `render-null`. A task of its own, clear of F25; most useful before D14's output buffers.
- **D29.** `src/engine/render/deviceState.ts` reports the newest surface that still draws. In the editor, a game whose own surface is gone for good reads the scene view's "ready".
- **D20.** In the mixed mode (Babylon with the core feeding it), the frame throws every frame after the core dies: `BB/BabylonRenderer.ts:361`, `BB/coreBatchFeed.ts` about 133. That mode goes with CM4.
- **K27, running the clusters' WGSL in a test.** The repository has no WGSL interpreter. `RS/tests/{tonemap_oracle,geometry_outputs}.rs` evaluate single straight-line functions through naga's constant evaluator. Three ways:
  1. Extend that to the kernels' pure functions, against `RC/clusters/twin.rs`. No new dependency; loops, atomics and buffers stay unexecuted.
  2. Write a small interpreter over naga's tree for tests. More work; runs whole kernels, also F25's and D14's.
  3. Run on a software GPU. A new dependency, so a decision record.

  I recommend 1 in wave 3.

## 2. Collisions

S0i is the seam task proposed in section 3.

| File or function | Tasks | Writer, in order |
|---|---|---|
| `SH/{geometry,colour,caster,local_caster}.wgsl`, `RS/src/{kind,frame,context}.rs` | seam, D14, D17a, D8b4 | Vertex seam in step 1; then nobody. A later need goes through the coordinator. |
| `SH/kinds/crowd_*.wgsl`, `RC/crowds/**` | seam | Vertex seam |
| `SH/kinds/clusters_{slots,scene,caster,pull}.wgsl` | seam, D8b4 | Vertex seam, then D8b4 |
| `RC/passes/kinds/clusters_{early,late}.rs` | kept pyramid, D8b4 | S0i (the copy moves out), then D8b4 |
| `RC/passes/kinds/pyramid.rs`, `clusters/plan.rs::cluster_views` | F25, D8b4 | S0i, then F25. D8b4 edits the rest of `plan.rs`, not `cluster_views`. |
| `RC/clusters/{plan,layout,kernels,twin,store}.rs` | seam (`kernels.rs`, tangent), D8b4, K27 | Vertex seam, D8b4, then K27 (tests only) |
| `RC/casters/mod.rs`, `RC/frame.rs`, `RP/shadows/mod.rs` | feed, D8b4, D17a | S0i, then D8b4. D17a only implements the feed's source. |
| `RC/passes/kinds/mesh.rs` | D14, F25 | F25 in step 1, D14 in step 2 |
| `RC/passes/geometry.rs` | D14, Q34 | Q34, then D14 |
| `RC/gpu/textures.rs`, `render-wasm` texture exports | texture arrays, Q34, W12b | S0i; then Q34 |
| `RC/passes/colour.rs` | R131 (clear colour) | R131 |
| `RC/batch/**`, `FR/viewRows.ts`, `CoreHost.ts` (frame flags) | F25 | F25 |
| `FR/worldRows.ts` | seam (`tellClusters`), D14 (levels, fades) | Vertex seam, then D14 |
| `FR/staticBlockRows.ts`, `FR/meshBytes.ts` | D14 | D14 |
| `FR/clusterRows.ts` | D8b4, W12b | W12b part a, then D8b4 |
| `FR/shaderRegistry.ts`, `FR/hostPasses.ts` | W12b | W12b part a |
| `FR/materialRows.ts` | R131, D14 (impostor's material) | D14, then R131 |
| `FR/hairSkinEye.ts`, `FR/lightRows.ts`, `RC/lights/**` | R131 | R131 |
| `FR/graphPlacement.ts` | D22 | D22 |
| `WK/**`, `render-page/**` | W12b; the maps for D14 and D17a | W12b only. D14 and D17a state their columns in their reports. |
| `FR/crowdRows.ts` | seam | Vertex seam |
| `tests/e2e/render-core-w12a.spec.ts` | W12b | W12b part b |

**Coordinator only:** the `BuiltIn` list and constants in `kinds/mod.rs`; `passes/mod.rs`, `passes/scene.rs`, `sources.rs`; `pipeline/keys.rs`; `graph/names.rs`; `FR/{hooks,parts,cannotDraw,CoreRenderHost}.ts`; the ABI tables, `abi.generated.ts`, `layouts.md`, `Results.ts`; `RC/scene/packet.rs`'s table list; `WK/protocol.ts`'s version; shared harness files (`stations.mjs`, `expected.mjs`, `page.mjs`); and **the built wasm with its hash**, which every branch changes and only the coordinator should rebuild.

## 3. Seams and contracts

### Is there a layout revision?

**I found none needed on the tables**, except perhaps for cluster shadow counters, for which `Diagnostics` has four spare words. Array textures need a new or wider *export*, not a table. If that moves `ABI_VERSION`, make revision 13 in S0i, once, holding only it (R95). The worker protocol goes to **12** in S0i, with every new upload named at once.

### S0i: a seam task first, as S0h was

The strongest model, before any branch. Six pieces, each with a stub or a test user:

1. **Built-in drawers' core halves.** `FR/hooks.ts` and `FR/parts.ts`, read by `CoreRenderHost.builtin`. D14 and D17a fill it.
   ```ts
   registerBuiltinDrawer<K extends BuiltinFeatureKey>(
     key: K,
     source: HookSource<(context: CoreFrameContext, options: BuiltinFeatures[K]) => RenderFeature>): void
   ```
   No entry: today's behaviour (`missingDrawer`).
2. **The kept pyramid belongs to the pyramid kind.** `pyramid::BEFORE`, created before Gbuffer, filled at the pyramid's end, present when any reader wants it. `clusters_early` reads it under the new name. `cluster_views` becomes `pyramid::views(frame, out)`, the one list both users lay out by.
3. **A kind-neutral caster feed.** Called between `motion.begin` and `motion.end`; crowds (`RC/crowds/plan.rs`, `boxes` 745 and `feed` 751) become its first source, unchanged in behaviour.
   ```rust
   pub trait CasterSource {
       fn reserve(&self, capacities: &Capacities) -> usize;   // changes a frame at most, a full redraw past it
       fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed);
       fn boxes(&self) -> impl Iterator<Item = &[f32; 6]>;    // for `casters_box`
   }
   ```
4. **Array textures.** `gpu/textures.rs` keeps the layer count; a write names its layer; the upload carries `layers`. The draw's two own slots (10 and 11, `DrawRecord::with_textures`) get a 2D array dimension for a kind that states it; today the slots are plain 2D for all, so the group 1 layout then differs by kind (`RC/passes/scene.rs` about 348 and 1276–1303).
5. **Lines for the kinds to come:** `BuiltIn` for impostors, `Pass` ids if wanted, `pass_flags::CLUSTERS` allowed on shadow rows.
6. **Protocol 12.** New uploads: `shader`, `shaderFeature`, `plugin`, `hostPass`, `clusterRecords`, `clusterPage`, `occluder` (with their frees), `palette`; `texture` gains `layers`; the answer gains `hostRefusals`.

### The vertex contract (written in S0i's brief, built by the vertex seam)

```wgsl
struct KindVertex {
    position: vec3f,        // object space, after pose or pull: what `vertex.position` receives
    normal: vec3f,
    tangent: vec4f,         // w 0: none
    previous: vec3f,        // object space, the frame before
    rest: vec3f,            // before the pose: what a hashed cutout hashes
    world: mat4x4f,
    prev_world: mat4x4f,
    tags: vec4u,            // as the instance record's: flags, fade, lightmap rectangle
    left_out: bool,         // the template writes the empty triangle
}
fn kind_vertex(in: VertexIn) -> KindVertex   // scene passes and casters alike
```

- The template builds the same struct from `instances[in.instance]` under no define, or keeps today's text, whichever leaves an ordinary mesh's module byte for byte the same.
- Which result wins (R132 or a displacement applied) is one place in the template, after `vertex.end`.
- A caster may leave `previous`, `prev_world` and `tangent` out. Kinds bring own varyings from location 13.

### Cluster shadow contract (D8b4 with nobody else)

`pass_flags::CLUSTERS` on a cascade row means "the clusters draw their instances here". The planner sets it from one input, whether clusters can draw this frame. A change of that input calls `forget_layers` for all cascades.

## 4. Proposed steps

At most three load-heavy agents at once (marked **L**: Rust builds and tests).

| Step | Tasks | Model | Why here |
|---|---|---|---|
| 0 | **S0i** (L), alone | Strongest | Everyone branches from it. R117's lesson: survey, then seam. |
| 1 | **Vertex seam** (L); **F25** (L); **W12b part a** (L): registrations, passes, cluster bytes, occluders, Q42, Q43, `hostRefusals`; beside them **D22** (TypeScript only) | Strongest; strongest; Opus; Sonnet | Files are disjoint after S0i. D14, D8b4 and D17a wait for the vertex contract. F25 needs only the pyramid. |
| 1b | **Q34** when a slot frees | Opus | Before D14's growing buffers; touches `geometry.rs`, which D14 takes next. |
| 2 | **D14 part 1**, skinning and morphs (L); **D8b4 with K29** (L); **D17a**, terrain then details (L) | Strongest; strongest; Opus lead | All three use the vertex contract. D8b4 follows W12b on `clusterRows.ts`. |
| 3 | **D14 part 2**, impostors and fade twins (L); **W12b part b**, terrain, palettes, smoke cases a kind (L); **K27** way 1, with fixtures | Strongest; Opus; Opus | W12b needs the kinds. Impostors are separate from skinning. |
| 4 | **R131**, alone | Opus | It changes most pictures. After a comparison run, so a changed picture has one cause. |

- D8b4 has no estimate in the plan. My reading puts it at the size of D8b″'s remaining part rather than a small addition: five of the clusters' files, the shadow planner, and a new room scheme.
- If D17a is late it can finish into step 3: it shares no file with D14 part 2.
- **Place, do not build:** K12 (CM4), P9 (leave), D29 and D20 (owner).

## 5. Fixtures

Registry: `tools/render-core-frame/fixtures/index.mjs`. `skinned3d`, `terrain3d` and `impostor3d` exist for D14 and D17a; each kind adds its `kinds/<name>.mjs`.

| Case no fixture shows | Fixture | Task, or why not |
|---|---|---|
| Crowd under a material with vertex code (R132) | Yes, add to `crowds3d` | Vertex seam |
| Hashed cutout on a crowd (K30), on clusters (K29) | Yes, `crowds3d` and `clusters3d` | Vertex seam; D8b4 |
| Graph and normal map on a mesh with tangents (X11) | Yes, `graph3d`; possible now | D22 |
| Multi-material caster (S1) | Yes, `shadows3d` | D8b4 |
| Clusters' shadow, still and moving | Yes, `clusters3d` | D8b4 |
| Instance uncovered by a fast camera | Yes, a held step in `instances3d` or a new small scene | F25 |
| Shear, flat axis (P2); specular 0 (P5) | Yes, `basic3d` | R131's task, which retakes those pictures |
| Fade between two HLOD levels (C2), block fade twins | Yes, `static3d` | D14 part 2. **No Babylon reference:** Babylon does not read `cellFade`. |
| Overflowing texel (P4), odd-width split | No | A unit test states the number; a picture shows it only by accident. |
| Device loss on a real device (D1–D5) | No | A real loss cannot be placed in a still capture; `render-core-device.spec.ts` covers the path. |
| Adapter with 8 storage buffers (K1) | No | `PassSpec::check` refuses more; the test machine has one adapter. |
| First vertex of an indirect draw on Dawn (R126) | Shown by any cluster or crowd station on a GPU | The coordinator's GPU run |

## 6. Questions

### For the coordinator

- **C1.** With the vertex seam, may a material's displacement now move a crowd's or cluster's vertex? R132 says no. If yes, crowds and clusters look like ordinary meshes under the same material; their culling boxes and the kept shadows then have to allow for it. I recommend keeping R132 in wave 3.
- **C2.** What are F25's "casters"? I recommend dropping them: the CPU lists are exact and the kept layers need them exact.
- **C3.** Which patches does terrain cast? (a) A choice of its own a cascade, by shadow texel: obeys R113, one more selection. (b) The camera's patches, drawn every frame as movers: simple, costs a draw a cascade a frame. (c) Babylon's: redraw when patches change, an exception to R113. I recommend (a).
- **C4.** When a finer page arrives, does a kept shadow layer redraw? Accepting it stale matches Babylon and is invisible within a texel's error, unless the first drawing was much coarser. I recommend redrawing a layer only until its wanted pages were all present once.
- **C5.** Do render features run in the worker in CM3 (called W2 in the code)? Without it W12b cannot show terrain or skinned meshes there. Either W2's part for these two drawers joins W12b, or their smoke cases wait.
- **C6.** Do skinned meshes carry a previous position (twice the output memory), as I recommend, or none until motion vectors have a reader?
- **C7.** Does F25 get a second late pass, or is a one-frame hole accepted? The plan says "a frame late". I read that as accepted.
- **C8.** Are shader registrations, host passes and cluster bytes in the worker part of W12b? The code says so; the plan does not. They are most of part a.

### For the owner

- **O1 (D29). What should a game in the editor hear when its own graphics are gone?** A game can ask whether the graphics card connection works. In the editor two pictures are open, the scene and the game. If the game's fails for good and the scene's still works, the game is told "working".
  - *Tell the game about its own picture:* it can show its "graphics stopped" message in the editor too.
  - *Leave it:* only the editor is affected; an exported game has one picture and hears the truth.
- **O2 (D20). Repair the mixed mode before it goes?** An experimental switch lets the new renderer prepare the picture while the old one draws it. If the new part stops, every frame then fails with an error until reload.
  - *Repair:* a fall-back to the old renderer, for a mode that is removed in the next milestone.
  - *Leave:* anyone who turns that switch on meets the error until then.
- **O3 (D22). Should people be able to write the new names in their own shaders?** Shaders using the old renderer's names will be translated when loaded, with a note saying which line. Publishing the new names lets people fix the line for good, but makes them a promise we keep. Not publishing keeps us free, and the note cannot say what to write instead.

### Not determined

| What | What would settle it |
|---|---|
| Graph resources a full frame uses | One null-device run of a scene with every kind, printing the count. |
| Whether clusters' kernels are right on a GPU | The `clusters3d` station on the laptop: their first execution. |
| Whether a group 1 layout that differs by kind fits the material group cache | Reading `scene.rs`' `bind_material` and its layouts whole. S0i's first hour. |
| Where the editor lists shader problems | Reading the editor's console and inspector for shader assets. I found only `src/editor/thumbnails/index.ts` naming them. |
| A list of not-the-reference entries | The register or log: `expected.mjs` holds only `cameras3d` (line 13). |
| Whether Babylon culls cascades by the camera's pyramid | A closer reading of `BB/gpuDraws.ts`; I read its views and size rule only. |
| D8b4's days | The coordinator's estimate from section 1's table. |
