//! Skinned and morphed meshes (task D14 part 1; `crate::skin` holds the kernel, its records and its sources;
//! `layouts.md` section 21 is the contract): each live row of the skin instance table (21) has a range of the
//! kind's output buffers, a compute pass before the shadow maps deforms the vertices of those the frame draws into
//! theirs once a frame, and the ranges of its drawables' batches are claimed before the mesh kinds and drawn with the kind's chunks, which read
//! each vertex's deformed position, normal and tangent there in place of the mesh's own (Unreal's GPU skin cache;
//! it replaces Babylon's `skinnedMeshes.ts` and `builtinSkinning.ts`).
//!
//! # The outputs
//!
//! Three buffers of the kind's own, read by the draws as the kind's data (group 2, bindings 8 to 10):
//! - **now**: `SKIN_OUTPUT_STRIDE` (48) bytes a vertex: position, normal, tangent;
//! - **previous**: 16 bytes a vertex: the position of the frame before (ruling R138: the motion vectors of a
//!   skinned mesh are not traded for the memory);
//! - **firsts**: a word an instance of a shadow pass's draw: the instance's first output vertex.
//!
//! **The casters' instances are the shadow pass's own** (the review's K41). A shadow pass uploads the casters
//! stage's matrices and fades from a base of its own (the lowest entry its rows draw) and counts a record's first
//! instance from it; the pass tells the kind that base ([`CasterPlan::instance_base`]), and the kind keeps its
//! table by the entry less the base, which is the draw's instance. So a skinned caster's record is a mesh's,
//! instances and all, and the kind holds no copy of the stage's `inst_world` and `inst_fade` (until K41 it kept
//! both by entry, 68 bytes an instance of capacity, because no kind was told the base). The cascades' pass and the
//! local maps' pass each have a base, and so have the virtual shadow maps, so the tables are **three**, one a base
//! met in the frame ([`TABLES`]): 12 bytes an instance of capacity where 72 were. A fourth base in one frame has no
//! table: its ranges are not claimed, and the mesh kinds cast them in their rest pose (no pass of today's brings
//! one).
//!
//! A skin instance's **range** is its level-0 mesh's vertex count, from a first vertex it keeps for as long as it
//! lives (`skin::ranges`), so the frame before's position is where the kernel finds it. Vertex 0 is no instance's:
//! a first vertex of 0 means "none", and the chunk then keeps the mesh's own vertex, the rest pose.
//!
//! **A view's draw** is the mesh kinds' own, record for record (`mesh::view_range_from`), but each instance's
//! record carries its first output vertex above the geometry flags (`skin::layout::FIRST_SHIFT`), and the draw
//! names the three buffers. **A caster's draw** is the mesh kinds' too (`mesh::caster_range_from`); its instances
//! are the pass's, so their first vertices are in the **firsts** of the pass's base, written in the frame pass.
//! The mesh's own streams stay bound in both: the rest position is what a hashed cutout hashes (K30).
//!
//! # What is deformed: what the frame draws (task D14b, K39)
//!
//! Every live row keeps its range, but the frame's kernel deforms only the instances **drawn** this frame: those a
//! view packed a record of, and those a shadow map's list holds. Both are read from lists the frame already has,
//! and nothing is allocated for it:
//! - **a view**: the views are planned before any kind is set up (`scene::plan`), and the kind packs each skinned
//!   range's records itself ([`Skinned`]); an entry the view sees is marked there. A skinned batch is never culled
//!   on the GPU (R150), so what the CPU packed is what is drawn.
//! - **a shadow map**: the kind's setup, before the shadow passes plan their rows, walks the pass rows that are a
//!   cascade's, a spot map's or a point face's, their ranges of the casters stage's list whose batch's mesh has
//!   joints or morphs, and marks each entry's instance ([`Skin::mark_cast`]). A row a shadow pass then leaves out
//!   is marked all the same: more is deformed than drawn, never less.
//!
//! The runs and the work are the drawn instances' alone, so a frame of 1,000 live instances with 10 drawn
//! dispatches the 10's workgroups. A frame with ranges and nothing drawn dispatches one workgroup of a run of no
//! vertex, which writes nothing: the kernel's pipeline stays asked for and stays proven ready, so the instance
//! that comes back is deformed in the frame it comes back in, not the one after.
//!
//! # Previous is current (R138)
//!
//! A run is **seeded** (`skin::layout::RUN_SEED`) unless the kernel wrote its range in the frame before: the frame
//! a skin first appears, the frame after a device is made again (every range is given again), a range given to
//! another skin (also when the skin's row was freed and handed to the other inside one core frame, the row live
//! before and after: the slot is the row's *generation's*; and every range in the first frame of a page made
//! again, whose rows keep their generations: K65), and **the frame an instance is drawn again after
//! frames it was not** (what its range holds is the pose it was last drawn in, frames ago). The kernel then writes
//! the position it deforms as the previous one. A change of level keeps the range and seeds nothing: every level's
//! mesh shares level 0's vertices.
//!
//! # What is drawn deformed, and when
//!
//! An instance is drawn from its range when the kernel wrote it in the frame before. Otherwise (its first frame,
//! or drawn again after frames it was not) it is drawn from it too when this frame's kernel writes it before any
//! draw reads: the kernel ran the frame before (its pipeline is made, and the pass before the shadow maps writes
//! the range), and the frame pass before found the mesh's words in the buffer the kernel reads (for this
//! instance's range, or another's of the same mesh). Otherwise it draws its rest pose for that frame. Once the
//! outputs are there every range of a mesh with joints or morphs is the kind's, deformed or not (an instance with
//! no first vertex keeps the mesh's own vertex in the kind's chunk), so a mesh does not change pipelines when its
//! first deformed frame comes; until they are, and when the device has no memory for them, such a range is the
//! mesh kinds'.
//!
//! # The buffers grow with content (task Q34's scope)
//!
//! The frame pass asks for larger outputs when the live instances' vertices do not fit: a power of two of
//! vertices, made in one memory scope, whose answer is taken once a frame. Until the device says it made them
//! the instances with no range draw their rest pose; then what the old buffers held is copied across, after the
//! frame's kernel, and the next frame draws from the new ones. Buffers the device had no memory for are named
//! once (`skin`, by the vertices asked), given up, and not asked for again until the vertices needed are another
//! number (content came or went): the instances without a range keep their rest pose, the others their ranges.
//!
//! # A steady frame allocates nothing
//!
//! The lists are sized at `reserve` (by `Capacities.skin_instances` and `Capacities.instances`) and when the
//! outputs grow (the work list, by the vertices they hold).

