//! What the frame arena allocates (ADR 0827 section 10.1, task B13; `api-and-models.md` section 5.1): a frame at or
//! below the arena's size allocates nothing, a growth allocates once and only in `frame_begin`, and a host that writes a
//! frame's records into the block each frame, the way a plugin feature does after `plan`, costs the core no
//! allocation. `arena_growth.rs` holds how the block grows; this file counts, as `scene_allocations.rs` does.
//!
//! One test in the file, so no other test's allocations are in the count.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::{frame, Capacities, Core, FrameSettings, Status};
use render_null::NullDevice;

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

fn capacities(arena_bytes: u32) -> Capacities {
    Capacities {
        drawables: 1024,
        batches: 64,
        meshes: 32,
        submeshes: 64,
        materials: 16,
        views: 2,
        passes: 8,
        cascades: 4,
        vis_slots: 1024,
        instances: 2048,
        ranges: 256,
        casters: 1024,
        log_rows: 1024,
        arena_bytes,
        ..Capacities::default()
    }
}

#[test]
fn a_steady_frame_allocates_nothing_in_the_arena_and_only_a_growth_allocates_once() {
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    let mut number = 0;
    let mut frame_of = |core: &mut Core, arena_bytes: u32, records: u8| -> (u64, Status) {
        number += 1;
        let settings = FrameSettings {
            frame: number,
            ..FrameSettings::default()
        };
        let mut status = Status::Ok;
        let n = allocations(|| {
            status = frame::frame_begin(core, &capacities(arena_bytes), &settings);
            // the host's records, written into the block after the frame is begun: no allocation of the core's
            let ptr = core.frame.arena.ptr();
            if !ptr.is_null() {
                // SAFETY: `frame_begin` reserved at least `arena_bytes` there.
                unsafe { std::slice::from_raw_parts_mut(ptr, arena_bytes as usize) }.fill(records);
            }
            frame::plan(core);
            frame::execute(core, &mut device);
        });
        (n, status)
    };

    // the first frame reserves everything: the counter sees it, which shows the counter counts
    let (first, status) = frame_of(&mut core, 64 * 1024, 1);
    assert_eq!(status, Status::Ok);
    assert!(first > 0);

    // steady frames at the same size, and at smaller ones, allocate nothing, whatever the host writes
    for (i, bytes) in [64 * 1024u32, 64 * 1024, 1000, 64 * 1024, 0, 64 * 1024]
        .into_iter()
        .enumerate()
    {
        let (n, status) = frame_of(&mut core, bytes, i as u8);
        assert_eq!(status, Status::Ok);
        assert_eq!(
            n, 0,
            "a steady frame of {bytes} arena bytes allocated {n} times"
        );
    }

    // growing the block is one allocation (the arena's), made by frame_begin and nothing else
    let (n, status) = frame_of(&mut core, 256 * 1024, 7);
    assert_eq!(status, Status::Ok);
    assert_eq!(n, 1, "growing the arena made {n} allocations");
    // and the frame after it is steady again, at the new size and below
    for bytes in [256 * 1024u32, 64 * 1024, 256 * 1024] {
        let (n, status) = frame_of(&mut core, bytes, 9);
        assert_eq!(status, Status::Ok);
        assert_eq!(
            n, 0,
            "a steady frame of {bytes} arena bytes allocated {n} times"
        );
    }
}
