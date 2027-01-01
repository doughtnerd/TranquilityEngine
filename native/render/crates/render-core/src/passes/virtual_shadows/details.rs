//! A terrain's details among the casters: the grass and the scattered meshes (CM4, K119).
//!
//! **Their instances are never on the CPU**, so no row of `vsm.casters` is theirs and no cull of the other casters sees
//! them. Two kernels of their own go through the instances, a thread an instance, as the crowds' and the clusters' do:
//! [`MARK`] says before any page is given out which pages change, and [`CULL`] makes the pairs of an instance and a page
//! after every other caster's. An instance is paired with the pages it stands over and no others, whatever its chunk's
//! box covers.
//!
//! **What sways is a mover, and only where its sway shows** (Unreal's rule for a material that moves its vertices, and
//! the distance it stops moving them at). Within the tier's `shadow_moves_distance` an instance with a sway, or whose
//! material moves, is drawn each frame over the kept pages. Past it, without a wind, or without a sway, it stands still,
//! and its pages are kept.
//!
//! **A kept page holds still instances as they were when it was drawn**, and what is drawn of them follows the camera:
//! the fade and the thinning. So they are measured from a place that follows the camera in steps
//! (`terrain/details/plan.rs`), and when it steps, the pages of each instance whose size that changes, or that begins or
//! ceases to move, are drawn again: no others. A row that came, went or changed has the pages of its instances drawn
//! again too; where it was, by its chunk's box.
//!
//! **A row of `vsm.casters` a bin.** A pair names its caster's row for the bin and its flags, and the instance's slot
//! beside the pool (`details_cull.wgsl`).
//!
//! **Full.** Entries past [`ENTRIES`] and workgroups past [`GROUPS`] cast nothing, and are counted with the casters that
//! have no room. Pairs past the tier's are dropped and counted by the kernel.

use alloc::vec::Vec;

use render_abi::tables::{caster_key, material_flags};
use render_abi::{Capacities, Mesh, TerrainDetail};

use super::casters::{mix, moved, Bin, Bins, Box3, BINS, CASTER_ROWS};
use super::chains::{same, MAP_ROWS, PAGE_TABLE};
use super::maps::{Maps, LOCAL_ROWS};
use crate::graph::spec::{Bind, Binding, Dispatch, PassSpec, Source, Step};
use crate::kernels::vsm::layout::{caster as caster_words, caster_flags as row_flags, map_kind};
use crate::passes::kinds::tables::CasterTables;
use crate::passes::kinds::{raster, Buffers, TerrainDetails};
use crate::passes::scene::{bytes_of, fill, room};
use crate::pipeline::keys::Pass;
use crate::terrain::details::layout::{DETAIL_FRAME_WORDS, DETAIL_ROW_SWAY, DETAIL_ROW_WORDS};
use crate::terrain::details::names::{FRAME, SLOTS};
use crate::terrain::details::plan::{Plan, Row, STILL_STEP};
use crate::{FrameContext, Status};

/// What the kernels are told (`details.wgsl`'s `DetailWork`): a head, the lights, an entry a row and surface.
pub const WORK: &str = "vsm.details";
const HEAD: usize = 4;
const LIGHT: usize = 8;
const ENTRY: usize = 16;
const ENTRIES_AT: usize = HEAD + LOCAL_ROWS * LIGHT;
/// The buffer is of so many bytes, or of twice as many, and twice again.
pub const WORK_STEP: u64 = 4_096;

/// The entries of a frame at most: surfaces of rows whose chunks are within their distance.
const ENTRIES: usize = 4_096;
/// Workgroups of a dispatch at most (WebGPU's default `maxComputeWorkgroupsPerDimension`), and the threads of one.
const GROUPS: u32 = 65_535;
const GROUP: u32 = 64;

const READY: u32 = 1;
const NEW: u32 = 2;
const MARKS: u32 = 4;
const NONE: u32 = u32::MAX;
/// Metres either way an instance's distance is taken for another than its row's box says.
const SLACK: f32 = 0.25;

