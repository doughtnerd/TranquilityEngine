//! Task C7b's acceptance (`render-core/src/passes/gbuffer.rs`), on the null device through the interface `render-wasm`
//! uses (`frame::frame_begin`, `frame::plan`, `frame::execute_frame`), over a World-less scene the core's writers
//! wrote (`gbuffer_host`): every camera view's G-buffer in its own rectangle of one render pass cleared once; the
//! variant follows the material (a cutout and an opaque batch on different pipelines); a drawable the cull hides from a
//! view is not drawn there; a draw whose pipeline is not ready is skipped and counted, and drawn the frame it is.

mod gbuffer_host;

use gbuffer_host::{at_x, Host, ViewRow, Watched};
use render_abi::tables::{material_flags, material_surface, pass_name};
use render_core::graph::names;
use render_device::{ColorLoad, CullMode, DepthLoad, FrontFace, TextureFormat};

const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

/// A host over `views` in its first frame (begun, not planned) with one opaque cube batch, and that batch.
fn scene(device: &mut Watched, views: &[ViewRow]) -> (Host, u32) {
    let mut host = Host::new();
    host.views = views.to_vec();
    host.begin();
    let mesh = host.cube(device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    (host, batch)
}

/// Ends the first frame and runs two more: the pass's pipelines are ready (the first frame makes the layouts, the
/// second asks for the keys, the third draws).
fn settle(host: &mut Host, device: &mut Watched) {
    host.plan();
    host.execute(device);
    for _ in 0..2 {
        host.frame(device);
    }
}

#[test]
fn two_views_side_by_side_draw_in_their_own_rectangles_of_one_pass_cleared_once() {
    let mut device = Watched::new();
    let (mut host, batch) = scene(
        &mut device,
        &[ViewRow::camera(LEFT), ViewRow::camera(RIGHT)],
    );
    host.drawable(batch, at_x(0.0));
    settle(&mut host, &mut device);
    device.take();
    device.inner.take_log();
    host.frame(&mut device);

    let seen = device.take();
    assert_eq!(seen.len(), 1, "one render pass a frame");
    let views = seen[0].views();
    assert_eq!(views.len(), 2, "both views");
    assert_eq!(views[0].viewport, [0.0, 0.0, 320.0, 360.0]);
    assert_eq!(views[0].scissor, [0, 0, 320, 360]);
    assert_eq!(views[1].viewport, [320.0, 0.0, 320.0, 360.0]);
    assert_eq!(views[1].scissor, [320, 0, 320, 360]);
    // each view reads its own record, and draws the cube once
    assert_eq!(views[0].view_offset, Some(0));
    assert_eq!(views[1].view_offset, Some(256));
    for view in &views {
        assert_eq!(view.draws.len(), 1, "{view:?}");
        assert_eq!(view.draws[0].2, 1, "one instance");
        assert!(!view.draws[0].0.is_null());
    }

    // the targets: depth and the five colour targets at the template's locations, each cleared once, stored
    let log = device.inner.log();
    let pass = log
        .passes
        .iter()
        .find(|pass| pass.label == gbuffer_host::PASS_LABEL)
        .expect("the geometry pass");
    let colour = [
        names::GBUFFER_VIEW_DEPTH,
        names::GBUFFER_NORMAL,
        names::GBUFFER_VELOCITY,
        names::GBUFFER_REFLECTIVITY,
        names::GBUFFER_ALBEDO,
    ];
    let views_of: Vec<_> = colour
        .iter()
        .map(|name| host.core.graph.texture(name).expect(name).view)
        .collect();
    assert_eq!(pass.color, views_of);
    // the null device's own record of each draw: the viewport and scissor in force are its view's rectangle
    let rects: Vec<_> = pass
        .draws
        .iter()
        .map(|draw| (draw.viewport, draw.scissor))
        .collect();
    assert_eq!(
        rects,
        [
            (
                Some([0.0, 0.0, 320.0, 360.0, 0.0, 1.0]),
                Some([0, 0, 320, 360])
            ),
            (
                Some([320.0, 0.0, 320.0, 360.0, 0.0, 1.0]),
                Some([320, 0, 320, 360])
            ),
        ]
    );
    // the view depth is cleared to the far plane (Babylon's `maxZ`), the others to zero
    let mut cleared = [ColorLoad::Clear([0.0; 4]); 5];
    cleared[0] = ColorLoad::Clear([f64::from(gbuffer_host::FAR), 0.0, 0.0, 0.0]);
    assert_eq!(pass.color_load, cleared);
    assert_eq!(pass.color_store, [true; 5]);
    let depth = host.core.graph.texture(names::DEPTH).expect("depth");
    assert_eq!(pass.depth, Some(depth.view));
    assert_eq!(pass.depth_load, Some(DepthLoad::Clear(1.0)));
    assert_eq!(
        pass.timestamp,
        Some(render_core::passes::timing_tag(4, pass_name::GEOMETRY))
    );
    let formats: Vec<_> = colour
        .iter()
        .map(|name| {
            let texture = host.core.graph.texture(name).unwrap().texture;
            let made = device.inner.texture(texture).unwrap();
            assert_eq!((made.width, made.height), (640, 360), "{name}");
            made.format
        })
        .collect();
    assert_eq!(
        formats,
        [
            TextureFormat::R32Float,
            TextureFormat::Rgba16Float,
            TextureFormat::Rg16Float,
            TextureFormat::Rgba8Unorm,
            TextureFormat::Rgba8Unorm
        ]
    );
    // the pipeline: the template's entry points, five targets and depth, front faces clockwise, backs culled
    let pipeline = device.inner.pipeline(views[0].draws[0].0).unwrap();
    assert_eq!(pipeline.vertex_entry, "vertex_all");
    assert_eq!(pipeline.fragment_entry.as_deref(), Some("fragment"));
    assert_eq!(pipeline.color_formats, formats);
    assert_eq!(pipeline.vertex_strides, [32]);
    assert_eq!(pipeline.layouts.len(), 3);
    assert_eq!(
        (pipeline.cull, pipeline.front_face),
        (CullMode::Back, FrontFace::Ccw)
    );
    assert_eq!(
        pipeline.depth.map(|depth| depth.format),
        Some(TextureFormat::Depth32Float)
    );
}

#[test]
fn the_view_depth_is_cleared_to_the_far_plane_and_to_the_farthest_of_two_views() {
    let mut device = Watched::new();
    let mut left = ViewRow::camera(LEFT);
    left.far = 250.0;
    let mut right = ViewRow::camera(RIGHT);
    right.far = 40.0;
    let (mut host, batch) = scene(&mut device, &[left, right]);
    host.drawable(batch, at_x(0.0));
    settle(&mut host, &mut device);
    let clears = |device: &mut Watched| -> Vec<ColorLoad> {
        let log = device.inner.take_log();
        log.passes
            .into_iter()
            .find(|pass| pass.label == gbuffer_host::PASS_LABEL)
            .expect("the geometry pass")
            .color_load
    };
    device.inner.take_log();
    host.frame(&mut device);
    let seen = clears(&mut device);
    assert_eq!(
        seen[0],
        ColorLoad::Clear([250.0, 0.0, 0.0, 0.0]),
        "the larger far"
    );
    assert_eq!(&seen[1..], [ColorLoad::Clear([0.0; 4]); 4]);

    // one view: its own far
    host.views = vec![right];
    host.frame(&mut device);
    assert_eq!(
        clears(&mut device)[0],
        ColorLoad::Clear([40.0, 0.0, 0.0, 0.0])
    );
}

#[test]
fn a_frame_whose_views_want_no_geometry_declares_nothing() {
    let mut device = Watched::new();
    let mut view = ViewRow::camera(WHOLE);
    view.targets = 0;
    let (mut host, batch) = scene(&mut device, &[view]);
    host.drawable(batch, at_x(0.0));
    settle(&mut host, &mut device);
    assert!(device.take().is_empty());
    assert!(host.core.graph.texture(names::GBUFFER_NORMAL).is_none());
}

#[test]
fn a_cutout_and_an_opaque_batch_use_different_pipelines() {
    let mut device = Watched::new();
    let (mut host, opaque) = scene(&mut device, &[ViewRow::camera(WHOLE)]);
    let mesh = host.cube(&mut device);
    let cutout = host.material(material_surface::CUTOUT, 0);
    let cutout = host.batch(mesh, cutout);
    let two_sided = host.material(material_surface::OPAQUE, material_flags::DOUBLE_SIDED);
    let two_sided = host.batch(mesh, two_sided);
    host.drawable(opaque, at_x(-2.0));
    host.drawable(cutout, at_x(2.0));
    host.drawable(two_sided, at_x(4.0));
    settle(&mut host, &mut device);
    device.take();
    host.frame(&mut device);

    // in batch order: the opaque, the cutout, the double-sided
    let views = device.take()[0].views();
    let draws = &views[0].draws;
    assert_eq!(draws.len(), 3, "{draws:?}");
    let pipeline = |at: usize| device.inner.pipeline(draws[at].0).unwrap();
    assert_ne!(draws[0].0, draws[1].0, "the cutout's pipeline");
    assert_ne!(
        pipeline(0).shader,
        pipeline(1).shader,
        "the cutout's module (its fragment discards)"
    );
    assert_eq!(pipeline(0).cull, CullMode::Back);
    assert_eq!(pipeline(1).cull, CullMode::Back);
    // a double-sided material culls nothing
    assert_ne!(draws[0].0, draws[2].0);
    assert_eq!(pipeline(2).cull, CullMode::None);
}

#[test]
fn a_range_of_mirrored_and_plain_instances_is_drawn_twice_with_the_front_face_turned_round() {
    let mut device = Watched::new();
    let (mut host, batch) = scene(&mut device, &[ViewRow::camera(WHOLE)]);
    let mut mirrored = at_x(2.0);
    mirrored[0] = -1.0;
    host.drawable(batch, at_x(-2.0));
    host.drawable(batch, mirrored);
    settle(&mut host, &mut device);
    device.take();
    host.frame(&mut device);

    let views = device.take()[0].views();
    let draws = &views[0].draws;
    assert_eq!(draws.len(), 2, "{draws:?}");
    let seen: Vec<_> = draws
        .iter()
        .map(|draw| {
            let pipeline = device.inner.pipeline(draw.0).unwrap();
            (pipeline.vertex_entry.clone(), pipeline.front_face, draw.2)
        })
        .collect();
    // both draws read the range's two records; each vertex stage leaves out the other kind
    assert_eq!(
        seen,
        [
            ("vertex_plain".to_string(), FrontFace::Ccw, 2),
            ("vertex_mirrored".to_string(), FrontFace::Cw, 2)
        ]
    );
}

#[test]
fn a_drawable_the_cull_hides_from_a_view_is_not_drawn_in_that_view() {
    let mut device = Watched::new();
    // view 1 keeps only what lies at x ≥ 0
    let mut right = ViewRow::camera(RIGHT);
    right.planes[..4].copy_from_slice(&[1.0, 0.0, 0.0, 0.0]);
    let (mut host, batch) = scene(&mut device, &[ViewRow::camera(LEFT), right]);
    host.drawable(batch, at_x(-5.0));
    host.drawable(batch, at_x(5.0));
    settle(&mut host, &mut device);
    device.take();
    host.frame(&mut device);

    let views = device.take()[0].views();
    assert_eq!(views[0].draws.len(), 1);
    assert_eq!(views[0].draws[0].2, 2, "view 0 sees both");
    assert_eq!(views[1].draws.len(), 1);
    assert_eq!(views[1].draws[0].2, 1, "view 1 sees one");
}

#[test]
fn a_draw_waiting_for_its_pipeline_is_skipped_and_counted_then_drawn_the_frame_it_is_ready() {
    let mut device = Watched::new();
    let (mut host, opaque) = scene(&mut device, &[ViewRow::camera(WHOLE)]);
    host.drawable(opaque, at_x(0.0));
    let mut draws = Vec::new();
    let mut skipped = Vec::new();
    let count = |device: &mut Watched| -> usize {
        device
            .take()
            .iter()
            .map(|pass| {
                pass.views()
                    .iter()
                    .map(|view| view.draws.len())
                    .sum::<usize>()
            })
            .sum()
    };
    for number in 1..=4 {
        if number == 4 {
            // a batch of another variant: its pipeline is asked for this frame
            let mesh = host.cube(&mut device);
            let cutout = host.material(material_surface::CUTOUT, 0);
            let cutout = host.batch(mesh, cutout);
            host.drawable(cutout, at_x(3.0));
        }
        if number > 1 {
            host.begin();
        }
        host.plan();
        // the plan publishes the frame before's count
        skipped.push(host.core.frame.pipeline.skipped_draws);
        host.execute(&mut device);
        draws.push(count(&mut device));
    }
    for _ in 0..2 {
        host.frame(&mut device);
        skipped.push(host.core.frame.pipeline.skipped_draws);
        draws.push(count(&mut device));
    }
    // frame 1 makes the layouts, frame 2 asks for the key (pending until the device's next poll), frame 3 draws;
    // frame 4's new batch waits a frame and is drawn in frame 5
    assert_eq!(draws, [0, 0, 1, 1, 2, 2]);
    // (the tone map's one draw for the view waits one frame, its layout being made in `begin`: frame 1 counts the
    // three passes' draws, frame 2 the two scene passes'; the colour pass draws the geometry pass's plan again with
    // its own pipelines, asked for the same frames, so each draw waiting is counted twice: F5)
    assert_eq!(skipped, [0, 3, 2, 0, 2, 0]);
}

/// The material uniform as the frame's writes left it: the bytes of the buffer labelled `gbuffer/materials/scene`.
fn material_bytes(device: &mut Watched) -> Vec<u8> {
    let id = device
        .inner
        .log()
        .made_of(render_null::MadeKind::Buffer)
        .filter(|made| made.label == "gbuffer/materials/scene")
        .last()
        .expect("the material buffer")
        .id;
    let mut bytes = Vec::new();
    for (buffer, offset, data) in device.take_writes() {
        if buffer.0 != id {
            continue;
        }
        let end = offset as usize + data.len();
        if bytes.len() < end {
            bytes.resize(end, 0);
        }
        bytes[offset as usize..end].copy_from_slice(&data);
    }
    bytes
}

/// Float `at` of material row `row`'s record (256 bytes a row).
fn record_float(bytes: &[u8], row: usize, at: usize) -> f32 {
    let from = row * 256 + 4 * at;
    f32::from_le_bytes(bytes[from..from + 4].try_into().unwrap())
}

#[test]
fn a_rotated_rows_record_carries_its_rotations_cosine_and_sine_and_an_unrotated_one_zeros() {
    // the template's `transform_uv` reads `extra.zw` (floats 14 and 15 of the record): Babylon's `wAng` as its cosine
    // and sine; a rotation of 0 leaves them 0, the record as before the column had a rotation
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(WHOLE)];
    host.begin();
    let mesh = host.cube(&mut device);
    let rotated = host.material(material_surface::OPAQUE, 0);
    host.material_uv_rotation(rotated, 0.5);
    let plain = host.material(material_surface::OPAQUE, 0);
    for (at, material) in [rotated, plain].into_iter().enumerate() {
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(2.0 * at as f32));
    }
    host.plan();
    device.take_writes();
    host.execute(&mut device);
    let bytes = material_bytes(&mut device);
    let row = |handle| gbuffer_host::common::row(handle);
    let turn = [(0.5f64).cos() as f32, (0.5f64).sin() as f32];
    assert_eq!(
        [
            record_float(&bytes, row(rotated), 14),
            record_float(&bytes, row(rotated), 15)
        ],
        turn
    );
    assert_eq!(
        [
            record_float(&bytes, row(plain), 14),
            record_float(&bytes, row(plain), 15)
        ],
        [0.0, 0.0]
    );
    // the scale and offset beside it, as written
    assert_eq!(record_float(&bytes, row(rotated), 16), 1.0);
}
