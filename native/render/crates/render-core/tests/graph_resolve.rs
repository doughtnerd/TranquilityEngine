//! The resolve target from the graph to the device (task D1b): a pass that resolves a multisampled colour attachment
//! (`PassBuilder::colour_resolved_to`, or `colour` and `resolve`) gets each attachment's resolve target beside it
//! (`PassTargets::resolve`), which `Device::render_pass_resolved` takes; and the graph checks what WebGPU asks of a
//! multisampled texture and of a resolve before anything is made.

mod graph_host;

use graph_host::Host;
use render_core::graph::{GraphErrorKind, GraphState, PassId, TextureDecl};
use render_core::Status;
use render_device::{
    texture_usage, ColorLoad, DepthLoad, Device, RenderPassDesc, TextureFormat, TextureViewId,
};
use render_null::NullDevice;

const MSAA: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float).samples(4);
const SCENE: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float);

/// Two colour attachments, the second resolved; a 4x depth; a later pass samples the resolve.
fn msaa(graph: &mut GraphState) -> PassId {
    let pass = graph
        .add_pass("colour")
        .create(
            "ids",
            TextureDecl::surface(TextureFormat::Rgba8Unorm).samples(4),
        )
        .create("scene_msaa", MSAA)
        .create(
            "depth_msaa",
            TextureDecl::surface(TextureFormat::Depth32Float).samples(4),
        )
        .create("scene", SCENE)
        .colour("ids", ColorLoad::Clear([0.0; 4]), false)
        .colour_resolved_to("scene_msaa", ColorLoad::Clear([0.0; 4]), false, "scene")
        .depth("depth_msaa", DepthLoad::Clear(0.0), false)
        .id();
    graph.add_pass("present").sample("scene");
    pass
}

#[test]
fn each_colour_attachment_has_its_resolve_target_beside_it_and_the_device_resolves_into_it() {
    let mut host = Host::new(128, 64);
    let mut device = NullDevice::new();
    let (status, pass) = host.compile(&mut device, msaa);
    assert_eq!(status, Status::Ok, "{:?}", host.graph.error());
    let targets = host.graph.targets(pass).unwrap();
    let scene = host.graph.texture("scene").unwrap();
    assert_eq!(targets.colour.len(), 2);
    assert_eq!(targets.resolve, [TextureViewId::NULL, scene.view]);
    assert!(targets.resolves());
    let made = device.texture(scene.texture).unwrap();
    assert_eq!(
        made.usage,
        texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING
    );

    // what a pass gives the device
    let encoder = device.encoder_begin("colour").unwrap();
    device
        .render_pass_resolved(
            encoder,
            &RenderPassDesc {
                label: "colour",
                color: targets.colour,
                depth: targets.depth,
                timestamp: None,
            },
            targets.resolve,
            &[],
            &[],
        )
        .unwrap();
    device.submit(encoder).unwrap();
    let logged = &device.log().passes[0];
    assert_eq!(logged.color_resolve, [TextureViewId::NULL, scene.view]);
}

#[test]
fn a_pass_that_resolves_nothing_has_no_resolve_target() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let pass = host.frame(&mut device, |graph| {
        let pass = graph
            .add_pass("colour")
            .create("scene", SCENE)
            .colour("scene", ColorLoad::Clear([0.0; 4]), true)
            .id();
        graph.add_pass("present").sample("scene");
        pass
    });
    let targets = host.graph.targets(pass).unwrap();
    assert_eq!(targets.resolve, [TextureViewId::NULL]);
    assert!(!targets.resolves());
}

#[test]
fn what_webgpu_refuses_of_a_multisampled_texture_or_a_resolve_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 7] = [
        (
            "8 samples",
            |graph| {
                graph.add_pass("p").create("a", SCENE.samples(8)).colour(
                    "a",
                    ColorLoad::Clear([0.0; 4]),
                    true,
                );
            },
            GraphErrorKind::BadSamples,
        ),
        (
            "2 samples",
            |graph| {
                graph.add_pass("p").create("a", SCENE.samples(2)).colour(
                    "a",
                    ColorLoad::Clear([0.0; 4]),
                    true,
                );
            },
            GraphErrorKind::BadSamples,
        ),
        (
            "a multisampled chain of levels",
            |graph| {
                graph.add_pass("p").create("a", MSAA.mips(2)).colour_at(
                    "a",
                    render_core::graph::Subresource::mip(0),
                    ColorLoad::Clear([0.0; 4]),
                    true,
                );
            },
            GraphErrorKind::BadSamples,
        ),
        (
            "a multisampled array",
            |graph| {
                graph.add_pass("p").create("a", MSAA.layers(2)).colour_at(
                    "a",
                    render_core::graph::Subresource::layer(0),
                    ColorLoad::Clear([0.0; 4]),
                    true,
                );
            },
            GraphErrorKind::BadSamples,
        ),
        (
            "a multisampled storage texture",
            |graph| {
                graph
                    .add_pass("p")
                    .create("a", MSAA.usage(texture_usage::STORAGE_BINDING))
                    .colour("a", ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::BadSamples,
        ),
        (
            "a resolve of a format that does not resolve",
            |graph| {
                graph
                    .add_pass("p")
                    .create(
                        "a",
                        TextureDecl::surface(TextureFormat::R32Float).samples(4),
                    )
                    .create("b", TextureDecl::surface(TextureFormat::R32Float))
                    .colour_resolved_to("a", ColorLoad::Clear([0.0; 4]), false, "b");
            },
            GraphErrorKind::BadResolve,
        ),
        (
            "a resolve into a whole array",
            |graph| {
                graph
                    .add_pass("p")
                    .create("a", MSAA)
                    .create("b", SCENE.layers(2))
                    .colour_resolved_to("a", ColorLoad::Clear([0.0; 4]), false, "b");
            },
            GraphErrorKind::BadResolve,
        ),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
    }
}
