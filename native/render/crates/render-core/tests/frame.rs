//! Tests of the frame's own contract. A stage's task writes its own test file; it does not edit this one.
//!
//! A frame through the interface `render-wasm` uses (`render_core::frame`): what `frame_begin` latches and reserves,
//! a refused `frame_begin` (ruling R35), the fields of the summary `plan` itself writes, the stage timers, and
//! `execute` ending the device's frame. Nothing here depends on what a stage does with its rows: every assertion
//! holds for a stub stage and for a finished one.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::{
    frame, frame_flags, plan_flags, Capacities, Core, FrameSettings, PlanSummary, Stage, Status,
};
use render_null::NullDevice;

thread_local! {
    /// The test clock's time, in microseconds.
    static NOW: Cell<u64> = const { Cell::new(0) };
    /// How far each read of the test clock moves it. 0: time stands still.
    static STEP: Cell<u64> = const { Cell::new(0) };
    /// The largest allocation this thread is given; a larger one is refused.
    static LARGEST: Cell<usize> = const { Cell::new(usize::MAX) };
}

/// The host's clock in these tests: each read is `STEP` microseconds after the one before.
fn clock() -> u64 {
    NOW.with(|now| {
        now.set(now.get() + STEP.with(Cell::get));
        now.get()
    })
}

/// The system allocator, refusing what the running test told it to: how a test makes `frame_begin` meet a host that
/// is out of memory.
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

fn arena_of(bytes: u32) -> Capacities {
    Capacities {
        arena_bytes: bytes,
        ..Capacities::default()
    }
}

#[test]
fn the_summary_names_the_frame_the_settings_gave() {
    let mut core = Core::new(&[], clock).unwrap();
    let settings = FrameSettings {
        frame: 41,
        view_count: 2,
        pass_count: 9,
        ..FrameSettings::default()
    };
    assert_eq!(
        frame::frame_begin(&mut core, &Capacities::default(), &settings),
        Status::Ok
    );
    assert_eq!(core.frame.settings, settings);

    // the fields `plan` itself writes; the others are the stages'
    let summary = *frame::plan(&mut core);
    assert_eq!(summary.frame, 41);
    assert_eq!(summary.view_count, 2);
    assert_eq!(summary.pass_count, 9);
    assert_eq!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    assert_eq!(summary.flags & plan_flags::FULL_RESYNC_DONE, 0);
}

#[test]
fn a_full_resync_is_acknowledged_in_the_summary_of_its_frame_only() {
    let mut core = Core::new(&[], clock).unwrap();
    let resync = FrameSettings {
        frame: 1,
        flags: frame_flags::FULL_RESYNC,
        ..FrameSettings::default()
    };
    frame::frame_begin(&mut core, &Capacities::default(), &resync);
    assert_eq!(
        frame::plan(&mut core).flags & plan_flags::FULL_RESYNC_DONE,
        plan_flags::FULL_RESYNC_DONE
    );

    let next = FrameSettings {
        frame: 2,
        ..FrameSettings::default()
    };
    frame::frame_begin(&mut core, &Capacities::default(), &next);
    assert_eq!(
        frame::plan(&mut core).flags & plan_flags::FULL_RESYNC_DONE,
        0
    );
}

#[test]
fn frame_begin_grows_the_arena_to_the_capacity_and_never_shrinks_it() {
    let mut core = Core::new(&[], clock).unwrap();
    assert!(core.frame.arena.ptr().is_null());

    let capacities = arena_of(1000);
    assert_eq!(
        frame::frame_begin(&mut core, &capacities, &FrameSettings::default()),
        Status::Ok
    );
    assert_eq!(core.frame.capacities, capacities);
    let arena = core.frame.arena.ptr();
    assert!(!arena.is_null());
    // the block starts on a 64-byte line, and all of what was asked for is the caller's to write
    assert_eq!(arena as usize % 64, 0);
    // SAFETY: `frame_begin` reserved at least `arena_bytes` at `arena`, and nothing else reads it in this test.
    let block = unsafe { std::slice::from_raw_parts_mut(arena, 1000) };
    block.fill(0xA5);
    assert!(block.iter().all(|&byte| byte == 0xA5));

    // `plan` and `execute` leave it where it is
    frame::plan(&mut core);
    frame::execute(&mut core, &mut NullDevice::new());
    assert_eq!(core.frame.arena.ptr(), arena);

    // a frame that asks for less keeps the block: it allocates nothing, so it succeeds with every allocation refused
    let smaller = arena_of(0);
    let status = refusing_above(0, || {
        frame::frame_begin(&mut core, &smaller, &FrameSettings::default())
    });
    assert_eq!(status, Status::Ok);
    assert_eq!(core.frame.capacities, smaller);
    assert_eq!(core.frame.arena.ptr(), arena);

    // and so does a frame that asks for the same again
    let status = refusing_above(0, || {
        frame::frame_begin(&mut core, &capacities, &FrameSettings::default())
    });
    assert_eq!(status, Status::Ok);
    assert_eq!(core.frame.arena.ptr(), arena);
}

