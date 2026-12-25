//! The local lights' face lists (task C18) through `casters::run`, over frames: off is the proof's frame; a light's
//! budget and the lists' rooms leave instances out and count them; lights come and go; rows are freed and made again;
//! movers go to a split face's moving list and back. What each face takes is held to the TypeScript in
//! `casters_local_vectors.rs`; here, to the casters pass and to the frames before.

mod casters_host;

use casters_host::cull_host::common::row;
use casters_host::cull_host::{cube, translation};
use casters_host::{capacities, Cascade, Host};
use render_abi::tables::{light_flags, light_kind, pass_which, shadow_quality};
use render_abi::{Caster, Instance, Moved, PassRange};
use render_core::{casters, lights};

const CASTING: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
const ALL_LAYERS: u32 = u32::MAX;

/// The whole cone angle of a spot at (3, 3, 0) looking down whose pyramid's sides, at the bottom of a box of half-size
/// 0.25 on y = 0, stand at x = 0.75 and 5.25: midway between the casters at whole metres, so it takes those at 1 to 5.
const EDGE_AT_5: f32 = 2.0 * 0.605_6;

/// A host whose frames carry the light stage, high shadows, and a cascade pass beside the casters pass.
fn host(local: bool, lit: bool) -> Host {
    let mut caps = capacities(64, 4, 64, 256, 1024);
    caps.lights = 8;
    let mut host = Host::new(caps);
    host.settle = 3;
    host.shadow_quality = shadow_quality::HIGH;
    host.cascades = vec![Cascade {
        planes: vec![-1.0, 0.0, 0.0, 4.6],
        size: [0.0; 4],
    }];
    host.cascade_pass(0, pass_which::ALL, 0);
    lights::set_lighting(&mut host.core.lights, lit);
    casters::set_local_casters(&mut host.core.casters, local);
    host
}

fn point(host: &mut Host, at: [f32; 4]) -> u32 {
    host.light(
        light_kind::POINT,
        CASTING,
        ALL_LAYERS,
        at,
        [0.0, 0.0, 1.0, 0.0],
        0.0,
    )
}

fn spot(host: &mut Host, at: [f32; 4], direction: [f32; 3], angle: f32) -> u32 {
    let [x, y, z] = direction;
    host.light(
        light_kind::SPOT,
        CASTING,
        ALL_LAYERS,
        at,
        [x, y, z, 0.0],
        angle,
    )
}

/// Ten casters along x from 0 to 9 over two batches, the first five in the first.
fn row_of_casters(host: &mut Host) -> (Vec<u32>, [u32; 2]) {
    let batches = [host.plain_batch(cube(0.25)), host.plain_batch(cube(0.25))];
    let casters = (0..10)
        .map(|i| host.caster(batches[i / 5], translation(i as f32, 0.0, 0.0), 0))
        .collect();
    (casters, batches)
}

/// Everything a frame of the casters stage leaves for the passes and the feed, but the local lists.
#[derive(Debug, PartialEq)]
struct Proof {
    counts: [u32; 9],
    truncated: bool,
    spans: Vec<render_core::batch::PassSpan>,
    ranges: Vec<(u16, u16, u32, u32, u32)>,
    entries: Vec<(u32, [f32; 16])>,
    rows: Vec<(u32, u32, u16, u16, u32, [f32; 6], u32, u32)>,
    moved: Vec<u32>,
}

fn proof(host: &mut Host) -> Proof {
    use casters_host::cull_host::common::read;
    use casters_host::{CASTERS, INSTANCES, MOVED, RANGES};
    let out = host.core.frame.casters;
    let core = &mut host.core;
    let ranges = (0..out.ranges as usize)
        .map(|at| {
            (
                read(core, RANGES, PassRange::pass.index(), at),
                read(core, RANGES, PassRange::flags.index(), at),
                read(core, RANGES, PassRange::batch.index(), at),
                read(core, RANGES, PassRange::first.index(), at),
                read(core, RANGES, PassRange::count.index(), at),
            )
        })
        .collect();
    let entries = (0..out.instances as usize)
        .map(|at| {
            (
                read(core, INSTANCES, Instance::inst_row.index(), at),
                read(core, INSTANCES, Instance::inst_world.index(), at),
            )
        })
        .collect();
    let rows = (0..out.casters as usize)
        .map(|at| {
            (
                read(core, CASTERS, Caster::caster_id.index(), at),
                read(core, CASTERS, Caster::drawable.index(), at),
                read(core, CASTERS, Caster::submesh.index(), at),
                read(core, CASTERS, Caster::flags.index(), at),
                read(core, CASTERS, Caster::instance.index(), at),
                read(core, CASTERS, Caster::bounds.index(), at),
                read(core, CASTERS, Caster::version.index(), at),
                read(core, CASTERS, Caster::batch.index(), at),
            )
        })
        .collect();
    let moved = (0..out.moved as usize)
        .map(|at| read(core, MOVED, Moved::caster.index(), at))
        .collect();
    Proof {
        counts: [
            out.ranges,
            out.instances,
            out.casters,
            out.moved,
            out.casters_pass,
            out.cascade_passes,
            out.casters_left_out,
            out.ranges_left_out,
            out.instances_left_out,
        ],
        truncated: out.truncated,
        spans: out.spans().to_vec(),
        ranges,
        entries,
        rows,
        moved,
    }
}

