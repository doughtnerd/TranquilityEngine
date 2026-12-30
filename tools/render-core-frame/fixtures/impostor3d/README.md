# impostor3d: the reference harness's impostor fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one object kind, **LOD groups whose last
level is an octahedral impostor** (ADR 0542 LOD groups, ADR 0770 impostors), for core-frame tasks **D24** and **D14**:
three LOD groups of one model, a capsule, one drawing its mesh, one its impostor card, and one placed for a crossfade
between them, under one cascaded sun casting PCF shadows, on a plain ground that receives. Nothing else the core frame
cannot draw: lit opaque materials (the impostor's own material is opaque and discards uncovered texels), no
transparency, post effects, particles, sky, water, UI or navigation. Every file here but this README is made by `node
tools/render-core-frame/fixtures/impostor3d.mjs`; change the script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/impostor3d --out test-results/impostor3d-export
node tools/render-core-frame/run.mjs --project impostor3d   # the rest from its entry in fixtures/index.mjs
```

## The crossfade: a still capture cannot hold one

A crossfade (`LODGroup.fade` `"crossfade"`) runs on the visibility service's own clock, the engine's real time since
start-up (stepped 1/60 s a redraw when real time stands still), not the World's scaled time, so pausing the World or a
time scale of 0 does not hold it; and the harness's tiers set **`lodCrossfade` false** (`project.mjs`
`HARNESS_TIER_VALUES`), under which every level change snaps (`select.ts`: a fade needs the tier's `lodCrossfade` and
the group's `fadeDuration`). No setting holds a group part-way. So the scene holds `fade` steady on the impostor, just
past the threshold, with a crossfade 8 s long, and the harness must start the fade itself:

1. a tier like the harness's but with `lodCrossfade` true, for this capture only;
2. once warm, set `fade`'s `LODGroup.forceLevel` to 0 through the public API (or move the node 1 m nearer: 4 % nearer
   passes the hysteresis); the mesh fades in over 8 s and the card out;
3. capture between 3 and 5 s later (fade progress 0.4 to 0.6). The dither keeps round(16·|f|) of 16 Bayer ranks
   (`select.ts` `fadeIn`), so the image changes every 0.5 s of the fade: a reference and a candidate match only if
   both are taken in the same step, which a real-time capture can't promise. Compare them with that tolerance, or
   have the harness drive the visibility clock.

Without that step `fade` draws the impostor, steady, like `card`.

The harness now runs this step itself (`kinds/impostor3d.mjs`, task H5a): in the colour set, at the first station, on
the tier `HarnessFade` (`project.mjs`), it forces `fade` to level 0 with a 16 s crossfade, works out the progress from
`Time.realtimeSinceStartup` (the fade clock), and once it reaches 0.375 (rank 6 of 16, the shadow casters still the
card's) sets `fadeDuration` to 1e9, which stops the fade; it captures `scene@fade0.375` and puts the tier and the group
back. The core's frame fades on the same real seconds since layout revision 14 (its surface writes them as the fade
clock, `FrameSettings.fade_time`), so the core's arm is held at the same 0.375; before it, the core faded on the
World's clock, which the harness pauses, and its `fade` stood at 0 in this capture. Every capture of this fixture is
taken at `Time.frameCount` 0 modulo 64: Babylon's impostor material dithers on the scene's frame id modulo 64
(`impostorMaterial.ts` 242), which no public control sets.

## What is baked, and how

The impostor's atlases are **procedural** (route 2: the editor's baker, `src/engine/render/babylon/previews/
impostorBaker.ts`, needs a GPU). The script renders the capsule by formula, an analytic ray-capsule intersection per
sample, in the baker's stored format: frame (i, j)'s direction and axes from the engine's own `impostorFrame`
(`src/engine/render/impostorShading.ts`, hemisphere layout, 8 × 8 frames of 64 texels, a 512-texel atlas, frame (i, j)
at column i, row j from the bottom), each frame an orthographic view of the bounding sphere rendered at 4× and averaged
down as the baker averages; `capsule.obj.impostor.color.png` holds the albedo (the material's colour, sRGB, as the
baker's capture writes it) with coverage in alpha, `capsule.obj.impostor.normal.png` the model-space normal (·0.5 +
0.5) with the depth along the frame's direction in alpha (0.5 at the centre plane, `h / 2r + 0.5`); both dilated by the
colour's coverage with the engine's `dilateTransparent` (`render/textures/dilate.ts`), flipped to PNG's top-down rows
and encoded by `encodePng`. The description (`capsule.obj.impostor.json`) is the baker's: the vertices' bounds-centred
sphere (centre 0, 1.25, 0; radius 1.25), roughness 0.8, metallic 0, an empty key. Since the capsule's mesh is the same
shape and material, the card should match the mesh it replaces, as a baked impostor would. The capsule itself is a
generated OBJ (32 segments, 8 rings a cap, normals given); its import settings ask for the impostor and generate no LOD
levels, so the mesh is level 0 and the impostor level 1 (`src/engine/models/impostor.ts` `withImpostor`).

## The scene

The camera stands 2 m up, 6 m behind the origin, looking along +Z, 6° down; +X is the screen's right (left-handed:
instances3d.mjs `viewAt`). The sun is
basic3d's, casting; an ambient light of 0.3; no image-based light. A floor of 20 × 40 m. Three nodes, each a
`MeshRenderer` of the capsule (lit, `#c8743c`, roughness 0.8) and an `LODGroup` with `levels` [0.2, 0] (the mesh while
its screen height is at least 0.2, the impostor below and never culled) and `size` 2.5 (the capsule's height):

| Group | Distance to its sphere | Screen height h | Level | Fade |
|---|---|---|---|---|
| `mesh` | 7.65 m | 0.314 | 0, the mesh | 0.3 s |
| `fade` | 12.59 m | 0.191 | 1, the impostor (threshold at 12.0 m) | 8 s |
| `card` | 24.42 m | 0.098 | 1, the impostor | 0.3 s |

h = size × lodBias / (2 · d · tan(fovY / 2)), with lodBias 1 and lodFirstLevel 0 on the harness's tiers
(`src/engine/render/visibility/select.ts` `screenHeightOf`; the level is the first whose height h reaches). A station
only turns the camera, so both stations select alike.

## What its test checks

`impostor3d.test.mjs`: the files are the script's; every capsule's top and bottom corners are in the frame at `scene`
and `yaw15`, and the selection's formula gives the levels above (and the check refuses `card` moved near), `fade`
within 6 % past the threshold; the project loads as `npm run export` reads it with only lit opaque capsules in LOD
groups, the lights and the floor; the model loads through the engine (`loadMeshes`) without a warning, one mesh level
and the impostor as level 1 with the description's sphere; and the atlases are the baker's size and layout: every
frame's centre covered, its depth in front of the centre plane and its normal toward the frame's direction, its corner
empty, and the side views 1 m wide and covering the capsule's height.

## Not verified without a GPU

The draws themselves: the impostor material's reading of these atlases (that the procedural card lines up with the
mesh), its shadow, and the crossfade step above (run by the harness, tested only on a stand-in page).

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
