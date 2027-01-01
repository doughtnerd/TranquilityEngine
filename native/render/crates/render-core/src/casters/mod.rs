//! Stage 4, the caster rows (ADR 0827; `proof-layouts.md` sections 2.6, 2.7, 3.2 and 3.3, `architecture.md` section
//! 8; rulings R46 and R47): one row a casting instance and submesh, with an id that stays the same while its drawable
//! lives, the list of the rows that moved, taken from the dirty log, so the virtual shadow maps' caster table needs
//! no hash and no second matrix product, and the cascade passes' ranges, culled by `vis-cull`'s rule (ADR 0739),
//! which is linked into this module. Timed as [`crate::Stage::Casters`].
//!
//! # What it reads and writes
//!
//! Batching ran before and published [`crate::batch::BatchOut`]. The **casters pass** is the first pass row of kind
//! 1; its ranges (table 10) and its entries of the instance streams (table 13) say which drawable casts with which
//! batch: `inst_row` is the drawable's row, `inst_world` its matrix. [`run`] makes:
//!
//! 1. **The caster rows** (table 11), instance-major: for each instance of the casters pass, in its order, one row
//!    for each submesh of its batch (`Batch.submesh_count`; `submesh` counts from 0 inside the batch). Built on a
//!    frame whose settings have `frame_flags::CASTER_FEED` (ADR 0829's switch); without it the table is empty.
//! 2. **The moved list** (table 12): the rows whose `moved` flag is set.
//! 3. **The cascade passes** (kind 2), whether or not the rows are built: see [`cascades`]. *(Task C7a.)* With them
//!    the local lights' views (kind 3 a spot map, kind 4 a point light's face, the core frame's plan's rows), by the
//!    same rule over their cascade view rows ([`CastersOut::local_passes`]).
//! 4. *(Task C18.)* **The local lights' face lists**, while the page has them on and the light stage ran: for each
//!    shadowed spot and point light, each face's instances of the casters pass, in [`CastersOut::local`]: see
//!    [`local`]. Off, or with no such light, nothing of the frame differs.
//!
//! # A row
//!
//! - `caster_id`: below `Capacities.casters`, kept by drawable row and submesh ([`ids`]). It is the drawable's while
//!   the drawable lives, also over frames it does not cast in, and goes back to the supply the frame after its row
//!   is freed. Only when the supply is empty are the ids of drawables that are not listed this frame taken back.
//!   A drawable listed twice in a frame (a crossfade: its two copies are instances of two batches) has an id for each
//!   copy and submesh: the second copy's ids follow the first's in the drawable's chain, so no id names two rows.
//! - `version`: a new number whenever anything else the row holds, but `instance` and the `moved` flag, may differ
//!   from the frame before: every row with `moved`; a row whose batch row changed (another caster level), or whose
//!   batch, batch's mesh or one of its batch's materials was written this frame; and a row whose other flags changed
//!   (a mover that settled). The feed compares it with the one it holds for the id and reads the rest of the row only
//!   then.
//! - `flags`:
//!   - `moved`: the matrix or the box may be new, so the feed reads `inst_world[instance]` and `bounds` again. Set
//!     for a drawable the frame's log names with `TRANSFORM` or `MESH` (every row, on a frame read whole); for one
//!     whose mesh row was written this frame (`CullOut.bounds_beyond_log`: its box was computed again though its
//!     own row is not in the log); and for a row that was not in the last frame's list (new, or casting again), so
//!     a feed that holds only what it was told has every row's matrix.
//!   - `moving`: [`owners`]' rule (moved within its settle frames), or the drawable is `skinned` or
//!     `shadow_moves`, or its batch has `fade`, a skinned mesh or, in any slot, a material with `shadow_moves` (one
//!     answer for the drawable, so for each of its rows, as the shadow plan is told of it). A drawable's own
//!     `fade` makes no mover: it says the drawable can crossfade, and the rows of one that does are its fade
//!     batches'.
//!   - `mirrored`: the matrix's upper 3 × 3 has a negative determinant; computed when the log names the row.
//!   - `cutout`, `hidden`: the batch's first material is a cutout; it does not cast (`material_flags::CASTS`). Only
//!     the submeshes of material slot 0 take these two; the others are left opaque and shown, and the caster feed's
//!     reader, which knows their materials, decides. (The shadow plan is not told by these flags: it follows a
//!     drawable when any material its batch draws with casts.)
//! - `bounds`: the drawable's `world_bounds`, which the cull stage rounds outwards (R47).
//! - `instance`, `batch`, `drawable`, `submesh`: where its matrix is in the streams, and what it draws.
//!
//! # Work the log removes
//!
//! A drawable that is not in the frame's log costs no matrix read and no comparison of matrices: its row is its kept
//! id, version and flags, its box copied from `world_bounds`, and its place in the streams. The determinant and the
//! comparison with the matrix it had ([`owners::read`]) run for the rows the log names, and nothing is hashed.
//!
//! # Full lists (R44)
//!
//! Caster rows past `Capacities.casters`, and rows no id is left for, are left out and counted
//! ([`CastersOut::casters_left_out`]); an instance is left out from its first submesh that does not fit. Cascade
//! ranges and instances that do not fit are left out and counted too ([`cascades`]). Nothing is written past a list.
//!
//! **A shadow list cut short is never kept as whole.** On a core frame the shadow plan's cache keeps a layer (a cascade,
//! a spot map, a point light's face) its pass drew on a clear; a list of such a pass (`which` all or still) that lost a
//! range or instances to a full table is told to the plan (`ShadowPlanner::forget_layers` for a cascade's layer,
//! `forget_local` for a local face), so the next plan draws the layer again rather than keep it without those casters.
//! The instances left out, and the shadowed lights the plan left out for want of rows (`ShadowPlanner::left_out`), are
//! said on the error ring by names of their own with the count (`Results::push_short`: `short::SHADOW_INSTANCES`,
//! `short::SHADOW_LIGHTS`), once, and again only when a frame leaves out more; so are the caster rows left out
//! (`short::CASTER_ROWS`), which the virtual shadow maps would draw without a word.
//!
//! # Memory
//!
//! [`reserve`] grows the kept columns and the scratch; [`run`] allocates nothing. `vis-cull`'s own reserve cannot
//! refuse, so `reserve` first asks for as many bytes itself and refuses when that fails. For capacities with no
//! pass row or no instance the stage has nothing to make, and `reserve` keeps nothing: a core that is only a scene
//! pays nothing for casters. The first frame that has both reads every live drawable once, since the logs of the
//! frames before were not read into rows the stage did not have.

