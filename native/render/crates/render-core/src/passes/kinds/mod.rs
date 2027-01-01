//! The kinds (CM3, seam S0c; ruling R96): **a kind is one source of draws**, and the passes draw what the kinds hand
//! them without knowing which kind a draw is of. Today's two are the per-object meshes ([`objects`]) and the instanced
//! batches ([`instanced`]); the skinned stream, the GPU-culled batches, the clusters, the crowds, the terrain and hair
//! each add a file here and nothing in the pass files (the static blocks add none: "What is not a kind").
//!
//! # What a kind gives
//!
//! - **Draw records** ([`DrawRecord`]), kind-neutral: for a camera view ([`Kind::range_draws`], [`Kind::view_draws`],
//!   into a [`ViewPlan`]: the geometry and colour passes draw them) and for a shadow row
//!   ([`Kind::caster_range_draws`], [`Kind::caster_draws`], into a [`CasterPlan`]: the cascade, spot and point passes
//!   draw them). A record says which buffers, which vertex layout and streams, where the instances come from, a
//!   direct or an indirect draw, the material row, the pipeline key's kind and bits, what may be missing, the
//!   kind's own data buffers ([`data`]) and a sort key.
//! - **Passes of its own**, at any place of the frame ([`Kind::setup`] before each module of
//!   [`super::CORE_FRAME`], [`Kind::execute`] for each run of its passes where the graph's order puts them): a cull
//!   before the geometry pass and a pyramid after it, a skin kernel before the shadow maps. With their pipelines
//!   ([`Kind::KEYS`], the `pipeline_*` methods) and the passes it will declare, told ahead ([`Kind::passes_wanted`]:
//!   the shadow passes budget the graph's room with it).
//! - **Shader chunks** ([`Kind::hooks`]): its vertex stage and fragment pieces, composed into the four templates
//!   behind their hooks (`render_shader::kind`), the vertex buffer its own stream is read from
//!   ([`Kind::stream_layout`]), and the storage buffers its chunks read at bindings 8 to 11 of group 2
//!   ([`Kind::data_layout`], [`data`]).
//!
//! # The table, and how a kind registers
//!
//! The frame's kinds are a **static table**: a list type built with [`kinds!`](crate::kinds), each kind a field of
//! it, every call dispatched at compile time (a kind's `execute` is generic over the device, as every pass's is, and
//! its pipelines are described through closures: neither goes through a `dyn`). [`BuiltIn`] is the engine's table,
//! one line a kind, in the order kinds are asked (below). **Registering a kind is adding its line to [`BuiltIn`]**;
//! nothing else in `passes/` changes.
//!
//! The core frame is generic over the table: `passes::execute_core_frame_with` (and
//! `render_core::frame::execute_frame_with` over it) takes any [`Kinds`], and the engine's own
//! `execute_core_frame` calls it with the [`BuiltIn`] table the passes' state holds. A test supplies its own table
//! the same way: `kinds![MyKind, ..BuiltIn]`-style lists are `And(my_kind, BuiltIn::default())`, reserved with
//! [`Kinds::reserve`] as `passes::reserve` reserves the engine's, and handed to `execute_frame_with`. There is no
//! other path: the engine's table goes through the same function.
//!
//! **Order.** Kinds are asked in table order: the first that claims a range draws it
//! ([`Kind::range_draws`], [`Kind::caster_range_draws`]), so a kind that takes ranges away from the mesh kinds (a
//! GPU-culled batch) sits before them; a view's and a row's further draws, and each place's passes, are declared in
//! table order.
//!
//! # A kind's checklist
//!
//! One file here with a `struct` that implements [`Kind`]; its line in [`BuiltIn`]; its chunk files under
//! `native/render/shaders/kinds/` named by [`Kind::hooks`]; a [`Kind::KEY`] no other kind has, taken by name from
//! [`key`] (0 only for a kind that fills no hook and adds no stream: it then shares the mesh kinds' pipelines); for
//! passes of its own, a range of pipeline keys ([`Kind::KEYS`], a `pipeline::keys::Pass`), the pass name of the same
//! module ([`Kind::PASS_NAME`], `render_abi::tables::pass_name`, which `PassRecord.ts` reports under) and
//! [`Kind::passes_wanted`], which is a promise (a kind that declares more fails the frame, named). Scratch is
//! reserved in [`Kind::reserve`], from `frame_begin`: nothing else of a kind allocates. `tests/kinds_table.rs` holds
//! the table to all of it: the three numberings of one module (its key kind, its key range, its pass name) agree by
//! the module's name.
//!
//! # What is not a kind (seam S0e)
//!
//! - **Static blocks and HLOD proxies** (D24). A block's rows are drawables (`Drawable.block` names its row of table
//!   23), so they are ranges of the batch stage's lists like any other drawable's, and the mesh kinds draw them. What
//!   a block changes is which of its rows are listed and with what fade, and that is the stages' before any kind is
//!   asked: the block's `layer_mask` and a proxy's `fade` into `inst_fade` of its batch's fade twin in `batch/`, a
//!   proxy's `caster_texel` in `casters/`, its occluder role in `occlusion/`. Nothing of it is in a kind's file.
//! - **The LOD crossfade.** One pipeline takes one kind's chunks, so a fade that were a kind could not fade a
//!   skinned mesh or a GPU-culled batch. It is a feature of the templates: a record's variant carries
//!   `GeometryVariant::FADE` (views) or `caster_key::FADE` (casters), whatever its kind, and the instance's record
//!   carries the fade ([`ViewPlan::pack_batch`], or the kind's own instance buffer).
//! - **A mesh's streams** ([`streams`]): one table of slots and locations, bound by the passes from the key's mask.

pub mod arrays;
pub mod data;
mod instanced;
mod mesh;
mod objects;
mod occlusion;
/// The depth pyramid's contract: the names a reader in any kind binds and the layout it finds its texels by.
pub mod pyramid;
pub mod registry;
pub(in crate::passes) mod screen_pass;
pub mod streams;
pub mod tables;

mod cluster_shadow_cull;
mod clusters_early;
mod clusters_late;
pub mod contact_shadows;
mod crowd_animated;
mod crowd_cards;
mod crowd_shadow_cull;
pub(in crate::passes) mod crowds;
/// The decals' DBuffer: the graph names the passes after it read (its packed texel, the patched targets).
pub mod decals;
mod hair_prepass;
mod impostors;
mod instance_cull;
mod skin;
mod terrain;
mod terrain_details;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::{Capacities, Status};
use render_device::{
    Caps, ComputePipelineDesc, Device, RenderPipelineDesc, ShaderId, VertexAttribute,
};

use super::distance_field::DistanceField;
use super::CoreFrame;
use crate::gpu::{Label, PooledBuffer};
use crate::graph::{GraphError, GraphErrorKind, GraphState, PassBuilder, PassId, PassTargets};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::Pipelines;
use crate::FrameContext;

pub use arrays::DrawTextures;
pub use data::DataLayout;
/// The most textures of its own a draw names ([`DrawRecord::with_textures`]).
pub use render_shader::geometry::bind::DRAW_TEXTURES;
pub use render_shader::frame::Shaders;
pub use render_shader::kind::{Hook, Hooks};
pub use tables::{CasterTables, Packing, Tables};

pub use cluster_shadow_cull::ClusterShadowCull;
pub use clusters_early::ClustersEarly;
pub use clusters_late::ClustersLate;
pub use contact_shadows::ContactShadows;
pub use super::virtual_shadows::{Served, VirtualShadows};
pub use crowd_animated::CrowdAnimated;
pub use crowd_cards::CrowdCards;
pub use crowd_shadow_cull::CrowdShadowCull;
pub use crowds::Crowds;
pub use decals::Decals;
pub use hair_prepass::HairPrepass;
pub use impostors::Impostors;
pub use instance_cull::InstanceCull;
pub use instanced::Instanced;
pub use objects::Objects;
pub use occlusion::{asked as ambient_occlusion_asked, AmbientOcclusion};
pub use pyramid::Pyramid;
pub use registry::{HostBuffer, Registry};
pub use skin::Skin;
pub use terrain::Terrain;
pub use terrain_details::TerrainDetails;

