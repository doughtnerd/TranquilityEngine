//! Volumes, cube arrays and storage textures through the frame graph (CM4, task S1), on the null device: what lighting's
//! passes declare. Froxels are a volume a kernel writes whole and a draw samples; point lights' depth is a cube array
//! drawn a face at a time and sampled whole; a chain's level is written from the level above. What WebGPU refuses is a
//! declaration error, by name.

mod graph_host;

use graph_host::{textures_made, Host};
use render_core::graph::{
    Access, GraphErrorKind, GraphState, PassId, PassWork, Subresource, TextureDecl,
};
use render_core::Status;
use render_device::textures::TextureRule;
use render_device::{
    texture_usage, ColorLoad, DepthLoad, TextureDimension, TextureFormat, TextureViewDimension,
};
use render_null::{MadeKind, NullDevice, ViewRecord};

const FROXELS: &str = "froxels";
const POINTS: &str = "points";
const CHAIN: &str = "chain";
const SCENE: &str = "scene";
const STORE: Access = Access::StorageWrite;
const CLEAR: ColorLoad = ColorLoad::Clear([0.0; 4]);
const RGBA16: TextureFormat = TextureFormat::Rgba16Float;

/// A draw into the surface's colour that samples `part` of `name`, and the present.
fn sampled_by_a_draw(graph: &mut GraphState, name: &'static str, part: Subresource) -> PassId {
    let draw = graph
        .add_pass("colour")
        .create(SCENE, TextureDecl::surface(RGBA16))
        .sample_at(name, part)
        .colour(SCENE, CLEAR, true)
        .id();
    graph.add_pass("present").sample(SCENE);
    draw
}

#[test]
fn a_kernel_writes_a_volume_whole_and_a_draw_samples_it() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let setup = |graph: &mut GraphState| {
        let kernel = graph
            .add_pass("inject")
            .work(PassWork::Compute)
            .create(FROXELS, TextureDecl::fixed(RGBA16, 160, 90).volume(64))
            .storage_write(FROXELS)
            .id();
        (kernel, sampled_by_a_draw(graph, FROXELS, Subresource::WHOLE))
    };
    let (kernel, draw) = host.frame(&mut device, setup);
    let froxels = host.graph.texture(FROXELS).unwrap();
    let made = device.texture(froxels.texture).unwrap();
    assert_eq!((made.dimension, made.depth_or_layers), (TextureDimension::D3, 64));
    assert_eq!(
        made.usage,
        texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING
    );
    let view = device.view(froxels.view).unwrap();
    assert_eq!(view.dimension, TextureViewDimension::D3);
    let targets = host.graph.targets(kernel).unwrap();
    assert_eq!(targets.bound(FROXELS), Some(froxels));
    assert_eq!(targets.size, [160, 90]);
    assert_eq!(host.graph.targets(draw).unwrap().read(FROXELS), Some(froxels));

    // the same declarations the next frame: the same volume, and nothing made
    let made = (textures_made(&device), device.log().made_of(MadeKind::View).count());
    host.frame(&mut device, setup);
    assert_eq!(host.graph.texture(FROXELS), Some(froxels));
    let after = (textures_made(&device), device.log().made_of(MadeKind::View).count());
    assert_eq!(after, made);
}

#[test]
fn a_level_of_a_volume_or_an_array_is_written_from_the_level_above_it() {
    let volume = TextureDecl::fixed(RGBA16, 64, 32).volume(16).mips(3);
    let array = TextureDecl::fixed(RGBA16, 64, 32).layers(4).mips(3);
    for (decl, dimension, layers) in [
        (volume, TextureViewDimension::D3, 1),
        (array, TextureViewDimension::D2Array, 4),
    ] {
        let mut host = Host::new(320, 180);
        let mut device = NullDevice::new();
        let [first, second] = host.frame(&mut device, |graph| {
            let first = graph
                .add_pass("first")
                .work(PassWork::Compute)
                .create(CHAIN, decl)
                .access_at(CHAIN, STORE, Subresource::WHOLE.at_mip(0))
                .id();
            let second = graph
                .add_pass("second")
                .work(PassWork::Compute)
                .sample_at(CHAIN, Subresource::WHOLE.at_mip(0))
                .access_at(CHAIN, STORE, Subresource::WHOLE.at_mip(1))
                .id();
            sampled_by_a_draw(graph, CHAIN, Subresource::WHOLE);
            [first, second]
        });
        let texture = host.graph.texture(CHAIN).unwrap().texture;
        let level = |base_mip| {
            Some(ViewRecord {
                texture,
                dimension,
                base_layer: 0,
                layer_count: layers,
                base_mip,
                mip_count: 1,
            })
        };
        let targets = host.graph.targets(second).unwrap();
        let written = targets.bound(CHAIN).unwrap();
        assert_eq!(device.view(written.view), level(1));
        assert_eq!(device.view(targets.read(CHAIN).unwrap().view), level(0));
        // a dispatch is sized by the level it writes
        assert_eq!(targets.size, [32, 16]);
        assert_eq!(host.graph.targets(first).unwrap().size, [64, 32]);
    }
}

