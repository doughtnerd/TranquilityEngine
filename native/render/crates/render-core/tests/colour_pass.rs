//! Task F5's acceptance (`render-core/src/passes/colour.rs`, the plan both scene passes draw in `passes/scene.rs`), on
//! the null device through the interface `render-wasm` uses (`frame::frame_begin`, `frame::plan`,
//! `frame::execute_frame`), over the World-less scene of the geometry pass's tests (`gbuffer_host`): the colour pass
//! draws the geometry pass's draws in each view's rectangle with its own pipelines (the lit fragment, one rgba16float
//! target), over the geometry pass's depth (loaded, tested equal, never written); a cutout and an opaque batch draw on
//! different pipelines, a transparent one not at all; each view's background fills its rectangle; the `Lighting`
//! uniform is the light rows' (Babylon's default rig with no light on); the plan is made once a frame; group 3 binds the
//! shadow receiver (seam S0a): the `Shadows` block of no light, the 1×1 fallback depth array and the two samplers.

mod gbuffer_host;

use gbuffer_host::{at_x, common, Host, ViewRow, Watched};
use render_abi::tables::{light_flags, light_kind, material_surface, pass_name};
use render_abi::{Light, View};
use render_core::graph::names;
use render_device::{ColorLoad, CompareFunction, DepthLoad, TextureFormat};
use render_null::{DrawRecord, MadeKind, PassRecord};
use render_shader::colour::lighting_offset;

const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
/// The colour pass's render pass, as the device labels it.
const COLOUR_LABEL: &str = "colour/draw/scene";
/// The light table's id.
const LIGHTS: u32 = 14;

/// The backgrounds the test's host writes into each view's `clear` and `backdrop` every frame, by view.
#[derive(Clone, Default)]
struct Backgrounds {
    clear: Vec<[f32; 4]>,
    backdrop: Vec<[f32; 4]>,
}

/// One frame with `backgrounds` written after `frame_begin` (as `render_plan::views` writes them).
fn frame(host: &mut Host, device: &mut Watched, backgrounds: &Backgrounds) {
    host.begin();
    write_backgrounds(host, backgrounds);
    host.plan();
    host.execute(device);
}

fn write_backgrounds(host: &mut Host, backgrounds: &Backgrounds) {
    let views = gbuffer_host::VIEWS;
    for (row, clear) in backgrounds.clear.iter().enumerate() {
        // SAFETY: `cell` checks the row; the column is the view's clear, four floats.
        unsafe {
            common::cell::<[f32; 4]>(&mut host.core, views, View::clear.index(), row).write(*clear)
        };
    }
    for (row, backdrop) in backgrounds.backdrop.iter().enumerate() {
        // SAFETY: as above.
        unsafe {
            common::cell::<[f32; 4]>(&mut host.core, views, View::backdrop.index(), row)
                .write(*backdrop)
        };
    }
}

/// A host over `views` with room for `lights` light rows, begun (not planned), one cube mesh, and that mesh.
fn host_with(device: &mut Watched, views: &[ViewRow], lights: u32) -> (Host, u32) {
    let mut host = Host::new();
    host.capacities.lights = lights;
    host.views = views.to_vec();
    host.begin();
    let mesh = host.cube(device);
    (host, mesh)
}

/// Ends the first frame and runs two more, so both passes' pipelines are ready.
fn settle(host: &mut Host, device: &mut Watched, backgrounds: &Backgrounds) {
    write_backgrounds(host, backgrounds);
    host.plan();
    host.execute(device);
    for _ in 0..2 {
        frame(host, device, backgrounds);
    }
}

/// The last render pass labelled `label` in the device's log: the frame's.
fn pass<'a>(passes: &'a [PassRecord], label: &str) -> &'a PassRecord {
    passes
        .iter()
        .rev()
        .find(|pass| pass.label == label)
        .unwrap_or_else(|| panic!("no pass {label}"))
}

/// The pass's indexed draws (the fill's are not indexed).
fn indexed(pass: &PassRecord) -> Vec<DrawRecord> {
    pass.draws
        .iter()
        .copied()
        .filter(|draw| draw.index_format.is_some())
        .collect()
}

