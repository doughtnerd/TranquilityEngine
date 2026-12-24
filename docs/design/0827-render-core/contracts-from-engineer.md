# ADR 0827 technical design: what the senior engineer needs `architecture.md` to define

Each item says what `api-and-models.md` assumes now, so the coordinator can see where the two documents already agree.
"Assumed" means I wrote the API as if the answer were this; the architect may change it, and then §-references in
[api-and-models.md](api-and-models.md) change with it.

- **E1 Threading model and worker mode.** Define which thread may call which export, and the frame protocol for the worker option
  (staging columns, an atomic generation counter at the frame boundary, who owns `plan()` and `execute()`). Assumed: direct mode,
  one thread, `plan()` then plugin hooks then `execute()`; in worker mode `plan()` and `execute()` run in the worker, and
  plan-dependent plugin inputs arrive one frame late. *Why:* the API's two-call frame (§5.2) cannot hold in a worker, and the plugin
  hooks (`prepareViews`, `fitView`) are written against it.
- **E2 The staleness bound of a synchronous query.** `query_ray`, `query_bounds`, `query_rect` answer from the state latched at the last
  `plan()`. State it (and whether a write made after `plan()` is visible), and what the worker option does (one frame). *Why:* the API's
  doc comments must say it; gameplay and the editor read these synchronously (editor picking, `drawnBounds`).
- **E3 Frame phases and the late columns.** The exact phases (write, `plan`, hooks, `execute`, poll) and which columns a plugin hook may
  write after `plan()` (per-view parameters only?). *Why:* writes after `plan()` that change culling would be silently ignored; the
  writers need a rule they can enforce in dev builds.
- **E4 The plan summary: fields and ownership.** The exact `PlanSummary`: per-view drawn size and dynamic-resolution scale, cascade
  counts, per-`LODGroup` visibility, batch counts, draw and triangle totals. Who decides drawn size (water and cluster detail depend on it,
  `drawnSize.ts:13-17`), and whether it depends on last frame's GPU time. *Why:* `ViewInfo.drawnWidth/Height` and `LODGroup.visibility` read it.
- **E5 Memory budget.** Arena sizes at start and growth steps; the 4 GB cap (SM Q2); a budget for a 2 GB device; the size of the CPU geometry
  copy for picking (assumed 12 B a vertex and 4 B an index, LOD0 and occluder proxies only, about 24 MB for 1M vertices, est.); which CPU
  copies of assets the core keeps for device-loss recovery. *Why:* growth detaches views, so reservation is the only safe defence; `scene_reserve`
  needs numbers.
- **E6 Device ownership, staging seam and loss.** Who creates the `GPUDevice` (assumed: the engine, handed to Babylon and the core);
  submit points and the flush-at-seam rule in stage (c); re-wrap of shared textures on resize and dynamic resolution; the device-loss
  sequence, what the core keeps and what the host re-supplies; the "cannot draw" state the game is told about. *Why:* P7a, C1 and C2 depend on it;
  whether Babylon accepts an outside device is unknown (api-and-models §7.3).
- **E7 Frame graph: declaration format and pass order as data.** How a pass is declared (name, phase, reads, writes, queue membership, labels),
  who may declare (TS plugin features through `PassHost`, Rust built-ins), resource lifetime and aliasing, the 36 `PassKind`s, and ADR 0779's
  order encoded as data. *Why:* `PassHost.declare(spec)` and the pass-name table for `passMs` need the exact `PassSpec`.
- **E8 Bind-group layout and limits.** Confirm or change the four groups (View, Material, Draw, Frame) and the binding numbers; the limits
  budget per shader stage (storage buffers, sampled textures, samplers) and what happens past them (Babylon's patch falls back to storage
  buffers near limits). *Why:* the shader contract (§6.5) and every ported shader use these numbers.
