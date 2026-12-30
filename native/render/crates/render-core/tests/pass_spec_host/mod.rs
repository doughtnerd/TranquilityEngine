//! The kinds of the `PassSpec` runner's tests (task D8a; `render_core::graph::spec`): kinds no engine file knows,
//! registered the way the engine's are (`kinds![Mine; BuiltIn]`, drawn by `frame::execute_frame_with`), each of whose
//! passes is a spec and nothing else. One spec of each shape the runner serves:
//!
//! - [`FILL`]: a compute pass with storage buffers. Two entry points of one module, one sized by a count; a uniform
//!   block the kind uploads, a part of it a repetition (a dynamic offset); buffers sized by the frame's rows; a
//!   readback of what was uploaded.
//! - [`SPREAD`]: an indirect dispatch whose sizes [`FILL`] wrote, a record a repetition; a history buffer read (the
//!   frame before's) beside its write.
//! - [`SHOW`]: a full-screen pass after the geometry pass, which reads what the kernels wrote and the depth (with a
//!   sampler) and draws into a texture of its own, a rectangle a repetition.
//! - [`PER_VIEW`]: a kernel whose buffer is the repetition's graph view's own instance where that view has one.
//! - [`GIVEN`]: a kernel over a buffer the graph does not hold.

#![allow(dead_code)]

use render_core::gpu::Label;
use render_core::graph::spec::{
    Args, Bind, Binding, Create, Dispatch, Given, GivenTexture, Made, PassSpec, Readback, Repeat, Source,
    SpecRun, Step, Target,
};
use render_core::graph::{names, BufferDecl, BufferRange, GraphState, Size, TextureDecl};
use render_core::passes::kinds::{Kind, Run, Setup};
use render_core::passes::CoreFrame;
use render_core::pipeline::keys::{self, Pass};
use render_core::{Capacities, FrameContext, Status};
use render_device::{
    buffer_usage, BufferDesc, BufferId, ColorLoad, ComputePipelineDesc, Device, FilterMode,
    RenderPipelineDesc, ShaderId, TextureFormat, TextureSampleType, TextureViewDimension,
};

/// The kinds' range of pipeline keys: past the pilot's (`kinds_host`).
pub const RANGE: u8 = keys::FIRST_FREE_ID + 8;
/// [`Others`]' range, and [`Single`]'s.
pub const OTHERS_RANGE: u8 = RANGE + 1;
pub const SINGLE_RANGE: u8 = RANGE + 2;
/// The repetitions a test asks for at most.
pub const VIEWS_MOST: usize = 4;

pub const PARAMS: &str = "spec.params";
pub const ITEMS: &str = "spec.items";
pub const SIZES: &str = "spec.sizes";
pub const OUT: &str = "spec.out";
pub const PICTURE: &str = "spec.picture";
/// A repetition's part of the uniform block: WebGPU's least offset between two (256), of which 32 bytes are bound.
pub const PARAMS_STRIDE: u64 = 256;
pub const PARAMS_BYTES: u64 = 32;
pub const ITEM_BYTES: u64 = 16;
pub const OUT_BYTES: u64 = 64;

pub const FILL_LABEL: &str = "specFill/kernel/items";
pub const SPREAD_LABEL: &str = "specSpread/kernel/out";
pub const SHOW_LABEL: &str = "specShow/draw/picture";
/// The timing name [`FILL`]'s device pass is tagged with.
pub const FILL_TIMING: u32 = 200;

const FILL_WGSL: &str = "struct Params {
    frame: u32,
    view: u32,
    items: u32,
    pad: u32,
    more: vec4u,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> items: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> sizes: array<u32>;

@compute @workgroup_size(1)
fn clear() {
    let at = params.view * 3u;
    sizes[at] = (params.items + 63u) / 64u;
    sizes[at + 1u] = 1u;
    sizes[at + 2u] = 1u;
}

@compute @workgroup_size(64)
fn fill(@builtin(global_invocation_id) id: vec3u) {
    if (id.x < params.items) {
        items[id.x] = vec4u(id.x, params.frame, params.view, 1u);
    }
}
";

