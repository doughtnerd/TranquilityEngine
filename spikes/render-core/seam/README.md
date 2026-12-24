# Seam proof (render core proof stage, task P7a, seam S6)

A throwaway page that shows, on a real GPU, what task P7a built: **one `GPUDevice`, made by the engine's host code,
used by Babylon and by the render core, and the core drawing into a texture that Babylon samples with no copy and no
reach into Babylon's private fields.**

## Result

**PASS**, 2026-12-24, on the reference machine (LudumVitae: Radeon 8060S, adapter vendor `amd`, architecture
`rdna-3`), Edge 159, headed, WebGPU: all 20 checks, no validation error.

- The page was written without a browser. Its first run showed the right picture and failed five checks: the engine
  sizes the canvas's backing store to its displayed size, and the page copied the canvas unscaled, so its "right
  half" pixels were read from the left half. The copy is scaled now; nothing in the product changed.
- With `runSeam`'s `flushFramebuffer()` taken out, the three left-half checks fail (the pass recorded before the
  seam shows the second draw): the flush rule is what the left half tests.

## The cascade proofs (task P7b): G1 and G2

After P7a's checks the same page runs two more, on the same device, and one command runs all of it in Edge:

```
node spikes/render-core/seam/run.mjs
```

(Node 22; it builds `proof/`, serves the page on a port of its own, opens Edge, prints the page's lines, compares
the layers the page read back with `tools/render-core-proof/depthCompare.mjs`, and closes what it opened.)

**Result: PASS**, 2026-12-24, Edge 159.0.4402.78, adapter vendor `amd`, architecture `rdna-3`: 80 checks of the page
and 21 comparisons of the runner, no validation error.

- **G1 (`g1.ts`): the core writes into Babylon's own cascade map and Babylon's material shows it.** The core imports
  the generator's `depth32float` array map (512 x 512 x 2), draws a depth pattern into layer 0 between Babylon's
  shadow pass and its main pass, and Babylon's standard material shades the ground from it: 733 of 733 ground points
  are in shadow exactly where the layer's dark cells are sampled (166 dark, 306 left alone, 261 in the other
  cascade); without the core all 733 are lit. Layer 0 read back holds depth 0 in every dark cell's texel and in no
  other, of 262,144; layer 1 was not written.
