//! The clusters' culls and their draws, in the shadow maps and in the geometry pass (tasks D8b′ and D8b4;
//! `crate::clusters` says how a view is culled and how a bin is drawn). In frame order:
//!
//! 1. **Before the shadow passes** (task D8b4, ruling R133: a buffer a shadow pass reads is made before it):
//!    [`STORE_PASS`] (below), then [`FRAME_PASS`]: the frame's records, written from the scene's rows
//!    (`crate::clusters::plan`): the views' blocks (the cameras' and the shadow views'), the instances (each with
//!    its model's root), the bin map, and the culls' queues, sizes and bins and what the kernels count
//!    ([`COUNTED`]: the counters, the scatter's sizes, the marks), empty. Then [`SHADOW_WALK`], [`SHADOW_CUT`] and
//!    [`SHADOW_BIN`]: the three kernels over the frame's shadow views (below, "The shadow views").
//! 2. **Before the geometry pass**: [`WALK`], [`CUT`] and [`BIN`] over the cameras' views: three compute passes,
//!    each **one dispatch a view inside one pass** (R112): the hierarchies walked to the groups to cut, the
//!    clusters cut and counted by bin, the bins' draw arguments and the draw list.
//!
//! Then one indirect draw a bin a view in the geometry pass ([`Kind::view_draws`]), and the same in the colour pass,
//! which tests the depth they laid `Equal` (R104), through the same chunks; and one a shadow bin a shadow view in
//! its cascade's pass ([`Kind::caster_draws`]).
//!
//! **The shadow views** (tasks D8b4 and K49; `crate::clusters::shadow`). A shadow pass row flagged
//! `pass_flags::CLUSTERS` (in a frame the clusters can draw in, `crate::clusters::can_draw`: every cascade row, by the
//! shadow plan's rule, and the local lights' maps and faces there is a view for, by the casters stage) is a view of the
//! same kernels: a cascade's orthographic with the layer's planes and its rule for small casters, a local light's a
//! perspective from the light with the face's; an error of a texel of the map over the tier's LOD bias, no pyramid
//! (binding 8 is [`NO_PYRAMID`], never read), and the casters its `which` names by the instance's `INSTANCE_CASTS`,
//! `INSTANCE_MOVING` and `INSTANCE_LOCAL_MOVING` (the casters stage's words). It counts, queues and bins in
//! the cameras' buffers after the cameras' places ([`COUNTED`], [`CUT_SIZES`], [`QUEUES`], [`ITEMS`], [`BINS`],
//! [`LIST`], [`ARGS`]), so its marks are the frame's marks: **a page a shadow view alone wants is asked for**.
//! Its draws are records of this kind with the caster's variant a mesh of the bin's material would have
//! (`mesh.rs`' `caster_range`: solid, tested, coded, hashed), an identity matrix for the template's worlds
//! ([`WORLDS`]: the chunk places a vertex by its cluster's instance) and the bin's indirect arguments. A row with no
//! flag (a plain directional map's, a local map's past the views a frame has) gets no record here, and its list keeps
//! the plain meshes.
//!
//! *What a kept map must hear* ([`ClustersEarly::execute`], told with `ShadowPlanner::forget_layers` for a cascade's
//! layer and `forget_local` for a face of a local light's map, which the next plan reads; a moving row's map is never
//! told, nothing kept counts on it):
//! - the shadow kernels did not run this frame (a pipeline not made yet, a device's refusal): every map a still
//!   or whole row drew holds no cluster;
//! - a row's queue had no room (its counters, a frame or more late: `shadow::Shadows::answer` gives it enough
//!   from the next frame) while a larger room is to be had;
//! - **R137**: a row drew clusters whose finer group it wanted and the pool had not ([`COUNTER_WANTED`]). If the
//!   store has changed since the row was drawn the layer is drawn again at once; else it waits, and is drawn
//!   again when the store next changes (a page came in; `shadow::Shadows::store_at`). So a layer drawn before its
//!   pages is redrawn as they arrive, until a draw of it wanted nothing absent, and is kept from then; a pool that
//!   never lets the page in costs no redraw;
//! - **nothing is heard of a row's draw** (the review's K64: a kept layer is as true as its last *heard* draw):
//!   the frame's counters were not asked (two answers are on their way at most, so a device that answers `n`
//!   frames late is asked in two frames of `n`; or the device's ring had no slot), or the answer did not fit, or
//!   the device keeps it no longer (`READBACK_KEEP_FRAMES` frames after the frame, by which every frame's views
//!   are either heard or not: `Asked`). The layer is drawn again, so that a draw of it is asked and heard. A
//!   device that answers none of `shadow::UNHEARD_MOST` such draws of a layer in a row is taken not to answer, and
//!   **that ends the chain**: from then the layer is held to have wanted a page, waits for the store as R137's
//!   does, and is drawn again once for each change of the store and never for the silence
//!   (`shadow::Shadows::unheard`).
//!
//! *The shadow counters* (R141): [`ClustersEarly::shadow_stats`], `Diagnostics.cluster_shadow_instances` and
//! `cluster_shadow_layers`.
//!
//! **The models' records and their pages** (task D8b″) are the kind's [`Store`] (`crate::clusters::store`), which
//! the boundary's `cluster_records` and `cluster_page` fill (`crate::clusters::with_store`). While the store holds
//! anything, [`STORE_PASS`] is declared before everything above, every frame, drawn or not: it keeps [`NODES`],
//! [`GROUPS`], [`RECORDS`] and the pool (`Store::pool`'s name) declared, so the graph keeps their bytes, and writes
//! what changed since the frame before; a frame whose pool grows copies the old pool into the new first
//! ([`GROW_PASS`], declared after it and performed before its writes: both are this kind's, in one run, and a page
//! written before the copy would be copied over). An instance whose model row's `data` is not the store's token
//! for the row is hidden in its record and counted ([`ClustersEarly::instances_stale`]).
//!
//! **The two phases** (task D8b″). This kind holds the frame's plan and records, so it writes both phases' view
//! blocks and gives both phases' draws; the late kernels are `clusters_late.rs`' (after the pyramid), which finds
//! what it reads by name.
//!
//! - *Early* (here): a view tests the pyramid **the frame before** laid, through that frame's view-projection
//!   and where each instance was. It reads it from [`PYRAMID_BEFORE`], the pyramid kind's kept pyramid
//!   (`pyramid::BEFORE`; CM3 seam S0i, before which this kind made the buffer and the late kind filled it), which
//!   that kind makes at the head of the frame and copies the frame's pyramid into at the pyramid's end: the
//!   pyramid's own buffer does hold the frame before's
//!   depth until this frame's pyramid pass, but the graph refuses a pass that uses a resource before the pass
//!   that makes it (`GraphErrorKind::CreatedAfterUse`), and the pyramid's pass is after the geometry pass. What
//!   is behind it is kept back in the late queues; the rest is drawn in the geometry pass. A view tests only when
//!   its place in the pyramid is the frame before's ([`pyramid::lay_out`], which this kind runs as the pyramid's
//!   does, and remembers), and its kernels only when the late kernels ran the frame before ([`LATE_STATE`], which
//!   the late kind writes: what an early cull keeps back is drawn by them alone) and the pyramid was ever written
//!   (its coarsest texel is not 0: `clusters::layout::VIEW_PYRAMID_TOP`).
//! - *Late*: the view's late block ([`LATE_VIEWS`]) tests this frame's pyramid; what it uncovers is counted in
//!   the view's late bins, which follow every view's early ones, and drawn by this kind's **late records**
//!   (`raster::LATE`): the geometry pass draws them in a second pass over its targets after the late bins are
//!   filled, and the colour pass with the rest.
//!
//! **The kernels are asked for ahead** (the review's K57). A frame with a model row and a view that draws clusters
//! ([`Plan::wanted`]) asks for the kernels whether or not it has an instance to cull: the cameras' both phases
//! (`clusters_late.rs` asks for its own) and, where the frame's settings give the sun cascades, the shadow views'.
//! So a mesh that starts to be drawn by its clusters does not wait for them. On a device they have no layouts on,
//! [`KERNELS_PASS`] is declared to make them, and the keys are asked for in the frame after.
//!
//! **So are a bin's own pipelines** (its material's, with this kind's chunks; FX35, K57's end): the geometry
//! pass's, the colour pass's and the cascades'. The passes own those keys and ask for each record's, so the kind
//! gives every cluster view a record of each bin to come (`plan.rs`: the bins of a drawable that is seen, not
//! flagged `CLUSTERED` yet, and whose mesh names a live model) that is keyed as the bin's draws will be and draws
//! nothing ([`bin_record`]; the scene passes' `scene::warms`), and every cascade row the clusters draw into one of
//! each shadow bin to come ([`caster_record`]; such a row is in the frame only when its layer is drawn, which the
//! frame a caster comes in and the frame the clusters start to draw in both are). Nothing is given where no view
//! draws clusters, and a bin the frame draws asks by its draw.
//!
//! **Streaming** (task D8b″; `crate::clusters::streaming`). The cuts of both phases mark the groups they drew and
//! the finer groups they found out of the pool ([`COUNTED`]'s marks). [`MARKS_PASS`], declared before the tonemap's module (so
//! after the late kind's cut, whichever frame has one) reads the marks back, at most [`MARKS_IN_FLIGHT`] requests on
//! their way at once. An answer is handed to the store, which keeps each page's last frame wanted and drawn, and the
//! cluster page table's `wanted` and `drawn` are written from it in the kind's first run of the frame that finds
//! the answer. Marks asked for under another `Store::layout` than the store's when they are answered are of other
//! groups: dropped and counted ([`ClustersEarly::marks_dropped`]), as is an answer that is not the marks' size.
//!
//! A frame with no cluster view or no cluster instance declares nothing but the store; one with no view with a
//! pixel declares no camera cull. The limits are
//! `crate::clusters::plan`'s (views, instances, bins a frame, a view's queues) and are counted there and in the
//! kernels' counters, which are read back a frame late ([`ClustersEarly::counters`]: the early phase's; the frame's
//! are the late kind's).

use alloc::vec::Vec;

use render_abi::tables::{
    caster_key, material_flags, material_surface, mesh_vertex_layout, pass_flags, pass_kind, pass_name,
    shadow_quality, surface_flags,
};
use render_abi::Pass as PassRow;
use render_device::readback::READBACK_KEEP_FRAMES;
use render_device::{
    buffer_usage, ComputePipelineDesc, Device, DeviceError, ReadbackId, ReadbackState, ShaderId,
};
use render_shader::geometry::GeometryVariant;

