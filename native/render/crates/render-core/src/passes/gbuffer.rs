//! The core frame's geometry pass (task C7b; design row C7b of `docs/design/0827-render-core/core-frame.md` §5): every
//! camera view's G-buffer ([`crate::graph::names`]' `depth` and `gbuffer.*`) from the core's lists, drawn with the PBR
//! surface template's geometry outputs (`native/render/shaders/geometry.wgsl`, [`render_shader::geometry`]). The first
//! caller of the pipeline manager and of the GPU context in the core frame.
//!
//! **A frame.** [`setup`] declares the pass when some view of the frame has a geometry pass row (kind 7,
//! `PASS_KIND_GEOMETRY`) and `geometry_targets`: it makes the depth buffer and the five colour targets f1 always writes
//! (view depth, normal, velocity, reflectivity, albedo, at the template's fixed locations 0 to 4) at the surface's size,
//! each cleared once a frame. It then plans the frame's draws on the CPU (no device): for each such pass row, in row
//! order, its ranges in list order (`frame.batch.spans()[row]`, table 10), each range drawn once for each submesh of its
//! batch, all of the range's instances that the view sees in one instanced draw; and it asks the manager for each draw's
//! pipeline key ([`Pipelines::request`]) before the manager is serviced. [`execute`] makes what the pass keeps on the
//! device (the first frame on a device), uploads the frame's view, material and instance records, and records one render
//! pass with every view in its own rectangle (`View.rect` in canvas pixels, a viewport and a scissor, rounded by
//! `passes/rect.rs` as the tone map and present round), more than one only when the commands outgrow their room (the later ones load).
//!
//! **What is drawn.** A submesh whose material row is opaque or a cutout and says the core frame can draw it
//! (`surface_flags::CORE_COMPOSES`); a submesh with no material row draws with the template's default material. A
//! transmissive or transparent surface is not in the geometry pass (Babylon's geometry pass draws a transparent surface
//! only for its depth prepass, ADR 0779 §4: not in f1). A mesh not committed yet (`mesh_commit`) is left out of the
//! frame's draws.
//!
//! **The lists follow the cull.** The lists stage lists by the host's view inputs; a drawable the core's cull hides from
//! a view (its `vis_mask` bit clear) is left out here, per instance: the pass packs only the visible instances of a range
//! into its own instance records (the template's 144-byte record, not the streams' layout), so a range is still one
//! instanced draw. A view at or past `CullOut::views` has no bit: every instance of its lists is drawn.
//!
//! **Which pipeline.** The key's low ten bits are the template's variant ([`GeometryVariant`]): the mesh's vertex layout
//! (`NORMAL`, `UV`), the material's surface (`CUTOUT`) and `DOUBLE_SIDED` (`TWO_SIDED`), its maps (below), and
//! `NORMAL_MAP_GREEN_DOWN` and `VERTEX_COLOR` (with a mesh whose layout has colours) from its surface flags. A bit says
//! the mesh's vertices carry a colour (`KEY_COLOUR_BYTES`), so the vertex buffer's stride is the layout's for all eight
//! layouts, whether or not the variant reads the colour (`vertex_layout`). Two bits say the handedness: a mirroring
//! matrix turns a triangle's winding, so a range whose visible instances all mirror is drawn with the front face turned
//! round, and a range with both kinds twice, each draw leaving the other kind out in the vertex stage (`vertex_plain`,
//! `vertex_mirrored`), as the cascades' pass does. The bits above are the generation of the pass's bind-group layouts:
//! the layouts are the device's, made in [`execute`] the first frame the pass draws on a device, so a key is asked for
//! from the frame after, described with the layouts it names (as `passes/tonemap.rs`).
//!
//! **A material's textures** (C15's texture half, `gpu/textures.rs`). A material row's bind group (group 1) binds its
//! uniform record at the row's dynamic offset and, for each of its four textures (`base_color_texture`,
//! `normal_texture`, `metal_rough_texture`, `emissive_texture`), what [`crate::gpu::GpuContext::material_binding`]
//! answers for the handle and the row's `sampler` bits: the texture once it is whole, else the table's fallback (white,
//! or a flat normal), each with its own sampler. Asked once a frame a material row drawn ([`execute`]); the group comes
//! from the context's cache, so it is made again only when a texture's view changed (a texture whole, freed, its slot
//! reused) and never in a steady frame. A map's variant bit follows whether its texture is bound (`textured`): `setup`
//! plans with what the row's last binding answered (and a handle that is not 0); when `execute` finds the binding
//! changed (a texture whole this frame, or gone), the draw takes the variant of what is bound now, asked for with the
//! planned pipeline as its fallback, so the frame a texture is whole it draws textured if that pipeline is ready and
//! with the planned one if not. For an opaque surface that is never a skipped draw and never a wrong picture: the
//! fallback textures are what "no texture" reads (a factor times white, the geometric normal).
//!
//! **A cutout waits for its base colour.** A cutout's alpha is its base colour texture's: with the white fallback it
//! is 1 and nothing is discarded, so the cutout would draw as a solid card. A cutout draw whose row names a base colour
//! texture (a handle that is not 0, on a mesh with a UV set) is planned with the base map's variant, and its fallback
//! keeps the base map (only the other maps may be missing from it); a frame whose binding has not bound the base
//! texture (still streaming in, freed, or a device that replaced the one before) skips the draw and counts it with
//! the draws whose pipeline is not ready (`Diagnostics.pipeline_skipped_draws`), as does a frame whose textured
//! pipeline is not ready yet. It is never drawn with the fallback.
//!
//! **Not ready is not an error.** A draw whose pipeline is not ready is skipped and counted by the manager
//! ([`Pipelines::resolve`]: `Diagnostics.pipeline_skipped_draws`) and drawn the frame it is; nothing waits. A pass the
//! graph culled (`targets` answers `None`) records nothing and counts nothing.
//!
//! **Velocity.** The view record carries this frame's and the previous frame's view-projection (`View.view_projection`,
//! `prev_view_projection`, each with its frame's jitter) and the jitters (`jitter`, `prev_jitter`, zero until
//! anti-aliasing in CM6); an instance record carries `world` and `prev_world` (the streams' `inst_world`, `inst_prev`).
//! A view whose `prev_view_projection` the host left zero is drawn as a still camera (its own `view_projection`).
//!
//! **Memory.** [`reserve`] (from `frame_begin`) sizes every scratch list from the capacities; `setup` and `execute`
//! allocate nothing on the core's heap. Composing a module is the pipeline manager's, once a key.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{
    material_flags, material_surface, mesh_index_format, mesh_vertex_layout, pass_kind, pass_name,
    surface_flags,
};
use render_abi::{
    Batch, Capacities, Drawable, Instance, Material, Mesh, Pass, PassRange, Status, Submesh, View,
};
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, ColorAttachment, ColorLoad, ColorTarget,
    CompareFunction, CullMode, DepthAttachment, DepthLoad, DepthState, Device, FrontFace,
    IndexFormat, PassCommand, PipelineId, RenderPassDesc, RenderPipelineDesc, SamplerBinding,
    ShaderId, TextureFormat, TextureSampleType, TextureViewDimension, Topology, VertexAttribute,
    VertexBufferLayout, VertexFormat, VertexStep,
};
use render_shader::geometry::{
    bind, entry, GeometryVariant, MaterialValues, ViewValues, INSTANCE_STRIDE, MATERIAL_BYTES,
    MATERIAL_TEXTURES, VIEW_BYTES,
};

use super::rect::view_pixels;
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{names, GraphState, PassId, PassKind, TextureDecl};
use crate::pipeline::{keys, PipelineSource, Pipelines, NO_SLOT};
use crate::scene::handles::index_of;
use crate::FrameContext;

/// The colour targets, by location (the template's `GeometryOut`, `render_shader::geometry::TARGETS`).
const COLOUR_TARGETS: [&str; 5] = [
    names::GBUFFER_VIEW_DEPTH,
    names::GBUFFER_NORMAL,
    names::GBUFFER_VELOCITY,
    names::GBUFFER_REFLECTIVITY,
    names::GBUFFER_ALBEDO,
];
/// What the colour targets but the view depth are cleared to: zero, as Babylon's geometry renderer clears its textures.
const CLEAR_COLOUR: [f64; 4] = [0.0; 4];

