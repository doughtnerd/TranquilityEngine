//! The decals (task D15a; ADR 0785 section 6): after the geometry pass and its late pass, before the colour pass. The
//! boxes of the decal table are drawn into the **DBuffer**, four planes the size of the geometry pass's targets, and
//! resolved into what later passes read:
//!
//! - [`PACKED`], one `rgba32uint` texel a pixel, which an opaque material mixes into its surface before it is lit
//!   (group 3's binding 17; `shaders/lighting/decals.wgsl` reads it, and `colour.wgsl` calls that);
//! - [`NORMAL`], [`REFLECTIVITY`] and [`ALBEDO`], the geometry pass's targets with the decals in them, for a pass that
//!   reads those: [`patched`] says which name to read.
//!
//! **A frame.** [`Kind::setup`] plans which decals each view of the geometry pass shows ([`plan`]) and declares, when
//! some view shows one, a pass that uploads the records and then, for each target set (the shared targets and each own
//! set) with a decal in view, three passes in the set's graph view: the boxes (`PassKind::Dbuffer`), the packing and the
//! patch (`PassKind::DecalResolve`). **A frame with no decal in any view declares nothing**, and a set without one makes
//! no texture: a reader asks `GraphState::created_in(PACKED, view)` and binds a neutral texel
//! ([`NEUTRAL`]) when it is not. The packing and the patch run only when a later pass reads what they make (the graph
//! culls them otherwise).
//!
//! **The boxes** are drawn far faces only, with no depth attachment, so a box draws with the camera inside it; each
//! pixel places the surface behind it, from `gbuffer.view_depth`, in the box, and reads the surface's normal and its
//! "takes decals" flag from `gbuffer.normal`. A view's decals are drawn in the World's order, consecutive ones of one
//! material as one instanced draw. The blends are premultiplied, "over" for the three planes and a product for the tint
//! ([`PLANES`]).
//!
//! **The resolve is two passes** where Babylon's is one: its four targets are 40 bytes a sample, and WebGPU promises 32
//! (`TextureFormat::target_cost`). The DBuffer itself is 32, the whole of it.
//!
//! **Until its pipelines are ready** (the first frames, and a new device's) the kind declares the upload pass alone,
//! whose `execute` makes the bind-group layouts the pipelines are described with; the colour pass then draws its
//! surfaces with no decal, and the frame counts a skipped draw.
//!
//! **The key** (`keys::Pass::Decals`' range): `local = generation << 2 | which` ([`BOXES`], [`PACK`], [`PATCH`]), the
//! generation the layouts' as in `passes/tonemap.rs`. A registered shader's is its place in a table of full keys
//! (`keys::KeyTable`), whose low two bits are [`GRAPH`] ([`graphs`]).
//!
//! **A decal of a shader graph or a shader asset** is a registered shader's: [`graphs`].
//!
//! Left to others: an additive decal, and the light a decal emits (added after the surface is lit, ADR 0785 section
//! 6.8).

mod graphs;
mod plan;
mod record;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, Blend, BlendFactor, ColorLoad, ColorTarget, CullMode, Device, DeviceResult, EncoderId,
    FrontFace, PassCommand, RenderPassDesc, RenderPipelineDesc, SamplerBinding, ShaderId, TextureFormat,
    TextureSampleType, TextureViewDimension, Topology,
};
use render_shader::decals::{FRAGMENT, VERTEX};

use super::registry::own;
use super::super::scene::{bytes_of, room, OwnTargets, MAX_OWN, UNIFORM_STRIDE};
use super::super::{render_pass, timing_tag, CoreFrame};
use super::{key, Kind, Run, Setup};
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{names, BufferDecl, GraphState, PassId, PassKind, PassTargets, Size, TextureDecl};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, NO_SLOT};
use crate::{Capacities, FrameContext, Status};

pub(in crate::passes) use graphs::Composed;
use graphs::Graphs;
use plan::{Plan, MATERIAL_NORMAL_BOUND, MATERIAL_WORDS};
pub(in crate::passes) use record::camera_world;
use record::{DECAL_WORDS, VIEW_WORDS};

