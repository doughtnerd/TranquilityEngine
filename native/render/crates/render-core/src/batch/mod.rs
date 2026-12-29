//! Stage 3, batch lists and instance streams (ADR 0827; `proof-layouts.md` sections 2.2, 2.6 and 3.2, after
//! `meshBatches.ts`): for every pass the host wrote, the ranges of instances it draws, by batch row and in ascending
//! `sort_id` (timed as [`crate::Stage::Lists`]), then the instance streams those ranges index: world matrix,
//! previous matrix, fade, lightmap rectangle and drawable row (timed as [`crate::Stage::Streams`]), in the format the
//! Babylon adapter uploads today.
//!
//! **What batching builds, and what the casters stage builds (ruling R46).** Batching builds the ranges and the
//! streams of the passes of kind 0 (a view), kind 1 (casters) and, on the core's own frame, kind 7 (a view's geometry
//! pass, layout revision 8). The casters stage, which runs next, builds the caster rows from the casters pass's
//! instances and then the ranges and streams of the passes of kind 2 (a cascade), appended after batching's in the
//! same two lists: a cascade's split into still and moving casters needs the caster rows' flags, which do not exist
//! before that stage. The host writes its pass rows with kinds 0, 1 and 7 before any of kind 2, so the range list
//! stays sorted by pass. [`BatchOut`] is the contract between the two stages. On a hybrid frame with
//! `frame_flags::CASCADES` and without `EXTRACTION` no one reads a view pass's list, and each view pass lists nothing
//! ([`Listing`]).
//!
//! **The core's frame** (`frame_flags::CORE_FRAME`, ADR 0834) draws every view from these lists whatever the hybrid
//! switches say: its view passes and its geometry passes are always listed. A geometry pass (kind 7) lists by the
//! view pass's rule (rule 1 below, but for a row its view does not see, which it never lists), with its own flags,
//! view and layers; the geometry pass of `passes/gbuffer.rs` draws its span. A hybrid frame (the flag clear) lists no pass of kind 7, and lists everything else as it did
//! before the core frame existed (`tests/batch_hybrid_frame.rs` holds it to the bits).
//!
//! # The rules
//!
//! The lists hold what `prepareViews` (`meshes.ts`) gives `MeshBatches` for the same rows and view inputs. For a
//! pass of view `v` and a row with visibility slot `s`, the inputs are `L = levels`, `H = hidden`, `O = fade_levels`,
//! `f = fade` and `C = caster_levels` at entry `s` of the view's block; a row with no slot (`0xFFFFFFFF`), a slot
//! past the block, and every row of a pass whose view has no block read `L = 0, H = 0, O = 255, f = 0, C = 0`. A
//! level past a row's eight reads its last. **A batch row of 0, or one the batch table does not have, lists nothing.**
//!
//! 1. **A view pass** (kind 0, and kind 7 on the core's frame) takes a row that is `live` and `visible` and whose `layer_mask` meets the pass's.
//!    Write `bL` for `level_batch[L]` (none when `L` is 255) and `bO` for `level_batch[O]` (none when `O` is 255 or
//!    `f` is 0).
//!    - **Not seen** (`H != 0`): nothing in a geometry pass (kind 7), whatever its flags (ruling R147: the core's GPU
//!      cull tests what the CPU left, and neither an instance that moved nor anything in a view's first frame, so
//!      a hidden row it was given would be drawn). In a view pass (kind 0, the hybrid frame's): one instance in
//!      `bL`, without a fade, when the pass has no `seen_only` and `bL` is `gpu_culled` (the host's own GPU cull
//!      tests every instance, against the planes too); else nothing.
//!    - **Seen, steady** (`f = 0`, or `bL = bO`): one instance in `bL`, without a fade.
//!    - **Seen, fading** (`f != 0` and `bL != bO`; either may be none, which is a fade from or to a culled level):
//!      when the row has `fade` and each of the two that exists has a `fade_batch`, one instance in `fade_batch` of
//!      `bL` with `inst_fade = f` and one in `fade_batch` of `bO` with `g = max(-f, 0)`; otherwise one instance,
//!      without a fade, in `bO` while `g < 0.5` and in `bL` from then on. Two views that fade the same row each list
//!      it with their own `f`.
//!    - **Clusters.** In a pass with `clusters`, a seen `clustered` row is left out whole, both copies of a fade
//!      included, unless the batch of the level it shows (`bL`, or `bO` when `L` is 255) is an `impostor` or none.
//! 2. **The casters pass** (kind 1) takes a row that is `live`, `visible` and `cast_shadow` with `C != 255`; `H` and
//!    the layers are not read. One instance in `caster_batch[C]`, without a fade; but while the pass's view fades the
//!    row (`f != 0`, `L != 255`, `O != 255`, the row has `fade`, `caster_batch[L] != caster_batch[O]` and both have a
//!    `fade_batch`), two: in `fade_batch` of `caster_batch[L]` with `f` and of `caster_batch[O]` with `max(-f, 0)`.
//! 4. **Static blocks** (task D24, rulings R108 to R110: static blocks and HLOD proxies are drawables the mesh
//!    kinds draw). A row whose `block` is not 0 is listed by rules 1 and 2 only while that row of the static block
//!    table is `live` and its `layer_mask` meets the row's own (a content layer shown: the host writes the block's
//!    mask, never the rows'); otherwise it lists nothing in any pass. Where rule 1 or 2 lists one instance without a
//!    fade and the block's `fade` is not 0 (an HLOD proxy crossfading), the instance is in the batch's `fade_batch`
//!    with `inst_fade` the block's `fade`, so the proxy dissolves in the views and its shadow with it (whole when the
//!    batch has no twin). A block row written or freed is compared with what last frame's lists read of it
//!    (`copies::Blocks`, task D24b): when its `flags`, `layer_mask` and `fade` are the same (its bounds rewritten at a
//!    render-origin move) nothing is asked; when they differ (a proxy's fade moving, a layer shown) the rules are asked
//!    again about that block's rows alone, as about the rows the log names. A table read whole walks every row.
//! 3. **Order.** The ranges are sorted by pass row, then by batch row. Inside a range the instances are in ascending
//!    `sort_id`; instances with one `sort_id` are in ascending drawable row, and a row's incoming copy comes before
//!    its outgoing one. The order is total, so it is the same whatever the sort.
//!
//! **Where this departs from the letter of section 3.2**, each time to what `MeshBatches` lists: a fade from a
//! culled level (`O = 255`, `f != 0`) lists the incoming copy in the fading twin with `f`, and a fade to one
//! (`L = 255`, `f != 0`) lists the outgoing copy with `g`, where the section has a whole instance and nothing; the
//! cluster rule is by row, not by instance; and the casters pass fades only while `L != 255`.
//!
//! **`vis_mask` is not read.** The section's rules are in terms of the view inputs, which are TypeScript's answer for
//! the view (its frustum, its occlusion, its level of detail). The lists therefore do not depend on the core's cull,
//! and ruling R47's allowance (the cull may keep a row TypeScript culls) does not reach them.
//!
//! # Inputs from the core's stages (task B6a)
//!
//! The stages before batching may give some of the inputs above instead of the host's view inputs (table 6, by
//! slot); the rules are the same, only where an input is read changes:
//!
//! - **Levels** (`LodOut`, task B4): while its `source` is `Core`, `L`, `O`, `f` and `C` of a row in view `v` are
//!   entry `row` (the drawable row, not the slot) of view `v`'s block of `levels`, `fade_levels`, `fade` and
//!   `caster_levels`; `O` and `f` only where the row's bit of `fading` is set (elsewhere `O = 255, f = 0`, which lists
//!   what a fade between two equal levels lists). A view at or past `LodOut::views`, and a row past its block, read as
//!   a row without a slot. `H` is still the host's.
//! - **Occlusion** (`OcclusionOut`, task B5): while it tested a view, a row whose bit is set there reads `H = 2` when
//!   the host's `H` is 0 (the value the host writes for a row its own occlusion hid). A row is hidden when the host
//!   or the stage says so.
//! - **While both stages are stubs** (`source: Host`, no view tested, which is what they publish until B4 and B5
//!   merge) the frame is the proof's, by slot, and nothing above is read.
//!
//! Batching keeps a copy of what last frame's lists were made from (task B6b, `copies.rs`): the rule columns of every
//! drawable row, and of the stages' output the levels, `fading` and occluded bits of every view a pass reads. A frame
//! compares the stages' output with the copy (32 rows a step) and asks the rules again only about the rows that
//! differ, as it does about the rows the logs name and the slots whose host inputs changed (`delta.rs`); the copy is
//! brought up to date for those rows alone.
//!
//! **What `MeshBatches` lists, and the two places the core's lists are read differently** (the vectors of
//! `native/render/testdata/batch/`, which `tests/batch_vectors.rs` holds the lists against):
//! - `MeshBatches` orders a pass's instances by the order their drawables were acquired; the core by `sort_id`. They
//!   are the same order while a batch's drawables are acquired in `sort_id` order (the mesh feed numbers `sort_id` as
//!   it makes rows; a fade drawable acquired at a row's first crossfade is not).
//! - A thin drawable whose matrix mirrors (a negative determinant) is in a second batch of its key in `MeshBatches`
//!   (ruling R54). The core's range holds both signs in one order, and the adapter splits it by sign keeping that
//!   order (`MeshBatches.fillCore`); each part is `MeshBatches`' list of that batch.
//!
//! # The streams
//!
//! One entry an instance, the ranges back to back in the lists' order: `inst_world` and `inst_prev` are the row's
//! `world` and `prev_world`, `inst_row` its drawable row, `inst_fade` the fade value above for a range whose batch
//! has `fade`, and `inst_st` vec4 0 of the row's `params` for a range whose batch has `lightmap`. `inst_fade` and
//! `inst_st` are not written for any other range.
//!
//! **What the adapter may keep** (layout revision 4). For every entry of a range flagged `changed`, `inst_from` says
//! where the instance was in last frame's range of the same pass row and batch row (counted from that range's
//! first entry), with `INST_WRITTEN` set when its values may be others than it had there (its row's "dirty" bit
//! below, another fade value, or a batch row written this frame), and `INST_NEW` when that range did not have it (or
//! there was none, or the frame reads a table whole); `inst_run` says where the run of instances that hold their
//! values, with `inst_from` values one after another, ends. Neither is written for a range that is not `changed`, nor
//! for the casters stage's entries. An adapter that keeps one record an instance (the GPU's cull table) then rewrites
//! only the entries new or written, and carries a run as one block, without reading the others.
//!
//! # `changed`, and what a frame that changes nothing costs
//!
//! A range's `changed` flag (table 10's `flags`) says that the adapter must upload it: it is clear only when last
//! frame had a range of the same pass row and batch row with the same instances in the same order, each with the
//! same values in every stream. Batching keeps last frame's ranges and their instances (drawable row, copy,
//! `sort_id` and fade value: 12 bytes an instance) in scratch and compares, so the first half is exact; for the
//! values it reads the frame's logs: a range is changed when one of its rows moved this frame (`world` was written
//! with a matrix that is not the one it had, which is its `prev_world`, R36) or in the last one (its `prev_world`
//! caught up at `frame_begin`), or had `params` written, or when its batch row was written. A table read whole (a
//! full resync, a log that overflowed) says nothing of what changed, so every range of such a frame is changed.
//! One bit a drawable row holds "moved" between frames; they only spare uploads, so a row they have no room for
//! reads as changed.
//!
//! - **A range that is not changed and starts where it did** is not written again: its entries of the streams still
//!   hold it. Batching owns entries `0..BatchOut::instances` of the streams from one `plan` to the next; the casters
//!   stage appends after them and the host only reads.
//! - **A range with the same instances where it was, some of whose rows' values changed**, has those rows' entries
//!   written and no other: one bit a row is tested for each instance, and the rest of the range is not read.
//! - **A frame with nothing new** (no drawable or batch row written or freed in this frame or the last, the same
//!   pass rows, and view inputs equal to last frame's, which batching keeps a copy of to compare) runs no walk, no
//!   sort and no stream write: it compares the view inputs (8 bytes a slot a view), clears the `changed` flags the
//!   last frame set, and publishes the same lists.
//!
//! # What a frame writes (task B6b)
//!
//! What a frame writes is what changed, and [`BatchOut::writes`] counts it ([`Writes`]); [`BatchOut::written`] gives,
//! by stream, the runs of entries written, which is what an upload takes (`dirty.rs`: merged across gaps under
//! [`GAP`] entries, at most [`MOST`] runs, past which one run from the first entry written to the last).
//!
//! - **Table 10**: a row is written when it differs from what the last run left there (every row, the first run and
//!   after a run without the table); a frame with nothing new writes the `changed` flag of the rows that had it, and
//!   no other word.
//! - **The streams**: an instance new to its range, or whose row has new values, has its entries written; nothing
//!   else is gathered from the rows. A range that kept its instances where they were is not touched otherwise.
//! - **The membership rule.** The ranges lie back to back, so a range that gains or loses instances moves every
//!   entry after it, to the end of the lists: those entries are moved (block copies of last frame's entries, counted
//!   as [`Writes::moved`]), not gathered again, and their runs are in the upload. The worst case is a change in the
//!   first range: every entry of the lists moves. Within a range whose membership changed, only the instances it
//!   gained are written; the runs between its edits move.
//! - **The bookkeeping** (`inst_from`, `inst_run`) of a `changed` range: a range that moved, or whose membership
//!   changed, has it written whole (revision 4 names every entry of it). A range in place with the same instances
//!   keeps it in one form (`streams::carry_in_place`: runs cut at 32-entry chunks of the streams) and has a chunk
//!   written only where an instance gains or loses its `INST_WRITTEN` mark: at most two chunks for each instance
//!   written, once to mark it and once at the range's next change to clear it. The first change to such a range
//!   after it was written whole writes its bookkeeping whole once.
//!
//! A steady frame (no row, input or stage output changed in it or the last) writes nothing. A frame in which `K`
//! drawables move writes, in a scene of `P` passes, at most `2·P·K` entries of the matrices and rows, `2·P·K` rows
//! of table 10, and the chunks of the bookkeeping above; it moves no entry.
//!
//! # Capacities
//!
//! The lists are the scene's (R38): `Capacities.ranges` rows of table 10 and `Capacities.instances` entries of the
//! streams. What does not fit is left out and counted ([`BatchOut::ranges_left_out`],
//! [`BatchOut::instances_left_out`]), [`BatchOut::truncated`] is set, and nothing is written past either list's end:
//! a pass lists no instance past the streams' room (the rows it reaches last are the ones left out), and a batch that
//! has no row of table 10 left is left out whole.
//!
//! **The room that is true** (the correctness review's C3; `layouts.md` section 17): a list of a pass holds at most
//! one range a live batch row, and at most one instance a drawable row plus one more for each row that can fade
//! between two levels (rule 1 lists such a row twice: once in each level's fade twin); a block's row and a proxy's
//! fade in one copy. So a host that counts, for each pass row, its batch rows into `ranges` and its drawable rows
//! plus the rows flagged `FADE` into `instances` has nothing left out. **A list cut short all the same is said**:
//! one record on the error ring for each of the two lists, by name with the count
//! ([`crate::results::Results::push_short`], [`short::RANGES`] and [`short::INSTANCES`]), once (again only when a
//! later frame leaves out more).
//!
//! # Memory
//!
//! [`reserve`] grows the scratch from the capacities; [`run`] allocates nothing.

