//! The web side of the backend (`architecture.md` section 2.2): taking the host's device, with a surface on a canvas
//! when the host gives one. The only code of the workspace's backends that touches the page's (or the worker's)
//! `navigator.gpu`; wasm32 only.
//!
//! # How wgpu is given a device it did not request
//!
//! wgpu has no "adopt this `GPUDevice`" constructor: its web backend makes a device by calling
//! `navigator.gpu.requestAdapter()` and then `requestDevice()` on what that answers. So for exactly the length of
//! wgpu's one synchronous call to `requestAdapter`, `navigator.gpu` carries an own `requestAdapter` property (the
//! shim) that answers with a stand-in adapter, whose `requestDevice` answers with the host's device. wgpu makes that
//! call before its `request_adapter` returns its future, and the shim is taken off before anything is awaited, so no
//! other code on the page can meet it: nothing else runs between putting it on and taking it off. Whatever the page
//! itself had put on `navigator.gpu.requestAdapter` (a debugging tool's wrapper) is put back as it was.
//!
//! [`attach`] then checks that the device wgpu holds is the very object the host gave, and refuses otherwise.

use js_sys::{Function, Object, Promise, Reflect};
use render_device::DeviceError;
use wasm_bindgen::closure::Closure;
use wasm_bindgen::{JsCast, JsValue};

use crate::WgpuDevice;

const REQUEST_ADAPTER: &str = "requestAdapter";

fn get(object: &JsValue, key: &str) -> Option<JsValue> {
    Reflect::get(object, &JsValue::from_str(key))
        .ok()
        .filter(|value| !value.is_undefined() && !value.is_null())
}

/// Whether `device` (a `GPUDevice`) has the feature `name`: for one the pinned wgpu has no flag for.
fn has_feature(device: &JsValue, name: &str) -> bool {
    let has = || {
        let features = get(device, "features")?;
        let has: Function = get(&features, "has")?.dyn_into().ok()?;
        has.call1(&features, &JsValue::from_str(name)).ok()?.as_bool()
    };
    has().unwrap_or(false)
}

/// The page's (or the worker's) `navigator.gpu`: the object wgpu's web backend calls.
fn page_gpu() -> Option<Object> {
    let navigator = get(&js_sys::global(), "navigator")?;
    get(&navigator, "gpu").map(Object::from)
}

/// The stand-in adapter: what wgpu needs of an adapter to end up holding `device`. Its `features` and `limits` are
/// the device's own, which is what an adapter that made this device would at least have.
fn stand_in_adapter(device: &JsValue) -> Result<Object, JsValue> {
    let adapter = Object::new();
    let given = device.clone();
    let request_device = Closure::once_into_js(move |_descriptor: JsValue| -> JsValue {
        Promise::resolve(&given).into()
    });
    Reflect::set(&adapter, &"requestDevice".into(), &request_device)?;
    for key in ["features", "limits"] {
        if let Some(value) = get(device, key) {
            Reflect::set(&adapter, &key.into(), &value)?;
        }
    }
    if let Some(info) = get(device, "adapterInfo") {
        Reflect::set(&adapter, &"info".into(), &info)?;
    }
    Ok(adapter)
}

/// The shim on `navigator.gpu`, from [`Shim::put`] until it is dropped.
struct Shim {
    gpu: Object,
    /// The own `requestAdapter` property the page had put there itself, if any.
    before: Option<JsValue>,
}

impl Shim {
    fn put(gpu: Object, device: &JsValue) -> Result<Shim, JsValue> {
        let key = JsValue::from_str(REQUEST_ADAPTER);
        let before = Some(Object::get_own_property_descriptor(&gpu, &key))
            .filter(|descriptor| !descriptor.is_undefined());
        let adapter = stand_in_adapter(device)?;
        let request_adapter = Closure::once_into_js(move |_options: JsValue| -> JsValue {
            Promise::resolve(&adapter).into()
        });
        let property = Object::new();
        Reflect::set(&property, &"value".into(), &request_adapter)?;
        Reflect::set(&property, &"configurable".into(), &JsValue::TRUE)?;
        if !Reflect::define_property(&gpu, &key, &property)? {
            return Err(JsValue::UNDEFINED);
        }
        Ok(Shim { gpu, before })
    }
}

