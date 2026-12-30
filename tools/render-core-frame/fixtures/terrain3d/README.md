# terrain3d: the reference harness's terrain fixture

A project for the reference harness (`tools/render-core-frame/`, task S0d-1) whose picture on Babylon's path uses only
what the core frame draws at this milestone: one cascaded sun that casts, the built-in terrain as the ground that
receives (four tiles, two splat layers, a grass detail; on one tile the grass sways in a wind zone's wind and casts, and
stones stand on the rock; and a fifth terrain, the outcrop, that its node turns and scales), and a few built-in lit
opaque blocks and boulders standing on it.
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
node tools/render-core-frame/run.mjs --project terrain3d   # the rest from its entry in fixtures/index.mjs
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
detail: 6 clumps a square metre where it weighs at least 0.35, to 30 m) against the second (rock) by a smooth
function of the world position, so the blend crosses the tiles' edges.

**The details** (core-frame task D17a part 2). The picture's two halves hold the two cases. On `tile-0-0` (the left
half) the grass is still (`wind` 0) and casts nothing, and so it is on the far tiles, whose grass is out of range. On
`tile-1-0` (the right half) the grass sways (`wind` 1) and casts, and the rock layer grows stones: `builtin:cube` with
the boulders' material, 0.25 to 0.5 m, one in five square metres where the rock weighs at least 0.6, to 40 m, casting,
still. A `WindZone` node (`Wind`) blows along +X, the screen's right: 4 m/s, turbulence 0.5, a swell every 5 s. The
camera is 6 m inside the tiles' south edge, so the grass's last metres (it shrinks away over 24 to 30 m from the
camera) and the ground past them are both in the frame.

**The outcrop** (CM3 seam S0j: the core's layout revision 13, a terrain follows its node's whole matrix). The fixture
**gains a fifth terrain; none of the four tiles is turned** (a tile stands at its key × the size and its patches take
its neighbours' levels, so a turned tile would break the grid the four are there to show). `outcrop` is a terrain on its
own (no `tile` key): 8 × 8 m of its own on 65 samples (2 × 2 leaf patches) with a 2.4 m height range, a mound off its
middle with a ridge running from it. Its node turns it 35° about the up axis, tips its far edge 12° up and scales it
1.5 along its x, 1.25 up and 0.75 along its z: 12 × 6 m on the ground, a mound 3 m tall, the middle of its sheet 0.4 m
under the ground at (144, 36), so one edge rises out of the ground and the other sinks into it. It stands 34 m from the
camera in the right half, inside the 40 m the shadows reach. Its two layers are the tiles' (grass, and rock where it is
high); its grass is the tiles' clump, swaying and casting, to 120 m (so none of it fades where it stands). The layout
check (`outcropProblems`) refuses an outcrop whose sheet's corners or summit leave the frame at a station, one the
ground hides, one that does not rise out of the ground, one that hides an object's upper half from the camera, and a
node that is not turned about two axes or that scales two axes alike.

**Levels of detail.** The nearest tiles' near patches are the finest the tree has, the farthest tiles are one patch each,
and the ones between differ: the layout check estimates them with a port of `quadtree.ts`'s split rule (`lodLevels`; the
engine's selection, with its balance pass and frustum cull, decides what is drawn) and refuses a layout in which the levels
are all one, no two neighbouring patches differ, none differ across a tile's edge, or the nearest tile is not finer than the
farthest. From the camera the estimate is level 2 for the two near rows of the middle patches, level 1 beside and behind
them, and level 0 (the whole tile one patch) for the far tiles.

