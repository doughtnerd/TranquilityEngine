//! The core frame's one dispatching [`PipelineSource`] (seam T16): the source the pipeline manager is serviced with
//! for the core frame's passes. It reads a key's pass from its range ([`keys::pass_of`]) and asks the
//! [`PipelineSource`] in that pass's own file, so a pass adds pipelines by editing its file alone.
//!
//! **Module keys stay apart across passes.** The manager shares a module between keys whose `module_key` is equal;
//! two passes could answer the same value for different texts, so the module key this source answers is the pass's
//! own with the pass's id in its high byte (a pass's own module key keeps to the low 56 bits).
//!
//! A key in no pass's range, or in the cascades' (the cascade pass keeps its own pipelines through
//! `pipeline_request` until it moves onto the manager, C17), answers "no such pipeline": `module_text` false, which
//! fails the key.

use alloc::string::String;

use render_device::{RenderPipelineDesc, ShaderId};

use super::{colour, gbuffer, local_shadows, present, shadows, tonemap};
use crate::gpu::Label;
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::PipelineSource;

/// The bits of a pass's own module key the dispatching source keeps.
const MODULE_MASK: u64 = (1 << 56) - 1;

/// The core frame's dispatching source: each pass's own source, by its key range. Made by
/// [`super::core_pipelines`].
#[derive(Clone, Copy, Debug)]
pub struct CorePipelines<'a> {
    pub(super) shadows: &'a shadows::ShadowsState,
    pub(super) local_shadows: &'a local_shadows::LocalShadowsState,
    pub(super) gbuffer: &'a gbuffer::GbufferState,
    pub(super) colour: &'a colour::ColourState,
    pub(super) tonemap: &'a tonemap::TonemapState,
    pub(super) present: &'a present::PresentState,
}

impl PipelineSource for CorePipelines<'_> {
    fn module_key(&self, key: u32) -> u64 {
        let own = match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.module_key(key),
            Some(Pass::LocalShadows) => self.local_shadows.module_key(key),
            Some(Pass::Gbuffer) => self.gbuffer.module_key(key),
            Some(Pass::Colour) => self.colour.module_key(key),
            Some(Pass::Tonemap) => self.tonemap.module_key(key),
            Some(Pass::Present) => self.present.module_key(key),
            Some(Pass::Cascades) | None => u64::from(keys::local(key)),
        };
        (u64::from(key >> keys::LOCAL_BITS) << 56) | (own & MODULE_MASK)
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.module_text(key, text),
            Some(Pass::LocalShadows) => self.local_shadows.module_text(key, text),
            Some(Pass::Gbuffer) => self.gbuffer.module_text(key, text),
            Some(Pass::Colour) => self.colour.module_text(key, text),
            Some(Pass::Tonemap) => self.tonemap.module_text(key, text),
            Some(Pass::Present) => self.present.module_text(key, text),
            Some(Pass::Cascades) | None => false,
        }
    }

    fn label(&self, key: u32) -> Label<'_> {
        match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.label(key),
            Some(Pass::LocalShadows) => self.local_shadows.label(key),
            Some(Pass::Gbuffer) => self.gbuffer.label(key),
            Some(Pass::Colour) => self.colour.label(key),
            Some(Pass::Tonemap) => self.tonemap.label(key),
            Some(Pass::Present) => self.present.label(key),
            Some(Pass::Cascades) => Label::new(Pass::Cascades.name(), "none", "none"),
            None => Label::new("frame", "unrouted", "none"),
        }
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        match keys::pass_of(key) {
            Some(Pass::Shadows) => self.shadows.describe(key, shader, make),
            Some(Pass::LocalShadows) => self.local_shadows.describe(key, shader, make),
            Some(Pass::Gbuffer) => self.gbuffer.describe(key, shader, make),
            Some(Pass::Colour) => self.colour.describe(key, shader, make),
            Some(Pass::Tonemap) => self.tonemap.describe(key, shader, make),
            Some(Pass::Present) => self.present.describe(key, shader, make),
            Some(Pass::Cascades) | None => make(&keys::unmade(shader)),
        }
    }
}
