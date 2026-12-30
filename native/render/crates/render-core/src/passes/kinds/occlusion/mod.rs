//! Ambient occlusion before the opaque pass (CM4, task D11c; ruling R163): how much of the light from everywhere reaches
//! a pixel, from the geometry pass's depth and the normals with the decals in them, into the layer of `screen_light`
//! the lit surfaces darken their indirect light by (`lighting::LightLayer::Occlusion`). The shader and what it works
//! out are `shaders/occlusion/occlusion.wgsl`'s.
//!
//! **A frame.** A view takes part when the frame has an `AmbientOcclusion` record of it that asks for some
//! ([`look::asks`]). [`Kind::setup`] declares, for each target set such a view draws in: the depth's levels, the trace
//! and the filter (compute, at half the size, a layer a view), and the resolve, which writes the layer and the history
//! at full size in each view's rectangle. **A set none of whose views asks**, in a frame where another's does, gets its layer cleared to
//! "nothing in the way" ([`super::super::lighting::light_pass`]'s rule), as does every set until the pipelines are
//! ready. A frame no view asks in declares nothing.
//!
//! **What the frame before knew** is a texture of a target set, read where a pixel was then. A view does without it when
//! the texture is not there (the first frame, a resize, another device) or is of another picture ([`look::Kept`]: a cut,
//! a lens, a rectangle): that frame is whole, only noisier.
//!
//! **The key** (`keys::Pass::AmbientOcclusion`'s range): `local = generation << 2 | which`, as the decals'.

mod look;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_abi::{AmbientOcclusion as Record, View};
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingResource,
    BindingType, ColorLoad, ColorTarget, ComputeCommand, ComputePassDesc, ComputePipelineDesc, Device, DeviceResult,
    EncoderId, PassCommand, RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureViewDimension,
};

use super::super::lighting::{light_pass, LightLayer};
use super::super::scene::{bytes_of, own_targets, room, MAX_OWN, UNIFORM_STRIDE};
use super::super::{compute_pass, render_pass, timing_tag, CoreFrame};
use super::screen_pass::{
    bind_block, bind_texture, block, block_entry, blocks_bytes, draw_view, geometry_views, size_of, texels_entry,
    view_of, Lens, Seen, BLOCK_WORDS, VIEW_COMMANDS,
};
use super::{decals, key, Kind, Run, Setup};
use crate::gpu::{BindEntry, Label};
use crate::graph::{
    names, Access, BufferDecl, GraphState, PassId, PassKind, PassTargets, PassWork, Size, Subresource, TextureDecl,
};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, NO_SLOT};
use crate::scene::handles::index_of;
use crate::{Capacities, FrameContext, Status};

use look::{Kept, Look, REMEMBERS, VIEW_WORDS};

/// The graph's names of what the kind makes: the views' blocks, the depth's levels, the light let through as traced and
/// as filtered, and what the next frame remembers.
const VIEWS: &str = "occlusion.views";
const CHAIN: &str = "occlusion.chain";
const TRACED: &str = "occlusion.traced";
const FILTERED: &str = "occlusion.filtered";
const HISTORY: &str = "occlusion.history";

/// The levels of [`CHAIN`], which its shader writes in one dispatch.
const LEVELS: u32 = 4;
/// The side of a kernel's workgroup, which the chain's size is a whole number of: a level then has a texel for every
/// four of the one before.
const GROUP: u32 = 8;

const SOURCE: &str = include_str!("../../../../../../shaders/occlusion/occlusion.wgsl");

