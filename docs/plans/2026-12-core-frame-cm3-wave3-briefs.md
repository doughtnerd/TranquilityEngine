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

## Step 1 (final: S0i merged 2026-12-28)

**Four tasks, launched together: the vertex seam, F25, W12b part a, D22.** Their files are disjoint after S0i
(the survey, section 2). Three build Rust (at most three load-heavy agents at once); D22 is TypeScript alone.

- **Base: the commit titled "CM3 wave 3: step 1's briefs final, after S0i".**
- **S0i's names are frozen** and are in `docs/design/0827-render-core/layouts.md` section 18 ("The third seam"):
  read it whole before your first edit. It says what S0i built, what each later task does with it, and the vertex
  contract as corrected against the code. A task that finds a frozen name short says so first in its report and
  does not change it.
- **The layout did not move** (`ABI_VERSION` is revision 12's) **and does not move in step 1**; the worker
  protocol is 12 and does not move again.
- **What S0i settled for each task:**
  - *The vertex seam:* the contract is section 18's last part, with three corrections of the survey (`in` stays a
    pointer; `kind_vertex`, `kind_caster_vertex`, `kind_hashed` and `kind_world` are today's hooks, all replaced
    at once by the one function; a caster reads `tags.y` alone). **One thing is yours to decide and say:** the
    entry points that split a range by handedness test the bound instance's matrix before `project`; under a kind
    the matrix is the kind's.
  - *F25:* your reader's rule is already in `pyramid::views` (`frame_flags::GPU_CULLING` and a view or geometry
    pass without `pass_flags::SEEN_ONLY`); the kept pyramid is `pyramid::BEFORE`. You read it as section 18 says
    a reader does (`GraphState::created`, `lay_out`, last frame's places remembered, a coarsest texel of 0 is
    never written), and the frame after a frame nobody asked in holds bytes not to believe.
  - *W12b part a:* each upload is a line of `UPLOAD_BUILT` (`worker/protocol.ts`) turned to true, a branch where
    the worker applies uploads, and its refusal's case in `WorkerCore.test.ts` replaced by the builder's.
    `framed.hostRefusals` reaches `Results.hostRefusals`. **`palette` stays unbuilt** (part b, with C5).
  - *D22:* nothing of S0i's.
- **R141 (the coordinator, on S0i's question):** the clusters' shadow counters stay words 0 and 1 of
  `Diagnostics.reserved_kinds`, read by index; naming them waits for a revision made for another cause.

- **Hotspots and their one writer in step 1** (the survey, section 2, as ruled):
  - the four templates (`shaders/{geometry,colour,caster,local_caster}.wgsl`), `render-shader/src/{kind,frame,
    context}.rs`, `shaders/kinds/crowd_*.wgsl`, `shaders/kinds/clusters_{slots,scene,caster,pull}.wgsl`,
    `crowds/**`, `clusters/kernels.rs`, `frame/crowdRows.ts`, `frame/worldRows.ts`' `tellClusters`: **the vertex
    seam**;
  - `instance_cull/**` (new), `kinds/instance_cull.rs`, `kinds/mesh.rs`, `batch/**`, `frame/viewRows.ts`,
    `CoreHost.ts`' frame flags: **F25**;
  - `worker/**`, `render-page/**`, `frame/clusterRows.ts`, `frame/shaderRegistry.ts`, `frame/hostPasses.ts`,
    `Occluders.ts`: **W12b part a**;
  - `frame/graphPlacement.ts`, `frame/shaderAssetNames.ts` (new): **D22**.
  - Nobody in step 1 edits `gbuffer.rs`, `colour.rs`, `shadows.rs`, `local_shadows.rs`, `passes/scene.rs`,
    `pipeline/keys.rs`, `graph/names.rs`, the ABI tables or `worker/protocol.ts`' version: a need there is the
    first line of a report.
- **The worker draws what the page draws.** F25 and the vertex seam say in their reports what, if anything, a
  worker World needs that the packet or an upload does not carry yet; W12b builds it, not they.

### The vertex seam — one struct a kind fills, before any slot (the strongest model; about 5 days, est.). Branch `cm3/vertex-seam`

**The goal.** Today the template fills a material's vertex context from the instance record and a deforming
kind patches it afterwards in three places, then overwrites the varyings once more; both kinds zero the
lightmap rectangle on the way. After this task a kind fills `KindVertex` once (the contract S0i wrote into
`layouts.md`), the template reads it wherever it read `instances[in.instance]`, and every varying is written
from the slots' result. `kind_varyings` keeps a kind's own varyings and the left-out triangle.

- **An ordinary mesh's composed modules do not change by a byte** (text, hash, goldens), in the scene passes and
  the three casters. That is the first test you write and the last you run.
- **R132 stands (R134):** a material's displacement does not move a crowd's or a cluster's vertex; the code runs
  for its varyings; the said-once line stays. Which result wins is one place in the template, after
  `vertex.end`, so CM4 changes one line.
- **Closes, each with a test that fails before:** K18 for clusters (the stored tangent, `STREAM_TANGENT`, read
  by `clusters_pull.wgsl` and handed over); the lightmap rectangle reaching both kinds' slots (`inst_st` no
  longer zeroed: K12's rest is CM4's); the rest position a hashed cutout hashes, for scene passes and casters
  alike (`kind_hashed` becomes the struct's `rest`: K29's half that does not need D8b4). K20 and K18 for
  crowds need a tangent stream in the bake (`crowds/layout.rs`, `frame/crowdBake.ts`, `crowd_records.wgsl`):
  build it if the bake's format takes it without a new version of a saved file, else say first what it needs.
- **`SlotFrame`, `around_vertex_code` and the `KIND_WORLD` define go**; the `Vertex` and `CasterVertex` hooks'
  contract changes once, here. D14, D8b4 and D17a write their chunks against what you leave: your report's
  first part is the contract as built, as text they can quote.
- **Tests:** `render-shader/tests/{kind_hooks,kinds_instance,kinds_clusters,kinds_crowds,geometry_outputs}.rs`,
  `render-core/tests/{crowds_code,clusters_code,crowds_wgsl,clusters_wgsl}.rs`; every composed variant through
  naga (the pinned sets); the crowd's and the clusters' pinned draw logs unchanged.
- **For the laptop:** `crowds3d`, `clusters3d` and `graph3d` as before; a normal-mapped cluster mesh on a
  mirrored island if a fixture can be made in Node (say what its report must show).

### F25 — instances culled on the GPU against last frame's pyramid (the strongest model; about 6 days, est.). Branch `cm3/f25-cull`

**The goal.** Opaque instanced batches (the host already flags them `GPU_CULLED`) are tested instance by
instance on the GPU against the kept pyramid (S0i's piece 2; the contract is in the plan under R114: device
depth, row 0 the top, each texel the farthest of its 2×2), their boxes grown by the camera's motion since that
frame; what was off the old picture's edge is drawn. The survivors are compacted and drawn indirect.

- **R135: no casters.** A kept shadow layer holds exactly the casters its box reaches (R113) and the CPU's
  lists are exact. **R139: a frame late is accepted**; there is no second late pass. So a thing uncovered
  quickly may be missing one frame: say in `layouts.md` what bounds it (the grown box) and what does not.
