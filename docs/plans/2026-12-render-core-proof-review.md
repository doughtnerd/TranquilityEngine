# Render core, proof stage: review of the build plan

Reviewed: `2026-12-render-core-proof.md` ("the plan") and `2026-12-render-core-proof-tree.md` ("the tree"), against
`docs/design/0827-render-core/api-and-models.md` §11.2 ("the source") and the repository at `708d767ad`, on 2026-12-23.
Read-only: nothing was built, run or tested. Line numbers are of the files at that commit.

Severity: **blocking** (a wave can't run as written, or the plan's own shippable rule breaks), **major** (a file list
or contract is wrong and causes a collision, rework or a late surprise), **minor** (a wrong fact or a small gap).

Count: 4 blocking, 12 major, 7 minor.

## Findings

### Blocking

**1. Wave 2 makes the committed animation and tween wasm stale, from two parallel tasks, and no task owns the rebuild.**
- Evidence: the animation core's source hash covers every crate under `native/common/`
  (`native/anim/crates/anim-wasm/source_hash.rs:46`, `collect(&root.join("..").join("common"), ...)`); the tween
  module's covers `common/wire` (`native/tween/source_hash.rs:34`). The Vitest guards compare them with the committed
  `hash.json`: `src/plugins/animation/runtime/wasm/sourceHash.test.ts:150-153`, `src/engine/tween/wasm/sourceHash.test.ts:135`.
- P2 edits `native/common/wire/**`: both hashes change. P2b adds `native/common/simd/**`: the animation hash changes
  again. Both run in wave 2. After either merges, those two tests fail until `npm run build:anim` and
  `npm run build:tween` are run and `src/plugins/animation/runtime/wasm/**` (runtime and `editor/`) and
  `src/engine/tween/wasm/**` are committed again.
- The plan misses it three ways: those folders are in no file list or single-writer row (§7); the tree's audit says
  `native/common/wire` is "P2 only; `anim-wire` and the tween crates are read, not edited" (tree §2, last paragraph);
  and plan §3's guard-test list names only the visibility hash test, so a wave merge would pass and the milestone's
  full Vitest run would fail. It is also a default-behaviour path §3 doesn't gate: two shipped wasm files are rebuilt
  for everyone.
- Smallest fix: add a single-writer row "`src/plugins/animation/runtime/wasm/**`, `src/engine/tween/wasm/**`: the
  coordinator, once, at wave 2's merge (after P2 and P2b are both in)"; add the two hash tests and
  `cargo test` in `native/tween` to §3; state the check that the rebuilt modules differ only by the embedded hash.
  Or decide now that `myco-simd` lives outside `native/common/` so P2b doesn't touch the animation hash at all.

**2. From wave 3 to PM5 the branch doesn't typecheck or build without a local Rust build.**
- Plan §3: "`src/engine/render/core/wasm/` is committed once, at the proof's end ... Until then agents build it
  locally" and, in the same section, "the engine still builds and runs without Rust".
- Evidence: the pattern the design copies imports the generated glue by path and types against it
  (`src/engine/render/visibility/occlusion/module.ts:10,19`: `typeof import("./wasm/myco_visibility.js")`,
  `await import("./wasm/myco_visibility.js")`). `CoreHost.ts` (P3, wave 3) written the same way fails `tsc` and
  the Vite build on any checkout where `npm run build:render` hasn't run: every lead's fresh worktree, and the
  coordinator's `npm run build` at PM1 to PM4. `.gitignore` has no entry for the output folder either, so a local
  build shows as untracked files an agent can commit by accident.
- Design §7.4 assumes a committed file always exists ("loads the local `target/` build when it is newer than the
  committed file"); for the first stage there is none.
- Smallest fix: commit the wasm, its glue and `hash.json` at wave 1's merge (P1's exit already builds it with stub
  bodies) and again at each wave merge that changes `native/render/**`, coordinator only. `check:render-hash`
  then fails at every wave merge, not only at PM5.

