//! A host for the casters stage's tests. Batching (task P4b) is not built, so this host does what batching will: after
//! the scene's and the cull's stages it writes a view pass's and the casters pass's ranges (table 10) and stream
//! entries (table 13) through the addresses `table_column_ptr` gives, publishes them as `BatchOut` (ruling R46), and
//! runs `casters::run`. Rows are written as the TypeScript writer writes them (in place, with the dirty bit and the
//! log, R40); the caster rows, the moved list and the cascade passes' ranges are read back from the same columns.
//! Nothing here reaches inside the stage.

#![allow(dead_code)]

#[path = "../cull_host/mod.rs"]
pub mod cull_host;

use cull_host::common;
use render_abi::tables::{batch_flags, material_flags, mesh_flags};
use render_abi::{
    drawable_flags, frame_flags, Batch, CascadeView, Caster, Drawable, Instance, Light, Material,
    Mesh, Moved, Pass, PassRange, Submesh,
};
use render_core::batch::{BatchOut, PassSpan};
use render_core::casters::{CastersOut, LocalFace, LocalRange};
use render_core::{
    casters, cull, frame, lights, scene, Capacities, Core, FrameSettings, PlanSummary, Stage,
    Status,
};

pub const DRAWABLE: u32 = 1;
pub const BATCH: u32 = 2;
pub const MESH: u32 = 3;
pub const SUBMESH: u32 = 4;
pub const MATERIAL: u32 = 5;
pub const PASS: u32 = 8;
pub const CASCADE: u32 = 9;
pub const RANGES: u32 = 10;
pub const CASTERS: u32 = 11;
pub const MOVED: u32 = 12;
pub const INSTANCES: u32 = 13;
pub const LIGHT: u32 = 14;

/// The one dirty group of the batch, mesh, submesh and material tables.
const ALL: u8 = 1;

pub const KIND_VIEW: u8 = 0;
pub const KIND_CASTERS: u8 = 1;
pub const KIND_CASCADE: u8 = 2;

/// A drawable that casts.
pub const CASTS: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CAST_SHADOW;

/// Capacities for `drawables` casting objects in `batches` batches: `casters` caster rows, `ranges` range rows and
/// `instances` stream entries. Each row table has its null row besides.
pub fn capacities(
    drawables: u32,
    batches: u32,
    casters: u32,
    ranges: u32,
    instances: u32,
) -> Capacities {
    Capacities {
        drawables: drawables + 1,
        batches: batches + 1,
        meshes: batches + 2,
        submeshes: 4 * batches + 2,
        materials: batches + 2,
        passes: 16,
        cascades: 8,
        instances,
        ranges,
        casters,
        log_rows: drawables + 1,
        ..Capacities::default()
    }
}

/// A pass row.
#[derive(Clone, Copy)]
pub struct PassRow {
    pub kind: u8,
    pub which: u8,
    pub flags: u16,
    pub view: u16,
}

/// A cascade view: its planes (four numbers each, inwards) and its small-caster rule.
#[derive(Clone)]
pub struct Cascade {
    pub planes: Vec<f32>,
    pub size: [f32; 4],
}

/// A caster row as the feed reads it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Row {
    pub id: u32,
    pub drawable: u32,
    pub submesh: u16,
    pub flags: u16,
    pub instance: u32,
    pub bounds: [f32; 6],
    pub version: u32,
    pub batch: u32,
}

/// A row of the pass ranges.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Range {
    pub pass: u16,
    pub flags: u16,
    pub batch: u32,
    pub first: u32,
    pub count: u32,
}

fn wall() -> u64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_micros() as u64
}

pub struct Host {
    pub core: Core,
    pub capacities: Capacities,
    /// `FrameSettings.settle_frames`.
    pub settle: u16,
    /// `FrameSettings.flags`.
    pub flags: u32,
    /// `FrameSettings.render_origin`.
    pub origin: [f64; 3],
    /// `FrameSettings.shadow_quality` (read by the light stage and the local lights' lists, task C18).
    pub shadow_quality: u8,
    /// The pass rows: a view pass and the casters pass, then what the test adds.
    pub passes: Vec<PassRow>,
    pub cascades: Vec<Cascade>,
    /// What batching says of itself.
    pub batch_truncated: bool,
    /// The drawables the view pass draws (one range of batch row 1), ahead of the casters pass in both lists.
    lead: Vec<u32>,
    /// The casting drawables: handle and batch handle.
    casting: Vec<(u32, u32)>,
    spans: Vec<PassSpan>,
    frame: u32,
}

