//! What the worker packet allocates (`api-and-models.md` section 5.1): nothing. `packet_pack` is class A0, and it runs
//! on the page every frame; `packet_apply` writes into tables the worker's `frame_begin` already sized.
//!
//! One test in the file, so no other test's allocations are in the count.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::*;
use render_core::scene::packet;
use render_core::{frame, frame_flags, scene, Capacities, Core, FrameSettings, Status};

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

const LOG_ROWS: u32 = 128;

fn settings(number: u32, flags: u32) -> FrameSettings {
    FrameSettings {
        frame: number,
        flags,
        ..FrameSettings::default()
    }
}

/// The worker's frame for a packet: `frame_begin` with its records, the packet, `plan`.
fn worker_frame(worker: &mut Core, bytes: &[u8]) {
    let (capacities, settings) = packet::frame_records(bytes).unwrap();
    assert_eq!(
        frame::frame_begin(worker, &capacities, &settings),
        Status::Ok
    );
    assert!(packet::apply(worker, bytes));
    frame::plan(worker);
}

#[test]
fn packing_allocates_nothing_and_nor_does_applying() {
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
    let mut page = core();
    let mut worker = core();
    let mut out = vec![0u8; 1 << 20];
    let mut handles = Vec::with_capacity(600);

    // the first frame reserves: the counter sees it, which shows the counter counts
    let reserving = allocations(|| {
        assert_eq!(
            frame::frame_begin(&mut page, &capacities, &settings(1, 0)),
            Status::Ok
        );
    });
    assert!(reserving > 0, "frame_begin reserved without allocating");

    // a frame of creates: rows of every group
    let mut length = 0;
    let packing = allocations(|| {
        for i in 0..100 {
            let handle = scene::try_alloc(&mut page.scene, DRAWABLE);
            write_world(&mut page, handle, i as f32, LOG_ROWS);
            handles.push(handle);
        }
        length = packet::pack(&mut page, &mut out) as usize;
    });
    assert_ne!(length, 0);
    assert_eq!(packing, 0, "packet_pack allocated");
    // the worker's first frame reserves its tables, in its `frame_begin`
    worker_frame(&mut worker, &out[..length]);

    // a frame of moved rows and frees, a frame whose log overflows, and a full resync
    for (number, moved, flags) in [
        (2, 60, 0),
        (3, LOG_ROWS as usize + 40, 0),
        (4, 10, frame_flags::FULL_RESYNC),
    ] {
        let steady = allocations(|| {
            assert_eq!(
                frame::frame_begin(&mut page, &capacities, &settings(number, flags)),
                Status::Ok
            );
        });
        assert_eq!(steady, 0, "frame {number}: frame_begin grew something");
        let packing = allocations(|| {
            while handles.len() <= moved {
                let handle = scene::try_alloc(&mut page.scene, DRAWABLE);
                handles.push(handle);
            }
            for &handle in &handles[..moved] {
                write_world(&mut page, handle, number as f32, LOG_ROWS);
            }
            let freed = handles.pop().unwrap();
            scene::free(&mut page.scene, DRAWABLE, freed);
            length = packet::pack(&mut page, &mut out) as usize;
        });
        assert_ne!(length, 0);
        assert_eq!(packing, 0, "frame {number}: packet_pack allocated");

        let applying = allocations(|| worker_frame(&mut worker, &out[..length]));
        assert_eq!(
            applying, 0,
            "frame {number}: the worker's frame allocated (frame_begin at the same capacities, packet_apply, plan)"
        );
        for &handle in &handles[..moved] {
            assert_eq!(world(&mut worker, handle), matrix(number as f32));
        }
    }
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert_eq!(
        diagnostics(&mut worker).rows_live,
        diagnostics(&mut page).rows_live
    );
}
