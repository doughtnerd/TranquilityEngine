//! The lists made from last frame's against the lists made from every row (`batch/delta.rs` against the walk), frame
//! after frame, bit for bit.
//!
//! Two cores are given the same seeded scene and the same changes for thousands of frames: a camera's (a few slots
//! of a view with another level, a crossfade that starts, goes on or ends, a row seen or not, a caster level),
//! rows that move or get other parameters (a few, or more than the lists are made from last frame's with), frames
//! with nothing, frames with new inputs for every slot or for about as many slots as the threshold, rows whose
//! flags, slot, order or batches are written, rows freed and made again, the casters pass gone and back, the last
//! view's block of inputs gone and back, refused frames, and frames read whole; once with room for everything and
//! once with about as much room as the scene lists, so that lists are cut short and made from last frame's run out
//! of room. The second core is also written one row's `flags` with the value it has in every frame, which names a
//! group of the columns the list rules read: it makes its lists from every row each time, and the first where it
//! can from last frame's. After every `plan` the two must have published the same ranges (table 10, flags and all)
//! with the same entries of every stream a range's batch has, the same counts, spans and left-out counts; and
//! every so often both are held against the rules written the slow way.
//!
//! That the first core does make its lists from last frame's was shown by breaking that path and no other: with a
//! change of only a fade value left out of the edits, the first camera frame's table 10 differs (in both tests);
//! with the room check of that path loosened, the test with little room fails.
//!
//! Revision 4: for every changed range the two cores must also have published the same `inst_from` and `inst_run`,
//! and on each core what an adapter keeps by them (last frame's records, the entries new or written taken from the
//! streams, the runs of kept ones carried unread) must be the streams' values, entry for entry (`hold_carry`).

mod batch_host;

use std::collections::HashMap;

use batch_host::seeded::{assert_model, Seeded, Spec, LEVELS};
use batch_host::stages::Stages;
use batch_host::{translation, Input, Range, Sequence, DRAWN, NONE, NO_SLOT};
use render_abi::tables::{batch_flags, drawable_flags, range_flags, INST_NEW, INST_WRITTEN};
use render_core::{frame_flags, Status};

/// One entry's values in the streams its range's batch has, as bits: row, matrix, previous matrix, fade, rectangle.
fn entry(seeded: &mut Seeded, flags: u16, at: u32) -> Vec<u32> {
    let mut bits = vec![seeded.host.inst_row(at)];
    bits.extend(seeded.host.inst_world(at).map(f32::to_bits));
    bits.extend(seeded.host.inst_prev(at).map(f32::to_bits));
    if flags & batch_flags::FADE != 0 {
        bits.push(seeded.host.inst_fade(at).to_bits());
    }
    if flags & batch_flags::LIGHTMAP != 0 {
        bits.extend(seeded.host.inst_st(at).map(f32::to_bits));
    }
    bits
}

/// Everything a host can read of the last plan's lists: table 10, and each range's entries of the streams its batch
/// has, as bits; and, for a range flagged `changed`, its entries of `inst_from` and `inst_run` (revision 4).
fn published(seeded: &mut Seeded) -> (Vec<Range>, Vec<u32>) {
    let ranges = seeded.host.ranges();
    let mut bits = Vec::new();
    for range in &ranges {
        let flags = seeded.batch_flags[range.batch as usize];
        let changed = range.flags & range_flags::CHANGED != 0;
        for at in range.first..range.first + range.count {
            bits.extend(entry(seeded, flags, at));
            if changed {
                bits.push(seeded.host.inst_from(at));
                bits.push(seeded.host.inst_run(at));
            }
        }
    }
    (ranges, bits)
}

/// What a full rebuild writes: table 10 without the `changed` flag, and each range's entries of the streams its
/// batch has, as bits.
fn values(seeded: &mut Seeded) -> (Vec<Range>, Vec<u32>) {
    let mut ranges = seeded.host.ranges();
    let mut bits = Vec::new();
    for range in &mut ranges {
        range.flags &= !range_flags::CHANGED;
        let flags = seeded.batch_flags[range.batch as usize];
        for at in range.first..range.first + range.count {
            bits.extend(entry(seeded, flags, at));
        }
    }
    (ranges, bits)
}

