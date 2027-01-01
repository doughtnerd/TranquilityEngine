# CM4: the lighting inputs (step f4)

Night City and the tech demo lit as today with basic materials. 70.5 raw days in the
[build plan](2026-12-core-frame.md), the seam on top. Cut on 2026-12-30 from two surveys read at `8bfeda5fb`:
[the core's side](2026-12-core-frame-cm4-survey-core.md) and
[what today's engine does](2026-12-core-frame-cm4-survey-behaviour.md). Where they and this file differ, this file
decides; their `file:line` citations are a guide to check.

**State at the start.** CM3's exit run is still owed on the laptop (the owner moved `master` before it), so nothing
of CM4 merges to `master` before the owner says so. Built in the cloud: nothing of it is seen on a GPU until a
laptop run, which comes after wave 1 and not only at the exit.

## Rulings

Made by the coordinator unattended, by the design's goals and Unreal's practice. Each can be turned back by the
owner; those that change a picture against today's are marked **(look)**. All of it is behind the developer switch.

- **R158. What Babylon is the reference for.** Light formulas (falloff, cone, LTC), cookies, IES, height fog and fog
  volumes, sky, clouds, lightmaps, and the engine's own VSM, GI, many-lights and distance-field kernels. **Not** for:
  point-light shadow filtering (four taps on a cube), live probes' mips (a box filter, not GGX), the nearest-texel
  equirect, ambient occlusion, the limit of 8 lights a material (a ninth is dropped in silence), the ambient light's
  false highlight, and the High tier's self-shadowing (K78).
- **R159 (look). An ambient light is indirect light:** added to the irradiance, with no lobe of its own, darkened by
  occlusion, as Unreal's sky light is. Today it is direct light with a highlight about +Y and no occlusion. One
  change, with every fixture's note updated in it.
- **R160. One frame bind group for every material and kind** (the core survey's section 2: group 3, bindings 0 to 19,
  11 textures, no new sampler). It is bound always; an absent input has its fallback; the shader branches on the
  view's lighting row. **No lighting input is in a pipeline's key**, so a toggle makes no pipeline. The one exception
  is `LIGHTMAP` (geometry variant bit 15). Group 1 holds only what its key declares. A material over the device's
  limit is refused by name, never drawn with an input missing. The laptop's and a phone's real limits are read in the
  next GPU run; whether a phone at the floor of 16 textures is a target is the owner's.
- **R161. Every local light goes through the clusters:** shadowed, masked and cookie lights too, as Unreal's. Babylon's
  exclusions are its container's limits. The vectors stay for the maths; the filter changes. The grid stays
  64 x 64 x 16 on the CPU; only the used part is uploaded; its cost is read on the laptop, and if it shows the grid is
  built on the GPU.
- **R162. Local shadow maps:** one array a kind (spots a depth array, points a depth cube array), both of projected
  depth in `depth32float`, compared by the hardware, filtered by the same PCF and PCSS as each other, biased in world
  units scaled by texel and distance. Point faces lose their half-float distances (C22's two constants with them);
  the casters' pass changes in the same task. S9, the cascades' bias, stays the owner's open question: unchanged.
- **R163 (look). Ambient occlusion runs before the opaque pass** and darkens indirect light alone (ADR 0785 section
  6.3, Unreal). The method is ground-truth horizon occlusion (GTAO) with a spatial and a temporal filter, not
  Babylon's SSAO2; its oracle is a ray-marched reference, not Babylon's picture. Contact shadows keep today's march
  and its four channels.
- **R164. Probes are chosen by pixel** from the lights' grid, with continuous weights, diffuse and specular alike.
  `probe_of`'s eighths serve the hybrid only. Every cube is prefiltered by GGX, live captures included.
- **R165. Fog over opaque surfaces is one pass,** after the reflections; a blended surface fogs itself.
- **R166. The instance record becomes 160 bytes** and holds the light mask and the lightmap rectangle as floats: R121's
  half precision, and its comparison, fall away.
- **R167. A KTX2 environment is a new accepted file type,** so a public change: not in CM4 without a record.
- **R168. Moved out of CM4:** the lights of hair, skin and eyes (D18 double-prime) and subsurface (F18) are CM5's by the
  task table: their cannot-draw rows are relabelled. A displacement on crowds and clusters (R132) gets its own row in
  CM5. Q41 (a probe captured before its lightmap is taken) is open again and belongs to D13b.
- **R169. F24 leaves CM4 and is part of D17b (water, CM5).** Built and reviewed on 2026-12-30, not merged (local branch
  `cm4/f24-depth-writeback`, `ecf4a48dc`): the two depths exist because water alone is kept out of the depth
  (`babylon/water.ts:602`) and alone reads the depth behind it (`water.ts:391`), and the core draws no water yet. Every
  other reader wants the scene's depth, which the core has. D17b chooses between redrawing opaque water into the
  G-buffer (exact, with its normals and velocity, and only a copy of the depth before it: the likely one) and that
  branch's full-screen pass (far precision below a redraw's: metres at 1 km with a near plane of 0.1). Either stands
  **before** occlusion, contact shadows and virtual shadow maps, not after the colour pass as the brief said.
- **R170. The engine's own GPU modules run as Rust pass specs whose text is generated from the TypeScript** (the spike
  SP1, [its findings](2026-12-core-frame-cm4-kernels.md), way (d)): WGSL, bindings, buffer sizes and first contents are
  written out by a generator, committed, and compared line by line in `npm test`; the schedules are ported to Rust and
  held by vectors. A seam **S4** comes first. The TypeScript texts stay the source while both paths live; whether they do
  after the cut-over is decided then. The estimate is 27 days where the plan had 12.5: **global illumination and its
  reflections (D8c3, 5 days) go last**, so the owner can move them after CM4 without undoing anything. **Its gate (the owner,
  2026-12-31):** the dark patches at the edge of `gi3d`'s ball and the speckle on its walls (register, K105) are not in the
  core's picture, seen on the laptop.
- **R171. A GPU that lacks what a module needs** (storage buffers a stage: 11 for many lights, 9 for GI; tier-1 formats for
  the distance field) draws without that module and says so by name. No kernel is split to fit the floor of 8: Unreal
  asks for more too, and today's engine does not fit it either.
- **R172. A rough surface asks its cube nearer its normal** (Unreal's `GetOffSpecularPeakReflectionDir`; Lagarde and de Rousiers
  2014): `mirrored_direction` in `shaders/environment/light.wgsl`, for the environment and every probe. The laptop's run
  showed the need: along the plain reflection a matt ball is up to 44 % off the exact integral, along the bent one 8 %.

## Order

| Step | Tasks | Notes |
|---|---|---|
| **0, now** | **S0** the fog shaders out of `babylon/`; **S1** the device; **S2** layout revision 15; **H8** the lighting fixtures | on disjoint files, side by side |
| **0b** | **S3** the frame group, and the colour shader split in chunks with the 14 lighting slots placed; beside it **D13a** and **D15a**, which touch the colour pass at one point each, wired at their merge (F24: R169) | when S1 and S2 have merged |
| **1** | **D9a** local lights, extra suns, light layers, R159; **D9s** the local lights' shadows (cut out of D9a: another set of files); **LM** the lightmap decode and `baked` lights | after S3; then a laptop run |
| **2** | **D11c** occlusion and contact shadows, **S4** the runner's seam (both beside wave 1); **D9b** cookies, IES, area lights; **D13b** probes; **D12a** froxels; **D8b2** VSM pages; **D8c1** distance field; **K49 with K12** | D8b2 and D8c1 after S4 (R170) |
| **3** | **D12b** fog, sky, clouds; **D13c** planar; **D8b3** VSM raster and masks (after D9s, D8b2); **D8c2** many lights; R120's names; last **D8c3** GI and reflections | R170: 27 days for D8b and D8c, where the plan had 12.5 |

## What holds for every task

[Wave 3's rules](2026-12-core-frame-cm3-wave3-briefs.md) stand: "What holds for every task of wave 3", "From step 2
on: each agent its own cargo build directory", "From D14b on: logs in a folder of the agent's own". Read them, then:

- **Base:** the commit titled **"CM4: the plan, its rulings and step 0's briefs"** or a descendant. If HEAD is not:
  `git checkout -b <your branch> <that sha>`. Never push.
- **No GPU, no browser, no timing here.** The report lists what the laptop must run and what it must print.
- **The end checks run once,** under the lock, and only those your files can affect; the coordinator runs the full
  batch at the merge. The committed wasm is the coordinator's: build it to test, do not commit it.
- **A cargo directory copied from another checkout is stale for the shaders:** cargo keeps the WGSL's paths whole, so it
  watches the other checkout's files and your edits to `shaders/` are not seen. After the copy, once:
  `cargo clean --locked -p render-shader -p render-core -p render-wasm -p render-plan`.
- **A line you are not granted in another task's file is a line in your report.**
- **Delete your cargo directory's contents only when told;** say its path in the report.
- **After your `npm run build:render`, run `node --test native/render/tests/*.mjs`** on the build (S1's merge failed there:
  its agent had not).

## Step 0's briefs

### S0 — the fog shaders out of `babylon/` (Sonnet; about 1 day, est.). Branch `cm4/s0-fog-text`

Behaviour-neutral. The neutral shader text and constants of `babylon/froxelPasses.ts`, `babylon/froxelLookup.ts` and
`babylon/heightFog.ts` move to Babylon-free modules under `src/engine/render/fog/` (a new folder; names by what they
hold), so that the core frame can use them (this is the owner's "unless the core will use it"). What needs Babylon
(material plugins, uniform wrappers, sampler declarations) stays and imports the moved text. Every composed shader
text is **byte for byte the same**: prove it with a script in your scratch folder that hashes each exported text and
each composed fragment before and after, and report the hashes. No facade files that only re-export: importers are
updated. `keptShaderCode.test.ts` and other tests naming the old paths follow. Guards: `babylonImports`,
`domainImports`, `coreImports`, `renderSpaceGuard`, `pluginBackendImports`, `renderFeatureAdapters`; plus the
`heightFog`, `volumetricFog`, `fogVolumes`, `fogMedia`, `fogGraph`, `skyFog`, `particleSoft` tests.

### S1 — the device can hold lighting's resources (Opus; about 3 days, est.). Branch `cm4/s1-device`

In `render-device`, `render-wgpu`, `render-null`, and the graph's declarations in `render-core/src/graph/`:
storage textures as bindings (write-only in 2D, 2D array and 3D; the formats WebGPU guarantees); 3D and cube-array
textures and views, in the device and in a graph `TextureDecl`; the formats `Rg11b10Ufloat`, `Rgb9e5Ufloat`,
`R32Uint`, `Rg32Uint`, `Rgba32Uint`, `Rgba16Uint`, and BC, ETC2 and ASTC behind their features; a copy of a region
between colour textures (mip, layer, origin); `PassSpec` bindings for sampled textures the graph does not own (an
environment cube, an atlas) and for storage textures, and `depth` as a sampled input in a compute pass. The null
device refuses what WebGPU refuses, each rule by its name, with a test a rule (FX11's way: `render-null/src/rules.rs`).
Existing draw logs do not change. A limit a pass exceeds is refused by name. Not yours: `render-abi`, `passes/`,
shaders, TypeScript. Say what the device interface still lacks for: a cube prefiltered by compute or by draws, a froxel
volume, a depth cube array drawn a face at a time.

### S2 — layout revision 15 (Opus; about 2 days, est.). Branch `cm4/s2-layout15`

Everything CM4 writes across the boundary, once: `render-abi`, `layouts.md` section 26 with its amendments of the
tables' own sections, `abi.generated.ts`, `render.h`, tests in the manner of `revision14_additions.rs`, and what the
host's table writer and the worker's packet need for a new table. From the core survey's section 5, with this ruling:
- `FrameSettings.tier_flags` widens to u16 from reserved bytes; bits for occlusion, virtual shadows, GI.
- A **Decal** table (id 32) after ADR 0785 and `babylon/decals.ts`' fields; `Diagnostics.rows_live_high` grows for it.
- `Probe`: capture slot, resolution, a prefilter version. Environment: the image's handle, its prefilter version, a
  studio bit; SH9 is the core's own, not the host's.
- Cookie and IES atlas records; `Light.cookie` and `ies` index them. Area lights need no new column: say so.
- Sky and cloud values, occlusion values, virtual-shadow parameters, GI values: records, one each, taken from what
  `skyUniforms.ts`, `postEffects.ts`' `AO_SETTINGS`, `lights/virtualShadowRules.ts` and `gi/` take from the World and
  the tier. Name the TypeScript source of each field in `layouts.md`.
- Texture formats and a cube and a 3D kind for the texture table.
- `Drawable` columns for K76 (a renderer that refuses decals) if a bit is free.
No consumer is written: a module of this revision draws what one of revision 14 draws, every pinned draw log the
same. A host that writes none of it reads as "absent" by zeros: every field's zero is its "off". Doc text and tests
that count tables, columns or bits follow. Not yours: `render-core` beyond what the new version needs to compile.

### H8 — the lighting fixtures (Opus; about 4 days, est.). Branch `cm4/h8-fixtures`

Reference-harness fixtures in the manner of `fixtures/shadows3d.mjs` and `terrain3d.mjs` (a script writes the
project; a README says what the report must show and which differences are by ruling; a test holds the files, the
layout in the frame at each station and what each object tests), one row each in `fixtures/index.mjs` (granted):
`lights3d` (about 200 point and spot lights, some behind the camera, some with range 0), `localshadows3d` (a point
light with casters in several faces, a spot, a mover, a wall near the range's end), `lightrig3d` (area shapes, a
cookie of each kind, an IES spot, layers, two suns), `nolights3d` (the default rig and the studio room),
`environment3d` (small HDR and EXR files the script writes, a grid of metal and roughness, rotated), `probes3d` (two
overlapping boxes), `planar3d`, `occlusion3d` (a crease, a thin post, a grazing floor), `fog3d` (each mode, a volume,
an indoor zone), `volumetric3d` (sun shafts, a spot, a volume), `sky3d` (sky and clouds held still), `decals3d` (alpha,
multiply, normal only, stacked, one non-receiver), `gi3d` (a coloured box room, one emitter, 30 lights). Each isolates
its input: the tier turns off what is not under test. Commit after each fixture; if time runs short, wave 1's come
first: `lights3d`, `localshadows3d`, `environment3d`, `nolights3d`, `decals3d`. Files stay small (no fixture over
300 KB). `lightmap3d` gains a directional atlas and a `baked` light only if it does not change its present pictures;
otherwise it is a second scene.

## Step 0b's briefs

Base for all four: the commit titled **"CM4: S1 and S2 merged, the wasm rebuilt"** or a descendant. What S1 and S2 made is in
`render-device/src/{format,textures,layouts}.rs`, `graph/declare.rs`, `graph/spec/` and `layouts.md` section 26.

**From S2's report, for whoever comes first.** Nothing writes or walks the frame records yet (`SkyValues`,
`CloudValues`, `AmbientOcclusion`, `VirtualShadows`, `GlobalIllumination`, `CookieRect`, `IesProfile`;
`FrameSettings.frame_record_bytes`): **S3 builds the one way they travel** (the host's writer in `CoreHost.ts` and the
packet, the core's reader by kind, a record of an unknown kind or a bad length refused by name) with a test that
carries one of each. `PASS_NAME_*` from 91 are added with the pass that has the name. K76: D15a splits instanced batches
by `receiveDecals` in `worldRows.ts` (`batch_flags::REFUSES_DECALS`).

### S3 — the frame group and the chunks (the strongest model; about 5 days, est.). Branch `cm4/s3-frame-group`

After S3 a lighting task owns one shader chunk, one packer, one pass module, and edits no shared file. **The picture does
not change:** the same inputs give the same colour, term for term (R159 is D9a's). The draw logs change where a layout or
a record does, and nowhere else: say which pins moved and why.

1. **Group 3 whole** (R160): the core survey's table in section 2, bindings 0 to 19, with these changes: binding 12 is a
   `texture_depth_cube_array` (R162: compared by binding 5's sampler, read raw through 6); binding 2 is trilinear and
   clamped. One layout for every material and kind, made once. **Every absent input has a fallback resource made once**
   (1 texel, black or white or far, as the table says) and a flag or a count of 0 that keeps the shader from it.
   Binding 0 has a **dynamic offset, one row a view**. The bind group is made again only when a view or texture in it
   changes (generations, as `attach_shadows` does): a steady frame makes none and allocates nothing.
2. **The view's lighting row:** what the shader branches on: flags, counts, the cluster grid's numbers and bases, ambient
   and sky SH (9 `vec4f`), environment rotation and intensity, fog, the layer numbers of `screen_light` and `screen_bits`,
   the exposure if a term needs it. Its layout is one Rust struct with offsets, tests against naga's reflected layout, and
   one packer **per input** (`lighting/<input>.rs`), each writing its own part from the frame's tables.
3. **The shader in chunks:** `native/render/shaders/lighting/`: `brdf` (what `colour.wgsl` has), `cascades`, `lights` (the
   directional loop over up to 4 suns, then the clustered loop: a body for one sun today), `local_shadows`, `area`,
   `cookies`, `ibl`, `captures`, `lightmap`, `screen` (occlusion, contact, many lights, GI, planar), `decals`, `fog`,
   `volumes`. Each has its functions with their final signatures and a body that answers "absent"; `colour.wgsl` calls
   them in the behaviour survey's "Order of terms", with accumulators by name (direct diffuse and specular, irradiance,
   radiance, occlusion of indirect light). A chunk a build does not use costs a flag test, no texture read. Read
   Babylon's order (survey) and Unreal's, and write the order down at the top of `colour.wgsl` as the contract.
4. **The 14 lighting slots placed** in that order (`slots.rs`, `placed.rs`; `NotPlaced` no longer refuses them). Each gets
   a test that code in it changes the term it is for, by evaluating or by the composed text's order, as D5b's tests do.
   What a slot may read is what Babylon's hands it; say where the two differ.
5. **The instance record at 160 bytes** (R166): the light mask, the lightmap rectangle as four floats, light and probe
   flags; `scene.rs`' `pack`, every reader of the record (casters, culls, kinds, compute kernels that write records), and
   the varyings that bring the mask and the rectangle to the fragment stage: all 16 locations are assigned, so check
   whether locations 2 and 3 (clip positions) can be reused in the colour pass; the variant `NORMAL_MAP_OBJECT_SPACE`
   uses location 4.
6. **Group 1 holds what its key declares** (R160): the surface maps and own textures the key has, none bound for one it
   has not. Over the device's `max_sampled_textures` a material is refused by name, through the way every other refusal
   reaches the host's counters. `LIGHTMAP` is geometry variant bit 15 (the last).
7. **Room in the graph:** `passes_after` counts a declared constant for each lighting module to come, and says at compile
   time when the sum passes the graph's 256.

Commit after each number; numbers 1 to 3 first, since other tasks wait on them. Not yours: `render-abi`, `render-device`,
`passes/{environment,decals,depth_writeback}*` (three tasks run beside you), TypeScript but for the frame records' writer
in `CoreHost.ts` and `worker/protocol.ts` and a pinned layout test.
Write `layouts.md` section 27: the group, the row, the record, who owns which chunk.

### D13a — the environment (Opus; about 6 days, est.). Branch `cm4/d13a-environment`

From an Environment's map to three things the colour pass reads: a prefiltered cube (`rgba16float`, the levels by
roughness), nine SH coefficients of irradiance, and the numbers of the row (rotation, intensity). In
`passes/environment/` (Rust), `shaders/environment/` and `src/engine/render/core/environment/` (host).
- **Decode in Rust or TypeScript without Babylon, and without loading code at run time** (register K80): Radiance HDR
  (new and old RLE), OpenEXR (none, RLE, ZIP, ZIPS, PIZ if a decoder in the repository does it; half and float; no new
  dependency), the engine's cube formats today's readers take (`.env`, `.dds`: read `babylon/environmentRig.ts` for what
  is accepted). A file that cannot be read says so by name, once, and the scene draws as with none.
- **To a cube bilinearly** (R158: not the nearest texel), **prefiltered by GGX** with importance sampling and a mip chosen
  by the sample's solid angle, energy kept, outside the graph and spread over frames where a level is heavy; the
  sampling count and sizes are the tier's where today's tier has them. SH from the source on the CPU, clamped as
  Unreal's against a sun's few texels only if today's engine does; say what you found.
- **The studio room** (`studioRoom.ts`): the environment of a World with neither.
- A change of rotation or intensity changes the row alone, never the cube.
- **Oracles:** the SH against a numeric integral; the prefilter's WGSL evaluated by a CPU twin against a brute-force GGX
  integral on `environment3d`'s map; decode against known texels, and hostile files (truncated, huge sizes) refused.
- Deliver the function that says what binds at group 3's 13 and the row's fields; S3 owns the group, the coordinator
  wires. Host rows for `FrameSettings`' environment fields: `frame/environmentRows.ts` (yours).

### D15a — decals (Opus; about 5 days, est.). Branch `cm4/d15a-decals`

ADR 0785 section 6 and `babylon/dbufferDecals*.ts` as the design; `render/{decals,decalPacking}.ts` as the neutral rules.
`frame/decalRows.ts` writes S2's Decal table; `passes/decals/` draws the DBuffer over depth, normal and the receiver bit
(boxes drawn in the World's order with today's blends; the camera inside a box; mirrored and skewed boxes), resolves it to
the `rgba32uint` texel that group 3's binding 17 takes, and what of it later passes read. Culled per view, by fade and by
layers. No decal in view: no pass and the neutral texel. The chunk `lighting/decals.wgsl` is S3's: give the body for it
(the unpack and the mix) as a file of your own with a twin test, which the coordinator puts in. `fixtures/decals3d` is the
scene.

### F24 — the depth write-back (Sonnet; about 1.5 days, est.). Branch `cm4/f24-depth-writeback`

The survey's section 11 and the design's row F24: after the colour pass, the view's depth as the two targets later passes
and Babylon's side of the hybrid read (`babylon/sceneDepthRegistry.ts` says which depth and in what units). A module
`passes/depth_writeback.rs`, one shader, a test of the draw log and of the depth's conversion against a CPU twin for a
perspective and an orthographic camera, reversed or not as each target is today. If the survey is wrong about who reads
it once the core draws the whole frame, say so and build only what has a reader.

## Wave 1's briefs

Base for all three: the commit titled **"CM4: S3 merged, the wasm rebuilt, wave 1's briefs"** or a descendant. Read
`layouts.md` section 27 first, then your chunk, its packer and the head of `colour.wgsl`. Two more rules from S3's and D15a's
merges: a new pass or key range runs `src/engine/render/core/*.test.ts` whole; a test that waits for pipelines waits for
the result with a bound, never for a fixed number of frames.

**Shared files, by line:** `cannotDraw.ts` and `worldScan.ts`: each task takes out its own rows only (named below).
`passes/lighting/room.rs`: none of the three has a line. A pin of the draw log or of a text's digest that moves is listed
in the report with why. `DrawLog.test.ts` and the pinned colours of `colour_fragment.rs` change only for R159 (D9a).

**The contract between D9a and D9s:** `local_shadows::record_of(light_row) -> u32` (Rust, in `passes/local_shadows.rs`):
the light's record in `light_shadows` **plus one**, 0 with no map this frame. D9s writes it; the dispatcher has it before
`lighting::setup`. D9a puts it in `Light.shadow`. Until both are merged D9a writes 0 behind one named function and D9s
tests by a light record of its own; the coordinator joins them.

### D9a — the lights (Opus; about 5 days, est.). Branch `cm4/d9a-lights`

Yours: `shaders/lighting/lights.wgsl`, `passes/lighting/{lights,clusters}.rs`, `lights/{mod,list}.rs`.
1. **Every local light lights through the clusters** (R161). The stage's filter (`lights/mod.rs`, "What a view lists")
   leaves out shadowed, masked, cookie, IES and contact lights because Babylon's container cannot hold them.
   **With `frame_flags::CORE_FRAME` it takes every live, enabled point and spot light; without it the filter stays as it
   is,** since `babylon/clusteredLightCulling.ts` reads these lists in the hybrid frame. B9's vectors stay as they are for
   the hybrid; add cases for the core. Area lights stay out until D9b, which adds them here: leave the place.
   The host turns the stage on (`frame_flags::LIGHTS`) in the core frame when the World has a local light.
2. **The records:** a compact light record in `names::LIGHT_RECORDS` (position, range, colour, direction, cone, radius,
   layers, shadow, cookie, profile, contact: the last three 0 until their tasks), and the clusters: ranges, then
   references, all views', in `names::CLUSTERS`. Upload only what is used (the whole grid is 512 KB of ranges a view:
   pack a range in 32 bits, and leave out empty slices if it helps; say the bytes for `lights3d` and for an empty World,
   which must upload nothing). An entry the budget drops reaches the host's warnings by name, once. A steady frame
   with nothing moved writes nothing.
3. **The shader:** `cluster_lights`, `local_light`, `toward_light` for points and spots: glTF's falloff and cone as
   Babylon's (`survey-behaviour` section 2 (b); `manyLights/lightEval.ts` is the CPU twin), a range of 0 without end,
   `n_dot_l` clamped, nothing at a range's end. A view in a rectangle of a shared target finds its cluster by
   `lighting.rect`; orthographic views too.
4. **Suns:** up to four directional lights, the main one first (`worldSun`'s rule unchanged), the rest by brightness, each
   with its own map (`sun_shadow_of`). A fifth is said by name, once.
5. **Layers and shadow receiving:** a light passes over an instance whose layers its mask has not, whatever its kind;
   the ambient lights too. `LIT_RECEIVES_SHADOWS` clear: no light's shadow falls on the instance (it is written today and
   read by nothing: a fault of the present picture). Both before any texture read.
6. **R159 (look):** the ambient light moves from `ambient_light` (two lobes) to `ambient_irradiance`. Its default rig's
   too. The fixtures' READMEs that name the ambient light say the difference to expect against Babylon.
7. **`uniforms.uMycoMainLight*`** in a project's WGSL (`graphPlacement.ts`, `faultOfNames`): the core has the main light now,
   in `lighting.suns[0]`: write the names over as `shaderGraph/oldNames.ts` does others, in the colour pass; say what a depth
   or caster variant answers.
Take out of the scan: `localLights`, `extraDirectionalLights`, `lightLayers`.
**Oracles:** each light's term against `lightEval.ts`' formulas written again in the test; the whole fragment
(`colour_fragment.rs`) for a pixel with several lights equal to the sum over **all** lights that reach it, found by brute
force without clusters, over a few hundred pixels and views, near slice and tile borders, and with the camera inside a
light. Zero allocation in a steady frame, and in one where every light moves.

### D9s — the local lights' shadows (Opus; about 5 days, est.). Branch `cm4/d9s-local-shadows`

Yours: `shaders/lighting/local_shadows.wgsl`, `shaders/local_caster.wgsl`, `passes/local_shadows.rs` and its folder,
`light_shadows`' records, the two lines of `lighting::TEXTURES` for bindings 11 and 12, `casters/local.rs`, and
`render-plan/src/shadows/` where it plans local views. R162 is the ruling; R107 stands (Babylon's four taps on a cube of
distances are not the reference).
1. **One array a kind,** `depth32float`: spots a 2D array, points a cube array, a light's own layer or cube. C20's size
   classes and their fifteen names go: no `Light` asks for a size of its own, and group 3 has one binding a kind. All of
   a kind are at the tier's size; say what a row that asks for another gets, and that it is said. Watch the memory: say
   the bytes at each tier for 4, 16 and 64 lights, and what limits their number today (`shadowBudget.ts` drops the
   farthest; the plan's own rule).
2. **Point faces hold projected depth** like a spot's: C22's distances, its two constants, the half-float target, the
   depth beside it and the movers' `discard` go. A mover draws over the restored still depth by the depth test alone.
   Faces are laid out as WebGPU samples a cube (order, handedness, up vectors), proved by a CPU twin: for thousands of
   directions, the texel a cube lookup reads is the texel the face's matrix draws that direction to, borders included.
3. **Receiving:** the same PCF and PCSS for both kinds, filter and kernel by the light's softness and tier
   (`lights/lightRules.ts`), with `cascades.wgsl`'s kernels where they fit. Points: taps in the plane across the
   direction, so they cross face borders without a seam. No comparison outside a spot's cone or past the range.
4. **Bias in world units,** scaled by the texel's size at the receiver's distance and by the slope, `shadowBias` and
   `shadowNormalBias` as the user's scale on it, their defaults giving neither acne nor visible detachment. Unreal's rule
   is the model; write the formula and the defaults' meaning in the file's head. The cascades' bias (S9) is the owner's:
   not touched.
5. **The cache** (still casters kept a face, movers over a copy, settle frames) keeps working and is tested by the draw
   log as today; the plan's signature follows the new size rule.
6. **The harness:** `tools/render-core-frame/reference/scene.mjs` and what reads it (point encoding `"point"`) judge
   projected depth from now on; its tests with it.
Take out of the scan: `localShadows`. K49 (local maps by clusters) stays wave 2's.
**Oracles:** a CPU ray against `localshadows3d`'s boxes: a grid of receiver points is lit, shadowed or in the filter's
band as the ray says, for the spot and all six faces, at 1 m and near the range's end, at 256 and 2048 texels.

### LM — baked light (Opus; about 2.5 days, est.). Branch `cm4/lm-lightmaps`

Yours: `shaders/lighting/lightmap.wgsl`, `frame/{lightmapRows,lightRows}.ts`, and the lightmap parts of `kinds/tables.rs`.
1. **The decode:** `lightmap_irradiance`, from the two textures S3 bound (bindings 22 to 25, `p.lightmap`, the `LIT_*`
   bits): RGBD with its scale and the 2.2 power (the file's encoding, kept despite R131), the direction term
   (`lightmaps/{rgbd,directional}.ts`). It answers **in the place of** the irradiance before it; the ambient light's
   part is added after it in `colour.wgsl` today: read what Babylon's picture has for a lightmapped surface under an
   ambient light, and Unreal's rule for a stationary sky light, and say in the report whether the ambient light should be
   left out there (do not change `colour.wgsl`: propose the line). Level 0 alone; clamp to the rectangle so that a
   filtered read at its border takes nothing of a neighbour's chart, if the bake's padding does not already see to it.
2. **`LIT_LIGHTMAP_ALONE`,** the debug view that shows the lightmap alone: what Babylon's shows (`lightmapPlugin.ts`).
3. **`baked` lights** light nothing at run time while the World draws with lightmaps, and light before a bake and while
   dynamic GI runs (`babylon/lighting.ts:487` and `:963`): the row's flags on the host's side, so that the sun's choice,
   the clusters, the maps and the default rig all follow; the default rig stays off while such a Light is on in the
   World, as Babylon's `on` does.
4. **What is lightmapped but not a plain mesh:** clusters (K12: wave 2's, refused to draw by clusters today: check it
   falls back to its mesh and is lit), terrain (its heightmap UV and one rectangle: build it if the terrain kind takes the
   variant with little, else say what it needs), static blocks. An atlas still loading leaves the surface lit as without.
5. **R121's comparison** falls away (R166): its harness note with it.
Take out of the scan: `lightmaps`, and say by name what is still not lightmapped.
**Oracles:** the WGSL against `decodeRGBD` and `shadeDirectional` over the byte range; the whole fragment with a lightmap
equal to direct light plus baked irradiance times albedo; fixtures `lightmap3d` and `lightmapdir3d` traced through the null
device: which draws bind which atlas and rectangle.

## Wave 2's briefs, the two that need nothing of wave 1

Base: the merge titled **"Merge cm4/d13a-environment ..."** or a descendant. The wasm committed there is of the layout before
it (D13a moved `ABI_VERSION`): build it before any host test (`npm run build:render`), do not commit it.

### D11c — ambient occlusion and contact shadows (Opus; about 5 days, est.). Branch `cm4/d11c-occlusion`

Yours: a pass module each (`passes/` in render-core), `shaders/occlusion/`, `shaders/lighting/screen.wgsl`'s
`screen_occlusion`, `specular_occlusion` and `contact_shadow` (the other functions of that file have other owners), the
writer of the `AmbientOcclusion` records (host, a new file under `core/frame/`), and D11c's two lines of `room.rs`. R163 is the
ruling; the survey is `survey-behaviour` section 5 and `survey-core` section 4.
1. **Where:** after the decals' resolve, before the colour pass, a view at a time, into the layers `passes/lighting/screen.rs`
   numbers (`LightLayer::Occlusion`, `LightLayer::Contact`). `screen_light` is a texel a pixel and as deep as the frame's
   terms: you are the first to make it, so make it in a way the virtual map's masks, many lights, GI and planar can each
   add a layer later without knowing you; write the rule in `layouts.md` section 27. Move `PassKind::Ao` out of Post.
   They read the decals' **patched** normal, which then has its first reader (the graph stops culling that pass: say what
   the draw log shows).
2. **Occlusion: GTAO** (Jimenez and others 2016; Unreal's and XeGTAO's are the models): horizons in slices about the view
   direction, the cosine-weighted closed form, a thickness heuristic, a prefiltered depth chain, noise that turns by frame
   and pixel, a depth-aware spatial filter and a temporal one with rejection by reprojected depth. The tier's samples and
   the settings' radius and intensity mean what they mean today (`AO_SETTINGS`, `postEffects.ts:444`; the record's fields);
   say what intensity maps to, with 0 giving exactly 1. Resolution: at least half; a full-resolution upsample keeps thin
   things' edges. Radius in world units; far away it fades, never pops. A camera cut starts the history again, and the first
   frame after it is whole, only noisier.
3. **It darkens indirect light alone:** irradiance, ambient (R159) and, through `specular_occlusion`, radiance, the clear
   coat's too. Read `colour.wgsl` for where each is called; a line you need there is a line in your report. Several bounces:
   Jimenez's albedo-coloured lift if Unreal has it, with a word on why or why not.
4. **Contact shadows:** the march of `lights/contactShadowMarch.ts` as it is (`CONTACT_SHADOW_SHADER`,
   `packContactShadowView`), its text moved to a neutral place both read, or its copy proved equal by a test: never two
   sources that can drift. Four channels: the main sun first, then the nearest to the camera of the lights that ask,
   steady while the camera moves. **The contract with D9a** (it runs beside you and owns `lights.wgsl` and
   `passes/lighting/lights.rs`): `contact_shadows::channel_of(light_row) -> u32`, the channel **plus one**, 0 for none; D9a
   puts it in `Light.contact`. Until both are merged you test by a light record of your own. `Light.contact_shadow_length`
   is written 0 by the host today: your one granted line in `frame/lightRows.ts` (LM owns the rest of it).
5. **Views:** one in a rectangle of a shared target never reads across its edge; orthographic ones too; a view with no
   opaque surface, a target set of its own, a resize, and a tier change with both off (nothing made, nothing drawn, the
   layers −1). A blended surface takes neither, as today: say so in the shader's comment.
6. Take out of the scan: `ambientOcclusion`, `contactShadows`. Zero allocation in a steady frame.
**Oracles:** the WGSL run on the CPU (the way `render-shader/tests/environment_filter.rs` runs its functions) against a
ray-marched reference on analytic scenes: an open plane gives 1 everywhere (at grazing angles and far away too), a
right-angled crease the analytic value along its distance, a thin post no dark halo behind it; `contactShadowMarch.test.ts`'
cases through your copy. The passes, their targets, their history and their culling by the draw log on the null device. The
fixture is `occlusion3d`.

### SP1 — how the engine's own GPU modules run in the core (Opus; a spike, 1 day, est.). Branch `cm4/sp1-kernels`

The question the plan left open: virtual shadow maps, the distance field, many lights and global illumination are some 25,000
lines of neutral TypeScript (`src/engine/render/{vsm,distanceField,manyLights,gi}/`) that build WGSL and schedule it, tested
by CPU twins and used by the hybrid frame until the cut-over. The core has to run them in its own graph. **Measure, then
recommend; change nothing the engine uses.** The deliverable is `docs/plans/2026-12-core-frame-cm4-kernels.md`, at most 300
lines, and the proof of 4.
1. **What they are:** for every compute and draw of the four: buffers, sampled and storage textures (formats, dimensions),
   uniforms, workgroup counts and whether they are indirect, entry points, what is baked into the text by tier or size, what
   lives across frames, and which rows and views feed it. Against the core's limits: `PassSpec` (12 bindings, 8 storage
   buffers, 4 storage textures a stage, 16 steps), the graph (256 passes, 256 resources; volumes; indirect), the device's
   formats. Name each that does not fit.
2. **The ways,** each with its cost in days, what stays the single source of the text, what the worker needs (R153: no
   feature code in the worker beyond the core), what happens at the cut-over, and its risk: (a) Rust `PassSpec`s with the
   text moved to `native/render/shaders/` and the TypeScript reading those files; (b) the same with the text **generated** from
   the TypeScript at build time and held by a hash, as `abi.generated.ts` is the other way about; (c) host passes widened to
   textures, volumes and uniforms; (d) what you find better. The schedules (`mergeSchedule.ts`, `worldSchedule.ts`,
   `vsm/manage.ts`) are the harder half: say for each way who runs them, and what of them is per-frame work on the CPU.
3. **A recommendation** and the cut into tasks it gives: D8b2, D8b3, then D8c as distance field, many lights, and GI with
   its reflections: files, seams, order, days, which can run side by side, and which graph or device limits a seam has to raise
   first. The shadow-caster feed for the virtual maps (every kind the core draws, clusters by their cut, K78's lead: error
   measured against the page's texel) has its own paragraph.
4. **The proof:** the recommended way carried through for one real kernel of `vsm/` that has a texture or a uniform and an
   indirect dispatch or a persistent buffer, on the null device, its result or its text checked against the TypeScript's.
   Kept on your branch; not for merging unless it is clean.


### S4 — the runner's seam for the generated kernels (Opus; 3 days, est.). Branch `cm4/s4-kernels`

Base: the commit titled **"CM4: the kernels' ruling (R170) and S4's brief"** or a descendant. The findings are
[the spike's document](2026-12-core-frame-cm4-kernels.md): "Against the core's limits", "What S4 raises first" (all seven are
yours) and "The proof", whose code is on the local branch `cm4/sp1-kernels` (`git show cm4/sp1-kernels:<path>`): start from it,
keep what is clean. Yours: `graph/spec/`, `graph/declare.rs`, `gpu/bind.rs`, `render-device*`'s limits and formats, VSM's, many
lights' and GI's lines of `room.rs`, the generator and its output, and the layout's new rows.
1. **Limits:** `BINDINGS_MOST` 24; the storage buffers a stage read from the device (`Caps`), stated by a spec that needs more
   than 8, refused by name on a device with fewer (R171), in the wgpu, browser and null devices alike; `r8unorm` storage behind
   its capability.
2. **The chain:** an ordered list of specs in one graph pass and one encoder, each buffer declared once by its strongest use,
   each dispatch valid by WebGPU's rules for one usage scope (a dispatch is a scope: a buffer written by one and read as the
   next's dispatch size is legal across dispatches and illegal within one). All or nothing while any pipeline compiles. The
   null device judges it as a browser would: a wrong chain fails there.
3. **A run's first repetition, "new this frame"** for persistent resources (also after a device loss, a resize and an
   eviction), first contents written before the first use, linear between mips.
4. **The generator** over all four modules, for every text a tier or option makes: parts stored once, tables, sizes a tier,
   first contents, strides, everything renumbered into group 0. A Vitest test in `npm test` compares line by line and says which
   file and line differ and the command that writes them. `src/engine/` never imports the output. naga accepts every module
   composed: `froxelSunEntry` in `vsm/marking.ts` is legal WGSL that naga refuses; write it as a `for` (the only change to the
   engine's own text; its twin tests must pass, and Babylon's path compiles the same text: say so in the report).
   The modules must not swell the page's download for a game that uses none of them: say what the parts add to the wasm,
   compressed, and whether they belong beside it as a file loaded when a module is first asked for; do that if it is over 50 KB
   compressed and little work, else say what it takes.
5. **The layout:** the rows the spike found missing (a mesh's distance field, a built-in shape, an instance's mean colour and
   emission; terrain and HLOD's too), as revision 15 amended in place, nothing written yet: `layouts.md` with it, and the
   worker's protocol if it needs it. Hold them against what the feeds send today (`babylon/{distanceFieldFeed,giMaterialFeed,
   virtualShadowCasters}.ts`). D9s may change the shadow records at the same time: touch only what is new.
6. **Room:** the lines of `room.rs`, the pools' slots, `MAX_OWN` unchanged at six or more; the compile-time sums hold.
**Oracles:** on the null device, VSM's longest chain (marking to finish) as real generated specs in one pass, with two views, a
steady frame that allocates nothing and uploads only its parameters; each refusal seen; the generator's test seen failing for
a changed text, binding and size. No kernel's result can be seen here: say so.

## Wave 2's other briefs

Base: the commit titled **"CM4: the captures' seam and wave 2's other briefs"** or a descendant; "What holds for every task" and
the rules it names stand. Its wasm is committed: build your own to test, do not commit it. D9b, D13b, D12a and K49 run side by
side; what each may touch of a shared file is said below, and anything else there is a line in your report. The four colour
digests (`kind_hooks.rs`, `plain_mesh_pinned.rs`) move with every chunk: pin yours again with a word on why; the coordinator
pins the merge's. **The buffer `captures`** has one maker, `passes/lighting/captures.rs`: a task keeps its own kind's records and
gives them as its lane of `lighting::Given::captures` (the module's head says how).

### D9b — cookies, profiles, area lights (Opus; about 5 days, est.). Branch `cm4/d9b-light-shapes`

Yours: `shaders/lighting/{cookies,area}.wgsl`, a pass module for the light atlas, the host's new `frame/lightAtlasRows.ts` (the
`CookieRect` and `IesProfile` records), `frame/lightRows.ts` (area rows, `cookie`, `cookie_tiling`, `ies`), of
`passes/lighting/lights.rs` the lines of `record` for areas, cookies and profiles, of `lights/mod.rs` what clusters an area
light, D9b's row of `room.rs`. Today's behaviour is `survey-behaviour` section 2; the neutral code is
`render/lights/{cookies,cookieRows,cookieAtlas,cookieTexels,cookieCopy,ies,iesAtlas,areaShapes}.ts`.
1. **Area lights:** rectangle, disc and tube by linearly transformed cosines, diffuse and specular with LTC2's Fresnel terms;
   the tables are `babylon/ltc/areaLightsLTC.bin`'s, brought to a neutral place both read, in `lighting_luts` beside the BRDF
   table. A light behind the horizon, a surface it stands in, one-sided and two-sided as today's component says. No limit of
   16: they are in the clusters by their reach (R161); **what bounds an area light's reach** when its range is 0 is said in
   the shader's head. The oracle is `areaShapes.test.ts`' numeric integration, run against the WGSL on the CPU.
2. **Cookies:** directional, spot, point (octahedral) and rectangle area, tiled where today's are, with their border and
   mips, colour times alpha, on both lobes and never on the shadow. The atlas is a 2D array the graph makes and draws
   only what changed into; a light whose cookie does not fit says so by name and is drawn without it.
3. **Profiles (IES):** a spot light's, in the place of its cone. Spot alone, as today: a point light's is a public change.
4. A sun's cookie is the high half of `Sun.which.w` (its low half is the contact shadows' channel, `LightRecord::pair`);
   suns and local lights alike read `captures` by it.
5. Out of the scan: cookies, IES, area lights. Zero allocation in a steady frame. The fixture is `lightrig3d`.

### D13b — reflection probes and probe volumes (Opus; about 7 days, est.). Branch `cm4/d13b-probes`

Yours: `shaders/lighting/captures.wgsl`, a pass module for the captures, `lights/probe.rs` (R164: the hybrid's pick stays the
hybrid's), the host's `frame/probeRows.ts`, D13b's part of the captures' row of `room.rs`. Survey: `survey-behaviour` section 4.
Reuse D13a's filter (`passes/environment`): one GGX prefilter for every cube.
1. **Reflection probes:** baked ones (`.env` files, D13a's decoder) and live ones (`everyFrame` in turns, one a frame; on
   load; asked for), in one cube array. A live capture draws the World through the core's own passes, six views, lit by the
   environment and without the probes themselves, then filtered by GGX over frames, the old picture kept until the new is
   whole. Say what a face costs in passes and what a frame may spend.
2. **Chosen a pixel** (R164), from the clusters or by a loop over the few that reach: say which, from the counts a World
   has, and what it costs. Box projection with the probe's rotation, `blendDistance` as a continuous weight, overlapping
   boxes sorted smallest first as Unreal's are, what is left goes to the environment, never a seam. Diffuse blends too.
3. **Probe volumes:** L1 harmonics as today's `probeVolume/` packs them, in one 3D texture, up to 4, smallest first, and the
   darkening of the specular where GI's gather is absent.
4. **The Environment's intensity:** Babylon multiplies probes by it. A capture already holds the light at the intensity it
   was taken with: say which is right, and follow Unreal.
5. **Q41:** a capture never happens before the World's lightmaps, textures and environment are there; prove it by order.
6. A probe moved, resized, switched off, deleted; a resolution change by tier; a device loss (captured again); floating
   origin; two cameras. Out of the scan: `reflectionProbes`, probe volumes. The fixture is `probes3d`.

### D12a — volumetric fog (Opus; about 7 days, est.). Branch `cm4/d12a-froxels`

Yours: a pass module, `shaders/fog/`, `shaders/lighting/volumes.wgsl`, `passes/lighting/volumes.rs`, `lights/{fog,volumes}.rs`,
the host's `frame/fogRows.ts` (**every** fog field of `FrameSettings`, height and distance fog included, and the `FogVolume`
table: D12b reads what you write), D12a's row of `room.rs`. Survey: `survey-behaviour` section 6; the neutral text is
`src/engine/render/fog/` (S0) and `render/{volumetricGrid,fogVolumes,indoorFog}.ts`.
1. **True volumes** (3D storage textures), the grid and slices of today's tiers; a grid a view; media (height fog, volumes, the
   spheres), light, history with its clamp and rejection at a cut, the walk by compute. The World's fog graphs: named as not
   drawn unless they compose as they are.
2. **Light in it:** the sun with the cascades, **every** local light of the cluster with its shadow (Babylon's cast none: a
   fault, R107), through the same functions the colour pass calls (`lights.wgsl`, `local_shadows.wgsl`), so a light has one
   definition. If group 3 has to be seen by compute, that is yours to open, and to say what it does to a stage's counts at
   WebGPU's floor. The ambient part from the environment's harmonics.
3. **`froxel_fog`** for blended surfaces, and a function D12b's one fog pass will call over opaque ones (R165). Until D12b
   there is no opaque fog: say so in the scan's words.
4. Oracles: a uniform medium with one sun against the closed form at several depths; `testdata/lights/fog.vectors.ts`;
   `volumetricGrid.test.ts`' cases. A steady frame allocates nothing. The fixture is `volumetric3d`.

### K49 with K12 — clusters under local lights and lightmaps (Opus; about 3 days, est.). Branch `cm4/k49-clusters`

Yours: `clusters/**`, `casters/**`, `kinds/{clusters*,cluster_shadow_cull.rs}`, the cluster shaders. The rows are K49 and K12 of
[the review findings](2026-12-core-frame-cm3-review-findings.md).
1. **Clusters cast into spot and point maps,** cut by the map's own texel at the caster's distance (each face its own view),
   culled by the face; the plain mesh stays where a map has no room. The caches of `passes/local_shadows.rs` keep their
   meaning: a change of a cluster's cut or pages that alters a map's picture makes it drawn again, and a camera's movement
   alone does not. That file is D9s's and finished: lines you need there are granted if they are calls of yours.
2. **The error is read against the texel** for cascades too, times the tier's LOD bias; K78's lead (casters off by up to 2
   texels) in mind: say what each tier gives in texels.
3. **HLOD proxies' texel rule** applies to clusters wherever it applies to plain casters.
4. **K12:** a lightmapped drawable with a cluster mesh is drawn by clusters with its lightmap: atlas, rectangle, second UVs,
   `LIT_LIGHTMAP_POINT`; the resolve's derivatives are those of the second UVs, not the first's.
5. Oracles: the cut against a brute-force cut a face; the null device's draw log for `clustershadows3d` and `localshadows3d`;
   zero allocation.

## The kernel modules' briefs

Base: the commit titled **"CM4: the briefs of the virtual maps' pages, the distance field and the kernels' texts"** or a
descendant; "What holds for every task" stands. All three build on seam S4: `render-core/src/kernels/mod.rs`' head,
`graph/spec/{mod,chain}.rs`, `layouts.md` section 28, and [the spike's findings](2026-12-core-frame-cm4-kernels.md) (its numbers
are what each kernel binds, runs and keeps). **The kernels' text is generated from the TypeScript and not edited here;** a fault
found in it is fixed in the TypeScript, its twin tests with it, and generated again: say so, Babylon's frame draws with it too.
The schedules are ported to Rust by hand and held by vectors the TypeScript's own tests give (`native/render/testdata/`, in the
manner of `testdata/lights`). D8b2, D8c1 and KT run side by side; `kernels/` is KT's alone, `passes/lighting/room.rs` each its
own line.

### D8b2 — the virtual shadow maps' pages (Opus; 4 days, est.). Branch `cm4/d8b2-vsm-pages`

Yours: the new folder `passes/virtual_shadows/`, the host's `frame/virtualShadowRows.ts` (the record `VirtualShadows` of
`FrameSettings`, from the tier and the World as `lights/virtualShadowRules.ts` and `vsm/rules.ts` read them today), its line of
`room.rs`. Today's schedule is `vsm/{shadows,maps,locals,pressure,casters,pool}.ts`, driven by `babylon/virtualShadowTask.ts`.
1. **The CPU's half in Rust:** the sun's levels with their bases and depth range (`maps.ts`), local lights' slots
   (`locals.ts`), the level bias under pool pressure from the counters read back (`pressure.ts`), the map rows, light rows and
   view rows. Held by vectors, each rule seen failing for a wrong answer.
2. **Three chains:** marking (from the depth the geometry pass left, the froxels' columns too when D12a's grid is there: one
   name, absent is absent), pages (frame entries to finish), and what the raster needs after. The parameters' slots: 0 the
   frame's, `1 + view` a view's; up to four views. A pool or table that is new, lost with the device or made again for
   another tier starts from its first contents, and every cached page with it.
3. **The page raster is D8b3's.** Until it lands **no light may be shadowed by a page nothing drew**: the lights keep their
   cascades and local maps, no mask is made, and the scan still says virtual shadow maps are not drawn; the pages run only
   where a test asks for the record. State the seam D8b3 takes over: which buffers, which pass order, what a dirty caster is.
4. **What moves a page:** the camera, the sun, a light (moved, resized, off, deleted), a floating-origin shift, a camera cut,
   a resolution change. Each has a test on the schedule: which entries stay, which go.
5. A GPU without what the texts need draws without the maps and says so by name (R171).
6. K78's lead: a page's texel is half to one footprint, clusters cut to one. Not solved here; keep a level's texel where D8b3 can
   ask for it, by page.
**Oracles:** the vectors; the null device's log for one and four views, steady and moving; a steady frame that allocates nothing
and uploads its parameters alone; the counters' path from the buffer to the bias. A kernel's result cannot be seen here: say which
picture on the laptop will show it once D8b3 lands, and what counters it must print.

### D8c1 — the distance field (Opus; 5 days, est.). Branch `cm4/d8c1-distance-field`

Yours: the new folder `passes/distance_field/`, the host's `frame/distanceFieldRows.ts` (table 33 `FieldInstance`, `Mesh.field_shape`,
the record `MeshField` and its voxels, `FrameSettings`' part of the rules), its line of `room.rs`. Today's code is
`distanceField/{merge,mergeSchedule,atlas,instances,shapes,mergeRules}.ts`, fed by `babylon/distanceFieldFeed.ts`.
1. **When there is a field:** as `giRules` and `mergeRules` say, for global illumination and for many lights. Until D8c2 or
   D8c3 reads it, it is made where a test asks alone: a World pays nothing for what nothing reads.
2. **The schedule in Rust,** held by vectors: the clipmaps' scroll, changed boxes, moving instances, the bricks' queue and its
   budget, each instance against the bricks. Its cost grows with instances times bricks: say it for 1,000 and 20,000 instances
   in counts of tests, and use the scene's own bounds where they save the walk. Two clipmaps never share a stale brick after a
   floating-origin shift, a cut, a device loss.
3. **The atlas:** which fields are resident, eviction, the uploads a frame and their budget, pages made as they fill (up to 8),
   the page that does not exist yet as the one-voxel texture. A mesh whose field is not there is left out and counted, and the
   merge takes it when it comes.
4. **Instances:** meshes with a baked field (streamed files included), built-in shapes, terrain heights, HLOD proxies in place
   of what they stand for (never both), instances' mean colour and emission for D8c3, static blocks; skinned meshes and crowds
   as today. Rows are written when they change alone.
5. A GPU without `texture-formats-tier1` has no field and says so by name (R171).
6. **The trace's functions** as a chunk D8c2, D8c3 and a debug view will read: from the generated text, not a copy.
**Oracles:** the vectors; the merge kernel in the test evaluator if it can run it, against `mergeRules.ts`' distance in a small
scene (else say why not); the null device's log; zero allocation and no dispatch in a still frame (today's 288 bytes). The
fixture is `gi3d` (K90 stands open against it).

### KT — the kernels' texts beside the page (Sonnet; 1 day, est.). Branch `cm4/kt-kernel-texts`

Yours: `render-core/src/kernels/` with its generator and test, `native/render/build.mjs`, and the host's loading of the file. The
four modules' texts are about 400 KB, 79 KB compressed, and a kind that names a constant links them all into the wasm of every
game. They become files beside the wasm, one a module, loaded when a World first asks for the module (its record or its table),
handed to the core once, by the page and by the worker alike; exported games and the editor ship them; the hash check covers
them. Until a text is there the module is as a pipeline that still compiles: its passes are left out whole, nothing waits. A file
that does not load is said by name, and the module is off. The null device and `cargo test` keep reading the texts from the
source. D8b2 and D8c1 name `Kernel` constants while you work: their interface (`Kernel`, `spec`, `Tier`, `Buffer`) does not
change. **Oracles:** the wasm's size with a module named, before and after; a frame before, during and after the load; a refused
load; a device loss after it.

## The two that show the air and the mirrors

Base: the commit titled **"CM4: the briefs of the sky with its fog, and of the planar mirrors"** or a descendant; "What holds for
every task" stands. They run side by side.

### D12b — the sky, the clouds and the fog over surfaces (Opus; 7 days, est.). Branch `cm4/d12b-air`

Yours: pass modules `passes/sky/` and `passes/fog/` (the pass over opaque surfaces), `shaders/sky/`, `shaders/lighting/fog.wgsl`, new
files of `shaders/fog/` (D12a's are finished: a line there is granted for K95), `passes/froxels/` for K95 alone, the host's
`frame/skyRows.ts` (the records `SkyValues` and `CloudValues`, the skybox), your lines of `room.rs`. Survey: `survey-behaviour`
section 7; the neutral text is `render/sky/`, `render/clouds/`, `render/fog/analyticFog.ts`, `src/engine/sky/skyMath.ts`; what D12a left
for you is in the log ("CM4 D12a merged").
1. **One fog pass over opaque surfaces and the sky** (R165), after the colour pass and whatever reflections it has, before the
   tone map: distance fog, height fog, volumes, then the froxels in front of them, from the depth. The analytic parts begin at
   `froxel_end()`, so no metre of air is counted twice or not at all; prove it with a uniform medium across the seam at
   several depths, against the closed form. Distance fog on the curve today's component has. A blended surface fogs itself by the
   same functions (`fog.wgsl`, `froxel_fog`): one definition.
2. **The light in the analytic fog** is the core's own (suns, ambient, harmonics), under `fog_flags::LIT`; the indoor share as
   D12a applies it. The height integral of a ray that crosses below the base is exact (survey, fault 2): give the closed form
   in two pieces, and test it by numbers.
3. **The skybox:** the environment's image behind the World at the blur, rotation and strength the component says, the camera's
   background where it is not shown; in linear light, through the same exposure as surfaces; in render textures and a probe's
   face too (there: what D13b says stands behind the World in a picture; a face that holds the sky does not show it twice).
4. **The procedural sky,** Unreal's shape (Hillaire 2020) where today's tables have it: tables, the sun's disc (in no capture that
   also lights by the sun), the bake into the environment's cube through D13a's filter, a face at a time, as `SkyBakeScheduler`
   times it; ground and night as today. **A sky and its clouds seen by a cascade-lit World:** their light on surfaces is the
   sun light's own, not a second one.
5. **The clouds:** march at half size, history by the reprojection of the cloud's own depth, not the far plane's; rejection at a
   cut; the shadow map on surfaces and in the fog (`cloudShadow` in the sun's own function, so both read one definition).
6. **K95** (more light samples in a froxel whose history is missing), and D12a's asks: `pass_name::VOLUMETRIC_FOG` 94 and a named field
   for the fog's tier, as revision 15 amended.
7. A view's cost by tier: passes, texture reads a pixel, memory. A steady frame allocates nothing; a World without any of it
   has none of the passes. Out of the scan: `sky`, `skybox`, `fog`, clouds. Fixtures: `fog3d`, `volumetric3d`, `sky3d`; the last with
   the night and the sky under fog as stations if it has none.

### D13c — planar reflections (Opus; 3 days, est.). Branch `cm4/d13c-planar`

Yours: `passes/planar/`, the planar functions of `shaders/lighting/screen.wgsl`, planar's lane of the captures (R-seam:
`passes/lighting/captures.rs` packs it), the host's `frame/planarRows.ts`, your line of `room.rs`. Survey: section 4; today's code is
`babylon/planarReflections.ts`, `planarReceiver.ts`. A probe's face (`passes/captures`, `scene.rs`' `is_face`) shows how a picture of
the World is drawn by the core's own passes.
1. The mirrored view: reflected camera, oblique near plane at the mirror (with reversed or plain depth as the core has it: state
   which and test points on both sides), its winding, culling, LOD by the mirrored camera, the resolution share of the tier.
2. **What a mirror holds:** the lit World without the mirrors themselves; its shadows, local lights and probes as the main
   view's; analytic fog by the length of the bent path once D12b is there (say the line).
3. **What reads it:** surfaces within the plane's thickness and extent, faded at the edges, by roughness from a filtered chain,
   offset by the normal as today; where it has no answer, probes and then the environment. Which of several mirrors wins a
   pixel, and that a surface never reads the mirror of the frame before unless the tier says so.
4. Several mirrors and cameras: a budget a frame, in turn, the one most seen first; off, moved, resized, deleted; device loss;
   floating origin. Zero allocation. Out of the scan: `planarReflections`. The fixture is `planar3d`.
**Oracles:** the oblique matrix against a brute-force clip of points; the null device's log; a corner where the reflected ray's
texel is known by hand.

## The virtual maps' picture

Base: the commit titled **"CM4: the briefs of the virtual maps' raster and masks"** or a descendant; "What holds for every task"
stands. D8b3 is cut in two that can run side by side: **D8b3a** draws the pages, **D8b3b** reads them. The pages' schedule stands
(D8b2: `passes/virtual_shadows/mod.rs`' head says the seam; `layouts.md` section 28; the log's "CM4 D8b2 merged"). In `mod.rs` each
adds its chain or pass at the place the head names and nothing else. **No light reads a page until both are in:** the host's
record stays unregistered (`frame/parts.ts`) and the scan unchanged; the coordinator turns both when the second merges. A fault
in a generated kernel's text is fixed in the TypeScript, its twin tests with it, and generated again: say so.

### D8b3a — the casters and the page raster (Opus; 4 days, est.). Branch `cm4/d8b3a-page-raster`

Yours: `passes/virtual_shadows/{casters,raster}.rs` and what they need beside them, `shaders/caster.wgsl` and the paged forms of the
kinds' caster chunks, `passes/caster_draws.rs`, the host's lines for what a caster row lacks (say which), your line of `room.rs`.
Today's code: `vsm/{raster,casters,clusterPairs}.ts`, `babylon/virtualShadowCasters.ts` (its head is the list of rules).
1. **The caster table** (`rows::Casters`: `vsm.casters`, `vsm.bins`, `vsm.mover_ids`, `vsm.dirty`) from the core's own instances and
   batches, never a second feed from the host: what the cascades' casters stage counts as a caster is a caster here. A row is
   written when what it holds changed; a steady frame writes none and allocates nothing. Rows move with a floating-origin shift
   and nothing is drawn again for it. Too many rows or bins is said once, and what is left out is counted.
2. **Still and moving** by today's rule (`lights/casterMotion.ts`: the settle frames double after a second move): a still caster
   that came, went or changed draws its pages again where it was and where it is; a mover composes. An instance moves alone,
   never its whole batch. The world's caster bounds give the sun's depth range.
3. **The raster:** two render passes a frame (R112), one a pool: clear the pages of `RENDER`, the still casters; copy the pages of
   `COMPOSE`, the movers. Quads by `vsm.quad_args`, casters by `vsm.draw_args`, everything indirect. A page's triangles stay in the
   page: the fragment's discard, or clip distances where the device has them; today's reasons are in `raster.ts`' head.
4. **Every caster kind the core draws:** plain, cutout (hashed too), crossfading, skinned, morphed, crowds, blocks, HLOD proxies (the
   levels of `sunLevelForTexel` alone), terrain, clusters, impostors as the cascades have them, material graphs whose vertices
   move or whose alpha is their own. Here the core needs no "Babylon path" of scratch pages: a graph's caster is a paged
   pipeline like any other. Kernel-culled kinds feed pairs by their own cull; say for each kind which way it goes, and what is
   left out by name.
5. **Clusters and K78:** a cluster's cut is held to its **page's texel** (`item.MAP` gives the row, its `TEXEL` the size) in light
   space, as K49 did for local maps, not to a pixel's footprint. A test: no pair of a page stands off by more than a texel.
6. Bias: slope and constant as the cascades' casters stage has them only where the receiver does not already carry it
   (`project.ts` moves the receiver); one place, and say which.
7. **Pressure:** pairs past the tier's room, pages past the frame's, a pool that is full: what is drawn then, and that no page is
   ever read that was cleared and not filled.
**Oracles:** which pairs a small World has, by brute force over casters and pages; the null device's log for one and four views,
steady, one mover, one still caster moved, a cut, a lost device; every pipeline's text through naga; zero allocation. The
fixtures the laptop will show it with (`shadows3d`, `localshadows3d`, `clusters3d`, `terrain3d`, a cutout and a crowd) and the counters it prints.

### D8b3b — the masks and what reads the pages (Opus; 4 days, est.). Branch `cm4/d8b3b-vsm-masks`

Yours: `passes/virtual_shadows/{masks,receivers}.rs`, `virtual_shadow` in `shaders/lighting/screen.wgsl` and a chunk of its own for the
forward lookups, the fog's use of them (`passes/froxels`: the sun and local lights of a froxel), the lines of `passes/lighting/` that say
where a light's shadow is, `passes/shadows.rs` and the local maps' stage where a light's own map is no longer drawn, the host's
`frame/virtualShadowRows.ts` and the tests of the scan, your line of `room.rs`. Today's code: `vsm/{project,receiver}.ts`,
`babylon/{virtualShadowMaterial,contactShadowMaterial}.ts`, `lights/virtualShadowRules.ts`.
1. **Bounds, then the masks** (`PROJECT`): a view at a time in one pass, the sun and up to sixteen local lights, hard (3 × 3) and soft
   (rays), by the tier.
2. **The colour pass reads them at no new texture:** it stands at WebGPU's 16 a stage. The sun's mask and the sixteen lights' four
   bits go into layers of `screen_light` (rgba16f: two lights a channel, two layers), or say what is better. A pixel's light
   finds its slot as `lights.wgsl` walks lights; a light with no slot in this view lights as today's does.
3. **What has no mask reads the pages itself:** blended surfaces, transmission, water, hair, particles that take shadows, the fog's
   froxels, a probe's face, a mirror. The pools may stand in the cascades' and the local maps' places of the group (a 2D-array
   view of one layer): no binding more. The walk to coarser levels always ends: the coarse pages are resident.
4. **A light has one shadow.** With the maps on: no cascades, no local maps, for lights the pages serve; the memory of both goes.
   Which lights keep their own (more than the maps' rows, a light on `shadowQuality` the pages do not have), by today's rules and
   Unreal's; no frame, the first ones included, in which a light has none or two: while the maps' pipelines compile the light
   keeps what it had, by name.
5. **Whose pages a picture reads:** the sun's levels are centred on the first view, which must be the camera the World is shown
   by, not a probe's face or a mirror that is drawn before it (D8b2 leaves faces out; D13c brings mirrors). A face and a mirror
   mark nothing, and read what is resident with the coarse levels behind it: say what Unreal does and what that costs in the
   picture. K91 closes with it.
6. Contact shadows and a cloud's shadow multiply as they do now. The leak at a page's edge, at a level's edge and at a point
   light's face seam has a test each in the functions' twin (`rules.ts`) or the evaluator.
7. Out of the scan with the coordinator's switch: `virtualShadows`. A device that lacks what a kernel needs keeps cascades (R171).
**Oracles:** the twins; which shadow each light of a mixed World reads, for every kind of draw; the null device's log; the
textures and storage buffers a stage at WebGPU's floor; zero allocation; the memory saved by tier. Until D8b3a merges, a test
makes the pools (`tests/kinds_virtual_shadows.rs`' `Stand` does).

## Many lights, and what the raster's merge adds to the masks

Base for both: the commit titled **"CM4 D8c1 merged: the global distance field"** or a descendant. They run side by side.

**For D8b3b, from D8b3a's merge** (the log's "CM4 D8b3a merged"; `passes/virtual_shadows/mod.rs`' head is current):
- The pages are drawn whenever the host's record is there; your tests can use them instead of a stand-in pool. The depth pools are
  `depth32float`, whole; a page that was cleared and not filled has no `VALID`, and the walk must go on to the coarser level.
- `VirtualShadows::passes_wanted` counts the pages and the raster; your views' passes are the entry `views(0, 1, ...)` of
  `lighting/room.rs`' `TO_COME`: take it out and count your own.
- `screen_light`'s first maker decides its place: one declared after `ContactShadows` refuses the frame. State the order you use
  and hold it with a test for one and for four views, with and without occlusion and contact shadows.
- Terrain details (grass cards and scattered meshes) cast in no page: with the maps on they would lose the sun shadow they have
  in the cascades. Say what Unreal does and what you do; none may be lost without a name.
- The host's record stays unregistered in your branch but for your tests. Hand over the lines that turn it on (`frame/parts.ts`,
  the scan's row) as a patch, and what must be true on the laptop first.
- **K78 is a gate on the laptop:** `clusters3d`'s ridge has the same shadow with virtual maps as with cascades, and as the same ridge
  imported without clusters. Babylon's kept pages hold the coarse clusters of the first frames; hold with a test that a page of
  ours that was drawn before its finer clusters came is read again only as drawn after (`COARSE`), through your masks too.
- K108 (a terrain sculpted in the frame the origin moves) is yours if it takes less than half a day.

### D8c2 — many lights (Opus; 4 days, est.). Branch `cm4/d8c2-many-lights`

Yours: a new folder `passes/many_lights/`, `many_lights` in `shaders/lighting/screen.wgsl` and the lines of `lights.wgsl` that leave a
light to it, the fog's use of its volume (`passes/froxels`), the host's `frame/manyLightRows.ts` with its test, your line of
`room.rs`, the scan's tests. **Not yours:** `virtual_shadow` in `screen.wgsl` and `passes/virtual_shadows/` (D8b3b, at the same time).
Today's code: `manyLights/` (its README is `index.ts`' head; the kernels' text is generated from it, seam S4),
`lights/manyLightRules.ts`, `babylon/{manyLightsTask,manyLightsFeed,manyLightsMaterial,manyLightsFroxel}.ts`. The survey of its passes,
buffers and histories: `2026-12-core-frame-cm4-kernels.md`, "Many lights".
1. **The light table** from the core's own light rows, never a second feed: `lights/manyLightRules.ts` says which lights it holds;
   cookies and profiles come from D9b's atlas, area lights from its tables. A row is written when it changed. A light the
   table holds is lit by the pass **or** by the colour pass's own loop, never by both, never by neither: also while the
   kernels compile, in the first frames, after a cut, and in a view the pass does not light (a face, a mirror, a view into
   a texture). By name, with a test a case.
2. **The kernels as chains of one pass a view** (`crate::kernels::lights`): depth chain, grid, sampling, screen trace, field trace,
   shading, denoise. Their schedule and histories ported and held by vectors. Histories follow a view, not a slot: a view that
   leaves, a resize, a cut, an origin shift, a device loss each have a test. Up to four views.
3. **What it reads:** the distance field through D8c1's record and `trace.rs`; the virtual maps' rows for a light that has one
   (`ManyLightsVirtualMaps`): a named function that answers "none" until D8b3b is in, and the coordinator joins them. Without
   the field (R171) rays go through the screen alone, as today.
4. **What reads it:** opaque surfaces take its two textures through `screen_light` or bindings the group already has (it stands at
   16 textures a stage: say what you use); a lobe the pass does not shade takes the light in the loop times the pass's
   ratio; blended surfaces and the fog take the froxel volume.
5. **K107 is this task's gate:** the speckle on the walls that does not average out. Its fix lands in the shared kernels before your
   base or is merged into it: read its log entry, keep its test, and carry over whatever it says the schedule must do.
6. **Exposure and range:** the passes' inputs are in the core's units (pre-exposed or not: say which) with a test of one light's value.
7. Off by tier, a device without 11 storage buffers a stage (R171): the loop lights everything, said by name. A World whose tier
   has it off pays nothing. Out of the scan with the coordinator's switch: `manyLights`.
**Oracles:** the vectors; which light is lit by what for every kind of draw in a mixed World; the null device's log for one and
four views, steady and moving; zero allocation; every text through naga and handed over for the Tint pass. The fixture is
`gi3d` with its Environment at intensity 1, and a room of 64 lights (make `manylights3d` for the harness: a wall lit by many small
lights, a ball with a clear coat, a glass sheet, fog); the counters it must print on the laptop.

## Global illumination, and what the pages and terrain still lack

Base for all three: the commit titled **"CM4: the briefs of global illumination, the pages' grass and the last names"** or a
descendant; "What holds for every task" stands. They run side by side. Two things every task has met since the last briefs:
- **A kernel's text may not be there yet** (KT): in a browser `Kernel.text` and `Program.text` are markers until their file is
  loaded. A chain through `PassSpec` waits by itself. Anything that composes its own WGSL reads through `kernels::texts::read`
  and holds its passes back until `texts::there` (register, K121). `cargo test -p render-core --features kernel-texts-beside
  --test kernel_texts_beside` builds the core so: add a case for every composed text you add.
- **The colour pass's digests** (`render-shader/tests/{kind_hooks,plain_mesh_pinned}.rs`) are retaken by the coordinator at the merge; say
  which of yours changed and why.

### D8c3 — global illumination and its reflections (Opus; 5 days, est.). Branch `cm4/d8c3-global-illumination`

Yours: a new folder `passes/global_illumination/`, `screen_irradiance` and `screen_radiance` in `shaders/lighting/screen.wgsl`, the host's
`frame/globalIlluminationRows.ts` with its test, the entry left in `lighting/room.rs`' `TO_COME`, the fog's ambient light where
Babylon takes GI's (`passes/froxels`, one chunk), the scan's tests, `samples/rendertests` and `tools/render-core-frame` for `gi3d`.
**Not yours:** `passes/many_lights/`, `passes/virtual_shadows/`, `passes/kinds/terrain*`. Today's code: `gi/` (`index.ts`' head is its
README), `babylon/{giWorldTask,giTask,giMaterialFeed,giMaterial}.ts`. Model for the shape: `passes/many_lights/`, D8c2's.
1. **The world:** probe clipmaps, their rotation, rays through D8c1's field (`trace.rs`), voxel light, the lights that reach them.
   `worldSchedule.ts` and what of `viewPass.ts` and `create.ts` is a schedule goes to Rust, held by vectors. Inputs are the core's own:
   light rows (`TIER_FLAGS.GLOBAL_ILLUMINATION` in the host's `prepare`, or `baked` lights stay out), the environment's
   harmonics and cube, the field's instances with their mean colour and emission (textures' means: `gi/textureMeans.ts`).
2. **The views:** screen probes, gather, its history, the reflections' rays, resolve and denoise, the colour history of the frame
   before, for up to four views; each view at its own tier level (`giRules.ts`). Histories follow a view, not a slot: a view that
   leaves, a resize, a cut, an origin shift and a device loss each have a test.
3. **What reads it:** `screen_irradiance` takes the place of the ambient's diffuse light and `screen_radiance` of the environment's and the
   probes' mirror light, as the function's `otherwise` says, by opaque surfaces, clusters, crowds and terrain alike; blended
   surfaces, faces, mirrors and views without the pass keep `otherwise`. Nothing is lit twice: lightmapped surfaces, probe
   volumes, planar mirrors, ambient occlusion (which of them still darkens GI, as Unreal does) each have a test by name.
   The group stands near 16 textures a stage: say what you use, and use `screen_light`'s layers where they fit.
4. **Gates the owner set.** They look at the ball in `gi3d` and its surroundings before this counts as done:
   **K105** (dark patches where a near edge has a far surface behind it), **K114** (flicker with the camera still) and **K106** (GI that does
   not come back after a setting changes: the module made again over a field that has run must ask it for every brick,
   `remergeField`). The fixes are in the shared kernels; read the three rows and keep what each asks of the schedule:
   `gi.state` is a texture a view kept one frame (bindings 229 to 231), a probe's state is 10 words (`probeMapWords`), the alphas
   of the gather's and the resolve's textures carry what `gatherHistory.ts` says.
5. **K90:** the Environment's intensity scales the environment alone. GI is never multiplied by it. `gi3d` gets one above 0 so that
   both renderers can be held against each other.
6. **Units:** pre-exposed or not, a test of one surface's value through the whole chain, and of a light's.
7. Off by tier, or on a device with fewer storage buffers a stage than the kernels ask for (R171): everything as without it, said
   by name once. A World whose tier has it off pays nothing; the field's merge runs when GI or many lights reads it.
8. **Denoisers:** K107's clamp (`manyLights/`) and K114's (`gi/gatherHistory.ts`) are one form in two folders. If they can be one file of a
   neutral `render/denoise/` with the generated text unchanged, do it as your last commit; else say why not.
Out of the scan with the coordinator's switch: `globalIllumination`, `tracedReflections`.
**Oracles:** the vectors; the null device's log for one and four views, steady and moving; zero allocation and no upload in a still
frame; which surface takes what, for every kind in a mixed World; the kernels in the test evaluator where it runs them; all texts
through naga and handed over for the Tint pass. For the laptop: `gi3d` on the tiers `GIGather` and `EveryLight`, `flicker.mjs` with and
without `--frame babylon`, the views `gi-still`, `gi-still-high`, `gi-turn` on the core; say what each must show.

### VP — grass in the shadow pages, and many lights' rays through them (Opus; 4 days, est.). Branch `cm4/vp-grass-and-rays`

Yours: `passes/virtual_shadows/`, `passes/many_lights/`, `passes/kinds/terrain_details*`, `shaders/kinds/` for those casters, `shaders/fog/scatter.wgsl` where it
asks for a shadow. **Not yours:** `passes/global_illumination/`, `passes/distance_field/`, `shaders/lighting/screen.wgsl` beyond `many_lights`.
1. **K119: grass cards and scattered meshes cast into the pages,** first, in a commit of its own. Their instances are written on the GPU:
   their shadow cull makes pairs (instance, page) itself, as crowds and clusters do (`virtual_shadows/{raster,clusters}.rs` show both).
   Unreal's rules: what sways is a mover, drawn each frame over the kept pages; beyond the distance where its sway shows no
   more, it stays still and its pages are kept (`r.Shadow.Virtual.Cache.…` WPO distance); look up what Unreal does for
   grass and follow it, and say what it costs in pages and pairs on a field of 100,000 blades. The tier's own cut for grass
   shadows holds in both kinds of map. The core's error about it goes.
2. **K120: many lights trace through the pages.** `many_lights/table.rs` `virtual_map` answers a light's map rows when D8b3b serves it; the
   kernels with the pages as a source (`manyLights/vsmSource.ts`) run where the device has the buffers they ask for, else as today. The samples ask for
   the pages they read (as Unreal's MegaLights marks them), so pages nobody reads are not drawn; a sampled light that loses its
   own full-rate mask says what still needs one (blended surfaces, lobes, the fog's volume). The old shadow maps of sampled
   lights are no longer drawn while every reader has another way, and are there again in the same frame when one has not:
   never a frame with the light unshadowed or doubly shadowed, by a test of each change (pool full, kernel still compiling,
   many lights off, light leaves the table, view joins).
3. **K108** if it costs less than half a day.
**Oracles:** the null device's log, one and four views, steady and moving; zero allocation; still frames draw no page; a caster on
both paths gives the same set of (instance, page) pairs as a brute-force cut on the CPU. For the laptop: `terrain3d`, `manylights3d`,
`clustershadows3d`, `volumetric3d`; what each must show and which counters it must print.

### N — the main light's names, and lightmaps on terrain (Sonnet; 2 days, est.). Branch `cm4/n-names-terrain-lightmaps`

Yours: `frame/graphPlacement.ts` and the shader graph's core templates for R120, `frame/terrainRows.ts`, `passes/kinds/terrain.rs`,
`shaders/kinds/terrain*.wgsl`, `passes/lighting/lightmaps.rs`. **Not yours:** `terrain_details*`, `shaders/lighting/`.
1. **R120:** `uMycoMainLightDir` and `uMycoMainLightColor` in graphs and shader assets, in every template that runs user code (surfaces,
   casters, decals, sprites and particles where they have them): the same light, the same sense, the same units as on Babylon's path
   (read `babylon/` for which light it is when there are several or none), from the frame's lighting block. Refusals by name go.
2. **K84:** a terrain with a baked lightmap shows it, and its `baked` lights go out only where it has one. Textures a stage are at the
   limit (R160: 16): reuse the lightmap array other kinds bind, with the terrain's rectangle in its row. If that cannot hold it,
   stop and write down the two best ways with their costs instead of building one.
**Oracles:** values worked out by hand for one light and for none; the null device's log; the shader graph's own tests; a terrain
with and without a lightmap in one World. For the laptop: which fixture shows each.
