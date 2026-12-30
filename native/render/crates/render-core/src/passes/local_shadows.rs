//! The core frame's local shadow maps (tasks C7a and D9s; design row C7a of `docs/design/0827-render-core/core-frame.md`
//! §5; rulings R162 and R107): each shadowed spot light's map into the frame graph's `shadow.spot` and each shadowed
//! point light's six faces into `shadow.point`, **one array a kind, true projected depth in both** (`Depth32Float`),
//! from the plan's shadow rows, with the point faces' cache; and the records the lit passes read them by
//! (`names::LIGHT_SHADOWS`, [`record`]).
//!
//! # The rows (the contract at the head of `passes/shadows.rs`; `layouts.md` section 11)
//!
//! Task F8 (`render_plan::shadows`) writes, after the cascades, a cascade view row for each local light's view: one
//! a spot light (`cascade_flags::LOCAL_SPOT`), six a point light (`LOCAL_POINT`, a face each in WebGPU's order of a
//! cube's layers, +X, -X, +Y, -Y, +Z, -Z), each with its matrix (near 0.05 m, far the light's range), the map size of
//! its kind, the Light's two biases, `min_z` and `max_z` the depth range, and `light_pos` the light's place; and pass
//! rows `graph_target` `SHADOW_TARGET_SPOT` (kind 3, `LOCAL_SPOT`, always `which` all: a spot map keeps no cache layer)
//! or `SHADOW_TARGET_POINT` (kind 4, `LOCAL_POINT_FACE`, still or moving, and kinds 5 `CACHE_RESTORE` and 6
//! `CACHE_SAVE` between them), `target_layer` the layer of the light's map (its place among the frame's spot or point
//! lights, times six for a point light, plus the face), `source_layer` the cache layer (the same layer of
//! `shadow.point.saved`), `load_mask` bit 0 on a moving pass. The casters stage builds each kind 3 and kind 4 row's
//! ranges as it builds a cascade's (`casters::cascades::build`, over the view's frustum planes, no size rule).
//!
//! # What this pass does
//!
//! **The graph** ([`setup`]), in `Phase::Shadows` (after the cascade pass's): a first graph pass makes the frame's
//! arrays and its records' buffer (persistent, so what they hold survives a frame that draws none of it); then one
//! graph pass a row, in row order.
//! - a **spot row** draws its light's layer (below, "Where a light is") of `shadow.spot`, cleared to the far depth (1);
//! - a **point row** draws its face's layer of `shadow.point`, cleared the same way; a moving row (`load_mask` bit 0)
//!   loads the layer (what the restore or the still pass left) and draws the movers over it **by the depth test
//!   alone**: the restored depth is the still casters' own, so the nearer of the two stays;
//! - a **restore** copies the face's layer of `shadow.point.saved` into the same layer of `shadow.point`; a **save**
//!   copies the other way ([`graph::copy`], `Device::texture_copy`, ruling R80: WebGPU copies a depth texture only by
//!   whole subresource, which a layer is).
//!
//! A tier change, another number of lights of a kind or a new device remakes that kind's array (the graph's rule) and
//! loses what it held; the plan's cache starts again on the same frame (its signature holds the tier, each shadowed
//! light's row and kind, and the device). A frame with no local view declares nothing, and the arrays go.
//!
//! **Sizes.** Every map of a kind is the tier's size: half the tier's shadow map size for a spot map, a quarter for a
//! point face, at least 256 (`CascadeView.map_size`, the same in every row of a kind). **A light that asks for a size
//! of its own (`Light.shadow_size_log2`) is drawn at the tier's size, and said** ("Limits"): one array a kind is one
//! binding a kind, and no `Light` of the engine asks (`lightRows.ts` writes 0).
//!
//! **Memory**, in bytes, of `n` lights of maps `s` wide: `4 n s²` for spots; `2 · 6 · 4 n s²` for points (the faces and
//! their cache). By tier (map size 512, 1024, 2048, 4096), MiB:
//!
//! | lights | spots 256 | 512 | 1024 | 2048 | points 256 | 256 | 512 | 1024 |
//! |---|---|---|---|---|---|---|---|---|
//! | 4 | 1 | 4 | 16 | 64 | 12 | 12 | 48 | 192 |
//! | 16 | 4 | 16 | 64 | 256 | 48 | 48 | 192 | 768 |
//! | 64 | 16 | 64 | 256 | 1024 | 126 (42 lights) | 126 (42) | 504 (42) | 2016 (42) |
//!
//! **Where a light is** ([`place_views`]): the frame's local view rows in row order (the plan writes them in light row
//! order, a point light's six faces together); the `k`-th spot light has layer `k` of `shadow.spot`, the `k`-th point
//! light cube `k` (layers `6k` to `6k + 5`) of `shadow.point`. Placement is a function of what the plan's signature
//! holds, so a light keeps its layer while the plan keeps its faces.
//!
//! **Limits, named and counted, never silent.** A kind's array holds [`names::LOCAL_LAYERS`] layers (256: every device's
//! `maxTextureArrayLayers`), so 256 spot lights or 42 point lights; a light past it has no map (its faces are told to
//! the plan to forget every frame, so none is ever kept as drawn; its record is none, so it is lit without shadows).
//! Such a light, and one that asks for a size of its own, is posted to the error ring the first frame it is limited
//! (again after a frame it was not): code `Status::MemoryRefused`, `text_id` [`LIMIT_LEFT_OUT`] or [`LIMIT_SIZE`],
//! `arg` the light's row: one record a light, so the records count them.
//!
//! **Room.** A row is a graph pass and the graph holds [`graph::MAX_PASSES`] a frame (`passes/shadows.rs`' notes,
//! "Room"): the pass declares whole faces (a face's rows, its save and restore with them, or none) in row order (the
//! plan's light order) while they fit in what the cascade pass left beside the passes after this one and the pass that
//! makes the arrays; the cascade pass leaves it at least its rows or half the room. A face left out is told to the plan
//! (`ShadowPlanner::forget_local`, in [`execute`]) as one drawn without its casters is, so it is never kept as drawn
//! and is drawn on a later frame, once the faces drawn before it are kept.
//!
//! **Executing** ([`execute`]): one encoder, the rows in order; a draw row's draws are the casters stage's ranges for
//! the row, each submesh whose material casts and is opaque or a cutout, as the cascade pass draws them (cutouts
//! alpha-tested with their base colour texture, two-sided materials uncull, a range of both handednesses drawn twice,
//! `FLIP_Y`'s winding), with the local caster shader (`native/render/shaders/local_caster.wgsl`, [`key`]).
//!
//! **What each map holds**: the clip depth of `view_projection` (the plan's), **with no bias**: what keeps a surface
//! from shadowing itself is done where the map is read, in world units (`shaders/lighting/local_shadows.wgsl`'s head
//! has the rule). Depth only, tested less-or-equal, no clamp; back faces culled unless the material is two-sided. A
//! spot map is drawn upside down as every render target of the engine's (`FLIP_Y`: the winding turns); a point light's
//! face is drawn upright on the world's axes, which is how a cube lookup reads it: the texel WebGPU's cube lookup reads
//! for a direction is the texel the face's matrix draws that direction to (`render_plan::shadows`, `POINT_FACES`;
//! `render-shader/tests/local_shadows.rs` proves it).
//!
//! **Timing.** A draw row's first render pass is timed under `PASS_NAME_SHADOW_FIRST + i`, `i` the light's place among
//! the frame's shadowed lights (every light a cascade view row names, cascaded or local) in light row order, as the
//! cascade pass counts them; the last name takes the lights past `SHADOW_MOST`. Copies are not timed.
//!
//! **What this pass tells the plan** ([`execute`]): the faces its cache must not keep
//! (`ShadowPlanner::forget_local`): a face drawn on a clear with some of its casters skipped (a pipeline or a
//! cutout's texture not ready, a mesh not committed, no room), as Babylon's map draws such a face again; a face restored
//! from a cache array that does not hold what was saved (made again); every face the frame drew or restored when the
//! device refused it.
//!
//! **What it tells the lights** ([`record_of`]): the record of a light's map, plus one; 0 for a light with none.
//!
//! **Left out:** a blended surface's depth prepass casters (Babylon's soft transparent shadow) and `SHADOW_MOVES`
//! materials are not drawn (their shaders are the host's), the latter unless the row names the code that moves it
//! (`kinds/mesh.rs`, "What casts").
//!
//! **Memory.** [`reserve`] sizes every list; `setup` and `execute` allocate nothing on the core's heap.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{
    cascade_flags, caster_key, gpu, pass_kind, pass_name, shadow_target,
};
use render_abi::{
    Capacities, CascadeView, Instance, Light, Material, Pass, Status,
};
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, CompareFunction, DepthLoad, DepthState, Device,
    PassCommand, RenderPassDesc, RenderPipelineDesc, SamplerBinding, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension, Topology, VertexBufferLayout, VertexStep,
};

use super::kinds::Run;
use super::caster_draws;
use super::shader_key::{self, Of};
use super::kinds::tables::{self, CasterTables};
use super::kinds::{self, DrawRecord, End, Kinds};
use super::scene::{bytes_of, draws_of, fill, room};
use super::shadows::clear_layers;
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{self, names, BufferDecl, GraphState, PassId, PassWork, Phase, Subresource};
use crate::pipeline::keys::{self, KeyTable};
use crate::pipeline::{PipelineSource, Pipelines, NO_SLOT};
use crate::results::{short, SaidIn};
use crate::FrameContext;

