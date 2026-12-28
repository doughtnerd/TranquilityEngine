//! The instance cull's twin (task F25; `instance_cull/twin.rs`): the test a GPU must answer for a box and a pyramid,
//! and the compaction, over the words the kernel reads. The null device runs no kernel, so these are what holds the
//! formula: a wall hides what is behind it and nothing in front; a box off the old picture's edge, across the
//! camera's plane or grown past either by the camera's motion is drawn; a pyramid never written hides nothing; a
//! moving instance is never tested; a record kept is copied whole.

use render_abi::Capacities;
use render_core::clusters::layout::{pyramid_levels, pyramid_start, pyramid_texels};
use render_core::instance_cull::layout::*;
use render_core::instance_cull::plan::Plan;
use render_core::instance_cull::twin;

const NEAR: f32 = 0.1;
const FAR: f32 = 100.0;
const SIZE: [u32; 2] = [64, 32];

/// A camera at the origin looking along +Z, 90° across both axes: its clip matrix, column-major, depth 0 at the near
/// plane and 1 at the far.
fn perspective() -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = FAR / (FAR - NEAR);
    m[11] = 1.0;
    m[14] = -FAR * NEAR / (FAR - NEAR);
    m
}

/// The same camera, orthographic: one unit to each edge.
fn orthographic() -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0 / (FAR - NEAR);
    m[14] = -NEAR / (FAR - NEAR);
    m[15] = 1.0;
    m
}

/// The device depth of a point `metres` in front of the camera.
fn depth(clip: &[f32; 16], metres: f32) -> f32 {
    (clip[10] * metres + clip[14]) / (clip[11] * metres + clip[15])
}

/// A view's block that tests, with the pyramid's first texel at `first`.
fn view(clip: [f32; 16], first: u32) -> [u32; VIEW_WORDS] {
    let mut block = [0u32; VIEW_WORDS];
    for (k, value) in clip.iter().enumerate() {
        block[VIEW_CLIP + k] = value.to_bits();
    }
    let orthographic = clip[15] == 1.0;
    block[VIEW_FLAGS] = VIEW_TESTS | if orthographic { VIEW_ORTHOGRAPHIC } else { 0 };
    block[VIEW_PYRAMID_WIDTH] = SIZE[0];
    block[VIEW_PYRAMID_HEIGHT] = SIZE[1];
    block[VIEW_PYRAMID_FIRST] = first;
    block[VIEW_PYRAMID_TOP] = first + pyramid_start(SIZE[0], SIZE[1], pyramid_levels(SIZE[0], SIZE[1]) - 1);
    block[VIEW_NEAR] = NEAR.to_bits();
    let (a, b) = if orthographic {
        (FAR - NEAR, NEAR)
    } else {
        (1.0 / FAR - 1.0 / NEAR, 1.0 / NEAR)
    };
    block[VIEW_UNPROJECT_A] = a.to_bits();
    block[VIEW_UNPROJECT_B] = b.to_bits();
    block
}

/// A pyramid of `first` texels of another view, then this view's: a wall across the whole picture `metres` away.
fn wall(clip: &[f32; 16], first: u32, metres: f32) -> Vec<f32> {
    let mut pyramid = vec![0.5; first as usize];
    pyramid.resize((first + pyramid_texels(SIZE[0], SIZE[1])) as usize, depth(clip, metres));
    pyramid
}

fn cube(at: [f32; 3], half: f32) -> ([f32; 3], [f32; 3]) {
    (at.map(|v| v - half), at.map(|v| v + half))
}

#[test]
fn a_texels_metres_are_the_distance_its_depth_was_drawn_at() {
    for clip in [perspective(), orthographic()] {
        let block = view(clip, 0);
        for metres in [0.5f32, 3.0, 10.0, 60.0] {
            let got = twin::metres(&block, depth(&clip, metres));
            assert!((got - metres).abs() < metres * 1e-3, "{got} for {metres}");
        }
    }
}

