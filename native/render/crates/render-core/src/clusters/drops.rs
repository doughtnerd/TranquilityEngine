//! What a frame's culls had no room for, said (the review's K9): nothing a kernel drops is dropped without its
//! count ([`super::layout`]'s `COUNTER_DROPPED_*` and `COUNTER_LATE_DROPPED_*`, a word a cause and a phase, read back
//! with the counters), and each cause is put on the error ring by name with the count when it happens.
//!
//! **The bounds**, a cluster view (`plan::ROOM_*`, `layout::WALK_STACK`): 262,144 clusters the walk reaches, 131,072
//! clusters drawn, and what the early phase keeps back for the late one: 4,096 instances whole, 16,384 nodes, 65,536
//! clusters; a walk's stack holds 64 nodes. Past one, what does not fit is not drawn in its frame (a hole of one
//! frame where a wall just left: the frame after tests it again), and its count is in the view's counters.
//!
//! **What is said.** An error of severity "pass", code [`Status::MemoryRefused`], whose `text_id` is [`TEXT`] plus
//! the counter's word (the host has the words of each: `src/engine/render/core/listShort.ts`, held to these ids and
//! rooms by `tests/clusters_drops.rs` and `Results.test.ts`) and whose `arg` is the count over the frame's views. A
//! cause is said when it begins, and again only when its count has doubled since it was last said, so a reveal that
//! lasts says a few lines and not one a frame; a frame without it ends the episode, and so does the host's World going
//! (`Results::forget_said`), whose last answers arrive in the next one's frames and are not said there. The early kind
//! says the early phase's words from the early cut's answer and the late kind the late phase's from the late cut's: no
//! count is said twice.
//!
//! **What a plan leaves out** (the review's K66) is counted by the plan, not by a kernel, and said by [`SaidPlan`]
//! under three ids past the counters' words ([`TEXT_SHADOW_VIEWS`], [`TEXT_SHADOW_SURFACES`], [`TEXT_SURFACES`]):
//! once a World each, with the count.

use core::ops::Range;

use super::layout::*;
use crate::results::{Results, SaidIn};
use crate::Status;

/// `text_id`'s base: "cl" in its high half, the counter's word in the low.
pub const TEXT: u32 = 0x636c_0000;

/// The early phase's causes, and the late phase's: the counters' words.
pub const EARLY: Range<usize> = COUNTER_DROPPED_NODES..COUNTER_DROPPED_LATE_CLUSTERS + 1;
pub const LATE: Range<usize> = COUNTER_LATE_DROPPED_NODES..COUNTER_LATE_DROPPED_VISIBLE + 1;

/// What the frame's *plan* left out of the clusters' shadows, which no kernel counts (the review's K66; ids of
/// their own, past the counters' words): cascade rows that are no shadow view (past `CASCADE_VIEWS_MOST` rows a
/// frame, or of a layer past `shadow::LAYERS_MOST`), in which no cluster casts; and casting surfaces whose shadow
/// bin is one past `SHADOW_BINS_A_VIEW`, which cast nothing. [`SaidPlan`] says them.
pub const TEXT_SHADOW_VIEWS: u32 = TEXT + COUNTERS_WORDS as u32;
pub const TEXT_SHADOW_SURFACES: u32 = TEXT + COUNTERS_WORDS as u32 + 1;
/// Surfaces of the frame's instances whose bin is one past `plan::BINS_A_FRAME`, which no view draws (FX37): the
/// frame's plan's as well, said by [`SaidPlan`].
pub const TEXT_SURFACES: u32 = TEXT + COUNTERS_WORDS as u32 + 2;

/// The severity of an error a pass reports and goes on from.
const SEVERITY_PASS: u8 = 1;

/// What was last said of the three things a plan leaves out ([`TEXT_SHADOW_VIEWS`], [`TEXT_SHADOW_SURFACES`],
/// [`TEXT_SURFACES`]): each one's count; 0: not said in this World of the host's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SaidPlan {
    counts: [u32; 3],
    world: SaidIn,
}

impl SaidPlan {
    /// Says on `results`' error ring what this frame's plan left out, in the ids' order: cascade rows, casting
    /// surfaces (`shadow::Shadows::views_left_out`, `surfaces_without_bin`) and the views' surfaces
    /// (`plan::Plan::surfaces_without_bin`). Each is said **once a World** of the host's, with its count, and again
    /// only when its count has doubled since: a plan leaves the same out every frame, and a frame without it does
    /// not start it anew. Errors as [`Said::report`]'s (severity "pass", [`Status::MemoryRefused`], `arg` the
    /// count). Allocates nothing.
    pub fn report(&mut self, results: &mut Results, left_out: [u32; 3]) {
        if self.world.moved(results) {
            self.counts = [0; 3];
        }
        for (which, count) in left_out.into_iter().enumerate() {
            let said = &mut self.counts[which];
            if count != 0 && (*said == 0 || count / 2 >= *said) {
                *said = count;
                results.push_error(&render_abi::Error {
                    severity: SEVERITY_PASS,
                    code: Status::MemoryRefused as u16,
                    text_id: TEXT_SHADOW_VIEWS + which as u32,
                    arg: count,
                });
            }
        }
    }
}

/// What was last said of each cause: the count, 0 while it is not happening.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Said {
    counts: [u32; COUNTERS_WORDS],
    world: SaidIn,
    /// The first frame of the host's World, when another went before it: an answer of an earlier frame is that one's.
    since: Option<u32>,
}

impl Said {
    /// Says on `results`' error ring, in frame `now`, what the views' counters (`views`: the frame each view's words
    /// are of, and them) show of the causes `words`. Allocates nothing.
    pub fn report<'a>(
        &mut self,
        results: &mut Results,
        now: u32,
        views: impl Iterator<Item = (u32, &'a [u32; COUNTERS_WORDS])> + Clone,
        words: Range<usize>,
    ) {
        if self.world.moved(results) {
            self.counts = [0; COUNTERS_WORDS];
            self.since = Some(now);
        }
        // (frame numbers wrap)
        let since = self.since;
        let views = views.filter(|&(of, _)| since.is_none_or(|first| of.wrapping_sub(first) as i32 >= 0));
        for word in words {
            let count = views
                .clone()
                .fold(0u32, |sum, (_, view)| sum.saturating_add(view[word]));
            let said = &mut self.counts[word];
            if count == 0 {
                *said = 0;
            } else if *said == 0 || count / 2 >= *said {
                *said = count;
                results.push_error(&render_abi::Error {
                    severity: SEVERITY_PASS,
                    code: Status::MemoryRefused as u16,
                    text_id: TEXT + word as u32,
                    arg: count,
                });
            }
        }
    }
}
