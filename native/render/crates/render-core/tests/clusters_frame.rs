//! Clusters in the core frame on the null device (task D8b′), through the engine's own table of kinds: a World with
//! a cluster model declares the culls before the geometry pass, dispatches them a view, and draws a bin with one
//! indirect draw whose records are the ones the kernels' twin culls to; nothing is declared or drawn for a hidden
//! instance, for a model whose records are not in the core, or in a pass not flagged for clusters; a device lost
//! and restored draws the same.
//!
//! The null device runs no kernel: what a kernel computes is `clusters_twin.rs`'s, and that its WGSL is the twin's
//! is `clusters_wgsl.rs`'s and `render-shader`'s `kinds_clusters.rs`'s.

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::World;
use clusters_host::Model;
use kinds_host::{COLOUR, GEOMETRY};
use render_abi::drawable_flags;
use render_core::clusters::layout::*;
use render_core::clusters::plan;
use render_core::clusters::twin;
use render_core::passes::kinds::BuiltIn;
use render_device::{BindingResource, BufferId};
use render_null::{ComputeRecord, DrawLog, DrawRecord};

/// The culls' device passes, as their labels name them.
const WALK_LABEL: &str = "clustersWalk/kernel/hierarchy";
const CUT_LABEL: &str = "clustersCut/kernel/clusters";
const BIN_LABEL: &str = "clustersBin/kernel/draws";
const PYRAMID_LABEL: &str = "pyramid/kernel/depth";

fn computes<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a ComputeRecord> {
    log.computes
        .iter()
        .filter(|pass| pass.label == label)
        .collect()
}

/// The indirect draws of the passes labelled `label`.
fn indirect<'a>(log: &'a DrawLog, label: &str) -> Vec<&'a DrawRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| draw.indirect.is_some())
        .collect()
}

/// The frame's device passes in the order they were recorded.
fn order(log: &DrawLog) -> Vec<&str> {
    let mut out = Vec::new();
    let mut computes = log.computes.iter().peekable();
    for (at, pass) in log.passes.iter().enumerate() {
        while let Some(compute) = computes.next_if(|compute| compute.passes <= at) {
            out.push(compute.label.as_str());
        }
        out.push(pass.label.as_str());
    }
    out.extend(computes.map(|compute| compute.label.as_str()));
    out
}

fn at(order: &[&str], label: &str) -> usize {
    order
        .iter()
        .position(|&name| name == label)
        .unwrap_or_else(|| panic!("no pass {label} in {order:?}"))
}

/// The buffer bound at `binding` of a kernel's group.
fn bound(world: &World, pass: &ComputeRecord, binding: u32) -> BufferId {
    let group = pass.dispatches[0].bind_groups[0];
    let entries = world
        .scene
        .device
        .inner
        .bind_group(group)
        .expect("a bind group");
    let entry = entries
        .iter()
        .find(|entry| entry.binding == binding)
        .unwrap_or_else(|| panic!("no binding {binding}"));
    match entry.resource {
        BindingResource::Buffer { buffer, .. } => buffer,
        other => panic!("binding {binding} is {other:?}"),
    }
}

/// The words written at the start of `buffer` in `writes`.
fn written(writes: &[(BufferId, u64, Vec<u8>)], buffer: BufferId) -> Vec<u32> {
    written_at(writes, buffer, 0)
}

/// The words written at byte `at` of `buffer` in `writes`.
fn written_at(writes: &[(BufferId, u64, Vec<u8>)], buffer: BufferId, at: u64) -> Vec<u32> {
    let (_, _, bytes) = writes
        .iter()
        .find(|(id, offset, _)| *id == buffer && *offset == at)
        .expect("a write of the buffer");
    bytes
        .chunks_exact(4)
        .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
        .collect()
}

