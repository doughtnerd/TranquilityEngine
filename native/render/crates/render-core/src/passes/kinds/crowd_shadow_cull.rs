//! The crowds' frame before the shadow passes (task D8c′; `crate::crowds` says how a frame goes): its records and
//! the bake, the palettes, and the shadow maps' cull. In frame order:
//!
//! 1. [`FRAME_PASS`]: the frame's records and view blocks, the draws' arguments with no instance yet, and, on the
//!    frames it changed, the host's bake.
//! 2. [`PALETTES`]: a thread a joint of every agent that draws skinned, for the shadows and the cameras alike.
//! 3. [`SHADOW_CULL`]: a dispatch a shadow row inside one pass (R112).
//!
//! The cameras' cull and every draw are `super::Crowds`'s.
//!
//! **The bake** is a buffer of the host's (R125: `CrowdArchetype.clips` is its handle), looked up at setup among the
//! buffers given for the frame ([`Setup::host`]). A record binds a buffer of the pool or of the graph, and a host's
//! is neither, so the bake is copied into a persistent buffer of the graph's when the host's changes: twice the
//! bake's bytes, and no work on the other frames. An archetype whose handle was not given has no bin: it is counted
//! ([`crate::crowds::plan::LeftOut::bakes`]) and never drawn from a buffer of zeros.

use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_device::{buffer_usage, BufferCopy, ComputePipelineDesc, Device, ShaderId};

use super::registry::HOST_BUFFERS_MOST;
use super::{key, streams, HostBuffer, Kind, Run, Setup};
use crate::crowds::kernels;
use crate::crowds::layout::*;
use crate::crowds::plan::{self, History, LeftOut, Plan};
use crate::gpu::Label;
use crate::graph::spec::{Args, Bind, Binding, Dispatch, Given, PassSpec, Repeat, Source, SpecRun, Step};
use crate::graph::{BufferDecl, GraphState, PassId};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::results::SaidIn;
use crate::{Capacities, FrameContext, Status};

/// The graph pass that makes the frame's buffers and uploads its records.
pub const FRAME_PASS: &str = "crowdsFrame";
/// The frame's records (`CROWD_FRAME_*`).
pub const FRAME: &str = "crowds.frame";
/// The view blocks: the cameras', and the shadow rows'.
pub const CAMERA_VIEWS: &str = "crowds.cameraViews";
pub const SHADOW_VIEWS: &str = "crowds.shadowViews";
/// The core's copy of the host's bake.
pub const BAKE: &str = "crowds.bake";
/// The palettes: two an agent, `CROWD_JOINT_ROWS` vec4 a joint.
pub const PALETTE_ROWS: &str = "crowds.palettes";
/// The draw list and the draws' arguments, over every view.
pub const LIST: &str = "crowds.list";
pub const ARGS: &str = "crowds.args";
/// The draws' vertex buffer: one vertex of zeros, which every corner reads (`StreamLayout::slot_0_constant`).
pub const CORNERS: &str = "crowds.corners";
/// The template's instance record of a scene draw, which the chunks do not read.
pub const INSTANCE: &str = "crowds.instance";
/// The casters' world matrices: the identity, one an instance of the largest bin.
pub const WORLDS: &str = "crowds.worlds";

const INSTANCE_BYTES: u64 = render_shader::geometry::INSTANCE_STRIDE as u64;
const WORLD_WORDS: usize = 16;

/// A pass's error on the ring, as the passes' own.
const ERROR_SEVERITY_PASS: u8 = 1;

pub const PALETTES_LABEL: &str = "crowdPalettes/kernel/joints";
pub const SHADOW_CULL_LABEL: &str = "crowdShadowCull/kernel/agents";

/// The palettes: a thread a joint.
pub static PALETTES: PassSpec<'static> = PassSpec {
    first_key: 0,
    bindings: &[
        Binding::new(0, Source::Graph(FRAME), Bind::StorageRead),
        Binding::new(1, Source::Graph(BAKE), Bind::StorageRead),
        Binding::new(2, Source::Graph(PALETTE_ROWS), Bind::StorageWrite),
    ],
    steps: &[Step {
        entry: "palette",
        dispatch: Dispatch::Count {
            counter: 0,
            per_group: CROWD_GROUP,
        },
    }],
    module: kernels::PALETTE,
    ..PassSpec::compute("crowdPalettes", PALETTES_LABEL, Pass::CrowdShadowCull.id())
};

