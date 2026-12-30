# lights3d: the reference harness's many lights

200 point and spot lights with no shadow, for the core's light clusters (CM4 task LT, ruling R161). Every file here but
this README is made by `node tools/render-core-frame/fixtures/lights3d.mjs`; change the script and run it again, never
the files (`--check` compares them). `node --test tools/render-core-frame/fixtures/lights3d.test.mjs` works out the
light of every 16th pixel of both stations from the committed scene and loads the scene into a headless engine.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/lights3d --out test-results/lights3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project lights3d   # --sets colour, on the harness tier: its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` equal to Babylon's within the set's tolerance at
`scene` and `yaw15`. A light missing from a cluster shows as a hard-edged block in the difference picture; a light
clipped at its box shows as an arc.

## The scene

| Lights | Number | What they test |
|---|---|---|
| `near-*` | 110 | small point lights over the whole floor, from the camera to the wall: every depth slice |
| `crowd-*` | 20 | point lights about one place: more than 8 on a pixel |
| `cone-*` | 40 | spots pointing down, 16° to 44°, hard and soft edges |
| `behind-*` | 12 | points and spots behind the camera that light the frame |
| `out-*` | 12 | lights behind the camera that reach nothing on screen |
| `endless-*` | 6 | range 0: no limit |

They fall on a grey floor, a wall, four balls and four turned posts, half of them glossy (roughness 0.35), so the
lights' highlights show too. No light casts, and none has a cookie, an IES profile, layers or a contact shadow: Babylon
clusters exactly those (ADR 0079), so its own limit of 8 lights a material is not in this picture. There is no ambient
light and no image-based light (an `Environment` with no map at intensity 0).

## What the tests prove

At both stations: over a tenth of the pixels are lit by more than 8 lights that each give at least 1% of the pixel;
at one pixel in twenty the brightest 8 alone lose over 5% of the light; the lights behind the camera, and the endless
ones, each give a quarter of the light of over 50 sampled pixels, some of it from more than 10 m away; the `out` lights give
none; the median radiance is between 0.03 and 0.6 and under 5% of the pixels are over 1.

## Differences from Babylon by ruling

None. Babylon is the reference for the light formulas (R158); the core lights by the exact sRGB curve where Babylon
takes the 2.2 power (R131), a difference the set's tolerance has to hold.

**Not verified without a GPU:** the pictures themselves.