pub const MARK_KEY: u32 = 45;
pub const CULL_KEY: u32 = 46;
/// After the generated kernels' rules and the details' records.
pub const SHARED: &str = include_str!("../../../../../shaders/virtual_shadows/details.wgsl");
pub const MARK_TEXT: &str = include_str!("../../../../../shaders/virtual_shadows/details_mark.wgsl");
pub const CULL_TEXT: &str = include_str!("../../../../../shaders/virtual_shadows/details_cull.wgsl");

const fn on(binding: u32, name: &'static str, bind: Bind) -> Binding {
    Binding::new(binding, Source::Graph(name), bind)
}

/// By a repetition's count 2, its workgroups.
pub const MARK: PassSpec<'static> = PassSpec {
    first_key: MARK_KEY,
    bindings: &[
        on(1, WORK, Bind::StorageRead),
        on(2, FRAME, Bind::StorageRead),
        on(3, SLOTS, Bind::StorageRead),
        on(4, PAGE_TABLE, Bind::StorageReadWrite),
        on(5, "vsm.counters", Bind::StorageReadWrite),
        on(10, MAP_ROWS, Bind::Uniform),
    ],
    steps: &[Step { entry: "mark", dispatch: Dispatch::Count { counter: 2, per_group: 1 } }],
    module: MARK_TEXT,
    ..PassSpec::compute("vsm.detail_mark", "virtual_shadows/detail_mark/kernel", Pass::VirtualShadows.id())
};

/// By a repetition's count 3, its workgroups.
pub const CULL: PassSpec<'static> = PassSpec {
    first_key: CULL_KEY,
    bindings: &[
        on(1, WORK, Bind::StorageRead),
        on(2, FRAME, Bind::StorageRead),
        on(3, SLOTS, Bind::StorageRead),
        on(4, PAGE_TABLE, Bind::StorageReadWrite),
        on(5, "vsm.lists", Bind::StorageReadWrite),
        on(6, "vsm.flat_pairs", Bind::StorageReadWrite),
        on(7, "vsm.bins", Bind::StorageReadWrite),
        on(10, MAP_ROWS, Bind::Uniform),
    ],
    steps: &[Step { entry: "cull", dispatch: Dispatch::Count { counter: 3, per_group: 1 } }],
    module: CULL_TEXT,
    ..PassSpec::compute("vsm.detail_cull", "virtual_shadows/detail_cull/kernel", Pass::VirtualShadows.id())
};

const _: () = assert!(same(PAGE_TABLE, "vsm.page_table"));

/// What the kept pages have of a row of table 30.
#[derive(Clone, Copy, Debug, Default)]
struct Held {
    /// The plan it was last listed in; 0: none.
    listed: u32,
    /// What its instances' shadows hang on.
    look: u64,
    /// The pages have not got it as it is.
    pending: bool,
    /// Its instances may be in kept pages, inside this box.
    shown: bool,
    bounds: Box3,
    /// Its box this frame.
    now: Box3,
    /// Everything its draws need was there when it was listed, and is.
    ready: bool,
}

/// A row's instances as one surface of its mesh.
#[derive(Clone, Copy, Debug)]
struct Entry {
    row: u32,
    first: u32,
    count: u32,
    /// The bins of its still draw and its moving one; `u16::MAX`: it has none.
    bins: [u16; 2],
    within: [f32; 2],
    marks: bool,
    mesh_box: Box3,
}

impl Entry {
    fn moves(&self) -> bool {
        self.bins[1] != u16::MAX
    }

    fn groups(&self) -> u32 {
        self.count.div_ceil(GROUP)
    }
}

#[derive(Debug, Default)]
pub struct Details {
    /// By row of table 30.
    held: Vec<Held>,
    live: bool,
    /// The rows that move first.
    entries: Vec<Entry>,
    /// The boxes whose kept pages are drawn again, and the boxes of the rows that cast.
    left: Vec<Box3>,
    casting: Vec<Box3>,
    /// The workgroups of [`MARK`] and of [`CULL`].
    groups: [u32; 2],
    /// The caster row of bin 0, and the flags of each bin's row as the device has it; [`NONE`]: it has none.
    base: usize,
    sent_rows: Vec<u32>,
    words: Vec<u32>,
    sent: Vec<u32>,
}

