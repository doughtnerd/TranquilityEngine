//! The geometry pass allocates nothing in a steady frame (task C7b): `execute_frame` of a frame that draws two views
//! of three batches, its pipelines ready, touches no heap of the core's. The test binary counts its own thread's
//! allocations with its own global allocator, as `graph_allocations.rs` does, leaving out what happens inside the
//! device (`gbuffer_host::Watched` marks its calls: the null device's log allocates for each pass and draw it records,
//! which a GPU device does not). One test in the file.

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{at_x, Host, ViewRow, Watched, IN_DEVICE};
use render_abi::tables::{material_flags, material_surface};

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
    for (at, (surface, flags)) in kinds.into_iter().enumerate() {
        let material = host.material(surface, flags);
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
    assert_eq!(counted, 0, "allocations in a steady frame");
}
