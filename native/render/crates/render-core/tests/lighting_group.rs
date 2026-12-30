//! The frame's lighting group (seam S3 of milestone CM4; `render-core/src/passes/lighting`, `layouts.md` section 27),
//! on the null device through the frame the engine runs: group 3 of the colour pass holds every binding of the one
//! layout whatever the frame has; what it has none of is a stand-in made once; a texture a pass makes under a shared
//! name is bound in the stand-in's place, for that view's draws where it is a view's; a view's draws read its own row;
//! and a steady frame makes nothing.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use gbuffer_host::{at_x, Host, ViewRow, Watched, LIT_LABEL};
use kinds_host::Scene;
use pass_spec_host::{Single, SINGLE_RANGE};
use render_abi::tables::material_surface;
use render_core::graph::spec::{Bind, Binding, Create, Dispatch, Made, PassSpec, Source, Step};
use render_core::graph::{names, TextureDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_device::{
    BindGroupEntry, BindGroupId, BindingResource, Device, PassCommand, TextureFormat, TextureViewDimension,
};
use render_null::MadeKind;
use render_shader::lighting::{
    bind, BindingKind, Dimension, GROUP_LIGHTING_BINDINGS, GROUP_LIGHTING_ENTRIES, LIGHTING_BYTES,
};

const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
/// The place of the lighting group in the colour pass's pipelines.
const GROUP: u32 = 3;
/// Frames until every pipeline is ready and every object is made.
const WARM: usize = 8;

/// An opaque cube over two cameras side by side, settled.
fn two_views() -> (Host, Watched) {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow::camera(LEFT), ViewRow::camera(RIGHT)];
    host.begin();
    let mesh = host.cube(&mut device);
    let material = host.material(material_surface::OPAQUE, 0);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.0));
    host.plan();
    host.execute(&mut device);
    for _ in 0..WARM {
        frame(&mut host, &mut device);
    }
    (host, device)
}

fn frame(host: &mut Host, device: &mut Watched) {
    host.begin();
    host.plan();
    host.execute(device);
}

/// Each time the last colour pass set the lighting group: the group and its row's byte.
fn set(device: &Watched) -> Vec<(BindGroupId, u32)> {
    let pass = device.lit.last().expect("a colour pass");
    let sets = pass.commands.iter().filter_map(|command| match *command {
        PassCommand::SetBindGroup { index: GROUP, group, offset_first, offset_count } => {
            assert_eq!(offset_count, 1, "one dynamic offset: the view's row");
            Some((group, pass.offsets[offset_first as usize]))
        }
        _ => None,
    });
    sets.collect()
}

fn view_of(device: &Watched, entry: &BindGroupEntry) -> (TextureViewDimension, u32, TextureFormat) {
    let BindingResource::TextureView(view) = entry.resource else {
        panic!("binding {} is no texture", entry.binding);
    };
    let view = device.inner.view(view).expect("a live view");
    let texture = device.inner.texture(view.texture).expect("its texture");
    (view.dimension, view.texture.0, texture.format)
}

fn seen_as(dimension: Dimension) -> TextureViewDimension {
    match dimension {
        Dimension::D2 => TextureViewDimension::D2,
        Dimension::D2Array => TextureViewDimension::D2Array,
        Dimension::Cube => TextureViewDimension::Cube,
        Dimension::CubeArray => TextureViewDimension::CubeArray,
        Dimension::D3 => TextureViewDimension::D3,
    }
}

#[test]
fn a_frame_with_no_input_binds_every_binding_of_the_group_each_with_a_stand_in_of_its_shape() {
    let (_, device) = two_views();
    let (group, _) = set(&device)[0];
    let entries = device.inner.bind_group(group).expect("the group");
    assert_eq!(entries.len(), GROUP_LIGHTING_BINDINGS);
    let mut zeros = Vec::new();
    for (entry, held) in entries.iter().zip(GROUP_LIGHTING_ENTRIES) {
        assert_eq!(entry.binding, held.binding);
        match held.kind {
            BindingKind::Texture { dimension, .. } => {
                let (seen, texture, format) = view_of(&device, entry);
                assert_eq!(seen, seen_as(dimension), "binding {}", held.binding);
                if held.binding != bind::LUTS {
                    let texture = device.inner.texture(render_device::TextureId(texture)).unwrap();
                    assert_eq!([texture.width, texture.height], [1, 1], "binding {}: one texel", held.binding);
                }
                // a depth is read by a comparison and raw, the packed texels as integers
                let wants = match held.binding {
                    bind::SHADOW_CASCADES | bind::SPOT_SHADOWS | bind::POINT_SHADOWS => TextureFormat::Depth16Unorm,
                    bind::SCREEN_BITS => TextureFormat::Rgba32Uint,
                    bind::LIGHT_ATLAS | bind::SCREEN_LIGHT => TextureFormat::Rgba8Unorm,
                    _ => TextureFormat::Rgba16Float,
                };
                assert_eq!(format, wants, "binding {}", held.binding);
            }
            BindingKind::Records => {
                let BindingResource::Buffer { buffer, .. } = entry.resource else {
                    panic!("binding {} is no buffer", held.binding);
                };
                assert!(device.writes.iter().all(|(to, _, _)| *to != buffer), "a buffer of zeros is never written");
                zeros.push(buffer);
            }
            _ => {}
        }
    }
    assert_eq!(zeros.len(), 4, "the records' bindings");
    assert!(zeros.iter().all(|buffer| *buffer == zeros[0]), "one buffer of zeros for them all");
}

