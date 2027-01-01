# gi3d: the reference harness's global illumination

A closed coloured room lit by 30 small lights and one glowing panel, for the core's global illumination, distance field,
many lights and traced reflections (CM4 task D8c). Every file here but this README and
`scripts/KeepGlobalIllumination.ts` is made by `node tools/render-core-frame/fixtures/gi3d.mjs`; change the script and
run it again, never the files (`--check` compares them). `node --test tools/render-core-frame/fixtures/gi3d.test.mjs`
gathers one bounce of light by ray.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/gi3d --out test-results/gi3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project gi3d   # --sets colour, on the tier "GI": its entry in fixtures/index.mjs
node tools/render-core-frame/run.mjs --project gi3d --tier GIGather   # the screen gather, traced reflections and many lights
```

**What its report must show:** no black middle on either side: the floor, the ceiling and the blocks lit by the panel and
the walls, red at the left, green at the right; on `GIGather` the walls in the ball too. The noise floor is not near
zero: the world's probes are traced in turns, and the gather and the lights are sampled at random and blended over
frames. Read each change beside its floor, never against the colour set's tolerance.

How much the settled picture flickers, which no two captures show (register K114):

```sh
node tools/render-core-frame/flicker.mjs --build test-results/gi3d-export --tier GIGather --gi high --reflections high --turn 20 --region ball=740,320,862,436 --region wall-top=418,185,862,215
```

| Tier | What it has |
|---|---|
| `GI` (the fixture's default) | `globalIllumination` low: the distance field, the world's lighting and its probes; no TAA |
| `GIGather` | medium: also the screen probes' gather, traced reflections and the many-lights pass, which need TAA |

The harness switches global illumination off in every set. The camera's `KeepGlobalIllumination` switches it on again in the
next frame, so the run's own line about the set still says it is off. It must run for its light to settle: if the two loads
of one side differ, give the run more `--warm` frames before anything else.

## The scene

| Object | What it tests |
|---|---|
| `red-wall`, `green-wall`, 15 lights along each | bounced colour; each light reaches 1.5 m, so the middle gets none directly |
| `panel` | glows and is no Light: it lights nothing without global illumination |
| `tall-block`, `low-block` | shadows in the panel's light |
| `mirror-ball` | traced reflections; black on the tier `GI`, as there is no other light to mirror |

The Environment is a black map at intensity 1: it gives no light, and Babylon, which multiplies global illumination by that
intensity (register K90), shows what there is; at 0 its side had none. No shadow maps. The lights cast none, so on the tier `GI` their direct light passes the blocks.

## What the tests prove

The room has no way out and no light reaches the middle of its floor. Over a quarter of the sampled pixels get more than
twice as much indirect light as direct; the bounce at the left is over 1.4 times as red, to its green, as at the right; the panel
rules 60 or more sampled pixels and is hidden from some of the floor; under 5% is burnt out. The script switches global
illumination on again after it was switched off, in a World whose time stands still.

## Differences from Babylon by ruling

None: Babylon's side runs the engine's own global illumination and many lights, and is the reference (R158).

**Not verified without a GPU:** the pictures, how many frames the light needs, and the distance field of the room's boxes
(walls 0.2 m thick).
