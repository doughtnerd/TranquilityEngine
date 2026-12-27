# CM3, wave 2: the briefs

Every agent of this wave reads **"What holds for every task" in
[the wave 1 briefs](2026-12-core-frame-cm3-wave1-briefs.md)** and **"What changed since wave 1's rules" in
[the step 0 briefs](2026-12-core-frame-cm3-wave2-step0-briefs.md)** (both hold, with the changes below), then its
own task here. The plan is [2026-12-core-frame-cm3.md](2026-12-core-frame-cm3.md) (rulings R93 to R117); the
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

## Step 2 (briefs added after S0h merges, from its API)

**D3′, D6, D5a, D8c′, D18′.** What the survey settled for them, to carry into their briefs:

- **D3′** is the single writer of the templates and `render-shader/src/geometry.rs` after S0h. Vertex colours
  look largely built by D24 (`kinds/mesh.rs` sets `VERTEX_COLOR`; `meshBytes.ts` sends a COLOR stream): D3′
  verifies and removes the `vertexColours` row, fills the `#ifdef`s S0h reserved (object-space normal, UV2,
  tangent, hashed alpha), binds the HLOD proxy's object-space atlas (`frame/hlodRows.ts`), and needs a fixture
  with vertex colours and a hashed cutout (none has them). Its acceptance covers the mesh kinds (R104).
- **D6:** of the shader graph's 12 targets only those with a core pass in CM3 can capture (R115 in the plan).
- **D5a:** the lightmap's decode runs at a lighting slot (CM4): D5a binds the atlas through S0h's per-draw
  textures and carries UV2 and `inst_st`; the `lightmaps` row stays (R99). Its features lie over materials D6 or
  D18′ claim through S0h's additive hook. `kinds/mesh.rs`'s `caster_range` is granted to it by name.
- **D8c′:** three kinds (skinned, animated, cards), one kind a pipeline's hooks; the cards' atlas through S0h's
  per-draw textures; a not-the-reference entry for the shadows of the animated and card tiers (R107 item 3).
- **D18′:** what the hair prepass does in a frame whose colour pass already tests Equal, and glass (transmissive:
  CM5), are ruled before its brief (R116 in the plan).