#[test]
fn each_views_draws_read_the_row_of_that_view_and_a_steady_frame_makes_nothing() {
    let (mut host, mut device) = two_views();
    let before = set(&device);
    assert_eq!(before.len(), 2, "the group is set once a view");
    assert_eq!(before[0].0, before[1].0, "one group for both");
    assert_eq!(before[0].1, 0);
    assert!(before[1].1 as usize >= LIGHTING_BYTES, "the second view's row is past the first's");
    let BindingResource::Buffer { buffer, size, .. } = device.inner.bind_group(before[0].0).unwrap()[0].resource else {
        panic!("binding 0 is the rows");
    };
    assert_eq!(size, LIGHTING_BYTES as u64);

    device.inner.take_log();
    device.take_writes();
    frame(&mut host, &mut device);
    let log = device.inner.log();
    assert!(log.made.is_empty(), "a steady frame made {:?}", log.made);
    assert_eq!(set(&device), before);
    // the rows of the frame are written in one write, and each view has one: here the same lights for both
    let writes = device.take_writes();
    let rows: Vec<_> = writes.iter().filter(|(to, _, _)| *to == buffer).collect();
    assert_eq!(rows.len(), 1);
    let row = |at: u32| &rows[0].2[at as usize..][..LIGHTING_BYTES];
    assert!(row(0).iter().any(|byte| *byte != 0), "the default rig's sun");
    assert_eq!(row(before[0].1), row(before[1].1));
}

/// A place the frame has no pass at (the cascades' passes are the shadow pass's): a kind that goes before it declares nothing.
const ABSENT: Pass = Pass::Cascades;

const RGBA16: TextureFormat = TextureFormat::Rgba16Float;
const BITS: TextureFormat = TextureFormat::Rgba32Uint;

const fn made(name: &'static str, decl: TextureDecl) -> Create {
    Create { name, made: Made::Texture(decl) }
}

const fn stored(at: u32, name: &'static str, format: TextureFormat, dimension: TextureViewDimension) -> Binding {
    Binding::new(at, Source::Graph(name), Bind::StorageTexture { format, dimension })
}

/// A pass that makes the inputs a kernel can write as they are.
static SCREENS: PassSpec<'static> = PassSpec {
    creates: &[
        made(names::SCREEN_LIGHT, TextureDecl::fixed(RGBA16, 16, 8).layers(3)),
        made(names::SCREEN_BITS, TextureDecl::fixed(BITS, 16, 8).layers(2)),
        made(names::FROXELS, TextureDecl::fixed(RGBA16, 16, 8).volume(32)),
        made(names::IRRADIANCE_VOLUME, TextureDecl::fixed(RGBA16, 8, 8).volume(8)),
    ],
    bindings: &[
        stored(0, names::SCREEN_LIGHT, RGBA16, TextureViewDimension::D2Array),
        stored(1, names::SCREEN_BITS, BITS, TextureViewDimension::D2Array),
        stored(2, names::FROXELS, RGBA16, TextureViewDimension::D3),
        stored(3, names::IRRADIANCE_VOLUME, RGBA16, TextureViewDimension::D3),
    ],
    steps: &[Step { entry: "main", dispatch: Dispatch::Fixed([1, 1, 1]) }],
    module: "@group(0) @binding(0) var light: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(1) var bits: texture_storage_2d_array<rgba32uint, write>;
@group(0) @binding(2) var fog: texture_storage_3d<rgba16float, write>;
@group(0) @binding(3) var probes: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(1) fn main() {
    textureStore(light, vec2i(0), 0, vec4f(1.0));
    textureStore(bits, vec2i(0), 0, vec4u(1u));
    textureStore(fog, vec3i(0), vec4f(1.0));
    textureStore(probes, vec3i(0), vec4f(1.0));
}
",
    ..PassSpec::compute("specScreens", "specScreens/kernel/main", SINGLE_RANGE)
};

