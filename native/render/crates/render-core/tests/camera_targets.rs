//! Task V1's acceptance (`render-core/src/passes/scene.rs`' `own_sets`, the rule; the geometry, colour, tone map and
//! present passes), on the null device through the interface `render-wasm` uses, over the World-less scene of the
//! geometry pass's tests (`gbuffer_host`) with a present surface attached: views side by side share the targets as
//! before; a view whose rectangle shares a pixel with an earlier view's draws its geometry, colour and tone map into
//! targets of its own, its rectangle's size, and present composes the views in camera order, an own view replacing what
//! is under it where its camera clears and drawn over by its coverage where it does not (Babylon: each camera its own
//! targets, `frameGraph.ts` 6-7, `geometryPasses.ts` 65-82; `postChain.ts` 233); own targets no view needs any more
//! are given back. Task V1b: an own set is the graph's view `k` (its targets labelled `<pass>/target.<k>/<name>`), as
//! many as six stacked cameras have, each set's passes timed under the pass's one name; a view's rectangle on the
//! canvas has its edges rounded, and its texture is that rectangle's size (`passes/rect.rs`, FX6).

mod gbuffer_host;

use gbuffer_host::{at_x, common, Host, ViewRow, Watched, VIEWS};
use render_abi::tables::material_surface;
use render_abi::View;
use render_core::{frame, passes, Status};
use render_device::{ColorLoad, TextureId};
use render_null::{MadeKind, PassRecord};

const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
/// A minimap in the top right corner: 160 × 90 pixels at (480, 0) from the top left of 640 × 360.
const INSET: [f32; 4] = [0.75, 0.75, 0.25, 0.25];
const BLUE: [f32; 4] = [0.1, 0.2, 0.4, 1.0];
const RED: [f32; 4] = [0.5, 0.0, 0.0, 1.0];
/// No background of its own (alpha 0): the camera does not clear.
const NONE: [f32; 4] = [0.3, 0.3, 0.3, 0.0];
/// 0.5 by the sRGB curve, (0.555 / 1.055)^2.4 (the colour pass's background, as `colour_pass.rs` has it).
const RED_LINEAR: f64 = 0.21404114048223244;

const GBUFFER: &str = "gbuffer/draw/scene";
const COLOUR: &str = "colour/draw/scene";
const TONEMAP: &str = "tonemap/draw/finish";
const PRESENT: &str = "present/canvas/surface";

/// A host of `views` with one opaque cube at the origin and a present surface of 640 × 360 attached; the surface's
/// handle.
fn host_with(device: &mut Watched, views: &[[f32; 4]]) -> (Host, u32) {
    let mut host = Host::new();
    // room for every view and its geometry pass row
    host.capacities.views = host.capacities.views.max(views.len() as u32);
    host.capacities.passes = host.capacities.passes.max(views.len() as u32);
    host.views = views.iter().map(|&rect| ViewRow::camera(rect)).collect();
    host.begin();
    let mesh = host.cube(device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    let surface = passes::present_surface_attach(&mut host.core.passes, device, Box::new(()));
    assert_ne!(surface, 0);
    assert_eq!(
        passes::present_surface_configure(
            &mut host.core.passes,
            &mut host.core.graph,
            Some(device),
            surface,
            640,
            360
        ),
        Status::Ok
    );
    (host, surface)
}

/// The rest of the begun frame, each view's clear `clears[row]` and shown on `surface`, then plan and execute.
fn finish_frame(host: &mut Host, device: &mut Watched, surface: u32, clears: &[[f32; 4]]) {
    for row in 0..host.views.len() {
        let clear = clears.get(row).copied().unwrap_or(NONE);
        // SAFETY: `cell` checks the row; each column is written with its own row type.
        unsafe {
            common::cell::<[f32; 4]>(&mut host.core, VIEWS, View::clear.index(), row).write(clear);
            common::cell::<[f32; 4]>(&mut host.core, VIEWS, View::backdrop.index(), row)
                .write([0.0; 4]);
            common::cell::<u32>(&mut host.core, VIEWS, View::present_surface.index(), row)
                .write(surface);
        }
    }
    host.plan();
    assert_eq!(
        frame::execute_frame(&mut host.core, device, surface),
        Status::Ok
    );
}

/// One whole frame.
fn frame_of(host: &mut Host, device: &mut Watched, surface: u32, clears: &[[f32; 4]]) {
    host.begin();
    finish_frame(host, device, surface, clears);
}

/// Three frames, so every pass's pipelines are ready, then one more whose render passes alone are returned.
fn settled(
    host: &mut Host,
    device: &mut Watched,
    surface: u32,
    clears: &[[f32; 4]],
) -> Vec<PassRecord> {
    finish_frame(host, device, surface, clears);
    for _ in 0..3 {
        frame_of(host, device, surface, clears);
    }
    one_frame(host, device, surface, clears)
}

/// One whole frame's render passes.
fn one_frame(
    host: &mut Host,
    device: &mut Watched,
    surface: u32,
    clears: &[[f32; 4]],
) -> Vec<PassRecord> {
    let from = device.inner.log().passes.len();
    frame_of(host, device, surface, clears);
    device.inner.log().passes[from..].to_vec()
}

fn passes_of<'a>(log: &'a [PassRecord], label: &str) -> Vec<&'a PassRecord> {
    log.iter().filter(|pass| pass.label == label).collect()
}

