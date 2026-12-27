//! The core frame's glue (ADR 0834; task C6, seam T11 of `docs/plans/2026-12-core-frame.md`): `execute_frame`, the
//! host's one call a frame that has the core draw the whole frame alone, after `plan`, while
//! `Graphics.renderCore.frame` is on. The hybrid frame's `execute`, `execute_seam` and `execute_group` are not
//! called on a core frame.
//!
//! `render_core::frame::execute_frame` runs the graph (`render_core::graph`: the passes' declarations, the targets
//! taken from the GPU context's pool) and the core frame's passes, `render_core::passes::CORE_FRAME`, and ends the
//! device's frame. **The design names no export of its own for this:** `api-and-models.md` §5.1 gives `execute`
//! "runs the frame graph", but `execute` is the hybrid frame's call until F15 removes that frame, so the core
//! frame's is named `execute_frame` beside it.

use render_core::graph::spec::host;
use render_device::Device;

use crate::{with, Status};

/// `execute_frame(surface) -> u32` (A2; C6): draws the core frame (the graph, then geometry, colour, tone map and
/// present) on the attached device, finishing on present surface `surface` (`present_surface_attach`'s handle; 0:
/// draw the frame's targets and present nothing), and ends the device's frame. The frame's `plan` has run. Returns a
/// status: `NotInitialised` without a core, `NoDevice` before an attach or after a loss, else the passes' status
/// (`BadArgument` for a frame whose passes' declarations the graph refused, `Device` for a device's refusal).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn execute_frame(surface: u32) -> u32 {
    with(Status::NotInitialised, |i| match i.device.device_mut() {
        Some(device) => {
            // the host's passes (task D8a) run inside the frame, over the host buffers their handles name now
            let epoch = device.epoch();
            let buffers = &i.buffers;
            i.passes.give(|handle| buffers.given(handle, epoch));
            // and the passes that bind a material's own block look its buffer up in the registry (seam S0h)
            i.core.passes.registry().give(buffers.live_of(epoch));
            host::execute_frame(&mut i.core, &mut i.passes, device, surface)
        }
        None => Status::NoDevice,
    })
    .code()
}
