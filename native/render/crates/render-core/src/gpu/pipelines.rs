//! Shader modules, render pipelines and compute pipelines (CM3, seam S0b) through the context (task C4a): the
//! pipeline manager
//! ([`crate::pipeline`]) makes what it makes here, so a module and a pipeline carry a three-part label as every other
//! object of the context does (ruling R24), are counted in [`super::GpuOut::made`], and are asked of a device only
//! after the context has met that device's attach ([`GpuContext::sync`]).
//!
//! Neither is pooled: a module or a pipeline is made once a key and kept by the manager, which destroys it.

use render_device::{
    ComputePipelineDesc, ComputePipelineId, Device, DeviceResult, PipelineId, RenderPipelineDesc,
    ShaderDesc, ShaderId,
};

use super::{GpuContext, Label, LabelText};

/// What a refusal of a pipeline is said of.
const PIPELINE: &str = "pipeline";

impl GpuContext {
    /// A shader module of `wgsl` named `label`. Refused with [`render_device::DeviceError::BadDescriptor`] for a
    /// label that is not three parts, and with the device's refusal.
    pub fn shader<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        wgsl: &str,
    ) -> DeviceResult<ShaderId> {
        const WHAT: &str = "shader module";
        self.sync(device);
        let text = label
            .text()
            .map_err(|error| self.refuse(WHAT, &LabelText::NONE, error, None))?;
        let shader = device
            .shader_create(&ShaderDesc {
                label: text.as_str(),
                wgsl,
            })
            .map_err(|error| self.refuse(WHAT, &text, error, device.refusal()))?;
        self.made += 1;
        Ok(shader)
    }

    /// Starts making the pipeline `desc` describes, named `label` (whatever `desc.label` holds), and returns at once:
    /// the device's [`Device::render_pipeline_request`]. Refusals as [`Self::shader`]'s.
    pub fn render_pipeline<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        self.sync(device);
        let text = label
            .text()
            .map_err(|error| self.refuse(PIPELINE, &LabelText::NONE, error, None))?;
        let pipeline = device
            .render_pipeline_request(&RenderPipelineDesc {
                label: text.as_str(),
                ..*desc
            })
            .map_err(|error| self.refuse(PIPELINE, &text, error, device.refusal()))?;
        self.made += 1;
        Ok(pipeline)
    }

    /// [`Self::render_pipeline`] for a compute pipeline: the device's [`Device::compute_pipeline_request`].
    pub fn compute_pipeline<D: Device>(
        &mut self,
        device: &mut D,
        label: Label<'_>,
        desc: &ComputePipelineDesc<'_>,
    ) -> DeviceResult<ComputePipelineId> {
        self.sync(device);
        let text = label
            .text()
            .map_err(|error| self.refuse(PIPELINE, &LabelText::NONE, error, None))?;
        let pipeline = device
            .compute_pipeline_request(&ComputePipelineDesc {
                label: text.as_str(),
                ..*desc
            })
            .map_err(|error| self.refuse(PIPELINE, &text, error, device.refusal()))?;
        self.made += 1;
        Ok(pipeline)
    }
}
