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

use clusters_frame_host::{page_bytes, World};
use clusters_host::{within, Model, PAGES};
use kinds_host::{COLOUR, GEOMETRY};
use render_abi::tables::counters_kind;
use render_abi::{drawable_flags, Counters, RingHeader, WireRecord};
use render_core::clusters::layout::*;
use render_core::clusters::plan;
use render_core::clusters::store::{
    POOL_BYTES_FIRST, TABLE_CLUSTERS, TABLE_GROUPS, TABLE_NODES,
};
use render_core::clusters::store_of;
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
    assert_eq!(cut_sizes, bound(&world, walk, 7), "the sizes the walk wrote");
    assert_eq!(cut_at, 0, "view 0's record");
    assert_eq!(bin.dispatches.len(), 2);
    assert_eq!(bin.dispatches[0].groups, [1, 1, 1], "the bins' starts");
    let (scatter_sizes, scatter_at) = bin.dispatches[1].indirect.expect("the scatter is sized by the cut");
    assert_eq!(scatter_sizes, bound(&world, cut, 7), "what the cut counted: its sizes are in it");
    assert_eq!(scatter_at, (COUNTED_SIZES * 4) as u64, "view 0's record, after the views' counters");
    // the fold (the review's K1): the cut is sized from a buffer of its own, which the cut does not bind, and the
    // scatter from the one the cut wrote, which the bins' kernel does not bind (a buffer a pass binds for writing
    // cannot size a dispatch of that pass)
    let binds_buffer = |pass: &ComputeRecord, buffer: BufferId| {
        let group = pass.dispatches[0].bind_groups[0];
        let entries = world.scene.device.inner.bind_group(group).expect("a bind group");
        entries.iter().any(|entry| {
            matches!(entry.resource, BindingResource::Buffer { buffer: bound, .. } if bound == buffer)
        })
    };
    assert!(binds_buffer(walk, cut_sizes) && !binds_buffer(cut, cut_sizes));
    assert!(binds_buffer(walk, scatter_sizes) && !binds_buffer(bin, scatter_sizes));
    // the frame wrote every view's part of what is counted empty: zeros, then view 0's size of no workgroup
    // (cleared 1,024 words a write)
    let mut counted = Vec::new();
    while counted.len() < COUNTED_MARKS + marks_words(3) {
        counted.extend(written_at(&writes, scatter_sizes, counted.len() as u64 * 4));
    }
    assert_eq!(counted.len(), COUNTED_MARKS + marks_words(3), "the counters, the sizes, three groups' marks");
    assert!(counted.iter().all(|&word| word == 0));
    assert_eq!(written_at(&writes, scatter_sizes, scatter_at), [0, 1, 1, 0]);
    assert_eq!(written(&writes, cut_sizes), [0, 1, 1, 0]);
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
    assert_eq!(bin_map, [0, NONE], "one surface: the camera's bin 0, and no shadow bin (the instance casts nothing)");
    assert_eq!(view[VIEW_INSTANCES], 1);
    assert_eq!(view[VIEW_BINS], 1);
    // the early block tests the frame before's pyramid: the whole 640 by 360 view's, from the buffer's start
    assert_ne!(view[VIEW_FLAGS] & VIEW_OCCLUSION, 0);
    assert_eq!(view[VIEW_PHASE], PHASE_EARLY);
    assert_eq!(
        [view[VIEW_PYRAMID_WIDTH], view[VIEW_PYRAMID_HEIGHT], view[VIEW_PYRAMID_FIRST]],
        [640, 360, 0]
    );
    assert_eq!(view[VIEW_PYRAMID_TOP], pyramid_texels(640, 360) - 1, "the 1 by 1 level's texel");
    assert_eq!(instances[INSTANCE_CASTER_TEXEL], 0, "no HLOD proxy: it casts into every cascade");
    assert_eq!(f32::from_bits(instances[INSTANCE_WORLD + 14]), clusters_frame_host::AT[2]);
    assert_ne!(instances[INSTANCE_FLAGS] & INSTANCE_OCCLUDABLE, 0);
    let shape = Model::two_levels(1);
    // the model's root is in its instance's record, as the store says it (no table of models is bound)
    assert_eq!(instances[INSTANCE_ROOT], shape.models[MODEL_FIRST_NODE]);
    assert_eq!(
        store_of(&mut kinds).model(world.model, world.token).map(|held| held[MODEL_FIRST_NODE]),
        Some(instances[INSTANCE_ROOT])
    );
    // the model's nodes, groups and clusters are the store's, both pages in: what the fixture's model is with
    // every group resident
    let held = store_of(&mut kinds);
    let (nodes, groups) = (held.words(TABLE_NODES), held.words(TABLE_GROUPS));
    assert_eq!(nodes, shape.nodes);
    for (g, (group, model)) in groups
        .chunks_exact(GROUP_WORDS)
        .zip(shape.groups.chunks_exact(GROUP_WORDS))
        .enumerate()
    {
        // the page word is the model's own index, which no kernel reads
        assert_eq!(group[..GROUP_PAGE], model[..GROUP_PAGE], "group {g}");
        assert_eq!(group[GROUP_FLAGS], model[GROUP_FLAGS], "group {g}");
    }
    let clusters = held.words(TABLE_CLUSTERS);
    for (i, (cluster, model)) in clusters
        .chunks_exact(CLUSTER_WORDS)
        .zip(shape.clusters.chunks_exact(CLUSTER_WORDS))
        .enumerate()
    {
        assert_eq!(cluster[..CLUSTER_VERTEX], model[..CLUSTER_VERTEX], "cluster {i}");
        assert_eq!(cluster[CLUSTER_GROUP..], model[CLUSTER_GROUP..], "cluster {i}");
    }
    let culled = twin::cull(
        &twin::Scene {
            nodes,
            groups,
            clusters,
            instances: &instances,
            bin_map: &bin_map,
            late_ran: true,
        },
        &view,
        &twin::Room {
            clusters: plan::ROOM_CLUSTERS,
            late_instances: plan::ROOM_LATE_INSTANCES,
            late_nodes: plan::ROOM_LATE_NODES,
            late_clusters: plan::ROOM_LATE_CLUSTERS,
        },
        shape.group_count(),
        // the null device runs no kernel: the pyramid was never written, and nothing is tested against it
        &vec![0.0; pyramid_texels(640, 360) as usize],
    );
    assert_eq!(culled.counters[COUNTER_VISIBLE_INSTANCES], 1, "the instance is in view");
    assert!(culled.counters[COUNTER_VISIBLE_CLUSTERS] > 0);
    assert_eq!(culled.args.len(), 1, "one bin");
    assert_eq!(culled.args[0][0], DRAW_VERTICES);
    assert_eq!(culled.args[0][1], culled.counters[COUNTER_VISIBLE_CLUSTERS]);

    // the geometry pass draws the twin's bins: one indirect draw a bin, its arguments the bin's record, not
    // indexed, from the corners' buffer
    // (each bin once more in the geometry pass's late pass: the late phase's test below)
    let draws = indirect(&log, GEOMETRY);
    assert_eq!(draws.len(), 2 * culled.args.len());
    let (args, offset) = draws[0].indirect.expect("indirect");
    assert_eq!(args, bound(&world, bin, 8), "the arguments the bins' kernel wrote");
    assert_eq!(offset, u64::from(culled.args[0][2] / DRAW_VERTICES) * 16);
    assert!(draws[0].index_format.is_none(), "not indexed");
    // and the colour pass draws them again over the depth they laid (R104)
    let lit = indirect(&log, COLOUR);
    assert_eq!(lit.len(), draws.len());
    assert_eq!(lit[0].indirect, draws[0].indirect);
}

/// The late phase's device passes.
const LATE_WALK_LABEL: &str = "clustersLateWalk/kernel/hierarchy";
const LATE_CUT_LABEL: &str = "clustersLateCut/kernel/clusters";
const LATE_BIN_LABEL: &str = "lateFill/kernel/draws";

/// The early and the late cluster kinds of the engine's table.
fn early(kinds: &BuiltIn) -> &render_core::passes::kinds::ClustersEarly {
    &kinds.1 .1 .1 .1 .1 .0
}

fn late(kinds: &BuiltIn) -> &render_core::passes::kinds::ClustersLate {
    &kinds.1 .1 .1 .1 .1 .1 .1 .0
}