use super::mesh::{brings_code, CASTER_HASHED};
use super::pyramid::{self, Place};
use super::{
    key, raster, streams, tables, Buffer, BufferSlot, Call, CasterPlan, DataLayout, DrawRecord, Hook, Hooks,
    Instances, Kind, Run, Setup, ShaderWords, StreamLayout, ViewPlan, BASE_MAP, CASTER_TURN,
    DRAW_TEXTURES,
};
use crate::clusters::drops;
use crate::clusters::kernels;
use crate::clusters::layout::*;
use crate::clusters::plan::{self, Phase, Plan, Tested};
use crate::clusters::shadow;
use crate::clusters::store::{PoolFrame, Store, RECORD_WORDS, TABLE_CLUSTERS, TABLE_GROUPS, TABLE_NODES};
use crate::clusters::streaming;
use crate::gpu::Label;
use crate::graph::spec::{
    Args, Bind, Binding, Dispatch, PassSpec, Readback, Repeat, Source, SpecRun, Step,
};
use crate::graph::{self, BufferDecl, BufferRange, GraphState, PassId, PassWork};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::{Capacities, FrameContext, Status};

/// The graph pass that makes the frame's buffers and uploads its records.
pub const FRAME_PASS: &str = "clustersFrame";
/// The graph pass that keeps the store's buffers and writes what changed in them.
pub const STORE_PASS: &str = "clustersStore";
/// The graph pass of a frame that asks for the kernels ahead on a device they have no layouts on yet (K57): it uses no
/// resource and records nothing, and is there for the kind's `execute` to make the layouts in.
pub const KERNELS_PASS: &str = "clustersKernels";
/// The graph pass that copies the pool into the larger one, in a frame that grows it.
pub const GROW_PASS: &str = "clustersPoolGrow";
/// The graph pass that reads the frame's marks back (the module's notes, "Streaming").
pub const MARKS_PASS: &str = "clustersMarks";
/// The module of the core frame [`MARKS_PASS`] is declared before: every cut of the frame is declared by then.
pub const MARKS_BEFORE: Pass = Pass::Tonemap;
/// The requests for the marks on their way at once, at most: an answer takes a frame at least, so one alone would
/// give marks every other frame at best.
pub const MARKS_IN_FLIGHT: usize = 2;
/// The views' blocks (`VIEW_*`), [`VIEW_STRIDE`] bytes apart.
pub const VIEWS: &str = "clusters.views";
/// The instances' records (`INSTANCE_*`).
pub const INSTANCES: &str = "clusters.instances";
/// The bin map (`BIN_MAP_WORDS` words an entry).
pub const BIN_MAP: &str = "clusters.binMap";
/// The scene's node, group and cluster records: persistent, the store's words. The pages' bytes are the pool,
/// whose name is the store's (`Store::pool`).
pub const NODES: &str = "clusters.nodes";
pub const GROUPS: &str = "clusters.groups";
pub const RECORDS: &str = "clusters.records";
/// The queues' headers and their items.
pub const QUEUES: &str = "clusters.queues";
pub const ITEMS: &str = "clusters.items";
/// What the kernels count, in one buffer (`COUNTED_*`, where the layout says why): the views' counters
/// (`COUNTER_*`, [`plan::VIEWS_MOST`] records, read back), the scatter's dispatch sizes (a record a view), and the
/// streaming marks (`MARK_*`, two bits a group, read back).
pub const COUNTED: &str = "clusters.counted";
/// The cut's dispatch sizes, a record a view: the walk writes them and the cut is sized by them.
pub const CUT_SIZES: &str = "clusters.cutSizes";
/// The bins (`BIN_*`), the draw list (its header's flags are the frame's upload, the rest the bins' kernel's) and
/// the bins' draw arguments.
pub const BINS: &str = "clusters.bins";
pub const LIST: &str = "clusters.list";
pub const ARGS: &str = "clusters.args";
/// The views' late blocks: [`VIEWS`] again with `VIEW_PHASE` late, this frame's pyramid and the views' late bins.
pub const LATE_VIEWS: &str = "clusters.lateViews";
/// What the late kind tells the next frame's early kernels (`LATE_STATE_*`): persistent, made here, written there.
pub const LATE_STATE: &str = "clusters.lateState";
/// The depth pyramid the late cull tests (`pyramid.rs`' contract): the pyramid kind's, read by name.
pub const PYRAMID: &str = pyramid::PYRAMID;
/// The pyramid of the frame before, which the early cull tests: the pyramid kind's kept pyramid, read by name
/// (`pyramid.rs`' contract says who makes and fills it, and why a copy).
pub const PYRAMID_BEFORE: &str = pyramid::BEFORE;
/// The corners' vertex buffer: one vertex of zeros, which every corner reads wherever its bin's draw starts
/// ([`StreamLayout::slot_0_constant`]; the chunk pulls the vertex by its index).
pub const CORNERS: &str = "clusters.corners";
/// The template's instance record of a cluster draw: one, which the chunks do not read.
pub const INSTANCE: &str = "clusters.instance";
/// The shadow views' blocks (`VIEW_*`, [`VIEW_STRIDE`] bytes apart; task D8b4): a block a cascade pass row the
/// clusters draw into, in the rows' order.
pub const SHADOW_VIEWS: &str = "clusters.shadowViews";
/// What the shadow kernels bind where the cameras' bind the kept pyramid: a few words nobody reads (a shadow
/// view's block tests no pyramid). The kept pyramid itself is made by a kind after this one in the table, so a
/// pass declared before the shadow passes cannot bind it (`GraphErrorKind::CreatedAfterUse`).
pub const NO_PYRAMID: &str = "clusters.noPyramid";
/// The caster templates' worlds of a cluster draw in a shadow map: one identity matrix, which the chunk does not
/// read (it places a vertex by its cluster's instance's matrix).
pub const WORLDS: &str = "clusters.worlds";

/// The layout a bin's draws read [`CORNERS`] by: position, normal, UV, and a colour where the bin draws its meshes'.
const fn corner_layout(coloured: bool) -> u16 {
    if coloured {
        mesh_vertex_layout::POSITION_NORMAL_UV_COLOR
    } else {
        mesh_vertex_layout::POSITION_NORMAL_UV
    }
}

/// What a scene pass keys a draw of `bin` by, as a record of this kind over `corners`: its vertices' layout, its
/// material's variant, shader and maps, and its winding. The bin's draws add where their clusters are; a bin to
/// come's record is this alone, which draws nothing (no instance) and is asked for all the same.
fn bin_record(plan: &ViewPlan<'_>, bin: &plan::Bin, corners: BufferSlot) -> DrawRecord {
    let c = plan.tables;
    let material = bin.material;
    let at = material as usize;
    let mut variant = GeometryVariant::NORMAL | GeometryVariant::UV;
    // as a mesh's range of a mesh with tangents: the pages' stored tangents, which the pull hands the
    // template (`clusters_pull.wgsl`), so a tangent-space normal map is read in the mesh's own frame
    if bin.tangents {
        variant |= GeometryVariant::TANGENT;
    }
    // as a mesh's range of a lightmapped batch, whether or not its atlas is there: the records say that. The second
    // UV set is the pages'
    if bin.lightmapped {
        variant |= GeometryVariant::UV2 | GeometryVariant::LIGHTMAP;
    }
    let mut maps = 0u8;
    let mut needs_base = false;
    if material != 0 {
        if c.material_surface[at] == material_surface::CUTOUT {
            variant |= GeometryVariant::CUTOUT;
        }
        if c.material_flags[at] & material_flags::DOUBLE_SIDED != 0 {
            variant |= GeometryVariant::TWO_SIDED;
        }
        if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
            variant |= GeometryVariant::NORMAL_MAP_GREEN_DOWN;
        }
        // as a mesh of the material (`passes/kinds/mesh.rs`): an object-space normal map's frame is the
        // cluster's instance's (`clusters_scene.wgsl`), a hashed cutout's threshold is made from the
        // pulled vertex, and its meshes' colours are pulled where it multiplies by them.
        if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_OBJECT_SPACE != 0 {
            variant |= GeometryVariant::NORMAL_MAP_OBJECT_SPACE;
        }
        if c.material_surface_flags[at] & surface_flags::HASHED_ALPHA != 0 {
            variant |= GeometryVariant::ALPHA_HASHED;
        }
        if bin.coloured {
            variant |= GeometryVariant::VERTEX_COLOR;
        }
        maps = plan.maps(material);
        for (texture, handles) in c.material_textures.iter().enumerate() {
            if handles.get(at).is_none_or(|&handle| handle == 0) {
                maps &= !(1 << texture);
            }
        }
        needs_base = c.material_surface[at] == material_surface::CUTOUT
            && c.material_textures[0]
                .get(at)
                .is_some_and(|&handle| handle != 0);
        if needs_base {
            maps |= BASE_MAP;
        }
    }
    let winding = if bin.mirrored { raster::MIRRORED } else { 0 };
    DrawRecord::own(ClustersEarly::KEY, corners, BufferSlot::NONE)
        .with_vertices(corner_layout(bin.coloured), 0, false)
        .with_surface(material, variant, winding)
        .with_shader(c.material_shader.words(at))
        .with_textures(if bin.lightmapped { c.lightmap_textures(bin.batch as usize) } else { [0; DRAW_TEXTURES] })
        .with_maps(maps, if needs_base { BASE_MAP } else { 0 })
}

/// What a shadow pass keys a caster of `bin` by, as a record of this kind over `corners`: the caster a mesh of the
/// bin's material is drawn as (`mesh.rs`' `caster_range`). As [`bin_record`]: the bin's draw adds its clusters.
fn caster_record(plan: &CasterPlan<'_>, bin: &shadow::Bin, corners: BufferSlot) -> DrawRecord {
    let c = plan.tables;
    // solid for row 0, which is every material with nothing to test and no code
    let at = bin.material as usize;
    let shader = c.material_shader.words(at);
    let coded = brings_code(&shader);
    let mut variant = caster_key::NORMAL | caster_key::UV;
    if bin.two_sided {
        variant |= caster_key::DOUBLE_SIDED;
    }
    let mut tested = 0;
    // a cutout tests its texture, or runs its own code over the white fallback's alpha
    if at != 0
        && at < c.material_surface.len()
        && c.material_surface[at] == material_surface::CUTOUT
        && (c.material_texture[at] != 0 || coded)
    {
        variant |= caster_key::CUTOUT;
        let radians = c.material_rotation[at];
        if radians != 0.0 && radians.is_finite() {
            variant |= u32::from(CASTER_TURN);
        }
        // K29: the hash is taken at the pulled position (`clusters_caster.wgsl`: the contract's `rest`)
        if c.material_surface_flags[at] & surface_flags::HASHED_ALPHA != 0 {
            variant |= CASTER_HASHED;
        }
        tested = bin.material;
    }
    // nothing is culled from both sides, so the winding does not matter there
    let winding = if bin.mirrored && !bin.two_sided { raster::MIRRORED } else { 0 };
    let mut record = DrawRecord::own(ClustersEarly::KEY, corners, BufferSlot::NONE)
        .with_vertices(corner_layout(false), 0, false)
        .with_shader(shader)
        .with_surface(tested, variant as u16, winding);
    // a shader that is not the built-in reads the row's own block and textures (seam S0h)
    if shader != ShaderWords::default() {
        record = record.with_own(bin.material);
    }
    record
}

