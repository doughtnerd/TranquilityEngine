//! The null device's draw log, for the host (ADR 0834; task F10, gap G8; seam T11 of
//! `docs/plans/2026-12-core-frame.md`): in the null build (the `null-device` feature, seam T15) the device records
//! every pass and draw (`render_null::DrawLog`), and TypeScript unit tests read it through this export, as
//! `diagnostics().draws` (`src/engine/render/core/DrawLog.ts`, F10), instead of NullEngine's.
//!
//! **The record's wire layout is task C16's** (layout revision 8, wave 1: the `draw_log(out_ptr, cap) -> count`
//! export of design row C16); this file declares the export and leaves the record to it. In the default build there
//! is no draw log, and the export answers 0.
//!
//! **A stub until F10** (seam T11): the export has its final signature and answers 0.

use crate::with;

/// `draw_log(out_ptr, cap) -> u32` (A0; F10): copies the null device's draw records since the last call, oldest
/// first, into `cap` records at `out_ptr` (each record the layout C16 declares), and returns how many it wrote; 0
/// without a core, without a null device (the default build), for a null address or `cap` 0. Allocates nothing.
/// **Until F10:** 0.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn draw_log(out_ptr: u32, cap: u32) -> u32 {
    let _ = (out_ptr, cap);
    with(0, |_| 0)
}
