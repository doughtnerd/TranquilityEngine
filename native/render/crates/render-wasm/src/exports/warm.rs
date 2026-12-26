//! The core frame's warm-up and readiness (ADR 0834; task C4b, seam T11 of `docs/plans/2026-12-core-frame.md`;
//! `architecture.md` §3.3): the host hands the core the pipeline keys a World will draw with (ADR 0080's warm sets,
//! or a new tier's) behind its loading screen, and reads the progress until the warm-up is drained (ADR 0616's
//! shaders phase). The keys are the pipeline manager's (`render_core::pipeline`), in the core frame's passes' ranges
//! (`render_core::pipeline::keys`); the manager makes them at its pace, two a frame, in the core frame's
//! `execute_frame`. The host's side is `src/engine/render/core/frame/warmWait.ts`.
//!
//! `pipeline_request` and `pipeline_stats` stay the hybrid frame's: they ask for and count the cascade pass's own
//! pipelines.

use render_core::pipeline;

use crate::{with, Status};

/// Words `warm_progress` writes.
const PROGRESS_WORDS: usize = 4;

/// `warm_request(keys_ptr, n) -> u32` (A1; C4b): asks the pipeline manager for the `n` keys at `keys_ptr` (four bytes
/// each, a little-endian `u32` of `render_core::pipeline::keys`' form: the pass in the high byte), each once however
/// often it is asked. The manager makes them in the core frames that follow, behind the visible set. Every call, with
/// `n` 0 too, starts a new wait: `warm_progress` says drained only after a frame drawn since. A key no pass owns is
/// counted failed. Returns a status: `NotInitialised` without a core, `BadArgument` for a null address with `n` above
/// 0 (nothing asked), `MemoryRefused` when the manager had no room for a key (the rest are asked; it makes more at the
/// next `frame_begin`, and asking again asks none twice), else `Ok`. Needs no device.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn warm_request(keys_ptr: u32, n: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        let Some(len) = n.checked_mul(4) else {
            return Status::BadArgument;
        };
        if keys_ptr == 0 && len > 0 {
            return Status::BadArgument;
        }
        // SAFETY: the boundary's contract (`crate::bytes`): the host wrote `n` keys at `keys_ptr` for this call.
        let keys = unsafe { crate::bytes(keys_ptr, len) };
        pipeline::warm_request(&mut i.core.pipeline, keys)
    })
    .code()
}

/// `warm_progress(out_ptr) -> u32` (A0; C4b): the warm-up's progress, four little-endian `u32` at `out_ptr`: the keys
/// asked for, those ready, those failed, and 1 when the warm-up is drained (every key asked for is ready or failed,
/// no pipeline is left to make, and a frame drawn since the last `warm_request` compiled nothing; `architecture.md`
/// §3.3), else 0. Returns a status: `NotInitialised` without a core, `BadArgument` for a null address (nothing
/// written), else `Ok`.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn warm_progress(out_ptr: u32) -> u32 {
    with(Status::NotInitialised, |i| {
        if out_ptr == 0 {
            return Status::BadArgument;
        }
        let progress = pipeline::warm_progress(&i.core.pipeline);
        let words = [
            progress.asked,
            progress.ready,
            progress.failed,
            u32::from(progress.drained),
        ];
        // SAFETY: the boundary's contract (`crate::bytes_mut`): `out_ptr` names four words of this module's memory.
        let out = unsafe { crate::bytes_mut(out_ptr, (PROGRESS_WORDS * 4) as u32) };
        for (chunk, word) in out.as_chunks_mut::<4>().0.iter_mut().zip(words) {
            *chunk = word.to_le_bytes();
        }
        Status::Ok
    })
    .code()
}
