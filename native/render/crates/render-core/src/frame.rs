//! One frame (ADR 0827; `api-and-models.md` section 5.2, `architecture.md` section 3.1): [`frame_begin`], the host's
//! writes, [`plan`], then [`execute`]. This file owns the order in which the stage modules run; it is the only place
//! that calls their `reserve` and `run` (seam S2 of the proof's build plan), so a stage's task never opens it.
//!
//! **The fixed order**, for `reserve` in [`frame_begin`] and for `run` in [`plan`] (`architecture.md` section 3.1):
//! [`scene`], [`cull`] (bounds, then the cull), [`lod`], [`occlusion`], [`batch`] (lists, then streams), [`lights`],
//! [`casters`], [`skin`], [`gpu`], [`pipeline`], [`passes`], then [`graph`]'s reserve (the core frame's graph runs in
//! [`execute_frame`], not in `plan`). **LOD runs before occlusion** (layout revision 7): the
//! TypeScript selects levels and then occludes over them (`render/visibility/service.ts`), so occlusion never uses a
//! level the core's LOD replaced. A stage that is off, or a stub (skin, gpu, pipeline), publishes the default of its
//! `Out`, so the stages after it run as they did without it.
//!
//! **This file is the adapter from the layout to the stages** (`docs/plans/2026-12-render-core-stages-rev7.md`
//! section 5). A stage's own interface does not change: its switch is read from `FrameSettings.flags` (`LOD_SELECT`,
//! `OCCLUSION`, `LIGHTS`, `LOCAL_CASTERS`) and its inputs from the tables, and handed to the stage's input functions.
//! **A switch is edge-triggered**: [`frame_begin`] calls the stage's switch only when the flag differs from the last
//! frame's, so a host that never sets a flag leaves the stage as its own switch left it (the stages' oracle tests turn
//! them on directly). **Inputs are fed only while the flag is set**: the tier values in [`frame_begin`] (occlusion
//! sizes its buffer from them in its reserve), the views, the LOD groups, the drawables' occlusion inputs and the local
//! lights' words in [`plan`], before the stage runs: the rows written this frame, or every live row on the first
//! frame after the flag was set and when the table was read whole.
//!
//! **`prev_world` spans two frames** (ruling R36). The host writes `world` in place between `frame_begin` and
//! `plan`, so by `plan` the value before the write is gone. [`scene::run`] (in `plan`) therefore only reads this
//! frame's log and keeps its rows; the next `frame_begin` copies `world` to `prev_world` for those rows
//! ([`scene::open`]), before the host writes again. A row created this frame gets `prev_world = world` in
//! `scene::run`.
//!
//! **Memory.** `frame_begin` is the only call here that allocates: it grows the frame arena and has every stage
//! reserve its columns and scratch from the capacities. `plan` allocates nothing (class A0, section 5.1).
//!
//! **`frame_begin` reserves everything before it touches a row** (ruling R42): [`scene::open`], which returns freed
//! rows to the supply (R41) and makes the `prev_world` copy, runs only after the last reserve succeeded.
//!
//! **A refused `frame_begin` skips the frame** (ruling R35; `architecture.md` section 9). It stops at the first
//! refused `reserve`, so the stages are left at different sizes; [`plan`] then runs no stage, publishes nothing and
//! returns the empty summary flagged [`plan_flags::MEMORY_REFUSED`]. The next `frame_begin` that fits is a frame
//! again.

use alloc::vec::Vec;
use core::cell::Cell;

use render_device::Device;

use crate::casters::sources::{Boxes, Sources};
use crate::plan_flags;
use crate::scene::handles;
use crate::scene::records::FrameRecords;
use crate::{
    batch, casters, cull, gpu, graph, lights, lod, occlusion, passes, pipeline, results, scene,
};
use crate::{frame_flags, skin, Capacities, Core, FrameSettings, PlanSummary, Status};
use render_abi::tables::{light_flags, lod_group_flags, tier_flags, view_flags};
use render_abi::{drawable_flags, Drawable, Light, LodGroup, View, ViewParams, WireRecord};

/// The frame flags that switch a stage on (layout revision 7), each read by [`frame_begin`] on its edge.
const SWITCHES: u32 = frame_flags::LOD_SELECT
    | frame_flags::OCCLUSION
    | frame_flags::LIGHTS
    | frame_flags::LOCAL_CASTERS;

/// The summary as the host reads it: the record's wire bytes (R34), on an 8-byte boundary so a typed array can sit
/// on it. Written by [`plan`], which allocates nothing: the bytes live here.
#[derive(Clone, Copy, Debug)]
#[repr(C, align(8))]
struct SummaryBytes([u8; PlanSummary::STRIDE as usize]);

/// The host's clock, in microseconds from any fixed start. The stage timers are differences of two reads.
pub type Clock = fn() -> u64;

/// The timed stages of [`plan`] (`proof-layouts.md` section 3.4): 0 to 5 by their index in
/// [`PlanSummary::stage_us`], 6 to 11 (layout revision 7) by their index less 6 in `PlanSummary::stage_us_more`.
/// The module that does a stage times it with [`FrameContext::now_micros`] and [`FrameContext::stage_end`]:
/// `scene` times `Log`; `cull` times `Bounds` and `Cull`; `batch` times `Lists` and `Streams`; `casters` times
/// `Casters`. This file times 6 to 11 around the stage's `run` (and the feeding of its inputs).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum Stage {
    /// Reading the log and keeping its rows; `prev_world` of the rows created this frame (R36).
    Log = 0,
    /// World bounds of written rows.
    Bounds = 1,
    /// Each view's frustum cull.
    Cull = 2,
    /// Batching and sorting: every pass's instance lists.
    Lists = 3,
    /// Writing the instance streams.
    Streams = 4,
    /// Caster rows and the moved list.
    Casters = 5,
    /// Occlusion (revision 7).
    Occlusion = 6,
    /// LOD selection (revision 7).
    Lod = 7,
    /// The light lists (revision 7).
    Lights = 8,
    /// The skin palettes (revision 7).
    Skin = 9,
    /// The GPU context (revision 7).
    Gpu = 10,
    /// The pipeline manager (revision 7).
    Pipeline = 11,
}