/// The four planes: each one's name, format, clear and blend (`render/decals.ts`' `DBUFFER_LAYOUT`): the albedo, the
/// normal, and metal with occlusion and roughness, premultiplied, each with the share of the surface's own left in
/// alpha; and the product of the multiply decals' colours.
pub const PLANES: [(&str, TextureFormat, [f64; 4], Blend); 4] = [
    ("decals.db0", TextureFormat::Rgba8UnormSrgb, [0.0, 0.0, 0.0, 1.0], OVER),
    ("decals.db1", TextureFormat::Rgba8Unorm, [0.0, 0.0, 0.0, 1.0], OVER),
    ("decals.db2", TextureFormat::Rgba8Unorm, [0.0, 0.0, 0.0, 1.0], OVER),
    ("decals.db3", TextureFormat::Rgba8Unorm, [1.0; 4], TINT),
];
const OVER: Blend = Blend {
    color_src: BlendFactor::One,
    color_dst: BlendFactor::OneMinusSrcAlpha,
    alpha_src: BlendFactor::Zero,
    alpha_dst: BlendFactor::OneMinusSrcAlpha,
};
const TINT: Blend = Blend {
    color_src: BlendFactor::Dst,
    color_dst: BlendFactor::Zero,
    alpha_src: BlendFactor::Zero,
    alpha_dst: BlendFactor::One,
};

/// The packed DBuffer, `rgba32uint` (the module's notes).
pub const PACKED: &str = "decals.packed";
/// The texel of [`PACKED`] where no decal is: what a view without [`PACKED`] binds, 1 by 1.
pub const NEUTRAL: [u32; 4] = [0xff00_0000, 0xffff_ffff, 0, 0xff00_0000];
/// The geometry pass's normal, reflectivity and albedo with the decals in them.
pub const NORMAL: &str = "decals.normal";
pub const REFLECTIVITY: &str = "decals.reflectivity";
pub const ALBEDO: &str = "decals.albedo";
/// Each patched target with the one of the geometry pass it is of.
const PATCHED: [(&str, &str); 3] = [
    (NORMAL, names::GBUFFER_NORMAL),
    (REFLECTIVITY, names::GBUFFER_REFLECTIVITY),
    (ALBEDO, names::GBUFFER_ALBEDO),
];

/// The name under which a pass in graph view `view` reads the geometry pass's target `name` with the frame's decals in
/// it: `decals.*` where decals were drawn there this frame, else `name` itself. Asked in a `setup` after this kind's
/// (any module's from the colour pass on).
pub fn patched(graph: &GraphState, name: &'static str, view: u16) -> &'static str {
    PATCHED
        .iter()
        .find(|(decals, of)| *of == name && graph.created_in(decals, view))
        .map_or(name, |(decals, _)| decals)
}

/// The kind's buffers: the views, the decals, what each view shows, the materials.
const VIEWS: &str = "decals.views";
const RECORDS: &str = "decals.records";
const SHOWN: &str = "decals.shown";
const MATERIALS: &str = "decals.materials";

/// The graph passes, by name.
const UPLOAD_PASS: &str = "decals";
const BOXES_PASS: &str = "decalsDbuffer";
const PACK_PASS: &str = "decalsPack";
const PATCH_PASS: &str = "decalsPatch";
/// The device passes, as the device labels them.
const BOXES_LABEL: &str = "decals/draw/dbuffer";
const PACK_LABEL: &str = "decals/draw/pack";
const PATCH_LABEL: &str = "decals/draw/patch";

const DRAW_SOURCE: &str = include_str!("../../../../../../shaders/kinds/decals_draw.wgsl");
const RESOLVE_SOURCE: &str = include_str!("../../../../../../shaders/kinds/decals_resolve.wgsl");

/// Which pipeline a key names.
const BOXES: u32 = 0;
const PACK: u32 = 1;
const PATCH: u32 = 2;
/// A registered shader's boxes: the echo of its full key's first word (`render_shader::frame::WORD_TEMPLATE`).
const GRAPH: u32 = 3;
const WHICH_BITS: u32 = 2;
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - WHICH_BITS);

/// A box's vertices (`box_corner`).
const BOX_VERTICES: u32 = 36;
/// Commands a view needs (the bind group, the viewport, the scissor, the resolve's draw) and a draw needs (its
/// pipeline where it is another than the one before's, its material, the draw).
const VIEW_COMMANDS: usize = 4;
const DRAW_COMMANDS: usize = 3;

/// The kind's bind-group layouts, all of one generation: the boxes' frame and material groups, a registered shader's
/// material group, the resolves' groups.
#[derive(Clone, Copy, Debug)]
struct Layouts {
    boxes: [BindGroupLayoutId; 2],
    graph: BindGroupLayoutId,
    pack: BindGroupLayoutId,
    patch: BindGroupLayoutId,
}

/// A target set's passes this frame.
#[derive(Clone, Copy, Debug)]
struct SetPasses {
    boxes: PassId,
    pack: PassId,
    patch: PassId,
}

