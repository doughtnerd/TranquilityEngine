//! LOD selection (task B4; `api-and-models.md` section 11's table, `architecture.md` section 3.1): each view's level
//! for each drawable, the hysteresis that keeps a level from flickering at a boundary, and the crossfades between two
//! levels. TypeScript decides all of it today (`visibility/select.ts`, `selectLevels` and `followLevels`) and writes
//! the result into the view inputs (table 6); this stage computes the same, and its test is that it equals vectors
//! written from that TypeScript (`native/render/testdata/lod/`, `tests/lod_vectors.rs`).
//!
//! # When it selects
//!
//! **Only when the host turns it on** ([`set_selecting`]). Layout revision 6 has no frame flag, no group table and no
//! view fields for LOD, so until revision 7 declares them the host's inputs come through the functions below (the
//! bodies of the exports the coordinator adds) and the default is the proof's: [`run`] publishes
//! [`LodOut::default`], whose source is [`LevelSource::Host`], and the batch stage reads the view inputs as before.
//! While it is off the stage reserves nothing either. Turned on, the next `frame_begin` reserves its columns and from
//! that frame [`run`] publishes [`LevelSource::Core`] and fills every column of [`LodOut`].
//!
//! # Inputs (what revision 7 is to declare)
//!
//! - **Groups** ([`set_group`], [`forget_group`]): a row a group (row 0 is "no group"), as the visibility service's
//!   selection input holds it: the world sphere, the size `h` is taken of, up to [`MAX_LEVELS`] heights, the forced
//!   level and the crossfade's duration. A drawable names its group in the drawable table's `lod_group` (0: none). A
//!   drawable with no group is the TypeScript's group of one: level 0, never culled, no fade.
//! - **Views** ([`set_view`]), by view row: the position, the projection (vertical field of view or orthographic half
//!   height), whether it is persistent (keeps hysteresis and fades), its level offset, the view it follows
//!   (`levelsFrom: "parent"`) and the scene view's level preview. The key (`key_hash`) and the casters flag are the
//!   view table's.
//! - **The tier** ([`set_tier`]): `lodBias`, `lodFirstLevel`, `shadowDistance`, `lodCrossfade`.
//! - **The clock** is `FrameSettings.fade_time` (layout revision 14), in seconds: a fade advances by its change since
//!   the view was last selected, as `selectLevels` advances by its `time` argument. For the core to equal the
//!   TypeScript the host writes there a clock that runs as the one the visibility service gives the selection
//!   (`VisibilityService.clock`: real time, and a 60th of a second for a frame drawn of a World that did not step).
//!   It is not `FrameSettings.time`, the game's clock, which stands still while a game is paused and runs at the
//!   game's time scale: until revision 14 the stage read that one, and a fade in a paused World never ended (the
//!   review's K68). Only this stage reads `fade_time`; `time` stays the shaders' and the details' wind's. No wall
//!   clock is read.
//!
//! # Units and numbers
//!
//! A height is a share of the view's height, `size · lodBias / (2 · d · tan(fovY / 2))` (orthographic:
//! `size · lodBias / (2 · orthoHalfHeight)`), compared unsquared with the group's heights. Positions, the field of
//! view, the orthographic half height, the bias and the shadow distance are doubles, as the TypeScript has them; the
//! sphere, size, heights and duration are 32-bit, as its `Float32Array`s hold them. The arithmetic is the
//! TypeScript's, operation for operation ([`select`]), so levels, flags and fade values are the same bits.
//!
//! # State across frames
//!
//! A **slot** a view key (`key_hash`), at most twice the views reserved (and [`MAX_VIEWS`]): per group the hysteresis
//! level and the fade (shown level, outgoing level, progress), per drawable row the level drawn last frame (for
//! [`LodOut::changed`]), and the time it was last selected. A key not selected for more than
//! [`VIEW_EXPIRY_FRAMES`] frames is forgotten when it comes back, as the visibility service forgets a view after
//! `VIEW_EXPIRY_GATHERS` gathers; a new key takes a free slot, or the one least recently selected. A drawable row
//! whose generation changed since the last plan is new to every view.
//!
//! # What it writes
//!
//! [`LodOut`] only. The drawable table's `level`, `fade_in` and `fade_out` columns are left as they are (zero): a level
//! a view is in [`LodOut`], and nothing reads the table's. *(Seam T3 left this to B4.)* Levels are computed for every
//! live row in every view, whether the cull keeps it or not, as the TypeScript does (an off-screen group still casts
//! and still advances its fade).
//!
//! **Why the output is per view and per drawable row, and not in the drawable table.** The drawable table's `level`,
//! `fade_in` and `fade_out` columns (core-written, `loop(lod)`) hold one value a drawable, so they cannot carry a
//! level for each of up to [`MAX_VIEWS`] views; the view inputs carry one a view but are indexed by `vis_slot`, the
//! host's visibility service slot. So the stage's own scratch holds a block a view, indexed by drawable row (no
//! indirection in the batch loop, which walks rows; a `LODGroup`'s level is chosen once and written to each of its
//! rows). *(Shape chosen by seam T3; the design fixes none.)*
//!
//! # Memory
//!
//! [`reserve`] grows every column; [`run`] allocates nothing. Groups are reserved for `Capacities.lod_groups` rows
//! (layout revision 7; row 0 included, as the group table's).

