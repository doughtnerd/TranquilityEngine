# CM3, wave 1: the briefs' shared part and each task

Every wave-1 agent reads this whole file, then its own task below. The plan is
[2026-12-core-frame-cm3.md](2026-12-core-frame-cm3.md) (rulings R93 to R112, the hotspot table, the grants); the
tasks' rows are in `docs/design/0827-render-core/core-frame.md` (the table near line 330) and `api-and-models.md`;
the build's memory is [the log](2026-12-core-frame-log.md), section "### CM3 (every object kind)".

## What holds for every task

**Read first:** `CLAUDE.md`; [the stages' ground rules](2026-12-render-core-stages-ground-rules.md) and the proof's
ground rules it names (they all hold); in the CM3 plan the rulings, "Wave 1's grants", the hotspot table; in the log
the CM3 section's lessons. The kind seam: `native/render/crates/render-core/src/passes/kinds/mod.rs` (the `Kind`
trait, `DrawRecord`), `kinds/streams.rs` (R108), `passes/shader_key.rs`, `tests/kinds_pilot.rs` and
`tests/kinds_seam.rs` (how a kind is added and tested through `execute_frame_with`), `layouts.md` §12 (revision 11).

**The owner's rules that decide design questions:**
- **R107: Babylon is not the reference where it is wrong or unstable.** Build the technically correct, stable
  behaviour, from first principles or from a technique confirmed in Unreal, Unity or Godot (say which, and where you
  confirmed it); never tune towards Babylon's picture. Where you find Babylon wrong, report it with evidence.
- No quality is traded for speed. Native code takes the SIMD path unless a measured, significant slowdown.
- Zero allocations in a steady frame, on both sides (`steadyAllocations` in `src/engine/tests/allocationProfile.ts`
  for TypeScript; the crate's allocation tests for Rust).
- No test-only members, exports, flags or hooks in product code; tests go through the interface callers use.
- Babylon is imported only under `src/engine/render/babylon/`; a test that imports `@babylonjs/*` lives there. The
  guards, to run before you report: `src/engine/tests/babylonImports.test.ts`, `domainImports.test.ts`,
  `coreFramePath.test.ts`.
- Navigation is frozen (`native/nav/`, `src/engine/nav/`, `src/plugins/navigation/`): report, never edit.
- No public API change (`src/engine/index.ts`), no new dependency, no decision record: propose them in your report.

**Files.** You edit the files your task names and new files of your own. **The coordinator's files (R96):**
`scene.rs`, `passes/mod.rs`, `sources.rs`, `pipeline/keys.rs`, `graph/names.rs`, `frame/hooks.ts`, `parts.ts`,
`cannotDraw.ts`, `CoreRenderHost.ts`, the layout crate and generated files, `docs/**`, every committed wasm folder,
`package.json` and lockfiles, `tests/e2e/render-core-frame.spec.ts`. If you need a line in one, your task's grant
below says so; otherwise put the exact edit in your report. Another task's files are named below: do not edit them.
A cannot-draw row your task makes drawable (`cannotDraw.ts`) is the coordinator's edit: name the row in your report.

**Your worktree.** First: `git rev-parse --show-toplevel` must contain `/worktrees/agent-`. Then the base: the commit
titled "CM3 wave 1: the briefs" (`git log --all --oneline --grep "CM3 wave 1: the briefs" -1`); if HEAD is not it or
a descendant, `git checkout -b <your branch> <that sha>`, else `git checkout -b <your branch>`. `npm ci` once (never
link `node_modules` from another checkout). Node is not on PATH: prefix commands with
`export PATH="/c/Users/chris/AppData/Roaming/fnm/aliases/default:$PATH";`. Commit early and often (work in progress
is fine). Never push, never open a pull request, never `git stash`, never `cargo fmt` or `rustfmt`. **Edit with the
edit tools only: no Python or shell script that writes source, no `sed -i`, no heredoc into a file** (three agents
slipped in wave 0). One command a call where you can; no `cd /absolute && …` chains, no `git -C`. No model name in
commits, code or docs. A wait has a time limit.

**Checks you run** (no browser, no Playwright, no dev server, no full `npm test`): while working, `cargo test -p
<crate>` for the crates you touch (in `native/render`, `CARGO_INCREMENTAL=0`); before you report, once:
`cargo test --workspace --no-fail-fast --locked`, `cargo test -p render-wasm --features null-device --locked`,
`npm run build:render` then `node native/render/build.mjs --check` (do not commit the wasm), `node --test
native/render/tests/`, `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit`, `npx vitest run
src/engine/render/core` and the three guards. The shader goldens and the pinned draw log (`tests/draw_log_pinned.rs`)
stay unchanged unless your task says a picture changes; if one changes, say exactly why. **Delete
`native/render/target` when you are done** (the disk is tight).

**Proof.** Every behaviour has a test that fails on the old source: commit, `git checkout <base> -- <file>`, run,
`git checkout HEAD -- <file>`, and say what failed. Exercise every option, not the default. **You cannot see a GPU:**
say precisely what the coordinator's GPU run must show (which fixture under `tools/render-core-frame/fixtures/`,
which statistic or picture), and write a browser case for it in a new file `tests/e2e/render-core-<task>.spec.ts`
(public `myco` API, saved files and captures only; you do not run it). A draw that has never run on a GPU is not
"done" in your report: it is "built, unseen".

