# localshadows3d: the reference harness's local shadows on screen

A point light, a spot with hard shadows and a spot with soft ones, all three and every shadow they throw in the frame,
for the core's local shadows (CM4 tasks LP1 to LP4, ruling R162). shadows3d holds the maps' cache cases with its local
lights out of view; here the lit picture is compared too. Every file here but this README is made by `node
tools/render-core-frame/fixtures/localshadows3d.mjs`; change the script and run it again, never the files (`--check`
compares them). `node --test tools/render-core-frame/fixtures/localshadows3d.test.mjs` follows every 4th pixel of both
stations to its surface and on to each light, and loads the scene into a headless engine.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/localshadows3d --out test-results/localshadows3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project localshadows3d   # --sets shadows with shadows3d's cache sequence, on the tier "LocalShadows": its entry in fixtures/index.mjs
```

**What its report must show:** every `shadow.point/Bulb/face*` and `shadow.spot/*` row "equal to the scene" for the core
at both stations and every step of the cache sequence; `scene_colour`, `finish` and `canvas` different from Babylon's
only where ruling R162 says (below), with no light through the partition and no acne on a lit face.

The tier `LocalShadows` is the harness's shadow tier with soft shadows on: a PCSS light is filtered hard without them.

## The scene

The camera is shadows3d's. A partition splits a room into the point light's bay (left) and the spots' (right). There
is no ambient light and no image-based light, so a shadow is black.

| Object | What it tests |
|---|---|
| `Bulb` | the point light: 1.6 m up, range 5.5 m |
| `caster-px`, `mover-point` | its +X face: their shadows fall on the partition |
| `caster-nx` | its −X face: on the left wall |
| `caster-pz` | its +Z face: on the back wall, 4 m off, 73% of the range and more, where a projected depth has the least precision left |
| `caster-ny` | its −Y face: on the floor (Babylon's faces are laid out +x, −x, −y, +y, +z, −z) |
| `caster-nz` | its −Z face, and the seam to −Y: on the floor in front. The +Y face holds nothing |
| `partition` | a caster that is lit at every angle by the light 2.6 m from it: acne, and light that must not pass |
| `Hard` with `hard-caster`, `mover-hard` | a PCF spot |
| `Soft` with `soft-post`, `soft-caster` | a PCSS spot (`sourceRadius` 0.12): the post's shadow is under 3 cm soft at its foot and over 15 cm at its top |

The cache sequence moves the two `mover-*` objects (`shadows/lib.mjs` `MOVERS`), one for each kind of map.

## Differences from Babylon by ruling

- **A point light's filter (R158, R162).** Babylon takes 4 taps of a cube of distances; the core filters point and spot
  lights alike over projected depth, so the point light's shadow edges differ by a few texels of a 256 face.
- **The maps (R107).** Babylon is not the reference for `shadow.point` and `shadow.spot`: the report judges the core's
  against the scene (`reference/scene.mjs`; every caster here is a built-in shape). That reference still writes a point
  face as a half-float distance: the task that changes the core's faces to projected depth (R162) changes its
  encoding too, or every point row here fails.
- **The bias (R162)** is in metres on the core's side: contact edges may move by up to the bias.

**Not verified without a GPU:** the maps, the filters' edges, and acne.
