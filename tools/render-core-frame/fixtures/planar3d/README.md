# planar3d: the reference harness's planar reflections

A mirror floor and a mirror on the wall, for the core's planar reflections (CM4 task D13c). Every file here but this
README is made by `node tools/render-core-frame/fixtures/planar3d.mjs`; change the script and run it again, never the
files (`--check` compares them). `node --test tools/render-core-frame/fixtures/planar3d.test.mjs` follows every 4th
pixel on a mirror to what it reflects.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/planar3d --out test-results/planar3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project planar3d   # --sets colour, on the tier "Planar": its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` within the set's tolerance of Babylon's at both
stations: no blue ball and no magenta block in the floor, and the red box's reflection joined to its foot.

The tier `Planar` is the harness's with two planar views; both probes ask for the camera's full size. Shadows are off.

## The scene

| Object | What it tests |
|---|---|
| `mirror-floor` | 8 × 8 m of smooth metal under `floor-probe` |
| `wall-mirror` | 2.4 × 2.2 m of it at the back, under `wall-probe`: a second view, facing the camera |
| `satin-patch` | metal of roughness 0.35 on the floor, 1 cm over the plane: the blurred mips, and `influenceDepth` |
| `standing-box` | stands on the floor: the seam at its foot (`clipOffset`) |
| `floating-ball`, `tall-post`, `wall` | what the mirrors show |
| `unmirrored-ball` | on a layer `floor-probe`'s culling mask leaves out |
| `buried` | under the floor, outside the camera's view, between the mirrored eye and the mirror: a view without the clip shows it |

The Environment is a black map at intensity 1: Babylon multiplies a mirror's picture by the Environment's intensity.

## What the tests prove

Both mirrors face the camera and are smoother than the probes' `maxRoughness`. The floor shows the box down to 12 cm, the
ball, the post and the wall, each on 60 or more sampled pixels; the other layer's ball would cover 60 or more too, and
the buried block, unclipped, as many. The wall mirror shows the ball; the patch shows more than one thing.

## Differences from Babylon by ruling

None of the mirrored picture's. Outside a mirror's rectangle a surface falls back to the Environment, black here, so
R164's probe rules do not show.

**Not verified without a GPU:** the pictures, and how the core blurs for the satin patch against Babylon's mips.
