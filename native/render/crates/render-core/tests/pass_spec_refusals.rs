//! What a pass spec's refusals say (CM3 wave 1's review; `render_core::graph::spec`, "Dynamic offsets, as a GPU checks
//! them"): a stride a GPU would refuse is refused when declared naming the pass, the binding and the alignment
//! ([`PassSpec::check`], [`SpecRun::refusal`]); a graph buffer too small for the frame's repetitions is refused that
//! frame naming the pass, the binding and both sizes, and counted ([`Stats::buffers_short`]), in a compute spec and
//! in a full-screen one. `pass_spec_offsets` shows what reaches the device.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use kinds_host::Scene;
use pass_spec_host::{Single, SINGLE_RANGE};
use render_core::graph::spec::{
    Bind, Binding, Create, Dispatch, Made, PassSpec, Refusal, Source, SpecRun, Step, Target,
    DYNAMIC_OFFSET_ALIGNMENT,
};
use render_core::graph::{BufferDecl, Size, TextureDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_device::{ColorLoad, TextureFormat};

const WARM: usize = 8;
const SIZE: u64 = 64;
const ALIGN: u64 = 256;
const LABEL: &str = "specStride/kernel/main";
const DRAW_LABEL: &str = "specStrideDraw/draw/main";

type WithSingle = render_core::kinds![Single; BuiltIn];

macro_rules! strided {
    ($name:literal, $bytes:expr, $stride:expr) => {
        PassSpec {
            creates: &[Create {
                name: $name,
                made: Made::Buffer(BufferDecl::new($bytes).persistent()),
            }],
            bindings: &[
                Binding::new(1, Source::Graph($name), Bind::StorageWrite).each(SIZE, $stride),
            ],
            steps: &[Step {
                entry: "main",
                dispatch: Dispatch::Fixed([1, 1, 1]),
            }],
            module: "@group(0) @binding(1) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = 1u; }
",
            ..PassSpec::compute("specStride", LABEL, SINGLE_RANGE)
        }
    };
}

static PACKED: PassSpec<'static> = strided!("spec.packed", 2 * SIZE, SIZE);
static SHORT: PassSpec<'static> = strided!("spec.short", ALIGN + SIZE - 1, ALIGN);

/// A full-screen spec into a picture of its own, writing `SIZE` bytes a repetition of a buffer one byte short of two.
static SHORT_DRAW: PassSpec<'static> = PassSpec {
    creates: &[
        Create {
            name: "spec.strideDraw",
            made: Made::Buffer(BufferDecl::new(ALIGN + SIZE - 1).persistent()),
        },
        Create {
            name: "spec.stridePicture",
            made: Made::Texture(
                TextureDecl::new(
                    TextureFormat::Rgba8Unorm,
                    Size::Fixed {
                        width: 16,
                        height: 16,
                    },
                )
                .persistent(),
            ),
        },
    ],
    bindings: &[
        Binding::new(0, Source::Graph("spec.strideDraw"), Bind::StorageWrite).each(SIZE, ALIGN),
    ],
    targets: &[Target {
        name: "spec.stridePicture",
        format: TextureFormat::Rgba8Unorm,
        load: ColorLoad::Clear([0.0; 4]),
        store: true,
        blend: None,
    }],
    steps: &[Step {
        entry: "fs_main",
        dispatch: Dispatch::Draw,
    }],
    module: "@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@fragment fn fs_main() -> @location(0) vec4f { out[0] = 1u; return vec4f(1.0); }
",
    ..PassSpec::fullscreen("specStrideDraw", DRAW_LABEL, SINGLE_RANGE)
};

