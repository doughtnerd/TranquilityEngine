# 0698. Shader warm-up has a loading speed and a background speed, a frame's draws wait for their pipelines, and shader preparation is shared across engines

- **Status:** Accepted, amended by 0700 (a mesh's own LOD fade warms with the load; WebGL2 already skips a draw while its program links) and 0816 (the warm-up draws again when the passes that draw meshes change)
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0080 (amended: §5), 0120, 0244, 0250, 0616, 0697 (amended: §5 replaces its §5)

## Context

ADR 0616 gives a scene load 15 s to become ready behind its loading screen. Play in the editor makes a new World with
its own WebGPU engine (one engine per World, ADR 0244), so every material effect is prepared again and every pipeline
compiled again, although the editor's World has just done it for the same scene. The tech demo at Cinematic missed the
deadline in the built editor with 171–185 warm-up draws left, at 5–8 frames a second (ADR 0697's open question).

Profiles in Edge (DXC, like WebView2) on the built editor showed where the window went:
- Babylon's shader preprocessing (`#include`s, `#if` evaluation, WGSL conversion) for each of about 475 effects.
- Babylon's scene-wide dirty marking: marking a material walks every submesh of the scene. Material copies, new object
  renderers, the first matrix of a tiled texture and scene-wide marks walked them over and over, about 1.5 s.
- Deferred observer removals spliced shared observer lists one by one when a warm batch was freed, about 0.5 s.
- Material plugins translated their KSL code (ADR 0250) again for every effect, about 0.4 s.
- Small warm batches (`nextBatchSize` keeps an effect budget per frame) behind a screen nobody sees.

## Decision

**1. While a load or an activation waits for readiness, warm batches are large.** With async compiles the warmer takes
`LOAD_BATCH` (256) meshes a batch instead of its per-frame budget (`render/babylon/warmUp.ts`): nobody sees those
frames. (Async compiles for every draw of the frame are §5.)

**2. Processed shader code is remembered for every engine.** Our Babylon patch (`patches/@babylonjs+core+9.32.0.patch`,
the ADR 0120 include cache's precedent) splits `Process` into `PrepareStage` (includes, code after includes) and
`ConvertStage` (preprocessor, `#if` evaluation, the WGSL processor), and keeps:
- an LRU of processed effects (byte-capped at 128 MiB), keyed by the shader settings, the defines and the two stages'
  prepared code (as ids from a map of recent codes). A hit gives the final code and a copy of the processing context
  (bindings, attributes, varyings: plain data). An effect with a `processFinalCode` function is never matched.
- the parsed `#if` tree of each source text (32 kept), evaluated again for each set of defines.
- `shaderSource(...).text()` remembers each translation (`render/shaderSource/shaderSource.ts`).

**3. Dirty marking that can't reach anything is skipped.** `unmarked(scene, make)` (`render/babylon/materialDirty.ts`)
runs `make` with Babylon's internal block on (its public `blockMaterialDirtyMechanism` marks every material when turned
off). It wraps a material copy's clone and its texture matrices (`materialClone.ts`), a probe copy's reflection texture
and blend plugin (`probeCopies.ts`), the warm-up's blend copies, and `disableImageProcessing` on the object renderers the
engine makes (each has its own render pass, and all of them draw without image processing). The Babylon patch also:
- marks many materials with one walk of the submeshes (`Scene.markAllMaterialsAsDirty`), each material marking only
  the passes it draws in;
- doesn't mark when a texture's first matrix is worked out (`Texture.getTextureMatrix`): every material using the
  texture asks for it while working out its defines, so no defines came from it before;
- removes the observers unregistered within a task in one pass (`Observable._deferUnregister`).

**4. The warm-up has two speeds, as Unreal's PSO precaching** (added after measuring §1–3: the GPU process's shader-module
parsing was the floor). A warm item is first drawn with the materials the scene draws it with; that is all a load waits
for (`PipelineWarmer.busy`, `units`). It's then queued again for its extra variants (blend copies, keyword variants,
probe copies, LOD-fade variants), drawn in budgeted batches once no load or activation is waiting, which nothing waits
for: Unreal's loading screens precache what's needed and leave the rest to gameplay (`FShaderPipelineCache`'s fast and
background modes). The variant report keeps quiet while those are pending (`variantsPending`). A background batch takes
at most `BACKGROUND_BATCH` (4) meshes and starts only once no asynchronous compile is pending (`WarmDeps.pendingCompiles`),
as Unreal's background mode (`r.ShaderPipelineCache.BackgroundBatchSize`) and Unity's `WarmUpProgressively(n)` do: the
GPU process compiles on its main thread, and the page waits for it meanwhile.

