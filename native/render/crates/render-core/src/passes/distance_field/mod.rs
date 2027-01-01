//! The global distance field (CM4, task D8c1; ADR 0784 §1–2): the distance to the scene's nearest surface, in four
//! clipmaps of voxels round the main camera, for the rays of many lights (D8c2) and of global illumination (D8c3). It is
//! Unreal's: mesh distance fields composed into a camera's clipmaps, whose content scrolls with it and is merged again
//! only where something changed.
//!
//! ```text
//! scene tables ─ feed ─► instances ─► schedule ─► bricks, lists ─┐
//!              └ meshes ─► atlas ─► pages, entries ──────────────┼─► kernels field.merge_0..3 ─► field.clipmap0..3
//!              └ heights ─► its kernel ─► samples ───────────────┘                               field.uniforms
//! ```
//!
//! | Module | What it knows |
//! |---|---|
//! | [`feed`] | which rows of the field instance table (33) are in the field, and as what |
//! | [`instances`] | the kernels' row of each, what moves, which are near a place |
//! | [`meshes`] | the meshes' own voxels as the host sent them ([`DistanceField::send_mesh_field`]) |
//! | [`atlas`] | which of them the GPU holds, and where |
//! | [`heights`] | the terrains' samples |
//! | [`schedule`], [`clipmap`] | which bricks are merged a frame, how, and with which instances |
//! | [`trace`] | the rays through it, as WGSL for a pass of a text of its own |
//!
//! This file is the kind: it declares the graph's resources, writes what changed, and runs the kernels
//! (`crate::kernels::field`, generated from the TypeScript's) as one chain, before the frame's first module.
//!
//! # When there is a field
//!
//! While the frame has a [`GlobalIllumination`] record whose `field_size` is not 0, which the host writes for global
//! illumination and for many lights (`gi/giRules.ts`). Without one the kind declares nothing, follows nothing and keeps
//! nothing but the voxels it was sent. A device without `texture-formats-tier1` has none (R171): the chain names what
//! it lacks on the error ring, once, and the rest of the frame draws.
//!
//! # A frame
//!
//! [`Kind::setup`] follows the tables and plans the merge; [`Kind::execute`] writes and dispatches. **A plan whose
//! kernels could not run** (their pipelines compile) stays the plan: what changed meanwhile gathers for the next one.
//! What a reader may trust ([`UNIFORMS`]) follows the content alone: a clipmap's record says what the last merge that
//! ran left in it. **A still frame** writes nothing, dispatches nothing and allocates nothing.
//!
//! # What a reader binds
//!
//! The names of [`crate::kernels::field`]'s table: [`UNIFORMS`] (`layout::field_uniforms`), `field.clipmap0` to `3`,
//! [`COUNTERS`], and for a pass that reads the merge's own input [`INSTANCES`], [`ENTRIES`], `field.bricks`,
//! `field.pairs`, `field.heightmaps`, [`heights::SAMPLES`]. All are persistent and made by this kind's pass, so its
//! reader comes after it in the frame, and finds them only in a frame that [`DistanceField::rules`] answers for.

pub mod atlas;
pub mod clipmap;
pub mod feed;
pub mod heights;
pub mod instances;
pub mod meshes;
pub mod schedule;
pub mod trace;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{pass_name, tier_flags};
use render_abi::{FieldInstance, GlobalIllumination, Mesh, MeshField, View};
use render_device::{
    buffer_usage, texture_usage, ComputePipelineDesc, Device, RenderPipelineDesc, ShaderId, TextureDimension,
    TextureFormat, TextureWrite,
};

use super::kinds::{key, BuiltIn, Kind, Run, Setup};
use super::scene::{bytes_of, fill, room};
use super::{CoreFrame, CORE_FRAME};
use crate::gpu::{Label, PooledTexture, TextureSpec};
use crate::graph::spec::{
    ChainArgs, ChainRoom, ChainRun, ChainSpec, Create, Dispatch, GivenTexture, Link, Made, PassSpec, Repeat, Step,
};
use crate::graph::{BufferDecl, GraphState, TextureDecl};
use crate::kernels::field as kernels;
use crate::kernels::field::layout::{self, field_entry, field_globals, field_uniforms};
use crate::lights::volumes;
use crate::pipeline::keys::{self, Pass};
use crate::{Capacities, FrameContext, Status};

use atlas::{Atlas, Entry, Upload, UPLOAD_BYTES};
use clipmap::{Clipmap, BRICK_VOXELS, CLIPMAPS};
use feed::Feed;
use heights::{Heights, HEIGHTS};
use instances::{Bounds, Instances, ROW_WORDS};
use meshes::Meshes;
use schedule::{Budget, Schedule};

/// The range of the kernels' pipeline keys.
pub const KEYS: u8 = Pass::DistanceField.id();
/// Its graph passes a frame.
pub const PASSES: usize = 1;