/// What an adapter that keeps one record an instance (the GPU's cull table) holds: last frame's ranges, by pass row
/// and batch row, each entry's values as bits.
type Kept = HashMap<(u16, u32), Vec<Vec<u32>>>;

/// Holds the last plan's `inst_from` and `inst_run` to what an adapter does with them (revision 4): from last frame's
/// records of a changed range, an entry new or written is taken from the streams and a run of kept ones is carried
/// as a block, unread; the records it ends with must be the streams' values, entry for entry. A range that is not
/// changed must hold what it held. Then keeps this frame's. Returns the entries carried without being read.
fn hold_carry(kept: &mut Kept, seeded: &mut Seeded, what: &str) -> usize {
    let ranges = seeded.host.ranges();
    let mut now = Kept::new();
    let mut carried = 0;
    for range in &ranges {
        let flags = seeded.batch_flags[range.batch as usize];
        let values: Vec<Vec<u32>> = (range.first..range.first + range.count)
            .map(|at| entry(seeded, flags, at))
            .collect();
        let had = kept.get(&(range.pass, range.batch));
        let place = format!("{what}, pass {} batch {}", range.pass, range.batch);
        if range.flags & range_flags::CHANGED == 0 {
            assert_eq!(
                Some(&values),
                had,
                "{place}: a range not changed holds what it held"
            );
        } else {
            let mut made = Vec::with_capacity(values.len());
            let (mut at, mut used) = (0usize, None::<u32>);
            while at < values.len() {
                let e = range.first + at as u32;
                let (from, run) = (seeded.host.inst_from(e), seeded.host.inst_run(e));
                assert!(
                    run as usize > at && run <= range.count,
                    "{place}, entry {at}: run {run}"
                );
                if from == INST_NEW {
                    assert_eq!(run as usize, at + 1, "{place}, entry {at}: a new one's run");
                    made.push(values[at].clone());
                    at += 1;
                    continue;
                }
                let was = from & !INST_WRITTEN;
                let old =
                    had.unwrap_or_else(|| panic!("{place}, entry {at}: from {from} of no range"));
                // last frame's entries are named once each, in order
                assert!(
                    used.is_none_or(|used| was > used),
                    "{place}, entry {at}: from {was} after {used:?}"
                );
                if from & INST_WRITTEN != 0 {
                    assert_eq!(
                        run as usize,
                        at + 1,
                        "{place}, entry {at}: a written one's run"
                    );
                    assert_eq!(
                        old[was as usize][0], values[at][0],
                        "{place}, entry {at}: the same row"
                    );
                    made.push(values[at].clone());
                    used = Some(was);
                    at += 1;
                    continue;
                }
                // a run of kept ones: carried whole, from where they were, without reading the streams
                let count = run as usize - at;
                let end = was as usize + count;
                assert!(
                    end <= old.len(),
                    "{place}, entry {at}: a run past last frame's range"
                );
                made.extend(old[was as usize..end].iter().cloned());
                carried += count;
                used = Some(end as u32 - 1);
                at = run as usize;
            }
            assert!(
                made == values,
                "{place}: the records an adapter keeps are not the streams'"
            );
        }
        now.insert((range.pass, range.batch), values);
    }
    *kept = now;
    carried
}

/// The same change to every scene.
fn both(scenes: &mut [Seeded; 3], mut change: impl FnMut(&mut Seeded)) {
    for seeded in scenes {
        change(seeded);
    }
}

/// Where the levels and the occlusion come from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Source {
    /// The host's view inputs, by slot (the proof's frame).
    Host,
    /// The core's level-of-detail and occlusion stages, by drawable row (`LodOut`, `OcclusionOut`).
    Stages,
    /// The host's levels and the core's occlusion.
    Occlusion,
}

