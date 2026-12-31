//! Passes the host declares (task D8a; the design's `PassHost.declare`, `api-and-models.md` §6.6): a kernel or a
//! full-screen draw over buffers of the host's own (`render-wasm`'s host buffers), written as text and run by the
//! spec runner beside the engine's kinds. What `render-wasm`'s `pass_declare` and `pass_free` keep.
//!
//! A host pass is a [`PassSpec`] whose bindings are all [`Source::Given`]: it names no graph resource but the frame
//! it may draw over ([`HostTarget::Finish`]), so it cannot break the frame's declarations; its buffers are resolved
//! each frame from the host's handles ([`HostPasses::give`]), and a pass whose buffer is gone (freed, or the device
//! replaced) records nothing until the host makes it again. Its results reach the host through a readback of its
//! own buffers (`readback_request`), not through the runner's.
//!
//! [`HostPasses`] is a kind ([`Kind`]): [`execute_frame`] draws the core frame with it before the engine's own
//! table. Its pipeline keys are in a range of its own ([`HOST_KEYS`]), sixteen a declaration, never used again, so a
//! slot declared anew never draws with the pass before's pipelines.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_record;
use render_abi::Status;
use render_device::{
    ColorLoad, ComputePipelineDesc, Device, RenderPipelineDesc, ShaderId, TextureFormat,
};

use super::{
    Bind, Binding, Dispatch, Given, PassSpec, Repeat, Source, SpecRun, Step, Target, Work,
    FULLSCREEN_VERTEX, GIVEN_MOST, STEPS_MOST,
};
use crate::frame;
use crate::gpu::Label;
use crate::graph::{names, GraphState};
use crate::passes::kinds::{And, Kind, Run, Setup};
use crate::passes::{CoreFrame, CORE_FRAME};
use crate::pipeline::keys::{self, Pass};
use crate::{Capacities, Core, FrameContext};

/// The host passes alive at once (the layout's `PASS_RECORD_PASSES_MOST`).
pub const HOST_PASSES: usize = pass_record::PASSES_MOST as usize;
/// The range of pipeline keys the host passes' pipelines are in: the last one, far from the engine's passes'
/// (`keys::HOST_RANGE`, which the layout names `KEY_RANGE_HOST`).
pub const HOST_KEYS: u8 = keys::HOST_RANGE;
/// The bytes of a host pass's module text at most (the layout's `PASS_RECORD_MODULE_BYTES_MOST`).
pub const HOST_MODULE_BYTES_MOST: usize = pass_record::MODULE_BYTES_MOST as usize;

// The record `pass_declare` reads (the layout's `pass_record`) holds at most what the runner takes of one spec.
const _: () = assert!(pass_record::BINDINGS_MOST as usize == GIVEN_MOST);
const _: () = assert!(pass_record::STEPS_MOST as usize == STEPS_MOST);

/// The graph names of the host passes, by slot.
const NAMES: [&str; HOST_PASSES] = [
    "hostPass0",
    "hostPass1",
    "hostPass2",
    "hostPass3",
    "hostPass4",
    "hostPass5",
    "hostPass6",
    "hostPass7",
];

/// What a full-screen host pass draws into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostTarget {
    /// The finished frame (`names::FINISH`: tone mapped, before it is presented), drawn over what it holds.
    Finish,
}

/// One binding of a host pass: the binding number, how the kernel uses the buffer, the host's handle of it and the
/// bytes of it bound (0: to its end).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HostBinding {
    pub binding: u32,
    pub bind: Bind,
    pub buffer: u32,
    pub size: u64,
}

/// How a step of a compute host pass is sized.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostDispatch {
    /// The workgroups.
    Fixed([u32; 3]),
    /// Three `u32` at byte `offset` of the host buffer `buffer`, which an earlier pass wrote.
    Indirect { buffer: u32, offset: u64 },
}

/// One step: an entry point of the pass's module and, for a compute pass, its size.
#[derive(Clone, Copy, Debug)]
pub struct HostStep<'a> {
    pub entry: &'a str,
    pub dispatch: HostDispatch,
}

/// A host pass as it is declared.
#[derive(Clone, Copy, Debug)]
pub struct HostPassDesc<'a> {
    pub work: Work,
    /// The module of the core frame the pass runs before (one of `passes::CORE_FRAME`).
    pub before: Pass,
    /// A full-screen pass's target; `None` for a compute pass.
    pub target: Option<HostTarget>,
    pub bindings: &'a [HostBinding],
    pub steps: &'a [HostStep<'a>],
    /// The WGSL: the kernels' entry points, or the fragment entry points of a full-screen pass (which read
    /// `FullscreenOut`, [`FULLSCREEN_VERTEX`]).
    pub module: &'a str,
}

