//! The runner of a [`PassSpec`] (task D8a): what a kind keeps for each of its specs and calls from its own `reserve`,
//! `setup`, `execute` and `pipeline_*` methods.
//!
//! ```text
//! reserve   SpecRun::reserve(&SPEC, views, answer_bytes)      the only place it allocates
//! setup     SpecRun::setup(&SPEC, setup, &Args { .. })        declares the graph passes, asks for the keys
//!           SpecRun::setup_given(.., &[GivenTexture { .. }])  the same, with textures the graph does not own
//! execute   SpecRun::answers(&SPEC, device, |index, frame, bytes| ..)   the readbacks answered since
//!           SpecRun::write(frame, name, offset, bytes)        the uploads
//!           SpecRun::execute(&SPEC, run, frame)               the work, then the readbacks
//! ```
//!
//! **Device objects.** The layout (and the samplers) are made on the first `execute` on a device, so a spec's keys
//! are asked for from the frame after (`Pipelines::request_on`, with the device's epoch: a key of the device before
//! is never described on a new one). Bind groups come from the GPU context's cache, one a repetition at most.
//!
//! **All or nothing.** The work runs only when every step's pipeline is ready and every binding has its resource;
//! otherwise nothing is recorded, nothing is read back, and [`SpecRun::ran`] answers false, so a kind never draws
//! from a buffer half of its kernel wrote. A graph buffer bound with a stride that is too small for the frame's
//! repetitions refuses the work the same way, by name ([`SpecRun::refusal`]) and counted ([`Stats::buffers_short`]).
//!
//! **Memory.** A frame allocates nothing: the repetitions, the commands, the dynamic offsets and the bytes of an
//! answer live in what [`SpecRun::reserve`] made room for. Repetitions past that room are left out and counted.

use alloc::vec::Vec;

use render_abi::Status;
use render_device::{
    shader_stage, AddressMode, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, BufferId, ColorTarget, ComputeCommand,
    ComputePassDesc, ComputePipelineDesc, ComputePipelineId, CullMode, Device, DeviceError,
    EncoderId, FilterMode, FrontFace, PassCommand, PipelineId, ReadbackId, ReadbackState,
    RenderPassDesc, RenderPipelineDesc, SamplerBinding, SamplerDesc, SamplerId, ShaderId,
    TextureFormat, TextureViewId, Topology, DISPATCH_GROUPS_MOST,
};

use super::{
    Bind, Binding, Dispatch, Made, PassSpec, Refusal, Source, Target, Work, BINDINGS_MOST,
    COUNTERS, GIVEN_MOST, IN_FLIGHT_MOST, READBACKS_MOST, ROWS, STEPS_MOST, TARGETS_MOST,
};
use crate::gpu::{BindEntry, GpuContext, Label};
use crate::graph::{
    self, Access, BufferDecl, GraphState, PassBuilder, PassId, PassTargets, PassWork, Subresource,
    MAX_VIEWS,
};
use crate::passes::kinds::{Run, Setup};
use crate::passes::{self, CoreFrame};
use crate::pipeline::{keys, NO_SLOT};

/// A buffer a kind gives a spec ([`Source::Given`]): its id, and a number that steps whenever the id names another
/// buffer (the bind-group cache's generation; a pooled buffer's is `PooledBuffer::generation`), and the bytes it
/// holds, by which the run checks what the spec binds of it as it checks a graph buffer ([`Refusal::Short`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Given {
    pub buffer: BufferId,
    pub generation: u32,
    /// The buffer's bytes.
    pub size: u64,
}

/// A texture a kind gives a spec to sample ([`Source::Given`] of a [`Bind::Texture`]; [`SpecRun::setup_given`]): a
/// view of the binding's dimension, and a number that steps whenever the id names another view. The kind keeps the
/// texture alive, and written before the pass if it writes it; the null view is one not there yet, for which the work
/// waits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GivenTexture {
    pub view: TextureViewId,
    pub generation: u32,
}

/// One repetition of a spec's steps in a frame: a view, usually (R112). Repetition `n` binds its bindings' bytes from
/// `n * stride` and reads its indirect counts at `n * stride`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Repeat {
    /// The graph view whose instances its [`Source::GraphOfView`] bindings use; 0: the frame's.
    pub view: u16,
    /// What its [`Dispatch::Count`] steps are sized by.
    pub counts: [u32; COUNTERS],
    /// What its [`Dispatch::Size`] steps are sized by, in texels.
    pub size: [u32; 2],
    /// A full-screen spec's rectangle of the target in pixels (x, y, width, height): the viewport and the scissor.
    /// No width or height: the whole target.
    pub rect: [u32; 4],
}

impl Repeat {
    /// The frame's instances, no count, no size, the whole target.
    pub const ONCE: Repeat = Repeat {
        view: 0,
        counts: [0; COUNTERS],
        size: [0; 2],
        rect: [0; 4],
    };
}

/// What a kind tells a spec's run each frame.
#[derive(Clone, Copy, Debug)]
pub struct Args<'a> {
    /// The repetitions, in order. None: the spec declares its passes and runs nothing.
    pub repeats: &'a [Repeat],
    /// The row counts its [`Made::Rows`] buffers are sized by.
    pub rows: [u64; ROWS],
    /// The buffers of its [`Source::Given`] bindings, by index.
    pub given: &'a [Given],
}

impl Args<'static> {
    /// One repetition of the frame's instances, nothing given.
    pub const ONCE: Args<'static> = Args {
        repeats: &[Repeat::ONCE],
        rows: [0; ROWS],
        given: &[],
    };
}