/// A compute pass with storage buffers (the module's notes).
pub static FILL: PassSpec<'static> = PassSpec {
    timing: FILL_TIMING,
    creates: &[
        Create {
            name: PARAMS,
            made: Made::Rows {
                each: BufferDecl::new(PARAMS_STRIDE),
                rows: 0,
            },
        },
        Create {
            name: ITEMS,
            made: Made::Rows {
                each: BufferDecl::new(ITEM_BYTES),
                rows: 1,
            },
        },
        Create {
            name: SIZES,
            made: Made::Rows {
                each: BufferDecl::new(12),
                rows: 0,
            },
        },
    ],
    uploads: &[PARAMS],
    bindings: &[
        Binding::new(0, Source::Graph(PARAMS), Bind::Uniform).each(PARAMS_BYTES, PARAMS_STRIDE),
        Binding::new(1, Source::Graph(ITEMS), Bind::StorageWrite),
        Binding::new(2, Source::Graph(SIZES), Bind::StorageWrite),
    ],
    steps: &[
        Step {
            entry: "clear",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        },
        Step {
            entry: "fill",
            dispatch: Dispatch::Count {
                counter: 0,
                per_group: 64,
            },
        },
    ],
    readbacks: &[
        Readback {
            name: PARAMS,
            range: BufferRange::new(0, 16),
            in_flight: 2,
        },
        Readback {
            name: SIZES,
            range: BufferRange::new(0, 12),
            in_flight: 1,
        },
    ],
    module: FILL_WGSL,
    ..PassSpec::compute("specFill", FILL_LABEL, RANGE)
};

const SPREAD_WGSL: &str = "@group(0) @binding(0) var<storage, read> items: array<vec4u>;
@group(0) @binding(1) var<storage, read_write> out: array<u32>;
@group(0) @binding(2) var<storage, read> before: array<u32>;

@compute @workgroup_size(64)
fn spread(@builtin(global_invocation_id) id: vec3u) {
    if (id.x < arrayLength(&out) && id.x < arrayLength(&items)) {
        out[id.x] = items[id.x].x + before[id.x];
    }
}
";

/// An indirect dispatch whose sizes another pass wrote (the module's notes).
pub static SPREAD: PassSpec<'static> = PassSpec {
    first_key: 8,
    creates: &[Create {
        name: OUT,
        made: Made::Buffer(BufferDecl::new(OUT_BYTES).history()),
    }],
    bindings: &[
        Binding::new(0, Source::Graph(ITEMS), Bind::StorageRead),
        Binding::new(1, Source::Graph(OUT), Bind::StorageWrite),
        Binding::new(2, Source::Graph(OUT), Bind::StorageRead),
    ],
    steps: &[Step {
        entry: "spread",
        dispatch: Dispatch::Indirect {
            source: Source::Graph(SIZES),
            offset: 0,
            stride: 12,
        },
    }],
    module: SPREAD_WGSL,
    ..PassSpec::compute("specSpread", SPREAD_LABEL, RANGE)
};

const SHOW_WGSL: &str = "@group(0) @binding(0) var<storage, read> out: array<u32>;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var nearest: sampler;

@fragment
fn fs_show(in: FullscreenOut) -> @location(0) vec4f {
    let z = textureSampleLevel(depth, nearest, in.uv, 0);
    let cell = u32(in.uv.x * 16.0) % 16u;
    return vec4f(f32(out[cell] & 255u) / 255.0, z, in.uv.y, 1.0);
}
";

pub const PICTURE_SIZE: [u32; 2] = [64, 32];

/// A full-screen pass that reads what the kernels wrote (the module's notes).
pub static SHOW: PassSpec<'static> = PassSpec {
    first_key: 16,
    creates: &[Create {
        name: PICTURE,
        made: Made::Texture(
            TextureDecl::new(
                TextureFormat::Rgba8Unorm,
                Size::Fixed {
                    width: PICTURE_SIZE[0],
                    height: PICTURE_SIZE[1],
                },
            )
            .persistent(),
        ),
    }],
    bindings: &[
        Binding::new(0, Source::Graph(OUT), Bind::StorageRead),
        Binding::new(
            1,
            Source::GraphOfView(names::DEPTH),
            Bind::Texture {
                sample: TextureSampleType::Depth,
                dimension: TextureViewDimension::D2,
            },
        ),
        Binding::sampler(2, FilterMode::Nearest, None),
    ],
    targets: &[Target {
        name: PICTURE,
        format: TextureFormat::Rgba8Unorm,
        load: ColorLoad::Clear([0.0, 0.0, 0.0, 1.0]),
        store: true,
        blend: None,
    }],
    steps: &[Step {
        entry: "fs_show",
        dispatch: Dispatch::Draw,
    }],
    module: SHOW_WGSL,
    ..PassSpec::fullscreen("specShow", SHOW_LABEL, RANGE)
};