#[test]
fn the_late_phase_culls_after_the_pyramid_and_its_bins_are_drawn_in_the_geometry_passes_second_pass() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let ran = late(&kinds).frames_ran();
    let log = world.next(&mut kinds);
    let writes = world.scene.device.take_writes();

    // frame order: the early culls, the geometry pass, the pyramid, the late culls, the geometry pass's late pass,
    // the colour pass
    let order = order(&log);
    let late_geometry = order.iter().rposition(|&name| name == GEOMETRY).expect("a geometry pass");
    let places = [
        at(&order, BIN_LABEL),
        at(&order, GEOMETRY),
        at(&order, PYRAMID_LABEL),
        at(&order, LATE_WALK_LABEL),
        at(&order, LATE_CUT_LABEL),
        at(&order, LATE_BIN_LABEL),
        late_geometry,
        at(&order, COLOUR),
    ];
    assert!(places.is_sorted() && places.windows(2).all(|pair| pair[0] != pair[1]), "{order:?}");

    // one device pass each, one dispatch a view a step (R112): the walk's and the cut's a thread an item of their
    // queues' whole room, the scatter sized by the cuts
    let (walks, cuts, bins) = (
        computes(&log, LATE_WALK_LABEL),
        computes(&log, LATE_CUT_LABEL),
        computes(&log, LATE_BIN_LABEL),
    );
    assert_eq!((walks.len(), cuts.len(), bins.len()), (1, 1, 1));
    let (walk, cut, bin) = (walks[0], cuts[0], bins[0]);
    let groups = |pass: &ComputeRecord| -> Vec<[u32; 3]> {
        pass.dispatches.iter().map(|dispatch| dispatch.groups).collect()
    };
    assert_eq!(
        groups(walk),
        [
            [plan::ROOM_LATE_INSTANCES / WORKGROUP, 1, 1],
            [plan::ROOM_LATE_NODES / WORKGROUP, 1, 1]
        ]
    );
    assert_eq!(groups(cut), [[plan::ROOM_LATE_CLUSTERS / WORKGROUP, 1, 1]]);
    assert_eq!(bin.dispatches.len(), 2);
    let early_cut = computes(&log, CUT_LABEL)[0];
    let (scatter_sizes, _) = bin.dispatches[1].indirect.expect("the scatter is sized by the cuts");
    assert_eq!(scatter_sizes, bound(&world, early_cut, 7));
    assert_eq!(scatter_sizes, bound(&world, cut, 7), "both cuts raise the one record");
    assert_eq!(
        bin.dispatches[1].indirect,
        computes(&log, BIN_LABEL)[0].dispatches[1].indirect,
        "the late scatter is sized where the early one was"
    );
    let device = &world.scene.device.inner;
    let entry = |pass: &ComputeRecord, step: usize| {
        device
            .compute_pipeline(pass.dispatches[step].pipeline)
            .expect("a kernel")
            .entry
            .clone()
    };
    assert_eq!(
        [entry(walk, 0), entry(walk, 1), entry(cut, 0), entry(bin, 0), entry(bin, 1)],
        ["walk_late_instances", "walk_late_nodes", "cut_late", "prefix", "scatter"]
    );

    // the late kernels read the frame's records, the early kernels' queues and this frame's pyramid
    let early_walk = computes(&log, WALK_LABEL)[0];
    let pyramid = computes(&log, PYRAMID_LABEL)[0];
    for binding in 1..=7 {
        assert_eq!(bound(&world, walk, binding), bound(&world, early_walk, binding), "walk {binding}");
    }
    for binding in 1..=7 {
        assert_eq!(bound(&world, cut, binding), bound(&world, early_cut, binding), "cut {binding}");
    }
    let texels = bound(&world, pyramid, 2);
    assert_eq!(bound(&world, walk, 8), texels);
    assert_eq!(bound(&world, cut, 8), texels);
    // the early kernels read the frame before's: the pyramid kind's kept pyramid, which the frame's pyramid is
    // copied into whole at the pyramid's end (seam S0i: the copy was the late kind's, after its own passes)
    let before = bound(&world, early_walk, 8);
    assert_ne!(before, texels);
    assert_eq!(bound(&world, early_cut, 8), before);
    let bytes = u64::from(pyramid_texels(640, 360)) * 4;
    let copies: Vec<_> = log.buffer_copies.iter().map(|record| record.copy).collect();
    assert_eq!(
        copies,
        [render_device::BufferCopy {
            source: texels,
            source_offset: 0,
            destination: before,
            destination_offset: 0,
            size: bytes,
        }]
    );
    assert_eq!(world.scene.device.inner.buffer(before).expect("a buffer").size, bytes);
    let built = log.computes.iter().position(|pass| pass.label == PYRAMID_LABEL).expect("the pyramid");
    let walked = log.computes.iter().position(|pass| pass.label == LATE_WALK_LABEL).expect("the walk");
    let copied = log.buffer_copies[0].computes;
    assert!(built < copied && copied <= walked, "after the pyramid's pass, before the late culls");

    // the view's late block: the early one with the late phase, this frame's pyramid and the view's late bins
    let block = written(&writes, bound(&world, walk, 0));
    let before = written(&writes, bound(&world, early_walk, 0));
    assert_ne!(bound(&world, walk, 0), bound(&world, early_walk, 0));
    assert_eq!(block[VIEW_PHASE], PHASE_LATE);
    assert_ne!(block[VIEW_FLAGS] & VIEW_OCCLUSION, 0);
    assert_eq!(block[VIEW_FIRST_BIN], 1, "one view of one bin: its late bin follows");
    assert_eq!(before[VIEW_FIRST_BIN], 0);
    let same = |word: usize| assert_eq!(block[word], before[word], "word {word}");
    for word in (0..VIEW_WORDS).filter(|&word| word != VIEW_PHASE && word != VIEW_FIRST_BIN) {
        same(word);
    }

    // the late state: one buffer for both phases' kernels, written after the late kernels ran
    let state = bound(&world, walk, 9);
    assert_eq!(state, bound(&world, early_walk, 9));
    assert_eq!(state, bound(&world, cut, 9));
    assert_eq!(state, bound(&world, early_cut, 9));
    assert_eq!(written(&writes, state), [1, 0, 0, 0], "the three late kernels ran");
    assert_eq!(late(&kinds).frames_ran(), ran + 1);
    assert!(early(&kinds).early_tests());

    // the geometry pass: the early bin in its first pass, the late bin alone in a second that loads the targets
    let geometry: Vec<_> = log.passes.iter().filter(|pass| pass.label == GEOMETRY).collect();
    assert_eq!(geometry.len(), 2);
    let args = bound(&world, bin, 8);
    assert_eq!(args, bound(&world, computes(&log, BIN_LABEL)[0], 8), "one buffer of arguments");
    let indirect_of = |pass: &render_null::PassRecord| -> Vec<(BufferId, u64)> {
        pass.draws.iter().filter_map(|draw| draw.indirect).collect()
    };
    assert_eq!(indirect_of(geometry[0]), [(args, 0)]);
    assert_eq!(indirect_of(geometry[1]), [(args, 16)], "the late bin's arguments");
    assert_eq!(geometry[1].draws.len(), 1, "late records only");
    assert!(geometry[1]
        .color_load
        .iter()
        .all(|load| *load == render_device::ColorLoad::Load));
    assert_eq!(geometry[1].depth_load, Some(render_device::DepthLoad::Load));
    // and the colour pass draws both
    let lit: Vec<(BufferId, u64)> = indirect(&log, COLOUR)
        .iter()
        .filter_map(|draw| draw.indirect)
        .collect();
    assert_eq!(lit, [(args, 0), (args, 16)]);
}

#[test]
fn an_early_cull_tests_the_pyramid_from_the_frame_after_one_that_laid_it_out_the_same() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    let early_flags = |world: &mut World, kinds: &mut BuiltIn| -> Option<u32> {
        let log = world.next(kinds);
        let writes = world.scene.device.take_writes();
        let walk = computes(&log, WALK_LABEL);
        let walk = walk.first()?;
        Some(written(&writes, bound(world, walk, 0))[VIEW_FLAGS])
    };
    // the first frame with a cull has no frame before it: its early block tests nothing
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    assert!(!early(&kinds).early_tests());
    world.frame(&mut kinds);
    assert!(early(&kinds).early_tests(), "the frame before laid the pyramid out the same");
    for _ in 0..clusters_frame_host::WARM {
        world.frame(&mut kinds);
    }
    let flags = early_flags(&mut world, &mut kinds).expect("the walk");
    assert_ne!(flags & VIEW_OCCLUSION, 0);

    // a frame with no cull (the instance hidden), then one with: no frame before it again
    world.begin();
    world.flags(drawable_flags::CLUSTERED);
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    world.begin();
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE);
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    assert!(!early(&kinds).early_tests());
    world.frame(&mut kinds);
    assert!(early(&kinds).early_tests());

    // the view over half the surface: its place in the pyramid is another, and what the copy holds is not its depth
    world.scene.host.views[0].rect = [0.0, 0.0, 0.5, 0.5];
    world.frame(&mut kinds);
    assert!(!early(&kinds).early_tests(), "the pyramid was laid out for another size");
    let flags = early_flags(&mut world, &mut kinds).expect("the walk");
    assert_ne!(flags & VIEW_OCCLUSION, 0, "and the frame after tests again");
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
    assert_eq!(indirect(&log, GEOMETRY).len(), 2, "the bin, and its late bin");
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

    world.data(world.token);
    world.clusters = false;
    let log = world.next(&mut kinds);
    assert!(computes(&log, WALK_LABEL).is_empty());
    assert!(indirect(&log, GEOMETRY).is_empty());

    world.clusters = true;
    let log = world.next(&mut kinds);
    assert_eq!(indirect(&log, GEOMETRY).len(), 2, "the bin, and its late bin");
}

// K57: the kernels are asked for once a model row and a view that draws clusters exist, not at the first cluster
// draw: a mesh that starts to be drawn by its clusters has them.

/// The cameras' kernels of both phases, then the shadow views'.
const KERNELS: [&str; 9] = [
    WALK_LABEL,
    CUT_LABEL,
    BIN_LABEL,
    "clustersLateWalk/kernel/hierarchy",
    "clustersLateCut/kernel/clusters",
    "lateFill/kernel/draws",
    "clustersShadowWalk/kernel/hierarchy",
    "clustersShadowCut/kernel/clusters",
    "clustersShadowBin/kernel/draws",
];
const CASTER: u16 = drawable_flags::VISIBLE
    | drawable_flags::CLUSTERED
    | drawable_flags::OCCLUDABLE
    | drawable_flags::CAST_SHADOW;

/// The model's records and pages handed over, its instance a caster, and the kernels the next frame ran.
fn first_frame_drawn(world: &mut World, kinds: &mut BuiltIn) -> Vec<&'static str> {
    world.flags(CASTER);
    world.hand(kinds);
    let log = world.next(kinds);
    KERNELS.into_iter().filter(|label| !computes(&log, label).is_empty()).collect()
}

#[test]
fn a_model_s_first_drawn_frame_runs_every_kernel_made_while_only_its_rows_were_there() {
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    world.warm(&mut kinds);
    let log = world.next(&mut kinds);
    for label in KERNELS {
        assert!(computes(&log, label).is_empty(), "nothing is drawn yet: {label}");
    }
    assert_eq!(world.scene.host.core.pipeline.pipelines.stats()[0], 0, "none pending");
    assert_eq!(first_frame_drawn(&mut world, &mut kinds), KERNELS);
}

#[test]
fn a_device_restored_with_only_the_rows_there_has_the_kernels_made_again() {
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    world.warm(&mut kinds);
    world.scene.restore();
    for _ in 0..clusters_frame_host::WARM {
        world.frame(&mut kinds);
    }
    assert_eq!(first_frame_drawn(&mut world, &mut kinds), KERNELS);
}

#[test]
fn a_world_whose_views_draw_no_cluster_asks_for_no_kernel_of_theirs() {
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    // (the frame `bare` left begun has the flag written already)
    world.clusters = false;
    world.begin();
    world.warm(&mut kinds);
    world.clusters = true;
    assert_eq!(first_frame_drawn(&mut world, &mut kinds), [] as [&str; 0]);
}

// FX35 (K57's end): a bin's own pipelines (its material's, over the clusters' vertices: the geometry pass's, the
// colour pass's and the cascades') are asked for while its mesh is still drawn plain, from the frame the mesh names
// its model, so the frame that flags the drawable draws its clusters at once.

/// The drawable as the host leaves it until the core has settled: seen and casting, not `CLUSTERED` yet.
const PLAIN: u16 = drawable_flags::VISIBLE | drawable_flags::OCCLUDABLE | drawable_flags::CAST_SHADOW;

/// Pipelines pending, ready and failed.
fn pipelines(world: &World) -> [u32; 3] {
    *world.scene.host.core.pipeline.pipelines.stats()
}

/// A world whose cluster mesh is still drawn plain (its rows there, its mesh naming its model), run until the core
/// has no pipeline left to make.
fn settled_plain(kinds: &mut BuiltIn) -> World {
    let mut world = World::bare(kinds);
    world.flags(PLAIN);
    world.warm(kinds);
    assert_eq!(pipelines(&world)[0], 0, "none pending");
    world
}