use alloc::vec::Vec;

use render_abi::tables::{hidden, view_flags};
use render_abi::{drawable_flags, Capacities, Drawable, LodGroup as GroupTable, Status, View};

use crate::published::{bit, words_for, Published};
use crate::FrameContext;

pub use crate::cull::MAX_VIEWS;

mod f2;
mod select;

use select::{Groups, Memory, Out, Source, CULLED, NONE};

/// A level that is not drawn: "culled by LOD" in [`LodOut::levels`] and [`LodOut::caster_levels`], "no outgoing
/// level" in [`LodOut::fade_levels`]. The view inputs' value for the same.
pub const NO_LEVEL: u8 = 255;

/// The most levels a group has (`MAX_LOD_LEVELS`).
pub const MAX_LEVELS: usize = 8;

/// Frames a view key may go unselected before its state is forgotten (`VIEW_EXPIRY_GATHERS`).
pub const VIEW_EXPIRY_FRAMES: u32 = 120;

/// In [`LodView::parent`]: the view selects for itself.
pub const NO_PARENT: u8 = 255;

/// The view table's id.
const VIEWS: u32 = 7;

/// In a slot's last levels: the row was not drawn last frame (new to the view). Above every level byte.
const NEW: u16 = 0x100;

/// Whose levels the batch stage reads this frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LevelSource {
    /// The host's, in the view inputs (table 6: `levels`, `fade_levels`, `caster_levels`, `fade`, by `vis_slot`), as
    /// in the proof. Every column of [`LodOut`] is empty. What [`run`] publishes unless the host turned selection on.
    #[default]
    Host,
    /// The core's, in [`LodOut`]'s columns.
    Core,
}

/// One group's selection input (`SelectionGroups` in `visibility/select.ts`, a row of it).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LodGroup {
    /// World bounding sphere, origin-relative: x, y, z, radius.
    pub sphere: [f32; 4],
    /// World size, the measure the height is taken of.
    pub size: f32,
    /// The transition heights, one a level, descending; entries from `count` on are not read.
    pub heights: [f32; MAX_LEVELS],
    /// Levels: 1 to [`MAX_LEVELS`] (other values are clamped).
    pub count: u8,
    /// -1 chooses; `n >= 0` always draws level `n` (at most 254).
    pub force_level: i16,
    /// Seconds a level change crossfades over; 0 snaps.
    pub fade_duration: f32,
}

/// One view's LOD input (the fields of `VisibilityView` the selection reads besides the view table's).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LodView {
    /// Camera position, origin-relative.
    pub position: [f64; 3],
    /// Vertical field of view, radians (perspective).
    pub fov_y: f64,
    /// Half the view's height in world units (orthographic).
    pub ortho_half_height: f64,
    pub orthographic: bool,
    /// Keeps hysteresis and fades (cameras, the scene view); a probe face or a thumbnail does not.
    pub persistent: bool,
    /// Levels coarser than the height chooses (a planar reflection's mirrored view: 1).
    pub level_offset: u8,
    /// The view row this one takes its levels from this frame (`levelsFrom: "parent"`), or [`NO_PARENT`]. Only a row
    /// before this one: a later row (or this one) selects for itself.
    pub parent: u8,
    /// The scene view's previewed group row (0: none) and the level it draws (-1: culled).
    pub preview_group: u32,
    pub preview_level: i16,
}

impl Default for LodView {
    fn default() -> Self {
        LodView {
            position: [0.0; 3],
            fov_y: core::f64::consts::FRAC_PI_3,
            ortho_half_height: 1.0,
            orthographic: false,
            persistent: true,
            level_offset: 0,
            parent: NO_PARENT,
            preview_group: 0,
            preview_level: 0,
        }
    }
}

