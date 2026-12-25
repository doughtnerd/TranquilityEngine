//! The light stage allocates nothing in `run` (task B9): every seeded case of the light vectors planned with the
//! stage on, twice each (a frame that writes its rows, then one that writes none). `frame_begin` grows the stage's
//! columns (`lights::reserve`); only `plan` is counted.
//!
//! One test in the file, so no other test's allocations are in the count.

mod lights_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lights_host::*;
use render_core::{frame, lights, Capacities, Status};

thread_local! {
    /// Allocations and reallocations made by this thread.
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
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

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

#[test]
fn the_light_stage_allocates_nothing_in_plan() {
    for case in cases() {
        let mut core = core();
        lights::set_lighting(&mut core.lights, true);
        load(&mut core, &case);
        assert_eq!(
            allocations(|| {
                frame::plan(&mut core);
            }),
            0,
            "{}: the first frame",
            case.name
        );
        assert!(
            core.frame.lights.views > 0 || case.views == 0,
            "{}: the stage ran",
            case.name
        );
        // A frame that writes nothing: same capacities, no rows in the logs.
        let capacities = Capacities {
            drawables: case.drawables.len() as u32 + 2,
            views: case.views.max(1),
            vis_slots: 4,
            lights: case.lights.len() as u32 + 2,
            probes: case.probes.len() as u32 + 2,
            fog_volumes: case.fogs.len() as u32 + 2,
            log_rows: 4096,
            ..Capacities::default()
        };
        assert_eq!(begin(&mut core, &capacities, 2), Status::Ok);
        assert_eq!(
            allocations(|| {
                frame::plan(&mut core);
            }),
            0,
            "{}: a frame that writes nothing",
            case.name
        );
    }
}
