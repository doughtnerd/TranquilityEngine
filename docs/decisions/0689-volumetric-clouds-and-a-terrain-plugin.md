# 0689. Skies get ray-marched volumetric clouds, and a terrain plugin draws heightmap terrain with splat layers

- **Status:** Accepted, amended by [0774](0774-a-volumetric-layers-coverage-is-the-share-of-its-shell-holding-cloud.md) (the base shape is spread evenly before coverage cuts it, so coverage is the share of the shell holding cloud; density is no longer multiplied by coverage)
- **Date:** 2026-12-06
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112, 0114, 0133, 0137, 0140, 0542, 0675

## Context

The sky asset (ADR 0112) draws up to two flat cloud layers in the sky shader: noise on a dome, no thickness, no
self-shadowing, no lighting from below at sunset, and nothing in front of distant geometry. Unreal and HDRP have
volumetric clouds. There is no 3D terrain either: the only "terrain" is tile painting in the tilemaps plugin, so outdoor
3D scenes are built from imported meshes, with no sculpting, layer painting or heightfield collider.

## Decision

**1. Volumetric clouds.** A sky cloud layer gains `type: "flat" | "volumetric"` (default `flat`, today's). A volumetric
layer is a shell between `bottom` and `top` (metres above the ground at y = 0: 1,500 and 4,000; `top` at least 100 above
`bottom`, a thinner shell is reported and widened) ray-marched before the frame graph and composited by the sky:
- density from a tiling 3D noise (Perlin-Worley base 128³, Worley detail 32³; generated once on the GPU at first use, not
  shipped, each stored as a 2D atlas of its z slices with a texel of wrapped border, since KSL (ADR 0250) samples 2D
  textures only), shaped by `coverage`, `density`, `scale` (a base noise period of 12 km × scale), wind `speed` (× 10
  m/s) and direction (the layer's existing fields) and a height gradient per `cloudType` (0 stratus … 1 cumulus,
  default 0.75), on a planet of Earth's radius so the shells curve to the horizon (marched to 50 km, fading over the
  second half);
- lit by the sun (the moon at night) with Beer–Powder extinction, a dual-lobe Henyey–Greenstein phase and a short light
  march (6 steps), plus the sky's ambient, with Hillaire's energy-conserving integration step;
- marched at a quarter of the view's pixels (half each way) with interleaved-gradient-noise offsets moved each frame by
  the golden ratio (a blue-noise-like pattern without a texture), resolved temporally (its own history, reprojected
  by the camera's turn, the clouds treated as at infinity, clamped to the new march's neighbourhood, reset on a cut),
  then sampled bilinearly by direction in the sky shader; `steps` by tier. The march is drawn for the main view's
  camera; other views (the camera preview, probe captures, other cameras) use it where it covers their directions and
  draw volumetric layers flat elsewhere;
- clouds composite over the sky box only, which draws only where no geometry did, so geometry is always in front of
  them and the scene depth (ADR 0109) isn't read; geometry inside the shell, and a camera inside or above the shells,
  are out of scope (the march handles the geometry of both, but two layers are composited as seen from below);
- flat layers draw under volumetric ones;
- the sun's light on the ground is dimmed by a cloud shadow map (a 2D top-down density projection, 512², 16 km a side
  round the camera, redrawn every 8 frames) whose centre texels are read back asynchronously and eased: the sky
  multiplies the result into the sun it contributes to the lighting rig (ADR 0252; `skyLight`'s `volumetricShadow`,
  which replaces the coverage dimming for volumetric layers), so the rig itself is unchanged. Per-pixel sampling of the
  map in the PBR shader (`pbrInjection.ts`, a `sunShadow` point) is not built yet;
- the sky bake (environment cubemap, ADR 0112) marches the clouds inline at reduced steps (24 view, 3 light) behind a
  `MYCO_CLOUD_BAKE` define, so reflections and image-based lighting include them; the bake still follows the sky's
  rebake schedule, not the wind.
The tier gains `volumetricClouds: "off" | "low" | "medium" | "high"` (off draws volumetric layers as flat: Low; low 48
steps; medium 64; high 96).

