//! The draw path, platform-free: no web-sys, no window. A platform module hands it a device, a queue and a colour
//! view; it records and submits a frame. Modes: 0 per-draw, 1 instanced, 2 indirect, 3 render bundle (per-draw).
use wgpu::*;

/// The per-draw recording, shared by a pass (mode 0) and a bundle (mode 3): state changes only where they change.
macro_rules! record_per_draw {
    ($s:expr, $e:expr) => {{
        $e.set_bind_group(0, &$s.global_bg, &[]);
        let bg = $s.draw_bg.as_ref().unwrap();
        let (mut cur_p, mut cur_m) = (u32::MAX, u32::MAX);
        for (i, d) in $s.draws.chunks_exact(2).enumerate() {
            if d[0] != cur_p { $e.set_pipeline(&$s.pipes[d[0] as usize]); cur_p = d[0]; }
            if d[1] != cur_m {
                let m = &$s.meshes[d[1] as usize];
                $e.set_vertex_buffer(0, m.vb.slice(..));
                $e.set_index_buffer(m.ib.slice(..), IndexFormat::Uint16);
                cur_m = d[1];
            }
            $e.set_bind_group(1, bg, &[i as u32 * STRIDE]);
            $e.draw_indexed(0..$s.meshes[d[1] as usize].n, 0, 0..1);
        }
    }};
}



pub const FORMAT: TextureFormat = TextureFormat::Bgra8Unorm;
const DEPTH: TextureFormat = TextureFormat::Depth32Float;
pub const NPIPE: usize = 8;
const STRIDE: u32 = 256;
const DRAW_SIZE: u64 = 80;

const MESH_ATTRS: [VertexAttribute; 2] = vertex_attr_array![0 => Float32x3, 1 => Float32x3];
const INST_ATTRS: [VertexAttribute; 5] =
    vertex_attr_array![2 => Float32x4, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4, 6 => Float32x4];

struct Mesh {
    vb: Buffer,
    ib: Buffer,
    n: u32,
}

pub struct DrawCore {
    device: Device,
    queue: Queue,
    w: u32,
    h: u32,
    pipes: Vec<RenderPipeline>,
    inst_pipes: Vec<RenderPipeline>,
    global_bg: BindGroup,
    draw_bgl: BindGroupLayout,
    draw_bg: Option<BindGroup>,
    depth: TextureView,
    offscreen: Texture,
    offscreen_view: TextureView,
    readback: Buffer,
    meshes: Vec<Mesh>,
    draws: Vec<u32>,
    indirect: Option<Buffer>,
    inst_buf: Option<Buffer>,
    inst_data: Vec<f32>,
    inst_draws: Vec<u32>,
    bundle: Option<RenderBundle>,
}

fn variant(p: usize) -> (Option<Face>, CompareFunction, Option<BlendState>) {
    (
        if p & 1 != 0 { Some(Face::Back) } else { None },
        if p & 2 != 0 { CompareFunction::LessEqual } else { CompareFunction::Less },
        if p & 4 != 0 { Some(BlendState::ALPHA_BLENDING) } else { None },
    )
}