/// Whether pass row `row` is a shadow row the clusters draw into, a cascade's or a local light's (`shadow.rs`, "A
/// shadow view"): where a shadow bin to come is asked for, whether or not the frame has a shadow view yet.
fn is_shadow_row(frame: &FrameContext, row: usize) -> bool {
    let passes = frame.scene.passes();
    if row >= usize::from(frame.settings.pass_count).min(passes.capacity() as usize) {
        return false;
    }
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
    let (kinds, flags) = unsafe { (passes.column(PassRow::kind), passes.column(PassRow::flags)) };
    matches!(kinds[row], pass_kind::CASCADE | pass_kind::LOCAL_SPOT | pass_kind::LOCAL_POINT_FACE)
        && flags[row] & pass_flags::CLUSTERS != 0
}
/// The template's instance record.
const INSTANCE_BYTES: u64 = render_shader::geometry::INSTANCE_STRIDE as u64;
/// The counters' bytes: what is read back.
const COUNTERS_BYTES: u64 = (plan::VIEWS_MOST * COUNTERS_WORDS * 4) as u64;
/// The shadow views' counters, which follow the cameras' in [`COUNTED`]: where, and their bytes.
const SHADOW_COUNTERS_AT: u64 = COUNTERS_BYTES;
const SHADOW_COUNTERS_BYTES: u64 = (SHADOW_VIEWS_MOST * COUNTERS_WORDS * 4) as u64;
/// A shadow view's dispatch sizes follow the cameras' in each of the two places: how far, in bytes.
const SHADOW_SIZES: u64 = (plan::VIEWS_MOST * DISPATCH_WORDS * 4) as u64;
/// The frames whose shadow views are remembered until their counters are answered: as many as the device keeps a
/// readback, after which no answer comes and the views were not heard (K64; a readback takes a frame at least, and
/// two are on their way at most).
const ASKED_KEPT: usize = READBACK_KEEP_FRAMES as usize;
/// Where the scatter's sizes and the marks start in [`COUNTED`], in bytes.
pub(super) const SIZES_AT: u64 = (COUNTED_SIZES * 4) as u64;
const MARKS_AT: u64 = (COUNTED_MARKS * 4) as u64;
/// The instances a write of [`INSTANCES`] carries.
const CHUNK: usize = 256;

pub const WALK_LABEL: &str = "clustersWalk/kernel/hierarchy";
pub const CUT_LABEL: &str = "clustersCut/kernel/clusters";
pub const BIN_LABEL: &str = "clustersBin/kernel/draws";

/// A view's block of `views` ([`VIEWS`], [`LATE_VIEWS`]): a repetition's.
pub(super) const fn view_block(binding: u32, views: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(views), Bind::Uniform).each(VIEW_BYTES, VIEW_STRIDE)
}

pub(super) const fn uniform(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::Uniform)
}

pub(super) const fn read(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::StorageRead)
}

pub(super) const fn read_write(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::StorageReadWrite)
}

pub(super) const fn write(binding: u32, name: &'static str) -> Binding {
    Binding::new(binding, Source::Graph(name), Bind::StorageWrite)
}

/// The hierarchies' walk: a thread an instance.
pub static WALK: PassSpec<'static> = PassSpec {
    first_key: 0,
    timing: pass_name::CLUSTERS_EARLY,
    bindings: &[
        view_block(0, VIEWS),
        read(1, INSTANCES),
        read(2, NODES),
        read(3, GROUPS),
        read_write(4, QUEUES),
        write(5, ITEMS),
        read_write(6, COUNTED),
        read_write(7, CUT_SIZES),
        read(8, PYRAMID_BEFORE),
        uniform(9, LATE_STATE),
    ],
    steps: &[Step {
        entry: "walk",
        dispatch: Dispatch::Count {
            counter: 0,
            per_group: WORKGROUP,
        },
    }],
    module: kernels::WALK,
    ..PassSpec::compute("clustersWalk", WALK_LABEL, Pass::ClustersEarly.id())
};

/// The cut: a thread a queued cluster, sized by what the walk queued.
pub static CUT: PassSpec<'static> = PassSpec {
    first_key: 8,
    bindings: &[
        view_block(0, VIEWS),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read_write(4, QUEUES),
        read_write(5, ITEMS),
        read_write(6, BINS),
        read_write(7, COUNTED),
        read(8, PYRAMID_BEFORE),
        uniform(9, LATE_STATE),
    ],
    steps: &[Step {
        entry: "cut",
        dispatch: Dispatch::Indirect {
            source: Source::Graph(CUT_SIZES),
            offset: 0,
            stride: (DISPATCH_WORDS * 4) as u64,
        },
    }],
    readbacks: &[Readback {
        name: COUNTED,
        range: BufferRange::new(0, COUNTERS_BYTES),
        in_flight: 2,
    }],
    module: kernels::CUT,
    ..PassSpec::compute("clustersCut", CUT_LABEL, Pass::ClustersEarly.id())
};

/// The bins: their starts and draw arguments, then the visible clusters scattered into the draw list.
pub static BIN: PassSpec<'static> = PassSpec {
    first_key: 16,
    bindings: &[
        view_block(0, VIEWS),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read(4, QUEUES),
        read(5, ITEMS),
        read_write(6, BINS),
        write(7, LIST),
        read_write(8, ARGS),
    ],
    steps: &[
        Step {
            entry: "prefix",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        },
        Step {
            entry: "scatter",
            // the sizes the cut raised, in a buffer this pass does not bind
            dispatch: Dispatch::Indirect {
                source: Source::Graph(COUNTED),
                offset: SIZES_AT,
                stride: (DISPATCH_WORDS * 4) as u64,
            },
        },
    ],
    module: kernels::BIN,
    ..PassSpec::compute("clustersBin", BIN_LABEL, Pass::ClustersEarly.id())
};

const SPECS: [&PassSpec<'static>; 3] = [&WALK, &CUT, &BIN];

pub const SHADOW_WALK_LABEL: &str = "clustersShadowWalk/kernel/hierarchy";
pub const SHADOW_CUT_LABEL: &str = "clustersShadowCut/kernel/clusters";
pub const SHADOW_BIN_LABEL: &str = "clustersShadowBin/kernel/draws";

/// The shadow views' walk (task D8b4): [`WALK`]'s module over [`SHADOW_VIEWS`], a repetition a shadow view. The
/// kept pyramid's place is a buffer nobody reads; the late state is bound and not read (a shadow view tests no
/// pyramid). Timed under the shadow cull's name.
pub static SHADOW_WALK: PassSpec<'static> = PassSpec {
    first_key: 24,
    timing: pass_name::CLUSTER_SHADOW_CULL,
    bindings: &[
        view_block(0, SHADOW_VIEWS),
        read(1, INSTANCES),
        read(2, NODES),
        read(3, GROUPS),
        read_write(4, QUEUES),
        write(5, ITEMS),
        read_write(6, COUNTED),
        read_write(7, CUT_SIZES),
        read(8, NO_PYRAMID),
        uniform(9, LATE_STATE),
    ],
    steps: &[Step {
        entry: "walk",
        dispatch: Dispatch::Count {
            counter: 0,
            per_group: WORKGROUP,
        },
    }],
    module: kernels::WALK,
    ..PassSpec::compute("clustersShadowWalk", SHADOW_WALK_LABEL, Pass::ClustersEarly.id())
};

/// The shadow views' cut: [`CUT`]'s module, sized by the shadow views' records of [`CUT_SIZES`] (after the
/// cameras'), and their counters read back.
pub static SHADOW_CUT: PassSpec<'static> = PassSpec {
    first_key: 32,
    bindings: &[
        view_block(0, SHADOW_VIEWS),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read_write(4, QUEUES),
        read_write(5, ITEMS),
        read_write(6, BINS),
        read_write(7, COUNTED),
        read(8, NO_PYRAMID),
        uniform(9, LATE_STATE),
    ],
    steps: &[Step {
        entry: "cut",
        dispatch: Dispatch::Indirect {
            source: Source::Graph(CUT_SIZES),
            offset: SHADOW_SIZES,
            stride: (DISPATCH_WORDS * 4) as u64,
        },
    }],
    readbacks: &[Readback {
        name: COUNTED,
        range: BufferRange::new(SHADOW_COUNTERS_AT, SHADOW_COUNTERS_BYTES),
        in_flight: 2,
    }],
    module: kernels::CUT,
    ..PassSpec::compute("clustersShadowCut", SHADOW_CUT_LABEL, Pass::ClustersEarly.id())
};

/// The shadow views' bins: [`BIN`]'s module, the scatter sized by the shadow views' records of [`COUNTED`]'s sizes.
pub static SHADOW_BIN: PassSpec<'static> = PassSpec {
    first_key: 40,
    bindings: &[
        view_block(0, SHADOW_VIEWS),
        read(1, INSTANCES),
        read(2, RECORDS),
        read(3, BIN_MAP),
        read(4, QUEUES),
        read(5, ITEMS),
        read_write(6, BINS),
        write(7, LIST),
        read_write(8, ARGS),
    ],
    steps: &[
        Step {
            entry: "prefix",
            dispatch: Dispatch::Fixed([1, 1, 1]),
        },
        Step {
            entry: "scatter",
            dispatch: Dispatch::Indirect {
                source: Source::Graph(COUNTED),
                offset: SIZES_AT + SHADOW_SIZES,
                stride: (DISPATCH_WORDS * 4) as u64,
            },
        },
    ],
    module: kernels::BIN,
    ..PassSpec::compute("clustersShadowBin", SHADOW_BIN_LABEL, Pass::ClustersEarly.id())
};

