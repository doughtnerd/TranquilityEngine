# basic3d: the reference harness's basic 3D fixture

A project for the reference harness (`tools/render-core-frame/`, task F6) whose picture on Babylon's path uses only
what the core frame draws at CM1, so Babylon's lit targets and the core's should agree to rounding. Every file here but
this README is made by `node tools/render-core-frame/fixtures/basic3d.mjs` (textures drawn pixel by pixel there: no
downloaded or third-party image); change the script and run it again, never the files. `node --test
tools/render-core-frame/` checks that the files are the script's, that every object is in the frame at the harness's
stations (`scene`, `yaw15`) and hidden by nothing, and that nothing here is outside the list below.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/basic3d --out test-results/basic3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project basic3d   # the rest from its entry in fixtures/index.mjs
```

`--project` names the report `basic3d`, refuses a build of another project and notes a stale one (a project.json or
scene that differs from this folder's: export again after running the script).

## The scene

The camera stands 2.5 m up, 8 m in front of the middle, looking along +Z, 12° down; +X is the screen's right (left-handed:
instances3d.mjs `viewAt`). The sun comes from the camera's upper right (it travels left, down and away), white-warm, intensity 1.4, no shadows; an ambient
light of 0.3; the background is the project's colour. Groups are Transform-only nodes at the origin.

| Object | What it tests |
|---|---|
| `grazing-floor` | the 10 × 20 m plain floor seen down to grazing angles at the back: the specular lobe and the visibility term as N·V falls to 0 |
| `dielectric-r0.05` … `dielectric-r1` (`dielectric-r0.25`, `dielectric-r0.5`, `dielectric-r0.75`) | `metal-rough-steps`, lower row: metalness 0, roughness 0.05, 0.25, 0.5, 0.75, 1 (right to left on screen: x 3 down to −3) |
| `metal-r0.05` … `metal-r1` (`metal-r0.25`, `metal-r0.5`, `metal-r0.75`) | upper row: the same roughness steps at metalness 1 |
| `base-colour-map-nomips`, `base-colour-map-mips` | base colour texture (sRGB, a hue ramp in a checker) times the colour |
| `normal-map-nomips`, `normal-map-mips` | tangent-space normal map (domes, green up) |
| `metal-rough-map-nomips`, `metal-rough-map-mips` | metal (blue: left half 0, right half 1) and roughness (green: 0.05 at the bottom to 0.95 at the top) times the factors (1, 1) |
| `emissive-map-nomips`, `emissive-map-mips` | emissive texture (rings) times the emission colour (white, intensity 1) on a dark base |
| `uv-scale-nomips`, `uv-scale-mips` | texture scale: `tiling` [3, 2] (a tiled texture repeats whatever its image says) |
| `filter-point-nomips`, `filter-point-mips` | point filtering, a 16 × 16 image magnified about four times (level 0 either way) |
| `cutout-two-sided-front-nomips`, `cutout-two-sided-front-mips` | alpha test at 0.5 on a disc whose alpha falls softly from 1 to 0 (the cut is at radius 44 of 128), front face |
| `cutout-two-sided-back-nomips`, `cutout-two-sided-back-mips` | the same two-sided card turned away: its back face, drawn and lit from behind |
| `wrap-repeat-nomips`, `wrap-repeat-mips` | sampler wrap `repeat` on a quad whose UVs run from -1 to 2 (`models/wide-uv-quad.obj`) |
| `wrap-clamp-nomips`, `wrap-clamp-mips` | wrap `clamp` on the same quad (the edge texels smeared outside the middle third) |
| `wrap-mirror-nomips`, `wrap-mirror-mips` | wrap `mirror` on the same quad |
| `culled-back-face` | a single-sided quad turned away: nothing is drawn (back-face culling) |
| `opaque-plain` | an opaque lit cube, no texture: colour, roughness, the sun and the ambient on three faces |
| `mirrored-scale` | a cube scaled -1 in x: the front face turned round, the glyph mirrored, the normal map's tangent frame mirrored |
| `mirrored-scale-reference` | the same cube and material unmirrored, beside it |
| `grazing-card` | a glossy card turned so the scene's camera sees it at N·V 0.1 (about 84° off its normal) while the sun lights its face: the lobe and the geometry term at N·V near 0 |

**Mips.** Every textured surface comes twice: the lower texture tier (`*-nomips`, y 0.45) and the right three wrap
quads read images whose import settings turn mips off (`textures/*-nomips.png`: level 0 alone, bilinear or point), so
they should **compare exactly**; the upper tier (`*-mips`, y 1.15) and the left three wrap quads read the same pixels
with mips on (trilinear, or point with nearest mips), so **the difference the mip chains make is seen and measured**
there. The quads are drawn about 2× minified (128-pixel images on about 60 pixels), so the mip level is about 1. The
mirrored cubes read the mips-off images.

## No image-based light

Without an `Environment`, Babylon's path lights lit materials with the studio room at the default rig's intensity:
`src/engine/render/babylon/environmentRig.ts` 110, `scene.environmentIntensity = env ? Math.max(0, env.intensity) *
(map ? 1 : DEFAULT_RIG.studio) : DEFAULT_RIG.studio` (`DEFAULT_RIG.studio` 0.4, `defaultRig.ts`). The scene holds an
`Environment` with no map, `intensity` 0 and no skybox, the World's first active one (`render/worldSky.ts` 11 to 13), so
that line writes 0. Babylon's PBR material multiplies its environment intensity by the scene's
(`@babylonjs/core/Materials/PBR/pbrBaseMaterial.pure.js` 1679, `vLightingIntensity.z`), and the shader scales the
image-based irradiance and radiance by it (`ShadersWGSL/ShadersInclude/pbrBlockFinalLitComponents.js` 51 and 63): both
are 0. The studio texture is still bound (`environmentRig.ts` 107 binds it once ready), so Babylon draws its
reflection variant with those terms times 0. The core frame says nothing of an Environment without a map
(`render/core/frame/worldScan.ts` 172 warns only for a map). Fog and dynamic GI, which also read the scene's
environment intensity (`fogLight.ts` 29, `giWorldTask.ts` 204), are off here.

## What is left out, and why

Left out because the core frame does not draw them at CM1: an environment map or the studio room's light, point, spot
and area lights, a second directional light, shadows, post effects but the tone map, fog, sky, transparent or
transmissive materials, shader graphs, per-renderer material overrides, skinned meshes, particles, sprites, UI, LOD
groups and physics. The project has no `bootstrap` and no `graphics`: the harness starts the default World paused and
adds its own quality tier (`tools/render-core-frame/project.mjs`). A texture **offset** is not tested: a material
asset has only `tiling` (the core's rows write offset 0, `render/core/frame/materialRows.ts` 512 to 516), and the
only way to set one is a per-renderer override. The wrap modes need UVs outside 0 to 1, which no built-in mesh has
(`scene/builtinMeshes.ts`), hence the one model, a quad written by the script.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
