//! A chain of kernels (CM4, seam S4): the compute specs of one module, run one after the other in **one graph pass,
//! one compute pass and one encoder**, each reading what the ones before it wrote.
//!
//! ```text
//! reserve   ChainRun::reserve(&CHAIN, room, answer_bytes)     the only place it allocates
//! setup     ChainRun::setup(&CHAIN, setup, &ChainArgs { .. }) declares the graph passes, asks for every kernel's keys
//! execute   ChainRun::answers(&CHAIN, device, |index, frame, bytes| ..)
//!           ChainRun::is_new(graph, name, view)               for the parameters that say "new this frame"
//!           ChainRun::has_before(graph, name, view)           whether the frame before's object holds its work
//!           ChainRun::write(frame, name, offset, bytes)       the uploads
//!           ChainRun::execute(&CHAIN, run, frame)             the work, then the readbacks
//! ```
//!
//! **What runs.** The frame's [`Link`]s in order, each some of the chain's kernels by index, in order, for one of the
//! frame's repetitions ([`ChainArgs::repeats`]). A kernel may stand in a chain as often as it is needed. A view's part
//! is a link a view (ruling R112: one pass whatever the view count), a frame's part a link of the repetition that
//! stands for the frame:
//!
//! ```text
//! repeats   [the frame, camera 0, camera 1]          links   [(FRAME, 0), (MARK, 1), (MARK, 2), (VIEW, 1), (VIEW, 2)]
//! ```
//!
//! A repetition's number is its place in `repeats`: its parameters are at `number * stride` of a binding with a
//! stride ([`super::Binding::each`]), as in a [`super::SpecRun`].
//!
//! **The graph sees one pass** that uses each resource in every way its kernels do ([`crate::graph::PassBuilder::chained`]), so a
//! buffer has the usages of all of them and lives as long as the pass. Each dispatch is a usage scope of its own: a
//! buffer one kernel writes is the next one's dispatch size. A kernel that writes what it binds a second time or is
//! sized by is refused when declared ([`Refusal::Scope`]). A kernel reads this frame's object of a history resource
//! with [`super::Source::Graph`] and the frame before's with [`super::Source::Before`].
//!
//! **All or nothing.** While one kernel's pipeline compiles, a resource is missing or a buffer is too short, nothing
//! of the chain is recorded and [`ChainRun::ran`] answers false. A device that lacks what one kernel needs
//! (R171) runs none of them: [`ChainRun::refusal`] names the kernel, once on the error ring.
//!
//! **What a new resource holds**, and [`ChainRun::is_new`]: the notes of [`super`].

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::Status;
use render_device::{
    BindGroupId, ComputeCommand, ComputePassDesc, ComputePipelineDesc, Device, ShaderId,
};

use super::objects::{
    access_of, buffer_of, create, declare, dynamic_count, grow, part_of, push_offsets, short,
    sized, Bound, Given, GivenTexture, Objects, Readbacks, Sized,
};
use super::run::{Repeat, Stats, Told};
use super::starts::Starts;
use super::{
    starts_sound, Create, Dispatch, Made, PassSpec, Place, Readback, Refusal, Source, Start, Work,
    GIVEN_MOST, GIVEN_TEXTURES_MOST, IN_FLIGHT_MOST, READBACKS_MOST, ROWS,
};
use crate::gpu::Label;
use crate::graph::{Access, GraphState, PassId, PassWork, Subresource, MAX_VIEWS};
use crate::passes::kinds::{Run, Setup};
use crate::passes::{self, CoreFrame};

