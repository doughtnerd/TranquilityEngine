//! The diagnostics record's pipeline counts on the core frame (the review's K45, the core's half): `pipelines_pending`,
//! `pipelines_done` and `pipelines_failed` are the core frame's own pipelines, the pipeline manager's
//! (`render_core::pipeline`), as they stand when the record is read. They counted the hybrid frame's cascade
//! pipelines alone, which a core frame never makes, so they read 0 here whatever was being made, and the host put a
//! word of `warm_progress` in their place. On the null device through the interface `render-wasm` uses
//! (`frame::frame_begin`, `frame::plan`, `frame::execute_frame`, `pipeline::warm_request`, `results::diagnostics`),
//! over `gbuffer_host`'s World-less scene.
//!
//! The hybrid frame's counts (the cascade pass's cache, `pipeline_stats`) are `results_records.rs`'
//! (`the_pipeline_counts_are_the_pipeline_caches`): the record holds both, summed.

mod gbuffer_host;

use gbuffer_host::{at_x, common, Host, ViewRow, Watched, VIEWS};
use render_abi::tables::material_surface;
use render_abi::View;
use render_core::{frame, passes, pipeline, Status};

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

/// `frame_begin` and the host's rows, the camera shown on `surface`.
fn begin(host: &mut Host, surface: u32) {
    host.begin();
    let column = View::present_surface.index();
    // SAFETY: `cell` checked the row; the column is a `u32`.
    unsafe { common::cell::<u32>(&mut host.core, VIEWS, column, 0).write(surface) };
}

/// A host whose frames present on a surface of its own, over one whole-canvas camera, in its first frame (begun, not
/// planned).
fn presenting(device: &mut Watched) -> (Host, u32) {
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(WHOLE)];
    let surface = passes::present_surface_attach(&mut host.core.passes, device, Box::new(()));
    assert_ne!(surface, 0);
    let configured = passes::present_surface_configure(
        &mut host.core.passes,
        &mut host.core.graph,
        Some(device),
        surface,
        640,
        360,
    );
    assert_eq!(configured, Status::Ok);
    frame::device_attached(&mut host.core, render_device::Device::epoch(device));
    begin(&mut host, surface);
    (host, surface)
}

/// The record's three counts as the host reads them: pending, done, failed.
fn counts(host: &mut Host) -> [u32; 3] {
    let record = common::diagnostics(&mut host.core);
    [
        record.pipelines_pending,
        record.pipelines_done,
        record.pipelines_failed,
    ]
}

/// Frames until the record says nothing is pending (at most 40); the counts after each.
fn settle(host: &mut Host, device: &mut Watched, surface: u32, first_begun: bool) -> Vec<[u32; 3]> {
    let mut seen = Vec::new();
    for number in 0..40 {
        if number > 0 || !first_begun {
            begin(host, surface);
        }
        host.plan();
        assert_eq!(frame::execute_frame(&mut host.core, device, surface), Status::Ok);
        seen.push(counts(host));
        if seen.last().unwrap()[0] == 0 {
            break;
        }
    }
    seen
}

#[test]
fn the_pipeline_counts_are_the_core_frames_own_pipelines_while_they_are_made_and_after() {
    let mut device = Watched::new();
    let (mut host, surface) = presenting(&mut device);
    assert_eq!(counts(&mut host), [0, 0, 0], "a core that was asked for nothing");
    let material = host.material(material_surface::OPAQUE, 0);
    let mesh = host.cube(&mut device);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));

    // the frame whose passes ask for their pipelines leaves them pending; frames later every one is done
    let seen = settle(&mut host, &mut device, surface, true);
    assert!(seen[0][0] > 0, "pending after the frame that asked: {seen:?}");
    assert!(seen.len() > 1, "{seen:?}");
    let made = *seen.last().unwrap();
    assert_eq!(made[0], 0, "{seen:?}");
    assert_eq!(made[2], 0, "{seen:?}");
    // every key that was ever pending is done: none is lost on the way (a pass may ask for more in a later frame),
    // and done never falls
    assert!(made[1] >= seen[0][0], "{seen:?}");
    assert!(seen.windows(2).all(|w| w[1][1] >= w[0][1]), "{seen:?}");
    assert!(seen.iter().all(|c| c[0] + c[1] <= made[1]), "{seen:?}");
    // they are the manager's own, not the hybrid frame's cascade cache (which a core frame leaves empty)
    assert_eq!(&made, host.core.pipeline.pipelines.stats());
    // SAFETY: three counters, as the entry point says.
    let cascade = unsafe { passes::pipeline_stats(&mut host.core.passes).cast::<[u32; 3]>().read() };
    assert_eq!(cascade, [0, 0, 0]);

    // a batch of another variant: the frame that first draws it asks for its pipelines, and the record says so at
    // once, before the frame after has made them
    let cutout = host.material(material_surface::CUTOUT, 0);
    let mesh = host.cube(&mut device);
    let cutout = host.batch(mesh, cutout);
    host.drawable(cutout, at_x(3.0));
    let more = settle(&mut host, &mut device, surface, false);
    assert!(more[0][0] > 0, "{more:?}");
    let all = *more.last().unwrap();
    assert_eq!((all[0], all[2]), (0, 0));
    assert!(all[1] > made[1]);
}

#[test]
fn a_key_asked_for_between_frames_is_pending_at_once_and_a_key_no_pass_owns_is_counted_failed() {
    let mut device = Watched::new();
    let (mut host, surface) = presenting(&mut device);
    let settled = *settle(&mut host, &mut device, surface, true).last().unwrap();
    assert_eq!((settled[0], settled[2]), (0, 0));

    // the warm-up asks for a key behind a loading screen: no frame has serviced the manager since, and the host that
    // reads the record now must not read "nothing left to make"
    let no_pass_owns_it = 0x7f00_0001u32;
    assert_eq!(
        pipeline::warm_request(&mut host.core.pipeline, &no_pass_owns_it.to_le_bytes()),
        Status::Ok
    );
    assert_eq!(counts(&mut host), [1, settled[1], 0]);

    // the frames that follow find no pass to make it: failed, and no longer pending
    let after = *settle(&mut host, &mut device, surface, false).last().unwrap();
    assert_eq!(after, [0, settled[1], 1]);
}
