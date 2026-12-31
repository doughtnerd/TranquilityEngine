//! What the captures run on the GPU beside the GGX prefilter (`shaders/captures/build.wgsl`): five small kernels, each
//! recorded into the asker's encoder. A compute pass each, so that what one wrote the next one reads.

use render_device::{
    buffer_usage, shader_stage, AddressMode, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, ComputeCommand, ComputePassDesc, ComputePipelineDesc,
    ComputePipelineId, Device, DeviceError,
    DeviceResult, EncoderId, FilterMode, PipelineState, SamplerBinding, SamplerDesc, SamplerId, ShaderId,
    TextureFormat, TextureSampleType, TextureViewDimension, TextureViewId,
};

use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer, PooledTexture, ViewSpec};
use crate::lights::probe::VOLUMES_MOST;

/// The shader (`native/render/shaders/captures/build.wgsl`), as the file has it.
const SOURCE: &str = include_str!("../../../../../shaders/captures/build.wgsl");

/// The format of every texture here.
pub(super) const FORMAT: TextureFormat = TextureFormat::Rgba16Float;
/// Texels a side a face has at most where its harmonics are summed: 6,144 texels are enough for nine numbers.
const HARMONICS_SIDE: u32 = 5;
/// Bytes from a volume's place to the next: the dynamic offsets' step.
const PLACE_STRIDE: usize = 256;

/// The kernels, by the place of their pipeline: the entry, then their layout.
#[derive(Clone, Copy, Debug)]
enum Kernel {
    Take,
    Reduce,
    Install,
    Harmonics,
    Volume,
}

const KERNELS: [&str; 5] = ["cs_take", "cs_reduce", "cs_install", "cs_harmonics", "cs_volume"];

const fn sampled(binding: u32, dimension: TextureViewDimension) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::COMPUTE,
        ty: BindingType::Texture {
            sample: TextureSampleType::Float { filterable: true },
            dimension,
            multisampled: false,
        },
    }
}

const fn stored(binding: u32, dimension: TextureViewDimension) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::COMPUTE,
        ty: BindingType::StorageTexture { format: FORMAT, dimension },
    }
}

const TAKE: [BindGroupLayoutEntry; 3] = [
    sampled(0, TextureViewDimension::Cube),
    BindGroupLayoutEntry {
        binding: 1,
        visibility: shader_stage::COMPUTE,
        ty: BindingType::Sampler(SamplerBinding::Filtering),
    },
    stored(3, TextureViewDimension::D2Array),
];
const LEVELS: [BindGroupLayoutEntry; 2] =
    [sampled(2, TextureViewDimension::D2Array), stored(3, TextureViewDimension::D2Array)];
const HARMONICS: [BindGroupLayoutEntry; 2] =
    [sampled(2, TextureViewDimension::D2Array), stored(4, TextureViewDimension::D2)];
const VOLUME: [BindGroupLayoutEntry; 3] = [
    sampled(5, TextureViewDimension::D2),
    stored(6, TextureViewDimension::D3),
    BindGroupLayoutEntry {
        binding: 7,
        visibility: shader_stage::COMPUTE,
        ty: BindingType::UniformBuffer { dynamic_offset: true, min_size: 16 },
    },
];
/// The layouts, and which of them each kernel has.
const LAYOUTS: [&[BindGroupLayoutEntry]; 4] = [&TAKE, &LEVELS, &HARMONICS, &VOLUME];
const LAYOUT_OF: [usize; KERNELS.len()] = [0, 1, 1, 2, 3];

/// The kernels' device objects.
#[derive(Debug, Default)]
pub(super) struct Kernels {
    epoch: u32,
    shader: ShaderId,
    sampler: SamplerId,
    layouts: [BindGroupLayoutId; LAYOUTS.len()],
    pipelines: [ComputePipelineId; KERNELS.len()],
    /// Each placed volume's `place`.
    places: Option<PooledBuffer>,
}

/// Level `level` of the cube in slot `slot` of an array of cubes (a cube alone: slot 0), its faces as layers.
pub(super) const fn faces(slot: u32, level: u32) -> ViewSpec {
    ViewSpec {
        dimension: TextureViewDimension::D2Array,
        base_layer: 6 * slot,
        layer_count: 6,
        base_mip: level,
        mip_count: 1,
    }
}

