//! The skin palettes' glue (task B8; `render_core::skin`).
//!
//! The host copies each frame's palettes from the animation module's memory into the core's palette arena (contract
//! A25, R13). Layout revision 7 declares what that needs (`docs/plans/2026-12-render-core-stages-rev7.md`):
//! `Capacities.palette_joints` sizes the arena (12 floats a joint, `skin::reserve`) and `skin_palette_ptr` finds it.
//! Joint 0 is the arena's header: its first word is the joints the arena holds, as a `u32`.

use render_core::{address, skin};

use crate::with;

/// `skin_palette_ptr() -> u32` (A0): the palette arena's address (`palette_joints × 12` `f32`, the header joint
/// first), 0 while there is none (no core, or no `frame_begin` that asked for a joint yet). Stale after the next
/// `frame_begin`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn skin_palette_ptr() -> u32 {
    with(0, |i| address(skin::arena_ptr(&mut i.core.skin)))
}

#[cfg(test)]
mod tests {
    use render_core::{frame, Capacities, FrameSettings, Status};

    use super::*;

    #[test]
    fn the_address_is_the_arena_the_last_frame_begin_sized_and_0_before() {
        assert_eq!(skin_palette_ptr(), 0, "no core");
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());
        assert_eq!(skin_palette_ptr(), 0, "no frame_begin yet");
        let begin = |joints: u32| {
            let capacities = Capacities {
                palette_joints: joints,
                ..Capacities::default()
            };
            with(Status::NotInitialised, |i| {
                frame::frame_begin(&mut i.core, &capacities, &FrameSettings::default())
            })
        };
        assert_eq!(begin(0), Status::Ok);
        assert_eq!(skin_palette_ptr(), 0, "a frame that asked no joint");
        assert_eq!(begin(40), Status::Ok);
        let arena = with(core::ptr::null_mut(), |i| skin::arena_ptr(&mut i.core.skin));
        assert!(!arena.is_null());
        assert_eq!(skin_palette_ptr(), address(arena));
        // SAFETY: the arena holds 40 joints until the next frame_begin; its first word is the header.
        assert_eq!(unsafe { arena.cast::<u32>().read() }, 40);
        crate::core_dispose();
        assert_eq!(skin_palette_ptr(), 0, "the core is gone");
    }
}
