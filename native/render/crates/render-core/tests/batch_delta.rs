//! The lists made from last frame's against the lists made from every row (`batch/delta.rs` against the walk), frame
//! after frame, bit for bit.
//!
//! Two cores are given the same seeded scene and the same changes for thousands of frames: a camera's (a few slots
//! of a view with another level, a crossfade that starts, goes on or ends, a row seen or not, a caster level),
//! rows that move or get other parameters, frames with nothing, frames with new inputs for every slot, rows whose
//! flags, slot, order or batches are written, rows freed, and frames read whole. The second core is also written
//! one row's `flags` with the value it has in every frame, which names a group of the columns the list rules read:
//! it makes its lists from every row each time, and the first where it can from last frame's. After every `plan`
//! the two must have published the same ranges (table 10, flags and all) with the same entries of every stream a
//! range's batch has; and every so often both are held against the rules written the slow way.
//!
//! That the first core does make its lists from last frame's was shown by breaking that path and no other: with a
//! change of only a fade value left out of the edits, the third frame's table 10 differs; with the ranges that
//! keep their instances not moved in the streams, the second frame's streams do.

mod batch_host;

use batch_host::seeded::{assert_model, Seeded, LEVELS};
use batch_host::{translation, Range, Sequence, NONE, NO_SLOT};
use render_abi::tables::{batch_flags, drawable_flags};
use render_core::{frame_flags, Status};

/// Everything a host can read of the last plan's lists: table 10, and each range's entries of the streams its batch
/// has, as bits.
fn published(seeded: &mut Seeded) -> (Vec<Range>, Vec<u32>) {
    let ranges = seeded.host.ranges();
    let mut bits = Vec::new();
    for range in &ranges {
        let flags = seeded.batch_flags[range.batch as usize];
        for at in range.first..range.first + range.count {
            bits.push(seeded.host.inst_row(at));
            bits.extend(seeded.host.inst_world(at).map(f32::to_bits));
            bits.extend(seeded.host.inst_prev(at).map(f32::to_bits));
            if flags & batch_flags::FADE != 0 {
                bits.push(seeded.host.inst_fade(at).to_bits());
            }
            if flags & batch_flags::LIGHTMAP != 0 {
                bits.extend(seeded.host.inst_st(at).map(f32::to_bits));
            }
        }
    }
    (ranges, bits)
}

/// The same change to both scenes.
fn both(scenes: &mut [Seeded; 2], mut change: impl FnMut(&mut Seeded)) {
    for seeded in scenes {
        change(seeded);
    }
}

/// One slot of one view with other inputs, as a camera's move gives it.
fn camera(scenes: &mut [Seeded; 2], random: &mut Sequence) {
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

#[test]
fn lists_made_from_last_frames_are_the_walks_bit_for_bit_frame_after_frame() {
    const ROWS: u32 = 480;
    const FRAMES: u32 = 3000;
    let mut scenes = [Seeded::new(77, ROWS, 5, 3), Seeded::new(77, ROWS, 5, 3)];
    // some rows share their neighbour's slot, as the meshes of one renderer do
    both(&mut scenes, |seeded| {
        for at in (3..ROWS as usize).step_by(9) {
            if seeded.specs[at].slot != NO_SLOT {
                seeded.specs[at].slot = at as u32 - 1;
                seeded.host.set_slot(seeded.specs[at].handle, at as u32 - 1);
            }
        }
    });
    let mut random = Sequence::new(4242);
    // the row the second core is written every frame, and never freed
    const WRITTEN: usize = 1;
    let mut compared = 0usize;
    let mut held = 0usize;
    let mut kinds = [0u32; 10];
    for frame in 0..FRAMES {
        let kind = if frame == 0 { 9 } else { random.below(100) };
        if frame > 0 {
            let flags = if kind == 99 {
                frame_flags::FULL_RESYNC
            } else {
                0
            };
            both(&mut scenes, |seeded| {
                assert_eq!(seeded.host.begin_with(flags), Status::Ok);
            });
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
        // the second core's lists are made from every row: a group the list rules read is written
        let spec = scenes[1].specs[WRITTEN];
        scenes[1].host.set_flags(spec.handle, spec.flags);

        both(&mut scenes, |seeded| {
            seeded.host.plan();
        });
        let [from_last, walked] = &mut scenes;
        let (ranges, bits) = published(from_last);
        let (walked_ranges, walked_bits) = published(walked);
        assert_eq!(
            ranges, walked_ranges,
            "frame {frame} (kind {what}): table 10"
        );
        assert!(
            bits == walked_bits,
            "frame {frame} (kind {what}): the streams differ"
        );
        compared += bits.len();
        if frame % 61 == 0 || what >= 5 {
            held += assert_model(from_last, &format!("frame {frame}, from last frame's"));
            held += assert_model(walked, &format!("frame {frame}, walked"));
        }
    }
    assert!(kinds.iter().all(|&count| count > 10), "{kinds:?}");
    println!("{compared} words compared, {held} instances held against the rules, {kinds:?}");
    assert!(compared > 50_000_000, "{compared} words compared");
    assert!(held > 500_000, "{held} instances held against the rules");
}