/// The frame arena (`api-and-models.md` section 2.2, `arena_ptr`): one block the host and the stages write a frame's
/// records into after `plan`. It starts on a 64-byte boundary, grows only in [`frame_begin`], never shrinks, and its
/// contents do not survive the next `frame_begin`.
#[derive(Debug, Default)]
pub struct FrameArena {
    lines: Vec<Line>,
}

/// 64 bytes on a 64-byte boundary (a matrix column's alignment, section 4.2).
#[derive(Clone, Copy, Debug)]
#[repr(C, align(64))]
struct Line([u8; 64]);

impl FrameArena {
    /// Grows the block to at least `bytes`. On a refusal it keeps what it had.
    fn reserve(&mut self, bytes: u32) -> Status {
        let lines = (bytes as usize).div_ceil(64);
        if lines > self.lines.len() {
            if self
                .lines
                .try_reserve_exact(lines - self.lines.len())
                .is_err()
            {
                return Status::MemoryRefused;
            }
            self.lines.resize(lines, Line([0; 64]));
        }
        Status::Ok
    }

    /// The block's first byte, or null while nothing is reserved. The block is whole 64-byte lines, at least the
    /// largest `arena_bytes` a [`frame_begin`] was given. Stale after the next [`frame_begin`].
    pub fn ptr(&mut self) -> *mut u8 {
        if self.lines.is_empty() {
            core::ptr::null_mut()
        } else {
            self.lines.as_mut_ptr().cast()
        }
    }
}

/// The group call's masks block (layout revision 7; `docs/plans/2026-12-render-core-stages-rev7.md` section 2): two
/// bit sets of the group's pass rows, `leave` (the host's, written after `plan` and before `execute_group`) then
/// `done` (the core's), each `ceil(Capacities.passes / 32)` words; bit `i` is the group's `i`-th pass row in row
/// order. Not a table: no row is written after `plan` (R59).
#[derive(Debug, Default)]
pub struct SeamMasks {
    words: Vec<u32>,
    half: usize,
    /// Hand-overs since the frame began: calls of `execute_group` and `execute_seam` (R63).
    seams: u32,
    /// Rows the last group call left to the host by `leave` (their chains' rows included).
    left: u32,
}

impl SeamMasks {
    /// Grows the block for `passes` pass rows (never shrinks) and zeroes both halves. On a refusal it keeps what it
    /// had.
    fn reserve(&mut self, passes: u32) -> Status {
        let half = (passes as usize).div_ceil(32);
        if 2 * half > self.words.len() {
            if self
                .words
                .try_reserve_exact(2 * half - self.words.len())
                .is_err()
            {
                return Status::MemoryRefused;
            }
            self.words.resize(2 * half, 0);
        }
        self.half = self.half.max(half);
        self.words.fill(0);
        self.seams = 0;
        self.left = 0;
        Status::Ok
    }

    /// The hand-overs of the frame so far (`Diagnostics.seams_last_frame`, R63): each `execute_group` and each
    /// `execute_seam` the host called since `frame_begin` is one (Babylon's flush, then the core's submit). 1 in a
    /// frame whose depth group ran and no proof seam did.
    pub fn seams(&self) -> u32 {
        self.seams
    }

    /// The pass rows the frame's last group call left to the host (`Diagnostics.group_passes_left_last_frame`): its
    /// rows whose chain had a `leave` bit.
    pub fn left(&self) -> u32 {
        self.left
    }

    /// Words in each half.
    pub fn words(&self) -> usize {
        self.half
    }

    /// The block's first word (`leave`'s), or null while nothing is reserved. Stale after the next [`frame_begin`].
    pub fn ptr(&mut self) -> *mut u32 {
        if self.words.is_empty() {
            core::ptr::null_mut()
        } else {
            self.words.as_mut_ptr()
        }
    }

    /// The `leave` and `done` halves.
    pub fn halves(&mut self) -> (&mut [u32], &mut [u32]) {
        let half = self.half;
        let (leave, done) = self.words.split_at_mut(half);
        (leave, &mut done[..half])
    }
}

/// What a frame's stages share. `frame_begin` latches the inputs; each stage's `run` reads what the stages before it
/// published and publishes its own.
///
/// **Published data.** Every table's memory is the scene's (ruling R38); a stage's state holds its scratch, which
/// only it can reach. What the stages after it need is the stage's `<Stage>Out` here, written by the stage's `run`
/// and valid until the next `frame_begin`: the scene's holds the tables, the written rows and each list's columns for
/// the stage that fills it, and a later stage's holds the counts of what it wrote. Each `Out` type is defined in its
/// stage's file, so its task changes it without opening this one. The host reads the tables at `table_column_ptr`
/// and the counts in [`FrameContext::summary`].
#[derive(Debug)]
pub struct FrameContext {
    /// Latched by [`frame_begin`]: what every `reserve` was given.
    pub capacities: Capacities,
    /// Latched by [`frame_begin`].
    pub settings: FrameSettings,
    /// Latched by [`frame_begin_records`]: the frame records behind the settings.
    pub records: FrameRecords,
    /// What [`plan`] returns to the host. `plan` clears it; each stage fills its own fields.
    pub summary: PlanSummary,
    /// [`FrameContext::summary`] as its wire record, encoded when [`plan`] returns.
    summary_bytes: SummaryBytes,
    /// The frame arena.
    pub arena: FrameArena,
    /// The result and error rings the host drains.
    pub results: results::Results,
    /// What [`scene::run`] published.
    pub scene: scene::SceneOut,
    /// What [`cull::run`] published.
    pub cull: cull::CullOut,
    /// What [`occlusion::run`] published.
    pub occlusion: occlusion::OcclusionOut,
    /// What [`lod::run`] published.
    pub lod: lod::LodOut,
    /// What [`batch::run`] published.
    pub batch: batch::BatchOut,
    /// What [`lights::run`] published.
    pub lights: lights::LightsOut,
    /// What [`casters::run`] published.
    pub casters: casters::CastersOut,
    /// What [`skin::run`] published.
    pub skin: skin::SkinOut,
    /// What [`gpu::run`] published.
    pub gpu: gpu::GpuOut,
    /// What [`pipeline::run`] published.
    pub pipeline: pipeline::PipelineOut,
    /// What [`passes::run`] published.
    pub passes: passes::PassesOut,
    /// The group call's masks block (layout revision 7, `seam_masks_ptr`): `leave` then `done`, each
    /// [`SeamMasks::words`] `u32`. Grown and zeroed by [`frame_begin`].
    pub masks: SeamMasks,
    /// The core frame's shadow plan (task F8, `render_plan::shadows`): its caches and its caster feed, run by [`plan`]
    /// on a frame with `frame_flags::CORE_FRAME`. The casters stage fills the feed in the frame it is read
    /// (`casters::run_with`); the cascade pass tells it the layers it could not finish (`forget_layers`).
    pub shadow_plan: render_plan::shadows::ShadowPlanner,
    /// The lights whose shadows this frame reads of the virtual shadow maps' pages (task D8b3b): decided by [`plan`] after
    /// the lights stage, from what the last frame's drawing offered. They have no map in the shadow plan.
    pub served: passes::kinds::Served,
    /// The World's distance field as the passes after its own find it, told and read while the frame is drawn.
    pub field: Cell<passes::distance_field::Told>,
    /// The device the core was last given ([`device_attached`], or the device [`execute_frame`] last drew on;
    /// `Device::epoch`): the shadow plan lets its caches go on a new one, from the first frame planned after the attach.
    pub device_epoch: u32,
    clock: Clock,
    /// The last `frame_begin` returned a status other than `Ok`.
    refused: bool,
    /// A [`plan`] ran over the stages since the last [`frame_begin`] (not a refused frame's): [`execute_frame`] draws
    /// only while it is set.
    planned: bool,
    /// The stage switches ([`SWITCHES`]) as the last `frame_begin` read them: a flag calls its stage's switch only
    /// when it differs from this.
    switches: u32,
    /// The switches turned on and not yet fed whole: the next [`plan`] feeds every live row of their inputs.
    unfed: u32,
}