/// A light row: allocated, then each column written as the lighting writer writes it, its layer mask Everything (all
/// ones).
fn light(
    host: &mut Host,
    flags: u16,
    kind: u8,
    direction: [f32; 3],
    colour: [f32; 3],
    intensity: f32,
) -> u32 {
    light_on_layers(host, flags, kind, direction, colour, intensity, u32::MAX)
}

/// A light row as [`light`] writes it, with the layer mask `mask`.
fn light_on_layers(
    host: &mut Host,
    flags: u16,
    kind: u8,
    direction: [f32; 3],
    colour: [f32; 3],
    intensity: f32,
    mask: u32,
) -> u32 {
    let handle = render_core::scene::try_alloc(&mut host.core.scene, LIGHTS);
    assert_ne!(handle, 0, "a light row");
    let row = common::row(handle);
    let core = &mut host.core;
    // SAFETY: `cell` checks the row; each column is written with its own row type.
    unsafe {
        common::cell::<u16>(core, LIGHTS, Light::flags.index(), row).write(flags);
        common::cell::<u8>(core, LIGHTS, Light::kind.index(), row).write(kind);
        common::cell::<u32>(core, LIGHTS, Light::layer_mask.index(), row).write(mask);
        let d = [direction[0], direction[1], direction[2], 0.0];
        common::cell::<[f32; 4]>(core, LIGHTS, Light::direction.index(), row).write(d);
        let c = [colour[0], colour[1], colour[2], 0.0];
        common::cell::<[f32; 4]>(core, LIGHTS, Light::color.index(), row).write(c);
        common::cell::<f32>(core, LIGHTS, Light::intensity.index(), row).write(intensity);
    }
    handle
}

/// The `Lighting` block as the frame's writes left it: the first 64 bytes written to `colour/lighting/scene`.
fn lighting(device: &mut Watched) -> [f32; 16] {
    let id = device
        .inner
        .log()
        .made_of(MadeKind::Buffer)
        .filter(|made| made.label == "colour/lighting/scene")
        .last()
        .expect("the lighting buffer")
        .id;
    let (_, _, bytes) = device
        .take_writes()
        .into_iter()
        .filter(|(buffer, offset, _)| buffer.0 == id && *offset == 0)
        .last()
        .expect("a write of the lighting block");
    let mut out = [0.0f32; 16];
    for (i, value) in out.iter_mut().enumerate() {
        *value = f32::from_le_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap());
    }
    out
}

fn vec3(block: &[f32; 16], offset: usize) -> [f32; 3] {
    let at = offset / 4;
    [block[at], block[at + 1], block[at + 2]]
}

#[test]
fn the_colour_pass_draws_the_geometry_draws_in_each_views_rectangle_with_its_own_pipelines() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(
        &mut device,
        &[ViewRow::camera(LEFT), ViewRow::camera(RIGHT)],
        0,
    );
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.drawable(batch, at_x(0.25));
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.inner.take_log();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    let geometry = indexed(pass(&log.passes, gbuffer_host::PASS_LABEL));
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    let colour = indexed(colour_pass);
    assert_eq!(colour.len(), 2, "one draw a view: {colour:?}");
    assert_eq!(colour.len(), geometry.len());
    for (lit, drawn) in colour.iter().zip(&geometry) {
        // the same draw in the same rectangle, from the same records
        assert_eq!(lit.viewport, drawn.viewport);
        assert_eq!(lit.scissor, drawn.scissor);
        assert_eq!(
            (lit.first, lit.count, lit.first_instance, lit.instance_count),
            (
                drawn.first,
                drawn.count,
                drawn.first_instance,
                drawn.instance_count
            )
        );
        assert_eq!(lit.instance_count, 2);
        assert_eq!(lit.vertex_buffers, drawn.vertex_buffers);
        assert_eq!(
            lit.bind_groups[..3],
            drawn.bind_groups[..3],
            "groups 0 to 2 shared"
        );
        assert!(!lit.bind_groups[3].is_null(), "group 3: the lights");
        // its own pipeline: the lit fragment into the one HDR target
        assert_ne!(lit.pipeline, drawn.pipeline);
        let record = device
            .inner
            .pipeline(lit.pipeline)
            .expect("the colour pipeline");
        assert!(record.label.starts_with("colour/"), "{}", record.label);
        assert_eq!(record.fragment_entry.as_deref(), Some("colour"));
        assert_eq!(record.color_formats, [TextureFormat::Rgba16Float]);
        assert_eq!(record.layouts.len(), 4);
        let geometry_record = device.inner.pipeline(drawn.pipeline).unwrap();
        assert_eq!(record.vertex_entry, geometry_record.vertex_entry);
        assert_eq!(
            (record.cull, record.front_face),
            (geometry_record.cull, geometry_record.front_face)
        );
        assert_eq!(record.vertex_strides, geometry_record.vertex_strides);
    }
    assert_eq!(colour[0].viewport, Some([0.0, 0.0, 320.0, 360.0, 0.0, 1.0]));
    assert_eq!(colour[1].scissor, Some([320, 0, 320, 360]));
    let scene_colour = host
        .core
        .graph
        .texture(names::SCENE_COLOUR)
        .expect("scene colour");
    assert_eq!(colour_pass.color, [scene_colour.view]);
    assert_eq!(
        colour_pass.timestamp,
        Some(render_core::passes::timing_tag(4, pass_name::COLOUR))
    );
}

