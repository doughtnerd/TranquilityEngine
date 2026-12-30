# occlusion3d: the reference harness's occlusion

Ambient occlusion and contact shadows on the shapes that catch a wrong one out, for the core's occlusion (CM4 task
D11c, rulings R159 and R163). Every file here but this README and `scripts/KeepOcclusion.ts` is made by `node
tools/render-core-frame/fixtures/occlusion3d.mjs`; change the script and run it again, never the files (`--check`
compares them). `node --test tools/render-core-frame/fixtures/occlusion3d.test.mjs` marches the rays of the reference.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/occlusion3d --out test-results/occlusion3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project occlusion3d   # --sets colour, on the tier "Occlusion": its entry in fixtures/index.mjs
```

**What its report must show:** a dark crease, a darker gap between the blocks, contact shadows of both lights under the
pebbles; nothing dark on the wall round the post, and no bands or specks on the floor toward the horizon. The crease and
the gap differ from Babylon's (below), so no tolerance is asked of `scene_colour` there; the contact shadows agree.

The harness's colour set turns ambient occlusion off on every camera, as no other scene tests it. The camera's
`KeepOcclusion` sets it again each frame, so both sides draw it; the run's own line about the set still says it is off.
The tier `Occlusion` is the harness's with contact shadows, and without reflections, bounced light or shadow maps.

## The scene

A half-bright grey map lights everything alike from everywhere, so what is darker in it is occluded. The camera stands
0.9 m over the floor. Occlusion reaches 0.6 m at intensity 1.

| Object | What it tests |
|---|---|
| `wall`, `side`, `floor` | creases, two of them meeting in a corner |
| `block-left`, `block-right` | a gap of 12 cm, nearly shut |
| `post` | 5 cm wide, 1.8 m before the wall: a halo round it is false |
| `floor` beside the wall | 50 m deep, seen down to less than 2° |
| `pebble-1` to `pebble-7` | 10 to 20 cm: the contact shadows (0.4 m) of `sun` and `lamp`, two of the four channels |

## What the tests prove

The reference is `openness` in `lighting.mjs`: 64 cosine-weighted rays of 0.6 m through the scene itself. The crease is
less than 0.75 open, the gap less than half, the open floor and wall over 0.98; the wall within 60 pixels of the post over
0.99; the grazing floor wholly open. Each light's march is blocked in its first 0.7 on 60 or more sampled pixels, under 5
or more pebbles. The script turns occlusion on again after it was turned off, in a World whose time stands still.

## Differences from Babylon by ruling

- **R163:** the core's occlusion is ground-truth horizon occlusion before the opaque pass, not Babylon's SSAO2: another
  darkness and width of the crease and the gap. The ray-marched reference is its oracle, not Babylon's picture.
  Contact shadows keep today's march, so there Babylon is the reference.
- **R159:** ambient light is darkened by occlusion in the core. The scene has no ambient Light, so it does not show here.

**Not verified without a GPU:** the pictures; that the set's change and the script's between two frames leave Babylon's
frame graph as it was.
