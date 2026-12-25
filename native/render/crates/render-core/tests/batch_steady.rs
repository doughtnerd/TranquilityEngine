//! The batch stage's steady state (task B6b): what a frame writes to table 10 and the instance streams is what
//! changed, counted on the stage's published output (`BatchOut::writes`), and every entry a frame changes is in a run
//! of its stream the stage publishes for the upload (`BatchOut::written`).
//!
//! Over 20,000 drawables in five passes: a frame with nothing new writes nothing; a frame that moves 1, 10 or 1,000
//! drawables writes at most a few entries a pass for each, moves none, and asks the list rules about those rows alone;
//! the frame after (the previous matrices catch up) the same; and then nothing again. The same with the levels and
//! occlusion the core's stages publish. And over a few hundred frames of moves, crossfades, levels, hidden rows,
//! frees, made rows and frames read whole, every entry of every stream (and every row of table 10) that holds another
//! value than it did is in a published run (counted, for table 10).

mod batch_host;

use batch_host::seeded::Seeded;
use batch_host::stages::Stages;
use batch_host::{translation, Input, Range, Sequence, NONE};
use render_core::batch::{Stream, Writes, GAP, MOST};
use render_core::{frame_flags, Status};

const ROWS: u32 = 20_000;
/// Passes the scene has (four views and the casters), and the copies of an instance a crossfade lists.
const PASSES: u32 = 5;
const COPIES: u32 = 2;
/// Entries of `inst_from` and `inst_run` written at most for an entry written: the chunk of the range it is in
/// (`batch/streams.rs`, `CHUNK`).
const CHUNK: u32 = 32;

/// Everything the host can read of the last plan's output, entry by entry: table 10, then each stream's entries
/// as bits, every entry the streams hold (an upload that takes only the runs keeps a copy of all of them).
struct Snapshot {
    ranges: Vec<Range>,
    streams: Vec<Vec<Vec<u32>>>,
}

fn snapshot(seeded: &mut Seeded) -> Snapshot {
    let ranges = seeded.host.ranges();
    let instances = seeded.host.capacities.instances;
    let mut streams = vec![Vec::with_capacity(instances as usize); Stream::ALL.len()];
    for at in 0..instances {
        let host = &mut seeded.host;
        let entries: [Vec<u32>; 7] = [
            host.inst_world(at).map(f32::to_bits).to_vec(),
            host.inst_prev(at).map(f32::to_bits).to_vec(),
            vec![host.inst_fade(at).to_bits()],
            host.inst_st(at).map(f32::to_bits).to_vec(),
            vec![host.inst_row(at)],
            vec![host.inst_from(at)],
            vec![host.inst_run(at)],
        ];
        for (stream, entry) in streams.iter_mut().zip(entries) {
            stream.push(entry);
        }
    }
    Snapshot { ranges, streams }
}

/// What the last plan published it wrote.
fn writes(seeded: &Seeded) -> Writes {
    seeded.host.core.frame.batch.writes
}

/// Holds the last plan's output against the one before (`before`): every entry of a stream that holds another value
/// is in a run of that stream's, and table 10's rows that differ are counted. Returns this plan's snapshot.
fn hold_runs(seeded: &mut Seeded, before: &Snapshot, what: &str) -> Snapshot {
    let now = snapshot(seeded);
    let batch = &seeded.host.core.frame.batch;
    for (at, stream) in Stream::ALL.into_iter().enumerate() {
        let runs = batch.written(stream);
        assert!(
            runs.len() <= MOST,
            "{what}: {} runs of {stream:?}",
            runs.len()
        );
        for pair in runs.windows(2) {
            assert!(
                pair[0].first + pair[0].count + GAP < pair[1].first,
                "{what}: runs of {stream:?} out of order or not merged: {pair:?}"
            );
        }
        for (entry, value) in now.streams[at].iter().enumerate() {
            if before.streams[at].get(entry) == Some(value) {
                continue;
            }
            let entry = entry as u32;
            assert!(
                runs.iter()
                    .any(|run| (run.first..run.first + run.count).contains(&entry)),
                "{what}: entry {entry} of {stream:?} changed outside the runs {runs:?}"
            );
        }
    }
    let differ = now
        .ranges
        .iter()
        .enumerate()
        .filter(|&(at, range)| before.ranges.get(at) != Some(range))
        .count();
    assert!(
        writes(seeded).ranges as usize >= differ,
        "{what}: {differ} rows of table 10 differ, {} written",
        writes(seeded).ranges
    );
    now
}

/// Moves `count` drawables spread over the scene, from the `offset`-th on.
fn move_spread(seeded: &mut Seeded, count: u32, offset: usize) {
    let step = (ROWS / count) as usize;
    assert_eq!(seeded.move_rows(offset, step.max(1)), count as usize);
}

