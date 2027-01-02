//! What the core frame's two scene passes share (task F5; wave 3's review, finding 3): **one draw plan, two passes.**
//! The geometry pass (`passes/gbuffer.rs`) and the lit colour pass (`passes/colour.rs`) draw the same draws with the
//! same records and bind groups 0 to 2 of the geometry template (`render_shader::geometry`), each with its own
//! pipelines. This module plans the frame's draws once, packs and uploads the records once, and binds the material
//! rows once; each pass keeps its own pipeline slots, one a draw, and its own render pass.
//!
//! **A frame.** [`plan`], called by the dispatcher once a frame before any pass's `setup`, plans on the CPU (no device,
//! no pipeline): for each view's geometry pass row (kind 7, `PASS_KIND_GEOMETRY`), in row order, its ranges in list
//! order (`frame.batch.spans()[row]`, table 10), each range drawn once for each submesh of its batch, all of the
//! range's instances that the view sees in one instanced draw (a [`DrawRecord`], never a slot). **The draws are the
//! kinds'** (CM3's seam S0c, `passes/kinds`): each range is offered to the frame's kinds, the first that claims it
//! gives its records, and after a view's ranges each kind adds the draws that are not ranges; this module and the two
//! passes know a record, never the kind that made it. A view whose `geometry_targets` is 0 is planned with no draws ([`ViewDraws::geometry`]
//! false): the geometry pass leaves it out and the colour pass fills its background and draws nothing in it (it has
//! no depth to test against). [`prepare`], called by whichever scene pass executes first in a frame (once a frame,
//! from either: a frame whose geometry pass is culled or absent still has the records and groups), makes the
//! layouts on the device (the first frame on a device: a new generation), uploads the frame's view, material and
//! instance records, and binds each material row drawn ([`bind_materials`]). Each pass then follows the bindings
//! with its own slots ([`follow_bindings`]).
//!
//! **What is drawn.** A submesh whose material row is opaque or a cutout and says the core frame can draw it
//! (`surface_flags::CORE_COMPOSES`); a submesh with no material row draws with the template's default material. A
//! transmissive or transparent surface is in neither pass (CM5). A mesh not committed yet (`mesh_commit`) is left out
//! when the passes draw.
//!
//! **The lists follow the cull.** A drawable the core's cull hides from a view (its `vis_mask` bit clear) is left out,
//! per instance: only the visible instances of a range are packed into the instance records (the template's 160-byte
//! record), so a range is still one instanced draw. A view at or past `CullOut::views` has no bit: every instance of
//! its lists is drawn.
//!
//! **A key's local value** (each pass's, in its own range): the template's variant in the low [`VARIANT_BITS`]
//! ([`GeometryVariant`]: the mesh's vertex layout, the material's surface, two-sidedness, maps and flags), then the
//! handedness and colour-bytes bits both passes share ([`KEY_MIRRORED`], [`KEY_SPLIT`], [`KEY_COLOUR_BYTES`]), then up to [`PASS_KEY_BITS`] − 3 bits of the
//! pass's own, then the generation of the layouts from [`GENERATION_SHIFT`]: both passes' keys carry the same
//! generation, so a key always names the layouts it was described with.
//!
//! **A cutout waits for its base colour** (the review's finding 1). A cutout draw whose row names a base colour texture
//! (a handle that is not 0, on a mesh with a UV set) is planned with the base map ([`DrawRecord::required`]); a frame
//! whose binding has not bound that texture skips the draw in both passes and counts it (its slot is none), never
//! drawing it with the white fallback, which would show it as a solid card. An opaque draw keeps the fallback.
//!
//! **Memory.** [`reserve`] (from `frame_begin`) sizes every scratch list from the capacities; [`plan`] and [`prepare`]
//! allocate nothing on the core's heap.

use alloc::vec::Vec;

use render_abi::tables::{mesh_vertex_layout, pass_kind};
use render_abi::{Capacities, Material, Pass, Status, View};
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, BufferId, CullMode, Device, FrontFace,
    PassCommand, PipelineId, SamplerBinding, TextureSampleType, TextureViewDimension,
    VertexAttribute, VertexFormat,
};
use render_shader::geometry::{
    bind, dither_index, entry, GeometryVariant, MaterialValues, ViewValues, INSTANCE_STRIDE,
    MATERIAL_BYTES, MATERIAL_TEXTURES, VIEW_RECORD_BYTES,
};

use super::kinds::registry::{own, HOST_BUFFERS_MOST};
use super::kinds::tables::{self, Tables};
use super::kinds::{
    self, data, handed, raster as record_raster, streams, Buffer, BufferSlot, Buffers, DrawRecord,
    HostBuffer, Kinds, Range, ViewPlan,
};
use super::environment;
use super::lighting::{POOL_TEXTURES, ROW_OFFSETS};
use super::material_shape::{Shape, Shapes};
use super::rect::{mip_bias, view_pixels};
use super::shader_key;
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{GraphState, PassBuilder, PassId};
use crate::pipeline::keys;
use crate::pipeline::NO_SLOT;
use crate::refused::Of;
use crate::results::short;
use crate::FrameContext;

/// The bytes between two rows of a uniform buffer read at a dynamic offset (WebGPU's
/// `minUniformBufferOffsetAlignment`, which no device lowers).
pub(super) const UNIFORM_STRIDE: u32 = 256;

/// The variant's bits in a key's local value (`GeometryVariant::BITS`): the eleven a variant has, the four reserved
/// by name (the object-space normal map, the second UV set, the tangent stream, hashed alpha) and one left free. The
/// bits above them were moved once (seam S0h), so the task that fills a reserved bit moves none: a full key keeps
/// the variant in the shader key's first word and what is above it, shifted down, in its `state`
/// (`shader_key::scene`), so every key holds the state it held.
pub(super) const VARIANT_BITS: u32 = GeometryVariant::BITS;
const _: () = assert!(GeometryVariant::ALL_BITS as u32 <= (1 << VARIANT_BITS) - 1);
const _: () = assert!(
    GeometryVariant::ALL_BITS as u32 | GeometryVariant::RESERVED as u32 == (1 << VARIANT_BITS) - 1
);
/// A key's bit: the draw's instances mirror, so the front face is turned round.
pub(super) const KEY_MIRRORED: u32 = 1 << VARIANT_BITS;
/// A key's bit: the range has both kinds, and this draw takes one of them (`vertex_plain`, or with
/// [`KEY_MIRRORED`] `vertex_mirrored`).
pub(super) const KEY_SPLIT: u32 = 1 << (VARIANT_BITS + 1);
/// A key's bit: the mesh's vertices carry a colour (its layout's last four floats), whether or not the variant reads
/// it ([`GeometryVariant::VERTEX_COLOR`] follows the material's flag): the vertex buffer's stride counts its bytes.
pub(super) const KEY_COLOUR_BYTES: u32 = 1 << (VARIANT_BITS + 2);
/// The bits beyond the variant, below the generation, a pass's key may use: the three both passes' keys have (the
/// handedness' two and the colour bytes) and the pass's own
/// (the colour pass's background fill and its lack of a depth buffer, the geometry pass's half-float view depth).
/// Three more are reserved (seam S0h) for the passes' options to come: the hair's depth prepass (D18′) is one.
pub(super) const PASS_KEY_BITS: u32 = 8;
/// Bits of a key's local value (both passes'): the variant's and the passes'.
pub(super) const GENERATION_SHIFT: u32 = VARIANT_BITS + PASS_KEY_BITS;
const _: () = assert!(GENERATION_SHIFT <= u32::BITS);
/// The generations a pass's layouts count through before they wrap. A full key holds its generation in a word of
/// its own (`FullKey::generation`), not above the local value, so the count is no longer what a key's bits leave:
/// it is the 256 it was.
const GENERATIONS: u32 = 1 << 8;

/// The key's bits beyond the variant that `record` states (the three both passes share): its handedness, and whether its vertices
/// carry a colour (its layout's).
pub(super) fn handed_of(record: &DrawRecord) -> u32 {
    let mut bits = 0;
    if record.raster & record_raster::MIRRORED != 0 {
        bits |= KEY_MIRRORED;
    }
    if record.raster & record_raster::SPLIT != 0 {
        bits |= KEY_SPLIT;
    }
    if mesh_vertex_layout::has_color(record.layout) {
        bits |= KEY_COLOUR_BYTES;
    }
    bits
}

/// The key's local value (but a pass's own bits) `record` was planned with: its variant with its maps, and its
/// handedness and colour bytes.
pub(super) fn planned(record: &DrawRecord) -> u32 {
    local_of(record.variant, record.maps, handed_of(record))
}

/// The local value of `record`'s fallback: the maps that may be missing left out (every one but those it requires),
/// `None` when that is the planned one.
pub(super) fn fallback(record: &DrawRecord) -> Option<u32> {
    record
        .has_fallback()
        .then(|| local_of(record.variant, record.required, handed_of(record)))
}

/// The local value of `record` on the other side of a crossfade, `None` for a record that has no other side. **A
/// pass asks for this key beside the record's own**, so that its pipeline is made before the draw needs it, not
/// first asked for then with a hole on screen until it is made:
///
/// - a fading draw's is the planned one without `GeometryVariant::FADE` (the correctness review's C10): the frame
///   the fade ends (an HLOD proxy at opacity 1, a level change done) the row lists in the batch that does not fade;
/// - a whole draw's, where its batch has a crossfade twin ([`record_raster::TWIN`]), is the planned one with it
///   (K60): the first frame of a fade the row lists in the twin, which is the same draw but for that.
pub(super) fn beside(record: &DrawRecord) -> Option<u32> {
    let fades = record.variant & GeometryVariant::FADE != 0;
    (fades || record.raster & record_raster::TWIN != 0).then(|| {
        local_of(
            record.variant ^ GeometryVariant::FADE,
            record.maps,
            handed_of(record),
        )
    })
}

/// Whether `record` is in the plan for its keys alone: a draw of a fading range the view sees no instance of
/// (`kinds/mesh.rs`). The passes ask for its keys as for any draw ([`planned`], [`beside`]) and draw nothing of
/// it, so a row that fades in off screen (a proxy warming, FX7's wait on `pipelines_pending`) has its pipelines made
/// before the camera turns to it.
pub(super) fn warms(record: &DrawRecord) -> bool {
    // (a direct draw of no instance of the packed records: an indirect draw's instances are its arguments')
    record.call() == kinds::Call::Direct
        && record.instances() == (kinds::Instances::Packed { first: 0, count: 0 })
}

// A scene pass's full key of a local value is put together in `shader_key` (`shader_key::scene`).

/// One view's part of the frame's draws.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct ViewDraws {
    /// The view's row: its record's row in the view buffer.
    pub view: u32,
    /// Where it draws, in pixels from the top left: x, y, width, height.
    pub rect: [u32; 4],
    pub first: u32,
    pub count: u32,
    /// The view wants geometry targets (`View.geometry_targets` not 0): the geometry pass draws it, and the colour
    /// pass draws it over the depth that pass wrote. False: planned with no draws.
    pub geometry: bool,
    /// Its far plane (`View.far`, metres).
    pub far: f32,
}

