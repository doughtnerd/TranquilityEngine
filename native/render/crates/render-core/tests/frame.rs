//! A frame through the interface `render-wasm` uses (`render_core::frame`): what `frame_begin` latches and reserves,
//! what `plan` returns, the stage timers, and `execute` on the recording device.

use std::cell::Cell;

use render_core::{
    frame, frame_flags, plan_flags, Capacities, Core, FrameSettings, PlanSummary, Stage, Status,
};
use render_null::NullDevice;

thread_local! {
    /// The test clock: each read is 250 microseconds after the one before.
    static NOW: Cell<u64> = const { Cell::new(0) };
}

fn ticking_clock() -> u64 {
    NOW.with(|now| {
        now.set(now.get() + 250);
        now.get()
    })
}

fn still_clock() -> u64 {
    0
}

#[test]
fn the_summary_names_the_frame_the_settings_gave() {
    let mut core = Core::new(&[], still_clock).unwrap();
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
    let summary = *frame::plan(&mut core);
    assert_eq!(
        summary,
        PlanSummary {
            frame: 41,
            view_count: 2,
            pass_count: 9,
            ..PlanSummary::default()
        }
    );
}

#[test]
fn a_full_resync_is_acknowledged_in_the_summary_of_its_frame_only() {
    let mut core = Core::new(&[], still_clock).unwrap();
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
    assert_eq!(frame::plan(&mut core).flags, 0);
}

#[test]
fn frame_begin_grows_the_arena_to_the_capacity_and_never_shrinks_it() {
    let mut core = Core::new(&[], still_clock).unwrap();
    assert!(core.frame.arena.is_empty());
    assert!(core.frame.arena.ptr().is_null());

    let capacities = Capacities {
        arena_bytes: 1000,
        ..Capacities::default()
    };
    frame::frame_begin(&mut core, &capacities, &FrameSettings::default());
    assert_eq!(core.frame.capacities, capacities);
    // whole 64-byte lines, starting on one
    assert_eq!(core.frame.arena.len(), 1024);
    assert_eq!(core.frame.arena.ptr() as usize % 64, 0);

    frame::frame_begin(&mut core, &Capacities::default(), &FrameSettings::default());
    assert_eq!(core.frame.arena.len(), 1024);
}

#[test]
fn a_stage_timer_adds_the_clock_between_its_start_and_its_end_and_plan_clears_it() {
    let mut core = Core::new(&[], ticking_clock).unwrap();
    frame::frame_begin(&mut core, &Capacities::default(), &FrameSettings::default());

    // a stage in two pieces: each is one clock step long
    for _ in 0..2 {
        let started = core.frame.now_micros();
        core.frame.stage_end(Stage::Cull, started);
    }
    let started = core.frame.now_micros();
    core.frame.stage_end(Stage::Casters, started);
    assert_eq!(core.frame.summary.stage_us, [0, 0, 500, 0, 0, 250]);

    // the stub stages time nothing, so the next plan's timers are all zero again
    assert_eq!(frame::plan(&mut core).stage_us, [0; 6]);
}

#[test]
fn execute_polls_the_device_and_ends_its_frame() {
    let mut core = Core::new(&[], still_clock).unwrap();
    let mut device = NullDevice::new();
    frame::frame_begin(&mut core, &Capacities::default(), &FrameSettings::default());
    frame::plan(&mut core);
    // the passes are a stub until task P7b: the status says so, and the device's frame still ends
    assert_eq!(
        frame::execute(&mut core, &mut device),
        Status::NotImplemented
    );
    assert_eq!(device.log().frames, 1);
    assert!(device.log().passes.is_empty());
}
