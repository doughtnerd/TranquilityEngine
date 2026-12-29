//! The clusters' twin (task D8b′; `render_core::clusters::twin`): what the kernels answer for a small model, by
//! rule. The WGSL is held to the same constants in `clusters_wgsl.rs` and compiled in render-shader's
//! `kinds_clusters.rs`.

mod clusters_host;

use clusters_host::{bin_map, depth_at, instance, translation, view, Model, IDENTITY};
use render_core::clusters::layout::*;
use render_core::clusters::twin::{self, Culled, Room, Scene};

const ROOM: Room = Room {
    clusters: 64,
    late_instances: 8,
    late_nodes: 8,
    late_clusters: 64,
};

fn scene<'a>(model: &'a Model, instances: &'a [u32], bins: &'a [u32]) -> Scene<'a> {
    Scene {
        nodes: &model.nodes,
        groups: &model.groups,
        clusters: &model.clusters,
        instances,
        bin_map: bins,
        late_ran: true,
    }
}

fn cull(model: &Model, instances: &[u32], bins: &[u32], view: &[u32], pyramid: &[f32]) -> Culled {
    twin::cull(&scene(model, instances, bins), view, &ROOM, model.group_count(), pyramid)
}

/// `camera` testing a pyramid of a `width` by `height` depth that starts the buffer.
fn testing(mut camera: [u32; VIEW_WORDS], width: u32, height: u32) -> [u32; VIEW_WORDS] {
    camera[VIEW_FLAGS] |= VIEW_OCCLUSION;
    camera[VIEW_PYRAMID_WIDTH] = width;
    camera[VIEW_PYRAMID_HEIGHT] = height;
    camera[VIEW_PYRAMID_FIRST] = 0;
    camera[VIEW_PYRAMID_TOP] = pyramid_texels(width, height) - 1;
    camera
}

/// `camera`'s late block, the one view of a frame: its late bins follow its early ones.
fn late_of(mut camera: [u32; VIEW_WORDS]) -> [u32; VIEW_WORDS] {
    camera[VIEW_PHASE] = PHASE_LATE;
    camera[VIEW_FIRST_BIN] = camera[VIEW_BINS];
    camera
}

/// The pyramid of a 64 by 64 depth: `left` metres away in its left half, `right` in its right.
fn halves(left: f32, right: f32) -> Vec<f32> {
    let depth: Vec<f32> = (0..64 * 64)
        .map(|texel| depth_at(if texel % 64 < 32 { left } else { right }))
        .collect();
    let mut pyramid = Vec::new();
    twin::pyramid_build(&depth, 64, 64, &mut pyramid);
    pyramid
}

fn drawn(culled: &Culled) -> Vec<u32> {
    let mut clusters: Vec<u32> = culled.list.iter().map(|slot| slot[1]).collect();
    clusters.sort_unstable();
    clusters
}

/// The camera 3 m in front of the model: an error of 0.5 is 60 pixels there.
const CLOSE: [f32; 3] = [1.0, 0.0, 3.0];
/// 400 m away: the same error is under a pixel.
const DISTANT: [f32; 3] = [1.0, 0.0, 400.0];

#[test]
fn close_up_the_finest_level_is_drawn() {
    let model = Model::two_levels(1);
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &view(CLOSE, 1), &[]);
    assert_eq!(drawn(&culled), [0, 1, 2, 3], "the four finest clusters, and not the one they refine");
    assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 1);
    assert_eq!(culled.counters[COUNTER_TESTED_CLUSTERS], 5, "the coarse cluster is tested and cut");
    assert_eq!(culled.counters[COUNTER_VISIBLE_CLUSTERS], 4);
    assert_eq!(culled.triangles(), 100 + 28 + 64 + 64);
    assert_eq!(culled.args[0], [DRAW_VERTICES, 4, 0, 0]);
    assert_eq!((culled.cut_groups, culled.scatter_groups), (1, 1));
    // groups 0 and 1 drawn, none wanted: the finest level has nothing finer
    assert_eq!(culled.marks, [0, 0b011]);
}

#[test]
fn far_away_the_coarse_cluster_replaces_its_group() {
    let model = Model::two_levels(1);
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &view(DISTANT, 1), &[]);
    // group 0's error cannot be seen, so the walk stops above it; group 1 has nothing coarser
    assert_eq!(drawn(&culled), [2, 3, 4]);
    assert_eq!(culled.counters[COUNTER_TESTED_CLUSTERS], 3);
    assert_eq!(culled.marks, [0, 0b110]);
}

#[test]
fn a_page_that_is_not_resident_is_drawn_by_its_parent_and_asked_for() {
    let mut model = Model::two_levels(1);
    model.evict_finest();
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &view(CLOSE, 1), &[]);
    // never a hole: the coarse cluster stands in for group 0, whose error can be seen, so group 0 is wanted
    assert_eq!(drawn(&culled), [2, 3, 4]);
    assert_eq!(culled.marks, [0b001, 0b110], "wanted: group 0; drawn: groups 1 and 2");
    // far away nothing is asked for: the coarse cluster is fine enough
    let far = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &view(DISTANT, 1), &[]);
    assert_eq!(far.marks, [0, 0b110]);
}

