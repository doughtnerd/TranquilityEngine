# plugin3d: the reference harness's plugin surface fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one thing, **a surface a plugin brings**, for
ruling **R157**: a project plugin (`plugins/foil/`, ADR 0139) with a lit shader of its own (a shader asset, ADR 0106:
a surface function and a vertex displacement) that it puts on renderers through its own behaviour, beside a sphere of
the plain lit material, under one cascaded sun casting PCF shadows on a plain ground that receives. The project, the
scene and `materials/` are made by `node tools/render-core-frame/fixtures/plugin3d.mjs`; change the script and run it
again, never the files. The plugin and this README are written by hand.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/plugin3d --out test-results/plugin3d-export
node tools/render-core-frame/run.mjs --project plugin3d   # the rest from its entry in fixtures/index.mjs
```

## The scene

The camera stands 3 m up at z −8, looking along +Z, 15° down; +X is the screen's right. The sun is basic3d's, casting;
an ambient light of 0.3; no image-based light.

The plugin's behaviour `fixture.Foil` is in the scene's data (`tint`, `bulge`, `metal`) and in `awake` gives its node's
renderer a `Material` of the plugin's `foil.material.json` with those values. `foil.wgsl` draws bands up the world's y
(dark and rough between bright and smooth) and moves each vertex along its normal by `Bulge` × sin(object y × 24).

| Sphere | Surface | What it shows |
|---|---|---|
| `plain` | the built-in lit material | the control: the same as in every fixture |
| `smooth` | the plugin's, `bulge` 0, `metal` 0 | the plugin's base colour and roughness on a round outline |
| `rippled` | the plugin's, `bulge` 0.06, `metal` 0.5 | the displacement: a rippled outline and shadow edge; its metalness |
| `mirrored` | the plugin's, `bulge` 0.06, scaled −1.5 in x | the displacement under a mirrored transform |

A magenta sphere is one the plugin did not reach: the scene gives each of the three the built-in material `under`. Without
the plugin the scene does not load at all (its behaviour is unknown).

## What its report must show

- `shadows`: the maps within the shadow set's thresholds; `rippled` and `mirrored` cast rippled edges.
- `geometry`: depth and normals as for graph3d. The displaced silhouettes agree; a difference along a ripple's edge
  alone is the displacement's position and is a finding.
- `colour`: the three foil spheres banded, none magenta, none missing; no shader refused in the capture's notes.

Nothing is expected to differ from Babylon beyond what graph3d's report shows: both frames draw the same WGSL.

## What it does not cover

- **Code a plugin adds to every material** (a render feature's `slots` contribution, `Material.features`). A project
  cannot reach it: the core takes such code only from a feature made by `defineRenderFeature`
  (`src/engine/render/feature/host.ts`), which `"myco"` does not export. The core's side of it is tested in
  `src/engine/render/core/frame/coreReachShaders.test.ts`.
- WebGL2: the shader has WGSL alone.

## What its tests check

`plugin3d.test.mjs`: the files are the script's; every sphere is in the frame at `scene` and `yaw15`; the plugin is found
and loaded as every host does; its shader compiles for both frames and is placed with nothing refused.
`src/engine/render/core/frame/harnessFixtures.test.ts` runs the plugin and draws the scene on the null device: the three
spheres' material rows name one registered shader with a block of values each, and all four spheres are drawn in the
geometry pass, the colour pass and the sun's maps, nothing refused.

## Not verified without a GPU

The picture itself: that the plugin's spheres and their shadows match Babylon's.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
