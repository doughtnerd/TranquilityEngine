# graphdecals3d: the reference harness's decals by shader graphs

Twelve decals on a wall, by two decal graphs, a shader asset and the built-in material, for the core's decals of a
registered shader (task K83, ADR 0785 §6). Every file here but this README is made by
`node tools/render-core-frame/fixtures/graphdecals3d.mjs`; change the script and run it again, never the files (`--check`
compares them). `node --test tools/render-core-frame/fixtures/graphdecals3d.test.mjs` finds each decal on every 4th pixel
and compiles and places each shader.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/graphdecals3d --out test-results/graphdecals3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project graphdecals3d   # --sets geometry,colour, on the harness tier: its entry in fixtures/index.mjs
```

## The scene

Above, left to right, then below:

| Decal | Drawn by | What it shows |
|---|---|---|
| `whole` | `stamp` graph | the mark over ridges, glossy (roughness 0.25), occlusion 0.6 |
| `colour-held`, `normal-held`, `mask-held` | the same through a material file | one opacity at 0.25, the other two whole: a faint mark; flat ridges; the wall's own gloss |
| `multiplied`, `multiplied-held` | `stamp`, multiply | the mark's colours darken the wall; a quarter as much |
| `tinted` | `stamp` | the decal's own colour (red) and opacity 0.5 over the graph's |
| `mirrored` | `stamp` | the box's X turned round: the F reads backwards, and the ridges are lit from the other side |
| `ring` | `ring` shader asset | a ring, glossy |
| `under`, `between`, `over` | `stamp`, built-in, `weave` graph | orders 0, 1, 2: red over the mark, teal bands over the red |

## Differences from Babylon by ruling

- `tinted`: Babylon drops a decal's colour and opacity when a graph draws it (the graph replaces the product they are in),
  so its picture is `whole`'s. The core lays them over what the graph makes, as over every other decal.

**Not verified without a GPU:** the pictures.