**5. A frame's draws wait for their pipelines** (on WebGPU), as Unreal's `r.PSOPrecache.ProxyCreationWhenPSOReady` and
Unity's asynchronous shader compilation. `PipelineReadiness` keeps ADR 0080's async-pipeline hook on for every draw while
the frame graph runs, not only the warmer's: a draw whose pipeline isn't made yet starts an async compile and is skipped,
so the mesh appears a few frames late instead of stopping the frame. This replaces ADR 0697 §5's tier-change window
(every frame now) and covers what the warm-up doesn't reach in time or misses (its spot/point shadow-map and prepass
variants, ADR 0697's open question). Not for draws outside the frame: one made once (Babylon's environment and BRDF
lookup textures, a filter pass), skipped, would stay missing (lit surfaces drew black in the LOD and animation e2e specs
when every draw was async). A capture that must be complete draws inside `AsyncPipelines.blocking(engine, draw)` (a
probe's faces, `probeCapture.ts`). WebGL2 has no async path and is unchanged.

## Alternatives considered

- **Share shader modules by code.** Babylon heads each stage with its defines as comments; stripped, 925 of 950
  modules were still distinct. Dropped.
- **One warm batch of everything behind the loading screen.** Finished later than 256-mesh batches (a 6.4 s frame).
- **Let Play reuse the editor's GPU device.** The editor's pipelines and modules would be reused, but only for Play in
  the editor, not a game started cold; the engine's dispose destroys its device, so it needs a shared-device owner.
- **A longer deadline.** Hides the cost; ADR 0616's 15 s is the owner's.
- **Unity's model only (`ShaderVariantCollection.WarmUpProgressively`, warm a few variants a frame).** The background
  speed of §4 is that; Unity has no loading-screen split of its own, Unreal does, so §4 follows Unreal.

## Consequences

**Positive**
- Measured in Edge on the built editor (tech demo, Cinematic, 2026-12-07): Play's load is ready about 9–10 s after it
  starts, inside the 15 s deadline (it missed it with 171–185 warm-up draws left before; 112 with §1–3 alone), with no
  "wasn't warmed up" line and no GPU error. The load's longest frame is 4–4.5 s, behind the loading screen.
- A tier switch, or a variant drawn before it's warm, never stops a frame on WebGPU.
- A second World preparing the same effects skips Babylon's preprocessing for each of them.
- Every scene with many materials marks less: a mark is one walk of the submeshes, not one per material.

**Negative / costs**
- The patch is larger (about 480 lines) and has to be carried across Babylon upgrades.
- Up to 128 MiB of processed code is kept for the page's life.
- `unmarked` reads Babylon's internal `_forceBlockMaterialDirtyMechanism`; it falls back to marking if that's gone.
- After the load, the background variants compile over the next seconds: frames of 115–145 ms in the tech demo at
  Cinematic in headless Edge (about 90 ms before Play; 150–200 ms before batches were paced). Creating ~925 shader modules costs the GPU process's main thread about 11 s
  (about 12 ms to parse a PBR stage), and the page waits for it whenever it runs.
- Meshes, shadows and variants not warmed yet appear a few frames late on WebGPU instead of stalling (Unreal and Unity
  accept the same).
- ADR 0080's "what's drawn never skips a frame" no longer holds on WebGPU (§5).

## Deprecates

Nothing.

## Open questions

- Variants that depend on what's in view or switched on are ADR 0699's.

## References

- `docs/design/techdemo/build-log.md`, "Play's warm-up and the load deadline (2026-12-07)".
- ADR 0697's open question on the deadline, which this record answers in part.
- Chrome traces: `DeviceBase::APICreateShaderModule` on the GPU process's main thread;
  `DawnClientSerializer::GetCommandSpace` on the renderer's main thread while it waits.
