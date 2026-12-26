# CM3, wave 2, step 0: the briefs

Every agent of this step reads **"What holds for every task" in
[the wave 1 briefs](2026-12-core-frame-cm3-wave1-briefs.md)** (it all holds, with the changes below), then its own
task here. The plan is [2026-12-core-frame-cm3.md](2026-12-core-frame-cm3.md) (rulings R93 to R113a; "Wave 2's step
0 and additions"); the build's memory is [the log](2026-12-core-frame-log.md), section "### CM3 (every object kind)".

## What changed since wave 1's rules

- **Your base** is the commit titled "CM3 wave 2 step 0: the briefs"
  (`git log --all --oneline --grep "CM3 wave 2 step 0: the briefs" -1`), not wave 1's.
- **Your report names your branch**; the coordinator merges the branch's head, so everything you want merged is
  committed on it.
- **A claim of what Unreal, Unity or Godot does** is cited to a source you read in this session, or carries the
  words "(from memory, not re-read)" in the code comment and in the report.
- **Browser cases written unseen were wrong in every wave 1 task. The rules they broke:**
  - Act on **the played World**: `inLiveWorld(page, null, (w, tools, arg) => …)` from `tests/e2e/liveWorld.ts`
    (`tools.myco`, `tools.componentsOf(node, type)`, which returns a node's descendants' components too: collect
    into a `Set`). `globalThis.__myco`'s statics act on the editor's current World, which is not the one playing.
  - A frame is tone mapped (and on Babylon bloomed): a pure colour never shows. Compare **before and after** in
    each renderer, by shares of pixels one channel leads (`tests/e2e/render-core-d21.spec.ts` is the model), not
    by distance to (255, 0, 0).
  - A local light's shadow map is drawn in CM3 and **received by the colour pass only in CM4** (R78): assert only
    the sun's shadow on the floor; for spot and point lights, toggle and assert nothing is said.
  - A fixture's binary files (`.obj`, `.mtl`, images) are given to the editor as bytes, text files as text
    (`tests/e2e/render-core-d24.spec.ts`).
  - A renderer's property override outranks its Material instance's value, by design.
- **A limit is never silent:** named, counted, and where a GPU would refuse something, the null device refuses it
  too (F-B added dynamic-offset checks to `render-null`: follow that).
- Disk is no longer tight (77 GB free), but still delete `native/render/target` when you are done.

---

## S0g — the seam before wave 2 branches (the strongest model; about 4 days, est.)

Branch `cm3/s0g-seam`. Without this no draw can carry a shader of its own and no host can declare a pass. You are
the single writer of the coordinator's files named here for this step; every other agent of the step is told to
stay out of them.

**Read:** `passes/shader_key.rs` (its header is the contract: "What is still to be handed in"),
`render-shader/src/frame.rs` ("A key's words"), `passes/kinds/mod.rs` (`DrawRecord`, `Kinds`), `pipeline/keys.rs`
(`FullKey`, `KeyTable`), `graph/spec/mod.rs` and `host.rs`, `render-wasm/src/exports/passes.rs`,
`docs/design/0827-render-core/layouts.md` (§6 exports, §12 revision 11), `src/engine/render/core/PassRecord.ts`,
`CoreMemory.ts`, `CoreHost.ts`, `frame/CoreRenderHost.ts`, `frame/materialRows.ts` and `materialResolvers.ts`,
`Results.ts`; in the design (`core-frame.md` near line 330, `api-and-models.md`) the rows of D3′, D6, D5a, D8c′,
D8b′, D18′, D22, F25, D14, D17a.

**1. Layout revision 12.** First an audit, written into your report as a table (task, what it needs in a table, a
record or an export, where the design says so): what the tasks above need that revision 11 lacks, so that waves 2
and 3 need no further revision. Then the revision, as S0a made revision 11 (the layout crate's tables, the
generated `abi.generated.ts`, `layouts.md` with a §13 for revision 12, the revision's tests, `ABI_VERSION`):
- `Material.shader` (the material's shader id, 0 the built-in `lit`) and `Material.keywords` (bit `i` the shader's
  keyword `i`): the words `frame::Request` needs beyond the template's bits. The shading model is already a
  column (revision 11): check that the three together are what `ShaderKey` holds, and say so.
- What the audit confirms of: an anisotropy and mip-bias column, a per-texture transform (D18′'s list), anything
  D8b′, D8c′, F25, D14 or D17a name. Add only what a design row names; list what you left out and why.
- D8a's pass record (`PASS_RECORD_VERSION`, its fields) moves into the layout crate and `layouts.md`, with
  `PassRecord.ts` generated from or checked against it, as the other records are.
- A named range of `keys::Pass` for the host's passes (255 today).
- The error ring's "an error code shown once" counter `Results.ts` waits for (the log, wave 1: C20's limits).
- From F-B: the dynamic-offset alignment as a constant of the device seam (`render_device`, beside
  `DISPATCH_GROUPS_MOST`), used by `graph/spec` and `render-null`; a size on `Source::Given` so a buffer a kind
  gives is checked like a graph buffer.

**2. The composer's links D2 left.** `DrawRecord` and `shader_key::Of` gain the material's shader words
(`Of::record` reads them, `scene` and `caster` write them into the full key); `Kinds::shaders()` beside `hooks()`,
and `shader_key::registered` returns it; a `KeyTable` iterator, and `export` uses it (today it scans 1,024 echoes
a key). The four `Of { .. }` test literals take `..Of::default()`. The default key's modules, the goldens and the
pinned draw log stay byte for byte.

**3. The host.** `CoreMemory.ts`'s call types for `pass_declare`, `pass_free`, `pass_ran`; `CoreRenderHost.passes`,
the design's `PassHost.declare` (a spec declared from TypeScript, its handle, `ran`, free on dispose and on device
loss then restore; a core frame in a worker refuses by name until W12b); `CoreHost.meshFree` over the `mesh_free`
export; material rows write the two new columns (0 and 0 until a resolver gives them: the port in
`materialResolvers.ts` gains the two values, D6, D5a and D22 fill them).

**Proof.** (a) On the null device, through `execute_frame_with`: a stand-in registered shader with one keyword,
named by a material row, draws in all four passes with a module that differs from `lit`'s, and a row with shader 0
draws `lit`'s, byte for byte as before; the key export then returns that key and `import` restores it. (b) From
TypeScript on the null build (`CoreHost.test.ts`'s way): a host pass declared through `CoreRenderHost.passes`
runs, reports `ran`, survives a device loss and restore, and is freed. (c) A revision-11 module against a
revision-12 host is refused by the version check, as revision 10 against 11 is. Each fails on the base.

**Files:** the layout crate, `layouts.md`, generated files (commit `abi.generated.ts`; do **not** commit the wasm
folder), `passes/kinds/mod.rs` (`DrawRecord`, `Kinds::shaders` only), `passes/shader_key.rs`, `pipeline/keys.rs`,
`graph/spec/**`, `render-device` (the constant), `render-null` (to use it), `render-wasm/src/exports/passes.rs`,
`PassRecord.ts`, `CoreMemory.ts`, `CoreHost.ts`, `frame/CoreRenderHost.ts`, `frame/materialRows.ts`,
`materialValues.ts`, `materialResolvers.ts`, `Results.ts`, `worker/**` only for the refusal by name and the
packet's table list. **Not yours:** `batch/**`, `occlusion/**`, `frame/hlodRows.ts`, `staticBlockRows.ts` (D24b);
`cannotDraw.ts`, `worldScan.ts` (R97b); `tools/render-core-frame/**` (H7); the four pass files except the
`Of { .. }` test literals; the templates.

**Report (under 500 words):** the audit table; the revision's columns; what each later task now calls to hand in
its shader, with the one line of code; the fails-before lines; the counts; what only a GPU shows and the browser
case for it (`tests/e2e/render-core-s0g.spec.ts`: a host pass declared through the public path that exists today,
or, if none is public, say that and write none); human-days (est.).

---

## R97b — four cannot-draw rows removed (Sonnet; about half a day, est.)

Branch `cm3/r97b-rows`. Wave 1 drew four things on the GPU that the core frame still reports as not drawn:
`staticBlocks`, `hlodProxies`, `lodCrossfade` (task D24) and `materialOverrides` (task D21′). Remove their rows and
everything that only served them: `src/engine/render/core/frame/cannotDraw.ts`, `cannotDraw.test.ts`,
`worldScan.ts` and `worldScan.test.ts` (the scan's detection of those four; about lines 380 to 445 of the test).
A World with static blocks, an HLOD proxy, a crossfading LOD group or a material override then reports nothing for
them, and a test says so for each of the four (failing on the base); every other row is untouched. Checks: `tsc`,
`npx vitest run src/engine/render/core`, the three guards. No Rust, no browser. **Not yours:** every other file.
Report under 150 words.

---

## H7 — the scene reference's independent check (Opus; about 2 days, est.)

Branch `cm3/h7-reference`. The wave's review found that the harness's scene reference
(`tools/render-core-frame/reference/`: `rays.mjs`, `views.mjs`, `judge.mjs`, `matrix.mjs`, `scene.mjs`) copies the
core's own formulas for the depth bias (from `caster.wgsl`, `local_caster.wgsl`), the normal bias and kernel
(`cascade_normal_bias`, `kernel_texels`) and the cascades' fit and slack (from `render-plan`'s `cache.rs`): a wrong
bias or fit in the core agrees with itself, and since R107 Babylon is no cross-check for spot maps, point faces and
cascades 2 and 3. Its rasteriser and `SNAP_TEXELS` are independent.

**You do not read the core's shaders or `render-plan`'s shadow code** (`native/render/crates/render-core/src/shaders`,
`passes/shadows.rs`, `local_shadows.rs`, `casters/**`, `render-plan/src/shadows/**`): your value is that you did
not. You read the design (`docs/design/0827-render-core/`, the decision records it names, `layouts.md`), the
fixture (`tools/render-core-frame/fixtures/shadows3d/`), and the reference's code.

**Build:**
1. **A hand-computed row.** In `shadows3d`'s generator (or a new small fixture `shadowplane3d` if adding to
   `shadows3d` would move its existing rows: say which you chose), a sun, a spot and a point light each over one
   plane and one box at distances chosen so the depth every texel of a named region must hold can be written down
   by hand: write the arithmetic into the fixture's README (the light's projection, the plane's distance, the
   stored depth with **zero bias**), and a test (`node --test`) that the reference with bias zero gives those
   numbers. This checks the projection, the depth encoding and the rasteriser against arithmetic, not against the
   core.
