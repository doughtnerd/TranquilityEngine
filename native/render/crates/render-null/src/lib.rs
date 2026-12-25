//! The headless device (ADR 0827; `api-and-models.md` sections 7.1 and 10.3): a [`render_device::Device`] with no GPU
//! behind it, which records every pass and draw it is given into a [`DrawLog`]. The core's native tests draw through
//! it and read the log, where the engine's tests read Babylon's NullEngine today.
//!
//! What it models, because the core's logic depends on it:
//! - ids: each `*_create` returns a fresh, non-null id (one counter for every kind, so an id of the wrong kind never
//!   matches by accident);
//! - pipelines: a requested pipeline is `Pending` until the next [`Device::poll`], then `Ready`, so a test sees the
//!   frame in which draws are skipped. One made of a shader module with no text is `Failed` instead, as a shader
//!   the platform cannot compile fails the pipelines made of it, and [`Device::pipeline_error`] says so;
//! - passes: a pass that sets a pipeline which is not `Ready`, or records into an encoder that is not open, or
//!   names a dead id, is refused and logs nothing. Dead as the interface says: a buffer, a bind group or a view
//!   this device did not make or has destroyed, a view of a texture that is gone, a bind group made with one;
//! - imports: the texture a slot holds. A second import into a slot replaces it, and the first texture is gone;
//! - what a pass was begun with: the depth target's view and whether it was loaded or cleared (and to what), and
//!   for a view the texture and the layer it shows ([`NullDevice::view`]);
//! - every object made, with its label ([`DrawLog::made`]), and every draw with its pass's and pipeline's labels
//!   ([`NullDevice::draws`]): the log is this device's purpose, as a GPU's picture is a GPU's, so it is the device's
//!   own interface and not a test hook (task C12);
//! - what was made: a pipeline's raster state and entry points ([`NullDevice::pipeline`]), a bind group's entries
//!   ([`NullDevice::bind_group`]), and each buffer write's place and length ([`DrawLog::writes`]);
//! - attaches: every device has its own [`Device::epoch`], while its ids start from 1 again, as a real backend's
//!   pools do: an id kept from another device may name something else here;
//! - surfaces: a surface has a frame's view only once it is configured, the same view until the frame ends, and
//!   [`Device::frame_end`] presents what was acquired and kills its view, as does a configure in the middle of a
//!   frame. A pass that names a surface's view of a frame that is over is refused.
//!
//! What it does not: it keeps no buffer or texture contents, checks no descriptor but a surface's size, and reports
//! no timings ([`Caps::timestamps`] is false). A surface here always has a frame: nothing makes it lost or outdated.

#![no_std]

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;
use core::any::Any;
use core::sync::atomic::{AtomicU32, Ordering};

use render_device::{
    BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId,
    BindingResource, BufferDesc, BufferId, Caps, CullMode, DepthLoad, DepthState, Device,
    DeviceError, DeviceResult, EncoderId, FrontFace, IndexFormat, PassCommand, PipelineId,
    PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId, ShaderDesc,
    ShaderId, SurfaceDesc, SurfaceId, TextureDesc, TextureFormat, TextureId, TextureViewDesc,
    TextureViewId, TextureWrite, Timestamp,
};

/// How many devices have been made: the next one's [`Device::epoch`] is one more.
static EPOCHS: AtomicU32 = AtomicU32::new(0);

/// The bind group indices and vertex buffer slots a [`DrawRecord`] keeps.
pub const SLOTS: usize = 4;

/// One draw, with the state that was set when it ran. A slot nothing was set in holds the null id.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DrawRecord {
    pub pipeline: PipelineId,
    pub bind_groups: [BindGroupId; SLOTS],
    pub vertex_buffers: [BufferId; SLOTS],
    /// Null for a draw that is not indexed.
    pub index_buffer: BufferId,
    /// `Some` for an indexed draw.
    pub index_format: Option<IndexFormat>,
    /// The first vertex, or the first index of an indexed draw.
    pub first: u32,
    /// Vertices, or indices of an indexed draw.
    pub count: u32,
    pub base_vertex: i32,
    pub first_instance: u32,
    pub instance_count: u32,
}