impl Host {
    pub fn new(capacities: Capacities) -> Host {
        Host::with(common::core(), capacities)
    }

    /// A host whose core reads a real clock, for a test that prints a stage timer.
    pub fn timed(capacities: Capacities) -> Host {
        Host::with(Core::new(&[], wall).unwrap(), capacities)
    }

    fn with(core: Core, capacities: Capacities) -> Host {
        Host {
            core,
            capacities,
            settle: 0,
            flags: frame_flags::CASTER_FEED,
            origin: [0.0; 3],
            shadow_quality: 0,
            passes: vec![
                PassRow {
                    kind: KIND_VIEW,
                    which: 0,
                    flags: 0,
                    view: 0,
                },
                PassRow {
                    kind: KIND_CASTERS,
                    which: 0,
                    flags: 0,
                    view: 0,
                },
            ],
            cascades: Vec::new(),
            batch_truncated: false,
            lead: Vec::new(),
            casting: Vec::new(),
            spans: Vec::new(),
            frame: 0,
        }
    }

    /// `frame_begin`, then the pass rows and the cascade views, which the host writes every frame.
    pub fn begin(&mut self) {
        assert_eq!(self.try_begin(), Status::Ok);
    }

    pub fn try_begin(&mut self) -> Status {
        self.frame += 1;
        let settings = FrameSettings {
            frame: self.frame,
            flags: self.flags,
            pass_count: self.passes.len() as u16,
            cascade_count: self.cascades.len() as u16,
            render_origin: self.origin,
            settle_frames: self.settle,
            shadow_quality: self.shadow_quality,
            ..FrameSettings::default()
        };
        let status = frame::frame_begin(&mut self.core, &self.capacities, &settings);
        if !status.is_ok() {
            return status;
        }
        for (row, pass) in self.passes.clone().into_iter().enumerate() {
            self.put(PASS, Pass::kind.index(), row, pass.kind);
            self.put(PASS, Pass::which.index(), row, pass.which);
            self.put(PASS, Pass::flags.index(), row, pass.flags);
            self.put(PASS, Pass::view.index(), row, pass.view);
        }
        for (row, cascade) in self.cascades.clone().into_iter().enumerate() {
            let mut planes = [0.0f32; 64];
            planes[..cascade.planes.len()].copy_from_slice(&cascade.planes);
            self.put(
                CASCADE,
                CascadeView::plane_count.index(),
                row,
                (cascade.planes.len() / 4) as u8,
            );
            self.put(CASCADE, CascadeView::planes.index(), row, planes);
            self.put(CASCADE, CascadeView::caster_size.index(), row, cascade.size);
        }
        status
    }

    /// A cascade pass over cascade view `view`.
    pub fn cascade_pass(&mut self, view: u16, which: u8, flags: u16) -> usize {
        self.passes.push(PassRow {
            kind: KIND_CASCADE,
            which,
            flags,
            view,
        });
        self.passes.len() - 1
    }

    /// A value in place, with no dirty bit and no log (the tables that have none, and the lists).
    fn put<T>(&mut self, table: u32, column: usize, row: usize, value: T) {
        // SAFETY: `cell` checked the row.
        unsafe { common::cell::<T>(&mut self.core, table, column, row).write(value) };
    }

