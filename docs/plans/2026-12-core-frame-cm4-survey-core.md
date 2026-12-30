# CM4 ("lighting inputs", f4): core-side survey

> **The coordinator's note (2026-12-30).** A read-only agent's survey, kept as the source of CM4's briefs; the plan
> ([CM4](2026-12-core-frame-cm4.md)) answers its questions and decides where it and the survey differ.

Read at `8bfeda5fb` on `claude/quirky-bell-s3hug7`. HEAD moved to `1becbed55` while I read (plan documents only, no code). Nothing was edited, built, run, tested or rendered. *(inferred)* marks my reading of the code; "est." marks my own estimates.

Short paths: **RC** `native/render/crates/render-core/src`, **RS** `native/render/crates/render-shader/src`, **RA** `native/render/crates/render-abi/src`, **RD** `native/render/crates/render-device/src/lib.rs`, **SH** `native/render/shaders`, **FR** `src/engine/render/core/frame`, **WK** `src/engine/render/core/worker`, **BB** `src/engine/render/babylon`.

## 0. Six facts that shape the cut

1. **The colour fragment stage has 2 textures and 1 sampler left** of WebGPU's floor of 16 and 16. CM4 needs about 11 frame textures. It can be done with no new sampler.
2. **All 16 varying locations are assigned** (SH/geometry.wgsl:343–396), and the instance record's four tag words are full. A light mask or lightmap rectangle needs room made for it.
3. **The device interface is short of what CM4 needs.**
   - No storage-texture binding (`BindingType`, RD:772).
   - No BC/ETC/ASTC, `Rgba32Uint`, `Rg32Uint`, `R32Uint` or `Rg11b10` formats (RD:424).
   - The graph's `TextureDecl` cannot declare a 3D texture (RC/graph/declare.rs:74).
   - The texture table takes only `rgba8` and `rgba8-srgb` (RC/gpu/textures.rs, `texture_format`).
4. **No core pass reads `LightsOut`, and the core frame never asks for the `LIGHTS` stage.** Only the hybrid's `core/LightWriter.ts:101` asks. The core frame's one stage request is `GPU_CULLING` (FR/viewRows.ts:207).
5. **A frame normally has one size class per kind of local shadow map.** `lightRows.ts` writes size 0, meaning the tier's. A second class appears only once a class's 256 layers are full.
6. **All 14 lighting slots are refused by name** (`NotPlaced`, RS/frame.rs:51, :690). They must be placed in the same edit that writes the light loop.

## 1. What each task starts from

