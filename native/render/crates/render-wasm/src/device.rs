//! The device's glue (`api-and-models.md` sections 5.1 and 7.3, `architecture.md` section 2.2): where the instance
//! keeps its backend, `device_attach_web`, and `texture_import`.
//!
//! The device is the host's `GPUDevice`, the one Babylon draws with while it is the guest's host (ADR 0827, ruling
//! R14): `render_wgpu::web::attach` wraps it, and the instance keeps the backend in its [`Slot`]. Whether a device is
//! shared at all is the host's decision (`sharedDevice.ts`, behind the cascades switch of ADR 0829); this module is
//! never reached when it is not.
//!
//! **Device loss.** A lost device is dropped from the slot the next time something asks for it, so the exports that
//! draw answer "no device" until the host has attached its replacement. Every device has its own epoch
//! (`Device::epoch`), and whatever in the core keeps device ids (the GPU context, the pipeline manager, the cascades,
//! the mesh geometry) keeps the epoch they were made in beside them: the first call that hands it the replacement
//! forgets the old ids without destroying anything, and what is needed is made again on the new device as it is
//! next asked for. The meshes' bytes are not kept, so the host allocates and commits its meshes again
//! (`render_core::passes`' geometry).
//!
//! **An attach belongs to the core it began in.** `device_attach_web` resolves later; a `core_dispose` and
//! `core_init` meanwhile make another core, whose [`Slot`] has another instance number. The attach takes the number
//! when it starts and lands only in a slot that still has it ([`Slot::land`]): a stale attach resolves to
//! `NotInitialised`, as one whose core was disposed, and attaches nothing.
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
//!
//! **The null build** (seam T15; the `null-device` feature, off by default). The same module over
//! `render_null::NullDevice`, so TypeScript unit tests run the core and read its draw log (`draw_log`, F10): the
//! device is attached by [`device_attach_null`] (no `GPUDevice`), never lost, and `device_attach_web` answers
//! `NotImplemented`. In the default build `device_attach_null` answers `NotImplemented` and nothing else here
//! changes. [`Backend`], [`DEFAULT_IMPORT_SLOTS`] and [`reserve_import_slots`] are what the other glue files name in
//! place of the backend's own type, so they build the same over either device.

use core::sync::atomic::{AtomicU32, Ordering};

use render_abi::Status;
use render_device::DeviceResult;

/// The device the module draws with: the wgpu backend, or the null device in the null build.
#[cfg(not(feature = "null-device"))]
pub(crate) type Backend = render_wgpu::WgpuDevice;
/// The device the module draws with: the wgpu backend, or the null device in the null build.
#[cfg(feature = "null-device")]
pub(crate) type Backend = render_null::NullDevice;

/// The import slots there are while `Capacities.import_slots` is 0: the wgpu backend's default, in both builds.
pub(crate) const DEFAULT_IMPORT_SLOTS: u32 = render_wgpu::DEFAULT_IMPORT_SLOTS;

/// Grows `device`'s import slot list to `capacity` (the wgpu backend's `reserve_import_slots`). The null device's
/// slots grow as they are imported into: nothing to do.
#[cfg(not(feature = "null-device"))]
pub(crate) fn reserve_import_slots(device: &mut Backend, capacity: u32) -> DeviceResult<()> {
    device.reserve_import_slots(capacity)
}

/// Grows `device`'s import slot list to `capacity` (the wgpu backend's `reserve_import_slots`). The null device's
/// slots grow as they are imported into: nothing to do.
#[cfg(feature = "null-device")]
pub(crate) fn reserve_import_slots(_device: &mut Backend, _capacity: u32) -> DeviceResult<()> {
    Ok(())
}

/// Whether the browser reported `device` lost. The null device never is.
#[cfg(not(feature = "null-device"))]
fn is_lost(device: &Backend) -> bool {
    device.is_lost()
}