/// Which pipeline a key names; the graph passes and the device passes' labels stand in the same order.
const CHAIN_LEVELS: usize = 0;
const TRACE: usize = 1;
const FILTER: usize = 2;
const RESOLVE: usize = 3;
const PIPELINES: usize = 4;
const WHICH_BITS: u32 = 2;
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - WHICH_BITS);
const NAMES: [&str; PIPELINES] = ["chain", "trace", "filter", "resolve"];
const ENTRIES: [&str; RESOLVE] = ["occlusion_chain", "occlusion_trace", "occlusion_filter"];
const UPLOAD_PASS: &str = "occlusion";
const PASS_NAMES: [&str; PIPELINES] = ["occlusionChain", "occlusionTrace", "occlusionFilter", "occlusionResolve"];
const LABELS: [&str; PIPELINES] = [
    "ambientOcclusion/compute/chain",
    "ambientOcclusion/compute/trace",
    "ambientOcclusion/compute/filter",
    "ambientOcclusion/draw/resolve",
];

/// The share of itself a stored depth may be off by, by its format: a half float's eleven bits, or a float's own and
/// the depth it is worked out from.
const HALF_FLOAT_ERROR: f32 = 8e-4;
const FLOAT_ERROR: f32 = 1e-5;

/// Whether some view of the frame asks for occlusion.
pub fn asked(frame: &FrameContext) -> bool {
    frame.records.each::<Record>().any(|record| look::asks(&record))
}

/// A view the occlusion is worked out in.
#[derive(Clone, Copy, Debug)]
struct Traced {
    seen: Seen,
    /// The size it is worked out at.
    work: [u32; 2],
    words: [u32; VIEW_WORDS],
    /// Whether it goes on from the frame before.
    goes_on: bool,
}