#[test]
fn an_instance_is_left_out_whole_by_its_flags_its_layers_the_planes_and_its_size() {
    let model = Model::two_levels(1);
    let bins = bin_map(1);
    let nothing = |instance: &[u32], view: &[u32]| {
        let culled = cull(&model, instance, &bins, view, &[]);
        assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 0);
        assert!(culled.list.is_empty());
        assert_eq!(culled.args[0][1], 0, "the bin's draw has no instance");
    };
    let mut hidden = instance(IDENTITY, 0);
    hidden[INSTANCE_FLAGS] |= INSTANCE_HIDDEN;
    nothing(&hidden, &view(CLOSE, 1));
    let mut layer = instance(IDENTITY, 0);
    layer[INSTANCE_LAYERS] = 2;
    nothing(&layer, &view(CLOSE, 1));
    // behind the camera
    nothing(&instance(translation([0.0, 0.0, 10.0]), 0), &view(CLOSE, 1));
    // too small: 1.5 m across at 400 m against a smallest size of a hundredth of the distance
    let mut small = view(DISTANT, 1);
    small[VIEW_MIN_SIZE] = 0.01f32.to_bits();
    nothing(&instance(IDENTITY, 0), &small);
    // a shadow view leaves out an instance that does not cast
    let mut shadow = view(CLOSE, 1);
    shadow[VIEW_BIN_SET] = BIN_SET_SHADOW;
    let mut quiet = instance(IDENTITY, 0);
    quiet[INSTANCE_FLAGS] &= !INSTANCE_CASTS;
    nothing(&quiet, &shadow);
    assert_eq!(drawn(&cull(&model, &instance(IDENTITY, 0), &bins, &shadow, &[])).len(), 4);
}

#[test]
fn a_cluster_outside_the_planes_is_cut_alone() {
    let model = Model::two_levels(1);
    // the camera just left of group 1's clusters (x 1.5 to 2.5) and 0.2 m in front: they are outside its right
    // plane, group 0's are inside
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &view([-0.4, 0.0, 0.7], 1), &[]);
    assert_eq!(drawn(&culled), [0, 1]);
}

#[test]
fn bins_hold_their_clusters_back_to_back_from_the_views_first_slot() {
    let model = Model::two_levels(2);
    let mut instances = Vec::new();
    instances.extend_from_slice(&instance(IDENTITY, 0));
    instances.extend_from_slice(&instance(translation([0.0, 1.5, 0.0]), 0));
    let mut camera = view(CLOSE, 2);
    camera[VIEW_VISIBLE_FIRST] = 10;
    camera[VIEW_FIRST_BIN] = 3;
    let culled = cull(&model, &instances, &bin_map(2), &camera, &[]);
    // surface 0: clusters 0 and 1 of each instance; surface 1: clusters 2 and 3
    assert_eq!(culled.bins[0][..2], [4, 10]);
    assert_eq!(culled.bins[1][..2], [4, 14]);
    assert_eq!(culled.args[0], [DRAW_VERTICES, 4, 3 * DRAW_VERTICES, 0]);
    assert_eq!(culled.args[1], [DRAW_VERTICES, 4, 4 * DRAW_VERTICES, 0]);
    assert!(culled.list[..4].iter().all(|slot| slot[1] < 2));
    assert!(culled.list[4..].iter().all(|slot| slot[1] >= 2 && slot[1] < 4));
    let mut pairs = culled.list.clone();
    pairs.sort_unstable();
    pairs.dedup();
    assert_eq!(pairs.len(), 8, "every pair of an instance and a cluster once");
}

#[test]
fn a_full_queue_drops_and_counts() {
    let model = Model::two_levels(1);
    let mut camera = view(CLOSE, 1);
    camera[VIEW_VISIBLE_CAPACITY] = 3;
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &camera, &[]);
    assert_eq!(culled.list.len(), 3);
    assert_eq!(culled.counters[COUNTER_DROPPED_VISIBLE], 1);
    assert_eq!(culled.args[0][1], 3, "the bin draws what the list holds");
    let (still, bins) = (instance(IDENTITY, 0), bin_map(1));
    let scene = scene(&model, &still, &bins);
    let tight = Room { clusters: 2, ..ROOM };
    let culled = twin::cull(&scene, &view(CLOSE, 1), &tight, 3, &[]);
    assert_eq!(culled.counters[COUNTER_DROPPED_CLUSTERS], 3);
    assert_eq!(culled.dropped[QUEUE_CLUSTERS as usize], 3);
}

#[test]
fn what_the_late_queues_have_no_room_for_is_counted_by_cause_and_phase() {
    let model = Model::two_levels(1);
    let (width, height) = (64, 64);
    let wall = vec![depth_at(2.0); (width * height) as usize];
    let mut pyramid = Vec::new();
    twin::pyramid_build(&wall, width, height, &mut pyramid);
    let camera = testing(view([1.0, 0.0, 6.0], 1), width, height);
    let (still, bins) = (instance(IDENTITY, 0), bin_map(1));
    let scene = scene(&model, &still, &bins);
    let only = |culled: &Culled, which: usize| {
        let mut dropped = culled.counters;
        dropped[..COUNTER_DROPPED_NODES].fill(0);
        let mut want = [0u32; COUNTERS_WORDS];
        want[which] = dropped[which];
        dropped == want && dropped[which] != 0
    };
    // the instance is behind the wall and the late instances' queue has no room: one instance, by its own name
    let tight = Room { late_instances: 0, ..ROOM };
    let culled = twin::cull(&scene, &camera, &tight, model.group_count(), &pyramid);
    assert_eq!(culled.counters[COUNTER_DROPPED_LATE_INSTANCES], 1);
    assert_eq!(culled.dropped[QUEUE_LATE_INSTANCES as usize], 1);
    assert!(only(&culled, COUNTER_DROPPED_LATE_INSTANCES), "{:?}", culled.counters);

    // a moving instance is walked: its root's children are behind the wall, and the late queues have no room
    let mut moving = instance(IDENTITY, 0);
    moving[INSTANCE_PREVIOUS + 12] = 0.5f32.to_bits();
    let scene = Scene { instances: &moving, ..scene };
    let tight = Room { late_clusters: 0, late_nodes: 0, ..ROOM };
    let culled = twin::cull(&scene, &camera, &tight, model.group_count(), &pyramid);
    let (nodes, clusters) = (
        culled.counters[COUNTER_DROPPED_LATE_NODES],
        culled.counters[COUNTER_DROPPED_LATE_CLUSTERS],
    );
    assert!(nodes + clusters > 0, "{:?}", culled.counters);
    assert_eq!(nodes, culled.dropped[QUEUE_LATE_NODES as usize]);
    assert_eq!(clusters, culled.dropped[QUEUE_LATE_CLUSTERS as usize]);
    assert_eq!(culled.counters[COUNTER_DROPPED_NODES], 0, "the walk's stack had room");
    assert_eq!(culled.counters[COUNTER_DROPPED_CLUSTERS], 0, "the walk's own queue had room");

    // the late phase's drops are the late phase's words: the wall gone, what was kept back is drawn late, into a
    // visible queue with no room left
    let culled_early = twin::cull(&Scene { instances: &still, ..scene }, &camera, &ROOM, model.group_count(), &pyramid);
    assert_eq!(culled_early.queues[QUEUE_LATE_INSTANCES as usize].len(), 1);
    let open = vec![depth_at(50.0); (width * height) as usize];
    twin::pyramid_build(&open, width, height, &mut pyramid);
    let mut late = late_of(camera);
    late[VIEW_VISIBLE_CAPACITY] = 0;
    let mut culled = culled_early;
    twin::cull_late(&Scene { instances: &still, ..scene }, &late, &ROOM, &pyramid, &mut culled);
    assert!(culled.counters[COUNTER_LATE_DROPPED_VISIBLE] > 0, "{:?}", culled.counters);
    assert_eq!(culled.counters[COUNTER_DROPPED_VISIBLE], 0);
}

