# lightrig3d: the reference harness's special lights

Area lights, cookies, an IES profile, a layer mask and two suns, for the core's extra light data (CM4 tasks LX1 to
LX3). Every file here but this README is made by `node tools/render-core-frame/fixtures/lightrig3d.mjs`; change the
script and run it again, never the files (`--check` compares them). `node --test
tools/render-core-frame/fixtures/lightrig3d.test.mjs` works out each light's picture for every 8th pixel with the
engine's own Babylon-free functions (`cookies.ts`, `cookieTexels.ts`, `ies.ts`, `areaShapes.ts`).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/lightrig3d --out test-results/lightrig3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project lightrig3d   # --sets colour, on the tier "LightRig": its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` within the set's tolerance of Babylon's at both
stations; no warning on either side about a cookie or a profile that did not load.

The tier `LightRig` is the harness's with 8 area lights, a cookie atlas of 2048 and 16 cookie lights; the harness's own
tiers draw none of them. Shadows are off.

## The scene

| Light | What it tests |
|---|---|
| `sun` | a weak plain sun: the main light, or the second one, whichever a renderer picks |
| `window-sun` | a second directional light with a tiled cookie (2.2 m a repeat, shifted), on every layer but `Painted` |
| `panel` | a rectangle area light whose cookie is its picture: red, white, blue and dark bars on the floor before it |
| `disc` | a disc area light that reaches the layer `Painted` alone |
| `tube` | a tube area light along the wall's foot |
| `letter-spot` | a spot with a cookie: an F and a dot, so a turn or a mirror shows |
| `ring-spot` | a spot with an IES profile: a bright ring 35° off its axis, a dim middle |
| `cube-lamp` | a point light with a cube cookie, six faces in a row, each a colour with a cross off its middle |

They light a floor, a wall, a mat and a ball on the layer `Painted`, and the ball's twin on the default layer. There are
eight lights because Babylon reads these by their place in a material's first 8. No ambient light, no image-based light.

## What the tests prove

Every light but the plain sun gives over a third of the light of 40 or more sampled pixels at both stations; each
cookie shows dark texels beside bright ones; three or more faces of the cube cookie rule somewhere, and the panel's red
and blue ends each colour the floor; the ring on the floor is over 1.3 times as bright as its middle; the disc lights
one twin alone and the window sun the other.

## Differences from Babylon by ruling

None: Babylon is the reference for area lights, cookies and profiles (R158). The limit of 8 lights a material is
Babylon's alone; this scene stays inside it.

**Not verified without a GPU:** the pictures. The specular half of the area lights is not worked out in the tests.
