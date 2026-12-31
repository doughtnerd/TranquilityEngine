//! A steady frame with clusters allocates nothing (task D8b′): the frame's records built from the rows, the
//! uploads, the three culls, the pyramid, the bins' draws in the geometry and the colour pass, and the counters'
//! readback asked, answered and taken. Counted on the thread, outside the null device (`gbuffer_host::IN_DEVICE`).

mod clusters_frame_host;
mod clusters_host;
mod clusters_shadow_host;
mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use clusters_frame_host::World;
use clusters_shadow_host::{casting, computes, draws, early, move_instance, SHADOW_WALK};
use gbuffer_host::IN_DEVICE;
use kinds_host::{POINT, SPOT};
use render_core::passes::kinds::BuiltIn;
use render_core::Status;

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    if !IN_DEVICE.try_with(Cell::get).unwrap_or(true) {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
    }
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

#[test]
fn a_steady_frame_with_clusters_allocates_nothing() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let mut counted = 0;
    for _ in 0..3 {
        world.scene.device.inner.take_log();
        world.begin();
        let mut status = Status::NotReady;
        counted += allocations(|| status = world.end(&mut kinds));
        assert_eq!(status, Status::Ok);
    }
    assert_eq!(counted, 0);
    // and the frames counted did cull and draw
    let log = world.scene.device.inner.log();
    let walks = log
        .computes
        .iter()
        .filter(|pass| pass.label == "clustersWalk/kernel/hierarchy")
        .count();
    assert_eq!(walks, 1);
}

/// A frame with a model row and nothing of it drawn asks for the kernels it does not run (K57), every frame, and
/// allocates nothing for it.
#[test]
fn a_steady_frame_that_asks_for_the_kernels_ahead_allocates_nothing() {
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    world.warm(&mut kinds);
    for _ in 0..3 {
        world.begin();
        let mut status = Status::NotReady;
        assert_eq!(allocations(|| status = world.end(&mut kinds)), 0);
        assert_eq!(status, Status::Ok);
    }
}

/// FX35: a mesh still drawn plain whose bins' pipelines are asked for ahead (a record a bin to come in the cameras'
/// lists and in the cascades' that draw) costs no allocation once they are made.
#[test]
fn a_steady_frame_that_asks_for_a_bin_s_pipelines_ahead_allocates_nothing() {
    use render_abi::drawable_flags;
    let mut kinds = BuiltIn::default();
    let mut world = World::bare(&mut kinds);
    let plain = drawable_flags::VISIBLE | drawable_flags::OCCLUDABLE | drawable_flags::CAST_SHADOW;
    world.flags(plain);
    world.warm(&mut kinds);
    assert_eq!(world.scene.host.core.pipeline.pipelines.stats()[0], 0, "none pending");
    for step in 0..4 {
        world.begin();
        // (it moves, so the cascades are drawn again and ask too)
        if step % 2 == 1 {
            world.flags(plain);
        }
        let mut status = Status::NotReady;
        assert_eq!(allocations(|| status = world.end(&mut kinds)), 0);
        assert_eq!(status, Status::Ok);
    }
    // FX36: nor for a row that is not shown, flagged or not
    for hidden in [plain & !drawable_flags::VISIBLE, (plain & !drawable_flags::VISIBLE) | drawable_flags::CLUSTERED] {
        world.begin();
        world.flags(hidden);
        assert_eq!(world.end(&mut kinds), Status::Ok);
        for _ in 0..3 {
            world.begin();
            let mut status = Status::NotReady;
            assert_eq!(allocations(|| status = world.end(&mut kinds)), 0);
            assert_eq!(status, Status::Ok);
        }
    }
}

/// The frame that says the clusters stopped drawing (register K-c), the frames after it and those that draw them
/// again allocate nothing either.
#[test]
fn clusters_that_stop_and_draw_again_allocate_nothing() {
    use render_abi::drawable_flags;
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    let drawn = drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE;
    let mut run = |flags: u16| {
        // no kernel runs on this device: what one would have counted, so that there are counts to end
        let log = world.scene.device.inner.take_log();
        let cut = log.computes.iter().find(|pass| pass.label == "clustersLateCut/kernel/clusters");
        world.scene.device.kernels_wrote = cut.map(|cut| {
            let group = cut.dispatches[0].bind_groups[0];
            let entries = world.scene.device.inner.bind_group(group).expect("a bind group");
            let counted = entries.iter().find(|entry| entry.binding == 7).expect("the counters");
            let render_device::BindingResource::Buffer { buffer, .. } = counted.resource else {
                panic!("a buffer");
            };
            (buffer, vec![1; 12])
        });
        world.flags(flags);
        world.begin();
        let mut status = Status::NotReady;
        let counted = allocations(|| status = world.end(&mut kinds));
        assert_eq!(status, Status::Ok);
        counted
    };
    // once round for what is made on the way (the graph's rooms)
    let mut counted = 0;
    for turn in 0..2 {
        counted = 0;
        for flags in [[drawn; 6], [drawable_flags::CLUSTERED; 6]].concat() {
            counted += run(flags);
        }
        assert!(turn == 0 || counted == 0, "{counted} in the second round");
    }
    assert_eq!(counted, 0);
}

