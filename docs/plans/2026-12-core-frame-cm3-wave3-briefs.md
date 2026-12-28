# CM3 wave 3: the briefs

Wave 3 is cut from [the survey](2026-12-core-frame-cm3-wave3-survey.md) (read at `1aa94f8b5`, before any GPU run)
and the rulings R134 to R140 in [the plan](2026-12-core-frame-cm3.md). This file and the rulings decide where they
and the survey differ. The survey's `file:line` citations are a guide: check each before relying on it.

**The order:** S0i alone (the seam), then step 1 (the vertex seam, F25, W12b part a, D22), step 2 (D14 skinning
and morphs, D8b4 with K29, D17a), step 3 (D14 impostors, W12b part b, K27), step 4 (R131 alone). Each step's
briefs are written when the step before has merged, so they are written against code, not a forecast.

## What holds for every task of wave 3

Wave 2's rules stand ([the wave 2 briefs](2026-12-core-frame-cm3-wave2-briefs.md): "What holds for all six" and
"Step 2 relaunched in a cloud session"), with these changes. Where this section and an older rule disagree, this
section wins.

- **Your base** is the commit your brief names by its title; if HEAD is not it or a descendant,
  `git checkout -b <your branch> <that sha>`, else `git checkout -b <your branch>`. The integration branch is
  `claude/quirky-bell-s3hug7`. Never push.
- **Read first:** the survey's section 0 (what wave 2 gives), your task's part of section 1, sections 2
  (collisions) and 3 (seams), and the rulings R113, R132 to R140 in the plan.
- **The machine:** as "relaunched in a cloud session" says (4 cores and 15 GB shared; one cargo build directory:
  `export CARGO_TARGET_DIR=/tmp/myco-target CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
  CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=2`; never delete or clean it; every `npm run build:render` and every
  end-of-task check under `flock -w 3600 /tmp/myco-heavy.lock timeout 1800 <command>`; `npx tsc` with
  `NODE_OPTIONS=--max-old-space-size=6144`, Vitest with `--max-old-space-size=4096`; `npm ci` once).
- **Shell:** run from your worktree's root with relative paths; write files with the edit tools (no heredoc, no
  `cat >`, no `cd <absolute path> &&`, no `git -C`); never write under `/home/user/TranquilityEngine`.
- **No GPU and no browser here.** A laptop with a GPU now runs what this container cannot, through the
  coordinator. So your report gives, ready to paste, **the command lines and the line or figure each must
  print**; "built, unseen" stands for every draw until that run comes back.
- **What the first GPU run taught, for any browser spec or fixture you write** (six of eight specs written
  here failed there on their own mistakes; `tests/e2e/render-core-d3.spec.ts`, `-fx8`, `-o1` and `-device` as
  they now stand are the models):
  - a World's `sceneNodes` are its scenes; the scene's nodes are their `children` (or use `componentsOf`);
  - an asset reference reads back without its `asset:` (`models/ball.gltf`); only `.json` files are text in a
    test project, every model and image is bytes;
  - a play's first frames show the background alone while pipelines compile, and two captures of that are
    steady: wait for the thing in the picture (a share of pixels, a counter above 0), then for steadiness;
  - the editor is open before its scene view has made its engine: a switch that decides how a surface is made
    is set after the scene view's device has been asked for, or the scene view takes it too;
  - a pattern over task names takes `′`, `″` and `‴`.