/// What `gbuffer.view_depth` is cleared to: the far plane of the views the pass draws (`View.far`, "far plane
/// distance", metres: the hot view column `render_plan` writes from the view request's `far`, which
/// `frame/viewRows.ts` takes from the camera; the view's matrices carry it only implicitly), as Babylon's geometry
/// renderer clears its depth texture to the camera's `maxZ` (the engine's patch for ADR 0075: a screen-space effect must
/// not read the background as nearest; `cameraRig.ts` sets `maxZ` to the camera's far). The targets are shared by the
/// canvas's views and cleared once a frame (the ruling on where a view draws), so with views of different far planes
/// the clear is the largest: a view with a nearer far plane then reads a background farther than its own far, which is
/// still background. A far that is not a positive number is passed over; with none, the clear is 0 (the clear before).
fn view_depth_clear(c: &Columns<'_>, views: &[ViewDraws]) -> [f64; 4] {
    let far = views
        .iter()
        .filter_map(|drawn| c.view_far.get(drawn.view as usize).copied())
        .filter(|far| far.is_finite() && *far > 0.0)
        .fold(0.0f32, f32::max);
    [f64::from(far), 0.0, 0.0, 0.0]
}
/// What the depth buffer is cleared to: the far plane (depth 0 to 1, tested less-or-equal).
const CLEAR_DEPTH: f32 = 1.0;

/// The render pass, as the device labels it (`<pass>/<feature>/<view>`).
const PASS_LABEL: &str = "gbuffer/draw/scene";

/// The bytes between two rows of a uniform buffer read at a dynamic offset (WebGPU's
/// `minUniformBufferOffsetAlignment`, which no device lowers).
const UNIFORM_STRIDE: u32 = 256;

/// The variant's bits in a key's local value.
const VARIANT_BITS: u32 = 10;
/// A key's bit: the draw's instances mirror, so the front face is turned round.
const KEY_MIRRORED: u32 = 1 << VARIANT_BITS;
/// A key's bit: the range has both kinds, and this draw takes one of them (`vertex_plain`, or with
/// [`KEY_MIRRORED`] `vertex_mirrored`).
const KEY_SPLIT: u32 = 1 << (VARIANT_BITS + 1);
/// A key's bit: the mesh's vertices carry a colour (its layout's last four floats), whether or not the variant reads
/// it ([`GeometryVariant::VERTEX_COLOR`] follows the material's flag): the vertex buffer's stride counts its bytes.
const KEY_COLOUR_BYTES: u32 = 1 << (VARIANT_BITS + 2);
/// A key's bits beyond its variant, below the generation.
const KEY_EXTRA: u32 = KEY_MIRRORED | KEY_SPLIT | KEY_COLOUR_BYTES;
/// Bits of a key's local value below the generation.
const GENERATION_SHIFT: u32 = VARIANT_BITS + 3;
/// The generations a key holds.
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - GENERATION_SHIFT);

/// A range's visible instances: some do not mirror, some do.
const PLAIN: u8 = 1;
const MIRRORED: u8 = 2;

/// The commands one device pass takes; a frame with more is drawn in several, the later ones loading.
const COMMANDS: usize = 4096;
/// The most commands one draw adds (pipeline, material group, vertex and index buffers, the draw).
const DRAW_COMMANDS: usize = 5;
/// The commands a view, or a device pass, starts with (the instances' group, the viewport, the scissor, the view's
/// group).
const VIEW_COMMANDS: usize = 4;

/// One draw of the frame, before anything of the device is named.
#[derive(Clone, Copy, Debug, Default)]
struct Draw {
    /// The pipeline's slot in the manager ([`NO_SLOT`] before the pass has layouts on the device).
    slot: u32,
    mesh_row: u32,
    mesh_handle: u32,
    index_u32: bool,
    index_start: u32,
    index_count: u32,
    /// The first instance record (the draw's `first_instance`).
    first_instance: u32,
    instances: u32,
    /// The material row whose values the draw reads; 0: the default material.
    material: u32,
    /// The variant's bits but the maps, and the key's bits beyond the variant ([`KEY_EXTRA`]: the handedness and
    /// the colour bytes).
    variant: u16,
    handed: u32,
    /// The maps the draw was planned with (bit `t`: `MATERIAL_TEXTURES[t]` bound).
    maps: u8,
    /// A cutout whose row names a base colour texture: drawn only with that texture bound ([`BASE_MAP`]).
    needs_base: bool,
}

/// The maps' bit of the base colour texture (`MATERIAL_TEXTURE_BASE_COLOR`, `MATERIAL_TEXTURES[0]`).
const BASE_MAP: u8 = 1 << 0;

/// One view's part of the frame's draws.
#[derive(Clone, Copy, Debug, Default)]
struct ViewDraws {
    /// The view's row: its record's row in the view buffer.
    view: u32,
    /// Where it draws, in pixels from the top left: x, y, width, height.
    rect: [u32; 4],
    first: u32,
    count: u32,
}

/// The pass's state across frames.
#[derive(Debug)]
pub struct GbufferState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
    /// The epoch of the device the layouts, the fallbacks and the buffers are of; 0 before the first.
    epoch: u32,
    /// The layouts made so far (wrapping inside [`GENERATIONS`], never 0 after the first): the keys' generation.
    generation: u32,
    /// Groups 0 (the view), 1 (the material) and 2 (the instances).
    layouts: [BindGroupLayoutId; 3],
    /// By material row: the maps its last binding bound (bit `t`: `MATERIAL_TEXTURES[t]`), what `setup` plans with.
    material_maps: Vec<u8>,
    /// By material row: this frame's group, and the plan it was made in (`serial`).
    material_groups: Vec<BindGroupId>,
    material_bound: Vec<u32>,
    /// The device buffers.
    view_buffer: Option<PooledBuffer>,
    material_buffer: Option<PooledBuffer>,
    instance_buffer: Option<PooledBuffer>,
    /// The bytes each holds.
    held: Held,
    /// What [`reserve`] asked them to hold.
    want_views: u32,
    want_materials: u32,
    want_instances: u32,

    /// The view records (one [`UNIFORM_STRIDE`] row a view row), and the highest row written this frame plus one.
    views: Vec<u8>,
    view_rows: u32,
    /// The material records (one [`UNIFORM_STRIDE`] row a material row; row 0 the default material), the frame each row
    /// was last written in, and the rows written this frame.
    materials: Vec<u8>,
    material_frame: Vec<u32>,
    material_low: u32,
    material_high: u32,
    /// The instance records, [`INSTANCE_STRIDE`] bytes each, and how many this frame holds.
    instances: Vec<u32>,
    instance_count: u32,
    /// The frame's draws, and each view's part of them.
    draws: Vec<Draw>,
    view_draws: Vec<ViewDraws>,
    /// Counts plans, never 0 after the first: what `material_frame` is stamped with.
    serial: u32,
    /// The last key asked for and its slot: a run of draws with one key asks the manager once.
    asked: (u32, u32),
    /// The device pass's commands, and the dynamic offsets (`i × UNIFORM_STRIDE` at index `i`).
    commands: Vec<PassCommand>,
    offsets: Vec<u32>,
}

