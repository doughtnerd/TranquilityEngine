//! The cascade pass (rulings R48 to R51; `proof-layouts.md` sections 2.6, 2.7, 3.2 and 6): the main light's shadow
//! casters, depth only, each cascade into its layer of the map the host imported.
//!
//! **What is drawn.** For each pass row of kind `cascade`, the ranges the casters stage appended for it (table 10),
//! each a batch and a run of the instance streams (table 13). A range is drawn once for each submesh of its batch
//! whose material casts and is opaque or a cutout: the batch's mesh (its committed geometry, [`super::geometry`]),
//! the submesh's indices, the run's instances. A blended surface that casts (its depth prepass, which the host
//! dithers by its alpha) and a material whose shadow moves by itself (`SHADOW_MOVES`: its vertices move in the host's
//! own shadow-depth shader) are the host's to draw (R48), so the core leaves them out.
//!
//! **Which pipeline** (`render_abi`'s `caster_key`): the mesh's vertex layout (`NORMAL`, `UV`); the cascade view's
//! `DEPTH_CLAMP` and `FLIP_Y`; a cutout material with an alpha texture, on a mesh with a UV set (`CUTOUT`; a cutout
//! without either is drawn solid, as Babylon draws it); the batch's `FADE`; the material's `DOUBLE_SIDED`; and the
//! handedness of the range's instances. A mirroring matrix turns a triangle's winding, so it needs the other front
//! face: a range whose instances all mirror is drawn `MIRRORED`, and a range with both kinds is drawn twice
//! (`SPLIT`), each draw leaving the other kind out in the vertex stage. The ranges carry no handedness, so the
//! plan reads it from the instances' matrices ([`Cascades::plan`]).
//!
//! **Two seams** (R49). [`seam::CASCADES_BEFORE`] draws the passes whose `which` is all or still, each into its
//! layer cleared to the far depth, a layer with nothing to draw included; [`seam::CASCADES_AFTER`] draws the
//! passes whose `which` is moving over what the layer holds.
//!
//! **Ready, or nothing.** A frame's first seam decides for both: every pipeline the frame's draws need is made,
//! every mesh is committed in the layout its row names, every map and alpha texture is imported. If one is not,
//! no seam of the frame draws and each answers [`Status::NotReady`], so a layer is never part the core's and part
//! missing; the host draws the frame's cascades itself. A pipeline that failed keeps the pass not ready (the error
//! ring says which, once): the host goes on drawing, which is the fallback.
//!
//! **Device ids.** Everything here is the device's that made it, so the state keeps that device's epoch
//! (`Device::epoch`) and forgets every id when it is handed another: nothing of the old device is destroyed on the
//! new one, the pipelines are asked for again, and the meshes are not committed any more. A view of a map layer and
//! a material's bind group are of the texture an import slot held when they were made; each is made again when the
//! slot holds another (`Device::texture_imported`), and each is destroyed as soon as the slot lets the texture go
//! ([`Cascades::texture_released`], task B20: `seam_texture_release`, or an import over it), so the pass never keeps
//! a texture alive past its slot, and a slot reused for another texture is never drawn with the group of the one
//! before.
//!
//! **A material's alpha texture** is the one imported into the slot its row's `alpha_slot` names (layout revision 6;
//! 0: none). The host hands the slots out (`ImportSlots.ts`).
//!
//! **Memory.** [`Cascades::reserve`] sizes every scratch list from the capacities. The plan and a seam allocate
//! nothing; what a seam makes on the device (a pipeline, a view, a bind group, a grown buffer) it makes the first
//! time a frame needs it.

use alloc::vec::Vec;

use render_abi::tables::{
    batch_flags, cascade_flags, caster_key, gpu, material_flags, material_surface,
    mesh_index_format, mesh_vertex_layout, pass_group, pass_which, seam,
};
use render_abi::{
    Batch, CascadeView, Instance, Material, Mesh, Pass, PassRange, PassTime, PipelineDone,
    Status, Submesh, CONSTS,
};
use render_device::{
    buffer_usage, shader_stage, texture_usage, AddressMode, BindGroupDesc, BindGroupEntry,
    BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingResource,
    BindingType, BufferDesc, BufferId, CompareFunction, CullMode, DepthAttachment, DepthLoad,
    DepthState, Device, DeviceError, DeviceResult, EncoderId, FilterMode, FrontFace, IndexFormat,
    PassCommand, PipelineId, PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerBinding,
    SamplerDesc, SamplerId, ShaderDesc, ShaderId, TextureAspect, TextureDesc, TextureDimension,
    TextureFormat, TextureId, TextureSampleType, TextureViewDesc, TextureViewDimension,
    TextureViewId, TextureWrite, Topology, VertexAttribute, VertexBufferLayout, VertexFormat,
    VertexStep,
};

use super::geometry::Geometry;
use super::shader;
use crate::scene::handles::index_of;
use crate::{Capacities, FrameContext};

/// Whether two names are the same, where `==` on strings cannot run (a constant).
const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// The layout's constant `name`.
const fn constant(name: &str) -> u32 {
    let mut i = 0;
    while i < CONSTS.len() {
        if same(CONSTS[i].name, name) {
            return CONSTS[i].value;
        }
        i += 1;
    }
    panic!("the layout has no such constant")
}

const PASS_CASCADE: u8 = constant("PASS_KIND_CASCADE") as u8;
const PASS_NAME_BEFORE: u32 = constant("PASS_NAME_CASCADES_BEFORE");
const PASS_NAME_AFTER: u32 = constant("PASS_NAME_CASCADES_AFTER");
/// The pass table's id (`SceneOut::rows`).
const TABLE_PASS: u32 = constant("TABLE_PASS");
/// `Pass.group` of the depth group, `execute_group`'s only group (layout revision 7).
const GROUP_DEPTH: u8 = pass_group::DEPTH;
/// `Pass.load_mask`'s depth bit: 1 loads what the target holds, 0 clears it.
const LOAD_DEPTH: u8 = 1;

/// The bytes between two rows of a uniform buffer: WebGPU's `minUniformBufferOffsetAlignment`, which no device
/// lowers.
const UNIFORM_STRIDE: u32 = 256;
/// Every bit a caster key has.
const KEY_BITS: u32 = caster_key::NORMAL
    | caster_key::UV
    | caster_key::CLAMP
    | caster_key::CUTOUT
    | caster_key::FADE
    | caster_key::DOUBLE_SIDED
    | caster_key::MIRRORED
    | caster_key::FLIP_Y
    | caster_key::SPLIT;
/// A draw the core has no pipeline for (a mesh whose vertex layout is none it knows).
const NO_KEY: u32 = u32::MAX;
/// The shader's variants: one module for each set of `NORMAL`, `CUTOUT`, `CLAMP` and `FADE`.
const MODULES: usize = 16;
/// The samplers: one for each set of the material's `ALPHA_CLAMP_U`, `ALPHA_CLAMP_V` and `ALPHA_NEAREST`.
const SAMPLERS: usize = 8;
/// The commands one device pass takes; a cascade with more is drawn in several, the later ones loading.
const COMMANDS: usize = 4096;
/// A range's instances: some do not mirror, some do.
const PLAIN: u8 = 1;
const MIRRORED: u8 = 2;

/// The label of the pass's modules and pipelines.
const LABEL: &str = "cascades/casters";
/// `PipelineDone.status`.
const PIPELINE_READY: u32 = 0;
const PIPELINE_FAILED: u32 = 1;

/// One cascade pass row of the frame, or one pass row of the depth group the core cannot encode yet (a kind other
/// than `cascade`: `supported` false).
#[derive(Clone, Copy, Debug, Default)]
struct PassPlan {
    view: u16,
    which: u8,
    first_range: u32,
    ranges: u32,
    /// `Pass.group`: 0 for the proof's seams, `GROUP_DEPTH` for the group call.
    group: u8,
    /// The row's place among the group's rows, in row order: its bit in the masks block. 0 outside a group.
    bit: u32,
    /// `Pass.load_mask` bit 0 clear: the target is cleared before the row draws. Read for a group row only; a seam
    /// row clears by its `which`, as the proof does.
    clear: bool,
    /// `Pass.key_hash`: the row's `PassTime.pass_name` in the group (rule 12 of layout revision 7).
    key: u32,
    /// `Pass.target_slot` and `target_layer`: what a group row of another kind draws into (its chain's key).
    target: (u16, u16),
    /// Whether the core can encode the row: a cascade pass. Rows of kinds 3 to 6 are tasks C7a's and C17's.
    supported: bool,
    /// The group call's verdict for the row, decided before anything is encoded ([`Verdict`]).
    verdict: Verdict,
    /// The index in the plan list of the first row of the row's chain.
    chain: u32,
}

/// What the group call decided for a row.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Verdict {
    /// Not decided yet.
    #[default]
    Open,
    /// The host left the row's chain (`leave`): neither cleared nor drawn.
    Left,
    /// Its chain is ready: encoded, and `done`.
    Ready,
    /// Its chain is not ready: not encoded; the host draws it whole.
    NotReady,
}

