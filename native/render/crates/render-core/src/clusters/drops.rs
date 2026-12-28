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
//! the counter's word (so [`text_of`] names the cause and the phase) and whose `arg` is the count over the frame's
//! views. A cause is said when it begins, and again only when its count has doubled since it was last said, so a
//! reveal that lasts says a few lines and not one a frame; a frame without it ends the episode. The early kind says
//! the early phase's words from the early cut's answer and the late kind the late phase's from the late cut's: no
//! count is said twice.

use core::ops::Range;

use super::layout::*;
use crate::Status;

/// `text_id`'s base: "cl" in its high half, the counter's word in the low.
pub const TEXT: u32 = 0x636c_0000;

/// The early phase's causes, and the late phase's: the counters' words.
pub const EARLY: Range<usize> = COUNTER_DROPPED_NODES..COUNTER_DROPPED_LATE_CLUSTERS + 1;
pub const LATE: Range<usize> = COUNTER_LATE_DROPPED_NODES..COUNTER_LATE_DROPPED_VISIBLE + 1;

/// The severity of an error a pass reports and goes on from.
const SEVERITY_PASS: u8 = 1;

/// What an error's `text_id` says: the cause and the phase. `None` for another module's.
pub fn text_of(text_id: u32) -> Option<&'static str> {
    Some(match text_id.checked_sub(TEXT)? as usize {
        COUNTER_DROPPED_NODES => "clusters: nodes past a walk's stack of 64 (early phase)",
        COUNTER_DROPPED_CLUSTERS => "clusters: clusters past the walk's queue of 262,144 a view",
        COUNTER_DROPPED_VISIBLE => "clusters: clusters to draw past the visible queue of 131,072 a view (early phase)",
        COUNTER_DROPPED_LATE_INSTANCES => "clusters: hidden instances past the late queue of 4,096 a view",
        COUNTER_DROPPED_LATE_NODES => "clusters: hidden nodes past the late queue of 16,384 a view",
        COUNTER_DROPPED_LATE_CLUSTERS => "clusters: hidden clusters past the late queue of 65,536 a view",
        COUNTER_LATE_DROPPED_NODES => "clusters: nodes past a walk's stack of 64 (late phase)",
        COUNTER_LATE_DROPPED_CLUSTERS => "clusters: uncovered clusters past the late queue of 65,536 a view",
        COUNTER_LATE_DROPPED_VISIBLE => "clusters: clusters to draw past the visible queue of 131,072 a view (late phase)",
        _ => return None,
    })
}

/// What was last said of each cause: the count, 0 while it is not happening.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Said {
    counts: [u32; COUNTERS_WORDS],
}

impl Said {
    /// Says what the views' counters (`views`: each view's words, of one answer) show of the causes `words`:
    /// `say` is given each error to put on the ring. Allocates nothing.
    pub fn report<'a>(
        &mut self,
        views: impl Iterator<Item = &'a [u32; COUNTERS_WORDS]> + Clone,
        words: Range<usize>,
        mut say: impl FnMut(&render_abi::Error),
    ) {
        for word in words {
            let count = views.clone().fold(0u32, |sum, view| sum.saturating_add(view[word]));
            let said = &mut self.counts[word];
            if count == 0 {
                *said = 0;
            } else if *said == 0 || count / 2 >= *said {
                *said = count;
                say(&render_abi::Error {
                    severity: SEVERITY_PASS,
                    code: Status::MemoryRefused as u16,
                    text_id: TEXT + word as u32,
                    arg: count,
                });
            }
        }
    }
}
