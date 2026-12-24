//! The Babylon seam's glue (`architecture.md` section 3.2, `api-and-models.md` section 5.5): while Babylon hosts the
//! frame, the host flushes Babylon's encoders at a seam and calls `execute_seam`, and the core submits its own
//! command buffer there. Textures both sides use are imported into slots when their identity changes.
//!
//! **Stub (proof task P1).** Task P7b fills this file, calling into `render_core::passes` with the instance's
//! device. The signatures below are what `lib.rs` calls; they stay as they are.

use render_abi::Status;

use crate::Instance;

/// `execute_seam` (class A2): runs the core's passes of seam `seam` (the order of Babylon's frame: shadows,
/// geometry, render, post, overlay).
pub(crate) fn execute(_instance: &mut Instance, _seam: u32) -> Status {
    Status::NotImplemented
}

/// `seam_texture_import` (class A2): makes `slot` hold `texture`, a `GPUTexture` that Babylon made on the shared
/// device, described by the record at `desc` (the backend trusts it). The host calls it only when the texture a slot
/// should hold has changed.
#[cfg(target_arch = "wasm32")]
pub(crate) fn import_texture(
    _instance: &mut Instance,
    _slot: u32,
    _texture: wasm_bindgen::JsValue,
    _desc: *const u8,
) -> Status {
    Status::NotImplemented
}