/// Where a pipeline is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum KeyState {
    /// Asked for by the host or needed by a draw; not yet asked of the device.
    Wanted,
    Pending,
    Ready,
    Failed,
}

#[derive(Clone, Copy, Debug)]
struct Key {
    key: u32,
    state: KeyState,
    pipeline: PipelineId,
    /// The host's clock when the device was asked.
    asked: u64,
}

/// A view of one layer of an imported map.
#[derive(Clone, Copy, Debug)]
struct Layer {
    texture: TextureId,
    layer: u32,
    view: TextureViewId,
}

/// A cutout material's bind group, and what it was made of.
#[derive(Clone, Copy, Debug, Default)]
struct MaterialGroup {
    group: BindGroupId,
    view: TextureViewId,
    texture: TextureId,
    sampler: u8,
    /// What its row of the material buffer holds.
    values: [f32; 8],
    written: bool,
}

/// What the pass makes once a device: the layouts, the white texture and the samplers.
#[derive(Clone, Copy, Debug)]
struct Fixed {
    layouts: [BindGroupLayoutId; 3],
    white: TextureId,
    white_view: TextureViewId,
    samplers: [SamplerId; SAMPLERS],
}

/// What the pass keeps on the device besides pipelines, layer views and material groups.
#[derive(Clone, Copy, Debug)]
struct Gpu {
    layouts: [BindGroupLayoutId; 3],
    view_buffer: BufferId,
    view_rows: u32,
    view_group: BindGroupId,
    material_buffer: BufferId,
    material_rows: u32,
    world_buffer: BufferId,
    fade_buffer: BufferId,
    instance_rows: u32,
    draw_group: BindGroupId,
    white_view: TextureViewId,
    samplers: [SamplerId; SAMPLERS],
    /// Group 1 of a draw that tests no alpha: the white texture and the material buffer's null row.
    solid_group: BindGroupId,
}

/// One draw of a cascade pass, before anything of the device is named.
#[derive(Clone, Copy, Debug)]
struct Draw {
    key: u32,
    mesh_row: u32,
    mesh_handle: u32,
    layout: u16,
    index_format: u8,
    /// The material row whose alpha texture the draw tests; 0: none.
    material: u32,
    index_start: u32,
    index_count: u32,
    /// The first instance's place in the pass's instance buffers.
    first_instance: u32,
    instances: u32,
}

/// The columns the pass reads, for the rows the frame holds.
struct Tables<'a> {
    pass_kind: &'a [u8],
    pass_which: &'a [u8],
    pass_view: &'a [u16],
    pass_group: &'a [u8],
    pass_load: &'a [u8],
    pass_key: &'a [u32],
    pass_target_slot: &'a [u16],
    pass_target_layer: &'a [u16],
    view_layer: &'a [u8],
    view_flags: &'a [u16],
    view_slot: &'a [u16],
    view_projection: &'a [[f32; 16]],
    view_depth_bias: &'a [f32],
    view_normal_bias: &'a [f32],
    view_min_z: &'a [f32],
    view_max_z: &'a [f32],
    view_light: &'a [[f32; 4]],
    range_batch: &'a [u32],
    range_first: &'a [u32],
    range_count: &'a [u32],
    batch_flags: &'a [u16],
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
    material_cutoff: &'a [f32],
    material_texture: &'a [u32],
    material_uv: &'a [[f32; 4]],
    inst_world: &'a [[f32; 16]],
    inst_fade: &'a [f32],
}

/// The scene's accessors the columns are taken from.
struct Rows {
    passes: Pass,
    views: CascadeView,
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
    /// The tables as the frame's plan left them: `ranges` rows of table 10 and `instances` entries of the streams.
    /// `None` once the scene has reserved again (its tables may have moved), and on a skipped frame.
    fn of(frame: &FrameContext, ranges: u32, instances: u32) -> Option<Rows> {
        let scene = &frame.scene;
        if scene.rows(TABLE_PASS) == 0 {
            return None;
        }
        let passes = scene.passes();
        let views = scene.cascade_views();
        Some(Rows {
            pass_rows: (frame.settings.pass_count as usize).min(passes.capacity() as usize),
            view_rows: (frame.settings.cascade_count as usize).min(views.capacity() as usize),
            passes,
            views,
            ranges: scene.pass_ranges(ranges)?,
            batches: scene.batches(),
            meshes: scene.meshes(),
            submeshes: scene.submeshes(),
            materials: scene.materials(),
            instances: scene.instances(instances)?,
        })
    }

    fn tables(&self) -> Tables<'_> {
        let (p, v) = (self.pass_rows, self.view_rows);
        // SAFETY: the passes only read these columns, nothing writes a table between `plan` and the frame's last
        // seam (the host writes between `frame_begin` and `plan`), and no `&mut` of them is alive here.
        unsafe {
            Tables {
                pass_kind: &self.passes.column(Pass::kind)[..p],
                pass_which: &self.passes.column(Pass::which)[..p],
                pass_view: &self.passes.column(Pass::view)[..p],
                pass_group: &self.passes.column(Pass::group)[..p],
                pass_load: &self.passes.column(Pass::load_mask)[..p],
                pass_key: &self.passes.column(Pass::key_hash)[..p],
                pass_target_slot: &self.passes.column(Pass::target_slot)[..p],
                pass_target_layer: &self.passes.column(Pass::target_layer)[..p],
                view_layer: &self.views.column(CascadeView::layer)[..v],
                view_flags: &self.views.column(CascadeView::flags)[..v],
                view_slot: &self.views.column(CascadeView::texture_slot)[..v],
                view_projection: &self.views.column(CascadeView::view_projection)[..v],
                view_depth_bias: &self.views.column(CascadeView::depth_bias)[..v],
                view_normal_bias: &self.views.column(CascadeView::normal_bias)[..v],
                view_min_z: &self.views.column(CascadeView::min_z)[..v],
                view_max_z: &self.views.column(CascadeView::max_z)[..v],
                view_light: &self.views.column(CascadeView::light_dir)[..v],
                range_batch: self.ranges.column(PassRange::batch),
                range_first: self.ranges.column(PassRange::first),
                range_count: self.ranges.column(PassRange::count),
                batch_flags: self.batches.column(Batch::flags),
                batch_mesh: self.batches.column(Batch::mesh),
                batch_material: self.batches.column(Batch::material),
                batch_submesh_first: self.batches.column(Batch::submesh_first),
                batch_submesh_count: self.batches.column(Batch::submesh_count),
                batch_material_count: self.batches.column(Batch::material_count),
                mesh_layout: self.meshes.column(Mesh::vertex_layout),
                mesh_index_format: self.meshes.column(Mesh::index_format),
                submesh_start: self.submeshes.column(Submesh::index_start),
                submesh_count: self.submeshes.column(Submesh::index_count),
                submesh_slot: self.submeshes.column(Submesh::material_slot),
                material_surface: self.materials.column(Material::surface),
                material_flags: self.materials.column(Material::flags),
                material_cutoff: self.materials.column(Material::alpha_cutoff),
                material_texture: self.materials.column(Material::alpha_slot),
                material_uv: self.materials.column(Material::alpha_uv),
                inst_world: self.instances.column(Instance::inst_world),
                inst_fade: self.instances.column(Instance::inst_fade),
            }
        }
    }
}

/// Whether a matrix mirrors: the determinant of its three axes is negative.
#[inline]
fn mirrors(m: &[f32; 16]) -> bool {
    let det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5]);
    det < 0.0
}

