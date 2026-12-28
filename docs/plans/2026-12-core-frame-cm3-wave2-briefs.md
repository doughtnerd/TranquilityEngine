# CM3, wave 2: the briefs

Every agent of this wave reads **"What holds for every task" in
[the wave 1 briefs](2026-12-core-frame-cm3-wave1-briefs.md)** and **"What changed since wave 1's rules" in
[the step 0 briefs](2026-12-core-frame-cm3-wave2-step0-briefs.md)** (both hold, with the changes below), then its
own task here. The plan is [2026-12-core-frame-cm3.md](2026-12-core-frame-cm3.md) (rulings R93 to R127); the
build's memory is [the log](2026-12-core-frame-log.md), section "### CM3 (every object kind)".

## What changed since step 0's rules

- **Your base** is the commit titled "CM3 wave 2: the briefs"
  (`git log --all --oneline --grep "CM3 wave 2: the briefs" -1`).
- **Layout revision 12** is in (`layouts.md` §13): a material row carries `shader`, `keywords`, `features`,
  `values`, `textures`[8] with samplers; a draw carries its own shader
  (`DrawRecord::with_shader(ShaderWords::of_material(…))`); a kind answers `shaders()`; the host declares passes
  through `CoreRenderHost.passes` (`frame/hostPasses.ts`).
- **Rebuild the wasm before judging Vitest after a Rust change** (`npm run build:render`; do not commit it): a
  stale module fails host tests for no reason. Six tests "failed" that way at a merge in step 0.
- **A test that fails under load and passes alone is reported, not rerun into silence:** name the file, the case
  and the assertion's two values in your report.
