//! Task D11a′'s acceptance, the pass's half (`render-core/src/passes/tonemap.rs`), on the null device through the
//! interface `render-wasm` uses (`frame::frame_begin`, `frame::plan`, `frame::execute_frame`): one full-screen draw a
//! view that ends on a canvas, into the finish, reading the scene colour; skipped and counted while the pipeline is not
//! ready; one pipeline, AgX's, asked for in `setup`; made again on a device that replaces the first. The shader's
//! maths is `render-shader/tests/tonemap_oracle.rs`'s.

mod common;

use common::cell;
use render_abi::tables::pass_name;
use render_abi::View;
use render_core::graph::names;
use render_core::passes;
use render_core::pipeline::keys::{self, Pass};
use render_core::pipeline::PipelineSource;
use render_core::{frame, Capacities, Core, FrameSettings, Status};
use render_device::{BindingResource, ColorLoad, CullMode, Device, TextureFormat};
use render_null::{DrawLog, MadeKind, NullDevice};

const VIEWS: u32 = 7;
const PASS: &str = "tonemap/draw/finish";
const PIPELINE: &str = "tonemap/agx/finish";

/// A view row: its kind (0 camera, 1 texture, 2 scene view, 3 preview, 4 probe) and its rectangle (fractions from the
/// bottom left).
type ViewRow = (u8, [f32; 4]);

fn capacities() -> Capacities {
    Capacities {
        views: 4,
        ..Capacities::default()
    }
}

/// One frame over `views`, with `exposure`, drawn on `device`: begin, the host's view rows, plan, execute.
fn draw_frame(
    core: &mut Core,
    device: &mut NullDevice,
    number: u32,
    views: &[ViewRow],
    exposure: f32,
) {
    let settings = FrameSettings {
        frame: number,
        view_count: views.len() as u16,
        exposure,
        ..FrameSettings::default()
    };
    assert_eq!(
        frame::frame_begin(core, &capacities(), &settings),
        Status::Ok
    );
    for (row, &(kind, rect)) in views.iter().enumerate() {
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe {
            cell::<u8>(core, VIEWS, View::kind.index(), row).write(kind);
            cell::<[f32; 4]>(core, VIEWS, View::rect.index(), row).write(rect);
        }
    }
    frame::plan(core);
    assert_eq!(frame::execute_frame(core, device, 0), Status::Ok);
}

fn core_with_surface() -> Core {
    let mut core = common::core();
    core.graph.set_surface_size(640, 360);
    core
}

/// The log's tone-map passes.
fn tonemap_passes(log: &DrawLog) -> Vec<&render_null::PassRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == PASS)
        .collect()
}

/// A split screen: two cameras side by side.
const SPLIT: [ViewRow; 2] = [(0, [0.0, 0.0, 0.5, 1.0]), (0, [0.5, 0.0, 0.5, 1.0])];

#[test]
fn one_fullscreen_draw_a_view_skipped_and_counted_while_the_pipeline_is_pending() {
    let mut core = core_with_surface();
    let mut device = NullDevice::new();
    let mut draws = Vec::new();
    let mut skipped = Vec::new();
    for number in 1..=5 {
        draw_frame(&mut core, &mut device, number, &SPLIT, 1.0);
        // the plan publishes the frame before's counts
        skipped.push(core.frame.pipeline.skipped_draws);
        let log = device.take_log();
        let passes = tonemap_passes(&log);
        assert_eq!(passes.len(), 1, "one tone-map pass a frame");
        draws.push(passes[0].draws.len());
    }
    // frame 1 makes the layout before the pipelines are serviced and asks for the pipeline (pending until the device's
    // next poll), frame 2 draws
    assert_eq!(draws, [0, 2, 2, 2, 2]);
    // seen at the plan after: frame 1's two views skipped (counted at frame 2), then none
    assert_eq!(skipped, [0, 2, 0, 0, 0]);
}

