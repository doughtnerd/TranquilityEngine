//! Storage and copy accesses and a pass's work (task D1; `architecture.md` §10, "reads and writes by frame-graph
//! resource name with an access (sampled, storage read, storage write, colour attachment, depth attachment, copy
//! source or destination)", `PassSpec.kind`: raster, compute, full-screen, copy): through the builder calls
//! (`.storage_read`, `.storage_write`, `.copy_from`, `.copy_to`, `.access`, `.work`) and what `execute` reads.

mod graph_host;

use graph_host::Host;
use render_core::graph::{Access, GraphErrorKind, GraphState, PassWork, TextureDecl};
use render_core::Status;
use render_device::{texture_usage, ColorLoad, TextureFormat};
use render_null::NullDevice;

const LIGHTS: &str = "lights";
const SCENE: &str = "scene";
const COPY: &str = "scene_copy";

#[test]
fn a_compute_pass_writes_a_storage_texture_a_later_pass_samples() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let compute = host.frame(&mut device, |graph| {
        let compute = graph
            .add_pass("many_lights")
            .work(PassWork::Compute)
            .create(
                LIGHTS,
                TextureDecl::fixed(TextureFormat::Rgba16Float, 80, 45),
            )
            .storage_write(LIGHTS)
            .id();
        graph
            .add_pass("colour")
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .sample(LIGHTS)
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
        graph.add_pass("present").sample(SCENE);
        compute
    });
    let targets = host.graph.targets(compute).unwrap();
    assert_eq!(targets.work, PassWork::Compute);
    assert!(targets.colour.is_empty() && targets.depth.is_none());
    assert_eq!(targets.bound.len(), 1);
    assert_eq!(targets.bound[0].access, Access::StorageWrite);
    let lights = host.graph.texture(LIGHTS).unwrap();
    assert_eq!(targets.bound(LIGHTS), Some(lights));
    // the dispatch's size is the texture it writes
    assert_eq!((targets.size, targets.samples), ([80, 45], 1));
    let made = device.texture(lights.texture).unwrap();
    assert_eq!(
        made.usage,
        texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING
    );
}

#[test]
fn a_copy_pass_copies_what_an_earlier_pass_drew_into_a_texture_a_later_pass_samples() {
    let mut host = Host::new(320, 180);
    let mut device = NullDevice::new();
    let copy = host.frame(&mut device, |graph| {
        graph
            .add_pass("colour")
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
        let copy = graph
            .add_pass("scene_colour_copy")
            .work(PassWork::Copy)
            .create(COPY, TextureDecl::surface(TextureFormat::Rgba16Float))
            .copy_from(SCENE)
            .copy_to(COPY)
            .id();
        graph.add_pass("present").sample(COPY).sample(SCENE);
        copy
    });
    let targets = host.graph.targets(copy).unwrap();
    let accesses: Vec<_> = targets.bound.iter().map(|b| (b.name, b.access)).collect();
    assert_eq!(
        accesses,
        [(SCENE, Access::CopySource), (COPY, Access::CopyDestination)]
    );
    assert_eq!(targets.size, [320, 180], "the size of what it copies into");
    let usage = |name| {
        device
            .texture(host.graph.texture(name).unwrap().texture)
            .unwrap()
            .usage
    };
    assert_eq!(
        usage(SCENE),
        texture_usage::RENDER_ATTACHMENT | texture_usage::COPY_SRC | texture_usage::TEXTURE_BINDING
    );
    assert_eq!(
        usage(COPY),
        texture_usage::COPY_DST | texture_usage::TEXTURE_BINDING
    );
}

#[test]
fn a_storage_or_copy_read_needs_an_earlier_write_and_a_storage_write_keeps_the_writer_before_it() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (status, ()) = host.compile(&mut device, |graph| {
        graph
            .add_pass("copy")
            .work(PassWork::Copy)
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .create(COPY, TextureDecl::surface(TextureFormat::Rgba16Float))
            .copy_from(SCENE)
            .copy_to(COPY);
    });
    assert_eq!(status, Status::BadArgument);
    assert_eq!(host.graph.error().unwrap().kind, GraphErrorKind::ReadBeforeWrite);
    host.execute(&mut device);

    // a storage read-write after a draw: both run, as the read-write keeps what the draw wrote
    let (draw, blur) = host.frame(&mut device, |graph| {
        let draw = graph
            .add_pass("draw")
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true)
            .id();
        let blur = graph
            .add_pass("blur")
            .work(PassWork::Compute)
            .access(SCENE, Access::StorageReadWrite)
            .id();
        graph.add_pass("present").sample(SCENE);
        (draw, blur)
    });
    assert!(!host.graph.culled(draw) && !host.graph.culled(blur));
    // and a storage write over it (texels it does not write keep the draw's): the draw runs too
    let draw = host.frame(&mut device, |graph| {
        let draw = graph
            .add_pass("draw")
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true)
            .id();
        graph
            .add_pass("splat")
            .work(PassWork::Compute)
            .storage_write(SCENE);
        graph.add_pass("present").sample(SCENE);
        draw
    });
    assert!(!host.graph.culled(draw));
}

#[test]
fn an_access_the_passes_work_cannot_make_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup); 4] = [
        ("an attachment in a compute pass", |graph| {
            graph
                .add_pass("c")
                .work(PassWork::Compute)
                .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
                .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
        }),
        ("a copy in a compute pass", |graph| {
            graph
                .add_pass("c")
                .work(PassWork::Compute)
                .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
                .copy_to(SCENE);
        }),
        ("a sampled read in a copy pass", |graph| {
            graph
                .add_pass("a")
                .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
                .colour(SCENE, ColorLoad::Clear([0.0; 4]), true);
            graph.add_pass("c").work(PassWork::Copy).sample(SCENE);
        }),
        ("a copy in a full-screen pass", |graph| {
            graph
                .add_pass("f")
                .work(PassWork::Fullscreen)
                .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
                .copy_to(SCENE);
        }),
    ];
    for (case, setup) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(
            host.graph.error().unwrap().kind,
            GraphErrorKind::WrongAccessForWork,
            "{case}"
        );
    }
}

#[test]
fn a_full_screen_pass_draws_as_a_raster_one_does() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let pass = host.frame(&mut device, |graph| {
        graph
            .add_pass("fullscreen")
            .work(PassWork::Fullscreen)
            .create(SCENE, TextureDecl::surface(TextureFormat::Rgba16Float))
            .colour(SCENE, ColorLoad::Clear([0.0; 4]), true)
            .id()
    });
    let targets = host.graph.targets(pass).unwrap();
    assert_eq!(targets.work, PassWork::Fullscreen);
    assert_eq!(targets.colour.len(), 1);
    assert_eq!(targets.kind, None);
}
