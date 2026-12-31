//! What the mirrors run on the GPU beside the frame's own passes (`shaders/planar/mirror.wgsl`): the blur that makes a
//! level of a picture of the one above it, and the resolve that puts a picture on a view's pixels.

use render_device::{
    buffer_usage, shader_stage, AddressMode, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, ColorTarget, ComputeCommand, ComputePassDesc, ComputePipelineDesc, ComputePipelineId,
    CullMode, Device, DeviceError, DeviceResult, EncoderId, FilterMode, FrontFace, PipelineId, PipelineState,
    RenderPipelineDesc, SamplerBinding, SamplerDesc, SamplerId, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension, Topology,
};

use super::record::{RECEIVER_WORDS, VIEW_WORDS};
use super::{DRAWS_MOST, FORMAT, RECEIVERS_MOST};
use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer, PooledTexture, ViewSpec};
use crate::passes::scene::bytes_of;
use crate::passes::kinds::screen_pass::{bind_block, bind_texture, block_entry, blocks_bytes, texels_entry};

/// The shader (`native/render/shaders/planar/mirror.wgsl`), as the file has it.
const SOURCE: &str = include_str!("../../../../../shaders/planar/mirror.wgsl");

/// The share of itself a view depth may be off by: a 32-bit float's, which is a place's own rounding, and a 16-bit
/// one's, which it is stored in where a device cannot filter the other.
const DEPTH_ERROR: [f32; 2] = [8e-4, 1e-5];

const FRAGMENT: u32 = shader_stage::FRAGMENT;
const COMPUTE: u32 = shader_stage::COMPUTE;

const fn filtered(binding: u32, visibility: u32) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility,
        ty: BindingType::Texture {
            sample: TextureSampleType::Float { filterable: true },
            dimension: TextureViewDimension::D2,
            multisampled: false,
        },
    }
}

const fn sampler(binding: u32, visibility: u32) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry { binding, visibility, ty: BindingType::Sampler(SamplerBinding::Filtering) }
}

const RESOLVE: [BindGroupLayoutEntry; 7] = [
    block_entry(FRAGMENT, VIEW_WORDS),
    BindGroupLayoutEntry {
        binding: 1,
        visibility: FRAGMENT,
        ty: BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size: RECEIVER_WORDS as u64 * 4,
        },
    },
    texels_entry(2, FRAGMENT, TextureViewDimension::D2),
    texels_entry(3, FRAGMENT, TextureViewDimension::D2),
    texels_entry(4, FRAGMENT, TextureViewDimension::D2),
    filtered(5, FRAGMENT),
    sampler(6, FRAGMENT),
];
const BLUR: [BindGroupLayoutEntry; 3] = [
    filtered(7, COMPUTE),
    sampler(8, COMPUTE),
    BindGroupLayoutEntry {
        binding: 9,
        visibility: COMPUTE,
        ty: BindingType::StorageTexture { format: FORMAT, dimension: TextureViewDimension::D2 },
    },
];

/// The mirrors' device objects.
#[derive(Debug, Default)]
pub(super) struct Kernels {
    epoch: u32,
    shader: ShaderId,
    sampler: SamplerId,
    layouts: [BindGroupLayoutId; 2],
    blur: ComputePipelineId,
    resolve: PipelineId,
    /// The views' blocks and their receivers.
    buffers: Option<[PooledBuffer; 2]>,
}

