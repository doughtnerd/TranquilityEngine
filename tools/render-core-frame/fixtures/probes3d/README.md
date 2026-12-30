# probes3d: the reference harness's reflection probes

Two reflection probes whose boxes overlap, for the core's probes (CM4 task D13b, ruling R164). Every file here but this
README is made by `node tools/render-core-frame/fixtures/probes3d.mjs`; change the script and run it again, never the
files (`--check` compares them). `node --test tools/render-core-frame/fixtures/probes3d.test.mjs` follows what each
ball mirrors from the probe's place, and picks each point's probe by the engine's own rule (`probeBoxes.ts`).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/probes3d --out test-results/probes3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project probes3d   # --sets colour, on the tier "Probes": its entry in fixtures/index.mjs
```

**What its report must show:** `red-ball` and `blue-ball` the same picture on both sides; `outside-ball` black but for the
lamps' highlights; `middle-ball`, `bar` and `rough-ball` different from Babylon's as ruling R164 says (below).

The tier `Probes` is the harness's with `reflectionProbes` low (faces of 128 texels); shadows are off.

## The scene

A red and orange room beside a blue and cyan one, a lamp in each. `red-probe`'s box is 5 × 3 × 6 m, uncorrected;
`blue-probe`'s is 4.6 × 3 × 6 m, corrected to its box, and wins where they overlap (x from −0.5 to 0.5), fading over 1 m. Both
capture once, on load.

| Object | What it tests |
|---|---|
| `red-ball`, `blue-ball` | mirrors well inside one box: that probe alone |
| `middle-ball` | a mirror in the overlap, by about half of each probe |
| `rough-ball` | roughness 0.45 in the blue room: the captures' prefilter |
| `outside-ball` | a mirror outside both boxes: the Environment, which is black |
| `bar` | a mirror through both boxes and the overlap |

The Environment is a black map at intensity 1, not the other fixtures' intensity 0: Babylon multiplies what a probe
shows by the Environment's intensity, so at 0 every ball would be black (and with no map, 0.4 as bright).

## What the tests prove

The red ball shows 1.5 times more red than blue and the blue ball the reverse; the two probes differ on over 40% of the
middle ball; the box correction changes over 15% of the blue ball; the bar's pixels take one probe, the other and both, and
over a third of them another mix than the bar's middle.

## Differences from Babylon by ruling

- **R164, the choice:** Babylon picks a mesh's probe by the middle of its bounds, in eighths; the core by pixel. The bar is
  one mix in Babylon and a run from red to blue in the core; the middle ball differs by its place in the fade.
- **R164, the prefilter:** a live capture's mips are a box filter in Babylon and a GGX one in the core: `rough-ball`.

**Not verified without a GPU:** the captures themselves, and that a paused World captures on load.