impl FrameContext {
    /// The last plan's summary as its wire record (`PlanSummary::STRIDE` bytes): what the host reads at the address
    /// `plan()` returns. All zero before the first [`plan`].
    pub fn summary_bytes(&self) -> &[u8] {
        &self.summary_bytes.0
    }

    fn publish_summary(&mut self) {
        // The buffer is the record's stride, so the encode cannot come up short.
        let written = self.summary.encode_into(&mut self.summary_bytes.0);
        debug_assert!(written.is_ok());
    }

    /// An empty frame with the host's clock.
    pub fn new(clock: Clock) -> Self {
        FrameContext {
            capacities: Capacities::default(),
            settings: FrameSettings::default(),
            records: FrameRecords::default(),
            summary: PlanSummary::default(),
            summary_bytes: SummaryBytes([0; PlanSummary::STRIDE as usize]),
            arena: FrameArena::default(),
            results: results::Results::default(),
            scene: scene::SceneOut::default(),
            cull: cull::CullOut::default(),
            occlusion: occlusion::OcclusionOut::default(),
            lod: lod::LodOut::default(),
            batch: batch::BatchOut::default(),
            lights: lights::LightsOut::default(),
            casters: casters::CastersOut::default(),
            skin: skin::SkinOut::default(),
            gpu: gpu::GpuOut::default(),
            pipeline: pipeline::PipelineOut::default(),
            passes: passes::PassesOut::default(),
            masks: SeamMasks::default(),
            shadow_plan: render_plan::shadows::ShadowPlanner::default(),
            served: passes::kinds::Served::default(),
            field: Cell::default(),
            device_epoch: 0,
            clock,
            refused: false,
            planned: false,
            switches: 0,
            unfed: 0,
        }
    }

    /// The host's clock, in microseconds: the start of a timed stage.
    #[inline]
    pub fn now_micros(&self) -> u64 {
        (self.clock)()
    }

    /// Ends a timed stage that began at `started` ([`Self::now_micros`]): adds the time since to the stage's entry
    /// of the summary. A stage that runs in several pieces calls this for each.
    #[inline]
    pub fn stage_end(&mut self, stage: Stage, started: u64) {
        let micros = self.now_micros().saturating_sub(started);
        let at = stage as usize;
        let slot = match self.summary.stage_us.get_mut(at) {
            Some(slot) => slot,
            None => &mut self.summary.stage_us_more[at - self.summary.stage_us.len()],
        };
        *slot = slot.saturating_add(u32::try_from(micros).unwrap_or(u32::MAX));
    }

    /// Clears what every stage published to its default, the empty value that names no memory: what [`frame_begin`]
    /// does before any reserve (a reserve that grows a block moves it, so an address published before would name
    /// freed memory until the next [`plan`]), and what [`plan`] publishes for a refused frame.
    fn unpublish(&mut self) {
        self.scene = scene::SceneOut::default();
        self.cull = cull::CullOut::default();
        self.occlusion = occlusion::OcclusionOut::default();
        self.lod = lod::LodOut::default();
        self.batch = batch::BatchOut::default();
        self.lights = lights::LightsOut::default();
        self.casters = casters::CastersOut::default();
        self.skin = skin::SkinOut::default();
        self.gpu = gpu::GpuOut::default();
        self.pipeline = pipeline::PipelineOut::default();
        self.passes = passes::PassesOut::default();
    }
}

/// `Error.severity` of a frame the core skipped for what `frame_begin` was given.
const ERROR_SEVERITY_FRAME: u8 = 1;

/// `frame_begin` (class A1, R1): latches the capacities and the settings, grows the frame arena and the rings, then
/// has every stage reserve, in the fixed order, then opens the write window if [`frame_open`] did not since the last
/// [`plan`] (R55). The only call of a frame that grows memory on purpose. What the window wrote before it is kept.
///
/// Returns the first refusal; the stages after it are not asked, and what was reserved before it stays reserved. The
/// frame is then skipped (R35): the next [`plan`] runs no stage and says so in the summary's flags. **Every status
/// but `Ok` is a refusal**, not only [`Status::MemoryRefused`]: settings that count more view, pass or cascade rows
/// than the capacities hold are refused with [`Status::BadArgument`] before any table is reserved, and an
/// [`render_abi::Error`] in the error ring says so (code: the status; argument: the frame's number).
pub fn frame_begin(core: &mut Core, capacities: &Capacities, settings: &FrameSettings) -> Status {
    frame_begin_with(core, capacities, settings, &())
}

