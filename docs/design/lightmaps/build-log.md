# Build log: lightmaps (0690)

Log of builds, measurements and findings. Newest last.

## 2026-12-07 — L1, the bake core (`native/lightbake/`)

- **Built:** `lb-core` (SAH-binned BVH, conservative texel rasterisation into UV2, path tracer with next-event
  estimation for directional, point, spot and rectangle lights, equirectangular sky, alpha cutout, L1 SH probes with
  validity, À-trous denoise with an SVGF luminance term, seams, dilation, packed blobs; `threads` adds rayon),
  `lb-wasm` (the browser editor's module), the Tauri commands (`src-tauri/src/lightbake.rs`) and
  `src/plugins/lightmaps/editor/bakeCore.ts`. As-built choices are in ADR 0690 §3.
- **wasm size:** 114,108 bytes (111.4 KB) with simd128. The tripwire in `native/lightbake/build.mjs` was set from the
  first build, 111,776 bytes, plus 20%: 131 KB.
- **Throughput** on this container (4 cores, shared: load average 9–12 from other agents' builds the whole time, so
  each process got about one core however many threads it ran). Scene: `crates/lb-core/examples/throughput.rs`, a room
  of 2,908 triangles (64 boxes, a perforated cloth, walls), a 256² atlas with 62,496 covered texels, 32–64 samples,
  3 bounces, a sun and a point light (one shadow ray each per path vertex), sky as the miss.

  | Build | Rays/s | Notes |
  |---|---|---|
  | native, one thread (`cargo run --release --example throughput`) | 3.0–3.4 M | 16.8 M rays in 5.1–5.4 s of CPU |
  | native, `threads` (rayon, 4 workers) | 3.4–3.8 M wall | user time ≈ wall time: the 4 workers ran at ~25% each under the load, so scaling wasn't measurable here |
  | wasm in Node 22 (one thread) | 1.5 M | 16.8 M rays in 11.2 s; about 48% of native |

  Denoise, seams and dilation of the 256² atlas: 0.2–0.3 s. At 3.2 M rays/s per core, the ADR's 1 G-ray estimate
  (1 M texels × 256 samples × 3 bounces) is about 5 min per core natively, so the "20–60 s on 8–16 cores" estimate
  holds only with good scaling; the multi-core figure needs re-measuring on an idle machine.
- **Tests:** `cargo test` in `native/lightbake/`: 28 (BVH vs brute force, open and closed furnaces, point, range
  window, spot cone, directional, rectangle form factor, hard and soft shadows, padding, determinism, conservative
  rasterisation, denoise edges, dilation, seams, probes, packed blobs, cancellation, input checks), also passing with
  `--features threads`. Vitest: `bakeCore.test.ts` (the committed wasm under Node: a lit quad against the analytic
  value, probes, abort, input checks, the source hash).
- **Not verified:** the Tauri commands are not compiled here (no GTK/WebKit development libraries in the container);
  `lb-core` with `threads` builds and passes natively, and `src-tauri/Cargo.lock` was resolved with `cargo metadata`.

## 2026-12-07 — first real scene: the tech demo's tavern and market (M8)

- **Headless bake:** `tools/bake-lightmaps.mjs <projectDir> [scene] [--status | --licences]` runs `editor/bake.ts`
  in Node with the committed wasm core: the project read with `readProject`, the scene instantiated into an Editor
  World (`instantiateDocument`, as `npm run nav:bake` does), lightmap UVs generated inline (xatlas, the export's host),
  settings from the scene file, mesh versions as file sizes (the Lighting panel's), so the editor reads the result as
  current. No engine change was needed to drive it.
- **Throughput on a real scene** (673 renderers, 17 baked/mixed lights incl. 3 area lights, one 2048 × 1024 atlas with
  about 2.0 M chart texels, 256 samples, 4 bounces; container load 2–8 from other agents): 3,653 M rays in 4,185 s,
  0.87 M rays/s single-threaded wasm (the L1 room measured 1.5 M). 1024 samples would take about 4.6 h; wasm threads
  or a Node path to the native `threads` build would be the fix (ADR 0690 §3 open question).
- **RGBD range bug:** the scene is lit in physical units, and over half its lit texels clipped at RGBD's 255. Fixed with
  an optional per-atlas `scale` (ADR 0690 §6 as-built note).
- **Built-in cube UV2 wastes texels on slabs:** a cube's six faces get equal square cells whatever its scale, so a
  13 × 0.1 × 11 m floor spends two thirds of its chart on its thin sides (the first tavern bake: 0.76 M of 1.6 M texels on
  the floor). Packing sizes charts by total surface area, so the big faces end up at about 0.6 of the target density (a sixth of the chart for half the area).
  Not fixed (an area-proportional cube unwrap, or packing by the largest face, would); the tech demo lowers the floor's
  `lightmapScale` instead.

## 2026-12-07 — stored lightmap UVs and the worker bake (ADR 0695)

- **Stored UV2:** the editor's import writes `<model>.lightmapuv` beside each `auto` model (an entry per mesh by its
  cache key; generated layouts as meshoptimizer vertex and index streams). Games read it and never unwrap; the export
  and `tools/bake-lightmaps.mjs` unwrap only meshes without a current entry (the export warns once per model).
- **Sizes for the tech demo's 26 models** (measured in Node with the inline host, the store capturing bytes; nothing
  written into the sample): 19.33 MB as raw arrays, **7.28 MB coded** (38%), beside 15.6 MB of `.glb`. Largest:
  `island_tree_01` 1.33 MB, `ship_pinnace` 0.88 MB, `coastal_cliff_02` 0.84 MB, `coastal_cliff_01` 0.82 MB. The three
  lightmapped props: `Barrel_01` 21 KB, `wooden_crate_01` 53 KB, `wicker_basket_01` 87 KB. Unwrap times on this loaded
  container (what an export without stored files spends): the scans 24–85 s each (`coast_rocks_01` 85 s,
  `coastal_cliff_01` 84 s), everything else under 6 s. Committed, the sample would be about 52 MB, under its 60 MB tripwire.
- **Bake hash:** unchanged (mesh version = model file size). `node tools/bake-lightmaps.mjs samples/techdemo --status`
  still reads `current`, hash `78b4eedd7aa27051`; no re-bake.
- **Worker bake:** the browser editor's `loadBakeCore()` now returns a core forwarding to one module Worker running the
  wasm core (`bakeWorkerCore.ts`, `bakeWorker.ts`); progress per tile and cancel at the next tile as before; Tauri keeps
  the native commands; Node keeps the inline wasm. Over a `MessageChannel` the worker path bakes bit-identical texels and
  probes to the inline core (`bakeWorkerCore.test.ts`). Not run in a real browser here.
- **Wasm threads:** not built (nightly `+atomics` std, `wasm-bindgen-rayon`, a cross-origin-isolated editor page);
  several workers per atlas would need the core to merge tiles before its finish step. Both stay open (ADR 0695 §5).

## 2026-12-07 — only lightmapped models get lightmap UVs (ADR 0695 §6, owner's amendment)

- **Rule:** loading a model never generates its UVs. `storeLightmapUvs` does, called by the Inspector's MeshRenderer
  section (`contributeGI` on, or the mesh changed), by the bake's new first phase (stage `uvs`, "Lightmap UVs: model i of
  n") and by `node tools/bake-lightmaps.mjs <project> --uvs`. A stored file marks a model as lightmapped: the editor
  regenerates it when stale, the export generates only for a stale file, and no file means the model isn't lightmapped.
  Files aren't pruned when the last use goes away; `keep`/`off` remove them.
- **Tech demo:** `--uvs` wrote the three lightmapped props' files, committed with their LICENSES.md rows:
  `Barrel_01.glb.lightmapuv` 21 KB, `wicker_basket_01.glb.lightmapuv` 87 KB, `wooden_crate_01.glb.lightmapuv` 53 KB
  (161 KB; the other 23 models get none, against 7.28 MB if every `auto` model had one). A second `--uvs` run finds them
  current. `--status` still reads `current`, hash `78b4eedd7aa27051`; no re-bake.

## 2026-12-07 — lightmaps on WebGPU: the atlas is bound at every draw; the warm-up warms the atlas's scale

- **The atlas was never bound.** Babylon calls a material plugin's `hardBindForSubMesh` only on plugins that set
  `registerForExtraEvents`; `MycoLightmapPlugin` didn't, so no lightmapped draw had its `mycoLightmap`/`mycoLightmapDir`
  textures. WebGPU rejects the draw ("Texture "mycoLightmap" not found in the material context", 200 errors in the
  tech demo's first seconds of Play); WebGL2 sampled whatever was on the unit. The plugin now asks for the event, and binds
  what the *drawn* effect declares (its compiled defines), not the submesh's current defines: while a new variant
  compiles Babylon draws with the previous effect (shader hot-swapping) though the defines already describe the new one.
  `lightmapShader.test.ts` checks the binding through a rendered frame (it failed before the fix).
- **The warm-up's scale gap (tech demo M8 gap 5) is closed.** A warm mesh carries `lightmapScale` (the atlas's RGBD
  scale, `MYCO_LIGHTMAP_SCALE`): a scene's warm set adds a lightmapped renderer once per atlas scale in its bake, live
  content and the variant report take it from the renderer's atlas (`worldLightmaps.warmFieldsOf`), and the warmer draws
  with a placeholder atlas at that scale (`warmLightmapAtlas`). Tests: `tests/warmUp.test.ts`, `render/babylon/warmUp.test.ts`,
  `lightmapRuntime.test.ts`.

## 2026-12-17 — the wasm bake on a pool of workers (ADR 0790)

- Tiles traced by one bake are stored by another (`TileResult::to_bytes`, `AtlasBake::store_bytes`, the probe pair), so
  the wasm bake runs on a pool: every worker loads the scene, the next free worker traces the next tile, the first
  stores them all and finishes (`bakePool.ts`). The browser editor's single worker (`bakeWorkerCore.ts`, ADR 0695) is
  replaced; `tools/bake-lightmaps.mjs` runs Node worker threads (`--threads N`).
- Tech demo: 124 s on 32 threads, 3649 M rays (29 M rays/s); one thread took about 44 minutes. Same bytes as one thread.
- Checked in Chrome on the dev server (31 module Workers) and in the built editor (its bundled `bakePoolWorker` asset
  and wasm, 4 Workers): a 128² atlas byte-identical to the inline core.

## 2026-12-19 — textures per texel, the terrain, instanced occluders (ADR 0807)

- The bake reads its surfaces' textures (the meta pass, `metaPass.ts`), traces the terrain at a 2 m static-lighting
  level, and `MeshRenderer.receiveGI: "lightProbes"` puts a static renderer in the bake without texels of its own.
- The tech demo with its static props, cliffs, rocks and trees in the bake was 6.7 M triangles written out in world
  space (20 cliffs of 120 k, 14 trees of 138 k, 30 pier sections of 50 k), and the wasm bake ran out of its 4 GB
  address space in `finish` (3.9 GB). Geometry without texels is now instanced (`lb-core/src/instances.rs`: a BVH over
  the instances' boxes, each mesh's own BVH in its space): each model's mesh is stored once. The flat BVH's node list
  is shrunk to fit after its build (it reserved two nodes per triangle). Material textures over UV0 cut instanced
  leaves out by their alpha, as Lightmass reads a masked material's opacity.
- **wasm size:** 144,688 bytes (141.3 KB), past the 131 KB tripwire: the instance hierarchy and its blob section,
  and the material textures. The growth is wanted; the tripwire is raised to 174 KB (this size plus 20%, as the first
  one was set). With the seam and offset work below it is 161,333 bytes.
- **`finish` still ran out of memory with the terrain in** (3.8 GB; 5.5 GB natively, measured with a counting
  allocator over the dumped scene). The ray offset was 2 × 10⁻⁵ of the scene's diagonal, about 3 cm with the bay's
  terrain, and the seam stitcher welds edges quantised at 4× that: it paired the edges of hundreds of small props'
  charts at 12 cm, and its map of key → sides vectors and the cloned footprints of every link took gigabytes. The
  offset now follows the coordinates' size (2 × 10⁻⁶ of the farthest coordinate, at least 0.1 mm; a regression test
  shows the old one lifting rays past a 1 cm contact shadow), and the stitcher sorts (triangle, edge) pairs and keeps
  footprints inline. Peak of `finish` on atlas 0: 1.17 GB natively. The full bake (256 samples, 4 bounces, 14
  threads): 2,200 M rays in 578 s.