#[test]
fn the_pyramid_keeps_the_farthest_depth_and_covers_odd_edges() {
    // 5 x 3: level 0 is 2 x 1, its last texel takes the odd column and both texels take the odd row
    let mut depth = vec![0.25f32; 15];
    depth[4] = 0.75; // the last column, top row
    depth[2 * 5] = 0.5; // the first column, the odd row
    let mut pyramid = Vec::new();
    twin::pyramid_build(&depth, 5, 3, &mut pyramid);
    assert_eq!(pyramid_levels(5, 3), 2);
    assert_eq!(pyramid_texels(5, 3), 3);
    assert_eq!(pyramid, [0.5, 0.75, 0.75]);
    // every texel of the depth is under some texel of every level
    for (width, height) in [(1, 1), (2, 2), (7, 5), (16, 9), (33, 17)] {
        let depth: Vec<f32> = (0..width * height).map(|i| i as f32 / 1000.0).collect();
        twin::pyramid_build(&depth, width, height, &mut pyramid);
        assert_eq!(pyramid.len() as u32, pyramid_texels(width, height));
        let farthest = (width * height - 1) as f32 / 1000.0;
        let levels = pyramid_levels(width, height);
        for level in 0..levels {
            let first = pyramid_start(width, height, level) as usize;
            let count = (pyramid_extent(width, level) * pyramid_extent(height, level)) as usize;
            let most = pyramid[first..first + count].iter().fold(0.0f32, |a, &b| a.max(b));
            assert_eq!(most, farthest, "{width}x{height} level {level}");
        }
        assert_eq!(pyramid_extent(width, levels - 1).max(pyramid_extent(height, levels - 1)), 1);
    }
}

/// The review's K7: with an odd width the test mapped a box onto level 0 by the level's own extent (`w >> 1` texels
/// for the whole picture) while pixel `p`'s texel is `min(p >> 1, last)`, so a box's last column could fall in a
/// texel the test did not read.
#[test]
fn with_an_odd_width_a_box_is_tested_against_every_texel_its_pixels_are_in() {
    use twin::Bounds;
    let (width, height) = (21u32, 8u32);
    // a wall 2 m away everywhere but one pixel column, which is open to 50 m
    let pyramid_open_at = |column: u32| {
        let depth: Vec<f32> = (0..width * height)
            .map(|texel| depth_at(if texel % width == column { 50.0 } else { 2.0 }))
            .collect();
        let mut pyramid = Vec::new();
        twin::pyramid_build(&depth, width, height, &mut pyramid);
        pyramid
    };
    let camera = testing(view([0.0, 0.0, 0.0], 1), width, height);
    // a thin box 10 m away whose picture spans `from` to `to` of the width (0 the left edge, 1 the right) and the two
    // middle rows: the camera looks down -z, and its clip x is x over the distance
    let boxed = |from: f32, to: f32| Bounds {
        lo: [(from * 2.0 - 1.0) * 10.0, -0.5, -10.001],
        hi: [(to * 2.0 - 1.0) * 10.0, 0.5, -10.0],
    };
    // pixels 2, 3 and the start of 4 (2.3 to 4.095 of 21): pixel 4 is in level 0's texel 2
    let ends_in_4 = boxed(0.11, 0.195);
    assert!(twin::occluded(&camera, &ends_in_4, false, &pyramid_open_at(20)), "behind the wall");
    assert!(twin::occluded(&camera, &ends_in_4, false, &pyramid_open_at(1)), "open before it");
    assert!(
        !twin::occluded(&camera, &ends_in_4, false, &pyramid_open_at(4)),
        "the box is seen through the open column its last pixels are in"
    );
    assert!(twin::occluded(&camera, &ends_in_4, false, &pyramid_open_at(6)), "open beside it");
    // the register's case, the last column (20, which the last texel takes with 18 and 19): read before and after
    let ends_at_the_edge = boxed(0.9, 0.99);
    assert!(!twin::occluded(&camera, &ends_at_the_edge, false, &pyramid_open_at(20)));
    assert!(twin::occluded(&camera, &ends_at_the_edge, false, &pyramid_open_at(0)));
    // and wider boxes, at coarser levels (which read more than the box, never less): every column a box covers is
    // read, whatever the level
    for (from, to) in [(0.11, 0.3), (0.11, 0.62), (0.3, 0.97)] {
        let wide = boxed(from, to);
        let (first, last) = ((from * width as f32) as u32, (to * width as f32) as u32);
        for column in first..=last {
            assert!(!twin::occluded(&camera, &wide, false, &pyramid_open_at(column)), "{from} to {to}: column {column}");
        }
    }
    // two texels of level 1 (pixels 4 to 11): open past them, hidden
    assert!(twin::occluded(&camera, &boxed(0.2, 0.3), false, &pyramid_open_at(16)));
}

