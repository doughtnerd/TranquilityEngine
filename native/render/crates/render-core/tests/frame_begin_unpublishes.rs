//! What a stage published lasts until the next `frame_begin`, no longer: `frame_begin` clears it before any reserve
//! (a reserve that grows a block moves it), so a reader between `frame_begin` and `plan` finds the empty value, as
//! before the first plan; and `execute_frame` draws only a frame `plan` ran over.

mod lights_host;

use lights_host::*;
use render_abi::frame_flags;
use render_core::{frame, Capacities, Core, Status};
use render_null::NullDevice;

/// A core that planned a frame with the light stage on, from a case that lists lights.
fn lit() -> Core {
    let case = cases()
        .into_iter()
        .find(|c| !c.lights.is_empty())
        .expect("a case with lights");
    let mut core = core();
    load_with(&mut core, &case, frame_flags::LIGHTS);
    frame::plan(&mut core);
    assert!(core.frame.lights.views > 0);
    assert!(
        !core.frame.lights.lights.is_empty(),
        "the stage listed lights"
    );
    core
}

/// Capacities the light stage's blocks do not fit in: every reserve below grows, so they move.
fn grown(core: &Core) -> Capacities {
    let c = core.frame.capacities;
    Capacities {
        drawables: c.drawables * 4,
        lights: c.lights * 4,
        probes: c.probes * 4,
        fog_volumes: c.fog_volumes * 4,
        ..c
    }
}

#[test]
fn frame_begin_clears_what_the_stages_published_before_it_grows_them() {
    let mut core = lit();
    let capacities = grown(&core);
    let mut settings = core.frame.settings;
    settings.frame = 2;
    assert_eq!(
        frame::frame_begin(&mut core, &capacities, &settings),
        Status::Ok
    );
    // until the next plan: every column empty, every count zero, as before the first plan
    let lights = core.frame.lights;
    assert_eq!(lights.views, 0);
    assert!(lights.lights.is_empty());
    assert!(lights.light_first.is_empty());
    assert!(lights.cluster_ranges.is_empty());
    assert!(lights.probe_of.is_empty());
    assert_eq!(core.frame.cull.rows, 0);
    assert_eq!(core.frame.scene.rows(1), 0);
    frame::plan(&mut core);
    assert!(core.frame.lights.views > 0, "the plan publishes again");
}

#[test]
fn execute_frame_draws_only_a_frame_plan_ran_over() {
    let mut core = lit();
    let mut device = NullDevice::new();
    assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
    assert_eq!(device.log().frames, 1);

    // begun, not planned: polled, nothing drawn, the device's frame not ended
    let (capacities, mut settings) = (core.frame.capacities, core.frame.settings);
    settings.frame = 2;
    assert_eq!(
        frame::frame_begin(&mut core, &capacities, &settings),
        Status::Ok
    );
    assert_eq!(
        frame::execute_frame(&mut core, &mut device, 0),
        Status::NotReady
    );
    assert_eq!(device.log().polls, 2);
    assert_eq!(device.log().frames, 1);
    frame::plan(&mut core);
    assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
    assert_eq!(device.log().frames, 2);

    // refused (more view rows than the capacities hold) and planned: still not a frame
    settings.frame = 3;
    settings.view_count = (capacities.views + 1) as u16;
    assert_eq!(
        frame::frame_begin(&mut core, &capacities, &settings),
        Status::BadArgument
    );
    frame::plan(&mut core);
    assert_eq!(
        frame::execute_frame(&mut core, &mut device, 0),
        Status::NotReady
    );
    assert_eq!(device.log().frames, 2);
}

#[test]
fn the_hybrid_frames_seams_draw_nothing_between_frame_begin_and_plan() {
    // The seams read the scene's tables through what the scene published: between frame_begin and plan they answer
    // as they did before this change for tables that moved, Ok with no cascade pass planned, and draw nothing.
    let mut core = lit();
    let mut device = NullDevice::new();
    let (capacities, mut settings) = (grown(&core), core.frame.settings);
    settings.frame = 2;
    assert_eq!(
        frame::frame_begin(&mut core, &capacities, &settings),
        Status::Ok
    );
    for seam in [
        render_abi::tables::seam::CASCADES_BEFORE,
        render_abi::tables::seam::CASCADES_AFTER,
    ] {
        assert_eq!(
            frame::execute_seam(&mut core, &mut device, seam, 0),
            Status::Ok
        );
    }
    assert!(device.log().passes.is_empty());
}