const SHADOW_SPECS: [&PassSpec<'static>; 3] = [&SHADOW_WALK, &SHADOW_CUT, &SHADOW_BIN];
/// Every spec of the kind: what its pipeline keys are found among.
const ALL_SPECS: [&PassSpec<'static>; 6] = [&WALK, &CUT, &BIN, &SHADOW_WALK, &SHADOW_CUT, &SHADOW_BIN];

/// A frame's shadow views, kept until their counters are answered: which row each was, the
/// rooms it had, and the store's version when it was drawn. Every one ends heard (`ClustersEarly::shadow_answers`)
/// or not heard (`ClustersEarly::unheard`), or is of a frame whose maps were let go already.
#[derive(Clone, Copy, Debug)]
struct Asked {
    /// The frame, plus 1; 0: none.
    frame: u32,
    count: u8,
    /// The frame let its still and whole rows' maps go itself (`ClustersEarly::let_go`): silence costs nothing.
    let_go: bool,
    version: u32,
    views: [AskedView; SHADOW_VIEWS_MOST],
}

/// One view of [`Asked`].
#[derive(Clone, Copy, Debug, Default)]
struct AskedView {
    row: shadow::Row,
    room: shadow::Room,
}

impl Default for Asked {
    fn default() -> Self {
        Asked {
            frame: 0,
            count: 0,
            let_go: false,
            version: 0,
            views: [AskedView::default(); SHADOW_VIEWS_MOST],
        }
    }
}

/// The channel the marks are read back under: one of the cut's own (a spec's channels are sixteen), past the
/// indices a spec's readbacks take (`graph::spec::READBACKS_MOST`), so the cut's `answers` never takes it.
fn marks_channel() -> u32 {
    CUT.channel(0xF)
}

/// What a view's cull counted, a frame or more ago (`COUNTER_*`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counted {
    /// The frame the counts are of.
    pub frame: u32,
    pub words: [u32; COUNTERS_WORDS],
}

/// The clusters' cull and draws.
#[derive(Debug, Default)]
pub struct ClustersEarly {
    plan: Plan,
    walk: SpecRun,
    cut: SpecRun,
    bin: SpecRun,
    /// The shadow views' kernels (task D8b4).
    shadow_walk: SpecRun,
    shadow_cut: SpecRun,
    shadow_bin: SpecRun,
    /// The frame whose buffers [`FRAME_PASS`] was last declared for, and the last frame that declared the shadow
    /// kernels.
    declared: Option<u32>,
    shadow_culled: Option<u32>,
    /// The cascade layers this frame's shadow views draw. And whether it has a shadow view, of any light.
    shadow_layers: u32,
    shadowed: bool,
    /// The shadow views of the last frames, until their counters are answered.
    asked: Vec<Asked>,
    /// The shadow views' counters last read back, by shadow view of the frame they are of. And the instances the
    /// cascades' alone count.
    shadow_counted: Vec<Counted>,
    shadow_instances: u32,
    /// The shadow counters (R141): see [`Self::shadow_stats`].
    shadow_stats: [u32; 2],
    /// What the shadow views had no room for, as last said on the error ring; and what the shadow plan left out
    /// (K66).
    said_shadows: drops::Said,
    said_plan: drops::SaidPlan,
    /// The models' records and pages.
    store: Store,
    /// This frame's [`FRAME_PASS`], [`STORE_PASS`] and [`GROW_PASS`].
    frame_pass: PassId,
    store_pass: PassId,
    grow_pass: PassId,
    /// This frame's [`KERNELS_PASS`].
    kernels_pass: PassId,
    /// The pool's buffers this frame, as declared.
    pool: Option<PoolFrame>,
    /// The pyramid's places this frame ([`pyramid::lay_out`]), and those of the last frame that declared a cull.
    places: [Place; plan::VIEWS_MOST],
    place_count: usize,
    places_before: [Place; plan::VIEWS_MOST],
    places_before_count: usize,
    /// The last frame that declared a cull.
    culled: Option<u32>,
    /// Whether this frame's early blocks test the pyramid: the frame before declared a cull with these places.
    early_tests: bool,
    /// Instances of the frame whose model row's `data` is not the store's token: hidden.
    pub instances_stale: u32,
    /// The instance records a write carries.
    scratch: Vec<u32>,
    /// The counters last read back, by cluster view.
    counted: [Counted; plan::VIEWS_MOST],
    /// Readbacks of the counters the device dropped or answered short.
    pub readbacks_dropped: u32,
    /// This frame's [`MARKS_PASS`].
    marks_pass: PassId,
    /// The marks asked for and not taken yet, and the store's layout each was asked under.
    marks_asked: [ReadbackId; MARKS_IN_FLIGHT],
    marks_layout: [u32; MARKS_IN_FLIGHT],
    /// The frame of the marks the page rows were last written from.
    marks_written: u32,
    /// Marks answered and not taken: asked for under another layout of the store, or not the marks' size.
    pub marks_dropped: u32,
    /// Requests for the marks the device had no readback slot for: asked again the frame after.
    pub marks_refused: u32,
    /// What the early phase had no room for, as last said on the error ring.
    said: drops::Said,
}

impl ClustersEarly {
    /// The module of the core frame the cameras' kernels are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;
    /// The module of the core frame the store's and the frame's passes and the shadow views' kernels are declared
    /// before (task D8b4).
    pub const SHADOWS_BEFORE: Pass = Pass::Shadows;

    /// The frame's first declarations, before the shadow passes: the plan, the store's buffers, the frame's
    /// buffers when there is something to walk, and the shadow views' kernels when the frame has shadow views.
    fn setup_frame(&mut self, setup: &mut Setup<'_>) {
        let frame = setup.frame.settings.frame;
        self.marks_pass = PassId::NONE;
        self.frame_pass = PassId::NONE;
        self.store_pass = PassId::NONE;
        self.grow_pass = PassId::NONE;
        self.pool = None;
        self.shadow_layers = 0;
        self.shadowed = false;
        self.shadow_stats = [0; 2];
        self.shadow_walk.idle();
        self.shadow_cut.idle();
        self.shadow_bin.idle();
        self.plan.build(setup.frame);
        if self.store.held() {
            self.declare_store(setup.graph);
        }
        // nothing to walk while no model's records are in
        if !self.plan.draws() || self.store.models() == 0 {
            return;
        }
        self.declare(setup.graph);
        self.declared = Some(frame);
        let shadows = &self.plan.shadows;
        let count = shadows.views().len();
        if count == 0 {
            return;
        }
        // the frame's shadow views, remembered until their counters are answered
        let mut asked = Asked {
            frame: frame.wrapping_add(1).max(1),
            count: count as u8,
            version: self.store.version(),
            ..Asked::default()
        };
        for (view, slot) in asked.views.iter_mut().zip(shadows.views()) {
            *view = AskedView { row: slot.row(), room: slot.room };
            self.shadow_layers |= slot.layer().map_or(0, |layer| 1 << layer);
        }
        self.shadowed = true;
        // no page is in: no cluster has a vertex to pull, and `caster_draws` gives no record. The kernels are
        // not declared, so the maps are let go as for kernels that did not run (`execute`).
        if self.store.pool().is_none() {
            return;
        }
        // (the views this place held are as old as the device keeps a readback: no answer comes for them)
        self.unheard(frame as usize % ASKED_KEPT);
        self.asked[frame as usize % ASKED_KEPT] = asked;
        self.shadow_culled = Some(frame);
        let mut repeats = [Repeat::ONCE; SHADOW_VIEWS_MOST];
        for repeat in &mut repeats[..count] {
            repeat.counts[0] = self.plan.instances();
        }
        let args = Args {
            repeats: &repeats[..count],
            rows: [0; 4],
            given: &[],
            first: 0,
        };
        self.shadow_walk.setup(&SHADOW_WALK, setup, &args);
        self.shadow_cut.setup(&SHADOW_CUT, setup, &args);
        self.shadow_bin.setup(&SHADOW_BIN, setup, &args);
    }

    /// Asks for the kernels this frame does not declare, where a model row and a view that draws clusters are there
    /// (the module's notes, "The kernels are asked for ahead"). After [`Self::setup_frame`].
    fn ask_ahead(&mut self, setup: &mut Setup<'_>) {
        self.kernels_pass = PassId::NONE;
        if !Plan::wanted(setup.frame) {
            return;
        }
        let frame = setup.frame.settings.frame;
        let mut ready = true;
        if self.declared != Some(frame) {
            ready &= self.walk.ask_ahead(&WALK, setup);
            ready &= self.cut.ask_ahead(&CUT, setup);
            ready &= self.bin.ask_ahead(&BIN, setup);
        }
        // (a tier with shadows draws cascades or local maps, or will when a light of either comes)
        if self.shadow_culled != Some(frame) && setup.frame.settings.shadow_quality != shadow_quality::OFF {
            ready &= self.shadow_walk.ask_ahead(&SHADOW_WALK, setup);
            ready &= self.shadow_cut.ask_ahead(&SHADOW_CUT, setup);
            ready &= self.shadow_bin.ask_ahead(&SHADOW_BIN, setup);
        }
        if !ready {
            let mut pass = setup.graph.add_pass(KERNELS_PASS);
            pass.work(PassWork::Copy);
            self.kernels_pass = pass.id();
        }
    }

    /// Makes every kernel's layout on the frame's device: [`KERNELS_PASS`]'s work.
    fn attach_kernels<D: Device>(&mut self, device: &mut D) -> Status {
        let mut status = Status::Ok;
        for (spec, run) in [
            (&WALK, &mut self.walk),
            (&CUT, &mut self.cut),
            (&BIN, &mut self.bin),
            (&SHADOW_WALK, &mut self.shadow_walk),
            (&SHADOW_CUT, &mut self.shadow_cut),
            (&SHADOW_BIN, &mut self.shadow_bin),
        ] {
            let this = run.attach(spec, device);
            if status == Status::Ok {
                status = this;
            }
        }
        status
    }

    /// The frame's clusters: its views, instances and bins, and what was left out.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }

    /// What cluster view `slot`'s cull counted, when last read back.
    pub fn counters(&self, slot: usize) -> Counted {
        self.counted.get(slot).copied().unwrap_or_default()
    }

    /// What shadow view `slot`'s cull counted, when last read back: by its place among the shadow views of the
    /// frame the counts are of.
    pub fn shadow_counters(&self, slot: usize) -> Counted {
        self.shadow_counted.get(slot).copied().unwrap_or_default()
    }

    /// The clusters' shadow counters (R141; `Diagnostics.cluster_shadow_*`), of the last frame
    /// drawn. Word 0: **the cluster instances drawn into cascades**, over the frame's shadow views (an instance
    /// once a view that takes it), as the views' counters last read back count them (the kernels count on the
    /// GPU: a frame or more late, as every such count; a local light's views are not counted in). Word 1: **the
    /// cascade layers the clusters drew into** this frame. Both 0 for a frame with no shadow view, and for one whose shadow kernels did not run.
    pub fn shadow_stats(&self) -> [u32; 2] {
        self.shadow_stats
    }

    /// The models' records and pages in the core.
    pub fn store(&self) -> &Store {
        &self.store
    }

    /// Sets the views' error threshold (`Plan::set_pixel_error`): the frame's blocks carry it from the next frame
    /// declared. For the boundary's call (`crate::clusters::set_pixel_error`).
    pub fn set_pixel_error(&mut self, pixels: f32) -> f32 {
        self.plan.set_pixel_error(pixels)
    }

    /// The store, for the boundary's calls (`crate::clusters::with_store`).
    pub fn store_mut(&mut self) -> &mut Store {
        &mut self.store
    }

    /// Declares the store's buffers, their uploads, and the pool's copy in a frame that grows it.
    fn declare_store(&mut self, graph: &mut GraphState) {
        // sized in powers of two, so a model more seldom makes a table anew; with every usage a frame may make of
        // them, so a frame that draws no cluster keeps the same buffers
        let table = |records: u32, words: usize| {
            BufferDecl::array(4, u64::from(records.max(1).next_power_of_two()) * words as u64)
                .usage(buffer_usage::STORAGE)
                .persistent()
        };
        let pool_decl = |bytes: u64| {
            BufferDecl::new(bytes)
                .usage(buffer_usage::STORAGE | buffer_usage::COPY_SRC | buffer_usage::COPY_DST)
                .persistent()
        };
        self.pool = self.store.pool();
        let [nodes, groups, clusters] = self.store.counts();
        // one pass makes every buffer of the store, the pool it grows from too: a buffer is its maker's (the graph
        // names it by the pass that makes it), and the pool must stay the buffer it was
        let mut pass = graph.add_pass(STORE_PASS);
        pass.create_buffer(NODES, table(nodes, RECORD_WORDS[TABLE_NODES]))
            .create_buffer(GROUPS, table(groups, RECORD_WORDS[TABLE_GROUPS]))
            .create_buffer(RECORDS, table(clusters, RECORD_WORDS[TABLE_CLUSTERS]))
            .upload(NODES)
            .upload(GROUPS)
            .upload(RECORDS);
        if let Some(pool) = self.pool {
            pass.create_buffer(pool.name, pool_decl(pool.bytes)).upload(pool.name);
            if let Some((from, from_bytes)) = pool.from {
                pass.create_buffer(from, pool_decl(from_bytes));
            }
        }
        self.store_pass = pass.id();
        if let Some(PoolFrame {
            name,
            from: Some((from, from_bytes)),
            ..
        }) = self.pool
        {
            let mut pass = graph.add_pass(GROW_PASS);
            pass.work(PassWork::Copy)
                .copy_buffer(from, BufferRange::new(0, from_bytes), name, 0);
            self.grow_pass = pass.id();
        }
    }

    /// The pool's copy into the larger one: [`GROW_PASS`]'s work, in an encoder of its own.
    fn grow<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let device = &mut *frame.device;
        let Ok(encoder) = device.encoder_begin(GROW_PASS) else {
            return Status::Device;
        };
        let copied = graph::copy(frame.graph, self.grow_pass, device, encoder);
        match (copied, device.submit(encoder)) {
            (Ok(_), Ok(())) => Status::Ok,
            _ => Status::Device,
        }
    }

    /// Writes what the store holds that its buffers do not: [`STORE_PASS`]'s work.
    fn upload_store<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.store_pass) else {
            return Status::Ok;
        };
        let mut ok = true;
        if let Some(pool) = self.pool {
            // the pool it grows from is the copy's source: with no such buffer nothing was copied, and the upload
            // finds the pages' bytes gone
            let grow = frame.graph.targets(self.grow_pass);
            let from = pool
                .from
                .and_then(|(name, _)| grow.as_ref().and_then(|grow| grow.buffer(name)));
            if let Some(buffer) = targets.buffer(pool.name) {
                ok &= self.store.upload_pool(frame.device, buffer, from);
            }
        }
        let buffers = [NODES, GROUPS, RECORDS].map(|name| targets.buffer(name));
        ok &= self.store.upload(frame.device, buffers);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }

    /// Nothing will say what the shadow views of `asked[index]` counted (K64): their counters were not asked, or
    /// the answer did not fit, or the device keeps it no longer. What their maps must hear of it is
    /// `shadow::Shadows::unheard`'s, told to the plan at the frame's next [`Self::tell`]. Nothing for a
    /// place that holds no views, or views whose maps were let go as they drew ([`Self::let_go`]).
    fn unheard(&mut self, index: usize) {
        let Some(entry) = self.asked.get_mut(index).filter(|entry| entry.frame != 0) else {
            return;
        };
        entry.frame = 0;
        if entry.let_go {
            return;
        }
        let now = self.store.version();
        for view in &entry.views[..usize::from(entry.count)] {
            self.plan.shadows.unheard(view.row, entry.version, now);
        }
    }

    /// Tells the plan the maps to draw again (`shadow::Shadows::take_again`): its next frame does, a cascade's layer or
    /// a face of a local light's map.
    fn tell<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let planner = &mut frame.frame.shadow_plan;
        self.plan.shadows.take_again(|kept| match kept {
            shadow::Again::Layer(layer) => planner.forget_layers(1 << layer),
            shadow::Again::Face { light, face } => planner.forget_local(light, face),
        });
    }

    /// The place of [`Self::asked`] that holds the shadow views of this frame, `now`, when one does.
    fn asked_now(&self, now: u32) -> Option<usize> {
        let index = now as usize % ASKED_KEPT;
        let entry = self.asked.get(index)?;
        (entry.frame == now.wrapping_add(1).max(1)).then_some(index)
    }

    /// The maps this frame's still and whole rows drew hold no cluster, or not all: the plan draws them again,
    /// and nothing more is to be heard of this frame's views (what the cut counted, if it ran, is still learnt
    /// from).
    fn let_go<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        self.plan.shadows.let_go();
        self.tell(frame);
        if let Some(index) = self.asked_now(frame.frame.settings.frame) {
            self.asked[index].let_go = true;
        }
    }

    /// Takes the shadow views' counters the device has answered (task D8b4): each row's need for its next room
    /// (`shadow::Shadows::learn`), and what a kept layer must hear of them (the module's notes): a row that had no
    /// room while more is to be had, a row that drew before its pages were in (R137), and a row nothing is
    /// answered of (K64). Then says what the shadow views had no room for. Once a frame, in the kind's first run.
    fn shadow_answers<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let version = self.store.version();
        let now = frame.frame.settings.frame;
        // the places of [`Self::asked`] whose answer did not fit
        let mut misfits = 0u32;
        let ClustersEarly {
            shadow_cut,
            shadow_counted,
            shadow_instances,
            asked,
            plan,
            readbacks_dropped,
            ..
        } = self;
        shadow_cut.answers(&SHADOW_CUT, frame.device, |_, of, answer| {
            let at = asked
                .iter()
                .position(|entry| entry.frame == of.wrapping_add(1).max(1));
            let (Some(at), true) = (at, answer.len() == SHADOW_COUNTERS_BYTES as usize) else {
                *readbacks_dropped += 1;
                if let Some(at) = at {
                    misfits |= 1 << at;
                }
                return;
            };
            // heard: waited for no longer
            asked[at].frame = 0;
            let entry = &asked[at];
            *shadow_instances = 0;
            for (n, view) in shadow_counted.iter_mut().enumerate() {
                view.frame = of;
                view.words = [0; COUNTERS_WORDS];
                if n >= usize::from(entry.count) {
                    continue;
                }
                for (k, word) in view.words.iter_mut().enumerate() {
                    let at = (n * COUNTERS_WORDS + k) * 4;
                    *word = u32::from_le_bytes([
                        answer[at],
                        answer[at + 1],
                        answer[at + 2],
                        answer[at + 3],
                    ]);
                }
                let AskedView { row, room } = entry.views[n];
                if matches!(row.map, shadow::Map::Cascade(_)) {
                    *shadow_instances = shadow_instances.saturating_add(view.words[COUNTER_VISIBLE_INSTANCES]);
                }
                plan.shadows.answer(row, room, entry.version, version, &view.words);
            }
        });
        // K64: the views whose answer did not fit, and those as old as the device keeps a readback, which no
        // answer comes for (dropped by the device, or by `SpecRun::answers` for its size)
        for index in 0..self.asked.len() {
            let entry = &self.asked[index];
            let old = entry.frame != 0 && now.wrapping_sub(entry.frame - 1) >= READBACK_KEEP_FRAMES;
            if old || misfits & (1 << index) != 0 {
                self.unheard(index);
            }
        }
        // R137: the store changed while a map waited for a page it wanted
        self.plan.shadows.store_at(version);
        self.tell(frame);
        let views = self.shadow_counted.iter().map(|view| (view.frame, &view.words));
        self.said_shadows
            .report(&mut frame.frame.results, now, views, drops::EARLY);
        // what this frame's plan left out of the shadow views (K66) and of the views (FX37), which no counter holds
        let shadows = &self.plan.shadows;
        self.said_plan.report(
            &mut frame.frame.results,
            [shadows.views_left_out, shadows.surfaces_without_bin, self.plan.surfaces_without_bin],
        );
    }

    /// Takes the marks the device has answered, oldest first, into the store; then writes the page rows' `wanted`
    /// and `drawn` when the store's marks are newer than the rows'. The module's notes, "Streaming".
    fn take_marks<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let channel = marks_channel();
        for _ in 0..MARKS_IN_FLIGHT {
            let Some(answer) = frame.device.readback_next_in(channel, channel) else {
                break;
            };
            let place = self.marks_asked.iter().position(|&id| id == answer.id);
            let layout = place.map(|place| self.marks_layout[place]);
            if let Some(place) = place {
                self.marks_asked[place] = ReadbackId::NULL;
            }
            if layout != Some(self.store.layout()) || answer.size as usize != self.store.marks_bytes() {
                frame.device.readback_cancel(answer.id);
                self.marks_dropped += 1;
                continue;
            }
            let device = &mut *frame.device;
            let taken = self
                .store
                .marks(answer.frame, |room| device.readback_take(answer.id, room).ok());
            if taken.is_none() {
                frame.device.readback_cancel(answer.id);
                self.marks_dropped += 1;
            }
        }
        let (_, marked) = self.store.marked();
        if marked != self.marks_written {
            streaming::publish(&*frame.frame, &self.store);
            self.marks_written = marked;
        }
    }

    /// Asks for the frame's marks: [`MARKS_PASS`]'s work, in an encoder of its own, after the frame's cuts were
    /// submitted. Nothing while [`MARKS_IN_FLIGHT`] requests are on their way.
    fn ask_marks<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let device = &mut *frame.device;
        let mut free = None;
        for (place, id) in self.marks_asked.iter_mut().enumerate() {
            // a request the device dropped gives its place back
            if !id.is_null() && device.readback_state(*id) == ReadbackState::Gone {
                *id = ReadbackId::NULL;
            }
            if id.is_null() && free.is_none() {
                free = Some(place);
            }
        }
        let Some(place) = free else {
            return Status::Ok;
        };
        let Ok(encoder) = device.encoder_begin(MARKS_PASS) else {
            return Status::Device;
        };
        let asked = graph::readback(
            frame.graph,
            self.marks_pass,
            COUNTED,
            device,
            encoder,
            marks_channel(),
            frame.frame.settings.frame,
        );
        let mut status = Status::Ok;
        match asked {
            Ok(Some(id)) => {
                self.marks_asked[place] = id;
                self.marks_layout[place] = self.store.layout();
            }
            Ok(None) => {}
            // every readback slot of the device is in use
            Err(DeviceError::OutOfMemory) => self.marks_refused += 1,
            Err(_) => status = Status::Device,
        }
        match device.submit(encoder) {
            Ok(()) => status,
            Err(_) => Status::Device,
        }
    }

    /// Whether this frame's early blocks test the frame before's pyramid (the module's notes say when).
    pub fn early_tests(&self) -> bool {
        self.early_tests
    }

    /// The bins of the frame: every cluster view's, both phases', then every shadow view's.
    fn bins_total(&self) -> u64 {
        u64::from(self.plan.bins_total()) + u64::from(self.plan.shadows.bins_total())
    }

    /// Where view row `view`'s pyramid is this frame.
    fn tested(&self, view: u32) -> Option<Tested> {
        self.places[..self.place_count]
            .iter()
            .find(|place| place.view == view)
            .map(|place| Tested {
                size: [place.rect[2], place.rect[3]],
                first: place.first,
            })
    }

    /// Declares the frame's buffers and their uploads.
    fn declare(&mut self, graph: &mut GraphState) {
        let p = &self.plan;
        let views = p.view_count as u64;
        let bins = self.bins_total().max(1);
        let instances = u64::from(p.instances());
        let words = |count: u64| BufferDecl::array(4, count.max(1));
        let groups = self.store.counts()[TABLE_GROUPS];
        let args = BufferDecl::array(4, bins * DRAW_ARGS_WORDS as u64).usage(buffer_usage::INDIRECT);
        // a record every view a frame may have, the cameras' and then the shadow views': a place is the layout's
        let sizes = BufferDecl::array(4, (COUNTED_VIEWS * DISPATCH_WORDS) as u64).usage(buffer_usage::INDIRECT);
        // the counters and the scatter's sizes of every view a frame may have, then the marks: their places are
        // the layout's whatever the frame's views
        let counted = BufferDecl::array(4, (COUNTED_MARKS + marks_words(groups)) as u64)
            .usage(buffer_usage::INDIRECT);
        // the shadow views' rooms follow the cameras' (R133: from what each needed, not a share a view), in
        // powers of two over them all so that a room that moves a little makes no buffer anew
        let shadows = &p.shadows;
        let shadow_views = shadows.views().len() as u64;
        let most = |count: u32| if count == 0 { 0 } else { u64::from(count.next_power_of_two()) };
        let (shadow_items, shadow_visible) = (most(shadows.items()), most(shadows.visible()));
        let list = u64::from(LIST_HEADER_WORDS)
            + (views * u64::from(plan::ROOM_VISIBLE) + shadow_visible) * VISIBLE_WORDS as u64;
        let worlds = BufferDecl::array(64, 1).persistent();
        // every use a frame makes of it, so it stays the buffer it was
        let state = BufferDecl::new((LATE_STATE_WORDS * 4) as u64)
            .usage(buffer_usage::UNIFORM | buffer_usage::COPY_DST)
            .persistent();
        let mut pass = graph.add_pass(FRAME_PASS);
        pass.create_buffer(VIEWS, BufferDecl::new(views * VIEW_STRIDE))
            .create_buffer(LATE_VIEWS, BufferDecl::new(views * VIEW_STRIDE))
            .create_buffer(LATE_STATE, state)
            .create_buffer(INSTANCES, words(instances * INSTANCE_WORDS as u64))
            .create_buffer(BIN_MAP, words(p.bin_map().len() as u64))
            .create_buffer(SHADOW_VIEWS, BufferDecl::new(shadow_views.max(1) * VIEW_STRIDE))
            .create_buffer(NO_PYRAMID, words(4))
            .create_buffer(WORLDS, worlds)
            .create_buffer(
                QUEUES,
                words((views + shadow_views) * u64::from(QUEUES_A_VIEW) * QUEUE_WORDS as u64),
            )
            .create_buffer(
                ITEMS,
                words((views * u64::from(plan::ITEMS_A_VIEW) + shadow_items) * WORK_ITEM_WORDS as u64),
            )
            .create_buffer(COUNTED, counted)
            .create_buffer(CUT_SIZES, sizes)
            .create_buffer(BINS, words(bins * BIN_WORDS as u64))
            .create_buffer(LIST, words(list))
            .create_buffer(ARGS, args)
            .create_buffer(CORNERS, streams::one_vertex())
            .create_buffer(INSTANCE, BufferDecl::new(INSTANCE_BYTES).persistent());
        for name in UPLOADS {
            pass.upload(name);
        }
        self.frame_pass = pass.id();
    }

    /// Writes the frame's records: [`FRAME_PASS`]'s work.
    fn upload<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(targets) = frame.graph.targets(self.frame_pass) else {
            return Status::Ok;
        };
        let mut ids = [None; UPLOADS.len()];
        for (id, name) in ids.iter_mut().zip(UPLOADS) {
            *id = targets.buffer(name).map(|buffer| buffer.id);
        }
        let device = &mut *frame.device;
        let context = &*frame.frame;
        let mut ok = true;
        let mut put = |which: usize, offset: u64, words: &[u32]| {
            if let Some(id) = ids[which] {
                ok &= words.is_empty() || device.buffer_write(id, offset, bytes(words)).is_ok();
            }
        };
        let zeros = [0u32; 1024];
        // `words` words of zeros from word `first`
        let clear = |put: &mut dyn FnMut(usize, u64, &[u32]), which: usize, first: u64, words: u64| {
            let mut at = 0;
            while at < words {
                let now = (words - at).min(zeros.len() as u64);
                put(which, (first + at) * 4, &zeros[..now as usize]);
                at += now;
            }
        };

        // what the kernels count starts at nothing (the counters, the scatter's sizes, the marks), before the views'
        // sizes are written over their part of it
        let groups = self.store.counts()[TABLE_GROUPS];
        clear(&mut put, upload::COUNTED, 0, (COUNTED_MARKS + marks_words(groups)) as u64);
        let views = self.plan.view_count;
        let mut block = [0u32; VIEW_WORDS];
        let mut queues = [0u32; QUEUE_WORDS * QUEUES_A_VIEW as usize];
        for slot in 0..views {
            let pyramid = self.tested(self.plan.views[slot].view);
            let early = Phase {
                late: false,
                pyramid: pyramid.filter(|_| self.early_tests),
            };
            self.plan.view(context, slot, early, &mut block);
            put(upload::VIEWS, slot as u64 * VIEW_STRIDE, &block);
            let late = Phase {
                late: true,
                pyramid,
            };
            self.plan.view(context, slot, late, &mut block);
            put(upload::LATE_VIEWS, slot as u64 * VIEW_STRIDE, &block);
            Plan::queues(slot, &mut queues);
            put(upload::QUEUES, (slot * queues.len() * 4) as u64, &queues);
            // a dispatch of no workgroup until the kernel before it says how many
            let size = [0u32, 1, 1, 0];
            put(upload::CUT_SIZES, (slot * DISPATCH_WORDS * 4) as u64, &size);
            put(upload::COUNTED, SIZES_AT + (slot * DISPATCH_WORDS * 4) as u64, &size);
        }
        // the shadow views: a block each, and its queues and sizes after the cameras' (`clusters::shadow`)
        let shadows = &self.plan.shadows;
        for n in 0..shadows.views().len() {
            shadows.view(context, n, views, self.plan.instances(), &mut block);
            put(upload::SHADOW_VIEWS, n as u64 * VIEW_STRIDE, &block);
            shadows.queues(n, &mut queues);
            put(upload::QUEUES, ((views + n) * queues.len() * 4) as u64, &queues);
            let size = [0u32, 1, 1, 0];
            let at = SHADOW_SIZES + (n * DISPATCH_WORDS * 4) as u64;
            put(upload::CUT_SIZES, at, &size);
            put(upload::COUNTED, SIZES_AT + at, &size);
        }
        let identity = [1.0f32, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]
            .map(f32::to_bits);
        put(upload::WORLDS, 0, &identity);
        // a pyramid never written (its words 0), where the shadow kernels bind one and read none
        put(upload::NO_PYRAMID, 0, &[0u32; 4]);

        // the models' tokens, as their rows hold them: a row whose token is not the store's has no records here
        let token = |row: usize| Plan::token(context, row);
        let instances = self.plan.instances() as usize;
        let table_rows = tables::Rows::of(context);
        let batches = table_rows.as_ref().map(tables::tables);
        let mut record = [0u32; INSTANCE_WORDS];
        let mut first = 0;
        self.instances_stale = 0;
        while first < instances {
            let count = (instances - first).min(CHUNK);
            self.scratch.clear();
            for i in first..first + count {
                let (model, batch) = self.plan.instance(context, i, &mut record);
                // the lightmap its batch's draws bind: whether it is there, its directions, its filter, its scale
                let lit = batches.as_ref().map_or(0, |batches| batches.packing(batch, 0).lit);
                record[INSTANCE_FLAGS] |= lit << INSTANCE_LIT_SHIFT;
                // where its model's hierarchy starts, from the store: the kernels bind no table of models
                match self.store.model(model, token(model)) {
                    Some(held) => record[INSTANCE_ROOT] = held[MODEL_FIRST_NODE],
                    None => {
                        record[INSTANCE_FLAGS] |= INSTANCE_HIDDEN;
                        self.instances_stale += 1;
                    }
                }
                self.scratch.extend_from_slice(&record);
            }
            put(upload::INSTANCES, (first * INSTANCE_WORDS * 4) as u64, &self.scratch);
            first += count;
        }

        put(upload::BIN_MAP, 0, self.plan.bin_map());
        // the bins' geometry flags, in the draw list's header (`LIST_FLAGS`): the frame's bins are every view's
        // early bins and then every view's late ones, each time the plan's bins in their order
        self.scratch.clear();
        self.scratch.extend(self.plan.bins().iter().map(|bin| bin.flags));
        let each = self.scratch.len();
        for repeat in 0..2 * views {
            let at = LIST_FLAGS as usize + repeat * each;
            put(upload::LIST, (at * 4) as u64, &self.scratch);
        }
        // a shadow bin's draws read no geometry flags: zeros, after the cameras'
        let shadow_bins = u64::from(self.plan.shadows.bins_total());
        let first = u64::from(LIST_FLAGS) + u64::from(self.plan.bins_total());
        clear(&mut put, upload::LIST, first, shadow_bins);

        let bins = self.bins_total();
        clear(&mut put, upload::BINS, 0, bins * BIN_WORDS as u64);
        // no bin draws until the bins' kernel has run this frame
        clear(&mut put, upload::ARGS, 0, bins * DRAW_ARGS_WORDS as u64);
        if ok {
            Status::Ok
        } else {
            Status::Device
        }
    }
}

