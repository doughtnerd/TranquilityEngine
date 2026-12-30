//! A cube prefiltered by GGX, drawn over as many frames as its samples ask for (`shaders/environment/filter.wgsl` says
//! what is drawn and why): the environment's, and a probe's of the same kind (R164). [`Filter`] holds the device
//! objects every cube shares; a [`Job`] is one cube on its way.
//!
//! **Its steps.** Of a panorama or the studio room, the **source cube** first: level 0 a face a draw, then each level
//! from the one above; a cube of light the texture table made (with its levels) is its own source. Then the
//! **prefiltered cube**, level by level, face by face, and within a face in bands of rows where a face is more than
//! [`SAMPLES_A_DRAW`]: one draw of it could hold the GPU for longer than a system lets one. A frame records draws
//! until their texture reads reach the count its asker gives it, in an encoder of its own, submitted before the frame's.
//!
//! The source cube goes back to the pool when the job ends; the prefiltered one is the asker's to release.

use render_device::{
    shader_stage, texture_usage, AddressMode, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, ColorAttachment, ColorLoad, ColorTarget, CullMode, Device, DeviceResult, EncoderId,
    FilterMode, FrontFace, PassCommand, PipelineId, PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerBinding,
    SamplerDesc, SamplerId, ShaderId, TextureFormat, TextureSampleType, TextureViewDimension, TextureViewId, Topology,
};

use crate::gpu::{full_chain, BindEntry, GpuContext, Label, PooledTexture, TextureSpec, ViewSpec};

/// The shader (`native/render/shaders/environment/filter.wgsl`), as the file has it.
const SOURCE: &str = include_str!("../../../../../shaders/environment/filter.wgsl");

/// Texture reads a draw makes at most, about, and a frame's draws where something is shown meanwhile: a full
/// environment (256 texels a face, 4,096 samples) is 545 million, some thirty frames; the studio room one frame.
pub const SAMPLES_A_DRAW: u64 = 1 << 24;
/// A frame's where nothing of the kind is shown yet, which is a load: a full environment in four frames.
pub const SAMPLES_A_FIRST_FRAME: u64 = 9 * SAMPLES_A_DRAW;

/// Rays a texel of the source cube averages of a panorama (`RAYS` squared in the shader).
const PANORAMA_RAYS: u64 = 16;

/// What each pipeline draws, and its fragment entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Draws {
    Panorama,
    Studio,
    Reduce,
    Prefilter,
}

const DRAWS: [(Draws, &str); 4] = [
    (Draws::Panorama, "fs_panorama"),
    (Draws::Studio, "fs_studio"),
    (Draws::Reduce, "fs_reduce"),
    (Draws::Prefilter, "fs_prefilter"),
];

/// Where a cube's light comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Light {
    /// A 2D texture of the texture table's, and its view's generation.
    Panorama(TextureViewId, u32),
    /// A cube of the table's, with its levels made.
    Cube(TextureViewId, u32),
    /// The studio room's function.
    Studio,
}

/// The device objects every job draws with.
#[derive(Debug, Default)]
pub struct Filter {
    epoch: u32,
    shader: ShaderId,
    sampler: SamplerId,
    /// A 2D texture and the sampler; a cube and the sampler.
    layouts: [BindGroupLayoutId; 2],
    pipelines: [PipelineId; 4],
}

impl Filter {
    /// Whether everything is made and compiled on `device`; asked for on the first call. An error once the device
    /// has refused any of it.
    pub fn ready<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<bool> {
        if self.epoch != device.epoch() {
            // (the ids went with their device)
            *self = Filter {
                epoch: device.epoch(),
                ..Filter::default()
            };
        }
        if self.pipelines[DRAWS.len() - 1].is_null() {
            self.make(gpu, device)?;
        }
        let mut ready = true;
        for pipeline in self.pipelines {
            match device.render_pipeline_state(pipeline) {
                PipelineState::Ready => {}
                PipelineState::Pending => ready = false,
                PipelineState::Failed => return Err(render_device::DeviceError::Unsupported),
            }
        }
        Ok(ready)
    }

