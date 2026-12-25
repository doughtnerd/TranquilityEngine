//! A host for the batching stage's tests: it reserves a frame, writes batch, drawable and pass rows and the view
//! inputs the way the TypeScript feeds do (in place through `table_column_ptr`, with the dirty bit and the log for
//! the row tables, ruling R40), runs `plan`, and reads the pass ranges and the instance streams back from the same
//! columns, as far as the plan's summary counts. Nothing here reaches inside the core.

#![allow(dead_code)]

#[path = "../common/mod.rs"]
pub mod common;
pub mod seeded;
pub mod stages;

use render_abi::tables::{batch_flags, drawable_flags, pass_flags};
use render_abi::{Batch, Drawable, Instance, Pass, PassRange, ViewInputs};
use render_core::lod::LodOut;
use render_core::occlusion::OcclusionOut;
use render_core::{
    batch, cull, frame, scene, Capacities, Core, FrameSettings, PlanSummary, Status,
};

pub const DRAWABLE: u32 = 1;
pub const BATCH: u32 = 2;
pub const VIEW_INPUTS: u32 = 6;
pub const PASS: u32 = 8;
pub const RANGES: u32 = 10;
pub const INSTANCES: u32 = 13;

/// The batch table's one dirty group, `ALL`.
const BATCH_ALL: u8 = 1;

/// A drawable that is drawn: `live` and `visible`.
pub const DRAWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE;
/// A drawn drawable that can crossfade and casts.
pub const FADES: u16 = DRAWN | drawable_flags::FADE | drawable_flags::CAST_SHADOW;
/// A thin batch that draws.
pub const THIN: u16 = batch_flags::LIVE | batch_flags::THIN;
/// A row with no visibility slot.
pub const NO_SLOT: u32 = 0xFFFF_FFFF;
/// A view input's level for a culled row, for no outgoing level, and for a row that does not cast.
pub const NONE: u8 = 255;

pub const KIND_VIEW: u8 = 0;
pub const KIND_CASTERS: u8 = 1;
pub const KIND_CASCADE: u8 = 2;
pub const SEEN_ONLY: u16 = pass_flags::SEEN_ONLY;
pub const CLUSTERS: u16 = pass_flags::CLUSTERS;

/// Capacities for `drawables` objects in `batches` batches, drawn by `passes` passes of `views` views with `slots`
/// visibility slots each, with room for `instances` instances in `ranges` ranges.
pub fn capacities(
    drawables: u32,
    batches: u32,
    views: u32,
    passes: u32,
    slots: u32,
    instances: u32,
    ranges: u32,
) -> Capacities {
    Capacities {
        drawables: drawables + 1,
        batches: batches + 1,
        views,
        passes,
        vis_slots: slots,
        instances,
        ranges,
        log_rows: drawables + 1,
        ..Capacities::default()
    }
}

/// One slot of a view's inputs.
#[derive(Clone, Copy, Debug)]
pub struct Input {
    pub levels: u8,
    pub hidden: u8,
    pub fade_levels: u8,
    pub caster_levels: u8,
    pub fade: f32,
}

impl Input {
    /// Seen at `level`, steady, casting at level 0.
    pub fn at(level: u8) -> Input {
        Input {
            levels: level,
            hidden: 0,
            fade_levels: NONE,
            caster_levels: 0,
            fade: 0.0,
        }
    }

    /// Seen at `level`, fading from `from` with the incoming copy's value `fade`.
    pub fn fading(level: u8, from: u8, fade: f32) -> Input {
        Input {
            fade_levels: from,
            fade,
            ..Input::at(level)
        }
    }

    pub fn hidden(self, hidden: u8) -> Input {
        Input { hidden, ..self }
    }

    pub fn casting(self, caster_levels: u8) -> Input {
        Input {
            caster_levels,
            ..self
        }
    }
}

/// One row of table 10 as the host reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Range {
    pub pass: u16,
    pub flags: u16,
    pub batch: u32,
    pub first: u32,
    pub count: u32,
}

/// One instance as a test names it: its drawable and its fade value.
pub type Listed = (u32, f32);

pub struct Host {
    pub core: Core,
    pub capacities: Capacities,
    pub views: u16,
    pub passes: u16,
    frame: u32,
    made: u32,
}