/// One drawable row of one view with other levels or another occlusion bit from the core's stages, as a moving
/// camera gives them: a level at once, a crossfade that starts, goes on or ends, a caster level, a bit flipped.
fn stage_change(
    stages: &mut Stages,
    levels: &mut [Vec<Input>],
    source: Source,
    random: &mut Sequence,
) {
    let view = random.below(stages.views);
    let row = 1 + random.below(stages.rows - 1);
    let kind = if source == Source::Occlusion {
        7
    } else {
        random.below(8)
    };
    let mut input = levels[view as usize][row as usize];
    let level = |random: &mut Sequence| match random.below(LEVELS as u32 + 1) as u8 {
        level if level as usize == LEVELS => NONE,
        level => level,
    };
    match kind {
        0 => input.levels = level(random),
        1 | 2 => {
            input.fade_levels = input.levels;
            input.levels = level(random);
            input.fade = -random.next().max(1e-6);
        }
        3 | 4 => input.fade = random.next() - 0.5,
        5 => {
            input.fade = 0.0;
            input.fade_levels = NONE;
        }
        6 => input.caster_levels = level(random),
        _ => {
            let occluded = random.below(2) == 1;
            stages.set_occluded(view, row, occluded);
            return;
        }
    }
    levels[view as usize][row as usize] = input;
    stages.set_levels(view, row, input);
}

/// One slot of one view with other inputs, as a camera's move gives it.
fn camera(scenes: &mut [Seeded; 3], random: &mut Sequence) {
    let views = scenes[0].inputs.len() as u32;
    let slots = scenes[0].inputs[0].len() as u32;
    let (view, slot) = (random.below(views) as usize, random.below(slots));
    let mut input = scenes[0].inputs[view][slot as usize];
    let level = |random: &mut Sequence| match random.below(LEVELS as u32 + 1) as u8 {
        level if level as usize == LEVELS => NONE,
        level => level,
    };
    match random.below(8) {
        // another level, at once
        0 => input.levels = level(random),
        // a crossfade starts
        1 | 2 => {
            input.fade_levels = input.levels;
            input.levels = level(random);
            input.fade = -random.next().max(1e-6);
        }
        // a crossfade goes on (or one starts from no level)
        3 | 4 => input.fade = random.next() - 0.5,
        // a crossfade ends
        5 => {
            input.fade = 0.0;
            input.fade_levels = NONE;
        }
        6 => input.hidden ^= 1,
        _ => input.caster_levels = level(random),
    }
    both(scenes, |seeded| {
        seeded.inputs[view][slot as usize] = input;
        seeded.host.input(view, slot, input);
    });
}

/// What one run of [`hold`] saw.
struct Seen {
    /// Words of table 10 and the streams compared, and instances held against the slow rules.
    compared: usize,
    held: usize,
    /// Frames of each kind of change.
    kinds: [u32; 17],
    /// Frames the lists can be made from last frame's on (only view inputs, and few, or a few rows' values,
    /// changed since a frame that was not cut short), and frames that change too many slots or rows for that to be
    /// the cheaper start.
    shaped: u32,
    too_many: u32,
    /// Frames whose lists had no room for all they list.
    truncated: u32,
    /// Entries of changed ranges an adapter carried from last frame's records without reading them (revision 4).
    carried: usize,
}

const ROWS: u32 = 480;
/// Room in the lists about what the seeded scene lists.
const ROOM_INSTANCES: u32 = 1250;
const ROOM_RANGES: u32 = 150;

