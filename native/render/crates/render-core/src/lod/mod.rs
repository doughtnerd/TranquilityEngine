//! LOD selection (task B4; `api-and-models.md` section 11's table, `architecture.md` section 3.1): each view's level
//! for each drawable, the hysteresis that keeps a level from flickering at a boundary, and the crossfades between two
//! levels. Today TypeScript decides all of it (`visibility/`) and writes the result into the view inputs (table 6);
//! B4 moves it here and its test is that the levels equal the TypeScript vectors.
//!
//! **Seam T3: a stub.** [`run`] publishes [`LodOut::default`], whose [`LodOut::source`] is [`LevelSource::Host`]:
//! the levels are the host's, in the view inputs, and the batch stage reads them there exactly as before. Filled by
//! B4. The batch stage reads [`LodOut`] when its source is [`LevelSource::Core`] from task B6a on (the per-view draw
//! lists, which the stage plan has consume this struct while B4 is written).
//!
//! **Where it runs**: after the cull and the occlusion test (a drawable culled or occluded in a view needs no level
//! there, though B4 decides whether it keeps the fade state of one), before the batch stage.
//!
//! **Why the output is per view and per drawable row, and not in the drawable table.** The drawable table's `level`,
//! `fade_in` and `fade_out` columns (core-written, `loop(lod)`) hold one value a drawable, so they cannot carry a
//! level for each of up to [`MAX_VIEWS`](crate::cull::MAX_VIEWS) views; the view inputs carry one a view but are indexed by `vis_slot`, the
//! host's visibility service slot, which goes with B4. So the stage's own scratch holds a block a view, indexed by
//! drawable row (no indirection in the batch loop, which walks rows; a `LODGroup`'s level is chosen once and written
//! to each of its rows). What B4 writes into the table's three columns (the main view's choice, for picking and the
//! host, or nothing) is B4's to decide and document. *(Shape chosen by seam T3; the design fixes none.)*

use render_abi::{Capacities, Status};

use crate::published::{bit, Published};
use crate::FrameContext;

/// A level that is not drawn: "culled by LOD" in [`LodOut::levels`] and [`LodOut::caster_levels`], "no outgoing
/// level" in [`LodOut::fade_levels`]. The view inputs' value for the same.
pub const NO_LEVEL: u8 = 255;

/// Whose levels the batch stage reads this frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LevelSource {
    /// The host's, in the view inputs (table 6: `levels`, `fade_levels`, `caster_levels`, `fade`, by `vis_slot`), as
    /// in the proof. Every column of [`LodOut`] is empty. What [`run`] publishes until B4.
    #[default]
    Host,
    /// The core's, in [`LodOut`]'s columns.
    Core,
}

/// The stage's scratch. Empty until B4, which keeps here the columns [`LodOut`] names (a block a view of `rows`
/// entries for each level column, `words` words a view for each bit set) and each view's levels of the frame before,
/// for the hysteresis and the fades, following the view's `key_hash` (the adapter's `ViewKey`, as
/// `visibility/types.ts` keys fade and hysteresis state) rather than its row, which can change from frame to frame.
#[derive(Debug, Default)]
pub struct LodState {}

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
#[derive(Clone, Copy, Debug, Default)]
pub struct LodOut {
    /// Whose levels these are. [`LevelSource::Host`] until B4: every column below is then empty and `views`,
    /// `rows` and `words` are 0.
    pub source: LevelSource,
    /// Views with a block, at most [`MAX_VIEWS`](crate::cull::MAX_VIEWS) (the cull's `vis_mask` has a bit a view) and the frame's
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

/// Grows the stage's scratch to `capacities`. Nothing until B4, which grows a block a view (at most [`MAX_VIEWS`](crate::cull::MAX_VIEWS))
/// of `drawables` entries for each level column and of `drawables.div_ceil(32)` words for each bit set, and the
/// hysteresis memory.
pub fn reserve(_state: &mut LodState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// One frame's levels. Filled by B4; until then publishes [`LodOut::default`] (the host's levels, as today).
/// Allocates nothing.
pub fn run(_state: &mut LodState, frame: &mut FrameContext) {
    frame.lod = LodOut::default();
}
