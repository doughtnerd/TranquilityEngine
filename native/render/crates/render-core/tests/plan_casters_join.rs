//! Batching and the casters stage, run together by `frame::plan` with nothing stubbed (ruling R46): the two stages were
//! built apart against `BatchOut`, and the other tests give each a host that writes the other's part. Here a seeded
//! scene is written the way the TypeScript host writes it (meshes, submeshes, a material, batches with their fading
//! twins, drawables with their level and caster batches, view rows, a view inputs block for each view, pass rows of
//! kind 0, the casters pass and the cascade passes, in that order, with `CASTER_FEED` set), and `frame_begin`, the
//! host's writes and `plan` run over twelve frames in which rows move, levels switch (a crossfade in the casters
//! view), caster rows stop and start casting and drawables are freed and made.
//!
//! Every frame is checked against references written the slow way, from what the host wrote and what the tables hold:
//! the casters pass's instances (rule 2 of `batch/mod.rs`), the caster rows' identity, ids, flags and versions, the
//! pass ranges' order and bounds, and the cascade passes' instances (the box and size rule of `casters_host::kept`,
//! `which`, the clusters rule, read from the caster rows' own `moving` flags).
//!
//! Facts the seed must produce are asserted in `Facts` (so a changed random sequence cannot make a test vacuous).

// both hosts include the scene's `common` host, each with its own types
#[allow(clippy::duplicate_mod)]
mod batch_host;
#[allow(clippy::duplicate_mod)]
mod casters_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};

use batch_host::{common, row, translation, Host, Input, Sequence, NONE};
use casters_host::{
    kept, Range, Row, BATCH, CASCADE, CASTERS, DRAWABLE, INSTANCES, MATERIAL, MESH, MOVED, PASS,
    RANGES, SUBMESH,
};
use render_abi::tables::{
    batch_flags, caster_flags, drawable_flags, material_flags, mesh_flags, pass_flags, pass_which,
    view_flags,
};
use render_abi::{
    frame_flags, Batch, CascadeView, Caster, Drawable, Instance, Material, Mesh, Moved, Pass,
    PassRange, Submesh, View,
};
use render_core::casters::CastersOut;
use render_core::{frame, scene, Capacities, FrameSettings, PlanSummary, Status};