/// The frame that flags the drawable (its records and pages handed over), and what it drew through clusters in the
/// geometry pass, the colour pass and the cascades.
fn first_clustered(world: &mut World, kinds: &mut BuiltIn) -> [usize; 3] {
    world.flags(CASTER);
    world.hand(kinds);
    let log = world.next(kinds);
    [GEOMETRY, COLOUR, kinds_host::CASCADE].map(|label| indirect(&log, label).len())
}

#[test]
fn a_bin_s_pipelines_are_made_while_its_mesh_is_still_drawn_plain() {
    let mut kinds = BuiltIn::default();
    let mut world = settled_plain(&mut kinds);
    let [_, ready, failed] = pipelines(&world);
    assert_eq!(failed, 0);
    let log = world.next(&mut kinds);
    assert!(indirect(&log, GEOMETRY).is_empty(), "the mesh is drawn plain: no cluster draw");
    assert!(indirect(&log, COLOUR).is_empty());
    assert!(indirect(&log, kinds_host::CASCADE).is_empty());

    let [geometry, colour, cascades] = first_clustered(&mut world, &mut kinds);
    assert_eq!(pipelines(&world), [0, ready, 0], "the first clustered frame asks for no pipeline not made already");
    assert_eq!(geometry, 2, "the bin and its late bin, in the frame the drawable is flagged");
    assert_eq!(colour, 2);
    assert!(cascades > 0, "and its casters in the cascades");
}

#[test]
fn a_bin_s_pipelines_are_made_again_on_a_device_made_again_while_its_mesh_is_drawn_plain() {
    let mut kinds = BuiltIn::default();
    let mut world = settled_plain(&mut kinds);
    world.scene.restore();
    world.scene.commit_meshes();
    for _ in 0..clusters_frame_host::WARM {
        world.frame(&mut kinds);
    }
    let [pending, ready, _] = pipelines(&world);
    assert_eq!(pending, 0);
    let [geometry, colour, cascades] = first_clustered(&mut world, &mut kinds);
    assert_eq!(pipelines(&world)[..2], [0, ready]);
    assert_eq!([geometry, colour], [2, 2]);
    assert!(cascades > 0);
}

#[test]
fn a_bin_a_plain_mesh_will_change_the_key_of_has_that_key_made_while_the_bin_is_drawn() {
    use render_abi::tables::{mesh_streams, mesh_vertex_layout, surface_flags};
    use render_abi::Mesh;
    let mut kinds = BuiltIn::default();
    // an instance drawn by its clusters, of a mesh without colours, in a material that multiplies by them
    let mut world = World::new(&mut kinds);
    let material = world.scene.made.material_handle;
    world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES | surface_flags::VERTEX_COLOR);
    // and a mesh with colours in the same material, still drawn plain: once flagged, the bin draws colours
    let mesh = world.scene.host.cube_streams(
        &mut world.scene.device,
        mesh_vertex_layout::POSITION_NORMAL_UV,
        mesh_streams::COLOR,
    );
    let log_rows = world.scene.host.capacities.log_rows;
    let (column, row) = (Mesh::cluster_model.index(), gbuffer_host::common::row(mesh));
    let groups = gbuffer_host::common::all_groups();
    let model = world.model as u32;
    gbuffer_host::common::write(&mut world.scene.host.core, Mesh::DESC.id, column, row, model, groups, log_rows);
    let batch = world.scene.host.batch(mesh, material);
    let drawable = world.scene.host.drawable(batch, kinds_host::cube_at([1.0, 0.0, 3.0], 1.0));
    world.drawable = gbuffer_host::common::row(drawable);
    world.flags(drawable_flags::VISIBLE);
    world.warm(&mut kinds);
    let before = pipelines(&world);
    assert_eq!(before[0], 0);
    let log = world.next(&mut kinds);
    assert_eq!(early(&kinds).plan().instances(), 1);
    assert_eq!(indirect(&log, GEOMETRY).len(), 2);

    world.begin();
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED);
    world.scene.device.inner.take_log();
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    let log = world.scene.device.inner.take_log();
    assert_eq!(early(&kinds).plan().instances(), 2);
    assert_eq!(pipelines(&world), before, "the bin's new key was made while the mesh was plain");
    for label in [GEOMETRY, COLOUR] {
        assert_eq!(indirect(&log, label).len(), 2, "{label}: the bin, early and late, with no frame missed");
    }
}

/// The world's drawable gone, in the frame begun.
fn gone(world: &mut World) {
    use render_abi::Drawable;
    let log_rows = world.scene.host.capacities.log_rows;
    let (column, group) = (Drawable::flags.index(), gbuffer_host::common::group("FLAGS"));
    gbuffer_host::common::write(&mut world.scene.host.core, Drawable::DESC.id, column, world.drawable, 0u16, group, log_rows);
}

/// A world where no drawable names a cluster model yet, in the frame it began, and whose material has a normal map
/// (without one a mesh's tangents are no part of a bin's key).
fn world_of_no_instance(kinds: &mut BuiltIn) -> World {
    use render_abi::Mesh;
    let mut world = World::new(kinds);
    gone(&mut world); // (the scene's cubes share its mesh)
    let context = &mut world.scene.host.core.gpu.context;
    let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], render_abi::tables::texture_format::RGBA8, 1);
    assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), render_core::Status::Ok);
    world.scene.host.material_texture(world.scene.made.material_handle, 1, map);
    let (log_rows, groups) = (world.scene.host.capacities.log_rows, gbuffer_host::common::all_groups());
    let cubes = gbuffer_host::common::row(world.scene.made.first.1);
    let column = Mesh::cluster_model.index();
    gbuffer_host::common::write(&mut world.scene.host.core, Mesh::DESC.id, column, cubes, 0u32, groups, log_rows);
    world
}

/// A drawable of a mesh of its own with `streams`, naming the world's model and drawn with its material, at `x`: its row.
fn comes(world: &mut World, streams: u16, x: f32) -> usize {
    use render_abi::{tables::mesh_vertex_layout, Mesh};
    let mesh = world.scene.host.cube_streams(&mut world.scene.device, mesh_vertex_layout::POSITION_NORMAL_UV, streams);
    let (log_rows, groups) = (world.scene.host.capacities.log_rows, gbuffer_host::common::all_groups());
    let (column, row) = (Mesh::cluster_model.index(), gbuffer_host::common::row(mesh));
    let model = world.model as u32;
    gbuffer_host::common::write(&mut world.scene.host.core, Mesh::DESC.id, column, row, model, groups, log_rows);
    let batch = world.scene.host.batch(mesh, world.scene.made.material_handle);
    gbuffer_host::common::row(world.scene.host.drawable(batch, kinds_host::cube_at([x, 0.0, 3.0], 1.0)))
}

/// FX37: three meshes of one material that differ in what they carry, all known while they are drawn plain: whichever
/// of them the host flags or takes away in one frame, the bin's key was asked for and it draws in that frame.
#[test]
fn whichever_of_the_meshes_of_a_bin_come_or_go_the_bin_is_drawn_in_that_frame() {
    use render_abi::tables::{mesh_streams, surface_flags};
    let mut kinds = BuiltIn::default();
    let mut world = world_of_no_instance(&mut kinds);
    let material = world.scene.made.material_handle;
    world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES | surface_flags::VERTEX_COLOR);
    let rows = [(0, -1.0), (mesh_streams::COLOR, 0.0), (mesh_streams::TANGENT, 1.0)].map(|(streams, x)| {
        world.drawable = comes(&mut world, streams, x);
        world.flags(drawable_flags::VISIBLE);
        world.drawable
    });
    world.warm(&mut kinds);
    let made = pipelines(&world);
    assert_eq!((made[0], made[2]), (0, 0));
    // every set of the three after every other
    for from in 0..8u32 {
        for to in 1..8u32 {
            for set in [from, to] {
                world.begin();
                for (i, &row) in rows.iter().enumerate() {
                    let clusters = if set & 1 << i != 0 { drawable_flags::CLUSTERED } else { 0 };
                    world.drawable = row;
                    world.flags(drawable_flags::VISIBLE | clusters);
                }
                world.scene.device.inner.take_log();
                assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
            }
            let log = world.scene.device.inner.take_log();
            assert_eq!(early(&kinds).plan().instances(), to.count_ones());
            assert_eq!((indirect(&log, GEOMETRY).len(), pipelines(&world)), (2, made), "{from:03b} to {to:03b}");
        }
    }
}

/// FX37: a mesh without tangents that joins the bin of one with tangents draws with that bin's key. When the mesh with
/// tangents goes, the bin is keyed as the one left makes it, which the core asked for while both were drawn: a mesh on
/// screen all along has a draw in that frame too.
#[test]
fn a_mesh_left_alone_in_its_bin_is_drawn_in_the_frame_the_other_goes() {
    use render_abi::tables::mesh_streams;
    let mut kinds = BuiltIn::default();
    let mut world = world_of_no_instance(&mut kinds);
    // the first mesh there: with tangents, plain until the core has settled, then flagged
    let first = comes(&mut world, mesh_streams::TANGENT, 1.0);
    let shown = |world: &mut World, kinds: &mut BuiltIn, row: usize| {
        for flags in [drawable_flags::VISIBLE, drawable_flags::VISIBLE | drawable_flags::CLUSTERED] {
            world.drawable = row;
            world.flags(flags);
            world.warm(kinds);
            assert_eq!(pipelines(world)[0], 0, "the host flags it once nothing is pending");
            world.begin();
        }
    };
    shown(&mut world, &mut kinds, first);
    // the second, without: likewise
    let left = comes(&mut world, 0, 0.0);
    shown(&mut world, &mut kinds, left);
    world.scene.device.inner.take_log();
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    let log = world.scene.device.inner.take_log();
    assert_eq!(early(&kinds).plan().instances(), 2);
    assert_eq!(indirect(&log, GEOMETRY).len(), 2, "both, in one bin");
    let before = pipelines(&world);

    world.begin();
    world.drawable = first;
    gone(&mut world);
    world.scene.device.inner.take_log();
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    let log = world.scene.device.inner.take_log();
    assert_eq!(early(&kinds).plan().instances(), 1);
    let drawn = [GEOMETRY, COLOUR].map(|label| indirect(&log, label).len());
    assert_eq!((drawn, pipelines(&world)), ([2, 2], before), "the mesh left, in the frame the other goes");
}

