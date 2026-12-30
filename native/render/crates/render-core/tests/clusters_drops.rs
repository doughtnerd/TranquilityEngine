//! What the clusters' culls had no room for is said on the error ring by name with its count (the review's K9;
//! `render_core::clusters::drops`): once when a cause begins, again when its count has doubled, never while it does
//! not happen, never the other phase's words, and anew for the host's next World (V7).

mod gbuffer_host;

use render_core::clusters::drops::{self, Said, SaidPlan};
use render_core::clusters::layout::*;
use render_core::results::{self, Results};
use render_core::{Capacities, Status};

type Words = [u32; COUNTERS_WORDS];

/// A phase's memo, and the ring it says things on.
struct Phase {
    said: Said,
    results: Results,
    /// The records read before.
    read: usize,
    words: core::ops::Range<usize>,
}

impl Phase {
    fn new(words: core::ops::Range<usize>) -> Phase {
        let mut results = Results::default();
        assert!(results::reserve(&mut results, &Capacities::default()).is_ok());
        Phase { said: Said::default(), results, read: 0, words }
    }

    /// What frame `now` says, of the views' counts of frame `of`.
    fn say(&mut self, now: u32, of: u32, views: &[Words]) -> Vec<(u32, u32)> {
        let views = views.iter().map(|words| (of, words));
        self.said.report(&mut self.results, now, views, self.words.clone());
        let errors = gbuffer_host::errors(&mut self.results);
        let new = errors[self.read..].iter().map(|error| {
            assert_eq!((error.severity, error.code), (1, Status::MemoryRefused as u16));
            (error.text_id, error.arg)
        });
        let new = new.collect();
        self.read = errors.len();
        new
    }
}

fn view(counts: &[(usize, u32)]) -> Words {
    let mut words = [0u32; COUNTERS_WORDS];
    for &(word, count) in counts {
        words[word] = count;
    }
    words
}

#[test]
fn a_queue_cut_short_is_said_once_by_name_with_the_count_over_the_views() {
    let mut early = Phase::new(drops::EARLY);
    let quiet = [view(&[(COUNTER_VISIBLE_CLUSTERS, 900), (COUNTER_TRIANGLES, 70_000)]); 2];
    assert_eq!(early.say(3, 1, &quiet), [], "nothing dropped: nothing said");

    // a reveal: two views' late queues overflow
    let reveal = [
        view(&[(COUNTER_DROPPED_LATE_INSTANCES, 30), (COUNTER_DROPPED_LATE_CLUSTERS, 500)]),
        view(&[(COUNTER_DROPPED_LATE_INSTANCES, 12)]),
    ];
    assert_eq!(
        early.say(6, 4, &reveal),
        [
            (drops::TEXT + COUNTER_DROPPED_LATE_INSTANCES as u32, 42),
            (drops::TEXT + COUNTER_DROPPED_LATE_CLUSTERS as u32, 500),
        ]
    );
    // the same answer again, and a frame with a little more: said already
    assert_eq!(early.say(7, 4, &reveal), []);
    let more = [view(&[(COUNTER_DROPPED_LATE_INSTANCES, 60), (COUNTER_DROPPED_LATE_CLUSTERS, 510)])];
    assert_eq!(early.say(8, 6, &more), []);
    // twice what was said: said again, with the new count
    let double = [view(&[(COUNTER_DROPPED_LATE_INSTANCES, 84), (COUNTER_DROPPED_LATE_CLUSTERS, 510)])];
    assert_eq!(
        early.say(9, 7, &double),
        [(drops::TEXT + COUNTER_DROPPED_LATE_INSTANCES as u32, 84)]
    );
    // a frame without it ends the episode: the next one is said anew
    assert_eq!(early.say(10, 8, &quiet), []);
    let again = [view(&[(COUNTER_DROPPED_LATE_INSTANCES, 3)])];
    assert_eq!(
        early.say(11, 9, &again),
        [(drops::TEXT + COUNTER_DROPPED_LATE_INSTANCES as u32, 3)]
    );
}

#[test]
fn the_next_world_is_told_of_its_own_drops_and_not_of_the_one_before_s() {
    let mut early = Phase::new(drops::EARLY);
    let dropped = [view(&[(COUNTER_DROPPED_CLUSTERS, 700)])];
    let said = [(drops::TEXT + COUNTER_DROPPED_CLUSTERS as u32, 700)];
    assert_eq!(early.say(12, 10, &dropped), said);
    assert_eq!(early.say(13, 11, &dropped), []);
    // the host's World goes: the answers of its last frames arrive in the next one's first
    early.results.forget_said();
    assert_eq!(early.say(14, 12, &dropped), []);
    assert_eq!(early.say(15, 13, &dropped), []);
    // the first answer of a frame of its own
    assert_eq!(early.say(16, 14, &dropped), said);
    assert_eq!(early.say(17, 15, &dropped), []);
}

