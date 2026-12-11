# 0713. Shared shadow samplers, the cloud shadow without volumetric clouds, and per-frame cost fixes

- **Status:** Proposed (built: awaiting acceptance)
- **Date:** 2026-12-10
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0075, 0444, 0696, 0710, 0711, 0712

## Context

After 0710 to 0712 the tech demo still had these problems at Low: the head drawn as eyeballs and hair with no skin,
the scene too bright, orange hair, and 15–35 fps. Measured in headless Edge (WebGPU), dev server and built editor:

- **Samplers.** WebGPU allows 16 samplers per shader stage. Babylon's WGSL processor declares a sampler for every
  texture, and every shadow map brings its own (`shadowTextureN` plus a comparison `depthTextureN`). A PBR material lit
  by several shadowed lights went over 16 ("number of samplers (17–21) exceeds 16"). Its pipeline was rejected and the
  mesh wasn't drawn: the head's skin, the pier, the ship, crates, cliffs, water and buoys at Low.
- **Sun.** The sun's colour is dimmed by the clouds' shadow, which the volumetric clouds compute. Low draws no
  volumetric clouds, so the sun had no cloud shadow and was 3.6× brighter than on High (30,067 against 8,421).
- **Hair.** The Marschner TT lobe (light through the strands) was added even where the hair faces the light: the hair
  was orange in direct sun.
- **Masked materials.** Babylon cuts out from a texture's alpha only when the texture says it has alpha
  (`hasAlpha`). The built-in albedo slot never set it, so no masked or hair material ever cut out.
- **SharedLooks.** An asset material copied before its textures loaded never got them (the rope lines drew untextured).
- **Frame cost.** Profiling the built editor:
  - A line, trail or ribbon rewritten each frame marked every submesh's defines dirty (Babylon's
    `Geometry.updateVerticesData` → `_notifyUpdate` → `markAsAttributesDirty`), about 235 times a frame. Each of
    those submeshes prepared its defines again in every pass.
  - Sprite batches were never frustum-culled (`alwaysSelectAsActiveMesh`). The arcade mini-game's 100-odd sprites,
    far above the bay, were sorted and drawn by every camera.
  - The arcade cabinet woke its mini-game (and its camera, a whole extra frame graph view) by the free-roam camera's
    distance. That camera waits wherever it was left, so during the tour the mini-game could run all the time.

## Decision

- **Shadow samplers are shared** (Babylon patch, `webgpuShaderProcessorsWGSL`): before samplers are numbered, every
  `shadowTextureN` sampler of one type is merged into the first, and every `depthTextureN` comparison sampler into the
  first. All shadow maps are sampled with the same filtering and addressing, so one sampler serves them all. Babylon
  isn't in the public API (0010); this stays inside the patch.
- **The cloud shadow without volumetric clouds:** when the sky has volumetric cloud layers but the tier draws none,
  the clouds' noise and shadow kernels still run, at low quality and every `CLOUD_SHADOW_INTERVAL` frames, and the sun
  uses their shadow as on higher tiers. The sun is as bright on every tier.
- **Hair backlit term:** the TT lobe is scaled by `smoothstep(-0.5, 0, dot(N, L))`, as Unreal's hair shading model
  does with its Backlit input: light comes through hair that faces away from it.
- **A built-in albedo texture says it has alpha** when the material takes alpha from it.
- **SharedLooks** copies an asset again once its textures have loaded, if the first copy was made while loading.
- **New vertex values don't dirty defines** (Babylon patch, `geometry.js`): `updateVerticesData` and
  `updateVerticesDataDirectly` keep the buffer's kind and layout, so they no longer mark the meshes' attribute
  defines dirty. `setVerticesData` (a new or resized buffer) still does.
- **Sprite batches are culled by their bounds**, kept current when their vertices move. A batch holding a matrix set
  for one camera (0444) is still always drawn, since culling saw another matrix.
- **The tech demo's arcade wakes by the drawing camera** (`Camera.main`), not the free-roam camera.

## Consequences

- Materials lit by many shadowed lights compile on WebGPU; there's room for up to 16 other textures.
- If a shadow map ever needs its own filtering (a VSM beside a PCF map), the merge must group by filter. Today every
  shadow map is sampled alike.
- The cloud-shadow kernels cost a little on tiers without volumetric clouds; they run every few frames.
- Code relying on Babylon's re-preparing defines after a data update now has to call `setVerticesData` or mark the
  material dirty. Nothing in the engine did.
- The frame rate rose about 40 % in the tavern at Low (12–15 → 17–22 fps headless; 25–33 → 28–36 on the quay).
  It's still CPU-bound: the rest is spread across draws (Babylon's per-draw readiness and binding), sync, scripts,
  particles and physics, with no single cause left. Getting much more needs structural work such as WebGPU render
  bundles (Babylon's snapshot rendering) or fewer draws through batching.

## Alternatives considered

- **Raise the sampler limit.** 16 is WebGPU's limit on most adapters; not ours to raise.
- **Fewer shadowed lights per mesh.** Hides the bug and loses shadows the scene relies on.
- **A fixed sun intensity on low tiers.** Only right when the clouds are at one coverage; the shadow kernels are
  cheap enough to run.
- **Cull sprites per sprite.** Batches are drawn as one mesh; culling the batch by its bounds is enough here.