const NO_PASSES: SetPasses = SetPasses {
    boxes: PassId::NONE,
    pack: PassId::NONE,
    patch: PassId::NONE,
};

/// The decals.
#[derive(Debug)]
pub struct Decals {
    plan: Plan,
    graphs: Graphs,
    /// The epoch of the device the layouts are of, 0 before the first, and how many were made (the key's generation).
    epoch: u32,
    generation: u32,
    layouts: Option<Layouts>,
    /// This frame's pipeline slots, by [`BOXES`], [`PACK`], [`PATCH`].
    slots: [u32; 3],
    upload: PassId,
    sets: [SetPasses; 1 + MAX_OWN],
    /// By place in the plan's materials: this frame's group; null when the device refused it, or when the base colour
    /// texture the row names (anything of a registered shader's row) is not there yet (its decals wait for it).
    groups: Vec<BindGroupId>,
    commands: Vec<PassCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
    /// The uniform records as they are uploaded, `UNIFORM_STRIDE` bytes each.
    blocks: Vec<u32>,
}

impl Default for Decals {
    fn default() -> Self {
        Decals {
            plan: Plan::default(),
            graphs: Graphs::default(),
            epoch: 0,
            generation: 0,
            layouts: None,
            slots: [NO_SLOT; 3],
            upload: PassId::NONE,
            sets: [NO_PASSES; 1 + MAX_OWN],
            groups: Vec::new(),
            commands: Vec::new(),
            offsets: Vec::new(),
            blocks: Vec::new(),
        }
    }
}

const BLOCK_WORDS: usize = UNIFORM_STRIDE as usize / 4;
const _: () = assert!(VIEW_WORDS <= BLOCK_WORDS && MATERIAL_WORDS <= BLOCK_WORDS);

/// `count` things of `each` bytes, rounded up to a power of two of them: a decal more a frame makes no new buffer.
fn sized(count: usize, each: usize) -> u64 {
    (count.next_power_of_two() * each) as u64
}

const fn texture(binding: u32, filterable: bool) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::FRAGMENT,
        ty: BindingType::Texture {
            sample: TextureSampleType::Float { filterable },
            dimension: TextureViewDimension::D2,
            multisampled: false,
        },
    }
}

const fn sampler(binding: u32) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::FRAGMENT,
        ty: BindingType::Sampler(SamplerBinding::Filtering),
    }
}

const fn uniform(visibility: u32, words: usize) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding: 0,
        visibility,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: words as u64 * 4,
        },
    }
}

const fn storage(binding: u32, words: usize) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::VERTEX | shader_stage::FRAGMENT,
        ty: BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size: words as u64 * 4,
        },
    }
}

fn whole(binding: u32, buffer: PooledBuffer, size: u64) -> BindEntry {
    BindEntry {
        binding,
        resource: BindingResource::Buffer {
            buffer: buffer.id,
            offset: 0,
            size,
        },
        generation: buffer.generation,
    }
}

/// The groups' entries of the textures `names`, which pass `targets` samples, from binding `first` up. `None` when it
/// does not sample one.
fn sampled<const N: usize>(targets: &PassTargets<'_>, first: u32, names: [&str; N]) -> Option<[BindEntry; N]> {
    let mut out = [BindEntry {
        binding: 0,
        resource: BindingResource::TextureView(render_device::TextureViewId::NULL),
        generation: 0,
    }; N];
    for (at, (entry, name)) in out.iter_mut().zip(names).enumerate() {
        let texture = targets.read(name)?;
        *entry = BindEntry {
            binding: first + at as u32,
            resource: BindingResource::TextureView(texture.view),
            generation: texture.generation,
        };
    }
    Some(out)
}

const PLANE_NAMES: [&str; 4] = [PLANES[0].0, PLANES[1].0, PLANES[2].0, PLANES[3].0];

impl Decals {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;

    /// A key's which, when it is of the layouts held now.
    fn which(&self, key: u32) -> Option<u32> {
        let local = keys::local(key);
        (self.generation != 0 && local >> WHICH_BITS == self.generation)
            .then_some(local & ((1 << WHICH_BITS) - 1))
            .filter(|&which| which != GRAPH)
    }