- **No pyramid, no cull:** a view's first frame, the frame after a resize or a device replaced, a capture
  tool's view, a view with `occlusionCulling` off and the tier whose occlusion buffer is off draw every
  instance (`SEEN_ONLY` stays for those views). Each is a test.
- **The compaction keeps** each instance's crossfade, lightmap rectangle, mirrored split and the draw's
  per-draw word; a multi-material batch packs its instances once per value of the geometry flags. A batch with
  no room is drawn whole and counted, never cut short.
- **A CPU twin** (`instance_cull/twin.rs`, as the clusters' is) with the kernel's formula, and the constants
  and struct words tied to the WGSL by tests; the kernel's module through naga. No test here executes the
  kernel: the laptop's run is its first execution, so a fixture with a wall and instances behind it (in Node,
  no renderer) and what its report must show are part of the task.
- **CPU occlusion stays** (task O1) for what it handles; say in `layouts.md` which of the two decides for which
  rows, and test that a row neither hides is drawn once.
- **Counters:** `gpu_culled_instances`, `indirect_draws`; the triangles a pass states for its indirect draws
  (`Drawn::indirect`), with the late read-back where there is one. `Graphics.frameStats`' occlusion figures
  read what was culled.
- **Zero steady allocation**, a sampled test over the plan step.

### W12b part a — the worker's registrations, passes, cluster bytes and occluders (Opus; about 5 days, est.). Branch `cm3/w12b-uploads`

**The goal (R140).** A World drawn in a worker draws what the page path draws for everything wave 2 built:
registered shaders, shader features and plugins; host passes; cluster records, pages and state; occluder
declarations; and `Results.hostRefusals` read back. Each crosses as **an upload of protocol 12** (S0i named
them: rare, ordered), not a packet section. Each has a worker-side builder, a page-side sender, a free, and
what happens after a device is replaced or a worker restarted (everything is sent again, once).

- **Q42:** the worker honours `texture_write`'s answers as the page does since FX30: 0 keeps the level and
  tries again (as a mesh since Q27), 2 is named to the page in `framed` and said once. **Q43:** the three
  paused-World cases in `WorkerSurface.ts` (a redraw that builds no packet, a failing status with nothing
  waiting, a refused present surface): reproduce each first; each ends by Q35's bound (`owedFrames.ts`).
- **What ends each chain** is written beside it (the lesson of fix round 3): every "tried again" names its
  bound.
- **C5 is not yours:** render features do not run in a worker (`pageFrame.ts`, "task W2"); part b decides with
  the kinds built. Do not start it.
- **Tests:** `worker/{WorkerSurface,workerAssets,workerTables,pageFrame}.test.ts`, the page crate's tests,
  `render-core/tests/packet*.rs` only if a section moves (it should not). **For the laptop:** the command that
  adds `graph3d`, `clusters3d` and `lightmap3d` to `render-core-w12a`'s list is part b's; give the lines a
  hand run of each in a worker must print.

### D22 — old shader names at load (Sonnet; about 5 days, est.). Branch `cm3/d22-names`

**The goal** (`docs/design/0827-render-core/api-and-models.md` §6.7). A shader asset or a Custom Function's
text that uses the old renderer's names is drawn by the core instead of refused whole:

- `uniforms.uMycoTime` → `view.time`, `uniforms.uMycoResolution` → `view.size` (R120 named it so; the design's
  `view.resolution` is the same thing), and the five reachable Babylon names (`scene.view`,
  `scene.vEyePosition`, `fragmentInputs.vPositionW`, `fragmentInputs.vNormalW`, `finalWorld`) → the slot
  contexts' names as built (read them from `render-shader/src/context.rs`; do not guess). A token-level pass
  over the asset's own text (`shaderGraph/wgslNames.ts` has the tool), never a regex over expanded text.
- **Each rewrite is reported once, with file and line**; any other Babylon name is an error with file and
  line, and the material draws the default surface (as today's refusal does, but naming the line).
- **`uMycoMainLightDir` and `uMycoMainLightColor` stay refused by name until CM4** (R120): the line says so.
- **No name is published** (the owner has not ruled; no public API change in CM3): the report line says which
  line was rewritten, not "write this instead"; nothing is added to the documentation or to `index.ts`.
- **Tests:** `graphPlacement.test.ts` (the pinned refusal becomes the rewrite; one case a name, one of two
  names on a line, one of a name inside a comment or a string left alone, one of an unknown Babylon name);
  the parameter layouts of every shader asset and graph in `samples/` unchanged. No sample uses the names
  (the survey searched), so a fixture's text is written by your tests.
- **TypeScript only:** no Rust, no template, no worker file. Checks: your Vitest files, the import guards, the
  three compilers.

## Step 1b: Q34 — an allocation the device refuses is named, not counted as sent (Opus; about 2 days, est.). Branch `cm3/q34-scopes`

Launched when one of step 1's three Rust tasks hands back (a slot frees). Base: the same commit as step 1.

**The goal** (register Q34). A browser's out-of-memory on a buffer or a texture arrives as an uncaptured error a
frame late: the core counts the upload as sent and nobody can name the mesh or the texture. After this task an
allocation that can fail so is made inside an error scope, its answer read when the device gives it (a frame
late is fine), and the thing is named once with its size, counted, and **tried again by the bound the page path
already has** (a mesh since Q27, a texture since Q30): never drawn as if it were there.

- **Where:** a device-trait addition in `render-device`, built by `render-wgpu` (WebGPU's `pushErrorScope` and
  `popErrorScope` for out-of-memory) and `render-null` (which refuses on a stated budget, so tests can drive
  it); the callers are the mesh streams (`passes/geometry.rs`) and the texture table (`gpu/textures.rs`, which
  S0i left you). Read how each already answers a refusal before adding a second way.
- **Yours:** the three device crates, `passes/geometry.rs`, `gpu/textures.rs`, the texture exports of
  `render-wasm` if an answer's code is added (a new code is a constant in the answer's own list, not a layout
  change: the layout does not move). **Not yours:** `kinds/mesh.rs`, `batch/**` (F25), the templates (the
  vertex seam), the worker's files (W12b: say in your report what the worker must pass on).
- **Nothing allocated in a steady frame** by the scope's bookkeeping (a fixed ring of pending scopes; a sampled
  test). A scope still open when the device is lost is dropped with it, said by a test.
- **Tests:** the null device's budget refuses a buffer and a texture; each is named once, counted, and drawn
  after room returns; a frame with no refusal has the draw log it had (pinned).
- **For the laptop:** nothing draws differently; say which line a real out-of-memory would print, and that it
  cannot be provoked safely there.

## Step 2 (final: the vertex seam merged 2026-12-28)

**Three tasks: D14 part 1 (skinning and morphs), D8b4 with K29 (the clusters' shadows), D17a (terrain and
details), and a fourth, F25b (below).** They start as slots free (three load-heavy agents at most), **all from
the commit titled "CM3 wave 3: step 2 launched"** (F25 and Q34 are merged in it: D14 takes `kinds/mesh.rs` from
F25 and `passes/geometry.rs` from Q34). Each has its own cargo build directory (below).