use alloc::vec::Vec;
use core::{ptr, slice};

use render_abi::{
    tables::{batch_flags, pass_kind, range_flags},
    Batch, Drawable, Instance, Pass, PassRange, StaticBlock, Status, ViewInputs,
};

use crate::lod::{LevelSource, LodOut};
use crate::occlusion::OcclusionOut;
use crate::results::short;
use crate::{frame_flags, Capacities, FrameContext, Stage};

mod copies;
mod delta;
mod dirty;
mod lists;
mod streams;

pub use dirty::{Stream, Writes, Written, GAP, MOST};

use lists::{Block, Columns, CoreInputs, Listed, PassRow, RowLevels, Sink};
use streams::Piece;

/// The tables' ids.
const DRAWABLES: u32 = 1;
const BATCHES: u32 = 2;
const STATIC_BLOCKS: u32 = 23;
const RANGES: u32 = 10;
const INSTANCES: u32 = 13;

/// The kinds of pass batching builds.
const KIND_VIEW: u8 = 0;
const KIND_CASTERS: u8 = 1;
/// The core frame's geometry pass of a view (layout revision 8): listed by the view pass's rule, on the core's frame
/// alone ([`Listing`]).
const KIND_GEOMETRY: u8 = pass_kind::GEOMETRY;

/// The mask bit of the dirty group a write of the drawable's column `column` sets.
const fn group_of(column: usize) -> u8 {
    let groups = Drawable::DESC.groups;
    let Some(group) = Drawable::DESC.columns[column].group else {
        panic!("the column has no dirty group")
    };
    let mut bit = 0;
    while bit < groups.len() {
        let (a, b) = (groups[bit].as_bytes(), group.as_bytes());
        let mut same = a.len() == b.len();
        let mut i = 0;
        while same && i < a.len() {
            same = a[i] == b[i];
            i += 1;
        }
        if same {
            return 1 << bit;
        }
        bit += 1;
    }
    panic!("the column's dirty group is not declared")
}

