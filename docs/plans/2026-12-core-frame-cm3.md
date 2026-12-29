# The core frame: milestone CM3 (every object kind)

Milestone CM3 of [the core frame's plan](2026-12-core-frame.md) (its section 4), cut into waves at its start as that
plan says. The design ([core-frame.md](../design/0827-render-core/core-frame.md) §3 f3, §5.2, §5.4, §5.5) owns task
IDs, day figures, dependencies and acceptance; this file owns order, file ownership, seams and the rulings made while
cutting. The ground rules are [the stages' ground rules](2026-12-render-core-stages-ground-rules.md) and section 9 of
the plan. Checks and readings go to [the log](2026-12-core-frame-log.md).

**Status: cut on 2026-12-26, reviewed by an agent that did not write it, and revised** (the last section says what
the review found and what was done). CM2 is on `master` (`5186e57a2`); CM2's exit is the baseline.

## What a developer sees at the exit

With `Graphics.renderCore.frame` on: every object kind in depth, in the shadow maps and in the G-buffer, lit by the
basic pass (one sun and ambients, builtin surface): per-object and instanced meshes, static blocks, HLOD proxies, LOD
crossfades, impostors, skinned and morphed meshes, clusters, crowds, terrain with its details, and the geometry
outputs of graph, plugin, hair, eye, skin and glass surfaces; instances culled on the GPU; the same in the worker.
Not f3's: lines and trails, particles, decals (D15), sprites, tilemaps and 2D lights (D16), water (D17b), sky (D12b),
UI and text (E1), editor gizmos (E2).

**Exit check:** kind by kind against Babylon's targets under `core-frame.md` §10.2 on a fixture that shows the kind;
F12's list-building profile; the two timed rows (Night City and the tech demo at High; recorded, not gated); the
smoke spec with a case a kind, on the page and in the worker; both browser projects; `npm test`.

## State at planning (2026-12-26: a read-only audit at `05cd8b268`, then the review at `46c76afb7`; the coordinator checked the claims marked *)

- **The tasks of f3 total 123.5 raw days (est.),** the milestone table's figure: D2 17.5, D3′ 7, D5a 10, D6 10, D22 5,
  D8a 10, D21′ 10, D8b′ 9, D8c′ 2.5, D14 7.5, D17a 12.5, D24 10, D18′ 2.5, F25 6, F12 3, F11 1.
- **Built already:** D2, about 6.5 of 17.5 (`render-shader/src/{key,layout,context,chunk,fill,variant}.rs`), **not
  linked\*:** nothing in `render-core/src` uses it. D1 enough for D8a, but the graph runs no compute and refuses
  buffer copies. D3′: the eight vertex layouts and static meshes' vertex colour layouts. D24: per-object and
  instanced meshes draw through batches; the fade key exists for casters only. D14: the palette arena
  (`skin/mod.rs`, written by `Palettes.ts`) exists; no shader skins anything. F25: nothing.
- **The device has render passes and render pipelines only\*** (`render-device/src/lib.rs`): no compute pass or
  pipeline, no indirect draw, no buffer copy, no readback. D8a, F25, D8b′, D8c′ and D14 need them; no task of the
  design's table builds them.
- **The frame graph holds 64 resources a frame and they are nearly all used\*** (8 shared + 6 shadow + 6 × 8 own
  target sets = 62; `scene.rs` `MAX_OWN`): every buffer CM3 adds would lower the own sets or refuse the frame.
- **The dispatcher runs a module once, at its first pass\*** (`passes/mod.rs`): a kind with passes on both sides of
  another module (the cull before geometry and the pyramid after; clusters' early and late passes) cannot be one
  module.
- **Pipeline keys are 32 bits with 24 of the pass's own\*, all used** by the scene passes (10 variant, 5 pass, 9
  generation); D2's key is a 36-byte shader key; the pipeline manager describes render pipelines only.
- **The worker gets row tables, meshes and textures only** (`scene/packet.rs`, `worker/protocol.ts`): palettes,
  morphs, cluster pages and their readbacks, crowd buffers and terrain heights cross to no worker.
- **Kinds the core drops without a warning\*:** clusters, impostors (the last mesh level stands in), static blocks,
  HLOD proxies, LOD crossfade, morphs.
- **Fixtures today:** `basic3d`, `cameras3d`, `shadows3d`. No sample with static blocks or HLOD was found.
- **Carried from CM2:** skinned and morphed casters draw in bind pose; casters whose material moves the shadow and
  blended prepass casters are not drawn; one vertex buffer a mesh, no `mesh_free`; `render-page` compiles the core's
  scene modules by path; every local map at the frame's largest size; `passes_after_shadows` hard-codes the scene's
  pass count; draws other than `Draw` and `DrawIndexed` are not counted in the frame's stats.

## Rulings made at the cut (the coordinator; R93 on)

- **R93. Skinning and morphs run once a frame in a compute kernel, as Babylon's `skinKernel.ts` does** (and as
  Unreal's skin cache): every pass, the shadow passes included, reads the skinned stream. The kernel reads the
  palette arena that exists (`skin/mod.rs`) and a mesh's joint, weight and morph streams, so D14 depends on D8a and
  on D24's mesh arena holding several streams a mesh.
- **R94. The device's compute passes and pipelines, indirect draws, buffer copies and readbacks, and the graph's room
  for them, are a seam of wave 0 (S0b), added to the plan.** A gap in the design's table.
- **R95. One layout revision a wave.** Revision 11 lands in wave 0 with everything the kinds need (below); a task
  that finds it short says what is missing and the coordinator adds it to the next wave's revision.
- **R96. A kind hands the passes draw records; it does not edit them.** Wave 0 adds `passes/kinds/`: for a view and
  for a shadow row a kind gives kind-neutral records (vertex streams, pipeline key bits, where its instances come
  from: packed on the CPU or culled on the GPU; a direct or an indirect draw; a sort key and a bind group of the
  draw's own, which CM5's sorted queues and the lightmaps will need). `gbuffer.rs`, `colour.rs`, `shadows.rs` and
  `local_shadows.rs` draw records. After wave 0 the coordinator alone edits `scene.rs`, `passes/mod.rs`,
  `sources.rs`, `pipeline/keys.rs`, `graph/names.rs`, `frame/hooks.ts`, `parts.ts`, `cannotDraw.ts` and
  `CoreRenderHost.ts`; `gbuffer.rs` and `colour.rs` have one named owner a wave (the table below).
- **R97. Every kind warns until it is drawn:** wave 0 adds cannot-draw rows for clusters, impostors, static blocks,
  HLOD proxies, LOD crossfade and morphs; each row goes at its task's merge.
- **R98. Vertex colours are D3′'s** (the vertex stages), their host half (`meshBytes.ts`) a leaf of it.
- **R99. Material overrides are D21′'s** (as §5.5 names them). Lightmaps are decoded and bound by D5a and D21′ and
  received in CM4; the `lightmaps` row stays until CM4.
- **R100. Casters whose material moves the shadow, and blended prepass casters, are D5a's.**
- **R101. Each local light's map at its own size is task C20 (about 1 day, est.), first in wave 1;** it says whether
  sizes are an array a size class or an atlas, by what Babylon's maps are.
- **R102. Timing:** the milestone times its two rows at the exit; F12 reads the frame's draw counts, indirect draws
  included (S0b).
- **R104. The lit draws of clusters, crowds, impostors and skinned meshes (§5.5's 2 days on D3′) move to the kinds'
  own tasks** (D8b′, D8c′, D14): D3′ comes before them.
- **R105. The worker is each kind's second half, task W12** (added, about 6 days, est., in two parts): new row
  tables in the packet (S0a), a mesh upload of several streams (W12a, wave 1), then palettes, morphs, cluster pages
  and readbacks, crowd buffers and terrain heights with a worker smoke case a kind (W12b, wave 3). The gap R90
  found once already.
- **R106. The `render-scene` crate is not CM3's:** moving the core's scene modules turns `FrameContext` inside out
  (16 sites) and no CM3 task needs it. It stays a carried item (task X1) for a quiet wave.
- **R107. Babylon is not the reference where it is wrong or unstable (the owner, 2026-12-26: "We shouldn't compare
  our engine against buggy Babylon behavior… implement a technically correct and stable approach or use guidance
  from unreal/unity/Godot (or even blender's renderer)").** It widens R103 from an argument to a rule with a tool:
  1. **A target where Babylon is shown wrong or not repeatable is marked "Babylon is not the reference"** in the
     harness (a named entry with the evidence: the run, what Babylon did), is no longer a "core vs Babylon" row,
     and **is judged against the scene** by a reference that owes nothing to either renderer (task **H6**).
  2. **The core's behaviour there is designed from first principles or from a confirmed Unreal, Unity or Godot
     technique,** named in the task's brief and in the code, never tuned towards Babylon's picture.
  3. Known entries today: **a point light's shadow faces** (Babylon decides from load to load whether a face is
     redrawn and saved; a face then lacks its static casters), **a spot or point map at first load** (empty in
     Babylon, CM2), **a caster Babylon's map lacks** (R103), **the shadows of a crowd's baked-animation and
     impostor tiers** (Babylon casts none: the core casts them, as Unreal's impostor and vertex-animated crowd
     meshes cast through their own depth draws: D8c′), **an impostor's dither under a non-temporal view** (fixed
     by B1 on Babylon's side; the core decides it a view, not a tier: D14).
  4. **The core's local shadow maps keep the design they have, which is the correct one and Unreal's:** a light's
     static casters are drawn once into a kept map and saved, movers are drawn over a restored copy every frame
     they move, and a map is redrawn when a static caster, the light or its range changes (Unreal's cached
     shadow maps for movable lights: static primitives kept, movable ones drawn over; Unity HDRP's mixed cached
     shadow maps are the same split; Godot redraws a light's map only when something in its range moved. To be
     confirmed from their sources or documentation by H6's brief before it is cited in code).
     Stable by construction: the same scene state gives the same map at every load (core against core: 0
     differences at every step of the cache sequence, measured).
  5. Babylon's own defect is not fixed by this build unless the owner asks: the path is removed at the cut-over.

### Rulings after wave 0's review (task S0e built 108 to 110; 111 and 112 are ruled, to build)

- **R108. A mesh's streams and the shader's locations are frozen** (`passes/kinds/streams.rs`; a note in
  `layouts.md` §12; no revision change). Locations: position, normal, UV as they were; COLOR 3 (the layout's colour
  slot), TANGENT 4, UV2 5; 6 and 7 reserved; **a kind's own stream 8 to 15**, a kind's varyings from 9. Vertex
  buffer slots are dense: 0 the interleaved buffer, then the mask's vertex-buffer streams in bit order, the kind's
  stream last (WebGPU wants a buffer at every listed slot). **JOINTS, JOINTS_8 and MORPHS are storage reads** (D14,
  R93), never vertex buffers. The worst draw: 5 buffers of 8, 10 attributes of 16. `mesh_alloc`'s `layout` carries
  the stream bits in its high 16 bits.
- **R109. The LOD crossfade is a template feature, not a kind** (one kind fills a pipeline's hooks): variant bit
  `GeometryVariant::FADE` from `batch_flags::FADE`, the threshold from the instance record (`tags.y`), the
  dither's index a view (view record byte 224) by the engine's rule: it moves only under a temporal resolve
  (`temporalDither.ts`), so it is fixed until CM6. D24 fills the host side and the rows; nothing of it is a chunk.
- **R110. Static blocks and HLOD proxies are not kinds:** they are drawables the mesh kinds draw (KEYs 15 and 16
  stay reserved). The shader key has its own seam (`passes/shader_key.rs`), which D2 fills. Row tables with
  handles on the host: 21, 23, 24, 25, 26, 28, 30, 31; bulk lists 22, 27, 29 (capacities and row counts in
  `CoreHost`). A kind's KEY, pass name and key range are tied by `tests/kinds_table.rs`; a kind that declares
  more passes than `passes_wanted` fails the frame by its own name; a device restore re-stamps the key table in
  place (a hundred restores had filled it and skipped draws silently); a full table posts `MemoryRefused` once.
- **R111. A kind's own data goes in group 2** (the instances' group, already a record source's) **at bindings 8
  to 11,** the layout chosen by the key's `kind`; the unread `DrawRecord.group` becomes up to four buffers the
  pass binds. A shared group for all kinds would pass 8 storage buffers a stage; a fifth group does not exist.
  Task **S0f** builds it in wave 1 (the seam's author), with the null device's vertex slots raised from 4 to 8,
  before wave 2's clusters, crowds and terrain need it.
- **R111a (S0f, as built).** A kind's own data are read-only storage buffers at bindings 8 to 11 of group 2, always
  vertex-visible, fragment-visible by a mask, `min_size` 0. A kind states one `DataLayout` (count ≤ 4) for every
  pass; equal statements share a layout, none means the family's own. `DrawRecord.data` names the buffers in
  order: a record a buffer short is left out, extra ones are ignored. A template keeps at most 4 storage buffers
  a stage as its own (WebGPU's default is 8 a stage). A statement past the limit fails the frame: `TooMany`, the
  kind's name, `data_layout`. The null device keeps 8 vertex slots a draw. A kinds table changed on a live
  device is unsupported.
- **R112. A kind's graph passes do not grow with the views:** a kind declares a number of passes that does not
  depend on the view count and loops the views inside `execute` (about 20 kind passes plus 4 a target set in the
  worst frame; a pass a view would reach about 180 with 16 views and starve the shadow rows of `MAX_PASSES` 256).
  The pyramid is one dispatch a view inside one pass. If kinds ever cost shadow rows, `MAX_PASSES` is raised.
- **R113. One scene, one shadow map (R107 applied to the core itself; found by H6 on the GPU, 2026-12-26).** What
  a kept shadow layer holds is a function of its box and its casters, never of the frame's history. Today a
  cascade is drawn from one of two lists: the still list tests the box's planes alone; the list of every caster
  (`draw.all`, when the cache decides a moved, short-lived view) also drops casters by the camera's shadowed
  sides (`render_plan` `shadows/mod.rs` `shadowed_sides`; `render-core` `casters/cascades.rs`). So
  `shadows3d`'s cascade 3 is 2 texels off the scene one way and 1,147 the other. **The rule:** a pass whose
  result may be kept, saved or read by another view tests the box's planes alone; the camera's shadowed sides
  are a cull for a layer drawn and used in that frame only (the movers' pass, an uncached view), where it
  cannot change a pixel the camera sees. A cascade drawn whole by its box is then marked drawn (kept), not
  forgotten, which saves the still redraw the next frame pays today. **Task C21** (Opus, about 1 day, est.),
  after D24 merges (`casters/**` is D24's this wave): the fix with a test of both histories giving one map,
  and H6's scene reference then expects one map, its two-list note removed. **As built (C21):** the pass of
  every caster draws the movers too, so a whole draw keeps its layer only when it drew no mover (a layer that
  holds a mover has no save to restore without it). Local faces of a light with no range take the camera's
  near and far, and are now keyed by them.
- **R113a. A kept pass's small-caster rule is a function of the layer (C21's finding, 2026-12-26).** The rule
  that drops a small caster used the eye's distance to the caster, and the eye moves within the guard while a
  layer stays kept: history again. For a cascade pass that may be kept (still or whole): a caster is kept when
  its radius is at least the tier's threshold times **the cascade's near split**, the nearest point that reads
  the layer (`render_plan::shadows::layer_big_enough`, used by the plan, the core and the harness
  reference). It is the same criterion, a shadow's angular size, taken at the nearest reader: a caster it
  drops casts a shadow under the threshold for every pixel that reads the layer, so no shadow the old rule
  meant to keep is lost. The moving pass and plain maps (drawn and used in that frame) keep the eye's rule.
  `shadows3d` at Medium drops 0 / 0 / 0 / 10 casters by cascade where the eye's rule dropped 0 / 0 / 1 / 2.
  **Corrected after the GPU run (the sentence on the moving pass above is withdrawn):** the whole pass draws
  the movers by the layer's rule, so a moving pass on the eye's rule put a mover near the threshold in the layer
  by one pass and not by the other. One rule a cascade, the layer's, for every pass of it (still, moving,
  whole); only a plain, uncached map keeps the eye's rule.
- **R114. The depth pyramid's first builder is D8b′** (wave 2), not F25 (wave 3): the clusters' late pass tests
  what the early pass rejected against the pyramid of the depth the early pass drew, so its first reader builds
  it (`kinds/pyramid.rs`: one dispatch a view inside one pass, the farthest depth kept, odd edges covered), with
  its header written as a contract. F25 reads it for instances and may extend it.
- **R115. D6's acceptance in CM3:** all twelve shader graph targets compile on the slot layer with the builtin
  tables swapped (text goldens beside Babylon's); a target is captured in the milestone that draws its pass.
  In CM3 that is the lit target; `unlit`, `physical`, `hair`, `skin`, `eye`, `decal`, the three sprite targets
  and `fog` capture with their own tasks (the design's "the 12 targets compile and capture" assumed passes CM3
  does not have).
- **R116. D18′ is the geometry outputs of hair, skin and eye.** Glass is transmissive, in neither scene pass
  until CM5 (`transparentMaterials`): it has no geometry output and leaves D18′. What the hair depth prepass
  does in a frame whose colour pass already tests depth Equal is ruled with D18′'s brief, from
  `babylon/hairPrepass.ts`.
- **R117. Wave 2 runs in two steps, with a second seam (S0h).** A read-only survey before the briefs found the
  six tasks could not branch on disjoint files: the templates carry no slot markers for plugin, graph or hair
  code and are one task's files; no shader or plugin registry exists; a material's values and textures 4 to 11
  are bound nowhere; a draw cannot bind a texture of its own; only one resolver may speak for a material.
  **S0h** (the strongest model, about 7, est.) builds those; **D8b′ runs beside it** (its files are its own
  behind the kind hooks, which S0h must not rename); D3′, D6, D5a, D8c′ and D18′ follow, briefed from S0h's
  API. S0g's audit covered the layout and missed the templates and the registry: R95's "one revision a wave"
  yields if S0h must announce revision 13. **The lesson, for wave 3: the survey of files and seams comes before
  the seam task, not after it.**
- **R118. Clusters take a second task, D8b″, after S0h merges.** D8b′ came back partly built (2026-12-26): the
  rows' layout and twin, the three culls' kernels and WGSL, the early pass's indirect draws (one a bin a view,
  geometry and colour, R104) and the depth pyramid (`pyramid.rs`, R114) are merged and inert; nothing is wired
  (`frame/clusterRows.ts` is not read by `worldRows.ts` or `viewRows.ts`, the `clusters` cannot-draw row
  stays) and no cluster draw has run on a GPU. It found revision 12 short in three places, which D8b″ owns:
  **(A)** no route for a cluster model's records or a page's bytes into the core (an export in `render-wasm`
  and a `CoreMemory` method; this is the wave's second layout announcement if S0h has not already made
  one, R95 yields as in R117); **(B)** an indirect draw carries no per-draw word (the workaround,
  `first_vertex = bin × 384` over a zero vertex buffer, is replaced or ruled kept in D8b″'s brief);
  **(C)** `gbuffer.rs` draws a kind's records once, so the late phase has nowhere to draw: a second geometry
  pass over the same targets (loads, no clear) after the pyramid, granted to D8b″ by name. Also left: the
  shadow cull and caster draws, streaming's read-back, the wiring, the browser case and the `clusters3d`
  station (about 10, est.). **The pyramid's contract for F25** (wave 3): `pyramid.depth`, f32 device depth,
  row 0 the top; level `l` is `max(1, size >> (l+1))`, the views back to back; each texel the farthest of its
  2×2 plus an odd edge's extra texel; valid from its pass to the frame's end (`Pyramid::valid`), last
  frame's before it. Babylon's 512×256 linear-depth pyramid and level-by-level queues differ by design
  (a view-sized device-depth pyramid and one depth-first walk an instance): not-the-reference entries are
  written with D8b″'s station, judged against the scene (R107). D8b″ runs beside step 2 if its files are
  disjoint from step 2's (`worldRows.ts` and `viewRows.ts` are the hotspots to settle in the briefs).
- **R119. The varyings' map.** `uv2` at location 9, the tangent at 10, a registered shader's or plugin's own
  two `vec4f` (`own0`, `own1`) at 11 and 12, a kind's from 13 (it was "from 9"; no kind uses one). The
  contexts gain `uv2`, `tangent`, `own0`, `own1`, `inst_st`. D3′'s part A.
- **R120. A shader's view values in CM3 are `view.time` and `view.size`,** in the view record's spare bytes;
  the main light's direction and colour are the colour pass's alone, so a graph's main-light nodes are
  refused by name until CM4.
- **R121. An instance's lightmap rectangle rides the instance record's two spare words** as 16-bit fixed
  point (no stride change, no pinned log moved for size). CM4's decode task measures it against full floats;
  a visible difference means a 160-byte record in CM4's revision (no quality is traded: the decode does not
  run until then).
- **R122. A plugin has its own values and textures:** a byte range of the material's block after the
  shader's and own slots among 4 to 9, filled by an optional `write` on its feature layer (D5a). S0h's
  registry refused them, and the survey found no real Babylon plugin portable without them.
- **R123. No unregister in CM3.** A shader's id is keyed by its content (a graph compiled twice takes one
  id); an editor session that recompiles past the cap of 256 is CM8's to solve.
- **R124. The hair depth prepass is no pass in a core frame** (R116's question): the geometry pass and the
  colour pass's `Equal` test already shade each pixel once. `kinds/hair_prepass.rs` stays a stub; scene bits
  21 to 23 stay reserved. Babylon tests less-or-equal after its prepass: a note for the comparison, not a
  defect of either.
- **R125. The crowds' bakes ride host buffers** (`CrowdArchetype.clips` holds a host buffer's handle); the
  cards' atlas is the impostor material's own texture. No export, no column. The skinned tier uses the
  crowd's own palettes and does not wait on D14.
- **R126. An indirect draw's per-draw word stays `first_vertex` in steps** (R118's B) for clusters and crowds
  in CM3: same picture, no shared file. Its replacement by `first_instance` (the feature Babylon's crowd path
  already requires) is a wave 4 item, measured.
- **R127. Step 2 is six tasks at once** (D3′, D5a, D6, D18′, D8c′, D8b″), cut from a second survey made
  before the briefs ([the survey](2026-12-core-frame-cm3-wave2-step2-survey.md)). D3′ lands a contract first
  (its part A: R119 to R121's names, frozen in the briefs); D5a's lightmap inputs, D6's varyings and D18′'s
  tangent merge it when they reach it. R115 is corrected: the graph's twelve targets include subsurface.
  Hashed cutout has no Babylon control until CM6's TAA: it is judged by a unit oracle and against the scene.

- **R128. A kind reads the frame's host buffers from `Setup` (D8c′'s gap in R125, 2026-12-27).** A kind could
  not look a host buffer up: only the passes that bind a material read `kinds.host_buffers()`. `Setup` gains
  `host: &[HostBuffer]`, copied once a frame in `passes/mod.rs` before the kinds' setup; a kind resolves the
  handles it holds there and keeps what it resolved. Refused: a `take_host_buffers` hook handed down the kind
  table (it reaches only the kinds after the registry, silently, and adds a method where D8b″ adds its own).
  Granted to D8c′ by name: the one field in `kinds/mod.rs` and the copy in `passes/mod.rs`.
- **R129. A crowd's casting agents are movers to the shadow plan (D8c′, 2026-12-27).** The plan learns what
  moves from `CasterFeed` alone, which only the casters stage fills: a cascade of still drawables was kept and
  a crowd in it cast nothing. One call in `casters/mod.rs` after `motion.begin` feeds each live archetype's
  casting agents' box (R107 item 4: movers over the restored copy; the layer's small-caster rule, R113a).
  Refused: forgetting the layers each frame (still casters redrawn, the shadow a frame late). Granted to D8c′
  by name. **Amended the same day:** the feed keeps last frame's boxes (one fixed-size field, `crowds`, in
  `CastersState`) and feeds them as touched, so a crowd that leaves a spot light's reach, is hidden or is freed
  clears its shadow (a spot map redraws only when a box touches it; `casters/motion.rs` does the same for
  drawables); "last frame" is counted by the stage's `tick`, as motion counts it, so a refused `frame_begin`
  drops nothing. D14's skinned meshes will want the same feed in wave 3: the survey before wave 3 asks whether a
  kind-neutral feed replaces the direct call.
- **R130. Which of a crowd's tiers cast is the plugin's to say, not the core's (D8c′'s merge, 2026-12-27).** The
  core draws and culls a shadow for any agent marked `CASTS`, on every tier, and its tests cover all four. The
  crowds plugin marks tiers 0 to 1 (`crowdShadows: "near"`) or 0 to 2 (`"all"`), as ADR 0786 §4.6 and the public
  documentation say: a quality setting of the product, not a defect of Babylon's, so R107 item 3 does not reach it
  and the plugin is unchanged. A tier setting that casts the animated and card tiers is a product decision with
  its own record, when someone wants it. The not-the-reference entry written ahead for `crowds3d`'s shadows left:
  both renderers cast the same agents there, and an entry needs a run's evidence.
- **R131. An authored colour is decoded with the sRGB curve, not a 2.2 power (the step's review, 2026-12-27).**
  The material rows, the light rows and the clear colour decode a hex colour as `pow(c, 2.2)`, copied from Babylon;
  a texture of the same colour is decoded by the GPU with the exact curve, and so is a shader graph's colour
  (`core/colorSpace.ts`), so one hex differs between a lit material, its 1 by 1 texture and a graph. The exact
  curve is the correct one and Unreal's (R107: Babylon is not the reference). **Applied in wave 3, after step 2's
  GPU batch** (so the batch judges the six tasks against Babylon without it), in one change with one function,
  its colour rows' differences against Babylon recorded as a not-the-reference entry from that run.
- **R132. A kind that deforms a vertex itself does not run a material's vertex code until the seam lets the slots
  see the deformed vertex (the step's review, 2026-12-27).** The crowd kind (and, to be checked by D8b″, the
  cluster kind) writes position, normal and motion from its own records after the vertex slots, so in a view a
  graph's Vertex Offset did nothing, and in the shadow the offset was applied in world space: surface and shadow
  disagreed. Until wave 3's seam (the kind hands the slots the deformed vertex and its matrix, and the varyings
  come from the slots' result: D14's skinning needs the same, so the survey before wave 3 designs it once), **a
  material with vertex code on such a kind draws and casts as that kind without the vertex code, said once by
  the material's name**; its fragment code runs as on a mesh.
  **Amended 2026-12-28 (FX1's report):** leaving the whole vertex code out also leaves `own0` and `own1` at 0,
  which skin, the eye and a graph's object-space position and normal nodes read in the fragment stage: a crowd's
  characters are the materials most likely to be skin and eyes, and in views those varyings were written before
  (from the model's undeformed vertex). So the rule is narrower: **on such a kind a material's vertex code runs,
  in views and in the casters alike, for the varyings it writes; the kind's own position, normal and motion win
  in both** (the caster does what the scene pass does: the kind writes them after the slots), so a displacement
  is not applied anywhere, surface and shadow agree, and that is what is said once by the material's name. What
  the vertex code is shown stays the undeformed model's vertex, and the matrix it is shown is the kind's to fix
  where that is a small change in the kind's own files (the agent's matrix); the deformed vertex is wave 3's
  seam.
- **R133. Clusters' shadows in the cascades are a task of their own in wave 3, D8b4; until it merges a clustered
  instance casts by its plain mesh and its LOD levels** (D8b″'s report, 2026-12-28: its part 4 was not built).
  Babylon draws cluster casters into the sun's cascades (`babylon/clusterShadows.ts`: each cascade a shadow view of
  the cluster cull, the error one shadow texel, one shared bin for opaque surfaces and one a cutout material, twice
  for still and moving casters), and Unreal draws Nanite into its shadow views the same way, so the core does too.
  What the task needs that no file has yet, settled in the survey before wave 3 and not in the task: shadow rows
  the planner flags as holding clusters (`render-plan/src/shadows/**`); the shadow culls declared by the early kind
  before the shadow passes (a cull set up before its buffers exist is refused today: `CreatedAfterUse`); the
  casters' still and moving bits handed to a kind (kept cascades, R113); **room by what the frame's shadow views
  asked for last frame, from one pool, and not a fixed share a view** (a fixed share is about 4.8 MB a view, 77 MB
  at `VIEWS_MOST`); the level by the layer's texel (orthographic: no distance). The casters' templates also need
  a hook after the slots, so a kind's position wins there as it does in the scene passes (R132 as amended; FX1b
  builds it for crowds). **No warning is owed meanwhile:** the shadow is drawn, by geometry within the LOD
  levels' error of the surface. The `clusters` cannot-draw row is gone with D8b″'s merge; `virtualShadows` names
  the design's page raster (D8b‴, stage d3), which is where virtual maps are first drawn.
- **R134 to R140. Wave 3's rulings (2026-12-28, the answers to the survey's questions C1 to C8, each by the
  design's goals and Unreal's practice).** **R134:** R132 stays through wave 3: a material's displacement does not
  move a crowd's or a cluster's vertex (their culling boxes and kept shadows would have to allow for it); a gap
  recorded for CM4. **R135:** F25 culls no casters: the CPU's caster lists are exact and the kept layers need them
  exact. **R136:** terrain chooses its patches a cascade, by the shadow's texel (R113 holds: one map a scene).
  **R137:** a kept shadow layer whose clusters' or terrain's pages are still arriving is redrawn until the pages
  it wanted were all present once, then kept. **R138:** skinned meshes keep a previous position (motion vectors
  are not traded for memory). **R139:** an occlusion answer a frame late is accepted for plain meshes (no second
  late pass). **R140:** shader registrations, host passes and cluster bytes in the worker are W12b's (the worker
  draws what the page draws). Open until W12b's brief (C5): whether render features run in the worker in CM3.
  **R141 (S0i's question):** the clusters' shadow counters are words 0 and 1 of `Diagnostics.reserved_kinds`,
  read by index; they are named when the layout is next revised for another cause (S0i moved no layout: there is
  no revision 13). **R142 (D22's question):** the two documented shared uniforms (`uniforms.uMycoTime`,
  `uniforms.uMycoResolution`) are rewritten with nothing said: they are the names a project is told to write and
  no other is published (the design's "each rewrite is reported" waits for the owner's word on publishing the
  new names, D22's open decision); Babylon's five reachable names are said once with file and line.
  **R143 (W12b part a's gaps):** the worker draws what the page draws (R140), so **W12b part b moves the worker
  protocol to 13, once** (the freeze at 12 kept step 1's tasks apart; part b is `worker/**`'s one writer in step
  3): `framed` carries the clusters' page marks (so streaming is by the view, not coarsest first), their
  counters, the passes that ran (`HostPasses.ran`) and the textures and cluster pages still waiting (so a paused
  World is asked for their frames); an upload carries the clusters' pixel error; a cluster mesh whose records
  the worker refuses is drawn by its plain mesh, as the page path draws it. With `palette` and C5.
  **R144 (the vertex seam's question):** K20 is closed as not built: no engine path gives a crowd an
  object-space normal map (Unreal has none on a deforming mesh; Babylon's turns by the mesh's matrix too), and
  the contract gains a member for a pose's turn when a path needs one.
  **R145 (Q34's question):** an allocation's first try stays optimistic (written and drawn as today; the
  answer comes one to three frames late and only a refusal costs those frames): holding every upload back for
  an answer that is almost always yes would delay every mesh and texture. Later tries are held until answered.
  **R146 (F25's questions):** orthographic views are not culled on the GPU in CM3 (they stay `SEEN_ONLY`; noted
  for the frame's later milestones); the holes R139 accepts are the ones F25 lists as not bounded (an occluder
  that moved, vanished or faded, a nearer edge, a pyramid two frames old), each for one frame.
  **R147 (found when the cull was turned on, F25b):** in a view the GPU culls, an instance the CPU's occlusion
  hides is **not listed** (it was listed for the GPU's test alone, the ABI's revision 2 note). Both tests apply,
  the CPU's first, as Unreal's primitive occlusion precedes its instance culling: the CPU's answer is of this
  frame and costs nothing more, while the GPU tests no instance that moved and nothing in a view's first frame,
  so "the GPU alone" drew every moving thing behind a wall that the CPU had hidden before the switch.
  `pass_flags::SEEN_ONLY` then only says who draws a `GPU_CULLED` range. No layout change.
  **R148:** a culled draw's region is bound from its first record **to the buffer's end** (the arguments bound
  what a draw reads), so a group is found again wherever a region starts where one started before; a group a
  region with the region's length in its key (F25b as built) made a group whenever a batch's listed instances
  changed. A dynamic offset (no group at all) changes every kind's group 2 layout and needs room past the last
  region: not taken now; the count of groups a turning camera makes is measured by a test, and the question is
  open again if a GPU shows the calls cost.
  **R149:** a kernel whose absence only means "nothing is culled" (the pyramid's for the cull, the cull's) is
  started after every pipeline a picture needs: the first picture comes no later with the cull than without.
  **R150:** a skinned or morphed batch is not `GPU_CULLED` in CM3 (the cull's kind draws a mesh's own buffers;
  such an instance moves, so the GPU would not test it anyway): the CPU's occlusion hides it, the mesh kind
  draws it.
  **R151 (D8b4's question):** a cluster's error in a shadow view is held to one texel of the map, not divided
  by the tier's LOD bias (Babylon divides): a shadow's detail is the map's, and a bias that coarsens the view
  on a low tier already has a coarser map; Unreal's virtual shadow maps cut clusters by the map's texel too.
  **R152 (D17a part 2):** the details' gusts take an integer hash of the instance, not Babylon's fraction of a
  large sine, which differs between devices (R107): a core picture's bent grass is not compared with
  Babylon's where the wind blows and the clock runs, only with itself (`terrain3d`'s README says where: the
  right half, in the run whose clock is not 0; no entry of the no-reference table, which is by whole target).
  **R153 (W12b part b, C5 decided):** a render feature runs whole on the page; only what it says (rows,
  uploads, settings) crosses to the worker. No feature code runs in a worker.
  **R154 (D14 part 2):** two levels crossfade by the pixel's dither rank against the view's fade value, the
  outgoing side with the complement, so the two coverages are exact complements at every pixel; a hash of the
  rest position (K30) is the hashed cutout's and cannot make two different meshes complementary. An impostor's
  card casts nothing: the last mesh level casts for it (as the old path), so a kept layer stays true.
  **R155 (wave 4, the exit's text):** glass is not in CM3's exit: R116 moved it to CM5, and the scope line
  above still names it. The exit entry says so; the scope line is read with this ruling.
  **R156 (wave 4, K48 and K-c):** the core's counters and stage times that have no key on
  `Graphics.frameStats` are read by tools and specs from the surface's diagnostics, the core's own part
  (`World.render.diagnostics().features.coreFrame`, `@internal`, an open bag the core's module already types
  as `CoreFrameDiagnostics`; the timing tool reads it today): `counters` (the seven of `Results.ts`
  `DRAWN_COUNTERS` by those names, with `meshesHeld` and `texturesLive`), `stagesUs` (the plan's twelve by
  name: `log`, `bounds`, `cull`, `lists`, `streams`, `casters`, `occlusion`, `lod`, `lights`, `skin`, `gpu`,
  `pipeline`) and `passUs`; the same three on a worker surface's part. No key is added to
  `Graphics.frameStats`: that stays the owner's, with a decision record.
  **Corrected the same day:** this is for the tools under `tools/` (the timing tool and the comparison
  harness), **not for Playwright specs**: `tests/e2e/README.md` and CLAUDE.md forbid a spec to read the
  renderer's diagnostics from a page, and the first wording here let X4 do it. A spec proves a kind by
  captures and the keys `Graphics.frameStats` has; a kernel's counter is seen by a spec only if the owner
  gives it a public key.
  **R157 (wave 4, a fixture a kind):** the two kinds the survey found without a fixture (a plugin's surface;
  a mesh level fading to another mesh level, and a cell fading with its HLOD proxy) get one each, and every
  kind the core draws gets a page case and a worker case in the smoke specs. R131 merges before the exit's
  pictures are taken (it is wave 3's step 4), after the GPU run of the commit before it.
  **S0i merged 2026-12-28** (`layouts.md` section 18 holds its frozen names and the vertex
  contract as corrected against the code); C5 goes to W12b part b.

**Wave 1's grants in the coordinator's files (R96), by name:** **C20:** `graph/names.rs` (the local map sizes and
formats and their tests) and `local_shadows.rs`; nothing in `colour.rs` (no local map is read there until CM4);
a new shadow name lowers `MAX_OWN` in `scene.rs`: it says so and the coordinator makes that edit. **D2:**
`passes/shader_key.rs` whole, and the `key`/`parts` functions of `gbuffer.rs`, `colour.rs`, `shadows.rs`,
`local_shadows.rs` (after C20 merges). **D24:** `casters/**`, `occlusion/**`, `passes/geometry.rs`. **S0f:**
`scene.rs`'s draw binding, `caster_draws.rs`, `kinds/mod.rs`'s record, the group-2 layouts (the local
caster's after C20 merges).

## Hotspots and their fixes

| File | Tasks that would edit it | Fix |
|---|---|---|
| `render-abi` tables, `abi.generated.ts`, `layouts.md`, the revision's tests, `Results.ts`, the packet's table list | ten tasks | S0a: revision 11 (R95); then the coordinator |
| the device crates, `graph/**`, `pipeline/manager.rs`, `render-wasm`'s exports | D8a, F25, D2's link | S0b; then D8a alone in wave 1 |
| `passes/mod.rs` (the dispatcher, `copy_pass`, the draw count) | S0b, S0c, every new pass | S0b until it merges, then S0c, then the coordinator |
| `passes/scene.rs`, `pipeline/keys.rs`, `sources.rs`, `graph/names.rs` | every kind, D2, F25 | S0c: records, the key's width and its kind and stream bits frozen, stubs; then the coordinator |
| `gbuffer.rs`, `colour.rs` | D2's link, D3′, F25, S0f | S0c and S0e in wave 0; D2 (its key functions) and S0f (the group-2 layout) in wave 1, S0f merging first; D3′ in wave 2; F25 in wave 3 |
| `shadows.rs`, `local_shadows.rs` | C20, D2's link, S0f, D5a, F25 | C20, then S0f, then D2 in wave 1 (each merges before the next touches them); D5a in wave 2; F25 in wave 3 |
| `geometry.wgsl`, `caster.wgsl`, `local_caster.wgsl`, `colour.wgsl` | D2, D3′, D5a, D6, D18′, the kinds | D3′ the single writer from wave 2; a kind's vertex or fragment chunk is its own file behind S0c's hooks; the fade is the template's (R109) |
| `frame/materialRows.ts` | D21′, D6, D5a, D18′ | D21′ owns it; the others deliver resolvers through a port it declares |
| `frame/worldRows.ts`, `meshBytes.ts`, `worker/**` | D24, D14, D3′'s leaf, W12 | D24 owns `worldRows.ts` and `meshBytes.ts` in wave 1 with W12a on `worker/**`; `meshBytes.ts` is D3′'s leaf in wave 2, D14's in wave 3 with W12b on `worker/**` |
| `batch/**` | D24, D8b′, F25 | D24 in wave 1, D8b′ in wave 2, F25 in wave 3 |
| `tools/render-core-frame/` shared code (`stations.mjs`, `expected.mjs`, the page scripts) | every kind's station | H5 owns the shared code; a kind's task adds one station file |

**Revision 11 carries:** vertex streams as a mask (tangent, joints and weights of 4 or 8, a second UV set, colour)
beside the eight layouts; the skinned output stream and the morph table; terrain rows; static block and HLOD rows; an
occluder role for proxies; indirect and GPU-culled flags; the shading model in material rows; names for the new
passes; diagnostics counters (decoded in `Results.ts`); the new tables in the worker packet's list.

## Waves (every task lead is Opus unless it says otherwise; day figures are estimates)

**Status (2026-12-26): waves 0 and 1 are closed** (wave 1: C20, S0f, D8a, D21′, D24, W12a, H6 with H5, D2, C21,
F-A, F-B merged; the checks in the log). **Wave 2's step 0** ([its briefs](2026-12-core-frame-cm3-wave2-step0-briefs.md)): S0g, R97b, H7, D24b, E1, C22, O1,
C23, T1 merged and the step closed (the batch in the log). **Wave 2 runs in two steps (R117;
[its briefs](2026-12-core-frame-cm3-wave2-briefs.md)):** S0h beside D8b′, then D3′, D6, D5a, D8c′, D18′.
**Step 1 is closed (S0h, D8b′'s first half); step 2 has D3′ part A merged and its six tasks relaunched in a cloud
session on 2026-12-27** (the owner's computer went down with them running; the log's entry and the briefs' section
"Step 2 relaunched in a cloud session"). **All six are merged (D18′, D3′ part B, D5a, D6, D8c′, then D8b″ on
2026-12-28 without its shadows: R133), and the step's reviews found enough to run two fix rounds before its GPU
batch ([the register](2026-12-core-frame-cm3-review-findings.md): FX1, FX2, FX3, FX7, FX8, FX10 merged; FX1b, FX4,
FX6, FX11 building; FX5, FX9 and the registry's blocks queued). The step's GPU batch is owed on the owner's backup
laptop, once, after the fix rounds.**

**Wave 0, the seams.**
- *Step 1, in parallel:* **S0a** revision 11 (about 3). **S0b** (about 8; the strongest model: one trait across wgpu
  and the null device): compute passes and compute pipelines (device and pipeline manager), indirect draws, buffer
  copies and readbacks (in a worker through its frame answers), the exports; in the graph, buffers as resources,
  resource sets wider than 64 (as G1 widened the pass sets, with tests at 64 and 65) and buffer copies; the draw
  count takes indirect draws. **S0d** the fixtures by their generators, two tasks: `instances3d`, `skinned3d`,
  `terrain3d` (Sonnet, about 3); `static3d` (the editor's partition and HLOD build), `impostor3d` (Babylon's baker),
  `clusters3d`, `crowds3d` (about 6). **T1** the sampled zero-allocation tests' one rule (Sonnet, about 1).
- *Step 2, after S0a and S0b:* **S0c** (about 7; the strongest model): the kind table and its draw records in all
  four passes (R96); the dispatcher stepping pass by pass, so a kind's passes sit where the frame needs them; the
  pipeline key's width and bits; stubs and key ranges for skin, cull, pyramid, clusters early and late, the cluster
  and crowd shadow culls, crowds, terrain and its details, the hair prepass; the vertex and fragment hooks; the
  scene's pass count told to the shadow budget. The coordinator: the cannot-draw rows (R97) and one failing host
  test a kind on the null build.
- **The pilot is step 2:** if the records cannot carry D24's static blocks, D14's skinned stream and F25's indirect
  draws without an edit of a pass file, the table is wrong and is fixed before wave 1 branches.

**Wave 1.** C20 (merges first). D2's rest and its link into the pipeline cache (the strongest model). D8a on S0b
(the strongest model). D21′. D24 (static blocks, HLOD, instanced meshes; the mesh arena of several streams a mesh
on the host over R108's slots, and `mesh_free`; the crossfade's host side and rows, R109). **S0f** (R111; the
strongest model; about 2). W12a. **H5** the harness follows indirect draws and owns
the shared code for stations a kind. **H6 (R107; Opus; about 4 raw days, est.)** the harness's scene reference:
for a fixture whose casters are boxes, planes and the other built-in shapes, the depth each shadow map texel
must hold is computed in Node from the scene file, the light and the map's projection as the core states it (a
ray against the shapes, the map's own depth encoding and bias stated, a tolerance at silhouettes of one texel),
compared with the core's captured layer; "Babylon is not the reference" entries by target with their evidence;
the report's verdict for such a target is "equal to the scene" or the count of texels off. First users: the sun's
cascades and plain map (where Babylon also agrees: the reference is checked against both), then the spot map
and the six point faces at every step of the cache sequence.

**Wave 2.** D3′ (with vertex colours). D6. D5a (Sonnet leaves for the plugin text; R100's casters). D8c′ (with its
lit draws). D8b′ (with its lit draws; the strongest model: streaming, the pool, the late pass). D18′ (Sonnet lead;
with the hair prepass).

*Wave 2's step 0 and additions (ruled at wave 1's close, 2026-12-26, from D2's and D8a's reports and the wave's
review; day figures are estimates):*
- **S0g, the seam before the wave branches (the strongest model, about 4).** Without it no draw can carry a
  shader of its own and no host can declare a pass. **Layout revision 12**, audited first against what D3′, D6,
  D5a, D8c′, D8b′, D18′ and wave 3's tasks name in the design so that the wave needs no second revision:
  `Material.shader` and `Material.keywords` (and the columns D18′'s list names: anisotropy and mip bias, the
  per-texture transform, if the audit confirms them), D8a's pass record moved into the layout crate, a named
  key range for host passes, the error-code counter `Results.ts` waits for. From F-B: the dynamic-offset
  alignment as a constant of the device seam, and a size for a buffer a kind gives (`Source::Given`). Then the links D2 left: the
  material's shader words in `DrawRecord` and `Of`, `Kinds::shaders()`, a `KeyTable` iterator for the key
  export. Then the host: `CoreMemory.ts`'s types for the three pass exports, `CoreRenderHost.passes` (the
  design's `PassHost.declare`; a worker refuses by name until W12b), `CoreHost.meshFree`. Proof: a registered
  stand-in shader with a keyword draws through a material row on the null device in all four passes, and a
  host pass declared from TypeScript runs.
- **R97b (Sonnet, about 0.5), beside S0g:** the four cannot-draw rows seen on the GPU in wave 1 are removed
  (`staticBlocks`, `hlodProxies`, `lodCrossfade`, `materialOverrides`: `cannotDraw.ts`, `worldScan.ts`
  and their tests).
- **H7 (Opus, about 2), the review's finding 3:** the scene reference's independent check. A fixture row with
  zero bias and planes at hand-computed distances (the depth each texel must hold written down by hand in the
  fixture's README), and the bias and cascade fit transcribed from the design's text by an agent that is told
  not to read the core's shaders; where the two disagree with the reference's copied formulas, the finding is
  reported, not reconciled.
- **D24b (Opus, about 3), what D24 left:** the HLOD proxy's occluder geometry fed (PROXY occludes nothing
  today); the approximate proxy's baked atlases bound; a proxy's fade written without a block-table write a
  frame (the review's finding 4: any block write re-lists the whole World, also at every render-origin move);
  `LODGroup.fade` alone taking effect at once. It owns `batch/**` for these lines **before** D8b′ takes
  the folder (D24b merges first), and `frame/hlodRows.ts`, `staticBlockRows.ts`.
- **E1 (Opus, about 1), the engine, both renderers:** the HLOD fade-in hole (a cell's objects hide at once
  while its proxy's opacity ramps; Unreal dithers the two in complement): the selection keeps the cell's
  objects drawn, fading out, until the proxy is opaque. Outside `src/engine/render/`; not navigation.
- **C22 (Opus, about 1), from H7's findings:** the plain sun map snaps and sizes its normal bias on the drawn
  texel (it is drawn 1.2 times wider than the box it was snapped on: a shimmer inherited from Babylon); softness
  0.6 falls in the kernel ADR 0688 names; the shadow constants the design never stated are written down, each
  judged "right on first principles" or "Babylon's value".
- **O1 (Opus, about 2), a gap D24b found:** the whole core frame runs no occlusion (the core's software
  occlusion ran only for Babylon's draws). Switched on with today's occluders, tier rule and conservative
  rules; HLOD proxies occlude through the same `Occluders`; the frame stats' occlusion figures filled. F25
  (wave 3) then adds the pyramid on top of it.
- **C23 (Opus, about 1.5), a report from O1 to check:** with an `LODGroup` in the World the null build draws
  no sun map, and a sun map's casters are a static block's only. Reproduce first; fix at the cause.
- **T1 (Opus, about 1.5):** three worker tests that fail under load and pass alone (the several-streams case
  at its third sighting): the cause found and fixed, in the product if an id depends on arrival order.
- **To wave 3 from this step:** W12b carries occluder declarations in the worker's packet (a World drawn in a
  worker hides nothing until then); the block rows' fade twins read E1's `cellFade` (with D14's dither).
- **For the owner, not built:** `Graphics.frameStats` occlusion figures (`occlusionTested`, `occlusionCulled`,
  `occluders`); the depth bias applied once in every map kind and the point face's depth term
  `(d − near)/(far − near)` (C22's two "Babylon's value" constants, to decide with CM4's receiving side).
- **To see, not to build:** C20's map sizes at Low, High and Ultra (a harness run a tier at the wave's close);
  the two tests that failed once under load (`worker/pageFrame.test.ts`'s sampled allocation case, the
  worker's device-loss case) get a task at their next sighting.

**Wave 3.** F25 (the strongest model: the pyramid, an answer a frame late, casters). D14 (the strongest model:
compute skinning, morphs, impostors, their lit draws). D17a. D22 (Sonnet lead). W12b.
**The survey of its files and seams (2026-12-28):** `2026-12-core-frame-cm3-wave3-survey.md`: a seam task first
(S0i), then the vertex seam with F25, W12b's first part and D22, then D14, D8b4 and D17a; R131 last and alone.
Its briefs: `2026-12-core-frame-cm3-wave3-briefs.md` (S0i's written after the GPU batch's first pass, the rest
when S0i merges).

**Wave 4, the exit.** F12; F11's two rows; the comparison kind by kind; the review's fixes; the exit entry; the merge.

Each wave ends with an independent review of where its branches meet and the smoke spec, grown by a case a kind.
Every brief that may add a test names the import guards among its checks.

## The dependency chain, with waves as barriers

S0a and S0b (8) → S0c (7) → D2's rest (11) → D3′, D5a, D6 (10) → D17a (12.5) → F12 (3): about 51.5 raw days
(est.). The pure chain inside the design's table is D2's rest → D3′ → D17a, 30.5.

## Estimates and what to watch

- Raw days (est.): the design's 123.5, less D2's built 6.5, plus the added tasks (S0a 3, S0b 8, S0c 7, S0d 9, T1 1,
  C20 1, H5 3, W12 6): about 155. CM1 ran at about 1.3 human-days a raw day and CM2 at about 1.5 with a third of its
  days in unplanned join tasks: **about 200 to 240 human-days (est.)**.
- By the code's size D8c′ (2.5 days for about 2,600 lines of Babylon's and the engine's crowd code), D8b′ (9 for
  about 6,400) and D14 (7.5) are the figures most likely to run over.
- Not checked: `api-and-models.md` §6's acceptance text for D2; whether D22's editor report needs a decision record;
  whether the engine's skinning kernel's source can be reused from Rust.

## For the owner

- H4's commit (the harness's one-cascade set and its fix for Babylon's render bundles) was refused to its agent by
  the permission system and is held; H5 starts from the harness without it.
- No public API change and no new dependency is expected in CM3.

## The independent review (2026-12-26), and what was done

A read-only agent that did not write the plan checked it against the code. Fourteen findings, all taken:

1. The kind table did not cover F25, and `gbuffer.rs` and `colour.rs` were in no table: R96 rewritten (draw records
   with an instance source, an indirect form, a sort key, a bind group); both files given an owner a wave; F25 moved
   to wave 3.
2. The graph's 64 resources are nearly used: S0b widens them.
3. The dispatcher runs a module once: S0c steps pass by pass.
4. Pipeline keys have no room and compute pipelines no home: S0c freezes the key, S0b adds compute pipelines.
5. No task carried the kinds' bytes to the worker: W12 (R105).
6. R93 misread `skin/mod.rs` (the palette arena, not a stub): corrected; D24's arena holds several streams.
7. D3′'s added lit draws came before their kinds: R104.
8. The chain was longer than stated and the crate move sat on it: recomputed; the move is off the plan (R106).
9. S0b's scope had gaps and met S0c in `passes/mod.rs`: named, and ordered.
10. S0c's stubs were short and there was no fragment hook: added.
11. The fixtures were underestimated and no one taught the harness each kind: S0d split and resized; H5 owns the
    shared code; each kind adds its station.
12. Wave 1 collided (C20 and D2 in `local_shadows.rs`; D24's fade in the shaders): ordered; the fade behind the hook.
13. Estimates low: the range restated.
14. Revision 11's counters had no decoder's owner: S0a owns `Results.ts`.
