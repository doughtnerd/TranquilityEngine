//! A steady frame of the GPU instance cull allocates nothing (task F25): the frame's plan and its execution, with a
//! batch the GPU culls claimed for the view (its region, its items, its records and its draws written into what
//! `reserve` made), the uploads, the kernel's two dispatches, the read-back of its counters and its indirect draws,
//! touch no heap of the core's. Sampled: one frame after the scene is warm, one of a frame of two regions whose
//! draws each bind their own (task F25b: the groups are the context's cache's, and the frame makes none), and one
//! of a frame whose range has no room (left whole to the mesh kinds, counted).
//!
//! Counted as `kinds_allocations.rs` counts: the test thread's allocations outside the device
//! (`gbuffer_host::Watched` marks its calls; the null device's log allocates for each pass and draw it records,
//! which a GPU device does not).

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{common, BATCH, IN_DEVICE, MATERIAL};
use kinds_host::{cube_at, Scene, COLOUR, GEOMETRY};
use render_abi::tables::{batch_flags, frame_flags, material_flags, material_surface};
use render_abi::{Batch, Capacities, Material};
use render_core::instance_cull::LABEL;
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::Status;
use render_device::BindingResource;
use render_null::MadeKind;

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

/// The scene with a batch the GPU culls of `count` cubes, and the kinds with `capacities`' room.
fn world(count: usize, capacities: impl FnOnce(Capacities) -> Capacities) -> (Scene, BuiltIn) {
    let mut scene = Scene::new();
    let batch = scene.host.batch(scene.made.first.1, scene.made.material_handle);
    let flags = batch_flags::LIVE | batch_flags::THIN | batch_flags::GPU_CULLED;
    let log_rows = scene.host.capacities.log_rows;
    common::write(&mut scene.host.core, BATCH, Batch::flags.index(), common::row(batch), flags, 1, log_rows);
    for i in 0..count {
        scene.host.drawable(batch, cube_at([i as f32 * 1.5 - 3.0, 0.0, 4.0], 1.0));
    }
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&capacities(scene.host.capacities)));
    scene.end(&mut kinds);
    (scene, kinds)
}

/// Warms the scene with frames the GPU culls, then counts the allocations of one more: its plan and its execution.
fn steady(scene: &mut Scene, kinds: &mut BuiltIn) -> u64 {
    let frame = |scene: &mut Scene, kinds: &mut BuiltIn| {
        scene.begin();
        scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
        let mut status = Status::NotReady;
        let counted = allocations(|| {
            scene.host.plan();
            status = scene.execute(kinds);
        });
        assert_eq!(status, Status::Ok);
        counted
    };
    // (every pipeline of the scene's shadow maps is made by then: one is made a frame)
    for _ in 0..32 {
        frame(scene, kinds);
    }
    scene.device.inner.take_log();
    frame(scene, kinds)
}

#[test]
fn a_steady_frame_of_the_gpu_instance_cull_allocates_nothing() {
    let (mut scene, mut kinds) = world(5, |capacities| capacities);
    let counted = steady(&mut scene, &mut kinds);
    // the counted frame is what the test says it covers: the kernel's two dispatches, its counters read back, the
    // batch drawn indirect in both scene passes
    let log = scene.device.inner.log();
    let kernel = log.computes.iter().find(|compute| compute.label == LABEL).expect("the kernel ran");
    assert_eq!(kernel.dispatches.len(), 2);
    assert!(!log.readbacks.is_empty());
    for label in [GEOMETRY, COLOUR] {
        let indirect = log
            .passes
            .iter()
            .filter(|pass| pass.label == label)
            .flat_map(|pass| pass.draws.iter())
            .filter(|draw| draw.indirect.is_some())
            .count();
        assert_eq!(indirect, 1, "{label}");
    }
    assert_eq!(counted, 0);
}

#[test]
fn a_steady_frame_whose_draws_bind_a_region_each_allocates_nothing() {
    // (task F25b) the batch's cube in two halves whose materials differ in the geometry flags: two regions of the
    // records kept, the second 16 records in, and a draw of each in both scene passes, each with the group of its
    // region from the context's cache
    let mut scene = Scene::new();
    let materials = [
        scene.host.material(material_surface::OPAQUE, material_flags::CASTS),
        scene.host.material(material_surface::OPAQUE, material_flags::CASTS),
    ];
    let log_rows = scene.host.capacities.log_rows;
    let column = Material::geometry_flags.index();
    common::write(&mut scene.host.core, MATERIAL, column, common::row(materials[1]), 1u8, 1, log_rows);
    let batch = scene.host.two_slot_batch(scene.made.first.1, materials);
    let flags = batch_flags::LIVE | batch_flags::THIN | batch_flags::GPU_CULLED;
    common::write(&mut scene.host.core, BATCH, Batch::flags.index(), common::row(batch), flags, 1, log_rows);
    for i in 0..3 {
        scene.host.drawable(batch, cube_at([i as f32 * 1.5 - 3.0, 0.0, 4.0], 1.0));
    }
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    let counted = steady(&mut scene, &mut kinds);
    let log = scene.device.inner.log();
    assert!(log.computes.iter().any(|compute| compute.label == LABEL), "the kernel ran");
    for label in [GEOMETRY, COLOUR] {
        let regions: Vec<(u64, u64)> = log
            .passes
            .iter()
            .filter(|pass| pass.label == label)
            .flat_map(|pass| pass.draws.iter())
            .filter(|draw| draw.indirect.is_some())
            .map(|draw| {
                let entries = scene.device.inner.bind_group(draw.bind_groups[2]).expect("the instances' group");
                entries
                    .iter()
                    .find_map(|entry| match entry.resource {
                        BindingResource::Buffer { offset, size, .. } if entry.binding == 0 => Some((offset, size)),
                        _ => None,
                    })
                    .expect("the instance records")
            })
            .collect();
        assert_eq!(regions, [(0, 3 * 144), (16 * 144, 3 * 144)], "{label}");
    }
    // the groups were in the cache: the frame made none
    assert_eq!(log.made_of(MadeKind::BindGroup).count(), 0);
    assert_eq!(counted, 0);
}

#[test]
fn a_steady_frame_whose_culled_range_has_no_room_allocates_nothing() {
    let (mut scene, mut kinds) = world(5, |capacities| Capacities { instances: 4, ..capacities });
    let counted = steady(&mut scene, &mut kinds);
    assert_eq!(scene.device.inner.log().indirect_draw_count(), 0);
    assert_eq!(counted, 0);
}
