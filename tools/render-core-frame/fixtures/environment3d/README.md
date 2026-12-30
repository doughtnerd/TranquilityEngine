# environment3d: the reference harness's image-based light

Fifteen balls, metal by roughness, under an equirectangular map alone, for the core's environment light (CM4 task LE).
A World has one Environment, so the two file formats are two fixtures of the same scene: this one reads the map from a
Radiance `.hdr`, [`environmentexr3d`](../environmentexr3d/README.md) from an OpenEXR `.exr` with the same texels. Every
file in both folders but the READMEs is made by `node tools/render-core-frame/fixtures/environment3d.mjs`; change the
script and run it again, never the files (`--check` compares them).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/environment3d --out test-results/environment3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project environment3d   # --sets colour, on the harness tier: its entry in fixtures/index.mjs
```

**What its report must show:** the floor and the rough balls (roughness 0.7 and 1) within the set's tolerance of
Babylon's; the smooth balls and the sky the same picture, off by the rulings below; and the core's `canvas` here equal to its
`canvas` in environmentexr3d's report, texel for texel.

## The scene

- **The map** (`env/room.hdr`, 192 × 96): a blue sky, a brown floor, four walls of different colours (orange, green, violet,
  white) fading into each other, and a lamp 35° up whose middle is 40. It has no symmetry, so a face swapped, mirrored
  or upside down shows on the smooth metal balls. It is smooth, so nearest and filtered reads stay close.
- **The Environment** turns it 70° about Y, at intensity 1, and draws it as the sky.
- **The balls**: `ball-m<metalness>-r<roughness>`, metalness 0, 0.5 and 1 from the bottom row up, roughness 0, 0.2, 0.4, 0.7 and
  1 from the left. `floor` is rough and grey.
- `no-default-lights` is a point light of 1 m range 50 m under the floor: a World with no Light gets the default rig's
  sun and ambient light (nolights3d has those).

## What the tests prove

Babylon's own readers find the same texels in the `.hdr` and the `.exr`, and make the same cube from them. On the
metal balls the lamp's reflection drops at every step of roughness and is over 4 on the smooth one; a rough ball's
bright side is over 1.8 times its dark side; at roughness 0.4 most of a metal ball is 20% apart from the plastic one;
a turn of 0°, −70° or 250° changes over a third of the smooth ball by more than 0.1.

## Differences from Babylon by ruling

- **R158:** Babylon turns an equirectangular map into a cube by the nearest texel; the core filters it. The difference
  is largest on the lamp's edge, on the smooth balls and in the sky.
- **R159** does not show: there is no ambient light.

**Not verified without a GPU:** which way round either renderer shows the map; both must show it the same.
