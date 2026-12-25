//! Batching allocates nothing in a frame (class A0) with its inputs from the core's stages (task B6a): 20,000
//! drawables in five passes (four views and the casters), the levels and crossfades of every view from the
//! level-of-detail stage and occluded rows from the occlusion stage, over the frame that wrote every row, a steady
//! frame, a frame with other levels and moved rows, and a frame back on the stubs (the host's inputs). The stage's
//! scratch is grown by `frame_begin`.
//!
//! One test in the file, so no other test's allocations are in the count.

mod batch_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use batch_host::seeded::Seeded;
use batch_host::stages::Stages;
use batch_host::{row, Input, NONE};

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

/// Every row's levels in every view from the seeded inputs of its slot (a row without one reads level 0), and the
/// rows the host says occluded as the occlusion stage's.
fn fill(seeded: &Seeded, stages: &mut Stages) {
    stages.clear();
    for (view, inputs) in seeded.inputs.iter().enumerate() {
        for spec in &seeded.specs {
            let input = inputs
                .get(spec.slot as usize)
                .copied()
                .unwrap_or(Input::at(0));
            stages.set_levels(view as u32, row(spec.handle), input);
            stages.set_occluded(view as u32, row(spec.handle), input.hidden != 0);
        }
    }
}

#[test]
fn batching_allocates_nothing_with_several_views_from_the_core_s_stages() {
    const ROWS: u32 = 20_000;
    let mut seeded = Seeded::new(47, ROWS, 40, 4);
    let mut stages = Stages::new(4, seeded.host.capacities.drawables);
    let plan = |seeded: &mut Seeded, stages: &Stages, what: &str| {
        let (lod, occlusion) = (stages.lod(), stages.occlusion());
        let mut listed = (0, 0);
        assert_eq!(
            allocations(|| listed = seeded.host.plan_with(lod, occlusion)),
            0,
            "plan allocated on {what}"
        );
        listed
    };

    fill(&seeded, &mut stages);
    let first = plan(&mut seeded, &stages, "the frame that wrote every row");
    assert!(first.1 > 2 * ROWS, "{} instances listed", first.1);
    assert!(!seeded.host.core.frame.batch.truncated);

    seeded.host.begin();
    assert_eq!(plan(&mut seeded, &stages, "a steady frame"), first);

    // other levels, a third of the rows crossfading, every seventh row moved
    seeded.host.begin();
    seeded.new_inputs(0.33);
    seeded.move_rows(0, 7);
    fill(&seeded, &mut stages);
    let faded = plan(
        &mut seeded,
        &stages,
        "a frame with crossfades and moved rows",
    );
    assert_ne!(faded, first);
    seeded.host.begin();
    assert_eq!(plan(&mut seeded, &stages, "the frame after a move"), faded);

    // a few rows of one view culled by level of detail
    seeded.host.begin();
    for spec in seeded.specs.iter().step_by(97) {
        stages.set_levels(2, row(spec.handle), Input::at(NONE));
    }
    plan(&mut seeded, &stages, "a frame with a few levels changed");

    // task B6b: lists made from last frame's with the stages' output kept, a few rows moved, some freed, a few
    // occluded, then frames with nothing new
    for frame in 0..4usize {
        seeded.host.begin();
        match frame {
            0 => {
                seeded.move_rows(5, 900);
            }
            1 => {
                for spec in seeded.specs.drain(..3) {
                    seeded.host.free(spec.handle);
                }
            }
            2 => {
                for spec in seeded.specs.iter().step_by(311) {
                    stages.set_occluded(1, row(spec.handle), true);
                }
            }
            _ => {}
        }
        plan(&mut seeded, &stages, &format!("B6b frame {frame}"));
    }

    // back on the stubs: the host's inputs, by slot
    seeded.host.begin();
    let mut listed = (0, 0);
    assert_eq!(
        allocations(|| {
            let summary = seeded.host.plan();
            listed = (summary.range_count, summary.instance_count);
        }),
        0,
        "plan allocated on a frame back on the stubs"
    );
    assert!(listed.1 > 2 * ROWS);
}
