# lightmap3d: a baked scene whose draws bind their atlases

A project for the reference harness (`tools/render-core-frame/`, task D5a). A floor, two cubes and a sphere have a place
in a bake beside the scene (`scenes/main.lightmaps/`, ADR 0690 §6); `plain-cube` has the same mesh and material and no
place in it. Every file here but this README is made by `node tools/render-core-frame/fixtures/lightmap3d.mjs`; change
the script and run it again, never the files. `node --test tools/render-core-frame/` checks that the files are the
script's, that the atlases' bytes are what the engine's encoders give, and that the engine reads the bake.

## What it proves, and what not

The core lights by lightmaps since CM4's task LM, with Babylon as its reference (R158). A run shows that each object
takes **its own atlas and its own rectangle** of it, that the scale is applied, and that a lightmapped surface keeps its
sun and its shadows. The directions all point up at a weight of 1, so what they do is `lightmapdir3d`'s to show. The
shadow rows do not depend on any of it. `frame/harnessFixtures.test.ts` reads the same from the core's tables on the
null device.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/lightmap3d --out test-results/lightmap3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project lightmap3d   # the rest from its entry in fixtures/index.mjs
```

What to read: every load ran and the scene held; the console names no texture that couldn't load and says nothing of
lightmaps; `scene_colour`, `finish` and `canvas` are within the set's tolerance of Babylon's, and in the core's picture
`red-cube`, `green-cube` and `blue-sphere` have their colours, each with its check of darker squares, the floor its grey
check, and `plain-cube` is grey.

## The bake

Nothing was baked: the script paints the atlases, as the RGBD bytes and directions the engine's encoders give
(`render/lightmaps/rgbd.ts`, `directional.ts`). Each chart is a square of its object's colour with every other 4 × 4
texel square at half of it, so a wrong rectangle shows as another object's colour, a flipped
atlas as the red and green cubes' colours trading with the sphere's row.

| Atlas | Texels | Direction | Scale | Charts |
|---|---|---|---|---|
| 0 | 64 × 64 | straight up, weight 1 | 4 | `red-cube` (0, 0), `green-cube` (½, 0), `blue-sphere` (0, ½) |
| 1 | 32 × 32 | none (flat) | 1 | `floor`, the whole atlas |

The input hash is no bake's, so the editor calls the bake out of date; a game does not look at it.
