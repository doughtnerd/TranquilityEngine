# Render core: architecture (ADR 0827)

- **Author:** architect (two-author design; the senior engineer's `api-and-models.md` defines the contracts listed in
  [contracts-from-architect.md](contracts-from-architect.md))
- **Date:** 2026-12-23
- **Status:** revised in round 2B under the coordinator's [rulings](rulings.md) (R1 to R25) and the engineer's
  [review](review-round2-engineer.md); the [Resolutions](#resolutions) table at the end maps each to a section
- **Implements:** [ADR 0827](../../decisions/0827-stage-5-takes-path-b-a-rust-render-core-on-wgpu-webgpu-only-that-also-runs-on-a-native-gpu.md)

**Accepted by the owner, 2026-12-24 ([ADR 0832](../../decisions/0832-the-render-cores-stages-after-the-proof-are-c1-c2-d1-to-d4-then-the-worker-on-an-estimate-that-carries-the-proofs-overruns.md)):** the twelve decisions of
[the owner's page](../../plans/2026-12-render-core-revision-decisions.md), as recommended (M1 (a), M2 (c), M3 (a) with
R60's ladder, M4 (a), M5 (a), M6 (a), M7 (a), M8 (a), M9 (b), M10 (b), M11 the calibrated total of R65 and R69, M12
(a)). Where this document says a choice "is the owner's", that is the answer.

**Revision 2026-12 (ADR 0831).** After the proof stage ([proof.md](proof.md)) the owner decided that passes move into
the core in contiguous groups with as few hand-overs as possible, and that the worker build and its pacing come
forward ([ADR 0831](../../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md)).
Revised in place, each passage marked "(revised 2026-12, ADR 0831)": §0 items 3, 9 and 12; §1.4 channels 6 and 14; §3.2
(the frame's real pass order, the groups, the hand-over rules); §4 (the worker build: what it depends on, why it cannot
share a frame with Babylon, where it lands); §5.2 (seams a frame); §7.4 (pacing and its gate); §8 (a results pointer);
§9 (a group's failures); §10 (`coreSeamMs`); §11 (the stage table, with a new stage (w)); §11.1 (what each stage
removes, the renderer CPU table recomputed from the proof's measurements, hand-overs and GPU time per stage); new
§11.2 (stage boundaries: what moved and what was rejected); §12. The contracts the task table must meet are in
[contracts-revision-architect.md](contracts-revision-architect.md).

**Second pass of the revision (2026-12-24), after the senior engineer's review** ([review-revision-engineer.md](review-revision-engineer.md),
RR-E1 to RR-E16; answered in [review-revision-architect.md](review-revision-architect.md)). Passages changed in this
pass say "(revised 2026-12, ADR 0831; second pass)". §3.2: the G-buffer's targets counted right (up to six and a
depth); rule 5 rewritten to the ABI as the engineer laid it out (one bitset over the group's pass rows, `leave` and
`done`, what `done` can and cannot report); new rules 7 to 9 (the core's depth never nearer than Babylon's colour
pass, with a fallback ladder; one visibility answer feeds both renderers; both renderers agree on a mirrored instance's
winding); rule 6 extended to d1 (every camera's chain ends in G4); rule 3's Babylon side (its shadow tasks split, its
geometry clear skipped) and its fallback from d1, when the core starts the frame. §4: which parts of the worker build
are built and tested before Babylon leaves the game frame, which are not, and the only earlier landing that ships; the
device-sharing check moved to (b). §7.4: where pacing is built and where it ships. §9: a group's failures split into
those the call can report and those the GPU reports later. §11: the gates take GPU time on rows it bounds and the
drawn size where dynamic resolution runs; the seam's CPU line net of the core's own call; (b) takes the import slot
release and the device check; (w)'s entry split. §11.1: the c2 column recomputed (the seam's measured cost already holds
the core's encode, RR-E13; with one visibility answer Night City Low pays the main view's adapter from c2), with a note
on how the bands combine. §11.2 and §12 brought up to date.

Numbers cite a spike report, a record or a `file:line`. "(est.)" marks an estimate. "Profile ms" means self time per
frame in the CPU profiles of `spikes/render-core/baseline/profile-split.md`; "bench ms" means the baseline's own clocks
(`spikes/render-core/README.md`, "Babylon baseline"). Section 7 shows how one becomes the other.

## 0. The choices in one page

1. **One core per page, one device, many surfaces and scenes.** Game view, scene view, previews and thumbnails are
   surfaces of one core instance (section 2.5). Today's second Babylon engine for previews goes.
2. **The input is a staging store of struct-of-arrays columns with one generated layout** (R3, R4). TypeScript writes
   columns in place; a dirty-mask byte per row (transform, mesh, material, flags, params) and one log of written rows
   (a row is appended when its mask goes from zero) say what changed. The core reads and clears the log only inside
   `beginFrame` and `plan`. In the page build the store is inside the core's wasm memory (zero copy, the spike's
   variant a). In the worker build it is inside a small page-side module and changed rows travel as a packet, or
   through shared memory where the page is cross-origin isolated (R11). The writer's code is the same in all three.
3. **The frame is `beginFrame`, `plan`, `afterPlan`, `execute`** (R1). `beginFrame(capacities)` reserves, and is the
   only call that grows memory on purpose. `plan` places the views and runs visibility and extraction, allocating
   nothing. Plugin features then write frame-arena records and per-view rows only (`afterPlan`). `execute` runs the
   frame graph and submits; in stage (c) `executeSeam(seam)` runs the core's passes at a seam. Views are re-acquired
   after every export that calls wgpu or can allocate, `execute` included (R2). *(Revised 2026-12, ADR 0831:)* in
   stage (c) a seam runs a whole **group** of passes that follow one another in the frame, one hand-over each way a frame (§3.2; counted as a pair, R63).
4. **View planning and synchronous queries are their own crates** (`rc-plan`, `rc-query`), with no GPU dependency.
   In the page build they link into the core. In the worker build they run in the page-side module, so the page
   thread never waits for the worker. That is what lets the worker build come later without a redesign.
5. **Results come back through two rings** (results, and errors that are never overwritten) that the host drains
   once a frame; records are `wire_record!` records, panic text goes to a 4 KiB buffer (R5).
6. **The device sits behind a trait** with four implementations: wgpu on the web, wgpu native, raw browser bindings
   (the fallback of ADR 0827 item 7) and a recording device for tests (NullEngine's replacement).
7. **Pipelines are a cache with states**, created asynchronously, at most two started a frame, with modules
   de-duplicated, and a fallback material on failure.
8. **Shaders are data the host loads**, not code compiled into the wasm: a shader edit needs no Rust build.
9. **Babylon is a guest during stages (c) and (d).** The host makes the one `GPUDevice` and hands it to Babylon
   through an external-device provider in the engine's Babylon patch, and to wgpu through the boot spike's shim (R14).
   Babylon submits at each seam; the core submits its own command buffer there. *(Revised 2026-12, ADR 0831:)* a
   frame has at most one hand-over each way between Babylon and the core in every hybrid stage (§3.2, §11.1), because
   each one costs GPU and CPU time the proof measured.
10. **One recovery path.** A lost device and a Rust panic both end in "new device, new instance, re-declare, re-warm
    behind the loading screen".
11. **Data layout is a principle, and SIMD is always on** (R16, section 1.2). Data read together in a loop is stored
    together; hot fields are split from cold ones; no heap object and no hash lookup per drawable on the per-frame
    path, in TypeScript or in Rust. The core builds with `simd128` always on, on one shared 4-wide vector type.
12. **The expected gain at every stage is stated** (R18, section 11.1): which of Babylon's costs each stage removes,
    which remain, and the renderer CPU expected on every sample and tier, with a band. *(Revised 2026-12, ADR 0831:)*
    recomputed from the proof's measurements where it measured, with each hand-over charged at its measured cost.

## 1. Components

```mermaid
flowchart LR
  subgraph PAGE["Page thread (TypeScript)"]
    ECS["ECS World: transforms, worldMatrix64 (ADR 0012, 0786)"]
    WR["Scene writer: change signals to rows"]
    FE["Plugin render features (engine interface, stage a)"]
    HOST["Core host: instantiate, views, rAF, resize, browser services, result drain"]
    PS["Page-side module (worker build only): rc-plan, rc-query, staging store"]
  end
  subgraph CORE["Render core (Rust, native/render)"]
    ABI["rc-abi: generated layout, ABI_VERSION"]
    SS["rc-scene: scene store and snapshot"]
    PL["rc-plan: views, sizes, frusta"]
    EX["rc-extract: cull, LOD, batch, sort, pack, light and caster lists, palettes"]
    VIS["vis-cull, vis-raster (linked from native/visibility)"]
    Q["rc-query: rays, bounds, CPU geometry"]
    FG["rc-graph: passes, transient textures, pass culling"]
    PC["rc-pipelines: cache, async queue, pacing"]
    SH["rc-shaders: preprocessor, slots, source map"]
    AS["rc-assets: GPU residency, upload queue"]
    RQ["rc-results: result and error rings"]
    DEV["rc-device: trait"]
    WG["wgpu web"]
    WN["wgpu native: DX12, Vulkan, Metal"]
    RAW["raw browser bindings (fallback)"]
    REC["recording device (tests)"]
    BW["rc-wasm: boundary, composition root"]
  end
  BAB["Babylon guest (stages c and d)"]
  GPU["GPUDevice and queue"]
  ECS --> WR --> SS
  FE --> BW
  HOST --> BW
  HOST --> PS
  BW --> PL & EX & FG & Q & RQ & AS
  SS --> EX
  VIS --> EX
  PL --> EX --> FG
  FG --> PC --> SH
  FG & PC & AS --> DEV
  DEV --> WG & WN & RAW & REC
  WG & RAW --> GPU
  BAB --> GPU
  HOST -. seam calls .-> BAB
```

**Names.** The `rc-*` names in this document are components. The crates that hold them are `api-and-models.md` §7.1's
(R26): `rc-abi` is the crate `render-abi`; `rc-plan` and `rc-query` are the crate `render-plan` (no GPU dependency);
`rc-scene`, `rc-extract`, `rc-graph`, `rc-pipelines` and `rc-results` are modules of `render-core`; `rc-shaders` is
`render-shader`; `rc-assets` is `render-assets`; `rc-device` is `render-device` with the backends `render-wgpu`,
`render-webgpu-raw` and `render-null`; `rc-wasm` is `render-wasm` and `rc-host` is `render-capi`. The dependency rules
below hold for the crates and, inside `render-core`, for its modules (the same `cargo metadata` test, plus a module
import check).

**Dependency rules** (the architecture skill's, applied to Rust). `rc-abi` is the most stable crate and depends on
nothing but `myco-wire` (`native/common/wire`, the boundary-record mechanism the animation core already uses, with its
TypeScript generator). Per R3, `myco-wire` gains a struct-of-arrays declaration, `wire_columns!`, for the hot store
(the row records of `wire_record!` carry a 4-byte header and 4-byte alignment, `record.rs:8`, right for rings and
wrong for columns; engineer issue 8). Rings, arena records, packets, requests and settings stay `wire_record!`. One
generator emits the TypeScript file and the C header; `ABI_VERSION` is the hash of the descriptors, checked at start.
The addition is additive: `anim` and `tween` are unaffected. The table layouts themselves are `api-and-models.md`'s
(R25). Every crate that runs per-frame loops depends on `myco-simd` (section 1.2), which depends on nothing. `rc-scene`, `rc-plan`, `rc-extract` and `rc-query` depend on no GPU crate and no browser crate,
so they compile and test natively from the first stage (ADR 0827 item 1). Only the `rc-device-*` backends name wgpu or
`web-sys`. `rc-wasm` (and a native `rc-host` beside it) is the only composition root. A `cargo test` in the workspace
reads `cargo metadata` and fails on an edge that breaks these rules, as `domainImports.test.ts` does for TypeScript.
In TypeScript, `src/engine/render/core/` is the only folder that imports the wasm glue, and plugin features import
only the feature-host contract (added to `CONTRACTS` in `tools/depmap/graph.mjs`).

**What links into the core's module** (ADR 0827 item 3, architect review issue 6). `vis-cull` and `vis-raster` are
`no_std` crates (`native/visibility/Cargo.toml` header), so they link in as crate dependencies and share the core's
memory; the separate visibility instance goes when stage (b) lands. The animation core (`anim-wasm`) stays its own
module during (b) to (d): it is a lazily loaded plugin, and its output the core needs is the skinning palettes. Those
are copied into the staging store's palette column each frame (contract A25), with a counter `paletteBytes`. They are
linked into one module only if that copy is measured above 0.1 ms p50 on either sample. Navigation is frozen and
untouched (CLAUDE.md).

### 1.1 Build

`npm run build:render` writes the wasm and its generated TS layout into `src/engine/render/core/wasm/`,
committed at stage gates as navigation's is, with `wasm-bindgen-cli` pinned at 0.2.130 like `native/visibility`. wgpu
is a git dependency on a fork in a repository the project controls, pinned by commit, carrying gfx-rs/wgpu#11548
until upstream merges it (ADR 0827 item 7). The release profile is the boot spike's (opt 3, LTO, one codegen unit,
`wasm-opt -O3`, name sections stripped; `boot/README.md`, Recommendation). The wasm target always has `simd128`: a
`.cargo/config.toml` in `native/render/` sets `target-feature=+simd128` for `wasm32-unknown-unknown`, exactly as
`native/visibility/.cargo/config.toml` does (ADR 0543), hashed into the source hash because it changes the binary.
There is no scalar wasm build to ship; a scalar build exists only as the proof stage's measurement arm (section 8).

### 1.2 The data-layout principle, and SIMD (R16)

This is a rule for every per-frame path the design adds, in TypeScript or in Rust, and a review checklist item for
every task of stages (b) to (e):

1. **Data read together in a loop is stored together.** A loop over drawables reads columns (bounds, flags, layer
   mask, LOD group) laid out as arrays of that field, not rows of structs it skips through. The staging store is
   struct-of-arrays for this reason (R4), and the core's derived data (world bounds, LOD results, visibility masks,
   batch keys) is too.
2. **Hot fields are split from cold ones.** Fields read every frame for every drawable (world bounds, flags, mask,
   batch key) live apart from fields read on change or on demand (lightmap scale-offset, owner entity, sorting
   offset, the picking geometry offset). A culling loop touches 43 B a drawable (flags, dirty mask, world bounds,
   layer mask, visibility mask), not the 296 B row (`api-and-models.md` §3.3).
3. **No heap object per drawable and no hash lookup per drawable on the per-frame path.** Handles are indices into
   columns (R6); batches are found by a sort over 64-bit keys, not a map per draw; a material's state is a version
   number compared, not a lookup. TypeScript writers keep typed arrays indexed by handle, not `Map`s of objects. This
   is what removes most of today's per-object cost: the owner asked whether hash lookups, pointer chasing and update
   checks aren't constant time each. They are, but there are hundreds of thousands a frame, each a likely cache miss
   (tens of nanoseconds against under one for a streamed array element; the spike's per-element views cost 0.49 ns
   cached against 9 ns checked, `shared-memory/README.md` Q2), and the profile shows that bookkeeping, not
   arithmetic, is most of the renderer: Babylon's 4.51 profile ms of scene and material bookkeeping on Night City High
   against 0.31 ms of vector maths (`profile-split.md`). SIMD speeds up the arithmetic in loops over bounds and
   matrices; the layout rule is what removes the misses. Neither helps without the other.
4. **Loops over columns are written for the vector type** where they do arithmetic (frustum and occlusion tests,
   bounds transforms, matrix conversion of moved rows, light binning), with a scalar reference kept for tests, and
   no fused multiply-add anywhere, so the SIMD and scalar paths give identical bits (the visibility rule, ADR 0543).

**The shared vector type.** `native/visibility/crates/vis-raster/src/f4.rs` (266 lines) is a 4-wide `f32` vector
with three backends chosen at compile time: wasm `simd128` intrinsics, SSE on `x86_64`, and a scalar array elsewhere.
It has fourteen operations (`splat`, `new`, `load`, `store`, `add`, `mul`, `min`, `max`, `ge`, `and`, `select`, `any`,
`hmin`, `to_array`) and is used by `vis-raster`'s `buffer.rs` and `setup.rs`. What sharing it takes:

- **Move** it into a new crate `native/common/simd` (`myco-simd`, `no_std`, no dependencies), a path dependency of
  `vis-raster` and of the core, the way `myco-wire` is shared. `vis-wasm/source_hash.rs` must hash the new path, and
  the committed visibility wasm is rebuilt in the same change (it should come out byte-identical, which the build
  checks). About 1 day (est.). Navigation is not touched.
- **Extend** it with what the core's loops need and the raster didn't: `sub`, `div`, `abs`, `lt`, `le`, `or`, lane
  shuffles for 4×4 matrix products and transposes, and the `f64`-pair to `f32` conversion for moved rows
  (`f32x4_demote_f64x2_zero` in wasm, `_mm_cvtpd_ps` on SSE). Each operation in every backend, with the
  backend-equality tests. **The crate has none today** (R33): proof task P2b writes the harness and a `scalar` feature with the move. About 2 to 3 days (est.), carried by P2b's leaves in the proof's build plan.
- **Add NEON** (`core::arch::aarch64`: `vdupq_n_f32`, `vld1q_f32`/`vst1q_f32`, `vaddq_f32`, `vmulq_f32`, `vminq_f32`,
  `vmaxq_f32`, `vcgeq_f32`, `vandq_u32`, `vbslq_f32`, `vmaxvq_u32` for `any`, `vminvq_f32` for `hmin`, `vcvt_f32_f64`):
  about 90 lines and 2 days (est.), with the equality tests run on an ARM runner or under emulation. `min` and `max`
  differ between backends only for NaN inputs, which SSE's `minps` already makes the existing contract exclude
  (asserted in debug builds). It is needed before a native ARM build, which no stage schedules; Android runs the web
  build, whose `simd128` the browser maps to NEON itself.

### 1.3 Option for the owner: the ECS's transform arrays in the core's memory (priced, not decided)

ADR 0545 described the ECS writing transforms straight into the core's memory. Today the World keeps transforms as
struct-of-arrays in JavaScript typed arrays (`src/engine/core/World.ts:240-256`): `tPos` (`Float64Array`, ADR 0786),
`tRot` and `tScl` (`Float32Array`), `tWorld` (16 doubles a node), its single-precision copy `tWorld32`, `worldDirty`,
`tVersion`, and the `_moved` change log of 16,384 entries that mirrors already read. The scene writer converts a moved
drawable's `tWorld` into a 32-bit render-space matrix (`core/renderOrigin.ts:64` `toRenderMatrix`) and writes it into
the staging store's matrix column.

**What changes.** The World allocates its transform columns through a memory port: plain `ArrayBuffer`s by default
(headless servers, tests, a World with no renderer), the core's memory when the core is present. `World.grow`
(`World.ts:1276`) becomes a reservation in the core (a may-grow call), and the World re-binds its column views after
every export R2 names, because a view taken before growth writes nowhere without an error. The core reads moved nodes
from `_moved` and converts `tWorld` to render space itself, in Rust with the vector type, so the staging store loses
its matrix column (64 of its 296 B a row). Each World gets its own region; a World made before the core exists is
copied in when the core arrives. ADR 0012's storage clause needs an amending record.

**What it saves**, from the shared-memory spike (`shared-memory/README.md` Q1, TypeScript writing 16 floats a changed
entity; the core then spends part of it back converting, est. half):

| Scene | Changed a frame | Writer's matrix work today | Saved, net (est.) |
|---|---|---:|---:|
| Night City (20,000 drawables, est.) | 10 % (est.) | about 0.01 ms (5.5 ns a matrix) | under 0.01 ms |
| Tech demo (2,000, est.) | any | under 0.01 ms | nothing measurable |
| 100,000 entities | 100 % | 0.55 ms (Q1, write stage) | about 0.3 ms |
| 1M entities | 10 % / 100 % | 1.05 / 9.20 ms | about 0.5 / 4.6 ms |

It also saves 1.3 MB of staging memory on Night City and 6.4 MB at 100,000 entities.