/// A step as a pass keeps it.
#[derive(Debug)]
struct OwnStep {
    entry: String,
    dispatch: Dispatch,
}

/// One declared pass.
#[derive(Debug)]
struct HostPass {
    slot: usize,
    work: Work,
    before: Pass,
    first_key: u32,
    bindings: Vec<Binding>,
    steps: Vec<OwnStep>,
    target: Option<Target>,
    module: String,
    label: String,
    /// The host's handle of each buffer the spec is given ([`Source::Given`]'s index), and the buffers this frame.
    handles: [u32; GIVEN_MOST],
    given: [Given; GIVEN_MOST],
    used: usize,
    run: SpecRun,
}

impl HostPass {
    /// Calls `body` with the pass's spec and its run.
    fn with<R>(&mut self, body: impl FnOnce(&PassSpec<'_>, &mut SpecRun, &[Given]) -> R) -> R {
        let mut steps = [Step {
            entry: "",
            dispatch: Dispatch::Draw,
        }; STEPS_MOST];
        for (step, own) in steps.iter_mut().zip(&self.steps) {
            *step = Step {
                entry: &own.entry,
                dispatch: own.dispatch,
            };
        }
        let spec = PassSpec {
            first_key: self.first_key,
            bindings: &self.bindings,
            targets: self.target.as_slice(),
            steps: &steps[..self.steps.len()],
            module: &self.module,
            ..match self.work {
                Work::Compute => PassSpec::compute(NAMES[self.slot], &self.label, HOST_KEYS),
                Work::Fullscreen => PassSpec::fullscreen(NAMES[self.slot], &self.label, HOST_KEYS),
            }
        };
        body(&spec, &mut self.run, &self.given[..self.used])
    }

    /// The step `key` is the pipeline of.
    fn step_of(&self, key: u32) -> Option<usize> {
        if keys::range_of(key) != HOST_KEYS {
            return None;
        }
        let step = keys::local(key).checked_sub(self.first_key)? as usize;
        (step < self.steps.len()).then_some(step)
    }
}

/// The passes the host declared. See the module's notes.
#[derive(Debug, Default)]
pub struct HostPasses {
    passes: Vec<HostPass>,
    /// Bumped at each slot's free, so a handle of the pass before is dead.
    generations: [u16; HOST_PASSES],
    /// The declarations so far: each takes sixteen keys of the range, never used again.
    declared: u32,
}

impl HostPasses {
    /// Whether no pass is declared: the frame is the engine's alone.
    pub fn is_empty(&self) -> bool {
        self.passes.is_empty()
    }

