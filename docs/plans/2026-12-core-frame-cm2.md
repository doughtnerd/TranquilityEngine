# The core frame: milestone CM2 (shadows, a lost device, the worker)

Milestone CM2 of [the core frame's plan](2026-12-core-frame.md) (its section 4), cut into waves at its start as that
plan says. The design ([core-frame.md](../design/0827-render-core/core-frame.md) §3 f2, "The worker (w)", §4.4, §5)
owns task IDs, day figures, dependencies and acceptance; this file owns order, file ownership, seams and the rulings
made while cutting. The ground rules are [the stages' ground rules](2026-12-render-core-stages-ground-rules.md) and
section 9 of the plan. Checks and readings go to [the log](2026-12-core-frame-log.md).

## State at planning (2026-12-26, checked in the code by a read-only agent and the coordinator)

- CM1 is built: the frame draws lit, opaque and cutout builtin materials with one sun and ambients, unshadowed,
  tone-mapped. Layout revision 9. The colour pass has a shadow slot that is the constant 1 (`colour.wgsl` 244).
- **Early starts, merged:** D1's first part (about 7 of 15 days: history and persistent textures, culling, aliasing,
  kinds and phases; **left:** mip and layer views, buffers as graph resources, the resolve target, and the dispatcher
  following the graph's order instead of the fixed `CORE_FRAME`); D2's first part (the rest is CM3's); W1 (the worker
  host, six files in `src/engine/render/core/worker/`, **not reachable:** no `worker` switch, nothing imports
  `WorkerSurface`, the player's Vite config has no worker entry, its clock carries no clear colour).
- **What the cascade work starts from:** the hybrid's `passes/cascades.rs` (its own pipelines and buffers, alpha
  through import slots), the caster lists (`casters/cascades.rs`, `casters/local.rs`), `caster.wgsl`; the cache's
  rules are TypeScript (`render/lights/cachedCascade.ts`, `babylon/cascadeCache.ts`); matrices come from Babylon's
  generators. On the core-frame path nothing writes the casters' pass row (kind 1) or a shadow pass row, so the
  caster lists are empty there.
- The device trait has render passes only: no texture-to-texture copy, no layer or mip view of a texture.

## Rulings made at the cut (the coordinator)

- **R78. Local shadow maps are drawn and checked in CM2; they are received in CM4.** The colour pass lights with one
  sun and ambients until the light lists arrive (D9′, f4), so C7a's spot maps and point faces have no receiver yet.
  CM2's exit judges them as the design says, by depth against Babylon's. The `localShadows` cannot-draw row stays
  until CM4; `sunShadows` goes at D7′'s merge. Cascades for a second to fourth cascaded sun are drawn (C17's widened
  scope) and likewise received in CM4.
- **R79. The core writes the shadow passes.** F8 owns, with the matrices, the casters' pass row (kind 1) and the
  shadow pass rows on the core-frame path (the hybrid's feed keeps writing them on its own path). The cascade view
  and pass tables' writer becomes the core for a core-frame World.
- **R80. The device trait gains a texture-to-texture copy and layer and mip views** (wave 0), so the cascade cache
  saves and restores a layer by a copy, as Babylon's does, rather than by a drawn blit.
- **R81. The hybrid's `passes/cascades.rs` is not changed in behaviour.** The core frame's shadow pass may move pure
  helpers out of it into a module both import, provided the hybrid's tests pass unchanged. The hybrid path goes at
  the cut-over (CM7).
- **R82. The cache's rules are ported to Rust inside C17** (a leaf, against the TypeScript's unit tests as its
  oracle).
- **R83. The harness learns the shadow maps** (new task H1, about 2 days, est.): Babylon's cascade layers and local
  faces by label, the core's `shadow.*` targets layer by layer, compared by depth step.
- **R84. The timing station follows the design's recommendation A** (two Worlds in one page with a control launch),
  built from engine-internal entry points in the station page, which is a tool and not a sample. If a second World
  cannot be hosted that way it falls back to C (interleaved loads, ten an arm, A/A loads for the spread) and every
  report says so. The public entry point for a second World stays the owner's open item.
- **R85. Overlapping camera rectangles (carried from CM1):** a camera whose rectangle overlaps an earlier one's gets
  its own depth and G-buffer targets and is composed over the earlier picture in camera order. Task V1, about 3 days
  (est.).
- **One core a page stays** (the owner, 2026-12-26: until CM8).

### Rulings made while building (the build log has each one's reason)

- **R86. The cache's decisions are the plan's** (amends R82): F8 writes the save, restore and redraw rows from a port
  of `cachedCascade.ts`; C17's pass performs them.
- **R87. A pass module performs the copy passes it declares**; the dispatcher performs none for a pass with a module.
- **R88. Task F8h** (Sonnet): the host's new frame settings, the cascaded flag and the shadow pass names.
- **R89. D1b is the single writer of `passes/mod.rs` and the device crates in wave 1.**
- **R90. Task W11, bytes to the worker:** a World's mesh bytes and texture levels cross to the worker with the frame
  that names them, and the worker's answers (visibility, LOD level) come back with `framed`. Without it a worker
  frame drew its background only.
- **R91. Task C18, plain directional maps:** a casting directional light that is not cascaded (the Low tier's sun,
  and each sun past the tier's cascaded lights) gets one plain map, as Babylon's path gives it. The design had it in
  this milestone's scope and no task did (the review's first finding).
- **R92. Task C19, the maps' remaining differences from Babylon's** (found by the harness on a GPU, 2026-12-26): a
  cascade also leaves out the casters whose shadow cannot enter the view (Babylon's `shadowedSides`, the view's
  sides the light does not shine in through, moved out 2 m: the plan writes the cascade's six box planes only, so the
  core draws casters behind the camera that shadow nothing seen); and what is left of the local maps' differences
  once R1's fixes are in.
- **Review tasks R1 and R3** (the independent review's findings 2 to 8): the shadow passes after a lost device, list
  room for the local lights' casters, the graph's pass budget; the worker's hang watchdog as a duration and the
  laid-over canvas following the page canvas.

## Tasks

| Task | What | Raw days | After | Verified by |
|---|---|---:|---|---|
| S0 | the seams (below) | 4 (est.) | | unit tests, the check batch |
| D1b | the frame graph's rest: buffers, the resolve target, the dispatcher follows the graph's order | 6 (est. of the 8 left) | S0 | unit |
| F8 | cascade splits, stabilised matrices, local shadow views, and the shadow passes' rows, in `render-plan` | 4 | S0 | oracle against Babylon's matrices (unit) |
| C17 | the cascade pass in the core frame with its cache, up to four cascaded suns, on the pipeline manager | 4 | S0, F8's rows (frozen in S0) | null draw log; H1 |
| C7a | local spot maps and point faces with their face cache | 3 | C17 | null draw log; H1 |
| D7′ | shadow filtering in the colour pass (PCF and PCSS), the sun's cascades | 5 | S0, V1 | the harness's picture |
| F7 | a lost device recovers in the core frame | 4 | S0 | a new smoke case |
| V1 | a camera's own targets where rectangles overlap | 3 (est.) | S0 | a harness fixture with two overlapping cameras |
| H1 | the harness captures and compares shadow maps | 2 (est.) | | its own tests; the coordinator's run |
| W8′ | the worker in an exported build and its loader | 2 | S0 | the export run |
| W4′, W9′ | pacing; input, resize and visibility | 5 + 3 | S0 | smoke cases (one lead: both edit `WorkerSurface.ts`) |
| W5′ | restart and device loss in the worker | 3 | F7, W4′ | smoke case |
| W2 | the page side through `render-page`, packets each frame | 4 | W4′ | unit, smoke |
| W10 | the job that runs the worker build at each milestone | 1 | W8′ | a script the coordinator runs |
| F9 | the two-World timing station with its A/A run | 4 | | the coordinator's run |
| F11 | the first two timed rows (Night City and the tech demo at High; recorded, not gated: the frames are not whole) | 1 | F9, D7′ | the coordinator |
| C-f | view depth falls back to `R16Float` without `float32-filterable` | 0.5 | S0 | unit |

## The seams (wave 0), committed before wave 1 branches

- **S0a, the layout and the pass stubs (one Opus agent, Rust):** layout revision 10 (`render-abi`, the generated
  files, `layouts.md`): the shadow pass rows as the core frame reads them (a layer index in place of an import slot),
  per-cascade split distances, the casters' pass row's rule, the shadow passes' names for `passMs`, the frames-in-flight
  byte of `FrameSettings`, the tier words F8 needs; pass ids for the cascade and local shadow passes
  (`pipeline/keys.rs`), their stubs in `passes/mod.rs` and `passes/sources.rs` placed before the geometry pass, the
  graph's names and formats for `shadow.cascades` (a depth array, persistent), the spot maps and the point faces
  (`graph/names.rs`); **the receiver's contract** in `render_shader::colour`: group 3's shadow bindings and the
  `Shadows` uniform block, written by C17 and C7a, read by D7′.
- **S0b, the device (one Opus agent, Rust):** layer and mip views and a texture-to-texture copy in the device trait
  (`render-device`, `render-wgpu`, `render-null` with the null device logging them), the graph's layer and mip views
  over them (`graph/**` but `names.rs`), `Caps.float32_filterable`.
- **S0c, the worker's switch (one Sonnet agent, TypeScript):** `Graphics.renderCore.worker` in `flags.ts`,
  `createRenderSurface.ts` making a `WorkerSurface` for it, the player's Vite worker entry, the clear colour in the
  worker's clock, a smoke case written (the coordinator runs it). The coordinator records the switch under ADR 0829.

## Waves

- **Wave 1 (after S0), eight agents:** F8 (`render-plan/src/shadows*.rs`, the plan entry, its TypeScript rows);
  C17 (`passes/shadows.rs`, the cache port as a leaf); D1b (`graph/**`); F7 (`CoreSurface.ts`, `pipeline/manager.rs`,
  the re-send of meshes and textures, the said-once flags); V1 (`gbuffer.rs`, `colour.rs`, `tonemap.rs`, `present.rs`,
  `scene.rs`); W8′ (the export, the Vite config, the loader); W4′ with W9′ (`worker/**`); H1 (`tools/render-core-frame`).
  F9 starts beside them (`tools/`, the bench).
- **Wave 2 (after wave 1's merge):** C7a (`passes/local_shadows.rs`); D7′ (`colour.wgsl`, `render-shader/src/colour.rs`,
  `passes/colour.rs`: single writer, after V1); W5′; W2 (`render-page/**`, `worker/packetFeed.ts`); W10; C-f.
- **Wave 3 (the coordinator):** the harness on cascade layers and local faces (frames that redraw a cached layer and
  frames that restore it included), the playground's picture, the lost-device case, F9's A/A run and F11's two rows,
  the independent review and its fixes, CM2's exit.
- **The critical path:** S0 (about 4) → F8 (4) → C17 (4) → D7′ (5) → the exit: about 17 raw days and the exit, an
  estimate. C7a, the worker tasks and F9 sit beside it.

## Hotspots and who writes them

| File | Writers, in order |
|---|---|
| `render-abi/src/tables.rs`, the generated layout files | S0a only; a later need goes to the coordinator |
| `passes/mod.rs`, `passes/sources.rs`, `pipeline/keys.rs`, `graph/names.rs` | S0a, then the coordinator at each merge |
| `graph/**` (but `names.rs`) | S0b, then D1b |
| `render-device`, `render-wgpu`, `render-null` | S0b, then the coordinator |
| `passes/colour.rs`, `passes/scene.rs` | V1 (wave 1), then D7′ (wave 2) |
| `colour.wgsl`, `render-shader/src/colour.rs` | S0a (the contract), then D7′ |
| `passes/gbuffer.rs` | V1 (wave 1), then C-f (wave 2) |
| `frame/CoreSurface.ts` | S0c (the clock), then F7 |
| `worker/**`, `worker/protocol.ts` | S0c, then W4′ with W9′, then W5′ and W2 (wave 2, separate files where they can; W5′ first where not) |
| `frame/cannotDraw.ts`, `frame/parts.ts`, `frame/hooks.ts`, the wasm modules, the status row, the log | the coordinator |

## CM2's exit (the coordinator)

1. Each cascade layer and each local face within one depth step of Babylon's on the same held frame, cached and
   restored frames included (H1).
2. The playground's picture under the picture rule where nothing else it uses is missing; the fixture with shadows on.
3. `GPUDevice.destroy()` recovers behind the loading screen, in the page build and in the worker.
4. The worker build runs the playground's core frame in an exported build, paced (W10's job).
5. The timing station's A/A run and the two timed rows, recorded.
6. The independent review, the smoke spec, both browser projects against CM1's exit with every default off, `npm test`.
7. The status row, the log with human-day figures, merge to local `master`.

## The exit's ruling

- **R103. A map is judged against the scene where Babylon's lacks casters the scene has.** While a caster keeps
  moving Babylon's point face reads without it, and at first load Babylon's point and spot maps are empty; the
  core's hold the casters in both. The core is not changed to match; both are reported to the owner as findings on
  Babylon's path (or, for the first, on the harness's read of it, which the held task H4 would decide).