    /// Asks for the three pipelines; whether all of them are ready.
    fn ready(&mut self, setup: &mut Setup<'_>) -> bool {
        self.slots = [NO_SLOT; 3];
        self.graphs.begin();
        if self.layouts.is_none() || self.epoch != setup.frame.device_epoch {
            return false;
        }
        for (which, slot) in self.slots.iter_mut().enumerate() {
            if let Some(key) = keys::key(Pass::Decals, self.generation << WHICH_BITS | which as u32) {
                *slot = setup.pipelines.request_on(key, NO_SLOT, self.epoch);
            }
        }
        self.graphs.ask(&self.plan.materials, self.generation, self.epoch, setup);
        self.slots
            .iter()
            .all(|&slot| setup.pipelines.state(slot) == Some(KeyState::Ready))
    }

    /// Declares target set `set`'s three passes, in its graph view, at the size of the geometry pass's targets.
    fn declare(graph: &mut GraphState, set: usize, size: Size) -> SetPasses {
        let view = if set == 0 { 0 } else { OwnTargets::view(set) };
        let mut boxes = graph.add_pass(BOXES_PASS);
        boxes.view(view).kind(PassKind::Dbuffer);
        for (name, format, _, _) in PLANES {
            boxes.create(name, TextureDecl::new(format, size));
        }
        for (name, _, clear, _) in PLANES {
            boxes.colour(name, ColorLoad::Clear(clear), true);
        }
        boxes
            .sample(names::GBUFFER_VIEW_DEPTH)
            .sample(names::GBUFFER_NORMAL)
            .uniform(VIEWS)
            .uniform(MATERIALS)
            .storage_read(RECORDS)
            .storage_read(SHOWN);
        let boxes = boxes.id();

        let mut pack = graph.add_pass(PACK_PASS);
        pack.view(view).kind(PassKind::DecalResolve);
        pack.create(PACKED, TextureDecl::new(TextureFormat::Rgba32Uint, size));
        pack.colour(PACKED, ColorLoad::Clear(NEUTRAL.map(f64::from)), true);
        for name in PLANE_NAMES {
            pack.sample(name);
        }
        let pack = pack.id();

        let mut patch = graph.add_pass(PATCH_PASS);
        patch.view(view).kind(PassKind::DecalResolve);
        for (name, of) in PATCHED {
            let format = names::format(of).unwrap_or(TextureFormat::Rgba16Float);
            patch.create(name, TextureDecl::new(format, size));
        }
        for (name, _) in PATCHED {
            // as the geometry pass clears them
            patch.colour(name, ColorLoad::Clear([0.0; 4]), true);
        }
        patch.uniform(VIEWS);
        for name in PLANE_NAMES {
            patch.sample(name);
        }
        for (_, of) in PATCHED {
            patch.sample(of);
        }
        SetPasses {
            boxes,
            pack,
            patch: patch.id(),
        }
    }

    /// Makes the layouts on `device`, a new generation.
    fn attach<D: Device>(&mut self, device: &mut D) -> DeviceResult<()> {
        self.layouts = None;
        let fragment = shader_stage::FRAGMENT;
        let mut make = |label: &str, entries: &[BindGroupLayoutEntry]| {
            device.bind_group_layout_create(&BindGroupLayoutDesc { label, entries })
        };
        let layouts = Layouts {
            boxes: [
                make(
                    "decals/layout/frame",
                    &[
                        uniform(shader_stage::VERTEX | fragment, VIEW_WORDS),
                        storage(1, DECAL_WORDS),
                        storage(2, 2),
                        texture(3, false),
                        texture(4, false),
                    ],
                )?,
                make(
                    "decals/layout/material",
                    &[
                        uniform(fragment, MATERIAL_WORDS),
                        texture(1, true),
                        sampler(2),
                        texture(3, true),
                        sampler(4),
                        texture(5, true),
                        sampler(6),
                    ],
                )?,
            ],
            graph: make("decals/layout/graph", &own::layout_entries())?,
            pack: make(
                "decals/layout/pack",
                &[texture(1, false), texture(2, false), texture(3, false), texture(4, false)],
            )?,
            patch: make(
                "decals/layout/patch",
                &[
                    uniform(fragment, VIEW_WORDS),
                    texture(1, false),
                    texture(2, false),
                    texture(3, false),
                    texture(4, false),
                    texture(5, false),
                    texture(6, false),
                    texture(7, false),
                ],
            )?,
        };
        self.layouts = Some(layouts);
        self.graphs.detach();
        self.epoch = device.epoch();
        self.generation = if self.generation + 1 >= GENERATIONS { 1 } else { self.generation + 1 };
        Ok(())
    }

