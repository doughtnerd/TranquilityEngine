// Platform-neutral wgpu renderer core: the same code runs in wasm (WebGPU) and natively (DX12/Vulkan).
use crate::scene;
use wgpu::*;

pub struct Core {
    pub device: Device,
    pub queue: Queue,
    pub format: TextureFormat,
    pub pipeline: RenderPipeline,
    ubuf: Buffer,
    vb: Buffer,
    ib: Buffer,
    inst: Buffer,
    pub depth: TextureView,
    pub size: (u32, u32),
}

fn desc_tex(format: TextureFormat, w: u32, h: u32, usage: TextureUsages) -> TextureDescriptor<'static> {
    TextureDescriptor {
        label: None,
        size: Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage,
        view_formats: &[],
        texture_binding_view_dimension: None,
    }
}
pub fn colour_desc(format: TextureFormat, w: u32, h: u32) -> TextureDescriptor<'static> {
    desc_tex(format, w, h, TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_SRC)
}

fn with_desc<R>(device: &Device, wgsl: &str, format: TextureFormat, f: impl FnOnce(&RenderPipelineDescriptor<'_>) -> R) -> R {
    let module = device.create_shader_module(ShaderModuleDescriptor {
        label: None,
        source: ShaderSource::Wgsl(wgsl.into()),
    });
    let attrs0 = vertex_attr_array![0 => Float32x3, 1 => Float32x3];
    let attrs1 = vertex_attr_array![2 => Float32x4, 3 => Float32x4];
    f(&RenderPipelineDescriptor {
        label: None,
        layout: None,
        vertex: VertexState {
            module: &module,
            entry_point: Some("vs"),
            compilation_options: Default::default(),
            buffers: &[
                Some(VertexBufferLayout { array_stride: 24, step_mode: VertexStepMode::Vertex, attributes: &attrs0 }),
                Some(VertexBufferLayout { array_stride: 32, step_mode: VertexStepMode::Instance, attributes: &attrs1 }),
            ],
        },
        primitive: PrimitiveState { cull_mode: Some(Face::Back), ..Default::default() },
        depth_stencil: Some(DepthStencilState {
            format: TextureFormat::Depth32Float,
            depth_write_enabled: Some(true),
            depth_compare: Some(CompareFunction::Less),
            stencil: Default::default(),
            bias: Default::default(),
        }),
        multisample: Default::default(),
        fragment: Some(FragmentState {
            module: &module,
            entry_point: Some("fs"),
            compilation_options: Default::default(),
            targets: &[Some(ColorTargetState { format, blend: None, write_mask: ColorWrites::ALL })],
        }),
        multiview_mask: None,
        cache: None,
    })
}

pub fn make_pipeline(device: &Device, wgsl: &str, format: TextureFormat) -> RenderPipeline {
    with_desc(device, wgsl, format, |d| device.create_render_pipeline(d))
}

/// Needs wgpu with gfx-rs/wgpu#10438 (create_render_pipeline_async): the spike builds with it only when the clone is given.
#[cfg(feature = "async-pipelines")]
pub fn make_pipeline_async(
    device: &Device,
    wgsl: &str,
    format: TextureFormat,
) -> impl std::future::Future<Output = Result<RenderPipeline, wgpu::Error>> + 'static {
    with_desc(device, wgsl, format, |d| device.create_render_pipeline_async(d))
}

impl Core {
    pub fn new(device: Device, queue: Queue, format: TextureFormat) -> Core {
        let (w, h) = (scene::W, scene::H);
        let pipeline = make_pipeline(&device, scene::WGSL, format);
        let (verts, idx) = scene::cube();
        let inst_data = scene::instances();
        let mk = |size: usize, usage: BufferUsages| {
            device.create_buffer(&BufferDescriptor { label: None, size: size as u64, usage, mapped_at_creation: false })
        };
        let vb = mk(verts.len() * 4, BufferUsages::VERTEX | BufferUsages::COPY_DST);
        let ib = mk((idx.len() * 2 + 3) & !3, BufferUsages::INDEX | BufferUsages::COPY_DST);
        let inst = mk(inst_data.len() * 4, BufferUsages::VERTEX | BufferUsages::COPY_DST);
        let ubuf = mk(96, BufferUsages::UNIFORM | BufferUsages::COPY_DST);
        queue.write_buffer(&vb, 0, bytemuck::cast_slice(&verts));
        let mut ibytes: Vec<u8> = bytemuck::cast_slice(&idx).to_vec();
        ibytes.resize((ibytes.len() + 3) & !3, 0);
        queue.write_buffer(&ib, 0, &ibytes);
        queue.write_buffer(&inst, 0, bytemuck::cast_slice(&inst_data));
        let depth = device
            .create_texture(&desc_tex(TextureFormat::Depth32Float, w, h, TextureUsages::RENDER_ATTACHMENT))
            .create_view(&Default::default());
        Core { device, queue, format, pipeline, ubuf, vb, ib, inst, depth, size: (w, h) }
    }

    /// Draws the scene into `target`. `clear`: clear first, else keep what is there.
    pub fn draw(&self, target: &TextureView, t: f64, clear: bool, ts: Option<RenderPassTimestampWrites>, reps: u32) {
        self.draw_with(&self.pipeline, target, t, clear, ts, reps)
    }

    /// Draws with any pipeline made for this scene (its bind group is made from the pipeline's own auto layout).
    pub fn draw_with(&self, pipeline: &RenderPipeline, target: &TextureView, t: f64, clear: bool, ts: Option<RenderPassTimestampWrites>, reps: u32) {
        let bind = self.device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[BindGroupEntry { binding: 0, resource: self.ubuf.as_entire_binding() }],
        });
        let u = scene::uniforms(t, self.size.0 as f32 / self.size.1 as f32);
        self.queue.write_buffer(&self.ubuf, 0, bytemuck::cast_slice(&u));
        let mut enc = self.device.create_command_encoder(&Default::default());
        {
            let load = if clear { LoadOp::Clear(Color { r: 0.05, g: 0.07, b: 0.12, a: 1.0 }) } else { LoadOp::Load };
            let mut pass = enc.begin_render_pass(&RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: target,
                    depth_slice: None,
                    resolve_target: None,
                    ops: Operations { load, store: StoreOp::Store },
                })],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &self.depth,
                    depth_ops: Some(Operations { load: LoadOp::Clear(1.0), store: StoreOp::Store }),
                    stencil_ops: None,
                }),
                timestamp_writes: ts,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &bind, &[]);
            pass.set_vertex_buffer(0, self.vb.slice(..));
            pass.set_vertex_buffer(1, self.inst.slice(..));
            pass.set_index_buffer(self.ib.slice(..), IndexFormat::Uint16);
            for _ in 0..reps {
                pass.draw_indexed(0..36, 0, 0..scene::INSTANCES);
            }
        }
        self.queue.submit([enc.finish()]);
    }
}

pub fn depth_desc(w: u32, h: u32) -> TextureDescriptor<'static> {
    desc_tex(TextureFormat::Depth32Float, w, h, TextureUsages::RENDER_ATTACHMENT)
}
