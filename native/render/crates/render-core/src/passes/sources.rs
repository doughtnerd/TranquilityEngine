//! The core frame's one dispatching [`PipelineSource`] (seam T16): the source the pipeline manager is serviced with
//! for the core frame's passes. It reads a key's pass from its range ([`keys::pass_of`]) and asks the
//! [`PipelineSource`] in that pass's own file, so a pass adds pipelines by editing its file alone.
//!
//! **The kinds** (CM3's seam S0c, `passes/kinds`). The source holds the frame's table of kinds beside the passes: a
//! key in a range a kind owns (`Kind::KEYS`: its own passes' render and compute pipelines) is the kind's to
//! describe, and the four passes that draw the kinds' records are handed the table, so a draw's module is made with
//! the chunks of its key's kind and its pipeline reads the kind's stream.
//!
//! **Module keys stay apart across passes.** The manager shares a module between keys whose `module_key` is equal;
//! two passes could answer the same value for different texts, so the module key this source answers is the pass's
//! own with the key's range in its high byte (a pass's own module key keeps to the low 56 bits).
//!
//! A key in no pass's range and no kind's, or in the cascades' (the cascade pass keeps its own pipelines through
//! `pipeline_request` until it moves onto the manager, C17), answers "no such pipeline": `module_text` false, which
//! fails the key.

use alloc::string::String;

use render_device::{BindGroupLayoutId, ComputePipelineDesc, RenderPipelineDesc, ShaderId};

use super::kinds::Kinds;
use super::material_shape::Shapes;
use super::{colour, fog, froxels, gbuffer, global_illumination, local_shadows, many_lights, present, shadows, sky, temporal, tonemap};
use crate::gpu::Label;
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::PipelineSource;

/// The bits of a pass's own module key the dispatching source keeps.
const MODULE_MASK: u64 = (1 << 56) - 1;

/// The core frame's dispatching source: each pass's own source, by its key range, and the frame's kinds. Made by
/// [`super::core_pipelines`] (the engine's kinds) and [`super::core_pipelines_with`] (another table).
#[derive(Debug)]
pub struct CorePipelines<'a, K: Kinds = super::kinds::BuiltIn> {
    pub(super) shadows: &'a shadows::ShadowsState,
    pub(super) local_shadows: &'a local_shadows::LocalShadowsState,
    /// Group 1's layouts by what a scene pass's key declares.
    pub(super) shapes: &'a Shapes,
    /// Group 3's layout, null until a lit pass has drawn on the device.
    pub(super) lighting: BindGroupLayoutId,
    pub(super) gbuffer: &'a gbuffer::GbufferState,
    pub(super) many_lights: &'a many_lights::ManyLights,
    pub(super) global_illumination: &'a global_illumination::GlobalIllumination,
    pub(super) froxels: &'a froxels::FroxelsState,
    pub(super) colour: &'a colour::ColourState,
    pub(super) fog: &'a fog::FogState,
    pub(super) sky: &'a sky::SkyState,
    pub(super) temporal: &'a temporal::TemporalState,
    pub(super) tonemap: &'a tonemap::TonemapState,
    pub(super) present: &'a present::PresentState,
    pub(super) kinds: &'a K,
}

impl<K: Kinds> Clone for CorePipelines<'_, K> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<K: Kinds> Copy for CorePipelines<'_, K> {}