#[test]
fn an_instance_behind_the_pyramid_is_deferred_and_one_in_front_is_drawn() {
    let model = Model::two_levels(1);
    // a 64 x 64 depth: a wall 2 m from the camera everywhere
    let (width, height) = (64, 64);
    let wall = vec![depth_at(2.0); (width * height) as usize];
    let mut pyramid = Vec::new();
    twin::pyramid_build(&wall, width, height, &mut pyramid);
    let camera = testing(view([1.0, 0.0, 6.0], 1), width, height);
    // the model is 5.5 m away at its nearest: behind the wall
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &camera, &pyramid);
    assert!(culled.list.is_empty());
    assert_eq!(culled.queues[QUEUE_LATE_INSTANCES as usize], [[0, 0]], "kept for the late phase");
    // the wall 50 m away: the model is in front of it
    let wall = vec![depth_at(50.0); (width * height) as usize];
    twin::pyramid_build(&wall, width, height, &mut pyramid);
    let culled = cull(&model, &instance(IDENTITY, 0), &bin_map(1), &camera, &pyramid);
    assert_eq!(drawn(&culled).len(), 4);
    assert!(culled.queues[QUEUE_LATE_INSTANCES as usize].is_empty());
    // an instance that is not occludable is never tested
    let wall = vec![depth_at(2.0); (width * height) as usize];
    twin::pyramid_build(&wall, width, height, &mut pyramid);
    let mut always = instance(IDENTITY, 0);
    always[INSTANCE_FLAGS] &= !INSTANCE_OCCLUDABLE;
    assert_eq!(drawn(&cull(&model, &always, &bin_map(1), &camera, &pyramid)).len(), 4);
}

#[test]
fn an_early_cull_keeps_nothing_back_unless_the_late_kernels_ran_and_the_pyramid_was_written() {
    let model = Model::two_levels(1);
    let camera = testing(view([1.0, 0.0, 6.0], 1), 64, 64);
    let (still, bins) = (instance(IDENTITY, 0), bin_map(1));
    let wall = halves(2.0, 2.0);
    let kept_back = |scene: &Scene<'_>, view: &[u32], pyramid: &[f32]| {
        let culled = twin::cull(scene, view, &ROOM, model.group_count(), pyramid);
        (culled.queues[QUEUE_LATE_INSTANCES as usize].len(), drawn(&culled).len())
    };
    let ran = scene(&model, &still, &bins);
    assert_eq!(kept_back(&ran, &camera, &wall), (1, 0), "behind the wall: kept back");
    // the late kernels did not run the frame before: what the early cull kept back, nothing would draw
    let idle = Scene { late_ran: false, ..ran };
    assert_eq!(kept_back(&idle, &camera, &wall), (0, 4));
    // a pyramid never written is zeros, and depth 0 is nearer than anything
    let unwritten = vec![0.0; wall.len()];
    assert_eq!(kept_back(&ran, &camera, &unwritten), (0, 4));
    // the late phase tests whether they ran or not (it is them), but never an unwritten pyramid
    let late = late_of(camera);
    let mut culled = twin::cull(&ran, &camera, &ROOM, model.group_count(), &wall);
    twin::cull_late(&idle, &late, &ROOM, &wall, &mut culled);
    assert!(drawn(&culled).is_empty(), "still behind the wall");
    let mut culled = twin::cull(&ran, &camera, &ROOM, model.group_count(), &wall);
    twin::cull_late(&ran, &late, &ROOM, &unwritten, &mut culled);
    assert_eq!(drawn(&culled).len(), 4, "nothing to test against: what was kept back is drawn");
}

#[test]
fn what_the_early_phase_keeps_back_whole_the_late_phase_draws_once_this_frames_pyramid_shows_it() {
    let model = Model::two_levels(1);
    let camera = testing(view([1.0, 0.0, 6.0], 1), 64, 64);
    let (still, bins) = (instance(IDENTITY, 0), bin_map(1));
    let scene = scene(&model, &still, &bins);
    // the frame before, a wall 2 m away hid the model; this frame the wall is gone (50 m)
    let early = twin::cull(&scene, &camera, &ROOM, model.group_count(), &halves(2.0, 2.0));
    assert!(early.list.is_empty());
    assert_eq!(early.args[0][1], 0, "the early bin draws nothing");
    assert_eq!(early.counters[COUNTER_VISIBLE_INSTANCES], 0);
    let mut culled = early.clone();
    twin::cull_late(&scene, &late_of(camera), &ROOM, &halves(50.0, 50.0), &mut culled);
    assert_eq!(drawn(&culled), [0, 1, 2, 3], "the finest level, as a frame with no wall draws");
    assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 1);
    assert_eq!(culled.counters[COUNTER_VISIBLE_CLUSTERS], 4);
    assert_eq!(culled.triangles(), 100 + 28 + 64 + 64);
    // the late bin: the view's second bin of the frame, its slots from the view's first (the early phase drew none)
    assert_eq!(culled.late_args[0], [DRAW_VERTICES, 4, DRAW_VERTICES, 0]);
    assert_eq!(culled.late_bins[0][BIN_START], 0);
    assert_eq!(culled.late_bins[0][BIN_BEFORE], 0);
    assert_eq!(culled.args[0][1], 0, "the early bin is as it was");
    assert_eq!(culled.marks, [0, 0b011], "the marks are both phases'");

    // the wall still there: the late phase finds the model behind it again, and nothing is drawn
    let mut culled = early.clone();
    twin::cull_late(&scene, &late_of(camera), &ROOM, &halves(2.0, 2.0), &mut culled);
    assert!(culled.list.is_empty());
    assert_eq!(culled.late_args[0][1], 0);
    assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 0);
}

