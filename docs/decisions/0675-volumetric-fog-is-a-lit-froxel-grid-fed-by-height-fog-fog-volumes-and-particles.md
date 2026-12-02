# 0675. Volumetric fog is a lit froxel grid fed by height fog, fog volumes and particles, on both WebGPU and WebGL2

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0050, 0053, 0071, 0075, 0110, 0126, 0250, 0252, 0274, 0670, 0672, 0673

## Context

Fog today is analytic (ADR 0071 distance fog, 0110 height fog, 0672 fog volumes): unlit colour mixed in by a closed-form
integral. It can't catch sunlight, show god rays through gaps, darken in shadow, glow around a lantern, or take its
density from particles. ADR 0672 left lit fog and particle-driven fog open; the owner asked (2026-12-02) for full
volumetric fog, not a partial step.

Both reference engines do it the same way: Unreal's Volumetric Fog and Unity HDRP's volumetric fog voxelize the view
frustum into a **froxel** grid (frustum-aligned voxels, e.g. 160 × 90 × 64, depth slices spaced exponentially), inject
participating media (height fog, local fog volumes, particles with a volume material or VFX Graph's Output Particle
Volumetric Fog), light each froxel (sun with shadows, local lights, ambient) with a phase function, blend with the
previous frame (temporal reprojection with jitter), integrate front to back into in-scattered light and transmittance,
and apply that to every opaque pixel by its depth and to transparent surfaces by their position. Cost is fixed by the
grid size, not by how much fog there is.