/// Whether the browser reported `device` lost. The null device never is.
#[cfg(feature = "null-device")]
fn is_lost(_device: &Backend) -> bool {
    false
}

/// The instance numbers handed out so far: each [`Slot`] takes the next.
static INSTANCES: AtomicU32 = AtomicU32::new(0);

/// The instance's device: none until an attach has finished, none again after a loss.
#[derive(Debug)]
pub(crate) struct Slot {
    device: Option<Backend>,
    /// Which core's slot this is: a number no other slot of the module has had (wrapping after 2³² cores).
    instance: u32,
}

impl Default for Slot {
    fn default() -> Self {
        Slot {
            device: None,
            instance: INSTANCES.fetch_add(1, Ordering::Relaxed).wrapping_add(1),
        }
    }
}

/// Puts `device` in `held` when the attach that made it began in instance `began` and the slot is still instance
/// `instance`; otherwise attaches nothing and answers `NotInitialised` (the core the attach began in is gone).
fn land<T>(held: &mut Option<T>, instance: u32, began: u32, device: T) -> Status {
    if instance != began {
        return Status::NotInitialised;
    }
    *held = Some(device);
    Status::Ok
}

impl Slot {
    /// The number an attach takes when it starts, to land with ([`Self::land`]).
    #[cfg_attr(
        any(not(target_arch = "wasm32"), feature = "null-device"),
        allow(dead_code)
    )]
    pub(crate) fn instance(&self) -> u32 {
        self.instance
    }

    /// An attach begun in instance `began` ends: `device` becomes the slot's when the slot is still that instance's
    /// (`Ok`); a slot of a core made since gets nothing (`NotInitialised`), and the device is dropped.
    #[cfg_attr(
        any(not(target_arch = "wasm32"), feature = "null-device"),
        allow(dead_code)
    )]
    pub(crate) fn land(&mut self, began: u32, device: Backend) -> Status {
        land(&mut self.device, self.instance, began, device)
    }

    /// The attached device, for the exports that draw. A device the browser has reported lost is dropped here.
    pub(crate) fn device_mut(&mut self) -> Option<&mut Backend> {
        if self.device.as_ref().is_some_and(is_lost) {
            self.device = None;
        }
        self.device.as_mut()
    }
}

/// `device_attach_null() -> u32` (A2; seam T15): the null build's attach. Gives the core a new
/// `render_null::NullDevice`, replacing any device it had (as an attach replaces a lost one), and returns a status:
/// `NotInitialised` before `core_init`, `Ok` in the null build, and `NotImplemented` in the default build, which has
/// no null device. Takes no `GPUDevice`: the null device is the module's own.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn device_attach_null() -> u32 {
    crate::with(Status::NotInitialised, attach_null).code()
}

#[cfg(feature = "null-device")]
fn attach_null(instance: &mut crate::Instance) -> Status {
    use render_device::{Caps, Device};
    // what a desktop's GPU has over WebGPU's least, which the host asks its adapter for (`DeviceOwner.ts`): the distance
    // field's storage textures and the many lights' ten storage buffers a stage
    let caps = Caps { max_storage_buffers: 16, texture_formats_tier1: true, ..render_null::DEFAULT_CAPS };
    let device = render_null::NullDevice::with_caps(caps);
    // the shadow plan plans the next frame on the new device (a replacement holds none of the old one's maps)
    render_core::frame::device_attached(&mut instance.core, device.epoch());
    instance.device.device = Some(device);
    Status::Ok
}