**2. Terrain plugin** (`src/plugins/terrain/`, first-party, off by default like the others; ADR 0133, 0140).
- *Asset.* `*.terrain.json` (`myco.terrain@1`, `formatJson`): world `size` (metres, 512 × 512), `height` (metres,
  200), a 16-bit heightmap (`heightmap`: a `.png` 16-bit greyscale, resolution 2ⁿ+1, 513–4097), up to 8 `layers` (each a
  material's albedo, normal and mask maps, a tiling size) and splat maps (`splat`: RGBA8 `.png`s, 4 layers each).
- *Component.* `Terrain` (asset ref, `castShadows`, `lodBias`) draws the terrain as a quadtree of 33×33-vertex patches
  with distance-based LOD (screen-space error, 2:1 neighbour stitching by index buffers, skirts against cracks); patches
  are culled per view through ADR 0542/0553's visibility stage. Heights are sampled from the heightmap texture in the
  vertex shader, so sculpting updates the GPU texture, not meshes.
- *Material.* A splat material blends up to 8 layers by their weights (height-blended when a layer has a height mask),
  with triplanar sampling on slopes above `triplanarAngle` (45°), built as a Babylon material plugin on the shared base
  (ADR 0225), so it takes the scene's lighting, shadows, fog, probes and ADR 0687's GI.
- *Collider.* With the physics plugin present (optional dependency, ADR 0374), a `TerrainCollider` makes a backend
  heightfield (Rapier's `heightfield`), updated when the heightmap changes.
- *Editor.* The Terrain inspector has tools: **Raise/Lower**, **Smooth**, **Flatten**, **Set height**, **Paint layer**,
  with brush size, strength and falloff; edits go through the editor's undo stack and save the heightmap and splat
  pngs. **Import heightmap** reads a 16-bit png or `.raw`.
- *Scripts.* `terrain.heightAt(x, z)` and `terrain.normalAt(x, z)` from the public `myco` API, read from a CPU copy of
  the heights.
The tier gains `terrainDetail: "low" | "medium" | "high"` (the screen-space error in pixels: 8, 4, 2).

*As built (§2), where it differs from the above:*
- *Default.* First-party plugins are on by default (a project lists only disabled ones), so the Terrain plugin is on,
  as the others are.
- *Asset.* Heightmap resolutions run 33–4097 (2ⁿ+1). A new asset names no pngs and reads as flat 513² ground; the editor
  writes `<name>.height.png` and `<name>.splat<N>.png` beside it on the first edit and names them in it. A missing or
  unreadable png is a problem in the console, never an error: flat ground, or all weight on the first layer. The pngs
  go through the plugin's own png codec (`runtime/png.ts`, the platform's `CompressionStream`), not a new dependency.
- *Drawing.* The Babylon objects are in `engine/render/babylon/terrain/` (Babylon is imported only under
  `render/babylon/`). Patches are chosen once a frame from the main view and serve every view of the frame (shadow
  maps too) as thin instances, one mesh per stitch mask; they aren't culled per view through the visibility stage,
  since a view's own patch buffers would overwrite each other within a frame on WebGPU, and the GPU clips what a view
  doesn't see. Layer textures are resized to 1024² into two texture arrays (albedo with the height mask in alpha,
  normals). The drawn box frames the terrain but doesn't pick it.
- *Collider.* The physics plugin's `TerrainCollider` builds from any Component on its node that offers a heightfield
  through a core port (`engine/physics/heightfieldSource.ts`, the 3D counterpart of ADR 0136's shape sources), so
  neither plugin depends on the other. It is rebuilt whenever the heights change.
- *Editor.* Strokes are undo steps of a terrain history of their own (the scene's command stack holds text files
  only): Undo in the scene view while the terrain tool (the card's **Edit Terrain** toggle) is active, or in the card.
  Each stroke's pngs are written a moment after it. Import heightmap also reads 8-bit `.raw` files and resamples any
  size to 2ⁿ+1.

## Alternatives considered

- **A clouds library** — none maintained for Babylon; the three.js ones can't be used (ADR 0081).
- **Pre-baked cloud volumes** — large textures to ship; generating noise at load costs ~20 ms on the GPU.
- **Terrain as meshes from an external tool** — works today but has no sculpting, painting or LOD.
- **Clipmap terrain (geometry clipmaps)** — fewer draw calls for huge worlds; the quadtree fits the existing visibility
  stage and is simpler to edit. Revisit with streaming.

## Consequences

**Positive**
- Lit, moving, self-shadowing clouds that shadow the ground; sculpted, painted terrain with physics.

**Negative / costs**
- Clouds cost a quarter-res ray march per frame on Medium and up; temporal resolve can smear on fast camera turns.
- Terrain brings a new asset kind, editor tools and a plugin to maintain; heightmaps of 4097² are 32 MB in memory.

## Deprecates

Nothing. Flat cloud layers remain.

## Open questions

- Flying through clouds (camera inside the shell).
- Terrain holes, foliage/detail scattering, streaming of large worlds, virtual texturing.

## References

- Schneider, "The Real-Time Volumetric Cloudscapes of Horizon Zero Dawn", SIGGRAPH 2015
- Hillaire, "Physically Based Sky, Atmosphere and Cloud Rendering in Frostbite", SIGGRAPH 2016
- Ulrich, "Rendering Massive Terrains using Chunked Level of Detail Control", SIGGRAPH 2002
- `src/engine/sky/skyFormat.ts`, `src/engine/render/babylon/sky/`, `src/plugins/tilemaps/` (plugin layout)