/// What a run counted since it was made.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    /// Frames its work was recorded in.
    pub ran: u32,
    /// Frames its work was left out: a pipeline not ready, a resource not there, its device objects just made.
    pub waited: u32,
    /// Steps left out for a size past the device's limit (`DISPATCH_GROUPS_MOST` workgroups an axis).
    pub steps_refused: u32,
    /// Repetitions left out: more than [`SpecRun::reserve`] made room for, or of a view the graph has not.
    pub repeats_dropped: u32,
    /// Frames its work was refused for a graph buffer bound with a stride that holds fewer bytes than the frame's
    /// repetitions read ([`Refusal::Short`]): nothing of the work ran.
    pub buffers_short: u32,
    /// Readbacks asked of the device, and those it refused (every slot of its ring in use).
    pub readbacks_asked: u32,
    pub readbacks_refused: u32,
    /// Answers handed over, and those dropped for being larger than the room [`SpecRun::reserve`] made.
    pub answers: u32,
    pub answers_dropped: u32,
}

/// A spec's run: see the module's notes. A kind holds one for each spec it has.
#[derive(Debug)]
pub struct SpecRun {
    /// The epoch of the device the layout and the samplers are of; 0: none made yet.
    epoch: u32,
    layout: BindGroupLayoutId,
    samplers: [SamplerId; BINDINGS_MOST],
    /// The manager's slot of each step's key this frame.
    slots: [u32; STEPS_MOST],
    upload: PassId,
    work: PassId,
    read: PassId,
    valid: bool,
    ran: bool,
    repeats: Vec<Repeat>,
    given: [Given; GIVEN_MOST],
    textures: [GivenTexture; GIVEN_MOST],
    commands: Vec<ComputeCommand>,
    draws: Vec<PassCommand>,
    offsets: Vec<u32>,
    answer: Vec<u8>,
    in_flight: [[ReadbackId; IN_FLIGHT_MOST]; READBACKS_MOST],
    stats: Stats,
    refusal: Option<Refusal>,
}

impl Default for SpecRun {
    fn default() -> Self {
        SpecRun {
            epoch: 0,
            layout: BindGroupLayoutId::NULL,
            samplers: [SamplerId::NULL; BINDINGS_MOST],
            slots: [NO_SLOT; STEPS_MOST],
            upload: PassId::NONE,
            work: PassId::NONE,
            read: PassId::NONE,
            valid: false,
            ran: false,
            repeats: Vec::new(),
            given: [Given::default(); GIVEN_MOST],
            textures: [GivenTexture::default(); GIVEN_MOST],
            commands: Vec::new(),
            draws: Vec::new(),
            offsets: Vec::new(),
            answer: Vec::new(),
            in_flight: [[ReadbackId::NULL; IN_FLIGHT_MOST]; READBACKS_MOST],
            stats: Stats::default(),
            refusal: None,
        }
    }
}

/// The graph access of a binding; none for a sampler.
fn access_of(bind: Bind) -> Option<Access> {
    Some(match bind {
        Bind::Uniform => Access::Uniform,
        Bind::StorageRead => Access::StorageRead,
        Bind::StorageWrite | Bind::StorageTexture { .. } => Access::StorageWrite,
        Bind::StorageReadWrite => Access::StorageReadWrite,
        Bind::Texture { .. } => Access::Sampled,
        Bind::Sampler { .. } => return None,
    })
}

/// The part of its resource a binding uses: a texture's ([`Binding::part`]) seen as the binding's dimension, so that a
/// texture of another shape is refused by the graph, by name; the whole of a buffer.
fn part_of(binding: &Binding) -> Subresource {
    match binding.bind {
        Bind::Texture { dimension, .. } | Bind::StorageTexture { dimension, .. } => Subresource {
            dimension: Some(dimension),
            ..binding.part
        },
        _ => Subresource::WHOLE,
    }
}

/// The view whose instance of `name` a repetition of view `view` uses: its own where it has one, else the frame's.
fn view_of(graph: &GraphState, name: &str, view: u16) -> u16 {
    if view != 0 && graph.created_in(name, view) {
        view
    } else {
        0
    }
}

/// Declares `access` of `part` of `source` in `pass`: the frame's instance, or each repetition's view's once.
fn declare(
    pass: &mut PassBuilder<'_>,
    repeats: &[Repeat],
    source: Source,
    access: Access,
    part: Subresource,
) {
    match source {
        Source::Graph(name) => {
            pass.access_at(name, access, part);
        }
        Source::GraphOfView(name) => {
            for (at, repeat) in repeats.iter().enumerate() {
                let view = view_of(pass.graph, name, repeat.view);
                let before = repeats[..at]
                    .iter()
                    .any(|other| view_of(pass.graph, name, other.view) == view);
                if !before {
                    pass.access_view(name, view, access, part);
                }
            }
        }
        Source::Given(_) => {}
    }
}

/// Declares what `spec` makes, in `pass`.
fn create(spec: &PassSpec<'_>, pass: &mut PassBuilder<'_>, args: &Args<'_>) {
    for made in spec.creates {
        match made.made {
            Made::Buffer(decl) => pass.create_buffer(made.name, decl),
            Made::Rows { each, rows } => {
                let count = args.rows[usize::from(rows).min(ROWS - 1)].max(1);
                pass.create_buffer(
                    made.name,
                    BufferDecl {
                        size: each.size.saturating_mul(count),
                        ..each
                    },
                )
            }
            Made::Texture(decl) => pass.create(made.name, decl),
        };
    }
}