/// The quality tier's fields the selection reads.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LodTier {
    pub lod_bias: f64,
    pub first_level: u8,
    /// How far LOD-culled groups keep casting at their coarsest level, world units.
    pub shadow_distance: f64,
    /// Level changes may crossfade.
    pub crossfade: bool,
}

impl Default for LodTier {
    fn default() -> Self {
        LodTier {
            lod_bias: 1.0,
            first_level: 0,
            shadow_distance: 0.0,
            crossfade: false,
        }
    }
}

/// A view key's state across frames (the columns are the state's, a block a slot).
#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    key: u32,
    used: bool,
    /// The frame it was last selected in.
    frame: u32,
    /// The clock it was last selected at as a persistent view; NaN before.
    time: f64,
}

/// The stage's state: the host's inputs, the state across frames, the frame's scratch and what it publishes.
#[derive(Debug, Default)]
pub struct LodState {
    /// The host turned selection on.
    selecting: bool,
    /// A `frame_begin` reserved the columns since selection was turned on: [`run`] may select.
    ready: bool,
    tier: LodTier,
    views_in: [LodView; MAX_VIEWS as usize],

    /// Group rows reserved; drawable rows reserved; views with a block; slots.
    group_rows: u32,
    row_cap: u32,
    view_cap: u32,
    slots: u32,
    /// One past the highest group row written.
    groups: u32,

    // The groups' inputs, by group row.
    sphere: Vec<[f32; 4]>,
    size: Vec<f32>,
    heights: Vec<[f32; MAX_LEVELS]>,
    count: Vec<u8>,
    force: Vec<i16>,
    duration: Vec<f32>,

    // State across frames: a block a slot.
    slot: [Slot; MAX_VIEWS as usize],
    prev: Vec<u8>,
    shown: Vec<u8>,
    from: Vec<u8>,
    t: Vec<f32>,
    last: Vec<u16>,
    /// Each drawable row's generation at the last plan.
    row_gen: Vec<u16>,

    // The frame's scratch: each view's slot, and its result by group row (a block a view).
    view_slot: [u8; MAX_VIEWS as usize],
    g_level: Vec<u8>,
    g_from: Vec<u8>,
    g_fade: Vec<f32>,
    g_caster: Vec<u8>,

    // Published.
    levels: Vec<u8>,
    fade_levels: Vec<u8>,
    fade: Vec<f32>,
    caster_levels: Vec<u8>,
    fading: Vec<u32>,
    changed: Vec<u32>,
}

/// What [`run`] publishes for the batch and caster stages. Valid until the next `frame_begin`.
///
/// **Shape.** Every level column is `views × rows` entries, view-major: view `v`'s block is entries
/// `v * rows .. (v + 1) * rows`, and entry `row` of it is drawable row `row` (table 1; row 0 is the null handle's and
/// reads [`NO_LEVEL`]). Every bit set is `views × words` `u32` words, view-major: bit `row % 32` of word
/// `v * words + row / 32`. A view is a row of the view table (table 7) in this frame's order, `0..views`; a row at or
/// past `rows` holds no drawable this frame.
///
/// **A level** is an index into the drawable's `level_batch` (a view pass) or `caster_batch` (a casters pass):
/// 0 the full mesh, up to 7, an impostor one past the mesh's last; [`NO_LEVEL`] not drawn. A level past the row's
/// eight reads its last, as the batch stage's rules say for the view inputs.
///
/// **A row that is not live** reads [`NO_LEVEL`] in every level column, 0 in `fade`, and no bit.
#[derive(Clone, Copy, Debug, Default)]
pub struct LodOut {
    /// Whose levels these are. [`LevelSource::Host`] unless the host turned selection on: every column below is
    /// then empty and `views`, `rows` and `words` are 0.
    pub source: LevelSource,
    /// Views with a block, at most [`MAX_VIEWS`] (the cull's `vis_mask` has a bit a view) and the frame's
    /// `view_count`.
    pub views: u32,
    /// Entries a view takes in each level column: the drawable rows the cull covered (`CullOut::rows`).
    pub rows: u32,
    /// `u32` words a view takes in each bit set: `rows.div_ceil(32)`.
    pub words: u32,
    /// The level each view draws each drawable at, after the hysteresis; [`NO_LEVEL`]: culled by LOD (too small on
    /// screen, or past the group's last level).
    pub levels: Published<u8>,
    /// The outgoing level while a crossfade runs; [`NO_LEVEL`]: no crossfade, or one from a culled level.
    pub fade_levels: Published<u8>,
    /// The crossfade's progress, with the view inputs' `fade` meaning and sign (what `MeshBatches` reads); 0: none.
    /// Unitless.
    pub fade: Published<f32>,
    /// The level each view's casters pass draws each drawable at; [`NO_LEVEL`]: does not cast. Only for a view with
    /// the `casters` flag; [`NO_LEVEL`] in every other view's block.
    pub caster_levels: Published<u8>,
    /// Bit set a view: the drawable fades in that view this frame (`fade != 0` and the two levels differ). The
    /// batch stage skips a whole word of drawables that do not fade with one test.
    pub fading: Published<u32>,
    /// Bit set a view, **the hysteresis result**: the level after the hysteresis differs from the one the same view
    /// (by `key_hash`) drew the drawable at in the frame before; a crossfade starts there, or the level switches at
    /// once for a drawable without `fade`. A drawable new to the view counts as changed.
    pub changed: Published<u32>,
    /// Drawable rows culled by LOD, summed over the views (`lodVisibilityCounts` reads it).
    pub lod_culled: u32,
    /// Drawable rows that fade, summed over the views.
    pub fades: u32,
}

