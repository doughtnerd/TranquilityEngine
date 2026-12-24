//! The Babylon seam's glue (`architecture.md` section 3.2, `api-and-models.md` section 5.5): while Babylon hosts the
//! frame, the host flushes Babylon's encoders at a seam and calls `execute_seam`, and the core submits its own
//! command buffer there. Textures both sides use are imported into slots when their identity changes.
//!
//! **The flush rule** (`architecture.md` section 3.2). Queue order is submit order, so what the core draws at a seam
//! lands between what Babylon recorded before the seam and what it records after only if Babylon's encoders are
//! submitted first. The host does that with `runSeam` (`src/engine/render/babylon/sharedDevice.ts`): it calls
//! Babylon's `flushFramebuffer()` and then the seam's export, which submits before it returns.
//!
//! **The seams** (ruling R49; `render_abi`'s `seam`). The proof has two, around Babylon's own shadow pass of the main
//! light: before it the core clears the layers it draws whole and draws the casters that stand still (or all of
//! them, for a cascade that is not cached), and after it the core draws the moving ones over what the layers hold.
//! A frame's `plan` has run before its first seam.
//!
//! **Not ready.** `execute_seam` answers `NotReady` while something a draw of the frame needs is not there yet (a
//! pipeline still being made, a mesh that is not committed, a texture that is not imported). The core then draws
//! nothing in either seam of that frame, so the host lets Babylon draw the frame's cascades whole, clear included,
//! and asks again next frame. The answer of a frame's first seam holds for its second.

use render_abi::Status;

use crate::Instance;

/// `execute_seam` (class A2): draws the core's passes of seam `seam` on the attached device, but those of the
/// cascade layers in `leave` (ruling R59), and submits them. `NoDevice` before an attach or after a loss; otherwise
/// `render_core::frame::execute_seam`'s status.
pub(crate) fn execute(instance: &mut Instance, seam: u32, leave: u32) -> Status {
    match instance.device.device_mut() {
        Some(device) => render_core::frame::execute_seam(&mut instance.core, device, seam, leave),
        None => Status::NoDevice,
    }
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