/// What a reader needs to find its way: each clipmap's place, its valid box and its voxel, the rays' step cap.
pub const UNIFORMS: &str = "field.uniforms";
/// The kernels' counts of the last frame that merged; the rays' own, for a reader that counts them.
pub const COUNTERS: &str = "field.counters";
/// The instances, by their row in table 33 (`layout::instance`).
pub const INSTANCES: &str = "field.instances";
/// The meshes' places in the atlas, by their row in the mesh table (`layout::field_entry`).
pub const ENTRIES: &str = "field.entries";
/// The clipmaps' distances.
pub const CLIPMAP: [&str; CLIPMAPS] = ["field.clipmap0", "field.clipmap1", "field.clipmap2", "field.clipmap3"];
const MERGE_PARAMS: &str = "field.merge_params";
/// The bricks the frame merges, clipmap after clipmap.
pub const BRICKS: &str = "field.bricks";
const PAIRS: &str = "field.pairs";
const STASH: &str = "field.stash";
const HEIGHTMAPS: &str = "field.heightmaps";

/// The module it is declared before: the frame's first.
const BEFORE: Pass = CORE_FRAME[0];
/// Frames between two repacks of the atlas, and between two looks at the distances of what moved
/// (`merge.ts`' `ATLAS_REFRESH_FRAMES`).
const ATLAS_FRAMES: u32 = 30;
/// Rows between two changed ones that are written with them rather than a write each.
const ROW_GAP: u32 = 4;
/// Dirty boxes kept while no plan can run; past them the next plan is a cut, which needs none.
const DIRTY_MOST: usize = 4096;
/// Repetitions of the chain: a clipmap each, then the heights' map.
const REPEATS: usize = CLIPMAPS + 1;
/// Words of a record of the merge's parameters, and of what stands between two.
const PARAMS: usize = 256 / 4;

const MERGE: [Step<'static>; 1] = [Step {
    entry: "main",
    dispatch: Dispatch::Count { counter: 0, per_group: 1 },
}];
static KERNELS: [PassSpec<'static>; REPEATS] = [
    kernels::MERGE_0.spec(KEYS, 1, &MERGE),
    kernels::MERGE_1.spec(KEYS, 2, &MERGE),
    kernels::MERGE_2.spec(KEYS, 3, &MERGE),
    kernels::MERGE_3.spec(KEYS, 4, &MERGE),
    HEIGHTS,
];
/// The kernels' links, one a repetition; the heights' is first in a frame that has it.
const LINKS: [Link<'static>; REPEATS] = [
    Link { kernels: &[0], repeat: 0 },
    Link { kernels: &[1], repeat: 1 },
    Link { kernels: &[2], repeat: 2 },
    Link { kernels: &[3], repeat: 3 },
    Link { kernels: &[4], repeat: heights::REPEAT as u16 },
];

fn chain(creates: &[Create]) -> ChainSpec<'_> {
    ChainSpec {
        creates,
        uploads: &[UNIFORMS, MERGE_PARAMS, INSTANCES, ENTRIES, BRICKS, PAIRS, COUNTERS, HEIGHTMAPS],
        kernels: &KERNELS,
        timing: pass_name::DISTANCE_FIELD,
        ..ChainSpec::new("distanceField", "distance_field/merge/chain")
    }
}

/// The field's sizes and budgets (`gi/giRules.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rules {
    /// Voxels a side of a clipmap.
    pub size: u32,
    /// The most steps a ray takes.
    pub steps: u32,
    /// The atlas' pages at most.
    pub pages: u32,
    /// The bytes the fields in it may take.
    pub atlas_bytes: u64,
}

impl Rules {
    /// The frame's, when it has a field: its tier says the sizes, and one of the field's two readers, global
    /// illumination and the many lights, runs.
    pub fn of(frame: &FrameContext) -> Option<Rules> {
        if frame.settings.tier_flags & (tier_flags::GLOBAL_ILLUMINATION | tier_flags::MANY_LIGHTS) == 0 {
            return None;
        }
        let gi = frame.records.one::<GlobalIllumination>()?;
        let size = u32::from(gi.field_size);
        let page = u64::from(atlas::PAGE_SIZE).pow(3);
        let atlas_bytes = u64::from(gi.field_atlas_bytes);
        let known = matches!(size, 128 | 192 | 256);
        known.then(|| Rules {
            size,
            steps: u32::from(gi.field_steps),
            pages: atlas_bytes.div_ceil(page).clamp(1, u64::from(layout::MAX_ATLAS_PAGES)) as u32,
            atlas_bytes,
        })
    }

    /// The merge's budget: half of the field's bricks a frame, so a cut fills in two.
    pub fn budget(&self) -> Budget {
        let side = self.size / BRICK_VOXELS as u32;
        Budget {
            size: self.size,
            bricks: CLIPMAPS as u32 * side.pow(3) / 2,
            stash: if self.size >= 256 { 16384 } else { 8192 },
        }
    }
}

/// What the field holds and did, for diagnostics.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    /// The rows of table 33 in the field and left out.
    pub rows: feed::Counts,
    /// The last merge planned.
    pub merge: schedule::Stats,
    pub atlas: atlas::Counts,
    /// The atlas' pages made.
    pub pages: u32,
    /// Bytes written to its pages in the last frame.
    pub uploaded: u64,
    /// Meshes whose voxels were sent, and the bytes the core keeps of them.
    pub meshes: u32,
    pub voxels: u64,
}

/// The merge of a frame, as one is told of it that keeps something for each brick beside the field's distances
/// ([`DistanceField::merge`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Merge {
    /// The bricks it merges, the first of [`BRICKS`]; 0: none this frame.
    pub bricks: u32,
    /// Each clipmap's corner once it ran, in its voxels from the render origin.
    pub corners: [[i32; 3]; CLIPMAPS],
    /// How many merges ran once it did ([`DistanceField::merges`]).
    pub ran: u32,
    /// No brick is left that holds nothing of the World.
    pub whole: bool,
}