/// The buffer a repetition's use of `source` as `access` names, and its generation: the repetition's view's instance
/// where the pass uses one, else the frame's (what `declare` declared, whichever pass made the instances).
fn buffer_of(
    targets: &PassTargets<'_>,
    repeat: &Repeat,
    given: &[Given; GIVEN_MOST],
    source: Source,
    access: Access,
) -> Option<(BufferId, u32)> {
    let (name, view) = match source {
        Source::Given(at) => {
            let given = given.get(usize::from(at))?;
            return (!given.buffer.is_null()).then_some((given.buffer, given.generation));
        }
        Source::Graph(name) => (name, 0),
        Source::GraphOfView(name) => (name, repeat.view),
    };
    let of = |view: u16| {
        targets
            .buffers
            .iter()
            .find(|used| used.name == name && used.access == access && used.view == view)
    };
    of(view)
        .or_else(|| of(0))
        .map(|used| (used.buffer.id, used.buffer.generation))
}

/// The dynamic offsets a spec's bind group takes.
fn dynamic_count(spec: &PassSpec<'_>) -> usize {
    spec.bindings.iter().filter(|b| b.stride != 0).count()
}

/// What a frame's commands are built from: the parts of a run a repetition's bind group needs.
struct Bound<'a> {
    layout: BindGroupLayoutId,
    samplers: &'a [SamplerId; BINDINGS_MOST],
    given: &'a [Given; GIVEN_MOST],
    textures: &'a [GivenTexture; GIVEN_MOST],
}

impl Bound<'_> {
    /// The bind group of one repetition (the cache's, when an earlier repetition or frame made the same), or the
    /// null group for a spec with no binding. `None` when a binding's resource is not there; `Err` for the device's
    /// refusal.
    fn group<D: Device>(
        &self,
        spec: &PassSpec<'_>,
        targets: &PassTargets<'_>,
        repeat: &Repeat,
        gpu: &mut GpuContext,
        device: &mut D,
    ) -> Result<Option<BindGroupId>, DeviceError> {
        if spec.bindings.is_empty() {
            return Ok(Some(BindGroupId::NULL));
        }
        let mut entries = [BindEntry::default(); BINDINGS_MOST];
        for (at, binding) in spec.bindings.iter().enumerate() {
            let Some(entry) = self.entry(at, binding, targets, repeat) else {
                return Ok(None);
            };
            entries[at] = entry;
        }
        gpu.bind_group(
            device,
            Label::new(spec.name, "group", "bindings"),
            self.layout,
            &entries[..spec.bindings.len()],
        )
        .map(Some)
    }

    fn entry(
        &self,
        at: usize,
        binding: &Binding,
        targets: &PassTargets<'_>,
        repeat: &Repeat,
    ) -> Option<BindEntry> {
        let (resource, generation) = match binding.bind {
            Bind::Sampler { .. } => (BindingResource::Sampler(self.samplers[at]), 0),
            Bind::Texture { .. } | Bind::StorageTexture { .. } => {
                let (name, view) = match binding.source {
                    Source::Graph(name) => (name, 0),
                    Source::GraphOfView(name) => (name, repeat.view),
                    Source::Given(given) => {
                        let given = self.textures.get(usize::from(given))?;
                        return (!given.view.is_null()).then_some(BindEntry {
                            binding: binding.binding,
                            resource: BindingResource::TextureView(given.view),
                            generation: given.generation,
                        });
                    }
                };
                let part = part_of(binding);
                let stored = matches!(binding.bind, Bind::StorageTexture { .. });
                let of = |view: u16| {
                    if stored {
                        // a pass writes no texel through two parts, so its first layer and level name one
                        let mut bound = targets.bound.iter();
                        let bound = bound.find(|bound| {
                            bound.name == name
                                && bound.view == view
                                && bound.sub.base_layer == part.base_layer
                                && bound.sub.base_mip == part.base_mip
                        });
                        bound.map(|bound| bound.texture)
                    } else {
                        let mut reads = targets.reads.iter();
                        let read = reads.find(|read| {
                            read.name == name && read.view == view && read.sub == part
                        });
                        read.map(|read| read.texture)
                    }
                };
                let texture = of(view).or_else(|| of(0))?;
                (
                    BindingResource::TextureView(texture.view),
                    texture.generation,
                )
            }
            bind => {
                let access = access_of(bind)?;
                let (buffer, generation) =
                    buffer_of(targets, repeat, self.given, binding.source, access)?;
                (
                    BindingResource::Buffer {
                        buffer,
                        offset: 0,
                        size: binding.size,
                    },
                    generation,
                )
            }
        };
        Some(BindEntry {
            binding: binding.binding,
            resource,
            generation,
        })
    }
}

/// Pushes repetition `index`'s dynamic offsets and answers where they start; `None` when one does not fit a `u32`
/// or `offsets` has no room.
fn push_offsets(spec: &PassSpec<'_>, index: usize, offsets: &mut Vec<u32>) -> Option<u32> {
    let first = offsets.len();
    if offsets.capacity() - first < dynamic_count(spec) {
        return None;
    }
    for binding in spec.bindings.iter().filter(|b| b.stride != 0) {
        let offset = binding.stride.checked_mul(index as u64)?;
        offsets.push(u32::try_from(offset).ok()?);
    }
    Some(first as u32)
}