/// The key kind of the plain mesh template: no hook filled, no stream beside the layout. The mesh kinds' ([`Objects`],
/// [`Instanced`]), which therefore share their pipelines.
pub const KEY_MESH: u8 = key::MESH;

/// **The key kinds, by name** ([`Kind::KEY`], seam S0e): the number a pipeline's key holds for the kind whose chunks
/// and stream it is built with. One number a kind, never given to another and never changed once a kind draws with
/// it (a key the manager holds keeps its meaning); a kind takes its number here, by name, and nowhere else.
///
/// The engine's kinds have 1 to 31; a kind outside the engine's table (another crate's, a test's) takes
/// [`OUTSIDE_FIRST`](key::OUTSIDE_FIRST) or more. The numbers with no kind in [`BuiltIn`] yet are **reserved** for
/// the task named: its kind's file takes the name, and its line goes into [`BuiltIn`].
pub mod key {
    /// The plain mesh template ([`super::KEY_MESH`]): [`super::Objects`], [`super::Instanced`], and the static
    /// blocks' and HLOD proxies' drawables, which are batches those two draw (the module's notes, "What is not a
    /// kind").
    pub const MESH: u8 = 0;
    /// D14, wave 3: the skinned stream.
    pub const SKIN: u8 = 1;
    /// D8b′, wave 2.
    pub const CLUSTER_SHADOW_CULL: u8 = 2;
    /// D8c′, wave 2.
    pub const CROWD_SHADOW_CULL: u8 = 3;
    /// F25, wave 3: the GPU-culled batches.
    pub const INSTANCE_CULL: u8 = 4;
    /// D8b′, wave 2.
    pub const CLUSTERS_EARLY: u8 = 5;
    /// F25, wave 3 (no draw: the number holds its place).
    pub const PYRAMID: u8 = 6;
    /// D8b′, wave 2.
    pub const CLUSTERS_LATE: u8 = 7;
    /// D8c′, wave 2: the crowds' skinned tiers.
    pub const CROWDS: u8 = 8;
    /// D17a, wave 3.
    pub const TERRAIN: u8 = 9;
    /// D17a, wave 3.
    pub const TERRAIN_DETAILS: u8 = 10;
    /// D18′, wave 2.
    pub const HAIR_PREPASS: u8 = 11;
    /// D14, wave 3: a model's impostor cards (a vertex stage of their own; one kind fills a pipeline's hooks, so a
    /// second vertex stage is a second kind). A kind of draws alone (`impostors.rs`, a stub since seam S0i): no
    /// pass, no range of pipeline keys.
    pub const IMPOSTORS: u8 = 12;
    /// D8c′, wave 2: the crowds' vertex-animated tier (`CROWD_LOD_*` slot 3). A kind of draws alone
    /// (`crowd_animated.rs`): no pass, no range of pipeline keys.
    pub const CROWD_ANIMATED: u8 = 13;
    /// D8c′, wave 2: the crowds' impostor cards (slot 4). A kind of draws alone (`crowd_cards.rs`).
    pub const CROWD_CARDS: u8 = 14;
    /// Reserved for D24, wave 1, **unused by the ruling** (blocks and proxies draw as [`MESH`]): held so that a
    /// block that turns out to need a vertex chunk has a number without a renumbering.
    pub const STATIC_BLOCKS: u8 = 15;
    /// Reserved for D24, wave 1, unused by the ruling, as [`STATIC_BLOCKS`].
    pub const HLOD_PROXIES: u8 = 16;
    /// D15a (CM4): the decals' DBuffer. It draws in passes of its own and hands no record to the scene's (no draw is
    /// keyed by it: the number holds its place, as [`PYRAMID`]'s).
    pub const DECALS: u8 = 17;
    /// D11c (CM4): the ambient occlusion before the opaque pass. No draw is keyed by it, as [`DECALS`].
    pub const AMBIENT_OCCLUSION: u8 = 18;
    /// D11c (CM4): the contact shadows' march. No draw is keyed by it.
    pub const CONTACT_SHADOWS: u8 = 19;
    /// D8b2 (CM4): the virtual shadow maps' pages. No draw is keyed by it.
    pub const VIRTUAL_SHADOWS: u8 = 20;
    /// D8c1 (CM4): the global distance field's merge. No draw is keyed by it.
    pub const DISTANCE_FIELD: u8 = 21;
    /// The first number a kind outside the engine's table takes.
    pub const OUTSIDE_FIRST: u8 = 32;

    /// Every name above with its number: what a table of kinds is checked against.
    pub const RESERVED: [(&str, u8); 22] = [
        ("mesh", MESH),
        ("skin", SKIN),
        ("clusterShadowCull", CLUSTER_SHADOW_CULL),
        ("crowdShadowCull", CROWD_SHADOW_CULL),
        ("instanceCull", INSTANCE_CULL),
        ("clustersEarly", CLUSTERS_EARLY),
        ("pyramid", PYRAMID),
        ("clustersLate", CLUSTERS_LATE),
        ("crowds", CROWDS),
        ("terrain", TERRAIN),
        ("terrainDetails", TERRAIN_DETAILS),
        ("hairPrepass", HAIR_PREPASS),
        ("impostors", IMPOSTORS),
        ("crowdAnimated", CROWD_ANIMATED),
        ("crowdCards", CROWD_CARDS),
        ("staticBlocks", STATIC_BLOCKS),
        ("hlodProxies", HLOD_PROXIES),
        ("decals", DECALS),
        ("ambientOcclusion", AMBIENT_OCCLUSION),
        ("contactShadows", CONTACT_SHADOWS),
        ("virtualShadows", VIRTUAL_SHADOWS),
        ("distanceField", DISTANCE_FIELD),
    ];

    // each number once, in order, below the outside kinds'
    const _: () = {
        let mut at = 0;
        while at < RESERVED.len() {
            assert!(RESERVED[at].1 as usize == at && RESERVED[at].1 < OUTSIDE_FIRST);
            at += 1;
        }
    };
}

/// The raster bits a record states ([`DrawRecord::raster`]).
pub mod raster {
    /// The draw's instances mirror: the front face is turned round.
    pub const MIRRORED: u8 = 1 << 0;
    /// The range has instances that mirror and instances that do not, and this draw takes one of the two (the
    /// template's `vertex_plain`, or with [`MIRRORED`] `vertex_mirrored`).
    pub const SPLIT: u8 = 1 << 1;
    /// The draw's batch crossfades in a twin of its own (`Batch.fade_batch`; no raster state of its own, and no
    /// pipeline key holds the bit): the passes ask for the twin's key beside the draw's, so the first frame of a
    /// fade draws (K60).
    pub const TWIN: u8 = 1 << 6;
    /// **A late record** (task D8b″; no raster state of its own): what the draw draws is known only after passes
    /// that read the depth the geometry pass laid (a cull against the depth pyramid). The geometry pass leaves it
    /// out of its first pass and draws it in a second one over the same targets, which loads them and runs after
    /// the pass named [`super::LATE_AFTER`] (the kind's last pass that fills what the record reads). Every other
    /// pass draws it with the rest, in the order it was given. No pipeline key holds the bit. The kind counts the
    /// second pass of each view it gives late records in among the passes it wants before the colour pass
    /// (`Kind::passes_wanted`): the geometry pass's own count has none.
    pub const LATE: u8 = 1 << 7;
}

/// The graph pass the geometry pass's late pass runs after ([`raster::LATE`]): a kind that gives late records
/// declares, under this name, the last of its passes that fill what those records read (one such pass a frame;
/// today the clusters' late bins). A frame with no pass of the name draws the late records right after the others.
pub const LATE_AFTER: &str = "lateFill";