#[test]
fn nodes_groups_and_clusters_kept_back_are_drawn_late_in_bins_that_follow_the_early_ones() {
    // two surfaces: group 1's clusters (x 2, the right of the picture) draw in bin 1, the rest in bin 0
    let mut model = Model::two_levels(2);
    // group 0's leaf under a node of its own: the root's first slot names node 1, whose only child is the leaf
    let leaf = model.nodes[..NODE_SLOT_WORDS].to_vec();
    let empty = model.nodes[3 * NODE_SLOT_WORDS..4 * NODE_SLOT_WORDS].to_vec();
    model.nodes[NODE_CHILD] = 1;
    model.nodes.extend_from_slice(&leaf);
    for _ in 1..NODE_CHILDREN {
        model.nodes.extend_from_slice(&empty);
    }
    model.models[MODEL_NODES] = 2;
    let camera = testing(view([1.0, 0.0, 6.0], 2), 64, 64);
    let (still, bins) = (instance(IDENTITY, 0), bin_map(2));
    let scene = scene(&model, &still, &bins);
    // the frame before: a wall 2 m away over the left half of the picture, where groups 0 and 2 are
    let early = twin::cull(&scene, &camera, &ROOM, model.group_count(), &halves(2.0, 50.0));
    assert_eq!(drawn(&early), [2, 3], "the right half's group");
    assert_eq!(early.counters[COUNTER_VISIBLE_INSTANCES], 1, "the instance reaches into the open half");
    assert_eq!(early.queues[QUEUE_LATE_NODES as usize], [[0, 1]], "the node over group 0");
    assert_eq!(early.queues[QUEUE_LATE_CLUSTERS as usize], [[0, 4]], "group 2's leaf: its cluster");
    assert_eq!([early.args[0][1], early.args[1][1]], [0, 2]);

    // this frame the wall is gone: the node's group is reached, the late queue cut, and the two clusters drawn
    // in the late bin 0, after the early phase's two in the view's slots
    let late = late_of(camera);
    let mut culled = early.clone();
    twin::cull_late(&scene, &late, &ROOM, &halves(50.0, 50.0), &mut culled);
    assert_eq!(
        culled.queues[QUEUE_LATE_CLUSTERS as usize],
        [[0, 4], [0, 0], [0, 1]],
        "what the early phase kept back, then what the late walk reached"
    );
    assert_eq!(culled.list, [[0, 2], [0, 3], [0, 0], [0, 1]], "the early bins' slots, then the late bins'");
    assert_eq!(culled.late_bins[0], [2, 2, 2, 2], "two clusters, from slot 2, both scattered, after two");
    assert_eq!(culled.late_bins[1], [0, 4, 0, 2]);
    assert_eq!(culled.late_args[0], [DRAW_VERTICES, 2, 2 * DRAW_VERTICES, 0], "the frame's third bin");
    assert_eq!(culled.late_args[1], [DRAW_VERTICES, 0, 3 * DRAW_VERTICES, 0]);
    assert_eq!(culled.bins, early.bins, "the early bins are as they were");
    assert_eq!(culled.counters[COUNTER_VISIBLE_CLUSTERS], 4);
    // the coarse cluster is cut again: its finer group is drawn
    assert_eq!(culled.counters[COUNTER_TESTED_CLUSTERS], early.counters[COUNTER_TESTED_CLUSTERS] + 3);
    assert_eq!(culled.scatter_groups, 1);

    // a cluster the early cut itself finds behind the pyramid (its leaf's box reaches into the open half, its
    // own does not) is kept back by the cut, and drawn late the same
    let mut model = Model::two_levels(2);
    for axis in 0..3 {
        model.nodes[NODE_BOX_MIN + axis] = (-1.5f32).to_bits();
        model.nodes[NODE_BOX_MAX + axis] = 1.5f32.to_bits();
    }
    // (in front of the model's own box, as a cluster of it is: the walk's box of the leaf starts 4.5 m away)
    let scene = Scene { nodes: &model.nodes, ..scene };
    let early = twin::cull(&scene, &camera, &ROOM, model.group_count(), &halves(4.0, 50.0));
    assert_eq!(drawn(&early), [2, 3]);
    assert!(early.queues[QUEUE_LATE_NODES as usize].is_empty());
    assert_eq!(
        early.queues[QUEUE_LATE_CLUSTERS as usize],
        [[0, 4], [0, 0], [0, 1]],
        "group 2's leaf by the walk, then group 0's two clusters by the cut"
    );
    let mut culled = early.clone();
    twin::cull_late(&scene, &late, &ROOM, &halves(50.0, 50.0), &mut culled);
    assert_eq!(culled.list, [[0, 2], [0, 3], [0, 0], [0, 1]]);
    assert_eq!(culled.late_args[0][1], 2);

    // a late queue with no room drops and counts
    let tight = Room { late_clusters: 1, ..ROOM };
    let early = twin::cull(&scene, &camera, &tight, model.group_count(), &halves(4.0, 50.0));
    assert_eq!(early.queues[QUEUE_LATE_CLUSTERS as usize], [[0, 4]]);
    assert_eq!(early.counters[COUNTER_DROPPED_LATE_CLUSTERS], 2, "by the late queue's own name");
    assert_eq!(early.counters[COUNTER_DROPPED_CLUSTERS], 0, "the walk's own queue had room");
}