/// What the frame knows of the field (`FrameContext::field`): told by its `setup` and, once it merged, by its work;
/// read by who keeps something for each brick beside it, in the passes after its own.
#[derive(Clone, Copy, Debug, Default)]
pub struct Told {
    /// None where the frame has no field, or one of which nothing stands yet.
    pub merge: Option<Merge>,
    /// How many merges ran, of whatever field: [`Merge::ran`] once the frame's did.
    pub merges: u32,
    /// The atlas' pages as a kernel reads them, one texture of nothing for each that is not made.
    pub pages: [GivenTexture; layout::MAX_ATLAS_PAGES as usize],
    /// Asks the field to merge every brick again from the next frame on, as on a cut: for a reader that saw none of them
    /// merge.
    pub anew: bool,
}

/// The kind.
#[derive(Debug, Default)]
pub struct DistanceField {
    meshes: Meshes,
    feed: Feed,
    instances: Instances,
    atlas: Atlas,
    heights: Heights,
    schedule: Schedule,
    rules: Option<Rules>,
    /// The rows of the field's buffers: the instances', the meshes'.
    rows: [u32; 2],
    creates: Vec<Create>,
    run: ChainRun,
    /// The device and the render origin its content is of.
    epoch: u32,
    origin: [f64; 3],

    /// The plan has yet to run; it is in the buffers.
    planned: bool,
    sent: bool,
    /// The clipmaps as the last merge that ran left them.
    shown: [Clipmap; CLIPMAPS],
    /// The merges that ran, whatever field they were of.
    merges: u32,
    /// Room of the bricks' and the pairs' buffers.
    room: [u32; 2],

    tick: u32,
    packed: u32,
    /// The atlas is to be looked at: now, when a repack may be, or because something moved since.
    due: bool,
    again: bool,
    moved: bool,
    looked_from: [i32; 3],
    /// A mesh's instances near and the nearest's distance; whether its entry changed.
    near: Vec<(u32, f32)>,
    entered: Vec<bool>,
    /// The entries the instances were merged with, each with its field's number.
    entries: Vec<(Entry, u32)>,
    uploads: Vec<Upload>,
    uploaded: u64,
    changed: Vec<u32>,

    /// The graph's objects as last seen, by [`KEPT`].
    objects: [Option<(u32, u32)>; KEPT.len()],
    pages: [Option<PooledTexture>; layout::MAX_ATLAS_PAGES as usize],
    no_page: Option<PooledTexture>,
    /// The device refused a page: none is asked of it again.
    refused: bool,
    params: Vec<u32>,
    uniforms: Vec<u32>,
}

/// The field in the engine's table of kinds.
fn field_of(kinds: &mut BuiltIn) -> &mut DistanceField {
    // The seventeen kinds up to the virtual shadow maps, then the field: a table in another order does not compile
    &mut kinds.1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .0
}

/// Runs `call` with the field of `core`'s kinds: what the boundary's `mesh_field` does.
pub fn with_field<R>(core: &mut crate::Core, call: impl FnOnce(&mut DistanceField) -> R) -> R {
    call(field_of(core.passes.kinds_mut()))
}

/// The resources whose content outlives a frame: a new object of one holds nothing.
const KEPT: [&str; 11] = [
    CLIPMAP[0], CLIPMAP[1], CLIPMAP[2], CLIPMAP[3], STASH, heights::SAMPLES, INSTANCES, ENTRIES, HEIGHTMAPS, UNIFORMS,
    MERGE_PARAMS,
];
/// Of [`KEPT`], how many are the merge's own output; and the heights'.
const OF_MERGE: usize = 5;
const OF_HEIGHTS: usize = 5;

impl DistanceField {
    /// A mesh's own field ([`MeshField`] and its voxels), at any time between two frames; [`Meshes::send`] says the
    /// rest.
    pub fn send_mesh_field(&mut self, record: &MeshField, voxels: &[u8], unpose: Option<&[f32; 16]>) -> Status {
        self.meshes.send(record, voxels, unpose)
    }

    /// The field's rules this frame; none when it has no field, or its device can have none.
    pub fn rules(&self) -> Option<Rules> {
        self.rules
    }

    /// The clipmaps as a reader finds them this frame.
    pub fn clipmaps(&self) -> &[Clipmap; CLIPMAPS] {
        &self.shown
    }

    /// Whether every brick of every clipmap is merged with the scene as it is.
    pub fn settled(&self) -> bool {
        let whole = |k: usize| self.shown[k] == self.schedule.clipmaps()[k] && !self.shown[k].is_empty();
        let quiet = !self.planned && self.schedule.stats().pending == 0 && self.instances.dirty().is_empty();
        self.rules.is_some() && quiet && (0..CLIPMAPS).all(whole)
    }

    /// What this frame's merge does, from the field's `setup` on.
    fn merge(&self) -> Option<Merge> {
        self.rules?;
        let merges = self.planned && !self.heights.restoring();
        let clipmaps = if merges { self.schedule.clipmaps() } else { &self.shown };
        clipmaps.iter().all(|clipmap| clipmap.placed).then(|| Merge {
            bricks: if merges { self.schedule.bricks().len() as u32 } else { 0 },
            corners: clipmaps.map(|clipmap| clipmap.origin),
            ran: self.merges.wrapping_add(u32::from(merges)),
            whole: clipmaps.iter().all(|clipmap| clipmap.is_whole(self.schedule.budget().size as i32)),
        })
    }