/// One recorded render pass.
#[derive(Clone, Debug, PartialEq)]
pub struct PassRecord {
    pub label: String,
    pub encoder: EncoderId,
    pub color: Vec<TextureViewId>,
    pub depth: Option<TextureViewId>,
    /// How the depth target was begun: loaded, or cleared to a depth. `None` without a depth target.
    pub depth_load: Option<DepthLoad>,
    pub timestamp: Option<u32>,
    pub draws: Vec<DrawRecord>,
    /// Whether the pass's encoder has been submitted.
    pub submitted: bool,
}

/// One presented frame of a surface.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PresentRecord {
    pub surface: SurfaceId,
    /// The view [`Device::surface_acquire`] gave for the frame: what its passes drew into.
    pub view: TextureViewId,
    /// How the surface was configured when the frame was acquired.
    pub desc: SurfaceDesc,
}

/// One [`Device::buffer_write`]: where, and how much. The bytes are not kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WriteRecord {
    pub buffer: BufferId,
    pub offset: u64,
    pub bytes: u64,
}

/// What a view shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewRecord {
    pub texture: TextureId,
    pub base_layer: u32,
    /// 0: every layer from `base_layer` on.
    pub layer_count: u32,
}

/// What a pipeline was asked for.
#[derive(Clone, Debug, PartialEq)]
pub struct PipelineRecord {
    pub label: String,
    pub shader: ShaderId,
    pub vertex_entry: String,
    pub fragment_entry: Option<String>,
    pub layouts: Vec<BindGroupLayoutId>,
    /// Each vertex buffer's stride.
    pub vertex_strides: Vec<u32>,
    /// Each vertex buffer's attribute count.
    pub vertex_attributes: Vec<u32>,
    pub cull: CullMode,
    pub front_face: FrontFace,
    pub depth: Option<DepthState>,
    pub color_targets: u32,
    pub state: PipelineState,
}

/// The kinds of object a [`MadeRecord`] names: every `*_create` and `*_request` of [`Device`] that takes a label.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MadeKind {
    Buffer,
    Texture,
    View,
    Sampler,
    Shader,
    BindGroupLayout,
    BindGroup,
    Pipeline,
}

/// One object the device made, with the label it was asked for under (`<pass>/<feature>/<asset-or-view>`,
/// `api-and-models.md` section 7.5). A refused call makes nothing and logs nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MadeRecord {
    pub kind: MadeKind,
    /// The id the call returned (the handle's number; its kind is `kind`).
    pub id: u32,
    pub label: String,
}

/// One draw as the diagnostics read it (`api-and-models.md` section 10.3, `RenderDiagnostics.draws`): the pass it was
/// drawn in, the pipeline it was drawn with, and the instances it drew.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawEntry<'a> {
    /// The pass's label.
    pub pass: &'a str,
    /// The pipeline's label: the text of its key. Empty for a pipeline destroyed since the draw.
    pub pipeline: &'a str,
    /// The draw as it was recorded.
    pub draw: &'a DrawRecord,
}

/// Everything the device was asked to make and draw, in call order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DrawLog {
    /// Every object made, with its label, in call order. Encoders are not objects kept (a pass carries its label);
    /// imports and surfaces are not made by the device and have no label.
    pub made: Vec<MadeRecord>,
    pub passes: Vec<PassRecord>,
    /// Every buffer write, in call order.
    pub writes: Vec<WriteRecord>,
    /// [`Device::poll`] calls.
    pub polls: u32,
    /// Encoders submitted.
    pub submits: u32,
    /// [`Device::frame_end`] calls.
    pub frames: u32,
    /// The frames presented, in the order [`Device::frame_end`] presented them (surfaces in the order they were
    /// made).
    pub presents: Vec<PresentRecord>,
}

impl DrawLog {
    /// Draws over every pass.
    pub fn draw_count(&self) -> usize {
        self.passes.iter().map(|pass| pass.draws.len()).sum()
    }

    /// Instances over every draw of every pass.
    pub fn instance_count(&self) -> u64 {
        self.passes
            .iter()
            .flat_map(|pass| pass.draws.iter())
            .map(|draw| u64::from(draw.instance_count))
            .sum()
    }

    /// The objects of `kind` made, in call order.
    pub fn made_of(&self, kind: MadeKind) -> impl Iterator<Item = &MadeRecord> {
        self.made.iter().filter(move |made| made.kind == kind)
    }
}

