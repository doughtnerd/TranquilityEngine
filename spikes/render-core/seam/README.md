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

## Run it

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

The product module can't draw yet: `execute_seam` and the cascade passes are task P7b's, and the product module gets
no export that exists only for a proof. `proof/` is a wasm crate of some 200 lines that calls nothing but the render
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

- The cascade passes, `execute_seam`, or anything of the scene: P7b.
- Recovery after a lost device on a GPU (the host's part and Babylon's are unit-tested with stand-ins).
- A surface of the core's own on a canvas: P8.