impl LodOut {
    /// View `view`'s block of `column` (one of the level columns): `rows` entries, or none for a view without one.
    ///
    /// # Safety
    ///
    /// As [`Published::get`]: between the `plan` that published it and the next `frame_begin`.
    pub unsafe fn view_block<'a, T>(&self, column: &'a Published<T>, view: u32) -> &'a [T] {
        // SAFETY: the caller's.
        block(unsafe { column.get() }, view, self.rows)
    }

    /// Whether drawable row `row` fades in view `view`; false past the bit set.
    ///
    /// # Safety
    ///
    /// As [`Published::get`].
    pub unsafe fn fades_in(&self, view: u32, row: u32) -> bool {
        // SAFETY: the caller's.
        bit(block(unsafe { self.fading.get() }, view, self.words), row)
    }

    /// Whether the level of drawable row `row` changed in view `view` this frame; false past the bit set.
    ///
    /// # Safety
    ///
    /// As [`Published::get`].
    pub unsafe fn changed_in(&self, view: u32, row: u32) -> bool {
        // SAFETY: the caller's.
        bit(block(unsafe { self.changed.get() }, view, self.words), row)
    }
}

/// Block `view` of `stride` entries of `values`; empty past its end.
fn block<T>(values: &[T], view: u32, stride: u32) -> &[T] {
    let start = view as usize * stride as usize;
    values.get(start..start + stride as usize).unwrap_or(&[])
}

// --- The host's inputs (the bodies of the exports revision 7 needs) ---------------------------------------------

/// Turns the core's selection on or off (the switch revision 7 makes a frame flag). Off, [`run`] publishes the
/// host's levels; on, its own. The state across frames is kept either way.
///
/// While it is off the stage reserves nothing, so a core that does not select uses no more memory than the proof's;
/// turned on, it selects from the next `frame_begin` (which reserves its columns) on. A group or a view written
/// before that `frame_begin` past what was reserved is refused.
pub fn set_selecting(state: &mut LodState, on: bool) {
    state.selecting = on;
    if !on {
        state.ready = false;
    }
}

/// The quality tier's LOD fields, from the next plan.
pub fn set_tier(state: &mut LodState, tier: LodTier) {
    state.tier = tier;
}

/// View row `view`'s LOD input, from the next plan. [`Status::BadArgument`] past [`MAX_VIEWS`].
pub fn set_view(state: &mut LodState, view: u32, input: LodView) -> Status {
    match state.views_in.get_mut(view as usize) {
        Some(at) => {
            *at = input;
            Status::Ok
        }
        None => Status::BadArgument,
    }
}

/// Group row `row`'s input, from the next plan. [`Status::BadArgument`] for row 0 (no group) and past the rows
/// reserved. Writing a row does not forget its state: [`forget_group`] does, when another group takes the row.
pub fn set_group(state: &mut LodState, row: u32, group: &LodGroup) -> Status {
    if row == 0 || row >= state.group_rows {
        return Status::BadArgument;
    }
    let at = row as usize;
    state.sphere[at] = group.sphere;
    state.size[at] = group.size;
    state.heights[at] = group.heights;
    state.count[at] = group.count;
    state.force[at] = group.force_level;
    state.duration[at] = group.fade_duration;
    state.groups = state.groups.max(row + 1);
    Status::Ok
}

