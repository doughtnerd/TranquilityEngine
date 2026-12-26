//! The core frame's caster feed for the shadow plan's cascade cache (task J1): the boxes of the still casters that came,
//! went or changed and of the casters that move, from the casters stage's own classification **in the frame it is
//! made**, so the plan that runs after it (`frame.rs`) decides each cascade on the same frame as Babylon's path.
//!
//! **Babylon's rule** (`render/babylon/cascadeCache.ts`' `CasterWatch.read`, run each frame before the map draws, with
//! `render/lights/casterMotion.ts`' mover rule): a still caster's box is a changed box when it is first seen (a first
//! sight counts as settled), when it becomes still, and when its material changes; the box it stood in when it became
//! still is a changed box when it starts moving, when its material changes and when it is gone from the list. A
//! moving caster's box is a mover, every frame it moves. The mover rule itself is the casters stage's (`owners.rs`,
//! the same rule); this file only follows each casting drawable from frame to frame:
//!
//! - **moving** now: the box it stood in, if it was still last frame (it starts moving), then its box as a mover;
//! - **still** now: its box, if it was not listed still last frame (new, back, or settled); if it was, both its old box
//!   and its box when it moved this frame (a settle time of 0 makes no mover), its batch row changed (another level:
//!   Babylon's another mesh, gone and first seen), or its batch, mesh or material was written (`newMaterial`);
//! - listed still last frame and not this frame, or freed: the box it stood in.
//!
//! The boxes go to the planner's feed (`render_plan::shadows::CasterFeed`), which counts what it has no room for as
//! an overflow (every cascade drawn again). Work: one record a casting drawable read and written once a frame, and the
//! list of last frame's still ones walked once; nothing else. **Memory:** [`Motion::reserve`]; nothing after.

use alloc::vec::Vec;

use render_plan::shadows::CasterFeed;

use super::ids::grow;
use crate::Status;

/// What is kept of a casting drawable, by its row.
#[derive(Clone, Copy, Debug)]
struct Seen {
    /// The stage's frame count when it was last listed (0: never, or freed since).
    at: u32,
    /// It was still then.
    still: bool,
    /// Its batch row then, and the box it stood in while still (world `min xyz, max xyz`).
    batch: u32,
    bounds: [f32; 6],
}

const UNSEEN: Seen = Seen {
    at: 0,
    still: false,
    batch: 0,
    bounds: [0.0; 6],
};

/// The feed's kept state (in `CastersState`).
#[derive(Debug, Default)]
pub(super) struct Motion {
    seen: Vec<Seen>,
    /// The drawable rows listed still last frame, and this frame's.
    still: Vec<u32>,
    next: Vec<u32>,
    /// Whether the last frame was followed (the feed was made): the first frame after one that was not treats every
    /// caster as new.
    followed: u32,
}

/// One casting instance as the stage's row loop sees it.
#[derive(Clone, Copy, Debug)]
pub(super) struct Instance {
    pub drawable: u32,
    pub batch: u32,
    /// The mover rule's answer this frame.
    pub moving: bool,
    /// Its matrix or mesh was written this frame.
    pub moved: bool,
    /// Its batch, the batch's mesh or the batch's material was written this frame.
    pub rewritten: bool,
    pub bounds: [f32; 6],
}

impl Motion {
    /// Grows the kept records to `drawables` rows and the lists to `instances` entries.
    pub fn reserve(&mut self, drawables: u32, instances: u32) -> Status {
        let fits = grow(&mut self.seen, drawables as usize, UNSEEN).is_ok()
            && self
                .still
                .try_reserve_exact((instances as usize).saturating_sub(self.still.len()))
                .is_ok()
            && self
                .next
                .try_reserve_exact((instances as usize).saturating_sub(self.next.len()))
                .is_ok();
        if fits {
            Status::Ok
        } else {
            Status::MemoryRefused
        }
    }

    /// A frame's feed starts (`tick` the stage's frame count): `feed` emptied, the rows `freed` this frame give the
    /// boxes they stood still in.
    pub fn begin(&mut self, tick: u32, freed: &[u32], feed: &mut CasterFeed) {
        feed.clear();
        if self.followed != tick.wrapping_sub(1) {
            // a frame was not followed: nothing kept is known to be last frame's
            for &row in &self.still {
                if let Some(seen) = self.seen.get_mut(row as usize) {
                    seen.at = 0;
                }
            }
            self.still.clear();
        }
        self.followed = tick;
        let last = tick.wrapping_sub(1);
        for &row in freed {
            if let Some(seen) = self.seen.get_mut(row as usize) {
                if seen.still && seen.at == last {
                    feed.changed(seen.bounds);
                }
                *seen = UNSEEN;
            }
        }
        self.next.clear();
    }

    /// One casting instance of the casters pass, in its order.
    pub fn instance(&mut self, tick: u32, c: &Instance, feed: &mut CasterFeed) {
        let Some(seen) = self.seen.get_mut(c.drawable as usize) else {
            // past the kept rows: told as a mover (drawn over every frame), never kept
            feed.mover(c.bounds);
            return;
        };
        if seen.at == tick {
            // the drawable's second copy this frame (a crossfade's other level, a fade batch: a mover)
            if c.moving {
                feed.mover(c.bounds);
            }
            return;
        }
        let was_still = seen.still && seen.at == tick.wrapping_sub(1);
        seen.at = tick;
        if c.moving {
            if was_still {
                feed.changed(seen.bounds);
            }
            feed.mover(c.bounds);
            seen.still = false;
            return;
        }
        if !was_still {
            feed.changed(c.bounds);
        } else if c.moved || c.rewritten || seen.batch != c.batch {
            feed.changed(seen.bounds);
            feed.changed(c.bounds);
        }
        seen.still = true;
        seen.batch = c.batch;
        seen.bounds = c.bounds;
        if self.next.len() < self.next.capacity() {
            self.next.push(c.drawable);
        } else {
            // no room to follow it: it will read as new next frame, a box told twice (a redraw), never one missed
            seen.still = false;
        }
    }

    /// The frame's feed ends: the still casters of last frame not listed this frame give the boxes they stood in.
    pub fn end(&mut self, tick: u32, feed: &mut CasterFeed) {
        for &row in &self.still {
            if let Some(seen) = self.seen.get_mut(row as usize) {
                if seen.at != tick && seen.still {
                    feed.changed(seen.bounds);
                    seen.still = false;
                }
            }
        }
        core::mem::swap(&mut self.still, &mut self.next);
    }
}
