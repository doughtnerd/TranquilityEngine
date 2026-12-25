//! What the scene allocates for the tables layout revision 6 declared (14 to 18): `frame_begin` reserves them, and
//! nothing after it does. A steady frame that writes and frees lights, probes and fog volumes, refills a handle pool
//! from the rows reserved and reads the diagnostics allocates nothing, `plan` included (with every stage's `run`,
//! the stubs of seam T3 among them). This file counts over real rows of tables 14 to 16 what `scene_allocations.rs`
//! counts over the first five.
//!
//! One test in the file, so no other test's allocations are in the count.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::*;
use render_abi::tables::light_flags;
use render_abi::{FogVolume, Light, Probe};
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

const LIGHT: u32 = 14;
const PROBE: u32 = 15;
const FOG_VOLUME: u32 = 16;

#[test]
fn only_frame_begin_allocates_for_tables_14_to_18() {
    const LOG_ROWS: u32 = 64;
    let mut core = core();
    let capacities = Capacities {
        drawables: 256,
        views: 2,
        passes: 4,
        vis_slots: 256,
        instances: 1024,
        ranges: 64,
        casters: 256,
        lights: 512,
        probes: 64,
        fog_volumes: 32,
        overlay_vertices: 4096,
        overlay_ranges: 128,
        arena_bytes: 16 * 1024,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    };

    // the first frame reserves: the counter sees it, which shows the counter counts
    let reserving = allocations(|| {
        assert_eq!(begin(&mut core, &capacities, 1), Status::Ok);
    });
    assert!(reserving > 0);

    // the writes of a frame: lights made and written, a probe and a fog volume, a pool refill
    let mut lights = Vec::with_capacity(48);
    let mut pool = [0u32; 8];
    let made = allocations(|| {
        for _ in 0..40 {
            lights.push(scene::try_alloc(&mut core.scene, LIGHT));
        }
        assert_eq!(scene::alloc_batch(&mut core.scene, LIGHT, &mut pool), 8);
        for &light in &lights {
            write(
                &mut core,
                LIGHT,
                Light::flags.index(),
                row(light),
                light_flags::LIVE,
                1,
                LOG_ROWS,
            );
        }
        let probe = scene::try_alloc(&mut core.scene, PROBE);
        write(
            &mut core,
            PROBE,
            Probe::priority.index(),
            row(probe),
            3i32,
            1,
            LOG_ROWS,
        );
        let volume = scene::try_alloc(&mut core.scene, FOG_VOLUME);
        write(
            &mut core,
            FOG_VOLUME,
            FogVolume::falloff.index(),
            row(volume),
            0.5f32,
            1,
            LOG_ROWS,
        );
    });
    assert_eq!(made, 0, "the host's writes allocated");
    assert_eq!(
        allocations(|| {
            frame::plan(&mut core);
        }),
        0,
        "plan allocated on the frame that made the rows"
    );
    assert_eq!(core.frame.scene.written(LIGHT).count(), 40);

    // steady frames: some lights move, one is freed, the log overflows once (the table read whole)
    for number in 2..6u32 {
        let steady = allocations(|| {
            assert_eq!(begin(&mut core, &capacities, number), Status::Ok);
            let step = if number == 4 { 1 } else { 5 };
            for &light in lights.iter().step_by(step) {
                write(
                    &mut core,
                    LIGHT,
                    Light::importance.index(),
                    row(light),
                    number as f32,
                    1,
                    LOG_ROWS,
                );
            }
            if number == 3 {
                scene::free(&mut core.scene, LIGHT, lights[7]);
            }
            frame::plan(&mut core);
            let _ = diagnostics(&mut core);
            let _ = scene::log_ptr(&mut core.scene, LIGHT);
            let _ = scene::column_ptr(&mut core.scene, FOG_VOLUME, 2);
        });
        assert_eq!(steady, 0, "steady frame {number} allocated");
    }
    assert_eq!(
        diagnostics(&mut core).rows_live[LIGHT as usize],
        39,
        "the 40 written, one freed"
    );
}