impl Default for GbufferState {
    fn default() -> Self {
        GbufferState {
            pass: PassId::NONE,
            epoch: 0,
            generation: 0,
            layouts: [BindGroupLayoutId::NULL; 3],
            material_maps: Vec::new(),
            material_groups: Vec::new(),
            material_bound: Vec::new(),
            view_buffer: None,
            material_buffer: None,
            instance_buffer: None,
            held: Held::default(),
            want_views: 1,
            want_materials: 1,
            want_instances: 1,
            views: Vec::new(),
            view_rows: 0,
            materials: Vec::new(),
            material_frame: Vec::new(),
            material_low: 0,
            material_high: 0,
            instances: Vec::new(),
            instance_count: 0,
            draws: Vec::new(),
            view_draws: Vec::new(),
            serial: 0,
            asked: (u32::MAX, NO_SLOT),
            commands: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

/// The pass's key of `generation` and `local` (the variant and the handedness bits).
fn key(generation: u32, local: u32) -> Option<u32> {
    keys::key(keys::Pass::Gbuffer, generation << GENERATION_SHIFT | local)
}

/// A key's generation, bits beyond the variant ([`KEY_EXTRA`]) and variant.
fn parts(key: u32) -> (u32, u32, GeometryVariant) {
    let local = keys::local(key);
    (
        local >> GENERATION_SHIFT,
        local & KEY_EXTRA,
        GeometryVariant::new((local & ((1 << VARIANT_BITS) - 1)) as u16),
    )
}

/// The camera's position of a world-to-view matrix (column-major, rigid): `-Rᵀ t`.
fn eye_of(view: &[f32; 16]) -> [f32; 3] {
    let t = [view[12], view[13], view[14]];
    let mut eye = [0.0; 3];
    for (axis, out) in eye.iter_mut().enumerate() {
        let column = &view[4 * axis..4 * axis + 3];
        *out = -(column[0] * t[0] + column[1] * t[1] + column[2] * t[2]);
    }
    eye
}

/// Whether a matrix mirrors: the determinant of its three axes is negative.
#[inline]
fn mirrors(m: &[f32; 16]) -> bool {
    let det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5]);
    det < 0.0
}

/// `values` as bytes.
fn bytes_of<T: Copy>(values: &[T]) -> &[u8] {
    // SAFETY: plain numbers (`f32`, `u32`), no padding, read as bytes.
    unsafe { core::slice::from_raw_parts(values.as_ptr().cast(), core::mem::size_of_val(values)) }
}

/// Grows `list` so it can hold `len` entries without allocating.
fn room<T>(list: &mut Vec<T>, len: usize) -> bool {
    list.try_reserve_exact(len.saturating_sub(list.len()))
        .is_ok()
}

/// Grows `list` to `len` entries of `value`. Never shrinks.
fn fill<T: Clone>(list: &mut Vec<T>, len: usize, value: T) -> bool {
    if len > list.len() {
        if list.try_reserve_exact(len - list.len()).is_err() {
            return false;
        }
        list.resize(len, value);
    }
    true
}

/// Grows the pass's scratch to `capacities`. The only place the pass allocates.
pub fn reserve(state: &mut GbufferState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1);
    let materials = capacities.materials.max(1);
    let instances = capacities.instances.max(1);
    // a range is drawn once a submesh, twice a submesh of a range whose instances mirror and do not
    let draws = 2 * (capacities.ranges as usize + capacities.submeshes as usize);
    let stride = UNIFORM_STRIDE as usize;
    let grown = fill(&mut state.views, views as usize * stride, 0)
        && fill(&mut state.materials, materials as usize * stride, 0)
        && fill(&mut state.material_frame, materials as usize, 0)
        && fill(&mut state.material_maps, materials as usize, 0)
        && fill(
            &mut state.material_groups,
            materials as usize,
            BindGroupId::NULL,
        )
        && fill(&mut state.material_bound, materials as usize, 0)
        && fill(
            &mut state.instances,
            instances as usize * (INSTANCE_STRIDE / 4),
            0,
        )
        && room(&mut state.draws, draws)
        && room(&mut state.view_draws, views as usize)
        && room(&mut state.commands, COMMANDS)
        && fill(&mut state.offsets, views.max(materials) as usize, 0);
    if !grown {
        return Status::MemoryRefused;
    }
    for (row, offset) in state.offsets.iter_mut().enumerate() {
        *offset = row as u32 * UNIFORM_STRIDE;
    }
    state.want_views = views;
    state.want_materials = materials;
    state.want_instances = instances;
    Status::Ok
}

/// The columns the plan reads, for the rows the frame holds.
struct Columns<'a> {
    pass_kind: &'a [u8],
    pass_view: &'a [u16],
    view_targets: &'a [u16],
    view_rect: &'a [[f32; 4]],
    view_projection: &'a [[f32; 16]],
    view_prev: &'a [[f32; 16]],
    view_matrix: &'a [[f32; 16]],
    view_jitter: &'a [[f32; 2]],
    view_prev_jitter: &'a [[f32; 2]],
    view_far: &'a [f32],
    vis_mask: &'a [u32],
    range_batch: &'a [u32],
    range_first: &'a [u32],
    range_count: &'a [u32],
    batch_mesh: &'a [u32],
    batch_material: &'a [u32],
    batch_submesh_first: &'a [u32],
    batch_submesh_count: &'a [u16],
    batch_material_count: &'a [u16],
    mesh_layout: &'a [u16],
    mesh_index_format: &'a [u8],
    submesh_start: &'a [u32],
    submesh_count: &'a [u32],
    submesh_slot: &'a [u16],
    material_surface: &'a [u8],
    material_flags: &'a [u8],
    material_surface_flags: &'a [u16],
    material_geometry_flags: &'a [u8],
    /// The four textures' handles, in `MATERIAL_TEXTURE_*` order.
    material_textures: [&'a [u32]; 4],
    inst_world: &'a [[f32; 16]],
    inst_prev: &'a [[f32; 16]],
    inst_row: &'a [u32],
}

/// The scene's accessors the columns are taken from.
struct Rows {
    passes: Pass,
    views: View,
    drawables: Drawable,
    ranges: PassRange,
    batches: Batch,
    meshes: Mesh,
    submeshes: Submesh,
    materials: Material,
    instances: Instance,
    pass_rows: usize,
    view_rows: usize,
}

impl Rows {
    /// The tables as the frame's plan left them. `None` once the scene has reserved again, and on a skipped frame.
    fn of(frame: &FrameContext) -> Option<Rows> {
        let scene = &frame.scene;
        if scene.rows(Pass::DESC.id) == 0 || scene.rows(View::DESC.id) == 0 {
            return None;
        }
        let passes = scene.passes();
        let views = scene.views();
        Some(Rows {
            pass_rows: usize::from(frame.settings.pass_count).min(passes.capacity() as usize),
            view_rows: usize::from(frame.settings.view_count).min(views.capacity() as usize),
            passes,
            views,
            drawables: scene.drawables(),
            ranges: scene.pass_ranges(frame.batch.ranges)?,
            batches: scene.batches(),
            meshes: scene.meshes(),
            submeshes: scene.submeshes(),
            materials: scene.materials(),
            instances: scene.instances(frame.batch.instances)?,
        })
    }
}

/// The view rows and pass rows of the frame, the lists' rows, and every row of the row tables.
fn columns(rows: &Rows) -> Columns<'_> {
    let (pass_rows, view_rows) = (rows.pass_rows, rows.view_rows);
    let Rows {
        passes,
        views,
        drawables,
        ranges,
        batches,
        meshes,
        submeshes,
        materials,
        instances,
        ..
    } = rows;
    // SAFETY: the pass only reads these columns, inside `execute_frame` after the `plan` that published them; nothing
    // writes a table between `plan` and the frame's last seam, and no `&mut` of them is alive here.
    unsafe {
        Columns {
            pass_kind: &passes.column(Pass::kind)[..pass_rows],
            pass_view: &passes.column(Pass::view)[..pass_rows],
            view_targets: &views.column(View::geometry_targets)[..view_rows],
            view_rect: &views.column(View::rect)[..view_rows],
            view_projection: &views.column(View::view_projection)[..view_rows],
            view_prev: &views.column(View::prev_view_projection)[..view_rows],
            view_matrix: &views.column(View::view_matrix)[..view_rows],
            view_jitter: &views.column(View::jitter)[..view_rows],
            view_prev_jitter: &views.column(View::prev_jitter)[..view_rows],
            view_far: &views.column(View::far)[..view_rows],
            vis_mask: drawables.column(Drawable::vis_mask),
            range_batch: ranges.column(PassRange::batch),
            range_first: ranges.column(PassRange::first),
            range_count: ranges.column(PassRange::count),
            batch_mesh: batches.column(Batch::mesh),
            batch_material: batches.column(Batch::material),
            batch_submesh_first: batches.column(Batch::submesh_first),
            batch_submesh_count: batches.column(Batch::submesh_count),
            batch_material_count: batches.column(Batch::material_count),
            mesh_layout: meshes.column(Mesh::vertex_layout),
            mesh_index_format: meshes.column(Mesh::index_format),
            submesh_start: submeshes.column(Submesh::index_start),
            submesh_count: submeshes.column(Submesh::index_count),
            submesh_slot: submeshes.column(Submesh::material_slot),
            material_surface: materials.column(Material::surface),
            material_flags: materials.column(Material::flags),
            material_surface_flags: materials.column(Material::surface_flags),
            material_geometry_flags: materials.column(Material::geometry_flags),
            material_textures: [
                materials.column(Material::base_color_texture),
                materials.column(Material::normal_texture),
                materials.column(Material::metal_rough_texture),
                materials.column(Material::emissive_texture),
            ],
            inst_world: instances.column(Instance::inst_world),
            inst_prev: instances.column(Instance::inst_prev),
            inst_row: instances.column(Instance::inst_row),
        }
    }
}