thread_local! {
    /// Allocations and reallocations made by this thread.
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    // `try_with`: a thread that is ending has no cell, and must still be able to free
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// The allocations this thread makes while `body` runs.
fn allocations<R>(body: impl FnOnce() -> R) -> (R, u64) {
    let before = ALLOCATIONS.with(Cell::get);
    let result = body();
    (result, ALLOCATIONS.with(Cell::get) - before)
}

/// The group of the material table, the mesh table and the others whose one dirty group is `ALL`.
const ALL: u8 = 1;
const VIEW: u32 = 7;
const GROUPS: usize = 4;
const LEVELS: usize = 3;
/// The pass rows: two view passes (one draws clusters), the casters pass, then the cascade passes.
const PASSES: usize = 9;
const CASTERS_PASS: usize = 2;
const FIRST_CASCADE: usize = 3;
/// The casters pass's view, and the main view.
const CASTERS_VIEW: usize = 1;
const SLOTS: u32 = 256;
const STILL_DRAWABLES: usize = 90;

/// What a batch row is: the flags the host wrote, its fading twin's row and its submesh count.
#[derive(Clone, Copy, Default)]
struct BatchInfo {
    flags: u16,
    twin: u32,
    subs: u16,
}

/// What the host wrote for a drawable.
#[derive(Clone, Copy)]
struct Spec {
    handle: u32,
    flags: u16,
    sort_id: u32,
    slot: u32,
    casters: [u32; 8],
}

struct Cascade {
    planes: Vec<f32>,
    size: [f32; 4],
}

/// The seeded scene and its host.
struct World {
    host: Host,
    rng: Sequence,
    frame: u32,
    flags: u32,
    specs: Vec<Spec>,
    infos: Vec<BatchInfo>,
    /// By group: the batch rows of its levels, and its mesh's handle.
    groups: Vec<([u32; LEVELS], u32)>,
    inputs: [Vec<Input>; 2],
    made: u32,
    cascades: [Cascade; 2],
    /// Handles whose matrix was written this frame, and every handle that was ever moved.
    moved_now: HashSet<u32>,
    ever_moved: HashSet<u32>,
    freed_now: Vec<u32>,
    /// By drawable row: the handle that lives there.
    handle_of: HashMap<u32, u32>,
}

fn capacities(casters: u32, ranges: u32, instances: u32) -> Capacities {
    Capacities {
        drawables: 200,
        batches: (GROUPS * LEVELS * 2) as u32 + 1,
        meshes: GROUPS as u32 + 2,
        submeshes: 2 * GROUPS as u32 + 2,
        materials: 3,
        views: 2,
        passes: 16,
        cascades: 4,
        vis_slots: SLOTS,
        instances,
        ranges,
        casters,
        log_rows: 200,
        ..Capacities::default()
    }
}

fn ample() -> Capacities {
    capacities(1024, 256, 4096)
}

impl World {
    fn new(seed: u64, capacities: Capacities) -> World {
        let host = Host::new(capacities, 2, PASSES as u16);
        let cascades = [
            Cascade {
                planes: vec![-1.0, 0.0, 0.0, 40.0, 1.0, 0.0, 0.0, 40.0],
                size: [0.0, 30.0, 0.0, 0.03],
            },
            Cascade {
                planes: vec![0.0, 0.0, 1.0, 30.0],
                size: [0.0; 4],
            },
        ];
        let mut world = World {
            host,
            rng: Sequence::new(seed),
            frame: 100,
            flags: frame_flags::CASTER_FEED,
            specs: Vec::new(),
            infos: Vec::new(),
            groups: Vec::new(),
            inputs: [
                vec![Input::at(0); SLOTS as usize],
                vec![Input::at(0); SLOTS as usize],
            ],
            made: 0,
            cascades,
            moved_now: HashSet::new(),
            ever_moved: HashSet::new(),
            freed_now: Vec::new(),
            handle_of: HashMap::new(),
        };
        // `Host::new` began a frame with no settings of this test's: its rows are made after this test's own begin
        world.begin();
        world.make_batches();
        for at in 0..STILL_DRAWABLES {
            world.make(at % GROUPS);
        }
        for slot in 0..SLOTS as usize {
            world.inputs[0][slot] = world.random_input(false);
            world.inputs[1][slot] = world.random_input(true);
        }
        world.write_inputs();
        world
    }

    fn put<T>(&mut self, table: u32, column: usize, handle: u32, value: T, group: u8) {
        let log_rows = self.host.capacities.log_rows;
        common::write(
            &mut self.host.core,
            table,
            column,
            common::row(handle),
            value,
            group,
            log_rows,
        );
    }

    fn alloc(&mut self, table: u32) -> u32 {
        let handle = scene::try_alloc(&mut self.host.core.scene, table);
        assert_ne!(handle, 0, "no row left in table {table}");
        handle
    }

    /// A value in place of a table the log does not follow (the lists and the rows rewritten every frame).
    fn list<T>(&mut self, table: u32, column: usize, at: usize, value: T) {
        // SAFETY: `cell` checked the row.
        unsafe { common::cell::<T>(&mut self.host.core, table, column, at).write(value) };
    }

    /// `frame_begin`, then what the host writes every frame: the view rows, the cascade views, the pass rows and the
    /// views' inputs.
    fn begin(&mut self) {
        assert_eq!(self.try_begin(), Status::Ok);
    }

    fn try_begin(&mut self) -> Status {
        self.frame += 1;
        let settings = FrameSettings {
            frame: self.frame,
            flags: self.flags,
            view_count: 2,
            pass_count: PASSES as u16,
            cascade_count: 2,
            settle_frames: 2,
            ..FrameSettings::default()
        };
        let status = frame::frame_begin(&mut self.host.core, &self.host.capacities, &settings);
        self.moved_now.clear();
        self.freed_now.clear();
        if !status.is_ok() {
            return status;
        }
        // views: the main view and the casters view, which keep every box (planes of value 0 are inside)
        self.list(VIEW, View::flags.index(), 0, view_flags::MAIN);
        self.list(VIEW, View::flags.index(), 1, view_flags::CASTERS);
        for at in 0..2 {
            let (given, size) = (self.cascades[at].planes.clone(), self.cascades[at].size);
            let mut planes = [0.0f32; 64];
            planes[..given.len()].copy_from_slice(&given);
            let count = (given.len() / 4) as u8;
            self.list(CASCADE, CascadeView::plane_count.index(), at, count);
            self.list(CASCADE, CascadeView::planes.index(), at, planes);
            self.list(CASCADE, CascadeView::caster_size.index(), at, size);
        }
        let all = 0xFFFF_FFFFu32;
        self.host.pass(0, 0, pass_flags::SEEN_ONLY, 0, all);
        self.host
            .pass(1, 0, pass_flags::SEEN_ONLY | pass_flags::CLUSTERS, 0, all);
        self.host.pass(CASTERS_PASS, 1, 0, CASTERS_VIEW as u16, all);
        let cascades = [
            (0, pass_which::STILL, 0),
            (0, pass_which::MOVING, 0),
            (0, pass_which::ALL, 0),
            (1, pass_which::ALL, pass_flags::CLUSTERS),
            (1, pass_which::STILL, pass_flags::CLUSTERS),
            (1, pass_which::MOVING, pass_flags::CLUSTERS),
        ];
        for (at, &(view, which, flags)) in cascades.iter().enumerate() {
            let pass = FIRST_CASCADE + at;
            self.host.pass(pass, 2, flags, view, all);
            self.list(PASS, Pass::which.index(), pass, which);
        }
        self.write_inputs();
        status
    }

    fn write_inputs(&mut self) {
        for view in 0..2 {
            for slot in 0..SLOTS {
                let input = self.inputs[view][slot as usize];
                self.host.input(view, slot, input);
            }
        }
    }

    fn random_input(&mut self, casting: bool) -> Input {
        let level = self.rng.below(LEVELS as u32) as u8;
        let mut input = Input::at(level);
        if self.rng.next() < 0.2 {
            input.hidden = 1;
        }
        if casting {
            input.caster_levels = if self.rng.next() < 0.08 {
                NONE
            } else {
                self.rng.below(LEVELS as u32) as u8
            };
        }
        input
    }

    /// Four groups of three levels: a mesh each (group 1 has two submeshes), a batch and its fading twin a level. The
    /// last level of group 0 is an impostor card; group 3 is lightmapped.
    fn make_batches(&mut self) {
        self.infos = vec![BatchInfo::default(); GROUPS * LEVELS * 2 + 1];
        let material = self.alloc(MATERIAL);
        self.put(MATERIAL, Material::surface.index(), material, 0u8, ALL);
        self.put(
            MATERIAL,
            Material::flags.index(),
            material,
            material_flags::CASTS,
            ALL,
        );
        for group in 0..GROUPS {
            let half = 0.4 + 0.4 * group as f32;
            let mesh = self.alloc(MESH);
            self.put(MESH, Mesh::flags.index(), mesh, mesh_flags::LIVE, ALL);
            let local = [-half, -half, -half, half, half, half];
            self.put(MESH, Mesh::local_bounds.index(), mesh, local, ALL);
            let subs: u16 = if group == 1 { 2 } else { 1 };
            let mut first = 0;
            for sub in 0..subs {
                let handle = self.alloc(SUBMESH);
                if sub == 0 {
                    first = common::row(handle) as u32;
                }
                assert_eq!(common::row(handle) as u32, first + u32::from(sub));
                let slot = Submesh::material_slot.index();
                self.put(SUBMESH, slot, handle, sub, ALL);
            }
            let mut rows = [0u32; LEVELS];
            for (level, slot) in rows.iter_mut().enumerate() {
                let mut flags = batch_flags::CAST_SHADOW | batch_flags::GPU_CULLED;
                if group == 3 {
                    flags |= batch_flags::LIGHTMAP;
                }
                if group == 0 && level == LEVELS - 1 {
                    flags |= batch_flags::IMPOSTOR;
                }
                let (batch, twin) = self.host.fading_batch(flags);
                for (handle, flags) in [
                    (batch, batch_host::THIN | flags),
                    (twin, batch_host::THIN | flags | batch_flags::FADE),
                ] {
                    self.put(BATCH, Batch::mesh.index(), handle, mesh, ALL);
                    self.put(BATCH, Batch::material.index(), handle, material, ALL);
                    self.put(BATCH, Batch::submesh_first.index(), handle, first, ALL);
                    self.put(BATCH, Batch::submesh_count.index(), handle, subs, ALL);
                    self.infos[row(handle) as usize] = BatchInfo {
                        flags,
                        twin: 0,
                        subs,
                    };
                }
                self.infos[row(batch) as usize].twin = row(twin);
                *slot = row(batch);
            }
            self.groups.push((rows, mesh));
        }
    }

    /// A new drawable in `group`, with what the seed gives it.
    fn make(&mut self, group: usize) -> u32 {
        let kind = self.rng.below(20);
        let mut flags = batch_host::DRAWN | drawable_flags::CAST_SHADOW | drawable_flags::FADE;
        match kind {
            0 => flags &= !drawable_flags::VISIBLE,
            1 => flags &= !drawable_flags::CAST_SHADOW,
            2..=8 => flags &= !drawable_flags::FADE,
            _ => {}
        }
        if group.is_multiple_of(2) && kind >= 14 {
            flags |= drawable_flags::CLUSTERED;
        }
        let world = translation(
            self.rng.next() * 120.0 - 60.0,
            self.rng.next() * 20.0,
            self.rng.next() * 120.0 - 60.0,
        );
        let handle = self.host.drawable(flags, 0, world);
        let (rows, mesh) = self.groups[group];
        let mut levels = [0u32; 8];
        let mut casters = [0u32; 8];
        for level in 0..8 {
            let shown = rows[level.min(LEVELS - 1)];
            levels[level] = shown;
            // an impostor casts as the level before it
            casters[level] = if self.infos[shown as usize].flags & batch_flags::IMPOSTOR != 0 {
                rows[LEVELS - 2]
            } else {
                shown
            };
        }
        self.host.set_level_rows(handle, levels);
        self.host.set_caster_rows(handle, casters);
        self.put(
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
        let slot = self.made;
        self.made += 1;
        assert!(slot < SLOTS);
        // pairs of rows share a sort id, so ranges need their tie-break
        let sort_id = slot / 2 + 1;
        self.host.set_layers(handle, 1);
        self.host.set_slot(handle, slot);
        self.host.set_sort_id(handle, sort_id);
        self.specs.push(Spec {
            handle,
            flags,
            sort_id,
            slot,
            casters,
        });
        self.handle_of.insert(row(handle), handle);
        handle
    }

    fn free(&mut self, at: usize) {
        let spec = self.specs.remove(at);
        self.host.free(spec.handle);
        self.freed_now.push(spec.handle);
    }

    /// Moves every `step`-th drawable from `from`: returns how many.
    fn move_rows(&mut self, from: usize, step: usize) -> usize {
        let mut moved = 0;
        for at in (from..self.specs.len()).step_by(step) {
            let world = translation(
                self.rng.next() * 120.0 - 60.0,
                self.rng.next() * 20.0,
                self.rng.next() * 120.0 - 60.0,
            );
            let handle = self.specs[at].handle;
            self.host.set_world(handle, world);
            self.moved_now.insert(handle);
            self.ever_moved.insert(handle);
            moved += 1;
        }
        moved
    }

    /// The casters view crossfades every `step`-th row that can, from `from`, from level 0 to level 1 with the
    /// incoming copy's value `fade`: returns the rows' slots. A row that cannot (`fade` flag, casting, visible, and a
    /// batch for each of the levels that differ) is skipped.
    fn crossfade(&mut self, from: usize, step: usize, fade: f32) -> Vec<u32> {
        let mut slots = Vec::new();
        for at in (from..self.specs.len()).step_by(step) {
            let spec = self.specs[at];
            let wanted = batch_host::DRAWN | drawable_flags::FADE | drawable_flags::CAST_SHADOW;
            if spec.flags & wanted != wanted || spec.casters[0] == spec.casters[1] {
                continue;
            }
            let mut input = Input::fading(1, 0, fade).casting(1);
            input.hidden = 0;
            self.inputs[CASTERS_VIEW][spec.slot as usize] = input;
            slots.push(spec.slot);
        }
        slots
    }

    /// The crossfades end: the rows stay at level 1.
    fn settle(&mut self, slots: &[u32]) {
        for &slot in slots {
            self.inputs[CASTERS_VIEW][slot as usize] = Input::at(1).casting(1);
        }
    }

    /// The host's writes of the frame are done: its inputs are written whole, and `plan` runs.
    fn plan(&mut self) -> PlanSummary {
        self.write_inputs();
        *frame::plan(&mut self.host.core)
    }

    /// Rule 2 of `batch/mod.rs`, one instance at a time from what the host wrote: for each batch row, the instances
    /// of the casters pass as `(sort_id, drawable row, outgoing copy, fade)`.
    fn model(&self) -> BTreeMap<u32, Vec<(u32, u32, bool, f32)>> {
        let mut lists: BTreeMap<u32, Vec<(u32, u32, bool, f32)>> = BTreeMap::new();
        for spec in &self.specs {
            let wanted = batch_host::DRAWN | drawable_flags::CAST_SHADOW;
            if spec.flags & wanted != wanted {
                continue;
            }
            let input = self.inputs[CASTERS_VIEW][spec.slot as usize];
            if input.caster_levels == NONE {
                continue;
            }
            let (level, from, fade) = (input.levels, input.fade_levels, input.fade);
            let row = row(spec.handle);
            let mut list = |batch: u32, outgoing: bool, fade: f32| {
                lists
                    .entry(batch)
                    .or_default()
                    .push((spec.sort_id, row, outgoing, fade));
            };
            if fade != 0.0
                && level != NONE
                && from != NONE
                && spec.flags & drawable_flags::FADE != 0
            {
                let (into, out) = (spec.casters[level as usize], spec.casters[from as usize]);
                let (twin_in, twin_out) = (
                    self.infos[into as usize].twin,
                    self.infos[out as usize].twin,
                );
                if into != out && twin_in != 0 && twin_out != 0 {
                    list(twin_in, false, fade);
                    list(twin_out, true, (-fade).max(0.0));
                    continue;
                }
            }
            list(spec.casters[input.caster_levels as usize], false, 0.0);
        }
        for list in lists.values_mut() {
            list.sort_by_key(|&(sort_id, row, outgoing, _)| (sort_id, row, outgoing));
        }
        lists
    }
}

/// Everything a frame's `plan` published, read back from the tables.
struct Frame {
    summary: PlanSummary,
    out: CastersOut,
    batch_ranges: u32,
    ranges: Vec<Range>,
    rows: Vec<Row>,
    moved: Vec<u32>,
    /// By entry of the streams: the drawable row, the matrix and the fade.
    entries: Vec<(u32, [f32; 16], f32)>,
}

fn read_frame(world: &mut World, summary: PlanSummary) -> Frame {
    let core = &mut world.host.core;
    let out = core.frame.casters;
    let batch = core.frame.batch;
    let ranges = (0..out.ranges as usize)
        .map(|at| Range {
            pass: common::read(core, RANGES, PassRange::pass.index(), at),
            flags: common::read(core, RANGES, PassRange::flags.index(), at),
            batch: common::read(core, RANGES, PassRange::batch.index(), at),
            first: common::read(core, RANGES, PassRange::first.index(), at),
            count: common::read(core, RANGES, PassRange::count.index(), at),
        })
        .collect();
    let rows = (0..out.casters as usize)
        .map(|at| Row {
            id: common::read(core, CASTERS, Caster::caster_id.index(), at),
            drawable: common::read(core, CASTERS, Caster::drawable.index(), at),
            submesh: common::read(core, CASTERS, Caster::submesh.index(), at),
            flags: common::read(core, CASTERS, Caster::flags.index(), at),
            instance: common::read(core, CASTERS, Caster::instance.index(), at),
            bounds: common::read(core, CASTERS, Caster::bounds.index(), at),
            version: common::read(core, CASTERS, Caster::version.index(), at),
            batch: common::read(core, CASTERS, Caster::batch.index(), at),
        })
        .collect();
    let moved = (0..out.moved as usize)
        .map(|at| common::read(core, MOVED, Moved::caster.index(), at))
        .collect();
    let entries = (0..out.instances as usize)
        .map(|at| {
            (
                common::read(core, INSTANCES, Instance::inst_row.index(), at),
                common::read(core, INSTANCES, Instance::inst_world.index(), at),
                common::read(core, INSTANCES, Instance::inst_fade.index(), at),
            )
        })
        .collect();
    Frame {
        summary,
        out,
        batch_ranges: batch.ranges,
        ranges,
        rows,
        moved,
        entries,
    }
}

/// What the frames the test ran produced, to assert the seed did what the test relies on.
#[derive(Default)]
struct Facts {
    max_moved_rows: usize,
    crossfading: usize,
    crossfading_in_cascades: usize,
    clustered_dropped: usize,
    still_picked: usize,
    moving_picked: usize,
    cascade_rejected: usize,
    cascade_kept: usize,
    freed_ids: usize,
    reused_ids: usize,
    two_submeshes: usize,
    version_kept: usize,
}

/// What is kept between frames to check ids, flags and versions.
#[derive(Default)]
struct Track {
    /// (drawable handle, copy, submesh) to the id it has had.
    ids: HashMap<(u32, u32, u16), u32>,
    /// The last frame's rows by the same key.
    prev: HashMap<(u32, u32, u16), Row>,
    /// Ids of drawables freed in an earlier frame, which another drawable may now have.
    freed: HashSet<u32>,
    /// The frame before was short of room: a row that stays has no `prev` here and its id may be another.
    lenient: bool,
}

impl Track {
    fn new() -> Track {
        Track::default()
    }
}

/// The checks that hold for every frame, whatever the capacities: the lists are within their rooms.
fn check_bounds(world: &World, frame: &Frame) {
    let caps = world.host.capacities;
    let out = frame.out;
    assert_eq!(frame.summary.range_count, out.ranges);
    assert_eq!(frame.summary.instance_count, out.instances);
    assert_eq!(frame.summary.caster_count, out.casters);
    assert_eq!(frame.summary.moved_count, out.moved);
    assert!(out.ranges <= caps.ranges, "ranges past the list");
    assert!(
        out.instances <= caps.instances,
        "instances past the streams"
    );
    assert!(out.casters <= caps.casters, "caster rows past the list");
    assert!(out.moved <= out.casters);
    assert!(frame.batch_ranges <= out.ranges);
    // sorted by pass row; batching's kinds first, then the cascades'
    assert!(
        frame
            .ranges
            .windows(2)
            .all(|pair| pair[0].pass <= pair[1].pass),
        "the range list is not sorted by pass row"
    );
    for (at, range) in frame.ranges.iter().enumerate() {
        let cascade = range.pass as usize >= FIRST_CASCADE;
        assert_eq!(
            cascade,
            at as u32 >= frame.batch_ranges,
            "a cascade range among batching's, or batching's among the cascades'"
        );
        assert!(range.first + range.count <= out.instances);
        assert!(range.count > 0);
    }
    // back to back, and the instances are all there is
    let mut next = 0;
    for range in &frame.ranges {
        assert_eq!(range.first, next, "the ranges are not back to back");
        next += range.count;
    }
    assert_eq!(next, out.instances);
    // every row of the caster table and of the moved list is a real row
    assert!(frame
        .rows
        .iter()
        .all(|row| (row.instance as usize) < frame.entries.len()));
    assert!(frame.moved.iter().all(|&at| at < out.casters));
    assert!(frame.moved.windows(2).all(|pair| pair[0] < pair[1]));
}

/// The whole of a frame that had room for everything.
fn check_whole(world: &mut World, frame: &Frame, track: &mut Track, facts: &mut Facts) {
    check_bounds(world, frame);
    let out = frame.out;
    assert_eq!(
        (
            out.casters_left_out,
            out.ranges_left_out,
            out.instances_left_out
        ),
        (0, 0, 0)
    );
    assert!(!out.truncated);
    let batch = world.host.core.frame.batch;
    assert_eq!(
        (
            batch.ranges_left_out,
            batch.instances_left_out,
            batch.truncated
        ),
        (0, 0, false)
    );
    assert_eq!(out.cascade_passes, 6);
    assert_eq!(out.casters_pass, CASTERS_PASS as u32);
    let spans = out.spans().to_vec();
    assert_eq!(spans.len(), PASSES);

    // 1. the casters stage consumed batching's real span of the casters pass
    assert_eq!(spans[CASTERS_PASS], batch.spans()[CASTERS_PASS]);
    for (pass, &span) in spans.iter().enumerate() {
        let mine: Vec<&Range> = frame
            .ranges
            .iter()
            .filter(|range| range.pass as usize == pass)
            .collect();
        assert_eq!(mine.len() as u32, span.ranges, "pass {pass}");
        assert_eq!(
            mine.iter().map(|range| range.count).sum::<u32>(),
            span.instances,
            "pass {pass}"
        );
        if span.ranges > 0 {
            assert_eq!(frame.ranges[span.first_range as usize].pass as usize, pass);
            assert_eq!(
                frame.ranges[span.first_range as usize].first,
                span.first_instance
            );
        }
    }
    // the casters pass's instances: what rule 2 lists, batch row by batch row, in order
    let mut actual: BTreeMap<u32, Vec<(u32, f32)>> = BTreeMap::new();
    let mut source: Vec<(u32, u32)> = Vec::new();
    for range in frame
        .ranges
        .iter()
        .filter(|r| r.pass as usize == CASTERS_PASS)
    {
        let fades = world.infos[range.batch as usize].flags & batch_flags::FADE != 0;
        for at in range.first..range.first + range.count {
            let (drawable, _, fade) = frame.entries[at as usize];
            actual
                .entry(range.batch)
                .or_default()
                .push((drawable, if fades { fade } else { 0.0 }));
            source.push((range.batch, at));
        }
    }
    let expected: BTreeMap<u32, Vec<(u32, f32)>> = world
        .model()
        .into_iter()
        .map(|(batch, list)| {
            let fades = world.infos[batch as usize].flags & batch_flags::FADE != 0;
            let list = list
                .into_iter()
                .map(|(_, row, _, fade)| (row, if fades { fade } else { 0.0 }))
                .collect();
            (batch, list)
        })
        .collect();
    assert_eq!(
        actual, expected,
        "the casters pass does not list what rule 2 says"
    );

    // the caster rows: one for each submesh of each instance of the casters pass, instance-major
    let mut wanted = Vec::new();
    for &(batch, entry) in &source {
        for sub in 0..world.infos[batch as usize].subs {
            wanted.push((frame.entries[entry as usize].0, sub, entry, batch));
        }
    }
    let rows: Vec<(u32, u16, u32, u32)> = frame
        .rows
        .iter()
        .map(|row| (row.drawable, row.submesh, row.instance, row.batch))
        .collect();
    assert_eq!(
        rows, wanted,
        "the caster rows are not the casters pass's instances"
    );
    for row in &frame.rows {
        assert_eq!(frame.entries[row.instance as usize].1, {
            let at = row.drawable as usize;
            common::read::<[f32; 16]>(&mut world.host.core, DRAWABLE, Drawable::world.index(), at)
        });
    }
    facts.two_submeshes += frame.rows.iter().filter(|row| row.submesh == 1).count();

    // 2. ids and flags and versions, by (drawable, copy, submesh)
    let whole = world.flags & frame_flags::FULL_RESYNC != 0;
    let mut copies: HashMap<(u32, u16), u32> = HashMap::new();
    let mut now: HashMap<(u32, u32, u16), Row> = HashMap::new();
    let mut seen_ids = HashSet::new();
    for row in &frame.rows {
        assert!((row.id as usize) < world.host.capacities.casters as usize);
        assert!(
            seen_ids.insert(row.id),
            "id {} names two rows of one frame",
            row.id
        );
        let handle = world.handle_of[&row.drawable];
        let copy = copies.entry((row.drawable, row.submesh)).or_default();
        let key = (handle, *copy, row.submesh);
        *copy += 1;
        assert!(now.insert(key, *row).is_none());
    }
    facts.crossfading += now.keys().filter(|key| key.1 == 1 && key.2 == 0).count();
    // a freed drawable's ids are not another's in the frame it was freed
    let mut just_freed = HashSet::new();
    for handle in &world.freed_now {
        for (key, &id) in &track.ids {
            if key.0 == *handle {
                just_freed.insert(id);
            }
        }
    }
    facts.freed_ids += just_freed.len();
    assert!(
        just_freed.iter().all(|id| !seen_ids.contains(id)),
        "an id of a drawable freed this frame is in this frame's rows"
    );
    track.ids.retain(|key, _| !world.freed_now.contains(&key.0));
    track
        .prev
        .retain(|key, _| !world.freed_now.contains(&key.0));
    for (key, row) in &now {
        match track.ids.get(key) {
            Some(&id) if !track.lenient => {
                assert_eq!(row.id, id, "the id of a row that stays changed: {key:?}")
            }
            _ => {
                if track.freed.contains(&row.id) {
                    facts.reused_ids += 1;
                }
                track.ids.insert(*key, row.id);
            }
        }
        let rest = !caster_flags::MOVED;
        let touched = row.flags & caster_flags::MOVED != 0;
        let handle = key.0;
        // the flags the layout names
        let fades = world.infos[row.batch as usize].flags & batch_flags::FADE != 0
            || world
                .specs
                .iter()
                .find(|spec| spec.handle == handle)
                .is_some_and(|spec| spec.flags & drawable_flags::FADE != 0);
        if fades || world.moved_now.contains(&handle) {
            assert!(
                row.flags & caster_flags::MOVING != 0,
                "{key:?} should be moving"
            );
        }
        if !fades && !world.ever_moved.contains(&handle) {
            assert!(row.flags & caster_flags::MOVING == 0, "{key:?} never moved");
        }
        if let Some(before) = track.prev.get(key) {
            // a frame read whole says every row is moved
            assert_eq!(
                touched,
                world.moved_now.contains(&handle) || whole,
                "`moved` of {key:?}: its matrix was {}written",
                if world.moved_now.contains(&handle) {
                    ""
                } else {
                    "not "
                }
            );
            let changed =
                touched || row.batch != before.batch || row.flags & rest != before.flags & rest;
            assert_eq!(row.version != before.version, changed, "version of {key:?}");
            facts.version_kept += usize::from(!changed);
        } else if !track.lenient {
            assert!(touched, "a new row is `moved`: {key:?}");
        }
    }
    // the moved list is the rows with `moved`, in order
    let flagged: Vec<u32> = frame
        .rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row.flags & caster_flags::MOVED != 0)
        .map(|(at, _)| at as u32)
        .collect();
    assert_eq!(frame.moved, flagged);
    facts.max_moved_rows = facts.max_moved_rows.max(flagged.len());
    track.freed = just_freed;
    track.prev = now;
    track.lenient = false;

    // 3. the cascade passes: the rule written out for one instance at a time
    let mut first_row: HashMap<u32, u16> = HashMap::new();
    for row in frame.rows.iter().rev() {
        first_row.insert(row.instance, row.flags);
    }
    for pass in FIRST_CASCADE..PASSES {
        let (view, which, flags) = {
            let core = &mut world.host.core;
            (
                common::read::<u16>(core, PASS, Pass::view.index(), pass) as usize,
                common::read::<u8>(core, PASS, Pass::which.index(), pass),
                common::read::<u16>(core, PASS, Pass::flags.index(), pass),
            )
        };
        let (planes, size) = (
            world.cascades[view].planes.clone(),
            world.cascades[view].size,
        );
        let mut expected: Vec<(u32, Vec<u32>)> = Vec::new();
        for range in frame
            .ranges
            .iter()
            .filter(|r| r.pass as usize == CASTERS_PASS)
        {
            let mut picks = Vec::new();
            for at in range.first..range.first + range.count {
                let drawable = frame.entries[at as usize].0 as usize;
                let b: [f32; 8] = common::read(
                    &mut world.host.core,
                    DRAWABLE,
                    Drawable::world_bounds.index(),
                    drawable,
                );
                let inside = kept(&[b[0], b[1], b[2], b[4], b[5], b[6]], &planes, size);
                let moving = first_row[&at] & caster_flags::MOVING != 0;
                let by_which = match which {
                    pass_which::STILL => !moving,
                    pass_which::MOVING => moving,
                    _ => true,
                };
                let dflags: u16 = common::read(
                    &mut world.host.core,
                    DRAWABLE,
                    Drawable::flags.index(),
                    drawable,
                );
                let clustered = dflags & drawable_flags::CLUSTERED != 0
                    && world.infos[range.batch as usize].flags & batch_flags::IMPOSTOR == 0;
                let by_clusters = flags & pass_flags::CLUSTERS == 0 || !clustered;
                if inside && by_which && !by_clusters {
                    facts.clustered_dropped += 1;
                }
                if which == pass_which::ALL && flags & pass_flags::CLUSTERS == 0 {
                    facts.cascade_rejected += usize::from(!inside);
                    facts.cascade_kept += usize::from(inside);
                }
                if inside && by_clusters && by_which {
                    picks.push(at);
                    if which == pass_which::STILL {
                        facts.still_picked += 1;
                    }
                    if which == pass_which::MOVING {
                        facts.moving_picked += 1;
                    }
                }
            }
            if !picks.is_empty() {
                expected.push((range.batch, picks));
            }
        }
        let actual: Vec<&Range> = frame
            .ranges
            .iter()
            .filter(|r| r.pass as usize == pass)
            .collect();
        assert_eq!(actual.len(), expected.len(), "cascade pass {pass}: ranges");
        for (range, (batch, picks)) in actual.iter().zip(&expected) {
            assert_eq!(range.batch, *batch, "cascade pass {pass}");
            assert_eq!(range.count as usize, picks.len(), "cascade pass {pass}");
            let fades = world.infos[*batch as usize].flags & batch_flags::FADE != 0;
            for (i, &pick) in picks.iter().enumerate() {
                let entry = frame.entries[(range.first as usize) + i];
                let from = frame.entries[pick as usize];
                assert_eq!(entry.0, from.0, "cascade pass {pass}: instance row");
                assert_eq!(entry.1, from.1, "cascade pass {pass}: matrix");
                if fades {
                    assert_eq!(entry.2, from.2, "cascade pass {pass}: fade");
                    // a crossfading caster is carried with its two copies
                    facts.crossfading_in_cascades += usize::from(from.2 != 0.0);
                }
            }
        }
    }
}

/// The frames of the scene's life; `steps` run between `begin` and `plan`.
fn frames_of_the_scene(
    world: &mut World,
    mut each: impl FnMut(&mut World, u32, PlanSummary),
) -> Vec<usize> {
    let mut crossed: Vec<u32> = Vec::new();
    let mut stopped = Vec::new();
    let mut moved = Vec::new();
    for n in 1..=12u32 {
        // the frame's flags are read by its `frame_begin`: frame 8 is read whole
        if n == 8 {
            world.flags |= frame_flags::FULL_RESYNC;
        } else {
            world.flags &= !frame_flags::FULL_RESYNC;
        }
        if n > 1 {
            world.begin();
        }
        match n {
            3 => {
                moved.push(world.move_rows(0, 3));
                crossed = world.crossfade(1, 3, -0.4);
            }
            4 => {
                moved.push(world.move_rows(1, 7));
                world.crossfade(1, 3, 0.3);
            }
            5 => {
                world.settle(&crossed);
                // two rows stop casting and one that did not starts
                for at in [4usize, 9] {
                    let spec = world.specs[at];
                    world
                        .host
                        .set_flags(spec.handle, spec.flags & !drawable_flags::CAST_SHADOW);
                    world.specs[at].flags &= !drawable_flags::CAST_SHADOW;
                    stopped.push(spec.handle);
                }
            }
            6 => {
                for _ in 0..8 {
                    world.free(10);
                }
                for at in 0..8 {
                    world.make(at % GROUPS);
                }
            }
            7 => {
                for _ in 0..5 {
                    world.free(20);
                }
                for at in 0..3 {
                    world.make(at);
                }
                moved.push(world.move_rows(2, 8));
            }
            10 => {
                for handle in stopped.drain(..) {
                    let at = world
                        .specs
                        .iter()
                        .position(|spec| spec.handle == handle)
                        .unwrap();
                    let flags = world.specs[at].flags | drawable_flags::CAST_SHADOW;
                    world.host.set_flags(handle, flags);
                    world.specs[at].flags = flags;
                }
            }
            12 => {
                world.crossfade(2, 5, -0.7);
            }
            _ => {}
        }
        let summary = world.plan();
        each(world, n, summary);
    }
    moved
}

#[test]
fn the_two_stages_agree_over_twelve_frames() {
    let mut world = World::new(11, ample());
    let mut track = Track::new();
    let mut facts = Facts::default();
    let moved = frames_of_the_scene(&mut world, |world, n, summary| {
        let frame = read_frame(world, summary);
        check_whole(world, &frame, &mut track, &mut facts);
        match n {
            // everything is new
            1 => {
                assert_eq!(frame.moved.len(), frame.rows.len());
                assert!(
                    frame.rows.len() >= 60,
                    "the seed should give 60 casting rows"
                );
            }
            // nothing was written
            2 => assert_eq!(frame.moved.len(), 0),
            // a frame read whole says every row is moved
            8 => assert_eq!(frame.moved.len(), frame.rows.len()),
            _ => {}
        }
    });

    // what the seed was relied on to produce
    assert!(
        moved[0] >= 20,
        "at least 20 rows move in frame 3: {moved:?}"
    );
    assert!(
        facts.max_moved_rows >= 20,
        "moved rows seen: {}",
        facts.max_moved_rows
    );
    assert!(
        facts.crossfading >= 3,
        "crossfading casters: {}",
        facts.crossfading
    );
    assert!(
        facts.crossfading_in_cascades >= 3,
        "crossfading casters in the cascades: {}",
        facts.crossfading_in_cascades
    );
    assert!(
        facts.clustered_dropped >= 3,
        "clustered casters dropped: {}",
        facts.clustered_dropped
    );
    assert!(
        facts.still_picked >= 20 && facts.moving_picked >= 20,
        "{} {}",
        facts.still_picked,
        facts.moving_picked
    );
    assert!(
        facts.cascade_kept >= 20 && facts.cascade_rejected >= 20,
        "{} {}",
        facts.cascade_kept,
        facts.cascade_rejected
    );
    assert!(
        facts.freed_ids >= 8,
        "ids of freed drawables: {}",
        facts.freed_ids
    );
    assert!(
        facts.reused_ids >= 1,
        "ids reused after a frame: {}",
        facts.reused_ids
    );
    assert!(
        facts.two_submeshes >= 10,
        "rows of a second submesh: {}",
        facts.two_submeshes
    );
    assert!(
        facts.version_kept >= 100,
        "rows whose version stayed: {}",
        facts.version_kept
    );
}

#[test]
fn a_crossfading_caster_has_two_rows_and_two_ids() {
    let mut world = World::new(5, ample());
    let mut track = Track::new();
    let mut facts = Facts::default();
    let summary = world.plan();
    let frame = read_frame(&mut world, summary);
    check_whole(&mut world, &frame, &mut track, &mut facts);

    world.begin();
    let slots = world.crossfade(0, 1, -0.4);
    assert!(slots.len() >= 5, "rows that can crossfade: {}", slots.len());
    let summary = world.plan();
    let frame = read_frame(&mut world, summary);
    check_whole(&mut world, &frame, &mut track, &mut facts);
    // one id for each of a drawable's copies and submeshes, and the second copy is `moved` since it is new
    let twins: Vec<(u32, u32)> = world
        .specs
        .iter()
        .filter(|spec| slots.contains(&spec.slot))
        .map(|spec| (row(spec.handle), spec.slot))
        .collect();
    for &(drawable, _) in &twins {
        let rows: Vec<&Row> = frame
            .rows
            .iter()
            .filter(|r| r.drawable == drawable)
            .collect();
        let subs = rows.iter().map(|r| r.submesh).max().unwrap() as usize + 1;
        assert_eq!(rows.len(), 2 * subs, "two copies of every submesh");
        let ids: HashSet<u32> = rows.iter().map(|r| r.id).collect();
        assert_eq!(ids.len(), rows.len(), "the copies share an id");
        let (a, b) = (
            frame.entries[rows[0].instance as usize],
            frame.entries[rows[subs].instance as usize],
        );
        assert_eq!(a.0, b.0);
        assert!(a.2 == -0.4 || b.2 == -0.4, "the incoming copy's fade");
        assert!(a.2 == 0.4 || b.2 == 0.4, "the outgoing copy's fade");
        assert!(rows.iter().all(|r| r.flags & caster_flags::MOVING != 0));
    }
    assert!(facts.crossfading >= 5);

    // the crossfade ends: the second copies' rows go, and the first copies keep their ids (checked against `track`)
    world.begin();
    world.settle(&slots);
    let summary = world.plan();
    let frame = read_frame(&mut world, summary);
    check_whole(&mut world, &frame, &mut track, &mut facts);
    for &(drawable, _) in &twins {
        let rows = frame.rows.iter().filter(|r| r.drawable == drawable).count();
        let subs = frame
            .rows
            .iter()
            .filter(|r| r.drawable == drawable && r.submesh == 1)
            .count();
        assert_eq!(rows, 1 + subs, "one copy of every submesh");
    }
}

/// Four frames of the scene with the lists as small as `caps` says, then two with room for everything: the short
/// frames stay inside their lists and say what they left out, and the first frame with room is whole again.
fn short_then_whole(caps: Capacities, says: impl Fn(&World, &Frame)) {
    let mut world = World::new(11, caps);
    let mut track = Track::new();
    let mut facts = Facts::default();
    for n in 0..4 {
        if n > 0 {
            world.begin();
        }
        if n == 2 {
            world.move_rows(0, 4);
        }
        let summary = world.plan();
        let frame = read_frame(&mut world, summary);
        check_bounds(&world, &frame);
        assert!(frame.out.truncated, "the frame should be truncated");
        says(&world, &frame);
        // what is there is real: one id a row, below the room
        let ids: HashSet<u32> = frame.rows.iter().map(|r| r.id).collect();
        assert_eq!(ids.len(), frame.rows.len());
        assert!(ids.iter().all(|&id| id < caps.casters));
        // and nothing the host wrote was written over
        for spec in &world.specs {
            let flags: u16 = common::read(
                &mut world.host.core,
                DRAWABLE,
                Drawable::flags.index(),
                row(spec.handle) as usize,
            );
            assert_eq!(flags, spec.flags);
        }
    }
    // the same scene, with room: whole, whatever the short frames did
    world.host.capacities = ample();
    world.begin();
    let summary = world.plan();
    let frame = read_frame(&mut world, summary);
    track.lenient = true;
    check_whole(&mut world, &frame, &mut track, &mut facts);
    assert!(frame.rows.len() > caps.casters as usize);
    assert!(frame.out.instances > caps.instances.min(60));
    // and the frame after it still agrees, with ids that stay
    world.begin();
    world.move_rows(0, 5);
    let summary = world.plan();
    let frame = read_frame(&mut world, summary);
    check_whole(&mut world, &frame, &mut track, &mut facts);
}

#[test]
fn caster_rows_and_the_cascades_leave_out_and_count_when_their_lists_are_full() {
    // batching fits (three passes of about 60 instances), the cascades and the caster rows do not
    short_then_whole(capacities(12, 40, 230), |world, frame| {
        let (batch, out) = (world.host.core.frame.batch, frame.out);
        assert!(!batch.truncated);
        assert!(out.casters_left_out > 0, "the casters left out nothing");
        assert_eq!(out.casters, 12);
        assert!(
            out.ranges_left_out + out.instances_left_out > 0,
            "the cascades left out nothing"
        );
        assert_eq!(out.spans().len(), PASSES);
    });
}

#[test]
fn what_batching_left_out_reaches_the_casters_totals() {
    // batching itself runs out of ranges and streams
    short_then_whole(capacities(12, 7, 60), |world, frame| {
        let (batch, out) = (world.host.core.frame.batch, frame.out);
        assert!(batch.truncated);
        assert!(batch.ranges_left_out + batch.instances_left_out > 0);
        assert_eq!(out.ranges_left_out + out.instances_left_out, 0);
        // the casters stage published batching's totals and lists nothing after a full stream
        assert_eq!((out.ranges, out.instances), (batch.ranges, batch.instances));
    });
}

#[test]
fn plan_allocates_nothing_over_the_scene_s_frames() {
    let mut world = World::new(11, ample());
    let mut first = u64::MAX;
    let mut later = 0;
    let mut frames = 0;
    // `plan` is timed alone: the frame's writes and `frame_begin` allocate as they like
    let mut crossed: Vec<u32> = Vec::new();
    for n in 1..=12u32 {
        if n > 1 {
            world.begin();
        }
        match n {
            3 => {
                world.move_rows(0, 3);
                crossed = world.crossfade(1, 3, -0.4);
            }
            5 => world.settle(&crossed),
            6 => {
                for _ in 0..8 {
                    world.free(10);
                }
                for at in 0..8 {
                    world.make(at % GROUPS);
                }
            }
            _ => {}
        }
        world.write_inputs();
        let (_, allocated) = allocations(|| {
            let _ = frame::plan(&mut world.host.core);
        });
        if n == 1 {
            first = allocated;
        } else {
            later += allocated;
        }
        frames += 1;
    }
    assert_eq!(frames, 12);
    assert_eq!(
        later, 0,
        "plan allocated after the first frame (the first made {first})"
    );
    assert_eq!(first, 0, "the first plan allocated");
}