**What it costs.** About 4 to 6 person-weeks (est.): the memory port and the World's refactor (2), the re-bind
discipline with a guard test that nothing caches a column across a core call (1), the core reading the moved log in
`f64` (1), several Worlds and load order (1), the record and test matrix (0.5 to 1). Risks: the ECS starts depending on
the render core's lifetime and memory-growth rule; in the worker build the core is in another thread, so the arrays
must be shared memory (cross-origin isolation) or copied anyway, and the option pays only in the page build and the
shared-memory transport. **The architect's view:** at the samples' sizes it saves nothing measurable; it pays from
about 100,000 moving renderers. The design keeps the matrix column and the port's shape free, so the option can be
taken later without changing the core's ABI beyond dropping that column.

### 1.4 Channels between threads and languages

| # | Channel | Writer → reader | When | Stale by |
|---|---|---|---|---|
| 1 | ECS → scene writer | TS → TS | each frame, after `lateUpdate` and transform propagation (ADR 0010) | 0 |
| 2 | Staging store columns, dirty masks and the written-row log | TS → core | written between `beginFrame` (N) and `plan` (N); read and cleared only inside `beginFrame` and `plan` | 0 in the page build; 0 in the worker build (the packet is the frame's) |
| 3 | `beginFrame(capacities)` | TS → core | once, first call of a frame; the only call that grows memory on purpose | — |
| 4 | `plan()` and the view plan table | TS → core → TS | once a frame; allocates nothing | 0 |
| 5 | `afterPlan`: frame arena records (quad batches, dynamic meshes, decals, per-view values, screen layers) and per-view rows | TS features → core | between `plan` and `execute` | 0 |
| 6 | `execute()`, and `executeSeam(seam)` in stage (c) (revised 2026-12, ADR 0831: one call a frame runs the frame's group, with a mask of the passes left to Babylon, §3.2; second pass: `execute_group(group)`, `leave` and `done` bitsets (read at `seam_masks_ptr()`, R63) over the group's pass rows, §3.2 rule 5) | TS → core → GPU | once a frame; once a seam; views re-acquired after each | 0 |
| 7 | Result ring | core → TS | drained by the host at the next frame's start | CPU-side results 1 frame; GPU readbacks 2 to 4 frames (as `gpuMs` today, ADR 0825) |
| 8 | Error ring | core → TS | same drain; never dropped | 1 frame |
| 9 | Synchronous queries (live, R10) | TS → `rc-query` | any time between frames or during scripts | 0: a query sees every write made before it; bounds of dirty rows are recomputed on demand; render-derived data ≤ 1 frame |
| 10 | Asset declare and upload | host → core | load time and streaming | ready after the upload's submit (≥ 1 frame); placeholder until then |
| 11 | Host textures (UI canvas, video, cookie atlas) | host → core | when dirty | 0 page build; 1 frame worker build (an `ImageBitmap` transferred) |
| 12 | Device events (`lost`, uncaptured errors) | browser → host → core | event | ≤ 1 frame |
| 13 | Worker control and delta packets | page ↔ worker | once a frame | the worker draws frame N while the page prepares N+1 |
| 14 | Seam calls and texture re-wrap (stages c and d) | host ↔ Babylon ↔ core | at each seam (revised 2026-12, ADR 0831: at most one hand-over each way a frame; only textures cross in stage (c), §3.2) | 0 |
| 15 | `diagnostics()` and the panic message | core → TS | on request; after a trap | — |

## 2. Lifecycles

### 2.1 The core instance

```mermaid
stateDiagram-v2
  [*] --> Instantiating: host loads wasm
  Instantiating --> Failed: ABI_VERSION mismatch or compile error
  Instantiating --> AwaitingDevice
  AwaitingDevice --> Declaring: device handed over
  Declaring --> Warming: assets and scenes re-declared
  Warming --> Running: warm-up drained (ADR 0616 readiness)
  Running --> Running: frames
  Running --> Recovering: device lost, or a trap
  Recovering --> Instantiating: on a trap, a new instance
  Recovering --> AwaitingDevice: on device loss, same instance
  Running --> Disposed: page or World closes
  Failed --> [*]
  Disposed --> [*]
```

A trap (`panic = "abort"`, as `native/nav`) kills the instance. The panic hook writes the message into a fixed buffer
before the abort, the host reads it from the `WebAssembly.Memory` afterwards (the memory outlives the trapped
instance), reports it through `diagnostics()` and the error log, destroys the device and goes down the device-loss
path with a fresh instance. One path to test, not two (ADR 0827 item 8).

### 2.2 The device

```mermaid
stateDiagram-v2
  [*] --> Requesting
  Requesting --> Ready: adapter and device
  Requesting --> Retrying: request failed
  Retrying --> Requesting: after 0 s, 1 s, 5 s
  Retrying --> Unavailable: third failure
  Ready --> Lost: device.lost settles
  Lost --> Requesting: reason is not "destroyed"
  Lost --> [*]: destroyed on purpose
  Unavailable --> [*]: game told, Graphics.deviceState
```

The host requests the device in JavaScript with every feature the adapter offers and its maximum limits, as
`createEngine.ts:32` does today (`enableAllFeatures`, `setMaximumLimits`); the core's floor is the list in section 10
(E20). It hands the device to wgpu through the `requestAdapter` shim the boot spike used (`boot/README.md` §4); wgpu
31.0.1 has no "adopt this device" constructor (`survey.md` §2). **Babylon can't take a device through a shim safely**
(R14, engineer issue 1): `WebGPUEngine.initAsync` always calls `navigator.gpu.requestAdapter(this._options)` and
`adapter.requestDevice(descriptor)` itself (`webgpuEngine.pure.js:411-459`), has no device option, and runs `initAsync`
again after a loss (`:491`), so a shim would leave a second, Babylon-made device after the first loss. The engine
already patches that file (`patches/@babylonjs+core+9.32.0.patch`); the patch gains an external-device provider (an
engine option holding a function that returns the host's current device and awaits its recovery), about 20 lines
(est.). `initAsync` takes the device from it instead of requesting one, at start and after a loss. Proof task P7a is
2 days.

### 2.3 A pipeline

```mermaid
stateDiagram-v2
  [*] --> Requested: key from a warm item or a first draw
  Requested --> ModuleQueued: module not yet made
  Requested --> Queued: module exists
  ModuleQueued --> Queued: module made (at most 2 a frame)
  Queued --> Compiling: createRenderPipelineAsync (at most 2 started a frame)
  Compiling --> Ready
  Compiling --> Failed: Err from the future
  Failed --> Ready: fallback material bound, error logged with the key and source line
  Ready --> Requested: device lost
```

Draws whose pipeline is not ready are skipped and counted, as today (a held first frame, ADR 0120; the warm-up, ADR
0080). Modules are de-duplicated by the hash of their resolved text, because module creation, not compilation, is
what stalls the GPU process: 13 ms a module, 200 modules alone froze frames for 2.7 s (`boot/README.md` §3).

### 2.4 An asset

```mermaid
stateDiagram-v2
  [*] --> Declared
  Declared --> Decoding: host fetches and decodes
  Decoding --> CpuReady
  CpuReady --> Uploading: upload queued
  Uploading --> Resident
  Resident --> Resident: CPU copy dropped unless kept for picking
  Resident --> NeedsUpload: device lost
  NeedsUpload --> Decoding: no CPU copy, re-fetched from its source
  NeedsUpload --> Uploading: CPU copy kept
  Resident --> Released
  Released --> [*]
```

Decoding stays in the host: three.js loaders for models (ADR 0088), `createImageBitmap`, KTX2 and HDR decoders.
A native host decodes in Rust (`survey.md` §8d). The core receives bytes in its own layouts (contract A10).

### 2.5 Surfaces: one core, several

One core instance per page owns the device, the pipeline cache and the asset store. A **scene** is one World's (or
one preview's) scene store; a **surface** is a canvas context or an offscreen texture. The game view, the editor's
scene view, the camera preview inset, material previews and thumbnails are views of scenes onto surfaces. Reasons:
pipelines and textures are shared instead of compiled twice (a tier change already costs 400 to 700 shaders, ADR
0821 gap 16); one device to lose and recover; and the architect review's question 3 asked for one answer. Scenes and
surfaces are handles (R9, R6); Babylon's second engine for previews goes in stage (e). Thumbnails
draw at most one a frame, within 2 ms of renderer CPU (est.), and are pre-empted by the game view.

## 3. Sequences

### 3.1 A frame (page build)

```mermaid
sequenceDiagram
  participant R as rAF (host)
  participant E as ECS and scripts
  participant W as Scene writer
  participant C as Core
  participant F as Plugin features
  participant G as GPU queue
  R->>C: drainResults() (exposure, counters, pipeline states, errors)
  R->>E: update, physics, lateUpdate, transforms
  R->>C: beginFrame(capacities) (reserves, the only call that grows memory on purpose)
  R->>W: acquire views (one buffer check), then write changed columns, masks and the log
  R->>C: plan() (allocates nothing)
  C->>C: apply frees and the log, views and sizes (rc-plan), visibility, LOD, batch, sort, light and caster lists
  C-->>F: view plan table (in memory)
  F->>C: afterPlan: frame arena records and per-view rows (terrain patches, water grid, quads, UI layers)
  R->>C: execute()
  C->>C: pack, frame graph
  C->>G: writeBuffer, encode, submit, present
  R->>R: acquire views again (execute calls wgpu, which may grow memory)
```

**Phases and what each may write** (E3, R1). *Write phase* (from the first write after a `plan`, which opens the window with `frame_open`, to the next `plan`; before R55 it began at `beginFrame`): scene writers and
features' `sync` write staging columns, masks and the log; assets are declared. *`plan`*: the core reads and clears
the log; after it, the staging store is read-only until the next `beginFrame`. *`afterPlan`*: features write frame-arena
records and per-view rows only. A staging write here would be missed until the next frame, so dev builds assert after
`afterPlan` that the log is empty and every mask zero, and name the feature that wrote. *`execute`*: nothing written
from TypeScript. *Between frames*: queries and asset declarations only.

**The view plan table** (E4; its layout is `api-and-models.md`'s). Per planned view: handle, kind (canvas camera,
render texture, scene view, preview, thumbnail, probe capture), the camera row it came from, output rectangle, internal
size and drawn size (the size the frame draws at: `drawnSize.ts`'s rule applied to the internal size and the
dynamic-resolution scale), the scale itself, jitter, view and projection matrices and their previous frame's, frustum
planes, near, far, field of view, orthographic half-height, render origin, pass mask (which passes this view runs),
cascade count and splits. Per frame: draw and triangle totals, per-`LODGroup` visibility and level, batch counts.
**Who decides drawn size** (E19): `rc-plan`, from the tier's limits and a controller that reads `FrameDone` GPU times
from the result ring (ADR 0824's controller, 10 % headroom, ADR 0780 §2.3's max-size targets). It needs no culling
result. In the page build the GPU time is 2 to 4 frames old, as today; in the worker build it reaches the page-side
planner one frame later still, which the controller's smoothing absorbs (it already acts over many frames).

### 3.2 A staged frame, Babylon as guest

*(2026-12-25, ADR 0834: no hybrid stage is built after (b); the stages after it are revised by [core-frame.md](core-frame.md), and this section is kept as the record of the hybrid design.)*

Stage (c): Babylon still hosts the frame graph and presents; the core draws passes at seams. Stage (d): the core
hosts the frame graph and presents; Babylon draws the content not yet ported, into textures the core made and
Babylon wraps (`wrapWebGPUTexture`, which the engine already calls, `virtualShadowTask.ts`). *(Revised 2026-12, ADR
0831:)* the core draws a **group** of passes at one seam, not one pass at each; the sequence below is the proof's
single pass, kept as the protocol a group's seam follows. The groups, the frame's real order and the hand-over rules
are under "Groups" at the end of this section.

```mermaid
sequenceDiagram
  participant H as Host
  participant B as Babylon (guest)
  participant C as Core
  participant Q as GPU queue
  H->>C: plan() (as 3.1)
  H->>B: render(world)
  B->>B: passes before the seam into its encoders
  B->>H: seam task "cascades" reached (the core's task in place of Babylon's shadow task)
  H->>H: shared texture changed? compare GPUTexture identity per slot
  H->>C: importTexture(slot, handle, descriptor) only if changed
  H->>B: flushFramebuffer() (ends the pass, submits upload and render encoders, makes new ones)
  H->>C: executeSeam("cascades")
  C->>Q: own command buffer: the main light's cascades from the core's caster lists
  H->>H: acquire views again
  B->>B: render pass samples the core-made cascade atlas
  B->>Q: submit at end of frame, present
```

**What Babylon's source says about the seam** (checked in `node_modules/@babylonjs/core/Engines/webgpuEngine.pure.js`,
Babylon 9.32):

1. *`flushFramebuffer` recreates the encoders.* It ends the current render pass, finishes and submits the upload and
   render encoders, creates new ones, restarts the timestamp query on the new upload encoder and resets the bundle
   list (`:2382-2405`). So the seam needs no separate `_endCurrentRenderPass` call, and Babylon continues on fresh
   encoders after the core's submit. The engine already calls it mid-frame (`clusteredLightCulling.ts:222`) and wraps
   it (`gpuDraws.ts:52`), so the call is proven in this codebase. It is marked `@internal`; the Babylon upgrade
   checklist that already covers `_renderEncoder` covers it. Because the timestamp query restarts on each flush, the
   per-pass timer (ADR 0825) must close its open query before the seam; the proof's P2 check compares `passMs` keys.
2. *`WebGPUEngine` takes no outside device.* See section 2.2: the patch's external-device provider (R14).

Queue order across submits on one queue is submission order, so the core's work runs after everything Babylon
encoded before the seam. This is the only correct order available: wgpu imports textures but not command encoders
or buffers (`boot/README.md` §3, §4). The cost is one extra submit and two encoder creations per seam; the proof stage
measures it (section 8). Shared textures are re-wrapped when Babylon reallocates them (resize, a tier change's graph
rebuild); dynamic resolution draws inside max-size targets (ADR 0780 §2.3), so it does not reallocate. Injecting the
core's tasks into `BabylonFrame` touches its 81 task references (engineer's difference 10); that is task C2's work.

**Buffers the guest must read** (the VSM page table, lists and maps are read by Babylon's lit materials through
`rawStorageBuffer.ts`). They have to be core-made GPUBuffers exported to Babylon, because wgpu cannot import a
buffer. Whether wgpu 31's web backend can hand out a buffer's `GPUBuffer` is not verified. The proof's cascades need
only a texture the core makes and Babylon samples, so the buffer question moves with the VSM raster to stage (c),
whose first task (C1) checks it before any buffer-reading pass moves. If it can't, the staged period uses the raw-bindings backend on the web (ADR 0827 item 7's fallback,
already behind the device trait), and geometry the core draws is held twice on the GPU (section 6). *(Revised
2026-12, ADR 0831:)* no buffer crosses a hand-over in stage (c) as revised: the VSM raster leaves (c) (§11.2), and the
depth group below writes only textures. The first pass that needs a core-made buffer read by Babylon is in stage (d),
step d3 (the lighting inputs); the check is still made early in (c), because (d)'s plan depends on its answer.

#### Groups (revised 2026-12, ADR 0831)

**Terms.** A **hand-over** is one change of who records the frame's GPU work: Babylon to the core (its open commands
submitted, `flushFramebuffer`) or the core to Babylon (the core's command buffer submitted, Babylon continuing on fresh
encoders). A **seam** is the pair, one call into the core. A **group** is a run of passes that follow one another in the
frame's GPU order and that the core draws at one seam. A pass's **leftovers** are its draws of content the core does not
hold (skinned and morphed meshes, crowds, clusters, terrain, per-object meshes, static blocks, materials whose surface
the core cannot compose), which Babylon keeps drawing into the same target.

**What a hand-over costs, measured** (`proof.md` §3). GPU: about 0.3 ms on Night City High, the pass after the
boundary paying it (High with cascades: +0.21, +0.39 and +0.33 ms over three readings, one or two seams a frame;
`check2-high-fourth`, `-final`, `-seamstat-2026-12-24.json`); Low's readings sit at the noise (+0.17, −0.01). A seam
without the early flush was built and declined (R57): the cost moved onto the core's own pass. CPU: `coreSeamMs`
0.515 ms a frame on High and 0.530 on Low at the median (p99 0.805 and 0.780), so one seam costs 0.26 to 0.53 ms of page
CPU (`check2-*-seamstat-2026-12-24.json`; the stat cannot say whether a frame ran one seam or two). `coreSeamMs` is
counted inside `passesMs` (`frameStats.ts`), so the proof's `passesMs` deltas are net of it.

**The frame's order today** (one canvas camera; `frameGraph.ts` `addTasks` and `viewTasks`; the pass names are the
`passMs` keys of `check1-final-ab` and `check2-high-final-2026-12-24.json`). Tasks that record no GPU work (culling)
do not break a run.

| # | Passes | Drawn by today | Where it is added | Reads and writes | Group |
|---|---|---|---|---|---|
| 0 | distance field update, GI world lighting | raw kernels on Babylon's encoder | `addTasks`: `addDistanceFieldTask`, `addGiWorldTask` | write the distance field and GI world volumes, read only by GI's gather (#8) | moved after G1, the same picture (§11.2); G2 in (d) |
| 1 | every camera's clear; the geometry pass's depth clear | Babylon | `geometryPasses.ts` `addViewTargets` | | G1 clears the targets it draws (a clear load op). Babylon's other clears stay before G1: a Babylon clear right after a Babylon shadow render lands on the wrong target (`addTasks`' comment), and Babylon's moving leftovers follow G1 |
| 2 | shadow maps: the sun's cascades (`shadow0`; the proof's two seams `shadow0_core0`, `_core1`, R49), each shadowed spot and point light's plain map (`shadow1` …, ADR 0702) | Babylon; the core for thin-batch casters in the cascades | `shadowPasses.ts` `addShadowTask`, all lights in a row | write the maps; read by the colour pass and the fog | **G1, step c1** |
| 3 | cull | CPU only | `geometryPasses.ts` | | inside G1 |
| 4 | geometry pass `geometry0` (view depth, normals, linear velocity, blur velocity when motion blur is on, reflectivity, albedo, reactive in velocity's third channel when on: up to six colour targets and a depth buffer, `geometryPasses.ts`; its depth is the one the colour pass tests against, ADR 0743, so it is the frame's depth prepass) | Babylon, plus the cluster view's early draws | `geometryPasses.ts` `addGeometryPasses` | write the G-buffer | **G1, step c2** (the first camera only) |
| 5 | cluster late pass; depth-behind copy and write-back (only with meshes kept out of the scene depth, ADR 0663) | raw kernel; Babylon | `geometryPasses.ts` | read and write the G-buffer | after G1; G2 in (d) |
| 6 | DBuffer decals and their resolve (only with decals) | Babylon (decal meshes) | `viewTasks`, `framePasses.ts` | patch the G-buffer's normals and albedo | G2 (d), with the decals' content (D15) |
| 7 | planar reflection views (`render1000`, `render1001`), compose, mips | Babylon, lit | `viewTasks`, the planar provider | read none of the camera's targets; read by the colour pass only | moved to just before the colour pass (the same picture); G3 (d) |
| 8 | many lights (with the VSM page requests and the raster for its lights, `manyLights0 / vsm raster`), GI gather | raw kernels | `manyLightsTask.ts`, `giTask.ts` | read the G-buffer; write buffers Babylon's lit materials read | G2 (d) |
| 9 | 2D lights; the contact-shadow mask | Babylon; raw | `lights2DPass.ts`, `contactShadowPass.ts` | the 2D light textures are read by the colour pass only | 2D lights before the colour pass, G3; contact shadows G2 |
| 10 | virtual shadow maps `virtualShadows0`: mark, page work, raster, project | raw, on Babylon's encoder | `virtualShadowTask.ts` | read the scene depth; write the page table, pool and mask the lit materials read through `rawStorageBuffer.ts` | G2 (d) (§11.2) |
| 11 | ambient occlusion `ao0` | engine shader in a Babylon task | `viewTasks` | | G2 (d) |
| 12 | volumetric fog froxels `volumetric0` | engine | `volumetricFog.ts` | read the sun's shadow map | G2 (d) |
| 13 | hair prepass, colour pass `render0` (opaque, cutout, sky), decals | Babylon, lit | `scenePasses.ts` | | G3 (d) |
| 14 | subsurface, SSGI, SSR, fog apply | engine passes | `screenSpacePasses.ts`, `subsurfacePasses.ts` | | G3 (d) |
| 15 | scene colour copy and mips, transmissive and transparent queues, particles, half-res particles | Babylon | `scenePasses.ts`, `lowResTransparency.ts` | | G3 (d) |
| 16 | lens-flare occlusion, reactive mask, TAA or the upscaler | engine | `screenSpacePasses.ts` | read colour, depth, velocity | G4 (d) |
| 17 | post: exposure, bloom, chromatic aberration, depth of field, motion blur, finish, FXAA | Babylon post passes and engine shaders | `postChain.ts` | | G4 (d) |
| 18 | game UI; the editor's overlay | Babylon (GUI, utility layer) | `addTasks` (`canvasLayerTasks.ts`) | the canvas | UI with G4 (E1 moves into (d)); the overlay stays the editor's, (e) |