    fn pages(&self) -> [GivenTexture; layout::MAX_ATLAS_PAGES as usize] {
        self.pages.map(|page| {
            let page = page.or(self.no_page);
            page.map_or(GivenTexture::default(), |page| GivenTexture { view: page.view, generation: page.generation })
        })
    }

    pub fn stats(&self) -> Stats {
        let (meshes, voxels) = self.meshes.held();
        Stats {
            rows: feed::Counts { without_heights: self.heights.waiting(), ..self.feed.counts() },
            merge: self.schedule.stats(),
            atlas: self.atlas.counts(),
            pages: self.pages.iter().flatten().count() as u32,
            uploaded: self.uploaded,
            meshes,
            voxels,
        }
    }

    /// Follows nothing from now on, and holds nothing of the scene but the voxels.
    fn stop(&mut self) {
        if self.rules.take().is_none() {
            return;
        }
        self.feed.clear();
        self.instances.clear();
        self.heights.clear();
        self.atlas.start(0, 0);
        self.uploads.clear();
        self.schedule.forget();
        self.planned = false;
        self.shown = Default::default();
        self.objects = Default::default();
    }

    /// The frame's passes. `anew`: every brick is to merge again.
    fn set_up(&mut self, anew: bool, setup: &mut Setup<'_>) {
        let frame = setup.frame;
        // (a table may hold more rows than were asked for)
        let rows = [FieldInstance::DESC.id, Mesh::DESC.id].map(|table| frame.scene.rows(table));
        let more = (0..2).any(|i| rows[i] > self.rows[i]);
        let fits = self.rows[0] != 0 && (!more || self.make_room(rows));
        let rules = Rules::of(frame).filter(|_| fits);
        let able = KERNELS.iter().all(|kernel| kernel.check_on(&setup.caps).is_ok());
        if core::mem::replace(&mut self.epoch, frame.device_epoch) != frame.device_epoch {
            self.new_device();
        }
        let started = match rules {
            Some(rules) if able => self.rules == Some(rules) || self.start(rules),
            _ => false,
        };
        if !started {
            self.stop();
            // SAFETY: after the plan nothing writes the meshes until the next frame begins.
            let generations = frame.scene.meshes();
            let generations = unsafe { generations.column(Mesh::gen) };
            self.meshes.follow(generations, frame.scene.new_page);
            // The chain says by name what this device lacks; and pages that are left go back in the pass' own frame.
            match self.rows[0] != 0 && (rules.is_some() || self.no_page.is_some()) {
                true => self.declare(setup),
                false => self.run.idle(),
            }
            return;
        }
        if frame.scene.new_page {
            self.feed.clear();
            self.instances.clear();
            self.heights.clear();
            self.schedule.forget();
            (self.planned, self.shown) = (false, Default::default());
        }
        if anew {
            self.schedule.forget();
            self.planned = false;
        }
        // The frame before ends here, not with its plan: its kernels read which instances moved. While they have yet to
        // run none settles.
        if !self.planned {
            self.instances.end_frame();
        }
        let shifted = self.follow_origin(frame.settings.render_origin);
        let into = feed::Into {
            instances: &mut self.instances,
            schedule: &mut self.schedule,
            atlas: &mut self.atlas,
            meshes: &mut self.meshes,
            heights: &mut self.heights,
        };
        let changed = self.feed.follow(&frame.scene, shifted, into);
        self.follow_atlas(changed);
        self.plan(frame);
        self.declare(setup);
    }

    /// Starts a field of `rules`. False when there is no memory.
    fn start(&mut self, rules: Rules) -> bool {
        self.stop();
        let budget = rules.budget();
        let [rows, meshes] = self.rows.map(|rows| rows as usize);
        // What the schedule and the instances are about to take, asked for in one piece: they take it unasked.
        let bricks = CLIPMAPS * (rules.size as usize / BRICK_VOXELS as usize).pow(3);
        let bytes = bricks * 64 + budget.stash as usize * 16 + rows * (ROW_WORDS * 4 + 160);
        if !room(&mut Vec::<u8>::new(), bytes)
            || !fill(&mut self.near, meshes, (0, f32::INFINITY))
            || !fill(&mut self.entered, meshes, false)
            || !fill(&mut self.entries, meshes, ([0; field_entry::WORDS as usize], 0))
            || !fill(&mut self.params, PARAMS * REPEATS, 0)
            || !fill(&mut self.uniforms, field_uniforms::WORDS as usize, 0)
            || !room(&mut self.uploads, 2 * meshes)
            || !room(&mut self.changed, rows)
        {
            return false;
        }
        self.schedule.start(budget);
        self.instances.reserve(rows);
        self.atlas.reserve(meshes);
        self.atlas.start(rules.pages as usize, rules.atlas_bytes);
        self.heights.reserve();
        self.feed.clear();
        self.entries.fill(([0; field_entry::WORDS as usize], 0));
        self.room = [budget.bricks.max(1024), 4096];
        self.due = true;
        self.rules = Some(rules);
        true
    }