/// The first binding whose buffer holds fewer bytes than repetition `index` reads from it, as [`Refusal::Short`];
/// `None` when every one holds them. A binding with a stride reads `index × stride + size` bytes of a graph buffer
/// or of a buffer the kind gives; a binding of a stated size and no stride is checked against a given buffer's bytes
/// too (the graph sizes its own buffers by their declarations). The module's notes of [`super`].
fn short(
    spec: &PassSpec<'_>,
    targets: &PassTargets<'_>,
    repeat: &Repeat,
    given: &[Given; GIVEN_MOST],
    index: usize,
) -> Option<Refusal> {
    for binding in spec.bindings.iter().filter(|b| b.bind.is_buffer()) {
        let held = match binding.source {
            Source::Given(at) => {
                let Some(given) = given.get(usize::from(at)).filter(|g| !g.buffer.is_null())
                else {
                    continue; // not there: the bind group waits for it
                };
                if binding.size == 0 {
                    continue; // the whole buffer
                }
                given.size
            }
            Source::Graph(_) | Source::GraphOfView(_) if binding.stride == 0 => continue,
            Source::Graph(name) | Source::GraphOfView(name) => {
                let view = match binding.source {
                    Source::GraphOfView(_) => repeat.view,
                    _ => 0,
                };
                let Some(access) = access_of(binding.bind) else {
                    continue;
                };
                let of = |view: u16| {
                    targets.buffers.iter().find(|used| {
                        used.name == name && used.access == access && used.view == view
                    })
                };
                let Some(used) = of(view).or_else(|| of(0)) else {
                    continue; // not there: the bind group waits for it
                };
                used.size
            }
        };
        let needed = binding
            .stride
            .checked_mul(index as u64)
            .and_then(|start| start.checked_add(binding.size))
            .unwrap_or(u64::MAX);
        if needed > held {
            return Some(Refusal::Short {
                pass: spec.name,
                binding: binding.binding,
                needed,
                size: held,
            });
        }
    }
    None
}

impl SpecRun {
    /// Makes room for a frame of `spec` with `repeats` repetitions at most (the views a frame can have; one at
    /// least) and answers of `answer_bytes` bytes at most (0 for a spec that reads nothing back). The only place the
    /// run allocates; false when there is no memory.
    pub fn reserve(&mut self, spec: &PassSpec<'_>, repeats: usize, answer_bytes: usize) -> bool {
        fn grow<T>(list: &mut Vec<T>, room: usize) -> bool {
            list.try_reserve_exact(room.saturating_sub(list.len()))
                .is_ok()
        }
        let repeats = repeats.max(1);
        let steps = spec.steps.len();
        grow(&mut self.repeats, repeats)
            && grow(&mut self.commands, repeats * (2 * steps + 1))
            && grow(&mut self.draws, repeats * (2 * steps + 3))
            && grow(&mut self.offsets, repeats * dynamic_count(spec))
            && grow(&mut self.answer, answer_bytes)
    }

    /// Declares `spec`'s graph passes for this frame (its uploads', its work's, its readbacks': the module's notes)
    /// and asks the manager for its steps' keys, once its layout is this device's. Called from the kind's `setup`,
    /// at the place the work runs before. Allocates nothing.
    ///
    /// [`Status::BadArgument`] for a spec that is not valid ([`PassSpec::is_valid`]): it declares nothing, so the
    /// frame is drawn without it and `execute` is never reached. [`Self::refusal`] then says why, by name.
    pub fn setup(&mut self, spec: &PassSpec<'_>, setup: &mut Setup<'_>, args: &Args<'_>) -> Status {
        self.setup_given(spec, setup, args, &[])
    }

    /// [`Self::setup`] of a spec that samples textures the graph does not own: `textures` are those of its
    /// [`Source::Given`] texture bindings this frame, by index (a list of its own, beside [`Args::given`]'s buffers).
    pub fn setup_given(
        &mut self,
        spec: &PassSpec<'_>,
        setup: &mut Setup<'_>,
        args: &Args<'_>,
        textures: &[GivenTexture],
    ) -> Status {
        self.upload = PassId::NONE;
        self.work = PassId::NONE;
        self.read = PassId::NONE;
        self.ran = false;
        self.slots = [NO_SLOT; STEPS_MOST];
        self.refusal = spec.check().err();
        self.valid = self.refusal.is_none();
        if !self.valid {
            return Status::BadArgument;
        }
        self.repeats.clear();
        for repeat in args.repeats {
            if self.repeats.len() == self.repeats.capacity() || repeat.view >= MAX_VIEWS {
                self.stats.repeats_dropped += 1;
                continue;
            }
            self.repeats.push(*repeat);
        }
        self.given = [Given::default(); GIVEN_MOST];
        for (slot, given) in self.given.iter_mut().zip(args.given) {
            *slot = *given;
        }
        self.textures = [GivenTexture::default(); GIVEN_MOST];
        for (slot, given) in self.textures.iter_mut().zip(textures) {
            *slot = *given;
        }

        let graph = &mut *setup.graph;
        let mut created = false;
        if !spec.uploads.is_empty() {
            let mut pass = graph.add_pass(spec.name);
            create(spec, &mut pass, args);
            created = true;
            for name in spec.uploads {
                pass.upload(name);
            }
            self.upload = pass.id();
        }
        {
            let mut pass = graph.add_pass(spec.name);
            pass.work(match spec.work {
                Work::Compute => PassWork::Compute,
                Work::Fullscreen => PassWork::Fullscreen,
            });
            match spec.place {
                super::Place::Here => {}
                super::Place::Phase(phase) => {
                    pass.phase(phase);
                }
                super::Place::Kind(kind) => {
                    pass.kind(kind);
                }
                super::Place::After(name) => {
                    pass.after(name);
                }
            }
            if !created {
                create(spec, &mut pass, args);
            }
            for (at, binding) in spec.bindings.iter().enumerate() {
                let Some(access) = access_of(binding.bind) else {
                    continue;
                };
                // two bindings of one part of a resource used one way are one use of it
                let part = part_of(binding);
                let before = spec.bindings[..at].iter().any(|other| {
                    other.source == binding.source
                        && access_of(other.bind) == Some(access)
                        && part_of(other) == part
                });
                if !before {
                    declare(&mut pass, &self.repeats, binding.source, access, part);
                }
            }
            for (at, step) in spec.steps.iter().enumerate() {
                let Dispatch::Indirect { source, .. } = step.dispatch else {
                    continue;
                };
                let before = spec.steps[..at].iter().any(|other| {
                    matches!(other.dispatch, Dispatch::Indirect { source: earlier, .. } if earlier == source)
                });
                if !before {
                    let whole = Subresource::WHOLE;
                    declare(&mut pass, &self.repeats, source, Access::Indirect, whole);
                }
            }
            for target in spec.targets {
                pass.colour(target.name, target.load, target.store);
            }
            self.work = pass.id();
        }
        if !spec.readbacks.is_empty() {
            let mut pass = graph.add_pass(spec.name);
            pass.work(PassWork::Copy);
            for readback in spec.readbacks {
                pass.readback_at(readback.name, readback.range);
            }
            self.read = pass.id();
        }

        // the keys, described with the layout this run made on this device (`execute` makes it; the frame after asks)
        if self.epoch != 0 && self.epoch == setup.frame.device_epoch {
            for step in 0..spec.steps.len() {
                if let Some(key) = spec.key(step) {
                    self.slots[step] = setup.pipelines.request_on(key, NO_SLOT, self.epoch);
                }
            }
        }
        Status::Ok
    }