Constraints here: Babylon on WebGPU **and** WebGL2 (ADR 0244's fallback). WebGL2 has no compute shaders and can't write
3D textures from one draw. The frame graph (ADR 0075) draws each camera into an HDR texture after a geometry pass of
linear view depth (planned by `passPlan.ts`, ADR 0274); shadow maps and cascades are frame-graph tasks (ADR 0053).

## Decision

We will add volumetric fog as a froxel pipeline built **only from full-screen fragment passes over 2D textures**, so the
same passes run on WebGPU and WebGL2.

**Turning it on.** The `Fog` component gains `volumetric` (Boolean, default false) and its settings: `volumetricDistance`
(metres the grid covers, default 100), `albedo` (Color, scattering colour, default white), `anisotropy` (Henyey-Greenstein
g, −0.9–0.9, default 0.2: forward scattering), `ambient` (0–1, how much of the environment's ambient light fog
scatters, default 1), `temporal` (Boolean, default true). The tier table gains `volumetricFog: "off" | "low" | "medium" |
"high"` (Low off, Medium low, High medium, Ultra high); grid sizes 0 / 96 × 54 × 32 / 128 × 72 × 48 / 160 × 90 × 64.
Lights gain `volumetricIntensity` (default 1; 0 keeps a light out of the fog).

**The grid as a 2D atlas.** Every froxel volume (media, lit scattering, history, integrated) is an RGBA16F 2D texture
holding the Z slices side by side as tiles (`width = gridX × tilesX`, `height = gridY × tilesY`). A fragment is one froxel;
depth slices are exponentially distributed between the camera's near plane and `volumetricDistance`, jittered per frame
along view Z (a 8-step Halton sequence) when temporal.

**The passes** (per camera, in `render/babylon/volumetricFog.ts`, added to the camera's frame graph by `passPlan.ts`'s new
`volumetric` pass before `render`):
1. **Media + lighting** (one pass): each froxel's world position → extinction from height fog (ADR 0110's density
   function), fog volumes (ADR 0672's ellipsoid density, evaluated at the point), and injected particles (below); then
   in-scattered light = albedo × extinction × (sun × HG phase × cascaded shadow visibility + Σ point/spot lights × phase ×
   attenuation (no shadows; up to 8 nearest the camera with `volumetricIntensity` > 0) + ambient). The sun's shadow uses
   the frame graph's cascade map and matrices (one tap with a small PCF; the cascade the froxel falls in). Output:
   scattering (rgb) and extinction (a).
2. **Temporal blend** (when `temporal`): reproject each froxel's world position into the previous frame's grid (previous
   view-projection, previous slice distribution) and blend `0.9 × history + 0.1 × current`, rejecting history that falls
   outside the grid. Ping-pong history atlas per camera.
3. **Integration** as a parallel prefix scan along Z: the composition of two segments (scattering S, transmittance T) is
   associative (`(S₁,T₁)∘(S₂,T₂) = (S₁ + T₁·S₂, T₁·T₂)`), so ⌈log₂ Z⌉ ping-pong passes (5 for 32 slices, 6 for 64) give
   every froxel the integral from the camera to its far edge, each pass a fragment combining two texels. Energy-conserving
   per-froxel integration (Frostbite's `(S − S·e^(−σ·d)) / σ`) is used when forming each froxel's own segment.
4. **Apply to opaque** (a full-screen pass after `render`, before the camera's effects): from the geometry pass's view
   depth, sample the integrated atlas at the pixel's froxel (trilinear: bilinear in-tile plus a lerp between the two nearest
   slices) and composite `colour × T + S`. Beyond `volumetricDistance` the far slice's result is used and the remaining
   segment is fogged analytically (height fog and fog volumes as ADRs 0110 and 0672 compute them, from the grid's end to the
   pixel), so distant terrain still fogs. The sky (no depth) takes the far slice.
5. **Apply to transparent surfaces**: the height-fog hook (`heightFog.ts`: the PBR/standard material plugin and
   `mycoApplyHeightFog` for custom shaders such as kernel particle draws) gains a `MYCO_VOLUMETRIC_FOG` variant that samples
   the integrated atlas at the fragment's world position (same lookup and beyond-range rule) instead of the analytic fog.
   Opaque surfaces skip their own fog while volumetric fog is on (pass 4 applies it once), so fog isn't counted twice.

**Particles feed the fog.** A new kernel output type, **Volumetric Fog** (`"volumetricFog"`; Unity's Output Particle
Volumetric Fog, Unreal's Volume-domain particles): each particle is a sphere of its size whose density is
`density × colour.a × (1 − (r/R)²)^falloff` with colour tinting the albedo; settings `density` (default 1) and `falloff`
(default 1). It draws nothing itself. Each frame the volumetric fog module gathers these particles:
- JavaScript-executor systems: their live particles (`cpuState`) are binned on the CPU into the grid's screen tiles
  (8 × 8 froxel columns per tile, ≤ 32 particles a tile, ≤ 1024 a frame, nearest first), uploaded as a float texture of
  spheres plus a per-tile index texture; pass 1 loops over its tile's list.
- GPU-executor systems: up to 256 slots a system are read straight from the system's state texture in pass 1, skipped as a
  whole by a per-tile test against the system's bounds (ADR 0670); larger GPU systems inject their first 256 slots and warn
  once in development.

**Fallback.** On the tier's `volumetricFog: "off"`, or a Fog with `volumetric` false, fog is analytic exactly as ADRs 0071,
0110 and 0672 define. Volumetric Fog particle outputs then draw nothing (an off tier has no volumetric media to add to),
and the development build says so once per effect.

**One module, small seams.** `render/babylon/volumetricFog.ts` owns the atlases, the passes and their shaders (KSL via ADR
0250 where shared with the analytic fog: the height-fog density and fog-volume density functions are written once and
used by both the analytic integrals and the froxel injection). The frame graph only adds "the volumetric tasks for this
camera" and the apply pass; the lighting rig provides the sun direction, colour and cascade data it already resolves (ADR
0252); the particles feature provides the gathered spheres through a port (`VolumetricMediaSource`). The froxel slice
distribution and the tile binning are pure functions in `render/volumetricGrid.ts`, unit-tested.

## Alternatives considered

- **3D textures written by compute (WebGPU only)** — the natural layout on WebGPU, but WebGL2 would get nothing; the owner
  wants it built fully, and the 2D atlas runs everywhere at a small cost (manual trilinear filtering between slices).
- **Ray marching per pixel (no grid)** — simple, but cost scales with resolution × steps and it flickers without heavy
  denoising; the grid amortises lighting and shadows over few froxels and the temporal blend smooths them.
- **Sequential integration (one pass marching all slices per column)** — needs writing many slices from one fragment
  (impossible in a fragment pass) or O(Z²) reads; the prefix scan is ⌈log₂ Z⌉ cheap passes.
- **Shadowed local lights in fog** — big cost (a shadow lookup per light per froxel); deferred.

## Consequences

**Positive**
- God rays, shadowed fog, lantern halos and particle-driven fog, at a cost set by the tier's grid, not by fog density or
  how many fog particles overlap (the King of Pirates fog cloud can become fog particles feeding the grid).
- One fog model: analytic beyond the grid and on low tiers, volumetric within it.

**Negative / costs**
- A fixed per-camera cost while on (medium grid ≈ 442k froxels: one lighting pass, one blend, 6 scan passes, one apply);
  low tiers turn it off.
- Temporal blending trails behind fast-moving lights and fog; `temporal: false` trades that for noise.
- Low grid resolution blurs sharp fog edges and shadows (like every froxel implementation).

## Deprecates

Nothing; ADR 0672's analytic volumes remain the fallback and the beyond-range term. ADR 0672 is amended (its "lit fog
volumes and a froxel pass" open question is answered here).

## Open questions

- Shadowed local lights in fog; light functions and cookies.
- Fog density textures (3D noise) on fog volumes.
- Volumetric clouds (a different, much larger-scale technique) are out of scope.

## References

- Unreal: Volumetric Fog; Local Fog Volumes rendered into volumetric fog (`r.LocalFogVolume.RenderIntoVolumetricFog`).
- Unity HDRP: volumetric fog, Local Volumetric Fog; VFX Graph Output Particle HDRP Volumetric Fog.
- Wronski, "Volumetric Fog: Unified compute shader based solution to atmospheric scattering" (SIGGRAPH 2014); Hillaire,
  "Physically Based and Unified Volumetric Rendering in Frostbite" (SIGGRAPH 2015) for the energy-conserving integration.
- `src/engine/render/babylon/frameGraph.ts`, `src/engine/render/passPlan.ts`, `src/engine/render/babylon/heightFog.ts`,
  `src/engine/render/babylon/lighting.ts`.
