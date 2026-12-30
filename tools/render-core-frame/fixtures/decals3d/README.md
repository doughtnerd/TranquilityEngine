# decals3d: the reference harness's decals

One decal of each kind on a floor, a wall and two blocks, for the core's decal buffer (CM4 task D15a, ADR 0785 §6).
Every file here but this README is made by `node tools/render-core-frame/fixtures/decals3d.mjs`; change the script and
run it again, never the files (`--check` compares them). `node --test
tools/render-core-frame/fixtures/decals3d.test.mjs` finds each decal on every 4th pixel and works out what it changes.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/decals3d --out test-results/decals3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project decals3d   # --sets geometry,colour, on the harness tier: its entry in fixtures/index.mjs
```

**What its report must show:** the geometry set's normal, reflectivity and albedo targets hold the decals on both sides
(Babylon patches them after its geometry pass) and agree within the set's tolerance; so do the colour set's
`scene_colour`, `finish` and `canvas`.

## The scene

| Decal | Where | What it tests |
|---|---|---|
| `gloss-decal` | floor, on the lamp's highlight | alpha: colour, normal and mask; its roughness of 0.2 shows as a tight highlight |
| `alpha-decal` | wall, far left | alpha: the colour alone, at opacity 0.8, over the wall's own gloss |
| `multiply-decal` | wall | multiply: the mark's colours darken the wall |
| `normal-decal` | wall | a normal map alone: slopes along u, so a mirrored tangent lights the other side of each ridge |
| `under-decal`, `over-decal` | wall, right | stacked by `order`, opacities 0.8 and 0.6: the other order is another colour where they overlap |
| `stripe-decal` | floor and `receiver` | one box over three meshes, projecting down; the blocks' sides stand past the angle fade |
| `refuser` | in the stripe's box | `receiveDecals` off: no stripe on it |

The picture `mark` is an F with a dot, so a turned or mirrored projection shows. A sun and a lamp light the scene, neither
with shadows; no ambient light, no image-based light.

## What the tests prove

At both stations every decal covers over 150 of the sampled pixels, on a surface that is lit; at the gloss decal's
best pixel the highlight is over 20 times the floor's own; the two stacked decals overlap; the stripe is on the floor and
`receiver`, and `refuser`'s top lies in its box without it; the ridges change the wall's light by over a third.

## Differences from Babylon by ruling

None: Babylon is the reference for decals.

**Not verified without a GPU:** the pictures, and the angle fade's own curve.