/// Calls `each` for every draw of `plan`, in the order they are drawn: range by range, a range's submeshes in
/// their order, and of a range with both handednesses the instances that do not mirror first. Stops, and returns
/// false, when `each` does.
fn each_draw(
    t: &Tables<'_>,
    plan: &PassPlan,
    handed: &[u8],
    bases: (u32, u32),
    mut each: impl FnMut(&Draw) -> bool,
) -> bool {
    let (range_base, instance_base) = bases;
    let view_flags = t.view_flags.get(plan.view as usize).copied().unwrap_or(0);
    let mut of_view = 0;
    if view_flags & cascade_flags::DEPTH_CLAMP != 0 {
        of_view |= caster_key::CLAMP;
    }
    if view_flags & cascade_flags::FLIP_Y != 0 {
        of_view |= caster_key::FLIP_Y;
    }
    for range in plan.first_range..plan.first_range + plan.ranges {
        let at = range as usize;
        let (Some(&batch), Some(&first), Some(&count)) = (
            t.range_batch.get(at),
            t.range_first.get(at),
            t.range_count.get(at),
        ) else {
            continue;
        };
        let batch = batch as usize;
        if count == 0 || first < instance_base || batch >= t.batch_flags.len() {
            continue;
        }
        let mesh_handle = t.batch_mesh[batch];
        let mesh_row = index_of(mesh_handle) as usize;
        if mesh_row == 0 || mesh_row >= t.mesh_layout.len() {
            // a batch without a mesh draws nothing, here or anywhere
            continue;
        }
        let layout = t.mesh_layout[mesh_row];
        let mut of_mesh = of_view;
        if mesh_vertex_layout::has_normal(layout) {
            of_mesh |= caster_key::NORMAL;
        }
        if mesh_vertex_layout::has_uv(layout) {
            of_mesh |= caster_key::UV;
        }
        if t.batch_flags[batch] & batch_flags::FADE != 0 {
            of_mesh |= caster_key::FADE;
        }
        let known = mesh_vertex_layout::stride(layout).is_some();
        let kinds = handed
            .get((range - range_base) as usize)
            .copied()
            .unwrap_or(PLAIN | MIRRORED);
        let material_base = index_of(t.batch_material[batch]);
        let material_count = u32::from(t.batch_material_count[batch]).max(1);
        let submesh_first = t.batch_submesh_first[batch] as usize;
        for submesh in submesh_first..submesh_first + t.batch_submesh_count[batch] as usize {
            let (Some(&index_start), Some(&index_count), Some(&slot)) = (
                t.submesh_start.get(submesh),
                t.submesh_count.get(submesh),
                t.submesh_slot.get(submesh),
            ) else {
                continue;
            };
            if index_count == 0 {
                continue;
            }
            // No material row: a solid one that casts, as the casters stage has it.
            let mut material = 0usize;
            if material_base != 0 && u32::from(slot) < material_count {
                let row = (material_base + u32::from(slot)) as usize;
                if row < t.material_flags.len() {
                    material = row;
                }
            }
            let mut of_material = 0;
            let mut tested = 0u32;
            if material != 0 {
                let bits = t.material_flags[material];
                if bits & material_flags::CASTS == 0 {
                    continue;
                }
                let surface = t.material_surface[material];
                if surface != material_surface::OPAQUE && surface != material_surface::CUTOUT {
                    // a blended surface casts through its depth prepass, dithered by its alpha: the host's own
                    // shadow pass draws it (R48), and the host keeps the batch
                    continue;
                }
                if bits & material_flags::SHADOW_MOVES != 0 {
                    // its vertices move with the time in the host's own shadow-depth shader, which the core's
                    // caster shader is not: the host draws it (R48)
                    continue;
                }
                if bits & material_flags::DOUBLE_SIDED != 0 {
                    of_material |= caster_key::DOUBLE_SIDED;
                }
                if t.material_surface[material] == material_surface::CUTOUT
                    && t.material_texture[material] != 0
                    && of_mesh & caster_key::UV != 0
                {
                    of_material |= caster_key::CUTOUT;
                    tested = material as u32;
                }
            }
            let mut draw = Draw {
                key: NO_KEY,
                mesh_row: mesh_row as u32,
                mesh_handle,
                layout,
                index_format: t.mesh_index_format[mesh_row],
                material: tested,
                index_start,
                index_count,
                first_instance: first - instance_base,
                instances: count,
            };
            if !known {
                if !each(&draw) {
                    return false;
                }
                continue;
            }
            let key = of_mesh | of_material;
            if of_material & caster_key::DOUBLE_SIDED != 0 {
                // nothing is culled, so the winding does not matter
                draw.key = key;
                if !each(&draw) {
                    return false;
                }
                continue;
            }
            let split = if kinds == PLAIN | MIRRORED {
                caster_key::SPLIT
            } else {
                0
            };
            if kinds & PLAIN != 0 {
                draw.key = key | split;
                if !each(&draw) {
                    return false;
                }
            }
            if kinds & MIRRORED != 0 {
                draw.key = key | split | caster_key::MIRRORED;
                if !each(&draw) {
                    return false;
                }
            }
        }
    }
    true
}

/// The slice's bytes.
fn bytes_of<T: Copy>(values: &[T]) -> &[u8] {
    // SAFETY: the values are plain numbers (floats and arrays of floats), with no padding, read as bytes.
    unsafe { core::slice::from_raw_parts(values.as_ptr().cast(), core::mem::size_of_val(values)) }
}

/// The vertex buffer a key's pipeline reads: the stride of the mesh's layout, and the attributes the variant
/// declares (the position; the normal; the UV set only where it is tested).
fn vertex_attributes(key: u32) -> (u32, [VertexAttribute; 3], usize) {
    let normal = key & caster_key::NORMAL != 0;
    let uv = key & caster_key::UV != 0;
    let stride = 12 + if normal { 12 } else { 0 } + if uv { 8 } else { 0 };
    let position = VertexAttribute {
        location: 0,
        offset: 0,
        format: VertexFormat::Float32x3,
    };
    let mut attributes = [position; 3];
    let mut count = 1;
    if normal {
        attributes[count] = VertexAttribute {
            location: 1,
            offset: 12,
            format: VertexFormat::Float32x3,
        };
        count += 1;
    }
    if key & caster_key::CUTOUT != 0 {
        attributes[count] = VertexAttribute {
            location: 2,
            offset: if normal { 24 } else { 12 },
            format: VertexFormat::Float32x2,
        };
        count += 1;
    }
    (stride, attributes, count)
}

/// Which module a key's pipeline is made of: bit 0 `NORMAL`, 1 `CUTOUT`, 2 `CLAMP`, 3 `FADE`.
fn module_of(key: u32) -> usize {
    usize::from(key & caster_key::NORMAL != 0)
        | usize::from(key & caster_key::CUTOUT != 0) << 1
        | usize::from(key & caster_key::CLAMP != 0) << 2
        | usize::from(key & caster_key::FADE != 0) << 3
}

/// Whether `key` is one a draw can have.
fn key_is_valid(key: u32) -> bool {
    let cutout_without_uv = key & caster_key::CUTOUT != 0 && key & caster_key::UV == 0;
    let double = key & caster_key::DOUBLE_SIDED != 0;
    let handed = key & (caster_key::MIRRORED | caster_key::SPLIT) != 0;
    key & !KEY_BITS == 0 && !cutout_without_uv && !(double && handed)
}

/// The cascade pass's state.
#[derive(Debug, Default)]
pub(super) struct Cascades {
    /// What the last `reserve` asked the device buffers to hold.
    want_views: u32,
    want_materials: u32,
    want_instances: u32,

    /// Counts plans, never 0 after the first: what a seam's verdict is latched to.
    serial: u32,
    plans: Vec<PassPlan>,
    /// Each cascade range's handedness bits, from the first cascade range on.
    handed: Vec<u8>,
    /// The first cascade range's row of table 10 and the first cascade instance's entry of the streams.
    range_base: u32,
    instance_base: u32,
    instance_count: u32,
    /// How much of table 10 and of the streams the frame filled.
    ranges_total: u32,
    instances_total: u32,
    /// The frame's number, for the results.
    frame: u32,

    keys: Vec<Key>,
    /// Pipelines pending, done and failed: what `pipeline_stats` shows.
    stats: [u32; 3],

    epoch: u32,
    fixed: Option<Fixed>,
    gpu: Option<Gpu>,
    modules: [ShaderId; MODULES],
    /// The shader text's version the modules and pipelines were made of.
    shader_version: u32,
    layers: Vec<Layer>,
    materials: Vec<MaterialGroup>,
    /// The cascade views' uniform rows, as the buffer takes them.
    uniforms: Vec<u8>,
    commands: Vec<PassCommand>,

    /// The plan the verdict is of, and the verdict.
    decided: u32,
    ready: bool,
}

impl Cascades {
    /// Sizes the scratch lists; the device buffers follow at the next seam.
    pub fn reserve(&mut self, capacities: &Capacities) -> Status {
        self.want_views = capacities.cascades.max(1);
        self.want_materials = capacities.materials.max(1);
        self.want_instances = capacities.instances.max(1);
        let fits = (|| {
            let passes = capacities.passes as usize;
            self.plans
                .try_reserve(passes.saturating_sub(self.plans.len()))?;
            let ranges = capacities.ranges as usize;
            if self.handed.len() < ranges {
                self.handed.try_reserve(ranges - self.handed.len())?;
                self.handed.resize(ranges, PLAIN | MIRRORED);
            }
            // Every key there can be: the plan never grows the list.
            let keys = (KEY_BITS + 1) as usize;
            self.keys
                .try_reserve(keys.saturating_sub(self.keys.len()))?;
            let layers = self.want_views as usize;
            self.layers
                .try_reserve(layers.saturating_sub(self.layers.len()))?;
            let materials = self.want_materials as usize;
            if self.materials.len() < materials {
                self.materials
                    .try_reserve(materials - self.materials.len())?;
                self.materials.resize(materials, MaterialGroup::default());
            }
            let uniforms = (self.want_views * UNIFORM_STRIDE) as usize;
            if self.uniforms.len() < uniforms {
                self.uniforms.try_reserve(uniforms - self.uniforms.len())?;
                self.uniforms.resize(uniforms, 0);
            }
            self.commands
                .try_reserve(COMMANDS.saturating_sub(self.commands.len()))
        })();
        match fits {
            Ok(()) => Status::Ok,
            Err(_) => Status::MemoryRefused,
        }
    }

