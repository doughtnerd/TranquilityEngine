//! The backend where the proof does not draw (any target but wasm32): [`WgpuDevice`] exists so the crates above
//! build and test on the host, and refuses every call with [`DeviceError::NotImplemented`]. Stage (c) adds the native
//! backends.

use core::any::Any;

use render_device::{
    BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId, BufferDesc, BufferId, Caps,
    Device, DeviceError, DeviceResult, EncoderId, PassCommand, PipelineId, PipelineState,
    RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId, ShaderDesc, ShaderId, SurfaceDesc,
    SurfaceId, TextureCopy, TextureDesc, TextureFormat, TextureId, TextureViewDesc, TextureViewId, TextureWrite,
    Timestamp,
};

/// The backend's device on a target the proof does not draw on: nothing makes one, and every call is refused.
#[derive(Debug)]
pub struct WgpuDevice {
    _private: (),
}

impl WgpuDevice {
    /// Whether the GPU device was lost. Never, here.
    pub fn is_lost(&self) -> bool {
        false
    }

    /// Grows the import slots to the host's `Capacities.import_slots` (task B20). Refused, here.
    pub fn reserve_import_slots(&mut self, _capacity: u32) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    /// The surface made on the canvas the device was attached with. None, here.
    pub fn attached_surface(&self) -> Option<SurfaceId> {
        None
    }
}

impl Device for WgpuDevice {
    fn caps(&self) -> Caps {
        Caps::default()
    }

    /// Nothing makes one of these, so one number does for all.
    fn epoch(&self) -> u32 {
        1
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
        _desc: Option<&TextureDesc<'_>>,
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

    /// Nothing was asked of a platform, so nothing was said.
    fn pipeline_error(&self, _pipeline: PipelineId) -> Option<&str> {
        None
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

    fn texture_copy(&mut self, _encoder: EncoderId, _copy: &TextureCopy) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn submit(&mut self, _encoder: EncoderId) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn frame_end(&mut self) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn surface_create(&mut self, _target: &dyn Any) -> DeviceResult<SurfaceId> {
        Err(DeviceError::NotImplemented)
    }

    fn surface_format(&self, _surface: SurfaceId) -> DeviceResult<TextureFormat> {
        Err(DeviceError::NotImplemented)
    }

    fn surface_configure(&mut self, _surface: SurfaceId, _desc: &SurfaceDesc) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    fn surface_acquire(&mut self, _surface: SurfaceId) -> DeviceResult<TextureViewId> {
        Err(DeviceError::NotImplemented)
    }

    fn surface_destroy(&mut self, _surface: SurfaceId) {}

    fn timestamps_take(&mut self, _out: &mut [Timestamp]) -> usize {
        0
    }
}