/// Writes material row `row`'s record (row 0: the default material) into the scratch, once a frame.
fn write_material(state: &mut GbufferState, frame: &FrameContext, row: u32) {
    let at = row as usize;
    if state.material_frame.get(at) == Some(&state.serial) {
        return;
    }
    let Some(stamp) = state.material_frame.get_mut(at) else {
        return;
    };
    *stamp = state.serial;
    let values = if row == 0 {
        MaterialValues::default()
    } else {
        let materials = frame.scene.materials();
        // SAFETY: as `columns`'; the row is inside the table (the stamp list is as long as its reserve).
        unsafe {
            let emissive = materials.column(Material::emissive)[at];
            MaterialValues {
                base_colour: materials.column(Material::base_color)[at],
                emissive: [emissive[0], emissive[1], emissive[2]],
                metal: materials.column(Material::metallic)[at],
                roughness: materials.column(Material::roughness)[at],
                normal_scale: materials.column(Material::normal_scale)[at],
                alpha_cutoff: materials.column(Material::alpha_cutoff)[at],
                reactive: materials.column(Material::reactive)[at],
                dielectric_f0: MaterialValues::dielectric_f0_of(
                    materials.column(Material::f0_factor)[at],
                ),
                uv_transform: materials.column(Material::uv_transform)[at],
                // Babylon's `wAng` (the host writes the offsets for a rotation before the scale and the offset)
                uv_turn: {
                    let radians = materials.column(Material::uv_rotation)[at];
                    let turn = f64::from(radians);
                    MaterialValues::uv_turn_of(
                        radians,
                        libm::cos(turn) as f32,
                        libm::sin(turn) as f32,
                    )
                },
            }
        }
    };
    let mut floats = [0.0f32; MATERIAL_BYTES / 4];
    values.write(&mut floats);
    let from = at * UNIFORM_STRIDE as usize;
    state.materials[from..from + MATERIAL_BYTES].copy_from_slice(bytes_of(&floats));
    if state.material_low >= state.material_high {
        state.material_low = row;
        state.material_high = row + 1;
    } else {
        state.material_low = state.material_low.min(row);
        state.material_high = state.material_high.max(row + 1);
    }
}

/// Writes view row `view`'s record into the scratch.
fn write_view(state: &mut GbufferState, c: &Columns<'_>, view: usize) {
    let projection = c.view_projection[view];
    let prev = c.view_prev[view];
    let matrix = c.view_matrix[view];
    let values = ViewValues {
        view_projection: projection,
        // a host that has not written it: a still camera
        prev_view_projection: if prev.iter().all(|&value| value == 0.0) {
            projection
        } else {
            prev
        },
        view: matrix,
        jitter: c.view_jitter[view],
        prev_jitter: c.view_prev_jitter[view],
        eye: eye_of(&matrix),
        // a left-handed view that is not a mirror (Babylon's `vEyePosition.w`)
        eye_w: -1.0,
    };
    let mut floats = [0.0f32; VIEW_BYTES / 4];
    values.write(&mut floats);
    let from = view * UNIFORM_STRIDE as usize;
    state.views[from..from + VIEW_BYTES].copy_from_slice(bytes_of(&floats));
    state.view_rows = state.view_rows.max(view as u32 + 1);
}

/// Packs the instances `first..first + count` of the streams that view bit `bit` sees (every one with `bit` 0) into
/// instance records from `state.instance_count` on, with the geometry flags `flags`. Returns the first record, how many
/// were packed, and which kinds of handedness they have.
fn pack(
    state: &mut GbufferState,
    c: &Columns<'_>,
    first: u32,
    count: u32,
    bit: u32,
    flags: u32,
) -> (u32, u32, u8) {
    const WORDS: usize = INSTANCE_STRIDE / 4;
    let start = state.instance_count;
    let room = (state.instances.len() / WORDS) as u32;
    let first = first as usize;
    let end = (first + count as usize).min(c.inst_world.len());
    let mut kinds = 0u8;
    for entry in first.min(end)..end {
        if bit != 0 {
            let row = c.inst_row[entry] as usize;
            if c.vis_mask.get(row).is_none_or(|mask| mask & bit == 0) {
                continue;
            }
        }
        if state.instance_count == room {
            break;
        }
        let world = &c.inst_world[entry];
        kinds |= if mirrors(world) { MIRRORED } else { PLAIN };
        let at = state.instance_count as usize * WORDS;
        let out: &mut [u32; WORDS] = (&mut state.instances[at..at + WORDS]).try_into().unwrap();
        render_shader::geometry::write_instance(world, &c.inst_prev[entry], flags, out);
        state.instance_count += 1;
    }
    (start, state.instance_count - start, kinds)
}

/// The variant bits of `MATERIAL_TEXTURES`' maps that `maps` holds (bit `t`: texture `t`).
fn map_bits(maps: u8) -> u16 {
    let mut bits = 0;
    for (at, texture) in MATERIAL_TEXTURES.iter().enumerate() {
        if maps & (1 << at) != 0 {
            bits |= texture.variant;
        }
    }
    bits
}

/// A key's local value but the generation: the canonical variant of `variant` with the maps `maps`, and `handed`.
fn local_of(variant: u16, maps: u8, handed: u32) -> u32 {
    u32::from(GeometryVariant::new(variant | map_bits(maps)).bits()) | handed
}

/// The slot of the key of `local` in the manager, asked for once a run of draws with the same key; with `fallback`
/// (another local value) the key of that one is asked for too and named its fallback, which draws in its place until
/// it is ready.
fn slot_of(
    state: &mut GbufferState,
    pipelines: &mut Pipelines,
    local: u32,
    fallback: Option<u32>,
) -> u32 {
    if state.generation == 0 {
        return NO_SLOT;
    }
    let Some(key) = key(state.generation, local) else {
        return NO_SLOT;
    };
    if state.asked.0 != key || state.asked.1 == NO_SLOT {
        let fallback = match fallback {
            Some(other) if other != local => key_slot(state.generation, pipelines, other, NO_SLOT),
            _ => NO_SLOT,
        };
        state.asked = (key, pipelines.request(key, fallback));
    }
    state.asked.1
}

/// The slot of the key of `generation` and `local`, asked for with `fallback`; [`NO_SLOT`] for no key.
fn key_slot(generation: u32, pipelines: &mut Pipelines, local: u32, fallback: u32) -> u32 {
    key(generation, local).map_or(NO_SLOT, |key| pipelines.request(key, fallback))
}

