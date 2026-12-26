# terrain3d: the reference harness's terrain fixture

A project for the reference harness (`tools/render-core-frame/`, task S0d-1) whose picture on Babylon's path uses only
what the core frame draws at this milestone: one cascaded sun that casts, the built-in terrain as the ground that
receives (four tiles, two splat layers, a grass detail), and a few built-in lit opaque blocks and boulders standing on it.
It serves the core-frame task **D17a** (terrain patches: the quadtree's levels of detail, the stitched edges, the splat
blend, the details). Every file here but this README is made by `node tools/render-core-frame/fixtures/terrain3d.mjs`;
change the script and run it again, never the files. `node --test tools/render-core-frame/` checks that the files are the
script's (the PNGs by their samples), that the layout holds, and that the terrain files follow the format the loader reads.

## How the kind is authored

A terrain is a `Terrain` component (`src/plugins/terrain/runtime/Terrain.ts`) on a node, naming a `*.terrain.json`
(`myco.terrain@1`, `src/plugins/terrain/runtime/format.ts`): the extent in metres, the height range, a **16-bit greyscale
heightmap png** (2ⁿ+1 samples a side, row j along +z, value/65535 of the height range), **splat pngs** (RGBA8, as many
texels as the heightmap, four layers each: red the first layer's weight, green the second's…), and up to eight layers,
each a colour map (and optionally normal and height-mask maps), a tiling in metres, a tint and a list of `details` (a mesh
scattered where the layer weighs: `builtin:grass` is the generated clump with a cutout material, ADR 0761). A world of
several terrains is a grid of tiles: each node's `tile` field is its key `[ix, iz]` and the node stands at `key × size`
(`plugins/terrain/runtime/tiles.ts`, ADR 0786 §1.9), so the patches along a shared edge take each other's levels. The script
writes the pngs itself (`encodeSamples`: filter "up", the loader's own PNG reader takes 8 and 16 bits) and the two small
colour textures (64 × 64, drawn from seeded noise).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/terrain3d --out test-results/terrain3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --build test-results/terrain3d-export --project tools/render-core-frame/fixtures/terrain3d --sets shadows,colour --sequence none --out test-results/render-core-frame-terrain3d
```

The stations are `scene` and `yaw15`. The harness tier is High's values with antialiasing, shadows and the rest off, so
terrain detail is `high` (2 pixels of screen-space error) and the details' density and distance scale are 1; the shadows
set adds 4 cascades over 40 m with PCF.

## The scene

The ground is 256 × 256 m: four tiles of 128 m, each a heightmap of 129 samples (1 m cells; the quadtree has 4 × 4 leaf
patches of 32 cells a tile) with a height range of 30 m, the same function sampled on one global grid, so tiles share
their edge samples. The relief is a sum of sines: hills 40 to 55 m across, swells 20 m, and ripples of 3 to 9 m (the
detail a coarse patch loses, so the patch errors are not zero). The camera stands at the middle of the south edge of
`tile-0-0` and `tile-1-0` (x = 128, z = 6), 2.5 m over the ground, looking along +Z, 10° down; +X is the screen's right
(the engine is left-handed: instances3d.mjs `viewAt`, pinned by its test). The sun comes from the camera's upper right
(it travels to −X), intensity 1.4, cascaded PCF shadows (it casts onto the relief; the terrain
casts too); an ambient light of 0.3; no image-based light. A tile's splat map weighs the first layer (grass, with the grass
detail: 6 clumps a square metre where it weighs at least 0.35, to 30 m, no wind) against the second (rock) by a smooth
function of the world position, so the blend crosses the tiles' edges.

**Levels of detail.** The nearest tiles' near patches are the finest the tree has, the farthest tiles are one patch each,
and the ones between differ: the layout check estimates them with a port of `quadtree.ts`'s split rule (`lodLevels`; the
engine's selection, with its balance pass and frustum cull, decides what is drawn) and refuses a layout in which the levels
are all one, no two neighbouring patches differ, none differ across a tile's edge, or the nearest tile is not finer than the
farthest. From the camera the estimate is level 2 for the two near rows of the middle patches, level 1 beside and behind
them, and level 0 (the whole tile one patch) for the far tiles.

| Object | Kind | What it tests |
|---|---|---|
| `tile-0-0` | `Terrain`, key [0, 0], at (0, 0, 0) | the near tile at x 0 to 128 (the screen's left half): the finest patches near the camera, grass and rock |
| `tile-1-0` | `Terrain`, key [1, 0], at (128, 0, 0) | the near tile at x 128 to 256 (the right half); it shares an edge with `tile-0-0` that runs away from the camera |
| `tile-0-1` | `Terrain`, key [0, 1], at (0, 0, 128) | the far tile, patches coarse and one level: the stitched edges against the near tiles |
| `tile-1-1` | `Terrain`, key [1, 1], at (128, 0, 128) | the farthest tile |
| `near-block` | cube, tipped 30° | a 1.4 m block 9 m out |
| `post` | cube 0.8 × 5 × 0.8 | a 5 m post: a long shadow across the relief |
| `boulder` | sphere 2.4 m | a boulder on a slope |
| `mid-block` | cube 3 m, turned −20° | 40 m out |
| `far-boulder` | sphere 5 m | 64 m out |
| `far-post` | cube 2 × 14 × 2 | 90 m out: a shadow in the farthest cascade |

Every object stands on the ground as the engine reads it (bilinear over the 16-bit samples) and is in the frame at both
stations (the check refuses a layout in which a corner leaves it); each caster's top's shadow on the ground at its foot
falls in the frame at both stations.

## What is left out, and why

Nothing the core frame does not draw at this milestone: no transparency (the grass is a cutout), no post effects, no
particles, no sky, no water, no UI, no local lights, no `TerrainCollider` (no physics), no baked lighting (`contributeGI`
off), no normal or height-mask map on the layers, no model details (grass is the built-in clump). The project has no
`bootstrap` and no `graphics`: the harness starts the default World paused and adds its tiers.
