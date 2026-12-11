# 0714. Static draws are cached as WebGPU render bundles per pass

- **Status:** Superseded by [0715](0715-draw-caching-dropped-the-frame-cost-is-per-object-work.md) (accepted 2026-12-10, revised on acceptance; phase 1 measured under 1 % of the frame)
- **Date:** 2026-12-10
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0081, 0129, 0710, 0711, 0713

## Context

After 0713 the tech demo is CPU-bound on the main thread. Profiled on the built editor (headless Edge, WebGPU), the tour
paused in the tavern at High: 93 ms a frame. Work that runs for every draw in every pass takes about a quarter of it:

| Per draw, every pass | Share of the frame |
|---|---|
| `isReadyForSubMesh` (defines check, effect lookup) | 7.3 % |
| `bindForSubMesh` (material, mesh and light uniforms, textures) | 8.4 % |
| Engine `_draw` (bind groups, pipeline lookup, encoding) | 7.2 % |
| Instance buffer refill and its draw | ~3 % |

The main camera's colour pass costs 7.6 ms for about 115 draws: roughly 65 µs of JavaScript per draw. The depth/normal
pass (8.5 ms) and the sun's cascades (7.5 ms) draw mostly the same static meshes again. Almost all of those meshes
don't move and don't change material from one frame to the next, but Babylon re-checks, re-binds and re-encodes each of
them every frame in every pass.

Unreal caches a mesh draw command per static primitive per pass and only rebuilds it when the primitive or its
material changes. Unity's SRP Batcher and GPU Resident Drawer avoid the same per-draw setup by keeping per-object data
in persistent buffers and recording draws once. WebGPU's equivalent is the render bundle: a recorded list of
`setPipeline`/`setBindGroup`/`setVertexBuffer`/`draw` calls replayed with `executeBundles` at almost no CPU cost. The
buffers it binds can change contents freely; only the binding (which buffer, which texture view) is fixed.

Babylon has whole-frame snapshot rendering (`engine.snapshotRendering`), which records every pass of a frame and
replays the lot. It requires the same passes and draws every frame. The engine's frame changes all the time: culling
per camera, kept shadow faces that skip their pass (0711), cuts between tour cameras, the arcade waking. A snapshot
would be invalidated constantly.

## Findings before building

Checked on the built editor, tour paused in the tavern at High (headless Edge):

- **The ceiling is real.** Hiding every static opaque mesh (1,426) took the frame from 44 ms to 26 ms (22 → 36 fps).
  Caching can't reach all of that (culling still runs, the first frame records), but most of it is per-draw work.
- **Babylon already bundles per draw, and it doesn't help.** Its WebGPU "non-compatibility" mode keeps one render
  bundle per draw and replays it when nothing changed. Switching it on measured no gain (within noise): it still runs
  readiness and binding for every draw, and those, not the encoding, are the cost.