/// Plans the draws of one geometry pass row (`pass`, of view `view`) into the state's lists.
fn plan_pass(
    state: &mut GbufferState,
    frame: &FrameContext,
    c: &Columns<'_>,
    pipelines: &mut Pipelines,
    pass: usize,
    view: usize,
) {
    let span = frame.batch.spans().get(pass).copied().unwrap_or_default();
    let bit = if (view as u32) < frame.cull.views {
        1u32 << view
    } else {
        0
    };
    let ranges = span.first_range as usize..(span.first_range + span.ranges) as usize;
    for range in ranges {
        let (Some(&batch), Some(&first), Some(&count)) = (
            c.range_batch.get(range),
            c.range_first.get(range),
            c.range_count.get(range),
        ) else {
            continue;
        };
        let batch = batch as usize;
        if count == 0 || batch == 0 || batch >= c.batch_mesh.len() {
            continue;
        }
        let mesh_handle = c.batch_mesh[batch];
        let mesh_row = index_of(mesh_handle) as usize;
        if mesh_row == 0 || mesh_row >= c.mesh_layout.len() {
            continue;
        }
        let layout = c.mesh_layout[mesh_row];
        if mesh_vertex_layout::stride(layout).is_none() {
            continue;
        }
        let mut of_mesh = 0u16;
        if mesh_vertex_layout::has_normal(layout) {
            of_mesh |= GeometryVariant::NORMAL;
        }
        if mesh_vertex_layout::has_uv(layout) {
            of_mesh |= GeometryVariant::UV;
        }
        // the vertex colours' bytes are in the buffer whether or not the material reads them
        let colour_bytes = if mesh_vertex_layout::has_color(layout) {
            KEY_COLOUR_BYTES
        } else {
            0
        };
        let index_u32 = c.mesh_index_format[mesh_row] == mesh_index_format::U32;
        let material_base = index_of(c.batch_material[batch]);
        let material_count = u32::from(c.batch_material_count[batch]).max(1);
        let submesh_first = c.batch_submesh_first[batch] as usize;
        // the range's records, once packed, and the geometry flags they carry
        let mut packed: Option<(u32, u32, u8, u32)> = None;
        for submesh in submesh_first..submesh_first + c.batch_submesh_count[batch] as usize {
            let (Some(&index_start), Some(&index_count), Some(&slot)) = (
                c.submesh_start.get(submesh),
                c.submesh_count.get(submesh),
                c.submesh_slot.get(submesh),
            ) else {
                continue;
            };
            if index_count == 0 {
                continue;
            }
            let mut material = 0u32;
            if material_base != 0 && u32::from(slot) < material_count {
                let row = material_base + u32::from(slot);
                if (row as usize) < c.material_flags.len() {
                    material = row;
                }
            }
            let mut variant = of_mesh;
            let mut flags = 0u32;
            let mut maps = 0u8;
            let mut needs_base = false;
            if material != 0 {
                let at = material as usize;
                let surface = c.material_surface[at];
                if (surface != material_surface::OPAQUE && surface != material_surface::CUTOUT)
                    || c.material_surface_flags[at] & surface_flags::CORE_COMPOSES == 0
                {
                    continue;
                }
                if surface == material_surface::CUTOUT {
                    variant |= GeometryVariant::CUTOUT;
                }
                if c.material_flags[at] & material_flags::DOUBLE_SIDED != 0 {
                    variant |= GeometryVariant::TWO_SIDED;
                }
                flags = u32::from(c.material_geometry_flags[at]);
                if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
                    variant |= GeometryVariant::NORMAL_MAP_GREEN_DOWN;
                }
                // the mesh's colours multiply the base colour where the material says so (Babylon's VERTEXCOLOR)
                if colour_bytes != 0
                    && c.material_surface_flags[at] & surface_flags::VERTEX_COLOR != 0
                {
                    variant |= GeometryVariant::VERTEX_COLOR;
                }
                // the maps the row's last binding bound, of the textures it still names
                maps = state.material_maps.get(at).copied().unwrap_or(0);
                for (texture, handles) in c.material_textures.iter().enumerate() {
                    if handles.get(at).is_none_or(|&handle| handle == 0) {
                        maps &= !(1 << texture);
                    }
                }
                // a cutout reads its alpha from its base colour texture: it is planned with it, and drawn only when
                // it is bound (`bind_materials`)
                needs_base = surface == material_surface::CUTOUT
                    && variant & GeometryVariant::UV != 0
                    && c.material_textures[0]
                        .get(at)
                        .is_some_and(|&handle| handle != 0);
                if needs_base {
                    maps |= BASE_MAP;
                }
            }
            // the records: this range's, packed again only for a submesh whose geometry flags differ
            let (first_instance, instances, kinds) = match packed {
                Some((start, packed_count, kinds, packed_flags)) if packed_flags == flags => {
                    (start, packed_count, kinds)
                }
                _ => {
                    let (start, packed_count, kinds) = pack(state, c, first, count, bit, flags);
                    packed = Some((start, packed_count, kinds, flags));
                    (start, packed_count, kinds)
                }
            };
            if instances == 0 {
                continue;
            }
            write_material(state, frame, material);
            let split = if kinds == PLAIN | MIRRORED {
                KEY_SPLIT
            } else {
                0
            };
            for kind in [PLAIN, MIRRORED] {
                if kinds & kind == 0 || state.draws.len() == state.draws.capacity() {
                    continue;
                }
                let handed = colour_bytes | split | if kind == MIRRORED { KEY_MIRRORED } else { 0 };
                let local = local_of(variant, maps, handed);
                // the fallback leaves out the maps that may be missing: every one, but a cutout's base colour
                let floor = if needs_base { BASE_MAP } else { 0 };
                let fallback = (maps != floor).then(|| local_of(variant, floor, handed));
                let slot = slot_of(state, pipelines, local, fallback);
                state.draws.push(Draw {
                    slot,
                    mesh_row: mesh_row as u32,
                    mesh_handle,
                    index_u32,
                    index_start,
                    index_count,
                    first_instance,
                    instances,
                    material,
                    variant,
                    handed,
                    maps,
                    needs_base,
                });
            }
        }
    }
}

/// Declares what the pass writes this frame (`depth` and the five colour targets, made at the surface's size and
/// cleared once) when a view of the frame has a geometry pass, plans the frame's draws, and asks `pipelines` for their
/// keys ([`Pipelines::request`]) before the manager is serviced, so a key first asked for here is asked of the device
/// this frame. Allocates nothing. A frame with no surface size, or no view with a geometry pass, declares nothing.
pub fn setup(
    state: &mut GbufferState,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    state.draws.clear();
    state.view_draws.clear();
    state.view_rows = 0;
    state.instance_count = 0;
    state.material_low = 0;
    state.material_high = 0;
    state.asked = (u32::MAX, NO_SLOT);
    state.serial = state.serial.wrapping_add(1).max(1);
    let size = graph.surface_size();
    if size.contains(&0) {
        return;
    }
    let Some(rows) = Rows::of(frame) else {
        return;
    };
    let c = columns(&rows);
    for pass in 0..c.pass_kind.len() {
        if c.pass_kind[pass] != pass_kind::GEOMETRY {
            continue;
        }
        let view = usize::from(c.pass_view[pass]);
        if view >= c.view_targets.len()
            || c.view_targets[view] == 0
            || state.view_draws.len() == state.view_draws.capacity()
            || (view + 1) * UNIFORM_STRIDE as usize > state.views.len()
        {
            continue;
        }
        let Some(rect) = view_pixels(c.view_rect[view], size) else {
            continue;
        };
        write_view(state, &c, view);
        let first = state.draws.len() as u32;
        plan_pass(state, frame, &c, pipelines, pass, view);
        state.view_draws.push(ViewDraws {
            view: view as u32,
            rect,
            first,
            count: state.draws.len() as u32 - first,
        });
    }
    if state.view_draws.is_empty() {
        return;
    }
    let mut builder = graph.add_pass(keys::Pass::Gbuffer.name());
    let depth = names::format(names::DEPTH).unwrap_or(TextureFormat::Depth32Float);
    builder.create(names::DEPTH, TextureDecl::surface(depth));
    for name in COLOUR_TARGETS {
        let format = names::format(name).unwrap_or(TextureFormat::Rgba16Float);
        builder.create(name, TextureDecl::surface(format));
    }
    let view_depth = view_depth_clear(&c, &state.view_draws);
    for name in COLOUR_TARGETS {
        let clear = if name == names::GBUFFER_VIEW_DEPTH {
            view_depth
        } else {
            CLEAR_COLOUR
        };
        builder.colour(name, ColorLoad::Clear(clear), true);
    }
    builder.depth(names::DEPTH, DepthLoad::Clear(CLEAR_DEPTH), true);
    builder.kind(PassKind::Geometry);
    state.pass = builder.id();
}

/// Makes what the pass keeps on `frame`'s device the first time it draws on it: the layouts (a new generation, whose
/// keys [`setup`] asks for from the next frame). The ids of the device before are dead with it: nothing is destroyed
/// here.
fn attach<D: Device>(state: &mut GbufferState, frame: &mut CoreFrame<'_, D>) -> Status {
    let epoch = frame.device.epoch();
    if state.epoch == epoch {
        return Status::Ok;
    }
    let view_entries = [BindGroupLayoutEntry {
        binding: bind::VIEW,
        visibility: shader_stage::VERTEX | shader_stage::FRAGMENT,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: VIEW_BYTES as u64,
        },
    }];
    let texture = BindingType::Texture {
        sample: TextureSampleType::Float { filterable: true },
        dimension: TextureViewDimension::D2,
        multisampled: false,
    };
    let mut material_entries = [BindGroupLayoutEntry {
        binding: bind::MATERIAL,
        visibility: shader_stage::VERTEX | shader_stage::FRAGMENT,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: MATERIAL_BYTES as u64,
        },
    }; 1 + 2 * MATERIAL_TEXTURES.len()];
    for (at, held) in MATERIAL_TEXTURES.iter().enumerate() {
        material_entries[1 + 2 * at] = BindGroupLayoutEntry {
            binding: held.binding,
            visibility: shader_stage::FRAGMENT,
            ty: texture,
        };
        material_entries[2 + 2 * at] = BindGroupLayoutEntry {
            binding: held.sampler,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::Sampler(SamplerBinding::Filtering),
        };
    }
    let instance_entries = [BindGroupLayoutEntry {
        binding: bind::INSTANCES,
        visibility: shader_stage::VERTEX,
        ty: BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size: INSTANCE_STRIDE as u64,
        },
    }];
    let mut layouts = [BindGroupLayoutId::NULL; 3];
    for (at, (label, entries)) in [
        ("gbuffer/layout/view", &view_entries[..]),
        ("gbuffer/layout/material", &material_entries[..]),
        ("gbuffer/layout/instances", &instance_entries[..]),
    ]
    .into_iter()
    .enumerate()
    {
        match frame
            .device
            .bind_group_layout_create(&BindGroupLayoutDesc { label, entries })
        {
            Ok(layout) => layouts[at] = layout,
            Err(_) => {
                for made in &layouts[..at] {
                    frame.device.bind_group_layout_destroy(*made);
                }
                return Status::Device;
            }
        }
    }
    state.epoch = epoch;
    state.layouts = layouts;
    // the textures are made again on this device: none is bound until the table says so
    state.material_maps.fill(0);
    state.view_buffer = None;
    state.material_buffer = None;
    state.instance_buffer = None;
    state.held = Held::default();
    state.generation = if state.generation + 1 >= GENERATIONS {
        1
    } else {
        state.generation + 1
    };
    // this frame's slots are the keys of the layouts before, or none
    for draw in &mut state.draws {
        draw.slot = NO_SLOT;
    }
    Status::Ok
}

