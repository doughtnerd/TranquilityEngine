//! What the frame's casters are to the virtual shadow maps (CM4, task D8b3a; `render/vsm/casters.ts`,
//! `render/babylon/virtualShadowCasters.ts`' rules): the rows of `vsm.casters`, the bins they are drawn in, the list of
//! those that move, and the boxes whose pages must be drawn or composed again.
//!
//! **The feed is the core's own.** The casters stage writes a row a casting instance and submesh (table 11,
//! `crate::casters`), with an id that is its own while its drawable lives; that id is the row of `vsm.casters`. What a
//! row is drawn with is the record the frame's kinds make of its batch, as for a cascade (`Kinds::caster_range_draws`
//! over the casters pass's ranges): what casts in a cascade casts here.
//!
//! **A bin** is what one indirect draw draws: a record (its mesh and index range, its variant, its material where the
//! material cuts or moves it), one handedness, and still or moving casters, whose pages lie in two pools.
//!
//! **Still and moving** is the casters stage's rule (`casters/owners.rs`; `lights/casterMotion.ts`). A still caster that
//! came, went or changed has the pages it was over and the pages it is over drawn again; one that only got another row,
//! or the same place from a moved render origin, has not. A mover's pages are composed again each frame.
//!
//! **What cannot be drawn yet** (a pipeline that compiles, a mesh or a texture on its way) is no caster until it can:
//! its rows are hidden ([`Table::set_ready`]), and the frame they are shown draws their pages. So no page is kept that lacks
//! a caster it was culled with.
//!
//! **The terrains** are casters with no row in table 11: their patches' rows follow the most the casters stage may have
//! (`terrain.rs`), and the crowds' agents' rows those (`crowds.rs`). A terrain's details have a row a bin after them
//! (`details.rs`).
//!
//! **Full.** Rows past [`ROWS`] and bins past [`BINS`] cast nothing, are counted and said once, and again when more are.
//! More still boxes than [`DIRTY`] draw every page again. Movers' boxes past it are joined in one, which composes more
//! pages than it need and leaves none out.

use alloc::vec::Vec;

use render_abi::tables::{batch_flags, caster_flags, caster_key};
use render_abi::{Capacities, Caster, Drawable, Instance, Material, Mesh, StaticBlock, Status};

use super::clusters::Clusters;
use super::crowds::{self, Crowds};
use super::details::Details;
use super::maps::Maps;
use super::paged::Holds;
use super::rows::Casters;
use super::terrain::{self, Terrains};
use crate::casters::NO_PASS;
use crate::kernels::vsm::layout::{bin as bin_words, caster as caster_words, caster_flags as row_flags, dirty, dirty_kind};
use crate::passes::kinds::tables::{caster_tables, CasterRows, CasterTables};
use crate::passes::kinds::{raster, BufferSlot, Buffers, CasterPlan, DrawRecord, Kinds, Range};
use crate::passes::scene::{bytes_of, draws_of, fill, room, warms};
use crate::graph::GraphState;
use crate::crowds::plan::Plan;
use crate::passes::kinds::{CrowdShadowCull, Terrain, TerrainDetails};
use crate::terrain::details;
use crate::terrain::names::VERTICES;
use crate::terrain::plan::ROWS_MOST;
use crate::results::Results;
use crate::FrameContext;

/// The rows of `vsm.casters` and of `vsm.mover_ids`, the bins of `vsm.bins`, the boxes of `vsm.dirty`.
pub const ROWS: usize = 65_536;
pub const BINS: usize = 1_024;
pub const DIRTY: usize = 4_096;

const ROW: usize = caster_words::WORDS as usize;
const BIN: usize = bin_words::WORDS as usize;
const BOX: usize = dirty::WORDS as usize;

const NONE: u16 = u16::MAX;
/// How far a caster may seem to have moved when the render origin did, metres: what is left of a f32.
pub const SHIFTED: f32 = 1e-3;
/// The sun level whose texel is a metre (`pageMath.ts`' `LEVEL_TEXEL_SHIFT`).
const METRE_LEVEL: f64 = 13.0;

/// A box: least x, y, z, then most.
pub type Box3 = [f32; 6];

/// The least sun level whose texel is `texel` metres or more; 0 for none.
fn level_of_texel(texel: f32) -> u32 {
    if texel > 0.0 {
        (libm::ceil(libm::log2(f64::from(texel)) - 1e-9) + METRE_LEVEL).max(0.0) as u32
    } else {
        0
    }
}

/// Where a caster is: its axes by their hash, and its place.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Pose {
    axes: u64,
    at: [f32; 3],
}

impl Pose {
    fn of(world: &[f32; 16]) -> Pose {
        let axes = [0, 1, 2, 4, 5, 6, 8, 9, 10].iter().fold(0xcbf2_9ce4_8422_2325, |hash, &at| mix(hash, world[at].to_bits()));
        Pose { axes, at: [world[12], world[13], world[14]] }
    }
}

pub fn mix(hash: u64, word: u32) -> u64 {
    (hash ^ u64::from(word)).wrapping_mul(0x9e37_79b9_7f4a_7c15).rotate_left(29)
}

/// What a row holds, and what it was made of.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Row {
    /// The plan it was last listed in; 0: none.
    listed: u32,
    /// The casters stage's.
    version: u32,
    bin: u16,
    /// Bits of `row_flags`.
    flags: u16,
    level: u32,
    /// The kind's number of the instance, where its chunks read tables by it.
    geometry: u32,
    fade: u32,
    pose: Pose,
    bounds: Box3,
    /// The records of the cluster model it is drawn from; 0: none.
    token: u32,
    /// Its entry of the instance streams this frame; [`NO_ENTRY`]: its place is its kind's to say.
    entry: u32,
}

