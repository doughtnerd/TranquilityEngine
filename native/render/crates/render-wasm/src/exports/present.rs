//! The core frame's present surfaces (ADR 0834; task D23, seam T11 of `docs/plans/2026-12-core-frame.md`): the core
//! frame presents itself, through a canvas context of its own. The host attaches a canvas once
//! (`present_surface_attach`), configures it at its size and on every resize (`present_surface_configure`), names it
//! to `execute_frame` each frame, and releases it when its World goes (`present_surface_release`).
//!
//! **Shaped by a handle**, so a page can later have more than one (one World a surface): a handle is the core's
//! (1 and up; 0 is no surface), and means nothing after its release. The device's own surface calls are
//! `render_device::Device::surface_create`, `surface_format`, `surface_configure`, `surface_acquire` and
//! `surface_destroy`; `render_core::passes`' present pass (`passes/present.rs`, D23) acquires and draws into the
//! surface each frame, and the device presents it when `execute_frame` ends the frame.
//!
//! A canvas given to `device_attach_web` (the hybrid frame's) is not a present surface: the core frame's canvas
//! comes through here.
//!
//! **Stubs until D23** (seam T11): every export has its final signature; with a core, the status exports answer
//! `NotImplemented` and the attach answers 0. In the null build (seam T15) D23 decides with F28 how a surface is
//! attached without a canvas (an `undefined` canvas, recorded by the null device's `PresentRecord`s).

use crate::{with, Status};

/// `present_surface_configure(surface, width, height) -> u32` (A2; D23): sizes present surface `surface` to `width`
/// by `height` pixels (the canvas's drawing-buffer size; the core gives the canvas that size), in the device's
/// preferred format (`Device::surface_format`). Called after the attach and on every resize, between frames. Returns
/// a status: `NotInitialised` without a core, `BadArgument` for a handle that is not a live surface or a size of 0,
/// `NoDevice` before an attach or after a loss, `Device` when the device refused. **Until D23:** `NotImplemented`
/// once a core exists.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn present_surface_configure(surface: u32, width: u32, height: u32) -> u32 {
    let _ = (surface, width, height);
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}

/// `present_surface_release(surface) -> u32` (A2; D23): destroys present surface `surface` (`Device::surface_destroy`)
/// and ends its handle; the canvas is the host's. Releasing 0 or a released handle is `BadArgument`. Returns a
/// status: `NotInitialised` without a core, `Ok`. **Until D23:** `NotImplemented` once a core exists.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn present_surface_release(surface: u32) -> u32 {
    let _ = surface;
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}

/// The export that takes a browser object: the wasm32 build only.
#[cfg(target_arch = "wasm32")]
mod web {
    use wasm_bindgen::prelude::*;

    use crate::with;

    /// `present_surface_attach(canvas) -> u32` (A2; D23): makes a present surface on `canvas` (an `HTMLCanvasElement`
    /// or an `OffscreenCanvas`) for the attached device (`Device::surface_create`), and returns its handle; 0 when
    /// refused: no core, no device, a `canvas` that is not a canvas or already has a context of another kind. The
    /// surface draws nothing until `present_surface_configure` has sized it. **Until D23:** 0.
    #[wasm_bindgen]
    pub fn present_surface_attach(canvas: JsValue) -> u32 {
        let _ = canvas;
        with(0, |_| 0)
    }
}
