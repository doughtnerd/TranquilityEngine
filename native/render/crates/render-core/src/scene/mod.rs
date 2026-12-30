//! Stage 1, the scene store (ADR 0827; `api-and-models.md` sections 3.1 to 3.3, `proof-layouts.md` section 2): the
//! memory of **every declared table** (ruling R38; the 13 of the proof, the five layout revision 6 added and the two
//! of revision 7), the
//! handles of the row tables (first-in-first-out free list, retirement, section 3.2; [`handles`]), and each row
//! table's dirty masks and log of written rows.
//!
//! # Who owns what
//!
//! The scene owns every table's block and sizes it in [`reserve`] from the frame's `Capacities`: the row tables (1 to
//! 5, revision 6's light, probe and fog volume tables 14 to 16, and revision 7's LOD group table 19:
//! [`ROW_TABLE_IDS`]) and the record tables 7 to 9
//! by their own counts, and the lists by R44 (view inputs `views × vis_slots`, pass ranges `ranges`, casters and
//! moved `casters`, instances `instances`) and by revision 6 (overlay vertices `overlay_vertices`, overlay ranges
//! `overlay_ranges`) and revision 7 (the views' parameters, `views`), and layout revision 11's object kinds' tables
//! 21 to 31 and revision 15's 32 and 33, each by its own count (`Capacities.skin_instances` to `field_instances`). A table
//! never shrinks. Row 0 of a row table is the null handle's and is never handed out, so a table of `n` rows holds
//! `n − 1` objects.
//!
//! **A row table is named by its id everywhere** (`table_*`, `log_ptr`, [`SceneOut::written`], the diagnostics'
//! live rows); inside this module its handles and log are at its *slot*, its place in [`ROW_TABLE_IDS`].
//!
//! The stages after this one never see [`SceneState`]. They read the tables through [`SceneOut`], which [`run`]
//! publishes in the frame context: an accessor for each table, the rows written this frame with their dirty masks
//! ([`Written`]), and, for the stages that fill a list, the list's columns for the rows they are about to write
//! ([`SceneOut::pass_ranges`], [`SceneOut::casters`], [`SceneOut::moved`], [`SceneOut::instances`]). A stage owns
//! what it writes in its list, not the list's memory.
//!
//! # A frame (rulings R36, R40 to R42 and R55)
//!
//! 1. The write window opens, **once a plan** ([`open`]): it returns the rows the last plan freed to the supply
//!    (R41), and copies `world` to `prev_world` for the drawables the last plan read from the log (R36), before the
//!    host writes again. `frame_open` opens it, at the host's first write after a plan; `frame_begin` opens it after
//!    every stage's reserve succeeded if nothing opened it since the last plan. A second open before the next plan
//!    reads the scene does nothing.
//! 2. `frame_begin`: [`reserve`] grows the tables, the logs and the handle lists. It touches no row: what the window
//!    wrote before it moves with the tables, the logs and their counts. A refusal leaves every row as it was, and the
//!    tables that had already grown stay grown.
//! 3. The host writes rows in place, from the open on. A write sets the row's group bit in the hidden `dirty` byte
//!    and, when the byte was zero, appends the row to the table's log (`u32 count, u32 rows[]` at [`log_ptr`]). A
//!    writer that finds the log full still counts the row.
//! 4. `plan`: [`run`] applies the queued frees (the generation is bumped and the row zeroed, which clears `live` and
//!    the `dirty` byte, so a row written and then freed in one window is not read as written), then reads each log
//!    into the frame's written rows, clears the dirty bytes and empties the log. A log whose count passed its
//!    capacity marks its table **written whole**: every live row is read as written with every group, and the
//!    overflow is counted. `FrameSettings.flags`' `FULL_RESYNC` does the same for every table without counting. A
//!    row written for the first time gets `prev_world = world`. The window is closed: the next write opens it again.
//!
//! After a refused `frame_begin` `plan` runs no stage (R35), so the logs keep their rows for the next frame that
//! fits, and the window stays open: `prev_world` stays the world of the last frame the core planned. A log holds the
//! largest `log_rows` of a `frame_begin` that returned `Ok` (see [`log_ptr`]), from that `frame_begin` on.
//!
//! [`run`] is timed as [`crate::Stage::Log`]. Nothing here allocates outside [`reserve`] and [`reserve_rows`].

use alloc::rc::Rc;
use alloc::vec::Vec;
use core::cell::Cell;
use core::ptr;

use render_abi::{
    frame_flags, Batch, CascadeView, Caster, ClusterModel, ClusterPage, CrowdAgent, CrowdArchetype,
    Decal, Drawable, FieldInstance, FogVolume, Instance, Light, Lightmap, LodGroup, Material, Mesh, MorphWeight,
    Moved, OverlayRange, OverlayVertex, Pass, PassRange, Probe, SkinInstance, StaticBlock, Status,
    Submesh, Terrain, TerrainDetail, TerrainPatch, View, ViewInputs, ViewParams, FAMILY,
};

use crate::{Capacities, FrameContext, Stage};

pub mod handles;
pub mod packet;
pub mod records;
mod storage;

use handles::{Handles, Slot};
use storage::{Log, Store};

/// How many tables the scene owns: ids 1 to [`TABLES`], every table the layout declares.
pub const TABLES: usize = 33;
/// How many of them are row tables with handles, dirty groups and a log: the ids in [`ROW_TABLE_IDS`].
pub const ROW_TABLES: usize = 19;