/// One answer the kind took: which readback, the frame it was asked in, the frame it was taken in, its first bytes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Answer {
    pub index: usize,
    pub asked: u32,
    pub taken: u32,
    pub bytes: [u8; 16],
    pub len: usize,
}

/// The kind of [`FILL`], [`SPREAD`] and [`SHOW`]: the first two before the geometry pass, the third after it.
#[derive(Debug)]
pub struct Kernels {
    pub fill: SpecRun,
    pub spread: SpecRun,
    pub show: SpecRun,
    /// The repetitions it asks for, and each one's item count (repetition `n` has `items + n`).
    pub views: usize,
    pub items: u32,
    /// The answers taken, oldest first (the last 32).
    pub answers: [Answer; 32],
    pub answered: usize,
    /// The frames each spec's work ran in.
    pub fill_ran: u32,
    pub spread_ran: u32,
    pub show_ran: u32,
}

impl Default for Kernels {
    fn default() -> Self {
        Kernels {
            fill: SpecRun::default(),
            spread: SpecRun::default(),
            show: SpecRun::default(),
            views: 1,
            items: 100,
            answers: [Answer::default(); 32],
            answered: 0,
            fill_ran: 0,
            spread_ran: 0,
            show_ran: 0,
        }
    }
}

impl Kernels {
    fn repeats(&self) -> ([Repeat; VIEWS_MOST], usize) {
        let mut repeats = [Repeat::ONCE; VIEWS_MOST];
        let views = self.views.min(VIEWS_MOST);
        for (at, repeat) in repeats[..views].iter_mut().enumerate() {
            repeat.counts[0] = self.items + at as u32;
            repeat.rect = [16 * at as u32, 0, 16, PICTURE_SIZE[1]];
        }
        (repeats, views)
    }

    /// A repetition's uniform block: the frame, the repetition, its items.
    pub fn params(frame: u32, view: u32, items: u32) -> [u8; PARAMS_BYTES as usize] {
        let mut bytes = [0; PARAMS_BYTES as usize];
        bytes[..4].copy_from_slice(&frame.to_le_bytes());
        bytes[4..8].copy_from_slice(&view.to_le_bytes());
        bytes[8..12].copy_from_slice(&items.to_le_bytes());
        bytes
    }
}