#[test]
fn each_phase_says_its_own_causes_by_the_ids_and_rooms_the_host_names() {
    let both = [view(&[
        (COUNTER_DROPPED_NODES, 1),
        (COUNTER_DROPPED_CLUSTERS, 2),
        (COUNTER_DROPPED_VISIBLE, 3),
        (COUNTER_DROPPED_LATE_INSTANCES, 4),
        (COUNTER_DROPPED_LATE_NODES, 5),
        (COUNTER_DROPPED_LATE_CLUSTERS, 6),
        (COUNTER_LATE_DROPPED_NODES, 7),
        (COUNTER_LATE_DROPPED_CLUSTERS, 8),
        (COUNTER_LATE_DROPPED_VISIBLE, 9),
    ])];
    let early = Phase::new(drops::EARLY).say(3, 1, &both);
    let late = Phase::new(drops::LATE).say(3, 1, &both);
    assert_eq!(early.iter().map(|&(_, count)| count).collect::<Vec<_>>(), [1, 2, 3, 4, 5, 6]);
    assert_eq!(late.iter().map(|&(_, count)| count).collect::<Vec<_>>(), [7, 8, 9]);
    // The ids, in the order the counts above are in, as the host's table has them (`listShort.ts`; `Results.test.ts`
    // pins the same nine with the words): change one side with the other.
    let ids: Vec<u32> = early.into_iter().chain(late).map(|(text, _)| text).collect();
    assert_eq!(
        ids,
        [
            0x636c_0004, // nodes past a walk's stack, early
            0x636c_0005, // clusters past the walk's queue
            0x636c_0006, // clusters to draw past the draw queue, early
            0x636c_0007, // hidden instances past the late queue
            0x636c_0008, // hidden nodes
            0x636c_0009, // hidden clusters
            0x636c_000a, // nodes past a walk's stack, late
            0x636c_000b, // uncovered clusters past the late queue
            0x636c_000c, // clusters to draw past the draw queue, late
        ]
    );
    // and the rooms its words state
    use render_core::clusters::plan;
    assert_eq!(WALK_STACK, 64);
    assert_eq!(plan::ROOM_CLUSTERS, 262_144);
    assert_eq!(plan::ROOM_VISIBLE, 131_072);
    assert_eq!(plan::ROOM_LATE_INSTANCES, 4_096);
    assert_eq!(plan::ROOM_LATE_NODES, 16_384);
    assert_eq!(plan::ROOM_LATE_CLUSTERS, 65_536);
}

/// What the plan's memo says of a frame that left out so many cascade rows, casting surfaces and views' surfaces.
fn plan_says(said: &mut SaidPlan, results: &mut Results, read: &mut usize, left_out: [u32; 3]) -> Vec<(u32, u32)> {
    said.report(results, left_out);
    let errors = gbuffer_host::errors(results);
    let new = errors[*read..].iter().map(|error| {
        assert_eq!((error.severity, error.code), (1, Status::MemoryRefused as u16));
        (error.text_id, error.arg)
    });
    let new = new.collect();
    *read = errors.len();
    new
}

#[test]
fn what_a_shadow_plan_leaves_out_is_said_once_a_world_by_ids_of_its_own_with_the_count() {
    // (the review's K66: both were counted and had no reader)
    let mut results = Results::default();
    assert!(results::reserve(&mut results, &Capacities::default()).is_ok());
    let (mut said, mut read) = (SaidPlan::default(), 0);
    let mut says = |results: &mut Results, views, surfaces| plan_says(&mut said, results, &mut read, [views, surfaces, 0]);
    assert_eq!(says(&mut results, 0, 0), [], "nothing left out: nothing said");
    // the ids, past the counters' sixteen words; the host's words are held to them (`listShort.ts`)
    assert_eq!(says(&mut results, 0, 6), [(0x636c_0011, 6)]);
    assert_eq!(drops::TEXT_SHADOW_SURFACES, 0x636c_0011);
    assert_eq!(says(&mut results, 3, 6), [(0x636c_0010, 3)]);
    assert_eq!(drops::TEXT_SHADOW_VIEWS, 0x636c_0010);
    // a plan leaves the same out every frame: said once, and a frame without it does not start it anew
    for _ in 0..4 {
        assert_eq!(says(&mut results, 3, 6), []);
    }
    assert_eq!(says(&mut results, 0, 0), []);
    assert_eq!(says(&mut results, 3, 7), []);
    // twice what was said: said again, with the new count
    assert_eq!(says(&mut results, 5, 12), [(0x636c_0011, 12)]);
    assert_eq!(says(&mut results, 6, 12), [(0x636c_0010, 6)]);
    // the host's next World is told of its own
    results.forget_said();
    assert_eq!(says(&mut results, 6, 1), [(0x636c_0010, 6), (0x636c_0011, 1)]);
    assert_eq!(says(&mut results, 6, 1), []);
    // the views' surfaces past a frame's bins (FX37), in the same way
    assert_eq!(plan_says(&mut said, &mut results, &mut read, [6, 1, 9]), [(0x636c_0012, 9)]);
    assert_eq!(drops::TEXT_SURFACES, 0x636c_0012);
    assert_eq!(plan_says(&mut said, &mut results, &mut read, [6, 1, 17]), []);
    // the limits the words state
    use render_core::clusters::shadow;
    assert_eq!((CASCADE_VIEWS_MOST, shadow::LAYERS_MOST, SHADOW_BINS_A_VIEW), (32, 16, 1_024));
    assert_eq!(render_core::clusters::plan::BINS_A_FRAME, 4_096);
}