/// The textures made with a label ending in `name`, and their sizes.
fn made(device: &Watched, name: &str) -> Vec<(TextureId, [u32; 2])> {
    device
        .inner
        .log()
        .made_of(MadeKind::Texture)
        .filter(|made| made.label.ends_with(&format!("/{name}")))
        .map(|made| {
            let id = TextureId(made.id);
            let size = device
                .inner
                .texture(id)
                .map_or([0, 0], |texture| [texture.width, texture.height]);
            (id, size)
        })
        .collect()
}

/// Every texture made for an own set (a graph view's instance, labelled `<pass>/target.<k>/<name>`).
fn own_textures(device: &Watched) -> Vec<TextureId> {
    device
        .inner
        .log()
        .made_of(MadeKind::Texture)
        .filter(|made| made.label.contains("/target."))
        .map(|made| TextureId(made.id))
        .collect()
}

/// The present pass's draws: each one's scissor and its pipeline's label and fragment entry.
fn presented(device: &Watched, log: &[PassRecord]) -> Vec<([u32; 4], String, String)> {
    let present = passes_of(log, PRESENT);
    assert_eq!(present.len(), 1, "one present a frame");
    present[0]
        .draws
        .iter()
        .map(|draw| {
            let pipeline = device
                .inner
                .pipeline(draw.pipeline)
                .expect("a live pipeline");
            (
                draw.scissor.expect("a scissor a view"),
                pipeline.label.clone(),
                pipeline.fragment_entry.clone().unwrap_or_default(),
            )
        })
        .collect()
}

fn clear_of(pass: &PassRecord) -> [f64; 4] {
    let [ColorLoad::Clear(clear)] = pass.color_load[..] else {
        panic!("not one cleared target: {:?}", pass.color_load)
    };
    clear
}

#[test]
fn views_side_by_side_share_the_targets_and_are_presented_as_before() {
    let mut device = Watched::new();
    let (mut host, surface) = host_with(&mut device, &[LEFT, RIGHT]);
    let log = settled(&mut host, &mut device, surface, &[BLUE, RED]);
    assert!(
        own_textures(&device).is_empty(),
        "no target of a view's own"
    );
    for label in [GBUFFER, COLOUR, TONEMAP] {
        assert_eq!(passes_of(&log, label).len(), 1, "{label}: one pass");
    }
    let drawn = presented(&device, &log);
    assert_eq!(drawn.len(), 2);
    assert_eq!(drawn[0].0, [0, 0, 320, 360]);
    assert_eq!(drawn[1].0, [320, 0, 320, 360]);
    for (_, label, entry) in &drawn {
        assert_eq!(
            (label.as_str(), entry.as_str()),
            ("present/canvas/bgra8unorm", "fs_main")
        );
    }
}

