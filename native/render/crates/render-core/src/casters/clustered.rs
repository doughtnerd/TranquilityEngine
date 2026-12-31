//! Which drawables cast through their clusters this frame, and what of them the shadow plan's cache must hear (tasks
//! D8b4 of CM3 and K49 of CM4; ruling R133).
//!
//! The clusters draw into a shadow row flagged `pass_flags::CLUSTERS`, a cascade's or a local light's
//! (`crate::clusters::shadow`), and the row's own list leaves the drawables flagged `CLUSTERED` out
//! ([`super::cascades`]). This is what joins the two, kept by the stage's row loop, which is the one place that knows a
//! caster's motion:
//!
//! - **Who casts, and who moves** ([`Clustered::list`], published as [`super::CastersOut::cluster_caster`]): each
//!   drawable the loop found among the casters pass's instances flagged `CLUSTERED` (not as its impostor, and not
//!   of a batch the host casts itself) with a material that casts, and whether it is a mover by the cascades'
//!   rule and by the local maps'. The clusters' instance records carry the three bits
//!   (`clusters::layout::INSTANCE_CASTS`, `INSTANCE_MOVING`, `INSTANCE_LOCAL_MOVING`), so a map's still view and its
//!   moving view take exactly the instances its still and moving passes would have taken as plain meshes: the cache's
//!   decisions, made from this stage's feed, hold for the clusters as they do for the meshes.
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

/// Bits of a drawable's four: it casts through its clusters, and it is a mover by the cascades' rule and by the local
/// maps'.
const CASTS: u32 = 1;
const MOVING: u32 = 2;
const LOCAL_MOVING: u32 = 4;

/// How a drawable that casts through its clusters moves: by the cascades' rule (moved within the settle frames, doubled
/// for one seen moving again) and by the local maps' (never doubled). One that always moves does by both.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Moves {
    pub cascades: bool,
    pub local: bool,
}

/// See the module's notes.
#[derive(Debug, Default)]
pub struct Clustered {
    /// Four bits a drawable row ([`CASTS`], [`MOVING`], [`LOCAL_MOVING`]): this frame's, and the frame before's.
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
        let words = (drawables as usize).div_ceil(8);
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

    /// Drawable row `drawable` casts through its clusters this frame, and moves so.
    #[inline]
    pub fn list(&mut self, drawable: u32, moves: Moves) {
        if let Some(word) = self.now.get_mut((drawable >> 3) as usize) {
            let bits = CASTS | u32::from(moves.cascades) * MOVING | u32::from(moves.local) * LOCAL_MOVING;
            *word |= bits << ((drawable & 7) * 4);
            self.any = true;
        }
    }

    /// Whether drawable row `drawable` cast through its clusters the frame before.
    #[inline]
    pub fn was(&self, drawable: u32) -> bool {
        self.any_before && of(&self.before, drawable) & CASTS != 0
    }

    /// This frame's bits, for [`super::CastersOut`].
    pub fn words(&self) -> &[u32] {
        &self.now
    }
}

#[inline]
fn of(words: &[u32], drawable: u32) -> u32 {
    words
        .get((drawable >> 3) as usize)
        .map_or(0, |word| (word >> ((drawable & 7) * 4)) & 15)
}

/// What [`Clustered::list`] said of drawable row `drawable` in `words` ([`Clustered::words`]): `None` when it does
/// not cast through its clusters this frame, else how it moves.
#[inline]
pub fn caster(words: &[u32], drawable: u32) -> Option<Moves> {
    let bits = of(words, drawable);
    (bits & CASTS != 0).then_some(Moves {
        cascades: bits & MOVING != 0,
        local: bits & LOCAL_MOVING != 0,
    })
}