/// The maps' bit of the base colour texture (`MATERIAL_TEXTURE_BASE_COLOR`): [`DrawRecord::maps`],
/// [`DrawRecord::required`].
pub const BASE_MAP: u8 = 1 << 0;

/// A caster record's variant bits beyond `render_abi`'s `caster_key`: the cutout's UV set is turned by the material's
/// rotation, and the mesh's vertices carry a colour (its bytes are in the vertex buffer's stride).
pub const CASTER_TURN: u16 = 1 << 9;
pub const CASTER_COLOUR: u16 = 1 << 10;

/// The buffers of their own the kinds name in one plan, at most.
pub const BUFFERS_MOST: usize = 64;

/// A buffer of a kind's own, as a record names it: one the kind holds (taken from the GPU context's pool in its own
/// `execute`, alive while the frame draws), or one of the frame graph by name (a pass wrote it this frame; the pass
/// that draws the record declares its read of it and finds it in its targets).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Buffer {
    Pooled(PooledBuffer),
    Graph(&'static str),
}

/// A [`Buffer`]'s place in its plan's list ([`ViewPlan::buffer`], [`CasterPlan::buffer`]); [`BufferSlot::NONE`]: no
/// buffer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BufferSlot(pub u16);

impl BufferSlot {
    pub const NONE: BufferSlot = BufferSlot(0);

    #[inline]
    pub const fn is_none(self) -> bool {
        self.0 == 0
    }
}

/// How a record uses a buffer of its kind's own: what the pass that draws it declares of a graph buffer.
mod buffer_use {
    pub const VERTEX: u8 = 1 << 0;
    pub const INDEX: u8 = 1 << 1;
    /// Read as storage: the instances, and the kind's data.
    pub const STORAGE: u8 = 1 << 2;
    pub const INDIRECT: u8 = 1 << 3;
}

/// The kinds' own buffers of one plan, each once: what the records' [`BufferSlot`]s name.
#[derive(Debug, Default)]
pub struct Buffers {
    list: Vec<Buffer>,
}

impl Buffers {
    /// Takes the list's room ([`BUFFERS_MOST`]): from a pass's `reserve`. False when there is no memory.
    pub fn reserve(&mut self) -> bool {
        self.list
            .try_reserve_exact(BUFFERS_MOST.saturating_sub(self.list.len()))
            .is_ok()
    }

    /// Forgets the frame's buffers.
    pub fn clear(&mut self) {
        self.list.clear();
    }

    /// `buffer`'s slot, added when it is not in the list; [`BufferSlot::NONE`] when the list is full.
    pub fn slot(&mut self, buffer: Buffer) -> BufferSlot {
        if let Some(at) = self.list.iter().position(|held| *held == buffer) {
            return BufferSlot(at as u16 + 1);
        }
        if self.list.len() == self.list.capacity() || self.list.len() >= BUFFERS_MOST {
            return BufferSlot::NONE;
        }
        self.list.push(buffer);
        BufferSlot(self.list.len() as u16)
    }

    /// The buffer of `slot`.
    pub fn get(&self, slot: BufferSlot) -> Option<Buffer> {
        self.list
            .get(usize::from(slot.0).checked_sub(1)?)
            .copied()
    }

    /// Declares, in the pass `builder` declares, the reads of the graph buffers `records` name: a vertex or index
    /// buffer, the instances and the kind's data (read as storage) and the indirect arguments, each name once. What
    /// a pass that draws records adds to its declaration, whichever kinds made them; a pass a kind declared wrote
    /// the buffer earlier in the frame, and the graph orders the two and keeps the writer.
    pub fn declare(&self, builder: &mut PassBuilder<'_>, records: &[DrawRecord]) {
        if self.list.is_empty() {
            return;
        }
        let mut uses = [0u8; BUFFERS_MOST];
        for record in records {
            for (slot, usage) in [
                (record.vertex, buffer_use::VERTEX),
                (record.stream, buffer_use::VERTEX),
                (record.index, buffer_use::INDEX),
                (record.instance_buffers[0], buffer_use::STORAGE),
                (record.instance_buffers[1], buffer_use::STORAGE),
                (record.data[0], buffer_use::STORAGE),
                (record.data[1], buffer_use::STORAGE),
                (record.data[2], buffer_use::STORAGE),
                (record.data[3], buffer_use::STORAGE),
                (record.indirect, buffer_use::INDIRECT),
            ] {
                if let Some(used) = usize::from(slot.0)
                    .checked_sub(1)
                    .and_then(|at| uses.get_mut(at))
                {
                    *used |= usage;
                }
            }
        }
        for (buffer, used) in self.list.iter().zip(uses) {
            let Buffer::Graph(name) = *buffer else {
                continue;
            };
            if used & buffer_use::VERTEX != 0 {
                builder.vertex(name);
            }
            if used & buffer_use::INDEX != 0 {
                builder.index(name);
            }
            if used & buffer_use::STORAGE != 0 {
                builder.storage_read(name);
            }
            if used & buffer_use::INDIRECT != 0 {
                builder.indirect(name);
            }
        }
    }

    /// The device buffer of `slot` for a pass whose targets are `targets`: the kind's own, or the graph's by name
    /// (which the pass declared, [`Self::declare`]). `None` for no slot and for a graph buffer the pass does not use.
    pub fn resolve(&self, slot: BufferSlot, targets: &PassTargets<'_>) -> Option<PooledBuffer> {
        match self.get(slot)? {
            Buffer::Pooled(buffer) => Some(buffer),
            Buffer::Graph(name) => targets.buffer(name),
        }
    }
}

/// Which handedness a range's instances have: bits of [`ViewPlan::pack_range`]'s answer.
pub mod handed {
    /// Some do not mirror.
    pub const PLAIN: u8 = 1;
    /// Some mirror.
    pub const MIRRORED: u8 = 2;
}

/// Whether a matrix (column-major) mirrors: the determinant of its three axes is negative.
#[inline]
pub fn mirrors(m: &[f32; 16]) -> bool {
    let det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5]);
    det < 0.0
}

/// Where a record's vertices and indices are ([`DrawRecord::geometry`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Geometry {
    /// A mesh of the mesh table (`mesh_alloc`, `mesh_commit`): its row and handle.
    Mesh { row: u32, handle: u32 },
    /// The kind's own vertex and index buffers ([`BufferSlot::NONE`] index: not indexed).
    Own {
        vertex: BufferSlot,
        index: BufferSlot,
    },
}

/// Where a record's instances come from ([`DrawRecord::instances`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Instances {
    /// Packed on the CPU into the family's own instance buffers: the scene passes' records
    /// ([`ViewPlan::pack_range`], [`ViewPlan::pack`]), or for a caster entries of the casters stage's instance
    /// streams. `first` and `count` are the draw's.
    Packed { first: u32, count: u32 },
    /// A buffer a GPU pass wrote, bound in place of the family's own: the scene's instance records
    /// (`render_shader::geometry::INSTANCE_STRIDE` bytes each) in the first; for a caster the worlds in the first and
    /// the fades in the second ([`BufferSlot::NONE`]: the pass's own fades).
    Buffers {
        buffers: [BufferSlot; 2],
        first: u32,
        count: u32,
    },
}

/// How a record is drawn ([`DrawRecord::call`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Call {
    /// With the record's index range and instances.
    Direct,
    /// With the arguments the GPU reads at byte `offset` of `buffer` (the first instance they name is 0);
    /// `triangles` is what the kind states the draw draws, every instance counted (`passes::Drawn::indirect`: the
    /// last answered count, or the triangles before the GPU's cull).
    Indirect {
        buffer: BufferSlot,
        offset: u32,
        triangles: u32,
    },
}