- **E9 Pipeline cache and async policy.** Pipelines created per frame (assumed 2), priority order, what a draw does while its pipeline is not
  ready (assumed: skipped and counted), tier-change flow at 400 to 700 shaders, fallback material, key composition (`PipelineKey`, §3.4), and how the
  250 ms gap gate is accounted. *Why:* `pipelinesMade`, warm-up readiness and the loading screen depend on it.
- **E10 Gate derivation and clocks.** The renderer CPU budget per tier; the whole-thread budget (ADR 0824: 15 ms for 60 fps, 30 ms for 30 fps);
  the time the TS writers may spend; a budget for `plan()` and `execute()` each; which clock each gate uses. *Why:* the task table's acceptance
  criteria and B14/C11 need numbers; the proof stage's pass rule is the ADR's only so far.
- **E11 Error, panic and restart protocol.** Panic hook and the result record it writes; what survives a restart (assets? handles? no); how TS
  recreates the instance; error severity levels; the log channel on native. *Why:* §5.4 and the E2E test of recovery; handles are plain
  integers, so a restart invalidates all of them.
- **E12 Conventions.** Handedness (assumed left-handed, +Y up, +Z forward, ADR 0164), matrix layout (column-major, translation at `[12..14]`),
  clip space and depth range (reverse-Z or not), UV origin, and the render-origin snapping rule of ADR 0786: assumed TS writes origin-relative f32 and
  the origin travels in `FrameSettings`. *Why:* every table and shader depends on them; a mismatch is a silent image error.
- **E13 What links into the core's module.** `vis-cull`, `vis-raster`, the anim palette crate (assumed linked, one memory, built from
  path dependencies). Who owns the palette arena and its size. Whether `native/visibility`'s editor module stays separate. *Why:* the ABI lists no
  second memory; copying would break the zero-copy claim (architect issue 6).
- **E14 Native host contract.** `HostVTable`: surface type, file access, clock, log, threads; who decodes images, KTX2 and HDR on native; fonts and
  UI text with no browser (the UI texture path is the only per-frame browser dependency, SURF §8); how TS runs (ADR 0541, not blocking). *Why:*
  `device_attach_native`, `texture_import` and the C header (§5.3).
- **E15 Result queue semantics.** Record kinds, capacity, overflow rule, latency guarantees (frames), what is critical and never dropped, and
  whether GPU picking (id buffer) is part of the contract or CPU `query_ray` is the only pick. *Why:* §3.6; the editor's pick latency and
  auto-exposure depend on it.
- **E16 The Forward+ / deferred seam.** Which slots, bind groups and passes would change if the base pass became deferred; I assumed the per-light
  slots (`lightShadow`, `directDiffuse`, `directSpecular`, `finalDiffuse`, `areaLighting`) are the isolated part, so deferred costs 8 to 12 pw. Please keep
  the lighting interface behind one module so that estimate holds. *Why:* the owner decides later and the design must not rule it out.
- **E17 Frame pacing and backgrounding.** Where gap 30 is solved: `maxFramesInFlight` in `FrameSettings`, `FrameDone` records, rAF interplay; what a
  backgrounded tab does (drop old results, clamp `dt`). *Why:* the frame loop is the architect's; the ABI already carries the fields.
- **E18 Instances.** One `Device` and asset store shared by several scenes (game, scene view, thumbnails), each scene's column region in one memory
  (assumed). Whether textures and meshes are shared across scenes; lifetime of a thumbnail scene. *Why:* editor previews replace a second Babylon
  `Engine`; handle tables must say whether ids are per page or per scene.
- **E19 Dynamic resolution and the upscaler.** Which side computes the drawn size and when it reads GPU time (`FrameDone`, `PassTime`); how it meets
  ADR 0824's controller with 10 % headroom. *Why:* it feeds `ViewInfo.drawn*` and `FrameStats.scale`.
- **E20 Required GPU features and limits.** The `wgpu` features the core requests (timestamp-query, indirect-first-instance, float32-filterable, texture
  compression families, storage-texture formats), the minimum limits, and the rule for engine WGSL that both Tint and naga accept (write to Tint's
  uniformity rule, SH §1). *Why:* `core_init` takes them; Android and WebView2 floors depend on them.