#[test]
fn each_draw_is_a_fullscreen_triangle_of_the_agx_pipeline_reading_the_scene_colour_into_the_finish()
{
    let mut core = core_with_surface();
    let mut device = NullDevice::new();
    for number in 1..=3 {
        draw_frame(&mut core, &mut device, number, &SPLIT, 1.3);
    }
    let scene = core
        .graph
        .texture(names::SCENE_COLOUR)
        .expect("the scene colour");
    let finish = core.graph.texture(names::FINISH).expect("the finish");
    let log = device.log();
    let pass = *tonemap_passes(log).last().unwrap();
    // into the finish, cleared to opaque black first (what is outside every view), stored; timed as the tone map
    assert_eq!(pass.color, [finish.view]);
    assert_eq!(pass.color_load, [ColorLoad::Clear([0.0, 0.0, 0.0, 1.0])]);
    assert_eq!(pass.color_store, [true]);
    assert_eq!(pass.depth, None);
    // the tag: the frame it ran in (3) and the pass (the results ring's `PassTime` is made from it)
    assert_eq!(
        pass.timestamp,
        Some(render_core::passes::timing_tag(3, pass_name::TONEMAP))
    );
    assert_eq!(
        device.texture(finish.texture).unwrap().format,
        TextureFormat::Rgba8Unorm
    );
    for draw in &pass.draws {
        assert_eq!(
            (draw.first, draw.count, draw.instance_count),
            (0, 3, 1),
            "a triangle, one instance"
        );
        assert!(
            draw.vertex_buffers.iter().all(|buffer| buffer.is_null()),
            "no vertex buffer"
        );
        let pipeline = device.pipeline(draw.pipeline).unwrap();
        assert_eq!(pipeline.label, PIPELINE);
        assert_eq!(pipeline.vertex_entry, "vs_fullscreen");
        assert_eq!(pipeline.fragment_entry.as_deref(), Some("fs_tonemap"));
        assert_eq!(pipeline.color_formats, [TextureFormat::Rgba8Unorm]);
        assert_eq!(
            (pipeline.depth, pipeline.cull, pipeline.samples),
            (None, CullMode::None, 1)
        );
        assert_eq!(pipeline.layouts.len(), 1);
        // group 0: the scene colour's view, and the uniform
        let entries = device.bind_group(draw.bind_groups[0]).unwrap();
        assert_eq!(
            entries[0].resource,
            BindingResource::TextureView(scene.view)
        );
        assert!(matches!(
            entries[1].resource,
            BindingResource::Buffer { size: 16, .. }
        ));
    }
    // one pipeline and one module, made once
    let pipelines: Vec<_> = log.made_of(MadeKind::Pipeline).collect();
    assert_eq!(pipelines.len(), 1);
    assert_eq!(pipelines[0].label, PIPELINE);
    assert_eq!(log.made_of(MadeKind::Shader).count(), 1);
    // the uniform, written once a frame
    let values = log
        .made_of(MadeKind::Buffer)
        .find(|made| made.label == "tonemap/values/finish")
        .expect("the uniform buffer");
    let writes: Vec<_> = log
        .writes
        .iter()
        .filter(|write| write.buffer.0 == values.id)
        .collect();
    assert_eq!(writes.len(), 3);
    assert!(writes
        .iter()
        .all(|write| (write.offset, write.bytes) == (0, 16)));
}

#[test]
fn only_the_views_that_end_on_a_canvas_and_cover_a_pixel_are_drawn() {
    let views: [ViewRow; 6] = [
        (0, [0.0, 0.0, 1.0, 1.0]),     // a camera
        (1, [0.0, 0.0, 1.0, 1.0]),     // a render texture's view: not the canvas's
        (2, [0.0, 0.0, 0.5, 0.5]),     // the scene view
        (3, [0.75, 0.75, 0.25, 0.25]), // a preview
        (4, [0.0, 0.0, 1.0, 1.0]),     // a probe's
        (0, [0.25, 0.25, 0.0, 0.5]),   // a camera with no width
    ];
    let mut core = core_with_surface();
    let capacities = Capacities {
        views: 8,
        ..Capacities::default()
    };
    let mut device = NullDevice::new();
    for number in 1..=3 {
        let settings = FrameSettings {
            frame: number,
            view_count: views.len() as u16,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut core, &capacities, &settings),
            Status::Ok
        );
        for (row, &(kind, rect)) in views.iter().enumerate() {
            // SAFETY: as `draw_frame`'s.
            unsafe {
                cell::<u8>(&mut core, VIEWS, View::kind.index(), row).write(kind);
                cell::<[f32; 4]>(&mut core, VIEWS, View::rect.index(), row).write(rect);
            }
        }
        frame::plan(&mut core);
        assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
    }
    let log = device.log();
    let pass = *tonemap_passes(log).last().unwrap();
    assert_eq!(
        pass.draws.len(),
        3,
        "the camera, the scene view and the preview"
    );
}

#[test]
fn a_frame_draws_only_its_view_count_of_rows() {
    let mut core = core_with_surface();
    let mut device = NullDevice::new();
    for number in 1..=3 {
        draw_frame(&mut core, &mut device, number, &SPLIT, 1.0);
    }
    // the next frame has one view: the second row, still in the table, is not drawn
    draw_frame(&mut core, &mut device, 4, &SPLIT[..1], 1.0);
    let log = device.log();
    assert_eq!(tonemap_passes(log).last().unwrap().draws.len(), 1);
}

