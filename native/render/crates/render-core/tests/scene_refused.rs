//! A refused `frame_begin` and the scene (rulings R35 and R42): `frame_begin` reserves everything before it touches
//! a row, so a refusal leaves every row as it was; the tables that had already grown stay grown; the frame is
//! skipped; and the frame after that fits is a frame again, with nothing lost.
//!
//! Its own test binary: it refuses allocations with its own global allocator.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use common::*;
use render_abi::{drawable_flags, Drawable};
use render_core::scene::handles::handle;
use render_core::{frame, plan_flags, scene, Capacities, PlanSummary, Status};

thread_local! {
    /// The largest allocation this thread is given; a larger one is refused.
    static LARGEST: Cell<usize> = const { Cell::new(usize::MAX) };
}

struct Refusing;

fn refused(size: usize) -> bool {
    // `try_with`: a thread that is ending has no cell, and must still be able to allocate
    size > LARGEST.try_with(Cell::get).unwrap_or(usize::MAX)
}

// SAFETY: every call goes to the system allocator unchanged, or returns null, which is an allocator's way to refuse.
unsafe impl GlobalAlloc for Refusing {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if refused(layout.size()) {
            return std::ptr::null_mut();
        }
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if refused(layout.size()) {
            return std::ptr::null_mut();
        }
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        if refused(new_size) {
            return std::ptr::null_mut();
        }
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Refusing = Refusing;

/// Runs `body` with every allocation of this thread above `bytes` refused.
fn refusing_above<T>(bytes: usize, body: impl FnOnce() -> T) -> T {
    LARGEST.with(|largest| largest.set(bytes));
    let out = body();
    LARGEST.with(|largest| largest.set(usize::MAX));
    out
}

const LOG_ROWS: u32 = 16;

fn capacities(drawables: u32, instances: u32) -> Capacities {
    Capacities {
        drawables,
        instances,
        log_rows: LOG_ROWS,
        ..Capacities::default()
    }
}

#[test]
fn a_refused_reserve_leaves_every_row_as_it_was_and_the_frame_is_skipped() {
    let mut core = core();
    let fits = capacities(8, 16);

    // frame 1: two drawables
    assert_eq!(begin(&mut core, &fits, 1), Status::Ok);
    let moving = scene::try_alloc(&mut core.scene, DRAWABLE);
    let leaving = scene::try_alloc(&mut core.scene, DRAWABLE);
    for (handle, value) in [(moving, 1.0), (leaving, 5.0)] {
        write_world(&mut core, handle, value, LOG_ROWS);
        write(
            &mut core,
            DRAWABLE,
            Drawable::flags.index(),
            row(handle),
            drawable_flags::LIVE,
            group("FLAGS"),
            LOG_ROWS,
        );
    }
    frame::plan(&mut core);

    // frame 2: one moves, the other is freed
    assert_eq!(begin(&mut core, &fits, 2), Status::Ok);
    write_world(&mut core, moving, 2.0, LOG_ROWS);
    scene::free(&mut core.scene, DRAWABLE, leaving);
    frame::plan(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));

    // frame 3 asks for a drawable table the host has no room for
    let too_large = capacities(1 << 20, 16);
    let status = refusing_above(1 << 20, || begin(&mut core, &too_large, 3));
    assert_eq!(status, Status::MemoryRefused);
    // R42: no row was touched. The copy to `prev_world` was not made: it is still frame 1's.
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 8);
    assert_eq!(world(&mut core, moving), matrix(2.0));
    assert_eq!(prev_world(&mut core, moving), matrix(1.0));
    // the row freed in frame 2 did not return to the supply either: the next handle is a row never used
    assert_eq!(scene::try_alloc(&mut core.scene, DRAWABLE), handle(3, 0));

    // R35: the frame is skipped. `plan` runs no stage, so what the host wrote meanwhile stays in the log.
    write_world(&mut core, moving, 3.0, LOG_ROWS);
    let summary = *frame::plan(&mut core);
    assert_eq!(
        summary,
        PlanSummary {
            frame: 3,
            flags: plan_flags::MEMORY_REFUSED,
            ..PlanSummary::default()
        }
    );
    assert_eq!(logged(&mut core, DRAWABLE), 1);
    assert_eq!(written(&core, DRAWABLE), []);
    assert_eq!(core.frame.scene.rows(DRAWABLE), 0);

    // frame 4 fits: it is a frame again. The freed row is back in the supply, and the write of the skipped frame is
    // read from the log.
    assert_eq!(begin(&mut core, &fits, 4), Status::Ok);
    assert_eq!(
        scene::try_alloc(&mut core.scene, DRAWABLE),
        handle(row(leaving) as u32, 1)
    );
    let summary = *frame::plan(&mut core);
    assert_eq!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    assert_eq!(
        written(&core, DRAWABLE),
        [(row(moving) as u32, group("TRANSFORM"))]
    );
    assert_eq!(world(&mut core, moving), matrix(3.0));
}

