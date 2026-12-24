# Coordinator rulings, round 2

After the two cross-reviews ([architect's](review-round2-architect.md), [engineer's](review-round2-engineer.md)). Each
ruling settles a difference between the two documents. Both documents follow them in round 2B. Things that change
product behaviour, scope or schedule are on the owner list at the end, not settled here.

Checked by the coordinator before ruling: the engine is left-handed (ADR 0164; the comment at
`render/babylon/meshes.ts:94` is stale); `WebGPUEngine.initAsync` requests its own adapter and device
(`webgpuEngine.pure.js:416,454`); `Graphics.frameStats.cpuMs` is renderer CPU only (`BabylonRenderer.ts:555,849`).

## Rulings

| # | Subject | Ruling |
|---|---|---|
| R1 | Frame calls | `beginFrame(capacities)` reserves and is the only call that grows memory on purpose; `plan` allocates nothing; plugin features then write frame-arena records and per-view rows only; `execute`; `executeSeam(seam)` exists for stage (c). The hook phase is named `afterPlan`. |
| R2 | Memory growth | Views are re-acquired after every export that calls wgpu or can allocate (`execute` included), at one check each. No view is written between `execute` and the next `beginFrame`. The generated may-grow list names those exports. |
| R3 | One layout definition | `myco-wire` (`native/common/wire`) is extended with a struct-of-arrays declaration, named `wire_columns!`. Rings, arena records, packets, requests and settings stay `wire_record!`. One generator emits the TypeScript file and the C header. `abi_table!` is dropped. The version is the hash of the descriptors, checked at start. |
| R4 | Change protocol | Struct-of-arrays columns in the core's memory, written in place. One log of written rows plus a dirty-mask byte per row (transform, mesh, material, flags, params); a row is appended when its mask goes from zero. The core reads and clears the log only inside `beginFrame` and `plan`. `FrameSettings.fullResync` exists for recovery. In the worker's packet transport the same log and columns travel as a packet. Proof task P3 measures the writer's cost. |
| R5 | Results | Two rings: results, and errors (never overwritten). Records are `wire_record!` records, fixed stride per type. Panic text goes to a 4 KiB buffer. |
| R6 | Handles | 22-bit index, 10-bit generation, a first-in-first-out free list, and a slot is retired when its generation reaches its last value. Every handle kind is listed with its owner. |
| R7 | Handle supply | Creating falls back to an allocation that succeeds while reserved capacity remains; loaders reserve a scene's count before the frame. No "retry next frame" for a level load. |
| R8 | Shader slots | 43 slots: the 33 injection points (20 surface, 13 lighting) and Babylon's 10 `CUSTOM_*` points. The slot table has a column for vertex, surface, lighting or output, and a shading-model id for hair, skin and eye. Lighting-slot code reads only what a G-buffer could hold. Engine plugin shader text moves once, by script. Shader assets and graphs in user projects keep loading unchanged (ADR 0827 item 11): the names they may reference are kept or rewritten at load; the engineer's document says which names those are, from the code. |
| R9 | Surfaces | One core per page, with scenes and surfaces as handles. Babylon's second preview engine goes in stage (e). |
| R10 | Queries | Live: a query sees every write made before it, and bounds of dirty rows are recomputed on demand. Data derived from rendering is at most one frame old. |
| R11 | Worker | Two transports, one layout: packets of changed rows by default (no cross-origin isolation needed), shared memory where the page is cross-origin isolated. View planning and queries run in a page-side module in both. The proof's worker check tests both transports under Tauri's web view. |
| R12 | Asset memory | Texture bytes are dropped after upload and fetched again through the host after a lost device. Kept in CPU memory: generated content, and geometry flagged for picking. |
| R13 | Linking | The visibility crates link into the core's module (they are the renderer's own culling). Skinning palettes are copied; the animation crate is linked only if the copy measures over 0.1 ms at p50. |
| R14 | Device sharing in the staged period | The host makes one device. Babylon receives it through an external-device provider added to the engine's existing Babylon patch (it also answers Babylon's re-initialisation after a loss); wgpu receives it through the shim the boot spike used. Proof task P7a is 2 days. |
| R15 | The proof stage | About 44 days of effort (8.8 person-weeks), in two tracks; verification added 2 days (R29), and the owner's pacing decision 1 more (R31), so 47 days, 9.4 person-weeks. In place: the store and writer, culling, batching for the main view and four cascades, feeding Babylon. Seam: the core draws the main light's shadow cascades in place of Babylon's task, with renderer CPU, `passMs`, GPU time and picture compared interleaved before and after. Worker: R11. Every measurement of moved code is reported scalar and with SIMD. The virtual shadow maps' raster moves to stage (c). |
| R16 | SIMD and data layout (owner) | The core is built with `simd128` always on, as `native/visibility` is (ADR 0543). The 4-wide vector type in `vis-raster` (`f4.rs`: wasm SIMD, SSE, scalar) moves to a shared crate both use, and gains NEON before a native ARM build. The architecture states the layout rule as a principle: data read together in a loop is stored together; hot fields are split from cold ones; no heap object per drawable and no hash lookup per drawable on the per-frame path, in TypeScript or in Rust. |
| R17 | Stage (b)'s scope | Meshes, shadow casters and light lists, for steady thin batches. The editor's per-object path and the other content kinds keep Babylon objects until (d). Babylon's thin-instance buffers are re-pointed after memory growth. |
| R18 | Per-stage costs and expected gain (owner) | Both documents carry one table, owned by `architecture.md` and cited by `api-and-models.md`: for each stage, which of Babylon's costs it removes (per object per frame, per draw in a pass, per pass), which remain, and the expected renderer CPU. Night City High: 18.3 today; at most 17.3 at the proof (the gate); about 16.5 at (b); 14 to 15 at (c); 8.5 to 10 at the end of (d). The profile-to-bench factor is the measured one per sample (0.83 on Night City High), not 0.67. Rows for Night City Low and Ultra and the tech demo are added, with a band, and the speed-up assumed for moved code is labelled scalar and unmeasured. |
| R19 | Gates | A renderer CPU budget per sample and tier, not one number: ADR 0824's page-thread budget less the measured rest of the thread, or the model, whichever is lower. No budget the document's own model misses. |
| R20 | Raw-GPU kernels (14,134 lines) | Their WGSL is kept and they become passes declared as data (`PassSpec`); only their dispatch logic moves. The engineer re-estimates that package on this basis. |
| R21 | Uncounted work | The material library (`materialLibrary.ts`, `materialResolution.ts`) is a named package in stage (d). The parity list for `meshes.ts` and `meshBatches.ts` is 8 days. |
| R22 | Conventions | Left-handed, +Y up, +Z forward, column-major matrices, origin-relative 32-bit positions (ADR 0164, 0786). |
| R23 | Public API | No new public field before stage (c). `FrameStats` additions and `Graphics.deviceState` each get a record at the stage that adds them. |
| R24 | Labels | `<pass>/<feature>/<asset-or-view>` on every GPU object. |
| R25 | Length | Neither document cuts content. Duplication is removed by pointing at the other document: layouts, the ABI, slots and tasks belong to `api-and-models.md`; threading, timing, memory, failure and the performance model to `architecture.md`. |
| R26 | Crate layout (verification) | The crates are `api-and-models.md` §7.1's. `architecture.md`'s `rc-*` names are components, mapped to those crates in its section 1. |
| R27 | The shared vector crate (verification) | `native/common/simd`, crate `myco-simd`, type `F4`: it gains 64-bit conversions and lane shuffles, so "f4" would misname it. |
| R28 | Row size (verification) | A drawable row is 296 B with a 43 B hot set, the column sum in `api-and-models.md` §3.3. `architecture.md`'s memory figures are recomputed from it. |
| R29 | The proof's caster feed (verification) | Proof task P4c also feeds the virtual shadow maps' caster table from the core's lists, with movers from the dirty log (4 days, was 2). Without it the model misses the 1.0 ms gate; with it the margin is still thin, and the document says so. |
| R30 | Work removed rather than sped up (owner's question) | `architecture.md` §7.7 lists what the design already removes and two candidates (culling groups before objects; mip chains in one compute pass). Neither candidate is scheduled; the proof's harness attributes renderer CPU per pass so they are ranked by a measured cost first. |
| R31 | Pacing in the proof (owner, ADR 0828) | Proof task P8 also measures paced against unpaced frame intervals in the worker (1 day). The proof is 47 days, 9.4 person-weeks; the task table 128.1. |
| R32 | Where the seam check is measured (build planning) | Night City High and Ultra draw virtual shadow maps and no cascades, so the cascades the core draws in the proof are measured on Night City Low and on Night City High with cascades switched on (`shadows=cascades`). `architecture.md` §11.1 carries the correction to its "both tracks" column. |
| R33 | The proof's build plan | Found by the plan and its independent review (`docs/plans/2026-12-render-core-proof-review.md`). (1) The core's wasm is committed from the proof's first wave and at every wave merge that changes it, so the engine builds without Rust throughout; §7.4's "at stage gates" assumed a committed file already existed. (2) Files that import Babylon (`coreBatchFeed.ts`, `coreCasterFeed.ts`, `coreCascades.ts`, `sharedDevice.ts`) live under `render/babylon/`; `render/core/` imports no Babylon. (3) The external-device provider is used only for a World's surface created with the `cascades` switch on. (4) The proof's switches are one developer switch on `Graphics`, which amends R23 (record 0829, accepted by the owner 2026-12-23). (5) The wgpu pin is `doughtnerd/wgpu` at `572386141d498821ceefde9d134a6e3cc5ba49a7`. (6) `f4.rs` has no backend-equality test today; P2b writes the harness and a `scalar` feature. (7) Calendar for the proof: about 34 working days (est.), over the record's 4 to 6 weeks, because wave reviews and early measurements have days. |
| R34 | One of a thing is a record; rows are columns | Found by task P1 and the review of its skeleton (2026-12-23). `wire_record!` puts a 4-byte header on every record and takes scalar fields only, and `proof-layouts.md` gave packed sizes with arrays in them. (1) **A thing there is one of, and a ring's record, is a `wire_record!`:** `FrameSettings`, `Capacities`, `PlanSummary`, `PacketHeader`, `PacketSection`, `Diagnostics`, `PassTime`, `PipelineDone`, `FrameDone`, `Counters`, `Error`. Its stride is the header plus the payload, rounded up to its widest field (8 with a `u64` or `f64`, else 4); the sizes in `proof-layouts.md` are payload sizes and the generated strides are the truth. P2 extends the macro additively: array fields, `U64`, `F64`, a hand-written `Default` where the derive can't. (2) **Everything with a row count is a `wire_columns!` table with an id,** addressed through `table_column_ptr(table, column)`: 7 view, 8 pass, 9 cascade view (written by TypeScript), 10 pass range, 11 caster, 12 moved, 13 instance (written by the core; the instance streams are its columns). A header on each of thousands of rows costs 4 B and a write each, and a row of structs is what `architecture.md` §1.2 rules out for data a loop reads. `PlanSummary` keeps its counts and loses its eight address fields: the addresses are valid from `frame_begin` to the next one, since `plan` allocates nothing. (3) **Where the host writes:** single records in the args block (`args_ptr`, 4 KiB); bulk bytes (geometry, texture data, packets) in the frame arena or at the address an `_alloc` export returned, never in the args block. |
| R35 | A refused `frame_begin` skips the frame | `frame_begin` stops at the first refused reserve, so the stages are left at different sizes. `plan` then runs no stage and returns the empty summary flagged `memory_refused` (`architecture.md` §9: the frame is skipped). |
| R36 | `prev_world` is kept from the previous frame's log | The host writes `world` in place after `frame_begin`, so by `plan` the old value is gone. `scene::run` (in `plan`) reads this frame's log and keeps its rows; the next `scene::reserve` (in `frame_begin`) copies `world` to `prev_world` for those rows, before the host writes again. A row created this frame gets `prev_world = world` in `scene::run`. This is what `api-and-models.md` §5.1's "reads the logs, copies prevWorld" means; no signature changes. |
| R37 | The seam's texture import, and the attach promise | `seam_texture_import(slot, texture, desc_ptr)`: the web backend reads size, format and usage from the `GPUTexture` itself and `desc_ptr` is 0 there; the descriptor record is for the native boundary (`render-capi`, a later stage). `device_attach_web` returns a promise of the status. Memory can grow when it resolves, outside any export, so the host awaits it and then re-acquires its views (the memory rule of `api-and-models.md` §4.4). |

## For the owner (answered 2026-12-23, ADR 0828)

1. **Go or no-go after the proof stage**, on its results and the task table's total.
2. **Worker:** from the start, later, or never. Priced as an option of about 6 person-weeks; it decides whether the
   page thread ends near 13 ms or near 7 ms.
3. **The ECS's transform arrays in the core's memory**, so world matrices are not copied each frame (ADR 0545's
   original plan; it touches ECS storage, ADR 0012). To be priced by both documents.
4. **A deferred base pass** (6 to 10 person-weeks, estimate) or today's Forward+.
5. **Frame pacing (ADR 0821 gap 30):** with the worker build (1 to 2 person-weeks) or not attempted.
6. **The device floor without WebGL2:** its own record.
7. **How long the wgpu fork is carried;** the fallback is decided at the end of stage (c).
8. **The total and the schedule** once the task table is recomputed.

### The owner's answers (2026-12-23, [ADR 0828](../../decisions/0828-adr-0827s-technical-design-is-accepted-and-frame-pacing-is-part-of-the-render-core.md))

1. The design is accepted; the proof stage goes first; go or no-go after it.
2. Worker: decided after the proof.
3. ECS transform arrays in the core's memory: not taken; kept open.
4. Deferred base pass: decided when stage (d) starts.
5. **Frame pacing: in scope.** This differs from the design's recommendation (only with the worker build, otherwise not
   attempted): not having it greatly harms frame-rate stability.
6. Device floor without WebGL2: its record is written during stage (d).
7. wgpu fork: decided at the end of stage (c), as planned.
8. Total: 128.1 person-weeks plus 21 reserve; about 136 with the worker build and pacing. Gates provisional.