Two facts in that order shape everything below. The shadow maps and the first camera's geometry pass are already
adjacent: between them is only the cull, which records nothing. And after the geometry pass the frame alternates
between Babylon-drawn content (write-back, decals, planar views, 2D lights) and raw kernels whose buffers Babylon's
materials read, so no second run of core-drawable passes exists there until (d) ports that content.

**The rules a group follows.**
1. *Contiguous.* A group's passes are adjacent in the frame's GPU order; a pass that is absent from a frame (no decals,
   no write-back) does not break the run. Passes may be reordered to make a run only where the same picture follows:
   the reordered pass reads nothing the passes it crosses write, and they read nothing it writes (rows 0 and 7 and 9
   above, checked against `viewTasks`'s comments).
2. *Leftovers outside.* Babylon's leftovers in a group's passes are drawn outside the group: **after** the hand-over out
   when no later pass of the group reads that target (depth-tested opaque and depth-only draws give the same result in
   either order), **before** the hand-over in otherwise. A pass whose output a later pass of the group reads must be
   complete inside the group or before it.
3. *Caches keep their order.* A cached map (the cascade cache, R49; the local maps' face cache, ADR 0711 §2) is filled
   in the order: stale layers cleared, every still caster of both sides, the cache saved, every mover of both sides. The
   core owns the cache's clear, save and restore in a group (it copies within imported textures). Babylon's moving
   leftovers come after the hand-over out. Babylon's still leftovers for a layer the cache redraws this frame come
   before the hand-over in: on such a frame Babylon has work before the group; on every other frame it has none.
   *(Second pass:)* this needs each Babylon shadow task split into a half before the group (the stale layer's clear
   and its still leftovers) and a half after (its moving leftovers, clear off), where today a task clears and draws in
   one go (`shadowPasses.ts`; task C17, review RR-E10). Babylon's geometry task likewise skips its clear and the held
   batches on a core frame and still fires its after-task hooks (`viewDepthDrawn`, `clusterViewDepthDrawn`), which
   the cluster late pass reads (RR-E11). **From d1 the core starts the frame**, so nothing of Babylon's can run before
   the group: until d2 ports the still content kinds (static blocks, per-object meshes, clusters, terrain), a cached
   layer or face that must be redrawn while Babylon still holds still casters in it is left to Babylon whole for that
   frame (its `leave` bit), drawn after the hand-over out through Babylon's own cache path (`cascadeCache.ts`,
   `cascadeCopy.ts`, kept as that fallback until d2), into the same cache texture the core restores from. Frames that
   redraw no such layer, which are most frames with a still camera, keep the core's cache.
4. *Textures only in stage (c).* What crosses a hand-over is textures (wgpu imports them, R51) and values (view rows);
   no buffer crosses until (d) step d3 (§3.2, "Buffers the guest must read").
5. *One seam, one command buffer.* A group is one call, encoded into one command buffer and submitted before the call
   returns. *(Revised 2026-12, ADR 0831; second pass, to the ABI of `api-and-models.md` §4.5, layout revision 7:)* the
   call is `execute_group(group)` (R63); the masks block, at the core's own `seam_masks_ptr()`, holds two bitsets over **the group's pass rows** in row order, where a
   pass row is one cascade layer, one spot map, one point face, one cache copy, or the geometry pass. **`leave`** is
   written by the host after `plan`: the rows this frame leaves to Babylon, which the core neither clears nor draws.
   **`done`** is written by the core: the rows it encoded. Babylon draws every row not done whole, its clear on, after
   the hand-over out. Three rules on top of the ABI:
   - *The unit of fallback is a chain, not a row.* A cached layer's or face's rows (restore or stale clear, its
     stills, the save, its movers) are left or done together: a cache sequence half drawn by each side breaks rule
     3's order. The core decides readiness for every row before it encodes the first (the proof's "ready, or
     nothing", `passes/cascades.rs`, applied per chain instead of per frame), so `done` is known before anything is
     submitted.
   - *`done` reports what the core knew when it encoded*, nothing later. A WebGPU validation error or a lost device
     is reported asynchronously (`onuncapturederror`, `device.lost`), and a command buffer with a validation error runs
     none of its commands; neither can clear a `done` bit in the frame it happens. Those are §9's last row.
   - *A frame runs one group call while Babylon hosts* (stage (c)); from d1, where the core hosts, the frame makes two
     calls into the core (up to Babylon's slot, and from it to the end) around one Babylon slot. What is counted and
     gated is **hand-overs**: at most one each way (`Diagnostics.seams_last_frame` counts hand-over pairs).
6. *Every camera but the first stays Babylon's in (c).* A second camera's geometry pass follows the first camera's
   whole chain, so moving it would be a second seam. Preview insets and render textures keep Babylon's geometry pass
   until (d). *(Second pass, review RR-E3:)* **in d1 every camera's chain ends in G4.** Each camera's chain today ends
   with its post, its finish over the canvas and its UI (`frameGraph.ts` `addTasks`, the per-view loop), so moving only
   the first camera's tail would leave Babylon, core, Babylon, core in a split-screen frame. From d1 the frame runs
   every camera's Babylon work first, in camera order, then the core composes every camera's G4 in camera order; the
   graph keeps each camera's post inputs alive until G4 (the frame graph's texture reuse must not alias them), and the
   finishes blend over the canvas in the order they do today (task D23).
7. *The core's depth is never nearer than Babylon's colour pass (from c2; second pass, review RR-E1).* Babylon's colour
   pass tests less-or-equal against the geometry pass's depth with writes on (ADR 0743), so a held surface whose depth
   the core wrote one step nearer than Babylon's colour vertex computes is rejected: a hole showing the clear colour. A
   depth one step farther is harmless (the colour pass passes and writes its own value). The condition the picture needs
   is therefore one-sided; **the target is bit-equal depth**, which the engine already relies on between two Babylon
   programs (`Material.ForceVertexOutputInvariant`, `geometryPasses.ts`). The core meets it by: (i) **the same inputs, bit
   for bit**: the instance matrices from the same list Babylon's colour pass reads (rule 8), the camera's matrices as
   Babylon's `Float32Array`s of this frame with the jitter already in the projection (R50; `temporalAA.ts`), the render
   origin applied on the CPU before either sees a matrix (ADR 0786); (ii) **the same expression for the clip position**
   as Babylon's thin-instance vertex path (the world matrix from the instance columns, then the world position, then the
   view-projection, in Babylon's operation order), for each held vertex path; (iii) **`@invariant` on the core's position
   output**, which WGSL guarantees to give the same value as another program whose data and control flow for that
   output match. **The test** (task C29, written before the core's geometry pass is finished): the core's depth against
   Babylon's own geometry task's depth for the same batches in the same frame, read back and compared bit for bit; and
   ADR 0743's own check, the colour pass over a magenta clear, counting clear-colour pixels. **The fallback, in order:**
   (a) not bit-equal but never nearer: passes; (b) differences both ways: the core's geometry pipelines take a constant
   depth bias away from the camera (WebGPU `depthBias`, a few steps of the depth format; positive, since the
   engine's depth is not reversed, §10), so its depth is never nearer: every held surface still passes the colour pass, which
   writes its exact depth over it, and the only cost is early rejection lost within that sliver; (c) a vertex path for
   which neither holds (a content kind of d2: skinning, morphs, wind, terrain) stays a Babylon leftover in the geometry
   pass, as a material the core cannot compose does; (d) only if the plain static thin batches themselves fail (b) does
   c2 stop and the geometry pass wait for the colour pass (owner decision M3 (b), R60). The same test runs per content kind
   in d2.
8. *One visibility answer feeds both renderers (second pass, review RR-E2).* On any frame where the core draws a pass
   that a later Babylon pass depends on (the geometry pass before Babylon's colour pass, from c2), the instances, levels
   and crossfade values both draw come from one answer, the core's. Two answers can differ (LOD selection, hysteresis and
   crossfades run on the real-time clock and moved to Rust in (b), `proof.md` §2's caveat), and a difference is a hole
   or a surface in depth that colour never shades. So from c2, on a row where the geometry pass ships on, the main
   view's lists feed Babylon's buffers from the core whatever (b)'s per-row default was (§11.2 item 2), and that row
   pays the main view's adapter (§11.1).
9. *Both renderers agree on a mirrored instance's winding (second pass).* The core draws an instance whose matrix
   mirrors with the other front face (R54); Babylon's adapter today draws a mirrored thin instance back-faced. In the
   cascades that was a difference of shadows; between the core's geometry pass and Babylon's colour pass it is a hole
   (Babylon's back faces lie behind the core's front-face depth). The adapter's defect named in R54 was fixed on
   2026-12-24 (`fda2cab40`; captures in `proof-data/mirrored-thin-instance-*.png`), so both draw the front faces; c2's
   test set keeps a capture of a mirrored batch through both renderers (R68).

**The groups.**

| Group | Passes, in order | Stage | Hand-over in | Hand-over out | What crosses | Babylon before / after |
|---|---|---|---|---|---|---|
| **G1, the depth group** | the core's clears of its targets; the sun's cascades (cache restore or stale-layer stills, save, movers); each local light's plain map, spot or point face by face (its cache likewise); the first camera's geometry pass, for the batches whose surface the core composes | (c): step **c1** the shadow maps, step **c2** the geometry pass joins | before the first shadow task, after Babylon's remaining clears (row 1) and, on a frame that redraws a cached layer, its stale-layer clears and still leftovers | after the first camera's geometry pass, before its cluster late pass | **In:** imported textures: the cascade map (`depth32float` array, R51), the cascade cache's copy, each local map (2D, or a cube), the G-buffer's colour targets (up to six, as the plan asks) and its depth, the material alpha and surface textures (import slots, host-allocated, with a release call from stage (b): `api-and-models.md` §4.5 revision 6; second pass). View rows: cascade and local-light matrices from Babylon's generators in this frame (R50's rule extended), the camera's matrices with this frame's jitter and viewport sub-rectangle (`ViewportScale`), the previous view-projection and jitter, the render origin's shift since the last frame. **Out:** the same textures, written. No buffer either way | **Before:** the clears of targets G1 does not draw; on a frame that redraws a cached layer, the stale layers' clears and Babylon's still leftover casters. **After**: Babylon's moving leftover casters (load), its leftover geometry draws with its clear skipped (load), the cluster late pass, write-back, then the rest of the frame |
| **G4, post and finish** | lens-flare occlusion, reactive mask, TAA or the upscaler, the post chain, finish, the game UI; *(second pass)* for every camera, in camera order (rule 6) | (d), step d1, when the core starts hosting the graph and presenting | after the last Babylon pass of the frame (every camera's) | none: the core presents | colour, depth, velocity and exposure textures of every camera; the canvas texture | Babylon's slot ends before it |
| **G2, the lighting inputs** | cluster late pass, write-back, DBuffer and resolve, distance field, GI world, many lights, GI gather, contact shadows, virtual shadow maps, ambient occlusion, volumetric froxels | (d), step d3, joining G1's end | (G1's) | before the planar views (moved), the 2D lights and the colour pass | textures, and **buffers Babylon's lit materials read** (VSM page table, pool and mask; many-lights and cluster lists; GI): needs the buffer export or the raw-bindings backend | G1's passes must have no Babylon leftovers first (rule 2: G2 reads the finished depth and shadows): step d2 ports the content kinds that cast or write the G-buffer |
| **G3, colour** | planar views, 2D lights, hair prepass, colour pass, decals, subsurface, SSGI, SSR, fog apply, scene colour copy, transmissive and transparent queues, half-res particles | (d), step d4: the material port | | | | this is Babylon's slot through (d); it shrinks to nothing |

**The order the groups move in, and why.** G1 first, the shadow maps before the geometry pass: the cascades and their
seam exist already (the proof), the shadow maps need only the depth and cutout shaders the proof built, the move turns
the proof's two seams into one, and a failure is easy to place. The geometry pass joins G1 second: it needs the
surface half of the material system for geometry outputs (§11.2), and it is the first pass that pays on Night City High
(§11.1). In (d) the core takes the frame's tail next (G4: textures in, the canvas out, no materials, and the core then
presents, which the worker needs), so Babylon's work is one slot in the middle of the frame: one hand-over each way. The
content kinds that write depth come next (d2), so that G1 has no Babylon leftovers and G2 can join it (d3); the
colour group (d4) is last because it is the material port. At every step a game frame has at most one hand-over each
way.

**What blocks a pass from joining a group.** A Babylon-drawn pass between it and the group (rows 5, 6, 7, 9 until their
content is ported, or until they are moved where the same picture allows); a buffer only Babylon or the engine's raw
code makes that the core would have to write and Babylon read (rows 8, 10, until the buffer export is answered); a
later pass of the group reading a target with Babylon leftovers (rule 2); a second camera (rule 6).

**Where the hand-over in has little to flush.** With row 0 moved after G1 and the first camera's clears done by the
core, Babylon records before G1 only the clears of other targets (a frame with one camera has none it needs before
G1 but its planar and preview targets) and, on a frame that redraws a cached layer, its still leftovers. Whether a
boundary with almost nothing before it still costs GPU time is not known (R57 showed only that skipping a flush moves
the cost; §12); it is the first measurement of step c1. A clue for that question: Babylon's own frame already submits
mid-frame, where its clustered lights update their data (`clusteredLightCulling.ts:222`), so a submit boundary alone
may not be the cost.

### 3.3 Pipeline warm-up, at load and at a tier change

```mermaid
sequenceDiagram
  participant H as Host (loading screen or canvas cover)
  participant C as Core
  participant P as rc-pipelines
  participant D as GPU process
  H->>C: warm(items) from ADR 0080's warm sets, or the new tier's
  C->>P: request keys (dedupe by key, modules by text hash)
  loop each frame until drained
    P->>D: up to 2 createShaderModule, up to 2 createRenderPipelineAsync
    D-->>P: futures resolve (Ready or Err)
    P->>C: results to the result ring (made, failed, gap)
    C-->>H: progress (done, total) for ADR 0616's shaders phase
    P->>P: longest rAF gap over 100 ms? then 1 a frame, under 40 ms for 30 frames? back to 2
  end
  C-->>H: drained, a frame drew that compiled nothing
  H->>H: readiness resolves, at a tier change the cover lifts (gap 17)
```

At a tier change the World is held and the last picture shown, as today (`BabylonRenderer.ts:696-702`).

### 3.4 Device loss

```mermaid
sequenceDiagram
  participant D as Browser
  participant H as Host
  participant C as Core
  participant B as Babylon (staged period)
  participant G as Game
  D-->>H: device.lost (reason)
  H->>C: deviceLost() (drop every GPU object, assets to NeedsUpload)
  H->>B: device lost (its initAsync awaits the provider, R14, and rebuilds on the host's new device)
  H->>G: loading screen up, World held
  H->>D: requestAdapter, requestDevice (0 s, 1 s, 5 s)
  alt device back
    H->>C: deviceReady(device)
    C->>C: recreate targets, re-upload kept CPU copies (generated content, picking geometry), re-fetch textures and the rest through the host (R12), re-warm pipelines
    C-->>H: warm drained
    H->>G: loading screen down
  else third failure
    H->>G: Graphics.deviceState = "unavailable", event
  end
```

### 3.5 A synchronous picking query

```mermaid
sequenceDiagram
  participant Ed as Editor or script
  participant Q as rc-query (core in the page build, page-side module in the worker build)
  Ed->>Q: raycast(origin, dir, layerMask)
  Q->>Q: entity boxes from the staging store rows, dirty rows' bounds recomputed now (R10)
  Q->>Q: candidates by box, nearest first
  Q->>Q: triangle test on kept positions and indices (BVH built on first query per mesh)
  Q-->>Ed: entity, submesh, distance, or none
```

Skinned and GPU-deformed meshes are hit by their bounds, as today (`babylon/editorViewport.ts:379-385`). An exact
pixel pick is the asynchronous id pass below.

### 3.6 An asynchronous readback

```mermaid
sequenceDiagram
  participant F as Feature or editor
  participant C as Core
  participant G as GPU
  participant H as Host
  F->>C: request(kind, token) (exposure, pick id, cluster id, counters)
  C->>G: copy into a readback slot (3 slots a kind), then mapAsync
  Note over G: 2 to 4 frames
  G-->>C: map resolved
  C->>C: record to the result ring (kind, token, frame, payload), slot freed
  H->>C: drainResults() at the next frame's start
  H-->>F: callback with the payload and its frame number, results older than 8 frames dropped
```

## 4. Threading and state ownership

**Owners.** The ECS owns transforms and world matrices, 64-bit included (ADR 0012, 0786); the writer converts them to
32-bit render space relative to the snapped origin, as the GPU sees them today (ADR 0786 §3). The staging store
belongs to the writer between frames and to the core inside `plan`. Everything after the sync point (extracted
instances, draw lists, the frame graph's resources, pipelines, GPU assets) belongs to the core alone. Features own
their arena records until `execute` returns.

**Page build (ships first).** One thread, direct calls. The staging store is a region of the core's memory, written
through typed-array views and read in place, the cheapest variant measured (`shared-memory/README.md` Q1: 11.4 ms
against 14.7 ms copying every column, at 1M entities).

**Worker build (no redesign).** The browser does not let the page thread block on a worker (`Atomics.wait` is not
allowed there), so "plan, features, execute" cannot be one synchronous exchange across threads. The split that
survives is already in the crate list:

- On the page: the writer, the staging store with its masks and written-row log, `rc-plan` (views, sizes, frusta: cheap, and what the
  features need) and `rc-query`, in a small page-side wasm module built from the same crates.
- In the worker: everything else. Culling and LOD for core content, batching, the frame graph, the device.
- Each frame the page packs the logged rows (the columns their masks name; Rust `memcpy`, in the page-side module) and
  the arena into a transferable packet and posts it. The worker applies it at its sync point and draws. It never
  queues more than one packet: a new packet replaces an unread one, and the replaced packet's rows are merged by OR-ing
  their masks, so no change is lost (R4). The pack and apply functions are generated from the column descriptors.

Plugin features that needed per-object visibility results (the meshes feature's `prepareViews`) are core content
after stage (b), so no feature on the page needs culling results. Features never touch GPU objects in either build
(contract A15). The worker build is an owner decision, priced at about 6 person-weeks (rulings, owner list 2).
*(Revised 2026-12, ADR 0831: decided. The worker build is in scope and comes as early as its dependencies allow; see
"The worker build after the proof" below.)*

**Two transports, one layout** (R11). Both keep view planning and queries in the page-side module. Proof check P3
tests both under Tauri's web view. *T2, transferred packets* (default): needs no cross-origin isolation, costs a copy of
the changed rows on the page (10,000 rows with every column changed × 296 B = 3.0 MB a frame, about 0.3 ms, est.; a row that only moved sends its 64 B matrix and its mask). *T1, a
`SharedArrayBuffer`* staging store: zero copy on the page, needs COOP `same-origin` and COEP `require-corp` (or
`credentialless`) on every host: the web export's server (`serve.mjs`), Tauri's custom protocol (unverified, proof
check 3), Android WebView (unverified). The worker build also needs WebGPU on an `OffscreenCanvas` in a worker, on
every host. Isolation also gives `performance.now()` its 5 µs step (`draw-path/README.md`, Method); benchmarks need it.

**The worker build after the proof (revised 2026-12, ADR 0831).** The proof's check 3 passed under Tauri's web view
(`proof.md` §4): frames present from a worker with one frame of added latency, never two; a T2 packet of 10,000 changed
rows costs the page 0.150 ms at the median (0.370 at p99); `crossOriginIsolated` is true with the proof's headers and
the shared-memory consumer runs; paced frames spend 0.00 % of their time in long frames against 24.75 % unpaced.

*Hybrid frames and the worker cannot share a frame.* A hybrid frame (stages (c) and (d)) has Babylon and the core
recording into the same textures on one `GPUDevice`, with a submit order between them (§3.2). A `GPUDevice` and the
objects made from it belong to the thread that made them: WebGPU as shipped in Chromium neither transfers nor shares a
device between a page and a worker (sharing a device across threads is a proposal, not shipped). *(Second pass,
review RR-E7:)* the groups plan already rests on this, so it is confirmed in stage (b), not at the worker's start: a
page on Edge 159 and WebView2 posts a `GPUDevice` and a `GPUTexture` to a worker and records the error, written to the
build log before c1 (task B22). If either can be posted, this section is reopened before c1 is planned. A core in a worker would need its own device,
and textures do not cross devices, so Babylon on the page could neither sample what the core drew nor draw into the
core's targets. Moving Babylon into the worker too was considered and rejected: Babylon's side of the frame reads the
engine's objects on the page (the 150 adapter files, the material library, the features that hold `Scene`, the GUI),
so it would mean running the engine's whole render side, or the game, in the worker.

*So the worker ships when Babylon stops drawing in a game frame:* after stage (d)'s last step, before stage (e)'s
editor work. The revised order calls that point **stage (w)** (§11). *(Second pass, review RR-E6 and owner decision
M9:)* that is when it **ships**, not when it is built. Most of its machinery needs only a frame the core draws alone
and presents, which the core's own test frames give long before a game's frame is the core's; see "What can be built
before Babylon leaves" below the table. It depends on:

| # | Dependency | Why | Where it lands |
|---|---|---|---|
| W1 | No Babylon draw in a game frame: every content kind, the materials, lights and shadows, fog and sky, probes and planar views, post | Babylon must be on the core's device, so on the core's thread | (d), steps d1 to d4 |
| W2 | The raw-GPU kernels (14,134 lines in 38 files) as passes the core runs | they record on Babylon's device and encoder today (`virtualShadowTask.ts`, `manyLightsTask.ts`, `giTask.ts`, `crowdDraws.ts`, `gpuParticles.ts`) | (d), D8a to D8c, in step d3 |
| W3 | The game UI off Babylon's GUI, painted on the page and handed to the worker as a host texture (channel 11: an `ImageBitmap`, one frame) | Babylon's GUI draws in the frame today (row 18 of §3.2) | (d), step d1 (E1 moves into (d), §11.2) |
| W4 | The page-side module: `rc-plan`, `rc-query`, the staging store, built without GPU crates | the page plans views and answers queries without waiting on the worker | (b): B10, B16 (shape), verified as the page build's planner |
| W5 | The packet path: `packet_pack` and `packet_apply` generated from the column descriptors, a replaced packet merged by OR-ing masks | the worker's only input | (b), as a round-trip oracle test (pack, apply, the stores equal) |
| W6 | Cross-origin isolation in the **product's** hosts, for T1 only | the proof set the headers in `src-tauri/tauri.proof.conf.json`; the product's `src-tauri/tauri.conf.json` has `security: { csp: null }` and no COOP or COEP; the export's server and its generated desktop app were not checked | a check in (c); the headers only if the owner takes T1 (owner decision, contracts file) |
| W7 | WebGPU on an `OffscreenCanvas` in a worker on every host the worker build ships on | verified on Edge and WebView2 (the proof); not on Android WebView | the test frame from c2 on the desktop hosts; Android keeps the page build until checked |
| W8 | A worker restart and the device-loss path | §9's row "worker died" | C1 (loss v1), D20; the worker's own restart built from c2 on a test frame (second pass) |
| W9 | Pacing's policy: the worker waits on `onSubmittedWorkDone`, two frames in flight; `maxFramesInFlight` and `FrameDone` in the ABI | §7.4 | built from c2 and gated on the synthetic load there; shipped and gated on a game at (w) (second pass) |

W4 and W5 are built early and earn their keep in the page build (live queries, the oracle), so stage (w) itself is the
canvas in the worker, the host-texture handoff, the page-side module wired as the only planner, the pacing policy and
the test matrix (the engineer prices it from the 5.6 pw option and the 1.5 to 2 pw of pacing, less W4 and W5).

*What can be built before Babylon leaves (second pass, review RR-E6).* The engineer's task ids are `api-and-models.md`
§11.6.1's (W1 to W9′, a different list from the dependencies above). The rule: a piece can be built and tested before
d4 when a frame the core draws **alone and presents** exercises it; it cannot when only a game's own frame does.

| Piece (engineer's task) | Needs | Earliest | Tested on |
|---|---|---|---|
| The core in a worker on an `OffscreenCanvas`, presenting (W1) | the device path (C1) and the core's own frame graph (C6, frame graph v0, in c2); the proof's worker page already presents a trivial pass. In the worker the core makes its own device, so it asks for the adapter's features and limits as `sharedDevice.ts` `deviceDescriptor` does (contract CR-E6: the geometry pass's six targets exceed WebGPU's default colour-attachment bytes) | c2 | a core-only test frame in an exported build (the proof's stamp method), not a game |
| Worker restart and device loss in the worker (W5′) | W1; the core's loss path (C1) | c2 | the test frame: a killed worker and a lost device recover |
| Pacing policy (W4′): `max_frames_in_flight`, `FrameDone`, the worker waiting on `onSubmittedWorkDone` | W1; the packet merge (B17) | c2 | **the pacing gate on the proof's synthetic load** (1.5 refresh periods), exactly as the proof measured it |
| Export and loader choosing the worker build (W8′); input, resize and visibility forwarding (W9′) | W1 | c2 | the test frame in an exported build, under Tauri and in Edge |
| Host textures and the UI canvas as `ImageBitmap`s (W3) | W1, **and the game UI off Babylon's GUI (E1, step d1)** | d1 | the UI layer painted on the page, drawn by the core in the worker |
| The page side wired as the only planner, a game's writers into the page-side store (W2) | every content kind of the game drawn by the core (d4) | d4 | a game |
| The test matrix (W6′) and the stage gate on Night City (W7′) | W2 | d4 | the exported game |

What this does not change: no player runs the worker build before d4. The machinery built early is tested every
step on the core's test frames by a job of its own (task W10, R66; so it does not rot while (d) changes the core's frame), and the pacing gate is met on
the synthetic load before d4; on a game it is met only at (w)'s exit.

*Is there an earlier landing that ships?* Only one: a game whose every content kind, material and pass the core
already draws could run core-only, and so in the worker, before d4 (owner decision M8 (b)). The packages a game
needs land at different steps: a 3D lit game needs d4's lighting and material packages (D4, D9″, D13), so it gains
nothing over d4; a 2D game (sprites, tilemaps, 2D lights, post, UI: D16, D11a, E1) could qualify once those are built,
which the plan does beside (d) on the core's test frames, so mid-d4 at the earliest. It costs a load-time choice of
renderer per World, two full paths to test, and a switch a player can notice; both authors recommend against it (M8). **Owner's words honoured:** "as early as what they depend on allow" is met for the
machinery (from c2) and for the pacing gate on synthetic load (from c2); for shipping, the dependency is real and
ends at d4.

*The editor stays a page build.* Its scene view, picking, gizmos and previews read and draw on the page every frame
(previews are surfaces of the same core, §2.5); the worker build is the exported game's (an owner decision, the
contracts file).

**Staleness bounds.** Page build: none; the frame drawn is the frame written. Worker build: the worker draws frame N
while the page runs N+1, one frame of added latency, Unreal's game and render thread split. Queries are live (R10):
they read the page's own rows and recompute the bounds of dirty rows on demand, so they see every write made before
them; data derived from rendering (GPU picks, exposure) is at most one frame older in the worker build.

**The wasm memory growth rule** (R1, R2). Growing memory detaches every view; writes through an old view are dropped
without an error (`shared-memory/README.md` Q2).
1. `beginFrame(capacities)` is the only call that grows memory on purpose: it reserves the store's rows, the frame
   arena and `plan`'s scratch from the capacities the host passes. `reserve*` and asset declaration may grow too, and
   run only before `beginFrame` or between frames.
2. `plan`, queries and arena writes allocate nothing. `execute` and `executeSeam` call wgpu, which allocates in linear
   memory while it encodes, so they may grow it although the core reserves heap headroom to make that rare.
3. Views are re-acquired after every export that calls wgpu or can allocate, at one check each (`memory.buffer !==
   cached`, 0.45 ns; per-element checks cost 9 ns and are banned). No view is written between `execute` and the next
   `beginFrame`. The generated may-grow list (from the descriptors) names those exports, and the host's one
   `acquire()` (contract A24) is called after each.
4. Arenas grow in large steps (section 5), never inside a write window. Growing by 1 GB took 2.03 ms (Q2).
5. Debug builds check the buffer after every core call and count `viewsDetached`; a non-zero count fails tests.
6. Large reservations use fallible allocation, so running out of memory returns an error at `beginFrame` instead of
   aborting mid-frame.
7. **Babylon's thin-instance buffers** (stage b, R17) are given typed arrays over the core's per-pass instance output.
   Babylon keeps references to those arrays, so after growth the host re-points them (`thinInstanceSetBuffer` with
   the new view) in the same `acquire()` step, before Babylon draws. A dev check compares each batch's array buffer
   with `memory.buffer` before the render.

The worker build's page-side module follows the same rule. The worker's own memory is never viewed from the page.

## 5. Timing and constants

### 5.1 Budgets per tier, derived from the profile

ADR 0824 decision 4 sets the page thread's budget: 15 ms for a 60 fps tier, 30 ms for a 30 fps one. The renderer's
budget is that minus the rest of the thread. The rest is taken from the profile's rows "browser", "plugins", "engine:
other", "other", "GC" and "the sample's scripts", and scaled to bench ms by the profile's inflation *f* = (profile
non-idle + idle) / bench frame p50, assumed uniform across categories (the premise reviewer made the same assumption
with a different denominator).

| Sample, tier | Rest of thread, profile ms | Frame, profile ms | Bench frame p50 | *f* | Rest, bench ms | Renderer budget = thread budget − rest |
|---|---:|---:|---:|---:|---:|---:|
| Night City, Low | 2.17+1.23+0.92+0.89+0.25+0.11 = 5.57 | 27.95+0.91 = 28.86 | 23.1 | 1.25 | 4.46 | 15 − 4.46 = 10.5 |
| Night City, High | 1.76+1.36+1.11+0.80+0.23+0.12 = 5.38 | 27.21+0.74 = 27.95 | 23.1 | 1.21 | 4.45 | 15 − 4.45 = 10.5 |
| Night City, Ultra | 1.75+1.35+1.14+0.84+0.19+0.15 = 5.42 | 29.43+0.46 = 29.89 | 26.6 | 1.12 | 4.84 | 30 − 4.84 = 25.1 |
| Tech demo, Low | 2.35+1.45+1.87+0.59+0.12+0.07 = 6.45 | 17.09+5.24 = 22.33 | 20.0 | 1.12 | 5.76 | 15 − 5.76 = 9.2 |
| Tech demo, High | 2.72+1.97+2.60+0.77+0.23+0.12 = 8.41 | 25.36+0.16 = 25.52 | 20.5 | 1.24 | 6.78 | 15 − 6.78 = 8.2 |
| Tech demo, Ultra | 2.28+2.26+2.86+0.87+0.19+0.12 = 8.58 | 27.79+0.07 = 27.86 | 23.9 | 1.17 | 7.33 | 30 − 7.33 = 22.7 |

The check that *f* is sound: Night City High's renderer-side rows (adapter 10.02, Babylon 6.02, neutral 3.87, native
calls 1.92 = 21.83 profile ms) divided by 1.21 give 18.0 ms against the bench's 18.3 ms renderer CPU. The "plugins" row
includes plugin render features, which the renderer clock also covers, so the rest is slightly overstated and the
budgets slightly tight.

**Gates: a budget per sample and tier** (R19; replaces the single 8.0 ms gate, which the model missed on Night City
High, engineer issue 3). Renderer CPU is `Graphics.frameStats.cpuMs`, page build, LudumVitae, 1080p, frame limit off,
p50. Each end-of-(d) budget is the lower of ADR 0824's thread budget less the rest (the table above) and the model's
renderer CPU at the proof's pass bar *s* = 1.8 (section 7.1, rounded up to 0.5 ms). So every budget is one the model
meets whenever the proof passes; none is one the model misses. Medium was not profiled; it takes High's budget.

| Sample, tier | Thread budget − rest | Model at *s* = 1.8 | **Renderer CPU budget** | Page thread, page build (model *s* = 2 / 1.8) | Page thread budget | Worker build page thread (model) |
|---|---:|---:|---:|---:|---:|---:|
| Night City, Low | 10.5 | 7.7 | **8.0** | 11.8 / 12.2 | 15 | 6.5 |
| Night City, High (and Medium) | 10.5 | 9.4 | **9.5** | 13.4 / 13.9 | 15 | 7.5 |
| Night City, Ultra | 25.1 | 11.0 | **11.0** | 15.2 / 15.8 | 30 | 8.3 |
| Tech demo, Low | 9.2 | 3.9 | **4.0** | 9.5 / 9.7 | 15 | 7.2 |
| Tech demo, High (and Medium) | 8.2 | 7.7 | **8.0** | 14.2 / 14.5 | 15 | 9.3 |
| Tech demo, Ultra | 22.7 | 8.9 | **9.0** | 15.8 / 16.2 | 30 | 10.2 |

Other gates: render work left in TypeScript ≤ 3.0 ms on every row (section 7.3; the model gives 1.1 to 3.0); p99
stated, and ≤ 1.5 × budget (ADR 0824's proposed pass rule); worker build page thread ≤ 10 ms on 60 fps tiers and
≤ 12 ms on Ultra. The tightest row is the tech demo's High: its thread is 14.5 ms at *s* = 1.8 and passes 15 ms only for
*s* ≥ about 1.6 (est.); below that its page build misses ADR 0824 and the worker build (9.3 ms) is the answer. The
intermediate gates per stage are in section 11.1.

**Budgets for the core's own calls** (E10), Night City High at the end of (d), page build, bench ms (est. from the
model's core share, 4.7 ms of work plus 1.6 ms of WebGPU calls): `plan` ≤ 2.0 ms; `execute` ≤ 4.5 ms (encode, frame
graph, uploads and the native calls); TypeScript writers plus `afterPlan` ≤ 3.0 ms. **Clocks:** renderer CPU and the
page thread by `performance.now()` in the host (as `BabylonRenderer.ts:555,849`); `plan` and `execute` by the same clock
around each export (the core's `coreMs` when it becomes public, R23); GPU time by timestamp queries (ADR 0825, 65.5 µs
steps without Edge's developer flag).

### 5.2 Constants

| Constant | Value | Why |
|---|---|---|
| `ABI_VERSION` | one `u32`, the hash of `myco-wire`'s descriptors (R3) | checked at instantiate; a mismatch fails start |
| Handles | 22-bit index, 10-bit generation; FIFO free list; a slot retired when its generation reaches 1,023 (R6) | 4,194,304 rows, 42 × the 100,000-entity design point; retiring makes a stale handle alias nothing |
| Handle supply | `create` falls back to an allocation that succeeds while reserved capacity remains; loaders reserve a scene's count before the frame (R7) | a 20,000-drawable level appears in one frame, not 79 |
| Pipelines started a frame | 2; 1 after a rAF gap over 100 ms; back to 2 after 30 frames under 40 ms | two a frame: 200 pipelines in 9.0 s, longest gap 220 to 240 ms (`boot/README.md`, async table) |
| Shader modules made a frame | 2 | 13 ms of GPU-process work each (`boot/README.md` §3) |
| Pipelines compiling at once | 8 (est.) | keeps the GPU process's queue short |
| Frame-gap gate while compiling | 250 ms (ADR 0827 gates) | watchdog acts at 100 ms |
| Result ring | 64 KiB of `wire_record!` records, fixed stride per type (R5) | about 4,000 records a frame of headroom (est.) |
| Error ring | 16 KiB, never overwritten; full means further errors are counted only | errors must survive |
| Readback slots | 3 per kind | 2 to 4 frames in flight |
| Readback result age limit | 8 frames | stale after a hidden tab |
| Staging store start capacity | 16,384 rows a kind, growing × 1.5 at `beginFrame` | tech demo's harbour view lists 1,369 instances (ADR 0740) |
| Frame arena | 4 MiB, doubling at `beginFrame` up to 64 MiB | per-frame feature records (est.) |
| Initial wasm memory | 64 MiB; reservations in 64 MiB steps | growing 64 MB took 0.06 ms (Q2) |
| Core memory ceiling | 1 GiB desktop, 256 MiB on Android (est.) | below the 4 GiB cap; Android measured by item 9's record |
| Device request retries | 3, at 0 s, 1 s, 5 s | then unavailable |
| Seams a frame, staged period | ~~at most 4~~ (revised 2026-12, ADR 0831) **1** in a game frame: one hand-over each way (§3.2); the proof's cascades ran 1 or 2 | each costs about 0.3 ms of GPU time on High and 0.26 to 0.53 ms of page CPU (`proof.md` §3) |
| Frames in flight, worker build | 2 | the pacing of section 7.4 |
| Thumbnails a frame | 1, at most 2 ms renderer CPU (est.) | pre-empted by the game view |
| Panic message buffer | 4 KiB | read after a trap |

## 6. Memory

**Scene store.** One row per drawable, 296 B (the column sum in `api-and-models.md` §3.3, which owns the layout, R25: world
and previous-world matrices 128, local and world bounds, mesh, material range, flags, masks, LOD, sorting, lightmap,
probe, fade, per-object params, entity; the hot set a culling loop reads is 43 B) plus
small tables for submeshes, lights, cameras, probes, decals and per-frame settings (contract A4). The core keeps last
frame's matrices itself, for velocity (ADR 0737's batches supply them today).

| Scene | Drawables | Staging store | Worker build: page store + worker copy | Per-view instance output (80 B × visible × 6 views, worst) | Picking geometry |
|---|---:|---:|---:|---:|---:|
| Tech demo | 2,000 (est.; harbour 1,369, ADR 0740) | 0.6 MB | 1.2 MB | 1 MB | per 1M triangles 18 MB (est.: 12 B a vertex at 0.5 vertices a triangle, 12 B of indices) |
| Night City | 20,000 (est.; not counted) | 5.9 MB | 11.8 MB | 9.6 MB | as above |
| 100,000 entities | 100,000 | 30 MB | 59 MB | 48 MB | as above |

**CPU asset copies.** Positions and indices are kept for picking (in `rc-query`; the page-side module in the worker
build). Full vertex streams and textures are dropped after upload and re-fetched from their source on device loss:
from the browser's cache or Tauri's files, through the host. That keeps textures out of wasm memory entirely.
Generated content (terrain patches, procedural meshes) is kept, since it has no source to re-fetch.

**GPU memory in the staged period.** Geometry both Babylon and the core draw is held twice, unless the core can export
`GPUBuffer`s for Babylon to bind (section 3.2). The proof stage's cascades draw every cascade caster, so from the
proof's seam check through stage (c) caster geometry is doubled: tens to a few hundred MB on Night City (est.; its
geometry size was not measured; P1 counts it). Stage (b) doubles nothing: it changes only who builds Babylon's
instance lists. Texture bytes are never kept in CPU memory (R12).

