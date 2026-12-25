//! The group call's glue (layout revision 7, `api-and-models.md` section 4.5; task C2): `execute_group` and the masks
//! block's address. `execute_group` delegates to `render_core::frame::execute_group`, which answers
//! `STATUS_NOT_IMPLEMENTED` until C2 fills it; `seam_masks_ptr` is built (the block is the frame's, sized by
//! `frame_begin`).

use render_core::{address, frame};

use crate::{with, Status};

/// `execute_group(group) -> u32` (A2): encodes and submits the pass rows of group `group` the host did not set in
/// `leave`, and sets `done` for each it encoded. Returns a status: `Ok`, `STATUS_PARTIAL` or `STATUS_NOT_READY`;
/// `STATUS_NOT_IMPLEMENTED` until task C2.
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