/// The material's shader words (layout revision 12: `Material.shader`, `keywords`, `features` and revision 11's
/// `shading_model`): what a draw's pipeline key holds of its material beyond the template's bits, word for word the
/// composer's key (`render_shader::frame`, "A key's words"). The default is the built-in `lit` with nothing on:
/// every row before revision 12, and the key every pass asked for then.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShaderWords {
    /// The material shader's keywords that are on: bit `i` its keyword `i`.
    pub keywords: u64,
    /// The frame's features the material turns on: bit `i` the frame's feature `i`.
    pub features: u64,
    /// The material's shader: 0 the built-in `lit`, else a registered shader's id ([`Kind::shaders`]).
    pub shader: u32,
    /// The shading models the draw shades, bit `id` (the composer's set): 0 the shader's own.
    pub models: u8,
}

impl ShaderWords {
    /// The words of a material row's columns: its `shader`, its `keywords` and `features` (two `u32` each, the low
    /// word first) and its `shading_model` (a `render_abi::tables::shading_model` value). A model the composer has
    /// (1 to 6) is that model's bit; the default (0) and a model that is no composer model (the impostor card's,
    /// which is a kind's chunks, and any value past it) leave the shader's own.
    pub fn of_material(shader: u32, keywords: [u32; 2], features: [u32; 2], shading_model: u8) -> Self {
        let wide = |words: [u32; 2]| u64::from(words[0]) | u64::from(words[1]) << 32;
        let models = match shading_model {
            1..=6 => 1 << shading_model,
            _ => 0,
        };
        ShaderWords {
            keywords: wide(keywords),
            features: wide(features),
            shader,
            models,
        }
    }
}

/// One draw, kind-neutral: what a pass needs to draw it and nothing of the kind that made it. Made with
/// [`DrawRecord::mesh`] or [`DrawRecord::own`] and the `with_*` methods; plain data, 128 bytes.
///
/// **Units and ids.** `mesh_row` is a row of the mesh table and `mesh_handle` its handle (index and generation);
/// `material` a row of the material table (0: the default material; for a caster 0: drawn solid, else the cutout
/// row whose base colour's alpha it tests); `index_start` and `index_count` count indices; `first_instance` and
/// `instances` count instance records of the family's instance source; `layout` is a `mesh_vertex_layout`, `streams`
/// `mesh_streams` bits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrawRecord {
    /// The sort key: unused by the opaque passes, which draw in the order records were given; CM5's sorted queues
    /// read it.
    pub sort: u64,
    /// The material's shader words: in the pipeline's key, so the draw's module is its material's shader's
    /// ([`Self::with_shader`]). The default: the built-in `lit`.
    pub shader: ShaderWords,
    /// The mesh whose buffers the draw reads (vertex buffer 0 and the index buffer); row 0: the kind's own
    /// (`vertex`, `index`).
    pub mesh_row: u32,
    pub mesh_handle: u32,
    pub index_start: u32,
    pub index_count: u32,
    /// Added to each index before the vertex is read (an indexed direct draw): 0 for a mesh of the mesh table; a
    /// kind that keeps many meshes in one vertex buffer of its own names each one's first vertex.
    pub base_vertex: i32,
    pub first_instance: u32,
    pub instances: u32,
    pub material: u32,
    /// **A caster's row of its own bindings** ([`Self::with_own`]; seam S0h): the material row whose own block and
    /// textures (layout revision 12's `Material.values`, `textures`) the caster's group 1 holds, 0 for the pass's
    /// solid or cutout group alone. A caster's `material` is the cutout row it tests or 0, so a solid caster whose
    /// material's shader moves it names its row here. A view's draw binds its `material` row's and leaves this 0.
    pub own: u32,
    /// **The draw's own textures** ([`Self::with_textures`]; seam S0h): handles of the core's texture table (0:
    /// none), bound in group 1 at the material's own texture slots `render_shader::geometry::bind::
    /// DRAW_TEXTURE_SLOTS` (10 and 11: bindings 22 to 25, each with that slot's sampler of the row) in the place
    /// of what the draw's material row names there, in every pass that draws the record. A batch's lightmap
    /// atlas, a crowd's impostor atlas, a cluster's page texture.
    pub textures: [u32; DRAW_TEXTURES],
    /// An indirect draw's byte offset in `indirect` and its stated triangles.
    pub indirect_offset: u32,
    pub triangles: u32,
    /// The kind's own data ([`data`]): the storage buffers its chunks read at bindings 8 to 11 of group 2, in the
    /// order of [`Kind::data_layout`], each one the kind holds or one of the graph. The pass binds them with the
    /// draw's instances; a record that leaves one of its kind's layout unnamed is left out.
    pub data: [BufferSlot; data::MOST],
    /// The kind's own vertex buffer 0 and index buffer (with `mesh_row` 0).
    pub vertex: BufferSlot,
    pub index: BufferSlot,
    /// The kind's own stream beside the mesh's vertices (a skinned stream), laid out as [`Kind::stream_layout`]
    /// says: the last vertex buffer of the draw, after the mesh's streams ([`streams::own_slot`]).
    pub stream: BufferSlot,
    /// The instances' buffers a GPU pass wrote ([`Instances::Buffers`]).
    pub instance_buffers: [BufferSlot; 2],
    /// The indirect arguments' buffer ([`Call::Indirect`]).
    pub indirect: BufferSlot,
    /// The layout of vertex buffer 0 (`mesh_vertex_layout`, one of eight).
    pub layout: u16,
    /// The streams the draw reads beside it (`mesh_streams` bits): in the pipeline's key. The passes bind the
    /// mesh's vertex-buffer streams it names ([`streams::VERTEX_BUFFERS`]), each at its slot, from the mesh's
    /// committed geometry; the other bits bind nothing (a kernel reads those streams as storage) and tell the
    /// kind's [`Kind::stream_layout`] what its own stream holds. A record of buffers of its kind's own names no
    /// vertex-buffer stream.
    pub streams: u16,
    /// The template's variant bits the kind states: for a view the geometry template's but the maps
    /// (`GeometryVariant`); for a shadow row the caster's (`caster_key`'s mesh and material bits, [`CASTER_TURN`],
    /// [`CASTER_COLOUR`]). The pass adds its own (the maps bound, the view's, its options).
    pub variant: u16,
    /// The pipeline key's kind ([`Kind::KEY`]): whose chunks fill the template's hooks.
    pub kind: u8,
    /// [`raster`] bits.
    pub raster: u8,
    /// The maps the draw is planned with (bit `t`: material texture `t` bound).
    pub maps: u8,
    /// **The fallback.** The maps the draw cannot be drawn without ([`BASE_MAP`] for a cutout that reads its alpha
    /// from its base colour): until they are bound the draw is skipped and counted. The other maps of `maps` may be
    /// missing: the draw is then drawn with the pipeline of `required` alone (the white fallback bound in their
    /// place), and a pass asks for that pipeline beside the planned one.
    pub required: u8,
    /// The index buffer holds 32-bit indices (16-bit otherwise).
    pub index_u32: bool,
}

impl DrawRecord {
    /// A draw of mesh `row` (handle `handle`), of kind `kind`: a direct draw of no index and no instance yet.
    pub fn mesh(kind: u8, row: u32, handle: u32) -> Self {
        DrawRecord {
            kind,
            mesh_row: row,
            mesh_handle: handle,
            ..DrawRecord::default()
        }
    }

    /// A draw of the kind's own buffers (`index` [`BufferSlot::NONE`]: not indexed).
    pub fn own(kind: u8, vertex: BufferSlot, index: BufferSlot) -> Self {
        DrawRecord {
            kind,
            vertex,
            index,
            ..DrawRecord::default()
        }
    }

    /// The vertex layout, the streams beside it, and whether the indices are 32-bit.
    pub fn with_vertices(mut self, layout: u16, streams: u16, index_u32: bool) -> Self {
        (self.layout, self.streams, self.index_u32) = (layout, streams, index_u32);
        self
    }

    /// The index range (or, not indexed, the vertex range).
    pub fn with_indices(mut self, start: u32, count: u32) -> Self {
        (self.index_start, self.index_count) = (start, count);
        self
    }