/// The buffers [`FRAME_PASS`] writes, and their places in [`UPLOADS`].
const UPLOADS: [&str; 13] = [
    VIEWS, INSTANCES, BIN_MAP, QUEUES, COUNTED, CUT_SIZES, BINS, ARGS, LATE_VIEWS, LIST, SHADOW_VIEWS, WORLDS,
    NO_PYRAMID,
];
mod upload {
    pub const VIEWS: usize = 0;
    pub const INSTANCES: usize = 1;
    pub const BIN_MAP: usize = 2;
    pub const QUEUES: usize = 3;
    pub const COUNTED: usize = 4;
    pub const CUT_SIZES: usize = 5;
    pub const BINS: usize = 6;
    pub const ARGS: usize = 7;
    pub const LATE_VIEWS: usize = 8;
    pub const LIST: usize = 9;
    pub const SHADOW_VIEWS: usize = 10;
    pub const WORLDS: usize = 11;
    pub const NO_PYRAMID: usize = 12;
}

/// Words as the bytes a buffer holds (the targets are little-endian: wasm, and the hosts the tests run on).
fn bytes(words: &[u32]) -> &[u8] {
    // SAFETY: a `u32` is four bytes with no padding, and `u8` has no alignment to meet.
    unsafe { core::slice::from_raw_parts(words.as_ptr().cast(), core::mem::size_of_val(words)) }
}