#[test]
fn a_table_that_grew_before_the_refusal_stays_grown_with_its_rows() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(8, 16), 1), Status::Ok);
    let made = scene::try_alloc(&mut core.scene, DRAWABLE);
    write_world(&mut core, made, 1.0, LOG_ROWS);
    frame::plan(&mut core);
    assert_eq!(begin(&mut core, &capacities(8, 16), 2), Status::Ok);
    write_world(&mut core, made, 2.0, LOG_ROWS);
    frame::plan(&mut core);
    let before = scene::column_ptr(&mut core.scene, DRAWABLE, 0);

    // the drawables grow (the table is reserved first) and the instance list, reserved last, is refused
    let wanted = capacities(64, 1 << 20);
    let status = refusing_above(64 * 1024, || begin(&mut core, &wanted, 3));
    assert_eq!(status, Status::MemoryRefused);
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 64);
    assert_eq!(scene::capacity(&core.scene, 13), 16);
    // the block moved, which is why the host makes its views again after every `frame_begin`, refused or not
    assert_ne!(scene::column_ptr(&mut core.scene, DRAWABLE, 0), before);
    // and the rows moved with it, untouched
    assert_eq!(world(&mut core, made), matrix(2.0));
    assert_eq!(prev_world(&mut core, made), matrix(1.0));

    // the frame after fits without growing: the copy of R36 is made then
    let status = refusing_above(0, || begin(&mut core, &capacities(64, 16), 4));
    assert_eq!(status, Status::Ok);
    assert_eq!(prev_world(&mut core, made), matrix(2.0));
}

#[test]
fn a_refused_frame_begin_does_not_change_how_many_rows_a_log_holds() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(8, 16), 1), Status::Ok);
    let made: Vec<u32> = (0..3)
        .map(|_| scene::try_alloc(&mut core.scene, DRAWABLE))
        .collect();
    for &handle in &made {
        write_world(&mut core, handle, 1.0, LOG_ROWS);
    }
    frame::plan(&mut core);

    // a frame that asks for a longer log, and whose instance list (reserved after every log) is refused: the logs
    // grew, and the host, which was refused, still writes as if they hold LOG_ROWS
    let wanted = Capacities {
        log_rows: 4 * LOG_ROWS,
        ..capacities(8, 1 << 20)
    };
    let status = refusing_above(64 * 1024, || begin(&mut core, &wanted, 2));
    assert_eq!(status, Status::MemoryRefused);
    frame::plan(&mut core);

    // the frame after asks for less than the refused one did. One row is written, and the count is raised past
    // LOG_ROWS, as a writer does that finds the log full: the entries after the first were never written.
    assert_eq!(begin(&mut core, &capacities(8, 16), 3), Status::Ok);
    write_world(&mut core, made[0], 2.0, LOG_ROWS);
    let log = scene::log_ptr(&mut core.scene, DRAWABLE).cast::<u32>();
    // SAFETY: a log has at least its count.
    unsafe { log.write(LOG_ROWS + 1) };
    frame::plan(&mut core);
    // an overflow: the table is read whole, and no entry the host did not write is read as a row
    assert!(core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(written(&core, DRAWABLE).len(), 3);
    assert_eq!(diagnostics(&mut core).log_overflows, 1);
}

