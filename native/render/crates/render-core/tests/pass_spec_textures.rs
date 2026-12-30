//! The textures of a pass spec (CM4, task S1; `render_core::graph::spec`): lighting's kernels, on the null device.
//! One kernel writes a view's froxels (a volume, with the frame's before it sampled) and a colour table from the depth
//! and an environment's cube the graph does not own; another writes a level of a chain from the level above it. A
//! storage texture no layout holds, or one too many for every device, is refused when declared, by name.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use kinds_host::Scene;
use pass_spec_host::{Single, SINGLE_RANGE};
use render_core::graph::spec::{
    Bind, Binding, Create, Dispatch, GivenTexture, Made, PassSpec, Refusal, Source, Step,
    STAGE_STORAGE_TEXTURES_MOST,
};
use render_core::graph::{names, Subresource, TextureDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{
    texture_usage, BindGroupId, BindingResource, Device, FilterMode, TextureDesc,
    TextureDimension, TextureFormat, TextureSampleType, TextureViewDesc,
    TextureViewDimension, TextureViewId,
};
use render_null::{ComputeRecord, ViewRecord};

const WARM: usize = 8;
const FROXELS: &str = "spec.froxels";
const TABLE: &str = "spec.table";
const CHAIN: &str = "spec.chain";
const FROXELS_LABEL: &str = "specFroxels/kernel/inject";
const CHAIN_LABEL: &str = "specChain/kernel/down";
const RGBA16: TextureFormat = TextureFormat::Rgba16Float;

type WithSingle = render_core::kinds![Single; BuiltIn];

const fn sampled(sample: TextureSampleType, dimension: TextureViewDimension) -> Bind {
    Bind::Texture { sample, dimension }
}

const fn stored(format: TextureFormat, dimension: TextureViewDimension) -> Bind {
    Bind::StorageTexture { format, dimension }
}

const FLOAT: TextureSampleType = TextureSampleType::Float { filterable: true };

/// A froxel volume's shape: the depth, an environment, last frame's volume and this one's, a table beside it.
static FROXEL_SPEC: PassSpec<'static> = PassSpec {
    creates: &[
        Create {
            name: FROXELS,
            made: Made::Texture(TextureDecl::fixed(RGBA16, 16, 8).volume(32).history()),
        },
        Create {
            name: TABLE,
            made: Made::Texture(TextureDecl::fixed(RGBA16, 32, 32).persistent()),
        },
    ],
    bindings: &[
        Binding::new(
            0,
            Source::GraphOfView(names::DEPTH),
            sampled(TextureSampleType::Depth, TextureViewDimension::D2),
        ),
        Binding::new(1, Source::Given(0), sampled(FLOAT, TextureViewDimension::Cube)),
        Binding::sampler(2, FilterMode::Linear, None),
        Binding::new(3, Source::Graph(FROXELS), sampled(FLOAT, TextureViewDimension::D3)),
        Binding::new(4, Source::Graph(FROXELS), stored(RGBA16, TextureViewDimension::D3)),
        Binding::new(5, Source::Graph(TABLE), stored(RGBA16, TextureViewDimension::D2)),
    ],
    steps: &[Step {
        entry: "inject",
        dispatch: Dispatch::Fixed([4, 2, 8]),
    }],
    module: "@group(0) @binding(0) var depth: texture_depth_2d;
@group(0) @binding(1) var environment: texture_cube<f32>;
@group(0) @binding(2) var linear: sampler;
@group(0) @binding(3) var before: texture_3d<f32>;
@group(0) @binding(4) var froxels: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var table: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn inject(@builtin(global_invocation_id) id: vec3u) {
    let near = textureLoad(depth, id.xy, 0);
    let light = textureSampleLevel(environment, linear, vec3f(0.0, 1.0, 0.0), 0.0);
    let old = textureSampleLevel(before, linear, vec3f(0.5), 0.0);
    textureStore(froxels, id, light * near + old);
    textureStore(table, id.xy, light);
}
",
    ..PassSpec::compute("specFroxels", FROXELS_LABEL, SINGLE_RANGE)
};

/// A level of an array from the level above it.
static CHAIN_SPEC: PassSpec<'static> = PassSpec {
    creates: &[Create {
        name: CHAIN,
        made: Made::Texture(TextureDecl::fixed(RGBA16, 32, 32).layers(2).mips(3).persistent()),
    }],
    bindings: &[
        Binding::new(0, Source::Graph(CHAIN), sampled(FLOAT, TextureViewDimension::D2Array))
            .part(Subresource::WHOLE.at_mip(1)),
        Binding::new(1, Source::Graph(CHAIN), stored(RGBA16, TextureViewDimension::D2Array))
            .part(Subresource::WHOLE.at_mip(2)),
    ],
    steps: &[Step {
        entry: "down",
        dispatch: Dispatch::Fixed([1, 1, 2]),
    }],
    module: "@group(0) @binding(0) var above: texture_2d_array<f32>;
