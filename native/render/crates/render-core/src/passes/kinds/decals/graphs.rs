//! The decals of a registered shader: a shader graph's, a shader asset's (task K83). Such a decal is drawn among the
//! built-in ones, in the same pass and order, with a pipeline of its material's own shader: the decals' template
//! (`render_shader::decals`) composed with the shader's code, one a shader and set of keywords ([`Graphs::ask`]). What
//! it reads of its row is what a surface of it reads: its block and its textures, slots 4 to 11, at the same bindings
//! of group 1 (`registry::own`), and nothing of the built-in decal's material and three maps.
//!
//! **Where the text comes from.** A kind writes the module of its key, but the registered shaders are another kind's
//! to hold and only what is handed the table of kinds sees them. So the decals' answer for such a key is a line that
//! names the composer's key, and [`Composed`], the source the frame's pipelines are made from, gives the composed
//! text in its place. It also names the shader in the pipeline's label, which a refusal is said with.
//!
//! **What is not there is not drawn.** A pipeline still being made, a block or a texture the row names that is not
//! bound yet, and a group the device refuses leave out that material's decals alone, each draw counted as skipped.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

use render_device::{
    BindGroupId, BindGroupLayoutId, ComputePipelineDesc, Device, PipelineId, RenderPipelineDesc, ShaderId,
};
use render_shader::decals::{DECALS, DEFINES};
use render_shader::frame::{Request, Shaders, WORD_KEYWORDS, WORD_TEMPLATE};
use render_shader::key::{ShaderKey, SHADER_KEY_BYTES};
use render_shader::kind::Hooks;

use super::plan::Used;
use super::GRAPH;
use crate::gpu::{Label, PooledBuffer};
use crate::passes::kinds::registry::{own, HOST_BUFFERS_MOST};
use crate::passes::kinds::{HostBuffer, Kinds, Setup};
use crate::passes::scene::room;
use crate::passes::{say_material, CoreFrame};
use crate::pipeline::keys::{self, FullKey, KeyTable, Pass};
use crate::pipeline::{PipelineSource, NO_SLOT};

/// The registered shaders' pipelines, and what the frame's rows of them bind.
#[derive(Debug)]
pub(super) struct Graphs {
    keys: KeyTable,
    /// By place in the plan's materials: the pipeline's slot; [`NO_SLOT`] for the built-in decal's.
    slots: Vec<u32>,
    /// The host's buffers given for the frame, when a row of it may name one.
    given: [HostBuffer; HOST_BUFFERS_MOST],
    given_count: usize,
    /// What a row that names no block binds, of the device the layouts are of.
    zeroes: Option<PooledBuffer>,
}

impl Default for Graphs {
    fn default() -> Self {
        Graphs {
            keys: KeyTable::default(),
            slots: Vec::new(),
            given: [HostBuffer::default(); HOST_BUFFERS_MOST],
            given_count: 0,
            zeroes: None,
        }
    }
}

impl Graphs {
    /// Room for a frame of `materials` materials.
    pub fn reserve(&mut self, materials: usize) -> bool {
        room(&mut self.slots, materials)
    }

    /// The buffers of the device before are gone with it.
    pub fn detach(&mut self) {
        self.zeroes = None;
    }

    /// Nothing asked for and no buffer given yet: a frame begins.
    pub fn begin(&mut self) {
        self.slots.clear();
        self.given_count = 0;
    }

    /// Asks for the pipeline of each of the frame's `materials` that has a shader of its own, described with the
    /// layouts of `generation` on the device of `epoch`. Once a frame, after [`Self::begin`].
    pub fn ask(&mut self, materials: &[Used], generation: u32, epoch: u32, setup: &mut Setup<'_>) {
        if materials.iter().any(|used| used.shader.shader != 0) {
            self.given_count = setup.host.len().min(HOST_BUFFERS_MOST);
            self.given[..self.given_count].copy_from_slice(&setup.host[..self.given_count]);
        }
        for used in materials {
            let slot = if used.shader.shader == 0 {
                NO_SLOT
            } else {
                let mut shader = ShaderKey::new(used.shader.shader);
                shader.features[WORD_TEMPLATE] = u64::from(GRAPH);
                shader.features[WORD_KEYWORDS] = used.shader.keywords;
                let full = FullKey { shader, generation, ..FullKey::default() };
                self.keys
                    .key(Pass::Decals.id(), &full)
                    .map_or(NO_SLOT, |key| setup.pipelines.request_on(key, NO_SLOT, epoch))
            };
            self.slots.push(slot);
        }
    }

    /// Whether `key` is a registered shader's that may be made with the layouts of `generation`, and its shader.
    pub fn shader(&self, key: u32, generation: u32) -> Option<ShaderKey> {
        let full = self.keys.full(key)?;
        (generation != 0 && full.generation == generation).then_some(full.shader)
    }