impl<K: Kinds> PipelineSource for CorePipelines<'_, K> {
    fn module_key(&self, key: u32) -> u64 {
        let kinds = self.kinds;
        let own = match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.module_key_with(key, kinds),
            Some(Pass::LocalShadows) => self.local_shadows.module_key_with(key, kinds),
            Some(Pass::Gbuffer) => self.gbuffer.module_key_with(key, kinds),
            Some(Pass::Colour) => self.colour.module_key_with(key, kinds),
            Some(Pass::ManyLights) => self.many_lights.module_key(key),
            Some(Pass::GlobalIllumination) => self.global_illumination.module_key(key),
            Some(Pass::VolumetricFog) => self.froxels.module_key(key),
            // (one module)
            Some(Pass::Fog | Pass::Temporal) => 0,
            Some(Pass::Sky | Pass::Clouds) => self.sky.module_key(key),
            Some(Pass::Tonemap) => self.tonemap.module_key(key),
            Some(Pass::Present) => self.present.module_key(key),
            Some(Pass::Cascades) => u64::from(keys::local(key)),
            _ => kinds.pipeline_module_key(key),
        };
        (u64::from(key >> keys::LOCAL_BITS) << 56) | (own & MODULE_MASK)
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        let kinds = self.kinds;
        match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.module_text_with(key, text, kinds),
            Some(Pass::LocalShadows) => self.local_shadows.module_text_with(key, text, kinds),
            Some(Pass::Gbuffer) => self.gbuffer.module_text_with(key, text, kinds),
            Some(Pass::Colour) => self.colour.module_text_with(key, text, kinds),
            Some(Pass::ManyLights) => self.many_lights.module_text(key, text),
            Some(Pass::GlobalIllumination) => self.global_illumination.module_text(key, text),
            Some(Pass::VolumetricFog) => self.froxels.module_text(key, text),
            Some(Pass::Fog) => self.fog.module_text(key, text),
            Some(Pass::Sky | Pass::Clouds) => self.sky.module_text(key, text),
            Some(Pass::Temporal) => self.temporal.module_text(key, text),
            Some(Pass::Tonemap) => self.tonemap.module_text(key, text),
            Some(Pass::Present) => self.present.module_text(key, text),
            Some(Pass::Cascades) => false,
            _ => kinds.pipeline_module_text(key, text),
        }
    }

    fn label(&self, key: u32) -> Label<'_> {
        match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.label_of(key),
            Some(Pass::LocalShadows) => self.local_shadows.label_of(key),
            Some(Pass::Gbuffer) => self.gbuffer.label_of(key),
            Some(Pass::Colour) => self.colour.label_of(key),
            Some(Pass::ManyLights) => self.many_lights.label(key),
            Some(Pass::GlobalIllumination) => self.global_illumination.label(key),
            Some(Pass::VolumetricFog) => self.froxels.label(key),
            Some(Pass::Fog) => self.fog.label(),
            Some(Pass::Sky | Pass::Clouds) => self.sky.label(key),
            Some(Pass::Temporal) => self.temporal.label(key),
            Some(Pass::Tonemap) => self.tonemap.label(key),
            Some(Pass::Present) => self.present.label(key),
            Some(Pass::Cascades) => Label::new(Pass::Cascades.name(), "none", "none"),
            _ => self.kinds.pipeline_label(key),
        }
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let kinds = self.kinds;
        match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.describe_with(key, shader, kinds, make),
            Some(Pass::LocalShadows) => self.local_shadows.describe_with(key, shader, kinds, make),
            Some(Pass::Gbuffer) => {
                self.gbuffer.describe_with(key, shader, kinds, self.shapes, make)
            },
            Some(Pass::Colour) => {
                let (shapes, lighting) = (self.shapes, self.lighting);
                self.colour.describe_with(key, shader, kinds, shapes, lighting, make)
            },
            Some(Pass::Fog) => self.fog.describe(shader, self.lighting, make),
            Some(Pass::Sky) => self.sky.describe(key, shader, self.lighting, make),
            Some(Pass::ManyLights) => self.many_lights.describe(key, shader, make),
            Some(Pass::GlobalIllumination) => self.global_illumination.describe(key, shader, make),
            Some(Pass::Tonemap) => self.tonemap.describe(key, shader, make),
            Some(Pass::Present) => self.present.describe(key, shader, make),
            // (kernels alone, and the cascades' own pipelines)
            Some(Pass::VolumetricFog | Pass::Clouds | Pass::Temporal | Pass::Cascades) => make(&keys::unmade(shader)),
            _ => kinds.pipeline_describe(key, shader, make),
        }
    }

    fn is_compute(&self, key: u32) -> bool {
        match keys::pass_of(key) {
            Some(Pass::Shadows | Pass::LocalShadows | Pass::Gbuffer | Pass::Colour | Pass::Fog | Pass::Sky) => false,
            Some(Pass::VolumetricFog | Pass::Clouds | Pass::Temporal) => true,
            Some(Pass::ManyLights) => self.many_lights.is_compute(key),
            Some(Pass::GlobalIllumination) => self.global_illumination.is_compute(key),
            Some(Pass::Tonemap) => self.tonemap.is_compute(key),
            Some(Pass::Present) => self.present.is_compute(key),
            Some(Pass::Cascades) => false,
            _ => self.kinds.pipeline_is_compute(key),
        }
    }

    fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        match keys::pass_of(key) {
            Some(Pass::Shadows | Pass::LocalShadows | Pass::Gbuffer | Pass::Colour | Pass::Fog | Pass::Sky) => None,
            Some(Pass::Clouds) => self.sky.describe_compute(key, shader, make),
            Some(Pass::Temporal) => self.temporal.describe_compute(key, shader, make),
            Some(Pass::ManyLights) => self.many_lights.describe_compute(key, shader, make),
            Some(Pass::GlobalIllumination) => self.global_illumination.describe_compute(key, shader, make),
            Some(Pass::VolumetricFog) => self.froxels.describe_compute(key, shader, self.lighting, make),
            Some(Pass::Tonemap) => self.tonemap.describe_compute(key, shader, make),
            Some(Pass::Present) => self.present.describe_compute(key, shader, make),
            Some(Pass::Cascades) => None,
            _ => self.kinds.pipeline_describe_compute(key, shader, make),
        }
    }
}
