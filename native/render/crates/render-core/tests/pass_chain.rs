//! A chain of kernels in one graph pass, one compute pass and one encoder (CM4, seam S4;
//! `render_core::graph::spec::ChainSpec`), and what its persistent buffers hold when they are new, over the core's own
//! frame on the null device, which checks each dispatch as a browser does (one usage scope each).

mod chain_host;
mod gbuffer_host;
mod kinds_host;

use chain_host::{
    Chained, COUNT, KERNELS, LIST, POOL, RANGE, SIZES, SMALL, SMALL_LABEL, SMALL_LINKS, TABLE,
    TABLE_BYTES, WORK,
};
use kinds_host::Scene;
use render_core::graph::spec::{
    Bind, Binding, ChainSpec, Create, Dispatch, Link, Made, Need, PassSpec, Refusal, Source, Step,
};
use render_core::graph::{BufferDecl, TextureDecl};
use render_core::passes::kinds::{And, BuiltIn, Kinds};
use render_core::Status;
use render_device::{BindingResource, BufferId, TextureFormat, TextureSampleType, TextureViewDimension};
use render_null::DispatchRecord;

/// Frames enough for the layouts, the keys and the pipelines.
const WARM: usize = 10;

type WithChain = render_core::kinds![Chained; BuiltIn];

fn kinds(chained: Chained, scene: &Scene) -> WithChain {
    let mut kinds: WithChain = And(chained, BuiltIn::default());
    assert!(kinds.reserve(&scene.host.capacities));
    kinds
}

fn warm(scene: &mut Scene, kinds: &mut WithChain) {
    scene.end(kinds);
    for _ in 0..WARM {
        scene.frame(kinds);
    }
}

/// The dispatches of each compute pass of the small chain in the log.
fn chains(scene: &Scene) -> Vec<Vec<DispatchRecord>> {
    let log = scene.device.inner.log();
    let of = log.computes.iter().filter(|pass| pass.label == SMALL_LABEL);
    of.map(|pass| pass.dispatches.clone()).collect()
}

/// The buffers made for `name` (`buffer/<name>` and `buffer.<view>/<name>`), oldest first.
fn made(scene: &Scene, name: &str) -> Vec<BufferId> {
    let log = scene.device.inner.log();
    let end = format!("/{name}");
    let of = log.made.iter().filter(|made| made.label.ends_with(&end));
    of.map(|made| BufferId(made.id)).collect()
}

/// The bytes written into `buffer` since the last look, one write after the other, and the writes.
fn written(scene: &mut Scene, buffer: BufferId) -> (Vec<u32>, usize) {
    let (mut words, mut writes) = (Vec::new(), 0);
    for (to, offset, bytes) in &scene.device.writes {
        if *to == buffer {
            assert_eq!(*offset, words.len() as u64 * 4, "one after the other");
            writes += 1;
            let bytes = bytes.chunks_exact(4);
            words.extend(bytes.map(|word| u32::from_le_bytes(word.try_into().unwrap())));
        }
    }
    (words, writes)
}

