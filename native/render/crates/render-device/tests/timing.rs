//! The timing ring every backend shares (task F28): passes get query pairs of their frame's slot, a frame's end hands
//! the slot over, a read-back becomes timings oldest first, and a frame is never held for one.

use render_device::timing::{TimingRing, QUERY_BYTES, TIMED_PASSES, TIMING_FRAMES, WAITING};
use render_device::Timestamp;

/// The read-back of `pairs` (begin, end) as a GPU resolves them.
fn bytes(pairs: &[(u64, u64)]) -> Vec<u8> {
    pairs
        .iter()
        .flat_map(|&(begin, end)| begin.to_le_bytes().into_iter().chain(end.to_le_bytes()))
        .collect()
}

fn take_all(ring: &mut TimingRing) -> Vec<Timestamp> {
    let mut out = [Timestamp::default(); WAITING];
    let n = ring.take(&mut out);
    out[..n].to_vec()
}

#[test]
fn a_frame_s_passes_come_back_as_their_durations_in_order() {
    let mut ring = TimingRing::new();
    assert_eq!(ring.begin_pass(10), Some((0, 0)));
    assert_eq!(ring.begin_pass(11), Some((0, 2)));
    assert_eq!(ring.begin_pass(12), Some((0, 4)));
    assert_eq!(ring.end_frame(), Some((0, 6)));
    assert_eq!(ring.queries(0), 6);
    // nothing until the read-back arrives
    assert!(take_all(&mut ring).is_empty());
    ring.resolved(0, &bytes(&[(100, 350), (350, 351), (0, 0)]));
    assert_eq!(
        take_all(&mut ring),
        vec![
            Timestamp { tag: 10, nanos: 250 },
            Timestamp { tag: 11, nanos: 1 },
        ]
    );
    // the slot is free again, and a second arrival of it is ignored
    assert_eq!(ring.queries(0), 0);
    ring.resolved(0, &bytes(&[(1, 2)]));
    assert!(take_all(&mut ring).is_empty());
}

#[test]
fn an_end_before_its_begin_reads_zero_and_short_bytes_drop_the_pass() {
    let mut ring = TimingRing::new();
    ring.begin_pass(1);
    ring.begin_pass(2);
    ring.end_frame();
    let mut read = bytes(&[(500, 400), (10, 20)]);
    read.truncate(read.len() - QUERY_BYTES as usize); // the second pair is cut
    ring.resolved(0, &read);
    assert_eq!(take_all(&mut ring), vec![Timestamp { tag: 1, nanos: 0 }]);
}

#[test]
fn slots_are_used_in_turn_and_a_frame_with_every_slot_out_is_not_timed() {
    let mut ring = TimingRing::new();
    for frame in 0..TIMING_FRAMES {
        assert_eq!(ring.begin_pass(frame as u32), Some((frame, 0)));
        assert_eq!(ring.end_frame(), Some((frame, 2)));
    }
    // every slot is on its way back: the pass is not timed, and the frame ends with nothing to read back
    assert_eq!(ring.begin_pass(99), None);
    assert_eq!(ring.end_frame(), None);
    // a failed read-back frees its slot without timings
    ring.failed(2);
    assert_eq!(ring.begin_pass(7), Some((2, 0)));
    assert_eq!(ring.end_frame(), Some((2, 2)));
    assert!(take_all(&mut ring).is_empty());
}

#[test]
fn a_frame_times_at_most_its_share_of_passes() {
    let mut ring = TimingRing::new();
    for pass in 0..TIMED_PASSES as u32 {
        assert_eq!(ring.begin_pass(pass), Some((0, pass * 2)));
    }
    assert_eq!(ring.begin_pass(1000), None);
    assert_eq!(ring.end_frame(), Some((0, TIMED_PASSES as u32 * 2)));
}

#[test]
fn a_frame_that_times_nothing_ends_with_nothing_to_read() {
    let mut ring = TimingRing::new();
    assert_eq!(ring.end_frame(), None);
}

#[test]
fn what_does_not_fit_waits_and_the_oldest_go_when_nobody_takes_them() {
    let mut ring = TimingRing::new();
    // more frames of full slots than the waiting list holds, never taken
    let frames = WAITING / TIMED_PASSES + 2;
    for frame in 0..frames {
        for pass in 0..TIMED_PASSES {
            ring.begin_pass((frame * TIMED_PASSES + pass) as u32);
        }
        let (slot, _) = ring.end_frame().unwrap();
        let pairs: Vec<(u64, u64)> = (0..TIMED_PASSES).map(|p| (1, 2 + p as u64)).collect();
        ring.resolved(slot, &bytes(&pairs));
    }
    assert_eq!(ring.waiting(), WAITING);
    // the newest WAITING are kept, oldest first; taken a few at a time
    let mut few = [Timestamp::default(); 3];
    assert_eq!(ring.take(&mut few), 3);
    let first_kept = (frames * TIMED_PASSES - WAITING) as u32;
    assert_eq!(few.map(|t| t.tag), [first_kept, first_kept + 1, first_kept + 2]);
    assert_eq!(ring.waiting(), WAITING - 3);
}