#[test]
fn the_geometry_depth_is_loaded_tested_equal_and_never_written() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.inner.take_log();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    let depth = host.core.graph.texture(names::DEPTH).expect("depth");
    assert_eq!(
        colour_pass.depth,
        Some(depth.view),
        "the geometry pass's depth"
    );
    assert_eq!(colour_pass.depth_load, Some(DepthLoad::Load));
    assert_eq!(colour_pass.depth_store, Some(true));
    let draws = indexed(colour_pass);
    assert_eq!(draws.len(), 1);
    let state = device
        .inner
        .pipeline(draws[0].pipeline)
        .unwrap()
        .depth
        .expect("a depth test");
    assert_eq!(state.compare, CompareFunction::Equal);
    assert!(!state.write, "no depth write");
    assert_eq!(state.format, TextureFormat::Depth32Float);
    // after the geometry pass in the frame
    let order: Vec<_> = log.passes.iter().map(|pass| pass.label.as_str()).collect();
    let at = |label| order.iter().position(|seen| *seen == label).unwrap();
    assert!(at(gbuffer_host::PASS_LABEL) < at(COLOUR_LABEL), "{order:?}");
}

#[test]
fn a_cutout_and_an_opaque_batch_draw_on_different_pipelines_and_a_transparent_one_not_at_all() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 0);
    for (surface, x) in [
        (material_surface::OPAQUE, 0.0),
        (material_surface::CUTOUT, 0.25),
        (material_surface::TRANSPARENT, -0.25),
    ] {
        let material = host.material(surface, 0);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(x));
    }
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.inner.take_log();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    let draws = indexed(pass(&log.passes, COLOUR_LABEL));
    assert_eq!(
        draws.len(),
        2,
        "the opaque and the cutout, not the transparent: {draws:?}"
    );
    assert_ne!(draws[0].pipeline, draws[1].pipeline);
    let labels: Vec<_> = draws
        .iter()
        .map(|draw| device.inner.pipeline(draw.pipeline).unwrap().label.clone())
        .collect();
    assert!(
        labels.iter().all(|label| label.starts_with("colour/")),
        "{labels:?}"
    );
}