/// The group whose write moves a row: `prev_world` follows it a frame later.
const MOVES: u8 = group_of(Drawable::world.index());
/// The group whose write changes a row's parameters, the lightmap rectangle among them.
const PARAMS: u8 = group_of(Drawable::params.index());

/// A frame's lists are made from last frame's (`delta.rs`) while at most one slot in this many has other inputs,
/// and at most one row in this many new values; past that the walk of every row is the cheaper way. Measured with
/// `batch.bench.ts`: with one slot in ten changed the lists cost about what the walk's do.
const DELTA_SHARE: usize = 12;
/// A frame's lists are made from last frame's whatever the share while no more slots, or rows, than this changed.
const DELTA_FEW: usize = 16;

/// `marks`, by batch row. Bit 0 is the walk's ([`Sink::marks`]): a listed row of the batch has new values.
const ROW_VALUES: u8 = 1;
/// The batch row was written this frame: its flags may say other streams.
const BATCH_WRITTEN: u8 = 2;

/// A scratch range's private flag: the streams step writes the range. Never published.
const WRITE: u16 = 0x8000;
/// A scratch range's private flag: the streams step writes the range's entries whose row has new values, and no
/// other (the range has last frame's instances where they were). Never published.
const WRITE_ROWS: u16 = 0x4000;
/// A scratch range's private flag: the range's entries are its pieces' (`BatchState::pieces`, made from last frame's
/// lists): runs of last frame's entries, moved, and runs of new instances, written. Never published.
const PIECES: u16 = 0x2000;
/// A scratch range's private flag: its batch row was written this frame, so none of its entries is said to hold the
/// values it had (`streams::carry`). Never published.
const REWRITTEN: u16 = 0x1000;
/// A scratch range's private flag: the range holds last frame's instances, in the same order, where they were (its
/// entries of the streams are last frame's but for its rows with new values). Never published.
const IN_PLACE: u16 = 0x0800;
/// A scratch range's private flag, kept from frame to frame: the range's entries of `inst_from` and `inst_run` are
/// in the form `streams::carry_in_place` writes, as `BatchState::book` says, since they were last written whole (the
/// range has stayed in place since). Never published.
const BOOK: u16 = 0x0400;
/// The private flags, which table 10 never holds.
const PRIVATE: u16 = WRITE | WRITE_ROWS | PIECES | REWRITTEN | IN_PLACE | BOOK;

/// `counts`, by batch row, while a pass's instances are placed: the batch has no range (table 10 was full).
const NO_RANGE: u32 = u32::MAX;

/// One instance of a range, in the range's order: 12 bytes. What `changed` compares with last frame's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
#[repr(C)]
struct Placed {
    sort_id: u32,
    /// The drawable row times two, plus [`lists::OUTGOING`].
    row: u32,
    /// The instance's fade value, as its bits.
    fade: u32,
}

impl Placed {
    /// The instance's drawable row.
    #[inline]
    fn row(&self) -> u32 {
        self.row >> 1
    }
}

/// One range as batching keeps it: table 10's row, with [`WRITE`] among the flags.
#[derive(Clone, Copy, Debug, Default)]
struct Range {
    pass: u16,
    flags: u16,
    batch: u32,
    first: u32,
    count: u32,
}

/// What the lists were built for, beside the rows: when it differs, last frame's lists do not stand.
/// (The drawable rows are not in it: a frame with more rows than the last stands on last frame's lists, its new rows
/// being in its log; one with fewer does not.)
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Shape {
    passes: u32,
    views: u32,
    vis_slots: u32,
    batches: u32,
    range_room: u32,
    instance_room: u32,
    /// Which kinds of pass are listed ([`Listing`]).
    listing: Listing,
    /// Which stages of the core gave inputs ([`InputsFrom`]), and for how many views each gave them (0 for one that
    /// gave none).
    inputs: InputsFrom,
    level_views: u32,
    occlusion_views: u32,
}

/// Which of a frame's view inputs a stage of the core gives (the stages before batching publish them, `lod` and
/// `occlusion`): neither in the proof's frame, and until tasks B4 and B5 fill their stages.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct InputsFrom {
    /// The levels, crossfades and caster levels are the level-of-detail stage's (`LodOut`, by drawable row).
    levels: bool,
    /// The occlusion stage tested at least one view (`OcclusionOut`, by drawable row).
    occlusion: bool,
}

impl InputsFrom {
    fn of(lod: &LodOut, occlusion: &OcclusionOut) -> InputsFrom {
        InputsFrom {
            levels: lod.source == LevelSource::Core,
            occlusion: occlusion.views != 0 && occlusion.words != 0,
        }
    }

    /// Only the host's view inputs: the proof's frame, which the lists made from last frame's (`delta.rs`) and the
    /// frame with nothing new follow.
    fn host_only(self) -> bool {
        !self.levels && !self.occlusion
    }
}

/// View `view`'s inputs once a stage of the core gives some of them: `host` is the view's block of the host's.
///
/// # Safety
/// Read inside the `plan` that published `lod` and `occlusion`.
unsafe fn core_inputs<'a>(
    from: InputsFrom,
    host: Block<'a>,
    lod: &'a LodOut,
    occlusion: &'a OcclusionOut,
    view: u32,
) -> CoreInputs<'a> {
    let levels = from.levels.then(|| {
        if view >= lod.views {
            // a view without a block: every row reads as a row without a slot
            return RowLevels::default();
        }
        // SAFETY: the caller's.
        unsafe {
            let words = lod.fading.get();
            let start = view as usize * lod.words as usize;
            RowLevels {
                levels: lod.view_block(&lod.levels, view),
                fade_levels: lod.view_block(&lod.fade_levels, view),
                fade: lod.view_block(&lod.fade, view),
                caster_levels: lod.view_block(&lod.caster_levels, view),
                fading: words.get(start..start + lod.words as usize).unwrap_or(&[]),
            }
        }
    });
    let occluded = if from.occlusion && view < occlusion.views {
        let start = view as usize * occlusion.words as usize;
        // SAFETY: the caller's.
        unsafe { occlusion.occluded.get() }
            .get(start..start + occlusion.words as usize)
            .unwrap_or(&[])
    } else {
        &[]
    };
    CoreInputs {
        host,
        levels,
        occluded,
    }
}

/// Whether a frame with `flags` lists its view passes (kind 0). The core's own frame (`CORE_FRAME`) draws every view
/// from the lists, so it lists them whatever the hybrid switches say. A hybrid frame the host draws its cascades from
/// the core with (`CASCADES`) but its views from its own lists (no `EXTRACTION`) reads no view pass's list: the
/// cascade passes take the casters pass's instances, and the host's adapter fills nothing from a view pass. Such a
/// frame lists each view pass as drawing nothing (an empty span), so the stage walks no row for it. Every other
/// frame lists them: one drawn from the core's lists, and one with no switch on (the tools and tests that read the
/// lists).
fn views_listed(flags: u32) -> bool {
    flags & frame_flags::CORE_FRAME != 0
        || flags & frame_flags::EXTRACTION != 0
        || flags & frame_flags::CASCADES == 0
}

/// The rule a pass row lists by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Rule {
    /// Rule 1, a view's instances.
    View,
    /// Rule 2, the casters.
    Casters,
}

/// Which kinds of pass a frame lists, from its flags: what the walk and the lists made from last frame's (`delta.rs`)
/// both ask of a pass row. A pass row of a kind not listed lists nothing (an empty span).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Listing {
    /// The view passes (kind 0, [`views_listed`]).
    views: bool,
    /// The geometry passes (kind 7): on the core's frame alone.
    geometry: bool,
}

impl Listing {
    fn of(flags: u32) -> Listing {
        Listing {
            views: views_listed(flags),
            geometry: flags & frame_flags::CORE_FRAME != 0,
        }
    }

    /// The rule a pass row of kind `kind` lists by, or `None` when the frame lists no pass of the kind.
    fn rule(self, kind: u8) -> Option<Rule> {
        match kind {
            KIND_VIEW if self.views => Some(Rule::View),
            KIND_GEOMETRY if self.geometry => Some(Rule::View),
            KIND_CASTERS => Some(Rule::Casters),
            _ => None,
        }
    }
}

/// Last frame's view inputs, to tell a frame whose inputs are the same.
#[derive(Debug, Default)]
struct InputsCopy {
    levels: Vec<u8>,
    hidden: Vec<u8>,
    fade_levels: Vec<u8>,
    caster_levels: Vec<u8>,
    fade: Vec<f32>,
}

