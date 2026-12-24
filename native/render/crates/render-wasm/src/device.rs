//! The device's glue (`api-and-models.md` sections 5.1 and 7.3, `architecture.md` section 2.2): where the instance
//! keeps its backend, `device_attach_web`, and `texture_import`.
//!
//! **Stub (proof task P1).** Task P7a fills this file: the attach through the `requestAdapter` shim and the gate of
//! the build plan's section 3. The signatures below are what `lib.rs` calls; they stay as they are.

use render_wgpu::WgpuDevice;

/// The instance's device: none until an attach has finished, none again after a loss.
#[derive(Debug, Default)]
pub(crate) struct Slot {
    device: Option<WgpuDevice>,
}

impl Slot {
    /// The attached device, for the exports that draw.
    pub(crate) fn device_mut(&mut self) -> Option<&mut WgpuDevice> {
        self.device.as_mut()
    }
}

#[cfg(target_arch = "wasm32")]
mod web {
    use render_abi::Status;
    use render_device::DeviceError;
    use wasm_bindgen::JsValue;

    use crate::Instance;

    /// The status an export reports for a device call that was refused.
    fn status_of(error: DeviceError) -> Status {
        match error {
            DeviceError::NotImplemented => Status::NotImplemented,
            DeviceError::OutOfMemory => Status::MemoryRefused,
            _ => Status::Device,
        }
    }

    /// `device_attach_web` (class A2): hands the host's `GPUDevice`, its queue and a canvas (or `undefined`) to the
    /// backend. Attaching through wgpu is asynchronous, so the answer is a promise of the status code; the device is
    /// in the instance's slot when it resolves to `Status::Ok`.
    pub(crate) fn attach_web(device: JsValue, queue: JsValue, canvas: JsValue) -> js_sys::Promise {
        wasm_bindgen_futures::future_to_promise(async move {
            let status = match render_wgpu::web::attach(device, queue, canvas).await {
                Ok(attached) => crate::with(Status::NotInitialised, |instance| {
                    instance.device.device = Some(attached);
                    Status::Ok
                }),
                Err(error) => status_of(error),
            };
            Ok(JsValue::from(status.code()))
        })
    }

    /// `texture_import` (class A2): copies `source` (a canvas or an `ImageBitmap`) into `texture` with
    /// `copyExternalImageToTexture`.
    pub(crate) fn texture_import(_instance: &mut Instance, _texture: u32, _source: JsValue) {}
}

#[cfg(target_arch = "wasm32")]
pub(crate) use web::{attach_web, texture_import};