/// [`frame_begin`] for a frame whose settings are followed by frame records (`FrameSettings.frame_record_bytes`):
/// `records` are their bytes (`scene::records`). Records it does not take refuse the frame ([`Status::BadArgument`]),
/// and the error ring says which and why.
pub fn frame_begin_records(
    core: &mut Core,
    capacities: &Capacities,
    settings: &FrameSettings,
    records: &[u8],
) -> Status {
    begin(core, capacities, settings, records, &())
}

/// [`frame_begin`] for a frame planned with a table of caster sources of the caller's (`sources`, the table
/// [`plan_with`] is then given; `casters::sources`, seam S0i): the shadow plan's feed has room for what they tell
/// too. The engine's own frame is this function with no source of the caller's.
pub fn frame_begin_with<X: Sources>(
    core: &mut Core,
    capacities: &Capacities,
    settings: &FrameSettings,
    sources: &X,
) -> Status {
    begin(core, capacities, settings, &[], sources)
}

fn begin<X: Sources>(
    core: &mut Core,
    capacities: &Capacities,
    settings: &FrameSettings,
    records: &[u8],
    sources: &X,
) -> Status {
    let Core {
        scene,
        cull,
        occlusion,
        lod,
        batch,
        lights,
        casters,
        skin,
        gpu,
        pipeline,
        passes,
        graph,
        frame,
        ..
    } = core;
    // What the last plan published names memory a reserve below may move: cleared before anything grows, so a reader
    // between here and the next plan (an export, a seam) finds the empty value, as before the first plan.
    frame.unpublish();
    frame.planned = false;
    frame.capacities = *capacities;
    frame.settings = *settings;

    // The stages' switches, on their edges, and the tier values a stage's reserve reads (layout revision 7).
    let switches = settings.flags & SWITCHES;
    let changed = switches ^ frame.switches;
    if changed & frame_flags::LOD_SELECT != 0 {
        lod::set_selecting(lod, switches & frame_flags::LOD_SELECT != 0);
    }
    if changed & frame_flags::OCCLUSION != 0 {
        occlusion::set_occluding(occlusion, switches & frame_flags::OCCLUSION != 0);
    }
    if changed & frame_flags::LIGHTS != 0 {
        lights::set_lighting(lights, switches & frame_flags::LIGHTS != 0);
    }
    if changed & frame_flags::LOCAL_CASTERS != 0 {
        casters::set_local_casters(casters, switches & frame_flags::LOCAL_CASTERS != 0);
    }
    frame.unfed = (frame.unfed | (changed & switches)) & switches;
    frame.switches = switches;
    if switches & frame_flags::LOD_SELECT != 0 {
        lod::set_tier(lod, lod_tier(settings));
    }
    if switches & frame_flags::OCCLUSION != 0 {
        occlusion::set_tier(occlusion, occlusion_tier(settings));
    }

    // The settings count the view, pass and cascade rows the host writes this frame: more than the capacities hold
    // is not a frame the stages can read, whatever the memory.
    let mut status = if u32::from(settings.view_count) > capacities.views
        || u32::from(settings.pass_count) > capacities.passes
        || u32::from(settings.cascade_count) > capacities.cascades
    {
        // The host learns why from the error ring, which is made here when this is the first frame (a ring is made
        // once and never grown): the record's code is the status, its argument the frame's number.
        if results::reserve(&mut frame.results, capacities).is_ok() {
            frame.results.push_error(&render_abi::Error {
                severity: ERROR_SEVERITY_FRAME,
                code: Status::BadArgument as u16,
                text_id: 0,
                arg: settings.frame,
            });
        }
        Status::BadArgument
    } else if let Err(refused) = frame.records.take(settings, records) {
        if results::reserve(&mut frame.results, capacities).is_ok() {
            frame.results.push_refused_as(
                Status::BadArgument,
                "frame/records",
                0,
                format_args!("frames are skipped for their records: {refused}"),
            );
        }
        Status::BadArgument
    } else {
        Status::Ok
    };
    if status.is_ok() {
        status = frame.arena.reserve(capacities.arena_bytes);
    }
    if status.is_ok() {
        status = results::reserve(&mut frame.results, capacities);
    }
    if status.is_ok() {
        status = frame.masks.reserve(capacities.passes);
    }
    if status.is_ok() {
        status = scene::reserve(scene, capacities);
    }
    if status.is_ok() {
        status = cull::reserve(cull, capacities);
    }
    if status.is_ok() {
        status = lod::reserve(lod, capacities);
    }
    if status.is_ok() {
        status = occlusion::reserve(occlusion, capacities);
    }
    if status.is_ok() {
        status = batch::reserve(batch, capacities);
    }
    if status.is_ok() {
        status = lights::reserve(lights, capacities);
    }
    if status.is_ok() {
        status = casters::reserve(casters, capacities);
    }
    if status.is_ok() {
        status = skin::reserve(skin, capacities);
    }
    if status.is_ok() {
        status = gpu::reserve(gpu, capacities);
    }
    if status.is_ok() {
        status = pipeline::reserve(pipeline, capacities);
    }
    if status.is_ok() {
        status = passes::reserve(passes, capacities);
    }
    if status.is_ok() {
        // the core frame's graph (C6): reserved by every frame, drawn only by `execute_frame`
        status = graph::reserve(graph, capacities);
    }
    if status.is_ok() {
        // the feed: a box a caster row, and what the sources of casters with no row tell a frame at most
        let told = casters::sources_reserve(casters, sources, capacities);
        status = frame.shadow_plan.reserve(capacities, told);
    }
    if status.is_ok() && !frame.served.reserve() {
        status = Status::MemoryRefused;
    }
    if status.is_ok() {
        // R42: only now is a row touched, and only if `frame_open` did not open the window since the last plan (R55)
        scene::accept(scene);
    }

    // Whatever the status that stopped it: the window may not be open, so `plan` must not run (it would read the log
    // over rows whose `prev_world` copy was never made).
    frame.refused = !status.is_ok();
    status
}

/// `frame_open` (class A0, R55): opens the write window. Returns the rows the last [`plan`] freed to the supply (R41)
/// and copies `world` to `prev_world` for the drawables that plan read as written (R36): what [`frame_begin`] does
/// after its reserves when nothing called this. **Once a plan:** a second call before the next [`plan`] reads the
/// scene does nothing, so a frame that is refused or never planned leaves `prev_world` the world of the last frame
/// the core planned. The host calls it before its first row write after a `plan`, which may then come before
/// `frame_begin`: a reserve keeps what the window wrote. Allocates nothing, so it never moves a table.
pub fn frame_open(core: &mut Core) {
    scene::open(&mut core.scene);
}

