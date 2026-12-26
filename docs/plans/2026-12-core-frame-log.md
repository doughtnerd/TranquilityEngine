# Render core: the core frame's build log

The log of [the core frame's plan](2026-12-core-frame.md). The log of stages (a) and (b) is
[the stages log](2026-12-render-core-stages-log.md); its "Lessons" and "Owner decisions" still bind.

## Owner decisions

- **2026-12-25, option C** ("I see, yes. Switch to c"): no further hand-over stage with Babylon; the core's frame built
  whole and cut over once (ADR 0834).
- **2026-12-25, the cuts** ("Yes, apply those cuts and size the larger lever"): two timed rows a milestone; defaults
  stay off; merge checks once a batch; both browser projects baselined at a milestone's start.
- **2026-12-25, progress reports** say where the current stage sits and list every stage still to come.
- **Standing:** each milestone is merged to local `master` when its checks pass; nothing is pushed; no pull request;
  browser specs at a milestone's end (the smoke spec at a wave's merge); Opus for agents, the strongest model for
  coordination; SIMD unless a significant measured slowdown; no quality traded for speed.

## The baseline for CM1 (2026-12-25, `7d0d73931`, sources unchanged since)

`npm run typecheck` exit 0; `npm test` 2,006 files, 19,971 tests pass, 8 skipped, 1 todo; `cargo test --workspace
--locked` in `native/render` 507 pass, 1 ignored; `npm run build` exit 0; the browser suite 310 pass, 3 on their retry
(`graphics.spec.ts:41`, `shadergraph.spec.ts:208`, `three-d.spec.ts:252`), 2 skipped; the slow project 52 pass, 5 fail
(`lighting.spec.ts:59`, `navsample.spec.ts:60`, `render-bench.spec.ts` forest-thin, `techdemo-sample.spec.ts:146`,
`ui-css.spec.ts:717`; all five fail before the render core's first commit), 1 on its retry, 5 not run.

## The re-plan (2026-12-25)

- **The design revision** (`core-frame.md`, one Opus author): steps f1 to f7, the switch, the reference harness, the
  task table. The coordinator checked its sums and ruled on its open points (R70 to R77).
- **An audit of the code against the table** (one Opus agent, read-only) found twelve things the engine draws with no
  task, in ADR 0832's table as in this one: tasks F16 to F27 and scope named into seven tasks, 59 raw days.
  Spot-checked against the code (the seven files it cites exist; `BabylonRenderer.ts:962`; `postChain.ts:20`).
- **The plan's independent review** (one Opus agent, read-only): twelve findings, all taken (the plan's section 13);
  spot-checked (`backend.rs:1389`, `host.rs:1`, `render-device/src/lib.rs:177`, `passes/mod.rs`). It added task F28.
- **Totals:** 583.4 raw days, 163.9 calibrated person-weeks, 182.7 with the class changes undone. Estimates.
- **Human-days (est.):** the re-plan about 3 (the design 1.5, the audit 0.5, the plan and its review 1).

## CM1, wave 0 and wave 1 (2026-12-25)

- **Wave 0, the Rust seams** (one Opus agent; merged `6c2cadc6b`): the exports (`execute_frame`, three
  `present_surface_*`, `warm_request`, `warm_progress`, `draw_log`, `device_attach_null`), the pass modules and
  `execute_core_frame`, the key ranges (`pipeline/keys.rs`), the dispatching source, the `null-device` feature.
  `cargo test`: 520 pass. About 2 human-days against 4 planned (est.).
- **Seam T15:** `build.mjs` builds, hashes and commits a third module, `myco_render_null.wasm` (466,022 bytes;
  149,800 brotli); the page's module is 586,976 bytes (188,547 brotli) with the new exports. `--check` ok; the
  module's Node tests 39 pass; the core host's unit tests 192 pass; `tsc` clean.
- **C26** (Sonnet; merged): the isolation check's script, 14 unit tests. Its browser part is the coordinator's, at
  CM1's exit. 1 human-day against 1.
