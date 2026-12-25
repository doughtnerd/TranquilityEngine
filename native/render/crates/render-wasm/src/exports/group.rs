//! The group call's glue (layout revision 7, `api-and-models.md` section 4.5; task C2): `execute_group` and the masks
//! block's address. `execute_group` delegates to `render_core::frame::execute_group`; `seam_masks_ptr` gives the block
//! (the frame's, sized and zeroed by `frame_begin`).
//!
//! The flush rule (`seam.rs`) holds here too: the host flushes its own encoder first, and the core submits its one
//! command buffer before the call returns. Each call is one hand-over (`Diagnostics.seams_last_frame`).

use render_core::{address, frame};

use crate::{with, Status};

/// `execute_group(group) -> u32` (A2): encodes and submits the pass rows of group `group` the host did not set in
/// `leave` (a leave bit leaves its row's whole chain, R62), and sets `done` for each it encoded. Returns a status:
/// `Ok`, `STATUS_PARTIAL` or `STATUS_NOT_READY` (a chain the core can't encode is decided before anything is
/// encoded), `STATUS_BAD_ARGUMENT` for a group other than `GROUP_DEPTH`, `STATUS_DEVICE` when the device refused a
/// call (`done` all clear).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn execute_group(group: u32) -> u32 {
    with(Status::NotInitialised, |i| match i.device.device_mut() {
        Some(device) => frame::execute_group(&mut i.core, device, group),
        None => Status::NoDevice,
    })
    .code()
}

/// `seam_masks_ptr() -> u32` (A0): the masks block's address, `leave` then `done`, each `ceil(Capacities.passes /
/// 32)` words; 0 before the first `frame_begin` with a pass. Re-read after any `MAY_GROW` call.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn seam_masks_ptr() -> u32 {
    with(0, |i| address(i.core.frame.masks.ptr()))
}