- Against the GI reference (scene view, same cameras as before): the plaza, the market's right walls and the stall
  agree within 0.05 stops, the middle house front and the roofs within 0.18; the left house's sea-facing front is
  0.44 stops darker in the lightmaps. Not traced yet: the reference is the runtime GI's own scene (distance fields, its
  material feed), so either side may be the one that's off there.

## 2026-12-19 — faster bakes, the normal fix, translucent shadows, landscape lightmaps (ADR 0808)

- **Speed.** A 4-wide BVH collapsed from the binary SAH build, and light samples below the horizon dropped before their
  shadow ray. Measured on atlas 0 of the demo (every 40th tile, 16 samples, 4 bounces): wasm went from 6.29 s to 2.12 s
  per thread, native from 3.06 s to 1.85 s. 10 to 13 of 78k texels differ, from exact ray-hit ties. The pool's
  thread rule now gives the demo 28 workers instead of 14 on 32 cores. The full bake fell from 578 s to 272 s, and is
  219 s with the terrain's chart.
- **The 0.44-stop gap on the left house was the bake's normal transform.** It used the transpose of the cofactor
  matrix, so normals of meshes turned about Y pointed into the house and their texels saw back faces. With the cofactor
  matrix, the market view agrees with the GI reference within a few per cent per grid cell (left-house crop 0.136
  against 0.139).