#[test]
fn each_view_fills_its_rectangle_with_its_background_the_first_whole_view_by_the_clear() {
    // views side by side share the targets (task V1's rule): a view over the first would draw into targets of its
    // own, its background their clear (`camera_targets.rs`), so the fills are of views that do not overlap
    let mut device = Watched::new();
    let views = [
        ViewRow::camera(WHOLE),
        ViewRow::camera(RIGHT),
        ViewRow::camera(LEFT),
    ];
    let (mut host, mesh) = host_with(&mut device, &views[..1], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    // the first clears to a blue
    let backgrounds = Backgrounds {
        clear: vec![[0.1, 0.2, 0.4, 1.0]],
        backdrop: vec![[0.0; 4]],
    };
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    // the log since the first frame: the frame's pass is the last of its label
    let log = device.inner.log();
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    // the first view covers the surface: the pass's clear, each channel's 2.2 power (0.1, 0.2 and 0.4 as f32,
    // raised: 0.006309573651645868, 0.028991187497512977, 0.13320851755121507), its alpha 1
    assert_clear(
        colour_pass,
        [
            0.006309573651645868,
            0.028991187497512977,
            0.13320851755121507,
            1.0,
        ],
    );
    assert!(fills(colour_pass).is_empty());

    // the left half with no background of its own, the right half filled with a red
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &views[1..], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let backgrounds = Backgrounds {
        clear: vec![[0.5, 0.0, 0.0, 1.0], [0.3, 0.3, 0.3, 0.0]],
        backdrop: vec![[0.0; 4]; 2],
    };
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);
    let log = device.inner.log();
    assert_eq!(
        log.passes
            .iter()
            .filter(|pass| pass.label == COLOUR_LABEL)
            .count(),
        4,
        "one pass a frame: no view of its own targets"
    );
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    // no view covers the surface: transparent black
    assert_clear(colour_pass, [0.0; 4]);
    let fills: Vec<_> = colour_pass
        .draws
        .iter()
        .filter(|draw| draw.index_format.is_none())
        .collect();
    assert_eq!(fills.len(), 1, "the right view alone is filled: {fills:?}");
    assert_eq!(fills[0].count, 3, "one triangle");
    assert_eq!(fills[0].scissor, Some([320, 0, 320, 360]));
    let fill = device.inner.pipeline(fills[0].pipeline).unwrap();
    let depth = fill.depth.expect("over the depth");
    assert_eq!(
        (depth.compare, depth.write),
        (CompareFunction::Always, false)
    );
    // filled before that view's draw
    let second = colour_pass
        .draws
        .iter()
        .position(|draw| draw.index_format.is_some() && draw.scissor == Some([320, 0, 320, 360]))
        .expect("the second view's draw");
    let filled = colour_pass
        .draws
        .iter()
        .position(|draw| draw.index_format.is_none())
        .unwrap();
    assert!(filled < second);
    // its colour: the fill's row of the pass's uniform (row 1 + the view's place); 0.5^2.2 = 0.217637640824031, as f32
    assert_eq!(fill_colour(&mut device, 0), [0.21763764, 0.0, 0.0, 1.0]);
}

/// The pass's clear, each channel within 1e-12 of `want`.
fn assert_clear(pass: &PassRecord, want: [f64; 4]) {
    let [ColorLoad::Clear(got)] = pass.color_load[..] else {
        panic!("not a clear: {:?}", pass.color_load)
    };
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() < 1e-12, "the clear {got:?}, not {want:?}");
    }
}

/// The fill colour of the view at `place` (the shared plan's order) as the frame's last write of the pass's uniform
/// left it: row `1 + place`.
fn fill_colour(device: &mut Watched, place: usize) -> [f32; 4] {
    let id = device
        .inner
        .log()
        .made_of(MadeKind::Buffer)
        .filter(|made| made.label == "colour/lighting/scene")
        .last()
        .expect("the pass's uniform")
        .id;
    let bytes = device
        .take_writes()
        .into_iter()
        .filter(|(buffer, offset, _)| buffer.0 == id && *offset == 0)
        .last()
        .expect("a write of the uniform")
        .2;
    let from = 256 * (1 + place);
    let mut out = [0.0f32; 4];
    for (i, value) in out.iter_mut().enumerate() {
        *value = f32::from_le_bytes(bytes[from + 4 * i..from + 4 * i + 4].try_into().unwrap());
    }
    out
}

/// The non-indexed draws of a pass: its fills.
fn fills(pass: &PassRecord) -> Vec<DrawRecord> {
    pass.draws
        .iter()
        .copied()
        .filter(|draw| draw.index_format.is_none())
        .collect()
}

/// The playground's background, `#9ec5e8` as the host parses it (bytes over 255, as f32).
const PLAYGROUND: [f32; 4] = [158.0 / 255.0, 197.0 / 255.0, 232.0 / 255.0, 1.0];
/// Its 2.2 power, by hand (158/255 = 0.6196078658103943 as f32, ^2.2 = 0.3488648621678924; 197/255 = 0.772549033164978,
/// ^2.2 = 0.566809756779386; 232/255 = 0.9098039269447327, ^2.2 = 0.8122415004576116).
const PLAYGROUND_LINEAR: [f64; 4] = [
    0.3488648621678924,
    0.566809756779386,
    0.8122415004576116,
    1.0,
];
/// What Babylon's path held in the HDR scene colour for a background texel of the playground, measured on a GPU
/// (2026-12-26): a half float each.
const BABYLON_MEASURED: [f64; 3] = [0.3486, 0.5664, 0.8120];

