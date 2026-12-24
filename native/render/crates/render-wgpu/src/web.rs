//! The web side of the backend (`architecture.md` section 2.2): taking the host's device, and later a surface on a
//! canvas. The only module of the workspace's backends that names browser types; wasm32 only.

use render_device::DeviceError;
use wasm_bindgen::JsValue;

use crate::WgpuDevice;

/// Makes the backend on the host's `GPUDevice`.
///
/// wgpu is given the device through the `requestAdapter` shim the host installs around this call and removes after
/// it (the proof's build plan, section 3): wgpu's own `request_adapter` and `request_device` then answer with the
/// host's objects. Both are futures, so this is one too; `render-wasm` turns it into the promise
/// `device_attach_web` returns. `queue` is the device's queue, and `canvas` an `HTMLCanvasElement` or
/// `OffscreenCanvas` to make a surface on, or `undefined` for none (Babylon presents while it is the guest).
pub async fn attach(
    _device: JsValue,
    _queue: JsValue,
    _canvas: JsValue,
) -> Result<WgpuDevice, DeviceError> {
    Err(DeviceError::NotImplemented)
}
