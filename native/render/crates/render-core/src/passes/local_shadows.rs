//! The core frame's local shadow maps (task C7a; design row C7a of `docs/design/0827-render-core/core-frame.md` §5,
//! milestone CM2): each shadowed spot light's map into the frame graph's `shadow.spot.<size>` and each shadowed point
//! light's six faces into `shadow.point.<size>`, each at its own size (task C20, "Sizes" below), from the plan's shadow
//! rows, with the point faces' cache. Nothing receives them in
//! CM2 (ruling R78: the colour pass lights with one sun until the light lists, CM4); CM2's exit judges them against
//! Babylon's maps (task H1).
//!
//! # The rows (the contract at the head of `passes/shadows.rs`; `layouts.md` section 11)
//!
//! Task F8 (`render_plan::shadows`) writes, after the cascades, a cascade view row for each local light's view: one
//! a spot light (`cascade_flags::LOCAL_SPOT`), six a point light (`LOCAL_POINT`, a face each in `PointLight.
//! getShadowDirection`'s order, +X, -X, -Y, +Y, +Z, -Z), each with Babylon's `ShadowGenerator.getTransformMatrix`
//! (near 0.05 m, far the light's range), the light's map size, its biases, `min_z` and `max_z` the depth range, and
//! `light_pos` the light's place; and pass rows `graph_target` `SHADOW_TARGET_SPOT` (kind 3, `LOCAL_SPOT`, always
//! `which` all: a spot map keeps no cache layer) or `SHADOW_TARGET_POINT` (kind 4, `LOCAL_POINT_FACE`, still or
//! moving, and kinds 5 `CACHE_RESTORE` and 6 `CACHE_SAVE` between them), `target_layer` the layer of the light's map
//! (its place among the frame's spot or point lights, times six for a point light, plus the face), `source_layer` the
//! cache layer (the same layer of `shadow.point.saved`), `load_mask` bit 0 on a moving pass. The casters stage builds
//! each kind 3 and kind 4 row's ranges as it builds a cascade's (`casters::cascades::build`, over the view's frustum
//! planes, no size rule).
//!
//! # What this pass does
//!
//! **The graph** ([`setup`]): one graph pass a row, in row order, in `Phase::Shadows` (after the cascade pass's).
//! - a **spot row** draws its light's layer (below, "Sizes") of its class's `shadow.spot.<size>` (`Depth32Float`),
//!   cleared to the far depth (1);
//! - a **point row** draws its face's layer of its class's `shadow.point.<size>` (`Rgba16Float`, cleared to 1, 1, 1, 1:
//!   Babylon's `clearOne`, `shadowGenerator.js` 792 to 803) with the class's `shadow.point.<size>.depth` cleared to 1; a
//!   moving row (`load_mask` bit 0) loads the layer (what the restore or the still pass left) and samples its cache
//!   layer (`shadow.point.<size>.saved`, the same layer) to keep the nearer distance (below);
//! - a **restore** copies the face's layer of `shadow.point.<size>.saved` into the same layer of `shadow.point.<size>`;
//!   a **save** copies the other way ([`graph::copy`], `Device::texture_copy`, ruling R80).
//!
//! The first pass that uses each array makes it, persistent: a size class's `shadow.spot.<size>` a layer a spot light
//! of the class, its `shadow.point.<size>` and `shadow.point.<size>.saved` six a point light; its `shadow.point.<size>.
//! depth` (the frame's) one layer. A tier change, another number of lights in a class or a new device remakes that
//! class's arrays (the graph's rule) and loses what they held; the plan's cache starts again on the same frame (its
//! signature holds the tier, each shadowed light's row, kind and own size, and the device). A frame whose local maps are
//! all kept (no row of the pass, every local view `CACHED`) declares one pass that makes the arrays, so what they hold
//! survives. A frame with no local view declares nothing, and the arrays go.
//!
//! **Sizes** (task C20, ruling R101 read with R107). Each light's map is drawn at the size the plan wrote in its view
//! rows (`CascadeView.map_size`: the light's own `shadow_size_log2`, else the tier's map size; a spot map half of it, a
//! point face a quarter, at least 256), in the arrays of its **size class** (`graph::names`' notes: every power of two
//! from 256 to 2048 for a spot map, to 1024 for a point face). **Where a light is** ([`place_views`], the one rule the
//! colour pass reads its maps by in CM4): the frame's local view rows in row order (the plan writes them in light row
//! order, a point light's six faces together, `PointLight.getShadowDirection`'s order); a light takes the next free
//! layers of its class's array: layer `k` of `shadow.spot.<size>` is the `k`-th spot light of that class, layers `6k`
//! to `6k + 5` of `shadow.point.<size>` (one cube) the `k`-th point light's faces. The plan's `target_layer` (its place
//! among all lights of its kind) names the face (`% 6`) and groups a face's rows; the pass draws, saves and restores the
//! layer of its own placement. Placement is a function of what the plan's signature holds, so a light keeps its layer
//! while the plan keeps its faces. The engine's `Light` asks for no size of its own today (`lightRows.ts` writes 0, the
//! tier's): every light of a kind then shares one class, as before C20.
//!
//! Why arrays a class and not an atlas: WebGPU copies a depth texture only by whole subresource and a render pass loads
//! or clears a whole attachment, so a map kept in a rectangle of a shared texture could not be cleared, saved or
//! restored alone, and the cache (below) needs all three per face. **What the engines do, as far as checked:** from
//! memory, not confirmed against their sources in this task: Godot 4's positional shadow atlas is four quadrants, each
//! cut into cells of one size (`positional_shadow_atlas_quadrant_<n>_subdiv`); a light takes the quadrant whose cell
//! size is nearest what its screen size asks for, and a smaller quadrant's cell when that one is full, else no shadow;
//! an omni light's cube is drawn and copied into its cell. Unreal (its non-virtual path) gives spot lights tiles of a
//! shadow depth atlas and point lights a cube of their own resolution, clamped by `r.Shadow.MaxResolution` (2048), and
//! keeps a cached light's static depth in a copy of the light's own size (`r.Shadow.CacheWholeSceneShadows`). Size
//! classes of equal cells are Godot's scheme; each class an array is what WebGPU's copy and load rules leave of it.
//!
//! **Limits, named and counted, never silent.** A light whose size is past its kind's largest class is drawn at the
//! largest; a light whose class's array is full ([`names::LOCAL_LAYERS`], 256 layers: every device's
//! `maxTextureArrayLayers`) takes the next smaller class with room (Godot's rule) and is drawn smaller; a light no
//! class has room for gets no map (its faces are told to the plan to forget every frame, so none is ever kept as
//! drawn). Each such light is posted to the error ring the first frame it is limited (again after a frame it was not):
//! code `Status::MemoryRefused`, `text_id` [`LIMIT_SMALLER`] or [`LIMIT_LEFT_OUT`], `arg` the light's row: one record a
//! light, so the records count them.
//!
//! **Room.** A row is a graph pass and the graph holds 64 a frame (`passes/shadows.rs`' notes, "Room"): the pass
//! declares whole faces (a face's rows, its save and restore with them, or none) in row order (the plan's light
//! order) while they fit in what the cascade pass left beside the passes after this one and one pass for the arrays;
//! the cascade pass leaves it at least its rows or half the room. A face left out is told to the plan
//! (`ShadowPlanner::forget_local`, in [`execute`]) as one drawn without its casters is, so it is never kept as drawn
//! and is drawn on a later frame, once the faces drawn before it are kept.
//!
//! **Executing** ([`execute`]): one encoder, the rows in order; a draw row's draws are the casters stage's ranges for
//! the row, each submesh whose material casts and is opaque or a cutout, as the cascade pass draws them (cutouts
//! alpha-tested with their base colour texture, two-sided materials uncull, a range of both handednesses drawn twice,
//! `FLIP_Y`'s winding), with the local caster shader (`native/render/shaders/local_caster.wgsl`, [`key`]).
//!
//! **What each map holds, as Babylon's** (Babylon.js 9.32; the shader's header has the define each line follows):
//! - a spot map: the clip depth of `view_projection` (the plan's), plus the depth bias times w times 0.5 (PCF and PCSS
//!   make `SM_DEPTHTEXTURE` 1; WebGPU's half-Z `BIASFACTOR`), after the normal bias that leans a vertex along its
//!   normal by `normal_bias` times the sine of its angle to the light's **position**; depth only (PCF turns colour
//!   writes off), tested less-or-equal, no clamp;
//! - a point face: red holds `(|p - light| + near) / (near + far) + depth bias` (`depthValuesSM` is `(minZ, minZ +
//!   maxZ)`, `shadowGenerator.js` 956), `p` the normal-biased world position, unclamped, in half float; the depth
//!   buffer holds the face's clip depth with no bias (Poisson makes `SM_DEPTHTEXTURE` 0);
//! - both: back faces culled unless the material is two-sided (Babylon's generator keeps `forceBackFacesOnly` false and
//!   draws with the material's culling), drawn upside down (`FLIP_Y`, as every render target on WebGPU: the winding
//!   turns), the face order and each face's up vector and handedness the plan's matrices (`LookAtLH` with `Vector3.Up`,
//!   the direction nudged off the up axis for the ±Y faces, `PerspectiveFovLH` at a quarter turn: the same
//!   arithmetic), into layer `6 * light + face`.
//!
//! **A face's movers** (`localShadows.ts` head): Babylon draws them over the face's restored still casters blended by
//! the minimum, so the nearer distance stays and no depth buffer is restored. The device has no minimum blend: the
//! moving pass reads the face's cache layer (what the still casters drew, which the restore copied back) and discards
//! a mover's fragment that is no nearer, the depth test keeping the nearest mover: the same texel.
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
//! **Left out:** skinned and morphed casters are drawn in their bind pose (as the geometry and cascade passes draw
//! them); a blended surface's depth prepass casters (Babylon's soft transparent shadow) and `SHADOW_MOVES` materials are
//! not drawn (their shaders are the host's), the latter unless the row names the code that moves it
//! (`kinds/mesh.rs`, "What casts").
//!
//! **Memory.** [`reserve`] sizes every list; `setup` and `execute` allocate nothing on the core's heap.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{
    cascade_flags, caster_key, gpu, pass_kind, pass_name, shadow_target,
};
use render_abi::{
    Capacities, CascadeView, Instance, Material, Pass, Status,
};
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, ColorAttachment, ColorLoad, ColorTarget,
    CompareFunction, DepthLoad, DepthState, Device, PassCommand,
    RenderPassDesc, RenderPipelineDesc, SamplerBinding, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension, Topology, VertexBufferLayout, VertexStep,
};