/// Holds a frame's counts to `count` drawables changed: each is at most one instance a copy in each pass, written,
/// none moved, its range's row of table 10 changed; and the list rules asked about at most those rows, a pass each.
/// The bookkeeping of a range in place is written a chunk for each instance whose `written` mark it gains or loses:
/// this frame's, and those of `before` drawables changed at the range's change before (`batch/streams.rs`).
fn hold_proportional(written: Writes, count: u32, before: u32, what: &str) {
    let most = count * PASSES * COPIES;
    assert!(written.written <= most, "{what}: {written:?}");
    assert!(written.written >= count / 2, "{what}: {written:?}");
    assert_eq!(written.moved, 0, "{what}: {written:?}");
    assert!(written.ranges <= most, "{what}: {written:?}");
    assert!(
        written.carried <= (count + before) * PASSES * COPIES * CHUNK,
        "{what}: {written:?}"
    );
    assert!(written.asked <= count * PASSES, "{what}: {written:?}");
    // the matrices, the rows, a fade value and a rectangle an entry, and the bookkeeping
    let bytes = u64::from(written.written) * (128 + 4 + 4 + 16) + u64::from(written.carried) * 8;
    assert!(written.bytes <= bytes, "{what}: {written:?}");
}

/// Plans with `stages` as the core's level-of-detail and occlusion output when given, or the host's inputs.
fn plan(seeded: &mut Seeded, stages: Option<&Stages>) -> u32 {
    match stages {
        Some(stages) => seeded.host.plan_with(stages.lod(), stages.occlusion()).1,
        None => seeded.host.plan().instance_count,
    }
}

/// The steady frames of one scene: nothing, then 1, 10 and 1,000 drawables moved. Returns what each moved frame wrote.
fn steady(seeded: &mut Seeded, stages: Option<&Stages>, source: &str) -> Vec<(u32, u32, Writes)> {
    let instances = plan(seeded, stages);
    assert!(
        instances > 2 * ROWS,
        "{source}: {instances} instances listed"
    );
    let mut before = snapshot(seeded);
    // the frame after the first clears the ranges' `changed` flags and writes nothing else
    seeded.host.begin();
    let cleared = plan(seeded, stages);
    assert_eq!(cleared, instances);
    // (with the core's stages, the copy of their output the lists are made from is first kept by this frame: it
    // walks, and finds the same lists)
    let first = writes(seeded);
    assert_eq!(
        Writes {
            ranges: 0,
            asked: 0,
            ..first
        },
        Writes::default(),
        "{source}: the frame after the first"
    );
    before = hold_runs(seeded, &before, source);
    // a frame that moves rows in every range, so every range's bookkeeping is in the form its chunks are written
    // in (the first change to a range written whole writes it whole), and the frame after
    for offset in [0, 1] {
        seeded.host.begin();
        if offset == 0 {
            seeded.move_rows(0, 7);
        }
        assert_eq!(plan(seeded, stages), instances);
        before = hold_runs(seeded, &before, source);
    }
    // then nothing changes: nothing is written, not even the `changed` flags (none is set)
    for frame in 0..3 {
        seeded.host.begin();
        assert_eq!(plan(seeded, stages), instances);
        let nothing = writes(seeded);
        let what = format!("{source}: steady frame {frame}");
        if frame > 0 {
            assert_eq!(nothing, Writes::default(), "{what}");
        }
        assert_eq!(nothing.bytes, 0, "{what}");
        for stream in Stream::ALL {
            assert!(
                seeded.host.core.frame.batch.written(stream).is_empty(),
                "{what}: {stream:?}"
            );
        }
        before = hold_runs(seeded, &before, &what);
    }
    let mut counts = vec![(0, 0, writes(seeded))];
    for (at, count) in [1u32, 10, 1_000].into_iter().enumerate() {
        // the same drawables moved three frames running: the first frame, a range's bookkeeping also loses the
        // marks of its last change (every seventh drawable, or the drawables moved before); then it keeps them
        for frame in 0..3 {
            seeded.host.begin();
            move_spread(seeded, count, 3 + at);
            assert_eq!(plan(seeded, stages), instances);
            let what = format!("{source}: {count} moved, frame {frame}");
            let moved = writes(seeded);
            hold_proportional(moved, count, if frame == 0 { ROWS } else { 0 }, &what);
            if frame > 0 {
                // every range they are in was changed last frame too, and its bookkeeping holds their marks
                assert_eq!((moved.ranges, moved.carried), (0, 0), "{what}: {moved:?}");
            }
            before = hold_runs(seeded, &before, &what);
            if frame != 1 {
                counts.push((count, frame, moved));
            }
        }
        // the frame after: the previous matrices catch up
        seeded.host.begin();
        assert_eq!(plan(seeded, stages), instances);
        let what = format!("{source}: the frame after {count} moved");
        let after = writes(seeded);
        hold_proportional(after, count, 0, &what);
        assert_eq!((after.ranges, after.carried), (0, 0), "{what}: {after:?}");
        before = hold_runs(seeded, &before, &what);
        // and then nothing again but the `changed` flags cleared
        seeded.host.begin();
        assert_eq!(plan(seeded, stages), instances);
        let what = format!("{source}: the second frame after {count} moved");
        let after = writes(seeded);
        assert_eq!(Writes { ranges: 0, ..after }, Writes::default(), "{what}");
        assert!(after.ranges <= count * PASSES * COPIES, "{what}: {after:?}");
        before = hold_runs(seeded, &before, &what);
    }
    counts
}

