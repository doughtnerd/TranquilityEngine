//! The light lists' glue (task B9: light lists, cluster grid, fog values, probe lookup; `render_core::lights`).
//!
//! The host writes the light, probe and fog volume tables (14 to 16) through `table_column_ptr`, `table_try_alloc` and
//! `log_ptr` like the first five, and the core's lists (`render_core::lights::LightsOut`) are read by the core's own
//! passes in stage (c), from the view uniform's `lights[]`, `cluster_grid` and `light_indices` (section 7's table).
//!
//! **The stage is off by default** and layout revision 6 has no frame flag for it, so the body below is the one export
//! it needs until revision 7 declares the flag (`frame_flags::LIGHTS`); the coordinator adds the export and lists it
//! in `render-abi/src/exports.rs`.

use render_core::lights;

use crate::Instance;

/// `set_lighting(on: u32)` (class A0, not `MAY_GROW`: the columns grow at the next `frame_begin`): turns the light
/// stage on (non-zero) or off. Off, `plan` publishes the default lists and the stage reserves nothing, so the frame
/// is the proof's.
#[allow(dead_code)] // called by the export the coordinator adds
pub(crate) fn set_lighting(instance: &mut Instance, on: u32) {
    lights::set_lighting(&mut instance.core.lights, on != 0);
}