#[test]
fn a_corner_is_pulled_from_its_block() {
    // one block: normals and UVs; origin (1, 2, 3), a step of 0.5; two vertices; then three index bytes
    let streams = STREAM_NORMAL | STREAM_UV;
    let mut pool = vec![
        streams,
        1.0f32.to_bits(),
        2.0f32.to_bits(),
        3.0f32.to_bits(),
        0.5f32.to_bits(),
        0.25f32.to_bits(),
        0.5f32.to_bits(),
        (1.0f32 / 65536.0).to_bits(),
        (2.0f32 / 65536.0).to_bits(),
    ];
    // vertex 0: grid (0, 0, 0), normal +z (0), uv (0, 0)
    pool.extend_from_slice(&[0, 0, 0, 0]);
    // vertex 1: grid (2, 4, 6): x in bits 0 to 20, y in 21 to 41, z in 42 to 62; normal +x; uv (32768, 16384)
    pool.extend_from_slice(&[2 | (4 << 21), 6 << 10, 32767, 32768 | (16384 << 16)]);
    let index_word = pool.len() as u32;
    pool.push(1 << 8); // corners 0, 1, 2: vertices 0, 1, 0
    let mut cluster = [0u32; CLUSTER_WORDS];
    cluster[CLUSTER_PACKED] = 1;
    cluster[CLUSTER_VERTEX] = 0;
    cluster[CLUSTER_INDEX] = index_word * 4;
    let first = twin::pull(&pool, &cluster, 0).expect("a corner");
    assert_eq!(first.position, [1.0, 2.0, 3.0]);
    assert_eq!(first.normal, [0.0, 0.0, 1.0]);
    assert_eq!(first.uv, [0.25, 0.5]);
    let second = twin::pull(&pool, &cluster, 1).expect("a corner");
    assert_eq!(second.position, [2.0, 4.0, 6.0]);
    assert_eq!(second.normal, [1.0, 0.0, 0.0]);
    assert_eq!(second.uv, [0.75, 1.0]);
    assert_eq!([first.colour, second.colour], [[1.0; 4]; 2], "a block with no colours is white");
    assert_eq!(twin::pull(&pool, &cluster, 3), None, "the cluster has one triangle");

    // the same block with colours, the last field of a vertex: red in the word's lowest byte
    pool.truncate(index_word as usize);
    pool[BLOCK_STREAMS as usize] |= STREAM_COLOR;
    pool.insert(BLOCK_HEADER_WORDS as usize + 4, 0xff00_00ff);
    pool.push(0x33ff_6600);
    cluster[CLUSTER_INDEX] = pool.len() as u32 * 4;
    pool.push(1 << 8);
    let first = twin::pull(&pool, &cluster, 0).expect("a corner");
    assert_eq!((first.position, first.uv, first.colour), ([1.0, 2.0, 3.0], [0.25, 0.5], [1.0, 0.0, 0.0, 1.0]));
    let second = twin::pull(&pool, &cluster, 1).expect("a corner");
    assert_eq!((second.position, second.uv, second.colour), ([2.0, 4.0, 6.0], [0.75, 1.0], [0.0, 0.4, 1.0, 0.2]));
}

/// The review's K18: a block with tangents (`STREAM_TANGENT`, the word after the normal's) hands them over, octahedral
/// as the normal with the bitangent's sign in `TANGENT_SIGN_BIT` (set: -1); a block with none hands 0, which says
/// "none" to the template. The other fields are where they were.
#[test]
fn a_corners_stored_tangent_is_pulled_with_its_sign_and_a_block_without_hands_none() {
    let header = |streams: u32| {
        vec![
            streams,
            1.0f32.to_bits(),
            2.0f32.to_bits(),
            3.0f32.to_bits(),
            0.5f32.to_bits(),
            0.25f32.to_bits(),
            0.5f32.to_bits(),
            (1.0f32 / 65536.0).to_bits(),
            (2.0f32 / 65536.0).to_bits(),
        ]
    };
    let cluster_of = |pool: &mut Vec<u32>| {
        let mut cluster = [0u32; CLUSTER_WORDS];
        cluster[CLUSTER_PACKED] = 1;
        cluster[CLUSTER_INDEX] = pool.len() as u32 * 4;
        pool.push(1 << 8); // corners 0, 1, 2: vertices 0, 1, 0
        cluster
    };
    // vertex 0: normal +z, tangent +x with a bitangent along +v; vertex 1: normal +x, tangent +y (0 in x, 32767 in
    // y: an even word), mirrored (the sign bit, the y half's lowest)
    let mut pool = header(STREAM_NORMAL | STREAM_TANGENT | STREAM_UV);
    pool.extend_from_slice(&[0, 0, 0, 32767, 0]);
    pool.extend_from_slice(&[2 | (4 << 21), 6 << 10, 32767, (32766 << 16) | TANGENT_SIGN_BIT, 32768 | (16384 << 16)]);
    let cluster = cluster_of(&mut pool);
    let first = twin::pull(&pool, &cluster, 0).expect("a corner");
    assert_eq!(first.tangent, [1.0, 0.0, 0.0, 1.0]);
    assert_eq!((first.normal, first.uv), ([0.0, 0.0, 1.0], [0.25, 0.5]));
    let second = twin::pull(&pool, &cluster, 1).expect("a corner");
    let [x, y, z, w] = second.tangent;
    assert!(x.abs() < 1e-4 && (y - 1.0).abs() < 1e-4 && z.abs() < 1e-4, "{:?}", second.tangent);
    assert_eq!(w, -1.0, "the bitangent's sign");
    assert_eq!((second.position, second.normal, second.uv), ([2.0, 4.0, 6.0], [1.0, 0.0, 0.0], [0.75, 1.0]));

    // the same vertices in a block with no tangents: none, and nothing else moves
    let mut plain = header(STREAM_NORMAL | STREAM_UV);
    plain.extend_from_slice(&[0, 0, 0, 0]);
    plain.extend_from_slice(&[2 | (4 << 21), 6 << 10, 32767, 32768 | (16384 << 16)]);
    let cluster = cluster_of(&mut plain);
    for (corner, with) in [(0, first), (1, second)] {
        let without = twin::pull(&plain, &cluster, corner).expect("a corner");
        assert_eq!(without.tangent, [0.0; 4], "corner {corner}");
        assert_eq!(twin::Pulled { tangent: [0.0; 4], ..with }, without, "corner {corner}");
    }
}