#[test]
fn a_steady_frame_writes_nothing_and_moved_drawables_write_what_they_changed() {
    let mut seeded = Seeded::new(31, ROWS, 40, 4);
    let counts = steady(&mut seeded, None, "host inputs");
    for (count, frame, written) in counts {
        println!("host inputs, {count} of {ROWS} moved, frame {frame}: {written:?}");
    }
}

#[test]
fn a_steady_frame_writes_nothing_with_the_core_s_levels_and_occlusion() {
    let mut seeded = Seeded::new(37, ROWS, 40, 4);
    let mut stages = Stages::new(4, ROWS + 1);
    let mut sequence = Sequence::new(5);
    for view in 0..4 {
        for row in 1..=ROWS {
            let level = sequence.below(4) as u8;
            let mut input = Input::at(level);
            if sequence.next() < 0.1 {
                input.fade_levels = (level + 1) % 4;
                input.fade = -sequence.next().max(1e-6);
            }
            stages.set_levels(view, row, input);
            stages.set_occluded(view, row, sequence.next() < 0.2);
        }
    }
    let counts = steady(&mut seeded, Some(&stages), "the core's stages");
    for (count, frame, written) in counts {
        println!("core stages, {count} of {ROWS} moved, frame {frame}: {written:?}");
    }
}

#[test]
fn every_entry_a_frame_changes_is_in_a_published_run() {
    const SMALL: u32 = 3_000;
    let mut seeded = Seeded::new(41, SMALL, 12, 3);
    let mut sequence = Sequence::new(9);
    seeded.host.plan();
    let mut before = snapshot(&mut seeded);
    let mut freed = Vec::new();
    let mut whole = 0;
    for frame in 0..300 {
        let what = format!("frame {frame}");
        let kind = sequence.below(12);
        if kind == 0 {
            assert_eq!(seeded.host.begin_with(frame_flags::FULL_RESYNC), Status::Ok);
            whole += 1;
        } else {
            seeded.host.begin();
        }
        match kind {
            1 => {}
            2 => {
                seeded.new_inputs(0.3);
            }
            3 | 4 => {
                // a camera: a few slots with other levels, crossfades started or ended, hidden or shown
                for _ in 0..1 + sequence.below(40) {
                    let view = sequence.below(3) as usize;
                    let slot = sequence.below(SMALL);
                    let level = sequence.below(5) as u8;
                    let mut input = Input::at(if level == 4 { NONE } else { level });
                    if sequence.next() < 0.3 {
                        input.fade_levels = sequence.below(4) as u8;
                        input.fade = -sequence.next().max(1e-6);
                    }
                    input = input.hidden(u8::from(sequence.next() < 0.2));
                    seeded.inputs[view][slot as usize] = input;
                    seeded.host.input(view, slot, input);
                }
            }
            5 if seeded.specs.len() > 100 => {
                // rows freed
                for _ in 0..1 + sequence.below(5) {
                    let at = sequence.below(seeded.specs.len() as u32) as usize;
                    let spec = seeded.specs.swap_remove(at);
                    seeded.host.free(spec.handle);
                    freed.push(spec);
                }
            }
            6 if !freed.is_empty() => {
                // rows made again, as the ones freed were
                for _ in 0..1 + sequence.below(freed.len() as u32).min(4) {
                    let Some(mut spec) = freed.pop() else { break };
                    let host = &mut seeded.host;
                    spec.handle = host.drawable(spec.flags, 0, translation(1.0, 2.0, 3.0));
                    host.set_level_rows(spec.handle, spec.levels);
                    host.set_caster_rows(spec.handle, spec.casters);
                    host.set_layers(spec.handle, spec.layers);
                    host.set_slot(spec.handle, spec.slot);
                    host.set_sort_id(spec.handle, spec.sort_id);
                    seeded.specs.push(spec);
                }
            }
            7 => {
                // other parameters for a few rows (a lightmap rectangle)
                for _ in 0..1 + sequence.below(20) {
                    let at = sequence.below(seeded.specs.len() as u32) as usize;
                    let mut params = [0.0; 16];
                    params[..4].copy_from_slice(&[0.5, 0.25, sequence.next(), sequence.next()]);
                    seeded.host.set_params(seeded.specs[at].handle, params);
                }
            }
            _ => {
                let step = 1 + sequence.below(400) as usize;
                seeded.move_rows(sequence.below(7) as usize, step);
            }
        }
        seeded.host.plan();
        before = hold_runs(&mut seeded, &before, &what);
    }
    assert!(whole > 10, "{whole} frames read whole");
}
