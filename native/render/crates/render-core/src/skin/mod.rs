//! Skin palettes (task B8; `api-and-models.md` section 3.3's skin arena, `architecture.md` sections 1 and 3.1): the
//! joint matrices each skinned drawable is drawn with. The animation module (`anim-wasm`) stays its own module in
//! stage (b), so its palettes are **copied** into the core's palette arena once a frame (contract A25, ruling R13);
//! the two are linked into one module only if that copy measures over 0.1 ms at p50 (it is timed by
//! `src/engine/render/core/palettes.bench.ts`). The copy is the host's: the two modules have two memories, so the
//! core cannot read the animation module's, and the page copies from one into the other (`Palettes.writePalette`).
//!
//! **The arena** is one block of `Capacities.palette_joints` joints, [`FLOATS_PER_JOINT`] `f32` a joint, at the
//! export `skin_palette_ptr()` (`render-wasm`'s `exports/skin.rs`). [`reserve`] grows it (never shrinks; what the host
//! wrote is kept, at the block's new address) and gives each new joint the identity, so a joint nothing wrote draws
//! the bind pose. The host writes palettes into it between `frame_begin` and `plan` (or before `frame_begin`, into
//! the joints the last one held): it is not a table, so nothing is logged, and a palette written once stays until the
//! host writes it again.
//!
//! **Joint 0 is the arena's header, never a palette's.** Its first word is the arena's joint count as a `u32` (what
//! the last accepted reserve sized it for; the host reads it at `skin_palette_ptr()`, so it never writes past the
//! block whatever a refused `frame_begin` left), its other eleven floats are 0. So a drawable's `skin_palette` (table
//! 1's offset of its palette, in joints) of 0 means it has none, and [`SkinOut::palette`] answers no joints for it.
//!
//! **Where it runs**: last of the stages that read the scene (`architecture.md` section 1: rc-extract ends with the
//! palettes), after the caster stage, before the passes. [`run`] publishes the arena for the passes of stage (c),
//! which read a skinned drawable's joints at `skin_palette × FLOATS_PER_JOINT`; it copies nothing and allocates
//! nothing.

use alloc::vec::Vec;

use render_abi::{Capacities, Status};

use crate::published::Published;
use crate::FrameContext;

/// Floats a joint takes in the palette arena: a 3×4 matrix (the last row of an affine matrix, `0 0 0 1`, is not
/// stored; section 3.3's "12 floats a joint (3×4)"). Row-major, as the animation module writes its skinning matrices
/// (model × inverse bind; ADR 0370, D10) and `SkinHost.writePalette` takes them: `m00 m01 m02 tx`, then the second
/// and the third row.
pub const FLOATS_PER_JOINT: u32 = 12;

/// Joints at the arena's start that are not a palette's: the header (see the module's head). A palette's offset is
/// at least this.
pub const HEADER_JOINTS: u32 = 1;

/// The most joints the arena holds: its bytes must fit a 32-bit address space (the module's memory). A reserve
/// asking more is refused.
pub const MOST_JOINTS: u32 = u32::MAX / (FLOATS_PER_JOINT * 4);

/// A joint nothing has written: the identity, so it draws the bind pose.
const IDENTITY: [f32; FLOATS_PER_JOINT as usize] =
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

/// The stage's state: the palette arena.
#[derive(Debug, Default)]
pub struct SkinState {
    /// `joints × FLOATS_PER_JOINT` floats: the header joint, then the palettes.
    arena: Vec<f32>,
    /// Joints the arena holds (what the last accepted reserve asked; 0 before the first that asked any).
    joints: u32,
}

/// What [`run`] publishes for the passes. Valid until the next `frame_begin`.
///
/// **The arena's unit is the joint.** A drawable's `skin_palette` (table 1, host-written) is the palette's first
/// joint in the arena, so its floats start at `skin_palette × FLOATS_PER_JOINT`; a palette always starts on a joint,
/// and a `u32` of joints reaches twelve times as far as one of floats. 0 is no palette (joint 0 is the header).
#[derive(Clone, Copy, Debug, Default)]
pub struct SkinOut {
    /// The palette arena: `joints × FLOATS_PER_JOINT` floats, the header joint first. The translations are in the
    /// skeleton's model space (the drawable's `world` places it).
    pub palettes: Published<f32>,
    /// Joints in the arena this frame, the header's included.
    pub joints: u32,
    /// Bytes the host copied into the arena this frame (`paletteBytes`, the number R13's link decision is measured
    /// by). **0 at layout revision 7:** the copy is the host's and no field carries its count to the core yet (the
    /// page counts it, `Palettes.copiedBytes`; B8's report asks for the field).
    pub copied_bytes: u32,
}

impl SkinOut {
    /// The palette that starts at joint `first` and has `joints` joints: `joints × FLOATS_PER_JOINT` floats, or
    /// none when `first` is the header's (0: no palette) or the arena does not hold all of it.
    ///
    /// # Safety
    ///
    /// As [`Published::get`]: between the `plan` that published it and the next `frame_begin`.
    pub unsafe fn palette(&self, first: u32, joints: u32) -> &[f32] {
        if first < HEADER_JOINTS {
            return &[];
        }
        let start = first as usize * FLOATS_PER_JOINT as usize;
        let end = start + joints as usize * FLOATS_PER_JOINT as usize;
        // SAFETY: the caller's.
        unsafe { self.palettes.get() }
            .get(start..end)
            .unwrap_or(&[])
    }
}

/// Grows the arena to `capacities.palette_joints` joints (never shrinks): the joints it held keep what the host
/// wrote, the new ones are the identity, and the header names the new count. On a refusal
/// ([`Status::MemoryRefused`]: more than [`MOST_JOINTS`], or the allocator said no) the arena is as it was.
pub fn reserve(state: &mut SkinState, capacities: &Capacities) -> Status {
    let want = capacities.palette_joints;
    if want <= state.joints {
        return Status::Ok;
    }
    if want > MOST_JOINTS {
        return Status::MemoryRefused;
    }
    let floats = want as usize * FLOATS_PER_JOINT as usize;
    if state
        .arena
        .try_reserve_exact(floats - state.arena.len())
        .is_err()
    {
        return Status::MemoryRefused;
    }
    while state.arena.len() < floats {
        state.arena.extend_from_slice(&IDENTITY);
    }
    state.arena[..FLOATS_PER_JOINT as usize].fill(0.0);
    state.arena[0] = f32::from_bits(want);
    state.joints = want;
    Status::Ok
}

/// The arena's first float (the header joint's), or null while it holds no joint. What `skin_palette_ptr` answers;
/// stale after the next `frame_begin`.
pub fn arena_ptr(state: &mut SkinState) -> *mut f32 {
    if state.arena.is_empty() {
        core::ptr::null_mut()
    } else {
        state.arena.as_mut_ptr()
    }
}

/// One frame's palettes: publishes the arena as the host left it. Copies nothing, allocates nothing.
pub fn run(state: &mut SkinState, frame: &mut FrameContext) {
    frame.skin = SkinOut {
        palettes: Published::of(&state.arena),
        joints: state.joints,
        copied_bytes: 0,
    };
}