/// A surface: how it is configured, and the view of the frame under way.
#[derive(Debug)]
struct Surface {
    id: SurfaceId,
    desc: Option<SurfaceDesc>,
    acquired: Option<TextureViewId>,
}

/// The recording device.
#[derive(Debug)]
pub struct NullDevice {
    epoch: u32,
    last_id: u32,
    pipelines: Vec<(PipelineId, PipelineRecord)>,
    /// The live buffers, textures and shaders (a shader with whether it has text), views and bind groups.
    buffers: Vec<BufferId>,
    textures: Vec<TextureId>,
    shaders: Vec<(ShaderId, bool)>,
    views: Vec<(TextureViewId, ViewRecord)>,
    groups: Vec<(BindGroupId, Vec<BindGroupEntry>)>,
    open: Vec<EncoderId>,
    imported: Vec<(u32, TextureId)>,
    surfaces: Vec<Surface>,
    /// The surface views whose frame is over, oldest first: a pass that names one is refused. A view's id is never
    /// used again, so the list only needs the ids themselves.
    ended_views: Vec<TextureViewId>,
    log: DrawLog,
}

impl Default for NullDevice {
    fn default() -> Self {
        NullDevice::new()
    }
}

impl NullDevice {
    /// A device of its own epoch, whose ids start from 1.
    pub fn new() -> Self {
        NullDevice {
            epoch: EPOCHS
                .fetch_add(1, Ordering::Relaxed)
                .wrapping_add(1)
                .max(1),
            last_id: 0,
            pipelines: Vec::new(),
            buffers: Vec::new(),
            textures: Vec::new(),
            shaders: Vec::new(),
            views: Vec::new(),
            groups: Vec::new(),
            open: Vec::new(),
            imported: Vec::new(),
            surfaces: Vec::new(),
            ended_views: Vec::new(),
            log: DrawLog::default(),
        }
    }

    /// What a live view shows; `None` for an id that is no view, and for a view whose texture is gone.
    pub fn view(&self, view: TextureViewId) -> Option<ViewRecord> {
        self.views
            .iter()
            .find(|(id, record)| *id == view && self.textures.contains(&record.texture))
            .map(|&(_, record)| record)
    }

    /// What a pipeline was asked for, and its state.
    pub fn pipeline(&self, pipeline: PipelineId) -> Option<&PipelineRecord> {
        self.pipelines
            .iter()
            .find(|(id, _)| *id == pipeline)
            .map(|(_, record)| record)
    }

    /// The entries a live bind group was made with.
    pub fn bind_group(&self, group: BindGroupId) -> Option<&[BindGroupEntry]> {
        self.groups
            .iter()
            .find(|(id, _)| *id == group)
            .map(|(_, entries)| entries.as_slice())
    }

    /// Whether `buffer` is one this device made and has not destroyed.
    pub fn buffer_alive(&self, buffer: BufferId) -> bool {
        self.buffers.contains(&buffer)
    }

    /// Whether a pass can draw into `view`: a surface's view of the frame under way, or a live view of a live
    /// texture.
    fn target_alive(&self, view: TextureViewId) -> bool {
        self.view(view).is_some()
            || self
                .surfaces
                .iter()
                .any(|surface| surface.acquired == Some(view))
    }

    /// Whether a bind group can be set: it is alive, and so is every view it was made with.
    fn group_usable(&self, group: BindGroupId) -> bool {
        self.bind_group(group).is_some_and(|entries| {
            entries.iter().all(|entry| match entry.resource {
                BindingResource::TextureView(view) => self.view(view).is_some(),
                _ => true,
            })
        })
    }

    /// What has been recorded so far.
    pub fn log(&self) -> &DrawLog {
        &self.log
    }

    /// Hands the log over and starts an empty one (a test reads one frame at a time).
    pub fn take_log(&mut self) -> DrawLog {
        core::mem::take(&mut self.log)
    }