/// `plan` (class A0): runs every stage, in the fixed order, over what the host wrote since [`frame_begin`], and
/// returns the summary. **Allocates nothing**: every stage works in what its `reserve` grew.
///
/// After a refused [`frame_begin`] the frame is skipped (R35): no stage runs, because the stages were left at
/// different sizes. What the stages published is cleared (its addresses are of a frame before, and a reserve that
/// did succeed may have moved what they name), and the summary holds the frame number and
/// [`plan_flags::MEMORY_REFUSED`] and nothing else: no counts, no addresses, no timers, and no
/// [`plan_flags::FULL_RESYNC_DONE`], since no resync was done.
pub fn plan(core: &mut Core) -> &PlanSummary {
    plan_with(core, &mut ())
}

/// [`plan`] with a table of caster sources of the caller's (`casters::sources`, seam S0i), fed after the engine's
/// own between the caster feed's begin and its end, their boxes in the casters' box with the engine's. The engine's
/// frame is this function with no source of the caller's; a test's source reaches the shadow plan the same way
/// (reserved for by [`frame_begin_with`]).
pub fn plan_with<'a, X: Sources>(core: &'a mut Core, sources: &mut X) -> &'a PlanSummary {
    let Core {
        scene,
        cull,
        occlusion,
        lod,
        batch,
        lights,
        casters,
        skin,
        gpu,
        pipeline,
        passes,
        frame,
        ..
    } = core;
    let settings = frame.settings;
    if frame.refused {
        frame.unpublish();
        frame.planned = false;
        frame.summary = PlanSummary {
            frame: settings.frame,
            flags: plan_flags::MEMORY_REFUSED,
            ..PlanSummary::default()
        };
        frame.publish_summary();
        return &frame.summary;
    }

    let mut flags = 0;
    if settings.flags & frame_flags::FULL_RESYNC != 0 {
        flags |= plan_flags::FULL_RESYNC_DONE;
    }
    frame.summary = PlanSummary {
        frame: settings.frame,
        flags,
        view_count: u32::from(settings.view_count),
        pass_count: u32::from(settings.pass_count),
        ..PlanSummary::default()
    };

    scene::run(scene, frame);
    cull::run(cull, frame);
    // a switch turned on is fed whole once; a full resync feeds every switch whole
    let whole = if settings.flags & frame_flags::FULL_RESYNC != 0 {
        frame.switches
    } else {
        frame.unfed
    };
    frame.unfed = 0;

    let started = frame.now_micros();
    if frame.scene.new_page {
        // What a stage keeps from frame to frame by row or by view key: the page's rows are renewed, not freed, so
        // no feed and no `Written::freed` would have it forgotten.
        lod::forget(lod);
        occlusion::forget(occlusion);
        casters::forget(casters);
    }
    forget_lod_groups(lod, frame);
    if frame.switches & frame_flags::LOD_SELECT != 0 {
        feed_lod(lod, frame, whole & frame_flags::LOD_SELECT != 0);
    }
    lod::run(lod, frame);
    frame.stage_end(Stage::Lod, started);

    let started = frame.now_micros();
    if frame.switches & frame_flags::OCCLUSION != 0 {
        feed_occlusion(occlusion, frame, whole & frame_flags::OCCLUSION != 0);
    }
    occlusion::run(occlusion, frame);
    frame.stage_end(Stage::Occlusion, started);

    // A core frame's casters' row (task F8) before batching, which lists it; its shadow rows once the casters stage
    // has classified this frame's casters (task J1: the cascade cache decides on the frame a caster starts moving,
    // stops or appears, as Babylon's does), before the stage builds the cascade passes' ranges from them.
    let core_frame = settings.flags & frame_flags::CORE_FRAME != 0;
    if core_frame {
        plan_casters_row(frame);
    }
    batch::run(batch, frame);

    let started = frame.now_micros();
    lights::run(lights, frame);
    frame.stage_end(Stage::Lights, started);
    if core_frame {
        // out of the frame while it reads the frame
        let mut served = core::mem::take(&mut frame.served);
        served.plan(frame);
        frame.served = served;
    }

    if frame.switches & frame_flags::LOCAL_CASTERS != 0 {
        feed_local_casters(casters, frame);
    }
    casters::run_with(casters, sources, frame, |frame, boxes| {
        if core_frame {
            plan_shadows(frame, boxes);
        }
    });

    let started = frame.now_micros();
    skin::run(skin, frame);
    frame.stage_end(Stage::Skin, started);
    let started = frame.now_micros();
    gpu::run(gpu, frame);
    frame.stage_end(Stage::Gpu, started);
    let started = frame.now_micros();
    pipeline::run(pipeline, frame);
    frame.stage_end(Stage::Pipeline, started);

    passes::run(passes, frame);

    frame.planned = true;
    frame.publish_summary();
    &frame.summary
}

// --- The core frame's shadow plan (task F8) --------------------------------------------------------------------