- **G2 (`g2.ts`, `proof/src/g2.rs`): the core's cascade pass draws what Babylon's generator draws.** 152 seeded thin
  instances in 8 batches (46 boxes, 18 torus knots, 9 mirrored knots, 19 two-sided planes, 16 cutout boxes with an
  alpha texture and a UV transform, 12 crossfading knots, 8 boxes with no normals, 24 one-sided planes; 40 of the
  instances mirrored, and four of the batches hold both handednesses), three cascades of 1024 x 1024 with Babylon's
  own matrices, a depth bias of 0.0015 and a normal bias for each cascade (0.01, 0.02, 0.045, set before each layer
  is drawn as `cascadeBias.ts` does). Babylon's `CascadedShadowGenerator` draws them into its map; the core draws
  the same instances into the same layers of a map of its own (`render_core::passes` on the real wgpu backend, 96
  draws, 482,052 triangles). Both are read back with the page's own `copyTextureToBuffer` calls.
  - **Every texel is equal, bit for bit**: 3 layers of 1,048,576 texels, largest difference 0 depth steps, with the
    generator's depth clamp on (the engine's setting: the fragment stage writes the depth) and again with it off
    (the rasteriser's depth; other pipelines). Babylon covered 99,348, 64,306 and 13,020 texels of the layers.
  - **Not ready draws nothing**: in the frame whose 9 pipelines were asked for, both seams answer 8 (not ready) and
    all 6 layers of the core's two maps still hold the 0.25 the page put there (6,291,456 texels): no draw and no
    clear. When the generator's setting changes, the frames until the 9 new pipelines are made are not ready again.
  - **Two seams equal one pass**: a second map gets the still casters with a clear at the first seam and the moving
    casters (a third of the instances, moved by the page) with a load at the second. Between the seams it differs
    from the one-pass map in 34,190, 22,777 and 4,406 texels; after the second it equals it exactly, in all 3
    layers.
  - **The comparison can fail**: with a normal bias 1% larger than Babylon's the core's layers differ from Babylon's
    in 95,085, 60,792 and 12,169 texels. And, tried once by hand: with the vertex stage's handedness test taken out
    (so a batch with both handednesses draws every instance with both windings) the layers differ in 175, 1,385 and
    461 texels, all of the one-sided planes; closed meshes hide that fault, which is why the planes are there.

The runner's output of that run, cut down (cascades 1 and 2 read like cascade 0; long lines cut at `...`):

```
Edge 159.0.4402.78
adapter: vendor "amd", architecture "rdna-3", device "", description ""
ok    G1: Babylon's cascade map is a depth32float array, a layer a cascade: format depth32float, 512 x 512 x 2, usage 23
ok    G1: the core's depth-only pipeline into the imported layer was made
ok    G1: the seam ran once a frame, between Babylon's shadow pass and its main pass: 3 seams in 3 frames
ok    G1: without the core every checked point is lit: 733 of 733
ok    G1: Babylon's material shows the core's pattern: shadow exactly where the layer's dark cells are sampled: 733 of 733
ok    G1: layer 0 read back holds depth 0 in every dark cell's texel and in no other: 0 dark texels not 0, 0 other texels at 0, of 262144
ok    G1: layer 1 was not written: 0 texels at 0
ok    G2 (depth clamp on): Babylon drew casters into every layer: texels nearer than the far plane: 99348, 64306, 13020
G2: 152 instances in 8 batches (46 boxes, 18 knots, 9 mirrored knots, 19 two-sided planes, 16 cutout boxes, 12 fading knots, 8 boxes without normals, 24 one-sided planes); 3 cascades of 1024 x 1024; depth bias 0.0015, normal biases 0.01, 0.02, 0.045, depth values 0, 1
ok    G2: with its pipelines not made yet, both seams answer not ready: statuses 8 and 8; pipelines pending 9, made 0, failed 0; the plan counted 66 draws, 482052 triangles
ok    G2: and they drew nothing: no layer of either map was drawn into or cleared: 6 layers, 6291456 texels, all still 0.25
ok    G2 (depth clamp on): once the pipelines are made, both seams draw: statuses 0 and 0 in frame 2, after 0 frames that were not ready; pipelines pending 0, made 9, failed 0; the plan counted 96 draws, 482052 triangles
ok    G2 (depth clamp on): cascade 0: the core's layer equals Babylon's within one depth step: 1024 x 1024 depth32float, 1048576 texels, step 5.960e-8: equal; largest difference 0.000e+0 (0.00 steps)
ok    G2 (depth clamp on): cascade 0: after the first seam the moving casters are not in the layer yet: 1024 x 1024 depth32float, 1048576 texels, step 0.000e+0: 34190 texels differ; largest difference 5.758e-1; first at ...
ok    G2 (depth clamp on): cascade 0: still casters with a clear, then moving casters with a load, leave exactly what one pass leaves: 1024 x 1024 depth32float, 1048576 texels, step 0.000e+0: equal; largest difference 0.000e+0
ok    G2 (depth clamp off): once the pipelines are made, both seams draw: statuses 0 and 0 in frame 6, after 3 frames that were not ready; pipelines pending 0, made 18, failed 0; the plan counted 96 draws, 482052 triangles
ok    G2 (depth clamp off): cascade 0: the core's layer equals Babylon's within one depth step: 1024 x 1024 depth32float, 1048576 texels, step 5.960e-8: equal; largest difference 0.000e+0 (0.00 steps)
ok    G2 (a normal bias 1% off): cascade 0: the core's layer is not Babylon's: 1024 x 1024 depth32float, 1048576 texels, step 5.960e-8: 95085 texels differ; largest difference 5.388e-1 (9039238.00 steps); first at ...
ok    no WebGPU validation error
PASS
ok    runner, depthCompare: G2 (depth clamp on): cascade 0: Babylon's layer and the core's: 1024 x 1024 depth32float, 1048576 texels, step 5.960e-8: equal; largest difference 0.000e+0 (0.00 steps)
runner: 21 pairs of layers compared, 22020096 texels, from 27 images
RUNNER: PASS
```

What G2 drives is the real pass and the real backend, but not the product module: batching (`render-core`'s
`batch/`) was a stub while this was written, so the product's `plan` made no draw ranges. `proof/` builds the pass's
own test host (`render-core/tests/passes_host`, which stands in for batching and runs the real casters stage) and
gives the page calls to fill its rows. With batching merged, a Rust test on the recording device shows the product's
own `plan` giving the pass the same draws as the stand-in (`passes.rs`,
`the_products_own_plan_with_batching_real_draws_what_the_stood_in_batching_draws`); the page was not moved over.

Where the cascade proofs reach into Babylon (the product does none of this; the feed of part 2 needs its own way):
the generator's map (`getShadowMap().depthStencilTexture._hardwareTexture.underlyingResource`), the light direction
as the generator's shader gets it (`_cachedDirection`), and the alpha texture's GPU texture
(`getInternalTexture()._hardwareTexture.underlyingResource`).

**Mirrored instances.** Babylon picks a mesh's winding from the mesh's own world matrix and never from a thin
instance's, so a mirrored thin instance in an ordinary thin batch is drawn with its back faces. The core flips the
winding for instances whose matrix mirrors (R48). G2's Babylon side therefore puts the mirrored instances of a kind
in a second mesh whose world matrix is a mirror (as `clusterDraws.ts`'s carriers are), with thin matrices that give
the same product; against that the layers are equal. The engine's thin batches (`meshBatches.ts`) have no such
carrier today.

## Run P7a's page by hand

From the repository root, on a machine with WebGPU (Edge or Chrome):

```
npm run build:render
node spikes/render-core/seam/build.mjs
npm run dev
```

then open **http://localhost:3000/spikes/render-core/seam/index.html**.

- `npm run build:render` rebuilds the product module (`src/engine/render/core/wasm/`) from the sources. The module
  committed before this task answers `device_attach_web` with "not implemented"; the page says so if it meets it.
- `node spikes/render-core/seam/build.mjs` builds the page's own small module into `out/` (not committed). It needs
  the same tools as `build:render` and compiles into `native/render/target/`.

## What a pass looks like

- The canvas (256 x 128, shown at twice that): the **left half one flat blue** (51, 102, 204); the **right half
  magenta** (204, 51, 153) **with an orange triangle** (255, 153, 0) in its middle.
- Under it, one line a check, each starting `ok`, then `no private-field reach: true`, and the last line **`PASS`**.
  The tab's title becomes `PASS: seam proof`, and `document.body.dataset.result` is `"pass"`.

On a failure the last line is `FAIL`, every check that failed starts with `FAIL` and gives the pixel it read and the
one it wanted, and the page prints the adapter (vendor, architecture, device, description), the step it was in when
something threw (with the stack), and every WebGPU validation error (from an error scope around the whole run and
from the device's `uncapturederror`). The same lines go to the console with the prefix `[seam proof]`.

## What it does

1. Turns the switch on (`Graphics.renderCore.cascades = true`, ADR 0829) and makes the engine with the product's own
   factory, `createEngine(canvas, { worldSurface: true })`. The host makes the device (`sharedDevice.ts`) and gives it
   to Babylon through the patch's `deviceProvider`. `sharedDeviceOf(engine)` is the page's handle on it.
2. Makes a 64 x 64 `rgba8unorm` texture on that device, and has Babylon wrap it: `engine.wrapWebGPUTexture(texture)`,
   then `engine.updateWrappedWebGPUTexture(internal, texture)`, then `new BaseTexture(engine, internal)`.
3. Gives the **product module** the same device and texture: `core_init`, `device_attach_web` (through
   `sharedDevice.attachCore`) and `seam_texture_import(0, texture, 0)`. Each must answer `Ok`.
4. Gives the **proof module** the same device and texture, asks it for a pipeline and polls until it is ready.
5. Draws one frame with two seams, each through `runSeam` (the flush rule: Babylon's `flushFramebuffer()`, then the
   core's draw, which submits before it returns):
   - seam 1: the core clears the texture to blue;
   - Babylon records "show the texture in the canvas's left half";
   - seam 2: the core clears the texture to magenta and draws the triangle;
   - Babylon records "show the texture in the right half".
6. Reads back: the texture itself with plain WebGPU (`copyTextureToBuffer`), and the canvas through a 2D canvas.

The left half is the flush rule's own check. Babylon recorded it before the core's second draw, and the second seam's
flush submitted it before that draw, so it must show the first draw. Without the flush Babylon's pass would reach the
queue at the end of the frame, after both of the core's draws, and the left half would be magenta with a triangle.

## Why the page has its own module

When P7a's page was written the product module could not draw (`execute_seam` and the cascade passes came with task
P7b), and the product module gets no export that exists only for a proof. For P7a's checks `proof/` is some 200
lines (`proof/src/lib.rs`) that call nothing but the render
core's real device interface (`render-device`'s `Device` trait) on its real wgpu backend (`render-wgpu`,
`web::attach`): attach, `texture_import` with no descriptor, a view, a shader, a pipeline made asynchronously and
polled, a pass, a submit. The page makes no WebGPU draw call of its own on the core's behalf.

`node spikes/render-core/seam/dry-run.mjs` runs that module in Node on a stand-in device and checks the WebGPU calls
it makes (the clear values, `setPipeline`, `draw(3, 1, 0, 0)`, one submit a draw). It passes on the author's machine.
If the page fails on a GPU while the dry run passes, look at what the real device made of those calls.

## What "no private-field reach" means here

The page uses these Babylon members and no others: `isWebGPU`, `wrapWebGPUTexture`, `updateWrappedWebGPUTexture`,
`updateTextureSamplingMode`, `flushFramebuffer` (inside `runSeam`), `beginFrame`, `endFrame`, `clear`, and the classes
`EffectWrapper`, `EffectRenderer`, `BaseTexture`, `Viewport`, `Color4`, `ShaderStore`. All are public and documented;
none starts with an underscore. The line is a statement about the page's source, kept true by hand: it is a constant
(`NO_PRIVATE_REACH` in `main.ts`), not something the page measures.

Two things about Babylon that P7b needs, found while writing it:

- **Babylon has no public way to hand out the `GPUTexture` of a texture it made** (`InternalTexture._hardwareTexture`
  is internal). So the texture both sides use is made by the host on the shared device and wrapped by Babylon, not the
  other way round.
- **`wrapWebGPUTexture` alone gives a texture Babylon can draw into but not sample**: it makes no texture view.
  `updateWrappedWebGPUTexture(internal, texture)`, called with the same texture, makes the view (it is the documented
  call for giving a wrapper a new `GPUTexture` after a device loss, which is the other thing the seam needs it for).
  For a texture array, set `internal.is2DArray` and `internal.depth` (both public) before that call.

## What it does not show

- The engine's own scene through the product module's `plan` and `execute_seam`, with Babylon's frame graph switched
  to leave the core's casters out: part 2 of P7b, once batching is in.
- Recovery after a lost device on a GPU (the host's part and Babylon's are unit-tested with stand-ins).
- A surface of the core's own on a canvas: P8.
