//! The occlusion stage's glue (task B5's inputs and B6a's reader; layout revision 7,
//! `docs/plans/2026-12-render-core-stages-rev7.md` section 2).
//!
//! **Declared, not built.** Each export answers `STATUS_NOT_IMPLEMENTED` (the design's status for an export whose body
//! does not exist yet) once a core exists. The bodies to write: `occlusion_geometry` and `occlusion_occluder` decode an
//! `OccluderGeometry` or `Occluder` record at `desc_ptr`, make slices of the arrays it names and call
//! `render_core::occlusion::set_geometry` / `set_occluder`; `occlusion_block` writes `OcclusionOut`'s six words.

use crate::{with, Status};

/// `occlusion_geometry(id, desc_ptr) -> u32` (A1): declares mesh geometry `id` for occlusion from the
/// `OccluderGeometry` record at `desc_ptr`. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn occlusion_geometry(id: u32, desc_ptr: u32) -> u32 {
    let _ = (id, desc_ptr);
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}

/// `occlusion_occluder(id, desc_ptr) -> u32` (A1): declares occluder `id` from the `Occluder` record at `desc_ptr`.
/// Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn occlusion_occluder(id: u32, desc_ptr: u32) -> u32 {
    let _ = (id, desc_ptr);
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}

/// `occlusion_block(out_ptr) -> u32` (A0): writes six `u32` at `out_ptr`: views, rows, words, the `occluded` bit set's
/// address, tested, occluded count. Returns a status.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn occlusion_block(out_ptr: u32) -> u32 {
    let _ = out_ptr;
    with(Status::NotInitialised, |_| Status::NotImplemented).code()
}
