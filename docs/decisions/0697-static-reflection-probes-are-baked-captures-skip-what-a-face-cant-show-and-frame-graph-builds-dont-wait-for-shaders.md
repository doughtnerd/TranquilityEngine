# 0697. Static reflection probes are baked, runtime captures skip what a face can't show, and frame-graph builds don't wait for shaders

- **Status:** Accepted, amended by 0698 (§5: every frame's draws wait for their pipelines, not only after a tier change)
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0054, 0080, 0110, 0120, 0542, 0616, 0641, 0690

## Context

The tech demo (Golden Hour Harbour) in the desktop editor at Cinematic on WebGPU freezes after a quality-tier switch.
The causes were measured in the build log's 2026-12-07 entry:

- **Reflection probes recapture on a tier switch.** The tier sets a captured probe's face resolution (128/256/512), so
  a switch makes new cubes and captures them again. The two probes in the demo (the tavern, the curio shop) are
  `refresh: "onLoad"`, and each capture draws the scene's 1,508 meshes into 6 faces. Babylon 9.32 makes a GPU uniform
  buffer per mesh, effect and render pass, and the variants are all new after the switch. The first capture took 71 s
  in one run (7 s and 31 s in others); later ones 0.3 s.
- **The frame-graph build waits for every shader.** `FrameGraph.buildAsync()` waits by default until every task's
  meshes are ready, gives up after 10 s, and rejects. ADR 0641 then retries with a growing wait. Play's first build
  took 34 s, and the warm-up (ADR 0080) can't draw meanwhile, so it misses ADR 0616's 15 s deadline.

ADR 0110 already lets a probe use a capture baked in the editor (`refresh: "baked"`, `bakedMap`, the Inspector's
**Bake**). A baked probe never captures, whatever the tier. The demo's probes just weren't baked.

Unity and Unreal do the same three things: static reflection probes are baked with the scene's lighting and saved
with it, and a quality change doesn't recapture them. A runtime capture is made cheap (Unity's culling mask, shadow
distance and time slicing; HDRP's reduced frame settings; Unreal's show flags). And the editor never blocks a frame on
shader compiles: Unity draws a placeholder and Unreal its default material, while shaders compile.

## Decision

**1. Static probes are baked (ADR 0110's `baked` mode is the norm for scenery).**
- The tech demo's two reflection probes are baked at the highest probe resolution (512) after the lightmaps (so the
  bake sees them), and set to `refresh: "baked"` with their `bakedMap` beside the light probe volume's data:
  `scenes/main.probes/tavern.env` and `curio_shop.env`. The demo's tier switches then never capture.
- **A bake waits for the faces' shaders.** A bake's capture keeps drawing until every mesh it draws is ready in the
  probe's faces (`ProbeCapture.ready`), rather than taking the third frame whatever it holds (a frame graph no longer
  waits for shaders, point 3, and a capture skips a mesh that isn't ready). Its wait for a capture is 60 s (was 15).
- `onLoad` stays the default for new probes (it needs no bake step); the `refresh` field's documentation (its
  Inspector tooltip) says to bake probes in static scenery, as Unity does.

**2. A runtime capture skips meshes a face can't show.** `ProbeCapture` (`render/babylon/probeCapture.ts`) leaves out
of each capture every mesh whose bounding sphere covers less than `MIN_CAPTURE_PX` (4) pixels across on a face of the
probe's resolution. A 90° face of `res` pixels shows a sphere of radius `r` at distance `d` about `res · r / d` pixels
across. A mesh whose sphere holds the probe is always drawn. A probe's map is prefiltered and sampled blurred by
roughness, so detail of a few texels is lost anyway. Applies to `onLoad`, `everyFrame` and `capture()` alike, and to
the capture a bake makes.

