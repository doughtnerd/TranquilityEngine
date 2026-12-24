//! The device's glue (`api-and-models.md` sections 5.1 and 7.3, `architecture.md` section 2.2): where the instance
//! keeps its backend, `device_attach_web`, and `texture_import`.
//!
//! The device is the host's `GPUDevice`, the one Babylon draws with while it is the guest's host (ADR 0827, ruling
//! R14): `render_wgpu::web::attach` wraps it, and the instance keeps the backend in its [`Slot`]. Whether a device is
//! shared at all is the host's decision (`sharedDevice.ts`, behind the cascades switch of ADR 0829); this module is
//! never reached when it is not.
//!
//! **Device loss.** A lost device is dropped from the slot the next time something asks for it, so the exports that
//! draw answer "no device" until the host has attached its replacement. Declaring the core's GPU resources again on
//! the new device is not built: an id the core kept from the old device means nothing on the new one.
//!
//! **The canvas** (proof task P8). An attach with a canvas makes the device's surface on it
//! (`WgpuDevice::attached_surface`), in a worker as on a page. Nothing in this module configures that surface or
//! draws to it yet: the core's passes are the cascades, which draw into Babylon's atlas, and while Babylon hosts the
//! frame it presents. `execute` ends the device's frame, which presents whatever a pass acquired, so the first pass
//! that draws to the surface needs no change here but a size to configure it with (an export this module does not
//! have yet).
//!
//! `texture_import` (copying a canvas or an `ImageBitmap` into a texture) is still a stub; no task of the proof
//! stage needs it yet.

use render_wgpu::WgpuDevice;

/// The instance's device: none until an attach has finished, none again after a loss.
#[derive(Debug, Default)]
pub(crate) struct Slot {
    device: Option<WgpuDevice>,
}

impl Slot {
    /// The attached device, for the exports that draw. A device the browser has reported lost is dropped here.
    pub(crate) fn device_mut(&mut self) -> Option<&mut WgpuDevice> {
        if self.device.as_ref().is_some_and(WgpuDevice::is_lost) {
            self.device = None;
        }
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
    pub(crate) fn status_of(error: DeviceError) -> Status {
        match error {
            DeviceError::NotImplemented => Status::NotImplemented,
            DeviceError::OutOfMemory => Status::MemoryRefused,
            DeviceError::BadHandle | DeviceError::BadDescriptor => Status::BadArgument,
            DeviceError::Lost
            | DeviceError::Unsupported
            | DeviceError::SurfaceOutdated
            | DeviceError::SurfaceLost
            | DeviceError::NoFrame => Status::Device,
        }
    }

    /// `device_attach_web` (class A2): hands the host's `GPUDevice`, its queue and a canvas (or `undefined`) to the
    /// backend. Attaching through wgpu is asynchronous, so the answer is a promise of the status code; the device is
    /// in the instance's slot when it resolves to `Status::Ok`. The promise never rejects.
    ///
    /// Attaching again replaces the device: that is how the host gives the core the replacement of a lost one. The
    /// backend that is dropped destroys the buffers and textures it made (never an imported texture). With a canvas
    /// (an `OffscreenCanvas` or an `HTMLCanvasElement`) the device has a surface on it, made again on the
    /// replacement when the host attaches that with the same canvas.
    ///
    /// The statuses: `NotInitialised` before `core_init` (or when the core was disposed while the attach was under
    /// way), `BadArgument` for a `device` that is not an object, a `queue` that is not its queue or a `canvas` that
    /// is not a canvas, and `Device` when the page has no WebGPU, wgpu did not end up with the given device, or the
    /// canvas already has a context of another kind.
    pub(crate) fn attach_web(device: JsValue, queue: JsValue, canvas: JsValue) -> js_sys::Promise {
        wasm_bindgen_futures::future_to_promise(async move {
            // Asked before the page is touched: a module without a core has nothing to attach to.
            if !crate::with(false, |_| true) {
                return Ok(JsValue::from(Status::NotInitialised.code()));
            }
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
pub(crate) use web::{attach_web, status_of, texture_import};