/// Ambient occlusion.
#[derive(Debug)]
pub struct AmbientOcclusion {
    /// The epoch of the device the layouts are of, 0 before the first, and how many were made (the key's generation).
    epoch: u32,
    generation: u32,
    layouts: Option<[BindGroupLayoutId; PIPELINES]>,
    depth_error: f32,
    slots: [u32; PIPELINES],
    upload: PassId,
    /// Each target set's passes this frame, by pipeline; the resolve's alone where the layer is only cleared.
    sets: [[PassId; PIPELINES]; 1 + MAX_OWN],
    traced: Vec<Traced>,
    /// What each view of the frame before, and of this one, was seen by.
    before: Vec<Kept>,
    now: Vec<Kept>,
    blocks: Vec<u32>,
    dispatches: Vec<ComputeCommand>,
    commands: Vec<PassCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for AmbientOcclusion {
    fn default() -> Self {
        AmbientOcclusion {
            epoch: 0,
            generation: 0,
            layouts: None,
            depth_error: FLOAT_ERROR,
            slots: [NO_SLOT; PIPELINES],
            upload: PassId::NONE,
            sets: [[PassId::NONE; PIPELINES]; 1 + MAX_OWN],
            traced: Vec::new(),
            before: Vec::new(),
            now: Vec::new(),
            blocks: Vec::new(),
            dispatches: Vec::new(),
            commands: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

const _: () = assert!(VIEW_WORDS <= BLOCK_WORDS);

const fn written(binding: u32, format: TextureFormat) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::COMPUTE,
        ty: BindingType::StorageTexture {
            format,
            dimension: TextureViewDimension::D2Array,
        },
    }
}

impl AmbientOcclusion {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;

    /// A key's which, when it is of the layouts held now.
    fn which(&self, key: u32) -> Option<usize> {
        let local = keys::local(key);
        (self.generation != 0 && local >> WHICH_BITS == self.generation)
            .then_some((local & ((1 << WHICH_BITS) - 1)) as usize)
    }

    /// Asks for the pipelines; whether all of them are ready.
    fn ready(&mut self, setup: &mut Setup<'_>) -> bool {
        self.slots = [NO_SLOT; PIPELINES];
        if self.layouts.is_none() || self.epoch != setup.frame.device_epoch {
            return false;
        }
        for (which, slot) in self.slots.iter_mut().enumerate() {
            if let Some(key) = keys::key(Pass::AmbientOcclusion, self.generation << WHICH_BITS | which as u32) {
                *slot = setup.pipelines.request_on(key, NO_SLOT, self.epoch);
            }
        }
        self.slots
            .iter()
            .all(|&slot| setup.pipelines.state(slot) == Some(KeyState::Ready))
    }

    /// The frame's views that ask, and what each was seen by; the sets the geometry pass draws, a bit each.
    fn plan(&mut self, frame: &FrameContext, graph: &GraphState) -> u32 {
        core::mem::swap(&mut self.before, &mut self.now);
        self.now.clear();
        self.traced.clear();
        let mut sets = 0;
        let mut layers = [0u32; 1 + MAX_OWN];
        let views = frame.scene.views();
        let targets = own_targets(frame, graph.surface_size());
        geometry_views(frame, graph, &targets, |seen| {
            sets |= 1 << seen.set;
            let mut records = frame.records.each::<Record>();
            let Some(record) = records.find(|record| index_of(record.view) as usize == seen.view && look::asks(record))
            else {
                return;
            };
            if self.traced.len() == self.traced.capacity() || self.now.len() == self.now.capacity() {
                return;
            }
            // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
            let (ids, previous, shifts) = unsafe {
                (
                    views.column(View::view_id),
                    views.column(View::prev_view_projection),
                    views.column(View::origin_shift),
                )
            };
            let lens = Lens::of(frame, seen.view);
            let kept = Kept {
                id: ids[seen.view],
                set: seen.set,
                rect: seen.rect,
                eye: lens.eye(),
                projection: lens.projection,
            };
            let shift = shifts[seen.view];
            let work = look::work(record.ratio, [seen.rect[2], seen.rect[3]]);
            let words = Look {
                record: &record,
                lens: &lens,
                rect: seen.rect,
                work,
                layer: layers[seen.set],
                frame: frame.settings.frame,
                previous: &previous[seen.view],
                shift,
                depth_error: self.depth_error,
            }
            .words();
            layers[seen.set] += 1;
            self.traced.push(Traced {
                seen,
                work: [work[0], work[1]],
                words,
                goes_on: self.before.iter().any(|before| before.goes_on(&kept, shift)),
            });
            self.now.push(kept);
        });
        sets
    }

    /// Declares set `set`'s four passes, in its graph view, over targets of `size`.
    fn declare(&self, graph: &mut GraphState, frame: &FrameContext, set: usize, size: Size) -> [PassId; PIPELINES] {
        let view = view_of(set);
        let normal = decals::patched(graph, names::GBUFFER_NORMAL, view);
        let of_set = || self.traced.iter().filter(|traced| traced.seen.set == set);
        let layers = of_set().count() as u32;
        let side = |axis: usize| {
            let most = of_set().map(|traced| traced.work[axis]).max();
            most.unwrap_or(1).next_multiple_of(GROUP)
        };
        let work = TextureDecl::fixed(TextureFormat::Rgba16Float, side(0), side(1)).layers(layers);
        let every = Subresource::layers(0, 0);

        let mut chain = graph.add_pass(PASS_NAMES[CHAIN_LEVELS]);
        chain.view(view).kind(PassKind::Ao).work(PassWork::Compute);
        chain.create(CHAIN, TextureDecl { format: TextureFormat::R32Float, ..work }.mips(LEVELS));
        chain.uniform(VIEWS).sample(names::GBUFFER_VIEW_DEPTH);
        for level in 0..LEVELS {
            chain.access_at(CHAIN, Access::StorageWrite, every.at_mip(level));
        }
        let chain = chain.id();

        let mut trace = graph.add_pass(PASS_NAMES[TRACE]);
        trace.view(view).kind(PassKind::Ao).work(PassWork::Compute);
        trace.create(TRACED, work);
        trace.uniform(VIEWS).sample(names::GBUFFER_VIEW_DEPTH).sample(normal).sample_at(CHAIN, every);
        trace.access_at(TRACED, Access::StorageWrite, every.at_mip(0));
        let trace = trace.id();

        let mut filter = graph.add_pass(PASS_NAMES[FILTER]);
        filter.view(view).kind(PassKind::Ao).work(PassWork::Compute);
        filter.create(FILTERED, work);
        filter.uniform(VIEWS).sample(normal).sample_at(TRACED, every);
        filter.access_at(FILTERED, Access::StorageWrite, every.at_mip(0));
        let filter = filter.id();

        let mut resolve = light_pass(graph, frame, PASS_NAMES[RESOLVE], PassKind::Ao, LightLayer::Occlusion, set, size);
        resolve.create(HISTORY, TextureDecl::new(TextureFormat::Rgba16Float, size).history());
        resolve
            .work(PassWork::Fullscreen)
            .colour(HISTORY, ColorLoad::Clear([1.0, 0.0, 0.0, 0.0]), true)
            .uniform(VIEWS)
            .sample(names::GBUFFER_VIEW_DEPTH)
            .sample(normal)
            .sample(names::GBUFFER_VELOCITY)
            .sample_at(FILTERED, every)
            .sample(HISTORY);
        [chain, trace, filter, resolve.id()]
    }

    /// Makes the layouts on `device`, a new generation.
    fn attach<D: Device>(&mut self, device: &mut D) -> DeviceResult<()> {
        self.layouts = None;
        let flat = |binding, stage| texels_entry(binding, stage, TextureViewDimension::D2);
        let deep = |binding, stage| texels_entry(binding, stage, TextureViewDimension::D2Array);
        let (compute, fragment) = (shader_stage::COMPUTE, shader_stage::FRAGMENT);
        let level = |binding| written(binding, TextureFormat::R32Float);
        let light = written(11, TextureFormat::Rgba16Float);
        let mut make = |label: &str, entries: &[BindGroupLayoutEntry]| {
            device.bind_group_layout_create(&BindGroupLayoutDesc { label, entries })
        };
        let block = |stage| block_entry(stage, VIEW_WORDS);
        self.layouts = Some([
            make(
                "ambientOcclusion/layout/chain",
                &[block(compute), flat(1, compute), level(7), level(8), level(9), level(10)],
            )?,
            make(
                "ambientOcclusion/layout/trace",
                &[block(compute), flat(1, compute), flat(2, compute), deep(4, compute), light],
            )?,
            make("ambientOcclusion/layout/filter", &[block(compute), flat(2, compute), deep(5, compute), light])?,
            make(
                "ambientOcclusion/layout/resolve",
                &[
                    block(fragment),
                    flat(1, fragment),
                    flat(2, fragment),
                    flat(3, fragment),
                    deep(5, fragment),
                    flat(6, fragment),
                ],
            )?,
        ]);
        self.depth_error = if device.caps().float32_filterable { FLOAT_ERROR } else { HALF_FLOAT_ERROR };
        self.epoch = device.epoch();
        self.generation = if self.generation + 1 >= GENERATIONS { 1 } else { self.generation + 1 };
        Ok(())
    }

    /// Writes the views' blocks into the buffer the upload pass made, each with whether the frame before is its own.
    fn write<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let Some(views) = frame.graph.targets(self.upload).and_then(|targets| targets.buffer(VIEWS)) else {
            return Ok(());
        };
        self.blocks.clear();
        for traced in &mut self.traced {
            let there = frame.graph.history_valid_in(HISTORY, view_of(traced.seen.set));
            traced.words[REMEMBERS] = u32::from(traced.goes_on && there);
            block(&mut self.blocks, &traced.words);
        }
        frame.device.buffer_write(views.id, 0, bytes_of(&self.blocks))
    }

    /// Pass `which` of set `set`: a dispatch, or a triangle, a view.
    fn draw_set<D: Device>(
        &mut self,
        set: usize,
        which: usize,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set][which]) else {
            return Ok(());
        };
        let timestamp = Some(timing_tag(frame.frame.settings.frame, Self::PASS_NAME));
        self.commands.clear();
        self.dispatches.clear();
        // a set that is only cleared samples nothing
        if let (Some(layouts), Some(entries)) = (self.layouts, entries_of(&targets, which)) {
            let group = frame.gpu.bind_group(
                frame.device,
                Label::new(Self::NAME, "group", NAMES[which]),
                layouts[which],
                entries.as_slice(),
            )?;
            let views = self.traced.iter().enumerate().filter(|(_, traced)| traced.seen.set == set);
            if which == RESOLVE {
                let pipeline = frame.pipelines.resolve(self.slots[which]);
                if !pipeline.is_null() {
                    self.commands.push(PassCommand::SetPipeline(pipeline));
                    for (at, traced) in views {
                        draw_view(&mut self.commands, group, at, traced.seen.rect);
                    }
                }
            } else {
                let pipeline = frame.pipelines.resolve_compute(self.slots[which]);
                if !pipeline.is_null() {
                    self.dispatches.push(ComputeCommand::SetPipeline(pipeline));
                    for (at, traced) in views {
                        self.dispatches.push(ComputeCommand::SetBindGroup {
                            index: 0,
                            group,
                            offset_first: at as u32,
                            offset_count: 1,
                        });
                        let [x, y] = traced.work.map(|side| side.div_ceil(GROUP));
                        self.dispatches.push(ComputeCommand::Dispatch { x, y, z: 1 });
                    }
                }
            }
        }
        let label = LABELS[which];
        if which == RESOLVE {
            let desc = RenderPassDesc { label, color: targets.colour, depth: None, timestamp };
            render_pass(frame.device, &mut frame.drawn, encoder, &desc, &self.commands, &self.offsets)
        } else {
            let desc = ComputePassDesc { label, timestamp };
            compute_pass(frame.device, &mut frame.drawn, encoder, &desc, &self.dispatches, &self.offsets)
        }
    }

    /// Performs the passes of `run`.
    fn draw<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        if run.has(self.upload) {
            if self.layouts.is_none() || self.epoch != frame.device.epoch() {
                self.attach(frame.device)?;
            }
            self.write(frame)?;
        }
        let sets = self.sets;
        if !sets.iter().flatten().any(|&pass| run.has(pass)) {
            return Ok(());
        }
        let encoder = frame.device.encoder_begin(LABELS[TRACE])?;
        let mut drawn = Ok(());
        for (set, passes) in sets.iter().enumerate() {
            for (which, &pass) in passes.iter().enumerate() {
                if run.has(pass) {
                    drawn = drawn.and_then(|()| self.draw_set(set, which, frame, encoder));
                }
            }
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = frame.device.submit(encoder);
        drawn.and(sent)
    }
}

