// The same renderer on raw web-sys WebGPU bindings (no wgpu): the size/boot comparison and the device-sharing check.
#[path = "../../common/scene.rs"]
mod scene;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;
use web_sys::*;

fn err<T: std::fmt::Debug>(e: T) -> JsValue {
    JsValue::from_str(&format!("{e:?}"))
}
fn u8s<T>(v: &[T]) -> &[u8] {
    unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, std::mem::size_of_val(v)) }
}
fn extent(w: u32, h: u32) -> [js_sys::Number; 2] {
    [js_sys::Number::from(w), js_sys::Number::from(h)]
}
fn nn<T: wasm_bindgen::JsGeneric>(v: T) -> js_sys::JsNullable<T> {
    js_sys::JsNullable::wrap(v)
}

#[wasm_bindgen]
pub struct Renderer {
    device: GpuDevice,
    queue: GpuQueue,
    ctx: Option<GpuCanvasContext>,
    format: GpuTextureFormat,
    pipeline: GpuRenderPipeline,
    bind: GpuBindGroup,
    ubuf: GpuBuffer,
    vb: GpuBuffer,
    ib: GpuBuffer,
    inst: GpuBuffer,
    depth: GpuTextureView,
    pipelines: Vec<GpuRenderPipeline>,
}

fn pipeline_desc(device: &GpuDevice, wgsl: &str, format: GpuTextureFormat) -> GpuRenderPipelineDescriptor {
    let module = device.create_shader_module(&GpuShaderModuleDescriptor::new(wgsl));
    let vs = GpuVertexState::new(&module);
    vs.set_entry_point("vs");
    let attr = |fmt, off: u32, loc| GpuVertexAttribute::new(fmt, off, loc);
    let l0 = GpuVertexBufferLayout::new(
        24,
        &[attr(GpuVertexFormat::Float32x3, 0, 0), attr(GpuVertexFormat::Float32x3, 12, 1)],
    );
    let l1 = GpuVertexBufferLayout::new(
        32,
        &[attr(GpuVertexFormat::Float32x4, 0, 2), attr(GpuVertexFormat::Float32x4, 16, 3)],
    );
    l1.set_step_mode(GpuVertexStepMode::Instance);
    vs.set_buffers(&[nn(l0), nn(l1)]);
    let fs = GpuFragmentState::new(&module, &[nn(GpuColorTargetState::new(format))]);
    fs.set_entry_point("fs");
    let d = GpuRenderPipelineDescriptor::new_with_gpu_auto_layout_mode(GpuAutoLayoutMode::Auto, &vs);
    d.set_fragment(&fs);
    let prim = GpuPrimitiveState::new();
    prim.set_cull_mode(GpuCullMode::Back);
    d.set_primitive(&prim);
    let ds = GpuDepthStencilState::new(GpuTextureFormat::Depth32float);
    ds.set_depth_write_enabled(true);
    ds.set_depth_compare(GpuCompareFunction::Less);
    d.set_depth_stencil(&ds);
    d
}

fn buf(device: &GpuDevice, size: usize, usage: u32) -> GpuBuffer {
    device.create_buffer(&GpuBufferDescriptor::new(((size + 3) & !3) as u32, usage)).unwrap()
}

