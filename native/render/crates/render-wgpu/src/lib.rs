//! The wgpu backend of the device interface (ADR 0827; `api-and-models.md` sections 7.1 and 7.3, `architecture.md`
//! sections 2.2 and 3.2). wgpu is the owner's fork pinned in the workspace manifest: 31.0.1 plus asynchronous
//! pipeline creation (`Device::create_render_pipeline_async`, the backport of gfx-rs/wgpu#10438).
//!
//! **Web only in the proof.** wgpu is built with its `webgpu` backend alone: no WebGL, no wgpu-core and no naga in the
//! module; WGSL goes to the browser as text. The host makes the `GPUDevice` and this backend receives it through the
//! `requestAdapter` shim ([`web::attach`]), because wgpu has no "adopt this device" constructor.
//!
//! **Stub (proof task P1).** [`WgpuDevice`] refuses every call with [`DeviceError::NotImplemented`]. Task P7a fills
//! the attach and the first draw, P8 a surface on an `OffscreenCanvas` and presenting ([`Device::frame_end`]), P7b
//! what the cascade passes need.

use core::any::Any;

use render_device::{
    BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId, BufferDesc, BufferId, Caps,
    Device, DeviceError, DeviceResult, EncoderId, PassCommand, PipelineId, PipelineState,
    RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId, ShaderDesc, ShaderId, TextureDesc,
    TextureId, TextureViewDesc, TextureViewId, TextureWrite, Timestamp,
};

#[cfg(target_arch = "wasm32")]
pub mod web;

/// A wgpu device and queue behind [`Device`]. Made by [`web::attach`].
#[derive(Debug)]
pub struct WgpuDevice {
    _private: (),
}

impl Device for WgpuDevice {
    fn caps(&self) -> Caps {
        Caps::default()
    }

    fn poll(&mut self) {}

    fn buffer_create(&mut self, _desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        Err(DeviceError::NotImplemented)
    }

    fn buffer_write(&mut self, _buffer: BufferId, _offset: u64, _data: &[u8]) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn buffer_destroy(&mut self, _buffer: BufferId) {}

    fn texture_create(&mut self, _desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        Err(DeviceError::NotImplemented)
    }

    fn texture_write(
        &mut self,
        _texture: TextureId,
        _write: &TextureWrite,
        _data: &[u8],
    ) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn texture_view_create(
        &mut self,
        _texture: TextureId,
        _desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        Err(DeviceError::NotImplemented)
    }

    fn texture_import(
        &mut self,
        _slot: u32,
        _source: &dyn Any,
        _desc: &TextureDesc<'_>,
    ) -> DeviceResult<TextureId> {
        Err(DeviceError::NotImplemented)
    }

    fn texture_imported(&self, _slot: u32) -> Option<TextureId> {
        None
    }

    fn texture_view_destroy(&mut self, _view: TextureViewId) {}

    fn texture_destroy(&mut self, _texture: TextureId) {}

    fn sampler_create(&mut self, _desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        Err(DeviceError::NotImplemented)
    }

    fn sampler_destroy(&mut self, _sampler: SamplerId) {}

    fn shader_create(&mut self, _desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        Err(DeviceError::NotImplemented)
    }

    fn shader_destroy(&mut self, _shader: ShaderId) {}

    fn bind_group_layout_create(
        &mut self,
        _desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        Err(DeviceError::NotImplemented)
    }

    fn bind_group_layout_destroy(&mut self, _layout: BindGroupLayoutId) {}

    fn bind_group_create(&mut self, _desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        Err(DeviceError::NotImplemented)
    }

    fn bind_group_destroy(&mut self, _group: BindGroupId) {}

    fn render_pipeline_request(
        &mut self,
        _desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        Err(DeviceError::NotImplemented)
    }

    fn render_pipeline_state(&self, _pipeline: PipelineId) -> PipelineState {
        PipelineState::Failed
    }

    fn render_pipeline_destroy(&mut self, _pipeline: PipelineId) {}

    fn encoder_begin(&mut self, _label: &str) -> DeviceResult<EncoderId> {
        Err(DeviceError::NotImplemented)
    }

    fn render_pass(
        &mut self,
        _encoder: EncoderId,
        _desc: &RenderPassDesc<'_>,
        _commands: &[PassCommand],
        _dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn submit(&mut self, _encoder: EncoderId) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn frame_end(&mut self) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn timestamps_take(&mut self, _out: &mut [Timestamp]) -> usize {
        0
    }
}
