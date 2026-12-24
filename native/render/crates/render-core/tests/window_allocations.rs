//! What the write window allocates (ruling R55; `api-and-models.md` section 5.1): `frame_open` is class A0, so it
//! allocates nothing, and neither do the host's writes before `frame_begin` nor `plan` after it. A `frame_begin` that
//! fits what is reserved allocates nothing either.
//!
//! One test in the file, so no other test's allocations are in the count.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::*;
use render_core::{frame, scene, Capacities, Status};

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
fn frame_open_and_the_writes_before_frame_begin_allocate_nothing() {
    const LOG_ROWS: u32 = 64;
    let mut core = core();
    let capacities = Capacities {
        drawables: 256,
        instances: 1024,
        arena_bytes: 16 * 1024,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    };
    let reserving = allocations(|| assert_eq!(begin(&mut core, &capacities, 1), Status::Ok));
    assert!(
        reserving > 0,
        "frame_begin reserved the tables without allocating"
    );
    let made: Vec<u32> = (0..200)
        .map(|_| scene::try_alloc(&mut core.scene, DRAWABLE))
        .collect();
    for (i, &handle) in made.iter().enumerate() {
        write_world(&mut core, handle, i as f32, LOG_ROWS);
    }
    frame::plan(&mut core);

    for number in 2..5 {
        let window = allocations(|| {
            frame::frame_open(&mut core);
            frame::frame_open(&mut core);
            for &handle in &made[..40] {
                write_world(&mut core, handle, number as f32, LOG_ROWS);
            }
            scene::free(&mut core.scene, DRAWABLE, made[100 + number]);
        });
        assert_eq!(window, 0, "frame_open or a write in the window allocated");
        let steady =
            allocations(|| assert_eq!(begin(&mut core, &capacities, number as u32), Status::Ok));
        assert_eq!(steady, 0, "a frame_begin that fits allocated");
        assert_eq!(
            allocations(|| {
                frame::plan(&mut core);
            }),
            0,
            "plan allocated"
        );
    }
}