use super::kinds::Run;
use super::caster_draws;
use super::shader_key::{self, Of};
use super::kinds::tables::{self, CasterTables};
use super::kinds::{self, DrawRecord, End, Kinds};
use super::scene::{bytes_of, draws_of, fill, room};
use super::shadows::{clear_layers, Cleared};
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{self, names, GraphState, PassId, PassWork, Phase, Subresource};
use crate::pipeline::keys::{self, KeyTable};
use crate::pipeline::{PipelineSource, Pipelines, NO_SLOT};
use crate::results::{short, SaidIn};
use crate::FrameContext;

// The cascade pass's caster key and raster rules, the same file compiled into this pass (the cascade pass keeps its
// own copy private): a local map's draws are the cascades' with a perspective view and the bits of [`key`].
#[allow(dead_code)]
#[path = "shadows/caster.rs"]
mod caster;
mod key;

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
/// What a drawn point face is cleared to: Babylon's `clearOne` (the farthest distance in red).
const CLEAR_DISTANCE: [f64; 4] = [1.0; 4];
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
/// The kinds' size classes at most (spot maps have the most).
const CLASSES: usize = names::SPOT_CLASSES;
/// A view row no light's map is placed for ([`place_views`]).
const NO_PLACE: u32 = u32::MAX;
/// The error ring's severity for a pass's report (as the cascade pass's).
const ERROR_SEVERITY_PASS: u8 = 1;
/// `Error.text_id` of a light drawn smaller than its size (past its kind's largest class, or its class full).
const LIMIT_SMALLER: u32 = 1;
/// `Error.text_id` of a light left without a map (no class had room).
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
    /// The size class of its arrays, and the layer of them it draws or copies into ([`place_views`]).
    class: u8,
    layer: u32,
    kept: Kept,
    /// Some of its draws had no room in the frame's list.
    full: bool,
    /// A point face's movers over its restored still casters (they read its cache layer).
    over: bool,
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
    /// The view's, the material's, the instances' and a point face's cache layer's.
    layouts: [BindGroupLayoutId; 4],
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
    /// The layers of each size class's spot array (`[0]`) and point array (`[1]`) this frame declares, 0 for an array it
    /// does not: on an array's first frame `execute` clears each layer its draws do not (`shadows::clear`: a layer never
    /// drawn reads as lit).
    layers: [[u32; CLASSES]; 2],
    /// Each cascade view row's placement ([`place_views`]): `class << 16 | layer`, or [`NO_PLACE`].
    places: Vec<u32>,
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
            layouts: [BindGroupLayoutId::NULL; 4],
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
            layers: [[0; CLASSES]; 2],
            places: Vec::new(),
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
        && room(&mut state.limited, capacities.lights.max(1) as usize)
        && fill(&mut state.said, capacities.lights.max(1) as usize, 0)
        && fill(&mut state.seen, capacities.lights.max(1) as usize, 0);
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
    view_min_z: &'a [f32],
    view_max_z: &'a [f32],
    view_light_pos: &'a [[f32; 4]],
    material_cutoff: &'a [f32],
    material_uv: &'a [[f32; 4]],
    material_rotation: &'a [f32],
}