- **Q34's device scopes are D14's to use next** (`render-device/src/scopes.rs`: `scope_open`, `scope_close`,
  `scope_take` → `Waiting`, `Made`, `NoMemory`, `scope_forget`; one open at a time; answers arrive at `poll`;
  tests drive `NullDevice::set_memory(Some(bytes))`): scope the output ranges' growth, take once a frame, draw
  the rest pose until `Made`.

- **The vertex contract is built.** Read `docs/design/0827-render-core/layouts.md` section 18 whole, and above
  all its last part, "The vertex contract as built": a kind's chunk declares
  `fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex` under `kind/vertex` (scene passes) and
  `kind/caster_vertex` (casters), starts from `var kind: KindVertex;` or from the templates' `kind_bound(*in)`
  (the bound instance's vertex), writes the struct's members and `(*in).uv`, `(*in).colour`, `(*in).uv2`, and
  writes no varying. `#define KIND_OWN_TANGENT` is for a kind that binds no tangent stream. The handedness is
  tested by `project` on `kind.world`. R132's one place is in `project` after `slots_vertex`. **Nobody in step
  2 edits the four templates, `render-shader/src/{kind,frame,context}.rs` or another kind's chunks**: a need
  there is the first line of a report. The clusters' and the crowds' chunks as they now stand are the models.
- **A new fixture** appends one line to `tools/render-core-frame/fixtures/index.mjs` and moves the count in
  `index.test.mjs` by one (17 after the vertex seam; the coordinator settles the count at each merge).
- **The laptop's cluster counters read 0 on the core's frame** (register K-c, wave 4): no report asks a GPU
  run for `frame.clusterTriangles` above 0.

- **Hotspots in step 2:** `kinds/mesh.rs` and `passes/geometry.rs`, `frame/meshBytes.ts`,
  `frame/staticBlockRows.ts`, `frame/worldRows.ts`, `skin/**`, `Palettes.ts`: **D14**. The clusters' files
  (`clusters/**`, `clusters_{early,late}.rs`, `cluster_shadow_cull.rs`, `kinds/clusters_caster.wgsl` and the
  cull chunks), `casters/{cascades,mod}.rs`, `render-plan/src/shadows/**`, `frame/clusterRows.ts`: **D8b4**.
  `terrain/**` (new), `kinds/terrain*.rs`, `kinds/terrain*.wgsl`, `frame/terrain*.ts`: **D17a**, which adds a
  `CasterSource` and touches neither `casters/mod.rs` nor the planner (a need there goes to D8b4 through the
  coordinator).
- **Each drawer's core half is registered** with `registerBuiltinDrawer` in the task's own file (S0i's piece
  1); nobody edits `CoreRenderHost.ts`.

### D14 part 1 — skinned and morphed meshes (the strongest model; about 5 days, est.). Branch `cm3/d14-skin`

**The goal.** A skinned or morphed mesh is drawn by the core, lit, with correct motion vectors and shadows:
a compute kernel deforms each skin instance's vertices once a frame into an output range the mesh kind draws
in place of the rest streams (Unreal's GPU skin cache; Babylon's `skinnedMeshes.ts` and
`skinning/skinKernel.ts` are what it replaces: morphs first, then 4 or 8 weights normalised, zero weights keep
the rest pose, the tangent's handedness kept).

- **R138: a previous position is kept** (a second output range; motion vectors are not traded for memory).
  The frame a skin first appears, and the frame after a device is replaced, its previous is its current.
- **K30: a hashed cutout hashes the rest position**, so the rest stream is bound beside the deformed one and
  handed over as the contract's `rest`.
- **The host:** `SkinHost`'s core half (`feature/host.ts`), the palette's upload (`Palettes.ts` has no caller
  today), the skin and morph rows' writers, the joint and morph streams in `meshBytes.ts` with storage usage.
  Crowds keep their own skinning (R125).
- **A CPU twin with vectors from the old kernel's CPU path** (the survey: the kernel's source cannot be reused
  from Rust; its behaviour can be pinned by vectors). Nothing here executes the kernel; say what a laptop runs.
- **Output buffers grow with content:** by Q34's scope, a refused range is named and the mesh draws its rest
  pose (said once), never garbage.
- **Not yours:** impostors and the fade twins (D14 part 2, step 3); the worker's palette (W12b part b: say the
  columns it needs).

### D8b4 — the clusters' shadows, with K29 (the strongest model; about 6 days, est.). Branch `cm3/d8b4-shadows`

**The goal (R133).** Cluster meshes cast into the cascades by clusters, culled by the same kernels with an
orthographic view and an error of one shadow texel, still and moving casters apart, as Babylon's
`clusterShadows.ts` does and as Unreal draws Nanite into its shadow views. The plain-mesh fallback goes for a
cascade row flagged `pass_flags::CLUSTERS` (S0i's contract: one input, every cascade row or none; a change of
it lets every cascade's cache go).

- **R133's four needs** are the survey's table (the rows flagged by the planner; the frame's and the store's
  uploads moved before the shadow passes; a still or moving bit in the instance flags and a test by view; room
  from a pool of shadow slots sized by last frame's counts, not a fixed share a view).
- **R137:** a kept layer drawn while pages it wanted were absent is redrawn until they were all present once,
  then kept. Shadow views mark pages wanted, so a thing seen only by its shadow refines.
- **K29:** the clusters' caster chunk hands over the contract's `rest` (a cluster has no pose: the pulled
  position), so a hashed cutout's holes do not swim. **K-b turns round:** `clusters_code.rs`' pin that a
  clustered instance casts by its plain mesh becomes the opposite.
- **Cascades only.** Local lights' faces and a plain directional map stay plain meshes; say so in
  `layouts.md` and by a test.
- **Counters:** words 0 and 1 of `Diagnostics.reserved_kinds` (R141).

### D17a — terrain and its details (the strongest model; about 12 days, est.; two parts in one branch). Branch `cm3/d17a-terrain`

**The goal.** The terrain plugin's patches and details are drawn by the core: the quadtree stays in the plugin
behind `feature/terrain.ts`; the core has two kinds (tables 28 to 30, keys 9 and 10, the stubs), 16 stitch
meshes, 8 layers, two splat maps, triplanar on slopes, and details with wind, thinning and distance fade
(Babylon's `terrain/**` is what it replaces).

- **Textures:** the albedo and normal arrays in the draw's two own slots (S0i's `draw_textures`, slots 10 and
  11 as arrays); the height and the two splat maps as storage buffers of the kind (the survey's way: a draw has
  two slots of its own).
- **R136: shadows choose their patches a cascade, by the shadow's texel**, not the camera's choice, so a kept
  layer stays a function of its box and its casters (R113). **R137** as for clusters while tiles arrive.
  Terrain's casters reach the planner through a `CasterSource` (S0i's piece 3).
- **Part 1 is the terrain's first lit draw with its shadows; part 2 the details.** Commit part 1 whole before
  starting part 2, and report after part 1 if part 2 will not fit.
- **The terrain plugin's own tests do not change.** Layer tints already arrive linear by the exact curve
  (R131 does not touch them).

## From step 2 on: each agent its own cargo build directory (a lesson of step 1)

Two of step 1's agents found the shared `/tmp/myco-target` serving **another worktree's** compiled crates as
fresh (cargo names a workspace member's artifacts by its place in the workspace, not by the worktree's path, and
judges freshness by file times): a test run can then test someone else's code. So, replacing the rule above and
wave 2's:

- **`export CARGO_TARGET_DIR=/tmp/myco-target-<your branch's last word>`** (the brief's launch text gives the
  exact path), with the other four variables as before. It is yours alone: nobody else builds there, and the
  coordinator deletes it when your branch merges. Never use `/tmp/myco-target`.
- The coordinator's checks on the merged result use a directory only the coordinator builds in; they are what a
  merge stands on.
- `flock /tmp/myco-heavy.lock` around the end-of-task checks stays (it is about load, not about the directory).

## Step 2's fourth task: F25b — the instance group bound at a culled draw's region, the cull's counters, the switch on (the strongest model; about 2 days, est.). Branch `cm3/f25b-regions`

Base: the commit titled "CM3 wave 3: step 2 launched". Read `layouts.md` section 19 whole first ("What the
scene passes owe" and "Counters" are your task as F25 left it).

**The goal.** F25's cull is built and tested but **off on real frames** (`GPU_CULL` in `frame/viewRows.ts` is
false): an indirect draw starts at instance 0, and `passes/scene.rs` binds an `Instances::Buffers` buffer whole,
so a culled draw whose region does not start the buffer would read the first region's records. After this task
a culled draw reads its own region, the counters reach the host, and the switch is on.

- **The binding.** Each record whose call is indirect and whose instances are `Instances::Buffers` draws with
  group 2's instance entry bound at its region (`first × 144` bytes, `max(count, 1) × 144` long), in the
  geometry and colour passes. **How is yours to choose and say first in your report:** a group a region from
  the context's cache (a steady frame makes none anew: a sampled test), or a dynamic offset on the entry (a
  layout change for every kind: say what it costs before choosing it). A direct draw and every other kind
  bind what they bound, by the same ids: the pinned draw logs of a frame with no cull do not change.