- **E21 Shader pack format and hot reload.** The pack's layout, versioning against the composer, the dev reload path and what a native player reads; who
  runs the KSL and `${}` expansion at build time. *Why:* §6.1 says a shader edit needs no Rust rebuild; that is a contract with the build and the editor.
- **E22 Debug and capture.** Label scheme (`<scope>/<name>`), a frame-capture hook, the editor's pass-output viewer, shader-error mapping to file and
  line, the timestamp developer flag note, DWARF in wasm debug builds. *Why:* the game developer asked for these as acceptance criteria, not later
  work (review 4); tasks C3, D20 and §7.5 assume them.


## Round 2 changes (rulings R1 to R25; the architect's review)

What each contract became after the rulings. The sections cited are in [api-and-models.md](api-and-models.md); its Resolutions table (§12) lists every item.

| Contract | Change |
|---|---|
| E1 threading, worker | The page keeps a page-side module (staging store, `plan_views`, queries); two transports, T2 packets by default and T1 shared memory where isolated (R11, §3.7). Plugin inputs never arrive a frame late. |
| E2 query staleness | Queries are **live**: they see every write made before them, and dirty rows' bounds are recomputed on demand; render-derived data is at most one frame old (R10, §5.1). |
| E3 frame phases | `beginFrame(capacities)` reserves and is the only call that grows memory on purpose; `plan` allocates nothing; plugin features then write frame-arena records and per-view rows only; `execute`; `executeSeam` in stage (c) (R1, §5.2). The hook phase is `afterPlan`. |
| E4 plan summary fields | Listed in §3.5; `plan_views` is its own export in a GPU-free crate. |
| E5 memory budget | Texture bytes are dropped after upload and re-fetched after a loss; kept in CPU memory: generated content and geometry flagged for picking (R12, §5.4). |
| E6 device ownership | One device made by the host; Babylon gets it through an external-device provider added to the existing Babylon patch (it also answers re-initialisation after a loss), wgpu through the shim (R14, §7.3). |
| E7 pass declaration | `PassSpec` (§2.2): data, culled when unread. Raw-GPU kernels keep their WGSL and become `PassSpec`s (R20). |
| E10 gates | Per sample and tier, by `architecture.md`'s model and ADR 0824's budget less the rest of the thread (R19, §10.4). |
| E12 conventions | Left-handed, +Y up, +Z forward, column-major, origin-relative f32 (ADR 0164, 0786; R22). |
| E13 linking | `vis-cull` and `vis-raster` link; animation palettes are copied, linking only above 0.1 ms p50 (R13). |
| E15 result queue | Two rings of `wire_record!` records, fixed stride per type; the error ring is never overwritten; panic text in a 4 KiB buffer (R5, §3.6). |
| E16 Forward+/deferred seam | The slot table has a `half` column (vertex, surface, lighting, output) and a shading-model id; lighting-slot code reads only what a G-buffer holds (R8, §6.3). |
| E18 instances | One core per page; scenes and surfaces are handles; Babylon's preview engine goes in stage (e) (R9). |
| E19 dynamic resolution | Reads `FrameDone` GPU time from the result ring; a frame late in the worker build (§3.5). |
| E1, E3 handles | 22-bit index, 10-bit generation, FIFO free list, retirement at the last generation, every kind listed with its owner; creation falls back to `table_try_alloc`, loaders reserve before the frame (R6, R7, §3.2). |
| (new) E23 layout | One definition: `myco-wire` extended with `wire_columns!`; the generator emits TS and a C header; `ABI_VERSION` is the hash of the descriptors (R3, §4.1). |
| (new) E24 SIMD and layout rule | `simd128` always on; a shared 4-wide vector crate; every column marked hot, dirty or cold with the loop that reads it (R16, §3.3, §7.2). |
