//! A pass spec's repeated binding against what a GPU checks (CM3 wave 1's review; `render_core::graph::spec`, "Dynamic
//! offsets, as a GPU checks them"), on the null device through a kind registered the way the engine's are
//! (`pass_spec_host::Single`):
//!
//! - the review's scenario: 64 bytes a repetition at a stride of 64, two repetitions. A GPU refuses the second
//!   repetition's `setBindGroup` (64 is not a multiple of 256) and the frame's whole command buffer with it; the spec
//!   declares nothing instead and nothing reaches the device;
//! - the same binding at a stride of 256 runs, a repetition at 0 and one at 256, in a buffer of exactly 256 + 64
//!   bytes;
//! - in a buffer one byte short of that, the work does not run that frame, and the frame goes on without it.
//!
//! Names and counts are `pass_spec_refusals`.

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use kinds_host::Scene;
use pass_spec_host::{Single, SINGLE_RANGE};
use render_core::graph::spec::{Bind, Binding, Create, Dispatch, Made, PassSpec, Source, Step};
use render_core::graph::BufferDecl;
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::pipeline::keys::Pass;
use render_core::Status;
use render_null::DrawLog;

const WARM: usize = 8;
/// A repetition's bytes.
const SIZE: u64 = 64;
/// WebGPU's default `minStorageBufferOffsetAlignment`, written out.
const ALIGN: u64 = 256;
const LABEL: &str = "specStride/kernel/main";

type WithSingle = render_core::kinds![Single; BuiltIn];

/// A spec that writes `SIZE` bytes a repetition of the buffer `name` it makes (`bytes` long), `stride` apart. The
/// buffer persists, so the graph keeps the pass that writes it.
macro_rules! strided {
    ($name:literal, $bytes:expr, $stride:expr) => {
        PassSpec {
            creates: &[Create {
                name: $name,
                made: Made::Buffer(BufferDecl::new($bytes).persistent()),
            }],
            bindings: &[Binding::new(0, Source::Graph($name), Bind::StorageWrite).each(SIZE, $stride)],
            steps: &[Step {
                entry: "main",
                dispatch: Dispatch::Fixed([1, 1, 1]),
            }],
            module: "@group(0) @binding(0) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(1) fn main() { out[0] = 1u; }
",
            ..PassSpec::compute("specStride", LABEL, SINGLE_RANGE)
        }
    };
}

/// The review's scenario: packed 64 bytes apart.
static PACKED: PassSpec<'static> = strided!("spec.packed", 2 * SIZE, SIZE);
/// Aligned, in a buffer of exactly what two repetitions read.
static ALIGNED: PassSpec<'static> = strided!("spec.aligned", ALIGN + SIZE, ALIGN);
/// Aligned, in a buffer one byte short of it.
static SHORT: PassSpec<'static> = strided!("spec.short", ALIGN + SIZE - 1, ALIGN);

/// `spec` as a kind of two repetitions, its first frame and [`WARM`] more, then one more frame's log.
fn run(spec: &'static PassSpec<'static>) -> (Scene, WithSingle, DrawLog) {
    let mut scene = Scene::new();
    let mut single = Single::new(spec, Pass::Gbuffer);
    single.count = 2;
    let mut kinds: WithSingle = And(single, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let log = scene.device.inner.take_log();
    (scene, kinds, log)
}

fn offsets_of(log: &DrawLog) -> Vec<u32> {
    log.computes
        .iter()
        .filter(|pass| pass.label == LABEL)
        .flat_map(|pass| pass.dispatches.iter().map(|d| d.offsets[0]))
        .collect()
}

#[test]
fn a_stride_a_gpu_would_refuse_is_refused_when_declared_and_reaches_no_device() {
    assert!(!PACKED.is_valid());
    let (scene, kinds, log) = run(&PACKED);
    assert_eq!(kinds.0.declared, Status::BadArgument);
    assert!(!kinds.0.run.ran());
    assert!(offsets_of(&log).is_empty(), "no dispatch of the spec");
    assert!(!scene
        .host
        .core
        .graph
        .order()
        .any(|(_, name)| name == "specStride"));
    // the rest of the frame drew
    assert!(!log.passes.is_empty());
}

#[test]
fn an_aligned_stride_runs_a_repetition_at_each_multiple_in_a_buffer_of_exactly_its_bytes() {
    assert!(ALIGNED.is_valid());
    let (_scene, kinds, log) = run(&ALIGNED);
    assert_eq!(kinds.0.declared, Status::Ok);
    assert_eq!(kinds.0.status, Status::Ok);
    assert!(kinds.0.run.ran());
    assert_eq!(offsets_of(&log), [0, ALIGN as u32]);
}

#[test]
fn a_buffer_one_byte_short_of_the_frame_s_repetitions_refuses_the_work_that_frame() {
    assert!(SHORT.is_valid(), "the spec is sound: the buffer is what the frame got wrong");
    let (_scene, kinds, log) = run(&SHORT);
    assert_eq!(kinds.0.declared, Status::Ok);
    assert_eq!(kinds.0.status, Status::Ok, "the frame goes on");
    assert!(!kinds.0.run.ran());
    assert!(offsets_of(&log).is_empty(), "no dispatch of the spec: all or nothing");
    assert!(!log.passes.is_empty());

    // one repetition fits the buffer: it runs
    let mut scene = Scene::new();
    let mut single = Single::new(&SHORT, Pass::Gbuffer);
    single.count = 1;
    let mut kinds: WithSingle = And(single, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    assert!(kinds.0.run.ran());
    assert_eq!(offsets_of(scene.device.inner.log()), [0]);
}