#[test]
fn a_wall_hides_what_is_behind_it_and_nothing_in_front_of_it() {
    for clip in [perspective(), orthographic()] {
        // the view's texels are not the buffer's first: another view's are before them
        let block = view(clip, 7);
        let pyramid = wall(&clip, 7, 10.0);
        assert!(twin::tests(&block, &pyramid));
        let (lo, hi) = cube([0.0, 0.0, 20.0], 0.5);
        assert!(twin::hidden(&block, lo, hi, &pyramid), "behind the wall");
        let (lo, hi) = cube([0.0, 0.0, 5.0], 0.5);
        assert!(!twin::hidden(&block, lo, hi, &pyramid), "in front of the wall");
        // a box the wall cuts through has a part in front of it
        let (lo, hi) = cube([0.0, 0.0, 10.0], 0.5);
        assert!(!twin::hidden(&block, lo, hi, &pyramid), "through the wall");
        // and one just behind it is within the test's margin (0.2 % and 5 cm): kept
        let lo = [-0.5, -0.5, 10.04];
        assert!(!twin::hidden(&block, lo, [0.5, 0.5, 11.0], &pyramid), "inside the margin");
    }
}

#[test]
fn a_hole_in_the_wall_shows_what_is_behind_it() {
    let clip = perspective();
    let block = view(clip, 0);
    let mut pyramid = wall(&clip, 0, 10.0);
    // one texel of every level the far plane: a hole the box below covers (the farthest of a texel's four is what a
    // level keeps, so the hole reaches the coarsest level)
    let levels = pyramid_levels(SIZE[0], SIZE[1]);
    for level in 0..levels {
        let width = (SIZE[0] >> (level + 1)).max(1);
        let height = (SIZE[1] >> (level + 1)).max(1);
        let start = pyramid_start(SIZE[0], SIZE[1], level);
        pyramid[(start + (height / 2) * width + width / 2) as usize] = 1.0;
    }
    let (lo, hi) = cube([0.3, -0.3, 20.0], 1.0);
    assert!(!twin::hidden(&block, lo, hi, &pyramid), "seen through the hole");
    // a box that covers no texel of the hole stays hidden
    let (lo, hi) = cube([-12.0, 8.0, 20.0], 0.5);
    assert!(twin::hidden(&block, lo, hi, &pyramid), "beside the hole");
}

#[test]
fn a_box_off_the_old_pictures_edge_or_across_the_cameras_plane_is_drawn() {
    let clip = perspective();
    let block = view(clip, 0);
    let pyramid = wall(&clip, 0, 10.0);
    // inside the picture, behind the wall: hidden
    assert!(twin::hidden(&block, [15.0, -1.0, 19.5], [17.0, 1.0, 20.5], &pyramid));
    // across the right edge (x / z above 1): the old picture did not show what is there
    assert!(!twin::hidden(&block, [18.0, -1.0, 19.5], [21.0, 1.0, 20.5], &pyramid));
    // across the bottom edge
    assert!(!twin::hidden(&block, [-1.0, -21.0, 19.5], [1.0, -18.0, 20.5], &pyramid));
    // across the camera's plane
    assert!(!twin::hidden(&block, [-1.0, -1.0, -1.0], [1.0, 1.0, 21.0], &pyramid));
    // behind the camera
    assert!(!twin::hidden(&block, [-1.0, -1.0, -21.0], [1.0, 1.0, -19.0], &pyramid));
}

#[test]
fn the_box_is_grown_by_how_far_the_eye_moved() {
    let clip = perspective();
    let pyramid = wall(&clip, 0, 10.0);
    let lo = [15.0, -1.0, 19.5];
    let hi = [17.0, 1.0, 20.5];
    let mut block = view(clip, 0);
    assert!(twin::hidden(&block, lo, hi, &pyramid), "a still camera");
    // the eye moved 3 m: the box grown by it crosses the picture's edge, and is drawn
    block[VIEW_GROW] = 3.0f32.to_bits();
    assert!(!twin::hidden(&block, lo, hi, &pyramid), "grown past the edge");
    // a box in the middle of the picture grown by the same is still inside it, and still behind the wall
    let (lo, hi) = cube([0.0, 0.0, 20.0], 0.5);
    assert!(twin::hidden(&block, lo, hi, &pyramid), "grown, inside");
    // and grown until its near side comes in front of a wall, it is drawn: behind a wall 30 m away, 9.6 m takes a
    // near side at 39.5 m to 29.9 m (and its sides to a third of the way to the edge)
    let pyramid = wall(&clip, 0, 30.0);
    let (lo, hi) = cube([0.0, 0.0, 40.0], 0.5);
    assert!(twin::hidden(&block, lo, hi, &pyramid), "grown by 3 m, behind the far wall");
    block[VIEW_GROW] = 9.6f32.to_bits();
    assert!(!twin::hidden(&block, lo, hi, &pyramid), "grown through the wall");
}

