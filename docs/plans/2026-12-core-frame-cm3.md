# The core frame: milestone CM3 (every object kind)

Milestone CM3 of [the core frame's plan](2026-12-core-frame.md) (its section 4), cut into waves before its start as
that plan says. The design ([core-frame.md](../design/0827-render-core/core-frame.md) §3 f3, §5.2, §5.4, §5.5) owns
task IDs, day figures, dependencies and acceptance; this file owns order, file ownership, seams and the rulings made
while cutting. The ground rules are [the stages' ground rules](2026-12-render-core-stages-ground-rules.md) and section
9 of the plan. Checks and readings go to [the log](2026-12-core-frame-log.md).

**Status: a draft cut on 2026-12-26, while CM2 was at its exit.** Before wave 0 starts: CM2 is merged to `master`,
both browser projects are baselined, this file's "State at planning" is checked again against the files as they then
are, and an agent that did not write it reviews it (hotspots, rework, contracts that land late, tasks missing from the
design's table); its findings are answered here.

## What a developer sees at the exit

With `Graphics.renderCore.frame` on: every object kind in depth, in the shadow maps and in the G-buffer, lit by the
basic pass (one sun and ambients, builtin surface): per-object and instanced meshes, static blocks, HLOD proxies, LOD
crossfades, impostors, skinned and morphed meshes, clusters, crowds, terrain with its details, and the geometry
outputs of graph, plugin, hair, eye, skin and glass surfaces; instances culled on the GPU. Not f3's: lines and trails,
particles, decals (CM5/CM6's D15), sprites, tilemaps and 2D lights (D16), water (D17b), sky (D12b), UI and text (E1),
editor gizmos (E2).

**Exit check:** kind by kind against Babylon's targets under `core-frame.md` §10.2 on a fixture that shows the kind;
F12's list-building profile; the two timed rows (Night City and the tech demo at High; recorded, not gated); the
smoke spec; both browser projects; `npm test`.

## State at planning (2026-12-26, a read-only agent's audit at `05cd8b268`, three claims checked by the coordinator)

- **The tasks of f3 total 123.5 raw days (est.),** the milestone table's figure: D2 17.5, D3′ 7, D5a 10, D6 10, D22 5,
  D8a 10, D21′ 10, D8b′ 9, D8c′ 2.5, D14 7.5, D17a 12.5, D24 10, D18′ 2.5, F25 6, F12 3, F11 1.
- **Built already:** D2, about 6.5 of 17.5 (`render-shader/src/{key,layout,context,chunk,fill,variant}.rs`), **not
  linked:** nothing in `render-core/src` uses it. D1 enough for D8a, but the graph runs no compute, buffer copy or
  readback. D3′: the eight vertex layouts and static meshes' vertex colour layouts. D24: per-object and instanced
  meshes draw through batches; the fade caster key exists. D14: the palette arena exists and nothing calls it. F25:
  nothing.
- **The device trait has render passes only** (`render-device/src/lib.rs`, `PassCommand`: pipeline, bind group,
  buffers, viewport, scissor, `Draw`, `DrawIndexed`): no compute pass, no indirect draw. D8a, F25, D8b′, D8c′ and D14
  need them, and no task of the design's table builds them.
- **Kinds the core drops without a warning today:** clusters, impostors (the last mesh level stands in), static
  blocks, HLOD proxies, LOD crossfade, morphs: `frame/cannotDraw.ts` has no row for them.
- **Fixtures today:** `basic3d`, `cameras3d`, `shadows3d`. No sample with static blocks or HLOD was found.
- **Carried from CM2:** skinned and morphed casters draw in bind pose; casters whose material moves the shadow and
  blended prepass casters are not drawn; one vertex buffer a mesh and no `mesh_free` export for the worker;
  `render-page` compiles the core's scene modules by path (no `render-scene` crate); every local map is drawn at the
  frame's largest size where Babylon sizes each light's; `passes_after_shadows` hard-codes the scene's pass count
  (guarded by a test); the harness does not yet follow indirect draws.

## Rulings made at the cut (the coordinator; R93 on)

- **R93. Skinning and morphs run once a frame in a compute kernel, as Babylon's `skinKernel.ts` does** (and as
  Unreal's skin cache): every pass, the shadow passes included, then reads the skinned stream. So D14 depends on D8a,
  which the design's table lacks; the core's vertex-stage skin stub (`skin/mod.rs`) is replaced, not extended.
- **R94. The device's compute passes, indirect draws, buffer copies and readbacks are a seam of wave 0 (S0b, about 5
  days, est.), added to the plan.** A gap in the design's table: five tasks need them.
- **R95. One layout revision a wave.** Revision 11 lands in wave 0 with everything the kinds need (below); a task
  that finds it short says what is missing and the coordinator adds it to the next wave's revision.
- **R96. A kind is a row of a table, not an edit of the scene passes.** Wave 0 adds `passes/kinds/` (what a kind
  draws for a view, what it casts for a shadow row, its vertex streams and key bits); `passes/scene.rs`, the shadow
  passes and the shaders' vertex stage go through it. After wave 0 the coordinator alone edits `scene.rs`,
  `passes/mod.rs`, `sources.rs`, `pipeline/keys.rs`, `graph/names.rs`, `frame/hooks.ts`, `parts.ts`,
  `cannotDraw.ts` and `CoreRenderHost.ts`.
- **R97. Every kind warns until it is drawn:** wave 0 adds cannot-draw rows for clusters, impostors, static blocks,
  HLOD proxies, LOD crossfade and morphs; each row goes at its task's merge.
- **R98. Vertex colours are D3′'s** (the vertex stages), their host half (`meshBytes.ts`) a leaf of it; the
  `vertexColours` row names D3′.
- **R99. Material overrides are D21′'s** (as §5.5 names them); the `materialOverrides` row names D21′. Lightmaps are
  decoded and bound by D5a and D21′ and received in CM4; the `lightmaps` row stays until CM4.
- **R100. Casters whose material moves the shadow, and blended prepass casters, are D5a's.**
- **R101. Each local light's map at its own size is task C20 (about 1 day, est.), wave 1:** the harness compares
  maps texel for texel, so the size must be Babylon's.
- **R102. Timing:** the milestone times its two rows at the exit; F12 needs the frame's real draw counts (S1, CM2).

## The pure dependency chain

D2's rest (11) → D3′ (7) → D17a (12.5): 30.5 raw days. Beside it: D2 → D3′ → D14 → F12 (28.5 after D2's built
part, and D14 also waits on D8a, R93); D2 → D6 → D22 (26); D8a → D8b′ (19). **Start first:** D2's rest, D8a, D21′,
D24. The seams of wave 0 are the one place the path waits on single writers.

## Hotspots and their fixes

| File | Tasks that would edit it | Fix |
|---|---|---|
| `render-abi` tables, `abi.generated.ts`, `layouts.md`, the revision's tests | ten tasks | revision 11 in wave 0 (R95); then the coordinator |
| `passes/scene.rs`, `passes/shadows.rs`, `passes/local_shadows.rs` | every kind, D2, F25 | the kind table (R96) |
| `geometry.wgsl`, `caster.wgsl`, `local_caster.wgsl`, `colour.wgsl` | D2, D3′, D5a, D6, D18′, the kinds | D3′ the single writer; a kind's vertex chunk is its own file behind the hook wave 0 adds |
| `passes/mod.rs`, `sources.rs`, `pipeline/keys.rs`, `graph/names.rs` | every new pass | wave 0 adds stubs and key ranges (skin, pyramid, cull, cluster, crowd, terrain); then the coordinator |
| the device crates, `graph/**` | D8a, F25 | S0b, then D8a alone in wave 1 |
| `frame/materialRows.ts` | D21′, D6, D5a, D18′ | D21′ owns it; the others deliver resolvers through a port it declares |
| `frame/worldRows.ts`, `meshBytes.ts` | D24, D14, D3′'s leaf | D24 owns `worldRows.ts` (wave 1); `meshBytes.ts` is D3′'s leaf in wave 2, D14's in wave 3 |
| `batch/**` | D24, F25, D8b′ | D24 in wave 1, F25 in wave 2, D8b′ in wave 3 |

**Revision 11 carries:** vertex streams as a mask (tangent, joints and weights of 4 or 8, a second UV set, colour)
beside the eight layouts; the skinned output stream and the morph table; terrain rows; static block and HLOD rows; an
occluder role for proxies; indirect and GPU-culled flags; the shading model in material rows; names for the new
passes; the `mesh_free`, kernel and readback exports; diagnostics counters.

## Waves (every task lead is Opus unless it says otherwise; day figures are estimates)

**Wave 0, the seams.** Step 1 in parallel: **S0a** revision 11 and the `render-scene` crate (about 3); **S0b** the
device's compute passes, indirect draws, buffer copies and readbacks on wgpu and the null device (about 5; the
strongest model: one trait across the backends); **S0d** fixtures by their generators (Sonnet, about 3): `skinned3d`,
`terrain3d`, `clusters3d`, `crowds3d`, `impostor3d`, `instances3d`, `static3d` (static blocks and HLOD, built new);
**T1** the sampled zero-allocation tests get one rule (Sonnet, about 1): two of them failed under a full suite's load
at CM2 on a one-off V8 charge of a few hundred bytes; each asserts less than the smallest object a frame, as
`pageFrame.test.ts` now does, through one shared helper of the tests' own.
Step 2, after S0a: **S0c** the kind table, the pass stubs and the vertex hook (about 4; the strongest model); the
coordinator: the cannot-draw rows (R97), the scene's pass count told to the shadow budget instead of hard-coded, one
failing host test a kind on the null build.

**Wave 1.** D2's rest and its link into the pipeline cache (the strongest model: the cache and the shading models'
tables); D8a on S0b (the strongest model); D21′; D24 (with the mesh arena and `mesh_free`); C20; **H5** the harness
follows indirect draws and captures by kind (with H4's work, if the owner allows its commit).

**Wave 2.** D3′ (with vertex colours); D6; D5a (Sonnet leaves for the plugin text; R100's casters); D8c′; F25 (the
strongest model: the depth pyramid, an answer a frame late, casters).

**Wave 3.** D14 (the strongest model: compute skinning, morphs, impostors); D8b′ (the strongest model: streaming,
the pool, the late pass); D17a; D22 and D18′ (Sonnet leads).

**Wave 4, the exit.** F12; F11's two rows; the comparison kind by kind; the independent review's fixes; the exit
entry; the merge to `master`.

Each wave ends with an independent review of where its branches meet and the smoke spec, grown by one case a kind.

## Estimates and what to watch

- CM1 took about 95 to 105 human-days against 77.4 raw (the log); by that ratio CM3's 123.5 plus the added seams
  (about 16) comes to about 170 to 190 human-days (est.).
- **The pilot is wave 0's step 2:** if the kind table cannot carry D24's static blocks and D14's skinned stream
  without either editing `scene.rs`, the table is wrong and is fixed before wave 1 branches.
- Not checked: `api-and-models.md` §6's acceptance text for D2; whether D22's editor report needs a decision record;
  how the vertex hook fits today's composer.

## For the owner

- H4's commit (the harness's one-cascade set and its fix for Babylon's render bundles) was refused to its agent by
  the permission system and is held; H5 builds on it.
- No public API change is expected in CM3.