/// Forgets group row `row`'s hysteresis and fade in every view (`SelectionState.forget`): another group takes the
/// row. Nothing past the rows reserved.
pub fn forget_group(state: &mut LodState, row: u32) {
    let (stride, at) = (state.group_rows as usize, row as usize);
    if at >= stride {
        return;
    }
    for s in 0..state.slots as usize {
        let i = s * stride + at;
        state.prev[i] = NONE;
        state.shown[i] = NONE;
        state.from[i] = NONE;
        state.t[i] = 0.0;
    }
}

/// Forgets every view's hysteresis, crossfades and levels drawn: the group rows and the view keys name other groups and
/// cameras from this frame on (a page made again, `SceneOut::new_page`). The next [`run`] starts each view as one never
/// seen: every group at the level its height gives, with no fade.
pub fn forget(state: &mut LodState) {
    // a slot is cleared as a view takes it (`reset_slot`)
    for slot in &mut state.slot {
        slot.used = false;
    }
}

// --- Memory -----------------------------------------------------------------------------------------------------

/// `values` (`old_blocks` blocks of `old_stride` entries) as `blocks` blocks of `stride`, each keeping what its old
/// block held and filled with `fill` past it: a new column, or `None` when the shape is the same. `values` is not
/// touched, so a refusal leaves the state as it was.
fn reshaped<T: Copy>(
    values: &[T],
    (old_blocks, old_stride): (usize, usize),
    (blocks, stride): (usize, usize),
    fill: T,
) -> Result<Option<Vec<T>>, Status> {
    if (old_blocks, old_stride) == (blocks, stride) && values.len() == blocks * stride {
        return Ok(None);
    }
    let mut grown = Vec::new();
    if grown.try_reserve_exact(blocks * stride).is_err() {
        return Err(Status::MemoryRefused);
    }
    grown.resize(blocks * stride, fill);
    let keep = old_stride.min(stride);
    for b in 0..old_blocks.min(blocks) {
        if let Some(old) = values.get(b * old_stride..b * old_stride + keep) {
            grown[b * stride..b * stride + keep].copy_from_slice(old);
        }
    }
    Ok(Some(grown))
}

/// Grows `values` to `len` entries, the new ones `fill`; what it held stays where it was.
fn grow<T: Copy>(values: &mut Vec<T>, len: usize, fill: T) -> Result<(), Status> {
    if values.len() < len {
        if values.try_reserve_exact(len - values.len()).is_err() {
            return Err(Status::MemoryRefused);
        }
        values.resize(len, fill);
    }
    Ok(())
}

/// Grows the stage's columns to `capacities`: the groups' inputs and a block a view of each group result for
/// `lod_groups` group rows, a block a slot of the state across frames, and a block a view of `drawables` entries for
/// each level column and `drawables.div_ceil(32)` words for each bit set. Keeps every input and every slot's state.
/// The only place the stage allocates. On a refusal the state keeps its shape (a column that only grew keeps what it
/// grew, which the shape does not use) and the next reserve that fits makes the new one.
///
/// Nothing while selection is off.
pub fn reserve(state: &mut LodState, capacities: &Capacities) -> Status {
    if !state.selecting {
        return Status::Ok;
    }
    match try_reserve(state, capacities) {
        Ok(()) => {
            state.ready = true;
            Status::Ok
        }
        Err(status) => status,
    }
}

