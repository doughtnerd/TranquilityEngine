//! `plan` allocates nothing (class A0) with passes for the batching stage to list: 20,000 drawables in five passes
//! (four views and the casters), with crossfades in progress, over the frame that wrote every row, a frame with new
//! inputs and moved rows, the frame after it, a frame with nothing new, and a frame read whole. The stage's scratch
//! is grown by `frame_begin`.
//!
//! One test in the file, so no other test's allocations are in the count.

mod batch_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use batch_host::seeded::Seeded;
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
fn plan_allocates_nothing_with_passes_and_crossfades_to_list() {
    const ROWS: u32 = 20_000;
    // the first frame_begin reserved the tables and the stage's scratch; every row is in the log
    let mut seeded = Seeded::new(31, ROWS, 40, 4);
    let mut listed = (0, 0);
    let mut plan = |seeded: &mut Seeded, what: &str| {
        assert_eq!(
            allocations(|| {
                let summary = seeded.host.plan();
                listed = (summary.range_count, summary.instance_count);
            }),
            0,
            "plan allocated on {what}"
        );
        listed
    };

    let first = plan(&mut seeded, "the frame that wrote every row");
    // five passes of 20,000 rows, most of them listed, in the batches of 40 groups of four levels and their twins
    assert!(first.1 > 2 * ROWS, "{} instances listed", first.1);
    assert!(first.0 > 5 * 40, "{} ranges listed", first.0);
    assert_eq!(seeded.host.core.frame.batch.spans().len(), 5);
    assert!(!seeded.host.core.frame.batch.truncated);

    // new inputs, a third of the rows in a crossfade, and every seventh row moved
    seeded.host.begin();
    seeded.new_inputs(0.33);
    seeded.move_rows(0, 7);
    let faded = plan(&mut seeded, "a frame with crossfades and moved rows");
    assert_ne!(faded, first);

    // the frame after the move, then a frame with nothing new
    seeded.host.begin();
    assert_eq!(plan(&mut seeded, "the frame after a move"), faded);
    seeded.host.begin();
    assert_eq!(plan(&mut seeded, "a frame with nothing new"), faded);

    // a frame read whole
    assert_eq!(seeded.host.begin_with(frame_flags::FULL_RESYNC), Status::Ok);
    assert_eq!(plan(&mut seeded, "a frame read whole"), faded);
}