    /// Declares a pass. Returns its handle, `(generation << 16) | (slot + 1)`, or the refusal:
    /// [`Status::BadArgument`] for a pass that is not valid (a compute pass with a target, a full-screen one with
    /// none, more than [`GIVEN_MOST`] buffers, bindings out of order, an entry point that is not a name, a `before`
    /// that is no module of the core frame), [`Status::MemoryRefused`] when [`HOST_PASSES`] are declared or there
    /// is no memory. Allocates: the pass's text and its run's room.
    pub fn declare(&mut self, desc: &HostPassDesc<'_>) -> Result<u32, Status> {
        let named = |text: &str| {
            !text.is_empty()
                && text.len() <= 64
                && text
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        };
        let fits = !desc.steps.is_empty()
            && desc.steps.len() <= STEPS_MOST
            && desc.module.len() <= HOST_MODULE_BYTES_MOST
            && desc.steps.iter().all(|step| named(step.entry))
            && CORE_FRAME.contains(&desc.before)
            && (desc.work == Work::Fullscreen) == desc.target.is_some()
            // the finished frame is there to draw over once the tone map has declared it: before present
            && (desc.target != Some(HostTarget::Finish) || desc.before == Pass::Present);
        if !fits {
            return Err(Status::BadArgument);
        }
        let Some(slot) = (0..HOST_PASSES).find(|slot| self.passes.iter().all(|p| p.slot != *slot))
        else {
            return Err(Status::MemoryRefused);
        };
        let first_key = 1 + self.declared.saturating_mul(STEPS_MOST as u32);
        if first_key > keys::LOCAL_MASK - STEPS_MOST as u32 {
            return Err(Status::MemoryRefused);
        }

        let mut pass = HostPass {
            slot,
            work: desc.work,
            before: desc.before,
            first_key,
            bindings: Vec::new(),
            steps: Vec::new(),
            target: desc.target.map(|target| match target {
                HostTarget::Finish => Target {
                    name: names::FINISH,
                    format: names::format(names::FINISH).unwrap_or(TextureFormat::Rgba8Unorm),
                    load: ColorLoad::Load,
                    store: true,
                    blend: None,
                },
            }),
            module: String::new(),
            label: String::new(),
            handles: [0; GIVEN_MOST],
            given: [Given::default(); GIVEN_MOST],
            used: 0,
            run: SpecRun::default(),
        };
        let reserved = pass.bindings.try_reserve_exact(desc.bindings.len()).is_ok()
            && pass.steps.try_reserve_exact(desc.steps.len()).is_ok()
            && pass.module.try_reserve_exact(desc.module.len()).is_ok()
            && pass.label.try_reserve_exact(96).is_ok()
            && self.passes.try_reserve(1).is_ok();
        if !reserved {
            return Err(Status::MemoryRefused);
        }
        // each buffer the pass names takes one of the spec's given places, a buffer named twice the same one
        let place = |handles: &mut [u32; GIVEN_MOST], used: &mut usize, handle: u32| {
            if let Some(at) = handles[..*used].iter().position(|&held| held == handle) {
                return Some(at as u8);
            }
            if handle == 0 || *used == GIVEN_MOST {
                return None;
            }
            handles[*used] = handle;
            *used += 1;
            Some((*used - 1) as u8)
        };
        for binding in desc.bindings {
            if !binding.bind.is_buffer() {
                return Err(Status::BadArgument);
            }
            let Some(at) = place(&mut pass.handles, &mut pass.used, binding.buffer) else {
                return Err(Status::BadArgument);
            };
            let mut made = Binding::new(binding.binding, Source::Given(at), binding.bind);
            made.size = binding.size;
            pass.bindings.push(made);
        }
        for step in desc.steps {
            let dispatch = match (desc.work, step.dispatch) {
                (Work::Fullscreen, _) => Dispatch::Draw,
                (Work::Compute, HostDispatch::Fixed(groups)) => Dispatch::Fixed(groups),
                (Work::Compute, HostDispatch::Indirect { buffer, offset }) => {
                    let Some(at) = place(&mut pass.handles, &mut pass.used, buffer) else {
                        return Err(Status::BadArgument);
                    };
                    Dispatch::Indirect {
                        source: Source::Given(at),
                        offset,
                        stride: 0,
                    }
                }
            };
            let mut entry = String::new();
            if entry.try_reserve_exact(step.entry.len()).is_err() {
                return Err(Status::MemoryRefused);
            }
            entry.push_str(step.entry);
            pass.steps.push(OwnStep { entry, dispatch });
        }
        pass.module.push_str(desc.module);
        pass.label.push_str(NAMES[slot]);
        pass.label.push_str(match desc.work {
            Work::Compute => "/kernel/host",
            Work::Fullscreen => "/draw/host",
        });
        let (valid, reserved) = pass.with(|spec, run, _| (spec.is_valid(), run.reserve(spec, 1, 0)));
        if !valid {
            return Err(Status::BadArgument);
        }
        if !reserved {
            return Err(Status::MemoryRefused);
        }
        self.declared += 1;
        self.passes.push(pass);
        Ok((u32::from(self.generations[slot]) << 16) | (slot as u32 + 1))
    }

    /// The index of the pass `handle` names.
    fn find(&self, handle: u32) -> Option<usize> {
        let slot = (handle & 0xFFFF).checked_sub(1)? as usize;
        if slot >= HOST_PASSES || u32::from(self.generations[slot]) != handle >> 16 {
            return None;
        }
        self.passes.iter().position(|pass| pass.slot == slot)
    }

    /// Ends the pass `handle` names: it is declared in no later frame, and its handle is dead. False for a handle
    /// that names none. Its pipelines stay with the manager, never asked for again.
    pub fn free(&mut self, handle: u32) -> bool {
        let Some(at) = self.find(handle) else {
            return false;
        };
        let pass = self.passes.remove(at);
        self.generations[pass.slot] = self.generations[pass.slot].wrapping_add(1);
        true
    }

