//! The same draw path through raw web-sys WebGPU bindings (no wgpu). Comparison only: it cannot go native.
use js_sys::{JsNullable, JsString, Number};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;
use web_sys::*;

const NPIPE: usize = 8;
const STRIDE: u32 = 256;

struct Mesh {
    vb: GpuBuffer,
    ib: GpuBuffer,
    n: u32,
}

#[wasm_bindgen]
pub struct Renderer {
    device: GpuDevice,
    queue: GpuQueue,
    ctx: GpuCanvasContext,
    w: u32,
    h: u32,
    pipes: Vec<GpuRenderPipeline>,
    inst_pipes: Vec<GpuRenderPipeline>,
    global_bg: GpuBindGroup,
    draw_bgl: GpuBindGroupLayout,
    draw_bg: Option<GpuBindGroup>,
    depth: GpuTextureView,
    offscreen: GpuTexture,
    offscreen_view: GpuTextureView,
    readback: GpuBuffer,
    meshes: Vec<Mesh>,
    draws: Vec<u32>,
    offsets: Vec<u32>,
    indirect: Option<GpuBuffer>,
    inst_buf: Option<GpuBuffer>,
    inst_data: Vec<f32>,
    inst_draws: Vec<u32>,
    bundle: Option<GpuRenderBundle>,
    info: String,
}

fn err(s: &str) -> JsValue { JsValue::from_str(s) }

fn buffer(device: &GpuDevice, size: usize, usage: u32) -> GpuBuffer {
    device.create_buffer(&GpuBufferDescriptor::new_with_f64(size as f64, usage)).unwrap()
}
fn bytes<T>(s: &[T]) -> &[u8] { unsafe { std::slice::from_raw_parts(s.as_ptr() as *const u8, std::mem::size_of_val(s)) } }

// GPUBufferUsage / GPUTextureUsage bits
const MAP_READ: u32 = 1;
const COPY_SRC: u32 = 4;
const COPY_DST: u32 = 8;
const INDEX: u32 = 16;
const VERTEX: u32 = 32;
const UNIFORM: u32 = 64;
const INDIRECT: u32 = 256;
const TEX_COPY_SRC: u32 = 1;
const TEX_RENDER: u32 = 16;

fn write(queue: &GpuQueue, buf: &GpuBuffer, data: &[u8]) {
    queue.write_buffer_with_f64_and_u8_slice(buf, 0.0, data).unwrap();
}

fn buf_layout(dynamic: bool, min: f64) -> GpuBindGroupLayoutDescriptor {
    let b = GpuBufferBindingLayout::new();
    b.set_type(GpuBufferBindingType::Uniform);
    b.set_has_dynamic_offset(dynamic);
    b.set_min_binding_size(min as u32);
    let e = GpuBindGroupLayoutEntry::new(0, 3); // VERTEX | FRAGMENT
    e.set_buffer(&b);
    GpuBindGroupLayoutDescriptor::new(&[e])
}

fn vertex_layout(inst: bool) -> GpuVertexBufferLayout {
    let mut attrs = Vec::new();
    let (stride, first, n) = if inst { (80u32, 2u32, 5u32) } else { (24u32, 0u32, 2u32) };
    for k in 0..n {
        let fmt = if inst { GpuVertexFormat::Float32x4 } else { GpuVertexFormat::Float32x3 };
        let off = if inst { 16 * k } else { 12 * k };
        attrs.push(GpuVertexAttribute::new(fmt, off, first + k));
    }
    let l = GpuVertexBufferLayout::new(stride, &attrs);
    if inst { l.set_step_mode(GpuVertexStepMode::Instance); }
    l
}

macro_rules! record_per_draw {
    ($s:expr, $e:expr) => {{
        $e.set_bind_group(0, Some(&$s.global_bg));
        let bg = $s.draw_bg.as_ref().unwrap();
        let (mut cur_p, mut cur_m) = (u32::MAX, u32::MAX);
        for (i, d) in $s.draws.chunks_exact(2).enumerate() {
            if d[0] != cur_p { $e.set_pipeline(&$s.pipes[d[0] as usize]); cur_p = d[0]; }
            if d[1] != cur_m {
                let m = &$s.meshes[d[1] as usize];
                $e.set_vertex_buffer(0, Some(&m.vb));
                $e.set_index_buffer(&m.ib, GpuIndexFormat::Uint16);
                cur_m = d[1];
            }
            $e.set_bind_group_with_u32_slice_and_f64_and_dynamic_offsets_data_length(1, Some(bg), &$s.offsets, i as f64, 1).unwrap();
            $e.draw_indexed($s.meshes[d[1] as usize].n);
        }
    }};
}

