//! The draw lists' glue (task B6a, the per-view, per-pass draw lists and fade buffers; B6b, the steady state; C18, the
//! local lights' caster lists; B7, the written runs).
//!
//! The host reads the lists where the proof's lists are, the pass range list (table 10) and the instance lists (tables
//! 11 to 13) at `table_column_ptr`, and their counts in the plan summary `plan` returns. Layout revision 7
//! (`docs/plans/2026-12-render-core-stages-rev7.md` section 2) declares three exports for what has no table:
//! `local_casters` (C18's face lists), `batch_writes` and `batch_written` (B6b's written runs of the instance streams).
//!
//! **The written runs (task B7).** `batch_writes` and `batch_written` read what batching published for the frame
//! (`BatchOut::written`): from `plan` to the next `frame_begin`, which forgets them. Before the first `plan`, on a
//! frame `plan` skipped and on a frame that wrote nothing, no stream has a run. The stream numbers are table 13's
//! columns, in order (0 `inst_world` to 6 `inst_run`); the matrices share their runs, as `inst_from` and `inst_run` do.
//!
//! **Declared, not built.** `local_casters` answers `STATUS_NOT_IMPLEMENTED` once a core exists.

use render_abi::tables::BATCH_RUNS_MOST;
use render_core::batch::{BatchOut, Stream, Written};

use crate::{with, Status};

/// `local_casters(out_ptr) -> u32` (A0): writes ten `u32` at `out_ptr` (`LocalOut`): lights, the faces' address and
/// count, the ranges' address and count, the entries' address and count, faces, entries and ranges left out. Returns
/// a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn local_casters(out_ptr: u32) -> u32 {
    let _ = out_ptr;
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}

/// `batch_writes() -> u32` (A0): a bit set of the instance streams with at least one run this frame, bit `i` the
/// stream of table 13's column `i`. 0 with no core, before the first `plan` and on a frame that wrote nothing.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn batch_writes() -> u32 {
    with(0, |i| writes(&i.core.frame.batch))
}

/// `batch_written(stream, out_ptr) -> u32` (A0): writes the stream's runs at `out_ptr` as `[first, count]` `u32`
/// pairs, at most `BATCH_RUNS_MOST`, ascending, and returns how many. 0 for a stream past table 13's columns, a null
/// address or one off a `u32` boundary, and as `batch_writes`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn batch_written(stream: u32, out_ptr: u32) -> u32 {
    let Some(stream) = stream_of(stream) else {
        return 0;
    };
    let at = out_ptr as usize as *mut u32;
    if out_ptr == 0 || !at.is_aligned() {
        return 0;
    }
    with(0, |i| {
        let runs = i.core.frame.batch.written(stream);
        // SAFETY: the boundary's contract: room for `BATCH_RUNS_MOST` pairs at `out_ptr`, which nothing else touches
        // during the call (the host's argument block, or a block it made for this).
        let out = unsafe { core::slice::from_raw_parts_mut(at, 2 * BATCH_RUNS_MOST as usize) };
        put_runs(runs, out)
    })
}

/// Table 13's column `i` as batching's stream, or `None` past them.
fn stream_of(i: u32) -> Option<Stream> {
    Stream::ALL.get(i as usize).copied()
}

/// `batch_writes`'s bit set for what a frame published.
fn writes(out: &BatchOut) -> u32 {
    let mut bits = 0;
    for (i, stream) in Stream::ALL.iter().enumerate() {
        if !out.written(*stream).is_empty() {
            bits |= 1 << i;
        }
    }
    bits
}

/// `runs` as `[first, count]` pairs into `out`, as many as fit in it and at most `BATCH_RUNS_MOST`. Returns how many.
fn put_runs(runs: &[Written], out: &mut [u32]) -> u32 {
    let n = runs.len().min(out.len() / 2).min(BATCH_RUNS_MOST as usize);
    for (k, run) in runs[..n].iter().enumerate() {
        out[2 * k] = run.first;
        out[2 * k + 1] = run.count;
    }
    n as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stream_numbers_are_table_13s_columns_in_order() {
        use render_abi::tables::Instance;
        let names: Vec<&str> = Instance::DESC.columns.iter().map(|c| c.name).collect();
        let streams: Vec<Option<Stream>> = (0..8).map(stream_of).collect();
        assert_eq!(names.len(), 7);
        assert_eq!(
            streams,
            [
                Some(Stream::World),
                Some(Stream::Prev),
                Some(Stream::Fade),
                Some(Stream::St),
                Some(Stream::Row),
                Some(Stream::From),
                Some(Stream::Run),
                None,
            ]
        );
        assert_eq!(
            names,
            [
                "inst_world",
                "inst_prev",
                "inst_fade",
                "inst_st",
                "inst_row",
                "inst_from",
                "inst_run"
            ]
        );
    }

    #[test]
    fn nothing_published_is_no_stream_and_no_run() {
        let out = BatchOut::default();
        assert_eq!(writes(&out), 0);
        let mut room = [7u32; 4];
        assert_eq!(put_runs(out.written(Stream::World), &mut room), 0);
        assert_eq!(room, [7; 4], "nothing written");
    }

    #[test]
    fn runs_are_written_as_pairs_in_their_order_and_only_as_many_as_fit() {
        let runs = [
            Written { first: 3, count: 2 },
            Written {
                first: 40,
                count: 1,
            },
            Written {
                first: 90,
                count: 17,
            },
        ];
        let mut room = [0u32; 8];
        assert_eq!(put_runs(&runs, &mut room), 3);
        assert_eq!(room, [3, 2, 40, 1, 90, 17, 0, 0]);
        let mut small = [0u32; 5];
        assert_eq!(put_runs(&runs, &mut small), 2, "two whole pairs fit");
        assert_eq!(small, [3, 2, 40, 1, 0]);
        let many = vec![Written { first: 1, count: 1 }; 80];
        let mut big = vec![0u32; 200];
        assert_eq!(put_runs(&many, &mut big), BATCH_RUNS_MOST);
    }
}