    /// Whether the pass `handle` names ran in the last frame drawn (its work was recorded: every pipeline ready,
    /// every buffer there). False for a handle that names none.
    pub fn ran(&self, handle: u32) -> bool {
        self.find(handle)
            .is_some_and(|at| self.passes[at].run.ran())
    }

    /// Resolves every pass's buffers for the frame about to be drawn: `buffer` answers the device's buffer of a
    /// host handle, or the default (null) for a handle that names none now.
    pub fn give(&mut self, mut buffer: impl FnMut(u32) -> Given) {
        for pass in &mut self.passes {
            for at in 0..pass.used {
                pass.given[at] = buffer(pass.handles[at]);
            }
        }
    }

    fn of_key(&self, key: u32) -> Option<(&HostPass, usize)> {
        self.passes
            .iter()
            .find_map(|pass| pass.step_of(key).map(|step| (pass, step)))
    }
}

impl Kind for HostPasses {
    const NAME: &'static str = "hostPasses";
    const KEYS: Option<u8> = Some(HOST_KEYS);

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        true
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        // a host pass has no upload and no readback of the runner's: one graph pass each
        self.passes
            .iter()
            .filter(|pass| pass.before == before)
            .count()
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        for pass in self.passes.iter_mut().filter(|pass| pass.before == before) {
            // a draw over a frame nobody finishes this frame (no tone map: no surface, no camera) has no target: a
            // use of a name no pass created would refuse the whole frame
            let missing = pass
                .target
                .is_some_and(|target| !setup.graph.created(target.name));
            if missing {
                pass.run.idle();
                continue;
            }
            pass.with(|spec, run, given| {
                let args = super::Args {
                    repeats: &[Repeat::ONCE],
                    rows: [0; super::ROWS],
                    given,
                    first: 0,
                };
                run.setup(spec, setup, &args);
            });
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let mut status = Status::Ok;
        for pass in &mut self.passes {
            let this = pass.with(|spec, of, _| of.execute(spec, run, frame));
            if status == Status::Ok {
                status = this;
            }
        }
        status
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        self.of_key(key)
            .map_or(0, |(pass, _)| u64::from(pass.first_key))
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        let Some((pass, _)) = self.of_key(key) else {
            return false;
        };
        if pass.work == Work::Fullscreen {
            text.push_str(FULLSCREEN_VERTEX);
        }
        text.push_str(&pass.module);
        true
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        match self.of_key(key) {
            Some((pass, step)) => Label::new(
                NAMES[pass.slot],
                match pass.work {
                    Work::Compute => "kernel",
                    Work::Fullscreen => "draw",
                },
                &pass.steps[step].entry,
            ),
            None => Label::new(Self::NAME, "none", "none"),
        }
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        self.of_key(key)
            .is_some_and(|(pass, _)| pass.work == Work::Compute)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let (pass, step) = self.of_key(key)?;
        if pass.work != Work::Compute {
            return None;
        }
        pass.run
            .describe_compute_step(&pass.steps[step].entry, shader, make)
    }

    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        match self.of_key(key) {
            Some((pass, step)) if pass.work == Work::Fullscreen => pass.run.describe_step(
                &pass.steps[step].entry,
                pass.target.as_slice(),
                shader,
                make,
            ),
            _ => make(&keys::unmade(shader)),
        }
    }
}

/// `frame::execute_frame` with the host's passes before the engine's kinds: the frame's `plan` has run. With no
/// host pass declared it is `frame::execute_frame` itself.
pub fn execute_frame<D: Device>(
    core: &mut Core,
    host: &mut HostPasses,
    device: &mut D,
    surface: u32,
) -> Status {
    if host.is_empty() {
        return frame::execute_frame(core, device, surface);
    }
    execute_with(core, host, device, surface)
}

/// The frame with a host pass declared. Never inlined: it holds both tables, which a frame without one has no room for.
#[inline(never)]
fn execute_with<D: Device>(
    core: &mut Core,
    host: &mut HostPasses,
    device: &mut D,
    surface: u32,
) -> Status {
    // both tables are moved for the frame and put back: nothing is allocated
    let mut engine = core.passes.take_kinds();
    let mut kinds = And(core::mem::take(host), core::mem::take(&mut *engine));
    let mut paged = crate::passes::kinds::VirtualShadows::paged(&mut kinds);
    let status = frame::execute_frame_with(core, &mut paged, device, surface);
    let And(mine, theirs) = kinds;
    *host = mine;
    *engine = theirs;
    core.passes.put_kinds(engine);
    status
}