impl InputsCopy {
    /// The first `slots` slots.
    fn block(&self, slots: usize) -> Block<'_> {
        Block {
            levels: &self.levels[..slots],
            hidden: &self.hidden[..slots],
            fade_levels: &self.fade_levels[..slots],
            caster_levels: &self.caster_levels[..slots],
            fade: &self.fade[..slots],
        }
    }

    /// Takes every slot of `now`.
    fn copy(&mut self, now: &Block) {
        let slots = now.levels.len();
        self.levels[..slots].copy_from_slice(now.levels);
        self.hidden[..slots].copy_from_slice(now.hidden);
        self.fade_levels[..slots].copy_from_slice(now.fade_levels);
        self.caster_levels[..slots].copy_from_slice(now.caster_levels);
        self.fade[..slots].copy_from_slice(now.fade);
    }

    /// Takes slot `slot` of `now`.
    fn copy_slot(&mut self, now: &Block, slot: usize) {
        self.levels[slot] = now.levels[slot];
        self.hidden[slot] = now.hidden[slot];
        self.fade_levels[slot] = now.fade_levels[slot];
        self.caster_levels[slot] = now.caster_levels[slot];
        self.fade[slot] = now.fade[slot];
    }
}

/// Batching's own state: the sort's scratch, and what it keeps of the last frame to tell what changed. The pass
/// ranges (table 10) and the instance streams (table 13) are the scene's memory (R38): batching takes them from the
/// scene as accessors and owns what it writes there.
#[derive(Debug, Default)]
pub struct BatchState {
    /// One span a pass row: what [`BatchOut`] names.
    spans: Vec<PassSpan>,
    /// One pass's instances as its walk lists them; as long as the streams.
    listed: Vec<Listed>,
    /// Every pass's instances in the streams' order, this frame's and last frame's; each as long as the streams.
    placed: [Vec<Placed>; 2],
    /// The ranges, this frame's and last frame's; each as long as table 10.
    ranges: [Vec<Range>; 2],
    /// By range of this frame: the entry of the streams its instances were at when it holds last frame's (its own
    /// `first` otherwise). As long as table 10.
    from: Vec<u32>,
    /// Which of the two is the last run's.
    last: usize,
    /// By batch row: a pass's count of instances, then where its next instance goes. All zero between passes.
    counts: Vec<u32>,
    /// By batch row: [`ROW_VALUES`] (zero between passes) and [`BATCH_WRITTEN`] (zero between frames).
    marks: Vec<u8>,
    /// One bit a drawable row: a value the streams copy changed since the last run.
    dirty: Vec<u32>,
    /// One bit a drawable row: `world` was written in the last run's frame.
    moved: Vec<u32>,
    /// Whether any bit of `moved` is set.
    any_moved: bool,
    /// The last run's view inputs and pass rows.
    inputs: InputsCopy,
    passes: Vec<PassRow>,
    /// The slots whose inputs are not the last run's, while they are few. As long as the view inputs.
    changed: Vec<u32>,
    /// What the last run's lists were made from, by drawable row (`copies.rs`): the rule columns, the drawn rows of
    /// each slot, and the inputs the core's stages gave; and the rows this frame asks for.
    rules: copies::Rules,
    chains: copies::Chains,
    blocks: copies::Blocks,
    levels: copies::Levels,
    touched: copies::Touched,
    /// Whether `rules` (and `levels`, on a frame the core's stages give inputs) hold what the last run's lists were
    /// made from, for its `rows` drawable rows.
    kept: bool,
    rows: u32,
    /// What this frame wrote to the streams (`dirty.rs`), and one bit an entry of the streams: its `inst_from` holds
    /// `INST_WRITTEN` in a range kept in the form [`BOOK`] says.
    log: dirty::Dirty,
    book: Vec<u32>,
    /// Whether table 10's rows `0..out_ranges` hold what the last run wrote there, and what the last run wrote.
    table_kept: bool,
    writes: Writes,
    /// How a frame whose lists are made from last frame's brings the streams up to date (`delta::Lists::pieces`).
    /// As long as table 10 and the streams together.
    pieces: Vec<Piece>,
    /// The last run: whether there was one, what it was built for, and what it published.
    ran: bool,
    shape: Shape,
    out_ranges: u32,
    out_instances: u32,
    ranges_left_out: u32,
    instances_left_out: u32,
    /// Whether any published range has `changed` set.
    any_changed: bool,
}

/// One pass's part of the pass ranges (table 10) and of the instance streams (table 13), by the pass's row.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct PassSpan {
    /// The pass's first row of table 10.
    pub first_range: u32,
    /// How many rows of table 10 are the pass's. 0: the pass draws nothing, or batching did not build it (kind 2, and
    /// kind 7 on a hybrid frame).
    pub ranges: u32,
    /// The pass's first entry of the instance streams.
    pub first_instance: u32,
    /// How many entries of the streams are the pass's, all its ranges back to back.
    pub instances: u32,
}

/// What [`run`] publishes for the later stages (ruling R46): how much of the range list and of the streams batching
/// wrote, and each pass's part of them. Valid until the next `frame_begin`.
///
/// The casters stage reads the casters pass's span (the first pass row of kind 1; the proof's frame has one), appends
/// the cascade passes' ranges at row [`BatchOut::ranges`] of table 10 and their instances at entry
/// [`BatchOut::instances`] of the streams, and publishes the two lists' totals in its own `CastersOut`.
#[derive(Clone, Copy, Debug)]
pub struct BatchOut {
    /// Rows `0..ranges` of table 10 are this frame's, for the passes of kinds 0 and 1 (and 7 on the core's frame),
    /// sorted by pass, then by batch row.
    pub ranges: u32,
    /// Entries `0..instances` of the instance streams are this frame's, for the same passes.
    pub instances: u32,
    /// A list or a stream was full, and what did not fit was left out: [`Self::ranges_left_out`] and
    /// [`Self::instances_left_out`] count it.
    pub truncated: bool,
    /// Ranges that table 10 had no row for.
    pub ranges_left_out: u32,
    /// Instances that were left out: the streams had no entry for them, or their range had no row.
    pub instances_left_out: u32,
    /// What this frame wrote to table 10 and the streams (task B6b): zero on a frame that changed nothing.
    pub writes: Writes,
    spans: *const PassSpan,
    passes: u32,
    dirty: *const dirty::Dirty,
}

impl Default for BatchOut {
    fn default() -> Self {
        BatchOut {
            ranges: 0,
            instances: 0,
            truncated: false,
            ranges_left_out: 0,
            instances_left_out: 0,
            writes: Writes::default(),
            spans: ptr::null(),
            passes: 0,
            dirty: ptr::null(),
        }
    }
}

impl BatchOut {
    /// What [`run`] publishes: the totals, and one span a pass row, kept in the batching state's scratch.
    ///
    /// # Safety
    /// `spans` must stay where it is, unchanged, until the next `frame_begin`.
    pub unsafe fn new(ranges: u32, instances: u32, truncated: bool, spans: &[PassSpan]) -> Self {
        BatchOut {
            ranges,
            instances,
            truncated,
            ranges_left_out: 0,
            instances_left_out: 0,
            writes: Writes::default(),
            spans: spans.as_ptr(),
            passes: spans.len() as u32,
            dirty: ptr::null(),
        }
    }

    /// The entries of `stream` batching wrote this frame, as runs in ascending order (merged, at most [`MOST`] of
    /// them; see `dirty.rs`): what an upload of the stream's entries `0..instances` takes, the rest of them holding
    /// what was uploaded last frame. Every write is in a run, moves included. Empty before the first [`run`], on a
    /// skipped frame and on a frame that wrote nothing.
    pub fn written(&self, stream: Stream) -> &[Written] {
        if self.dirty.is_null() {
            return &[];
        }
        // SAFETY: as `spans`: the scratch holds the runs until the next `frame_begin`.
        unsafe { (*self.dirty).runs(stream) }
    }

    /// Each pass's span, by pass row. Empty before the first [`run`] and on a skipped frame.
    pub fn spans(&self) -> &[PassSpan] {
        if self.spans.is_null() {
            return &[];
        }
        // SAFETY: `new`'s contract: the scratch holds `passes` spans until the next `frame_begin`, and this value is
        // only read by the stages that run after batching in the same `plan` (a skipped frame resets it).
        unsafe { slice::from_raw_parts(self.spans, self.passes as usize) }
    }
}

/// Grows `scratch` to `len` entries, each `T::default()`. Never shrinks.
fn grow<T: Clone + Default>(scratch: &mut Vec<T>, len: usize) -> Status {
    if len > scratch.len() {
        if scratch.try_reserve_exact(len - scratch.len()).is_err() {
            return Status::MemoryRefused;
        }
        scratch.resize(len, T::default());
    }
    Status::Ok
}