/// The world's model given `surfaces` surfaces, each of a material of its own that casts nothing, opaque but for the
/// last, which is drawn from both sides (a key no other has). In the frame begun.
fn many_surfaces(world: &mut World, kinds: &mut BuiltIn, surfaces: usize) {
    use gbuffer_host::common;
    use render_abi::tables::{material_flags, material_surface, surface_flags};
    use render_abi::{Batch, ClusterModel, Drawable};
    use render_core::passes::kinds::Kinds;
    let capacities = &mut world.scene.host.capacities;
    capacities.materials += surfaces as u32 + 8;
    capacities.drawables = capacities.drawables.max(surfaces as u32 / 8 + 8);
    capacities.log_rows += 16 * surfaces as u32;
    capacities.ranges += 2 * surfaces as u32;
    assert!(kinds.reserve(&world.scene.host.capacities));
    world.begin();
    let mut first = 0;
    for surface in 0..surfaces {
        let sides = if surface + 1 == surfaces { material_flags::DOUBLE_SIDED } else { 0 };
        let material = world.scene.host.material(material_surface::OPAQUE, sides);
        world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES);
        if surface == 0 {
            first = material;
        } else {
            assert_eq!(common::row(material), common::row(first) + surface, "a multi-material's rows follow");
        }
    }
    let (all, log_rows) = (common::all_groups(), world.scene.host.capacities.log_rows);
    let core = &mut world.scene.host.core;
    let batch: [u32; 8] = common::read(core, Drawable::DESC.id, Drawable::level_batch.index(), world.drawable);
    let batch = batch[0] as usize;
    common::write(core, Batch::DESC.id, Batch::material.index(), batch, first, all, log_rows);
    common::write(core, Batch::DESC.id, Batch::material_count.index(), batch, surfaces as u16, all, log_rows);
    let table = ClusterModel::DESC.id;
    common::write(core, table, ClusterModel::surfaces.index(), world.model, surfaces as u16, all, log_rows);
}

/// FX37: a frame knew a bin to come of 1,024 materials and windings at most and dropped the rest unsaid, so a mesh of
/// one past them was flagged for a pipeline nobody had asked for. Every one is asked for.
#[test]
fn a_bin_to_come_is_asked_for_however_many_others_there_are() {
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    world.flags(drawable_flags::VISIBLE);
    world.warm(&mut kinds);
    let surfaces = 1100;
    many_surfaces(&mut world, &mut kinds, surfaces);
    world.warm(&mut kinds);
    let before = pipelines(&world);
    assert_eq!((before[0], before[2]), (0, 0), "nothing pending: the host flags the drawable");

    world.begin();
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED);
    world.hand(&mut kinds);
    world.scene.device.inner.take_log();
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    let log = world.scene.device.inner.take_log();
    assert_eq!(early(&kinds).plan().bins().len(), surfaces);
    assert_eq!(pipelines(&world), before, "the last surface's key, too, was made while the mesh was plain");
    assert_eq!(indirect(&log, GEOMETRY).len(), 2 * surfaces, "every bin, early and late");
    assert_eq!(gbuffer_host::errors(&mut world.scene.host.core.frame.results).len(), 0);
}

/// FX37: the surfaces past the bins a frame has are drawn by nothing, and nobody said so.
#[test]
fn surfaces_past_the_bins_a_frame_has_are_said_once_with_their_count() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    many_surfaces(&mut world, &mut kinds, plan::BINS_A_FRAME as usize + 6);
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok, "{:?}", world.scene.host.core.graph.error());
    for _ in 0..4 {
        world.frame(&mut kinds);
        let plan = early(&kinds).plan();
        assert_eq!((plan.bins().len(), plan.surfaces_without_bin), (plan::BINS_A_FRAME as usize, 6));
    }
    let said: Vec<(u8, u16, u32, u32)> = gbuffer_host::errors(&mut world.scene.host.core.frame.results)
        .iter()
        .map(|error| (error.severity, error.code, error.text_id, error.arg))
        .collect();
    assert_eq!(said, [(1, render_core::Status::MemoryRefused as u16, 0x636c_0012, 6)]);
}

/// FX37: a row whose mesh names a model another renderer draws by, and that is drawn plain for good itself (a member of
/// an `LODGroup`, a lightmapped batch's, a renderer's that refuses decals, a static block's or an HLOD proxy's), has no
/// bin to come.
#[test]
fn a_row_that_is_never_drawn_by_its_clusters_has_no_pipeline_of_a_bin_asked_for() {
    use gbuffer_host::common;
    use render_abi::tables::{batch_flags, material_flags, material_surface, surface_flags};
    use render_abi::{Batch, Drawable};
    #[derive(Clone, Copy, PartialEq, Debug)]
    enum Of {
        Nothing,
        Group,
        Lightmap,
        RefusesDecals,
        Block,
    }
    /// The pipelines the geometry pass, the colour pass and the cascades have made once nothing is pending, of a world
    /// with a hidden row `of` in a material no other row has (drawn from both sides: keys of its own).
    fn made(of: Of) -> [usize; 3] {
        let mut kinds = BuiltIn::default();
        let mut world = World::bare(&mut kinds);
        world.flags(PLAIN);
        let host = &mut world.scene.host;
        let material = host.material(material_surface::OPAQUE, material_flags::CASTS | material_flags::DOUBLE_SIDED);
        host.material_surface_flags(material, surface_flags::CORE_COMPOSES);
        let batch = host.batch(world.scene.made.first.1, material);
        world.drawable = common::row(host.drawable(batch, kinds_host::cube_at([1.0, 0.0, 3.0], 1.0)));
        let (row, log_rows, table) = (world.drawable, host.capacities.log_rows, Drawable::DESC.id);
        let core = &mut host.core;
        match of {
            Of::Nothing => {}
            Of::Group => common::write(core, table, Drawable::lod_group.index(), row, 1u32, common::group("MESH"), log_rows),
            Of::Block => common::write(core, table, Drawable::block.index(), row, 1u32, common::group("IDENTITY"), log_rows),
            Of::Lightmap | Of::RefusesDecals => {
                let bit = if of == Of::Lightmap { batch_flags::LIGHTMAP } else { batch_flags::REFUSES_DECALS };
                let flags = batch_flags::LIVE | bit;
                let batch = common::row(batch);
                common::write(core, Batch::DESC.id, Batch::flags.index(), batch, flags, common::all_groups(), log_rows);
            }
        }
        world.flags(PLAIN & !drawable_flags::VISIBLE);
        world.warm(&mut kinds);
        assert_eq!(pipelines(&world)[0], 0);
        let log = world.scene.device.inner.log();
        ["gbuffer/all/scene", "colour/all/scene", "shadows/solid/cascades"].map(|label| {
            log.made_of(render_null::MadeKind::Pipeline)
                .filter(|made| made.label == label)
                .count()
        })
    }
    // the cubes' own, plain and by clusters; and the hidden row's bin in each pass
    assert_eq!(made(Of::Nothing), [3, 3, 3]);
    // K12: a lightmapped renderer is drawn by its clusters, so its bin is asked for as another's
    assert_eq!(made(Of::Lightmap), [3, 3, 3]);
    for of in [Of::Group, Of::RefusesDecals, Of::Block] {
        assert_eq!(made(of), [2, 2, 2], "{of:?}");
    }
}

#[test]
fn a_mesh_no_view_draws_through_clusters_has_no_pipeline_of_a_bin_asked_for() {
    /// The pipelines the geometry pass, the colour pass and the cascades have made once nothing is pending, in a
    /// world whose cluster mesh is drawn plain, with a cluster view or without.
    fn made(clusters: bool, flags: u16) -> [usize; 3] {
        let mut kinds = BuiltIn::default();
        let mut world = World::bare(&mut kinds);
        world.flags(flags);
        if !clusters {
            // (the frame `bare` left begun has the flag written already)
            world.clusters = false;
            world.begin();
        }
        world.warm(&mut kinds);
        assert_eq!(pipelines(&world)[0], 0);
        let log = world.scene.device.inner.log();
        ["gbuffer/all/scene", "colour/all/scene", "shadows/solid/cascades"].map(|label| {
            log.made_of(render_null::MadeKind::Pipeline)
                .filter(|made| made.label == label)
                .count()
        })
    }
    // the cubes' own, which the mesh is drawn with while it is plain; and with a cluster view the bin's beside each
    assert_eq!(made(false, PLAIN), [1, 1, 1], "no cluster view: no pipeline of a bin");
    assert_eq!(made(true, PLAIN), [2, 2, 2]);
    // FX36: nor for a row that is not shown
    assert_eq!(made(false, PLAIN & !drawable_flags::VISIBLE), [1, 1, 1]);
    assert_eq!(made(false, CASTER & !drawable_flags::VISIBLE), [1, 1, 1]);
}

// FX36: a row that is not shown yet (a renderer disabled, pooled, spawned hidden). Its bins are asked for while it is
// hidden, flagged or not, as a component's pipelines are made when it is registered, seen or not.
#[test]
fn a_hidden_row_s_bins_are_asked_for_so_its_first_shown_frame_by_clusters_asks_for_none() {
    use render_abi::tables::{material_flags, material_surface, surface_flags};
    for flagged in [0, drawable_flags::CLUSTERED] {
        let mut kinds = BuiltIn::default();
        let mut world = World::bare(&mut kinds);
        world.flags(PLAIN);
        // hidden from its first frame, in a material no other row has (drawn from both sides: keys of its own in
        // the geometry pass, the colour pass and the cascades)
        let material = world
            .scene
            .host
            .material(material_surface::OPAQUE, material_flags::CASTS | material_flags::DOUBLE_SIDED);
        world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES);
        let (_, mesh, _) = world.scene.made.first;
        let batch = world.scene.host.batch(mesh, material);
        let drawable = world.scene.host.drawable(batch, kinds_host::cube_at([1.0, 0.0, 3.0], 1.0));
        world.drawable = gbuffer_host::common::row(drawable);
        let hidden = drawable_flags::OCCLUDABLE | drawable_flags::CAST_SHADOW | flagged;
        world.flags(hidden);
        world.warm(&mut kinds);
        let [pending, _, failed] = pipelines(&world);
        assert_eq!((pending, failed), (0, 0));
        let log = world.next(&mut kinds);
        assert!(indirect(&log, GEOMETRY).is_empty(), "nothing of a hidden row is drawn");
        assert_eq!(early(&kinds).plan().instances(), 0);
        // the pipelines of the passes a bin is drawn in
        let made = |world: &World| {
            let log = world.scene.device.inner.log();
            ["gbuffer/all/scene", "colour/all/scene", "shadows/solid/cascades"].map(|label| {
                log.made_of(render_null::MadeKind::Pipeline)
                    .filter(|made| made.label == label)
                    .count()
            })
        };
        let hidden = made(&world);

        // shown, and flagged as the host flags it: a draw whose pipeline is not made is not in the log
        let [geometry, colour, cascades] = first_clustered(&mut world, &mut kinds);
        assert_eq!([geometry, colour], [2, 2], "flagged {flagged}: the bin and its late bin, in its first shown frame");
        assert!(cascades > 0, "and its casters in the cascades");
        for _ in 0..clusters_frame_host::WARM {
            world.frame(&mut kinds);
        }
        // (what its plain mesh casts into a local light's map with is asked for at its first draw, as any mesh's)
        assert_eq!(made(&world), hidden, "flagged {flagged}: its bins' pipelines were made while it was hidden");
    }
}