// The cascade pass's caster key and raster rules, the same file compiled into this pass (the cascade pass keeps its
// own copy private): a local map's draws are the cascades' with a perspective view, less a bit ([`key`]).
#[allow(dead_code)]
#[path = "shadows/caster.rs"]
mod caster;
mod key;
mod record;

/// The local caster shader, built in.
const LOCAL_CASTER: &str = include_str!("../../../../shaders/local_caster.wgsl");

/// The pass's name: its graph passes', its labels' first part.
const NAME: &str = keys::Pass::LocalShadows.name();
/// The render passes and the encoder, as the device labels them.
const SPOT_LABEL: &str = "localShadows/casters/spot";
const POINT_LABEL: &str = "localShadows/casters/point";
const ENCODER_LABEL: &str = "localShadows/casters/maps";
/// A new array's layer cleared with nothing drawn (`shadows::clear`), as the device labels it.
const CLEAR_SPOT_LABEL: &str = "localShadows/clear/spot";
const CLEAR_POINT_LABEL: &str = "localShadows/clear/point";
/// What a drawn layer's depth is cleared to: the far depth (depth 0 to 1, tested less-or-equal).
const CLEAR_DEPTH: f32 = 1.0;
/// The bytes between two rows of a uniform buffer read at an offset (WebGPU's `minUniformBufferOffsetAlignment`).
const UNIFORM_STRIDE: u32 = 256;
/// The commands one device pass takes; a row with more is drawn in several, the later ones loading.
const COMMANDS: usize = 4096;
/// The full keys the pass's table has room for before it grows (a frame that asks for a new pipeline).
const KEYS_ROOM: usize = 256;
/// `Pass.load_mask`'s bit 0: 1 loads what the layer holds, 0 clears it.
const LOAD: u8 = 1;
/// A point light's faces.
const FACES: u32 = 6;
/// A view row no light's map is placed for ([`place_views`]).
const NO_PLACE: u32 = u32::MAX;
/// The error ring's severity for a pass's report (as the cascade pass's).
const ERROR_SEVERITY_PASS: u8 = 1;
/// `Error.text_id` of a light that asks for a map size of its own and is drawn at the tier's.
const LIMIT_SIZE: u32 = 1;
/// `Error.text_id` of a light left without a map (its kind's array is full).
const LIMIT_LEFT_OUT: u32 = 2;

/// What a row does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Work {
    /// A save or a restore of a point face: the graph's copy.
    Copy,
    /// A spot light's map.
    Spot,
    /// A point light's face.
    Point,
}

/// What a [`Step`] leaves in its layer that the plan's cache keeps from frame to frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kept {
    /// Nothing the cache counts on (a moving pass, drawn again each frame; a save).
    Nothing,
    /// The layer's casters, drawn on a cleared layer.
    Drawn,
    /// The layer restored from its save.
    Restored,
}

/// One row the frame performs, in row order.
#[derive(Clone, Copy, Debug)]
struct Step {
    pass: PassId,
    work: Work,
    /// A draw row: its draws, `draws[first..first + count]`, its uniform record's row and its timing's name.
    first: u32,
    count: u32,
    uniform: u32,
    name: u32,
    /// The light's row and the face (0 for a spot light): what the plan forgets.
    light: u32,
    face: u8,
    /// The layer of its kind's array it draws or copies into ([`place_views`]).
    layer: u32,
    kept: Kept,
    /// Some of its draws had no room in the frame's list.
    full: bool,
}

/// The frame's arrays, a spot light's and a point light's ([`Work::place`]): the layers each holds (0: not declared)
/// and how wide its maps are.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Arrays {
    layers: [u32; 2],
    size: [u32; 2],
}

/// What the pass keeps on the device: its buffers and the bytes each holds.
#[derive(Clone, Copy, Debug, Default)]
struct Buffers {
    views: Option<PooledBuffer>,
    materials: Option<PooledBuffer>,
    worlds: Option<PooledBuffer>,
    fades: Option<PooledBuffer>,
    held: [u64; 4],
}

/// The pass's state across frames.
#[derive(Debug)]
pub struct LocalShadowsState {
    /// What the buffers hold at most, from the last `reserve`: uniform rows, material rows, instances.
    want: [u32; 3],
    /// The device the layouts and buffers are of; 0 before the first.
    epoch: u32,
    /// The layouts made so far (wrapping inside [`key::GENERATIONS`], never 0 after the first): the keys' generation.
    generation: u32,
    /// The view's, the material's and the instances'.
    layouts: [BindGroupLayoutId; 3],
    /// Group 2 of the kinds with data of their own (`kinds::data`): the worlds and the fades, then the kind's
    /// buffers. Made with the layouts above, so of the same generation.
    kind_groups: kinds::data::Groups,
    /// Group 1 of the kinds whose draws bind a texture of their own as a 2D array (`kinds::arrays`): the
    /// material's entries with those slots as arrays. Likewise.
    array_groups: kinds::arrays::Groups,
    /// What binds a material row's own block and textures (seam S0h; `caster_draws::Own`).
    own: caster_draws::Own,
    buffers: Buffers,

    steps: Vec<Step>,
    /// The rows' casters (the kinds' records, `passes/kinds`), each one's pipeline slot in the manager ([`NO_SLOT`]
    /// before the layouts are on the device), and the kinds' own buffers the records name.
    draws: Vec<DrawRecord>,
    slots: Vec<u32>,
    kind_buffers: kinds::Buffers,
    /// The draws this frame's list had no room for (said by `Results::push_short`).
    draws_left_out: u32,
    /// The full keys asked for so far (`pipeline::keys`: a key's number names one of these).
    keys: KeyTable,
    /// The last key asked for and its slot.
    asked: (u32, u32),
    /// The last key the other side of whose crossfade was asked for, as once a run.
    asked_beside: u32,
    /// The draw rows' uniform records (`gpu::CascadeUniforms`), a row each.
    uniforms: Vec<u8>,
    uniform_rows: u32,
    /// The cutout materials' records (`gpu::CasterMaterial`) at their row's place, the rows written this frame and
    /// the frame each was last written in.
    materials: Vec<u8>,
    material_frame: Vec<u32>,
    material_low: u32,
    material_high: u32,
    /// Counts setups, never 0 after the first.
    serial: u32,
    /// The setup whose records were uploaded (`serial` then), and the groups the upload gave (none: the device
    /// refused something): once a frame, whichever run of the pass comes first (a kind's pass may sit between two
    /// of its rows), as `scene::prepare` is.
    uploaded: u32,
    groups: Option<[BindGroupId; 3]>,
    /// The instances the frame's rows draw: from `instance_base`, `instance_count` of them.
    instance_base: u32,
    instance_count: u32,
    commands: Vec<PassCommand>,
    /// The faces (light row, face) whose rows `setup` left out of the graph this frame for want of room (the module's
    /// notes, "Room"): what `execute` tells the plan to forget.
    deferred: Vec<(u32, u8)>,
    /// The arrays this frame declares: on an array's first frame `execute` clears each layer its draws do not
    /// (`shadows::clear`: a layer never drawn reads as lit).
    arrays: Arrays,
    /// Each cascade view row's layer of its kind's array ([`place_views`]), or [`NO_PLACE`].
    places: Vec<u32>,
    /// The frame's records ([`record`]), a light with a map each, and the ones the graph's buffer holds.
    records: Vec<u32>,
    sent: Vec<u32>,
    /// A light row's record plus one, 0 for a light with no map this frame ([`record_of`]).
    record_at: Vec<u32>,
    /// The lights the frame's placement limited (the module's notes, "Limits"): (light row, `LIMIT_*`).
    limited: Vec<(u32, u32)>,
    /// A light row's `LIMIT_*` bits already posted, and the setup it was last limited in.
    said: Vec<u8>,
    seen: Vec<u32>,
    /// The host's World `said` is of.
    said_in: SaidIn,
}

impl Default for LocalShadowsState {
    fn default() -> Self {
        LocalShadowsState {
            want: [1; 3],
            epoch: 0,
            generation: 0,
            layouts: [BindGroupLayoutId::NULL; 3],
            kind_groups: kinds::data::Groups::default(),
            array_groups: kinds::arrays::Groups::default(),
            own: caster_draws::Own::default(),
            buffers: Buffers::default(),
            steps: Vec::new(),
            draws: Vec::new(),
            slots: Vec::new(),
            kind_buffers: kinds::Buffers::default(),
            draws_left_out: 0,
            keys: KeyTable::default(),
            asked: (u32::MAX, NO_SLOT),
            asked_beside: u32::MAX,
            uniforms: Vec::new(),
            uniform_rows: 0,
            materials: Vec::new(),
            material_frame: Vec::new(),
            material_low: 0,
            material_high: 0,
            serial: 0,
            uploaded: 0,
            groups: None,
            instance_base: 0,
            instance_count: 0,
            commands: Vec::new(),
            deferred: Vec::new(),
            arrays: Arrays::default(),
            places: Vec::new(),
            records: Vec::new(),
            sent: Vec::new(),
            record_at: Vec::new(),
            limited: Vec::new(),
            said: Vec::new(),
            seen: Vec::new(),
            said_in: SaidIn::default(),
        }
    }
}

