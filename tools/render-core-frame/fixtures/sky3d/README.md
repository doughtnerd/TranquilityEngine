# sky3d: the reference harness's sky

A day sky with flat and volumetric clouds, and what it lights, for the core's sky and clouds (CM4 task D12b). Every file
here but this README is made by `node tools/render-core-frame/fixtures/sky3d.mjs`; change the script and run it again,
never the files (`--check` compares them). `node --test tools/render-core-frame/fixtures/sky3d.test.mjs` works the sky
out with the engine's own shader run on the CPU (`render/sky/cpuSky.ts`).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/sky3d --out test-results/sky3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project sky3d   # --sets colour, stations scene, yaw60pitch-12 and pitch-65, on the tier "Sky": its entry in fixtures/index.mjs
node tools/render-core-frame/run.mjs --project sky3d --tier harness   # the volumetric layer drawn flat: every frame the same
```

**What its report must show:** with `--tier harness`, `scene_colour`, `finish` and `canvas` within the set's tolerance of
Babylon's at the three stations, and a noise floor of nearly zero. On the tier `Sky` the marched clouds carry Babylon's
own floor: the march starts each frame from another offset and blends with the frames before, paused World or not. Read
their change beside that floor.

A sky runs on real time (`Time.realtimeSinceStartup`), so pausing the World does not hold its clouds. They stand still
because both layers' `speed` is 0; the stars, which would twinkle, are off, and so is the moon.

## The scene

`skies/day.sky.json`: an atmosphere, the sun 16° up and 60° to the right with a disc of 2°, flat clouds of coverage 0.7, a
volumetric layer from 1.5 to 3.5 km, a warm band at the horizon. The tier `Sky` is the harness's with volumetric clouds low.

| Station | What it shows |
|---|---|
| `scene` | the horizon, and three balls: chalk, satin metal and a mirror, lit by the sky's bake (64 texels a face) and the sun it drives |
| `yaw60pitch-12` | the sun's disc and glow |
| `pitch-65` | the zenith, the clouds overhead |

## What the tests prove

The sky's colours are the same 1000 seconds later; the sun's disc is in the second station's frame alone, over 5 times the
sky 6° above it; the horizon is over 1.5 times as bright as the zenith and the zenith over 1.5 times as blue; the flat clouds
change over 0.15 of each station's sky and leave some of it clear; the sun lights a part of the chalk ball, not all.

## Differences from Babylon by ruling

None in the sky or its clouds: Babylon is the reference (R158). The balls' image-based light goes through the core's own
prefilter (R164) and cube, so `satin` may differ as environment3d's rough metal does.

**Not verified without a GPU:** the pictures, the marched clouds (the CPU's sky has none), and the bake. The night sky (moon,
stars, Milky Way) and a sky fogged by a Fog are in no fixture.