- **C24, the review of the Rust side** (Opus, read-only). Twelve findings, checked against the code:
  - *Must fix, taken at once* (one agent, `cm1/c24-fixes`, the coordinator's files granted): 1, published addresses
    stay readable after `frame_begin` and `execute_frame` does not check `plan` ran; 2, the core frame never
    attaches the mesh geometry to the device's epoch; with 7 (a pass's `setup` gets the pipelines), 4 (the
    bind-group cache's linear scan) and 8, 11 (a late attach landing in a new core; a stale comment).
  - *Must fix, a wave 2 task:* 3, batching and culling decide by the hybrid frame's flags and list only pass kinds
    0 and 1, so the geometry pass would get no ranges: **C7b's lists half** (`render-core/src/batch/**`,
    `cull/**`), after C16's flag and pass kind.
  - *Into briefs:* 5, the null device's `ended_views` grows a frame (sent to F28, running) and `draw_log` drains
    the log (F10); 6, a present surface's handle must keep its epoch, id and canvas and be made again on a new
    device (D23).
  - *Later, with their tasks:* 9, one vertex and one index buffer a mesh, labelled as the cascades' (a mesh arena:
    with D24's scale, CM3); 10, two pipeline counts (C17); 12, the per-view walk costs passes times rows when the
    delta path is not taken (F12's profile).

- **Wave 1's first batch, merged** (`7d83bfa6f`; human-days are estimates of what a person would have taken):

  | Task | What | Days, planned | Days, est. |
  |---|---|---|---|
  | T12 (F1) | the switch, `createRenderSurface` choosing, the surface and host as stubs, `frame/hooks.ts`, the null-device choice | 2 | 1.5 |
  | C6 | frame graph v0: declare, compile, targets; `execute_frame` filled | 5 | 4 |
  | C15 | `geometry.wgsl` and `render_shader::geometry`: 136 variants, records, targets | 6 | 5 |
  | C16 | layout revision 8 (ABI `0x28a6d418`): view and material columns, records 21 to 25, the core-frame flag, pass kind 7 | 5 | 1.5 |
  | F28 | `R16Float`, `Rg16Float`; timestamp queries in the wgpu backend; the null device in step | 3 | 3.5 |
  | C24's fixes | findings 1, 2, 4, 7, 8, 11 | 2 | 1.5 |

  Checks on the merged result: `cargo test` 594 pass, 1 ignored; `build.mjs --check` ok; the module's Node tests
  39 pass; `tsc` clean; Vitest `src/engine/render` 315 files, 2,613 pass. Modules: `myco_render.wasm` 627,757
  bytes (201,934 brotli); `myco_render_page.wasm` 50,618 (20,470); `myco_render_null.wasm` 492,257 (158,119).
- **Found at the merge:** F28's null device allocated its query store when made, which aborted `arena_growth` (a
  null device is made there with every allocation refused). F28's own run showed 528 where 534 were expected and it
  did not look: an aborted test target prints no result, so a summed count hides it. The store is now held in the
  device. Two seam tests still expected `execute_frame`'s stub status; they take the real one.
- **Lines agents reported for files outside their own, taken:** the wgpu backend's format tables
  (`checks.rs`), its header; `graph/names.rs` (`gbuffer.normal` is view-space); the four pass names in
  `PassRecord.ts`. **Held for the task that uses them:** `query_args_ptr` (export, static, `CoreMemory.ts`, the
  smoke test) and the query block's wire records (C9's queries); `pipeline_fallback_draws` and
  `pipeline_skipped_draws` in `results.rs` (C7b); `palette_bytes` in the skin stage (D24);
  `render-shader` as a dependency of `render-core` (C7b, which decides how the shader text reaches the module);
  `graph.set_surface_size` from `present::setup` (D23); the material's `reactive`, F0 factor and per-instance
  geometry flags, which no column holds (C15's host half and C7b).
- **Seam T13** written (`tests/e2e/render-core-frame.spec.ts`): switch off, nothing of the core is fetched;
  switch on, the played World runs frames, loads the GPU build and never the null build, names each missing thing
  once with its task, and raises no error. It runs at the wave's end, with F2 merged.

- **Wave 1's second batch, merged:** C4b (the warm-up wait; 4 days planned, 2 est.) and F2 (the core's surface and
  render host; 6 planned, 4.5 est.). Wired by the coordinator: C4b's registration in `hooks.ts`; the core-frame flag
  set by a whole-frame host (`CoreHost.ts`); the surface's warm-up test goes over the real wait (a test that fills
  a one-part slot with a fake collides with the real registration: each such seam test is replaced by one over the
  real part when its task merges; the presenter, frame stats and draws fakes go at D23's, C9's and F10's merges).
- **Seam T17:** the shared targets' formats frozen (`graph/names.rs`, `core-frame.md` §3); the stub colour pass
  makes `scene_colour` at the surface's size and clears it, so the tone map and present have their input; the graph's
  declaration API frozen as C6 documented it.