/// Ruling R35.
#[test]
fn a_refused_frame_begin_skips_the_frame() {
    let mut core = Core::new(&[], clock).unwrap();
    // every read of the clock moves it, so a stage that ran and timed itself would show in the summary
    STEP.with(|step| step.set(250));

    // a frame that fits, with a timer left in its summary
    let fits = arena_of(4096);
    let first = FrameSettings {
        frame: 1,
        ..FrameSettings::default()
    };
    assert_eq!(frame::frame_begin(&mut core, &fits, &first), Status::Ok);
    frame::plan(&mut core);
    let started = core.frame.now_micros();
    core.frame.stage_end(Stage::Cull, started);
    let arena = core.frame.arena.ptr();

    // the next frame asks for more than the host has
    let too_large = arena_of(1 << 20);
    let second = FrameSettings {
        frame: 2,
        flags: frame_flags::FULL_RESYNC,
        view_count: 2,
        pass_count: 9,
        ..FrameSettings::default()
    };
    let status = refusing_above(64 * 1024, || {
        frame::frame_begin(&mut core, &too_large, &second)
    });
    assert_eq!(status, Status::MemoryRefused);
    // the arena keeps what it had
    assert_eq!(core.frame.arena.ptr(), arena);

    // `plan` runs no stage: the summary is the frame number and the flag, and nothing else. No views, no passes, no
    // timers, and the resync the settings asked for is not acknowledged, because it was not done.
    let summary = *frame::plan(&mut core);
    assert_eq!(
        summary,
        PlanSummary {
            frame: 2,
            flags: plan_flags::MEMORY_REFUSED,
            ..PlanSummary::default()
        }
    );
    // asked again, it says the same
    assert_eq!(*frame::plan(&mut core), summary);

    // the next frame that fits is a frame again, and it does the resync
    let third = FrameSettings { frame: 3, ..second };
    assert_eq!(frame::frame_begin(&mut core, &fits, &third), Status::Ok);
    let summary = *frame::plan(&mut core);
    assert_eq!(summary.frame, 3);
    assert_eq!(summary.view_count, 2);
    assert_eq!(summary.pass_count, 9);
    assert_eq!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    assert_eq!(
        summary.flags & plan_flags::FULL_RESYNC_DONE,
        plan_flags::FULL_RESYNC_DONE
    );
}

#[test]
fn a_stage_timer_adds_the_clock_between_its_start_and_its_end_and_plan_clears_it() {
    let mut core = Core::new(&[], clock).unwrap();
    frame::frame_begin(&mut core, &Capacities::default(), &FrameSettings::default());

    // a stage in two pieces: each is one clock step long
    STEP.with(|step| step.set(250));
    for _ in 0..2 {
        let started = core.frame.now_micros();
        core.frame.stage_end(Stage::Cull, started);
    }
    let started = core.frame.now_micros();
    core.frame.stage_end(Stage::Casters, started);
    assert_eq!(core.frame.summary.stage_us, [0, 0, 500, 0, 0, 250]);

    // time stands still while the next plan runs, so whatever its stages time adds nothing: what is left is what
    // `plan` kept of the timers above, which is nothing
    STEP.with(|step| step.set(0));
    assert_eq!(frame::plan(&mut core).stage_us, [0; 6]);
}

#[test]
fn execute_ends_the_devices_frame() {
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    for frame in 1..=2 {
        let settings = FrameSettings {
            frame,
            ..FrameSettings::default()
        };
        frame::frame_begin(&mut core, &Capacities::default(), &settings);
        frame::plan(&mut core);
        // what the passes draw, and the status they return, are theirs; the device's frame ends either way
        frame::execute(&mut core, &mut device);
        assert_eq!(device.log().frames, frame);
    }
}