/// The shared state across frames: the layouts, the records and their buffers, the material groups, the frame's plan.
#[derive(Debug)]
pub struct SceneState {
    /// The epoch of the device the layouts and the buffers are of; 0 before the first.
    epoch: u32,
    /// The layouts made so far (wrapping inside [`GENERATIONS`], never 0 after the first): the keys' generation.
    generation: u32,
    /// Groups 0 (the view) and 2 (the instances).
    layouts: [BindGroupLayoutId; 2],
    /// Group 2 of the kinds with data of their own (`kinds::data`): the instances, then the kind's buffers. Made
    /// with the layouts above, so of the same generation.
    kind_groups: data::Groups,
    /// Group 1's layouts by what a draw's key declares ([`Shapes`]), of the same generation.
    shapes: Shapes,
    /// By material row: the maps its last binding bound (bit `t`: `MATERIAL_TEXTURES[t]`), what `plan` plans with;
    /// and [`OWN_REFUSED`] when the row names a block or a texture of its own that is not there (seam S0h).
    material_maps: Vec<u8>,
    /// The zeroes a row that names no block of its own binds (`own::zeroes`), of the buffers' device.
    zeroes: Option<PooledBuffer>,
    /// The host's buffers given for this frame (the registry's, copied when the frame is planned), and how many.
    given: [HostBuffer; HOST_BUFFERS_MOST],
    given_count: usize,
    /// The rows refused since the last plan for what they name of their own, and the last of them: handed to the
    /// kinds at the next plan (`Kinds::refuse`).
    own_refusals: u32,
    own_refused: Option<(u32, own::Short)>,
    /// By draw (as `draws`): what its code states of group 1 (`Shapes::own_of`), or [`NO_ROOM`] when its key's
    /// textures do not fit on the device; found when the frame is planned.
    draw_own: Vec<u32>,
    /// By draw: its group 1 this frame, of the shape beside it (the key's of the maps its row binds now): its row's
    /// entries, with its own textures in their slots where it names some (`DrawRecord::with_textures`). Null when
    /// it is left out: something of the row's or its own is not bound, or the device refused the group.
    draw_groups: Vec<(BindGroupId, Shape)>,
    /// By material row: this frame's last group with no texture of a draw's own, with its shape, and the plan the
    /// row was found bound in (`serial`).
    material_groups: Vec<(BindGroupId, Shape)>,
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
    /// The frame's draws (the kinds' records), each view's part of them, and the kinds' own buffers they name.
    draws: Vec<DrawRecord>,
    view_draws: Vec<ViewDraws>,
    buffers: Buffers,
    /// What this frame's plan left out for want of room: draws the list was full for, instance records the buffer
    /// was full for ([`plan`] says each once).
    draws_left_out: u32,
    instances_left_out: u32,
    /// Counts plans, never 0 after the first: what `material_frame` and `material_bound` are stamped with.
    serial: u32,
    /// The plan [`prepare`] last ran for, and what it answered: the view's and the instances' groups, or `None`.
    prepared: u32,
    groups: Option<[BindGroupId; 2]>,
    /// The dynamic offsets: `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for SceneState {
    fn default() -> Self {
        SceneState {
            epoch: 0,
            generation: 0,
            layouts: [BindGroupLayoutId::NULL; 2],
            kind_groups: data::Groups::default(),
            shapes: Shapes::default(),
            material_maps: Vec::new(),
            zeroes: None,
            given: [HostBuffer::default(); HOST_BUFFERS_MOST],
            given_count: 0,
            own_refusals: 0,
            own_refused: None,
            draw_own: Vec::new(),
            draw_groups: Vec::new(),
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
            buffers: Buffers::default(),
            draws_left_out: 0,
            instances_left_out: 0,
            serial: 0,
            prepared: 0,
            groups: None,
            offsets: Vec::new(),
        }
    }
}

impl SceneState {
    /// The layouts' generation (0 before the first device): what both passes' keys carry.
    pub(super) fn generation(&self) -> u32 {
        self.generation
    }

    /// The view's and the instances' layouts (groups 0 and 2), of the current generation.
    pub(super) fn layouts(&self) -> [BindGroupLayoutId; 2] {
        self.layouts
    }

    /// Group 2's layout for each key kind (`kinds::data`), of the current generation: what a pass describes a
    /// pipeline's third layout from, in place of [`Self::layouts`]' for a kind with data of its own.
    pub(super) fn kind_groups(&self) -> data::Groups {
        self.kind_groups
    }

    /// Group 1's layouts by what a key declares, of the current generation: what a pass describes a pipeline's
    /// second layout from ([`Shapes::of_key`]).
    pub(super) fn shapes(&self) -> &Shapes {
        &self.shapes
    }

    /// Whether draw `at`'s material does not fit on the device: no key is asked for it, and it is skipped, counted.
    pub(super) fn refused(&self, at: usize) -> bool {
        self.draw_own.get(at) == Some(&NO_ROOM)
    }

    /// The epoch of the device the layouts are of (0 before the first): what both passes ask their keys on.
    pub(super) fn epoch(&self) -> u32 {
        self.epoch
    }

    /// The frame's draws.
    pub(super) fn draws(&self) -> &[DrawRecord] {
        &self.draws
    }

    /// Declares, in a scene pass's declaration, the reads of the graph buffers the frame's records name.
    pub(super) fn declare_buffers(&self, builder: &mut PassBuilder<'_>) {
        self.buffers.declare(builder, &self.draws);
    }

    /// Each view's part of the frame's draws, in the order the views draw.
    pub(super) fn view_draws(&self) -> &[ViewDraws] {
        &self.view_draws
    }

    /// Whether any of the frame's draws has lobes of its own (`shader_key::shapes_light`).
    pub(super) fn shapes_light<K: Kinds>(&self, kinds: &K) -> bool {
        // (the shaders asked about last: a frame has few, its draws many)
        let (mut plain, mut next) = ([None; 16], 0);
        self.draws.iter().any(|draw| {
            if plain.contains(&Some(draw.shader)) {
                return false;
            }
            plain[next] = Some(draw.shader);
            next = (next + 1) % plain.len();
            shader_key::shapes_light(draw.shader, kinds)
        })
    }

    /// The dynamic offsets: `i × UNIFORM_STRIDE` at index `i`, for every view row and material row, and every view's
    /// `Lighting` row, [`ROW_OFFSETS`] of these apart.
    pub(super) fn offsets(&self) -> &[u32] {
        &self.offsets
    }

    /// The view's and the instances' groups [`prepare`] made this frame.
    pub(super) fn groups(&self) -> Option<[BindGroupId; 2]> {
        if self.prepared == self.serial {
            self.groups
        } else {
            None
        }
    }
}

/// In [`SceneState::draw_own`]: the draw's key has more textures than the device has room for.
const NO_ROOM: u32 = u32::MAX;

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

/// `values` as bytes.
pub(super) fn bytes_of<T: Copy>(values: &[T]) -> &[u8] {
    // SAFETY: plain numbers (`f32`, `u32`), no padding, read as bytes.
    unsafe { core::slice::from_raw_parts(values.as_ptr().cast(), core::mem::size_of_val(values)) }
}

/// Grows `list` so it can hold `len` entries without allocating.
pub(super) fn room<T>(list: &mut Vec<T>, len: usize) -> bool {
    list.try_reserve_exact(len.saturating_sub(list.len()))
        .is_ok()
}

/// Grows `list` to `len` entries of `value`. Never shrinks.
pub(super) fn fill<T: Clone>(list: &mut Vec<T>, len: usize, value: T) -> bool {
    if len > list.len() {
        if list.try_reserve_exact(len - list.len()).is_err() {
            return false;
        }
        list.resize(len, value);
    }
    true
}

/// The room a frame of `capacities` has for the draws of one list of draws (the cameras' here, the cascades' in
/// `shadows.rs`, the local lights' in `local_shadows.rs`): **two records for each row of `Capacities.ranges`**, and
/// as many again for each submesh row.
///
/// What makes it a bound that is true (the correctness review's P1 and C5; `layouts.md` section 17) is the host's
/// count, not this sum: a range is drawn once for each submesh of its batch, twice where its instances mirror and do
/// not, so a host that counts into `ranges`, for each list of a pass, **each batch row once for each of its
/// submeshes** has room for every draw of every range whatever meshes the batches share (the engine's host does:
/// `frame/listRoom.ts`). The submesh rows' share is slack, for a host that counts a row a range (a batch of one
/// submesh each, as the tests' hosts are); it bounds nothing where batches share a mesh of several submeshes, which is
/// what was wrong with relying on it. A kind's draws that are not ranges (a crowd's bins, a cluster view's bins) take
/// room in the same list: their feeds count them into `ranges` too. A draw the list has no room for all the same
/// is left out, counted and said ([`plan`]).
pub(super) fn draws_of(capacities: &Capacities) -> usize {
    2 * (capacities.ranges as usize + capacities.submeshes as usize)
}

/// Grows the shared scratch to `capacities`. The only place the module allocates.
pub fn reserve(state: &mut SceneState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1);
    let materials = capacities.materials.max(1);
    let instances = capacities.instances.max(1);
    let stride = UNIFORM_STRIDE as usize;
    let grown = fill(&mut state.views, views as usize * stride, 0)
        && fill(&mut state.materials, materials as usize * stride, 0)
        && fill(&mut state.material_frame, materials as usize, 0)
        && fill(&mut state.material_maps, materials as usize, 0)
        && fill(
            &mut state.material_groups,
            materials as usize,
            (BindGroupId::NULL, Shape::default()),
        )
        && fill(&mut state.material_bound, materials as usize, 0)
        && fill(
            &mut state.instances,
            instances as usize * (INSTANCE_STRIDE / 4),
            0,
        )
        && room(&mut state.draws, draws_of(capacities))
        && fill(&mut state.draw_own, draws_of(capacities), 0)
        && fill(
            &mut state.draw_groups,
            draws_of(capacities),
            (BindGroupId::NULL, Shape::default()),
        )
        && state.shapes.reserve()
        && state.buffers.reserve()
        && room(&mut state.view_draws, views as usize)
        && fill(&mut state.offsets, (views * ROW_OFFSETS).max(materials) as usize, 0);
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
    view_kind: &'a [u8],
    view_targets: &'a [u16],
    view_rect: &'a [[f32; 4]],
    view_projection: &'a [[f32; 16]],
    view_prev: &'a [[f32; 16]],
    view_matrix: &'a [[f32; 16]],
    view_jitter: &'a [[f32; 2]],
    view_scale: &'a [f32],
    view_prev_jitter: &'a [[f32; 2]],
    view_far: &'a [f32],
}

/// The scene's accessors the columns are taken from.
struct Rows {
    passes: Pass,
    views: View,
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
        })
    }
}