    /// The spec declares nothing this frame (the kind left it out): called from the kind's `setup` in place of
    /// [`Self::setup`], so `execute` finds no pass of it and [`Self::ran`] answers false.
    pub fn idle(&mut self) {
        self.upload = PassId::NONE;
        self.work = PassId::NONE;
        self.read = PassId::NONE;
        self.ran = false;
        self.refusal = None;
    }

    /// Asks for the keys of a spec that declares nothing this frame ([`Self::idle`]), ahead of the first frame that
    /// does: true when they were asked for, false when the run has no layout of this device to describe them with
    /// yet. The kind then declares a pass of its own and calls [`Self::attach`] in it, and asks again in the next
    /// `setup`. A key asked for so is one no dispatch waits for: it is started after those that something of the
    /// frame does, within the frame's budget. Allocates nothing.
    pub fn ask_ahead(&mut self, spec: &PassSpec<'_>, setup: &mut Setup<'_>) -> bool {
        if spec.check().is_err() {
            return true; // no key of it is ever asked for
        }
        if self.epoch == 0 || self.epoch != setup.frame.device_epoch {
            return false;
        }
        for step in 0..spec.steps.len() {
            if let Some(key) = spec.key(step) {
                setup.pipelines.request_on(key, NO_SLOT, self.epoch);
            }
        }
        true
    }

    /// Why the spec does not run this frame, by name: refused when declared ([`PassSpec::check`], from `setup` on),
    /// or its work refused in `execute` ([`Refusal::Short`], counted in [`Stats::buffers_short`]). `None` when it
    /// ran, waited (a pipeline or a resource not ready) or was left out.
    pub fn refusal(&self) -> Option<Refusal> {
        self.refusal
    }

    /// The spec's work pass this frame ([`PassId::NONE`] before the first `setup` and for a spec that is not valid).
    pub fn pass(&self) -> PassId {
        self.work
    }

    /// Whether `run` has the spec's upload pass: the `execute` the kind writes its uploads in ([`Self::write`]).
    pub fn uploads_in(&self, run: &Run<'_>) -> bool {
        run.has(self.upload)
    }

    /// Whether the work was recorded this frame: every step of every repetition that had something to do. False
    /// until `execute`, and when a pipeline or a resource was not ready (the module's notes).
    pub fn ran(&self) -> bool {
        self.ran
    }

    /// What the run counted.
    pub fn stats(&self) -> Stats {
        self.stats
    }

    /// Writes `bytes` into the spec's upload `name` at byte `offset` (`Device::buffer_write`): in the buffer before
    /// the work reads it, when called in the kind's `execute` before [`Self::execute`]. Nothing for a name the spec
    /// does not upload, and when the graph culled the uploads (nothing reads them). [`Status::Device`] for the
    /// device's refusal.
    pub fn write<D: Device>(
        &self,
        frame: &mut CoreFrame<'_, D>,
        name: &str,
        offset: u64,
        bytes: &[u8],
    ) -> Status {
        let buffer = frame
            .graph
            .targets(self.upload)
            .and_then(|targets| targets.buffer(name));
        let Some(buffer) = buffer else {
            return Status::Ok;
        };
        match frame.device.buffer_write(buffer.id, offset, bytes) {
            Ok(()) => Status::Ok,
            Err(_) => Status::Device,
        }
    }

