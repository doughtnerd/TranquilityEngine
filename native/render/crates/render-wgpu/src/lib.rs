//! The wgpu backend of the device interface (ADR 0827; `api-and-models.md` sections 7.1 and 7.3, `architecture.md`
//! sections 2.2 and 3.2). wgpu is the owner's fork pinned in the workspace manifest: 31.0.1 plus asynchronous
//! pipeline creation (`Device::create_render_pipeline_async`, the backport of gfx-rs/wgpu#10438).
//!
//! **Web only in the proof.** wgpu is built with its `webgpu` backend alone: no WebGL, no wgpu-core and no naga in the
//! module; WGSL goes to the browser as text. The host makes the `GPUDevice` and this backend receives it through a
//! `requestAdapter` shim ([`web::attach`]), because wgpu has no "adopt this device" constructor. On any other target
//! [`WgpuDevice`] is a device that refuses every call (`host.rs`), so the crates above build and test without wgpu.
//!
//! What is built (proof task P7a): the attach, buffers, textures and their views, importing a texture something else
//! made on the same device ([`render_device::Device::texture_import`]), samplers, shader modules, bind groups, render
//! pipelines made asynchronously and polled, and render passes recorded and submitted. Proof task P8 added surfaces:
//! one on a canvas (an `OffscreenCanvas` in a worker, or a page's canvas), configured, a frame's texture acquired,
//! and presented by `frame_end`. Task F28 added pass timings (`Caps::timestamps` where the device has `timestamp-query`). CM3's seam S0b added compute
//! pipelines (asynchronous, as render pipelines are) and compute passes, indirect draws, buffer copies and buffer
//! readbacks (`backend.rs` says what is checked before wgpu sees it and what the browser still validates). CM4's task S1 added
//! what lighting needs: storage textures, volumes and cube arrays held to their rules, the compressed formats this GPU
//! has, and copies of a region between textures. Not built: the record that tells the
//! core a frame's GPU work has finished (the host waits on its own `GPUQueue.onSubmittedWorkDone` meanwhile).
//!
//! The files:
//! - `pool.rs`: the objects behind the interface's ids.
//! - `slots.rs`: which texture each import slot holds, sized from `Capacities.import_slots` (task B20).
//! - `checks.rs`: what is refused before wgpu sees it, because wgpu or the browser would panic or throw.
//! - `backend.rs` (wasm32): [`WgpuDevice`] on wgpu.
//! - `readback.rs` (wasm32): the staging buffers of buffer readbacks, mapped and never awaited (CM3, seam S0b).
//! - `web.rs` (wasm32): [`web::attach`], the only code that touches the page's `navigator.gpu`.

// The pool and the checks have no user on a target without the backend, where they are built for their tests.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod checks;
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod pool;
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod slots;

pub use slots::DEFAULT_IMPORT_SLOTS;

#[cfg(target_arch = "wasm32")]
mod backend;
#[cfg(target_arch = "wasm32")]
mod readback;
#[cfg(not(target_arch = "wasm32"))]
mod host;
#[cfg(target_arch = "wasm32")]
pub mod web;

#[cfg(target_arch = "wasm32")]
pub use backend::WgpuDevice;
#[cfg(not(target_arch = "wasm32"))]
pub use host::WgpuDevice;
