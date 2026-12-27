# CM3: the correctness reviews' findings (2026-12-27)

The owner (2026-12-27): "I want you to be thorough in checking/fixing bugs and overall correctness of the renderer."
Five read-only reviewers, a fresh one an area, read the core frame on `claude/quirky-bell-s3hug7` at `e943e91d5`.
This is the register of what they found: one line of status a finding, kept true as fixes merge. Nothing here was
run by its reviewer; "confirmed" means traced by reading. **Every fix reproduces its finding first** (a test that
fails before), and a finding that does not reproduce is reported as refuted with the lines that show it.

The reference is the mathematics and Unreal's design, not Babylon (R107). Paths: `P/` =
`native/render/crates/render-plan/src/shadows/`, `C/` = `native/render/crates/render-core/src/`, `RS/` =
`native/render/crates/render-shader/`, `SH/` = `native/render/shaders/`, `H/` = `src/engine/render/`, `FR/` =
`src/engine/render/core/frame/`.

Status words: **open**, **task** (which), **merged**, **refuted**, **owner** (waits for a decision).

## Shadows (S)

| Id | Finding | Where | Fix, and the test that fails before | Status |
|---|---|---|---|---|
| S1 | A caster of several materials is fed to the shadow caches by its first material only: a car whose surface 0 is glass leaves its shadow where it stood when it drives, and loses it at the next still redraw; an edit to surface 1's cutout never redraws a kept layer | `C/casters/mod.rs` 748, 766, 774, 813 (`b_material` alone); `passes/kinds/mesh.rs` `caster_range` draws `material_base + slot` | OR `CASTS`, `SHADOW_MOVES` and the marks over the batch's `material_count` rows. `render-core/tests/plan_casters_join.rs` or a null-device test like `shadows_pass.rs`: a two-submesh batch, slot 0 not casting; move it (a save and moving rows), rewrite slot 1's cutoff (a still row) | task FX4 |
| S2 | A cascade whose far end was tightened to the casters never holds: redrawn whole every frame with nothing moving (all four cascades for a sun straight down over a 100 m world) | `P/cache.rs` 138 (`depth + radius <= far`); `P/views.rs` 364 (`far = min(2.2r, casters' max z)`, the slice needs 2.1r) | Compare `min(depth + radius, the wanted far)` with the kept far. `render-plan/tests/shadow_plan.rs`: two equal runs, casters within 50 m, sun (0, -1, 0): the second has no shadow rows, every cascade `CACHED` | task FX3 |
| S3 | A kept cascade ignores casters that rise above its near plane: a tower that appears above 1 m crates loses its shadow above them until the camera or the light moves (and R113 breaks: a fresh cascade of the same scene gives another map) | `P/cache.rs` 141 (`want.near >= 0.0 \|\| …`: with the depth clamp the near side is never compared) | Always compare the near side (about 1e-3 tolerance when clamped); keep `near` padded towards the light so a bobbing mover does not place the cascade again each frame. `shadow_plan.rs`: casters' top at 1 m, then 30 m with `feed().changed(tower)`: row 0's transform equals a fresh planner's | task FX3 |
| S4 | A cascade's size flickers as the camera turns (four radii between 122.94 and 123.13 m over 600 yaw steps, changing on 294 of them): shimmer, and the cache lost each change | `P/views.rs` 257 (corners from the inverse of an `f32` view-projection), 334 (the radius rounded up to 1/16 m from that input) | The slice's radius and centre computed analytically in `f64` from the projection's terms and the split distances (Unreal's sphere fit depends on the projection alone). `shadow_plan.rs`: 600 yaw steps, each cascade's x-row length within 1e-6 relative. `tests/cascade_bits.rs` pins Babylon's bits and becomes a tolerance | task FX3 |
| S5 | A plain sun map (all of tier Low) clips casters nearer the sun than its box: a building 26 m up-light of the view centre casts nothing | `P/mod.rs` 1245 (the row has no `DEPTH_CLAMP`); `P/views.rs` 399, 524 | `DEPTH_CLAMP` on plain rows whose filter is not PCSS; for PCSS extend near to the casters' box as cascades do. `shadow_plan.rs` on a one-cascade tier | task FX3 |
| S6 | The casters' box ignores crowds: a crowd above every drawable caster loses its shadow (flat ground and a sun overhead: the ground reads lit) | `C/frame.rs` 630 (`casters_box` walks drawables only) | Union the crowd feed's boxes of the frame into the box given to `plan_shadows`. `render-core/tests/crowds_shadows.rs`: flat still ground, sun (0, -1, 0), one casting agent: the agent's top projects to z >= 0 in cascade 0's row | task FX4 |
| S7 | An orthographic camera with `near` <= 0 makes every cascade NaN: nothing rasterises | `P/views.rs` 79 (`pow` of an infinite or negative ratio) | Uniform splits for an orthographic followed view, or whenever `min_z <= 0`. `shadow_plan.rs`: `ORTHOGRAPHIC` main view, near 0 then -50: finite matrices, increasing splits | task FX3 |
| S8 | A refused device frame that held a save is not forgotten: the next frame restores an array never written (zeros: full shadow) | `C/passes/shadows.rs` 1287, `local_shadows.rs` 1358 (only steps with `kept != Nothing` are forgotten) | On failure forget every step's layer or face. `shadows_pass.rs`: the null device refuses a buffer write on the frame movers arrive; the next frame draws still, not restore | task FX4 |
| S9 | Not determined: the cascade depth bias is constant in NDC, so its metres move with the casters' box (Unreal scales by range and texel) | the bias's units | With the owner's open bias question (CM4's receiving side) | owner |

