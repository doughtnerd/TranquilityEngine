# Contracts the architecture needs from `api-and-models.md`

Each item is something [architecture.md](architecture.md) relies on and `api-and-models.md` must define exactly. The
constraint is what the architecture puts on it; a definition that breaks a constraint needs the coordinator. Revised in
round 2B under the coordinator's [rulings](rulings.md); the ruling that changed an item is named in it.

**A1. The layout definition and `ABI_VERSION`** (R3). One Rust definition of every table, row and record: `myco-wire`
(`native/common/wire`) extended with a struct-of-arrays declaration, `wire_columns!`, for the hot store; rings, arena
records, packets, requests and settings stay `wire_record!`. One generator emits the TypeScript file and the C header.
*Constraint:* never written by hand on either side; the same bytes on wasm and native (little-endian, fixed strides);
matrix columns 16-byte aligned (simd128); `ABI_VERSION` is the hash of the descriptors, a single `u32` both sides check
at instantiate. `abi_table!` is dropped.

**A2. Handles** (R6). Mesh, material, texture, light, view, scene, surface, pass, pipeline and drawable ids, each kind
listed with its owner (who allocates and frees it). 22-bit index, 10-bit generation, a first-in-first-out free list,
and a slot retired when its generation reaches 1,023. *Constraint:* plain `u32`s with no JS objects (they must mean the
same to a native host); a stale handle skips the write or draw and counts (`staleWrites`), never traps, and never
names a live row.

**A3. The frame's calls** (R1, R2). `beginFrame(capacities)`, `plan()`, the `afterPlan` phase, `execute()`, and in the
staged period `executeSeam(seam)`: names, arguments, return values, and where `plan` leaves the view plan table.
*Constraint:* `beginFrame` reserves the store's rows, the frame arena and `plan`'s scratch, and is the only call that
grows memory on purpose (`reserve*` and asset declaration may grow too, before `beginFrame` or between frames). `plan`,
queries and arena writes allocate nothing. `execute` and `executeSeam` call wgpu and may grow memory, so views are
re-acquired after them, and after every other export that calls wgpu or can allocate, at one check each; no view is
written between `execute` and the next `beginFrame`. The generated may-grow list names those exports, and every
export says in its doc comment whether it may allocate.

**A4. The staging store tables.** The row kinds (drawables, submeshes or material ranges, lights, cameras, probes,
decals, per-frame and per-tier settings, skinning palettes), each field with its type and unit, as struct-of-arrays
columns. *Constraint:* matrices are 32-bit render space relative to the snapped origin (ADR 0786 §3), column-major,
as today's shaders read them; world matrices stay the ECS's (ADR 0012), so the store holds no hierarchy; the core keeps
last frame's matrices itself; about 160 bytes a drawable (the memory model's assumption; say if it grows); hot fields
(bounds, flags, mask, batch key) in columns apart from cold ones (R16); the matrix column is kept separable, so the
priced option of the ECS's transform arrays in the core's memory (architecture §1.3) can drop it later.

**A5. The change protocol** (R4). Columns written in place; a dirty-mask byte per row (transform, mesh, material,
flags, params); one log of written rows, a row appended when its mask goes from zero; frees through the handle free
list; `FrameSettings.fullResync`. *Constraint:* the core reads and clears the log only inside `beginFrame` and `plan`;
after `plan` the store is read-only until the next `beginFrame` (dev assert); the protocol works unchanged when the
store lives in a page-side module and logged rows travel as a packet, merged by OR-ing masks (A20); a full resync is the
recovery path after a new instance.

**A6. The frame arena.** The records plugin features write in `afterPlan`: quad batches, dynamic meshes and ribbons,
decal volumes, per-view values, screen layers, as `wire_record!` records. *Constraint:* capacity reserved at
`beginFrame`; records name handles, never GPU objects; the same records in both builds.

**A7. The view plan table.** What `plan` produces per view: handle, kind (canvas camera, render texture, scene view,
preview, thumbnail, probe capture), the camera row, output rectangle, internal and drawn size (what `drawnSize.ts`
gives today), dynamic-resolution scale, jitter, current and previous view and projection matrices, frustum planes,
near, far, field of view, orthographic half-height, render origin, pass mask, cascade count and splits; per frame, draw
and triangle totals, per-`LODGroup` visibility and level, batch counts. *Constraint:* the per-view part is computable
by `rc-plan` alone, from the camera rows, tier settings, surface sizes and the `FrameDone` GPU times in the result
ring, with no culling results, so the worker build can run it on the page.

