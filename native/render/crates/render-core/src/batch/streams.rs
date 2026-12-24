//! The instance streams of one range (`proof-layouts.md` section 3.2; table 13): each instance's matrix, previous
//! matrix, fade value, lightmap rectangle and drawable row, in the range's order, in the formats the Babylon adapter
//! uploads (`MeshBatches.upload` in `meshBatches.ts`).
//!
//! Three ways to bring a range's entries up to date, from the dearest:
//!
//! - [`write`]: every entry from the drawable's columns. A stream is a column, and so is its source: the matrices of
//!   a run of instances whose drawable rows follow one another are one block copy of `world` and one of `prev_world`
//!   (rows are made in the order their `sort_id` counts, so a batch made at once is such a run); an instance on its
//!   own is two copies of 64 bytes, which the compiler writes out as loads and stores.
//! - [`write_rows`]: only the entries whose row has new values.
//! - [`shift`]: the entries as they are, from where the range was last frame. The ranges lie back to back, so one
//!   instance more or fewer in a range moves every range after it; their entries are the same values, and a block
//!   move of them is several times cheaper than gathering them from the rows again.
//!
//! Nothing here computes: every value is copied, and the scalar and the SIMD build write the same bits.

use render_abi::tables::batch_flags;

use super::{Placed, Range};

/// The drawable columns the streams copy.
pub(super) struct Source<'a> {
    pub world: &'a [[f32; 16]],
    pub prev_world: &'a [[f32; 16]],
    pub params: &'a [[f32; 16]],
}

/// The streams, each as long as the list's reserved rows.
pub(super) struct Streams<'a> {
    pub world: &'a mut [[f32; 16]],
    pub prev: &'a mut [[f32; 16]],
    pub fade: &'a mut [f32],
    pub st: &'a mut [[f32; 4]],
    pub row: &'a mut [u32],
}

/// Writes the streams of the range that starts at entry `first`, whose instances are `placed`. `fade` and `st` are
/// written only for a batch that has them (`fades`, `lightmapped`): the adapter reads neither for any other.
pub(super) fn write(
    out: &mut Streams,
    source: &Source,
    placed: &[Placed],
    first: usize,
    fades: bool,
    lightmapped: bool,
) {
    let count = placed.len();
    let rows = &mut out.row[first..first + count];
    for (to, from) in rows.iter_mut().zip(placed) {
        *to = from.row();
    }
    if fades {
        for (to, from) in out.fade[first..first + count].iter_mut().zip(placed) {
            *to = f32::from_bits(from.fade);
        }
    }
    if lightmapped {
        for (to, from) in out.st[first..first + count].iter_mut().zip(placed) {
            // vec4 0 of the row's parameters: the lightmap's scale and offset
            let params = &source.params[from.row() as usize];
            *to = [params[0], params[1], params[2], params[3]];
        }
    }
    // The matrices: a run of rows that follow one another is one block of each column, a row on its own two
    // matrices copied in place (a block copy is a call, which costs more than the 64 bytes it moves).
    let world = &mut out.world[first..first + count];
    let prev = &mut out.prev[first..first + count];
    let mut at = 0;
    while at < count {
        let start = placed[at].row() as usize;
        let mut run = 1;
        while at + run < count && placed[at + run].row() as usize == start + run {
            run += 1;
        }
        if run < BLOCK {
            for step in 0..run {
                world[at + step] = source.world[start + step];
                prev[at + step] = source.prev_world[start + step];
            }
        } else {
            world[at..at + run].copy_from_slice(&source.world[start..start + run]);
            prev[at..at + run].copy_from_slice(&source.prev_world[start..start + run]);
        }
        at += run;
    }
}

/// The shortest run of rows [`write`] copies as a block.
const BLOCK: usize = 4;

/// Writes, of a range that holds last frame's instances where they were, the entries whose row has new values:
/// its matrix, its previous matrix and (for a `lightmapped` batch) its rectangle. `dirty` has one bit a drawable
/// row; a row past its bits reads as changed. The entry's row and fade value are the ones it had.
pub(super) fn write_rows(
    out: &mut Streams,
    source: &Source,
    placed: &[Placed],
    first: usize,
    lightmapped: bool,
    dirty: &[u32],
) {
    for (at, instance) in placed.iter().enumerate() {
        let row = instance.row() as usize;
        let changed = match dirty.get(row >> 5) {
            Some(word) => word >> (row & 31) & 1 != 0,
            None => true,
        };
        if !changed {
            continue;
        }
        out.world[first + at] = source.world[row];
        out.prev[first + at] = source.prev_world[row];
        if lightmapped {
            let params = &source.params[row];
            out.st[first + at] = [params[0], params[1], params[2], params[3]];
        }
    }
}

/// Moves the entries of every range that holds last frame's instances somewhere else to where the range is now:
/// range `i` of `ranges` (this frame's, back to back in their order) was at entry `from[i]`, which is its own `first`
/// for a range that stays or is written whole. `fade` and `st` move for the batches that have them (`flags`, by batch
/// row).
///
/// The ranges that move are in the order they were in, and their old places did not overlap, nor do their new ones.
/// So the ranges that move towards the start are moved first, from the first on, and then the ranges that move
/// towards the end, from the last on: neither sweep writes over entries a later move still has to read (the entries
/// a move leaves behind belong to a range that was moved before it, or that is written whole afterwards). A run of
/// ranges that move by the same step is one block.
pub(super) fn shift(out: &mut Streams, ranges: &[Range], from: &[u32], flags: &[u16]) {
    let step_of = |at: usize| i64::from(ranges[at].first) - i64::from(from[at]);
    let one = |out: &mut Streams, at: usize| {
        let range = &ranges[at];
        let (was, to, count) = (
            from[at] as usize,
            range.first as usize,
            range.count as usize,
        );
        let of_batch = flags.get(range.batch as usize).copied().unwrap_or(0);
        if of_batch & batch_flags::FADE != 0 {
            out.fade.copy_within(was..was + count, to);
        }
        if of_batch & batch_flags::LIGHTMAP != 0 {
            out.st.copy_within(was..was + count, to);
        }
    };
    let block = |out: &mut Streams, first: usize, last: usize| {
        let (was, to) = (from[first] as usize, ranges[first].first as usize);
        let count = (ranges[last].first + ranges[last].count) as usize - to;
        out.world.copy_within(was..was + count, to);
        out.prev.copy_within(was..was + count, to);
        out.row.copy_within(was..was + count, to);
    };
    // towards the start, from the first range on
    let mut at = 0;
    while at < ranges.len() {
        let step = step_of(at);
        if step >= 0 {
            at += 1;
            continue;
        }
        let first = at;
        while at < ranges.len() && step_of(at) == step {
            one(out, at);
            at += 1;
        }
        block(out, first, at - 1);
    }
    // towards the end, from the last range on
    let mut at = ranges.len();
    while at > 0 {
        let step = step_of(at - 1);
        if step <= 0 {
            at -= 1;
            continue;
        }
        let last = at - 1;
        while at > 0 && step_of(at - 1) == step {
            one(out, at - 1);
            at -= 1;
        }
        block(out, at, last);
    }
}