/// Grows the pass's scratch to `capacities`: called from `frame_begin` (`super::reserve`), the only place the pass
/// allocates.
pub fn reserve(state: &mut LocalShadowsState, capacities: &Capacities) -> Status {
    let passes = capacities.passes.max(1);
    let materials = capacities.materials.max(1);
    let lights = capacities.lights.max(1) as usize;
    state.want = [passes, materials, capacities.instances.max(1)];
    let fits = room(&mut state.steps, passes as usize)
        && room(&mut state.deferred, passes as usize)
        && room(&mut state.draws, draws_of(capacities))
        && room(&mut state.slots, draws_of(capacities))
        && state.kind_buffers.reserve()
        && state.keys.reserve(KEYS_ROOM)
        && fill(&mut state.uniforms, (passes * UNIFORM_STRIDE) as usize, 0)
        && fill(
            &mut state.materials,
            (materials * UNIFORM_STRIDE) as usize,
            0,
        )
        && fill(&mut state.material_frame, materials as usize, 0)
        && room(&mut state.commands, COMMANDS)
        && fill(
            &mut state.places,
            capacities.cascades.max(1) as usize,
            NO_PLACE,
        )
        && room(&mut state.records, lights * record::WORDS)
        && room(&mut state.sent, lights * record::WORDS)
        && fill(&mut state.record_at, lights, 0)
        && room(&mut state.limited, 2 * lights)
        && fill(&mut state.said, lights, 0)
        && fill(&mut state.seen, lights, 0);
    if fits {
        Status::Ok
    } else {
        Status::MemoryRefused
    }
}

/// The columns the pass reads, for the rows the frame holds.
struct Columns<'a> {
    pass_kind: &'a [u8],
    pass_view: &'a [u16],
    pass_target: &'a [u8],
    pass_target_layer: &'a [u16],
    pass_load: &'a [u8],
    view_light: &'a [u32],
    view_flags: &'a [u16],
    view_map_size: &'a [u16],
    view_projection: &'a [[f32; 16]],
    view_depth_bias: &'a [f32],
    view_normal_bias: &'a [f32],
    view_max_z: &'a [f32],
    view_light_pos: &'a [[f32; 4]],
    material_cutoff: &'a [f32],
    material_uv: &'a [[f32; 4]],
    material_rotation: &'a [f32],
    light_filter: &'a [u8],
    light_params: &'a [[f32; 4]],
    light_source: &'a [f32],
    light_size: &'a [u8],
}

/// The scene's accessors the columns are taken from, and the frame's pass and cascade view rows (the larger of the
/// host's and the plan's counts).
struct Rows {
    passes: Pass,
    views: CascadeView,
    materials: Material,
    lights: Light,
    pass_rows: usize,
    view_rows: usize,
}

impl Rows {
    fn of(frame: &FrameContext) -> Rows {
        let scene = &frame.scene;
        let (passes, views) = (scene.passes(), scene.cascade_views());
        Rows {
            pass_rows: (u32::from(frame.settings.pass_count).max(frame.summary.pass_count))
                .min(passes.capacity()) as usize,
            view_rows: (u32::from(frame.settings.cascade_count).max(frame.summary.cascade_count))
                .min(views.capacity()) as usize,
            passes,
            views,
            materials: scene.materials(),
            lights: scene.lights(),
        }
    }
}

/// The frame's rows of `rows`' tables, and every row of the row tables.
fn columns(rows: &Rows) -> Columns<'_> {
    let (pass_rows, view_rows) = (rows.pass_rows, rows.view_rows);
    let Rows {
        passes,
        views,
        materials,
        lights,
        ..
    } = rows;
    // SAFETY: the passes only read these columns, inside `execute_frame` after the `plan` that published them; nothing
    // writes a table between `plan` and the frame's end, and no `&mut` of them is alive here.
    unsafe {
        Columns {
            pass_kind: &passes.column(Pass::kind)[..pass_rows],
            pass_view: &passes.column(Pass::view)[..pass_rows],
            pass_target: &passes.column(Pass::graph_target)[..pass_rows],
            pass_target_layer: &passes.column(Pass::target_layer)[..pass_rows],
            pass_load: &passes.column(Pass::load_mask)[..pass_rows],
            view_light: &views.column(CascadeView::light)[..view_rows],
            view_flags: &views.column(CascadeView::flags)[..view_rows],
            view_map_size: &views.column(CascadeView::map_size)[..view_rows],
            view_projection: &views.column(CascadeView::view_projection)[..view_rows],
            view_depth_bias: &views.column(CascadeView::depth_bias)[..view_rows],
            view_normal_bias: &views.column(CascadeView::normal_bias)[..view_rows],
            view_max_z: &views.column(CascadeView::max_z)[..view_rows],
            view_light_pos: &views.column(CascadeView::light_pos)[..view_rows],
            material_cutoff: materials.column(Material::alpha_cutoff),
            material_uv: materials.column(Material::uv_transform),
            material_rotation: materials.column(Material::uv_rotation),
            light_filter: lights.column(Light::shadow_filter),
            light_params: lights.column(Light::shadow_params),
            light_source: lights.column(Light::source_size),
            light_size: lights.column(Light::shadow_size_log2),
        }
    }
}

/// Which local view cascade view row `view` is: a spot light's map, a point light's face, or neither.
fn view_kind(c: &Columns<'_>, view: usize) -> Option<Work> {
    let flags = c.view_flags.get(view).copied()?;
    match (
        flags & cascade_flags::LOCAL_SPOT != 0,
        flags & cascade_flags::LOCAL_POINT != 0,
    ) {
        (true, false) => Some(Work::Spot),
        (false, true) => Some(Work::Point),
        _ => None,
    }
}

/// What pass row `row` is to this pass: a spot map, a point face, a point face's save or restore, or none of its.
fn row_work(c: &Columns<'_>, row: usize) -> Option<Work> {
    match (c.pass_target[row], c.pass_kind[row]) {
        (shadow_target::SPOT, pass_kind::LOCAL_SPOT) => Some(Work::Spot),
        (shadow_target::POINT, pass_kind::LOCAL_POINT_FACE) => Some(Work::Point),
        (shadow_target::POINT, pass_kind::CACHE_RESTORE | pass_kind::CACHE_SAVE) => {
            Some(Work::Copy)
        }
        _ => None,
    }
}

/// The frame's pass rows this pass would perform with room for all (spot maps, point faces, their saves and restores):
/// the share of the graph's room the cascade pass leaves it (`shadows::setup`, the module's notes, "Room").
pub(super) fn rows_wanted(frame: &FrameContext) -> usize {
    let rows = Rows::of(frame);
    let c = columns(&rows);
    (0..c.pass_kind.len())
        .filter(|&row| row_work(&c, row).is_some())
        .count()
}

/// Light `light`'s place among the frame's shadowed lights (every light a cascade view row names), in light row order:
/// the cascade pass's rule.
fn light_place(c: &Columns<'_>, light: u32) -> u32 {
    let mut place = 0;
    for (at, &other) in c.view_light.iter().enumerate() {
        if other < light && !c.view_light[..at].contains(&other) {
            place += 1;
        }
    }
    place
}

fn key_of(table: &mut KeyTable, generation: u32, bits: u32, of: Of) -> Option<u32> {
    table.key(
        keys::Pass::LocalShadows.id(),
        &shader_key::caster(generation, caster::encode(bits), of),
    )
}

/// A key's generation, the draw's bits, and its kind and streams; `None` for a number the table did not give.
fn parts(table: &KeyTable, key: u32) -> Option<(u32, u32, Of)> {
    let (generation, local, of) = shader_key::caster_parts(table.full(key)?);
    Some((generation, caster::decode(local), of))
}

/// The slot of `bits`' key, asked for once a run of draws with the same key. [`NO_SLOT`] before the layouts. Asked
/// on the epoch of the device the layouts are of ([`Pipelines::request_on`], the cascade pass's rule): a key of the
/// generation made on a lost device is never described with its dead layouts on the new one.
///
/// **The key of the other side of its crossfade is asked for beside it** (`beside`: `caster_draws::beside`; the
/// correctness review's C13, the register's K60): made ahead, so the caster's shadow is drawn in the frame a fade ends
/// or starts. A point face's movers are drawn with the pipeline its still casters are.
fn slot_of(
    state: &mut LocalShadowsState,
    pipelines: &mut Pipelines,
    bits: u32,
    beside: Option<u32>,
    of: Of,
) -> u32 {
    if state.generation == 0 || !key::bits_are_valid(bits) {
        return NO_SLOT;
    }
    let Some(key) = key_of(&mut state.keys, state.generation, bits, of) else {
        return NO_SLOT;
    };
    if state.asked.0 != key || state.asked.1 == NO_SLOT {
        state.asked = (key, pipelines.request_on(key, NO_SLOT, state.epoch));
    }
    if let Some(beside) = beside.filter(|_| state.asked_beside != key) {
        state.asked_beside = key;
        if let Some(key) = key_of(&mut state.keys, state.generation, beside, of) {
            pipelines.request_on(key, NO_SLOT, state.epoch);
        }
    }
    state.asked.1
}

