# static3d: the reference harness's static-block fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one object kind, **static blocks and HLOD
proxies** (ADR 0786: the World partition's merged static geometry, §1, and its hierarchical LOD stand-ins, §2), for
core-frame task **D24**: a partition of 2 × 3 cells of static boxes, the near row's two cells active and drawn as their
static blocks, the far rows' four drawn as merged HLOD proxies, under one cascaded sun casting PCF shadows, on a plain
ground that receives. Nothing else the core frame cannot draw: lit opaque materials, no transparency, post effects,
particles, sky, water, UI or navigation. Every file here but this README is made by `node
tools/render-core-frame/fixtures/static3d.mjs`; change the script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/static3d --out test-results/static3d-export   # builds the partition
node tools/render-core-frame/run.mjs --project static3d   # the rest from its entry in fixtures/index.mjs
```

The export writes the build into the editor's cache in this folder (`.myco/partition/<hash>/`, ignored by git) as well
as into the export. The harness's tiers set `hlodFadeFrames` 0 (`project.mjs`), so proxies and blocks switch without
the dithered crossfade. The World must be let settle before a capture: cells load and activate over frames
(`streamingBudgetMs`, `maxLoadingCells`), and until the near cells are shown their proxies stand in for them (the draw
rule below), so the harness's warm frames must run until streaming is idle.

## What is baked, and how

Nothing baked is stored here. The scene carries its `settings.partition` and names the HLOD description
(`scenes/main.hlod.json`: one layer, `far`, of `merged` proxies, one partition cell each, always loaded). **`npm run
export` makes the partition build in Node** through the editor's own build (`src/export/partitionNode.ts`:
`buildPartition`, then `addHlods` with `inThreadHlodPorts`; `src/editor/partition/build.ts`, `hlodBuild.ts`) and ships
it as `scenes/main.partition/` (`partition.json`, `cells.mycocells`, `persistent.scene.json`, `hlod.mycocells`), which
the player streams. Stored here it would be 2.7 MB, nearly all of it the six proxies' mesh distance fields
(`src/engine/models/hlod/feeds.ts`), so it is left to the export. A player or editor on the raw folder loads the scene
whole and warns that it has no build. The script runs the same build in memory (`partitionBuild`, as `npm run
partition` runs it) for its check and the test: 6 cells, 24 draw rows, 24 static nodes, 6 proxies, no problems.

## The scene

The camera stands 7 m up at x −1.5, z −15, looking along +Z, 20° down; +X is the screen's right (left-handed:
instances3d.mjs `viewAt`). The sun is basic3d's,
casting; an ambient light of 0.3; no image-based light (an `Environment` with no map and intensity 0, as basic3d). The
floor (60 × 60 m) is kept with the persistent part (`engine.Streaming` `always`: it is larger than any cell).

The partition: cells of 10 m, one level, 2D (`cellSize` 10, `levels` 1, `is2D`), `activateRange` and `loadRange` 12 m.
Cells x −1 and 0 (x −10 to 10) by z 0, 1 and 2 (z 0 to 30) each hold four static cubes (only a Transform and a
MeshRenderer, nothing referring to them, so the build's classifier makes them static rows): `low`, `long` (turned 25°),
`tower` and `mirrored` (scaled −1.8 in x, turned 35°), named `cell<x>_<z>-<name>`, in four lit materials.

What each cell draws, with the camera the streaming source (no `StreamingSource`, so the main camera is):

| Cell | Camera's distance to its loose box | Draws |
|---|---|---|
| `0,-1,0`, `0,0,0` | 10 m | its static block (active: within `activateRange` 12) |
| `0,-1,1`, `0,0,1` | 20 m | its proxy (not loaded: past `loadRange` + half a cell; none of the proxy's cells is shown) |
| `0,-1,2`, `0,0,2` | 30 m | its proxy |

A cell is active when the camera's distance to its loose box (the cell grown by half a cell on each side; horizontal
in 2D) is within `activateRange` (`src/engine/scene/partition/service.ts` `visit`, `grid.ts` `distanceToCell`); it
deactivates only past `activateRange` plus a quarter cell (14.5 m), so the far rows can't flicker on. A proxy draws when
it is loaded and ready, none of the partition cells it stands for is shown, its parent is not drawing and not all its
children are ready (`src/engine/render/hlod/selection.ts`, the draw rule): the near row's proxies give way to their
blocks, the far rows' draw. A station only turns the camera, so both stations draw alike.

## What its test checks

`static3d.test.mjs`: the files are the script's and the folder is under a megabyte; every cube's corners are in the
frame at `scene` and `yaw15` (and the check refuses a cube moved out); the project loads as `npm run export` reads it
(`readProject`, `resolveScene`) with lit opaque cubes, the sun and the ambient light, the floor kept persistent, its
partition settings and HLOD description as written, a mirrored cube a cell; the build as the export makes it has no
problems, 24 static nodes and draw rows in the six cells their centres lie in, a proxy a cell; and, by the rules above
run from the engine's own code (`distanceToCell`, `HlodSelection.select` with every proxy ready and no fade), the near
row's cells draw their blocks and the far rows' their proxies.

## Not verified without a GPU

The static blocks' and proxies' draws themselves; that streaming settles within the harness's warm frames.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