fn try_reserve(state: &mut LodState, capacities: &Capacities) -> Result<(), Status> {
    let groups = capacities.lod_groups.max(state.group_rows);
    let rows = capacities.drawables.max(state.row_cap);
    let words = words_for(rows) as usize;
    let views = capacities.views.min(MAX_VIEWS).max(state.view_cap);
    let slots = (views * 2).min(MAX_VIEWS).max(state.slots);
    let old_g = (state.slots as usize, state.group_rows as usize);
    let old_r = (state.slots as usize, state.row_cap as usize);
    let (g, r, v, s) = (
        groups as usize,
        rows as usize,
        views as usize,
        slots as usize,
    );

    // The state across frames changes its stride: every new column is made before any replaces its old one.
    let prev = reshaped(&state.prev, old_g, (s, g), NONE)?;
    let shown = reshaped(&state.shown, old_g, (s, g), NONE)?;
    let from = reshaped(&state.from, old_g, (s, g), NONE)?;
    let t = reshaped(&state.t, old_g, (s, g), 0.0)?;
    let last = reshaped(&state.last, old_r, (s, r), NEW)?;
    // The rest only grows: inputs by row, and a frame's scratch.
    grow(&mut state.sphere, g, [0.0; 4])?;
    grow(&mut state.size, g, 0.0)?;
    grow(&mut state.heights, g, [0.0; MAX_LEVELS])?;
    grow(&mut state.count, g, 1)?;
    grow(&mut state.force, g, -1)?;
    grow(&mut state.duration, g, 0.0)?;
    grow(&mut state.row_gen, r, 0)?;
    grow(&mut state.g_level, v * g, CULLED)?;
    grow(&mut state.g_from, v * g, CULLED)?;
    grow(&mut state.g_fade, v * g, 0.0)?;
    grow(&mut state.g_caster, v * g, CULLED)?;
    grow(&mut state.levels, v * r, NO_LEVEL)?;
    grow(&mut state.fade_levels, v * r, NO_LEVEL)?;
    grow(&mut state.fade, v * r, 0.0)?;
    grow(&mut state.caster_levels, v * r, NO_LEVEL)?;
    grow(&mut state.fading, v * words, 0)?;
    grow(&mut state.changed, v * words, 0)?;

    fn replace<T>(old: &mut Vec<T>, new: Option<Vec<T>>) {
        if let Some(new) = new {
            *old = new;
        }
    }
    replace(&mut state.prev, prev);
    replace(&mut state.shown, shown);
    replace(&mut state.from, from);
    replace(&mut state.t, t);
    replace(&mut state.last, last);
    state.group_rows = groups;
    state.row_cap = rows;
    state.view_cap = views;
    state.slots = slots;
    Ok(())
}

// --- The frame ---------------------------------------------------------------------------------------------------

/// Resets slot `s` for key `key`: no hysteresis, no fade, no level drawn, never selected.
fn reset_slot(state: &mut LodState, s: usize, key: u32, frame: u32) {
    let g = state.group_rows as usize;
    let r = state.row_cap as usize;
    state.prev[s * g..(s + 1) * g].fill(NONE);
    state.shown[s * g..(s + 1) * g].fill(NONE);
    state.from[s * g..(s + 1) * g].fill(NONE);
    state.t[s * g..(s + 1) * g].fill(0.0);
    state.last[s * r..(s + 1) * r].fill(NEW);
    state.slot[s] = Slot {
        key,
        used: true,
        frame,
        time: f64::NAN,
    };
}

/// The slot of each of the frame's views: the key's own unless it expired, else a free one, else the one least
/// recently selected that no view of this frame holds.
fn assign_slots(state: &mut LodState, keys: &[u32], frame: u32) {
    let slots = state.slots as usize;
    let mut taken = 0u64;
    for (v, &key) in keys.iter().enumerate() {
        let own = (0..slots).find(|&s| state.slot[s].used && state.slot[s].key == key);
        let s = match own {
            Some(s) if frame.wrapping_sub(state.slot[s].frame) <= VIEW_EXPIRY_FRAMES => s,
            Some(s) => {
                reset_slot(state, s, key, frame);
                s
            }
            None => {
                let free = (0..slots).find(|&s| !state.slot[s].used);
                let s = free.unwrap_or_else(|| {
                    (0..slots)
                        .filter(|&s| taken & (1 << s) == 0)
                        .max_by_key(|&s| frame.wrapping_sub(state.slot[s].frame))
                        .unwrap_or(0)
                });
                reset_slot(state, s, key, frame);
                s
            }
        };
        state.slot[s].frame = frame;
        taken |= 1 << s;
        state.view_slot[v] = s as u8;
    }
}

