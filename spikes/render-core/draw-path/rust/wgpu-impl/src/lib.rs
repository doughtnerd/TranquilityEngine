//! wgpu in the browser: the platform module (instance, canvas surface, adapter, device, readback await) around the
//! platform-free `draw-core`. The draw path itself has no web-sys types.
use draw_core::{DrawCore, FORMAT};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Renderer {
    core: DrawCore,
    surface: wgpu::Surface<'static>,
    info: String,
}

#[wasm_bindgen]
impl Renderer {
    pub async fn create(canvas: web_sys::HtmlCanvasElement, wgsl: String, width: u32, height: u32) -> Result<Renderer, JsValue> {
        let e = |x: &dyn std::fmt::Debug| JsValue::from_str(&format!("{x:?}"));
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor { backends: wgpu::Backends::BROWSER_WEBGPU, ..wgpu::InstanceDescriptor::new_without_display_handle() });
        let surface = instance.create_surface(wgpu::SurfaceTarget::Canvas(canvas)).map_err(|x| e(&x))?;
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, force_fallback_adapter: false, compatible_surface: Some(&surface), apply_limit_buckets: false })
            .await
            .map_err(|x| e(&x))?;
        let info = format!("{:?}", adapter.get_info());
        let (device, queue) = adapter.request_device(&wgpu::DeviceDescriptor::default()).await.map_err(|x| e(&x))?;
        let mut cfg = surface.get_default_config(&adapter, width, height).ok_or_else(|| JsValue::from_str("no surface config"))?;
        cfg.format = FORMAT;
        cfg.usage = wgpu::TextureUsages::RENDER_ATTACHMENT;
        surface.configure(&device, &cfg);
        Ok(Renderer { core: DrawCore::new(device, queue, &wgsl, width, height), surface, info })
    }
    pub fn adapter_info(&self) -> String { self.info.clone() }
    pub fn add_mesh(&mut self, verts: &[f32], idx: &[u16]) { self.core.add_mesh(verts, idx) }
    pub fn set_draws(&mut self, draws: &[u32], uniforms: &[u8]) { self.core.set_draws(draws, uniforms) }
    pub fn set_instances(&mut self, draws: &[u32], data: &[f32]) { self.core.set_instances(draws, data) }
    pub fn prepare(&mut self, mode: u32) { if mode == 3 { self.core.prepare_bundle() } }
    pub fn instance_bytes(&self) -> u32 { self.core.instance_bytes() as u32 }
    pub fn frame(&mut self, mode: u32) {
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            _ => return,
        };
        let view = frame.texture.create_view(&Default::default());
        self.core.frame(mode, &view);
        self.core.present(frame);
    }
    /// Draw to the offscreen texture; resolves with the pixels (bgra8, tightly packed).
    pub async fn capture(&self, mode: u32) -> Result<Vec<u8>, JsValue> {
        self.core.capture(mode);
        let buf = self.core.readback_buffer();
        let (tx, rx) = futures_channel::oneshot::channel();
        buf.slice(..).map_async(wgpu::MapMode::Read, move |r| { let _ = tx.send(r); });
        rx.await.map_err(|_| JsValue::from_str("map cancelled"))?.map_err(|x| JsValue::from_str(&format!("{x:?}")))?;
        let out = buf.slice(..).get_mapped_range().map_err(|x| JsValue::from_str(&format!("{x:?}")))?.to_vec();
        buf.unmap();
        Ok(out)
    }
}
