//! What the kernels gathered for the views, laid into the layers of `screen_light` a lit surface reads
//! (`lighting::LightLayer::IndirectDiffuse` and `IndirectSpecular`; `shaders/lighting/global_illumination.wgsl`): one
//! pass a target set the geometry pass draws, over the rectangles of the views that were gathered. It clears both layers
//! first, and a texel whose alpha is 0 says that nothing was gathered there: the surface is then lit as one without the
//! pass is. So a mirror's set, a probe's face, a view no slot was left for, the sky, and every view while a kernel
//! compiles need no word anywhere else.
//!
//! **The key** (`keys::Pass::GlobalIllumination`'s range): [`FIRST_KEY`] and the layout's generation.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_device::{
    shader_stage, BindGroupLayoutDesc, BindGroupLayoutId, ColorTarget, Device, DeviceResult, EncoderId, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureViewDimension,
};

use super::chains::LAY;
use super::views::{Lit, Views, VIEWS};
use crate::gpu::Label;
use crate::graph::{names, Access, GraphState, PassId, PassKind, PassWork, Subresource};
use crate::passes::kinds::screen_pass::{
    bind_block, bind_texture, block, block_entry, draw_view, size_of, texels_entry, BLOCK_WORDS, VIEW_COMMANDS,
};
use crate::passes::kinds::Run;
use crate::passes::lighting::{also_light, light_pass, LightLayer, Sent};
use crate::passes::scene::{room, OwnTargets, MAX_OWN, UNIFORM_STRIDE};
use crate::passes::{render_pass, timing_tag, CoreFrame};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The first of its keys, past the kernels'.
pub const FIRST_KEY: u32 = 1 << 12;
const GENERATIONS: u32 = (1 << keys::LOCAL_BITS) - FIRST_KEY;
const PASS_NAME: &str = "giLay";
const LABEL: &str = "globalIllumination/draw/lay";
const SOURCE: &str = include_str!("../../../../../shaders/lighting/global_illumination.wgsl");
/// The words of a view's block (`View`), and the bytes of all of them.
const VIEW_WORDS: usize = 8;
pub const BYTES: u64 = VIEWS as u64 * UNIFORM_STRIDE as u64;

