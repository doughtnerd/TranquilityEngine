//! The size sources of the frame graph's textures (task D1; `architecture.md` §10, "its size source (the view's
//! internal size, output size, a fixed size, or another resource's)"; ADR 0780 §2, targets at the upscaler's largest
//! internal size): through `Size` in a pass's declarations and `GraphState::set_internal_size`.

mod graph_host;

use graph_host::{label, made_named, Host};
use render_core::graph::{GraphErrorKind, GraphState, Size, TextureDecl};
use render_core::Status;
use render_device::{ColorLoad, TextureFormat};
use render_null::NullDevice;

/// An internal-size target, a half-internal one, one the size of the half, and the output-size finish.
fn upscaling(graph: &mut GraphState) {
    graph
        .add_pass("colour")
        .create(
            "scene",
            TextureDecl::new(TextureFormat::Rgba16Float, Size::Internal),
        )
        .colour("scene", ColorLoad::Clear([0.0; 4]), true);
    graph
        .add_pass("ao")
        .create(
            "ao",
            TextureDecl::new(TextureFormat::R16Float, Size::InternalScaled(0.5)),
        )
        .create(
            "ao_blur",
            TextureDecl::new(TextureFormat::R16Float, Size::Like("ao")),
        )
        .sample("scene")
        .colour("ao", ColorLoad::Clear([0.0; 4]), true)
        .colour("ao_blur", ColorLoad::Clear([0.0; 4]), true);
    graph
        .add_pass("upscale")
        .create("finish", TextureDecl::surface(TextureFormat::Rgba8Unorm))
        .sample("scene")
        .sample("ao_blur")
        .colour("finish", ColorLoad::Clear([0.0; 4]), true);
    graph.add_pass("present").sample("finish");
}

fn size_of(host: &Host, device: &NullDevice, name: &str) -> [u32; 2] {
    let made = device
        .texture(host.graph.texture(name).unwrap().texture)
        .unwrap();
    [made.width, made.height]
}

#[test]
fn internal_targets_follow_the_internal_size_and_the_output_ones_the_surface() {
    let mut host = Host::new(1920, 1080);
    let mut device = NullDevice::new();
    // none set: the surface's
    assert_eq!(host.graph.internal_size(), [1920, 1080]);
    host.frame(&mut device, upscaling);
    assert_eq!(size_of(&host, &device, "scene"), [1920, 1080]);

    // the upscaler's largest internal size (a 1.5x mode)
    host.graph.set_internal_size(1280, 720);
    assert_eq!(host.graph.internal_size(), [1280, 720]);
    host.frame(&mut device, upscaling);
    assert_eq!(size_of(&host, &device, "scene"), [1280, 720]);
    assert_eq!(size_of(&host, &device, "ao"), [640, 360]);
    assert_eq!(size_of(&host, &device, "ao_blur"), [640, 360]);
    assert_eq!(size_of(&host, &device, "finish"), [1920, 1080]);
    // the output-size target was not made again
    assert_eq!(made_named(&device, &label("upscale", "finish")), 1);
    assert_eq!(made_named(&device, &label("colour", "scene")), 2);

    // 0 is the surface's again
    host.graph.set_internal_size(0, 0);
    host.frame(&mut device, upscaling);
    assert_eq!(size_of(&host, &device, "scene"), [1920, 1080]);
}

#[test]
fn a_size_like_a_resource_not_created_before_it_or_a_bad_internal_scale_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 3] = [
        (
            "like a resource created after it",
            |graph| {
                graph
                    .add_pass("a")
                    .create(
                        "copy",
                        TextureDecl::new(TextureFormat::Rgba8Unorm, Size::Like("original")),
                    )
                    .create("original", TextureDecl::fixed(TextureFormat::Rgba8Unorm, 8, 8));
            },
            GraphErrorKind::NeverCreated,
        ),
        (
            "like a resource nobody created",
            |graph| {
                graph.add_pass("a").create(
                    "copy",
                    TextureDecl::new(TextureFormat::Rgba8Unorm, Size::Like("nobody")),
                );
            },
            GraphErrorKind::NeverCreated,
        ),
        (
            "an internal scale that is not positive",
            |graph| {
                graph.add_pass("a").create(
                    "t",
                    TextureDecl::new(TextureFormat::Rgba8Unorm, Size::InternalScaled(0.0)),
                );
            },
            GraphErrorKind::BadDescription,
        ),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
    }
    // an internal size needs a surface size, as the surface's does
    let mut host = Host::new(0, 0);
    let mut device = NullDevice::new();
    let (status, ()) = host.compile(&mut device, |graph| {
        graph
            .add_pass("a")
            .create("t", TextureDecl::new(TextureFormat::Rgba8Unorm, Size::Internal));
    });
    assert_eq!(status, Status::BadArgument);
    assert_eq!(
        host.graph.error().unwrap().kind,
        GraphErrorKind::NoSurfaceSize
    );
}

#[test]
fn a_size_like_a_fixed_texture_needs_no_surface() {
    let mut host = Host::new(0, 0);
    let mut device = NullDevice::new();
    host.frame(&mut device, |graph| {
        graph
            .add_pass("lut")
            .create("lut", TextureDecl::fixed(TextureFormat::Rgba8Unorm, 32, 16))
            .create(
                "lut_copy",
                TextureDecl::new(TextureFormat::Rgba8Unorm, Size::Like("lut")),
            )
            .colour("lut", ColorLoad::Clear([0.0; 4]), true)
            .colour("lut_copy", ColorLoad::Clear([0.0; 4]), true);
    });
    assert_eq!(size_of(&host, &device, "lut_copy"), [32, 16]);
}
