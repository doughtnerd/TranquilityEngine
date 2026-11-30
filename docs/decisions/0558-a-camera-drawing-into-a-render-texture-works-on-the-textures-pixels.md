# 0558. A camera drawing into a render texture works on the texture's pixels, and the Camera owns the aspect it draws at

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0056, 0073, 0108, 0109, 0154, 0533, 0556

## Context

ADR 0556 left an open question: a `Camera` with a `targetTexture` computed its rays and screen points
(`screenPointToRay`, `viewportPointToRay`, `worldToScreenPoint`, `aspect`) on the canvas rectangle, while the camera
rig (`render/babylon/cameraRig.ts`) drew it at the render texture's aspect, read from the Babylon texture pool. Two
places decided "the aspect a camera draws at", and they disagreed: a 300×100 texture camera on an 800×400 canvas drew
at 3:1 while its rays assumed 2:1, so picking or projecting through it missed. A pixel-perfect texture camera also
counted the canvas's device pixels for its whole-number zoom and snapping, not the texture's.

## Decision

The `Camera` component owns the pixel grid it draws on, and everything else reads it from there.

- A camera whose `targetTexture` is in the project draws on that texture's pixels (pixel ratio 1), over its whole
  area: its viewport rectangle doesn't apply (the rig already drew the whole texture). `aspect`, the rays, the screen
  points (pixels from the texture's top-left, as Unity's `Camera.pixelWidth` follows its target texture) and the
  pixel-perfect zoom and snap all use it. Otherwise the canvas grid as before (ADR 0154).
- The texture's size comes from one small module, `render/renderTextureAsset.ts`: `renderTextureSize(path)` reads
  the asset through `Assets` and the lenient `parseRenderTexture` (so a bad value gives the same default the pool
  makes), parsed once per asset value. It works headless, without a renderer.
- The rig projects every camera at `Camera.aspect` and no longer reads the target's size for it.

## Alternatives considered

- **Give the render surface a "target size" query for the Camera** — the rays would still be wrong headless (no
  surface), and the size is an asset fact, not a renderer one.
- **Keep the canvas grid for a texture camera's rays and only fix the aspect** — the screen points would be in
  canvas pixels over a picture the canvas doesn't show; Unity uses the texture's pixels.

## Consequences

**Positive**
- One owner for the aspect a camera draws at; the rig and the projection maths can't drift apart again.
- Picking through a render texture (map the texture UV to its pixels, then `screenPointToRay`) works.

**Negative / costs**
- Behaviour change: a texture camera's `aspect`, rays and screen points now follow the texture (they followed the
  canvas), and a pixel-perfect texture camera zooms and snaps by the texture's pixels (it used the canvas's).
- A texture asset removed from the project while the pool still holds its texture: the camera's maths falls back to
  the canvas, and the rig now draws at that aspect too (it used the stale texture's). Editor-only, transient.

## Deprecates

The rig's own read of the render target's size for the projection.

## Open questions

- The editor's camera wireframe (`editorIcons.ts`) draws every camera at the project's display aspect, a texture
  camera's included.

## As built

- `src/engine/render/renderTextureAsset.ts` (new), `src/engine/render/camera.ts` (`pixelGrid` and `pixelRect`
  answer the texture's grid), `src/engine/render/babylon/cameraRig.ts` (`aspect = c.aspect`).
- Tests: `engine/tests/cameraRays.test.ts` (a texture camera's aspect, rays and screen points),
  `engine/tests/babylonAnimatedCamera.test.ts` (the rig's frustum equals the rays', plain and pixel-perfect); both
  fail without the change.