- **Translucent shadows** follow Lightmass's `lerp(1, base colour, opacity)`. A bake with translucency off changes only
  the blended flames' own texels: none of the demo's lit surfaces sit behind glass.
- **Landscape lightmaps.** The bay's terrain has a 512² chart, one texel a heightmap cell. Against the GI reference, its
  ground agrees within 2–4 % across the village and beach views. Shaded house sides at golden hour read about 0.005
  darker in luminance than the reference (0.010 against 0.015): they are the darkest pixels in view, where the
  reference's distance-field GI is the less exact of the two.
- **wasm size:** 167,937 bytes (164.0 KB), under the 174 KB tripwire. The mesh-field builder is 48,795 bytes (gate 53 KB).
- **Found on the way:** declaring the terrain's lightmap scale-offset as a uniform on every PBR material made cluster
  draws lose their albedo, so the pier drew white. Only terrain materials declare it now.

## 2026-12-19 — the runtime's sun and fogged sky, translucent glow (ADR 0809)

- **Ground truth for the shaded-sides gap.** The 0808 entry put the shaded sides' gap (0.010 vs 0.015) down to the
  reference. That was wrong: the bake had different inputs from the runtime.
  - The sky-driven sun was traced as authored: 12,000 lux, where the runtime draws 53,709 lux in another colour.
  - The bake's sky left out the World's Fog, which the runtime's sky bake includes.
  - Cube faces, cosine-weighted, in nits: the GPU sky bake read 2222/6862/1412/180/2065/2080, the bake's sky
    1733/7191/1049/180/1558/1576.
  - Feeding the CPU sky the GPU bake's own fog uniforms gave 2210/6956/1413/180/2051/2069, so the fog was the
    whole sky gap. Volumetric clouds were under 1% at that point.