#[test]
fn the_box_is_carried_to_the_origin_the_pyramid_was_drawn_in() {
    let clip = perspective();
    let pyramid = wall(&clip, 0, 10.0);
    let mut block = view(clip, 0);
    // this frame's origin is 100 m along +Z of the frame before's: the box, at 5 m in the frame before's space, is
    // -95 m in this frame's; without the shift it would be behind the camera and drawn for that
    let (lo, hi) = cube([0.0, 0.0, -80.0], 0.5);
    block[VIEW_SHIFT + 2] = 100.0f32.to_bits();
    assert!(twin::hidden(&block, lo, hi, &pyramid), "20 m away in the pyramid's space: behind the wall");
    let (lo, hi) = cube([0.0, 0.0, -95.0], 0.5);
    assert!(!twin::hidden(&block, lo, hi, &pyramid), "5 m away in the pyramid's space: in front of it");
}

#[test]
fn a_pyramid_never_written_or_a_view_with_none_tests_nothing() {
    let clip = perspective();
    let mut block = view(clip, 0);
    let pyramid = wall(&clip, 0, 10.0);
    assert!(twin::tests(&block, &pyramid));
    // a buffer made again is zeroed: its coarsest texel is 0
    let zeroed = vec![0.0; pyramid.len()];
    assert!(!twin::tests(&block, &zeroed));
    // the view's block does not ask
    block[VIEW_FLAGS] &= !VIEW_TESTS;
    assert!(!twin::tests(&block, &pyramid));
    // a view with no pixel
    let mut block = view(clip, 0);
    block[VIEW_PYRAMID_WIDTH] = 0;
    assert!(!twin::tests(&block, &pyramid));
}

/// A plan with room for a small frame.
fn plan() -> Plan {
    let mut plan = Plan::default();
    let capacities = Capacities {
        instances: 64,
        ranges: 8,
        ..Capacities::default()
    };
    assert!(plan.reserve(&capacities));
    plan.begin(1);
    plan
}

/// A record whose every word says which instance it is and which word.
fn fill(record: &mut [u32; INSTANCE_WORDS], instance: u32) {
    for (word, out) in record.iter_mut().enumerate() {
        *out = instance << 8 | word as u32;
    }
}

