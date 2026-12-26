//! Task S1: the core frame's draws and triangles (`PlanSummary.draw_calls`, `.triangles`, which the host reads after
//! `execute_frame` for `Graphics.frameStats.drawCalls` and `.triangles`) mean what Babylon's mean: the device draws the
//! frame issued, every pass, one a draw command whatever its instances, and their triangles, every instance counted
//! (`render_core::passes::Drawn`). On the null device through the interface `render-wasm` uses (`frame::frame_begin`,
//! `frame::plan`, `frame::execute_frame`), over `gbuffer_host`'s World-less scene; the summary is read as the host
//! reads it, from the record's bytes (`FrameContext::summary_bytes`, the address `plan()` returns).
//!
//! The cascades' draws are `shadows_pass.rs`' (`the_summary_counts_the_cascade_draws_with_the_scene_passes`).

mod gbuffer_host;

use gbuffer_host::{at_x, common, Host, ViewRow, Watched, VIEWS};
use render_abi::tables::{frame_flags, material_surface, plan_flags};
use render_abi::{PlanSummary, View, WireRecord};
use render_core::{frame, passes, FrameSettings, Status};
use render_null::DrawLog;

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
/// A cube's triangles: 36 indices.
const CUBE: u32 = 12;

/// The summary as the host reads it after `execute_frame`: `(draw_calls, triangles)`.
fn counts(host: &Host) -> (u32, u32) {
    let summary = PlanSummary::decode(host.core.frame.summary_bytes()).expect("the summary");
    (summary.draw_calls, summary.triangles)
}

/// What the null device recorded in `log`, every pass: `(draws, triangles)` (each draw's count / 3 times its
/// instances; every pipeline of the core draws triangle lists).
fn recorded(log: &DrawLog) -> (u32, u32) {
    let draws = log.passes.iter().flat_map(|pass| pass.draws.iter());
    let triangles = draws
        .clone()
        .map(|draw| draw.count / 3 * draw.instance_count)
        .sum();
    (draws.count() as u32, triangles)
}

/// Each pass's draws in `log`, by label, in order: `(label, draws, triangles)`.
fn by_pass(log: &DrawLog) -> Vec<(String, usize, u32)> {
    log.passes
        .iter()
        .filter(|pass| !pass.draws.is_empty())
        .map(|pass| {
            let triangles = pass
                .draws
                .iter()
                .map(|draw| draw.count / 3 * draw.instance_count)
                .sum();
            (pass.label.clone(), pass.draws.len(), triangles)
        })
        .collect()
}

/// A host whose frames present on a surface of its own (as the product's do: present is the graph's root), over one
/// whole-canvas camera, in its first frame (begun, not planned).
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

/// `frame_begin` and the host's rows (`Host::begin`), the camera shown on `surface` (as `frame/present.ts` writes
/// `View.present_surface`).
fn begin(host: &mut Host, surface: u32) {
    host.begin();
    let column = View::present_surface.index();
    // SAFETY: `cell` checked the row; the column is a `u32`.
    unsafe { common::cell::<u32>(&mut host.core, VIEWS, column, 0).write(surface) };
}

/// Plans and executes the frame begun, on `surface`: `execute_frame`'s status.
fn end(host: &mut Host, device: &mut Watched, surface: u32) -> Status {
    host.plan();
    frame::execute_frame(&mut host.core, device, surface)
}

/// A whole frame on `surface`, which must draw: the device's log of it.
fn whole(host: &mut Host, device: &mut Watched, surface: u32) -> DrawLog {
    begin(host, surface);
    assert_eq!(end(host, device, surface), Status::Ok);
    device.inner.take_log()
}

