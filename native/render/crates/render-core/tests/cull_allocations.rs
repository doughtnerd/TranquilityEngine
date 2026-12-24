//! `plan` allocates nothing (class A0) with rows and views for the cull to work on: `tests/plan_allocates_nothing.rs`
//! counts over an empty frame, this file over frames that compute bounds from the log, bounds of a mesh written
//! later, a frame read whole, and the cull of several views. The cull's scratch is grown by `frame_begin`.
//!
//! One test in the file, so no other test's allocations are in the count.

mod cull_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use cull_host::{host_of, vectors};
use render_core::{frame_flags, Status};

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

#[test]
fn plan_allocates_nothing_with_rows_and_views_to_cull() {
    let vectors = vectors(19, 3001, 40, 5, 200.0);
    // the first frame_begin reserved the tables and the cull's scratch; every row is in the log
    let (mut host, handles, meshes) = host_of(&vectors);
    let mut culled = 0;
    assert_eq!(
        allocations(|| {
            host.plan();
            culled = host.core.frame.cull.live;
        }),
        0,
        "plan allocated on the frame that wrote every row"
    );
    assert_eq!(culled, 3001, "the cull had its rows to work on");
    assert_eq!(host.core.frame.cull.views, 5);
    assert_eq!(host.core.frame.cull.bounds_written, 2 * 3001);

    // a steady frame: some rows moved, a mesh written (the rows that draw it are found through the scratch)
    host.begin(5);
    for (i, &handle) in handles.iter().enumerate().step_by(7) {
        host.set_world(handle, vectors.worlds[(i + 1) % handles.len()]);
    }
    host.set_local(meshes[3], cull_host::cube(2.0));
    assert_eq!(
        allocations(|| {
            host.plan();
        }),
        0,
        "plan allocated on a frame with moved rows and a written mesh"
    );
    assert!(host.core.frame.cull.bounds_beyond_log);

    // a frame read whole, and the frame_begin of a frame at the same capacities
    assert_eq!(
        allocations(|| {
            assert_eq!(host.begin_with(5, frame_flags::FULL_RESYNC), Status::Ok);
            host.plan();
        }),
        0,
        "a frame read whole allocated"
    );
    assert_eq!(host.core.frame.cull.bounds_written, 3001);
}