    /// Writes the frame's records into the buffers the upload pass made, and makes each material's group.
    fn write<D: Device>(&mut self, layouts: &Layouts, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.upload) else {
            return Ok(());
        };
        let buffers = [VIEWS, RECORDS, SHOWN, MATERIALS].map(|name| targets.buffer(name));
        let [Some(views), Some(records), Some(shown), Some(materials)] = buffers else {
            return Ok(());
        };
        self.groups.clear();
        for used in &mut self.plan.materials {
            if used.shader.shader != 0 {
                self.groups.push(self.graphs.group(used, layouts.graph, self.generation, frame));
                continue;
            }
            let mut entries = [whole(0, materials, MATERIAL_WORDS as u64 * 4); 7];
            let mut bound = [false; 3];
            for (which, &handle) in used.textures.iter().enumerate() {
                let map = frame
                    .gpu
                    .material_binding(frame.device, which as u32, handle, used.samplers)?;
                bound[which] = map.textured;
                let binding = 1 + 2 * which;
                entries[binding] = BindEntry {
                    binding: binding as u32,
                    resource: BindingResource::TextureView(map.view),
                    generation: map.generation,
                };
                entries[binding + 1] = BindEntry {
                    binding: binding as u32 + 1,
                    resource: BindingResource::Sampler(map.sampler),
                    generation: self.epoch,
                };
            }
            used.words[MATERIAL_NORMAL_BOUND] = f32::from(u8::from(bound[1])).to_bits();
            let waits = used.textures[0] != 0 && !bound[0];
            self.groups.push(if waits {
                BindGroupId::NULL
            } else {
                frame
                    .gpu
                    .bind_group(frame.device, Label::new(Self::NAME, "group", "material"), layouts.boxes[1], &entries)?
            });
        }
        let device = &mut *frame.device;
        device.buffer_write(records.id, 0, bytes_of(&self.plan.records))?;
        device.buffer_write(shown.id, 0, bytes_of(&self.plan.shown))?;
        self.blocks.clear();
        for view in &self.plan.views {
            block(&mut self.blocks, &view.record);
        }
        device.buffer_write(views.id, 0, bytes_of(&self.blocks))?;
        self.blocks.clear();
        for used in &self.plan.materials {
            block(&mut self.blocks, &used.words);
        }
        device.buffer_write(materials.id, 0, bytes_of(&self.blocks))
    }

    /// Draws set `set`'s boxes into its DBuffer.
    fn draw_boxes<D: Device>(
        &mut self,
        layouts: &Layouts,
        set: usize,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set].boxes) else {
            return Ok(());
        };
        let buffers = [VIEWS, RECORDS, SHOWN].map(|name| targets.buffer(name));
        let (
            [Some(views), Some(records), Some(shown)],
            Some([depth, normal]),
        ) = (buffers, sampled(&targets, 3, [names::GBUFFER_VIEW_DEPTH, names::GBUFFER_NORMAL]))
        else {
            return Ok(());
        };
        let group = frame.gpu.bind_group(
            frame.device,
            Label::new(Self::NAME, "group", "frame"),
            layouts.boxes[0],
            &[
                whole(0, views, VIEW_WORDS as u64 * 4),
                whole(1, records, sized(self.plan.records.len(), DECAL_WORDS * 4)),
                whole(2, shown, sized(self.plan.shown.len(), 8)),
                depth,
                normal,
            ],
        )?;
        self.commands.clear();
        // resolved once a draw, so each draw skipped is counted
        let built_in = frame.pipelines.resolve(self.slots[BOXES as usize]);
        if !built_in.is_null() {
            self.commands.push(PassCommand::SetPipeline(built_in));
            let mut bound = built_in;
            for (at, view) in self.plan.views.iter().enumerate() {
                if view.set != set || view.count == 0 {
                    continue;
                }
                begin_view(&mut self.commands, group, at, view.rect);
                for draw in &self.plan.draws[view.first as usize..(view.first + view.count) as usize] {
                    let graph = self.plan.materials[draw.material as usize].shader.shader != 0;
                    let pipeline = if graph { self.graphs.pipeline(draw.material, frame) } else { built_in };
                    let material = self.groups.get(draw.material as usize).copied().unwrap_or(BindGroupId::NULL);
                    if pipeline.is_null() {
                        continue;
                    }
                    if material.is_null() {
                        if graph {
                            frame.pipelines.skip();
                        }
                        continue;
                    }
                    if pipeline != bound {
                        self.commands.push(PassCommand::SetPipeline(pipeline));
                        bound = pipeline;
                    }
                    self.commands.push(PassCommand::SetBindGroup {
                        index: 1,
                        group: material,
                        // (a registered shader's block is at an offset of its group's own)
                        offset_first: if graph { 0 } else { draw.material },
                        offset_count: u32::from(!graph),
                    });
                    self.commands.push(PassCommand::Draw {
                        first_vertex: 0,
                        vertex_count: BOX_VERTICES,
                        first_instance: draw.first,
                        instance_count: draw.count,
                    });
                }
            }
        }
        self.send(self.sets[set].boxes, BOXES_LABEL, frame, encoder)
    }

    /// Packs set `set`'s DBuffer into its one texel a pixel, over the whole target.
    fn draw_pack<D: Device>(
        &mut self,
        layouts: &Layouts,
        set: usize,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(planes) = frame
            .graph
            .targets(self.sets[set].pack)
            .and_then(|targets| sampled(&targets, 1, PLANE_NAMES))
        else {
            return Ok(());
        };
        let label = Label::new(Self::NAME, "group", "pack");
        let group = frame.gpu.bind_group(frame.device, label, layouts.pack, &planes)?;
        self.commands.clear();
        let pipeline = frame.pipelines.resolve(self.slots[PACK as usize]);
        if !pipeline.is_null() {
            self.commands.push(PassCommand::SetPipeline(pipeline));
            self.commands.push(PassCommand::SetBindGroup {
                index: 0,
                group,
                offset_first: 0,
                offset_count: 0,
            });
            self.commands.push(SCREEN);
        }
        self.send(self.sets[set].pack, PACK_LABEL, frame, encoder)
    }

    /// Writes set `set`'s patched targets: a triangle in each of its views' rectangles, whether or not the view shows a
    /// decal (its own targets, unchanged, where it does not), since a reader reads the set's target whole.
    fn draw_patch<D: Device>(
        &mut self,
        layouts: &Layouts,
        set: usize,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set].patch) else {
            return Ok(());
        };
        let (Some(views), Some([d0, d1, d2, d3]), Some([normal, reflectivity, albedo])) = (
            targets.buffer(VIEWS),
            sampled(&targets, 1, PLANE_NAMES),
            sampled(&targets, 5, PATCHED.map(|(_, of)| of)),
        ) else {
            return Ok(());
        };
        let group = frame.gpu.bind_group(
            frame.device,
            Label::new(Self::NAME, "group", "patch"),
            layouts.patch,
            &[
                whole(0, views, VIEW_WORDS as u64 * 4),
                d0,
                d1,
                d2,
                d3,
                normal,
                reflectivity,
                albedo,
            ],
        )?;
        self.commands.clear();
        let pipeline = frame.pipelines.resolve(self.slots[PATCH as usize]);
        if !pipeline.is_null() {
            self.commands.push(PassCommand::SetPipeline(pipeline));
            for (at, view) in self.plan.views.iter().enumerate() {
                if view.set == set {
                    begin_view(&mut self.commands, group, at, view.rect);
                    self.commands.push(SCREEN);
                }
            }
        }
        self.send(self.sets[set].patch, PATCH_LABEL, frame, encoder)
    }

    /// Records the commands as `pass`'s device pass.
    fn send<D: Device>(
        &self,
        pass: PassId,
        label: &str,
        frame: &mut CoreFrame<'_, D>,
        encoder: EncoderId,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(pass) else {
            return Ok(());
        };
        render_pass(
            frame.device,
            &mut frame.drawn,
            encoder,
            &RenderPassDesc {
                label,
                color: targets.colour,
                depth: None,
                timestamp: Some(timing_tag(frame.frame.settings.frame, Self::PASS_NAME)),
            },
            &self.commands,
            &self.offsets,
        )
    }

    /// Performs the passes of `run`.
    fn draw<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        if run.has(self.upload) {
            if self.layouts.is_none() || self.epoch != frame.device.epoch() {
                self.attach(frame.device)?;
            }
            if let Some(layouts) = self.layouts {
                self.write(&layouts, frame)?;
            }
        }
        let sets = self.sets;
        let runs = |pass: PassId| run.has(pass);
        let Some(layouts) = self
            .layouts
            .filter(|_| sets.iter().any(|set| runs(set.boxes) || runs(set.pack) || runs(set.patch)))
        else {
            return Ok(());
        };
        let encoder = frame.device.encoder_begin(BOXES_LABEL)?;
        let mut drawn = Ok(());
        for (set, passes) in sets.iter().enumerate() {
            if runs(passes.boxes) {
                drawn = drawn.and_then(|()| self.draw_boxes(&layouts, set, frame, encoder));
            }
        }
        for (set, passes) in sets.iter().enumerate() {
            if runs(passes.pack) {
                drawn = drawn.and_then(|()| self.draw_pack(&layouts, set, frame, encoder));
            }
            if runs(passes.patch) {
                drawn = drawn.and_then(|()| self.draw_patch(&layouts, set, frame, encoder));
            }
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = frame.device.submit(encoder);
        drawn.and(sent)
    }
}

