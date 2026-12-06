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

**Motion vectors.** The pass plan gains `geometry.velocity`. When anything in a camera's plan reads motion (TAA, motion
blur, ADR 0687's SSR/SSGI), the geometry pass adds a velocity target (RG half float). Velocity is the plan's to request:
a pass that needs it says so in `planCameraPasses`, and the key includes it (`geometry(depth,normals,velocity)`).
Particles write neutral velocity (Babylon's rule); they are drawn after TAA's history is formed only through the clamp.

**Temporal anti-aliasing.** `AntialiasMode` gains `"taa"`. With it the camera's render pass is not multisampled, the
projection is jittered (8-sample Halton, Babylon's), and a `taa` pass runs right after the render pass and the
volumetric/low-res composites, before ambient occlusion, depth of field and bloom: the effects then work on a stable
image, and the finish pass stays last. History reprojects through velocity and is clamped to the current neighbourhood
(`reprojectHistory`, `clampHistory` on). The history resets when the camera cuts (a teleport further than
`taaResetDistance`, default 5 m a frame, or a projection change) and when the graph rebuilds.

**Temporal upscaling.** With `taa`, a tier's `renderScale` below 1 renders the scene at that scale and TAA resolves into
the camera's full-size texture (jitter covers the sub-pixel grid). Above 1 it supersamples as today. This is TAAU, not
FSR 2 or DLSS: no vendor library and no new dependency.

**Motion blur.** `PostProcessing` gains `motionBlur` (off), `motionBlurIntensity` (shutter fraction, 0.5) and
`motionBlurSamples` (16). The tier gains `motionBlur: boolean`. The `motionBlur` pass runs after depth of field and
before bloom, reading velocity and depth.

**Tiers.** Defaults: Low `off`, Medium `fxaa` (unchanged), High `taa`, Ultra `taa`; `motionBlur` false/false/true/true.
A tier written before this keeps its stored `antialias`. `pipelineTierKey` takes `motionBlur`.

**Editor.** Editor viewports keep their tier's anti-aliasing except while the camera moves under the user's hand: TAA
resets on each navigation step so the view never smears. The overdraw view (ADR 0674) draws without TAA.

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
- Lower `renderScale` with TAA keeps a sharp output: a cheap performance lever.

**Negative / costs**
- One more geometry-pass target (4 bytes/pixel) and a history texture per camera (8 bytes/pixel).
- Temporal ghosting on fast, thin or particle content; the clamp limits it, it doesn't remove it.
- Objects moved by teleport (not physics) smear for one frame unless the camera-cut rule catches it.

## Deprecates

Nothing. MSAA, SMAA/FXAA stay as tier choices.

## Open questions

- A sharpening pass after TAAU (CAS-style) if users report softness.
- Per-object "no velocity" flag for scripted teleports.

## References

- `src/engine/render/passPlan.ts`, `src/engine/render/postEffects.ts`, `src/engine/render/babylon/frameGraph.ts`
- Babylon `FrameGraph/Tasks/PostProcesses/taaTask`, `motionBlurTask`, `Rendering/geometryRendererTask`
- Karis, "High Quality Temporal Supersampling", SIGGRAPH 2014