    fn make<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<()> {
        if self.shader.is_null() {
            self.shader = gpu.shader(device, Label::new("environment", "filter", "shader"), SOURCE)?;
        }
        if self.sampler.is_null() {
            self.sampler = device.sampler_create(&SamplerDesc {
                label: "environment/filter/trilinear",
                // round a panorama, and no further than its poles
                address: [AddressMode::Repeat, AddressMode::ClampToEdge, AddressMode::ClampToEdge],
                mag: FilterMode::Linear,
                min: FilterMode::Linear,
                mip: FilterMode::Linear,
                compare: None,
                lod_min: 0.0,
                lod_max: 32.0,
                anisotropy: 1,
            })?;
        }
        for (at, (binding, dimension, label)) in [
            (0, TextureViewDimension::D2, "environment/filter/image"),
            (1, TextureViewDimension::Cube, "environment/filter/cube"),
        ]
        .into_iter()
        .enumerate()
        {
            if self.layouts[at].is_null() {
                self.layouts[at] = device.bind_group_layout_create(&BindGroupLayoutDesc {
                    label,
                    entries: &[
                        BindGroupLayoutEntry {
                            binding,
                            visibility: shader_stage::FRAGMENT,
                            ty: BindingType::Texture {
                                sample: TextureSampleType::Float { filterable: true },
                                dimension,
                                multisampled: false,
                            },
                        },
                        BindGroupLayoutEntry {
                            binding: 2,
                            visibility: shader_stage::FRAGMENT,
                            ty: BindingType::Sampler(SamplerBinding::Filtering),
                        },
                    ],
                })?;
            }
        }
        for (at, (draws, entry)) in DRAWS.into_iter().enumerate() {
            if !self.pipelines[at].is_null() {
                continue;
            }
            let layouts = match draws {
                Draws::Studio => &[][..],
                Draws::Prefilter => &self.layouts[1..],
                Draws::Panorama | Draws::Reduce => &self.layouts[..1],
            };
            self.pipelines[at] = gpu.render_pipeline(
                device,
                Label::new("environment", "filter", entry),
                &RenderPipelineDesc {
                    label: entry,
                    shader: self.shader,
                    vertex_entry: "vs_face",
                    fragment_entry: Some(entry),
                    layouts,
                    vertex_buffers: &[],
                    topology: Topology::TriangleList,
                    cull: CullMode::None,
                    front_face: FrontFace::Ccw,
                    depth: None,
                    color_targets: &[ColorTarget {
                        format: TextureFormat::Rgba16Float,
                        blend: None,
                        write_mask: 0xf,
                    }],
                    samples: 1,
                },
            )?;
        }
        Ok(())
    }
}

/// The next draw of a job: which cube, which level and face of it, and the first of its rows.
#[derive(Clone, Copy, Debug)]
struct Step {
    prefilter: bool,
    level: u32,
    face: u32,
    row: u32,
}

/// One cube being made.
#[derive(Debug)]
pub struct Job {
    light: Light,
    /// Exponents of the prefiltered cube's side and of the samples a texel takes.
    side: u32,
    samples: u32,
    /// The source cube, where the light is not one.
    source: Option<PooledTexture>,
    target: PooledTexture,
    step: Option<Step>,
}

/// A cube's label by what it is.
fn label(prefiltered: bool) -> Label<'static> {
    let asset = if prefiltered { "prefiltered" } else { "source" };
    Label::new("environment", "cube", asset)
}