/// One frame's levels: unless the host turned selection on (and a `frame_begin` has reserved since),
/// [`LodOut::default`] (the host's levels, as in the proof); on, every view's levels, fades and caster levels for every drawable row the cull covered. Allocates
/// nothing.
// The loops index several parallel columns by the same row or view.
#[allow(clippy::needless_range_loop)]
pub fn run(state: &mut LodState, frame: &mut FrameContext) {
    if !state.selecting || !state.ready {
        frame.lod = LodOut::default();
        return;
    }
    let scene = frame.scene;
    let settings = frame.settings;
    let rows = frame.cull.rows.min(state.row_cap);
    let words = words_for(rows);
    let views = u32::from(settings.view_count)
        .min(MAX_VIEWS)
        .min(scene.rows(VIEWS))
        .min(state.view_cap)
        .min(state.slots);
    let view_table = scene.views();
    let drawables = scene.drawables();
    // SAFETY (each slice): made between the scene's `run` and the next `frame_begin`; the columns are the host's
    // (`flags`, `lod_group`, the views'), or the scene's (`gen`), and nothing writes them inside `plan`.
    let (keys, view_bits) = unsafe {
        (
            view_table.column(View::key_hash),
            view_table.column(View::flags),
        )
    };
    let (flags, lod_group, gens) = unsafe {
        (
            drawables.column(Drawable::flags),
            drawables.column(Drawable::lod_group),
            drawables.column(Drawable::gen),
        )
    };
    let mut frame_keys = [0u32; MAX_VIEWS as usize];
    frame_keys[..views as usize].copy_from_slice(&keys[..views as usize]);
    assign_slots(state, &frame_keys[..views as usize], settings.frame);

    // A row a new drawable took since the last plan is new to every view, including those not drawn this frame.
    let (r_cap, slots) = (state.row_cap as usize, state.slots as usize);
    for row in 1..rows as usize {
        if gens[row] != state.row_gen[row] {
            state.row_gen[row] = gens[row];
            for s in 0..slots {
                state.last[s * r_cap + row] = NEW;
            }
        }
    }

    // Each view's result by group row.
    let g_rows = state.group_rows as usize;
    let group_count = (state.groups as usize).min(g_rows);
    let tier = state.tier;
    // the fades' own clock, not the game's (`settings.time`): the module notes, "The clock"
    let time = settings.fade_time;
    for v in 0..views as usize {
        let view = state.views_in[v];
        let s = state.view_slot[v] as usize;
        let groups = Groups {
            sphere: &state.sphere,
            size: &state.size,
            heights: &state.heights,
            count: &state.count,
            force: &state.force,
            duration: &state.duration,
            rows: group_count,
        };
        let (before_l, here_l) = state.g_level.split_at_mut(v * g_rows);
        let (before_f, here_f) = state.g_from.split_at_mut(v * g_rows);
        let (before_d, here_d) = state.g_fade.split_at_mut(v * g_rows);
        let (before_c, here_c) = state.g_caster.split_at_mut(v * g_rows);
        let mut out = Out {
            level: &mut here_l[..g_rows],
            from: &mut here_f[..g_rows],
            fade: &mut here_d[..g_rows],
            caster: &mut here_c[..g_rows],
        };
        let parent = usize::from(view.parent);
        if parent < v {
            let source = Source {
                level: &before_l[parent * g_rows..(parent + 1) * g_rows],
                from: &before_f[parent * g_rows..(parent + 1) * g_rows],
                fade: &before_d[parent * g_rows..(parent + 1) * g_rows],
                caster: &before_c[parent * g_rows..(parent + 1) * g_rows],
            };
            select::follow(&view, &groups, &source, &mut out);
            continue;
        }
        let memory = if view.persistent {
            let slot = &mut state.slot[s];
            let dt = if slot.time.is_nan() {
                0.0
            } else {
                let dt = time - slot.time;
                if dt > 0.0 {
                    dt
                } else {
                    0.0
                }
            };
            slot.time = time;
            Some(Memory {
                prev: &mut state.prev[s * g_rows..(s + 1) * g_rows],
                shown: &mut state.shown[s * g_rows..(s + 1) * g_rows],
                from: &mut state.from[s * g_rows..(s + 1) * g_rows],
                t: &mut state.t[s * g_rows..(s + 1) * g_rows],
                dt,
            })
        } else {
            None
        };
        select::select(
            &view,
            &tier,
            &groups,
            memory,
            (view.preview_group, view.preview_level),
            &mut out,
        );
    }

    answer_groups(state, &scene, &view_bits[..views as usize], group_count);

    // Each view's block of each column, by drawable row.
    let (r, w) = (rows as usize, words as usize);
    let (mut lod_culled, mut fades) = (0u32, 0u32);
    for v in 0..views as usize {
        let s = state.view_slot[v] as usize;
        let casters = view_bits[v] & view_flags::CASTERS != 0;
        let gl = &state.g_level[v * g_rows..(v + 1) * g_rows];
        let gf = &state.g_from[v * g_rows..(v + 1) * g_rows];
        let gd = &state.g_fade[v * g_rows..(v + 1) * g_rows];
        let gc = &state.g_caster[v * g_rows..(v + 1) * g_rows];
        let levels = &mut state.levels[v * r..(v + 1) * r];
        let fade_levels = &mut state.fade_levels[v * r..(v + 1) * r];
        let fade = &mut state.fade[v * r..(v + 1) * r];
        let caster_levels = &mut state.caster_levels[v * r..(v + 1) * r];
        let fading = &mut state.fading[v * w..(v + 1) * w];
        let changed = &mut state.changed[v * w..(v + 1) * w];
        let last = &mut state.last[s * r_cap..s * r_cap + r];
        fading.fill(0);
        changed.fill(0);
        for row in 0..r {
            let bits = flags[row];
            if row == 0 || bits & drawable_flags::LIVE == 0 {
                levels[row] = NO_LEVEL;
                fade_levels[row] = NO_LEVEL;
                fade[row] = 0.0;
                caster_levels[row] = NO_LEVEL;
                last[row] = NEW;
                continue;
            }
            let casts = casters && bits & drawable_flags::CAST_SHADOW != 0;
            let group = lod_group[row] as usize;
            let (level, from, value, cast) = if group != 0 && group < group_count {
                (gl[group], gf[group], gd[group], gc[group])
            } else {
                // No group: the TypeScript's group of one (size 0, heights [0]), drawn at level 0, never fading.
                (0, NO_LEVEL, 0.0, 0)
            };
            levels[row] = level;
            fade_levels[row] = from;
            fade[row] = value;
            caster_levels[row] = if casts { cast } else { NO_LEVEL };
            let word = row / 32;
            let mask = 1u32 << (row % 32);
            if value != 0.0 && level != from {
                fading[word] |= mask;
                fades += 1;
            }
            if last[row] != u16::from(level) {
                changed[word] |= mask;
            }
            last[row] = u16::from(level);
            if level == NO_LEVEL {
                lod_culled += 1;
            }
        }
    }

    let (vr, vw) = (views as usize * r, views as usize * w);
    frame.lod = LodOut {
        source: LevelSource::Core,
        views,
        rows,
        words,
        levels: Published::of(&state.levels[..vr]),
        fade_levels: Published::of(&state.fade_levels[..vr]),
        fade: Published::of(&state.fade[..vr]),
        caster_levels: Published::of(&state.caster_levels[..vr]),
        fading: Published::of(&state.fading[..vw]),
        changed: Published::of(&state.changed[..vw]),
        lod_culled,
        fades,
    };
}