impl Details {
    /// The caster rows a scene of `capacities` asks for: one a bin.
    pub fn rows(capacities: &Capacities) -> usize {
        if capacities.terrain_details == 0 { 0 } else { BINS }
    }

    /// Room for a scene's rows, the bins' caster rows from `base`.
    pub fn reserve(&mut self, capacities: &Capacities, base: usize) -> bool {
        if Self::rows(capacities) == 0 {
            return true;
        }
        let rows = capacities.terrain_details as usize + 1;
        let words = ENTRIES_AT + ENTRIES * ENTRY;
        let more = rows.saturating_sub(self.held.len());
        if self.held.try_reserve_exact(more).is_err() {
            return false;
        }
        self.held.resize(self.held.len() + more, Held::default());
        if self.base != base {
            self.base = base;
            self.sent_rows.fill(NONE);
            self.sent.clear();
        }
        (self.sent_rows.len() == BINS || fill(&mut self.sent_rows, BINS, NONE))
            && room(&mut self.entries, ENTRIES)
            && room(&mut self.left, rows)
            && room(&mut self.casting, rows)
            && room(&mut self.words, words)
            && room(&mut self.sent, words)
    }

    /// No page holds one.
    pub fn idle(&mut self) {
        if core::mem::take(&mut self.live) {
            self.held.fill(Held::default());
        }
        self.clear();
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.left.clear();
        self.casting.clear();
        self.groups = [0; 2];
    }

    /// The boxes whose kept pages are drawn again: where a row's instances were.
    pub fn left(&self) -> &[Box3] {
        &self.left
    }

    /// The boxes of the rows that cast.
    pub fn casting(&self) -> &[Box3] {
        &self.casting
    }

    /// The workgroups of [`MARK`] and of [`CULL`].
    pub fn groups(&self) -> [u32; 2] {
        self.groups
    }

    /// The bytes [`Details::send`] writes at most.
    pub fn bytes(&self) -> u64 {
        ((ENTRIES_AT + self.entries.len() * ENTRY) * 4) as u64
    }

    /// The frame's rows; `plan` is none in a frame that draws no detail. Returns the surfaces left out.
    pub fn update(
        &mut self,
        plan: Option<&Plan>,
        frame: &FrameContext,
        tables: Option<&CasterTables<'_>>,
        buffers: &mut Buffers,
        bins: &mut Bins,
        number: u32,
        shift: [f32; 3],
    ) -> u32 {
        self.clear();
        let mut left_out = 0;
        let mut pending = false;
        if let (Some(plan), Some(tables)) = (plan, tables) {
            let (rows, meshes) = (frame.scene.written(TerrainDetail::DESC.id), frame.scene.written(Mesh::DESC.id));
            // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
            let (rows, all, meshes) = unsafe { (rows.rows(), rows.whole, meshes.rows()) };
            for &row in rows {
                if let Some(held) = self.held.get_mut(row as usize) {
                    held.look = 0;
                }
            }
            for row in plan.rows() {
                let Some(before) = self.held.get(row.row as usize).copied() else { continue };
                let from = self.entries.len();
                left_out += self.list(plan, row, frame, tables, buffers, bins, number);
                let own = &self.entries[from..];
                if own.is_empty() {
                    continue;
                }
                let each = || own.iter().flat_map(|entry| entry.bins).filter_map(|at| bins.get(at));
                let record = &plan.words()[DETAIL_FRAME_WORDS + row.row as usize * DETAIL_ROW_WORDS..][..DETAIL_ROW_WORDS];
                let own_words = [row.first, row.count, row.mesh_handle];
                let look = record.iter().chain(&own_words).fold(1, |hash, &word| mix(hash, word));
                // (not which of the two draws it has, which follows the camera)
                let surfaces = own.iter().filter_map(|entry| entry.bins.iter().find_map(|&at| bins.get(at)));
                let look = surfaces.fold(look, |hash, bin| mix(hash, bin.look())).max(1);
                let changed = all || look != before.look || meshes.contains(&row.mesh_row) || each().any(Bin::changed);
                let ready = each().all(|bin| bin.ready);
                let mut held = Held { listed: number, look, pending: before.pending || changed, now: row.bounds, ready, ..before };
                if held.shown {
                    held.bounds = moved(&held.bounds, shift);
                }
                if held.pending && ready && core::mem::take(&mut held.shown) {
                    self.left.push(held.bounds);
                }
                pending |= held.pending;
                self.held[row.row as usize] = held;
                self.casting.push(row.bounds);
            }
        }
        if self.live {
            for held in self.held.iter_mut().filter(|held| held.listed != 0 && held.listed != number) {
                if held.shown {
                    self.left.push(moved(&held.bounds, shift));
                }
                *held = Held::default();
            }
        }
        self.live = !self.entries.is_empty();
        // (the rows that move first, so that a frame in which nothing else changes goes through those alone)
        self.entries.sort_unstable_by_key(|entry| (!entry.moves(), entry.row, entry.first, entry.bins));
        let mut groups = 0;
        let fits = self.entries.iter().take_while(|entry| {
            groups += entry.groups();
            groups <= GROUPS
        });
        let fits = fits.count();
        left_out += (self.entries.len() - fits) as u32;
        self.entries.truncate(fits);
        let of = |entries: &mut dyn Iterator<Item = &Entry>| entries.map(Entry::groups).sum();
        let all = of(&mut self.entries.iter());
        let again = pending || plan.is_some_and(Plan::still_moved);
        let moving = of(&mut self.entries.iter().take_while(|entry| entry.moves()));
        self.groups = [if again { all } else { moving }, all];
        left_out
    }

