//! What a single spec's new objects hold and how it reads them (CM4, seam S4; `render_core::graph::spec`): the words a
//! persistent buffer starts with, "new this frame", where a run's repetitions begin, and a sampler between levels;
//! `pass_chain.rs` holds the same of a chain's.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use kinds_host::Scene;
use pass_spec_host::{Single, SINGLE_RANGE};
use render_core::graph::spec::{
    Bind, Binding, Create, Dispatch, Made, PassSpec, Refusal, Source, Start, Step, Words,
};
use render_core::graph::{BufferDecl, TextureDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{
    AddressMode, BufferId, FilterMode, TextureFormat, TextureSampleType, TextureViewDimension,
};

type WithSingle = render_core::kinds![Single; BuiltIn];

const TABLE: &str = "starts.table";
const LEVELS: &str = "starts.levels";
const LABEL: &str = "starts/kernel/all";
const WARM: usize = 8;

const SPEC: PassSpec<'static> = PassSpec {
    creates: &[
        Create {
            name: TABLE,
            made: Made::Buffer(BufferDecl::new(4 * 256).persistent()),
        },
        Create {
            name: LEVELS,
            made: Made::Texture(
                TextureDecl::fixed(TextureFormat::Rgba16Float, 16, 16)
                    .mips(3)
                    .history(),
            ),
        },
    ],
    starts: &[Start {
        name: TABLE,
        // two words, a column of a table of three words a row, and two after it
        words: &[
            Words::run(2, 5, 1),
            Words {
                count: 3,
                first: 9,
                step: 0,
                every: 3,
            },
            Words::run(2, 1, u32::MAX),
        ],
    }],
    bindings: &[
        Binding::new(0, Source::Graph(TABLE), Bind::StorageReadWrite).each(16, 256),
        Binding::new(
            1,
            Source::Before(LEVELS),
            Bind::Texture {
                sample: TextureSampleType::Float { filterable: true },
                dimension: TextureViewDimension::D2,
            },
        ),
        Binding::trilinear(2, AddressMode::Repeat),
        Binding::new(
            3,
            Source::Graph(LEVELS),
            Bind::StorageTexture {
                format: TextureFormat::Rgba16Float,
                dimension: TextureViewDimension::D2,
            },
        )
        .part(render_core::graph::Subresource::WHOLE.at_mip(0)),
    ],
    steps: &[Step {
        entry: "main",
        dispatch: Dispatch::Fixed([1, 1, 1]),
    }],
    module: "@group(0) @binding(0) var<storage, read_write> table: array<vec4u, 1>;
@group(0) @binding(1) var before: texture_2d<f32>;
@group(0) @binding(2) var between: sampler;
@group(0) @binding(3) var now: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(1) fn main() {
    table[0].x += 1u;
    textureStore(now, vec2u(0u), textureSampleLevel(before, between, vec2f(0.5), 1.5));
}
",
    ..PassSpec::compute("specStarts", LABEL, SINGLE_RANGE)
};

fn kinds_of(scene: &mut Scene, single: Single) -> WithSingle {
    let mut kinds: WithSingle = And(single, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    kinds
}

fn tables(scene: &Scene) -> Vec<BufferId> {
    let log = scene.device.inner.log();
    let of = log
        .made
        .iter()
        .filter(|made| made.label.ends_with("/starts.table"));
    of.map(|made| BufferId(made.id)).collect()
}

fn written(scene: &Scene, buffer: BufferId) -> Vec<Vec<u32>> {
    let of = scene.device.writes.iter().filter(|(to, ..)| *to == buffer);
    of.map(|(_, _, bytes)| {
        let words = bytes.chunks_exact(4);
        words
            .map(|word| u32::from_le_bytes(word.try_into().unwrap()))
            .collect()
    })
    .collect()
}

#[test]
fn a_single_specs_new_buffer_holds_its_words_with_the_zeros_between_them() {
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, Single::new(&SPEC, Pass::Gbuffer));
    assert_eq!(kinds.0.declared, Status::Ok);
    let made = tables(&scene);
    assert_eq!(made.len(), 1);
    let holds = vec![5, 6, 9, 0, 0, 9, 0, 0, 9, 0, 0, 1, 0];
    assert_eq!(written(&scene, made[0]), [holds]);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert!(kinds.0.run.stats().ran > 0);
    assert_eq!(written(&scene, made[0]).len(), 1, "once");
    assert!(
        scene.device.inner.refusals().is_empty(),
        "{:?}",
        scene.device.inner.refusals()
    );
}

#[test]
fn a_buffer_of_another_size_is_new_and_starts_again() {
    static LARGER: PassSpec<'static> = PassSpec {
        creates: &[
            Create {
                name: TABLE,
                made: Made::Buffer(BufferDecl::new(8 * 256).persistent()),
            },
            SPEC.creates[1],
        ],
        ..SPEC
    };
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, Single::new(&SPEC, Pass::Gbuffer));
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.take_writes();
    scene.frame(&mut kinds);
    let first = tables(&scene)[0];
    assert!(written(&scene, first).is_empty());
    kinds.0.spec = &LARGER;
    scene.frame(&mut kinds);
    let made = tables(&scene);
    assert_eq!(made.len(), 2);
    assert_eq!(written(&scene, made[1])[0][..3], [5, 6, 9]);
}