/// The world matrix of a box that is in world space already.
const IDENTITY: [f32; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// The casters' box (Babylon's casters' bounding info, which tightens each cascade's depth range): each casting
/// drawable's mesh box under its world matrix, as the engine gives it to Babylon (`render_plan::shadows::CasterBox`,
/// task C21; not the cull's `world_bounds`, rounded outwards); and the boxes of the caster feed's sources (`sources`:
/// `casters::sources`, the crowds' casting agents the first), which are in no drawable row. `None` when nothing casts.
fn casters_box(frame: &FrameContext, sources: &dyn Boxes) -> Option<([f64; 3], [f64; 3])> {
    let drawables = frame.scene.drawables();
    let meshes = frame.scene.meshes();
    let cast = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;
    let mut cast_box = render_plan::shadows::CasterBox::default();
    // SAFETY: read only; no other slice of these columns is alive while this runs.
    let (flags, world, mesh, local, generations) = unsafe {
        (
            drawables.column(Drawable::flags),
            drawables.column(Drawable::world),
            drawables.column(Drawable::mesh),
            meshes.column(render_abi::Mesh::local_bounds),
            meshes.column(render_abi::Mesh::gen),
        )
    };
    for ((f, w), &m) in flags.iter().zip(world).zip(mesh) {
        if f & (cast | drawable_flags::BOUNDS_PENDING) != cast {
            continue;
        }
        let at = handles::index_of(m) as usize;
        if let (Some(l), Some(&g)) = (local.get(at), generations.get(at)) {
            if at != 0 && g == handles::generation_of(m) {
                cast_box.take(l, w);
            }
        }
    }
    sources.each_box(&mut |b| cast_box.take(b, &IDENTITY));
    cast_box.get()
}

/// Adds `rows` pass rows written after the host's (and the plan's before) to the settings' and the summary's counts.
fn count_pass_rows(frame: &mut FrameContext, rows: u32) {
    let passes = (u32::from(frame.settings.pass_count) + rows).min(u32::from(u16::MAX));
    frame.settings.pass_count = passes as u16;
    frame.summary.pass_count = passes;
}

/// The casters' pass row (`render_plan::shadows::plan_casters_row`) after the host's rows, before batching, which
/// lists it; the counts with it.
fn plan_casters_row(frame: &mut FrameContext) {
    let scene = &frame.scene;
    let input = render_plan::shadows::ShadowIn {
        settings: &frame.settings,
        lights: &scene.lights(),
        views: &scene.views(),
        view_rows: view_rows(frame) as u32,
        pass_first: u32::from(frame.settings.pass_count),
        casters: None,
        epoch: frame.device_epoch,
        clusters: false,
        paged: Default::default(),
    };
    let written = render_plan::shadows::plan_casters_row(&input, &scene.passes());
    count_pass_rows(frame, written);
}

/// Runs `render_plan::shadows`' rows on a core frame, after the casters stage classified the frame's casters into the
/// planner's feed (`casters::run_with`): the cascade view rows from row 0 and the shadow pass rows after the casters'
/// row, then the settings' and the summary's counts of both, so the casters stage and the passes read the plan's
/// rows as they read the host's. The device epoch is the one the core was last given (`device_attached`, or the last
/// `execute_frame`'s device): a new device's first frame plans on it.
fn plan_shadows(frame: &mut FrameContext, sources: &dyn Boxes) {
    let scene = &frame.scene;
    let input = render_plan::shadows::ShadowIn {
        settings: &frame.settings,
        lights: &scene.lights(),
        views: &scene.views(),
        view_rows: view_rows(frame) as u32,
        pass_first: u32::from(frame.settings.pass_count),
        casters: casters_box(frame, sources),
        epoch: frame.device_epoch,
        // D8b4 (`passes/shadows.rs`' contract of a shadow row's `flags`): the kind that draws the clusters' casters
        // says whether it can this frame
        clusters: crate::clusters::can_draw(frame),
        paged: frame.served.left_out(),
    };
    let out = render_plan::shadows::plan_shadow_rows(
        &mut frame.shadow_plan,
        &input,
        &scene.passes(),
        &scene.cascade_views(),
    );
    count_pass_rows(frame, out.passes);
    let cascades = out.cascades.min(u32::from(u16::MAX));
    frame.settings.cascade_count = cascades as u16;
    frame.summary.cascade_count = cascades;
}

/// The host attached a device to the core (`device_attach_web`, `device_attach_null`; a replacement after a loss
/// included): its epoch (`Device::epoch`) is the one the next [`plan`] plans the shadow maps on, so the first frame on
/// a new device restores nothing the device never held and draws every cascade. `execute_frame` sets it too, for a
/// caller that hands the core a device without attaching it.
pub fn device_attached(core: &mut Core, epoch: u32) {
    core.frame.device_epoch = epoch;
}

// --- The adapter: the layout's inputs, handed to the stages' input functions (layout revision 7) -----------------

/// The LOD tier from the frame's settings. A `lod_bias` of 0 (a host that wrote none) is no bias, 1.
fn lod_tier(settings: &FrameSettings) -> lod::LodTier {
    lod::LodTier {
        lod_bias: if settings.lod_bias == 0.0 {
            1.0
        } else {
            settings.lod_bias
        },
        first_level: settings.lod_first_level,
        shadow_distance: settings.shadow_distance,
        crossfade: settings.tier_flags & tier_flags::LOD_CROSSFADE != 0,
    }
}

/// The occlusion tier from the frame's settings.
fn occlusion_tier(settings: &FrameSettings) -> occlusion::OcclusionTier {
    occlusion::OcclusionTier {
        buffer: match settings.occlusion_buffer {
            1 => occlusion::Buffer::Low,
            2 => occlusion::Buffer::High,
            _ => occlusion::Buffer::Off,
        },
        budget: settings.occluder_budget,
        views: u32::from(settings.occlusion_views),
    }
}

/// The frame's view rows a stage reads: the settings' count, at most what the tables hold and [`cull::MAX_VIEWS`].
fn view_rows(frame: &FrameContext) -> usize {
    let held = frame
        .scene
        .rows(View::DESC.id)
        .min(frame.scene.rows(ViewParams::DESC.id));
    u32::from(frame.settings.view_count)
        .min(held)
        .min(cull::MAX_VIEWS) as usize
}

/// The LOD groups this plan freed, or whose row a packet gave another group, forgotten: whether the core selects this
/// frame or not (the register's D38), since a plan names them once and the levels are kept while the switch is off.
fn forget_lod_groups(state: &mut lod::LodState, frame: &FrameContext) {
    let written = frame.scene.written(LodGroup::DESC.id);
    // SAFETY: inside `plan`, after the scene published its tables; the lists are this plan's.
    let (freed, renewed) = unsafe { (written.freed(), written.renewed()) };
    for &row in freed.iter().chain(renewed) {
        lod::forget_group(state, row);
    }
}

/// Every view's LOD input from the view table and the views' parameters; then the LOD groups written this frame (or,
/// `whole`, every live one). A group row the stage has no room for is refused by it.
fn feed_lod(state: &mut lod::LodState, frame: &FrameContext, whole: bool) {
    let (views, params) = (frame.scene.views(), frame.scene.view_params());
    // SAFETY: inside `plan`, after the scene published its tables; each column is read once at a time.
    unsafe {
        let flags = views.column(View::flags);
        let (eye, fov_y, ortho) = (
            params.column(ViewParams::eye),
            params.column(ViewParams::fov_y),
            params.column(ViewParams::ortho_half_height),
        );
        let (offset, parent) = (
            params.column(ViewParams::level_offset),
            params.column(ViewParams::lod_parent),
        );
        let (preview_group, preview_level) = (
            params.column(ViewParams::preview_group),
            params.column(ViewParams::preview_level),
        );
        for v in 0..view_rows(frame) {
            let input = lod::LodView {
                position: eye[v],
                fov_y: fov_y[v],
                ortho_half_height: ortho[v],
                orthographic: flags[v] & view_flags::ORTHOGRAPHIC != 0,
                persistent: flags[v] & view_flags::TRANSIENT == 0,
                level_offset: offset[v],
                parent: match parent[v] {
                    0 => lod::NO_PARENT,
                    n => n - 1,
                },
                preview_group: preview_group[v],
                preview_level: preview_level[v],
            };
            let _ = lod::set_view(state, v as u32, input);
        }
    }

    let table = frame.scene.lod_groups();
    let written = frame.scene.written(LodGroup::DESC.id);
    // SAFETY: as above; the written rows are this plan's.
    unsafe {
        let flags = table.column(LodGroup::flags);
        let (sphere, size, heights) = (
            table.column(LodGroup::sphere),
            table.column(LodGroup::size),
            table.column(LodGroup::heights),
        );
        let (count, force, fade) = (
            table.column(LodGroup::count),
            table.column(LodGroup::force_level),
            table.column(LodGroup::fade_duration),
        );
        let mut feed = |row: usize| {
            if flags
                .get(row)
                .is_some_and(|f| f & lod_group_flags::LIVE != 0)
            {
                let group = lod::LodGroup {
                    sphere: sphere[row],
                    size: size[row],
                    heights: heights[row],
                    count: count[row],
                    force_level: force[row],
                    fade_duration: fade[row],
                };
                let _ = lod::set_group(state, row as u32, &group);
            }
        };
        if whole || written.whole {
            (1..flags.len()).for_each(&mut feed);
        } else {
            written.rows().iter().for_each(|&row| feed(row as usize));
        }
    }
}

/// Every view's occlusion input from the view table and the views' parameters; then each drawable written this frame
/// (or, `whole`, every live one): its role, whether its bounds are known, and its occluder.
fn feed_occlusion(state: &mut occlusion::OcclusionState, frame: &FrameContext, whole: bool) {
    let (views, params) = (frame.scene.views(), frame.scene.view_params());
    // SAFETY: inside `plan`, after the scene published its tables; each column is read once at a time.
    unsafe {
        let flags = views.column(View::flags);
        let (eye, near, far) = (
            params.column(ViewParams::eye),
            params.column(ViewParams::near),
            params.column(ViewParams::far),
        );
        let (sx, sy) = (params.column(ViewParams::sx), params.column(ViewParams::sy));
        for v in 0..view_rows(frame) {
            let input = occlusion::OcclusionView {
                occlude: flags[v] & view_flags::OCCLUDE != 0
                    && flags[v] & view_flags::ORTHOGRAPHIC == 0,
                eye: eye[v],
                near: near[v],
                far: far[v],
                sx: sx[v],
                sy: sy[v],
            };
            let _ = occlusion::set_view(state, v as u32, input);
        }
    }

    let table = frame.scene.drawables();
    let written = frame.scene.written(Drawable::DESC.id);
    // SAFETY: as above; the written rows are this plan's.
    unsafe {
        let flags = table.column(Drawable::flags);
        let gens = table.column(Drawable::gen);
        let (role, occluder) = (
            table.column(Drawable::occlusion_role),
            table.column(Drawable::occluder),
        );
        let mut feed = |row: usize| {
            if flags
                .get(row)
                .is_some_and(|f| f & drawable_flags::LIVE != 0)
            {
                let input = occlusion::OcclusionRow {
                    role: role[row],
                    bounds: flags[row] & drawable_flags::BOUNDS_PENDING == 0,
                    occluder: occluder[row],
                };
                let _ = occlusion::set_row(state, handles::handle(row as u32, gens[row]), input);
            }
        };
        if whole || written.whole {
            (1..flags.len()).for_each(&mut feed);
        } else {
            written.rows().iter().for_each(|&row| feed(row as usize));
        }
    }
}

/// Each light row's word to the local caster lists, from its `SHADOW_*` flags and `shadow_caster_budget`. Every row
/// the stage holds, each frame (a freed row's columns are zero: no flag, no budget).
fn feed_local_casters(state: &mut casters::CastersState, frame: &FrameContext) {
    let table = frame.scene.lights();
    // SAFETY: inside `plan`, after the scene published its tables; each column is read once at a time.
    unsafe {
        let flags = table.column(Light::flags);
        let budget = table.column(Light::shadow_caster_budget);
        for (row, (&f, &b)) in flags.iter().zip(budget).enumerate() {
            let mut word = 0;
            if f & light_flags::SHADOW_SPLIT != 0 {
                word |= casters::local::SPLIT;
            }
            if f & light_flags::SHADOW_CLUSTERS != 0 {
                word |= casters::local::CLUSTERS;
            }
            if f & light_flags::SHADOW_LEFT != 0 {
                word |= casters::local::LEFT;
            }
            let _ = casters::set_local_light(state, row as u32, word, b);
        }
    }
}

/// `execute` (class A2): moves the device's asynchronous work along, draws the planned passes, and ends the device's
/// frame (a backend with a surface presents there). Returns the passes' status, or [`Status::Device`] when they
/// succeeded and ending the frame did not.
pub fn execute<D: Device>(core: &mut Core, device: &mut D) -> Status {
    device.poll();
    let status = passes::execute(&mut core.passes, &mut core.frame, device);
    // What the context pooled and nothing used for a few frames goes back to the device (C3). Nothing is made through
    // the context yet; a frame the host draws through the seams or the group call has no call here until the pass that
    // first uses the context moves onto it (C17).
    core.gpu.context.collect(device, gpu::KEEP_FRAMES);
    match device.frame_end() {
        Err(_) if status.is_ok() => Status::Device,
        _ => status,
    }
}

/// `execute_frame` (class A2; ADR 0834, seam T14): the core frame, drawn by the core alone. Moves the device's
/// asynchronous work along, runs the core frame's passes ([`passes::execute_core_frame`]: the graph, then geometry,
/// colour, tone map and present, finishing on present surface `surface`, 0 for none), lets the GPU context collect
/// what it pooled and nothing used, and ends the device's frame, which presents what the present pass acquired.
/// Returns the passes' status, or [`Status::Device`] when they succeeded and ending the frame did not.
///
/// **The frame's `plan` has run.** Until it has since the last [`frame_begin`], and after a refused one (R35), this
/// polls the device and answers [`Status::NotReady`]: no pass runs and the device's frame is not ended, because what
/// the stages published is the empty value, not this frame's.
///
/// Not called by the hybrid frame, whose [`execute`], [`execute_seam`] and [`execute_group`] it leaves as they are;
/// `render-wasm`'s `exports/graph.rs` calls it once C6 fills that file.
pub fn execute_frame<D: Device>(core: &mut Core, device: &mut D, surface: u32) -> Status {
    // the engine's kinds, a field of the passes' state the frame also borrows: taken for the frame, put back after
    let mut kinds = core.passes.take_kinds();
    let mut paged = passes::kinds::VirtualShadows::paged(&mut *kinds);
    let status = execute_frame_with(core, &mut paged, device, surface);
    core.passes.put_kinds(kinds);
    status
}

/// [`execute_frame`] with the table of kinds `kinds` (`passes::kinds`, CM3's seam S0c): the frame's draws are what
/// these kinds give and their passes run where the graph's order puts them. The engine's frame is this function
/// with the engine's own table ([`passes::kinds::BuiltIn`]); a table made elsewhere (other kinds before the
/// engine's, `passes::kinds::And`) is reserved by its maker (`Kinds::reserve`) and drawn the same way.
pub fn execute_frame_with<D: Device, K: passes::kinds::Kinds>(
    core: &mut Core,
    kinds: &mut K,
    device: &mut D,
    surface: u32,
) -> Status {
    device.poll();
    pass_times(core, device);
    // the shadow plan's caches hold nothing of a new device's maps: a device handed over without `device_attached`
    // is read by the next plan (this frame's cascade pass tells the plan what it could not draw or restore)
    core.frame.device_epoch = device.epoch();
    if !core.frame.planned {
        return Status::NotReady;
    }
    let Core {
        passes,
        graph,
        pipeline,
        gpu,
        frame,
        ..
    } = core;
    let status = passes::execute_core_frame_with(
        passes,
        kinds,
        graph,
        pipeline,
        &mut gpu.context,
        frame,
        device,
        surface,
    );
    // S1: the summary's `draw_calls` and `triangles` are the draws the passes just recorded; the host reads them again
    // at the address `plan()` returned, after this call
    frame.publish_summary();
    gpu.context.collect(device, gpu::KEEP_FRAMES);
    match device.frame_end() {
        Err(_) if status.is_ok() => Status::Device,
        _ => status,
    }
}

/// Moves the device's finished pass timings to the results ring, one `PassTime` each (C9): the pass's name and the
/// frame it was drawn in come from the timing's tag ([`passes::timing_tag`]), its time rounded to the microsecond. A
/// timing arrives a few frames after its pass, so `PassTime.frame` is older than this frame; the host groups by it.
/// Allocates nothing.
fn pass_times<D: Device>(core: &mut Core, device: &mut D) {
    let now = core.frame.settings.frame;
    let mut taken = [render_device::Timestamp::default(); 16];
    loop {
        let count = device.timestamps_take(&mut taken);
        for timing in &taken[..count] {
            let micros = timing.nanos.saturating_add(500) / 1000;
            core.frame.results.push(&render_abi::PassTime {
                pass_name: passes::timing_name(timing.tag),
                micros: u32::try_from(micros).unwrap_or(u32::MAX),
                frame: passes::timing_frame(timing.tag, now),
            });
        }
        if count < taken.len() {
            break;
        }
    }
}

/// `execute_seam` (class A2; ruling R49): moves the device's asynchronous work along, then draws the passes of seam
/// `seam` (`render_abi`'s `seam`) where the host's own frame has reached it. The frame's `plan` has run; the
/// device's frame is the host's, so nothing is ended or presented here. Returns the passes' status
/// ([`passes::execute_seam`]): [`Status::NotReady`] when the core drew nothing this frame and the host draws
/// instead.
///
/// `leave` (ruling R59): a mask of cascade layers (bit `n`: layer `n`) whose passes the core neither clears nor
/// draws in this seam, because the host's own pass draws them whole this frame. The host passes the same mask to
/// both seams of a frame; 0 draws every pass.
pub fn execute_seam<D: Device>(core: &mut Core, device: &mut D, seam: u32, leave: u32) -> Status {
    device.poll();
    core.frame.masks.seams = core.frame.masks.seams.saturating_add(1);
    passes::execute_seam(&mut core.passes, &mut core.frame, device, seam, leave)
}

/// `execute_group` (class A2; layout revision 7, `api-and-models.md` section 4.5, rulings R59 to R63): encodes the
/// pass rows of group `group` (`Pass.group`, `GROUP_DEPTH`) but those the host set in the masks block's `leave`, in
/// row order, into one command buffer, submits it, and sets `done` for each row it encoded. Returns `Ok`,
/// [`Status::Partial`] or [`Status::NotReady`] (section 4.5), [`Status::BadArgument`] for another group and
/// [`Status::Device`] when the device refused a call (`done` all clear).
///
/// A `leave` bit leaves its row's whole chain (the rows drawing into the same target); a chain the core can't
/// encode, or whose resources are not ready, is decided before anything is encoded and left to the host whole
/// (R62). Each call is one hand-over ([`SeamMasks::seams`]); each row encoded pushes a `PassTime` named by its
/// row's `key_hash`.
pub fn execute_group<D: Device>(core: &mut Core, device: &mut D, group: u32) -> Status {
    if group != u32::from(render_abi::tables::pass_group::DEPTH) {
        return Status::BadArgument;
    }
    device.poll();
    let mut masks = core::mem::take(&mut core.frame.masks);
    masks.seams = masks.seams.saturating_add(1);
    let (status, left) = {
        let (leave, done) = masks.halves();
        passes::execute_group(&mut core.passes, &mut core.frame, device, leave, done)
    };
    masks.left = left;
    core.frame.masks = masks;
    status
}