    /// Lists the surfaces of `row` that cast, where an instance of it may. Returns how many had no room.
    fn list(
        &mut self,
        plan: &Plan,
        row: &Row,
        frame: &FrameContext,
        tables: &CasterTables<'_>,
        buffers: &mut Buffers,
        bins: &mut Bins,
        number: u32,
    ) -> u32 {
        let [near, far] = plan.still_reach(&row.bounds);
        // (the camera, which those that move are seen from, is a step from the kept ones' place at most)
        if !row.casts || !row.inside || near > row.distance * (1.0 + STILL_STEP as f32) + SLACK {
            return 0;
        }
        let meshes = frame.scene.meshes();
        // SAFETY: as `update`'s.
        let Some(&mesh_box) = unsafe { meshes.column(Mesh::local_bounds) }.get(row.mesh_row as usize) else { return 0 };
        let sways = f32::from_bits(plan.words()[DETAIL_FRAME_WORDS + row.row as usize * DETAIL_ROW_WORDS + DETAIL_ROW_SWAY]) != 0.0;
        let mut left_out = 0;
        let mut marked = None;
        for submesh in row.submeshes() {
            let Some(record) = TerrainDetails::caster(row, submesh, tables, &mut |buffer| buffers.slot(buffer)) else { continue };
            let material = tables.submesh_slot.get(submesh).map_or(0, |&slot| row.material_of(slot)) as usize;
            let moving = material != 0 && tables.material_flags[material] & material_flags::SHADOW_MOVES != 0;
            let within = plan.within().map(|within| match (moving, sways) {
                (true, _) => within.moves,
                (false, true) => within.sways,
                (false, false) => 0.0,
            });
            let may = [far + SLACK >= within[0], within[0] > 0.0 && near - SLACK < within[0]];
            let found = [false, true].map(|mover| if may[usize::from(mover)] { bins.of(&record, mover, number) } else { u16::MAX });
            let full = (0..2).any(|at| may[at] && found[at] == u16::MAX);
            if full || self.entries.len() == ENTRIES {
                left_out += 1;
                continue;
            }
            self.entries.push(Entry {
                row: row.row,
                first: row.first,
                count: row.count,
                bins: found,
                within,
                marks: marked != Some(within),
                mesh_box,
            });
            marked = marked.or(Some(within));
        }
        left_out
    }