**3. P7a changes how every Babylon engine gets its device, in wave 2, with nothing to gate it on.**
- Evidence: `createEngine.ts:2-3` is "the one way a Babylon engine is made ... for a World's surface and for every
  editor preview and thumbnail engine"; callers `BabylonRenderer.ts:249` and `previews/previewStage.ts:166`. It also
  holds the WebGL2 fallback (`createEngine.ts:36-47`).
- The plan's switch table (§3) has three switches and none covers device sharing. The file that holds the switches
  (`flags.ts`, seam S4) lands in wave 3, a wave after P7a. So P7a either makes the host-made device the default for
  the game, the editor's previews and thumbnails (a default flip §3 forbids), or invents its own gate.
- The wgpu shim (design §7.3: `requestAdapter`/`requestDevice` returning the host's objects) is a second ungated path
  if it replaces `navigator.gpu`'s methods for the page: Babylon's own calls and every preview engine go through them.
- Smallest fix: move `flags.ts` (the three names, inert) to wave 1 or to the coordinator before wave 2; state in §3
  that the host makes the device only when `cascades` is on at engine creation, that previews and thumbnails never
  take the provider path, and that the shim is installed only around the core's device attach. Add
  `src/engine/tests/createEngine.test.ts` to P7a's files.

**4. P1 can't "declare every dependency the proof needs" in wave 1, so F4 and S7 fail as written.**
- `myco-simd` is created by P2b in wave 2 (`native/common/` holds `curve`, `tween`, `wire` today). Cargo refuses a
  workspace with a path dependency that doesn't exist, so P1 can't declare it, and S7's scalar build ("`myco-simd`'s
  `scalar` feature", design §7.2) can't exist in wave 1.
- `render-abi` needs `myco-wire`'s `gen` feature, which P2 adds in wave 2; naming a missing feature is a Cargo error.
- The wgpu pin is owner item O1, "needed before P7a merges" (plan §6), but it must be in `Cargo.toml` in wave 1 for the
  lock file not to change. (O1 looks done: finding 18.)
- Consequence: `native/render/Cargo.toml` and `Cargo.lock` change in wave 2 from P2, P2b (through `vis-raster` if it
  is linked) and P7a at once: the hotspot F4 claims to have removed.
- Smallest fix: run P2b's move (not its extension) and the `gen` feature's empty declaration before or with P1, merged
  first; or say plainly that the coordinator adds those three dependency lines and regenerates the lock at wave 2's
  merge, and that S7's `--scalar` lands then.

### Major

**5. Three adapter files are planned where the Babylon import guard forbids them.**
- Plan waves 5 and 6: `src/engine/render/core/babylonCasterFeed.ts`, `babylonBatchFeed.ts`, `babylonCascades.ts`.
- Evidence: `src/engine/tests/babylonImports.test.ts:37-38` allows `@babylonjs/*` imports (type-only included: the
  regex at line 27 matches `import type`) only under `engine/render/babylon/` and `engine/tests/`. A cascade seam
  that replaces a frame-graph task, calls `flushFramebuffer` and wraps a texture can't be written without them, nor
  can a feed over `AbstractMesh` thin instances.
- It also makes `render/core/` and `render/babylon/` import each other.
- Smallest fix: put the three under `src/engine/render/babylon/` (`coreCasterFeed.ts`, `coreBatchFeed.ts`,
  `coreCascades.ts`); `render/core/` stays free of Babylon and the dependency runs one way.

**6. P3's file list can't meet P3's acceptance; it has to edit the files the plan gives to P5.**
- Acceptance (source): "Night City's drawables written each frame through the log". Plan wave 3 gives P3 only
  `render-core/src/scene/**` and new files under `src/engine/render/core/`.
- Evidence: a drawable exists only inside `MeshBatches` (`meshBatches.ts:589` `acquire`, `:319` and `:428`
  `setMatrix`), created by `meshes.ts` (`:541`, and `prepareViews` at `:640-866`). To write a row per drawable, the
  handle has to be stored on the drawable and the matrix written where `setMatrix` is called. Something must also
  create the host and call `beginFrame`/`plan` each frame, before `prepareViews`: `BabylonRenderer.ts`, in no list.
- So `meshes.ts` and `meshBatches.ts` are edited by P3 (wave 3), then by P5 (wave 6). The tree's F5 ("`meshes.ts` and
  `meshBatches.ts` are P5's alone") is wrong, and P5 rewrites P3's hook unless its shape is agreed.
- Smallest fix: add to S4 one named hunk P3 owns (a `row` field on `Drawable`, written in `acquire`/`setMatrix`/`release`)
  and the per-frame call site in `BabylonRenderer.ts`; list those three files for P3; P5 builds on the field.

**7. P4c can't feed the caster table by editing `virtualShadowCasters.ts` alone, and its TypeScript half wants P5 first.**
- Evidence: the feed's rows are keyed by Babylon mesh and thin-instance index (`virtualShadowCasters.ts:11-14`,
  `:531-556` `resize`, `:627-646` `write`); its input is the casters' mesh list from `meshes.ts`
  (`virtualShadowCasters.ts:2-3`). The core's dirty log names drawable rows. The map from a caster batch's instance
  slot to a drawable row exists only in `MeshBatches`' per-pass buffers (`meshBatches.ts:767` `add`, `:801`
  `endPasses`).