/// What a spec starts is one state: a free list made anew beside a table that still says what was taken of it would hand
/// the same thing out twice.
#[test]
fn the_buffers_a_spec_starts_all_start_again_when_one_of_them_is_new() {
    const FREE: &str = "starts.free";
    const fn free(words: u64) -> Create {
        Create {
            name: FREE,
            made: Made::Buffer(BufferDecl::new(4 * words).persistent()),
        }
    }
    const STARTS: [Start<'static>; 2] = [
        SPEC.starts[0],
        Start {
            name: FREE,
            words: &[Words::run(4, 0, 1)],
        },
    ];
    const BINDINGS: [Binding; 5] = [
        SPEC.bindings[0],
        SPEC.bindings[1],
        SPEC.bindings[2],
        SPEC.bindings[3],
        Binding::new(4, Source::Graph(FREE), Bind::StorageReadWrite),
    ];
    const fn with(creates: &'static [Create]) -> PassSpec<'static> {
        PassSpec {
            creates,
            starts: &STARTS,
            bindings: &BINDINGS,
            ..SPEC
        }
    }
    const FOUR: [Create; 3] = [SPEC.creates[0], SPEC.creates[1], free(4)];
    const EIGHT: [Create; 3] = [SPEC.creates[0], SPEC.creates[1], free(8)];
    static BOTH: PassSpec<'static> = with(&FOUR);
    static LARGER: PassSpec<'static> = with(&EIGHT);
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, Single::new(&BOTH, Pass::Gbuffer));
    assert_eq!(kinds.0.declared, Status::Ok);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert!(kinds.0.run.stats().ran > 0);
    let table = tables(&scene)[0];
    scene.device.take_writes();
    kinds.0.spec = &LARGER;
    scene.frame(&mut kinds);
    assert_eq!(tables(&scene), [table], "the table is the one it was");
    assert_eq!(written(&scene, table).len(), 1, "and starts again with the list");
    assert_eq!(written(&scene, table)[0][..3], [5, 6, 9]);
    scene.device.take_writes();
    scene.frame(&mut kinds);
    assert!(written(&scene, table).is_empty(), "once");
}

#[test]
fn a_run_begins_at_the_repetition_it_is_told() {
    let mut scene = Scene::new();
    let mut single = Single::new(&SPEC, Pass::Gbuffer);
    (single.first, single.count) = (1, 2);
    let mut kinds = kinds_of(&mut scene, single);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.log();
    let pass = log
        .computes
        .iter()
        .find(|pass| pass.label == LABEL)
        .expect("it ran");
    let offsets: Vec<u32> = pass.dispatches.iter().map(|one| one.offsets[0]).collect();
    assert_eq!(offsets, [256, 512], "slot 0 is the kind's own");
}

#[test]
fn a_sampler_filters_between_levels_when_its_binding_says_so() {
    let mut scene = Scene::new();
    let mut kinds = kinds_of(&mut scene, Single::new(&SPEC, Pass::Gbuffer));
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert!(kinds.0.run.stats().ran > 0);
    let log = scene.device.inner.log();
    let own = log
        .made
        .iter()
        .filter(|made| made.label.starts_with("specStarts/"))
        .map(|made| made.id);
    let own: Vec<_> = own.collect();
    let of = scene
        .device
        .samplers
        .iter()
        .filter(|(id, ..)| own.contains(&id.0));
    let filters: Vec<_> = of
        .map(|(_, filters, last)| (*filters, *last > 2.0))
        .collect();
    assert_eq!(filters, [([FilterMode::Linear, FilterMode::Linear], true)]);
}

#[test]
fn starts_that_cannot_be_written_are_refused_when_the_spec_is_declared() {
    // longer than its buffer; of a buffer that is no persistent one
    static LONG: PassSpec<'static> = PassSpec {
        starts: &[Start {
            name: TABLE,
            words: &[Words {
                count: 86,
                first: 1,
                step: 0,
                every: 3,
            }],
        }],
        ..SPEC
    };
    static TEXTURE: PassSpec<'static> = PassSpec {
        starts: &[Start {
            name: LEVELS,
            words: &[Words::run(1, 1, 0)],
        }],
        ..SPEC
    };
    for spec in [&LONG, &TEXTURE] {
        let mut scene = Scene::new();
        let kinds = kinds_of(&mut scene, Single::new(spec, Pass::Gbuffer));
        assert_eq!(kinds.0.declared, Status::BadArgument);
        assert_eq!(spec.check(), Err(Refusal::Invalid { pass: "specStarts" }));
    }
}