**Limits.** wasm32 caps memory at 4 GiB (`shared-memory/README.md` Q2: 65,536 pages accepted, 65,537 rejected). The
desktop ceiling of 1 GiB leaves the 100,000-entity scene (about 145 MB with the worker copy and picking geometry
for 2M triangles, est.) far below it. On a 2 GB Android device the browser grants an unknown amount; the core starts at 64 MiB, grows in 64 MiB
steps, and item 9's record measures the largest arena a real device grants before Android is a target.

## 7. Performance model

### 7.1 Where the renderer's milliseconds go, and where they go after (end of stage d)

**Method.** Rows are `profile-split.md`'s self times (profile ms). "Core" rows are divided by the in-place speed-up
*s* of moved code. **The speed-up is assumed, scalar and unmeasured on engine code** (R18): *s* = 2 is the synthetic
culling loop's in-place figure (`shared-memory/README.md` Q1: consume at 100,000 entities 1.11 ms in Rust against
2.20 ms in TypeScript), measured without SIMD on that loop; the proof stage reports moved engine code both scalar and
with SIMD (R15). The band is *s* = 2.5 to 1.8 (1.8 is the proof's pass bar). **Profile to bench:** each sample and
tier is scaled by its own measured ratio, bench renderer CPU / profile renderer rows (adapter + Babylon + neutral +
native calls): Night City Low 19.8 / 22.38 = 0.885, High 18.3 / 21.83 = 0.838, Ultra 21.2 / 24.01 = 0.883; tech demo
Low 8.4 / 10.63 = 0.790, High 14.7 / 16.95 = 0.867, Ultra 17.2 / 19.20 = 0.896. This anchors every row to its own
measured renderer CPU; on Night City High it is 1 / 1.19, within 2 % of section 5.1's *f* = 1.21, and not the 0.67 an
earlier review used (R18).

**Night City High** (profile ms):

| Today | | Design | After, *s* = 2 |
|---|---:|---|---:|
| Bridging: `drawStamps` 0.72, `replayedDraws` 0.33, `drawBundles` 0.09, `steadyMaterials` 0.13, `steadyDraws` 0.05 | 1.32 | deleted (ADR 0735, 0737 obsolete) | 0 |
| Babylon's per-object bookkeeping: `abstractMesh` 0.26, `boundingBox` 0.31, `node` 0.15, `transformNode` 0.10, `math.vector` 0.31, `scene` 0.21 (est. attribution) | 1.34 | deleted at (d) | 0 |
| Babylon's per-pass and per-draw bookkeeping (Babylon's 6.02 less device work and per-object) | 3.17 | deleted, pass by pass, in (c) and (d) | 0 |
| Babylon's device work: `uniformBuffer` 0.42, `webgpuEngine` 0.31, `effect` 0.23, `webgpuCacheBindGroups` 0.19, `webgpuPipelineContext` 0.16, `buffer.align` 0.12, `webgpuCacheTextureView` 0.08 | 1.51 | core: one view buffer a pass, bind groups by change rate | 0.76 |
| **The core's own per-draw cost** (engineer issue 5): version compare, bind-group lookup, instance range; 0.5 µs a draw (est.) × 226 draws | — | new | 0.11 |
| Syncing renderers: `meshes` 1.55, `meshBatches` 1.38 | 2.93 | 40 % stays in the TS writer (its `Synced` comparison, ADR 0738), 60 % to the core (est.) | 1.17 + 0.88 |
| `virtualShadowCasters` | 1.62 | core | 0.81 |
| Lighting 0.43, clustered culling 0.41, fog 0.40, planar 0.24, view values 0.18, materials 0.16, distance field feed 0.15, timer 0.14, view choices 0.13, many-lights feed 0.13, feature set 0.12, renderer and graph 0.15, skinned 0.09, queues 0.08, instance groups 0.03, scene passes 0.02 | 2.86 | core | 1.43 |
| The other 149 adapter files | 1.29 | 70 % core, 30 % TS (est.) | 0.45 + 0.39 |
| Renderer-neutral render code | 3.87 | 60 % core, 40 % TS (est.) | 1.16 + 1.55 |
| WebGPU and DOM calls | 1.92 | same cost a call from wasm (`draw-path/README.md` finding 1): **the floor** (engineer issue 10), 0.55 µs a draw however it is issued | 1.92 |
| **Total** | **21.83** = 18.3 bench | | **10.63** profile × 0.838 = **8.9 bench ms** |