use alloc::vec::Vec;

use render_abi::tables::{mesh_streams, pass_kind, pass_name, skin_flags, tier_flags, SKIN_OUTPUT_STRIDE};
use render_abi::{
    Batch, Capacities, Drawable, Instance, Mesh, MorphWeight, Pass as PassRow, PassRange, SkinInstance,
};
use render_device::{
    buffer_usage, BufferCopy, ComputePipelineDesc, Device, DeviceError, ScopeAnswer, ScopeId, ShaderId,
    DISPATCH_GROUPS_MOST,
};

use super::mesh::{self, Records};
use super::{
    key, Buffer, BufferSlot, CasterPlan, DataLayout, DrawRecord, Hook, Hooks, Instances, Kind, Range, Run, Setup,
    ViewPlan,
};
use crate::gpu::{Label, PooledBuffer, KEEP_FRAMES};
use crate::graph::spec::{Args, Given, Repeat, SpecRun};
use crate::graph::{BufferDecl, GraphState, PassId};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::scene::handles::index_of;
use crate::skin::layout::*;
use crate::skin::ranges::Ranges;
use crate::skin::sources::Bound;
use crate::skin::{kernels, FRAME_PASS, LABEL, PALETTE, RUNS, SPEC, WEIGHTS, WORK};
use crate::{FrameContext, Status};

/// Vertices the outputs hold at least once they are made.
pub const VERTICES_LEAST: u32 = 4096;
/// Vertices the outputs hold at most: 128 MiB of **now** (the largest storage binding a WebGPU device must take),
/// which is also under what an instance's record can name (`skin::layout::VERTICES_MOST`).
pub const OUT_VERTICES_MOST: u32 = (128 << 20) / SKIN_OUTPUT_STRIDE;

/// What the outputs' refusals are said under (`crate::refused`).
const SKIN: &str = "skin";

/// A skin instance's range of the outputs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Slot {
    /// The first vertex; 0 with `count` 0: the row has no range.
    first: u32,
    count: u32,
    /// The mesh handle the range was given for, and the generation of the skin instance row it is the range of:
    /// a row of another generation holds another skin.
    mesh: u32,
    generation: u16,
    /// The kernel wrote the range, on this device, since it was given: last in frame `at`.
    written: bool,
    at: u32,
    /// The frame's run of it has its sources: written when the kernel runs.
    pending: bool,
    /// The frame draws it: a view packed a record of an instance of it, or a shadow map's list holds one.
    drawn: bool,
    /// The last frame pass found its mesh's words in the buffer the kernel was given.
    sourced: bool,
}

impl Slot {
    /// Whether the kernel wrote the range in the frame before frame `frame` (or in one of the same number): what
    /// it holds is what that frame drew, so its position is the previous one.
    fn fresh(&self, frame: u32) -> bool {
        self.written && frame.wrapping_sub(self.at) <= 1
    }
}

/// The output buffers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Out {
    now: PooledBuffer,
    previous: PooledBuffer,
    /// The casters' tables of first vertices, one a shadow pass's instance base ([`Firsts`]).
    casters: [PooledBuffer; TABLES],
    /// Vertices **now** and **previous** hold.
    capacity: u32,
    /// Instances each of the casters' tables holds.
    entries: u32,
}

/// The casters' tables: one a base a frame's shadow passes count their instances from (the cascades', the local
/// maps', the virtual shadow maps'). The last word of each's label; a word an instance.
const TABLES: usize = 3;
const CASTERS: [&str; TABLES] = ["firsts", "firstsSecond", "firstsThird"];

/// One of the casters' tables: the first output vertex of each instance of a shadow pass's draws, by the instance
/// (the entry of the casters stage's streams less the pass's base).
#[derive(Debug, Default)]
struct Firsts {
    /// The base the frame's passes that read the table count from; `None`: no pass read it this frame.
    base: Option<u32>,
    words: Vec<u32>,
    /// The instances the frame's skinned ranges are in: from `low` up to `used`.
    low: usize,
    used: usize,
}

impl Firsts {
    /// Nothing of the frame is in the table yet.
    fn clear(&mut self) {
        let used = self.used.min(self.words.len());
        self.words[..used].fill(0);
        (self.base, self.low, self.used) = (None, usize::MAX, 0);
    }

    /// What the frame wrote: from the lowest instance to the highest.
    fn written(&self) -> &[u32] {
        let used = self.used.min(self.words.len());
        &self.words[self.low.min(used)..used]
    }
}

/// What the outputs must hold: the vertices of the live skins, and the instances of the casters' tables.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Need {
    vertices: u64,
    entries: u32,
}

/// Larger outputs the device has not answered for.
#[derive(Clone, Copy, Debug)]
struct Asked {
    scope: ScopeId,
    out: Out,
}

