//! The headless device (ADR 0827; `api-and-models.md` sections 7.1 and 10.3): a [`render_device::Device`] with no GPU
//! behind it, which records every pass and draw it is given into a [`DrawLog`]. The core's native tests draw through
//! it and read the log, where the engine's tests read Babylon's NullEngine today.
//!
//! What it models, because the core's logic depends on it:
//! - ids: each `*_create` returns a fresh, non-null id (one counter for every kind, so an id of the wrong kind never
//!   matches by accident);
//! - pipelines: a requested pipeline is `Pending` until the next [`Device::poll`], then `Ready`, so a test sees the
//!   frame in which draws are skipped;
//! - passes: a pass that sets a pipeline which is not `Ready`, or records into an encoder that is not open, is
//!   refused and logs nothing;
//! - imports: the texture a slot holds.
//!
//! What it does not: it keeps no buffer or texture contents, checks no descriptor, and reports no timings
//! ([`Caps::timestamps`] is false).

#![no_std]

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;
use core::any::Any;

use render_device::{
    BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId, BufferDesc, BufferId, Caps,
    Device, DeviceError, DeviceResult, EncoderId, IndexFormat, PassCommand, PipelineId,
    PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId, ShaderDesc,
    ShaderId, TextureDesc, TextureId, TextureViewDesc, TextureViewId, TextureWrite, Timestamp,
};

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
    pub timestamp: Option<u32>,
    pub draws: Vec<DrawRecord>,
    /// Whether the pass's encoder has been submitted.
    pub submitted: bool,
}

/// Everything the device was asked to draw, in call order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DrawLog {
    pub passes: Vec<PassRecord>,
    /// Encoders submitted.
    pub submits: u32,
    /// [`Device::frame_end`] calls.
    pub frames: u32,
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
}

/// The recording device.
#[derive(Debug, Default)]
pub struct NullDevice {
    last_id: u32,
    pipelines: Vec<(PipelineId, PipelineState)>,
    open: Vec<EncoderId>,
    imported: Vec<(u32, TextureId)>,
    log: DrawLog,
}

impl NullDevice {
    pub fn new() -> Self {
        NullDevice::default()
    }

    /// What has been recorded so far.
    pub fn log(&self) -> &DrawLog {
        &self.log
    }

    /// Hands the log over and starts an empty one (a test reads one frame at a time).
    pub fn take_log(&mut self) -> DrawLog {
        core::mem::take(&mut self.log)
    }

    fn next_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }
}

/// Runs `commands` as a pass would and returns its draws, or the reason the pass is refused.
fn record(
    commands: &[PassCommand],
    pipelines: &[(PipelineId, PipelineState)],
) -> DeviceResult<Vec<DrawRecord>> {
    let mut state = DrawRecord::default();
    let mut draws = Vec::new();
    for command in commands {
        match *command {
            PassCommand::SetPipeline(pipeline) => {
                let ready = pipelines
                    .iter()
                    .any(|&(id, s)| id == pipeline && s == PipelineState::Ready);
                if !ready {
                    return Err(DeviceError::BadHandle);
                }
                state.pipeline = pipeline;
            }
            PassCommand::SetBindGroup { index, group, .. } => {
                *state
                    .bind_groups
                    .get_mut(index as usize)
                    .ok_or(DeviceError::BadDescriptor)? = group;
            }
            PassCommand::SetVertexBuffer { slot, buffer, .. } => {
                *state
                    .vertex_buffers
                    .get_mut(slot as usize)
                    .ok_or(DeviceError::BadDescriptor)? = buffer;
            }
            PassCommand::SetIndexBuffer { buffer, format, .. } => {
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

    fn poll(&mut self) {
        for (_, state) in &mut self.pipelines {
            if *state == PipelineState::Pending {
                *state = PipelineState::Ready;
            }
        }
    }

    fn buffer_create(&mut self, _desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        Ok(BufferId(self.next_id()))
    }

    fn buffer_write(&mut self, buffer: BufferId, _offset: u64, _data: &[u8]) -> DeviceResult<()> {
        if buffer.is_null() {
            return Err(DeviceError::BadHandle);
        }
        Ok(())
    }

    fn buffer_destroy(&mut self, _buffer: BufferId) {}

    fn texture_create(&mut self, _desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        Ok(TextureId(self.next_id()))
    }

    fn texture_write(
        &mut self,
        texture: TextureId,
        _write: &TextureWrite,
        _data: &[u8],
    ) -> DeviceResult<()> {
        if texture.is_null() {
            return Err(DeviceError::BadHandle);
        }
        Ok(())
    }

    fn texture_view_create(
        &mut self,
        texture: TextureId,
        _desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        if texture.is_null() {
            return Err(DeviceError::BadHandle);
        }
        Ok(TextureViewId(self.next_id()))
    }

    fn texture_import(
        &mut self,
        slot: u32,
        _source: &dyn Any,
        _desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
        let texture = TextureId(self.next_id());
        match self.imported.iter_mut().find(|(s, _)| *s == slot) {
            Some(entry) => entry.1 = texture,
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

    fn texture_view_destroy(&mut self, _view: TextureViewId) {}

    fn texture_destroy(&mut self, texture: TextureId) {
        self.imported.retain(|&(_, held)| held != texture);
    }

    fn sampler_create(&mut self, _desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        Ok(SamplerId(self.next_id()))
    }

    fn sampler_destroy(&mut self, _sampler: SamplerId) {}

    fn shader_create(&mut self, _desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        Ok(ShaderId(self.next_id()))
    }

    fn shader_destroy(&mut self, _shader: ShaderId) {}

    fn bind_group_layout_create(
        &mut self,
        _desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        Ok(BindGroupLayoutId(self.next_id()))
    }

    fn bind_group_layout_destroy(&mut self, _layout: BindGroupLayoutId) {}

    fn bind_group_create(&mut self, _desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        Ok(BindGroupId(self.next_id()))
    }

    fn bind_group_destroy(&mut self, _group: BindGroupId) {}

    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        if desc.shader.is_null() {
            return Err(DeviceError::BadHandle);
        }
        let pipeline = PipelineId(self.next_id());
        self.pipelines.push((pipeline, PipelineState::Pending));
        Ok(pipeline)
    }

    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        self.pipelines
            .iter()
            .find(|&&(id, _)| id == pipeline)
            .map_or(PipelineState::Failed, |&(_, state)| state)
    }

    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        self.pipelines.retain(|&(id, _)| id != pipeline);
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
        let draws = record(commands, &self.pipelines)?;
        self.log.passes.push(PassRecord {
            label: String::from(desc.label),
            encoder,
            color: desc.color.iter().map(|a| a.view).collect(),
            depth: desc.depth.map(|a| a.view),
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
        Ok(())
    }

    fn timestamps_take(&mut self, _out: &mut [Timestamp]) -> usize {
        0
    }
}