#[test]
fn a_depth_cube_array_is_drawn_a_face_at_a_time_and_sampled_whole() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let (faces, draw) = host.frame(&mut device, |graph| {
        let decl = TextureDecl::fixed(TextureFormat::Depth32Float, 256, 256).cubes(2);
        let mut faces = Vec::new();
        for at in 0..12 {
            let mut pass = graph.add_pass("pointShadow");
            if at == 0 {
                pass.create(POINTS, decl);
            }
            let face = Subresource::face(at / 6, at % 6);
            faces.push(pass.depth_at(POINTS, face, DepthLoad::Clear(1.0), true).id());
        }
        (faces, sampled_by_a_draw(graph, POINTS, Subresource::cubes(0, 2)))
    });
    let points = host.graph.texture(POINTS).unwrap();
    assert_eq!(device.texture(points.texture).unwrap().depth_or_layers, 12);
    for (layer, pass) in faces.into_iter().enumerate() {
        let targets = host.graph.targets(pass).unwrap();
        let view = device.view(targets.depth.unwrap().view).unwrap();
        assert_eq!(view.dimension, TextureViewDimension::D2);
        assert_eq!((view.base_layer, view.layer_count), (layer as u32, 1));
        assert_eq!(targets.size, [256, 256]);
    }
    let read = host.graph.targets(draw).unwrap().read(POINTS).unwrap();
    let view = device.view(read.view).unwrap();
    assert_eq!(view.dimension, TextureViewDimension::CubeArray);
    assert_eq!((view.base_layer, view.layer_count), (0, 12));
}

/// What a frame of one kernel that makes `decl` and uses `part` of it as `access` compiles to.
fn kernel(decl: TextureDecl, access: Access, part: Subresource) -> Result<(), GraphErrorKind> {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let (status, ()) = host.compile(&mut device, |graph| {
        graph
            .add_pass("kernel")
            .work(PassWork::Compute)
            .create(CHAIN, decl.persistent())
            .access_at(CHAIN, access, part);
    });
    match host.graph.error() {
        None => {
            assert_eq!(status, Status::Ok);
            Ok(())
        }
        Some(error) => {
            assert_eq!((error.pass, error.resource), ("kernel", CHAIN));
            assert_eq!(status, error.status());
            // nothing reached the device: it is told of no texture it would refuse
            assert_eq!((textures_made(&device), device.refusals().len()), (0, 0));
            Err(error.kind)
        }
    }
}

#[test]
fn a_storage_write_is_of_one_level_of_a_shape_and_a_format_that_store() {
    let decl = TextureDecl::fixed(RGBA16, 64, 64);
    let whole = Subresource::WHOLE;
    assert_eq!(kernel(decl, STORE, whole), Ok(()));
    assert_eq!(kernel(decl.layers(4), STORE, whole), Ok(()));
    assert_eq!(kernel(decl.volume(4), STORE, whole), Ok(()));
    assert_eq!(kernel(decl.mips(2), STORE, whole.at_mip(1)), Ok(()));
    // a cube's faces are written as an array's layers
    assert_eq!(kernel(decl.cubes(1), STORE, Subresource::layers(0, 6)), Ok(()));

    let bad = Err(GraphErrorKind::BadSubresource);
    assert_eq!(kernel(decl.mips(2), STORE, whole), bad);
    assert_eq!(kernel(decl.cubes(1), STORE, Subresource::cube(0)), bad);
    assert_eq!(kernel(decl.cubes(2), STORE, Subresource::cubes(0, 2)), bad);
    for format in [TextureFormat::Rg11b10Ufloat, TextureFormat::Depth32Float] {
        let decl = TextureDecl::fixed(format, 64, 64);
        let refused = Err(GraphErrorKind::WrongFormatForStorage);
        assert_eq!(kernel(decl, STORE, whole), refused, "{format:?}");
    }
}