impl Kind for ClustersEarly {
    const NAME: &'static str = Pass::ClustersEarly.name();
    const KEY: u8 = key::CLUSTERS_EARLY;
    const PASS_NAME: u32 = pass_name::CLUSTERS_EARLY;
    const KEYS: Option<u8> = Some(Pass::ClustersEarly.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        // a World with no cluster model has no cluster instance: nothing is kept for one
        if capacities.cluster_models == 0 {
            return true;
        }
        let room = CHUNK * INSTANCE_WORDS;
        let (asked, counted) = (&mut self.asked, &mut self.shadow_counted);
        if asked.try_reserve_exact(ASKED_KEPT - asked.len()).is_err()
            || counted.try_reserve_exact(SHADOW_VIEWS_MOST - counted.len()).is_err()
        {
            return false;
        }
        asked.resize(ASKED_KEPT, Asked::default());
        counted.resize(SHADOW_VIEWS_MOST, Counted::default());
        self.store.reserve(capacities.cluster_models)
            && self.plan.reserve(capacities)
            && self
                .scratch
                .try_reserve_exact(room.saturating_sub(self.scratch.len()))
                .is_ok()
            && self.walk.reserve(&WALK, plan::VIEWS_MOST, 0)
            && self.cut.reserve(&CUT, plan::VIEWS_MOST, COUNTERS_BYTES as usize)
            && self.bin.reserve(&BIN, plan::VIEWS_MOST, 0)
            && self.shadow_walk.reserve(&SHADOW_WALK, SHADOW_VIEWS_MOST, 0)
            && self
                .shadow_cut
                .reserve(&SHADOW_CUT, SHADOW_VIEWS_MOST, SHADOW_COUNTERS_BYTES as usize)
            && self.shadow_bin.reserve(&SHADOW_BIN, SHADOW_VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before == Pass::Colour {
            // the geometry pass's second pass of each view this kind gives late records in (`raster::LATE`)
            let mut rows = [0u32; plan::VIEWS_MOST];
            return plan::cluster_views(frame, &mut rows);
        }
        if before == MARKS_BEFORE {
            return usize::from(Plan::wanted(frame) && self.store.held());
        }
        if before == Self::BEFORE {
            // the cameras' kernels
            return if Plan::wanted(frame) {
                SPECS.iter().map(|spec| spec.passes()).sum::<usize>()
            } else {
                0
            };
        }
        if before != Self::SHADOWS_BEFORE {
            return 0;
        }
        // the store's and the frame's passes, and the shadow views' kernels
        let mut passes = 0;
        if self.store.held() {
            passes += 1 + usize::from(self.store.pool().is_some_and(|pool| pool.from.is_some()));
        }
        if Plan::wanted(frame) {
            // (and the pass that makes the kernels' layouts, in a frame that asks for them ahead)
            passes += 2 + SHADOW_SPECS.iter().map(|spec| spec.passes()).sum::<usize>();
        }
        passes
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        let frame = setup.frame.settings.frame;
        if before == MARKS_BEFORE {
            // the marks of a frame that declared a cull (the cameras' or the shadow views'), once every cut that
            // writes them is declared
            let bytes = self.store.marks_bytes() as u64;
            let culled = self.culled == Some(frame) || self.shadow_culled == Some(frame);
            if culled && bytes != 0 {
                let mut pass = setup.graph.add_pass(MARKS_PASS);
                pass.work(PassWork::Copy)
                    .readback_at(COUNTED, BufferRange::new(MARKS_AT, bytes));
                self.marks_pass = pass.id();
            }
            return;
        }
        if before == Self::SHADOWS_BEFORE {
            self.setup_frame(setup);
            self.ask_ahead(setup);
            return;
        }
        if before != Self::BEFORE {
            return;
        }
        let (mut places, _) = pyramid::lay_out(setup.graph, setup.frame, &mut self.places);
        // the kept pyramid the early kernels bind is the pyramid kind's: a table without that kind made none, and
        // is the frame with no place below
        if !setup.graph.created(PYRAMID_BEFORE) {
            places = 0;
        }
        self.place_count = places;
        self.early_tests = false;
        // the frame's buffers were made before the shadow passes (`setup_frame`), when there is something to
        // walk. With no view the pyramid has a place for (none with a pixel) its kind makes no pyramid for the
        // late kernels to bind, and nothing would be seen: the buffers are there all the same, for the records
        // `view_draws` gave before it could know; their bins' arguments stay zeros, and nothing is drawn.
        if self.declared != Some(frame) || places == 0 {
            self.walk.idle();
            self.cut.idle();
            self.bin.idle();
            return;
        }
        self.early_tests = self.culled == Some(frame.wrapping_sub(1))
            && self.places_before_count == places
            && self.places_before[..places] == self.places[..places];
        self.culled = Some(frame);
        self.places_before = self.places;
        self.places_before_count = places;
        let mut repeats = [Repeat::ONCE; plan::VIEWS_MOST];
        for repeat in &mut repeats[..self.plan.view_count] {
            repeat.counts[0] = self.plan.instances();
        }
        let args = Args {
            repeats: &repeats[..self.plan.view_count],
            rows: [0; 4],
            given: &[],
            first: 0,
        };
        self.walk.setup(&WALK, setup, &args);
        self.cut.setup(&CUT, setup, &args);
        self.bin.setup(&BIN, setup, &args);
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let now = frame.frame.settings.frame;
        if run.first {
            let ClustersEarly {
                cut,
                counted,
                readbacks_dropped,
                ..
            } = self;
            cut.answers(&CUT, frame.device, |_, asked, answer| {
                if answer.len() != COUNTERS_BYTES as usize {
                    *readbacks_dropped += 1;
                    return;
                }
                for (slot, view) in counted.iter_mut().enumerate() {
                    view.frame = asked;
                    for (k, word) in view.words.iter_mut().enumerate() {
                        let at = (slot * COUNTERS_WORDS + k) * 4;
                        *word = u32::from_le_bytes([
                            answer[at],
                            answer[at + 1],
                            answer[at + 2],
                            answer[at + 3],
                        ]);
                    }
                }
            });
            // what the early phase had no room for, by name with its count (`clusters::drops`)
            let views = self.counted.iter().map(|view| (view.frame, &view.words));
            self.said.report(&mut frame.frame.results, now, views, drops::EARLY);
            self.shadow_answers(frame);
            self.take_marks(frame);
        }
        if run.has(self.grow_pass) {
            let status = self.grow(frame);
            if status != Status::Ok {
                return status;
            }
        }
        if run.has(self.store_pass) {
            let status = self.upload_store(frame);
            if status != Status::Ok {
                return status;
            }
        }
        // the run of the frame's pass is the shadow kernels' too: they are declared right after it
        let shadows = run.has(self.frame_pass) && self.shadowed;
        if run.has(self.frame_pass) {
            let status = self.upload(frame);
            if status != Status::Ok {
                if shadows {
                    self.let_go(frame);
                }
                return status;
            }
        }
        let mut status = Status::Ok;
        let asked_before = self.shadow_cut.stats().readbacks_asked;
        for (spec, spec_run) in [
            (&SHADOW_WALK, &mut self.shadow_walk),
            (&SHADOW_CUT, &mut self.shadow_cut),
            (&SHADOW_BIN, &mut self.shadow_bin),
            (&WALK, &mut self.walk),
            (&CUT, &mut self.cut),
            (&BIN, &mut self.bin),
        ] {
            let this = spec_run.execute(spec, run, frame);
            if status == Status::Ok {
                status = this;
            }
        }
        if shadows {
            let ran = status == Status::Ok
                && self.shadow_walk.ran()
                && self.shadow_cut.ran()
                && self.shadow_bin.ran();
            if ran {
                // R141: the instances the cascades' counters last read back count, and the layers drawn into
                if self.shadow_layers != 0 {
                    self.shadow_stats = [self.shadow_instances, self.shadow_layers.count_ones()];
                }
                // K64: the views' counters were not asked (two answers on their way, or no slot of the device's
                // ring): nothing will say what the rows drew
                if self.shadow_cut.stats().readbacks_asked == asked_before {
                    if let Some(index) = self.asked_now(now) {
                        self.unheard(index);
                    }
                    self.tell(frame);
                }
            } else {
                // no cluster was drawn into the maps a still or whole row draws this frame: not kept as whole
                self.let_go(frame);
            }
        }
        if run.has(self.kernels_pass) {
            let this = self.attach_kernels(frame.device);
            if status == Status::Ok {
                status = this;
            }
        }
        if run.has(self.marks_pass) {
            let this = self.ask_marks(frame);
            if status == Status::Ok {
                status = this;
            }
        }
        status
    }

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        self.plan.build(plan.frame);
        let Some(slot) = self.plan.slot_of(plan.view as u32) else {
            return;
        };
        self.bin_draws(plan, slot);
        // the bins to come (the module's notes, "The kernels are asked for ahead"): a record each that draws
        // nothing and is keyed as the bin's draws will be, which the scene passes ask for (`scene::warms`)
        for bin in self.plan.ahead() {
            // (one the list has no room for is said with the frame's draws left out: its pipeline is not asked for)
            if !plan.push(bin_record(plan, &bin, BufferSlot::NONE)) {
                break;
            }
        }
    }

