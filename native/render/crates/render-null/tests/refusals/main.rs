//! What the null device refuses because WebGPU refuses it: one test a rule (`render_null::Rule`), each through the
//! device's own interface, reading the rule from the log (`NullDevice::refusals`).

mod buffers;
mod groups;
mod lighting;
mod passes;
mod pipelines;
mod shaders;
mod textures;

use render_device::{
    buffer_usage, shader_stage, texture_usage, BindGroupDesc, BindGroupEntry, BindGroupId,
    BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingResource, BindingType,
    BufferDesc, BufferId, ColorAttachment, ColorLoad, ColorTarget, ComputeCommand, ComputePassDesc,
    ComputePipelineDesc, ComputePipelineId, CullMode, Device, DeviceError, DeviceResult,
    FrontFace, PassCommand, PipelineId, ReadbackDesc, ReadbackId, RenderPassDesc,
    RenderPipelineDesc, SamplerBinding, ShaderDesc, ShaderId, SurfaceId, TextureDesc, TextureDimension, TextureFormat, TextureId, TextureSampleType, TextureViewDesc,
    TextureViewDimension, TextureViewId, Topology, VertexBufferLayout,
};
use render_null::{NullDevice, Rule};

/// The answer is the error of `$rule`, and the log's last refusal says that rule.
macro_rules! refused {
    ($device:expr, $rule:expr, $call:expr) => {{
        let before = $device.refusals().len();
        let answer = $call;
        assert_eq!(answer.err(), Some($rule.error()));
        let refusals = &$device.refusals();
        assert_eq!(refusals.len(), before + 1);
        assert_eq!(refusals[before].rule, $rule);
    }};
}
pub(crate) use refused;

/// The side of [`Stage::target`].
const SIDE: u32 = 64;
const ALL_STAGES: u32 = shader_stage::VERTEX | shader_stage::FRAGMENT | shader_stage::COMPUTE;

/// A device with a shader and a colour target, and short ways to make the rest.
struct Stage {
    device: NullDevice,
    shader: ShaderId,
    /// A `SIDE` x `SIDE` `Rgba8Unorm` texture that can be drawn into and sampled, and its view.
    texture: TextureId,
    target: TextureViewId,
}

fn texture_desc() -> TextureDesc<'static> {
    TextureDesc {
        label: "texture",
        width: SIDE,
        height: SIDE,
        depth_or_layers: 1,
        mip_levels: 1,
        samples: 1,
        dimension: TextureDimension::D2,
        format: TextureFormat::Rgba8Unorm,
        usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
    }
}

const COLOR: ColorTarget = ColorTarget {
    format: TextureFormat::Rgba8Unorm,
    blend: None,
    write_mask: 0xF,
};

fn attach(view: TextureViewId) -> ColorAttachment {
    ColorAttachment {
        view,
        load: ColorLoad::Clear([0.0; 4]),
        store: true,
    }
}

fn pass<'a>(color: &'a [ColorAttachment]) -> RenderPassDesc<'a> {
    RenderPassDesc {
        label: "pass",
        color,
        depth: None,
        timestamp: None,
    }
}

fn uniform(dynamic_offset: bool, min_size: u64) -> BindingType {
    BindingType::UniformBuffer {
        dynamic_offset,
        min_size,
    }
}

fn storage(read_only: bool) -> BindingType {
    BindingType::StorageBuffer {
        read_only,
        dynamic_offset: false,
        min_size: 0,
    }
}

fn sampled(sample: TextureSampleType) -> BindingType {
    BindingType::Texture {
        sample,
        dimension: TextureViewDimension::D2,
        multisampled: false,
    }
}

const FLOAT: TextureSampleType = TextureSampleType::Float { filterable: true };
const SAMPLER: BindingType = BindingType::Sampler(SamplerBinding::Filtering);

fn whole(buffer: BufferId) -> BindingResource {
    BindingResource::Buffer {
        buffer,
        offset: 0,
        size: 0,
    }
}

fn set(index: u32, group: BindGroupId) -> PassCommand {
    PassCommand::SetBindGroup {
        index,
        group,
        offset_first: 0,
        offset_count: 0,
    }
}