#[test]
fn every_kernel_of_a_chain_runs_in_one_pass_and_one_encoder_in_the_frames_order() {
    let mut scene = Scene::new();
    let mut kinds = kinds(Chained::small(), &scene);
    warm(&mut scene, &mut kinds);
    let sizes = made(&scene, SIZES);
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    assert!(kinds.0.run.ran());
    let passes = chains(&scene);
    assert_eq!(passes.len(), 1, "one device pass whatever the views");
    let ran = &passes[0];
    // the frame's kernel, a view's two (the second of two steps) for each of two views, and the frame's again
    assert_eq!(ran.len(), 1 + 2 * 3 + 1);
    let same = |a: usize, b: usize| ran[a].pipeline == ran[b].pipeline;
    assert!(same(0, 7) && same(1, 4) && same(2, 5) && same(3, 6));
    // a view's kernel is sized by what the frame's wrote, the repetition's record of it
    let sized = [ran[1].indirect, ran[4].indirect].map(Option::unwrap);
    assert_eq!(sized.map(|(_, offset)| offset), [12, 24]);
    assert!(sizes.contains(&sized[0].0), "of the buffer the chain made");
    // the views' own buffers are other bind groups; the frame's kernel binds one, at its repetition's offset
    assert_ne!(ran[1].bind_groups[0], ran[4].bind_groups[0]);
    assert_eq!(ran[0].bind_groups[0], ran[7].bind_groups[0]);
    assert_eq!((ran[0].offsets[0], ran[0].offset_count), (0, 1));
    // read back after it, once at a time, and answered
    assert!(kinds.0.answers > 0);
    let mut frames = 0;
    while scene.device.inner.log().readbacks.is_empty() {
        scene.device.inner.take_log();
        scene.frame(&mut kinds);
        frames += 1;
        assert!(frames < WARM);
    }
    let log = scene.device.inner.log();
    let chain = log.computes.iter().find(|pass| pass.label == SMALL_LABEL);
    assert_eq!(
        chain.unwrap().encoder,
        log.readbacks[0].encoder,
        "one encoder"
    );
    assert!(
        scene.device.inner.refusals().is_empty(),
        "{:?}",
        scene.device.inner.refusals()
    );
}

#[test]
fn a_chain_waits_for_the_last_of_its_pipelines_and_runs_whole_or_not_at_all() {
    let mut scene = Scene::new();
    let mut kinds = kinds(Chained::small(), &scene);
    scene.end(&mut kinds);
    let mut ran = 0;
    for frame in 0..WARM {
        scene.device.inner.take_log();
        scene.frame(&mut kinds);
        let passes = chains(&scene);
        match passes.as_slice() {
            [] => assert_eq!(ran, 0, "frame {frame}: it ran before"),
            [pass] => {
                assert_eq!(pass.len(), 8, "frame {frame}: the whole chain");
                ran += 1;
            }
            more => panic!("frame {frame}: {} passes", more.len()),
        }
        assert_eq!(kinds.0.run.ran(), !passes.is_empty());
    }
    assert!(ran > 0);
    let stats = kinds.0.run.stats();
    assert!(stats.waited > 0, "it waited for its pipelines");

    // one kernel of three whose pipeline the device cannot make: none of them runs
    let mut scene = Scene::new();
    scene.device.bare_kernels = Some("smallClose");
    let mut kinds = self::kinds(Chained::small(), &scene);
    warm(&mut scene, &mut kinds);
    assert_eq!(kinds.0.run.stats().ran, 0);
    assert!(chains(&scene).is_empty());
}

/// A chain with nothing to read yet has its kernels made and runs none, and then runs in the first frame it may.
#[test]
fn a_chain_that_waits_has_its_kernels_made_and_runs_none() {
    let mut scene = Scene::new();
    let mut kinds = kinds(Chained { waits: true, ..Chained::small() }, &scene);
    warm(&mut scene, &mut kinds);
    let ran = |scene: &Scene| chains(scene).len();
    assert_eq!((kinds.0.status, kinds.0.run.ran(), ran(&scene)), (Status::Ok, false, 0));
    scene.device.inner.take_log();
    kinds.0.waits = false;
    scene.frame(&mut kinds);
    assert_eq!((kinds.0.run.ran(), ran(&scene)), (true, 1), "in the first frame it was let");
}