/// Kernels run in one pass, in the order a frame's [`Link`]s say. The module's notes say what each part is for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ChainSpec<'a> {
    /// Its graph passes' name. No `/`.
    pub name: &'static str,
    /// Its device pass's label, `<pass>/<feature>/<asset-or-view>`.
    pub label: &'a str,
    /// As [`PassSpec::timing`]: the name of the kernels that have none of their own. Kernels one after the other under one
    /// name share a compute pass.
    pub timing: u32,
    pub place: Place,
    /// What it makes once a frame.
    pub creates: &'a [Create],
    /// What it makes for each of the frame's views ([`ChainArgs::views`]).
    pub creates_of_view: &'a [Create],
    /// Buffers the kind writes from memory before the chain ([`ChainRun::write`]).
    pub uploads: &'a [&'static str],
    /// What the persistent buffers of [`Self::creates`] and [`Self::creates_of_view`] hold when they are new.
    pub starts: &'a [Start<'a>],
    /// Its kernels: compute specs that make, upload and read back nothing themselves (the chain does), with keys of
    /// one range that do not overlap.
    pub kernels: &'a [PassSpec<'a>],
    /// Read back after the chain, when it ran.
    pub readbacks: &'a [Readback],
    /// The text the kernels with none of their own are parts of ([`PassSpec::parts`]).
    pub module: &'a str,
}

/// Some kernels for one repetition of the frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link<'a> {
    /// The kernels, by their index in [`ChainSpec::kernels`], in the order they run.
    pub kernels: &'a [u8],
    /// The repetition, by its index in [`ChainArgs::repeats`].
    pub repeat: u16,
}

/// What a kind tells a chain's run each frame.
#[derive(Clone, Copy, Debug)]
pub struct ChainArgs<'a> {
    pub repeats: &'a [Repeat],
    pub links: &'a [Link<'a>],
    /// The graph views [`ChainSpec::creates_of_view`] are made in, each once.
    pub views: &'a [u16],
    /// The row counts its [`Made::Rows`] buffers are sized by.
    pub rows: [u64; ROWS],
    /// The buffers of its kernels' [`Source::Given`] bindings, by index: one list for all of them.
    pub given: &'a [Given],
    /// The textures of its kernels' [`Source::Given`] texture bindings, by index in a list of their own.
    pub textures: &'a [GivenTexture],
}

/// The most a frame asks of a [`ChainRun`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ChainRoom {
    pub repeats: usize,
    /// The kernels its links run, counted as often as they run.
    pub runs: usize,
    pub views: usize,
}

impl<'a> ChainSpec<'a> {
    /// A chain with nothing in it: the base of one written as a constant.
    pub const fn new(name: &'static str, label: &'a str) -> Self {
        ChainSpec {
            name,
            label,
            timing: 0,
            place: Place::Here,
            creates: &[],
            creates_of_view: &[],
            uploads: &[],
            starts: &[],
            kernels: &[],
            readbacks: &[],
            module: "",
        }
    }

    /// The graph passes it declares in a frame, whatever its kernels and views: the chain's and its readbacks'.
    pub const fn passes(&self) -> usize {
        1 + (!self.readbacks.is_empty()) as usize
    }