**A8. The result ring and the error ring** (R5). Two rings of `wire_record!` records, fixed stride per type: results
(readbacks: exposure, pick id, cluster id, cloud shadow; counters: GI, VSM, many lights, clusters; pass timings;
pipeline states; progress; device events; `FrameDone`) and errors (log lines, shader and pipeline failures). Panic
text goes to a 4 KiB buffer. *Constraint:* drained once a frame by the host; the error ring is never overwritten (full
means further errors are counted only); dropping results is counted (`resultsDropped`); no strings built per frame
except log and error text.

**A9. The synchronous queries** (R10). `raycast(origin, direction, layerMask)` to entity, submesh and distance;
`entityBounds(entity)`; screen rectangles for the editor's box select. *Constraint:* live: a query sees every write
made before it, and the bounds of dirty rows are recomputed on demand; answered by `rc-query` from the store's rows
and kept positions and indices, never from GPU state; no allocation; usable between frames and from scripts; the same
calls in the page-side module of the worker build.

**A10. Assets** (R12). Declare, upload, release; mesh vertex streams, index formats, clusters and morph targets;
texture formats (KTX2, BCn, ASTC, ETC2, HDR, mips, cubes, arrays) and the path for an `ImageBitmap` or canvas; residency
states and a per-asset CPU-copy flag (kept for picking, kept because generated, re-fetchable through a host handle).
*Constraint:* the core receives bytes in its own layouts, never browser objects (except through A12's host import);
texture bytes are dropped after upload and fetched again through the host after a lost device; full vertex streams are
dropped unless flagged.

**A11. The device trait** (ADR 0540). Its operations, the capability struct decided at start-up, asynchronous pipeline
creation returning a handle polled to Ready or Err, readback mapping by poll, and the four implementations (wgpu web,
wgpu native, raw browser bindings, recording). *Constraint:* no `Promise` and no browser type in the trait; no
operation that assumes pipeline creation or mapping is synchronous; texture import from a foreign handle; buffer and
texture export of raw handles where the backend can (stage (c) checks buffer export before the VSM raster moves).

**A12. The host interface.** What the core imports: a clock, logging, the 4 KiB panic buffer, uploading an external
image (canvas, `ImageBitmap`, video) into a core texture, file access, and the shim that hands wgpu the device.
*Constraint:* the same imports on a native host, implemented in Rust there (the rest of `HostVTable` waits for ADR
0541); the panic hook writes into the fixed buffer before the abort.

**A13. Pipeline requests.** The key (modules, variant defines and keywords as ADR 0106's `KW_*`, pass kind, target
formats, fixed state), priority, how a warm set (ADR 0080, 0616) becomes requests, progress reporting, and the
fallback material on failure. *Constraint:* at most 2 modules and 2 pipelines started a frame by default, adaptive per
the architecture's watchdog; modules de-duplicated by resolved-text hash; a failure names the key and maps to a
source line.

**A14. The shader slot contract** (R8). 43 slots: the 33 injection points (20 surface, 13 lighting) and Babylon's 10
`CUSTOM_*` points, each with a stage column (vertex, surface, lighting, output), kind, typed context and order key; a
shading-model id for hair, skin and eye; the compatibility prelude (`uniforms`, `fragmentInputs`, `vertexOutputs`), the
view-value rename, and the source map format. *Constraint:* lighting-slot code reads only what a G-buffer could hold,
so a deferred base pass later needs no new material interface; the text Tint and naga both accept; no TS at run time
to produce it (expansion at build time); engine plugin text moves once, by script; user projects' shader assets and
graphs keep loading, the names they may reference kept or rewritten at load (ADR 0827 item 11).

**A15. The plugin render feature interface** (stage a). The engine types replacing `Scene`, `AbstractMesh` and
`TargetCamera` in today's hooks (`feature.ts:51,64-66,203,212,246`): `sync`, `afterPlan`, `drawn`, `warm`,
`diagnostics`, and the host services (materials, quads, decals, dynamic meshes, lighting contributions, warm, exposure).
*Constraint:* no hook takes or returns a GPU object; store writes only in `sync`; `afterPlan` writes A6 records and
per-view rows only; hooks that read per-object culling results (`prepareViews`, `fitView`) last only until stage (b)
makes their content core content; the interface runs unchanged in the page and worker builds; versioned.

**A16. Plugin-declared passes.** `PassSpec`: name, kind (raster, compute, copy, full-screen), shader module, reads and
writes by frame-graph name with an access, queues it takes part in (ADR 0779 §4), size source, dispatch source, enable
condition, phase and optional `after`. *Constraint:* runs without a Rust build; a pass nothing reads is culled (ADR
0821 gap 32); the engine's raw-GPU kernels use the same record (R20).

**A17. Frame stats** (R23). Which `FrameStats` field each core number fills. *Constraint:* `cpuMs` keeps its meaning in
the page build (renderer CPU, writer start to `execute` return); `passMs` keeps ADR 0825's names; steady state
allocates nothing; no new public field before stage (c); each later addition (`coreMs`, `pageRenderMs`, `workerMs`,
`pipelinesCompiling`, `pipelinesFailed`, `resultsDropped`) gets a record at the stage that adds it, and is a
`diagnostics()` field until then.

**A18. The device state the game sees** (R23). `Graphics.deviceState` values and the event a game listens to when
WebGPU is lost and does not return. *Constraint:* public API, no renderer type in it (ADR 0010); a record at the stage
that adds it.

**A19. The Babylon guest seam protocol** (R14). Seam ids, the call order (Babylon's `flushFramebuffer`, which ends the
pass, submits both encoders and makes new ones; then `executeSeam`; then a view re-acquire), the shared texture slots
with their usage flags and formats, the identity check and `importTexture` call, the external-device provider in the
Babylon patch, and (stage c) the buffers the core exports for Babylon's materials. *Constraint:* at most 4 seams a
frame; textures created with the union of usages both sides need; wgpu's trusted descriptor matches Babylon's real one;
the per-pass timer closes its query before a seam.

**A20. The worker transport** (R11). The packet (logged rows by table with their masks, the arena, control fields) and
the shared-memory variant; generated `pack` and `apply` functions; control messages (frame, resize, surfaces, quit) and
acks; the page-side module (view planning, queries, store). *Constraint:* the page never blocks; one unread packet at
most, a newer one merges the older's rows by OR-ing masks; the layout is A1's.

**A21. Debug labels and the core's diagnostics section** (R24). The label scheme `<pass>/<feature>/<asset-or-view>` and
the fields of `diagnostics().core`. *Constraint:* every GPU object labelled; nothing in it costs per frame unless read.

**A22. Named constants.** Every value of the architecture's section 5.2 as a named constant in one place, with the
TS side generated from it where TS reads it.

**A23. The recording device's record.** What a test reads through `RenderSurface.diagnostics()` in place of a Babylon
scene walk: draws per pass (mesh, material, pipeline key, instance count), passes run, pipelines made. *Constraint:*
through the public test interface only (CLAUDE.md: no test-only exports); runs natively and in Node.

**A24. The view-remake helper.** The TS host's one function that checks `memory.buffer`, remakes every view, and
re-points Babylon's thin-instance buffers during stage (b) to (d). *Constraint:* called once after `beginFrame` and after
every call A3 marks as may-grow; nothing else caches a view across such a call.

**A25. Skinning palettes from the animation core** (R13). The palette column's layout (bones as 3×4 matrices, per
skinned drawable offset), who copies from `anim-wasm`'s memory and when. *Constraint:* copied once a frame before
`plan`, its bytes counted (`paletteBytes`); the animation crate is linked into the core only if that copy measures over
0.1 ms at p50.

**A26. Conventions** (R22; corrected in round 2B: round 1 wrongly said right-handed). Left-handed, +Y up, +Z forward,
+X right (ADR 0164, which replaced ADR 0014); column-major matrices with translation at `[12..14]`; origin-relative
32-bit positions (ADR 0786), the origin as three doubles in `FrameSettings`; WebGPU clip space with depth 0 to 1, not
reversed (as today: the engine never sets `useReverseDepthBuffer`); linear HDR targets, sRGB encoded in the finish pass.
*Constraint:* the same as today's shaders assume, so the WGSL carries over unchanged (`shader-carryover.md` §7); one
statement both crates and the shaders cite (architecture §10, Conventions).