impl Host {
    /// A host whose first `frame_begin` succeeded.
    pub fn new(capacities: Capacities, views: u16, passes: u16) -> Host {
        let mut host = Host {
            core: common::core(),
            capacities,
            views,
            passes,
            frame: 0,
            made: 0,
        };
        host.begin();
        host
    }

    pub fn begin_with(&mut self, flags: u32) -> Status {
        self.frame += 1;
        let settings = FrameSettings {
            frame: self.frame,
            flags,
            view_count: self.views,
            pass_count: self.passes,
            ..FrameSettings::default()
        };
        frame::frame_begin(&mut self.core, &self.capacities, &settings)
    }

    pub fn begin(&mut self) {
        assert_eq!(self.begin_with(0), Status::Ok);
    }

    pub fn plan(&mut self) -> PlanSummary {
        *frame::plan(&mut self.core)
    }

    /// `plan` as `frame::plan` runs it as far as batching, with `lod` and `occlusion` as what the level-of-detail
    /// and occlusion stages publish (tasks B4 and B5; their stubs publish the defaults until then): the scene, the
    /// cull, then batching, through each stage's `run` and the frame they share. Returns the summary's lists' counts.
    /// The columns `lod` and `occlusion` name must stay where they are until the next `frame_begin`.
    pub fn plan_with(&mut self, lod: LodOut, occlusion: OcclusionOut) -> (u32, u32) {
        let core = &mut self.core;
        let settings = core.frame.settings;
        core.frame.summary = PlanSummary {
            frame: settings.frame,
            view_count: u32::from(settings.view_count),
            pass_count: u32::from(settings.pass_count),
            ..PlanSummary::default()
        };
        scene::run(&mut core.scene, &mut core.frame);
        cull::run(&mut core.cull, &mut core.frame);
        core.frame.occlusion = occlusion;
        core.frame.lod = lod;
        batch::run(&mut core.batch, &mut core.frame);
        (
            core.frame.summary.range_count,
            core.frame.summary.instance_count,
        )
    }

    /// `plan`, then the next frame's `frame_begin`: the tables' addresses hold until then, so read before the call
    /// after this one that writes.
    pub fn frame(&mut self) -> PlanSummary {
        let summary = self.plan();
        self.begin();
        summary
    }

    fn write<T>(&mut self, table: u32, column: usize, handle: u32, value: T, group: u8) {
        let log_rows = self.capacities.log_rows;
        common::write(
            &mut self.core,
            table,
            column,
            common::row(handle),
            value,
            group,
            log_rows,
        );
    }

