//! What the kernels made of a view, laid into the layers of `screen_light` a lit surface reads
//! (`lighting::LightLayer::ManyDiffuse` and `ManySpecular`; `shaders/lighting/many_lights.wgsl`): one pass a target set
//! the geometry pass draws, over the rectangles of the views that were lit. It clears both layers first, and a texel of
//! 0 says that the pass lit nothing there: so a view it does not light, a set of a mirror or a probe's face, the sky, and
//! every view while a kernel compiles, are the loop's, by the picture itself and by no other word.
//!
//! **The key** (`keys::Pass::ManyLights`' range): [`FIRST_KEY`] and the layout's generation.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_device::{
    shader_stage, BindGroupLayoutDesc, BindGroupLayoutId, ColorTarget, Device, DeviceResult, EncoderId, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureViewDimension,
};

use super::chains::{DIFFUSE, NO_COOKIES, RESOLVE, SPECULAR, VOLUME};
use super::views::{Lit, Views, VIEWS};
use super::volume::Froxels;
use crate::gpu::Label;
use crate::graph::{names, Access, GraphState, PassId, PassKind, PassWork, Subresource};
use crate::passes::kinds::screen_pass::{
    bind_block, bind_texture, block, block_entry, draw_view, size_of, texels_entry, BLOCK_WORDS, VIEW_COMMANDS,
};
use crate::passes::kinds::Run;
use crate::passes::lighting::{also_light, light_pass, LightLayer};
use crate::passes::scene::{bytes_of, room, OwnTargets, MAX_OWN, UNIFORM_STRIDE};
use crate::passes::{render_pass, timing_tag, CoreFrame};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The first of its keys, past the kernels'.
pub const FIRST_KEY: u32 = 1 << 12;
const GENERATIONS: u32 = (1 << keys::LOCAL_BITS) - FIRST_KEY;
const PASS_NAME: &str = "manyLightsLay";
const LABEL: &str = "manyLights/draw/lay";
const SOURCE: &str = include_str!("../../../../../shaders/lighting/many_lights.wgsl");
/// The words of a view's block (`View`), and the bytes of all of them.
const VIEW_WORDS: usize = 12;
pub const BYTES: u64 = VIEWS as u64 * UNIFORM_STRIDE as u64;

#[derive(Debug, Default)]
pub struct Resolve {
    layout: Option<BindGroupLayoutId>,
    /// The epoch of its device (0 before the first), and how many were made.
    epoch: u32,
    generation: u32,
    slot: Option<u32>,
    sets: [PassId; 1 + MAX_OWN],
    blocks: Vec<u32>,
    commands: Vec<PassCommand>,
    offsets: Vec<u32>,
}