/// Writes cutout material row `row`'s record (`gpu::CasterMaterial`), once a frame: the cascade pass's.
fn write_material(state: &mut LocalShadowsState, c: &Columns<'_>, row: u32) {
    let at = row as usize;
    if at >= c.material_cutoff.len() {
        return;
    }
    let Some(stamp) = state.material_frame.get_mut(at) else {
        return;
    };
    if *stamp == state.serial {
        return;
    }
    *stamp = state.serial;
    let uv = c.material_uv[at];
    let radians = c.material_rotation[at];
    let turn = if radians != 0.0 && radians.is_finite() {
        let turn = f64::from(radians);
        [libm::cos(turn) as f32, libm::sin(turn) as f32]
    } else {
        [1.0, 0.0]
    };
    let scale = |s: f32| if s == 0.0 { 1.0 } else { s };
    let record = gpu::CasterMaterial {
        alpha: [c.material_cutoff[at], 0.0, turn[0], turn[1]],
        uv: [scale(uv[0]), scale(uv[1]), uv[2], uv[3]],
    };
    let from = at * UNIFORM_STRIDE as usize;
    let bytes = bytes_of(core::slice::from_ref(&record));
    state.materials[from..from + bytes.len()].copy_from_slice(bytes);
    if state.material_low >= state.material_high {
        (state.material_low, state.material_high) = (row, row + 1);
    } else {
        state.material_low = state.material_low.min(row);
        state.material_high = state.material_high.max(row + 1);
    }
}

/// Plans draw row `row`'s casters into `state.draws` through the frame's kinds (`caster_draws::plan_row`: each range
/// of its list, each a submesh, a range of both handednesses twice; then the kinds' casters that are not ranges),
/// with the view's bits `of_view`, asking for their keys. Returns how many it planned, and how many the frame's list
/// had no room for.
#[allow(clippy::too_many_arguments)]
fn plan_draws<K: Kinds>(
    state: &mut LocalShadowsState,
    kinds: &mut K,
    c: &Columns<'_>,
    tables: &CasterTables<'_>,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
    row: usize,
    view: usize,
    of_view: u32,
) -> (u32, u32) {
    let before = state.draws.len();
    let planned = caster_draws::plan_row(
        kinds,
        frame,
        tables,
        row,
        view,
        state.instance_base,
        &mut state.draws,
        &mut state.kind_buffers,
    );
    for at in before..state.draws.len() {
        let record = state.draws[at];
        // a cutout's record, which its draw tests
        if record.material != 0 {
            write_material(state, c, record.material);
        }
        let bits = of_view | caster_draws::bits_of(&record);
        let beside = caster_draws::beside(&record, bits);
        let slot = slot_of(state, pipelines, bits, beside, Of::record(&record));
        state.slots.push(slot);
    }
    planned
}

/// Writes local view row `view`'s uniform record (`gpu::CascadeUniforms` as the local caster shader reads it: the
/// matrix, the light's position and the flip; its biases are 0, a local map holds none) as the next uniform row.
/// Returns its row.
fn write_uniform(state: &mut LocalShadowsState, c: &Columns<'_>, view: usize) -> u32 {
    let row = state.uniform_rows;
    let position = c.view_light_pos[view];
    let flip = if c.view_flags[view] & cascade_flags::FLIP_Y != 0 {
        -1.0
    } else {
        1.0
    };
    let record = gpu::CascadeUniforms {
        view_projection: c.view_projection[view],
        light: [position[0], position[1], position[2], flip],
        bias: [0.0; 4],
    };
    let from = row as usize * UNIFORM_STRIDE as usize;
    let bytes = bytes_of(core::slice::from_ref(&record));
    state.uniforms[from..from + bytes.len()].copy_from_slice(bytes);
    state.uniform_rows += 1;
    row
}

impl Work {
    /// The kind's place in [`Arrays`]: a spot light's 0, a point light's (a copy is a point face's) 1.
    fn place(self) -> usize {
        usize::from(self != Work::Spot)
    }
}

/// Where [`place_views`] writes what it finds, each with its room from [`reserve`].
struct Placed<'a> {
    /// `places[view]`: the layer of its kind's array, [`NO_PLACE`] for a row that is not a local view or of a light
    /// left out.
    places: &'a mut [u32],
    /// A record a light with a map.
    records: &'a mut Vec<u32>,
    /// A light row's record plus one, 0 for none.
    record_at: &'a mut [u32],
    /// The lights that ask for a size of their own, or are left out: (light row, `LIMIT_*`).
    limited: &'a mut Vec<(u32, u32)>,
}

/// Places every local light of the frame in its kind's array (the module's notes, "Where a light is" and "Limits") and
/// writes its record, for a tier of `tier_flags`. Returns the arrays. Allocates nothing.
fn place_views(c: &Columns<'_>, tier_flags: u16, out: &mut Placed<'_>) -> Arrays {
    let mut arrays = Arrays::default();
    out.places.fill(NO_PLACE);
    out.records.clear();
    out.record_at.fill(0);
    out.limited.clear();
    let views = c.view_flags.len().min(out.places.len());
    let mut at = 0;
    while at < views {
        let Some(work) = view_kind(c, at) else {
            at += 1;
            continue;
        };
        let light = c.view_light[at];
        // the light's views: the rows of the same light and kind that follow (a point light's six faces)
        let mut end = at + 1;
        while end < views && c.view_light[end] == light && view_kind(c, end) == Some(work) {
            end += 1;
        }
        let kind = work.place();
        let cube = work == Work::Point;
        let faces = if cube { FACES } else { 1 };
        let mut say = |reason| {
            if out.limited.len() < out.limited.capacity() {
                out.limited.push((light, reason));
            }
        };
        let row = light as usize;
        if c.light_size.get(row).is_some_and(|&log2| log2 != 0) {
            say(LIMIT_SIZE);
        }
        let first = arrays.layers[kind];
        if first + faces > names::LOCAL_LAYERS {
            say(LIMIT_LEFT_OUT);
            at = end;
            continue;
        }
        if first == 0 {
            // every row of a kind has the tier's size
            arrays.size[kind] = u32::from(c.view_map_size[at]).max(names::LOCAL_MIN_SIZE);
        }
        arrays.layers[kind] += faces;
        for (face, place) in out.places[at..end].iter_mut().enumerate().take(faces as usize) {
            *place = first + face as u32;
        }
        let words = record::words(&record::Inputs {
            view_projection: &c.view_projection[at],
            flipped: c.view_flags[at] & cascade_flags::FLIP_Y != 0,
            cube,
            layer: first / faces,
            size: arrays.size[kind],
            reach: c.view_max_z[at],
            filter: c.light_filter.get(row).copied().unwrap_or(0),
            tier_flags,
            bias: c.view_depth_bias[at],
            normal_bias: c.view_normal_bias[at],
            softness: c.light_params.get(row).map_or(0.0, |params| params[2]),
            source_radius: c.light_source.get(row).copied().unwrap_or(0.0),
        });
        let records = out.records.len() / record::WORDS;
        if let Some(held) = out.record_at.get_mut(row) {
            if out.records.len() + words.len() <= out.records.capacity() {
                out.records.extend_from_slice(&words);
                *held = records as u32 + 1;
            }
        }
        at = end;
    }
    arrays
}

/// The record of light row `light`'s map in `names::LIGHT_SHADOWS`, **plus one**; 0 for a light with no map this frame.
/// This frame's from [`setup`] on, which the dispatcher runs before the lights are written.
pub(super) fn record_of(state: &LocalShadowsState, light: u32) -> u32 {
    state.record_at.get(light as usize).copied().unwrap_or(0)
}

