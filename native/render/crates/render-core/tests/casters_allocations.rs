//! The casters stage allocates nothing in `run` (class A0): `tests/plan_allocates_nothing.rs` counts over an empty
//! frame, this file over frames with casters: every row new, moves, frees and new drawables, a frame read whole, an
//! empty id supply (the ids of drawables that stopped casting are taken back), and cascade passes over three
//! cascade views. The stage's state is grown by `frame_begin` (`casters::reserve`).
//!
//! One test in the file, so no other test's allocations are in the count.

mod casters_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use casters_host::cull_host::{cube, translation, Sequence};
use casters_host::{capacities, Cascade, Host};
use render_abi::frame_flags;
use render_abi::tables::pass_which;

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
fn the_casters_stage_allocates_nothing_on_frames_with_casters() {
    const CASTERS: u32 = 3000;
    // as many ids as casters, so the supply runs out when new ones come
    let mut host = Host::new(capacities(CASTERS + 200, 6, CASTERS, 64, 5 * CASTERS));
    host.settle = 4;
    host.cascades = vec![
        Cascade {
            planes: vec![1.0, 0.0, 0.0, 50.0, -1.0, 0.0, 0.0, 50.0],
            size: [0.0; 4],
        },
        Cascade {
            planes: vec![0.0, 0.0, 1.0, 20.0],
            size: [0.0, 30.0, 0.0, 0.004],
        },
        Cascade {
            planes: Vec::new(),
            size: [0.0; 4],
        },
    ];
    host.cascade_pass(0, pass_which::STILL, 0);
    host.cascade_pass(0, pass_which::MOVING, 0);
    host.cascade_pass(1, pass_which::ALL, 0);
    host.cascade_pass(2, pass_which::STILL, 0);

    host.begin();
    let batches: Vec<u32> = (0..6).map(|_| host.plain_batch(cube(0.5))).collect();
    let mut r = Sequence::new(3);
    let mut place = move || {
        translation(
            r.between(-100.0, 100.0),
            r.between(0.0, 5.0),
            r.between(-100.0, 100.0),
        )
    };
    let mut casters: Vec<u32> = (0..CASTERS as usize)
        .map(|i| host.caster(batches[i % 6], place(), 0))
        .collect();

    // every row is new
    host.prepare();
    let mut out = host.core.frame.casters;
    assert_eq!(
        allocations(|| out = host.stage()),
        0,
        "the frame that lists every caster allocated"
    );
    assert_eq!(out.casters, CASTERS);
    assert_eq!(out.moved, CASTERS);
    assert_eq!(out.cascade_passes, 4);
    assert!(
        out.instances > CASTERS + 1000,
        "the cascades had instances to write"
    );
    assert!(!out.truncated);

    // a steady frame: some move, some are freed, some stop casting, and new ones take what ids there are
    host.begin();
    for &caster in casters.iter().step_by(9) {
        host.set_world(caster, place());
    }
    for _ in 0..40 {
        let gone = casters.swap_remove(17);
        host.free(gone);
    }
    for _ in 0..40 {
        let stopped = casters.swap_remove(5);
        host.stop(stopped);
    }
    for i in 0..60 {
        casters.push(host.caster(batches[i % 6], place(), 0));
    }
    host.prepare();
    assert_eq!(
        allocations(|| out = host.stage()),
        0,
        "a frame with moves, frees and new casters allocated"
    );
    // 2,980 cast; the 40 freed ids wait a frame, so the 60 new ones have the 40 taken back from those that stopped
    assert_eq!(out.casters, CASTERS - 40);
    assert_eq!(out.casters_left_out, 20);

    // a frame read whole
    host.flags |= frame_flags::FULL_RESYNC;
    host.begin();
    host.prepare();
    assert_eq!(
        allocations(|| out = host.stage()),
        0,
        "a frame read whole allocated"
    );
    host.flags &= !frame_flags::FULL_RESYNC;
    assert_eq!(out.casters, CASTERS - 20);
    assert_eq!(out.moved, out.casters);

    // and quiet frames after it
    for _ in 0..3 {
        host.begin();
        host.prepare();
        assert_eq!(
            allocations(|| out = host.stage()),
            0,
            "a quiet frame allocated"
        );
    }
    assert_eq!(out.moved, 0);
}
