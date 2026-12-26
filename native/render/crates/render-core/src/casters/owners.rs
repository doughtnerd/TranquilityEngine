//! What the casters stage keeps for a drawable row between frames, and the one loop that changes it: over the rows
//! the frame's log names, never over every row.
//!
//! **The mover rule** is today's (`lights/casterMotion.ts`, which `meshBatches.ts`'s `settle` and the virtual shadow
//! maps' feed share): a caster is moving while it moved within its settle frames, and one first seen counts as
//! settled. One that moves again after it settled is given twice as long each time, up to 16 times
//! `FrameSettings.settle_frames`, so one that fidgets stays a mover instead of leaving and joining the still casters
//! over and over. Here a frame is one run of the stage.
//!
//! **The local maps' rule** is another (`localShadows.ts`' `SETTLE_FRAMES`, task C19): a point or spot light's map
//! counts a caster as a mover while it moved within `settle_frames` frames, never doubled. [`Owner::moved_at`] keeps
//! when it last moved, for that rule (`super::local_moving`).
//!
//! **Moved** means the matrix written this frame is not the one the row had (`prev_world`, which the scene keeps for
//! every row, R36): a write of the same matrix is not a move, as in the feed today (ADR 0812). On a frame the render
//! origin changed, every matrix is written again in the new space; a row is then where it was when its matrix is the
//! old one less the origin's move, to a millimetre of its place (`virtualShadowCasters.ts`'s `samePlace`).

use render_abi::drawable_flags;

use super::ids::NONE;

/// The row was read from the log before: a later write of its matrix can be a move.
pub(super) const SEEN: u8 = 1;
/// Its matrix mirrors (a negative determinant).
pub(super) const MIRRORED: u8 = 2;
/// Its vertices move whatever its matrix does (skinned, a material that moves the silhouette).
pub(super) const ALWAYS: u8 = 4;

/// The drawable's flags that make it a mover always. Not `drawable_flags::FADE`: it says the drawable can crossfade
/// (the layout's revision 2), which nearly every drawable can. One that is crossfading draws in its levels' fade
/// batches, and `batch_flags::FADE` makes those rows movers (`virtualShadowCasters.ts`'s `fadesIn`).
const ALWAYS_FLAGS: u16 = drawable_flags::SKINNED | drawable_flags::SHADOW_MOVES;

/// How many times a settle time doubles: 16 times the base at most (`settleAgain`).
const MOST_DOUBLED: u8 = 4;

/// How far (world units) a matrix written on a frame the origin moved may sit from where the move put it and still
/// be the same place (`SAME_PLACE`).
const SAME_PLACE: f64 = 1e-3;

/// What is kept for a drawable row. Read together for every casting instance, so stored together.
#[derive(Clone, Copy, Debug)]
#[repr(C)]
pub(super) struct Owner {
    /// The id of its first submesh's caster; [`NONE`] until it is first listed.
    pub head: u32,
    /// The stage's frame count from which it is still; it moves by its own motion before it.
    pub quiet_from: u32,
    /// The stage's frame count when the log last named its matrix or its mesh.
    pub changed: u32,
    /// The stage's frame count when its matrix last moved; 0: never since it was first seen (counts as settled).
    pub moved_at: u32,
    /// How many times its settle time was doubled.
    pub doubled: u8,
    /// [`SEEN`], [`MIRRORED`], [`ALWAYS`].
    pub bits: u8,
}

/// A row that holds no drawable.
pub(super) const EMPTY: Owner = Owner {
    head: NONE,
    quiet_from: 0,
    changed: 0,
    moved_at: 0,
    doubled: 0,
    bits: 0,
};

/// The frame's written drawables and the columns the loop reads for them.
pub(super) struct Log<'a> {
    pub rows: &'a [u32],
    pub masks: &'a [u8],
    pub flags: &'a [u16],
    pub world: &'a [[f32; 16]],
    pub prev_world: &'a [[f32; 16]],
    /// The mask bits of the groups `world`, `mesh` and `flags` are in.
    pub transform: u8,
    pub mesh: u8,
    pub flag_group: u8,
}

/// The sign of the upper 3 × 3 of a column-major matrix: negative mirrors (`determinant3`).
#[inline]
fn mirrors(m: &[f32; 16]) -> bool {
    let det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5]);
    det < 0.0
}

/// Whether `now` is the matrix `before` was. `shift`: the render origin moved by it this frame (new less old), so
/// the same place has its translation less the shift, to [`SAME_PLACE`].
#[inline]
fn same(before: &[f32; 16], now: &[f32; 16], shift: Option<&[f64; 3]>) -> bool {
    let Some(shift) = shift else {
        // value for value: -0 is 0, and a NaN is never the same
        return before == now;
    };
    for k in 0..16 {
        let place = (12..15).contains(&k);
        let was = if place {
            (f64::from(before[k]) - shift[k - 12]) as f32
        } else {
            before[k]
        };
        if was == now[k] {
            continue;
        }
        // a NaN is near nothing
        let near = (f64::from(was) - f64::from(now[k])).abs() <= SAME_PLACE;
        if !(place && near) {
            return false;
        }
    }
    true
}

/// Reads the frame's log into the kept rows: which mirror, which always move, which moved and for how long they now
/// count as moving, and which had their matrix or mesh written (`changed = tick`).
pub(super) fn read(
    owners: &mut [Owner],
    log: &Log<'_>,
    tick: u32,
    settle: u16,
    shift: Option<&[f64; 3]>,
) {
    for (&row, &mask) in log.rows.iter().zip(log.masks) {
        let at = row as usize;
        let (Some(owner), Some(&flags), Some(world), Some(prev_world)) = (
            owners.get_mut(at),
            log.flags.get(at),
            log.world.get(at),
            log.prev_world.get(at),
        ) else {
            continue;
        };
        let seen = owner.bits & SEEN != 0;
        if mask & log.flag_group != 0 || !seen {
            owner.bits &= !ALWAYS;
            if flags & ALWAYS_FLAGS != 0 {
                owner.bits |= ALWAYS;
            }
        }
        if mask & log.transform != 0 || !seen {
            owner.bits &= !MIRRORED;
            if mirrors(world) {
                owner.bits |= MIRRORED;
            }
        }
        if mask & log.transform != 0 && seen && !same(prev_world, world, shift) {
            // one that was still is given twice as long; one still settling keeps what it has
            let still = owner.quiet_from < tick && owner.bits & ALWAYS == 0;
            if still && owner.doubled < MOST_DOUBLED {
                owner.doubled += 1;
            }
            owner.quiet_from = tick.saturating_add(u32::from(settle) << owner.doubled);
            owner.moved_at = tick;
        }
        if mask & (log.transform | log.mesh) != 0 {
            owner.changed = tick;
        }
        owner.bits |= SEEN;
    }
}

/// Reads every live row the log was never read for: whether it mirrors and whether it always moves. Such a row
/// counts as first seen, so as settled.
pub(super) fn catch_up(owners: &mut [Owner], flags: &[u16], world: &[[f32; 16]]) {
    for ((owner, &flags), world) in owners.iter_mut().zip(flags).zip(world).skip(1) {
        if flags & drawable_flags::LIVE == 0 || owner.bits & SEEN != 0 {
            continue;
        }
        owner.bits = SEEN;
        if flags & ALWAYS_FLAGS != 0 {
            owner.bits |= ALWAYS;
        }
        if mirrors(world) {
            owner.bits |= MIRRORED;
        }
    }
}
