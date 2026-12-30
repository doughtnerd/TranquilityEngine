//! What a spec needs of a device beyond WebGPU's floor (CM4, seam S4; ruling R171; `render_core::graph::spec`): more
//! storage buffers a stage than 8 by what it states ([`PassSpec::storage_most`]), and an `r8unorm` storage texture. On
//! a device that has it the spec runs; on one that has not, the frame is drawn without it, nothing of it is made, and
//! the error ring says once what is missing.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use kinds_host::Scene;
use pass_spec_host::{Single, SINGLE_RANGE};
use render_core::graph::spec::{
    Bind, Binding, Create, Dispatch, Made, Need, PassSpec, Refusal, Source, Step, BINDINGS_MOST,
};
use render_core::graph::{BufferDecl, Size, TextureDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{Caps, Device, TextureFormat, TextureViewDimension};
use render_null::DEFAULT_CAPS;

const WARM: usize = 8;

type WithSingle = render_core::kinds![Single; BuiltIn];

/// A kernel over `$count` storage buffers of its own that says it needs `$most`.
macro_rules! storing {
    ($name:literal, $most:expr, [$($binding:literal),*]) => {
        PassSpec {
            creates: &[$(Create {
                name: concat!($name, ".", $binding),
                made: Made::Buffer(BufferDecl::new(64).persistent()),
            }),*],
            bindings: &[$(Binding::new(
                $binding,
                Source::Graph(concat!($name, ".", $binding)),
                Bind::StorageWrite,
            )),*],
            steps: &[Step {
                entry: "main",
                dispatch: Dispatch::Fixed([1, 1, 1]),
            }],
            storage_most: $most,
            module: "@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = 1u; }
",
            ..PassSpec::compute($name, concat!($name, "/kernel/main"), SINGLE_RANGE)
        }
    };
}

static ELEVEN: PassSpec<'static> = storing!("specEleven", 11, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
static TWELVE: PassSpec<'static> = storing!("specTwelve", 11, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

static FIELD: PassSpec<'static> = PassSpec {
    creates: &[Create {
        name: "specField.voxels",
        made: Made::Texture(
            TextureDecl::new(
                TextureFormat::R8Unorm,
                Size::Fixed {
                    width: 16,
                    height: 16,
                },
            )
            .volume(16)
            .persistent(),
        ),
    }],
    bindings: &[Binding::new(
        0,
        Source::Graph("specField.voxels"),
        Bind::StorageTexture {
            format: TextureFormat::R8Unorm,
            dimension: TextureViewDimension::D3,
        },
    )],
    steps: &[Step {
        entry: "main",
        dispatch: Dispatch::Fixed([1, 1, 1]),
    }],
    module: "@group(0) @binding(0) var voxels: texture_storage_3d<r8unorm, write>;
@compute @workgroup_size(1) fn main() { textureStore(voxels, vec3u(0u), vec4f(1.0)); }
",
    ..PassSpec::compute("specField", "specField/kernel/main", SINGLE_RANGE)
};

fn kinds(spec: &'static PassSpec<'static>, scene: &Scene) -> WithSingle {
    let mut kinds: WithSingle = And(Single::new(spec, Pass::Gbuffer), BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    kinds
}

#[test]
fn a_spec_that_needs_more_than_the_device_has_is_left_out_by_name_and_runs_on_one_that_has_it() {
    let buffers = Need::StorageBuffers { needed: 11, has: 8 };
    let format = Need::StorageFormat {
        binding: 0,
        format: TextureFormat::R8Unorm,
    };
    let tier1 = "specField is left out: it needs a storage texture of R8Unorm, and the device has no texture-formats-tier1";
    for (spec, needs, words, able) in [
        (
            &ELEVEN,
            buffers,
            "specEleven is left out: it needs 11 storage buffers a stage, and the device allows 8",
            Caps {
                max_storage_buffers: 11,
                ..DEFAULT_CAPS
            },
        ),
        (
            &FIELD,
            format,
            tier1,
            Caps {
                texture_formats_tier1: true,
                ..DEFAULT_CAPS
            },
        ),
    ] {
        let name = spec.name;
        let lacks = Refusal::Lacks { pass: name, needs };
        assert_eq!(spec.check(), Ok(()), "{name}: a sound spec");
        assert_eq!(spec.check_on(&DEFAULT_CAPS), Err(lacks));
        assert_eq!(spec.check_on(&able), Ok(()));

        let mut scene = Scene::new();
        let mut kinds = kinds(spec, &scene);
        scene.end(&mut kinds);
        for _ in 0..WARM {
            scene.frame(&mut kinds);
        }
        let results = &mut scene.host.core.frame.results;
        let said: Vec<_> = gbuffer_host::errors(results)
            .iter()
            .filter_map(|error| results.refused(error.text_id))
            .collect();
        assert_eq!(said, [words], "{name}: said once");
        let run = &kinds.0.run;
        assert_eq!((kinds.0.declared, run.refusal()), (Status::Device, Some(lacks)));
        assert_eq!(run.stats().ran, 0, "{name}");
        assert!(scene.device.inner.refusals().is_empty(), "{name}: the device was asked for nothing it has not");

        scene.restore_on(able);
        scene.commit_meshes();
        for _ in 0..WARM {
            scene.frame(&mut kinds);
        }
        assert_eq!(kinds.0.run.refusal(), None, "{name}");
        assert!(kinds.0.run.ran(), "{name}: another device runs it");
    }
}

#[test]
fn a_spec_binds_as_many_storage_buffers_as_it_states_and_no_more() {
    let over = Refusal::Storage {
        pass: "specTwelve",
        bindings: 12,
        most: 11,
    };
    assert_eq!(TWELVE.check(), Err(over));
    assert_eq!(BINDINGS_MOST, 24);
}