    /// The first vertex of an indexed draw's mesh in its vertex buffer.
    pub fn with_base_vertex(mut self, base_vertex: i32) -> Self {
        self.base_vertex = base_vertex;
        self
    }

    /// The kind's own stream (the draw's last vertex buffer).
    pub fn with_stream(mut self, stream: BufferSlot) -> Self {
        self.stream = stream;
        self
    }

    /// Where the instances come from.
    pub fn with_instances(mut self, instances: Instances) -> Self {
        match instances {
            Instances::Packed { first, count } => {
                self.instance_buffers = [BufferSlot::NONE; 2];
                (self.first_instance, self.instances) = (first, count);
            }
            Instances::Buffers {
                buffers,
                first,
                count,
            } => {
                self.instance_buffers = buffers;
                (self.first_instance, self.instances) = (first, count);
            }
        }
        self
    }

    /// A direct or an indirect draw.
    pub fn with_call(mut self, call: Call) -> Self {
        match call {
            Call::Direct => {
                self.indirect = BufferSlot::NONE;
                (self.indirect_offset, self.triangles) = (0, 0);
            }
            Call::Indirect {
                buffer,
                offset,
                triangles,
            } => {
                self.indirect = buffer;
                (self.indirect_offset, self.triangles) = (offset, triangles);
            }
        }
        self
    }

    /// The material row, the template's variant bits and the raster bits.
    pub fn with_surface(mut self, material: u32, variant: u16, raster: u8) -> Self {
        (self.material, self.variant, self.raster) = (material, variant, raster);
        self
    }

    /// The material's shader words ([`ShaderWords::of_material`] of the draw's material row; for a caster the row
    /// it is cast with, whether or not it is drawn solid).
    pub fn with_shader(mut self, shader: ShaderWords) -> Self {
        self.shader = shader;
        self
    }

    /// A caster's row of its own bindings ([`Self::own`]): the row it is cast with, when that row's shader words
    /// are not the built-in's.
    pub fn with_own(mut self, row: u32) -> Self {
        self.own = row;
        self
    }

    /// The draw's own textures ([`Self::textures`]): at most [`DRAW_TEXTURES`] handles of the core's texture
    /// table, 0 for none. **A record a texture short is left out**: one that names a texture that is not bound
    /// (not whole yet, or freed) is not drawn in any pass, counted with the skipped draws, and named in the
    /// registry's refusals; it draws from the frame the texture is whole. A record that names none binds what its
    /// material row has in those slots (the white fallback when that names none either).
    pub fn with_textures(mut self, textures: [u32; DRAW_TEXTURES]) -> Self {
        self.textures = textures;
        self
    }

    /// The maps planned and those the draw cannot do without (the fallback).
    pub fn with_maps(mut self, maps: u8, required: u8) -> Self {
        (self.maps, self.required) = (maps, required);
        self
    }

    /// The kind's own data buffers, in the order of its layout ([`Kind::data_layout`]): the first
    /// [`data::MOST`] of `buffers`, the rest none.
    pub fn with_data(mut self, buffers: &[BufferSlot]) -> Self {
        self.data = [BufferSlot::NONE; data::MOST];
        for (slot, buffer) in self.data.iter_mut().zip(buffers) {
            *slot = *buffer;
        }
        self
    }

    /// The sort key.
    pub fn with_order(mut self, sort: u64) -> Self {
        self.sort = sort;
        self
    }

    /// Where the vertices and indices are.
    pub fn geometry(&self) -> Geometry {
        if self.mesh_row != 0 {
            Geometry::Mesh {
                row: self.mesh_row,
                handle: self.mesh_handle,
            }
        } else {
            Geometry::Own {
                vertex: self.vertex,
                index: self.index,
            }
        }
    }

    /// Where the instances come from.
    pub fn instances(&self) -> Instances {
        if self.instance_buffers[0].is_none() {
            Instances::Packed {
                first: self.first_instance,
                count: self.instances,
            }
        } else {
            Instances::Buffers {
                buffers: self.instance_buffers,
                first: self.first_instance,
                count: self.instances,
            }
        }
    }

    /// How it is drawn.
    pub fn call(&self) -> Call {
        if self.indirect.is_none() {
            Call::Direct
        } else {
            Call::Indirect {
                buffer: self.indirect,
                offset: self.indirect_offset,
                triangles: self.triangles,
            }
        }
    }

    /// Whether the planned maps are more than the fallback's: the pass asks for the fallback's pipeline too.
    pub fn has_fallback(&self) -> bool {
        self.maps != self.required
    }
}

/// One range of a pass row's list: a batch and its entries of the instance streams (the batch stage's for a view,
/// the casters stage's for a shadow row).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Range {
    /// The range's row in its list.
    pub index: u32,
    /// The batch's row.
    pub batch: u32,
    /// The batch's `batch_flags`.
    pub flags: u16,
    /// The first entry of the instance streams, and how many.
    pub first: u32,
    pub count: u32,
}

/// What the kinds plan one camera view's draws into (the scene passes' shared plan, `passes/scene.rs`): the view,
/// the tables, and the plan's lists through its methods (`push`, `pack_range`, `pack`, `maps`, `buffer`, defined
/// beside the state they write).
pub struct ViewPlan<'a> {
    pub frame: &'a FrameContext,
    pub tables: &'a Tables<'a>,
    /// The geometry pass row and its view row.
    pub pass: usize,
    pub view: usize,
    /// The view's bit of the drawables' `vis_mask`; 0: the view has none, and every instance is drawn.
    pub bit: u32,
    pub(in crate::passes) scene: &'a mut super::scene::SceneState,
}

/// What the kinds plan one shadow row's casters into (a cascade, a spot map, a point face): the row, the tables, and
/// the pass's list.
pub struct CasterPlan<'a> {
    pub frame: &'a FrameContext,
    pub tables: &'a CasterTables<'a>,
    /// The pass row and its cascade view row.
    pub row: usize,
    pub view: usize,
    /// **The pass's instance base** (the review's K41): the entry of the casters stage's instance streams the pass
    /// uploads its own instances from. A record whose instances are the pass's ([`Instances::Packed`]) names its
    /// first by the entry, and the pass counts it from this base: such a draw's instance `i` is entry
    /// `instance_base + i`. A kind that keeps a value an entry of its own (the skin kind's first vertices) keeps it
    /// at the entry less the base, and needs no copy of the instances to count from 0. The base is one for every
    /// row of a pass, and may be another in another pass (the cascades' and the local maps').
    pub instance_base: u32,
    pub(in crate::passes) records: &'a mut Vec<DrawRecord>,
    pub(in crate::passes) buffers: &'a mut Buffers,
    /// The records the list had no room for.
    pub(in crate::passes) left_out: u32,
}

impl CasterPlan<'_> {
    /// Adds a caster's record. False when the frame's list is full: the caster is left out and counted, the pass says
    /// so, and tells the shadow plan to draw the row's layer again, so a kind need do nothing with the answer.
    pub fn push(&mut self, record: DrawRecord) -> bool {
        if self.is_full() {
            self.left_out += 1;
            return false;
        }
        self.records.push(record);
        true
    }

    /// Whether the list has no room left.
    pub fn is_full(&self) -> bool {
        self.records.len() == self.records.capacity()
    }

    /// The slot of a buffer of the kind's own, for a record to name.
    pub fn buffer(&mut self, buffer: Buffer) -> BufferSlot {
        self.buffers.slot(buffer)
    }
}

/// What a kind's `setup` declares with: the graph, the frame, and the pipeline manager to ask its keys of.
pub struct Setup<'a> {
    pub graph: &'a mut GraphState,
    pub frame: &'a FrameContext,
    pub pipelines: &'a mut Pipelines,
    /// The host's buffers given for this frame ([`Kinds::host_buffers`]), wherever in the table the kind that holds
    /// them is; empty when none holds any. A kind resolves the handles it holds here, at setup, and keeps what it
    /// resolved for the frame.
    pub host: &'a [HostBuffer],
    /// The lights that have a channel of the contact shadows this frame.
    pub contact: contact_shadows::Channels,
    /// What the frame's device has: a spec that needs more is refused before it declares anything.
    pub caps: Caps,
}