- **Runtime bug.** `BabylonSky` took `fogLight`'s return value, which is nothing, so a lit Fog's sky colour was the Fog
  colour × 33,400 nits rather than × the fog's ≈ 7,000. The haze was 4.7–6.7× too bright and grey.
- **After the fix:**
  - The runtime sky bake is 1296/5233/1351/180/1103/1182 on tier High and 1440/6145/1085/180/1284/1299 on Low,
    where volumetric clouds are drawn flat.
  - The bake's sky is 1406/5945/1087/180/1250/1270, within 2–3% of Low.
  - High marches its clouds and is 10–25% off; that is left open.
  - The bake's map takes 2.5 s: four rounds of two sky renders.
- **Lightmaps against the GI reference** (screen luminance, lightmap/reference):
  - Terrain view: within 1–2%, except the sea, which is water.
  - Market: 2–5%, and shaded cells 0.044/0.034.
  - Village shaded house sides: 0.021/0.011, now brighter.
  - With the true sun, bounce light roughly doubles. Which of the two is right on those faces needs an analytic
    check of the GI reference (ADR 0809, open questions).
- **Translucent glow.** A review of 0808 found that blended emissive surfaces stopped lighting the bake once path rays
  passed through them. They now add emission × opacity (cargo `a_translucent_surface_glows_by_its_emission_times_its_opacity`).
- **wasm size:** 168,478 bytes (164.5 KB), under the 174 KB tripwire.
- **Analytic check of the GI reference.**
  - The scene: a 2 m wall facing along a sunlit 100 m floor, placed in the demo. Grey and dark floors were drawn in
    separate pages, with tone mapping off and a manual exposure.
  - The wall's bounce over the floor's radiance should be ρ_wall × F ≈ 0.105.
  - The path tracer gets it within 3% (a new cargo test).
  - The first run gave 0.070, 0.050 and 0.030 at the foot, middle and top. Withdrawn: the harness set `localScale`,
    which does nothing, so the floor was 10 m and the wall 1 m.