/// The entries of a pass's group.
struct Entries {
    held: [BindEntry; 6],
    count: usize,
}

impl Entries {
    fn as_slice(&self) -> &[BindEntry] {
        &self.held[..self.count]
    }

    fn push(&mut self, entry: BindEntry) {
        self.held[self.count] = entry;
        self.count += 1;
    }
}

/// The entries of pass `which`'s group; `None` when something it reads is not there.
fn entries_of(targets: &PassTargets<'_>, which: usize) -> Option<Entries> {
    let none = BindEntry {
        binding: 0,
        resource: BindingResource::TextureView(render_device::TextureViewId::NULL),
        generation: 0,
    };
    let mut out = Entries { held: [none; 6], count: 0 };
    out.push(bind_block(targets.buffer(VIEWS)?, VIEW_WORDS));
    // the normals' name is the frame's (the decals'); every other name has its binding
    for read in targets.reads {
        let binding = match read.name {
            names::GBUFFER_VIEW_DEPTH => 1,
            names::GBUFFER_VELOCITY => 3,
            CHAIN => 4,
            TRACED | FILTERED => 5,
            HISTORY => 6,
            _ => 2,
        };
        out.push(bind_texture(binding, read.texture));
    }
    for (at, write) in targets.bound.iter().enumerate() {
        let binding = if which == CHAIN_LEVELS { 7 + at as u32 } else { 11 };
        out.push(bind_texture(binding, write.texture));
    }
    Some(out)
}