The same rows for every sample and tier (the per-file figures are `profile-split.md`'s; end of (d) = (stays + moved ÷ *s* + core per-draw + native calls) × the row's ratio; core per-draw cost = 0.5 µs × the baseline's draw calls: 1,036 on Night City Low, 226 to 231 on High and Ultra,
97 to 118 on the tech demo):

| Sample, tier | Today, bench | Bookkeeping deleted (bridging + Babylon less device), profile | Moved to the core (before ÷ *s*), profile | Stays in TS, profile | Native calls (floor), profile | **End of (d), bench: *s* = 2.5 / 2 / 1.8** | TS render work left, bench |
|---|---:|---:|---:|---:|---:|---:|---:|
| Night City, Low | 19.8 | 3.52 + 6.65 = 10.17 | 8.96 | 1.86 | 1.39 | 6.5 / **7.3** / 7.7 | 1.6 |
| Night City, High | 18.3 | 1.32 + 4.51 = 5.83 | 10.97 | 3.11 | 1.92 | 8.0 / **8.9** / 9.4 | 2.6 |
| Night City, Ultra | 21.2 | 1.43 + 4.84 = 6.27 | 12.14 | 3.44 | 2.17 | 9.3 / **10.4** / 11.0 | 3.0 |
| Tech demo, Low | 8.4 | 1.10 + 2.84 = 3.94 | 3.93 | 1.35 | 1.41 | 3.5 / **3.8** / 3.9 | 1.1 |
| Tech demo, High | 14.7 | 1.42 + 3.55 = 4.97 | 7.01 | 2.39 | 2.58 | 6.8 / **7.4** / 7.7 | 2.1 |
| Tech demo, Ultra | 17.2 | 1.64 + 4.26 = 5.90 | 7.80 | 2.70 | 2.80 | 7.8 / **8.5** / 8.9 | 2.4 |

At *s* = 1.5 (a proof that fails its bar) the end-of-(d) figures are 8.6, 10.4, 12.2, 4.3, 8.4 and 9.6 ms. Night
City Low gains most because its bookkeeping is largest (1,036 draws: bridging 3.4 ms, `profile-split.md`); its
renderer CPU falls further than High's even though less of it moves. The page thread is renderer CPU plus section
5.1's rest: Night City High 13.4 ms at *s* = 2 and 13.9 ms at 1.8; the tech demo's High 14.2 and 14.5 ms, the tightest
row (section 5.1).

**Worker build:** the page keeps the rest, the TS render work and about 0.4 ms of packing, page-side planning and
queries (est.): Night City Low 6.5, High 7.5, Ultra 8.3; tech demo Low 7.2, High 9.3, Ultra 10.2 ms. This is above
ADR 0827's 5 to 6 ms, because the scene writer and plan-dependent features stay on the page in any build.
*(Revised 2026-12, ADR 0831:)* these are stage (w)'s figures; the proof's packet reading (0.150 ms p50 for 10,000
changed rows, `proof.md` §4) is within the 0.4 ms allowed here for packing, planning and queries.

**What GPU time does.** Nothing changes it in the core's first form: the same WGSL runs. GPU p50 is 13.9 ms on Night
City High and 13.4 ms on the tech demo's High (README baseline), under High's 16.7 ms. On a GPU-bound machine (ADR
0824's 860M laptop) nothing here helps until deferred (section 7.5) or gap work lands.

### 7.2 The worst-case rule

The design is sized for the worst frame, not the median. Two frames set it: a **world rebase or camera cut**, where
every matrix changes (ADR 0786 §3 rebases to a 1,024 m grid); and a **tier change**, 400 to 700 shaders. Rules:
extraction at 100 % changed rows fits the renderer budget on both samples (the spike: 100,000 rows at 100 % changed
cost 0.55 ms to write and 1.11 ms to read in place, Q1); a 100,000-entity scene's rebase frame may take twice the
budget once, never over 250 ms; a tier change never leaves a frame gap over 250 ms and runs behind the canvas cover.

### 7.3 What stays in TypeScript, and its cost

ADR 0827 item 3 asks for each piece with its measured time. Measured rows are profile ms on Night City High; the
proof's stage timers replace the estimates.

| Piece | Why it stays | Today | Budget |
|---|---|---:|---:|
| Scene writer (the `Synced` comparison of `meshes.ts`, `meshBatches.ts`) | it reads component fields that have no change signals (ADR 0738); moving it would mean copying every field into wasm to compare | part of 2.93 (est. 1.17) | 1.0 bench ms |
| Plan-dependent features (terrain patches, water grid, sky fit) | they read engine objects and write arena records | in "renderer-neutral" and "plugins" | 0.8 |
| UI: layout, canvas text, `copyExternalImageToTexture` | needs the browser (`babylon-surface.md` §8) | tech demo High: `ui` 0.15, `uiControls` 0.14, `uiPainter` 0.14 | 0.5 |
| Host: views, resize, result drain, canvas size | the browser's | in "renderer-neutral" | 0.3 |
| Planner, worker build only | the page needs views without waiting | (Rust in the page-side module) | 0.2 |
| **Total** | | | **≤ 3.0** |

### 7.4 Frame pacing (gap 30)

Owning pacing means the core decides when a frame starts from GPU completion, as Unreal's game thread waits for the
render thread (0821 row 30). **Worker build:** the worker blocks on `onSubmittedWorkDone` with at most 2 frames in
flight and replaces unread packets (section 4); the page's rAF never waits. That is the shape 0821 asks for, and
costs about 1 to 2 person-weeks on top of the worker build (est.). **Page build:** a page can't wait; a held frame
costs a whole refresh, which is why the merged-and-reverted attempt lost frame rate on three tiers (0821 row 30). What
remains is predictive: from GPU completion times in the result ring, skip starting a frame in a rAF when the GPU is
more than one frame behind, and lower dynamic resolution earlier. About 2 to 3 person-weeks, outcome uncertain
(est.). **The owner's decision (ADR 0828, 2026-12-23): frame pacing is in scope,** because not having it greatly
harms frame-rate stability (0821 row 30: frames over 90 ms hold 33 % of High's time). The worker build's shape is the
designed one, so pacing bears on the worker decision the owner takes after the proof; proof check P3 measures paced
against unpaced frame intervals; the stability gate's numbers are set from that measurement. If the worker check
fails, the page build's predictive form is the route left, and its outcome is uncertain.

**After the proof (revised 2026-12, ADR 0831).** The worker check passed, and pacing by GPU completion removed the long
frames: under a GPU load of 1.5 refresh periods, paced frames under Tauri read p50 39.99 ms, p99 40.11, 0.00 % of the
time in frames over twice the median, against 24.75 % unpaced (`proof.md` §4; Edge alike). The owner set **the pacing
gate**: under a GPU load longer than the refresh period, a paced build spends at most 1 % of its time in frames longer
than twice the median interval, and its p99 interval is within 5 % of the median.
- *Where pacing lands:* with the worker, in stage (w) (§4, §11): pacing as designed is the worker waiting on
  `onSubmittedWorkDone`, and the worker cannot come before Babylon leaves the game frame. That is as early as its
  dependencies allow. *(Second pass:)* that is where it **ships**. The policy is built with the worker's host from c2
  on and meets the gate on the proof's synthetic load there, on a frame the core draws alone (§4, "What can be built
  before Babylon leaves"); what waits for d4 is meeting it on a game.
- *Where the gate is checked:* at stage (w)'s exit, on the exported game (the built player, not the spike), under Tauri
  and in Edge, on LudumVitae: under the proof's synthetic GPU load of 1.5 refresh periods, and on Night City at a tier
  whose GPU time is longer than the refresh period of the display used. Tearing and how the two modes look are judged by
  the owner's eyes there (the proof did not judge them).
- *Before (w):* frames are page-built and unpaced, as today. The page build's predictive pacing (2 to 3 pw, outcome
  uncertain, an earlier attempt reverted) depends on nothing the core adds (the host decides whether a rAF starts a
  frame, from GPU completion times), so it could be built at any stage; if it is, the same gate applies to it. Whether to build it is the owner's (contracts file).

### 7.5 Forward+ now, and what deferred changes

The frame graph is built on today's order (ADR 0779 §2): shadows, geometry pass (depth, normal, reflectivity, albedo,
velocity), screen effects, opaque colour pass, decals, finishing passes, scene colour copy, transmissive, transparent,
upscale, post, overlay. Choosing a deferred base pass (gaps 31 and 36) changes:
- The geometry pass already writes most of a G-buffer; it gains a shading-model id and becomes the only opaque
  material pass. The colour pass's second run of every opaque material goes (gap 36: 9.9 of Ultra's 38.8 ms at the
  floor). Lighting becomes screen passes; ADR 0783's lighting textures already work that way.
