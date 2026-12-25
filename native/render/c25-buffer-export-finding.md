# C25: can wgpu's web backend hand a core-made buffer to Babylon

**Answer: yes, through wgpu's public API as it is.** `wgpu::Buffer::as_webgpu()` returns the very `GPUBuffer` the core
made. What is missing is on our side, not wgpu's: `render-device`'s `Device` trait has no way to name a buffer for
export, and `render-wasm` has no export that returns one. The other direction (the page makes a buffer, the core
imports it) is **not** possible through wgpu's public API.

Pin: wgpu 31.0.1, fork `doughtnerd/wgpu` rev `572386141d498821ceefde9d134a6e3cc5ba49a7`
(`native/render/Cargo.toml:48-51,71-74`), read at `~/.cargo/git/checkouts/wgpu-076e8b0ca8f15edc/5723861/` (`W/` below).

## Read in the source

1. **Export exists.** `W/wgpu/src/api/buffer.rs:471-476`: `#[cfg(webgpu)] pub fn as_webgpu(&self) -> Option<&webgpu::GpuBuffer>`,
   returning `wb.inner`, the `webgpu_sys::GpuBuffer` the backend made (`W/wgpu/src/backend/webgpu.rs:1494-1503`,
   `WebBuffer.inner`). `GpuBuffer` is re-exported as `wgpu::webgpu::GpuBuffer` (`W/wgpu/src/lib.rs:171-173`). It is a
   wasm-bindgen JS type, so `.clone().into()` / `JsValue::from` gives the page the `GPUBuffer`. `cfg(webgpu)` is
   `all(not(native), not(Emscripten), feature = "webgpu")` (`W/wgpu/build.rs:13`), true for `render-wgpu`'s wasm32 build
   (`render-wgpu/Cargo.toml:14-20`). The texture twin, `Texture::as_webgpu`, says the same: "the same JS object wgpu uses
   internally; can be passed to other WebGPU-aware JS APIs" (`W/wgpu/src/api/texture.rs:68-77`).
2. **Same device.** `render-wgpu/src/web.rs:148-151` checks `wgpu_device.as_webgpu()` is `Object.is` the host's `GPUDevice`,
   so a core buffer is on Babylon's device and Babylon may bind it.
3. **Usage is the core's to set.** `backend.rs:562-567` creates buffers with `buffer_usages(desc.usage)` (`backend.rs:280-289`
   maps `VERTEX`, `UNIFORM`, `STORAGE`, `INDEX`, `COPY_*`, `INDIRECT`). The caller must ask for the usage Babylon will bind it as.
4. **Lifetime.** `WebBuffer`'s `Drop` is a no-op (`webgpu.rs:3318-3322`); only `Buffer::destroy()` calls `GPUBuffer.destroy()`
   (`webgpu.rs:3306-3308`). `render-wgpu`'s `buffer_destroy` calls it (`backend.rs:577-581`), which invalidates Babylon's wrapper.
   The core must not destroy an exported buffer while Babylon draws from it, and a pool/`collect` that recycles it needs the
   host's say.
5. **Import is not available.** wgpu has `Device::create_texture_from_webgpu_handle` (`W/wgpu/src/api/device.rs:482-495`,
   `webgpu.rs:2125`), which is how `texture_import` works (`backend.rs:710-738`). A grep of `W/wgpu/src` for `webgpu_handle` finds
   no buffer counterpart: no `create_buffer_from_webgpu_handle`, and `WebBuffer::inner` is `pub(crate)`. A page-made
   `GPUBuffer` therefore cannot be given to the core via the public API.
6. **Missing in the repo.** `render-device`'s trait has `buffer_create/write/destroy` only (`render-device/src/lib.rs:677-680`); `render-wasm`
   exports `texture_import` / `seam_texture_import` (`render-wasm/src/lib.rs:641-657`) but nothing returns a buffer. `render-wgpu`
   keeps buffers in `Pool<wgpu::Buffer>` (`backend.rs:113`), so the object is at hand.

## Babylon's side (read in the repo; Babylon read in `node_modules`)

Babylon accepts a foreign `GPUBuffer` already: `src/engine/render/babylon/rawStorageBuffer.ts:29-31` wraps one in
`new WebGPUDataBuffer(buffer, size)` (storage); `gpuDraws.ts:171-179` wraps a page-made buffer as an **instanced vertex buffer**
(`new VertexBuffer(engine, dataBuffer, ...)`). Babylon reads `vertexBuffer.effectiveBuffer?.underlyingResource` for vertex
binding (`webgpuCacheRenderPipeline.js:707,820`). Two traps seen there: set `capacity` to the buffer size (a capacity of 0 gave
zero-size bindings and invisible draws), and set `references = Infinity` so Babylon never releases it. Uniform use is
**inferred**, not read: Babylon's uniform buffers hold a `WebGPUDataBuffer` too, so the same wrap should work; unverified.
Babylon's wrappers are `@internal`; re-check on upgrades (ADR 0010 keeps them out of the public API).

## What d3 needs (cost)

- **Export (small, ~30-50 lines).** Add `buffer_export(&self, BufferId) -> DeviceResult<Box<dyn Any>>` (or a `&dyn Any` borrow) to `Device`,
  `null` and `host` impls refusing; in `render-wgpu`: `self.buffers.get(id)?.as_webgpu().map(|b| JsValue::from(b.clone()))`; in `render-wasm`,
  `#[wasm_bindgen] pub fn buffer_export(id: u32) -> JsValue`. Host side: wrap as above, cache by buffer id, re-wrap only when the id changes.
  `render-device`/`render-wasm/lib.rs` are the coordinator's files.
- **Import (page makes, core uses): not through wgpu.** Alternatives: (a) keep the core the maker and export (above): cheapest,
  recommended; (b) a core buffer *bound through raw JS*: `render-wgpu` calls `web_sys`/`wasm-bindgen` on the `GPUDevice` itself, bypassing wgpu's
  buffer type (the core's own draw encoding uses wgpu `Buffer`s, so every bind site would need a second path: large); (c) patch the fork to add
  `create_buffer_from_webgpu_handle` next to `wrap_external_texture` (~40 lines in the fork, mirroring `webgpu.rs:2125-2150` and
  `device.rs:482`, plus a fork rev bump and `build.mjs`'s pin check). Only (c) if d3 truly needs Babylon-made buffers.

**Not run:** no build, no browser: that an exported buffer binds as a *uniform* in Babylon, and that `.into()` yields an `instanceof GPUBuffer`, are not tested.
