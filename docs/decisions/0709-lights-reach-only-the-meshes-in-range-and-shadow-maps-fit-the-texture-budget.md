# 0709. Lights reach only the meshes in their range, and a draw's shadow maps fit the GPU's texture budget

- **Status:** Proposed
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0053, 0079, 0080, 0688, 0699, 0700, 0702

## Context

Babylon gives every mesh every light (`Light.canAffectMesh` checks include/exclude lists and layer masks, never range).
The PBR material lights with the first `maxSimultaneousLights` (8, `enginePbr.ts`) and samples a shadow map for each one
that casts. In the tech demo every one of 1,503 meshes has all 12 lights, 7 of them shadowed: the tavern's display
light, fire, firelight and IES bar spot light the cliffs and the sea, and which 8 a material takes is the scene's order,
not what's near.

- **WebGL2 and many Android GPUs allow 16 textures in a fragment shader.** A PBR draw needs its own maps (albedo,
  normal, metal-roughness, environment, BRDF, lightmap and direction, probe volume, contact mask), then a shadow map per
  shadowed light (two with PCSS), the IES profile, and the area lights' two LTC tables. Measured in Edge with WebGPU
  removed: 680 programs fail with "texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)". Babylon's effect
  fallbacks drop shadows one light at a time, so most draws recompile several times and some never compile: the tavern's
  walls and roof don't draw at all, and the WebKit tech demo spec fails.
- **WebGPU's default limit is the same 16 sampled textures a stage.** Desktop D3D12 adapters raise it, so the Windows
  editor doesn't show the problem, but a WebGPU Android phone (the low-end target) would.
- **Cost, measured:** culling the lights by range on the desktop changed nothing at Low (the frame is CPU-bound), but
  every lit pixel still loops over all 12 lights and samples all 7 shadow maps.

Unreal and Unity both cull light-primitive interactions by bounds: a light affects only the primitives its range
reaches. On devices with few texture slots Unity caps the shadowed additional lights (URP's shadow atlas has a fixed
number of slots) and lights the rest unshadowed.

## Decision

**1. A point, spot or area light reaches only the meshes its range touches.** The rig's lights get a `canAffectMesh` that
also tests the mesh's world bounding sphere against the light's range (and a spot's cone when its direction doesn't
animate). Babylon computes `mesh.lightSources` from it.

- **Static meshes** (frozen world matrix: batches, terrain, decals) resolve their lights once, and again only when a light
  moves, changes range or comes and goes.
- **Moving meshes** keep every light, as now. Re-resolving them as they move would change their shader defines (a
  variant per light set) and compile mid-play, the hitch ADR 0699 removed.
- **Directional, ambient and clustered lights** reach every mesh, as now.

**2. A draw samples no more shadow maps than the texture budget allows.** The budget is the device's fragment-texture
limit (`engine.getCaps().maxTexturesImageUnits`) minus what the material itself needs (counted from its defines). Over
budget, the shadowed lights farthest from the mesh (bounding-sphere centre to light) light it unshadowed. This is
decided when the material's defines are prepared (the engine's PBR plugin), so the shader compiles once and never goes
through Babylon's failing fallbacks.

**3. Warm-up (ADR 0080) warms what is drawn.** A static mesh's light set is fixed before warm-up draws it, so warm-up
draws the real mesh's variant. The variant report names a light-set miss like any other.

## Alternatives considered

- **Only cap the shadowed lights (no range culling).** Fixes the compile failures, but keeps 12 lights per pixel, and
  which lights keep their shadows still follows scene order unless each mesh measures distances anyway.
- **Only cull by range.** Not enough: inside the tavern the sun's cascades, both lighthouse beams (range 900 m) and four
  tavern lights still need more than 16 textures.
- **A shadow atlas (Unity's way).** One texture for every local shadow map ends the problem at its root, but Babylon has
  no atlas: it would mean replacing its shadow generators and their shader code. Kept as an open question.
- **Re-resolve moving meshes' lights every frame (Unity's per-object lights).** Unity's shaders loop over a per-object
  light count without recompiling. Babylon's light count and shadow type are compile-time defines, so this would compile
  new variants during play.
- **Lower `maxSimultaneousLights` on WebGL.** Without culling, it keeps the first N lights in scene order: outdoors it
  would keep the tavern's lights and drop the beams.

## Consequences

**Positive**
- WebGL2, WebKit and 16-texture GPUs compile every material the first time, and the tavern draws.
- Pixels outside a light's range stop paying for it; shaders get shorter.
- The 8 lights a material takes are the ones that reach it.

**Negative / costs**
- More shader variants: meshes lit by different light sets compile separately (warm-up compiles them before play).
- A moving mesh keeps all lights and can still go over budget; the budget rule (part 2) then drops its farthest
  shadows.
- Moving a shadowed light re-resolves the static meshes it can reach, which can compile variants: the same cost as
  turning a light on, which ADR 0699 parks for.

## Deprecates

Nothing.

## Open questions

- A shadow atlas for local lights would remove the per-light texture cost entirely.
- Should a tier cap shadowed local lights per draw below the device's limit (Unity's "additional lights shadows" count)?

## References

- `src/engine/render/babylon/lighting.ts` (the rig, `setShadowEnabled`, area-light selection)
- `src/engine/render/babylon/enginePbr.ts` (`maxSimultaneousLights`)
- Babylon `Light.canAffectMesh`, `AbstractMesh._resyncLightSources`, `PrepareDefinesForLights`, `EffectFallbacks`
- Measurement: Edge with `navigator.gpu` removed, the tech demo at stations 1 and 7, build log 2026-12-08
