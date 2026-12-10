# 0711. A point light's cube faces draw only their own casters, and only when those changed

- **Status:** Proposed (built: awaiting acceptance)
- **Date:** 2026-12-10
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0702, 0699, 0710

## Context

ADR 0702 draws a point or spot light's shadow map only when something within its reach changed, and draws a skinned or
morphed caster's map every frame. In the tech demo the market's brazier (a point light, 11 m) has walking townsfolk in
reach, so its cube map redrew every frame: every caster in reach, about 192 at Low, into all six faces. The build log put
this down to the light's flicker; the flicker changes only the intensity, which 0702's key doesn't include.

Babylon draws a cube render target's whole render list into each face: its object renderer doesn't cull a custom render
list against the face's frustum. A caster within reach is usually seen by one to three faces.

Unreal's cached shadow maps for movable point lights redraw only what changed; engines that draw cube shadows face by
face (Unreal's per-face culling, HDRP's six views of a point light) cull each face's casters against its frustum.

## Decision

- **Per-face casters.** A point light's map hands Babylon, for each face, only the casters within reach whose bounding
  sphere reaches the face's frustum (four side planes at the light's `shadowAngle`/2; the faces come from the light's own
  `getShadowDirection`, so Babylon's swapped ±Y order is followed). Spot lights keep one list (0702's cone).
- **Per-face caching.** Each face keeps 0702's key (the light's numbers, then each caster's id, matrix flag and
  thin-instance version) for its own casters. A face whose key is unchanged and holds no skinned or morphed caster keeps
  what it drew: its render list is empty and its clear is skipped (an observer placed first on the map's
  `onClearObservable` stops the generator's clear), so the texture keeps its contents (WebGPU loads them, WebGL leaves them).
- **When every face draws:** a new generator or a new map (the generator remade it), the light moved or changed reach,
  the warm-up (`drawUndrawn`, so every caster's shadow-depth variant compiles, ADR 0699), and blurred exponential maps,
  which blur the whole cube after it draws.
- The map is still skipped entirely when no face changed (0702).

## Alternatives considered

- **Splitting static and movable casters** (Unreal's static cache plus a per-frame movable layer): keeps a face with a
  walking figure cheap too, but needs a copy of the cached depth before each draw and blending or depth restore that
  differs between WebGL and WebGPU. A later step if per-face caching isn't enough.
- **Updating animated maps every few frames, or one face per frame:** visibly late shadows on moving figures.
- **Leaving 0702 as it is and dropping the townsfolk's shadow casting near lights:** a content workaround for an engine cost.

## Consequences

**Positive**
- A face with no change costs nothing; a walking figure redraws the faces it is in with only their casters, instead of
  six faces of every caster in reach. Faces that do draw draw roughly a third of the casters they drew before.

**Negative / costs**
- A face's frustum test uses bounding spheres, as 0702's reach test does; a skinned caster's bind-pose bounds decide which
  faces it is in.
- Skipping a face's clear relies on Babylon's clear going through the render target's `onClearObservable`, as it does in
  9.32; an upgrade that clears elsewhere would show as stale faces.

## Deprecates

Nothing.

## Open questions

- Not measured on a GPU yet (built in a session without one): the brazier's draws per frame before and after.

## References

- `src/engine/render/babylon/localShadows.ts`, `shadowPasses.ts`.
- Babylon.js `ObjectRenderer.render` / `_prepareRenderingManager` (custom render lists aren't frustum-culled),
  `RenderTargetTexture`'s `onClearObservable`.
- Test: `src/engine/tests/babylonLocalShadows.test.ts` ("cube faces").