/// `held`, or a buffer of `bytes` from the pool when it holds fewer (the one held given back).
fn buffer<D: Device>(
    frame: &mut CoreFrame<'_, D>,
    held: Option<PooledBuffer>,
    feature: &'static str,
    bytes: u64,
    usage: u32,
    held_bytes: &mut u64,
) -> Option<PooledBuffer> {
    if let Some(buffer) = held {
        if *held_bytes >= bytes {
            return Some(buffer);
        }
        frame.gpu.buffer_release(buffer);
    }
    let label = Label::new(keys::Pass::Gbuffer.name(), feature, "scene");
    let made = frame
        .gpu
        .buffer(frame.device, label, bytes, usage | buffer_usage::COPY_DST)
        .ok()?;
    *held_bytes = bytes;
    Some(made)
}

/// What the device buffers hold, in bytes.
#[derive(Clone, Copy, Debug, Default)]
struct Held {
    views: u64,
    materials: u64,
    instances: u64,
}

/// The pass's buffers at the sizes [`reserve`] asked for, this frame's records in them, and the view's and the
/// instances' bind groups (a material row's is [`bind_materials`]').
fn upload<D: Device>(
    state: &mut GbufferState,
    frame: &mut CoreFrame<'_, D>,
) -> Option<[BindGroupId; 2]> {
    let stride = u64::from(UNIFORM_STRIDE);
    let mut held = state.held;
    // a buffer is made again, larger, when the capacities grew
    let views = buffer(
        frame,
        state.view_buffer.take(),
        "views",
        u64::from(state.want_views) * stride,
        buffer_usage::UNIFORM,
        &mut held.views,
    )?;
    state.view_buffer = Some(views);
    let materials = buffer(
        frame,
        state.material_buffer.take(),
        "materials",
        u64::from(state.want_materials) * stride,
        buffer_usage::UNIFORM,
        &mut held.materials,
    )?;
    state.material_buffer = Some(materials);
    let instances = buffer(
        frame,
        state.instance_buffer.take(),
        "instances",
        u64::from(state.want_instances) * INSTANCE_STRIDE as u64,
        buffer_usage::STORAGE,
        &mut held.instances,
    )?;
    state.instance_buffer = Some(instances);
    state.held = held;

    let device = &mut *frame.device;
    let view_bytes = state.view_rows as usize * UNIFORM_STRIDE as usize;
    let material_from = state.material_low as usize * UNIFORM_STRIDE as usize;
    let material_to = state.material_high as usize * UNIFORM_STRIDE as usize;
    let instance_words = state.instance_count as usize * (INSTANCE_STRIDE / 4);
    let written = (view_bytes == 0
        || device
            .buffer_write(views.id, 0, &state.views[..view_bytes])
            .is_ok())
        && (material_to <= material_from
            || device
                .buffer_write(
                    materials.id,
                    material_from as u64,
                    &state.materials[material_from..material_to],
                )
                .is_ok())
        && (instance_words == 0
            || device
                .buffer_write(
                    instances.id,
                    0,
                    bytes_of(&state.instances[..instance_words]),
                )
                .is_ok());
    if !written {
        return None;
    }

    let label = |feature| Label::new(keys::Pass::Gbuffer.name(), feature, "scene");
    let view_group = frame
        .gpu
        .bind_group(
            frame.device,
            label("view"),
            state.layouts[0],
            &[BindEntry {
                binding: bind::VIEW,
                resource: BindingResource::Buffer {
                    buffer: views.id,
                    offset: 0,
                    size: VIEW_BYTES as u64,
                },
                generation: views.generation,
            }],
        )
        .ok()?;
    let instance_group = frame
        .gpu
        .bind_group(
            frame.device,
            label("instances"),
            state.layouts[2],
            &[BindEntry {
                binding: bind::INSTANCES,
                resource: BindingResource::Buffer {
                    buffer: instances.id,
                    offset: 0,
                    size: 0,
                },
                generation: instances.generation,
            }],
        )
        .ok()?;
    Some([view_group, instance_group])
}

/// Material row `row`'s group: its uniform record (read at the row's dynamic offset) in `materials`, and for each of its
/// four textures what the texture table binds for its handle and its `sampler` bits; with the maps bound (bit `t`:
/// texture `t` is the row's own, whole). Row 0, the default material, binds the fallbacks. `None` when the device
/// refused a fallback, a sampler or the group.
fn bind_material<D: Device>(
    state: &GbufferState,
    frame: &mut CoreFrame<'_, D>,
    materials: PooledBuffer,
    row: usize,
) -> Option<(BindGroupId, u8)> {
    let (handles, sampler) = if row == 0 {
        ([0u32; 4], 0u32)
    } else {
        let table = frame.frame.scene.materials();
        // SAFETY: as `columns`'; the row is one `plan_pass` took inside the table.
        unsafe {
            (
                [
                    *table.column(Material::base_color_texture).get(row)?,
                    *table.column(Material::normal_texture).get(row)?,
                    *table.column(Material::metal_rough_texture).get(row)?,
                    *table.column(Material::emissive_texture).get(row)?,
                ],
                u32::from(*table.column(Material::sampler).get(row)?),
            )
        }
    };
    let mut entries = [BindEntry {
        binding: bind::MATERIAL,
        resource: BindingResource::Buffer {
            buffer: materials.id,
            offset: 0,
            size: MATERIAL_BYTES as u64,
        },
        generation: materials.generation,
    }; 1 + 2 * MATERIAL_TEXTURES.len()];
    let mut maps = 0u8;
    for (at, texture) in MATERIAL_TEXTURES.iter().enumerate() {
        let bound = frame
            .gpu
            .material_binding(frame.device, at as u32, handles[at], sampler)
            .ok()?;
        if bound.textured {
            maps |= 1 << at;
        }
        entries[1 + 2 * at] = BindEntry {
            binding: texture.binding,
            resource: BindingResource::TextureView(bound.view),
            generation: bound.generation,
        };
        // the table makes a sampler once a device: the layouts' generation steps with the device
        entries[2 + 2 * at] = BindEntry {
            binding: texture.sampler,
            resource: BindingResource::Sampler(bound.sampler),
            generation: state.generation,
        };
    }
    let label = Label::new(keys::Pass::Gbuffer.name(), "material", "scene");
    let group = frame
        .gpu
        .bind_group(frame.device, label, state.layouts[1], &entries)
        .ok()?;
    Some((group, maps))
}