/// Three frames of the same scene (made, one caster moved, one freed), with a point and a spot light that cast when
/// `shadowed`: what the stage leaves each frame but the local lists, and the local lists' face count.
fn three_frames(local: bool, lit: bool, shadowed: bool) -> (Vec<Proof>, u32) {
    let mut host = host(local, lit);
    host.begin();
    let flags = if shadowed {
        CASTING
    } else {
        CASTING & !light_flags::CASTS_SHADOWS
    };
    let p = point(&mut host, [2.0, 0.0, 0.0, 6.0]);
    host.set_light_flags(p, flags);
    let s = spot(&mut host, [5.0, 4.0, 0.0, 10.0], [0.0, -1.0, 0.0], 1.0);
    host.set_light_flags(s, flags);
    let (casters, _) = row_of_casters(&mut host);
    host.lit_run();
    let mut proofs = vec![proof(&mut host)];
    let mut faces = host.core.frame.casters.local.faces.len();
    host.lit_frame(|host| host.set_world(casters[2], translation(2.0, 1.0, 0.0)));
    proofs.push(proof(&mut host));
    faces += host.core.frame.casters.local.faces.len();
    host.lit_frame(|host| host.free(casters[7]));
    proofs.push(proof(&mut host));
    faces += host.core.frame.casters.local.faces.len();
    (proofs, faces)
}

#[test]
fn off_or_without_a_shadowed_local_light_the_frame_is_the_proofs() {
    let (proof_frames, none) = three_frames(false, false, true);
    assert_eq!(none, 0);
    assert!(proof_frames[0].counts[1] > 10, "the cascade has instances");
    // the lists on, the light stage off (as in the built module until revision 7)
    let (frames, faces) = three_frames(true, false, true);
    assert_eq!(faces, 0);
    assert_eq!(frames, proof_frames);
    // the light stage on, the lists off
    let (frames, faces) = three_frames(false, true, true);
    assert_eq!(faces, 0);
    assert_eq!(frames, proof_frames);
    // both on, but no light casts
    let (frames, faces) = three_frames(true, true, false);
    assert_eq!(faces, 0);
    assert_eq!(frames, proof_frames);
    // both on with shadowed lights: the lists are made, and nothing else of the frame differs
    let (frames, faces) = three_frames(true, true, true);
    assert_eq!(faces, 3 * 7);
    assert_eq!(frames, proof_frames);
}

#[test]
fn shadows_off_lists_nothing() {
    let mut host = host(true, true);
    host.shadow_quality = shadow_quality::OFF;
    host.begin();
    point(&mut host, [2.0, 0.0, 0.0, 6.0]);
    row_of_casters(&mut host);
    let out = host.lit_run();
    assert_eq!(out.local.lights, 0);
    assert!(out.local.faces.is_empty());
}

#[test]
fn a_face_list_is_the_casters_pass_instances_one_range_a_batch() {
    let mut host = host(true, true);
    host.begin();
    // a spot over x = 3 looking down, reaching 6 m: the casters at x = 1 to 5 are in its pyramid
    spot(&mut host, [3.0, 3.0, 0.0, 6.0], [0.0, -1.0, 0.0], EDGE_AT_5);
    let (casters, batches) = row_of_casters(&mut host);
    host.lit_run();
    let local = host.local();
    assert_eq!(local.len(), 1);
    let (face, ranges, entries) = &local[0];
    assert_eq!((face.face, face.which), (0, pass_which::ALL));
    // the casters pass's entries are 0 to 9 in batch then row order: casters 1 to 5 reach the cone's sides
    let drawn: Vec<u32> = entries.iter().map(|&e| host.inst_row(e)).collect();
    let want: Vec<u32> = casters[1..6].iter().map(|&c| row(c) as u32).collect();
    assert_eq!(drawn, want);
    assert_eq!(
        ranges
            .iter()
            .map(|r| (r.batch, r.count))
            .collect::<Vec<_>>(),
        [(row(batches[0]) as u32, 4), (row(batches[1]) as u32, 1)]
    );
}