use alloc::vec::Vec;
use core::{fmt, mem, ptr, slice};

use render_abi::tables::{
    batch_flags, caster_flags, material_flags, material_surface, mesh_flags, pass_which,
    shadow_quality,
};
use render_abi::{
    drawable_flags, frame_flags, Batch, CascadeView, Caster, Drawable, Instance, Light, Material,
    Mesh, Moved, Pass, PassRange, StaticBlock, Status, Submesh, CONSTS,
};

use crate::batch::PassSpan;
use crate::results::short;
use crate::scene::handles::index_of;
use crate::scene::Written;
use crate::{Capacities, FrameContext, Stage};

mod cascades;
mod clustered;
mod ids;
pub mod local;
mod motion;
mod owners;
pub mod sources;

use sources::{Boxes, Sources};

pub(crate) use cascades::cascade_texel;
pub use clustered::Moves;
pub use local::{set_local_casters, set_local_light, LocalFace, LocalOut, LocalRange};

use cascades::{Source, Stream};
use ids::{grow, Ids, NONE};
use owners::Owner;

/// The ids of the row tables whose logs the stage reads.
const DRAWABLES: u32 = Drawable::DESC.id;
const BATCHES: u32 = Batch::DESC.id;
const MESHES: u32 = Mesh::DESC.id;
const MATERIALS: u32 = Material::DESC.id;
/// The pass rows, the cascade views and the four lists.
const PASSES: u32 = Pass::DESC.id;
const CASCADE_VIEWS: u32 = CascadeView::DESC.id;
const RANGES: u32 = PassRange::DESC.id;
const CASTERS: u32 = Caster::DESC.id;
const MOVED: u32 = Moved::DESC.id;
const INSTANCES: u32 = Instance::DESC.id;
const LIGHTS: u32 = Light::DESC.id;

/// The first `rows` entries of a column, or all it has.
#[inline]
fn clip<T>(column: &[T], rows: usize) -> &[T] {
    &column[..rows.min(column.len())]
}

/// Whether two names are the same, at compile time.
const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// The layout's constant `name` (`pass_kind` is in `CONSTS` alone).
const fn constant(name: &str) -> u32 {
    let mut i = 0;
    while i < CONSTS.len() {
        if same(CONSTS[i].name, name) {
            return CONSTS[i].value;
        }
        i += 1;
    }
    panic!("the layout has no such constant")
}

/// The mask bit of the dirty group a write of the drawable's column `column` sets.
const fn group_of(column: usize) -> u8 {
    let groups = Drawable::DESC.groups;
    let Some(group) = Drawable::DESC.columns[column].group else {
        panic!("the column has no dirty group")
    };
    let mut bit = 0;
    while bit < groups.len() {
        if same(groups[bit], group) {
            return 1 << bit;
        }
        bit += 1;
    }
    panic!("the column's dirty group is not declared")
}

const PASS_CASTERS: u8 = constant("PASS_KIND_CASTERS") as u8;
const PASS_CASCADE: u8 = constant("PASS_KIND_CASCADE") as u8;
/// *(Task C7a.)* A spot light's map and a point light's face: built as the cascades are ([`cascades::build`]).
const PASS_LOCAL_SPOT: u8 = constant("PASS_KIND_LOCAL_SPOT") as u8;
const PASS_LOCAL_POINT: u8 = constant("PASS_KIND_LOCAL_POINT_FACE") as u8;
/// The kinds whose ranges the stage builds, the cascades first.
const SHADOW_VIEWS: [u8; 3] = [PASS_CASCADE, PASS_LOCAL_SPOT, PASS_LOCAL_POINT];
const TRANSFORM: u8 = group_of(Drawable::world.index());
const MESH: u8 = group_of(Drawable::mesh.index());
const FLAGS: u8 = group_of(Drawable::flags.index());

/// How many bytes `vis-cull` holds for a caster: six box columns, an owner, and two answers of a byte.
const CULL_BYTES: usize = 6 * 4 + 4 + 2;

/// One bit a row of a small table (batch, mesh, material): written this frame.
#[derive(Debug, Default)]
struct Marks {
    words: Vec<u32>,
    /// Some row was written.
    any: bool,
    /// Every row counts as written: the table was read whole, or a written row has no bit here.
    all: bool,
}

impl Marks {
    fn reserve(&mut self, rows: u32) -> Status {
        grow(&mut self.words, (rows as usize).div_ceil(32), 0)
    }

    /// # Safety
    /// Called between the scene's `run` that published `written` and the next `frame_begin`.
    unsafe fn set(&mut self, written: &Written) {
        let rows = written.rows();
        self.any = !rows.is_empty();
        self.all = self.any && written.whole;
        if self.all {
            return;
        }
        for &row in rows {
            match self.words.get_mut((row >> 5) as usize) {
                Some(word) => *word |= 1 << (row & 31),
                None => self.all = true,
            }
        }
    }

    #[inline]
    fn has(&self, row: u32) -> bool {
        self.any
            && (self.all
                || self
                    .words
                    .get((row >> 5) as usize)
                    .is_some_and(|word| word & (1 << (row & 31)) != 0))
    }

    /// # Safety
    /// As [`Self::set`], with the same `written`.
    unsafe fn clear(&mut self, written: &Written) {
        if self.any && !(self.all && written.whole) {
            for &row in written.rows() {
                if let Some(word) = self.words.get_mut((row >> 5) as usize) {
                    *word = 0;
                }
            }
        }
        self.any = false;
        self.all = false;
    }
}