#[test]
fn a_frame_counts_the_draws_and_triangles_of_every_pass_that_drew_them() {
    let mut device = Watched::new();
    let (mut host, surface) = presenting(&mut device);
    // two opaque cubes of one batch (one instanced draw of two) and a third of another mesh (a draw of its own)
    let material = host.material(material_surface::OPAQUE, 0);
    let first = host.cube(&mut device);
    let shared = host.batch(first, material);
    host.drawable(shared, at_x(-2.0));
    host.drawable(shared, at_x(0.0));
    let second = host.cube(&mut device);
    let alone = host.batch(second, material);
    host.drawable(alone, at_x(2.0));
    // the layouts, then the keys, then the draws
    assert_eq!(end(&mut host, &mut device, surface), Status::Ok);
    for _ in 0..3 {
        whole(&mut host, &mut device, surface);
    }

    let log = whole(&mut host, &mut device, surface);
    // geometry: 2 draws (2 instances of 12, 1 of 12) = 36 triangles; colour: the same 2 draws again (the one whole
    // view's background is the pass's clear, no fill) = 36; tone map: 1 fullscreen triangle for the view; present: 1
    // fullscreen triangle for the view. No light casts: no shadow pass draws.
    assert_eq!(
        by_pass(&log),
        [
            ("gbuffer/draw/scene".to_string(), 2, 3 * CUBE),
            ("colour/draw/scene".to_string(), 2, 3 * CUBE),
            ("tonemap/draw/finish".to_string(), 1, 1),
            ("present/canvas/surface".to_string(), 1, 1),
        ]
    );
    assert_eq!(counts(&host), (6, 6 * CUBE + 2));
    assert_eq!(counts(&host), recorded(&log));
}

#[test]
fn a_frame_whose_pipelines_are_not_ready_counts_the_draws_it_issued() {
    let mut device = Watched::new();
    let (mut host, surface) = presenting(&mut device);
    let material = host.material(material_surface::OPAQUE, 0);
    let mesh = host.cube(&mut device);
    let opaque = host.batch(mesh, material);
    host.drawable(opaque, at_x(0.0));
    let mut seen = Vec::new();
    for number in 1..=6 {
        if number == 4 {
            // a batch of another variant: its pipelines are asked for this frame, and its draws skipped until ready
            let mesh = host.cube(&mut device);
            let cutout = host.material(material_surface::CUTOUT, 0);
            let cutout = host.batch(mesh, cutout);
            host.drawable(cutout, at_x(3.0));
        }
        if number > 1 {
            begin(&mut host, surface);
        }
        assert_eq!(end(&mut host, &mut device, surface), Status::Ok);
        let log = device.inner.take_log();
        assert_eq!(counts(&host), recorded(&log), "frame {number}");
        seen.push(counts(&host));
    }
    // frame 1 makes the layouts and asks for the keys: nothing drawn. Frame 2: the tone map's and present's pipelines
    // are ready (a fullscreen triangle each), the scene passes' not yet (their cube skipped, not counted). Frame 3
    // draws the cube in the geometry and colour passes too; frame 4's cutout waits for its pipelines (skipped in both
    // scene passes) and is drawn from frame 5.
    let fullscreen = (2, 2);
    let drawn = (4, 2 * CUBE + 2);
    let with_cutout = (6, 4 * CUBE + 2);
    assert_eq!(
        seen,
        [(0, 0), fullscreen, drawn, drawn, with_cutout, with_cutout]
    );
}

#[test]
fn a_refused_frame_counts_nothing_after_a_frame_that_drew() {
    let mut device = Watched::new();
    let (mut host, surface) = presenting(&mut device);
    let material = host.material(material_surface::OPAQUE, 0);
    let mesh = host.cube(&mut device);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    assert_eq!(end(&mut host, &mut device, surface), Status::Ok);
    for _ in 0..3 {
        whole(&mut host, &mut device, surface);
    }
    assert_eq!(counts(&host), (4, 2 * CUBE + 2));

    // settings that count more views than the capacities hold: `frame_begin` refuses the frame (R35)
    let settings = FrameSettings {
        frame: 100,
        flags: frame_flags::CORE_FRAME,
        view_count: host.capacities.views as u16 + 1,
        ..FrameSettings::default()
    };
    assert_ne!(
        frame::frame_begin(&mut host.core, &host.capacities, &settings),
        Status::Ok
    );
    frame::plan(&mut host.core);
    assert_eq!(
        frame::execute_frame(&mut host.core, &mut device, surface),
        Status::NotReady
    );
    let summary = PlanSummary::decode(host.core.frame.summary_bytes()).unwrap();
    assert_ne!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    assert_eq!(counts(&host), (0, 0));
}
