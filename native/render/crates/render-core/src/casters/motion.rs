//! The core frame's caster feed for the shadow plan's caches (task J1): the boxes of the still casters that came,
//! went or changed and of the casters that move, from the casters stage's own classification **in the frame it is
//! made**, so the plan that runs after it (`frame.rs`) decides each cascade and each local face on the same frame as
//! Babylon's path.
//!
//! **Babylon's rule for the cascades** (`render/babylon/cascadeCache.ts`' `CasterWatch.read`, run each frame before
//! the map draws, with `render/lights/casterMotion.ts`' mover rule): a still caster's box is a changed box when it is
//! first seen (a first sight counts as settled), when it becomes still, and when its material changes; the box it
//! stood in when it became still is a changed box when it starts moving, when its material changes and when it is gone
//! from the list. A moving caster's box is a mover, every frame it moves. The mover rule itself is the casters stage's
//! (`owners.rs`, the same rule); this file only follows each casting drawable from frame to frame:
//!
//! - **moving** now: the box it stood in, if it was still last frame (it starts moving), then its box as a mover;
//! - **still** now: its box, if it was not listed still last frame (new, back, or settled); if it was, both its old box
//!   and its box when it moved this frame (a settle time of 0 makes no mover), its batch row changed (another level:
//!   Babylon's another mesh, gone and first seen), or its batch, mesh or material was written (`newMaterial`);
//! - listed still last frame and not this frame, or freed: the box it stood in.
//!
//! **The local maps' rule** (`render/babylon/localShadows.ts`' `localShadowFrame`, task C19): the same, by the local
//! maps' own mover rule (moved within `settle_frames` frames, never doubled: `owners.rs`), into the feed's local
//! lists; and for a map that keeps no still casters apart (a spot light's), whose key is every caster in reach with its
//! matrix's version, the boxes where a caster is touched this frame: where it came, where it went, both its boxes when
//! it moved (or its batch, mesh or material was written), and every frame the box of one that always moves.
//!
//! The boxes go to the planner's feed (`render_plan::shadows::CasterFeed`), which counts what it has no room for as
//! an overflow (every layer drawn again). Work: one record a casting drawable read and written once a frame, and the
//! list of last frame's ones walked once; nothing else. **Memory:** [`Motion::reserve`]; nothing after.

use alloc::vec::Vec;

use render_plan::shadows::CasterFeed;

use super::ids::grow;
use crate::Status;

/// What is kept of a casting drawable, by its row.
#[derive(Clone, Copy, Debug)]
struct Seen {
    /// The stage's frame count when it was last listed (0: never, or freed since).
    at: u32,
    /// It was still then, by the cascades' rule and by the local maps'.
    still: bool,
    local_still: bool,
    /// Its batch row then, and the box it stood in while still by each rule (world `min xyz, max xyz`).
    batch: u32,
    bounds: [f32; 6],
    local_bounds: [f32; 6],
    /// Its box then, still or moving.
    last: [f32; 6],
}

const UNSEEN: Seen = Seen {
    at: 0,
    still: false,
    local_still: false,
    batch: 0,
    bounds: [0.0; 6],
    local_bounds: [0.0; 6],
    last: [0.0; 6],
};

/// The feed's kept state (in `CastersState`).
#[derive(Debug, Default)]
pub(super) struct Motion {
    seen: Vec<Seen>,
    /// The drawable rows listed last frame, and this frame's.
    listed: Vec<u32>,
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
    /// The mover rule's answer this frame, the cascades' and the local maps'.
    pub moving: bool,
    pub local_moving: bool,
    /// It always moves (skinned, a crossfade, `shadow_moves`).
    pub always: bool,
    /// Moved to another place this frame and still at once: a settle time of 0.
    pub moved: bool,
    /// Its matrix moved this frame.
    pub moved_now: bool,
    /// Its batch, the batch's mesh or one of the batch's materials was written this frame.
    pub rewritten: bool,
    pub bounds: [f32; 6],
}

/// Which of the feed's lists one rule's boxes go to.
#[derive(Clone, Copy)]
enum Rule {
    Cascades,
    Local,
}

impl Rule {
    fn changed(self, feed: &mut CasterFeed, b: [f32; 6]) {
        match self {
            Rule::Cascades => feed.changed(b),
            Rule::Local => feed.local_changed(b),
        }
    }

    fn mover(self, feed: &mut CasterFeed, b: [f32; 6]) {
        match self {
            Rule::Cascades => feed.mover(b),
            Rule::Local => feed.local_mover(b),
        }
    }
}