/// Three cores given the same scene (with room in the lists for `instances` in `ranges`, or for everything), the
/// same changes for `frames` frames and the levels and occlusion of `source`: the first makes its lists from last
/// frame's where it can; the second walks every row each frame (it is written every live row's flags, with the
/// values they have: more rows than the lists are made from last frame's with); the third rebuilds everything each
/// frame (every frame is a full resync, which reads the tables whole and keeps nothing of last frame's lists). Every
/// frame, the first two must have published the same, `changed` flags, `inst_from` and `inst_run` included; and the
/// first must hold in its ranges and its streams what the full rebuild writes, byte for byte.
fn hold(frames: u32, room: Option<(u32, u32)>, source: Source) -> Seen {
    let scene = || match room {
        Some((instances, ranges)) => Seeded::with_room(77, ROWS, 5, 3, instances, ranges),
        None => Seeded::new(77, ROWS, 5, 3),
    };
    let mut scenes = [scene(), scene(), scene()];
    // the stages' columns, one for the three cores (they only read them), and the levels they hold
    let views = scenes[0].inputs.len() as u32;
    let mut stages = Stages::new(views, scenes[0].host.capacities.drawables);
    let mut levels = vec![vec![Input::at(0); stages.rows as usize]; views as usize];
    let mut random = Sequence::new(4242);
    if source != Source::Host {
        for view in 0..views {
            for row in 1..stages.rows {
                if source == Source::Stages {
                    let mut input = Input::at(random.below(LEVELS as u32) as u8);
                    if random.next() < 0.1 {
                        input.fade_levels = random.below(LEVELS as u32) as u8;
                        input.fade = -random.next().max(1e-6);
                    }
                    input.caster_levels = random.below(LEVELS as u32) as u8;
                    levels[view as usize][row as usize] = input;
                    stages.set_levels(view, row, input);
                }
                stages.set_occluded(view, row, random.next() < 0.2);
            }
        }
    }
    // some rows share their neighbour's slot, as the meshes of one renderer do
    both(&mut scenes, |seeded| {
        for at in (3..ROWS as usize).step_by(9) {
            if seeded.specs[at].slot != NO_SLOT {
                seeded.specs[at].slot = at as u32 - 1;
                seeded.host.set_slot(seeded.specs[at].handle, at as u32 - 1);
            }
        }
    });
    let mut compared = 0usize;
    let mut held = 0usize;
    let mut kinds = [0u32; 17];
    let all_passes = scenes[0].passes.clone();
    let (mut shaped, mut too_many) = (0u32, 0u32);
    let mut truncated_before = false;
    let mut truncations = 0u32;
    // the fewest and most instances listed, and the most ranges
    let mut listed = (u32::MAX, 0u32, 0u32);
    // what an adapter keeps of each core's lists, and the entries it carried without reading them
    let mut kept = [Kept::new(), Kept::new()];
    let mut carried = 0usize;
    for frame in 0..frames {
        let kind = if frame == 0 { 9 } else { random.below(120) };
        if kind >= 117 {
            // a refused frame: more passes than the capacities hold; its `plan` does nothing
            both(&mut scenes, |seeded| {
                let passes = seeded.host.passes;
                seeded.host.passes = seeded.host.capacities.passes as u16 + 1;
                assert_eq!(seeded.host.begin_with(0), Status::BadArgument);
                seeded.host.passes = passes;
                seeded.host.plan();
            });
        }
        if kind == 110 || kind == 111 {
            // the casters pass gone, or back
            both(&mut scenes, |seeded| {
                if seeded.passes.len() == all_passes.len() {
                    seeded.passes.pop();
                } else {
                    seeded.passes = all_passes.clone();
                }
                seeded.host.passes = seeded.passes.len() as u16;
            });
        }
        if kind == 112 || kind == 113 {
            // the last view's block of the inputs gone (its pass lists every row as one without a slot), or back
            both(&mut scenes, |seeded| {
                let views = seeded.inputs.len() as u16;
                seeded.host.views = if seeded.host.views == views {
                    views - 1
                } else {
                    views
                };
            });
        }
        if frame > 0 {
            let flags = if kind == 99 {
                frame_flags::FULL_RESYNC
            } else {
                0
            };
            for (at, seeded) in scenes.iter_mut().enumerate() {
                let flags = if at == 2 {
                    frame_flags::FULL_RESYNC
                } else {
                    flags
                };
                assert_eq!(seeded.host.begin_with(flags), Status::Ok);
            }
        }
        let row = 2 + random.below(ROWS - 2) as usize;
        let what = match kind {
            // a camera's frame: a few slots
            0..=54 => {
                for _ in 0..1 + random.below(12) {
                    camera(&mut scenes, &mut random);
                }
                0
            }
            // nothing at all
            55..=62 => 1,
            // rows move, with or without a camera's change
            63..=74 => {
                let (offset, step) = (random.below(ROWS) as usize, 40 + random.below(200) as usize);
                let moved: Vec<(usize, [f32; 16])> = (offset..ROWS as usize)
                    .step_by(step)
                    .map(|at| (at, translation(random.next(), random.next(), random.next())))
                    .collect();
                both(&mut scenes, |seeded| {
                    for &(at, world) in &moved {
                        if seeded.specs[at].flags != 0 {
                            seeded.host.set_world(seeded.specs[at].handle, world);
                        }
                    }
                });
                if kind % 2 == 0 {
                    camera(&mut scenes, &mut random);
                }
                2
            }
            // a row's parameters
            75..=79 => {
                let mut params = [0.0; 16];
                params[..4].copy_from_slice(&[random.next(), random.next(), 0.5, 0.25]);
                both(&mut scenes, |seeded| {
                    if seeded.specs[row].flags != 0 {
                        seeded.host.set_params(seeded.specs[row].handle, params);
                    }
                });
                3
            }
            // new inputs for every slot: too many for last frame's lists to be the cheaper start
            80..=84 => {
                both(&mut scenes, |seeded| seeded.new_inputs(0.2));
                4
            }
            // a row shown or not
            85..=89 => {
                both(&mut scenes, |seeded| {
                    let spec = &mut seeded.specs[row];
                    if spec.flags != 0 {
                        spec.flags ^= drawable_flags::VISIBLE;
                        seeded.host.set_flags(spec.handle, spec.flags);
                    }
                });
                camera(&mut scenes, &mut random);
                5
            }
            // a row with another row's slot, or another place in the order
            90..=93 => {
                let other = random.below(ROWS);
                both(&mut scenes, |seeded| {
                    let spec = &mut seeded.specs[row];
                    if spec.flags == 0 {
                        return;
                    }
                    if kind % 2 == 0 {
                        spec.slot = other;
                        seeded.host.set_slot(spec.handle, other);
                    } else {
                        spec.sort_id = other + 1;
                        seeded.host.set_sort_id(spec.handle, other + 1);
                    }
                });
                6
            }
            // a row that draws another row's batches
            94..=95 => {
                let other = random.below(ROWS) as usize;
                both(&mut scenes, |seeded| {
                    let (levels, casters) =
                        (seeded.specs[other].levels, seeded.specs[other].casters);
                    let spec = &mut seeded.specs[row];
                    if spec.flags == 0 {
                        return;
                    }
                    (spec.levels, spec.casters) = (levels, casters);
                    seeded.host.set_level_rows(spec.handle, levels);
                    seeded.host.set_caster_rows(spec.handle, casters);
                });
                7
            }
            // a row freed
            96..=98 => {
                both(&mut scenes, |seeded| {
                    let spec = &mut seeded.specs[row];
                    if spec.flags != 0 {
                        seeded.host.free(spec.handle);
                        spec.flags = 0;
                    }
                });
                8
            }
            // many slots: about as many as the lists are made from last frame's with, some more, some fewer
            100..=103 => {
                for _ in 0..60 + random.below(200) {
                    camera(&mut scenes, &mut random);
                }
                10
            }
            // many rows move: about as many as the lists are made from last frame's with, or more
            104..=106 => {
                let (offset, step) = (random.below(8) as usize, 3 + random.below(10) as usize);
                let moved: Vec<(usize, [f32; 16])> = (offset..ROWS as usize)
                    .step_by(step)
                    .map(|at| (at, translation(random.next(), random.next(), random.next())))
                    .collect();
                both(&mut scenes, |seeded| {
                    for &(at, world) in &moved {
                        if seeded.specs[at].flags != 0 {
                            seeded.host.set_world(seeded.specs[at].handle, world);
                        }
                    }
                });
                camera(&mut scenes, &mut random);
                11
            }
            // a freed row made again, as it was
            107..=109 => {
                let world = translation(random.next(), random.next(), random.next());
                both(&mut scenes, |seeded| {
                    let spec = seeded.specs[row];
                    if spec.flags != 0 {
                        return;
                    }
                    let flags = DRAWN | drawable_flags::FADE | drawable_flags::CAST_SHADOW;
                    let handle = seeded.host.drawable(flags, 0, world);
                    seeded.host.set_level_rows(handle, spec.levels);
                    seeded.host.set_caster_rows(handle, spec.casters);
                    seeded.host.set_layers(handle, spec.layers);
                    seeded.host.set_slot(handle, spec.slot);
                    seeded.host.set_sort_id(handle, spec.sort_id);
                    seeded.specs[row] = Spec {
                        handle,
                        flags,
                        ..spec
                    };
                });
                camera(&mut scenes, &mut random);
                12
            }
            // the casters pass gone or back, above
            110..=111 => {
                camera(&mut scenes, &mut random);
                13
            }
            // the last view's block of the inputs gone or back, above
            112..=113 => {
                camera(&mut scenes, &mut random);
                14
            }
            // crossfades start in many slots: two copies listed each, more than a tight room holds
            114..=116 => {
                for _ in 0..20 + random.below(60) {
                    camera(&mut scenes, &mut random);
                }
                15
            }
            // after a refused frame
            117..=119 => {
                camera(&mut scenes, &mut random);
                16
            }
            // read whole, with a moved row
            _ => {
                let world = translation(random.next(), random.next(), random.next());
                both(&mut scenes, |seeded| {
                    if seeded.specs[row].flags != 0 {
                        seeded.host.set_world(seeded.specs[row].handle, world);
                    }
                });
                9
            }
        };
        kinds[what] += 1;
        // the core's stages give a few rows other levels or bits (not on a frame with nothing at all)
        if source != Source::Host && what != 1 {
            let count = if what == 10 {
                60 + random.below(200)
            } else {
                random.below(8)
            };
            for _ in 0..count {
                stage_change(&mut stages, &mut levels, source, &mut random);
            }
        }
        // the second core's lists are made from every row: every live row's flags are written
        let walked = &mut scenes[1];
        for spec in walked.specs.clone() {
            if spec.flags != 0 {
                walked.host.set_flags(spec.handle, spec.flags);
            }
        }

        both(&mut scenes, |seeded| {
            if source == Source::Host {
                seeded.host.plan();
            } else {
                seeded.host.plan_with(stages.lod(), stages.occlusion());
            }
        });
        let [from_last, walked, rebuilt] = &mut scenes;
        let (ranges, bits) = published(from_last);
        let (walked_ranges, walked_bits) = published(walked);
        // against the full rebuild: the same ranges but for `changed` (every range of a rebuild is), the same values
        let (mine, theirs) = (values(from_last), values(rebuilt));
        if mine.0 != theirs.0 {
            let at = mine.0.iter().zip(&theirs.0).position(|(a, b)| a != b);
            panic!(
                "frame {frame} (kind {what}): table 10 against the full rebuild's: {} against {} ranges, first \
                 differing {:?} against {:?}",
                mine.0.len(),
                theirs.0.len(),
                at.map(|at| mine.0[at]),
                at.map(|at| theirs.0[at])
            );
        }
        assert!(
            mine.1 == theirs.1,
            "frame {frame} (kind {what}): the streams differ from the full rebuild's"
        );
        assert_eq!(
            ranges, walked_ranges,
            "frame {frame} (kind {what}): table 10"
        );
        assert!(
            bits == walked_bits,
            "frame {frame} (kind {what}): the streams differ"
        );
        // the rest of what batching publishes: counts, each pass's span, what was left out
        let (out, walked_out) = (
            from_last.host.core.frame.batch,
            walked.host.core.frame.batch,
        );
        assert_eq!(
            (out.ranges, out.instances, out.truncated),
            (
                walked_out.ranges,
                walked_out.instances,
                walked_out.truncated
            ),
            "frame {frame} (kind {what}): counts"
        );
        assert_eq!(
            (out.ranges_left_out, out.instances_left_out),
            (walked_out.ranges_left_out, walked_out.instances_left_out),
            "frame {frame} (kind {what}): left out"
        );
        assert_eq!(
            out.spans(),
            walked_out.spans(),
            "frame {frame} (kind {what}): spans"
        );
        assert_eq!(out.spans().len(), from_last.passes.len());
        compared += bits.len();
        // what an adapter keeps of the streams, from `inst_from` and `inst_run`, is the streams, on both paths
        carried += hold_carry(
            &mut kept[0],
            from_last,
            &format!("frame {frame} (kind {what}), from last frame's"),
        );
        carried += hold_carry(
            &mut kept[1],
            walked,
            &format!("frame {frame} (kind {what}), walked"),
        );
        // (lists cut short are not the rules' lists: the slow rules list everything)
        // (the slow rules read the host's inputs only)
        if source == Source::Host && !out.truncated && (frame % 61 == 0 || what >= 5) {
            held += assert_model(from_last, &format!("frame {frame}, from last frame's"));
            held += assert_model(walked, &format!("frame {frame}, walked"));
        }
        // what the seed gave: frames shaped for the lists from last frame's, frames with too much for that
        shaped += u32::from(matches!(what, 0 | 2 | 3 | 15 | 16) && !truncated_before);
        too_many += u32::from(matches!(what, 4 | 10 | 11));
        truncated_before = out.truncated;
        truncations += u32::from(out.truncated);
        listed = (
            listed.0.min(out.instances),
            listed.1.max(out.instances),
            listed.2.max(out.ranges),
        );
    }
    let seen = Seen {
        compared,
        held,
        kinds,
        shaped,
        too_many,
        truncated: truncations,
        carried,
    };
    println!(
        "{} words compared, {} instances held against the rules, kinds {:?}, {} frames shaped for the lists from \
         last frame's, {} with too much changed, {} cut short; {} to {} instances, up to {} ranges; {} entries of \
         changed ranges carried unread",
        seen.compared,
        seen.held,
        seen.kinds,
        seen.shaped,
        seen.too_many,
        seen.truncated,
        listed.0,
        listed.1,
        listed.2,
        seen.carried
    );
    assert!(
        seen.kinds.iter().all(|&count| count > 10),
        "{:?}",
        seen.kinds
    );
    seen
}