- **A target marked "Babylon is not the reference" must be judged against the scene** (the harness's reference) or
  by a test of your own on the null build. Step 0 found a World with an `LODGroup` drew no sun shadow at all; the
  one fixture that held a group had its shadow targets marked not-the-reference and nothing judged them.
- **Every run has a time limit (the owner, 2026-12-26: "Can we timebox these load & smoke tests? Hours of running
  isn't sustainable or acceptable").** Your checks are the shared list, once, at the end (and the tests of the
  files you touch as you go): no repeated full runs, no loops "until it fails", no load reproduction longer than
  15 minutes in all. Wrap a long command in `timeout`; one that runs over is stopped and reported with what it
  had printed, not rerun. A test that fails under load and passes alone once is reported and left.
- **Occlusion runs in the whole core frame now** (task O1): a kind's rows are members of the occlusion stage when
  they are live, visible and outside a static block. A kind that culls on the GPU says so by its flags (`SEEN_ONLY`
  is the geometry passes' default until F25).

## The wave's shape (ruled 2026-12-26 from a read-only survey; R114 to R117 in the plan)

The survey found the six tasks cannot branch on disjoint files as the wave was drawn: the templates have no slot
markers for plugin, graph or hair code and are one task's files; no shader or plugin registry exists; a material's
values and textures 4 to 11 are bound nowhere; a draw cannot bind a texture of its own. So:

- **Step 1, in parallel:** **S0h** (the second seam) and **D8b′** (clusters: its files are its own kinds, kernels,
  `batch/**` and host rows, behind the kind hooks that exist).
- **Step 2, after S0h merges** (briefs added here then, from S0h's API): **D3′**, **D6**, **D5a**, **D8c′**, **D18′**.

---

## S0h — the second seam: slots, a registry, a material's own bindings (the strongest model; about 7 days, est.)

Branch `cm3/s0h-slots`. Without this no plugin, shader graph or hair material can put a line of shader text into
the core's frame. You are the single writer of the files named here for this step; D8b′ is told to stay out of them.

**Read:** `native/render/crates/render-shader/src/frame.rs` (the composer: `Shader`, `Plugin`, `Shaders`,
`FrameError::NoContexts`), `kind.rs` (kind hooks: **their names and signatures are frozen**: D8b′ writes chunks
against them beside you), `geometry.rs` and `colour.rs` of the same crate; `render-core/src/passes/shader_key.rs`
(its header is the contract), `passes/kinds/mod.rs` (`DrawRecord`, `Kind::shaders`, `BuiltIn`), `scene.rs`
(`VARIANT_BITS`), `gbuffer.rs`, `colour.rs`, `shadows.rs`, `local_shadows.rs`; the four templates in
`native/render/shaders/`; the engine's slot contract (`src/engine/render/feature/slots.ts`, `slotRegistry.ts`) and
where Babylon places each named point (`src/engine/render/babylon/enginePbr.ts`, `pbrInjection.ts`,
`slotInjection.ts`); `src/engine/render/core/frame/materialResolvers.ts`, `materialRows.ts`,
`CoreRenderHost.ts` (`slots`, a stub that warns `shaderSlots`); `docs/design/0827-render-core/api-and-models.md`
§3.3 and §6.7, `layouts.md` §12 and §13.

**Build, in this order (each a commit that compiles and passes):**

1. **The templates take slot code.** `geometry.wgsl`, `caster.wgsl`, `local_caster.wgsl` and `colour.wgsl` include
   the composer's contexts and carry **every slot of the engine's slot contract** at the point with the same
   meaning as on the Babylon path (the contract is the engine's, not Babylon's: where Babylon's placement is a
   quirk of its PBR template, place the slot where its documented meaning says and note it). A table in
   `layouts.md` (a new subsection, "Slots as placed") lists each slot, the templates that have it, and what is in
   scope there (the names a contribution may read and write). A lighting slot whose point does not exist until CM4
   (irradiance, the light loop's hooks) is in the table as "CM4 (D5b)" and is refused **by name** if a
   contribution targets it today, never dropped silently. The casters have the vertex and alpha slots R100 needs.
   **With no contribution, each template's meaning is unchanged**: say which goldens' text changes and that no
   golden's behaviour does.
2. **A material's own block and textures are bound.** Group 1 gains `Material.values` and texture slots 4 to 11
   with their samplers (revision 12's columns), in all four passes, on the device and the null device, within
   WebGPU's default limits a stage (state the counts a stage against 16 sampled textures and 16 samplers; a
   template keeps what is left as its own). A material that names none binds the defaults. A slot named and
   not resolved is a named refusal, counted.
3. **The variant bits a wave needs are reserved once:** the object-space normal map, UV2, the tangent stream,
   hashed alpha, and what you find D5a's casters and D18′'s models need from the design; `scene.rs`'s assert and
   the key's shifts (`KEY_MIRRORED`, `KEY_FILL`, `KEY_NO_DEPTH`) moved once. The `#ifdef`s' bodies are D3′'s:
   reserve, do not fill. Say which goldens and whether the pinned draw log move, and exactly why.
4. **A registry on the Rust side.** A registry kind (`passes/kinds/registry.rs`, first in `BuiltIn`) that owns
   registered shaders (`frame::Shader`), plugins (`frame::Plugin`) and feature bits (append-only, by name), and
   answers `shaders()`. Exports to register a shader and a plugin from a word record in the pass record's manner
   (id, name, model, keywords, the code entries: slot, models, text) and to ask a feature's bit; each listed in
   `render-abi/src/exports.rs`, `layouts.md` §6 and `native/render/tests/smoke.test.mjs`'s list. A registration is
   kept across device loss; a full table, an unknown slot, a slot not in scope for its template and text that
   does not compose are refusals with the name, counted, and the null device refuses what a GPU build would. If a
   record must join the layout crate, that is revision 13: say so first in your report and why revision 12's
   audit missed it.
5. **A draw's own textures.** `DrawRecord::with_textures(…)`: up to a stated number of textures a draw (a batch's
   lightmap atlas, a crowd's impostor atlas, a cluster's page textures if it has any), bound where the four groups
   leave room (group 3 is the lighting's, group 2 holds the instances and a kind's data at 8 to 11: decide and say
   why), a record a texture short left out as R111a's buffers are.
6. **The two crowd kinds' stubs.** `CROWD_ANIMATED` (13) and `CROWD_CARDS` (14) get stub files and their lines in
   `kinds/mod.rs` and `tests/kinds_table.rs`, as S0c's stubs are, so D8c′ edits no shared file.
7. **The host.** A new `frame/shaderRegistry.ts`: `registerShader`, `registerPlugin` (with its feature's name),
   `featureBit`, and the one converter from the engine's `SlotContribution` to the record; `CoreRenderHost.slots`
   made real over it (the `shaderSlots` cannot-draw row stays: D5a removes it when plugin text is proven);
   **an additive hook in `materialResolvers.ts`** (`registerMaterialFeatures({ claims, features })`: features and
   keywords laid over a material another resolver claimed, since today only the first claimant speaks);
   `CoreMemory.ts`'s call types; a World drawn in a worker refuses by name until W12b.

**Proof (each failing on the base), on the null build through the interfaces callers use:** a registered shader
with a `fragment.alpha` contribution, a values block and a texture in slot 5 draws through a material row in all
four passes (its key, the composed module's text holding the contribution, the bindings present); a plugin's
feature laid over a material another resolver claimed changes that draw's key and text and no other draw's; a
draw with a texture of its own binds it; a contribution to a CM4 slot is refused by name; device loss then
restore draws the same. Leave one test **failing by design, skipped with the task's name** only if a part must
wait for D3′; otherwise none.

**Files you own this step:** the four templates; `render-shader/**`; `passes/shader_key.rs`, `scene.rs`,
`gbuffer.rs`, `colour.rs`, `shadows.rs`, `local_shadows.rs`, `caster_draws.rs`, `passes/mod.rs` (the register
exports' side), `passes/kinds/mod.rs`, `kinds/registry.rs`, `kinds/mesh.rs`, the two crowd stubs,
`tests/kinds_table.rs`; `render-wasm`'s exports; `render-abi/src/exports.rs` (and the layout crate only for a
revision you announce); `layouts.md`; `smoke.test.mjs`'s list; on the host `frame/shaderRegistry.ts`,
`CoreRenderHost.ts`, `materialResolvers.ts`, `materialRows.ts`, `CoreMemory.ts`. **Not yours (D8b′'s):**
`kinds/clusters_early.rs`, `clusters_late.rs`, `cluster_shadow_cull.rs`, `pyramid.rs`, `batch/**`,
`native/render/shaders/kinds/cluster*`, `frame/viewRows.ts`, `frame/worldRows.ts`, `frame/clusterRows.ts`,
`tools/render-core-frame/kinds/clusters3d.mjs`. Also not: `worker/**`, `render-plan/src/shadows/**`, the Babylon
backend, `src/engine/index.ts`.

**Checks:** the shared list (cargo workspace and null-device, `build:render` and `--check`, the node tests, tsc,
Vitest core and the three guards). No browser. No browser case (no public path changes until D5a and D6). Say what
the coordinator's GPU run must read: every fixture's report unchanged ("no problem"), since no contribution is
registered by the engine yet.

**Report (under 400 words), naming your branch:** the slot table's summary (how many slots a template, which are
CM4's), the binding counts a stage, the bits reserved and what moved, the exports and whether a revision, where a
draw's textures bind and why, the host port's signatures as built (D3′, D6, D5a, D8c′ and D18′ are briefed from
them), fails-before lines, counts, goldens changed and why, human-days (est.).

---

## D8b′ — clusters in the core frame (the strongest model; about 9 days, est.)

Branch `cm3/d8b-clusters`. The engine's clustered meshes (cluster hierarchies culled and drawn on the GPU, ADR 0786
and the records it cites) drawn by the core: culled, drawn into the geometry pass, casting into the shadow maps,
lit in the colour pass, streamed within a memory budget.

**What it must equal or better:** `src/engine/render/babylon/clusterDraws.ts` (bins, the two-phase occlusion),
`clusterShadows.ts` (cascade bins, still and moving), `clusterVertexPull.ts`, and `src/engine/render/clusters/`
(`culling.ts`, `kernels/{instances,bvh,clusters,binning,marks,queues,shared}.ts`, `layout.ts`, `pool.ts`,
`streaming.ts`, `tables.ts`, `depthDraw.ts`, `counters.ts`): about 6,400 lines of TypeScript and WGSL on raw
WebGPU. The kernels' WGSL is a port; the bookkeeping moves into the core. **Where the Babylon path is wrong or
unstable the core is built correct (R107)**, by Unreal's Nanite where a technique is in doubt (cite a source you
read, or "(from memory, not re-read)"), and the difference is a named "not the reference" entry proposed in your
report, never tuned towards Babylon's picture.

**What exists:** stubs `passes/kinds/clusters_early.rs`, `clusters_late.rs`, `cluster_shadow_cull.rs`,
`pyramid.rs` (keys and passes named in `graph/names.rs` and `pipeline/keys.rs`: do not renumber); tables 24 and
25 (cluster models and pages: the core writes back wanted and drawn); `batch/lists.rs` and
`casters/cascades.rs` already leave `CLUSTERED` rows out under `pass_flags::CLUSTERS`; nothing sets `CLUSTERS`
and no host writer exists; D8a's pass-spec runner and S0b's compute passes, indirect draws, buffer copies and
readbacks; `Diagnostics.readbacks_dropped` and `dispatches_refused`; the draw log's `INDIRECT` flag.

**Rulings that bind you:** R96 (a kind hands the passes draw records; if a pass file needs an edit for clusters,
stop and report it: the seam is wrong, not your task); R111a (a kind's data at group 2 bindings 8 to 11, four
storage buffers a stage at most as the template's own); R112 (a kind's passes do not grow with the views: loop
the views inside one pass); R113 and R113a (a shadow pass whose layer may be kept tests the layer's box alone and
drops small casters by the layer's rule; the camera's sides cull only a layer drawn and used in that frame);
R104 (the lit draws are yours: the colour pass tests depth Equal against the geometry pass);
**R114 (new): the depth pyramid's first builder is you.** The late pass needs the pyramid of the depth the early
pass drew. Fill `kinds/pyramid.rs` with exactly that (one dispatch a view inside one pass, R112; the reduction
conservative: the farthest depth of the four, and of an odd edge's extra texels); F25 (wave 3) reads it for
instances and may extend it, so write its header as a contract: sizes, formats, the mip rule, when in the frame
it is valid.

**Build:** the host's rows (`frame/clusterRows.ts`: models, pages, instances; wired by the lines you need in
`worldRows.ts` and `viewRows.ts`, both yours this step); the instance, hierarchy and cluster culls; binning and
indirect draws; the early pass, the pyramid, the late pass; cluster shadows in the sun's cascades and plain map
and **in every local light's map a cluster is in** (state what the Babylon path does there; the core casts them:
a caster in a map's volume is in the map, R107); the lit draws; streaming and the pool budget's GPU side (tier
`clusterMemory`): wanted pages asked a frame late through readbacks, a page not resident drawn by its parent
(never a hole), a dropped readback counted; device loss then restore with every page resident again or streamed
again, no stale handle. CPU-side loops in Rust take the SIMD path where there is one (the owner's rule; a scalar
arm only as a measured comparison). No quality is traded for speed: the error threshold, the level chosen and the
picture are the engine's, as today.

**Proof.** The null device runs no compute, so:
- **the logic of each kernel has a Rust twin under test** (`render-plan` or a module of your own, pure functions:
  the hierarchy cut for an error threshold, the cull tests, the bins) with the WGSL written from it line for
  line, and a test that the WGSL compiles (naga) and names the same constants (the layout crate's);
- **on the null build through the host's interface:** a World with the `clusters3d` fixture's content declares
  the passes in the frame's order, dispatches and draws indirect with the counts the twin predicts, casts into
  each shadow layer the twin says, asks for the pages the twin wants, and draws nothing for a hidden instance;
  steady frames allocate nothing; device loss then restore draws the same;
- each failing on the base; goldens and the pinned draw log unchanged unless you say which and why.

Write the browser case `tests/e2e/render-core-d8b.spec.ts` (unrun; the rules for cases in the step 0 briefs): the
fixture drawn by the core against the Babylon control by shares and before/after (hide a clustered object: its
pixels and its sun shadow go), draw and dispatch counts recorded, nothing said on the page; and the fixture's
station `tools/render-core-frame/kinds/clusters3d.mjs` so the harness judges cluster depth and shadow layers
(against the scene where a target is not Babylon's to judge). Say exactly what the coordinator's GPU run must
read. The `clusters` cannot-draw row is removed by the coordinator at your merge: name the lines.

**Files you own this step:** `passes/kinds/clusters_early.rs`, `clusters_late.rs`, `cluster_shadow_cull.rs`,
`pyramid.rs`; new files under `native/render/shaders/kinds/` for your kernels and chunks; `batch/**`; new modules
of your own in `render-plan` or `render-core` for the twins and the streaming; `frame/clusterRows.ts`,
`frame/viewRows.ts`, `frame/worldRows.ts`; `tools/render-core-frame/kinds/clusters3d.mjs`; your tests.
**Not yours (S0h is editing them now):** the four templates, `render-shader/**` (kind hooks' names and signatures
are frozen: write chunks against them), `passes/kinds/mod.rs`, `shader_key.rs`, `scene.rs`, `gbuffer.rs`,
`colour.rs`, `shadows.rs`, `local_shadows.rs`, `caster_draws.rs`, `passes/mod.rs`, `render-wasm`'s exports, the
layout crate, `layouts.md`, `CoreRenderHost.ts`, `materialResolvers.ts`, `materialRows.ts`, `CoreMemory.ts`. Also
not: `worker/**` (cluster pages in a worker are W12b's: refuse by name), `occlusion/**`, `casters/**` (if a
cluster needs a line there, put the exact edit in your report), `render-plan/src/shadows/**`, the Babylon
backend, `src/engine/index.ts`, `cannotDraw.ts`, `parts.ts`, `hooks.ts` (the coordinator adds your part's line at
merge: give it in your report). **If revision 12 is short for clusters, say what is missing first in your report**
(R95); do not edit the layout crate.

**You may split leaves** to cheaper agents only on whole files of your own with a quoted spec (a kernel's port
from its Babylon-side file to your twin's signatures is a good leaf; the streaming and the late pass are not).

**Checks:** the shared list; no browser. Delete `native/render/target` when done.

**Report (under 400 words), naming your branch:** what is built by part, what the Babylon path does that the core
does differently and why (each a proposed "not the reference" entry), the pyramid's contract in three lines, the
passes and their order in the frame, fails-before lines, counts, what the GPU run must read, lines needed in
files not yours, what is left for W12b and F25, human-days (est.).

---

## Step 2 (ruled 2026-12-26 from a second read-only survey; R119 to R127 in the plan)

**Six tasks, launched together: D3′, D5a, D6, D18′, D8c′, D8b″.** The survey they were cut from is
[2026-12-core-frame-cm3-wave2-step2-survey.md](2026-12-core-frame-cm3-wave2-step2-survey.md): every agent reads
section 0 (what S0h gives), its own section of 1, and sections 2 (hotspots) and 5 (cut). Its `file:line` citations
are a guide: check each before relying on it (two were wrong and are corrected in the file's head).

### What holds for all six

- **Your base** is the commit titled "CM3 wave 2, step 2: the briefs"
  (`git log --all --oneline --grep "CM3 wave 2, step 2: the briefs" -1`).
- **S0h's API is the seam** (`docs/design/0827-render-core/layouts.md`: "Slots as placed", the registry's record,
  §6; `frame/shaderRegistry.ts`; `frame/materialResolvers.ts`). No task renames a kind hook, a slot, a registry
  export or a host port method. A task that finds the seam short says so in the first line of its report and
  builds the rest (D8b′ did; that is the model).
- **D3′ lands a contract first (its part A), and three tasks read it** (D5a's lightmap inputs, D6's varyings and
  view values, D18′'s tangent). Its names are frozen here, so those tasks write against them from the start:
  - `VertexCtx.uv2: vec2f`, `VertexCtx.tangent: vec4f` (xyz the mesh's tangent in object space, w its handedness),
    `SurfaceCtx.uv2: vec2f`, `SurfaceCtx.tangent: vec4f` (xyz in world space). Without the stream: `uv2 = uv`,
    `tangent = vec4f(0)`.
  - **A shader's or plugin's own varyings:** `VertexCtx.own0`, `VertexCtx.own1` (`vec4f`, written by code at
    `vertex.end` or before), read as `SurfaceCtx.own0`, `SurfaceCtx.own1` from `fragment.begin` on (R119).
  - `view.time: f32` (seconds, the frame's) and `view.size: vec2f` (the view's target, pixels) in every
    template's `View` (R120). `view.dither` is declared whenever `FADE` or `ALPHA_HASHED` is.
  - `VertexCtx.inst_st: vec4f` (the instance's lightmap scale xy and offset zw, R121).
  **Until part A is merged those names do not compose.** Build everything that does not need them first. When
  you reach the part that does: `git fetch` nothing; run `git merge claude/zen-neumann-0c5df7` in your worktree
  and look for `own0` in `native/render/crates/render-shader/src/context.rs`. If it is not there yet, finish and
  commit what you have, and hand back with "waiting on D3′ part A" as your first line and the exact list of what
  is left: the coordinator continues you when it lands. Do not write the fields yourself.
- **`frame/parts.ts`, `frame/cannotDraw.ts`, `tools/render-core-frame/notReference.mjs` and `passes/mod.rs` stay
  the coordinator's** (R96), but for a line this file grants by name. Put the line you need in your report; your
  host-level test fills the slot itself, as `parts.ts`'s header says.
- **Hotspots and their one writer** (section 2 of the survey, as ruled):
  - the four templates, `render-shader/src/{geometry,context,placed,slots}.rs`, `kinds/mesh.rs`,
    `frame/worldScan.ts`, `frame/hlodRows.ts`: **D3′**. Granted in them: to **D5a**, `kinds/mesh.rs`'s
    `caster_range` whole and one `.with_textures(…)` line in `view_range`; to **D8c′**, the `"crowds"` key and its
    scan block in `worldScan.ts`.
  - `kinds/registry.rs`, `render-shader/src/frame.rs`, `frame/shaderRegistry.ts`, `frame/materialResolvers.ts`,
    `frame/materialRows.ts`: **D5a**.
  - `frame/worldRows.ts`, `frame/viewRows.ts`, `passes/gbuffer.rs`, `render-wasm/src/lib.rs`,
    `render-abi/src/exports.rs`, `native/render/tests/smoke.test.mjs`, `CoreMemory.ts`, and in `kinds/mod.rs`
    one new hook or flag for late records (no existing signature changes): **D8b″**. Granted in `worldRows.ts`:
    to **D8c′**, constructing its row writer and calling it (beside `HlodRows` and `StaticBlockRows`); to
    **D5a**, constructing `LightmapRows` and the per-renderer lightmap write.
  - `render-core/src/lib.rs`: one `pub mod` line a task that adds a module (D8c′).
  - `tools/render-core-frame/fixtures/index.mjs`: one line a new fixture, appended.
  - `layouts.md`: each task appends its own new subsection at the end of §15 (or a new §16…), and edits no
    other task's text; §6's export list is D8b″'s.
  A second writer of a shared file merges the integration branch before its final report and resolves there.
- **Fixtures.** A new fixture is a folder under `tools/render-core-frame/fixtures/` with its `.mjs` generator and
  `.test.mjs`, made from what the milestone draws (no studio light, no post). You cannot run it on a GPU: the
  coordinator does. Say in your report what its report should show.
- **Checks, once, at the end** (the time limits above hold): `cargo test --workspace --no-fail-fast --locked`
  under `timeout 900` (sum the `test result` lines and grep for `^error`), the null-device tests,
  `npm run build:render` (not committed) then your Vitest files and the guards, `tsc`, `node
  native/render/build.mjs --check`. No Playwright, no browser. Delete `native/render/target` before your report.
- **Babylon is not edited** (the owner, 2026-12-26). One exception, D6's, is named in its section.
- **Report** as wave 1's briefs say, at most 450 words, the seam's gaps first.

### Step 2 relaunched in a cloud session (2026-12-27): what changed, for all six

The owner's computer went down with the six tasks running; only D3′ part A was merged. The tasks start again from
their briefs below, in a Linux cloud container. **Where this section and an older rule disagree, this section wins.**

- **Your base** is the commit titled "CM3 wave 2, step 2: relaunched in the cloud"
  (`git log --all --oneline --grep "step 2: relaunched in the cloud" -1`); if HEAD is not it or a descendant,
  `git checkout -b <your branch> <that sha>`, else `git checkout -b <your branch>`. Branch names:
  `cm3/d3-part-b`, `cm3/d5a-plugins`, `cm3/d6-graph`, `cm3/d18-hair-skin-eye`, `cm3/d8c-crowds`,
  `cm3/d8b2-clusters`.
- **D3′ part A is merged**: `uv2`, `tangent`, `own0`, `own1`, `inst_st`, `view.time`, `view.size` compose now.
  Nobody waits on it; D3′ does part B only. **Part A's finding binds D5a, D6 and D18′:** the casters have no
  `view` and no `inst_st` (group 0 there is the light's record), so a shadow cannot follow a time-animated
  displacement; D6 reports the smallest change that would give the casters a time, and builds none of it.
- **The integration branch here is `claude/quirky-bell-s3hug7`** wherever a brief says
  `claude/zen-neumann-0c5df7` (a second writer of a shared file runs `git merge claude/quirky-bell-s3hug7`).
- **The machine:** Linux, Node and cargo on `PATH` (drop the Windows `PATH` prefix the older rules give), **4 cores
  and 15 GB shared by every agent**. So:
  - **One cargo build directory for every agent** (a debug build of the workspace is 9 GB; six would fill the
    disk). Before any cargo command, and before `npm run build:render` and `node native/render/build.mjs`:
    `export CARGO_TARGET_DIR=/tmp/myco-target CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
    CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=2`. The dependencies are built there already; your worktree's own crates
    build beside the other agents' (cargo keys them by path). Cargo locks the directory while it builds, so a
    command may print "Blocking waiting for file lock" for some minutes: give cargo calls a 10-minute limit and
    wait, do not kill it. **Never delete or clean `/tmp/myco-target`** (the older rule "delete
    `native/render/target`" has nothing to delete; do not create that folder).
  - While working: `cargo test -p <crate>` for the crate you touch, and single Vitest files. Nothing wider.
  - **Every `npm run build:render`, and the end-of-task checks, run one agent at a time** under the shared lock:
    `flock -w 3600 /tmp/myco-heavy.lock timeout 1800 <command>` for `npm run build:render` (always: two builds at
    once in the shared directory would hand one agent the other's module), `cargo test --workspace --no-fail-fast
    --locked`, `cargo test -p render-wasm --features null-device --locked`, `npx tsc --noEmit` (with
    `NODE_OPTIONS=--max-old-space-size=6144`) and `npx vitest run src/engine/render/core`. A command that runs
    over its `timeout` is reported with what it printed, not rerun. A command killed for memory (exit 137) waits
    two minutes and runs once more.
  - `npm ci` once in your worktree, as before.
- **No GPU and no browser in this session** (the owner's rule for cloud sessions): nobody here runs a fixture, a
  capture, a bake or Playwright, the coordinator included. The owner runs a sheet on a laptop with a GPU. So the
  part of your report that says what the GPU run must show is **the exact command lines and the line or figure
  each must print**, ready to paste; "built, unseen" stands for every draw until that sheet comes back.
- **A fixture with baked or binary inputs** (an impostor bake, a lightmap, a crowd bake) is made by its generator
  in Node without a renderer, or it is not made here: say so first if yours cannot be.
- Never push; the coordinator pushes the integration branch.

### D3′ — the contract, then vertex colours' proof, the reserved variants, hashed cutout (Opus; about 6, est.)

**Part A, the contract (hand back when it is committed and checked; the coordinator merges it and continues
you for part B).** In the templates and `render-shader`:
1. **Varyings (R119):** `uv2` at location 9 under `UV2`, the tangent at 10 under `TANGENT`, a shader's own two
   `vec4f` at 11 and 12, declared only when the composed code of the draw's shader or plugins uses them (how the
   composer knows is yours: say it in `layouts.md`), a kind's from 13. Move the kind contract's comment
   (`geometry.wgsl`, `render-shader/src/kind.rs`) from "from 9 on" to "from 13 on"; no kind uses one today.
2. **Vertex inputs** at locations 4 (tangent) and 5 (uv2) under their bits, in the geometry template and, under
   the casters' `ATTRIBUTES` bit, in both caster templates (a caster whose material moves the shadow or cuts by a
   texture on another set needs every stream, R100; D5a sets the bit).
3. **The contexts' fields** as frozen above (`uv2`, `tangent`, `own0`, `own1`, `inst_st`) in `context.rs`,
   `placed.rs` and the templates' context code, each with a default that leaves every existing golden's
   *behaviour* unchanged (a digest that moves is compared before and after, as S0h did).
4. **View values (R120):** `time` and `size` in the view record's spare bytes and every template's `View`,
   written by the core from the frame's settings and the view's target (the one call site outside your files,
   in `passes/scene.rs`, is granted). `view.dither` under `ALPHA_HASHED` as well as `FADE`.
5. **The instance's lightmap rectangle (R121):** `inst_st` into the shader's instance record's two spare words
   (34 and 35) as 16-bit fixed point, decoded into `VertexCtx.inst_st`; the scene's writer (`write_instance` and
   its call in `passes/scene.rs`, granted) and the casters' record writer. State the encoding and its worst
   error in texels of a 4,096 atlas in `layouts.md`; CM4's decode task measures it against full floats.
Part A changes no picture: every fixture's report must read as before (the coordinator checks). Report the
exact names and where each is declared.

**Part B.**
- **Vertex colours** already draw (the survey, D3′): prove it with a host-level test from a real World on the
  null build and a new fixture `vertexcolour3d` (a mesh with COLOR_0 and a material that uses it, tangents with a
  tangent-space normal map, a second UV set, a cutout), remove the `vertexColours` key, its scan and its stale
  comment from `worldScan.ts`, and give the coordinator the `cannotDraw.ts` row to drop.
- **The reserved variants filled** (bits 11 to 14, `geometry.rs` `ALL_BITS` and their canonical form; set in
  `kinds/mesh.rs` `view_range` from the mesh's streams and the material's flags): the mesh's own tangent frame
  under `TANGENT` in place of the derivative frame; **object-space normal maps** under
  `NORMAL_MAP_OBJECT_SPACE` (the flag is in revision 12, `render-abi/src/tables.rs`,
  `surface_flags::NORMAL_MAP_OBJECT_SPACE`: no tangent frame, the object's normal matrix), and with it the HLOD
  proxy's atlas bound (`frame/hlodRows.ts`: `withoutNormalAtlas` goes; D24b withheld it for this).
- **Hashed cutout** (`ALPHA_HASHED` in the scene passes, `HASHED` in both casters): Wyman and McGuire's hashed
  alpha as Unreal's and Godot's use it (stable under motion: the hash of object-space position scaled by the
  screen-space derivative; state your source), salted by `view.dither`, **bit-identical in the geometry and
  colour passes** (the colour pass tests depth `Equal`: a pixel the two disagree on is a hole). Babylon draws
  hashed only under TAA, which the core has not until CM6: there is no Babylon control, so it is judged by a
  unit oracle of the hash and against the scene (R107).
- Acceptance covers the mesh kinds (R104): plain, instanced, static block, HLOD proxy.

**Not yours:** the registry and the composer's frame (`frame.rs`: D5a), `gbuffer.rs` (D8b″), any kind file but
`mesh.rs`, `materialRows.ts` (if the HLOD proxy's flag cannot be written from `hlodRows.ts`, report the one line).

### D5a — a plugin's own block and textures, plugin shaders, the lightmap's inputs (Opus; about 7, est.)

The survey found every Babylon plugin a CM3 core could draw declares uniforms or textures, which S0h's registry
refuses. So, in order:
1. **A plugin's own values and textures (R122).** A registered plugin declares its uniforms and textures; the
   registry gives it a byte range of the material's own block after the shader's (its offset and size in the
   plugin's record; the composer emits its struct at that offset) and own texture slots among 4 to 9;
   `registerMaterialFeatures` grows an optional `write(source, out)` that fills the plugin's range and takes its
   slots; `materialRows.ts` owns the block's one allocation when a resolver and layers both write. No new
   binding (the block is binding 9; the slots exist). `contributionCode` stops refusing `uniforms` and
   `textures` for a plugin; `{before}` text and view values beyond `view.time` and `view.size` stay refused by
   name. Files: `kinds/registry.rs`, `render-shader/src/frame.rs`, `frame/shaderRegistry.ts`,
   `frame/materialResolvers.ts`, `frame/materialRows.ts`. If the registry's record must change, version it in
   word 0 as S0h did and say so first.
2. **Plugins ported** as `registerPlugin` contributions under `src/engine/render/core/plugins/` (new), from the
   catalogue in the survey: those whose slots are placed and whose owner is not a later task (the survey's
   "CM3 verdict" column; decals, particles, sprites, terrain details, fog, planar, refraction and every lighting
   slot are cut, section 5). If none remains but a stand-in, port the nearest real one that exercises a uniform
   and a texture at a placed slot and say which, and prove the mechanism with it on a new fixture; the
   `shaderSlots` row goes only with that proof.
3. **R100's casters:** `kinds/mesh.rs` `caster_range` (granted whole): a material whose shader or plugin moves
   the vertex or cuts by its own code casts through its own code (`ATTRIBUTES`; D3′ part A gives the casters
   their streams). Blended casters stay CM5.
4. **The lightmap's inputs (needs D3′ part A):** new `frame/lightmapRows.ts` (table 31's rows: the atlas and the
   directional atlas), `Batch.lightmap`, the batch flag and each renderer's rectangle from
   `render/lightmaps/worldLightmaps.ts` (granted lines in `worldRows.ts`), the two atlases bound as the draw's
   own textures (one `.with_textures` line in `mesh.rs` `view_range`), `uv2` and `inst_st` carried to the
   fragment through the contexts. **The decode is a lighting slot: CM4.** The `lightmaps` row stays (R99); a
   fixture `lightmap3d` proves the binding and the carried coordinates, not light.

### D6 — the shader graph on the core (Opus; about 6, est.)

- **What:** a graph material resolved on the core path: new `frame/graphShaders.ts` (a `MaterialResolver` that
  claims `kind === "graph"`), compiling with the engine's compiler (`render/shaderGraph/compile.ts`) against a
  **core builtin table** (new, beside `render/shaderGraph/wgsl.ts`: the contexts' names for the graph's inputs),
  registered with `registerShader` under an id keyed by the compiled graph's content, its properties packed into
  the row's values block, its textures taken at own slots 4 to 9.
- **All twelve targets compile** (lit, unlit, physical, hair, skin, eye, subsurface, decal, sprite-lit,
  sprite-unlit, sprite-custom-lit, fog; R115 as corrected): a golden of each target's registered code or its
  named refusal (a slot refused until CM4 or "the layer's task" is the expected result for the lighting halves
  and the physical layers; fog is KSL: refused by name until D12b). **Only the lit target captures** (new
  fixture `graph3d`: a lit graph with a property, a texture and a vertex displacement).
- **Vertex displacement** is flattened into the slot's text in your own code (`{before}` stays refused).
  **The graph's varyings** (object-space position and normal) ride `own0` and `own1`, **time and resolution**
  are `view.time` and `view.size` (D3′ part A). **Main-light nodes are refused by name until CM4** (R120).
- **No unregister (R123):** ids are keyed by content, so a graph compiled twice takes one id; an editor session
  that recompiles past the cap is CM8's.
- **The one Babylon edit allowed:** a pure function both backends need (the slot placement in
  `babylon/graphMaterial.ts`) may move into `render/shaderGraph/`, imported back by the Babylon file, if
  Babylon's tests pass unchanged. Otherwise nothing under `render/babylon/` changes.
- **Not yours:** the registry, `materialRows.ts`, `materialResolvers.ts` (D5a), the templates (D3′).

### D18′ — hair, skin and eye: the geometry halves (Opus; about 4, est.)

- **Ruled (R124): the hair depth prepass has nothing left to do in a core frame.** The geometry pass lays every
  cutout draw's depth and the colour pass shades each pixel once under `Equal`: that is what Babylon's prepass is
  for. `kinds/hair_prepass.rs` stays a stub with no pass; do not touch it. Babylon tests less-or-equal after its
  prepass; the core's `Equal` is the note for the comparison, written in your report.
- **What:** new `frame/hairSkinEye.ts`: the resolver for the hair, skin and eye shading models
  (`materialRows.ts` says "D18′'s resolver fills them": `shading_model`, `shading_params`), registering each
  model's **geometry half** with `registerShader` (WGSL as TS string modules beside it) from Babylon's
  `hairMaterial.ts`, `skinMaterial.ts`, `eyeMaterial.ts`: hair's cut (hashed where the material says so, through
  D3′'s variant, salted by `view.dither`) and strand tangent (the flow map, or `SurfaceCtx.tangent`); skin's
  specular map, F0 and curvature; the eye's iris refraction of the UV, mask, limbal ring and albedo from its two
  maps. The outputs are the five existing targets; the colour pass reads the model from the row.
- **Every lighting lobe, skin's profile target and the cornea's coat are CM4** (the survey, section 5): their
  slots are refused by name and your golden expects the refusal. The `hair/skin/eye` cannot-draw row is split or
  kept by the coordinator from your report.
- New fixture `hairskineye3d` (hair cards with a flow map and tangents, a skin material, an eye). The tangent
  needs D3′ part A.
- **Not yours:** the templates, `mesh.rs` (D3′), the registry and `materialRows.ts` (D5a).

### D8c′ — crowds: three tiers, their cull and their shadows (Opus; about 9, est.)

- **What:** the crowd kinds filled: `kinds/crowds.rs`, `crowd_shadow_cull.rs`, `crowd_animated.rs`,
  `crowd_cards.rs` (only these in `passes/`), chunks under `native/render/shaders/kinds/crowd*.wgsl`, a twin and
  plan under a new `render-core/src/crowds/` (as `clusters/` is laid out: layout, twin, plan, kernels), host rows
  in a new `frame/crowdRows.ts` (archetypes, each frame's agents from `render/crowds/frames.ts`, the bakes), and
  its granted lines in `worldRows.ts` and `worldScan.ts`. Behaviour from `babylon/crowdDraws.ts`,
  `crowdVertexPull.ts` and `render/crowds/**`.
- **Tiers** (`render/crowds/rules.ts`): 0 to 2 skinned from the crowd's own palettes (its baked clips and bones;
  **not** the general skinning of D14: nothing here waits on wave 3), 3 vertex-animated (the bake is a storage
  buffer, not a texture), 4 impostor cards (alpha-tested at 0.5).
- **Ruled (R125): the bakes ride host buffers.** `CrowdArchetype.clips` holds a host buffer's handle
  (`coreBuffers(host)`; the core looks it up as it does a material's block); the cards' atlas is the impostor
  material's own texture, taken by its resolver. No new export, no new column. If host buffers cannot carry it
  (their count or size), say so first.
- **Ruled (R126): an indirect draw's per-draw word** is carried the way the clusters do it
  (`shaders/kinds/clusters_pull.wgsl`: `first_vertex` in steps over an empty vertex buffer), with your own
  constant. Its replacement by `first_instance` for both kinds is a wave 4 item.
- **Shadows for every tier.** Babylon casts only the skinned tier: the animated and card tiers' shadows are
  judged against the scene (R107 item 3); write the not-the-reference entry's text in your report.
- **Fixture:** `crowds3d` gains agents on tiers 2 and 3 (its generator and README are yours; the station
  `tools/render-core-frame/kinds/crowds3d.mjs` too). A browser case `tests/e2e/render-core-d8c.spec.ts`, written
  and not run.
- **Not yours:** `kinds/mod.rs`, `gbuffer.rs` (D8b″), `kinds/skin.rs` (D14), the templates (D3′).

### D8b″ — clusters, the second half (the strongest model; about 10, est.)

Read R118 and D8b′'s section above, then the headers D8b′ left in `clusters_early.rs`, `clusters_late.rs`,
`cluster_shadow_cull.rs`, `pyramid.rs` and `frame/clusterRows.ts`: they say what is built and what each stub
lacks. In order:
1. **(A) The bytes' route:** new `render-wasm/src/exports/clusters.rs` (a model's node, group and cluster
   records; a page's bytes), its lines in `render-wasm/src/lib.rs`, `render-abi/src/exports.rs`, `layouts.md` §6
   and `smoke.test.mjs`, a `CoreMemory.ts` interface, and a `ClusterBytes` in `clusterRows.ts` in place of
   `NO_CLUSTER_BYTES`. If the model row's reserved `data` column is not enough, announce revision 13 (R95 yields)
   as your report's first line and in `layouts.md`.
2. **The wiring:** `ClusterRows` constructed and written from `worldRows.ts`, drawables flagged `CLUSTERED` when
   their model is in, the views' flags in `viewRows.ts`. **First GPU-drawable state: commit here** with a
   host-level test from a real World on the null build (a clustered mesh draws by its clusters).
3. **(C) The late phase:** a second geometry pass over the same targets (loads, no clear) after the pyramid, in
   `passes/gbuffer.rs`, drawing a kind's late records (one new hook or flag in `kinds/mod.rs`; the order line in
   `passes/mod.rs` is granted); `clusters_late.rs` filled; `VIEW_OCCLUSION` on.
4. **Shadows:** `cluster_shadow_cull.rs` (cascades, the plain map, local maps; a layer's box alone and its
   small-caster rule, R113 and R113a), the caster draws.
5. **Streaming:** the marks read back, the page requests to the host.
6. **(B) stays as built** (R126: `first_vertex` steps); no `render-device` change.
7. A browser case `tests/e2e/render-core-d8b.spec.ts` (written, not run) and the `clusters3d` station
   (`tools/render-core-frame/kinds/clusters3d.mjs`) extended for the late phase and the shadow layers, with the
   not-the-reference entries' text (Babylon's 512 by 256 linear-depth pyramid and level-by-level queues differ by
   design) in your report.
**Commit after each numbered part.** If you cannot finish, hand back after a whole part with the tree green.
**Not yours:** the templates and `mesh.rs` (D3′), the crowd kinds (D8c′), the registry (D5a). D8c′ and D5a add
named lines to `worldRows.ts`: merge the integration branch before your final report.

---

## Step 2's fix round (2026-12-27, from the review of where the five merges meet)

Two tasks, beside D8b″. **Read first:** "What holds for every task" in
[wave 1's briefs](2026-12-core-frame-cm3-wave1-briefs.md), "What changed since wave 1's rules" in
[step 0's](2026-12-core-frame-cm3-wave2-step0-briefs.md), "What holds for all six" and "Step 2 relaunched in a cloud
session" above (the machine, no GPU, no browser), and the log's entries "Five of step 2's six merged" and "The
review of where the five meet". Rulings R131 and R132 are in the plan.

**What differs from the relaunch section:**
- **Your base** is the commit titled "CM3 wave 2, step 2: the fix round's briefs"
  (`git log --all --oneline --grep "the fix round's briefs" -1`); branch from it.
- **Your own cargo directory**, not the shared one (a shared one went stale between worktrees):
  `export CARGO_TARGET_DIR=/tmp/myco-target-<your branch's last word> CARGO_PROFILE_DEV_DEBUG=0
  CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=2`. The first build takes about six minutes.
  Heavy commands still run under `flock -w 3600 /tmp/myco-heavy.lock timeout 1800 <command>`; D8b″ shares it.
- **D8b″ is still building.** Not yours, whatever you find in them: `frame/worldRows.ts`, `frame/viewRows.ts`,
  `passes/gbuffer.rs`, `passes/kinds/mod.rs`, `passes/mod.rs`, everything named `clusters*`. Report what you
  would change there.
- **Run the whole core folder before you report** (`npx vitest run src/engine/render/core` and the guards
  `src/engine/tests/coreFramePath.test.ts`, `coreImports.test.ts`, `domainImports.test.ts`,
  `babylonImports.test.ts`, `src/engine/core/hash.test.ts`), not only your files: `parts.ts` reaches every test
  that imports the engine's index. **Fail here on the base too, not yours:** the sampled-allocation tests
  `Results.allocation`, `coreOcclusion`, `pageBuffers`; `coreFrameWorld` about 2 runs in 5.
- **Every fix has a test that fails before it**, shown in your report with how you showed it. No test-only export,
  member or flag (CLAUDE.md): a check a module's interface cannot express moves the code into a library module the
  original imports.
- The wasm modules: FX1 rebuilds and does not commit them (the coordinator rebuilds at the merge); FX2 changes no
  Rust and must not rebuild.

### FX1 — kinds and casters against a material's code (Opus; about 3, est.). Branch `cm3/fx1-kinds-casters`

1. **R132, crowds.** A crowd whose material has vertex code (a graph's Vertex Offset, a plugin's vertex slot)
   draws and casts **without that vertex code**, in the view passes and in both casters alike, said once by the
   material's name; its fragment code runs. Decide where it is cheapest and cannot be forgotten (the kind's
   module request, the composer's kind hooks, or the row): say which and why. Tests: the view's text and the
   casters' text for such a material hold none of the vertex slots' code; a material with fragment code alone is
   unchanged; the warning is said once. Files: `native/render/shaders/kinds/crowd_*.wgsl`,
   `passes/kinds/crowds.rs`, `crowd_animated.rs`, `crowd_cards.rs`, `crowd_shadow_cull.rs`, `frame/crowdRows.ts`.
2. **A coded cutout on a crowd cuts its shadow.** `passes/kinds/crowds.rs` (about line 196) requires a base
   texture; the mesh kind's rule (`kinds/mesh.rs` 297 to 319: `|| coded`, `ATTRIBUTES` for the UV set, and
   `SHADOW_MOVES` kept when the material has code) is the one to follow, in all three places the review names,
   less the vertex code (part 1).
3. **The casters give a material's code a white albedo.** `caster.wgsl` and `local_caster.wgsl` leave
   `surface.albedo` 0 before `fragment.begin`, so a graph whose alpha comes from vertex colour discards every
   shadow fragment. Set what a mesh without colours has. The casters' pinned digests move: pin them again and say
   which lines moved them.
4. **A shader's trial compile covers the casters' names.** `passes/kinds/registry.rs` (about 307): add `HASHED`
   and the attribute names (`ATTRIBUTES`, `UV`, `UV2`, `TANGENT`) to the sets tried in each caster, so text that
   fails only there is refused at registration, by name, not at its pipeline.
5. **`own0`/`own1` have one writer.** A plugin's code and the material's shader may both write
   `vertex.own0`/`own1` (the eye uses both, skin `own1`, graphs both for object position and normal). Refuse it
   in the composer by name (`render-shader/src/fill.rs` `check_contributions` is where contributions are
   checked) and leave the plugin off on the host as a colliding binding is (`frame/materialRows.ts`
   `placeTaken`, about 1041 to 1072: the only lines of that file that are yours).
**Not yours:** the mesh kind's own behaviour, the templates' scene passes (`geometry.wgsl`, `colour.wgsl`), the
graph and hair modules (FX2).

### FX2 — the host's modules (Opus; about 2, est.). Branch `cm3/fx2-host`

1. **A graph refused a values buffer says so and waits.** `frame/graphShaders.ts` (about 313): warn once by the
   material's path and return true (the row waits and is written again), as the eye's and a plugin's blocks do.
2. **No allocation when a value animates.** `graphShaders.ts` (about 323 and 367: two typed arrays, a closure, a
   keyword array a rewrite) and `hairSkinEye.ts` (about 158: a closure and a `Uint8Array`): scratch kept by the
   module, plain loops, a kept byte view. Tests with `steadyAllocations` (as the modules' own steady tests) over
   frames in which a renderer's override changes every frame.
3. **Exports only tests use.** `HAIR_STRAND` and `SKIN_SURFACE` (`frame/hairSkinEyeWgsl.ts`): move the two sets of
   WGSL functions into a library module that `hairSkinEyeWgsl.ts` imports and the test targets through its own
   interface. `HAIR_SKIN_EYE_SHADERS` (`hairSkinEye.ts`) and `CROWD_BAKE` (`crowdBake.ts`): private, tested
   through the module that uses them, or the same move if they are a real contract; say which and why. The
   shader ids stay documented in `layouts.md`.
4. **A graph's normal map uses the mesh's tangents when it has them** (`frame/graphPlacement.ts` about 115 always
   builds the derivative frame; the lit template uses the tangent stream's frame since D3′ part B, MikkTSpace),
   so one map shades the same on a graph and on lit. The goldens move: say which.
5. **The eye's and a graph's blocks are declared through the registry** (D5a's record, version 2: `uniforms` and
   `textures` on `registerShader`, `frame/shaderRegistry.ts`, `layouts.md` §16), not hand-written at binding 9,
   so a plugin with values of its own can share the material. **If this is more than a day, stop after parts 1
   to 4 and report what it takes.**
**Not yours:** `materialRows.ts` (FX1 has a few lines of it), every Rust file except the golden tests your parts
move (`render-shader/tests/hair_skin_eye.rs`, `graph_goldens.rs` and their `testdata`).

**Reports** as the step's: the branch and head, each part done or not with what you found, the fails-before
evidence, the checks' figures, anything outside your list you touched, the exact GPU command lines if a part
changes a picture, and a human-day estimate.

---

## Fix round 2 (2026-12-27, from the correctness reviews)

The owner (2026-12-27): "I want you to be thorough in checking/fixing bugs and overall correctness of the
renderer." Five read-only reviews by area; their findings, each with where, the fix and the test that fails before,
are the register [2026-12-core-frame-cm3-review-findings.md](2026-12-core-frame-cm3-review-findings.md). **A task
here is a list of register ids: the register's row is the brief for each**, this section says what is around it.

**What holds for every task of this round** (beside "Step 2's fix round" above, whose rules on the machine, your
own cargo directory `/tmp/myco-target-<your branch's last word>`, the heavy lock, the whole core folder before you
report, the tests known to fail on the base, and the wasm modules not committed all stand):
- **Your base** is the commit titled "CM3 wave 2, step 2: fix round 2's briefs"
  (`git log --all --oneline --grep "fix round 2's briefs" -1`), or the commit your launch message names.
- **Reproduce first.** The reviewers read and ran nothing. For each id: write the test the register names (or a
  better one at the same level), see it fail for the reason the finding gives, then fix. **A finding that does not
  reproduce is a result**: report it refuted with the lines that show why, and change nothing for it. A finding
  that is real but other than described: fix what is real and say how it differs.
- **Right, not Babylon's** (R107). Where a test pins Babylon's bits or Babylon's rule for the thing you fix, the
  test changes with a comment that says what is right and why; where the Babylon host shares the code you fix
  (a renderer-neutral module under `src/engine/render/`), both get the fix; code under
  `src/engine/render/babylon/` is not edited. A picture that will now differ from Babylon's on a fixture: say
  which fixture and row in your report (a not-the-reference entry is the coordinator's, from a run's evidence).
- **No quality traded for speed, zero allocation in a steady frame, no test-only export** (CLAUDE.md, the owner's
  rules). A fix that adds work a frame says how much.
- **Files of other tasks running now** are named in your launch message: not yours, whatever you find there.
- **Design text**: where a fix changes a contract in `docs/design/0827-render-core/layouts.md` or the planner's
  design, change the text in the same commit.
- **Report**: for each id: reproduced or refuted (how you showed it), fixed or not, the test; then the checks'
  figures, files outside your list, GPU command lines where a picture changes, a human-day estimate. Under 500
  words.

### FX3 — the shadow planner (the strongest model; about 5, est.). Branch `cm3/fx3-planner`
Ids **S2, S3, S4, S5, S7**. Yours: `native/render/crates/render-plan/src/shadows/**` and that crate's tests.
The planner has a TypeScript twin on Babylon's side (the reviewer: "the TypeScript has the same rule"): find what
ties the two (a parity test, `tests/cascade_bits.rs`), keep every tie that still holds, and turn the ones your
fixes break into a stated, tested difference; the twin is not edited unless it is renderer-neutral code the core's
host also runs (say which it is). S4 is the largest: the slice's sphere from the projection's terms in `f64`
(Unreal's fit: the radius depends on the projection and the split distances alone, never on the camera's
rotation or position), then S2 and S3 against it (the cache's `place` compares what it must, both sides). After
each fix, the planner's own cache tests still show a still scene held (no shadow rows on the second of two equal
frames) and a moved caster redrawn. `render-core`'s tests that read the planner's rows (`shadows_pass.rs`,
`plan_casters_join.rs`, `crowds_shadows.rs`) run before you report; `render-core`'s sources are not yours.

### FX7 — occluders, HLOD fades, LOD fades in the occlusion stage (Opus; about 4, est.). Branch `cm3/fx7-occlusion`
Ids **C1, C2, C4, C6, C7**. Yours: `src/engine/render/visibility/occlusion/**`, `src/engine/render/hlod/**`
(renderer-neutral: Babylon's host gets C1's and C2's fixes through them; `src/engine/render/babylon/` is not
edited, and if Babylon's frame then draws C2's complement wrongly because its own shader reads the sign
otherwise, stop and report rather than edit it), `src/engine/render/core/frame/hlodRows.ts`,
`src/engine/render/core/Occluders.ts`, `native/render/crates/render-core/src/occlusion/**` and their tests.
C1: every slot's resolved material decides; if leaving out only the non-opaque submeshes' triangles is small,
do that (a wall with a window should still occlude through its wall), else the whole renderer is no occluder and
you say what the better version takes. `worldRows.ts` is not yours (its call at about 464 only passes the answer
on). C7 is suspected only: reproduce or refute.

### FX8 — a texture's bytes are its file's (Opus; about 2, est.). Branch `cm3/fx8-textures`
Id **P3**. Yours: `src/engine/render/core/frame/materialTextures.ts`, `src/engine/core/png.ts` and their tests,
one new fixture or browser spec for the laptop's sheet.
**The design:** a 2D canvas cannot give back unpremultiplied bytes, so an image with alpha does not go through
one. (1) A PNG whose colour type has alpha (4, 6) or that carries a `tRNS` chunk is decoded by the engine's own
decoder (`core/png.ts`, as the lightmaps' atlases are): 8 bits a channel out (the high byte of 16), rows turned
bottom first as the canvas path does, grey expanded; teach `png.ts` palette images with `tRNS` and sub-byte
greys (a pure decoder: test it against files made in the test, both ways); an interlaced one falls to (3).
(2) A PNG with no alpha, and a JPEG, keep the bitmap path: with alpha 255 everywhere it is exact, and it is the
faster one. (3) Any other image with alpha (WebP, AVIF, GIF, an interlaced PNG): the bitmap path, and when the
bytes that come back hold any alpha under 255, one warning by the texture's path that its colour under
transparency was rounded and a PNG keeps it. Colour management stays as `BITMAP_OPTIONS` has it (none); say
what `png.ts` does with `gAMA`, `iCCP` and `sRGB` chunks (ignored, as the bitmap path ignores them: check).
Tests at the decoder's own interface (no test-only export): the PNG the register names, RGB (200, 100, 50)
with alpha 0, comes back with its colour. The browser case for the sheet: the same PNG on an opaque unlit
material, the captured colour not black, on the core frame.

### FX11 — the null device refuses what WebGPU refuses (the strongest model; about 5, est.). Branch `cm3/fx11-null`
Ids **D6, D7**. Yours: `native/render/crates/render-null/**`, `native/render/crates/render-wgpu/src/checks.rs`
(the backend's own checks, where the same gap is), their tests. **The point is what the new refusals find**: the
unit tests run on the null device, nothing in this session has run on a GPU, and every rule the null device does
not check is a class of failure only the owner's laptop can show. Add the refusals in the register's order
(`buffer_write`'s rules; bound buffers' usage and ranges; bind groups against their layouts at creation, and
against the pipeline's layouts at a draw or dispatch; one texture as an attachment and sampled, or written and
read as storage, in one pass; attachment sizes and texture usages; then the limits a stage: sampled textures 16,
samplers 16, storage buffers 8, uniform buffers 12, vertex attributes 16 and buffers 8, colour attachments 8 and
32 bytes a sample, inter-stage variables 16), each refused by a name that says the rule, each with its own unit
test. After each, run the workspace (`cargo test --workspace --no-fail-fast --locked` and the null-device tests
of `render-wasm`) and the host's core folder on the rebuilt module: **a test that now fails is a defect of the
core found, or a test that asked for something no GPU allows.** You fix neither outside your files: list each,
with the rule it breaks, the file and line that asks for it and the smallest fix, and keep your refusal (mark
nothing as expected; if the workspace cannot stay green, your report says which tests fail because of which
finding, and the coordinator gives each to its owner). WebGPU's rules are the specification's (W3C WebGPU, the
default limits of a core-features adapter); where you are not sure of a rule's exact text, say so instead of
guessing, and leave that refusal out. D7's three questions: trace each and report; the layer-count one (a
one-cascade tier's shadow array viewed whole) with the lines of every pass that samples a shadow array.
**Not yours:** every other crate's sources.

### FX10 — device loss, the worker's handles (Opus; about 3, est.). Branch `cm3/fx10-device`
Ids **D1, D2, D3, D4, D5**. Yours: `native/render/crates/render-wasm/src/exports/buffers.rs`,
`native/render/crates/render-core/src/gpu/textures.rs`, `src/engine/render/core/worker/workerAssets.ts`,
`worker/WorkerCore.ts`, `src/engine/render/core/gpu/DeviceOwner.ts`, and their tests. D1's second half (the
crowd rows' `release` compares attaches) is in `frame/crowdRows.ts`: do it only if your launch message says the
file is free, else give the lines. D2: the lightmaps' two columns now; the crowd's `clips` through the worker's
buffer map if that map is there to use, else say what W12b must add (crowd buffers in a worker are W12b's).

### FX4 — the casters' feed and the shadow passes' failure (Opus; about 3, est.). Branch `cm3/fx4-casters`
Ids **S1, S6, S8**. Yours: `native/render/crates/render-core/src/casters/**`, `src/frame.rs`'s `casters_box`,
`passes/shadows.rs` and `passes/local_shadows.rs` from their failure handling down (FX5 has their lists' sizes:
the same two files, other functions; touch nothing of the sizing), their tests. S6 after FX3's planner fixes are
merged (your launch message says): the crowd's boxes join the box the planner is given, and FX3's S3 then makes
a kept cascade follow a crowd that rises above it.

### FX5 — room for every draw and every instance (the strongest model; about 4, est.). Branch `cm3/fx5-room`
Ids **P1 (= C5), C3**. Yours: `passes/scene.rs` (`draws_of` and the list), `passes/kinds/mesh.rs` (the ignored
`push`, the instance packing), the lists' sizes in `passes/shadows.rs` and `passes/local_shadows.rs`,
`batch/**` where `instances_left_out` is counted, the error ring's record for a list cut short, and on the host
`frame/viewRows.ts` and `frame/worldRows.ts`' capacities and `frame/lightRows.ts` 250 to 253, with their tests.
**The rule:** room is sized from a bound that is true (the host counts what it asks to be drawn: the sum over
batches of their submeshes, by the views that draw them, doubled where a range mirrors; instances: drawables
and the rows that fade, by views), never from a guess; and where a list is cut short all the same, it is said
once on the error ring by name, with the count, and the host warns. Also: with no casting light static blocks
and HLOD proxies get no instance room (`worldRows.ts`' views line passes `this.held` alone: the log's open
item) if D8b″ did not fix it. Look for the same shape in every other fixed-size list of a frame (the casters'
lists, the kinds' draw lists, the crowd's and the clusters' indirect lists): list each with its bound and
whether the bound is true; fix the ones in your files, report the others.

### FX6 — the shaders' mathematics (Opus; about 4, est.). Branch `cm3/fx6-maths`
Ids **P2, P4, P5, P6**. Yours: `native/render/shaders/geometry.wgsl`, `caster.wgsl` and `local_caster.wgsl`
(the normal's function and its copies), the kinds' shaders where they call it, `tonemap.wgsl`, `colour.wgsl`'s
output clamp, `native/render/crates/render-shader/src/geometry.rs` (`dielectric_f0_of` and the oracle),
`passes/rect.rs` and the planner's view sizes that follow it, `frame/materialRows.ts` and `MeshWriter.ts` where
the specular factor is written, their tests, goldens and pinned digests (say which lines moved each digest).
P2: the cofactor form is exact for every matrix and costs three cross products a vertex; `object_frame` then
carries what the fragment stage needs for the same result (it has two varyings: if two are not enough, say what
a third costs before taking one). The depth-`Equal` rule holds only if the position's expression is untouched:
your change is to normals and frames, never to `project`. P6 changes which pixel a view's edge lands on: the
harness's rectangles and Babylon's will differ by a pixel on odd sizes (say which fixtures have such sizes).

### FX9 — the host's rows follow their inputs (Opus; about 5, est.). Branch `cm3/fx9-rows`
Ids **H1, H2, H3, H4, H5 (the texture reload only), T-c, T-d**. Yours: `frame/worldRows.ts`,
`frame/staticBlockRows.ts`, `frame/hlodRows.ts`, `frame/lightmapRows.ts`, `frame/viewRows.ts` (the key),
`frame/materialTextures.ts` (the reload), `src/engine/render/visibility/membership.ts` if T-c is there, and
their tests. T-c: `coreOcclusion.test.ts`' steady frame samples about 40 bytes a frame under `worldRows.ts`
`sync` (V8 names the outermost optimised function: the LOD rows' `sync`, the membership's `gather` and the
other calls it inlines are the candidates; a throwaway copy of the test with
`v8.setFlagsFromString("--no-turbo-inlining")` shows callees apart, though with inlining off every fraction
crossing a call is boxed and shows too): find the one object or boxed number a frame and remove it. T-d:
`coreFrameWorld.test.ts` fails about 2 runs in 5 because a lazily imported feature's warning arrives in real
time while the test steps frames: make the test wait on what it means (the feature loaded: a promise the
product already has, never a new test-only one; if the product has none, the surface's `started` or a frame
loop until the row is written, bounded by frames not by time) and show 20 runs green.

### FX12 — the clusters after their review (the strongest model; about 5, est.). Branch `cm3/fx12-clusters`
Ids **K1 (= D9) to K9** of the register's clusters section. Yours: `render-core/src/clusters/**`,
`passes/kinds/clusters*.rs`, `passes/kinds/data.rs` (`STAGE_STORAGE`), `graph/spec/mod.rs` (`check` counts a
stage's storage bindings, for every spec: say what else it then refuses), the clusters' shaders
(`native/render/shaders/kinds/clusters_*.wgsl`), `render-wasm`'s clusters' exports, `render-shader/tests/kinds_clusters.rs`,
and on the host `frame/clusterRows.ts`, `frame/clusterRecords.ts`, and **in `frame/worldRows.ts` only the choice of
which meshes draw by clusters and `tellClusters`** (FX5 holds that file's capacities: touch no other line), with
their tests. Everything of "What holds for every task of this round" holds (reproduce first; the right result, not
Babylon's, where Babylon is the unstable one; no GPU).
**K1 first:** cherry-pick FX11's rule (`git log --all --oneline --grep "a stage sees at most 8 storage buffers" -1`)
so the null device refuses the layouts as a GPU at the minimum would, see `clusters_frame`'s tests fail, then fold
the buffers. The fold is a design choice with a cost (an offset a read): say which arrays share a buffer and why
those (written by the same kernel, the same lifetime), and keep every kernel's writes disjoint from what it reads in
the same dispatch (a storage buffer bound read-write and read in one stage is one binding: WebGPU refuses the same
buffer bound twice with a writable use).
**K4:** the tier's `clusterPixelError` and the LOD bias reach the cut each frame they change. No table layout
revision: use the clusters' own exports or a free field of the frame settings, and say which. **K8:** a stride of 0
is the proposal; if wgpu, naga or the template's vertex layout cannot take it, say what stands in the way and what
the smallest buffer is that is still valid on every backend (an indirect draw's `first_vertex` is not checked
against the buffer by WebGPU, but do not lean on that: robustness is not a contract). **K2 and K7** are "to
reproduce": refuted with the lines that show why is a full answer.
**Not yours:** part 4 (the clusters' shadows: R133, wave 3), the casters' templates and `kind_caster_vertex`'s
place (FX1b), `passes/scene.rs`, `batch/**`, `passes/shadows.rs`, `frame/viewRows.ts` (FX5), `render-null/**` and
the test fixtures FX11b corrects, `passes/kinds/pyramid.rs` unless K7 is there (then that function alone).

## Fix round 3 (2026-12-28): what round 2 left, and what the stricter device showed

Everything of "What holds for every task of this round" (fix round 2) holds here. Merged and in every base: FX1,
FX1b, FX1c, FX2, FX3, FX4, FX5, FX6, FX7, FX8, FX10, FX11 with FX11b (the null device refuses what WebGPU refuses:
a test that asks for what no GPU accepts now fails, by the rule's name), D8b″. Running beside these: FX12 (the
clusters: everything named `clusters*`, `passes/kinds/data.rs`, `graph/spec/mod.rs`' `check`, in `worldRows.ts`
the choice of who draws by clusters and `tellClusters`).

### FX9 — the host's rows follow their inputs (amended). Branch `cm3/fx9-rows`
The brief above (fix round 2) with these changes. **T-c is done** (the coordinator). **Added, from FX5's report
(the lists' table is `layouts.md` §17):** the crowd's bins by views are not in `ranges` (`frame/crowdRows.ts` adds
them, as `frame/listRoom.ts` counts a batch's); the host mislabels the crowd's cut list (`listShort.ts`, `Results.ts`);
the casters' "cut short" is the same on the wire as "frame skipped" (give it a word of its own on the error ring if
that is a text id and no layout change; else report); a cascade's or local light's list cut short redraws the layer
and says nothing (say it once, as the cameras' lists do). **Added: C8** (the renderer's `mesh` to
`rendererOccluder`), **C9** (`cellShown` and `StaticBlocks.ready`), **C1's limit and C12** (occlusion and a
renderer of several materials over 512 triangles; script Material instances and overrides: reproduce first).
**Added: the hybrid frame's feeds** (`babylon/coreViewRows.ts` about 567, `babylon/coreCascades.ts` about 460:
they are the core's feeds, kept under `babylon/` because Babylon draws in that frame) count one range a batch:
count as `frame/listRoom.ts` does, reusing it, with a test of each that fails before; nothing else under
`babylon/` is touched. `frame/worldRows.ts` is yours now except the cluster lines FX12 holds.

### FX13 — the host survives a call that throws or traps (the strongest model; about 3, est.). Branch `cm3/fx13-recover`
Id **D10**, with FX11b's list of what throws (the register's row and the log's entry). Today: a wgpu web call
that throws, or a Rust panic (`unreachable`), leaves `with`'s borrow held (`render-wasm/src/lib.rs`), so every
later call traps, `core_dispose` included; `CoreMemory.call` has no catch, `CoreSurface.render` throws,
`CoreHost.dispose` throws before freeing its slot, `CoreSurface.stop` never disposes the provider, and every new
host gets `CoreBusyError` for good. **The rule:** a core instance that threw or trapped is dead and is treated as
a lost device is: the host catches any exception out of a core call (not only `RuntimeError`), marks the instance
dead, frees what it can without calling into it, loads a new module instance and attaches again (the path device
loss already takes: FX10's `failed` in the worker, the page's restart), warns once with the panic's text where
there is one (`panic_ptr`), and gives up loudly after a bounded number of deaths in a row (never a loop that
restarts every frame). Yours: `CoreMemory.ts`, `CoreHost.ts` (the calls and `dispose`), `CoreSurface.ts` (stop
and restart), the provider that hands out module instances, `worker/WorkerCore.ts` where the worker's copy of the
same path is, and in Rust only what closes a hole before the call (a sampler's non-finite LOD checked as the
clear and the viewport now are). Tests on the null device: a core call made to throw (the null device has
refusals; a test device that throws is a test double, written in the test, never a hook in the product) leaves
the surface drawing again within a bounded number of frames, frees its slot, and a second surface can start.

### FX14 — the host's tests reach every pipeline (Opus; about 3, est.). Branch `cm3/fx14-reach`
From FX11b's run with refusals logged: **no host test reaches** the clusters' casters, a cluster or a crowd drawn
into a local shadow map, cutout casters, the neutral tone map; and skin, the instance cull, the clusters' shadow
cull, terrain, terrain details and the hair prepass made no pipeline or layout at all (stubs). A pipeline no test
makes is one the stricter device cannot judge. **The work:** for each kind and pass the core frame draws today,
one host-level test from a real World on the null device that makes its pipelines and layouts (the scene passes
and both casters, cutout and hashed where the kind has them), asserting **no refusal** (`NullDevice::refusals()`
through what the host already reads: the error ring and the results; no new test-only reader) and a draw
counted. A refusal found is a core defect: listed with the rule's name; fixed only where it is a few lines in a
file no running task holds. **C13 is yours:** the casters' fading keys are not warmed (C10's twin in
`passes/shadows.rs` and `local_shadows.rs`: reproduce as `tests/fade_warm.rs` does, then warm them). What is a stub stays a stub: list it against its task. Yours: new test files under
`src/engine/render/core/frame/` and `native/render/crates/render-core/tests/`; no product file without a finding.
Starts when FX12 has merged (the clusters' layouts change under it).

### FX15 — a material's value blocks through the registry (Opus; about 1.5, est.). Branch `cm3/fx15-blocks`
Ids **X9, X10** (the register's rows are the brief). Yours: `frame/materialRows.ts`, `frame/materialBlocks.ts`,
`frame/shaderRegistry.ts` (the record's version 2), `frame/graphShaders.ts`, `frame/hairSkinEye.ts`,
`shaderGraph/coreWgsl.ts`' names, `layouts.md`'s section, with their tests and goldens (say which lines moved each
golden). Not yours: `frame/crowdRows.ts`, `worldRows.ts`, `viewRows.ts` (FX9), `CoreHost.ts` and `CoreMemory.ts`
(FX13).

### FX16 — the clusters' and the crowd's leftovers (Opus; about 3, est.). Branch `cm3/fx16-leftovers`
Ids **K13, K14, K15, K17** (the register's clusters section; all four were read, not run, by FX12: reproduce
first, and refuted with the lines that show why is a full answer). Yours: everything named `clusters*` (Rust,
shaders, `frame/clusterRows.ts`, `frame/clusterRecords.ts`), `native/render/shaders/kinds/crowd_scene.wgsl` and
the crowd kind's shader chunks, with their tests. K14 is the one to take first: the scene template reads
`instances[in.instance]` (and `out.fade` under `FADE`) where the clusters bind a one-record buffer; say what the
template reads from a kind that brings its own records, for every define, and make the kind write each of them
(naga and the null device's range rule are the tests). K13: a cluster mesh with vertex colours. K15: a crowd
under a material with an object-space normal map (`flags = 0u`; FX6 made those maps carry three columns). K17: a
root that can never be placed is given up once, by name. **Not yours:** `Results.ts`, `frame/worldRows.ts`,
`crowdRows.ts` (FX9); `materialRows.ts` and the registry (FX15); `CoreHost.ts`, `CoreMemory.ts` (FX13); the
templates' own text (`geometry.wgsl`, the casters): a kind writes what a template reads, the template is not
bent to a kind; `passes/shadows.rs` and `local_shadows.rs` (FX14's C13); part 4 and the lightmap (R133, K12) and
K8 (wave 3's survey).

### FX17 — the restart after its review (Opus; about 3, est.). Branch `cm3/fx17-restart`
Ids **D11, D13, D14, D15, D16, D17, D18** (the register's device section; an independent reader traced each in
FX13's merged code and ran nothing: reproduce first). Yours: `CoreMemory.ts`, `CoreHost.ts` (the slot, the attach),
`frame/CoreSurface.ts`, `worker/WorkerSurface.ts` and `worker/pageFrame.ts` (D11 only: a dead page-side host is
caught, the page frame rebuilt with the same bound, the rows sent again), `worker/WorkerCore.ts`,
`render/deviceState.ts` (D17), with `coreDeath.test.ts`, `coreRestart.test.ts`, the worker's tests.
- **D13 first** (the one wrong picture): the test is two surfaces on one build, the first drawn and the second
  waiting, the first's core dies **with an attach that is not synchronous** (D18: the test's own device double
  answers a tick later, as a GPU does; no flag in the product); the first must draw again and the second go on
  waiting. The slot is reserved for the restarting surface until its new host exists or it stops (then the waiter
  is released as today).
- **D14:** a test double whose attach never settles after the instance's panic block was written (and one that
  never settles with no panic text): the start or restart ends with the death said, inside a time limit the
  product owns (say which and why that long: a real device's attach takes seconds on a cold driver, and
  pipelines compile after it, not in it); `sync` and `render` look at the dead check before `attached`.
- **D15:** a loss during a restart goes back to the provider, inside the same bound of three.
- **D16, D17** as the register says. For D17 say what a game reads: `Graphics.deviceState` after the final stop
  is `"unavailable"` until a surface starts again.
- The hybrid host (`babylon/BabylonRenderer.ts` about 360) has D11's fault too: report the lines; nothing of
  Babylon's is edited (the owner's rule) unless the fix is the one call that asks the core's own recovery.
- Zero allocation in a healthy frame stays shown by `CoreMemory.allocation.test.ts`; no public API change; no
  test-only member (CLAUDE.md). **Not yours:** everything under `frame/` but `CoreSurface.ts` (FX9, FX14, FX16
  run there), `Results.ts`, the Rust (nothing in D11 to D18 needs it: say so if you find otherwise).

### FX18 — a refusal is heard by name; the null device checks a shader against its layouts (Opus; about 4, est.). Branch `cm3/fx18-heard`
Ids **P11, P12, P13, P14, H6**, and K16's leftover (the register). Reproduce first; FX14 showed P11 and P12 with
planted faults and removed them, the rest were read.
- **P14 first, because it can find more:** the null device refuses a pipeline whose shader's bindings do not match
  its layouts (group, binding, kind: uniform, storage and its access, texture's sample type and dimension,
  sampler's kind; a binding the shader uses that the layout lacks; vertex inputs against the vertex layout's
  locations and formats; fragment outputs against the targets), by naga's reflection of the module the pipeline
  is made from, as WebGPU does at `createRenderPipeline`/`createComputePipeline`. A rule with a name, a refusal
  test each way (`render-null/tests/refusals/`), then the whole workspace and the host's `coreReach*` cells run
  under it: **every refusal is a core defect, listed first in your report**, fixed where it is a few lines with
  its failing test, else given a register row. naga is in the workspace already; if `render-null` cannot take
  it without a new dependency for the shipped modules (the null build is a test build: say what its size
  becomes), stop and report the choice instead of adding it.
- **P11, P12:** a refused material group, pipeline or bind group is said once, by name (the material's path or
  the pipeline's label, the rule's name where the null device gave one), through the error ring's text ids as
  the lists' names are (FX9's `Results.ts`: once a code and text id); the draw left out is counted where the
  frame's other left-out draws are. K16's leftover: a cluster drop reads its name, not "code 5, text N".
- **P13:** the first static block and HLOD row has its room before it is asked for (no refused create, no
  frame's delay): the failing test counts `createRefused`.
- **H6:** each of its four as its own test; a reloaded image of another size and a reloaded model's meshes on a
  static block are the two that draw wrong. "Refuted" with the lines is a full answer.
Yours: `render-null/**`, `Results.ts`, `listShort.ts`, the error ring's text ids on both sides, `passes/scene.rs`,
`shadows.rs`, `local_shadows.rs` (the refusal's report only), `frame/staticBlockRows.ts`, `hlodRows.ts`,
`materialTextures.ts`, `materialRows.ts` (H6's rewrite only), `crowdRows.ts` (H6's check only), with their
tests. **Not yours:** everything named `clusters*` beyond the drop's name in `Results.ts`, the crowd kind's shader
chunks (FX16); `CoreMemory.ts`, `CoreHost.ts`, `CoreSurface.ts`, the worker (FX17).

**Added to FX18 by message (2026-12-28), from the review of FX9:** V2, V3 (with H6), V5, V6 (the register).

### FX19 — a material's code and values after their review; a camera's own view key (Opus; about 3, est.). Branch `cm3/fx19-values`
Ids **B1, B2, B3, B4, B5, B6, B7, V4, K19** (the register; B and V were traced by an independent reader who ran
nothing, K19 was read by two tasks: reproduce first).
- **B1 and B2 together:** project WGSL (a Custom Function, a shader asset) that declares `uniforms` or `plugin`
  in any scope, or a module-scope name the composer emits (`plugin_values`, `plugin_<owner>`), or a texture
  property named so, is faulted **by name at placement** (comments stripped first), with the line a developer
  reads; nothing reaches the device. Say what Babylon's path does with the same text (it is the one that ships:
  a graph that works there and is refused here is a not-the-reference entry or a bug; decide which and why).
  The better fix, if it is small: rewrite only reads the compiler itself emitted (a marker the compiler writes,
  not a regex over a project's text), so that shadowing works as WGSL says; take it if it is, and say so.
- **B3:** a textured material whose value changes each frame allocates nothing: the sampled test uses the real
  texture source and has `materialTextures.ts` among its sampled files, with a time limit of its own.
- **B4:** from the dialect's `readUniform`; the test compiles a graph with a float Alpha Clip property for the
  core and reads `alphaClipValue`.
- **B5:** the plugin is left off by name (or its owner refused at `registerPlugin` by name): the material draws.
- **B6:** the allocation cases assert what they change. **B7:** a script's `setKeyword` on a graph material:
  the host test first; if the core's rows ignore it, fix it (a keyword is part of the shader's identity).
- **V4:** a `Camera` keeps a number of its own from first sight; a node's second camera keeps its history when
  the first is destroyed, removed and added again, or reordered by a script reload.
- **K19:** a hashed cutout on a crowd sets `ALPHA_HASHED` and `CASTER_HASHED` from the material, in the scene
  passes and every shadow map; a reach cell beside FX14's.
Yours: `shaderGraph/coreWgsl.ts`, `shaderGraph/compile.ts` (B4's line), `frame/graphPlacement.ts`,
`graphShaders.ts`, `shaderRegistry.ts`, `materialValues.ts`, `materialResolvers.ts`, `materialBlocks.ts`,
`viewRows.ts` (V4), the crowd's keys in `crowdRows.ts` (K19), `render-shader`'s `own.rs` where B2 or B5 needs
it, with their tests. **Shared with FX18 (running): `materialRows.ts` and `materialTextures.ts`.** Yours there
are B3's lines (`keyOf`, the take and release at a rewrite, `samplingOf`) and B5's check; FX18 has the reload
and resize path (H6, V3). Keep to those functions, and merge the integration branch before your final checks.

### FX20 — the restart after its second review (Opus; about 2, est.). Branch `cm3/fx20-restart2`
Ids **D21, D22, D23, D24, D25, D26, D27** (the register's device section; traced by an independent reader who ran
nothing: reproduce first). Yours: `render/deviceState.ts` with its test (D22 and D23 as one rule: the main
surface is the newest that still draws; a surface that only waits for the core, or draws no more, is passed over
while another is followed; `"unavailable"` where none remains; ADR 0833's point 4 says "the newest World
surface": put the amended sentence for the record in your report, the coordinator writes it),
`native/render/crates/render-core/src/scene/packet.rs` and `scene/mod.rs` (D21: a full resync sends the whole
section even at one row or none; D24: the first packet of a new page half says so and every live drawable row
is renewed, so nothing keeps another object's previous matrix), `worker/pageFrame.ts`, `worker/WorkerCore.ts`
(D25), `frame/CoreSurface.ts` (D26, the restart's own methods only), the worker's tests and `coreRestart.test.ts`
(D27: the worker started with the GPU build and the attach double; an attach that lands after the limit; a
second worker surface waiting on the page slot during a page-half restart). D21 and D24 are tested in Rust
(`render-core`'s scene tests) and from the page (`pageFrame.test.ts`): a light freed in the frame the page
module dies is gone from the worker's scene after the resync; a row reused by another object after a restart
has no velocity. **Not yours:** `frame/` but `CoreSurface.ts`; `passes/*.rs`, `render-null/**`, `Results.ts`
(FX18); the material and graph files, `viewRows.ts`, `crowdRows.ts` (FX19).

### FX21 — the clusters' streaming after its review (Opus; about 3, est.). Branch `cm3/fx21-pool`
Ids **K21, K22, K23, K25, K26** (the register's clusters section; traced by an independent reader who ran nothing:
reproduce first). Yours: `frame/clusterRows.ts`, `clusterRecords.ts`, `native/render/crates/render-core/src/clusters/`
(but `drops.rs`: FX18 has K24), `passes/kinds/clusters_*.rs`, the clusters' shaders and tests.
- **K21 first** (the wrong picture): a page is never placed without its dependencies; the test streams a page
  whose dependency is unheld, undrawn and past its grace under a budget that needs an eviction, and reads what
  the cut draws.
- **K22:** a device replaced by one with a smaller limit (the null device's limit set by the test's double):
  the pool is declared within the limit and pages stream in again; nothing is refused each frame.
- **K23, K25** as the register says.
- **K26 (K8):** slot 0 of the cluster kind is constant: one zero vertex at a stride of 0, in the kind's own
  vertex layout. If `passes/scene.rs`'s `vertex_layout` or the streams' seam must change for it, the change is
  one field a kind declares ("slot 0 is constant"), used by the crowd's `crowds.corners` too if it is the same
  case (say whether it is); `passes/scene.rs` is FX18's for the refusals' report only, so ask the coordinator
  for the line by a message if you need it, and say what the stricter null device's rules make of a stride of 0
  (WebGPU allows it; the rule must).
- Also read, since no reviewer has: `clusters/twin.rs` from line 460 and the cluster tests, for a test that
  compares a kernel only with a twin that shares its formula; report what you find.
**Not yours:** `Results.ts`, `listShort.ts`, `drops.rs`, `render-null/**`, `passes/scene.rs`, `shadows.rs`,
`local_shadows.rs`, `staticBlockRows.ts` (FX18); the material and graph files, `viewRows.ts`, `crowdRows.ts`
(FX19); `CoreSurface.ts`, the worker, `scene/packet.rs` (FX20); in `worldRows.ts` only the cluster lines.

### FX22 — refusals and reloads after their review (Opus; about 3, est.). Branch `cm3/fx22-refused`
Ids **Q1, Q3, Q4, Q5, Q6, Q7, Q8** and what is left of **V7** (the register's scene passes section; traced by an
independent reader who ran nothing: reproduce first). Yours: `frame/staticBlockRows.ts` but its `ready` lines
(FX23 has those for Q2), `frame/worldRows.ts` (the mesh's send only), `render-core/src/passes/mod.rs`
(`mesh_commit`), `render-core/src/refused.rs`, `results.rs`, `render-null/**`, `render-wgpu/**`, the crowd limits'
and the key table's said-once memos, `clusters/drops.rs` (its memo only).
- **Q1 first** (a cost every streaming game pays): the test uses a slice reference (`t.glb#LOD0`) and a model
  that failed, bumps the models' load version by loading another model, and reads that no drawable or block row
  was made or freed.
- **Q3:** a device that refuses the mesh's buffer at the commit (the null device can): the mesh is not counted
  as sent, is retried, and V6's 60-frame rule sees it. **Q6:** the same rule for a reloaded model's `next`.
- **Q5:** the memo's key holds the words; a row's memo goes when its group is next made; more than 64 names in
  one World are still said (say what bounds the memo). **V7's rest:** one "forget" at a World's release reaches
  every said-once memo in the core (crowd limits, cluster drops, the full key table), on the page path; FX20
  carries the release to a worker's core (`worldGone`): the same forget runs there.
- **Q4:** the real device refuses at once, by name, what the null device refuses for a bind group: the entries
  are checked against the layout in `render-wgpu/checks.rs` with the same rules (shared code where the two
  devices can share it without a new dependency; `render-wgpu` has no naga, and needs none for this: a bind
  group's entries against its layout need no shader). Tested without a GPU as `checks.rs`'s other checks are.
  Where a rule cannot be had on the real device, `layouts.md` says so as a limit, and the laptop's sheet gets
  the line a browser prints instead (in your report).
- **Q7, Q8** as the register says (Q7: the capabilities come from what the device enables; say which features
  the core requests today).
**Not yours:** the worker, `render-page/**`, `frame.rs`, `lod/**`, `CoreSurface.ts`, `hlodRows.ts`, the `ready`
lines (FX23); `shaderGraph/**`, `graphPlacement.ts`, `materialRows.ts`, `clusterRows.ts`, `clusters/store.rs`,
the crowd's shaders (FX24).

### FX23 — the worker path and a page half's restart after their reviews (Opus; about 3, est.). Branch `cm3/fx23-relay`
Ids **Q2, Q9, D28, D30, D31** (traced by independent readers who ran nothing: reproduce first). Yours: `worker/**`,
`render-page/**`, `render-core/src/frame.rs` (`feed_lod` and what carries `NEW_PAGE` to it), `lod/**`, the
planner's view history, `frame/CoreSurface.ts` (the re-attach, D28), `frame/hlodRows.ts`, and in
`frame/staticBlockRows.ts` the `ready` lines only.
- **D30 first** (the wrong picture): after a page half restarts, a `LodGroup` row that holds another group has no
  level or crossfade of the old one; tested in Rust through the packet interface (a group at a far level, a
  `NEW_PAGE` resync with another group in its row, the level shown and no fade) and FX20's drawables cases stay
  green. **D31** with it: what the planner keeps per view key across `NEW_PAGE` (reproduce the swap first; if
  the order cannot change, refuted with the lines).
- **Q2:** on the worker path a static block and an HLOD proxy read "no pipeline pending" from the worker, by an
  answer at or after the frame that listed them (the count with its frame number in the frame's answer; say
  what the page reads before the first answer: not ready). A test from a real World on the worker surface with
  the attach double: the block's proxy stays while the worker compiles. No allocation in a steady frame (the
  worker path's sampled tests stay green).
- **Q9:** a refusal said from a worker names the material's file, as on the page path.
- **D28:** a re-attach that rejects with a live core and a ready owner of the same generation is said, counted
  in the restart's bound, and the World is not left blank without a word.
**Not yours:** `staticBlockRows.ts` beyond `ready`, `worldRows.ts`, `passes/mod.rs`, `refused.rs`, `results.rs`,
`render-null/**`, `render-wgpu/**` (FX22); `shaderGraph/**`, `graphPlacement.ts`, `materialRows.ts`,
`clusterRows.ts`, `clusters/store.rs`, the crowd's shaders (FX24); `deviceState.ts` (D29 is the owner's).

### FX24 — names, cluster reads and the crowd's hash after their review (Opus; about 2, est.). Branch `cm3/fx24-names`
Ids **B8, B10, B11, B12, K28, K30, K31** and **H7** (traced or suspected by independent readers who ran nothing:
reproduce first). Yours: `shaderGraph/wgslNames.ts` with its test, `frame/graphPlacement.ts`, `frame/materialRows.ts`
(B10 only), `frame/clusterRows.ts`, `render-core/src/clusters/store.rs`, the crowd's shaders and `crowds/` code,
`frame/crowdRows.ts`, `frame/lightmapRows.ts`.
- **B11, B12:** names inside `@builtin(…)`, `@interpolate(…)`, `@diagnostic(…)` are the language's; identifiers
  are Unicode (`XID_Start`, `XID_Continue`). Read WGSL's grammar for what else takes a context-dependent name
  (`enable`, `requires`, `diagnostic` directives; swizzles; the names of `@interpolate`'s sampling) and test
  each; the goldens under `shaderGraph` move only where a name's treatment changed.
- **B8:** a module-scope `uniforms` under a keyword that is off is not in the text placed, so it is not refused
  (Babylon draws it); under a keyword that is on it is refused as now, by name. **B10:** reproduce; the core
  warns once of a script keyword on a built-in material as Babylon does, or the lines that show it does.
- **K30:** ordinary skinned meshes hash the mesh's own vertex before skinning (`caster.wgsl` 321: `in.position`);
  the crowd gives the posed one (`crowd_caster.wgsl` 15, `crowd_scene.wgsl`), so a limb's dither crawls as it
  moves. The crowd gives the vertex before its pose, in the views and in every caster; the test compares the
  hashed position of one vertex at two poses.
- **K28:** a page write the device refuses is told to the host with the page's id, which no longer counts it
  resident. **K31:** travelling bytes count as used in `enough()`.
- **H7:** a running crowd follows a reloaded model (reproduce first: FX18 saw it by reading); a lightmap's
  texture is remade when its file changes (its sources are URLs, which the file watcher's match does not see:
  say what a rebake in the editor does today, and fix it if a rebake shows the old light).
**Not yours:** `staticBlockRows.ts`, `worldRows.ts`, `passes/mod.rs`, `refused.rs`, `render-null/**`,
`render-wgpu/**`, `clusters/drops.rs` (FX22); the worker, `render-page/**`, `frame.rs`, `lod/**`,
`CoreSurface.ts`, `hlodRows.ts` (FX23).

### FX25 — a refused mesh in a worker, the re-attach and what outlives a new page, after their reviews (Opus; about 3, est.). Branch `cm3/fx25-refusedmesh`
Ids **Q13, Q20, Q15, Q18, Q21, D32, D33, D34, Q12** (traced by independent readers who ran nothing: reproduce
first). Yours: `worker/**`, `render-page/**`, `CoreHost.ts` (`meshCommit` and what answers it), `assetsMeshes.ts`,
`render-wgpu/src/backend.rs` (`buffer_create`) and `checks.rs`, `render-wasm/tests/**`,
`native/render/tests/device.test.mjs`, `frame/CoreSurface.ts`, `render-core/src/occlusion/**`, `frame.rs`
(what `new_page` reaches), `render-plan/src/shadows/mod.rs` (Q12 only), `crowds/layout.rs` (its text, Q12).
- **Q13 and Q20 first** (a hole): in a worker, a mesh whose `meshAlloc` or `meshCommit` the worker's core
  refuses is not sent for the page: the refused handles go back in `framed`, the page clears `sent` for them (so
  a static block and a proxy wait, and the page path's two warnings can fire), and the worker commits again each
  `apply` until it is taken, freed or uploaded anew. One test from a real World on the worker surface: the
  proxy stays while the mesh is refused, and steps back once it is taken. No allocation in a steady frame.
  The worker protocol goes to 9 with its pin; `layouts.md` says what holds on both paths.
- **Q15:** the built module's `buffer_create` refuses a size past the device's `maxBufferSize` (as the null
  device does), so `mesh_commit` answers 0 for it; `layouts.md` and `geometry.rs`' note name only what is refused
  at once (the browser's out-of-memory stays the browser's). **Q18:** one null-build test in which the device
  refuses a real mesh and `CoreHost.meshCommit` answers false, then true, through the export.
- **D33:** a re-attach that threw while the parts load is a failure of the re-attach (`failed(null, err, true)`),
  the device is dropped before the loop goes on, and three in a row end the World, not two; decide and say
  whether a throw of `assemble`'s own attach counts the same. The test's attach rejects twice. **D32:** a
  re-attach answered with a status that is not OK is a failure as D28 is.
- **D34:** `occlusion::forget` beside `lod::forget`. Then read every stage of the worker's core for what else
  it keeps by row or by view key across `NEW_PAGE` (the casters' motion memory, `casters/motion.rs`, was not
  traced by the reviewer; temporal history; visibility slots) and list each with the lines: forgotten, or why
  it need not be.
- **Q21:** a `warned` line carries the frame message's id; a line older than the page half's restart keeps
  "material row N". **Q12:** `big_enough` goes; both texts name `vis_cull::Size`.
**Not yours:** `frame/staticBlockRows.ts`, `worldRows.ts`, `lightmapRows.ts`, `crowdRows.ts`,
`clusterRows.ts`, `scene/models.ts`, `shaderGraph/**`, `refused.rs`, `passes/scene.rs`,
`passes/caster_draws.rs`, `Results.ts`, `render-device/**` (FX26); `deviceState.ts` (D29 is the owner's).

### FX26 — reloads, a refusal said once, and the names' last limit, after their reviews (Opus; about 3, est.). Branch `cm3/fx26-reloads`
Ids **Q10, Q14, Q11, H8, H9, H10, Q16, Q19, Q17, B13, K32** (traced or suspected by independent readers who ran
nothing: reproduce first). Yours: `frame/staticBlockRows.ts`, `frame/worldRows.ts`, `frame/lightmapRows.ts`,
`src/engine/render/lightmaps/worldLightmaps.ts`, `frame/crowdRows.ts`, `src/engine/scene/models.ts`
(`selectMeshes` and `meshesIfLoaded` only), `render-core/src/refused.rs`, `passes/scene.rs` (`bind_materials`),
`passes/caster_draws.rs` (`say_material`), `core/Results.ts`, `render-device/src/groups.rs`,
`shaderGraph/wgslNames.ts` with its users in `frame/graphPlacement.ts` and `frame/graphShaders.ts`,
`frame/clusterRows.ts`.
- **Q10, Q14 (reloads that never begin, or begin every time):** a changed model drawn only by static blocks
  begins to load again (reproduce first: both writers wait for `modelLoadVersion()`); a renderer of one mesh
  of a model does not resolve again at each model load anywhere (Q1's twin: compare meshes).
- **H9:** a sliced model reference (`model.glb#Part`) answers the same list while the model is the same, so a
  running crowd allocates nothing a frame (a sampled test with a limit of its own).
- **H8, Q11 (a rebake read half-written):** a crowd's bake and a lightmap's files are taken up whole: no frame
  pairs a new file with an old one, the bake is encoded once a rebake, and a read that fails (not a file that
  is absent) keeps what was drawn, said once. Tests end reads between the writes. **H10:** reproduce a
  refused buffer during a crowd's reload; the crowd is not left hidden for good without a word.
- **Q16, Q19:** a draw's own refusal is said once while it stays refused, whatever another draw of its
  material row does (the draw's textures in the name's identity); `errorsSaid` is bounded or its text true.
  The test: two draws of one row, one made every frame, the other refused each time it comes back: one line.
- **Q17:** decided by reading: a sampled binding whose view selects both aspects of a combined depth-stencil
  format is invalid (wgpu-core names it `CreateBindGroupError::DepthStencilAspect`; Dawn refuses it too):
  `sample_type_fits` refuses aspect `All` there, by name. First find every place the core binds such a view
  (the pooled views are made with `All`): each binds one aspect after this, and no group the core makes today
  is refused by the new rule (the null device's tests show it).
- **B13:** a built-in's name that a project's WGSL declares only under a keyword: with the keyword off the
  call still names the built-in. **K32:** root pages count the bytes in flight as sourced pages do.
**Not yours:** `worker/**`, `render-page/**`, `CoreHost.ts`, `assetsMeshes.ts`, `render-wgpu/**`,
`render-wasm/**`, `frame/CoreSurface.ts`, `occlusion/**`, `frame.rs`, `render-plan/**` (FX25);
`src/plugins/crowds/**` (the bake's writer stays as it is: the reader takes a bake up whole).

### FX27 — a bake is a transaction: lightmaps and crowd bakes read whole (Opus; about 3, est.). Branch `cm3/fx27-bakes`
Ids **Q24, Q26, Q22, Q25, H11** (traced by an independent reader who ran nothing: reproduce first). FX26 made the
readers guess a multi-file write from which files were announced and from their contents; three of the review's
six findings are in that guess. **The guess goes; the writer says when its bake begins and ends.** Yours:
`src/engine/render/lightmaps/**`, `frame/lightmapRows.ts`, `frame/materialTextures.ts` (what it answers for a
texture it gave up on), `frame/crowdRows.ts`, `frame/crowdBakeFiles.ts`, `src/plugins/lightmaps/editor/bake.ts`
and `src/plugins/crowds/editor/bakeCrowd.ts` with whatever calls it (the bracket only).
- **The rule, for both:** (1) a writer of the editor brackets its writes (an engine-internal call beside
  `_reloadLightmaps`, answering its end; not public API, nothing in `src/engine/index.ts`): inside a bracket
  nothing of that folder or model is taken up, whatever is announced; at its end the set is read whole, once,
  also when the writer threw (the end runs in a `finally`; a bracket never ended does not hold a folder for
  good: say what ends it). (2) Outside a bracket (a checkout, a tool outside the editor, a file retouched by
  hand: Q22) a change of any file of the set is read after a quiet period with no word of that set, images and
  single files too; no reader decides from which files were heard or from comparing their bytes (`late`,
  `namedBy`, `same(impostor.color…)` go). The quiet period is counted on the frame's own clock where there is
  one, and stated; what a slow outside writer can still show (a mix, set right by its last file's own quiet
  read) is written in the header, truthfully.
- **Q26:** nothing is parsed to decide; a World's lightmap generation is latched once a frame (`beginFrame`),
  so every renderer of a frame resolves against one bake, on Babylon's path too (the shared file's behaviour
  for Babylon otherwise stays: `src/engine/render/babylon/**` is not edited).
- **Q25:** a new atlas the core refuses (decoded, then `texture_alloc` or `texture_stage` answers 0) counts as
  broken: that scene keeps its old bake, said once by scene with the reason, and the other scenes' new bakes
  are taken; no set is made a frame while a bake waits. Say whether old and new atlases side by side can fill
  the table in a fixture-sized scene, and if so free what the new bake replaces first where that is safe.
- **H11** falls to the rule; its test: only two of three files announced (the third unchanged), outside a
  bracket: the bake is taken after the quiet period.
- Tests: the editor's bake path through `bake.ts` and `bakeCrowd.ts` with their real ports' doubles (reads
  that end between the writes; a write that throws), and the outside path with single announcements. The
  existing tests of FX26 that pin the guess are rewritten to the rule, each named in the report.
**Not yours:** `worker/**`, `frame/CoreSurface.ts`, `MeshWriter.ts`, `render-core/src/**` (FX28); the rest of
both plugins.

### FX28 — the worker's refused meshes, a re-used row and the attach, after their review (Opus; about 2, est.). Branch `cm3/fx28-rows`
Ids **Q27, Q28, Q29, Q23, D35, D36, D37** (read, not run: reproduce first). Yours: `worker/**`, `MeshWriter.ts`,
`assetsMeshes.ts`, `frame/CoreSurface.ts`, `render-core/src/scene/packet.rs`, `casters/owners.rs`, `frame.rs`
(`feed_lod`), `lod/**`, `drawlog.rs`, `render-wasm/src/exports/buffers.rs`.
- **D35 first** (a wrong picture): in a merged packet a row freed and used again is forgotten as a freed one
  is: no mover memory, LOD level or fade of the object before it. Through the packet interface, as
  `new_page_history.rs` does it.
- **Q28:** in a worker, with a view that draws on demand, a frame is owed while a mesh waits for its answer:
  a static cell does not wait for good on a World that asks for no further frame. Reproduce first.
- **Q27:** nothing is allocated a frame while a mesh stays refused; a refusal that cannot change (a size past
  the device's limit) is not tried again each frame, and the worker does not keep its whole upload for the
  session (say what is kept and why). **Q23:** a buffer the worker's device refuses for want of memory is
  told to the page as a refusal, by `framed`, as a mesh is.
- **Q29:** `drawlog.rs` and `exports/buffers.rs` take the buffer refusal Q15 added; a test where they did not.
- **D36:** a mesh in flight at a device loss, then refused by the new device, does not let a cell read ready
  early (the page path too). **D37:** a device loss that settles a task after the attach failed is not
  counted as the core's fault (one macrotask of grace for `lost`); the count of real faults is unchanged, and
  the tests of D28, D32 and D33 stay green.
**Not yours:** `src/engine/render/lightmaps/**`, `frame/lightmapRows.ts`, `frame/materialTextures.ts`,
`frame/crowdRows.ts`, `frame/crowdBakeFiles.ts`, both plugins (FX27); `deviceState.ts` (D29 is the owner's).

### FX29 — owed frames that end, a buffer refused for good, a group re-used while selection is off (Opus; about 2, est.). Branch `cm3/fx29-owed`
Ids **Q35, Q38, Q39, D38** (read, not run: reproduce first). **The last fixes before the GPU batch: nothing
beyond these ids.** Yours: `worker/**`, `render-wasm/src/exports/buffers.rs` (and what carries its answer),
`render-core/src/frame.rs` (`feed_lod`), `lod/**`.
- **Q35 first:** on a paused or on-demand World no chain of owed frames is without end. A status that is not
  OK does not leave a mark waiting for good; frames owed after dropped or `NOT_RUN` answers are bounded (say
  the bound and why) and said once when the bound is reached. Tests with the worker double answering the
  same failing status for good: the frames stop; with one that recovers: the cell is finished.
- **Q39** by the same bound: a refused buffer owes a bounded count of frames. **Q38:** a buffer the device can
  never make is refused for good as a mesh is (Q27's answer 2): the bytes dropped, no further try, the line
  true. No allocation a frame, refused or not (the sampled tests of FX28 stay green).
- **D38:** reproduce (a group's row freed and used again while `LOD_SELECT` is off, then selection on): the new
  group begins at the level its height gives, with no fade.
**Not yours:** `frame/materialTextures.ts`, `frame/lightmapRows.ts`, `src/engine/render/lightmaps/**`,
`src/engine/render/bakeWrites.ts`, the plugins, the texture exports (FX30).

### FX30 — a bake kept through a device loss, a texture write refused, the watch's clock (Opus; about 2, est.). Branch `cm3/fx30-kept`
Ids **Q36 (with Q31), Q37, Q40, Q30, Q41** (read, not run: reproduce first). **The last fixes before the GPU
batch: nothing beyond these ids.** Yours: `frame/materialTextures.ts`, `frame/lightmapRows.ts`,
`src/engine/render/lightmaps/**`, `src/engine/render/bakeWrites.ts`, `src/plugins/lightmaps/editor/bake.ts`,
the core's `texture_write` export and what carries its answer to the host.
- **Q36 first:** a scene that keeps its old bake (the new one refused, coming, or its bracket open) still draws
  it after a device loss, though the editor revoked the old images' URLs: the bytes the row drew from are
  what it sends again, or, where they are gone, what the project holds now is taken up whole. Say what is
  held, for how long, and its size for a fixture-sized scene.
- **Q30:** `texture_write` tells a refusal from "no device yet" (as `mesh_commit` does); the host gives up on
  a texture the device refuses, says it once by its file, and a bake that waits on it counts it broken (Q25).
- **Q37:** `bakeLightmaps` encodes every PNG before it begins its write bracket.
- **Q40:** a watch steps at most once a World's frame, whoever looks; a bracket never ended is given up after
  a time no refresh rate makes short (frames and time, or frames alone with the reason), and one World's
  giving up does not end the writer for the others before their own count.
- **Q41:** reproduce; reflection probes captured after a bake see the new lightmaps on the core frame.
**Not yours:** `worker/**`, `render-wasm/src/exports/buffers.rs`, `frame.rs`, `lod/**` (FX29);
`src/editor/projects.ts` (the revoke stays where it is).

