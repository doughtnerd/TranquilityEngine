# sky3d: the reference harness's sky

A day sky with flat and volumetric clouds and what it lights, a night, and the day under a Fog, for the core's sky and
clouds (CM4 task D12b). Every file here but this README and `scripts/AtYaw.ts` is made by `node tools/render-core-frame/fixtures/sky3d.mjs`; change the script and run it again,
never the files (`--check` compares them). `node --test tools/render-core-frame/fixtures/sky3d.test.mjs` works the sky
out with the engine's own shader run on the CPU (`render/sky/cpuSky.ts`).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/sky3d --out test-results/sky3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project sky3d   # --sets colour, stations scene, yaw60pitch-12, pitch-65, yaw180pitch-12 and yaw-90, on the tier "Sky": its entry in fixtures/index.mjs
node tools/render-core-frame/run.mjs --project sky3d --tier harness   # the volumetric layer drawn flat: every frame the same
```

**What its report must show:** with `--tier harness`, `scene_colour`, `finish` and `canvas` within the set's tolerance of
Babylon's at the five stations, and a noise floor of nearly zero. On the tier `Sky` the marched clouds carry Babylon's
own floor: the march starts each frame from another offset and blends with the frames before, paused World or not. Read
their change beside that floor.

A sky runs on real time (`Time.realtimeSinceStartup`), so pausing the World does not hold its clouds. They stand still
because every layer's `speed` is 0, and so do the stars, whose `twinkle` is.

## The scene

`skies/day.sky.json`: an atmosphere, the sun 16° up and 60° to the right with a disc of 2°, flat clouds of coverage 0.7, a
volumetric layer from 1.5 to 3.5 km, a warm band at the horizon. The tier `Sky` is the harness's with volumetric clouds low.

`skies/night.sky.json`: the same air with the sun 20° under the ground, a full moon as high opposite it (6°, three times as
bright as the default's), stars, and one flat layer. Three balls more go off to the left into an exponential Fog of 0.02 a
metre that takes 0.6 of the sky, with height fog lying along the ground; two hang before the night.

A World has one sky and one Fog, so `AtYaw` turns on those of the direction the camera faces. It reads the direction alone;
the sky's light is baked anew when the sky or the Fog changes, so the first frames at a station are lit by the one before
(the harness waits longer than the bake takes).

| Station | What it shows |
|---|---|
| `scene` | the horizon, and three balls: chalk, satin metal and a mirror, lit by the sky's bake (64 texels a face) and the sun it drives |
| `yaw60pitch-12` | the sun's disc and glow |
| `pitch-65` | the zenith, the clouds overhead |
| `yaw180pitch-12` | the night: the moon's disc and glow, the stars, a chalk ball in moonlight and a mirror of the night |
| `yaw-90` | the day under the Fog: the horizon taken more than the sky above it, and three balls 6, 21 and 53 m away |

## What the tests prove

The sky's colours are the same 1000 seconds later; the sun's disc is in the second station's frame alone, over 5 times the
sky 6° above it; the horizon is over 1.5 times as bright as the zenith and the zenith over 1.5 times as blue; the flat clouds
change over 0.15 of each of the day's stations' sky and leave some of it clear; the sun lights a part of the chalk ball,
not all. The script leaves the right sky and Fog on at each station, whatever came before; the moon is in the night's frame,
over 5 times the air beside it, with stars on the sampled pixels, and its light is under a quarter of the sun's; the fog
takes the three balls one after another, and the height fog over 0.8 of the sky at the horizon and 0.3 less higher up.

## Differences from Babylon by ruling

None in the sky or its clouds by day or night: Babylon is the reference (R158). Under the Fog they differ: Babylon's sky
shader has the height fog's share of the way through the air capped by `skyboxFog` and none of the exponential fog's, and
the core has one fog pass over all of it (R165): `skyboxFog` of the distance fog, and before it all the height fog there is. The balls' image-based light goes through the core's own
prefilter (R164) and cube, so `satin` may differ as environment3d's rough metal does.

**Not verified without a GPU:** the pictures, the marched clouds (the CPU's sky has none), and the bake. The Milky
Way's image, a moon's texture and moving clouds are in no fixture.