#[cfg(not(feature = "null-device"))]
fn attach_null(_instance: &mut crate::Instance) -> Status {
    Status::NotImplemented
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
    /// way, whether or not another was made since: the device lands only in the core it began in), `BadArgument` for a `device` that is not an object, a `queue` that is not its queue or a `canvas` that
    /// is not a canvas, and `Device` when the page has no WebGPU, wgpu did not end up with the given device, or the
    /// canvas already has a context of another kind.
    #[cfg(not(feature = "null-device"))]
    pub(crate) fn attach_web(device: JsValue, queue: JsValue, canvas: JsValue) -> js_sys::Promise {
        wasm_bindgen_futures::future_to_promise(async move {
            // Asked before the page is touched: a module without a core has nothing to attach to. The core's instance
            // number is taken now, so a core disposed and made again meanwhile gets nothing.
            let Some(began) = crate::with(None, |instance| Some(instance.device.instance())) else {
                return Ok(JsValue::from(Status::NotInitialised.code()));
            };
            let status = match render_wgpu::web::attach(device, queue, canvas).await {
                Ok(attached) => crate::with(Status::NotInitialised, |instance| {
                    let epoch = render_device::Device::epoch(&attached);
                    let status = instance.device.land(began, attached);
                    if status == Status::Ok {
                        // the shadow plan plans the next frame on the new device
                        render_core::frame::device_attached(&mut instance.core, epoch);
                    }
                    status
                }),
                Err(error) => status_of(error),
            };
            Ok(JsValue::from(status.code()))
        })
    }

    /// `device_attach_web` in the null build (seam T15): there is no wgpu backend to attach a `GPUDevice` to, so the
    /// promise resolves to `NotInitialised` before `core_init` and `NotImplemented` after; `device_attach_null` is
    /// the null build's attach.
    #[cfg(feature = "null-device")]
    pub(crate) fn attach_web(
        _device: JsValue,
        _queue: JsValue,
        _canvas: JsValue,
    ) -> js_sys::Promise {
        let status = crate::with(Status::NotInitialised, |_| Status::NotImplemented);
        js_sys::Promise::resolve(&JsValue::from(status.code()))
    }

    /// `texture_import` (class A2): copies `source` (a canvas or an `ImageBitmap`) into `texture` with
    /// `copyExternalImageToTexture`.
    pub(crate) fn texture_import(_instance: &mut Instance, _texture: u32, _source: JsValue) {}
}

#[cfg(target_arch = "wasm32")]
pub(crate) use web::{attach_web, status_of, texture_import};

#[cfg(test)]
mod tests {
    use super::{land, Status};
    use crate::with;

    /// The instance number of the module's core, as `device_attach_web` takes it when it starts.
    fn instance() -> Option<u32> {
        with(None, |i| Some(i.device.instance()))
    }

    #[test]
    fn an_attach_lands_only_in_the_core_it_began_in() {
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());
        let began = instance().expect("a core");

        // the same core: the device lands
        let mut held = None;
        assert_eq!(
            land(&mut held, instance().unwrap(), began, 7u32),
            Status::Ok
        );
        assert_eq!(held, Some(7));

        // disposed and made again while the attach was under way: nothing lands, the slot keeps what it had
        crate::core_dispose();
        assert_eq!(instance(), None);
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());
        let now = instance().expect("another core");
        assert_ne!(now, began, "each core's slot has its own number");
        let mut held = None;
        assert_eq!(land(&mut held, now, began, 7u32), Status::NotInitialised);
        assert_eq!(held, None);
        crate::core_dispose();
    }

    /// The slot's own landing, over the null build's device (the wgpu backend cannot be made natively).
    #[cfg(feature = "null-device")]
    #[test]
    fn a_slot_takes_a_device_only_from_an_attach_of_its_own_core() {
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());
        let began = instance().unwrap();
        let landed = with(Status::NotInitialised, |i| {
            let status = i.device.land(began, render_null::NullDevice::new());
            assert!(i.device.device_mut().is_some());
            status
        });
        assert_eq!(landed, Status::Ok);
        crate::core_dispose();
        assert_eq!(crate::core_init(0, 0), Status::Ok.code());
        let landed = with(Status::Ok, |i| {
            let status = i.device.land(began, render_null::NullDevice::new());
            assert!(i.device.device_mut().is_none(), "nothing attached");
            status
        });
        assert_eq!(landed, Status::NotInitialised);
        crate::core_dispose();
    }
}
