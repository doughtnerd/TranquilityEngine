//! The light stage allocates nothing in `run` (task B9): every seeded case of the light vectors planned with the
//! stage on, twice each (a frame that writes its rows, then one that writes none). `frame_begin` grows the stage's
//! columns (`lights::reserve`); only `plan` is counted. The same in a core frame, whose clusters are of another make,
//! with a third frame in which every light moves.
//!
//! One test in the file, so no other test's allocations are in the count.

mod lights_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lights_host::*;
use render_abi::tables::frame_flags;
use render_abi::Light;
use render_core::{frame, lights, Capacities, Core, FrameSettings, Status};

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
    for flags in [0, frame_flags::CORE_FRAME] {
        for case in cases() {
            let name = &case.name;
            let mut core = core();
            lights::set_lighting(&mut core.lights, true);
            load_with(&mut core, &case, flags);
            let plan = |core: &mut Core| {
                allocations(|| {
                    frame::plan(core);
                })
            };
            assert_eq!(plan(&mut core), 0, "{name}: the first frame");
            assert!(core.frame.lights.views > 0 || case.views == 0, "{name}: the stage ran");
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
            let begin = |core: &mut Core, number| {
                let settings =
                    FrameSettings { frame: number, flags, view_count: case.views as u16, ..FrameSettings::default() };
                assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
            };
            begin(&mut core, 2);
            assert_eq!(plan(&mut core), 0, "{name}: a frame that writes nothing");
            begin(&mut core, 3);
            for light in &case.lights {
                let row = light[0].parse().unwrap();
                write(&mut core, 14, Light::position_range.index(), row, [1.0f32, 2.0, 8.0, 5.0], 1, 4096);
            }
            assert_eq!(plan(&mut core), 0, "{name}: a frame in which every light moves");
        }
    }
}