- **The counters.** `Diagnostics.gpu_culled_instances` from `instance_cull::counted(core).culled`;
  `Diagnostics.indirect_draws` from `Drawn.indirect_calls`, kept by the frame's results;
  `Graphics.frameStats`' occlusion figures read them if a key exists for them today (no new public key: a
  missing one is a line in your report).
- **The switch.** `GPU_CULL` true, with a test of a frame of two regions whose second draw reads the second
  region's records (it fails with the whole-buffer binding). Every "no pyramid, no cull" case F25 tested
  still draws every instance.
- **Granted in the coordinator's files:** `passes/scene.rs` (the instance binding and nothing else),
  `results.rs` and `passes/mod.rs` (the two counters), `frame/viewRows.ts` (the switch). **Yours too:**
  `instance_cull/**`, `kinds/instance_cull.rs`, `gbuffer.rs` and `colour.rs` only where they bind group 2 for
  a draw (say each line). **Not yours:** `kinds/mesh.rs` and `passes/geometry.rs` (D14), the clusters' and
  the terrain's files, the templates.
- **For the laptop:** `occluded3d` as its README says, now with the cull on: the pictures agree with
  Babylon's at `scene` and `yaw15`, `frame.triangles` lower by 1,008 than with the cull off, 42 culled.
  And every earlier fixture as before (the cull is on for them too: say which have `GPU_CULLED` batches).

## F25c — what turning the cull on showed: the CPU's answer kept, a region's group found again, the picture's pipelines first (the strongest model; about 2 days, est.). Branch `cm3/f25c-cull`