@group(0) @binding(1) var into: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8) fn down(@builtin(global_invocation_id) id: vec3u) {
    textureStore(into, id.xy, id.z, textureLoad(above, id.xy * 2u, id.z, 0));
}
",
    ..PassSpec::compute("specChain", CHAIN_LABEL, SINGLE_RANGE)
};

fn kinds_of(scene: &mut Scene, spec: &'static PassSpec<'static>) -> WithSingle {
    let mut kinds: WithSingle = And(Single::new(spec, Pass::Colour), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    kinds
}

/// `frames` more frames with `kinds`, and the last one's device passes under `label`.
fn frames(scene: &mut Scene, kinds: &mut WithSingle, frames: usize, label: &str) -> Vec<ComputeRecord> {
    let mut log = scene.device.inner.take_log();
    for _ in 0..frames {
        scene.device.inner.take_log();
        scene.frame(kinds);
        log = scene.device.inner.take_log();
    }
    log.computes.retain(|pass| pass.label == label);
    log.computes
}

fn view_at(scene: &Scene, group: BindGroupId, binding: u32) -> TextureViewId {
    let entries = scene.device.inner.bind_group(group).expect("a bind group");
    let entry = entries.iter().find(|entry| entry.binding == binding);
    match entry.expect("the binding").resource {
        BindingResource::TextureView(view) => view,
        other => panic!("binding {binding} is {other:?}"),
    }
}

fn seen(scene: &Scene, group: BindGroupId, binding: u32) -> ViewRecord {
    let view = view_at(scene, group, binding);
    scene.device.inner.view(view).expect("a view")
}

/// An environment's cube of the kind's own, which the graph knows nothing of.
fn environment(scene: &mut Scene, generation: u32) -> GivenTexture {
    let texture = scene
        .device
        .texture_create(&TextureDesc {
            label: "specFroxels/texture/environment",
            width: 64,
            height: 64,
            depth_or_layers: 6,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: RGBA16,
            usage: texture_usage::TEXTURE_BINDING,
        })
        .unwrap();
    let desc = TextureViewDesc::cubes("specFroxels/view/environment", 0, 1);
    let desc = TextureViewDesc {
        dimension: TextureViewDimension::Cube,
        ..desc
    };
    let view = scene.device.texture_view_create(texture, &desc).unwrap();
    GivenTexture { view, generation }
}

#[test]
fn a_kernel_writes_a_volume_from_the_depth_the_volume_before_and_a_cube_the_graph_does_not_own() {
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, &FROXEL_SPEC);
    // no cube yet: the work waits for it, and nothing of it reaches the device
    assert!(frames(&mut scene, &mut kinds, WARM, FROXELS_LABEL).is_empty());
    assert_eq!((kinds.0.declared, kinds.0.run.refusal()), (Status::Ok, None));
    assert_eq!(kinds.0.run.stats().ran, 0);

    let first = environment(&mut scene, 1);
    kinds.0.texture = first;
    let built = frames(&mut scene, &mut kinds, 2, FROXELS_LABEL);
    assert_eq!(kinds.0.status, Status::Ok);
    let [pass] = &built[..] else {
        panic!("one compute pass, not {}", built.len());
    };
    assert_eq!(pass.dispatches[0].groups, [4, 2, 8]);
    let group = pass.dispatches[0].bind_groups[0];
    let depth = scene.host.core.graph.texture(names::DEPTH).unwrap();
    assert_eq!(view_at(&scene, group, 0), depth.view);
    assert_eq!(view_at(&scene, group, 1), first.view);
    let (before, now) = (seen(&scene, group, 3), seen(&scene, group, 4));
    assert_eq!(before.dimension, TextureViewDimension::D3);
    assert_eq!(now.dimension, TextureViewDimension::D3);
    assert_ne!(before.texture, now.texture, "last frame's volume, and this frame's");
    let froxels = scene.host.core.graph.texture(FROXELS).unwrap();
    assert_eq!(now.texture, froxels.texture);
    let table = scene.host.core.graph.texture(TABLE).unwrap();
    assert_eq!(view_at(&scene, group, 5), table.view);

    // another cube the next frame: the group is of it
    let second = environment(&mut scene, 2);
    kinds.0.texture = second;
    let built = frames(&mut scene, &mut kinds, 1, FROXELS_LABEL);
    let group = built[0].dispatches[0].bind_groups[0];
    assert_eq!(view_at(&scene, group, 1), second.view);
    assert!(scene.device.inner.refusals().is_empty());
}