fn cube<D: Device>(gpu: &mut GpuContext, device: &mut D, prefiltered: bool, side: u32) -> DeviceResult<PooledTexture> {
    let spec = TextureSpec {
        width: 1 << side,
        height: 1 << side,
        depth_or_layers: 6,
        mip_levels: side + 1,
        format: TextureFormat::Rgba16Float,
        usage: texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT,
        ..TextureSpec::default()
    };
    gpu.texture(device, label(prefiltered), &spec)
}

/// The whole of cube `texture` (of side 2^`side`) as a cube.
fn cube_view<D: Device>(
    gpu: &mut GpuContext,
    device: &mut D,
    texture: &PooledTexture,
    prefiltered: bool,
    side: u32,
) -> DeviceResult<PooledTexture> {
    let view = ViewSpec {
        dimension: TextureViewDimension::Cube,
        base_layer: 0,
        layer_count: 6,
        base_mip: 0,
        mip_count: full_chain(1 << side, 1 << side),
    };
    gpu.texture_view(device, texture, label(prefiltered), &view)
}

/// Level `level` of face `face` alone.
fn face_view(level: u32, face: u32) -> ViewSpec {
    ViewSpec {
        dimension: TextureViewDimension::D2,
        base_layer: face,
        layer_count: 1,
        base_mip: level,
        mip_count: 1,
    }
}

impl Job {
    /// A cube of `light` with 2^`side` texels a face and 2^`samples` samples a texel, its textures taken from the
    /// pool.
    pub fn new<D: Device>(
        gpu: &mut GpuContext,
        device: &mut D,
        light: Light,
        side: u32,
        samples: u32,
    ) -> DeviceResult<Job> {
        let target = cube(gpu, device, true, side)?;
        let source = match light {
            Light::Cube(..) => None,
            Light::Panorama(..) | Light::Studio => match cube(gpu, device, false, side) {
                Ok(source) => Some(source),
                Err(error) => {
                    gpu.texture_release(target);
                    return Err(error);
                }
            },
        };
        Ok(Job {
            light,
            side,
            samples,
            step: Some(Step {
                prefilter: source.is_none(),
                level: 0,
                face: 0,
                row: 0,
            }),
            source,
            target,
        })
    }

    /// Gives both cubes back: the job is not wanted any more.
    pub fn drop_into(self, gpu: &mut GpuContext) {
        gpu.texture_release(self.target);
        if let Some(source) = self.source {
            gpu.texture_release(source);
        }
    }

    /// Records and submits this frame's draws, `most` texture reads of them (at least [`SAMPLES_A_DRAW`]). `true`: the
    /// cube is whole.
    pub fn advance<D: Device>(
        &mut self,
        most: u64,
        filter: &Filter,
        gpu: &mut GpuContext,
        device: &mut D,
    ) -> DeviceResult<bool> {
        let encoder = device.encoder_begin("environment/filter/cube")?;
        let mut left = most;
        let mut drawn = Ok(());
        while let Some(step) = self.step {
            let (rows, cost) = self.share(step);
            if cost > left {
                break;
            }
            left -= cost;
            drawn = self.draw(filter, gpu, device, encoder, step, rows);
            if drawn.is_err() {
                break;
            }
            self.step = self.after(step, rows);
        }
        // an encoder is submitted whatever was recorded: it is dead afterwards either way
        let sent = device.submit(encoder);
        drawn.and(sent)?;
        Ok(self.step.is_none())
    }