- **Checks at the wave's end** (HEAD `23fa1fdb6`): `cargo test` 604 pass, 1 ignored, 123 targets;
  `build.mjs --check` ok; the module's Node tests 39 pass; `tsc` clean; Vitest `src/engine/render` and the
  guards, 321 files, 2,658 pass. Modules: `myco_render.wasm` 632,111 bytes (203,170 brotli);
  `myco_render_page.wasm` 50,618 (20,470); `myco_render_null.wasm` 496,581 (159,735).
- **The smoke spec** (`tests/e2e/render-core-frame.spec.ts`, Chromium, a real GPU): 2 pass. With the switch off a
  played World fetches nothing of the core; with it on, the playground's World runs its frames in the core, the GPU
  build is loaded and the null build never, each missing thing is named once with its task, no error. (The spec's
  first run failed on its own pattern for a task id, `D8b″`.)
- **The pilot's measures** (plan section 11): C16, the task ruling R71 moved from class I to R, took about 1.5
  human-days against 5 raw (under 1.6 times raw: the calibrated total stands). F2 took about 4.5 against 6 and routed
  every plugin: not split. Merge conflicts on the seam files: none. Leaves: none were used (every lead kept its
  task whole), so the measure has no data; later waves keep leaves only where a brief names them. The wave: about
  26 human-days of work (est.) against 38 raw planned for wave 0 and wave 1.

- **The wave's independent review** (Opus, read-only; everything by reading). Checked against the code before acting.
  - *Must fix, taken at once* (agent `cm1/w1-fixes-rust`): 1, the template and revision 8's material columns
    disagree (`uv_transform` unread, one sampler bound for four choices, `VERTEX_COLOR` and
    `NORMAL_MAP_GREEN_DOWN` unread); 2, `MaterialValues::default()` is metallic. With them: 8, a column for the
    dielectric F0 factor (Babylon's is the material's specular intensity), revision 8 amended in place since nothing
    consumes it; 3 and 9, the layout's doc rules (normals are view-space; the colour targets' locations are fixed,
    blur velocity last; jitter in NDC, `view_projection` includes it); 7, `finish` is drawn over the canvas by
    present, never copied (`rgba8unorm` to a `bgra8unorm` surface cannot be copied).
  - *Should fix, taken at once* (agent `cm1/w1-fixes-ts`): 4, a second core-frame surface on a page stayed blank
    for ever (`CoreBusyError` logged, never retried; `viewAllocator` makes tiles and prepared surfaces): it now
    waits for the core and starts; 5, a frame the core refuses, and a failed re-attach, said nothing: one error a
    status; 6, the path guard followed only `load: () => import()` and its comment stripper could hide imports;
    `WorldScan`'s allocation every 30th sync and its warnings kept across a World claimed again.
  - *Into wave 2's briefs:* Chrome quantizes timestamp queries to 100 µs unless its developer flag is on, so a small
    pass reads 0 or 0.1 ms (C9 says so, and the timed rows run with the flag); a timed pass whose encoder is never
    submitted may read its slot's last values (C9: a tag counts only for an encoder that was submitted).
  - *On the smoke spec:* until D23 attaches a present surface the frame has no size and no GPU command but the
    frame's end runs, so the wave 1 spec proves the load, the warnings and no error, not GPU work. It now also fails
    on a WebGPU validation message; D23's case is the GPU proof.
  - *Sound, as read:* the graph against the dispatcher and a replaced device; the timestamp ring's slot rules; the
    surface's lifecycle; the warm-up's drain; the hybrid path unchanged; the row writers' strides.
- **Open, for the owner when it matters (CM2 at the latest):** a page has one core, so one core-frame World draws
  at a time and another waits. Prepared (hidden) Worlds and several Worlds on one page need either a core a World or
  several Worlds in one core; the design does not say which.

## Lessons

- **Check that every test target printed a result.** A target that aborts (an allocation refused, a stack
  overflow) prints an error line and no `test result`, so a sum of the result lines looks clean. Every brief from
  wave 1's second batch on says so; the coordinator greps for `^error` beside the sum.

- **A task table made from a design's pass list inherits the list's holes.** The old group of screen-space passes had
  no task in two successive tables; only an audit from the code found it. Audit from the code before cutting waves.
- **A plan's "files" column is a claim until someone reads the wiring.** The review found four files every pass must
  touch (`passes/mod.rs`, the pipeline source, the surface, `Results.ts`) that no task owned.
