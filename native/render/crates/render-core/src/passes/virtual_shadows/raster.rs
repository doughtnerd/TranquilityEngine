//! The page raster (CM4, task D8b3a; `render/vsm/raster.ts`): two render passes a frame, whatever the views (ruling
//! R112), one a pool, for a pass cannot read the texture it draws into.
//!
//! 1. **The still pool:** a quad a page of the list `RENDER` clears it to the far depth, then each bin of still casters
//!    draws its pairs.
//! 2. **The composed pool:** a quad a page of the list `COMPOSE` copies its still page's depth, then each bin of movers
//!    draws over it.
//!
//! Everything is an indirect draw of arguments the pages' chain wrote; the first instance is 0 in all of them, so
//! nothing needs WebGPU's optional `indirect-first-instance`, and a bin's first pair is read from its row
//! (`caster.wgsl`, PAGED).
//!
//! **The vertex stage reads eight storage buffers at most**, WebGPU's floor: the page table and the bins in group 0, the
//! pairs and the casters in group 2 in the places of a cascade's worlds and fades, and a kind's own four
//! (`kinds::data`). The map rows, the pools and the bin's number are uniforms.
//!
//! **A triangle is held to its page by the fragment stage's `discard`**, on every device: `raster.ts` measured it 1.8
//! times as fast as clip distances, which not every device has.
//!
//! **Culling is the cascades'**: back faces are left out unless the material is two-sided. The TypeScript's raster draws
//! both sides of everything, which costs twice the triangles and shows where a mesh is open (R107).
//!
//! **No page is kept that was cleared and not filled.** Everything a bin draws with is found before the pages' chain
//! runs ([`Raster::prepare`]); a bin that lacks something has its casters hidden from the cull
//! ([`super::casters::Table::set_ready`]). While the quads' own pipelines are made the chain does not run at all, and a
//! frame whose raster the device refused has every page drawn again.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::gpu;
use render_abi::{Capacities, Material, Status};
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, CompareFunction, CullMode, DepthLoad, DepthState, Device, FrontFace,
    PassCommand, PipelineId, RenderPassDesc, RenderPipelineDesc, SamplerBinding, ShaderId, TextureFormat,
    TextureSampleType, TextureViewDimension, Topology, VertexBufferLayout, VertexStep,
};

use super::casters::{Table, BINS, BIN_ROWS, CASTER_ROWS};
use super::chains::{MAP_ROWS, PAGE_TABLE, PAGE_TEXELS, POOLS};
use super::maps::{MAPS, ROW};
use super::rows::Settings;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::spec::Made;
use crate::graph::{PassId, PassKind, PassWork, Subresource};
use crate::kernels::vsm::layout::{bin, caster as caster_row};
use crate::kernels::vsm::{DRAW_RASTER_CLEAR, DRAW_RASTER_COMPOSE, TIERS};
use crate::kernels::{texts, Program};
use crate::passes::caster_draws::{self, Bound, Instances, Ready};
use crate::passes::kinds::{self, DrawRecord, Kinds, Run, Setup};
use crate::passes::scene::{bytes_of, fill, room};
use crate::passes::shader_key::{self, Of};
use crate::passes::{timing_tag, CoreFrame};
use crate::pipeline::keys::{self, KeyTable, Pass};
use crate::pipeline::{KeyState, Pipelines, NO_SLOT};

// The caster key and raster rules of the cascades, the same file (as `local_shadows.rs` has it): a page's draws are a
// cascade's, less its view's bits.
#[allow(dead_code)]
#[path = "../shadows/caster.rs"]
mod caster;
/// A caster's variant bit: its cutout is hashed.
pub const HASHED: u32 = caster::HASHED;

/// The graph's passes, and the labels of the render passes and of the encoder.
const NAMES: [&str; 2] = ["vsm.raster_still", "vsm.raster_moving"];
const LABELS: [&str; 2] = ["virtualShadows/raster/still", "virtualShadows/raster/moving"];
const ENCODER: &str = "virtualShadows/raster/pages";
/// The passes it adds to a frame.
pub const PASSES: usize = 2;

