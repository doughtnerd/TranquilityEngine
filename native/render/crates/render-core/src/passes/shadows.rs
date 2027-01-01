//! The core frame's cascade pass (task C17; design row C17 of `docs/design/0827-render-core/core-frame.md` §5, milestone
//! CM2): every cascaded light's cascades, drawn from the plan's shadow rows into the frame graph's persistent
//! `shadow.cascades`, with the cascade cache's saves and restores; and the shadow receiver's values the colour pass
//! binds.
//!
//! # The contract (seam S0a; layout revision 10, `layouts.md` section 11; ruling R79)
//!
//! **What task F8 writes** (`render-plan`, on a frame with `frame_flags::CORE_FRAME`; the hybrid frame's rows stay the
//! host's, `passes/cascades.rs` reads those). `frame.rs` runs it in two parts (task J1): the casters' row before
//! batching, which lists it; the cascade view rows and the shadow rows inside the casters stage
//! (`casters::run_with`), after it has classified the frame's casters and before it builds the cascades' ranges. So
//! the cascade cache decides on **this frame's** casters: the stage puts a still caster that came, went, moved or
//! started moving (its old box and its new) and each moving caster into the plan's feed
//! (`ShadowPlanner::feed`, `casters/motion.rs`) before the plan reads it, as Babylon's `CasterWatch` feeds its cache
//! in the frame (a caster appears, starts moving or settles: its layers are drawn again that frame). The cache's
//! device epoch is the one the core was last given: `frame::device_attached`, which `render-wasm` calls when it
//! attaches a device (a replacement after a loss included), so the first frame on a new device restores nothing and
//! draws every cascade; `execute_frame` sets it too.
//!
//! - **Cascade view rows (table 9) from row 0**, `PlanSummary.cascade_count` of them. First every light flagged
//!   `light_flags::CASCADED` (the lighting writer's choice: at most `FrameSettings.cascaded_lights`), the frame's main
//!   light (`light_flags::MAIN`) first when it is one, the rest in light row order; a light's cascades one after
//!   another, nearest first, `FrameSettings.shadow_cascades` of them (its own `Light.cascade_count` where that is not
//!   0, at most the tier's: its layers are the tier's). Then the local lights' shadow views
//!   (`cascade_flags::LOCAL_SPOT`, one a spot light; `LOCAL_POINT`, six a point light, a face each, in the order of a cube's layers in WebGPU). A row's `light` is
//!   the light's row in the light table (14); `layer` its layer in the frame graph's target (`shadow.cascades`: the
//!   light's slot times the tier's cascades plus the cascade, so a light keeps its layers while the set of cascaded
//!   lights holds; `shadow.spot`, `shadow.point`: the local light's place among the frame's spot or point maps, times
//!   six faces for a point light); `texture_slot` 0; `view_projection`, `planes` and `plane_count` Babylon's for the
//!   cascade (`CascadedShadowGenerator`'s splits by `FrameSettings.cascade_lambda` over the followed view's near to
//!   `FrameSettings.shadow_distance`, stabilised, the view followed being the first view row with `view_flags::MAIN`);
//!   `split` the cascade's near and far in that view's space; `map_size` the light's map (`FrameSettings.shadow_map_log2`, at least 1,024 for a directional light, a
//!   light's own `shadow_size_log2` first; a spot map half the tier's, a point face a quarter, each at least 256, whatever the light asks for: they are layers of one array a kind); `caster_size`
//!   w `FrameSettings.shadow_caster_threshold` for a cascade; `depth_bias`, and a local view's `normal_bias`, from
//!   `Light.shadow_params` (a cascade's `normal_bias` is 0: no caster of a sun's is moved, its receiver has the bias, K126);
//!   `min_z`, `max_z` the light space depth range; `light_dir` the light's direction; `light_pos` for a local view.
//!   `cascade_flags::CACHED` on a cascade the cache keeps whole this frame.
//! - **Pass rows (table 8) after the host's**: the host writes the views' geometry rows (kind 7) from row 0,
//!   `FrameSettings.pass_count` of them; F8 appends the casters' row (kind 1, which the casters stage reads first) and
//!   then, a light at a time in cascade view row order, its shadow rows: kind 2 a cascade (`view` its cascade view row,
//!   `which` all, still or moving), kind 3 a spot map, kind 4 a point face, **kind 5 a cache restore and kind 6 a cache
//!   save** (`pass_kind::CACHE_RESTORE`, `CACHE_SAVE`, as the layout's constants and plan and pass both read them;
//!   S0a's stub had them the other way round). A cascade's rows in the cache's order: all, or still, then its save,
//!   then its restore, then moving. Each with `graph_target` (`SHADOW_TARGET_CASCADES` 1 for kind 2 and the cascades'
//!   saves and restores, `SPOT` 2, `POINT` 3), `target_layer` the layer it draws or restores into, `source_layer` the
//!   cache layer it saves into or restores from (kinds 5 and 6: the saved array has a layer for each layer of the
//!   cascades', so it is the cascade's own layer), `load_mask` bit 0 set to draw over what the layer holds (a moving
//!   pass after a restore or a save), `target_slot` and `source_slot` 0, `group` 0. The frame's `pass_count` and
//!   `cascade_count` (settings and summary) count every row, the host's included; on a core frame the cascade count is
//!   the plan's (0 without a `MAIN` view, whatever the host wrote). A frame with no shadowed light (or
//!   `FrameSettings.shadow_quality` off) has no row of kinds 2 to 6.
//! - **A shadow row's `flags`** (CM3 seam S0i: the contract; task D8b4: the plan's half, `ShadowIn.clusters`).
//!   `pass_flags::CLUSTERS` is allowed on a cascade's rows (kind 2: all, still and
//!   moving alike) and on no other shadow row; it means **the clusters draw their instances into this layer**. The
//!   casters stage already reads it: a row with the flag lists no caster of a drawable flagged
//!   `drawable_flags::CLUSTERED` (`casters/cascades.rs`), so the plain mesh and the clusters never both cast. The
//!   plan sets it from **one input, whether the clusters can draw this frame** (a `bool` of `ShadowIn`'s that
//!   `frame.rs` gives it; the kind that draws the clusters' casters says how it is known), on every cascade row of
//!   the frame or on none: two cascades never differ in it. **A change of that input from one plan to the next is a
//!   change of what every cascade's layer holds**, so the plan lets every cascade's cache go as
//!   `ShadowPlanner::forget_layers` does for all of them (each is drawn whole that frame: its casters went from one
//!   way of drawing to the other, and a kept layer would hold the old way's). The input is not a part of a row's
//!   `key`. No other bit of `pass_flags` has a meaning on a shadow row.
//!
//! **What this pass tells F8** ([`execute`]): the layers the cache must not keep, `ShadowPlanner::forget_layers`, read
//! by the next plan. A layer drawn on a clear (all or still) with some of its casters skipped (a pipeline or a
//! cutout's texture not ready, a mesh not committed, no room in the list), as Babylon's cache is told `drew(false)`
//! when a caster's shader is not ready; a layer restored from a saved array that does not hold what was saved (made
//! again); every layer the frame drew or restored when the device refused it. Without this the cache keeps a layer
//! drawn without a caster until its refresh.
//!
//! # What this pass does
//!
//! **Which rows.** The pass rows of kinds 2, 5 and 6 whose `graph_target` is `SHADOW_TARGET_CASCADES`, in row order,
//! over the larger of `FrameSettings.pass_count` and `PlanSummary.pass_count` (F8 sets both alike); the cascade view
//! rows over the larger of the two `cascade_count`s. A row whose layer is outside the arrays, whose view is no cascade
//! (a local view) or is reverse-Z (which Babylon's WebGPU engine never draws; the depth would clear to 0 and test
//! greater) is passed over. **The cache decides nothing here** (ruling (a)): a row is performed as F8 wrote it.
//!
//! **The graph** ([`setup`]). One graph pass a row, each in `Phase::Shadows`, in row order (a pass has one depth
//! attachment of one layer, ruling R80): a cascade draws layer `target_layer` of `shadow.cascades`, cleared to the far
//! depth (1) or loaded as `load_mask` bit 0 says; a restore copies layer `source_layer` of `shadow.cascades.saved` into
//! layer `target_layer`; a save copies layer `target_layer` into layer `source_layer` of the saved array. The first pass
//! creates both, persistent: `shadow.cascades` at `FrameSettings.cascaded_lights × shadow_cascades` layers
//! ([`names::shadow_cascades`]), the saved array as many ([`names::shadow_cascades_saved`]: a cascade has at most
//! one cache layer), both at the largest map size of the frame (the tier's, at least 1,024, or a cascade row's own
//! `map_size` when larger). A tier change or a new device remakes them (the graph's rule) and loses what they held.
//! A frame with no such row declares and draws nothing, but for one whose cascade view rows keep a cascade whole
//! (`CACHED`, nothing to draw): then one pass makes the arrays and draws nothing, so the kept layers survive and the
//! colour pass still reads them.
//!
//! **Room.** The graph holds [`graph::MAX_PASSES`] passes a frame (64: its pass sets are bit masks), and a row is a
//! pass, so a frame with many maps to draw (a tier's first frame, every cascade and face at once) has more rows than
//! room. The pass declares only the rows that fit beside the passes after it ([`super::passes_after`]) and the local
//! shadow pass's share (its rows, at most half the room, and one pass for its arrays), in whole layers (a layer's
//! rows, its save and restore with them, or none), the nearest cascade of every cascaded light first, the main light
//! first ([`choose_layers`]). A layer left out is told to the plan (`ShadowPlanner::forget_layers`, in [`execute`]) as
//! one drawn without its casters is, so it is never kept as drawn and is drawn on a later frame, once the layers drawn
//! before it are kept; until then the colour pass samples what the layer held.
//!
//! **Executing** ([`execute`]): one encoder, the rows in order. A copy row is the graph's copy ([`graph::copy`],
//! `Device::texture_copy`, ruling (b)). A cascade row is one render pass (more when its commands outgrow their room,
//! the later ones loading), its draws the casters stage's ranges for the row (`PassSpan`, table 10, the instance
//! streams): each range once a submesh whose material casts and is opaque or a cutout, as the hybrid's pass draws them.
//!
//! **Which pipeline** ([`caster`]): the hybrid's caster key and shader, the mesh's colour bytes and a cutout's UV
//! rotation besides. A cutout tests its **base colour texture**'s alpha (the core frame's texture table,
//! `GpuContext::material_binding`, as Babylon's shadow shader samples the diffuse or albedo texture) against
//! `alpha_cutoff`, through `uv_transform` (a zero scale read as 1) and `uv_rotation`; a cutout with no texture or no
//! UV set is drawn solid (Babylon's), and one whose texture is not bound yet is skipped that frame (never drawn as a
//! solid card, the geometry pass's rule). A key is asked for with the pass's layouts' generation from the frame after
//! they are made; a draw whose pipeline is not ready is skipped and counted by the manager. A skipped draw leaves its
//! layer to be drawn again (above). F8 writes `DEPTH_CLAMP` and `FLIP_Y` on every cascade (Babylon's cascaded
//! `depthClamp`, and WebGPU's upside-down render targets): a solid caster's depth is clamped in a fragment stage, and
//! the winding turns.
//!
//! **Timing.** A cascade row's first render pass is timed under `PASS_NAME_SHADOW_FIRST + i`, `i` the light's place
//! among the frame's shadowed lights in light row order (every light with a cascade view row, cascaded or local),
//! the last name taking the lights past `SHADOW_MOST`. Copies are not timed (the device times render passes only).
//!
//! **The receiver** ([`receiver`], [`receiver::light_values`]): a slot a cascaded light, in cascade view row order (a
//! light's consecutive cascade rows), filled in `setup` whenever the pass declares the arrays; count 0 otherwise.
//!
//! **Plain directional maps** (task C18). Every casting directional light the frame does not cascade (the sun on a
//! tier of `shadow_cascades` 1; each one past the tier's `cascaded_lights`) has one map, Babylon's `ShadowGenerator`
//! (`fitShadowArea`; no cache: drawn whole every frame; a caster nearer the light than its box is clamped to the near
//! plane, `DEPTH_CLAMP`, but where the light filters with PCSS, whose range begins earlier instead), at most
//! `render_plan::shadows::PLAIN_MAPS_MOST` (4) of them, the main light first. **Where it lives:** a layer of
//! `shadow.cascades` after the cascades' layers, from `shadows_plan::cascade_layers(settings)` (0 on a tier of one
//! cascade, so Low's array is the plain map alone), the array grown to them ([`names::shadow_cascades_with_plain`]).
//! A row is plain by its layer alone: no layout changes, the cascade contract keeps its rows, kinds and targets, the
//! receiver keeps its one array binding, and the local pass's arrays are untouched. A second array (or the spot
//! array, whose maps are perspective and half the size) would have added a binding to the colour pass, a graph
//! target and a pass kind for four maps at most. The saved array keeps the cascades' layers only (a plain map saves
//! nothing), and is declared only on a tier with cascades. Worst frame: four extra full caster passes at the
//! directional map size (Ultra: 4,096², 64 MiB a layer, 256 MiB more), every frame. Its receiver slot is flagged plain
//! (`light.y` 1, [`receiver::LightInputs::plain`]); the colour shader reads it with Babylon's plain functions.
//!
//! **A layer never drawn reads as lit.** WebGPU makes a texture zeroed, and depth 0 reads as shadow everywhere. On
//! the frame `shadow.cascades` is made (`GraphState::history_valid` false), [`execute`] clears every layer the frame
//! does not clear by drawing it (a layer left for want of room, one the plan restores or keeps) to the far depth
//! ([`clear::clear_layers`], render passes labelled `shadows/clear/cascades`) and tells the plan to forget it. A
//! restore from a saved array made since the save is skipped (it would copy zeros) and forgotten. The local pass
//! does the same for `shadow.spot` and `shadow.point` (far depth).
//!
//! **Left to the host or to later work:** skinned and morphed casters are drawn in their bind pose (as the geometry
//! pass draws them); a blended surface's depth prepass casters and a `SHADOW_MOVES` material are not drawn (the
//! hybrid's rule: their shaders are the host's), the latter unless its row names the code that moves it
//! (`kinds/mesh.rs`, "What casts").
//!
//! **Memory.** [`reserve`] sizes every list from the capacities; `setup` and `execute` allocate nothing on the core's
//! heap (a module's text is the pipeline manager's, once a key).

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{
    cascade_flags, caster_key, gpu, light_flags, pass_kind, pass_name, shadow_target,
};
use render_abi::{
    Capacities, CascadeView, Instance, Light, Material, Pass, Status,
};
use render_device::{
    buffer_usage, shader_stage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, CompareFunction, DepthLoad, DepthState,
    Device, PassCommand, RenderPassDesc, RenderPipelineDesc,
    SamplerBinding, ShaderId, TextureFormat, TextureSampleType, TextureViewDimension, Topology,
    VertexBufferLayout, VertexStep,
};
use render_shader::lighting::{ShadowsInputs, SHADOW_CASCADES, SHADOW_LIGHTS};