#[test]
fn a_volume_is_seen_as_a_volume_and_layers_as_layers() {
    let decl = TextureDecl::fixed(RGBA16, 64, 64);
    let volume = decl.volume(12).mips(2);
    let seen = |decl, part| kernel(decl, Access::Sampled, part);
    assert_eq!(seen(volume, Subresource::WHOLE), Ok(()));
    assert_eq!(seen(volume, Subresource::WHOLE.at_mip(1)), Ok(()));
    assert_eq!(seen(decl.cubes(2), Subresource::cubes(0, 2)), Ok(()));

    let bad = Err(GraphErrorKind::BadSubresource);
    // a slice is no layer, nor six of them a cube
    assert_eq!(seen(volume, Subresource::layer(0)), bad);
    assert_eq!(seen(volume, Subresource::layers(0, 1)), bad);
    assert_eq!(seen(volume, Subresource::cube(0)), bad);
    let past = Subresource {
        base_layer: 1,
        ..Subresource::WHOLE
    };
    assert_eq!(seen(volume, past), bad);
    let as_volume = Subresource {
        dimension: Some(TextureViewDimension::D3),
        ..Subresource::WHOLE
    };
    assert_eq!(seen(volume, as_volume), Ok(()));
    assert_eq!(seen(decl.layers(12), as_volume), bad);
    // a cube's faces are square
    let oblong = TextureDecl::fixed(RGBA16, 64, 32).cubes(1);
    assert_eq!(seen(oblong, Subresource::cube(0)), bad);
    assert_eq!(seen(oblong, Subresource::cubes(0, 1)), bad);
}

#[test]
fn no_pass_draws_into_a_volume_copies_its_layers_or_multisamples_it() {
    let mut device = NullDevice::new();
    let volume = TextureDecl::fixed(RGBA16, 64, 64).volume(1);
    let refused = |device: &mut NullDevice, setup: &dyn Fn(&mut GraphState)| {
        let mut host = Host::new(320, 180);
        let (status, ()) = host.compile(device, |graph| setup(graph));
        assert_eq!(status, Status::BadArgument);
        host.graph.error().unwrap().kind
    };
    let drawn = refused(&mut device, &|graph| {
        graph.add_pass("draw").create(CHAIN, volume).colour(CHAIN, CLEAR, true);
    });
    assert_eq!(drawn, GraphErrorKind::BadSubresource);
    let resolved = refused(&mut device, &|graph| {
        graph
            .add_pass("draw")
            .create(SCENE, TextureDecl::fixed(RGBA16, 64, 64).samples(4))
            .create(CHAIN, volume)
            .colour(SCENE, CLEAR, true)
            .resolve(SCENE, CHAIN);
    });
    assert_eq!(resolved, GraphErrorKind::BadResolve);
    let copied = refused(&mut device, &|graph| {
        graph
            .add_pass("kernel")
            .work(PassWork::Compute)
            .create(CHAIN, volume)
            .storage_write(CHAIN);
        graph
            .add_pass("copy")
            .work(PassWork::Copy)
            .create(SCENE, volume)
            .copy_from(CHAIN)
            .copy_to(SCENE);
    });
    assert_eq!(copied, GraphErrorKind::BadCopy);
    let sampled = refused(&mut device, &|graph| {
        graph
            .add_pass("kernel")
            .work(PassWork::Compute)
            .create(CHAIN, volume.samples(4).persistent())
            .sample(CHAIN);
    });
    assert_eq!(sampled, GraphErrorKind::BadSamples);
}

#[test]
fn a_texture_past_the_device_is_refused_by_the_rule_it_breaks_before_the_device_is_asked() {
    let sampled = |decl| kernel(decl, Access::Sampled, Subresource::WHOLE);
    let of = |format| TextureDecl::fixed(format, 64, 64);
    let broken = |rule| Err(GraphErrorKind::Texture(rule));
    // the null device's: 2048 a side of a volume, 256 layers, BC and no ETC2
    assert_eq!(sampled(of(RGBA16).volume(2048)), Ok(()));
    assert_eq!(sampled(of(RGBA16).volume(2049)), broken(TextureRule::Size));
    assert_eq!(sampled(of(RGBA16).layers(257)), broken(TextureRule::Size));
    assert_eq!(sampled(of(TextureFormat::Depth32Float).volume(4)), broken(TextureRule::Depth3d));
    assert_eq!(sampled(of(TextureFormat::Bc7RgbaUnorm)), Ok(()));
    let etc2 = of(TextureFormat::Etc2Rgb8Unorm);
    assert_eq!(sampled(etc2), broken(TextureRule::Format));
    let error = GraphErrorKind::Texture(TextureRule::Format);
    let error = render_core::graph::GraphError {
        kind: error,
        pass: "",
        resource: "",
    };
    assert_eq!(error.status(), Status::Device, "as the device's own refusal of it");
}