#[test]
fn a_new_persistent_buffer_is_written_what_it_starts_with_once_and_again_when_it_is_made_again() {
    let mut scene = Scene::new();
    let mut kinds = kinds(Chained::small(), &scene);
    let starts = |scene: &mut Scene, when: &str| {
        let list = *made(scene, LIST).last().unwrap();
        let list_words = written(scene, list);
        assert_eq!(list_words, (vec![7, 7, 7, 7, 2, 1, 0], 1), "{when}");
        let table = *made(scene, TABLE).last().unwrap();
        let (words, writes) = written(scene, table);
        assert_eq!(words.len() as u64 * 4, TABLE_BYTES, "{when}");
        assert!(
            words
                .iter()
                .enumerate()
                .all(|(at, word)| at as u32 == *word),
            "{when}"
        );
        assert!(writes > 1, "{when}: a chunk at a time");
        // a view's own instance each
        let pools = made(scene, POOL);
        for pool in &pools[pools.len() - 2..] {
            assert_eq!(written(scene, *pool), (vec![9], 1), "{when}");
        }
        assert_ne!(pools[pools.len() - 2], pools[pools.len() - 1], "{when}");
    };
    // new, and said to be new, from the frame the buffers are made in until the kernels ran on them
    scene.end(&mut kinds);
    starts(&mut scene, "the first frame");
    assert_eq!(kinds.0.new, 0b1111);
    let mut frames = 0;
    while !kinds.0.run.ran() {
        assert_eq!(kinds.0.new & 0b111, 0b111, "no kernel ran on them yet");
        scene.device.take_writes();
        scene.frame(&mut kinds);
        let list = made(&scene, LIST)[0];
        assert_eq!(written(&mut scene, list).1, 0, "written once");
        frames += 1;
        assert!(frames < WARM);
    }
    assert!(frames > 1, "it waited for its pipelines");
    assert_eq!(
        (kinds.0.new & 0b111, kinds.0.before),
        (0b111, 0),
        "its first run is told"
    );
    scene.frame(&mut kinds);
    assert_eq!(kinds.0.new & 0b111, 0);
    assert_eq!(
        kinds.0.before & 0b1000,
        0b1000,
        "and the frame before's object holds what the first run wrote"
    );

    // a frame that leaves the chain out loses them, and the next has others, never the old ones of the same size
    let old = made(&scene, LIST);
    kinds.0.idle = true;
    scene.frame(&mut kinds);
    kinds.0.idle = false;
    scene.device.take_writes();
    scene.frame(&mut kinds);
    assert_ne!(made(&scene, LIST), old);
    starts(&mut scene, "after a frame without them");
    assert!(kinds.0.run.ran());
    assert_eq!((kinds.0.new & 0b111, kinds.0.before), (0b111, 0));

    // so does another device
    scene.restore();
    scene.commit_meshes();
    scene.frame(&mut kinds);
    starts(&mut scene, "a new device");
    assert_eq!(kinds.0.new & 0b111, 0b111);
    for _ in 0..WARM {
        scene.frame(&mut kinds);
    }
    assert!(kinds.0.run.ran());
    assert_eq!(kinds.0.new & 0b111, 0);
    assert!(
        scene.device.inner.refusals().is_empty(),
        "{:?}",
        scene.device.inner.refusals()
    );
}

#[test]
fn a_kernel_reads_what_its_view_wrote_the_frame_before_beside_what_it_writes() {
    let mut scene = Scene::new();
    let mut kinds = kinds(Chained::small(), &scene);
    warm(&mut scene, &mut kinds);
    // two objects a view, swapped each frame: the groups of a view's kernel alternate between two
    let group = |scene: &mut Scene, kinds: &mut WithChain| {
        scene.device.inner.take_log();
        scene.frame(kinds);
        chains(scene)[0][1].bind_groups[0]
    };
    let groups: Vec<_> = (0..4).map(|_| group(&mut scene, &mut kinds)).collect();
    assert_ne!(groups[0], groups[1]);
    assert_eq!((groups[0], groups[1]), (groups[2], groups[3]));
    assert!(
        scene.device.inner.refusals().is_empty(),
        "{:?}",
        scene.device.inner.refusals()
    );
}

/// [`SMALL`] with kernels of the test's.
const fn with(kernels: &'static [PassSpec<'static>]) -> ChainSpec<'static> {
    ChainSpec { kernels, ..SMALL }
}

const ONE: &[Step<'static>] = &[Step {
    entry: "main",
    dispatch: Dispatch::Fixed([1, 1, 1]),
}];

const fn kernel(
    bindings: &'static [Binding],
    steps: &'static [Step<'static>],
    first_key: u32,
) -> PassSpec<'static> {
    PassSpec {
        first_key,
        bindings,
        steps,
        module: "@compute @workgroup_size(1) fn main() {}",
        ..PassSpec::compute("wrong", "wrong/kernel/main", RANGE)
    }
}