/// `spec` as a kind of `count` repetitions, after its first frame and [`WARM`] more.
fn warm(spec: &'static PassSpec<'static>, count: usize) -> (Scene, WithSingle) {
    let mut scene = Scene::new();
    let mut single = Single::new(spec, Pass::Gbuffer);
    single.count = count;
    let mut kinds: WithSingle = And(single, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    (scene, kinds)
}

#[test]
fn a_stride_off_the_alignment_is_refused_naming_the_pass_the_binding_and_the_alignment() {
    assert_eq!(DYNAMIC_OFFSET_ALIGNMENT, 256, "WebGPU's default, the largest a device may state");
    let unaligned = Refusal::Unaligned {
        pass: "specStride",
        binding: 1,
        alignment: 256,
    };
    assert_eq!(PACKED.check(), Err(unaligned));
    let (_scene, kinds) = warm(&PACKED, 2);
    assert_eq!(kinds.0.declared, Status::BadArgument);
    assert_eq!(kinds.0.run.refusal(), Some(unaligned));
    assert_eq!(kinds.0.run.stats().buffers_short, 0);

    // every other rule keeps its own answer; a run never set up refuses nothing
    static STEPLESS: PassSpec<'static> = PassSpec::compute("specNone", "specNone/kernel/none", SINGLE_RANGE);
    assert_eq!(STEPLESS.check(), Err(Refusal::Invalid { pass: "specNone" }));
    assert_eq!(SpecRun::default().refusal(), None);
    // multiples of the alignment: this file's, and the host's uniform block a repetition
    assert_eq!(SHORT.check(), Ok(()));
    assert_eq!(pass_spec_host::FILL.check(), Ok(()));
}

/// A kernel over `$count` storage buffers of its own, each bound once.
macro_rules! storing {
    ($name:literal, $label:literal, [$($binding:literal),*]) => {
        PassSpec {
            creates: &[$(Create {
                name: concat!($name, ".", $binding),
                made: Made::Buffer(BufferDecl::new(SIZE).persistent()),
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
            module: "@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = 1u; }
",
            ..PassSpec::compute($name, $label, SINGLE_RANGE)
        }
    };
}

static EIGHT: PassSpec<'static> = storing!("specEight", "specEight/kernel/main", [0, 1, 2, 3, 4, 5, 6, 7]);
static NINE: PassSpec<'static> = storing!("specNine", "specNine/kernel/main", [0, 1, 2, 3, 4, 5, 6, 7, 8]);

#[test]
fn more_storage_buffers_than_every_device_has_is_refused_when_declared_naming_the_pass_and_the_counts() {
    use render_core::graph::spec::STAGE_STORAGE_MOST;
    assert_eq!(STAGE_STORAGE_MOST, 8, "WebGPU's default maxStorageBuffersPerShaderStage, and its floor");
    assert_eq!(
        render_core::passes::kinds::data::STAGE_STORAGE,
        STAGE_STORAGE_MOST,
        "one number for the kernels' stage and the draws'"
    );
    // eight is every device's: declared, and run
    assert_eq!((EIGHT.storage_bindings(), EIGHT.check()), (8, Ok(())));
    let (_scene, kinds) = warm(&EIGHT, 1);
    assert_eq!(kinds.0.declared, Status::Ok);
    assert_eq!(kinds.0.run.refusal(), None);
    assert!(kinds.0.run.stats().ran > 0);

    // nine: a device at the floor would refuse the layout, so no device is asked
    let over = Refusal::Storage {
        pass: "specNine",
        bindings: 9,
        most: 8,
    };
    assert_eq!((NINE.storage_bindings(), NINE.check()), (9, Err(over)));
    let (mut scene, mut kinds) = warm(&NINE, 1);
    assert_eq!(kinds.0.declared, Status::BadArgument);
    assert_eq!(kinds.0.run.refusal(), Some(over));
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.take_log();
    assert!(log.computes.iter().all(|pass| pass.label != "specNine/kernel/main"));
    // a uniform block and a strided storage buffer count as what they are
    assert_eq!(pass_spec_host::FILL.storage_bindings(), 2);
    assert_eq!(SHORT.storage_bindings(), 1);
}

#[test]
fn a_buffer_short_of_the_frame_s_repetitions_is_refused_by_name_and_counted_each_frame() {
    for (spec, label, binding) in [(&SHORT, LABEL, 1), (&SHORT_DRAW, DRAW_LABEL, 0)] {
        let (mut scene, mut kinds) = warm(spec, 2);
        let short = Refusal::Short {
            pass: spec.name,
            binding,
            needed: ALIGN + SIZE,
            size: ALIGN + SIZE - 1,
        };
        assert_eq!(kinds.0.declared, Status::Ok, "{label}");
        assert_eq!(kinds.0.run.refusal(), Some(short), "{label}");
        let before = kinds.0.run.stats();
        assert!(before.buffers_short > 0, "{label}");

        scene.device.inner.take_log();
        scene.frame(&mut kinds);
        let after = kinds.0.run.stats();
        assert_eq!(after.buffers_short, before.buffers_short + 1, "{label}: one a frame");
        assert_eq!(after.waited, before.waited, "{label}: refused, not waiting");
        assert_eq!(after.ran, 0, "{label}");
        assert_eq!(kinds.0.run.refusal(), Some(short), "{label}");
        let log = scene.device.inner.take_log();
        assert!(log.computes.iter().all(|pass| pass.label != label), "{label}");
        assert!(log.passes.iter().all(|pass| pass.label != label), "{label}");

        // one repetition fits: it runs, and nothing is refused
        kinds.0.count = 1;
        scene.frame(&mut kinds);
        assert!(kinds.0.run.ran(), "{label}");
        assert_eq!(kinds.0.run.refusal(), None, "{label}");
        assert_eq!(kinds.0.run.stats().buffers_short, after.buffers_short, "{label}");
    }
}

/// A kernel over a buffer the kind gives: `SIZE` bytes a repetition, a stride apart.
static GIVEN_STRIDED: PassSpec<'static> = PassSpec {
    bindings: &[Binding::new(0, Source::Given(0), Bind::StorageReadWrite).each(SIZE, ALIGN)],
    steps: &[Step {
        entry: "main",
        dispatch: Dispatch::Fixed([1, 1, 1]),
    }],
    module: "@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = 1u; }
",
    ..PassSpec::compute("specGivenStride", "specGivenStride/kernel/main", SINGLE_RANGE)
};

/// The same kernel over a stated `2 × SIZE` bytes of the given buffer, with no stride.
static GIVEN_SIZED: PassSpec<'static> = PassSpec {
    bindings: &[Binding::new(0, Source::Given(0), Bind::StorageReadWrite).each(2 * SIZE, 0)],
    steps: &[Step {
        entry: "main",
        dispatch: Dispatch::Fixed([1, 1, 1]),
    }],
    module: "@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = 1u; }
",
    ..PassSpec::compute("specGivenSized", "specGivenSized/kernel/main", SINGLE_RANGE)
};

#[test]
fn a_buffer_a_kind_gives_is_checked_like_a_graph_buffer_by_the_size_it_is_given_with() {
    use render_core::graph::spec::Given;
    use render_device::{buffer_usage, BufferDesc, Device};

    // (the spec, its repetitions, the bytes it reads to, the bytes of a buffer one byte short)
    for (spec, count, needed) in [
        (&GIVEN_STRIDED, 2, ALIGN + SIZE),
        (&GIVEN_SIZED, 1, 2 * SIZE),
    ] {
        let label = spec.label;
        let mut scene = Scene::new();
        let mut make = |size: u64| {
            let buffer = scene
                .device
                .buffer_create(&BufferDesc {
                    label: "specGiven/buffer/test",
                    size,
                    usage: buffer_usage::STORAGE,
                })
                .unwrap();
            Given {
                buffer,
                generation: size as u32,
                size,
            }
        };
        let (short_buffer, whole_buffer) = (make(needed - 1), make(needed));
        let mut single = Single::new(spec, Pass::Gbuffer);
        single.count = count;
        single.given = short_buffer;
        let mut kinds: WithSingle = And(single, BuiltIn::default());
        assert!(kinds.reserve(&scene.host.capacities));
        scene.end(&mut kinds);
        for _ in 0..WARM {
            scene.frame(&mut kinds);
        }
        let short = Refusal::Short {
            pass: spec.name,
            binding: 0,
            needed,
            size: needed - 1,
        };
        assert_eq!(kinds.0.declared, Status::Ok, "{label}");
        assert_eq!(kinds.0.run.refusal(), Some(short), "{label}: refused by name");
        let stats = kinds.0.run.stats();
        assert!(stats.buffers_short > 0, "{label}: counted");
        assert_eq!(stats.ran, 0, "{label}");
        let log = scene.device.inner.take_log();
        assert!(log.computes.iter().all(|pass| pass.label != label), "{label}: nothing reached the device");

        // a buffer that holds the bytes: the same spec runs, and nothing is refused
        kinds.0.given = whole_buffer;
        scene.frame(&mut kinds);
        assert!(kinds.0.run.ran(), "{label}");
        assert_eq!(kinds.0.run.refusal(), None, "{label}");
        assert_eq!(kinds.0.run.stats().buffers_short, stats.buffers_short, "{label}");
    }
}
