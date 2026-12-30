//! Contact shadows (ADR 0688; CM4, task D11c): the short march towards four lights over the view depth, a channel each,
//! into the layer of `screen_light` a light's shadow is multiplied by (`lighting::LightLayer::Contact`). The march is
//! `render/lights/contactShadowMarch.ts`' (`shaders/occlusion/contact.wgsl` holds its text), and so is the block of a
//! view ([`view_words`] is its `packContactShadowView`).
//!
//! **Which light has which channel** is [`Channels`], chosen once a frame before anything is declared
//! ([`super::super::PassesState`]): the lights' records say the same ([`Channels::channel_of`]).
//!
//! **A frame.** With no light that asks, or on a tier that draws none ([`asked`]), nothing is declared. Otherwise a pass
//! uploads the views' blocks, and each target set the geometry pass draws gets one pass over its views' rectangles; it
//! only clears the layer (no shadow) until its pipeline is ready.
//!
//! **The key** (`keys::Pass::ContactShadows`' range): `local` is the layout's generation.

mod channels;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutDesc, BindGroupLayoutId, ColorTarget, Device, DeviceResult, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureViewDimension,
};

use super::super::lighting::{light_pass, LightLayer};
use super::super::scene::{bytes_of, own_targets, room, MAX_OWN, UNIFORM_STRIDE};
use super::super::{render_pass, timing_tag, CoreFrame};
use super::screen_pass::{
    bind_block, bind_texture, block, block_entry, blocks_bytes, draw_view, geometry_views, size_of, texels_entry, Lens,
    Seen, BLOCK_WORDS, VIEW_COMMANDS,
};
use super::{key, Kind, Run, Setup};
use crate::gpu::Label;
use crate::graph::{names, BufferDecl, GraphState, PassId, PassKind, PassWork};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, NO_SLOT};
use crate::{Capacities, FrameContext, Status};

pub use channels::{asked, Channels};

/// The views' blocks.
const VIEWS: &str = "contact.views";
const UPLOAD_PASS: &str = "contact";
const MARCH_PASS: &str = "contactShadows";
const LABEL: &str = "contactShadows/draw/march";
const SOURCE: &str = include_str!("../../../../../../shaders/occlusion/contact.wgsl");
const GENERATIONS: u32 = 1 << keys::LOCAL_BITS;

/// The words of a view's block (`ContactView`).
const VIEW_WORDS: usize = 48;
const _: () = assert!(VIEW_WORDS <= BLOCK_WORDS);

/// `packContactShadowView` for the view of `lens` in `rect`, then the rectangle.
fn view_words(lens: &Lens, rect: [u32; 4], lights: ([[f32; 4]; 4], [f32; 4])) -> [u32; VIEW_WORDS] {
    let p = &lens.projection;
    // ndc = (x p[scale] + z p[slant] + p[offset]) / (z p[11] + p[15]), solved for x
    let ray = |scale: usize, slant: usize, offset: usize| {
        let s = p[scale];
        [-p[slant] / s, p[11] / s, -p[offset] / s, p[15] / s]
    };
    let (lights, lengths) = lights;
    let rows = [
        ray(0, 8, 12),
        ray(5, 9, 13),
        [p[0], p[8], p[12], 0.0],
        [p[5], p[9], p[13], 0.0],
        [p[11], p[15], lens.near, lens.far],
        [1.0 / rect[2] as f32, 1.0 / rect[3] as f32, 0.0, 0.0],
        lights[0],
        lights[1],
        lights[2],
        lights[3],
        lengths,
    ];
    let mut out = [0; VIEW_WORDS];
    for (word, value) in out.iter_mut().zip(rows.iter().flatten()) {
        *word = value.to_bits();
    }
    out[44..].copy_from_slice(&rect);
    out
}