**3. A frame-graph build doesn't wait for the scene's materials.** `BabylonFrame` builds with `buildAsync(false)`, then
waits only for what running needs: the graph's own copy shaders, every task's effects, and the shadow maps
(`buildWithoutMeshes` in `render/babylon/frameGraph.ts`). It doesn't wait for the object renderers, whose readiness is
every mesh's material: Babylon's object renderer skips a mesh whose material isn't ready and asks it to compile
(`ObjectRenderer.render`), so meshes appear as their shaders finish, as in Unity's and Unreal's editors. What hides
that from players is unchanged: ADR 0120 holds a World's first frames, and ADR 0616's loading screen waits for a frame
that compiled and skipped nothing.
- *As built:* `buildAsync(false)` alone ran passes before their own effects existed (Babylon's copy pass threw), and
  shadow maps drawn early bound none of a material's textures for a material that draws its own depth (the terrain's
  `shadowDepthWrapper`: WebGPU "Texture … not found in the material context" after each tier switch). Shadow maps
  compile only depth shaders, so the build waits for them.

**4. A material copy shares a texture Babylon can't copy** (found while building). `Material.clone` copies a texture by
loading its URL again, so a texture made on the GPU (a parallax material's composed normal-and-height map, ADR 0691
§1) copied empty and never loaded: the copy was never ready, so it never drew. Every probe copy of the tavern's
parallax floor and walls was missing from the view and from every capture. `cloneMaterial`
(`render/babylon/materialClone.ts`) gives the copy its base's texture instead, and leaves it to the base.

**5. A tier change's pipelines compile asynchronously** (added while building). After a tier change, `PipelineReadiness`
(`render/babylon/pipelineReadiness.ts`) keeps ADR 0080's async-pipeline hook on for every draw, not only the warmer's,
until a frame skips nothing new and no compile is pending. A draw whose pipeline is missing is skipped meanwhile, so a
mesh appears a few frames late instead of the frame stopping. Made the usual blocking way, the first switch to a tier
not seen yet compiled hundreds of pipelines in the GPU process in one frame, and the next readback waited for all of
them: 9–15 s. WebGPU only; WebGL2 has no async path and is unchanged.

**6. UI scratch canvases are on the CPU, like the texture's own canvas** (found while building). A backdrop filter
(`render/babylon/uiDrawnControl.ts`) copies the part of the UI texture's canvas behind it into scratch canvases, filters
it there and draws it back. The texture's canvas is CPU-backed on WebGPU (`readableCanvas`, ADR 0120), but the scratch
canvases weren't: drawing a GPU canvas back into a CPU one reads it back from the GPU process, behind every pipeline
compiling there. That made a single upload of the UI texture wait up to 11 s while the tech demo's warm-up compiled. The
scratch canvases and the filter fallback's offscreen canvas are now made with `readableCanvas` too.

**7. A parallax compose between frames only unbinds** (found while building). `ParallaxMaps.compose`
(`render/babylon/parallax.ts`) runs from a load, between frames, and ended with `restoreDefaultFramebuffer()`. On WebGPU
that opens a render pass on the canvas's current texture. The browser presented and destroyed that texture before the
next frame submitted the pass: "Destroyed texture … SwapBufferProvider used in a submit", once on an early frame of most
runs. It now calls `restoreDefaultFramebuffer(true)` (unbind only), as `rgbdEncode.ts` already did.

## Alternatives considered

- **Bake every probe in the Lighting panel's bake.** As Unity's Generate Lighting does. Not now: the panel is the
  lightmaps plugin's, and the per-probe Bake lives in the editor core (ADR 0146 would need a contribution point). An
  open question below.
- **Keep captured probes across tier switches.** Reuse a 512 capture at a 256 tier. Removes recaptures on switches
  only, not on load or after a move, and keeps the memory of the biggest tier.
- **Time-slice captures (one face per frame).** Spreads the cost, doesn't reduce it: a 71 s capture becomes six
  12 s frames. Kept for later if `everyFrame` probes need it.
- **Fix the per-draw-context buffers in Babylon.** The real cost of a first capture. It's Babylon 9.32's design
  (owner-keyed slots made no difference here); a patch would be large and fragile across upgrades.
- **Keep waiting for readiness, with a longer timeout.** Removes the retries, not the wait: the editor stays blank
  while a big scene compiles.

## Consequences

