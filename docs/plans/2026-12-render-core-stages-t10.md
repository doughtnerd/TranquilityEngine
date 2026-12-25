# Render core stages: seam T10 (layout revision 7) and the Rust half of T3's refresh

One lead (Opus), one worktree, before wave 4. Base `7ddd39dab` (milestone SM2, local `master`); branch
`stages/t10-rev7`. Nothing else is running: you are the only writer of every file below.

## First

As [the wave 3 page](2026-12-render-core-stages-wave3.md), section "First", with two corrections:

- A worktree with no `node_modules` resolves the parent checkout's. **Do not stop for it.** Run `npm install` and
  `npx patch-package` only if a TypeScript check cannot find a package.
- Tests that construct a `BabylonRenderer` may fail in your worktree for the missing Babylon patch. Report them; they
  are the coordinator's on the merged result.

## Read before you write

- `CLAUDE.md`; both ground-rules files; the wave 3 page's "Rules", "Checks you run" and "Report" sections, which bind
  you except where this page says otherwise.
- `docs/design/0827-render-core/api-and-models.md` §4.5 (layout revisions 6 to 8), whole, and the export table's rows
  it cites (`execute_group`, `seam_masks_ptr`); `architecture.md` where §4.5 points.
- `native/render/crates/render-abi/src/tables.rs` and `exports.rs`, the generator and the layout tests, as revision 6
  left them; `render-core/src/frame.rs` and each stage's `mod.rs` (`lod`, `occlusion`, `lights`, `casters`, `batch`).
- **Every line of [the build log](2026-12-render-core-stages-log.md) that says "revision 7"**
  (`grep -n -i "revision 7"`): read each entry whole. They are the stages' own lists of what they lack.

## What you build

### 1. The specification, committed first

`docs/plans/2026-12-render-core-stages-rev7.md`: one table in §4.5's shape (where, change, type, writer, read by) with
**every** addition of revision 7, the new exports with their arguments and class, and the stage order. Wave 4's briefs
point at it, so a field's meaning is stated where its name does not carry it. Commit it before any code, and keep it
true as you build.

Revision 7 is the union of:

- **§4.5's revision 7 table** (the group call): `execute_group(group)`, `seam_masks_ptr()`, pass kinds 3 to 6, the
  pass columns `target_slot`, `target_layer`, `source_slot`, `source_layer`, `load_mask`, `group`, the shadow view's
  flags and `light_pos`, the `Diagnostics` words, `STATUS_PARTIAL`, `GROUP_DEPTH`. **The design's second pass rules:**
  no `group_failures_total` in the core (R62: the host counts failures) and no `seam_encode_us_last_frame` (R63). The
  plan's T10 row names `groupFailures`; the design is later and wins.
- **The stages' inputs** (log, "Stage inputs wait for revision 7"): frame flags `LOD_SELECT`, `OCCLUSION`, `LIGHTS`,
  `LOCAL_CASTERS` in place of `set_selecting`, `set_occluding`, `set_lighting` and the rest; the LOD group table with
  `Capacities.lod_groups`; the view columns each stage listed (f64 where the stage computes in doubles); the tier
  values; the per-drawable occlusion columns; the light flags and `Light.shadow_caster_budget`.
- **What the page-side tasks listed:** the view row's layer mask or owner and `view_flags::SCENE_POST` (B16);
  `FrameSettings.overlay_vertex_count` and `overlay_range_count` (B17); the counts and sizes `Results.ts` lacks
  (B11: decide which are layout and which are not, and say); a capacity for the palette arena (B8, wave 4); timer
  slots for the stages `stage_us` has no slot for; `lights_block(which, out_ptr)` (B9); `local_casters(out_ptr)` and
  pass kinds 3 and 4 (C18; the same kinds as §4.5's); `batch_writes()` and `batch_written(stream, out)` (B6b).
- **Corrections the log lists** for `tables.rs` (the stale sentence on the lights capacity).

Where two entries ask for the same thing under two names, declare it once and say so in the specification. Where an
entry asks for something that is not layout (a wire header, a name table), say whose it is and leave it.

### 2. The declarations

- `render-abi`: revision 7, **additive only** (new tables, new columns after a table's last, new flag bits, new
  constants; no revision 6 offset moves; unused fields are zero). The revision constant becomes 7. The generator's
  output (`src/engine/render/core/abi.generated.ts`, and the C header C14's emitter writes) and the layout tests come
  with it.
- **Every new export, with a stub body** that returns the status the design gives for "not built" (or 0 where the
  design gives none: say which), its line in `render-abi/src/exports.rs` and in the built module's test list. C2, C18's
  follow-up, B6b's and B9's readers fill them later without touching `render-abi`.

### 3. The stages read the layout

- `render-core/src/frame.rs` reads each stage's switch from `frame_flags` and its inputs from the tables, and hands
  them to the stage through the stage's existing input functions. **A stage's own interface and its oracle tests do
  not change:** the frame is the adapter from the tables. With a flag clear the stage does what it does today while
  off (reserves nothing, publishes the host's values).
- **Order: LOD before occlusion.** With `LOD_SELECT` set, occlusion reads the core's levels (`LodOut`); with it
  clear, the host's, as today (the wave 2 review's finding 2). Check the order against the TypeScript visibility
  stage and say what you found.
- Tests through `frame` (or the built module) for each flag: set, the stage's output equals its oracle vectors'; clear,
  nothing changes from today. Show each fails without your change.

### 4. T3's refresh (the Rust stubs wave 4 builds in)

- `render-core/src/{gpu,pipeline}/` as stub modules (C3, C4a) with the `reserve(capacities)` and `run(frame)` pair, the
  output struct the next stage reads, and their lines in `lib.rs` and `frame.rs`.
- C2's call beside `execute_seam` in `frame.rs`, and its two exports' file in `render-wasm/src/exports/`.
- The files B8 and B10 fill, if revision 6 left them without what revision 7 adds: `render-core/src/skin/` (the
  palette arena's capacity), `render-plan/src/query.rs`.

## Your files

`native/render/crates/render-abi/src/**` (not `src/bin/`, unless the header's emitter must learn a new type: say so);
`native/render/crates/render-core/src/{lib,frame}.rs` and the new stub folders; `render-wasm/src/lib.rs` and
`src/exports/**`; `render-plan/src/lib.rs` if a line must be added; `src/engine/render/core/abi.generated.ts` and
`abi.ts`'s re-exports; the layout tests; `native/render/test.mjs`'s export list; the specification. **Not yours:**
any stage's own files (a change you need there goes in the report as exact text, unless it is the one line that
reads a frame flag in place of a removed setter: then make it and list it), every TypeScript file but the two named,
`docs/**` but the specification, the committed wasm (rebuild to test, then `git checkout -- src/engine/render/core/wasm`).

## Checks

`cargo test --workspace` in `native/render` (397 pass, 1 ignored at the base); the six vectors checks
(`npx vitest run --config native/render/testdata/<stage>/vitest.config.mts` for `batch`, `casters`, `cull`, `layout`, `lights` and
`occlusion`); `node native/render/build.mjs` then
`node native/render/test.mjs` (37 pass at the base; more with your exports), then revert the wasm folder;
`NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit`; `npx vitest run src/engine/render/core`. Report the module's
raw and brotli size as built.

## Report (at most 500 words)

As the wave 3 page's, plus: the specification's path and its count of additions; each place two log entries
disagreed and what you chose; each log entry you did not take into revision 7 and why; what wave 4's tasks (B3, C2,
B8, B10, B12, C3) can now do without touching `render-abi`, and anything they still cannot.