    /// Every draw of the log, in call order, with its pass's label and its pipeline's: what
    /// `RenderDiagnostics.draws` reports (pass, pipeline key, the batch's instances).
    pub fn draws(&self) -> impl Iterator<Item = DrawEntry<'_>> {
        self.log.passes.iter().flat_map(move |pass| {
            pass.draws.iter().map(move |draw| DrawEntry {
                pass: pass.label.as_str(),
                pipeline: self
                    .pipeline(draw.pipeline)
                    .map_or("", |record| record.label.as_str()),
                draw,
            })
        })
    }

    fn next_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }

    /// A fresh id, logged as made of `kind` under `label`.
    fn make(&mut self, kind: MadeKind, label: &str) -> u32 {
        let id = self.next_id();
        self.log.made.push(MadeRecord {
            kind,
            id,
            label: String::from(label),
        });
        id
    }
}

/// Runs `commands` as a pass would on `device` and returns its draws, or the reason the pass is refused.
fn record(device: &NullDevice, commands: &[PassCommand]) -> DeviceResult<Vec<DrawRecord>> {
    let mut state = DrawRecord::default();
    let mut draws = Vec::new();
    for command in commands {
        match *command {
            PassCommand::SetPipeline(pipeline) => {
                let ready = device
                    .pipeline(pipeline)
                    .is_some_and(|record| record.state == PipelineState::Ready);
                if !ready {
                    return Err(DeviceError::BadHandle);
                }
                state.pipeline = pipeline;
            }
            PassCommand::SetBindGroup { index, group, .. } => {
                if !device.group_usable(group) {
                    return Err(DeviceError::BadHandle);
                }
                *state
                    .bind_groups
                    .get_mut(index as usize)
                    .ok_or(DeviceError::BadDescriptor)? = group;
            }
            PassCommand::SetVertexBuffer { slot, buffer, .. } => {
                if !device.buffer_alive(buffer) {
                    return Err(DeviceError::BadHandle);
                }
                *state
                    .vertex_buffers
                    .get_mut(slot as usize)
                    .ok_or(DeviceError::BadDescriptor)? = buffer;
            }
            PassCommand::SetIndexBuffer { buffer, format, .. } => {
                if !device.buffer_alive(buffer) {
                    return Err(DeviceError::BadHandle);
                }
                state.index_buffer = buffer;
                state.index_format = Some(format);
            }
            PassCommand::SetViewport { .. } | PassCommand::SetScissor { .. } => {}
            PassCommand::Draw {
                first_vertex,
                vertex_count,
                first_instance,
                instance_count,
            } => {
                if state.pipeline.is_null() {
                    return Err(DeviceError::BadHandle);
                }
                draws.push(DrawRecord {
                    index_buffer: BufferId::NULL,
                    index_format: None,
                    first: first_vertex,
                    count: vertex_count,
                    base_vertex: 0,
                    first_instance,
                    instance_count,
                    ..state
                });
            }
            PassCommand::DrawIndexed {
                first_index,
                index_count,
                base_vertex,
                first_instance,
                instance_count,
            } => {
                if state.pipeline.is_null() || state.index_buffer.is_null() {
                    return Err(DeviceError::BadHandle);
                }
                draws.push(DrawRecord {
                    first: first_index,
                    count: index_count,
                    base_vertex,
                    first_instance,
                    instance_count,
                    ..state
                });
            }
        }
    }
    Ok(draws)
}

impl Device for NullDevice {
    fn caps(&self) -> Caps {
        Caps {
            timestamps: false,
            max_texture_size: 8192,
            max_array_layers: 256,
        }
    }

    fn epoch(&self) -> u32 {
        self.epoch
    }

    fn poll(&mut self) {
        self.log.polls += 1;
        let shaders = &self.shaders;
        for (_, record) in &mut self.pipelines {
            if record.state == PipelineState::Pending {
                // A module with no text does not compile, and what is made of it fails.
                let compiles = shaders
                    .iter()
                    .any(|&(id, has_text)| id == record.shader && has_text);
                record.state = if compiles {
                    PipelineState::Ready
                } else {
                    PipelineState::Failed
                };
            }
        }
    }

