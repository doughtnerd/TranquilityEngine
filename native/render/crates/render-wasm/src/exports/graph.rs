//! The core frame's glue (ADR 0834; task C6, seam T11 of `docs/plans/2026-12-core-frame.md`): `execute_frame`, the
//! host's one call a frame that has the core draw the whole frame alone, after `plan`, while
//! `Graphics.renderCore.frame` is on. The hybrid frame's `execute`, `execute_seam` and `execute_group` are not
//! called on a core frame.
//!
//! **A stub until C6** (seam T11): the export has its final signature and answers `NotImplemented` once a core
//! exists. C6's body is, in full:
//!
//! ```text
//! with(Status::NotInitialised, |i| match i.device.device_mut() {
//!     Some(device) => frame::execute_frame(&mut i.core, device, surface),
//!     None => Status::NoDevice,
//! })
//! ```
//!
//! (`render_core::frame::execute_frame` runs the graph and the core frame's passes, `render_core::passes::CORE_FRAME`,
//! and ends the device's frame.) **The design names no export of its own for this:** `api-and-models.md` §5.1 gives
//! `execute` "runs the frame graph", but `execute` is the hybrid frame's call until F15 removes that frame, so the
//! core frame's is named `execute_frame` beside it.

use crate::{with, Status};

/// `execute_frame(surface) -> u32` (A2; C6): draws the core frame (the graph, then geometry, colour, tone map and
/// present) on the attached device, finishing on present surface `surface` (`present_surface_attach`'s handle; 0:
/// draw the frame's targets and present nothing), and ends the device's frame. The frame's `plan` has run. Returns a
/// status: `NotInitialised` without a core, `NoDevice` before an attach or after a loss, else the passes' status.
/// **Until C6:** `NotImplemented` once a core exists.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn execute_frame(surface: u32) -> u32 {
    let _ = surface;
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}
