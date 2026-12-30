# hairskineye3d: the reference harness's hair, skin and eye fixture

A project for the reference harness (`tools/render-core-frame/`) that draws the three shading models of ADR 0691, each
with every map of its own and with none, for core-frame task **D18′**: the geometry halves of the hair, skin and eye
materials (`src/engine/render/core/frame/hairSkinEye.ts`). One cascaded sun, an ambient light, a plain ground; opaque
and cutout surfaces only. Every file here but this README is made by `node
tools/render-core-frame/fixtures/hairskineye3d.mjs`; change the script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/hairskineye3d --out test-results/hairskineye3d-export
node tools/render-core-frame/run.mjs --project hairskineye3d   # the rest from its entry in fixtures/index.mjs
```

## The scene

The camera is basic3d's. Left to right on the screen, 9 m away:

| Object | Shader and maps | What it shows |
|---|---|---|
| `hair-flow` | hair: a wavy strand texture, its flow map | the strand's direction from the flow map (read by the lights: CM4), the cut |
| `hair-tangent` | hair: a straight strand texture | the strand along the card's tangent (u runs from root to tip), the cut |
| `skin-maps` | skin: specular and curvature maps | F0 in bands from none to the material's (reflectivity target), the albedo's share with it |
| `skin-plain` | skin | F0 0.028 everywhere |
| `eye-maps` | eye: iris and sclera textures, turned 25° | the iris refracted through the cornea, its mask, the limbal ring, the white around it (albedo target) |
| `eye-plain` | eye, no texture, a wider pupil and ring | the ring alone over the base colour |

`models/cards.gltf` carries tangents, which the importer keeps; until the core's mesh rows send them to the GPU
(D3′ part B) both renderers take the strand's frame from the screen derivatives of position and UV.
`models/eyeball.obj` is a ball whose UV is the angle from the pupil, so the iris is a circle about (0.5, 0.5). The eyes
are about 40 times an eye's size, so `irisDepth` is 30 mm: depths are world millimetres.

## What to compare

- **The geometry set is this task's**: normal, albedo, reflectivity and depth should agree with Babylon's as basic3d's
  do. Hair's cut is the plain alpha test: the harness's tier has no TAA, under which both hash it.
- **The colour set differs, and is expected to, until CM4**: Babylon lights hair with its fibre lobes, skin with its
  second lobe and its subsurface blur or pre-integrated diffuse, and the eye with a clear coat and a caustic. The core
  lights all three as the lit surface. Judge the outlines there, not the light.
- **One known difference in the geometry set**: Babylon's F90 follows the specular map too (`pbrBlockReflectivity`);
  no geometry target holds F90, so it shows in the colour set alone.

The textures have no mips: a cutout's mips keep their coverage on Babylon's path (ADR 0760) and not yet on the core's.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
