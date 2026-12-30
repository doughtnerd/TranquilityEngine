# clusters3d: the reference harness's cluster fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one object kind, **cluster meshes** (ADR
0781, the engine's virtualised geometry), for core-frame task **D8b′**: one cluster mesh drawn twice under one
cascaded sun casting PCF shadows, on a plain ground that receives. Nothing else the core frame cannot draw: lit opaque
materials, no transparency, post effects, particles, sky, water, UI or navigation. Every file here but this README is
made by `node tools/render-core-frame/fixtures/clusters3d.mjs`; change the script and run it again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/clusters3d --out test-results/clusters3d-export   # builds the cluster pages
node tools/render-core-frame/run.mjs --project clusters3d   # the rest from its entry in fixtures/index.mjs
```

The `shadows` set runs on the harness's shadow tier (`project.mjs`); the cluster threshold there is the custom tier's
default, `clusterPixelError` 1 at `lodBias` 1 (`graphics.ts` `CLUSTERS_BEFORE`). Clusters draw only on WebGPU
(`clusterDraws.ts` 427).

## What is baked, and how

Nothing baked is stored here. The cluster mesh's source is `models/ridge.obj`, a 6 × 48 m bumpy strip (81 × 81
vertices, 12,800 triangles, its height a formula: `ridgeHeight`), and its import settings (`ridge.obj.meta.json`) turn
clusters on (`minTriangles` 0, no error limit) and every other build off. **`npm run export` builds the cluster pages**
from it in Node through the engine's own builder (`bakeModelFile` → `buildClusterMesh`, `src/engine/models/parse.ts`,
`src/engine/models/clusters/index.ts`) into `models/ridge.obj.mycoclusters` in the export, which is what the player
reads. Run from the raw folder (the editor without its import host, or a player on the folder) the mesh draws its
classic level and `meshClusters.ts` warns. The build gives 9 levels and 22 pages (10 of level 0), 287 clusters.

## The scene

The camera stands as basic3d's: 2.5 m up at z −8, looking along +Z, 12° down; +X is the screen's right (left-handed:
instances3d.mjs `viewAt`). The sun is
basic3d's, casting; an ambient light of 0.3; no image-based light (an `Environment` with no map and intensity 0, as
basic3d).

| Object | What it tests |
|---|---|
| `floor` | a 60 × 100 m plane that receives and casts nothing |
| `ridge-near` | the cluster mesh from 4 m behind the camera to 40 m out, on the screen's right (x 1.4): level 0 near, level 1 beyond about 30 m, level-0 clusters from several pages; its first metres lie below the frame's bottom edge, so part of its cut is culled |
| `ridge-far` | a second instance of the same mesh, turned round, from 28 m to 76 m out on the left (x −6): levels 1 and 2 only |

The scene has no LOD group, and that is the case it guards: a cluster mesh needs none, since the renderer that draws it
through clusters starts the visibility service itself (`src/engine/render/visibility/service.ts`
`requireVisibilityService`).

At both stations (`scene`, `yaw15`), every page resident, the cut is (`node tools/render-core-frame/fixtures/clusters3d.mjs --cut` prints it): `ridge-near` 116 or 118 clusters of level 0 from 8 pages and 10 of level 1, 16 to 18 culled; `ridge-far` 47 of level 1 and 9 of level 2.

## What its test checks

`clusters3d.test.mjs`: the files are the script's and the folder is under a megabyte; the strip's far end and middle
and `ridge-far` are in the frame at `scene` and `yaw15` and `ridge-near`'s start is out of it; the project loads as
`npm run export` reads it (`readProject`, `resolveScene`) with nothing but the camera, the sun and the ambient light,
the environment, lit opaque meshes and no `LODGroup`; every condition for Babylon's cluster path that Node can
check (no `LODGroup` anywhere in the resolved scene, `Graphics.clusters` is on, the harness's tiers read a
positive `clusterPixelError` and `clusterMemory`, the ridges receive decals with lit opaque materials and no lightmap,
and the export's bake makes a `.mycoclusters` whose baked model carries `lods.clusters`); the ridge built as the export builds it has at least 3 levels and 4 level-0
pages; and the cut each station draws, by the cluster pass's rule (`render/clusters/kernels/clusters.ts` 41-73: a
cluster whose own error projects under the threshold, or a level-0 one, while its group's does not; the error in
pixels as `kernels/shared.ts` `errorPixels`, `error × s × (height × sy / 2) / max(distance − radius × s, near)`, the
threshold `(1 / lodBias) × clusterPixelError`, `clusterDraws.ts` 701-702), holds the levels and pages above.

## Not verified without a GPU

That Babylon takes the cluster path at all: WebGPU with compute and `indirect-first-instance`
(`clusterDraws.ts` `clustersUnsupported`), the culling's shaders compiling, and room in the pool; `Graphics.frameStats`
then reads `clusterInstances` 2 and `clusterTriangles` above 0.
The cut assumes every page resident: the renderer streams pages by need (`render/clusters/streaming.ts`), so the
first frames draw coarser clusters until the wanted pages land, and the harness must warm until streaming is idle. The
shadow views choose their own cut (an error of one shadow texel, `clusterShadows.ts`), which the test does not compute.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