    /// A shadow view's draws (tasks D8b4 and K49): one indirect record a shadow bin, in the row the view is of. A
    /// row that is no shadow view of the frame (a plain map's, a local map's past the views there are, any on a frame
    /// the clusters do not draw in) gets none. Then, in every row the clusters draw into, the shadow bins to
    /// come: a record each that draws nothing, for its key (as [`Self::view_draws`] gives a view).
    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        self.shadow_bin_draws(plan);
        if !is_shadow_row(plan.frame, plan.row) {
            return;
        }
        // (the pass counts a record's instances from its base, and drops one before it: `caster_draws::plan_row`)
        let none = Instances::Packed {
            first: plan.instance_base,
            count: 0,
        };
        for bin in self.plan.shadows.ahead() {
            // (not pushed and counted as left out: the pass would draw the layer again every frame for a record that
            // draws nothing. The host counts a list's room so that there is some, `frame/listRoom.ts`: two records a draw)
            if plan.is_full() {
                break;
            }
            plan.push(caster_record(plan, bin, BufferSlot::NONE).with_instances(none));
        }
    }

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, kernels::VERTEX_INPUTS)
            // each says what the pulled vertex is (`render_shader::kind`, the vertex contract): a material's vertex
            // code runs for the varyings it writes, shown the cluster's instance's matrix, and moves nothing, in a
            // view and in a shadow alike (ruling R132, which the templates hold in one place each)
            .with(Hook::Vertex, kernels::VERTEX)
            .with(Hook::CasterVertex, kernels::CASTER_VERTEX)
    }

    fn stream_layout(&self, _streams: u16) -> StreamLayout {
        StreamLayout::ONE_VERTEX
    }

    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(4)
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        ALL_SPECS
            .iter()
            .find_map(|spec| spec.module_key(key))
            .unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        ALL_SPECS.iter().any(|spec| spec.module_text(key, text))
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        ALL_SPECS
            .iter()
            .find_map(|spec| spec.label(key))
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        ALL_SPECS.iter().any(|spec| spec.is_compute(key))
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        if WALK.step_of(key).is_some() {
            self.walk.describe_compute(&WALK, key, shader, make)
        } else if CUT.step_of(key).is_some() {
            self.cut.describe_compute(&CUT, key, shader, make)
        } else if SHADOW_WALK.step_of(key).is_some() {
            self.shadow_walk.describe_compute(&SHADOW_WALK, key, shader, make)
        } else if SHADOW_CUT.step_of(key).is_some() {
            self.shadow_cut.describe_compute(&SHADOW_CUT, key, shader, make)
        } else if SHADOW_BIN.step_of(key).is_some() {
            self.shadow_bin.describe_compute(&SHADOW_BIN, key, shader, make)
        } else {
            self.bin.describe_compute(&BIN, key, shader, make)
        }
    }
}