#[test]
fn lists_made_from_last_frames_are_the_walks_bit_for_bit_frame_after_frame() {
    let seen = hold(4000, None, Source::Host);
    assert!(
        seen.compared > 50_000_000,
        "{} words compared",
        seen.compared
    );
    assert!(seen.held > 500_000, "{} instances held", seen.held);
    assert!(seen.shaped > 2000, "{} frames shaped", seen.shaped);
    assert!(
        seen.too_many > 300,
        "{} frames with too much",
        seen.too_many
    );
    assert_eq!(seen.truncated, 0);
    assert!(seen.carried > 500_000, "{} entries carried", seen.carried);
}

#[test]
fn lists_made_from_last_frames_are_the_walks_with_too_little_room() {
    // about as much room as the seeded scene lists: frames with more crossfades or more rows shown have too little
    let seen = hold(2000, Some((ROOM_INSTANCES, ROOM_RANGES)), Source::Host);
    assert!(seen.truncated > 100, "{} frames cut short", seen.truncated);
    assert!(
        seen.truncated < 1900,
        "{} frames cut short: nothing fit",
        seen.truncated
    );
    assert!(seen.shaped > 600, "{} frames shaped", seen.shaped);
    assert!(seen.carried > 300_000, "{} entries carried", seen.carried);
}

#[test]
fn lists_made_from_last_frames_are_the_walks_with_the_core_s_levels_and_occlusion() {
    // task B6b: the levels and the occlusion bits by drawable row, from the core's stages
    let seen = hold(2500, None, Source::Stages);
    assert!(
        seen.compared > 20_000_000,
        "{} words compared",
        seen.compared
    );
    assert!(seen.shaped > 1200, "{} frames shaped", seen.shaped);
    assert!(seen.carried > 300_000, "{} entries carried", seen.carried);
}

#[test]
fn lists_made_from_last_frames_are_the_walks_with_the_core_s_occlusion_alone() {
    let seen = hold(1500, Some((ROOM_INSTANCES, ROOM_RANGES)), Source::Occlusion);
    assert!(seen.shaped > 300, "{} frames shaped", seen.shaped);
}