    /// Whether the chain can run, with the reason when it cannot: its kernels' own ([`PassSpec::check`]), a kernel
    /// that breaks a dispatch's usage scope ([`Refusal::Scope`]), and [`Refusal::Invalid`] naming the kernel (or the
    /// chain) for any other rule.
    pub fn check(&self) -> Result<(), Refusal> {
        let invalid = Err(Refusal::Invalid { pass: self.name });
        let readbacks = self
            .readbacks
            .iter()
            .all(|readback| (1..=IN_FLIGHT_MOST).contains(&usize::from(readback.in_flight)));
        let made = [self.creates, self.creates_of_view];
        let rows = made.into_iter().flatten().all(|create| match create.made {
            Made::Rows { rows, .. } => usize::from(rows) < ROWS,
            _ => true,
        });
        // each start of what the frame or a view makes
        let mut starts = self.starts.iter();
        let started = starts.all(|start| {
            let one = core::slice::from_ref(start);
            made.into_iter()
                .any(|creates| starts_sound(creates, self.uploads, one))
        });
        if self.kernels.is_empty()
            || self.kernels.len() > usize::from(u8::MAX)
            || self.readbacks.len() > READBACKS_MOST
            || self.name.is_empty()
            || self.name.contains('/')
            || !readbacks
            || !rows
            || !started
        {
            return invalid;
        }
        for (at, kernel) in self.kernels.iter().enumerate() {
            kernel.check()?;
            if let Some(binding) = kernel.scope_broken() {
                return Err(Refusal::Scope {
                    pass: kernel.name,
                    binding,
                });
            }
            let keys =
                |spec: &PassSpec<'_>| spec.first_key..spec.first_key + spec.steps.len() as u32;
            let own = keys(kernel);
            let apart = self.kernels[..at].iter().all(|other| {
                let other = keys(other);
                own.end <= other.start || other.end <= own.start
            });
            let bare = kernel.creates.is_empty()
                && kernel.uploads.is_empty()
                && kernel.readbacks.is_empty()
                && kernel.starts.is_empty();
            let ranged = kernel.keys == self.kernels[0].keys;
            let text = !(kernel.module.is_empty() && self.module.is_empty());
            if kernel.work != Work::Compute || !apart || !bare || !ranged || !text {
                return Err(Refusal::Invalid { pass: kernel.name });
            }
        }
        // its readbacks' channels are the first kernel's
        if !self.readbacks.is_empty() && self.kernels[0].first_key > 0xFFF {
            return invalid;
        }
        Ok(())
    }

    /// The kernel `key` is a pipeline of.
    fn kernel_of(&self, key: u32) -> Option<usize> {
        let mut kernels = self.kernels.iter();
        kernels.position(|kernel| kernel.step_of(key).is_some())
    }

    /// `Kind::pipeline_module_key`, as [`PassSpec::module_key`].
    pub fn module_key(&self, key: u32) -> Option<u64> {
        self.kernels
            .iter()
            .find_map(|kernel| kernel.module_key(key))
    }

    /// `Kind::pipeline_module_text`, as [`PassSpec::module_text`]: the kernel's own text, or its parts of the chain's.
    pub fn module_text(&self, key: u32, text: &mut String) -> bool {
        let Some(kernel) = self.kernel_of(key).map(|at| self.kernels[at]) else {
            return false;
        };
        let module = if kernel.module.is_empty() {
            self.module
        } else {
            kernel.module
        };
        PassSpec { module, ..kernel }.module_text(key, text)
    }

    /// `Kind::pipeline_label`, as [`PassSpec::label`].
    pub fn label_of(&self, key: u32) -> Option<Label<'a>> {
        self.kernels.iter().find_map(|kernel| kernel.label(key))
    }

    /// `Kind::pipeline_is_compute`: whether `key` is a kernel's of this chain.
    pub fn is_compute(&self, key: u32) -> bool {
        self.kernel_of(key).is_some()
    }

    /// The channel its first readback is asked under.
    fn channel(&self) -> u32 {
        self.kernels.first().map_or(0, |kernel| kernel.channel(0))
    }
}

/// A kernel's device objects and what the run remembers of it within a frame.
#[derive(Clone, Copy, Debug, Default)]
struct Held {
    objects: Objects,
    /// The graph views it was declared for this frame, as bits.
    declared: u16,
    /// Its last bind group this frame, and the view it is of.
    group: BindGroupId,
    view: u16,
}

const _: () = assert!(
    MAX_VIEWS <= 16,
    "a kernel's declared views are the bits of a u16"
);

/// The commands from `first` to the next one's, timed under one name.
#[derive(Clone, Copy, Debug)]
struct Part {
    timing: u32,
    first: usize,
}