/// The triangle that covers a viewport.
const SCREEN: PassCommand = PassCommand::Draw {
    first_vertex: 0,
    vertex_count: 3,
    first_instance: 0,
    instance_count: 1,
};

/// Binds `group` at view `at`'s record, and draws in `rect` from here on.
fn begin_view(commands: &mut Vec<PassCommand>, group: BindGroupId, at: usize, rect: [u32; 4]) {
    let [x, y, width, height] = rect;
    commands.push(PassCommand::SetBindGroup {
        index: 0,
        group,
        offset_first: at as u32,
        offset_count: 1,
    });
    commands.push(PassCommand::SetViewport {
        x: x as f32,
        y: y as f32,
        width: width as f32,
        height: height as f32,
        min_depth: 0.0,
        max_depth: 1.0,
    });
    commands.push(PassCommand::SetScissor { x, y, width, height });
}

/// Adds `words` to `blocks`, filled up to a uniform's stride.
fn block(blocks: &mut Vec<u32>, words: &[u32]) {
    let end = blocks.len() + BLOCK_WORDS;
    blocks.extend_from_slice(words);
    blocks.resize(end, 0);
}

impl Kind for Decals {
    const NAME: &'static str = Pass::Decals.name();
    const KEY: u8 = key::DECALS;
    const PASS_NAME: u32 = pass_name::DECALS;
    const KEYS: Option<u8> = Some(Pass::Decals.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        if capacities.decals == 0 {
            return true;
        }
        let views = capacities.views as usize;
        let materials = (capacities.decals as usize).min((capacities.materials as usize).max(1));
        let blocks = views.max(materials);
        let commands = 1 + views * VIEW_COMMANDS + capacities.decals as usize * views * DRAW_COMMANDS;
        if !(self.plan.reserve(capacities)
            && self.graphs.reserve(materials)
            && room(&mut self.groups, materials)
            && room(&mut self.commands, commands)
            && room(&mut self.blocks, blocks * BLOCK_WORDS)
            && room(&mut self.offsets, blocks))
        {
            return false;
        }
        while self.offsets.len() < blocks {
            self.offsets.push(self.offsets.len() as u32 * UNIFORM_STRIDE);
        }
        true
    }