    /// Room for `rows` field instances and meshes. False, and the room it had, when there is no memory.
    fn make_room(&mut self, rows: [u32; 2]) -> bool {
        self.rows = core::array::from_fn(|i| self.rows[i].max(rows[i]));
        if !room(&mut self.creates, 16) {
            return false;
        }
        self.make();
        let most = ChainRoom { repeats: REPEATS, runs: REPEATS, views: 0 };
        if !self.run.reserve(&chain(&self.creates), &most, 0) {
            return false;
        }
        let [rows, meshes] = self.rows.map(|rows| rows as usize);
        self.rules.is_none()
            || fill(&mut self.near, meshes, (0, f32::INFINITY))
                && fill(&mut self.entered, meshes, false)
                && fill(&mut self.entries, meshes, ([0; field_entry::WORDS as usize], 0))
                && room(&mut self.changed, rows)
                && {
                    self.instances.reserve(rows);
                    self.atlas.reserve(meshes);
                    true
                }
    }

    /// The device was replaced: what the GPU held is gone, what the core knows is not.
    fn new_device(&mut self) {
        self.atlas.forget();
        self.uploads.clear();
        self.schedule.forget();
        self.heights.new_device();
        self.planned = false;
        self.shown = Default::default();
        self.objects = Default::default();
        // (the pool forgot the old device's textures itself)
        self.pages = Default::default();
        self.no_page = None;
        self.refused = false;
        self.sent = false;
    }

    /// The space moved under the field: its content, its instances and its valid boxes go with it.
    fn follow_origin(&mut self, origin: [f64; 3]) -> bool {
        let by: [f64; 3] = core::array::from_fn(|a| origin[a] - self.origin[a]);
        self.origin = origin;
        if by == [0.0; 3] {
            return false;
        }
        self.instances.rebase(by);
        self.schedule.rebase(by);
        if core::mem::take(&mut self.planned) {
            // (its bricks are of the space before)
            self.schedule.forget();
        }
        // (this frame's plan says what holds in the space after; a merge that cannot run leaves nothing to trust)
        self.shown = Default::default();
        true
    }

    /// The atlas' part of a frame: which meshes are near, what is resident, what is written; and the bricks round the
    /// instances of a mesh whose field came, went or changed its resolution merge again.
    fn follow_atlas(&mut self, changed: bool) {
        self.tick = self.tick.wrapping_add(1);
        let far = self.schedule.clipmaps()[CLIPMAPS - 1];
        let may_pack = self.atlas.counts().repacks == 0 || self.tick.wrapping_sub(self.packed) >= ATLAS_FRAMES;
        let scrolled = core::mem::replace(&mut self.looked_from, far.origin) != far.origin;
        let aged = self.moved && self.tick.is_multiple_of(ATLAS_FRAMES);
        self.due |= changed || scrolled || aged || self.again && may_pack;
        if !self.uploads.is_empty() {
            return; // (the frame before wrote nothing)
        }
        if self.due {
            (self.due, self.moved, self.again) = (false, false, !may_pack);
            self.look(&far);
            let repacks = self.atlas.counts().repacks;
            self.atlas.update(may_pack);
            if self.atlas.counts().repacks != repacks {
                self.packed = self.tick;
            }
        }
        let made = self.pages.iter().enumerate();
        let made = made.fold(0, |bits, (n, page)| bits | u32::from(page.is_some()) << n);
        self.atlas.take(UPLOAD_BYTES, made, &mut self.uploads);

        let mut any = false;
        for &mesh in self.atlas.changed() {
            let at = mesh as usize;
            let (entry, version) = (self.atlas.entry(at), self.atlas.version(at));
            let (was, was_version) = core::mem::replace(&mut self.entries[at], (entry, version));
            // (the same field at the same resolution in another place of the atlas is the same content)
            let flags = field_entry::FLAGS as usize;
            self.entered[at] = was[flags] != entry[flags] || was_version != version;
            any |= self.entered[at];
        }
        if any {
            for row in 0..self.instances.used() {
                if mesh_of(self.instances.source(row)).is_some_and(|mesh| self.entered[mesh]) {
                    self.schedule.soil(self.instances.bounds(row));
                }
            }
            self.entered.fill(false);
        }
    }

    /// Counts each mesh's instances in the farthest clipmap, and finds the nearest's distance from its centre.
    fn look(&mut self, far: &Clipmap) {
        let voxel = self.schedule.voxels()[CLIPMAPS - 1];
        let size = f64::from(self.schedule.budget().size);
        let lo = far.origin.map(|o| f64::from(o) * voxel);
        self.near.fill((0, f32::INFINITY));
        for row in 0..self.instances.used() {
            let Some(mesh) = mesh_of(self.instances.source(row)) else {
                continue;
            };
            let b: Bounds = self.instances.bounds(row);
            let (mut distance, mut inside) = (0.0, true);
            for a in 0..3 {
                let (min, max) = (f64::from(b[a]), f64::from(b[a + 3]));
                let centre = lo[a] + size * voxel / 2.0;
                inside &= !far.placed || (max >= lo[a] && min <= lo[a] + size * voxel);
                let gap = (min - centre).max(centre - max).max(0.0);
                distance += gap * gap;
            }
            if inside {
                let near = &mut self.near[mesh];
                near.0 += 1;
                near.1 = near.1.min(libm::sqrt(distance) as f32);
            }
        }
        for (mesh, &(count, distance)) in self.near.iter().enumerate().take(self.atlas.len()) {
            self.atlas.want(mesh, count, distance);
        }
    }