// FX35, K57's end: a kernel the device refused. The core has nothing left to make (so a host that waits for that
// alone would flag its meshes), says which kernel in words, and says that a pipeline of the early kernels' key range
// failed, which is what the host reads to keep its meshes plain (`frame/clusterRows.ts`).
#[test]
fn a_kernel_the_device_refused_is_named_and_said_failed_in_the_early_kernels_key_range_and_never_runs() {
    use render_abi::PipelineDone;
    use render_core::pipeline::{keys, DONE_FAILED};
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    world.flags(PLAIN);
    // the cut's pipeline is asked for without its layouts: it fails at a poll of a later frame
    world.scene.device.bare_kernels = Some("clustersCut/");
    world.warm(&mut kinds);
    let [pending, _, failed] = pipelines(&world);
    assert_eq!((pending, failed), (0, 1), "nothing is left to make: the kernel is not waited for");

    let done: Vec<PipelineDone> = results_of(&mut world, PipelineDone::OPCODE)
        .iter()
        .map(|bytes| PipelineDone::decode(bytes).unwrap())
        .filter(|done| done.status == DONE_FAILED)
        .collect();
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(keys::range_name(keys::range_of(done[0].key_hash)), Some("clustersEarly"));
    let results = &mut world.scene.host.core.frame.results;
    let said: Vec<&str> = gbuffer_host::errors(results)
        .iter()
        .map(|error| results.refused(error.text_id).unwrap_or("(no words)"))
        .collect();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].starts_with("the pipeline clustersCut/kernel/cut was not made: "), "{said:?}");

    // a drawable flagged all the same has its bins' indirect draws, of records no cut ever writes (the kernel never
    // runs): the hole the host keeps its meshes plain to avoid
    first_clustered(&mut world, &mut kinds);
    for _ in 0..clusters_frame_host::WARM {
        let log = world.next(&mut kinds);
        assert!(computes(&log, CUT_LABEL).is_empty());
    }
    assert_eq!(pipelines(&world)[2], 1, "and it is not asked for again");
}

#[test]
fn a_device_lost_and_restored_culls_and_draws_the_same() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let before = world.next(&mut kinds);

    world.scene.restore();
    // the host hands its pages again: with none in there is no pool, and no draw that would read one (K22)
    world.frame(&mut kinds);
    assert!(store_of(&mut kinds).pool().is_none());
    for page in 0..PAGES.len() {
        store_of(&mut kinds).page(world.model, page, &page_bytes(page)).expect("the page");
    }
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

// Task D8b″: the bytes' route. A model's records and its pages go in through the store (what the boundary's
// `cluster_records` and `cluster_page` call) and the frame writes them where the kernels and the draws read.

/// Whether a bind group of `draw` binds `buffer`.
fn binds(world: &World, draw: &DrawRecord, buffer: BufferId) -> bool {
    draw.bind_groups.iter().any(|&group| {
        world
            .scene
            .device
            .inner
            .bind_group(group)
            .is_some_and(|entries| {
                entries.iter().any(|entry| {
                    matches!(entry.resource, BindingResource::Buffer { buffer: bound, .. } if bound == buffer)
                })
            })
    })
}

/// The buffer a write of exactly `bytes` went to.
fn holder(writes: &[(BufferId, u64, Vec<u8>)], bytes: &[u8]) -> Option<(BufferId, u64)> {
    writes
        .iter()
        .find(|(_, _, written)| written == bytes)
        .map(|(id, offset, _)| (*id, *offset))
}

#[test]
fn the_records_and_pages_handed_in_are_written_where_the_kernels_and_the_draws_read() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    // every write since the model was handed in
    let writes = world.scene.device.take_writes();
    let log = world.next(&mut kinds);
    let (walk, cut) = (computes(&log, WALK_LABEL)[0], computes(&log, CUT_LABEL)[0]);
    let store = store_of(&mut kinds);
    assert_eq!((store.models(), store.pages_in()), (1, 2));

    // each table whole, in the buffer its kernels bind
    for (table, buffer) in [
        (TABLE_NODES, bound(&world, walk, 2)),
        (TABLE_GROUPS, bound(&world, walk, 3)),
        (TABLE_CLUSTERS, bound(&world, cut, 2)),
    ] {
        assert_eq!(written(&writes, buffer), store.words(table), "table {table}");
    }

    // both pages in one pool of the first size, each where its clusters say their vertex block and index bytes are
    let clusters = store.words(TABLE_CLUSTERS);
    let word = |cluster: usize, at: usize| clusters[cluster * CLUSTER_WORDS + at];
    // page 0 is group 2 (cluster 4); page 1 is groups 0 and 1 (clusters 0 to 3)
    let at = [word(4, CLUSTER_VERTEX) - within(4)[0], word(0, CLUSTER_VERTEX) - within(0)[0]];
    assert_eq!(word(3, CLUSTER_VERTEX), at[1] + within(3)[0]);
    assert_eq!(word(4, CLUSTER_INDEX), at[0] * 4 + within(4)[1]);
    assert_eq!(word(2, CLUSTER_INDEX), at[1] * 4 + within(2)[1]);
    let (pool, _) = holder(&writes, &page_bytes(0)).expect("page 0 was written");
    for page in 0..PAGES.len() {
        assert_eq!(
            holder(&writes, &page_bytes(page)),
            Some((pool, u64::from(at[page]) * 4)),
            "page {page}"
        );
    }
    let size = world.scene.device.inner.buffer(pool).expect("the pool").size;
    assert_eq!(size, POOL_BYTES_FIRST);
    // the bins' draws pull their vertices from it, in the geometry pass and in the colour pass
    for label in [GEOMETRY, COLOUR] {
        let draws = indirect(&log, label);
        assert!(binds(&world, draws[0], pool), "{label}");
        assert!(binds(&world, draws[0], bound(&world, cut, 2)), "{label}: the clusters' records");
    }
    // a steady frame writes none of it again
    let again = world.scene.device.take_writes();
    assert!(again.iter().all(|(id, ..)| *id != pool && *id != bound(&world, cut, 2)));
}

#[test]
fn a_model_row_whose_data_is_not_the_store_s_token_is_hidden_and_counted() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);

    // a row's `data` left over from records the store has since forgotten
    world.data(world.token + 7);
    let log = world.next(&mut kinds);
    let writes = world.scene.device.take_writes();
    let walk = computes(&log, WALK_LABEL)[0];
    let instances = written(&writes, bound(&world, walk, 1));
    assert_ne!(instances[INSTANCE_FLAGS] & INSTANCE_HIDDEN, 0, "the walk skips it");
    assert_eq!(instances[INSTANCE_ROOT], NONE, "no model record: no root to walk from");

    world.data(world.token);
    let log = world.next(&mut kinds);
    let writes = world.scene.device.take_writes();
    let walk = computes(&log, WALK_LABEL)[0];
    let instances = written(&writes, bound(&world, walk, 1));
    assert_eq!(instances[INSTANCE_FLAGS] & INSTANCE_HIDDEN, 0);
}

#[test]
fn a_page_past_the_pool_s_size_grows_it_with_one_copy_and_no_page_handed_again() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let before = world.scene.device.take_writes();
    let (old, _) = holder(&before, &page_bytes(0)).expect("page 0 was written");

    // the finest page again, now as large as the whole pool: it fits only in a pool twice the size
    let large = vec![9u8; POOL_BYTES_FIRST as usize];
    store_of(&mut kinds)
        .page(world.model, 1, &large)
        .expect("the pool grows");
    let log = world.next(&mut kinds);
    let writes = world.scene.device.take_writes();
    // (the frame's other copy is the pyramid's, kept for the next frame's early cull)
    assert_eq!(log.buffer_copies.len(), 2, "the old pool into the new, and the pyramid kept");
    let copy = &log.buffer_copies[0];
    assert_eq!((copy.copy.source, copy.copy.size), (old, POOL_BYTES_FIRST));
    let new = copy.copy.destination;
    assert_eq!(
        world.scene.device.inner.buffer(new).expect("the new pool").size,
        POOL_BYTES_FIRST * 2
    );
    assert_eq!((copy.passes, copy.computes), (0, 0), "before every pass of the frame");
    // the large page is written to the new pool, from where the page it replaces was (a range the copy covers: the
    // kind records the copy before it writes); page 0 is not written again
    assert_eq!(holder(&writes, &large), Some((new, clusters_host::PAGE_BYTES as u64)));
    assert_eq!(holder(&writes, &page_bytes(0)), None);
    let store = store_of(&mut kinds);
    assert_eq!((store.pages_in(), store.pools_lost()), (2, 0));
    // the draws read the new pool from this frame on, and the next frame copies nothing
    assert!(binds(&world, indirect(&log, GEOMETRY)[0], new));
    let log = world.next(&mut kinds);
    assert!(log
        .buffer_copies
        .iter()
        .all(|record| record.copy.source != new && record.copy.destination != new));
    assert_eq!(log.buffer_copies.len(), 1, "the pyramid's alone");
    assert!(binds(&world, indirect(&log, GEOMETRY)[0], new));
    assert_eq!(store_of(&mut kinds).pools_lost(), 0);
}

/// Finding K22, over the frames: a pool every page left is not declared, and the pages handed after are written to
/// one of their own size, with no copy from the old one and none of them found lost.
#[test]
fn a_pool_every_page_left_is_made_anew_for_the_pages_after() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let large = vec![9u8; POOL_BYTES_FIRST as usize];
    store_of(&mut kinds).page(world.model, 1, &large).expect("the pool grows");
    world.frame(&mut kinds);
    assert_eq!(store_of(&mut kinds).pool().expect("a pool").bytes, POOL_BYTES_FIRST * 2);

    // at once, as the host hands them after a device is replaced; then with frames that have no page between
    for between in [0, 3] {
        store_of(&mut kinds).evict(world.model, 0);
        store_of(&mut kinds).evict(world.model, 1);
        assert!(store_of(&mut kinds).pool().is_none());
        for _ in 0..between {
            assert!(indirect(&world.next(&mut kinds), GEOMETRY).is_empty(), "no page: nothing to pull");
        }
        for page in 0..PAGES.len() {
            store_of(&mut kinds).page(world.model, page, &page_bytes(page)).expect("the page");
        }
        let log = world.next(&mut kinds);
        let writes = world.scene.device.take_writes();
        assert_eq!(log.buffer_copies.len(), 1, "the pyramid's alone");
        let (pool, _) = holder(&writes, &page_bytes(0)).expect("page 0");
        assert_eq!(world.scene.device.inner.buffer(pool).expect("the pool").size, POOL_BYTES_FIRST);
        assert!(binds(&world, indirect(&log, GEOMETRY)[0], pool));
        world.frame(&mut kinds);
        let store = store_of(&mut kinds);
        assert_eq!((store.pages_in(), store.pools_lost()), (2, 0));
    }
}

