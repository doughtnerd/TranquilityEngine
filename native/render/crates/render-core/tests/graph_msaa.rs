//! Multisampled targets and their resolves in the frame graph (task D1, for F21's MSAA: `core-frame.md` §5, "MSAA
//! targets and resolve"): a pass draws into a multisampled attachment and resolves it into a single-sampled texture
//! a later pass samples, through `TextureDecl::samples` and `PassBuilder::resolve`.
//!
//! The device's render pass has no resolve target yet (`render_device::ColorAttachment`): the graph declares, checks
//! and hands over the resolve (`PassTargets::bound`); the pass gives it to the device once the device takes it.

mod graph_host;

use graph_host::Host;
use render_core::graph::{Access, GraphErrorKind, GraphState, TextureDecl};
use render_core::Status;
use render_device::{texture_usage, ColorLoad, DepthLoad, TextureFormat};
use render_null::NullDevice;

const MSAA: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float).samples(4);

/// The colour pass draws 4x into `scene_msaa` with a 4x depth, drops both, and resolves into `scene`.
fn msaa(graph: &mut GraphState) -> render_core::graph::PassId {
    let colour = graph
        .add_pass("colour")
        .create("scene_msaa", MSAA)
        .create(
            "depth_msaa",
            TextureDecl::surface(TextureFormat::Depth32Float).samples(4),
        )
        .create("scene", TextureDecl::surface(TextureFormat::Rgba16Float))
        .colour("scene_msaa", ColorLoad::Clear([0.0; 4]), false)
        .depth("depth_msaa", DepthLoad::Clear(0.0), false)
        .resolve("scene_msaa", "scene")
        .id();
    graph.add_pass("present").sample("scene");
    colour
}

#[test]
fn a_multisampled_attachment_is_resolved_into_a_texture_a_later_pass_samples() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let colour = host.frame(&mut device, msaa);
    assert!(!host.graph.culled(colour), "the resolve is read");
    let targets = host.graph.targets(colour).unwrap();
    assert_eq!((targets.size, targets.samples), ([320, 180], 4));
    assert_eq!(targets.colour.len(), 1);
    assert_eq!(targets.bound.len(), 1);
    let resolve = targets.bound[0];
    assert_eq!(
        (resolve.name, resolve.access),
        (
            "scene",
            Access::Resolve {
                from: "scene_msaa"
            }
        )
    );
    assert_eq!(Some(resolve.texture), host.graph.texture("scene"));
    let made = |name| {
        device
            .texture(host.graph.texture(name).unwrap().texture)
            .unwrap()
    };
    assert_eq!(made("scene_msaa").samples, 4);
    assert_eq!(made("depth_msaa").samples, 4);
    let scene = made("scene");
    assert_eq!(scene.samples, 1);
    assert_eq!(
        scene.usage,
        texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING
    );
}

#[test]
fn a_resolve_from_what_is_not_a_multisampled_attachment_of_the_pass_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 4] = [
        ("into a multisampled texture", |graph| {
            graph
                .add_pass("p")
                .create("a", MSAA)
                .create("b", MSAA)
                .colour("a", ColorLoad::Clear([0.0; 4]), false)
                .resolve("a", "b");
        }, GraphErrorKind::BadResolve),
        ("from a single-sampled attachment", |graph| {
            graph
                .add_pass("p")
                .create("a", TextureDecl::surface(TextureFormat::Rgba16Float))
                .create("b", TextureDecl::surface(TextureFormat::Rgba16Float))
                .colour("a", ColorLoad::Clear([0.0; 4]), false)
                .resolve("a", "b");
        }, GraphErrorKind::BadResolve),
        ("into another format", |graph| {
            graph
                .add_pass("p")
                .create("a", MSAA)
                .create("b", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                .colour("a", ColorLoad::Clear([0.0; 4]), false)
                .resolve("a", "b");
        }, GraphErrorKind::BadResolve),
        ("from what the pass does not draw", |graph| {
            graph
                .add_pass("p")
                .create("a", MSAA)
                .create("b", TextureDecl::surface(TextureFormat::Rgba16Float))
                .create("c", MSAA)
                .colour("c", ColorLoad::Clear([0.0; 4]), false)
                .resolve("a", "b");
        }, GraphErrorKind::BadResolve),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
    }
}

#[test]
fn multisampled_attachments_of_different_sample_counts_are_refused() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (status, ()) = host.compile(&mut device, |graph| {
        graph
            .add_pass("p")
            .create("a", MSAA)
            .create(
                "d",
                TextureDecl::surface(TextureFormat::Depth32Float).samples(2),
            )
            .colour("a", ColorLoad::Clear([0.0; 4]), true)
            .depth("d", DepthLoad::Clear(0.0), true);
    });
    assert_eq!(status, Status::BadArgument);
    assert_eq!(
        host.graph.error().unwrap().kind,
        GraphErrorKind::AttachmentsDiffer
    );
}