#[test]
fn the_clear_and_an_own_sets_clear_are_the_backgrounds_srgb_numbers_raised_to_2_2() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(
        &mut device,
        &[ViewRow::camera(WHOLE), ViewRow::camera(RIGHT)],
        0,
    );
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    // the frame's clear colour (the first view), and the same colour as the second camera's own background
    let backgrounds = Backgrounds {
        clear: vec![PLAYGROUND, PLAYGROUND],
        backdrop: vec![[0.0; 4]; 2],
    };
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    let [ColorLoad::Clear(clear)] = colour_pass.color_load[..] else {
        unreachable!()
    };
    // within a half float's step there of what Babylon's path holds (the exact sRGB curve would give 0.342 for red)
    for (got, babylon) in clear.iter().zip(BABYLON_MEASURED) {
        assert!((got - babylon).abs() < 5e-4, "{clear:?}");
    }
    // the second view is over the first: its targets are its own (task V1), its background their clear, the same
    // numbers (the clear's f64 of the same f32s)
    let frame_passes: Vec<_> = log
        .passes
        .iter()
        .rev()
        .filter(|pass| pass.label == COLOUR_LABEL)
        .take(2)
        .collect();
    let (own, shared) = (frame_passes[0], frame_passes[1]);
    assert_clear(shared, PLAYGROUND_LINEAR);
    assert_clear(own, PLAYGROUND_LINEAR);
    assert!(fills(own).is_empty() && fills(shared).is_empty());
}

#[test]
fn two_cameras_side_by_side_with_no_background_of_their_own_the_second_draws_over_transparent_black(
) {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(
        &mut device,
        &[ViewRow::camera(LEFT), ViewRow::camera(RIGHT)],
        0,
    );
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    // as `render_plan::views` writes them: the first canvas view clears to the frame's clear colour, the second (no
    // background of its own) draws over the views before
    let backgrounds = Backgrounds {
        clear: vec![PLAYGROUND, [0.0; 4]],
        backdrop: vec![[0.0; 4]; 2],
    };
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    // Babylon's path has nothing in the second camera's half but its own transparent clear
    assert_eq!(colour_pass.color_load, [ColorLoad::Clear([0.0; 4])]);
    // the draw log: the first view's fill, its draw, then the second view's draw (no fill)
    let order: Vec<_> = colour_pass
        .draws
        .iter()
        .map(|draw| (draw.index_format.is_some(), draw.scissor))
        .collect();
    assert_eq!(
        order,
        [
            (false, Some([0, 0, 320, 360])),
            (true, Some([0, 0, 320, 360])),
            (true, Some([320, 0, 320, 360])),
        ]
    );
    assert_eq!(
        fill_colour(&mut device, 0),
        PLAYGROUND_LINEAR.map(|c| c as f32)
    );
}

#[test]
fn outside_a_view_smaller_than_the_surface_is_transparent_black() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera([0.25, 0.25, 0.5, 0.5])], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let backgrounds = Backgrounds {
        clear: vec![PLAYGROUND],
        backdrop: vec![[0.0; 4]],
    };
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    let colour_pass = pass(&log.passes, COLOUR_LABEL);
    // no camera draws there on Babylon's path, and nothing clears the canvas first
    assert_eq!(colour_pass.color_load, [ColorLoad::Clear([0.0; 4])]);
    let filled = fills(colour_pass);
    assert_eq!(filled.len(), 1, "{filled:?}");
    assert_eq!(filled[0].scissor, Some([160, 90, 320, 180]));
    assert_eq!(
        fill_colour(&mut device, 0),
        PLAYGROUND_LINEAR.map(|c| c as f32)
    );
}

#[test]
fn under_the_editors_backdrop_the_view_clears_to_transparent() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let backgrounds = Backgrounds {
        clear: vec![[0.1, 0.2, 0.4, 1.0]],
        backdrop: vec![[0.2, 0.2, 0.2, 1.0]],
    };
    settle(&mut host, &mut device, &backgrounds);
    device.inner.take_log();
    frame(&mut host, &mut device, &backgrounds);
    let log = device.inner.log();
    assert_eq!(
        pass(&log.passes, COLOUR_LABEL).color_load,
        [ColorLoad::Clear([0.0; 4])]
    );
}

