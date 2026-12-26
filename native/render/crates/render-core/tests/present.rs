//! The core frame's present (task D23), through the interface `render-wasm` uses: the present surface's attach,
//! configure and release (`passes::present_surface_*`, the exports' bodies), the view rows the host writes at the
//! addresses `table_column_ptr` gives, and `frame::execute_frame` on the null device, whose log shows what was drawn and
//! presented.

mod common;

use common::{cell, clock};
use render_abi::View;
use render_core::graph::names;
use render_core::{frame, passes, Capacities, Core, FrameSettings, Status};
use render_device::{ColorLoad, Device, PresentMode, TextureFormat};
use render_null::{MadeKind, NullDevice};

const VIEW: u32 = 7;
const PASS: &str = "present/canvas/surface";

/// A view the host writes: its rectangle on the canvas (fractions, from the bottom left) and the surface it is shown on.
#[derive(Clone, Copy)]
struct Shown {
    rect: [f32; 4],
    surface: u32,
}

fn capacities() -> Capacities {
    Capacities {
        views: 4,
        ..Capacities::default()
    }
}

/// One frame: `frame_begin` with `views` view rows written as the planner writes them, `plan`, then `execute_frame` on
/// `surface`.
fn frame_with(core: &mut Core, device: &mut NullDevice, number: u32, views: &[Shown], surface: u32) -> Status {
    let settings = FrameSettings {
        frame: number,
        view_count: views.len() as u16,
        ..FrameSettings::default()
    };
    assert_eq!(frame::frame_begin(core, &capacities(), &settings), Status::Ok);
    for (row, view) in views.iter().enumerate() {
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe {
            cell::<[f32; 4]>(core, VIEW, View::rect.index(), row).write(view.rect);
            cell::<u32>(core, VIEW, View::present_surface.index(), row).write(view.surface);
        }
    }
    frame::plan(core);
    frame::execute_frame(core, device, surface)
}

/// A core and a device with one present surface attached and configured at `width` × `height`.
fn attached(width: u32, height: u32) -> (Core, NullDevice, u32) {
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    let surface = passes::present_surface_attach(&mut core.passes, &mut device, Box::new(()));
    assert_ne!(surface, 0);
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), surface, width, height),
        Status::Ok
    );
    (core, device, surface)
}

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];

#[test]
fn each_frame_presents_once_with_one_draw_a_camera_shown_on_the_surface() {
    let (mut core, mut device, surface) = attached(640, 360);
    let views = [
        Shown { rect: LEFT, surface },
        // a render texture's camera: shown on no surface
        Shown { rect: WHOLE, surface: 0 },
        Shown { rect: RIGHT, surface },
        // shown here, and covering no pixel
        Shown { rect: [0.25, 0.25, 0.0, 0.5], surface },
    ];
    for number in 1..=3 {
        assert_eq!(frame_with(&mut core, &mut device, number, &views, surface), Status::Ok);
    }
    let log = device.log();
    let presents: Vec<_> = log.passes.iter().filter(|pass| pass.label == PASS).collect();
    assert_eq!(presents.len(), 3, "one present pass a frame");
    // the surface's texture of each frame, cleared to opaque black and stored, then presented by the frame's end
    assert_eq!(log.presents.len(), 3, "the surface acquired and presented each frame");
    for (pass, presented) in presents.iter().zip(&log.presents) {
        assert_eq!(pass.color, [presented.view]);
        assert_eq!(pass.color_load, [ColorLoad::Clear([0.0, 0.0, 0.0, 1.0])]);
        assert_eq!(pass.color_store, [true]);
        assert_eq!(pass.depth, None);
        assert!(pass.submitted);
        assert_eq!((presented.desc.width, presented.desc.height), (640, 360));
        assert_eq!(presented.desc.format, TextureFormat::Bgra8Unorm, "the device's format");
        assert_eq!(presented.desc.present_mode, PresentMode::Fifo);
    }
    // the first frame asks for the pipeline, which is pending until the next poll: its draws are skipped, the clear
    // still presents; from the second, one fullscreen triangle a camera shown on the surface
    assert!(presents[0].draws.is_empty());
    for pass in &presents[1..] {
        assert_eq!(pass.draws.len(), 2, "the left and right cameras");
        for draw in &pass.draws {
            assert_eq!((draw.first, draw.count, draw.instance_count), (0, 3, 1));
            assert!(draw.index_format.is_none());
        }
        // each camera's triangle in its own rectangle of the canvas, in pixels from the top left
        let rects: Vec<_> = pass.draws.iter().map(|draw| (draw.viewport, draw.scissor)).collect();
        assert_eq!(
            rects,
            [
                (Some([0.0, 0.0, 320.0, 360.0, 0.0, 1.0]), Some([0, 0, 320, 360])),
                (Some([320.0, 0.0, 320.0, 360.0, 0.0, 1.0]), Some([320, 0, 320, 360])),
            ]
        );
    }
    // after the tone map, last of the frame's passes
    let order: Vec<&str> = log.passes.iter().map(|pass| pass.label.as_str()).collect();
    assert_eq!(&order[order.len() - 2..], ["tonemap/draw/finish", PASS]);
    // the pipeline: the surface's format, the decode-free entry, no depth, the finish's layout
    let pipeline = device.pipeline(presents[1].draws[0].pipeline).expect("made");
    assert_eq!(pipeline.label, "present/canvas/bgra8unorm");
    assert_eq!(pipeline.color_formats, [TextureFormat::Bgra8Unorm]);
    assert_eq!(pipeline.fragment_entry.as_deref(), Some("fs_main"));
    assert_eq!(pipeline.depth, None);
    assert_eq!(pipeline.layouts.len(), 1);
    // its bind group reads the finish the tone map wrote
    let group = presents[1].draws[0].bind_groups[0];
    let finish = log
        .passes
        .iter()
        .find(|pass| pass.label == "tonemap/draw/finish")
        .map(|pass| pass.color[0])
        .unwrap();
    let entries = device.bind_group(group).expect("live");
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].resource, render_device::BindingResource::TextureView(finish));
    // present's pipeline made once, beside the tone map's one
    assert_eq!(log.made_of(MadeKind::Pipeline).count(), 2);
}