    fn passes_wanted(&self, before: Pass, graph: &GraphState, frame: &FrameContext) -> usize {
        if before != Self::BEFORE || !plan::any(frame) {
            return 0;
        }
        let sets = super::super::scene::own_targets(frame, graph.surface_size()).count();
        1 + 3 * (1 + sets)
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        self.upload = PassId::NONE;
        self.sets = [NO_PASSES; 1 + MAX_OWN];
        let targets = self.plan.build(setup.frame, setup.graph.surface_size());
        if self.plan.shown.is_empty() {
            return;
        }
        // Persistent, so the pass is a root of the graph: it runs, and makes the layouts, before there is a reader.
        let stride = UNIFORM_STRIDE as usize;
        let mut upload = setup.graph.add_pass(UPLOAD_PASS);
        upload.kind(PassKind::Dbuffer);
        for (name, size, usage) in [
            (VIEWS, sized(self.plan.views.len(), stride), buffer_usage::UNIFORM),
            (RECORDS, sized(self.plan.records.len(), DECAL_WORDS * 4), buffer_usage::STORAGE),
            (SHOWN, sized(self.plan.shown.len(), 8), buffer_usage::STORAGE),
            (MATERIALS, sized(self.plan.materials.len(), stride), buffer_usage::UNIFORM),
        ] {
            upload
                .create_buffer(name, BufferDecl::new(size).usage(usage).persistent())
                .upload(name);
        }
        self.upload = upload.id();
        if !self.ready(setup) {
            // the frame lacks its decals: said as a draw skipped is
            let _ = setup.pipelines.resolve(self.slots[BOXES as usize]);
            return;
        }
        for set in 0..=targets.count() {
            // the geometry pass draws the set (its views are the plan's), so its targets are there
            if self.plan.shows_in(set) {
                let size = if set == 0 {
                    Size::Surface
                } else {
                    let [width, height] = targets.size(set);
                    Size::Fixed { width, height }
                };
                self.sets[set] = Self::declare(setup.graph, set, size);
            }
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        match self.draw(run, frame) {
            Ok(()) => Status::Ok,
            Err(_) => Status::Device,
        }
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        match self.graphs.shader(key, self.generation) {
            // (past the two below)
            Some(shader) => shader.hash() | 2,
            // the two resolves share a module
            None => u64::from(keys::local(key) & ((1 << WHICH_BITS) - 1)).min(1),
        }
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        if let Some(shader) = self.graphs.shader(key, self.generation) {
            graphs::ask_for(&shader, text);
            return true;
        }
        let Some(which) = self.which(key) else {
            return false;
        };
        text.push_str(if which == BOXES { DRAW_SOURCE } else { RESOLVE_SOURCE });
        true
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        if self.graphs.shader(key, self.generation).is_some() {
            // (`Composed` puts the shader's name last)
            return Label::new(Self::NAME, "graph", "none");
        }
        let name = match self.which(key) {
            Some(BOXES) => "dbuffer",
            Some(PACK) => "pack",
            Some(PATCH) => "patch",
            _ => "none",
        };
        Label::new(Self::NAME, "pipeline", name)
    }

    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let graph = self.graphs.shader(key, self.generation).map(|_| GRAPH);
        let (Some(which), Some(layouts)) = (graph.or_else(|| self.which(key)), self.layouts) else {
            return make(&keys::unmade(shader));
        };
        let plain = |format| ColorTarget {
            format,
            blend: None,
            write_mask: 0xf,
        };
        // the triangle over the screen; the boxes are otherwise only in the shader's own stages, faces and blends
        let screen = RenderPipelineDesc {
            label: "ignored",
            vertex_entry: "vertex_screen",
            ..keys::unmade(shader)
        };
        let (boxes, fragment) = if which == GRAPH {
            ([layouts.boxes[0], layouts.graph], FRAGMENT)
        } else {
            (layouts.boxes, "fragment_decal")
        };
        match which {
            BOXES | GRAPH => make(&RenderPipelineDesc {
                vertex_entry: VERTEX,
                fragment_entry: Some(fragment),
                layouts: &boxes,
                // The far faces alone: a box the camera is inside has no near ones. Seen from outside, a corner list
                // of the shader's turns clockwise (`box_corner`; `render-shader/tests/kernels_decals.rs`).
                cull: CullMode::Front,
                front_face: FrontFace::Cw,
                topology: Topology::TriangleList,
                color_targets: &PLANES.map(|(_, format, _, blend)| ColorTarget {
                    blend: Some(blend),
                    ..plain(format)
                }),
                ..screen
            }),
            PACK => make(&RenderPipelineDesc {
                fragment_entry: Some("fragment_pack"),
                layouts: &[layouts.pack],
                color_targets: &[plain(TextureFormat::Rgba32Uint)],
                ..screen
            }),
            _ => make(&RenderPipelineDesc {
                fragment_entry: Some("fragment_patch"),
                layouts: &[layouts.patch],
                color_targets: &PATCHED
                    .map(|(_, of)| plain(names::format(of).unwrap_or(TextureFormat::Rgba16Float))),
                ..screen
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What WebGPU guarantees: eight colour targets, and 32 bytes a sample.
    const TARGETS_MOST: usize = 8;
    const BYTES_MOST: u32 = 32;

    /// The bytes a sample of `formats` as one pass's targets (the specification's "calculating color attachment bytes
    /// per sample").
    fn bytes(formats: &[TextureFormat]) -> u32 {
        formats.iter().fold(0, |sum, format| {
            let (cost, alignment) = format.target_cost().expect("a format that is drawn");
            sum.next_multiple_of(alignment) + cost
        })
    }

    #[test]
    fn every_passs_targets_fit_what_webgpu_guarantees_and_one_resolve_would_not() {
        let planes = PLANES.map(|(_, format, _, _)| format);
        let patched = PATCHED.map(|(_, of)| names::format(of).expect("a shared target"));
        let packed = [TextureFormat::Rgba32Uint];
        for pass in [&planes[..], &packed, &patched] {
            assert!(pass.len() <= TARGETS_MOST);
            assert!(bytes(pass) <= BYTES_MOST, "{pass:?}: {}", bytes(pass));
        }
        assert_eq!(bytes(&planes), 32);
        let one: Vec<_> = packed.into_iter().chain(patched).collect();
        assert!(bytes(&one) > BYTES_MOST, "the resolve is two passes for this");
    }
}
