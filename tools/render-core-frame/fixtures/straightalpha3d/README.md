# straightalpha3d: the reference harness's straight alpha fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one thing, **a texture's colour under its
transparency**, for task **FX8** (finding P3): eight cards on opaque materials, each texture with a colour under an alpha
of 0 above a twin with the same colour and an alpha of 255. A texture's bytes are its file's, so each card looks as its
twin does. Decoded through a 2D canvas, which stores colour multiplied by its alpha, the upper row's texels are all 0.
Every file here but this README is made by `node tools/render-core-frame/fixtures/straightalpha3d.mjs`; change the
script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/straightalpha3d --out test-results/straightalpha3d-export
node tools/render-core-frame/run.mjs --project straightalpha3d   # the rest from its entry in fixtures/index.mjs
```

`tests/e2e/render-core-fx8.spec.ts` plays it in the editor and reads each card's colour, in Babylon's frame and in the
core's.

## The scene

The camera stands 2 m up at z −9, level, looking along +Z; +X is the screen's right. The sun is basic3d's; an ambient
light of 0.3; no image-based light. No tone curve (`toneMapping: "none"`), so an emission is seen as its texels are.
The cards are 1.6 m quads facing the camera that neither cast nor receive a shadow.

| Column (left to right) | The texture | The upper row, were its colour lost |
|---|---|---|
| `unlit` | base colour (200, 100, 50) of an unlit material (the core draws it lit until task F5) | black |
| `emission` | emission (200, 100, 50) of a black material: the card is that colour, no light in it | black |
| `normal` | a normal leaning about 35° to the side | shaded by another normal |
| `metal` | metal 1, roughness 0.9 | no metal at all, and smooth |

## What its test checks

`straightalpha3d.test.mjs`: the files are the script's; every card is in the frame at `scene` and `yaw15`; the project
loads as `npm run export` reads it, each material opaque and the same as its twin's but for the texture; the textures,
read by the engine's own decoder, have the colours and alphas above.

## Not verified without a GPU

The picture itself: that each card matches its twin and Babylon's.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