/// The skin kind.
#[derive(Debug, Default)]
pub struct Skin {
    run: SpecRun,
    frame_pass: PassId,
    /// The ranges, by skin instance row.
    slots: Vec<Slot>,
    ranges: Ranges,
    /// The frame's runs and work, as uploaded.
    runs: Vec<u32>,
    work: Vec<u32>,
    /// The casters' first vertices: a table a base of the frame's shadow passes, in the order the bases are met.
    firsts: [Firsts; TABLES],
    out: Option<Out>,
    asked: Option<Asked>,
    /// The need when the device last had no memory for the outputs, and the frame it said so in: they are asked for
    /// again when the need is another (and the pool has let the buffers given up go).
    refused: Option<(Need, u32)>,
    /// The device the buffers and the ranges are of.
    epoch: u32,
    /// The frame the kind last began.
    frame: Option<u32>,
    /// The frame whose setup declared the frame pass, and whether it declared the kernel.
    declared: Option<u32>,
    kernel: bool,
    /// The sources' buffer as the last frame pass found it: what the next setup gives the kernel.
    sources: Option<Bound>,
    /// ... and as this frame's setup gave it.
    given: Option<Bound>,
    /// The frame the kernel last ran in.
    ran: Option<u32>,
    /// Vertices of live instances with no range, at the last setup.
    wanted: u32,
    /// The workgroups of the ranges the frame draws, as the last setup counted them.
    groups: u32,
    /// Vertices the kernel deformed in the last frame (0: it did not run), and frames it ran since the kind was
    /// made.
    skinned: u32,
    kernel_frames: u32,
}

fn bytes<T: Copy>(values: &[T]) -> &[u8] {
    // SAFETY: only called with `u32`, `f32` and arrays of `f32`: no padding, and `u8` has no alignment to meet
    // (the targets are little-endian: wasm, and the hosts the tests run on).
    unsafe { core::slice::from_raw_parts(values.as_ptr().cast(), core::mem::size_of_val(values)) }
}

/// A live skin instance row: its level-0 mesh, the mesh's vertex count, and the row's generation (which skin of
/// those the row has held this is).
#[derive(Clone, Copy, Debug)]
struct Live {
    mesh: u32,
    vertices: u32,
    generation: u16,
}

/// Skin instance row `row`, when the row is live and its mesh has vertices.
fn live(frame: &FrameContext, row: usize) -> Option<Live> {
    let skins = frame.scene.skin_instances();
    let meshes = frame.scene.meshes();
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them
    // (`gen` is the scene's, written by the plan and by a packet applied before it).
    let (flags, of_mesh, generations, counts) = unsafe {
        (
            skins.column(SkinInstance::flags),
            skins.column(SkinInstance::mesh),
            skins.column(SkinInstance::gen),
            meshes.column(Mesh::vertex_count),
        )
    };
    if row == 0 || flags.get(row).is_none_or(|flags| flags & skin_flags::LIVE == 0) {
        return None;
    }
    let mesh = *of_mesh.get(row)?;
    let generation = *generations.get(row)?;
    let vertices = *counts.get(index_of(mesh) as usize)?;
    (mesh != 0 && vertices != 0).then_some(Live {
        mesh,
        vertices,
        generation,
    })
}

/// The skin instance row drawable row `drawable` names; 0: none.
fn skin_of(frame: &FrameContext, drawable: u32) -> u32 {
    let drawables = frame.scene.drawables();
    // SAFETY: as `live`'s.
    let rows = unsafe { drawables.column(Drawable::skin_mesh_instance) };
    rows.get(drawable as usize).copied().unwrap_or(0)
}

/// The vertices of the mesh of batch row `batch`, when it has joints or morphs.
fn skinned_mesh(frame: &FrameContext, batch_mesh: &[u32], mesh_streams_of: &[u16], batch: u32) -> Option<u32> {
    let handle = *batch_mesh.get(batch as usize)?;
    let row = index_of(handle) as usize;
    let streams = *mesh_streams_of.get(row)?;
    if row == 0 || streams & (mesh_streams::JOINTS | mesh_streams::MORPHS) == 0 {
        return None;
    }
    let meshes = frame.scene.meshes();
    // SAFETY: as `live`'s.
    let counts = unsafe { meshes.column(Mesh::vertex_count) };
    counts.get(row).copied()
}

/// A view's records of a skinned range: the mesh kinds' ([`mesh::Packed`]), each carrying its instance's first
/// output vertex above the geometry flags, and the draw naming the kind's buffers.
struct Skinned<'a> {
    kind: &'a mut Skin,
    vertices: u32,
    data: [BufferSlot; 3],
}

impl Records for Skinned<'_> {
    fn pack(&mut self, plan: &mut ViewPlan<'_>, range: &Range, flags: u32) -> (u32, u32, u8) {
        let c = plan.tables;
        let first = range.first as usize;
        let end = (first + range.count as usize).min(c.inst_row.len());
        let (mut start, mut count, mut kinds) = (0u32, 0u32, 0u8);
        for entry in first.min(end)..end {
            let skin = skin_of(plan.frame, c.inst_row[entry]);
            let vertex = self.kind.first_of(plan.frame, skin, self.vertices, true);
            let word = (flags & FLAGS_MASK) | vertex << FIRST_SHIFT;
            // (an entry the view does not see packs nothing; the entries seen pack one after another)
            let (at, packed, handed) = plan.pack_batch(entry as u32, 1, word, range.batch);
            if packed == 0 {
                continue;
            }
            // drawn in this view: the frame deforms it
            self.kind.mark(skin, self.vertices);
            if count == 0 {
                start = at;
            }
            count += packed;
            kinds |= handed;
        }
        (start, count, kinds)
    }

    fn draw(&mut self, record: DrawRecord, first: u32, count: u32) -> DrawRecord {
        record
            .with_instances(Instances::Packed { first, count })
            .with_data(&self.data)
    }
}

impl Skin {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Shadows;

    /// Vertices the kernel deformed in the last frame: those of the instances the frame drew whose runs had their
    /// sources. 0 for a frame the kernel did not run in (none drawn, none live, its pipeline not made yet).
    pub fn skinned(&self) -> u32 {
        self.skinned
    }

    /// [`Self::skinned`] of `core`'s own table of kinds: `Diagnostics.skinned_vertices` (task D14b, K43;
    /// `results::diagnostics`).
    pub fn skinned_in(core: &crate::Core) -> u32 {
        // Registry, then the skin kind: a table in another order does not compile
        let kind: &Skin = &core.passes.kinds().1 .0;
        kind.skinned()
    }

    /// Frames the kernel ran in, since the kind was made.
    pub fn kernel_frames(&self) -> u32 {
        self.kernel_frames
    }