**Report (under 450 words):** branch and commits; what was built, by file; decisions you made and the engine
technique each follows; the fails-before showings; counts of each check; what is built but unseen and the GPU check
for it; edits you need in the coordinator's files; what in the plan is now wrong; the human-days a person would
have taken.

## C20: each local light's shadow map at its own size (Opus; branch `cm3/c20-local-sizes`; runs first, merges first)

R101, read with R107: spot maps and point faces are one size each today (`graph/names.rs` `spot_size`,
`point_size`, `SHADOW_FORMATS`; `passes/local_shadows.rs`). Give each local light the map size its light asks for.
**Decide the storage by the engine's own data** (what a `Light` can ask for: read the component and
`Graphics.tier`'s shadow settings in `src/engine/`) **and by what Unreal and Godot do** (an atlas with size
classes, or arrays a size class), not by what Babylon's maps happen to be; state the choice, the limits (how many
lights of each size, what happens past them: named, counted, never silent) and how the colour pass will find a
light's rectangle or layer in CM4. The cache (static casters kept and saved, movers drawn over a restored copy)
must behave as today at every step of the harness's cache sequence, per light. **Grant:** `graph/names.rs` (the
local sizes and formats and their tests), `passes/local_shadows.rs`, and the host's writer of local light rows if a
size column is not yet filled (name the file). A new shadow name lowers `MAX_OWN` in `scene.rs`: report the edit,
do not make it. Fixture: `shadows3d` (give your report the sizes its spot and point light should come out at).

## S0f: a kind's own data in group 2 (the strongest model; the seam's author; branch `cm3/s0f-kind-group`)

R111: a kind's buffers at bindings 8 to 11 of group 2, the layout chosen by the key's `kind`; `DrawRecord.group`
becomes up to four buffers the pass binds; the null device's vertex slots 4 → 8. Pilot test with a kind that reads
a storage buffer in its vertex stage in the geometry pass, the colour pass and both casters, no edit of a pass
file by the kind. **Grant:** `scene.rs`'s draw binding, `caster_draws.rs`, `kinds/mod.rs`, the group-2 layout
functions in `gbuffer.rs`, `colour.rs`, `shadows.rs`; **`local_shadows.rs` only after C20 has merged** (the
coordinator tells you; do that part last). D2 then edits the key functions of those four files: touch nothing else
in them.

## D8a: the pass-spec runner (the strongest model; branch `cm3/d8a-pass-spec`)