/// The row tables' ids, by slot: the drawable, batch, mesh, submesh and material tables of the proof, then layout
/// revision 6's light, probe and fog volume tables, then revision 7's LOD group table, then layout revision 11's object
/// kinds' row tables (skin instances 21, static blocks 23, cluster models 24 and pages 25, crowd archetypes 26, terrain
/// tiles 28, terrain details 30, lightmaps 31), then revision 15's decals (32) and field instances (33). A table is here when it is written a row
/// at a time through handles and declares dirty groups; the record tables 7 to 9 have hidden columns but no group, and
/// are rewritten whole each frame as the lists are.
pub const ROW_TABLE_IDS: [u32; ROW_TABLES] =
    [1, 2, 3, 4, 5, 14, 15, 16, 19, 21, 23, 24, 25, 26, 28, 30, 31, 32, 33];

/// The hidden `dirty` column's index in a row table.
const DIRTY: usize = 0;
/// The hidden `gen` column's index in a row table.
const GEN: usize = 1;

/// By table id: its slot in [`ROW_TABLE_IDS`], or [`NO_SLOT`] for a table without handles.
const ROW_SLOTS: [u8; TABLES + 1] = {
    let mut slots = [NO_SLOT; TABLES + 1];
    let mut slot = 0;
    while slot < ROW_TABLES {
        slots[ROW_TABLE_IDS[slot] as usize] = slot as u8;
        slot += 1;
    }
    slots
};
const NO_SLOT: u8 = u8::MAX;

/// The slot of row table `table` (its id), or `None` for any other id.
#[inline]
fn row_slot(table: u32) -> Option<usize> {
    match ROW_SLOTS.get(table as usize) {
        Some(&slot) if slot != NO_SLOT => Some(slot as usize),
        _ => None,
    }
}

// The scene holds every table the layout declares, ids 1 to `TABLES` in order; and a table has handles exactly when
// it is a row table (hidden `dirty` and `gen` first) that declares dirty groups.
const _: () = {
    assert!(FAMILY.tables.len() == TABLES);
    let mut table = 0;
    while table < TABLES {
        let desc = &FAMILY.tables[table];
        assert!(desc.id as usize == table + 1);
        let kind = desc.kind.ts_name().as_bytes();
        let row = kind.len() == 3 && kind[0] == b'r' && kind[1] == b'o' && kind[2] == b'w';
        let handles = row && !desc.groups.is_empty();
        assert!(handles == (ROW_SLOTS[table + 1] != NO_SLOT));
        table += 1;
    }
};
const _: () = assert!(Drawable::dirty.index() == DIRTY && Drawable::gen.index() == GEN);
const _: () = assert!(Light::dirty.index() == DIRTY && Light::gen.index() == GEN);
const _: () = assert!(Probe::dirty.index() == DIRTY && Probe::gen.index() == GEN);
const _: () = assert!(FogVolume::dirty.index() == DIRTY && FogVolume::gen.index() == GEN);
const _: () = assert!(LodGroup::dirty.index() == DIRTY && LodGroup::gen.index() == GEN);
// `prev_world` is the drawables': slot 0
const _: () = assert!(ROW_TABLE_IDS[0] == 1);

/// Every dirty group of each row table, by slot.
const ALL_GROUPS: [u8; ROW_TABLES] = {
    let mut all = [0; ROW_TABLES];
    let mut slot = 0;
    while slot < ROW_TABLES {
        let desc = &FAMILY.tables[ROW_TABLE_IDS[slot] as usize - 1];
        all[slot] = ((1u32 << desc.groups.len()) - 1) as u8;
        slot += 1;
    }
    all
};

/// The mask bit of the dirty group a write of `world` sets.
const TRANSFORM: u8 = {
    let groups = Drawable::DESC.groups;
    let Some(group) = Drawable::DESC.columns[Drawable::world.index()].group else {
        panic!("`world` has no dirty group")
    };
    let mut bit = 0;
    let mut found = 0u8;
    while bit < groups.len() {
        let (a, b) = (groups[bit].as_bytes(), group.as_bytes());
        let mut same = a.len() == b.len();
        let mut i = 0;
        while same && i < a.len() {
            same = a[i] == b[i];
            i += 1;
        }
        if same {
            found = 1 << bit;
        }
        bit += 1;
    }
    assert!(found != 0);
    found
};

/// One row table's handles, log, and the rows the last plan read from the log.
#[derive(Debug)]
struct RowTable {
    handles: Handles,
    log: Log,
    /// The rows the last [`run`] read as written, and each one's dirty mask.
    written: Vec<u32>,
    masks: Vec<u8>,
    /// The live rows a packet gave another object since the last [`run`] ([`Written::renewed`]).
    renewed: Vec<u32>,
    /// The last [`run`] read `renewed`: the next row starts the list anew.
    told: bool,
    /// The last [`run`] read the table as written whole.
    whole: bool,
    /// Every dirty group of the table.
    all: u8,
}

impl RowTable {
    fn new(slot: usize) -> Self {
        RowTable {
            handles: Handles::default(),
            log: Log::new(),
            written: Vec::new(),
            masks: Vec::new(),
            renewed: Vec::new(),
            told: false,
            whole: false,
            all: ALL_GROUPS[slot],
        }
    }

