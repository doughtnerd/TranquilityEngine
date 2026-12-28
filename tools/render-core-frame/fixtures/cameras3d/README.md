# cameras3d: the reference harness's overlapping-cameras fixture

A project for the reference harness (`tools/render-core-frame/`) for task V1 (ruling R85): basic3d's content seen by
cameras whose rectangles overlap, so a camera drawn over another needs targets of its own, composed over the cameras
before it in depth order, as Babylon's path does (each camera its own targets, `frameGraph.ts` 6-7; a later camera
with no background blended over what is under it, `postChain.ts` 233). Every file here but this README is made by
`node tools/render-core-frame/fixtures/cameras3d.mjs`, which takes the objects, materials, textures and model from
`fixtures/basic3d.mjs` (see `fixtures/basic3d/README.md` for what each object tests); change the scripts and run them
again, never the files. `node --test tools/render-core-frame/` checks that the files are the script's and that the
cameras overlap as below.

## Running the harness on it

```sh
npm run build
npm run export -- tools/render-core-frame/fixtures/cameras3d --out test-results/cameras3d-export
node tools/render-core-frame/run.mjs --project cameras3d   # the rest from its entry in fixtures/index.mjs
```

The harness's stations turn every camera, so the inset and the overlay turn with the main camera.

## The main scene (`scenes/main.scene.json`)

| Camera | Depth | Rectangle (from the bottom left) | Background | What it tests |
|---|---|---|---|---|
| `Camera` | 0 | the whole canvas | the project's colour | basic3d's camera and picture |
| `Inset Camera` | 1 | 0.66, 0.62, 0.32 × 0.34 (top right) | `#2b2f45`, its own | a picture-in-picture over the main view: its rectangle shows its picture alone, the main view replaced there |
| `Overlay Camera` | 2 | 0.02, 0.04, 0.3 × 0.34 (bottom left) | none (`backgroundColor` null after the first camera: it does not clear) | a camera over the main view that draws its objects alone: where it draws nothing the main view shows through |

The inset looks down at the scene from the right; the overlay looks at the near row from close by. Neither small view
overlaps the other.

### Where the two paths are expected to differ

**Rectangles: up to a pixel apart, the core's on purpose** (task FX6). The core rounds each edge of a rectangle and
draws, on the canvas and in a camera's own targets, what lies between
(`native/render/crates/render-plan/src/rect.rs`), so views that share an edge meet at it on every canvas size. Babylon
floors the rectangle's x, y, width and height each on its own (`@babylonjs/core` `Engines/webgpuEngine.pure.js`
`_applyViewport`, lines 1027-1040), which leaves split screen's last column undrawn on an odd width, and rounds each
side of the camera's texture (`src/engine/render/babylon/cameraView.ts` `viewSize`, lines 79-82), which its finish pass
stretches over the rectangle. On 1280 × 720, from the top left:

| Camera | Core: rectangle and targets | Babylon: rectangle | Babylon: texture |
|---|---|---|---|
| Inset | 845, 29, 409 × 245 | 844, 30, 409 × 244 | 410 × 245 |
| Overlay | 26, 446, 384 × 245 | 25, 448, 384 × 244 | 384 × 245 |

So the inset's own-target rows say `sizes differ` (409 × 245 against 410 × 245), the overlay's are compared, and on the
canvas the two small views' borders and contents sit up to two pixels apart. Babylon samples its texture bilinearly.

**The inset's and the overlay's aspect: a Babylon defect, not the core's.** On Babylon's path every camera after the
first projects with the canvas's aspect (1280 / 720 = 1.78), not its rectangle's: the object renderer computes the
camera's projection (`ObjectRenderer.initRender`, `@babylonjs/core` `Rendering/objectRenderer.js`,
`getProjectionMatrix(true)`) before the frame graph binds the camera's texture (`FrameGraphs/frameGraphRenderContext.js`
`render`, lines 263-264, which bind lazily), so `getAspectRatio` (`Engines/AbstractEngine/abstractEngine.dom.pure.js`
lines 28-30) reads the size of what is still bound, the canvas, after the camera before drew its finish to it.
`src/engine/render/babylon/cameraRig.ts` sets the viewport to the whole texture (line 297) and leaves a perspective
camera's aspect to Babylon (lines 300-307). The core projects with the rectangle's aspect (`Camera.aspect`,
`src/engine/render/camera.ts` lines 136-139), which is right. So Babylon's inset (aspect 409 / 245 = 1.67) is squeezed
across by about 6 % (its objects sit about 0.94 × as far from its centre across as the core's), and its overlay (384 /
245 = 1.57) by about 13 %. The background colours play no part. Until Babylon's path is fixed, the harness's diff of
the two small views is expected to show this.

## The split scene (`scenes/split.scene.json`)

| Camera | Depth | Rectangle | Background | What it tests |
|---|---|---|---|---|
| `Left Camera` | 0 | the left half | the project's colour | split screen: rectangles that only touch share the targets |
| `Right Camera` | 1 | the right half | `#4a3f5c` | the same, a background of its own filled in its half |

The harness draws the build's main scene, `scenes/main.scene.json` (`pickMainScene`); open `split` in the editor, or
rename it `main` in a copy, to look at it.
