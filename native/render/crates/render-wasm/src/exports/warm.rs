//! The core frame's warm-up and readiness (ADR 0834; task C4b, seam T11 of `docs/plans/2026-12-core-frame.md`;
//! `architecture.md` §3.3): the host hands the core the pipeline keys a World will draw with (ADR 0080's warm sets,
//! or a new tier's) behind its loading screen, and reads the progress until the warm-up is drained (ADR 0616's
//! shaders phase). The keys are the pipeline manager's (`render_core::pipeline`), in the core frame's passes' ranges
//! (`render_core::pipeline::keys`); the manager makes them at its pace, two a frame.
//!
//! `pipeline_request` and `pipeline_stats` stay the hybrid frame's: they ask for and count the cascade pass's own
//! pipelines.
//!
//! **Stubs until C4b** (seam T11): every export has its final signature and, with a core, answers `NotImplemented`.

use crate::{with, Status};

/// `warm_request(keys_ptr, n) -> u32` (A1; C4b): asks the pipeline manager for the `n` keys at `keys_ptr` (four bytes
/// each, a little-endian `u32` of `render_core::pipeline::keys`' form: the pass in the high byte), each once however
/// often it is asked. The manager makes them in the frames that follow, behind the visible set. Returns a status:
/// `NotInitialised` without a core, `BadArgument` for a null address with `n` above 0, `MemoryRefused` when the
/// manager has no room (it makes more at the next `frame_begin`). **Until C4b:** `NotImplemented` once a core
/// exists.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn warm_request(keys_ptr: u32, n: u32) -> u32 {
    let _ = (keys_ptr, n);
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}

/// `warm_progress(out_ptr) -> u32` (A0; C4b): the warm-up's progress, four `u32` at `out_ptr`: the keys asked for,
/// those ready, those failed, and 1 when the warm-up is drained (every key asked for is ready or failed, and a frame
/// drew that compiled nothing; `architecture.md` §3.3), else 0. Returns a status: `NotInitialised` without a core,
/// `BadArgument` for a null address (nothing written). **Until C4b:** `NotImplemented` once a core exists, nothing
/// written.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn warm_progress(out_ptr: u32) -> u32 {
    let _ = out_ptr;
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}