/// The scene's accessors the columns are taken from, and the frame's pass and cascade view rows (the larger of the
/// host's and the plan's counts).
struct Rows {
    passes: Pass,
    views: CascadeView,
    materials: Material,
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
            view_min_z: &views.column(CascadeView::min_z)[..view_rows],
            view_max_z: &views.column(CascadeView::max_z)[..view_rows],
            view_light_pos: &views.column(CascadeView::light_pos)[..view_rows],
            material_cutoff: materials.column(Material::alpha_cutoff),
            material_uv: materials.column(Material::uv_transform),
            material_rotation: materials.column(Material::uv_rotation),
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
        &shader_key::caster(generation, key::encode(bits), of),
    )
}

/// A key's generation, the draw's bits, and its kind and streams; `None` for a number the table did not give.
fn parts(table: &KeyTable, key: u32) -> Option<(u32, u32, Of)> {
    let (generation, local, of) = shader_key::caster_parts(table.full(key)?);
    Some((generation, key::decode(local), of))
}

/// The slot of `bits`' key, asked for once a run of draws with the same key. [`NO_SLOT`] before the layouts. Asked
/// on the epoch of the device the layouts are of ([`Pipelines::request_on`], the cascade pass's rule): a key of the
/// generation made on a lost device is never described with its dead layouts on the new one.
///
/// A point face's key asks for its [`key::OVER`] twin too: the pipeline its movers are drawn with over the restored
/// still casters, a module of its own that is compiled some frames after it is first asked for. Asked only in the
/// frame a mover first moves, its draws would be skipped then, and the face would hold its still casters alone in the
/// frame the mover first moves; Babylon makes its movers' pipelines before any mover with its warm-up draws
/// (`localShadows.ts`, ADR 0816 §3), so the core makes them with the face's own.
///
/// **The key of the other side of its crossfade is asked for beside it**, and that one's movers' (`beside`:
/// `caster_draws::beside`; the correctness review's C13, the register's K60): made ahead, so the caster's shadow is
/// drawn in the frame a fade ends or starts.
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
    let point = bits & (key::POINT | key::OVER) == key::POINT;
    let over = |bits: u32| point.then_some(bits | key::OVER);
    let mut others = [None; 3];
    if state.asked.0 != key || state.asked.1 == NO_SLOT {
        state.asked = (key, pipelines.request_on(key, NO_SLOT, state.epoch));
        others[0] = over(bits);
    }
    if let Some(beside) = beside.filter(|_| state.asked_beside != key) {
        state.asked_beside = key;
        others[1..].copy_from_slice(&[Some(beside), over(beside)]);
    }
    for other in others.into_iter().flatten() {
        if let Some(key) = key_of(&mut state.keys, state.generation, other, of) {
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
/// light's position, the flip, the biases and the depth range) as the next uniform row. Returns its row.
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
        bias: [
            c.view_depth_bias[view],
            c.view_normal_bias[view],
            c.view_min_z[view],
            c.view_min_z[view] + c.view_max_z[view],
        ],
    };
    let from = row as usize * UNIFORM_STRIDE as usize;
    let bytes = bytes_of(core::slice::from_ref(&record));
    state.uniforms[from..from + bytes.len()].copy_from_slice(bytes);
    state.uniform_rows += 1;
    row
}