const NO_ENTRY: u32 = u32::MAX;

const EMPTY: Row = Row {
    listed: 0,
    version: 0,
    bin: NONE,
    flags: 0,
    level: 0,
    geometry: 0,
    fade: 0,
    pose: Pose { axes: 0, at: [0.0; 3] },
    bounds: [0.0; 6],
    token: 0,
    entry: 0,
};

impl Row {
    fn has(&self, flag: u32) -> bool {
        u32::from(self.flags) & flag != 0
    }

    /// Whether it stands in the still pool's pages.
    fn still(&self) -> bool {
        self.listed != 0 && !self.has(row_flags::MOVER) && !self.has(row_flags::HIDDEN)
    }
}

/// What one indirect draw draws.
#[derive(Clone, Copy, Debug)]
pub struct Bin {
    /// Its record, with the frame's buffers; its instances are the bin's pairs.
    pub record: DrawRecord,
    pub mover: bool,
    /// The plan that last had a row in it.
    used: u32,
    /// Everything it draws with was there when it was last looked at.
    pub ready: bool,
    /// What its material's row says of its shape in a shadow, and whether that changed this frame.
    look: u64,
    changed: bool,
    /// The frame the render origin moved also wrote its mesh or its material: a row's new version is not of the origin
    /// alone.
    edited: bool,
}

impl Bin {
    /// What it draws, whether its casters stand or move.
    pub fn look(&self) -> u32 {
        hash_of(&self.record, false) as u32
    }

    /// Whether its material or its mesh was written anew this frame, so that its casters' shadows are others.
    pub fn changed(&self) -> bool {
        self.changed || self.edited
    }
}

/// `record` as a bin is told from another by: without the frame's buffers and instances.
fn identity(record: &DrawRecord) -> DrawRecord {
    DrawRecord {
        sort: 0,
        first_instance: 0,
        instances: 0,
        triangles: 0,
        data: record.data.map(|_| BufferSlot::NONE),
        vertex: BufferSlot::NONE,
        index: BufferSlot::NONE,
        raster: record.raster & !raster::TWIN,
        ..*record
    }
}

fn hash_of(record: &DrawRecord, mover: bool) -> u64 {
    [
        record.mesh_row,
        record.mesh_handle,
        record.index_start,
        record.index_count,
        record.material,
        record.own,
        u32::from(record.variant) | u32::from(record.kind) << 16 | u32::from(mover) << 24,
        u32::from(record.raster & raster::MIRRORED),
    ]
    .iter()
    .fold(0, |hash, &word| mix(hash, word))
}

/// The bins, and their places by hash: at most half full, so a search ends.
#[derive(Debug, Default)]
pub struct Bins {
    list: Vec<Option<Bin>>,
    places: Vec<u16>,
    /// How many are in use, the slots up to the last of them, and the draws' order.
    count: usize,
    high: usize,
    order: Vec<u16>,
    unsorted: bool,
}

impl Bins {
    pub fn get(&self, at: u16) -> Option<&Bin> {
        self.list.get(usize::from(at))?.as_ref()
    }

    fn reserve(&mut self) -> bool {
        let made = self.list.len() == BINS || (room(&mut self.list, BINS) && {
            self.list.resize(BINS, None);
            true
        });
        made && fill(&mut self.places, 4 * BINS, NONE) && room(&mut self.order, BINS)
    }

    fn clear(&mut self) {
        self.list.fill(None);
        self.places.fill(NONE);
        (self.count, self.high, self.unsorted) = (0, 0, true);
    }

    fn put(&mut self, at: u16, hash: u64) {
        let mask = self.places.len() - 1;
        let mut place = hash as usize & mask;
        while self.places[place] != NONE {
            place = (place + 1) & mask;
        }
        self.places[place] = at;
    }

    /// The bin of `record`, made when there is none; [`NONE`] when there is no slot left.
    pub fn of(&mut self, record: &DrawRecord, mover: bool, plan: u32) -> u16 {
        let (key, hash) = (identity(record), hash_of(record, mover));
        let mask = self.places.len() - 1;
        let mut place = hash as usize & mask;
        while self.places[place] != NONE {
            let at = self.places[place];
            if let Some(bin) = &mut self.list[usize::from(at)] {
                if bin.mover == mover && identity(&bin.record) == key {
                    bin.record = *record;
                    bin.used = plan;
                    return at;
                }
            }
            place = (place + 1) & mask;
        }
        if self.count == BINS {
            return NONE;
        }
        let Some(at) = self.list.iter().position(Option::is_none) else {
            return NONE;
        };
        let bin = Bin { record: *record, mover, used: plan, ready: true, look: 0, changed: false, edited: false };
        self.list[at] = Some(bin);
        self.count += 1;
        self.high = self.high.max(at + 1);
        self.unsorted = true;
        self.put(at as u16, hash);
        at as u16
    }

    /// Drops the bins no row was in since plan `plan`.
    fn sweep(&mut self, plan: u32) {
        let gone = |bin: &Option<Bin>| bin.as_ref().is_some_and(|bin| bin.used != plan);
        if !self.list[..self.high].iter().any(gone) {
            return;
        }
        for bin in &mut self.list[..self.high] {
            if gone(bin) {
                *bin = None;
                self.count -= 1;
            }
        }
        while self.high != 0 && self.list[self.high - 1].is_none() {
            self.high -= 1;
        }
        self.places.fill(NONE);
        self.unsorted = true;
        for at in 0..self.high {
            if let Some(bin) = self.list[at] {
                self.put(at as u16, hash_of(&bin.record, bin.mover));
            }
        }
    }