/// The casters' own state: what is kept for a drawable and for an id between frames, and the frame's scratch. The
/// caster rows (table 11) and the moved list (table 12) are the scene's memory (R38): this stage takes them from the
/// scene as accessors and owns what it writes there.
#[derive(Default)]
pub struct CastersState {
    /// How many frames the stage ran: its clock for "last frame" and for the settle frames.
    tick: u32,
    /// The render origin of the frame before, once there was one.
    origin: [f64; 3],
    placed: bool,
    /// The last [`reserve`] kept nothing, for capacities without pass rows or instances.
    idle: bool,
    /// Rows were written on a frame the stage kept nothing for: [`run`] reads every live row once.
    behind: bool,
    /// By drawable row.
    owners: Vec<Owner>,
    /// By drawable row: the frame count when the row was found among the casters pass's instances. Written only on
    /// a frame the id supply ran out.
    present: Vec<u32>,
    ids: Ids,
    batch_marks: Marks,
    mesh_marks: Marks,
    material_marks: Marks,
    /// `vis-cull`'s columns and its answer, for `slots` casting instances.
    cull: vis_cull::Casters,
    slots: u32,
    /// By casting instance, in the casters pass's order: [`cascades::MOVING`], [`cascades::CLUSTERED`].
    split: Vec<u8>,
    /// The instances of one range a cascade pass takes.
    picks: Vec<u32>,
    /// One span a pass row: what [`CastersOut::spans`] names.
    spans: Vec<PassSpan>,
    /// *(Task C18.)* The local lights' lists: the switch, the page's inputs and the published columns.
    local: local::LocalState,
    /// *(Task J1.)* The core frame's caster feed for the shadow plan ([`motion`]).
    motion: motion::Motion,
    /// *(Seam S0i; task D8c′'s crowds were the first.)* The caster feed's sources ([`sources`]): the casters no
    /// drawable row holds. Their boxes are the frame before's until [`run_with`] feeds the shadow plan, this
    /// frame's from then on.
    sources: sources::BuiltIn,
    /// *(Task D8b4.)* The drawables that cast through their clusters, and what the cache hears of them
    /// ([`clustered`]).
    clustered: clustered::Clustered,
}

impl fmt::Debug for CastersState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CastersState")
            .field("tick", &self.tick)
            .field("ids", &self.ids.high())
            .field("slots", &self.slots)
            .finish_non_exhaustive()
    }
}

/// [`CastersOut::casters_pass`] on a frame without one.
pub const NO_PASS: u32 = u32::MAX;

/// What [`run`] publishes for the later stages (ruling R46): the final totals of the pass ranges and of the instance
/// streams, the caster rows and the moved list, and every pass's span. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug)]
pub struct CastersOut {
    /// Rows `0..ranges` of table 10 are this frame's: batching's, then the cascade passes'.
    pub ranges: u32,
    /// Entries `0..instances` of the instance streams are this frame's: batching's, then the cascade passes'.
    pub instances: u32,
    /// Rows `0..casters` of table 11 are this frame's.
    pub casters: u32,
    /// Entries `0..moved` of table 12 are this frame's.
    pub moved: u32,
    /// The casters pass's row: the first pass row of kind 1. [`NO_PASS`]: the frame has none.
    pub casters_pass: u32,
    /// How many passes of kind 2 the frame has.
    pub cascade_passes: u32,
    /// *(Task C7a.)* How many passes of kinds 3 and 4 (a spot light's map, a point light's face) the frame has: their
    /// ranges are built after batching's as the cascades' are, by the same rule over their cascade view rows.
    pub local_passes: u32,
    /// Caster rows left out: table 11 was full, or no id was left.
    pub casters_left_out: u32,
    /// Cascade ranges left out: table 10 was full, or the streams were.
    pub ranges_left_out: u32,
    /// Cascade instances left out: the streams were full, or their range was left out.
    pub instances_left_out: u32,
    /// Something was left out, here or by batching.
    pub truncated: bool,
    /// *(Added by C18.)* The local lights' face lists ([`local`]); empty while they are off.
    pub local: LocalOut,
    spans: *const PassSpan,
    passes: u32,
    /// *(Task D8b4.)* The drawables that cast through their clusters this frame ([`clustered`]).
    clustered: *const u32,
    clustered_words: u32,
}

impl Default for CastersOut {
    fn default() -> Self {
        CastersOut {
            ranges: 0,
            instances: 0,
            casters: 0,
            moved: 0,
            casters_pass: NO_PASS,
            cascade_passes: 0,
            local_passes: 0,
            casters_left_out: 0,
            ranges_left_out: 0,
            instances_left_out: 0,
            truncated: false,
            local: LocalOut::default(),
            spans: ptr::null(),
            passes: 0,
            clustered: ptr::null(),
            clustered_words: 0,
        }
    }
}

impl CastersOut {
    /// Every pass's part of the pass ranges and of the instance streams, by pass row: batching's spans for the
    /// passes of kinds 0 and 1, this stage's for the cascade passes. Empty before the first [`run`] and on a skipped
    /// frame.
    pub fn spans(&self) -> &[PassSpan] {
        if self.spans.is_null() {
            return &[];
        }
        // SAFETY: the stage's scratch holds `passes` spans from the `run` that published this until the next
        // `frame_begin`, and this value is only read by the stages that run after it in the same `plan` (a skipped
        // frame resets it).
        unsafe { slice::from_raw_parts(self.spans, self.passes as usize) }
    }

    /// *(Task D8b4.)* Whether drawable row `drawable` casts through its clusters this frame: the stage found it
    /// among the casters pass's instances, flagged `CLUSTERED` (and not as its impostor), with a material that
    /// casts. Then how it moves ([`Moves`]): by the rule a cascade's still and moving rows split their casters by, and
    /// by the one a local light's do. `None` for every other drawable, before the first [`run`] and on a skipped
    /// frame. What the clusters' instance records carry into the shadow views (`crate::clusters::plan`).
    pub fn cluster_caster(&self, drawable: u32) -> Option<Moves> {
        if self.clustered.is_null() {
            return None;
        }
        // SAFETY: as `spans`': the stage's own words, from the `run` that published this until the next
        // `frame_begin`.
        let words = unsafe { slice::from_raw_parts(self.clustered, self.clustered_words as usize) };
        clustered::caster(words, drawable)
    }
}