#[test]
fn a_world_with_clusters_culls_before_the_geometry_pass_and_draws_each_bin_indirect() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let log = world.next(&mut kinds);
    let writes = world.scene.device.take_writes();

    // frame order: the walk, the cut, the bins, then the geometry pass that draws them
    let order = order(&log);
    let places = [WALK_LABEL, CUT_LABEL, BIN_LABEL, GEOMETRY].map(|label| at(&order, label));
    assert!(places.is_sorted(), "{order:?}");

    // one device pass each, one dispatch a view inside it (R112): the walk a thread an instance, the cut and the
    // scatter sized by the kernel before them
    let (walks, cuts, bins) = (
        computes(&log, WALK_LABEL),
        computes(&log, CUT_LABEL),
        computes(&log, BIN_LABEL),
    );
    assert_eq!((walks.len(), cuts.len(), bins.len()), (1, 1, 1));
    let (walk, cut, bin) = (walks[0], cuts[0], bins[0]);
    assert_eq!(walk.dispatches.len(), 1);
    assert_eq!(walk.dispatches[0].groups, [1, 1, 1], "one instance: one workgroup of 64");
    assert!(walk.dispatches[0].indirect.is_none());
    assert_eq!(cut.dispatches.len(), 1);
    let (cut_sizes, cut_at) = cut.dispatches[0].indirect.expect("the cut is sized by the walk");
    assert_eq!(cut_sizes, bound(&world, walk, 8), "the sizes the walk wrote");
    assert_eq!(cut_at, 0, "view 0's record");
    assert_eq!(bin.dispatches.len(), 2);
    assert_eq!(bin.dispatches[0].groups, [1, 1, 1], "the bins' starts");
    let (scatter_sizes, _) = bin.dispatches[1].indirect.expect("the scatter is sized by the cut");
    assert_eq!(scatter_sizes, bound(&world, cut, 9), "the sizes the cut wrote");
    // the pipelines are the kernels' entry points
    let device = &world.scene.device.inner;
    let entry = |pass: &ComputeRecord, step: usize| {
        device
            .compute_pipeline(pass.dispatches[step].pipeline)
            .expect("a kernel")
            .entry
            .clone()
    };
    assert_eq!(
        [entry(walk, 0), entry(cut, 0), entry(bin, 0), entry(bin, 1)],
        ["walk", "cut", "prefix", "scatter"]
    );

    // what the frame uploaded is what the twin culls: the view's block, the instance, the bin map, with the
    // fixture's model
    let view = written(&writes, bound(&world, walk, 0));
    let instances = written(&writes, bound(&world, walk, 1));
    let bin_map = written(&writes, bound(&world, cut, 3));
    assert_eq!(view.len(), VIEW_WORDS);
    assert_eq!(instances.len(), INSTANCE_WORDS);
    assert_eq!(bin_map, [0, NONE], "one surface: the camera's bin 0, no shadow bin");
    assert_eq!(view[VIEW_INSTANCES], 1);
    assert_eq!(view[VIEW_BINS], 1);
    assert_eq!(view[VIEW_FLAGS] & VIEW_OCCLUSION, 0, "no view tests occlusion yet");
    assert_eq!(instances[INSTANCE_MODEL], world.model as u32);
    assert_eq!(f32::from_bits(instances[INSTANCE_WORLD + 14]), clusters_frame_host::AT[2]);
    assert_ne!(instances[INSTANCE_FLAGS] & INSTANCE_OCCLUDABLE, 0);
    let shape = Model::two_levels(1);
    // the model's record by its row, as the frame uploads it
    let mut models = vec![0; (world.model + 1) * MODEL_WORDS];
    models[world.model * MODEL_WORDS..].copy_from_slice(&shape.models[..MODEL_WORDS]);
    let at_row = (world.model * MODEL_WORDS * 4) as u64;
    let uploaded_model = written_at(&writes, bound(&world, walk, 2), at_row);
    assert_eq!(uploaded_model, shape.models[..MODEL_WORDS]);
    let culled = twin::cull(
        &twin::Scene {
            models: &models,
            nodes: &shape.nodes,
            groups: &shape.groups,
            clusters: &shape.clusters,
            instances: &instances,
            bin_map: &bin_map,
        },
        &view,
        &twin::Room {
            clusters: plan::ROOM_CLUSTERS,
            late_instances: plan::ROOM_LATE_INSTANCES,
            late_nodes: plan::ROOM_LATE_NODES,
            late_clusters: plan::ROOM_LATE_CLUSTERS,
        },
        shape.group_count(),
        &[],
    );
    assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 1, "the instance is in view");
    assert!(culled.counters[COUNTER_VISIBLE_CLUSTERS] > 0);
    assert_eq!(culled.args.len(), 1, "one bin");
    assert_eq!(culled.args[0][0], DRAW_VERTICES);
    assert_eq!(culled.args[0][1], culled.counters[COUNTER_VISIBLE_CLUSTERS]);

    // the geometry pass draws the twin's bins: one indirect draw a bin, its arguments the bin's record, not
    // indexed, from the corners' buffer
    let draws = indirect(&log, GEOMETRY);
    assert_eq!(draws.len(), culled.args.len());
    let (args, offset) = draws[0].indirect.expect("indirect");
    assert_eq!(args, bound(&world, bin, 8), "the arguments the bins' kernel wrote");
    assert_eq!(offset, u64::from(culled.args[0][2] / DRAW_VERTICES) * 16);
    assert!(draws[0].index_format.is_none(), "not indexed");
    // and the colour pass draws them again over the depth they laid (R104)
    let lit = indirect(&log, COLOUR);
    assert_eq!(lit.len(), draws.len());
    assert_eq!(lit[0].indirect, draws[0].indirect);
}

