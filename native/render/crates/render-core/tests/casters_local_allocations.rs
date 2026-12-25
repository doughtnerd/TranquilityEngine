//! The casters stage allocates nothing in `run` (class A0) with the local lights' lists on (task C18): frames with
//! spot and point lights, split and not, a budget, movers, frees, a light turned off and one freed. The lists are
//! grown by `frame_begin` (`casters::reserve`).
//!
//! One test in the file, so no other test's allocations are in the count.

mod casters_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use casters_host::cull_host::common::row;
use casters_host::cull_host::{cube, translation, Sequence};
use casters_host::{capacities, Cascade, Host};
use render_abi::tables::{light_flags, light_kind, pass_which, shadow_quality};
use render_core::{casters, lights};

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

const CASTING: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;

/// The stages before the casters, then the casters stage alone, counted.
fn counted(host: &mut Host) -> u64 {
    host.prepare();
    lights::run(&mut host.core.lights, &mut host.core.frame);
    allocations(|| {
        host.stage();
    })
}

#[test]
fn the_casters_stage_allocates_nothing_with_the_local_lists_on() {
    const CASTERS: u32 = 2000;
    let mut caps = capacities(CASTERS + 100, 6, CASTERS, 256, 20 * CASTERS);
    caps.lights = 16;
    let mut host = Host::new(caps);
    host.settle = 4;
    host.shadow_quality = shadow_quality::HIGH;
    host.cascades = vec![Cascade {
        planes: vec![1.0, 0.0, 0.0, 50.0],
        size: [0.0; 4],
    }];
    host.cascade_pass(0, pass_which::ALL, 0);
    lights::set_lighting(&mut host.core.lights, true);
    casters::set_local_casters(&mut host.core.casters, true);

    host.begin();
    let mut r = Sequence::new(11);
    let mut lit = Vec::new();
    for i in 0..10 {
        let at = [
            r.between(-60.0, 60.0),
            r.between(0.0, 6.0),
            r.between(-60.0, 60.0),
            r.between(5.0, 25.0),
        ];
        let light = if i % 2 == 0 {
            host.light(
                light_kind::POINT,
                CASTING,
                u32::MAX,
                at,
                [0.0, 0.0, 1.0, 0.0],
                0.0,
            )
        } else {
            host.light(
                light_kind::SPOT,
                CASTING,
                u32::MAX,
                at,
                [0.3, -0.9, 0.3, 0.0],
                1.2,
            )
        };
        let flags = if i % 3 == 0 { casters::local::SPLIT } else { 0 };
        let budget = if i == 5 { 7 } else { 0 };
        assert!(casters::set_local_light(
            &mut host.core.casters,
            row(light) as u32,
            flags,
            budget
        ));
        lit.push(light);
    }
    let batches: Vec<u32> = (0..6).map(|_| host.plain_batch(cube(0.5))).collect();
    let mut place = move || {
        translation(
            r.between(-70.0, 70.0),
            r.between(0.0, 5.0),
            r.between(-70.0, 70.0),
        )
    };
    let mut drawn: Vec<u32> = (0..CASTERS as usize)
        .map(|i| host.caster(batches[i % 6], place(), 0))
        .collect();

    assert_eq!(
        counted(&mut host),
        0,
        "the first frame with local lists allocated"
    );
    let out = host.core.frame.casters;
    assert_eq!(out.local.lights, 10);
    assert!(out.local.entries.len() > 500, "{}", out.local.entries.len());

    // moves, frees, new casters, a light off and one freed
    host.begin();
    for &d in drawn.iter().step_by(7) {
        host.set_world(d, place());
    }
    for _ in 0..30 {
        let gone = drawn.swap_remove(13);
        host.free(gone);
    }
    for i in 0..30 {
        drawn.push(host.caster(batches[i % 6], place(), 0));
    }
    host.set_light_flags(lit[1], CASTING & !light_flags::ENABLED);
    host.free_light(lit[2]);
    assert_eq!(counted(&mut host), 0, "a frame with changes allocated");
    assert_eq!(host.core.frame.casters.local.lights, 8);

    for _ in 0..3 {
        host.begin();
        assert_eq!(counted(&mut host), 0, "a quiet frame allocated");
    }
}
