# 0711. A point light's cube faces draw only their own casters, and only when those changed; static casters are cached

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
- **Static casters are cached; movers are drawn over them** (§2, Unreal's cached shadow maps for movable lights, which
  keep static primitives and redraw movable ones each frame). A caster within reach is a *mover* while it is skinned or
  morphed, or for `SETTLE_FRAMES` (30) frames after its matrix or thin instances last changed; the rest are static, and
  only they are in a face's key. Once a mover has been in reach of a light, its map draws in two passes:
  - **Static pass,** only for faces whose static casters changed: drawn and cleared as above, then copied into a cache
    cube of the same size and format (`cubeFaceCopy.ts`: a full-screen draw into each cache face that reads the map
    along each pixel's direction, from the face's own view-projection, so no table of face orientations or backend Y
    flip is involved).
  - **Mover pass,** for faces with movers (and once more after the last leaves, so its shadow goes): the face's depth is
    cleared, its contents restored from the cache by the same copy, and its movers drawn with blending `min` (the map
    holds distances: the nearer wins, the same result as the depth test, with no depth buffer to restore).
  - **Which maps:** point lights whose map holds distances that blend by the minimum: Poisson or unfiltered (Babylon
    turns PCF and PCSS into Poisson for cubes), in half float (blendable on WebGL2 and WebGPU; 32-bit float blending
    is an extension). Others, spot lights included, draw a face's movers with its static casters (the rules above). A
    light that never had a mover in reach keeps no cache.
- **Shadow distances over the light's own range** (§3). Babylon scales a point or spot map's stored distances by the
  light's `shadowMinZ`/`shadowMaxZ`, else by the *active camera's* near and far. A kept face (0702 or this record) then
  meant something else after a cut to a camera with another far plane, and an 11 m light's distances were spread over the
  camera's 6 km. Lights with a range now set `shadowMinZ` 0.05 m and `shadowMaxZ` their range (`lighting.ts`); every
  face's key also holds the two distances, for lights without a range.

## Alternatives considered

- **Restoring the depth buffer instead of blending:** a copy of a depth texture differs per backend (WebGPU can't copy
  `depth24plus`; WebGL2 needs a framebuffer blit) and reaches into the engine's private render-pass state; the colour
  copy and `min` blending use only Babylon's public drawing.
- **A second shadow generator for the static casters,** its map as the cache: it would take the camera's near and far
  at its own render time and could disagree with the live map; and a Babylon light it needs would join every mesh's
  light list.
- **Updating animated maps every few frames, or one face per frame:** visibly late shadows on moving figures.
- **Leaving 0702 as it is and dropping the townsfolk's shadow casting near lights:** a content workaround for an engine cost.

## Consequences

**Positive**
- A face with no change costs nothing; a face with a walking figure costs one full-screen copy and the figure's own draws,
  instead of six faces of every caster in reach. In a WebGL check (SwiftShader: one point light, six static boxes and a
  moving one over a ground) the frame's draws fell from 56 to 12 and the image matched a full redraw pixel for pixel,
  while moving, stopping and settling; breaking the restore made 340–2,700 pixels differ.
- A cut between cameras no longer leaves point and spot maps with distances scaled for the old camera, and short lights'
  maps have their half-float precision where their casters are.

**Negative / costs**
- A light with movers keeps a second cube of its map's size (at High, a 1,024² half-float face: about 12 MB).
- A caster that starts or stops moving redraws its faces' static casters once (it leaves or joins the static set).
- Casters closer than 5 cm to a point or spot light don't shadow.
- A face's frustum test uses bounding spheres, as 0702's reach test does; a skinned caster's bind-pose bounds decide which
  faces it is in.
- Skipping a face's clear relies on Babylon's clear going through the render target's `onClearObservable`, as it does in
  9.32; an upgrade that clears elsewhere would show as stale faces.

## Deprecates

Nothing.

## Open questions

- Not measured on a GPU yet (built in a session without one): the brazier's draws per frame before and after, and the
  WebGPU path (the WebGL path was checked as above).

## References

- `src/engine/render/babylon/localShadows.ts`, `cubeFaceCopy.ts`, `shadowPasses.ts`, `lighting.ts`.
- Unreal Engine: cached shadow maps for movable lights (`r.Shadow.CacheWholeSceneShadows`, static and movable primitives).
- Babylon.js `ObjectRenderer.render` / `_prepareRenderingManager` (custom render lists aren't frustum-culled),
  `RenderTargetTexture`'s `onClearObservable`.
- Tests: `src/engine/tests/babylonLocalShadows.test.ts` ("cube faces", the stored distances), `babylonLighting.test.ts`
  (shadow distances follow the range). The split needs a real GPU texture (Babylon's NullEngine makes none): checked in
  a browser as above.