    /// Row `row`, live here, holds another object from now on (a packet's: freed and handed out again since this
    /// core's last one): fresh again, so its next write is a first write, and among the plan's [`Written::renewed`].
    fn hold_another(&mut self, row: u32) {
        if core::mem::take(&mut self.told) {
            self.renewed.clear();
        }
        // in capacity: a row is live again only after a plan, and `reserve_row_table` made room for every row
        if self.handles.renew(row) && self.renewed.len() < self.renewed.capacity() {
            self.renewed.push(row);
        }
    }

    fn bytes(&self) -> usize {
        self.handles.bytes()
            + self.log.bytes()
            + 4 * self.written.capacity()
            + self.masks.capacity()
            + 4 * self.renewed.capacity()
    }
}

/// The scene's own state: the tables' memory, the handles, the logs.
#[derive(Debug)]
pub struct SceneState {
    /// Every table's block, by id minus one.
    stores: [Store; TABLES],
    /// The row tables' handles and logs, by slot ([`ROW_TABLE_IDS`]).
    rows: [RowTable; ROW_TABLES],
    /// The drawables the last [`run`] read are still to be copied to `prev_world` (R36).
    kept: bool,
    /// The write window was opened since the last [`run`] (R55): [`open`] does nothing until the next one.
    opened: bool,
    /// The rows a writer may put in each log (see [`log_ptr`]): the largest `Capacities.log_rows` of a
    /// `frame_begin` that returned `Ok`. Every log's block holds at least as many.
    log_rows: u32,
    /// `Capacities.log_rows` of the last [`reserve`] that succeeded: [`accept`] makes it the logs'.
    log_asked: u32,
    stale_writes: u32,
    create_refused: u32,
    log_overflows: u32,
    grow_count: u32,
    /// How many times [`reserve`] and [`reserve_rows`] were called: each may move a table, a log or a list of
    /// written rows. A [`SceneOut`] holds the count of its [`run`] and reads this one, so what was published before
    /// a reserve answers as empty instead of naming memory that moved. On the heap, so its address stays when the
    /// state moves.
    reserves: Rc<Cell<u32>>,
    /// The worker packet's merge scratch and counters (task B17), sized with the tables.
    packets: packet::PacketState,
    /// A packet of a new page was applied since the last [`run`] (see [`SceneOut::new_page`]).
    new_page: bool,
}

impl Default for SceneState {
    fn default() -> Self {
        SceneState {
            stores: core::array::from_fn(|i| Store::new(i as u32 + 1)),
            rows: core::array::from_fn(RowTable::new),
            kept: false,
            opened: false,
            log_rows: 0,
            log_asked: 0,
            reserves: Rc::new(Cell::new(0)),
            stale_writes: 0,
            create_refused: 0,
            log_overflows: 0,
            grow_count: 0,
            packets: packet::PacketState::default(),
            new_page: false,
        }
    }
}

/// The rows of one row table that the frame's [`run`] read as written, each once, with the dirty groups written; and
/// the rows it freed. Live rows only: a row written and freed in the same frame is among the freed, not the written.
#[derive(Clone, Copy, Debug)]
pub struct Written {
    rows: *const u32,
    masks: *const u8,
    count: u32,
    freed: *const u32,
    freed_count: u32,
    renewed: *const u32,
    renewed_count: u32,
    /// The table was read as written whole (its log overflowed, or the frame is a full resync): the written rows are
    /// every live row, each with every group.
    pub whole: bool,
}

impl Default for Written {
    fn default() -> Self {
        Written {
            rows: ptr::null(),
            masks: ptr::null(),
            count: 0,
            freed: ptr::null(),
            freed_count: 0,
            renewed: ptr::null(),
            renewed_count: 0,
            whole: false,
        }
    }
}

impl Written {
    /// How many rows were written.
    #[inline]
    pub fn count(&self) -> u32 {
        self.count
    }

    /// The written rows.
    ///
    /// # Safety
    /// Called between the [`run`] that published this and the next `frame_begin`.
    #[inline]
    pub unsafe fn rows<'a>(&self) -> &'a [u32] {
        span(self.rows, self.count)
    }

    /// Each written row's dirty groups, index for index with [`Self::rows`].
    ///
    /// # Safety
    /// As [`Self::rows`].
    #[inline]
    pub unsafe fn masks<'a>(&self) -> &'a [u8] {
        span(self.masks, self.count)
    }

    /// The rows this plan freed (R41). Their generation is already bumped and their columns are zero.
    ///
    /// # Safety
    /// Called inside the `plan` that published this.
    #[inline]
    pub unsafe fn freed<'a>(&self) -> &'a [u32] {
        span(self.freed, self.freed_count)
    }

    /// The rows that were live at the last plan and hold **another object** now: the page freed them and handed them
    /// out again, and no packet that reached this core said so between (a merged packet, or a resync after a lost
    /// one). None is among [`Self::freed`] for that free; a live one is among the written, with every group. A stage
    /// forgets what it keeps by a row for these as for the freed ones. Empty on a core the host writes directly, and
    /// for a new page's rows ([`SceneOut::new_page`]).
    ///
    /// # Safety
    /// Called inside the `plan` that published this.
    #[inline]
    pub unsafe fn renewed<'a>(&self) -> &'a [u32] {
        span(self.renewed, self.renewed_count)
    }
}

/// `count` values at `at`; empty for a null address.
///
/// # Safety
/// `at` is null or valid for `count` values that nothing writes meanwhile.
#[inline]
unsafe fn span<'a, T>(at: *const T, count: u32) -> &'a [T] {
    if at.is_null() || count == 0 {
        &[]
    } else {
        core::slice::from_raw_parts(at, count as usize)
    }
}