#[wasm_bindgen]
impl Renderer {
    /// `device`: a GPUDevice JavaScript made (shared); None: request our own.
    pub async fn create(canvas: Option<HtmlCanvasElement>, device: Option<GpuDevice>) -> Result<Renderer, JsValue> {
        let gpu = window().unwrap().navigator().gpu();
        let device = match device {
            Some(d) => d,
            None => {
                let o = GpuRequestAdapterOptions::new();
                o.set_power_preference(GpuPowerPreference::HighPerformance);
                let a: GpuAdapter = JsFuture::from(gpu.request_adapter_with_options(&o)).await?.dyn_into()?;
                JsFuture::from(a.request_device()).await?.dyn_into()?
            }
        };
        let queue = device.queue();
        let format = gpu.get_preferred_canvas_format();
        let ctx = match canvas {
            Some(c) => {
                let ctx: GpuCanvasContext = c.get_context("webgpu")?.ok_or("no webgpu context")?.dyn_into()?;
                let cfg = GpuCanvasConfiguration::new(&device, format);
                cfg.set_alpha_mode(GpuCanvasAlphaMode::Opaque);
                ctx.configure(&cfg).map_err(err)?;
                Some(ctx)
            }
            None => None,
        };
        let pipeline = device.create_render_pipeline(&pipeline_desc(&device, scene::WGSL, format)).map_err(err)?;
        let (verts, idx) = scene::cube();
        let inst_data = scene::instances();
        let vb = buf(&device, verts.len() * 4, 0x20 | 0x8);
        let ib = buf(&device, idx.len() * 2, 0x10 | 0x8);
        let inst = buf(&device, inst_data.len() * 4, 0x20 | 0x8);
        let ubuf = buf(&device, 96, 0x40 | 0x8);
        queue.write_buffer_with_u32_and_u8_slice(&vb, 0, u8s(&verts)).map_err(err)?;
        let mut ib_bytes = u8s(&idx).to_vec();
        ib_bytes.resize((ib_bytes.len() + 3) & !3, 0);
        queue.write_buffer_with_u32_and_u8_slice(&ib, 0, &ib_bytes).map_err(err)?;
        queue.write_buffer_with_u32_and_u8_slice(&inst, 0, u8s(&inst_data)).map_err(err)?;
        let entry = GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &GpuBufferBinding::new(&ubuf));
        let bind = device.create_bind_group(&GpuBindGroupDescriptor::new(
            &[entry],
            &pipeline.get_bind_group_layout(0),
        ));
        let dt = GpuTextureDescriptor::new(GpuTextureFormat::Depth32float, &extent(scene::W, scene::H), 0x10);
        let depth = device.create_texture(&dt).map_err(err)?.create_view().map_err(err)?;
        Ok(Renderer { device, queue, ctx, format, pipeline, bind, ubuf, vb, ib, inst, depth, pipelines: Vec::new() })
    }

    fn draw(&self, target: &GpuTextureView, t: f64, clear: bool) {
        let u = scene::uniforms(t, scene::W as f32 / scene::H as f32);
        let _ = self.queue.write_buffer_with_u32_and_u8_slice(&self.ubuf, 0, u8s(&u));
        let enc = self.device.create_command_encoder();
        let ca = GpuRenderPassColorAttachment::new_with_gpu_texture_view(
            if clear { GpuLoadOp::Clear } else { GpuLoadOp::Load },
            GpuStoreOp::Store,
            target,
        );
        if clear {
            let c = GpuColorDict::new(1.0, 0.12, 0.07, 0.05);
            ca.set_clear_value_gpu_color_dict(&c);
        }
        let da = GpuRenderPassDepthStencilAttachment::new_with_gpu_texture_view(&self.depth);
        da.set_depth_clear_value(1.0);
        da.set_depth_load_op(GpuLoadOp::Clear);
        da.set_depth_store_op(GpuStoreOp::Store);
        let pd = GpuRenderPassDescriptor::new(&[nn(ca)]);
        pd.set_depth_stencil_attachment(&da);
        let pass = enc.begin_render_pass(&pd).unwrap();
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, Some(&self.bind));
        pass.set_vertex_buffer(0, Some(&self.vb));
        pass.set_vertex_buffer(1, Some(&self.inst));
        pass.set_index_buffer(&self.ib, GpuIndexFormat::Uint16);
        pass.draw_indexed_with_instance_count(36, scene::INSTANCES);
        pass.end();
        self.queue.submit(&[enc.finish()]);
    }

    pub fn frame(&self, t: f64) -> Result<(), JsValue> {
        let ctx = self.ctx.as_ref().ok_or("no canvas")?;
        let view = ctx.get_current_texture().map_err(err)?.create_view().map_err(err)?;
        self.draw(&view, t, true);
        Ok(())
    }

    /// Draws into a GPUTexture JavaScript created on the same device (loads, does not clear).
    pub fn draw_into(&self, texture: GpuTexture, t: f64) -> Result<(), JsValue> {
        let v = texture.create_view().map_err(err)?;
        self.draw(&v, t, false);
        Ok(())
    }
}

#[cfg(feature = "extras")]
#[wasm_bindgen]
impl Renderer {
    pub fn create_pipelines(&mut self, sources: Vec<String>) -> Result<f64, JsValue> {
        let p = window().unwrap().performance().unwrap();
        let t0 = p.now();
        for s in &sources {
            self.pipelines
                .push(self.device.create_render_pipeline(&pipeline_desc(&self.device, s, self.format)).map_err(err)?);
        }
        Ok(p.now() - t0)
    }

    /// createRenderPipelineAsync for all sources at once; resolves with ms of main-thread time spent issuing.
    pub async fn create_pipelines_async(&mut self, sources: Vec<String>) -> Result<f64, JsValue> {
        let p = window().unwrap().performance().unwrap();
        let t0 = p.now();
        let futs: Vec<_> = sources
            .iter()
            .map(|s| JsFuture::from(self.device.create_render_pipeline_async(&pipeline_desc(&self.device, s, self.format))))
            .collect();
        let issue = p.now() - t0;
        for f in futs {
            self.pipelines.push(f.await?.dyn_into()?);
        }
        Ok(issue)
    }

    pub fn use_all(&self) -> js_sys::Promise {
        let enc = self.device.create_command_encoder();
        let colour = self
            .device
            .create_texture(&GpuTextureDescriptor::new(self.format, &extent(4, 4), 0x10))
            .unwrap();
        let depth = self
            .device
            .create_texture(&GpuTextureDescriptor::new(GpuTextureFormat::Depth32float, &extent(4, 4), 0x10))
            .unwrap();
        let ca = GpuRenderPassColorAttachment::new_with_gpu_texture_view(GpuLoadOp::Clear, GpuStoreOp::Store, &colour.create_view().unwrap());
        let da = GpuRenderPassDepthStencilAttachment::new_with_gpu_texture_view(&depth.create_view().unwrap());
        da.set_depth_clear_value(1.0);
        da.set_depth_load_op(GpuLoadOp::Clear);
        da.set_depth_store_op(GpuStoreOp::Discard);
        let pd = GpuRenderPassDescriptor::new(&[nn(ca)]);
        pd.set_depth_stencil_attachment(&da);
        let pass = enc.begin_render_pass(&pd).unwrap();
        for p in &self.pipelines {
            pass.set_pipeline(p);
            pass.draw_with_instance_count(3, 0);
        }
        pass.end();
        self.queue.submit(&[enc.finish()]);
        self.queue.on_submitted_work_done().unchecked_into()
    }

    pub fn pipeline_count(&self) -> usize {
        self.pipelines.len()
    }
}