/// Grows the stage's own state to `capacities`. The only place the casters allocate in a frame; the scene's `reserve`
/// sizes the caster rows and the moved list (`capacities.casters` rows each), R38 and R44.
///
/// The kept columns are as long as the drawable table (`drawables`), the ids as many as the caster rows
/// (`casters`), and the cascades' scratch as long as the instance streams (`instances`).
pub fn reserve(state: &mut CastersState, capacities: &Capacities) -> Status {
    let c = capacities;
    // without a pass row there is no casters pass, and without instances it lists nothing: the stage keeps nothing
    // for such a frame, and reads the rows written meanwhile when it is first asked for more
    state.idle = c.passes == 0 || c.instances == 0;
    if state.idle {
        state.behind = true;
        return Status::Ok;
    }
    let steps: [&mut dyn FnMut(&mut CastersState) -> Status; 9] = [
        &mut |s| grow(&mut s.owners, c.drawables as usize, owners::EMPTY),
        &mut |s| grow(&mut s.present, c.drawables as usize, 0),
        &mut |s| s.ids.reserve(c.casters),
        &mut |s| s.batch_marks.reserve(c.batches),
        &mut |s| s.mesh_marks.reserve(c.meshes),
        &mut |s| s.material_marks.reserve(c.materials),
        &mut |s| grow(&mut s.spans, c.passes as usize, PassSpan::default()),
        &mut |s| grow(&mut s.split, c.instances as usize, 0),
        &mut |s| grow(&mut s.picks, c.instances as usize, 0),
    ];
    for step in steps {
        if !step(state).is_ok() {
            return Status::MemoryRefused;
        }
    }
    if !local::reserve(&mut state.local, c.lights, c.ranges, c.instances) {
        return Status::MemoryRefused;
    }
    if !state.motion.reserve(c.drawables, c.instances).is_ok() {
        return Status::MemoryRefused;
    }
    if !state.clustered.reserve(c.drawables, c.cluster_models).is_ok() {
        return Status::MemoryRefused;
    }
    if c.instances > state.slots {
        // `vis-cull` grows with `resize`, which ends the program where it cannot: ask for the bytes first
        let Some(bytes) = (c.instances as usize)
            .checked_mul(CULL_BYTES)
            .and_then(|bytes| bytes.checked_add(1024))
        else {
            return Status::MemoryRefused;
        };
        let mut probe = Vec::<u8>::new();
        if probe.try_reserve_exact(bytes).is_err() {
            return Status::MemoryRefused;
        }
        drop(probe);
        state.cull.reserve(c.instances as usize, 1);
        // the one answer the stage keeps: made here, so `run` finds it
        state.cull.cull(0, 0, &[], None);
        state.slots = c.instances;
    }
    Status::Ok
}

/// Forgets how each drawable row moved: the rows name other drawables from this frame on (a page made again,
/// `SceneOut::new_page`), each first seen, so settled, when the next [`run`] reads it. The ids stay with their rows
/// (every row of that frame is written, so each counts as touched), and [`motion`] tells the shadow plan of both boxes.
pub fn forget(state: &mut CastersState) {
    for owner in &mut state.owners {
        *owner = Owner { head: owner.head, ..owners::EMPTY };
    }
}

/// The ids of the drawables that are not among the casters pass's instances this frame go back to the supply. Run
/// once a frame at most, and only when the supply is empty.
fn take_back(
    ids: &mut Ids,
    owners: &mut [Owner],
    present: &mut [u32],
    tick: u32,
    source: &Source<'_>,
    inst_row: &[u32],
) {
    let mut slot = 0u32;
    for at in 0..source.len() {
        let (_, first, count) = source.range(at, slot);
        slot += count;
        for &row in &inst_row[first as usize..(first + count) as usize] {
            if let Some(stamp) = present.get_mut(row as usize) {
                *stamp = tick;
            }
        }
    }
    for id in 0..ids.high() {
        let owner = ids.owner(id) as usize;
        if owner == 0 || present.get(owner) == Some(&tick) {
            continue;
        }
        if let Some(owner) = owners.get_mut(owner) {
            ids.give_back(mem::replace(&mut owner.head, NONE), false);
        }
    }
}

/// The caster rows, the moved list and the cascade passes. Allocates nothing.
pub fn run(state: &mut CastersState, frame: &mut FrameContext) {
    run_with(state, &mut (), frame, |_, _| {});
}

/// The boxes the caster feed's sources tell a frame at most, for `capacities`: the engine's ([`sources::BuiltIn`])
/// and `more`'s (the caller's table, as [`run_with`] takes it). What `frame_begin` sizes the shadow plan's feed by,
/// beside the caster rows.
pub fn sources_reserve<X: Sources>(state: &CastersState, more: &X, capacities: &Capacities) -> usize {
    state.sources.reserve(capacities).saturating_add(more.reserve(capacities))
}

/// The local maps' mover rule (`localShadows.ts`' `SETTLE_FRAMES`, task C19): `owner` moved within `settle` frames of
/// `tick`, never doubled (one first seen counts as settled). Skinned and fading casters are movers by the caller.
fn local_moving(owner: &owners::Owner, tick: u32, settle: u16) -> bool {
    owner.moved_at != 0 && tick.wrapping_sub(owner.moved_at) < u32::from(settle)
}