    /// Hands `each` every readback of the spec answered since the last call, oldest request first: the readback's
    /// index in [`PassSpec::readbacks`], the frame it was asked in, and its bytes (valid until `each` returns).
    /// Called once a frame from the kind's `execute`; an answer nobody takes within the device's keep frames is
    /// dropped by the device. Allocates nothing.
    pub fn answers<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        device: &mut D,
        mut each: impl FnMut(usize, u32, &[u8]),
    ) {
        if spec.readbacks.is_empty() {
            return;
        }
        let first = spec.channel(0);
        let last = spec.channel(spec.readbacks.len() - 1);
        for _ in 0..READBACKS_MOST * IN_FLIGHT_MOST {
            let Some(answer) = device.readback_next_in(first, last) else {
                break;
            };
            let size = answer.size as usize;
            if size > self.answer.capacity() {
                device.readback_cancel(answer.id);
                self.stats.answers_dropped += 1;
                continue;
            }
            self.answer.clear();
            self.answer.resize(size, 0);
            match device.readback_take(answer.id, &mut self.answer) {
                Ok(taken) => {
                    self.stats.answers += 1;
                    let taken = taken.min(size);
                    each(
                        (answer.channel - first) as usize,
                        answer.frame,
                        &self.answer[..taken],
                    );
                }
                Err(_) => device.readback_cancel(answer.id),
            }
        }
    }

    /// Performs the spec's passes of `run`: the work (one compute pass, or one render pass, with every repetition's
    /// steps), then the readbacks of what it wrote, in one encoder submitted here. Nothing when the graph culled the
    /// work, when a pipeline is not ready or a resource is not there ([`Self::ran`] says which frame ran). On a new
    /// device it makes its layout and runs from the next frame. Allocates nothing on the core's heap.
    ///
    /// `Ok` for a spec that declared nothing this frame ([`Self::idle`], or a spec that is not valid, which
    /// [`Self::setup`] answered for), also in a `run` of the kind's other specs; [`Status::Device`] for the
    /// device's refusal.
    pub fn execute<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> Status {
        let works = run.has(self.work) && frame.graph.targets(self.work).is_some();
        let reads = run.has(self.read) && frame.graph.targets(self.read).is_some();
        if !self.valid || (!works && !(reads && self.ran)) {
            return Status::Ok;
        }
        if self.epoch != frame.device.epoch() {
            // the layout of this device, made now; the keys are asked for from the next `setup`
            self.stats.waited += 1;
            return self.attach(spec, frame.device);
        }
        let mut built = false;
        if works {
            built = match spec.work {
                Work::Compute => self.build_compute(spec, frame),
                Work::Fullscreen => self.build_draws(spec, frame),
            };
            if !built && self.refusal.is_none() {
                self.stats.waited += 1;
            }
        }
        if !built && !(reads && self.ran) {
            return Status::Ok;
        }
        let Ok(encoder) = frame.device.encoder_begin(spec.label) else {
            return Status::Device;
        };
        let mut status = Status::Ok;
        if built {
            status = self.record(spec, frame, encoder);
            if status == Status::Ok {
                self.ran = true;
                self.stats.ran += 1;
            }
        }
        if status == Status::Ok && reads && self.ran {
            status = self.read_back(spec, frame, encoder);
        }
        match frame.device.submit(encoder) {
            Ok(()) => status,
            Err(_) => Status::Device,
        }
    }

    /// Makes the layout and the samplers on `device`, unless they are its already. [`Self::execute`] does so for a
    /// spec whose work runs; a kind calls it for one it asks for ahead ([`Self::ask_ahead`]).
    pub fn attach<D: Device>(&mut self, spec: &PassSpec<'_>, device: &mut D) -> Status {
        if self.epoch == device.epoch() {
            return Status::Ok;
        }
        // what the run held was the device before's: dead with it, never given to this one
        self.layout = BindGroupLayoutId::NULL;
        self.samplers = [SamplerId::NULL; BINDINGS_MOST];
        self.in_flight = [[ReadbackId::NULL; IN_FLIGHT_MOST]; READBACKS_MOST];
        let visibility = match spec.work {
            Work::Compute => shader_stage::COMPUTE,
            Work::Fullscreen => shader_stage::FRAGMENT,
        };
        let mut entries = [BindGroupLayoutEntry {
            binding: 0,
            visibility,
            ty: BindingType::Sampler(SamplerBinding::NonFiltering),
        }; BINDINGS_MOST];
        let mut status = Status::Ok;
        for (at, binding) in spec.bindings.iter().enumerate() {
            let dynamic_offset = binding.stride != 0;
            let min_size = binding.size;
            let ty = match binding.bind {
                Bind::Uniform => BindingType::UniformBuffer {
                    dynamic_offset,
                    min_size,
                },
                Bind::StorageRead => BindingType::StorageBuffer {
                    read_only: true,
                    dynamic_offset,
                    min_size,
                },
                Bind::StorageWrite | Bind::StorageReadWrite => BindingType::StorageBuffer {
                    read_only: false,
                    dynamic_offset,
                    min_size,
                },
                Bind::Texture { sample, dimension } => BindingType::Texture {
                    sample,
                    dimension,
                    multisampled: false,
                },
                Bind::StorageTexture { format, dimension } => {
                    BindingType::StorageTexture { format, dimension }
                }
                Bind::Sampler { filter, compare } => {
                    let label = Label::new(spec.name, "sampler", "bindings").text();
                    let made = label.and_then(|label| {
                        device.sampler_create(&SamplerDesc {
                            label: label.as_str(),
                            address: [AddressMode::ClampToEdge; 3],
                            mag: filter,
                            min: filter,
                            mip: FilterMode::Nearest,
                            compare,
                            lod_min: 0.0,
                            lod_max: 32.0,
                            anisotropy: 1,
                        })
                    });
                    match made {
                        Ok(sampler) => self.samplers[at] = sampler,
                        Err(_) => status = Status::Device,
                    }
                    BindingType::Sampler(match (compare, filter) {
                        (Some(_), _) => SamplerBinding::Comparison,
                        (None, FilterMode::Linear) => SamplerBinding::Filtering,
                        (None, FilterMode::Nearest) => SamplerBinding::NonFiltering,
                    })
                }
            };
            entries[at] = BindGroupLayoutEntry {
                binding: binding.binding,
                visibility,
                ty,
            };
        }
        if status == Status::Ok && !spec.bindings.is_empty() {
            let label = Label::new(spec.name, "layout", "bindings").text();
            let made = label.and_then(|label| {
                device.bind_group_layout_create(&BindGroupLayoutDesc {
                    label: label.as_str(),
                    entries: &entries[..spec.bindings.len()],
                })
            });
            match made {
                Ok(layout) => self.layout = layout,
                Err(_) => status = Status::Device,
            }
        }
        if status != Status::Ok {
            // nothing half made is kept: the next frame tries again
            for sampler in &mut self.samplers {
                if !sampler.is_null() {
                    device.sampler_destroy(*sampler);
                    *sampler = SamplerId::NULL;
                }
            }
            return status;
        }
        self.epoch = device.epoch();
        Status::Ok
    }

    /// Builds the compute pass's commands; false when the work cannot run this frame or has nothing to do.
    fn build_compute<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> bool {
        let steps = spec.steps.len();
        let mut pipelines = [ComputePipelineId::NULL; STEPS_MOST];
        let mut ready = true;
        for (step, pipeline) in pipelines[..steps].iter_mut().enumerate() {
            *pipeline = frame.pipelines.resolve_compute(self.slots[step]);
            ready &= !pipeline.is_null();
        }
        if !ready {
            return false;
        }
        let Some(targets) = frame.graph.targets(self.work) else {
            return false;
        };
        let bound = Bound {
            layout: self.layout,
            samplers: &self.samplers,
            given: &self.given,
            textures: &self.textures,
        };
        let dynamic = dynamic_count(spec) as u32;
        self.commands.clear();
        self.offsets.clear();
        for (index, repeat) in self.repeats.iter().enumerate() {
            if self.commands.capacity() - self.commands.len() < 2 * steps + 1 {
                self.stats.repeats_dropped += 1;
                break;
            }
            if let Some(refusal) = short(spec, &targets, repeat, &self.given, index) {
                self.refusal = Some(refusal);
                self.stats.buffers_short += 1;
                return false;
            }
            let Ok(Some(group)) =
                bound.group(spec, &targets, repeat, frame.gpu, frame.device)
            else {
                return false;
            };
            let Some(first) = push_offsets(spec, index, &mut self.offsets) else {
                return false;
            };
            let mut is_bound = group.is_null();
            for (step, pipeline) in spec.steps.iter().zip(pipelines) {
                let command = match step.dispatch {
                    Dispatch::Fixed([x, y, z]) => ComputeCommand::Dispatch { x, y, z },
                    Dispatch::Count { counter, per_group } => ComputeCommand::Dispatch {
                        x: repeat.counts[usize::from(counter)].div_ceil(per_group),
                        y: 1,
                        z: 1,
                    },
                    Dispatch::Size { divisor } => ComputeCommand::Dispatch {
                        x: repeat.size[0].div_ceil(divisor[0]),
                        y: repeat.size[1].div_ceil(divisor[1]),
                        z: 1,
                    },
                    Dispatch::Indirect {
                        source,
                        offset,
                        stride,
                    } => {
                        let Some((buffer, _)) = buffer_of(
                            &targets,
                            repeat,
                            &self.given,
                            source,
                            Access::Indirect,
                        ) else {
                            return false;
                        };
                        ComputeCommand::DispatchIndirect {
                            buffer,
                            offset: offset + stride * index as u64,
                        }
                    }
                    Dispatch::Draw => continue,
                };
                if let ComputeCommand::Dispatch { x, y, z } = command {
                    if x == 0 || y == 0 || z == 0 {
                        continue; // nothing to do
                    }
                    if x.max(y).max(z) > DISPATCH_GROUPS_MOST {
                        self.stats.steps_refused += 1;
                        continue;
                    }
                }
                self.commands.push(ComputeCommand::SetPipeline(pipeline));
                if !is_bound {
                    self.commands.push(ComputeCommand::SetBindGroup {
                        index: 0,
                        group,
                        offset_first: first,
                        offset_count: dynamic,
                    });
                    is_bound = true;
                }
                self.commands.push(command);
            }
        }
        !self.commands.is_empty()
    }

    /// Builds the render pass's commands; false when the work cannot run this frame or has nothing to do.
    fn build_draws<D: Device>(&mut self, spec: &PassSpec<'_>, frame: &mut CoreFrame<'_, D>) -> bool {
        let steps = spec.steps.len();
        let mut pipelines = [PipelineId::NULL; STEPS_MOST];
        let mut ready = true;
        for (step, pipeline) in pipelines[..steps].iter_mut().enumerate() {
            *pipeline = frame.pipelines.resolve(self.slots[step]);
            ready &= !pipeline.is_null();
        }
        if !ready {
            return false;
        }
        let Some(targets) = frame.graph.targets(self.work) else {
            return false;
        };
        if targets.colour.len() != spec.targets.len() || targets.resolves() {
            return false;
        }
        let bound = Bound {
            layout: self.layout,
            samplers: &self.samplers,
            given: &self.given,
            textures: &self.textures,
        };
        let dynamic = dynamic_count(spec) as u32;
        let size = targets.size;
        self.draws.clear();
        self.offsets.clear();
        for (index, repeat) in self.repeats.iter().enumerate() {
            if self.draws.capacity() - self.draws.len() < 2 * steps + 3 {
                self.stats.repeats_dropped += 1;
                break;
            }
            if let Some(refusal) = short(spec, &targets, repeat, &self.given, index) {
                self.refusal = Some(refusal);
                self.stats.buffers_short += 1;
                return false;
            }
            let Ok(Some(group)) =
                bound.group(spec, &targets, repeat, frame.gpu, frame.device)
            else {
                return false;
            };
            let Some(first) = push_offsets(spec, index, &mut self.offsets) else {
                return false;
            };
            // the repetition's rectangle, inside the target; the whole target when it names none
            let [x, y, width, height] = repeat.rect;
            let [x, y, width, height] = if width == 0 || height == 0 {
                [0, 0, size[0], size[1]]
            } else {
                let x = x.min(size[0]);
                let y = y.min(size[1]);
                [x, y, width.min(size[0] - x), height.min(size[1] - y)]
            };
            if width == 0 || height == 0 {
                continue;
            }
            self.draws.push(PassCommand::SetViewport {
                x: x as f32,
                y: y as f32,
                width: width as f32,
                height: height as f32,
                min_depth: 0.0,
                max_depth: 1.0,
            });
            self.draws.push(PassCommand::SetScissor {
                x,
                y,
                width,
                height,
            });
            let mut is_bound = group.is_null();
            for pipeline in &pipelines[..steps] {
                self.draws.push(PassCommand::SetPipeline(*pipeline));
                if !is_bound {
                    self.draws.push(PassCommand::SetBindGroup {
                        index: 0,
                        group,
                        offset_first: first,
                        offset_count: dynamic,
                    });
                    is_bound = true;
                }
                self.draws.push(PassCommand::Draw {
                    first_vertex: 0,
                    vertex_count: 3,
                    first_instance: 0,
                    instance_count: 1,
                });
            }
        }
        self.draws
            .iter()
            .any(|command| matches!(command, PassCommand::Draw { .. }))
    }

    /// Records the built work into `encoder`.
    fn record<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> Status {
        let timestamp = (spec.timing != 0)
            .then(|| passes::timing_tag(frame.frame.settings.frame, spec.timing));
        let recorded = match spec.work {
            Work::Compute => passes::compute_pass(
                frame.device,
                &mut frame.drawn,
                encoder,
                &ComputePassDesc {
                    label: spec.label,
                    timestamp,
                },
                &self.commands,
                &self.offsets,
            ),
            Work::Fullscreen => {
                let Some(targets) = frame.graph.targets(self.work) else {
                    return Status::Ok;
                };
                passes::render_pass(
                    frame.device,
                    &mut frame.drawn,
                    encoder,
                    &RenderPassDesc {
                        label: spec.label,
                        color: targets.colour,
                        depth: None,
                        timestamp,
                    },
                    &self.draws,
                    &self.offsets,
                )
            }
        };
        match recorded {
            Ok(()) => Status::Ok,
            Err(_) => Status::Device,
        }
    }

    /// Asks for the spec's readbacks into `encoder`, after the work: each one unless as many of it as the spec
    /// allows are still on their way.
    fn read_back<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> Status {
        let now = frame.frame.settings.frame;
        for (index, readback) in spec.readbacks.iter().enumerate() {
            // a request taken, dropped or cancelled gives its place back
            let mut free = None;
            let places = usize::from(readback.in_flight).min(IN_FLIGHT_MOST);
            for (place, id) in self.in_flight[index][..places].iter_mut().enumerate() {
                if !id.is_null() && frame.device.readback_state(*id) == ReadbackState::Gone {
                    *id = ReadbackId::NULL;
                }
                if id.is_null() && free.is_none() {
                    free = Some(place);
                }
            }
            let Some(place) = free else {
                continue;
            };
            let asked = graph::readback(
                frame.graph,
                self.read,
                readback.name,
                frame.device,
                encoder,
                spec.channel(index),
                now,
            );
            match asked {
                Ok(Some(id)) => {
                    self.in_flight[index][place] = id;
                    self.stats.readbacks_asked += 1;
                }
                Ok(None) => {}
                Err(DeviceError::OutOfMemory) => self.stats.readbacks_refused += 1,
                Err(_) => return Status::Device,
            }
        }
        Status::Ok
    }

    /// `Kind::pipeline_describe_compute` for the spec's keys: calls `make` with the step's kernel, of this run's
    /// layout. `None`, without calling it, for a key that is not a compute step of the spec, and before the layout
    /// is made (the run asks for no key until then).
    pub fn describe_compute<R>(
        &self,
        spec: &PassSpec<'_>,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let step = spec.step_of(key)?;
        if spec.work != Work::Compute {
            return None;
        }
        self.describe_compute_step(spec.steps[step].entry, shader, make)
    }

    /// [`Self::describe_compute`] for the kernel `entry` of a compute spec the caller has matched the key to.
    pub(super) fn describe_compute_step<R>(
        &self,
        entry: &str,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if self.epoch == 0 {
            return None;
        }
        let layouts = [self.layout];
        Some(make(&ComputePipelineDesc {
            label: "",
            shader,
            entry,
            layouts: if self.layout.is_null() { &[] } else { &layouts },
        }))
    }

    /// `Kind::pipeline_describe` for the spec's keys: calls `make` with the step's full-screen pipeline (the
    /// runner's vertex stage, the step's fragment entry, the spec's targets), of this run's layout; with a pipeline
    /// no device makes (`keys::unmade`) for a key that is not a full-screen step of the spec.
    pub fn describe<R>(
        &self,
        spec: &PassSpec<'_>,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        match spec.step_of(key) {
            Some(step) if spec.work == Work::Fullscreen => {
                self.describe_step(spec.steps[step].entry, spec.targets, shader, make)
            }
            _ => make(&keys::unmade(shader)),
        }
    }

    /// [`Self::describe`] for the fragment entry `entry` of a full-screen spec with the targets `into`, which the
    /// caller has matched the key to.
    pub(super) fn describe_step<R>(
        &self,
        entry: &str,
        into: &[Target],
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        if self.epoch == 0 {
            return make(&keys::unmade(shader));
        }
        let mut targets = [ColorTarget {
            format: TextureFormat::Rgba8Unorm,
            blend: None,
            write_mask: 0xf,
        }; TARGETS_MOST];
        for (out, target) in targets.iter_mut().zip(into) {
            out.format = target.format;
            out.blend = target.blend;
        }
        let layouts = [self.layout];
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry: "vs_fullscreen",
            fragment_entry: Some(entry),
            layouts: if self.layout.is_null() { &[] } else { &layouts },
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &targets[..into.len().min(TARGETS_MOST)],
            samples: 1,
        })
    }
}
