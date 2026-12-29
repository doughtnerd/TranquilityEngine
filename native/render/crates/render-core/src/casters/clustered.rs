//! Which drawables cast through their clusters this frame, and what of them the shadow plan's cache must hear (task
//! D8b4 of CM3; ruling R133).
//!
//! The clusters draw into a cascade flagged `pass_flags::CLUSTERS` (`crate::clusters::shadow`), and the cascade's
//! own list leaves the drawables flagged `CLUSTERED` out ([`super::cascades`]). This is what joins the two, kept by
//! the stage's row loop, which is the one place that knows a caster's motion:
//!
//! - **Who casts, and who moves** ([`Clustered::list`], published as [`super::CastersOut::cluster_caster`]): each
//!   drawable the loop found among the casters pass's instances flagged `CLUSTERED` (not as its impostor, and not
//!   of a batch the host casts itself) with a material that casts, and whether it is a mover by the cascades'
//!   rule. The clusters' instance records carry the two bits (`clusters::layout::INSTANCE_CASTS`,
//!   `INSTANCE_MOVING`), so a cascade's still view and its moving view take exactly the instances its still and
//!   moving passes would have taken as plain meshes: the cache's decisions, made from this stage's feed, hold for
//!   the clusters as they do for the meshes.
//! - **A caster that changed its way of casting** ([`Clustered::was`]): one that casts through its clusters this
//!   frame and cast as a plain mesh the frame before, or the other way round, is told to the feed as rewritten, so
//!   every kept layer it reaches is drawn again (it holds the caster the old way; the layer drawn now would hold
//!   it twice or not at all).
//!
//! (A kept layer drawn while a page it wanted was out of the pool, ruling R137, is the clusters' own to redraw:
//! their cut counts what a view wanted, `passes/kinds/clusters_early.rs`.)
//!
//! Allocates in [`Clustered::reserve`] alone.

use alloc::vec::Vec;

use render_abi::Status;

/// Bits of a drawable's pair: it casts through its clusters, and it is a mover.
const CASTS: u32 = 1;
const MOVING: u32 = 2;

/// See the module's notes.
#[derive(Debug, Default)]
pub struct Clustered {
    /// Two bits a drawable row ([`CASTS`], [`MOVING`]): this frame's, and the frame before's.
    now: Vec<u32>,
    before: Vec<u32>,
    /// Some bit of `now` (of `before`) is set.
    any: bool,
    any_before: bool,
}

impl Clustered {
    /// Room for `drawables` drawable rows; nothing for a World with no cluster model (`models` 0).
    pub fn reserve(&mut self, drawables: u32, models: u32) -> Status {
        if models == 0 {
            return Status::Ok;
        }
        let words = (drawables as usize).div_ceil(16);
        for list in [&mut self.now, &mut self.before] {
            if list.len() < words {
                if list.try_reserve_exact(words - list.len()).is_err() {
                    return Status::MemoryRefused;
                }
                list.resize(words, 0);
            }
        }
        Status::Ok
    }

    /// Starts a frame: last frame's bits become the frame before's.
    pub fn begin(&mut self) {
        // the frame before's bits are this frame's room once cleared, where any was set
        let stale = self.any_before;
        core::mem::swap(&mut self.now, &mut self.before);
        self.any_before = self.any;
        if stale {
            self.now.fill(0);
        }
        self.any = false;
    }

    /// Drawable row `drawable` casts through its clusters this frame, as a mover or not.
    #[inline]
    pub fn list(&mut self, drawable: u32, moving: bool) {
        if let Some(word) = self.now.get_mut((drawable >> 4) as usize) {
            let bits = CASTS | if moving { MOVING } else { 0 };
            *word |= bits << ((drawable & 15) * 2);
            self.any = true;
        }
    }

    /// Whether drawable row `drawable` cast through its clusters the frame before.
    #[inline]
    pub fn was(&self, drawable: u32) -> bool {
        self.any_before && pair(&self.before, drawable) & CASTS != 0
    }

    /// This frame's bits, for [`super::CastersOut`].
    pub fn words(&self) -> &[u32] {
        &self.now
    }
}

#[inline]
fn pair(words: &[u32], drawable: u32) -> u32 {
    words
        .get((drawable >> 4) as usize)
        .map_or(0, |word| (word >> ((drawable & 15) * 2)) & 3)
}

/// What [`Clustered::list`] said of drawable row `drawable` in `words` ([`Clustered::words`]): `None` when it does
/// not cast through its clusters this frame, else whether it is a mover.
#[inline]
pub fn caster(words: &[u32], drawable: u32) -> Option<bool> {
    let bits = pair(words, drawable);
    (bits & CASTS != 0).then_some(bits & MOVING != 0)
}