#[test]
fn a_device_replaced_loses_the_pages_which_are_counted_and_handed_again() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    world.scene.device.take_writes();

    world.scene.restore();
    world.frame(&mut kinds);
    let store = store_of(&mut kinds);
    assert_eq!(store.pools_lost(), 1);
    assert_eq!(store.pages_in(), 0, "the pool's bytes went with the device");
    // no group is resident, so the walk queues no cluster; the records are on the new device whole
    let groups = store.words(TABLE_GROUPS).to_vec();
    assert!(groups.chunks_exact(GROUP_WORDS).all(|group| group[GROUP_FLAGS] & GROUP_RESIDENT == 0));
    let writes = world.scene.device.take_writes();
    assert!(holder(&writes, &le(&groups)).is_some(), "the groups, whole, on the new device");
    assert_eq!(holder(&writes, &page_bytes(0)), None);

    // the host hands its pages again: they are written to the new device's pool
    for page in 0..PAGES.len() {
        store_of(&mut kinds)
            .page(world.model, page, &page_bytes(page))
            .expect("the page");
    }
    world.frame(&mut kinds);
    let writes = world.scene.device.take_writes();
    let (pool, _) = holder(&writes, &page_bytes(0)).expect("page 0 on the new device");
    assert!(world.scene.device.inner.buffer(pool).is_some());
    let store = store_of(&mut kinds);
    assert_eq!((store.pages_in(), store.pools_lost()), (2, 1));
}

#[test]
fn records_handed_in_before_any_instance_is_seen_wait_in_the_store_s_own_pass() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    // hidden from the first frame: no cull is declared, and the store's buffers are written all the same
    world.flags(drawable_flags::CLUSTERED);
    world.warm(&mut kinds);
    let writes = world.scene.device.take_writes();
    let log = world.next(&mut kinds);
    assert!(computes(&log, WALK_LABEL).is_empty());
    let (pool, _) = holder(&writes, &page_bytes(0)).expect("page 0 was written");

    // shown: the cull's kernels bind the buffers written then, and nothing is written again
    world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED);
    world.scene.device.take_writes();
    for _ in 0..clusters_frame_host::WARM {
        world.frame(&mut kinds);
    }
    let shown = world.scene.device.take_writes();
    let log = world.next(&mut kinds);
    assert_eq!(holder(&shown, &page_bytes(0)), None);
    let store = store_of(&mut kinds);
    assert_eq!(store.pools_lost(), 0);
    let groups = le(store.words(TABLE_GROUPS));
    let (held, _) = holder(&writes, &groups).expect("the groups were written");
    assert_eq!(bound(&world, computes(&log, WALK_LABEL)[0], 3), held);
    assert!(binds(&world, indirect(&log, GEOMETRY)[0], pool));
}

#[test]
fn a_bin_s_draws_are_given_its_material_s_geometry_flags_a_word_a_bin_in_both_phases() {
    use render_abi::Material;
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let flags_of = |world: &mut World, kinds: &mut BuiltIn| -> (BufferId, Vec<u32>, DrawLog) {
        let log = world.next(kinds);
        let writes = world.scene.device.take_writes();
        // the draw list: the bins' kernel writes it, and its header's second plane is the frame's
        let list = bound(world, computes(&log, BIN_LABEL)[0], 7);
        let early = written_at(&writes, list, u64::from(LIST_FLAGS) * 4);
        let late = written_at(&writes, list, u64::from(LIST_FLAGS + 1) * 4);
        (list, [early, late].concat(), log)
    };
    // one view of one bin: the frame's bin 0 is its early bin, bin 1 its late one; the fixture's material has no
    // geometry flag
    let (list, flags, log) = flags_of(&mut world, &mut kinds);
    assert_eq!(flags, [0, 0]);
    // the bins' draws read the list the flags are in, in the geometry pass and in the colour pass
    for label in [GEOMETRY, COLOUR] {
        for draw in indirect(&log, label) {
            assert!(binds(&world, draw, list), "{label}");
        }
    }

    // the material receives decals and is a planar receiver (`Material.geometry_flags`' bits 0 and 1, what a mesh
    // draw's instance carries in `tags.x`): the word of each of its bins says so from the next frame
    let material = gbuffer_host::common::row(world.scene.made.material_handle);
    let log_rows = world.scene.host.capacities.log_rows;
    world.begin();
    gbuffer_host::common::write(
        &mut world.scene.host.core,
        Material::DESC.id,
        Material::geometry_flags.index(),
        material,
        3u8,
        gbuffer_host::common::all_groups(),
        log_rows,
    );
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    let (_, flags, _) = flags_of(&mut world, &mut kinds);
    assert_eq!(flags, [3, 3], "the early bin's and the late bin's");
}

/// Found by FX12 while reproducing K11: no host sets `drawable_flags::MIRRORED` (the declaration says so: the core
/// derives it from the matrix), and the cluster plan read that bit, so an instance whose matrix mirrors was binned and
/// drawn as one that does not: its front faces culled. Whether an instance mirrors is its matrix's to say, as for a
/// mesh's range (`passes/cascades.rs`' `mirrors`).
#[test]
fn an_instance_whose_matrix_mirrors_is_binned_and_drawn_mirrored_whatever_its_flags_say() {
    use render_abi::Drawable;
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let look = |world: &mut World, kinds: &mut BuiltIn| {
        let log = world.next(kinds);
        let writes = world.scene.device.take_writes();
        let instances = written(&writes, bound(world, computes(&log, WALK_LABEL)[0], 1));
        let mirrored = instances[INSTANCE_FLAGS] & INSTANCE_MIRRORED != 0;
        let bins: Vec<bool> = early(kinds).plan().bins().iter().map(|bin| bin.mirrored).collect();
        let pipelines: Vec<_> = indirect(&log, GEOMETRY).iter().map(|draw| draw.pipeline).collect();
        (mirrored, bins, pipelines)
    };
    let (mirrored, bins, plain) = look(&mut world, &mut kinds);
    assert!(!mirrored);
    assert_eq!(bins, [false]);
    assert_eq!(plain.len(), 2, "the early bin's draw and the late bin's");

    // the instance's X axis turned round: a negative determinant, and no flag written
    let mut matrix = [0.0f32; 16];
    (matrix[0], matrix[5], matrix[10], matrix[15]) = (-1.0, 1.0, 1.0, 1.0);
    matrix[12..15].copy_from_slice(&clusters_frame_host::AT);
    let log_rows = world.scene.host.capacities.log_rows;
    world.begin();
    gbuffer_host::common::write(
        &mut world.scene.host.core,
        Drawable::DESC.id,
        Drawable::world.index(),
        world.drawable,
        matrix,
        gbuffer_host::common::group("TRANSFORM"),
        log_rows,
    );
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    // (the frames a new pipeline takes on the null device)
    world.warm(&mut kinds);
    let (mirrored, bins, drawn) = look(&mut world, &mut kinds);
    assert!(mirrored, "the instance's record says it mirrors");
    assert_eq!(bins, [true], "its bin is the mirrored one of its material");
    assert_eq!(drawn.len(), 2);
    assert!(drawn.iter().all(|pipeline| !plain.contains(pipeline)), "drawn with the other winding's pipeline");
}

#[test]
fn a_view_s_error_threshold_is_the_one_the_host_set_from_the_frame_it_is_set() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    // the threshold of the view's two blocks: the walk's uniform (early) and the late walk's
    let thresholds = |world: &mut World, kinds: &mut BuiltIn| -> [f32; 2] {
        let log = world.next(kinds);
        let writes = world.scene.device.take_writes();
        [WALK_LABEL, LATE_WALK_LABEL].map(|label| {
            let views = bound(world, computes(&log, label)[0], 0);
            f32::from_bits(written(&writes, views)[VIEW_PIXEL_ERROR])
        })
    };
    // a host that said nothing: an error under a pixel is not seen
    assert_eq!(thresholds(&mut world, &mut kinds), [plan::PIXEL_ERROR; 2]);
    assert_eq!(plan::PIXEL_ERROR, 1.0);
    // the Low tier's 2 pixels over a LOD bias of 0.5: 4 pixels, in the next frame's blocks, both phases
    assert_eq!(render_core::clusters::set_pixel_error_of(&mut kinds, 4.0), 4.0);
    assert_eq!(thresholds(&mut world, &mut kinds), [4.0; 2]);
    // a finer threshold than a pixel is kept as given (the kernels compare, they do not round)
    assert_eq!(render_core::clusters::set_pixel_error_of(&mut kinds, 0.25), 0.25);
    assert_eq!(thresholds(&mut world, &mut kinds), [0.25; 2]);
    // what is not a threshold changes nothing and answers the one in effect; one outside the bounds is brought in
    for not in [0.0, -1.0, f32::NAN, f32::INFINITY] {
        assert_eq!(render_core::clusters::set_pixel_error_of(&mut kinds, not), 0.25);
    }
    assert_eq!(
        render_core::clusters::set_pixel_error_of(&mut kinds, 1.0e-6),
        plan::PIXEL_ERROR_LEAST
    );
    assert_eq!(
        render_core::clusters::set_pixel_error_of(&mut kinds, 1.0e6),
        plan::PIXEL_ERROR_MOST
    );
    assert_eq!(thresholds(&mut world, &mut kinds), [plan::PIXEL_ERROR_MOST; 2]);
}

#[test]
fn a_bin_of_a_hashed_cutout_is_drawn_hashed_as_a_mesh_of_the_material_is() {
    use render_abi::tables::{material_surface, surface_flags};
    use render_abi::Material;
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let hashed = |world: &World, log: &DrawLog| -> Vec<bool> {
        let bins = indirect(log, GEOMETRY);
        assert!(!bins.is_empty());
        bins.iter()
            .map(|draw| {
                // what a cluster hashes is its kind's to say (`KindVertex.rest`: the pulled vertex, which no pose
                // moves), never the bound zero vertex
                let text = world.scene.device.module_text(draw.pipeline);
                assert!(!text.contains("out.hashed_position = in.position;"));
                assert!(text.contains("kind.rest = pulled.position;"));
                text.contains("out.hashed_position = kind.rest;")
            })
            .collect()
    };
    let log = world.next(&mut kinds);
    assert!(hashed(&world, &log).iter().all(|&is| !is), "an opaque material's bin");
    // the material becomes a cutout tested against a hashed threshold (`surface_flags::HASHED_ALPHA`)
    let material = world.scene.made.material_handle;
    let row = gbuffer_host::common::row(material);
    let log_rows = world.scene.host.capacities.log_rows;
    world.begin();
    gbuffer_host::common::write(
        &mut world.scene.host.core,
        Material::DESC.id,
        Material::surface.index(),
        row,
        material_surface::CUTOUT,
        gbuffer_host::common::all_groups(),
        log_rows,
    );
    world.scene.host.material_surface_flags(material, surface_flags::CORE_COMPOSES | surface_flags::HASHED_ALPHA);
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    for _ in 0..clusters_frame_host::WARM {
        world.frame(&mut kinds);
    }
    let log = world.next(&mut kinds);
    assert!(hashed(&world, &log).iter().all(|&is| is), "the bin's module has no hashed threshold");
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
}