/// The view rows and pass rows of the frame, the lists' rows, and every row of the row tables.
fn columns(rows: &Rows) -> Columns<'_> {
    let (pass_rows, view_rows) = (rows.pass_rows, rows.view_rows);
    let Rows { passes, views, .. } = rows;
    // SAFETY: the passes only read these columns, inside `execute_frame` after the `plan` that published them; nothing
    // writes a table between `plan` and the frame's last seam, and no `&mut` of them is alive here.
    unsafe {
        Columns {
            pass_kind: &passes.column(Pass::kind)[..pass_rows],
            pass_view: &passes.column(Pass::view)[..pass_rows],
            view_kind: &views.column(View::kind)[..view_rows],
            view_targets: &views.column(View::geometry_targets)[..view_rows],
            view_rect: &views.column(View::rect)[..view_rows],
            view_projection: &views.column(View::view_projection)[..view_rows],
            view_prev: &views.column(View::prev_view_projection)[..view_rows],
            view_matrix: &views.column(View::view_matrix)[..view_rows],
            view_jitter: &views.column(View::jitter)[..view_rows],
            view_scale: &views.column(View::dr_scale)[..view_rows],
            view_prev_jitter: &views.column(View::prev_jitter)[..view_rows],
            view_far: &views.column(View::far)[..view_rows],
        }
    }
}

/// Writes material row `row`'s record (row 0: the default material) into the scratch, once a frame.
fn write_material(state: &mut SceneState, frame: &FrameContext, row: u32) {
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

/// Writes view row `view`'s record into the scratch, for frame number `number` at `time` seconds, the view's target
/// being `target` pixels (a shader's view values, ruling R120). `mip_offset`: the project's of its textures' levels.
fn write_view(
    state: &mut SceneState,
    c: &Columns<'_>,
    view: usize,
    number: u32,
    time: f64,
    target: [u32; 2],
    mip_offset: f32,
) {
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
        // a view whose picture is moved has its frames put together (`passes::temporal`; the engine's
        // `temporalResolveActive`): what is dithered moves each frame there, and holds still anywhere else
        dither: dither_index(number, c.view_jitter[view] != [0.0; 2]),
        time: time as f32,
        size: [target[0] as f32, target[1] as f32],
        mip_bias: mip_bias(c.view_scale[view], mip_offset),
    };
    let mut floats = [0.0f32; VIEW_RECORD_BYTES / 4];
    values.write(&mut floats);
    let from = view * UNIFORM_STRIDE as usize;
    state.views[from..from + VIEW_RECORD_BYTES].copy_from_slice(bytes_of(&floats));
    state.view_rows = state.view_rows.max(view as u32 + 1);
}

/// Packs the instances `first..first + count` of the streams that view bit `bit` sees (every one with `bit` 0) into
/// instance records from `state.instance_count` on, as `packing` says. Returns
/// the first record, how many were packed, and which kinds of handedness they have. An instance the records have no
/// room for is left out and counted (`SceneState::instances_left_out`, said by [`plan`]): the room is
/// `Capacities.instances`, which holds every instance the batch stage listed, packed once.
fn pack(
    state: &mut SceneState,
    c: &Tables<'_>,
    first: u32,
    count: u32,
    bit: u32,
    packing: &kinds::Packing,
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
            state.instances_left_out += 1;
            continue;
        }
        let world = &c.inst_world[entry];
        kinds |= if kinds::mirrors(world) {
            handed::MIRRORED
        } else {
            handed::PLAIN
        };
        let at = state.instance_count as usize * WORDS;
        let out: &mut [u32; WORDS] = (&mut state.instances[at..at + WORDS]).try_into().unwrap();
        let row = c.inst_row.get(entry).copied().unwrap_or(0) as usize;
        render_shader::geometry::write_instance(&c.instance(entry, row, packing), out);
        state.instance_count += 1;
    }
    (start, state.instance_count - start, kinds)
}

/// A material row's bit of `SceneState::material_maps` beside its maps: the row names a block or a texture of its
/// own (layout revision 12's `values`, `textures`) that is not there, or the device refused its group, so it has no
/// group and its draws are skipped and counted ([`follow_bindings`]) until it is.
const OWN_REFUSED: u8 = 1 << 7;

/// What is said of a row the device refused the group of (`passes::say_material`).
const NOT_DRAWN: &str = "is not drawn";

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

/// A key's local value but the generation and a pass's own bits: the canonical variant of `variant` with the maps
/// `maps`, and `handed`.
fn local_of(variant: u16, maps: u8, handed: u32) -> u32 {
    u32::from(variant_of(variant, maps).bits()) | handed
}

/// The canonical variant of `variant` with the maps `maps`.
fn variant_of(variant: u16, maps: u8) -> GeometryVariant {
    GeometryVariant::new(variant | map_bits(maps))
}

/// What a kind plans a view's draws with (`kinds::ViewPlan`): the shared plan's lists.
impl ViewPlan<'_> {
    /// The maps material row `material`'s last binding bound (bit `t`: `MATERIAL_TEXTURES[t]`): what a draw is
    /// planned with.
    pub fn maps(&self, material: u32) -> u8 {
        self.scene
            .material_maps
            .get(material as usize)
            .copied()
            .unwrap_or(0)
            & !OWN_REFUSED
    }

    /// Packs the instances `first..first + count` of the batch stage's streams that the view sees into the frame's
    /// instance records (`geometry::InstanceValues`), with the geometry flags `flags` and no crossfade or lightmap. Returns the first record,
    /// how many were packed, and their handedness ([`handed`] bits).
    pub fn pack_range(&mut self, first: u32, count: u32, flags: u32) -> (u32, u32, u8) {
        let packing = kinds::Packing { flags, ..Default::default() };
        pack(self.scene, self.tables, first, count, self.bit, &packing)
    }

    /// [`Self::pack_range`] for a range of batch `batch`: each record also carries what the batch has
    /// ([`kinds::Tables::packing`]): its instance's crossfade, which a draw with `GeometryVariant::FADE` in its variant
    /// dithers by, and its lightmap rectangle. A kind whose instances are in a buffer of its own writes them itself
    /// ([`kinds::Tables::instance`]).
    pub fn pack_batch(&mut self, first: u32, count: u32, flags: u32, batch: u32) -> (u32, u32, u8) {
        let packing = self.tables.packing(batch as usize, flags);
        pack(self.scene, self.tables, first, count, self.bit, &packing)
    }

    /// Adds a draw of the view, after those added so far; its material row's record is written for the frame. False
    /// when the frame's list is full: the draw is left out and counted, and the frame says so ([`plan`]), so a kind
    /// need do nothing with the answer but stop.
    pub fn push(&mut self, record: DrawRecord) -> bool {
        write_material(self.scene, self.frame, record.material);
        if self.is_full() {
            self.leave_out();
            return false;
        }
        self.scene.draws.push(record);
        true
    }

    /// Whether the frame's list has no room left.
    pub fn is_full(&self) -> bool {
        self.scene.draws.len() == self.scene.draws.capacity()
    }

    /// Counts a draw the kind did not make because the list [`Self::is_full`] (it saw so before packing the draw's
    /// instances, and so never called [`Self::push`]).
    pub fn leave_out(&mut self) {
        self.scene.draws_left_out += 1;
    }

    /// The slot of a buffer of the kind's own, for a record to name.
    pub fn buffer(&mut self, buffer: Buffer) -> BufferSlot {
        self.scene.buffers.slot(buffer)
    }
}

/// Plans the draws of one geometry pass row (`pass`, of view `view`) into the state's lists: each range of its list
/// offered to the kinds in table order, then each kind's draws that are not ranges.
fn plan_pass<K: Kinds>(
    state: &mut SceneState,
    kinds: &mut K,
    frame: &FrameContext,
    c: &Tables<'_>,
    pass: usize,
    view: usize,
) {
    let span = frame.batch.spans().get(pass).copied().unwrap_or_default();
    let bit = if (view as u32) < frame.cull.views {
        1u32 << view
    } else {
        0
    };
    let mut plan = ViewPlan {
        frame,
        tables: c,
        pass,
        view,
        bit,
        scene: state,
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
        let range = Range {
            index: range as u32,
            batch,
            flags: c.batch_flags.get(batch as usize).copied().unwrap_or(0),
            first,
            count,
        };
        kinds.range_draws(&range, &mut plan);
    }
    kinds.view_draws(&mut plan);
}

/// Plans the frame's draws once, for both scene passes (no device, no pipeline): for each view with a geometry pass
/// row, its draws ([`plan_pass`]) when it wants geometry targets, and its record. Allocates nothing. A frame with no
/// surface size plans nothing.
///
/// **A list cut short is said.** The draw list and the instance records are sized from the frame's capacities
/// ([`draws_of`], `Capacities.instances`), which a host counts from what it asks to be drawn; a plan that finds one
/// full all the same leaves the rest out, counts it, and says it on the error ring by name with the count
/// (`Results::push_short`, `short::VIEW_DRAWS` and `short::VIEW_INSTANCES`), once (again only when a later frame
/// leaves out more).
pub fn plan<K: Kinds>(
    state: &mut SceneState,
    kinds: &mut K,
    graph: &GraphState,
    frame: &mut FrameContext,
) {
    plan_draws(state, kinds, graph, frame);
    if state.epoch != frame.device_epoch {
        // another device: what it has room for is known when the shared layouts are made on it
        state.shapes.lose();
    }
    plan_shapes(state, kinds, frame);
    let results = &mut frame.results;
    results.push_short(short::VIEW_DRAWS, state.draws_left_out);
    results.push_short(short::VIEW_INSTANCES, state.instances_left_out);
}