/// Binds each material row the frame draws, once ([`bind_material`]: from the context's cache, so a group is made only
/// when a texture's view changed), and keeps the maps it bound for the next `setup`. A draw planned with other maps
/// than its row binds now takes the key of what is bound, asked for with its planned slot as the fallback: the frame a
/// texture is whole it draws textured when that pipeline is ready and with the planned one until then. A cutout draw
/// whose base colour texture is not bound this frame is skipped and counted (its slot is none: the manager counts it
/// when it is resolved). A row the device refused keeps a null group (its draws are skipped). Allocates nothing.
fn bind_materials<D: Device>(state: &mut GbufferState, frame: &mut CoreFrame<'_, D>) {
    let Some(materials) = state.material_buffer else {
        return;
    };
    for at in 0..state.draws.len() {
        let draw = state.draws[at];
        let row = draw.material as usize;
        if row >= state.material_bound.len() {
            continue;
        }
        if state.material_bound[row] != state.serial {
            state.material_bound[row] = state.serial;
            match bind_material(state, frame, materials, row) {
                Some((group, maps)) => {
                    state.material_groups[row] = group;
                    state.material_maps[row] = maps;
                }
                None => state.material_groups[row] = BindGroupId::NULL,
            }
        }
        let maps = state.material_maps[row];
        if draw.needs_base && maps & BASE_MAP == 0 {
            // a cutout with the white fallback for its alpha would draw as a solid card: skipped, counted
            state.draws[at].slot = NO_SLOT;
            continue;
        }
        if maps == draw.maps || draw.slot == NO_SLOT {
            continue;
        }
        let bound = local_of(draw.variant, maps, draw.handed);
        if bound != local_of(draw.variant, draw.maps, draw.handed) {
            let slot = key_slot(state.generation, frame.pipelines, bound, draw.slot);
            if slot != NO_SLOT {
                state.draws[at].slot = slot;
            }
        }
    }
}

/// Draws every view's G-buffer: one render pass (more when the commands outgrow their room), cleared once, each view
/// in its rectangle, a range's visible instances one instanced draw a submesh. A draw whose pipeline is not ready is
/// skipped and counted. Allocates nothing on the core's heap. A pass the graph culled draws and counts nothing.
pub fn execute<D: Device>(state: &mut GbufferState, frame: &mut CoreFrame<'_, D>) -> Status {
    let Some(targets) = frame.graph.targets(state.pass) else {
        return Status::Ok;
    };
    let mut colour = [ColorAttachment {
        view: render_device::TextureViewId::NULL,
        load: ColorLoad::Load,
        store: true,
    }; COLOUR_TARGETS.len()];
    if targets.colour.len() != colour.len() {
        return Status::Ok;
    }
    colour.copy_from_slice(targets.colour);
    let Some(mut depth) = targets.depth else {
        return Status::Ok;
    };
    if attach(state, frame) != Status::Ok {
        return Status::Device;
    }
    let Some(groups) = upload(state, frame) else {
        return Status::Device;
    };
    bind_materials(state, frame);
    let timing = super::timing_tag(frame.frame.settings.frame, pass_name::GEOMETRY);
    let Ok(encoder) = frame.device.encoder_begin(PASS_LABEL) else {
        return Status::Device;
    };

    let GbufferState {
        commands,
        offsets,
        draws,
        view_draws,
        material_groups,
        ..
    } = state;
    let mut first_pass = true;
    let mut result = Ok(());
    // Sends the commands recorded so far as one device pass; the next one loads what it drew.
    let mut flush = |device: &mut D,
                     commands: &mut Vec<PassCommand>,
                     colour: &mut [ColorAttachment; COLOUR_TARGETS.len()],
                     depth: &mut DepthAttachment| {
        let sent = device.render_pass(
            encoder,
            &RenderPassDesc {
                label: PASS_LABEL,
                color: colour,
                depth: Some(*depth),
                timestamp: first_pass.then_some(timing),
            },
            commands,
            offsets,
        );
        first_pass = false;
        commands.clear();
        for attachment in colour.iter_mut() {
            attachment.load = ColorLoad::Load;
        }
        depth.load = DepthLoad::Load;
        sent
    };
    commands.clear();
    let begin_view = |commands: &mut Vec<PassCommand>, view: &ViewDraws| {
        let [x, y, width, height] = view.rect;
        commands.push(PassCommand::SetBindGroup {
            index: bind::GROUP_INSTANCES,
            group: groups[1],
            offset_first: 0,
            offset_count: 0,
        });
        commands.push(PassCommand::SetViewport {
            x: x as f32,
            y: y as f32,
            width: width as f32,
            height: height as f32,
            min_depth: 0.0,
            max_depth: 1.0,
        });
        commands.push(PassCommand::SetScissor {
            x,
            y,
            width,
            height,
        });
        commands.push(PassCommand::SetBindGroup {
            index: bind::GROUP_VIEW,
            group: groups[0],
            offset_first: view.view,
            offset_count: 1,
        });
    };
    'views: for view in view_draws.iter() {
        if commands.len() + VIEW_COMMANDS + DRAW_COMMANDS > commands.capacity() {
            result = flush(frame.device, commands, &mut colour, &mut depth);
            if result.is_err() {
                break;
            }
        }
        begin_view(commands, view);
        // what the device pass has set: a draw sets only what differs
        let mut set = (PipelineId::NULL, u32::MAX, render_device::BufferId::NULL);
        for draw in &draws[view.first as usize..(view.first + view.count) as usize] {
            // resolved once a draw, so each draw skipped is counted
            let pipeline = frame.pipelines.resolve(draw.slot);
            if pipeline.is_null() {
                continue;
            }
            let Some(mesh) = frame.geometry.get(draw.mesh_row, draw.mesh_handle) else {
                continue;
            };
            let material_group = material_groups
                .get(draw.material as usize)
                .copied()
                .unwrap_or(BindGroupId::NULL);
            if material_group.is_null() {
                continue;
            }
            let index_bytes = if draw.index_u32 { 4 } else { 2 };
            let end = (u64::from(draw.index_start) + u64::from(draw.index_count)) * index_bytes;
            if end > u64::from(mesh.index_bytes) {
                continue;
            }
            if commands.len() + DRAW_COMMANDS > commands.capacity() {
                result = flush(frame.device, commands, &mut colour, &mut depth);
                if result.is_err() {
                    break 'views;
                }
                begin_view(commands, view);
                set = (PipelineId::NULL, u32::MAX, render_device::BufferId::NULL);
            }
            if set.0 != pipeline {
                commands.push(PassCommand::SetPipeline(pipeline));
                set.0 = pipeline;
            }
            if set.1 != draw.material {
                commands.push(PassCommand::SetBindGroup {
                    index: bind::GROUP_MATERIAL,
                    group: material_group,
                    offset_first: draw.material,
                    offset_count: 1,
                });
                set.1 = draw.material;
            }
            if set.2 != mesh.vertex {
                commands.push(PassCommand::SetVertexBuffer {
                    slot: 0,
                    buffer: mesh.vertex,
                    offset: 0,
                    size: 0,
                });
                commands.push(PassCommand::SetIndexBuffer {
                    buffer: mesh.index,
                    format: if draw.index_u32 {
                        IndexFormat::Uint32
                    } else {
                        IndexFormat::Uint16
                    },
                    offset: 0,
                    size: 0,
                });
                set.2 = mesh.vertex;
            }
            commands.push(PassCommand::DrawIndexed {
                first_index: draw.index_start,
                index_count: draw.index_count,
                base_vertex: 0,
                first_instance: draw.first_instance,
                instance_count: draw.instances,
            });
        }
    }
    if result.is_ok() {
        // the last device pass, or the frame's only one (which clears the targets with nothing drawn)
        result = flush(frame.device, commands, &mut colour, &mut depth);
    }
    let sent = frame.device.submit(encoder);
    if result.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// The vertex buffer of a key's `variant` and colour bytes (`colour`): its stride and its attributes, written into
/// `out`, and how many. The buffer is `render_abi`'s `mesh_vertex_layout`: 32-bit floats interleaved as the position,
/// the normal, one UV set and the colour, each present or not (the variant's `NORMAL` and `UV` are the mesh's own), so
/// the stride is the layout's whatever the variant reads; the colour (location 3) is an attribute only of a variant
/// with [`GeometryVariant::VERTEX_COLOR`], else its bytes are stepped over.
fn vertex_layout(
    variant: GeometryVariant,
    colour: bool,
    out: &mut [VertexAttribute; 4],
) -> (u32, usize) {
    use render_shader::geometry::location;
    let normal = variant.has(GeometryVariant::NORMAL);
    let uv = variant.has(GeometryVariant::UV);
    let mut layout = 0u16;
    if uv {
        layout |= mesh_vertex_layout::POSITION_UV;
    }
    if normal {
        layout |= mesh_vertex_layout::POSITION_NORMAL;
    }
    if colour {
        layout |= mesh_vertex_layout::POSITION_COLOR;
    }
    let stride = mesh_vertex_layout::stride(layout).unwrap_or(12);
    out[0] = VertexAttribute {
        location: location::POSITION,
        offset: 0,
        format: VertexFormat::Float32x3,
    };
    let (mut count, mut offset) = (1, 12u32);
    if normal {
        out[count] = VertexAttribute {
            location: location::NORMAL,
            offset,
            format: VertexFormat::Float32x3,
        };
        count += 1;
        offset += 12;
    }
    if uv {
        out[count] = VertexAttribute {
            location: location::UV,
            offset,
            format: VertexFormat::Float32x2,
        };
        count += 1;
        offset += 8;
    }
    if colour && variant.has(GeometryVariant::VERTEX_COLOR) {
        out[count] = VertexAttribute {
            location: location::COLOUR,
            offset,
            format: VertexFormat::Float32x4,
        };
        count += 1;
    }
    (stride, count)
}