    /// The draws' order: the still ones first, then by what a draw sets.
    fn sort(&mut self) {
        if !core::mem::take(&mut self.unsorted) {
            return;
        }
        self.order.clear();
        self.order.extend((0..self.high as u16).filter(|&at| self.list[usize::from(at)].is_some()));
        let list = &self.list;
        self.order.sort_unstable_by_key(|&at| {
            list[usize::from(at)].map(|bin| {
                let r = bin.record;
                let turned = r.raster & raster::MIRRORED;
                (bin.mover, r.kind, r.variant, turned, r.streams, r.material.max(r.own), r.mesh_row, r.index_start, at)
            })
        });
    }
}

/// The records of a batch's submesh, by their place in [`Table::records`]: of plain casters, then of mirrored ones.
type Sides = [u16; 2];

#[derive(Debug, Default)]
pub struct Table {
    rows: Vec<Row>,
    /// The rows up to the last of the stage's that is listed, how many are, and the most there may be: the terrains'
    /// patches follow.
    high: usize,
    own: usize,
    terrains: Terrains,
    /// The first row of the crowds' agents, and how many there may be.
    of_crowds: [usize; 2],
    crowds: Crowds,
    details: Details,
    /// The device may hold rows up to here that are no patch's any more.
    stale: usize,
    live: usize,
    bins: Bins,
    /// Counts the plans; never 0 after the first.
    plan: u32,
    origin: [f64; 3],

    /// The frame's records, the first place of each batch's submeshes in `sides`, and each record's bins: of still
    /// casters, then of movers.
    records: Vec<DrawRecord>,
    firsts: Vec<u32>,
    sides: Vec<Sides>,
    of_record: Vec<Sides>,
    /// The same of the bins of the casters drawn by their clusters.
    of_clusters: Vec<Sides>,
    /// Whether the frame has such casters, and whether clusters came into memory or left it since the last that had.
    pub clustered: bool,
    pub streamed: bool,
    clusters_at: u32,

    /// The movers, and what the device has of the list.
    movers: Vec<u32>,
    sent_movers: Vec<u32>,
    /// The rows to send, and the bins' words the device has.
    changed: Vec<u32>,
    sent_bins: Vec<[u32; 3]>,
    boxes: Vec<u32>,
    pub casters: Casters,
    /// Casters this frame that had no row or no bin.
    left_out: u32,
    /// The most of those, and of the terrains' levels left out, that was said.
    said: [u32; 2],
    staged: Vec<u32>,
    /// A write was refused: everything is sent again.
    unsent: bool,
}

/// Rows sent in one write.
const STAGED: usize = 256;