#[test]
fn a_corner_carries_its_bins_geometry_flags_from_the_draw_lists_header() {
    // bins 0, 1 and 5 of a frame; a bin's draw starts at vertex `bin * DRAW_VERTICES` (R126)
    let mut list = vec![0u32; LIST_HEADER_WORDS as usize];
    list[LIST_FLAGS as usize] = 1;
    list[LIST_FLAGS as usize + 1] = 2;
    list[LIST_FLAGS as usize + 5] = 3;
    // the bins' first slots are the header's other plane
    list[1] = 77;
    for (bin, flags) in [(0, 1), (1, 2), (2, 0), (5, 3)] {
        for corner in [0, 1, DRAW_VERTICES - 1] {
            assert_eq!(twin::bin_flags(&list, bin * DRAW_VERTICES + corner), flags, "bin {bin}");
        }
    }
    // a frame's bins fit both planes: every view's, both phases'
    assert_eq!(LIST_HEADER_WORDS, 2 * LIST_BINS_MOST);
    assert_eq!(LIST_FLAGS + LIST_BINS_MOST, LIST_HEADER_WORDS);
    // (task D8b4) the cameras' bins and the shadow views' after them
    assert_eq!(LIST_BINS_MOST, CAMERA_BINS_MOST + SHADOW_BINS_MOST);
    assert_eq!(SHADOW_BINS_MOST, SHADOW_VIEWS_MOST as u32 * SHADOW_BINS_A_VIEW);
}

// The shadow views (task D8b4; rulings R133 and R137): a cascade's block as `clusters::shadow` writes it.

/// A cascade 16 m wide and high and 200 m deep about the origin, looking down -z, on a square map `map` texels
/// wide: its orthographic view-projection (column-major), and its block with the box's six planes, the error of
/// one texel, the shadow bin set and every caster; `bins` shadow bins; a draw list of 64 slots.
fn cascade(map: u16, bins: u32) -> [u32; VIEW_WORDS] {
    use render_core::clusters::shadow::{texels_a_metre, TEXEL_ERROR};
    let mut clip = [0.0f32; 16];
    clip[0] = 1.0 / 8.0;
    clip[5] = 1.0 / 8.0;
    clip[10] = -1.0 / 200.0;
    clip[14] = 0.5;
    clip[15] = 1.0;
    let mut v = [0u32; VIEW_WORDS];
    let planes: [[f32; 4]; 6] = [
        [1.0, 0.0, 0.0, 8.0],
        [-1.0, 0.0, 0.0, 8.0],
        [0.0, 1.0, 0.0, 8.0],
        [0.0, -1.0, 0.0, 8.0],
        [0.0, 0.0, -1.0, 100.0],
        [0.0, 0.0, 1.0, 100.0],
    ];
    for (p, plane) in planes.iter().enumerate() {
        for i in 0..4 {
            v[VIEW_PLANES + p * 4 + i] = plane[i].to_bits();
        }
    }
    v[VIEW_PLANE_COUNT] = 6;
    for k in 0..16 {
        v[VIEW_CLIP + k] = clip[k].to_bits();
    }
    v[VIEW_PIXEL_SCALE] = texels_a_metre(&clip, map).to_bits();
    v[VIEW_PIXEL_ERROR] = TEXEL_ERROR.to_bits();
    v[VIEW_NEAR] = 0.1f32.to_bits();
    v[VIEW_FLAGS] = VIEW_ORTHOGRAPHIC | VIEW_SIZE_FIXED;
    v[VIEW_BIN_SET] = BIN_SET_SHADOW;
    v[VIEW_LAYERS] = u32::MAX;
    v[VIEW_VISIBLE_CAPACITY] = 64;
    v[VIEW_INSTANCES] = u32::MAX;
    v[VIEW_BINS] = bins;
    v[VIEW_CASTERS] = CASTERS_ALL;
    v
}

#[test]
fn a_shadow_view_refines_to_an_error_of_one_texel_wherever_the_caster_stands_in_the_cascade() {
    let model = Model::two_levels(1);
    // the coarse cluster's error is half a metre: half a texel on a 16-texel map of 16 m, two texels on a 64
    assert_eq!(f32::from_bits(cascade(16, 1)[VIEW_PIXEL_SCALE]), 1.0, "a texel a metre");
    assert_eq!(f32::from_bits(cascade(64, 1)[VIEW_PIXEL_SCALE]), 4.0);
    assert_eq!(f32::from_bits(cascade(64, 1)[VIEW_PIXEL_ERROR]), 1.0, "one texel");
    for z in [0.0, 90.0, -90.0] {
        let at = instance(translation([0.0, 0.0, z]), 0);
        let coarse = cull(&model, &at, &bin_map(1), &cascade(16, 1), &[]);
        assert_eq!(drawn(&coarse), [2, 3, 4], "z {z}: under a texel, the coarse cluster stands");
        let fine = cull(&model, &at, &bin_map(1), &cascade(64, 1), &[]);
        assert_eq!(drawn(&fine), [0, 1, 2, 3], "z {z}: two texels are refined");
        // the shadow bin set: the bin map's second column
        assert_eq!(fine.args[0], [DRAW_VERTICES, 4, 0, 0]);
    }
    // outside the cascade's box nothing casts
    let outside = instance(translation([20.0, 0.0, 0.0]), 0);
    assert!(cull(&model, &outside, &bin_map(1), &cascade(64, 1), &[]).list.is_empty());
}