/// The run of a chain: a kind holds one for each it has. The module's notes.
#[derive(Debug, Default)]
pub struct ChainRun {
    held: Vec<Held>,
    work: PassId,
    read: PassId,
    valid: bool,
    ran: bool,
    ran_before: bool,
    /// The kernels this frame runs and the repetition of each, in order.
    runs: Vec<(u8, u16)>,
    repeats: Vec<Repeat>,
    views: Vec<u16>,
    given: [Given; GIVEN_MOST],
    textures: [GivenTexture; GIVEN_TEXTURES_MOST],
    commands: Vec<ComputeCommand>,
    /// The compute passes `commands` are shared out to.
    parts: Vec<Part>,
    offsets: Vec<u32>,
    readbacks: Readbacks,
    starts: Starts,
    stats: Stats,
    refusal: Option<Refusal>,
    told: Told,
}

/// Whether what a kernel binds depends on the repetition's view.
fn of_view(kernel: &PassSpec<'_>) -> bool {
    let viewed = |source| matches!(source, Source::GraphOfView(_) | Source::GraphOfViewElse(..) | Source::Before(_));
    kernel.bindings.iter().any(|binding| viewed(binding.source))
        || kernel.steps.iter().any(
            |step| matches!(step.dispatch, Dispatch::Indirect { source, .. } if viewed(source)),
        )
}

impl ChainRun {
    /// Makes room for a frame of `chain` of `room` at most and answers of `answer_bytes` bytes at most. The only
    /// place the run allocates; false when there is no memory.
    pub fn reserve(
        &mut self,
        chain: &ChainSpec<'_>,
        room: &ChainRoom,
        answer_bytes: usize,
    ) -> bool {
        let kernels = chain.kernels;
        let steps = kernels.iter().map(|kernel| kernel.steps.len()).max();
        let dynamic = kernels.iter().map(dynamic_count).max();
        let made = chain.creates.len() + room.views * chain.creates_of_view.len();
        let grown = grow(&mut self.held, kernels.len())
            && grow(&mut self.runs, room.runs)
            && grow(&mut self.repeats, room.repeats)
            && grow(&mut self.views, room.views)
            && grow(&mut self.commands, room.runs * (2 * steps.unwrap_or(0) + 1))
            && grow(&mut self.offsets, room.runs * dynamic.unwrap_or(0))
            && grow(&mut self.parts, room.runs)
            && self.readbacks.reserve(answer_bytes)
            && self.starts.reserve(made, !chain.starts.is_empty());
        if grown && self.held.len() < kernels.len() {
            self.held.resize(kernels.len(), Held::default());
        }
        grown
    }

    /// Declares the chain's graph passes for this frame and asks the manager for every kernel's keys, once their
    /// layouts are this device's. From the kind's `setup`. Allocates nothing.
    ///
    /// [`Status::BadArgument`] for a chain that is not valid ([`ChainSpec::check`]) or a link of what is not there,
    /// [`Status::MemoryRefused`] for more than [`Self::reserve`] made room for ([`Refusal::Room`]), [`Status::Device`]
    /// for one this device lacks something for ([`Refusal::Lacks`]): it declares no use of anything, and
    /// [`Self::refusal`] says why.
    pub fn setup(
        &mut self,
        chain: &ChainSpec<'_>,
        setup: &mut Setup<'_>,
        args: &ChainArgs<'_>,
    ) -> Status {
        self.work = PassId::NONE;
        self.read = PassId::NONE;
        self.ran_before = core::mem::take(&mut self.ran);
        self.valid = false;
        if let Err(refusal) = chain.check() {
            self.refusal = Some(refusal);
            return Status::BadArgument;
        }
        let pass = chain.name;
        self.refusal = (self.held.len() < chain.kernels.len()).then_some(Refusal::Room { pass });
        if self.refusal.is_some() {
            return Status::MemoryRefused;
        }
        let held = &mut self.held[..chain.kernels.len()];
        let mut of = chain.kernels.iter().zip(held.iter());
        self.refusal = of.find_map(|(kernel, held)| held.objects.lacks(kernel, setup));
        if self.refusal.is_some() {
            self.work = self.told.declare(chain.name, setup);
            return Status::Device;
        }
        for held in held.iter_mut() {
            held.objects.forget_slots();
            held.declared = 0;
        }
        let status = self.take(chain, args);
        if status != Status::Ok {
            return status;
        }
        self.valid = true;
        self.declare(chain, args, setup.graph);
        for (kernel, held) in chain.kernels.iter().zip(&mut self.held) {
            let module = match kernel.module {
                "" => chain.module,
                own => own,
            };
            held.objects.request(&PassSpec { module, ..*kernel }, setup);
        }
        Status::Ok
    }