#[test]
fn the_lighting_block_is_the_light_rows_sun_and_summed_ambient() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 8);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let on = light_flags::LIVE | light_flags::ENABLED;
    // a brighter directional light the host did not flag, and the World's sun (flagged MAIN)
    light(
        &mut host,
        on,
        light_kind::DIRECTIONAL,
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 1.0],
        10.0,
    );
    light(
        &mut host,
        on | light_flags::MAIN,
        light_kind::DIRECTIONAL,
        [0.0, -0.6, 0.8],
        [1.0, 0.5, 0.25],
        2.0,
    );
    // two ambient lights, summed; one off, left out
    light(
        &mut host,
        on,
        light_kind::AMBIENT,
        [0.0, 1.0, 0.0],
        [0.2, 0.4, 0.6],
        0.5,
    );
    light(
        &mut host,
        on,
        light_kind::AMBIENT,
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 1.0],
        0.25,
    );
    light(
        &mut host,
        light_flags::LIVE,
        light_kind::AMBIENT,
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 1.0],
        3.0,
    );
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    let block = lighting(&mut device);
    assert_eq!(
        vec3(&block, lighting_offset::SUN_DIRECTION),
        [0.0, -0.6, 0.8]
    );
    assert_eq!(block[lighting_offset::SUN_RADIUS / 4], 0.00001);
    assert_eq!(vec3(&block, lighting_offset::SUN_RADIANCE), [2.0, 1.0, 0.5]);
    assert_eq!(block[lighting_offset::SUN_SPECULAR / 4], 1.0);
    assert_eq!(
        vec3(&block, lighting_offset::AMBIENT_DIRECTION),
        [0.0, 1.0, 0.0]
    );
    // 0.2·0.5 + 0.25, 0.4·0.5 + 0.25, 0.6·0.5 + 0.25
    assert_eq!(
        vec3(&block, lighting_offset::AMBIENT_RADIANCE),
        [
            0.2f32 * 0.5 + 0.25,
            0.4f32 * 0.5 + 0.25,
            0.6f32 * 0.5 + 0.25
        ]
    );
    assert_eq!(block[lighting_offset::AMBIENT_DIRECTION / 4 + 3], 0.0);
    assert_eq!(block[lighting_offset::AMBIENT_RADIANCE / 4 + 3], 0.0);
}

#[test]
fn ambient_light_alone_has_no_sun_and_no_specular_term() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 4);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let on = light_flags::LIVE | light_flags::ENABLED;
    light(
        &mut host,
        on,
        light_kind::AMBIENT,
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 1.0],
        0.5,
    );
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    let block = lighting(&mut device);
    assert_eq!(vec3(&block, lighting_offset::SUN_RADIANCE), [0.0; 3]);
    assert_eq!(
        vec3(&block, lighting_offset::SUN_DIRECTION),
        [0.0, -1.0, 0.0],
        "a direction all the same"
    );
    assert_eq!(block[lighting_offset::SUN_SPECULAR / 4], 0.0);
    assert_eq!(vec3(&block, lighting_offset::AMBIENT_RADIANCE), [0.5; 3]);
}

#[test]
fn a_light_whose_layer_mask_is_0_lights_nothing_and_a_dimmer_one_with_a_mask_is_the_sun() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 8);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let on = light_flags::LIVE | light_flags::ENABLED;
    // the World's sun, flagged and brighter, on no layer; an ambient on no layer
    light_on_layers(
        &mut host,
        on | light_flags::MAIN,
        light_kind::DIRECTIONAL,
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 1.0],
        10.0,
        0,
    );
    light_on_layers(
        &mut host,
        on,
        light_kind::AMBIENT,
        [0.0, 1.0, 0.0],
        [1.0, 1.0, 1.0],
        0.5,
        0,
    );
    // a dimmer one on layer 0 only
    light_on_layers(
        &mut host,
        on,
        light_kind::DIRECTIONAL,
        [0.0, -0.6, 0.8],
        [1.0, 0.5, 0.25],
        2.0,
        1,
    );
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    let block = lighting(&mut device);
    assert_eq!(
        vec3(&block, lighting_offset::SUN_DIRECTION),
        [0.0, -0.6, 0.8]
    );
    assert_eq!(vec3(&block, lighting_offset::SUN_RADIANCE), [2.0, 1.0, 0.5]);
    assert_eq!(vec3(&block, lighting_offset::AMBIENT_RADIANCE), [0.0; 3]);
}

