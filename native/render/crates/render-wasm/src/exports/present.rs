//! The core frame's present surfaces (ADR 0834; task D23, seam T11 of `docs/plans/2026-12-core-frame.md`): the core
//! frame presents itself, through a canvas context of its own. The host attaches a canvas once
//! (`present_surface_attach`), configures it at its size and on every resize (`present_surface_configure`), names it
//! to `execute_frame` each frame, and releases it when its World goes (`present_surface_release`).
//!
//! **Shaped by a handle**, so a page can later have more than one (one World a surface): a handle is the core's
//! (1 and up; 0 is no surface), and means nothing after its release. The bodies are `render_core::passes`' present
//! pass (`passes/present.rs`), which keeps each handle's canvas, the device's surface on it and that device's epoch:
//! **a handle outlives a device loss.** When the host attaches a replacement device, the surface is made again on the
//! kept canvas (at the kept size) the first time the handle is used on it, by `execute_frame` or a configure; an id of
//! the device before is never given to the new one. Each frame the pass acquires the surface's texture and draws
//! every camera's finish into it, and the device presents it when `execute_frame` ends the frame.
//!
//! A canvas given to `device_attach_web` (the hybrid frame's) is not a present surface: the core frame's canvas
//! comes through here.
//!
//! **The null build** (seam T15): the attach takes no canvas. Whatever the host passes (`undefined`) is kept and given
//! to `render_null::NullDevice::surface_create`, which takes any target; its frames are the null device's
//! `PresentRecord`s.

use render_core::passes;

use crate::{with, Status};

/// `present_surface_configure(surface, width, height) -> u32` (A2; D23): sizes present surface `surface` to `width`
/// by `height` pixels (the canvas's drawing-buffer size; the core gives the canvas that size), in the device's
/// preferred format (`Device::surface_format`), and makes that the size the core frame's targets are made at. Called
/// after the attach and on every resize, between frames. Returns a status: `NotInitialised` without a core,
/// `BadArgument` for a handle that is not a live surface or a size of 0, `NoDevice` before an attach or after a loss,
/// `Device` when the device refused.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn present_surface_configure(surface: u32, width: u32, height: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        passes::present_surface_configure(
            &mut i.core.passes,
            &mut i.core.graph,
            i.device.device_mut(),
            surface,
            width,
            height,
        )
    })
    .code()
}

/// `present_surface_release(surface) -> u32` (A2; D23): destroys present surface `surface` (`Device::surface_destroy`,
/// when the surface is of the attached device) and ends its handle; the canvas is the host's. Releasing 0 or a
/// released handle is `BadArgument`. Returns a status: `NotInitialised` without a core, `Ok`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn present_surface_release(surface: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        passes::present_surface_release(
            &mut i.core.passes,
            &mut i.core.graph,
            i.device.device_mut(),
            surface,
        )
    })
    .code()
}

/// The export that takes a browser object: the wasm32 build only.
#[cfg(target_arch = "wasm32")]
mod web {
    use render_core::passes;
    use wasm_bindgen::prelude::*;

    use crate::with;

    /// `present_surface_attach(canvas) -> u32` (A2; D23): makes a present surface on `canvas` (an `HTMLCanvasElement`
    /// or an `OffscreenCanvas`; in the null build anything, `undefined` included) for the attached device
    /// (`Device::surface_create`), and returns its handle; 0 when refused: no core, no device, a `canvas` that is not a
    /// canvas or already has a context of another kind. The surface draws nothing until `present_surface_configure`
    /// has sized it. The core keeps the canvas, to make the surface again on a replacement device.
    #[wasm_bindgen]
    pub fn present_surface_attach(canvas: JsValue) -> u32 {
        with(0, |i| match i.device.device_mut() {
            Some(device) => passes::present_surface_attach(&mut i.core.passes, device, Box::new(canvas)),
            None => 0,
        })
    }
}