impl Table {
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let patches = Terrains::rows(capacities);
        // (a scene's rows never become fewer, but where a first terrain asks for its patches' in a full table)
        let stage = (capacities.casters as usize).max(self.own).min(ROWS - patches - Details::rows(capacities));
        let agents = Crowds::rows(capacities).min((ROWS - stage - patches).saturating_sub(Details::rows(capacities)));
        let casters = stage + patches;
        let records = draws_of(capacities).min(usize::from(NONE));
        // (rows kept over a growth: their ids stay)
        let grown = casters.saturating_sub(self.rows.len());
        if self.rows.try_reserve_exact(grown).is_err() {
            return false;
        }
        if stage < self.own {
            self.idle();
        }
        if stage != self.own {
            // the patches make room for more casters: their rows are made again, and no page is drawn for it
            self.stale = self.own.max(self.of_crowds.iter().sum());
            self.rows[self.own.min(stage)..].fill(EMPTY);
            self.own = stage;
            self.unsent = true;
        }
        self.rows.resize(self.rows.len() + grown, EMPTY);
        self.of_crowds = [casters, agents];
        self.bins.reserve()
            && self.terrains.reserve(capacities)
            && self.crowds.reserve(capacities)
            && self.details.reserve(capacities, casters + agents)
            && room(&mut self.records, records)
            && fill(&mut self.firsts, capacities.batches as usize, u32::MAX)
            && room(&mut self.sides, records)
            && room(&mut self.of_record, records)
            && room(&mut self.of_clusters, records)
            && room(&mut self.movers, casters + agents)
            && room(&mut self.sent_movers, casters + agents)
            && room(&mut self.changed, casters)
            && fill(&mut self.sent_bins, BINS, [0; 3])
            && room(&mut self.boxes, DIRTY * BOX)
            && room(&mut self.staged, STAGED * ROW)
    }

    /// The bins in the order they are drawn.
    pub fn bins(&self) -> impl Iterator<Item = (usize, &Bin)> {
        self.bins.order.iter().filter_map(|&at| Some((usize::from(at), self.bins.list[usize::from(at)].as_ref()?)))
    }

    /// The bytes of the terrains' records.
    pub fn terrain_bytes(&self) -> u64 {
        self.terrains.bytes()
    }

    pub fn bin(&self, at: usize) -> Option<&Bin> {
        self.bins.list.get(at)?.as_ref()
    }

    /// Nothing casts: a frame without the maps. The next one's pages are new, so nothing is owed them.
    pub fn idle(&mut self) {
        if self.high != 0 || self.bins.count != 0 {
            self.rows[..self.high].fill(EMPTY);
            self.bins.clear();
            (self.high, self.live) = (0, 0);
        }
        if self.terrains.count != 0 {
            self.terrains.clear();
        }
        self.crowds.idle();
        self.details.idle();
        self.casters = Casters::default();
        self.changed.clear();
        self.boxes.clear();
        self.movers.clear();
    }

    /// Works out the frame's rows, bins and boxes. Allocates nothing.
    pub fn update<K: Kinds + Holds>(
        &mut self,
        kinds: &mut K,
        frame: &FrameContext,
        graph: &GraphState,
        buffers: &mut Buffers,
    ) {
        self.plan = self.plan.wrapping_add(1).max(1);
        self.left_out = 0;
        self.casters = Casters::default();
        (self.clustered, self.streamed) = (false, false);
        for list in [&mut self.changed, &mut self.boxes, &mut self.movers] {
            list.clear();
        }
        let origin = frame.settings.render_origin;
        let shift = [0, 1, 2].map(|axis| (self.origin[axis] - origin[axis]) as f32);
        self.origin = origin;
        self.look(frame, shift != [0.0; 3]);
        let pass = frame.casters.casters_pass;
        if pass != NO_PASS {
            if let Some(lists) = CasterRows::of(frame) {
                let tables = caster_tables(&lists);
                let base = self.plan_records(kinds, frame, &tables, pass as usize, buffers);
                let clusters = Clusters::of(kinds, frame, graph, buffers);
                self.list(frame, &tables, base, shift, clusters.as_ref());
            }
        }
        self.sweep_rows(shift);
        self.list_terrains(kinds, frame, graph, buffers, shift);
        self.list_details(kinds, frame, graph, buffers, shift);
        self.push_movers();
        self.list_crowds(kinds, frame, graph, buffers);
        self.bins.sweep(self.plan);
        self.bins.sort();
        let patches = self.terrains.count as usize;
        self.casters.rows = if patches == 0 { self.high } else { self.own + patches } as u32;
        self.casters.movers = self.movers.len() as u32;
        self.casters.bins = self.bins.high as u32;
        self.casters.dirty = (self.boxes.len() / BOX) as u32;
    }

    /// Says what has no room, when it is more than was said.
    pub fn say(&mut self, results: &mut Results) {
        let left_out = [self.left_out, self.terrains.left_out];
        let words = [
            format_args!("casters have no room in the virtual shadow maps ({ROWS} rows, {BINS} bins)"),
            format_args!("finest levels of terrains have no room in the virtual shadow maps ({} patches)", terrain::ROWS),
        ];
        let labels = ["virtualShadows/casters", "virtualShadows/terrains"];
        for (at, words) in words.into_iter().enumerate() {
            let now = left_out[at];
            if now > self.said[at] {
                self.said[at] = now;
                results.push_refused(labels[at], now, format_args!("{now} {words}"));
            }
        }
    }

    /// Asks the kinds for the records of the casters pass's ranges, and keeps which batch's submesh each is of. Returns
    /// the pass's first instance.
    fn plan_records<K: Kinds>(
        &mut self,
        kinds: &mut K,
        frame: &FrameContext,
        tables: &CasterTables<'_>,
        pass: usize,
        buffers: &mut Buffers,
    ) -> u32 {
        for list in [&mut self.sides, &mut self.of_record, &mut self.of_clusters] {
            list.clear();
        }
        self.records.clear();
        self.firsts.fill(u32::MAX);
        let span = frame.casters.spans().get(pass).copied().unwrap_or_default();
        let first = span.first_range.min(frame.casters.ranges);
        let last = first + span.ranges.min(frame.casters.ranges - first);
        for index in first..last {
            let at = index as usize;
            let (Some(&batch), Some(&first), Some(&count)) =
                (tables.range_batch.get(at), tables.range_first.get(at), tables.range_count.get(at))
            else {
                continue;
            };
            let row = batch as usize;
            let flags = tables.batch_flags.get(row).copied().unwrap_or(0);
            let (Some(place), Some(&submesh), Some(&submeshes)) =
                (self.firsts.get_mut(row), tables.batch_submesh_first.get(row), tables.batch_submesh_count.get(row))
            else {
                continue;
            };
            // the host's own pass draws a batch it casts itself, as in a cascade
            if flags & batch_flags::HOST_CASTS != 0 || self.sides.len() + usize::from(submeshes) > self.sides.capacity() {
                continue;
            }
            let from = self.sides.len();
            *place = from as u32;
            self.sides.resize(from + usize::from(submeshes), [NONE; 2]);
            let before = self.records.len();
            kinds.caster_range_draws(
                &Range { index, batch, flags, first, count },
                &mut CasterPlan {
                    frame,
                    tables,
                    row: pass,
                    view: usize::MAX,
                    instance_base: span.first_instance,
                    records: &mut self.records,
                    buffers,
                    left_out: 0,
                },
            );
            self.records.truncate(usize::from(NONE));
            // the records come in the submeshes' order, two for a submesh of both handednesses
            let mut submesh_at = 0;
            for (record_at, record) in self.records.iter_mut().enumerate().skip(before) {
                let is = |at: usize| {
                    let row = submesh as usize + at;
                    tables.submesh_start.get(row) == Some(&record.index_start)
                        && tables.submesh_count.get(row) == Some(&record.index_count)
                };
                let split = record.raster & raster::SPLIT != 0;
                let second = split && record.raster & raster::MIRRORED != 0;
                let start = submesh_at;
                let Some(found) = (start..usize::from(submeshes)).find(|&at| is(at)) else {
                    continue;
                };
                submesh_at = if split && !second { found } else { found + 1 };
                let sides = &mut self.sides[from + found];
                if split {
                    sides[usize::from(second)] = record_at as u16;
                } else {
                    *sides = [record_at as u16; 2];
                }
                // (one planned for its keys alone draws nothing)
                if warms(record) {
                    *sides = [NONE; 2];
                }
                // a bin holds one handedness: no draw leaves an instance out
                record.raster &= !raster::SPLIT;
                if u32::from(record.variant) & caster_key::DOUBLE_SIDED != 0 {
                    record.raster &= !raster::MIRRORED;
                }
            }
        }
        self.of_record.resize(self.records.len(), [NONE; 2]);
        self.of_clusters.resize(self.records.len(), [NONE; 2]);
        span.first_instance
    }

    /// Finds the materials whose shape in a shadow changed since the frame before.
    fn look(&mut self, frame: &FrameContext, shifted: bool) {
        if self.bins.count == 0 {
            return;
        }
        let materials = frame.scene.materials();
        let (meshes, edits) = (frame.scene.written(Mesh::DESC.id), frame.scene.written(Material::DESC.id));
        // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
        let (cutoff, uv, turn, texture, sampler) = unsafe {
            (
                materials.column(Material::alpha_cutoff),
                materials.column(Material::uv_transform),
                materials.column(Material::uv_rotation),
                materials.column(Material::base_color_texture),
                materials.column(Material::sampler),
            )
        };
        for bin in self.bins.list[..self.bins.high].iter_mut().flatten() {
            let of_material = bin.record.material.max(bin.record.own);
            // SAFETY: as above.
            bin.edited = shifted
                && unsafe { meshes.rows().contains(&bin.record.mesh_row) || edits.rows().contains(&of_material) };
            let row = bin.record.material as usize;
            if row == 0 || row >= cutoff.len() {
                continue;
            }
            let words = [cutoff[row], turn[row], uv[row][0], uv[row][1], uv[row][2], uv[row][3]].map(f32::to_bits);
            let hash = words.iter().fold(mix(u64::from(sampler[row]) + 1, texture[row]), |hash, &word| mix(hash, word));
            bin.changed = bin.look != 0 && bin.look != hash;
            bin.look = hash;
        }
    }

    /// Goes through the casters stage's rows.
    fn list(
        &mut self,
        frame: &FrameContext,
        tables: &CasterTables<'_>,
        base: u32,
        shift: [f32; 3],
        clusters: Option<&Clusters<'_>>,
    ) {
        let scene = &frame.scene;
        let (Some(casters), Some(streams)) =
            (scene.casters(frame.casters.casters), scene.instances(frame.casters.instances))
        else {
            return;
        };
        let (drawables, blocks) = (scene.drawables(), scene.static_blocks());
        // SAFETY: as `look`'s.
        let (ids, drawable, submesh, flags, instance, bounds, version, batch, fades, block, texel) = unsafe {
            (
                casters.column(Caster::caster_id),
                casters.column(Caster::drawable),
                casters.column(Caster::submesh),
                casters.column(Caster::flags),
                casters.column(Caster::instance),
                casters.column(Caster::bounds),
                casters.column(Caster::version),
                casters.column(Caster::batch),
                streams.column(Instance::inst_fade),
                drawables.column(Drawable::block),
                blocks.column(StaticBlock::caster_texel),
            )
        };
        let mut union: Box3 = [f32::INFINITY, f32::INFINITY, f32::INFINITY, -f32::INFINITY, -f32::INFINITY, -f32::INFINITY];
        for at in 0..ids.len() {
            let (id, batch) = (ids[at] as usize, batch[at] as usize);
            let batch_bits = tables.batch_flags.get(batch).copied().unwrap_or(0);
            // its clusters cast in its place, once their records are in memory: until then no camera draws it either
            let by_clusters = clusters.filter(|_| {
                batch_bits & batch_flags::IMPOSTOR == 0 && frame.casters.cluster_caster(drawable[at]).is_some()
            });
            let first = self.firsts.get(batch).copied().unwrap_or(u32::MAX);
            let Some(sides) = self.sides.get(first as usize + usize::from(submesh[at])).filter(|_| first != u32::MAX) else {
                continue;
            };
            let mirrored = flags[at] & caster_flags::MIRRORED != 0;
            let record_at = sides[usize::from(mirrored)];
            // a material that does not cast has no record
            let Some(&record) = self.records.get(usize::from(record_at)) else {
                continue;
            };
            if id >= self.own {
                self.left_out += 1;
                continue;
            }
            let (record, model) = match by_clusters {
                Some(clusters) => match (clusters.record(&record), clusters.model(drawable[at])) {
                    (Some(record), Some(model)) => (record, model),
                    _ => continue,
                },
                None => (record, Default::default()),
            };
            let of_clusters = by_clusters.is_some();
            let mover = flags[at] & caster_flags::MOVING != 0;
            let of = if of_clusters { &mut self.of_clusters } else { &mut self.of_record };
            let held = &mut of[usize::from(record_at)][usize::from(mover)];
            if *held == NONE {
                *held = self.bins.of(&record, mover, self.plan);
            }
            let Some(bin) = self.bins.list.get(usize::from(*held)).and_then(Option::as_ref) else {
                self.left_out += 1;
                continue;
            };
            let entry = instance[at];
            let variant = u32::from(record.variant);
            let mut bits = row_flags::LIVE | row_flags::CASTS;
            for (on, bit) in [
                (mover, row_flags::MOVER),
                (mirrored, row_flags::MIRRORED),
                (variant & caster_key::CUTOUT != 0, row_flags::CUTOUT),
                (!bin.ready, row_flags::HIDDEN),
                (of_clusters, row_flags::CLUSTERS),
            ] {
                if on {
                    bits |= bit;
                }
            }
            let of_block = block.get(drawable[at] as usize).copied().unwrap_or(0) as usize;
            let was = self.rows[id];
            let mut row = Row {
                listed: self.plan,
                version: version[at],
                bin: *held,
                flags: bits as u16,
                level: if of_block == 0 { 0 } else { level_of_texel(texel.get(of_block).copied().unwrap_or(0.0)) },
                geometry: if of_clusters {
                    model.root
                } else if record.data[0].is_none() {
                    0
                } else {
                    entry.wrapping_sub(base)
                },
                fade: if of_clusters {
                    submesh[at].into()
                } else if variant & caster_key::FADE != 0 {
                    fades.get(entry as usize).map_or(0, |fade| fade.to_bits())
                } else {
                    0
                },
                token: model.token,
                entry,
                ..was
            };
            // the casters stage gives a row a new version for whatever it, its batch, its mesh or its material had
            // written; the matrix a moved origin writes changes nothing that the pose does not tell
            let of_origin = shift != [0.0; 3] && flags[at] & caster_flags::MOVED != 0 && !bin.edited;
            let looks = bin.changed || (version[at] != was.version && !of_origin);
            let fresh = was.listed == 0;
            if fresh || row.version != was.version || shift != [0.0; 3] {
                row.pose = tables.inst_world.get(entry as usize).map_or(was.pose, Pose::of);
                row.bounds = bounds[at];
            }
            self.clustered |= of_clusters;
            self.rows[id] = row;
            for axis in 0..3 {
                union[axis] = union[axis].min(row.bounds[axis]);
                union[axis + 3] = union[axis + 3].max(row.bounds[axis + 3]);
            }
            if fresh {
                self.live += 1;
                self.high = self.high.max(id + 1);
            }
            let same_look = !looks
                && (row.bin, row.flags, row.level, row.fade, row.token)
                    == (was.bin, was.flags, was.level, was.fade, was.token)
                && (row.token == 0 || row.geometry == was.geometry);
            let stands = !fresh && same_look && stands(&row, &was, shift);
            if fresh || !stands || shift != [0.0; 3] || row.geometry != was.geometry {
                self.changed.push(id as u32);
            }
            if !stands {
                if was.still() {
                    self.push_still(&moved(&was.bounds, shift));
                }
                if row.still() {
                    self.push_still(&row.bounds);
                }
            }
            if mover && bits & row_flags::HIDDEN == 0 {
                self.movers.push(id as u32);
            }
        }
        if union[0] <= union[3] {
            self.casters.bounds = union;
        }
        if let Some(clusters) = clusters.filter(|_| self.clustered) {
            self.streamed = self.clusters_at != clusters.version();
            self.clusters_at = clusters.version();
        }
    }

    /// Goes through the terrains.
    fn list_terrains<K: Holds>(
        &mut self,
        kinds: &K,
        frame: &FrameContext,
        graph: &GraphState,
        buffers: &mut Buffers,
        shift: [f32; 3],
    ) {
        let Some(kind) = kinds.held::<Terrain>().filter(|_| !self.terrains.held.is_empty()) else { return };
        let plan = kind.plan();
        let was_count = self.terrains.count;
        let mut before = [None; ROWS_MOST];
        for (before, held) in before.iter_mut().zip(&self.terrains.held) {
            let drawn = held.count != 0 && u32::from(held.flags) & row_flags::HIDDEN == 0;
            *before = drawn.then(|| moved(&held.bounds, shift));
        }
        let anew = self.terrains.lay_out(plan) || self.stale != 0;
        if self.terrains.count == 0 {
            if was_count != 0 {
                before.iter().flatten().for_each(|bounds| self.push_still(bounds));
                self.terrains.clear();
            }
            return;
        }
        // (the grid is there in a frame that draws a terrain: `terrain.rs`' own pass makes it)
        let made = graph.created(VERTICES);
        let written = if shift == [0.0; 3] { terrain::written(frame) } else { 0 };
        for row in 1..ROWS_MOST {
            if self.terrains.held[row].count == 0 {
                self.terrains.held[row].bin = NONE;
                if let Some(bounds) = &before[row] {
                    self.push_still(bounds);
                }
                continue;
            }
            let slot = plan.slot(row);
            let change = self.terrains.take(plan, row, written >> row & 1 != 0, shift);
            let record = self.terrains.record(slot, buffers);
            let bin = if made { self.bins.of(&record, false, self.plan) } else { NONE };
            let ready = self.bins.list.get(usize::from(bin)).and_then(Option::as_ref).map(|bin| bin.ready);
            self.left_out += u32::from(made && ready.is_none());
            let mut flags = row_flags::LIVE | row_flags::CASTS;
            if slot.placing.mirrors() {
                flags |= row_flags::MIRRORED;
            }
            if ready != Some(true) {
                flags |= row_flags::HIDDEN;
            }
            let held = &mut self.terrains.held[row];
            let other = (held.bin, held.flags) != (bin, flags as u16);
            (held.bin, held.flags) = (bin, flags as u16);
            let held = *held;
            self.casters.join(&held.bounds);
            if change.looks || other || before[row].is_none() {
                if let Some(bounds) = &before[row] {
                    self.push_still(bounds);
                }
                if flags & row_flags::HIDDEN == 0 {
                    self.push_still(&held.bounds);
                }
            }
            if !(anew || other || change.boxes) {
                continue;
            }
            let mut id = self.own + held.first as usize;
            let (rows, changed, own, plan_number) = (&mut self.rows, &mut self.changed, self.own, self.plan);
            self.terrains.each(plan, row, &mut |bounds, level| {
                rows[id] = Row {
                    listed: plan_number,
                    bin: held.bin,
                    flags: held.flags,
                    level,
                    geometry: (id - own) as u32,
                    bounds,
                    entry: NO_ENTRY,
                    ..EMPTY
                };
                changed.push(id as u32);
                id += 1;
            });
        }
    }

    /// Takes the casters that are not listed any more out.
    fn sweep_rows(&mut self, shift: [f32; 3]) {
        if self.live == 0 {
            return;
        }
        for id in 0..self.high {
            let was = self.rows[id];
            if was.listed == 0 || was.listed == self.plan {
                continue;
            }
            self.rows[id] = EMPTY;
            self.live -= 1;
            self.changed.push(id as u32);
            if was.still() {
                self.push_still(&moved(&was.bounds, shift));
            }
        }
        while self.high != 0 && self.rows[self.high - 1].listed == 0 {
            self.high -= 1;
        }
    }

    /// The last place is the movers'.
    fn push_still(&mut self, bounds: &Box3) {
        let words = box_words(bounds, dirty_kind::STILL);
        // (a caster's submeshes share its box, and where it was is often where it is)
        if self.boxes.rchunks_exact(BOX).take(2).any(|held| held == words) {
            return;
        }
        if self.boxes.len() + BOX < DIRTY * BOX {
            self.boxes.extend_from_slice(&words);
        } else {
            self.casters.overflowed = true;
        }
    }

    fn push_movers(&mut self) {
        let first = self.boxes.len();
        for at in 0..self.movers.len() {
            let bounds = self.rows[self.movers[at] as usize].bounds;
            self.push_mover(first, &bounds);
        }
    }

    /// Has the pages under `bounds` composed again; the movers' boxes start at `first`.
    fn push_mover(&mut self, first: usize, bounds: &Box3) {
        let words = box_words(bounds, dirty_kind::MOVER);
        if self.boxes.len() > first && self.boxes[self.boxes.len() - BOX..] == words {
            return;
        }
        if self.boxes.len() < DIRTY * BOX {
            self.boxes.extend_from_slice(&words);
            return;
        }
        // no room: the last box takes this one in
        let last = &mut self.boxes[(DIRTY - 1) * BOX..];
        for (axis, &bound) in bounds.iter().enumerate() {
            let word = if axis < 3 { axis } else { axis + 1 };
            let held = f32::from_bits(last[word]);
            last[word] = if axis < 3 { held.min(bound) } else { held.max(bound) }.to_bits();
        }
    }

    /// Goes through the terrains' details.
    fn list_details<K: Holds>(
        &mut self,
        kinds: &K,
        frame: &FrameContext,
        graph: &GraphState,
        buffers: &mut Buffers,
        shift: [f32; 3],
    ) {
        let there = [details::names::FRAME, details::names::SLOTS].iter().all(|name| graph.created(name));
        let plan = kinds.held::<TerrainDetails>().map(TerrainDetails::plan).filter(|plan| plan.draws() && there);
        let lists = CasterRows::of(frame);
        let tables = lists.as_ref().map(caster_tables);
        self.left_out +=
            self.details.update(plan, frame, tables.as_ref(), buffers, &mut self.bins, self.plan, shift);
        let details = core::mem::take(&mut self.details);
        details.left().iter().for_each(|bounds| self.push_still(bounds));
        details.casting().iter().for_each(|bounds| self.casters.join(bounds));
        self.details = details;
    }

    /// The workgroups that go through the details, to mark and to cull; 0 in a frame without any.
    pub fn detail_groups(&self) -> [u32; 2] {
        self.details.groups()
    }

    /// The bytes the details' kernels are told.
    pub fn detail_bytes(&self) -> u64 {
        self.details.bytes()
    }

    /// Writes what the details' kernels read, once the frame's maps are known: the sun's levels, and the other lights'.
    pub fn send_details(
        &mut self,
        sun_levels: usize,
        lights: impl Iterator<Item = Maps>,
        new: [bool; 2],
        write: impl FnMut(&str, u64, &[u8]) -> Status,
    ) -> Status {
        self.details.send(&self.bins, sun_levels, lights, new, write)
    }

    /// Goes through the crowds, whose agents all move. (Their records are the frame's own: made in a frame that draws
    /// them, by the passes before this one.)
    fn list_crowds<K: Holds>(&mut self, kinds: &K, frame: &FrameContext, graph: &GraphState, buffers: &mut Buffers) {
        self.crowds.idle();
        let plan = kinds.held::<CrowdShadowCull>().map(CrowdShadowCull::plan);
        let plan = plan.filter(|plan| Plan::wanted(frame) && plan.draws() && graph.created(crowds::RECORDS));
        let (Some(plan), Some(lists)) = (plan, CasterRows::of(frame)) else { return };
        let tables = caster_tables(&lists);
        self.left_out += self.crowds.update(plan, frame, &tables, buffers, &mut self.bins, self.plan, self.of_crowds);
        let first = self.boxes.len();
        let crowds = core::mem::take(&mut self.crowds);
        for bounds in crowds.boxes() {
            self.push_mover(first, bounds);
            self.casters.join(bounds);
        }
        // (agents that cast nothing have rows that say so)
        if crowds.boxes().next().is_some() {
            let base = self.of_crowds[0] as u32;
            self.movers.extend(base..base + crowds.agents);
        }
        self.crowds = crowds;
    }

    /// The agents that have a row this frame.
    pub fn agents(&self) -> u32 {
        self.crowds.agents
    }

    /// What bin `at` draws with is there (`ready`), or it is not: its casters are hidden from this frame's pages, until
    /// it is and the next plan shows them.
    pub fn set_ready(&mut self, at: usize, ready: bool) {
        let Some(bin) = self.bins.list[at].as_mut().filter(|bin| bin.ready != ready) else {
            return;
        };
        bin.ready = ready;
        if ready {
            return;
        }
        for held in self.terrains.held.iter_mut().filter(|held| usize::from(held.bin) == at) {
            held.flags |= row_flags::HIDDEN as u16;
        }
        for id in (0..self.high).chain(self.own..self.own + self.terrains.count as usize) {
            let row = &mut self.rows[id];
            if usize::from(row.bin) == at && row.listed != 0 {
                row.flags |= row_flags::HIDDEN as u16;
                if self.changed.len() < self.changed.capacity() {
                    self.changed.push(id as u32);
                } else {
                    self.unsent = true;
                }
            }
        }
    }

    /// Writes what changed, by `write(buffer, first byte, bytes)`; all of it where `new` says the buffers are.
    pub fn send(&mut self, streams: Option<&Instance>, [new, new_terrain, new_crowds]: [bool; 3], mut write: impl FnMut(&str, u64, &[u8]) -> Status) -> Status {
        if new || core::mem::take(&mut self.unsent) {
            self.changed.clear();
            let stage = self.high.max(core::mem::take(&mut self.stale));
            self.changed.extend((0..stage.min(self.own) as u32).chain(self.own as u32..self.own as u32 + self.terrains.count));
            self.sent_movers.clear();
            self.sent_bins.fill([0; 3]);
        }
        let status = self.send_all(streams, [new_terrain, new_crowds], &mut write);
        self.unsent = status != Status::Ok;
        status
    }

    fn send_all(&mut self, streams: Option<&Instance>, [new_terrain, new_crowds]: [bool; 2], write: &mut impl FnMut(&str, u64, &[u8]) -> Status) -> Status {
        let mut status = self.send_rows(streams, write);
        let mut put = |name: &str, at: usize, words: &[u32]| {
            let wrote = write(name, at as u64 * 4, bytes_of(words));
            if wrote != Status::Ok {
                status = wrote;
            }
        };
        if self.movers != self.sent_movers {
            if !self.movers.is_empty() {
                put(MOVER_IDS, 0, &self.movers);
            }
            self.sent_movers.clear();
            self.sent_movers.extend_from_slice(&self.movers);
        }
        for at in 0..self.bins.high {
            let Some(bin) = &self.bins.list[at] else { continue };
            let words = [bin.record.index_count, bin.record.index_start, bin.record.base_vertex as u32];
            if self.sent_bins[at] != words {
                self.sent_bins[at] = words;
                put(BIN_ROWS, at * BIN + bin_words::INDEX_COUNT as usize, &words);
            }
        }
        if !self.boxes.is_empty() {
            put(DIRTY_BOXES, 0, &self.boxes);
        }
        if let Some((first, words)) = self.terrains.send(new_terrain) {
            put(terrain::FRAME, first, words);
        }
        if let Some(words) = self.crowds.send(&self.bins, new_crowds) {
            put(crowds::PARAMS, 0, words);
        }
        if status != Status::Ok {
            self.terrains.refused();
            self.crowds.refused();
        }
        status
    }

    fn send_rows(&mut self, streams: Option<&Instance>, write: &mut impl FnMut(&str, u64, &[u8]) -> Status) -> Status {
        if self.changed.is_empty() {
            return Status::Ok;
        }
        self.changed.sort_unstable();
        self.changed.dedup();
        // SAFETY: as `look`'s.
        let worlds = streams.map_or(&[][..], |streams| unsafe { streams.column(Instance::inst_world) });
        let mut status = Status::Ok;
        let mut first = 0;
        for at in 0..self.changed.len() {
            let id = self.changed[at];
            if self.staged.is_empty() {
                first = id;
            }
            let row = &self.rows[id as usize];
            self.staged.extend_from_slice(&row_words(row, worlds.get(row.entry as usize)));
            let ends = self.changed.get(at + 1) != Some(&(id + 1)) || self.staged.len() == STAGED * ROW;
            if ends {
                let wrote = write(CASTER_ROWS, u64::from(first) * ROW as u64 * 4, bytes_of(&self.staged));
                if wrote != Status::Ok {
                    status = wrote;
                }
                self.staged.clear();
            }
        }
        self.changed.clear();
        status
    }
}