| Task | In the core | Host side | Missing |
|---|---|---|---|
| D9′ light grid | RC/lights/mod.rs (`LightsOut` at 127–200, `run` at 331), list.rs. 64×64×16 clusters a view, u16 references, slices, `cluster_dropped`. CPU, with vectors in `native/render/testdata/lights/` | FR/lightRows.ts writes directional, point, spot and ambient rows | Upload, a shader reader, the stage request. The clustered list leaves out lights that have a partial mask, a cookie, an IES profile or contact shadows, or that cast; they go to `others` |
| Local shadow maps, received | RC/passes/local_shadows.rs draws them. `place_views` (:703, private) gives light → class and layer and is documented as "the one rule the colour pass reads its maps by in CM4" (:45) | Done | An accessor for `places`; a receiver record. Spot: clip depth. Point: red is `(distance + near) / (near + far) + bias` (:91) |
| K49 | RC/clusters/**, RC/casters/local.rs, `kinds/cluster_shadow_cull.rs` | Done | Cluster cut and draws for `LOCAL_SPOT` and `LOCAL_POINT_FACE` views; the HLOD texel rule |
| Extra directional lights | The `Shadows` uniform holds 4 cascaded lights × 400 B (SH/colour.wgsl:124) | `CASCADED` flag written | `lighting_of` (RC/passes/colour.rs:337) lights with one sun |
| Light layers | `Light.layer_mask` and `Drawable.layer_mask` columns | Both written | The mask does not reach the fragment. Today mask 0 lights nothing and any other mask lights everything |
| Cookies, IES | Columns `cookie`, `cookie_tiling`, `ies` | Left 0. Neutral TS exists: `render/lights/{cookieAtlas,cookieTexels,ies,iesAtlas}.ts` | Atlas upload, sampling |
| Area lights | Columns `area_shape`, `area_size`, `tangent`; `light_kind::AREA` = 4 | No row written (`kindOf("area")` is −1). Tables in `BB/ltc`, `BB/areaLightTables.ts` | Rows, LTC table, evaluation |
| Studio light | Nothing | Neutral `render/studioRoom.ts`; `BB/studioEnvironment.ts` makes an `.hdr` in memory | It is an environment: belongs to D13 |
| D13 environment | `FrameSettings.environment`, `environment_map`, `environment_flags`; BRDF table bound, its `.x` unread | **No writer** | Decode, cube, prefilter, SH. HDR and `.env`/`.dds` decode is Babylon's today |
| D13 probes | RC/lights/probe.rs: pick of two per drawable, weight in eighths, rotation unread. `Probe` table (id 15) | **No row writer** | Capture, storage, sampling |
| D13 planar | `probe_kind::PLANAR`, `PassKind::Planar`, view kinds | None | Everything else |
| D11c | f1 depth and normal targets; `Light.contact_shadow_length`; tier flag `CONTACT_SHADOWS` | The flag is written, the length is 0 | Passes. Neutral march: `render/lights/contactShadowMarch.ts` |
| D12a, D12b | RC/lights/fog.rs (`fog_values`, :88), volumes.rs (8 a view). `FogVolume` table (id 16), all fog fields in `FrameSettings` | **No writer** for either | Passes. Neutral text: `render/{volumetricGrid,fogVolumes,indoorFog}.ts`, `render/sky/*`, `render/clouds/*` |
| D15a | Normal-target alpha bit 0 already says "receives decals"; `PassKind::{Dbuffer,DecalResolve}` | Refused (`decals`) | Table, passes. Neutral rules: `render/{decals,decalPacking}.ts`, ADR 0785 §6 |
| D8b″, D8b‴ | Nothing in Rust | Neutral TS kernels `render/vsm/*` | Everything |
| D8c″ | Nothing in Rust | Neutral TS kernels: `render/{gi,manyLights,distanceField}/*` | Everything |
| F24 | Depth is a graph resource | `BB/sceneDepthRegistry.ts` | Two targets and a pass |
| Lightmap decode | Atlas bound as own slots 10 and 11; `VertexCtx.inst_st` (geometry.wgsl:500); `batch_flags::LIGHTMAP` | FR/lightmapRows.ts, done | Fragment decode; skipping `BAKED` lights; K12 for clusters |
| R120 names | Refused at FR/graphPlacement.ts:88 (`uniforms.uMycoMainLight…`) | None | The lighting block must be readable by slot code |

**Host-written, unread by the colour pass:** `position_range`, `spot_angles`, `layer_mask` (beyond 0), `BAKED`, `CONTACT_SHADOWS`, `importance`, `source_size`, and the whole `Lightmap` decode.
**CPU code with no pass:** all of RC/lights/.

**D9′ size warning** *(inferred from the constants)*: `cluster_ranges` is 65,536 × 8 B = 512 KiB a view, and the references up to 2 MiB a view. Uploading that for every view every frame is the cost to watch. WGSL has no u16 array, so references go two to a word.

## 2. Limits and one frame group

`DeviceOwner.ts` (`deviceDescriptor`, ~155–168) asks for every adapter limit and feature, so 16 is only the floor. ADR 0709 records that desktop D3D12 raises the texture limit and that a WebGPU Android phone would not. What the adapters we ship on give for textures and samplers was **not determined**.

### Used now, colour pass

| Per stage | Fragment | Which | Free at the floor |
|---|---|---|---|
| Sampled textures | 14 of 16 | g1 b1/3/5/7 (surface); g1 b10–24 even (own slots 4–11); g3 b1 (BRDF); g3 b4 (cascades) | **2** |
| Samplers | 15 of 16 | 4 + 8 in g1; g3 b2, b5 (compare), b6 (non-filtering) | **1** |
| Storage buffers | 0, plus up to 4 of a kind's (g2 b8–11) | `OWN_STORAGE_MOST` 4 (RC/passes/kinds/data.rs:77) | **4** for lighting |
| Uniform buffers | 5 of 12 | g0 b0, g1 b0, g1 b9, g3 b0, g3 b3 | 7 |

The vertex stage reads 8 textures and 8 samplers (the own slots). Its storage is `instances` plus up to 4 of a kind's.

Received as they are, the local maps would take **7** textures: 4 spot classes plus 3 point classes.

### Proposed group 3: one layout for every material and kind

All entries are fragment-visible. No sampler is added: b2 becomes trilinear clamp, which leaves the BRDF table's values unchanged because it has one level.

| b | Name | Type | Holds | When absent |
|---|---|---|---|---|
| 0 | `lighting` | uniform, **dynamic offset: one row a view** | Flags, sun and ambient, cluster numbers, sky SH (9 vec4), environment rotation and intensity, fog, layer numbers | Always bound; counts 0 |
| 1 | `lighting_luts` | texture_2d rgba16float | BRDF table and the two LTC tables, in one atlas | Always bound |
| 2 | `linear_clamp` | filtering sampler | All float inputs | Always |
| 3 | `shadows` | uniform | As today | As today |
| 4 | `shadow_cascades` | texture_depth_2d_array | As today | 1×1×2 far plane (exists) |
| 5, 6 | compare, non-filtering | samplers | As today | Always |
| 7 | `lights` | storage, read | Light records, light-row order | One zero record |
| 8 | `clusters` | storage, read | Ranges, then packed references, all views; base in b0 | One zero word |
| 9 | `light_shadows` | storage, read | Local maps' matrix, class, layer, biases | One zero record |
| 10 | `captures` | storage, read | Probes, planar, probe-volume and cookie records | One zero record |
| 11 | `spot_shadows` | texture_depth_2d_array | The tier's spot class | 1×1×2 far plane |
| 12 | `point_shadows` | texture_cube_array\<f32\> | The tier's point class | 6 layers of 1 |
| 13 | `sky_cube` | texture_cube\<f32\> | Prefiltered environment, studio room or baked sky | Black, intensity 0 |
| 14 | `capture_cubes` | texture_cube_array\<f32\> | Reflection probes, one size | Black, count 0 |
| 15 | `light_atlas` | texture_2d_array | Cookies and IES profiles | White |
| 16 | `screen_light` | texture_2d_array rgba16float | Layer 0: AO, contact, sun VSM mask. Then many-lights and GI diffuse and specular, planar. Only the layers in use are allocated; b0 gives each one's number | 1×1 white for layer 0; other layers −1 |
| 17 | `screen_bits` | texture_2d_array\<u32\> rgba32uint | Resolved decal texel (ADR 0785's pack); VSM local mask | ADR 0785's neutral texel |
| 18 | `froxels` | texture_3d | Integrated scattering and transmittance | (0,0,0,1) |
| 19 | `irradiance_volume` | texture_3d | Probe volumes, GI clipmaps, as one atlas | Black, count 0 |

**Counts:** 11 frame textures. With today's group 1 that is **23 textures**, 15 samplers, 4 storage buffers and 5 uniform buffers. `architecture.md` already estimated 20–24. Everything but textures fits the floor.

**At the floor of 16,** 5 textures remain for the material: the four surface maps and one more. A built-in material with a lightmap fits exactly if RGBD and direction become one two-layer array, which `kinds/arrays.rs` already supports. This needs group 1's layout to hold only the maps and own slots that a key declares. The map bits are already in the key. A shader with more own textures needs a higher limit. See Q1.

**VSM lookups by blended surfaces** need four or five more storage buffers (`render/vsm/receiver.ts`) and two pool textures. The core draws no blended surfaces until CM5. Record it for CM5; do not reserve for it now.

**Varyings.** Location 4 is a flat `u32` (`flags`) and could be a flat `vec4u` carrying flags, layer mask and the lightmap rectangle. A `NORMAL_MAP_OBJECT_SPACE` variant uses that location for `object_z`. There, locations 2 and 3 (clip positions) could be reused in the colour pass, if its fragment does not read them (**check first**).

## 3. Keys and flags

| Space | Used | Free |
|---|---|---|
| `GeometryVariant` | 0–14 | **bit 15 only** |
| Scene pass bits | 21–23 reserved (R124) | None |
| Pass ids | 0–17, 255 | 18–254 |
| `frame_flags` u32 | 0–11 | 12–31 |
| `tier_flags` u8 | 0–4 | **5–7** |
| `light_flags` u16 | 0–9 | 10–15 |
| `probe_flags` u16 | 0–3 | 4–15 |
| `fog_flags` u8 | 0–6 | 7 |
| `environment_flags` u8 | 0–1 | 2–7 |
| `batch_flags` | through 10 (`LIGHTMAP` = 5) | 11 up |

**Recommendation: a lighting input is keyed by nothing.** Bind the whole group always, and branch on flags and counts in the view's lighting row, as PCF/PCSS does already. A toggle then makes no pipeline. The two exceptions:
- **Bit 15 for `LIGHTMAP`**, because it changes bindings and varyings.
- **Group 1's shape**, derived from bits already in the key.

Slot code at a lighting point is keyed by its shader id, as now.

## 4. Frame graph

**Capacity** (RC/graph/mod.rs:265–277): 256 passes, 256 resources, 1,024 accesses. An Ultra tier's first frame already declares up to 215 passes, so **about 41 remain**. Every new module or kind must be counted in `passes_after` (RC/passes/mod.rs:373), or the shadow passes will not leave it room.

A `PassSpec` has at most 12 bindings, 16 steps and 4 targets (RC/graph/spec/mod.rs:80–84), has no depth attachment, and can take textures only from the graph.

| Order | Pass (existing `PassKind`) | Reads | Writes | Scope |
|---|---|---|---|---|
| – | Environment decode, cube, prefilter, SH | Uploaded image | `sky_cube` | On change, **outside the graph** |
| 1 | VSM marking and raster (new kind; marking needs depth) | Depth, casters | Page table, pools | Per frame, persistent |
| 2 | Shadows, LocalShadows, Geometry | – | – | Exist |
| 3 | Dbuffer, DecalResolve | Depth, normal, albedo, reflectivity | db0–3, `screen_bits`, patched targets | Per view |
| 4 | VSM projection (new kind) | Depth, pools | Masks | Per view |
| 5 | ContactShadows, Ao | Depth, normal | `screen_light` 0 | Per view; history only if temporal |
| 6 | Volumetric (froxels) | Lights, all shadows, fog volumes | `froxels` | Per view, history |
| 7 | ManyLights, Gi, GiReflections | G-buffer, distance field | `screen_light` layers, volume | Per frame and per view, histories |
| 8 | Planar | Scene, mirrored view | Its own target | Per planar probe |
| 9 | Colour | Group 3 | `scene_colour` | Exists |
| 10 | F24 depth write-back | Depth | Two depth targets | Per view |
| 11 | Sky and clouds, VolumetricApply | Depth, froxels | `scene_colour` | Per view |

- **Order conflict.** `PassKind::Ao` sits in Post, Babylon's place, while ADR 0785 §6.3 puts AO before the opaque pass. See Q4.
- **Prefilter trap.** Drawn a face and a level at a time, a cube is about 54 passes (6 faces × 9 levels), more than the room left. Material mips already run outside the graph (`GpuContext::collect`); do the same.
- **Host passes cannot carry D8c″ or VSM as they stand.** They are limited to 8 passes at once, 8 buffers each, 64 KiB of WGSL, no textures and no uniforms (RA/tables.rs:1439; FR/hostPasses.ts:28). The TS kernels declare `texture_storage_2d` and `_3d` in several files.

## 5. Layout revision 15

Tables are full at 32 columns; ids run to 31. A 32nd table needs `Diagnostics.rows_live_high` to grow, so revision 15 must do that if any table is added. `FrameSettings` has 43 reserved u32.

| Task | Addition | Type | Writer |
|---|---|---|---|
| D15a | Table **Decal** (32): flags, world, material, layer mask, order, fade, opacities, owner | flags u16, world f32×16, the rest u32/f32 | New FR/decalRows.ts |
| D13 | `Probe`: capture slot and resolution (texture and version exist) | u16, u8 | New FR/probeRows.ts |
| D13 | `FrameSettings`: sky image handle, prefilter version, studio bit (`environment_flags` 2) | u32, u32, bit | New FR/environmentRows.ts |
| D13 | Texture formats: rgba16f, rgba32f or rgb9e5, BC/ETC/ASTC; a cube kind | Constants | texture_alloc callers |
| D9″ | Cookie and IES atlas records | New record, or `Light.cookie`/`ies` as atlas indices | FR/lightRows.ts |
| D9′, layers | Instance record **144 → 160 B**: layer mask and three words, one holding the light and probe flags | u32×4 | Core (`pack`, RC/passes/scene.rs:657) |
| D12a, D12b | Sky and cloud values: a record, not a table | New record | New FR/skyRows.ts |
| D12a | None for fog volumes or height fog: columns and fields exist | – | New FR/fogRows.ts |
| D11c | AO values: intensity, radius, quality; tier bit 5 | f32×4, bit | FR/viewRows.ts or a tier writer |
| D8b | VSM parameters; tier bit 6; shadow-counter names for `reserved_kinds[0..1]` | Record, bit | FR/lightRows.ts |
| D8c″ | GI values and tier bit 7 (`MANY_LIGHTS` exists); a probe-volume (`.lpv`) handle | Record, bit | New FR/giRows.ts |
| All | `pass_name` constants from 91 | u32 | Core |

This would use every free `tier_flags` bit. Widening it to u16 from the reserved bytes in the same revision is cheaper than a revision 16.

## 6. Files and collisions

**Single writer, the coordinator or the seam:**
- RA/**, `layouts.md`, `abi.generated.ts`, the built wasm
- RD, `render-wgpu`, `render-null`
- RC/passes/{mod,scene,sources,colour}.rs, RC/pipeline/keys.rs, RC/graph/{names,kinds,declare}.rs, RC/graph/spec/**
- RS/{colour,geometry,frame,slots,placed}.rs; SH/{colour,geometry}.wgsl
- FR/{hooks,parts,cannotDraw,worldScan,CoreRenderHost,CoreSurface}.ts, `CoreHost.ts`, WK/protocol.ts

**Who would touch the hot files if no seam came first** (X = must edit):

| | colour.wgsl, RS/colour.rs | RC colour.rs | scene.rs | lightRows.ts | graph, passes/mod.rs | RD, wgpu, null | texture table |
|---|---|---|---|---|---|---|---|
| D9′, local lights and shadows | X | X | X (mask) | X | – | – | – |
| D9″ cookies, IES, area | X | X | – | X | – | – | X |
| D13 | X | X | – | – | X | X | X |
| Lightmap decode, K12 | X | X | X | – | – | – | – |
| D11c | X | X | – | X | X | X | – |
| D12a, D12b | X | X | – | – | X | X | – |
| D15a | X | X | – | – | X | X | – |
| D8b | X | X | – | X | X | X | – |
| D8c″ | X | X | – | – | X | X | – |
| K49 | – | – | – | – | – | – | – |
| F24 | – | – | – | – | X | – | – |

Every lit task collides in the colour shader. **The seam must split it into one include and one Rust packer per input:** `SH/lighting/{lights,local_shadows,area,cookies,ibl,captures,lightmap,screen,decals,fog,volumes}.wgsl`, each with its fallback body already called from the loop. After that a task owns its chunk, its packer and its pass module.

Remaining pairs to keep out of one wave:
- D9′ and D9″: `lightRows.ts` and `lights.wgsl`
- D12a and D12b
- D8b″ and D8b‴
- K49 and lightmap K12: both in the cluster records
- D8b and K49: both in cluster shadow draws

Navigation is not touched by any of these.

## 7. Proposed cut

The plan's raw days for CM4 total **70.5**. The parts below split them; splits and all seam sizes are est. and come on top.

### Seam wave (serial, one writer each, est. 8–10)

- **S1** Device: storage textures, 3D declarations, uint and compressed formats, regional colour copies; wgpu and null backends (est. 3).
- **S2** Layout revision 15 whole, with protocol and packet room (est. 2).
- **S3** Group 3 with fallbacks; per-view lighting row; instance record; varyings; group 1 by key (est. 3).
- **S4** Colour shader split into chunks; the 14 lighting slots placed; stub modules in the graph and in `passes_after` (est. 2).

S1 and S2 can run side by side. S3 follows both, and S4 follows S3.

### Waves

| Wave | Task | Raw days | Needs | Checked without a GPU | GPU |
|---|---|---|---|---|---|
| 1 | D9′ with point and spot lighting, local shadow receiving, extra suns, light layers | 5, plus 4 of D9″ | S1–S4 | Lists fully (vectors); receiver by CPU twin; bindings on the null device | Pictures |
| 1 | D13a decode, cube, prefilter, SH, studio light | 7 of 15 | S1, S3 | Decode, SH and prefilter against a CPU oracle | Kernels, pictures |
| 1 | D15a DBuffer decals | 5 | S1, S2 | Packing twin, draw log | Blends, pictures |
| 1 | Lightmap decode; `BAKED` lights skipped | est. 2 (no row in the plan) | S3, S4 | RGBD twin; coordinates | R121's comparison |
| 1 | F24 | 2 | S4 | Draw log | Depth targets |
| 2 | D9″b cookies, IES, area lights | 6 of 10 | Wave 1's D9′ | Atlas, IES and LTC twins | Pictures |
| 2 | D13b probes | 4 of 15 | D13a | Pick and blend | Captures |
| 2 | D11c | 5 | S4 | March twin | Occlusion term |
| 2 | D12a | 7.5 | D9′, S1 | Grid, media and fog values | Volume |
| 2 | D8b″ page selection | 2.5 | S1 | Page maths twin | Page table |
| 2 | K49, then K12 (one agent) | est. 3 | – | Draw log, rows | Pictures |
| 3 | D12b fog, sky, clouds, sky to environment | 7.5 | D12a, D13a | Fog values, CPU sky | Pictures |
| 3 | D13c planar | 4 of 15 | D13b | Mirror matrix, order | Pictures |
| 3 | D8b‴ page raster and masks | 5 | D8b″, K49 | Null device | Mask |
| 3 | D8c″ GI, many lights, distance field, traced reflections | 5 | S1, D9′, D8b‴ for its shadow source | Existing TS twins | Nearly all |
| 3 | R120 names | est. 0.5 | D9′ | Fully | – |

**D8c″ at 5 days looks low.** The four TS folders hold tens of files with storage textures, histories and more than 8 bindings. Split it into distance field, many lights and GI, and expect it to run into a fourth wave. **D13 is on the critical path** (CM5's D4 waits on it), so D13a goes first.

naga validates every composed variant without a GPU. No kernel has run until the GPU batch, so put a short GPU run after wave 1 rather than one at the end.

## 8. Questions to rule on

| # | Question | Recommendation |
|---|---|---|
| Q1 | 23 textures against a floor of 16 | Group 1 holds only what a key declares; the frame group stays fixed at 11. Raise the limit where the adapter allows. A shader still over the limit is refused by name, never drawn with an input missing. **Read the real adapter limits on the laptop first.** Whether Android at 16 is a target is the owner's |
| Q2 | Seven local shadow arrays, or one a kind | One a kind, which is what a frame has. When a light asks for its own size, revisit an atlas: spots keep no cache, so they could share one |
| Q3 | Which lights go through clusters | All local lights, shadowed, masked and cookie lights included, as Unreal does. Babylon's exclusion is a limit of its container. The B9 vectors stay for the maths; the filter changes |
| Q4 | AO's place | Before the opaque pass, on ambient and IBL only (Unreal, ADR 0785 §6.3). Move `PassKind::Ao`. Pictures will differ from Babylon's: note it for the exit's picture rule |
| Q5 | Probes per drawable or per pixel | Per pixel, blended by box, as Unreal's captures. `probe_of` and the weights in eighths then serve only the hybrid |
| Q6 | Sky cube separate from probe cubes | Separate: they want different sizes |
| Q7 | Light layers | The drawable's 32-bit mask in the instance record, tested in the light loop |
| Q8 | R121's rectangle | Take the 160-byte record now, for the mask, and use floats for the rectangle if room allows. R121's comparison then falls away |
| Q9 | Cluster grid size and upload | Keep 64×64×16 for D9′'s check, upload only the used part, and time it. If it costs, build the grid on the GPU as Unreal does |
| Q10 | GI, many lights, VSM: host passes or Rust specs | Rust `PassSpec`s with the neutral WGSL moved to SH. Host passes cannot hold them, and R153 keeps feature code out of the worker |
| Q11 | S9's cascade bias, and C22's two constants (bias applied once; point depth term) | Decide with the receiver, in wave 1. S9 has an open question with the owner: leave Babylon's value until answered |
| Q12 | `hairSkinEyeMaterials` and `subsurfaceMaterials` say CM4 | No CM4 task holds them. Relabel to their CM5 tasks (D18″, F18) |
| Q13 | Displacement on crowds and clusters (R132, R134) | Not a lighting input. Give it its own row, or move it to CM5 |
| Q14 | Q41, a probe capture waiting for `WorldLightmaps.take` | Refuted while no probe was drawn. **Reopen it with D13b** |
| Q15 | D20, the hybrid host has no recovery | Unchanged; goes with the switch, not with a CM4 task |

New public API: none found necessary. R120's names are already public.

## Not determined

- Real adapter limits for textures and samplers, on the laptop and on Android.
- How many graph resources a full frame declares, so how much of 256 is left.
- Whether the colour fragment reads varyings 2 and 3 in any variant.
- Babylon's sizes and formats for froxels, GI volumes and probe captures; I left these to the other survey.
- Whether contact shadows are the sun's alone or per light, which decides if one channel of `screen_light` is enough.
- The exact binding count of each TS kernel to be moved. I counted storage textures, not every binding.
- The worker packet's room for a new table beyond "written rows are sent"; WK/protocol.ts was only searched.
- GPU cost of any of this.
