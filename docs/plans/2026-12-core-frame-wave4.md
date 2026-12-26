# The core frame, milestone CM1, wave 4: the brief

Wave 4 of [the core frame's plan](2026-12-core-frame.md) (section 10): task F5, then CM1's exit (the coordinator's).
The agent reads this page from the top. The sections "First", "Read before you write", "Rules", "Checks you run" and
"Report" of [the wave 1 page](2026-12-core-frame-wave1.md) bind this wave too, with the changes of
[the wave 2 page](2026-12-core-frame-wave2.md)'s and [the wave 3 page](2026-12-core-frame-wave3.md)'s first
sections.

## What wave 3 left

- **The geometry pass draws** (`passes/gbuffer.rs`): every camera view's `depth` and `gbuffer.*` from the core's
  lists, each view in its own rectangle of surface-sized targets cleared once, following the cull an instance,
  the variant following the material (opaque or cutout, two-sided, the texture maps a row holds), mirrored
  instances drawn with the front face turned. Its view, material and instance records and bind groups are groups 0
  to 2 of the geometry template (`render_shader::geometry`). Transparent and transmissive surfaces are not drawn
  (CM5).
- **The lit fragment** (`native/render/shaders/colour.wgsl`, `render_shader::COLOUR_SOURCE`): the opaque lit
  fragment over the geometry template's surface (`#include <geometry>` with `GEOMETRY_LIBRARY`), Babylon's PBR
  terms, one directional sun, a hemispheric ambient light, emissive; entry `colour`, one `vec4f` at location 0
  (linear HDR). Groups 0 to 2 are the geometry template's; **group 3** is new: binding 0 the `Lighting` uniform
  (64 bytes: `sun_direction` xyz the direction the light travels and w its radius; `sun_radiance` rgb colour times
  intensity and w 1 or 0 for the specular term; `ambient_direction` xyz a unit vector; `ambient_radiance` rgb),
  binding 1 `environment_brdf` (`texture_2d<f32>`: Babylon's BRDF table decoded from RGBD, one level, row 0 at
  roughness 0), binding 2 its sampler (bilinear, clamped). `shadow` is 1 (CM2's slot); the sky and image-based
  light are CM4's slot. Compose it with `compose("colour", COLOUR_SOURCE, &variant.defines(), &[(geometry::MODULE,
  geometry::SOURCE)])`. No Rust constants exist for group 3, the entry's name or the block's size yet.
- **The colour pass is a stub** (`passes/colour.rs`): it creates `scene_colour`, clears it, and loads the geometry
  pass's `depth` where that pass is in the frame (`GraphState::created`), which also keeps the geometry pass from
  being culled.
- **The frame graph** (D1's first part): history and persistent textures, culling (a pass whose outputs nothing
  reads is culled from a frame that presents), aliasing, pass kinds and phases.
- **Material textures**: the core's texture table (`gpu/textures.rs`; `gpu.material_binding`), mips made on the
  GPU; the engine's source decodes, shares and counts them (`frame/materialTextures.ts`).
- **Layout revision 9** (ABI `0xfede68a0`): view columns `tone_curve` and `exposure` (the tone map reads them a
  view), material `uv_rotation`, vertex layouts with a colour, the LOD group's `level` and `hidden`, the draw
  log's viewport and scissor, `Diagnostics.shaders_made`.
- **The draw log**: `diagnostics().draws` on a null-device World (`DrawLog.ts`): each draw's pass, pipeline key,
  counts, viewport and scissor.
- **The reference harness** (`tools/render-core-frame/`): both renderers on one held scene; Babylon against
  Babylon is exactly 0. Its first run found the geometry pass's differences from Babylon (fixed: the front face,
  view depth's clear, the decal flag). Babylon's render targets are stored upside down (it draws them with y
  turned round); the harness flips them.
- **Lights** (`frame/lightRows.ts`): the sun is a row of table 14 by the rule in that file. A World with no lights
  has none: the default sun and ambient Babylon's path gives such a World are this task's to match.

## F5: the basic opaque colour pass (3 of F5's 5 days; the shader half is merged)

**Owns:** `render-core/src/passes/colour.rs`, a new module for what the two scene passes share (below), new tests
`render-core/tests/colour_*.rs`, a new `render-shader/src/colour.rs` (the constants the pass needs: group 3's
bindings, the entry's name, the `Lighting` block's layout), the BRDF table's data and the script that makes it, and
on the host `frame/lightRows.ts` only for the ambient and default-light inputs if a column for them exists (if not:
the smallest honest path and the column in the report). `passes/gbuffer.rs` may be edited **only** to move what
both passes need into the shared module. Lead keeps all of it.

- **Built before you (F5's first piece, `cm1/f5a-data`):** `render_shader::colour` (group 3's bindings, the entry's
  name, the `Lighting` block's offsets and `pack_lighting`) and Babylon's BRDF table as committed data with its
  script and notice. Use them; do not redo them.
- **What the review said must move** (wave 3's review, finding 3): today the geometry pass's `execute` owns
  `attach` (the layouts and their generation), `upload` and `bind_materials`, and `bind_materials` writes
  `Draw.slot`, which is the geometry pass's own. The shared module owns the layouts and generation, the records,
  the material groups and the maps after binding; `Draw` keeps its local value (variant, maps, handedness); each
  pass keeps its own array of slots; the colour pass's keys carry the shared layout generation; a frame whose
  geometry pass is culled still has the buffers and groups the colour pass needs. A cutout whose base texture is
  asked for and not bound is skipped in both passes (the review's finding 1).
- **One draw plan, two passes.** The colour pass draws the geometry pass's draws again (the same lists, visible
  instances, view, material and instance records, bind groups 0 to 2) with its own pipelines and group 3. Do not
  plan, pack or upload twice: move the plan and the records into a module both passes use (a `passes/scene.rs` or
  the name that fits), planned once a frame before either pass's `setup` needs it. The geometry pass's tests pass
  unchanged in behaviour.
- **The pass:** `scene_colour` cleared to the camera's clear colour as Babylon's path clears it (read
  `src/engine/render/babylon/` for what a camera with no sky draws behind the scene: the playground's is a flat
  blue-grey; it is a view's, so with several views in shared targets fill each view's rectangle rather than clear
  the target once: say how), then every opaque and cutout draw with the lit fragment, depth test equal or
  less-or-equal against the geometry pass's `depth` with no depth write (as the design's row F5 says; say which
  and why), viewport and scissor as the geometry pass. Pipelines: the keys of `keys::Pass::Colour`'s range, the
  variant bits as the geometry pass's; asked in `setup`, a draw whose pipeline is not ready is skipped and
  counted, never waited for. Timed (`timing_tag(frame, pass_name::COLOUR)`).
- **Group 3:** the `Lighting` block from the frame's light rows (the sun: table 14's chosen row, its direction
  and colour times intensity as `frame/lightRows.ts` writes them; the ambient: Babylon's hemispheric light as the
  engine sets it: read `src/engine/render/babylon/lighting.ts` for its direction, colour, ground colour and
  intensity, and what a World with no lights gets), written once a frame, no per-frame allocation.
- **The BRDF table:** Babylon's own data (the RGBD-encoded PNG in `@babylonjs/core`'s `Misc/brdfTextureTools`),
  decoded once by a script under `tools/` that reads the package at the repo's pinned version and writes a
  committed data file the core includes (half floats, the size and row order the shader expects); the file's
  header and `THIRD-PARTY` or notices file (find where the repo keeps third-party notices; Babylon.js is Apache
  2.0) say where it came from. No new runtime dependency; the script may use a dev dependency the repo already
  has. A test checks a few texels against values decoded by hand in its comments.
- **Tests on the null device** (the draw log through the device's record, as `tests/gbuffer_pass.rs` does): the
  colour pass draws the same draws as the geometry pass in each view's rectangle with its own pipelines; depth is
  loaded, tested and not written; a cutout and an opaque batch use different pipelines; a transparent batch is
  not drawn; the `Lighting` block's bytes for a chosen sun and ambient equal the hand-computed values; a World
  with no light rows gets the default the engine's Babylon path gives; nothing allocates in a steady frame; the
  plan is made once (the upload count of the instance records does not double).
- **Not run by you:** the shader on a GPU. The coordinator runs the smoke spec and the reference harness after
  the merge; give what a healthy harness report should show for `scene_colour`, `finish` and `canvas` (which
  differences you expect to remain and why: no shadows, no sky, no image-based light, shader-graph materials).
- Report: the cannot-draw rows that leave ("meshes", "unlitMaterials" if you draw them: only if the template has
  the unlit path); the lines the dispatcher (`passes/mod.rs`, the coordinator's) needs for the shared plan; what
  the host must write that it does not.

## CM1's exit (the coordinator)

1. The wave's independent review, its fixes, the smoke spec.
2. The reference harness on the playground and the simple samples: opaque basic materials match Babylon's with
   shadows and post off, target by target, or each remaining difference is named with its task.
3. ADR 0743's check on the core's passes: no clear-colour pixel over magenta.
4. The exported build with the switch on; C26's browser isolation run.
5. Both browser projects (regular and slow) against CM1's baseline with every default off.
6. The status row, the log with human-day figures, merge to local `master`.