#[test]
fn the_skipped_draws_are_counted() {
    let (mut core, mut device, surface) = attached(320, 200);
    let views = [Shown { rect: LEFT, surface }, Shown { rect: RIGHT, surface }];
    assert_eq!(frame_with(&mut core, &mut device, 1, &views, surface), Status::Ok);
    // the next plan publishes the frame before's counts
    assert_eq!(frame_with(&mut core, &mut device, 2, &views, surface), Status::Ok);
    // the count is the frame's, every pass together: the tone map's two draws and present's wait the same frame (both
    // layouts are made in the passes' `begin`, before the pipelines are serviced, so both keys are asked for in frame 1)
    assert_eq!(
        core.frame.pipeline.skipped_draws, 4,
        "both cameras' draws of the first frame, in the tone map and in present"
    );
    assert_eq!(frame_with(&mut core, &mut device, 3, &views, surface), Status::Ok);
    assert_eq!(core.frame.pipeline.skipped_draws, 0, "none of the second frame");
}

#[test]
fn the_surfaces_size_is_the_frames_and_a_resize_reconfigures_once_and_the_next_frame_is_at_the_new_size() {
    let (mut core, mut device, surface) = attached(640, 360);
    let views = [Shown { rect: WHOLE, surface }];
    assert_eq!(frame_with(&mut core, &mut device, 1, &views, surface), Status::Ok);
    assert_eq!(core.graph.surface_size(), [640, 360]);
    let finish = core.graph.texture(names::FINISH).expect("the finish");
    let made = device.texture(finish.texture).unwrap();
    assert_eq!((made.width, made.height), (640, 360));

    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), surface, 800, 450),
        Status::Ok
    );
    assert_eq!(frame_with(&mut core, &mut device, 2, &views, surface), Status::Ok);
    let finish = core.graph.texture(names::FINISH).expect("the finish");
    let made = device.texture(finish.texture).unwrap();
    assert_eq!((made.width, made.height), (800, 450), "the next frame's targets have the new size");
    let presented = device.log().presents.last().unwrap();
    assert_eq!((presented.desc.width, presented.desc.height), (800, 450));
    // a steady frame after it configures nothing and remakes nothing
    let textures = device.log().made_of(MadeKind::Texture).count();
    assert_eq!(frame_with(&mut core, &mut device, 3, &views, surface), Status::Ok);
    assert_eq!(device.log().made_of(MadeKind::Texture).count(), textures);
}

#[test]
fn the_targets_are_made_at_the_size_of_the_surface_the_frame_presents_on() {
    // Two surfaces of two sizes, configured in turn: each frame's targets follow the surface it names, not the last
    // configured.
    let (mut core, mut device, small) = attached(320, 200);
    let large = passes::present_surface_attach(&mut core.passes, &mut device, Box::new(()));
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), large, 800, 600),
        Status::Ok
    );
    for (number, surface, size) in [(1, small, (320, 200)), (2, large, (800, 600)), (3, small, (320, 200))] {
        let views = [Shown { rect: WHOLE, surface }];
        assert_eq!(frame_with(&mut core, &mut device, number, &views, surface), Status::Ok);
        let finish = core.graph.texture(names::FINISH).expect("the finish");
        let made = device.texture(finish.texture).unwrap();
        assert_eq!((made.width, made.height), size, "frame {number}");
        let presented = device.log().presents.last().unwrap();
        assert_eq!((presented.desc.width, presented.desc.height), size);
    }
}