    /// A new batch row with `flags` beside `live` and `thin`. Returns its handle; its row is `row(handle)`.
    pub fn batch(&mut self, flags: u16) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, BATCH);
        assert_ne!(handle, 0, "no batch row left");
        self.set_batch_flags(handle, THIN | flags);
        handle
    }

    /// A new batch with `flags` and its fading twin (the same flags and `fade`), as the mesh feed makes them.
    pub fn fading_batch(&mut self, flags: u16) -> (u32, u32) {
        let batch = self.batch(flags);
        let twin = self.batch(flags | batch_flags::FADE);
        self.set_fade_batch(batch, twin);
        (batch, twin)
    }

    pub fn set_batch_flags(&mut self, batch: u32, flags: u16) {
        self.write(BATCH, Batch::flags.index(), batch, flags, BATCH_ALL);
    }

    pub fn set_fade_batch(&mut self, batch: u32, twin: u32) {
        let twin = common::row(twin) as u32;
        self.write(BATCH, Batch::fade_batch.index(), batch, twin, BATCH_ALL);
    }

    /// A new drawable with `flags`, in every layer, with no visibility slot, drawing `batch` at every level and
    /// casting with it, at `world`. Its `sort_id` counts the drawables made, as the mesh feed's does.
    pub fn drawable(&mut self, flags: u16, batch: u32, world: [f32; 16]) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, DRAWABLE);
        assert_ne!(handle, 0, "no drawable row left");
        self.made += 1;
        let made = self.made;
        self.set_flags(handle, flags);
        self.set_layers(handle, 0xFFFF_FFFF);
        self.set_slot(handle, NO_SLOT);
        self.set_sort_id(handle, made);
        self.set_levels(handle, [batch; 8]);
        self.set_casters(handle, [batch; 8]);
        self.set_world(handle, world);
        handle
    }

    pub fn set_flags(&mut self, handle: u32, flags: u16) {
        let group = common::group("FLAGS");
        self.write(DRAWABLE, Drawable::flags.index(), handle, flags, group);
    }

    pub fn set_layers(&mut self, handle: u32, layers: u32) {
        let group = common::group("FLAGS");
        self.write(
            DRAWABLE,
            Drawable::layer_mask.index(),
            handle,
            layers,
            group,
        );
    }

    pub fn set_slot(&mut self, handle: u32, slot: u32) {
        let group = common::group("FLAGS");
        self.write(DRAWABLE, Drawable::vis_slot.index(), handle, slot, group);
    }

    pub fn set_sort_id(&mut self, handle: u32, sort_id: u32) {
        let group = common::group("FLAGS");
        self.write(DRAWABLE, Drawable::sort_id.index(), handle, sort_id, group);
    }

    /// The batch of each level, by handle (0: none).
    pub fn set_levels(&mut self, handle: u32, batches: [u32; 8]) {
        self.set_level_rows(handle, batches.map(|batch| common::row(batch) as u32));
    }

    /// The batch row of each level, as the column holds it.
    pub fn set_level_rows(&mut self, handle: u32, rows: [u32; 8]) {
        let group = common::group("MESH");
        self.write(DRAWABLE, Drawable::level_batch.index(), handle, rows, group);
    }

    /// The batch each level casts with, by handle (0: none).
    pub fn set_casters(&mut self, handle: u32, batches: [u32; 8]) {
        self.set_caster_rows(handle, batches.map(|batch| common::row(batch) as u32));
    }

    /// The batch row each level casts with, as the column holds it.
    pub fn set_caster_rows(&mut self, handle: u32, rows: [u32; 8]) {
        let group = common::group("MESH");
        self.write(
            DRAWABLE,
            Drawable::caster_batch.index(),
            handle,
            rows,
            group,
        );
    }

    pub fn set_world(&mut self, handle: u32, world: [f32; 16]) {
        let group = common::group("TRANSFORM");
        self.write(DRAWABLE, Drawable::world.index(), handle, world, group);
    }

    pub fn set_params(&mut self, handle: u32, params: [f32; 16]) {
        let group = common::group("PARAMS");
        self.write(DRAWABLE, Drawable::params.index(), handle, params, group);
    }

    pub fn free(&mut self, handle: u32) {
        scene::free(&mut self.core.scene, DRAWABLE, handle);
    }

    /// Pass row `pass`: its kind, flags, view row and layers. A list of the frame, like the view rows: no log.
    pub fn pass(&mut self, pass: usize, kind: u8, flags: u16, view: u16, layers: u32) {
        // SAFETY (each write): `cell` checked the row.
        unsafe {
            common::cell::<u8>(&mut self.core, PASS, Pass::kind.index(), pass).write(kind);
            common::cell::<u16>(&mut self.core, PASS, Pass::flags.index(), pass).write(flags);
            common::cell::<u16>(&mut self.core, PASS, Pass::view.index(), pass).write(view);
            common::cell::<u16>(&mut self.core, PASS, Pass::layer_mask_lo.index(), pass)
                .write(layers as u16);
            common::cell::<u16>(&mut self.core, PASS, Pass::layer_mask_hi.index(), pass)
                .write((layers >> 16) as u16);
        }
    }

    /// Slot `slot` of view `view`'s block of the inputs.
    pub fn input(&mut self, view: usize, slot: u32, input: Input) {
        let at = view * self.capacities.vis_slots as usize + slot as usize;
        let table = VIEW_INPUTS;
        // SAFETY (each write): `cell` checked the row.
        unsafe {
            common::cell::<u8>(&mut self.core, table, ViewInputs::levels.index(), at)
                .write(input.levels);
            common::cell::<u8>(&mut self.core, table, ViewInputs::hidden.index(), at)
                .write(input.hidden);
            common::cell::<u8>(&mut self.core, table, ViewInputs::fade_levels.index(), at)
                .write(input.fade_levels);
            common::cell::<u8>(&mut self.core, table, ViewInputs::caster_levels.index(), at)
                .write(input.caster_levels);
            common::cell::<f32>(&mut self.core, table, ViewInputs::fade.index(), at)
                .write(input.fade);
        }
    }

    /// Table 10 as far as the last plan's summary counts.
    pub fn ranges(&mut self) -> Vec<Range> {
        let count = self.core.frame.summary.range_count as usize;
        (0..count)
            .map(|at| Range {
                pass: common::read(&mut self.core, RANGES, PassRange::pass.index(), at),
                flags: common::read(&mut self.core, RANGES, PassRange::flags.index(), at),
                batch: common::read(&mut self.core, RANGES, PassRange::batch.index(), at),
                first: common::read(&mut self.core, RANGES, PassRange::first.index(), at),
                count: common::read(&mut self.core, RANGES, PassRange::count.index(), at),
            })
            .collect()
    }

    /// The range of pass row `pass` and the batch `batch` names, if the pass has one.
    pub fn range(&mut self, pass: u16, batch: u32) -> Option<Range> {
        let batch = common::row(batch) as u32;
        self.ranges()
            .into_iter()
            .find(|range| range.pass == pass && range.batch == batch)
    }

    pub fn inst_row(&mut self, at: u32) -> u32 {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_row.index(),
            at as usize,
        )
    }

    pub fn inst_fade(&mut self, at: u32) -> f32 {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_fade.index(),
            at as usize,
        )
    }

    /// Entry `at` of `inst_from` (layout revision 4).
    pub fn inst_from(&mut self, at: u32) -> u32 {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_from.index(),
            at as usize,
        )
    }

    /// Entry `at` of `inst_run` (layout revision 4).
    pub fn inst_run(&mut self, at: u32) -> u32 {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_run.index(),
            at as usize,
        )
    }

    /// Writes `value` over entry `at` of the world stream. The streams are the core's to write: a test marks an
    /// entry to see whether a later frame wrote it again.
    pub fn mark_world(&mut self, at: u32, value: [f32; 16]) {
        let cell = common::cell::<[f32; 16]>(
            &mut self.core,
            INSTANCES,
            Instance::inst_world.index(),
            at as usize,
        );
        // SAFETY: `cell` checked the entry.
        unsafe { cell.write(value) };
    }

    pub fn inst_world(&mut self, at: u32) -> [f32; 16] {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_world.index(),
            at as usize,
        )
    }

    pub fn inst_prev(&mut self, at: u32) -> [f32; 16] {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_prev.index(),
            at as usize,
        )
    }

    pub fn inst_st(&mut self, at: u32) -> [f32; 4] {
        common::read(
            &mut self.core,
            INSTANCES,
            Instance::inst_st.index(),
            at as usize,
        )
    }

    /// The drawable rows of the range of `pass` and `batch`, in the range's order; empty when the pass has none.
    pub fn rows_of(&mut self, pass: u16, batch: u32) -> Vec<u32> {
        let Some(range) = self.range(pass, batch) else {
            return Vec::new();
        };
        (range.first..range.first + range.count)
            .map(|at| self.inst_row(at))
            .collect()
    }

    /// The instances of the range of `pass` and `batch`, each as its drawable row and its fade value.
    pub fn listed(&mut self, pass: u16, batch: u32) -> Vec<Listed> {
        let Some(range) = self.range(pass, batch) else {
            return Vec::new();
        };
        (range.first..range.first + range.count)
            .map(|at| (self.inst_row(at), self.inst_fade(at)))
            .collect()
    }

    /// Every range of pass row `pass`, as its batch row and its drawable rows.
    pub fn pass_lists(&mut self, pass: u16) -> Vec<(u32, Vec<u32>)> {
        self.ranges()
            .into_iter()
            .filter(|range| range.pass == pass)
            .map(|range| {
                let rows = (range.first..range.first + range.count)
                    .map(|at| self.inst_row(at))
                    .collect();
                (range.batch, rows)
            })
            .collect()
    }
}

/// A handle's row, as the lists name it.
pub fn row(handle: u32) -> u32 {
    common::row(handle) as u32
}

/// The column-major matrix that only moves by `x, y, z`.
pub fn translation(x: f32, y: f32, z: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0;
    m[15] = 1.0;
    m[12] = x;
    m[13] = y;
    m[14] = z;
    m
}

/// A fixed sequence of numbers in 0..1 (the Park-Miller generator `casterCulling.test.ts` uses).
pub struct Sequence(u64);

impl Sequence {
    pub fn new(seed: u64) -> Sequence {
        Sequence(seed)
    }

    pub fn next(&mut self) -> f32 {
        self.0 = self.0 * 16807 % 2147483647;
        (self.0 as f64 / 2147483647.0) as f32
    }

    /// A whole number in `0..below`.
    pub fn below(&mut self, below: u32) -> u32 {
        ((self.next() * below as f32) as u32).min(below - 1)
    }
}
