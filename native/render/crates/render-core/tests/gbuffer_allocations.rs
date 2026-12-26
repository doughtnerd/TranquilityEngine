//! The geometry pass allocates nothing in a steady frame (task C7b): `execute_frame` of a frame that draws two views
//! of three batches, its pipelines ready, one material with a whole base texture and one naming a texture not whole
//! yet (each material row's textures asked of the texture table and its group found in the cache every frame), touches
//! no heap of the core's. The test binary counts its own thread's
//! allocations with its own global allocator, as `graph_allocations.rs` does, leaving out what happens inside the
//! device (`gbuffer_host::Watched` marks its calls: the null device's log allocates for each pass and draw it records,
//! which a GPU device does not). The counts are the test thread's own, so the file's tests run side by side; the
//! second draws more material rows, each with a group of its own, than the bind-group cache's default slots.

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{at_x, Host, ViewRow, Watched, IN_DEVICE};
use render_abi::tables::{material_flags, material_surface};
use render_abi::Status;
use render_core::gpu::texture_format;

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
fn a_steady_frame_of_the_geometry_pass_allocates_nothing() {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![
        ViewRow::camera([0.0, 0.0, 0.5, 1.0]),
        ViewRow::camera([0.5, 0.0, 0.5, 1.0]),
    ];
    host.begin();
    let mesh = host.cube(&mut device);
    let kinds = [
        (material_surface::OPAQUE, 0),
        (material_surface::CUTOUT, 0),
        (material_surface::OPAQUE, material_flags::DOUBLE_SIDED),
    ];
    // a texture the first material binds (its own group, from the context's cache) and the second names before it
    // is whole (the fallback)
    let whole = host.core.gpu.context.texture_alloc(
        Some(&mut device),
        [4, 4, 1],
        texture_format::RGBA8_SRGB,
        1,
    );
    let bytes = [200u8; 64];
    assert_eq!(
        host.core
            .gpu
            .context
            .texture_write(&mut device, whole, 0, &bytes),
        Status::Ok
    );
    let waiting =
        host.core
            .gpu
            .context
            .texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8, 2);
    for (at, (surface, flags)) in kinds.into_iter().enumerate() {
        let material = host.material(surface, flags);
        match at {
            0 => host.material_texture(material, 0, whole),
            1 => host.material_texture(material, 1, waiting),
            _ => {}
        }
        let batch = host.batch(mesh, material);
        for i in 0..3 {
            host.drawable(batch, at_x(2.0 * (3 * at + i) as f32 - 9.0));
        }
    }
    host.plan();
    host.execute(&mut device);
    for _ in 0..4 {
        host.frame(&mut device);
    }
    device.take();
    device.inner.take_log();

    host.begin();
    host.plan();
    let counted = allocations(|| host.execute(&mut device));
    let seen = device.take();
    let draws: usize = seen
        .iter()
        .map(|pass| {
            pass.views()
                .iter()
                .map(|view| view.draws.len())
                .sum::<usize>()
        })
        .sum();
    assert_eq!(draws, 6, "three batches in each of two views");
    // the textured material's group, and one the two others share (every texture the fallback)
    let mut groups: Vec<_> = device
        .inner
        .log()
        .passes
        .iter()
        .filter(|pass| pass.label == gbuffer_host::PASS_LABEL)
        .flat_map(|pass| pass.draws.iter().map(|draw| draw.bind_groups[1]))
        .collect();
    groups.sort_by_key(|group| group.0);
    groups.dedup();
    assert_eq!(groups.len(), 2, "{groups:?}");
    assert_eq!(counted, 0, "allocations in a steady frame");
}

/// Material rows past the bind-group cache's 128 default slots, each with a texture of its own (so a group of its
/// own): the frame that first draws them finds room for every group reserved from `capacities.materials`.
const MANY: usize = 140;

#[test]
fn a_frame_that_draws_more_material_groups_than_the_default_slots_allocates_nothing() {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.capacities.materials = MANY as u32 + 8;
    host.capacities.batches = MANY as u32 + 8;
    host.capacities.drawables = MANY as u32 + 8;
    host.capacities.submeshes = MANY as u32 + 8;
    host.capacities.instances = 2 * MANY as u32;
    host.capacities.ranges = 2 * MANY as u32;
    host.views = vec![ViewRow::camera([0.0, 0.0, 1.0, 1.0])];
    host.begin();
    let mesh = host.cube(&mut device);
    let textured = |host: &mut Host, device: &mut Watched| {
        let texture = host.core.gpu.context.texture_alloc(
            Some(device),
            [4, 4, 1],
            texture_format::RGBA8_SRGB,
            1,
        );
        assert_eq!(
            host.core
                .gpu
                .context
                .texture_write(device, texture, 0, &[200u8; 64]),
            Status::Ok
        );
        let material = host.material(material_surface::OPAQUE, 0);
        host.material_texture(material, 0, texture);
        material
    };
    // one textured material settles its pipelines (the untextured and the textured variant, both ready)
    let first = textured(&mut host, &mut device);
    let batch = host.batch(mesh, first);
    host.drawable(batch, at_x(0.0));
    host.plan();
    host.execute(&mut device);
    for _ in 0..4 {
        host.frame(&mut device);
    }
    // then the many, each with its own texture, first drawn in the counted frame
    host.begin();
    for at in 0..MANY {
        let material = textured(&mut host, &mut device);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(at as f32));
    }
    host.plan();
    device.take();
    device.inner.take_log();
    let counted = allocations(|| host.execute(&mut device));
    let mut groups: Vec<_> = device
        .inner
        .log()
        .passes
        .iter()
        .filter(|pass| pass.label == gbuffer_host::PASS_LABEL)
        .flat_map(|pass| pass.draws.iter().map(|draw| draw.bind_groups[1]))
        .collect();
    groups.sort_by_key(|group| group.0);
    groups.dedup();
    assert_eq!(groups.len(), MANY + 1, "a group a row");
    assert_eq!(counted, 0, "allocations in the frame");
}