#[test]
fn a_view_inside_another_draws_into_targets_of_its_own_and_is_presented_after_it_in_its_rectangle()
{
    let mut device = Watched::new();
    let (mut host, surface) = host_with(&mut device, &[WHOLE, INSET]);
    let log = settled(&mut host, &mut device, surface, &[BLUE, RED]);

    // its targets: the shared ones' formats at its rectangle's size
    for name in [
        "target.1/depth",
        "target.1/gbuffer.normal",
        "target.1/gbuffer.albedo",
        "target.1/scene_colour",
        "target.1/finish",
    ] {
        let textures = made(&device, name);
        assert_eq!(textures.len(), 1, "{name} made once");
        assert_eq!(textures[0].1, [160, 90], "{name}");
    }
    let depth = made(&device, "target.1/depth")[0].0;
    let scene_colour = made(&device, "target.1/scene_colour")[0].0;
    let finish = made(&device, "target.1/finish")[0].0;

    // the geometry: the shared pass draws the first view in its rectangle, the own pass the inset over the whole of
    // its targets
    let gbuffer = passes_of(&log, GBUFFER);
    assert_eq!(gbuffer.len(), 2);
    assert_eq!(gbuffer[1].depth_view.map(|view| view.texture), Some(depth));
    assert!(!gbuffer[1].draws.is_empty(), "the inset's cube");
    for draw in &gbuffer[1].draws {
        assert_eq!(draw.viewport, Some([0.0, 0.0, 160.0, 90.0, 0.0, 1.0]));
        assert_eq!(draw.scissor, Some([0, 0, 160, 90]));
    }
    for draw in &gbuffer[0].draws {
        assert_eq!(draw.scissor, Some([0, 0, 640, 360]));
    }

    // the colour: the own pass clears to the inset's background, over its own depth, draws in its whole target
    let colour = passes_of(&log, COLOUR);
    assert_eq!(colour.len(), 2);
    let clear = clear_of(colour[1]);
    assert!(
        (clear[0] - RED_LINEAR).abs() < 1e-6 && clear[1..] == [0.0, 0.0, 1.0],
        "{clear:?}"
    );
    assert_eq!(
        colour[1].color_views[0].map(|view| view.texture),
        Some(scene_colour)
    );
    assert_eq!(colour[1].depth_view.map(|view| view.texture), Some(depth));
    assert!(colour[1]
        .draws
        .iter()
        .all(|draw| draw.scissor == Some([0, 0, 160, 90])));
    assert!(
        colour[1]
            .draws
            .iter()
            .all(|draw| draw.index_format.is_some()),
        "no fill"
    );

    // the tone map: the inset's into its own finish
    let tonemap = passes_of(&log, TONEMAP);
    assert_eq!(tonemap.len(), 2);
    assert_eq!(
        tonemap[0].draws.len(),
        1,
        "the first view alone in the shared finish"
    );
    assert_eq!(
        tonemap[1].color_views[0].map(|view| view.texture),
        Some(finish)
    );
    assert_eq!(tonemap[1].draws.len(), 1);
    assert_eq!(tonemap[1].draws[0].scissor, Some([0, 0, 160, 90]));

    // present: the first view, then the inset over it in its rectangle, its finish read across its viewport and
    // replacing what is under it (its camera clears)
    let drawn = presented(&device, &log);
    assert_eq!(drawn.len(), 2);
    assert_eq!(
        drawn[0],
        (
            [0, 0, 640, 360],
            "present/canvas/bgra8unorm".into(),
            "fs_main".into()
        )
    );
    assert_eq!(
        drawn[1],
        (
            [480, 0, 160, 90],
            "present/view/bgra8unorm".into(),
            "fs_view".into()
        )
    );
}

#[test]
fn a_view_with_no_background_over_another_clears_to_transparent_and_is_drawn_over_by_its_coverage()
{
    let mut device = Watched::new();
    let (mut host, surface) = host_with(&mut device, &[WHOLE, INSET]);
    let log = settled(&mut host, &mut device, surface, &[BLUE, NONE]);
    // where the inset's geometry wrote no depth its colour pass draws nothing: its target keeps the clear, alpha 0
    let colour = passes_of(&log, COLOUR);
    assert_eq!(clear_of(colour[1]), [0.0; 4]);
    let tonemap = passes_of(&log, TONEMAP);
    assert_eq!(clear_of(tonemap[1]), [0.0; 4]);
    let drawn = presented(&device, &log);
    assert_eq!(
        drawn[1],
        (
            [480, 0, 160, 90],
            "present/over/bgra8unorm".into(),
            "fs_view".into()
        )
    );
}

#[test]
fn three_stacked_views_each_draw_into_targets_of_their_own_and_are_presented_in_camera_order() {
    let mut device = Watched::new();
    let views = [WHOLE, [0.1, 0.4, 0.5, 0.5], [0.2, 0.6, 0.2, 0.2]];
    let (mut host, surface) = host_with(&mut device, &views);
    let log = settled(&mut host, &mut device, surface, &[BLUE, NONE, RED]);
    assert_eq!(made(&device, "target.1/finish")[0].1, [320, 180]);
    assert_eq!(made(&device, "target.2/finish")[0].1, [128, 72]);
    for label in [GBUFFER, COLOUR, TONEMAP] {
        assert_eq!(passes_of(&log, label).len(), 3, "{label}");
    }
    let drawn = presented(&device, &log);
    let order: Vec<_> = drawn
        .iter()
        .map(|(scissor, label, _)| (*scissor, label.as_str()))
        .collect();
    assert_eq!(
        order,
        [
            ([0, 0, 640, 360], "present/canvas/bgra8unorm"),
            // 0.1 × 640, 360 − 0.9 × 360; 0.5 × 640 by 0.5 × 360
            ([64, 36, 320, 180], "present/over/bgra8unorm"),
            ([128, 72, 128, 72], "present/view/bgra8unorm"),
        ]
    );
}