impl DrawCore {
    pub fn new(device: Device, queue: Queue, wgsl: &str, w: u32, h: u32) -> DrawCore {
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: None,
            source: ShaderSource::Wgsl(wgsl.into()),
        });
        let buf_entry = |dynamic: bool, min: u64| BindGroupLayoutEntry {
            binding: 0,
            visibility: ShaderStages::VERTEX | ShaderStages::FRAGMENT,
            ty: BindingType::Buffer {
                ty: BufferBindingType::Uniform,
                has_dynamic_offset: dynamic,
                min_binding_size: BufferSize::new(min),
            },
            count: None,
        };
        let global_bgl = device.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &[buf_entry(false, 16)] });
        let draw_bgl = device.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &[buf_entry(true, DRAW_SIZE)] });
        let globals = device.create_buffer(&BufferDescriptor { label: None, size: 16, usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST, mapped_at_creation: false });
        queue.write_buffer(&globals, 0, bytemuck::cast_slice(&[2.0f32 / w as f32, 2.0 / h as f32, 0.0, 0.0]));
        let global_bg = device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &global_bgl,
            entries: &[BindGroupEntry { binding: 0, resource: globals.as_entire_binding() }],
        });
        let layout_draw = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&global_bgl), Some(&draw_bgl)], immediate_size: 0 });
        let layout_inst = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&global_bgl)], immediate_size: 0 });
        let mesh_layout = VertexBufferLayout { array_stride: 24, step_mode: VertexStepMode::Vertex, attributes: &MESH_ATTRS };
        let inst_layout = VertexBufferLayout { array_stride: 80, step_mode: VertexStepMode::Instance, attributes: &INST_ATTRS };
        let mk = |p: usize, inst: bool| {
            let (cull, cmp, blend) = variant(p);
            let fs = format!("fs{p}");
            let bufs_draw = [Some(mesh_layout.clone())];
            let bufs_inst = [Some(mesh_layout.clone()), Some(inst_layout.clone())];
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: None,
                layout: Some(if inst { &layout_inst } else { &layout_draw }),
                vertex: VertexState {
                    module: &module,
                    entry_point: Some(if inst { "vs_inst" } else { "vs_draw" }),
                    compilation_options: Default::default(),
                    buffers: if inst { &bufs_inst } else { &bufs_draw },
                },
                primitive: PrimitiveState { cull_mode: cull, ..Default::default() },
                depth_stencil: Some(DepthStencilState {
                    format: DEPTH,
                    depth_write_enabled: Some(true),
                    depth_compare: Some(cmp),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: Default::default(),
                fragment: Some(FragmentState {
                    module: &module,
                    entry_point: Some(&fs),
                    compilation_options: Default::default(),
                    targets: &[Some(ColorTargetState { format: FORMAT, blend, write_mask: ColorWrites::ALL })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let pipes = (0..NPIPE).map(|p| mk(p, false)).collect();
        let inst_pipes = (0..NPIPE).map(|p| mk(p, true)).collect();
        let tex = |format, usage| device.create_texture(&TextureDescriptor {
            label: None,
            size: Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format,
            usage,
            texture_binding_view_dimension: None,
            view_formats: &[],
        });
        let depth = tex(DEPTH, TextureUsages::RENDER_ATTACHMENT).create_view(&Default::default());
        let offscreen = tex(FORMAT, TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC);
        let offscreen_view = offscreen.create_view(&Default::default());
        let readback = device.create_buffer(&BufferDescriptor { label: None, size: (w * h * 4) as u64, usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ, mapped_at_creation: false });
        DrawCore { device, queue, w, h, pipes, inst_pipes, global_bg, draw_bgl, draw_bg: None, depth, offscreen, offscreen_view, readback,
            meshes: vec![], draws: vec![], indirect: None, inst_buf: None, inst_data: vec![], inst_draws: vec![], bundle: None }
    }

    pub fn add_mesh(&mut self, verts: &[f32], idx: &[u16]) {
        let vb = self.device.create_buffer(&BufferDescriptor { label: None, size: (verts.len() * 4) as u64, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false });
        self.queue.write_buffer(&vb, 0, bytemuck::cast_slice(verts));
        let mut bytes: Vec<u8> = bytemuck::cast_slice(idx).to_vec();
        while bytes.len() % 4 != 0 { bytes.push(0); }
        let ib = self.device.create_buffer(&BufferDescriptor { label: None, size: bytes.len() as u64, usage: BufferUsages::INDEX | BufferUsages::COPY_DST, mapped_at_creation: false });
        self.queue.write_buffer(&ib, 0, &bytes);
        self.meshes.push(Mesh { vb, ib, n: idx.len() as u32 });
    }

    /// `draws`: (pipeline, mesh) pairs; `uniforms`: 256 bytes a draw (a mat4 and a colour, then padding).
    pub fn set_draws(&mut self, draws: &[u32], uniforms: &[u8]) {
        self.draws = draws.to_vec();
        let ub = self.device.create_buffer(&BufferDescriptor { label: None, size: uniforms.len() as u64, usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST, mapped_at_creation: false });
        self.queue.write_buffer(&ub, 0, uniforms);
        self.draw_bg = Some(self.device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &self.draw_bgl,
            entries: &[BindGroupEntry { binding: 0, resource: BindingResource::Buffer(BufferBinding { buffer: &ub, offset: 0, size: BufferSize::new(DRAW_SIZE) }) }],
        }));
        let mut ind: Vec<u32> = Vec::with_capacity(draws.len() / 2 * 5);
        for d in draws.chunks_exact(2) {
            ind.extend_from_slice(&[self.meshes[d[1] as usize].n, 1, 0, 0, 0]);
        }
        let ib = self.device.create_buffer(&BufferDescriptor { label: None, size: (ind.len() * 4) as u64, usage: BufferUsages::INDIRECT | BufferUsages::COPY_DST, mapped_at_creation: false });
        self.queue.write_buffer(&ib, 0, bytemuck::cast_slice(&ind));
        self.indirect = Some(ib);
        self.bundle = None;
    }

    /// `draws`: (pipeline, mesh, count) triples; `data`: 20 floats an instance. The data stays in this module's memory
    /// and is written to the GPU every frame.
    pub fn set_instances(&mut self, draws: &[u32], data: &[f32]) {
        self.inst_draws = draws.to_vec();
        self.inst_data = data.to_vec();
        self.inst_buf = Some(self.device.create_buffer(&BufferDescriptor { label: None, size: (data.len() * 4) as u64, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false }));
    }

    pub fn instance_bytes(&self) -> usize { self.inst_data.len() * 4 }

    /// Record the per-draw path once into a render bundle (mode 3 replays it).
    pub fn prepare_bundle(&mut self) {
        let mut enc = self.device.create_render_bundle_encoder(&RenderBundleEncoderDescriptor {
            label: None,
            color_formats: &[Some(FORMAT)],
            depth_stencil: Some(RenderBundleDepthStencil { format: DEPTH, depth_read_only: false, stencil_read_only: false }),
            sample_count: 1,
            multiview: None,
        });
        record_per_draw!(self, enc);
        self.bundle = Some(enc.finish(&RenderBundleDescriptor { label: None }));
    }

    fn encode(&self, enc: &mut CommandEncoder, mode: u32, color: &TextureView) {
        if mode == 1 {
            self.queue.write_buffer(self.inst_buf.as_ref().unwrap(), 0, bytemuck::cast_slice(&self.inst_data));
        }
        let mut pass = enc.begin_render_pass(&RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(RenderPassColorAttachment {
                view: color,
                depth_slice: None,
                resolve_target: None,
                ops: Operations { load: LoadOp::Clear(Color { r: 0.05, g: 0.07, b: 0.1, a: 1.0 }), store: StoreOp::Store },
            })],
            depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                view: &self.depth,
                depth_ops: Some(Operations { load: LoadOp::Clear(1.0), store: StoreOp::Discard }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        match mode {
            0 => record_per_draw!(self, pass),
            1 => {
                pass.set_bind_group(0, &self.global_bg, &[]);
                let ib = self.inst_buf.as_ref().unwrap();
                let (mut cur_p, mut first) = (u32::MAX, 0u32);
                for d in self.inst_draws.chunks_exact(3) {
                    if d[0] != cur_p { pass.set_pipeline(&self.inst_pipes[d[0] as usize]); cur_p = d[0]; }
                    let m = &self.meshes[d[1] as usize];
                    pass.set_vertex_buffer(0, m.vb.slice(..));
                    pass.set_vertex_buffer(1, ib.slice(..));
                    pass.set_index_buffer(m.ib.slice(..), IndexFormat::Uint16);
                    pass.draw_indexed(0..m.n, 0, first..first + d[2]);
                    first += d[2];
                }
            }
            2 => {
                pass.set_bind_group(0, &self.global_bg, &[]);
                let bg = self.draw_bg.as_ref().unwrap();
                let ind = self.indirect.as_ref().unwrap();
                let (mut cur_p, mut cur_m) = (u32::MAX, u32::MAX);
                for (i, d) in self.draws.chunks_exact(2).enumerate() {
                    if d[0] != cur_p { pass.set_pipeline(&self.pipes[d[0] as usize]); cur_p = d[0]; }
                    if d[1] != cur_m {
                        let m = &self.meshes[d[1] as usize];
                        pass.set_vertex_buffer(0, m.vb.slice(..));
                        pass.set_index_buffer(m.ib.slice(..), IndexFormat::Uint16);
                        cur_m = d[1];
                    }
                    pass.set_bind_group(1, bg, &[i as u32 * STRIDE]);
                    pass.draw_indexed_indirect(ind, i as u64 * 20);
                }
            }
            _ => pass.execute_bundles([self.bundle.as_ref().unwrap()]),
        }
    }

    /// Encode a frame into `color` and submit it.
    pub fn frame(&self, mode: u32, color: &TextureView) {
        let mut enc = self.device.create_command_encoder(&Default::default());
        self.encode(&mut enc, mode, color);
        self.queue.submit([enc.finish()]);
    }

    /// Draw a frame to the offscreen texture and copy it into the readback buffer (tightly packed rows).
    pub fn capture(&self, mode: u32) {
        let mut enc = self.device.create_command_encoder(&Default::default());
        self.encode(&mut enc, mode, &self.offscreen_view);
        enc.copy_texture_to_buffer(
            TexelCopyTextureInfo { texture: &self.offscreen, mip_level: 0, origin: Origin3d::ZERO, aspect: TextureAspect::All },
            TexelCopyBufferInfo { buffer: &self.readback, layout: TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(self.w * 4), rows_per_image: Some(self.h) } },
            Extent3d { width: self.w, height: self.h, depth_or_array_layers: 1 },
        );
        self.queue.submit([enc.finish()]);
    }

    pub fn prepare_bundle_if(&mut self, mode: u32) { if mode == 3 { self.prepare_bundle() } }
    pub fn frame_offscreen(&self, mode: u32) {
        let mut enc = self.device.create_command_encoder(&Default::default());
        self.encode(&mut enc, mode, &self.offscreen_view);
        self.queue.submit([enc.finish()]);
    }

    pub fn present(&self, f: SurfaceTexture) { self.queue.present(f) }
    pub fn readback_buffer(&self) -> Buffer { self.readback.clone() }
    pub fn device(&self) -> &Device { &self.device }
    pub fn size(&self) -> (u32, u32) { (self.w, self.h) }
}