/// The bindings of a cull over the view blocks `views`.
pub(super) const fn cull_bindings(views: &'static str) -> [Binding; 4] {
    [
        Binding::new(0, Source::Graph(views), Bind::Uniform).each(CROWD_VIEW_BYTES, CROWD_VIEW_STRIDE),
        Binding::new(1, Source::Graph(FRAME), Bind::StorageRead),
        Binding::new(2, Source::Graph(LIST), Bind::StorageWrite),
        Binding::new(3, Source::Graph(ARGS), Bind::StorageReadWrite),
    ]
}

/// A cull's one step: a thread an agent.
pub(super) const CULL_STEP: Step = Step {
    entry: "cull",
    dispatch: Dispatch::Count {
        counter: 0,
        per_group: CROWD_GROUP,
    },
};

/// The shadow rows' cull.
pub static SHADOW_CULL: PassSpec<'static> = PassSpec {
    first_key: 8,
    bindings: &cull_bindings(SHADOW_VIEWS),
    steps: &[CULL_STEP],
    module: kernels::CULL,
    ..PassSpec::compute("crowdShadowCull", SHADOW_CULL_LABEL, Pass::CrowdShadowCull.id())
};

const SPECS: [&PassSpec<'static>; 2] = [&PALETTES, &SHADOW_CULL];

/// The buffer of `handle` among `host`, when it is there.
fn given(host: &[HostBuffer], handle: u32) -> Option<Given> {
    host.iter()
        .find(|buffer| buffer.handle == handle && handle != 0)
        .map(|buffer| buffer.given)
        // a bake too short for its own header is no bake
        .filter(|given| given.size >= (BAKE_HEADER_WORDS * 4) as u64)
}

/// The host's buffers as the last frame's setup had them. **Both crowd kinds plan a frame from these**: a camera's
/// draws are planned before any setup (`passes/scene.rs`' `plan`), where the frame's own list is not to be had, and
/// the two plans must agree on the bins. So a crowd whose bake is new draws from the frame after its first.
#[derive(Debug)]
pub(super) struct Seen {
    list: [HostBuffer; HOST_BUFFERS_MOST],
    count: usize,
}

impl Default for Seen {
    fn default() -> Self {
        Seen {
            list: [HostBuffer::default(); HOST_BUFFERS_MOST],
            count: 0,
        }
    }
}

impl Seen {
    pub(super) fn take(&mut self, host: &[HostBuffer]) {
        self.count = host.len().min(self.list.len());
        self.list[..self.count].copy_from_slice(&host[..self.count]);
    }

    pub(super) fn given(&self, handle: u32) -> Option<Given> {
        given(&self.list[..self.count], handle)
    }
}

/// The arguments of a cull over `views` views of `agents` agents.
pub(super) fn cull_repeats(views: usize, agents: u32) -> [Repeat; plan::VIEWS_MOST] {
    let mut repeats = [Repeat::ONCE; plan::VIEWS_MOST];
    for repeat in &mut repeats[..views] {
        repeat.counts[0] = agents;
    }
    repeats
}

/// The crowds' records, palettes and shadow cull.
#[derive(Debug, Default)]
pub struct CrowdShadowCull {
    plan: Plan,
    history: History,
    /// The frame's records, written at setup and uploaded in [`FRAME_PASS`].
    words: Vec<u32>,
    palettes: SpecRun,
    cull: SpecRun,
    frame_pass: PassId,
    seen: Seen,
    /// The bake the frame draws; whether the host still gives it (else [`BAKE`]'s copy is all there is); the bake
    /// [`BAKE`] holds a copy of.
    bake: Given,
    bake_live: bool,
    copied: Given,
    /// What was left out when it was last reported, in the host's World `world`.
    said: LeftOut,
    world: SaidIn,
    /// Times a bake was copied.
    pub bakes_copied: u32,
}

impl CrowdShadowCull {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Shadows;

    /// The frame's crowds, and what was left out.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }

    fn declare(&mut self, graph: &mut GraphState) {
        let p = &self.plan;
        let words = |count: u64| BufferDecl::array(4, count.max(1));
        // sizes that follow the agents by powers of two, so that a crowd that grows by one makes no buffer anew
        let most = |count: u32| u64::from(count.max(1).next_power_of_two());
        let bins = most(p.bins_total());
        let mut pass = graph.add_pass(FRAME_PASS);
        pass.create_buffer(FRAME, words(most(self.words.len() as u32)))
            .create_buffer(CAMERA_VIEWS, BufferDecl::new(p.cameras().len().max(1) as u64 * CROWD_VIEW_STRIDE))
            .create_buffer(SHADOW_VIEWS, BufferDecl::new(p.shadows().len().max(1) as u64 * CROWD_VIEW_STRIDE))
            .create_buffer(BAKE, BufferDecl::new(self.bake.size.next_multiple_of(4)).persistent())
            .create_buffer(
                PALETTE_ROWS,
                BufferDecl::array(16, most(p.skinned * 2 * p.stride) * u64::from(CROWD_JOINT_ROWS)),
            )
            .create_buffer(LIST, words(most(p.list_words)))
            .create_buffer(ARGS, words(bins * CROWD_ARGS_WORDS as u64).usage(buffer_usage::INDIRECT))
            .create_buffer(CORNERS, streams::one_vertex())
            .create_buffer(INSTANCE, BufferDecl::new(INSTANCE_BYTES).persistent())
            .create_buffer(
                WORLDS,
                BufferDecl::array(64, most(p.worlds())).persistent(),
            );
        for name in [FRAME, CAMERA_VIEWS, SHADOW_VIEWS, BAKE, ARGS, WORLDS] {
            pass.upload(name);
        }
        self.frame_pass = pass.id();
    }

    /// Reports what the frame left out on the error ring, once a World for each set of counts: `text_id` the reason
    /// (1 agents, 2 room, 3 views, 4 bakes, 5 materials, 6 casters: [`LeftOut`]'s order), `arg` how many.
    fn say<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let left = self.plan.left_out;
        if self.world.moved(&frame.frame.results) {
            self.said = LeftOut::default();
        }
        if left == self.said {
            return;
        }
        let counts = |l: LeftOut| [l.agents, l.room, l.views, l.bakes, l.materials, l.casters];
        for (reason, (now, said)) in counts(left).into_iter().zip(counts(self.said)).enumerate() {
            if now != said && now != 0 {
                frame.frame.results.push_error(&render_abi::Error {
                    severity: ERROR_SEVERITY_PASS,
                    code: Status::BadArgument as u16,
                    text_id: reason as u32 + 1,
                    arg: now,
                });
            }
        }
        self.said = left;
    }

    /// [`FRAME_PASS`]'s work.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let id = |name| targets.buffer(name).map(|buffer| buffer.id);
        let (records, args, worlds, bake) = (id(FRAME), id(ARGS), id(WORLDS), id(BAKE));
        let views = [id(CAMERA_VIEWS), id(SHADOW_VIEWS)];
        let (fresh_worlds, fresh_bake) = (!frame.graph.history_valid(WORLDS), !frame.graph.history_valid(BAKE));
        let device = &mut *frame.device;
        let context = &*frame.frame;
        let mut ok = true;
        let stale = fresh_bake || self.copied != self.bake;
        if stale && !self.bake_live {
            // the host took the bake back and the copy is not of it: no agent, so nothing draws from other bytes
            self.words[CROWD_FRAME_AGENTS] = 0;
        }
        if let Some(records) = records {
            ok &= device.buffer_write(records, 0, bytes(&self.words)).is_ok();
        }
        let mut block = [0u32; CROWD_VIEW_WORDS];
        let cameras = self.plan.cameras().len();
        for slot in 0..self.plan.view_count {
            let (at, buffer) = if slot < cameras { (slot, views[0]) } else { (slot - cameras, views[1]) };
            if let Some(buffer) = buffer {
                self.plan.view(context, slot, &mut block);
                ok &= device.buffer_write(buffer, at as u64 * CROWD_VIEW_STRIDE, bytes(&block)).is_ok();
            }
        }
        if let Some(args) = args {
            // no bin draws until the view's cull has run this frame
            let mut words = [0u32; 64 * CROWD_ARGS_WORDS];
            let total = self.plan.bins_total() as usize;
            let bins = self.plan.bins();
            for from in (0..total).step_by(64) {
                let count = (total - from).min(64);
                for (k, words) in words.chunks_exact_mut(CROWD_ARGS_WORDS).take(count).enumerate() {
                    let bin = from + k;
                    words[0] = bins[bin % bins.len()].corners.min(CROWD_STEP);
                    words[2] = bin as u32 * CROWD_STEP;
                }
                let words = &words[..count * CROWD_ARGS_WORDS];
                ok &= device.buffer_write(args, (from * CROWD_ARGS_WORDS * 4) as u64, bytes(words)).is_ok();
            }
        }
        if let (Some(worlds), true) = (worlds, fresh_worlds) {
            let mut identities = [0u32; 64 * WORLD_WORDS];
            for world in identities.chunks_exact_mut(WORLD_WORDS) {
                for k in 0..4 {
                    world[k * 5] = 1.0f32.to_bits();
                }
            }
            let total = self.plan.worlds().max(1).next_power_of_two() as usize;
            for from in (0..total).step_by(64) {
                let words = &identities[..(total - from).min(64) * WORLD_WORDS];
                ok &= device.buffer_write(worlds, (from * WORLD_WORDS * 4) as u64, bytes(words)).is_ok();
            }
        }
        if let (Some(bake), true) = (bake, stale && self.bake_live) {
            let copy = BufferCopy {
                source: self.bake.buffer,
                source_offset: 0,
                destination: bake,
                destination_offset: 0,
                size: self.bake.size & !3,
            };
            let copied = device.encoder_begin("crowdsFrame/copy/bake").is_ok_and(|encoder| {
                let copied = device.buffer_copy(encoder, &copy).is_ok();
                device.submit(encoder).is_ok() && copied
            });
            self.copied = if copied { self.bake } else { Given::default() };
            self.bakes_copied += u32::from(copied);
            ok &= copied;
        }
        self.say(frame);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }
}

