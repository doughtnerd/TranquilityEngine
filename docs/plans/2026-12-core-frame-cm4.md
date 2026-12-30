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
- **Open, ruled with wave 2's briefs:** whether VSM, GI, many-lights and the distance field run as Rust `PassSpec`s with
  their shader text moved, or as host passes widened to hold textures and uniforms. A spike decides; copying the text
  into two places does not happen either way.

## Order

| Step | Tasks | Notes |
|---|---|---|
| **0, now** | **S0** the fog shaders out of `babylon/`; **S1** the device; **S2** layout revision 15; **H8** the lighting fixtures | on disjoint files, side by side |
| **0b** | **S3** the frame group, and the colour shader split in chunks with the 14 lighting slots placed; beside it **D13a** and **D15a**, which touch the colour pass at one point each, wired at their merge (F24: R169) | when S1 and S2 have merged |
| **1** | **D9a** local lights, their shadows, extra suns, light layers, R159; **LM** the lightmap decode | after S3; then a laptop run |
| **2** | **D9b** cookies, IES, area lights; **D13b** probes; **D11c** occlusion and contact shadows; **D12a** froxels; **D8b2** VSM page selection; **K49 with K12** | |
| **3** | **D12b** fog, sky, clouds; **D13c** planar; **D8b3** VSM raster and masks; **D8c** distance field, many lights, GI, traced reflections, as three tasks; R120's names | the plan's 5 days for D8c look low |

## What holds for every task

[Wave 3's rules](2026-12-core-frame-cm3-wave3-briefs.md) stand: "What holds for every task of wave 3", "From step 2
on: each agent its own cargo build directory", "From D14b on: logs in a folder of the agent's own". Read them, then:

- **Base:** the commit titled **"CM4: the plan, its rulings and step 0's briefs"** or a descendant. If HEAD is not:
  `git checkout -b <your branch> <that sha>`. Never push.
- **No GPU, no browser, no timing here.** The report lists what the laptop must run and what it must print.
- **The end checks run once,** under the lock, and only those your files can affect; the coordinator runs the full
  batch at the merge. The committed wasm is the coordinator's: build it to test, do not commit it.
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