fn label(asset: &'static str) -> Label<'static> {
    Label::new("captures", "build", asset)
}

fn view(binding: u32, view: TextureViewId, generation: u32) -> BindEntry {
    BindEntry { binding, resource: BindingResource::TextureView(view), generation }
}

impl Kernels {
    /// Whether everything is made and compiled on `device`, asked for on the first call; an error once the device has
    /// refused any of it.
    pub(super) fn ready<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<bool> {
        if self.epoch != device.epoch() {
            // (the ids went with their device)
            *self = Kernels { epoch: device.epoch(), ..Kernels::default() };
        }
        if self.places.is_none() {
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
        if self.shader.is_null() {
            self.shader = gpu.shader(device, label("shader"), SOURCE)?;
        }
        if self.sampler.is_null() {
            self.sampler = device.sampler_create(&SamplerDesc {
                label: "captures/build/linear",
                address: [AddressMode::ClampToEdge; 3],
                mag: FilterMode::Linear,
                min: FilterMode::Linear,
                mip: FilterMode::Nearest,
                compare: None,
                lod_min: 0.0,
                lod_max: 0.0,
                anisotropy: 1,
            })?;
        }
        for (layout, entries) in self.layouts.iter_mut().zip(LAYOUTS) {
            if layout.is_null() {
                *layout =
                    device.bind_group_layout_create(&BindGroupLayoutDesc { label: "captures/build/layout", entries })?;
            }
        }
        for ((pipeline, entry), layout) in self.pipelines.iter_mut().zip(KERNELS).zip(LAYOUT_OF) {
            if pipeline.is_null() {
                *pipeline = gpu.compute_pipeline(
                    device,
                    label(entry),
                    &ComputePipelineDesc { label: entry, shader: self.shader, entry, layouts: &[self.layouts[layout]] },
                )?;
            }
        }
        let bytes = (PLACE_STRIDE * VOLUMES_MOST) as u64;
        self.places =
            Some(gpu.buffer(device, label("places"), bytes, buffer_usage::UNIFORM | buffer_usage::COPY_DST)?);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn run<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        kernel: Kernel,
        entries: &[BindEntry],
        offset: Option<u32>,
        [x, y, z]: [u32; 3],
    ) -> DeviceResult<()> {
        let name = KERNELS[kernel as usize];
        let group = gpu.bind_group(device, label(name), self.layouts[LAYOUT_OF[kernel as usize]], entries)?;
        device.compute_pass(
            encoder,
            &ComputePassDesc { label: "captures/build/kernel", timestamp: None },
            &[
                ComputeCommand::SetPipeline(self.pipelines[kernel as usize]),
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

    /// Level 0 of `source`, a cube of 2^`side` texels a face, from the cube `image` (its view and generation).
    pub(super) fn take<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        image: (TextureViewId, u32),
        source: &PooledTexture,
        side: u32,
    ) -> DeviceResult<()> {
        let into = gpu.texture_view(device, source, label("source"), &faces(0, 0))?;
        let linear = BindEntry { binding: 1, resource: BindingResource::Sampler(self.sampler), generation: 0 };
        let entries = [view(0, image.0, image.1), linear, view(3, into.view, into.generation)];
        let groups = (1u32 << side).div_ceil(8);
        self.run(gpu, device, encoder, Kernel::Take, &entries, None, [groups, groups, 6])
    }

    /// The levels of `source`, a cube of 2^`side` texels a face, under the one that is there.
    pub(super) fn reduce<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        source: &PooledTexture,
        side: u32,
    ) -> DeviceResult<()> {
        for level in 1..=side {
            let above = gpu.texture_view(device, source, label("source"), &faces(0, level - 1))?;
            let into = gpu.texture_view(device, source, label("source"), &faces(0, level))?;
            let entries = [view(2, above.view, above.generation), view(3, into.view, into.generation)];
            let groups = (1u32 << (side - level)).div_ceil(8);
            self.run(gpu, device, encoder, Kernel::Reduce, &entries, None, [groups, groups, 6])?;
        }
        Ok(())
    }

    /// The nine harmonics of `source`, whose levels are there, into `coefficients`.
    pub(super) fn harmonics<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        source: &PooledTexture,
        side: u32,
        coefficients: &PooledTexture,
    ) -> DeviceResult<()> {
        let level = side.saturating_sub(HARMONICS_SIDE);
        let above = gpu.texture_view(device, source, label("source"), &faces(0, level))?;
        let entries =
            [view(2, above.view, above.generation), view(4, coefficients.view, coefficients.generation)];
        self.run(gpu, device, encoder, Kernel::Harmonics, &entries, None, [1; 3])
    }

    /// The prefiltered cube `made`, of 2^`side` texels a face, into slot `slot` of `cubes`, whose faces have 2^`array`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn install<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        made: &PooledTexture,
        side: u32,
        (cubes, array): (&PooledTexture, u32),
        slot: u32,
    ) -> DeviceResult<()> {
        for level in 0..=side {
            let from = gpu.texture_view(device, made, label("prefiltered"), &faces(0, level))?;
            let into = gpu.texture_view(device, cubes, label("cubes"), &faces(slot, level + array - side))?;
            let entries = [view(2, from.view, from.generation), view(3, into.view, into.generation)];
            let groups = (1u32 << (side - level)).div_ceil(8);
            self.run(gpu, device, encoder, Kernel::Install, &entries, None, [groups, groups, 6])?;
        }
        Ok(())
    }

    /// The atlas `atlas` (its view and generation) of `probes` into `volumes` from slice `first` on: the frame's `at`-th
    /// volume.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn volume<D: Device>(
        &self,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        at: usize,
        atlas: (TextureViewId, u32),
        probes: [u32; 3],
        volumes: &PooledTexture,
        first: u32,
    ) -> DeviceResult<()> {
        let Some(places) = self.places else {
            return Err(DeviceError::BadHandle);
        };
        let offset = at * PLACE_STRIDE;
        let mut place = [0; 16];
        for (out, word) in place.chunks_exact_mut(4).zip([first, probes[1]]) {
            out.copy_from_slice(&word.to_le_bytes());
        }
        device.buffer_write(places.id, offset as u64, &place)?;
        let entries = [
            view(5, atlas.0, atlas.1),
            view(6, volumes.view, volumes.generation),
            BindEntry {
                binding: 7,
                resource: BindingResource::Buffer { buffer: places.id, offset: 0, size: 16 },
                generation: places.generation,
            },
        ];
        let groups = [(3 * probes[0]).div_ceil(8), probes[1].div_ceil(8), probes[2].div_ceil(4)];
        self.run(gpu, device, encoder, Kernel::Volume, &entries, Some(offset as u32), groups)
    }
}
