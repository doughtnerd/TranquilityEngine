# volumetric3d: the reference harness's volumetric fog

Sun shafts, a spot's cone and a fog volume, for the core's froxels (CM4 task D12a). Every file here but this README is
made by `node tools/render-core-frame/fixtures/volumetric3d.mjs`; change the script and run it again, never the files
(`--check` compares them). `node --test tools/render-core-frame/fixtures/volumetric3d.test.mjs` marches the light the fog
scatters along every 16th pixel's ray.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/volumetric3d --out test-results/volumetric3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project volumetric3d   # --sets colour, on the tier "Volumetric": its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` within the set's tolerance of Babylon's at both
stations, and a noise floor near zero: nothing in the fog moves or is drawn at random.

The tier `Volumetric` is the harness's shadow tier (medium maps, 4 cascades over 40 m) with medium volumetric fog.

## The scene

The camera stands under a closed roof and looks at an open one: five slats 0.8 m apart on the left, closed on the right.

| Part | What it tests |
|---|---|
| `fog` | even fog, 0.1 a metre (height fog under its base), anisotropy 0.3, no ambient; `temporal` off, sampling `stable`, noise 0 |
| `sun` through `slat-1` to `slat-5` | the cascades read in the froxels: shafts |
| `spot` | a local light in the fog, under the closed roof, with no shadow |
| `volume` | a green volume in the shafts, thinning outward, `volumetricOnly` |
| `pillar`, `back` | surfaces the fog ends at |

## What the tests prove

The roof takes over 0.4 of the fog's sunlight on a quarter of the sampled pixels, and one row of pixels crosses three or
more shafts; the spot's light rules the fog on 40 or more; the volume lets through less than half of what the fog alone
does on 40 or more, most of them green.

## Differences from Babylon by ruling

None in the fog: Babylon's side is the engine's own froxel grid. The materials' and the
sun's colours are decoded by the sRGB curve (R131), where Babylon has the power 2.2: the dark floor and slats are 10 % lighter
before the fog, 5 to 6 % at 4 to 5 m through it (measured 2026-12-31; the fog's own part is equal). The sun's shadows on surfaces are shadows3d's matter.

**Not verified without a GPU:** the pictures. The march in the tests has no grid: it does not show the banding or the light
that leaks past a slat within one froxel.