/// The clusters' shadows (task D8b4): a cluster instance that casts and moves every frame has a shadow view a
/// cascade it is in, every frame: the casters stage's list of who casts by clusters, the shadow views and bins of
/// the plan, their blocks, queues and sizes, the three shadow kernels, the casters' records and indirect draws,
/// and the shadow counters' readback asked, answered and taken.
#[test]
fn a_steady_frame_with_a_moving_cluster_caster_allocates_nothing() {
    use gbuffer_host::common;
    use render_abi::{drawable_flags, Drawable};
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.flags(
        drawable_flags::VISIBLE
            | drawable_flags::CLUSTERED
            | drawable_flags::OCCLUDABLE
            | drawable_flags::CAST_SHADOW,
    );
    let log_rows = world.scene.host.capacities.log_rows;
    let mut step = 0u32;
    let mut moved = |world: &mut World| {
        step += 1;
        let mut at = [0.0f32; 16];
        at[0] = 1.0;
        at[5] = 1.0;
        at[10] = 1.0;
        at[15] = 1.0;
        at[12] = clusters_frame_host::AT[0] + 0.01 * step as f32;
        at[13] = clusters_frame_host::AT[1];
        at[14] = clusters_frame_host::AT[2];
        let (table, column) = (Drawable::DESC.id, Drawable::world.index());
        common::write(&mut world.scene.host.core, table, column, world.drawable, at, common::group("TRANSFORM"), log_rows);
    };
    // the frame begun, and enough more for every pipeline, buffer and room: the instance moving in each
    moved(&mut world);
    assert_eq!(world.end(&mut kinds), Status::Ok, "{:?}", world.scene.host.core.graph.error());
    for _ in 0..clusters_frame_host::WARM {
        world.begin();
        moved(&mut world);
        assert_eq!(world.end(&mut kinds), Status::Ok);
    }
    let mut counted = 0;
    let mut shadow_walks = 0;
    let mut bins = 0;
    for _ in 0..3 {
        world.scene.device.inner.take_log();
        world.begin();
        moved(&mut world);
        let mut status = Status::NotReady;
        counted += allocations(|| status = world.end(&mut kinds));
        assert_eq!(status, Status::Ok);
        // and the frame counted did cull shadow views and draw their bins
        let log = world.scene.device.inner.log();
        shadow_walks += log
            .computes
            .iter()
            .filter(|pass| pass.label == "clustersShadowWalk/kernel/hierarchy")
            .map(|pass| pass.dispatches.len())
            .sum::<usize>();
        bins += log
            .passes
            .iter()
            .filter(|pass| pass.label == "shadows/casters/cascades")
            .flat_map(|pass| pass.draws.iter())
            .filter(|draw| draw.indirect.is_some())
            .count();
    }
    assert_eq!(counted, 0);
    assert!(shadow_walks >= 3 && bins >= 3, "{shadow_walks} shadow views, {bins} bins");
}

#[test]
fn a_frame_that_draws_the_clusters_into_every_kind_of_shadow_map_allocates_nothing() {
    let mut kinds = BuiltIn::default();
    let mut world = casting(&mut kinds);
    world.warm(&mut kinds);
    // the instance moves every frame: its cascades, its spot light's map and its point light's faces are drawn again,
    // each the saved map with the mover over it or the whole, and kept when it stands still again
    let mut frame = |step: u32| {
        world.scene.device.inner.take_log();
        world.begin();
        move_instance(&mut world, step);
        let mut status = Status::NotReady;
        let counted = allocations(|| status = world.end(&mut kinds));
        assert_eq!(status, Status::Ok);
        let log = world.scene.device.inner.take_log();
        let local = early(&kinds).plan().shadows.views().iter().filter(|slot| slot.local()).count();
        let bins = draws(&log, SPOT, true).len().min(draws(&log, POINT, true).len());
        (counted, local.min(computes(&log, SHADOW_WALK).len()), bins)
    };
    for step in 1..=12 {
        frame(step);
    }
    for step in 13..=16 {
        let (counted, local, bins) = frame(step);
        assert_eq!(counted, 0, "step {step}");
        assert!(local > 0 && bins > 0, "step {step}: no local map drew the clusters");
    }
    for _ in 0..4 {
        assert_eq!(frame(16).0, 0, "at rest");
    }
}
