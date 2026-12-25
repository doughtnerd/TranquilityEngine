//! What the worker packet's merge allocates (task B17): nothing. On a steady frame the page packs, merges the packet
//! the worker has not taken into the new one, and the worker applies the merged packet and plans, and none of it
//! allocates: the merge's scratch is sized in `frame_begin` with the tables.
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
fn packing_merging_and_applying_a_merged_packet_allocate_nothing() {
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
        lights: 64,
        arena_bytes: 64 * 1024,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    };
    let mut page = core();
    let mut worker = core();
    // the page's buffers, made once: the unread packet, the new one, the merged one
    let mut unread = vec![0u8; 1 << 20];
    let mut fresh = vec![0u8; 1 << 20];
    let mut merged = vec![0u8; 1 << 21];
    let mut handles = Vec::with_capacity(600);

    // the first frame reserves: the counter sees it, which shows the counter counts
    let reserving = allocations(|| {
        assert_eq!(
            frame::frame_begin(&mut page, &capacities, &settings(1, 0)),
            Status::Ok
        );
    });
    assert!(reserving > 0, "frame_begin reserved without allocating");
    for i in 0..100 {
        let handle = scene::try_alloc(&mut page.scene, DRAWABLE);
        write_world(&mut page, handle, i as f32, LOG_ROWS);
        handles.push(handle);
    }
    let length = packet::pack(&mut page, &mut unread) as usize;
    assert_ne!(length, 0);
    worker_frame(&mut worker, &unread[..length]);

    // pairs of frames, the first packet left unread and merged into the second: moved rows, frees and rows created
    // again, a log that overflows, a full resync
    let mut number = 2;
    for (moved, flags) in [
        (60, 0),
        (40, 0),
        (LOG_ROWS as usize + 40, 0),
        (10, frame_flags::FULL_RESYNC),
        (30, 0),
    ] {
        let mut lengths = [0usize; 2];
        for (pass, length) in lengths.iter_mut().enumerate() {
            let steady = allocations(|| {
                assert_eq!(
                    frame::frame_begin(&mut page, &capacities, &settings(number, flags)),
                    Status::Ok
                );
            });
            assert_eq!(steady, 0, "frame {number}: frame_begin grew something");
            let out = if pass == 0 { &mut unread } else { &mut fresh };
            let packing = allocations(|| {
                while handles.len() <= moved {
                    let handle = scene::try_alloc(&mut page.scene, DRAWABLE);
                    write_world(&mut page, handle, 0.5, LOG_ROWS);
                    handles.push(handle);
                }
                for &handle in &handles[..moved] {
                    write_world(&mut page, handle, number as f32, LOG_ROWS);
                }
                // a free, whose row the next frame creates again
                let freed = handles.swap_remove(3);
                scene::free(&mut page.scene, DRAWABLE, freed);
                *length = packet::pack(&mut page, out) as usize;
            });
            assert_ne!(*length, 0);
            assert_eq!(packing, 0, "frame {number}: packet_pack allocated");
            number += 1;
        }
        let mut merged_length = 0;
        let merging = allocations(|| {
            merged_length = packet::merge(
                &mut page,
                &unread[..lengths[0]],
                &fresh[..lengths[1]],
                &mut merged,
            ) as usize;
        });
        assert_ne!(merged_length, 0);
        assert_eq!(merging, 0, "frame {number}: packet_merge allocated");

        let applying = allocations(|| worker_frame(&mut worker, &merged[..merged_length]));
        assert_eq!(
            applying, 0,
            "frame {number}: the worker's frame of a merged packet allocated"
        );
        for &handle in &handles {
            assert_eq!(world(&mut worker, handle), world(&mut page, handle));
        }
    }
    assert_eq!(diagnostics(&mut worker).stale_writes, 0);
    assert_eq!(
        diagnostics(&mut worker).rows_live,
        diagnostics(&mut page).rows_live
    );
    assert_eq!(diagnostics(&mut page).packets_merged, 5);
}
