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
node tools/render-core-frame/run.mjs --build test-results/cameras3d-export --project tools/render-core-frame/fixtures/cameras3d --out test-results/render-core-frame-cameras3d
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

## The split scene (`scenes/split.scene.json`)

| Camera | Depth | Rectangle | Background | What it tests |
|---|---|---|---|---|
| `Left Camera` | 0 | the left half | the project's colour | split screen: rectangles that only touch share the targets |
| `Right Camera` | 1 | the right half | `#4a3f5c` | the same, a background of its own filled in its half |

The harness draws the build's main scene, `scenes/main.scene.json` (`pickMainScene`); open `split` in the editor, or
rename it `main` in a copy, to look at it.
