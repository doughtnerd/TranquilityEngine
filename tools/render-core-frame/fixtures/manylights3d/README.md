# manylights3d: the reference harness's many lights

A closed room of 64 lights for the core's many-lights pass (CM4 task D8c2): a wall lit by 48 small ones, 12 spots of the
ceiling that cast shadows through fog, and what the pass does not shade itself, a clear coat and a sheet of glass. Every
file here but this README is made by `node tools/render-core-frame/fixtures/manylights3d.mjs`; change the script and run it
again, never the files (`--check` compares them). `node --test tools/render-core-frame/fixtures/manylights3d.test.mjs` counts
the lights each pixel has.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/manylights3d --out test-results/manylights3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project manylights3d   # --sets colour, on the tier "ManyLights": its entry in fixtures/index.mjs
node tools/render-core-frame/run.mjs --project manylights3d --tier EveryLight   # the same lights, each in the colour pass's loop
```

| Tier | What it has |
|---|---|
| `ManyLights` (the fixture's default) | `manyLights` medium with TAA, medium shadow maps, volumetric fog blended over frames |
| `EveryLight` | the same without the pass: every light in the colour pass's loop |
| `ManyLightsPages` | `ManyLights` with virtual shadow maps, which the pass's rays read: **the ball, the block and the post must have a shadow each** (K133: they had none, and no test without a GPU could say so) |

**What it must print** on `ManyLights`, on both renderers: `frame.sampledLights` 64 and `frame.lightGridIndices` above 0
(`Graphics.frameStats`); the run waits for both, so a wait to its bound means that the pass did not run. On the core's side no line
that says a light, a chain or a storage buffer is left out.

**What its report must show:** the wall in patches of colour with no black pixel, no speckle and no square blocks; a
shadow under the ball, the block and the post; a sharp highlight of the lamps on the ball's coat; light on the glass; cones
in the fog under the ceiling's spots. The mean brightness is that of `EveryLight`: a picture twice as bright has its lights
from both, a black one from neither. The noise floor is not near zero, as the lights are sampled at random and blended
over frames: read each change beside its floor. The core has no TAA until task D10″, so its picture is noisier than
Babylon's.

## The scene

| Object | What it tests |
|---|---|
| `back`, `wall-1` to `wall-48` | more lights a pixel than the pass shades: the choice of lights and the denoiser |
| `ceiling-1` to `ceiling-12`, `block`, `post` | shadows by rays, and lights in the fog's volume |
| `coated-ball` | a lobe that the pass does not shade: lit in the loop, times the pass's share of light that gets there |
| `glass` | a blended surface, which has no pixel in the pass: lit in the loop |
| `side-1` to `side-4` | light on the ball and the glass from the room's sides |

No Environment light. The tier `ManyLights` has shadow maps for the ceiling's spots, as many as the atlas holds.

## What the tests prove

Every light is one that the pass's table takes, and the tiers differ from the first in one thing each. Over 60% of the wall's pixels have more
than four lights; under 5% of the frame is burnt out and over half of it is lit; the ceiling's lights lay shadows on the
floor, and the ball and the glass have light.

**Not verified without a GPU:** the pictures and how many frames the noise needs.