#[wasm_bindgen]
impl Renderer {
    pub async fn create(canvas: HtmlCanvasElement, wgsl: String, width: u32, height: u32) -> Result<Renderer, JsValue> {
        let gpu = web_sys::window().unwrap().navigator().gpu();
        let opts = GpuRequestAdapterOptions::new();
        opts.set_power_preference(GpuPowerPreference::HighPerformance);
        let adapter: GpuAdapter = JsFuture::from(gpu.request_adapter_with_options(&opts)).await?.unwrap();
        let info = String::from("web-sys raw WebGPU");
        let device: GpuDevice = JsFuture::from(adapter.request_device()).await?;
        let queue = device.queue();
        let ctx: GpuCanvasContext = canvas.get_context("webgpu")?.ok_or(err("no webgpu context"))?.dyn_into()?;
        let cfg = GpuCanvasConfiguration::new(&device, GpuTextureFormat::Bgra8unorm);
        cfg.set_usage(TEX_RENDER);
        ctx.configure(&cfg)?;

        let module = device.create_shader_module(&GpuShaderModuleDescriptor::new(&wgsl));
        let global_bgl = device.create_bind_group_layout(&buf_layout(false, 16.0))?;
        let draw_bgl = device.create_bind_group_layout(&buf_layout(true, 80.0))?;
        let globals = buffer(&device, 16, UNIFORM | COPY_DST);
        write(&queue, &globals, bytes(&[2.0f32 / width as f32, 2.0 / height as f32, 0.0, 0.0]));
        let gb = GpuBufferBinding::new(&globals);
        let global_bg = device.create_bind_group(&GpuBindGroupDescriptor::new(&[GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &gb)], &global_bgl));
        let layout_draw = device.create_pipeline_layout(&GpuPipelineLayoutDescriptor::new(&[JsNullable::wrap(global_bgl.clone()), JsNullable::wrap(draw_bgl.clone())]));
        let layout_inst = device.create_pipeline_layout(&GpuPipelineLayoutDescriptor::new(&[JsNullable::wrap(global_bgl.clone())]));
        let mk = |p: usize, inst: bool| -> GpuRenderPipeline {
            let vs = GpuVertexState::new(&module);
            vs.set_entry_point(if inst { "vs_inst" } else { "vs_draw" });
            let mut bufs = vec![JsNullable::wrap(vertex_layout(false))]; if inst { bufs.push(JsNullable::wrap(vertex_layout(true))); }
            vs.set_buffers(&bufs);
            let target = GpuColorTargetState::new(GpuTextureFormat::Bgra8unorm);
            if p & 4 != 0 {
                let comp = GpuBlendComponent::new();
                comp.set_src_factor(GpuBlendFactor::SrcAlpha);
                comp.set_dst_factor(GpuBlendFactor::OneMinusSrcAlpha);
                comp.set_operation(GpuBlendOperation::Add);
                let comp_a = GpuBlendComponent::new();
                comp_a.set_src_factor(GpuBlendFactor::One);
                comp_a.set_dst_factor(GpuBlendFactor::OneMinusSrcAlpha);
                comp_a.set_operation(GpuBlendOperation::Add);
                target.set_blend(&GpuBlendState::new(&comp_a, &comp));
            }
            let fs = GpuFragmentState::new(&module, &[JsNullable::wrap(target)]);
            fs.set_entry_point(&format!("fs{p}"));
            let desc = GpuRenderPipelineDescriptor::new(if inst { &layout_inst } else { &layout_draw }, &vs);
            let prim = GpuPrimitiveState::new();
            prim.set_cull_mode(if p & 1 != 0 { GpuCullMode::Back } else { GpuCullMode::None });
            desc.set_primitive(&prim);
            let ds = GpuDepthStencilState::new(GpuTextureFormat::Depth32float);
            ds.set_depth_write_enabled(true);
            ds.set_depth_compare(if p & 2 != 0 { GpuCompareFunction::LessEqual } else { GpuCompareFunction::Less });
            desc.set_depth_stencil(&ds);
            desc.set_fragment(&fs);
            device.create_render_pipeline(&desc).unwrap()
        };
        let pipes = (0..NPIPE).map(|p| mk(p, false)).collect();
        let inst_pipes = (0..NPIPE).map(|p| mk(p, true)).collect();
        let tex = |format: GpuTextureFormat, usage: u32| {
            device.create_texture(&GpuTextureDescriptor::new(format, &[Number::from(width), Number::from(height)], usage)).unwrap()
        };
        let depth = tex(GpuTextureFormat::Depth32float, TEX_RENDER).create_view()?;
        let offscreen = tex(GpuTextureFormat::Bgra8unorm, TEX_RENDER | TEX_COPY_SRC);
        let offscreen_view = offscreen.create_view()?;
        let readback = buffer(&device, (width * height * 4) as usize, COPY_DST | MAP_READ);
        Ok(Renderer { device, queue, ctx, w: width, h: height, pipes, inst_pipes, global_bg, draw_bgl, draw_bg: None, depth, offscreen, offscreen_view, readback,
            meshes: vec![], draws: vec![], offsets: vec![], indirect: None, inst_buf: None, inst_data: vec![], inst_draws: vec![], bundle: None, info })
    }
    pub fn adapter_info(&self) -> String { self.info.clone() }
    pub fn instance_bytes(&self) -> u32 { (self.inst_data.len() * 4) as u32 }

    pub fn add_mesh(&mut self, verts: &[f32], idx: &[u16]) {
        let vb = buffer(&self.device, verts.len() * 4, VERTEX | COPY_DST);
        write(&self.queue, &vb, bytes(verts));
        let mut ib_bytes = bytes(idx).to_vec();
        while ib_bytes.len() % 4 != 0 { ib_bytes.push(0); }
        let ib = buffer(&self.device, ib_bytes.len(), INDEX | COPY_DST);
        write(&self.queue, &ib, &ib_bytes);
        self.meshes.push(Mesh { vb, ib, n: idx.len() as u32 });
    }

    pub fn set_draws(&mut self, draws: &[u32], uniforms: &[u8]) {
        self.draws = draws.to_vec();
        self.offsets = (0..draws.len() as u32 / 2).map(|i| i * STRIDE).collect();
        let ub = buffer(&self.device, uniforms.len(), UNIFORM | COPY_DST);
        write(&self.queue, &ub, uniforms);
        let b = GpuBufferBinding::new(&ub);
        b.set_size(80);
        self.draw_bg = Some(self.device.create_bind_group(&GpuBindGroupDescriptor::new(&[GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &b)], &self.draw_bgl)));
        let mut ind: Vec<u32> = Vec::new();
        for d in draws.chunks_exact(2) { ind.extend_from_slice(&[self.meshes[d[1] as usize].n, 1, 0, 0, 0]); }
        let ibuf = buffer(&self.device, ind.len() * 4, INDIRECT | COPY_DST);
        write(&self.queue, &ibuf, bytes(&ind));
        self.indirect = Some(ibuf);
        self.bundle = None;
    }

    pub fn set_instances(&mut self, draws: &[u32], data: &[f32]) {
        self.inst_draws = draws.to_vec();
        self.inst_data = data.to_vec();
        self.inst_buf = Some(buffer(&self.device, data.len() * 4, VERTEX | COPY_DST));
    }

    pub fn prepare(&mut self, mode: u32) {
        if mode != 3 { return; }
        let desc = GpuRenderBundleEncoderDescriptor::new(&[JsNullable::wrap(JsString::from("bgra8unorm"))]);
        desc.set_depth_stencil_format(GpuTextureFormat::Depth32float);
        let enc = self.device.create_render_bundle_encoder(&desc).unwrap();
        record_per_draw!(self, enc);
        self.bundle = Some(enc.finish());
    }

    fn encode(&self, enc: &GpuCommandEncoder, mode: u32, color: &GpuTextureView) {
        if mode == 1 { write(&self.queue, self.inst_buf.as_ref().unwrap(), bytes(&self.inst_data)); }
        let ca = GpuRenderPassColorAttachment::new_with_gpu_texture_view(GpuLoadOp::Clear, GpuStoreOp::Store, color);
        let c = GpuColorDict::new(1.0, 0.1, 0.07, 0.05);
        ca.set_clear_value_gpu_color_dict(&c);
        let da = GpuRenderPassDepthStencilAttachment::new_with_gpu_texture_view(&self.depth);
        da.set_depth_clear_value(1.0);
        da.set_depth_load_op(GpuLoadOp::Clear);
        da.set_depth_store_op(GpuStoreOp::Discard);
        let desc = GpuRenderPassDescriptor::new(&[JsNullable::wrap(ca)]);
        desc.set_depth_stencil_attachment(&da);
        let pass = enc.begin_render_pass(&desc).unwrap();
        match mode {
            0 => record_per_draw!(self, pass),
            1 => {
                pass.set_bind_group(0, Some(&self.global_bg));
                let ib = self.inst_buf.as_ref().unwrap();
                let (mut cur_p, mut first) = (u32::MAX, 0u32);
                for d in self.inst_draws.chunks_exact(3) {
                    if d[0] != cur_p { pass.set_pipeline(&self.inst_pipes[d[0] as usize]); cur_p = d[0]; }
                    let m = &self.meshes[d[1] as usize];
                    pass.set_vertex_buffer(0, Some(&m.vb));
                    pass.set_vertex_buffer(1, Some(ib));
                    pass.set_index_buffer(&m.ib, GpuIndexFormat::Uint16);
                    pass.draw_indexed_with_instance_count_and_first_index_and_base_vertex_and_first_instance(m.n, d[2], 0, 0, first);
                    first += d[2];
                }
            }
            2 => {
                pass.set_bind_group(0, Some(&self.global_bg));
                let bg = self.draw_bg.as_ref().unwrap();
                let ind = self.indirect.as_ref().unwrap();
                let (mut cur_p, mut cur_m) = (u32::MAX, u32::MAX);
                for (i, d) in self.draws.chunks_exact(2).enumerate() {
                    if d[0] != cur_p { pass.set_pipeline(&self.pipes[d[0] as usize]); cur_p = d[0]; }
                    if d[1] != cur_m {
                        let m = &self.meshes[d[1] as usize];
                        pass.set_vertex_buffer(0, Some(&m.vb));
                        pass.set_index_buffer(&m.ib, GpuIndexFormat::Uint16);
                        cur_m = d[1];
                    }
                    pass.set_bind_group_with_u32_slice_and_f64_and_dynamic_offsets_data_length(1, Some(bg), &self.offsets, i as f64, 1).unwrap();
                    pass.draw_indexed_indirect_with_f64(ind, i as f64 * 20.0);
                }
            }
            _ => pass.execute_bundles(&[self.bundle.clone().unwrap()]),
        }
        pass.end();
    }

    pub fn frame(&mut self, mode: u32) {
        let view = self.ctx.get_current_texture().unwrap().create_view().unwrap();
        let enc = self.device.create_command_encoder();
        self.encode(&enc, mode, &view);
        self.queue.submit(&[enc.finish()]);
    }

    pub async fn capture(&self, mode: u32) -> Result<Vec<u8>, JsValue> {
        let enc = self.device.create_command_encoder();
        self.encode(&enc, mode, &self.offscreen_view);
        let src = GpuTexelCopyTextureInfo::new(&self.offscreen);
        let dst = GpuTexelCopyBufferInfo::new(&self.readback);
        dst.set_bytes_per_row(self.w * 4);
        dst.set_rows_per_image(self.h);
        enc.copy_texture_to_buffer_with_u32_sequence(&src, &dst, &[Number::from(self.w), Number::from(self.h)])?;
        self.queue.submit(&[enc.finish()]);
        JsFuture::from(self.readback.map_async(1)).await?;
        let out = js_sys::Uint8Array::new(&self.readback.get_mapped_range()?.into()).to_vec();
        self.readback.unmap();
        Ok(out)
    }
}