- Transmissive, transparent, hair cards and other lobes the screen pass can't evaluate stay forward (clustered).
- Pipeline count falls at a tier change: lighting variants leave the material shaders.
- The slot contract already splits them (R8): of the 33 injection points, 20 are **surface slots** (albedo, normal,
  reflectivity, alpha: base pass) and 13 **lighting slots** (light shadow, direct diffuse and specular, irradiance:
  wherever lighting is evaluated), plus Babylon's 10 `CUSTOM_*` points; per-material lobes (hair, skin, eye) carry a
  shading-model id, and lighting-slot code reads only what a G-buffer could hold. So choosing deferred later is a new
  pass list in `rc-graph` and a split of the PBR template, not a new material interface. The lighting interface sits
  behind one module (`rc-graph`'s lighting passes and the lighting slot set) so that estimate holds (E16).
- Cost: 6 to 10 person-weeks in stage (d) (est., the engineer's figure, which counts the PBR template split); an owner
  decision (rulings, owner list 4). It supersedes ADR 0779 and lowers GPU time on Low and Medium, where the colour pass
  is two thirds and 40 % of the GPU frame (gap 31).

### 7.6 The benchmark method

Interleaved A/B in one page against a control launch (the toggle flips the code path, not the build), 5 runs of 900
frames, both samples, every tier, 1080p, on the built player in Edge (not the dev server), with
`--disable-frame-rate-limit --disable-gpu-vsync` so the 50 Hz display's 20 ms cap does not hide CPU time (the README
baseline notes the cap), and cross-origin isolated for the 5 µs clock. Clocks: renderer CPU is `frameStats.cpuMs`
(from the writer's start to `execute`'s return in the page build); the whole thread is the frame time with the limit
off when CPU-bound, cross-checked by Long Animation Frames; the moved code is timed by stage timers on both paths in
the same page. CPU profiles only attribute; they inflate by 1.12 to 1.25 (section 5.1) and never gate. p99 is
reported beside p50; with 900 frames a p99 is about 9 frames, so it is a median of five per-run p99s.

### 7.7 Work removed rather than sped up (owner's question, R30)

The model above speeds up moved code by *s*. These items remove work instead, with the same picture. The first five
are already in this design; the last two are **candidates, not scheduled**: each is measured before it is built.

**What a Night City High frame runs today** (one recorded frame, `spikes/render-core/baseline/raw/nightcity-High-post-gaps-0.json`,
`passMs` keys): 56 raster passes and about 20 compute kernels. About 6 of the raster passes draw scene content (geometry,
main colour, transparent, two planar-reflection views, the shadow raster). 20 are mip-chain generation, one pass a
level for two textures (`sceneColor0`, `planarCompose0`), and 11 are the bloom chain.

| Item | What it removes | Status |
|---|---|---|
| One cull per view, shared by the view's passes | a walk of the scene per pass | in the design (section 3.1; `render-core` extraction) |
| Retained draw lists | resolving pipeline, bind groups and buffers per draw per frame; they are resolved when a row or material changes | in the design (stage (b), task B6b) |
| Unchanged pass contents replayed as render bundles | issuing the draws: 0.025 to 0.035 ms to replay against about 6 ms to issue 10,000 (`draw-path/README.md`) | in the design; the engine does it today for steady draws (`replayedDraws.ts`) |
| Movers from the dirty log | today's per-row matrix product and hash every frame to find what moved (`virtualShadowCasters.ts`: `multiply`, `hashWorld`; section 8) | in the design (proof task P4c) |
| A pass graph compiled once, passes with no reader skipped | per-frame task evaluation and per-pass uniform writes; per frame only the shared per-view buffers are written | in the design (stage (d), D1; gap 32 in `PassSpec`) |
| **Cull groups before objects** | a test per object: cells or a bounding hierarchy are tested first, and only the objects of surviving groups after | candidate; measured against the flat SIMD loop at 20,000 and 100,000 rows before it is built (a flat loop over 43 B a row may already be faster at the samples' sizes) |
| **Mip chains in one compute pass** | 20 raster passes become 2 dispatches (every level written from one dispatch, the same box filter, so the same picture) | candidate; needs the per-pass CPU cost first |

**What is not known:** `passMs` is GPU time, so the CPU cost of each small pass is not measured. Proof task P6's harness
attributes renderer CPU per pass (from the profile's call tree under each frame-graph task), and the two candidates are
ranked from that before anyone builds them.

## 8. The proof stage

**Results (revised 2026-12, ADR 0831).** Built and measured; the readings, verdicts and the owner's seven decisions are
in [proof.md](proof.md) and its `proof-data/` files, and the decision is ADR 0831. In one line each: check 1, renderer
CPU about 1.1 ms lower on Night City High (recorded as "between"), the moved code 2.07 to 2.44 times faster (the 1.8
line met); check 2, the same picture and CPU lower (2.90 ms on Low, 0.32 on High with cascades), GPU time 0.17 and 0.39
ms higher (the hand-over cost; it does not gate) and one seam 0.26 to 0.53 ms of CPU (the 0.1 line fails; its fail rule
below, "passes move in groups", is what ADR 0831 decided); check 3, passes. The design below is the plan as it stood
before the build, kept for its history; §3.2, §4, §7.4 and §11 carry what the results changed.

Three checks, 47 days of effort (9.4 person-weeks; R15's 44, plus 2 found in verification, below, plus 1 for the
pacing measurement the owner's decision added, ADR 0828) in two tracks, which
is just under 6 calendar weeks for two people (the longest chain is 29 days) and inside ADR 0827's 4 to 6 weeks. Each check stays in the build. The tasks are `api-and-models.md`'s (R25).
**Every measurement of moved code is reported twice, from a scalar build and the `simd128` build** (R15, R16), so the
spike's unmeasured "2 to 4 times" becomes a number; the scalar build is a measurement arm only.

**P1, in place.** Built: `rc-abi` on `myco-wire` with `wire_columns!`, `myco-simd` (section 1.2), `rc-scene`,
`rc-extract` (culling and batching for the main view and four cascades, with `vis-cull` linked; no fade, lightmap or
tint keys), `rc-wasm`, the TS scene writer for `MeshRenderer` rows, and an adapter that feeds the core's per-pass
instance lists into `meshBatches.ts`'s thin-instance buffers. **The caster lists also feed the virtual shadow maps'
caster marking** (`virtualShadowCasters.ts`, 1.62 profile ms). Without it the moved share on Night City High is
0.6 × 2.93 = 1.76 profile ms, which at *s* = 2 saves 0.74 bench ms less about 0.2 ms of feeding: 0.54 ms, short of
the 1.0 ms gate; with it the model gives 1.2 ms (section 11.1). **The margin is thin** (coordinator's verification):
by function, four per-row loops are 70 % of that file's self time in the profile (`multiply` 344, `write` 253,
`hashWorld` 223 and `resize` 190 of 1,442 profile ms over the run), and if only those move, at *s* = 2 the model gives
1.0 ms, exactly the gate. The design expects better than *s* = 2 on them, because a row that is not in the dirty log
needs no matrix product and no hash at all, where today every row is multiplied and hashed every frame to find the
movers; that is unmeasured, and task P4c (4 days) records it. Babylon still draws. Native `cargo test` runs
extraction against the TypeScript path as an oracle (as ADR 0739 does on 2,000 boxes). The writer's own cost (mask
OR and log append) is measured here (R4).
- *Pass:* Night City High renderer CPU p50 at least 1.0 ms lower (≤ 17.3 ms); moved code at least 1.8 times faster
  than its TypeScript, interleaved, in the SIMD build; captures within Babylon's own noise (up to 13 % of pixels by
  more than 8 levels, README).
- *Fail* (under 0.5 ms, or under 1.3 times): the wasm premise falls; the page build cannot reach 15 ms on Night City
  High (section 7.1), so the rest rests on the worker; replan before stage (b).
- *Between:* the owner decides, with the bridging share (1.32 of 10.02 adapter ms) beside it.

**P2, the seam: a pass Babylon draws today** (R15, owner addition). The virtual shadow maps' raster can prove the seam
but not the per-pass saving, because the engine already draws it through the raw device (`babylon-surface.md` §4);
it moves to stage (c). Built: the device trait and its wgpu web backend; the host-made device handed to Babylon
through the patch's external-device provider and to wgpu through the shim (R14; P7a, 2 days); the seam protocol
(section 3.2); texture re-wrap; caster geometry uploaded to the core; a depth-only and a cutout caster shader; and the
core drawing **the main light's shadow cascades in place of Babylon's shadow task**, from P1's caster lists, into an
atlas Babylon's materials sample. Cascades rather than the depth prepass: they use the lists P1 already builds, need
only depth and cutout shaders and one pipeline per kind, and test the direction the seam needs (core writes, Babylon
samples). `replayedDraws.ts` already replays Babylon's steady draws as bundles, so what moving a pass removes is
Babylon's per-pass cost (the first full draw of each pass, the render target's list and culling work, the view
values) and its bridging for those draws, which is what this check measures.
- *Where it is measured* (R32, found when the build was planned): Night City High draws virtual shadow maps and no
  cascades (its recorded pass list has `virtualShadows0` and no shadow-map task), so on High's default settings this
  check would move nothing. It is measured on **Night City Low**, whose shadows are cascades, and on **Night City
  High with cascades switched on** (the bench's `shadows=cascades`, `Graphics.virtualShadows = false`).
- *Pass:* renderer CPU, `passMs`, GPU time and picture compared interleaved before and after: renderer CPU lower by
  the cascades' share (est. 0.5 to 0.9 ms on Night City High with cascades on, section 11.1; unmeasured), `passMs` and GPU time for the cascades no higher, the
  atlas contents equal for the same inputs (tolerance one depth step), frame captures within noise; one seam costs at
  most 0.1 ms of CPU.
- *Fail, seam cost over 0.3 ms:* stages (c) and (d) move passes in contiguous groups, fewer seams.
- *Fail, picture:* the texture flags, formats or depth conventions disagree; fix before stage (c).
- *Fail, no CPU saving:* the per-pass share is smaller than modelled; section 11.1's (c) row is recomputed from the
  measured figure before stage (c) is planned.

**P3, the worker.** Built: a standalone page in Tauri's WebView2 that runs the core in a worker on an
`OffscreenCanvas`, fed by T2 packets (10,000 changed rows a frame) and, with COOP and COEP from Tauri's custom
protocol, by T1. Both transports are tested (R11).
- *Pass:* frames present from the worker at the display rate with at most one frame of added latency; page cost of a
  T2 packet at most 0.3 ms; `crossOriginIsolated` true under Tauri (for T1).
- *Measured, for the owner's pacing gate* (ADR 0828): frame intervals with the worker waiting on GPU completion (two
  frames in flight) against unpaced, under a GPU load longer than the refresh: p50, p99, p99.9 and the share of time in
  frames over twice the median.
- *Fail, T1 only:* the worker build ships on T2.
- *Fail, WebGPU in a worker under WebView2:* no worker build on desktop; the page build's 15 ms gate rests on P1, and
  gap 30's pacing stays unproven.

## 9. Failure modes

| Failure | Detection | Handling | What the user sees | Counter |
|---|---|---|---|---|
| Device lost | `device.lost` | section 3.4 | loading screen, then the game | `deviceLosses` |
| Device can't come back | third request fails | stop drawing | `Graphics.deviceState` "unavailable"; the game shows its message | `deviceState` |
| No WebGPU at start | `requestAdapter` null | Babylon's WebGL2 player until item 9's record | the game as today | `backend` ("webgl2") |
| Rust panic | trap from an export call | message read, then device-loss path with a new instance | loading screen | `corePanics` |
| wasm out of memory | fallible reserve fails at `beginFrame` | frame skipped, error logged, thumbnails and previews released, then retry | a held frame | `memoryRefusals` |
| Views detached | buffer check (debug every call, release once a frame) | views remade | nothing | `viewsDetached` |
| ABI mismatch | `ABI_VERSION` at instantiate | refuse to start, name both versions | an error screen in dev builds | — |
| Pipeline fails | `Err` from the future | fallback material, error naming the key and the source line | the default material on that object | `pipelinesFailed` |
| Shader module error | error scope on `createShaderModule` | as above; editor shows the mapped file and line | as above | `shadersFailed` |
| Validation error | `onuncapturederror` | logged with the pass label; first 16 per frame kept | nothing, or a wrong pass | `gpuErrors` |
| Result ring full | write pointer meets read pointer | oldest counters dropped, errors kept | nothing | `resultsDropped` |
| Readback late | older than 8 frames | dropped | nothing | `readbacksDropped` |
| Hidden tab | `visibilitychange` | compiles go on; readbacks dropped on return; dt clamped (as the engine does) | nothing | — |
| Shared texture changed (staged) | identity check a frame | re-import before the seam | nothing | `textureRewraps` |
| Worker died (worker build) | `error` event, missed acks | restart the worker; device-loss path | loading screen | `workerRestarts` |
| Packet replaced (worker build) | unread packet on post | merged dirty rows | a dropped frame | `packetsMerged` |
| Asset re-fetch fails after loss | fetch error | placeholder, error logged | the default texture or a missing mesh | `assetsMissing` |
| Stale handle written | generation mismatch (R6) | write skipped, counted; slots retired at generation 1,023 so a stale handle never names a live row | nothing | `staleWrites` |
| Staging write after `plan` | dev assert: log non-empty after `afterPlan` | named feature reported; the write lands next frame | a one-frame lag | `lateWrites` |
| Babylon thin-instance array detached (stage b) | dev check of each batch's buffer against `memory.buffer` | re-pointed in `acquire()` (section 4, rule 7) | nothing | `viewsDetached` |
| A group cannot be the core's this frame, whole or in part (revised 2026-12, ADR 0831) | the host's decision before the seam (not planned, refused, a list cut short, a pipeline, a mesh's bytes or a texture not ready, a decision changed late for some layers or faces: R59's rule generalised) | the passes, layers or faces concerned go in the seam's `leave` mask; Babylon draws them whole, clears on, after the hand-over out; with every pass left, no seam runs | nothing | `group_passes_left_last_frame` (diagnostics) |
| ~~The core's group call fails after it drew some passes (device error inside the seam)~~ *(second pass)* The core cannot encode some of the group's chains (a pipeline, mesh or texture found missing at the call, after the host wrote `leave`) | the call's status (`STATUS_PARTIAL`, `STATUS_NOT_READY`) and the `done` bitset, decided before the core encodes anything (§3.2 rule 5) | chains not done are drawn whole by Babylon after the hand-over out, clears on; a cached chain not done is Babylon's with its own cache path | nothing | `group_passes_left_last_frame` (diagnostics) |
| The GPU rejects the group's command buffer, or the device is lost during it (second pass) | asynchronous: `onuncapturederror` or `device.lost`, a frame or more later; never through the call's status (a command buffer with a validation error runs none of its commands) | on a validation error the group is off on this device and every cache redraws from a cleared layer (as the proof's seam 1, `coreCascades.ts` `after`); a lost device takes §3.4's path for both renderers, since they share it | the frames between the failure and its report draw with the group's targets as they were (last frame's shadow maps and G-buffer): a wrong picture for about a frame, then Babylon's | `groupFailures` (the host's count in the surface's diagnostics record: the core never hears of a GPU-side failure, R62), `gpuErrors`; `deviceLosses` |

## 10. Observability, platforms, extension points

**Observability.** `Graphics.frameStats` keeps its fields (`frameStats.ts`) and the core fills them: `cpuMs`,
`gpuMs`, `passMs` (ADR 0825; its naming already left room for a wgpu core), `pipelinesMade`, `drawCalls`, triangles,
sizes. No public field is added before stage (c) (R23). *(Revised 2026-12, ADR 0831: one was, by the owner's
decision: `FrameStats.coreSeamMs`, the page thread's time in a frame's seams, counted inside `passesMs`, a developer
stat like `drawListsMs`; it reads 0 once no frame is hybrid and can go then. It cannot say how many seams a frame ran,
so the design adds a diagnostics count, not a public field: contract CR-A12.)* Candidates after it, each with a record at the stage that adds
it: `coreMs` (the core's own time), `pageRenderMs` (TS render work), `workerMs`, `pipelinesCompiling`,
`pipelinesFailed`, `resultsDropped`, and `Graphics.deviceState` with its event. Until then they are `diagnostics()`
fields. *(Second pass, review RR-E9:)* the architecture needs one of them early: from C1 the core owns the device and
its loss path, so a game must be able to learn that no device returned (§9, "Device can't come back"); that is
`Graphics.deviceState` at stage (c). The `FrameStats` candidates first mean something at (w) (`workerMs`,
`pageRenderMs`). When each lands is the owner's (M10 in the merged list of `review-revision-architect.md`); the
groups' own counts stay diagnostics (CR-A12). Every GPU object gets a label `<pass>/<feature>/<asset-or-view>` (R24), so browser GPU tools, PIX and RenderDoc
read it (game developer review issue 4). Shader errors pass through the preprocessor's source map (generated line to source file, line, and
the slot and plugin that supplied it), so an error names the KSL file, graph node or plugin file. The editor gets a
"pass output" debug view: any named texture of the frame graph blitted to the scene view, as Unreal's `vis`. The core
section of `diagnostics()` lists `ABI_VERSION`, memory, rows per table, pipelines by state, and the recording device's
draws for tests. Release builds strip wasm names (270 KB against 147 KB, `boot/README.md` §1); a profiling build keeps
them so CPU profiles name Rust functions. A panic hook writes to the console. Native builds use wgpu's validation
layers and `RUST_LOG`. Timestamps need Edge's developer flag below about 0.07 ms (`boot/README.md` §5).

**Platform matrix.**

| Host | Device path | Verified | Not verified |
|---|---|---|---|
| Edge 159, Windows | wgpu web | draws, sizes, boot, async pipelines (patched), device sharing, timestamps (spikes) | headed against headless for draw cost |
| Chrome, Windows | wgpu web | — | assumed equal to Edge (same Dawn) |
| Tauri WebView2 | wgpu web | — | everything; P3 checks the worker, a run of the samples checks the rest |
| Android WebView, Chrome Android | wgpu web | — | WebGPU version, GPU list, memory; item 9's record |
| Native DirectX 12 | wgpu native | 50,000 draws 15.2 ms; pipelines 661 to 694 ms each (README) | why pipelines compile slower than the browser's |
| Native Vulkan | wgpu native | 50,000 draws 26.7 ms; pipelines 123 to 128 ms (README) | non-AMD drivers |
| Native Metal | wgpu native | — | not run |
| Firefox, Safari | wgpu web | — | not targets; not gated |

**Extension points.** *Plugin render features* implement the engine interface of stage (a): `sync`, `afterPlan`
(read the view plan, write arena records: quad batches, dynamic meshes, decals, per-view values), `drawn` (for
picking and outlines), `warm`, `diagnostics`. No hook carries a GPU or Babylon type, so a feature runs the same in
both builds. *Plugin passes* are declared as data (`PassSpec`, below); the core runs generic compute and full-screen
passes, so a post effect needs no Rust build. Passes that need CPU logic in the core are Rust. The engine's raw-GPU
kernels (14,134 lines in 38 files) become such passes: their WGSL is kept and only their dispatch logic moves (R20).
*Shader slots* replace `pbrInjection.ts`'s regexes (511 lines): 43 slots, the 33 injection points (20 surface, 13
lighting) and Babylon's 10 `CUSTOM_*` points, each with a stage column (vertex, surface, lighting, output), a kind, a
typed context and an order key, and a shading-model id for hair, skin and eye (R8; the table is `api-and-models.md`
§6.3). Engine plugin shader text moves once, by script. Shader assets and graphs in user projects keep loading
unchanged (ADR 0827 item 11): the names they may reference are kept or rewritten at load.

**Frame-graph passes as data** (E7; the record's layout is `api-and-models.md`'s `PassSpec`, R25). What the
architecture fixes:
- *Fields:* name (the label's `<pass>` part and the `passMs` key), kind (raster, compute, copy, full-screen),
  reads and writes by frame-graph resource name with an access (sampled, storage read, storage write, colour
  attachment, depth attachment, copy source or destination), the queues it draws (ADR 0779 §4: opaque, cutout, sky,
  decals, transmissive, transparent, particles, overlay) or none, its size source (the view's internal size, output
  size, a fixed size, or another resource's), its dispatch source (fixed, from a resource's size, or indirect), an
  enable condition (a tier value or a feature bit), and its phase.
- *Order:* ADR 0779's order is a table of phases in `rc-graph` (shadows, geometry, screen effects, opaque colour,
  decals, finishing, scene colour copy, transmissive, transparent, upscale, post, overlay, UI). A pass declares its
  phase and, within it, `after` another pass by name; otherwise declaration order. Resource dependencies are checked
  against the order, and a read before any write in the order is a declaration error.