Base: the commit titled "CM3 wave 3: F25b merged; F25c and D8b4 launched". Read `layouts.md` section 19 whole
(F25b's "What the switch changed in a frame" is the list this task answers) and rulings R147 to R150.

1. **R147: an instance the CPU's occlusion hides is not listed, in any view.** `batch/lists.rs` `view_row`
   lists a hidden row for a pass without `SEEN_ONLY` when its batch is `GPU_CULLED`; it lists none after this
   task. The GPU tests what the CPU left. Tests that fail before: a moving instance behind an occluder is in no
   list of a culled view (it was drawn whole: the GPU tests nothing that moved); a still one likewise; a view's
   first frame draws no hidden row. The ABI's two notes (`batch_flags::GPU_CULLED`, `pass_flags::SEEN_ONLY`)
   say the new rule (words only: `ABI_VERSION` does not move; if a generated file carries the words, regenerate
   it and say so). The host's occlusion cases F25b rewrote (`coreOcclusion.test.ts` and the others it lists)
   say again what is true: a view that occludes has **fewer draws** for what the CPU hides.
2. **R148: a region's group is found again.** `region_of` binds from the region's first byte to the buffer's
   end. Then measure, by a test on the null device: a camera turning a degree a frame for 90 frames over at
   least 200 culled ranges of mixed sizes — how many groups the device is asked for a frame, as built before
   you and after. **The goal: none in a frame whose regions start where regions started before in the buffer's
   life** (if the cache's drop of a group unasked for `KEEP_FRAMES` frames stands in the way, the region
   groups of a buffer live as long as it does: bounded by its records / 16 a layout; say the memory), and
   `gpu::reserve` has their share, so no frame grows the cache. Report the numbers. If you cannot reach "none"
   without a dynamic offset, stop there and say what it would take: the layout change is not this task's.
3. **R149: the picture's pipelines first.** A kernel whose absence only means nothing is culled starts after
   every pipeline without which something is not drawn (the pipeline manager starts two modules a frame in the
   order asked: a second class asked "later", or the kinds ask later; yours to choose, nothing allocated a
   frame). The test F25b pinned the wrong way round (`frameDrawStats.test.ts`: colour from frame 9) says the
   colour pass draws in the frame it drew in without the cull, and the cull begins when its kernels are made.
   Say which kernels are in the later class and why each is safe there (a kernel the clusters need to draw is
   not).
4. **The failure F25b saw once** (`worker/workerWorld.test.ts`, "are drawn by their bins": no bin after 6
   frames, in a full run, not alone): establish the cause (run the file with the others it ran beside) and fix
   it or say exactly why it is the machine's.

- **Yours:** `batch/lists.rs` (the one rule) and its tests, `render-abi/src/tables.rs` (the two notes),
  `passes/scene.rs` (`region_of` only), `gpu/mod.rs` (the group cache's keep and reserve), `pipeline/manager.rs`
  and the kernels' asks in `passes/kinds/{instance_cull,pyramid}.rs`, `instance_cull/**`, the host tests F25b
  changed, `layouts.md` section 19, the fixture's README. **Not yours:** `kinds/mesh.rs`, `passes/geometry.rs`,
  `frame/worldRows.ts` (D14, which also makes R150), the clusters', the casters' and the shadow planner's files
  (D8b4), the terrain's, the templates.
- **For the laptop:** `occluded3d` as F25b's README says; say what changes in it, if anything.

## D8b4's launch (2026-12-29): what changed since its brief was written

Base: the commit titled "CM3 wave 3: F25b merged; F25c and D8b4 launched". Your cargo directory is your own
(the section above this one's rule). The GPU instance cull is on (F25b): a host test on the null device that
counts a plain mesh's direct draws gives its camera `occlusionCulling: false`. D17a adds a line to the
`CasterSource` table while you work: add yours and expect the coordinator to keep both. The cull's kind, the
pipeline manager, `batch/lists.rs` and `gpu/mod.rs` are F25c's while you work.

## D17a part 2 — a terrain's details (the strongest model; about 5 days, est.). Branch `cm3/d17a-details`

Base: the commit titled "CM3 wave 3: D17a part 1 merged; part 2's brief". Read `layouts.md` section 20 whole
(part 1 as built: you build beside it and change it only where you say) and the section on table 30.

**The goal.** The terrain plugin's details (grass cards and scattered meshes: `feature/terrain.ts`'s detail
kinds, chunks and instances) are drawn by the core: the kind of key 10 (the stub), table 30, with wind (the
sway, and its previous position for motion vectors: R138's rule, what the frame before drew), thinning by
distance and density, the distance fade, and casters where a detail kind casts. Babylon's
`terrain/detailDrawing.ts` and `detailMaterial.ts` are what it replaces; where they are wrong or unstable they
are not the reference (R107): say what the right answer is.

- **The seam is part 1's:** the vertex contract (`kind_vertex`; `previous` and `rest` are yours to hand: the
  sway moves a vertex, the hashed fade hashes the rest position, K30), `CasterSource` for the casters (R136's
  rule: a shadow map's details do not depend on the camera; say how thinning and the fade keep a kept layer
  true, R137), `Kind::draw_textures` if a detail needs textures of its own.
- **Instances:** how `TerrainDetail.instances` reach the GPU is yours to design and say first (a chunk's
  instances are written when the chunk changes, not every frame; nothing allocated in a steady frame).
- **The GPU instance cull is on** and claims `GPU_CULLED` batches of the mesh kinds: a detail drawn by your
  kind is not a batch and is untouched. If a scattered mesh would be better as a batch of the mesh kinds, say
  so before building it that way.
- **Granted in the coordinator's files:** `results.rs` (fill `Diagnostics.terrain_patches` and
  `terrain_tiles` from `Plan::drawn`, with a test: K37), `frame/cannotDraw.ts` (the `terrainDetails` row
  leaves when the details are drawn) and the tests that name it, `parts.ts` only if a second line is needed
  (say it).
- **Not yours:** the layout (a matrix and a material column for table 28 are the next revision's: K34, K35;
  say what else table 30 lacks), the templates, the mesh kinds, the cull, the clusters, the casters' planner,
  the worker.
- **The fixture:** `terrain3d` gains details (or a second fixture: one appended line in `fixtures/index.mjs`
  and the count moved), and its README says what a laptop's report must show: grass present, swaying only in
  the capture that asks for time, absent past the fade distance, its shadows on the relief.

## D14b — posed bounds, LOD levels, deforming what is drawn, the counters (the strongest model; about 3 days, est.). Branch `cm3/d14b-skin`

Base: the commit titled "CM3 wave 3: D14 part 1 merged; D14b's brief". Read `layouts.md` section 21 whole
(part 1 as built; "What is not built" is this task but for impostors and fade twins) and register rows K39,
K40, K42, K43.

1. **K40, first (correctness): posed bounds.** A skinned drawable is culled by its rest box; a pose that
   leaves it is culled while on screen. `SkinHost.setBounds` is applied: the drawable's bounds are the posed
   ones in the views, the shadow maps (the caster feed tells the planner when they change: R137) and the CPU's
   occlusion test. A test: a pose well outside the rest box, the camera on the pose and off the rest box, is
   drawn; it fails today.
2. **K42: LOD levels.** A skinned drawable's levels draw as a plain mesh's do (each level's mesh has its own
   sources and range; a level change keeps the previous position true or seeds it: say which and why).
3. **K39: deform what is drawn.** A skin no view and no shadow map draws this frame is not deformed (Unreal's
   skin cache updates what was rendered); when it is drawn again its previous is its current (R138's rule: no
   motion vector from a stale pose). Say what "drawn" is read from (the lists the frame already has; nothing
   allocated) and what a frame of 1,000 live skins with 10 on screen dispatches (a test).
4. **K43:** `Diagnostics.skinned_vertices` filled (granted: `results.rs`, that line), with a test.

- **Yours:** `skin/**`, `kinds/skin.rs`, the skin's chunks, `frame/skinDrawer.ts`, `frame/worldRows.ts` and
  `frame/meshBytes.ts` where a skinned drawable's rows are written. **Not yours:** the casters' files and the
  shadow planner (D8b4: K41's base on `CasterPlan` waits for it), the cull's files (F25c), the terrain's, the
  templates, the worker. Impostors and fade twins are step 3's.
- **For the laptop:** `skinmorph3d` and `skinned3d` as part 1's README says, plus what shows posed bounds (a
  capture whose camera sees only the posed part).

## K27 — the kernels' pure functions evaluated in tests (Opus; about 3 days, est.; tests only). Branch `cm3/k27-eval`

Base: the commit titled "CM3 wave 3: F25c merged; K27's brief". Read the survey's note on K27 (section 1,
"K27, running the clusters' WGSL in a test": way 1 is this task), register row K27, and the two tests that
already evaluate WGSL through naga's constant evaluator (`render-shader/tests/tonemap_oracle.rs`,
`geometry_outputs.rs`).

**The goal.** No test executes a kernel's WGSL: constants, struct words and compilation tie each kernel to its
CPU twin, so a wrong formula in the WGSL alone shows only on a GPU, and the cull's and the skin's kernels have
never run anywhere. After this task the **pure functions** of the kernels (straight-line arithmetic: no loop
over a buffer, no atomic, no texture read) are evaluated by naga's constant evaluator on the same inputs the
twin's tests use, and compared with the twin: the clusters' (`clusters/twin.rs`: the error and cut tests, the
bounds' projection), the instance cull's (`instance_cull/twin.rs` `hidden`: the box's growth and carry, the
projection, the level chosen, the comparison), the skin's (`skin/twin.rs`: the weights' normalising, a
position, normal and tangent blended, a morph applied), and the terrain's patch arithmetic if it has a twin.

- **One helper, many kernels:** a test helper that takes a composed kernel's text, a function's name and
  argument values, and returns what naga evaluates (the two existing tests are the model; lift what they share
  into a module under `tests/` that every such test uses: a real helper of the tests, not an export of the
  crates).
- **Tests only.** You do not edit a kernel, a twin or a chunk. Where a kernel's arithmetic is not reachable as
  a pure function (it is inline in a loop, it reads a buffer), list it in your report with the smallest change
  that would make it reachable (a function lifted out, same text): the kernel's owner makes it later. Where
  naga's evaluator cannot evaluate something (say exactly what: a builtin, a pointer argument), say so.
- **A found difference is the point:** if the WGSL and the twin disagree on an input, do not adjust the test:
  report it first, with the input and both answers.
