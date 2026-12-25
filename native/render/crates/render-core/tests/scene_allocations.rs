//! What the scene allocates (`api-and-models.md` section 5.1): `frame_begin` reserves, and nothing after it does.
//! `plan` (class A0) reads the logs, applies the frees and publishes the tables without allocating; so do the calls
//! of class A0 a host makes between the two (`table_try_alloc`, `table_free`, `table_column_ptr`, `log_ptr`,
//! `diagnostics`), a pool refill from the rows already reserved, and a record pushed on a ring. This file counts
//! over real rows what `plan_allocates_nothing.rs` counts over none.
//!
//! One test in the file, so no other test's allocations are in the count.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::*;
use render_abi::{Error, PassTime};
use render_core::{frame, frame_flags, scene, Capacities, Status};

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
fn only_frame_begin_allocates_for_the_scene() {
    const LOG_ROWS: u32 = 32;
    let mut core = core();
    let capacities = Capacities {
        drawables: 1024,
        batches: 64,
        meshes: 32,
        submeshes: 64,
        materials: 16,
        views: 4,
        passes: 16,
        cascades: 4,
        vis_slots: 1024,
        instances: 4096,
        ranges: 256,
        casters: 2048,
        arena_bytes: 64 * 1024,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    };

    // the first frame reserves: the counter sees it, which shows the counter counts
    let reserving = allocations(|| {
        assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    });
    assert!(
        reserving > 0,
        "frame_begin reserved the tables without allocating"
    );

    // the host's side of a frame, over rows: a pool refill, creates, writes that overflow the log, frees
    let mut pool = [0u32; 256];
    let mut made = Vec::with_capacity(600);
    let between = allocations(|| {
        assert_eq!(
            scene::alloc_batch(&mut core.scene, DRAWABLE, &mut pool),
            256
        );
        for (i, &handle) in pool.iter().enumerate() {
            write_world(&mut core, handle, i as f32, LOG_ROWS);
        }
        for _ in 0..300 {
            let handle = scene::try_alloc(&mut core.scene, DRAWABLE);
            write_world(&mut core, handle, 1.0, LOG_ROWS);
            made.push(handle);
        }
        for &handle in &pool[..100] {
            scene::free(&mut core.scene, DRAWABLE, handle);
        }
        scene::column_ptr(&mut core.scene, DRAWABLE, 3);
        scene::log_ptr(&mut core.scene, DRAWABLE);
    });
    assert_eq!(between, 0, "a class A0 call of the scene allocated");

    assert_eq!(
        allocations(|| {
            frame::plan(&mut core);
        }),
        0,
        "plan allocated"
    );
    assert_eq!(diagnostics(&mut core).rows_live[DRAWABLE as usize], 456);
    assert_eq!(diagnostics(&mut core).log_overflows, 1);

    // a second frame at the same capacities grows nothing: the frees return to the supply, the copy to `prev_world`
    // is made, a few rows are written, a full resync reads every row, and the rings take records
    let steady = allocations(|| {
        assert_eq!(
            begin_with(&mut core, &capacities, 2, frame_flags::FULL_RESYNC),
            Status::Ok
        );
        for &handle in &made[..20] {
            write_world(&mut core, handle, 2.0, LOG_ROWS);
        }
        for _ in 0..100 {
            assert_ne!(scene::try_alloc(&mut core.scene, DRAWABLE), 0);
        }
        frame::plan(&mut core);
        for frame in 0..5000 {
            core.frame.results.push(&PassTime {
                pass_name: 1,
                micros: 2,
                frame,
            });
            core.frame.results.push_error(&Error::default());
        }
        let mut record = [0u8; render_abi::Diagnostics::STRIDE as usize];
        render_core::results::diagnostics(&mut core, &mut record);
    });
    assert_eq!(steady, 0, "a steady frame allocated");
}
