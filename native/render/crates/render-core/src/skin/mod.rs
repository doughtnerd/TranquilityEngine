//! Skin palettes (task B8; `api-and-models.md` section 3.3's skin arena, `architecture.md` sections 1 and 3.1): the
//! joint matrices each skinned drawable is drawn with. The animation module (`anim-wasm`) stays its own module in
//! stage (b), so its palettes are **copied** into the core's palette arena once a frame (contract A25, ruling R13),
//! with a count of the bytes (`paletteBytes`); the two are linked into one module only if that copy measures over
//! 0.1 ms at p50. B8's test is that the palettes equal the animation module's output.
//!
//! **Seam T3: a stub.** [`run`] publishes [`SkinOut::default`]: no palette. Nothing reads it yet. Filled by B8.
//!
//! **Where it runs**: last of the stages that read the scene (`architecture.md` section 1: rc-extract ends with the
//! palettes), after the caster stage, before the passes, so it covers exactly the skinned rows the lists drew.
//!
//! **Declared by layout revision 7, not yet filled:** the arena's size is `Capacities.palette_joints` (joints, at
//! [`FLOATS_PER_JOINT`] floats a joint) and its address the export `skin_palette_ptr() -> u32` (class A0; 0 while
//! there is no arena). Both are B8's to fill in wave 4: [`reserve`] sizes the arena from `palette_joints`, and the
//! export's body (`render-wasm`'s `exports/skin.rs`, a stub returning 0 today) gives its address.

use render_abi::{Capacities, Status};

use crate::published::Published;
use crate::FrameContext;

/// Floats a joint takes in the palette arena: a 3×4 matrix (the last row of an affine matrix, `0 0 0 1`, is not
/// stored; section 3.3's "12 floats a joint (3×4)"). The order of the twelve is B8's, as the skinning shader reads
/// them.
pub const FLOATS_PER_JOINT: u32 = 12;

/// The stage's scratch. Empty until B8, which keeps the palette arena here (or in the scene, if B8 makes it a table).
#[derive(Debug, Default)]
pub struct SkinState {}

/// What [`run`] publishes for the passes. Valid until the next `frame_begin`.
///
/// **The arena's unit is the joint.** A drawable's `skin_palette` (table 1, host-written) is the palette's first
/// joint in the arena, so its floats start at `skin_palette × FLOATS_PER_JOINT`; a palette always starts on a joint,
/// and a `u32` of joints reaches twelve times as far as one of floats. *(Chosen by seam T3: the layout says only
/// "offset into the skin palette arena"; B8 may choose floats instead, and then changes this doc and the host's
/// writer together.)*
#[derive(Clone, Copy, Debug, Default)]
pub struct SkinOut {
    /// The palette arena: `joints × FLOATS_PER_JOINT` floats, origin-relative metres for the translations (as
    /// `Drawable.world`). Empty until B8.
    pub palettes: Published<f32>,
    /// Joints in the arena this frame.
    pub joints: u32,
    /// Bytes copied into the arena this frame (`paletteBytes`, the number R13's link decision is measured by).
    pub copied_bytes: u32,
    /// Skinned drawables whose palettes were read this frame.
    pub skinned: u32,
}

impl SkinOut {
    /// The palette that starts at joint `first` and has `joints` joints: `joints × FLOATS_PER_JOINT` floats, or
    /// none when the arena does not hold all of it.
    ///
    /// # Safety
    ///
    /// As [`Published::get`]: between the `plan` that published it and the next `frame_begin`.
    pub unsafe fn palette(&self, first: u32, joints: u32) -> &[f32] {
        let start = first as usize * FLOATS_PER_JOINT as usize;
        let end = start + joints as usize * FLOATS_PER_JOINT as usize;
        // SAFETY: the caller's.
        unsafe { self.palettes.get() }
            .get(start..end)
            .unwrap_or(&[])
    }
}

/// Grows the stage's scratch to `capacities`. Nothing until B8, which grows the arena to the size it declares.
pub fn reserve(_state: &mut SkinState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// One frame's palettes. Filled by B8; until then publishes [`SkinOut::default`]. Allocates nothing.
pub fn run(_state: &mut SkinState, frame: &mut FrameContext) {
    frame.skin = SkinOut::default();
}