impl Kind for AmbientOcclusion {
    const NAME: &'static str = Pass::AmbientOcclusion.name();
    const KEY: u8 = key::AMBIENT_OCCLUSION;
    const PASS_NAME: u32 = pass_name::AMBIENT_OCCLUSION;
    const KEYS: Option<u8> = Some(Pass::AmbientOcclusion.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        let views = capacities.views as usize;
        if !(room(&mut self.traced, views)
            && room(&mut self.before, views)
            && room(&mut self.now, views)
            && room(&mut self.blocks, views * BLOCK_WORDS)
            && room(&mut self.dispatches, 1 + 2 * views)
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
        1 + PIPELINES * (1 + own_targets(frame, graph.surface_size()).count())
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.upload = PassId::NONE;
        self.sets = [[PassId::NONE; PIPELINES]; 1 + MAX_OWN];
        if !asked(setup.frame) {
            self.now.clear();
            return;
        }
        let sets = self.plan(setup.frame, setup.graph);
        let mut ready = false;
        if !self.traced.is_empty() {
            // Persistent, so the pass is a root of the graph: it runs, and makes the layouts, before there is a reader.
            let mut upload = setup.graph.add_pass(UPLOAD_PASS);
            upload.kind(PassKind::Ao);
            let blocks = BufferDecl::new(blocks_bytes(self.traced.len())).usage(buffer_usage::UNIFORM).persistent();
            upload.create_buffer(VIEWS, blocks).upload(VIEWS);
            self.upload = upload.id();
            ready = self.ready(setup);
        }
        if !ready {
            // no result of this frame's for the next to go on from
            self.now.clear();
        }
        let targets = own_targets(setup.frame, setup.graph.surface_size());
        for set in (0..=targets.count()).filter(|set| sets & 1 << set != 0) {
            let size = size_of(&targets, set);
            self.sets[set] = if ready && self.traced.iter().any(|traced| traced.seen.set == set) {
                self.declare(setup.graph, setup.frame, set, size)
            } else {
                let name = PASS_NAMES[RESOLVE];
                let clear =
                    light_pass(setup.graph, setup.frame, name, PassKind::Ao, LightLayer::Occlusion, set, size).id();
                [PassId::NONE, PassId::NONE, PassId::NONE, clear]
            };
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        match self.draw(run, frame) {
            Ok(()) => Status::Ok,
            Err(_) => Status::Device,
        }
    }

    fn pipeline_module_key(&self, _key: u32) -> u64 {
        // the four are entry points of one module
        0
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        if self.which(key).is_none() {
            return false;
        }
        text.push_str(SOURCE);
        true
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        Label::new(Self::NAME, "pipeline", self.which(key).map_or("none", |which| NAMES[which]))
    }

    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let (Some(RESOLVE), Some(layouts)) = (self.which(key), self.layouts) else {
            return make(&keys::unmade(shader));
        };
        let target = ColorTarget {
            format: TextureFormat::Rgba16Float,
            blend: None,
            write_mask: 0xf,
        };
        make(&RenderPipelineDesc {
            label: "ignored",
            vertex_entry: "vertex_screen",
            fragment_entry: Some("fragment_resolve"),
            layouts: &[layouts[RESOLVE]],
            color_targets: &[target, target],
            ..keys::unmade(shader)
        })
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        keys::local(key) & ((1 << WHICH_BITS) - 1) != RESOLVE as u32
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let (which, layouts) = (self.which(key).filter(|&which| which < RESOLVE)?, self.layouts?);
        Some(make(&ComputePipelineDesc {
            label: "ignored",
            shader,
            entry: ENTRIES[which],
            layouts: &[layouts[which]],
        }))
    }
}