/// What each planned draw's key states of group 1, and the shapes the frame's keys have ([`Shapes::want`]): of the
/// draw as planned and of its fallback (the key beside a fading draw differs in nothing group 1 states). A draw
/// whose textures the device has no room for is marked, counted and named to the kinds. Allocates nothing on a
/// frame of keys met before.
///
/// **A lightmap no device's room is left for** beside the maps its material names is not bound: the draw is one
/// without [`GeometryVariant::LIGHTMAP`], from its first frame on (the maps named, not those loaded, so its key does not
/// change as they load). A device at the floor of 16 sampled textures a stage binds the frame's 11 and 5 more.
fn plan_shapes<K: Kinds>(state: &mut SceneState, kinds: &mut K, frame: &FrameContext) {
    let materials = frame.scene.materials();
    // SAFETY: as [`plan`]'s tables: read between the frame's `plan` and its last pass, which write none.
    let named = unsafe {
        [
            materials.column(Material::base_color_texture),
            materials.column(Material::normal_texture),
            materials.column(Material::metal_rough_texture),
            materials.column(Material::emissive_texture),
        ]
    };
    let mut last: Option<(shader_key::Of, u32)> = None;
    let mut asked = [Shape::default(); 2];
    let (mut refusals, mut refused) = (0, None);
    for at in 0..state.draws.len().min(state.draw_own.len()) {
        let record = &state.draws[at];
        let of = shader_key::Of::record(record);
        let own = match last {
            Some((held, own)) if held == of => own,
            _ => state.shapes.own_of(kinds, of),
        };
        last = Some((of, own));
        state.draw_own[at] = own;
        if record.variant & GeometryVariant::LIGHTMAP != 0 {
            let names = |texture: usize| named[texture].get(record.material as usize).is_some_and(|&handle| handle != 0);
            let maps = (0..named.len()).fold(0, |maps, texture| maps | u8::from(names(texture)) << texture);
            if !state.shapes.fits(Shape::of(variant_of(record.variant, maps), own)) {
                state.draws[at].variant &= !GeometryVariant::LIGHTMAP;
            }
        }
        let record = &state.draws[at];
        for (maps, asked) in [record.maps, record.required].into_iter().zip(&mut asked) {
            let shape = Shape::of(variant_of(record.variant, maps), own);
            if *asked == shape {
                continue;
            }
            if state.shapes.fits(shape) {
                *asked = shape;
                state.shapes.want(shape);
            } else {
                state.draw_own[at] = NO_ROOM;
                refusals += 1;
                refused = Some((record.material, shape));
                break;
            }
        }
    }
    if let Some((row, shape)) = refused {
        let short = own::Short::Room { has: shape.textures(), most: state.shapes.room() };
        kinds.refuse(refusals, format_args!("material row {row} is not drawn: {short}"));
    }
}

/// Makes the layouts of group 1 the frame's plan named and the device has not, before the pipelines asked for with
/// them are described. False when the device refused one (their pipelines then fail, and are counted). Before the
/// first frame on a device ([`attach`]) no key is asked for, and nothing is made.
pub(super) fn make_layouts<D: Device>(state: &mut SceneState, device: &mut D) -> bool {
    state.epoch != device.epoch() || state.shapes.make(device)
}

/// [`plan`]'s lists.
fn plan_draws<K: Kinds>(
    state: &mut SceneState,
    kinds: &mut K,
    graph: &GraphState,
    frame: &FrameContext,
) {
    state.draws.clear();
    state.buffers.clear();
    state.view_draws.clear();
    state.view_rows = 0;
    state.instance_count = 0;
    state.draws_left_out = 0;
    state.instances_left_out = 0;
    state.material_low = 0;
    state.material_high = 0;
    state.serial = state.serial.wrapping_add(1).max(1);
    // the data each kind states: before any pass asks for a key or draws (`kinds::data`)
    state.kind_groups.note(kinds);
    state.shapes.note(kinds);
    // the host's buffers this frame's material rows may name, and what the frame before refused of a row's own
    let given = kinds.host_buffers();
    state.given_count = given.len().min(HOST_BUFFERS_MOST);
    state.given[..state.given_count].copy_from_slice(&given[..state.given_count]);
    if let Some((row, short)) = state.own_refused.take() {
        match short {
            own::Short::DrawTexture(_) | own::Short::DrawShape(_) => kinds.refuse(
                state.own_refusals,
                format_args!("a draw of material row {row} is not drawn: {short}"),
            ),
            _ => kinds.refuse(
                state.own_refusals,
                format_args!("material row {row} is not drawn: {short}"),
            ),
        }
        state.own_refusals = 0;
    }
    let size = graph.internal_size();
    if size.contains(&0) {
        return;
    }
    let Some(rows) = Rows::of(frame) else {
        return;
    };
    let Some(table_rows) = tables::Rows::of(frame) else {
        return;
    };
    let c = columns(&rows);
    let t = tables::tables(&table_rows);
    let own = own_targets(frame, graph);
    for pass in 0..c.pass_kind.len() {
        if c.pass_kind[pass] != pass_kind::GEOMETRY {
            continue;
        }
        let view = usize::from(c.pass_view[pass]);
        if view >= c.view_targets.len()
            || state.view_draws.len() == state.view_draws.capacity()
            || (view + 1) * UNIFORM_STRIDE as usize > state.views.len()
        {
            continue;
        }
        // (a mirror's picture there is no set for would cover the cameras')
        if c.view_kind[view] == MIRROR_KIND && own.of(view as u32) == 0 {
            continue;
        }
        let Some(rect) = view_pixels(c.view_rect[view], size) else {
            continue;
        };
        let geometry = c.view_targets[view] != 0;
        let first = state.draws.len() as u32;
        if geometry {
            // the view's target: its own set's texture, or the surface's shared targets
            let target = match own.of(view as u32) {
                0 => size,
                set => own.size(set),
            };
            let time = frame.settings.time;
            write_view(state, &c, view, frame.settings.frame, time, target, frame.settings.texture_mip_bias);
            plan_pass(state, kinds, frame, &t, pass, view);
        }
        state.view_draws.push(ViewDraws {
            view: view as u32,
            rect,
            first,
            count: state.draws.len() as u32 - first,
            geometry,
            far: c.view_far[view],
        });
    }
}

/// Group 2's own entries: the instance records, read by the vertex stage. The one storage buffer the scene
/// templates bind themselves (`kinds::data`, "The limit").
const fn instance_entries() -> [BindGroupLayoutEntry; 1] {
    [BindGroupLayoutEntry {
        binding: bind::INSTANCES,
        visibility: shader_stage::VERTEX,
        ty: BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size: INSTANCE_STRIDE as u64,
        },
    }]
}
const _: () = assert!(instance_entries().len() <= data::OWN_STORAGE_MOST);

/// The entries of the material group that are the surface's (its record, its four textures each with a sampler),
/// and all of them: the surface's, then the material's own (`own::ENTRIES`: its block, eight textures each with a
/// sampler): what a layout takes the entries its key declares from ([`Shapes`]).
const SURFACE_ENTRIES: usize = 1 + 2 * MATERIAL_TEXTURES.len();
const MATERIAL_ENTRIES: usize = SURFACE_ENTRIES + own::ENTRIES;
const _: () = assert!(MATERIAL_ENTRIES <= crate::gpu::MAX_ENTRIES);

/// The entries a material group may have: the surface's, then the material's own (plain: a shape makes the slots its
/// kind states arrays so).
fn material_entries() -> [BindGroupLayoutEntry; MATERIAL_ENTRIES] {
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
    }; MATERIAL_ENTRIES];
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
    // the material's own block and textures, after the surface's (seam S0h)
    material_entries[SURFACE_ENTRIES..].copy_from_slice(&own::layout_entries());
    material_entries
}

