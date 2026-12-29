//! The page's skin palette arena (task W12b): `skin_palette_ptr`'s block with the core's contract
//! (`render-core/src/skin/mod.rs`, which this crate cannot link), so the host's writer (`Palettes.ts`) lays palettes
//! out and copies them here as into the core's. The page skins nothing: the host copies the block into the worker
//! core's own (`protocol.ts`' `palette` upload), which has the same joints at the same places.
//!
//! A joint is [`FLOATS_PER_JOINT`] floats; joint 0 is the header, whose first word is the joints the block holds. The
//! block grows to `Capacities.palette_joints` at `frame_begin` and never shrinks; a joint nothing wrote is the identity.

use render_abi::Status;

/// Floats a joint takes (the core's).
const FLOATS_PER_JOINT: usize = 12;
/// The most joints the block holds: its bytes fit a 32-bit address space (the core's).
const MOST_JOINTS: u32 = u32::MAX / (FLOATS_PER_JOINT as u32 * 4);
const IDENTITY: [f32; FLOATS_PER_JOINT] =
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

/// See the module's documentation.
#[derive(Debug, Default)]
pub struct Palettes {
    joints: Vec<f32>,
}

impl Palettes {
    /// Grows the block to `joints` joints: what the host wrote stays. As it was on a refusal.
    pub fn reserve(&mut self, joints: u32) -> Status {
        let floats = joints as usize * FLOATS_PER_JOINT;
        if floats <= self.joints.len() {
            return Status::Ok;
        }
        if joints > MOST_JOINTS
            || self
                .joints
                .try_reserve_exact(floats - self.joints.len())
                .is_err()
        {
            return Status::MemoryRefused;
        }
        while self.joints.len() < floats {
            self.joints.extend_from_slice(&IDENTITY);
        }
        self.joints[..FLOATS_PER_JOINT].fill(0.0);
        self.joints[0] = f32::from_bits(joints);
        Status::Ok
    }

    /// The header joint's first float; null while the block holds no joint.
    pub fn as_mut_ptr(&mut self) -> *mut f32 {
        if self.joints.is_empty() {
            core::ptr::null_mut()
        } else {
            self.joints.as_mut_ptr()
        }
    }
}