fn set_compute(index: u32, group: BindGroupId) -> ComputeCommand {
    ComputeCommand::SetBindGroup {
        index,
        group,
        offset_first: 0,
        offset_count: 0,
    }
}

const DRAW: PassCommand = PassCommand::Draw {
    first_vertex: 0,
    vertex_count: 3,
    first_instance: 0,
    instance_count: 1,
};
const DISPATCH: ComputeCommand = ComputeCommand::Dispatch { x: 1, y: 1, z: 1 };

impl Stage {
    fn new() -> Self {
        let mut device = NullDevice::new();
        let shader = device
            .shader_create(&ShaderDesc {
                label: "shader",
                wgsl: "// any",
            })
            .unwrap();
        let texture = device.texture_create(&texture_desc()).unwrap();
        let target = device
            .texture_view_create(texture, &TextureViewDesc::layer("target", 0))
            .unwrap();
        Stage {
            device,
            shader,
            texture,
            target,
        }
    }

    fn buffer(&mut self, size: u64, usage: u32) -> BufferId {
        self.device
            .buffer_create(&BufferDesc {
                label: "buffer",
                size,
                usage,
            })
            .unwrap()
    }

    /// A texture of `desc` and its view of layer 0 of level 0.
    fn view(&mut self, desc: &TextureDesc<'_>) -> TextureViewId {
        let texture = self.device.texture_create(desc).unwrap();
        self.device
            .texture_view_create(texture, &TextureViewDesc::layer_mip("view", 0, 0))
            .unwrap()
    }

    /// A layout of `types` at bindings 0 up, seen from `visibility`.
    fn layout_try(
        &mut self,
        visibility: u32,
        types: &[BindingType],
    ) -> DeviceResult<BindGroupLayoutId> {
        let entries: Vec<_> = (0u32..)
            .zip(types)
            .map(|(binding, &ty)| BindGroupLayoutEntry {
                binding,
                visibility,
                ty,
            })
            .collect();
        self.device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "layout",
            entries: &entries,
        })
    }

    fn layout(&mut self, visibility: u32, types: &[BindingType]) -> BindGroupLayoutId {
        self.layout_try(visibility, types).unwrap()
    }

    /// A group of `resources` at bindings 0 up.
    fn group_try(
        &mut self,
        layout: BindGroupLayoutId,
        resources: &[BindingResource],
    ) -> DeviceResult<BindGroupId> {
        let entries: Vec<_> = (0u32..)
            .zip(resources)
            .map(|(binding, &resource)| BindGroupEntry { binding, resource })
            .collect();
        self.device.bind_group_create(&BindGroupDesc {
            label: "group",
            layout,
            entries: &entries,
        })
    }

    fn group(&mut self, layout: BindGroupLayoutId, resources: &[BindingResource]) -> BindGroupId {
        self.group_try(layout, resources).unwrap()
    }

    /// A pipeline that draws triangles into [`Self::target`].
    fn pipeline_desc<'a>(
        &self,
        layouts: &'a [BindGroupLayoutId],
        vertex_buffers: &'a [VertexBufferLayout<'a>],
    ) -> RenderPipelineDesc<'a> {
        RenderPipelineDesc {
            label: "pipeline",
            shader: self.shader,
            vertex_entry: "vs",
            fragment_entry: Some("fs"),
            layouts,
            vertex_buffers,
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &[COLOR],
            samples: 1,
        }
    }

    /// The pipeline of [`Self::pipeline_desc`], ready.
    fn pipeline(
        &mut self,
        layouts: &[BindGroupLayoutId],
        vertex_buffers: &[VertexBufferLayout<'_>],
    ) -> PipelineId {
        let desc = self.pipeline_desc(layouts, vertex_buffers);
        let pipeline = self.device.render_pipeline_request(&desc).unwrap();
        self.device.poll();
        pipeline
    }

    fn compute_pipeline(&mut self, layouts: &[BindGroupLayoutId]) -> ComputePipelineId {
        let pipeline = self
            .device
            .compute_pipeline_request(&ComputePipelineDesc {
                label: "compute",
                shader: self.shader,
                entry: "main",
                layouts,
            })
            .unwrap();
        self.device.poll();
        pipeline
    }

    /// Records `commands` in a pass into [`Self::target`], in an encoder of its own.
    fn draw(&mut self, commands: &[PassCommand]) -> DeviceResult<()> {
        let color = [attach(self.target)];
        self.pass(&pass(&color), commands)
    }

    fn pass(&mut self, desc: &RenderPassDesc<'_>, commands: &[PassCommand]) -> DeviceResult<()> {
        let encoder = self.device.encoder_begin("encoder").unwrap();
        self.device.render_pass(encoder, desc, commands, &[])
    }

    fn compute(&mut self, commands: &[ComputeCommand]) -> DeviceResult<()> {
        let encoder = self.device.encoder_begin("encoder").unwrap();
        let desc = ComputePassDesc {
            label: "pass",
            timestamp: None,
        };
        self.device.compute_pass(encoder, &desc, commands, &[])
    }
}