    fn buffer_create(&mut self, desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        // as the real backend: a buffer of no bytes is not one
        if desc.size == 0 {
            return Err(DeviceError::BadDescriptor);
        }
        let buffer = BufferId(self.make(MadeKind::Buffer, desc.label));
        self.buffers.push(buffer);
        Ok(buffer)
    }

    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        if !self.buffer_alive(buffer) {
            return Err(DeviceError::BadHandle);
        }
        self.log.writes.push(WriteRecord {
            buffer,
            offset,
            bytes: data.len() as u64,
        });
        Ok(())
    }

    fn buffer_destroy(&mut self, buffer: BufferId) {
        self.buffers.retain(|&held| held != buffer);
    }

    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        let texture = TextureId(self.make(MadeKind::Texture, desc.label));
        self.textures.push(texture);
        Ok(texture)
    }

    fn texture_write(
        &mut self,
        texture: TextureId,
        _write: &TextureWrite,
        _data: &[u8],
    ) -> DeviceResult<()> {
        if !self.textures.contains(&texture) {
            return Err(DeviceError::BadHandle);
        }
        Ok(())
    }

    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        if !self.textures.contains(&texture) {
            return Err(DeviceError::BadHandle);
        }
        let view = TextureViewId(self.make(MadeKind::View, desc.label));
        self.views.push((
            view,
            ViewRecord {
                texture,
                base_layer: desc.base_layer,
                layer_count: desc.layer_count,
            },
        ));
        Ok(view)
    }

    fn texture_import(
        &mut self,
        slot: u32,
        _source: &dyn Any,
        _desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
        let texture = TextureId(self.next_id());
        self.textures.push(texture);
        match self.imported.iter_mut().find(|(s, _)| *s == slot) {
            Some(entry) => {
                // The texture the slot held is gone, and its views with it.
                let old = core::mem::replace(&mut entry.1, texture);
                self.textures.retain(|&held| held != old);
            }
            None => self.imported.push((slot, texture)),
        }
        Ok(texture)
    }

    fn texture_imported(&self, slot: u32) -> Option<TextureId> {
        self.imported
            .iter()
            .find(|(s, _)| *s == slot)
            .map(|&(_, texture)| texture)
    }

    fn texture_view_destroy(&mut self, view: TextureViewId) {
        self.views.retain(|&(held, _)| held != view);
    }

    fn texture_destroy(&mut self, texture: TextureId) {
        self.textures.retain(|&held| held != texture);
        self.imported.retain(|&(_, held)| held != texture);
    }

    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        Ok(SamplerId(self.make(MadeKind::Sampler, desc.label)))
    }

    fn sampler_destroy(&mut self, _sampler: SamplerId) {}

    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        let shader = ShaderId(self.make(MadeKind::Shader, desc.label));
        self.shaders.push((shader, !desc.wgsl.trim().is_empty()));
        Ok(shader)
    }

    fn shader_destroy(&mut self, shader: ShaderId) {
        self.shaders.retain(|&(held, _)| held != shader);
    }

    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        Ok(BindGroupLayoutId(
            self.make(MadeKind::BindGroupLayout, desc.label),
        ))
    }

    fn bind_group_layout_destroy(&mut self, _layout: BindGroupLayoutId) {}

    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        for entry in desc.entries {
            let alive = match entry.resource {
                BindingResource::Buffer { buffer, .. } => self.buffer_alive(buffer),
                BindingResource::TextureView(view) => self.view(view).is_some(),
                BindingResource::Sampler(sampler) => !sampler.is_null(),
            };
            if !alive {
                return Err(DeviceError::BadHandle);
            }
        }
        let group = BindGroupId(self.make(MadeKind::BindGroup, desc.label));
        self.groups.push((group, desc.entries.to_vec()));
        Ok(group)
    }

    fn bind_group_destroy(&mut self, group: BindGroupId) {
        self.groups.retain(|(held, _)| *held != group);
    }

    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        if !self.shaders.iter().any(|&(held, _)| held == desc.shader) {
            return Err(DeviceError::BadHandle);
        }
        let pipeline = PipelineId(self.make(MadeKind::Pipeline, desc.label));
        self.pipelines.push((
            pipeline,
            PipelineRecord {
                label: String::from(desc.label),
                shader: desc.shader,
                vertex_entry: String::from(desc.vertex_entry),
                fragment_entry: desc.fragment_entry.map(String::from),
                layouts: desc.layouts.to_vec(),
                vertex_strides: desc.vertex_buffers.iter().map(|b| b.stride).collect(),
                vertex_attributes: desc
                    .vertex_buffers
                    .iter()
                    .map(|b| b.attributes.len() as u32)
                    .collect(),
                cull: desc.cull,
                front_face: desc.front_face,
                depth: desc.depth,
                color_targets: desc.color_targets.len() as u32,
                state: PipelineState::Pending,
            },
        ));
        Ok(pipeline)
    }

    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        self.pipeline(pipeline)
            .map_or(PipelineState::Failed, |record| record.state)
    }

    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str> {
        match self.pipeline(pipeline) {
            Some(record) if record.state == PipelineState::Failed => {
                Some("the shader module has no text")
            }
            _ => None,
        }
    }

    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        self.pipelines.retain(|(id, _)| *id != pipeline);
    }

    fn encoder_begin(&mut self, _label: &str) -> DeviceResult<EncoderId> {
        let encoder = EncoderId(self.next_id());
        self.open.push(encoder);
        Ok(encoder)
    }

    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        _dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        if !self.open.contains(&encoder) {
            return Err(DeviceError::BadHandle);
        }
        let targets = desc.color.iter().map(|target| target.view);
        if targets
            .chain(desc.depth.map(|target| target.view))
            .any(|view| self.ended_views.contains(&view) || !self.target_alive(view))
        {
            return Err(DeviceError::BadHandle);
        }
        let draws = record(self, commands)?;
        self.log.passes.push(PassRecord {
            label: String::from(desc.label),
            encoder,
            color: desc.color.iter().map(|a| a.view).collect(),
            depth: desc.depth.map(|a| a.view),
            depth_load: desc.depth.map(|a| a.load),
            timestamp: desc.timestamp,
            draws,
            submitted: false,
        });
        Ok(())
    }

    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()> {
        let Some(at) = self.open.iter().position(|&open| open == encoder) else {
            return Err(DeviceError::BadHandle);
        };
        self.open.swap_remove(at);
        for pass in &mut self.log.passes {
            if pass.encoder == encoder {
                pass.submitted = true;
            }
        }
        self.log.submits += 1;
        Ok(())
    }

    fn frame_end(&mut self) -> DeviceResult<()> {
        self.log.frames += 1;
        for surface in &mut self.surfaces {
            let (Some(view), Some(desc)) = (surface.acquired.take(), surface.desc) else {
                continue;
            };
            self.ended_views.push(view);
            self.log.presents.push(PresentRecord {
                surface: surface.id,
                view,
                desc,
            });
        }
        Ok(())
    }

    /// Any `target` is taken: there is nothing behind a surface here.
    fn surface_create(&mut self, _target: &dyn Any) -> DeviceResult<SurfaceId> {
        let id = SurfaceId(self.next_id());
        self.surfaces.push(Surface {
            id,
            desc: None,
            acquired: None,
        });
        Ok(id)
    }

    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat> {
        if self.surfaces.iter().any(|held| held.id == surface) {
            Ok(TextureFormat::Bgra8Unorm)
        } else {
            Err(DeviceError::BadHandle)
        }
    }

    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()> {
        let held = self
            .surfaces
            .iter_mut()
            .find(|held| held.id == surface)
            .ok_or(DeviceError::BadHandle)?;
        if desc.width == 0 || desc.height == 0 {
            return Err(DeviceError::BadDescriptor);
        }
        held.desc = Some(*desc);
        // The frame under way is given up: it is not presented, and its view is dead.
        self.ended_views.extend(held.acquired.take());
        Ok(())
    }

    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId> {
        let at = self
            .surfaces
            .iter()
            .position(|held| held.id == surface && held.desc.is_some())
            .ok_or(DeviceError::BadHandle)?;
        if let Some(view) = self.surfaces[at].acquired {
            return Ok(view);
        }
        let view = TextureViewId(self.next_id());
        self.surfaces[at].acquired = Some(view);
        Ok(view)
    }

    fn surface_destroy(&mut self, surface: SurfaceId) {
        if let Some(at) = self.surfaces.iter().position(|held| held.id == surface) {
            let held = self.surfaces.remove(at);
            self.ended_views.extend(held.acquired);
        }
    }

    fn timestamps_take(&mut self, _out: &mut [Timestamp]) -> usize {
        0
    }
}
