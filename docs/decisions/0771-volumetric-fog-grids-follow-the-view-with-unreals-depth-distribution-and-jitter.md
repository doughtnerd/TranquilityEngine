# 0771. Volumetric fog grids follow the view, with Unreal's depth distribution and jitter

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0675 (amended), 0677, 0750

## Context

In the tech demo's tavern (tier "Cinematic", `volumetricFog: "high"`; the Fog has `volumetricDistance` 180 m, temporal
on, `volumetricSampling: "jittered"`, anisotropy 0.6), the light shafts from the windows look low resolution: blurry,
with stair-stepped, blocky edges.

ADR 0675 gave each quality a fixed grid (low 96 × 54 × 32, medium 128 × 72 × 48, high 160 × 90 × 64) whatever the view's
size, with exponential slices from 0.1 m to the fog's distance. At the tavern's 2359 px wide view, high's 160 columns
are about 15 px a froxel. The exponential slices put many slices in the first metre (at 64 slices over 0.1–180 m a
slice at 1 m is 0.12 m deep) and few further out (0.6 m at 5 m, 20 m at the far end). Each frame jittered only the
sample's depth (0677), never its place across the froxel, so a shadow edge through a froxel was point-sampled at the
froxel's centre: the temporal blend couldn't smooth it, and the apply pass's bilinear filtering spread the steps
rather than removed them. (The apply pass does sample the integrated atlas filtered: bilinear within a slice's tile,
set on the last scan target, and a lerp between the two slices around the pixel's depth, `mycoFroxelIntegrated`. That
part was already right.)

Unreal's volumetric fog sizes its grid by the view: `r.VolumetricFog.GridPixelSize` (16 px at High, 8 at Epic) and
`GridSizeZ` (64 / 128); spaces its slices with `r.VolumetricFog.DepthDistributionScale` (32), `slice = S · log2(z · B +
O)`, nearly linear close to the camera and logarithmic far away; and with `r.VolumetricFog.Jitter` and temporal
reprojection moves each froxel's sample within the cell in X, Y and Z every frame, reprojecting the cell's centre for
the history.

## Decision

We will do what Unreal does.

