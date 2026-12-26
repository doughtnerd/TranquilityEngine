//! A view's own instances of a named resource (task D1b, for task V1: a camera whose rectangle overlaps an earlier
//! camera's gets its own depth and G-buffer targets, `docs/plans/2026-12-core-frame-cm2.md` R85): a pass declared in
//! view `n` (`PassBuilder::view`) creates and uses view `n`'s instance of a name, beside view 0's (the frame's), and
//! falls back to view 0's for a name its view has no instance of; `PassBuilder::access_view` names a view outright.

mod graph_host;

use graph_host::{made_named, Host};
use render_core::graph::{
    Access, GraphErrorKind, GraphState, PassId, Subresource, TextureDecl, MAX_VIEWS,
};
use render_core::Status;
use render_device::{ColorLoad, DepthLoad, TextureFormat};
use render_null::NullDevice;

const COLOUR: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float);
const DEPTH: TextureDecl = TextureDecl::surface(TextureFormat::Depth32Float);

/// Camera 0 draws `depth` and `scene_colour`; camera 1, overlapping it, draws its own `depth` (view 1) over the same
/// `scene_colour`; present samples `scene_colour` and both depths (so both live to the frame's end, and neither is
/// lent the other's texture).
fn two_cameras(graph: &mut GraphState) -> (PassId, PassId) {
    let first = graph
        .add_pass("colour")
        .create("scene_colour", COLOUR)
        .create("depth", DEPTH)
        .colour("scene_colour", ColorLoad::Clear([0.0; 4]), true)
        .depth("depth", DepthLoad::Clear(0.0), true)
        .id();
    let second = graph
        .add_pass("colour_1")
        .view(1)
        .create("depth", DEPTH)
        .colour("scene_colour", ColorLoad::Load, true)
        .depth("depth", DepthLoad::Clear(0.0), true)
        .id();
    graph
        .add_pass("present")
        .sample("scene_colour")
        .access_view("depth", 0, Access::Sampled, Subresource::WHOLE)
        .access_view("depth", 1, Access::Sampled, Subresource::WHOLE);
    (first, second)
}

#[test]
fn a_views_own_instance_of_a_name_is_another_texture_and_a_name_it_has_not_is_the_frames() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (first, second) = host.frame(&mut device, two_cameras);
    let depth_0 = host.graph.texture("depth").unwrap();
    let depth_1 = host.graph.texture_in("depth", 1).unwrap();
    assert_ne!(
        depth_0.texture, depth_1.texture,
        "each camera has its own depth"
    );
    assert_eq!(host.graph.texture_in("depth", 0), Some(depth_0));
    assert!(
        host.graph.texture_in("scene_colour", 1).is_none(),
        "view 1 has no scene colour of its own"
    );

    let first = host.graph.targets(first).unwrap();
    let second = host.graph.targets(second).unwrap();
    assert_eq!((first.view, second.view), (0, 1));
    assert_eq!(first.depth.unwrap().view, depth_0.view);
    assert_eq!(second.depth.unwrap().view, depth_1.view);
    // camera 1 draws over camera 0's picture
    assert_eq!(second.colour[0].view, first.colour[0].view);
    assert_eq!(
        second.colour[0].view,
        host.graph.texture("scene_colour").unwrap().view
    );
    // labelled by view
    assert_eq!(made_named(&device, "colour/target/depth"), 1);
    assert_eq!(made_named(&device, "colour_1/target.1/depth"), 1);
}

#[test]
fn a_view_still_declared_keeps_its_targets_frame_to_frame() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, two_cameras);
    let depth_1 = host.graph.texture_in("depth", 1).unwrap();
    let made = graph_host::textures_made(&device);
    host.frame(&mut device, two_cameras);
    assert_eq!(host.graph.texture_in("depth", 1), Some(depth_1));
    assert_eq!(
        graph_host::textures_made(&device),
        made,
        "a steady frame makes nothing"
    );
}

#[test]
fn a_pass_reads_another_views_instance_by_naming_the_view() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let compose = host.frame(&mut device, |graph| {
        graph
            .add_pass("camera_1")
            .view(1)
            .create("scene_colour", COLOUR)
            .colour("scene_colour", ColorLoad::Clear([0.0; 4]), true);
        graph
            .add_pass("camera_0")
            .create("scene_colour", COLOUR)
            .colour("scene_colour", ColorLoad::Clear([0.0; 4]), true);
        // a view-0 pass composing camera 1's picture over camera 0's
        graph
            .add_pass("compose")
            .access_view("scene_colour", 1, Access::Sampled, Subresource::WHOLE)
            .colour("scene_colour", ColorLoad::Load, true)
            .id()
    });
    let targets = host.graph.targets(compose).unwrap();
    assert_eq!(targets.reads.len(), 1);
    assert_eq!(targets.reads[0].view, 1);
    assert_eq!(
        Some(targets.reads[0].texture),
        host.graph.texture_in("scene_colour", 1)
    );
    assert_eq!(
        targets.colour[0].view,
        host.graph.texture("scene_colour").unwrap().view
    );
}

#[test]
fn each_views_history_is_its_own() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let history = COLOUR.history();
    // each camera reads its own last frame while it draws this frame's
    let taa = |graph: &mut GraphState| {
        for view in 0..2 {
            graph
                .add_pass(["taa", "taa_1"][usize::from(view)])
                .view(view)
                .create("taa_history", history)
                .sample("taa_history")
                .colour("taa_history", ColorLoad::Clear([0.0; 4]), true);
        }
    };
    host.frame(&mut device, taa);
    assert!(!host.graph.history_valid_in("taa_history", 1));
    host.frame(&mut device, taa);
    assert!(host.graph.history_valid_in("taa_history", 0));
    assert!(host.graph.history_valid_in("taa_history", 1));
    assert_ne!(
        host.graph.texture_in("taa_history", 0),
        host.graph.texture_in("taa_history", 1)
    );
}

#[test]
fn a_name_made_twice_in_one_view_or_a_view_past_the_last_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 3] = [
        (
            "twice in view 1",
            |graph| {
                graph.add_pass("a").view(1).create("depth", DEPTH);
                graph.add_pass("b").view(1).create("depth", DEPTH);
            },
            GraphErrorKind::CreatedTwice,
        ),
        (
            "a view past the last",
            |graph| {
                graph.add_pass("a").view(MAX_VIEWS);
            },
            GraphErrorKind::BadDescription,
        ),
        (
            "another view's instance no pass made",
            |graph| {
                graph.add_pass("a").create("x", COLOUR).colour(
                    "x",
                    ColorLoad::Clear([0.0; 4]),
                    true,
                );
                graph
                    .add_pass("b")
                    .access_view("x", 2, Access::Sampled, Subresource::WHOLE);
            },
            GraphErrorKind::NeverCreated,
        ),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
    }
    // one name in two views is two instances
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, two_cameras);
    assert!(host.graph.created_in("depth", 1) && host.graph.created_in("depth", 0));
    assert!(!host.graph.created_in("scene_colour", 1));
}