#[test]
fn a_device_that_replaces_the_first_gets_its_own_layout_and_pipeline() {
    let mut core = core_with_surface();
    let mut first = NullDevice::new();
    for number in 1..=3 {
        draw_frame(&mut core, &mut first, number, &SPLIT, 1.0);
    }
    assert_eq!(tonemap_passes(first.log()).last().unwrap().draws.len(), 2);

    let mut second = NullDevice::new();
    let mut draws = Vec::new();
    for number in 4..=7 {
        draw_frame(&mut core, &mut second, number, &SPLIT, 1.0);
        draws.push(tonemap_passes(second.log()).last().unwrap().draws.len());
    }
    // as on the first device: the layout is made and the pipeline asked for in the first frame, drawn from the second
    assert_eq!(draws, [0, 2, 2, 2]);
    let log = second.log();
    let layouts: Vec<_> = log
        .made_of(MadeKind::BindGroupLayout)
        .filter(|made| made.label == "tonemap/layout/finish")
        .collect();
    assert_eq!(layouts.len(), 1, "one layout on the second device");
    let draw = tonemap_passes(log).last().unwrap().draws[0];
    let pipeline = second.pipeline(draw.pipeline).unwrap();
    assert_eq!(pipeline.label, PIPELINE);
    assert_eq!(
        pipeline.layouts[0].0, layouts[0].id,
        "described with the second device's layout"
    );
    // a pipeline the draws use was made on this device, of a module made on it
    assert!(log
        .made_of(MadeKind::Pipeline)
        .any(|made| made.id == draw.pipeline.0));
}

#[test]
fn the_first_frame_on_a_replacement_device_describes_the_tone_map_only_with_that_devices_layout() {
    let mut core = core_with_surface();
    let mut first = NullDevice::new();
    for number in 1..=3 {
        draw_frame(&mut core, &mut first, number, &SPLIT, 1.0);
    }
    let old_layout = first
        .log()
        .made_of(MadeKind::BindGroupLayout)
        .find(|made| made.label == "tonemap/layout/finish")
        .expect("the first device's layout")
        .id;

    // the replacement hands out ids from 1 again, so a kept id would name something of its own or nothing
    let mut second = NullDevice::new();
    assert_ne!(first.epoch(), second.epoch());
    // the first frame on it: the pipeline manager asks for every key again before any pass executes
    draw_frame(&mut core, &mut second, 4, &SPLIT, 1.0);
    let log = second.take_log();
    let layouts: Vec<u32> = log
        .made_of(MadeKind::BindGroupLayout)
        .filter(|made| made.label == "tonemap/layout/finish")
        .map(|made| made.id)
        .collect();
    assert_eq!(
        layouts.len(),
        1,
        "the layout made on the second device in its first frame"
    );
    let described: Vec<_> = log
        .made_of(MadeKind::Pipeline)
        .filter(|made| made.label == PIPELINE)
        .map(|made| {
            second
                .pipeline(render_device::PipelineId(made.id))
                .unwrap()
                .layouts
                .clone()
        })
        .collect();
    assert_eq!(
        described.len(),
        1,
        "one tone-map pipeline described in that frame"
    );
    for layouts_named in &described {
        assert_eq!(
            layouts_named
                .iter()
                .map(|layout| layout.0)
                .collect::<Vec<_>>(),
            layouts,
            "described with the second device's layout, never the first's ({old_layout})"
        );
    }

    // the next frame draws with it: every draw's pipeline and bind group live on the second device
    draw_frame(&mut core, &mut second, 5, &SPLIT, 1.0);
    let log = second.log();
    let pass = *tonemap_passes(log).last().unwrap();
    assert_eq!(pass.draws.len(), 2);
    for draw in &pass.draws {
        let pipeline = second
            .pipeline(draw.pipeline)
            .expect("a pipeline of the second device");
        assert_eq!(
            pipeline
                .layouts
                .iter()
                .map(|layout| layout.0)
                .collect::<Vec<_>>(),
            layouts
        );
        assert!(second.bind_group(draw.bind_groups[0]).is_some());
    }
}

#[test]
fn the_module_of_each_key_is_the_shader_with_the_keys_curve_and_the_drawn_one_is_agx() {
    let mut core = core_with_surface();
    let mut device = NullDevice::new();
    for number in 1..=3 {
        draw_frame(&mut core, &mut device, number, &SPLIT, 1.0);
    }
    let source = passes::core_pipelines(&core.passes);
    let range = Pass::Tonemap.keys();
    let mut found = Vec::new();
    for local in 0..64 {
        let key = keys::key(Pass::Tonemap, local).unwrap();
        assert!(range.contains(&key));
        let mut text = String::new();
        if source.module_text(key, &mut text) {
            found.push((source.label(key).text().unwrap().as_str().to_owned(), text));
        }
    }
    // one layout made so far: its generation's keys, one a curve of Babylon's four, have a text; no other key does
    let labels: Vec<&str> = found.iter().map(|(label, _)| label.as_str()).collect();
    assert_eq!(
        labels,
        [
            "tonemap/none/finish",
            "tonemap/aces/finish",
            PIPELINE,
            "tonemap/neutral/finish"
        ]
    );
    for (curve, (_, text)) in found.iter().enumerate() {
        assert!(
            text.contains(&format!("const TONE_CURVE: u32 = {curve}u;")),
            "{curve}"
        );
        assert_eq!(text.matches("const TONE_CURVE").count(), 1);
        assert!(text.contains("fn fs_tonemap(") && text.contains("fn vs_fullscreen("));
    }
    // the drawn pipeline is AgX's (`each_draw_is_...` reads its label off the draws)
    let drawn = tonemap_passes(device.log()).last().unwrap().draws[0];
    assert_eq!(device.pipeline(drawn.pipeline).unwrap().label, PIPELINE);
}