/// Contact shadows.
#[derive(Debug)]
pub struct ContactShadows {
    /// The layout, the epoch of its device (0 before the first), and how many were made (the key's generation).
    layout: Option<BindGroupLayoutId>,
    epoch: u32,
    generation: u32,
    slot: u32,
    upload: PassId,
    /// Each target set's pass this frame.
    sets: [PassId; 1 + MAX_OWN],
    views: Vec<Seen>,
    blocks: Vec<u32>,
    commands: Vec<PassCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for ContactShadows {
    fn default() -> Self {
        ContactShadows {
            layout: None,
            epoch: 0,
            generation: 0,
            slot: NO_SLOT,
            upload: PassId::NONE,
            sets: [PassId::NONE; 1 + MAX_OWN],
            views: Vec::new(),
            blocks: Vec::new(),
            commands: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

impl ContactShadows {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;

    /// Asks for the pipeline; whether it is ready.
    fn ready(&mut self, setup: &mut Setup<'_>) -> bool {
        self.slot = NO_SLOT;
        if self.layout.is_none() || self.epoch != setup.frame.device_epoch {
            return false;
        }
        if let Some(key) = keys::key(Pass::ContactShadows, self.generation) {
            self.slot = setup.pipelines.request_on(key, NO_SLOT, self.epoch);
        }
        setup.pipelines.state(self.slot) == Some(KeyState::Ready)
    }

    /// Makes the layout on `device`, a new generation.
    fn attach<D: Device>(&mut self, device: &mut D) -> DeviceResult<()> {
        self.layout = None;
        self.layout = Some(device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "contactShadows/layout/view",
            entries: &[
                block_entry(shader_stage::FRAGMENT, VIEW_WORDS),
                texels_entry(1, shader_stage::FRAGMENT, TextureViewDimension::D2),
            ],
        })?);
        self.epoch = device.epoch();
        self.generation = if self.generation + 1 >= GENERATIONS { 1 } else { self.generation + 1 };
        Ok(())
    }

    /// Performs the passes of `run`.
    fn draw<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        if run.has(self.upload) {
            if self.layout.is_none() || self.epoch != frame.device.epoch() {
                self.attach(frame.device)?;
            }
            if let Some(views) = frame.graph.targets(self.upload).and_then(|targets| targets.buffer(VIEWS)) {
                frame.device.buffer_write(views.id, 0, bytes_of(&self.blocks))?;
            }
        }
        if !self.sets.iter().any(|&pass| run.has(pass)) {
            return Ok(());
        }
        let encoder = frame.device.encoder_begin(LABEL)?;
        let mut drawn = Ok(());
        for set in 0..self.sets.len() {
            if run.has(self.sets[set]) {
                drawn = drawn.and_then(|()| self.draw_set(set, frame, encoder));
            }
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = frame.device.submit(encoder);
        drawn.and(sent)
    }

    fn draw_set<D: Device>(
        &mut self,
        set: usize,
        frame: &mut CoreFrame<'_, D>,
        encoder: render_device::EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set]) else {
            return Ok(());
        };
        self.commands.clear();
        // the pass that only clears reads neither
        let (views, depth) = (targets.buffer(VIEWS), targets.read(names::GBUFFER_VIEW_DEPTH));
        if let (Some(layout), Some(views), Some(depth)) = (self.layout, views, depth) {
            let group = frame.gpu.bind_group(
                frame.device,
                Label::new(Self::NAME, "group", "view"),
                layout,
                &[bind_block(views, VIEW_WORDS), bind_texture(1, depth)],
            )?;
            let pipeline = frame.pipelines.resolve(self.slot);
            if !pipeline.is_null() {
                self.commands.push(PassCommand::SetPipeline(pipeline));
                for (at, seen) in self.views.iter().enumerate() {
                    if seen.set == set {
                        draw_view(&mut self.commands, group, at, seen.rect);
                    }
                }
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
                timestamp: Some(timing_tag(frame.frame.settings.frame, Self::PASS_NAME)),
            },
            &self.commands,
            &self.offsets,
        )
    }
}

impl Kind for ContactShadows {
    const NAME: &'static str = Pass::ContactShadows.name();
    const KEY: u8 = key::CONTACT_SHADOWS;
    const PASS_NAME: u32 = pass_name::CONTACT_SHADOWS;
    const KEYS: Option<u8> = Some(Pass::ContactShadows.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        let views = capacities.views as usize;
        if !(room(&mut self.views, views)
            && room(&mut self.blocks, views * BLOCK_WORDS)
            && room(&mut self.commands, 1 + views * VIEW_COMMANDS)
            && room(&mut self.offsets, views))
        {
            return false;
        }
        while self.offsets.len() < views {
            self.offsets.push(self.offsets.len() as u32 * UNIFORM_STRIDE);
        }
        true
    }

    fn passes_wanted(&self, before: Pass, graph: &GraphState, frame: &FrameContext) -> usize {
        if before != Self::BEFORE || !asked(frame) {
            return 0;
        }
        2 + own_targets(frame, graph.surface_size()).count()
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.upload = PassId::NONE;
        self.sets = [PassId::NONE; 1 + MAX_OWN];
        if !asked(setup.frame) {
            return;
        }
        let targets = own_targets(setup.frame, setup.graph.surface_size());
        let (views, blocks) = (&mut self.views, &mut self.blocks);
        views.clear();
        blocks.clear();
        geometry_views(setup.frame, setup.graph, &targets, |seen| {
            if views.len() < views.capacity() {
                let lens = Lens::of(setup.frame, seen.view);
                block(blocks, &view_words(&lens, seen.rect, setup.contact.seen_by(setup.frame, &lens)));
                views.push(seen);
            }
        });
        if views.is_empty() {
            return;
        }
        // Persistent, so the pass is a root of the graph: it runs, and makes the layout, before there is a reader.
        let decl = BufferDecl::new(blocks_bytes(self.views.len())).usage(buffer_usage::UNIFORM).persistent();
        let mut upload = setup.graph.add_pass(UPLOAD_PASS);
        upload.kind(PassKind::ContactShadows).create_buffer(VIEWS, decl).upload(VIEWS);
        self.upload = upload.id();
        let ready = self.ready(setup);
        for set in 0..=targets.count() {
            if !self.views.iter().any(|seen| seen.set == set) {
                continue;
            }
            let size = size_of(&targets, set);
            let kind = PassKind::ContactShadows;
            let mut march = light_pass(setup.graph, setup.frame, MARCH_PASS, kind, LightLayer::Contact, set, size);
            march.work(PassWork::Fullscreen);
            if ready {
                march.uniform(VIEWS).sample(names::GBUFFER_VIEW_DEPTH);
            }
            self.sets[set] = march.id();
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        match self.draw(run, frame) {
            Ok(()) => Status::Ok,
            Err(_) => Status::Device,
        }
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        if keys::local(key) != self.generation {
            return false;
        }
        text.push_str(SOURCE);
        true
    }

    fn pipeline_label(&self, _key: u32) -> Label<'_> {
        Label::new(Self::NAME, "pipeline", "march")
    }

    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let Some(layout) = self.layout.filter(|_| keys::local(key) == self.generation) else {
            return make(&keys::unmade(shader));
        };
        make(&RenderPipelineDesc {
            label: "ignored",
            vertex_entry: "vertex_screen",
            fragment_entry: Some("fragment_contact"),
            layouts: &[layout],
            color_targets: &[ColorTarget {
                format: TextureFormat::Rgba16Float,
                blend: None,
                write_mask: 0xf,
            }],
            ..keys::unmade(shader)
        })
    }
}