    /// Vertices the outputs hold; 0 while there are none.
    pub fn capacity(&self) -> u32 {
        self.out.map_or(0, |out| out.capacity)
    }

    /// The first output vertex of skin instance row `row`, and whether the kernel wrote its range; `None` while
    /// the row has no range.
    pub fn range_of(&self, row: u32) -> Option<(u32, bool)> {
        let slot = self.slots.get(row as usize)?;
        (slot.count != 0).then_some((slot.first, slot.written))
    }

    /// The frame's runs and work, as the frame pass uploaded them.
    pub fn runs(&self) -> &[u32] {
        &self.runs
    }

    pub fn work(&self) -> &[u32] {
        &self.work
    }

    /// The casters' first vertices the frame wrote for the shadow passes that count their instances from entry
    /// `base` of the casters stage's streams ([`CasterPlan::instance_base`]): by instance, from the lowest written.
    /// Empty: no skinned range was cast in a pass of that base.
    pub fn caster_firsts(&self, base: u32) -> &[u32] {
        self.firsts.iter().find(|table| table.base == Some(base)).map_or(&[], Firsts::written)
    }

    /// The bases of the frame's shadow passes that cast a skinned range, in the order of the kind's tables.
    pub fn caster_bases(&self) -> impl Iterator<Item = u32> + '_ {
        self.firsts.iter().filter_map(|table| table.base)
    }

    /// Once a frame, before anything of it is planned: another device holds nothing of the one before's.
    fn begin(&mut self, frame: &FrameContext) {
        let number = frame.settings.frame;
        if self.frame == Some(number) && self.epoch == frame.device_epoch {
            return;
        }
        self.frame = Some(number);
        if self.epoch != frame.device_epoch {
            // (nothing is released: the pool dropped what it held with the device, and the scope went with it)
            self.epoch = frame.device_epoch;
            self.out = None;
            self.asked = None;
            self.refused = None;
            self.sources = None;
            self.given = None;
            self.ran = None;
            self.ranges.clear();
            self.slots.fill(Slot::default());
        }
        for table in &mut self.firsts {
            table.clear();
        }
        // a page made again (`SceneOut::new_page`): every row may hold another skin than it did, of the generation
        // it had too, and none of them is freed or renewed. No range holds a pose of its row's skin (K65)
        let new_page = frame.scene.new_page;
        // nothing of this frame is drawn yet
        for slot in &mut self.slots {
            slot.drawn = false;
            slot.written &= !new_page;
        }
    }

    /// An instance of skin instance row `skin` is drawn this frame, in a draw of a mesh of `vertices` vertices:
    /// the frame's kernel deforms its range (one of a mesh of another count is not this skin's, and reads none).
    fn mark(&mut self, skin: u32, vertices: u32) {
        if let Some(slot) = self.slots.get_mut(skin as usize) {
            slot.drawn |= slot.count != 0 && slot.count == vertices;
        }
    }

    /// Marks the instances the frame's shadow maps draw (the module's notes): each entry of a skinned range of a
    /// shadow row's list, as the casters stage published them. Allocates nothing.
    fn mark_cast(&mut self, frame: &FrameContext) {
        let scene = &frame.scene;
        let (Some(ranges), Some(instances)) =
            (scene.pass_ranges(frame.casters.ranges), scene.instances(frame.casters.instances))
        else {
            return;
        };
        let (passes, batches, meshes) = (scene.passes(), scene.batches(), scene.meshes());
        // SAFETY: as `live`'s.
        let (kinds, range_batch, range_first, range_count, batch_mesh, streams, rows) = unsafe {
            (
                passes.column(PassRow::kind),
                ranges.column(PassRange::batch),
                ranges.column(PassRange::first),
                ranges.column(PassRange::count),
                batches.column(Batch::mesh),
                meshes.column(Mesh::streams),
                instances.column(Instance::inst_row),
            )
        };
        let spans = frame.casters.spans();
        // the frame's pass rows, as the shadow passes count them: the host's and the shadow plan's
        let pass_rows = (u32::from(frame.settings.pass_count).max(frame.summary.pass_count) as usize)
            .min(kinds.len())
            .min(spans.len());
        let listed = frame.casters.ranges;
        // (the virtual shadow maps draw the casters pass's list)
        let paged = frame.settings.tier_flags & tier_flags::VIRTUAL_SHADOWS != 0;
        for pass in 0..pass_rows {
            let drawn = matches!(
                kinds[pass],
                pass_kind::CASCADE | pass_kind::LOCAL_SPOT | pass_kind::LOCAL_POINT_FACE
            );
            if !drawn && !(paged && pass as u32 == frame.casters.casters_pass) {
                continue;
            }
            let span = spans[pass];
            let first = span.first_range.min(listed);
            let end = first + span.ranges.min(listed - first);
            for range in first as usize..end as usize {
                let (Some(&batch), Some(&at), Some(&count)) =
                    (range_batch.get(range), range_first.get(range), range_count.get(range))
                else {
                    continue;
                };
                let Some(vertices) = skinned_mesh(frame, batch_mesh, streams, batch) else {
                    continue;
                };
                let at = (at as usize).min(rows.len());
                let end = (at + count as usize).min(rows.len());
                for &row in &rows[at..end] {
                    self.mark(skin_of(frame, row), vertices);
                }
            }
        }
    }

    /// Whether the kernel ran in the frame before this one, on this device: its pipeline is made, so the frame's
    /// pass writes before any draw reads.
    fn warm(&self, frame: &FrameContext) -> bool {
        self.ran == Some(frame.settings.frame.wrapping_sub(1))
    }

    /// Gives row `row`'s range back.
    fn give(&mut self, row: usize) {
        let slot = &mut self.slots[row];
        if slot.count != 0 {
            self.ranges.give(slot.first);
        }
        *slot = Slot::default();
    }

    /// The range of row `row` for the live instance `of`: the one it has, or, where `may_take`, a new one. False
    /// when it has none.
    ///
    /// A range the row had as **another skin** (the row's generation is not the one it was given for: the row
    /// was freed and handed out again, which a core that takes merged packets or a resync sees in one frame, with
    /// the row live before and after; the review's K65) is this skin's when its mesh and vertices are the same,
    /// and nothing the kernel wrote of it: its next run is seeded.
    fn hold(&mut self, row: usize, of: Live, may_take: bool) -> bool {
        let Live {
            mesh,
            vertices,
            generation,
        } = of;
        let slot = &mut self.slots[row];
        if slot.count != 0 && (slot.mesh != mesh || slot.count != vertices) {
            // (another mesh, or the mesh allocated again with other vertices: its range is not this one)
            self.give(row);
        } else if slot.count != 0 && slot.generation != generation {
            slot.generation = generation;
            slot.written = false;
        }
        if self.slots[row].count != 0 {
            return true;
        }
        let Some(out) = self.out else {
            return false;
        };
        if !may_take {
            return false;
        }
        let Some(first) = self.ranges.take(vertices, 1, out.capacity) else {
            return false;
        };
        self.slots[row] = Slot {
            first,
            count: vertices,
            mesh,
            generation,
            ..Slot::default()
        };
        true
    }

    /// The first output vertex an instance of skin instance row `skin` is drawn from, in a draw of a mesh of
    /// `vertices` vertices; 0: it draws its rest pose (the module's notes say when).
    fn first_of(&mut self, frame: &FrameContext, skin: u32, vertices: u32, may_take: bool) -> u32 {
        let row = skin as usize;
        if row >= self.slots.len() {
            return 0;
        }
        let Some(of) = live(frame, row) else {
            return 0;
        };
        let mesh = of.mesh;
        // (a level's mesh shares level 0's vertices: one with another count is not this skin's)
        if of.vertices != vertices || !self.hold(row, of, may_take) {
            return 0;
        }
        let slot = self.slots[row];
        if slot.fresh(frame.settings.frame) {
            return slot.first;
        }
        // its first frame, or drawn again after frames it was not: what the range holds is no pose of now. Drawn
        // from it all the same when this frame's kernel writes it first: the kernel is warm, (once the frame is set
        // up) declared, and reads the mesh's words where the last frame pass found them
        let sourced = self.warm(frame)
            && (may_take || self.kernel)
            && (slot.sourced || self.slots.iter().any(|other| other.sourced && other.mesh == mesh));
        if sourced {
            slot.first
        } else {
            0
        }
    }

    /// Each live row its range, and the vertices of those there is no room for; then the workgroups of the ranges
    /// the frame draws (the views', marked as they were planned, and the shadow maps').
    fn sweep(&mut self, frame: &FrameContext) {
        self.wanted = 0;
        for row in 1..self.slots.len() {
            match live(frame, row) {
                Some(of) => {
                    if !self.hold(row, of, true) {
                        self.wanted = self.wanted.saturating_add(of.vertices);
                    }
                }
                None => self.give(row),
            }
        }
        self.mark_cast(frame);
        self.groups = 0;
        for slot in &self.slots {
            if slot.drawn {
                self.groups = self.groups.saturating_add(slot.count.div_ceil(WORKGROUP));
            }
        }
    }

    /// The frame's runs and work, and their upload with the palette and the weights.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let context = &*frame.frame;
        let skins = context.scene.skin_instances();
        let weights = context.scene.morph_weights();
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (palettes, joints, morph_firsts, morph_counts, weight, palette) = unsafe {
            (
                skins.column(SkinInstance::palette),
                skins.column(SkinInstance::joints),
                skins.column(SkinInstance::morph_first),
                skins.column(SkinInstance::morph_count),
                weights.column(MorphWeight::weight),
                context.skin.palettes.get(),
            )
        };
        let weight_count = (context.settings.morph_weight_count as usize).min(weight.len());
        let palette_joints = context.skin.joints.min((palette.len() / PALETTE_FLOATS) as u32);
        let given = self.given.unwrap_or_default();
        let number = context.settings.frame;
        self.runs.clear();
        self.work.clear();
        let mut skinned = 0u32;
        for row in 1..self.slots.len() {
            let slot = self.slots[row];
            if slot.count == 0 {
                continue;
            }
            // the mesh's words, where the buffer the kernel was given holds them
            let source = frame
                .geometry
                .skin_source(index_of(slot.mesh), slot.mesh)
                .filter(|source| source.shape.vertices == slot.count && source.born <= given.generation);
            self.slots[row].sourced = source.is_some();
            // a range the frame does not draw has no run: it is not deformed (K39)
            if !slot.drawn {
                self.slots[row].pending = false;
                continue;
            }
            let index = (self.runs.len() / RUN_WORDS) as u32;
            let mut run = [0u32; RUN_WORDS];
            if let Some(source) = source {
                let first_joint = palettes.get(row).copied().unwrap_or(0);
                let count = u32::from(joints.get(row).copied().unwrap_or(0));
                let has_palette = first_joint != 0 && first_joint.saturating_add(count) <= palette_joints;
                let first_weight = morph_firsts.get(row).copied().unwrap_or(0);
                let targets = u32::from(morph_counts.get(row).copied().unwrap_or(0))
                    .min(source.shape.targets)
                    .min((weight_count as u32).saturating_sub(first_weight));
                run[RUN_VERTICES] = slot.count;
                run[RUN_AT] = source.at;
                run[RUN_STRIDE] = source.shape.stride;
                run[RUN_NORMAL] = source.shape.normal;
                run[RUN_TANGENT] = source.tangents;
                run[RUN_JOINTS] = source.joints;
                run[RUN_INFLUENCES] = source.shape.influences;
                run[RUN_MORPHS] = if targets == 0 { NONE } else { source.morphs };
                run[RUN_TARGETS] = targets;
                run[RUN_PALETTE] = if has_palette { first_joint } else { 0 };
                run[RUN_PALETTE_JOINTS] = count;
                run[RUN_WEIGHTS] = first_weight;
                run[RUN_OUT] = slot.first;
                // (R138: the previous position is the one of the frame before, or the one deformed now)
                run[RUN_FLAGS] = if slot.fresh(number) { 0 } else { RUN_SEED };
                skinned = skinned.saturating_add(slot.count);
            }
            self.slots[row].pending = source.is_some();
            // (the lists were sized for every range the outputs hold: nothing is left out)
            if self.runs.capacity() - self.runs.len() < RUN_WORDS {
                break;
            }
            self.runs.extend_from_slice(&run);
            for group in 0..slot.count.div_ceil(WORKGROUP) {
                if self.work.capacity() - self.work.len() < WORK_WORDS {
                    break;
                }
                self.work.extend_from_slice(&[index, group * WORKGROUP]);
            }
        }
        // nothing drawn: the one workgroup the setup declared, of a run of no vertex (the module's notes)
        if self.work.is_empty()
            && self.runs.capacity() >= RUN_WORDS
            && self.work.capacity() >= WORK_WORDS
        {
            self.runs.clear();
            self.runs.extend_from_slice(&[0; RUN_WORDS]);
            self.work.extend_from_slice(&[0; WORK_WORDS]);
        }
        self.skinned = skinned;
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let device = &mut *frame.device;
        let mut ok = true;
        let mut put = |name: &str, data: &[u8]| {
            if let Some(buffer) = targets.buffer(name) {
                ok &= data.is_empty() || device.buffer_write(buffer.id, 0, data).is_ok();
            }
        };
        put(PALETTE, bytes(&palette[..palette_joints as usize * PALETTE_FLOATS]));
        put(WEIGHTS, bytes(&weight[..weight_count]));
        put(RUNS, bytes(&self.runs));
        put(WORK, bytes(&self.work));
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }

    /// What the outputs must hold now.
    fn need(&self) -> Need {
        Need {
            vertices: u64::from(self.ranges.end().max(1)) + u64::from(self.wanted),
            entries: self.firsts[0].words.len().max(1) as u32,
        }
    }

    /// Once a frame, after the kernel: what the device said of the outputs asked for, and larger ones when the
    /// live instances' vertices do not fit, or the casters' tables are shorter than the instances' capacity (it
    /// grows with no vertex more: shadows switched on in play). The tables are asked for alone, with the outputs
    /// there are: more vertices wait for the ask after.
    fn look_after<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        if let Some(asked) = self.asked {
            match frame.device.scope_take(asked.scope) {
                ScopeAnswer::Waiting => {}
                ScopeAnswer::Made => {
                    self.asked = None;
                    self.adopt(frame, asked.out);
                }
                ScopeAnswer::NoMemory => {
                    self.asked = None;
                    self.give_up(frame, asked.out);
                }
            }
        }
        let need = self.need();
        let short = self.out.filter(|out| out.entries < need.entries);
        let more = self.wanted != 0 && need.vertices > u64::from(self.capacity());
        if self.asked.is_some() || !(more || short.is_some()) {
            return;
        }
        let number = frame.frame.settings.frame;
        if self
            .refused
            .is_some_and(|(refused, at)| refused == need || number.wrapping_sub(at) <= KEEP_FRAMES)
        {
            return;
        }
        let wide = need.vertices.next_power_of_two().max(u64::from(VERTICES_LEAST));
        let vertices = match short {
            Some(out) => out.capacity,
            None => wide.min(u64::from(OUT_VERTICES_MOST)) as u32,
        };
        if short.is_none() && u64::from(vertices) < need.vertices {
            self.refused = Some((need, number));
            let past = need.vertices;
            frame.frame.results.push_refused(
                SKIN,
                OUT_VERTICES_MOST,
                format_args!(
                    "skinned meshes draw their rest pose: {past} skin output vertices are past the {OUT_VERTICES_MOST} one buffer holds"
                ),
            );
            return;
        }
        // the work list's room for every range the new outputs can hold (the only place the kind allocates after
        // `reserve`: when content grows)
        let groups = vertices as usize / WORKGROUP as usize + self.slots.len();
        if self.work.try_reserve(groups * WORK_WORDS).is_err() {
            return;
        }
        let entries = need.entries;
        let device = &mut *frame.device;
        // (with too many scopes waiting they are made without one, and taken as made)
        let scope = device.scope_open().unwrap_or(ScopeId::NULL);
        let usage = buffer_usage::STORAGE | buffer_usage::COPY_DST | buffer_usage::COPY_SRC;
        let mut output = |name: &'static str, stride: u32| {
            frame
                .gpu
                .buffer(device, Label::new("skin", "kernel", name), u64::from(vertices) * u64::from(stride), usage)
        };
        let (now, previous) = match short {
            Some(out) => (Ok(out.now), Ok(out.previous)),
            None => (output("now", SKIN_OUTPUT_STRIDE), output("previous", PREVIOUS_STRIDE)),
        };
        // the casters' buffers keep their size: the ones there are, when there are
        let kept = self.out.filter(|out| out.entries == entries).map(|out| out.casters);
        let casters = match kept {
            Some(casters) => casters.map(Ok),
            None => CASTERS.map(|name| {
                frame.gpu.buffer(
                    device,
                    Label::new("skin", "kernel", name),
                    u64::from(entries) * 4,
                    buffer_usage::STORAGE | buffer_usage::COPY_DST,
                )
            }),
        };
        device.scope_close();
        match (now, previous, casters) {
            (Ok(now), Ok(previous), [Ok(firsts), Ok(second), Ok(third)]) => {
                self.asked = Some(Asked {
                    scope,
                    out: Out {
                        now,
                        previous,
                        casters: [firsts, second, third],
                        capacity: vertices,
                        entries,
                    },
                });
            }
            (now, previous, casters) => {
                // refused at the call: what was made goes back, and the size is not asked for again
                device.scope_forget(scope);
                if short.is_none() {
                    for buffer in [now, previous].into_iter().flatten() {
                        frame.gpu.buffer_release(buffer);
                    }
                }
                if kept.is_none() {
                    for buffer in casters.into_iter().flatten() {
                        frame.gpu.buffer_release(buffer);
                    }
                }
                self.refuse(frame, vertices, short.is_some().then_some(entries));
            }
        }
    }

    /// The casters' tables of the frame: the first vertices of the instances the skinned ranges drew in the passes
    /// of each base, from the lowest to the highest (the instances between are written and not read).
    fn write_casters<D: Device>(&self, frame: &mut CoreFrame<'_, D>, out: &Out) -> Result<(), DeviceError> {
        for (table, buffer) in self.firsts.iter().zip(&out.casters) {
            let written = table.written();
            if !written.is_empty() {
                frame.device.buffer_write(buffer.id, table.low as u64 * 4, bytes(written))?;
            }
        }
        Ok(())
    }

    /// The outputs the device made: what the old ones held is copied across (after the frame's kernel wrote
    /// them), and the next frame draws from the new ones.
    fn adopt<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, out: Out) {
        if let Some(old) = self.out {
            // (the casters' tables alone are new: the outputs are the ones they were)
            let same = old.now == out.now;
            let held = u64::from(self.ranges.end());
            let device = &mut *frame.device;
            let mut copied = held == 0 || same;
            if !copied {
                if let Ok(encoder) = device.encoder_begin(LABEL) {
                    let mut ok = true;
                    for (from, to, stride) in [
                        (old.now, out.now, u64::from(SKIN_OUTPUT_STRIDE)),
                        (old.previous, out.previous, u64::from(PREVIOUS_STRIDE)),
                    ] {
                        ok &= device
                            .buffer_copy(
                                encoder,
                                &BufferCopy {
                                    source: from.id,
                                    source_offset: 0,
                                    destination: to.id,
                                    destination_offset: 0,
                                    size: held * stride,
                                },
                            )
                            .is_ok();
                    }
                    copied = device.submit(encoder).is_ok() && ok;
                }
            }
            if !copied {
                // nothing of the frame before is in the new ones: every range is seeded again
                for slot in &mut self.slots {
                    slot.written = false;
                }
            }
            if !same {
                frame.gpu.buffer_release(old.now);
                frame.gpu.buffer_release(old.previous);
            }
            if old.casters != out.casters {
                for buffer in old.casters {
                    frame.gpu.buffer_release(buffer);
                }
            }
        }
        self.out = Some(out);
        self.refused = None;
        // (what was refused of this size before is over: a later refusal is said again)
        frame.frame.results.made(SKIN, out.capacity);
    }

    /// The outputs the device had no memory for: given up, said once, and not asked for again while the need is
    /// the same.
    fn give_up<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, out: Out) {
        let tables = self.out.is_some_and(|held| held.now == out.now);
        if !tables {
            frame.gpu.buffer_release(out.now);
            frame.gpu.buffer_release(out.previous);
        }
        if self.out.is_none_or(|held| held.casters != out.casters) {
            for buffer in out.casters {
                frame.gpu.buffer_release(buffer);
            }
        }
        self.refuse(frame, out.capacity, tables.then_some(out.entries));
    }

    /// `tables`: the casters' tables alone were asked for, of so many instances.
    fn refuse<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, vertices: u32, tables: Option<u32>) {
        self.refused = Some((self.need(), frame.frame.settings.frame));
        if let Some(entries) = tables {
            let bytes = TABLES as u64 * u64::from(entries) * 4;
            frame.frame.results.push_refused(
                SKIN,
                vertices,
                format_args!("some skinned meshes cast their rest pose: the device has no memory for {bytes} bytes of caster tables"),
            );
            return;
        }
        let bytes = u64::from(vertices) * u64::from(SKIN_OUTPUT_STRIDE + PREVIOUS_STRIDE);
        frame.frame.results.push_refused(
            SKIN,
            vertices,
            format_args!(
                "skinned meshes draw their rest pose: the device has no memory for {bytes} bytes of skin output ({vertices} vertices)"
            ),
        );
    }
}