const RANGE: u8 = Pass::VirtualShadows.id();
/// The quads' keys, past the kernels' (`chains.rs`) and below the key table's first (`keys::ECHO_BITS`).
const QUADS: [(u32, Program); 2] = [(64, DRAW_RASTER_CLEAR), (65, DRAW_RASTER_COMPOSE)];
/// The byte of each quad's arguments in `vsm.quad_args`.
const QUAD_BYTES: u64 = 16;
const QUAD_ARGS: &str = "vsm.quad_args";
const DRAW_ARGS: &str = "vsm.draw_args";
/// The bytes of a bin's arguments, whose five words a draw without indices reads four of.
const ARGS_BYTES: u32 = 20;
const PAIRS: &str = "vsm.pairs";
const PAIR_BYTES: u64 = 16;
/// What a pass of the raster reads as storage.
const READS: [&str; 6] = ["vsm.lists", "vsm.items", PAGE_TABLE, PAIRS, CASTER_ROWS, BIN_ROWS];

const STRIDE: u32 = 256;
/// After a slot a bin, the pools' sizes (`vsm.raster`'s words).
const POOLS_AT: u64 = BINS as u64 * STRIDE as u64;
const POOLS_BYTES: u64 = 32;
const MAPS_BYTES: u64 = (MAPS * ROW * 4) as u64;
/// The commands a render pass takes before the next one loads what it drew.
const COMMANDS: usize = 4_096;
const KEYS_ROOM: usize = 256;

/// The layouts: the pages', the materials', the pairs', and the two quads'.
const PAGE: usize = 0;
const MATERIAL: usize = 1;
const INSTANCES: usize = 2;
const QUAD: usize = 3;
const LAYOUTS: usize = 5;

/// The pairs and the casters, in the places of a cascade's worlds and fades.
const fn instance_entries() -> [BindGroupLayoutEntry; 2] {
    let mut entries = caster_draws::instance_entries();
    entries[0].ty = read(PAIR_BYTES);
    entries[1].ty = read(caster_row::WORDS as u64 * 4);
    entries
}

const fn read(min_size: u64) -> BindingType {
    BindingType::StorageBuffer { read_only: true, dynamic_offset: false, min_size }
}

const fn uniform(dynamic_offset: bool, min_size: u64) -> BindingType {
    BindingType::UniformBuffer { dynamic_offset, min_size }
}

const fn page_entries() -> [BindGroupLayoutEntry; 5] {
    [
        entry(0, shader_stage::VERTEX, uniform(true, 16)),
        entry(1, shader_stage::VERTEX, uniform(false, MAPS_BYTES)),
        entry(2, shader_stage::VERTEX, uniform(false, POOLS_BYTES)),
        entry(3, shader_stage::VERTEX, read(8)),
        entry(4, shader_stage::VERTEX, read(bin::WORDS as u64 * 4)),
    ]
}

const fn entry(binding: u32, visibility: u32, ty: BindingType) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry { binding, visibility, ty }
}

/// What a bin draws with this frame.
#[derive(Clone, Copy, Debug)]
struct Found {
    pipeline: PipelineId,
    material: BindGroupId,
    ready: Ready,
}

#[derive(Debug)]
pub struct Raster {
    /// The device the layouts are of, and how many were made: the keys' generation.
    epoch: u32,
    generation: u32,
    layouts: [BindGroupLayoutId; LAYOUTS],
    kind_groups: kinds::data::Groups,
    array_groups: kinds::arrays::Groups,
    own: caster_draws::Own,
    /// The kinds' own buffers the frame's records name.
    pub buffers: kinds::Buffers,
    keys: KeyTable,
    quads: [u32; 2],
    /// By bin: its pipeline's slot, and what it draws with.
    slots: Vec<u32>,
    found: Vec<Option<Found>>,
    /// The bins' numbers and the pools' sizes, of the tier `sized`.
    uniforms: Option<PooledBuffer>,
    sized: Option<usize>,
    /// The cut materials' records, and whether the buffer holds none of them.
    materials: Option<PooledBuffer>,
    material_rows: u32,
    held_rows: u32,
    records: Vec<u8>,
    unsent: bool,
    offsets: Vec<u32>,
    commands: Vec<PassCommand>,
    /// The records of a pass's bins, for its declaration.
    reads: Vec<DrawRecord>,
    passes: [PassId; 2],
    /// Whether everything the quads need was found, and how many of the passes were recorded.
    fills: bool,
    drawn: usize,
}