use super::kinds::Run;
use super::caster_draws;
use super::shader_key::{self, Of};
use super::kinds::tables::{self, CasterTables};
use super::kinds::{self, DrawRecord, End, Kinds};
use super::scene::{bytes_of, draws_of, fill, room};
use super::{shader, CoreFrame};
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{self, names, GraphState, PassId, PassWork, Phase, Subresource};
use crate::pipeline::keys::{self, KeyTable};
use crate::pipeline::{PipelineSource, Pipelines, NO_SLOT};
use crate::results::short;
use crate::FrameContext;

mod caster;
mod clear;
mod receiver;

use render_plan::shadows as shadows_plan;

use caster::GENERATION_SHIFT;
pub(in crate::passes) use clear::clear_layers;
use receiver::{CascadeRow, LightInputs};
// the local maps take the same kernel and the same filter of a light's softness, filter and tier
pub(in crate::passes) use receiver::{kernel, pcss, PHYSICAL_SOFTNESS};

/// The pass's name: its graph passes', its labels' first part.
const NAME: &str = keys::Pass::Shadows.name();
/// The render pass, as the device labels it.
const PASS_LABEL: &str = "shadows/casters/cascades";
/// A new array's layer cleared with nothing drawn (`clear`), as the device labels it.
const CLEAR_LABEL: &str = "shadows/clear/cascades";
/// What a drawn layer is cleared to: the far depth (depth 0 to 1, tested less-or-equal).
const CLEAR_DEPTH: f32 = 1.0;
/// The bytes between two rows of a uniform buffer read at an offset (WebGPU's `minUniformBufferOffsetAlignment`).
const UNIFORM_STRIDE: u32 = 256;
/// The generations a key holds.
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - GENERATION_SHIFT);
/// The commands one device pass takes; a cascade with more is drawn in several, the later ones loading.
const COMMANDS: usize = 4096;
/// The full keys the pass's table has room for before it grows (a frame that asks for a new pipeline).
const KEYS_ROOM: usize = 256;
/// `Pass.load_mask`'s depth bit: 1 loads what the layer holds, 0 clears it.
const LOAD_DEPTH: u8 = 1;
/// The largest map a tier names (`1 << 15`): a larger `shadow_map_log2` is read as this.
const LARGEST_LOG2: u8 = 15;