#[test]
fn the_cull_keeps_whole_records_region_by_region_and_never_tests_a_moving_instance() {
    let clip = perspective();
    let pyramid = wall(&clip, 0, 10.0);
    let mut plan = plan();
    assert!(plan.fits(0, 2, 4, 3));
    plan.slot(0, 0);
    // region 0: behind the wall and still (hidden), behind it and moving (kept), in front (kept), behind and still
    let first = plan.region(4);
    let behind = cube([0.0, 0.0, 20.0], 0.5);
    let front = cube([0.0, 0.0, 5.0], 0.5);
    fill(plan.push(first, behind.0, behind.1, true), 1);
    fill(plan.push(first, behind.0, behind.1, false), 2);
    fill(plan.push(first, front.0, front.1, true), 3);
    fill(plan.push(first, behind.0, behind.1, true), 4);
    // region 1: one instance in front
    let second = plan.region(1);
    fill(plan.push(second, front.0, front.1, true), 5);
    // region 0 drawn twice (a submesh of 12 triangles and one of 2), region 1 once
    assert_eq!(plan.draw(first, 36, 0, 0), 0);
    assert_eq!(plan.draw(first, 6, 36, 0), ARGS_BYTES);
    assert_eq!(plan.draw(second, 36, 0, 0), 2 * ARGS_BYTES);

    // a region starts at a multiple of the alignment, whatever the one before holds
    assert_eq!(plan.region_of(first), (0, 4));
    assert_eq!(plan.region_of(second), (REGION_ALIGN, 1));
    let slot = plan.views()[0];
    assert_eq!((slot.first_item, slot.items, slot.first_draw, slot.draws), (0, 5, 0, 3));

    let mut block = view(clip, 0);
    block[VIEW_FIRST_ITEM] = slot.first_item;
    block[VIEW_ITEMS] = slot.items;
    block[VIEW_FIRST_DRAW] = slot.first_draw;
    block[VIEW_DRAWS] = slot.draws;
    block[VIEW_SLOT] = 2;
    let records = plan.records().to_vec();
    let mut regions = plan.regions().to_vec();
    let mut args = plan.args().to_vec();
    let mut culled = vec![0u32; records.len()];
    let mut counters = vec![0u32; VIEWS_MOST * COUNTER_WORDS];
    twin::cull(&block, plan.items(), &records, &mut regions, &mut culled, &mut counters, &pyramid);
    twin::spread(&block, &mut args, &regions, &mut counters);

    let record = |words: &[u32], at: u32| words[at as usize * INSTANCE_WORDS..][..INSTANCE_WORDS].to_vec();
    let expected = |instance: u32| {
        let mut record = [0u32; INSTANCE_WORDS];
        fill(&mut record, instance);
        record.to_vec()
    };
    // region 0 keeps the moving instance and the one in front, each record whole (the tags, the fade and the
    // lightmap rectangle are its last four words)
    assert_eq!(regions[REGION_COUNT], 2);
    assert_eq!(record(&culled, 0), expected(2));
    assert_eq!(record(&culled, 1), expected(3));
    assert_eq!(record(&culled, 2), vec![0; INSTANCE_WORDS], "nothing past the count");
    assert_eq!(regions[REGION_WORDS + REGION_COUNT], 1);
    assert_eq!(record(&culled, REGION_ALIGN), expected(5));
    // the draws take their region's count
    let instances: Vec<u32> = args.chunks(ARGS_WORDS).map(|draw| draw[ARGS_INSTANCES]).collect();
    assert_eq!(instances, [2, 2, 1]);
    assert_eq!(args[ARGS_FIRST_INSTANCE], 0);
    // the view's slot counts: four still instances tested, two hidden, three kept, 2 × 12 + 2 × 2 + 12 triangles
    let slot = &counters[2 * COUNTER_WORDS..][..COUNTER_WORDS];
    assert_eq!(slot[COUNTER_TESTED], 4);
    assert_eq!(slot[COUNTER_CULLED], 2);
    assert_eq!(slot[COUNTER_KEPT], 3);
    assert_eq!(slot[COUNTER_TRIANGLES], 40);
    assert!(counters[..2 * COUNTER_WORDS].iter().all(|&word| word == 0));

    // a view that does not test keeps every instance, in the order given: the records given are the records kept
    let mut regions = plan.regions().to_vec();
    let mut culled = vec![0u32; records.len()];
    let mut counters = vec![0u32; VIEWS_MOST * COUNTER_WORDS];
    block[VIEW_FLAGS] &= !VIEW_TESTS;
    twin::cull(&block, plan.items(), &records, &mut regions, &mut culled, &mut counters, &pyramid);
    assert_eq!(culled, records);
    assert_eq!(counters[2 * COUNTER_WORDS + COUNTER_TESTED], 0);
    // which is what a frame whose kernel did not run draws
    let kept: Vec<u32> = plan.args_kept().chunks(ARGS_WORDS).map(|draw| draw[ARGS_INSTANCES]).collect();
    assert_eq!(kept, [4, 4, 1]);
}

#[test]
fn a_range_with_no_room_is_refused_whole_before_anything_of_it_is_added() {
    let mut plan = plan();
    // 64 instances and 8 regions: 64 + 8 × 15 records rounded up to a region's alignment
    assert!(plan.fits(0, 1, 64, 2));
    assert!(!plan.fits(0, 1, 65, 2), "more instances than the items hold");
    assert!(!plan.fits(0, 9, 1, 2), "more regions than the frame has ranges");
    assert!(!plan.fits(0, 1, 1, 17), "more draws than two a range");
    plan.slot(0, 0);
    let region = plan.region(60);
    for _ in 0..60 {
        plan.push(region, [0.0; 3], [0.0; 3], true);
    }
    assert!(plan.fits(0, 1, 4, 1));
    assert!(!plan.fits(0, 1, 5, 1), "the items left are four");
    // a view that comes back after another is refused: its items would not follow each other
    plan.slot(1, 1);
    assert!(plan.fits(1, 1, 1, 1));
    assert!(!plan.fits(0, 1, 1, 1));
    // nothing was added by asking
    assert_eq!(plan.regions().len(), REGION_WORDS);
    assert_eq!(plan.items().len(), 60 * ITEM_WORDS);
    // a new frame is empty
    plan.begin(2);
    assert_eq!((plan.views().len(), plan.record_count(), plan.draw_count()), (0, 0, 0));
    assert!(plan.fits(0, 1, 64, 2));
}
