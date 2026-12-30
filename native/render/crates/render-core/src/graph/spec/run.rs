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
    ComputeCommand, ComputePassDesc, ComputePipelineDesc, Device, EncoderId, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId,
};

use super::objects::{
    access_of, buffer_of, create, declare, dynamic_count, grow, part_of, push_offsets, short,
    sized, Bound, Given, GivenTexture, Objects, Readbacks, Sized,
};
use super::starts::Starts;
use super::{Dispatch, PassSpec, Refusal, Target, Work, COUNTERS, GIVEN_MOST, GIVEN_TEXTURES_MOST, ROWS};
use crate::graph::{Access, GraphState, PassId, PassWork, Subresource, MAX_VIEWS};
use crate::passes::kinds::{Run, Setup};
use crate::passes::{self, CoreFrame};
use crate::pipeline::keys;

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
    /// The number of the first of `repeats`: repetition `n` of them binds from byte `(first + n) * stride`, and reads
    /// its indirect counts there. 0, but for a run that works on the later parts of a block it shares (a frame's
    /// parameters first, then a view's each).
    pub first: u32,
}

impl Args<'static> {
    /// One repetition of the frame's instances, nothing given.
    pub const ONCE: Args<'static> = Args {
        repeats: &[Repeat::ONCE],
        rows: [0; ROWS],
        given: &[],
        first: 0,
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
    objects: Objects,
    upload: PassId,
    work: PassId,
    read: PassId,
    valid: bool,
    ran: bool,
    ran_before: bool,
    repeats: Vec<Repeat>,
    given: [Given; GIVEN_MOST],
    textures: [GivenTexture; GIVEN_TEXTURES_MOST],
    commands: Vec<ComputeCommand>,
    draws: Vec<PassCommand>,
    offsets: Vec<u32>,
    first: usize,
    readbacks: Readbacks,
    starts: Starts,
    stats: Stats,
    refusal: Option<Refusal>,
    told: Told,
}

impl Default for SpecRun {
    fn default() -> Self {
        SpecRun {
            objects: Objects::default(),
            upload: PassId::NONE,
            work: PassId::NONE,
            read: PassId::NONE,
            valid: false,
            ran: false,
            ran_before: false,
            repeats: Vec::new(),
            given: [Given::default(); GIVEN_MOST],
            textures: [GivenTexture::default(); GIVEN_TEXTURES_MOST],
            commands: Vec::new(),
            draws: Vec::new(),
            offsets: Vec::new(),
            first: 0,
            readbacks: Readbacks::default(),
            starts: Starts::default(),
            stats: Stats::default(),
            refusal: None,
            told: Told::default(),
        }
    }
}

/// A device's lack said once, under the label of what it leaves out (R171). A `setup` cannot say it, so the frame it is
/// found in has one empty pass, whose `execute` does.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Told {
    /// The epoch of the device it was said of; 0: none.
    epoch: u32,
}

impl Told {
    /// The empty pass of the frame a lack is to be said in; none once it was said of this device.
    pub(super) fn declare(&self, name: &'static str, setup: &mut Setup<'_>) -> PassId {
        if self.epoch == setup.frame.device_epoch {
            return PassId::NONE;
        }
        let mut pass = setup.graph.add_pass(name);
        pass.work(PassWork::Copy);
        pass.id()
    }

    /// Says `refusal`, in the run of the pass [`Self::declare`] made.
    pub(super) fn say<D: Device>(
        &mut self,
        refusal: Option<Refusal>,
        label: &str,
        frame: &mut CoreFrame<'_, D>,
    ) {
        if let Some(Refusal::Lacks { pass, needs }) = refusal {
            let words = format_args!("{pass} is left out: it needs {needs}");
            frame.frame.results.push_refused(label, 0, words);
            self.epoch = frame.device.epoch();
        }
    }
}

impl SpecRun {
    /// Makes room for a frame of `spec` with `repeats` repetitions at most (the views a frame can have; one at
    /// least) and answers of `answer_bytes` bytes at most (0 for a spec that reads nothing back). The only place the
    /// run allocates; false when there is no memory.
    pub fn reserve(&mut self, spec: &PassSpec<'_>, repeats: usize, answer_bytes: usize) -> bool {
        let repeats = repeats.max(1);
        let steps = spec.steps.len();
        grow(&mut self.repeats, repeats)
            && grow(&mut self.commands, repeats * (2 * steps + 1))
            && grow(&mut self.draws, repeats * (2 * steps + 3))
            && grow(&mut self.offsets, repeats * dynamic_count(spec))
            && self.readbacks.reserve(answer_bytes)
            && self
                .starts
                .reserve(spec.creates.len(), !spec.starts.is_empty())
    }