#[test]
fn a_world_whose_every_light_is_on_no_layer_is_unlit_not_lit_by_the_default_rig() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 4);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    light_on_layers(
        &mut host,
        light_flags::LIVE | light_flags::ENABLED | light_flags::MAIN,
        light_kind::DIRECTIONAL,
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 1.0],
        3.0,
        0,
    );
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    device.take_writes();
    frame(&mut host, &mut device, &backgrounds);

    // Babylon's default lights are off while a Light is on, whatever its mask: nothing lights the mesh
    let block = lighting(&mut device);
    assert_eq!(vec3(&block, lighting_offset::SUN_RADIANCE), [0.0; 3]);
    assert_eq!(vec3(&block, lighting_offset::AMBIENT_RADIANCE), [0.0; 3]);
    assert_eq!(block[lighting_offset::SUN_SPECULAR / 4], 0.0);
}

#[test]
fn a_world_with_no_light_on_is_lit_by_babylons_default_rig() {
    for lights in [0u32, 4] {
        let mut device = Watched::new();
        let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], lights);
        let material = host.material(material_surface::OPAQUE, 0);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(0.0));
        if lights > 0 {
            // a light that is off: its row is kept, the World has no light on
            light(
                &mut host,
                light_flags::LIVE,
                light_kind::DIRECTIONAL,
                [1.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                5.0,
            );
        }
        let backgrounds = Backgrounds::default();
        settle(&mut host, &mut device, &backgrounds);
        device.take_writes();
        frame(&mut host, &mut device, &backgrounds);

        let block = lighting(&mut device);
        // DEFAULT_SUN = (-4, -10, 6).normalize(): √152 = 12.328828005937952
        let length = 12.328828005937952f64;
        assert_eq!(
            vec3(&block, lighting_offset::SUN_DIRECTION),
            [
                (-4.0 / length) as f32,
                (-10.0 / length) as f32,
                (6.0 / length) as f32
            ],
            "with {lights} light rows"
        );
        assert_eq!(vec3(&block, lighting_offset::SUN_RADIANCE), [1.0; 3]);
        assert_eq!(block[lighting_offset::SUN_RADIUS / 4], 0.00001);
        assert_eq!(block[lighting_offset::SUN_SPECULAR / 4], 1.0);
        assert_eq!(
            vec3(&block, lighting_offset::AMBIENT_DIRECTION),
            [0.0, 1.0, 0.0]
        );
        assert_eq!(vec3(&block, lighting_offset::AMBIENT_RADIANCE), [0.35; 3]);
    }
}

#[test]
fn the_plan_is_made_once_a_frame_for_both_passes() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(
        &mut device,
        &[ViewRow::camera(LEFT), ViewRow::camera(RIGHT)],
        0,
    );
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    let buffer = |device: &Watched, label: &str| {
        device
            .inner
            .log()
            .made_of(MadeKind::Buffer)
            .filter(|made| made.label == label)
            .last()
            .unwrap_or_else(|| panic!("no buffer {label}"))
            .id
    };
    let shared = [
        buffer(&device, "gbuffer/instances/scene"),
        buffer(&device, "gbuffer/views/scene"),
        buffer(&device, "gbuffer/materials/scene"),
    ];
    device.take_writes();
    device.inner.take_log();
    frame(&mut host, &mut device, &backgrounds);

    let log = device.inner.log();
    // both passes drew the plan
    assert_eq!(
        indexed(pass(&log.passes, gbuffer_host::PASS_LABEL)).len(),
        2
    );
    assert_eq!(indexed(pass(&log.passes, COLOUR_LABEL)).len(), 2);
    // and its records were packed and uploaded once: one write a shared buffer, not one a pass
    let writes = device.take_writes();
    for id in shared {
        let count = writes
            .iter()
            .filter(|(written, _, _)| written.0 == id)
            .count();
        assert_eq!(count, 1, "buffer {id}: {count} writes");
    }
}