/// One rule's step for a caster listed this frame (the module's notes): `still` and `bounds` its kept state by that
/// rule, `was_still` whether it was listed still last frame.
fn classify(
    rule: Rule,
    feed: &mut CasterFeed,
    c: &Instance,
    moving: bool,
    was_still: bool,
    batch_changed: bool,
    still: &mut bool,
    bounds: &mut [f32; 6],
) {
    if moving {
        if was_still {
            rule.changed(feed, *bounds);
        }
        rule.mover(feed, c.bounds);
        *still = false;
        return;
    }
    if !was_still {
        rule.changed(feed, c.bounds);
    } else if c.moved || c.rewritten || batch_changed {
        rule.changed(feed, *bounds);
        rule.changed(feed, c.bounds);
    }
    *still = true;
    *bounds = c.bounds;
}

impl Motion {
    /// Grows the kept records to `drawables` rows and the lists to `instances` entries.
    pub fn reserve(&mut self, drawables: u32, instances: u32) -> Status {
        let fits = grow(&mut self.seen, drawables as usize, UNSEEN).is_ok()
            && self
                .listed
                .try_reserve_exact((instances as usize).saturating_sub(self.listed.len()))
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

    /// The boxes a caster listed last frame and gone now gives: where it stood still by each rule, where it was.
    fn gone(seen: &Seen, feed: &mut CasterFeed) {
        if seen.still {
            feed.changed(seen.bounds);
        }
        if seen.local_still {
            feed.local_changed(seen.local_bounds);
        }
        feed.touched(seen.last);
    }

    /// A frame's feed starts (`tick` the stage's frame count): `feed` emptied, the rows whose caster of last frame is
    /// `gone` (freed this frame, or holding another one now) give the boxes they stood in.
    pub fn begin<'a>(&mut self, tick: u32, gone: impl Iterator<Item = &'a u32>, feed: &mut CasterFeed) {
        feed.clear();
        if self.followed != tick.wrapping_sub(1) {
            // a frame was not followed: nothing kept is known to be last frame's
            for &row in &self.listed {
                if let Some(seen) = self.seen.get_mut(row as usize) {
                    seen.at = 0;
                }
            }
            self.listed.clear();
        }
        self.followed = tick;
        let last = tick.wrapping_sub(1);
        for &row in gone {
            if let Some(seen) = self.seen.get_mut(row as usize) {
                if seen.at == last {
                    Self::gone(seen, feed);
                }
                *seen = UNSEEN;
            }
        }
        self.next.clear();
    }

    /// One casting instance of the casters pass, in its order.
    pub fn instance(&mut self, tick: u32, c: &Instance, feed: &mut CasterFeed) {
        let Some(seen) = self.seen.get_mut(c.drawable as usize) else {
            // past the kept rows: told as a mover (drawn over every frame) and touched, never kept
            feed.mover(c.bounds);
            feed.local_mover(c.bounds);
            feed.touched(c.bounds);
            return;
        };
        if seen.at == tick {
            // the drawable's second copy this frame (a crossfade's other level, a fade batch: a mover)
            if c.moving {
                feed.mover(c.bounds);
            }
            if c.local_moving {
                feed.local_mover(c.bounds);
            }
            if c.always {
                feed.touched(c.bounds);
            }
            return;
        }
        let listed = seen.at == tick.wrapping_sub(1);
        seen.at = tick;
        let batch_changed = seen.batch != c.batch;
        // a map that keeps no still casters apart: every caster in its key, with its matrix's version
        if !listed {
            feed.touched(c.bounds);
        } else if c.always || c.moved_now || c.rewritten || batch_changed {
            feed.touched(seen.last);
            feed.touched(c.bounds);
        }
        classify(
            Rule::Cascades,
            feed,
            c,
            c.moving,
            listed && seen.still,
            batch_changed,
            &mut seen.still,
            &mut seen.bounds,
        );
        classify(
            Rule::Local,
            feed,
            c,
            c.local_moving,
            listed && seen.local_still,
            batch_changed,
            &mut seen.local_still,
            &mut seen.local_bounds,
        );
        seen.batch = c.batch;
        seen.last = c.bounds;
        if self.next.len() < self.next.capacity() {
            self.next.push(c.drawable);
        } else {
            // no room to follow it: it will read as new next frame, a box told twice (a redraw), never one missed
            seen.still = false;
            seen.local_still = false;
        }
    }

    /// The frame's feed ends: the casters of last frame not listed this frame give the boxes they stood in.
    pub fn end(&mut self, tick: u32, feed: &mut CasterFeed) {
        for &row in &self.listed {
            if let Some(seen) = self.seen.get_mut(row as usize) {
                if seen.at != tick && seen.at != 0 {
                    Self::gone(seen, feed);
                    seen.still = false;
                    seen.local_still = false;
                    seen.at = 0;
                }
            }
        }
        core::mem::swap(&mut self.listed, &mut self.next);
    }
}