/// Grows the scratch to `capacities`. The only place batching allocates in a frame; the scene's `reserve` sizes the
/// ranges (`capacities.ranges` rows) and the streams (`capacities.instances`), R38 and R44.
pub fn reserve(state: &mut BatchState, capacities: &Capacities) -> Status {
    let instances = capacities.instances as usize;
    let ranges = capacities.ranges as usize;
    let batches = capacities.batches as usize;
    let bits = (capacities.drawables as usize).div_ceil(32);
    let Some(slots) = (capacities.views as usize).checked_mul(capacities.vis_slots as usize) else {
        return Status::MemoryRefused;
    };
    let grown = [
        grow(&mut state.spans, capacities.passes as usize),
        grow(&mut state.passes, capacities.passes as usize),
        grow(&mut state.listed, instances),
        grow(&mut state.placed[0], instances),
        grow(&mut state.placed[1], instances),
        grow(&mut state.ranges[0], ranges),
        grow(&mut state.ranges[1], ranges),
        grow(&mut state.from, ranges),
        grow(&mut state.counts, batches),
        grow(&mut state.marks, batches),
        grow(&mut state.inputs.levels, slots),
        grow(&mut state.inputs.hidden, slots),
        grow(&mut state.inputs.fade_levels, slots),
        grow(&mut state.inputs.caster_levels, slots),
        grow(&mut state.inputs.fade, slots),
        grow(&mut state.book, instances.div_ceil(32)),
    ];
    if !grown.iter().all(|status| status.is_ok()) || !state.log.reserve(instances) {
        return Status::MemoryRefused;
    }
    // The rows' bits only spare uploads, so a refusal of theirs does not refuse the frame: a row past the bits reads
    // as changed, its ranges are uploaded every frame, and the next `frame_begin` asks again. (The frame after a
    // refused one must fit without more memory when the tables already do: the drawable table may have grown in the
    // refused frame, before this reserve was reached.)
    if grow(&mut state.dirty, bits).is_ok() {
        let _ = grow(&mut state.moved, bits);
    }
    // Nor does a refusal of what the lists are made from last frame's with: without it every frame walks every row.
    let _ = grow(&mut state.changed, slots);
    let rows = capacities.drawables as usize;
    let views = capacities.views as usize;
    let _ = state.rules.reserve(rows);
    let _ = state.chains.reserve(capacities.vis_slots as usize, rows);
    // (row 0 of the block table is no block's, but its columns have it)
    let _ = state
        .blocks
        .reserve(capacities.static_blocks as usize + 1, rows);
    let _ = state.touched.reserve(views, rows);
    // (the copy of the core's stages' inputs with the rest, whether a frame has had any yet: a `frame_begin` at the
    // same capacities allocates nothing, whichever stages gave the last frame's inputs)
    let _ = state.levels.reserve(views, rows);
    // (without the pieces, a range made from last frame's that moved or changed is written whole)
    let _ = grow(&mut state.pieces, ranges.saturating_add(instances));
    Status::Ok
}

/// Whether two matrices are the same bits.
#[inline]
fn same_bits(a: &[f32; 16], b: &[f32; 16]) -> bool {
    a.iter().zip(b).all(|(a, b)| a.to_bits() == b.to_bits())
}