2. **The bias and the fit from the design.** Write `reference/independent.mjs`: the depth bias, the normal bias and
   the cascade fit as the design's text states them (cite section and line for each formula). Where the design
   does not state one, say so: that is a finding (the core's constant then has no written source), not something
   to fill from the code.
3. **The comparison.** A test that runs the reference's copied formulas and yours over the fixture's lights and
   reports, for each, equal or the difference in depth steps and texels. **Do not reconcile them**: a difference
   is your report's main content, with which side the design supports.
4. The harness's report prints one more header line: "the reference's bias and fit checked against the design:
   yes / NO: …", from that comparison.

**Files:** `tools/render-core-frame/reference/independent.mjs` and its tests, the fixture you add or extend with its
generator and README, the one header line in the report's code. **Not yours:** the rest of `reference/**` (report
what should change), every Rust file, `src/**`. Checks: `node --test tools/render-core-frame/` (Node 26). No
browser: the coordinator runs the fixture on the GPU; say what its rows must read. Report under 350 words.

---

## D24b — what D24 left of HLOD and static blocks (Opus; about 3 days, est.)

Branch `cm3/d24b-hlod`. Read D24's entry in the log (wave 1) and its code first: `passes/geometry.rs`,
`batch/**`, `occlusion/**`, `casters/cascades.rs` (the proxy's caster texel), `frame/hlodRows.ts`,
`staticBlockRows.ts`, `lodRows.ts`, `worldRows.ts`.

1. **A proxy occludes.** The PROXY occlusion role exists and occludes nothing: feed the HLOD proxy's occluder
   geometry (its mesh's CPU copy or its box, as the design's occlusion section says for proxies; cite it) so a far
   cell's proxy hides what is behind it, and never hides the cell's own objects while they fade in.
2. **The approximate proxy's baked atlases are bound** (albedo, normal and what else the bake writes: read the
   engine's HLOD bake for the list) through the material rows' port (`port.slotPath`, `materialResolvers.ts`):
   you call the port; **you do not edit `materialRows.ts`, `materialValues.ts` or `materialResolvers.ts`** (S0g's
   this step). If the port cannot carry an atlas, stop that item and put the exact edit in your report.
3. **A fade costs what a fade costs** (the review's finding 4). A proxy whose opacity moves writes its block row
   each frame, and any block-table write makes batching walk every drawable row (`batch/mod.rs`,
   `quiet(&blocks_written)`); `staticBlockRows.prepare` rewrites every block at every render-origin move, with the
   same result. Make a fade's write and an origin move not re-list the World: the fade's value where batching
   need not read it (the instance or a per-block uniform the draw reads), the origin as the transform it is. The
   lists and the picture are unchanged; a test counts the rows batching visits in a fading frame and in an
   origin-move frame (before: all; after: none beyond the changed blocks).
4. **`LODGroup.fade` changed alone takes effect at once**, not at the next membership change.

**Proof** as the shared rules ask, each item failing on the base; steady frames allocate nothing; what the GPU run
must show on `static3d` (draw counts, the proxy's occlusion in `Graphics.frameStats`, the picture against
Babylon's within the figure D24 recorded: 0.18 levels). Its browser case: `tests/e2e/render-core-d24b.spec.ts`.
**Files:** `batch/**` (yours for this step: you merge before D8b′ takes the folder), `occlusion/**`,
`passes/geometry.rs`, `casters/cascades.rs` only the proxy's lines, `frame/hlodRows.ts`, `staticBlockRows.ts`,
`lodRows.ts`. **Not yours:** the layout crate (if a column is missing, say so at once in a first, early report:
S0g is making revision 12 now), `passes/kinds/mod.rs`, `shader_key.rs`, `pipeline/keys.rs`, `graph/spec/**`.
Report under 350 words.

---

## E1 — the HLOD fade-in hole, in the engine (Opus; about 1 day, est.)

Branch `cm3/e1-hlod-fade`. D24 found it in the engine's selection, so both renderers show it: when a partition cell
goes far, its objects hide **at once** while its HLOD proxy's opacity ramps up, so for the fade's length the cell is
partly see-through; coming back, the proxy fades out while the objects appear at once. Unreal dithers the outgoing
and incoming levels in complement over the transition (its LOD dither crossfade; "from memory, not re-read" unless
you can cite it). **The fix:** the selection keeps the outgoing side drawn until the incoming side is opaque, with
complementary fade values (the two sum to full coverage at every moment), in both directions; a cell that is not
loaded yet has only its proxy. Find the code (the world partition's HLOD selection under `src/engine/`, outside
`src/engine/render/`; the Babylon backend and the core frame both read its result: `frame/hlodRows.ts` reads a
proxy's opacity) and change the selection, not a renderer.

**Rules:** not navigation (frozen); no public API change (if a public field's meaning changes, say so in the
report: it may need a decision record); no file under `src/engine/render/core/` (D24b and S0g are editing there:
if the core's reader needs a new value, put the exact edit in your report); Babylon's reader
(`src/engine/render/babylon/`) may be edited only if the selection's new output requires it, minimally. Tests
through the selection's own interface: at every sampled moment of a transition, in both directions, coverage of
the cell is full (outgoing plus incoming fade equals one, neither side hidden early); failing on the base. Checks:
`tsc`, `npx vitest related` on the files you touch, the three guards, `npx vitest run src/engine/render/core`.
No Rust, no browser: say what the coordinator's run of `static3d` must show. Report under 250 words.