    /// Plans the merge round the main camera, unless one has yet to run.
    fn plan(&mut self, frame: &FrameContext) {
        let views = frame.scene.views();
        // SAFETY: after the plan nothing writes the views until the next frame begins.
        let (flags, matrix) = unsafe { (views.column(View::flags), views.column(View::view_matrix)) };
        let count = usize::from(frame.settings.view_count).min(flags.len());
        let main = crate::lod::main_view(&flags[..count]);
        self.moved |= !self.instances.changed().is_empty();
        if let Some(main) = main.filter(|_| !self.planned && !self.heights.restoring()) {
            let eye = volumes::eye(&matrix[main]);
            if eye.iter().all(|v| v.is_finite()) {
                self.planned = self.schedule.plan(eye, false, &mut self.instances);
                self.sent = false;
                if !self.planned {
                    self.shown = *self.schedule.clipmaps();
                }
                for (room, need) in self.room.iter_mut().zip([self.schedule.bricks().len(), self.schedule.pairs().len()])
                {
                    *room = (*room).max((need as u32).next_power_of_two());
                }
            }
        }
        if self.instances.dirty().len() > DIRTY_MOST && self.instances.dirty().len() > self.instances.used() {
            self.instances.dirty_taken();
            self.schedule.forget();
            self.planned = false;
        }
    }

    /// What the chain makes this frame.
    fn make(&mut self) {
        const STORAGE: u32 = buffer_usage::STORAGE | buffer_usage::COPY_DST;
        const UNIFORM: u32 = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
        let Budget { size, stash, .. } = self.schedule.budget();
        let words = |count: u32, words: u32| u64::from(count.max(1)) * u64::from(words) * 4;
        let buffers = [
            (UNIFORMS, words(1, field_uniforms::WORDS), UNIFORM),
            (MERGE_PARAMS, words(REPEATS as u32, PARAMS as u32), UNIFORM),
            (INSTANCES, words(self.rows[0], ROW_WORDS as u32), STORAGE),
            (ENTRIES, words(self.rows[1], field_entry::WORDS), STORAGE),
            (BRICKS, words(self.room[0], layout::brick::WORDS), STORAGE),
            (PAIRS, words(self.room[1], 1), STORAGE),
            (STASH, words(stash, layout::stash_brick::WORDS), STORAGE),
            (COUNTERS, words(1, layout::field_counters::WORDS), STORAGE | buffer_usage::COPY_SRC),
            (HEIGHTMAPS, words(heights::MAPS as u32, layout::heightmap::WORDS), STORAGE),
            (heights::SAMPLES, self.heights.bytes().max(16), STORAGE),
        ];
        self.creates.clear();
        for (name, bytes, usage) in buffers {
            let decl = BufferDecl::new(bytes).usage(usage).persistent();
            self.creates.push(Create { name, made: Made::Buffer(decl) });
        }
        // Every use a reader makes of a clipmap is said here: one the graph met later would make it anew, empty.
        let usage = texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING;
        let decl = TextureDecl::fixed(TextureFormat::R8Unorm, size, size)
            .volume(size)
            .mips(layout::FIELD_MIPS)
            .usage(usage)
            .persistent();
        for name in CLIPMAP {
            self.creates.push(Create { name, made: Made::Texture(decl) });
        }
    }

    /// The chain declared for this frame.
    fn declare(&mut self, setup: &mut Setup<'_>) {
        self.make();
        let mut repeats = [Repeat::ONCE; REPEATS];
        let (mut links, mut linked) = ([LINKS[0]; REPEATS], 0);
        let mut link = |at: usize| {
            links[linked] = LINKS[at];
            linked += 1;
        };
        let mut textures = [GivenTexture::default(); heights::TEXTURE + 1];
        // (a page not made yet has nothing in it, and no entry names it)
        textures[..heights::TEXTURE].copy_from_slice(&self.pages());
        if let Some(job) = self.heights.job() {
            textures[heights::TEXTURE] = job;
            repeats[heights::REPEAT].size = self.heights.record().0;
            link(heights::REPEAT);
        }
        if self.planned && !self.heights.restoring() {
            for (k, repeat) in repeats[..CLIPMAPS].iter_mut().enumerate() {
                repeat.counts[0] = self.schedule.range(k).1;
                if repeat.counts[0] != 0 {
                    link(k);
                }
            }
        }
        let args = ChainArgs {
            repeats: &repeats,
            links: &links[..linked],
            views: &[],
            rows: Default::default(),
            given: &[],
            textures: &textures,
        };
        self.run.setup(&chain(&self.creates), setup, &args);
    }