/// Every pass's lists, then the streams. Allocates nothing.
pub fn run(state: &mut BatchState, frame: &mut FrameContext) {
    let started = frame.now_micros();
    let scene = frame.scene;
    let drawables = scene.drawables();
    let batches = scene.batches();
    let pass_table = scene.passes();
    let input_table = scene.view_inputs();

    // How far each table goes this frame.
    let rows = (frame.cull.rows as usize).min(drawables.capacity() as usize);
    let batch_rows = (batches.capacity() as usize).min(state.counts.len());
    let pass_count = (frame.settings.pass_count as usize)
        .min(pass_table.capacity() as usize)
        .min(state.spans.len());
    let vis_slots = frame.capacities.vis_slots as usize;
    let view_count = (frame.settings.view_count as usize)
        .min(
            (input_table.capacity() as usize)
                .checked_div(vis_slots)
                .unwrap_or(0),
        )
        .min(
            state
                .inputs
                .levels
                .len()
                .checked_div(vis_slots)
                .unwrap_or(0),
        );
    let range_room = (scene.rows(RANGES) as usize).min(state.ranges[0].len());
    let instance_room = (scene.rows(INSTANCES) as usize).min(state.listed.len());
    let (lod, occlusion) = (frame.lod, frame.occlusion);
    let from = InputsFrom::of(&lod, &occlusion);
    let shape = Shape {
        inputs: from,
        passes: pass_count as u32,
        views: view_count as u32,
        vis_slots: vis_slots as u32,
        batches: batch_rows as u32,
        range_room: range_room as u32,
        instance_room: instance_room as u32,
        listing: Listing::of(frame.settings.flags),
        level_views: if from.levels { lod.views } else { 0 },
        occlusion_views: if from.occlusion { occlusion.views } else { 0 },
    };
    let words = rows.div_ceil(32);
    let core = !from.host_only();
    // The views a stage of the core gave inputs for (a pass reads its view's whatever the frame's view count).
    let core_views = view_count
        .max(shape.level_views as usize)
        .max(shape.occlusion_views as usize)
        * usize::from(core);
    // View `view`'s inputs from the core's stages, as `core_inputs` reads them: none from a stage that gave none, or
    // that has no block for the view.
    // SAFETY (both): inside the `plan` that published them.
    let level_view = |view: usize| {
        (from.levels && (view as u32) < lod.views).then(|| unsafe {
            let start = view * lod.words as usize;
            RowLevels {
                levels: lod.view_block(&lod.levels, view as u32),
                fade_levels: lod.view_block(&lod.fade_levels, view as u32),
                fade: lod.view_block(&lod.fade, view as u32),
                caster_levels: lod.view_block(&lod.caster_levels, view as u32),
                fading: lod
                    .fading
                    .get()
                    .get(start..start + lod.words as usize)
                    .unwrap_or(&[]),
            }
        })
    };
    let occluded_view = |view: usize| {
        (from.occlusion && (view as u32) < occlusion.views).then(|| unsafe {
            let start = view * occlusion.words as usize;
            occlusion
                .occluded
                .get()
                .get(start..start + occlusion.words as usize)
                .unwrap_or(&[])
        })
    };

    // SAFETY (every slice of a column below): made between the scene's `run` and the next `frame_begin`, each
    // column's row type is the layout's, the lists' columns are batching's to write and each has one slice, and the
    // host does not write inside a call into the core.
    let (kinds, whiches, pass_flags, pass_views, layers_lo, layers_hi) = unsafe {
        (
            pass_table.column(Pass::kind),
            pass_table.column(Pass::which),
            pass_table.column(Pass::flags),
            pass_table.column(Pass::view),
            pass_table.column(Pass::layer_mask_lo),
            pass_table.column(Pass::layer_mask_hi),
        )
    };
    let (levels, hidden, fade_levels, caster_levels, fade) = unsafe {
        (
            input_table.column(ViewInputs::levels),
            input_table.column(ViewInputs::hidden),
            input_table.column(ViewInputs::fade_levels),
            input_table.column(ViewInputs::caster_levels),
            input_table.column(ViewInputs::fade),
        )
    };

    // 1. Is anything new? The pass rows against last frame's, which are kept as they are read; then the view inputs.
    let mut same = state.ran && shape == state.shape && rows >= state.rows as usize;
    for (pass, kept) in state.passes[..pass_count].iter_mut().enumerate() {
        let row = PassRow {
            kind: kinds[pass],
            which: whiches[pass],
            flags: pass_flags[pass],
            view: pass_views[pass],
            layers: u32::from(layers_lo[pass]) | u32::from(layers_hi[pass]) << 16,
        };
        same &= *kept == row;
        *kept = row;
    }
    let slots = view_count * vis_slots;
    let inputs = Block {
        levels: &levels[..slots],
        hidden: &hidden[..slots],
        fade_levels: &fade_levels[..slots],
        caster_levels: &caster_levels[..slots],
        fade: &fade[..slots],
    };
    let written = scene.written(DRAWABLES);
    let batches_written = scene.written(BATCHES);
    // A static block shown, hidden, faded or freed changes what its rows list without a write of the rows (rule 4).
    // Its block row is compared with what last frame's lists read (`copies::Blocks`): one whose rule columns are the
    // same (its bounds written at a render-origin move, its caster texel) changes nothing; one that differs has its
    // rows asked again, and no other row (task D24b). A block table read whole has every row walked.
    let blocks_written = scene.written(STATIC_BLOCKS);
    // SAFETY: read inside the `plan` that published them.
    let (written_rows, written_masks, batch_rows_written, freed_rows, block_rows_written, freed_blocks) = unsafe {
        (
            written.rows(),
            written.masks(),
            batches_written.rows(),
            written.freed(),
            blocks_written.rows(),
            blocks_written.freed(),
        )
    };
    let quiet = |written: &crate::scene::Written| {
        // SAFETY: as above.
        written.count() == 0 && !written.whole && unsafe { written.freed() }.is_empty()
    };
    // The rule columns: the drawable table's, the batch table's and the static block table's.
    // SAFETY: as above.
    let blocks = scene.static_blocks();
    let columns = unsafe {
        Columns {
            flags: &drawables.column(Drawable::flags)[..rows],
            layer_mask: &drawables.column(Drawable::layer_mask)[..rows],
            vis_slot: &drawables.column(Drawable::vis_slot)[..rows],
            sort_id: &drawables.column(Drawable::sort_id)[..rows],
            level_batch: &drawables.column(Drawable::level_batch)[..rows],
            caster_batch: &drawables.column(Drawable::caster_batch)[..rows],
            block: &drawables.column(Drawable::block)[..rows],
            batch_flags: &batches.column(Batch::flags)[..batch_rows],
            fade_batch: &batches.column(Batch::fade_batch)[..batch_rows],
            block_flags: blocks.column(StaticBlock::flags),
            block_layers: blocks.column(StaticBlock::layer_mask),
            block_fade: blocks.column(StaticBlock::fade),
        }
    };
    let block_count = columns
        .block_flags
        .len()
        .min(columns.block_layers.len())
        .min(columns.block_fade.len());
    let blocks_kept = !blocks_written.whole && state.blocks.fits(block_count, rows);
    // The block rows the log names whose rule columns are not the ones last frame's lists read.
    let blocks_changed = if blocks_kept {
        block_rows_written
            .iter()
            .chain(freed_blocks)
            .filter(|&&block| state.blocks.differs(&columns, block as usize))
            .count()
    } else {
        0
    };
    // Whether what last frame's lists were made from is kept (`copies.rs`): then this frame's can be made from
    // them, and a frame with nothing new is told without a walk.
    let kept = same
        && state.kept
        && !written.whole
        && !batches_written.whole
        && blocks_kept
        && state.rules.len() >= rows
        && state.touched.fits(view_count.max(core_views), rows)
        && (!core || state.levels.kept && state.levels.fits(core_views, rows))
        && (!from.levels || lod.rows as usize >= rows && lod.words as usize >= words)
        && (!from.occlusion || occlusion.words as usize >= words);
    // The slots whose inputs are not last frame's, while last frame's lists stand and the slots are few; the copy
    // of last frame's takes them once the lists are made, or takes every slot here.
    let changed = if kept {
        let few = (slots / DELTA_SHARE + DELTA_FEW).min(state.changed.len());
        delta::changed_slots(
            &state.inputs.block(slots),
            &inputs,
            &mut state.changed[..few],
        )
    } else {
        None
    };
    if changed.is_none() {
        state.inputs.copy(&inputs);
    }
    // The rows whose inputs from the core's stages are not last frame's, by view, into the rows to ask.
    let mut differ = 0u32;
    if changed.is_some() {
        state.touched.clear(words);
        if core {
            for view in 0..core_views {
                let (levels_now, occluded_now) = (level_view(view), occluded_view(view));
                if levels_now.is_none() && occluded_now.is_none() {
                    continue;
                }
                differ += state.levels.differ(
                    view,
                    levels_now.as_ref(),
                    occluded_now,
                    rows,
                    state.touched.view_mut(view, words),
                );
            }
        }
    }
    same = changed == Some(0)
        && differ == 0
        && blocks_changed == 0
        && rows == state.rows as usize
        && quiet(&written)
        && quiet(&batches_written)
        && !state.any_moved;

    if same {
        // Nothing new: last frame's lists and streams stand, and no range is changed.
        // (the rows flagged `changed` last frame are cleared: their flags, and no other word, are written)
        state.writes = Writes::default();
        state.log.clear();
        if state.any_changed {
            if let Some(table) = scene.pass_ranges(state.out_ranges) {
                // SAFETY: as above; the rows are the ones the last run wrote.
                let flags = unsafe { table.column_mut(PassRange::flags) };
                let ranges = &mut state.ranges[state.last][..state.out_ranges as usize];
                for (flags, range) in flags.iter_mut().zip(ranges) {
                    if range.flags & range_flags::CHANGED != 0 {
                        *flags &= !range_flags::CHANGED;
                        range.flags &= !range_flags::CHANGED;
                        state.writes.ranges += 1;
                    }
                }
            } else {
                // (what the table holds is no longer known: the next run writes every row)
                state.table_kept = false;
            }
            state.any_changed = false;
        }
        frame.stage_end(Stage::Lists, started);
        publish(state, frame, pass_count);
        return;
    }

    // 2. The rows whose streams' values changed since the last run: `world` written last frame (`prev_world` has
    //    caught up), and `world` or `params` written in this one.
    core::mem::swap(&mut state.dirty, &mut state.moved);
    state.moved.fill(0);
    let mut any_dirty = state.any_moved;
    state.any_moved = false;
    // SAFETY: as above.
    let (world, prev_world) = unsafe {
        (
            drawables.column(Drawable::world),
            drawables.column(Drawable::prev_world),
        )
    };
    for (&row, &mask) in written_rows.iter().zip(written_masks) {
        let (word, bit) = ((row >> 5) as usize, 1u32 << (row & 31));
        // `prev_world` is the matrix the row had last frame (R36), so a row written with the matrix it had did not
        // move: its entries of the streams are the same, in this frame and in the next
        let moved = mask & MOVES != 0
            && match (world.get(row as usize), prev_world.get(row as usize)) {
                (Some(now), Some(before)) => !same_bits(now, before),
                _ => true,
            };
        if moved || mask & PARAMS != 0 {
            any_dirty = true;
            if let Some(word) = state.dirty.get_mut(word) {
                *word |= bit;
            }
        }
        if moved {
            state.any_moved = true;
            if let Some(word) = state.moved.get_mut(word) {
                *word |= bit;
            }
        }
    }
    for &row in batch_rows_written {
        if let Some(mark) = state.marks.get_mut(row as usize) {
            *mark |= BATCH_WRITTEN;
        }
    }

    // 3. The lists: each pass's walk, its ranges by batch row, each range's instances in order, and what changed.
    let range_table = scene.pass_ranges(range_room as u32);
    let now = state.last ^ 1;
    let [ranges_a, ranges_b] = &mut state.ranges;
    let [placed_a, placed_b] = &mut state.placed;
    let (ranges, ranges_before, placed, placed_before) = if now == 0 {
        (ranges_a, &*ranges_b, placed_a, &*placed_b)
    } else {
        (ranges_b, &*ranges_a, placed_b, &*placed_a)
    };
    // What table 10 holds of the last run's rows, whatever this frame reads (a row the same as it is not written).
    let previous: &[Range] = if state.ran && state.table_kept {
        &ranges_before[..state.out_ranges as usize]
    } else {
        &[]
    };
    // A table read whole (a full resync, or a log that overflowed) says nothing of what changed: every range is new.
    let ranges_before = if state.ran && !written.whole && !batches_written.whole {
        &ranges_before[..state.out_ranges as usize]
    } else {
        &[]
    };
    let counts = &mut state.counts[..batch_rows];
    let marks = &mut state.marks[..batch_rows];

    // From last frame's lists, when what they were made from is kept, the batch rows were not written and few rows
    // are asked for (`delta.rs`).
    let mut built = None;
    if let Some(changed) = changed {
        let few = rows / DELTA_SHARE + DELTA_FEW;
        let dirty = if any_dirty {
            let bits = &state.dirty[..rows.div_ceil(32).min(state.dirty.len())];
            let count: u32 = bits.iter().map(|word| word.count_ones()).sum();
            // (a row past the bits reads as changed: the walk's to list)
            (count as usize <= few && bits.len() * 32 >= rows).then_some(Some(bits))
        } else {
            Some(None)
        };
        let fits = quiet(&batches_written)
            && state.ranges_left_out == 0
            && state.instances_left_out == 0
            && state.chains.fits(vis_slots, rows);
        // the rows to ask: those the log names, in every view; those of the slots whose host inputs changed, in
        // their view (beside the rows the core's stages changed, already there)
        let mut asked = differ as usize;
        if fits && dirty.is_some() {
            let named = state.touched.named_mut(words);
            for &row in written_rows.iter().chain(freed_rows) {
                copies::set(named, row as usize);
            }
            asked += written_rows.len() + freed_rows.len();
            // the rows of each block whose rule columns changed, as last frame's lists had them (a row that left or
            // joined the block this frame is named by the log)
            if blocks_changed != 0 && asked <= few {
                if !state.blocks.indexed {
                    state.blocks.index(state.rules.blocks(rows));
                }
                for &block in block_rows_written.iter().chain(freed_blocks) {
                    if asked > few {
                        break;
                    }
                    if state.blocks.differs(&columns, block as usize) {
                        asked += state.blocks.mark_rows(block as usize, named, few - asked);
                    }
                }
            }
            if changed != 0 && asked <= few {
                let kept_columns = state.rules.columns(rows, &columns, &state.blocks);
                if !state.chains.indexed {
                    state.chains.index(&kept_columns, vis_slots);
                }
                for &slot in &state.changed[..changed] {
                    let (view, slot) = (slot as usize / vis_slots, slot as usize % vis_slots);
                    let set = state.touched.view_mut(view, words);
                    let mut at = state.chains.head[slot] as usize;
                    while at != 0 && asked <= few {
                        copies::set(set, at);
                        asked += 1;
                        at = state.chains.next[at] as usize;
                    }
                }
            }
        }
        if let (Some(dirty), true) = (dirty, fits && asked <= few) {
            let kept_columns = state.rules.columns(rows, &columns, &state.blocks);
            let before_inputs = state.inputs.block(slots);
            let (rules_levels, kept_levels) = (from.levels, &state.levels);
            // a view's inputs last frame, as `core_inputs` reads this frame's
            let view_inputs = |view: u16| {
                let v = view as usize;
                let before = CoreInputs {
                    host: before_inputs.view(v, vis_slots),
                    levels: rules_levels.then(|| {
                        if level_view(v).is_some() {
                            kept_levels.row_levels(v, rows)
                        } else {
                            RowLevels::default()
                        }
                    }),
                    occluded: if occluded_view(v).is_some() {
                        kept_levels.occluded(v, words)
                    } else {
                        &[]
                    },
                };
                // SAFETY: inside the `plan` that published them.
                let now = unsafe {
                    core_inputs(
                        from,
                        inputs.view(v, vis_slots),
                        &lod,
                        &occlusion,
                        u32::from(view),
                    )
                };
                [before, now]
            };
            built = delta::run(
                &delta::Frame {
                    columns: &columns,
                    before: &kept_columns,
                    passes: &state.passes[..pass_count],
                    listing: shape.listing,
                    touched: &state.touched,
                    words,
                    inputs: &view_inputs,
                    dirty,
                    ranges: ranges_before,
                    placed: placed_before,
                    range_room,
                    instance_room,
                },
                &mut delta::Lists {
                    spans: &mut state.spans[..pass_count],
                    ranges: &mut ranges[..],
                    from: &mut state.from,
                    placed: &mut placed[..],
                    marks: &mut marks[..],
                    pieces: &mut state.pieces[..],
                },
                &mut state.listed[..instance_room],
            );
            if built.is_none() {
                for mark in marks.iter_mut() {
                    *mark &= !ROW_VALUES;
                }
            }
        }
        for &slot in &state.changed[..changed] {
            state.inputs.copy_slot(&inputs, slot as usize);
        }
    }

    let (mut range_count, mut instance_count) = (0usize, 0usize);
    let (mut ranges_left_out, mut instances_left_out) = (0u32, 0u32);
    // last frame's ranges are in the same order, so one walk of them finds each of this frame's
    let mut before = 0usize;
    let mut any_changed = false;
    // how many of `state.pieces` are this frame's: the delta's, or the walk's
    let mut pieces = 0usize;
    // and the rows the rules were asked about
    let mut asked = 0usize;
    if let Some(built) = built {
        (range_count, instance_count) = (built.ranges, built.instances);
        any_changed = built.any_changed;
        pieces = built.pieces;
        asked = built.asked;
    }
    // Or from every row: each pass's walk.
    let walked = if built.is_some() { 0 } else { pass_count };
    for pass in 0..walked {
        let row = state.passes[pass];
        let span = PassSpan {
            first_range: range_count as u32,
            ranges: 0,
            first_instance: instance_count as u32,
            instances: 0,
        };
        state.spans[pass] = span;
        let Some(rule) = shape.listing.rule(row.kind) else {
            continue;
        };
        asked += rows.saturating_sub(1);
        // The view's block of the inputs; a view without one gives every row the inputs of a row without a slot.
        let block = inputs.view(row.view as usize, vis_slots);
        // SAFETY: inside the `plan` that published them.
        let core = unsafe { core_inputs(from, block, &lod, &occlusion, u32::from(row.view)) };
        let mut sink = Sink {
            listed: &mut state.listed[..instance_room - instance_count],
            len: 0,
            left_out: 0,
            counts,
            marks,
            dirty: &state.dirty,
            low: u32::MAX,
            high: 0,
        };
        // (the proof's walk, by slot alone, while the host gives every input)
        match (rule == Rule::View, from.host_only()) {
            (true, true) => lists::view_pass(&columns, &block, &row, &mut sink),
            (true, false) => lists::view_pass(&columns, &core, &row, &mut sink),
            (false, true) => lists::casters_pass(&columns, &block, &mut sink),
            (false, false) => lists::casters_pass(&columns, &core, &mut sink),
        }
        let (listed, low, high) = (sink.len, sink.low as usize, sink.high as usize);
        instances_left_out += sink.left_out;
        if listed == 0 {
            continue;
        }

        // The pass's ranges, by batch row; each batch's count becomes where its next instance goes.
        let first_range = range_count;
        let mut at = instance_count;
        for batch in low..=high {
            let count = counts[batch];
            if count == 0 {
                continue;
            }
            if range_count == range_room {
                ranges_left_out += 1;
                instances_left_out += count;
                counts[batch] = NO_RANGE;
                continue;
            }
            ranges[range_count] = Range {
                pass: pass as u16,
                flags: u16::from(marks[batch]),
                batch: batch as u32,
                first: at as u32,
                count,
            };
            range_count += 1;
            counts[batch] = at as u32;
            at += count as usize;
        }
        // Each instance to its range, in the order the walk listed it: ascending drawable row.
        for listed in &state.listed[..listed] {
            let next = &mut counts[listed.batch as usize];
            if *next != NO_RANGE {
                placed[*next as usize] = Placed {
                    sort_id: listed.sort_id,
                    row: listed.row,
                    fade: listed.fade,
                };
                *next += 1;
            }
        }
        for batch in low..=high {
            counts[batch] = 0;
            marks[batch] &= !ROW_VALUES;
        }
        instance_count = at;

        // Each range in its order, then against last frame's.
        for (range, from) in ranges[first_range..range_count]
            .iter_mut()
            .zip(&mut state.from[first_range..range_count])
        {
            let (first, count) = (range.first as usize, range.count as usize);
            let instances = &mut placed[first..first + count];
            // rows are made in the order `sort_id` counts, so a range is seldom out of order
            if !instances.is_sorted() {
                instances.sort_unstable();
            }
            let key = (range.pass, range.batch);
            while before < ranges_before.len()
                && (ranges_before[before].pass, ranges_before[before].batch) < key
            {
                before += 1;
            }
            // (`range.flags` holds the batch's marks until here)
            let marked = range.flags as u8;
            let (mut changed, mut write) = (true, WRITE);
            *from = range.first;
            if let Some(was) = ranges_before
                .get(before)
                .filter(|was| (was.pass, was.batch) == key)
            {
                let was_first = was.first as usize;
                let kept = &placed_before[was_first..was_first + was.count as usize];
                let same = instances[..] == *kept;
                // (the same instances somewhere else are the same range to the adapter)
                changed = marked != 0 || !same;
                let rows_marked = if marked & ROW_VALUES != 0 {
                    WRITE_ROWS
                } else {
                    0
                };
                if marked & BATCH_WRITTEN != 0 {
                    // its batch's flags may say other streams: written whole
                } else if same {
                    // its entries are in the streams, here or where the range was: they are moved, not made
                    let mut runs = delta::Pieces::new(&mut state.pieces, &mut pieces);
                    runs.push(first, was_first, count, range.batch);
                    if runs.fits {
                        *from = was.first;
                        write = rows_marked;
                        if was_first == first {
                            // where it was: its bookkeeping may stay in the form it was written in
                            write |= IN_PLACE | (was.flags & BOOK);
                        }
                    }
                } else {
                    // Another membership (task B6b): the instances it kept are moved as runs from where they were
                    // and only the ones it gained are written, as in a range made from last frame's lists.
                    let start = pieces;
                    let mut runs = delta::Pieces::new(&mut state.pieces, &mut pieces);
                    delta::diff(kept, instances, was_first, first, range.batch, &mut runs);
                    let fits = runs.fits;
                    if fits {
                        write = PIECES | rows_marked;
                    } else {
                        pieces = start;
                    }
                }
            }
            any_changed |= changed;
            let rewritten = if marked & BATCH_WRITTEN != 0 {
                REWRITTEN
            } else {
                0
            };
            range.flags = write | rewritten | if changed { range_flags::CHANGED } else { 0 };
        }
        state.spans[pass].ranges = (range_count - first_range) as u32;
        state.spans[pass].instances = instance_count as u32 - span.first_instance;
    }
    for &row in batch_rows_written {
        if let Some(mark) = state.marks.get_mut(row as usize) {
            *mark = 0;
        }
    }
    // What this frame's lists were made from, for the next frame's (`copies.rs`): the rows the log names, or every
    // row when last frame's copies did not stand.
    if changed.is_some() {
        for &row in written_rows.iter().chain(freed_rows) {
            let row = row as usize;
            if row >= rows {
                continue;
            }
            if state.chains.indexed {
                let now = (columns.flags[row], columns.vis_slot[row]);
                state
                    .chains
                    .relink(row, state.rules.place(row), now, vis_slots);
            }
            if state.blocks.indexed && row < state.rules.len() {
                state
                    .blocks
                    .relink(row, state.rules.block(row), columns.block[row]);
            }
            state.rules.copy_row(&columns, row);
        }
        // (a block the log names that reads the same is copied too: it holds what it held)
        for &block in block_rows_written.iter().chain(freed_blocks) {
            state.blocks.copy_block(&columns, block as usize);
        }
        if core {
            for view in 0..core_views {
                let (levels_now, occluded_now) = (level_view(view), occluded_view(view));
                let set = state.touched.view(view, words);
                state
                    .levels
                    .copy_rows(view, levels_now.as_ref(), occluded_now, set);
            }
        }
        state.kept = true;
    } else {
        state.chains.indexed = false;
        state.blocks.indexed = false;
        state.blocks.copy_all(&columns);
        let fits = state.rules.len() >= rows;
        if fits {
            state.rules.copy_all(&columns, state.rows as usize);
        }
        let levels_fit = !core || state.levels.fits(core_views, rows);
        if core && levels_fit {
            for view in 0..core_views {
                let (levels_now, occluded_now) = (level_view(view), occluded_view(view));
                state
                    .levels
                    .copy_view(view, levels_now.as_ref(), occluded_now);
            }
            state.levels.kept = true;
        }
        state.kept = fits && levels_fit;
    }
    state.rows = rows as u32;
    // Table 10: the ranges as the host reads them; a row that holds what it held is not written again.
    let mut table_rows = 0u32;
    let table_held = range_table.is_some();
    if let Some(table) = range_table {
        // SAFETY: as above; `range_count` is at most the rows the accessor holds.
        let (passes, flags, batch, first, count) = unsafe {
            (
                table.column_mut(PassRange::pass),
                table.column_mut(PassRange::flags),
                table.column_mut(PassRange::batch),
                table.column_mut(PassRange::first),
                table.column_mut(PassRange::count),
            )
        };
        for (at, range) in ranges[..range_count].iter().enumerate() {
            let published = range.flags & !PRIVATE;
            if previous.get(at).is_some_and(|was| {
                (
                    was.pass,
                    was.flags & !PRIVATE,
                    was.batch,
                    was.first,
                    was.count,
                ) == (range.pass, published, range.batch, range.first, range.count)
            }) {
                continue;
            }
            passes[at] = range.pass;
            flags[at] = published;
            batch[at] = range.batch;
            first[at] = range.first;
            count[at] = range.count;
            table_rows += 1;
        }
    }
    state.table_kept = table_held;
    frame.stage_end(Stage::Lists, started);

    // 4. The streams of the ranges that are new, changed or moved.
    let started = frame.now_micros();
    if let Some(table) = scene.instances(instance_room as u32) {
        // SAFETY: as above.
        let (source, mut out) = unsafe {
            (
                streams::Source {
                    world: &drawables.column(Drawable::world)[..rows],
                    prev_world: &drawables.column(Drawable::prev_world)[..rows],
                    params: &drawables.column(Drawable::params)[..rows],
                },
                streams::Streams {
                    world: table.column_mut(Instance::inst_world),
                    prev: table.column_mut(Instance::inst_prev),
                    fade: table.column_mut(Instance::inst_fade),
                    st: table.column_mut(Instance::inst_st),
                    row: table.column_mut(Instance::inst_row),
                    from: table.column_mut(Instance::inst_from),
                    run: table.column_mut(Instance::inst_run),
                    log: &mut state.log,
                },
            )
        };
        // the entries that hold last frame's instances somewhere else first: a write below may land on what they were
        let pieces = &state.pieces[..pieces];
        streams::shift_pieces(&mut out, pieces, columns.batch_flags);
        // the instances new in a range whose membership changed
        for piece in pieces.iter().filter(|piece| piece.from == streams::NEW) {
            let (first, count) = (piece.to as usize, piece.count as usize);
            let flags = columns.batch_flags[piece.batch as usize];
            let (fades, lightmapped) = (
                flags & batch_flags::FADE != 0,
                flags & batch_flags::LIGHTMAP != 0,
            );
            let instances = &placed[first..first + count];
            streams::write(&mut out, &source, instances, first, fades, lightmapped);
        }
        for range in &mut ranges[..range_count] {
            let write = range.flags & (WRITE | WRITE_ROWS);
            range.flags &= !PIECES;
            if write == 0 {
                continue;
            }
            range.flags &= !(WRITE | WRITE_ROWS);
            let (first, count) = (range.first as usize, range.count as usize);
            let flags = columns.batch_flags[range.batch as usize];
            let instances = &placed[first..first + count];
            let lightmapped = flags & batch_flags::LIGHTMAP != 0;
            if write & WRITE != 0 {
                let fades = flags & batch_flags::FADE != 0;
                streams::write(&mut out, &source, instances, first, fades, lightmapped);
            } else {
                streams::write_rows(
                    &mut out,
                    &source,
                    instances,
                    first,
                    lightmapped,
                    &state.dirty,
                );
            }
        }
        // For the adapter: which entries of each changed range hold the values they had (revision 4). Last frame's
        // ranges are in the same order, so one walk of them finds each one's.
        let mut before = 0usize;
        for range in &mut ranges[..range_count] {
            let rewritten = range.flags & REWRITTEN != 0;
            let (in_place, book) = (range.flags & IN_PLACE != 0, range.flags & BOOK != 0);
            range.flags &= !(REWRITTEN | IN_PLACE | BOOK);
            if range.flags & range_flags::CHANGED == 0 {
                // (not read this frame: what it holds stands while the range stays where it is)
                if in_place && book {
                    range.flags |= BOOK;
                }
                continue;
            }
            if in_place && !rewritten {
                // last frame's instances where they were: the form whose chunks are written as they change
                let first = range.first as usize;
                let now = &placed[first..first + range.count as usize];
                streams::carry_in_place(&mut out, now, first, &state.dirty, &mut state.book, book);
                range.flags |= BOOK;
                continue;
            }
            let key = (range.pass, range.batch);
            while before < ranges_before.len()
                && (ranges_before[before].pass, ranges_before[before].batch) < key
            {
                before += 1;
            }
            let had = match ranges_before.get(before) {
                Some(was) if (was.pass, was.batch) == key => {
                    let first = was.first as usize;
                    placed_before
                        .get(first..first + was.count as usize)
                        .unwrap_or(&[])
                }
                _ => &[],
            };
            let first = range.first as usize;
            let now = &placed[first..first + range.count as usize];
            streams::carry(&mut out, now, had, first, &state.dirty, rewritten);
        }
    }
    state.writes = Writes {
        ranges: table_rows,
        asked: asked as u32,
        ..state.log.publish()
    };
    frame.stage_end(Stage::Streams, started);

    state.last = now;
    state.ran = true;
    state.shape = shape;
    state.out_ranges = range_count as u32;
    state.out_instances = instance_count as u32;
    state.ranges_left_out = ranges_left_out;
    state.instances_left_out = instances_left_out;
    state.any_changed = any_changed;
    // a list cut short is said, by name with the count, once (the module's notes, "Capacities")
    let results = &mut frame.results;
    results.push_short(short::RANGES, ranges_left_out);
    results.push_short(short::INSTANCES, instances_left_out);
    publish(state, frame, pass_count);
}

/// Publishes the run's lists: the summary's counts and [`BatchOut`].
fn publish(state: &BatchState, frame: &mut FrameContext, pass_count: usize) {
    frame.summary.range_count = state.out_ranges;
    frame.summary.instance_count = state.out_instances;
    let truncated = state.ranges_left_out != 0 || state.instances_left_out != 0;
    // SAFETY: the spans are the state's scratch, which only `reserve` (in `frame_begin`) and `run` change.
    let mut out = unsafe {
        BatchOut::new(
            state.out_ranges,
            state.out_instances,
            truncated,
            &state.spans[..pass_count],
        )
    };
    out.ranges_left_out = state.ranges_left_out;
    out.instances_left_out = state.instances_left_out;
    out.writes = state.writes;
    out.dirty = &state.log;
    frame.batch = out;
}
