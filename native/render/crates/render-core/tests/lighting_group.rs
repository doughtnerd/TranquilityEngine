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
use render_abi::tables::{fog_flags, fog_mode, frame_flags, material_surface, texture_format};
use render_abi::{Diagnostics, FrameSettings, Status, WireRecord};
use render_core::gpu;
use render_core::graph::spec::{Bind, Binding, Create, Dispatch, Made, PassSpec, Source, Step};
use render_core::graph::{names, BufferDecl, TextureDecl};
use render_core::passes::kinds::{decals, And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::results::diagnostics;
use render_device::{
    BindGroupEntry, BindGroupId, BindingResource, Device, PassCommand, TextureFormat, TextureViewDimension,
};
use render_null::MadeKind;
use render_shader::lighting::{
    bind, flag, BindingKind, Dimension, EnvironmentLight, LightingRow, ABSENT_LAYER, GROUP_LIGHTING_BINDINGS, GROUP_LIGHTING_ENTRIES, LIGHTING_BYTES,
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
    // the rows of the frame are written in one write, and each view has one: the same lights, its own place
    let writes = device.take_writes();
    let rows: Vec<_> = writes.iter().filter(|(to, _, _)| *to == buffer).collect();
    assert_eq!(rows.len(), 1);
    let row = |at: u32| gbuffer_host::lighting_row(&rows[0].2[at as usize..]);
    let (left, right) = (row(before[0].1), row(before[1].1));
    assert_eq!(left.suns[0].radiance, [1.0, 1.0, 1.0, 0.0], "the default rig's sun");
    assert_eq!(left.suns, right.suns);
    assert_eq!((left.counts[3], right.counts[3]), (0, 1));
}

/// A place the frame has no pass at (the cascades' passes are the shadow pass's): a kind that goes before it declares nothing.
const ABSENT: Pass = Pass::Cascades;

#[test]
fn a_views_row_holds_the_fog_the_environments_turn_its_rectangle_and_its_place_in_the_light_lists() {
    // a third view over the first two: it draws into targets of its own size
    let over = [0.25, 0.25, 0.5, 0.5];
    let mut device = Watched::new();
    let mut host = Host::new();
    host.capacities.lights = 8;
    host.views = [LEFT, RIGHT, over].map(ViewRow::camera).to_vec();
    host.settings = FrameSettings {
        flags: frame_flags::LIGHTS,
        fog_mode: fog_mode::LINEAR,
        fog_flags: fog_flags::HEIGHT | fog_flags::VOLUMETRIC,
        fog_color: [1.0, 0.0, 1.0, 0.0],
        fog_distance: [5.0, 60.0, 0.0, 0.0],
        height_fog: [0.25, -2.0, 0.5, 0.0],
        volumetric_fog: [48.0, 0.0, 0.0, 0.0],
        fog_light: [0.5, 0.25, 0.125, 1.0],
        environment: [0.75, 0.0, 0.0, 0.0],
        ..FrameSettings::default()
    };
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
    device.take_writes();
    frame(&mut host, &mut device);

    let sets = set(&device);
    let writes = device.take_writes();
    let rows = |at: u32, group| {
        let BindingResource::Buffer { buffer, .. } = device.inner.bind_group(group).unwrap()[0].resource else {
            panic!("binding 0 is the rows");
        };
        let (_, _, bytes) = writes.iter().find(|(to, _, _)| *to == buffer).expect("the rows are written");
        gbuffer_host::lighting_row(&bytes[at as usize..])
    };
    // the third view's pass is its own, before or after the shared one: its row is the plan's third
    let (group, stride) = (sets[0].0, 768);
    let rects = [[0.0, 0.0, 320.0, 360.0], [320.0, 0.0, 320.0, 360.0], [0.0, 0.0, 320.0, 180.0]];
    let lights = &host.core.frame.lights;
    assert_eq!(lights.views, 3, "the lights stage ran");
    let [across, up, deep] = lights.grid;
    // SAFETY: between the frame's plan and the next `frame_begin`.
    let (first, slices) = unsafe { (lights.light_first.get(), lights.slices.get()) };
    for (at, rect) in rects.into_iter().enumerate() {
        let row = rows(at as u32 * stride, group);
        assert_eq!((row.counts[3], row.rect), (at as u32, rect));
        assert_eq!(row.clusters, [across, up, deep, at as u32 * across * up * deep]);
        assert_eq!(row.cluster_refs[1], first[at]);
        let bits = |scale: [f32; 2]| scale.map(f32::to_bits);
        assert_eq!(bits([row.cluster_scale[0], row.cluster_scale[1]]), bits(slices[at]));

        let fog = flag::FOG_DISTANCE | flag::FOG_HEIGHT;
        assert_eq!(row.counts[0], fog | flag::SPECULAR, "neither the clusters' lights nor froxels are on the device");
        assert_eq!((row.fog_colour, row.fog), ([1.0, 0.0, 1.0, 3.0], [5.0, 60.0, 0.0, 0.0]));
        assert_eq!((row.height_fog, row.height_fog_colour), ([0.25, -2.0, 0.5, 0.0], [1.0, 0.0, 1.0, 0.0]));
        assert_eq!((row.fog_light, row.froxels), ([0.5, 0.25, 0.125, 1.0], [48.0, 0.0, 0.0, 0.0]));
        assert_eq!(row.environment, EnvironmentLight::NONE, "nothing filtered it: no light of it");
        for layers in [row.screen_shadow, row.screen_indirect, row.screen_other] {
            assert_eq!(layers, [ABSENT_LAYER; 4], "nothing is worked out a pixel yet");
        }
    }
}

const RGBA16: TextureFormat = TextureFormat::Rgba16Float;
const BITS: TextureFormat = TextureFormat::Rgba32Uint;

const fn made(name: &'static str, decl: TextureDecl) -> Create {
    Create { name, made: Made::Texture(decl) }
}

const fn records(name: &'static str) -> Create {
    Create { name, made: Made::Buffer(BufferDecl::new(4096)) }
}

const fn stored(at: u32, name: &'static str, format: TextureFormat, dimension: TextureViewDimension) -> Binding {
    Binding::new(at, Source::Graph(name), Bind::StorageTexture { format, dimension })
}

/// A pass that makes the inputs a kernel can write as they are.
static SCREENS: PassSpec<'static> = PassSpec {
    creates: &[
        made(names::SCREEN_LIGHT, TextureDecl::fixed(RGBA16, 16, 8).layers(3)),
        made(decals::PACKED, TextureDecl::fixed(BITS, 16, 8).layers(2)),
        made(names::FROXELS, TextureDecl::fixed(RGBA16, 16, 8).volume(32)),
        made(names::IRRADIANCE_VOLUME, TextureDecl::fixed(RGBA16, 8, 8).volume(8)),
    ],
    bindings: &[
        stored(0, names::SCREEN_LIGHT, RGBA16, TextureViewDimension::D2Array),
        stored(1, decals::PACKED, BITS, TextureViewDimension::D2Array),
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

/// A pass that makes the four records' buffers.
static LISTS: PassSpec<'static> = PassSpec {
    creates: &[
        records(names::LIGHT_RECORDS),
        records(names::CLUSTERS),
        records(names::LIGHT_SHADOWS),
        records(names::CAPTURES),
    ],
    bindings: &[
        Binding::new(0, Source::Graph(names::LIGHT_RECORDS), Bind::StorageWrite),
        Binding::new(1, Source::Graph(names::CLUSTERS), Bind::StorageWrite),
        Binding::new(2, Source::Graph(names::LIGHT_SHADOWS), Bind::StorageWrite),
        Binding::new(3, Source::Graph(names::CAPTURES), Bind::StorageWrite),
    ],
    steps: &[Step { entry: "main", dispatch: Dispatch::Fixed([1, 1, 1]) }],
    module: "@group(0) @binding(0) var<storage, read_write> lights: array<u32>;
@group(0) @binding(1) var<storage, read_write> clusters: array<u32>;
@group(0) @binding(2) var<storage, read_write> maps: array<u32>;
@group(0) @binding(3) var<storage, read_write> captures: array<u32>;
@compute @workgroup_size(1) fn main() {
    lights[0] = 1u;
    clusters[0] = 1u;
    maps[0] = 1u;
    captures[0] = 1u;
}
",
    ..PassSpec::compute("specLists", "specLists/kernel/main", SINGLE_RANGE)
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
fn what_a_pass_makes_under_a_shared_name_is_bound_in_its_stand_ins_place_and_makes_no_pipeline() {
    for (spec, inputs) in [
        (
            &SCREENS,
            &[
                (bind::SCREEN_LIGHT, names::SCREEN_LIGHT),
                (bind::SCREEN_BITS, decals::PACKED),
                (bind::FROXELS, names::FROXELS),
                (bind::IRRADIANCE_VOLUME, names::IRRADIANCE_VOLUME),
            ][..],
        ),
        (
            &LISTS,
            &[
                (bind::LIGHTS, names::LIGHT_RECORDS),
                (bind::CLUSTERS, names::CLUSTERS),
                (bind::LIGHT_SHADOWS, names::LIGHT_SHADOWS),
                (bind::CAPTURES, names::CAPTURES),
            ],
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
            if let BindingResource::Buffer { buffer, .. } = now.resource {
                assert_eq!(buffer, scene.host.core.graph.buffer(name).expect("the frame's buffer").id, "{name}");
                continue;
            }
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

/// The last frame's `sky_cube` (its texture's width, its view's dimension) and the first view's row.
fn sky(device: &mut Watched) -> (u32, TextureViewDimension, LightingRow) {
    let (group, at) = set(device)[0];
    let entries = device.inner.bind_group(group).unwrap().to_vec();
    let (seen, texture, _) = view_of(device, &entries[bind::SKY_CUBE as usize]);
    let width = device.inner.texture(render_device::TextureId(texture)).unwrap().width;
    let BindingResource::Buffer { buffer, .. } = entries[0].resource else {
        panic!("binding 0 is the rows");
    };
    let writes = device.take_writes();
    let (_, _, bytes) = writes.iter().rev().find(|(to, _, _)| *to == buffer).expect("the rows are written");
    (width, seen, gbuffer_host::lighting_row(&bytes[at as usize..]))
}

fn settled(host: &mut Host) -> u32 {
    let mut bytes = vec![0; Diagnostics::STRIDE as usize];
    assert_eq!(diagnostics(&mut host.core, &mut bytes), Diagnostics::STRIDE);
    Diagnostics::decode(&bytes).unwrap().environment_settled
}

fn passes(device: &Watched, label: &str) -> usize {
    device.inner.log().passes.iter().filter(|pass| pass.label == label).count()
}

/// Task D13a's place in the frame: the environment the settings name is what every lit pixel reads, filtered in the
/// frame's own time and never again for a number.
#[test]
fn a_world_with_a_map_is_lit_by_its_filtered_cube_and_one_without_by_the_stand_in() {
    const FILTER: &str = "environment/filter/level";
    let (mut host, mut device) = two_views();
    device.inner.take_log();
    frame(&mut host, &mut device);
    let (width, seen, row) = sky(&mut device);
    assert_eq!((width, seen), (1, TextureViewDimension::Cube), "no map, no studio: the stand-in");
    assert_eq!((row.counts[0] & flag::ENVIRONMENT, row.environment), (0, EnvironmentLight::NONE));
    assert_eq!(passes(&device, FILTER), 0);

    // a map of one light, 2, 1 and a half
    let context = &mut host.core.gpu.context;
    let map = context.texture_alloc(Some(&mut device), [64, 32, 1], texture_format::RGBA16_FLOAT, gpu::GENERATE_MIPS);
    let texels: Vec<u8> = (0..64 * 32).flat_map(|_| [0x4000u16, 0x3c00, 0x3800, 0x3c00]).flat_map(u16::to_le_bytes).collect();
    assert_eq!(context.texture_write(&mut device, map, 0, &texels), Status::Ok);
    host.settings.environment = [0.5, 1.0, 0.0, 0.0];
    host.settings.environment_image = map;
    host.settings.environment_prefilter_version = 7;
    let mut frames = 0;
    let row = loop {
        frames += 1;
        assert!(frames < 20, "a first map takes a few frames");
        assert_eq!(settled(&mut host), 0);
        device.take_writes();
        frame(&mut host, &mut device);
        let (width, seen, row) = sky(&mut device);
        assert_eq!(seen, TextureViewDimension::Cube);
        assert_eq!(row.counts[0] & flag::ENVIRONMENT != 0, width > 1, "the flag with the cube, {width}");
        if width == 256 {
            break row;
        }
    };
    let light = row.environment;
    assert_eq!((light.turn, light.levels), ([1.0, 0.0, 0.5, 256.0], [8.0, 0.0, 0.0, 0.0]));
    for (got, want) in light.harmonics[0].into_iter().zip([2.0, 1.0, 0.5, 0.0]) {
        assert!((got - want).abs() < 1e-3, "{got} for {want}");
    }
    for _ in 0..WARM {
        frame(&mut host, &mut device);
    }
    assert_eq!(settled(&mut host), 7);
    assert!(passes(&device, FILTER) > 0);
    let pipelines = device.inner.log().made_of(MadeKind::Pipeline).filter(|made| made.label.starts_with("colour/"));
    assert_eq!(pipelines.count(), 0, "an environment makes no pipeline of the lit pass");
    assert!(device.inner.refusals().is_empty(), "{:?}", device.inner.refusals());

    // a turn and an intensity are the row's alone
    let group = set(&device)[0].0;
    device.inner.take_log();
    device.take_writes();
    host.settings.environment = [2.0, 1.0, 0.0, std::f32::consts::FRAC_PI_2];
    frame(&mut host, &mut device);
    assert_eq!(set(&device)[0].0, group);
    let log = device.inner.log();
    assert!(log.made.is_empty(), "{:?}", log.made);
    assert_eq!(passes(&device, FILTER), 0);
    let (_, _, row) = sky(&mut device);
    assert_eq!(row.environment.harmonics, light.harmonics);
    assert!((row.environment.turn[1] - 1.0).abs() < 1e-6);
    assert_eq!(row.environment.turn[2..], [2.0, 256.0]);

    // the World's map gone, the stand-in is back
    host.settings.environment_image = 0;
    frame(&mut host, &mut device);
    let (width, _, row) = sky(&mut device);
    assert_eq!((width, row.environment), (1, EnvironmentLight::NONE));
}