/// The pictures of a view that are laid: of the light that comes from everywhere, and of what the surface mirrors.
pub type Pictures = [&'static str; 2];

#[derive(Debug, Default)]
pub struct Lay {
    layout: Option<BindGroupLayoutId>,
    /// The epoch of its device (0 before the first), and how many were made.
    epoch: u32,
    generation: u32,
    slot: Option<u32>,
    sets: [PassId; 1 + MAX_OWN],
    /// The pictures of each slot's view.
    pictures: [Pictures; VIEWS],
    blocks: Vec<u32>,
    sent: Sent,
    commands: Vec<PassCommand>,
    offsets: Vec<u32>,
}

impl Lay {
    pub fn reserve(&mut self) -> bool {
        if !(room(&mut self.blocks, VIEWS * BLOCK_WORDS)
            && self.sent.reserve(VIEWS * BLOCK_WORDS)
            && room(&mut self.commands, VIEWS * (1 + VIEW_COMMANDS))
            && room(&mut self.offsets, VIEWS))
        {
            return false;
        }
        while self.offsets.len() < VIEWS {
            self.offsets.push(self.offsets.len() as u32 * UNIFORM_STRIDE);
        }
        true
    }

    /// Declares nothing this frame.
    pub fn idle(&mut self) {
        self.sets = [PassId::NONE; 1 + MAX_OWN];
    }

    /// Asks for the pipeline; whether it is ready.
    pub fn ready(&mut self, frame: &FrameContext, pipelines: &mut Pipelines) -> bool {
        self.slot = None;
        if self.layout.is_none() || self.epoch != frame.device_epoch {
            return false;
        }
        let key = keys::key(Pass::GlobalIllumination, FIRST_KEY + self.generation);
        self.slot = key.map(|key| pipelines.request_on(key, NO_SLOT, self.epoch));
        key.into_iter().for_each(|key| pipelines.defer(key, true));
        self.slot.is_some_and(|slot| pipelines.state(slot) == Some(KeyState::Ready))
    }

    /// Declares a pass for each target set the geometry pass draws, which reads the `pictures` the chain makes of the
    /// views of `views` where it has any to lay (`lit`).
    pub fn declare(
        &mut self,
        views: &Views,
        lit: bool,
        pictures: impl Fn(&Lit) -> Pictures,
        targets: &OwnTargets,
        graph: &mut GraphState,
        frame: &FrameContext,
    ) {
        self.idle();
        views.lit().for_each(|view| self.pictures[view.slot] = pictures(view));
        for set in (0..=targets.count()).filter(|set| views.sets >> set & 1 != 0) {
            let (kind, size) = (PassKind::Volumetric, size_of(targets, set));
            let mut pass = light_pass(graph, frame, PASS_NAME, kind, LightLayer::IndirectDiffuse, set, size);
            pass.work(PassWork::Fullscreen);
            also_light(&mut pass, frame, LightLayer::IndirectSpecular);
            if lit && views.lit().any(|view| view.now.set == set) {
                pass.uniform(LAY).sample(names::GBUFFER_VIEW_DEPTH);
                for view in views.lit().filter(|view| view.now.set == set) {
                    for name in self.pictures[view.slot] {
                        pass.access_view(name, view.view, Access::Sampled, Subresource::WHOLE);
                    }
                }
            }
            self.sets[set] = pass.id();
        }
    }

    /// Makes the layout on the frame's device where it is another's.
    pub fn attach<D: Device>(&mut self, device: &mut D) -> DeviceResult<()> {
        if self.layout.is_some() && self.epoch == device.epoch() {
            return Ok(());
        }
        self.layout = None;
        let texture = |binding| texels_entry(binding, shader_stage::FRAGMENT, TextureViewDimension::D2);
        self.layout = Some(device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "globalIllumination/layout/lay",
            entries: &[block_entry(shader_stage::FRAGMENT, VIEW_WORDS), texture(1), texture(2), texture(3)],
        })?);
        self.epoch = device.epoch();
        self.generation = if self.generation + 1 >= GENERATIONS { 1 } else { self.generation + 1 };
        Ok(())
    }

    /// The blocks' buffer is another: it holds none of them.
    pub fn forget(&mut self) {
        self.sent.forget();
    }

    /// Performs the passes of `run`. `lit`: the chain that makes the pictures ran this frame.
    pub fn execute<D: Device>(
        &mut self,
        views: &Views,
        lit: bool,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> DeviceResult<()> {
        if !self.sets.iter().any(|&pass| run.has(pass)) {
            return Ok(());
        }
        if let Some(buffer) = frame.graph.buffer(LAY).filter(|_| lit) {
            self.blocks.clear();
            for view in views.lit() {
                let [x, y, width, height] = view.now.rect;
                block(&mut self.blocks, &[x, y, width, height, view.far().to_bits(), 0, 0, 0]);
            }
            self.sent.write(frame.device, buffer, true, &self.blocks)?;
        }
        let encoder = frame.device.encoder_begin(LABEL)?;
        let mut drawn = Ok(());
        for set in 0..self.sets.len() {
            if run.has(self.sets[set]) {
                drawn = drawn.and_then(|()| self.draw(set, views, lit, frame, encoder));
            }
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = frame.device.submit(encoder);
        drawn.and(sent)
    }

    fn draw<D: Device>(
        &mut self,
        set: usize,
        views: &Views,
        lit: bool,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set]) else {
            return Ok(());
        };
        self.commands.clear();
        let pipeline = self.slot.map(|slot| frame.pipelines.resolve(slot)).filter(|pipeline| lit && !pipeline.is_null());
        // (a pass that only clears reads none of them)
        let shared = (targets.buffer(LAY), targets.read(names::GBUFFER_VIEW_DEPTH));
        if let (Some(layout), Some(pipeline), (Some(blocks), Some(depth))) = (self.layout, pipeline, shared) {
            for (at, view) in views.lit().enumerate().filter(|(_, view)| view.now.set == set) {
                let [diffuse, specular] = self.pictures[view.slot].map(|name| {
                    let read = targets.reads.iter().find(|read| read.name == name && read.view == view.view);
                    read.map(|read| read.texture)
                });
                let (Some(diffuse), Some(specular)) = (diffuse, specular) else {
                    continue;
                };
                let group = frame.gpu.bind_group(
                    frame.device,
                    Label::new("globalIllumination", "group", "lay"),
                    layout,
                    &[
                        bind_block(blocks, VIEW_WORDS),
                        bind_texture(1, diffuse),
                        bind_texture(2, specular),
                        bind_texture(3, depth),
                    ],
                )?;
                self.commands.push(PassCommand::SetPipeline(pipeline));
                draw_view(&mut self.commands, group, at, view.now.rect);
            }
        }
        render_pass(
            frame.device,
            &mut frame.drawn,
            encoder,
            &RenderPassDesc {
                label: LABEL,
                color: targets.colour,
                depth: None,
                timestamp: Some(timing_tag(frame.frame.settings.frame, pass_name::GLOBAL_ILLUMINATION)),
            },
            &self.commands,
            &self.offsets,
        )
    }

    /// Whether `key` is its pipeline's on the device it draws on.
    fn owns(&self, key: u32) -> bool {
        keys::local(key) == FIRST_KEY + self.generation && self.layout.is_some()
    }

    pub fn module_text(&self, key: u32, text: &mut String) -> bool {
        let known = self.owns(key);
        if known {
            text.push_str(SOURCE);
        }
        known
    }

    pub fn describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        let Some(layout) = self.layout.filter(|_| self.owns(key)) else {
            return make(&keys::unmade(shader));
        };
        const LAYER: ColorTarget = ColorTarget { format: TextureFormat::Rgba16Float, blend: None, write_mask: 0xf };
        make(&RenderPipelineDesc {
            label: "ignored",
            vertex_entry: "vertex_screen",
            fragment_entry: Some("fragment_layers"),
            layouts: &[layout],
            color_targets: &[LAYER, LAYER],
            ..keys::unmade(shader)
        })
    }
}