    /// Takes the frame's repetitions, links and gifts into the run's own room.
    fn take(&mut self, chain: &ChainSpec<'_>, args: &ChainArgs<'_>) -> Status {
        self.repeats.clear();
        self.views.clear();
        self.runs.clear();
        let pass = chain.name;
        let there = |link: &Link<'_>| {
            usize::from(link.repeat) < args.repeats.len()
                && link
                    .kernels
                    .iter()
                    .all(|&kernel| usize::from(kernel) < chain.kernels.len())
        };
        let viewed = args.repeats.iter().map(|repeat| repeat.view);
        if !args.links.iter().all(there)
            || viewed
                .chain(args.views.iter().copied())
                .any(|view| view >= MAX_VIEWS)
        {
            self.refusal = Some(Refusal::Invalid { pass });
            return Status::BadArgument;
        }
        let runs = args
            .links
            .iter()
            .map(|link| link.kernels.len())
            .sum::<usize>();
        if runs > self.runs.capacity()
            || args.repeats.len() > self.repeats.capacity()
            || args.views.len() > self.views.capacity()
        {
            self.refusal = Some(Refusal::Room { pass });
            return Status::MemoryRefused;
        }
        self.repeats.extend_from_slice(args.repeats);
        self.views.extend_from_slice(args.views);
        for link in args.links {
            self.runs
                .extend(link.kernels.iter().map(|&kernel| (kernel, link.repeat)));
        }
        self.given = [Given::default(); GIVEN_MOST];
        for (slot, given) in self.given.iter_mut().zip(args.given) {
            *slot = *given;
        }
        self.textures = [GivenTexture::default(); GIVEN_TEXTURES_MOST];
        for (slot, given) in self.textures.iter_mut().zip(args.textures) {
            *slot = *given;
        }
        Status::Ok
    }

    /// Declares the pass: what it makes, its uploads, and each kernel's uses in the order they run.
    fn declare(&mut self, chain: &ChainSpec<'_>, args: &ChainArgs<'_>, graph: &mut GraphState) {
        let mut pass = graph.add_pass(chain.name);
        pass.chained();
        match chain.place {
            Place::Here => {}
            Place::Phase(phase) => {
                pass.phase(phase);
            }
            Place::Kind(kind) => {
                pass.kind(kind);
            }
            Place::After(name) => {
                pass.after(name);
            }
        }
        create(chain.creates, chain.starts, &mut pass, 0, &args.rows);
        for &view in &self.views {
            create(
                chain.creates_of_view,
                chain.starts,
                &mut pass,
                view,
                &args.rows,
            );
        }
        for name in chain.uploads {
            pass.upload(name);
        }
        for &(kernel, repeat) in &self.runs {
            let held = &mut self.held[usize::from(kernel)];
            let spec = &chain.kernels[usize::from(kernel)];
            let repeat = self.repeats[usize::from(repeat)];
            // a kernel that uses only the frame's resources is declared once
            let bit = 1 << if of_view(spec) { repeat.view } else { 0 };
            if held.declared & bit != 0 {
                continue;
            }
            held.declared |= bit;
            let repeat = [repeat];
            for binding in spec.bindings {
                if let Some(access) = access_of(binding.bind) {
                    declare(&mut pass, &repeat, binding.source, access, part_of(binding));
                }
            }
            for step in spec.steps {
                if let Dispatch::Indirect { source, .. } = step.dispatch {
                    let whole = Subresource::WHOLE;
                    declare(&mut pass, &repeat, source, Access::Indirect, whole);
                }
            }
        }
        self.work = pass.id();
        if !chain.readbacks.is_empty() {
            let mut pass = graph.add_pass(chain.name);
            pass.work(PassWork::Copy);
            for readback in chain.readbacks {
                pass.readback_at(readback.name, readback.range);
            }
            self.read = pass.id();
        }
    }

    /// The chain declares nothing this frame: from the kind's `setup`, in place of [`Self::setup`]. What it kept is
    /// lost with the frame, as any resource nobody declares.
    pub fn idle(&mut self) {
        self.work = PassId::NONE;
        self.read = PassId::NONE;
        self.valid = false;
        self.ran = false;
        self.ran_before = false;
        self.refusal = None;
    }

    /// Asks for the keys of a chain that is not declared this frame, ahead of the first that is, as
    /// [`super::SpecRun::ask_ahead`]: a kind goes on with the chain it has while the one it will run compiles, and declares
    /// that once this says true. False until then: its layouts ([`Self::attach_ahead`], in the kind's `execute`) or its
    /// pipelines are still to be made. `None` for a chain that is not valid, has no room or lacks something of the device,
    /// which [`Self::setup`] then says. Allocates nothing.
    pub fn ask_ahead(&mut self, chain: &ChainSpec<'_>, setup: &mut Setup<'_>) -> Option<bool> {
        if chain.check().is_err() || self.held.len() < chain.kernels.len() {
            return None;
        }
        let mut ready = true;
        for (kernel, held) in chain.kernels.iter().zip(&mut self.held) {
            if held.objects.lacks(kernel, setup).is_some() {
                return None;
            }
            let module = if kernel.module.is_empty() { chain.module } else { kernel.module };
            held.objects.forget_slots();
            ready &= held.objects.request(&PassSpec { module, ..*kernel }, setup)
                && held.objects.are_ready(kernel, setup.pipelines);
        }
        Some(ready)
    }

    /// Makes the layouts [`Self::ask_ahead`] describes its keys with, on the frame's device.
    pub fn attach_ahead<D: Device>(&mut self, chain: &ChainSpec<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if self.held.len() >= chain.kernels.len() && self.meets(chain, frame) {
            return self.attach(chain, frame);
        }
        Status::Ok
    }

    /// Why the chain does not run this frame, by name; `None` when it ran, waited or was left out.
    pub fn refusal(&self) -> Option<Refusal> {
        self.refusal
    }

    /// The chain's work pass this frame ([`PassId::NONE`] for a frame it declared nothing in).
    pub fn pass(&self) -> PassId {
        self.work
    }

    /// Whether the whole chain was recorded this frame. False until `execute`.
    pub fn ran(&self) -> bool {
        self.ran
    }

    /// What the run counted.
    pub fn stats(&self) -> Stats {
        self.stats
    }

    /// As [`super::SpecRun::is_new`], of view `view`'s instance (0 for what the chain makes once a frame).
    pub fn is_new(&self, graph: &GraphState, name: &str, view: u16) -> bool {
        self.starts.is_new(graph, name, view)
    }

    /// As [`super::SpecRun::has_before`].
    pub fn has_before(&self, graph: &GraphState, name: &str, view: u16) -> bool {
        self.ran_before && graph.history_valid_in(name, view)
    }

    /// Writes `bytes` into the chain's upload `name` at byte `offset`, in the buffer before the chain's first dispatch
    /// when called in the kind's `execute` before [`Self::execute`]. Nothing for a name that is no upload of the
    /// chain and in a frame it is not declared in.
    pub fn write<D: Device>(
        &self,
        chain: &ChainSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
        name: &str,
        offset: u64,
        bytes: &[u8],
    ) -> Status {
        if !chain.uploads.contains(&name) {
            return Status::Ok;
        }
        let targets = frame.graph.targets(self.work);
        let Some(buffer) = targets.and_then(|targets| targets.buffer(name)) else {
            return Status::Ok;
        };
        match frame.device.buffer_write(buffer.id, offset, bytes) {
            Ok(()) => Status::Ok,
            Err(_) => Status::Device,
        }
    }

    /// As [`super::SpecRun::answers`]: the index is the readback's in [`ChainSpec::readbacks`].
    pub fn answers<D: Device>(
        &mut self,
        chain: &ChainSpec<'_>,
        device: &mut D,
        each: impl FnMut(usize, u32, &[u8]),
    ) {
        let (first, count) = (chain.channel(), chain.readbacks.len());
        self.readbacks
            .answers(first, count, &mut self.stats, device, each);
    }

    /// Performs the chain's passes of `run`: what its new resources start with, its kernels in a compute pass for each name
    /// they are timed under in turn, then the readbacks, in one encoder submitted here. Nothing when it waits or is
    /// refused ([`Self::refusal`]). On a new device it makes its layouts and runs from a later frame. Allocates nothing on the core's heap.
    pub fn execute<D: Device>(
        &mut self,
        chain: &ChainSpec<'_>,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> Status {
        let works = run.has(self.work) && frame.graph.targets(self.work).is_some();
        let reads = run.has(self.read) && frame.graph.targets(self.read).is_some();
        if !self.valid && run.has(self.work) {
            self.told.say(self.refusal, chain.label, frame);
        }
        if !self.valid || (!works && !(reads && self.ran)) {
            return Status::Ok;
        }
        if works {
            let (graph, device) = (&*frame.graph, &mut *frame.device);
            let views = self.views.iter().map(|&view| (chain.creates_of_view, view));
            for (creates, view) in core::iter::once((chain.creates, 0)).chain(views) {
                let begun = self
                    .starts
                    .begin(creates, chain.starts, view, graph, device);
                if begun != Status::Ok {
                    return begun;
                }
            }
            if self.meets(chain, frame) {
                // the layouts of this device, made now; the keys are asked for from the next `setup`
                self.stats.waited += 1;
                return self.attach(chain, frame);
            }
            if !self.build(chain, frame) {
                if self.refusal.is_none() {
                    self.stats.waited += 1;
                }
                return Status::Ok;
            }
        }
        let Ok(encoder) = frame.device.encoder_begin(chain.label) else {
            return Status::Device;
        };
        let mut status = Status::Ok;
        if works {
            let (device, drawn) = (&mut *frame.device, &mut frame.drawn);
            for (at, part) in self.parts.iter().enumerate() {
                let end = self.parts.get(at + 1).map_or(self.commands.len(), |next| next.first);
                let desc = ComputePassDesc {
                    label: chain.label,
                    timestamp: (part.timing != 0)
                        .then(|| passes::timing_tag(frame.frame.settings.frame, part.timing)),
                };
                let commands = &self.commands[part.first..end];
                let recorded = passes::compute_pass(device, drawn, encoder, &desc, commands, &self.offsets);
                if recorded.is_err() {
                    status = Status::Device;
                    break;
                }
            }
            if status == Status::Ok {
                self.ran = true;
                self.stats.ran += 1;
            }
        }
        if status == Status::Ok && reads && self.ran {
            let (asked, first) = (chain.readbacks, chain.channel());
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

    /// Makes what the kernels need of the frame's device and performs nothing: in place of [`Self::execute`] in a frame
    /// that has nothing for the chain to read yet, so that its kernels compile beside those it waits for.
    pub fn prepare<D: Device>(&mut self, chain: &ChainSpec<'_>, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if self.valid && run.has(self.work) && self.meets(chain, frame) {
            return self.attach(chain, frame);
        }
        Status::Ok
    }

    /// Whether the frame's device has a kernel's objects still to make.
    fn meets<D: Device>(&self, chain: &ChainSpec<'_>, frame: &CoreFrame<'_, D>) -> bool {
        let epoch = frame.device.epoch();
        let mut held = self.held[..chain.kernels.len()].iter();
        held.any(|held| !held.objects.on(epoch))
    }

    /// Makes every kernel's layout and samplers on the frame's device.
    fn attach<D: Device>(&mut self, chain: &ChainSpec<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.readbacks.forget();
        for (kernel, held) in chain.kernels.iter().zip(&mut self.held) {
            let status = held.objects.attach(kernel, frame.device);
            if status != Status::Ok {
                return status;
            }
        }
        Status::Ok
    }

    /// Builds the pass's commands; false when the chain cannot run this frame, or has no dispatch.
    fn build<D: Device>(&mut self, chain: &ChainSpec<'_>, frame: &mut CoreFrame<'_, D>) -> bool {
        let kernels = chain.kernels;
        let mut ready = true;
        for (kernel, held) in kernels.iter().zip(&mut self.held) {
            ready &= held.objects.compute(kernel, frame.pipelines).is_some();
            held.group = BindGroupId::NULL;
        }
        if !ready {
            return false;
        }
        let Some(targets) = frame.graph.targets(self.work) else {
            return false;
        };
        let bound = Bound {
            targets: &targets,
            given: &self.given,
            textures: &self.textures,
        };
        self.commands.clear();
        self.offsets.clear();
        self.parts.clear();
        for &(kernel, number) in &self.runs {
            let spec = &kernels[usize::from(kernel)];
            let held = &mut self.held[usize::from(kernel)];
            let number = usize::from(number);
            let repeat = &self.repeats[number];
            if let Some(refusal) = short(spec, &targets, repeat, &self.given, number) {
                self.refusal = Some(refusal);
                self.stats.buffers_short += 1;
                return false;
            }
            if held.group.is_null() || (held.view != repeat.view && of_view(spec)) {
                let group = bound.group(spec, &held.objects, repeat, frame.gpu, frame.device);
                let Ok(Some(group)) = group else {
                    return false;
                };
                held.group = group;
                held.view = repeat.view;
            }
            let Some(pipelines) = held.objects.compute(spec, frame.pipelines) else {
                return false;
            };
            let Some(first) = push_offsets(spec, number, &mut self.offsets) else {
                return false;
            };
            let timing = if spec.timing != 0 { spec.timing } else { chain.timing };
            let mut is_bound = held.group.is_null();
            for (step, pipeline) in spec.steps.iter().zip(pipelines) {
                let buffer = |source| {
                    buffer_of(&targets, repeat, &self.given, source, Access::Indirect)
                        .map(|(buffer, _)| buffer)
                };
                let command = match sized(step.dispatch, repeat, number, buffer) {
                    Sized::Run(command) => command,
                    Sized::Nothing => continue,
                    Sized::TooLarge => {
                        self.stats.steps_refused += 1;
                        continue;
                    }
                    Sized::Missing => return false,
                };
                if self.parts.last().is_none_or(|part| part.timing != timing) {
                    let first = self.commands.len();
                    self.parts.push(Part { timing, first });
                }
                self.commands.push(ComputeCommand::SetPipeline(pipeline));
                if !is_bound {
                    self.commands.push(ComputeCommand::SetBindGroup {
                        index: 0,
                        group: held.group,
                        offset_first: first,
                        offset_count: dynamic_count(spec) as u32,
                    });
                    is_bound = true;
                }
                self.commands.push(command);
            }
        }
        !self.commands.is_empty()
    }

    /// `Kind::pipeline_describe_compute` for the chain's keys, as [`super::SpecRun::describe_compute`].
    pub fn describe_compute<R>(
        &self,
        chain: &ChainSpec<'_>,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let at = chain.kernel_of(key)?;
        let kernel = &chain.kernels[at];
        let step = kernel.step_of(key)?;
        let held = self.held.get(at)?;
        held.objects
            .describe_compute(kernel.steps[step].entry, shader, make)
    }
}