## Scene passes (P)

| Id | Finding | Where | Fix, and the test that fails before | Status |
|---|---|---|---|---|
| P1 | Draws are dropped, silently, when batches share a mesh of several submeshes: 100 renderers of one 6-submesh mesh with their own materials need 600 draws and get room for 212. The same bound sizes the casters' lists; instance packing stops silently the same way. (= C5) | `C/passes/scene.rs` 377 (`draws_of = 2 * (ranges + submeshes)`), 703 (`push` false when full); `passes/kinds/mesh.rs` 201 (result ignored); `shadows.rs` 348, `local_shadows.rs` 362; `FR/worldRows.ts` 318, `FR/viewRows.ts` 175 | Size from the real bound (the sum over batches of their submeshes, by views, doubled where a range mirrors: a capacity the host counts, or `2 * ranges * most submeshes of a batch`), and a refused `push` or `pack` said once on the error ring. `render-core/tests/gbuffer_pass.rs`: 40 batches over one 6-submesh mesh, one view, capacities as the host asks: 240 draws in the log | task FX5 |
| P2 | Normals are wrong under shear (a parent scaled (4,1,1) and a child turned 45°: 62° off), and NaN on a zero scale axis | `SH/geometry.wgsl` 319 (`world_normal`), 343 (`object_frame`); the copy in `SH/caster.wgsl` about 199; the kinds that call it | The cofactor matrix: `mat3x3f(cross(a1,a2), cross(a2,a0), cross(a0,a1)) * n`, negated where the determinant is negative, normalised with a zero-length guard; `object_frame` carries what it needs. `RS/tests/geometry_outputs.rs`: the oracle is there with an orthogonal matrix only; add the sheared matrix, and scale (1,0,1) with normal (0,1,0) | task FX6 |
| P3 | A texture's colour is destroyed by its alpha at decode: the image goes through a 2D canvas, which stores premultiplied 8-bit colour, so RGB is quantised by alpha and 0 where alpha is 0 (a normal map with height in alpha; a metal-roughness map with an alpha channel) | `FR/materialTextures.ts` `decodeOnPage` (about 397 to 415); `src/engine/core/png.ts` 3 already warns of it | No canvas on the way: see task FX8's design. A browser case (unit tests replace the decoder): an opaque unlit material whose PNG is RGB (200,100,50) with alpha 0 does not draw black | task FX8 |
| P4 | An overflowed HDR pixel turns black: +Inf in `rgba16float`, then the white balance's negative terms give NaN under every curve | `SH/tonemap.wgsl` 58 (`exposed`) | `min(max(source, 0), 65504) * exposure`; the colour pass's output clamped too. `RS/tests/tonemap_oracle.rs`: +Inf a channel, all four curves, finite results | task FX6 |
| P5 | A specular intensity of 0 draws as 1 (0 is read as "unset") | `RS/src/geometry.rs` 531 (`dielectric_f0_of`); `FR/materialRows.ts` 1272, 1323, 1388 write the authored value | Return `0.04 * factor`; rows the surface writer never fills start at 1. `RS/tests/geometry_variants.rs` 729 pins the wrong answer | task FX6 |
| P6 | Split screen leaves an undrawn line on odd canvas sizes (x, y, width, height floored each alone; "as Babylon's do") | `C/passes/rect.rs` `view_pixels`; the planner's `View.width/height`, `view_target_size` | Round the edges (`left = round(x·W)`, `right = round((x+w)·W)`) and derive sizes from the edges. `rect.rs`' tests: [0,0,.5,1] and [.5,0,.5,1] on 1281 wide meet and end at 1281 | task FX6 |