/// One row the frame performs, in row order: a cascade's draws, or a copy.
#[derive(Clone, Copy, Debug)]
struct Step {
    /// Its graph pass.
    pass: PassId,
    /// A copy (a save or a restore): the graph's copy, nothing drawn.
    copy: bool,
    /// A cascade: its draws, `draws[first..first + count]`, its uniform record's row and its timing's name.
    first: u32,
    count: u32,
    uniform: u32,
    name: u32,
    /// The layer of `shadow.cascades` it draws or restores into.
    layer: u16,
    /// What the plan's cache counts on: a draw that clears its layer (the still casters, or all), whose every caster
    /// must be drawn for the layer to be kept; or a restore, whose saved layer must hold what was saved.
    kept: Kept,
    /// Some of its draws had no room in the frame's list.
    full: bool,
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
pub struct ShadowsState {
    /// The `Shadows` block's values for the colour pass (the module's notes).
    receiver: ShadowsInputs,

    /// What the buffers hold at most, from the last `reserve`: uniform rows (one a cascade row), material rows,
    /// instances.
    want: [u32; 3],
    /// The device the layouts and buffers are of; 0 before the first.
    epoch: u32,
    /// The layouts made so far (wrapping inside [`GENERATIONS`], never 0 after the first): the keys' generation.
    generation: u32,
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