impl Kind for Skin {
    const NAME: &'static str = Pass::Skin.name();
    const KEY: u8 = key::SKIN;
    const PASS_NAME: u32 = pass_name::SKIN;
    const KEYS: Option<u8> = Some(Pass::Skin.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        fn grow<T: Clone + Default>(list: &mut Vec<T>, room: usize, fill: bool) -> bool {
            if list.try_reserve_exact(room.saturating_sub(list.len())).is_err() {
                return false;
            }
            if fill && list.len() < room {
                list.resize(room, T::default());
            }
            true
        }
        let rows = capacities.skin_instances as usize;
        grow(&mut self.slots, rows, true)
            && self.ranges.reserve(rows)
            && grow(&mut self.runs, rows * RUN_WORDS, false)
            && self.firsts.iter_mut().all(|table| grow(&mut table.words, capacities.instances as usize, true))
            && self.run.reserve(&SPEC, 1, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before == Self::BEFORE && frame.scene.rows(SkinInstance::DESC.id) != 0 {
            1 + SPEC.passes()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        let frame = setup.frame;
        self.frame_pass = PassId::NONE;
        self.kernel = false;
        // (what the frame deforms is counted when its runs are uploaded: none until then)
        self.skinned = 0;
        if frame.scene.rows(SkinInstance::DESC.id) == 0 {
            self.run.idle();
            return;
        }
        self.begin(frame);
        self.sweep(frame);
        self.declared = Some(frame.settings.frame);
        // the kernel: with outputs, the sources the last frame pass found, and a range held. Its workgroups are the
        // drawn ranges'; with none drawn, one of a run of no vertex (the module's notes)
        let buffers = self.out.zip(self.sources);
        let groups = if self.groups != 0 {
            self.groups
        } else {
            u32::from(self.ranges.len() != 0)
        };
        let kernel = buffers.filter(|_| groups != 0 && groups <= DISPATCH_GROUPS_MOST);
        {
            let mut pass = setup.graph.add_pass(FRAME_PASS);
            if kernel.is_some() {
                let words = |count: usize| BufferDecl::array(4, count.max(1).next_power_of_two() as u64);
                let joints = (frame.skin.joints as usize).max(1);
                let ranges = self.ranges.len();
                pass.create_buffer(PALETTE, words(joints * PALETTE_FLOATS))
                    .create_buffer(WEIGHTS, words(frame.settings.morph_weight_count as usize))
                    .create_buffer(RUNS, words(ranges * RUN_WORDS))
                    .create_buffer(WORK, words(groups as usize * WORK_WORDS));
                for name in [PALETTE, WEIGHTS, RUNS, WORK] {
                    pass.upload(name);
                }
            }
            self.frame_pass = pass.id();
        }
        let Some((out, sources)) = kernel else {
            self.run.idle();
            self.given = None;
            return;
        };
        self.given = Some(sources);
        let mut repeat = Repeat::ONCE;
        repeat.counts[0] = groups;
        let given = |buffer: PooledBuffer, stride: u32| Given {
            buffer: buffer.id,
            generation: buffer.generation,
            size: u64::from(out.capacity) * u64::from(stride),
        };
        let status = self.run.setup(
            &SPEC,
            setup,
            &Args {
                repeats: &[repeat],
                rows: [0; 4],
                given: &[
                    Given {
                        buffer: sources.buffer,
                        generation: sources.generation,
                        size: sources.bytes,
                    },
                    given(out.now, SKIN_OUTPUT_STRIDE),
                    given(out.previous, PREVIOUS_STRIDE),
                ],
                first: 0,
            },
        );
        self.kernel = status == Status::Ok;
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let mut status = Status::Ok;
        let work = self.run.pass();
        if run.has(self.frame_pass) {
            // what the next setup gives the kernel
            self.sources = frame.geometry.skin_bound();
            if self.kernel {
                status = self.upload(frame);
            }
            if let Some(out) = self.out {
                if self.write_casters(frame, &out).is_err() {
                    status = Status::Device;
                }
            }
        }
        let works = self.kernel && work != PassId::NONE && run.has(work);
        if works {
            // (a buffer of sources the device had no memory for is gone: nothing binds it)
            let alive = self.given.is_some_and(|given| frame.geometry.skin_holds(given.generation));
            let was = self.run.stats().ran;
            let ran = if alive { self.run.execute(&SPEC, run, frame) } else { Status::Ok };
            if status == Status::Ok {
                status = ran;
            }
            let wrote = self.run.stats().ran != was;
            if wrote {
                self.ran = Some(frame.frame.settings.frame);
                self.kernel_frames = self.kernel_frames.saturating_add(1);
            } else {
                self.skinned = 0;
            }
            let number = frame.frame.settings.frame;
            for slot in &mut self.slots {
                if wrote && slot.pending {
                    slot.written = true;
                    slot.at = number;
                }
                slot.pending = false;
            }
        }
        let last = if self.kernel && work != PassId::NONE {
            run.has(work)
        } else {
            run.has(self.frame_pass)
        };
        if last && self.frame_pass != PassId::NONE {
            self.look_after(frame);
        }
        status
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        let c = plan.tables;
        let Some(vertices) = skinned_mesh(plan.frame, c.batch_mesh, c.mesh_streams, range.batch) else {
            return false;
        };
        self.begin(plan.frame);
        let Some(out) = self.out else {
            return false;
        };
        let data = [
            plan.buffer(Buffer::Pooled(out.now)),
            plan.buffer(Buffer::Pooled(out.previous)),
            // (a view reads no first vertex there: its instances' records carry theirs)
            plan.buffer(Buffer::Pooled(out.casters[0])),
        ];
        if data.iter().any(|slot| slot.is_none()) {
            return false;
        }
        let mut records = Skinned {
            kind: self,
            vertices,
            data,
        };
        mesh::view_range_from(key::SKIN, range, plan, &mut records);
        true
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        let c = plan.tables;
        let frame = plan.frame;
        let Some(vertices) = skinned_mesh(frame, c.batch_mesh, c.mesh_streams, range.batch) else {
            return false;
        };
        // the frame pass writes the casters' table: declared this frame, with the outputs there
        let (Some(out), true) = (self.out, self.declared == Some(frame.settings.frame)) else {
            return false;
        };
        let Some(instances) = frame.scene.instances(frame.casters.instances) else {
            return false;
        };
        // SAFETY: as `live`'s.
        let rows = unsafe { instances.column(Instance::inst_row) };
        // the range's instances are the pass's own, counted from its base (K41): the table of that base, or the
        // first no pass of the frame has read yet
        let base = plan.instance_base;
        let Some(which) = (0..TABLES)
            .find(|&at| self.firsts[at].base == Some(base))
            .or_else(|| (0..TABLES).find(|&at| self.firsts[at].base.is_none()))
        else {
            return false;
        };
        // (the buffer may still be the one of a smaller capacity, until the device answers for the new one)
        let room = self.firsts[which].words.len().min(out.entries as usize);
        // (an entry under the base is none of the pass's: it keeps no record of it)
        let first = (range.first as usize).min(rows.len());
        let end = (first + range.count as usize).min(rows.len());
        let data = [
            plan.buffer(Buffer::Pooled(out.now)),
            plan.buffer(Buffer::Pooled(out.previous)),
            plan.buffer(Buffer::Pooled(out.casters[which])),
        ];
        if data.iter().any(|slot| slot.is_none()) || first >= end || first < base as usize || end - base as usize > room {
            return false;
        }
        for entry in first..end {
            let skin = skin_of(frame, rows[entry]);
            let vertex = self.first_of(frame, skin, vertices, false);
            self.firsts[which].words[entry - base as usize] = vertex;
        }
        let table = &mut self.firsts[which];
        table.base = Some(base);
        table.low = table.low.min(first - base as usize);
        table.used = table.used.max(end - base as usize);
        mesh::caster_range_from(key::SKIN, range, plan, &data);
        true
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, kernels::VERTEX_INPUTS)
            .with(Hook::Vertex, kernels::SCENE_VERTEX)
            .with(Hook::CasterVertex, kernels::CASTER_VERTEX)
    }

    /// The outputs now and before, and the casters' first vertices.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(3)
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        SPEC.module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        SPEC.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        SPEC.label(key).unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        SPEC.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.run.describe_compute(&SPEC, key, shader, make)
    }
}