    /// Declares `spec`'s graph passes for this frame (its uploads', its work's, its readbacks': the module's notes)
    /// and asks the manager for its steps' keys, once its layout is this device's. Called from the kind's `setup`,
    /// at the place the work runs before. Allocates nothing.
    ///
    /// [`Status::BadArgument`] for a spec that is not valid ([`PassSpec::is_valid`]) and [`Status::Device`] for one the
    /// device lacks something for ([`Refusal::Lacks`]): it declares no use of anything, so the frame is drawn without
    /// it. [`Self::refusal`] then says why, by name.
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
        self.ran_before = core::mem::take(&mut self.ran);
        self.first = args.first as usize;
        self.objects.forget_slots();
        self.refusal = spec.check().err();
        self.valid = self.refusal.is_none();
        if !self.valid {
            return Status::BadArgument;
        }
        self.refusal = self.objects.lacks(spec, setup);
        self.valid = self.refusal.is_none();
        if !self.valid {
            self.work = self.told.declare(spec.name, setup);
            return Status::Device;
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
        self.textures = [GivenTexture::default(); GIVEN_TEXTURES_MOST];
        for (slot, given) in self.textures.iter_mut().zip(textures) {
            *slot = *given;
        }

        let graph = &mut *setup.graph;
        let mut created = false;
        if !spec.uploads.is_empty() {
            let mut pass = graph.add_pass(spec.name);
            create(spec.creates, spec.starts, &mut pass, 0, &args.rows);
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
                create(spec.creates, spec.starts, &mut pass, 0, &args.rows);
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
        self.objects.request(spec, setup);
        Status::Ok
    }

    /// The spec declares nothing this frame (the kind left it out): called from the kind's `setup` in place of
    /// [`Self::setup`], so `execute` finds no pass of it and [`Self::ran`] answers false.
    pub fn idle(&mut self) {
        self.upload = PassId::NONE;
        self.work = PassId::NONE;
        self.read = PassId::NONE;
        self.ran = false;
        self.ran_before = false;
        self.refusal = None;
    }

    /// Asks for the keys of a spec that declares nothing this frame ([`Self::idle`]), ahead of the first frame that
    /// does: true when they were asked for, false when the run has no layout of this device to describe them with
    /// yet. The kind then declares a pass of its own and calls [`Self::attach`] in it, and asks again in the next
    /// `setup`. A key asked for so is one no dispatch waits for: it is started after those that something of the
    /// frame does, within the frame's budget. Allocates nothing.
    pub fn ask_ahead(&mut self, spec: &PassSpec<'_>, setup: &mut Setup<'_>) -> bool {
        if spec.check().is_err() || self.objects.lacks(spec, setup).is_some() {
            return true; // no key of it is ever asked for
        }
        self.objects.request(spec, setup)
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

    /// Whether the persistent resource `name` the spec makes holds only what it starts with ([`PassSpec::starts`],
    /// zeros else) as this frame's work begins: it was made anew (the first frame, a new device, another size, a
    /// frame that did not declare it) and no work of the run was recorded since. In the kind's `execute`, for a
    /// kernel told so by its parameters.
    pub fn is_new(&self, graph: &GraphState, name: &str) -> bool {
        self.starts.is_new(graph, name, 0)
    }

    /// Whether [`super::Source::Before`]`(name)` in view `view` holds what the run wrote the frame before: the graph
    /// has it ([`GraphState::history_valid_in`]) and the work ran, which a graph that only declared it cannot tell.
    pub fn has_before(&self, graph: &GraphState, name: &str, view: u16) -> bool {
        self.ran_before && graph.history_valid_in(name, view)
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
        each: impl FnMut(usize, u32, &[u8]),
    ) {
        let (first, count) = (spec.channel(0), spec.readbacks.len());
        self.readbacks
            .answers(first, count, &mut self.stats, device, each);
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
        if !self.valid && run.has(self.work) {
            self.told.say(self.refusal, spec.label, frame);
        }
        if !self.valid || (!works && !(reads && self.ran)) {
            return Status::Ok;
        }
        if works {
            let (graph, device) = (&*frame.graph, &mut *frame.device);
            let begun = self
                .starts
                .begin(spec.creates, spec.starts, 0, graph, device);
            if begun != Status::Ok {
                return begun;
            }
        }
        if !self.objects.on(frame.device.epoch()) {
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
            let (asked, first) = (spec.readbacks, spec.channel(0));
            status = self
                .readbacks
                .ask(asked, first, self.read, &mut self.stats, frame, encoder);
        }
        if frame.device.submit(encoder).is_err() {
            return Status::Device;
        }
        if self.ran {
            self.starts.worked();
        }
        status
    }

    /// Makes the layout and the samplers on `device`, unless they are its already. [`Self::execute`] does so for a
    /// spec whose work runs; a kind calls it for one it asks for ahead ([`Self::ask_ahead`]).
    pub fn attach<D: Device>(&mut self, spec: &PassSpec<'_>, device: &mut D) -> Status {
        if !self.objects.on(device.epoch()) {
            self.readbacks.forget();
        }
        self.objects.attach(spec, device)
    }

    /// Builds the compute pass's commands; false when the work cannot run this frame or has nothing to do.
    fn build_compute<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> bool {
        let steps = spec.steps.len();
        let Some(pipelines) = self.objects.compute(spec, frame.pipelines) else {
            return false;
        };
        let Some(targets) = frame.graph.targets(self.work) else {
            return false;
        };
        let bound = Bound {
            targets: &targets,
            given: &self.given,
            textures: &self.textures,
        };
        let dynamic = dynamic_count(spec) as u32;
        self.commands.clear();
        self.offsets.clear();
        for (index, repeat) in (self.first..).zip(&self.repeats) {
            if self.commands.capacity() - self.commands.len() < 2 * steps + 1 {
                self.stats.repeats_dropped += 1;
                break;
            }
            if let Some(refusal) = short(spec, &targets, repeat, &self.given, index) {
                self.refusal = Some(refusal);
                self.stats.buffers_short += 1;
                return false;
            }
            let Ok(Some(group)) = bound.group(spec, &self.objects, repeat, frame.gpu, frame.device)
            else {
                return false;
            };
            let Some(first) = push_offsets(spec, index, &mut self.offsets) else {
                return false;
            };
            let mut is_bound = group.is_null();
            for (step, pipeline) in spec.steps.iter().zip(pipelines) {
                let buffer = |source| {
                    buffer_of(&targets, repeat, &self.given, source, Access::Indirect)
                        .map(|(buffer, _)| buffer)
                };
                let command = match sized(step.dispatch, repeat, index, buffer) {
                    Sized::Run(command) => command,
                    Sized::Nothing => continue,
                    Sized::TooLarge => {
                        self.stats.steps_refused += 1;
                        continue;
                    }
                    Sized::Missing => return false,
                };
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
    fn build_draws<D: Device>(
        &mut self,
        spec: &PassSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> bool {
        let steps = spec.steps.len();
        let Some(pipelines) = self.objects.draws(spec, frame.pipelines) else {
            return false;
        };
        let Some(targets) = frame.graph.targets(self.work) else {
            return false;
        };
        if targets.colour.len() != spec.targets.len() || targets.resolves() {
            return false;
        }
        let bound = Bound {
            targets: &targets,
            given: &self.given,
            textures: &self.textures,
        };
        let dynamic = dynamic_count(spec) as u32;
        let size = targets.size;
        self.draws.clear();
        self.offsets.clear();
        for (index, repeat) in (self.first..).zip(&self.repeats) {
            if self.draws.capacity() - self.draws.len() < 2 * steps + 3 {
                self.stats.repeats_dropped += 1;
                break;
            }
            if let Some(refusal) = short(spec, &targets, repeat, &self.given, index) {
                self.refusal = Some(refusal);
                self.stats.buffers_short += 1;
                return false;
            }
            let Ok(Some(group)) = bound.group(spec, &self.objects, repeat, frame.gpu, frame.device)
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
        let timestamp =
            (spec.timing != 0).then(|| passes::timing_tag(frame.frame.settings.frame, spec.timing));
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

    /// [`Self::describe_compute`] for the kernel `entry` of a compute spec the caller has matched the key to.
    pub(super) fn describe_compute_step<R>(
        &self,
        entry: &str,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.objects.describe_compute(entry, shader, make)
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
        self.objects.describe(entry, into, shader, make)
    }
}