/// R55: the window opened before a refused `frame_begin`. The refusal does not open it again, the next frame's open
/// does nothing, `prev_world` stays the last planned frame's, and the refused frame's writes are read.
#[test]
fn a_window_opened_before_a_refused_frame_begin_keeps_the_last_planned_world_and_its_writes() {
    let mut core = core();
    let fits = capacities(8, 16);
    assert_eq!(begin(&mut core, &fits, 1), Status::Ok);
    let moving = scene::try_alloc(&mut core.scene, DRAWABLE);
    let other = scene::try_alloc(&mut core.scene, DRAWABLE);
    write_world(&mut core, moving, 1.0, LOG_ROWS);
    write_world(&mut core, other, 6.0, LOG_ROWS);
    frame::plan(&mut core);
    assert_eq!(begin(&mut core, &fits, 2), Status::Ok);
    write_world(&mut core, moving, 2.0, LOG_ROWS);
    frame::plan(&mut core);

    // frame 3: open, write, then a `frame_begin` whose logs grow and whose instance list is refused
    frame::frame_open(&mut core);
    write_world(&mut core, moving, 3.0, LOG_ROWS);
    write_world(&mut core, other, 7.0, LOG_ROWS);
    let wanted = Capacities {
        log_rows: 4 * LOG_ROWS,
        ..capacities(8, 1 << 20)
    };
    let status = refusing_above(64 * 1024, || begin(&mut core, &wanted, 3));
    assert_eq!(status, Status::MemoryRefused);
    assert_eq!(
        frame::plan(&mut core).flags & plan_flags::MEMORY_REFUSED,
        plan_flags::MEMORY_REFUSED
    );
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));

    // frame 4: the open does nothing (no plan read the scene since the last), another write, a frame that fits
    frame::frame_open(&mut core);
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    write_world(&mut core, moving, 4.0, LOG_ROWS);
    assert_eq!(logged(&mut core, DRAWABLE), 2);
    assert_eq!(begin(&mut core, &capacities(8, 16), 4), Status::Ok);
    let summary = *frame::plan(&mut core);
    assert_eq!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    // `prev_world` is the last planned frame's world, and the refused frame's write is read
    assert_eq!(prev_world(&mut core, moving), matrix(2.0));
    assert_eq!(world(&mut core, moving), matrix(4.0));
    assert_eq!(world(&mut core, other), matrix(7.0));
    let transform = common::group("TRANSFORM");
    let mut got = written(&core, DRAWABLE);
    got.sort();
    let mut want = vec![
        (row(moving) as u32, transform),
        (row(other) as u32, transform),
    ];
    want.sort();
    assert_eq!(got, want);
    assert!(!core.frame.scene.written(DRAWABLE).whole);

    // a refused frame did not change how many rows a log holds: a count past LOG_ROWS is an overflow
    frame::frame_open(&mut core);
    write_world(&mut core, moving, 5.0, LOG_ROWS);
    let log = scene::log_ptr(&mut core.scene, DRAWABLE).cast::<u32>();
    // SAFETY: a log has at least its count.
    unsafe { log.write(LOG_ROWS + 1) };
    assert_eq!(begin(&mut core, &capacities(8, 16), 5), Status::Ok);
    frame::plan(&mut core);
    assert!(core.frame.scene.written(DRAWABLE).whole);
    assert_eq!(diagnostics(&mut core).log_overflows, 1);
}

#[test]
fn a_refused_scene_reserve_keeps_the_table() {
    let mut core = core();
    assert_eq!(begin(&mut core, &capacities(8, 0), 1), Status::Ok);
    let made = scene::try_alloc(&mut core.scene, DRAWABLE);
    write_world(&mut core, made, 6.0, LOG_ROWS);
    let status = refusing_above(1024, || {
        scene::reserve_rows(&mut core.scene, DRAWABLE, 1 << 20)
    });
    assert_eq!(status, Status::MemoryRefused);
    assert_eq!(scene::capacity(&core.scene, DRAWABLE), 8);
    assert_eq!(world(&mut core, made), matrix(6.0));
}