#[test]
fn a_frame_with_no_surface_or_another_presents_nothing() {
    let (mut core, mut device, surface) = attached(320, 200);
    let views = [Shown { rect: WHOLE, surface }];
    assert_eq!(frame_with(&mut core, &mut device, 1, &views, 0), Status::Ok);
    assert_eq!(frame_with(&mut core, &mut device, 2, &views, surface + 7), Status::Ok);
    let log = device.log();
    assert!(log.passes.iter().all(|pass| pass.label != PASS));
    assert!(log.presents.is_empty());
    // the targets are still made, at the configured size
    assert!(log.passes.iter().any(|pass| pass.label == "tonemap/draw/finish"));
}

#[test]
fn a_replaced_device_makes_the_surface_again_and_never_gets_an_id_of_the_one_before() {
    let (mut core, mut old, first) = attached(320, 200);
    let views = [Shown { rect: WHOLE, surface: first }];
    for number in 1..=2 {
        assert_eq!(frame_with(&mut core, &mut old, number, &views, first), Status::Ok);
    }
    assert_eq!(old.log().presents.len(), 2);

    // the replacement hands out ids from 1 again: another surface attached there takes the number the first one's id
    // had on the old device
    let mut new = NullDevice::new();
    assert_ne!(old.epoch(), new.epoch());
    let second = passes::present_surface_attach(&mut core.passes, &mut new, Box::new(()));
    assert_ne!(second, 0);
    assert_ne!(second, first);
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut new), second, 320, 200),
        Status::Ok
    );
    // releasing the first handle on the new device destroys nothing of the new device's
    assert_eq!(
        passes::present_surface_release(&mut core.passes, &mut core.graph, Some(&mut new), first),
        Status::Ok
    );
    let views = [Shown { rect: WHOLE, surface: second }];
    for number in 3..=4 {
        assert_eq!(frame_with(&mut core, &mut new, number, &views, second), Status::Ok);
    }
    let presents = &new.log().presents;
    assert_eq!(presents.len(), 2, "the second surface still presents on the new device");
    let drawn = new.log().passes.iter().filter(|pass| pass.label == PASS).last().unwrap();
    assert_eq!(drawn.draws.len(), 1, "the pipeline and its layout made again on the new device");
}

#[test]
fn a_handle_kept_across_a_replaced_device_is_made_again_on_its_canvas_at_its_size() {
    let (mut core, mut old, surface) = attached(320, 200);
    let views = [Shown { rect: WHOLE, surface }];
    assert_eq!(frame_with(&mut core, &mut old, 1, &views, surface), Status::Ok);

    // no attach, no configure: the frame on the new device makes the surface again itself
    let mut new = NullDevice::new();
    for number in 2..=3 {
        assert_eq!(frame_with(&mut core, &mut new, number, &views, surface), Status::Ok);
    }
    let log = new.log();
    assert_eq!(log.presents.len(), 2);
    for presented in &log.presents {
        assert_eq!((presented.desc.width, presented.desc.height), (320, 200), "the kept size");
    }
    let drawn: Vec<_> = log.passes.iter().filter(|pass| pass.label == PASS).collect();
    assert!(drawn[0].draws.is_empty(), "the pipeline is asked again on the new device");
    assert_eq!(drawn[1].draws.len(), 1);
    // nothing presents on the old device after the replacement
    assert_eq!(old.log().presents.len(), 1);
}

#[test]
fn configure_and_release_answer_for_what_they_were_given() {
    let mut core = Core::new(&[], clock).unwrap();
    let mut device = NullDevice::new();
    let none: Option<&mut NullDevice> = None;
    // no such handle, whatever the device
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), 1, 64, 64),
        Status::BadArgument
    );
    assert_eq!(
        passes::present_surface_release(&mut core.passes, &mut core.graph, Some(&mut device), 0),
        Status::BadArgument
    );
    let surface = passes::present_surface_attach(&mut core.passes, &mut device, Box::new(()));
    assert_ne!(surface, 0);
    // a size of 0, then no device
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), surface, 0, 64),
        Status::BadArgument
    );
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, none, surface, 64, 64),
        Status::NoDevice
    );
    assert_eq!(core.graph.surface_size(), [0, 0], "nothing configured yet");
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), surface, 64, 32),
        Status::Ok
    );
    assert_eq!(core.graph.surface_size(), [64, 32]);
    // released: the handle means nothing, and with no surface left the frame has no surface size
    assert_eq!(
        passes::present_surface_release(&mut core.passes, &mut core.graph, Some(&mut device), surface),
        Status::Ok
    );
    assert_eq!(core.graph.surface_size(), [0, 0]);
    assert_eq!(
        passes::present_surface_release(&mut core.passes, &mut core.graph, Some(&mut device), surface),
        Status::BadArgument
    );
    assert_eq!(
        passes::present_surface_configure(&mut core.passes, &mut core.graph, Some(&mut device), surface, 64, 64),
        Status::BadArgument
    );
    // a second attach gets a handle of its own
    let again = passes::present_surface_attach(&mut core.passes, &mut device, Box::new(()));
    assert_ne!(again, 0);
    assert_ne!(again, surface);
}
