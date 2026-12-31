//! What the sky makes outside the graph (`shaders/sky/`): the tables of its air, the clouds' noises, the cube it lights a
//! World by, its levels and its texels for the harmonics, and the clouds' shadow. Each is a kernel, recorded into the
//! asker's encoder as a compute pass of its own, so that what one wrote the next one reads.

use render_device::{
    shader_stage, AddressMode, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingResource,
    BindingType, ComputeCommand, ComputePassDesc, ComputePipelineDesc, ComputePipelineId, Device, DeviceError,
    DeviceResult, EncoderId, FilterMode, PipelineState, SamplerBinding, SamplerDesc, SamplerId, ShaderId,
    TextureFormat, TextureSampleType, TextureViewDimension,
};
use render_shader::sky::{compose, entry, Module, LOOK_BYTES};

use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer, PooledTexture};

/// The format of everything here but the noises.
pub const FORMAT: TextureFormat = TextureFormat::Rgba16Float;
/// The noises'.
pub const NOISE_FORMAT: TextureFormat = TextureFormat::Rgba8Unorm;
/// Bytes from a `place` block to the next, and how many there are: a slab of a noise or a face of the cube each.
pub const PLACE_STRIDE: u32 = 256;
pub const PLACES: u32 = 22;
/// Bytes of the clouds' shadow's own block (`sky/shade.wgsl`'s `Shade`).
pub const SHADE_BYTES: usize = 16;

/// The kernels, by the place of their pipeline.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kernel {
    Transmittance,
    Scattering,
    Around,
    Shape,
    Detail,
    Face,
    Reduce,
    Texels,
    Shade,
}
const COUNT: usize = 9;

/// Each kernel's module, entry and bindings.
const KERNELS: [(Module, &str, &[BindGroupLayoutEntry]); COUNT] = [
    (Module::Tables, entry::TRANSMITTANCE, &[LOOK, stored(8, TextureViewDimension::D2)]),
    (
        Module::Tables,
        entry::SCATTERING,
        &[LOOK, sampler(1), sampled(2, TextureViewDimension::D2), stored(8, TextureViewDimension::D2)],
    ),
    (
        Module::Tables,
        entry::AROUND,
        &[
            LOOK,
            sampler(1),
            sampled(2, TextureViewDimension::D2),
            sampled(3, TextureViewDimension::D2),
            stored(8, TextureViewDimension::D2),
        ],
    ),
    (Module::Noise, entry::SHAPE, &[NOISE, PLACE]),
    (Module::Noise, entry::DETAIL, &[NOISE, PLACE]),
    (
        Module::Bake,
        entry::FACE,
        &[
            LOOK,
            sampler(1),
            sampled(4, TextureViewDimension::D2),
            sampled(5, TextureViewDimension::D3),
            sampled(6, TextureViewDimension::D3),
            sampler(7),
            stored(8, TextureViewDimension::D2Array),
            PLACE,
            sampled(11, TextureViewDimension::D2),
            sampled(12, TextureViewDimension::D2),
        ],
    ),
    (
        Module::Levels,
        entry::REDUCE,
        &[sampled(2, TextureViewDimension::D2Array), stored(8, TextureViewDimension::D2Array)],
    ),
    (
        Module::Levels,
        entry::TEXELS,
        &[
            sampled(2, TextureViewDimension::D2Array),
            on(9, BindingType::StorageBuffer { read_only: false, dynamic_offset: false, min_size: 0 }),
        ],
    ),
    (
        Module::Shade,
        entry::SHADE,
        &[
            LOOK,
            sampled(5, TextureViewDimension::D3),
            sampled(6, TextureViewDimension::D3),
            sampler(7),
            stored(8, TextureViewDimension::D2),
            on(10, BindingType::UniformBuffer { dynamic_offset: false, min_size: SHADE_BYTES as u64 }),
        ],
    ),
];

const fn on(binding: u32, ty: BindingType) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry { binding, visibility: shader_stage::COMPUTE, ty }
}
const fn sampled(binding: u32, dimension: TextureViewDimension) -> BindGroupLayoutEntry {
    let sample = TextureSampleType::Float { filterable: true };
    on(binding, BindingType::Texture { sample, dimension, multisampled: false })
}
const fn stored(binding: u32, dimension: TextureViewDimension) -> BindGroupLayoutEntry {
    on(binding, BindingType::StorageTexture { format: FORMAT, dimension })
}
const fn sampler(binding: u32) -> BindGroupLayoutEntry {
    on(binding, BindingType::Sampler(SamplerBinding::Filtering))
}
const LOOK: BindGroupLayoutEntry =
    on(0, BindingType::UniformBuffer { dynamic_offset: false, min_size: LOOK_BYTES as u64 });
const NOISE: BindGroupLayoutEntry =
    on(9, BindingType::StorageTexture { format: NOISE_FORMAT, dimension: TextureViewDimension::D3 });
const PLACE: BindGroupLayoutEntry = on(10, BindingType::UniformBuffer { dynamic_offset: true, min_size: 16 });