/// What [`run`] publishes for the later stages: the tables and the frame's written rows. Valid from that [`run`]
/// until the scene next reserves: the next `frame_begin`, or a `scene_reserve` ([`reserve_rows`]), either of which
/// may move every table. **After that it answers as empty** (every table has no row, no row is written, a list has
/// no room) instead of naming memory that moved, so a reader that runs late, such as `execute_seam` after a
/// `scene_reserve`, draws nothing and reads nothing stale.
#[derive(Clone, Copy, Debug)]
pub struct SceneOut {
    /// Each table's block and reserved rows, by id (entry 0 is no table's).
    blocks: [*mut u8; TABLES + 1],
    rows: [u32; TABLES + 1],
    /// Each row table's written rows, by id (entry 0 is no table's; a table without handles has none).
    written: [Written; TABLES + 1],
    /// The scene's count of reserves (`SceneState::reserves`), and what it was when [`run`] published this. Null
    /// for the empty value, which holds nothing that can go stale.
    reserves_at: *const Cell<u32>,
    reserves: u32,
    /// The frame's rows are the first of a page made again after its death (`packet_flags::NEW_PAGE`): every row and
    /// every view key may name another object than it did last frame, live rows too, so a stage forgets what it keeps
    /// by them. No row of theirs is among a table's freed ones ([`Written::freed`]).
    pub new_page: bool,
}

impl Default for SceneOut {
    fn default() -> Self {
        SceneOut {
            new_page: false,
            blocks: [ptr::null_mut(); TABLES + 1],
            rows: [0; TABLES + 1],
            written: [Written::default(); TABLES + 1],
            reserves_at: ptr::null(),
            reserves: 0,
        }
    }
}

impl SceneOut {
    /// Whether the scene has not reserved since this was published: its addresses are still the tables'.
    #[inline]
    fn current(&self) -> bool {
        // SAFETY: the count is the scene state's, on the heap, and the state outlives what it published: both are
        // fields of one `Core`, and a `SceneOut` is read through the core's frame context.
        self.reserves_at.is_null() || unsafe { (*self.reserves_at).get() } == self.reserves
    }

    /// The rows table `id` held when this was published; 0 once the scene has reserved again.
    #[inline]
    fn held(&self, id: usize) -> u32 {
        if self.current() {
            self.rows[id]
        } else {
            0
        }
    }
}

/// The accessor of table `$id` over the published block, for `$rows` rows of it.
macro_rules! accessor {
    ($out:expr, $table:ident, $id:expr, $rows:expr) => {{
        let reserved = $out.held($id);
        let mut bases = [ptr::null_mut::<u8>(); $table::COLUMNS];
        if reserved != 0 {
            // The layout rule from the scene's table of numbers, not `from_block`: that reads the table's descriptor
            // at run time, which keeps every column's name and documentation in the module.
            let layout = &storage::LAYOUTS[$id - 1];
            for (column, base) in bases.iter_mut().enumerate() {
                // SAFETY: the scene published this block for `reserved` rows of the table, so the column's offset
                // by the layout rule is inside it.
                *base = unsafe { $out.blocks[$id].add(layout.offset(column, reserved) as usize) };
            }
        }
        // SAFETY: each address holds at least `reserved` rows of its column, and `$rows` is no more.
        unsafe { $table::from_bases(bases, $rows) }
    }};
}