**Positive**
- A tier switch in the tech demo doesn't capture probes. Opening it doesn't either.
- Probe captures that remain draw less: a quarter of the demo's 1,514 meshes are under 4 px from its probes (a capture
  drew 1,150–1,210 of them).
- Measured in the dev editor on WebGPU (tech demo at Cinematic, 2026-12-07): the longest frame after a switch back to a
  tier seen before is 0.4–0.8 s (was 3.8 s with the wait, and a 71 s capture before the probes were baked). The first
  switch to a tier not seen yet is 0.8 s (High) and 0.8 s (Medium) with §5; it was 15.4 s and 9.0 s without §5 (§6 alone
  didn't change it).
- No "Destroyed texture … SwapBufferProvider" error after §7 (it appeared once or twice in nearly every run before).
- With §6, no UI readback takes more than 50 ms during Play's load (up to 11 s before).
- Play's warm-up runs while shaders compile instead of after the build. It still misses ADR 0616's 15 s deadline in
  the tech demo at Cinematic, in the built editor too (179–185 warm-up draws left): see the open questions.

**Negative / costs**
- Baked probes go stale when the scenery changes: they have to be baked again (Unity has the same chore).
- Two `.env` files in the demo (about 1–2 MB each at 512).
- A small object right next to a probe but outside its 4-pixel threshold doesn't appear in the reflection.
- Meshes pop in as their shaders compile after a tier switch (§3 in the editor, §5 in games on WebGPU), instead of
  the view appearing at once later.
- A backdrop filter now blurs on the CPU (§6). Not measured as a cost in the demo; the pirates HUD should be checked.
- The frame-graph build reads Babylon's private `FrameGraph._renderContext` (its copy shaders' readiness).

## Deprecates

Nothing.

## Open questions

- A Bake-all for a scene's probes, from the Lighting panel's bake (needs an editor contribution point, ADR 0146).
- A culling mask on `ReflectionProbe` (ADR 0696's layers), as Unity has.
- Whether `everyFrame` probes should time-slice their faces.
- **Play's warm-up and the 15 s deadline.** Measured in the built editor (tech demo, Cinematic, 2026-12-07): the 15 s
  window holds about 7 frames of 1.5–2.8 s, spent on the scene's own setup (mesh sync, the frame-graph rebuild with its
  shadow tasks) and material effect preparation, before the warm-up's batches get going. Play's World makes its own
  WebGPU engine (one engine per World), so every effect is prepared again and every pipeline compiled again, even
  though the editor's World has just done it. Tried and dropped: bigger warm batches behind the loading screen
  (one batch of everything finished the warm-up about 8 s after the deadline but made a 9 s frame; budgeted batches
  didn't change the count), and async compiles for every draw while a load waits. Candidates: a shared cache of
  prepared shader code across engines (Babylon's preprocessing is most of the CPU), or letting Play reuse the editor's
  engine. Either needs its own record. (Profiling the dev server also counts Svelte 5's dev-only `Array.indexOf`
  patch, about 6 s of the window in `mesh.isReady`; measure the deadline on a built editor.)
- **Warm-up gaps** that remain after a finished warm-up: shadow-map variants of spot and point lights
  (`SM_LIGHTTYPE_SPOTLIGHT`, `SM_LIGHTTYPE_POINTLIGHT`; a warm mesh in front of the camera isn't in a street lamp's
  shadow frustum, so it's culled from that map) and prepass variants (`PREPASS_*`, `SCENE_MRT_COUNT`) of models drawn
  in the subsurface pass. Most of the play-mode "wasn't warmed up" lines (152) are items the warm-up hadn't reached
  yet when they were drawn, which the deadline question covers.

## References

- `docs/design/techdemo/build-log.md`, "WebGPU fixes: the editor at Cinematic, tier switches (2026-12-07)".
- `node_modules/@babylonjs/core/FrameGraph/frameGraph.js` (`buildAsync`, `whenReadyAsync`),
  `Rendering/objectRenderer.js` (`render` skips meshes that aren't ready).
- Unity: Reflection Probe (Type, Refresh Mode, Time Slicing, Culling Mask). Unreal: Reflection Captures, Sky Light
  real-time capture.