    /// Task B20: `texture` is no longer an import slot's (released by the host, or imported over). Every material
    /// group and layer view made of it is destroyed now, not at the material's next draw, so nothing the pass keeps
    /// holds the texture, and a slot that takes another texture is drawn with a group made of that one. Ids of a
    /// device the pass has not served are left alone: they are forgotten when it serves the new one.
    ///
    /// Calls the device only to destroy; allocates nothing. A frame whose verdict was given is decided again at its
    /// next seam when something it drew with went (the host releases between frames, so that is a safeguard).
    pub fn texture_released<D: Device>(&mut self, device: &mut D, texture: TextureId) {
        if texture.is_null() || device.epoch() != self.epoch {
            return;
        }
        let mut dropped = false;
        for held in &mut self.materials {
            if !held.group.is_null() && held.texture == texture {
                device.bind_group_destroy(held.group);
                device.texture_view_destroy(held.view);
                held.group = BindGroupId::NULL;
                held.view = TextureViewId::NULL;
                held.texture = TextureId::NULL;
                dropped = true;
            }
        }
        let mut at = 0;
        while at < self.layers.len() {
            if self.layers[at].texture == texture {
                device.texture_view_destroy(self.layers.swap_remove(at).view);
                dropped = true;
            } else {
                at += 1;
            }
        }
        if dropped {
            self.decided = 0;
        }
    }

    /// Asks for `key`'s pipeline, unless it is asked for already or is no key. Allocates only before the first
    /// `reserve`.
    pub fn want(&mut self, key: u32) {
        if !key_is_valid(key) || self.keys.iter().any(|held| held.key == key) {
            return;
        }
        if self.keys.len() < self.keys.capacity() || self.keys.try_reserve(1).is_ok() {
            self.keys.push(Key {
                key,
                state: KeyState::Wanted,
                pipeline: PipelineId::NULL,
                asked: 0,
            });
        }
    }

    pub fn stats(&self) -> &[u32; 3] {
        &self.stats
    }