/// Finding K13: the mesh's colours multiply the base colour where the material says so (`surface_flags::VERTEX_COLOR`),
/// in a bin as in a mesh's draw. A bin is a material's, whatever its instances' meshes: it is coloured once one of
/// them has colours, in the mesh's layout or in a stream, and the ones that have none pull white.
#[test]
fn a_bin_draws_the_colours_of_its_meshes_where_the_material_reads_them() {
    use render_abi::tables::{mesh_streams, mesh_vertex_layout, surface_flags};
    use render_abi::Mesh;
    let of_uv = mesh_vertex_layout::POSITION_NORMAL_UV;
    for (reads, layout, streams, coloured) in [
        (true, of_uv, mesh_streams::COLOR, true),
        (true, mesh_vertex_layout::POSITION_NORMAL_UV_COLOR, 0, true),
        (true, of_uv, 0, false),
        (false, of_uv, mesh_streams::COLOR, false),
    ] {
        let mut kinds = BuiltIn::default();
        let mut world = World::new(&mut kinds);
        let material = world.scene.made.material_handle;
        let flags = surface_flags::CORE_COMPOSES | if reads { surface_flags::VERTEX_COLOR } else { 0 };
        world.scene.host.material_surface_flags(material, flags);
        // a second instance in the first one's bin, of a mesh of its own
        let mesh = world.scene.host.cube_streams(&mut world.scene.device, layout, streams);
        let log_rows = world.scene.host.capacities.log_rows;
        let (column, row) = (Mesh::cluster_model.index(), gbuffer_host::common::row(mesh));
        let groups = gbuffer_host::common::all_groups();
        let model = world.model as u32;
        gbuffer_host::common::write(&mut world.scene.host.core, Mesh::DESC.id, column, row, model, groups, log_rows);
        let batch = world.scene.host.batch(mesh, material);
        let drawable = world.scene.host.drawable(batch, kinds_host::cube_at([1.0, 0.0, 3.0], 1.0));
        world.drawable = gbuffer_host::common::row(drawable);
        world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED);
        world.warm(&mut kinds);
        let log = world.next(&mut kinds);
        assert_eq!(early(&kinds).plan().instances(), 2);
        for label in [GEOMETRY, COLOUR] {
            let draws = indirect(&log, label);
            assert_eq!(draws.len(), 2, "{label}: one bin, early and late");
            for draw in draws {
                let text = world.scene.device.module_text(draw.pipeline);
                let what = format!("{label}: read {reads}, layout {layout:#x}, streams {streams:#x}");
                assert_eq!(text.contains("(*in).colour = pulled.colour;"), coloured, "{what}");
                assert_eq!(text.contains("@location(7) colour: vec4f"), coloured, "{what}");
                // every corner is the one zero vertex, wherever a bin's draw starts (R126): the buffer does not grow
                // with the bins, whose bytes would pass a device's `maxBufferSize` (finding K26)
                let strides = &world.scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides;
                assert_eq!(strides[0], 0, "{what}");
                let corners = world.scene.device.inner.buffer(draw.vertex_buffers[0]).expect("the corners");
                assert_eq!(corners.size, 48, "{what}: one vertex of the widest layout");
            }
        }
    }
}

/// The review's K18: a bin one of whose instances is of a mesh with tangents is drawn with the `TANGENT` variant, as
/// a mesh's range of that mesh is, from the pages' stored tangents (the pull hands them over; an instance of a mesh
/// that has none pulls 0, and is shaded in the derivatives' frame a fragment). A bin binds no tangent stream: the
/// module declares no tangent input and the draw's one vertex buffer is the zero vertex.
#[test]
fn a_bin_of_a_mesh_with_tangents_reads_a_normal_map_in_the_meshs_own_frame() {
    use render_abi::tables::{mesh_streams, mesh_vertex_layout, texture_format};
    use render_abi::Mesh;
    for (streams, tangents) in [(mesh_streams::TANGENT, true), (0, false)] {
        let mut kinds = BuiltIn::default();
        let mut world = World::new(&mut kinds);
        let material = world.scene.made.material_handle;
        let context = &mut world.scene.host.core.gpu.context;
        let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
        assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), render_core::Status::Ok);
        world.scene.host.material_texture(material, 1, map);
        // a second instance in the first one's bin, of a mesh of its own (the first one's has no tangents)
        let layout = mesh_vertex_layout::POSITION_NORMAL_UV;
        let mesh = world.scene.host.cube_streams(&mut world.scene.device, layout, streams);
        let log_rows = world.scene.host.capacities.log_rows;
        let (column, row) = (Mesh::cluster_model.index(), gbuffer_host::common::row(mesh));
        let groups = gbuffer_host::common::all_groups();
        let model = world.model as u32;
        gbuffer_host::common::write(&mut world.scene.host.core, Mesh::DESC.id, column, row, model, groups, log_rows);
        let batch = world.scene.host.batch(mesh, material);
        let drawable = world.scene.host.drawable(batch, kinds_host::cube_at([1.0, 0.0, 3.0], 1.0));
        world.drawable = gbuffer_host::common::row(drawable);
        world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED);
        world.warm(&mut kinds);
        let log = world.next(&mut kinds);
        assert_eq!(early(&kinds).plan().instances(), 2);
        assert!(early(&kinds).plan().bins().iter().any(|bin| bin.tangents) == tangents);
        for label in [GEOMETRY, COLOUR] {
            let draws = indirect(&log, label);
            assert_eq!(draws.len(), 2, "{label}: one bin, early and late");
            for draw in draws {
                let text = world.scene.device.module_text(draw.pipeline);
                let what = format!("{label}: streams {streams:#x}");
                assert!(text.contains("normal_texture"), "{what}: the material's normal map is read");
                assert!(text.contains("kind.tangent = pulled.tangent;"), "{what}");
                assert_eq!(text.contains("out.tangent = world_tangent(instance.world, kind.tangent);"), tangents, "{what}");
                assert_eq!(text.contains("normal = perturb_normal_mesh(in.normal, in.tangent"), tangents, "{what}");
                // and where the vertex has none, the frame of the screen's derivatives, as without the variant
                assert!(text.contains("normal = perturb_normal(normal, normal_texel"), "{what}");
                assert_eq!(text.contains("if (dot(in.tangent.xyz, in.tangent.xyz) == 0.0) {"), tangents, "{what}");
                assert!(!text.contains("@location(4) tangent"), "{what}: a bin binds no tangent stream");
                let strides = &world.scene.device.inner.pipeline(draw.pipeline).unwrap().vertex_strides;
                assert_eq!(strides[..], [0], "{what}: the one zero vertex");
            }
        }
        assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
    }
}

/// The readbacks of `buffer` from byte `at` asked for in `log`.
fn readbacks(log: &DrawLog, buffer: BufferId, at: u64) -> Vec<render_null::ReadbackRecord> {
    log.readbacks
        .iter()
        .filter(|asked| asked.desc.source == buffer && asked.desc.offset == at)
        .copied()
        .collect()
}

#[test]
fn the_marks_are_read_back_after_the_frame_s_last_cut_and_reach_the_store() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let log = world.next(&mut kinds);

    // the buffer both cuts mark in: its marks read back whole (three groups: a word of each mark) once the late
    // cut is in, from where they start in what the cuts count
    let (early_cut, late_cut) = (computes(&log, CUT_LABEL)[0], computes(&log, LATE_CUT_LABEL)[0]);
    let marks = bound(&world, early_cut, 7);
    assert_eq!(bound(&world, late_cut, 7), marks);
    let marks_at = (COUNTED_MARKS * 4) as u64;
    let asked = readbacks(&log, marks, marks_at);
    assert_eq!(asked.len(), 1, "one request a frame");
    assert_eq!((asked[0].desc.offset, asked[0].desc.size), (marks_at, 8));
    // the counters are the same buffer's first words, read back after each phase's cut
    let counters = readbacks(&log, marks, 0);
    assert!(!counters.is_empty() && counters.len() <= 2, "{counters:?}");
    assert!(counters
        .iter()
        .all(|asked| asked.desc.size == (plan::VIEWS_MOST * COUNTERS_WORDS * 4) as u64));
    let late_cut_at = log
        .computes
        .iter()
        .position(|pass| pass.label == LATE_CUT_LABEL)
        .expect("the late cut");
    assert!(asked[0].computes > late_cut_at, "after the late cut: {asked:?}");
    assert_eq!(asked[0].passes, log.passes.len() - 2, "before the tonemap and the present: {asked:?}");
    let frame = asked[0].desc.frame;

    // the frame after asks for its own; the answers come while two at most are on their way, and none is refused
    let next = readbacks(&world.next(&mut kinds), marks, marks_at);
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].desc.frame, frame + 1);
    for _ in 0..4 {
        world.frame(&mut kinds);
    }
    let kind = early(&kinds);
    assert_eq!((kind.marks_dropped, kind.marks_refused), (0, 0));
    // the store has taken the marks of a frame that is not older than the readback takes (no kernel runs on this
    // device: nothing is marked)
    let (counted, of) = store_of(&mut kinds).marked();
    assert_eq!(counted, [0, 0]);
    assert!(of > frame && of <= frame + 5, "marks of frame {of}, asked from {frame} on");
    assert_eq!([world.page_frames(0), world.page_frames(1)], [[0, 0]; 2]);
}

/// The clusters' `Counters` records on the results ring, oldest first.
fn cluster_counters(world: &mut World) -> Vec<Counters> {
    let mut out = Vec::new();
    for bytes in results_of(world, Counters::OPCODE) {
        let record = Counters::decode(&bytes).unwrap();
        if record.kind == counters_kind::CLUSTERS {
            out.push(record);
        }
    }
    out
}

/// The bytes of each record of `wanted`'s kind on the results ring, oldest first.
fn results_of(world: &mut World, wanted: u16) -> Vec<Vec<u8>> {
    let at = render_core::results::results_ptr(&mut world.scene.host.core.frame.results);
    assert!(!at.is_null());
    // SAFETY: a ring starts with its header record, and its data is `capacity` bytes, `RING_DATA` after it.
    let (header, data) = unsafe {
        let header = RingHeader::decode(std::slice::from_raw_parts(at, RingHeader::STRIDE as usize)).unwrap();
        let from = at.add(render_core::results::RING_DATA as usize);
        (header, std::slice::from_raw_parts(from, header.capacity as usize))
    };
    let (mut tail, mut out) = (header.tail as usize, Vec::new());
    while tail != header.head as usize {
        let end = data.len() - tail < 4;
        let opcode = if end { 0 } else { u16::from_le_bytes([data[tail], data[tail + 1]]) };
        if opcode == 0 {
            tail = 0; // the rest of the ring is skipped: the next record is at its start
            continue;
        }
        let kind = render_abi::FAMILY.records.iter().find(|r| r.opcode == opcode).unwrap();
        if opcode == wanted {
            out.push(data[tail..tail + kind.stride as usize].to_vec());
        }
        tail = (tail + kind.stride as usize) % data.len();
    }
    out
}