#[test]
fn a_cascades_still_view_and_its_moving_view_split_the_casters_between_them() {
    let model = Model::two_levels(1);
    // instance 0 stands still, instance 1 moves; both cast
    let mut instances = Vec::new();
    instances.extend_from_slice(&instance(translation([-4.0, 0.0, 0.0]), 0));
    let mut mover = instance(translation([2.0, 0.0, 0.0]), 0);
    mover[INSTANCE_FLAGS] |= INSTANCE_MOVING;
    instances.extend_from_slice(&mover);
    let of = |casters: u32| {
        let mut view = cascade(64, 1);
        view[VIEW_CASTERS] = casters;
        let culled = cull(&model, &instances, &bin_map(1), &view, &[]);
        let mut who: Vec<u32> = culled.list.iter().map(|slot| slot[0]).collect();
        who.dedup();
        (culled.counters[COUNTER_VISIBLE_INSTANCES], who)
    };
    assert_eq!(of(CASTERS_ALL), (2, vec![0, 1]), "a row of every caster");
    assert_eq!(of(CASTERS_STILL), (1, vec![0]), "the still row: what a kept layer holds");
    assert_eq!(of(CASTERS_MOVING), (1, vec![1]), "the moving row: drawn over the kept layer");
    // a camera's view takes both, whatever the word's bits (its block has 0 there)
    let camera = cull(&model, &instances, &bin_map(1), &view([0.0, 0.0, 10.0], 1), &[]);
    assert_eq!(camera.counters[COUNTER_VISIBLE_INSTANCES], 2);
}

#[test]
fn a_cascade_leaves_a_caster_out_by_its_layers_size_in_metres_as_the_plain_casters_are() {
    use render_plan::shadows::layer_big_enough;
    let model = Model::two_levels(1);
    // the instance's box is 3 by 1 by 1: a radius of sqrt(2.75), 1.658 m
    let at = instance(IDENTITY, 0);
    let b = [-0.5f32, -0.5, -0.5, 2.5, 0.5, 0.5];
    let bounds = twin::Bounds { lo: [b[0], b[1], b[2]], hi: [b[3], b[4], b[5]] };
    for (threshold, near) in [(0.0f32, 3.0f32), (0.01, 10.0), (0.5, 3.0), (0.55, 3.0), (0.56, 3.0), (0.01, 165.0), (0.01, 166.0), (2.0, 1.0)] {
        let mut view = cascade(64, 1);
        // as `shadow::Shadows::view` writes it: no rule for a threshold that is not above 0
        view[VIEW_MIN_SIZE] = (if threshold > 0.0 { threshold * near } else { 0.0 }).to_bits();
        // the eye plays no part: the layer is kept while the camera moves in its guard
        for eye in [[0.0f32; 3], [500.0, -30.0, 9.0]] {
            for k in 0..3 {
                view[VIEW_EYE + k] = eye[k].to_bits();
            }
            let plain = layer_big_enough(&b, near, threshold);
            assert_eq!(twin::big_enough(&view, &bounds), plain, "threshold {threshold} near {near}");
            let culled = cull(&model, &at, &bin_map(1), &view, &[]);
            assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], u32::from(plain), "threshold {threshold} near {near}");
        }
    }
    // both sides of the rule are in the vectors
    assert!(layer_big_enough(&b, 165.0, 0.01) && !layer_big_enough(&b, 166.0, 0.01));
    // a camera's rule is by the distance: the same block without the flag leaves the caster out 500 m away
    let mut camera = cascade(64, 1);
    camera[VIEW_FLAGS] &= !VIEW_SIZE_FIXED;
    camera[VIEW_MIN_SIZE] = 0.01f32.to_bits();
    camera[VIEW_EYE] = 500.0f32.to_bits();
    assert!(!twin::big_enough(&camera, &bounds));
}

#[test]
fn a_cut_counts_the_clusters_it_drew_in_place_of_a_finer_group_it_wanted() {
    // R137: what a kept shadow layer is redrawn by. A coarse cluster drawn for a group that is not in the pool, its
    // own error in sight, counts; nothing counts when every group wanted is in, or when the coarse one is fine enough
    let mut model = Model::two_levels(1);
    let at = instance(IDENTITY, 0);
    let whole = cull(&model, &at, &bin_map(1), &cascade(64, 1), &[]);
    assert_eq!(whole.counters[COUNTER_WANTED], 0);
    model.evict_finest();
    let waiting = cull(&model, &at, &bin_map(1), &cascade(64, 1), &[]);
    assert_eq!(drawn(&waiting), [2, 3, 4]);
    assert_eq!(waiting.counters[COUNTER_WANTED], 1, "cluster 4 stands for group 0");
    assert_eq!(waiting.marks[0], 0b001, "and the group is asked for: a thing seen only by its shadow refines");
    let enough = cull(&model, &at, &bin_map(1), &cascade(16, 1), &[]);
    assert_eq!(enough.counters[COUNTER_WANTED], 0, "under a texel: the coarse cluster is the one wanted");
    assert_eq!(enough.marks[0], 0);
    // a camera's cut counts the same way
    let camera = cull(&model, &at, &bin_map(1), &view(CLOSE, 1), &[]);
    assert_eq!(camera.counters[COUNTER_WANTED], 1);
}