impl ClustersEarly {
    /// The frame's bins' draws in cluster view `slot`: two indirect records a bin, the second for what the late
    /// phase uncovers. None while no instance is drawn by its clusters or no page is in.
    fn bin_draws(&mut self, plan: &mut ViewPlan<'_>, slot: usize) {
        if !self.plan.draws() {
            return;
        }
        // no page is in: no cluster has a vertex to pull
        let Some(pool) = self.store.pool() else {
            return;
        };
        if self.store.models() == 0 {
            return;
        }
        let first_bin = self.plan.views[slot].first_bin;
        let late_first_bin = self.plan.late_first_bin(slot);
        let corners = plan.buffer(Buffer::Graph(CORNERS));
        let instance = plan.buffer(Buffer::Graph(INSTANCE));
        let args = plan.buffer(Buffer::Graph(ARGS));
        let data = [
            plan.buffer(Buffer::Graph(LIST)),
            plan.buffer(Buffer::Graph(INSTANCES)),
            plan.buffer(Buffer::Graph(RECORDS)),
            plan.buffer(Buffer::Graph(pool.name)),
        ];
        for (b, bin) in self.plan.bins().iter().enumerate() {
            // the bin's clusters are counted on the GPU: the triangles drawn are the counters', read back
            let call = |global: u32| Call::Indirect {
                buffer: args,
                offset: global * (DRAW_ARGS_WORDS * 4) as u32,
                triangles: 0,
            };
            let early = bin_record(plan, bin, corners)
                .with_instances(Instances::Buffers {
                    buffers: [instance, BufferSlot::NONE],
                    first: 0,
                    count: 1,
                })
                .with_call(call(first_bin + b as u32))
                .with_data(&data);
            plan.push(early);
            // the bin again for what the late phase uncovers: the view's late bin, drawn after it is filled
            let mut late = early.with_call(call(late_first_bin + b as u32));
            late.raster |= raster::LATE;
            plan.push(late);
        }
    }

    /// The frame's shadow bins' draws in cascade row `plan.row`, where it is a shadow view of the frame: one indirect
    /// record a shadow bin.
    fn shadow_bin_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let frame = plan.frame.settings.frame;
        // the kernels that fill the bins were declared this frame (`setup_frame`, which every shadow pass's setup
        // follows): without them the buffers below may not be there
        if self.shadow_culled != Some(frame) {
            return;
        }
        let Some(n) = self.plan.shadows.slot_of(plan.row as u32) else {
            return;
        };
        let Some(pool) = self.store.pool() else {
            return;
        };
        let first_bin = self.plan.shadows.views()[n].first_bin;
        let corners = plan.buffer(Buffer::Graph(CORNERS));
        let worlds = plan.buffer(Buffer::Graph(WORLDS));
        let args = plan.buffer(Buffer::Graph(ARGS));
        let data = [
            plan.buffer(Buffer::Graph(LIST)),
            plan.buffer(Buffer::Graph(INSTANCES)),
            plan.buffer(Buffer::Graph(RECORDS)),
            plan.buffer(Buffer::Graph(pool.name)),
        ];
        for (b, bin) in self.plan.shadows.bins().iter().enumerate() {
            let record = caster_record(plan, bin, corners)
                .with_instances(Instances::Buffers {
                    buffers: [worlds, BufferSlot::NONE],
                    first: 0,
                    count: 1,
                })
                // the bin's clusters are counted on the GPU
                .with_call(Call::Indirect {
                    buffer: args,
                    offset: (first_bin + b as u32) * (DRAW_ARGS_WORDS * 4) as u32,
                    triangles: 0,
                })
                .with_data(&data);
            // (a caster the list is full for is left out and counted there)
            plan.push(record);
        }
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use super::{BIN, COUNTED, CUT, CUT_SIZES, WALK};
    use crate::graph::spec::{Bind, Dispatch, PassSpec, Source, STAGE_STORAGE_MOST};

    /// Every early kernel is inside what every device binds a stage (the review's K1: the walk bound 9 storage
    /// buffers and the cut 10, which a device at WebGPU's floor refuses whole).
    #[test]
    fn the_early_kernels_bind_eight_storage_buffers_at_most() {
        for spec in [&WALK, &CUT, &BIN] {
            assert_eq!(spec.check(), Ok(()), "{}", spec.name);
        }
        assert_eq!(
            [&WALK, &CUT, &BIN].map(|spec| spec.storage_bindings()),
            [STAGE_STORAGE_MOST; 3]
        );
    }

    /// A buffer a pass binds for writing cannot size a dispatch of the same pass (WebGPU's usage scope): the cut
    /// is sized from a buffer it does not bind, and so is the scatter.
    #[test]
    fn no_kernel_is_sized_from_a_buffer_it_binds() {
        let sized_from = |spec: &PassSpec<'static>| -> Vec<&'static str> {
            spec.steps
                .iter()
                .filter_map(|step| match step.dispatch {
                    Dispatch::Indirect {
                        source: Source::Graph(name),
                        ..
                    } => Some(name),
                    _ => None,
                })
                .collect()
        };
        let binds = |spec: &PassSpec<'static>, name: &'static str| {
            spec.bindings
                .iter()
                .any(|binding| binding.bind != Bind::Uniform && binding.source == Source::Graph(name))
        };
        assert_eq!(sized_from(&CUT), [CUT_SIZES]);
        assert_eq!(sized_from(&BIN), [COUNTED]);
        for spec in [&WALK, &CUT, &BIN] {
            for name in sized_from(spec) {
                assert!(!binds(spec, name), "{} binds {name}", spec.name);
            }
        }
        // and each is written by the kernel before it
        assert!(binds(&WALK, CUT_SIZES) && binds(&CUT, COUNTED));
    }
}