/// A placement's class and layer (`places`' entries).
fn place_of(place: u32) -> Option<(usize, u32)> {
    (place != NO_PLACE).then_some(((place >> 16) as usize, place & 0xFFFF))
}

/// Places every local view row of the frame in its light's size class (the module's notes, "Sizes" and "Limits"):
/// `places[view]` its class and layer ([`place_of`]), [`NO_PLACE`] for a row that is not a local view or a light left
/// out; `limited` the lights drawn smaller or left out. Returns the layers each class's spot (`[0]`) and point (`[1]`)
/// arrays hold. Allocates nothing (`places` and `limited` have their room from [`reserve`]).
fn place_views(
    c: &Columns<'_>,
    places: &mut [u32],
    limited: &mut Vec<(u32, u32)>,
) -> [[u32; CLASSES]; 2] {
    let mut layers = [[0u32; CLASSES]; 2];
    limited.clear();
    places.fill(NO_PLACE);
    let views = c.view_flags.len().min(places.len());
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
        let point = work == Work::Point;
        let (kind, faces, most) = if point {
            (1, FACES, names::POINT_CLASSES)
        } else {
            (0, 1, names::SPOT_CLASSES)
        };
        let asked = names::local_class(u32::from(c.view_map_size[at]));
        let wanted = asked.min(most - 1);
        // the class it asks for, else the next smaller with room (Godot's rule)
        let class = (0..=wanted)
            .rev()
            .find(|&class| layers[kind][class] + faces <= names::LOCAL_LAYERS);
        let mut say = |reason| {
            if limited.len() < limited.capacity() {
                limited.push((light, reason));
            }
        };
        match class {
            Some(class) => {
                let first = layers[kind][class];
                layers[kind][class] += faces;
                for (face, view) in (at..end).enumerate().take(faces as usize) {
                    places[view] = (class as u32) << 16 | (first + face as u32);
                }
                if class < asked {
                    say(LIMIT_SMALLER);
                }
            }
            None => say(LIMIT_LEFT_OUT),
        }
        at = end;
    }
    layers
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
    state.layers = place_views(&c, &mut state.places, &mut state.limited);
    if state.layers.iter().flatten().all(|&layers| layers == 0) {
        return;
    }
    let layers = state.layers;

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

    // The room (the module's notes): the graph's passes left after the cascade pass's, less the passes after this one
    // and one for the arrays no row makes; whole faces in row order, as many as fit.
    let room = graph::MAX_PASSES.saturating_sub(
        usize::from(graph.mark())
            + super::passes_after(keys::Pass::LocalShadows, &*kinds, graph, frame)
            + 1,
    );
    let (mut used, mut run_end, mut run_taken) = (0usize, 0usize, false);
    // the arrays made so far this frame, a bit a class: spot maps, point faces (with their cache), point depths
    let (mut spot_made, mut point_made, mut depth_made) = (0u32, 0u32, 0u32);
    for row in 0..c.pass_kind.len() {
        let Some(work) = row_work(&c, row) else {
            continue;
        };
        let view = c.pass_view[row] as usize;
        let place = state.places.get(view).copied().and_then(place_of);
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
        let Some((class, target)) = place else {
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
        let bit = 1u32 << class;
        let mut builder = graph.add_pass(NAME);
        if !point && spot_made & bit == 0 {
            builder.create(
                names::SHADOW_SPOT[class],
                names::shadow_spot(class, layers[0][class]),
            );
            spot_made |= bit;
        }
        if point && point_made & bit == 0 {
            builder
                .create(
                    names::SHADOW_POINT[class],
                    names::shadow_point(class, layers[1][class]),
                )
                .create(
                    names::SHADOW_POINT_SAVED[class],
                    names::shadow_point_saved(class, layers[1][class]),
                );
            point_made |= bit;
        }
        if work == Work::Point && depth_made & bit == 0 {
            builder.create(
                names::SHADOW_POINT_DEPTH[class],
                names::shadow_point_depth(class),
            );
            depth_made |= bit;
        }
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
            class: class as u8,
            layer: target,
            kept: Kept::Nothing,
            full: false,
            over: false,
        };
        match work {
            Work::Spot => {
                let load = if loads {
                    DepthLoad::Load
                } else {
                    step.kept = Kept::Drawn;
                    DepthLoad::Clear(CLEAR_DEPTH)
                };
                builder.depth_at(
                    names::SHADOW_SPOT[class],
                    Subresource::layer(target),
                    load,
                    true,
                );
            }
            Work::Point => {
                let load = if loads {
                    step.over = true;
                    ColorLoad::Load
                } else {
                    step.kept = Kept::Drawn;
                    ColorLoad::Clear(CLEAR_DISTANCE)
                };
                builder
                    .colour_at(
                        names::SHADOW_POINT[class],
                        Subresource::layer(target),
                        load,
                        true,
                    )
                    .depth(
                        names::SHADOW_POINT_DEPTH[class],
                        DepthLoad::Clear(CLEAR_DEPTH),
                        true,
                    );
                if step.over {
                    builder.sample_at(names::SHADOW_POINT_SAVED[class], Subresource::layer(target));
                }
            }
            Work::Copy => {
                // the face's cache layer is the same layer of the class's saved array (the plan's `source_layer`, the
                // same as its `target_layer`, places it among all point lights)
                builder.work(PassWork::Copy);
                let (map, saved) = (names::SHADOW_POINT[class], names::SHADOW_POINT_SAVED[class]);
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
            if work == Work::Point {
                of_view |= key::POINT;
                if step.over {
                    of_view |= key::OVER;
                }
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
    // the arrays no row made this frame (every face of that class kept whole): made, so what they hold survives
    let missing = |made: u32, kind: usize| {
        (0..CLASSES).any(|class| layers[kind][class] != 0 && made & (1 << class) == 0)
    };
    if missing(spot_made, 0) || missing(point_made, 1) {
        let mut builder = graph.add_pass(NAME);
        for class in 0..CLASSES {
            let bit = 1u32 << class;
            if layers[0][class] != 0 && spot_made & bit == 0 {
                builder.create(
                    names::SHADOW_SPOT[class],
                    names::shadow_spot(class, layers[0][class]),
                );
            }
            if layers[1][class] != 0 && point_made & bit == 0 {
                builder
                    .create(
                        names::SHADOW_POINT[class],
                        names::shadow_point(class, layers[1][class]),
                    )
                    .create(
                        names::SHADOW_POINT_SAVED[class],
                        names::shadow_point_saved(class, layers[1][class]),
                    );
            }
        }
        builder.phase(Phase::Shadows);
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
    let kept = [BindGroupLayoutEntry {
        binding: 0,
        visibility: shader_stage::FRAGMENT,
        ty: BindingType::Texture {
            sample: TextureSampleType::Float { filterable: false },
            dimension: TextureViewDimension::D2,
            multisampled: false,
        },
    }];
    let mut layouts = [BindGroupLayoutId::NULL; 4];
    for (at, (label, entries)) in [
        ("localShadows/layout/view", &view[..]),
        ("localShadows/layout/material", &material[..]),
        ("localShadows/layout/instances", &instances[..]),
        ("localShadows/layout/kept", &kept[..]),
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
    // the new maps' clears once a frame, in the module's first run
    let cleared = if run.first {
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

/// A layer never drawn reads as lit (`shadows::clear`): on the first frame of a class's spot or point array, each layer
/// this frame's draws do not clear is cleared (a spot map to the far depth, a point face to the farthest distance) and
/// its face forgotten by the plan's cache, so a face left for a later frame or one the cache thinks it kept is drawn
/// rather than read as shadow.
fn clear_new<D: Device>(state: &LocalShadowsState, frame: &mut CoreFrame<'_, D>) -> Status {
    let mut status = Status::Ok;
    for (point, class) in (0..CLASSES).flat_map(|class| [(false, class), (true, class)]) {
        let layers = state.layers[usize::from(point)][class];
        if layers == 0 {
            continue;
        }
        let name = if point {
            names::SHADOW_POINT[class]
        } else {
            names::SHADOW_SPOT[class]
        };
        if frame.graph.history_valid(name) {
            continue;
        }
        let undrawn = |layer: u32| {
            !state.steps.iter().any(|step| {
                step.kept == Kept::Drawn
                    && step.work != Work::Copy
                    && (step.work == Work::Point) == point
                    && usize::from(step.class) == class
                    && step.layer == layer
            })
        };
        let (target, value) = if point {
            ("point", Cleared::Colour(CLEAR_DISTANCE))
        } else {
            ("spot", Cleared::Depth(CLEAR_DEPTH))
        };
        let done = clear_layers(
            frame,
            name,
            layers,
            undrawn,
            if point {
                CLEAR_POINT_LABEL
            } else {
                CLEAR_SPOT_LABEL
            },
            Label::new(NAME, "clear", target),
            value,
        );
        if done != Status::Ok {
            status = done;
        }
        // each face whose layer was cleared, by the local views placed in it
        let rows = Rows::of(frame.frame);
        let c = columns(&rows);
        for view in 0..c.view_flags.len() {
            let kind = view_kind(&c, view);
            if kind != Some(if point { Work::Point } else { Work::Spot }) {
                continue;
            }
            let Some((placed, layer)) = state.places.get(view).copied().and_then(place_of) else {
                continue;
            };
            if placed == class && layer < layers && undrawn(layer) {
                let face = if point { (layer % FACES) as u8 } else { 0 };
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
/// skipped, a face restored (or drawn over) from a cache array that no longer holds what was saved.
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
    // whether each class's point cache holds what earlier frames saved
    let saved_held: [bool; names::POINT_CLASSES] =
        core::array::from_fn(|class| frame.graph.history_valid(names::SHADOW_POINT_SAVED[class]));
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
        // a restore, or movers drawn over a face, read the face's cache layer: what an earlier frame saved, unless this
        // frame saved it first
        let saved_now = step.over
            && state.steps[..at].iter().any(|before| {
                before.work == Work::Copy
                    && before.kept == Kept::Nothing
                    && (before.light, before.face) == (step.light, step.face)
            });
        let held = saved_held
            .get(usize::from(step.class))
            .copied()
            .unwrap_or(false);
        if (step.kept == Kept::Restored || step.over) && !saved_now && !held {
            forget(frame);
            if step.kept == Kept::Restored {
                // the cache array was made since the save (zeroed): copied, the face would read as shadow everywhere
                continue;
            }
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
        let mut colour = [ColorAttachment {
            view: render_device::TextureViewId::NULL,
            load: ColorLoad::Load,
            store: true,
        }];
        let colours = if point {
            match targets.colour.first() {
                Some(&attachment) => {
                    colour[0] = attachment;
                    1
                }
                None => {
                    if step.kept == Kept::Drawn {
                        forget(frame);
                    }
                    continue;
                }
            }
        } else {
            0
        };
        let kept_view = targets
            .reads
            .first()
            .map(|read| (read.texture.view, read.texture.generation));
        // a face's movers read its cache layer: their group (made once a texture and kept by the cache)
        let kept_group = if step.over {
            let group = kept_view.and_then(|(view, generation)| {
                frame
                    .gpu
                    .bind_group(
                        frame.device,
                        Label::new(NAME, "kept", "maps"),
                        state.layouts[3],
                        &[BindEntry {
                            binding: 0,
                            resource: BindingResource::TextureView(view),
                            generation,
                        }],
                    )
                    .ok()
            });
            match group {
                Some(group) => Some(group),
                None => {
                    result = Err(render_device::DeviceError::BadDescriptor);
                    break;
                }
            }
        } else {
            None
        };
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
            if let Some(group) = kept_group {
                commands.push(PassCommand::SetBindGroup {
                    index: 3,
                    group,
                    offset_first: 0,
                    offset_count: 0,
                });
            }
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
                        color: &colour[..colours],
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
                colour[0].load = ColorLoad::Load;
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
                    color: &colour[..colours],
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
                shader_key::caster_module(key::module_of(local, of.streams), full, kinds)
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
        let count = key::defines(bits, of.streams, &mut names);
        // the local caster template composed for the names of the bits and the whole key (`shader_key`, the
        // composer's link)
        self.keys.full(key).is_some_and(|full| {
            let name = "local_caster";
            shader_key::caster_text(name, LOCAL_CASTER, &names[..count], full, kinds, text)
        })
    }

    pub(super) fn label_of(&self, key: u32) -> Label<'_> {
        let bits = parts(&self.keys, key).map_or(0, |parts| parts.1);
        Label::new(NAME, caster::feature(bits), key::map(bits))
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
        let point = bits & key::POINT != 0;
        let distance = [ColorTarget {
            format: TextureFormat::Rgba16Float,
            blend: None,
            write_mask: 0xF,
        }];
        // group 2 as the key's kind has it: the worlds and the fades, then the kind's own data (`kinds::data`)
        let Some((instances, _)) = self.kind_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        // group 1 likewise: the material's, with the kind's own textures as arrays where it states them
        // (`kinds::arrays`)
        let Some(material) = self.array_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        let layouts = [self.layouts[0], material, instances, self.layouts[3]];
        let layouts = if bits & key::OVER != 0 {
            &layouts[..]
        } else {
            &layouts[..3]
        };
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry,
            fragment_entry: key::has_fragment(bits).then_some("fragment"),
            layouts,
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
            color_targets: if point { &distance } else { &[] },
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
    use super::{key, key_of, parts, LOCAL_CASTER};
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

    #[test]
    fn every_variant_of_the_local_caster_resolves() {
        let names = [
            "NORMAL", "CUTOUT", "FADE", "TURN", "HASHED", "POINT", "OVER", "FRAGMENT",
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