| Object | Kind | What it tests |
|---|---|---|
| `tile-0-0` | `Terrain`, key [0, 0], at (0, 0, 0) | the near tile at x 0 to 128 (the screen's left half): the finest patches near the camera, grass and rock |
| `tile-1-0` | `Terrain`, key [1, 0], at (128, 0, 0) | the near tile at x 128 to 256 (the right half); it shares an edge with `tile-0-0` that runs away from the camera; its grass sways and casts, its rock grows stones |
| `tile-0-1` | `Terrain`, key [0, 1], at (0, 0, 128) | the far tile, patches coarse and one level: the stitched edges against the near tiles |
| `tile-1-1` | `Terrain`, key [1, 1], at (128, 0, 128) | the farthest tile |
| `outcrop` | `Terrain`, no key, turned 35° about the up axis and tipped 12°, scaled 1.5 × 1.25 × 0.75 | a terrain that follows its node's whole matrix (seam S0j): its patches, its normals, its shadows and its grass, 34 m out in the right half |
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
off), no normal or height-mask map on the layers, no model details (the details' meshes are the built-in clump and cube). The project has no
`bootstrap` and no `graphics`: the harness starts the default World paused and adds its tiers.

## What a report must show of the details

Nothing in the repository's tests runs the details' shaders (naga checks that they are valid, the host tests that the
rows, the instances and the draws are the ones meant): what they look like is this section's to show, on a machine
with a GPU. Two runs, the second with a clock that is not 0:

```sh
node tools/render-core-frame/run.mjs --project terrain3d                       # the clock held at 0
node tools/render-core-frame/run.mjs --project terrain3d --no-pause --warm 90 --out test-results/render-core-frame-terrain3d-time
```

The first run starts the World paused: `Time.time` is 0 in every frame. The second lets the clock run for 90 frames
(about a second and a half) and stops it there, so every capture of a load is taken at one time that is not 0; the
loads stop a frame or two apart, and the report says where a capture's `Time.time` is not the first capture's. In both, `report.txt` and the `canvas.png` of the core's first capture at
`scene` (and the difference images under `diff/`) must show:

1. **Grass present.** In the core's `scene/colour` picture the ground within 30 m of the camera has blades on its
   grass (not on its rock), in both halves, tinted from green (`#7fae4a`) to dry (`#b9b565`) blade by blade. The
   core against Babylon on `scene_colour` and `finish` is far under what the same row read before this task (when the
   core drew bare ground there). In the left half the blades stand where Babylon's stand: the instances are the
   plugin's own, the same on both paths.
2. **Stones present**, in the right half only, on the rock: small grey cubes to 40 m, lit as the boulders are.
3. **Absent past the distance.** No blade of a tile's stands past 30 m from the camera (the outcrop's grass, 28 to
   40 m out, is its own kind: point 4 of the next section) and no stone past 40 m, on either path;
   over the last 6 m (24 to 30 m) the blades shrink towards their roots instead of ending in a line, and from 7.5 m
   out fewer of them are kept (the kept share falls to 0.35 of the tier's at 30 m), each shrinking away in its turn.
   A straight edge of full-height grass at 30 m, or blades that end at a tile's or a 64 m chunk's edge, is a fault.
4. **Swaying only where it is asked, and only with the clock.** The left half's grass stands upright in both runs.
   The right half's leans towards the screen's right (the wind's way) in both. In the first run (clock 0) every
   capture of the core is the same picture: the core against itself reads 0 on every target, as it did before. Between
   the two runs the right half's blades differ (the gusts and each blade's flutter have moved on) and the left
   half's, the stones and the ground do not: compare the two runs' `canvas.png`. In the second run the loads' clocks
   differ by a frame or two, so there the right half's grass may differ between loads, on both paths; within a load
   the core against itself still reads 0.
5. **Not Babylon's gusts.** In the right half each blade's tip leans about a quarter of its height, and by a little
   more or less than Babylon's (a tenth of its height where the two gusts differ most by one's whole swing, mostly
   far less): the core reads its gusts from an integer hash where Babylon's shader takes
   the fraction of a large sine, which differs between devices (ruling R107; `layouts.md` §23). The difference
   images show it as thin outlines along the right half's blades and nowhere in the left half. Blades that lean the
   other way, lie flat, or stretch are a fault.
6. **Shadows on the relief.** In the `scene/shadows` set the cascades that cover the near ground hold the right
   half's blades and stones (the core's `shadow.cascades` layers against Babylon's maps: the blades are there on both,
   and absent from both in the left half), and the lit picture has the stones' shadows on the ground beside them and
   the grass's ground darker between its blades in the right half only. No shadow of a blade stays behind in a later
   capture or in the second run: a detail is a mover, drawn into a cascade's moving layer every frame, never into the
   layer the cache keeps (`layouts.md` §23), so a shadow that lags its blade is a fault. The grass's shadows end
   where the grass does (30 m from the camera, in every cascade: a shadow map's grass is thinned and faded by the
   main camera's distance, as the picture's is).