impl Kind for Kernels {
    const NAME: &'static str = "specs";
    const KEYS: Option<u8> = Some(RANGE);

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        self.fill.reserve(&FILL, VIEWS_MOST, 16)
            && self.spread.reserve(&SPREAD, VIEWS_MOST, 0)
            && self.show.reserve(&SHOW, VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        match before {
            Pass::Gbuffer => FILL.passes() + SPREAD.passes(),
            Pass::Colour => SHOW.passes(),
            _ => 0,
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        let (repeats, views) = self.repeats();
        let args = Args {
            repeats: &repeats[..views],
            rows: [views as u64, u64::from(self.items) + views as u64, 0, 0],
            given: &[],
            first: 0,
        };
        match before {
            Pass::Gbuffer => {
                self.fill.setup(&FILL, setup, &args);
                self.spread.setup(&SPREAD, setup, &args);
            }
            Pass::Colour => {
                self.show.setup(&SHOW, setup, &args);
            }
            _ => {}
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let now = frame.frame.settings.frame;
        if run.first {
            let Kernels {
                fill,
                answers,
                answered,
                ..
            } = self;
            fill.answers(&FILL, frame.device, |index, asked, bytes| {
                let mut answer = Answer {
                    index,
                    asked,
                    taken: now,
                    bytes: [0; 16],
                    len: bytes.len(),
                };
                let kept = bytes.len().min(16);
                answer.bytes[..kept].copy_from_slice(&bytes[..kept]);
                answers[*answered % 32] = answer;
                *answered += 1;
            });
        }
        if self.fill.uploads_in(run) {
            for view in 0..self.views.min(VIEWS_MOST) as u32 {
                let params = Kernels::params(now, view, self.items + view);
                let offset = u64::from(view) * PARAMS_STRIDE;
                let status = self.fill.write(frame, PARAMS, offset, &params);
                if status != Status::Ok {
                    return status;
                }
            }
        }
        let mut status = Status::Ok;
        for (spec, run_of, ran) in [
            (&FILL, &mut self.fill, &mut self.fill_ran),
            (&SPREAD, &mut self.spread, &mut self.spread_ran),
            (&SHOW, &mut self.show, &mut self.show_ran),
        ] {
            let before = run_of.stats().ran;
            let this = run_of.execute(spec, run, frame);
            *ran += run_of.stats().ran - before;
            if status == Status::Ok {
                status = this;
            }
        }
        status
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        [&FILL, &SPREAD, &SHOW]
            .iter()
            .find_map(|spec| spec.module_key(key))
            .unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        [&FILL, &SPREAD, &SHOW]
            .iter()
            .any(|spec| spec.module_text(key, text))
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        [&FILL, &SPREAD, &SHOW]
            .iter()
            .find_map(|spec| spec.label(key))
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        FILL.is_compute(key) || SPREAD.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if FILL.step_of(key).is_some() {
            self.fill.describe_compute(&FILL, key, shader, make)
        } else {
            self.spread.describe_compute(&SPREAD, key, shader, make)
        }
    }

    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        self.show.describe(&SHOW, key, shader, make)
    }
}

// --- A buffer of the repetition's graph view, and a buffer the graph does not hold ----------------------------------

pub const PER_VIEW_BUFFER: &str = "spec.perView";
pub const PER_VIEW_LABEL: &str = "specPerView/kernel/views";
pub const GIVEN_LABEL: &str = "specGiven/kernel/host";
/// The graph view that has its own instance of [`PER_VIEW_BUFFER`].
pub const OWN_VIEW: u16 = 1;

const ONE_BUFFER_WGSL: &str = "@group(0) @binding(0) var<storage, read_write> data: array<u32>;

@compute @workgroup_size(64)
fn touch(@builtin(global_invocation_id) id: vec3u) {
    if (id.x < arrayLength(&data)) {
        data[id.x] = data[id.x] + 1u;
    }
}
";

/// A kernel over the repetition's graph view's instance of a buffer, the frame's where the view has none.
pub static PER_VIEW: PassSpec<'static> = PassSpec {
    first_key: 24,
    bindings: &[Binding::new(
        0,
        Source::GraphOfView(PER_VIEW_BUFFER),
        Bind::StorageReadWrite,
    )],
    steps: &[Step {
        entry: "touch",
        dispatch: Dispatch::Size { divisor: [8, 8] },
    }],
    module: ONE_BUFFER_WGSL,
    ..PassSpec::compute("specPerView", PER_VIEW_LABEL, OTHERS_RANGE)
};

/// A kernel over a buffer the kind gives.
pub static GIVEN: PassSpec<'static> = PassSpec {
    first_key: 32,
    bindings: &[Binding::new(0, Source::Given(1), Bind::StorageReadWrite)],
    steps: &[Step {
        entry: "touch",
        dispatch: Dispatch::Fixed([2, 1, 1]),
    }],
    module: ONE_BUFFER_WGSL,
    ..PassSpec::compute("specGiven", GIVEN_LABEL, OTHERS_RANGE)
};

/// The kind of [`PER_VIEW`] and [`GIVEN`], before the geometry pass. It makes the frame's instance of
/// [`PER_VIEW_BUFFER`] and view [`OWN_VIEW`]'s (persistent, so the kernel reads what an earlier frame wrote), and a
/// buffer of its own on the device for [`GIVEN`].
#[derive(Debug, Default)]
pub struct Others {
    pub per_view: SpecRun,
    pub given: SpecRun,
    /// The graph view of each repetition of [`PER_VIEW`].
    pub views: [u16; 3],
    /// The buffer it gives, made on the device of this epoch in its first `execute` there.
    pub own: BufferId,
    pub own_epoch: u32,
}