/// The buffers [`Table::send`] writes, which the pages' chain makes.
pub const CASTER_ROWS: &str = "vsm.casters";
pub const BIN_ROWS: &str = "vsm.bins";
pub const MOVER_IDS: &str = "vsm.mover_ids";
pub const DIRTY_BOXES: &str = "vsm.dirty";

/// A row as the kernels read it. One that is listed no more is zeros: neither live nor a caster.
fn row_words(row: &Row, world: Option<&[f32; 16]>) -> [u32; ROW] {
    let mut words = [0; ROW];
    let world = if row.entry == NO_ENTRY { Some(&[0.0; 16]) } else { world };
    let Some(world) = world.filter(|_| row.listed != 0) else {
        return words;
    };
    for (word, value) in words.iter_mut().zip(world) {
        *word = value.to_bits();
    }
    for axis in 0..3 {
        words[caster_words::BOX_MIN as usize + axis] = row.bounds[axis].to_bits();
        words[caster_words::BOX_MAX as usize + axis] = row.bounds[axis + 3].to_bits();
    }
    for (word, value) in [
        (caster_words::BIN, u32::from(row.bin)),
        (caster_words::FLAGS, u32::from(row.flags)),
        (caster_words::GEOMETRY, row.geometry),
        (caster_words::MATERIAL, row.fade),
        (caster_words::VERSION, row.version),
        (caster_words::MIN_LEVEL, row.level),
    ] {
        words[word as usize] = value;
    }
    words
}

fn box_words(bounds: &Box3, kind: u32) -> [u32; BOX] {
    let [a, b, c, d, e, f] = bounds.map(f32::to_bits);
    let mut words = [a, b, c, 0, d, e, f, 0];
    words[dirty::KIND as usize] = kind;
    words
}

/// `bounds` after the render origin moved.
pub fn moved(bounds: &Box3, shift: [f32; 3]) -> Box3 {
    core::array::from_fn(|at| bounds[at] + shift[at % 3])
}

/// Whether the caster stands where it stood, the render origin having moved.
fn stands(row: &Row, was: &Row, shift: [f32; 3]) -> bool {
    if shift == [0.0; 3] {
        return row.pose == was.pose && row.bounds == was.bounds;
    }
    let near = |now: &[f32], before: &[f32]| now.iter().zip(before).all(|(now, before)| (now - before).abs() <= SHIFTED);
    let at: [f32; 3] = core::array::from_fn(|axis| was.pose.at[axis] + shift[axis]);
    row.pose.axes == was.pose.axes && near(&row.pose.at, &at) && near(&row.bounds, &moved(&was.bounds, shift))
}
