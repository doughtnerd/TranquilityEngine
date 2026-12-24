//! The instance streams of one range (`proof-layouts.md` section 3.2; table 13): each instance's matrix, previous
//! matrix, fade value, lightmap rectangle and drawable row, in the range's order, in the formats the Babylon adapter
//! uploads (`MeshBatches.upload` in `meshBatches.ts`).
//!
//! A stream is a column, and so is its source: the matrices of a run of instances whose drawable rows follow one
//! another are one block copy of `world` and one of `prev_world`. Rows are made in the order their `sort_id` counts,
//! so a batch's instances are mostly such runs. Nothing here computes: every value is copied, and the scalar and the
//! SIMD build write the same bits.

use super::Placed;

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
    // The matrices: each run of rows that follow one another is one block of each column.
    let world = &mut out.world[first..first + count];
    let prev = &mut out.prev[first..first + count];
    let mut at = 0;
    while at < count {
        let start = placed[at].row() as usize;
        let mut run = 1;
        while at + run < count && placed[at + run].row() as usize == start + run {
            run += 1;
        }
        world[at..at + run].copy_from_slice(&source.world[start..start + run]);
        prev[at..at + run].copy_from_slice(&source.prev_world[start..start + run]);
        at += run;
    }
}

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