    /// Makes the pages the atlas has places in, and the texture that stands for the others.
    fn make_pages<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let used = self.atlas.pages_used();
        let wants = |n: usize, page: &Option<PooledTexture>| page.is_none() && used >> n & 1 != 0;
        for page in self.pages.iter_mut().skip(self.rules.map_or(0, |rules| rules.pages as usize)) {
            if let Some(page) = page.take() {
                frame.gpu.texture_release(page);
            }
        }
        let some = self.no_page.is_none() || self.pages.iter().enumerate().any(|(n, page)| wants(n, page));
        if self.refused || !some {
            return;
        }
        let spec = |side: u32| TextureSpec {
            width: side,
            height: side,
            depth_or_layers: side,
            dimension: TextureDimension::D3,
            format: TextureFormat::R8Unorm,
            usage: texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
            ..TextureSpec::default()
        };
        let mut make = |name, side| {
            let label = Label::new("distance_field", "atlas", name);
            frame.gpu.texture_new(frame.device, label, &spec(side)).ok()
        };
        const NAMES: [&str; layout::MAX_ATLAS_PAGES as usize] = ["0", "1", "2", "3", "4", "5", "6", "7"];
        if self.no_page.is_none() {
            self.no_page = make("none", 1);
            self.refused = self.no_page.is_none();
        }
        for (n, page) in self.pages.iter_mut().enumerate() {
            if !self.refused && wants(n, page) {
                *page = make(NAMES[n], atlas::PAGE_SIZE);
                self.refused = page.is_none();
            }
        }
    }

    /// Whether the graph's object of [`KEPT`]`[at]` holds what was written to it: false once for each new one.
    fn holds(&mut self, at: usize, graph: &GraphState) -> bool {
        let now = graph.object_in(KEPT[at], 0);
        now.is_none() || core::mem::replace(&mut self.objects[at], now) == now
    }

    /// The frame's writes and dispatches.
    fn work<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.make_pages(frame);
        let mut lost = false;
        for at in 0..OF_MERGE {
            // (into the first there is nothing was merged)
            let had = self.objects[at].is_some();
            lost |= !self.holds(at, frame.graph) && had;
        }
        if lost {
            self.schedule.forget();
            self.planned = false;
            self.shown = Default::default();
        }
        if !self.holds(OF_HEIGHTS, frame.graph) && self.heights.any() {
            // (the chain was declared to merge with what it held)
            self.heights.forget();
            lost = true;
        }
        let merges = self.planned && !self.heights.restoring();
        let runs = !lost && self.heights.ready(frame.gpu, frame.device);

        let status = self.write(merges, frame);
        if status != Status::Ok {
            self.written_again();
            return status;
        }
        let status = match runs {
            true => self.run.execute(&chain(&self.creates), run, frame),
            false => Status::Ok,
        };
        if status != Status::Ok {
            return status;
        }
        if self.run.ran() {
            self.heights.was_read();
            if merges {
                self.merges = self.merges.wrapping_add(1);
                self.planned = false;
                self.shown = *self.schedule.clipmaps();
            }
        }
        self.heights.next(frame.gpu, frame.device);
        let status = self.write_uniforms(frame);
        if status != Status::Ok {
            self.written_again();
        }
        status
    }

    /// A write was refused: what the buffers were to hold is written whole in the next frame.
    fn written_again(&mut self) {
        self.objects[OF_HEIGHTS + 1..].fill(None);
        self.sent = false;
    }

    /// Writes what the kernels read and changed.
    fn write<D: Device>(&mut self, merges: bool, frame: &mut CoreFrame<'_, D>) -> Status {
        let mut out = Writer { status: Status::Ok, run: &self.run, creates: &self.creates, frame };
        self.uploaded = 0;
        for upload in &self.uploads {
            let (Some(page), Some(voxels)) = (self.pages[upload.page as usize], self.meshes.voxels(upload)) else {
                continue;
            };
            let [width, height, _] = upload.dims;
            let write = TextureWrite {
                mip: 0,
                origin: upload.texel,
                size: upload.dims,
                bytes_per_row: width,
                rows_per_image: height,
            };
            if out.frame.device.texture_write(page.texture, &write, voxels).is_err() {
                return Status::Device;
            }
            self.uploaded += voxels.len() as u64;
        }
        self.uploads.clear();

        let mut holds = |at: usize| {
            let now = out.frame.graph.object_in(KEPT[at], 0);
            now.is_none() || core::mem::replace(&mut self.objects[at], now) == now
        };
        let [instances, entries, maps, uniforms, params] = [6, 7, 8, 9, 10].map(&mut holds);
        if !uniforms {
            self.uniforms.fill(u32::MAX);
        }

        if !instances {
            out.words(INSTANCES, 0, self.instances.rows()[..self.instances.used()].as_flattened());
            self.instances.rows_taken();
        } else if !self.instances.changed().is_empty() {
            self.changed.clear();
            self.changed.extend_from_slice(self.instances.changed());
            self.changed.sort_unstable();
            for rows in self.changed.chunk_by(|a, b| b - a <= ROW_GAP) {
                let (first, last) = (rows[0] as usize, rows[rows.len() - 1] as usize);
                out.words(INSTANCES, first * ROW_WORDS, self.instances.rows()[first..=last].as_flattened());
            }
            self.instances.rows_taken();
        }
        if !entries {
            for mesh in (0..self.atlas.len()).filter(|&mesh| self.atlas.field(mesh).is_some()) {
                out.words(ENTRIES, mesh * field_entry::WORDS as usize, &self.atlas.entry(mesh));
            }
        } else {
            for &mesh in self.atlas.changed() {
                let mesh = mesh as usize;
                out.words(ENTRIES, mesh * field_entry::WORDS as usize, &self.atlas.entry(mesh));
            }
        }
        self.atlas.changes_taken();
        if let Some(records) = self.heights.records(!maps) {
            out.words(HEIGHTMAPS, 0, records.as_flattened());
        }

        if merges && !self.sent {
            out.words(BRICKS, 0, self.schedule.bricks().as_flattened());
            out.words(PAIRS, 0, self.schedule.pairs());
            out.words(COUNTERS, 0, &[0; layout::field_counters::WORDS as usize]);
        }
        let mut words = [0; PARAMS * REPEATS];
        if merges {
            for k in 0..CLIPMAPS {
                self.write_params(k, &mut words[k * PARAMS..]);
            }
        }
        let (_, record) = self.heights.record();
        words[heights::REPEAT * PARAMS..][..record.len()].copy_from_slice(&record);
        if (merges || self.heights.job().is_some()) && !(params && self.params == words) {
            out.words(MERGE_PARAMS, 0, &words);
            self.params.copy_from_slice(&words);
        }
        let status = out.status;
        self.sent |= merges;
        status
    }

    /// Clipmap `k`'s record of the merge's parameters (`merge.ts`' uniform of `mergeKernelWgsl`).
    fn write_params(&self, k: usize, words: &mut [u32]) {
        let map = &self.schedule.clipmaps()[k];
        let (first, count) = self.schedule.range(k);
        for a in 0..3 {
            words[a] = (map.origin[a] / BRICK_VOXELS) as u32;
        }
        let earlier = (0..k).any(|k| self.schedule.range(k).1 != 0);
        words[3] = k as u32;
        words[4] = (self.schedule.voxels()[k] as f32).to_bits();
        words[5] = self.schedule.budget().size / BRICK_VOXELS as u32;
        words[6] = first;
        // (counted once: by the frame's first clipmap with work)
        words[7] = if earlier { 0 } else { self.schedule.stats().pending };
        words[8] = count;
    }

    /// The readers' block, when it says anything else than before.
    fn write_uniforms<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(rules) = self.rules else {
            return Status::Ok;
        };
        let mut words = [0; field_uniforms::WORDS as usize];
        for (k, map) in self.shown.iter().enumerate() {
            let at = k * layout::clipmap::WORDS as usize;
            map.write(self.schedule.voxels()[k], rules.size, &mut words[at..]);
        }
        let globals = &mut words[field_uniforms::GLOBALS as usize..];
        globals[field_globals::CLIPMAP_COUNT as usize] = CLIPMAPS as u32;
        globals[field_globals::STEPS as usize] = rules.steps;
        // (no ray leaves the fine levels for a coarse one by its distance: the step cap bounds its cost)
        globals[field_globals::COARSE_DISTANCE as usize] = 1e30f32.to_bits();
        if self.uniforms == words {
            return Status::Ok;
        }
        self.uniforms.copy_from_slice(&words);
        let mut out = Writer { status: Status::Ok, run: &self.run, creates: &self.creates, frame };
        out.words(UNIFORMS, 0, &words);
        out.status
    }

    fn release_pages<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        for page in self.pages.iter_mut().chain([&mut self.no_page]) {
            if let Some(page) = page.take() {
                frame.gpu.texture_release(page);
            }
        }
    }
}