- The feed is constructed and called in `virtualShadowTask.ts:268` and `:363`, with no host in reach; that file is
  in no task's list.
- With `extraction` on (P5), the casters pass's instance order is the core's own list and the map is free. Without
  P5 (wave 5), P4c needs a new accessor on `MeshBatches`, in P5's file.
- Smallest fix: either order P4c's TypeScript half after P5 (P4c's Rust half stays in wave 5), or add
  `meshBatches.ts` (one read accessor) and `virtualShadowTask.ts` (two lines) to P4c and say so in F5.

**8. Every timed result waits for wave 7, so the design's early stop rules can't fire.**
- Plan §5 and §6: every timed run is the coordinator's, in wave 7 (about day 23).
- The source puts measured acceptance in waves 3 to 5: P3 "write time measured (at most 1.5 times SM's in-place
  write)", with a design fallback if it fails ("a ring for the mesh table only", `api-and-models.md` §3.1); P4a
  "speed-up in place, both arms"; P4c "its time recorded". And §11.2's stop rule: "If the in-situ speed-up is under
  1.3x, stop and spend on the worker".
- As planned, a failed writer or a 1.2x cull is found after P4b, P4c, P5 and P7b are built on it.
- Smallest fix: the coordinator runs P3's write time in wave 3's review and P4a's two arms in wave 4's review (the
  machine is idle between waves, plan §9); the harness from wave 2 is what makes that possible. Add a day or two to
  the calendar for it.

**9. The switches have two homes, two owners and contradictory rules; the scalar arm has no way into the page.**
- S4: `flags.ts` holds "the three switches, read once" (P3, wave 3). §6 O2 and §7: the same switches are a public
  developer switch on `Graphics.ts`, owned by P6, "needed before P6's run" (wave 7).
- The bench pairs sides in one page by flipping a `Graphics` setter between runs
  (`samples/nightcity/scripts/bench/FeatureStation.ts:132-134`). A switch read once can't be paired in a page.
- `CoreStation.ts` is written in wave 2 (plan wave 2 table) against a `Graphics` member that doesn't exist until O2
  is accepted and `Graphics.ts` is edited; sample scripts are typechecked against the engine, so it can't merge.
  `Graphics.ts` isn't in wave 2's row.