#[test]
fn group_three_binds_the_shadow_receiver_of_no_light_and_the_fallback_depth_array() {
    use render_device::{texture_usage, BindingResource};
    use render_shader::colour::{bind, SHADOWS_BYTES};

    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let backgrounds = Backgrounds::default();
    settle(&mut host, &mut device, &backgrounds);
    let made = |device: &Watched, kind: MadeKind, label: &str| {
        device
            .inner
            .log()
            .made_of(kind)
            .filter(|made| made.label == label)
            .map(|made| made.id)
            .collect::<Vec<_>>()
    };
    // made once on the device, over three frames
    let shadows = made(&device, MadeKind::Buffer, "colour/shadows/scene");
    assert_eq!(shadows.len(), 1, "one Shadows buffer");
    assert_eq!(
        made(&device, MadeKind::Texture, "colour/shadows/none").len(),
        1
    );
    assert_eq!(
        made(&device, MadeKind::Sampler, "colour/shadows/compare").len(),
        1
    );
    assert_eq!(
        made(&device, MadeKind::Sampler, "colour/shadows/depth").len(),
        1
    );
    let compare = made(&device, MadeKind::Sampler, "colour/shadows/compare")[0];
    let depth = made(&device, MadeKind::Sampler, "colour/shadows/depth")[0];
    // the block was written once, every byte, count 0: it holds no light and did not change after
    let writes = device.take_writes();
    let written: Vec<_> = writes
        .iter()
        .filter(|(buffer, _, _)| buffer.0 == shadows[0])
        .collect();
    assert_eq!(written.len(), 1, "written once while it holds");
    assert_eq!(written[0].1, 0);
    assert_eq!(written[0].2.len(), SHADOWS_BYTES);
    assert!(written[0].2.iter().all(|&b| b == 0), "count 0, no light");
    device.inner.take_log();
    frame(&mut host, &mut device, &backgrounds);
    assert!(
        device
            .take_writes()
            .iter()
            .all(|(buffer, _, _)| buffer.0 != shadows[0]),
        "not written again in a frame it did not change"
    );

    // the draw's group 3: bindings 3 to 6 are the block, the fallback and the two samplers
    let log = device.inner.log();
    let draw = indexed(pass(&log.passes, COLOUR_LABEL))[0];
    let entries = device
        .inner
        .bind_group(draw.bind_groups[3])
        .expect("group 3")
        .to_vec();
    assert_eq!(entries.len(), 7);
    let resource = |binding: u32| {
        entries
            .iter()
            .find(|entry| entry.binding == binding)
            .unwrap_or_else(|| panic!("no binding {binding}"))
            .resource
    };
    match resource(bind::SHADOWS) {
        BindingResource::Buffer {
            buffer,
            offset,
            size,
        } => assert_eq!(
            (buffer.0, offset, size),
            (shadows[0], 0, SHADOWS_BYTES as u64)
        ),
        other => panic!("binding 3: {other:?}"),
    }
    let BindingResource::TextureView(view) = resource(bind::SHADOW_CASCADES) else {
        panic!("binding 4 is a view")
    };
    let view = device.inner.view(view).expect("a live view");
    let texture = device.inner.texture(view.texture).expect("the fallback");
    assert_eq!(texture.format, TextureFormat::Depth16Unorm);
    assert_eq!(
        (texture.width, texture.height, texture.depth_or_layers),
        (1, 1, 2)
    );
    assert_eq!(
        texture.usage,
        texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST
    );
    assert!(
        matches!(resource(bind::SHADOW_COMPARE), BindingResource::Sampler(s) if s.0 == compare)
    );
    assert!(
        matches!(resource(bind::SHADOW_DEPTH_SAMPLER), BindingResource::Sampler(s) if s.0 == depth)
    );
}

#[test]
fn the_fallback_depth_array_is_written_once_a_device_at_the_far_plane() {
    let mut device = Watched::new();
    let (mut host, mesh) = host_with(&mut device, &[ViewRow::camera(WHOLE)], 0);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    settle(&mut host, &mut device, &Backgrounds::default());
    let log = device.inner.log();
    let fallback = log
        .made_of(MadeKind::Texture)
        .find(|made| made.label == "colour/shadows/none")
        .expect("the fallback")
        .id;
    let writes: Vec<_> = log
        .texture_writes
        .iter()
        .filter(|write| write.texture.0 == fallback)
        .collect();
    assert_eq!(writes.len(), 1, "once a device");
    // two layers of one 16-bit texel, each the far plane (bytes checked by the pass's constant)
    assert_eq!(
        (writes[0].mip, writes[0].size, writes[0].bytes),
        (0, [1, 1, 2], 4)
    );
}