/// Words as the bytes a buffer holds (the targets are little-endian: wasm, and the hosts the tests run on).
fn bytes(words: &[u32]) -> &[u8] {
    // SAFETY: a `u32` is four bytes with no padding, and `u8` has no alignment to meet.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

impl Kind for CrowdShadowCull {
    const NAME: &'static str = Pass::CrowdShadowCull.name();
    const KEY: u8 = key::CROWD_SHADOW_CULL;
    const PASS_NAME: u32 = pass_name::CROWD_SHADOW_CULL;
    const KEYS: Option<u8> = Some(Pass::CrowdShadowCull.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        // a World with no crowd keeps nothing
        if capacities.crowd_agents == 0 || capacities.crowd_archetypes == 0 {
            return true;
        }
        let room = Plan::words_most(capacities.crowd_agents);
        self.words
            .try_reserve_exact(room.saturating_sub(self.words.len()))
            .is_ok()
            && self.history.reserve(capacities.crowd_agents)
            && self.palettes.reserve(&PALETTES, 1, 0)
            && self.cull.reserve(&SHADOW_CULL, plan::VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before == Self::BEFORE && Plan::wanted(frame) {
            1 + SPECS.iter().map(|spec| spec.passes()).sum::<usize>()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.frame_pass = PassId::NONE;
        self.palettes.idle();
        self.cull.idle();
        let seen = &self.seen;
        self.plan.build(setup.frame, |handle| seen.given(handle).is_some());
        let (last, now) = (seen.given(self.plan.bake), given(setup.host, self.plan.bake));
        self.seen.take(setup.host);
        let Some(bake) = now.or(last).filter(|_| self.plan.draws()) else {
            return;
        };
        (self.bake, self.bake_live) = (bake, now.is_some());
        self.plan.write(setup.frame, &mut self.history, &mut self.words);
        self.declare(setup.graph);
        if self.plan.bins().iter().any(|bin| bin.slot <= CROWD_SLOT_FAR) {
            let mut once = [Repeat::ONCE];
            once[0].counts[0] = self.plan.skinned * 2 * self.plan.stride;
            let args = Args { repeats: &once, rows: [0; 4], given: &[], first: 0 };
            self.palettes.setup(&PALETTES, setup, &args);
        }
        let shadows = self.plan.shadows().len();
        if shadows != 0 {
            let repeats = cull_repeats(shadows, self.plan.agents);
            let args = Args { repeats: &repeats[..shadows], rows: [0; 4], given: &[], first: 0 };
            self.cull.setup(&SHADOW_CULL, setup, &args);
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if run.has(self.frame_pass) {
            let status = self.upload(frame);
            if status != Status::Ok {
                return status;
            }
        }
        let palettes = self.palettes.execute(&PALETTES, run, frame);
        let cull = self.cull.execute(&SHADOW_CULL, run, frame);
        if palettes != Status::Ok {
            palettes
        } else {
            cull
        }
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        SPECS.iter().find_map(|spec| spec.module_key(key)).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        SPECS.iter().any(|spec| spec.module_text(key, text))
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        SPECS
            .iter()
            .find_map(|spec| spec.label(key))
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        SPECS.iter().any(|spec| spec.is_compute(key))
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if PALETTES.step_of(key).is_some() {
            self.palettes.describe_compute(&PALETTES, key, shader, make)
        } else {
            self.cull.describe_compute(&SHADOW_CULL, key, shader, make)
        }
    }
}