/// `Device::refusal` is asked right after a call that answered an error: it says that call's rule, or nothing.
#[test]
fn what_a_call_is_refused_for_is_that_call_s_own_and_never_one_s_before() {
    let mut stage = Stage::new();
    let source = stage.buffer(16, buffer_usage::COPY_SRC);
    let desc = ReadbackDesc {
        source,
        offset: 0,
        size: 16,
        channel: 0,
        frame: 0,
    };
    let wrong = |stage: &mut Stage| {
        assert!(stage.device.buffer_write(source, 0, &[0; 4]).is_err());
        assert_eq!(
            stage.device.refusal(),
            Some(Rule::BufferWriteUsage.says()),
            "the refused call's own"
        );
    };
    // calls whose error is no rule of WebGPU's: no slot left, nothing arrived, no such surface
    let encoder = stage.device.encoder_begin("encoder").unwrap();
    while stage.device.readback_request(encoder, &desc).is_ok() {}
    assert_eq!(stage.device.refusal(), None);
    wrong(&mut stage);
    assert_eq!(
        stage.device.readback_request(encoder, &desc),
        Err(DeviceError::OutOfMemory)
    );
    assert_eq!(stage.device.refusal(), None);
    wrong(&mut stage);
    let taken = stage.device.readback_take(ReadbackId(0), &mut [0; 16]);
    assert_eq!(taken, Err(DeviceError::BadHandle));
    assert_eq!(stage.device.refusal(), None);
    wrong(&mut stage);
    assert!(stage.device.surface_format(SurfaceId(0)).is_err());
    assert_eq!(stage.device.refusal(), None);
    wrong(&mut stage);
    assert!(stage.device.surface_acquire(SurfaceId(0)).is_err());
    assert_eq!(stage.device.refusal(), None);
    // a call that was taken has nothing to say, a pipeline that will fail among them: its error says it
    wrong(&mut stage);
    stage.buffer(16, buffer_usage::VERTEX);
    assert_eq!(stage.device.refusal(), None);
    let mut desc = stage.pipeline_desc(&[], &[]);
    desc.samples = 3;
    let pipeline = stage.device.render_pipeline_request(&desc).unwrap();
    assert_eq!(stage.device.refusal(), None);
    stage.device.poll();
    let error = stage.device.pipeline_error(pipeline);
    assert_eq!(error, Some(Rule::PipelineSamples.says()));
    // every refusal is in the log all the same
    assert_eq!(stage.device.refusals().len(), 6);
}

#[test]
fn a_refusal_is_logged_with_its_rule_its_label_and_what_it_was_about() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(16, buffer_usage::VERTEX);
    refused!(
        stage.device,
        Rule::BufferWriteUsage,
        stage.device.buffer_write(buffer, 0, &[0; 4])
    );
    let color = [attach(stage.target), attach(stage.target)];
    refused!(
        stage.device,
        Rule::AttachmentTwice,
        stage.pass(&pass(&color), &[])
    );
    let refusals = &stage.device.refusals();
    assert_eq!((refusals[0].label.as_str(), refusals[0].id), ("", buffer.0));
    assert_eq!(refusals[1].label, "pass");
    assert!(refusals[0].rule.says().contains("COPY_DST"));
}