/// A run: consecutive passes of the graph's order that one module (or one kind) declared, which its `execute`
/// performs now (the dispatcher's rule, `passes/mod.rs`).
#[derive(Clone, Copy, Debug)]
pub struct Run<'a> {
    /// The run's passes, in the order they run.
    pub passes: &'a [PassId],
    /// The module's first run of the frame: what it does once a frame (its uploads) it does now.
    pub first: bool,
}

impl Run<'_> {
    /// Whether `pass` runs in this run.
    pub fn has(&self, pass: PassId) -> bool {
        self.passes.contains(&pass)
    }
}

/// The vertex buffer a kind's own stream is read from ([`DrawRecord::stream`]; the draw's last vertex buffer,
/// [`streams::own_slot`]): its stride and its attributes, at the locations the kind's `VertexInputs` chunk declares,
/// which are in the kinds' band ([`streams::location::KIND_FIRST`] to `KIND_MOST`, 8 to 15: the locations under it
/// are the mesh's). `stride` 0: the kind reads no buffer of its own.
#[derive(Clone, Copy, Debug)]
pub struct StreamLayout {
    pub stride: u32,
    pub attributes: [VertexAttribute; 4],
    pub count: u8,
    /// Slot 0 is one vertex that every corner reads (a stride of 0 in the pipeline), wherever a draw starts: of a
    /// kind whose chunk makes its vertices from the vertex index, and whose buffer at slot 0 only fills the
    /// template's inputs. The buffer is [`streams::one_vertex`]'s, whatever the kind draws.
    pub slot_0_constant: bool,
}

impl StreamLayout {
    /// No stream.
    pub const NONE: StreamLayout = StreamLayout {
        stride: 0,
        attributes: [VertexAttribute {
            location: 0,
            format: render_device::VertexFormat::Float32x3,
            offset: 0,
        }; 4],
        count: 0,
        slot_0_constant: false,
    };

    /// No stream, and slot 0 the one vertex every corner reads ([`Self::slot_0_constant`]).
    pub const ONE_VERTEX: StreamLayout = StreamLayout {
        slot_0_constant: true,
        ..StreamLayout::NONE
    };

    /// The attributes.
    pub fn attributes(&self) -> &[VertexAttribute] {
        &self.attributes[..usize::from(self.count).min(4)]
    }
}

/// One source of draws (the module's notes). Every method has a default that does nothing, so a kind's file holds
/// only what the kind has.
pub trait Kind {
    /// The kind's name: the feature part of its labels.
    const NAME: &'static str;
    /// The pipeline key's kind of its draws ([`DrawRecord::kind`]): which hooks and stream a pipeline is built with.
    /// [`KEY_MESH`] for a kind that fills none.
    const KEY: u8 = KEY_MESH;
    /// The range of pipeline keys its own passes' pipelines are in (a `pipeline::keys::Pass` id, or a number from
    /// `keys::FIRST_FREE_ID` on for a kind outside the engine's table); `None`: it has no pipeline of its own.
    const KEYS: Option<u8> = None;
    /// The name the timings of its own passes are reported under (`render_abi::tables::pass_name`, which the host
    /// reads back as `core / <NAME>`): the tag it gives its device passes (`passes::timing_tag`). 0: it has no pass
    /// of its own.
    const PASS_NAME: u32 = 0;

    /// Grows the kind's scratch to `capacities` (from `frame_begin`): the only place it allocates. False when there
    /// is no memory.
    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        true
    }

    /// The graph passes the kind will declare this frame in its `setup` before `before`, at most: what the shadow
    /// passes leave of the graph's room for the modules after them. **A kind that declares more there than this
    /// says fails the frame** with the graph's error `TooMany` naming the kind ([`Self::NAME`]) and
    /// `passes_wanted`, whether or not the graph had the room (the pass that would run out is whichever comes last,
    /// in another module's file).
    fn passes_wanted(&self, _before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        0
    }

    /// Declares the kind's passes that sit before module `before`'s (called once for each module of
    /// `passes::CORE_FRAME`, in that order, before that module's own `setup`), and asks for their pipeline keys. A
    /// pass that names no kind and no phase runs where the pass declared before it does, so it runs before
    /// `before`'s.
    fn setup(&mut self, _before: Pass, _setup: &mut Setup<'_>) {}

    /// Performs the passes of `run` (some of those the kind declared, consecutive in the graph's order).
    fn execute<D: Device>(&mut self, _run: &Run<'_>, _frame: &mut CoreFrame<'_, D>) -> Status {
        Status::Ok
    }

    /// The draws of one range of a view's list, when the range is the kind's: true when it claimed it (whether or
    /// not it drew anything), and no later kind is asked.
    fn range_draws(&mut self, _range: &Range, _plan: &mut ViewPlan<'_>) -> bool {
        false
    }

    /// The kind's draws in a view beyond the batch stage's ranges, after them.
    fn view_draws(&mut self, _plan: &mut ViewPlan<'_>) {}

    /// The casters of one range of a shadow row's list, when the range is the kind's (as [`Self::range_draws`]).
    fn caster_range_draws(&mut self, _range: &Range, _plan: &mut CasterPlan<'_>) -> bool {
        false
    }

    /// The kind's casters in a shadow row beyond the casters stage's ranges, after them.
    fn caster_draws(&mut self, _plan: &mut CasterPlan<'_>) {}

    /// The kind's chunks, by hook: composed into the templates of the pipelines of its draws.
    fn hooks(&self) -> Hooks {
        Hooks::NONE
    }

    /// What the frame composes from beside the templates and the kinds' chunks, when this kind holds it: the
    /// registered material shaders (a shader graph's, a shader asset's), the frame's features and the plugins' code
    /// (`render_shader::frame::Shaders`). `None` (the default): this kind holds none. **One kind of a table
    /// answers** (the first, [`Kinds::shaders`]): the lists are the frame's, append-only while it draws (a shader's
    /// id and a feature's bit keep their meaning), and they are borrowed, so giving them allocates nothing.
    fn shaders(&self) -> Option<Shaders<'_>> {
        None
    }

    /// The host's buffers given for this frame, when this kind holds them ([`Registry`]): what a pass that binds a
    /// material's own block (`Material.values`) looks its handle up in. `None` (the default): it holds none.
    fn host_buffers(&self) -> Option<&[HostBuffer]> {
        None
    }

    /// The World's distance field, when this kind keeps it: what lights the World through it
    /// (`passes::global_illumination`) follows its merge. `None` (the default): it does not.
    fn distance_field(&mut self) -> Option<&mut DistanceField> {
        None
    }

    /// Takes `count` refusals, the last of them `what` in words that name what was refused and why (a material
    /// row's own binding that is not there, a registration). True when this kind keeps them ([`Registry`]: the
    /// host reads the count and the last one's words); false (the default): it does not.
    fn refuse(&mut self, _count: u32, _what: core::fmt::Arguments<'_>) -> bool {
        false
    }

    /// The vertex buffer of the kind's own stream, for a draw with the stream mask `streams`, and whether slot 0 is
    /// one vertex for every corner ([`StreamLayout::slot_0_constant`]).
    fn stream_layout(&self, _streams: u16) -> StreamLayout {
        StreamLayout::NONE
    }

    /// The storage buffers the kind's chunks read at bindings 8 to 11 of group 2 ([`data`]): how many, and which
    /// the fragment stage reads too. Every pipeline of its draws is built with it, in every pass, and its records
    /// name the buffers ([`DrawRecord::with_data`]). It never changes while the kind draws. **A layout past the
    /// limit fails the frame** with the graph's error `TooMany` naming the kind ([`Self::NAME`]) and `data_layout`.
    fn data_layout(&self) -> DataLayout {
        DataLayout::NONE
    }

    /// Which of the two textures of their own its draws name ([`DrawRecord::with_textures`]; slots 10 and 11) are
    /// 2D arrays ([`arrays`]; CM3's seam S0i): every pipeline of its draws is built with them as arrays in group 1,
    /// in every pass, and its chunks declare them (`texture_2d_array<f32>`). It never changes while the kind draws.
    /// Of two kinds of one [`Self::KEY`] the first in the table states it, as for its hooks.
    fn draw_textures(&self) -> DrawTextures {
        DrawTextures::PLAIN
    }

    /// The kind's own pipelines ([`Self::KEYS`]), as `pipeline::PipelineSource` has them.
    fn pipeline_module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn pipeline_module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn pipeline_label(&self, _key: u32) -> Label<'_> {
        Label::new(Self::NAME, "none", "none")
    }

    fn pipeline_describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&keys::unmade(shader))
    }

    fn pipeline_is_compute(&self, _key: u32) -> bool {
        false
    }

    fn pipeline_describe_compute<R>(
        &self,
        _key: u32,
        _shader: ShaderId,
        _make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        None
    }
}