    fn get<T: Copy>(&mut self, table: u32, column: usize, row: usize) -> T {
        common::read(&mut self.core, table, column, row)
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

    fn alloc(&mut self, table: u32) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, table);
        assert_ne!(handle, 0, "no row left in table {table}");
        handle
    }

    /// A new mesh whose local box is `local`, with the flags `flags` besides `live`.
    pub fn mesh(&mut self, local: [f32; 6], flags: u16) -> u32 {
        let handle = self.alloc(MESH);
        self.write(
            MESH,
            Mesh::flags.index(),
            handle,
            mesh_flags::LIVE | flags,
            ALL,
        );
        self.set_local(handle, local);
        handle
    }

    pub fn set_local(&mut self, mesh: u32, local: [f32; 6]) {
        self.write(MESH, Mesh::local_bounds.index(), mesh, local, ALL);
    }

    /// A new material: its surface, and its flags.
    pub fn material(&mut self, surface: u8, flags: u8) -> u32 {
        let handle = self.alloc(MATERIAL);
        self.set_material(handle, surface, flags);
        handle
    }

    pub fn set_material(&mut self, material: u32, surface: u8, flags: u8) {
        self.write(MATERIAL, Material::surface.index(), material, surface, ALL);
        self.write(MATERIAL, Material::flags.index(), material, flags, ALL);
    }

    /// New submesh rows next to each other, one for each material slot of `slots`; the first one's row.
    pub fn submeshes(&mut self, slots: &[u16]) -> u32 {
        let mut first = 0;
        for (i, &slot) in slots.iter().enumerate() {
            let handle = self.alloc(SUBMESH);
            let row = common::row(handle) as u32;
            if i == 0 {
                first = row;
            }
            assert_eq!(
                row,
                first + i as u32,
                "the submesh rows are not next to each other"
            );
            self.write(SUBMESH, Submesh::material_slot.index(), handle, slot, ALL);
        }
        first
    }

    /// A new batch that casts, with the flags `flags` besides: `mesh` drawn with `material`, `count` submeshes from
    /// submesh row `first`.
    pub fn batch(&mut self, flags: u16, mesh: u32, material: u32, first: u32, count: u16) -> u32 {
        let handle = self.alloc(BATCH);
        let flags = batch_flags::LIVE | batch_flags::CAST_SHADOW | flags;
        self.write(BATCH, Batch::flags.index(), handle, flags, ALL);
        self.write(BATCH, Batch::mesh.index(), handle, mesh, ALL);
        self.write(BATCH, Batch::material.index(), handle, material, ALL);
        self.write(BATCH, Batch::submesh_first.index(), handle, first, ALL);
        self.write(BATCH, Batch::submesh_count.index(), handle, count, ALL);
        handle
    }

    /// A batch of one submesh with an opaque material that casts, for a mesh whose local box is `local`.
    pub fn plain_batch(&mut self, local: [f32; 6]) -> u32 {
        let mesh = self.mesh(local, 0);
        let material = self.material(0, material_flags::CASTS);
        let first = self.submeshes(&[0]);
        self.batch(0, mesh, material, first, 1)
    }

    pub fn set_batch_flags(&mut self, batch: u32, flags: u16) {
        let flags = batch_flags::LIVE | batch_flags::CAST_SHADOW | flags;
        self.write(BATCH, Batch::flags.index(), batch, flags, ALL);
    }

    /// The mesh a batch draws.
    pub fn mesh_of(&mut self, batch: u32) -> u32 {
        self.get(BATCH, Batch::mesh.index(), common::row(batch))
    }

    /// A new drawable of `batch`'s mesh at `world` that casts with `batch`, with the flags `flags` besides.
    pub fn caster(&mut self, batch: u32, world: [f32; 16], flags: u16) -> u32 {
        let handle = self.alloc(DRAWABLE);
        let mesh = self.mesh_of(batch);
        self.set_flags(handle, CASTS | flags);
        self.write(
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
        self.set_world(handle, world);
        self.casting.push((handle, batch));
        handle
    }

    pub fn set_flags(&mut self, handle: u32, flags: u16) {
        self.write(
            DRAWABLE,
            Drawable::flags.index(),
            handle,
            flags,
            common::group("FLAGS"),
        );
    }

    pub fn set_world(&mut self, handle: u32, world: [f32; 16]) {
        self.write(
            DRAWABLE,
            Drawable::world.index(),
            handle,
            world,
            common::group("TRANSFORM"),
        );
    }

    /// The drawable casts with another batch from now on (another caster level).
    pub fn recast(&mut self, handle: u32, batch: u32) {
        let mesh = self.mesh_of(batch);
        self.write(
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
        for entry in &mut self.casting {
            if entry.0 == handle {
                entry.1 = batch;
            }
        }
    }

    /// The drawable stops casting; its row lives on.
    pub fn stop(&mut self, handle: u32) {
        self.casting.retain(|entry| entry.0 != handle);
    }

    /// The drawable casts again with `batch`.
    pub fn resume(&mut self, handle: u32, batch: u32) {
        self.casting.push((handle, batch));
    }

    pub fn free(&mut self, handle: u32) {
        self.stop(handle);
        self.lead.retain(|&lead| lead != handle);
        scene::free(&mut self.core.scene, DRAWABLE, handle);
    }

    /// The view pass draws `handle` too, so the casters pass does not start the lists.
    pub fn lead(&mut self, handle: u32) {
        self.lead.push(handle);
    }

    fn entry(&mut self, at: usize, drawable: usize) {
        let world: [f32; 16] = self.get(DRAWABLE, Drawable::world.index(), drawable);
        let prev: [f32; 16] = self.get(DRAWABLE, Drawable::prev_world.index(), drawable);
        self.put(INSTANCES, Instance::inst_world.index(), at, world);
        self.put(INSTANCES, Instance::inst_prev.index(), at, prev);
        self.put(
            INSTANCES,
            Instance::inst_fade.index(),
            at,
            0.25 + drawable as f32,
        );
        self.put(
            INSTANCES,
            Instance::inst_st.index(),
            at,
            [drawable as f32, 1.0, 2.0, 3.0],
        );
        self.put(INSTANCES, Instance::inst_row.index(), at, drawable as u32);
    }

    fn range(&mut self, at: usize, pass: u16, batch: u32, first: u32, count: u32) {
        self.put(RANGES, PassRange::pass.index(), at, pass);
        self.put(RANGES, PassRange::flags.index(), at, 0u16);
        self.put(RANGES, PassRange::batch.index(), at, batch);
        self.put(RANGES, PassRange::first.index(), at, first);
        self.put(RANGES, PassRange::count.index(), at, count);
    }

    /// The stages before the casters, and what batching will publish: the view pass's range, then the casters
    /// pass's, sorted by batch row and inside one by drawable row.
    pub fn prepare(&mut self) {
        let settings = self.core.frame.settings;
        self.core.frame.summary = PlanSummary {
            frame: settings.frame,
            view_count: u32::from(settings.view_count),
            pass_count: u32::from(settings.pass_count),
            ..PlanSummary::default()
        };
        scene::run(&mut self.core.scene, &mut self.core.frame);
        cull::run(&mut self.core.cull, &mut self.core.frame);

        self.spans.clear();
        self.spans.resize(self.passes.len(), PassSpan::default());
        let (mut ranges, mut entries) = (0usize, 0usize);
        if !self.lead.is_empty() {
            let lead = self.lead.clone();
            self.range(0, 0, 1, 0, lead.len() as u32);
            for &handle in &lead {
                self.entry(entries, common::row(handle));
                entries += 1;
            }
            ranges = 1;
            self.spans[0] = PassSpan {
                first_range: 0,
                ranges: 1,
                first_instance: 0,
                instances: entries as u32,
            };
        }
        let mut casting: Vec<(u32, u32)> = self
            .casting
            .iter()
            .map(|&(handle, batch)| (common::row(batch) as u32, common::row(handle) as u32))
            .collect();
        casting.sort_unstable();
        let pass = self
            .passes
            .iter()
            .position(|pass| pass.kind == KIND_CASTERS);
        if let Some(pass) = pass {
            let mut span = PassSpan {
                first_range: ranges as u32,
                ranges: 0,
                first_instance: entries as u32,
                instances: casting.len() as u32,
            };
            let mut at = 0;
            while at < casting.len() {
                let batch = casting[at].0;
                let count = casting[at..]
                    .iter()
                    .take_while(|entry| entry.0 == batch)
                    .count();
                self.range(ranges, pass as u16, batch, entries as u32, count as u32);
                for &(_, drawable) in &casting[at..at + count] {
                    self.entry(entries, drawable as usize);
                    entries += 1;
                }
                ranges += 1;
                span.ranges += 1;
                at += count;
            }
            self.spans[pass] = span;
        }
        // SAFETY: the spans stay where they are until the next `prepare`, which follows the next `frame_begin`.
        self.core.frame.batch = unsafe {
            BatchOut::new(
                ranges as u32,
                entries as u32,
                self.batch_truncated,
                &self.spans,
            )
        };
    }

    /// The casters stage, alone.
    pub fn stage(&mut self) -> CastersOut {
        casters::run(&mut self.core.casters, &mut self.core.frame);
        self.core.frame.casters
    }

    /// The frame's plan as far as the casters stage.
    pub fn run(&mut self) -> CastersOut {
        self.prepare();
        self.stage()
    }

    /// A new light row (table 14), as the lighting writer writes it: its kind, flags, layers, position and range,
    /// direction, and a spot light's whole cone angle.
    pub fn light(
        &mut self,
        kind: u8,
        flags: u16,
        layers: u32,
        position_range: [f32; 4],
        direction: [f32; 4],
        angle: f32,
    ) -> u32 {
        let handle = self.alloc(LIGHT);
        self.write(LIGHT, Light::kind.index(), handle, kind, ALL);
        self.set_light_flags(handle, flags);
        self.write(LIGHT, Light::layer_mask.index(), handle, layers, ALL);
        self.set_light_at(handle, position_range);
        self.write(LIGHT, Light::direction.index(), handle, direction, ALL);
        self.write(
            LIGHT,
            Light::spot_angles.index(),
            handle,
            [angle, angle],
            ALL,
        );
        handle
    }

    pub fn set_light_flags(&mut self, light: u32, flags: u16) {
        self.write(LIGHT, Light::flags.index(), light, flags, ALL);
    }

    pub fn set_light_at(&mut self, light: u32, position_range: [f32; 4]) {
        self.write(
            LIGHT,
            Light::position_range.index(),
            light,
            position_range,
            ALL,
        );
    }

    /// The light's row is freed, as the lighting writer frees it: its flags cleared, then the row.
    pub fn free_light(&mut self, light: u32) {
        self.set_light_flags(light, 0);
        scene::free(&mut self.core.scene, LIGHT, light);
    }

    /// The frame's plan as far as the casters stage, with the light stage between batching and the casters (the
    /// frame's order).
    pub fn lit_run(&mut self) -> CastersOut {
        self.prepare();
        lights::run(&mut self.core.lights, &mut self.core.frame);
        self.stage()
    }

    /// `begin`, `write`, `lit_run`.
    pub fn lit_frame(&mut self, write: impl FnOnce(&mut Host)) -> CastersOut {
        self.begin();
        write(self);
        self.lit_run()
    }

    /// The frame's local face lists: each face, its ranges, and its instances' stream entries.
    pub fn local(&self) -> Vec<(LocalFace, Vec<LocalRange>, Vec<u32>)> {
        let out = self.core.frame.casters.local;
        // SAFETY: read after the plan that published it, before the next `frame_begin`.
        let (faces, ranges, entries) =
            unsafe { (out.faces.get(), out.ranges.get(), out.entries.get()) };
        faces
            .iter()
            .map(|face| {
                let r =
                    &ranges[face.first_range as usize..(face.first_range + face.ranges) as usize];
                let e =
                    &entries[face.first_entry as usize..(face.first_entry + face.entries) as usize];
                (*face, r.to_vec(), e.to_vec())
            })
            .collect()
    }

    /// `begin`, `write`, `run`.
    pub fn frame(&mut self, write: impl FnOnce(&mut Host)) -> CastersOut {
        self.begin();
        write(self);
        self.run()
    }

    pub fn summary(&self) -> PlanSummary {
        self.core.frame.summary
    }

    /// The casters stage's timer of the last frame, in microseconds of the core's clock.
    pub fn stage_micros(&self) -> u32 {
        self.core.frame.summary.stage_us[Stage::Casters as usize]
    }

    /// The frame's caster rows.
    pub fn rows(&mut self) -> Vec<Row> {
        let count = self.core.frame.casters.casters as usize;
        (0..count)
            .map(|at| Row {
                id: self.get(CASTERS, Caster::caster_id.index(), at),
                drawable: self.get(CASTERS, Caster::drawable.index(), at),
                submesh: self.get(CASTERS, Caster::submesh.index(), at),
                flags: self.get(CASTERS, Caster::flags.index(), at),
                instance: self.get(CASTERS, Caster::instance.index(), at),
                bounds: self.get(CASTERS, Caster::bounds.index(), at),
                version: self.get(CASTERS, Caster::version.index(), at),
                batch: self.get(CASTERS, Caster::batch.index(), at),
            })
            .collect()
    }

    /// The frame's caster row of `handle`'s submesh `submesh`.
    pub fn row_of(&mut self, handle: u32, submesh: u16) -> Option<Row> {
        let drawable = common::row(handle) as u32;
        self.rows()
            .into_iter()
            .find(|row| row.drawable == drawable && row.submesh == submesh)
    }

    /// The frame's moved list.
    pub fn moved(&mut self) -> Vec<u32> {
        let count = self.core.frame.casters.moved as usize;
        (0..count)
            .map(|at| self.get(MOVED, Moved::caster.index(), at))
            .collect()
    }

    /// The range rows of a span.
    pub fn ranges(&mut self, span: PassSpan) -> Vec<Range> {
        (span.first_range as usize..(span.first_range + span.ranges) as usize)
            .map(|at| Range {
                pass: self.get(RANGES, PassRange::pass.index(), at),
                flags: self.get(RANGES, PassRange::flags.index(), at),
                batch: self.get(RANGES, PassRange::batch.index(), at),
                first: self.get(RANGES, PassRange::first.index(), at),
                count: self.get(RANGES, PassRange::count.index(), at),
            })
            .collect()
    }

    /// The drawable rows a pass draws, in the streams' order, read through its ranges.
    pub fn drawn(&mut self, pass: usize) -> Vec<u32> {
        let span = self.core.frame.casters.spans()[pass];
        let mut rows = Vec::new();
        let mut next = span.first_instance;
        for range in self.ranges(span) {
            assert_eq!(
                range.pass as usize, pass,
                "a range of another pass in the span"
            );
            assert_eq!(
                range.first, next,
                "the pass's instances are not next to each other"
            );
            for at in range.first..range.first + range.count {
                rows.push(self.get(INSTANCES, Instance::inst_row.index(), at as usize));
            }
            next += range.count;
        }
        assert_eq!(next - span.first_instance, span.instances);
        rows
    }

    pub fn inst_row(&mut self, at: u32) -> u32 {
        self.get(INSTANCES, Instance::inst_row.index(), at as usize)
    }

    pub fn inst_world(&mut self, at: u32) -> [f32; 16] {
        self.get(INSTANCES, Instance::inst_world.index(), at as usize)
    }

    pub fn inst_prev(&mut self, at: u32) -> [f32; 16] {
        self.get(INSTANCES, Instance::inst_prev.index(), at as usize)
    }

    pub fn inst_fade(&mut self, at: u32) -> f32 {
        self.get(INSTANCES, Instance::inst_fade.index(), at as usize)
    }

    pub fn inst_st(&mut self, at: u32) -> [f32; 4] {
        self.get(INSTANCES, Instance::inst_st.index(), at as usize)
    }

    /// A drawable's `world_bounds` as the cull stage left them: min, then max.
    pub fn bounds(&mut self, handle: u32) -> [f32; 6] {
        self.bounds_at(common::row(handle))
    }

    pub fn bounds_at(&mut self, row: usize) -> [f32; 6] {
        let b: [f32; 8] = self.get(DRAWABLE, Drawable::world_bounds.index(), row);
        [b[0], b[1], b[2], b[4], b[5], b[6]]
    }

    pub fn world(&mut self, handle: u32) -> [f32; 16] {
        self.get(DRAWABLE, Drawable::world.index(), common::row(handle))
    }
}

/// The cascades' rule on one box (min, then max), as `casterCulling.ts` and `vis-cull` write it, in 32-bit
/// arithmetic: inside every plane to a millimetre, and big enough from `size` (x, y, z, threshold) when its
/// threshold is above 0.
pub fn kept(b: &[f32; 6], planes: &[f32], size: [f32; 4]) -> bool {
    const SLACK: f32 = 1e-3;
    let mut inside = true;
    for p in planes.as_chunks::<4>().0 {
        let x = if p[0] >= 0.0 { b[3] } else { b[0] };
        let y = if p[1] >= 0.0 { b[4] } else { b[1] };
        let z = if p[2] >= 0.0 { b[5] } else { b[2] };
        let d = p[3] + SLACK;
        inside &= p[0] * x + p[1] * y + p[2] * z + d >= 0.0;
    }
    if size[3] > 0.0 {
        let (ex, ey, ez) = (
            (b[3] - b[0]) * 0.5,
            (b[4] - b[1]) * 0.5,
            (b[5] - b[2]) * 0.5,
        );
        let (dx, dy, dz) = (
            b[0] + ex - size[0],
            b[1] + ey - size[1],
            b[2] + ez - size[2],
        );
        let t = size[3] * size[3];
        inside &= ex * ex + ey * ey + ez * ez >= t * (dx * dx + dy * dy + dz * dz);
    }
    inside
}