impl Resolve {
    pub fn reserve(&mut self) -> bool {
        if !(room(&mut self.blocks, VIEWS * BLOCK_WORDS)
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
        let key = keys::key(Pass::ManyLights, FIRST_KEY + self.generation);
        self.slot = key.map(|key| pipelines.request_on(key, NO_SLOT, self.epoch));
        self.slot.is_some_and(|slot| pipelines.state(slot) == Some(KeyState::Ready))
    }

    /// Declares a pass for each target set the geometry pass draws, which reads what the chains make of the views of
    /// `views` where `lit`, and of the volume where `volume`.
    pub fn declare(
        &mut self,
        views: &Views,
        (lit, volume): (bool, bool),
        targets: &OwnTargets,
        graph: &mut GraphState,
        frame: &FrameContext,
    ) {
        self.idle();
        for set in (0..=targets.count()).filter(|set| views.sets >> set & 1 != 0) {
            let (kind, size) = (PassKind::Volumetric, size_of(targets, set));
            let mut pass = light_pass(graph, frame, PASS_NAME, kind, LightLayer::ManyDiffuse, set, size);
            pass.work(PassWork::Fullscreen);
            also_light(&mut pass, frame, LightLayer::ManySpecular);
            if lit && views.lit().any(|view| view.now.set == set) {
                pass.uniform(RESOLVE).sample(NO_COOKIES).sample(names::GBUFFER_VIEW_DEPTH);
                for view in views.lit().filter(|view| view.now.set == set) {
                    for name in [DIFFUSE, SPECULAR, VOLUME] {
                        if name != VOLUME || volume {
                            pass.access_view(name, view.view, Access::Sampled, Subresource::WHOLE);
                        }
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
            label: "manyLights/layout/lay",
            entries: &[
                block_entry(shader_stage::FRAGMENT, VIEW_WORDS),
                texture(1),
                texture(2),
                texture(3),
                texture(4),
            ],
        })?);
        self.epoch = device.epoch();
        self.generation = if self.generation + 1 >= GENERATIONS { 1 } else { self.generation + 1 };
        Ok(())
    }

    /// Performs the passes of `run`. `lit`: the chain that makes the pictures ran this frame. `volumes`: how the froxels of
    /// each view's volume lie, by its slot, `None` for one with none this frame.
    pub fn execute<D: Device>(
        &mut self,
        views: &Views,
        lit: bool,
        volumes: &[Option<Froxels>; VIEWS],
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> DeviceResult<()> {
        if !self.sets.iter().any(|&pass| run.has(pass)) {
            return Ok(());
        }
        if let Some(buffer) = frame.graph.buffer(RESOLVE).filter(|_| lit) {
            self.blocks.clear();
            for view in views.lit() {
                let size = view.size();
                // (a picture too small for the slices has none of them)
                let [x, y, width, height] = view.now.rect;
                let mut words = [x, y, width, height, 0, 0, view.far().to_bits(), 0, 1, 1, 1, 1];
                if let Some(froxels) = volumes[view.slot] {
                    let (fine, laid) = (froxels.sides, froxels.laid());
                    let texels = [laid[0] * froxels.across, laid[1] * fine[2].div_ceil(froxels.across)];
                    if texels[0] <= size[0] && texels[1] <= size[1] {
                        words[4..6].copy_from_slice(&texels);
                        words[8..].copy_from_slice(&[fine[0], fine[1], laid[0], laid[1]]);
                    }
                }
                block(&mut self.blocks, &words);
            }
            frame.device.buffer_write(buffer.id, 0, bytes_of(&self.blocks))?;
        }
        let encoder = frame.device.encoder_begin(LABEL)?;
        let mut drawn = Ok(());
        for set in 0..self.sets.len() {
            if run.has(self.sets[set]) {
                drawn = drawn.and_then(|()| self.draw(set, views, lit, volumes, frame, encoder));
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
        volumes: &[Option<Froxels>; VIEWS],
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set]) else {
            return Ok(());
        };
        self.commands.clear();
        let pipeline = self.slot.map(|slot| frame.pipelines.resolve(slot)).filter(|pipeline| lit && !pipeline.is_null());
        // (a pass that only clears reads none of them)
        let shared = (targets.buffer(RESOLVE), targets.read(NO_COOKIES), targets.read(names::GBUFFER_VIEW_DEPTH));
        if let (Some(layout), Some(pipeline), (Some(blocks), Some(none), Some(depth))) = (self.layout, pipeline, shared) {
            let of_view = |name: &str, view: &Lit| {
                let read = targets.reads.iter().find(|read| read.name == name && read.view == view.view);
                read.map(|read| read.texture)
            };
            for (at, view) in views.lit().enumerate().filter(|(_, view)| view.now.set == set) {
                let (Some(diffuse), Some(specular)) = (of_view(DIFFUSE, view), of_view(SPECULAR, view)) else {
                    continue;
                };
                let volume = of_view(VOLUME, view).filter(|_| volumes[view.slot].is_some()).unwrap_or(none);
                let group = frame.gpu.bind_group(
                    frame.device,
                    Label::new("manyLights", "group", "lay"),
                    layout,
                    &[
                        bind_block(blocks, VIEW_WORDS),
                        bind_texture(1, diffuse),
                        bind_texture(2, specular),
                        bind_texture(3, volume),
                        bind_texture(4, depth),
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
                timestamp: Some(timing_tag(frame.frame.settings.frame, pass_name::MANY_LIGHTS)),
            },
            &self.commands,
            &self.offsets,
        )
    }

    /// Whether `key` is its pipeline's on the device it draws on.
    pub fn owns(&self, key: u32) -> bool {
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
