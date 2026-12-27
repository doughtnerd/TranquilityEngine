//! A steady frame with clusters allocates nothing (task D8b′): the frame's records built from the rows, the
//! uploads, the three culls, the pyramid, the bins' draws in the geometry and the colour pass, and the counters'
//! readback asked, answered and taken. Counted on the thread, outside the null device (`gbuffer_host::IN_DEVICE`).

mod clusters_frame_host;
mod clusters_host;
mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use clusters_frame_host::World;
use gbuffer_host::IN_DEVICE;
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