The design's row D8a: generic compute and full-screen passes declared as a `PassSpec` (bindings, targets,
lifetimes, indirect dispatch sizes, readbacks), run on S0b's seam (`compute_pass`, buffers as graph resources,
`buffer_copy`, `readback_*`); R112 binds it (a kind's passes do not grow with the views). You are the only writer
this wave of the device crates, `graph/**`, `pipeline/manager.rs` and `render-wasm`'s exports. **This is the first
code that will run S0b's compute seam on a real GPU:** besides the null-device tests, deliver one end-to-end case
the coordinator can run (a compute pass that writes a buffer, a draw that reads it, a readback that returns it to
the page, on the wgpu device), as a browser case and, if you can, a native test behind the wgpu device feature.
The depth pyramid (`kinds/pyramid.rs`) is F25's in wave 3: build the runner so the pyramid is one spec, and do not
fill that file.

## D21′: the material library and resolution, the rest (Opus; branch `cm3/d21-materials`)

The design's row D21′ and R99: asset materials, copies, **overrides** (renderer and probe copies), script
materials, texture sampling by import settings, every material kind resolving to rows equal to the library's.
You own `src/engine/render/core/frame/materialRows.ts` this wave and declare the port the later tasks (D6, D5a,
D18′) deliver resolvers through. Lightmaps: decoded and bound as R99 says, received in CM4. Colour textures keep
the core's exact GPU decode (sRGB formats, filtered in linear light): the owner's decision, not to be moved
towards Babylon's builtin materials. The acceptance is by rows (a host test a material kind against the library),
not by pictures.

## D24: static blocks, HLOD proxies, instanced meshes, the mesh arena (Opus; branch `cm3/d24-static`)

The design's row D24 with R108 to R110: static blocks and HLOD proxies are drawables the mesh kinds draw (not
kinds); HLOD proxies are also occluders (occlusion role 4, `PROXY`); meshes Babylon draws as `InstancedMesh`;
the host's mesh arena writes several streams a mesh over R108's slots (`MeshWriter.ts`, `meshBytes.ts`) with
`mesh_free`; the crossfade's host side and rows (R109: the template bit exists; you fill `batch_flags::FADE`,
the instance threshold and the view's dither index by the engine's rule). **Grant:** `casters/**`,
`occlusion/**`, `passes/geometry.rs`; you own `frame/worldRows.ts`, `meshBytes.ts`, `MeshWriter.ts` and
`batch/**` this wave. W12a owns `worker/**`: the bytes you write for a mesh's streams are the contract it carries
(state them at the boundary: stream order, strides, the `layout` word). You may split whole files off to cheaper
models as leaves, to a spec you quote. Fixtures: `static3d` (blocks, proxies), `instances3d`, `impostor3d`'s
crossfade station. Cannot-draw rows this makes drawable: `staticBlocks`, `hlodProxies`, `lodCrossfade`.

## W12a: the worker's half of wave 1 (Opus; branch `cm3/w12a-worker`)

R105: with `Graphics.renderCore.worker` on (ADR 0835) the core runs in a worker; revision 11's tables must be in
the packet's table list, and a mesh upload of several streams must cross (D24 writes the bytes; you carry them),
with S0b's leftovers on the page side (buffer uploads and readback requests through the frame's answers). You own
`src/engine/render/core/worker/**` and the packet's table list; the host's `ROW_TABLE_IDS` already lists the row
tables (S0e). A worker smoke case a kind that wave 1 makes drawable (static blocks, instances), as host tests on
the null build and one browser case for the coordinator.

## H6, then H5's remainder (Opus; the harness's author; branch `cm3/h6-scene-reference`)

**H6 first (R107).** The harness's scene reference: for a fixture whose casters are built-in shapes, compute in
Node, from the scene file, the light and the map's projection as the core states it, the depth each shadow map
texel must hold (a ray against the shapes; the map's depth encoding and bias stated; a silhouette tolerance of one
texel), and compare the core's captured layer with it. Targets where Babylon is wrong or not repeatable are
entries "Babylon is not the reference" with their evidence (the plan's list under R107), are no longer "core vs
Babylon" rows, and get the verdict "equal to the scene" or the count of texels off. Prove the reference on the
sun's cascades and plain map of `shadows3d` (both renderers must agree with it there), then judge the spot map and
the six point faces at every step of the cache sequence. Confirm from documentation or source what Unreal, Unity
HDRP and Godot do for cached local shadow maps and put the citations in the README (the plan's R107 item 4 states
it from memory). **Then H5's remainder:** the harness follows indirect draws (S0b's `Drawn::indirect`, the frame
log) and the shared code for a kind's stations. Everything stays under `tools/render-core-frame/`; you run
`node --test tools/render-core-frame/` only, and give the coordinator the commands for the GPU.

## D2: the composer's rest and its link into the pipeline cache (the strongest model; branch `cm3/d2-composer`)

Launched after C20 and S0f have merged. The design's row D2: slots with the half column and shading models,
variants, keys, the pipeline cache, linked into the frame (`render-shader`'s composer is unlinked today).
**Grant:** `passes/shader_key.rs` whole, and the `key`/`parts` functions of `gbuffer.rs`, `colour.rs`,
`shadows.rs`, `local_shadows.rs`. D19's warm-up must go by full key (key numbers are per session since S0c).