    /// The prefiltered cube, whole, as a cube's view: the asker's from here. The source goes back to the pool.
    pub fn finish<D: Device>(self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<PooledTexture> {
        if let Some(source) = self.source {
            gpu.texture_release(source);
        }
        let view = cube_view(gpu, device, &self.target, true, self.side);
        if view.is_err() {
            gpu.texture_release(self.target);
        }
        view
    }

    fn side_of(&self, step: Step) -> u32 {
        1 << (self.side - step.level)
    }

    /// The rows of `step`'s face the next draw takes, and the texture reads they are.
    fn share(&self, step: Step) -> (u32, u64) {
        let side = self.side_of(step);
        let a_row = u64::from(side)
            * match (step.prefilter, step.level, self.light) {
                (true, 1.., _) => 1 << self.samples,
                (false, 0, Light::Panorama(..)) => PANORAMA_RAYS,
                _ => 1,
            };
        let most = u32::try_from((SAMPLES_A_DRAW / a_row).max(1)).unwrap_or(u32::MAX);
        let rows = most.min(side - step.row);
        (rows, u64::from(rows) * a_row)
    }

    fn after(&self, step: Step, rows: u32) -> Option<Step> {
        if step.row + rows < self.side_of(step) {
            return Some(Step {
                row: step.row + rows,
                ..step
            });
        }
        let (face, level) = if step.face < 5 {
            (step.face + 1, step.level)
        } else {
            (0, step.level + 1)
        };
        let next = Step {
            face,
            level,
            row: 0,
            ..step
        };
        if level <= self.side {
            Some(next)
        } else if step.prefilter {
            None
        } else {
            Some(Step {
                prefilter: true,
                level: 0,
                ..next
            })
        }
    }

    fn draw<D: Device>(
        &self,
        filter: &Filter,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        step: Step,
        rows: u32,
    ) -> DeviceResult<()> {
        let into = match &self.source {
            Some(source) if !step.prefilter => source,
            _ => &self.target,
        };
        let into = gpu.texture_view(device, into, label(step.prefilter), &face_view(step.level, step.face))?;
        let (draws, reads) = match (&self.source, step.prefilter, self.light) {
            (Some(source), true, _) => {
                let cube = cube_view(gpu, device, source, false, self.side)?;
                (Draws::Prefilter, Some((cube.view, cube.generation)))
            }
            (Some(source), false, _) if step.level > 0 => {
                let above = face_view(step.level - 1, step.face);
                let above = gpu.texture_view(device, source, label(false), &above)?;
                (Draws::Reduce, Some((above.view, above.generation)))
            }
            (_, _, Light::Cube(view, generation)) => (Draws::Prefilter, Some((view, generation))),
            (_, _, Light::Panorama(view, generation)) => (Draws::Panorama, Some((view, generation))),
            (_, _, Light::Studio) => (Draws::Studio, None),
        };
        let side = self.side_of(step);
        let mut commands = [PassCommand::SetPipeline(filter.pipelines[draws as usize]); 4];
        commands[1] = PassCommand::SetScissor {
            x: 0,
            y: step.row,
            width: side,
            height: rows,
        };
        commands[2] = PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: step.face | step.level << 3 | self.samples << 7 | self.side << 11,
            instance_count: 1,
        };
        let mut count = 3;
        if let Some((view, generation)) = reads {
            let cube = draws == Draws::Prefilter;
            let group = gpu.bind_group(
                device,
                Label::new("environment", "filter", if cube { "cube" } else { "image" }),
                filter.layouts[usize::from(cube)],
                &[
                    BindEntry {
                        binding: u32::from(cube),
                        resource: BindingResource::TextureView(view),
                        generation,
                    },
                    BindEntry {
                        binding: 2,
                        resource: BindingResource::Sampler(filter.sampler),
                        generation: 0,
                    },
                ],
            )?;
            commands[3] = PassCommand::SetBindGroup {
                index: 0,
                group,
                offset_first: 0,
                offset_count: 0,
            };
            commands.swap(2, 3);
            count = 4;
        }
        // a face's first band clears it; the next ones keep what is there
        let load = if step.row == 0 {
            ColorLoad::Clear([0.0; 4])
        } else {
            ColorLoad::Load
        };
        device.render_pass(
            encoder,
            &RenderPassDesc {
                label: "environment/filter/level",
                color: &[ColorAttachment {
                    view: into.view,
                    load,
                    store: true,
                }],
                depth: None,
                timestamp: None,
            },
            &commands[..count],
            &[],
        )
    }
}
