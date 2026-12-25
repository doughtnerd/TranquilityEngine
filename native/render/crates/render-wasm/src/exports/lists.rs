//! The draw lists' glue (task B6a, the per-view, per-pass draw lists and fade buffers; B6b, the steady state; C18, the
//! local lights' caster lists).
//!
//! The host reads the lists where the proof's lists are, the pass range list (table 10) and the instance lists (tables
//! 11 to 13) at `table_column_ptr`, and their counts in the plan summary `plan` returns. Layout revision 7
//! (`docs/plans/2026-12-render-core-stages-rev7.md` section 2) declares three exports for what has no table:
//! `local_casters` (C18's face lists), `batch_writes` and `batch_written` (B6b's written runs of the instance streams).
//!
//! **Declared, not built.** `local_casters` answers `STATUS_NOT_IMPLEMENTED` once a core exists; `batch_writes` and
//! `batch_written` answer 0 (no stream with a run, no run), which the design gives as their empty answer: a host that
//! reads them uploads each stream whole, as it does today.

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
/// stream of table 13's column `i`. 0 until B6b's reader.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn batch_writes() -> u32 {
    with(0, |_| 0)
}

/// `batch_written(stream, out_ptr) -> u32` (A0): writes the stream's runs at `out_ptr` as `[first, count]` `u32`
/// pairs, at most `BATCH_RUNS_MOST`, ascending, and returns how many. 0 until B6b's reader.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn batch_written(stream: u32, out_ptr: u32) -> u32 {
    let _ = (stream, out_ptr);
    with(0, |_| 0)
}
