# fog3d: the reference harness's fog

Every kind of analytic fog, a direction each, for the core's fog pass (CM4 task D12b, ruling R165). Every file here but
this README and `scripts/AtYaw.ts` is made by `node tools/render-core-frame/fixtures/fog3d.mjs`; change the script and
run it again, never the files (`--check` compares them). `node --test tools/render-core-frame/fixtures/fog3d.test.mjs`
works out the fog on every 8th pixel by the engine's formulas.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/fog3d --out test-results/fog3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project fog3d   # --sets colour, stations scene, yaw90, yaw180 and yaw-90: its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` within the set's tolerance of Babylon's at all four
stations, the four pictures different from each other.

## The scene

The camera stands in the middle of four equal rows: five blocks, dark and white by turns, 5 to 42 m away, and a blended
pane at 12 m before half of the third. A World has one Fog, its first enabled one, so `AtYaw` turns on the fog of the
direction the camera faces. It reads the direction alone, so a station draws the same in any order.

| Station | Its fog |
|---|---|
| `scene` | linear, 5 to 45 m |
| `yaw90` | exponential (squared), density 0.045; the plain background fades to it by 0.7 (`affectsSkybox`) |
| `yaw180` | height fog lit by the sun (`colorMode` lit, anisotropy 0.5) with two fog volumes: a round one that thins outward, a flat even one |
| `yaw-90` | the exponential fog again, from 0.8 of the way into an `IndoorFog` that keeps 0.1: 0.28 of it is left |

One sun, no shadows, no image-based light. No volumetric fog: volumetric3d is that. A sky's own fading is not here either:
there is no skybox.

## What the tests prove

The script leaves the right fog on at each station, in a World whose time stands still. Linear and exponential fog take
the blocks one by one, from over 0.93 clear to under 0.2; the indoor zone leaves the fourth block 0.4 clearer; the height
fog is 0.25 clearer above 4 m than below 1 m and over 1.5 times brighter toward the sun; each volume is thick on 100 or
more sampled pixels, and one stands before the other somewhere; the pane's fog is over 0.1 thinner than that of what is
behind it.

## Differences from Babylon by ruling

None in the amounts: Babylon is the reference for height fog and fog volumes (R158). Seen on a GPU (2026-12-31):

- **`yaw180`:** Babylon draws no height fog and no volume there. The script turns the Fog on in a running World, and Babylon's
  materials do not take it up. The core draws them as the tests say.
- **The plain background:** the core decodes it by the sRGB curve (R131; Babylon to the power 2.2), and fades it to the fog in
  linear light, as a sky is; Babylon mixes the two sRGB colours, which is darker (101, 132, 172 for 124, 153, 186).
- **The pane** waits for CM5.

 R165 moves the
opaque surfaces' fog into one pass after the reflections, which must not show here, as nothing reflects.

Babylon's PBR shader raises the fog factor to the power 2.2. The engine makes up for it in exponential fog
(`babylon/fog.ts`), and not in linear fog: the linear station's blocks are foggier on Babylon's side than `near` and `far`
say. The tests work with the fields' own meaning. The core draws
Babylon's curve, the one today's Worlds were made with (`shaders/lighting/fog.wgsl`).

**Not verified without a GPU:** the pictures; that the script's change arrives in the frame a station is captured in (it
runs in the first frame after the camera turns, and the harness waits longer than that).
