# clustershadows3d: the reference harness's cluster shadows fixture

A project for the reference harness (`tools/render-core-frame/`; CM3 task D8b4, rulings R133 and R137): one cluster
mesh (ADR 0781), a finely tessellated ball, drawn three times under one cascaded sun that casts, on a plain ground.
Every file here but this README is made by `node tools/render-core-frame/fixtures/clustershadows3d.mjs`; change the
script and run it again, never the files. `node --test tools/render-core-frame/` checks that the files are the
script's, that the layout holds (one ball is out of every station's frame and its shadow is in it), and that the
export's cluster mesh has several levels.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/clustershadows3d --out test-results/clustershadows3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project clustershadows3d --warm 300   # the rest from its entry in fixtures/index.mjs
```

The export builds `models/ball.gltf.mycoclusters`. The entry has no kind (`kinds/`), so the harness does not wait for
the cluster pages by the frame's counters as it does for clusters3d: `--warm 300` gives them the frames to land, and
gives a cascade the frames to be drawn again as the pages its shadow wanted arrive (below).

## The scene

The camera, the sun, the ambient light and the empty environment are instances3d's. The model (`models/ball.gltf`) is
a ball 1 m across of 3,968 triangles, plain and opaque. Its import settings turn clusters on for a mesh of any size.

| Ball | Where | What it tests |
|---|---|---|
| `ball-seen` | in view, scale 1.5 | a cluster mesh that casts by its clusters |
| `ball-mirrored` | in view, scale −1.4 × 1.4 × 1.4, yaw 30° | a mirrored shadow bin: its casters are culled by the other winding |
| `ball-unseen` | 8 m up, above the frame at every station; its shadow in view | no camera's cut refines it: its shadow's does |

## What a report should show

- **The shadow sets agree on all three shadows.** On both renderers a cascade is a view of the clusters' own cull with
  an error of one shadow texel (Babylon: `render/babylon/clusterShadows.ts`; the core: `clusters/shadow.rs`), so each
  shadow's edge is the fine levels'. The cascades' depth differs by the few levels clusters3d's shadow sets do.
- **`ball-unseen`'s shadow is round.** No camera sees the ball, so no camera's cut asks for its fine pages: the shadow
  view's cut asks for them (its marks are the frame's marks), and the cascade, which is kept between frames, is drawn
  again as they arrive until a draw of it wanted nothing that was absent (ruling R137). A core that kept the first
  draw shows an edge of a few straight runs under `ball-unseen` alone (the coarsest level's silhouette), which the
  shadows set and the colour set both show as a ring of differences round that shadow; a core that cast it by a plain
  stand-in mesh shows the same ring round all three.
- **`ball-mirrored` casts.** A mirrored instance's bin is drawn with the other winding; one drawn with the plain
  winding is culled whole in a cascade that culls a face, and the ball stands on a lit floor.
- **The clusters' shadow counters** (ruling R141; in the core's `counters:` line of each station): `clusterShadowInstances`,
  the cluster instances drawn into cascades as last read back, is above 0 in a frame that drew a cascade, and
  `clusterShadowLayers`, the cascade layers the clusters drew into, is the number of cascades drawn in that frame; both
  are 0 in a frame whose cascades are all kept, and in the colour set (no shadows). So a 0 there is not by itself a
  fault, and the harness waits for neither: the pictures above are what a run shows.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