    /// The pipeline of the plan's material `place`, for one draw: null, and counted, until it is ready.
    pub fn pipeline<D: Device>(&self, place: u32, frame: &mut CoreFrame<'_, D>) -> PipelineId {
        frame.pipelines.resolve(self.slots.get(place as usize).copied().unwrap_or(NO_SLOT))
    }

    /// The group 1 of `used`, a material with a shader of its own, in `layout`; null when what its row names is not
    /// there. `samplers`: the generation of the layouts.
    pub fn group<D: Device>(
        &mut self,
        used: &Used,
        layout: BindGroupLayoutId,
        samplers: u32,
        frame: &mut CoreFrame<'_, D>,
    ) -> BindGroupId {
        self.keys.say_refused(Pass::Decals.id(), &mut frame.frame.results);
        self.zeroes = own::zeroes(frame, self.zeroes);
        let Some(zeroes) = self.zeroes else {
            return refused(frame, used.row);
        };
        let row = own::Row::of(frame.frame, used.row as usize);
        match own::entries(frame, &self.given[..self.given_count], zeroes, &row, [0; 2], 0, samplers) {
            Ok(entries) => {
                let label = Label::new(Pass::Decals.name(), "group", "graph");
                match frame.gpu.bind_group(frame.device, label, layout, &entries) {
                    Ok(group) => {
                        frame.frame.results.made(Pass::Decals.name(), used.row);
                        group
                    }
                    Err(_) => refused(frame, used.row),
                }
            }
            Err(own::Short::Device) => refused(frame, used.row),
            // its values or a texture are not on the device (they go with a device, and the host gives them again)
            Err(_) => BindGroupId::NULL,
        }
    }
}

/// No group: what the device refused of row `row`'s is said, once.
fn refused<D: Device>(frame: &mut CoreFrame<'_, D>, row: u32) -> BindGroupId {
    say_material(frame, Pass::Decals.name(), row.into(), "draws no decal");
    BindGroupId::NULL
}

/// What begins the decals' answer for the module of a registered shader's key (the module's notes).
const ASKS: &str = "//@shader ";

/// Writes the line that asks for `shader`'s module.
pub(super) fn ask_for(shader: &ShaderKey, text: &mut String) {
    text.push_str(ASKS);
    for byte in shader.bytes() {
        let _ = write!(text, "{byte:02x}");
    }
}

/// The shader a line of [`ask_for`] names; `None` for any other text.
fn asked_for(text: &str) -> Option<ShaderKey> {
    let digits = text.strip_prefix(ASKS)?;
    let mut bytes = [0u8; SHADER_KEY_BYTES];
    for (at, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(digits.get(2 * at..2 * at + 2)?, 16).ok()?;
    }
    Some(ShaderKey::from_bytes(&bytes))
}

/// The frame's pipeline source `source`, with the registered shaders `kinds` holds in the decals of them (the
/// module's notes). Every other key is `source`'s.
#[derive(Clone, Copy, Debug)]
pub(in crate::passes) struct Composed<'a, S, K> {
    pub source: S,
    pub kinds: &'a K,
}

impl<S: PipelineSource, K: Kinds> Composed<'_, S, K> {
    /// The shader of `key`, when it is a decal of a registered one. Writes its request to `text`.
    fn asked(&self, key: u32, text: &mut String) -> Option<ShaderKey> {
        let mine = keys::pass_of(key) == Some(Pass::Decals) && keys::local(key) & GRAPH == GRAPH;
        (mine && self.source.module_text(key, text)).then(|| asked_for(text)).flatten()
    }
}

impl<S: PipelineSource, K: Kinds> PipelineSource for Composed<'_, S, K> {
    fn module_key(&self, key: u32) -> u64 {
        self.source.module_key(key)
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        let mut request = String::new();
        let Some(shader) = self.asked(key, &mut request) else {
            return self.source.module_text(key, text);
        };
        // a plugin's code is written against the surfaces' templates: none of it is in a decal's
        let shaders = Shaders { plugins: &[], ..self.kinds.shaders() };
        let request = Request { template: &DECALS, defines: &DEFINES, hooks: &Hooks::NONE, key: &shader };
        match shaders.compose(&request) {
            Ok(module) => {
                text.push_str(module.text());
                true
            }
            Err(_) => false,
        }
    }

    fn label(&self, key: u32) -> Label<'_> {
        let plain = self.source.label(key);
        let Some(shader) = self.asked(key, &mut String::new()) else {
            return plain;
        };
        let name = self.kinds.shaders().shader(shader.shader).map_or("", |shader| shader.name);
        let named = Label { asset: name, ..plain };
        // (a name too long for a label is left out of it)
        if named.text().is_ok() { named } else { plain }
    }

    fn describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        self.source.describe(key, shader, make)
    }

    fn is_compute(&self, key: u32) -> bool {
        self.source.is_compute(key)
    }

    fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.source.describe_compute(key, shader, make)
    }
}
