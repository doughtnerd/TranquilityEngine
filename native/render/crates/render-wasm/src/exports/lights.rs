//! The light lists' glue (task B9: light lists, cluster grid, fog values, probe lookup; `render_core::lights`).
//!
//! The host writes the light, probe and fog volume tables (14 to 16) through `table_column_ptr`, `table_try_alloc` and
//! `log_ptr` like the first five, and the core's lists (`render_core::lights::LightsOut`) are read by the core's own
//! passes in stage (c), from the view uniform's `lights[]`, `cluster_grid` and `light_indices` (section 7's table).
//!
//! **The stage's switch is `FrameSettings.flags`' `LIGHTS`** (layout revision 7): `render_core::frame` turns the
//! stage on and off from it, so the set_lighting glue seam T3 left here for an export is gone. What the page reads of
//! the lists is `lights_block`.

use crate::{with, Status};

/// `lights_block(which, out_ptr) -> u32` (A0; layout revision 7): writes one block of the light lists at `out_ptr`:
/// `LIGHTS_BLOCK_COUNTS` eight `u32`, any other `LIGHTS_BLOCK_*` the address and entry count of one column of
/// `LightsOut` (`docs/plans/2026-12-render-core-stages-rev7.md` section 2). Returns a status.
///
/// **Declared, not built:** answers `STATUS_NOT_IMPLEMENTED` once a core exists (B9's reader fills it).
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn lights_block(which: u32, out_ptr: u32) -> u32 {
    let _ = (which, out_ptr);
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}