impl Default for Raster {
    fn default() -> Self {
        Raster {
            epoch: 0,
            generation: 0,
            layouts: [BindGroupLayoutId::NULL; LAYOUTS],
            kind_groups: kinds::data::Groups::default(),
            array_groups: kinds::arrays::Groups::default(),
            own: caster_draws::Own::default(),
            buffers: kinds::Buffers::default(),
            keys: KeyTable::default(),
            quads: [NO_SLOT; 2],
            slots: Vec::new(),
            found: Vec::new(),
            uniforms: None,
            sized: None,
            materials: None,
            material_rows: 0,
            held_rows: 0,
            records: Vec::new(),
            unsent: false,
            offsets: Vec::new(),
            commands: Vec::new(),
            reads: Vec::new(),
            passes: [PassId::NONE; 2],
            fills: false,
            drawn: 0,
        }
    }
}

impl Raster {
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        self.material_rows = capacities.materials.max(1);
        let reserved = self.buffers.reserve()
            && self.keys.reserve(KEYS_ROOM)
            && fill(&mut self.slots, BINS, NO_SLOT)
            && fill(&mut self.found, BINS, None)
            && fill(&mut self.records, self.material_rows as usize * STRIDE as usize, 0)
            && fill(&mut self.offsets, BINS, 0)
            && room(&mut self.commands, COMMANDS)
            && room(&mut self.reads, BINS);
        for (at, offset) in self.offsets.iter_mut().enumerate() {
            *offset = at as u32 * STRIDE;
        }
        reserved
    }

    /// Before the frame's casters are planned: what the kinds state of their draws.
    pub fn note<K: Kinds>(&mut self, kinds: &mut K) {
        self.buffers.clear();
        self.kind_groups.note(kinds);
        self.array_groups.note(kinds);
        self.own.setup(kinds, Pass::VirtualShadows.name());
    }

    /// Declares nothing this frame.
    pub fn idle(&mut self) {
        self.passes = [PassId::NONE; 2];
        self.fills = false;
        self.drawn = 0;
    }

    /// Declares the two passes in `place`, after the pages' kernels: they make the pools, and it asks for the pipelines of the frame's bins.
    pub fn declare(&mut self, setup: &mut Setup<'_>, settings: &Settings, table: &Table, place: PassKind) {
        self.idle();
        let tier = &TIERS[settings.tier];
        for (at, pool) in POOLS.into_iter().enumerate() {
            let mut pass = setup.graph.add_pass(NAMES[at]);
            if let Some(Made::Texture(decl)) = tier.texture(pool).map(|made| made.create([0; 2]).made) {
                pass.create(pool, decl);
            }
            pass.work(PassWork::Raster).kind(place);
            for name in READS {
                pass.storage_read(name);
            }
            pass.uniform(MAP_ROWS).indirect(QUAD_ARGS).indirect(DRAW_ARGS);
            if at == 1 {
                pass.sample(POOLS[0]);
            }
            pass.depth_at(pool, Subresource::WHOLE, DepthLoad::Load, true);
            // (once for them all: a buffer several bins read is declared once)
            self.reads.clear();
            self.reads.extend(table.bins().filter(|(_, bin)| bin.mover == (at == 1)).map(|(_, bin)| bin.record));
            self.buffers.declare(&mut pass, &self.reads);
            self.passes[at] = pass.id();
        }
        if self.generation == 0 {
            return;
        }
        for (slot, (local, _)) in self.quads.iter_mut().zip(QUADS) {
            *slot = keys::key_in(RANGE, local).map_or(NO_SLOT, |key| setup.pipelines.request_on(key, NO_SLOT, self.epoch));
        }
        for (at, bin) in table.bins() {
            self.slots[at] = self.slot_of(setup.pipelines, &bin.record);
        }
    }

    /// The slot of `record`'s pipeline. The key of the other side of its crossfade is asked for beside it, so its
    /// shadow is there in the frame a fade ends or starts.
    fn slot_of(&mut self, pipelines: &mut Pipelines, record: &DrawRecord) -> u32 {
        let bits = caster_draws::bits_of(record);
        let mut ask = |bits: u32| {
            let full = shader_key::caster(self.generation, caster::encode(bits), Of::record(record));
            let key = self.keys.key(RANGE, &full).filter(|_| caster::bits_are_valid(bits));
            key.map_or(NO_SLOT, |key| pipelines.request_on(key, NO_SLOT, self.epoch))
        };
        if let Some(beside) = caster_draws::beside(record, bits) {
            ask(beside);
        }
        ask(bits)
    }

    /// Finds what the frame's bins and quads draw with, before the pages are culled, and tells the table which bins are
    /// ready. Whether the pages can be filled: false while the quads' pipelines are made.
    pub fn prepare<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, settings: &Settings, table: &mut Table) -> bool {
        self.keys.say_refused(RANGE, &mut frame.frame.results);
        self.fills = false;
        if !self.attach(frame) || !self.upload(frame, settings, table) {
            return false;
        }
        for at in 0..BINS {
            let found = match table.bin(at) {
                Some(bin) => {
                    let record = bin.record;
                    let pass = self.passes[usize::from(bin.mover)];
                    let found = self.find(frame, pass, at, &record);
                    table.set_ready(at, found.is_some());
                    found
                }
                None => None,
            };
            self.found[at] = found;
        }
        self.fills = self.quads.iter().all(|&slot| !frame.pipelines.resolve(slot).is_null())
            && self.passes.iter().all(|&pass| frame.graph.targets(pass).is_some());
        self.fills
    }

    /// Whether what [`Self::prepare`] found fills the pages.
    pub fn fills(&self) -> bool {
        self.fills
    }

    /// Whether a pipeline of a bin is still being made: its casters are in no page yet.
    pub fn waits(&self, pipelines: &Pipelines) -> bool {
        self.slots.iter().any(|&slot| {
            slot != NO_SLOT && matches!(pipelines.state(slot), Some(KeyState::Requested | KeyState::Compiling))
        })
    }

    /// Whether the frame has the raster's passes.
    pub fn declared(&self) -> bool {
        self.passes != [PassId::NONE; 2]
    }

    /// Whether the frame's pages were filled.
    pub fn filled(&self) -> bool {
        self.drawn == PASSES
    }

    fn find<D: Device>(
        &mut self,
        frame: &mut CoreFrame<'_, D>,
        pass: PassId,
        at: usize,
        record: &DrawRecord,
    ) -> Option<Found> {
        let pipeline = frame.pipelines.resolve(self.slots[at]);
        if pipeline.is_null() {
            return None;
        }
        let [pairs, casters, args] = [PAIRS, CASTER_ROWS, DRAW_ARGS].map(|name| frame.graph.targets(pass)?.buffer(name));
        let instances = Instances {
            group: self.pairs_group(frame, pairs?, casters?)?,
            layouts: &self.kind_groups,
            worlds: pairs,
            fades: casters,
            label: Label::new(Pass::VirtualShadows.name(), "pairs", "kind"),
        };
        let ready = caster_draws::ready(&self.buffers, frame, pass, &instances, record)?.with_indirect(args?.id);
        let material = self.material(frame, record)?;
        Some(Found { pipeline, material, ready })
    }

    fn pairs_group<D: Device>(
        &self,
        frame: &mut CoreFrame<'_, D>,
        pairs: PooledBuffer,
        casters: PooledBuffer,
    ) -> Option<BindGroupId> {
        let label = Label::new(Pass::VirtualShadows.name(), "pairs", "pages");
        let entries = [whole(0, pairs), whole(1, casters)];
        frame.gpu.bind_group(frame.device, label, self.layouts[INSTANCES], &entries).ok()
    }

    /// Group 1 of `record`: as a cascade's.
    fn material<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, record: &DrawRecord) -> Option<BindGroupId> {
        let materials = self.materials?;
        let arrays = self.array_groups.arrays(record.kind);
        let layout = self.array_groups.layout(arrays)?;
        let row = record.material;
        let (handle, sampler) = {
            let table = frame.frame.scene.materials();
            // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
            let (handles, samplers) =
                unsafe { (table.column(Material::base_color_texture), table.column(Material::sampler)) };
            let at = row as usize;
            (handles.get(at).copied().unwrap_or(0), u32::from(samplers.get(at).copied().unwrap_or(0)))
        };
        let (handle, sampler) = if row == 0 { (0, 0) } else { (handle, sampler) };
        frame.gpu.leave_refused();
        let generation = self.generation;
        let of_row = self.own.entries(frame, record.own, record.textures, arrays, generation);
        let made = of_row.and_then(|of_row| {
            let bound = frame.gpu.material_binding(frame.device, 0, handle, sampler).ok()?;
            // (a cutout that names no texture, which its own code cuts, tests the white fallback's alpha)
            if handle != 0 && !bound.textured {
                return None;
            }
            let record = part(0, materials, u64::from(row) * u64::from(STRIDE), MATERIAL_BYTES);
            let mut entries = [record; caster_draws::MATERIAL_ENTRIES];
            entries[1] = BindEntry {
                binding: 1,
                resource: BindingResource::TextureView(bound.view),
                generation: bound.generation,
            };
            entries[2] = BindEntry { binding: 2, resource: BindingResource::Sampler(bound.sampler), generation };
            entries[3..].copy_from_slice(&of_row);
            let label = Label::new(Pass::VirtualShadows.name(), "material", "pages");
            frame.gpu.bind_group(frame.device, label, layout, &entries).ok()
        });
        if caster_draws::say_material(frame, Pass::VirtualShadows.name(), record, made.is_some()) {
            frame.pipelines.skip();
        }
        made
    }

    /// Makes the layouts on the frame's device the first time it draws there. The ids of the device before went with it.
    fn attach<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> bool {
        let own = instance_entries();
        let epoch = frame.device.epoch();
        if self.epoch != epoch {
            let first = [
                entry(0, BOTH, uniform(false, MATERIAL_BYTES)),
                entry(1, shader_stage::FRAGMENT, texture(TextureSampleType::Float { filterable: true })),
                entry(2, shader_stage::FRAGMENT, BindingType::Sampler(SamplerBinding::Filtering)),
            ];
            let material = caster_draws::material_layout(first);
            let page = page_entries();
            let quad = quad_entries();
            let mut layouts = [BindGroupLayoutId::NULL; LAYOUTS];
            for (at, (label, entries)) in [
                ("virtualShadows/layout/pages", &page[..]),
                ("virtualShadows/layout/material", &material[..]),
                ("virtualShadows/layout/pairs", &own[..]),
                ("virtualShadows/layout/clear", &quad[..4]),
                ("virtualShadows/layout/compose", &quad[..]),
            ]
            .into_iter()
            .enumerate()
            {
                let Ok(layout) = frame.device.bind_group_layout_create(&BindGroupLayoutDesc { label, entries }) else {
                    for made in &layouts[..at] {
                        frame.device.bind_group_layout_destroy(*made);
                    }
                    return false;
                };
                layouts[at] = layout;
            }
            self.epoch = epoch;
            self.layouts = layouts;
            self.kind_groups.attach(layouts[INSTANCES]);
            self.array_groups.attach(layouts[MATERIAL], &material);
            self.own.attach();
            (self.uniforms, self.materials, self.sized, self.held_rows) = (None, None, None, 0);
            self.generation += 1;
        }
        self.kind_groups.make(frame.device, "virtualShadows/layout/kind", &own)
            && self.array_groups.make(frame.device, "virtualShadows/layout/material-arrays")
    }

    /// Writes what the device does not have: the bins' numbers once, the cut materials' records when they change.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, settings: &Settings, table: &Table) -> bool {
        let name = Pass::VirtualShadows.name();
        if self.uniforms.is_none() {
            let label = Label::new(name, "bins", "raster");
            let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
            self.uniforms = frame.gpu.buffer(frame.device, label, POOLS_AT + POOLS_BYTES, usage).ok();
            self.sized = None;
        }
        let Some(uniforms) = self.uniforms else { return false };
        if self.sized != Some(settings.tier) {
            for at in 0..BINS as u32 {
                let offset = u64::from(at * STRIDE);
                if frame.device.buffer_write(uniforms.id, offset, bytes_of(&[at, 0, 0, 0])).is_err() {
                    return false;
                }
            }
            let record = &settings.record;
            let still = [record.static_pool_width, record.static_pool_height].map(u32::from);
            let composed = [record.composite_pool_width, record.composite_pool_height].map(u32::from);
            let texels = [still[0], still[1], composed[0], composed[1]].map(|side| (side as f32).to_bits());
            let words = [
                texels[0], texels[1], texels[2], texels[3], still[0] / PAGE_TEXELS, composed[0] / PAGE_TEXELS, 0, 0,
            ];
            if frame.device.buffer_write(uniforms.id, POOLS_AT, bytes_of(&words)).is_err() {
                return false;
            }
            self.sized = Some(settings.tier);
        }
        if self.materials.is_none() || self.held_rows < self.material_rows {
            if let Some(old) = self.materials.take() {
                frame.gpu.buffer_release(old);
            }
            let label = Label::new(name, "materials", "raster");
            let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
            let bytes = u64::from(self.material_rows) * u64::from(STRIDE);
            self.materials = frame.gpu.buffer(frame.device, label, bytes, usage).ok();
            self.held_rows = self.material_rows;
            self.unsent = true;
        }
        let Some(materials) = self.materials else { return false };
        let resend = core::mem::take(&mut self.unsent);
        for (_, bin) in table.bins() {
            let row = bin.record.material;
            let from = row as usize * STRIDE as usize;
            if row == 0 || row >= self.material_rows {
                continue;
            }
            let record = material_record(frame.frame, row as usize);
            let bytes = bytes_of(core::slice::from_ref(&record));
            let held = &mut self.records[from..from + bytes.len()];
            if held == bytes && !resend {
                continue;
            }
            held.copy_from_slice(bytes);
            if frame.device.buffer_write(materials.id, from as u64, bytes).is_err() {
                self.unsent = true;
                return false;
            }
        }
        self.own.upload(frame)
    }

    /// Records the passes of this run.
    pub fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>, table: &Table) -> Status {
        if !self.fills || !self.passes.iter().any(|&pass| run.has(pass)) {
            return Status::Ok;
        }
        let Ok(encoder) = frame.device.encoder_begin(ENCODER) else {
            return Status::Device;
        };
        let mut commands = core::mem::take(&mut self.commands);
        let mut whole = true;
        for at in 0..PASSES {
            if run.has(self.passes[at]) {
                let recorded = self.record(frame, table, at, encoder, &mut commands);
                whole &= recorded.is_some();
                self.drawn += usize::from(recorded.is_some());
            }
        }
        self.commands = commands;
        if frame.device.submit(encoder).is_ok() && whole {
            Status::Ok
        } else {
            self.drawn = 0;
            Status::Device
        }
    }

    fn record<D: Device>(
        &self,
        frame: &mut CoreFrame<'_, D>,
        table: &Table,
        pool: usize,
        encoder: render_device::EncoderId,
        commands: &mut Vec<PassCommand>,
    ) -> Option<()> {
        let pass = self.passes[pool];
        let quad = frame.pipelines.resolve(self.quads[pool]);
        let quad_group = self.quad_group(frame, pool)?;
        let page_group = self.page_group(frame, pool)?;
        let targets = frame.graph.targets(pass)?;
        let mut depth = targets.depth?;
        let args = targets.buffer(QUAD_ARGS)?.id;
        let mut first = Some(timing_tag(frame.frame.settings.frame, super::PASS_NAME));
        let mut send = |frame: &mut CoreFrame<'_, D>, commands: &[PassCommand]| {
            let desc = RenderPassDesc { label: LABELS[pool], color: &[], depth: Some(depth), timestamp: first.take() };
            depth.load = DepthLoad::Load;
            crate::passes::render_pass(frame.device, &mut frame.drawn, encoder, &desc, commands, &self.offsets).ok()
        };
        commands.clear();
        commands.push(PassCommand::SetPipeline(quad));
        commands.push(PassCommand::SetBindGroup { index: 0, group: quad_group, offset_first: 0, offset_count: 0 });
        commands.push(PassCommand::DrawIndirect { buffer: args, offset: pool as u64 * QUAD_BYTES });
        let mut bound = Bound::new(BindGroupId::NULL);
        for (at, bin) in table.bins().filter(|(_, bin)| bin.mover == (pool == 1)) {
            let Some(found) = &self.found[at] else { continue };
            if commands.len() + 1 + found.ready.commands(&bound) > commands.capacity() {
                send(frame, commands)?;
                commands.clear();
                bound = Bound::new(BindGroupId::NULL);
            }
            commands.push(PassCommand::SetBindGroup {
                index: 0,
                group: page_group,
                offset_first: at as u32,
                offset_count: 1,
            });
            let mut record = bin.record;
            record.indirect_offset = at as u32 * ARGS_BYTES;
            caster_draws::draw(commands, &mut bound, found.pipeline, found.material, &record, &found.ready);
        }
        send(frame, commands)
    }

    fn page_group<D: Device>(&self, frame: &mut CoreFrame<'_, D>, pool: usize) -> Option<BindGroupId> {
        let targets = frame.graph.targets(self.passes[pool])?;
        let uniforms = self.uniforms?;
        let entries = [
            part(0, uniforms, 0, 16),
            part(1, targets.buffer(MAP_ROWS)?, 0, MAPS_BYTES),
            part(2, uniforms, POOLS_AT, POOLS_BYTES),
            whole(3, targets.buffer(PAGE_TABLE)?),
            whole(4, targets.buffer(BIN_ROWS)?),
        ];
        let label = Label::new(Pass::VirtualShadows.name(), "pages", "raster");
        frame.gpu.bind_group(frame.device, label, self.layouts[PAGE], &entries).ok()
    }

    /// Of the clear's quads (pool 0) or the compose's.
    fn quad_group<D: Device>(&self, frame: &mut CoreFrame<'_, D>, pool: usize) -> Option<BindGroupId> {
        let targets = frame.graph.targets(self.passes[pool])?;
        let mut entries = [BindEntry::default(); 5];
        entries[0] = part(0, self.uniforms?, POOLS_AT, POOLS_BYTES);
        for (at, name) in ["vsm.lists", "vsm.items", PAGE_TABLE].into_iter().enumerate() {
            entries[1 + at] = whole(1 + at as u32, targets.buffer(name)?);
        }
        if pool == 1 {
            let still = targets.reads.iter().find(|read| read.name == POOLS[0])?.texture;
            entries[4] = BindEntry {
                binding: 4,
                resource: BindingResource::TextureView(still.view),
                generation: still.generation,
            };
        }
        let label = Label::new(Pass::VirtualShadows.name(), ["clear", "compose"][pool], "raster");
        frame.gpu.bind_group(frame.device, label, self.layouts[QUAD + pool], &entries[..4 + pool]).ok()
    }

    /// Whether `key` is one of the raster's.
    pub fn owns(key: u32) -> bool {
        let local = keys::local(key);
        keys::range_of(key) == RANGE && (local > keys::ECHO_MASK || quad_of(key).is_some())
    }

    pub fn module_key<K: Kinds>(&self, key: u32, kinds: &K) -> u64 {
        match self.keys.full(key) {
            Some(full) => {
                let (_, local, of) = shader_key::caster_parts(full);
                shader_key::caster_module(caster::module_of(local, of.streams), full, kinds)
            }
            None => u64::from(keys::local(key)),
        }
    }

    pub fn module_text<K: Kinds>(&self, key: u32, text: &mut String, kinds: &K) -> bool {
        if let Some(at) = quad_of(key) {
            let program = &QUADS[at].1;
            let Some(whole) = texts::read(program.text) else {
                return false;
            };
            return program.parts.iter().all(|&[from, to]| {
                let part = whole.get(from as usize..to as usize);
                text.push_str(part.unwrap_or_default());
                part.is_some()
            });
        }
        let Some((bits, of)) = self.parts(key) else {
            return false;
        };
        let mut names = [""; caster::NAMES_MOST];
        // (`FRAGMENT` always: the page's edge is a `discard`. Never `CLAMP`, so there is room for `PAGED`)
        let mut count = caster::defines(bits, of.streams, &mut names);
        for name in ["PAGED", "FRAGMENT"] {
            if !names[..count].contains(&name) {
                names[count] = name;
                count += 1;
            }
        }
        self.keys.full(key).is_some_and(|full| {
            let source = crate::passes::shader::CASTER;
            shader_key::caster_text("caster", source, &names[..count], full, kinds, text)
        })
    }

    /// The draw's bits, and its kind and streams.
    fn parts(&self, key: u32) -> Option<(u32, Of)> {
        let (generation, local, of) = shader_key::caster_parts(self.keys.full(key)?);
        let bits = caster::decode(local);
        (generation == self.generation && caster::bits_are_valid(bits)).then_some((bits, of))
    }

    pub fn label_of(&self, key: u32) -> Label<'_> {
        let feature = match (quad_of(key), self.parts(key)) {
            (Some(at), _) => ["clear", "compose"][at],
            (None, Some((bits, _))) => caster::feature(bits),
            _ => "pipeline",
        };
        Label::new(Pass::VirtualShadows.name(), feature, "pages")
    }

    pub fn describe<K: Kinds, R>(
        &self,
        key: u32,
        shader: ShaderId,
        kinds: &K,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let depth = |compare| {
            Some(DepthState {
                format: TextureFormat::Depth32Float,
                write: true,
                compare,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            })
        };
        if let Some(at) = quad_of(key).filter(|_| self.generation != 0) {
            let program = &QUADS[at].1;
            return make(&RenderPipelineDesc {
                label: "",
                shader,
                vertex_entry: program.entry,
                fragment_entry: program.fragment,
                layouts: &self.layouts[QUAD + at..=QUAD + at],
                vertex_buffers: &[],
                topology: Topology::TriangleList,
                cull: CullMode::None,
                front_face: FrontFace::Ccw,
                depth: depth(CompareFunction::Always),
                color_targets: &[],
                samples: 1,
            });
        }
        let described = self.parts(key).and_then(|(bits, of)| {
            Some((bits, of, self.array_groups.of(of.kind)?, self.kind_groups.of(of.kind)?.0))
        });
        let Some((bits, of, material, instances)) = described else {
            return make(&keys::unmade(shader));
        };
        let (stride, attributes, count) = caster::vertex_attributes(bits);
        let stream = kinds.stream_layout(of.kind, of.streams);
        let first = VertexBufferLayout { stride, step: VertexStep::Vertex, attributes: &attributes[..count] };
        let (buffers, slots) = kinds::streams::layouts(of.streams, first, &stream);
        let (vertex_entry, cull, front_face) = caster::raster(bits);
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry,
            fragment_entry: Some("fragment"),
            layouts: &[self.layouts[PAGE], material, instances],
            vertex_buffers: &buffers[..slots],
            topology: Topology::TriangleList,
            cull,
            front_face,
            depth: depth(CompareFunction::Less),
            color_targets: &[],
            samples: 1,
        })
    }
}