/// Makes the layouts on `frame`'s device the first time a scene pass draws on it (a new generation, whose keys the
/// passes ask for from the next frame). The ids of the device before are dead with it: nothing is destroyed here.
fn attach<D: Device>(state: &mut SceneState, frame: &mut CoreFrame<'_, D>) -> Status {
    let epoch = frame.device.epoch();
    if state.epoch == epoch {
        return Status::Ok;
    }
    let view_entries = [BindGroupLayoutEntry {
        binding: bind::VIEW,
        visibility: shader_stage::VERTEX | shader_stage::FRAGMENT,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: VIEW_RECORD_BYTES as u64,
        },
    }];
    let instance_entries = instance_entries();
    let mut layouts = [BindGroupLayoutId::NULL; 2];
    for (at, (label, entries)) in [
        ("gbuffer/layout/view", &view_entries[..]),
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
    state.kind_groups.attach(layouts[1]);
    let most = frame.device.caps().max_sampled_textures;
    state.shapes.attach(&material_entries(), most, render_shader::lighting::FRAME_TEXTURES);
    // the textures are made again on this device: none is bound until the table says so
    state.material_maps.fill(0);
    state.zeroes = None;
    state.view_buffer = None;
    state.material_buffer = None;
    state.instance_buffer = None;
    state.held = Held::default();
    state.generation = if state.generation + 1 >= GENERATIONS {
        1
    } else {
        state.generation + 1
    };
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
    // the records are the geometry template's: labelled as the geometry pass's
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

/// The buffers at the sizes [`reserve`] asked for, this frame's records in them, and the view's and the instances'
/// bind groups (a material row's is [`bind_materials`]').
fn upload<D: Device>(
    state: &mut SceneState,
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
    state.zeroes = Some(own::zeroes(frame, state.zeroes)?);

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
                    size: VIEW_RECORD_BYTES as u64,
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
            state.layouts[1],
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

/// What a draw may bind of group 1, found ([`resolve_row`]): every entry its row has, in `material_entries`' order,
/// and the maps bound (bit `t`: texture `t` is the row's own, whole).
struct RowEntries {
    entries: [BindEntry; MATERIAL_ENTRIES],
    maps: u8,
}

/// Material row `row`'s entries: its uniform record (read at the row's dynamic offset) in `materials`, and for each of
/// its four textures what the texture table binds for its handle and its `sampler` bits. Row 0, the default material,
/// binds the fallbacks. Then the row's own block
/// and textures (`own::entries`: layout revision 12's `values`, `textures`, `texture_samplers`; zeroes and the white
/// fallback for a row that names none), with the draw's own textures `draw` in the place of the row's at their slots,
/// those of `arrays` as arrays (`kinds::arrays`: bit `n`, the draw's own texture `n` is a 2D array; 0: the
/// row's own). Refused with what is short: a block or a texture the row or the draw names that is not there (whether
/// or not the draw's key declares it: a row that names what is dead is said, not half drawn),
/// or the device's refusal of a fallback or a sampler.
fn resolve_row<D: Device>(
    state: &SceneState,
    frame: &mut CoreFrame<'_, D>,
    materials: PooledBuffer,
    row: usize,
    draw: [u32; bind::DRAW_TEXTURES],
    arrays: u8,
) -> Result<RowEntries, own::Short> {
    let surface = if row == 0 {
        Some(([0u32; 4], 0u32))
    } else {
        let table = frame.frame.scene.materials();
        // SAFETY: as `columns`'; the row is one `plan_pass` took inside the table.
        unsafe {
            match (
                table.column(Material::base_color_texture).get(row),
                table.column(Material::normal_texture).get(row),
                table.column(Material::metal_rough_texture).get(row),
                table.column(Material::emissive_texture).get(row),
                table.column(Material::sampler).get(row),
            ) {
                (Some(base), Some(normal), Some(metal_rough), Some(emissive), Some(sampler)) => {
                    Some(([*base, *normal, *metal_rough, *emissive], u32::from(*sampler)))
                }
                _ => None,
            }
        }
    };
    let (handles, sampler) = surface.ok_or(own::Short::Device)?;
    let of_row = own::Row::of(frame.frame, row);
    let zeroes = state.zeroes.ok_or(own::Short::Device)?;
    let own = own::entries(
        frame,
        &state.given[..state.given_count],
        zeroes,
        &of_row,
        draw,
        arrays,
        state.generation,
    )?;
    let mut entries = [BindEntry {
        binding: bind::MATERIAL,
        resource: BindingResource::Buffer {
            buffer: materials.id,
            offset: 0,
            size: MATERIAL_BYTES as u64,
        },
        generation: materials.generation,
    }; MATERIAL_ENTRIES];
    entries[SURFACE_ENTRIES..].copy_from_slice(&own);
    let mut maps = 0u8;
    for (at, texture) in MATERIAL_TEXTURES.iter().enumerate() {
        let bound = frame
            .gpu
            .material_binding(frame.device, at as u32, handles[at], sampler)
            .map_err(|_| own::Short::Device)?;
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
    Ok(RowEntries { entries, maps })
}

/// The group of `row`'s entries that `shape` states, in its `layout` ([`Shapes`]): from the context's cache, so a
/// group is made only when something in it changed. `None` when the device refused it.
fn bind_shape<D: Device>(
    frame: &mut CoreFrame<'_, D>,
    row: &RowEntries,
    shape: Shape,
    layout: BindGroupLayoutId,
) -> Option<BindGroupId> {
    let mut entries = [BindEntry::default(); MATERIAL_ENTRIES];
    let mut count = 0;
    for entry in row.entries.iter().filter(|entry| shape.has(entry.binding)) {
        entries[count] = *entry;
        count += 1;
    }
    let label = Label::new(keys::Pass::Gbuffer.name(), "material", "scene");
    frame.gpu.bind_group(frame.device, label, layout, &entries[..count]).ok()
}

/// Binds what each draw of the frame draws with of its material, once for both scene passes: each material row drawn
/// is found once ([`resolve_row`]), the maps it binds kept for the next [`plan`], and each draw has the group of the
/// shape its key has with those maps ([`Shape`]): draws of one row, one shape and no texture of their own share one.
/// A row or a draw that is short of something, or that the device refused, has a null group (its draws are
/// skipped). Allocates nothing on a frame of shapes met before.
fn bind_materials<D: Device>(state: &mut SceneState, frame: &mut CoreFrame<'_, D>) {
    let Some(materials) = state.material_buffer else {
        return;
    };
    const NONE: (BindGroupId, Shape) = (BindGroupId::NULL, Shape::NONE);
    // the entries last found, by what they were found of: a run of draws of one row and one set of textures of
    // their own finds them once
    let mut found: Option<((usize, [u32; bind::DRAW_TEXTURES], u8), RowEntries)> = None;
    // the group last made of a draw with textures of its own (a row's own are in `material_groups`)
    let mut last = (u32::MAX, [0u32; bind::DRAW_TEXTURES], NONE);
    for at in 0..state.draws.len().min(state.draw_groups.len()) {
        state.draw_groups[at] = NONE;
        let draw = state.draws[at];
        let row = draw.material as usize;
        if row >= state.material_bound.len() {
            continue;
        }
        if state.material_bound[row] != state.serial {
            state.material_bound[row] = state.serial;
            state.material_groups[row] = NONE;
            let of = (row, [0; bind::DRAW_TEXTURES], 0);
            match resolve_row(state, frame, materials, row, of.1, of.2) {
                Ok(entries) => {
                    state.material_maps[row] = entries.maps;
                    found = Some((of, entries));
                }
                Err(own::Short::Device) => {
                    // no group: its draws skipped and counted, and the row said on the error ring now
                    state.material_maps[row] |= OWN_REFUSED;
                    super::say_material(frame, keys::Pass::Gbuffer.name(), draw.material.into(), NOT_DRAWN);
                }
                Err(short) => {
                    // what the row names of its own is not there: no group, its draws skipped and counted, and the
                    // row named to the kinds at the next plan
                    state.material_maps[row] = OWN_REFUSED;
                    state.own_refusals += 1;
                    state.own_refused = Some((draw.material, short));
                }
            }
        }
        let maps = state.material_maps[row];
        if maps & OWN_REFUSED != 0 || state.draw_own[at] == NO_ROOM {
            continue;
        }
        let shape = Shape::of(variant_of(draw.variant, maps), state.draw_own[at]);
        let plain = draw.textures == [0; bind::DRAW_TEXTURES] && shape.arrays() == 0;
        let held = if plain {
            state.material_groups[row]
        } else if (last.0, last.1) == (draw.material, draw.textures) {
            last.2
        } else {
            NONE
        };
        if held.1 == shape {
            state.draw_groups[at] = held;
            continue;
        }
        let of = if plain { draw.material.into() } else { Of::draw(draw.material, draw.textures) };
        let group = if state.shapes.fits(shape) {
            bind_draw(state, frame, materials, &draw, shape, &mut found)
        } else {
            // the maps that came whole since the plan are more than the device has room for
            Err(own::Short::Room { has: shape.textures(), most: state.shapes.room() })
        };
        let group = match group {
            Ok(group) => {
                frame.frame.results.made(keys::Pass::Gbuffer.name(), of);
                (group, shape)
            }
            Err(own::Short::Device) => {
                super::say_material(frame, keys::Pass::Gbuffer.name(), of, NOT_DRAWN);
                (BindGroupId::NULL, shape)
            }
            Err(short) => {
                // a texture of the draw's own is not bound, or there is no room: left out, counted, named at the
                // next plan
                state.own_refusals += 1;
                state.own_refused = Some((draw.material, short));
                (BindGroupId::NULL, shape)
            }
        };
        if plain {
            state.material_groups[row] = group;
        } else {
            last = (draw.material, draw.textures, group);
        }
        state.draw_groups[at] = group;
    }
}

/// The group of `shape` for `draw`, its row's entries taken from `found` when they are its, else found now and left
/// there; the shape's layout made when the device has it not yet.
fn bind_draw<D: Device>(
    state: &mut SceneState,
    frame: &mut CoreFrame<'_, D>,
    materials: PooledBuffer,
    draw: &DrawRecord,
    shape: Shape,
    found: &mut Option<((usize, [u32; bind::DRAW_TEXTURES], u8), RowEntries)>,
) -> Result<BindGroupId, own::Short> {
    let of = (draw.material as usize, draw.textures, shape.arrays());
    if !matches!(found, Some((held, _)) if *held == of) {
        let entries = resolve_row(state, frame, materials, of.0, of.1, of.2)?;
        *found = Some((of, entries));
    }
    let Some((_, entries)) = found else {
        return Err(own::Short::Device);
    };
    state.shapes.want(shape);
    state.shapes.make(frame.device);
    let layout = state.shapes.layout(shape).ok_or(own::Short::Device)?;
    bind_shape(frame, entries, shape, layout).ok_or(own::Short::Device)
}

/// Draw `at`'s group 1 for a pipeline of `variant`: the one [`bind_materials`] made, or, for the fallback a draw is
/// drawn with until its own pipeline is ready (fewer maps: another shape), one of that shape from the context's
/// cache. Null when the draw is left out.
fn group_of<D: Device>(
    state: &SceneState,
    frame: &mut CoreFrame<'_, D>,
    at: usize,
    draw: &DrawRecord,
    variant: GeometryVariant,
) -> BindGroupId {
    let (Some(&(group, shape)), Some(&own)) = (state.draw_groups.get(at), state.draw_own.get(at)) else {
        return BindGroupId::NULL;
    };
    let wanted = Shape::of(variant, own);
    if group.is_null() || wanted == shape {
        return group;
    }
    let (Some(materials), Some(layout)) = (state.material_buffer, state.shapes.layout(wanted)) else {
        return BindGroupId::NULL;
    };
    resolve_row(state, frame, materials, draw.material as usize, draw.textures, wanted.arrays())
        .ok()
        .and_then(|row| bind_shape(frame, &row, wanted, layout))
        .unwrap_or(BindGroupId::NULL)
}

/// What both scene passes draw with, once a frame (the first of them to execute calls it; the second finds it done):
/// the layouts on this device ([`attach`]), the records uploaded and the view's and instances' groups ([`upload`]),
/// each material row drawn bound ([`bind_materials`]). [`Status::Device`] when the device refused something.
pub(super) fn prepare<D: Device>(state: &mut SceneState, frame: &mut CoreFrame<'_, D>) -> Status {
    if state.prepared == state.serial {
        return if state.groups.is_some() {
            Status::Ok
        } else {
            Status::Device
        };
    }
    state.prepared = state.serial;
    state.groups = None;
    if attach(state, frame) != Status::Ok {
        return Status::Device;
    }
    // group 2 of the kinds with data of their own, beside the layouts of the same device
    if !state.kind_groups.make(
        frame.device,
        "gbuffer/layout/kind",
        &instance_entries(),
    ) {
        return Status::Device;
    }
    let Some(groups) = upload(state, frame) else {
        return Status::Device;
    };
    bind_materials(state, frame);
    state.groups = Some(groups);
    Status::Ok
}

/// Follows this frame's bindings with a pass's `slots` (one a draw, asked for in its `setup` with the generation
/// `asked`): every slot none when the layouts are of a newer generation than the one asked with (a device attached
/// since: those keys name the layouts before); a cutout draw whose base colour texture is not bound none (skipped and
/// counted when resolved); a draw planned with other maps than its row binds now takes the key of what is bound
/// (`slot_of(record, local, planned slot)`, the pass's key of that local value asked for with the planned slot as its
/// fallback), so the frame a texture is whole it draws textured when that pipeline is ready and with the planned one
/// until then. Allocates nothing.
pub(super) fn follow_bindings(
    state: &SceneState,
    asked: u32,
    slots: &mut [u32],
    mut slot_of: impl FnMut(&DrawRecord, u32, u32) -> u32,
) {
    if asked != state.generation {
        slots.fill(NO_SLOT);
        return;
    }
    for (at, (draw, slot)) in state.draws.iter().zip(slots.iter_mut()).enumerate() {
        let maps = state
            .material_maps
            .get(draw.material as usize)
            .copied()
            .unwrap_or(0);
        if state.draw_groups.get(at).is_none_or(|(group, _)| group.is_null()) {
            // its material's, or its own, is not bound: skipped, counted
            *slot = NO_SLOT;
            continue;
        }
        if draw.required & !maps != 0 {
            // a cutout with the white fallback for its alpha would draw as a solid card: skipped, counted
            *slot = NO_SLOT;
            continue;
        }
        if maps == draw.maps || *slot == NO_SLOT {
            continue;
        }
        let bound = local_of(draw.variant, maps, handed_of(draw));
        if bound != planned(draw) {
            let followed = slot_of(draw, bound, *slot);
            if followed != NO_SLOT {
                *slot = followed;
            }
        }
    }
}

/// The most commands a record of a mesh adds to a device pass (pipeline, material group, vertex and index buffers,
/// the draw): what a scene pass keeps room for before it begins a view. A record with streams (the mesh's, or its
/// kind's own) or instances of its kind's own adds more ([`Ready::commands`]).
pub(super) const RECORD_COMMANDS: usize = 5;

/// What a device pass has set, of what a record's draw sets: a draw sets only what differs.
#[derive(Clone, Copy, Debug)]
pub(super) struct Bound {
    pipeline: PipelineId,
    /// The material row (the group's dynamic offset) and its group: two draws of one row differ in the group when
    /// one names textures of its own.
    material: (u32, BindGroupId),
    /// The vertex buffers, each at its slot, and the index buffer with its format (`kinds::streams`).
    buffers: streams::Bound,
    instances: BindGroupId,
}

impl Bound {
    /// A device pass that has set the instances' group `instances` (a view's start) and nothing of a draw.
    pub(super) fn new(instances: BindGroupId) -> Self {
        Bound {
            pipeline: PipelineId::NULL,
            material: (u32::MAX, BindGroupId::NULL),
            buffers: streams::Bound::new(),
            instances,
        }
    }
}

/// A record with everything of the device it draws with found ([`ready`]).
#[derive(Clone, Copy, Debug)]
pub(super) struct Ready {
    material: BindGroupId,
    /// Its vertices, its indices (none: not indexed), the mesh's streams its mask names, and its kind's own stream.
    buffers: streams::Sources,
    /// The record's stream mask (`DrawRecord::streams`): which of the mesh's streams the draw binds.
    mask: u16,
    instances: BindGroupId,
    /// Null: a direct draw.
    indirect: BufferId,
}

impl Ready {
    /// The commands the record adds at most to a device pass that has set `bound`.
    pub(super) fn commands(&self, bound: &Bound) -> usize {
        RECORD_COMMANDS
            + self.buffers.more_commands(self.mask)
            + usize::from(self.instances != bound.instances)
    }
}

/// The bytes of its instances' buffer an indirect draw binds as group 2's instance records (tasks F25b and F25c):
/// the byte its region starts at, and a length of 0, which is **to the buffer's end** (ruling R148). `None` for a
/// record that binds its instances' buffer whole: every direct draw, and an indirect draw of the packed records.
///
/// **Why a region.** The device draws an indirect draw's instances from 0 (WebGPU's `indirect-first-instance` is
/// optional and the core's device does not ask for it), so a record's `first_instance` reaches no indirect draw:
/// instance `i` of the draw reads record `i` of what group 2 binds. A kind whose indirect draws share one buffer
/// (the GPU instance cull: each draw's records are its region of the records kept, `layouts.md` section 19) therefore
/// names the region's first record in the draw record ([`kinds::Instances::Buffers`]' `first`, in records of
/// [`INSTANCE_STRIDE`] bytes), and the draw binds from it. A kind whose buffer is one record (the clusters', the
/// crowds': `first` 0) binds its buffer whole.
///
/// **Why to the buffer's end, and not the region's length.** The draw reads as many records as its indirect
/// arguments say, which are at most the region's (`instance_cull/kernels.rs` writes them); what the binding's
/// length adds is nothing the draw reads. Left out of the key, a region is found again by **where it starts**
/// alone: a frame whose regions changed size and not place makes no group, where the length in the key made one
/// for each. The regions start at multiples of 16 records, so a buffer has as many groups as it has such places
/// (`instance_cull::plan::starts_most`), whatever the frames list.
///
/// **A group a place, kept while the buffer lives** (`GpuContext::bind_group_kept`), not a dynamic offset: a frame
/// asks the device for a group only for a region that starts where none started before in the buffer's life, and
/// a camera that turns comes back to the places it left (`tests/instance_cull_turn.rs` counts it). The cache has
/// their share from `gpu::reserve` (`gpu::region_groups` says what it costs), so no frame grows it. A dynamic
/// offset would make one group a buffer and none ever after, but the entry is the family's own
/// (`instance_entries`), which every kind's group 2 layout starts with: it would be dynamic for every pipeline of
/// the scene passes, and every draw (the packed records' too) would set group 2 with an offset.
///
/// The region's first byte must be a multiple of the device's storage offset alignment
/// (`render_device::DYNAMIC_OFFSET_ALIGNMENT`, 256: the cull's regions start at a multiple of 16 records) and
/// inside the buffer (a region has room for a record at least): the device refuses a group that breaks either,
/// and the draw is left out, counted and said by the group's label, as any group the device refuses.
fn region_of(record: &DrawRecord) -> Option<(u64, u64)> {
    if record.indirect.is_none() || record.instance_buffers[0].is_none() {
        return None;
    }
    Some((u64::from(record.first_instance) * INSTANCE_STRIDE as u64, 0))
}

/// Finds what `record` (draw `at` of the frame's) draws with in a scene pass whose graph pass is `pass` and whose
/// view starts set `packed` as the instances' group: its mesh's buffers (or its kind's own), its material row's
/// group of what `variant`, the pipeline's it is drawn with, declares ([`group_of`]), its stream, the group of
/// its instances (the packed records', or one over the buffer its kind names and its kind's data, with the layout
/// of its kind, from the context's cache: `kinds::data`; an indirect draw's is over its region of that buffer,
/// [`region_of`]) and its indirect arguments. `None` leaves the draw out: a
/// mesh not committed yet or without a stream the record's mask names, a record of buffers of its kind's own that
/// names a mesh stream, a material row the device refused, an index range past the mesh's, a buffer the pass does
/// not have (one of its kind's data the record does not name is one), a kind whose data layout was refused.
pub(super) fn ready<D: Device>(
    scene: &SceneState,
    frame: &mut CoreFrame<'_, D>,
    pass: PassId,
    packed: BindGroupId,
    at: usize,
    record: &DrawRecord,
    variant: GeometryVariant,
) -> Option<Ready> {
    let (vertex, index, mesh_streams) = match record.geometry() {
        kinds::Geometry::Mesh { row, handle } => {
            let mesh = frame.geometry.get(row, handle)?;
            (
                mesh.vertex,
                Some((mesh.index, u64::from(mesh.index_bytes))),
                mesh.streams_of(record.streams)?,
            )
        }
        kinds::Geometry::Own { vertex, index } => {
            if record.streams & streams::VERTEX_BUFFERS != 0 {
                return None;
            }
            let targets = frame.graph.targets(pass)?;
            let vertex = scene.buffers.resolve(vertex, &targets)?.id;
            (
                vertex,
                scene
                    .buffers
                    .resolve(index, &targets)
                    .map(|index| (index.id, u64::MAX)),
                [streams::At::NONE; streams::MESH_STREAMS],
            )
        }
    };
    let material = group_of(scene, frame, at, record, variant);
    if material == BindGroupId::NULL {
        return None;
    }
    if let Some((_, bytes)) = index {
        let index_bytes = if record.index_u32 { 4 } else { 2 };
        let end = (u64::from(record.index_start) + u64::from(record.index_count)) * index_bytes;
        if end > bytes {
            return None;
        }
    }
    let mut ready = Ready {
        material,
        buffers: streams::Sources {
            vertex: streams::At::whole(vertex),
            index: index.map_or(streams::At::NONE, |(index, _)| streams::At::whole(index)),
            mesh: mesh_streams,
            own: streams::At::NONE,
        },
        mask: record.streams,
        instances: packed,
        indirect: BufferId::NULL,
    };
    // group 2 as the record's kind has it: the layout, and how many buffers of the kind's it binds
    let (layout, own) = scene.kind_groups.of(record.kind)?;
    if record.stream.is_none()
        && record.instance_buffers[0].is_none()
        && record.indirect.is_none()
        && own == 0
    {
        return Some(ready);
    }
    let targets = frame.graph.targets(pass)?;
    if !record.stream.is_none() {
        ready.buffers.own =
            streams::At::whole(scene.buffers.resolve(record.stream, &targets)?.id);
    }
    if !record.indirect.is_none() {
        ready.indirect = scene.buffers.resolve(record.indirect, &targets)?.id;
    }
    if !record.instance_buffers[0].is_none() || own != 0 {
        // the instances: the kind's own buffer, or the packed records' beside the kind's data
        let instances = if record.instance_buffers[0].is_none() {
            scene.instance_buffer?
        } else {
            scene
                .buffers
                .resolve(record.instance_buffers[0], &targets)?
        };
        let whole = |buffer: PooledBuffer, binding| BindEntry {
            binding,
            resource: BindingResource::Buffer {
                buffer: buffer.id,
                offset: 0,
                size: 0,
            },
            generation: buffer.generation,
        };
        let mut entries = [BindEntry::default(); 1 + data::MOST];
        let region = region_of(record);
        entries[0] = match region {
            // an indirect draw of a buffer of its kind's: from its region's first byte
            Some((offset, size)) => BindEntry {
                binding: bind::INSTANCES,
                resource: BindingResource::Buffer {
                    buffer: instances.id,
                    offset,
                    size,
                },
                generation: instances.generation,
            },
            None => whole(instances, bind::INSTANCES),
        };
        for (at, slot) in record.data[..own].iter().enumerate() {
            let buffer = scene.buffers.resolve(*slot, &targets)?;
            entries[1 + at] = whole(buffer, data::FIRST + at as u32);
        }
        let label = Label::new(keys::Pass::Gbuffer.name(), "instances", "kind");
        let entries = &entries[..1 + own];
        // a region's group is kept while its buffer lives: the frames come back to where it starts (`region_of`)
        let group = match region {
            Some(_) => frame.gpu.bind_group_kept(frame.device, label, layout, entries),
            None => frame.gpu.bind_group(frame.device, label, layout, entries),
        };
        // left out: counted, and the group said by its label (`GpuContext::take_refused`)
        ready.instances = group.map_err(|_| frame.pipelines.skip()).ok()?;
    }
    Some(ready)
}

/// Adds `record`'s draw with `pipeline` to a device pass's commands, setting only what differs from `bound`. Returns
/// the triangles an indirect draw states (0 for a direct one), for the pass to count once the device recorded it
/// (`passes::Drawn::indirect`).
pub(super) fn draw(
    commands: &mut Vec<PassCommand>,
    bound: &mut Bound,
    pipeline: PipelineId,
    record: &DrawRecord,
    ready: &Ready,
) -> u32 {
    if bound.pipeline != pipeline {
        commands.push(PassCommand::SetPipeline(pipeline));
        bound.pipeline = pipeline;
    }
    if bound.material != (record.material, ready.material) {
        commands.push(PassCommand::SetBindGroup {
            index: bind::GROUP_MATERIAL,
            group: ready.material,
            offset_first: record.material,
            offset_count: 1,
        });
        bound.material = (record.material, ready.material);
    }
    if bound.instances != ready.instances {
        commands.push(PassCommand::SetBindGroup {
            index: bind::GROUP_INSTANCES,
            group: ready.instances,
            offset_first: 0,
            offset_count: 0,
        });
        bound.instances = ready.instances;
    }
    streams::bind(
        commands,
        &mut bound.buffers,
        &ready.buffers,
        ready.mask,
        record.index_u32,
    );
    let indexed = !ready.buffers.index.is_none();
    commands.push(match (ready.indirect.is_null(), indexed) {
        (true, true) => PassCommand::DrawIndexed {
            first_index: record.index_start,
            index_count: record.index_count,
            base_vertex: record.base_vertex,
            first_instance: record.first_instance,
            instance_count: record.instances,
        },
        (true, false) => PassCommand::Draw {
            first_vertex: record.index_start,
            vertex_count: record.index_count,
            first_instance: record.first_instance,
            instance_count: record.instances,
        },
        (false, true) => PassCommand::DrawIndexedIndirect {
            buffer: ready.indirect,
            offset: u64::from(record.indirect_offset),
        },
        (false, false) => PassCommand::DrawIndirect {
            buffer: ready.indirect,
            offset: u64::from(record.indirect_offset),
        },
    });
    if ready.indirect.is_null() {
        0
    } else {
        record.triangles
    }
}

/// The vertex buffer of a key's `variant` and colour bytes (`colour`): its stride and its attributes, written into
/// `out`, and how many. The buffer is `render_abi`'s `mesh_vertex_layout`: 32-bit floats interleaved as the position,
/// the normal, one UV set and the colour, each present or not (the variant's `NORMAL` and `UV` are the mesh's own), so
/// the stride is the layout's whatever the variant reads; the colour (location 3) is an attribute only of a variant
/// with [`GeometryVariant::VERTEX_COLOR`], else its bytes are stepped over.
pub(super) fn vertex_layout(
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
/// back faces and culled the single-sided ground.) Both scene passes draw a variant with the same, so the colour pass's
/// fragments meet the depth the geometry pass wrote.
pub(super) fn raster(handed: u32, variant: GeometryVariant) -> (FrontFace, CullMode, &'static str) {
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
pub(super) fn feature(handed: u32) -> &'static str {
    match (handed & KEY_SPLIT != 0, handed & KEY_MIRRORED != 0) {
        (false, false) => "all",
        (false, true) => "mirrored",
        (true, false) => "split-plain",
        (true, true) => "split-mirrored",
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Which targets a camera draws into (task V1, ruling R85 of `docs/plans/2026-12-core-frame-cm2.md`).
// ---------------------------------------------------------------------------------------------------------------------

/// What one own-target set makes in the graph at most: its depth, the five G-buffer planes, its scene colour and its
/// finish; the decals' three planes, their packed texel and the three patches; and the light found on the screen before the colour pass: its layers, and the occlusion's
/// levels, trace, filter and history (this frame's and the last's); the volumes of its fog, and
/// its clouds; and its picture over the frames (`passes/temporal.rs`).
const SET_RESOURCES: usize = 21 + super::froxels::SET_TEXTURES + super::sky::SET_TEXTURES + super::temporal::SET_TEXTURES;

/// The own-target sets a frame has at most (task V1b): own set `k` is the graph's view `k` (its passes are declared
/// in it, [`OwnTargets::view`]), so as many as the graph has views beside the frame's own (`graph::MAX_VIEWS`, 16),
/// and as many as the GPU context's texture pool holds without growing (`gpu::TEXTURE_SLOTS`, 388)
/// beside the shared set, the shadow maps' names (`graph::names::SHADOW_FORMATS`), the lighting
/// group's (`lighting::POOL_TEXTURES`), the environment's, the sky's, and the kernel modules', the captures' and the mirrors'
/// (`lighting::KERNEL_TEXTURES`): six.
/// (The graph's own room for a frame's resources, `graph::MAX_RESOURCES`, was that same 64 until CM3's seam S0b widened
/// it to 256, and CM4 to 512, for the buffers the GPU-driven passes add; it no longer bounds the sets, and every set's
/// targets are textures.) A view the rule gives
/// its own targets past these draws into the shared ones, in its rectangle, as every view did before V1: over the
/// views before it, its background filled there.
pub(super) const MAX_OWN: usize = {
    let by_views = crate::graph::MAX_VIEWS as usize - 1;
    let shared = SET_RESOURCES + crate::graph::names::SHADOW_FORMATS.len() + POOL_TEXTURES + environment::POOL_TEXTURES
        + super::lighting::KERNEL_TEXTURES + super::sky::POOL_TEXTURES;
    let by_room = (crate::gpu::TEXTURE_SLOTS - shared) / SET_RESOURCES;
    if by_views < by_room {
        by_views
    } else {
        by_room
    }
};
/// The view rows the rule reads at most: the cull's (a view past it has no visibility bit either).
const RULE_VIEWS: usize = crate::cull::MAX_VIEWS as usize;
/// `View.kind`s that draw on a canvas in their rectangle: camera 0, scene view 2, preview 3 (a render texture's view, 1,
/// and a probe's, 4, draw into targets of their own). The tone map and present draw these; the rule reads these.
pub(super) const CANVAS_KINDS: [u8; 3] = [0, 2, 3];
/// `VIEW_KIND_PROBE`: a face of a reflection probe's picture (`passes/captures`), of which a frame has one.
const PROBE_KIND: u8 = 4;
/// `VIEW_KIND_TEXTURE`: a view drawn into a texture of its own size; of a core frame, what a mirror shows
/// (`passes/planar`).
pub(super) const MIRROR_KIND: u8 = 1;

/// The rule's answer for a frame ([`own_targets`]): each view row's set (0: the surface's shared targets; `k` in
/// `1..=MAX_OWN`: own set `k`) and each own set's size in pixels. Own set `k`'s targets are the shared names
/// (`graph::names`) in the graph's view `k` ([`OwnTargets::view`]): instances of their own, of the shared formats,
/// labelled `<pass>/target.<k>/<name>` (`depth`, `gbuffer.*`, `scene_colour`, `finish`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct OwnTargets {
    set: [u8; RULE_VIEWS],
    size: [[u32; 2]; MAX_OWN],
    /// The size each is shown at: `size`'s, or more where the anti-aliasing makes the picture larger than it was drawn.
    shown: [[u32; 2]; MAX_OWN],
    count: u8,
    /// The sets of the cameras, the first ones: those after them are the mirrors', then a probe's face.
    cameras: u8,
    /// The set of a probe's face, the last one; 0: the frame draws none.
    face: u8,
}

impl Default for OwnTargets {
    fn default() -> Self {
        OwnTargets {
            set: [0; RULE_VIEWS],
            size: [[0; 2]; MAX_OWN],
            shown: [[0; 2]; MAX_OWN],
            count: 0,
            cameras: 0,
            face: 0,
        }
    }
}

impl OwnTargets {
    /// View row `row`'s set: 0 for the shared targets, `k` (1 and up) for own set `k`.
    pub fn of(&self, row: u32) -> usize {
        self.set
            .get(row as usize)
            .map_or(0, |&set| usize::from(set))
    }

    /// The own sets this frame has: `1..=count()`.
    pub fn count(&self) -> usize {
        usize::from(self.count)
    }

    /// The size own set `k` is drawn at, in pixels: its view's rectangle's ([`view_pixels`]) in the size the canvas is
    /// drawn at.
    pub fn size(&self, k: usize) -> [u32; 2] {
        self.size[k - 1]
    }

    /// The size own set `k`'s finish has: its view's rectangle's on the canvas, where present shows it a texel a pixel.
    pub fn shown(&self, k: usize) -> [u32; 2] {
        self.shown[k - 1]
    }

    /// Adds a set for view row `row`, drawn and shown at these sizes.
    fn add(&mut self, row: usize, size: [u32; 2], shown: [u32; 2]) {
        (self.size[self.count()], self.shown[self.count()]) = (size, shown);
        self.count += 1;
        self.set[row] = self.count;
    }

    /// Whether own set `k` is a probe's face or a mirror's picture: light to be copied, that is not tone-mapped and that
    /// nothing presents.
    pub fn is_face(&self, k: usize) -> bool {
        k > usize::from(self.cameras)
    }

    /// Whether own set `k` is what a mirror shows (`passes/planar`).
    pub fn is_mirror(&self, k: usize) -> bool {
        self.is_face(k) && k != usize::from(self.face)
    }

    /// The graph's view own set `k` is (`PassBuilder::view`, `PassBuilder::access_view`): `k`.
    pub fn view(k: usize) -> u16 {
        k as u16
    }
}

/// Whether two rectangles in pixels (x, y, width, height) share a pixel. Rectangles that only touch (split screen's
/// shared edge, which `view_pixels` rounds once for both) do not.
fn overlap(a: [u32; 4], b: [u32; 4]) -> bool {
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
}

/// **The rule, in one place** (task V1, ruling R85): a canvas view ([`CANVAS_KINDS`]) whose rectangle in pixels shares
/// a pixel with an earlier canvas view's, in row order (the cameras' order: depth, then the World's), gets targets of
/// its own (up to [`MAX_OWN`] sets), the size of that rectangle ([`view_pixels`]) in the `drawn` size; every other view draws into the
/// surface's shared targets in its rectangle. So
/// split screen and disjoint insets cost nothing more, and a picture-in-picture, a mirror or a minimap drawn over the
/// main view gets its own depth, G-buffer, scene colour and finish, which present composes over the views before it.
/// The first view always shares. Babylon's path gives every camera targets of its own (`geometryPasses.ts` 65-73,
/// `frameGraph.ts` 6-7); Unity and Unreal share one set of screen targets among a frame's cameras and draw a camera
/// that stacks over another into a target of its own (Unity's camera stack, Unreal's scene captures and split-screen
/// views in one family), so overlap is where an own target changes the picture and the only place it is paid for.
/// Decided from the rectangles alone, by every pass that needs it, the same way: no host column. Allocates nothing.
///
/// **A probe's face** (the first view of [`PROBE_KIND`]; task D13b) has a set of `sides`, the view's own size, whatever
/// is on the canvas: the last set, so that the cameras' keep their numbers, and theirs are one fewer in that frame.
///
/// **A mirror's picture** (each view of [`MIRROR_KIND`]; task D13c) has a set of its view's own size too, after the
/// cameras' and before the face's, while there is one left: the host asks for no more mirrors than there are.
pub(super) fn own_sets(
    kinds: &[u8],
    rects: &[[f32; 4]],
    sides: &[[u32; 2]],
    size: [u32; 2],
    drawn: [u32; 2],
) -> OwnTargets {
    let mut out = OwnTargets::default();
    let mut seen = [[0u32; 4]; RULE_VIEWS];
    let mut seen_count = 0;
    let rows = kinds.len().min(rects.len()).min(sides.len()).min(RULE_VIEWS);
    let face = (0..rows).find(|&row| kinds[row] == PROBE_KIND && !sides[row].contains(&0));
    let most = MAX_OWN - usize::from(face.is_some());
    for row in 0..rows {
        if !CANVAS_KINDS.contains(&kinds[row]) {
            continue;
        }
        let Some(rect) = view_pixels(rects[row], size) else {
            continue;
        };
        let overlaps = seen[..seen_count]
            .iter()
            .any(|&earlier| overlap(earlier, rect));
        if overlaps && out.count() < most {
            // (one too small to have a pixel of its own is drawn a pixel large)
            let [width, height] = view_pixels(rects[row], drawn).map_or([1; 2], |[_, _, width, height]| [width, height]);
            out.add(row, [width, height], [rect[2], rect[3]]);
        }
        seen[seen_count] = rect;
        seen_count += 1;
    }
    out.cameras = out.count;
    for row in (0..rows).filter(|&row| kinds[row] == MIRROR_KIND && !sides[row].contains(&0)) {
        if out.count() < most {
            out.add(row, sides[row], sides[row]);
        }
    }
    if let Some(row) = face {
        out.add(row, sides[row], sides[row]);
        out.face = out.count;
    }
    out
}

/// [`own_sets`] over the frame's view rows (`View.kind`, `View.rect`; the frame's `view_count` of them) on `graph`'s
/// surface. Nothing (every view shares) before a plan has published the views, or with no surface size.
pub(super) fn own_targets(frame: &FrameContext, graph: &GraphState) -> OwnTargets {
    let size = graph.surface_size();
    if size.contains(&0) {
        return OwnTargets::default();
    }
    let views = frame.scene.views();
    let rows = usize::from(frame.settings.view_count).min(frame.scene.rows(View::DESC.id) as usize);
    // SAFETY: inside `execute_frame`, after the plan that published the view table and before the next
    // `frame_begin`; the passes only read it.
    let (kinds, rects, widths, heights) = unsafe {
        (views.column(View::kind), views.column(View::rect), views.column(View::width), views.column(View::height))
    };
    let rows = rows.min(kinds.len()).min(rects.len());
    let mut sides = [[0; 2]; RULE_VIEWS];
    for (side, (&width, &height)) in sides.iter_mut().zip(widths.iter().zip(heights)).take(rows) {
        *side = [u32::from(width), u32::from(height)];
    }
    own_sets(&kinds[..rows], &rects[..rows], &sides, size, graph.internal_size())
}

#[cfg(test)]
mod own_target_tests {
    use super::{OwnTargets, MAX_OWN, MIRROR_KIND, PROBE_KIND, SET_RESOURCES};
    use alloc::{vec, vec::Vec};

    const WHOLE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];
    const LEFT: [f32; 4] = [0.0, 0.0, 0.5, 1.0];
    const RIGHT: [f32; 4] = [0.5, 0.0, 0.5, 1.0];
    /// The top right quarter's inner half: 160 × 90 at (400, 45) on 640 × 360.
    const INSET: [f32; 4] = [0.625, 0.5, 0.25, 0.25];

    /// The rule over views as large as the canvas.
    fn own_sets(kinds: &[u8], rects: &[[f32; 4]], size: [u32; 2]) -> OwnTargets {
        super::own_sets(kinds, rects, &vec![size; kinds.len()], size, size)
    }

    fn sets(t: &OwnTargets, rows: u32) -> Vec<usize> {
        (0..rows).map(|row| t.of(row)).collect()
    }

    #[test]
    fn a_set_drawn_smaller_than_the_canvas_is_shown_at_its_rectangles_size() {
        let sides = [[640, 360], [160, 90], [256, 128]];
        let t = super::own_sets(&[0, 0, MIRROR_KIND], &[WHOLE, INSET, WHOLE], &sides, [640, 360], [426, 240]);
        assert_eq!(([1, 2].map(|k| t.size(k)), [1, 2].map(|k| t.shown(k))), ([[107, 60], [256, 128]], [[160, 90], [256, 128]]));
    }

    #[test]
    fn disjoint_rectangles_share_and_split_screens_edge_is_no_overlap() {
        for size in [[640, 360], [641, 361]] {
            let t = own_sets(&[0, 0], &[LEFT, RIGHT], size);
            assert_eq!(sets(&t, 2), [0, 0], "{size:?}");
            assert_eq!(t.count(), 0);
        }
        let quarters = [
            [0.0, 0.0, 0.5, 0.5],
            [0.5, 0.0, 0.5, 0.5],
            [0.0, 0.5, 0.5, 0.5],
            [0.5, 0.5, 0.5, 0.5],
        ];
        assert_eq!(own_sets(&[0; 4], &quarters, [641, 361]).count(), 0);
    }

    #[test]
    fn a_view_over_an_earlier_one_gets_its_own_set_of_its_rectangles_size() {
        let t = own_sets(&[0, 0], &[WHOLE, INSET], [640, 360]);
        assert_eq!(sets(&t, 2), [0, 1]);
        assert_eq!(t.count(), 1);
        assert_eq!(t.size(1), [160, 90]);
        // the order is the rows': a whole view after the inset is the one over an earlier view
        let t = own_sets(&[0, 0], &[INSET, WHOLE], [640, 360]);
        assert_eq!(sets(&t, 2), [0, 1]);
        assert_eq!(t.size(1), [640, 360]);
    }

    #[test]
    fn three_stacked_views_each_get_a_set_and_a_disjoint_later_view_shares() {
        let t = own_sets(
            &[0, 0, 0, 0],
            &[
                LEFT,
                [0.1, 0.1, 0.3, 0.3],
                [0.2, 0.2, 0.1, 0.1],
                [0.75, 0.0, 0.25, 0.25],
            ],
            [640, 360],
        );
        assert_eq!(sets(&t, 4), [0, 1, 2, 0]);
        assert_eq!(t.size(1), [192, 108]);
        assert_eq!(t.size(2), [64, 36]);
    }

    #[test]
    fn only_canvas_views_count_and_past_the_sets_a_view_shares() {
        // a render texture's view (1) over the camera is no canvas view; a scene view (2) and a preview (3) are
        let t = own_sets(&[0, 1, 2, 3], &[WHOLE; 4], [640, 360]);
        assert_eq!(sets(&t, 4), [0, 3, 1, 2]);
        // a view with no pixel is no view
        let t = own_sets(
            &[0, 0, 0],
            &[[0.25, 0.25, 0.0, 0.5], WHOLE, INSET],
            [640, 360],
        );
        assert_eq!(sets(&t, 3), [0, 0, 1]);
        let t = own_sets(&[0; MAX_OWN + 2], &[WHOLE; MAX_OWN + 2], [64, 64]);
        let mut want: Vec<usize> = (0..=MAX_OWN).collect();
        want.push(0);
        assert_eq!(sets(&t, MAX_OWN as u32 + 2), want);
    }

    #[test]
    fn a_probes_face_has_the_last_set_of_its_own_size_and_the_cameras_keep_their_numbers() {
        let sides = [[640, 360], [128, 128], [640, 360], [64, 64]];
        let kinds = [0, PROBE_KIND, 0, PROBE_KIND];
        let t = super::own_sets(&kinds, &[WHOLE; 4], &sides, [640, 360], [640, 360]);
        assert_eq!(sets(&t, 4), [0, 2, 1, 0], "one face a frame");
        assert_eq!((t.count(), t.size(1), t.size(2)), (2, [640, 360], [128, 128]));
        assert_eq!([0, 1, 2].map(|k| t.is_face(k)), [false, false, true]);
        // the only camera's frame
        let t = super::own_sets(&kinds[..2], &[WHOLE; 2], &sides, [640, 360], [640, 360]);
        assert_eq!((sets(&t, 2), t.is_face(1)), (vec![0, 1], true));
        // more cameras over one another than there are sets: the face still has its own
        let mut kinds = [0; MAX_OWN + 2];
        kinds[MAX_OWN + 1] = PROBE_KIND;
        let t = own_sets(&kinds, &[WHOLE; MAX_OWN + 2], [64, 64]);
        let mut want: Vec<usize> = (0..MAX_OWN).collect();
        want.extend([0, MAX_OWN]);
        assert_eq!(sets(&t, MAX_OWN as u32 + 2), want);
        // mirrors stand between them, each of its own size, and take what is left
        let sides = [[640, 360], [320, 180], [128, 128], [160, 90], [640, 360]];
        let kinds = [0, MIRROR_KIND, PROBE_KIND, MIRROR_KIND, 0];
        let t = super::own_sets(&kinds, &[WHOLE; 5], &sides, [640, 360], [640, 360]);
        assert_eq!(sets(&t, 5), [0, 2, 4, 3, 1]);
        assert_eq!([2, 3, 4].map(|k| t.size(k)), [[320, 180], [160, 90], [128, 128]]);
        assert_eq!([0, 1, 2, 3, 4].map(|k| t.is_face(k)), [false, false, true, true, true]);
        assert_eq!([0, 1, 2, 3, 4].map(|k| t.is_mirror(k)), [false, false, true, true, false]);
        let mut kinds = [MIRROR_KIND; MAX_OWN + 2];
        (kinds[0], kinds[MAX_OWN + 1]) = (0, PROBE_KIND);
        let t = own_sets(&kinds, &[WHOLE; MAX_OWN + 2], [64, 64]);
        let mut want: Vec<usize> = (0..MAX_OWN).collect();
        want.extend([0, MAX_OWN]);
        assert_eq!(sets(&t, MAX_OWN as u32 + 2), want);
        // a face of no size is none
        let t = super::own_sets(&[0, PROBE_KIND], &[WHOLE; 2], &[[64, 64], [0, 0]], [64, 64], [64, 64]);
        assert_eq!((t.count(), t.is_face(0)), (0, false));
    }

    #[test]
    fn six_stacked_views_each_but_the_first_get_a_set_of_their_texture_size() {
        // V1b: past V1's four, every view over an earlier one has its own set
        let rects: Vec<[f32; 4]> = (0..6)
            .map(|at| {
                let inset = 0.05 * at as f32;
                [inset, inset, 1.0 - 2.0 * inset, 1.0 - 2.0 * inset]
            })
            .collect();
        let t = own_sets(&[0; 6], &rects, [1280, 720]);
        assert_eq!(sets(&t, 6), [0, 1, 2, 3, 4, 5]);
        assert_eq!(t.count(), 5);
        // 0.8 × 1280 = 1024, 0.8 × 720 = 576; 0.5 × 1280, 0.5 × 720
        assert_eq!(t.size(2), [1024, 576]);
        assert_eq!(t.size(5), [640, 360]);
        // a set is its rectangle's size on the canvas, edges rounded: the cameras3d fixture's inset (Babylon's texture is
        // 410 × 245, stretched over 409 × 244 pixels)
        let t = own_sets(
            &[0, 0],
            &[[0.0, 0.0, 1.0, 1.0], [0.66, 0.62, 0.32, 0.34]],
            [1280, 720],
        );
        assert_eq!(t.size(1), [409, 245]);
    }

    #[test]
    fn an_own_set_is_the_graphs_view_of_its_number_and_the_sets_fit_the_graphs_room() {
        for k in 1..=MAX_OWN {
            assert_eq!(usize::from(OwnTargets::view(k)), k);
        }
        assert!(MAX_OWN < usize::from(crate::graph::MAX_VIEWS));
        assert!(
            (MAX_OWN + 1) * SET_RESOURCES + crate::graph::names::SHADOW_FORMATS.len()
                <= crate::graph::MAX_RESOURCES
        );
        assert_eq!(MAX_OWN, 6);
    }
}

#[cfg(test)]
mod tests {
    use super::{eye_of, vertex_layout};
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
