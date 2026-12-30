# clustertangents3d: the reference harness's cluster tangents fixture

A project for the reference harness (`tools/render-core-frame/`; the vertex seam, CM3 wave 3, K18): one cluster mesh
(ADR 0781) whose model carries a tangent stream and a tangent-space normal map, drawn plain, stretched and mirrored,
under one cascaded sun that casts, on a plain ground. Every file here but this README is made by
`node tools/render-core-frame/fixtures/clustertangents3d.mjs`; change the script and run it again, never the files.
`node --test tools/render-core-frame/` checks that the files are the script's, that the layout holds, that the stored
tangent frame is the one described below, and that the export's cluster mesh keeps the tangent stream.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/clustertangents3d --out test-results/clustertangents3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project clustertangents3d --warm 300   # the rest from its entry in fixtures/index.mjs
```

The export builds `models/bumped.gltf.mycoclusters`. The entry has no kind (`kinds/`), so the harness does not wait
for the cluster pages by the frame's counters as it does for clusters3d: `--warm 300` gives them the frames to land
(the mesh is one small ball). A kind of its own, with clusters3d's idle rule and its `frame.clusterTriangles > 0`,
would make that a check; it needs a line in `fixtures/index.mjs` and one in `kinds/kinds.test.mjs`.

## The scene

The camera, the sun, the ambient light and the empty environment are instances3d's. The model (`models/bumped.gltf`)
is vertexcolour3d's ball, 1 m across, with a normal map of domes repeated 4 × 2 and no colours. Its import settings
turn clusters on for a mesh of any size and keep its streams.

**Its tangent frame is turned.** The stored tangent is not the direction u grows in: it is a quarter turn about the
normal from it (the UV frame's bitangent, the sign kept). A model file may store any frame, and a normal map is read in
the frame stored. A renderer that reads the map in a frame made from the UVs' derivatives instead lights every dome
from a quarter turn away.

| Ball | Transform | What it tests |
|---|---|---|
| `bumped-plain` | scale 1.5, yaw 30° | the cluster mesh alone |
| `bumped-stretched` | scale 1 × 1.7 × 1.2, yaw −40°, pitch 20° | a scale of its own on each axis, tipped |
| `bumped-mirrored` | scale −1.3 × 1.3 × 1.3, yaw 30° | a mirrored bin: the winding and the tangent frame turned round |

## What a report should show

- **Clusters drew**, on both renderers: `frame.clusterTriangles` and `frame.clusters` above 0 and
  `frame.clusterInstances` 3 in the run's counters. A run in which the balls drew as plain meshes says nothing of K18.
- **The domes agree, on all three balls.** Babylon's cluster pull reads the stored tangent
  (`render/clusters/vertexPull.ts`); the core's does since the vertex seam (`clusters_pull.wgsl`, `STREAM_TANGENT`).
  The colour and geometry sets differ by the few levels clusters3d's do. A core that reads the map in the
  derivatives' frame differs by tens of levels over every dome of every ball (each lit from a quarter turn away), in
  the colour set and in the geometry set's normals.
- **The mirrored ball.** Its domes stand out and are lit from the sun's side as the plain ball's are. A frame whose
  handedness is not turned with the instance shows them pressed in on that ball alone.
- **The shadow sets** are a ball's silhouettes: a cluster mesh casts into the cascades by its clusters on both
  renderers (the core since task D8b4; clusters3d's kind says so), and a normal map moves no shadow.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