    /// Writes what the kernels read, by `write(buffer, first byte, bytes)`, with the maps of the frame's `lights`: all of
    /// it where its buffer is new, and the bins' caster rows where theirs is.
    pub fn send(
        &mut self,
        bins: &Bins,
        sun_levels: usize,
        lights: impl Iterator<Item = Maps>,
        [new_rows, new]: [bool; 2],
        mut write: impl FnMut(&str, u64, &[u8]) -> Status,
    ) -> Status {
        if new_rows {
            self.sent_rows.fill(NONE);
        }
        if new {
            self.sent.clear();
        }
        if self.entries.is_empty() {
            return Status::Ok;
        }
        let mut status = Status::Ok;
        for at in self.entries.iter().flat_map(|entry| entry.bins) {
            let Some(bin) = bins.get(at) else { continue };
            let mut flags = row_flags::LIVE | row_flags::CASTS;
            for (on, bit) in [
                (bin.mover, row_flags::MOVER),
                (u32::from(bin.record.variant) & caster_key::CUTOUT != 0, row_flags::CUTOUT),
                (bin.record.raster & raster::MIRRORED != 0, row_flags::MIRRORED),
            ] {
                if on {
                    flags |= bit;
                }
            }
            let sent = &mut self.sent_rows[usize::from(at)];
            if *sent != flags {
                let mut words = [0; caster_words::WORDS as usize];
                words[caster_words::BIN as usize] = at.into();
                words[caster_words::FLAGS as usize] = flags;
                let to = (self.base + usize::from(at)) * words.len() * 4;
                let wrote = write(CASTER_ROWS, to as u64, bytes_of(&words));
                *sent = if wrote == Status::Ok { flags } else { NONE };
                status = if wrote == Status::Ok { status } else { wrote };
            }
        }
        for entry in &self.entries {
            let there = |at: u16| at == u16::MAX || bins.get(at).is_some_and(|bin| bin.ready);
            self.held[entry.row as usize].ready &= entry.bins.into_iter().all(there);
        }

        let words = &mut self.words;
        words.clear();
        words.extend_from_slice(&[self.entries.len() as u32, sun_levels as u32, 0, self.base as u32]);
        words.resize(ENTRIES_AT, 0);
        for (light, out) in lights.zip(words[HEAD..].chunks_exact_mut(LIGHT)) {
            out[..4].copy_from_slice(&light.sphere.map(f32::to_bits));
            out[4] = light.first;
            out[5] = if light.kind == map_kind::POINT { 6 } else { 1 };
        }
        words[2] = words[HEAD..].chunks_exact(LIGHT).take_while(|light| light[5] != 0).count() as u32;
        let mut start = 0;
        for entry in &self.entries {
            let held = &self.held[entry.row as usize];
            let flags = [(held.ready, READY), (held.pending, NEW), (entry.marks, MARKS)];
            let flags = flags.into_iter().filter(|(on, _)| *on).map(|(_, bit)| bit).sum();
            let row = |at: u16| if at == u16::MAX { NONE } else { (self.base + usize::from(at)) as u32 };
            let [a, b, c, d, e, f] = entry.mesh_box.map(f32::to_bits);
            words.extend_from_slice(&[start, entry.first, entry.count, flags]);
            words.extend_from_slice(&entry.within.map(f32::to_bits));
            words.extend_from_slice(&entry.bins.map(row));
            words.extend_from_slice(&[a, b, c, 0, d, e, f, 0]);
            start += entry.groups();
        }
        if self.words != self.sent {
            let wrote = write(WORK, 0, bytes_of(&self.words));
            self.sent.clear();
            if wrote == Status::Ok {
                self.sent.extend_from_slice(&self.words);
            } else {
                status = wrote;
            }
        }
        if status == Status::Ok {
            self.taken();
        }
        status
    }

    /// The frame's pages get what was sent: each row that is ready is in them as it is, and none that is not.
    fn taken(&mut self) {
        for entry in &self.entries {
            let held = &mut self.held[entry.row as usize];
            held.pending = !held.ready;
            if held.ready {
                (held.shown, held.bounds) = (true, held.now);
            }
        }
    }
}