const MODULES: [Module; 5] = [Module::Tables, Module::Noise, Module::Bake, Module::Levels, Module::Shade];

/// The kernels' device objects.
#[derive(Debug, Default)]
pub struct Kernels {
    epoch: u32,
    shaders: [ShaderId; MODULES.len()],
    layouts: [BindGroupLayoutId; COUNT],
    pipelines: [ComputePipelineId; COUNT],
    /// Clamped and repeating, both linear.
    samplers: [SamplerId; 2],
}

fn label(asset: &'static str) -> Label<'static> {
    Label::new("sky", "kernel", asset)
}

/// The group's entry of a whole buffer's first `size` bytes; 0: to its end.
pub fn buffer(binding: u32, buffer: PooledBuffer, size: u64) -> BindEntry {
    let resource = BindingResource::Buffer { buffer: buffer.id, offset: 0, size };
    BindEntry { binding, resource, generation: buffer.generation }
}

impl Kernels {
    /// Whether everything is made and compiled on `device`, asked for on the first call; an error once the device has
    /// refused any of it.
    pub fn ready<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<bool> {
        if self.epoch != device.epoch() {
            // (the ids went with their device)
            *self = Kernels { epoch: device.epoch(), ..Kernels::default() };
        }
        if self.pipelines[COUNT - 1].is_null() {
            self.make(gpu, device)?;
        }
        let mut ready = true;
        for pipeline in self.pipelines {
            match device.compute_pipeline_state(pipeline) {
                PipelineState::Ready => {}
                PipelineState::Pending => ready = false,
                PipelineState::Failed => return Err(DeviceError::Unsupported),
            }
        }
        Ok(ready)
    }

    fn make<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<()> {
        for (address, sampler) in [AddressMode::ClampToEdge, AddressMode::Repeat].into_iter().zip(&mut self.samplers) {
            if sampler.is_null() {
                *sampler = device.sampler_create(&SamplerDesc {
                    label: "sky/kernel/linear",
                    address: [address; 3],
                    mag: FilterMode::Linear,
                    min: FilterMode::Linear,
                    mip: FilterMode::Linear,
                    compare: None,
                    lod_min: 0.0,
                    lod_max: 32.0,
                    anisotropy: 1,
                })?;
            }
        }
        for (shader, module) in self.shaders.iter_mut().zip(MODULES) {
            if shader.is_null() {
                let text = compose(module).map_err(|_| DeviceError::BadDescriptor)?;
                *shader = gpu.shader(device, label(module.name()), text.text())?;
            }
        }
        for (at, (module, entry, entries)) in KERNELS.into_iter().enumerate() {
            if self.layouts[at].is_null() {
                let desc = BindGroupLayoutDesc { label: "sky/kernel/layout", entries };
                self.layouts[at] = device.bind_group_layout_create(&desc)?;
            }
            if self.pipelines[at].is_null() {
                let shader = MODULES.iter().position(|&of| of == module).map_or(ShaderId::NULL, |at| self.shaders[at]);
                let desc = ComputePipelineDesc { label: entry, shader, entry, layouts: &[self.layouts[at]] };
                self.pipelines[at] = gpu.compute_pipeline(device, label(entry), &desc)?;
            }
        }
        Ok(())
    }

    /// The group's entry of the sampler that is clamped, or that repeats.
    pub fn sampler(&self, binding: u32, repeats: bool) -> BindEntry {
        let sampler = self.samplers[usize::from(repeats)];
        BindEntry { binding, resource: BindingResource::Sampler(sampler), generation: self.epoch }
    }

    /// Dispatches `kernel` with `entries`, at its `place` block of that number where it has one.
    #[allow(clippy::too_many_arguments)]
    pub fn run<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        kernel: Kernel,
        entries: &[BindEntry],
        place: Option<u32>,
        [x, y, z]: [u32; 3],
    ) -> DeviceResult<()> {
        let at = kernel as usize;
        let (name, layout) = (label(KERNELS[at].1), self.layouts[at]);
        // (the shadow's is asked for every few frames, longer than a group waits)
        let group = match kernel {
            Kernel::Shade => gpu.bind_group_kept(device, name, layout, entries)?,
            _ => gpu.bind_group(device, name, layout, entries)?,
        };
        let offset = place.map(|place| place * PLACE_STRIDE);
        device.compute_pass(
            encoder,
            &ComputePassDesc { label: "sky/kernel/run", timestamp: None },
            &[
                ComputeCommand::SetPipeline(self.pipelines[at]),
                ComputeCommand::SetBindGroup {
                    index: 0,
                    group,
                    offset_first: 0,
                    offset_count: u32::from(offset.is_some()),
                },
                ComputeCommand::Dispatch { x, y, z },
            ],
            offset.as_slice(),
        )
    }
}

/// What a kernel has bound of a texture: `texture` as it is, whichever way the entry reads it.
pub fn texture(binding: u32, texture: &PooledTexture) -> BindEntry {
    BindEntry { binding, resource: BindingResource::TextureView(texture.view), generation: texture.generation }
}