- **Binding can't be skipped yet.** A static mesh's draw still gets new uniform values every frame, written into
  buffers that belong to that mesh and material: the height fog's density and colour, the volumetric fog's view
  matrices, the probe blend weights, soft-particle depth size (engine material plugins), and each light's colour and
  shadow matrices (Babylon's light binding, done by the first mesh drawn with that light). A replayed bundle would
  draw them with last frame's values. Unity's SRP Batcher has the same rule for the same reason: per-material data
  stays constant, per-view data lives in one shared buffer.
- **Shadow passes are the exception.** Babylon's WGSL shadow-depth shader already reads the light's view-projection
  from the pass's scene buffer; its other inputs (world matrix, bias, depth range) are per mesh and per light and stay
  put while nothing moves.

So the build goes in two phases:

1. **Shadow passes** (sun cascades, spot maps, point-light faces): cached static casters replayed as one bundle per
   pass, as below.
2. **Per-view data in shared buffers, then colour and depth/normal passes.** The engine plugins' per-view and
   per-frame uniforms move out of the material buffer into one buffer per pass; lights' uniforms are written once
   per frame for every light, not by whichever mesh binds first. Then the colour and depth/normal passes cache like
   the shadow passes. Phase 2 gets its own plan (`docs/plans/`).

## Decision

We will cache draw commands for static meshes per pass, as Unreal does, recorded into WebGPU render bundles.

- **What is cached:** a submesh drawn by an object-renderer pass (colour, depth/normal geometry, shadow maps,
  including each cube face) whose mesh is static (frozen world matrix, no skinning, morphs or vertex updates this
  frame) and whose material and effect haven't changed since the last record. Everything else is drawn the usual way
  in the same pass, after the bundle.
- **One bundle per pass and render target** holding its cached draws in the pass's order. It is re-recorded when its
  set changes: a draw added or removed by culling, a material, texture, effect or light-set change, a mesh moving,
  a quality change, or a graph rebuild. Each cached draw has a key (mesh, submesh, effect, material version, the
  pass's render-target format), and the bundle is kept while the frame's keys match the recorded ones.
- **Stable bindings:** each pass keeps its own scene uniform buffer (Babylon's `ObjectRenderer` already makes one per
  renderer), and a cached mesh's own uniform buffer is not rotated within a frame, so the buffers a bundle binds
  stay the same objects. Uniform contents that do change each frame (camera, time, light colours) are written into
  those buffers as now; the bundle needn't change.
- **Recording uses Babylon's own draw path:** while recording, the engine's render pass encoder is swapped for a
  `GPURenderBundleEncoder` and the normal readiness, binding and `_draw` run once. This goes in the Babylon patch
  beside 0713's; Babylon types stay out of the public API (0010).
- **Culling still runs every frame.** Only when its result for a pass equals the last one is the bundle replayed; the
  common case (a still or slowly moving camera, a static world) replays.
- **On WebGL** (no render bundles) nothing changes.
- A guard test: a pass with cached draws produces the same image as the same pass drawn without the cache
  (render-pass comparison through the public API's capture).

## Alternatives considered

- **Babylon's whole-frame snapshot rendering.** Invalidated by any culling change, pass skip or camera cut, which
  happen most frames here.
- **Babylon's fast snapshot mode** additionally skips `scene.render`'s CPU work, but then the engine must update every
  uniform by hand; it fits a scene that never changes.
- **Merge static meshes by material** (Unity's static batching). Cuts draws, but the colour pass already has only about
  60 opaque draws; the cost is per draw, not draw count. It also breaks per-object culling, lightmaps and probes.
  Possible later, alongside this.
- **Make Babylon's per-draw path faster in place** (skip `isReadyForSubMesh` when nothing is dirty, cache bind groups).
  Smaller wins scattered across Babylon's hot path; bundles skip the whole path at once.

## Consequences

**Positive**
- Static draws in every pass cost close to nothing on the CPU after the first frame they're stable. Estimated from the
  profile: 15–20 ms of the 93 ms frame at High in the tavern, more where the camera holds still.
- Shadow cascades and the depth/normal pass, which redraw the same static meshes, gain most.

**Negative / costs**
- More Babylon patch surface: the render-pass encoder swap, the bundle record/replay, and keeping per-mesh uniform
  buffers from rotating.
- A wrong cache key draws stale state (an old texture, a moved mesh in its old place). The comparison guard test and
  conservative keys (anything not proven static is drawn normally) contain it.
- Memory for one bundle per pass; small.
- The rest of the frame (sync, scripts, particles, physics: about half of it) isn't touched by this.

## Deprecates

Nothing.

## Open questions

- Whether transparent static draws can be cached too (their order depends on camera distance; likely only when the
  sort result is unchanged).
- Whether skinned or instanced meshes with unchanged instance sets join later.

## References

- Profile and per-task timings: [docs/design/techdemo/build-log.md](../design/techdemo/build-log.md), 2026-12-10 entry.
- Unreal Engine, "Mesh Drawing Pipeline": cached mesh draw commands for static primitives.
- Unity, SRP Batcher and GPU Resident Drawer.
- WebGPU specification, `GPURenderBundleEncoder` and `executeBundles`.
