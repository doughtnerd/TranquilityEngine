# lightmap3d: a baked scene whose draws bind their atlases

A project for the reference harness (`tools/render-core-frame/`, task D5a). A floor, two cubes and a sphere have a place
in a bake beside the scene (`scenes/main.lightmaps/`, ADR 0690 §6); `plain-cube` has the same mesh and material and no
place in it. Every file here but this README is made by `node tools/render-core-frame/fixtures/lightmap3d.mjs`; change
the script and run it again, never the files. `node --test tools/render-core-frame/` checks that the files are the
script's, that the atlases' bytes are what the engine's encoders give, and that the engine reads the bake.

## What it proves, and what not

**The core frame does not light by lightmaps yet** (the decode is a lighting slot, task CM4). What a run shows is that a
lightmapped draw, which binds two atlases of its own and is left out when either is not whole, **is drawn**. That the
right atlas is bound, and each instance's rectangle and second UV set reach the fragment, is not visible in the
picture: `render-core/tests/slots_drawn.rs` and `frame/lightmapRows.test.ts` check it on the null device.

So the core's picture is the scene **without** its lightmaps, and Babylon's is with them: the colour rows differ on the
four lightmapped objects until CM4, and that is expected. The shadow rows do not depend on it.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/lightmap3d --out test-results/lightmap3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project lightmap3d   # the rest from its entry in fixtures/index.mjs
```

What to read: every load ran and the scene held; the console says once that the core frame does not draw lightmaps
(task CM4) and names no texture that couldn't load; in the core's picture `floor`, `red-cube`, `green-cube` and
`blue-sphere` are there, grey as `plain-cube` is.

## The bake

Nothing was baked: the script paints the atlases, as the RGBD bytes and directions the engine's encoders give
(`render/lightmaps/rgbd.ts`, `directional.ts`). Each chart is a square of its object's colour with every other 4 × 4
texel square at half of it, so once CM4 decodes them a wrong rectangle shows as another object's colour, a flipped
atlas as the red and green cubes' colours trading with the sphere's row.

| Atlas | Texels | Direction | Scale | Charts |
|---|---|---|---|---|
| 0 | 64 × 64 | straight up, weight 1 | 4 | `red-cube` (0, 0), `green-cube` (½, 0), `blue-sphere` (0, ½) |
| 1 | 32 × 32 | none (flat) | 1 | `floor`, the whole atlas |

The input hash is no bake's, so the editor calls the bake out of date; a game does not look at it.