/// The first of the frame's views flagged `view_flags::MAIN`, by row of `view_bits` (the frame's views' `flags`).
pub(crate) fn main_view(view_bits: &[u16]) -> Option<usize> {
    view_bits
        .iter()
        .position(|&bits| bits & view_flags::MAIN != 0)
}

/// Whether the sphere `[x, y, z, r]` is outside one of the six `planes` (`View.planes`, pointing inwards): the
/// visibility service's own test (`visibility/select.ts`, `selectLevels`).
fn off_screen(sphere: [f32; 4], planes: &[f32; 24]) -> bool {
    let [x, y, z, r] = sphere;
    planes
        .chunks_exact(4)
        .any(|p| p[0] * x + p[1] * y + p[2] * z + p[3] < -r)
}

/// The LOD stage's answer a group for the host (layout revision 9's `LodGroup.level` and `hidden`), for group rows
/// `0..group_count`: the level the frame's main view draws the group at, and whether its sphere is off that view's
/// screen; 0 and 0 in every row on a frame with no main view, and in row 0 (no group). The occlusion stage, after
/// this one, marks the groups it proves hidden ([`hidden::OCCLUDED`]). Allocates nothing.
fn answer_groups(
    state: &LodState,
    scene: &crate::scene::SceneOut,
    view_bits: &[u16],
    group_count: usize,
) {
    let (table, views) = (scene.lod_groups(), scene.views());
    // SAFETY: inside `plan`, between the scene's `run` and the next `frame_begin`; `level` and `hidden` are the core's
    // columns and this stage's and the occlusion stage's (after it) to write, each through its one slice here; the
    // view planes are the host's and nothing writes them inside `plan`.
    let (levels, hiddens, planes) = unsafe {
        (
            table.column_mut(GroupTable::level),
            table.column_mut(GroupTable::hidden),
            views.column(View::planes),
        )
    };
    let n = group_count.min(levels.len()).min(hiddens.len());
    let g_rows = state.group_rows as usize;
    match main_view(view_bits) {
        Some(v) if v < planes.len() => {
            let block = &state.g_level[v * g_rows..(v + 1) * g_rows];
            for g in 0..n {
                if g == 0 {
                    levels[g] = 0;
                    hiddens[g] = hidden::SEEN;
                    continue;
                }
                levels[g] = block[g];
                hiddens[g] = if off_screen(state.sphere[g], &planes[v]) {
                    hidden::OFF_SCREEN
                } else {
                    hidden::SEEN
                };
            }
        }
        _ => {
            levels[..n].fill(0);
            hiddens[..n].fill(hidden::SEEN);
        }
    }
}