/// Declares the frame's local shadow rows into the graph (one pass a row, the module's notes), plans their draws and
/// asks for their pipeline keys, before the pipeline manager is serviced. Allocates nothing. A frame with no local
/// view declares nothing.
pub fn setup<K: Kinds>(
    state: &mut LocalShadowsState,
    kinds: &mut K,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.serial = state.serial.wrapping_add(1).max(1);
    state.steps.clear();
    state.draws.clear();
    state.slots.clear();
    state.kind_buffers.clear();
    state.draws_left_out = 0;
    state.asked = (u32::MAX, NO_SLOT);
    state.asked_beside = u32::MAX;
    state.uniform_rows = 0;
    state.material_low = 0;
    state.material_high = 0;
    state.instance_base = 0;
    state.instance_count = 0;
    state.deferred.clear();
    // the data each kind states: before a key is asked for or a row drawn (`kinds::data`)
    state.kind_groups.note(kinds);
    state.array_groups.note(kinds);
    // the host's buffers a material's own block may be in, and what the frame before refused of a row
    state.own.setup(kinds, NAME);
    let rows = Rows::of(frame);
    let c = columns(&rows);
    // the casters stage's lists, for the kinds: none on a frame the stage published none
    let caster_rows = tables::CasterRows::of(frame);
    let caster_tables = caster_rows
        .as_ref()
        .map_or(caster_draws::NO_TABLES, tables::caster_tables);
    state.arrays = place_views(
        &c,
        frame.settings.tier_flags,
        &mut Placed {
            places: &mut state.places,
            records: &mut state.records,
            record_at: &mut state.record_at,
            limited: &mut state.limited,
        },
    );
    let arrays = state.arrays;
    if arrays.layers == [0; 2] {
        return;
    }
    // the arrays and the records' buffer, made before a row draws, so what they hold survives a frame that draws none
    let mut builder = graph.add_pass(NAME);
    if arrays.layers[0] != 0 {
        builder.create(names::SHADOW_SPOT, names::shadow_spot(arrays.size[0], arrays.layers[0]));
    }
    if arrays.layers[1] != 0 {
        let cubes = names::shadow_point(arrays.size[1], arrays.layers[1]);
        builder
            .create(names::SHADOW_POINT, cubes)
            .create(names::SHADOW_POINT_SAVED, cubes);
    }
    // in powers of two, so a light that comes or goes seldom makes the buffer again
    let lights = (state.records.len() / record::WORDS).max(1).next_power_of_two();
    builder
        .create_buffer(
            names::LIGHT_SHADOWS,
            BufferDecl::array(4 * record::WORDS as u64, lights as u64).persistent(),
        )
        .upload(names::LIGHT_SHADOWS)
        .phase(Phase::Shadows);

    // the instances the draw rows draw, uploaded once
    let spans = frame.casters.spans();
    let total = frame.casters.instances;
    let (mut low, mut high) = (u32::MAX, 0u32);
    for row in 0..c.pass_kind.len() {
        if matches!(row_work(&c, row), Some(Work::Spot | Work::Point)) {
            let span = spans.get(row).copied().unwrap_or_default();
            if span.ranges != 0 && span.first_instance < total {
                low = low.min(span.first_instance);
                high =
                    high.max(span.first_instance + span.instances.min(total - span.first_instance));
            }
        }
    }
    if low < high {
        state.instance_base = low;
        state.instance_count = high - low;
    }

    // The room (the module's notes): the graph's passes left after the cascade pass's and the one above, less the passes
    // after this one; whole faces in row order, as many as fit.
    let room = graph::MAX_PASSES.saturating_sub(
        usize::from(graph.mark())
            + super::passes_after(keys::Pass::LocalShadows, &*kinds, graph, frame),
    );
    let (mut used, mut run_end, mut run_taken) = (0usize, 0usize, false);
    for row in 0..c.pass_kind.len() {
        let Some(work) = row_work(&c, row) else {
            continue;
        };
        let view = c.pass_view[row] as usize;
        let place = state.places.get(view).copied().filter(|&place| place != NO_PLACE);
        if row >= run_end {
            // a face's rows, one after another (the plan writes a layer's together): all declared, or none; none for a
            // light with no map (the module's notes, "Limits")
            run_end = row + 1;
            while run_end < c.pass_kind.len()
                && row_work(&c, run_end).is_some()
                && c.pass_target[run_end] == c.pass_target[row]
                && c.pass_target_layer[run_end] == c.pass_target_layer[row]
            {
                run_end += 1;
            }
            let rows = run_end - row;
            run_taken = place.is_some()
                && used + rows <= room
                && state.steps.len() + rows <= state.steps.capacity();
            if run_taken {
                used += rows;
            } else if let Some(&light) = c.view_light.get(view) {
                let point = c.pass_target[row] == shadow_target::POINT;
                let face = if point {
                    (u32::from(c.pass_target_layer[row]) % FACES) as u8
                } else {
                    0
                };
                if state.deferred.len() < state.deferred.capacity() {
                    state.deferred.push((light, face));
                }
            }
        }
        if !run_taken {
            continue;
        }
        let Some(target) = place else {
            continue;
        };
        let point = c.pass_target[row] == shadow_target::POINT;
        let drawn = work != Work::Copy;
        let Some(light) = c.view_light.get(view).copied() else {
            continue;
        };
        // the row's view is a local view of its kind (a copy's, a point face's)
        let kind = if drawn { work } else { Work::Point };
        if view_kind(&c, view) != Some(kind)
            || point != (kind == Work::Point)
            || c.view_flags[view] & cascade_flags::REVERSE_Z != 0
        {
            continue;
        }
        let mut builder = graph.add_pass(NAME);
        builder.phase(Phase::Shadows);
        let loads = c.pass_load[row] & LOAD != 0;
        let mut step = Step {
            pass: PassId::NONE,
            work,
            first: 0,
            count: 0,
            uniform: 0,
            name: 0,
            light,
            face: if point { (target % FACES) as u8 } else { 0 },
            layer: target,
            kept: Kept::Nothing,
            full: false,
        };
        match work {
            Work::Spot | Work::Point => {
                // a face's movers load what the restore or the still pass left, and the depth test does the rest
                let load = if loads {
                    DepthLoad::Load
                } else {
                    step.kept = Kept::Drawn;
                    DepthLoad::Clear(CLEAR_DEPTH)
                };
                let array = if point { names::SHADOW_POINT } else { names::SHADOW_SPOT };
                builder.depth_at(array, Subresource::layer(target), load, true);
            }
            Work::Copy => {
                // the face's cache layer is the same layer of the saved array (the plan's `source_layer`, the same as its
                // `target_layer`, places it among all point lights)
                builder.work(PassWork::Copy);
                let (map, saved) = (names::SHADOW_POINT, names::SHADOW_POINT_SAVED);
                let layer = Subresource::layer(target);
                if c.pass_kind[row] == pass_kind::CACHE_RESTORE {
                    step.kept = Kept::Restored;
                    builder.copy(saved, layer, map, layer);
                } else {
                    builder.copy(map, layer, saved, layer);
                }
            }
        }
        if drawn {
            let mut of_view = 0;
            if c.view_flags[view] & cascade_flags::FLIP_Y != 0 {
                of_view |= caster_key::FLIP_Y;
            }
            step.first = state.draws.len() as u32;
            step.uniform = write_uniform(state, &c, view);
            let (count, left_out) = plan_draws(
                state,
                kinds,
                &c,
                &caster_tables,
                frame,
                pipelines,
                row,
                view,
                of_view,
            );
            step.count = count;
            step.full = left_out != 0;
            state.draws_left_out += left_out;
            let place = light_place(&c, light);
            step.name = pass_name::SHADOW_FIRST + place.min(pass_name::SHADOW_MOST - 1);
            // the graph buffers the row's records name (a kind's own)
            state
                .kind_buffers
                .declare(&mut builder, &state.draws[step.first as usize..]);
        }
        step.pass = builder.id();
        state.steps.push(step);
    }
}

