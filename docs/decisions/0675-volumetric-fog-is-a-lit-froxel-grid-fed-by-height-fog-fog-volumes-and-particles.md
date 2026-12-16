# 0675. Volumetric fog is a lit froxel grid fed by height fog, fog volumes and particles, on both WebGPU and WebGL2

- **Status:** Accepted, amended by 0676 (media from fog shader graphs), 0677 (sampling choice) and 0771 (grids follow the view, Unreal's depth distribution, jitter across the froxel)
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

**The passes** (per camera, in `render/babylon/volumetricFog.ts` and `froxelPasses.ts`, added to the camera's frame graph by `passPlan.ts`'s new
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

## As built (2026-12-02)

Where the build differs from or adds to the decision above:

- **Modules.** `render/volumetricGrid.ts` (pure: grids, atlas, slices, jitter, camera packing, sphere binning);
  `render/babylon/froxelLookup.ts` (the lookup KSL shared by the apply pass and the height-fog hook);
  `render/babylon/froxelPasses.ts` (the four passes' KSL, glue, uniforms and samplers); `render/babylon/volumetricFog.ts`
  (settings, the particle port, the per-camera `BabylonVolumetricView` and its frame-graph tasks). The density functions
  (`mycoHeightFogDensity`, `mycoFogVolumeDensityAt`) and the analytic segment (`mycoAnalyticFog`) live once in
  `heightFog.ts`; the froxel passes compile them with both defines on and zero values when a kind is off.
- **Opaque, then fog, then transparent.** A fog applied after the whole render pass would fog transparent surfaces and
  particles twice (once themselves, once by the apply pass at the opaque depth behind them). So while volumetric fog runs
  the camera's render pass draws only depth-only, opaque and alpha-tested meshes; the apply pass copies that colour and
  draws it back fogged; a second scene pass (`renderTransparent<i>`) draws transparent meshes and particles over it,
  depth-tested against the same depth, with the same reads and shadow maps. Cost: one colour copy and one more
  object-renderer task per camera.
- **Who skips their own fog.** PBR/standard materials skip it when not alpha-blended for the mesh; custom shaders using
  `useHeightFog` when `needAlphaBlending()` is false (decided when the fog state changes). Transparent ones compile
  `MYCO_VOLUMETRIC_FOG` (and the samplers list gains `mycoVolumetricFog`), so particle shaders needed no change. Babylon's
  own distance fog (ADR 0071) stays analytic on every surface.
- **Temporal history.** The blend is written to a transient atlas and copied into a frame-graph history texture (reading a
  history handle yields last frame's), and the scan reads the blend. History is rejected outside the previous frustum or
  slice range, and on a camera's first frame after a graph rebuild.
- **Jitter.** The 8 Halton (base 2) points moved half a step (1/16, 9/16, 5/16 …), so they are the centres of 8 equal
  parts of the slice and their mean is the slice's middle.
- **Sun.** The lighting rig's World sun while it is an enabled directional light (`BabylonLighting.volumetricSun`), scaled
  by its `volumetricIntensity`. Its shadow is read from its shadow request: cascades (the first whose |ndc| < 0.98 holds
  the froxel) or a plain map, 4 taps ±½ texel with comparison sampling, Babylon's darkness kept; the matrices are read in
  the pass, after the shadow task drew with them (through the generator the task holds, as `cullCascades` already does).
  A sun without shadows scatters unshadowed.
- **Local lights.** Up to 8, nearest the camera by distance outside their range, gathered from the World's Lights by the
  fog feature; attenuation `1/d²` with the glTF-style window `(1 − (d/r)⁴)²` (no window at range 0); spots use
  `smoothstep`-like `((cos − cosOuter)/(cosInner − cosOuter))²` over Babylon's cone angles, not Babylon's exact falloff.
- **Ambient.** The environment's irradiance polynomial averaged over all directions (`(xx + yy + zz)/3 ×
  environmentIntensity`) plus hemispheric lights' mean of sky and ground colour × intensity, times the Fog's `ambient`.
- **Scattering colour.** Height fog scatters with `albedo` alone; fog volumes and fog particles with their colour ×
  `albedo`. The Fog's `color` is used only by the analytic fog (beyond the grid, tiers without it).
- **The particle port.** GPU-executor systems are read through a small *sphere texture* contract (RGBA float, `width`
  texels, three rows per slot: (x, y, z, R), (r, g, b, density), (falloff, 0, 0, 0)) rather than the kernel's state layout,
  which ADR 0670 is changing; at most 4 systems a frame (`VOLUMETRIC_GPU_SYSTEMS`), 256 slots each, skipped per froxel by
  the system's bounding sphere (not per tile). The source (the particle output, a separate piece of work) fills the
  texture and warns about larger systems. CPU spheres are binned as decided; a sphere no tile has room for is dropped.
- **Every camera** that draws through the frame graph (editor views, render-texture cameras) gets the passes while on;
  reflection-probe captures (drawn outside the frame graph) get no fog on opaque surfaces meanwhile.
- **Sky.** View depth ≥ 99.9% of the far plane (the geometry pass clears view depth to the far plane) takes the far slice.

### As built: the Volumetric Fog particle output

- **Format.** Output type `"volumetricFog"` ("Volumetric Fog") with `density` and `falloff` (default 1 each, not written;
  a non-number warns at its path and reads as the default, a negative clamps to 0), in `particleGraph.ts` and
  `particleGraphFormat.ts`; `outputDraws(type)` says which output types draw a mesh (all but this one). The kernel compile
  keeps it as its own `KernelOutput` (`KernelSystem.outputs`), so its output stage (colour, size over life, Set Attribute)
  runs as for any output. It gets no draw: the effect player skips it when making draws, and its texture and material don't
  hold a build. Cutout, half resolution, sorting and the drawing settings never apply to it.
- **Size is the diameter.** A particle's sphere has radius = half its drawn size (`FOG_RADIUS` in
  `render/particles/particleBounds.ts`), as a billboard's size is its width and as Unity's volumetric fog particles take
  it, so swapping a quad output for Volumetric Fog keeps a cloud's extent. (The port's note above said "radius = the
  particle's size"; the source now sends half of it, and the port's doc says so.) For culling (ADR 0670 §3, 0671) it
  counts as a drawing output: its box is the live box padded by that radius; a GPU system without fixed bounds has none.
- **The source.** `render/babylon/particleFog.ts`: one `ParticleFogMedia` per scene, owned by the effect resources (the
  Particles feature's, so the feature's dispose removes it), registers itself with `addVolumetricMediaSource` when the
  first effect with a fog output is built and removes itself with the last. Each effect player's fog outputs are a group
  that feeds the fog only while the player shows: its draws visible (not paused by its effect type) and `feedsFog`, which
  the World's player clears while the effect type culls it with any reaction or the editor's preview hides it.
  - JavaScript-executor systems: `KernelRun.eachLive(output, visit)` (new, optional; the JavaScript run implements it)
    visits each live slot's position, drawn size and drawn colour (linear, tinted) by running the output stage on the CPU;
    local-space systems are placed by the node's matrix. Density = `density` × alpha.
  - GPU-executor systems: each step while volumetric fog runs, a copy pass (`fogSphereShader` in `kernelShader.ts`, an
    `EffectWrapper` drawn with an `EffectRenderer`, the wake field's pattern) writes the first 256 slots into a
    `slots × 3` RGBA float target (half float where float can't be rendered), the port's sphere texture, from the state
    textures a run already hands material-asset draws (`BabylonRun.textures`: WebGPU's buffer copied into a texture,
    WebGL2's state textures), through the output's own output stage. One shader for both backends, so neither is left out.
    A dead slot writes 0. The bounding sphere is the fixed bounds' (else unbounded: every froxel tests the system).
    Larger systems warn once per system in development. The WebGPU copy brings the whole state buffer over, as material
    draws do; a 256-slot copy would be cheaper for big systems (open).
- **Fallback.** While `volumetricFogSettings(scene)` is null, nothing is copied and, in a scene a frame graph draws, the
  development build says once per effect (after two steps, so a first frame's sync order can't trip it) that its Volumetric
  Fog output draws nothing. Previews and thumbnails (no frame graph) don't warn; the Particle Graph shows a hint on the
  output and a note in the preview's stats instead.
- **Editor.** "Volumetric Fog" in the output type choice, `Density` and `Falloff` fields with a hint, the drawing settings
  (material, texture, blending, softness, sort, cutout, camera fade, screen-size cap, resolution, render order, mesh,
  trail) hidden for it; `setOutputFogDensity` / `setOutputFogFalloff` in `graphEdit.ts`; a "System: Volumetric Fog"
  template in the create menu (64 slow spheres fading in and out, density 0.2).
- **Not done.** The warm-up doesn't compile the GPU copy shader ahead (its first frame copies nothing until it compiles).

## References

- Unreal: Volumetric Fog; Local Fog Volumes rendered into volumetric fog (`r.LocalFogVolume.RenderIntoVolumetricFog`).
- Unity HDRP: volumetric fog, Local Volumetric Fog; VFX Graph Output Particle HDRP Volumetric Fog.
- Wronski, "Volumetric Fog: Unified compute shader based solution to atmospheric scattering" (SIGGRAPH 2014); Hillaire,
  "Physically Based and Unified Volumetric Rendering in Frostbite" (SIGGRAPH 2015) for the energy-conserving integration.
- `src/engine/render/babylon/frameGraph.ts`, `src/engine/render/passPlan.ts`, `src/engine/render/babylon/heightFog.ts`,
  `src/engine/render/babylon/lighting.ts`.