- **Yours:** new files under `native/render/crates/render-shader/tests/` and `render-core/tests/`. Three
  agents are editing kernels now (the clusters' shadow cull, the skin's, the terrain details'): read the
  kernels as your base has them and expect the coordinator to rerun your tests on the merged result.
- No new dependency (naga is there). No GPU, no rendering.

## From D14b on: logs in a folder of the agent's own

Two agents wrote their check logs under one scratch folder and one overwrote the other's. An agent's logs go
under its own cargo directory (`/tmp/myco-target-<name>/logs/`), nowhere shared.

**And a rule for host tests (found at D14b's merge):** a table's typed-array view (`host.table(...)`) is not
held across a frame: the core's memory may grow in a frame, which detaches every view made before it (reads
give `undefined`, bitwise tests give 0). Ask for the table at each read.

## D14 part 2 — impostors and the fade twins (the strongest model; about 5 days, est.). Branch `cm3/d14-impostors`

Base: the commit titled "CM3 wave 3: D17a part 2 merged; step 3's briefs". Read the survey's "D14" section
(**Impostors** and **Fade twins**), `layouts.md` section 18 (S0i's `kinds::Impostors`, `key::IMPOSTORS`, array
textures, "The vertex contract as built") and section 21 (skinning as built, for what a skinned drawable's last
level is), and the batch stage's rules for a fading row (`batch/lists.rs` `view_row`: `twin_of`, the outgoing
level, `batch_flags::IMPOSTOR`).

**Two parts in one branch; part A committed whole before part B.**

- **A. Impostors.** An LOD group's impostor level is drawn by the core (today the last mesh level is drawn in
  its place and `cannotDraw`'s `impostors` row says so): the kind `kinds::Impostors` (key `IMPOSTORS`), the
  card, three baked views blended with parallax and dithered coverage, lit as the frame lights a surface
  (`src/engine/render/impostorShading.ts` is the shading; `babylon/impostorMaterial.ts` what it replaces; where
  that is wrong or unstable it is not the reference, R107: say what the right answer is). Its batches are
  flagged `IMPOSTOR` (a `clusters` view lists it for a clustered drawable); its shadows as the old path casts
  them (say what it does, and whether a kept layer stays true: R136, R137). The host's rows
  (`frame/impostorRows.ts`, new; the level choice in `frame/worldRows.ts`). The `impostors` row leaves the
  table. An impostor batch is not `GPU_CULLED` unless the cull's draw is right for it (say which and why).
- **B. The fade twins.** A drawable fading between two levels is in each level's fading twin batch with its own
  value (the batch stage already lists it so); a static block's fade (`cellFade`,
  `src/engine/render/hlod/selection.ts`, read by no renderer today) is written by the host and its twin batch
  made, so a block crossfades with the HLOD level that replaces it. There is no Babylon picture: the reference
  is the rule (the two coverages sum to one at every pixel through the hashed fade; the hash is of the rest
  position, K30; nothing pops at either end). Tests state it.
- **Also:** `cannotDraw`'s `morphTargets` row says meshes are drawn unmorphed; part 1 draws morphs. Remove the
  row if nothing still says it truthfully, or say what remains.
- **Yours:** `passes/kinds/impostors.rs` (the stub), new `kinds/impostor*.wgsl`, `frame/impostorRows.ts`,
  `frame/worldRows.ts` and `frame/staticBlockRows.ts` (the level choice, the twins, the fade), the batch
  stage's files only if a rule there is wrong (say it first), `frame/cannotDraw.ts`' two rows and the tests
  that name them, `parts.ts` only if a line is needed (say it). **Not yours:** the skin's files, the cull's,
  the clusters', the terrain's (an agent is in them), the templates, the layout, the worker.
- **Beside you (step 3):** S0j has the layout (revision 13), the terrain's files and `casters/**`; W12b part b
  has `worker/**` and `Results.ts`. A caster source of the impostors' own is a new file under `casters/` and
  its one registration line (say it). The layout is not yours: if the impostor is short of a column, say so
  first in your report. Say what a worker World must carry for an impostor (W12b part b reads it).
- **The fixtures:** `impostor3d` and `static3d` exist; say what a laptop's report must show for each (the
  impostor against Babylon's at the stations; the fade by its rule, since Babylon draws none).

## S0j — revision 13 and what step 2 found short (the strongest model; about 3 days, est.). Branch `cm3/s0j-rev13`

Base: the commit titled "CM3 wave 3: D17a part 2 merged; step 3's briefs". Read `layouts.md` sections 20, 21
and 23 (the terrain, skinning, the details as built, with what each says it rides in spare words) and the
register's rows K34, K35 and K41.

**The layout's revision 13, made once, here** (R95: no other task of the wave revises it):

- **Table 28, a terrain's matrix (K34).** A terrain follows its node's whole matrix (place, turn, scale), as
  the old path does (`TerrainDrawing.setMatrix`): the patches' choice and error, their bounds, the shadows'
  own choice by texel (R136), the caster feed's boxes, the normals (by the inverse transpose), and the details,
  which stand in their terrain's axes (section 23). The "turned or scaled node" warning leaves. Say what a
  scale that differs by axis does to a patch's error, and test a turned, scaled terrain against the twin.
- **Table 28, a material column (K35).** The scan of the material table goes; a terrain whose column names no
  live row is left out and counted as today.
- **Table 30, the details' own columns:** first instance, sway, density, mesh height and material count are
  named columns (today `healthy.w` and a head slot hold them); the slot's stride is said as it is (64 bytes).
  Whether the head slot stays is yours to say.
- Nothing else moves unless a section above says a row's word is borrowed; a spare word left spare stays.

**K41.** `CasterPlan` tells a kind the base a shadow pass shifts a packed record's first instance by; the skin
kind's own copies of the casters' worlds and fades go (68 bytes an instance of the capacity). A test shows a
shadow pass's bytes unchanged and the buffers gone.

**Two ports (the engine's own, not the public API).** `createDetails(name)` (`render/feature/terrain.ts`) is
told its terrain, so the drawer no longer pairs details with terrains by the order they were made;
`lodRows.groupRowOf` takes a `LodMember` (the cast in `worldRows.ts` goes: that one line is granted).

- **Yours:** `render-abi`'s tables with their generated files and pins, `terrain/**`, `passes/kinds/terrain*.rs`,
  `kinds/terrain*.wgsl`, `frame/terrain*.ts`, `casters/**` and `passes/kinds/skin.rs` for K41 only,
  `render/feature/terrain.ts` and the terrain plugin's call, `frame/lodRows.ts`, `layouts.md`' sections of
  those. **Not yours:** the impostors' files and the rest of `frame/worldRows.ts` (D14 part 2), `worker/**`
  and `Results.ts` (W12b part b: say what a worker must carry of revision 13), the cull's, the clusters'.
- **K27:** a function `render-shader/tests/kernels_terrain.rs` evaluates that you change is changed with its
  test; say in your report whether the coordinator must regenerate any twin's vectors.
- **The fixture:** `terrain3d` gains what shows the matrix (a turned, scaled terrain, or the one it has
  turned: say which); say what a laptop's report must show.

## W12b part b — a worker draws every kind; protocol 13 (Opus; about 5 days, est.). Branch `cm3/w12b-kinds`

Base: the commit titled "CM3 wave 3: D17a part 2 merged; step 3's briefs". Read part a's section above (its
rules hold: what ends each chain is written beside it), R143, and the notes below this section, which are the
task's list. **The goal:** a World drawn in a worker draws what the page path draws for everything steps 1
and 2 built, and says what the page path says.

- **Protocol 13, once (R143):** everything in "Step 3, noted ahead" (R143's owed list, Q34's answers, the
  terrain's tables and textures, the palettes and the skin's tables).
