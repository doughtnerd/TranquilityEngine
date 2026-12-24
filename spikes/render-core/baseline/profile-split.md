| ms a frame (self) | nightcity-High | nightcity-Low | nightcity-Ultra | techdemo-High | techdemo-Low | techdemo-Ultra |
|---|---:|---:|---:|---:|---:|---:|
| engine: Babylon adapter (render/babylon) | 10.02 | 10.73 | 11.07 | 5.60 | 3.66 | 6.09 |
| Babylon | 6.02 | 8.87 | 6.40 | 5.59 | 4.04 | 6.52 |
| engine: render, renderer-neutral | 3.87 | 1.39 | 4.37 | 3.18 | 1.52 | 3.79 |
| native calls (WebGPU, DOM) | 1.92 | 1.39 | 2.17 | 2.58 | 1.41 | 2.80 |
| browser | 1.76 | 2.17 | 1.75 | 2.72 | 2.35 | 2.28 |
| plugins | 1.36 | 1.23 | 1.35 | 1.97 | 1.45 | 2.26 |
| engine: other (ECS, scripts host, physics, audio) | 1.11 | 0.92 | 1.14 | 2.60 | 1.87 | 2.86 |
| other | 0.80 | 0.89 | 0.84 | 0.77 | 0.59 | 0.87 |
| idle | 0.74 | 0.91 | 0.46 | 0.16 | 5.24 | 0.07 |
| GC | 0.23 | 0.25 | 0.19 | 0.23 | 0.12 | 0.19 |
| the sample's scripts | 0.12 | 0.11 | 0.15 | 0.12 | 0.07 | 0.12 |
| **all but idle** | 27.21 | 27.95 | 29.43 | 25.36 | 17.09 | 27.79 |

## By source file

From `profile-files.mjs`. The adapter: its 30 largest files.

| adapter file, ms a frame (self) | nightcity-High | nightcity-Low | nightcity-Ultra | techdemo-High | techdemo-Low | techdemo-Ultra |
|---|---:|---:|---:|---:|---:|---:|
| meshes.ts | 1.55 | 1.51 | 1.65 | 0.49 | 0.40 | 0.47 |
| drawStamps.ts | 0.72 | 1.70 | 0.75 | 0.64 | 0.52 | 0.74 |
| meshBatches.ts | 1.38 | 0.96 | 1.54 | 0.22 | 0.21 | 0.23 |
| virtualShadowCasters.ts | 1.62 | 0.00 | 1.94 | 0.40 | 0.00 | 0.34 |
| replayedDraws.ts | 0.33 | 1.04 | 0.41 | 0.43 | 0.34 | 0.54 |
| lighting.ts | 0.43 | 0.40 | 0.52 | 0.10 | 0.07 | 0.11 |
| planarReflections.ts | 0.24 | 0.80 | 0.28 | 0.00 | 0.00 | 0.00 |
| drawBundles.ts | 0.09 | 0.68 | 0.09 | 0.17 | 0.09 | 0.18 |
| clusteredLightCulling.ts | 0.41 | 0.27 | 0.46 | 0.02 | 0.02 | 0.02 |
| materialLibrary.ts | 0.16 | 0.13 | 0.16 | 0.26 | 0.11 | 0.27 |
| fog.ts | 0.40 | 0.02 | 0.42 | 0.07 | 0.02 | 0.08 |
| gpuPassTimer.ts | 0.14 | 0.10 | 0.14 | 0.20 | 0.08 | 0.23 |
| viewValues.ts | 0.18 | 0.22 | 0.16 | 0.12 | 0.04 | 0.13 |
| localShadows.ts | 0.00 | 0.61 | 0.01 | 0.00 | 0.20 | 0.00 |
| steadyMaterials.ts | 0.13 | 0.07 | 0.12 | 0.13 | 0.12 | 0.12 |
| queues.ts | 0.08 | 0.12 | 0.11 | 0.09 | 0.10 | 0.10 |
| BabylonRenderer.ts | 0.10 | 0.07 | 0.10 | 0.11 | 0.08 | 0.11 |
| featureSet.ts | 0.12 | 0.09 | 0.14 | 0.07 | 0.05 | 0.07 |
| distanceFieldFeed.ts | 0.15 | 0.00 | 0.15 | 0.07 | 0.00 | 0.07 |
| viewChoices.ts | 0.13 | 0.08 | 0.15 | 0.02 | 0.01 | 0.02 |
| instanceGroups.ts | 0.03 | 0.15 | 0.05 | 0.04 | 0.04 | 0.06 |
| ui.ts | 0.00 | 0.00 | 0.00 | 0.15 | 0.08 | 0.16 |
| uiControls.ts | 0.00 | 0.00 | 0.00 | 0.14 | 0.10 | 0.14 |
| shadowReadiness.ts | 0.00 | 0.34 | 0.00 | 0.00 | 0.03 | 0.00 |
| uiPainter.ts | 0.00 | 0.00 | 0.00 | 0.14 | 0.07 | 0.14 |
| scenePasses.ts | 0.02 | 0.13 | 0.03 | 0.06 | 0.01 | 0.07 |
| frameGraph.ts | 0.05 | 0.05 | 0.06 | 0.05 | 0.03 | 0.06 |
| skinnedMeshes.ts | 0.09 | 0.08 | 0.08 | 0.02 | 0.01 | 0.02 |
| manyLightsFeed.ts | 0.13 | 0.00 | 0.13 | 0.02 | 0.00 | 0.01 |
| steadyDraws.ts | 0.05 | 0.03 | 0.06 | 0.05 | 0.03 | 0.06 |
| the other 149 files | 1.29 | 1.07 | 1.37 | 1.34 | 0.82 | 1.56 |
| **total** | 10.02 | 10.73 | 11.07 | 5.60 | 3.66 | 6.09 |

