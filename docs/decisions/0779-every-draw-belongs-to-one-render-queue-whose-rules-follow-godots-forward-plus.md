# 0779. Every draw belongs to one render queue, and the queues' order and rules follow Godot 4's Forward+

- **Status:** Accepted (2026-12-16, by the coordinator under the owner's standing instruction; building); amended by 0816 (a split pass's lists are made when the view's cull has run, never on read)
- **Date:** 2026-12-16
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0109, 0395, 0657, 0675, 0685, 0732, 0741, 0743, 0752, 0760, 0762, 0764, 0778

## Context

No record defines the 3D frame as a whole: which kinds of surface exist, in what order they draw, how each kind is
sorted, and which passes and effects each kind takes part in. The owner noticed that this was being decided feature by
feature, by reasoning rather than by a reference renderer. The audit
([render-queue-audit.md](../architecture/render-queue-audit.md), done with this record) confirms it:

- **About 30 call sites decide by transparency on their own.** Most ask Babylon's `needAlphaBlendingForMesh`, and others
  read `transparencyMode` or `disableDepthWrite`: SSAO, contact shadows, height fog, the overdraw view, GPU culling,
  warm-up, the split transparent pass, the occluders, the lightmap baker and others. Each is right on its own, but
  nothing says what the rule is, so new features guess.
- **The order is Babylon's defaults.** Everything is in rendering group 0. Babylon sorts opaque and alpha-test draws by
  material (`PainterSortCompare`) and transparent draws by `alphaIndex`, then by distance to the bounding-sphere centre.
  Myco puts 2D layers, decals and particle render orders in `alphaIndex` bands (`layeredQuads.ts`). 3D meshes have no
  render priority and no sorting offset.
- **Each material source authors its surface differently:**
  - Built-ins: `auto | opaque | blend | mask`.
  - Shader graphs: `opaque | transparent` plus an `alphaClip` port.
  - Shader assets: `opaque | transparent`, with no clip.
  - Models: `opaque | mask | blend`.
  - Hair: always alpha-tested.
  - Script colour overrides switch to blending by two different rules (`materialOverrides.ts:100` vs `:225`).
- **What already matches Godot:**
  - Blended surfaces write no depth. Babylon's `setAlphaMode` turns depth writes off for every blend mode.
  - Blended surfaces are not in the geometry pass and cast no shadows.
  - They get no SSAO, contact shadows, SSR or SSGI, and no velocity.
  - In the split path, the transparent pass draws over the finished opaque image (ADR 0675, 0762).

Godot 4 is open source (MIT) and solves this whole problem in one place: `RenderForwardClustered`
(`servers/rendering/renderer_rd/forward_clustered/render_forward_clustered.cpp`) and its scene shader. Bevy (MIT/Apache)
models the same ideas as render phases. Both were read for this record (Godot `master`, Bevy `main`, 2026-12-16).

**What Godot does** (line numbers in `render_forward_clustered.cpp` unless noted):

- **Surface flags (`:4331-4341`).** A material in the alpha pass is in the depth and shadow passes only if it asks
  for a depth prepass. Every other material is in the opaque, depth and shadow passes.
- **Which materials blend (`scene_shader_forward_clustered.h:284-298`).** "Uses the alpha pass" means blends, reads
  the screen's alpha, uses alpha without a scissor or hash, or draws no depth. Alpha scissor and alpha hash keep a
  material opaque, and it runs the same test in the depth and shadow passes. Alpha antialiasing (alpha to coverage) is
  opaque plus coverage.
- **Pass order (`:1461-2653`).**
  1. Shadows and GI.
  2. Depth prepass (normal and roughness when screen-space effects need them).
  3. SSAO, SSIL, SSR and screen-space contact shadows.
  4. Opaque pass and motion pass.
  5. Sky.
  6. Subsurface scattering, then specular merge.
  7. Copy of the screen and depth textures.
  8. Transparent pass.
  9. TAA, tone mapping.
- **Sorting.** Opaque draws sort by priority, then by shader, material and geometry, with a 16-step depth layer as the
  last key (`render_forward_clustered.h:524-550`). Transparent draws sort by priority, then back to front by distance
  from the camera to the AABB centre minus the instance's `sorting_offset` (`:983-994`, `render_forward_clustered.h:742-752`).
- **No screen-space effects on the alpha pass.** `_setup_environment` clears `ss_effects_flags` for any pass that
  isn't opaque (`:764-785`, `:2510`), so the alpha pass gets no SSAO, SSIL, SSR or contact shadows.
- **Fog per pixel in the material's shader**, opaque and transparent alike: distance, height and volumetric froxels,
  with a `fog_disabled` render mode (`scene_forward_clustered.glsl:1488-1537`).
- **Velocity.** Alpha-pass surfaces write none (`:1174-1183`).

Bevy agrees. Its phases are `Opaque3d` (opaque and alpha to coverage), `AlphaMask3d`, the skybox, `Transmissive3d`
(sorted, reads a copy of the opaque image) and `Transparent3d`, sorted by distance plus a depth bias
(`bevy_core_pipeline/src/core_3d/mod.rs:382-496`, `bevy_pbr/src/material.rs:1292-1300`). One difference: Bevy's blended
surfaces cast shadows as discards (`bevy_pbr/src/render/light.rs:2582-2588`). Godot's need a depth prepass to cast.

## Decision

We will define the frame by **render queues**, with Godot 4 Forward+ as the reference and Bevy as a cross-check, and
make one module the only place that answers which queue a draw is in and what that queue takes part in.

**1. One queue module.** `render/renderQueue.ts` is renderer-neutral and imports no Babylon.
- `queueOf(surface)` maps a resolved surface (part 3) to one of `opaque | cutout | sky | decal | transmissive |
  transparent | overlay`.
- `takesPart(queue, effect)` answers the table in part 4.
- The Babylon side, `render/babylon/queues.ts`, reads a draw's queue and is the only Babylon file that calls
  `needAlphaBlendingForMesh` or reads `transparencyMode` to decide behaviour.
- Every call site in the audit's list asks it instead. A guard test fails on new uses outside it.

**2. Pass order, per camera:**
1. Shadow maps.
2. The geometry pass (ADR 0109, 0743): opaque, cutout, and transparent draws with `depthPrepass` (part 3).
3. Contact shadows, SSAO, volumetric froxels.
4. The opaque pass: opaque, then cutout, then sky last. The sky goes last so the prepass depth culls it; Godot and Bevy
   both draw the sky after opaque.
5. Decals. They belong to the opaque surfaces they mark, so they draw before the opaque image is finished.
6. Subsurface, SSGI, SSR, the volumetric fog apply. The opaque image is now finished.
7. **Scene colour copy**, only when a visible draw is in the transmissive queue (Godot's "Copy Screen Texture", Bevy's
   transmissive copy).
8. The transmissive queue: refraction, thick glass, distortion.
9. The transparent queue: blended meshes, glass (ADR 0764), blended water, particles, ribbons, world-space canvases.
10. Half-resolution transparents composite (ADR 0673).
11. TAA, post, editor overlay, screen UI (the `overlay` queue).

When nothing needs the split (no SSGI, SSR, volumetric fog or skin), steps 4–9 may stay one pass. The order inside
that pass must still be the order above.

**3. One surface description for every material source.** Built-ins, shader graphs, shader assets, models, scripts,
water and 2D all resolve to:
- **`surface: "opaque" | "cutout" | "transparent"`.**
  - Built-ins keep `auto` as an authoring default, resolved at load: blend if the colour's alpha < 1 or the texture
    has alpha in use; `mask` is renamed `cutout`.
  - Graphs and shader assets gain `cutout`, with a threshold port or field.
  - Hair is `cutout`.
- **Cutout.** The cutout test is the same in the colour pass and the geometry pass (hashed under TAA, alpha to
  coverage under MSAA, plain otherwise, ADR 0760), as Godot runs one shader for both. Shadow maps test at the plain
  threshold. Godot hashes there too, but our sun cascades keep still casters between frames (ADR 0741), and a
  per-frame hash would freeze into them.
- **`blend: "alpha" | "premultiplied" | "additive" | "multiply"`** for transparent surfaces of every source. Particles
  and decals already have these.
- **`depthPrepass: boolean`** (Godot's `depth_prepass_alpha`) for transparent surfaces. Pixels at or above the
  threshold draw into the geometry pass and the shadow maps, so they get scene depth, SSAO, the fog apply and shadows.
  It is off by default.
- **`renderPriority: integer, −128…127`** (Godot's `render_priority`) on the material, and **`sortingOffset` in
  metres** (Godot's `sorting_offset`) on `MeshRenderer`.
- **Runtime alpha never changes a queue unless the surface was authored `auto`.** This is the slot-override rule
  (`materialOverrides.ts:225`). The colour-override path (`:100`) adopts it. A fade on an opaque material needs
  `surface: "transparent"` or `auto`, as in Godot and Unity.

**4. What each queue takes part in** (Godot's rules unless noted):

| | opaque / cutout | decal | transmissive | transparent | transparent + `depthPrepass` |
|---|---|---|---|---|---|
| Geometry pass / scene depth | yes | no | no | no | yes |
| Writes depth in colour pass | yes | no | no | no | yes (Godot `depth_draw_always`) |
| Casts shadows | yes | no | no | no | yes |
| Receives shadow maps, clustered lights, probes | yes | lit decals | yes | yes | yes |
| SSAO, contact shadows | yes | via the surface | no | no | yes |
| SSR, SSGI | yes | via the surface | no | no; probe and specular added over alpha (ADR 0778) | no |
| Velocity | yes | no | no | no (TAA's clip) | no |
| Fog | volumetric apply, or in-shader | via the surface | in-shader | in-shader, froxels when volumetric | in-shader |

**5. Sorting.**
- **Opaque and cutout:** priority, then Babylon's material grouping. The shared prepass depth makes front-to-back
  unnecessary (Godot keeps depth only as the last key).
- **Transmissive and transparent:** one compare function, installed through `scene.setRenderingOrder`, in this order:
  1. The 2D band: sorting layer and order in layer (ADR 0657). 2D stays ahead of 3D as today.
  2. Priority.
  3. Back to front by distance from the camera to the bounds' centre, minus `sortingOffset`.

  Particles' `renderOrder` becomes their priority. This replaces the `±Infinity` and `MAX_VALUE` bands in
  `placeParticles`.

**6. Every rendering record cites its reference.** A new record that changes how something draws names the reference
it follows (a Godot file and lines, Unreal or HDRP documentation, a paper) under References, and says where it differs
and why. Unreal's source is under Epic's EULA: read its documentation and talks, never copy its code.

## As built (M1, 2026-12-16)

- **Surfaces (§3):** resolved once in `render/surfaceRules.ts`. Built-ins, graphs and models stamp them through `babylon/surfaceState.ts`. `mask` is renamed to `cutout` everywhere. A material override replaces the whole surface (audit #4).
- **Queue decisions (§1, §4):** only in `babylon/queues.ts`, and the guard test `renderQueueDecisions` keeps them there. When Babylon's blending and the stamp disagree, the draw is in the queue Babylon draws it in, with a plain surface of that kind.
- **Sorting (§5):** installed per renderer with `sortByQueues`: the main passes, the half-res pass, probe captures and the impostor baker. Blended draws sort by band, then queue (decal, transmissive, transparent), then priority, then distance minus `MeshRenderer.sortingOffset`. Particles stay in the 3D band at any `renderOrder`.
- **Pass order (§2):** in `scenePasses.ts` and `frameGraph.ts`.
  - The render pass draws opaque, cutout, then the sky last. The sky is alpha-tested, which puts it in Babylon's second opaque list, and it writes no depth.
  - When the render pass splits (subsurface, SSGI, SSR, fog apply or a transmissive material), decals follow in their own pass, then the passes that finish the opaque image, then `sceneColor` copies that image into a mip chain, then one pass draws transmissive, transparent and particles.
  - Unsplit, decals draw first among the blended draws.
  - Decals are fogged by the fog's apply.
- **Transmissive (§1, §2 step 8):** glass and graphs with a `refraction` output refract the copy by IOR and thickness, blurred by roughness at mip `roughness × 8` (`refraction.ts`). The copy is allocated while the scene has a transmissive material (about 22 MB at 1080p) and runs only in frames where the camera sees one.
- **`depthPrepass` (§3, §4):** Babylon's `needDepthPrePass` in the colour pass; drawn into the geometry pass, discarding alpha below 0.99; and casting shadows dithered by alpha, because Babylon's shadow shader can't run the material's alpha (`depthPrepassAlpha.ts`).
- **Wave 3:**
  - Fog is applied once per pixel. The sky's own height fog starts where the drawing camera's volumetric grid ends
    (`fogStart`, `volumetricFogEnd`); the apply pass composites the grid's far value. Godot `sky.glsl:283-295`,
    `scene_forward_clustered.glsl:1488-1536`.
  - A shader graph's alpha shapes its shadow: alpha clip and hair draw through a `ShadowDepthWrapper` with the plain
    clip; a transparent graph with `depthPrepass` dithers by its alpha. Godot `scene_forward_clustered.glsl:1348-1360`.
  - Water receives shadows and casts none, opaque or transparent (Godot's `cast_shadow` off).
- **Not yet:** LOD fade in shadow maps (casters switch at the fade midpoint; moved to 0781 wave 3's shadow task).

## Alternatives considered

- **Keep Babylon's defaults and fix call sites one by one.** That is what produced the drift: nothing says what the
  rule is, so the next feature guesses again.
- **Unity HDRP as the reference.** Its rules are documented but its code isn't open, and its deferred path doesn't fit
  our forward renderer. We keep it as the reference for features Godot lacks (back-then-front double-sided
  transparency, transparent depth postpass).
- **Bevy as the main reference.** It is cleaner but smaller. It has no `render_priority` or depth prepass for alpha,
  and its blended surfaces cast shadows, which ADR 0764 already decided against for glass.
- **Order-independent transparency** (weighted blended, or Babylon's depth peeling) instead of sorting. Neither Godot
  nor HDRP ships it by default. It costs extra targets per pass and breaks additive and multiply blends. Left open.

## Consequences

**Positive**
- One answer, with a test, to "does a transparent surface get X". New effects look it up instead of guessing.
- Every material source authors the same surface settings. Cutout, blend modes, priority and the depth prepass work
  in graphs, shader assets and models too.
- Transparent ordering can be controlled (priority, sorting offset), and particles with positive render orders sort
  by order again.
- The scene-colour copy lets glass refract (ADR 0764's deferred thick glass) and allows distortion.
- Decals land before SSR, SSGI and the fog apply, so reflections show them and fog covers them.

**Negative / costs**
- Material files gain fields, which means a migration: `mask` becomes `cutout`, and graphs and shader assets get the
  new fields.
- Moving decals before the finishing passes changes the split pass layout (ADR 0675, 0762). The decal box draw needs
  the scene depth that the opaque pass is writing; with the shared depth (ADR 0743) it can read the geometry pass's
  copy.
- The scene-colour copy is one full-resolution copy per camera, only on frames with a transmissive draw.
- Changing how the colour-override path switches to blending changes what existing scripts see. Scenes that fade an
  explicitly opaque material by colour alpha need `auto` or `transparent`.

## Deprecates

- The `alphaIndex` bands for particles in `layeredQuads.ts` (`placeParticles`), replaced by priority in the shared
  compare function.
- Direct `needAlphaBlendingForMesh` and `transparencyMode` checks outside `render/babylon/queues.ts`.
- The `mask` alpha mode name, migrated to `cutout` at load. Old files still load.

## Open questions

- Decals as surface modifiers (Godot's clustered decals and HDRP's DBuffer change albedo, normal and roughness before
  lighting) instead of blended boxes drawn over the surface. That would fix the multiply and additive decal fog rule
  (`decals.ts:404-407`) properly. It is a larger change; this record only moves decals earlier.
- Whether to offer HDRP's back-then-front pass for double-sided transparent surfaces (`separateCullingPass`).
- Order-independent transparency for dense foliage and hair cards.

## References

- Godot 4 (MIT), `master` on 2026-12-16:
  - `servers/rendering/renderer_rd/forward_clustered/render_forward_clustered.cpp`: pass order `:1461-2653`, list fill
    `:1155-1220`, surface flags `:4331-4341`, transparent depth `:983-994`, screen-space flags `:764-785`.
  - `render_forward_clustered.h`: sort keys `:524-550`, alpha sort `:742-752`.
  - `scene_shader_forward_clustered.h:284-298`: alpha-pass rules.
  - `servers/rendering/renderer_rd/shaders/forward_clustered/scene_forward_clustered.glsl`: alpha scissor and hash
    `:1263-1436`, fog `:1488-1537`, SSAO and SSR `:2096-2104`, `:2279`.
- Bevy (MIT/Apache), `main` on 2026-12-16: `crates/bevy_core_pipeline/src/core_3d/mod.rs`,
  `main_opaque_pass_3d_node.rs`, `crates/bevy_pbr/src/material.rs:1292-1300`, `crates/bevy_pbr/src/render/light.rs:2582-2588`.
- Babylon.js, `master` on 2026-12-16 (the repo pins 9.32.0): `Rendering/renderingGroup.ts` (`PainterSortCompare`,
  `defaultTransparentSortCompare`), `Engines/Extensions/engine.alpha.pure.ts:15-36` (`setAlphaMode` turns off depth
  writes when blending), `Materials/material.pure.ts:714-760`.
- The audit: [render-queue-audit.md](../architecture/render-queue-audit.md).