impl Drop for Shim {
    fn drop(&mut self) {
        let key = JsValue::from_str(REQUEST_ADAPTER);
        // Without an own property the call reaches the browser's `GPU.prototype.requestAdapter` again.
        let _ = Reflect::delete_property(&self.gpu, &key);
        if let Some(before) = self.before.take() {
            let _ = Reflect::define_property(&self.gpu, &key, &Object::from(before));
        }
    }
}

/// Makes the backend on the host's `GPUDevice`.
///
/// `queue` is the device's queue (anything else is refused), and `canvas` an `OffscreenCanvas` or an
/// `HTMLCanvasElement` to make a surface on, or `undefined` for none (while Babylon is the host of the frame, it
/// presents). With a canvas the device has a surface, [`WgpuDevice::attached_surface`], made and not yet configured.
/// Attaching the replacement of a lost device with the same canvas makes the canvas's surface again, on the new
/// device. This runs in a worker as it does on a page: a worker has its own `navigator.gpu`.
///
/// The page's own `requestAdapter` is not called and no second device is made. wgpu's two requests are futures, so
/// this is one too; `render-wasm` turns it into the promise `device_attach_web` returns.
///
/// Refusals: [`DeviceError::BadDescriptor`] for a `device` that is not an object, a `queue` that is not its queue or
/// a `canvas` that is neither kind of canvas, and [`DeviceError::Unsupported`] where there is no `navigator.gpu`,
/// where it can't carry the shim, where wgpu ended up with anything but the given device, or where the canvas
/// already has a context of another kind.
pub async fn attach(
    device: JsValue,
    queue: JsValue,
    canvas: JsValue,
) -> Result<WgpuDevice, DeviceError> {
    let canvas = Some(canvas).filter(|canvas| !(canvas.is_undefined() || canvas.is_null()));
    // Asked before the page is touched; the surface itself is made once there is a device.
    if canvas
        .as_ref()
        .is_some_and(|canvas| crate::backend::canvas_target(canvas).is_none())
    {
        return Err(DeviceError::BadDescriptor);
    }
    if !device.is_object() {
        return Err(DeviceError::BadDescriptor);
    }
    match get(&device, "queue") {
        Some(own) if Object::is(&own, &queue) => {}
        _ => return Err(DeviceError::BadDescriptor),
    }
    let gpu = page_gpu().ok_or(DeviceError::Unsupported)?;

    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let adapter = {
        let _shim = Shim::put(gpu, &device).map_err(|_| DeviceError::Unsupported)?;
        // wgpu calls `navigator.gpu.requestAdapter()` inside this call; the future only waits for the answer. The
        // shim is dropped at the end of this block, before the first await.
        instance.request_adapter(&wgpu::RequestAdapterOptions::default())
    }
    .await
    .map_err(|_| DeviceError::Unsupported)?;
    // The descriptor goes to the stand-in adapter, which ignores it: the device exists already, with what the host
    // asked for.
    let (wgpu_device, wgpu_queue) = adapter
        .request_device(&wgpu::DeviceDescriptor::default())
        .await
        .map_err(|_| DeviceError::Unsupported)?;

    match wgpu_device.as_webgpu() {
        Some(held) if Object::is(held.as_ref(), &device) => {}
        _ => return Err(DeviceError::Unsupported),
    }
    let tier1 = has_feature(&device, "texture-formats-tier1");
    let mut attached = WgpuDevice::new(instance, adapter, wgpu_device, wgpu_queue, tier1);
    if let Some(canvas) = canvas {
        attached.attach_surface(&canvas)?;
    }
    Ok(attached)
}