/// A kind's passes at one place, as the dispatcher keeps them: which kind of the table, and the graph passes it
/// declared there.
#[derive(Clone, Copy, Debug, Default)]
pub struct Owner {
    /// The kind's place in the table.
    pub kind: u16,
    pub span: crate::graph::PassSpan,
}

/// The owners the dispatcher keeps at most: every kind at every place.
pub const OWNERS_MOST: usize = 128;

/// The list of [`Owner`]s a frame's kinds declared passes as.
#[derive(Debug)]
pub struct Owners {
    pub(in crate::passes) list: [Owner; OWNERS_MOST],
    pub(in crate::passes) count: usize,
}

impl Default for Owners {
    fn default() -> Self {
        Owners {
            list: [Owner::default(); OWNERS_MOST],
            count: 0,
        }
    }
}

impl Owners {
    fn push(&mut self, owner: Owner) {
        if !owner.span.is_empty() && self.count < OWNERS_MOST {
            self.list[self.count] = owner;
            self.count += 1;
        }
    }

    /// The owners.
    pub fn as_slice(&self) -> &[Owner] {
        &self.list[..self.count]
    }
}

/// A table of kinds (the module's notes): what the core frame is generic over. Implemented by [`End`] (no kind) and
/// [`And`] (a kind, then the rest), which [`kinds!`](crate::kinds) builds; every method asks the kinds in table
/// order. `at` and `base` count kinds from the table's first.
pub trait Kinds {
    /// How many kinds the table holds.
    const COUNT: usize;

    fn reserve(&mut self, capacities: &Capacities) -> bool;
    fn passes_wanted(&self, before: Pass, graph: &GraphState, frame: &FrameContext) -> usize;
    /// Each kind's `setup` before `before`, its passes kept in `owners`.
    fn setup(&mut self, base: usize, before: Pass, setup: &mut Setup<'_>, owners: &mut Owners);
    /// Kind `at`'s `execute`.
    fn execute<D: Device>(
        &mut self,
        at: usize,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> Status;
    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool;
    fn view_draws(&mut self, plan: &mut ViewPlan<'_>);
    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool;
    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>);
    /// The chunks of the kind whose key kind is `key` (the first in the table); none for a key kind no kind has.
    fn hooks(&self, key: u8) -> Hooks;
    /// What the frame composes from beside the templates and the kinds' chunks ([`Kind::shaders`]): the first
    /// kind's that holds any, else the built-in shaders alone. A draw whose material names a shader, a keyword or a
    /// feature these do not hold has no module (`passes::shader_key`), so no pipeline: it is not drawn, and its key
    /// is counted with the pipelines that failed.
    fn shaders(&self) -> Shaders<'_>;
    /// The host's buffers given for this frame ([`Kind::host_buffers`]): the first kind's that holds them, else
    /// none.
    fn host_buffers(&self) -> &[HostBuffer];
    /// The World's distance field: the first kind's that keeps it ([`Kind::distance_field`]), else none.
    fn distance_field(&mut self) -> Option<&mut DistanceField> {
        None
    }
    /// Hands `count` refusals to the first kind that keeps them ([`Kind::refuse`]); a table with none drops them.
    fn refuse(&mut self, count: u32, what: core::fmt::Arguments<'_>);
    /// That kind's stream layout.
    fn stream_layout(&self, key: u8, streams: u16) -> StreamLayout;
    /// Each kind's key kind and data layout ([`Kind::data_layout`]), in table order.
    fn each_data(&self, each: &mut impl FnMut(u8, DataLayout));
    /// Each kind's key kind and which of its draws' own textures are arrays ([`Kind::draw_textures`]), in table
    /// order.
    fn each_draw_textures(&self, each: &mut impl FnMut(u8, DrawTextures));
    /// Whether a kind's own pipelines are in key range `range`.
    fn owns(&self, range: u8) -> bool;
    fn pipeline_module_key(&self, key: u32) -> u64;
    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool;
    fn pipeline_label(&self, key: u32) -> Label<'_>;
    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R;
    fn pipeline_is_compute(&self, key: u32) -> bool;
    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R>;
}

/// The table's end: no kind.
#[derive(Clone, Copy, Debug, Default)]
pub struct End;

/// A kind, then the rest of the table.
#[derive(Clone, Copy, Debug, Default)]
pub struct And<K, Rest>(pub K, pub Rest);

impl Kinds for End {
    const COUNT: usize = 0;

    fn reserve(&mut self, _capacities: &Capacities) -> bool {
        true
    }
    fn passes_wanted(&self, _before: Pass, _graph: &GraphState, _frame: &FrameContext) -> usize {
        0
    }
    fn setup(&mut self, _base: usize, _before: Pass, _setup: &mut Setup<'_>, _owners: &mut Owners) {
    }
    fn execute<D: Device>(
        &mut self,
        _at: usize,
        _run: &Run<'_>,
        _frame: &mut CoreFrame<'_, D>,
    ) -> Status {
        Status::Ok
    }
    fn range_draws(&mut self, _range: &Range, _plan: &mut ViewPlan<'_>) -> bool {
        false
    }
    fn view_draws(&mut self, _plan: &mut ViewPlan<'_>) {}
    fn caster_range_draws(&mut self, _range: &Range, _plan: &mut CasterPlan<'_>) -> bool {
        false
    }
    fn caster_draws(&mut self, _plan: &mut CasterPlan<'_>) {}
    fn hooks(&self, _key: u8) -> Hooks {
        Hooks::NONE
    }
    fn shaders(&self) -> Shaders<'_> {
        Shaders::BUILTIN
    }
    fn host_buffers(&self) -> &[HostBuffer] {
        &[]
    }
    fn refuse(&mut self, _count: u32, _what: core::fmt::Arguments<'_>) {}
    fn stream_layout(&self, _key: u8, _streams: u16) -> StreamLayout {
        StreamLayout::NONE
    }
    fn each_data(&self, _each: &mut impl FnMut(u8, DataLayout)) {}
    fn each_draw_textures(&self, _each: &mut impl FnMut(u8, DrawTextures)) {}
    fn owns(&self, _range: u8) -> bool {
        false
    }
    fn pipeline_module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }
    fn pipeline_module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }
    fn pipeline_label(&self, key: u32) -> Label<'_> {
        match keys::pass_of(key) {
            Some(pass) => Label::new(pass.name(), "none", "none"),
            None => Label::new("frame", "unrouted", "none"),
        }
    }
    fn pipeline_describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&keys::unmade(shader))
    }
    fn pipeline_is_compute(&self, _key: u32) -> bool {
        false
    }
    fn pipeline_describe_compute<R>(
        &self,
        _key: u32,
        _shader: ShaderId,
        _make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        None
    }
}