- **The GI reference against the analytic answer, rerun (same day).**
  - With the real sizes the reference first gave 0.107, 0.090 and 0.077. Four GI bugs were found and fixed on the way:
    - Radiance rays didn't grow surfaces by half a voxel (ADR 0784 §3; `FIELD_RAY_EXPAND`). A plane or quad on a
      voxel boundary reads just above zero once the byte rounds up, so GI rays went through the built-in plane and
      quad. The field debug view showed purple (out of steps) on them, and the GI rays view showed no field hits.
    - A sheet's world-box bound returned |y|, dropping the half voxel of thickness the merge gives it
      (`fieldSheetBoxDistance`).
    - A ray that left the field or ran out of steps continued into the world probes from its full reach, which can
      lie past the surface it was closing on. It now continues from where the march stopped.
    - World probes stored no hit distances. They now keep one per texel (two halves a word, blended as the radiance
      is), and a ray continuing into them leaves out probes whose rays toward it stopped short, then reads each by
      sphere parallax (0784 §5–§6, Wright 2021).
  - After the fixes: 0.108, 0.089, 0.073–0.077 against 0.103–0.106. A 4 m floor matches within 4–11%.
  - Experiments that changed nothing: a 200 m screen-probe trace, a 512-step march, no sun shadow on voxel faces.
  - With the screen trace off the wall gets 0.04 to 0.017, 16–40% of the answer. So the floor's light read from
    voxel lighting is about a third of the floor read off the screen, and the screen trace only hides it near the
    wall. Open: the units of voxel lighting's sun and probe terms against the scene colour (0784 §4).
  - The lightmaps' brighter shaded sides are right.
- **The field-only shortfall tracked down (same day).**
  - Not voxel lighting. A glowing floor (black albedo, 5000 nits) takes lighting units out of the check: with screen
    and field rays the wall gave 0.100–0.119, but field-only gave 0.096 at the foot and 0.025 at the top.
  - The GI rays view showed the wall's front rays as field hits worth about 800, not the floor's 5000: the wall itself.
    A screen probe's ray starts 2 cm off its surface, inside the half voxel (10 cm at High) the field draws a sheet as,
    so the march stopped at t = 0. The field's march now starts outside that shell, less what the screen trace already
    covered (`giFieldStartLift`, probe and reflection rays). Field-only top: 0.025 → 0.124.
  - Voxel lighting's sun is the renderer's light (53708 lux × (1, 0.73, 0.59), logged from both sides). An earlier
    "a third" reading came from decoding the GI debug views as sRGB; they hold raw values.
  - Sunlit floor after the fix: 0.107 at the foot, 0.073 at the top, unchanged, while the glowing floor stays right.
    The renderer draws the floor under the 11° sun about 1.6× brighter than Lambert (sun alone, no sky: 7420 against
    albedo × E × cos = 4430), while a wall facing the sun renders as predicted (11300 against 11370). Field hits read
    the Lambert value, so the far floor the wall's top sees through the field is darker than the rendered floor the
    ratio divides by. Open: the renderer's grazing-sun diffuse.
- **Found on the way.**
  - The sky bake's fog light included the clouds' shadow at the camera, so drifting clouds kept asking for rebakes.
    It is now left out of the bake, as the lightmap bake leaves it out.
  - Each swap could then trip WebGPU's "destroyed texture used in a submit" on a 256² cube. With the fix, the lit
    Fog settles in four bakes and the error is gone.

## 2026-12-20 — the grazing-sun floor: three renderer and GI bugs (ADR 0810)

- **Skipped lights re-added the light before them.** The many-lights pass (0783) compiles a light out of Babylon's
  loop by its body only; the totals after it (`diffuseBase += info.diffuse * shadow`) stayed, so each skipped light
  added the previous light's `info` again. On the test floor the sun came in five times (diffuseBase 16200 against
  3190). `lightSkip` now compiles the totals out too. The floor reads 0.0144 at exposure 1e-5, Lambert's
  0.4423 × 53708 × cos 11° / π exactly; over 347,086 lit pixels diffuse / (N·L·E / π) is 1.00, none above.
- **The VSM passes read the view upside down.** Babylon's WebGPU render targets store rows bottom-up; marking and
  the screen mask counted them top-down, so the upper half of the view took the lower half's shadow. A Y-mirrored
  lookup reproduced the old mask exactly. `vsmPixelNdc` and `texels()` now count up; the mask matches a direct lookup.
- **Voxel lighting was π too bright.** It added the lights' E to the probes' E / π and took albedo × the sum. Now
  `giFaceRadiance` = albedo × (E / π + bounced). Sunlit wall check, wall over floor by height: 0.102–0.106 at the top
  (was 0.21 after the first two fixes, 0.073 before any), 0.107–0.114 lower down; analytic 0.103–0.106 at the top.
- Tech demo scenes on High and above get darker where they had several lights in view: the sun was counted once per
  skipped light. Exposure and light intensities there were tuned against the wrong image and may want an eye check.