impl Kind for Others {
    const NAME: &'static str = "specOthers";
    const KEYS: Option<u8> = Some(OTHERS_RANGE);

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        self.per_view.reserve(&PER_VIEW, 3, 0) && self.given.reserve(&GIVEN, 1, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        match before {
            Pass::Gbuffer => 2 + PER_VIEW.passes() + GIVEN.passes(),
            _ => 0,
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Pass::Gbuffer {
            return;
        }
        let decl = BufferDecl::new(256).persistent();
        setup
            .graph
            .add_pass("specOwnFrame")
            .create_buffer(PER_VIEW_BUFFER, decl)
            .upload(PER_VIEW_BUFFER);
        setup
            .graph
            .add_pass("specOwnView")
            .view(OWN_VIEW)
            .create_buffer(PER_VIEW_BUFFER, decl)
            .upload(PER_VIEW_BUFFER);
        let mut repeats = [Repeat::ONCE; 3];
        for (repeat, view) in repeats.iter_mut().zip(self.views) {
            repeat.view = view;
            repeat.size = [64, 16];
        }
        self.per_view.setup(
            &PER_VIEW,
            setup,
            &Args {
                repeats: &repeats,
                rows: [0; 4],
                given: &[],
                first: 0,
            },
        );
        let given = [
            Given::default(),
            Given {
                buffer: self.own,
                generation: self.own_epoch,
                size: 512,
            },
        ];
        self.given.setup(
            &GIVEN,
            setup,
            &Args {
                given: &given,
                ..Args::ONCE
            },
        );
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if self.own_epoch != frame.device.epoch() {
            let made = frame.device.buffer_create(&BufferDesc {
                label: "specGiven/buffer/host",
                size: 512,
                usage: buffer_usage::STORAGE | buffer_usage::COPY_DST,
            });
            let Ok(buffer) = made else {
                return Status::Device;
            };
            self.own = buffer;
            self.own_epoch = frame.device.epoch();
        }
        let first = self.per_view.execute(&PER_VIEW, run, frame);
        let second = self.given.execute(&GIVEN, run, frame);
        if first != Status::Ok {
            first
        } else {
            second
        }
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        PER_VIEW
            .module_key(key)
            .or(GIVEN.module_key(key))
            .unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        PER_VIEW.module_text(key, text) || GIVEN.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        PER_VIEW
            .label(key)
            .or(GIVEN.label(key))
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        PER_VIEW.is_compute(key) || GIVEN.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if PER_VIEW.step_of(key).is_some() {
            self.per_view.describe_compute(&PER_VIEW, key, shader, make)
        } else {
            self.given.describe_compute(&GIVEN, key, shader, make)
        }
    }
}

// --- One spec, whatever it is -----------------------------------------------------------------------------------------

/// A kind of one spec (of [`SINGLE_RANGE`]), declared before `before`'s passes with the repetitions it is given: what
/// a test of one shape or one refusal registers.
#[derive(Debug)]
pub struct Single {
    pub spec: &'static PassSpec<'static>,
    pub run: SpecRun,
    pub repeats: [Repeat; VIEWS_MOST],
    pub count: usize,
    pub rows: [u64; 4],
    pub before: Pass,
    /// The buffer of the spec's `Source::Given(0)`; the default (null) for a spec that is given none.
    pub given: Given,
    /// The number its first repetition has (`Args::first`).
    pub first: u32,
    /// The texture of its `Source::Given(0)` texture binding; the default (null) for a spec that is given none.
    pub texture: GivenTexture,
    /// What the run's last `setup` and `execute` answered.
    pub declared: Status,
    pub status: Status,
}

impl Single {
    pub fn new(spec: &'static PassSpec<'static>, before: Pass) -> Single {
        Single {
            spec,
            run: SpecRun::default(),
            repeats: [Repeat::ONCE; VIEWS_MOST],
            count: 1,
            rows: [1; 4],
            before,
            given: Given::default(),
            first: 0,
            texture: GivenTexture::default(),
            declared: Status::Ok,
            status: Status::Ok,
        }
    }
}

impl Kind for Single {
    const NAME: &'static str = "specSingle";
    const KEYS: Option<u8> = Some(SINGLE_RANGE);

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        self.run.reserve(self.spec, VIEWS_MOST, 64)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        if before == self.before {
            self.spec.passes()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before == self.before {
            let args = Args {
                repeats: &self.repeats[..self.count.min(VIEWS_MOST)],
                rows: self.rows,
                given: &[self.given],
                first: self.first,
            };
            self.declared = self.run.setup_given(self.spec, setup, &args, &[self.texture]);
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.status = self.run.execute(self.spec, run, frame);
        Status::Ok
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        self.spec.module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        self.spec.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        self.spec
            .label(key)
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        self.spec.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.run.describe_compute(self.spec, key, shader, make)
    }

    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        self.run.describe(self.spec, key, shader, make)
    }
}
