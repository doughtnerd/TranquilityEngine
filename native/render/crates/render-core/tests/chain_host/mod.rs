//! A kind of one chain of kernels (CM4, seam S4; `render_core::graph::spec::ChainSpec`), declared before the geometry
//! pass: what the chain's tests register, and [`SMALL`], a chain of every shape in three kernels.

#![allow(dead_code)]

use render_core::gpu::Label;
use render_core::graph::spec::{
    Bind, Binding, ChainArgs, ChainRoom, ChainRun, ChainSpec, Create, Dispatch, Given,
    GivenTexture, Link, Made, PassSpec, Readback, Repeat, Source, Start, Step, Words,
};
use render_core::graph::{BufferDecl, BufferRange, GraphState};
use render_core::passes::kinds::{Kind, Run, Setup};
use render_core::passes::CoreFrame;
use render_core::pipeline::keys::{self, Pass};
use render_core::{Capacities, FrameContext, Status};
use render_device::{ComputePipelineDesc, Device, RenderPipelineDesc, ShaderId};

/// The kind's range of pipeline keys.
pub const RANGE: u8 = keys::FIRST_FREE_ID + 12;

pub const PARAMS: &str = "chain.params";
pub const SIZES: &str = "chain.sizes";
pub const LIST: &str = "chain.list";
pub const TABLE: &str = "chain.table";
pub const OUT: &str = "chain.out";
pub const POOL: &str = "chain.pool";
pub const SMALL_LABEL: &str = "small/kernels/all";
/// Bytes of [`TABLE`]: more than the runner writes at once.
pub const TABLE_BYTES: u64 = 200_000;

const SMALL_WGSL: &str = "struct Params { at: vec4u, more: vec4u }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> list: array<u32>;
@group(0) @binding(2) var<storage, read_write> sizes: array<u32>;

@compute @workgroup_size(1)
fn count() { sizes[params.at.x * 3u] = list[0]; }
";
const WORK_WGSL: &str = "@group(0) @binding(0) var<storage, read_write> list: array<u32>;
@group(0) @binding(1) var<storage, read_write> out: array<u32>;
@group(0) @binding(2) var<storage, read> before: array<u32>;
@group(0) @binding(3) var<storage, read_write> pool: array<u32>;

@compute @workgroup_size(64)
fn work(@builtin(global_invocation_id) id: vec3u) {
    out[id.x % 16u] = before[id.x % 16u] + list[0] + pool[0];
    list[0] = id.x;
}
";
const CLOSE_WGSL: &str = "@group(0) @binding(0) var<storage, read_write> sizes: array<u32>;
@group(0) @binding(1) var<storage, read_write> table: array<u32>;
@group(0) @binding(2) var<storage, read> out: array<u32>;

@compute @workgroup_size(1) fn arm() { sizes[0] = table[0]; }
@compute @workgroup_size(1) fn close() { table[1] = out[0]; }
";

pub const COUNT: u8 = 0;
pub const WORK: u8 = 1;
pub const CLOSE: u8 = 2;

const fn made(name: &'static str, decl: BufferDecl) -> Create {
    Create {
        name,
        made: Made::Buffer(decl),
    }
}

pub static KERNELS: [PassSpec<'static>; 3] = [
    PassSpec {
        first_key: 1,
        bindings: &[
            Binding::new(0, Source::Graph(PARAMS), Bind::Uniform).each(32, 256),
            Binding::new(1, Source::Graph(LIST), Bind::StorageRead),
            Binding::new(2, Source::Graph(SIZES), Bind::StorageWrite),
        ],
        steps: &[Step {
            entry: "count",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        }],
        module: SMALL_WGSL,
        ..PassSpec::compute("smallCount", "small/kernel/count", RANGE)
    },
    PassSpec {
        first_key: 2,
        bindings: &[
            Binding::new(0, Source::Graph(LIST), Bind::StorageReadWrite),
            Binding::new(1, Source::GraphOfView(OUT), Bind::StorageWrite),
            Binding::new(2, Source::Before(OUT), Bind::StorageRead),
            Binding::new(3, Source::GraphOfView(POOL), Bind::StorageReadWrite),
        ],
        steps: &[Step {
            entry: "work",
            dispatch: Dispatch::Indirect {
                source: Source::Graph(SIZES),
                offset: 0,
                stride: 12,
            },
        }],
        module: WORK_WGSL,
        ..PassSpec::compute("smallWork", "small/kernel/work", RANGE)
    },
    PassSpec {
        first_key: 3,
        bindings: &[
            Binding::new(0, Source::Graph(SIZES), Bind::StorageReadWrite),
            Binding::new(1, Source::Graph(TABLE), Bind::StorageReadWrite),
            Binding::new(2, Source::GraphOfView(OUT), Bind::StorageRead),
        ],
        steps: &[
            Step {
                entry: "arm",
                dispatch: Dispatch::Fixed([1, 1, 1]),
            },
            Step {
                entry: "close",
                dispatch: Dispatch::Fixed([1, 1, 1]),
            },
        ],
        module: CLOSE_WGSL,
        ..PassSpec::compute("smallClose", "small/kernel/close", RANGE)
    },
];

