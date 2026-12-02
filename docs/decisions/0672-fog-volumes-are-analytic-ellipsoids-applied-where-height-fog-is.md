# 0672. Fog volumes are analytic ellipsoids, applied wherever height fog is

- **Status:** Accepted, amended by 0675 (volumetric fog)
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0071, 0110, 0126, 0250, 0252, 0670

## Context

Local fog (a ghost ship's fog cloud, a mist bank, smoke filling a room) can only be made with particles today. The
King of Pirates fog cloud is ≈200 overlapping alpha quads and cost +21 ms a frame per cloud in a 2026-12-02
profile (ADR 0670's context): particle fog costs fill in proportion to how many layers overlap, so it is
at its most expensive exactly when it's thickest or the camera is inside it.

The engine already applies **height fog** (ADR 0110) analytically: `heightFog.ts` integrates an exponential density
along the view ray from the eye to each pixel, in a material plugin on every PBR and standard material and through a
hook in custom shaders (the kernel particle draws, ADR 0126). Its maths is written once in KSL (ADR 0250).

Unreal 5.3+ has **Local Fog Volumes**: scaled spheres whose density integral along a ray has a closed form, so each
costs a few arithmetic operations per pixel whatever its density; Unity HDRP has Local Volumetric Fog (froxel
injection, which needs a volumetric fog pass we don't have).

## Decision

We will add a **FogVolume** component: an ellipsoid of fog evaluated analytically in the same places height fog is.

**The component** (`engine.FogVolume`, beside `Fog` in `render/components.ts`, exported from `myco`):
- `density` (extinction at the centre, per metre; default 0.3), `color` (default white), `falloff` (0–1: 0 is a hard
  edge of uniform density, 1 fades quadratically from the centre to the surface; default 1), `radius` (metres,
  default 10). The node's transform (position, rotation, non-uniform scale) shapes the ellipsoid, so a flattened
  cloud is a scaled node.
- Any number in the World; the renderer applies the **8** nearest the active camera whose ellipsoids are in view
  (the low particle quality applies 4).

**The maths** (KSL, in `heightFog.ts`'s shader source so every dialect gets it): per volume, the view ray from the eye
to the pixel is moved into the volume's unit-sphere space (one inverse matrix, a uniform); the segment inside the
sphere is found by ray–sphere intersection; density along it is `density · (1 − falloff · r²)`, and since `r²` is a
quadratic in the ray parameter, its integral over the segment is a cubic in closed form. Optical depth is scaled back
by the ray's length change. Volumes add their optical depth and their colour weighted by it; the result mixes after
distance and height fog: `colour = mix(colour, volumeColour, 1 − e^(−opticalDepth))`.

**Where it applies.** Through the existing height-fog plugin and hook: every PBR and standard material (meshes,
sprites, water) and the kernel particle draws, so particles inside a volume fade into it exactly like the surfaces
behind them. A define (`MYCO_FOG_VOLUMES`) compiles it in only while the scene has volumes (turning it on or off
recompiles once, like height fog); counts and values are uniforms (an array of 8 inverse matrices and parameters).
Additive particles fade towards black, as with height fog. The sky is not fogged by volumes.

**Who syncs it.** The core fog feature (`render/babylon/fog.ts`, `FOG_SPEC.types` gains `FogVolume`) gathers enabled
volumes each frame, picks the 8, and sets them on the scene with `setFogVolumes(scene, volumes)` next to
`setHeightFog`. The selection rule (nearest, in view) is a pure function in `render/fogVolumes.ts`, unit-tested.

**The King of Pirates fog cloud** becomes a FogVolume authored on its prefab, scaled to a
flat ellipsoid matching `CLOUD_RADIUS`, faded by the client script as the cloud thins (`density`), plus a reduced rim of
particles for motion.

## As built

(2026-12-02; the King of Pirates fog cloud is separate work.)

- **Component:** `FogVolume` in `render/components.ts` (fields as above), exported from `myco`. Editor: Create >
  Effects > Fog Volume (`nodeKinds.ts`), Add Component > Rendering (`componentCategories.ts`), and an icon with the
  ellipsoid's three great circles as a wireframe (`render/babylon/editorIcons.ts`), since the volume has no mesh to click.
- **Selection and shape:** `render/fogVolumes.ts` (pure): `selectFogVolumes` keeps the volumes whose bounding spheres
  are inside every view plane, nearest first, measured to the bounding sphere's surface (zero for every volume the eye
  is inside) then to its centre; `fogVolumeLimit` (8, 4 on low particle quality); `fogVolumeShape` turns the node's
  world matrix and `radius` into the world-to-unit-sphere rows and the bounding sphere (longest scaled axis).
- **Uniforms:** one `vec4` array, `mycoFogVolumes[40]` (8 volumes × 5 vec4s: the matrix's three rows, (colour,
  density), (falloff, 0, 0, 0)), plus `mycoFogVolumeInfo.x` = the count. Babylon 9.32's material plugin UBO takes
  `arraySize` and declares it for both GLSL (`vec4 name[40]`) and WGSL (`array<vec4f, 40>`); custom shaders declare
  it as an ordinary uniform array (`effect.setFloatArray4`). The loop runs to the constant 8 and breaks at the count.
- **Shader code:** `heightFog.ts` holds it in KSL (`VOLUMES`), joined with height fog into the shared `FOG` source.
  The hook's two functions keep their names and now cover both: `mycoApplyHeightFog` applies height fog then the
  volumes; `mycoHeightFogFactor` returns `1 − (1 − height)(1 − volumes)`. The material plugin calls the same function
  under `#if defined(MYCO_HEIGHT_FOG) || defined(MYCO_FOG_VOLUMES)`, so the kernel particle draws needed no change.
  The closed form is tested by running the KSL as JavaScript (ADR 0250) against numeric integration.
- **Sync:** `FogFeature.sync` gathers enabled volumes with `density > 0` and a non-degenerate shape, and chooses for
  the main view's camera (`FeatureSyncContext.viewCamera`, else the scene's active camera), refreshing its view and
  projection first. A volume fading to density 0 is dropped, so the last one going recompiles once.
- **The sky:** the skybox is a PBR mesh that takes fog, so volumes fog it like any surface: a cloud between the camera
  and the sky hides the sky behind it (a volume that left the sky clear would show its outline only against
  geometry). A plain background colour has no mesh, so it isn't fogged. This differs from "the sky is not fogged by
  volumes" above; the sky's own `affectsSkybox` dimming still comes from `Fog` alone.

## Alternatives considered

- **Froxel volumetric fog with particle injection (Unity HDRP, Unreal Volumetric Fog)** — handles lighting and
  shadows in fog, but needs a 3D froxel pass every frame and a lighting integration; far more cost and work than
  the cases here need. Kept as the open question if volumetric lighting arrives.
- **Draw each volume as a proxy mesh over the depth buffer (Unreal's Local Fog Volume pass)** — no material
  recompile, but transparent objects (particles inside the fog) then need their own evaluation anyway; applying in
  the fog hook covers both with one code path.
- **Boxes** — uniform-density boxes have a trivial integral but hard edges; soft boxes have no closed form.
  Ellipsoids first; boxes are an open question.

## Consequences

**Positive**
- Local fog costs the same few operations per pixel however thick it is or wherever the camera is.
- One fog model for surfaces and particles; existing materials gain it without changes.

**Negative / costs**
- Every fogged pixel evaluates up to 8 volumes while any exist (a ray–sphere test each, skipped early when the
  segment is empty).
- Unlit fog: volumes don't catch sunlight or cast shadows.

## Deprecates

Nothing.

## Open questions

- Box volumes with soft edges; noise-textured density.
- Lit fog volumes (sun scattering) and a froxel pass if volumetric lighting is ever added.

## References

- Unreal 5.3+ Local Fog Volumes; Unity HDRP Local Volumetric Fog.
- `src/engine/render/babylon/heightFog.ts`, `src/engine/render/babylon/fog.ts`, `src/engine/render/components.ts`.
