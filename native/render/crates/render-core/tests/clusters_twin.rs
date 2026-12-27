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

fn cull(model: &Model, instances: &[u32], bins: &[u32], view: &[u32], pyramid: &[f32]) -> Culled {
    let scene = Scene {
        models: &model.models,
        nodes: &model.nodes,
        groups: &model.groups,
        clusters: &model.clusters,
        instances,
        bin_map: bins,
    };
    twin::cull(&scene, view, &ROOM, model.group_count(), pyramid)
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
    let scene = Scene {
        models: &model.models,
        nodes: &model.nodes,
        groups: &model.groups,
        clusters: &model.clusters,
        instances: &instance(IDENTITY, 0),
        bin_map: &bin_map(1),
    };
    let tight = Room { clusters: 2, ..ROOM };
    let culled = twin::cull(&scene, &view(CLOSE, 1), &tight, 3, &[]);
    assert_eq!(culled.counters[COUNTER_DROPPED_CLUSTERS], 3);
    assert_eq!(culled.dropped[QUEUE_CLUSTERS as usize], 3);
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

#[test]
fn an_instance_behind_the_pyramid_is_deferred_and_one_in_front_is_drawn() {
    let model = Model::two_levels(1);
    // a 64 x 64 depth: a wall 2 m from the camera everywhere
    let (width, height) = (64, 64);
    let wall = vec![depth_at(2.0); (width * height) as usize];
    let mut pyramid = Vec::new();
    twin::pyramid_build(&wall, width, height, &mut pyramid);
    let mut camera = view([1.0, 0.0, 6.0], 1);
    camera[VIEW_FLAGS] |= VIEW_OCCLUSION;
    camera[VIEW_PYRAMID_WIDTH] = width;
    camera[VIEW_PYRAMID_HEIGHT] = height;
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
    assert_eq!(twin::pull(&pool, &cluster, 3), None, "the cluster has one triangle");
}