#[test]
fn six_stacked_views_each_but_the_first_draw_into_a_graph_view_of_their_own_each_set_timed() {
    // V1b: past V1's four sets; each view inside the one before
    let mut device = Watched::new();
    let views: Vec<[f32; 4]> = (0..6)
        .map(|at| {
            let inset = 0.05 * at as f32;
            [inset, inset, 1.0 - 2.0 * inset, 1.0 - 2.0 * inset]
        })
        .collect();
    let (mut host, surface) = host_with(&mut device, &views);
    let clears = [BLUE, RED, NONE, RED, NONE, RED];
    let log = settled(&mut host, &mut device, surface, &clears);
    for k in 1..=5 {
        let finish = made(&device, &format!("target.{k}/finish"));
        assert_eq!(finish.len(), 1, "set {k}'s finish made once");
        let side = 1.0 - 0.1 * k as f32;
        let want = [
            (side * 640.0 + 0.5).floor() as u32,
            (side * 360.0 + 0.5).floor() as u32,
        ];
        assert_eq!(finish[0].1, want, "set {k}");
        assert_eq!(
            made(&device, &format!("target.{k}/depth")).len(),
            1,
            "set {k}"
        );
    }
    assert!(made(&device, "target.6/finish").is_empty());
    assert_eq!(
        own_textures(&device).len(),
        5 * 8,
        "eight targets a set, five sets"
    );
    for label in [GBUFFER, COLOUR, TONEMAP] {
        let passes = passes_of(&log, label);
        assert_eq!(passes.len(), 6, "{label}: the shared pass and five sets'");
        // every set's pass is timed, under the pass's one name (the host sums them)
        let tags: Vec<_> = passes.iter().map(|pass| pass.timestamp).collect();
        assert!(tags.iter().all(|tag| tag.is_some()), "{label}: {tags:?}");
        assert!(
            tags.windows(2).all(|pair| pair[0] == pair[1]),
            "{label}: one name, {tags:?}"
        );
    }
    let drawn = presented(&device, &log);
    assert_eq!(drawn.len(), 6, "every camera presented, in camera order");
    assert_eq!(drawn[0].1, "present/canvas/bgra8unorm");
    for (at, (_, label, entry)) in drawn.iter().enumerate().skip(1) {
        let want = if clears[at][3] >= 0.5 { "view" } else { "over" };
        assert_eq!(label, &format!("present/{want}/bgra8unorm"), "camera {at}");
        assert_eq!(entry, "fs_view");
    }
}

#[test]
fn a_fractional_rectangles_targets_are_the_size_of_the_pixels_it_covers_on_the_canvas() {
    // the cameras3d fixture's inset, on 640 × 360: its edges at 422.4 and 627.2 across, 223.2 and 345.6 up from the
    // bottom, each rounded (`passes/rect.rs`, FX6), and its texture that size, presented a texel a pixel. (Babylon
    // floors x, y, the width and the height each on its own and rounds the texture's sides, 205 × 122 stretched over
    // 204 × 122 at 422, 15, which this test pinned until then: ruling R107)
    let mut device = Watched::new();
    let (mut host, surface) = host_with(&mut device, &[WHOLE, [0.66, 0.62, 0.32, 0.34]]);
    let log = settled(&mut host, &mut device, surface, &[BLUE, RED]);
    for name in ["target.1/depth", "target.1/scene_colour", "target.1/finish"] {
        assert_eq!(made(&device, name)[0].1, [205, 123], "{name}");
    }
    let drawn = presented(&device, &log);
    assert_eq!(drawn[1].0, [422, 14, 205, 123]);
    // its own passes draw over the whole of its texture
    for label in [GBUFFER, COLOUR, TONEMAP] {
        let own = passes_of(&log, label)[1];
        assert!(
            own.draws
                .iter()
                .all(|draw| draw.scissor == Some([0, 0, 205, 123])),
            "{label}"
        );
    }
}

#[test]
fn a_view_that_stops_overlapping_gives_its_targets_back() {
    let mut device = Watched::new();
    let (mut host, surface) = host_with(&mut device, &[WHOLE, INSET]);
    settled(&mut host, &mut device, surface, &[BLUE, RED]);
    let own = own_textures(&device);
    assert_eq!(
        own.len(),
        8,
        "depth, five G-buffer planes, scene colour and finish"
    );
    assert!(own.iter().all(|&id| device.inner.texture(id).is_some()));

    // split screen from now on: nothing overlaps, the own targets are no longer declared
    host.views = vec![ViewRow::camera(LEFT), ViewRow::camera(RIGHT)];
    for _ in 0..5 {
        frame_of(&mut host, &mut device, surface, &[BLUE, RED]);
    }
    assert!(
        own.iter().all(|&id| device.inner.texture(id).is_none()),
        "the own targets are destroyed once the graph has kept them its frames"
    );
    assert_eq!(own_textures(&device).len(), 8, "and none made again");
    let log = one_frame(&mut host, &mut device, surface, &[BLUE, RED]);
    assert_eq!(passes_of(&log, COLOUR).len(), 1);
    assert_eq!(presented(&device, &log).len(), 2);
}
