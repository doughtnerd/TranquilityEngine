# lightmapdir3d: the reference harness's directional lightmap

A baked scene whose light has a direction of its own on every object, with a `baked` light and a `mixed` one, for the
core's lightmap decode (CM4 task LM). It is a second scene beside lightmap3d, whose directions all point up, so that
lightmap3d's present pictures stay comparable. Every file here but this README is made by `node
tools/render-core-frame/fixtures/lightmapdir3d.mjs`; change the script and run it again, never the files (`--check`
compares them). `node --test tools/render-core-frame/fixtures/lightmapdir3d.test.mjs` shades the balls by the engine's
own rule (`render/lightmaps/directional.ts`).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/lightmapdir3d --out test-results/lightmapdir3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project lightmapdir3d   # --sets colour: its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` within the set's tolerance of Babylon's at both
stations: `left-ball` bright at its left, `front-ball` toward the camera, no red light anywhere on the plain ball.

## The scene

Nothing was baked: the script paints one atlas of four charts, 64 × 64 texels, its light at a scale of 2.

| Object | Its baked light | What it tests |
|---|---|---|
| `floor` | white, from above and, every other 4 × 4 square, aslant | the weight: the baked normal gets the same light either way, so no pattern shows |
| `left-ball` | orange, from the left | the direction in world space: a mirror or a swapped axis shows |
| `front-ball` | blue, from the front | the same along the other axis |
| `ridged-ball` | white, from the right and front, on a normal map | the direction against the map's normal, not the mesh's |
| `plain-ball` | none | not in the bake |

`baked-lamp` is strong, red and near; with the bake there it must light nothing. `mixed-lamp` is green and stays live.
No shadows, no other light.

## What the tests prove

The engine's World takes the bake, gives each object its chart and says it draws with lightmaps, which is what turns a
baked light off. The texels are what the engine's encoders write. Each ball's light varies over 1.5 times across what the
camera sees, and turning the direction round changes a third of the left ball. The floor's two directions give the same
light to its normal. Were it live, the baked lamp would show on a third of every ball.

## Differences from Babylon by ruling

None: Babylon is the reference for lightmaps (R158). R166 keeps the rectangles as floats, so they are exact on both sides.

**Not verified without a GPU:** the pictures; the filtering of the directions at the edges of the floor's squares, where
the light and the weight are blended apart.
