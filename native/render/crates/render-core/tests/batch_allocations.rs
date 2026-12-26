//! `plan` allocates nothing (class A0) with passes for the batching stage to list: 20,000 drawables in five passes
//! (four views and the casters), with crossfades in progress, over the frame that wrote every row, a frame with new
//! inputs and moved rows, the frame after it, a frame with nothing new, a frame read whole, and two frames of a
//! moving camera (a few slots with other inputs; rows moved in the second); then frames of the core's own
//! frame, its view passes geometry passes (kind 7), with the cull on (task C7b). The stage's scratch is grown by
//! `frame_begin`.
//!
//! One test in the file, so no other test's allocations are in the count.

mod batch_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use batch_host::seeded::Seeded;
use batch_host::Input;
use render_abi::tables::pass_kind;
use render_core::{frame_flags, Status};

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
fn plan_allocates_nothing_with_passes_and_crossfades_to_list() {
    const ROWS: u32 = 20_000;
    // the first frame_begin reserved the tables and the stage's scratch; every row is in the log
    let mut seeded = Seeded::new(31, ROWS, 40, 4);
    let mut listed = (0, 0);
    let mut plan = |seeded: &mut Seeded, what: &str| {
        assert_eq!(
            allocations(|| {
                let summary = seeded.host.plan();
                listed = (summary.range_count, summary.instance_count);
            }),
            0,
            "plan allocated on {what}"
        );
        listed
    };

    let first = plan(&mut seeded, "the frame that wrote every row");
    // five passes of 20,000 rows, most of them listed, in the batches of 40 groups of four levels and their twins
    assert!(first.1 > 2 * ROWS, "{} instances listed", first.1);
    assert!(first.0 > 5 * 40, "{} ranges listed", first.0);
    assert_eq!(seeded.host.core.frame.batch.spans().len(), 5);
    assert!(!seeded.host.core.frame.batch.truncated);

    // new inputs, a third of the rows in a crossfade, and every seventh row moved
    seeded.host.begin();
    seeded.new_inputs(0.33);
    seeded.move_rows(0, 7);
    let faded = plan(&mut seeded, "a frame with crossfades and moved rows");
    assert_ne!(faded, first);

    // the frame after the move, then a frame with nothing new
    seeded.host.begin();
    assert_eq!(plan(&mut seeded, "the frame after a move"), faded);
    seeded.host.begin();
    assert_eq!(plan(&mut seeded, "a frame with nothing new"), faded);

    // a frame read whole
    assert_eq!(seeded.host.begin_with(frame_flags::FULL_RESYNC), Status::Ok);
    assert_eq!(plan(&mut seeded, "a frame read whole"), faded);

    // a camera's frames: a few slots of each view with other inputs, and in the second some rows moved as well;
    // their lists are made from last frame's
    for moves in [false, true] {
        seeded.host.begin();
        for at in 0..60usize {
            let (view, slot) = (at % 4, at * 331 + usize::from(moves));
            let input = Input::at((at % 3) as u8).hidden((at % 2) as u8);
            seeded.inputs[view][slot] = input;
            seeded.host.input(view, slot as u32, input);
        }
        if moves {
            seeded.move_rows(3, 500);
        }
        let listed = plan(&mut seeded, "a frame with a few slots' inputs changed");
        assert_ne!(listed, faded);
    }

    // task B6b: a few rows freed, other parameters for a few, the same rows moved frame after frame, then frames
    // with nothing new
    for frame in 0..5usize {
        seeded.host.begin();
        match frame {
            0 => {
                for spec in seeded.specs.drain(..3) {
                    seeded.host.free(spec.handle);
                }
            }
            1 => {
                for spec in seeded.specs.iter().step_by(1_000) {
                    seeded.host.set_params(spec.handle, [0.25; 16]);
                }
            }
            2 | 3 => {
                seeded.move_rows(9, 2_000);
            }
            _ => {}
        }
        plan(&mut seeded, &format!("B6b frame {frame}"));
    }

    // task C7b: the core's own frame, with the cascades' switch on (a hybrid frame would then list no view): the
    // view passes become geometry passes (kind 7), and the frame that lists them first, a camera's frame, moved rows,
    // the frame after, then frames with nothing new
    let core = frame_flags::CORE_FRAME | frame_flags::CASCADES;
    for frame in 0..6usize {
        assert_eq!(seeded.host.begin_with(core), Status::Ok);
        match frame {
            0 => {
                for pass in 0..4 {
                    let spec = seeded.passes[pass];
                    seeded.host.pass(
                        pass,
                        pass_kind::GEOMETRY,
                        spec.flags,
                        spec.view as u16,
                        spec.layers,
                    );
                }
            }
            1 => {
                for at in 0..60usize {
                    let (view, slot) = (at % 4, at * 307 + 2);
                    let input = Input::at((at % 4) as u8).hidden((at % 3 == 0) as u8);
                    seeded.inputs[view][slot] = input;
                    seeded.host.input(view, slot as u32, input);
                }
            }
            2 => {
                seeded.move_rows(5, 700);
            }
            _ => {}
        }
        plan(&mut seeded, &format!("core frame {frame}"));
        let spans = seeded.host.core.frame.batch.spans();
        assert!(
            spans[..4].iter().all(|span| span.instances > 0),
            "core frame {frame}: every geometry pass lists"
        );
        assert_eq!(
            seeded.host.core.frame.cull.views, 4,
            "core frame {frame}: the cull ran"
        );
    }
}