1. **The grid follows the view's render size.** Each quality is a froxel size in render pixels and a slice count
   (`VOLUMETRIC_FOG_FROXELS` in `core/graphics.ts`, replacing `VOLUMETRIC_FOG_GRID`): low 16 px and 64 slices, medium
   12 px and 96, high 8 px and 128 (Unreal's High is 16 / 64, Epic 8 / 128). A camera's grid is `⌈width / px⌉ ×
   ⌈height / px⌉ × slices` of its render size (`froxelGridFor` in `render/volumetricGrid.ts`). If any texture the grid
   sizes (the atlas, the particle sphere tile list, the GPU particle cells) would pass the GPU's largest texture or
   `FROXEL_TEXTURE_MAX` (8192) a side, the froxels grow a pixel at a time until all fit; the slice count is kept.
   `volumetricLayout` takes the camera's render size and the GPU's limit, so each camera of the frame graph gets its own
   grid. A new size is a new layout key, so the graph and its textures are rebuilt and the history starts again (it did
   already: the view size is in the graph's key).
2. **Unreal's depth distribution** replaces the exponential slices: slice coordinate `w` (0 at the slices' start, Z at
   their end) is at depth `start + (2^(w / S) − 1) / B`, with S = `DEPTH_DISTRIBUTION_SCALE` = 32 and B = `(2^(Z / S) −
   1) / (end − start)` (Unreal's form with its offset O = `1 − B · start`, solved so that slice 0 is at `start` and slice
   Z at `end`). The same maths is used everywhere slices are mapped: `sliceDepth` and `sliceOf` in JavaScript,
   `mycoFroxelDepth` and `mycoFroxelSliceOf` in the shaders (`froxelLookup.ts`'s `FROXEL_MATH`), so the media pass, the
   temporal reprojection (into last frame's slices, from its own range), the scan's segment lengths, the GPU particle
   cells, the apply pass and the transparent surfaces' lookup all agree. Sphere binning uses only the start and end.
   For the tavern's 180 m at 128 slices the first slice is 0.28 m deep, a slice at 5 m 0.4 m, at 20 m 0.7 m, the last
   4.2 m.
3. **Jitter across the froxel.** With the temporal blend on, every froxel's sample moves within its column each frame
   by the same offset (`cellJitter`, the media pass's `mycoVolJitter`): across, the base-2 steps the depth jitter
   already takes (centres of 8 equal parts); down, the base-3 Halton points 1 … 8. Both average to the middle over the
   8 frames, so there's no shift. The temporal pass still reprojects the froxel's centre into last frame's grid, as
   Unreal does, so the history holds the column's mean and a shadow edge through a froxel comes out as the share of the
   froxel it lights, not a step. It applies with every sampling method (0677's "stable" fixes the points through the
   slice, not across it); without the temporal blend the sample stays at the middle.
4. The GPU particle cell texture (0750) is laid out in two dimensions, a tile's texels across and a row per tile row,
   depth cell and system down (`gpuCellsSize`, now in `volumetricGrid.ts` beside `VOLUMETRIC_GPU_SYSTEMS` and
   `VOLUMETRIC_GPU_SLOTS`, which `froxelPasses.ts` re-exports). Its old single row of tiles would have been 7360 texels
   wide at 2560 × 1440 on high and past 16000 at 4K.

Grids and atlases (RGBA16F, five of them a camera: media, two history, two scan):

| View | Quality | Grid | Atlas (tiles) | Froxels | Atlas memory |
|---|---|---|---|---|---|
| 1920 × 1080 | low | 120 × 68 × 64 | 960 × 544 (8 × 8) | 0.52 M | 4.2 MB |
| 1920 × 1080 | medium | 160 × 90 × 96 | 1600 × 900 (10 × 10) | 1.38 M | 11.5 MB |
| 1920 × 1080 | high | 240 × 135 × 128 | 2880 × 1485 (12 × 11) | 4.15 M | 34.2 MB |
| 2560 × 1440 | low | 160 × 90 × 64 | 1280 × 720 (8 × 8) | 0.92 M | 7.4 MB |
| 2560 × 1440 | medium | 214 × 120 × 96 | 2140 × 1200 (10 × 10) | 2.47 M | 20.5 MB |
| 2560 × 1440 | high | 320 × 180 × 128 | 3840 × 1980 (12 × 11) | 7.37 M | 60.8 MB |

The old fixed grids were 0.17 M (low), 0.44 M (medium) and 0.92 M (high) froxels. 3840 × 2160 at high is 480 × 270 ×
128 (atlas 5760 × 2970); 7680 × 4320 at high doesn't fit 8192 at 8 px and gets 13 px froxels.

## Alternatives considered

- **Keep fixed grids, larger** — a fixed 320 × 180 × 128 would be too coarse at 4K and wasteful at 720p; Unreal and
  HDRP both size the grid by the screen.
- **Keep the exponential slices with a larger near start** (Unity HDRP's approach is exponential with a tunable
  distribution) — the brief and our "do what Unreal does" rule point at Unreal's distribution, and its one constant
  gives even slices near the camera without a second distance to set.
- **A per-froxel hash for the XY jitter** (as the depth jitter in "jittered" uses) — shadow edges would resolve as
  noise rather than coverage; Unreal uses one offset per frame for every cell.
- **High at 8 px and 96 slices** to save a third of the cost — kept at Unreal Epic's 128 until it's measured; the
  number is one table entry to change.

## Consequences

**Positive**
- Shafts and shadow edges in the fog are 8 px froxels on high (the tavern: 295 columns, was 160) and smooth at their
  edges once the blend has run its 8 frames; near slices aren't spent on the first metre.
- A grid's cost follows its view: small views and editor previews get small grids.

**Negative / costs**
- More froxels: at 2560 × 1440, high is 8 × the old grid (7.4 M froxels, five 61 MB atlases ≈ 300 MB of GPU memory,
  and 7 scan passes over a 7.6 M texel atlas); medium 2.7 ×. Unreal Epic pays the same per pixel, but our integration
  is a ⌈log₂ Z⌉-pass prefix scan of full-atlas fragment passes, not one compute march. Not measured here.
- The first slices are thicker than exponential ones would be (0.28 m against 0.006 m at 128 slices over 180 m), so
  fog in the first metre is coarser; the far slices are thinner (4.2 m against 10 m).
- With "stable" sampling the fog now moves across the froxel each frame (it was still); thin, sharp-edged fog may
  shimmer slightly where the neighbourhood clamp lets the frames disagree.
- A resize rebuilds the camera's grid and drops its history (as it rebuilt the graph before).

## Deprecates

`VOLUMETRIC_FOG_GRID` (fixed grids) and `froxelGrid(quality)`, replaced by `VOLUMETRIC_FOG_FROXELS`, `froxelQuality`
and `froxelGridFor`; `VolumetricFogSettings.grid` becomes `froxels`. The exponential slice formula is removed. The GPU
cell texture's one-row layout is replaced.

## Open questions

- The frame cost and memory of high at 1440p and above on the target GPUs; if too heavy, high at 10 px or 96 slices.
- Whether WebGL2 devices with an 8192 limit but little memory need a lower cap than the texture size.

## References

- Unreal Engine, Volumetric Fog: `r.VolumetricFog.GridPixelSize`, `r.VolumetricFog.GridSizeZ`,
  `r.VolumetricFog.DepthDistributionScale`, `r.VolumetricFog.Jitter`, `GetVolumetricFogGridZParams`.
- Wronski, "Volumetric Fog: Unified compute shader based solution to atmospheric scattering", SIGGRAPH 2014.
