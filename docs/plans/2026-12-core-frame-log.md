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

## Lessons

- **A task table made from a design's pass list inherits the list's holes.** The old group of screen-space passes had
  no task in two successive tables; only an audit from the code found it. Audit from the code before cutting waves.
- **A plan's "files" column is a claim until someone reads the wiring.** The review found four files every pass must
  touch (`passes/mod.rs`, the pipeline source, the surface, `Results.ts`) that no task owned.