- **From D17a part 2:** the details' rows (table 30) and their one buffer of instances cross (the page's
  drawer writes them when a chunk is handed over, never in a steady frame: the worker's copy follows the same
  rule); `FrameSettings`' detail wind and pulse cross with the settings; `TableHandles(TERRAIN_DETAIL,
  instances)` is already in `workerAssets.ts`.
- **From D14b:** a skinned drawable's own mesh row (bounds only, no geometry) crosses as a row with no bytes.
- **From D8b4 and F25b (K48, K-c):** the host reads the counters by name: the clusters' shadow counters
  (`Diagnostics.reserved_kinds` words 0 and 1), `gpu_culled_instances`, `indirect_draws`, `skinned_vertices`,
  `terrain_patches`, `terrain_tiles`, each on the page path and across the worker, and the harness's report
  prints them (`tools/render-core-frame`: a line a counter, no rendering run here).
- **C5 (render features in a worker):** decide it now that the kinds exist: the drawers write rows on the
  page, so say what of a feature's sync must run where, build it, and state the rule in `pageFrame.ts`.
- **Beside you:** S0j makes the layout's revision 13 (a terrain's matrix and material column, the details'
  columns) and has the terrain's files; D14 part 2 builds impostors (rows of tables that already cross, and
  array textures; what else it needs it reports, and that is a follow-up inside protocol 13, which is not
  final until the wave merges). Tables cross by the layout, so a column added there needs nothing of you; say
  if that is not so.
- **Yours:** `worker/**`, the page crate, `Results.ts` and its tests, the harness's report lines,
  `tests/e2e/render-core-w12a.spec.ts`' list (edited, never run: no Playwright here). **Not yours:** the
  terrain's, the skin's, the impostors' files, the layout; a row writer that must write a row again when a
  handle maps is said in your report with the exact need, unless it is one line (then say it and make it).
- **For the laptop:** the lines a hand run of each fixture in a worker must and must not print
  (`terrain3d`, `skinned3d`, `skinmorph3d`, `clustershadows3d`, `occluded3d`, with part a's three).

## Step 4: R131 — an authored colour by the sRGB curve (Opus; about 3 days, est.; alone). Branch `cm3/r131-srgb`

Base: the commit titled "CM3 wave 3: step 3 merged; the GPU run's list" (the commit a laptop's comparison run
of wave 3 is taken at, so a changed picture has one cause; R131's branch is not merged until that run is back). Read ruling R131
and the survey's section 1, "R131" (the list of every power-2.2 decode found then: find them again by search,
the lines have moved, and steps 1 to 3 added kinds: the terrain's and its details' tints, the impostor's
material, anything else that decodes a hex colour).

- **One function a side.** TypeScript has it (`src/engine/core/colorSpace.ts`); Rust gets one, a pure function
  in a module of its own that the lights, the fog and the clear colour import. The two are pinned to each other
  by one table of inputs and outputs (0, the knee 0.04045 and each side of it, 0.5, 1, a negative and a value
  over 1 if either caller can pass one: say what each does).
- **Every decode of an authored colour moves in this one change**: the material rows, hair, skin and eye, the
  light rows, the fog, the clear colour, and the main light's ranking on both sides together
  (`lights/mod.rs` with `lightRows.ts`). **What stays:** the lightmap's own encoding, the AGX curve, the fog's
  factor. A decode you find that the survey did not list is said in your report.
- **Tests:** each test that pins 2.2 states the exact curve's value from the curve's definition, not from the
  function's output. One case shows the reason for the task: one hex colour gives the same linear value as a
  lit material's row, as a 1 by 1 texture's texel decoded by the GPU's rule, and as a graph's colour.
- **The harness's generators that decode by 2.2** (`terrain3d`, `vertexcolour3d`, `lightmap3d`, `instances3d`,
  `shadows/lib`, `page.test`) move with it where they stand for the core; where one stands for Babylon's
  picture it stays, and you say which is which.
- **For the no-reference table (the coordinator's, written from a laptop's run):** give the entry's text, the
  targets it holds for, and the largest difference the two curves can make in an 8-bit channel before and
  after tone mapping, so a run can tell R131's difference from a fault.
- **Yours:** the files above and their tests. **Not yours:** Babylon (it keeps its 2.2: R107), the tone map.

## K55 — rows freed and taken again: every kind draws as it did (the strongest model; about 4 days, est.). Branch `cm3/k55-reuse`

Base: the commit titled "CM3 wave 3: K55's brief". Read the register's rows K50, K55, K58 and K61, and K50's
test (`frame/worldRows.test.ts`, "bounds a renderer whose mesh took a freed mesh row") as the model of how a
test makes a row be taken again and sees its generation. **Why:** K50 lay unseen because every row in every
test and fixture is at generation 0; a word written as a row where a handle is read (or the reverse), a map
that keeps a freed handle's entry, a cache keyed by a row and not its generation, are all of one class, and a
second scene load is where a game meets them.

- **A test a kind:** build a World that draws the kind; record what the frame draws (the draws by pass, the
  drawables' bounds and visibility, the counters); free everything the way a scene unload does; build the same
  World again and show its rows were taken again (generation 1 or more, read as K50's test reads it); record
  again; the two records are equal. The kinds: plain meshes under an LOD group with a crossfade; HLOD proxies
  and static blocks; clusters (records, pages, the store); crowds; terrain with details; skinned and morphed
  meshes (palettes, the kernel's ranges); impostors; lights with shadows (cascades, a spot, a point: kept
  layers must not survive as the old World's); lightmaps; materials with textures and a values buffer; occluder
  declarations; a shader graph's registration.
- **An audit, in your report as a table:** every column or record word that names another row or an asset
  (the layout's tables): what the host writes (a row or a handle) and what each reader in the core takes it
  for. A mismatch is fixed with its failing test first.
- **The same in a worker World**, for three kinds at least (a textured material, a skinned mesh, a terrain):
  the worker keeps maps from the page's handles to its own, and a page handle freed and taken again must not
  find the old entry. **K61:** an impostor level drawn in a worker as on the page.
- **K58:** a terrain map the device lost for memory (answer 2) is sent again, on the page path and in a
  worker, as a material's texture is since Q34; what ends the chain is written beside it.
- **Yours:** tests anywhere under `src/engine/render/core/**` and `native/render/crates/*/tests/**`; a source
  file only to fix what a test of yours shows wrong, each fix its own commit after its failing test.
  **Not yours:** the colour decodes (R131 is beside you in `frame/materialRows.ts`, `frame/lightRows.ts`,
  `frame/hairSkinEye.ts`, `lights/**`, the fog, the clear colour in `passes/colour.rs`: a fix you need in one
  of those files stays away from its decode lines and is said first in your report); the layout.
- **Report:** the table; each fault found with its test's name and how you saw it fail; what you could not
  make be taken again and why.

## Wave 3's review, noted ahead (an independent reader, after step 4)

Where the tasks meet, first: the cull and the kinds that are not culled (R150); cluster shadows and kept
layers (R137) with the details' and the skin's casters; the terrain's matrix through its shadows and details;
the worker against the page for each kind. Then the register's open rows it was promised: T-o, K33, K44, K45,
K47, K51, D22's minor items. **And one test of a class (K55):** a World whose rows were all freed and taken
again (every table's rows at generation 1 or more) draws what it drew the first time, for each kind (plain
meshes, HLOD, static blocks, clusters, crowds, terrain and details, skinned meshes, impostors): K50 was of this
class and no fixture or test reuses a row.

## Wave 3's review, launched 2026-12-29 (the strongest model; a reader, not a builder). Branch `cm3/w3-review`

Base: the commit titled "CM3 wave 3: K55 merged; its records". R131 is built and held on its own branch until
a GPU run of this commit is back, so the review reads steps 1 to 3 as merged; R131's diff
(`git diff 08190503c cm3/r131-srgb`) is read too, as a change not yet merged.

**You fix nothing.** You read where the wave's tasks meet, and for each fault you can show, you commit a test
that fails because of it (named for the fault), and nothing else. A fault you can only argue from the code is
reported with the lines and the argument. The list in "Wave 3's review, noted ahead" above is where to start;
K55's row is done (read its audit in `frame/coreReuse.testSupport.ts`, do not repeat it). Beyond that list,
in the order of what a game would meet first:

1. **A frame's order and a frame's lateness.** The cull's answer is a frame late (R145, R147); the skin's
   "previous" (R138); cluster shadows' counters read back (R137); the details' previous wind; the first frame
   after a World loads, after a camera cut, after a device is replaced, after a tier change: for each kind,
   what is drawn in that frame, and is anything drawn from a buffer that was never written?
2. **Kept shadow layers** (R137) against everything that moves without a row being written: skinned casters,
   wind-bent details, cluster pages arriving, a terrain sculpted, an impostor swapping for its mesh.
3. **Limits and what is said.** Every "left out and counted" path of steps 1 to 3: is it said once, with words
   (`listShort.ts`), and does the frame after it draw what fits? Capacities at exactly the limit and one over.
4. **The worker against the page**, kind by kind: an upload that arrives a frame after the row that names it;
   a free and an upload of the same handle in one frame; a worker replaced mid-fade.
5. **Zero allocation in a steady frame** for each new per-frame path (sample one a kind where no test does).
6. **Tests that cannot fail:** pick ten of the wave's tests at random across tasks and mutate the source each
   claims to cover; report any that still pass.

- **Report (at most 700 words):** a table, most serious first: the fault, where, how it is shown (the failing
  test's name, or the lines), what a game would see, and the smallest fix you would propose. Then what you
  read and found sound, in one line a meeting point, so the next reader need not repeat it.

## The review's fix round (2026-12-29): FX31 in the core, FX32 in the host

Base for both: the commit titled "CM3 wave 3: the review's findings; the fix round's briefs". The review's
report is the register's rows K64 to K67; the rows named below say where and what. Every fix has its failing
test first (a commit of its own where it can be), and each report says how the test was seen to fail.

### FX31 — the core (the strongest model; about 4 days, est.). Branch `cm3/fx31-core`

- **K64:** a kept shadow layer is only as true as its last answered draw. First give the null device a
  readback latency a caller sets (a property of that device, in `render-null`, used through the device's own
  interface: it is the device tests run on, so this is its feature and not a hook), and show the fault with it:
  a still layer drawn while pages were wanted, its answer late or dropped, stays kept. Then the fix: a still or
  whole row whose readback was not asked, or whose answer was dropped or did not fit, forgets its layers. Say
  what ends the chain on a device that never answers.
- **K65:** a skin row freed or renewed resets the kind's slot (the frame tells stages which rows were; the kind
  must hear it). A test of a free and a new skin in one core frame: the new skin's previous is seeded.
- **K66:** `views_left_out` and `surfaces_without_bin` are said once a World for each count, with ids of their
  own; say the ids in your report (the host's words are FX32's: one line of `listShort.ts`, granted to you if
  FX32 has not taken it: say which of you wrote it).
- **K67's three in the core:** a test each (the skin's local spot and point faces marked; `hold` with another
  mesh in the row; the shadow answers' `store_at` result).
- **K63's first half:** a count of the core's live meshes, textures and buffers that a host test can read, if
  `Diagnostics` has it or a spare word the layout already names; if it needs a layout change, say so and stop
  there (R95).
- **Yours:** `render-null`, `graph/spec/run.rs`, `passes/kinds/skin.rs`, `passes/kinds/clusters_early.rs`,
  `clusters/**`, their tests. **Not yours:** the host (`src/**`) but the one line named above; the layout.

### FX32 — the host and the worker (Opus; about 4 days, est.). Branch `cm3/fx32-host`

- **K60:** a fading twin's pipeline is asked for when its batch is made, not when it first fades, for LOD
  levels' twins, an impostor card's first use and the casters' keys, as static cells' twins already are (find
  how those are warmed and use the same way). A test: the first frame of a fade draws both sides.
- **K67's one in the host:** `pageClusters.ts` `hear` and a page that was lost and never written.
- **K57:** in a worker, a cluster mesh refused late keeps its plain mesh drawn until the refusal is known (no
  frame with neither). **K56:** `frameStats`' cluster counts and their doc agree (the shadow views' counts
  added if the read-back has them, else the doc corrected). **K45:** `diagnostics().pipelinesDone` and
  `pipelinesPending` filled from what the core reports, or the two keys dropped from the core frame's record
  (say which and why). **K63's second half:** tables 21 and 30 warn "table is full" at a World's first skin or
  first details: find why (a capacity that starts at 0, or a warning that fires on growth), fix the cause, and
  take the allowance out of K55's tests.
- **T-o's first item and K33**, if time remains (the register's rows say what).
- **Yours:** `src/engine/render/core/**` but `listShort.ts`' cluster-shadow line if FX31 writes it first.
  **Not yours:** the Rust crates (a need there is said in your report), the colour decodes (R131 is held on a
  branch: `frame/materialRows.ts`, `frame/lightRows.ts`, `frame/hairSkinEye.ts`: stay off the decode lines).

## Step 3, noted ahead (W12b part b)

**R143:** part b moves the worker protocol to 13, once, and owes what part a reported: the clusters' page marks,
counters and pixel error across the worker, `pass_ran`, the textures and cluster pages still waiting in
`framed`, a refused cluster mesh drawn plain, an export class for the page module's `diagnostics`; with
`palette`, C5 and `graph3d`, `clusters3d` and `lightmap3d` added to `render-core-w12a`'s list. Part a's report
gives the lines a hand run of each in a worker must and must not print.
**From Q34:** the worker retries a mesh whose buffers the device had no memory for (`mesh_commit` 3: ask again
each frame; 4: listed in `refusedMeshes`, the page hands the bytes over again) and reads `texture_answer(tex)`
each frame (0 waiting, 1 made, 2: send every level again). Today a late refusal in a worker is named and not
drawn, but not tried again.
**From D17a part 1:** tables 28 and 29 and `FrameSettings.terrain_patch_count` cross; `texture_write`'s layer
for the two arrays; `Terrain.height`, `Terrain.splat` and the material row's `textures` are the same handles on
the page, so they map to the same handles in the worker, and a row that names a handle is written again when
the handle maps.
**From D14 part 1:** protocol 12's `palette` upload carries the joints written this frame (`joints`, and
`bytes` of 12 `f32` a joint from the header joint, into the arena at `skin_palette_ptr`, before `plan`); tables
21 and 22 and `FrameInputs.morph_weight_count` cross; a mesh's layout word crosses unchanged (its bits 24 to 31
are the mesh's morph target count) with the mesh's bytes.