/// Reads the list it writes.
static READS_ITS_WRITE: [PassSpec<'static>; 1] = [kernel(
    &[
        Binding::new(0, Source::Graph(LIST), Bind::StorageRead),
        Binding::new(4, Source::Graph(LIST), Bind::StorageReadWrite),
    ],
    ONE,
    1,
)];
/// Is sized by the sizes it writes.
static SIZED_BY_ITS_WRITE: [PassSpec<'static>; 1] = [kernel(
    &[Binding::new(2, Source::Graph(SIZES), Bind::StorageWrite)],
    &[Step {
        entry: "main",
        dispatch: Dispatch::Indirect {
            source: Source::Graph(SIZES),
            offset: 0,
            stride: 0,
        },
    }],
    1,
)];
/// The keys of one are the other's too.
static SAME_KEYS: [PassSpec<'static>; 2] = [kernel(&[], ONE, 1), kernel(&[], ONE, 1)];
/// Its second kernel needs nine storage buffers.
static NEEDS_NINE: [PassSpec<'static>; 2] = [
    KERNELS[0],
    PassSpec {
        name: "nine",
        storage_most: 9,
        ..kernel(
            &[
                Binding::new(0, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(1, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(2, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(3, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(4, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(5, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(6, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(7, Source::Graph(LIST), Bind::StorageRead),
                Binding::new(8, Source::Graph(TABLE), Bind::StorageReadWrite),
            ],
            ONE,
            2,
        )
    },
];

#[test]
fn a_chain_that_no_device_runs_or_this_one_cannot_is_refused_by_name_and_the_frame_is_drawn() {
    const FIRST: &[Link<'static>] = &[Link {
        kernels: &[COUNT],
        repeat: 0,
    }];
    const ABSENT: &[Link<'static>] = &[Link {
        kernels: &[7],
        repeat: 0,
    }];
    const BOTH: &[Link<'static>] = &[Link {
        kernels: &[COUNT, WORK],
        repeat: 0,
    }];
    let scope = |binding| Refusal::Scope {
        pass: "wrong",
        binding,
    };
    let lacks = Refusal::Lacks {
        pass: "nine",
        needs: Need::StorageBuffers { needed: 9, has: 8 },
    };
    let (small, wrong) = ("small", "wrong");
    let argument = Status::BadArgument;
    for (what, chain, links, refusal, status) in [
        (
            "reads its write",
            with(&READS_ITS_WRITE),
            FIRST,
            scope(4),
            argument,
        ),
        (
            "sized by its write",
            with(&SIZED_BY_ITS_WRITE),
            FIRST,
            scope(2),
            argument,
        ),
        (
            "same keys",
            with(&SAME_KEYS),
            FIRST,
            Refusal::Invalid { pass: wrong },
            argument,
        ),
        (
            "no such kernel",
            SMALL,
            ABSENT,
            Refusal::Invalid { pass: small },
            argument,
        ),
        (
            "no such device",
            with(&NEEDS_NINE),
            BOTH,
            lacks,
            Status::Device,
        ),
    ] {
        let mut scene = Scene::new();
        let mut kinds = kinds(Chained::new(chain, links, &[]), &scene);
        warm(&mut scene, &mut kinds);
        assert_eq!(kinds.0.run.refusal(), Some(refusal), "{what}");
        assert_eq!(kinds.0.declared, status, "{what}");
        assert_eq!(kinds.0.run.stats().ran, 0, "{what}");
        assert!(
            scene.device.inner.refusals().is_empty(),
            "{what}: nothing asked of the device"
        );
        assert!(
            !scene.device.inner.log().presents.is_empty(),
            "{what}: the frame is drawn"
        );
    }

    // more than the run reserved for
    let mut scene = Scene::new();
    let mut kinds = kinds(Chained::small(), &scene);
    warm(&mut scene, &mut kinds);
    let views = kinds.0.views.clone();
    kinds.0.views.push(3);
    scene.frame(&mut kinds);
    let room = Refusal::Room { pass: small };
    assert_eq!(
        (kinds.0.run.refusal(), kinds.0.run.ran()),
        (Some(room), false)
    );
    assert_eq!(kinds.0.declared, Status::MemoryRefused);
    kinds.0.views = views;
    scene.frame(&mut kinds);
    assert_eq!(kinds.0.run.refusal(), None);
    assert!(kinds.0.run.ran());
    let _ = SMALL_LINKS;
}

const BASE: &str = "chain.base";
const OWN: &str = "chain.own";
const COLOUR: TextureFormat = TextureFormat::Rgba16Float;
const PICTURE: Made = Made::Texture(TextureDecl::fixed(COLOUR, 16, 16).persistent());

const COUNTED: Made = Made::Buffer(BufferDecl::new(36));
const PAINTED: Bind = Bind::StorageTexture { format: COLOUR, dimension: TextureViewDimension::D2 };

/// Writes a picture.
const fn paints(bindings: &'static [Binding], first_key: u32) -> PassSpec<'static> {
    PassSpec {
        first_key,
        bindings,
        steps: ONE,
        module: "@group(0) @binding(0) var to: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(1) fn main() { textureStore(to, vec2u(0), vec4f(1.0)); }",
        ..PassSpec::compute("paints", "paints/kernel/main", RANGE)
    }
}

/// The frame's picture, a view's own of another name, and a kernel that reads the view's where it has one (and is
/// read back, or nothing would need the chain).
static EITHER: [PassSpec<'static>; 3] = [
    paints(&[Binding::new(0, Source::Graph(BASE), PAINTED)], 1),
    paints(&[Binding::new(0, Source::GraphOfView(OWN), PAINTED)], 2),
    PassSpec {
        first_key: 3,
        bindings: &[
            Binding::new(
                0,
                Source::GraphOfViewElse(OWN, BASE),
                Bind::Texture { sample: TextureSampleType::Float { filterable: true }, dimension: TextureViewDimension::D2 },
            ),
            Binding::new(1, Source::Graph(SIZES), Bind::StorageWrite),
        ],
        steps: ONE,
        module: "@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> to: array<f32>;
@compute @workgroup_size(1) fn main() { to[0] = textureLoad(picture, vec2u(0), 0).r; }",
        ..PassSpec::compute("reads", "reads/kernel/main", RANGE)
    },
];

/// A target another pass makes anew in some views is read from there, and in the other views from where it was.
#[test]
fn a_kernel_reads_its_views_picture_of_one_name_and_where_there_is_none_the_frames_of_another() {
    const LINKS: &[Link<'static>] = &[
        Link { kernels: &[0], repeat: 0 },
        Link { kernels: &[1], repeat: 1 },
        Link { kernels: &[2], repeat: 1 },
        Link { kernels: &[2], repeat: 2 },
    ];
    let chain = ChainSpec {
        creates: &[Create { name: BASE, made: PICTURE }, Create { name: SIZES, made: COUNTED }],
        creates_of_view: &[Create { name: OWN, made: PICTURE }],
        kernels: &EITHER,
        readbacks: SMALL.readbacks,
        ..ChainSpec::new("small", SMALL_LABEL)
    };
    let mut scene = Scene::new();
    // (both views are the kernels', and the first alone has a picture of its own)
    let mut chained = Chained::new(chain, LINKS, &[1, 2]);
    chained.views = vec![1];
    let mut kinds = kinds(chained, &scene);
    warm(&mut scene, &mut kinds);
    assert_eq!((kinds.0.run.refusal(), kinds.0.run.ran()), (None, true));
    scene.device.inner.take_log();
    scene.frame(&mut kinds);
    let runs = &chains(&scene)[0];
    let texture = |run: &DispatchRecord| {
        let entries = scene.device.inner.bind_group(run.bind_groups[0]).expect("a bind group");
        let BindingResource::TextureView(view) = entries[0].resource else { panic!("a texture") };
        scene.device.inner.view(view).expect("a view").texture
    };
    let [base, own, first, second] = [0, 1, 2, 3].map(|run| texture(&runs[run]));
    assert_ne!(base, own);
    assert_eq!([first, second], [own, base]);
    assert!(scene.device.inner.refusals().is_empty(), "{:?}", scene.device.inner.refusals());
}