#[test]
fn what_the_views_counters_say_is_drawn_reaches_the_host_as_a_counters_record() {
    // K-c: `Graphics.frameStats.clusters` and the two beside it read these records' first three values
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let log = world.next(&mut kinds);
    let counted = bound(&world, computes(&log, LATE_CUT_LABEL)[0], 7);
    // no kernel runs on this device: what the cuts would have counted of the first two views, in the buffer they
    // count in
    let mut words = [0u32; 2 * COUNTERS_WORDS];
    for (view, [instances, clusters, triangles]) in [[2, 30, 400], [1, 5, 70]].into_iter().enumerate() {
        let at = view * COUNTERS_WORDS;
        words[at + COUNTER_VISIBLE_INSTANCES] = instances;
        words[at + COUNTER_VISIBLE_CLUSTERS] = clusters;
        words[at + COUNTER_TRIANGLES] = triangles;
        words[at + COUNTER_TESTED_CLUSTERS] = 9_999;
    }
    world.scene.device.kernels_wrote = Some((counted, le(&words)));
    let mut said = Vec::new();
    for _ in 0..6 {
        world.frame(&mut kinds);
        said.extend(cluster_counters(&mut world));
    }
    let of_them = said.iter().find(|record| record.values[0] != 0).expect("the counts read back");
    assert_eq!(of_them.values, [3, 35, 470, 0, 0, 0, 0, 0]);
    let now = world.scene.host.core.frame.settings.frame;
    assert!(of_them.frame < now && of_them.frame + 6 >= now, "of frame {}, read by {now}", of_them.frame);
}

/// The buffer the cuts of `world` count in, once it is warm.
fn counted_in(world: &mut World, kinds: &mut BuiltIn) -> BufferId {
    let log = world.next(kinds);
    bound(world, computes(&log, LATE_CUT_LABEL)[0], 7)
}

/// What [`counting_frame`]'s kernels count in frame `frame`: numbers no other frame's are.
fn counts_of(frame: u32) -> [u32; 8] {
    [frame, 1_000 + frame, 100_000 + frame, 0, 0, 0, 0, 0]
}

/// One frame whose kernels count [`counts_of`] it in `counted`: its number, and the clusters' records it published
/// (the ring is read whole after each frame, as the host reads it).
fn counting_frame(world: &mut World, kinds: &mut BuiltIn, counted: BufferId) -> (u32, Vec<Counters>) {
    world.begin();
    let frame = world.scene.host.core.frame.settings.frame;
    let mut words = [0u32; COUNTERS_WORDS];
    let [instances, clusters, triangles, ..] = counts_of(frame);
    words[COUNTER_VISIBLE_INSTANCES] = instances;
    words[COUNTER_VISIBLE_CLUSTERS] = clusters;
    words[COUNTER_TRIANGLES] = triangles;
    world.scene.device.kernels_wrote = Some((counted, le(&words)));
    assert_eq!(world.end(kinds), render_core::Status::Ok);
    (frame, take_cluster_counters(world))
}

/// One frame no kernel counts in: as [`counting_frame`].
fn quiet_frame(world: &mut World, kinds: &mut BuiltIn) -> (u32, Vec<Counters>) {
    world.frame(kinds);
    (world.scene.host.core.frame.settings.frame, take_cluster_counters(world))
}

/// [`cluster_counters`], and every record of the ring read.
fn take_cluster_counters(world: &mut World) -> Vec<Counters> {
    let records = cluster_counters(world);
    render_core::results::results_ack(&mut world.scene.host.core.frame.results, u32::MAX);
    records
}

#[test]
fn a_counters_record_is_of_the_frame_it_names_at_every_readback_latency_and_none_is_said_unheard() {
    for latency in [Some(1), Some(2), Some(3), Some(6), None] {
        let mut kinds = BuiltIn::default();
        let mut world = World::new(&mut kinds);
        world.warm(&mut kinds);
        let counted = counted_in(&mut world, &mut kinds);
        // what was asked at the device's first latency is heard before the frames below
        world.scene.device.inner.set_readback_latency(latency);
        for _ in 0..12 {
            counting_frame(&mut world, &mut kinds, counted);
        }
        let mut said = Vec::new();
        for _ in 0..24 {
            let (now, records) = counting_frame(&mut world, &mut kinds, counted);
            assert!(records.len() <= 1, "at {latency:?}: {records:?} in frame {now}");
            for record in records {
                assert_eq!(record.values, counts_of(record.frame), "at {latency:?}: another frame's counts");
                let late = latency.expect("a device that never answers was heard");
                assert_eq!(now - record.frame, late, "at {latency:?}: the newest answer");
                assert_eq!(late_words(&kinds), record.values[..3], "at {latency:?}: the last answer heard");
                said.push(record.frame);
            }
        }
        assert!(said.is_sorted_by(|before, after| before < after), "at {latency:?}: {said:?}");
        // two answers are on their way at most: a device `n` frames late is asked in two frames of `n`
        let least = latency.map_or(0, |late| (24 * 2 / late.max(2) as usize) - 2);
        assert!(said.len() >= least, "at {latency:?}: {said:?}");
    }
}

/// The three counts the late kind holds of the first view.
fn late_words(kinds: &BuiltIn) -> [u32; 3] {
    let words = late(kinds).counters(0).words;
    [COUNTER_VISIBLE_INSTANCES, COUNTER_VISIBLE_CLUSTERS, COUNTER_TRIANGLES].map(|word| words[word])
}

#[test]
fn clusters_that_stop_drawing_are_said_as_zeros_once_and_no_older_answer_after() {
    // the host keeps the last record's counts until the next: `FrameStats` says 0 where clusters don't draw
    type Turn = fn(&mut World);
    let turns: [(&str, Turn, Turn); 3] = [
        (
            "hidden",
            |world| world.flags(drawable_flags::CLUSTERED),
            |world| world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED),
        ),
        ("no pass draws clusters", |world| world.clusters = false, |world| world.clusters = true),
        ("the model gone", |world| world.data(0), |world| world.data(world.token)),
    ];
    for latency in [1, 2, 4] {
        // stopped for less time than the answers on their way take, and for longer than a device keeps one
        for idle in [1, 2, 12] {
            for (name, stop, start) in turns {
                let what = format!("{name}, at {latency}, for {idle}");
                let mut kinds = BuiltIn::default();
                let mut world = World::new(&mut kinds);
                world.warm(&mut kinds);
                let counted = counted_in(&mut world, &mut kinds);
                world.scene.device.inner.set_readback_latency(Some(latency));
                for _ in 0..12 {
                    counting_frame(&mut world, &mut kinds, counted);
                }

                stop(&mut world);
                // no kernel runs from here, and the buffer they count in is given back after a while
                world.scene.device.kernels_wrote = None;
                let (stopped, records) = quiet_frame(&mut world, &mut kinds);
                let last = records.last().unwrap_or_else(|| panic!("{what}: nothing said"));
                assert_eq!((last.frame, last.values), (stopped, [0; 8]), "{what}");
                assert_eq!(records.len(), 1, "{what}: {records:?}");
                for _ in 1..idle {
                    let (_, records) = quiet_frame(&mut world, &mut kinds);
                    assert_eq!(records, [], "{what}: said once");
                }

                // drawn again: the counts of the frames after, and never one of before the stop (the first frame's
                // are zeros here: it shows which buffer the kernels count in now)
                start(&mut world);
                let counted = counted_in(&mut world, &mut kinds);
                let first = world.scene.host.core.frame.settings.frame;
                let mut said = take_cluster_counters(&mut world);
                for _ in 0..16 {
                    said.extend(counting_frame(&mut world, &mut kinds, counted).1);
                }
                assert!(said.len() > 2, "{what}: {said:?}");
                for record in said {
                    assert!(record.frame > stopped, "{what}: frame {} after {stopped}", record.frame);
                    let counts = if record.frame == first { [0; 8] } else { counts_of(record.frame) };
                    assert_eq!(record.values, counts, "{what}");
                }
            }
        }
    }
}

#[test]
fn a_world_that_never_drew_a_cluster_publishes_no_counters_record() {
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    world.warm(&mut kinds);
    assert_eq!(cluster_counters(&mut world), []);
}

#[test]
fn what_the_marks_say_of_a_page_is_written_in_its_row_by_the_next_frame() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    assert_eq!([world.page_frames(0), world.page_frames(1)], [[0, 0]; 2]);
    // what a device's cuts would have marked with the fine page out: the coarse group (2) drawn, the group that
    // refines its cluster (0) wanted. Handed to the store as the readback's answer is
    let marks: Vec<u8> = le(&[1 << 0, 1 << 2]);
    let counted = store_of(&mut kinds).marks(1000, |room| {
        room.copy_from_slice(&marks);
        Some(marks.len())
    });
    assert_eq!(counted, Some([1, 1]));
    assert_eq!([world.page_frames(0), world.page_frames(1)], [[0, 0]; 2], "not before a frame");
    world.frame(&mut kinds);
    assert_eq!(world.page_frames(0), [0, 1000], "the coarse page: drawn");
    assert_eq!(world.page_frames(1), [1000, 0], "the fine page: wanted");
    // the frames after keep them: marks with nothing of a page leave its frames
    for _ in 0..4 {
        world.frame(&mut kinds);
    }
    assert_eq!([world.page_frames(0), world.page_frames(1)], [[0, 1000], [1000, 0]]);
}

#[test]
fn marks_asked_for_before_a_model_s_records_changed_are_dropped_and_counted() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let before = store_of(&mut kinds).marked().1;
    assert_eq!(early(&kinds).marks_dropped, 0);
    // the records handed again: every group is the model's anew, and the marks on their way are of the old ones
    world.begin();
    world.hand(&mut kinds);
    assert_eq!(world.end(&mut kinds), render_core::Status::Ok);
    for _ in 0..6 {
        world.frame(&mut kinds);
    }
    let dropped = early(&kinds).marks_dropped;
    assert!((1..=2).contains(&dropped), "the requests on their way then: {dropped}");
    // and the marks asked for since are taken
    let after = store_of(&mut kinds).marked().1;
    assert!(after > before + 2, "marks of frame {after}, of {before} before");
}

/// Words as the bytes a buffer holds.
fn le(words: &[u32]) -> Vec<u8> {
    words.iter().flat_map(|word| word.to_le_bytes()).collect()
}