    /// This frame's rows, draws and slots.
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
    /// The last key asked for and its slot: a run of draws with one key asks the manager once.
    asked: (u32, u32),
    /// The last key the other side of whose crossfade was asked for, as once a run.
    asked_beside: u32,
    /// The cascade rows' uniform records (`gpu::CascadeUniforms`), a row each.
    uniforms: Vec<u8>,
    uniform_rows: u32,
    /// The cutout materials' records (`gpu::CasterMaterial`), at their material row's place; the rows written this
    /// frame are `material_low..material_high`, and the frame each row was last written in.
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
    /// The instances the frame's cascades draw: from `instance_base`, `instance_count` of them.
    instance_base: u32,
    instance_count: u32,
    /// The device pass's commands.
    commands: Vec<PassCommand>,
    /// The layers whose rows `setup` left out of the graph this frame for want of room (the module's notes, "Room"),
    /// bit `n` layer `n`: what `execute` tells the plan to forget.
    deferred: u32,
    /// The layers `shadow.cascades` has this frame (cascades and plain maps), 0 when `setup` declared nothing: on the
    /// array's first frame `execute` clears every one the frame does not clear by drawing it (the module's notes,
    /// "A layer never drawn").
    layers: u32,
}

impl Default for ShadowsState {
    fn default() -> Self {
        ShadowsState {
            receiver: ShadowsInputs::default(),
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
            deferred: 0,
            layers: 0,
        }
    }
}

/// Grows the pass's scratch to `capacities`: called from `frame_begin` (`super::reserve`), the only place the pass
/// allocates.
pub fn reserve(state: &mut ShadowsState, capacities: &Capacities) -> Status {
    let passes = capacities.passes.max(1);
    let materials = capacities.materials.max(1);
    state.want = [passes, materials, capacities.instances.max(1)];
    let fits = room(&mut state.steps, passes as usize)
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
        && room(&mut state.commands, COMMANDS);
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
    pass_source_layer: &'a [u16],
    pass_load: &'a [u8],
    view_light: &'a [u32],
    view_layer: &'a [u8],
    view_flags: &'a [u16],
    view_map_size: &'a [u16],
    view_projection: &'a [[f32; 16]],
    view_depth_bias: &'a [f32],
    view_normal_bias: &'a [f32],
    view_min_z: &'a [f32],
    view_max_z: &'a [f32],
    view_light_dir: &'a [[f32; 4]],
    view_split: &'a [[f32; 2]],
    light_filter: &'a [u8],
    light_params: &'a [[f32; 4]],
    light_source: &'a [f32],
    light_flags: &'a [u16],
    material_cutoff: &'a [f32],
    material_uv: &'a [[f32; 4]],
    material_rotation: &'a [f32],
}

/// The scene's accessors the columns are taken from, and the frame's pass and cascade view rows (the larger of the
/// host's and the plan's counts).
struct Rows {
    passes: Pass,
    views: CascadeView,
    lights: Light,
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
            lights: scene.lights(),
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
        lights,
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
            pass_source_layer: &passes.column(Pass::source_layer)[..pass_rows],
            pass_load: &passes.column(Pass::load_mask)[..pass_rows],
            view_light: &views.column(CascadeView::light)[..view_rows],
            view_layer: &views.column(CascadeView::layer)[..view_rows],
            view_flags: &views.column(CascadeView::flags)[..view_rows],
            view_map_size: &views.column(CascadeView::map_size)[..view_rows],
            view_projection: &views.column(CascadeView::view_projection)[..view_rows],
            view_depth_bias: &views.column(CascadeView::depth_bias)[..view_rows],
            view_normal_bias: &views.column(CascadeView::normal_bias)[..view_rows],
            view_min_z: &views.column(CascadeView::min_z)[..view_rows],
            view_max_z: &views.column(CascadeView::max_z)[..view_rows],
            view_light_dir: &views.column(CascadeView::light_dir)[..view_rows],
            view_split: &views.column(CascadeView::split)[..view_rows],
            light_filter: lights.column(Light::shadow_filter),
            light_params: lights.column(Light::shadow_params),
            light_source: lights.column(Light::source_size),
            light_flags: lights.column(Light::flags),
            material_cutoff: materials.column(Material::alpha_cutoff),
            material_uv: materials.column(Material::uv_transform),
            material_rotation: materials.column(Material::uv_rotation),
        }
    }
}

/// Whether cascade view row `view` is a cascade (not a local light's view).
fn is_cascade(c: &Columns<'_>, view: usize) -> bool {
    c.view_flags
        .get(view)
        .is_some_and(|flags| flags & (cascade_flags::LOCAL_SPOT | cascade_flags::LOCAL_POINT) == 0)
}

/// Whether pass row `row` is one of this pass's: a cascade, a save or a restore of `shadow.cascades`.
fn is_ours(c: &Columns<'_>, row: usize) -> bool {
    let kind = c.pass_kind[row];
    c.pass_target[row] == shadow_target::CASCADES
        && (kind == pass_kind::CASCADE
            || kind == pass_kind::CACHE_RESTORE
            || kind == pass_kind::CACHE_SAVE)
}

/// Light `light`'s place among the frame's shadowed lights (every light a cascade view row names), in light row order.
fn light_place(c: &Columns<'_>, light: u32) -> u32 {
    let mut place = 0;
    for (at, &other) in c.view_light.iter().enumerate() {
        // each light below `light` once: at its first row
        if other < light && !c.view_light[..at].contains(&other) {
            place += 1;
        }
    }
    place
}

/// The pass's key of `generation` and a draw's `bits` ([`caster::encode`]) for a draw of `of`'s kind and streams:
/// its number in `table`.
fn key(table: &mut KeyTable, generation: u32, bits: u32, of: Of) -> Option<u32> {
    table.key(
        keys::Pass::Shadows.id(),
        &shader_key::caster(generation, caster::encode(bits), of),
    )
}

/// A key's generation, the draw's bits, and its kind and streams; `None` for a number the table did not give.
fn parts(table: &KeyTable, key: u32) -> Option<(u32, u32, Of)> {
    let (generation, local, of) = shader_key::caster_parts(table.full(key)?);
    Some((generation, caster::decode(local), of))
}

/// The slot of `bits`' key, asked for once a run of draws with the same key. [`NO_SLOT`] before the layouts. Asked
/// on the epoch of the device the layouts are of ([`Pipelines::request_on`]): in the frame a new device is first
/// serviced, `setup` still holds the generation of the device before (the layouts are made in `execute`, after the
/// service), and such a key is never described with those dead layouts on the new device (the manager's notes).
///
/// **The key of the other side of its crossfade is asked for beside it** (`beside`: `caster_draws::beside`; the
/// correctness review's C13, the register's K60): made ahead, so the caster's shadow is drawn in the frame a fade
/// ends or starts.
fn slot_of(
    state: &mut ShadowsState,
    pipelines: &mut Pipelines,
    bits: u32,
    beside: Option<u32>,
    of: Of,
) -> u32 {
    if state.generation == 0 || !caster::bits_are_valid(bits) {
        return NO_SLOT;
    }
    let Some(key) = key(&mut state.keys, state.generation, bits, of) else {
        return NO_SLOT;
    };
    if state.asked.0 != key || state.asked.1 == NO_SLOT {
        state.asked = (key, pipelines.request_on(key, NO_SLOT, state.epoch));
    }
    if let Some(beside) = beside.filter(|_| state.asked_beside != key) {
        state.asked_beside = key;
        if let Some(beside) = self::key(&mut state.keys, state.generation, beside, of) {
            pipelines.request_on(beside, NO_SLOT, state.epoch);
        }
    }
    state.asked.1
}