/// Makes the pass's layouts on `frame`'s device the first time it draws there (a new generation, whose keys `setup`
/// asks for from the next frame). The ids of the device before are dead with it: nothing is destroyed here.
fn attach<D: Device>(state: &mut LocalShadowsState, frame: &mut CoreFrame<'_, D>) -> Status {
    let epoch = frame.device.epoch();
    if state.epoch == epoch {
        return Status::Ok;
    }
    let both = shader_stage::VERTEX | shader_stage::FRAGMENT;
    let view = [BindGroupLayoutEntry {
        binding: 0,
        visibility: both,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: core::mem::size_of::<gpu::CascadeUniforms>() as u64,
        },
    }];
    let material = [
        BindGroupLayoutEntry {
            binding: 0,
            visibility: both,
            ty: BindingType::UniformBuffer {
                dynamic_offset: false,
                min_size: core::mem::size_of::<gpu::CasterMaterial>() as u64,
            },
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
    ];
    // then a material's own block and textures, at the scene passes' binding numbers (seam S0h)
    let material = caster_draws::material_layout(material);
    let instances = caster_draws::instance_entries();
    let mut layouts = [BindGroupLayoutId::NULL; 3];
    for (at, (label, entries)) in [
        ("localShadows/layout/view", &view[..]),
        ("localShadows/layout/material", &material[..]),
        ("localShadows/layout/instances", &instances[..]),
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
    state.kind_groups.attach(layouts[2]);
    state.array_groups.attach(layouts[1], &material);
    state.buffers = Buffers::default();
    state.own.attach();
    state.generation = if state.generation + 1 >= key::GENERATIONS {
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
    let made = frame
        .gpu
        .buffer(
            frame.device,
            Label::new(NAME, feature, "maps"),
            bytes,
            usage | buffer_usage::COPY_DST,
        )
        .ok()?;
    *held_bytes = bytes;
    Some(made)
}

/// The groups every draw row draws with: the view's (read at each row's offset), the instances', and the solid
/// draws' material group. `None` when the device refused something.
fn upload<D: Device>(
    state: &mut LocalShadowsState,
    frame: &mut CoreFrame<'_, D>,
) -> Option<[BindGroupId; 3]> {
    let stride = u64::from(UNIFORM_STRIDE);
    let [views, materials, instances] = state.want.map(u64::from);
    let mut b = state.buffers;
    let views = buffer(
        frame,
        b.views.take(),
        "views",
        views * stride,
        buffer_usage::UNIFORM,
        &mut b.held[0],
    );
    b.views = views;
    let materials = buffer(
        frame,
        b.materials.take(),
        "materials",
        materials * stride,
        buffer_usage::UNIFORM,
        &mut b.held[1],
    );
    b.materials = materials;
    let worlds = buffer(
        frame,
        b.worlds.take(),
        "worlds",
        instances * u64::from(gpu::INSTANCE_WORLD_BYTES),
        buffer_usage::STORAGE,
        &mut b.held[2],
    );
    b.worlds = worlds;
    let fades = buffer(
        frame,
        b.fades.take(),
        "fades",
        instances * u64::from(gpu::INSTANCE_FADE_BYTES),
        buffer_usage::STORAGE,
        &mut b.held[3],
    );
    b.fades = fades;
    state.buffers = b;
    let (views, materials, worlds, fades) = (views?, materials?, worlds?, fades?);

    let device = &mut *frame.device;
    let uniform_bytes = state.uniform_rows as usize * UNIFORM_STRIDE as usize;
    let material_from = state.material_low as usize * UNIFORM_STRIDE as usize;
    let material_to = state.material_high as usize * UNIFORM_STRIDE as usize;
    let mut written = uniform_bytes == 0
        || device
            .buffer_write(views.id, 0, &state.uniforms[..uniform_bytes])
            .is_ok();
    written = written
        && (material_to <= material_from
            || device
                .buffer_write(
                    materials.id,
                    material_from as u64,
                    &state.materials[material_from..material_to],
                )
                .is_ok());
    if state.instance_count != 0 {
        let scene = &frame.frame.scene;
        let from = state.instance_base as usize;
        let to = from + state.instance_count as usize;
        let streams = scene.instances(frame.frame.casters.instances)?;
        // SAFETY: as `columns`'.
        let (world, fade) = unsafe {
            (
                streams.column(Instance::inst_world),
                streams.column(Instance::inst_fade),
            )
        };
        if to > world.len() || to > fade.len() {
            return None;
        }
        written = written
            && device
                .buffer_write(worlds.id, 0, bytes_of(&world[from..to]))
                .is_ok()
            && device
                .buffer_write(fades.id, 0, bytes_of(&fade[from..to]))
                .is_ok();
    }
    if !written {
        return None;
    }

    let label = |feature| Label::new(NAME, feature, "maps");
    let view_group = frame
        .gpu
        .bind_group(
            frame.device,
            label("view"),
            state.layouts[0],
            &[BindEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: views.id,
                    offset: 0,
                    size: core::mem::size_of::<gpu::CascadeUniforms>() as u64,
                },
                generation: views.generation,
            }],
        )
        .ok()?;
    let whole = |buffer: PooledBuffer, binding| BindEntry {
        binding,
        resource: BindingResource::Buffer {
            buffer: buffer.id,
            offset: 0,
            size: 0,
        },
        generation: buffer.generation,
    };
    let instance_group = frame
        .gpu
        .bind_group(
            frame.device,
            label("instances"),
            state.layouts[2],
            &[whole(worlds, 0), whole(fades, 1)],
        )
        .ok()?;
    if !state.own.upload(frame) {
        return None;
    }
    let generation = state.generation;
    let of_none = state.own.entries(frame, 0, [0; 2], 0, generation)?;
    let solid = material_group(state, frame, 0, 0, 0, &of_none, 0)?;
    Some([view_group, instance_group, solid])
}

/// The material group of cutout row `row` (its record, its base colour texture `handle` with the sampler its
/// `sampler` bits name), or row 0's solid group (the white fallback). `None` for a cutout whose texture is not bound
/// yet (the draw waits), and when the device refused something. In the layout of shape `arrays` (`kinds::arrays`:
/// the shape `of_row` was made in; 0: the pass's own).
fn material_group<D: Device>(
    state: &LocalShadowsState,
    frame: &mut CoreFrame<'_, D>,
    row: u32,
    handle: u32,
    sampler: u32,
    of_row: &[BindEntry; caster_draws::OWN_ENTRIES],
    arrays: u8,
) -> Option<BindGroupId> {
    let materials = state.buffers.materials?;
    let layout = state.array_groups.layout(arrays)?;
    let bound = frame
        .gpu
        .material_binding(frame.device, 0, handle, sampler)
        .ok()?;
    // a cutout that names no texture (its own code cuts it) tests the white fallback's alpha
    if row != 0 && handle != 0 && !bound.textured {
        return None;
    }
    let first = [
        BindEntry {
            binding: 0,
            resource: BindingResource::Buffer {
                buffer: materials.id,
                offset: u64::from(row) * u64::from(UNIFORM_STRIDE),
                size: core::mem::size_of::<gpu::CasterMaterial>() as u64,
            },
            generation: materials.generation,
        },
        BindEntry {
            binding: 1,
            resource: BindingResource::TextureView(bound.view),
            generation: bound.generation,
        },
        BindEntry {
            binding: 2,
            resource: BindingResource::Sampler(bound.sampler),
            generation: state.generation,
        },
    ];
    // then the own block and textures of the row the caster is cast with (`of_row`; zeroes and white for none)
    let mut entries = [first[0]; caster_draws::MATERIAL_ENTRIES];
    entries[..3].copy_from_slice(&first);
    entries[3..].copy_from_slice(of_row);
    let feature = if row == 0 { "solid" } else { "cutout" };
    frame
        .gpu
        .bind_group(
            frame.device,
            Label::new(NAME, feature, "maps"),
            layout,
            &entries,
        )
        .ok()
}

/// Performs the frame's rows in order (the module's notes): a copy row's copy, a draw row's draws into its layer. A
/// draw whose pipeline is not ready, or whose cutout texture is not bound, is skipped, and its face forgotten by the
/// plan's cache. Allocates nothing on the core's heap. A frame that declared nothing does nothing.
pub fn execute<D: Device>(
    state: &mut LocalShadowsState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    // a key the table had no room for is a caster skipped: said once (`KeyTable`'s notes)
    state
        .keys
        .say_refused(keys::Pass::LocalShadows.id(), &mut frame.frame.results);
    // and draws the frame's list had no room for (their faces are drawn again: `Step::full`), once with the count
    let results = &mut frame.frame.results;
    results.push_short(short::LOCAL_DRAWS, state.draws_left_out);
    if run.first {
        say_limited(state, frame);
    }
    // the faces left for a later frame (the module's notes, "Room"): the plan draws them again rather than keep them
    for &(light, face) in &state.deferred {
        frame.frame.shadow_plan.forget_local(light, face);
    }
    state.deferred.clear();
    // the records and the new maps' clears once a frame, in the module's first run
    let cleared = if run.first {
        send_records(state, frame);
        clear_new(state, frame)
    } else {
        Status::Ok
    };
    if state.steps.is_empty() {
        return cleared;
    }
    let status = perform(state, run, frame);
    let status = if cleared != Status::Ok {
        cleared
    } else {
        status
    };
    if status != Status::Ok {
        // a refused device: nothing the frame drew, restored or saved is counted on
        for step in &state.steps {
            frame.frame.shadow_plan.forget_local(step.light, step.face);
        }
    }
    status
}

/// Posts each light the frame's placement limited (the module's notes, "Limits"), the first frame it is limited for
/// that reason: once a light, until a frame it is not or the host's World goes. Allocates nothing.
fn say_limited<D: Device>(state: &mut LocalShadowsState, frame: &mut CoreFrame<'_, D>) {
    let serial = state.serial;
    if state.said_in.moved(&frame.frame.results) {
        state.said.fill(0);
    }
    for &(light, reason) in &state.limited {
        let at = light as usize;
        let (Some(said), Some(seen)) = (state.said.get(at).copied(), state.seen.get_mut(at)) else {
            continue;
        };
        if *seen != serial {
            // its first reason this frame: what it was not limited for last frame is said again when it is
            state.said[at] = if *seen == serial.wrapping_sub(1) {
                said
            } else {
                0
            };
            *seen = serial;
        }
        let bit = 1u8 << reason;
        if state.said[at] & bit == 0 {
            state.said[at] |= bit;
            frame.frame.results.push_error(&render_abi::Error {
                severity: ERROR_SEVERITY_PASS,
                code: Status::MemoryRefused as u16,
                text_id: reason,
                arg: light,
            });
        }
    }
}

/// Writes the frame's records into the graph's buffer where it does not hold them already. A write the device refused is
/// tried again the next frame. Allocates nothing.
fn send_records<D: Device>(state: &mut LocalShadowsState, frame: &mut CoreFrame<'_, D>) {
    let Some(buffer) = frame.graph.buffer(names::LIGHT_SHADOWS) else {
        // not made: the next one made holds nothing
        state.sent.clear();
        return;
    };
    if state.records.is_empty() || (frame.graph.history_valid(names::LIGHT_SHADOWS) && state.sent == state.records) {
        return;
    }
    state.sent.clear();
    if frame.device.buffer_write(buffer.id, 0, bytes_of(&state.records)).is_ok() {
        state.sent.extend_from_slice(&state.records);
    }
}