/// A frame's kernel, then two of each view's: sizes one kernel writes and the next is sized by, a list read and then
/// written, a history buffer of each view beside its frame before, persistent buffers that start with numbers.
pub static SMALL: ChainSpec<'static> = ChainSpec {
    creates: &[
        made(PARAMS, BufferDecl::new(3 * 256)),
        made(SIZES, BufferDecl::new(36)),
        made(LIST, BufferDecl::new(64).persistent()),
        made(TABLE, BufferDecl::new(TABLE_BYTES).persistent()),
    ],
    creates_of_view: &[
        made(OUT, BufferDecl::new(64).history()),
        made(POOL, BufferDecl::new(64).persistent()),
    ],
    uploads: &[PARAMS],
    starts: &[
        Start {
            name: LIST,
            words: &[Words::run(4, 7, 0), Words::run(3, 2, u32::MAX)],
        },
        Start {
            name: TABLE,
            words: &[Words::run((TABLE_BYTES / 4) as u32, 0, 1)],
        },
        Start {
            name: POOL,
            words: &[Words::run(1, 9, 0)],
        },
    ],
    kernels: &KERNELS,
    readbacks: &[Readback {
        name: SIZES,
        range: BufferRange::new(0, 12),
        in_flight: 1,
    }],
    ..ChainSpec::new("small", SMALL_LABEL)
};

pub const SMALL_LINKS: &[Link<'static>] = &[
    Link {
        kernels: &[COUNT],
        repeat: 0,
    },
    Link {
        kernels: &[WORK, CLOSE],
        repeat: 1,
    },
    Link {
        kernels: &[WORK, CLOSE],
        repeat: 2,
    },
    Link {
        kernels: &[COUNT],
        repeat: 0,
    },
];

/// The kind.
#[derive(Debug)]
pub struct Chained {
    pub chain: ChainSpec<'static>,
    pub run: ChainRun,
    pub room: ChainRoom,
    pub repeats: Vec<Repeat>,
    pub links: &'static [Link<'static>],
    pub views: Vec<u16>,
    /// The upload written each frame and its bytes; nothing for an empty name.
    pub params: (&'static str, Vec<u8>),
    /// The resources asked about before each frame's work, by name and view, and the answers as bits.
    pub asked: Vec<(&'static str, u16)>,
    pub new: u32,
    pub before: u32,
    /// What its kernels' `Source::Given` bindings are of.
    pub given: Vec<Given>,
    pub textures: Vec<GivenTexture>,
    /// Left out of the frame.
    pub idle: bool,
    /// Its kernels are made and nothing is performed ([`ChainRun::prepare`]).
    pub waits: bool,
    pub declared: Status,
    pub status: Status,
    pub answers: u32,
}

impl Chained {
    pub fn new(chain: ChainSpec<'static>, links: &'static [Link<'static>], views: &[u16]) -> Self {
        let mut repeats = vec![Repeat::ONCE];
        repeats.extend(views.iter().map(|&view| Repeat {
            view,
            ..Repeat::ONCE
        }));
        Chained {
            chain,
            run: ChainRun::default(),
            room: ChainRoom {
                repeats: repeats.len(),
                runs: links.iter().map(|link| link.kernels.len()).sum(),
                views: views.len(),
            },
            repeats,
            links,
            views: views.to_vec(),
            params: ("", Vec::new()),
            asked: Vec::new(),
            new: 0,
            before: 0,
            given: Vec::new(),
            textures: Vec::new(),
            idle: false,
            waits: false,
            declared: Status::Ok,
            status: Status::Ok,
            answers: 0,
        }
    }

    /// [`SMALL`] over the views 1 and 2.
    pub fn small() -> Self {
        Chained {
            params: (PARAMS, vec![0; 3 * 256]),
            asked: vec![(LIST, 0), (POOL, 1), (POOL, 2), (OUT, 1)],
            ..Chained::new(SMALL, SMALL_LINKS, &[1, 2])
        }
    }
}

impl Kind for Chained {
    const NAME: &'static str = "chained";
    const KEYS: Option<u8> = Some(RANGE);

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        self.run.reserve(&self.chain, &self.room, 64)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        if before == Pass::Gbuffer {
            self.chain.passes()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Pass::Gbuffer {
            return;
        }
        if self.idle {
            self.run.idle();
            return;
        }
        let args = ChainArgs {
            repeats: &self.repeats,
            links: self.links,
            views: &self.views,
            rows: [1; 4],
            given: &self.given,
            textures: &self.textures,
        };
        self.declared = self.run.setup(&self.chain, setup, &args);
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let answers = &mut self.answers;
        self.run
            .answers(&self.chain, frame.device, |_, _, _| *answers += 1);
        if !run.has(self.run.pass()) {
            return Status::Ok;
        }
        let bits = |ask: &dyn Fn(&str, u16) -> bool| {
            let asked = self.asked.iter().enumerate();
            asked.fold(0, |bits, (at, &(name, view))| {
                bits | u32::from(ask(name, view)) << at
            })
        };
        self.new = bits(&|name, view| self.run.is_new(frame.graph, name, view));
        self.before = bits(&|name, view| self.run.has_before(frame.graph, name, view));
        let (name, bytes) = &self.params;
        if !name.is_empty() {
            let status = self.run.write(&self.chain, frame, name, 0, bytes);
            if status != Status::Ok {
                return status;
            }
        }
        self.status = if self.waits {
            self.run.prepare(&self.chain, run, frame)
        } else {
            self.run.execute(&self.chain, run, frame)
        };
        self.status
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        self.chain.module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        self.chain.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        self.chain
            .label_of(key)
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        self.chain.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.run.describe_compute(&self.chain, key, shader, make)
    }

    fn pipeline_describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&keys::unmade(shader))
    }
}