/// A pass that makes the two a World holds: the probes' cubes, two of them, and the atlas.
static STANDING: PassSpec<'static> = PassSpec {
    creates: &[
        made(names::CAPTURE_CUBES, TextureDecl::fixed(RGBA16, 8, 8).layers(12)),
        made(names::LIGHT_ATLAS, TextureDecl::fixed(TextureFormat::Rgba8Unorm, 16, 16).layers(4)),
    ],
    bindings: &[
        stored(0, names::CAPTURE_CUBES, RGBA16, TextureViewDimension::D2Array),
        stored(1, names::LIGHT_ATLAS, TextureFormat::Rgba8Unorm, TextureViewDimension::D2Array),
    ],
    steps: &[Step { entry: "main", dispatch: Dispatch::Fixed([1, 1, 1]) }],
    module: "@group(0) @binding(0) var cubes: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(1) var atlas: texture_storage_2d_array<rgba8unorm, write>;
@compute @workgroup_size(1) fn main() {
    textureStore(cubes, vec2i(0), 0, vec4f(1.0));
    textureStore(atlas, vec2i(0), 0, vec4f(1.0));
}
",
    ..PassSpec::compute("specStanding", "specStanding/kernel/main", SINGLE_RANGE)
};

#[test]
fn a_texture_a_pass_makes_under_a_shared_name_is_bound_in_its_stand_ins_place_and_made_no_pipeline_for() {
    for (spec, inputs) in [
        (
            &SCREENS,
            &[
                (bind::SCREEN_LIGHT, names::SCREEN_LIGHT),
                (bind::SCREEN_BITS, names::SCREEN_BITS),
                (bind::FROXELS, names::FROXELS),
                (bind::IRRADIANCE_VOLUME, names::IRRADIANCE_VOLUME),
            ][..],
        ),
        (&STANDING, &[(bind::CAPTURE_CUBES, names::CAPTURE_CUBES), (bind::LIGHT_ATLAS, names::LIGHT_ATLAS)][..]),
    ] {
        let mut scene = Scene::new();
        let mut kinds: render_core::kinds![Single; BuiltIn] = And(Single::new(spec, ABSENT), BuiltIn::default());
        assert!(kinds.reserve(&scene.host.capacities));
        scene.end(&mut kinds);
        for _ in 0..2 * WARM {
            scene.frame(&mut kinds);
        }
        let absent = set(&scene.device)[0].0;
        let standing = scene.device.inner.bind_group(absent).unwrap().to_vec();
        let pipelines = |scene: &Scene| {
            let made = scene.device.inner.log().made_of(MadeKind::Pipeline);
            made.filter(|made| made.label.starts_with("colour/")).count()
        };
        scene.device.inner.take_log();

        kinds.0.before = Pass::Colour;
        for _ in 0..WARM {
            scene.frame(&mut kinds);
        }
        assert!(scene.device.inner.refusals().is_empty(), "{:?}", scene.device.inner.refusals());
        assert_eq!(pipelines(&scene), 0, "{}: an input makes no pipeline of the lit pass", spec.name);
        let present = set(&scene.device)[0].0;
        assert_ne!(present, absent);
        let bound = scene.device.inner.bind_group(present).unwrap().to_vec();
        for (now, was) in bound.iter().zip(&standing) {
            let Some((_, name)) = inputs.iter().find(|(binding, _)| *binding == now.binding) else {
                assert_eq!(now.resource, was.resource, "{}: binding {} is as it was", spec.name, now.binding);
                continue;
            };
            let texture = scene.host.core.graph.texture(name).expect("the frame's texture");
            let (seen, shown, _) = view_of(&scene.device, now);
            assert_eq!(shown, texture.texture.0, "{name}");
            let BindingKind::Texture { dimension, .. } = GROUP_LIGHTING_ENTRIES[now.binding as usize].kind else {
                panic!("binding {} is a texture's", now.binding);
            };
            assert_eq!(seen, seen_as(dimension), "{name}");
        }
        // the lit pass comes after the one that made them
        let log = scene.device.inner.log();
        let lit = log.passes.iter().rposition(|pass| pass.label == LIT_LABEL);
        assert!(lit.is_some() && !log.computes.is_empty(), "{}", spec.name);

        // and gone again, the stand-ins are back
        kinds.0.before = ABSENT;
        for _ in 0..WARM {
            scene.frame(&mut kinds);
        }
        let again = scene.device.inner.bind_group(set(&scene.device)[0].0).unwrap();
        assert!(again.iter().zip(&standing).all(|(now, was)| now.resource == was.resource), "{}", spec.name);
    }
}

#[test]
fn a_new_device_makes_the_group_and_its_stand_ins_again() {
    let mut scene = Scene::new();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    let first = scene.device.epoch();
    scene.restore();
    scene.commit_meshes();
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert_ne!(scene.device.epoch(), first);
    let (group, _) = set(&scene.device)[0];
    assert_eq!(scene.device.inner.bind_group(group).expect("live on the new device").len(), GROUP_LIGHTING_BINDINGS);
    let layouts = scene.device.layouts.iter().filter(|(_, label, _)| label == "colour/layout/lighting").count();
    assert_eq!(layouts, 1, "one layout for every material and kind");
    assert!(scene.device.inner.refusals().is_empty());
}