impl<K: Kind, Rest: Kinds> Kinds for And<K, Rest> {
    const COUNT: usize = 1 + Rest::COUNT;

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        self.0.reserve(capacities) && self.1.reserve(capacities)
    }
    fn passes_wanted(&self, before: Pass, graph: &GraphState, frame: &FrameContext) -> usize {
        self.0.passes_wanted(before, graph, frame) + self.1.passes_wanted(before, graph, frame)
    }
    fn setup(&mut self, base: usize, before: Pass, setup: &mut Setup<'_>, owners: &mut Owners) {
        let mark = setup.graph.mark();
        self.0.setup(before, setup);
        let span = setup.graph.since(mark);
        // what the kind said it would declare here is what the shadow passes left it room for: more is the kind's
        // error, said of the kind and not of whichever pass the graph then has no room for
        if span.len() > self.0.passes_wanted(before, setup.graph, setup.frame) {
            setup.graph.refuse(GraphError {
                kind: GraphErrorKind::TooMany,
                pass: K::NAME,
                resource: "passes_wanted",
            });
        }
        // a kind's data past the limit (`data`): no pass binds it, and the frame says whose it is
        if !self.0.data_layout().fits() {
            setup.graph.refuse(GraphError {
                kind: GraphErrorKind::TooMany,
                pass: K::NAME,
                resource: "data_layout",
            });
        }
        // a later kind of the same key kind that states other data: the layouts go by key kind and this kind's wins
        // (`data`), so the later kind's records would name another number of buffers and be left out uncounted
        let mine = self.0.data_layout();
        let mut clash = false;
        self.1.each_data(&mut |key, layout| clash |= key == K::KEY && layout != mine);
        if clash {
            setup.graph.refuse(GraphError {
                kind: GraphErrorKind::UsedTwice,
                pass: K::NAME,
                resource: "data_layout",
            });
        }
        owners.push(Owner {
            kind: base as u16,
            span,
        });
        self.1.setup(base + 1, before, setup, owners);
    }
    fn execute<D: Device>(
        &mut self,
        at: usize,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> Status {
        if at == 0 {
            self.0.execute(run, frame)
        } else {
            self.1.execute(at - 1, run, frame)
        }
    }
    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        self.0.range_draws(range, plan) || self.1.range_draws(range, plan)
    }
    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        self.0.view_draws(plan);
        self.1.view_draws(plan);
    }
    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        self.0.caster_range_draws(range, plan) || self.1.caster_range_draws(range, plan)
    }
    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        self.0.caster_draws(plan);
        self.1.caster_draws(plan);
    }
    fn hooks(&self, key: u8) -> Hooks {
        if K::KEY == key {
            self.0.hooks()
        } else {
            self.1.hooks(key)
        }
    }
    fn shaders(&self) -> Shaders<'_> {
        match self.0.shaders() {
            Some(shaders) => shaders,
            None => self.1.shaders(),
        }
    }
    fn host_buffers(&self) -> &[HostBuffer] {
        match self.0.host_buffers() {
            Some(buffers) => buffers,
            None => self.1.host_buffers(),
        }
    }
    fn distance_field(&mut self) -> Option<&mut DistanceField> {
        self.0.distance_field().or_else(|| self.1.distance_field())
    }
    fn refuse(&mut self, count: u32, what: core::fmt::Arguments<'_>) {
        if !self.0.refuse(count, what) {
            self.1.refuse(count, what);
        }
    }
    fn stream_layout(&self, key: u8, streams: u16) -> StreamLayout {
        if K::KEY == key {
            self.0.stream_layout(streams)
        } else {
            self.1.stream_layout(key, streams)
        }
    }
    fn each_data(&self, each: &mut impl FnMut(u8, DataLayout)) {
        each(K::KEY, self.0.data_layout());
        self.1.each_data(each);
    }
    fn each_draw_textures(&self, each: &mut impl FnMut(u8, DrawTextures)) {
        each(K::KEY, self.0.draw_textures());
        self.1.each_draw_textures(each);
    }
    fn owns(&self, range: u8) -> bool {
        K::KEYS == Some(range) || self.1.owns(range)
    }
    fn pipeline_module_key(&self, key: u32) -> u64 {
        if K::KEYS == Some(keys::range_of(key)) {
            self.0.pipeline_module_key(key)
        } else {
            self.1.pipeline_module_key(key)
        }
    }
    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        if K::KEYS == Some(keys::range_of(key)) {
            self.0.pipeline_module_text(key, text)
        } else {
            self.1.pipeline_module_text(key, text)
        }
    }
    fn pipeline_label(&self, key: u32) -> Label<'_> {
        if K::KEYS == Some(keys::range_of(key)) {
            self.0.pipeline_label(key)
        } else {
            self.1.pipeline_label(key)
        }
    }
    fn pipeline_describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        if K::KEYS == Some(keys::range_of(key)) {
            self.0.pipeline_describe(key, shader, make)
        } else {
            self.1.pipeline_describe(key, shader, make)
        }
    }
    fn pipeline_is_compute(&self, key: u32) -> bool {
        if K::KEYS == Some(keys::range_of(key)) {
            self.0.pipeline_is_compute(key)
        } else {
            self.1.pipeline_is_compute(key)
        }
    }
    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if K::KEYS == Some(keys::range_of(key)) {
            self.0.pipeline_describe_compute(key, shader, make)
        } else {
            self.1.pipeline_describe_compute(key, shader, make)
        }
    }
}

/// The type of a table of kinds, in order: `kinds![A, B]` is `And<A, And<B, End>>`; `kinds![A; Rest]` puts `A`
/// before the table `Rest` (a test's kind before the engine's: `kinds![Mine; BuiltIn]`).
#[macro_export]
macro_rules! kinds {
    () => { $crate::passes::kinds::End };
    ($kind:ty; $rest:ty) => { $crate::passes::kinds::And<$kind, $rest> };
    ($kind:ty $(, $more:ty)* $(,)?) => {
        $crate::passes::kinds::And<$kind, $crate::kinds![$($more),*]>
    };
}

/// **The engine's kinds, one line each** (the module's notes say what the order means). The modules from `Skin` on
/// are seam S0c's stubs: each holds its place, its pass name and its key range, and declares and draws nothing until
/// its task fills its file.
pub type BuiltIn = kinds![
    Registry,          // S0h: the registered shaders, the host's buffers given, refusals; no pass, no draw
    Skin,              // D14: the skin kernel, before the shadow maps
    ClusterShadowCull, // D8b′: before the shadow passes
    CrowdShadowCull,   // D8c′: before the shadow passes
    InstanceCull,      // F25: before the geometry pass; claims the GPU-culled ranges before the mesh kinds
    ClustersEarly,     // D8b′: with the geometry pass, before the pyramid
    Pyramid,           // F25: after the geometry pass
    ClustersLate,      // D8b′: after the pyramid
    Crowds,            // D8c′: the crowd's passes, and its skinned tiers' draws
    CrowdAnimated,     // D8c′: the vertex-animated tier's draws; no pass, no keys of its own
    CrowdCards,        // D8c′: the impostor cards' draws; no pass, no keys of its own
    Terrain,           // D17a
    TerrainDetails,    // D17a
    Decals,            // D15a (CM4): after the geometry pass and its late pass, before the colour pass; no draw record
    AmbientOcclusion,  // D11c (CM4): after the decals, whose normals it reads; no draw record
    ContactShadows,    // D11c (CM4): with it
    VirtualShadows,    // D8b2 (CM4): after the geometry pass, before the colour pass; no draw record
    DistanceField,     // D8c1 (CM4): the global distance field's merge, before the frame's first module; no draw record
    HairPrepass,       // D18′: before the colour pass
    Impostors,         // D14: the impostor batches' ranges, claimed before the mesh kinds; a stub (S0i)
    Objects,           // the per-object meshes; a static block's and an HLOD proxy's rows (D24)
    Instanced,         // the instanced batches
];
