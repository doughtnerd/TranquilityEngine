# 0728. Volumetric fog takes its ambient from light probe volumes and its sun through the cloud shadow map, per froxel

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0675, 0687, 0723

## Context

The froxel media pass (0675, `render/babylon/froxelPasses.ts`) lit every froxel with one ambient value: the scene's
ambient radiance (`ambientRadiance`, `fogLight.ts`) times the Fog's `ambient`. Fog inside a building (the tech demo's
tavern) glowed with full sky light while the walls and floor around it, whose PBR materials take their diffuse ambient
from baked light probe volumes (0687), were dark. The sun's colour reached the pass from the lighting rig's main light,
which `lighting.ts` multiplies by the clouds' shadow at the camera (0723), so a cloud shadow dimmed or lit the whole
fog at once instead of drifting across it as it drifts across the ground.

Unreal's volumetric fog lights each froxel from the same sources as surfaces: the sky light through the volumetric
lightmap (its probe volume) where there is one, and the directional light through the cloud shadow map and shadow
maps at the froxel's position.

## Decision

The media pass reads both per froxel.

- **Ambient from light probe volumes.** Where the froxel's lighting point lies in one of the scene's light probe
  volumes (`setProbeVolumes`, at most 4 a view), its ambient radiance is the volume's SH averaged over directions: the
  L0 term times the volume's scale `c.w`. The materials' irradiance is `dot(texel, (1, n))` and `ambientRadiance`
  averages Babylon's environment polynomial over the sphere, so the matching mean is the texel's first component.
  Volumes blend exactly as in the materials (`probeVolumePlugin.ts`): the first holding the point wins, fading across
  its `blendDistance` to the next, then to the uniform ambient. The volume's part is times the Fog's `ambient`
  (`mycoVolAmbient.w`); `mycoVolAmbient.xyz` stays the uniform ambient already times it. No normal: the lookup has no
  normal offset.
- **Fixed shader, uniform count.** The pass's defines are fixed when its task is made, so the volume count is a uniform
  (`mycoVolProbeInfo.x`) and all four slots' 3D samplers (`mycoVolPV0`…`3`) are always declared, an empty slot bound
  to a 1×1×1 placeholder. KSL has no 3D textures: the language glue declares them and defines
  `mycoVolProbeTap(i, uvw)` under `VOL_PROBE_TAP` (which the pass always compiles with, `PassShader.defines`), and the
  KSL has a stand-in that reads nothing without it (as `mycoVolShadowTap`). With the sun's shadow map the pass declares
  12 textures, under WebGPU's 16 a stage. Volumes whose texture is still loading are left out (the count stops at the
  first).
- **Sun through the cloud shadow map.** The sun term is multiplied by the clouds' shadow map (`cloudShadowOf`,
  `cloudShadowMaterial.ts`) read at the froxel with the materials' projection: the ground point
  `p.xz − sun.xz / sun.y · max(p.y, 0)`, the map's `atCamera` outside it, 1 without a map. The rig's volumetric sun
  (`BabylonLighting.volumetricSun`) carries the light's colour without the camera's cloud factor; the main light's
  colour for graph materials keeps it. Ambient light is not cloud-shadowed.
- The analytic height fog's sun lobe (0726, `fogSunShare`) keeps the camera's cloud factor: it has no froxel to read
  the map at.

## Alternatives considered

- **Recompile the media pass with the volume count as defines** (as the materials do). The task's defines are set when
  the frame graph builds it; a count change would mean rebuilding the graph. A uniform count costs a loop bound.
- **Divide the camera's cloud factor back out of the sun colour.** Breaks when the clouds let nothing through at the
  camera (a divide by zero); the rig has the unshadowed colour.
- **Fog's own ambient probe or SH grid.** A second bake of the same light; the probe volumes already hold it.

## Consequences

**Positive**
- Fog indoors is as dark as the room around it, and lit by the bounced light the volumes baked; cloud shadows sweep
  through the fog in step with the ground.

**Negative / costs**
- Up to 12 more texture taps per froxel inside volumes and one more for the cloud map; five more samplers on the pass.
- The volumes are the main view's, as for the materials: another camera's froxels read the same ones.

## Deprecates

Nothing.

## Open questions

- Directional SH for the fog (phase-weighted L1, as Unreal's volumetric lightmap lighting) instead of the L0 mean.
- Local lights' shadows in the froxels.

## References

- `src/engine/render/babylon/froxelPasses.ts` (`PROBE_AMBIENT`, `CLOUD_SHADOW`, the glue), `volumetricFog.ts`
  (`prepareProbes`, `prepareCloudShadow`), `probeVolumePlugin.ts` (`sceneProbeVolumes`), `cloudShadowMaterial.ts`
  (`cloudShadowOf`), `lighting.ts` (`volumetricSun`).
- Tests: `src/engine/tests/volumetricFog.test.ts`, `src/engine/tests/babylonLighting.test.ts`.
