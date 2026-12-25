//! The skin palettes' glue (task B8; `render_core::skin`).
//!
//! The host copies each frame's palettes from the animation module's memory into the core's palette arena (contract
//! A25, R13). Layout revision 7 declares what that needs (`docs/plans/2026-12-render-core-stages-rev7.md`):
//! `Capacities.palette_joints` sizes the arena (12 floats a joint) and `skin_palette_ptr` finds it.
//!
//! **Declared, not built:** `skin_palette_ptr` answers 0 (no arena) until B8 sizes the arena in `skin::reserve` and
//! returns its address here.

use crate::with;

/// `skin_palette_ptr() -> u32` (A0): the palette arena's address (`palette_joints × 12` `f32`), 0 while there is none.
/// Stale after the next `frame_begin`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn skin_palette_ptr() -> u32 {
    with(0, |_| 0)
}