/// A layer never drawn reads as lit (`shadows::clear`): on the first frame of a kind's array, each layer this frame's
/// draws do not clear is cleared to the far depth and its face forgotten by the plan's cache, so a face left for a later
/// frame or one the cache thinks it kept is drawn rather than read as shadow.
fn clear_new<D: Device>(state: &LocalShadowsState, frame: &mut CoreFrame<'_, D>) -> Status {
    let mut status = Status::Ok;
    for (work, name, label, target) in [
        (Work::Spot, names::SHADOW_SPOT, CLEAR_SPOT_LABEL, "spot"),
        (Work::Point, names::SHADOW_POINT, CLEAR_POINT_LABEL, "point"),
    ] {
        let layers = state.arrays.layers[work.place()];
        if layers == 0 || frame.graph.history_valid(name) {
            continue;
        }
        let undrawn = |layer: u32| {
            !state
                .steps
                .iter()
                .any(|step| step.kept == Kept::Drawn && step.work == work && step.layer == layer)
        };
        let done = clear_layers(
            frame,
            name,
            layers,
            undrawn,
            label,
            Label::new(NAME, "clear", target),
            CLEAR_DEPTH,
        );
        if done != Status::Ok {
            status = done;
        }
        // each face whose layer was cleared, by the local views placed in it
        let rows = Rows::of(frame.frame);
        let c = columns(&rows);
        for view in 0..c.view_flags.len() {
            if view_kind(&c, view) != Some(work) {
                continue;
            }
            let layer = state.places.get(view).copied().unwrap_or(NO_PLACE);
            if layer < layers && undrawn(layer) {
                let face = if work == Work::Point { (layer % FACES) as u8 } else { 0 };
                frame
                    .frame
                    .shadow_plan
                    .forget_local(c.view_light[view], face);
            }
        }
    }
    status
}

/// [`execute`]'s work. Tells the plan the faces its cache must not keep: a cleared face some of whose draws were
/// skipped, a face restored from a cache array that no longer holds what was saved.
fn perform<D: Device>(
    state: &mut LocalShadowsState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    if attach(state, frame) != Status::Ok {
        return Status::Device;
    }
    // group 2 of the kinds with data of their own, beside the layouts of the same device
    if !state.kind_groups.make(
        frame.device,
        "localShadows/layout/kind",
        &caster_draws::instance_entries(),
    ) {
        return Status::Device;
    }
    // group 1 of the kinds whose draws bind an array, likewise (`kinds::arrays`)
    if !state
        .array_groups
        .make(frame.device, "localShadows/layout/material-arrays")
    {
        return Status::Device;
    }
    // the records and the groups once a frame: the pass's first run uploads, a later run finds it done
    if state.uploaded != state.serial {
        state.uploaded = state.serial;
        state.groups = upload(state, frame);
    }
    let Some(groups) = state.groups else {
        return Status::Device;
    };
    let Ok(encoder) = frame.device.encoder_begin(ENCODER_LABEL) else {
        return Status::Device;
    };
    let number = frame.frame.settings.frame;
    let materials = frame.frame.scene.materials();
    // SAFETY: as `columns`'.
    let (handles, samplers) = unsafe {
        (
            materials.column(Material::base_color_texture),
            materials.column(Material::sampler),
        )
    };
    let mut result = Ok(());
    // whether the point faces' cache holds what earlier frames saved
    let saved_held = frame.graph.history_valid(names::SHADOW_POINT_SAVED);
    // group 2's layout for each key kind (`kinds::data`): the pass's own, then a kind's data
    let kind_groups = state.kind_groups;
    for at in 0..state.steps.len() {
        let step = state.steps[at];
        // the rows of this run (`passes::schedule`: the passes the graph's order puts here)
        if !run.has(step.pass) {
            continue;
        }
        let forget = |frame: &mut CoreFrame<'_, D>| {
            frame.frame.shadow_plan.forget_local(step.light, step.face);
        };
        if step.kept == Kept::Restored && !saved_held {
            // the cache array was made since the save (zeroed): copied, the face would read as shadow everywhere
            forget(frame);
            continue;
        }
        if step.work == Work::Copy {
            if let Err(error) = graph::copy(frame.graph, step.pass, frame.device, encoder) {
                result = Err(error);
                break;
            }
            continue;
        }
        let mut complete = !step.full;
        let Some(targets) = frame.graph.targets(step.pass) else {
            if step.kept == Kept::Drawn {
                forget(frame);
            }
            continue;
        };
        let Some(mut depth) = targets.depth else {
            if step.kept == Kept::Drawn {
                forget(frame);
            }
            continue;
        };
        let point = step.work == Work::Point;
        let label = if point { POINT_LABEL } else { SPOT_LABEL };
        let offsets = [step.uniform * UNIFORM_STRIDE];
        let timing = super::timing_tag(number, step.name);
        let mut first_pass = true;
        let begin = |commands: &mut Vec<PassCommand>| {
            commands.clear();
            commands.push(PassCommand::SetBindGroup {
                index: 0,
                group: groups[0],
                offset_first: 0,
                offset_count: 1,
            });
            commands.push(PassCommand::SetBindGroup {
                index: 2,
                group: groups[1],
                offset_first: 0,
                offset_count: 0,
            });
        };
        let mut commands = core::mem::take(&mut state.commands);
        begin(&mut commands);
        let mut set = caster_draws::Bound::new(groups[1]);
        // the pass's own instances, for a record whose instances are a buffer of its kind's or whose kind has data
        let own = caster_draws::Instances {
            group: groups[1],
            layouts: &kind_groups,
            worlds: state.buffers.worlds,
            fades: state.buffers.fades,
            label: Label::new(NAME, "instances", "kind"),
        };
        // the triangles the indirect draws recorded since the last device pass state
        let mut stated = 0u32;
        // (the memo's key holds the shape: it is the group's layout, `kinds::arrays`)
        let mut cutout = ((0u32, 0u32, [0u32; 2], 0u8), None);
        // whether the device refused `cutout`'s group (else it waits for a texture)
        let mut refused = false;
        for draw_at in step.first as usize..(step.first + step.count) as usize {
            let draw = state.draws[draw_at];
            // in the plan for its key alone (a kind's caster to come: `clusters_early.rs`), as in the cascade pass
            if super::scene::warms(&draw) {
                continue;
            }
            let slot = state.slots.get(draw_at).copied().unwrap_or(NO_SLOT);
            let pipeline = frame.pipelines.resolve(slot);
            if pipeline.is_null() {
                complete = false;
                continue;
            }
            let Some(ready) =
                caster_draws::ready(&state.kind_buffers, frame, step.pass, &own, &draw)
            else {
                complete = false;
                continue;
            };
            // the shape of the draw's kind: a kind that binds an array never draws with the pass's solid group
            let arrays = state.array_groups.arrays(draw.kind);
            let group = if draw.material == 0 && draw.own == 0 && draw.textures == [0; 2] && arrays == 0 {
                groups[2]
            } else {
                if cutout.0 != (draw.material, draw.own, draw.textures, arrays) {
                    let row = draw.material as usize;
                    let handle = handles.get(row).copied().unwrap_or(0);
                    let sampler = u32::from(samplers.get(row).copied().unwrap_or(0));
                    // the own block and textures of the row it is cast with (the draw's own textures in their
                    // slots), beside the pass's entries
                    let generation = state.generation;
                    frame.gpu.leave_refused();
                    let of_row = state.own.entries(frame, draw.own, draw.textures, arrays, generation);
                    cutout = (
                        (draw.material, draw.own, draw.textures, arrays),
                        of_row.and_then(|of_row| {
                            material_group(state, frame, draw.material, handle, sampler, &of_row, arrays)
                        }),
                    );
                    refused = caster_draws::say_material(
                        frame,
                        NAME,
                        &draw,
                        cutout.1.is_some(),
                    );
                }
                match cutout.1 {
                    Some(group) => group,
                    None => {
                        if refused {
                            frame.pipelines.skip();
                        }
                        complete = false;
                        continue;
                    }
                }
            };
            if commands.len() + ready.commands(&set) > commands.capacity() {
                // full: this much is one device pass, and the rest loads what it drew
                let sent = super::render_pass(
                    frame.device,
                    &mut frame.drawn,
                    encoder,
                    &RenderPassDesc {
                        label,
                        color: &[],
                        depth: Some(depth),
                        timestamp: first_pass.then_some(timing),
                    },
                    &commands,
                    &offsets,
                );
                if let Err(error) = sent {
                    result = Err(error);
                    break;
                }
                frame.drawn.indirect(stated);
                stated = 0;
                first_pass = false;
                depth.load = DepthLoad::Load;
                begin(&mut commands);
                set = caster_draws::Bound::new(groups[1]);
            }
            stated = stated.saturating_add(caster_draws::draw(
                &mut commands,
                &mut set,
                pipeline,
                group,
                &draw,
                &ready,
            ));
        }
        if result.is_ok() {
            // the row's last device pass, or its only one (which clears the layer with nothing drawn)
            result = super::render_pass(
                frame.device,
                &mut frame.drawn,
                encoder,
                &RenderPassDesc {
                    label,
                    color: &[],
                    depth: Some(depth),
                    timestamp: first_pass.then_some(timing),
                },
                &commands,
                &offsets,
            );
            if result.is_ok() {
                frame.drawn.indirect(stated);
            }
        }
        state.commands = commands;
        if step.kept == Kept::Drawn && !complete {
            forget(frame);
        }
        if result.is_err() {
            break;
        }
    }
    let sent = frame.device.submit(encoder);
    if result.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// The pass's pipelines: the keys of [`keys::Pass::LocalShadows`]' range whose generation the layouts have, each the