- **A cache key holds everything its value is made from** (the reference judge kept one reference for two
  renderers' passes: register T-l). A task that adds an input to something cached adds it to the key, with a
  test of two inputs that differ only in it.
- **The coordinator's files** (R96) stay the coordinator's but for lines a brief grants by name:
  `frame/parts.ts`, `frame/cannotDraw.ts`, `passes/mod.rs`, `tools/render-core-frame/reference/notReference.mjs`,
  `tools/render-core-frame/fixtures/index.mjs` (one appended line a new fixture is granted to every task), the
  plans, the register, the build log, the status page, `package.json`, the committed wasm (build it, do not
  commit it).
- **Not edited:** Babylon (`src/engine/render/babylon/**`) unless your brief names the file; navigation
  (`native/nav/`, `src/engine/nav/`, `src/plugins/navigation/`, its samples). No public API change and no new
  dependency (either is a proposal in your report). No test-only member, export or hook (CLAUDE.md): a check a
  public interface cannot express is a unit test of the module that owns the behaviour.
- **Standing goals:** nothing allocated in a steady frame (a sampled test where you add a per-frame path);
  no quality or accuracy traded for speed or size; where Babylon is wrong or unstable it is not the reference
  (R107): say what the right answer is and why, with Unreal's practice where it has one.
- **Every fix or new behaviour has a test that fails without it**, and your report says how you saw it fail
  (the source reverted, the test run). Every option a control or an export offers is exercised, not the default
  alone.
- **Checks, once, at the end**, each under the lock: `cargo test --workspace --no-fail-fast --locked` (sum the
  `test result` lines, grep `^error`); `cargo test -p render-wasm --features null-device --locked`;
  `npm run build:render` (not committed), then `npx vitest run src/engine/render/core` and the four import
  guards; the three compilers (`npx tsc --noEmit`, `-p tsconfig.node.json`, `-p tsconfig.engine.json --noEmit`);
  `node --test native/render/tests/*.mjs tools/render-core-frame/*.test.mjs tools/render-core-frame/*/*.test.mjs`;
  `npm run check:filenames`. While working: `cargo test -p <crate>` and single Vitest files, nothing wider. A
  command over its `timeout` is reported with what it printed, not rerun.
- **Commit early and often** (containers restart). **Report**, at most 450 words: the seam's gaps first; branch
  and commits; what was built; the numbers; the checks with their counts; deviations; what the owner might want
  to decide; the laptop's command lines.

## S0i — the third seam: drawers' core halves, the kept pyramid, a caster feed for any kind, array textures, protocol 12 (the strongest model; about 6 days, est.)

Branch `cm3/s0i-seam`. Base: the commit titled "CM3 wave 3: the briefs, S0i first". Alone: nothing else of the
wave runs until it merges, so every file is yours but the coordinator's (grants below).

**The goal.** Wave 3's seven tasks touch the same few places: the built-in drawers' table, the pyramid, the
shadow planner's feed, the texture pool, the worker protocol. After S0i each of them is one new file, or one
kind's file, plus a line in a list; nobody after you renames a hook, a slot, a registry export, a protocol
message or a host port method. **Nothing a frame draws changes:** every pinned draw log, composed module and
planner output of today is byte for byte the same after you, and the tests say so.

**Its first hour, before any edit:** read `passes/scene.rs`' `bind_material` and the group 1 layouts whole and
settle the survey's open question, whether a group 1 layout that differs by kind fits the material group cache.
Write the answer at the head of your notes in `layouts.md`; piece 4 is built on it.

**Six pieces, each with a stub user or a test that uses it** (the survey, section 3, has the signatures):

1. **Built-in drawers' core halves.** `frame/hooks.ts` and `frame/parts.ts` (granted) gain
   `registerBuiltinDrawer(key, source)`, read by `CoreRenderHost`'s `builtin`: a key with an entry gets its
   feature from the entry's source (lazy, as the other hook sources are); a key without one behaves as today
   (`missingDrawer`, the named line once). D14 and D17a fill it. Its test registers a drawer for one key and shows
   the other keys' lines unchanged.
2. **The kept pyramid belongs to the pyramid kind.** Today the early cluster kind creates
   `clusters.pyramidBefore` and the late one fills it, so a scene without clusters has no last frame's pyramid.
   The pyramid kind owns it under its own name, created before the geometry pass, filled at the pyramid's end,
   present whenever a reader asked for it this frame or last; the early cluster kind reads it under the new name.
   `clusters::plan::cluster_views` becomes the pyramid's `views(frame, out)`, the one list both lay out by. F25
   and D8b4 are its next readers. Tests: a frame with clusters is as before (the pinned plan and draw log); a
   frame with a reader and no clusters has the kept pyramid; with no reader there is none (no resource, no pass).
3. **A caster feed for any kind.** A `CasterSource` trait (`reserve`, `feed`, `boxes`) called between
   `motion.begin` and `motion.end`; the crowds (`crowds/plan.rs`' `boxes` and `feed`) become its first source,
   behaviour unchanged (their planner tests and the pinned caster draws stay as they are). D8b4 and D17a add
   sources. A test source in the crate's own tests (a `#[cfg(test)]` type in the tests, not an export) shows a
   second source's boxes reach `casters_box` and its changes reach the planner's `feed`.
4. **Array textures.** The texture pool keeps a layer count; a write names its layer; the wasm export and the
   host's upload carry `layers`; a draw's two own slots (10 and 11, `DrawRecord::with_textures`) take a 2D array
   for a kind that states it. Built as the first hour's answer allows; if the cache cannot hold a layout a kind,
   say so first in your report with the way you chose instead. The null device refuses what WebGPU refuses of an
   array (a layer past the count, a view dimension the layout does not state). Impostors and terrain are its
   users; its test is a kind in the crate's tests that draws with an array in slot 10.
5. **Lines for the kinds to come:** a built-in line for impostors (`key::IMPOSTORS`), pass ids if a task of the
   wave needs one (the survey lists who), and `pass_flags::CLUSTERS` allowed on shadow rows (the planner sets it
   from one input, whether clusters can draw this frame; a change of that input calls `forget_layers` for every
   cascade: the contract only, D8b4 builds the planner's half).
6. **Worker protocol 12.** Every upload the wave is known to need is named once, with its type in
   `worker/protocol.ts`: `shader`, `shaderFeature`, `plugin`, `hostPass`, `clusterRecords`, `clusterPage`,
   `occluder` (with their frees), `palette`; `texture` gains `layers`; the answer gains `hostRefusals`. A message
   with no builder yet is refused by its name on the worker's side ("not built: W12b"), with a test a message;
   the page sends none of them. An older page and a newer worker (or the reverse) refuse each other as protocol
   11 does today.

**The layout.** If any piece moves `ABI_VERSION`, it is **revision 13, made once, here**, holding everything
wave 3 is known to need (the survey, section 3: the array export, `pass_flags::CLUSTERS`, the clusters' shadow
counters in `Diagnostics`' spare words). No later task of the wave revises the layout (R95); one that finds it
short says so first in its report.

**The vertex contract is written here and built by the next task.** Put the survey's `KindVertex` contract
(section 3, "The vertex contract") into `layouts.md` as a new section, corrected where the code shows it wrong:
the struct, `kind_vertex(in: VertexIn) -> KindVertex` for scene passes and casters alike, the rule that an
ordinary mesh's composed module stays byte for byte the same, the one place after `vertex.end` where R132 or a
displacement wins, a kind's own varyings from location 13. Build none of it.

**Granted in the coordinator's files:** `frame/parts.ts` (the drawers' registry list), `passes/mod.rs` (the
lines pieces 2, 3 and 5 need: say each in your report), `frame/cannotDraw.ts` only if a line's key moves (no
text changes).

**Not yours:** what the pieces are for. No skinning, no terrain, no impostor draw, no cluster shadow, no worker
builder of the new messages, no occlusion by the pyramid: a stub with the final signature, or the test user,
is enough. Q34 (the survey's "Smaller items") is step 1b's, after you, in the texture exports you leave.

**Report first:** the first hour's answer; whether the layout moved; each of the six pieces with the name of the
test that uses it; every name frozen for the wave, as one list the next briefs can quote.
