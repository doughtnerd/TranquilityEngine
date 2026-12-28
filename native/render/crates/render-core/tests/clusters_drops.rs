//! What the clusters' culls had no room for is said on the error ring by name with its count (the review's K9;
//! `render_core::clusters::drops`): once when a cause begins, again when its count has doubled, never while it does
//! not happen, and never the other phase's words.

use render_core::clusters::drops::{self, Said};
use render_core::clusters::layout::*;
use render_core::Status;

fn said(state: &mut Said, views: &[[u32; COUNTERS_WORDS]], words: core::ops::Range<usize>) -> Vec<(u32, u32)> {
    let mut out = Vec::new();
    state.report(views.iter(), words, |error| {
        assert_eq!((error.severity, error.code), (1, Status::MemoryRefused as u16));
        out.push((error.text_id, error.arg));
    });
    out
}

fn view(counts: &[(usize, u32)]) -> [u32; COUNTERS_WORDS] {
    let mut words = [0u32; COUNTERS_WORDS];
    for &(word, count) in counts {
        words[word] = count;
    }
    words
}

#[test]
fn a_queue_cut_short_is_said_once_by_name_with_the_count_over_the_views() {
    let mut state = Said::default();
    let quiet = [view(&[(COUNTER_VISIBLE_CLUSTERS, 900), (COUNTER_TRIANGLES, 70_000)]); 2];
    assert_eq!(said(&mut state, &quiet, drops::EARLY), [], "nothing dropped: nothing said");

    // a reveal: two views' late queues overflow
    let reveal = [
        view(&[(COUNTER_DROPPED_LATE_INSTANCES, 30), (COUNTER_DROPPED_LATE_CLUSTERS, 500)]),
        view(&[(COUNTER_DROPPED_LATE_INSTANCES, 12)]),
    ];
    assert_eq!(
        said(&mut state, &reveal, drops::EARLY),
        [
            (drops::TEXT + COUNTER_DROPPED_LATE_INSTANCES as u32, 42),
            (drops::TEXT + COUNTER_DROPPED_LATE_CLUSTERS as u32, 500),
        ]
    );
    // the same answer again, and a frame with a little more: said already
    assert_eq!(said(&mut state, &reveal, drops::EARLY), []);
    let more = [view(&[(COUNTER_DROPPED_LATE_INSTANCES, 60), (COUNTER_DROPPED_LATE_CLUSTERS, 510)])];
    assert_eq!(said(&mut state, &more, drops::EARLY), []);
    // twice what was said: said again, with the new count
    let double = [view(&[(COUNTER_DROPPED_LATE_INSTANCES, 84), (COUNTER_DROPPED_LATE_CLUSTERS, 510)])];
    assert_eq!(
        said(&mut state, &double, drops::EARLY),
        [(drops::TEXT + COUNTER_DROPPED_LATE_INSTANCES as u32, 84)]
    );
    // a frame without it ends the episode: the next one is said anew
    assert_eq!(said(&mut state, &quiet, drops::EARLY), []);
    let again = [view(&[(COUNTER_DROPPED_LATE_INSTANCES, 3)])];
    assert_eq!(
        said(&mut state, &again, drops::EARLY),
        [(drops::TEXT + COUNTER_DROPPED_LATE_INSTANCES as u32, 3)]
    );
}

#[test]
fn each_phase_says_its_own_words_and_every_cause_has_a_name() {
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
    let early = said(&mut Said::default(), &both, drops::EARLY);
    let late = said(&mut Said::default(), &both, drops::LATE);
    assert_eq!(early.iter().map(|&(_, count)| count).collect::<Vec<_>>(), [1, 2, 3, 4, 5, 6]);
    assert_eq!(late.iter().map(|&(_, count)| count).collect::<Vec<_>>(), [7, 8, 9]);
    let mut names = Vec::new();
    for (text, _) in early.into_iter().chain(late) {
        let name = drops::text_of(text).expect("a name");
        assert!(name.starts_with("clusters: "), "{name}");
        assert!(!names.contains(&name), "{name} twice");
        names.push(name);
    }
    // the rooms the names state are the plan's
    use render_core::clusters::plan;
    for (word, room) in [
        (COUNTER_DROPPED_CLUSTERS, plan::ROOM_CLUSTERS),
        (COUNTER_DROPPED_VISIBLE, plan::ROOM_VISIBLE),
        (COUNTER_DROPPED_LATE_INSTANCES, plan::ROOM_LATE_INSTANCES),
        (COUNTER_DROPPED_LATE_NODES, plan::ROOM_LATE_NODES),
        (COUNTER_DROPPED_LATE_CLUSTERS, plan::ROOM_LATE_CLUSTERS),
        (COUNTER_LATE_DROPPED_CLUSTERS, plan::ROOM_LATE_CLUSTERS),
        (COUNTER_LATE_DROPPED_VISIBLE, plan::ROOM_VISIBLE),
        (COUNTER_DROPPED_NODES, WALK_STACK),
        (COUNTER_LATE_DROPPED_NODES, WALK_STACK),
    ] {
        let name = drops::text_of(drops::TEXT + word as u32).unwrap();
        let digits: String = name.chars().filter(|c| c.is_ascii_digit()).collect();
        assert_eq!(digits, room.to_string(), "{name}");
    }
    // another module's text, and a counter that is no drop
    assert_eq!(drops::text_of(3), None);
    assert_eq!(drops::text_of(drops::TEXT + COUNTER_TRIANGLES as u32), None);
}