/// local caster shader's variant of its bits ([`key`]). Any other key answers "no such pipeline".
///
/// The kinds are the frame's (`passes::CorePipelines` hands them in: a caster's module is resolved with the chunks of
/// its key's kind, and reads the kind's stream as vertex buffer 1); [`PipelineSource`] for the state alone knows none.
impl LocalShadowsState {
    pub(super) fn module_key_with<K: Kinds>(&self, key: u32, kinds: &K) -> u64 {
        match self.keys.full(key) {
            // the low bits of the bits' local value, and the kind's chunks: the generation and the bits that change
            // no text share a module
            Some(full) => {
                let (_, local, of) = shader_key::caster_parts(full);
                shader_key::caster_module(caster::module_of(local, of.streams), full, kinds)
            }
            None => u64::from(keys::local(key)),
        }
    }

    pub(super) fn module_text_with<K: Kinds>(
        &self,
        key: u32,
        text: &mut String,
        kinds: &K,
    ) -> bool {
        let Some((generation, bits, of)) = parts(&self.keys, key) else {
            return false;
        };
        if generation == 0 || generation > self.generation || !key::bits_are_valid(bits) {
            return false;
        }
        let mut names = [""; caster::NAMES_MOST];
        let count = caster::defines(bits, of.streams, &mut names);
        // the local caster template composed for the names of the bits and the whole key (`shader_key`, the
        // composer's link)
        self.keys.full(key).is_some_and(|full| {
            let name = "local_caster";
            shader_key::caster_text(name, LOCAL_CASTER, &names[..count], full, kinds, text)
        })
    }

    pub(super) fn label_of(&self, key: u32) -> Label<'_> {
        let bits = parts(&self.keys, key).map_or(0, |parts| parts.1);
        Label::new(NAME, caster::feature(bits), "maps")
    }

    pub(super) fn describe_with<K: Kinds, R>(
        &self,
        key: u32,
        shader: ShaderId,
        kinds: &K,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let Some((_, bits, of)) = parts(&self.keys, key) else {
            return make(&keys::unmade(shader));
        };
        if self.layouts[0].is_null() {
            return make(&keys::unmade(shader));
        }
        let (stride, attributes, count) = caster::vertex_attributes(bits);
        // the vertex buffers: slot 0, the mesh's streams the key names, the kind's own (`kinds::streams`)
        let stream = kinds.stream_layout(of.kind, of.streams);
        let first = VertexBufferLayout {
            stride,
            step: VertexStep::Vertex,
            attributes: &attributes[..count],
        };
        let (buffers, slots) = kinds::streams::layouts(of.streams, first, &stream);
        let buffers = &buffers[..slots];
        let (vertex_entry, cull, front_face) = caster::raster(bits);
        // group 2 as the key's kind has it: the worlds and the fades, then the kind's own data (`kinds::data`)
        let Some((instances, _)) = self.kind_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        // group 1 likewise: the material's, with the kind's own textures as arrays where it states them
        // (`kinds::arrays`)
        let Some(material) = self.array_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        let layouts = [self.layouts[0], material, instances];
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry,
            fragment_entry: caster::has_fragment(bits).then_some("fragment"),
            layouts: &layouts,
            vertex_buffers: buffers,
            topology: Topology::TriangleList,
            cull,
            front_face,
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
}

impl PipelineSource for LocalShadowsState {
    fn module_key(&self, key: u32) -> u64 {
        self.module_key_with(key, &End)
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        self.module_text_with(key, text, &End)
    }

    fn label(&self, key: u32) -> Label<'_> {
        self.label_of(key)
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        self.describe_with(key, shader, &End, make)
    }
}

#[cfg(test)]
mod tests {
    use super::{key, key_of, parts, place_views, record, record_of};
    use super::{Columns, LocalShadowsState, Placed, FACES, LIMIT_LEFT_OUT, LIMIT_SIZE, LOCAL_CASTER, NO_PLACE};
    use crate::graph::names;
    use alloc::vec;
    use alloc::vec::Vec;
    use render_abi::tables::cascade_flags;
    use crate::passes::shader;
    use crate::pipeline::keys;

    #[test]
    fn a_key_keeps_its_generation_and_bits_inside_the_passs_range() {
        let mut table = keys::KeyTable::default();
        let most = key::GENERATIONS - 1;
        let bits = key::KEY_BITS & !render_abi::tables::caster_key::DOUBLE_SIDED;
        let mesh = super::Of::default();
        let key = key_of(&mut table, most, bits, mesh).unwrap();
        assert_eq!(keys::pass_of(key), Some(keys::Pass::LocalShadows));
        assert_eq!(parts(&table, key), Some((most, bits, mesh)));
        // a kind's caster of the same bits is another key
        let kind = super::Of {
            kind: 4,
            streams: 8,
            ..super::Of::default()
        };
        let other = key_of(&mut table, most, bits, kind).unwrap();
        assert!(other != key);
        assert_eq!(parts(&table, other), Some((most, bits, kind)));
    }

    /// The frame's local views placed: `views` in row order (the light's row, the flags of a view), the lights that ask
    /// for a size of their own in `sized`. Returns the state the lights' records are read from, and what is said.
    fn placed(views: &[(u32, u16)], lights: usize, sized: &[usize]) -> (LocalShadowsState, Vec<u32>) {
        let n = views.len();
        let mut matrix = [0f32; 16];
        for (at, one) in [0, 5, 10, 11].into_iter().zip([1.0; 4]) {
            matrix[at] = one;
        }
        let mut size = vec![0u8; lights];
        for &light in sized {
            size[light] = 12;
        }
        let light: Vec<u32> = views.iter().map(|view| view.0).collect();
        let flags: Vec<u16> = views.iter().map(|view| view.1).collect();
        let columns = Columns {
            pass_kind: &[],
            pass_view: &[],
            pass_target: &[],
            pass_target_layer: &[],
            pass_load: &[],
            view_light: &light,
            view_flags: &flags,
            view_map_size: &vec![512; n],
            view_projection: &vec![matrix; n],
            view_depth_bias: &vec![0.0005; n],
            view_normal_bias: &vec![0.02; n],
            view_max_z: &vec![5.0; n],
            view_light_pos: &vec![[0.0; 4]; n],
            material_cutoff: &[],
            material_uv: &[],
            material_rotation: &[],
            light_filter: &vec![0; lights],
            light_params: &vec![[0.0; 4]; lights],
            light_source: &vec![0.0; lights],
            light_size: &size,
        };
        let mut state = LocalShadowsState {
            records: Vec::with_capacity(lights * record::WORDS),
            record_at: vec![7; lights],
            limited: Vec::with_capacity(2 * lights),
            ..LocalShadowsState::default()
        };
        let mut places = vec![0; n];
        state.arrays = place_views(
            &columns,
            0,
            &mut Placed {
                places: &mut places,
                records: &mut state.records,
                record_at: &mut state.record_at,
                limited: &mut state.limited,
            },
        );
        (state, places)
    }

    #[test]
    fn a_lights_record_is_its_place_among_the_lights_with_a_map_plus_one_and_0_for_a_light_with_none() {
        let (sun, spot, face) = (0, cascade_flags::LOCAL_SPOT, cascade_flags::LOCAL_POINT);
        // a sun's four cascades, a point light, a light with no map (row 3), two spot lights
        let mut views = vec![(0, sun); 4];
        views.extend([(1, face); FACES as usize]);
        views.extend([(2, spot), (4, spot)]);
        let (state, places) = placed(&views, 6, &[4]);
        assert_eq!([0, 1, 2, 3, 4, 5, 6, 900].map(|row| record_of(&state, row)), [0, 1, 2, 0, 3, 0, 0, 0]);
        // each record names its light's cube or layer
        let place = |row| state.records[(record_of(&state, row) as usize - 1) * record::WORDS + 3];
        assert_eq!([1, 2, 4].map(place), [0, 0, 1]);
        assert_eq!(places[..4], [NO_PLACE; 4]);
        assert_eq!(places[4..], [0, 1, 2, 3, 4, 5, 0, 1]);
        assert_eq!(state.limited, [(4, LIMIT_SIZE)]);
    }

    #[test]
    fn a_light_past_the_last_layer_has_no_record_and_is_said() {
        let most = names::LOCAL_LAYERS;
        let views: Vec<(u32, u16)> = (0..=most).map(|light| (light, cascade_flags::LOCAL_SPOT)).collect();
        let (state, places) = placed(&views, most as usize + 1, &[]);
        assert_eq!([0, most - 1, most].map(|row| record_of(&state, row)), [1, most, 0]);
        assert_eq!((state.arrays.layers, places[most as usize]), ([most, 0], NO_PLACE));
        assert_eq!(state.limited, [(most, LIMIT_LEFT_OUT)]);
    }

    #[test]
    fn every_variant_of_the_local_caster_resolves() {
        let names = [
            "NORMAL", "CUTOUT", "FADE", "TURN", "HASHED", "FRAGMENT",
        ];
        for mask in 0..(1u32 << names.len()) {
            let defined: alloc::vec::Vec<&str> = names
                .iter()
                .enumerate()
                .filter(|(at, _)| mask & (1 << at) != 0)
                .map(|(_, name)| *name)
                .collect();
            assert!(shader::resolve(LOCAL_CASTER, &defined).is_some());
        }
    }
}
