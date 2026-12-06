# 0685. The geometry pass writes motion vectors; temporal anti-aliasing and motion blur read them

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0050, 0051, 0109, 0111, 0274, 0675, 0686, 0687

## Context

Edges are smoothed by MSAA (High, Ultra) or FXAA standing in for SMAA (Medium, ADR 0111). Neither touches shader
aliasing (specular sparkle, thin geometry, alpha-tested foliage), and MSAA is off whenever ambient occlusion runs
(`passPlan.ts`: the geometry pass can't share a multisampled depth). Unreal (TSR) and HDRP (TAA, DLSS/FSR) resolve all of
it temporally, and their screen-space effects (SSR, SSGI, volumetrics) lean on the same history to hide noise. We have no
per-pixel motion, so neither temporal anti-aliasing nor motion blur is possible, and ADR 0687's effects would have to
denoise spatially.

Babylon 9.32 ships what is needed as frame graph tasks: `FrameGraphGeometryRendererTask` writes velocity
(`PREPASS_VELOCITY_TEXTURE_TYPE`, skinned meshes included), `FrameGraphTAATask` (Halton jitter of the projection,
history reprojection by velocity, neighbourhood clamping) and `FrameGraphMotionBlurTask` (object-based, from velocity).

## Decision

**Motion vectors.** The pass plan gains `geometry.velocity`. When anything in a camera's plan reprojects history (TAA,
ADR 0687's SSR/SSGI), the geometry pass adds a linear velocity target (RG half float). Velocity is the plan's to
request: the one rule is `needsVelocity` in `passPlan.ts`, and the key includes it (`geometry(depth,normals,velocity)`).
Babylon's motion blur decodes a different encoding (cube-rooted, biased, alpha as coverage) and its TAA requires the
linear one, so motion blur gets its own target, `geometry.blurVelocity` (RGBA half float, keyed `blurVelocity`); with
both on the pass writes both. Meshes written back into the scene depth (ADR 0663) write their motion too.
Particles write neutral velocity (Babylon's rule); they are drawn after TAA's history is formed only through the clamp.

**Temporal anti-aliasing.** `AntialiasMode` gains `"taa"`. With it the camera's render pass is not multisampled, the
projection is jittered (8-sample Halton, Babylon's), and a `taa` pass runs right after the render pass and the
volumetric/low-res composites, before ambient occlusion, depth of field and bloom: the effects then work on a stable
image, and the finish pass stays last. History reprojects through velocity and is clamped to the current neighbourhood
(`reprojectHistory`, `clampHistory` on). The history resets when the camera cuts (a teleport further than
`taaResetDistance`, 5 m a frame, or a projection change) and when the graph rebuilds. The reset distance is a constant
(`TAA_RESET_DISTANCE` in `render/temporalHistory.ts`, the renderer-neutral cut rule), not a setting. TAA runs whenever
the tier asks for it, even on a tier without post-processing (it needs the composer, as FXAA does). The jitter goes into
materials' vertex stage through Babylon's TAA material plugin, so motion vectors stay unjittered; materials without
plugin support (raw shader materials) aren't jittered and get no anti-aliasing from it.

**Temporal upscaling (deferred).** The intent: with `taa`, a tier's `renderScale` below 1 renders the scene at that
scale and TAA resolves into the camera's full-size texture. Babylon 9.32's `FrameGraphTAATask` sizes its history and
output to its source texture, so it can't resolve into a larger one, and `renderScale` is applied as the canvas's
hardware scaling (the whole canvas, not per camera texture). TAAU therefore waits for our own resolve pass (or a
Babylon task that takes an output size); until then `renderScale` behaves as before, with or without TAA.

**Motion blur.** `PostProcessing` gains `motionBlur` (off), `motionBlurIntensity` (shutter fraction, 0.5) and
`motionBlurSamples` (16). The tier gains `motionBlur: boolean`. The `motionBlur` pass runs after depth of field and
before bloom. It is Babylon's object-based blur, which reads velocity only (camera motion is in the velocity too);
strength and samples are set each frame without a rebuild (a new sample count recompiles the shader).

**Tiers.** Defaults: Low `off`, Medium `fxaa` (unchanged), High `taa`, Ultra `taa`; `motionBlur` false/false/true/true.
A tier written before this keeps its stored `antialias`. `pipelineTierKey` takes `motionBlur`.

**Editor.** Editor viewports keep their tier's anti-aliasing except while the camera moves under the user's hand: TAA
resets on each navigation step so the view never smears. The renderer marks the scene view's own camera
(`RenderPolicy.sceneView`), and for it any change of view, turning included, is a cut; no editor input hook is needed.
The scene view's preview of the scene camera's post-processing leaves motion blur out, as it does depth of field. The
overdraw view (ADR 0674) draws without effects, so without TAA.

**As built (2026-12-06).**
- **The engine's own resolve** (`render/babylon/temporalAA.ts`, `taaShaders.ts`) replaces Babylon's
  `FrameGraphTAATask`. Babylon's resolve has three flaws: it reads the history bilinearly, which blurs it a little
  more each frame; its RGB min/max clamp starts from fixed values; and it blends a fixed 5 %. Moving things and
  anything drawn without motion vectors (particles, sprites) smeared.

  The new resolve is written once in KSL and compiled to WGSL and GLSL. It reprojects along the longest motion
  vector of the 3×3 neighbourhood and reads the history with a 5-tap Catmull-Rom filter. It then clips the history
  toward the neighbourhood's mean, inside one standard deviation in YCoCg, and blends in a tonemapped space. The
  current frame weighs 10 %, rising with speed to 50 %. Off screen or after a cut the current frame is used alone.

  The jitter is a Halton (2, 3) sequence of 8 offsets, put into the scene's materials only while the camera's own
  pass draws (`taaJitter.ts`). The history is the task's own half-float history texture.
- **Orthographic cameras get SMAA where the tier says TAA** (`resolvePostEffects`): 2D scenes are mostly sprites and
  particles without motion vectors, which TAA can only clip or blur.

## Alternatives considered

- **FSR 2/3 or DLSS** — vendor SDKs are native (DLSS) or need a port to WGSL/GLSL with their own licensing and
  validation; TAAU from Babylon's TAA gets most of the benefit. Revisit on the native path (ADR 0540).
- **Write our own TAA** — Babylon's handles jitter, history and clamping inside the frame graph; owning it adds code
  with no gain until we need variance clipping or sharpening beyond Babylon's.
- **Keep MSAA as High's default** — cheaper and sharp, but leaves specular and alpha aliasing, and ADR 0687's effects
  need history anyway.

## Consequences

**Positive**
- Shader and geometric aliasing resolved; MSAA no longer fights ambient occlusion.
- One velocity target shared by TAA, motion blur, SSR and SSGI.
- Once temporal upscaling lands (deferred, see above), a lower `renderScale` with TAA keeps a sharp output.

**Negative / costs**
- One more geometry-pass target (4 bytes/pixel) and a history texture per camera (8 bytes/pixel).
- Temporal ghosting on fast, thin or particle content; the clamp limits it, it doesn't remove it.
- Objects moved by teleport (not physics) smear for one frame unless the camera-cut rule catches it.
- With both TAA and motion blur, two velocity targets (Babylon's two encodings).
- Babylon's jitter plugin applies to every plugin-capable material while a TAA task lives (render textures and the
  editor's overlay included), and a graph rebuild with TAA recompiles those materials (the plugin is switched off and on).

## Deprecates

Nothing. MSAA, SMAA/FXAA stay as tier choices.

## Open questions

- Temporal upscaling: our own resolve pass (or a Babylon TAA task with an output size), then per-camera render scale.
- A sharpening pass after TAAU (CAS-style) if users report softness.
- Per-object "no velocity" flag for scripted teleports.

## References

- `src/engine/render/passPlan.ts`, `src/engine/render/postEffects.ts`, `src/engine/render/temporalHistory.ts`, `src/engine/render/babylon/frameGraph.ts`
- Babylon `FrameGraph/Tasks/PostProcesses/taaTask`, `motionBlurTask`, `Rendering/geometryRendererTask`
- Karis, "High Quality Temporal Supersampling", SIGGRAPH 2014