#[test]
fn a_lights_budget_leaves_the_rest_of_a_face_list_out_and_counts_it() {
    let mut host = host(true, true);
    host.begin();
    let p = point(&mut host, [4.5, 0.0, 0.0, 20.0]);
    let (casters, _) = row_of_casters(&mut host);
    host.lit_run();
    let whole = host.local();
    // +x takes 5..9 (the ones at 4 and 5 reach both), âˆ’x 0..5
    let sizes: Vec<usize> = whole.iter().map(|g| g.2.len()).collect();
    let total: usize = sizes.iter().sum();
    assert!(sizes[0] > 3 && sizes[1] > 3, "{sizes:?}");

    host.begin();
    assert!(casters::set_local_light(
        &mut host.core.casters,
        row(p) as u32,
        0,
        3
    ));
    let out = host.lit_run();
    let cut = host.local();
    for ((_, _, all), (face, _, kept)) in whole.iter().zip(&cut) {
        assert_eq!(kept.len(), all.len().min(3), "face {}", face.face);
        assert_eq!(&all[..kept.len()], &kept[..]);
    }
    let kept: usize = cut.iter().map(|g| g.2.len()).sum();
    assert_eq!(out.local.entries_left_out as usize, total - kept);
    assert!(out.truncated);
    let _ = casters;
}

#[test]
fn a_full_entry_room_leaves_instances_out_and_counts_them() {
    // fourteen stream entries: the local lists' room is the instance capacity, and the point light's six faces hold
    // more than that
    let mut caps = capacities(64, 4, 64, 256, 14);
    caps.lights = 4;
    let mut host = Host::new(caps);
    host.shadow_quality = shadow_quality::HIGH;
    lights::set_lighting(&mut host.core.lights, true);
    casters::set_local_casters(&mut host.core.casters, true);
    host.begin();
    point(&mut host, [4.5, 0.0, 0.0, 20.0]);
    row_of_casters(&mut host);
    let out = host.lit_run();
    let lists = host.local();
    let kept: u32 = lists.iter().map(|g| g.2.len() as u32).sum();
    assert_eq!(kept, 14);
    assert!(out.local.entries_left_out > 0);
    assert!(out.truncated);
    // nothing written past the room: the lists are whole ranges
    for (face, ranges, entries) in &lists {
        assert_eq!(ranges.iter().map(|r| r.count).sum::<u32>(), face.entries);
        assert_eq!(entries.len() as u32, face.entries);
    }
}

#[test]
fn a_light_added_and_removed_between_frames() {
    let mut host = host(true, true);
    host.begin();
    let (casters, _) = row_of_casters(&mut host);
    host.lit_run();
    assert_eq!(host.core.frame.casters.local.lights, 0);

    // a spot comes on
    let mut light = 0;
    host.lit_frame(|host| light = spot(host, [3.0, 3.0, 0.0, 6.0], [0.0, -1.0, 0.0], EDGE_AT_5));
    let first = host.local();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].2.len(), 5);

    // disabled: no list; enabled again: the same list
    host.lit_frame(|host| host.set_light_flags(light, CASTING & !light_flags::ENABLED));
    assert!(host.local().is_empty());
    host.lit_frame(|host| host.set_light_flags(light, CASTING));
    assert_eq!(host.local(), first);

    // moved away: nothing in reach, an empty face
    host.lit_frame(|host| host.set_light_at(light, [40.0, 3.0, 0.0, 6.0]));
    let away = host.local();
    assert_eq!(away.len(), 1);
    assert!(away[0].2.is_empty() && away[0].1.is_empty());

    // removed: no list
    host.lit_frame(|host| host.free_light(light));
    assert!(host.local().is_empty());
    assert_eq!(host.core.frame.casters.local.lights, 0);
    let _ = casters;
}