/// [`run`], with `between` run after the caster rows are classified and before the cascade passes' ranges are built:
/// on a core frame with shadows on, the frame's caster feed is in the shadow plan's feed ([`motion`]) by then, and
/// `between` is where the plan writes the shadow rows from it (`frame.rs`), so the cascade cache decides on the frame
/// a caster starts moving, stops or appears, as Babylon's does. It is given the boxes of the feed's sources
/// ([`sources`]), which are this frame's by then: casters no drawable row holds. `between`'s time is not the stage's.
///
/// `more` is a table of sources of the caller's, fed after the engine's own and read by `between` with them (seam
/// S0i; the engine passes `()`).
pub fn run_with<X: Sources>(
    state: &mut CastersState,
    more: &mut X,
    frame: &mut FrameContext,
    between: impl FnOnce(&mut FrameContext, &dyn Boxes),
) {
    let started = frame.now_micros();
    let scene = frame.scene;
    let settings = frame.settings;
    let batch = frame.batch;
    let beyond_log = frame.cull.bounds_beyond_log;
    state.tick = state.tick.wrapping_add(1);
    let tick = state.tick;

    let drawables = scene.drawables();
    let batches = scene.batches();
    let materials = scene.materials();
    let written = scene.written(DRAWABLES);
    let small = [
        scene.written(BATCHES),
        scene.written(MESHES),
        scene.written(MATERIALS),
    ];
    // SAFETY (every slice of the scene's below): made between the scene's `run` and the next `frame_begin`, inside
    // the `plan` that published them; each column's row type is the layout's; a column this stage writes (tables 11
    // and 12, and the rows of tables 10 and 13 after batching's) has one mutable slice and no other; and the host
    // does not write inside a call into the core.
    let (log_rows, log_masks, freed, renewed) =
        unsafe { (written.rows(), written.masks(), written.freed(), written.renewed()) };
    let (d_flags, d_world, d_prev, d_bounds, d_mesh) = unsafe {
        (
            drawables.column(Drawable::flags),
            drawables.column(Drawable::world),
            drawables.column(Drawable::prev_world),
            drawables.column(Drawable::world_bounds),
            drawables.column(Drawable::mesh),
        )
    };

    // 1. The rows freed this frame give their ids back, to cool until the rows below are written.
    for &row in freed {
        if let Some(owner) = state.owners.get_mut(row as usize) {
            state.ids.give_back(owner.head, true);
            *owner = owners::EMPTY;
        }
    }
    // A row that holds another drawable now moved as no other did: first seen, so settled. Its ids stay with the row (it
    // is written with every group, so each counts as touched): given back they would cool this frame, and a full id
    // room would leave the new drawable out.
    for &row in renewed {
        if let Some(owner) = state.owners.get_mut(row as usize) {
            *owner = Owner { head: owner.head, ..owners::EMPTY };
        }
    }

    // 2. The log: which rows moved, mirror, always move, or had their matrix or mesh written. First, once, the rows
    // written on frames the stage kept nothing for.
    if state.behind && !state.idle {
        owners::catch_up(&mut state.owners, d_flags, d_world);
        state.behind = false;
    }
    let origin = settings.render_origin;
    let shift = [
        origin[0] - state.origin[0],
        origin[1] - state.origin[1],
        origin[2] - state.origin[2],
    ];
    let rebased = state.placed && shift != [0.0; 3];
    state.origin = origin;
    state.placed = true;
    owners::read(
        &mut state.owners,
        &owners::Log {
            rows: log_rows,
            masks: log_masks,
            flags: d_flags,
            world: d_world,
            prev_world: d_prev,
            transform: TRANSFORM,
            mesh: MESH,
            flag_group: FLAGS,
        },
        tick,
        settings.settle_frames,
        rebased.then_some(&shift),
    );

    // 3. The passes, and batching's part of the two lists.
    // (Read again after `between`, which may write pass rows after these: the kinds only, here.)
    let pass_count = u32::from(settings.pass_count).min(scene.rows(PASSES)) as usize;
    let passes = scene.passes();
    let cascade_views = scene.cascade_views();
    let (casters_pass, any_cascade) = {
        // SAFETY: as above; this slice is not alive past this block.
        let p_kind = unsafe { &passes.column(Pass::kind)[..pass_count] };
        (
            p_kind.iter().position(|&kind| kind == PASS_CASTERS),
            p_kind.contains(&PASS_CASCADE),
        )
    };
    let rows_on = settings.flags & frame_flags::CASTER_FEED != 0;
    // A core frame with shadows: the plan writes its cascade passes after this classification (`between`), from the
    // feed made here, so the casting instances' boxes and bits are made whether or not a cascade row is written yet.
    let follow = settings.flags & frame_flags::CORE_FRAME != 0
        && settings.shadow_quality != shadow_quality::OFF
        && settings.shadow_map_log2 != 0;

    // The local lights' lists (C18): on, reserved, the light stage ran and shadows are on; then only with a shadowed
    // local light. Otherwise nothing below differs from the frame without them.
    let light_rows = scene.rows(LIGHTS) as usize;
    let light_table = scene.lights();
    let light_log = scene.written(LIGHTS);
    // SAFETY: as above.
    let lights = unsafe {
        local::Lights {
            flags: clip(light_table.column(Light::flags), light_rows),
            kind: clip(light_table.column(Light::kind), light_rows),
            position_range: clip(light_table.column(Light::position_range), light_rows),
            direction: clip(light_table.column(Light::direction), light_rows),
            spot_angles: clip(light_table.column(Light::spot_angles), light_rows),
            freed: light_log.freed(),
        }
    };
    let local_active = state.local.ready() && {
        state.local.forget(lights.freed);
        frame.lights.grid[2] != 0
            && settings.shadow_quality != shadow_quality::OFF
            && casters_pass.is_some()
            && state.local.any(&lights)
    };

    let span_count = pass_count.min(state.spans.len());
    let spans_in = batch.spans();
    for (pass, span) in state.spans[..span_count].iter_mut().enumerate() {
        *span = spans_in.get(pass).copied().unwrap_or_default();
    }
    let span = casters_pass
        .and_then(|pass| spans_in.get(pass).copied())
        .unwrap_or_default();

    let (range_rows, entry_rows) = (scene.rows(RANGES), scene.rows(INSTANCES));
    let caster_rows = scene.rows(CASTERS).min(scene.rows(MOVED));
    let (Some(ranges), Some(instances), Some(casters), Some(moved)) = (
        scene.pass_ranges(range_rows),
        scene.instances(entry_rows),
        scene.casters(caster_rows),
        scene.moved(caster_rows),
    ) else {
        // each list was asked for the rows it has, so this is not reached
        return;
    };
    let base_ranges = batch.ranges.min(range_rows);
    let base_entries = batch.instances.min(entry_rows);
    // SAFETY: as above. Batching's rows and entries are read, the ones after them written.
    let (r_pass, r_flags, r_batch, r_first, r_count) = unsafe {
        (
            ranges.column_mut(PassRange::pass),
            ranges.column_mut(PassRange::flags),
            ranges.column_mut(PassRange::batch),
            ranges.column_mut(PassRange::first),
            ranges.column_mut(PassRange::count),
        )
    };
    let (i_world, i_prev, i_fade, i_st, i_row) = unsafe {
        (
            instances.column_mut(Instance::inst_world),
            instances.column_mut(Instance::inst_prev),
            instances.column_mut(Instance::inst_fade),
            instances.column_mut(Instance::inst_st),
            instances.column_mut(Instance::inst_row),
        )
    };
    let at = base_ranges as usize;
    let (r_batch_in, r_batch) = r_batch.split_at_mut(at);
    let (r_first_in, r_first) = r_first.split_at_mut(at);
    let (r_count_in, r_count) = r_count.split_at_mut(at);
    let at = base_entries as usize;
    let (world_in, world_out) = i_world.split_at_mut(at);
    let (prev_in, prev_out) = i_prev.split_at_mut(at);
    let (fade_in, fade_out) = i_fade.split_at_mut(at);
    let (st_in, st_out) = i_st.split_at_mut(at);
    let (row_in, row_out) = i_row.split_at_mut(at);
    let inst_row: &[u32] = row_in;

    // the casters pass's ranges
    let lo = span.first_range.min(base_ranges) as usize;
    let hi = span
        .first_range
        .saturating_add(span.ranges)
        .min(base_ranges) as usize;
    let slots = state
        .slots
        .min(state.split.len() as u32)
        .min(state.picks.len() as u32);
    let source = Source {
        batch: &r_batch_in[lo..hi],
        first: &r_first_in[lo..hi],
        count: &r_count_in[lo..hi],
        entries: base_entries,
        slots,
    };

    // 4. The caster rows and the moved list; each casting instance's box and bits for the cascades.
    // SAFETY: as above.
    unsafe {
        state.batch_marks.set(&small[0]);
        state.mesh_marks.set(&small[1]);
        state.material_marks.set(&small[2]);
    }
    let (mut row_count, mut moved_count, mut left_out, mut slot) = (0u32, 0u32, 0u32, 0u32);
    state.clustered.begin();
    let mut feed = if follow {
        let feed = frame.shadow_plan.feed();
        state.motion.begin(tick, freed.iter().chain(renewed), feed);
        // the casters no drawable row holds, between the feed's begin and its end (`sources`)
        state.sources.feed(tick, scene, &settings, feed);
        more.feed(tick, scene, &settings, feed);
        Some(feed)
    } else {
        None
    };
    if casters_pass.is_some() && (rows_on || any_cascade || local_active || follow) {
        let meshes = scene.meshes();
        let submeshes = scene.submeshes();
        // SAFETY: as above.
        let (b_flags, b_mesh, b_material, b_material_count, b_sub_first, b_sub_count) = unsafe {
            (
                batches.column(Batch::flags),
                batches.column(Batch::mesh),
                batches.column(Batch::material),
                batches.column(Batch::material_count),
                batches.column(Batch::submesh_first),
                batches.column(Batch::submesh_count),
            )
        };
        let (mesh_bits, surface, material_bits, material_slot) = unsafe {
            (
                meshes.column(Mesh::flags),
                materials.column(Material::surface),
                materials.column(Material::flags),
                submeshes.column(Submesh::material_slot),
            )
        };
        let (c_id, c_drawable, c_submesh, c_flags, c_instance, c_bounds, c_version, c_batch) = unsafe {
            (
                casters.column_mut(Caster::caster_id),
                casters.column_mut(Caster::drawable),
                casters.column_mut(Caster::submesh),
                casters.column_mut(Caster::flags),
                casters.column_mut(Caster::instance),
                casters.column_mut(Caster::bounds),
                casters.column_mut(Caster::version),
                casters.column_mut(Caster::batch),
            )
        };
        let moved_rows = unsafe { moved.column_mut(Moved::caster) };
        let room = if rows_on { caster_rows } else { 0 };

        // `vis-cull`'s six columns: min x, y, z, then max x, y, z, each as long as its room
        let column = (state.slots as usize).max(1);
        let mut columns = state.cull.boxes.chunks_exact_mut(column);
        let mut boxes: [&mut [f32]; 6] =
            core::array::from_fn(|_| columns.next().unwrap_or_default());
        let fill_boxes = (any_cascade || local_active || follow)
            && boxes.iter().all(|column| column.len() >= slots as usize);

        let CastersState {
            owners,
            present,
            ids,
            batch_marks,
            mesh_marks,
            material_marks,
            split,
            motion,
            clustered: by_clusters,
            ..
        } = state;
        let mut swept = false;

        for range in 0..source.len() {
            let (batch_row, first, count) = source.range(range, slot);
            let at = batch_row as usize;
            let batch_bits = b_flags.get(at).copied().unwrap_or(0);
            let mesh_row = index_of(b_mesh.get(at).copied().unwrap_or(0));
            let material_row = index_of(b_material.get(at).copied().unwrap_or(0));
            let sub_first = b_sub_first.get(at).copied().unwrap_or(0) as usize;
            let sub_count = u32::from(b_sub_count.get(at).copied().unwrap_or(0));
            // no material: an opaque one that casts
            let (surface, material) = match (
                surface.get(material_row as usize),
                material_bits.get(material_row as usize),
            ) {
                (Some(&surface), Some(&bits)) if material_row != 0 => (surface, bits),
                _ => (material_surface::OPAQUE, material_flags::CASTS),
            };
            let mut of_material = 0u16;
            if surface == material_surface::CUTOUT {
                of_material |= caster_flags::CUTOUT;
            }
            if material & material_flags::CASTS == 0 {
                of_material |= caster_flags::HIDDEN;
            }
            // The batch's materials, as the shadow passes draw it (`passes/kinds/mesh.rs`, `caster_range`): each
            // submesh's row is `material + slot`, or none for a slot past `material_count`. The batch casts when one
            // does; what one of them does (it moves its casters, it was written) the batch does.
            let slots = u32::from(b_material_count.get(at).copied().unwrap_or(0)).max(1);
            let (mut casts, mut shadow_moves, mut edited) = (false, false, false);
            for sub in 0..sub_count.max(1) as usize {
                let slot = u32::from(material_slot.get(sub_first + sub).copied().unwrap_or(0));
                let row = material_row + slot;
                match material_bits.get(row as usize) {
                    Some(&bits) if material_row != 0 && slot < slots => {
                        casts |= bits & material_flags::CASTS != 0;
                        shadow_moves |= bits & material_flags::SHADOW_MOVES != 0;
                        edited |= material_marks.has(row);
                    }
                    // no material: an opaque one that casts
                    _ => casts = true,
                }
            }
            let always = batch_bits & batch_flags::FADE != 0
                || shadow_moves
                || mesh_bits
                    .get(mesh_row as usize)
                    .is_some_and(|bits| bits & mesh_flags::SKINNED != 0);
            // a clustered drawable's clusters draw its mesh levels, so a cascade pass that draws clusters leaves it
            // out; its impostor card is still an instance (batching's rule 1 for a view pass, the same here)
            let impostor = batch_bits & batch_flags::IMPOSTOR != 0;
            let rewritten = batch_marks.has(batch_row) || mesh_marks.has(mesh_row) || edited;
            // R58: the host's own shadow pass draws this batch's casters, so no cascade lists them and no cluster
            // of theirs casts
            let host_casts = batch_bits & batch_flags::HOST_CASTS != 0;

            for (j, &drawable) in inst_row[first as usize..(first + count) as usize]
                .iter()
                .enumerate()
            {
                let at = drawable as usize;
                let kept = owners.get(at).copied();
                let owner = kept.unwrap_or(owners::EMPTY);
                let clustered = if !impostor
                    && d_flags
                        .get(at)
                        .is_some_and(|&flags| flags & drawable_flags::CLUSTERED != 0)
                {
                    cascades::CLUSTERED
                } else {
                    0
                };
                let ever = always || owner.bits & owners::ALWAYS != 0;
                let moving = ever || tick < owner.quiet_from;
                let local_moving = ever || local_moving(&owner, tick, settings.settle_frames);
                // D8b4: what the clusters' shadow views draw of it and how (`clustered`'s notes), and whether a
                // kept layer holds it another way than this frame draws it
                let by_its_clusters = clustered != 0 && casts && !host_casts;
                if by_its_clusters {
                    let moves = Moves { cascades: moving, local: local_moving };
                    by_clusters.list(drawable, moves);
                }
                let recast = by_its_clusters != by_clusters.was(drawable);
                let bounds = d_bounds.get(at).copied().unwrap_or([0.0; 8]);
                if fill_boxes {
                    let s = slot as usize + j;
                    for (axis, column) in boxes.iter_mut().enumerate() {
                        column[s] = bounds[axis + axis / 3];
                    }
                    split[s] = u8::from(moving)
                        | if local_moving {
                            cascades::LOCAL_MOVING
                        } else {
                            0
                        }
                        | clustered;
                }
                if let Some(feed) = feed.as_deref_mut() {
                    // a caster none of whose materials casts is in no shadow list: gone, for the feed
                    if casts {
                        let instance = motion::Instance {
                            drawable,
                            batch: batch_row,
                            moving,
                            local_moving,
                            always: ever,
                            // moved to another place this frame and still at once: a settle time of 0
                            moved: owner.quiet_from == tick && owner.changed == tick,
                            moved_now: owner.moved_at == tick,
                            rewritten: rewritten || recast,
                            bounds: [
                                bounds[0], bounds[1], bounds[2], bounds[4], bounds[5], bounds[6],
                            ],
                        };
                        motion.instance(tick, &instance, feed);
                    }
                }
                if !rows_on {
                    continue;
                }
                if kept.is_none() {
                    // a row past the kept columns has nowhere to keep an id
                    left_out += sub_count;
                    continue;
                }
                let moved = owner.changed == tick
                    || (beyond_log
                        && d_mesh
                            .get(at)
                            .is_some_and(|&mesh| mesh_marks.has(index_of(mesh))));
                let mut flags = 0u16;
                if moving {
                    flags |= caster_flags::MOVING;
                }
                if owner.bits & owners::MIRRORED != 0 {
                    flags |= caster_flags::MIRRORED;
                }
                let (mut id, mut last) = (owner.head, NONE);
                // a drawable listed already this frame (the other copy of a crossfade: two instances, in the batches
                // of its two levels) goes on after the ids of its first copy, so no id names two rows of a frame
                while id != NONE {
                    let Some(kept) = ids.kept(id) else { break };
                    if kept.listed != tick {
                        break;
                    }
                    last = id;
                    id = kept.next;
                }
                for sub in 0..sub_count {
                    if row_count >= room {
                        left_out += sub_count - sub;
                        break;
                    }
                    let mut fresh = false;
                    if id == NONE {
                        let mut taken = ids.take(drawable);
                        if taken.is_none() && !swept {
                            swept = true;
                            take_back(ids, owners, present, tick, &source, inst_row);
                            taken = ids.take(drawable);
                        }
                        let Some(taken) = taken else {
                            left_out += sub_count - sub;
                            break;
                        };
                        id = taken;
                        fresh = true;
                        if last == NONE {
                            owners[at].head = id;
                        } else if let Some(before) = ids.kept(last) {
                            before.next = id;
                        }
                    }
                    let Some(kept) = ids.kept(id) else {
                        left_out += sub_count - sub;
                        break;
                    };
                    let slot_zero = material_slot.get(sub_first + sub as usize) == Some(&0);
                    let row_flags = flags | if slot_zero { of_material } else { 0 };
                    let touched = moved || fresh || kept.listed.wrapping_add(1) != tick;
                    if touched || rewritten || kept.batch != batch_row || kept.flags != row_flags {
                        kept.version = kept.version.wrapping_add(1);
                        kept.batch = batch_row;
                        kept.flags = row_flags;
                    }
                    kept.listed = tick;
                    let n = row_count as usize;
                    c_id[n] = id;
                    c_drawable[n] = drawable;
                    c_submesh[n] = sub as u16;
                    c_flags[n] = row_flags | if touched { caster_flags::MOVED } else { 0 };
                    c_instance[n] = first + j as u32;
                    c_bounds[n] = [
                        bounds[0], bounds[1], bounds[2], bounds[4], bounds[5], bounds[6],
                    ];
                    c_version[n] = kept.version;
                    c_batch[n] = batch_row;
                    if touched {
                        moved_rows[moved_count as usize] = row_count;
                        moved_count += 1;
                    }
                    row_count += 1;
                    last = id;
                    id = kept.next;
                }
            }
            slot += count;
        }
    }
    state.ids.end_frame();
    if let Some(feed) = feed {
        state.motion.end(tick, feed);
    }
    // SAFETY: as above.
    unsafe {
        state.batch_marks.clear(&small[0]);
        state.mesh_marks.clear(&small[1]);
        state.material_marks.clear(&small[2]);
    }

    // The core frame's shadow plan, from the feed made above (`run_with`): it writes pass rows (table 8) and cascade
    // views (table 9), so every slice of those is taken again after it, and the settings' counts with them.
    frame.stage_end(Stage::Casters, started);
    between(frame, &sources::Both(&state.sources, &*more));
    let started = frame.now_micros();
    let settings = frame.settings;
    let pass_count = u32::from(settings.pass_count).min(scene.rows(PASSES)) as usize;
    let cascade_count = u32::from(settings.cascade_count).min(scene.rows(CASCADE_VIEWS)) as usize;
    // K49: the local rows the clusters draw into, flagged before the rows' lists are built from the flags (the plan
    // flags its cascades' itself), and the slices the rows are read by from here on taken after
    if crate::clusters::can_draw(frame) {
        // SAFETY: as above; the flags' column is no slice's but this one's.
        let (kinds, views, layers, flags) = unsafe {
            (
                &passes.column(Pass::kind)[..pass_count],
                &passes.column(Pass::view)[..pass_count],
                &passes.column(Pass::target_layer)[..pass_count],
                &mut passes.column_mut(Pass::flags)[..pass_count],
            )
        };
        crate::clusters::shadow::flag_local_rows(kinds, views, layers, cascade_count as u32, flags);
    }
    // SAFETY: as above.
    let (p_kind, p_which, p_flags, p_view) = unsafe {
        (
            &passes.column(Pass::kind)[..pass_count],
            &passes.column(Pass::which)[..pass_count],
            &passes.column(Pass::flags)[..pass_count],
            &passes.column(Pass::view)[..pass_count],
        )
    };
    let any_cascade = p_kind.iter().any(|kind| SHADOW_VIEWS.contains(kind));
    // the rows written since batching have no span of batching's: empty until the cascades' below
    let spans_before = span_count;
    let span_count = pass_count.min(state.spans.len());
    for span in state.spans[spans_before.min(span_count)..span_count].iter_mut() {
        *span = PassSpan::default();
    }

    // 5. The cascade passes: their ranges and instances after batching's.
    let built = if any_cascade {
        // SAFETY: as above.
        let (plane_count, planes, caster_size, batch_bits) = unsafe {
            (
                &cascade_views.column(CascadeView::plane_count)[..cascade_count],
                &cascade_views.column(CascadeView::planes)[..cascade_count],
                &cascade_views.column(CascadeView::caster_size)[..cascade_count],
                batches.column(Batch::flags),
            )
        };
        let static_blocks = scene.static_blocks();
        // SAFETY: as above; read only (task D24: an HLOD proxy's caster texel).
        let (view_projection, map_size, drawable_block, block_texel) = unsafe {
            (
                &cascade_views.column(CascadeView::view_projection)[..cascade_count],
                &cascade_views.column(CascadeView::map_size)[..cascade_count],
                drawables.column(Drawable::block),
                static_blocks.column(StaticBlock::caster_texel),
            )
        };
        // SAFETY: as above; read only.
        let (p_layer, v_light, v_layer, v_split) = unsafe {
            (
                &passes.column(Pass::target_layer)[..pass_count],
                &cascade_views.column(CascadeView::light)[..cascade_count],
                &cascade_views.column(CascadeView::layer)[..cascade_count],
                &cascade_views.column(CascadeView::split)[..cascade_count],
            )
        };
        let plan = &mut frame.shadow_plan;
        // a list cut short (the module's notes): the layer its pass draws on a clear is not kept as whole
        let mut cut = |pass: usize| {
            if p_which[pass] == pass_which::MOVING {
                // drawn again over the kept layer every frame it has movers: nothing kept counts on it
                return;
            }
            let layer = u32::from(p_layer[pass]);
            let light = v_light.get(usize::from(p_view[pass])).copied();
            match (p_kind[pass], light) {
                (PASS_CASCADE, _) => plan.forget_layers(1u32.checked_shl(layer).unwrap_or(0)),
                (PASS_LOCAL_SPOT, Some(light)) => plan.forget_local(light, 0),
                (PASS_LOCAL_POINT, Some(light)) => plan.forget_local(light, (layer % 6) as u8),
                _ => {}
            }
        };
        let at = base_ranges as usize;
        let mut tables = cascades::Tables {
            kind: p_kind,
            which: p_which,
            flags: p_flags,
            view: p_view,
            plane_count,
            planes,
            caster_size,
            view_projection,
            map_size,
            layer: v_layer,
            plain_first: render_plan::shadows::cascade_layers(&settings),
            split: v_split,
            drawable_block,
            block_texel,
            batch_flags: batch_bits,
            range_pass: &mut r_pass[at..],
            range_flags: &mut r_flags[at..],
            range_batch: r_batch,
            range_first: r_first,
            range_count: r_count,
            world: Stream {
                from: world_in,
                to: world_out,
            },
            prev: Stream {
                from: prev_in,
                to: prev_out,
            },
            fade: Stream {
                from: fade_in,
                to: fade_out,
            },
            st: Stream {
                from: st_in,
                to: st_out,
            },
            row: Stream {
                from: inst_row,
                to: row_out,
            },
        };
        cascades::build(
            &SHADOW_VIEWS,
            &mut tables,
            source,
            (base_ranges, base_entries),
            if casters_pass.is_some() { slot } else { 0 },
            &mut state.cull,
            &state.split,
            &mut state.picks,
            &mut state.spans[..span_count],
            &mut cut,
        )
    } else {
        cascades::Built::default()
    };
    // said once each (the module's notes): instances the passes' lists lost, shadowed lights the plan had no rows for
    let unplanned = frame.shadow_plan.left_out();
    let results = &mut frame.results;
    results.push_short(short::SHADOW_INSTANCES, built.instances_left_out);
    results.push_short(short::SHADOW_LIGHTS, unplanned);
    results.push_short(short::CASTER_ROWS, left_out);

    // 6. The local lights' face lists, over the boxes and bits the row loop left.
    let local = if local_active {
        local::build(
            &mut state.local,
            &lights,
            source,
            slot,
            &mut state.cull,
            &state.split,
            &mut state.picks,
        )
    } else {
        LocalOut::default()
    };

    // 7. What the later stages and the host read.
    let out = CastersOut {
        ranges: base_ranges + built.ranges,
        instances: base_entries + built.instances,
        casters: row_count,
        moved: moved_count,
        casters_pass: casters_pass.map_or(NO_PASS, |pass| pass as u32),
        cascade_passes: built.passes,
        local_passes: built.local_passes,
        casters_left_out: left_out,
        ranges_left_out: built.ranges_left_out,
        instances_left_out: built.instances_left_out,
        truncated: batch.truncated
            || left_out != 0
            || built.ranges_left_out != 0
            || built.instances_left_out != 0
            || local.truncated(),
        local,
        spans: state.spans.as_ptr(),
        passes: span_count as u32,
        clustered: state.clustered.words().as_ptr(),
        clustered_words: state.clustered.words().len() as u32,
    };
    frame.summary.range_count = out.ranges;
    frame.summary.instance_count = out.instances;
    frame.summary.caster_count = out.casters;
    frame.summary.moved_count = out.moved;
    frame.casters = out;
    frame.stage_end(Stage::Casters, started);
}