macro_rules! tables {
    ($( $(#[$doc:meta])* $name:ident: $table:ident = $id:expr; )*) => {
        impl SceneOut {
            $(
                $(#[$doc])*
                ///
                /// The accessor holds every row reserved. Its `column` and `column_mut` are the generated accessor's:
                /// a stage makes its slices once, before its loop.
                pub fn $name(&self) -> $table {
                    accessor!(self, $table, $id, self.held($id))
                }
            )*
        }
    };
}

tables! {
    /// The drawable table (id 1).
    drawables: Drawable = 1;
    /// The batch table (id 2).
    batches: Batch = 2;
    /// The mesh table (id 3).
    meshes: Mesh = 3;
    /// The submesh table (id 4).
    submeshes: Submesh = 4;
    /// The material table (id 5).
    materials: Material = 5;
    /// The view inputs (id 6): `views × vis_slots` rows, view `v`'s block from row `v × vis_slots` (R43).
    view_inputs: ViewInputs = 6;
    /// The view rows (id 7).
    views: View = 7;
    /// The pass rows (id 8).
    passes: Pass = 8;
    /// The cascade view rows (id 9).
    cascade_views: CascadeView = 9;
    /// The light table (id 14; layout revision 6), a row table: `Capacities.lights` rows.
    lights: Light = 14;
    /// The probe table (id 15; layout revision 6), a row table: `Capacities.probes` rows.
    probes: Probe = 15;
    /// The fog volume table (id 16; layout revision 6), a row table: `Capacities.fog_volumes` rows. Its
    /// `world_bounds` column is the core's to derive.
    fog_volumes: FogVolume = 16;
    /// The overlay's vertices (id 17; layout revision 6), a list the editor's overlay writer rewrites whole:
    /// `Capacities.overlay_vertices` rows.
    overlay_vertices: OverlayVertex = 17;
    /// The overlay's draw ranges (id 18; layout revision 6), a list rewritten with the vertices:
    /// `Capacities.overlay_ranges` rows.
    overlay_ranges: OverlayRange = 18;
    /// The LOD group table (id 19; layout revision 7), a row table: `Capacities.lod_groups` rows.
    lod_groups: LodGroup = 19;
    /// The views' parameters (id 20; layout revision 7), a list rewritten with the view rows: `Capacities.views`
    /// rows, row `v` view row `v`'s.
    view_params: ViewParams = 20;
    /// The skin instance table (id 21; layout revision 11), a row table: `Capacities.skin_instances` rows.
    skin_instances: SkinInstance = 21;
    /// The morph weights (id 22; layout revision 11), a list the host rewrites: `Capacities.morph_weights` rows.
    morph_weights: MorphWeight = 22;
    /// The static block table (id 23; layout revision 11), a row table: `Capacities.static_blocks` rows.
    static_blocks: StaticBlock = 23;
    /// The cluster model table (id 24; layout revision 11), a row table: `Capacities.cluster_models` rows.
    cluster_models: ClusterModel = 24;
    /// The cluster page table (id 25; layout revision 11), a row table: `Capacities.cluster_pages` rows.
    cluster_pages: ClusterPage = 25;
    /// The crowd archetype table (id 26; layout revision 11), a row table: `Capacities.crowd_archetypes` rows.
    crowd_archetypes: CrowdArchetype = 26;
    /// The crowd agents (id 27; layout revision 11), a list the host rewrites: `Capacities.crowd_agents` rows.
    crowd_agents: CrowdAgent = 27;
    /// The terrain table (id 28; layout revision 11), a row table: `Capacities.terrains` rows.
    terrains: Terrain = 28;
    /// The terrain patches (id 29; layout revision 11), a list the host rewrites: `Capacities.terrain_patches` rows.
    terrain_patches: TerrainPatch = 29;
    /// The terrain detail table (id 30; layout revision 11), a row table: `Capacities.terrain_details` rows.
    terrain_details: TerrainDetail = 30;
    /// The lightmap table (id 31; layout revision 11), a row table: `Capacities.lightmaps` rows.
    lightmaps: Lightmap = 31;
    /// The decal table (id 32; layout revision 15), a row table: `Capacities.decals` rows.
    decals: Decal = 32;
    /// The field instance table (id 33; layout revision 15), a row table: `Capacities.field_instances` rows.
    field_instances: FieldInstance = 33;
}

macro_rules! lists {
    ($( $(#[$doc:meta])* $name:ident: $table:ident = $id:expr; )*) => {
        impl SceneOut {
            $(
                $(#[$doc])*
                ///
                /// The stage that fills the list calls this with the rows it is about to write and gets the list's
                /// columns for exactly those rows: each `column_mut` of the accessor is `rows` long. `None` when the
                /// list was reserved for fewer (R44), after a refused `frame_begin`, and once the scene has reserved
                /// again; the stage then writes what fits and reports the rest. The stage owns what it writes here
                /// until the next `frame_begin`; the host reads the same columns at `table_column_ptr`, and how many
                /// rows are filled in the plan summary.
                pub fn $name(&self, rows: u32) -> Option<$table> {
                    if rows > self.held($id) {
                        return None;
                    }
                    Some(accessor!(self, $table, $id, rows))
                }
            )*
        }
    };
}

lists! {
    /// The pass ranges (id 10), filled by the batching stage. Reserved for `Capacities.ranges` rows.
    pass_ranges: PassRange = 10;
    /// The caster rows (id 11), filled by the caster stage. Reserved for `Capacities.casters` rows.
    casters: Caster = 11;
    /// The moved list (id 12), filled by the caster stage. Reserved for `Capacities.casters` rows.
    moved: Moved = 12;
    /// The instance streams (id 13), filled by the batching stage. Reserved for `Capacities.instances` rows.
    instances: Instance = 13;
}

impl SceneOut {
    /// The rows reserved for table `table`: how many each of its columns holds. 0 for a table that does not exist,
    /// and once the scene has reserved again.
    #[inline]
    pub fn rows(&self, table: u32) -> u32 {
        if (table as usize) < self.rows.len() {
            self.held(table as usize)
        } else {
            0
        }
    }

    /// The rows of row table `table` (an id of [`ROW_TABLE_IDS`]) written this frame; nothing for any other table,
    /// and nothing once the scene has reserved again (the lists of written rows may have moved with the tables).
    #[inline]
    pub fn written(&self, table: u32) -> Written {
        if !self.current() {
            return Written::default();
        }
        self.written
            .get(table as usize)
            .copied()
            .unwrap_or_default()
    }
}

/// What the scene counted, for the diagnostics record.
#[derive(Clone, Copy, Debug)]
pub struct SceneCounts {
    /// Writes and frees through stale handles.
    pub stale_writes: u32,
    /// `table_try_alloc` calls that found no reserved row left.
    pub create_refused: u32,
    /// Logs that overflowed, a table a frame.
    pub log_overflows: u32,
    /// The bytes the tables, logs and handle lists hold.
    pub bytes: usize,
    /// How many times a table or a log grew.
    pub grow_count: u32,
    /// Live rows of each row table, by id (entry 0 is no table's; a table without handles counts 0 here).
    pub live: [u32; TABLES + 1],
}

/// What the scene counted since the core was made.
pub fn counts(state: &SceneState) -> SceneCounts {
    let mut live = [0; TABLES + 1];
    for (slot, rows) in state.rows.iter().enumerate() {
        live[ROW_TABLE_IDS[slot] as usize] = rows.handles.live();
    }
    SceneCounts {
        stale_writes: state.stale_writes,
        create_refused: state.create_refused,
        log_overflows: state.log_overflows,
        bytes: state.stores.iter().map(Store::bytes).sum::<usize>()
            + state.rows.iter().map(RowTable::bytes).sum::<usize>(),
        grow_count: state.grow_count,
        live,
    }
}

/// Makes the row table at `slot` hold handles and written rows for the rows its store has.
fn reserve_row_table(state: &mut SceneState, slot: usize, log_rows: Option<u32>) -> Status {
    let rows = state.stores[ROW_TABLE_IDS[slot] as usize - 1].rows();
    // the worker packet's merge holds a place for each row of the largest row table (task B17)
    let status = packet::reserve(state);
    if !status.is_ok() {
        return status;
    }
    let told = state.log_rows;
    let row_table = &mut state.rows[slot];
    let status = row_table.handles.reserve(rows);
    if !status.is_ok() {
        return status;
    }
    let more = (rows as usize).saturating_sub(row_table.written.len());
    if row_table.written.try_reserve_exact(more).is_err()
        || row_table.masks.try_reserve_exact(more).is_err()
        || row_table
            .renewed
            .try_reserve_exact((rows as usize).saturating_sub(row_table.renewed.len()))
            .is_err()
    {
        return Status::MemoryRefused;
    }
    // A log exists once its table has a row, so a writer always has a count to raise, and not before: a table the
    // frame gives no row has no row to write (a light table in a project without lights). A table that gets its first
    // rows from `scene_reserve` gets the log the host was told of, so no row it writes before the next `frame_begin`
    // is past what the core reads.
    let log_rows = match log_rows {
        Some(log_rows) if rows > 0 => log_rows,
        None if rows > 0 => row_table.log.capacity().max(told),
        _ => return Status::Ok,
    };
    match row_table.log.grow(log_rows) {
        Ok(moved) => {
            state.grow_count += u32::from(moved);
            Status::Ok
        }
        Err(status) => status,
    }
}

/// Grows the tables, their logs and the handle lists to `capacities`. The only place the scene allocates in a
/// frame. It touches no row (R42): what the last plan left to do at the start of a frame is [`open`]'s, and what the
/// window wrote before this call moves with the tables and the logs (R55).
pub fn reserve(state: &mut SceneState, capacities: &Capacities) -> Status {
    // whatever was published is of the frame before, and any table may move below
    state.reserves.set(state.reserves.get().wrapping_add(1));
    let c = capacities;
    // by table id minus one (R44 for the lists; layout revision 6 for tables 14 to 18, revision 7 for 19 and 20)
    let wanted: [u32; TABLES] = [
        c.drawables,
        c.batches,
        c.meshes,
        c.submeshes,
        c.materials,
        c.views.saturating_mul(c.vis_slots),
        c.views,
        c.passes,
        c.cascades,
        c.ranges,
        c.casters,
        c.casters,
        c.instances,
        c.lights,
        c.probes,
        c.fog_volumes,
        c.overlay_vertices,
        c.overlay_ranges,
        c.lod_groups,
        c.views,
        // layout revision 11's object kinds, 21 to 31
        c.skin_instances,
        c.morph_weights,
        c.static_blocks,
        c.cluster_models,
        c.cluster_pages,
        c.crowd_archetypes,
        c.crowd_agents,
        c.terrains,
        c.terrain_patches,
        c.terrain_details,
        c.lightmaps,
        // layout revision 15's decals and field instances, 32 and 33
        c.decals,
        c.field_instances,
    ];
    for (table, rows) in wanted.into_iter().enumerate() {
        match state.stores[table].grow(rows) {
            Ok(moved) => state.grow_count += u32::from(moved),
            Err(status) => return status,
        }
        if let Some(slot) = row_slot(table as u32 + 1) {
            let status = reserve_row_table(state, slot, Some(c.log_rows));
            if !status.is_ok() {
                return status;
            }
        }
    }
    state.log_asked = c.log_rows;
    Status::Ok
}

/// The whole `frame_begin` succeeded (R42): the logs hold what the host asked for from now on, in this frame too
/// even when the window was opened before it; and the window is opened if nothing opened it since the last plan
/// ([`open`]). A refused `frame_begin` does not call this, so it changes no row and no log's size. Allocates nothing.
pub fn accept(state: &mut SceneState) {
    let (was, now) = (state.log_rows, state.log_rows.max(state.log_asked));
    if now > was {
        // A log the window wrote past the rows the host then knew of was skipped from there on: it stays an
        // overflow, not a log read up to entries never written.
        for table in &mut state.rows {
            table.log.keep_overflow(was, now);
        }
    }
    state.log_rows = now;
    open(state);
}

/// The start of a frame's writes, the write window (R55): `frame_open`, or [`accept`] when nothing called it.
/// **Once a plan:** after the first call, nothing until the next [`run`]; so a frame that is refused or never planned
/// leaves `prev_world` the world of the last frame the core planned. Returns the rows the last plan freed to the
/// supply (R41) and copies `world` to `prev_world` for the drawables the last plan read from the log (R36).
/// Allocates nothing.
pub fn open(state: &mut SceneState) {
    if state.opened {
        return;
    }
    state.opened = true;
    for table in &mut state.rows {
        table.handles.release_cooled();
    }
    if !state.kept {
        return;
    }
    state.kept = false;
    let store = &state.stores[0];
    let table = &state.rows[0];
    if store.rows() == 0 {
        return;
    }
    // SAFETY: the columns' row types are the layout's, and the host does not write inside a call into the core.
    let (world, prev_world) = unsafe {
        (
            store.slice::<[f32; 16]>(Drawable::world.index()),
            store.slice::<[f32; 16]>(Drawable::prev_world.index()),
        )
    };
    if table.whole {
        let end = (table.handles.high_water() as usize).min(world.len());
        prev_world[..end].copy_from_slice(&world[..end]);
        return;
    }
    for (&row, &mask) in table.written.iter().zip(&table.masks) {
        if mask & TRANSFORM != 0 {
            if let (Some(to), Some(from)) =
                (prev_world.get_mut(row as usize), world.get(row as usize))
            {
                *to = *from;
            }
        }
    }
}

/// The frees, the log and `prev_world` of the rows created (see the module's doc). Allocates nothing.
pub fn run(state: &mut SceneState, frame: &mut FrameContext) {
    let started = frame.now_micros();
    let resync = frame.settings.flags & frame_flags::FULL_RESYNC != 0;
    let mut out = SceneOut::default();
    let mut overflows = 0;
    let log_rows = state.log_rows;

    for (slot, rows) in state.rows.iter_mut().enumerate() {
        let id = ROW_TABLE_IDS[slot] as usize;
        let store = &mut state.stores[id - 1];
        // the drawables (slot 0) keep `prev_world`
        let table = slot;
        // SAFETY (the slices below): the columns' row types are the layout's, each slice is the only one of its
        // column, and the host does not write inside a call into the core.
        let gens = unsafe { store.slice::<u16>(GEN) };

        // R41: the frees first, so a row freed this frame is not read from the log
        let freed = rows.handles.apply_frees(gens);
        let (freed_at, freed_count) = (freed.as_ptr(), freed.len() as u32);
        for &row in freed {
            store.clear_row(row, GEN);
        }

        let dirty = unsafe { store.slice::<u8>(DIRTY) };
        // a drawable written for the first time: `prev_world = world` (R36)
        let (world, prev_world) = if table == 0 {
            unsafe {
                (
                    store.slice::<[f32; 16]>(Drawable::world.index()),
                    store.slice::<[f32; 16]>(Drawable::prev_world.index()),
                )
            }
        } else {
            Default::default()
        };

        rows.written.clear();
        rows.masks.clear();
        let logged = rows.log.count();
        let overflowed = logged > log_rows;
        overflows += u32::from(overflowed);
        let whole = resync || overflowed;
        if whole {
            let end = (rows.handles.high_water() as usize).min(dirty.len());
            for row in 1..end {
                let created = dirty[row] != 0 && rows.handles.first_write(row as u32);
                if created && table == 0 {
                    prev_world[row] = world[row];
                }
                if created || rows.handles.slot(row as u32) == Slot::Live {
                    rows.written.push(row as u32);
                    rows.masks.push(rows.all);
                }
            }
            dirty[..end].fill(0);
        } else {
            // SAFETY: the host is not writing the log inside this call.
            for &row in unsafe { rows.log.rows(log_rows) } {
                let at = row as usize;
                // a row the table does not have, or one already read (or freed, which zeroed it): not a written row
                let mask = match dirty.get_mut(at) {
                    Some(mask) if *mask != 0 => core::mem::take(mask),
                    _ => continue,
                };
                let created = rows.handles.first_write(row);
                if created && table == 0 {
                    prev_world[at] = world[at];
                }
                if created {
                    rows.written.push(row);
                    rows.masks.push(rows.all);
                } else if rows.handles.slot(row) == Slot::Live {
                    rows.written.push(row);
                    rows.masks.push(mask);
                }
            }
        }
        rows.log.clear();
        rows.whole = whole;
        debug_assert_eq!(rows.log.count(), 0);
        if core::mem::replace(&mut rows.told, true) {
            // none since the last plan, which read the ones still listed
            rows.renewed.clear();
        }

        out.written[id] = Written {
            rows: rows.written.as_ptr(),
            masks: rows.masks.as_ptr(),
            count: rows.written.len() as u32,
            freed: freed_at,
            freed_count,
            renewed: rows.renewed.as_ptr(),
            renewed_count: rows.renewed.len() as u32,
            whole,
        };
    }
    state.log_overflows += overflows;
    state.kept = true;
    // the window closes: the next write after this plan opens it again
    state.opened = false;

    for (table, store) in state.stores.iter().enumerate() {
        out.blocks[table + 1] = store.block();
        out.rows[table + 1] = store.rows();
    }
    out.reserves_at = Rc::as_ptr(&state.reserves);
    out.reserves = state.reserves.get();
    out.new_page = core::mem::take(&mut state.new_page);
    frame.scene = out;
    frame.stage_end(Stage::Log, started);
}

/// `scene_create` (class A1): a new scene of `kind`. Returns its handle, 0 when refused.
///
/// Not built in the proof: a core holds one scene, the tables above, and this always answers 0.
pub fn create_scene(_state: &mut SceneState, _kind: u32) -> u32 {
    0
}

/// `surface_create` (class A1): a new surface of `kind`. Returns its handle, 0 when refused.
///
/// Not built in the proof (the surface is the device's, tasks P7a and P7b): this always answers 0.
pub fn create_surface(_state: &mut SceneState, _kind: u32) -> u32 {
    0
}

/// `table_column_ptr` (class A0): the base address of `column` of `table`, or null for one that does not exist and
/// before the table has a row. The host reads it again after any call that can grow memory.
pub fn column_ptr(state: &mut SceneState, table: u32, column: u32) -> *mut u8 {
    match state.stores.get((table as usize).wrapping_sub(1)) {
        Some(store) => store.column(column as usize),
        None => ptr::null_mut(),
    }
}

/// `table_capacity` (class A0, R38): the rows reserved for `table`, which is how many rows each of its columns holds
/// at the address [`column_ptr`] gives; 0 for a table that does not exist, and before the first `frame_begin`. A list
/// answers the rows it was sized for (R44: view inputs `views × vis_slots`, pass ranges `ranges`, casters and moved
/// `casters`, instances `instances`). The host reads it again after any call that can grow memory.
pub fn capacity(state: &SceneState, table: u32) -> u32 {
    state
        .stores
        .get((table as usize).wrapping_sub(1))
        .map_or(0, Store::rows)
}

/// The row table `table` (an id of [`ROW_TABLE_IDS`]) and its `gen` column.
fn row_table(state: &mut SceneState, table: u32) -> Option<(&mut RowTable, &mut [u16])> {
    let rows = state.rows.get_mut(row_slot(table)?)?;
    // SAFETY: `gen` is a `u16` column, this is its only slice, and the host does not write inside a call.
    let gens = unsafe { state.stores[table as usize - 1].slice::<u16>(GEN) };
    Some((rows, gens))
}

/// `table_alloc_batch` (class A1): fills `out` with fresh handles of `table` (the host's pool refill), from the rows
/// already reserved. Returns how many it wrote: fewer than `out` holds when the reserved rows ran out, which is not a
/// refused create. It never grows the table: `frame_begin` and [`reserve_rows`] do.
pub fn alloc_batch(state: &mut SceneState, table: u32, out: &mut [u32]) -> u32 {
    let Some((rows, gens)) = row_table(state, table) else {
        return 0;
    };
    let mut written = 0;
    for slot in out.iter_mut() {
        let handle = rows.handles.alloc(gens);
        if handle == 0 {
            break;
        }
        *slot = handle;
        written += 1;
    }
    written
}

/// `table_try_alloc` (class A0): one handle of `table` from the rows already reserved, or 0 when they are used up,
/// which is counted as a refused create (`Diagnostics.create_refused`). Never grows memory (R7).
pub fn try_alloc(state: &mut SceneState, table: u32) -> u32 {
    let handle = match row_table(state, table) {
        Some((rows, gens)) => rows.handles.alloc(gens),
        None => return 0,
    };
    if handle == 0 {
        state.create_refused += 1;
    }
    handle
}

/// `table_free` (class A0): queues `handle` of `table` to be freed. Applied at the start of the next `plan` (R41):
/// until then the row is as it was, and its handle still names it. A stale handle, or one already freed, queues
/// nothing and is counted (`Diagnostics.stale_writes`).
pub fn free(state: &mut SceneState, table: u32, handle: u32) {
    let queued = match row_table(state, table) {
        Some((rows, gens)) => rows.handles.queue_free(handle, gens),
        None => return,
    };
    if !queued {
        state.stale_writes += 1;
    }
}

/// `table_stale` (class A0): the host skipped `count` writes through stale handles of row table `table` (a handle
/// whose generation is not its row's `gen`). The host's writer makes the check and skips the write; this is how the
/// core counts it (`Diagnostics.stale_writes`, `api-and-models.md` section 3.2). Nothing for a table without handles.
pub fn stale(state: &mut SceneState, table: u32, count: u32) {
    if row_slot(table).is_some() {
        state.stale_writes = state.stale_writes.saturating_add(count);
    }
}

/// `scene_reserve` (class A1): grows `table` to at least `rows` ahead of a load. The stages size their own scratch in
/// `frame_begin`, so the host passes capacities no smaller than a table's reserved rows from then on.
///
/// **What the last plan published is empty from here on** ([`SceneOut`]): the table's block, its log and its list of
/// written rows may all have moved, so a pass that draws after this call (`execute_seam`) finds no rows instead of
/// the addresses of blocks that were freed. The next `plan` publishes again.
pub fn reserve_rows(state: &mut SceneState, table: u32, rows: u32) -> Status {
    let at = (table as usize).wrapping_sub(1);
    if at < TABLES {
        state.reserves.set(state.reserves.get().wrapping_add(1));
    }
    let Some(store) = state.stores.get_mut(at) else {
        return Status::BadArgument;
    };
    match store.grow(rows) {
        Ok(moved) => state.grow_count += u32::from(moved),
        Err(status) => return status,
    }
    if let Some(slot) = row_slot(table) {
        return reserve_row_table(state, slot, None);
    }
    Status::Ok
}

/// `log_ptr` (class A0): the address of `table`'s log of written rows (`u32 count, u32 rows[]`), or null for a table
/// that has no log (any but 1 to 5) and before the table has a row.
///
/// **How many rows a writer may put in it:** the largest `Capacities.log_rows` of a `frame_begin` that returned
/// `Ok`. A refused `frame_begin` changes nothing here, whatever it asked for and however far it got: the host
/// cannot tell which logs it grew, so the core reads no further than the host was told it may write, and a count
/// above that number is an overflow (R40).
pub fn log_ptr(state: &mut SceneState, table: u32) -> *mut u8 {
    match row_slot(table) {
        Some(slot) => state.rows[slot].log.ptr(),
        None => ptr::null_mut(),
    }
}