7. **Nothing said.** Neither run's notes hold a warning that names the terrain or its details (before this task the
   core frame said once that it does not draw a terrain's details), nor an error of the core's.

## What a report must show of the matrix

Nothing in the repository's tests runs the terrain's or the details' shaders: that a turned, scaled terrain is drawn
where its node puts it is checked on the CPU (the core's rows, patches, planes and boxes against a twin, the matrix
arithmetic of the details' instance with naga's evaluator), and what it looks like is this section's to show, on a
machine with a GPU. The same two runs as above (`run.mjs --project terrain3d`, then with `--no-pause --warm 90`); in
`report.txt` and the core's `canvas.png` at `scene` and at `yaw15`:

1. **The outcrop is there, where Babylon draws it.** A grassy slab with a rocky mound, 34 m out in the right half,
   lying across the view at an angle (its long side runs from the lower left to the upper right of its place), its far
   edge raised and its near edge in the ground. Before this seam the core drew it upright and unscaled at its node's
   place (an 8 × 8 m square with a 2.4 m mound, said once as "turned or scaled by its node"): a square slab square to
   the tiles is that fault. Its ground's pattern differs from Babylon's by design (R107): the
   core tiles the layers in the terrain's own metres, as Unreal's landscape does, so they turn and stretch with the
   node; Babylon tiles them in the World's, with a seam where the mound is steep.
2. **Its patches meet.** No crack between its four leaf patches or along a stitched edge, and its skirts hang under
   its edges (down its own up axis, which is tipped: a skirt that hangs straight down the world's is a fault, seen as
   a wall under its raised edge that leans away from the slab).
3. **It is lit by its own normals.** The mound's side towards the sun (the camera's upper right) is lighter than the
   side away from it, as on Babylon; the slab's flat part is lit as a plane tipped 12° towards the camera is, not as
   the tiles' ground is. A terrain scaled by axis has its normals through the inverse transpose of its matrix: a mound
   whose shading is that of a taller or flatter mound than the one drawn (the core's against Babylon's differs over
   the mound's flanks and nowhere on the flat) is that fault.
4. **Its grass stands in its axes.** The blades on the slab stand along the slab's up axis (tipped with it, not
   upright), are 1.25 times a tile's blades' height and wider along the slab's long side, lean with the wind in both
   runs and stand where Babylon's stand. Blades that stand upright through a tipped slab, that float over it or sink
   under it, or that stand in an 8 × 8 m square beside it, are a fault. None of it fades or thins away visibly (its
   kind's distance is 120 m).
5. **It casts and receives.** In the `scene/shadows` set the cascade that covers 34 m holds the outcrop (its mound
   and its raised edge) in the core's `shadow.cascades` layer where Babylon's map holds it, at the slab's turn; the
   lit picture has the mound's shadow on the slab and the raised edge's shadow on the ground behind it (away from the
   sun: to the screen's left), and the tiles' ground's shadows and the stones' fall across the slab. A shadow shaped
   like an upright square, a shadow with holes where a patch was left out (the shadows choose their own patches by
   texel, R136, with the slab's spacing as it lies in the world), or a slab with no shadow at all, is a fault. The
   grass's shadows lie on the slab between its blades.
6. **Nothing said.** Neither run's notes hold "turned or scaled by its node" (the warning left with this seam), a
   line naming the outcrop, or an error of the core's (a terrain whose material row is not live, or whose matrix is no
   number, is counted there).

At `yaw15` the same, with the outcrop nearer the picture's middle. What these runs do not show of the matrix: a
terrain mirrored by its node (a negative scale: the core draws its triangles the other way round, which only its
tests see), and a terrain that moves, turns or is scaled between frames (its shadow maps are drawn again when its row
is written, R137: seen in the host's tests, not here).

What these runs do not show: motion vectors (the fixture's sets are `shadows` and `colour`, and the clock is stopped
before a capture, so the grass's velocity is 0 in every one), and the grass in motion from frame to frame.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