/// Writes cutout material row `row`'s record (`gpu::CasterMaterial`: the cutoff, the rotation's cosine and sine, the
/// UV set's scale and offset), once a frame.
fn write_material(state: &mut ShadowsState, c: &Columns<'_>, row: u32) {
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
    // the geometry pass's `transform_uv`: a zero scale reads 1, a rotation of 0 (or not a number) none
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

/// Plans cascade row `row`'s casters into `state.draws` through the frame's kinds (`caster_draws::plan_row`: each
/// range of its list, each a submesh, a range of both handednesses twice; then the kinds' casters that are not
/// ranges), asking for their keys. Returns how many it planned, and how many the frame's list had no room for.
#[allow(clippy::too_many_arguments)]
fn plan_draws<K: Kinds>(
    state: &mut ShadowsState,
    kinds: &mut K,
    c: &Columns<'_>,
    tables: &CasterTables<'_>,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
    row: usize,
    view: usize,
) -> (u32, u32) {
    let flags = c.view_flags[view];
    let mut of_view = 0;
    if flags & cascade_flags::DEPTH_CLAMP != 0 {
        of_view |= caster_key::CLAMP;
    }
    if flags & cascade_flags::FLIP_Y != 0 {
        of_view |= caster_key::FLIP_Y;
    }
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

/// Writes cascade view row `view`'s uniform record (`gpu::CascadeUniforms`) as the next uniform row. Returns its row.
fn write_uniform(state: &mut ShadowsState, c: &Columns<'_>, view: usize) -> u32 {
    let row = state.uniform_rows;
    let light = c.view_light_dir[view];
    let flip = if c.view_flags[view] & cascade_flags::FLIP_Y != 0 {
        -1.0
    } else {
        1.0
    };
    let record = gpu::CascadeUniforms {
        view_projection: c.view_projection[view],
        light: [light[0], light[1], light[2], flip],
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

/// The receiver's values: a slot a shadowed sun (a cascaded light's consecutive cascade rows, or a plain map's one row:
/// its layer at `plain_first` or past it), in cascade view row order, but the frame's main light (`light_flags::MAIN`)
/// first, so the sun the colour pass shadows always has a slot.
fn fill_receiver(
    state: &mut ShadowsState,
    c: &Columns<'_>,
    frame: &FrameContext,
    map_size: u32,
    plain_first: u32,
) {
    let settings = &frame.settings;
    let main = |light: u32| {
        c.light_flags
            .get(light as usize)
            .is_some_and(|f| f & light_flags::MAIN != 0)
    };
    let plain = |view: usize| u32::from(c.view_layer[view]) >= plain_first;
    let mut count = 0usize;
    // the main light's slot, then the others'
    for mains in [true, false] {
        let mut view = 0usize;
        while view < c.view_light.len() && count < SHADOW_LIGHTS {
            if !is_cascade(c, view) {
                view += 1;
                continue;
            }
            let light = c.view_light[view];
            let first = view;
            let is_plain = plain(first);
            let mut rows = [CascadeRow::default(); SHADOW_CASCADES];
            let mut cascades = 0usize;
            while view < c.view_light.len()
                && c.view_light[view] == light
                && is_cascade(c, view)
                && plain(view) == is_plain
                && !(is_plain && view > first)
            {
                if cascades < SHADOW_CASCADES {
                    rows[cascades] = CascadeRow {
                        view_projection: c.view_projection[view],
                        split: c.view_split[view],
                        min_z: c.view_min_z[view],
                        max_z: c.view_max_z[view],
                    };
                    cascades += 1;
                }
                view += 1;
            }
            if main(light) != mains {
                continue;
            }
            let at = light as usize;
            let inputs = LightInputs {
                row: light,
                filter: c.light_filter.get(at).copied().unwrap_or(0),
                softness: c.light_params.get(at).map_or(0.0, |params| params[2]),
                normal_bias: c.light_params.get(at).map_or(0.0, |params| params[1]),
                source_size: c.light_source.get(at).copied().unwrap_or(0.0),
                tier_flags: settings.tier_flags,
                cascade_blend: settings.cascade_blend,
                map_size,
                first_layer: u32::from(c.view_layer[first]),
                plain: is_plain,
            };
            state.receiver.lights[count] = receiver::light_values(&inputs, &rows[..cascades]);
            count += 1;
        }
    }
    state.receiver.count = count as u32;
}

/// Declares the frame's cascade rows into the graph (one pass a row, as many layers' rows as there is room for: the
/// module's notes), plans their draws and asks
/// for their pipeline keys, before the pipeline manager is serviced; first of the core frame's passes. Fills the
/// receiver. Allocates nothing. A frame with no row of the pass's (and no cascade kept whole) declares nothing.
pub fn setup<K: Kinds>(
    state: &mut ShadowsState,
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
    state.receiver = ShadowsInputs::default();
    state.deferred = 0;
    state.layers = 0;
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
    let ours = (0..c.pass_kind.len()).any(|row| is_ours(&c, row));
    let kept = (0..c.view_flags.len())
        .any(|view| is_cascade(&c, view) && c.view_flags[view] & cascade_flags::CACHED != 0);
    if !ours && !kept {
        return;
    }

    // The arrays: a layer a cascade of every cascaded light the tier allows (none on a tier of one cascade), then a
    // layer a plain map the frame has, at the largest map of the frame.
    let settings = &frame.settings;
    let lights = u32::from(settings.cascaded_lights).clamp(1, names::MAX_CASCADED_LIGHTS);
    let cascades = u32::from(settings.shadow_cascades).clamp(1, names::MAX_CASCADES);
    let cascade_layers = shadows_plan::cascade_layers(settings);
    let mut layers = cascade_layers;
    let mut map_size = names::cascade_size(1 << settings.shadow_map_log2.min(LARGEST_LOG2));
    for view in 0..c.view_map_size.len() {
        if is_cascade(&c, view) {
            map_size = map_size.max(u32::from(c.view_map_size[view]).min(1 << LARGEST_LOG2));
            let layer = u32::from(c.view_layer[view]);
            if layer >= cascade_layers && layer < cascade_layers + PLAIN_MOST {
                layers = layers.max(layer + 1);
            }
        }
    }
    let arrays = (
        names::shadow_cascades_with_plain(map_size, cascade_layers, layers - cascade_layers),
        names::shadow_cascades_saved(map_size, cascade_layers),
    );
    // the saved array only where there are cascades to save (a tier of one cascade has none)
    let saves = cascade_layers != 0;

    // The instances the cascade rows draw, uploaded once.
    let spans = frame.casters.spans();
    let (mut low, mut high) = (u32::MAX, 0u32);
    for row in 0..c.pass_kind.len() {
        if is_ours(&c, row) && c.pass_kind[row] == pass_kind::CASCADE {
            let span = spans.get(row).copied().unwrap_or_default();
            let total = frame.casters.instances;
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

    // The room (the module's notes): whole layers, nearest cascades and the main light first, as many as fit.
    let mut wanted = [0u8; LAYERS];
    for row in 0..c.pass_kind.len() {
        if let Some(target) = performed(&c, row, layers, cascade_layers) {
            wanted[target as usize] = wanted[target as usize].saturating_add(1);
        }
    }
    let room = graph::MAX_PASSES
        .saturating_sub(
            usize::from(graph.mark())
                + super::passes_after(keys::Pass::LocalShadows, &*kinds, graph, frame)
                + kinds.passes_wanted(keys::Pass::LocalShadows, graph, frame),
        );
    let local = super::local_shadows::rows_wanted(frame);
    let local_share = if local == 0 {
        0
    } else {
        1 + local.min(room / 2)
    };
    let (chosen, deferred) = choose_layers(
        &wanted,
        if cascade_layers == 0 {
            0
        } else {
            lights as usize
        },
        cascades as usize,
        cascade_layers as usize..layers as usize,
        room.saturating_sub(local_share),
    );
    state.deferred = deferred;

    let declare = |builder: &mut graph::PassBuilder<'_>| {
        builder.create(names::SHADOW_CASCADES, arrays.0);
        if saves {
            builder.create(names::SHADOW_CASCADES_SAVED, arrays.1);
        }
    };
    let mut created = false;
    for row in 0..c.pass_kind.len() {
        let Some(target) = performed(&c, row, layers, cascade_layers) else {
            continue;
        };
        let bit = layer_bit(target as u16);
        if chosen & bit == 0 {
            continue;
        }
        if state.steps.len() == state.steps.capacity() {
            state.deferred |= bit;
            continue;
        }
        let kind = c.pass_kind[row];
        let source = u32::from(c.pass_source_layer[row]);
        let view = c.pass_view[row] as usize;
        let mut builder = graph.add_pass(NAME);
        if !created {
            declare(&mut builder);
            created = true;
        }
        builder.phase(Phase::Shadows);
        let (saved, map) = (names::SHADOW_CASCADES_SAVED, names::SHADOW_CASCADES);
        let mut step = Step {
            pass: PassId::NONE,
            copy: kind != pass_kind::CASCADE,
            first: 0,
            count: 0,
            uniform: 0,
            name: 0,
            layer: target as u16,
            kept: if kind == pass_kind::CACHE_RESTORE {
                Kept::Restored
            } else {
                Kept::Nothing
            },
            full: false,
        };
        if kind == pass_kind::CASCADE {
            let load = if c.pass_load[row] & LOAD_DEPTH != 0 {
                DepthLoad::Load
            } else {
                step.kept = Kept::Drawn;
                DepthLoad::Clear(CLEAR_DEPTH)
            };
            builder.depth_at(map, Subresource::layer(target), load, true);
        } else {
            builder.work(PassWork::Copy);
            if kind == pass_kind::CACHE_RESTORE {
                builder.copy(
                    saved,
                    Subresource::layer(source),
                    map,
                    Subresource::layer(target),
                );
            } else {
                builder.copy(
                    map,
                    Subresource::layer(target),
                    saved,
                    Subresource::layer(source),
                );
            }
        }
        if !step.copy {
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
            );
            step.count = count;
            step.full = left_out != 0;
            state.draws_left_out += left_out;
            let place = light_place(&c, c.view_light[view]);
            step.name = pass_name::SHADOW_FIRST + place.min(pass_name::SHADOW_MOST - 1);
            // the graph buffers the row's records name (a kind's own)
            state
                .kind_buffers
                .declare(&mut builder, &state.draws[step.first as usize..]);
        }
        step.pass = builder.id();
        state.steps.push(step);
    }
    if !created {
        // every cascade kept whole: the arrays are made, nothing is drawn, and what they hold survives
        let mut builder = graph.add_pass(NAME);
        declare(&mut builder);
        builder.phase(Phase::Shadows);
    }
    state.layers = layers;
    fill_receiver(state, &c, frame, map_size, cascade_layers);
}

/// Makes the pass's layouts on `frame`'s device the first time it draws there (a new generation, whose keys `setup`
/// asks for from the next frame). The ids of the device before are dead with it: nothing is destroyed here.
fn attach<D: Device>(state: &mut ShadowsState, frame: &mut CoreFrame<'_, D>) -> Status {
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
        ("shadows/layout/view", &view[..]),
        ("shadows/layout/material", &material[..]),
        ("shadows/layout/instances", &instances[..]),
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
    let made = frame
        .gpu
        .buffer(
            frame.device,
            Label::new(NAME, feature, "cascades"),
            bytes,
            usage | buffer_usage::COPY_DST,
        )
        .ok()?;
    *held_bytes = bytes;
    Some(made)
}

/// The groups every cascade row draws with: the view's (read at each row's offset), the instances', and the solid
/// draws' material group (no texture tested: the white fallback). `None` when the device refused something.
fn upload<D: Device>(
    state: &mut ShadowsState,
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

    let label = |feature| Label::new(NAME, feature, "cascades");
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
    state: &ShadowsState,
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
        // the table makes a sampler once a device: the layouts' generation steps with the device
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
            Label::new(NAME, feature, "cascades"),
            layout,
            &entries,
        )
        .ok()
}

/// Performs the frame's rows in order (the module's notes): a copy row's copy, a cascade row's draws into its layer.
/// A draw whose pipeline is not ready, or whose cutout texture is not bound, is skipped. Allocates nothing on the
/// core's heap. A frame that declared nothing does nothing.
pub fn execute<D: Device>(
    state: &mut ShadowsState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    // a key the table had no room for is a caster skipped: said once (`KeyTable`'s notes)
    state
        .keys
        .say_refused(keys::Pass::Shadows.id(), &mut frame.frame.results);
    // and draws the frame's list had no room for (their layers are drawn again: `Step::full`), once with the count
    let results = &mut frame.frame.results;
    results.push_short(short::CASCADE_DRAWS, state.draws_left_out);
    // the layers left for a later frame (the module's notes, "Room"): the plan draws them again rather than keep them
    let deferred = core::mem::take(&mut state.deferred);
    if deferred != 0 {
        frame.frame.shadow_plan.forget_layers(deferred);
    }
    let mut forget = 0u32;
    // a layer never drawn reads as lit (`clear`): on the array's first frame, every layer this frame does not clear by
    // drawing it is cleared to the far depth, and forgotten
    let layers = state.layers.min(LAYERS as u32);
    let cleared = if run.first && layers != 0 && !frame.graph.history_valid(names::SHADOW_CASCADES)
    {
        let mut drawn = 0u32;
        for step in &state.steps {
            if step.kept == Kept::Drawn {
                drawn |= layer_bit(step.layer);
            }
        }
        let undrawn = ((1u64 << layers) - 1) as u32 & !drawn;
        forget |= undrawn;
        clear_layers(
            frame,
            names::SHADOW_CASCADES,
            layers,
            |layer| undrawn & layer_bit(layer as u16) != 0,
            CLEAR_LABEL,
            Label::new(NAME, "clear", "cascades"),
            CLEAR_DEPTH,
        )
    } else {
        Status::Ok
    };
    if state.steps.is_empty() {
        if forget != 0 {
            frame.frame.shadow_plan.forget_layers(forget);
        }
        return cleared;
    }
    let status = perform(state, run, frame, &mut forget);
    let status = if cleared != Status::Ok {
        cleared
    } else {
        status
    };
    if status != Status::Ok {
        // a refused device: nothing the frame drew, restored or saved is counted on (a save that was never made would
        // be restored as zeros: full shadow)
        for step in &state.steps {
            forget |= layer_bit(step.layer);
        }
    }
    if forget != 0 {
        frame.frame.shadow_plan.forget_layers(forget);
    }
    status
}

/// Layer `layer`'s bit in a mask of `shadow.cascades`' layers (at most [`LAYERS`] of them).
fn layer_bit(layer: u16) -> u32 {
    1u32.checked_shl(u32::from(layer)).unwrap_or(0)
}

/// The plain directional maps a frame has at most (`render_plan::shadows::PLAIN_MAPS_MOST`).
const PLAIN_MOST: u32 = shadows_plan::PLAIN_MAPS_MOST as u32;

/// The layers `shadow.cascades` has at most: a cascade each of every cascaded light, then the plain maps.
const LAYERS: usize = (names::MAX_CASCADED_LIGHTS * names::MAX_CASCADES + PLAIN_MOST) as usize;

/// Pass row `row`'s layer of `shadow.cascades` (of `layers`, the first `cascade_layers` the cascades') when the pass
/// performs it (the module's notes, "Which rows"): one of its kinds, inside the arrays (a save or a restore inside the
/// cascades' layers: a plain map has no save), a cascade's view a cascade that is not reverse-Z.
fn performed(c: &Columns<'_>, row: usize, layers: u32, cascade_layers: u32) -> Option<u32> {
    if !is_ours(c, row) {
        return None;
    }
    let kind = c.pass_kind[row];
    let target = u32::from(c.pass_target_layer[row]);
    let source = u32::from(c.pass_source_layer[row]);
    if target >= layers
        || (kind != pass_kind::CASCADE && (source >= cascade_layers || target >= cascade_layers))
    {
        return None;
    }
    let view = c.pass_view[row] as usize;
    if kind == pass_kind::CASCADE
        && (!is_cascade(c, view) || c.view_flags[view] & cascade_flags::REVERSE_Z != 0)
    {
        return None;
    }
    Some(target)
}

/// The graph passes the core frame's modules after the shadow passes declare at most this frame: the geometry, colour
/// and tone map passes one each and one more each for every own target set the frame has (`scene::own_targets`), the
/// present pass one. What the shadow passes leave them of [`graph::MAX_PASSES`] (the module's notes, "Room").

/// The layers whose rows the frame declares, and those it leaves for a later frame, each a mask (bit `n` layer `n`),
/// from `wanted` (the rows each layer has this frame; 0: none) and `room` graph passes: whole layers, the nearest
/// cascade of every light first (in slot order: the main light first), then the next cascade of each, then the plain
/// maps' layers (`plain`, the main light's first), a layer taken whenever its rows still fit.
fn choose_layers(
    wanted: &[u8; LAYERS],
    lights: usize,
    cascades: usize,
    plain: core::ops::Range<usize>,
    room: usize,
) -> (u32, u32) {
    let (mut chosen, mut deferred, mut taken) = (0u32, 0u32, 0usize);
    let cascade_layers =
        (0..cascades).flat_map(|cascade| (0..lights).map(move |slot| slot * cascades + cascade));
    for layer in cascade_layers.chain(plain) {
        let rows = usize::from(wanted.get(layer).copied().unwrap_or(0));
        if rows == 0 {
            continue;
        }
        if taken + rows <= room {
            taken += rows;
            chosen |= layer_bit(layer as u16);
        } else {
            deferred |= layer_bit(layer as u16);
        }
    }
    (chosen, deferred)
}

/// [`execute`]'s work. Adds to `forget` the layers the plan's cache must not keep: a cleared layer some of whose draws
/// were skipped (a pipeline or a cutout's texture not ready, a mesh not committed, no room), as Babylon's cache is
/// told `drew(false)` when a caster's shader is not ready; a layer restored from a save the saved array no longer
/// holds (made again since: a new device, a tier change).
fn perform<D: Device>(
    state: &mut ShadowsState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
    forget: &mut u32,
) -> Status {
    if attach(state, frame) != Status::Ok {
        return Status::Device;
    }
    // group 2 of the kinds with data of their own, beside the layouts of the same device
    if !state.kind_groups.make(
        frame.device,
        "shadows/layout/kind",
        &caster_draws::instance_entries(),
    ) {
        return Status::Device;
    }
    // group 1 of the kinds whose draws bind an array, likewise (`kinds::arrays`)
    if !state
        .array_groups
        .make(frame.device, "shadows/layout/material-arrays")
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
    let Ok(encoder) = frame.device.encoder_begin(PASS_LABEL) else {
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
    let saved_held = frame.graph.history_valid(names::SHADOW_CASCADES_SAVED);
    // group 2's layout for each key kind (`kinds::data`): the pass's own, then a kind's data
    let kind_groups = state.kind_groups;
    for at in 0..state.steps.len() {
        let step = state.steps[at];
        // the rows of this run (`passes::schedule`: the passes the graph's order puts here)
        if !run.has(step.pass) {
            continue;
        }
        if step.copy {
            if step.kept == Kept::Restored && !saved_held {
                // the saved array was made since the save (zeroed): copied, it would read as shadow everywhere
                *forget |= layer_bit(step.layer);
                continue;
            }
            if let Err(error) = graph::copy(frame.graph, step.pass, frame.device, encoder) {
                result = Err(error);
                break;
            }
            continue;
        }
        // whether every caster the row lists is drawn
        let mut complete = !step.full;
        let Some(mut depth) = frame
            .graph
            .targets(step.pass)
            .and_then(|targets| targets.depth)
        else {
            if step.kept == Kept::Drawn {
                *forget |= layer_bit(step.layer);
            }
            continue;
        };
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
        // what the device pass has set: a draw sets only what differs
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
            // in the plan for its key alone (a kind's caster to come: `clusters_early.rs`, as a scene pass's
            // `scene::warms`): nothing to draw, nothing skipped to count, and the layer is whole without it
            if super::scene::warms(&draw) {
                continue;
            }
            let slot = state.slots.get(draw_at).copied().unwrap_or(NO_SLOT);
            // resolved once a draw, so each draw skipped is counted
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
                        label: PASS_LABEL,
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
                    label: PASS_LABEL,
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
            *forget |= layer_bit(step.layer);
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

/// The `Shadows` block's values this pass gives the colour pass this frame (the module's notes).
pub fn receiver(state: &ShadowsState) -> &ShadowsInputs {
    &state.receiver
}

/// The pass's pipelines: the keys of [`keys::Pass::Shadows`]' range whose generation the layouts have, each the caster
/// shader's variant of its bits ([`caster`]). Any other key answers "no such pipeline" (`module_text` false).
///
/// The kinds are the frame's (`passes::CorePipelines` hands them in: a caster's module is resolved with the chunks of
/// its key's kind, and reads the kind's stream as vertex buffer 1); [`PipelineSource`] for the state alone knows none.
impl ShadowsState {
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
        if generation == 0 || generation > self.generation || !caster::bits_are_valid(bits) {
            return false;
        }
        let mut names = [""; caster::NAMES_MOST];
        let count = caster::defines(bits, of.streams, &mut names);
        // the caster template composed for the names of the bits and the whole key (`shader_key`, the composer's
        // link)
        self.keys.full(key).is_some_and(|full| {
            shader_key::caster_text("caster", shader::CASTER, &names[..count], full, kinds, text)
        })
    }

    pub(super) fn label_of(&self, key: u32) -> Label<'_> {
        let bits = parts(&self.keys, key).map_or(0, |parts| parts.1);
        Label::new(NAME, caster::feature(bits), "cascades")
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

impl PipelineSource for ShadowsState {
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
    use render_abi::tables::{CASCADED_LIGHTS_MOST, CASCADES_MOST};
    use render_shader::lighting::{SHADOW_CASCADES, SHADOW_LIGHTS};

    use super::{choose_layers, key, parts, receiver, ShadowsState, GENERATIONS, LAYERS};
    use crate::pipeline::keys;

    #[test]
    fn rows_past_the_room_leave_whole_layers_for_later_the_nearest_cascades_and_main_light_first() {
        // four lights of four cascades, every layer drawn whole (one row) but the main light's nearest, drawn over a
        // restore with its save (three rows): 18 rows in 10 passes of room
        let mut wanted = [1u8; LAYERS];
        wanted[0] = 3;
        let (chosen, deferred) = choose_layers(&wanted, 4, 4, 16..16, 10);
        // the nearest cascade of each light (layers 0, 4, 8, 12: 6 rows), then the next of each (1, 5, 9, 13: 4 rows)
        let nearest_two = 0b0011_0011_0011_0011;
        assert_eq!(chosen, nearest_two);
        assert_eq!(deferred, 0xFFFF & !nearest_two);
        // a layer that does not fit is passed over whole, and a later one that does is still taken
        let (chosen, deferred) = choose_layers(&wanted, 4, 4, 16..16, 2);
        assert_eq!(
            (chosen, deferred),
            (0b0001_0001_0000, 0xFFFF & !0b0001_0001_0000)
        );
        // a layer with no row is neither
        let none = [0u8; LAYERS];
        assert_eq!(choose_layers(&none, 4, 4, 16..16, 0), (0, 0));
        // room for all: all
        assert_eq!(choose_layers(&wanted, 4, 4, 16..16, 18), (0xFFFF, 0));
    }

    #[test]
    fn the_receiver_holds_the_layouts_limits_and_no_light_before_a_frame() {
        // the `Shadows` block's slots are the layout's limits (`render-shader` has no layout dependency to check it)
        assert_eq!(SHADOW_LIGHTS, CASCADED_LIGHTS_MOST as usize);
        assert_eq!(SHADOW_CASCADES, CASCADES_MOST as usize);
        assert_eq!(receiver(&ShadowsState::default()).count, 0);
    }

    #[test]
    fn a_key_keeps_its_generation_and_bits_inside_the_passs_range() {
        let mut table = keys::KeyTable::default();
        let most = GENERATIONS - 1;
        let mesh = super::Of::default();
        let key = key(&mut table, most, super::caster::KEY_BITS, mesh).unwrap();
        assert_eq!(keys::pass_of(key), Some(keys::Pass::Shadows));
        assert_eq!(
            parts(&table, key),
            Some((most, super::caster::KEY_BITS, mesh))
        );
        // a kind's caster of the same bits is another key
        let kind = super::Of {
            kind: 4,
            streams: 8,
            ..super::Of::default()
        };
        let other = super::key(&mut table, most, super::caster::KEY_BITS, kind).unwrap();
        assert!(other != key);
        assert_eq!(
            parts(&table, other),
            Some((most, super::caster::KEY_BITS, kind))
        );
    }
}