- The arms `core-scalar` and `core-simd` (S5) are two wasm modules; S7 writes the scalar one to
  `test-results/render-core/`, "never shipped". The bench runs the exported player (`tools/nightcity-bench/run.mjs`,
  `dist/player`). Nothing in S4, S5 or S7 says how the page loads the scalar module, or whether the two core arms
  are paired in one page or by reload.
- Smallest fix: one home (the `Graphics` developer switch, live each frame, values `off | core | core-scalar`), O2 and
  record 0829 settled before wave 2, `Graphics.ts` given to the coordinator in wave 2; S7 names the URL the player
  loads the scalar module from and S5 says core-scalar against core-simd is paired by reload.

**10. S5 has no "moved code" time, though PM2's pass rule needs it, and the timers land in other tasks' files.**
- PM2's exit check: "moved code at least 1.8 times faster". S5's result shape: renderer CPU, whole-thread busy time,
  `passMs`, renderer CPU per pass, GPU time. No moved-code time.
- `architecture.md` §7.6: "the moved code is timed by stage timers on both paths in the same page". On the
  TypeScript path those timers go inside `meshes.ts`/`meshBatches.ts` (P5's files) and the four loops of
  `virtualShadowCasters.ts` (P4c's file), and report through frame stats (`src/engine/render/frameStats.ts`, public
  `Graphics.frameStats`) or `partTimes.ts`. No task owns them; P6's harness in wave 2 can't add them without those
  files.
- S5 also drops two things the source's P6 names: "profiler off" and "p99 trace"; and §7.6 needs the bench page
  cross-origin isolated for the 5 µs clock, which is a `run.mjs` server change.
- Smallest fix: add the stage-timer names and where they are reported to S5; give the TypeScript-side timers to the
  coordinator as a wave 2 hunk in the three files (inert, no default change), before P4c and P5 start.

**11. S1 asks a mid-level lead and a cheapest-model leaf to design, in wave 2, layouts the source leaves to later senior tasks.**
- S1 lists: drawable, mesh, view and frustum, per-pass instance ranges, caster rows, cascade views, the packet
  header, result and diagnostics records. P2-L1's spec is "the tables of `api-and-models.md` §3.3 transcribed column
  by column".
- Evidence: §3.3 has a column table only for the drawable (lines 319-337). The mesh table is one prose paragraph
  without types (344-347); the view table gives a size and no fields (363-366); per-pass instance ranges, caster
  rows and cascade views are not in §3.3 at all (§3.5 says only "per batch: instance count").
- Missing from S1's list, and needed by the tasks it claims to unblock: `FrameSettings` and the capacities record
  (`frame_begin`, P3; the writer subtracts the render origin held there); a material's cutout state and alpha
  texture (P7b's cutout shader); GPU-side structs (design §4.2's `layout.rs` tests them; P7b defines them in wave
  6); and the per-view level and visibility each drawable has from the TypeScript visibility service
  (`src/engine/render/visibility/service.ts`: selection, LOD and occlusion stay in TypeScript in the proof), without
  which P4b's lists can't equal `MeshBatches`' on a scene with LOD groups.
- The shape of the per-pass ranges is what `meshBatches.ts` consumes, which the tree has P4b's lead work out in wave
  5 ("what a batch is ... from `meshBatches.ts`").
- Smallest fix: the coordinator (or P1's senior lead) writes the field tables for the six unspecified layouts as a
  wave 1 deliverable, in the design folder; P2 transcribes that. Budget one planned layout revision through the
  coordinator at the start of wave 5 and of wave 6, and say P8 pins the layout version it was built against.

**12. S2 leaves a wave 5 hotspot and misses stub files.**
- S2 declares stub modules `scene/`, `cull/`, `batch/`, `casters/`, `passes/` and the export list. The file that
  runs them is not named: `frame_begin` reserves each module's scratch and `plan` calls them in order
  (`api-and-models.md` §5.1: "`plan` ... allocates nothing (scratch reserved by `frame_begin`)"). P4b and P4c (wave 5)
  each need their scratch reserved and their step called: both edit that file. F2 covers module declarations and
  exports only.
- `render-wasm` needs stub files for the device attach and the seam (P7a wave 2, P7b wave 6) as it does for
  `worker.rs`; §5.1 has no export for the texture import `architecture.md` §3.2 calls (`importTexture(slot, handle,
  descriptor)`), so "the full export list" from §5.1 is short by at least that one.
- On the TypeScript side, each new export needs a method on `CoreHost.ts`, P3's single-writer file: P4c, P5 and P7b
  can't "write one new file" without it unless S4 lists those methods up front.
- Smallest fix: P1 defines a per-module pair (`reserve(capacities)`, `run(frame)`) that the frame file calls in a
  fixed order, so later tasks never open it; S2 lists `render-wasm/src/{device,seam,worker}.rs`; S4 lists
  `CoreHost`'s methods for the three feeds.

**13. P7b's file list is far short of the cascade path, and Night City has casters the proof's core can't draw.**
- Plan wave 6 gives P7b one Babylon file, `shadowPasses.ts`.
- Evidence: the task is added and updated from `frameGraph.ts:621` and `:817` (the seam of `architecture.md` §3.2 is a
  frame-graph position); cascades are cached and split into still and moving casters (`cascadeCache.ts`, used at
  `shadowPasses.ts:126-142`); cluster meshes draw into the same cascades from their own culling
  (`shadowPasses.ts:127-152`, `clusterShadows.ts`); crossfading casters dither (`lodFadeShadows.ts`,
  `shadowPasses.ts:120`); transparent surfaces with a depth prepass cast (`shadowPasses.ts:72-77`). If Babylon's task
  is disabled its generator stops computing the cascade matrices the lit materials read, so P7b either reaches into
  the generator or recomputes them to match.
- Night City has skinned walkers and cluster casters (`samples/nightcity/tools/generate.mjs:60-68,234`); the proof has
  no skinning in the core (task B8 is stage (b)). The source carves "other kinds stay on the TypeScript path" for
  P4c only. For P7b, "same cascade contents" then needs Babylon to keep drawing those kinds into the same map (so
  its pass cost is not gone) or a scene without them. The plan's risk table doesn't list it, though §5 calls P7b
  "the task to protect". Not verified: that walkers cast on the Low tier.
- P7b also needs the device interface and `render-wgpu` extended well past P7a's one draw (buffers, bind groups,
  array-layer views, asynchronous pipelines): `render-device/**` and `render-wgpu/**` are missing from its row.
- "Same cascade contents" needs the cascade atlas read out of a running engine. The plan doesn't say how;
  `depthCompare.mjs` only compares two images. A readback added for the check is a test-only hook (`CLAUDE.md`).
- Smallest fix: list `frameGraph.ts`, `cascadeCache.ts`, `render-device/**`, `render-wgpu/**` for P7b; decide and
  write down which caster kinds the core draws and who draws the rest; name the existing capture route for the
  atlas or the public debug view that will carry it.

**14. P8 needs more than the plan orders before it, and its shared-memory half has no build.**
- The store: T2's `packet_apply` "writes the rows into the core's tables" and T1 writes "the columns and the log in
  place" (`api-and-models.md` §3.7). Those tables are P3's, built in the same wave. P8 then waits for P3 or builds a
  throwaway store, which is the rework F8 was meant to remove.
- The packer: the design's `packet_pack`/`packet_apply` are generated Rust (§5.1). P8-L1 writes them in JavaScript
  (`spikes/render-core/worker/packet.mjs`), so the 0.3 ms acceptance is measured on code that is thrown away.
- Presenting: a worker that presents needs a surface on an `OffscreenCanvas` and a present path in `render-wgpu`
  (P7a's crate, which only "draws into a Babylon texture"). `render-wgpu/**` isn't in P8's row.
- T1: the spike's shared-memory module was `no_std`, built on stable with `+atomics` and a warning
  (`spikes/render-core/shared-memory/README.md:349-350`); with `std`, it records nightly and `-Zbuild-std` as the
  documented route, untried. The core in a worker links `std`, wgpu and wasm-bindgen. S7 has two builds (SIMD,
  scalar), not a shared-memory one, and the build files are P1's. Not verified here (nothing was built): whether a
  `std` module links with `--shared-memory` on the pinned stable toolchain.
- Smallest fix: order P8 after P3's store (it already "may run on into wave 4"), or state that P8's T2 half uses
  the generated Rust packer and its T1 half is the spike's `no_std` consumer under Tauri, which is all the source's
  acceptance asks ("`crossOriginIsolated` under Tauri"); add the risk row; add `render-wgpu/**` to P8's files.

**15. Leaves that don't meet the tree's own criteria.**

| Leaf | Why not |
|---|---|
| P1-L1 `build.mjs` | Not a port. `native/visibility/build.mjs` has no `wasm-opt` step; design §7.4 requires `wasm-opt -O3`, the `cargo metadata` check of the wgpu revision and regenerating `abi.generated.ts` (a bin P2 writes a wave later), plus `--scalar` on a feature that doesn't exist yet (finding 4). `wasm-opt` is not installed (finding 19): a new dev dependency is a choice. |
| P2-L1 `tables.rs` | The spec can't be pasted: most of the tables aren't written down (finding 11). |
| P2-L2 `layout.rs` | §4.1's property test is a Vitest test that reads back in Rust through the built wasm, not a Rust file; the GPU structs it asserts don't exist until P7b. |
| P2b-L1 to L3 | "The existing backend-equality test" doesn't exist (finding 20). The scalar backend can't be compiled on the host today, so the lead must first restructure the crate and write the harness. The wasm file's test needs a wasm runner configured for a crate outside any workspace. Signatures for "the lane shuffles" and the 64-bit conversion are a design choice. Acceptable once the lead's skeleton fixes all of that; say so. |
| P3-L2 `handles.ts` | "The same rule on the TypeScript side" contradicts the design: the core owns the free list and retirement (`api-and-models.md` §3.2); TypeScript holds a pool of 256 handles and a generation check. The spec has to be rewritten, not pasted. |
| P4a-L1 `gen.mjs` | A Node `.mjs` can't import `bounds.ts` and `views.ts` (TypeScript, extensionless imports). The repository's oracle pattern is a Vitest file running both paths (`src/engine/render/visibility/casterCulling.test.ts:11-12`). A design choice is left. |
| P4a-L2, L3 | "Against the vectors" has no equality rule: `bounds.ts` and `views.ts` compute in doubles and store floats (no `Math.fround` in either), Rust computes in `f32`. Bit equality fails at the edges; the lead must state the tolerance or the rounding first. |
| P4b-L1 `key.rs` | Fine only after the lead's field table exists; it then depends on the lead's hard core, not on the skeleton. |
| P4b-L3 `gen.mjs` | `MeshBatches` needs a Babylon scene (`meshBatches.test.ts:2-3` uses `NullEngine`) and TypeScript: not runnable from a Node `.mjs`. Reading "its output" means choosing what to read from Babylon thin-instance buffers without a test-only accessor. Not a leaf. |
| P4c-L1 test | The spec is one sentence of acceptance ("on Night City"); the test needs the built wasm and a scene to be designed. It is the acceptance test of the tree's hardest task, written by the cheapest model before the feed's interface exists. |
| P6-L2 `passCpu.mjs` | `spikes/render-core/baseline/profile-files.mjs` groups self time by source file. The source asks for "the profile's call tree under each frame-graph task". Tasks of one class (several object renderers) share their frames in a profile, so telling them apart is a design problem. |
| P8-L1 `packet.mjs` | See finding 14; also it reads offsets from `abi.generated.ts` from a `.mjs`, and column bases depend on capacity (§4.1: "Offsets are never written by hand"). |

Leaves that do meet them: P3-L1, P6-L1 (once S5's file shape is written out as a schema), P7b-L1 (given the image
format), P8-L2.

**16. The plan owns the hottest adapter files for six weeks and has no rule for what master does to them meanwhile.**
- Evidence (`git log --since=2026-11-23`): `meshes.ts` 53 commits, `frameGraph.ts` 74, `meshBatches.ts` 28,
  `shadowPasses.ts` 18, `virtualShadowCasters.ts` 11, the Babylon patch 14 (and `patch-package` rewrites it whole).
  `git worktree list` shows other agent worktrees active now.
- §7's single-writer table binds the proof's own tasks only. §3 says "every merge into the branch"; it never says
  when the branch takes master or goes to it.
- Smallest fix: one paragraph: master is merged into the branch at each wave's start by the coordinator; each
  milestone is merged to master (it is shippable by §3); P7a's patch hunk goes to master the day it merges.

### Minor

**17. P7c can't add its station "in a new file, and no runner change" (F9).**
- `benchFlags.ts:104` and `run.mjs:113` hold closed lists of station names; `run.mjs:203-204` rejects any other
  side flag on a station ("`--station X` compares X: drop `--shadows`"), and P7c runs High with `shadows=cascades`;
  `compare.mjs` dispatches per station.
- Fix: P6's harness registers both station names and allows `shadows=` as a fixed setting for them (S5 says so).

**18. The wgpu fact in plan §2 is out of date: the backport branch is pushed.**
- `git -C C:\Users\chris\git\wgpu branch -vv`: `myco/v31-async-pipelines 572386141 [fork/myco/v31-async-pipelines]`;
  the remote-tracking ref's reflog: "update by push", 2026-12-23 20:14:42 (the plan files were written at 20:13).
- So O1 is likely settled and the risk row "the wgpu commit is not reachable" is moot. Not verified against the
  remote itself (no network call made).

**19. `wasm-opt` is not installed and isn't in plan §2.**
- `where wasm-opt`: not found; not in `~/.cargo/bin`; no `binaryen` in the root `package.json`. The boot spike used
  its own (`spikes/render-core/boot/package.json`, `binaryen ^124`). Design §7.4 runs `wasm-opt -O3`.
- Fix: P1 adds `binaryen` as a dev dependency; add `package-lock.json` to P1's files and the single-writer table.

**20. "The backend-equality tests the crate already has" (S3, tree P2b; from `architecture.md` §1.2) don't exist.**
- `native/visibility/crates/vis-raster/src/f4.rs` has no test; `BACKEND` is referenced nowhere else under
  `native/visibility`. The scalar backend is chosen by target only (`f4.rs:155-158`), so on x86_64 and on wasm with
  `simd128` it is never compiled and no build holds two backends to compare.
- Fix: P2b's lead keeps "the equality harness and the `scalar` feature"; correct the sentence in S3.

**21. Toolchain facts.**
- `rustup toolchain list`: the default is `stable` (1.99.1 today), not a pinned 1.99.1; `rustup update` moves it.
- The plan doesn't say which channel `native/render/rust-toolchain.toml` pins. `native/visibility` pins 1.97.0;
  `native/common/wire`, `curve`, `tween` and `native/anim` pin 1.99.1. `myco-simd` and `vis-cull` are compiled by
  both. Not verified: that `wasm32-unknown-unknown` is installed for 1.97.0 as well as for stable.

**22. Critical path.**
- The arithmetic holds (29, and 26 with the harness early). But P5 (4) then P6's run (1) ends on day 22, the same
  day as P7b: both have no slack, so "P7b becomes the task to protect" is half the picture.
- The 26 rests on a harness that never ran end to end before wave 7. Fix: wave 2's exit includes an A/A run of the
  new station on Night City High (both sides TypeScript), which also gives the noise floor the 1.0 ms rule needs.
- The diagram has no edge from P4c to P6, though check 1 needs `casterFeed` (plan §4, PM2). The waves respect it.
- Wave 7 is 4 days where the chain gives 2: P7c's station can be written in wave 6 (it needs S5 only) and P8's
  runs can go in an earlier wave review.
- Wave reviews (§9: merge, checks, a fresh agent's review, fixes) have no days in the 30.

**23. Housekeeping.**
- §9 links `2026-12-render-core-proof-log.md`, which doesn't exist yet.
- §10 updates `implementation-status.md` once, at the end; `CLAUDE.md` says when part of a record is implemented:
  at each milestone merge.
- §3 says `cargo test` in `native/anim` "when `myco-wire` changed" but not `native/tween`, which also links it
  (`native/tween/Cargo.toml:30`).

## Checked and found correct

- **Tasks.** All 14 tasks of §11.2 appear once with ids and days unchanged. Sums: PM1 10, PM2 23, PM3 7, PM4 5,
  PM5 2, total 47; senior 30, mid 17. The tree's counts hold: 21 leaves, 10.5 leaf days, 24 and 14.5 lead days.
- **Dependencies.** The diagram matches the source's column; the one added edge (P2 to P8) is marked as the plan's.
  No wave starts a task before a source dependency.
- **Wave file lists, as written,** share no file inside a wave (the collisions above are files the lists omit).
- **Facts in plan §2 that hold:** HEAD `708d767ad`; `origin/master` `af6b14e42`, an ancestor; 0826 on
  `worktree-agent-a67f925a2479726e3`, 0829 free; `native/render/` and `src/engine/render/core/` absent;
  `native/common` holds `wire`, `curve`, `tween`; `myco-wire`'s three users; the six visibility crates, `f4.rs` 266
  lines, 14 operations, three backends, `source_hash.rs`, toolchain 1.97.0, the committed wasm with `hash.json` and
  its test; `wasm-bindgen` 0.2.130 (and `wasm-bindgen-test-runner` is installed); the four `build:*` scripts and
  `postinstall`; the patch at 1,426 lines and it already patches `webgpuEngine.pure.js`; `meshes.ts` 1,635 and
  `meshBatches.ts` 1,255 lines; what `shadowPasses.ts`, `virtualShadowCasters.ts`, `createEngine.ts` and
  `casterCulling.ts` are; Night City Low has `virtualShadows: false`, High and Ultra `true`
  (`samples/nightcity/project.json`); `shadows=cascades` sets `Graphics.virtualShadows = false` (`BenchPath.ts:113`);
  stations pair sides in one page with `pairs=N`; `tauri.conf.json` has `"csp": null` and no headers.
- **Tauri.** `tauri` is 2.12.5, which has `app.security.headers`; a separate file passed with `--config` leaves
  `tauri.conf.json` alone. Not verified: that headers set this way reach the page in the mode P8 runs it.
- **Project rules.** No navigation file is in any list. No new file name clashes by case with an existing one
  (`src/engine/render/core/` is new; the bench and tools names are new). Agents run typecheck, their own Vitest
  files and `cargo test` only. The public `Graphics` switch gets its own record.
- **P2b and the visibility wasm.** The plan rebuilds and checks it for byte identity, and lists the hash test's
  folder for P2b. Not verified: that moving `f4.rs` leaves the module byte-identical.

## Not verified

- Anything that needs a build, a test run or a browser: none was run.
- The state of the e2e suite on this branch (the plan also leaves it to wave 0).
- The remote state of the wgpu fork (local refs only).
- Whether the animation and tween modules rebuild byte-identically apart from the embedded hash.
- `NODE_OPTIONS=--max-old-space-size=6144` being what typecheck needs.
