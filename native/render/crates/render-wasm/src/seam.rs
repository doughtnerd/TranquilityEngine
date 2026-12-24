//! The Babylon seam's glue (`architecture.md` section 3.2, `api-and-models.md` section 5.5): while Babylon hosts the
//! frame, the host flushes Babylon's encoders at a seam and calls `execute_seam`, and the core submits its own
//! command buffer there. Textures both sides use are imported into slots when their identity changes.
//!
//! **The flush rule** (`architecture.md` section 3.2). Queue order is submit order, so what the core draws at a seam
//! lands between what Babylon recorded before the seam and what it records after only if Babylon's encoders are
//! submitted first. The host does that with `runSeam` (`src/engine/render/babylon/sharedDevice.ts`): it calls
//! Babylon's `flushFramebuffer()` and then the seam's export, which submits before it returns.
//!
//! `import_texture` is built (proof task P7a). **`execute` is a stub**: task P7b fills it, calling into
//! `render_core::passes` with the instance's device. The signatures below are what `lib.rs` calls; they stay as they
//! are.

use render_abi::Status;

use crate::Instance;

/// `execute_seam` (class A2): runs the core's passes of seam `seam` (the order of Babylon's frame: shadows,
/// geometry, render, post, overlay).
pub(crate) fn execute(_instance: &mut Instance, _seam: u32) -> Status {
    Status::NotImplemented
}

/// `seam_texture_import` (class A2): makes `slot` hold `texture`, a `GPUTexture` of the shared device that Babylon
/// samples and the core draws into. The host calls it only when the texture a slot should hold has changed.
///
/// `desc` is null (ruling R37): on the web the backend reads the size, the format, the mip levels and the uses from
/// the `GPUTexture` itself, so there is no record to trust and none is read. A pointer that is not null is refused
/// with `BadArgument`; the record a native boundary would pass has no layout yet.
///
/// The other statuses: `NoDevice` before an attach or after a loss, and `BadArgument` for a `texture` that is not a
/// `GPUTexture`, has a format the core has no name for, or a slot past the backend's last. The texture the slot held
/// before is its maker's; the core's hold on it ends, and the views the core made of it are dead.
#[cfg(target_arch = "wasm32")]
pub(crate) fn import_texture(
    instance: &mut Instance,
    slot: u32,
    texture: wasm_bindgen::JsValue,
    desc: *const u8,
) -> Status {
    use render_device::Device;

    if !desc.is_null() {
        return Status::BadArgument;
    }
    let Some(device) = instance.device.device_mut() else {
        return Status::NoDevice;
    };
    match device.texture_import(slot, &texture, None) {
        Ok(_) => Status::Ok,
        Err(error) => crate::device::status_of(error),
    }
}