## Culling, LOD, occlusion, batching (C)

| Id | Finding | Where | Fix, and the test that fails before | Status |
|---|---|---|---|---|
| C1 | A renderer of several materials occludes as solid when only its slot 0 is opaque: what is seen only through a wall's window vanishes | `H/visibility/occlusion/occluders.ts` 124 (`materials[0] \|\| material`); `FR/worldRows.ts` 464 | Occlude only if every slot's resolved material is opaque and not glass (better: leave out the other submeshes' triangles). `H/visibility/occlusion/occluders.test.ts`: `rendererOccluder(["opaque…", "window…"], "", [a two-surface mesh]).opaque` is false | task FX7 |
| C2 | A crossfade between two HLOD layers leaves holes (half the pixels at the midpoint): parent at `o` and children at `1-o` both use the incoming pattern | `FR/hlodRows.ts` `writeBlock` (`fade = -o`); `H/hlod/selection.ts` | A proxy on its way out writes `+(1-o)`, the complement; `HlodProxies` exposes each proxy's direction. `FR/hlodRows.test.ts`: parent outgoing at 0.75, child incoming at 0.25: fades +0.25 and -0.25 | task FX7 |
| C3 | An LOD crossfade can drop another object from the frame: instance room counts one instance a drawable, a fading row lists two, and the left-out count goes nowhere | `FR/viewRows.ts` 174 (`drawables * n`); `C/batch/lists.rs` (`Shown::fading`); `BatchOut::instances_left_out` | Reserve `(drawables + fading) * n`; `lightRows.ts` 250, 253 likewise; `truncated` said on the error ring. `FR/hlodRows.test.ts`' crossfading group block: one camera, no light, two renderers in one fading group: `capacities.instances >= 4` | task FX5 |
| C4 | An object dissolving in from a culled LOD occludes as if whole: the background shows through for the fade | `C/occlusion/mod.rs` `occlude_view` (`block_whole` covers block fades only) | `Columns` gets the core's `fade` and `from`; skip a candidate whose fade != 0 and whose outgoing level is culled. `render-core/tests/frame_lod_occlusion.rs` | task FX7 |
| C5 | = P1 | | | task FX5 |
| C6 | Occluder geometry in the core is never freed (likely; a streamed world grows wasm memory all session) | `H/core/Occluders.ts` `release`; `C/occlusion/occluders.rs` `Store::set_geometry` | Count references and reuse or compact the arena room. `FR/coreOcclusion.test.ts`: decode and drop one proxy 100 times: the arena room asked stops growing | task FX7 |
| C7 | Suspected: a proxy can reach opacity 1 and let its cell go before its mesh or pipeline is ready on the device (`HlodSelection` counts decoded, not drawable) | `H/hlod/selection.ts` | Reproduce first; a `ready` wait as static blocks have | task FX7 |

## Where the five merges meet (X): the first review, in the fix round FX1 and FX2

In the log's entry "The review of where the five meet": X1 crowds and vertex code (R132), X2 a coded cutout on a
crowd, X3 the casters' albedo, X4 `own0`/`own1` one writer, X8a the trial compile (FX1); X5 a graph refused a
buffer, X6 allocation when a value animates, X7 test-only exports, X8b a graph's normal map frame, the registry's
declared blocks (FX2).

## Host rows, handles, lifetimes (H)

| Id | Finding | Where | Fix, and the test that fails before | Status |
|---|---|---|---|---|
| H1 | Static-block and HLOD rows keep the material kind they had when their cell was added: a material file that loads late, is hot-reloaded or is changed by a script to cutout, blended or double-sided is followed by renderers and not by cells (so the picture depends on load order); a proxy that becomes cutout goes on occluding | `FR/worldRows.ts` 295 to 301 (only `this.entries` queued when the runs' version moves); batches held through `holdBatch` (716) from `staticBlockRows.ts` 300, `hlodRows.ts` 200, 205 | Keep `src`, `meshes`, `paths`, `flags` on each static part and proxy mesh; when the version moves hold the new batch, drop the old, rewrite the drawable's level batches and materials if it differs; HLOD re-asks the occluder. `staticBlockRows.test.ts` (`cell()`): change `red.material.json` to `#ff000080`, `Assets.notifyChanged`, 3 frames: the MATERIAL row's surface is TRANSPARENT and the batch lost `GPU_CULLED`; the same in `hlodRows.test.ts` (the pattern is `worldRows.test.ts` 404) | task FX9 |
| H2 | Static blocks ignore the model's import-settings material mapping (a surface "Bark" mapped to a material draws the glTF's embedded surface once baked into a cell); a named asset that gives no material keeps the dead path | `FR/worldRows.ts` 668 (`r.materials[slot] \|\| r.material \|\| ""`); renderers go on to `modelMaterialMap` (`materialRows.ts` 599), crowds too | The model's path in `StaticPaths`; static slots resolved by the renderer's order (slot, single, mapped, each only if it gives a material), in the material port so there is one rule. `staticBlockRows.test.ts`: a cell row with no material whose glTF has import settings mapping its surface to `red.material.json`: base colour [1,0,0,1] | task FX9 |
| H3 | Disposing a surface does not cancel its lightmap decodes: one can land in the next surface's core (never freed), or warn falsely | `FR/lightmapRows.ts` 129 (`forget()` clears rows without releasing their textures) | Release each row's `light` and `direction` before `rows.clear()`. `lightmapRows.test.ts`: hold the decode, dispose, start a second surface, resolve: no `texture_alloc`, no warning | task FX9 |
| H4 | Two Cameras on one node share a view key: the second draws with the first's mask (low) | `FR/viewRows.ts` 205 (the hash is the node alone), 310 (`cameraAt` returns the first) | An ordinal in the hash for the second and later cameras on a node. `worldRows.test.ts`: two Cameras with masks 1 and 2 on one node: the view rows' `keyHash` differ, the PASS rows' `layerMaskLo` are 1 and 2 | task FX9 |
| H5 | Not determined: a texture file edited on disk is not decoded again (keyed by path; nothing listens to `Assets.notifyChanged`); `CoreSurface.releaseWorld` leaves a contributed sun for the next World (no caller on the core yet); NaN transforms pass through the host | `FR/materialTextures.ts`, `FR/CoreSurface.ts` 627 | Reproduce each first | task FX9 (the texture reload), the rest noted |

## Device, graph, worker (D)

Its reviewer has not reported yet; rows are added here when it does.

## The container's failing tests (T)

| Id | Finding | Status |
|---|---|---|
| T-a | `Results.allocation`: a pass time crossed a call as a fraction and was boxed, a pass a frame (real) | merged (`bdc9b614d`) |
| T-b | `pageBuffers`: the test's own clock emptied and refilled an array each frame, counted as the pacer's (the test's) | merged (`bdc9b614d`) |
| T-c | `coreOcclusion`: 40 bytes a frame under `worldRows.ts` `sync` (what it inlines: the LOD rows' `sync` and the membership's `gather` are the first to read) | open |
| T-d | `coreFrameWorld` fails 2 runs in 5: a lazy feature's warning arrives in real time | open |
| T-e | Babylon's `materialPluginCode` eye snapshot: a double's last digit | open (the laptop says whether it is the container's) |