#[test]
fn a_freed_light_row_forgets_the_pages_word_and_a_new_light_takes_the_row() {
    let mut host = host(true, true);
    host.settle = 3;
    host.begin();
    let light = point(&mut host, [4.5, 0.0, 0.0, 20.0]);
    let (casters, _) = row_of_casters(&mut host);
    host.set_flags(
        casters[0],
        casters_host::CASTS | render_abi::drawable_flags::SKINNED,
    );
    assert!(casters::set_local_light(
        &mut host.core.casters,
        row(light) as u32,
        casters::local::SPLIT,
        2
    ));
    host.lit_run();
    let split = host.local();
    assert_eq!(split.len(), 12);
    assert!(split.iter().all(|g| g.2.len() <= 2));

    host.lit_frame(|host| host.free_light(light));
    assert!(host.local().is_empty());

    // the row is handed out again (the frame after it was freed) to a new light: one list a face, no budget
    let mut again = 0;
    host.lit_frame(|host| again = point(host, [4.5, 0.0, 0.0, 20.0]));
    assert_eq!(row(again), row(light));
    let fresh = host.local();
    assert_eq!(fresh.len(), 6);
    assert!(fresh.iter().all(|g| g.0.which == pass_which::ALL));
    assert!(fresh[0].2.len() > 2);
}

#[test]
fn drawable_rows_freed_and_made_again_leave_and_join_the_lists() {
    let mut host = host(true, true);
    host.begin();
    spot(&mut host, [3.0, 3.0, 0.0, 6.0], [0.0, -1.0, 0.0], EDGE_AT_5);
    let (mut casters, batches) = row_of_casters(&mut host);
    host.lit_run();
    let rows = |host: &mut Host| -> Vec<u32> {
        host.local()[0]
            .2
            .clone()
            .into_iter()
            .map(|e| host.inst_row(e))
            .collect()
    };
    assert_eq!(rows(&mut host).len(), 5);

    let gone = casters[3];
    host.lit_frame(|host| host.free(gone));
    let after: Vec<u32> = rows(&mut host);
    assert_eq!(after.len(), 4);
    assert!(!after.contains(&(row(gone) as u32)));

    // a new drawable where the freed one stood takes a row (the freed one's, once it is back in the supply)
    let mut made = 0;
    host.lit_frame(|host| made = host.caster(batches[0], translation(3.0, 0.0, 0.0), 0));
    host.lit_frame(|_| {});
    casters[3] = made;
    let now = rows(&mut host);
    assert_eq!(now.len(), 5);
    assert!(now.contains(&(row(made) as u32)));
}

#[test]
fn a_mover_goes_to_a_split_faces_moving_list_and_back_when_it_settles() {
    let mut host = host(true, true);
    host.settle = 3;
    host.begin();
    let light = spot(&mut host, [3.0, 3.0, 0.0, 6.0], [0.0, -1.0, 0.0], EDGE_AT_5);
    let (casters, _) = row_of_casters(&mut host);
    assert!(casters::set_local_light(
        &mut host.core.casters,
        row(light) as u32,
        casters::local::SPLIT,
        0
    ));
    host.lit_run();
    let lists = |host: &mut Host| -> (Vec<u32>, Vec<u32>) {
        let local = host.local();
        assert_eq!(local.len(), 2);
        assert_eq!(
            (local[0].0.which, local[1].0.which),
            (pass_which::STILL, pass_which::MOVING)
        );
        let still = local[0].2.iter().map(|&e| host.inst_row(e)).collect();
        let moving = local[1].2.iter().map(|&e| host.inst_row(e)).collect();
        (still, moving)
    };
    let (still, moving) = lists(&mut host);
    assert_eq!((still.len(), moving.len()), (5, 0));

    host.lit_frame(|host| host.set_world(casters[2], translation(2.0, 0.5, 0.0)));
    let (still, moving) = lists(&mut host);
    assert_eq!(moving, [row(casters[2]) as u32]);
    assert_eq!(still.len(), 4);

    for _ in 0..6 {
        host.lit_frame(|_| {});
    }
    let (still, moving) = lists(&mut host);
    assert_eq!((still.len(), moving.len()), (5, 0));
}

#[test]
fn the_pages_word_is_refused_past_the_light_rows_and_while_the_lists_are_off() {
    let mut host = host(false, true);
    host.begin();
    assert!(!casters::set_local_light(&mut host.core.casters, 1, 0, 0));
    casters::set_local_casters(&mut host.core.casters, true);
    // not before a `frame_begin` reserved them
    assert!(!casters::set_local_light(&mut host.core.casters, 1, 0, 0));
    host.begin();
    assert!(casters::set_local_light(&mut host.core.casters, 1, 0, 0));
    assert!(!casters::set_local_light(&mut host.core.casters, 8, 0, 0));
}
