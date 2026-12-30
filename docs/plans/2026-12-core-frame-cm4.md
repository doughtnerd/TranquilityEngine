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
- **Open, ruled with wave 2's briefs:** whether VSM, GI, many-lights and the distance field run as Rust `PassSpec`s with
  their shader text moved, or as host passes widened to hold textures and uniforms. A spike decides; copying the text
  into two places does not happen either way.

## Order

| Step | Tasks | Notes |
|---|---|---|
| **0, now** | **S0** the fog shaders out of `babylon/`; **S1** the device; **S2** layout revision 15; **H8** the lighting fixtures | on disjoint files, side by side |
| **0b** | **S3** the frame group, and the colour shader split in chunks with the 14 lighting slots placed | alone: every lit task waits on it |
| **1** | **D9a** local lights, their shadows, extra suns, light layers, R159; **D13a** environment decode, cube, prefilter, SH, studio light; **D15a** decals; **LM** the lightmap decode; **F24** | then a laptop run |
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