#[test]
fn a_kernel_writes_a_level_of_a_chain_from_the_level_above_it() {
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, &CHAIN_SPEC);
    let built = frames(&mut scene, &mut kinds, WARM, CHAIN_LABEL);
    let group = built[0].dispatches[0].bind_groups[0];
    for (binding, mip) in [(0, 1), (1, 2)] {
        let view = seen(&scene, group, binding);
        assert_eq!(view.dimension, TextureViewDimension::D2Array);
        assert_eq!((view.base_layer, view.layer_count), (0, 2));
        assert_eq!((view.base_mip, view.mip_count), (mip, 1));
    }
    assert!(scene.device.inner.refusals().is_empty());
}

/// A kernel that writes `$count` storage textures of its own.
macro_rules! writing {
    ($name:literal, $format:expr, $dimension:expr, [$($binding:literal),*]) => {
        PassSpec {
            creates: &[$(Create {
                name: concat!($name, ".", $binding),
                made: Made::Texture(TextureDecl::fixed($format, 8, 8).persistent()),
            }),*],
            bindings: &[$(Binding::new(
                $binding,
                Source::Graph(concat!($name, ".", $binding)),
                stored($format, $dimension),
            )),*],
            steps: &[Step {
                entry: "main",
                dispatch: Dispatch::Fixed([1, 1, 1]),
            }],
            module: "@group(0) @binding(0) var out: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(1) fn main() { textureStore(out, vec2u(0u), vec4f(1.0)); }
",
            ..PassSpec::compute($name, concat!($name, "/kernel/main"), SINGLE_RANGE)
        }
    };
}

static FOUR: PassSpec<'static> = writing!("specFour", RGBA16, TextureViewDimension::D2, [0, 1, 2, 3]);
static FIVE: PassSpec<'static> = writing!("specFive", RGBA16, TextureViewDimension::D2, [0, 1, 2, 3, 4]);
static AS_CUBE: PassSpec<'static> = writing!("specAsCube", RGBA16, TextureViewDimension::Cube, [0]);
static PACKED: PassSpec<'static> =
    writing!("specPacked", TextureFormat::Rg11b10Ufloat, TextureViewDimension::D2, [0]);

#[test]
fn a_storage_texture_no_layout_holds_or_one_too_many_is_refused_when_declared_by_name() {
    assert_eq!(STAGE_STORAGE_TEXTURES_MOST, 4, "WebGPU's default maxStorageTexturesPerShaderStage");
    assert_eq!(FOUR.check(), Ok(()));
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, &FOUR);
    assert_eq!(frames(&mut scene, &mut kinds, WARM, "specFour/kernel/main").len(), 1);

    let over = Refusal::StorageTextures {
        pass: "specFive",
        bindings: 5,
        most: 4,
    };
    let unheld = |pass| Refusal::StorageTexture { pass, binding: 0 };
    for (spec, refusal) in [
        (&FIVE, over),
        (&AS_CUBE, unheld("specAsCube")),
        (&PACKED, unheld("specPacked")),
    ] {
        assert_eq!(spec.check(), Err(refusal));
        let mut scene = Scene::new();
        let mut kinds = kinds_of(&mut scene, spec);
        assert!(frames(&mut scene, &mut kinds, WARM, spec.label).is_empty());
        assert_eq!(kinds.0.declared, Status::BadArgument);
        assert_eq!(kinds.0.run.refusal(), Some(refusal));
        assert!(scene.device.inner.refusals().is_empty(), "no device was asked");
    }
}

#[test]
fn a_binding_names_a_part_only_of_a_graph_texture_seen_as_the_shader_sees_it() {
    fn of(binding: Binding) -> Result<(), Refusal> {
        PassSpec {
            bindings: &[binding],
            ..CHAIN_SPEC
        }
        .check()
    }
    let refused = Err(Refusal::Invalid { pass: "specChain" });
    let array = sampled(FLOAT, TextureViewDimension::D2Array);
    let level = Subresource::WHOLE.at_mip(1);
    let graph = Binding::new(0, Source::Graph(CHAIN), array);
    assert_eq!(of(graph.part(level)), Ok(()));
    assert_eq!(of(graph.part(Subresource::layers(1, 1))), Ok(()));
    // layer 0 through a D2 view, which `texture_2d_array` does not read
    assert_eq!(of(graph.part(Subresource::layer(0))), refused);
    // a texture the kind gives is a view already, and no storage texture
    let given = Binding::new(0, Source::Given(0), array);
    assert_eq!(of(given), Ok(()));
    assert_eq!(of(given.part(level)), refused);
    let written = Binding::new(0, Source::Given(0), stored(RGBA16, TextureViewDimension::D2));
    assert_eq!(of(written), refused);
    // a buffer has no levels
    let buffer = Binding::new(0, Source::Graph(CHAIN), Bind::StorageWrite);
    assert_eq!(of(buffer), Ok(()));
    assert_eq!(of(buffer.part(level)), refused);
}