const BOTH: u32 = shader_stage::VERTEX | shader_stage::FRAGMENT;
const MATERIAL_BYTES: u64 = core::mem::size_of::<gpu::CasterMaterial>() as u64;

const fn texture(sample: TextureSampleType) -> BindingType {
    BindingType::Texture { sample, dimension: TextureViewDimension::D2, multisampled: false }
}

/// The compose's bindings, of which the clear has the first four.
const fn quad_entries() -> [BindGroupLayoutEntry; 5] {
    [
        entry(0, BOTH, uniform(false, POOLS_BYTES)),
        entry(1, shader_stage::VERTEX, read(0)),
        entry(2, shader_stage::VERTEX, read(0)),
        entry(3, shader_stage::VERTEX, read(0)),
        entry(4, shader_stage::FRAGMENT, texture(TextureSampleType::Depth)),
    ]
}

fn quad_of(key: u32) -> Option<usize> {
    QUADS.iter().position(|(local, _)| *local == keys::local(key))
}

fn whole(binding: u32, buffer: PooledBuffer) -> BindEntry {
    part(binding, buffer, 0, 0)
}

fn part(binding: u32, buffer: PooledBuffer, offset: u64, size: u64) -> BindEntry {
    BindEntry {
        binding,
        resource: BindingResource::Buffer { buffer: buffer.id, offset, size },
        generation: buffer.generation,
    }
}

/// Cutout material row `row`'s record: the cascades'.
fn material_record(frame: &crate::FrameContext, row: usize) -> gpu::CasterMaterial {
    let table = frame.scene.materials();
    // SAFETY: as `Raster::material`'s.
    let (cutoff, uv, turn) = unsafe {
        (
            table.column(Material::alpha_cutoff)[row],
            table.column(Material::uv_transform)[row],
            f64::from(table.column(Material::uv_rotation)[row]),
        )
    };
    let (cos, sin) = if turn != 0.0 && turn.is_finite() {
        (libm::cos(turn) as f32, libm::sin(turn) as f32)
    } else {
        (1.0, 0.0)
    };
    let scale = |scale: f32| if scale == 0.0 { 1.0 } else { scale };
    gpu::CasterMaterial { alpha: [cutoff, 0.0, cos, sin], uv: [scale(uv[0]), scale(uv[1]), uv[2], uv[3]] }
}