#[test]
fn the_pyramid_is_built_after_the_geometry_pass_one_dispatch_a_level_in_one_pass() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let log = world.next(&mut kinds);
    let writes = world.scene.device.take_writes();

    let order = order(&log);
    let places = [GEOMETRY, PYRAMID_LABEL, COLOUR].map(|label| at(&order, label));
    assert!(places.is_sorted(), "{order:?}");
    let passes = computes(&log, PYRAMID_LABEL);
    assert_eq!(passes.len(), 1, "one device pass a frame");
    let pass = passes[0];

    // the view draws the whole 640 by 360 surface: nine levels, 320 by 180 down to 1 by 1
    let (width, height) = (640, 360);
    let levels = pyramid_levels(width, height);
    assert_eq!(levels, 9);
    assert_eq!(pass.dispatches.len(), PYRAMID_LEVELS_MOST as usize, "a step a level the kernel has");
    let device = &world.scene.device.inner;
    for (level, dispatch) in pass.dispatches.iter().enumerate() {
        let entry = &device.compute_pipeline(dispatch.pipeline).expect("a kernel").entry;
        assert_eq!(*entry, format!("level{level}"));
        if (level as u32) < levels {
            // enough workgroups of 8 by 8 for the level's texels
            let extent = [width, height].map(|size| pyramid_extent(size, level as u32));
            assert!(dispatch.groups[0] * 8 >= extent[0], "level {level}");
            assert!(dispatch.groups[1] * 8 >= extent[1], "level {level}");
            assert!(dispatch.groups[0] * 8 < extent[0] + 16, "level {level}: no more than it needs");
        }
    }
    // the texels: every level of the view, back to back, as the twin lays them
    let texels = bound(&world, pass, 2);
    let size = world.scene.device.inner.buffer(texels).expect("a buffer").size;
    assert_eq!(size, u64::from(pyramid_texels(width, height)) * 4);
    let mut depth = vec![1.0f32; (width * height) as usize];
    depth[0] = 0.25;
    let mut built = Vec::new();
    twin::pyramid_build(&depth, width, height, &mut built);
    assert_eq!(built.len() as u64 * 4, size);
    // the view's block: its rectangle of the depth texture and its first texel
    let block = written(&writes, bound(&world, pass, 0));
    assert_eq!(block[..5], [0, 0, width, height, 0]);
}

#[test]
fn a_hidden_instance_declares_and_draws_nothing() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    assert_eq!(computes(&world.next(&mut kinds), WALK_LABEL).len(), 1);

    world.flags(drawable_flags::CLUSTERED);
    let log = world.next(&mut kinds);
    for label in [WALK_LABEL, CUT_LABEL, BIN_LABEL] {
        assert!(computes(&log, label).is_empty(), "{label}");
    }
    assert!(indirect(&log, GEOMETRY).is_empty());
    assert!(indirect(&log, COLOUR).is_empty());

    // shown again, it is culled and drawn again
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED);
    let log = world.next(&mut kinds);
    assert_eq!(computes(&log, WALK_LABEL).len(), 1);
    assert_eq!(indirect(&log, GEOMETRY).len(), 1);
}

#[test]
fn a_model_whose_records_are_not_in_the_core_and_a_pass_without_clusters_draw_none() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);

    world.data(0);
    let log = world.next(&mut kinds);
    assert!(computes(&log, WALK_LABEL).is_empty());
    assert!(indirect(&log, GEOMETRY).is_empty());

    world.data(1);
    world.clusters = false;
    let log = world.next(&mut kinds);
    assert!(computes(&log, WALK_LABEL).is_empty());
    assert!(indirect(&log, GEOMETRY).is_empty());

    world.clusters = true;
    let log = world.next(&mut kinds);
    assert_eq!(indirect(&log, GEOMETRY).len(), 1);
}

#[test]
fn a_device_lost_and_restored_culls_and_draws_the_same() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let before = world.next(&mut kinds);

    world.scene.restore();
    for _ in 0..clusters_frame_host::WARM {
        world.frame(&mut kinds);
    }
    let after = world.next(&mut kinds);
    for label in [WALK_LABEL, CUT_LABEL, BIN_LABEL] {
        let (was, now) = (computes(&before, label), computes(&after, label));
        assert_eq!(was.len(), now.len(), "{label}");
        let groups = |passes: &[&ComputeRecord]| -> Vec<[u32; 3]> {
            passes[0].dispatches.iter().map(|d| d.groups).collect()
        };
        assert_eq!(groups(&was), groups(&now), "{label}");
    }
    let (was, now) = (indirect(&before, GEOMETRY), indirect(&after, GEOMETRY));
    assert_eq!(was.len(), now.len());
    assert_eq!(was[0].indirect.map(|(_, at)| at), now[0].indirect.map(|(_, at)| at));
    // no handle of the lost device: the arguments are a buffer of the new one
    let args = now[0].indirect.expect("indirect").0;
    assert!(world.scene.device.inner.buffer(args).is_some());
}
