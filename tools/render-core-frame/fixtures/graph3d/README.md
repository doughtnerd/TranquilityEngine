# graph3d: the reference harness's shader graph fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one thing, **a material's shader graph**,
for core-frame task **D6**: one lit graph with a texture, a colour and a number as properties and a vertex
displacement, drawn by three materials that differ in their properties alone, beside a sphere of the plain lit
material, under one cascaded sun casting PCF shadows on a plain ground that receives. Every file here but this README
is made by `node tools/render-core-frame/fixtures/graph3d.mjs`; change the script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/graph3d --out test-results/graph3d-export
node tools/render-core-frame/run.mjs --project graph3d   # the rest from its entry in fixtures/index.mjs
```

## The scene

The camera stands 3.5 m up at z −9, looking along +Z, 16° down; +X is the screen's right. The sun is basic3d's,
casting; an ambient light of 0.3; no image-based light (an `Environment` with no map and intensity 0, as basic3d).

`shaders/ripple.shadergraph.json` is a lit graph: base colour = `Map` × `Tint`, roughness 0.6, and each vertex moved
along the object's normal by `Bulge` × sin(object y × 24). `textures/checks.png` is a 64 × 64 check of light and mid
grey whose first check is red, repeated, with mips.

| Sphere | Material | What it shows |
|---|---|---|
| `plain` | the lit material, no graph | the control: the same as in every fixture |
| `still` | the graph, `Bulge` 0 | the texture and the tint alone, a round outline |
| `ripple` | the graph, `Bulge` 0.06 | the displacement: a rippled outline, and a rippled shadow edge |
| `mirrored` | `ripple`'s material, scaled −1.5 in x | the displacement under a mirrored transform |
| `high` | the graph, `Bulge` 0.03 | a third set of values in the same shader |

The displacement stands still on purpose. It reads the object's own position and normal and a property, never the time
(a caster's record has none: a moving displacement's shadow would stand where the clock was 0) and never the texture
coordinate (a solid caster's vertex shader has none). So the shadow maps hold the same shape as the picture, and the
shadow set compares them with Babylon's.

## What its test checks

`graph3d.test.mjs`: the files are the script's; every sphere, its ripples with it, is in the frame at `scene` and
`yaw15`; the project loads as `npm run export` reads it, one graph under three materials that differ in their
properties; the graph compiles without a problem for Babylon's frame and for the core's, places with nothing refused,
and displaces without the time or a texture coordinate.

## Not verified without a GPU

The picture itself: that the graph's spheres, their shadows and the plain one match Babylon's.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