/// The front face, cull mode and vertex entry of a key's handedness bits and variant. The engine's meshes wind
/// clockwise seen from the front in clip space (y up); the device judges the winding in framebuffer space (y down),
/// where the same triangle is counter-clockwise. The core's targets are drawn unflipped, so a plain instance's front
/// face is counter-clockwise (as the cascades pass's is when its target is not flipped); a mirroring matrix turns
/// the winding. (The reference harness's first run, 2026-12-26: with the faces the other way round the pass drew
/// back faces and culled the single-sided ground.)
fn raster(handed: u32, variant: GeometryVariant) -> (FrontFace, CullMode, &'static str) {
    let front = if handed & KEY_MIRRORED != 0 {
        FrontFace::Cw
    } else {
        FrontFace::Ccw
    };
    let cull = if variant.has(GeometryVariant::TWO_SIDED) {
        CullMode::None
    } else {
        CullMode::Back
    };
    let entry = match (handed & KEY_SPLIT != 0, handed & KEY_MIRRORED != 0) {
        (false, _) => entry::VERTEX_ALL,
        (true, false) => entry::VERTEX_PLAIN,
        (true, true) => entry::VERTEX_MIRRORED,
    };
    (front, cull, entry)
}

/// A key's handedness, as its label's feature.
fn feature(handed: u32) -> &'static str {
    match (handed & KEY_SPLIT != 0, handed & KEY_MIRRORED != 0) {
        (false, false) => "all",
        (false, true) => "mirrored",
        (true, false) => "split-plain",
        (true, true) => "split-mirrored",
    }
}

/// The pass's pipelines: the keys of [`keys::Pass::Gbuffer`]'s range whose generation the pass has made, each the
/// template's variant of its low bits. Any other key answers "no such pipeline" (`module_text` false), which fails it in
/// the manager.
impl PipelineSource for GbufferState {
    fn module_key(&self, key: u32) -> u64 {
        // the variant: the handedness and the generation choose an entry point and a layout, not a module
        u64::from(parts(key).2.bits())
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        let (generation, _, variant) = parts(key);
        if generation == 0 || generation > self.generation {
            return false;
        }
        match variant.compose() {
            Ok(composed) => {
                text.push_str(composed.text());
                true
            }
            Err(_) => false,
        }
    }

    fn label(&self, key: u32) -> Label<'_> {
        Label::new(keys::Pass::Gbuffer.name(), feature(parts(key).1), "scene")
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        if self.layouts[0].is_null() {
            return make(&keys::unmade(shader));
        }
        let (_, handed, variant) = parts(key);
        let mut attributes = [VertexAttribute {
            location: 0,
            offset: 0,
            format: VertexFormat::Float32x3,
        }; 4];
        let (stride, count) =
            vertex_layout(variant, handed & KEY_COLOUR_BYTES != 0, &mut attributes);
        let buffers = [VertexBufferLayout {
            stride,
            step: VertexStep::Vertex,
            attributes: &attributes[..count],
        }];
        let mut targets = [ColorTarget {
            format: TextureFormat::Rgba8Unorm,
            blend: None,
            write_mask: 0xf,
        }; COLOUR_TARGETS.len()];
        for (target, name) in targets.iter_mut().zip(COLOUR_TARGETS) {
            target.format = names::format(name).unwrap_or(TextureFormat::Rgba16Float);
        }
        let (front_face, cull, vertex_entry) = raster(handed, variant);
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry,
            fragment_entry: Some(entry::FRAGMENT),
            layouts: &self.layouts,
            vertex_buffers: &buffers,
            topology: Topology::TriangleList,
            cull,
            front_face,
            depth: Some(DepthState {
                format: names::format(names::DEPTH).unwrap_or(TextureFormat::Depth32Float),
                write: true,
                compare: CompareFunction::LessEqual,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &targets,
            samples: 1,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{eye_of, key, parts, vertex_layout, KEY_MIRRORED, KEY_SPLIT};
    use alloc::vec::Vec;
    use render_abi::tables::mesh_vertex_layout;
    use render_device::{VertexAttribute, VertexFormat};
    use render_shader::geometry::GeometryVariant;

    #[test]
    fn every_vertex_layout_has_its_stride_and_offsets_and_the_colour_only_where_the_variant_reads_it(
    ) {
        // (layout, the attributes' locations and offsets) with the variant reading the colour where there is one
        let all = [
            (mesh_vertex_layout::POSITION, 12, &[(0, 0)][..]),
            (mesh_vertex_layout::POSITION_UV, 20, &[(0, 0), (2, 12)][..]),
            (
                mesh_vertex_layout::POSITION_NORMAL,
                24,
                &[(0, 0), (1, 12)][..],
            ),
            (
                mesh_vertex_layout::POSITION_NORMAL_UV,
                32,
                &[(0, 0), (1, 12), (2, 24)][..],
            ),
            (
                mesh_vertex_layout::POSITION_COLOR,
                28,
                &[(0, 0), (3, 12)][..],
            ),
            (
                mesh_vertex_layout::POSITION_UV_COLOR,
                36,
                &[(0, 0), (2, 12), (3, 20)][..],
            ),
            (
                mesh_vertex_layout::POSITION_NORMAL_COLOR,
                40,
                &[(0, 0), (1, 12), (3, 24)][..],
            ),
            (
                mesh_vertex_layout::POSITION_NORMAL_UV_COLOR,
                48,
                &[(0, 0), (1, 12), (2, 24), (3, 32)][..],
            ),
        ];
        let blank = VertexAttribute {
            location: 99,
            offset: 0,
            format: VertexFormat::Float32,
        };
        for (layout, stride, want) in all {
            assert_eq!(mesh_vertex_layout::stride(layout), Some(stride));
            let colour = mesh_vertex_layout::has_color(layout);
            let mut bits = 0;
            if mesh_vertex_layout::has_normal(layout) {
                bits |= GeometryVariant::NORMAL;
            }
            if mesh_vertex_layout::has_uv(layout) {
                bits |= GeometryVariant::UV;
            }
            for reads in [true, false] {
                let variant = GeometryVariant::new(if reads && colour {
                    bits | GeometryVariant::VERTEX_COLOR
                } else {
                    bits
                });
                let mut out = [blank; 4];
                let (got_stride, count) = vertex_layout(variant, colour, &mut out);
                assert_eq!(got_stride, stride, "layout {layout}");
                let got: Vec<(u32, u32)> = out[..count]
                    .iter()
                    .map(|a| (a.location, a.offset))
                    .collect();
                // without the variant's colour, its bytes are stepped over: the same stride, no location 3
                let expect: Vec<(u32, u32)> = want
                    .iter()
                    .copied()
                    .filter(|&(location, _)| reads || location != 3)
                    .collect();
                assert_eq!(got, expect, "layout {layout}, reads {reads}");
                for a in &out[..count] {
                    let format = match a.location {
                        0 | 1 => VertexFormat::Float32x3,
                        2 => VertexFormat::Float32x2,
                        _ => VertexFormat::Float32x4,
                    };
                    assert_eq!(a.format, format);
                }
            }
        }
    }

    #[test]
    fn a_key_keeps_its_generation_handedness_and_variant() {
        let variant = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::CUTOUT);
        let local = u32::from(variant.bits()) | KEY_SPLIT | KEY_MIRRORED;
        let key = key(5, local).unwrap();
        assert_eq!(parts(key), (5, KEY_SPLIT | KEY_MIRRORED, variant));
    }

    #[test]
    fn the_eye_of_a_view_matrix_is_the_cameras_position() {
        // a camera at (1, 2, 3) looking along +Z: world to view is a translation by (-1, -2, -3)
        let mut view = [0.0f32; 16];
        view[0] = 1.0;
        view[5] = 1.0;
        view[10] = 1.0;
        view[15] = 1.0;
        view[12] = -1.0;
        view[13] = -2.0;
        view[14] = -3.0;
        assert_eq!(eye_of(&view), [1.0, 2.0, 3.0]);
    }
}