- *Lifetime and aliasing:* resources live from their first writer to their last reader within a frame and are pooled
  by descriptor; history resources (TAA, exposure) are declared as such and live across frames. A pass nothing reads
  is culled (ADR 0821 gap 32), and a disabled pass says why (the editor's unavailability messages).
- *Who declares:* Rust built-ins, and TypeScript plugin features through the host's pass service, both through the same
  record.

**Bind groups and limits** (E8). I take the engineer's four groups by change rate: 0 View (once a view and pass), 1
Material (when its version changes), 2 Draw (instances, palettes, fades: per batch), 3 Frame (shadow atlas, page
table, environment, probes, many-lights and GI textures, samplers: once a frame); binding numbers are in
`api-and-models.md` §6.5. The device is created with the adapter's maximum limits (section 2.2). The design's floor is
WebGPU's defaults: 4 bind groups, 8 storage buffers, 16 sampled textures and 16 samplers per stage, 64 KiB uniform
bindings, 128 MiB storage bindings, 8 colour attachments, 256 invocations a workgroup. Past the device's limits: a CI
step composes every shipped variant and counts its bindings per stage against the floor; a variant over it is a build
error, fixed by packing (storage buffers into one arena buffer with offsets, as Babylon's patch already falls back to
storage buffers near limits; small textures into arrays), never by dropping a feature at run time. Whether the floor
holds for the material plus frame textures of the richest variants is checked in P1's composer count (est. 20 to 24
sampled textures on Ultra's lit variants, over the floor of 16; the adapter's limit on LudumVitae is higher, Android is
item 9's question).

**GPU features** (E20). The host requests every feature the adapter has (as today, `createEngine.ts:32`). The core
requires none beyond core WebGPU, and uses these when present: `timestamp-query` (pass timing, ADR 0825; without it,
`passMs` is empty), `indirect-first-instance` (indirect draws of instance ranges; without it, direct draws),
`float32-filterable` (filtered depth and GI textures; without it, manual filtering in WGSL), `rg11b10ufloat-renderable`
(HDR targets; without it, `rgba16float`), `texture-compression-bc`, `-etc2`, `-astc` (the KTX2 transcode target per
platform), `shader-f16` (where a shader asks for it, with an f32 fallback), `depth32float-stencil8`. Engine WGSL is
written to Tint's uniformity rule so both Tint and naga accept it (`shader-carryover.md` §1); a CI step runs the
composed text of every shipped key through both.

**The shader pack** (E21; its format is `api-and-models.md` §6.1, which I take). The pack carries `ABI_VERSION` and the
hash of the slot table; a mismatch with the running core is an error-ring record and the core refuses the pack
(fallback material only), as an ABI mismatch refuses to start. In development the dev server pushes changed modules;
the core drops the modules whose text hash changed and re-requests their pipelines through the normal two-a-frame
queue, so an edit reaches the picture without a reload. A native player reads the same file through the host's file
access.

**The native host** (E14). Deferred to ADR 0541's decision on how TypeScript runs natively. Fixed now: the core's
imports are the same set on both hosts (a clock, logging, the 4 KiB panic buffer, external-image upload, file
access); image, KTX2 and HDR decoding runs in Rust on a native host (`survey.md` §8d); UI text without a browser is the
only per-frame browser dependency (`babylon-surface.md` §8) and has no design until that record.

**Conventions** (E12, R22; one statement the crates and shaders cite). Left-handed, +Y up, +Z forward, +X right
(ADR 0164, which replaced ADR 0014's right-handed world; the comment at `render/babylon/meshes.ts:94` is stale).
Matrices column-major, translation at `[12..14]`. Positions in the store and on the GPU are 32-bit, relative to the
snapped render origin (ADR 0786 §3); the origin travels in `FrameSettings` as three doubles. Clip space is WebGPU's,
depth 0 to 1, not reversed: the engine never sets Babylon's `useReverseDepthBuffer` and reads it where it matters
(`clusterShadows.ts`, `upscaler.ts`), so the port keeps standard depth and a change needs its own record. Front faces
and model-import mirroring follow ADR 0164. Colour targets are linear HDR until the finish pass encodes sRGB
(`frameGraph.ts` header).

## 11. Stage order

**"No row slower", as every gate below uses it** (revised 2026-12, ADR 0831; second pass, review RR-E4). On every
sample and tier, against the step before: (1) renderer CPU p50 no higher; (2) GPU p50 no higher than +0.1 ms (the
timer's spread) on a row where GPU p50 is within 1 ms of the page thread's busy time a frame (the harness's whole-thread measure, task P6) or above it, because there a GPU
rise costs frame rate (the step's own hand-over allowance in (c) applies only on the other rows); (3) on a row with
dynamic resolution on (ADR 0780), the median drawn scale no lower, because there a GPU rise shows as a smaller picture,
not a slower frame. A step that fails any of the three on a row ships switched off on that row. The 1 ms margin is an
estimate, set so a row near the bound is treated as bound. Which rows are GPU-bound is read in each gate run, not
assumed: check 1's High reading had GPU p50 14.0 ms (`check1-final-ab`), below that row's renderer CPU.

| Stage | Moves | Entry gate | Exit gate |
|---|---|---|---|
| Proof | P1, P2, P3 (section 8) | owner's acceptance of ADR 0827 | the three results; owner decides on the rest (owner list 1). *(Revised 2026-12, ADR 0831: done; the owner said go)* |
| (a) Plugin interface | the 11 features holding `Scene` and the 18 plugin files importing `render/babylon` (`babylon-surface.md` §3) move to the engine interface; may start during the proof | none beyond the proof's start | no plugin imports `render/babylon` (a guard test); interleaved bench within noise; e2e green |
| (b) Render scene and extraction in Rust | **meshes, shadow casters and light lists, for steady thin batches** (R17), through the staging store and `rc-extract`, feeding today's draw path, with LOD selection; `vis` linked in; Babylon's thin-instance buffers re-pointed after growth (section 4); ADR 0738 superseded. The editor's per-object path and the other content kinds (skinned, crowds, probes, decals, sprites) keep Babylon objects until (d). The parity list for `meshes.ts` and `meshBatches.ts` is 8 days (R21). *(Revised 2026-12, ADR 0831:)* less the local lights' caster lists, which land with the group that draws them (c1); plus the worker's frame-independent parts W4 and W5 (§4); the main view's lists feed Babylon's buffers by default only on rows where that measures faster (§11.2). *(Second pass:)* plus the import slot release and the host's slot table (layout revision 6; RR-E8: (b)'s Low column runs the proof's cascades, and a game that streams materials fills the backend's fixed 4,096 slots, `backend.rs:47`) and the device-sharing check (§4; RR-E7) | P1 passed (the proof: done, ADR 0831) | section 11.1's (b) column on every row; `cargo test` oracle green natively. *(Revised 2026-12, ADR 0831:)* the picture rule as decided (each view's change median over the loads no higher than the baseline's largest value against itself over those loads, in mean difference and in the share of pixels over 8 levels; ADR 0827's 13 % bound unchanged); **no row slower than today**; GPU time no higher (+0.1 on every row, stricter than the rule above on purpose: (b) adds no hand-over, so nothing in it should cost GPU time); `coreSeamMs` no higher than the proof's on rows that draw the proof's cascades, 0 elsewhere; extraction alone measured on Night City Low (§11.2); the packet round-trip oracle green |
| (c) First passes in Babylon's frame | ~~the geometry pass and depth prepass, the VSM raster (buffer export checked first, section 3.2), beside the cascades the proof moved; at seams; the core owns the device~~ *(revised 2026-12, ADR 0831)* **the depth group G1** at one seam (§3.2): **step c1**, the shadow maps (the cascades at one seam with the core owning their cache; each local light's plain map, with its caster lists extracted in the core); **step c2**, the first camera's geometry pass joins (the frame's depth prepass, ADR 0743), for batches whose surface the core composes, which brings the geometry-output half of the surface template and a material surface table forward from (d) (§11.2). The core owns the device. The VSM raster moves to (d), step d3. The buffer export is checked here, for (d) | (b) done | the picture rule as decided, per step; **no row slower than (b)**: a step that measures slower on a row ships switched off on that row; `passMs` of each moved pass no higher (+0.1); **one hand-over pair a frame** (`seams_last_frame`, R63) and `coreSeamMs` p50 no higher than one seam's measured cost (0.53 ms) *(second pass, CR-E4: taken net of the core's own call, which the host times around `execute_group`; the call is the moved work and is charged in §11.1's table)*; c2 also: the depth test of §3.2 rule 7 passed on every held batch kind, one visibility answer (rule 8) and mirrored instances drawn alike (rule 9); GPU time: c1 no higher than the proof's cascade arm on the same row, c2 at most one hand-over (0.3 ms, est.) above c1 plus no more than the passes it moves; section 11.1's (c) columns; the buffer export answered; `crossOriginIsolated` read in the product's configuration (W6) |
| (d) Frame graph, materials, lights, effects, content | the core hosts the graph and presents; the PBR port and slot layer; **the material library** (`materialLibrary.ts` 467 lines, `materialResolution.ts` 485; R21) as a named package; lights and shadows; post; each content kind; the raw-GPU kernels as data-declared passes (R20); what Babylon supplied besides drawing as core compute passes (HDR and EXR decode, cube conversion, environment prefiltering, mip generation; ADR 0827 item 6); Babylon guest for what is left; deferred if the owner chooses it. *(Revised 2026-12, ADR 0831:)* in four steps by frame region, Babylon's work always one contiguous slot (§3.2): **d1** the core hosts and presents, and takes the tail, G4 (post, finish, and the game UI on host textures: E1 moves here from (e)), for every camera (§3.2 rule 6), with Babylon's cache path kept as the fallback for a cached layer it still holds stills in (§3.2 rule 3); **d2** the content kinds that cast or write the G-buffer, so G1 has no Babylon leftovers; **d3** G2, the lighting inputs, joins G1 (the kernels as passes, the VSM raster, the buffer export or the raw-bindings backend); **d4** G3, colour: the material port and the remaining content, until Babylon's slot is empty | (c) done; slot contract published | the per-row budgets of section 5.1 on both samples and every tier, with p99 stated; a capture per material type and tier within noise. *(Revised 2026-12, ADR 0831:)* per step: at most one hand-over each way in a game frame; the picture rule as decided; no row slower than the step before. At d4's end: Babylon records nothing in a game frame |
| **(w) The worker and pacing** *(new, 2026-12, ADR 0831)* | the core in a worker on an `OffscreenCanvas` for exported games; the page-side module the page's only planner; T2 packets (T1 where the owner chooses it); host textures (UI canvas) as transferred bitmaps; pacing by GPU completion, two frames in flight (§4, §7.4) | *(second pass)* **built** from c2 beside (d), on the core's own test frames, the pacing gate met there on the synthetic load (§4, "What can be built before Babylon leaves"); **ships** when (d) is done (Babylon draws nothing in a game frame) | check 3's three lines in the exported game: at most one frame of added latency, a T2 packet of 10,000 changed rows at most 0.3 ms p50, `crossOriginIsolated` where T1 is used; **the pacing gate**: under a GPU load longer than the refresh period, at most 1 % of the time in frames longer than twice the median interval, and p99 within 5 % of the median; page thread at most 10 ms on 60 fps tiers and 12 ms on Ultra (§5.1); the renderer CPU budgets of §5.1 still met |
| (e) UI, editor, tests, removal | UI on host textures; picking through `rc-query`; previews and thumbnails as surfaces (Babylon's second engine goes, R9); the recording device replaces NullEngine in 177 tests; Babylon, its patch and the 116 `_device` reaches go, except the WebGL2 player until item 9's record. *(Revised 2026-12, ADR 0831:)* less the game UI (moved to d1); the editor's overlay, gizmos and previews remain | (d) passed; (w) may run beside it | no `@babylonjs` import on the WebGPU path; load time and shader edit to picture no slower than today |

### 11.1 What each stage removes, what remains, and the renderer CPU expected (R18; the single source)

`api-and-models.md` cites this table rather than repeating it (R25). Babylon's renderer cost has three kinds, and a
stage removes a kind only for the objects or passes it moves:

- **Per object per frame:** walking scene objects, bounds, world matrices, active-mesh evaluation, instance lists.
  Today's TypeScript side of it is `meshes.ts`, `meshBatches.ts`, `virtualShadowCasters.ts` and light culling; Babylon's
  side is `abstractMesh`, `boundingBox`, `node`, `transformNode`, part of `math.vector` and `scene` (1.34 profile ms on
  Night City High, est. attribution).
- **Per draw in a pass:** the material walk, bindings and pipeline state of each draw. `replayedDraws.ts` already
  replays steady draws as bundles; what is left is its bridging (`drawStamps`, `replayedDraws`, `drawBundles`,
  `steadyMaterials`, `steadyDraws`: 1.32 profile ms on Night City High, 3.52 on Low) and the unsteady draws.
- **Per pass:** each pass's first full draw, render-target and render-list work, view values, sorting.

*(Revised 2026-12, ADR 0831.)* A fourth cost now has a measured price: **the adapter**, the TypeScript that writes the
core's lists into Babylon's buffers so Babylon can draw them: 0.58 ms of the core's 1.39 ms frame on Night City High
(`proof.md` §2, the unprofiled split; `plan` 0.62, the scene's rows 0.19). It goes for a list only when no Babylon pass
reads that list. The cascade lists are read only by the cascades; the main view's list is read by the geometry pass,
the colour pass, the transparent queues and the decals, so its adapter stays until the colour group moves (d4). And
**the hand-over** (§3.2): about 0.3 ms of GPU time and 0.26 to 0.53 ms of page CPU a seam.

| Stage | Removes | What remains | Seams a game frame (Night City Low / High) |
|---|---|---|---|
| Proof, in place (P1), *measured* | TypeScript per-object work of building per-pass instance lists (60 % of `meshes` + `meshBatches`) and caster lists, the VSM caster marking included, for steady thin batches of the main view and four cascades | the TS `Synced` comparison; all of Babylon's per-object, per-draw and per-pass work; the bridging; **the adapter** | 0 / 0 |
| Proof, seam (P2), *measured* | Babylon's per-pass and per-draw work, and its bridging, for the thin-batch casters in the main light's cascades | everything else of Babylon; Babylon's leftovers in the cascades | 1 or 2 / 0 (High draws virtual shadow maps) |
| (b) | adds light lists (clustered culling, many-lights feed) and LOD selection, for steady thin batches; the main view's lists feed Babylon only on rows where that measures faster | the editor's per-object path and the other content kinds keep Babylon objects; Babylon's per-object work for what it still holds; per-draw and per-pass work and bridging for every pass but the cascades; the adapter | 1 or 2 / 0 |
| (c) step c1 | Babylon's per-draw and per-pass work for thin-batch casters in every plain shadow map (the cascades, as the proof, and each local light's map); the TS local caster lists (`localShadows.ts`); one of the proof's two seams | Babylon's leftovers in the maps; on virtual-shadow tiers nothing moves | 1 / 0 |
| (c) step c2 | Babylon's per-draw work for the first camera's geometry pass, for the batches whose surface the core composes | Babylon's geometry task for its leftovers (its per-pass cost stays); Babylon's per-object walk; the colour, transparent, planar and post passes; the main view's adapter, *(second pass)* now on every row where c2 ships on, Night City Low included, because one visibility answer feeds both renderers (§3.2 rule 8) | 1 / 1 |
| (d) d1 to d4 | d1: the bloom chain's 11 passes and the rest of the post chain (§7.7), the finish, Babylon's GUI draw (the UI is painted on the page into a host texture); d2: Babylon's leftovers in the depth group; d3: the kernels' dispatch logic on the page; d4: the rest of Babylon (per-object, per-draw and per-pass work, its device work replaced by the core's at half, section 7.1), the bridging files, the adapter and the adapter logic in section 7.1's "core" rows | at the end: the WebGPU call per draw (the floor), the core's own per-draw cost, the TS writer's `Synced` comparison, plan-dependent features, UI, the host | 1 each way through d4 (Babylon's slot); 0 at its end |
| (w) | from the page thread: the core's frame, encode and submit move to the worker (section 7.1's worker figures) | the writer, the features, UI, the host, the page-side planner and the packet | 0 |
| (e) | the GUI and editor per-object paths, the preview engine | renderer CPU on the samples as at (d) | 0 |

**Renderer CPU p50, bench ms, revised 2026-12 (ADR 0831): the proof's measurements, and the groups.** Page build;
LudumVitae, 1080p, the built player. "Measured" figures are the proof's deltas (core − TypeScript, the median of five
paired loads, toggled in one page) added to the README baseline in "Today": the proof's stations ran their own
camera windows, so their absolute values differ from the baseline's and only their deltas carry over. Everything
else is an estimate, its basis shown below. Bands are in brackets; **each stage's gate on a row is the upper end of its
band, and no row may be slower than the stage before** (a step that measures slower on a row ships switched off on that
row, which is why no band's upper end is above the column before it).

| Sample, tier | Today | Proof, as measured | (b) | (c) step c1 | (c) step c2 | End of (d) |
|---|---:|---:|---:|---:|---:|---:|
| Night City, Low | 19.8 | **17.1** (16.9–17.3) *measured*: the cascades | 16.9 (16.7–17.2) | 16.6 (16.2–17.1) | 14.5 (11.9–16.9) | 7.3 (6.5–7.7) |
| Night City, High | 18.3 | **17.2** (17.1–17.3) *measured*: extraction and the caster feed | 16.9 (16.8–17.0) | 16.9 (16.8–17.0) | 16.1 (15.1–17.0) | 8.9 (8.0–9.4) |
| Night City, Ultra | 21.2 | 19.9 est. (calibrated on High) | 19.5 | 19.5 | 18.7 (17.8–19.5) | 10.4 (9.3–11.0) |
| Tech demo, Low | 8.4 | 7.9 (model; unmeasured) | 7.9 | 7.7 (7.6–7.9) | 7.7 (7.2–7.9) | 3.8 (3.5–3.9) |
| Tech demo, High | 14.7 | 14.5 (model; unmeasured) | 14.4 | 14.4 | 14.4 (14.0–14.4) | 7.4 (6.8–7.7) |
| Tech demo, Ultra | 17.2 | 17.1 (model; unmeasured) | 17.0 | 17.0 | 17.0 (16.6–17.0) | 8.5 (7.8–8.9) |

*How the bands combine* (second pass, review RR-E13 (a)). A step's band is the column before's band ends combined
with the step's own: its lower end is the earlier lower end less the step's best saving, its upper end the earlier upper
end less the step's worst (capped at the column before by the ship-off rule). So a column's band is wider than the
uncertainty of its own step; each step's own range is the one given in its arithmetic below. The c2 column was
recomputed in the second pass: Night City High and Ultra no longer charge the core's encode beside a new seam whose
measured cost already holds it (RR-E13 (b)), and Night City Low pays the main view's adapter from c2 (§3.2 rule 8).

**Seams a game frame and the GPU time each hybrid stage adds** (Night City; GPU p50, change against today):

| Stage | Low: seams | Low: GPU added | High: seams | High: GPU added |
|---|---:|---|---:|---|
| Proof, as measured | 1 or 2 | +0.17 and −0.01 (two readings, the noise; `check2-low-final`, `-seamstat`) | 0 | +0.03 (`check1-final-ab`: 13.97 → 14.00 ms) |
| (b) | 1 or 2 | as the proof (no hand-over added; est.) | 0 | about 0 (est.) |
| (c) c1 | 1 | no more than the proof's cascades, with one hand-over in place of up to two (est.) | 0 | 0 (nothing moves on a virtual-shadow tier) |
| (c) c2 | 1 | no hand-over added; the geometry pass's own time held to +0.1 by the gate | 1 | **+0.3** (est.: one hand-over at ADR 0831's figure; High with cascades read +0.21, +0.39 and +0.33 with one or two seams) and the geometry pass's own time held to +0.1 |
| (d) d1 to d4 | 1 | about 0.3 (est., one Babylon slot) | 1 | about 0.3 (est.) |
| End of (d), (w), (e) | 0 | none from hand-overs; GPU time as §7.1 | 0 | as Low |

**The arithmetic** (revised 2026-12, ADR 0831). Measured per-draw cost of Babylon's scene passes, from the cascades
(`check2-*-seamstat-2026-12-24.json`; `passesMs` is net of the seam, which it contains, so the seam is added back):
Low (3.10 + 0.53) ms ÷ 355.5 draws = **10.2 µs a draw moved**; High with cascades (1.90 + 0.51) ÷ 147.5 = **16.3 µs**.
These include the four cascade passes' per-pass cost, so for one pass they are taken as a band, 10.2 to 16.3 µs, on
High-class rows, and 10.2 µs on Low. The same readings price **preparing the core's frame** for a pass group: `prepareMs`
+1.08 on Low and +1.35 on High (it holds the core's `plan` and the feed's writes; `drawListsMs` moved by the same
amount).

*Night City High* (the virtual-shadow tier: no cascades, local lights through virtual shadow maps):
- *Proof, measured:* extraction and the caster feed, −0.96 ms in the final reading, −1.10 the mean of the last 20 loads
  (−0.95 to −1.24 by reading; `check1-final-ab-2026-12-24.json`, `proof.md` §2): 18.3 − 1.1 = **17.2** (17.1–17.3).
- *(b):* light lists and LOD, by the model (clustered culling 0.41 + many-lights feed 0.13 + LOD, est. 4 % of the
  neutral 3.87 = 0.15; together 0.69 profile ms), saved 0.69 × (1 − 1/*s*) × 0.838 = 0.29 at *s* = 2 (0.26 at 1.8, 0.35
  at 2.5): **16.9** (16.8–17.0). *s* stays the model's: the proof measured 2.07 to 2.44 on the moved code.
- *(c) c1:* nothing moves: **16.9**.
- *(c) c2:* the geometry pass draws the view's opaque, cutout and prepass-transparent surfaces, the colour pass's set
  less the sky, so at most about half of the frame's 448 Babylon draws (`check1-final-ab`, TypeScript arm): est. 100 to
  160, central 130 (nobody has counted draws by pass; contract CR-A13 makes it the step's first measurement). The core
  holds the thin batches whose surface it composes: est. 50 to 80 %, central 65 %: 50 to 128 draws, central 85.
  Removed from Babylon: 85 × 16.3 µs = 1.39 ms (band 50 × 10.2 = 0.51 to 128 × 16.3 = 2.09). Added: preparing the core's
  frame for the pass, est. 0.1 to 0.3 (the main view is already planned in the core since (b) on this row; the pass and
  material rows are new); **a new seam**, 0.26 to 0.53 measured. ~~the core's encode at about 1 µs a draw, 0.05 to
  0.13~~ *(second pass, RR-E13 (b))*: the seam's measured cost already holds the core's encode and submit of the
  cascades' 147.5 draws a frame (`coreSeamMs` times the call, `proof.md` §3), more than the 50 to 128 this pass encodes,
  so the encode is not charged again; a geometry draw binds more than a depth draw, so the seam's upper end (0.53) is
  taken as covering it (est.). Net 1.39 − 0.2 − 0.40 = 0.79 (band 0.51 − 0.3 − 0.53 = −0.32 to 2.09 − 0.1 − 0.26 =
  1.73): **16.1**, best 15.1; at the worst it is slower than (b) and ships off on this row (17.0).

*Night City Low* (cascades and plain local maps):
- *Proof, measured:* the cascades, −2.90 (`check2-low-final`) and −2.53 (`check2-low-seamstat`, a later commit, the
  same station): **17.1** (16.9–17.3). With extraction and the caster feed on as well the saving was −1.66
  (`check2-low-all-final`, same commit as −2.90), so **extraction in place costs about 1.2 ms on this row** (inferred
  from two readings, not measured alone; §11.2): by the "no row slower" rule the main view's lists stay TypeScript's on
  Low until measured otherwise.
- *(b):* light lists and LOD (clustered culling 0.27 + LOD, est. 4 % of the neutral 1.39 = 0.06; 0.33 profile ms) ×
  (1 − 1/*s*) × 0.885 = 0.15 (0.13 to 0.18): **16.9** (16.7–17.2).
- *(c) c1:* one of the proof's two seams goes, 0 to 0.27 ms (central 0.13: `coreSeamMs` 0.53 a frame is one seam or two);
  the local caster lists move (`localShadows.ts` 0.61 profile ms × 0.885 = 0.54 bench, saved × (1 − 1/*s*): 0.27, 0.24 to
  0.32); their pass rows in the core cost est. 0.05 to 0.15; Babylon's local-map passes draw at the median almost never
  (their `passMs` reads 0 at the median in `check2-low-final`: ADR 0702 redraws a map only when a caster in reach
  changed), so their per-draw saving at the median is taken as 0. Net 0.13 + 0.27 − 0.10 = 0.30 (0.09 to 0.54):
  **16.6** (16.2–17.1).
- *(c) c2:* the geometry pass, at most half of the frame's 1,739 Babylon draws less the 355 the cascades already took
  from Babylon (`check2-low-final`): est. 400 to 700, central 550; held 50 to 80 %: 200 to 560, central 360. Removed: 360
  × 10.2 µs = 3.67 ms (2.04 to 5.71). Added: ~~the main view planned in the core, new on this row since its lists stay
  TypeScript's, est. 0.5 to 1.0~~ *(second pass, §3.2 rule 8)* the main view's lists from the core for both the
  geometry and the colour pass, replacing TypeScript's: that is extraction in place on this row, inferred at about
  1.2 ms dearer than TypeScript's lists (above), taken as 0.8 to 1.6 (est.: ±0.4, the spread between the cascades' two
  readings, −2.90 and −2.53, and the −1.66 reading's deviation of 0.38); encode 0.21 to 0.59, charged because no new
  seam's measured cost holds it (it joins c1's). Net 3.67 − 1.2 − 0.38 = 2.09 (2.04 − 1.6 − 0.21 = 0.23 to 5.71 − 0.8 −
  0.59 = 4.32): **14.5** (11.9–16.9). If the (b) gate run measures extraction alone on Low cheaper than inferred, this
  column rises toward the first pass's 14.1. Night City Low gains most because
  it draws most: its average draw costs 18.3 ms ÷ 1,739 = 10.5 µs of `passesMs` (`check2-low-final`, off side), the
  same as the cascades' measured 10.2.

*Night City Ultra* (virtual shadow maps, as High; not measured by the proof): the model's in-place saving (1.50 ms)
scaled by High's measured-over-modelled ratio (1.10 ÷ 1.22): 1.35, so **19.9**; (b) light lists (0.46 + 0.13 + 4 % of
4.37 = 0.77 profile ms) × 0.5 × 0.883 = 0.34: **19.5**; c1 nothing; c2 High's net carried (it draws about as many as High:
232 against 225 in `proof-data/wave0/summary.json`): ~~18.8 (17.9–19.5)~~ **18.7** (17.8–19.5; second pass, as High).

*The tech demo* (not measured by the proof; few draws: 97 to 118, §7.1). Its proof column is the model's: in place
14.5 and 17.1 on High and Ultra (virtual shadow maps); on Low the model has extraction in place slower (8.5), so under
the rule only the cascades' modelled share (0.5) applies: 7.9. (b) adds light lists (0.03 to 0.08). c1 on Low: one seam
fewer (0.13) and the local lists (`localShadows.ts` 0.20 × 0.790 × 0.5 = 0.08, less 0.05 of rows): 0.16, so 7.7. **c2 does
not pay here:** est. 40 to 60 geometry draws, 20 to 48 held, removes 0.20 to 0.78 ms (central 0.44); on High and Ultra a
new seam (0.26 to 0.53) and the pass's preparation (0.1 to 0.3) cost more at the centre (net −0.16, band −0.63 to +0.42,
second pass: the encode is inside the seam's figure); on Low the main view's lists from the core for both passes (est.
0.3 to 1.2: the model put extraction in place on this row 0.1 ms dearer, and the model was about 1.7 ms optimistic on
Night City Low, so the band is wide) and the encode (0.02 to 0.05) do (net −0.34, band −1.02 to +0.43; second pass). So on the tech demo c2 is
expected to ship switched off, and the column shows c1's figure with the band of a measured win. A scene with few draws
cannot pay for a hand-over with the draws it moves; Night City can.

*End of (d)* is section 7.1's, unchanged: the proof measured *s* between 2.07 and 2.44 on the moved code, so the
central *s* = 2 stands; the band's lower end (1.8) is still the proof's bar.

**As designed before the proof** (superseded by the tables above; kept for the history of R18 and R32).

**Renderer CPU p50, bench ms** (page build; central at *s* = 2, band in brackets from *s* = 2.5 with the larger pass
shares to *s* = 1.8 with the smaller; *s* is assumed, scalar and unmeasured on engine code). **Each stage's gate on a
row is the upper end of its band**; the proof gates only on Night City High.

| Sample, tier | Today | Proof, in place | Proof, both tracks | (b) | (c) | End of (d) |
|---|---:|---:|---:|---:|---:|---:|
| Night City, Low | 19.8 | 19.3 (19.2–19.4) | 18.2 (17.7–18.5) | 18.0 (17.5–18.4) | 16.1 (15.3–16.7) | 7.3 (6.5–7.7) |
| Night City, High | 18.3 | 17.1 (16.8–17.2) | 16.4 (15.9–16.7) | 16.1 (15.6–16.5) | 15.0 (14.2–15.5) | 8.9 (8.0–9.4) |
| Night City, Ultra | 21.2 | 19.7 (19.4–19.9) | 18.9 (18.4–19.3) | 18.6 (18.0–19.0) | 17.3 (16.5–17.9) | 10.4 (9.3–11.0) |
| Tech demo, Low | 8.4 | 8.5 (8.4–8.5) | 8.0 (7.8–8.1) | 7.9 (7.8–8.1) | 7.2 (6.8–7.4) | 3.8 (3.5–3.9) |
| Tech demo, High | 14.7 | 14.5 (14.5–14.6) | 13.8 (13.5–14.0) | 13.7 (13.4–14.0) | 12.5 (12.0–12.9) | 7.4 (6.8–7.7) |
| Tech demo, Ultra | 17.2 | 17.1 (17.0–17.1) | 16.2 (15.8–16.4) | 16.1 (15.7–16.4) | 14.6 (14.0–15.1) | 8.5 (7.8–8.9) |

**Correction (R32).** The "Proof, both tracks" column assumes the frame draws the main light's cascades. Night City
High and Ultra draw virtual shadow maps by default, so on their default settings that column equals "Proof, in place"
(17.1 and 19.7), and the seam's saving shows on Low and on High with cascades switched on. The (b), (c) and end-of-(d)
columns for High and Ultra were computed with the cascades' share included in (c)'s pool, so their (b) and (c) figures
are up to 0.7 ms low on default settings; the end of (d) is unaffected. P7c's measurement replaces the estimate.

These agree with R18's Night City High points (at most 17.3 at the proof; about 16.5 at (b); 14 to 15 at (c); 8.5
to 10 at the end of (d)). Night City Low has no virtual shadow maps, so its proof in place moves little; the tech demo's
moved share is small (`meshes` 0.49 and `meshBatches` 0.22 profile ms on High), so its proof in place gains under
the 0.2 ms the feeding costs. The large step on every row is (d): Babylon's per-object work, most of its per-pass and
per-draw work and the adapter logic in the "core" rows only go when Babylon stops drawing. Moving a pass removes that
pass's per-pass and per-draw work, not the per-object walk that every pass Babylon still draws shares.

**The arithmetic, Night City High, as designed before the proof** (superseded, revised 2026-12, ADR 0831; profile ms from `profile-split.md`; bench = profile × 0.838, section 7.1):
- *Proof, in place:* moved 0.6 × 2.93 (`meshes` 1.55 + `meshBatches` 1.38) + 1.62 (`virtualShadowCasters`) = 3.38;
  saved at *s* = 2: 1.69, × 0.838 = 1.42 bench, less feeding Babylon's buffers 0.2 (est.) = 1.22 → **17.1**.
- *Seam:* the per-pass and per-draw pool is Babylon's bookkeeping less per-object 3.17 + device work 1.51 + bridging
  1.32 = 6.00. The four cascades' share of it is 16 % (est., 12 to 20 %; P2 measures it): 0.96, less the core's cost for
  those draws, 16 % × (1.51 ÷ 2 + 0.11) = 0.14, = 0.82 × 0.838 = 0.69 → **16.4**.
- *(b):* clustered culling 0.41 + many-lights feed 0.13 + LOD (est. 4 % of the neutral 3.87 = 0.15) = 0.69, halved =
  0.35, × 0.838 = 0.29 → **16.1**.
- *(c):* a further 26.5 % of the pool (the geometry pass, prepass and VSM raster; 42.5 % with the cascades, est. 35 to
  50 %) = 1.59, less the core's cost 0.23, = 1.36 × 0.838 = 1.14 → **15.0**.
- *End of (d):* section 7.1's total, 10.63 × 0.838 → **8.9**.

The other rows use the same formulas with their own `profile-split.md` columns and ratios.

**What the proof taught this model** (revised 2026-12, ADR 0831). For the cascades on High the model gave Babylon's
removed per-pass and per-draw work as 0.96 profile ms, 0.80 bench; the proof measured 2.41 ms gross (`passesMs` −1.90
plus the seam's 0.51 it contains) for 147.5 draws, three times the model. It also priced the cost side the model had
as 0.14 profile ms at 1.35 ms (`prepareMs`, the core's frame and the feed). Both errors were large and in opposite
directions, which is why the net was close to the noise. The revised columns therefore price a moved pass by its draws
and the measured per-draw figure, and charge the preparation and the seam at their measured values, rather than by a
share of the pool.

### 11.2 Stage boundaries after the proof: what moved and what was rejected (revised 2026-12, ADR 0831)

**Chosen.**
1. *The local lights' caster lists move from (b) to c1.* They are read only by the local maps; feeding Babylon's
   local maps through the adapter for one stage would pay the adapter for nothing.
2. *The main view's lists stay in (b), fed to Babylon by default only where that measures faster.* Check 1 measured
   about 1.1 ms saved on Night City High, mostly from the virtual shadow maps' caster table (2.05 → 0.56 ms) that only
   virtual-shadow tiers have; on Night City Low the same switches cost about 1.2 ms (inferred, §11.1). The core needs
   the main view's lists for its own geometry pass from c2 on whichever way Babylon's buffers are fed. The (b) gate
   run measures extraction alone on Low to close the inference. *(Second pass, review RR-E2:)* the per-row default
   holds until c2. From c2, on a row where the geometry pass ships on, Babylon's colour pass must draw from the same
   lists as the core's geometry pass (§3.2 rule 8), so the core's lists feed Babylon there whatever the default was;
   on Night City Low that brings the adapter's cost with c2 (§11.1). On a row where c2 ships off, the default stands.
3. *The VSM raster leaves (c) for (d), step d3, with the kernels* (D8b). It is not adjacent to the depth group (rows 5
   to 9 of §3.2 lie between, and the many-lights pass requests its local pages); its page table, pool and mask are
   buffers Babylon's lit materials read, so it needs the buffer export; and it removes no Babylon per-pass work, because
   the engine already draws it through the raw device (P2's own reason, §8). Its caster table is already the core's
   (check 1).
4. *"The depth prepass" is the geometry pass.* The frame has no separate depth prepass: the colour pass tests against
   the geometry pass's depth (ADR 0743, `geometryPasses.ts`' header). Hair's prepass sits before the colour pass,
   not adjacent to the group, and stays with G3.
5. *The geometry-output half of the surface template, and a material surface table, move from (d) into c2.* The
   geometry pass writes albedo, normals (with normal maps), reflectivity and velocity, so the core must compose each
   held batch's surface for those outputs: the engine's PBR surface inputs and texture transforms, alpha cutout, the
   geometry flags (ADR 0785 §6.6). A material whose surface has slot contributions the core cannot compose is a
   leftover. This is part of D3 and D21 brought forward, not new work.
6. *(d) is ordered by frame region, d1 to d4* (§3.2), so a game frame keeps one Babylon slot, and **E1 (the game UI on
   host textures) moves from (e) into d1**, because Babylon's GUI drawing after the finish would be a second slot, and
   because the worker needs the UI off Babylon.
7. *The worker and pacing become stage (w), right after (d)*, with W4 and W5 built in (b) (§4). *(Second pass,
   review RR-E6:)* (w) is where they ship; the worker's host, restart, export, input forwarding and pacing policy are
   built from c2 beside (d) on the core's own test frames, the pacing gate met there on the synthetic load (§4).
8. *(Second pass, review RR-E8 and RR-E7.)* **The import slot release moves from c1 into (b)** (layout revision 6),
   because (b)'s Night City Low runs the proof's cascades and a streaming game fills the backend's fixed slot list; **the
   check that a `GPUDevice` cannot cross threads moves from (w) into (b)**, because the groups plan rests on it.
9. *(Second pass, review RR-E3.)* **Every camera's chain ends in G4 from d1** (§3.2 rule 6): split-screen and
   picture-in-picture frames keep one Babylon slot.

**Rejected.**
- *One pass at a time* (ADR 0827's original (c)): each pass would pay a hand-over until the last moved (ADR 0831).
- *Merging (b) into (c), so extraction lands only with drawing:* it would defer check 1's measured 1.1 ms on High to c2,
  and the caster table needs the core's lists regardless of who draws.
- *The VSM raster in (c) behind a reordering:* its local pages depend on the many-lights pass, which reads the
  DBuffer-patched G-buffer, so the reordering would drag Babylon-drawn decals into the group.
- *Moving every camera's geometry pass in (c):* each further camera is another seam (§3.2, rule 6).
- *The worker beside hybrid frames, or Babylon moved into the worker:* §4.
- *A frame-start group to avoid the hand-over in entirely:* not rejected but not relied on; R57 showed that dropping a
  flush moves the cost, and whether a boundary with almost nothing before it costs anything is unmeasured (c1's first
  measurement).

## 12. What this design does not settle

*(Revised 2026-12, ADR 0831.)*
- Whether wgpu's web backend can export a `GPUBuffer` (section 3.2). Checked in stage (c); first needed at (d) step
  d3. If it cannot, the raw-bindings backend carries the staged period from d3.
- **Why a hand-over costs the next pass about 0.3 ms of GPU time.** Unknown; it may be in the browser's WebGPU
  implementation. Clues for whoever looks: skipping Babylon's flush moved the cost onto the core's own pass (R57);
  Babylon's own frame already submits mid-frame where clustered lights update (`clusteredLightCulling.ts:222`), so a
  submit boundary alone may not be it, and what differs at a seam is wgpu's command buffer, its staging writes and its
  first use of imported textures. Fewer seams bound it either way (ADR 0831).
- **How many seams a frame ran.** `coreSeamMs` cannot say (`proof.md` §3); the diagnostics count of CR-A12 answers it
  from c1 on, and the per-seam CPU figure becomes a single number.
- **A failed seam and the per-cascade fallback on a real device.** A failed seam 1 and R59's per-cascade mask were
  covered by the null device and the feed's tests only (`proof.md` §6); the group's `leave` mask generalises the
  mask, so c1's acceptance includes forcing both on LudumVitae.
- **Not reviewed in the proof:** the Rust side, device loss, clusters and static blocks through the core (`proof.md`
  §6). Device loss is C1's; clusters and static blocks are leftovers of G1 until d2.
- **The texture import slot release call.** The core has none (a freed slot keeps its handle until reused); G1 imports
  many more textures (local maps, the G-buffer, surface textures), so the call (CR-A9) is needed in c1. *(Second pass:)*
  needed in (b), with the host's slot table (§11.2 item 8; `api-and-models.md` §4.5 revision 6).
- **Draws by pass.** Nobody has counted Babylon's draws per pass; every c2 figure rests on an estimate of them (§11.1).
  c2's first measurement (CR-A13).
- **Extraction alone on Night City Low.** Inferred at about +1.2 ms from two readings; the (b) gate run measures it.
- **Whether a hand-over with almost nothing before it costs GPU time** (§3.2): c1's first measurement.
- *(Second pass.)* **Whether the core's depth matches Babylon's bit for bit** (§3.2 rule 7). The engine relies on it
  between two Babylon programs today; whether a hand-written WGSL program with the same expression and `@invariant`
  matches Babylon's generated one through Tint and the D3D12 compiler is unmeasured. The test is C29; the fallback
  ladder means only a failure of the depth bias as well stops c2.
- *(Second pass.)* **Whether a `GPUDevice` or `GPUTexture` can be posted to a worker** on Edge 159 and WebView2:
  believed not (a `GPUDevice` is neither serializable nor transferable in shipped WebGPU, as far as either author
  knows); B22 confirms it in (b).
- *(Second pass.)* **Which rows are GPU-bound**, and so where a step's hand-over can ship on: read in each gate run
  (§11, "No row slower"). Check 1's High reading had GPU p50 below the row's renderer CPU.
- *(Second pass.)* **How many games draw more than one camera in a game frame** (§3.2 rule 6): not counted; d1 covers
  them either way.
- *(Second pass.)* **How often a cached layer with Babylon still casters is redrawn between d1 and d2** (§3.2 rule 3's
  fallback): each such frame loses the core's saving on that layer; measured at d1's start (task D30, R67), from
  `group_passes_left_last_frame`, so the order of d1 and d2 can be reopened before d1 is built.
- **The instanced casters' box defect** (the handoff's first engine ticket: the cascaded shadow fit reads a box refreshed
  only when the buffer grows). It changes what the cascade fit sees and lands before c1.
- **Android:** WebGPU on an `OffscreenCanvas` in a worker on Android WebView is unverified; Android keeps the page build
  until it is checked (W7).
- **Tearing and the look of paced frames:** judged by the owner at (w).
- The anim link (section 1, R13): settled by the palette copy's measured cost.
- Night City's geometry size (section 6): the proof did not report it; still an estimate.
- Whether the richest variants fit 16 sampled textures a stage (section 10): the composer's count, now in c2, where the
  core first composes surfaces.
- The owner's answers are in ADR 0828 (2026-12-23) and ADR 0831 (2026-12-24): go; passes move in groups; the worker is in
  scope and comes forward; the pacing gate's numbers; the picture rule's allowance; `coreSeamMs`; SIMD the default.
  Still the owner's, at a named point: deferred (section 7.5), when stage (d) starts; the device floor record, during
  (d); how long the wgpu fork is carried, at the end of stage (c); and the decisions listed in
  [contracts-revision-architect.md](contracts-revision-architect.md).

## Resolutions

**The engineer's issues** (`review-round2-engineer.md` §2):

| # | Issue | Resolution | Where |
|---|---|---|---|
| 1 | Babylon can't take an outside device | taken: an external-device provider in the engine's Babylon patch, also answering re-initialisation after a loss; wgpu keeps the shim | §2.2, §3.2, §3.4 (R14) |
| 2 | The proof's seam pass shows no per-pass saving | taken: the core draws the main light's cascades in place of Babylon's task; VSM raster to (c) | §8 P2, §11 (R15) |
| 3 | The 8.0 ms gate misses the model | taken: a budget per sample and tier, from the model at the proof's bar or ADR 0824's budget, whichever is lower | §5.1 (R19) |
| 4 | A26 wrong | taken: left-handed, ADR 0164 | §10 Conventions, A26 (R22) |
| 5 | No per-draw core cost; only High modelled | taken with changes: a core per-draw row (0.5 µs a draw, est.) and all six rows; the band comes from *s* (2.5 to 1.8) and the pass shares instead of a flat ±1.5 ms, which gives ±0.4 to ±1.2 ms by row | §7.1, §11.1 (R18) |
| 6 | (b) wider than it looks | taken: meshes, casters and light lists for steady thin batches; thin-instance buffers re-pointed after growth | §11, §4 rule 7 (R17) |
| 7 | Material library unplanned | taken: a named package in (d) | §11 (R21) |
| 8 | `myco-wire` row header wrong for columns | taken: `wire_columns!` for the hot store | §1 (R3) |
| 9 | Worker `rc-plan` reads GPU-dependent sizes | taken: GPU time enters through the result ring, a frame later in the worker build | §3.1 (E19) |
| 10 | Native calls are the floor | taken | §7.1 |

**Contracts the engineer marked partly or not met:**

| Contract | Resolution | Where |
|---|---|---|
| E3 late columns | taken: phases, store read-only after `plan`, features write arena and per-view rows only, dev assert | §3.1 |
| E4 plan summary fields | taken: the view plan table's fields and who decides drawn size | §3.1 |
| E6 device, seam, loss | taken: provider, flush behaviour, loss path | §2.2, §3.2, §3.4 |
| E7 pass declaration | taken: fields, order as data, lifetime, culling | §10 |
| E8 bind groups, limits | taken with changes: their four groups; a limits floor and a build-time packing rule instead of a run-time fallback | §10 |
| E10 gates | taken with changes: per-row budgets plus `plan` and `execute` budgets and clocks | §5.1 |
| E12 conventions | taken | §10 Conventions |
| E14 native host | taken with changes: what is fixed now; the rest waits for ADR 0541 | §10 |
| E19 dynamic resolution | taken | §3.1 |
| E20 features and limits | taken: the list, with each fallback | §10 |
| E21 shader pack | taken: version check, refusal, dev reload; format is theirs | §10 |
| A17 (their adoption of my seven fields) | superseded by R23: no public field before (c); each later field has its record | §10 |

**Rulings:**

| Ruling | Section | Ruling | Section |
|---|---|---|---|
| R1 frame calls | §0, §1.4, §3.1, §4 | R14 device sharing | §2.2, §3.2, §3.4 |
| R2 memory growth | §0, §3.1, §4 | R15 proof | §8 |
| R3 one layout | §1, §5.2 | R16 SIMD and layout | §0, §1.1, §1.2 |
| R4 change protocol | §0, §1.4, §4, §8 | R17 (b) scope | §4, §11 |
| R5 results | §0, §5.2 | R18 per-stage costs | §7.1, §11.1 |
| R6 handles | §5.2, §9 | R19 gates | §5.1 |
| R7 handle supply | §5.2 | R20 raw-GPU kernels | §10, §11 |
| R8 shader slots | §7.5, §10 | R21 uncounted work | §11 |
| R9 surfaces | §2.5, §11 | R22 conventions | §10 |
| R10 queries | §1.4, §3.5, §4 | R23 public API | §10 |
| R11 worker | §0, §4, §8 | R24 labels | §10 |
| R12 asset memory | §2.4, §3.4, §6 | R25 length | throughout: layouts, ABI, slots and tasks point to `api-and-models.md` |
| R13 linking | §1 | | |