fn label(asset: &'static str) -> Label<'static> {
    Label::new("planar", "mirror", asset)
}

impl Kernels {
    /// Whether both pipelines are compiled on `device`, asked for on the first call; an error once the device has refused
    /// any of it.
    pub(super) fn ready<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<bool> {
        if self.epoch != device.epoch() {
            // (the ids went with their device)
            *self = Kernels { epoch: device.epoch(), ..Kernels::default() };
        }
        if self.buffers.is_none() {
            self.make(gpu, device)?;
        }
        let states = [device.compute_pipeline_state(self.blur), device.render_pipeline_state(self.resolve)];
        if states.contains(&PipelineState::Failed) {
            return Err(DeviceError::Unsupported);
        }
        Ok(states == [PipelineState::Ready; 2])
    }

    fn make<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<()> {
        if self.shader.is_null() {
            self.shader = gpu.shader(device, label("shader"), SOURCE)?;
        }
        if self.sampler.is_null() {
            self.sampler = device.sampler_create(&SamplerDesc {
                label: "planar/mirror/trilinear",
                address: [AddressMode::ClampToEdge; 3],
                mag: FilterMode::Linear,
                min: FilterMode::Linear,
                mip: FilterMode::Linear,
                compare: None,
                lod_min: 0.0,
                lod_max: 32.0,
                anisotropy: 1,
            })?;
        }
        for (layout, (label, entries)) in self
            .layouts
            .iter_mut()
            .zip([("planar/layout/resolve", &RESOLVE[..]), ("planar/layout/blur", &BLUR[..])])
        {
            if layout.is_null() {
                *layout = device.bind_group_layout_create(&BindGroupLayoutDesc { label, entries })?;
            }
        }
        if self.blur.is_null() {
            let layouts = &[self.layouts[1]];
            let desc = ComputePipelineDesc { label: "cs_blur", shader: self.shader, entry: "cs_blur", layouts };
            self.blur = gpu.compute_pipeline(device, label("cs_blur"), &desc)?;
        }
        if self.resolve.is_null() {
            self.resolve = gpu.render_pipeline(
                device,
                label("fs_resolve"),
                &RenderPipelineDesc {
                    label: "fs_resolve",
                    shader: self.shader,
                    vertex_entry: "vs_screen",
                    fragment_entry: Some("fs_resolve"),
                    layouts: &[self.layouts[0]],
                    vertex_buffers: &[],
                    topology: Topology::TriangleList,
                    cull: CullMode::None,
                    front_face: FrontFace::Ccw,
                    depth: None,
                    color_targets: &[ColorTarget { format: TextureFormat::Rgba16Float, blend: None, write_mask: 0xf }],
                    samples: 1,
                },
            )?;
        }
        let receivers = (RECEIVERS_MOST * RECEIVER_WORDS * 4) as u64;
        let uniform = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
        let storage = buffer_usage::STORAGE | buffer_usage::COPY_DST;
        self.buffers = Some([
            gpu.buffer(device, label("views"), blocks_bytes(DRAWS_MOST), uniform)?,
            gpu.buffer(device, label("receivers"), receivers, storage)?,
        ]);
        Ok(())
    }

    pub(super) fn resolve(&self) -> PipelineId {
        self.resolve
    }

    /// Writes the views' blocks and their receivers.
    pub(super) fn write<D: Device>(&self, device: &mut D, blocks: &[u32], receivers: &[u32]) -> DeviceResult<()> {
        let [views, records] = self.buffers.ok_or(DeviceError::BadHandle)?;
        device.buffer_write(views.id, 0, bytes_of(blocks))?;
        device.buffer_write(records.id, 0, bytes_of(receivers))
    }

    /// The group a view's pixels read `picture` with: `surface` has the view depth, the normals and the reflectivity.
    pub(super) fn group<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        surface: [PooledTexture; 3],
        picture: PooledTexture,
    ) -> DeviceResult<BindGroupId> {
        let [views, records] = self.buffers.ok_or(DeviceError::BadHandle)?;
        let [depth, normals, reflectivity] = surface;
        let size = (RECEIVERS_MOST * RECEIVER_WORDS * 4) as u64;
        let entries = [
            bind_block(views, VIEW_WORDS),
            BindEntry {
                binding: 1,
                resource: BindingResource::Buffer { buffer: records.id, offset: 0, size },
                generation: records.generation,
            },
            bind_texture(2, depth),
            bind_texture(3, normals),
            bind_texture(4, reflectivity),
            bind_texture(5, picture),
            BindEntry { binding: 6, resource: BindingResource::Sampler(self.sampler), generation: 0 },
        ];
        gpu.bind_group(device, label("fs_resolve"), self.layouts[0], &entries)
    }

    /// The levels of `picture`, `size` texels and `levels` levels, under the one that is there: a compute pass each.
    pub(super) fn blur<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        picture: &PooledTexture,
        [width, height]: [u32; 2],
        levels: u32,
    ) -> DeviceResult<()> {
        let level = |base_mip| ViewSpec {
            dimension: TextureViewDimension::D2,
            base_layer: 0,
            layer_count: 1,
            base_mip,
            mip_count: 1,
        };
        for at in 1..levels {
            let above = gpu.texture_view(device, picture, label("picture"), &level(at - 1))?;
            let below = gpu.texture_view(device, picture, label("picture"), &level(at))?;
            let entries = [
                bind_texture(7, above),
                BindEntry { binding: 8, resource: BindingResource::Sampler(self.sampler), generation: 0 },
                bind_texture(9, below),
            ];
            let group = gpu.bind_group(device, label("cs_blur"), self.layouts[1], &entries)?;
            device.compute_pass(
                encoder,
                &ComputePassDesc { label: "planar/mirror/blur", timestamp: None },
                &[
                    ComputeCommand::SetPipeline(self.blur),
                    ComputeCommand::SetBindGroup { index: 0, group, offset_first: 0, offset_count: 0 },
                    ComputeCommand::Dispatch {
                        x: (width >> at).max(1).div_ceil(8),
                        y: (height >> at).max(1).div_ceil(8),
                        z: 1,
                    },
                ],
                &[],
            )?;
        }
        Ok(())
    }

    /// The share of itself the stored view depth may be off by on `device`.
    pub(super) fn depth_error<D: Device>(device: &D) -> f32 {
        DEPTH_ERROR[usize::from(device.caps().float32_filterable)]
    }
}
