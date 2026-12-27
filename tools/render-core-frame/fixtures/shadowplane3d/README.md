# shadowplane3d: shadow maps whose depth is written down by hand

A project for the reference harness (`tools/render-core-frame/`, task H7). A sun, a spot light and a point light each
stand straight over one plane and one box, so the depth every texel of a named region of their maps must hold is
arithmetic, written below. Every light has **zero depth bias and zero normal bias** (`shadowBias` 0,
`shadowNormalBias` 0), so these numbers check the projection, the depth encoding and the rasteriser, and owe nothing to
any formula for the biases (those are checked against the design by `reference/independent.mjs`). Every file here but
this README is made by `node tools/render-core-frame/fixtures/shadowplane3d.mjs`; change the script and run it again,
never the files. `node --test tools/render-core-frame/` checks that the files are the script's, that the layout holds,
and that the scene reference (`reference/`) with zero bias gives the numbers below.

A new fixture rather than an addition to shadows3d: three more planes and boxes there would move every row of its spot
map, its point faces and its cascades.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/shadowplane3d --out test-results/shadowplane3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project shadowplane3d   # --sets shadows --sequence none: its entry in fixtures/index.mjs
```

The shadows set runs on the harness's shadow tier (`HarnessShadows`: 4 cascades over 40 m, maps of 1024 a cascade, 512
the spot map, 256 a point face). There is no mover and no cache sequence. The fixture has a scene reference, so every
layer is judged against the scene as well as against Babylon.

## The scene

The camera stands as basic3d's (2.5 m up at z −8, looking along +Z, 12° down). Each bay is a 10 m plane (`builtin:plane`,
at y 0) and a 1 × 0.5 × 1 m box (`builtin:cube` scaled 1, 0.5, 1, standing on the plane: its top 0.5 m up), every one
casting and receiving, lit opaque.

| Object | Light over it | Light's place | What it tests |
|---|---|---|---|
| `sun-bay-plane`, `sun-bay-box` | `Sun`, directional, pointing straight down | (0, 6, 0) | the cascades' orthographic depth under the depth clamp |
| `spot-bay-plane`, `spot-bay-box` | `Spot`, 90°, range 7, pointing straight down | (−8, 4, −30) | the spot map's perspective z / w |
| `point-bay-plane`, `point-bay-box` | `Bulb`, point, range 3.5 | (8, 2, −30) | the point face's distance, as a half float |

The local lights' bays are 30 m behind the scene's centre and 16 m apart: neither light's range reaches the other bay,
and neither reaches the camera's view.

## The hand numbers (zero bias)

Texel (c, r) of an n × n map has its centre at NDC x = (c + 0.5)·2/n − 1, y = (r + 0.5)·2/n − 1. Every region below is
square about the map's centre, so it does not depend on which way up the map is drawn.

### The sun's cascades (every cascade, 1024 × 1024)

The light looks straight down, so a cascade's orthographic depth of a point is (z − near)/(far − near), z the point's
distance below the view's eye. Under the depth clamp a cascade's depth range is the casters' own: the near is the
nearest caster (the boxes' tops: every bay's box top is 0.5 m up, every plane at 0), and since the casters span 0.5 m,
under 1 m, the far is the near plus 1 m (Babylon's `CascadedShadowGenerator`, `viewMaxZ = max(viewMinZ + 1, viewMaxZ)`,
which the reference ports). Hence, whatever the cascade's place and size:

- a texel whose centre sees a plane: (0.5 − 0)/1 = **0.5**;
- a texel whose centre sees a box's top: (0.5 − 0.5)/1 = **0**;
- a texel that sees neither: the clear, **1**.

No box side is seen (the sides are edge-on to a light straight above). Cascade 0 (to 2.37 m of view depth) holds the sun
bay's plane alone, cascades 1 to 3 its plane and box, cascade 3 the local bays' planes and boxes too, at the same two
depths. The reference gives 0.500001 and 0.000001 in places: its view is stored in f32 (as the core stores it), within
the judge's 2⁻¹⁶.

### The spot map (512 × 512)

A half-Z perspective (near n = 0.05 m, the reference's local near plane, which the design does not state; far f = 7 m,
the range) stores z/w = f (v − n) / (v (f − n)) for a point v metres along the axis. Straight down, every point of a
horizontal face has the same v:

- the plane, v = 4: 7 × 3.95 / (4 × 6.95) = 27.65 / 27.8 = **0.9946043165**;
- the box's top, v = 4 − 0.5 = 3.5: 7 × 3.45 / (3.5 × 6.95) = 24.15 / 24.325 = **0.9928057554**.

The cone is 90°, so NDC x is the lateral distance over v: the box's top (half-width 0.5 m at v 3.5) covers the texels
whose centre has |x| and |y| under 0.5/3.5 = 1/7, columns and rows 219 to 292 (74 × 74 = 5,476 texels); the plane (10 m
wide, the view 8 m wide at v 4) covers every other texel. The reference gives 0.994604347 and 0.992805785: 3 × 10⁻⁸ off,
the f32 view.

### The point light's −Y face (face 2, 256 × 256)

A face stores red = half((d + n)/(n + f)), d the distance from the light to the point the texel's centre sees, n = 0.05,
f = 3.5 (the range), rounded to the nearest half float. Face 2 looks straight down with a quarter-turn view, so at NDC
(x, y) a face h metres below the light is at d = h √(1 + x² + y²):

- the box's top, h = 2 − 0.5 = 1.5, where |x| and |y| are under 0.5/1.5 = 1/3: columns and rows 85 to 170 (86 × 86 =
  7,396 texels). At the centre texel (128, 128), x = y = 1/256: d = 1.5 √(1 + 2/65536) = 1.5000229, red = 1.5500229 /
  3.55 = 0.4366262 (1788.42 steps of 2⁻¹²), as a half float (a step of 2⁻¹² there) 1788 × 2⁻¹² = **0.4365234375**;
- the plane, h = 2, every other texel. At the corner texel (0, 0), x = y = −255/256: d = 2 √(1 + 2 (255/256)²) =
  3.4550864, red = 3.5050864 / 3.55 = 0.9873483, as a half float (a step of 2⁻¹¹) 2022 × 2⁻¹¹ = **0.9873046875**.

The other faces see the planes edge-on or obliquely and are judged against the scene, not by hand; face 3 (+Y) holds
nothing: the clear.

## What the coordinator's GPU run must read

With zero bias the core's layers must be **equal to the scene** at every texel of the regions above (judge.mjs: within
2⁻¹⁶ for a depth map, one half-float step for a point face), with `0 texel(s) off` on every row:
`shadow.cascades/Sun/cascade0` to `cascade3`, `shadow.spot/Spot` and `shadow.point/Bulb/face0` to `face5`. Babylon's
cascades must be equal to the scene too (the proof line reads yes). A row off here is the core's projection, encoding or
rasteriser, not its biases.