Babylon: its 20 largest files.

| babylon file, ms a frame (self) | nightcity-High | nightcity-Low | nightcity-Ultra | techdemo-High | techdemo-Low | techdemo-Ultra |
|---|---:|---:|---:|---:|---:|---:|
| Materials/uniformBuffer.js | 0.42 | 0.98 | 0.47 | 0.45 | 0.43 | 0.46 |
| Meshes/mesh.pure.js | 0.36 | 0.91 | 0.37 | 0.45 | 0.39 | 0.49 |
| Engines/webgpuEngine.pure.js | 0.31 | 0.39 | 0.33 | 0.49 | 0.36 | 0.58 |
| Maths/math.vector.pure.js | 0.31 | 1.09 | 0.39 | 0.15 | 0.18 | 0.17 |
| scene.pure.js | 0.21 | 0.33 | 0.25 | 0.26 | 0.27 | 0.26 |
| Materials/effect.pure.js | 0.23 | 0.14 | 0.24 | 0.34 | 0.07 | 0.38 |
| Rendering/objectRenderer.js | 0.12 | 0.39 | 0.13 | 0.20 | 0.18 | 0.30 |
| Engines/WebGPU/webgpuCacheBindGroups.js | 0.19 | 0.09 | 0.14 | 0.36 | 0.04 | 0.36 |
| Meshes/abstractMesh.pure.js | 0.26 | 0.27 | 0.31 | 0.09 | 0.09 | 0.11 |
| Engines/WebGPU/webgpuPipelineContext.js | 0.16 | 0.19 | 0.17 | 0.18 | 0.18 | 0.23 |
| Meshes/subMesh.pure.js | 0.18 | 0.39 | 0.20 | 0.10 | 0.04 | 0.12 |
| Culling/boundingBox.js | 0.31 | 0.25 | 0.28 | 0.03 | 0.04 | 0.04 |
| Materials/materialHelper.functions.js | 0.32 | 0.12 | 0.24 | 0.08 | 0.08 | 0.10 |
| Buffers/buffer.align.pure.js | 0.12 | 0.36 | 0.12 | 0.10 | 0.07 | 0.11 |
| node.js | 0.15 | 0.36 | 0.17 | 0.05 | 0.07 | 0.06 |
| Materials/PBR/pbrBaseMaterial.pure.js | 0.16 | 0.11 | 0.18 | 0.12 | 0.12 | 0.14 |
| Materials/materialPluginManager.pure.js | 0.15 | 0.10 | 0.16 | 0.12 | 0.09 | 0.14 |
| Materials/materialDefines.js | 0.21 | 0.08 | 0.20 | 0.09 | 0.06 | 0.08 |
| Engines/WebGPU/webgpuCacheTextureView.js | 0.08 | 0.07 | 0.09 | 0.12 | 0.05 | 0.14 |
| Meshes/transformNode.pure.js | 0.10 | 0.13 | 0.11 | 0.05 | 0.06 | 0.07 |
| the other 159 files | 1.68 | 2.13 | 1.85 | 1.72 | 1.17 | 2.14 |
| **total** | 6.02 | 8.87 | 6.40 | 5.56 | 4.02 | 6.49 |

The three files that exist only to drive Babylon cheaply (`drawStamps.ts`, `replayedDraws.ts`, `drawBundles.ts`, ADR 0735 and 0737) are 1.1 ms of the adapter on Night City High and 3.4 ms on Low. Most of the rest is work any renderer has to do in some form: syncing renderers to drawables (`meshes.ts`, `meshBatches.ts`), virtual shadow casters, light culling, fog.