    /// The frame's cascade passes, from what the casters stage published: each pass's ranges, each range's
    /// handedness, and the pipelines its draws need. No device is called and nothing is allocated.
    pub fn plan(&mut self, frame: &FrameContext) -> (u32, u32) {
        self.serial = self.serial.wrapping_add(1).max(1);
        self.plans.clear();
        self.ranges_total = frame.casters.ranges;
        self.instances_total = frame.casters.instances;
        self.frame = frame.settings.frame;
        self.range_base = 0;
        self.instance_base = 0;
        self.instance_count = 0;
        let Some(rows) = Rows::of(frame, self.ranges_total, self.instances_total) else {
            return (0, 0);
        };
        let t = rows.tables();
        let spans = frame.casters.spans();
        let (mut range_low, mut range_high) = (u32::MAX, 0u32);
        let (mut instance_low, mut instance_high) = (u32::MAX, 0u32);
        // The group's rows are numbered in row order, whatever their kind: a row's number is its bit in the masks block.
        let mut group_rows = 0u32;
        for pass in 0..t.pass_kind.len() {
            let group = t.pass_group[pass];
            let bit = group_rows;
            if group == GROUP_DEPTH {
                group_rows += 1;
            }
            let cascade = t.pass_kind[pass] == PASS_CASCADE;
            if (!cascade && group != GROUP_DEPTH) || self.plans.len() == self.plans.capacity() {
                continue;
            }
            // what the lists hold, whatever the span says
            let span = spans.get(pass).copied().unwrap_or_default();
            let first_range = span.first_range.min(self.ranges_total);
            let ranges = if cascade {
                span.ranges.min(self.ranges_total - first_range)
            } else {
                0
            };
            self.plans.push(PassPlan {
                view: t.pass_view[pass],
                which: t.pass_which[pass],
                first_range,
                ranges,
                group,
                bit: if group == GROUP_DEPTH { bit } else { 0 },
                clear: t.pass_load[pass] & LOAD_DEPTH == 0,
                key: t.pass_key[pass],
                target: (t.pass_target_slot[pass], t.pass_target_layer[pass]),
                supported: cascade,
                verdict: Verdict::Open,
                chain: 0,
            });
            if ranges != 0 {
                range_low = range_low.min(first_range);
                range_high = range_high.max(first_range + ranges);
                let first = span.first_instance.min(self.instances_total);
                instance_low = instance_low.min(first);
                instance_high =
                    instance_high.max(first + span.instances.min(self.instances_total - first));
            }
        }
        if range_low < range_high {
            self.range_base = range_low;
            self.instance_base = instance_low;
            self.instance_count = instance_high.saturating_sub(instance_low);
            // A range's handedness, once, for every submesh it is drawn for.
            for range in range_low..range_high {
                let at = range as usize;
                let first = (t.range_first[at] as usize).min(t.inst_world.len());
                let count = (t.range_count[at] as usize).min(t.inst_world.len() - first);
                let mut kinds = 0u8;
                for world in &t.inst_world[first..first + count] {
                    kinds |= if mirrors(world) { MIRRORED } else { PLAIN };
                }
                if let Some(slot) = self.handed.get_mut((range - range_low) as usize) {
                    *slot = kinds;
                }
            }
        }
        let (mut draws, mut triangles) = (0u32, 0u32);
        let bases = (self.range_base, self.instance_base);
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            let Cascades { handed, keys, .. } = self;
            each_draw(&t, &plan, handed, bases, |draw| {
                draws += 1;
                triangles =
                    triangles.saturating_add((draw.index_count / 3).saturating_mul(draw.instances));
                if key_is_valid(draw.key)
                    && !keys.iter().any(|held| held.key == draw.key)
                    && keys.len() < keys.capacity()
                {
                    keys.push(Key {
                        key: draw.key,
                        state: KeyState::Wanted,
                        pipeline: PipelineId::NULL,
                        asked: 0,
                    });
                }
                true
            });
        }
        (draws, triangles)
    }

    /// Forgets everything that is a device's: called when the device is another one.
    fn forget(&mut self) {
        self.gpu = None;
        self.fixed = None;
        self.modules = [ShaderId::NULL; MODULES];
        self.layers.clear();
        for material in &mut self.materials {
            *material = MaterialGroup::default();
        }
        for key in &mut self.keys {
            key.state = KeyState::Wanted;
            key.pipeline = PipelineId::NULL;
        }
        self.decided = 0;
    }

    /// Moves the pipelines along: asks the device for the wanted ones, reads what became of the pending ones, and
    /// counts. `frame`'s rings take a record for each pipeline that finished.
    pub fn service<D: Device>(
        &mut self,
        frame: &mut FrameContext,
        geometry: &mut Geometry,
        source: &shader::Source,
        device: &mut D,
    ) -> DeviceResult<()> {
        if device.epoch() != self.epoch {
            self.forget();
            self.epoch = device.epoch();
        }
        geometry.attach(device.epoch());
        geometry.answers(device, &mut frame.results);
        if source.version() != self.shader_version {
            // another text: every module and pipeline of the one before goes
            for module in &mut self.modules {
                if !module.is_null() {
                    device.shader_destroy(core::mem::take(module));
                }
            }
            for key in &mut self.keys {
                if !key.pipeline.is_null() {
                    device.render_pipeline_destroy(core::mem::take(&mut key.pipeline));
                }
                key.state = KeyState::Wanted;
            }
            self.shader_version = source.version();
            self.decided = 0;
        }
        if self.keys.iter().any(|key| key.state == KeyState::Wanted) {
            self.ensure_gpu(device)?;
        }
        let now = frame.now_micros();
        for at in 0..self.keys.len() {
            let held = self.keys[at];
            match held.state {
                KeyState::Wanted => {
                    let made = self.request(held.key, source, device);
                    let key = &mut self.keys[at];
                    key.asked = now;
                    match made {
                        Ok(pipeline) => {
                            key.pipeline = pipeline;
                            key.state = KeyState::Pending;
                        }
                        Err(DeviceError::Lost) => return Err(DeviceError::Lost),
                        Err(_) => {
                            key.state = KeyState::Failed;
                            Self::failed(frame, held.key, 0, device.refusal());
                        }
                    }
                }
                KeyState::Pending => match device.render_pipeline_state(held.pipeline) {
                    PipelineState::Pending => {}
                    PipelineState::Ready => {
                        self.keys[at].state = KeyState::Ready;
                        let micros = u32::try_from(now.saturating_sub(held.asked));
                        frame.results.push(&PipelineDone {
                            key_hash: held.key,
                            status: PIPELINE_READY,
                            micros: micros.unwrap_or(u32::MAX),
                        });
                    }
                    PipelineState::Failed => {
                        self.keys[at].state = KeyState::Failed;
                        let micros = u32::try_from(now.saturating_sub(held.asked));
                        let why = device.pipeline_error(held.pipeline);
                        Self::failed(frame, held.key, micros.unwrap_or(u32::MAX), why);
                    }
                },
                KeyState::Ready | KeyState::Failed => {}
            }
        }
        let count = |state: KeyState| self.keys.iter().filter(|key| key.state == state).count();
        self.stats = [
            (count(KeyState::Wanted) + count(KeyState::Pending)) as u32,
            count(KeyState::Ready) as u32,
            count(KeyState::Failed) as u32,
        ];
        Ok(())
    }

    /// A pipeline that will not be: a record in each ring, once.
    /// `why`: what the device said of it.
    fn failed(frame: &mut FrameContext, key: u32, micros: u32, why: Option<&str>) {
        frame.results.push(&PipelineDone {
            key_hash: key,
            status: PIPELINE_FAILED,
            micros,
        });
        let why = why.unwrap_or("the device gave no reason");
        frame.results.push_refused(
            LABEL,
            key,
            format_args!("the pipeline {LABEL} was not made: {why}"),
        );
    }

    /// Asks the device for `key`'s pipeline, making its module first.
    fn request<D: Device>(
        &mut self,
        key: u32,
        source: &shader::Source,
        device: &mut D,
    ) -> DeviceResult<PipelineId> {
        let gpu = self.gpu.ok_or(DeviceError::BadHandle)?;
        let slot = module_of(key);
        let fragment = key & (caster_key::CLAMP | caster_key::CUTOUT | caster_key::FADE) != 0;
        if self.modules[slot].is_null() {
            let mut defined = [""; 5];
            let mut count = 0;
            for (bit, name) in [
                (caster_key::NORMAL, "NORMAL"),
                (caster_key::CUTOUT, "CUTOUT"),
                (caster_key::CLAMP, "CLAMP"),
                (caster_key::FADE, "FADE"),
            ] {
                if key & bit != 0 {
                    defined[count] = name;
                    count += 1;
                }
            }
            if fragment {
                defined[count] = "FRAGMENT";
                count += 1;
            }
            let text = shader::resolve(source.text(), &defined[..count])
                .ok_or(DeviceError::OutOfMemory)?;
            self.modules[slot] = device.shader_create(&ShaderDesc {
                label: "cascades/casters",
                wgsl: &text,
            })?;
        }
        let (stride, attributes, count) = vertex_attributes(key);
        let mirrored = key & caster_key::MIRRORED != 0;
        let flipped = key & caster_key::FLIP_Y != 0;
        device.render_pipeline_request(&RenderPipelineDesc {
            label: "cascades/casters",
            shader: self.modules[slot],
            vertex_entry: match (key & caster_key::SPLIT != 0, mirrored) {
                (false, _) => "vertex_all",
                (true, false) => "vertex_plain",
                (true, true) => "vertex_mirrored",
            },
            fragment_entry: fragment.then_some("fragment"),
            layouts: &gpu.layouts,
            vertex_buffers: &[VertexBufferLayout {
                stride,
                step: VertexStep::Vertex,
                attributes: &attributes[..count],
            }],
            topology: Topology::TriangleList,
            cull: if key & caster_key::DOUBLE_SIDED != 0 {
                CullMode::None
            } else {
                CullMode::Back
            },
            // The engine's meshes wind clockwise seen from the front, drawn into a target that is upside down
            // (Babylon's render targets on WebGPU): flipping y turns the winding, and so does a mirroring matrix.
            front_face: if flipped != mirrored {
                FrontFace::Cw
            } else {
                FrontFace::Ccw
            },
            depth: Some(DepthState {
                format: TextureFormat::Depth32Float,
                write: true,
                compare: CompareFunction::LessEqual,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &[],
            samples: 1,
        })
    }

    /// Makes what the pass keeps on the device, and makes a buffer again (with the groups that name it) when the
    /// capacities have outgrown it.
    fn ensure_gpu<D: Device>(&mut self, device: &mut D) -> DeviceResult<()> {
        if let Some(gpu) = self.gpu {
            if gpu.view_rows >= self.want_views
                && gpu.material_rows >= self.want_materials
                && gpu.instance_rows >= self.want_instances
            {
                return Ok(());
            }
            // Outgrown: the buffers and every group go; the layouts, the white texture and the samplers stay.
            for group in [gpu.view_group, gpu.draw_group, gpu.solid_group] {
                device.bind_group_destroy(group);
            }
            for buffer in [
                gpu.view_buffer,
                gpu.material_buffer,
                gpu.world_buffer,
                gpu.fade_buffer,
            ] {
                device.buffer_destroy(buffer);
            }
            for material in &mut self.materials {
                if !material.group.is_null() {
                    device.bind_group_destroy(material.group);
                    device.texture_view_destroy(material.view);
                }
                *material = MaterialGroup::default();
            }
            self.gpu = None;
        }
        let fixed = match self.fixed {
            Some(fixed) => fixed,
            None => {
                let mut fixed = Fixed {
                    layouts: [BindGroupLayoutId::NULL; 3],
                    white: TextureId::NULL,
                    white_view: TextureViewId::NULL,
                    samplers: [SamplerId::NULL; SAMPLERS],
                };
                if let Err(error) = Self::make_fixed(device, &mut fixed) {
                    // nothing half made is kept, so the next try starts from nothing
                    for sampler in fixed.samplers {
                        device.sampler_destroy(sampler);
                    }
                    device.texture_view_destroy(fixed.white_view);
                    device.texture_destroy(fixed.white);
                    for layout in fixed.layouts {
                        device.bind_group_layout_destroy(layout);
                    }
                    return Err(error);
                }
                self.fixed = Some(fixed);
                fixed
            }
        };
        self.gpu = Some(self.make_buffers(device, &fixed)?);
        Ok(())
    }

    /// The layouts, the white texture and the samplers, each into `fixed` as it is made.
    fn make_fixed<D: Device>(device: &mut D, fixed: &mut Fixed) -> DeviceResult<()> {
        let uniform = |dynamic_offset, min_size| BindingType::UniformBuffer {
            dynamic_offset,
            min_size,
        };
        let storage = |min_size| BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size,
        };
        let both = shader_stage::VERTEX | shader_stage::FRAGMENT;
        fixed.layouts[0] = device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "cascades/view",
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: both,
                ty: uniform(true, core::mem::size_of::<gpu::CascadeUniforms>() as u64),
            }],
        })?;
        fixed.layouts[1] = device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "cascades/material",
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: both,
                    ty: uniform(false, core::mem::size_of::<gpu::CasterMaterial>() as u64),
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: shader_stage::FRAGMENT,
                    ty: BindingType::Texture {
                        sample: TextureSampleType::Float { filterable: true },
                        dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                },
                BindGroupLayoutEntry {
                    binding: 2,
                    visibility: shader_stage::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBinding::Filtering),
                },
            ],
        })?;
        fixed.layouts[2] = device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "cascades/draw",
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: shader_stage::VERTEX,
                    ty: storage(u64::from(gpu::INSTANCE_WORLD_BYTES)),
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: shader_stage::VERTEX,
                    ty: storage(u64::from(gpu::INSTANCE_FADE_BYTES)),
                },
            ],
        })?;
        fixed.white = device.texture_create(&TextureDesc {
            label: "cascades/material/white",
            width: 1,
            height: 1,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
        })?;
        device.texture_write(
            fixed.white,
            &TextureWrite {
                mip: 0,
                origin: [0; 3],
                size: [1, 1, 1],
                bytes_per_row: 4,
                rows_per_image: 1,
            },
            &[255; 4],
        )?;
        fixed.white_view = device.texture_view_create(fixed.white, &Self::alpha_view())?;
        for (bits, sampler) in fixed.samplers.iter_mut().enumerate() {
            let address = |clamp: bool| {
                if clamp {
                    AddressMode::ClampToEdge
                } else {
                    AddressMode::Repeat
                }
            };
            let nearest = bits & 4 != 0;
            let filter = if nearest {
                FilterMode::Nearest
            } else {
                FilterMode::Linear
            };
            *sampler = device.sampler_create(&SamplerDesc {
                label: "cascades/material/alpha",
                address: [
                    address(bits & 1 != 0),
                    address(bits & 2 != 0),
                    AddressMode::Repeat,
                ],
                mag: filter,
                min: filter,
                mip: filter,
                compare: None,
                lod_min: 0.0,
                lod_max: if nearest { 0.0 } else { 32.0 },
                anisotropy: 1,
            })?;
        }
        Ok(())
    }

    /// A view of all of a 2D alpha texture.
    fn alpha_view() -> TextureViewDesc<'static> {
        TextureViewDesc {
            label: "cascades/material/alpha",
            dimension: TextureViewDimension::D2,
            aspect: TextureAspect::All,
            base_mip: 0,
            mip_count: 0,
            base_layer: 0,
            layer_count: 1,
        }
    }

    /// The buffers at the sizes wanted (a row each at the least: before the first `frame_begin` nothing is wanted,
    /// and a pipeline asked for ahead still needs its layouts), and the three groups that do not depend on a
    /// material. What a failure leaves half made is destroyed.
    fn make_buffers<D: Device>(&mut self, device: &mut D, fixed: &Fixed) -> DeviceResult<Gpu> {
        let mut gpu = Gpu {
            layouts: fixed.layouts,
            view_buffer: BufferId::NULL,
            view_rows: self.want_views.max(1),
            view_group: BindGroupId::NULL,
            material_buffer: BufferId::NULL,
            material_rows: self.want_materials.max(1),
            world_buffer: BufferId::NULL,
            fade_buffer: BufferId::NULL,
            instance_rows: self.want_instances.max(1),
            draw_group: BindGroupId::NULL,
            white_view: fixed.white_view,
            samplers: fixed.samplers,
            solid_group: BindGroupId::NULL,
        };
        if let Err(error) = Self::fill_buffers(device, &mut gpu) {
            for group in [gpu.view_group, gpu.draw_group, gpu.solid_group] {
                device.bind_group_destroy(group);
            }
            for buffer in [
                gpu.view_buffer,
                gpu.material_buffer,
                gpu.world_buffer,
                gpu.fade_buffer,
            ] {
                device.buffer_destroy(buffer);
            }
            return Err(error);
        }
        Ok(gpu)
    }

    /// `make_buffers`' work, each id into `gpu` as it is made.
    fn fill_buffers<D: Device>(device: &mut D, gpu: &mut Gpu) -> DeviceResult<()> {
        let mut buffer = |label, size: u64, usage| {
            device.buffer_create(&BufferDesc {
                label,
                size,
                usage: usage | buffer_usage::COPY_DST,
            })
        };
        let stride = u64::from(UNIFORM_STRIDE);
        let instances = u64::from(gpu.instance_rows);
        gpu.view_buffer = buffer(
            "cascades/view",
            u64::from(gpu.view_rows) * stride,
            buffer_usage::UNIFORM,
        )?;
        gpu.material_buffer = buffer(
            "cascades/material",
            u64::from(gpu.material_rows) * stride,
            buffer_usage::UNIFORM,
        )?;
        gpu.world_buffer = buffer(
            "cascades/draw/world",
            instances * u64::from(gpu::INSTANCE_WORLD_BYTES),
            buffer_usage::STORAGE,
        )?;
        gpu.fade_buffer = buffer(
            "cascades/draw/fade",
            instances * u64::from(gpu::INSTANCE_FADE_BYTES),
            buffer_usage::STORAGE,
        )?;
        let whole = |buffer| BindingResource::Buffer {
            buffer,
            offset: 0,
            size: 0,
        };
        gpu.view_group = device.bind_group_create(&BindGroupDesc {
            label: "cascades/view",
            layout: gpu.layouts[0],
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: gpu.view_buffer,
                    offset: 0,
                    size: core::mem::size_of::<gpu::CascadeUniforms>() as u64,
                },
            }],
        })?;
        gpu.draw_group = device.bind_group_create(&BindGroupDesc {
            label: "cascades/draw",
            layout: gpu.layouts[2],
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: whole(gpu.world_buffer),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: whole(gpu.fade_buffer),
                },
            ],
        })?;
        gpu.solid_group = device.bind_group_create(&BindGroupDesc {
            label: "cascades/material/solid",
            layout: gpu.layouts[1],
            entries: &Self::material_entries(
                gpu.material_buffer,
                0,
                gpu.white_view,
                gpu.samplers[0],
            ),
        })?;
        Ok(())
    }

    fn material_entries(
        buffer: BufferId,
        row: u32,
        view: TextureViewId,
        sampler: SamplerId,
    ) -> [BindGroupEntry; 3] {
        [
            BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer,
                    offset: u64::from(row) * u64::from(UNIFORM_STRIDE),
                    size: core::mem::size_of::<gpu::CasterMaterial>() as u64,
                },
            },
            BindGroupEntry {
                binding: 1,
                resource: BindingResource::TextureView(view),
            },
            BindGroupEntry {
                binding: 2,
                resource: BindingResource::Sampler(sampler),
            },
        ]
    }

    /// The view of `layer` of the map `slot` holds, made again when the slot holds another texture. `None`: the
    /// slot holds none.
    fn layer_view<D: Device>(
        &mut self,
        device: &mut D,
        slot: u32,
        layer: u32,
    ) -> DeviceResult<Option<TextureViewId>> {
        let Some(texture) = device.texture_imported(slot) else {
            return Ok(None);
        };
        if let Some(held) = self
            .layers
            .iter()
            .find(|held| held.texture == texture && held.layer == layer)
        {
            return Ok(Some(held.view));
        }
        // What is held of a texture no slot of the frame names any more is found dead by the device; drop the
        // views of this layer made of the texture before.
        let mut at = 0;
        while at < self.layers.len() {
            if self.layers[at].layer == layer && self.layers[at].texture != texture {
                device.texture_view_destroy(self.layers[at].view);
                self.layers.swap_remove(at);
            } else {
                at += 1;
            }
        }
        if self.layers.len() == self.layers.capacity() {
            // more layers than cascade rows: the oldest goes
            device.texture_view_destroy(self.layers.remove(0).view);
        }
        let view = device
            .texture_view_create(texture, &TextureViewDesc::layer("cascades/layer", layer))?;
        self.layers.push(Layer {
            texture,
            layer,
            view,
        });
        Ok(Some(view))
    }

    /// The bind group of cutout material `row`, made again when its alpha texture's slot holds another texture or
    /// its sampler bits changed. `None`: the slot holds no texture.
    fn material_group<D: Device>(
        &mut self,
        device: &mut D,
        t: &Tables<'_>,
        row: u32,
    ) -> DeviceResult<Option<BindGroupId>> {
        let gpu = self.gpu.ok_or(DeviceError::BadHandle)?;
        let at = row as usize;
        if at >= self.materials.len() || row >= gpu.material_rows {
            return Ok(None);
        }
        // Revision 6: the row names the import slot itself.
        let Some(texture) = device.texture_imported(t.material_texture[at]) else {
            return Ok(None);
        };
        let bits = t.material_flags[at];
        let sampler = u8::from(bits & material_flags::ALPHA_CLAMP_U != 0)
            | u8::from(bits & material_flags::ALPHA_CLAMP_V != 0) << 1
            | u8::from(bits & material_flags::ALPHA_NEAREST != 0) << 2;
        let uv = t.material_uv[at];
        let values = [
            t.material_cutoff[at],
            0.0,
            0.0,
            0.0,
            uv[0],
            uv[1],
            uv[2],
            uv[3],
        ];
        let held = &mut self.materials[at];
        if !held.written || held.values != values {
            device.buffer_write(
                gpu.material_buffer,
                u64::from(row) * u64::from(UNIFORM_STRIDE),
                bytes_of(&values),
            )?;
            held.values = values;
            held.written = true;
        }
        if !held.group.is_null() && held.texture == texture && held.sampler == sampler {
            return Ok(Some(held.group));
        }
        if !held.group.is_null() {
            device.bind_group_destroy(held.group);
            device.texture_view_destroy(held.view);
            held.group = BindGroupId::NULL;
        }
        let view = device.texture_view_create(texture, &Self::alpha_view())?;
        let group = match device.bind_group_create(&BindGroupDesc {
            label: "cascades/material",
            layout: gpu.layouts[1],
            entries: &Self::material_entries(
                gpu.material_buffer,
                row,
                view,
                gpu.samplers[sampler as usize],
            ),
        }) {
            Ok(group) => group,
            Err(error) => {
                device.texture_view_destroy(view);
                return Err(error);
            }
        };
        held.group = group;
        held.view = view;
        held.texture = texture;
        held.sampler = sampler;
        Ok(Some(group))
    }

    /// Whether everything every cascade pass of the proof's seams (the rows in no group) draws with is there; when
    /// it is, the frame's uniforms and instances are on the device.
    fn decide<D: Device>(
        &mut self,
        t: &Tables<'_>,
        geometry: &Geometry,
        device: &mut D,
    ) -> DeviceResult<bool> {
        if !self.plans.iter().any(|plan| plan.group == 0) {
            return Ok(true);
        }
        self.ensure_gpu(device)?;
        let gpu = self.gpu.ok_or(DeviceError::BadHandle)?;
        if self.instance_count > gpu.instance_rows {
            return Ok(false);
        }
        let mut highest = 0usize;
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            if plan.group != 0 {
                continue;
            }
            if !self.plan_ready(t, geometry, device, &gpu, &plan)? {
                return Ok(false);
            }
            highest = highest.max(plan.view as usize);
        }
        self.upload(t, device, &gpu, highest)
    }

    /// Whether everything one cascade pass draws with is there: its view, its layer's view, each draw's pipeline and
    /// mesh, each cutout material's group. Writes the view's uniforms into the scratch row ([`Self::upload`] sends
    /// them). Makes on the device only what the pass keeps (a layer's view, a material's group): nothing is encoded.
    fn plan_ready<D: Device>(
        &mut self,
        t: &Tables<'_>,
        geometry: &Geometry,
        device: &mut D,
        gpu: &Gpu,
        plan: &PassPlan,
    ) -> DeviceResult<bool> {
        let bases = (self.range_base, self.instance_base);
        let plan = *plan;
        {
            let view = plan.view as usize;
            if view >= t.view_flags.len()
                || view as u32 >= gpu.view_rows
                || t.view_flags[view] & cascade_flags::REVERSE_Z != 0
            {
                return Ok(false);
            }
            let slot = u32::from(t.view_slot[view]);
            if self
                .layer_view(device, slot, u32::from(t.view_layer[view]))?
                .is_none()
            {
                return Ok(false);
            }
            let light = t.view_light[view];
            let flip = if t.view_flags[view] & cascade_flags::FLIP_Y != 0 {
                -1.0
            } else {
                1.0
            };
            let uniforms = gpu::CascadeUniforms {
                view_projection: t.view_projection[view],
                light: [light[0], light[1], light[2], flip],
                bias: [
                    t.view_depth_bias[view],
                    t.view_normal_bias[view],
                    t.view_min_z[view],
                    t.view_min_z[view] + t.view_max_z[view],
                ],
            };
            let from = view * UNIFORM_STRIDE as usize;
            let bytes = bytes_of(core::slice::from_ref(&uniforms));
            self.uniforms[from..from + bytes.len()].copy_from_slice(bytes);

            // Each draw: its pipeline, its mesh, its alpha texture.
            let mut failure: DeviceResult<()> = Ok(());
            let mut cutout = 0u32;
            let whole = {
                let Cascades { handed, keys, .. } = &*self;
                each_draw(t, &plan, handed, bases, |draw| {
                    let ready = keys
                        .iter()
                        .any(|held| held.key == draw.key && held.state == KeyState::Ready);
                    let Some(mesh) = geometry.get(draw.mesh_row, draw.mesh_handle) else {
                        return false;
                    };
                    let index_bytes = if draw.index_format == mesh_index_format::U32 {
                        4
                    } else {
                        2
                    };
                    let end =
                        (u64::from(draw.index_start) + u64::from(draw.index_count)) * index_bytes;
                    if !ready || mesh.layout != draw.layout || end > u64::from(mesh.index_bytes) {
                        return false;
                    }
                    if draw.material != 0 && draw.material != cutout {
                        // checked below, where the device can be called
                        cutout = draw.material;
                    }
                    true
                })
            };
            if !whole {
                return Ok(false);
            }
            // The cutout materials' groups (a second walk: the first could not call the device while it read
            // the keys).
            if cutout != 0 {
                let mut last = 0u32;
                let mut missing = false;
                let plan_handed = core::mem::take(&mut self.handed);
                each_draw(t, &plan, &plan_handed, bases, |draw| {
                    if draw.material == 0 || draw.material == last {
                        return true;
                    }
                    last = draw.material;
                    match self.material_group(device, t, draw.material) {
                        Ok(Some(_)) => true,
                        Ok(None) => {
                            missing = true;
                            false
                        }
                        Err(error) => {
                            failure = Err(error);
                            false
                        }
                    }
                });
                self.handed = plan_handed;
                failure?;
                if missing {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    /// Ready: this frame's numbers go to the device, the view uniforms of rows 0 to `highest` and the frame's cascade
    /// instances, once for the frame's seams (or its group). False when the streams no longer hold the instances.
    fn upload<D: Device>(
        &mut self,
        t: &Tables<'_>,
        device: &mut D,
        gpu: &Gpu,
        highest: usize,
    ) -> DeviceResult<bool> {
        let rows = (highest + 1) * UNIFORM_STRIDE as usize;
        device.buffer_write(gpu.view_buffer, 0, &self.uniforms[..rows])?;
        if self.instance_count != 0 {
            let first = self.instance_base as usize;
            let end = first + self.instance_count as usize;
            if end > t.inst_world.len() {
                return Ok(false);
            }
            device.buffer_write(gpu.world_buffer, 0, bytes_of(&t.inst_world[first..end]))?;
            device.buffer_write(gpu.fade_buffer, 0, bytes_of(&t.inst_fade[first..end]))?;
        }
        Ok(true)
    }

    /// Draws the passes of `which_seam` into their layers, but those of a layer in `leave` (ruling R59: the host
    /// draws that layer whole, its clear included, so the core neither clears nor draws it).
    fn draw<D: Device>(
        &mut self,
        t: &Tables<'_>,
        geometry: &Geometry,
        device: &mut D,
        before: bool,
        leave: u32,
    ) -> DeviceResult<()> {
        let gpu = self.gpu.ok_or(DeviceError::BadHandle)?;
        let mut encoder = None;
        let mut result = Ok(());
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            if plan.group != 0 || (plan.which == pass_which::MOVING) == before {
                // a group's row is the group call's
                continue;
            }
            if !before && plan.ranges == 0 {
                // nothing to draw over what the layer holds
                continue;
            }
            let layer = u32::from(t.view_layer[plan.view as usize]);
            if layer < u32::BITS && leave & (1 << layer) != 0 {
                continue;
            }
            let encoder = match encoder {
                Some(encoder) => encoder,
                None => match device.encoder_begin("cascades") {
                    Ok(begun) => *encoder.insert(begun),
                    Err(error) => {
                        result = Err(error);
                        break;
                    }
                },
            };
            result = self.draw_plan(t, geometry, device, &gpu, encoder, &plan, before);
            if result.is_err() {
                break;
            }
        }
        // The encoder is closed whatever happened, so the device holds none of this seam's.
        if let Some(encoder) = encoder {
            let submitted = device.submit(encoder);
            result = result.and(submitted);
        }
        result
    }

    /// Records one cascade pass into `encoder`: its layer cleared to the far depth first (`clear`) or loaded, then
    /// its draws, in as many device passes as its commands take (the later ones load what the first drew).
    #[allow(clippy::too_many_arguments)]
    fn draw_plan<D: Device>(
        &mut self,
        t: &Tables<'_>,
        geometry: &Geometry,
        device: &mut D,
        gpu: &Gpu,
        encoder: EncoderId,
        plan: &PassPlan,
        clear: bool,
    ) -> DeviceResult<()> {
        let gpu = *gpu;
        let plan = *plan;
        let bases = (self.range_base, self.instance_base);
        let mut result = Ok(());
        {
            let view = plan.view as usize;
            let layer = u32::from(t.view_layer[view]);
            let slot = u32::from(t.view_slot[view]);
            let Some(target) = self.layer_view(device, slot, layer)? else {
                return Err(DeviceError::BadHandle);
            };
            let offsets = [view as u32 * UNIFORM_STRIDE];
            let mut load = if clear {
                DepthLoad::Clear(1.0)
            } else {
                DepthLoad::Load
            };
            let Cascades {
                handed,
                keys,
                materials,
                commands,
                ..
            } = self;
            let begin = |commands: &mut Vec<PassCommand>| {
                commands.clear();
                commands.push(PassCommand::SetBindGroup {
                    index: 0,
                    group: gpu.view_group,
                    offset_first: 0,
                    offset_count: 1,
                });
                commands.push(PassCommand::SetBindGroup {
                    index: 2,
                    group: gpu.draw_group,
                    offset_first: 0,
                    offset_count: 0,
                });
            };
            begin(commands);
            // What the device pass has set: a draw sets only what differs.
            let mut set = (PipelineId::NULL, BindGroupId::NULL, BufferId::NULL);
            each_draw(t, &plan, handed, bases, |draw| {
                if commands.len() + 5 > commands.capacity() {
                    // full: this much is one device pass, and the rest loads what it drew
                    result = device.render_pass(
                        encoder,
                        &RenderPassDesc {
                            label: "cascades/casters",
                            color: &[],
                            depth: Some(DepthAttachment {
                                view: target,
                                load,
                                store: true,
                            }),
                            timestamp: None,
                        },
                        commands,
                        &offsets,
                    );
                    if result.is_err() {
                        return false;
                    }
                    load = DepthLoad::Load;
                    begin(commands);
                    set = (PipelineId::NULL, BindGroupId::NULL, BufferId::NULL);
                }
                let pipeline = keys
                    .iter()
                    .find(|held| held.key == draw.key)
                    .map_or(PipelineId::NULL, |held| held.pipeline);
                let Some(mesh) = geometry.get(draw.mesh_row, draw.mesh_handle) else {
                    result = Err(DeviceError::BadHandle);
                    return false;
                };
                let group = match materials.get(draw.material as usize) {
                    Some(held) if draw.material != 0 => held.group,
                    _ => gpu.solid_group,
                };
                if set.0 != pipeline {
                    commands.push(PassCommand::SetPipeline(pipeline));
                    set.0 = pipeline;
                }
                if set.1 != group {
                    commands.push(PassCommand::SetBindGroup {
                        index: 1,
                        group,
                        offset_first: 0,
                        offset_count: 0,
                    });
                    set.1 = group;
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
                        format: if draw.index_format == mesh_index_format::U32 {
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
                true
            });
            if result.is_ok() {
                result = device.render_pass(
                    encoder,
                    &RenderPassDesc {
                        label: "cascades/casters",
                        color: &[],
                        depth: Some(DepthAttachment {
                            view: target,
                            load,
                            store: true,
                        }),
                        timestamp: None,
                    },
                    commands,
                    &offsets,
                );
            }
        }
        result
    }

    /// One seam of the frame (`which`: `render_abi`'s `seam`). The pipelines have been moved along already
    /// ([`Self::service`]). The passes of the layers in `leave` (ruling R59) are left to the host.
    pub fn seam<D: Device>(
        &mut self,
        frame: &mut FrameContext,
        geometry: &Geometry,
        device: &mut D,
        which: u32,
        leave: u32,
    ) -> Status {
        if which != seam::CASCADES_BEFORE && which != seam::CASCADES_AFTER {
            return Status::BadArgument;
        }
        if !self.plans.iter().any(|plan| plan.group == 0) {
            // a frame without a cascade pass of the seams (none, or only the group's): nothing is asked of them
            return Status::Ok;
        }
        let started = frame.now_micros();
        let Some(rows) = Rows::of(frame, self.ranges_total, self.instances_total) else {
            // the scene's tables moved after the plan: nothing of it can be read
            self.decided = self.serial;
            self.ready = false;
            return Status::NotReady;
        };
        let t = rows.tables();
        if self.decided != self.serial {
            self.decided = self.serial;
            self.ready = false;
            match self.decide(&t, geometry, device) {
                Ok(ready) => self.ready = ready,
                Err(_) => return Status::Device,
            }
        }
        if !self.ready {
            return Status::NotReady;
        }
        let before = which == seam::CASCADES_BEFORE;
        if self.draw(&t, geometry, device, before, leave).is_err() {
            return Status::Device;
        }
        let micros = frame.now_micros().saturating_sub(started);
        frame.results.push(&PassTime {
            pass_name: if before {
                PASS_NAME_BEFORE
            } else {
                PASS_NAME_AFTER
            },
            micros: u32::try_from(micros).unwrap_or(u32::MAX),
            frame: self.frame,
        });
        Status::Ok
    }

    /// The depth group's call (`execute_group(GROUP_DEPTH)`; layout revision 7, rulings R59 to R63): every pass row
    /// of the group but those the host left, in row order, into one command buffer, submitted before this returns.
    /// The pipelines have been moved along already ([`Self::service`]).
    ///
    /// `leave` and `done` are the masks block's halves: bit `i` is the group's `i`-th row. A row's **chain** is the
    /// rows that draw into the same target (a cached layer's restore, stills, save and movers); every other row is
    /// a chain of one. A leave bit on any row leaves its whole chain. Each chain is then ready or not as a whole,
    /// decided before anything is encoded (R62): a chain with a row the core can't encode (kinds 3 to 6 until tasks
    /// C7a and C17), or whose pipelines, meshes, layer views or material groups are not there yet, is not encoded,
    /// and the host draws it whole. `done` gets the bit of every row encoded, and only those.
    ///
    /// Returns the status and how many rows were left by `leave`: `Ok` when every row not left was encoded,
    /// [`Status::Partial`] when some chains were and some were not, [`Status::NotReady`] when rows were to be
    /// encoded and none was, [`Status::Device`] when the device refused a call (then `done` is all clear).
    pub fn group<D: Device>(
        &mut self,
        frame: &mut FrameContext,
        geometry: &Geometry,
        device: &mut D,
        leave: &[u32],
        done: &mut [u32],
    ) -> (Status, u32) {
        done.fill(0);
        let started = frame.now_micros();
        let Some(rows) = Rows::of(frame, self.ranges_total, self.instances_total) else {
            // the scene's tables moved after the plan: nothing of it can be read
            return (Status::NotReady, 0);
        };
        let t = rows.tables();
        let bit_of = |words: &[u32], bit: u32| {
            words
                .get((bit / 32) as usize)
                .is_some_and(|word| word & (1 << (bit % 32)) != 0)
        };

        // The chains: a row's chain is the first group row with the same target.
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            if plan.group != GROUP_DEPTH {
                continue;
            }
            let target = self.target_of(&t, &plan);
            let mut chain = at as u32;
            for before in 0..at {
                let other = self.plans[before];
                if other.group == GROUP_DEPTH && self.target_of(&t, &other) == target {
                    chain = other.chain;
                    break;
                }
            }
            let plan = &mut self.plans[at];
            plan.chain = chain;
            plan.verdict = Verdict::Open;
        }
        // A leave bit leaves its chain.
        let mut left = 0u32;
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            if plan.group == GROUP_DEPTH && bit_of(leave, plan.bit) {
                self.set_chain(plan.chain, Verdict::Left);
            }
        }
        for plan in &self.plans {
            if plan.group == GROUP_DEPTH && plan.verdict == Verdict::Left {
                left += 1;
            }
        }
        if !self
            .plans
            .iter()
            .any(|plan| plan.group == GROUP_DEPTH && plan.verdict == Verdict::Open)
        {
            // nothing for the core: every row left, or none in the group
            return (Status::Ok, left);
        }

        // Each chain ready or not, as a whole, before anything is encoded.
        let gpu = match self
            .ensure_gpu(device)
            .and_then(|()| self.gpu.ok_or(DeviceError::BadHandle))
        {
            Ok(gpu) => gpu,
            Err(_) => return (Status::Device, left),
        };
        let room = self.instance_count <= gpu.instance_rows;
        let mut highest = 0usize;
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            if plan.group != GROUP_DEPTH || plan.verdict != Verdict::Open {
                continue;
            }
            let ready = room
                && plan.supported
                && match self.plan_ready(&t, geometry, device, &gpu, &plan) {
                    Ok(ready) => ready,
                    Err(_) => return (Status::Device, left),
                };
            if ready {
                highest = highest.max(plan.view as usize);
                if self.plans[at].verdict == Verdict::Open {
                    self.plans[at].verdict = Verdict::Ready;
                }
            } else {
                // the whole chain: rows before this one may have been marked ready
                self.set_chain(plan.chain, Verdict::NotReady);
            }
        }
        let (mut ready, mut not_ready) = (0u32, 0u32);
        for plan in &self.plans {
            if plan.group == GROUP_DEPTH {
                match plan.verdict {
                    Verdict::Ready => ready += 1,
                    Verdict::NotReady => not_ready += 1,
                    _ => {}
                }
            }
        }
        if ready == 0 {
            return (Status::NotReady, left);
        }
        match self.upload(&t, device, &gpu, highest) {
            Ok(true) => {}
            Ok(false) => return (Status::NotReady, left),
            Err(_) => return (Status::Device, left),
        }

        // Encoded: every ready row, in row order, one encoder, one submit.
        let mut encoder = None;
        let mut result = Ok(());
        let mut last = started;
        for at in 0..self.plans.len() {
            let plan = self.plans[at];
            if plan.group != GROUP_DEPTH || plan.verdict != Verdict::Ready {
                continue;
            }
            if let Some(word) = done.get_mut((plan.bit / 32) as usize) {
                *word |= 1 << (plan.bit % 32);
            }
            if plan.clear || plan.ranges != 0 {
                // a row that loads and draws nothing leaves the target as it is: done with no device pass
                let encoder = match encoder {
                    Some(encoder) => encoder,
                    None => match device.encoder_begin("depth group") {
                        Ok(begun) => *encoder.insert(begun),
                        Err(error) => {
                            result = Err(error);
                            break;
                        }
                    },
                };
                result = self.draw_plan(&t, geometry, device, &gpu, encoder, &plan, plan.clear);
                if result.is_err() {
                    break;
                }
            }
            let now = frame.now_micros();
            frame.results.push(&PassTime {
                pass_name: plan.key,
                micros: u32::try_from(now.saturating_sub(last)).unwrap_or(u32::MAX),
                frame: self.frame,
            });
            last = now;
        }
        // The encoder is closed whatever happened, so the device holds none of this call's.
        if let Some(encoder) = encoder {
            let submitted = device.submit(encoder);
            result = result.and(submitted);
        }
        if result.is_err() {
            done.fill(0);
            return (Status::Device, left);
        }
        let status = if not_ready == 0 {
            Status::Ok
        } else {
            Status::Partial
        };
        (status, left)
    }

    /// What a group row draws into, its chain's key: the pass's `target_slot` and `target_layer` when the host wrote
    /// them, else (a cascade pass) its view's map and layer.
    fn target_of(&self, t: &Tables<'_>, plan: &PassPlan) -> (u16, u16) {
        if plan.target.0 != 0 || !plan.supported {
            return plan.target;
        }
        let view = plan.view as usize;
        match (t.view_slot.get(view), t.view_layer.get(view)) {
            (Some(&slot), Some(&layer)) => (slot, u16::from(layer)),
            _ => plan.target,
        }
    }

    /// Gives every group row of chain `chain` the verdict `verdict`.
    fn set_chain(&mut self, chain: u32, verdict: Verdict) {
        for plan in &mut self.plans {
            if plan.group == GROUP_DEPTH && plan.chain == chain {
                plan.verdict = verdict;
            }
        }
    }
}
