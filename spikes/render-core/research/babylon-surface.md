# What Babylon does for Myco today (inventory for the wgpu render core)

Repo `scripting-gaps-a49e1a`, 2026-12-23. Read-only inventory. Every count comes from `git grep` or `find | xargs cat | wc -l` over `src/`. "(est.)" = estimate; "[U]" = not checked.

**Verified sizes.** 472 files under `src/` mention `@babylonjs` (21 of them only in comments). 451 files have a real import, in 3,143 import lines, naming 197 distinct module paths (not 165). Of the 451, 243 are source and 208 are tests. `src/engine/render/babylon/` is 75,963 lines without tests (89,190 with); `src/engine/render/` is 153,242 lines without tests. Packages: `@babylonjs/core` and `@babylonjs/gui` 9.32.0 (`package.json:75-76`), no `@babylonjs/loaders`.

## 1. Babylon modules in use, by subsystem

Counts: distinct module paths / files with a real import (source + test) / source files by folder.

| Group | Modules | Src files | Test files | Main modules (import lines) | Folders |
|---|---|---|---|---|---|
| Device, engine, textures, buffers | 54 | 187 | 189 | `Engines/nullEngine` 188, `constants` 94, `abstractEngine` 88, `Textures/baseTexture` 74, `rawTexture` 66, `texture` 64, `Materials/effect` 46, `uniformBuffer` 43, `internalTexture`, `Buffers/buffer`, `webgpuEngine` (`createEngine.ts:10`) | render/babylon 187 |
| Scene, meshes, misc | 42 | 186 | 180 | `scene` 355, `Meshes/mesh` 102, `abstractMesh` 101, `subMesh` 50, `Builders/boxBuilder`, `instancedMesh`, `thinInstanceMesh`, `Misc/observable`, Bones, Morph, Culling, Layers, Gizmos | render/babylon 186 |
| Materials | 13 | 99 | 113 | `PBR/pbrMaterial` 157, `material` 85, `materialDefines` 45, `standardMaterial` 27, `multiMaterial`, `shaderMaterial` 17, `materialPluginManager`/`materialPluginBase` (the engine's `mycoMaterialPlugin.ts`) | render/babylon 99 |
| Shaders and shader store | 10 | 73 | 28 | `Materials/shaderLanguage` 78, `Engines/shaderStore` 41, `Shaders/` and `ShadersWGSL/` includes (`postprocess.vertex`, SSR2, `rgbdEncode`) | render/babylon 73 |
| Lights and shadows | 13 | 19 | 33 | `pointLight` 22, `directionalLight` 17, `shadowGenerator` 17, `spotLight` 13, `cascadedShadowGenerator` 8, `hemisphericLight` | render/babylon 19 |
| Frame graph, object renderer | 32 | 45 | 31 | `FrameGraph/frameGraph` 57, `frameGraphTypes` 35, `frameGraphTask` 30, `objectRendererTask` 16, `Rendering/objectRenderer` 14, `geometryRendererTask` 10, `utilityLayerRenderer` 8, `clearTextureTask`, `shadowGeneratorTask`, `cullObjectsTask`, `customPostProcessTask` | render/babylon 45 |
| Post-process, effect renderer | 4 | 22 | 2 | `Materials/effectRenderer` 22, `PostProcesses/*`, `imageProcessing` | render/babylon 22 |
| Cameras | 3 | 86 | 88 | `targetCamera` 123, `camera` 56, `freeCamera` 36 | render/babylon 86 |
| Math | 8 | 92 | 111 | `math.vector` 192, `math.color` 63, `math.plane`, `math.viewport` | render/babylon 92 |
| GUI (`@babylonjs/gui`) | 11 | 9 | 3 | `AdvancedDynamicTexture`, `TextBlock`, controls: `ui.ts`, `uiCanvasControl`, `uiControls`, `uiDrawnControl`, `uiPainter`, `uiTextBlock`, `uiTextureUpload`, `uiWorldCanvas`, `uiWorldCanvasMips` | render/babylon 9 |
| Audio (`AudioV2`) | 7 | 2 | 0 | `audioEngineV2`, `staticSound`, `streamingSound`, `audioBus`, `webAudioEngine` | plugins/audio/runtime 2 (`babylonLive.ts`, `babylonVoice.ts`) |
| Loaders | 0 | 0 | 0 | none: model loading is three.js (`engine/models/`); `SceneLoader` hits in render are names, not imports | n/a |

Group totals add up to more than 451 because files import across groups. Commands: `git grep -nE "(from |import\(|^\s*import )['\"]@babylonjs/[^'\"]+['\"]" -- src`, reduced to unique (file, module) pairs (3,020), then bucketed by module path with an awk script in the scratchpad. Group boundaries are mine. `NodeMaterial` is never used; `ShaderMaterial` is built in 2 places (`new ShaderMaterial`); `new PBRMaterial` in 10 files (13 hits).

Usage counts in `src/engine/render` and `src/plugins` (non-test): `FrameGraph` 884 hits / 37 files; `new Effect`/`EffectWrapper`/`EffectRenderer` 122 / 22; `ShadowGenerator` 104 / 16; `thinInstance` 98 / 17; `ShadersStore[`/`IncludesShadersStore` 69 / 23; `RenderTargetTexture` 70 / 34; material plugins 45 / 20; picking and `Ray` 30 / 8; `AdvancedDynamicTexture` 22 / 6; `isWebGPU` branches 72 / 53 files.

## 2. Who depends on Babylon outside `src/engine/render/babylon/`

Of the 451 importing files, 307 are in `render/babylon/` (261 source, 66 tests among them, by folder rule). The rest:

| Group | Files | Uses Babylon for |
|---|---|---|
| Tests in `src/engine/tests/` | 143 | NullEngine, `Scene`, materials, to drive the Babylon backend through its modules (section 7) |
| `plugins/audio/runtime` source | 2 (`babylonLive.ts`, `babylonVoice.ts`) | `AudioEngineV2`, static/streaming sounds, buses |
| `plugins/audio/runtime` tests and mocks | 17 (`babylonBackend*.test.ts`, `testing/babylonMocks.ts`) | the same, mocked |
| Others | `src/myco.test.ts`, `src/engine/scene/partition/imports.test.ts` | a guard test and the public-API test |
| Editor (`src/editor`, `src/studio`) | 0 | none directly. `src/editor/prefetch.ts:18-20` and `ui/localisation/localisationActions.ts:145` import `render/babylon/*` modules |
| Plugin render features | 0 direct imports of `@babylonjs`, but 18 plugin files import `render/babylon/*` (3,353 lines) | see section 3 |

Command: `git grep -lE "@babylonjs" -- src` filtered by path. Previews, thumbnails, gizmos and picking all live inside `render/babylon/` (`previews/` 2,012 lines, `editorViewport.ts`, `editorGizmo.ts`, `editorGuides.ts`, `editorIcons.ts`), so they count under the 307.

## 3. The seam as it stands

| Interface | File | Members in brief | Held by |
|---|---|---|---|
| `RenderSurface` | `render/RenderSurface.ts:201` | `canvas`, `pixelGrid`, `started`, `sync(world)`, `render(world)`, `release`, `releaseWorld`, `dispose`, `preloadTextures`, `textureSize`, `warmUp`, `loadReadiness`, `activationReadiness`, `settingsReadiness`, `diagnostics()`, `editorViewport()` | the World (`WorldSurface extends RenderSurface`, `:268`), Engine boot; made by `createRenderSurface.ts` (13 lines), which names `BabylonSurface` |
| `RenderDiagnostics`, `RenderStats` | `RenderSurface.ts:41,131` | about 40 GPU counters, `drawn[]`, camera list, per-feature diagnostics | tests, play-mode Stats |
| Frame plan | `render/framePlan.ts` (151 lines) | `planFrame(FrameInput) -> PlannedView[]`: cameras, rects, targets, post | `BabylonRenderer`, `frameGraph.ts` |
| Pass plan | `render/passPlan.ts` (598) | `planCameraPasses`, `PassKind` (36 pass kinds), `CameraPassPlan`, `FeatureRequest` | `babylon/framePasses.ts`, `frameGraph.ts` |
| Render feature spec and registry | `render/renderFeatures.ts` (125) | `RenderFeatureSpec` (name, phase, types, lazy, needed, warms, after), `SYNC_PHASES` (6), `byPhase`, `_registerRenderFeature` | plugins via `runtimeContext.ts:180`; 14 plugin registrations |
| **Feature host and hooks** | `render/babylon/feature.ts` (432) | `BabylonFeature`: `sync`, `release`, `warm`, `state`, `diagnostics`, `describe`, `drawn`, `casters`, `loaded`, `uiCore`, `fit`, `fitView`, `prepareViews`, `beforeFrame`, `settled`. `BabylonFeatureHost` (`:245`): `scene`, `lighting`, `materials`, `materials2D`, `probes`, `quads`, `decals`, `dynamicMeshes`, `policy()`, `pixelGrid()`, `setScreenLayer`, `warm`, `exposure()` | `BabylonRenderer`; 14 plugin features |
| Quad-batch host | `render/quadBatches.ts` (112) | `QuadBatchHost`: `createBatch`, `textureSize`, `onCameraRender`, `ySorted`; `QuadBatch` | tilemaps, lines, decals, skinned sprites, light volumes |
| Editor viewport | `render/editorViewport.ts` (631) | `EditorViewport` (state setters, picking, `rayAt`, `screenBounds`, `bakeReflectionProbe`, `castRaysDown`, debug-view availability); `ViewportAdapter` (backend side); `ViewportHandle` (engine side) | editor |
| Preview routing | `render/previewRouting.ts`, `previewTypes.ts` | thumbnail, material and effect preview APIs; dynamic imports of `./babylon/previews/*` | editor |
| `partitionPorts` | `render/partitionPorts.ts` (73) | **Not a backend port.** Engine-side wiring: main-camera source, static-block rows, tier budgets, HLOD view | `boot/Engine.ts` |
| Render policy, skinned draws, UI draw contract | `renderPolicy.ts`, `skinning/skinnedDraws.ts`, `ui/draw/contract.ts` | generic ports with a backend half in `babylon/` | |

**Leaks.** Engine code outside `render/babylon/` and the plugins names no Babylon type (0 imports; only comments, `createRenderSurface.ts:7`, `previewRouting.ts`, `prefetch.ts`). The seam is clean at the `RenderSurface` level and leaks at the plugin-feature level:
1. **`BabylonFeatureHost.scene: Scene`** (`feature.ts:246`) is handed to plugin features, which build Babylon-backed drawers from it: `skyFeature.ts:18` (`new BabylonSky(host.scene…)`), `terrainFeature.ts:46-48` (`host.scene.activeCamera`), `particlesFeature.ts:33`, `meshesFeature.ts:10`, `spritesFeature.ts:9`, `uiFeature.ts:13`, `waterFeature.ts:14`, `probeVolumeFeature.ts:7`, `skinning/renderFeature.ts:289`. 11 of 14 plugin features do this.
2. **Hook signatures carry Babylon types**: `BabylonFeature.casters(out: Sink<AbstractMesh>)`, `fit(camera: TargetCamera)`, `ViewDrawing.owns(mesh: AbstractMesh)` (`feature.ts:64-66,203,212`); `FeatureView.camera: TargetCamera` (`:51`). `skinning/renderFeature.ts:31-33` re-derives `AbstractMesh` from those signatures.
3. **Plugin features are Babylon-shaped modules**: 18 plugin files (3,353 lines: `decalRenderer` 793, `tilemapRenderer` 527, `skinning/sync` 480, `linesRenderer` 397, `terrainRenderer` 354…) import `render/babylon/feature`, `warmUp`, `skinnedMeshes`, `terrain/*`, `sky/BabylonSky` and so on. Moving to a new core means rewriting these against a new host.
4. Smaller: shader text carries Babylon conventions outside the backend (`render/manyLights/lightEval.ts:44` `BABYLON_EPSILON`, `shaderGraph/shaderAsset.ts:55` `mycoBabylonTangentFrame`, `vsm/pageDraws.ts:49` `vsmBabylonPath`, `lights/virtualShadowRules.ts:57` `babylonPageDraws`). Doc comments name Babylon in 604 lines outside `render/babylon/`.

Commands: `git grep` for `@babylonjs` and `babylon/` imports outside the folder; `git grep -nE "host\.scene"` in `src/plugins`.

## 4. Already the engine's own GPU code, passing through Babylon

Lines are non-test, from `find <dir> -name "*.ts" ! -name "*.test.ts" | xargs cat | wc -l`. Raw-WebGPU files are those naming `GPUDevice|GPUBuffer|GPUTexture|createComputePipeline`.

| Subsystem | Lines (engine side / Babylon-side glue) | Takes from Babylon |
|---|---|---|
| `gpuKernels` (kernel executor, WGSL and WebGL2) | 1,962 | nothing: raw `GPUDevice`, "no Babylon types" (`gpuKernels/index.ts:4`) |
| `vsm` (virtual shadow maps) | 7,916 / `virtualShadowTask` 832, `Casters` 935, `Material` 298, `PageDraws` 202, `Clusters` 186 | `engine._device`, `_renderEncoder`, `_uploadEncoder`, `_endCurrentRenderPass`, `wrapWebGPUTexture`, a texture's `_hardwareTexture.view` (`virtualShadowTask.ts:40-42,263,279`) |
| `gi` (dynamic GI) | 6,235 / `giTask` 421, `giWorldTask` 330, `giMaterialFeed` 451, `giDebugView` 263 | `_device`, `_renderEncoder`, frame-graph textures' `_hardwareTexture.underlyingResource` (`giTask.ts:22,376`) |
| `manyLights` | 6,624 / `manyLightsTask` 696, `manyLightsMaterial` 458, `manyLightsFeed` 227 | same internals (`manyLightsTask.ts:26-27,568`) |
| `distanceField` | 4,290 / `distanceFieldTask` 204, `distanceFieldFeed` 619 | frame graph task and device |
| `clusters` (Nanite-style) | 4,367 / `clusterDraws` 1,085, `clusterShadows` 972, `clusterDebugView` 113 | `_device`, `_bufferManager`, encoders, draw wrappers (`clusterDraws.ts:57,132-137`) |
| `crowds` | 1,776 / `crowdDraws` 821 | vertex-pulling material and draws; no raw device in the engine folder |
| `particles` GPU kernels | 5,248 (all particles) / `gpuParticles` 1,023 | device and render pass (`gpuParticles.ts`) |
| `skinning` | 1,336 / `skinnedMeshes` 356, `skinMaterial` 1,064 | updatable vertex buffer, material |
| `visibility` (CPU and wasm culling, 0739/0740) | 5,045 | little: draw lists feed Babylon thin instances (`meshBatches` 1,255, `drawStamps` 535, `steadyDraws` 338, `replayedDraws` 387) |
| Other raw-GPU consumers | `gpuPassTimer` 263, `cascadeCopy` 176, `cookieCopy` 229, `drawBundles` 263, `gpuDraws` 257 | `_device`, encoders |

Totals: 14,134 lines in 38 files name raw WebGPU types. 116 uses of `_device`, 80 of `underlyingResource`, 59 of `_hardwareTexture`, 11 of `_bufferManager`, 2 of `_currentRenderPass` in `render/babylon`. These are Babylon internals the engine reaches into, and each Babylon upgrade has to be re-checked against them. Roughly 33k lines of kernel code in these folders are Babylon-free, but the 8,000 or so lines of "task" glue that feed them are Babylon-bound (est.).

## 5. Babylon's work the new core must replace

"Engine-side change" = lines in the engine that would be rewritten or removed. S under 500, M under 3,000, L more (est., from the sizes of the files that touch the feature).

| Feature | What Babylon does today | Engine-side change |
|---|---|---|
| Device, canvas, swap chain | `WebGPUEngine` (`createEngine.ts`), caps, `_mycoMainTarget` patch | S |
| Scene graph, transforms, bounding, per-mesh culling | `Scene`, `Mesh`, `AbstractMesh`, `TransformNode`; the ECS render scene (0738) already owns state | M |
| Meshes, thin instances, instance draws | `Mesh`, `InstancedMesh`, `thinInstance*`, `Geometry`, `VertexBuffer` (`meshes.ts` 1,635, `meshBatches` 1,255) | L |
| PBR, standard materials, defines, variants | `PBRMaterial` + `pbrInjection` 511, `pbrLayers`, `enginePbr`, material plugins (`mycoMaterialPlugin`); 13 `new PBRMaterial` | L (materials) |
| Material library, copies, overrides | `materialLibrary` 467, `materialClone`, `materialOverrides` 346, `materialResolution.ts` 485 | M |
| Shader compile, includes, `ShadersStore` | `Effect`, shader processor (patched), include store (69 `ShadersStore` hits) | M |
| Shader graph, KSL | `graphMaterial` 996 over `ShaderMaterial`/plugins | M |
| Lights (point, spot, directional, hemi), clustered lights | `Light` classes, `lighting.ts` 1,318, `ClusteredLightContainer` | L |
| Shadow maps, cascades | `ShadowGenerator`, `CascadedShadowGenerator`, `localShadows` 879, `cascadeCache`, `shadowPasses` | L |
| Frame graph | `FrameGraph` and tasks (884 hits; `frameGraph.ts` 952, `framePasses`, `scenePasses` 478, `geometryPasses` 364) | L |
| Post chain: bloom, tone map, TAA, upscaler, SSR, SSAO, DoF, motion blur, Panini, flares, exposure, fog | Babylon `PostProcess`/`EffectRenderer` + engine WGSL (`postChain` 367, `upscaler*` 1,254, `volumetricFog` 1,042, `froxelPasses` 880, `heightFog` 709, `lensFlarePass` 591) | L |
| Geometry/prepass buffers (velocity, normals, depth) | `GeometryRendererTask`, prepass defines (patched) | M |
| Cameras, jitter, view rects | `TargetCamera` 123 imports; `cameraRig`, `cameraView`, `taaJitter` | M |
| Reflection probes, probe volumes, planar reflections, IBL | `ReflectionProbe`/`RenderTargetTexture` + engine code (`probes` 595, `probeVolumes` 456, `planarReflections` 1,297) | L |
| Decals, DBuffer | engine (`decals` 840, `decalBuffer` 449) on Babylon materials; plugin `decalRenderer` 793 | M |
| Particles | CPU path `particles.ts` 399 + GPU path `gpuParticles` 1,023 | M |
| Sprites, tilemaps, 2D lights, quad batches | `quadBatches` 424, `layeredQuads` 356, `lights2D*` 1,400 | M |
| Terrain, water, sky, clouds | `terrain/` 1,770, `water` 843, `sky/` 1,233 | M each; L together |
| Skinning and crowds | `skinnedMeshes`, `skinMaterial`, `crowdDraws` (vertex pull) | M |
| Hair, eye, skin, subsurface, glass, refraction | material plugins and shaders (`hairMaterial` 574, `eyeMaterial` 411, `subsurface*`) | L together |
| UI (screen and world) | `@babylonjs/gui` + 2D canvas textures (`ui.ts` 745, `uiPainter` 670, `uiDrawnControl`…, about 3,500 lines) | L |
| Picking, outlines, gizmos, grid, icons (editor) | `Ray`, `scene.pick`, `UtilityLayerRenderer`, `editor*` 2,200 | M |
| Previews and thumbnails | second `Engine`, `previews/` 2,012 | M |
| Texture load, mips, KTX/DDS/HDR, env filtering | `Texture`, `HDRCubeTexture`, `textureTransform`, `cutoutTextures`, `rgbdEncode` | M |
| Warm-up, pipeline readiness, async compile | `warmUp` 816, `pipelineReadiness` 565, `asyncPipelines`, `drawStamps` | M |
| Diagnostics, GPU timers | `gpuPassTimer`, `drawCounter` | S |
| Audio | `AudioEngineV2`; not render, 2 source files | S, separable |

## 6. The patch: `patches/@babylonjs+core+9.32.0.patch`

1,426 lines, 67 hunks, 17 files, applied by `patch-package` on `postinstall` (`package.json:65`).

| File | Change | Workaround for Babylon? |
|---|---|---|
| `Engines/AbstractEngine/abstractEngine.renderPass.pure.js`, `abstractEngine.pure.js` | reuse released render-pass ids (ADR 0716) | Yes: ids only grew; per-submesh arrays grew each rebuild |
| `Engines/Processors/shaderProcessor.js` | shader processing split into stages with a cross-engine cache of processed code (ADR 0698) | Yes (speed) |
| `Materials/effect.functions.js` | same cache, plus include memoisation | Yes (speed) |
| `Engines/WebGPU/webgpuPipelineContext.js` | shared "view values" uniform block per pass (ADR 0737) | Mostly a missing feature; a new core does this natively |
| `Engines/WebGPU/webgpuShaderProcessingContext.js`, `webgpuShaderProcessor.js` | collect and sort view uniforms, fall back to storage near limits | same |
| `Engines/WebGPU/webgpuShaderProcessorsWGSL.pure.js` | shared shadow samplers across lights (ADR 0713), view block in WGSL | Yes: one sampler per light hit binding limits |
| `Engines/webgpuEngine.pure.js` | storage usage for view buffer; `_mycoMainTarget` main-target texture (ADR 0821 gap 17) | Yes / feature |
| `FrameGraph/Tasks/Rendering/geometryRendererTask.js` | clear MaxViewZ to far plane (ADR 0075) | Yes: bug |
| `Materials/Textures/texture.pure.js` | do not mark materials on a texture's first matrix (ADR 0698 §3) | Yes (speed) |
| `Materials/material.pure.js`, `Scene` (`scene.pure.js`) | indexed dirty-marking of materials by pass (ADR 0698 §3) | Yes (speed) |
| `Materials/materialHelper.functions.js` | instance previous-matrix attributes for velocity (ADR 0685); camera projection is view data, not a variant (ADR 0816) | Yes: bug and design |
| `Materials/materialPluginManager.pure.js` | plugin code asked once per stage; inject cache (ADR 0821) | Yes (speed) |
| `Meshes/geometry.js` | `_notifyDataUpdate`, in-place vertex buffer update (ADR 0713) | Yes |
| `Misc/observable.pure.js` | batch observer removal | Yes (speed: 0.5 s per warm-up batch) |

Every hunk is a performance or limit workaround, or a missing feature. None is a feature the engine would want to keep from Babylon. Command: `grep "^diff --git"` and a read of each hunk's "Myco patch" comment.

## 7. Tests

| Check | Count | Command |
|---|---|---|
| Test files in `src/` | 1,915 | `git ls-files 'src/**/*.test.ts' \| wc -l` |
| Construct a `NullEngine` | 177 (121 in `src/engine/tests`, 55 in `render/babylon`, 1 in `plugins/animation`) | `git grep -lE NullEngine -- 'src/**/*.test.ts'` |
| Construct `new Scene(` | 157 | likewise |
| Name `WebGPUEngine` | 2 | likewise |
| Import `@babylonjs` | 223 (208 by real import) | likewise |
| Use `createEngine`, `BabylonRenderer` or `BabylonSurface` | 21 | likewise |
| Playwright specs naming babylon or NullEngine | 10 files in `tests/` | `git grep -lE "NullEngine\|babylon" -- tests` |

A replacement needs: (a) a **headless device** (NullEngine's role: a `GPUDevice` stand-in, or a native wgpu null/software adapter) so 177 tests that draw nothing but check which draws, materials and counters the surface made still run; (b) a **test-visible record of draws** reached through the `RenderSurface.diagnostics()` interface rather than Babylon scene walks, since most of those tests read `scene.meshes`, material properties or `getEngine()`; (c) the same for ~19 audio-backend tests (separate). Most of the 177 will be rewritten, not ported (est.).

## 8. Browser-only APIs on the render path (for a native, no-webview host)

Scope: non-test files under `src/engine/render`, `src/engine/ui`, `src/engine/scene`, `src/engine/core`, `src/engine/models` and `src/plugins/*/runtime` (audio excluded). Command pattern: `git grep -lE "<api>" -- <scope>`. Editor, studio and plugin editor folders use many more (canvas 2D, ResizeObserver, `fetch`, 300+ `clientWidth` hits) but are not render path and are left out. "Frame" = touched per frame when content changes; "load" = at asset or setup time (judgement from reading file names, [U] where not opened).

| API | Files | Where | Used for | Path |
|---|---|---|---|---|
| Canvas 2D `getContext("2d")` | 12 | `render/babylon/{uiText,uiTextureUpload,uiDrawnControl,cookieAtlas,terrain/terrainDrawing}`, `previews/{MaterialPreview,ThumbnailRenderer}`, `render/gi/textureMeans`, `render/textures/coverageBuilder`, `ui/{canvasContext,components,host/hostElement}` | UI text and shapes drawn to textures, light-cookie atlas, terrain splat images, texture means, thumbnails | UI text and controls redraw when dirty (frame); the rest load |
| `fillText`, `drawImage`, `strokeText`, `putImageData` | 12 | `uiCanvasControl`, `uiControls`, `uiDrawnControl`, `uiTextBlock`, `cookieAtlas`, `terrainDrawing`, `ui/canvasContext`, `ui/draw/contract` | text and vector UI raster | frame (UI dirty) |
| Text measurement `measureText` | 6 | `render/babylon/{uiFeature,uiText,uiTextBlock}`, `ui/{coreText,coreScroll}`, `ui/draw/contract` | line breaking, layout, caret | frame (layout) |
| Fonts `document.fonts`, `FontFace`, `ctx.font` | 4 | `render/babylon/{uiText,uiTextBlock,uiCanvasControl}`, `ui/fonts.ts` | load and apply UI fonts | load; per-frame measure uses them |
| `OffscreenCanvas` | 6 | `cookieAtlas`, `terrainDrawing`, `uiText`, `gi/textureMeans`, `textures/coverageBuilder`, one test support | off-screen raster and decode | load |
| `createImageBitmap` / `ImageBitmap` | 7 / 7 | `cookieAtlas`, `cutoutTextures`, `terrainDrawing`, `uiWorldCanvasMips`, `gi/textureMeans`, `coverageBuilder` | image decode (PNG/JPEG/WebP) to pixels | load; `uiWorldCanvasMips` per UI change |
| `HTMLImageElement` / `new Image` | 2 | `modelMaterials.ts`, `uiPainter.ts` | model textures; UI image controls | load |
| `HTMLVideoElement` | 2 | `ui/components.ts`, `ui/media.ts` | UI video | frame (playing) |
| `copyExternalImageToTexture` | 1 | `render/babylon/uiTextureUpload.ts` | upload a canvas into a WebGPU texture | frame (UI dirty) |
| `getImageData`, `toDataURL`, `toBlob` | 9 | `cookieAtlas`, `ThumbnailRenderer`, `terrainDrawing`, `uiDrawnControl`, `uiTextureUpload`, `filterPixels`, `gi/textureMeans`, `coverageBuilder` | pixel readback from canvases | load (thumbnails) / UI |
| `document.createElement` | 11 | `BabylonSurface`, `uiText`, `cookieAtlas`, previews, `previewRouting`, `autoQuality`, `ui/domTextEntry`, `ui/media` | helper canvases; IME and text entry elements | load; UI text entry per use |
| `Blob`, `URL.createObjectURL` | 8 | `core/png`, `cookieAtlas`, `modelMaterials`, `studioEnvironment`, `terrainDrawing`, `gi/textureMeans`, `shaderCodeStore`, `partition/cellFile` | in-memory images and code | load |
| `devicePixelRatio` | 3 | `RenderSurface.ts:195`, `autoQuality`, `fakeViewport` | pixel ratio of the surface | setup, resize |
| `clientWidth`, `clientHeight`, `getBoundingClientRect` | 19 | `RenderSurface`, `BabylonRenderer`, `BabylonSurface`, `canvasCssSize`, `camera.ts`, `renderPolicy`, `editorContext`, `previewStage`, `ui/{components,corePlacement,corePointer}` | canvas CSS size and pointer mapping | frame (cached by `CanvasCssSize`) |
| `ResizeObserver` | 3 | `BabylonSurface`, `canvasCssSize`, `previewStage` | resize | event |
| DOM events `addEventListener` | 8 | `core/worldLifecycle`, `ui/{events,domTextEntry,media,preferences}`, `previewStage`, `coverageBuilder`, `models/lod/workerGenerator` | input and lifecycle | event |
| `requestAnimationFrame` | 2 | `previewStage`, `ThumbnailRenderer` | preview loops (the main loop is the Engine's) | frame (previews only) |
| `HTMLCanvasElement` as a type | 12 | `RenderSurface:202`, `BabylonRenderer`, `BabylonSurface`, `createEngine`, `previews/*`, `fakeViewport`, `previewRouting`, `previewTypes` | `RenderSurface.canvas` is typed as the DOM canvas; a native host has no canvas | setup |
| `fetch` / XHR | 11 | `scene/Assets`, `models/gltf`, `partition/fetchRange`, `clusters/pageSource`, wasm glue | asset and wasm loading | load |
| `Worker` | 8 | `models/lod`, `textures/coverageWorker`, `visibility/occlusion`, `scene/partition` | background work | load / frame (occlusion) |
| `navigator.gpu` | 0 | not used directly; Babylon's `WebGPUEngine.IsSupportedAsync` does it (`createEngine.ts:29`) | adapter request | setup |
| `window`/`document`/`navigator` (any) | 26 | `qualityDetect`, `autoQuality`, `pageMath`, `Assets`, `diffusionProfile`, `effectType`, `lensFlare`, `particleGraph`, … | capability checks, misc | setup |

Reading: the only per-frame browser dependencies are the UI texture path (canvas 2D, `measureText`, `copyExternalImageToTexture`, video) and the cached canvas size. Everything else on the render path is load-time decode. The UI (about 3,500 lines in `render/babylon/ui*` plus `engine/ui/` canvas code) is where a native host would need its own text shaping and raster. The `RenderSurface.canvas: HTMLCanvasElement` member (`RenderSurface.ts:202`) and the `HTMLCanvasElement`-typed preview APIs are the surface-level coupling.

## Gaps

- Section 5 sizes are estimates from file sizes, not from tracing call sites. Section 8 frame/load labels come from file names and a few reads [U].
- Counts of 472, 2,915 and 165 in the brief are for any mention; strict import statements give 451 files, 3,143 lines and 197 modules.
- `render/` is 153,242 lines without tests (confirmed); `render/babylon/` is 75,963 (confirmed, the brief's 76k).