/// The mesh row an instance's source names.
fn mesh_of(source: u32) -> Option<usize> {
    let kind = source >> layout::instance_source::KIND_SHIFT;
    (kind == layout::instance_source::MESH).then_some((source & layout::instance_source::INDEX_MASK) as usize)
}

/// The chain's uploads of a frame, and the first that was refused.
struct Writer<'a, 'f, D: Device> {
    status: Status,
    run: &'a ChainRun,
    creates: &'a [Create],
    frame: &'a mut CoreFrame<'f, D>,
}

impl<D: Device> Writer<'_, '_, D> {
    /// Writes `words` at word `at` of `name`.
    fn words(&mut self, name: &str, at: usize, words: &[u32]) {
        if self.status == Status::Ok && !words.is_empty() {
            let chain = chain(self.creates);
            self.status = self.run.write(&chain, self.frame, name, at as u64 * 4, bytes_of(words));
        }
    }
}

impl Kind for DistanceField {
    const NAME: &'static str = "distanceField";
    const KEY: u8 = key::DISTANCE_FIELD;
    const KEYS: Option<u8> = Some(KEYS);
    const PASS_NAME: u32 = pass_name::DISTANCE_FIELD;

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        let rows = [capacities.field_instances, capacities.meshes];
        let more = (0..2).any(|i| rows[i] > self.rows[i]);
        rows[0] == 0 || !more || self.make_room(rows)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        let wanted = before == BEFORE && self.rows[0] != 0 && (Rules::of(frame).is_some() || self.no_page.is_some());
        if wanted { PASSES } else { 0 }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != BEFORE {
            return;
        }
        let told = &setup.frame.field;
        self.set_up(told.get().anew, setup);
        told.set(Told { merge: self.merge(), merges: self.merges, pages: self.pages(), anew: false });
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if !run.has(self.run.pass()) {
            return Status::Ok;
        }
        if self.rules.is_none() {
            self.release_pages(frame);
            return self.run.execute(&chain(&self.creates), run, frame);
        }
        let status = self.work(run, frame);
        frame.frame.field.get_mut().merges = self.merges;
        status
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        chain(&self.creates).module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        chain(&self.creates).module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        let none = Label::new(Self::NAME, "none", "none");
        chain(&self.creates).label_of(key).unwrap_or(none)
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        chain(&self.creates).is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.run.describe_compute(&chain(&self.creates), key, shader, make)
    }

    fn pipeline_describe<R>(&self, _key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        make(&keys::unmade(shader))
    }
}
