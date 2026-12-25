//! Tests of the frame's own contract. A stage's task writes its own test file; it does not edit this one.
//!
//! `plan` is class A0 (`api-and-models.md` section 5.1): it allocates nothing, because `frame_begin` reserved
//! everything it works in. This test binary counts the allocations its own thread makes, with its own global
//! allocator, around the calls a host makes, for a frame with no rows. A stage's own test file counts the same
//! way over the rows it gives the stage to work on.
//!
//! One test in the file, so no other test's allocations are in the count.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::{frame, Capacities, Core, FrameSettings, Status};

thread_local! {
    /// Allocations and reallocations made by this thread.
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    // `try_with`: a thread that is ending has no cell, and must still be able to free
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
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

/// The allocations this thread makes while `body` runs.
fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

fn clock() -> u64 {
    0
}

#[test]
fn plan_allocates_nothing_and_a_frame_at_the_same_capacities_does_not_either() {
    let mut core = Core::new(&[], clock).unwrap();
    let capacities = Capacities {
        drawables: 4096,
        batches: 256,
        meshes: 128,
        submeshes: 256,
        materials: 64,
        views: 4,
        passes: 16,
        cascades: 4,
        vis_slots: 4096,
        instances: 16384,
        ranges: 1024,
        casters: 8192,
        arena_bytes: 256 * 1024,
        log_rows: 4096,
        ..Capacities::default()
    };
    let settings = FrameSettings {
        frame: 1,
        ..FrameSettings::default()
    };

    // the first frame reserves: the counter sees it, which shows the counter counts
    let first = allocations(|| {
        assert_eq!(
            frame::frame_begin(&mut core, &capacities, &settings),
            Status::Ok
        );
    });
    assert!(
        first > 0,
        "frame_begin reserved the arena without allocating"
    );

    assert_eq!(
        allocations(|| {
            frame::plan(&mut core);
        }),
        0,
        "plan allocated"
    );

    // a second frame at the same capacities grows nothing, and its plan allocates nothing
    let second = FrameSettings {
        frame: 2,
        ..settings
    };
    assert_eq!(
        allocations(|| {
            frame::frame_begin(&mut core, &capacities, &second);
            frame::plan(&mut core);
        }),
        0,
        "a steady frame allocated"
    );
}
