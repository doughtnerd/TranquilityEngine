# 0717. Canvas views draw through stable view cameras, so a camera switch keeps the frame graph

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Related:** 0075, 0129, 0533, 0685, 0716

## Context

The frame graph rebuilds when its layout key changes, and the key holds each view's Babylon camera, because the
graph's passes (geometry, shadows' cascades, contact shadows, volumetric fog, TAA, SSR, SSGI, post) hold the camera
they draw with. The camera rig made one Babylon camera per engine `Camera`, so every switch of the drawn camera (a
tour's next shot, a cutscene's cut, a player swapping cameras) rebuilt the graph and recreated every shadow generator:
about 100 ms with the frame undrawn, after ADR 0716 (up to 1.5 s before it). The tech demo's tour cuts every 22 s.

## Decision

The cameras drawn on the canvas draw through one Babylon camera per canvas view, in view order (`camera:view0`, …),
owned by the camera rig. Each sync copies the drawn camera's pose, projection, clip planes and layer mask into its
view's camera; `babylon(camera)` returns that view camera while the camera is on the canvas, so the frame graph,
picking, the editor's gizmos and the per-view feature context all see the same one. Each engine camera keeps its own
Babylon camera as the place its state is worked out, and a camera drawing into a render texture draws with it.
Unity's URP and Unreal likewise keep their render setup across a change of camera.

Temporal history needs nothing new: TAA, SSGI and automatic exposure already reset on a cut detected from the pose
(ADR 0685, 0707), which a switch between cameras is.

## Consequences

- A camera switch no longer rebuilds the frame graph. Over 200 s of the tour at Low (headless Edge, built editor) the
  graph rebuilt 5 times, all for the arcade cabinet's screen camera waking or sleeping (a view added or removed) and
  the first quality switch; before, it also rebuilt at each of the 9 cuts.
- Babylon state kept per camera (active mesh lists, LOD choices) now belongs to the view, and is reworked each frame
  as before.
- Adding or removing a view (a render-texture camera waking, split screen) still rebuilds the graph.

## Alternatives considered

- **Retargeting each pass to the new camera:** every pass module would need a camera setter, and the cascaded shadow
  task recreates its generator when its camera changes.
- **A proxy camera inside the frame graph only:** materials and features that look things up by `scene.activeCamera`
  during the frame would see the proxy while the per-view context saw the engine camera's own.
