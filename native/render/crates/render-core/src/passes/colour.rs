//! The core frame's basic lit colour pass (task F5; design row F5 of `docs/design/0827-render-core/core-frame.md` §5):
//! every opaque and cutout draw of the frame again, with the surface template's lit fragment (`native/render/shaders/
//! colour.wgsl`, [`render_shader::colour`]): Babylon's PBR terms for one directional sun and the hemispheric ambient
//! light, emissive, into `scene_colour` ([`crate::graph::names`], rgba16float, linear HDR), over the geometry pass's
//! `depth`.
//!
//! **One plan, two passes** (`passes/scene.rs`). The draws are the shared plan's: the same lists, visible instances,
//! view, material and instance records and bind groups 0 to 2 as the geometry pass's, planned, packed and uploaded
//! once. This pass keeps its own pipeline slots (one a draw), group 3 (the `Lighting` uniform, Babylon's BRDF table and
//! its sampler) and its render pass. A frame whose geometry pass is culled or absent still has the records and groups
//! (whichever scene pass executes first prepares them).
//!
//! **Depth: equal, no write.** The geometry pass has written `depth` with every draw this pass draws, from the same
//! vertex stage text (the template's, whose clip position is `@invariant`), the same matrices and instance records and
//! the same raster state, so a visible fragment here has exactly the depth there: the test is `Equal`, as Unity's
//! forward pass is after a full depth prepass and as Unreal's base pass is for a masked material after one (its clip
//! already done by the prepass). Equal rather than less-or-equal is also what keeps the two passes' pictures one: a draw
//! the geometry pass skipped (its pipeline not ready there) but this pass has ready finds no depth of its own and draws
//! nothing (with less-or-equal it would draw in front of the far plane wherever nothing is, and be overdrawn out of
//! order elsewhere: a picture the G-buffer does not have). A draw this pass skips (its pipeline not ready) shows the
//! view's background where the G-buffer has its surface, for the frames until it is ready. `depth` is loaded and stored,
//! never written.
//!
//! **A view's background.** The targets are shared by the canvas's views and a target is cleared once a frame, so each
//! view fills its own rectangle with its background as Babylon's path clears each camera's (`frameGraph.ts`: the clear
//! task's colour is the view's `clear`, transparent under the editor's backdrop): `View.clear` (rgb as sRGB numbers,
//! put into the HDR target as each one's 2.2 power, as Babylon's clear task converts them: `geometryPasses.ts` 81 sets
//! `convertColorToLinearSpace`, `clearTextureTask.js` 83-85 calls `Color4.toLinearSpaceToRef`, whose non-exact path
//! is `Math.pow(c, ToLinearSpace)` with `ToLinearSpace` 2.2, `math.color.pure.js` 6-7 and `math.constants.js` 10;
//! not the exact sRGB curve. w 1 to clear, 0 to draw over the views before),
//! `View.backdrop` (w 1: transparent black, the backdrop is drawn after the tone map). The first view, when it covers the
//! whole surface, is the render pass's clear (no draw); every other view that clears is a full-viewport triangle of its
//! colour in its viewport and scissor (the fill pipeline, depth test always, no depth write), drawn before its draws. A
//! view whose `geometry_targets` is 0 is filled and nothing is drawn in it (it has no depth to test against).
//!
//! **Behind and beside the views: transparent black**, the render pass's clear when the first view does not cover
//! the surface with a background of its own (and in a frame with no view). Babylon's path writes nothing there: each
//! camera draws into targets of its own (`geometryPasses.ts` 65-82), and a camera that does not clear (a second
//! canvas camera with no background, `render_plan::views`) clears its own to transparent black (`frameGraph.ts`
//! 868-869) and its finish blends over what the canvas holds in its rectangle (`postChain.ts` 233, `ALPHA_COMBINE`).
//! Nothing clears the canvas before the cameras draw: with a frame graph Babylon's `Scene.render` runs
//! `_renderWithFrameGraph` (`scene.pure.js` 4385-4497), which never calls `_clearFrameBuffer` (the classic path's
//! clear, 4629), and `BabylonRenderer.ts` 991 clears to `scene.clearColor` only a frame that draws no view (none, held,
//! or not kept). The canvas there is the swap chain's fresh texture, transparent black (the main pass loads it,
//! `webgpuEngine.pure.js` 2565-2571), over the page (`player.html`'s black). So the project's background is not
//! behind a second camera without one, nor outside every camera's rectangle. What stays different (the known gap of
//! overlapping rectangles, warned of elsewhere): a camera that does not clear drawn over another shares this pass's
//! target and depth here, so its draws are depth tested against the camera's before it and nothing is blended;
//! Babylon draws it into a cleared target and depth of its own and blends the result over.
//!
//! **Pipelines.** The keys of [`keys::Pass::Colour`]'s range: a draw's key has the geometry pass's local value for the
//! same draw (the variant, the handedness and colour-bytes bits, the shared layouts' generation), so the colour twin of
//! every geometry variant draws with the same vertex stage, cull and front face (`scene::raster`); the fill's key has
//! [`KEY_FILL`] (and [`KEY_NO_DEPTH`] in a frame with no depth buffer). Asked in `setup` once this pass's group 3 is on
//! the device beside the shared layouts (from the frame after the first on a device); a draw whose pipeline is not
//! ready is skipped and counted (`Diagnostics.pipeline_skipped_draws`), never waited for. A cutout whose base colour
//! texture is not bound is skipped and counted, as in the geometry pass (`scene::follow_bindings`).
//!
//! **Group 3.** The `Lighting` block ([`render_shader::colour::pack_lighting`]) is written once a frame from the light
//! table (14) as `frame/lightRows.ts` writes it ([`lighting_of`]): the sun is the live, enabled directional row flagged
//! `MAIN` (the brightest of those), else the brightest (`worldSun`'s rule; `lights/mod.rs` keeps the same); its
//! direction the row's (where the light travels), its radiance the row's linear colour times its intensity; the ambient
//! light is every live, enabled ambient row, their radiances summed (each is a hemispheric light of equal sky and ground
//! colours along +Y, whose diffuse and specular terms are linear in its colour, so the sum is exactly Babylon's lights
//! drawn one by one). **A World with no light on gets Babylon's default rig** (`render/babylon/defaultRig.ts`,
//! `lighting.ts` 645-651: the default lights are on exactly while no Light component is on): a hemispheric ambient of
//! 0.35 along +Y with a white ground colour and a white sun of intensity 1 along `(-4, -10, 6)` normalised, its specular
//! white. The rule is here, not in the host's rows: the default lights are not components, and rows for them would be
//! seen by every reader of the table (the lights stage's lists, the editor's owner column, the shadow work) as lights
//! the World has. Babylon's SPECULARTERM is on while any live light but an ambient one has a colour that is not black
//! (a point, spot or directional light's specular is its colour, `lighting.ts` 1138; an ambient's is black, 1136), or
//! while the default rig lights the World. **A row whose `layer_mask` is 0 lights nothing**: it is passed over when the
//! sun is chosen, the ambients summed and the specular term judged (Babylon's light then excludes every mesh,
//! `layerMasks.ts` 44-50, `Lights/light.js` 429-430), but it still counts as a Light that is on, so the default rig
//! stays off (Babylon's `on`, `lighting.ts` 527, 566 and 645-651, reads no mask: a World whose every light is masked
//! off draws unlit). Any other mask lights every draw until the core applies masks a draw (a later milestone). The BRDF
//! table is Babylon's ([`render_shader::colour::brdf`]), uploaded once a device.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and second of its passes:
//! [`setup`] (declare into the graph, ask for the keys), then, after the graph compiled, [`execute`]. [`reserve`] is
//! called from `frame_begin` (`super::reserve`): the only place the pass allocates. Timed as `pass_name::COLOUR`.
//!
//! **The shadow receiver's bindings** (seam S0a of milestone CM2; `render_shader::colour`'s bindings 3 to 6). Group 3
//! also holds the `Shadows` uniform, written from what the cascade pass hands this pass each frame ([`receive_shadows`],
//! called by the dispatcher between the passes' `setup` and their `execute`; no light, count 0, until task C17 fills
//! it), in a buffer of its own written only when its bytes change (the `Lighting` block names the sun's slot in it:
//! `sun_shadow`, from [`lighting_of`]'s row through `render_shader::colour::sun_shadow_of`, 0 when that sun has no
//! cascades); the cascades' depth array; PCF's comparison sampler and PCSS's non-filtering one. **The cascades (task D7′).** In a
//! frame where the cascade pass made `shadow.cascades`, every pass of this one samples it, every layer through one
//! `D2Array` view (`CASCADES_VIEW`): the read orders the cascade passes before this one, and the one array serves every
//! view, own targets included. Group 3 binds that view; a frame without the array binds the fallback, a 1×1 depth
//! array holding the far plane (made and written once a device), which the fragment then never reads (no sun slot).
//! The fragment's `sun_shadow` is Babylon's cascaded receiver (`colour.wgsl`): PCF or PCSS and the kernel are chosen in
//! the shader from the light's `params`, uniform, so the pipeline key says nothing of them and a PCF frame pays a
//! uniform branch.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{light_flags, light_kind, pass_name};
use render_abi::{Capacities, Light, Status, View};
use render_device::{
    buffer_usage, texture_usage, AddressMode, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindGroupLayoutId, BindingResource, BindingType, ColorAttachment,
    ColorLoad, ColorTarget, CompareFunction, CullMode, DepthLoad, DepthState, Device, FilterMode,
    FrontFace, PassCommand, RenderPassDesc, RenderPipelineDesc,
    SamplerBinding, SamplerDesc, SamplerId, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension, TextureWrite, Topology, VertexAttribute, VertexBufferLayout,
    VertexFormat, VertexStep,
};
use render_shader::colour::{
    bind as lighting_bind, brdf, entry as colour_entry, pack_lighting, pack_shadows, sun_shadow_of,
    BindingKind, LightingInputs, ShadowsInputs, GROUP_LIGHTING_ENTRIES, LIGHTING_BYTES,
    SHADOWS_BYTES,
};
use render_shader::geometry::{bind, GeometryVariant};

use super::kinds::Run;
use super::kinds::{arrays, data, End, Kinds};
use super::scene::{
    self, draws_of, feature, fill, own_targets, raster, room, vertex_layout, OwnTargets,
    SceneState, ViewDraws, KEY_COLOUR_BYTES, MAX_OWN, UNIFORM_STRIDE, VARIANT_BITS,
};
use super::shader_key::{self, Of};
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer, PooledTexture, TextureSpec};
use crate::graph::{names, GraphState, PassId, Size, Subresource, TextureDecl};
use crate::pipeline::keys::{self, KeyTable};
use crate::pipeline::{PipelineSource, Pipelines, NO_SLOT};
use crate::FrameContext;

/// What `scene_colour` is cleared to in a frame with no view, or whose first view does not cover the surface or does
/// not clear: transparent black, what Babylon's path has there (the module's notes).
const CLEAR: [f64; 4] = [0.0; 4];
/// The render pass, as the device labels it (`<pass>/<feature>/<view>`).
const PASS_LABEL: &str = "colour/draw/scene";

/// A key's bit of this pass's own: the background fill (no variant, no handedness).
const KEY_FILL: u32 = 1 << (VARIANT_BITS + 3);
/// With [`KEY_FILL`]: the frame has no depth buffer, so the fill's pipeline has no depth state.
const KEY_NO_DEPTH: u32 = 1 << (VARIANT_BITS + 4);
/// The full keys the pass's table has room for before it grows (a frame that asks for a new pipeline).
const KEYS_ROOM: usize = 256;
/// The fill module's key in the manager's module index: no variant's (a variant's is below `1 << VARIANT_BITS`).
const FILL_MODULE: u64 = 1 << 32;

/// The background fill: a triangle over the viewport in the view's colour (row `1 + k` of the pass's uniform).
const FILL_SOURCE: &str = "\
struct Fill { colour: vec4f }
@group(0) @binding(0) var<uniform> fill: Fill;
@vertex
fn fill_vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fill_fragment() -> @location(0) vec4f {
    return fill.colour;
}
";
/// Bytes of the fill's uniform.
const FILL_BYTES: u64 = 16;

/// The cascades' depth array while no light has cascades: a 1×1 `Depth16Unorm` array of two layers (two, so the pool
/// makes its whole view a 2D array, `TextureSpec::whole_view`), each texel the far plane. `Depth16Unorm` because a
/// depth texture is written by the queue only in that format (WebGPU: `depth32float` is not a copy destination).
const SHADOW_FALLBACK_LAYERS: u32 = 2;
/// Its bytes: the far plane (65,535) in each layer's texel.
const SHADOW_FALLBACK_TEXELS: [u8; 4] = [0xFF; 4];
/// How the pass samples `shadow.cascades`: every layer as one `D2Array` view (`shadow_cascades`'s binding), whatever
/// its layer count (the pool's whole view of a one-layer texture would be `D2`).
const CASCADES_VIEW: Subresource = Subresource::layers(0, 0);

/// The commands one device pass takes; a frame with more is drawn in several, the later ones loading.
const COMMANDS: usize = 4096;
/// The most commands one draw adds (pipeline, material group, vertex and index buffers, the draw).
const DRAW_COMMANDS: usize = scene::RECORD_COMMANDS;
/// The commands a view starts with: its viewport and scissor, its fill (pipeline, group, draw), and the instances',
/// view's and lighting's groups.
const VIEW_COMMANDS: usize = 8;

/// Babylon's default rig (`render/babylon/defaultRig.ts`, `DEFAULT_RIG`): the ambient light's intensity (white sky and
/// ground colours, along +Y) and the sun's (white, along [`default_sun_direction`]).
const DEFAULT_AMBIENT: f32 = 0.35;
const DEFAULT_SUN: f32 = 1.0;

/// `DEFAULT_SUN`'s direction: `new Vector3(-4, -10, 6).normalize()` as Babylon computes it (doubles, each component
/// times the reciprocal of the length, `Vector3.normalizeFromLength`), sent as 32-bit floats.
fn default_sun_direction() -> [f32; 3] {
    let (x, y, z) = (-4.0f64, -10.0f64, 6.0f64);
    let scale = 1.0 / libm::sqrt(x * x + y * y + z * z);
    [(x * scale) as f32, (y * scale) as f32, (z * scale) as f32]
}

/// The pass's state across frames.
#[derive(Debug)]
pub struct ColourState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
    /// The shared layouts' generation as of this frame's `setup`, and the four layouts a draw's pipeline is described
    /// with: the shared three and group 3.
    generation: u32,
    layouts: [BindGroupLayoutId; 4],
    /// Group 2's layout for each key kind, of the same generation (`kinds::data`): a kind with data of its own has
    /// its layout in place of the third above.
    kind_groups: data::Groups,
    /// Group 1's layout for each key kind, likewise (`kinds::arrays`): a kind whose draws bind an array has its
    /// layout in place of the second above.
    array_groups: arrays::Groups,
    /// The fill's layout (one uniform at a dynamic offset).
    fill_layout: BindGroupLayoutId,
    /// The epoch of the device group 3's layout, the fill's, the table and the sampler are of; 0 before the first.
    epoch: u32,
    /// The shared generation this pass's own layouts were last found beside on their device: its keys are asked only
    /// when it is the shared one (both on the device the keys will be made on).
    made_for: u32,
    /// The BRDF table (written once a device) and its sampler.
    brdf: Option<PooledTexture>,
    sampler: SamplerId,
    /// The uniform: the `Lighting` block in row 0, view `k`'s fill colour in row `1 + k` ([`UNIFORM_STRIDE`] a row).
    uniform: Option<PooledBuffer>,
    uniform_bytes: u64,
    /// Its bytes this frame, and how many are used.
    scratch: Vec<u8>,
    used: usize,
    /// Each planned draw's slot, by the shared plan's index; the fill's.
    slots: Vec<u32>,
    fill_slot: u32,
    /// The last key asked for and its slot.
    asked: (u32, u32),
    /// The full keys asked for so far (`pipeline::keys`: a key's number names one of these).
    keys: KeyTable,
    /// This frame: whether the geometry pass's `depth` is in it, the clear, and by view (the shared plan's order) its
    /// fill colour (`None`: no fill).
    depth: bool,
    clear: [f64; 4],
    fills: Vec<Option<[f32; 4]>>,
    /// The device pass's commands.
    commands: Vec<PassCommand>,
    /// The shadow receiver's (the module's notes): what the cascade pass handed this frame, the `Shadows` uniform's
    /// bytes, whether they changed since its buffer was written, the buffer, the fallback depth array and the two
    /// samplers (made once a device).
    shadows: ShadowsInputs,
    shadows_bytes: [u8; SHADOWS_BYTES],
    shadows_dirty: bool,
    shadows_uniform: Option<PooledBuffer>,
    shadow_fallback: Option<PooledTexture>,
    shadow_compare: SamplerId,
    shadow_depth_sampler: SamplerId,
    /// This frame's rule (`scene::own_targets`); by own set − 1, its pass ([`PassId::NONE`] for a set this pass does
    /// not draw), its clear (the view's background, or transparent black for a view that draws over the ones before)
    /// and whether the geometry pass made its depth.
    targets: OwnTargets,
    own: [PassId; MAX_OWN],
    own_clear: [[f64; 4]; MAX_OWN],
    own_depth: [bool; MAX_OWN],
}

impl Default for ColourState {
    fn default() -> Self {
        ColourState {
            pass: PassId::NONE,
            generation: 0,
            layouts: [BindGroupLayoutId::NULL; 4],
            kind_groups: data::Groups::default(),
            array_groups: arrays::Groups::default(),
            fill_layout: BindGroupLayoutId::NULL,
            epoch: 0,
            made_for: 0,
            brdf: None,
            sampler: SamplerId::NULL,
            uniform: None,
            uniform_bytes: 0,
            scratch: Vec::new(),
            used: 0,
            slots: Vec::new(),
            fill_slot: NO_SLOT,
            asked: (u32::MAX, NO_SLOT),
            keys: KeyTable::default(),
            depth: false,
            clear: CLEAR,
            fills: Vec::new(),
            commands: Vec::new(),
            shadows: ShadowsInputs::default(),
            shadows_bytes: [0; SHADOWS_BYTES],
            shadows_dirty: true,
            shadows_uniform: None,
            shadow_fallback: None,
            shadow_compare: SamplerId::NULL,
            shadow_depth_sampler: SamplerId::NULL,
            targets: OwnTargets::default(),
            own: [PassId::NONE; MAX_OWN],
            own_clear: [CLEAR; MAX_OWN],
            own_depth: [false; MAX_OWN],
        }
    }
}

/// What the cascade pass hands the colour pass for the frame's `Shadows` uniform (the module's notes): the dispatcher
/// calls it every core frame after the passes' `setup` and before their `execute`. Allocates nothing.
pub fn receive_shadows(state: &mut ColourState, shadows: &ShadowsInputs) {
    state.shadows = *shadows;
}

/// The pass's key of `generation` and `local` for a draw of `of` (`shader_key`; the fill's is the default): its
/// number in `table`.
fn key(table: &mut KeyTable, generation: u32, local: u32, of: Of) -> Option<u32> {
    table.key(
        keys::Pass::Colour.id(),
        &shader_key::scene(generation, local, of),
    )
}

/// A key's generation, bits beyond the variant (the shared ones and the fill's), variant, and what its draw is of;
/// `None` for a number the table did not give.
fn parts(table: &KeyTable, key: u32) -> Option<(u32, u32, GeometryVariant, Of)> {
    Some(shader_key::scene_parts(table.full(key)?))
}

/// Grows the pass's scratch to `capacities`. The only place the pass allocates.
pub fn reserve(state: &mut ColourState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1) as usize;
    let grown = room(&mut state.slots, draws_of(capacities))
        && state.keys.reserve(KEYS_ROOM)
        && room(&mut state.commands, COMMANDS)
        && room(&mut state.fills, views)
        && fill(&mut state.scratch, (1 + views) * UNIFORM_STRIDE as usize, 0);
    if grown {
        Status::Ok
    } else {
        Status::MemoryRefused
    }
}

/// The `Lighting` block's inputs from the frame's light table (14), and the sun's row in it (`None` for the default
/// rig's sun or no sun): see the module's notes. No allocation.
pub(super) fn lighting_of(frame: &FrameContext) -> (LightingInputs, Option<u32>) {
    let scene = &frame.scene;
    let rows = scene.rows(Light::DESC.id) as usize;
    let lights = scene.lights();
    // SAFETY: inside `execute_frame`, after the `plan` that published the scene's tables; the light rows are the host's
    // and nothing writes them before the next `frame_begin`.
    let (flags, kinds, masks, directions, colours, intensities) = unsafe {
        (
            lights.column(Light::flags),
            lights.column(Light::kind),
            lights.column(Light::layer_mask),
            lights.column(Light::direction),
            lights.column(Light::color),
            lights.column(Light::intensity),
        )
    };
    let rows = rows
        .min(flags.len())
        .min(kinds.len())
        .min(masks.len())
        .min(directions.len())
        .min(colours.len())
        .min(intensities.len());
    let (mut any, mut specular) = (false, false);
    // the sun: (row, brightness) of the brightest flagged `MAIN`, and of the brightest
    let (mut flagged, mut brightest): (Option<(usize, f32)>, Option<(usize, f32)>) = (None, None);
    let mut ambient = [0.0f32; 3];
    let mut ambient_direction: Option<[f32; 3]> = None;
    for row in 1..rows {
        let bits = flags[row];
        if bits & light_flags::LIVE == 0 {
            continue;
        }
        // a light whose layer mask is 0 lights no mesh (Babylon excludes every layer, `layerMasks.ts` 46-47, so
        // `canAffectMesh` is false, `Lights/light.js` 429-430, and no material counts it, its specular included); it
        // is still a Light that is on, so the default rig stays off (`lighting.ts` 527 and 566: `on` reads no mask)
        if masks[row] == 0 {
            any |= bits & light_flags::ENABLED != 0;
            continue;
        }
        let kind = kinds[row];
        let colour = colours[row];
        // Babylon keeps a Light that is off at zero intensity: its specular colour still turns the term on
        if kind != light_kind::AMBIENT && (colour[0] != 0.0 || colour[1] != 0.0 || colour[2] != 0.0)
        {
            specular = true;
        }
        if bits & light_flags::ENABLED == 0 {
            continue;
        }
        any = true;
        let intensity = intensities[row].max(0.0);
        match kind {
            light_kind::DIRECTIONAL => {
                // the row's colour is linear: its luminance times the intensity (`frame/lightRows.ts`' importance)
                let bright =
                    intensity * (0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2]);
                if brightest.is_none_or(|(_, b)| bright > b) {
                    brightest = Some((row, bright));
                }
                if bits & light_flags::MAIN != 0 && flagged.is_none_or(|(_, b)| bright > b) {
                    flagged = Some((row, bright));
                }
            }
            light_kind::AMBIENT => {
                for (sum, c) in ambient.iter_mut().zip(colour) {
                    *sum += c * intensity;
                }
                if ambient_direction.is_none() {
                    ambient_direction =
                        Some([directions[row][0], directions[row][1], directions[row][2]]);
                }
            }
            _ => {}
        }
    }
    if !any {
        let rig = LightingInputs {
            sun_direction: default_sun_direction(),
            sun_radius: LightingInputs::BABYLON_SUN_RADIUS,
            sun_radiance: [DEFAULT_SUN; 3],
            sun_specular: true,
            ambient_direction: [0.0, 1.0, 0.0],
            ambient_radiance: [DEFAULT_AMBIENT; 3],
            sun_shadow: 0,
        };
        return (rig, None);
    }
    let sun = flagged.or(brightest);
    // with no sun, a direction of length 1 all the same (the shader normalises it) and no radiance
    let (sun_direction, sun_radiance) = match sun {
        Some((row, _)) => {
            let d = directions[row];
            let c = colours[row];
            let i = intensities[row].max(0.0);
            let length = libm::sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
            let d = if length > 0.0 && length.is_finite() {
                [d[0], d[1], d[2]]
            } else {
                [0.0, -1.0, 0.0]
            };
            (d, [c[0] * i, c[1] * i, c[2] * i])
        }
        None => ([0.0, -1.0, 0.0], [0.0; 3]),
    };
    // the shader reads the ambient direction as it is: of length 1 (+Y where the row has none)
    let ambient_direction = ambient_direction
        .and_then(|d| {
            let length = libm::sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
            (length > 0.0 && length.is_finite())
                .then(|| [d[0] / length, d[1] / length, d[2] / length])
        })
        .unwrap_or([0.0, 1.0, 0.0]);
    let lighting = LightingInputs {
        sun_direction,
        sun_radius: LightingInputs::BABYLON_SUN_RADIUS,
        sun_radiance,
        sun_specular: specular,
        ambient_direction,
        ambient_radiance: ambient,
        sun_shadow: 0,
    };
    (lighting, sun.map(|(row, _)| row as u32))
}

/// Babylon's `ToLinearSpace` (`Maths/math.constants.js` 10): the power `Color4.toLinearSpaceToRef` raises each
/// channel to when not `exact` (`Maths/math.color.pure.js` 1475-1485, `ColorChannelToLinearSpace` 6-7).
const TO_LINEAR_SPACE: f64 = 2.2;

/// An sRGB channel as Babylon's clear task puts it into a camera's HDR colour (`geometryPasses.ts` 81:
/// `convertColorToLinearSpace`, so `clearTextureTask.js` 83-85 calls `toLinearSpaceToRef` with no `exact`): its 2.2
/// power, in doubles as the TypeScript computes it, not the exact sRGB curve. Always finite, since the browser throws
/// on a clear that is not: a channel below 0 (its power is no number) or not a number is 0.
fn to_linear(channel: f32) -> f64 {
    let channel = if channel > 0.0 { channel } else { 0.0 };
    libm::pow(f64::from(channel.min(f32::MAX)), TO_LINEAR_SPACE)
}

/// A view's fill from its `clear` and `backdrop` columns: transparent black under a backdrop, its colour (alpha 1)
/// when it clears, `None` when it draws over the views before. The colour is linear: `clear` holds sRGB numbers (the
/// camera's background or the frame's clear colour, `render_plan::views`), each raised to [`TO_LINEAR_SPACE`] as
/// Babylon's clear task does; alpha is not converted (`toLinearSpaceToRef` copies it).
fn background_of(clear: [f32; 4], backdrop: [f32; 4]) -> Option<[f64; 4]> {
    if backdrop[3] >= 0.5 {
        Some([0.0; 4])
    } else if clear[3] >= 0.5 {
        Some([
            to_linear(clear[0]),
            to_linear(clear[1]),
            to_linear(clear[2]),
            1.0,
        ])
    } else {
        None
    }
}

/// The slot of the key of `local` in the manager, asked for once a run of draws with the same key; with `fallback`
/// (another local value) the key of that one is asked for too and named its fallback.
fn slot_of(
    state: &mut ColourState,
    pipelines: &mut Pipelines,
    local: u32,
    fallback: Option<u32>,
    of: Of,
) -> u32 {
    let Some(key) = key(&mut state.keys, state.generation, local, of) else {
        return NO_SLOT;
    };
    if state.asked.0 != key || state.asked.1 == NO_SLOT {
        let fallback = match fallback {
            Some(other) if other != local => key_slot(
                &mut state.keys,
                state.generation,
                state.epoch,
                pipelines,
                other,
                of,
                NO_SLOT,
            ),
            _ => NO_SLOT,
        };
        state.asked = (key, pipelines.request_on(key, fallback, state.epoch));
    }
    state.asked.1
}

/// The slot of the key of `generation` and `local`, asked for with `fallback` on the device of `epoch` (the layouts';
/// the shared ones are of it whenever this pass asks); [`NO_SLOT`] for no key.
fn key_slot(
    table: &mut KeyTable,
    generation: u32,
    epoch: u32,
    pipelines: &mut Pipelines,
    local: u32,
    of: Of,
    fallback: u32,
) -> u32 {
    key(table, generation, local, of)
        .map_or(NO_SLOT, |key| pipelines.request_on(key, fallback, epoch))
}

/// Declares what the pass reads (`depth`, where the geometry pass made it) and writes (`scene_colour`, made at the
/// surface's size and cleared once) this frame, writes the `Lighting` block and the views' fills into the uniform's
/// scratch, and asks `pipelines` for the keys of the shared plan's draws and of the fill before the manager is
/// serviced. Allocates nothing. A frame with no surface size (nothing presents: no surface was configured) declares
/// nothing.
pub fn setup(
    state: &mut ColourState,
    scene: &SceneState,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    state.own = [PassId::NONE; MAX_OWN];
    state.own_clear = [CLEAR; MAX_OWN];
    state.own_depth = [false; MAX_OWN];
    state.slots.clear();
    state.fills.clear();
    state.fill_slot = NO_SLOT;
    state.asked = (u32::MAX, NO_SLOT);
    state.used = 0;
    state.clear = CLEAR;
    state.generation = scene.generation();
    let shared = scene.layouts();
    state.layouts[..3].copy_from_slice(&shared);
    state.kind_groups = scene.kind_groups();
    state.array_groups = scene.array_groups();
    let size = graph.surface_size();
    if size.contains(&0) {
        state.targets = OwnTargets::default();
        return;
    }
    // the rule (`scene::own_sets`): the views over an earlier view draw into targets of their own
    let targets = own_targets(frame, size);
    state.targets = targets;

    // the shadow receiver's uniform, written to its buffer only when it changed
    let mut shadows = [0u8; SHADOWS_BYTES];
    pack_shadows(&state.shadows, &mut shadows);
    if shadows != state.shadows_bytes {
        state.shadows_bytes = shadows;
        state.shadows_dirty = true;
    }

    // the uniform: the lights in row 0 (with the sun's slot among the cascaded lights), each view's fill in its row
    // after
    let (mut lights, sun_row) = lighting_of(frame);
    lights.sun_shadow = sun_shadow_of(&state.shadows, sun_row);
    let mut lighting = [0u8; LIGHTING_BYTES];
    pack_lighting(&lights, &mut lighting);
    state.scratch[..LIGHTING_BYTES].copy_from_slice(&lighting);
    state.used = UNIFORM_STRIDE as usize;
    let views = scene.view_draws();
    let table = frame.scene.views();
    let rows =
        (frame.scene.rows(View::DESC.id) as usize).min(usize::from(frame.settings.view_count));
    // SAFETY: as `lighting_of`'s; the view rows are the host's.
    let (clears, backdrops) = unsafe { (table.column(View::clear), table.column(View::backdrop)) };
    for (at, view) in views.iter().enumerate() {
        if state.fills.len() == state.fills.capacity()
            || (at + 2) * UNIFORM_STRIDE as usize > state.scratch.len()
        {
            break;
        }
        let row = view.view as usize;
        let background = if row < rows.min(clears.len()).min(backdrops.len()) {
            background_of(clears[row], backdrops[row])
        } else {
            None
        };
        let set = targets.of(view.view);
        if set != 0 {
            // a view of its own targets: its background is its pass's clear, transparent where it has none, so
            // present shows the views before it where it draws nothing (`postChain.ts` 233)
            state.own_clear[set - 1] = background.unwrap_or(CLEAR);
            state.fills.push(None);
            state.used = (2 + at) * UNIFORM_STRIDE as usize;
            continue;
        }
        let whole = view.rect == [0, 0, size[0], size[1]];
        let fill = match background {
            // the first view over the whole surface is the render pass's clear
            Some(colour) if at == 0 && whole => {
                state.clear = colour;
                None
            }
            other => other.map(|colour| colour.map(|c| c as f32)),
        };
        if let Some(colour) = fill {
            let from = (1 + at) * UNIFORM_STRIDE as usize;
            for (lane, value) in colour.iter().enumerate() {
                state.scratch[from + 4 * lane..from + 4 * lane + 4]
                    .copy_from_slice(&value.to_le_bytes());
            }
        }
        state.fills.push(fill);
        state.used = (2 + at) * UNIFORM_STRIDE as usize;
    }

    // the keys, once group 3 is on the device beside the shared layouts; the depths the geometry pass made, the shared
    // one and each own set's (its view's instance, V1b)
    state.depth = graph.created_in(names::DEPTH, 0);
    for k in 1..=targets.count() {
        state.own_depth[k - 1] = graph.created_in(names::DEPTH, OwnTargets::view(k));
    }
    let any_depth = state.depth || state.own_depth.contains(&true);
    let cascades = graph.created_in(names::SHADOW_CASCADES, 0);
    let ready = state.generation != 0 && state.made_for == state.generation;
    if ready && state.fills.iter().any(Option::is_some) {
        let local = KEY_FILL | if state.depth { 0 } else { KEY_NO_DEPTH };
        state.fill_slot = key_slot(
            &mut state.keys,
            state.generation,
            state.epoch,
            pipelines,
            local,
            Of::default(),
            NO_SLOT,
        );
    }
    // the key last asked for beside a draw that fades or may (once a run of draws with the same one)
    let mut beside = (u32::MAX, Of::default());
    for draw in scene.draws() {
        if state.slots.len() == state.slots.capacity() {
            break;
        }
        let slot = if ready && any_depth {
            slot_of(
                state,
                pipelines,
                scene::planned(draw),
                scene::fallback(draw),
                Of::record(draw),
            )
        } else {
            NO_SLOT
        };
        state.slots.push(slot);
        // A fading draw's key without the fade, and a whole one's with it where its batch has a crossfade twin, asked
        // for beside it (`scene::beside`): made ahead, so the frame a fade ends or starts draws at once.
        if let (true, Some(local)) = (ready && any_depth, scene::beside(draw)) {
            let of = Of::record(draw);
            if beside != (local, of) && state.generation != 0 {
                beside = (local, of);
                key_slot(
                    &mut state.keys,
                    state.generation,
                    state.epoch,
                    pipelines,
                    local,
                    of,
                    NO_SLOT,
                );
            }
        }
    }

    let format = names::format(names::SCENE_COLOUR).unwrap_or(TextureFormat::Rgba16Float);
    let mut pass = graph.add_pass(keys::Pass::Colour.name());
    pass.create(names::SCENE_COLOUR, TextureDecl::surface(format))
        .colour(names::SCENE_COLOUR, ColorLoad::Clear(state.clear), true);
    // the geometry pass's depth, tested equal and not written (stored for the passes after); reading it also keeps
    // the geometry pass from being culled from a frame that presents
    if state.depth {
        pass.depth(names::DEPTH, DepthLoad::Load, true);
    }
    // the cascades, every layer through one array view, where the cascade pass made them this frame: reading them
    // orders the cascade passes before this one
    if cascades {
        pass.sample_at(names::SHADOW_CASCADES, CASCADES_VIEW);
    }
    // the graph buffers the frame's records name (a kind's own)
    scene.declare_buffers(&mut pass);
    state.pass = pass.id();

    // each own set's, in its graph view (V1b): its scene colour at its texture's size, cleared to the view's background,
    // over its own depth (its view's instance)
    for k in 1..=targets.count() {
        if !views.iter().any(|view| targets.of(view.view) == k) {
            continue;
        }
        let [width, height] = targets.size(k);
        let mut pass = graph.add_pass(keys::Pass::Colour.name());
        pass.view(OwnTargets::view(k))
            .create(
                names::SCENE_COLOUR,
                TextureDecl::new(format, Size::Fixed { width, height }),
            )
            .colour(
                names::SCENE_COLOUR,
                ColorLoad::Clear(state.own_clear[k - 1]),
                true,
            );
        if state.own_depth[k - 1] {
            pass.depth(names::DEPTH, DepthLoad::Load, true);
        }
        // the frame's one array serves every view
        if cascades {
            pass.sample_at(names::SHADOW_CASCADES, CASCADES_VIEW);
        }
        scene.declare_buffers(&mut pass);
        state.own[k - 1] = pass.id();
    }
}

/// Makes what the pass keeps on `frame`'s device the first time it draws on it: group 3's layout, the fill's layout,
/// the BRDF table (written once) and its sampler. The ids of the device before are dead with it: nothing is destroyed
/// here.
fn attach<D: Device>(state: &mut ColourState, frame: &mut CoreFrame<'_, D>) -> Status {
    let epoch = frame.device.epoch();
    if state.epoch == epoch {
        return Status::Ok;
    }
    let mut entries = [BindGroupLayoutEntry {
        binding: 0,
        visibility: 0,
        ty: BindingType::Sampler(SamplerBinding::Filtering),
    }; GROUP_LIGHTING_ENTRIES.len()];
    for (out, held) in entries.iter_mut().zip(GROUP_LIGHTING_ENTRIES) {
        *out = BindGroupLayoutEntry {
            binding: held.binding,
            visibility: held.visibility,
            ty: match held.kind {
                BindingKind::Uniform { min_size } => BindingType::UniformBuffer {
                    dynamic_offset: false,
                    min_size,
                },
                BindingKind::Texture2dFloat { filterable } => BindingType::Texture {
                    sample: TextureSampleType::Float { filterable },
                    dimension: TextureViewDimension::D2,
                    multisampled: false,
                },
                BindingKind::FilteringSampler => BindingType::Sampler(SamplerBinding::Filtering),
                BindingKind::DepthTexture2dArray => BindingType::Texture {
                    sample: TextureSampleType::Depth,
                    dimension: TextureViewDimension::D2Array,
                    multisampled: false,
                },
                BindingKind::ComparisonSampler => BindingType::Sampler(SamplerBinding::Comparison),
                BindingKind::NonFilteringSampler => {
                    BindingType::Sampler(SamplerBinding::NonFiltering)
                }
            },
        };
    }
    let fill_entries = [BindGroupLayoutEntry {
        binding: 0,
        visibility: render_device::shader_stage::FRAGMENT,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: FILL_BYTES,
        },
    }];
    let device = &mut *frame.device;
    let Ok(lighting) = device.bind_group_layout_create(&BindGroupLayoutDesc {
        label: "colour/layout/lighting",
        entries: &entries,
    }) else {
        return Status::Device;
    };
    let Ok(fill_layout) = device.bind_group_layout_create(&BindGroupLayoutDesc {
        label: "colour/layout/fill",
        entries: &fill_entries,
    }) else {
        device.bind_group_layout_destroy(lighting);
        return Status::Device;
    };
    let address = |a: brdf::Address| match a {
        brdf::Address::ClampToEdge => AddressMode::ClampToEdge,
        brdf::Address::Repeat => AddressMode::Repeat,
    };
    let filter = |f: brdf::Filter| match f {
        brdf::Filter::Nearest => FilterMode::Nearest,
        brdf::Filter::Linear => FilterMode::Linear,
    };
    let Ok(sampler) = device.sampler_create(&SamplerDesc {
        label: "colour/brdf/scene",
        address: brdf::SAMPLER.address.map(address),
        mag: filter(brdf::SAMPLER.mag),
        min: filter(brdf::SAMPLER.min),
        mip: filter(brdf::SAMPLER.mip),
        compare: None,
        lod_min: 0.0,
        lod_max: 0.0,
        anisotropy: 1,
    }) else {
        device.bind_group_layout_destroy(lighting);
        device.bind_group_layout_destroy(fill_layout);
        return Status::Device;
    };
    let spec = TextureSpec {
        width: brdf::WIDTH,
        height: brdf::HEIGHT,
        mip_levels: brdf::MIP_LEVELS,
        format: TextureFormat::Rgba16Float,
        usage: texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
        ..TextureSpec::default()
    };
    let label = Label::new(keys::Pass::Colour.name(), "brdf", "scene");
    let Ok(table) = frame.gpu.texture(frame.device, label, &spec) else {
        frame.device.bind_group_layout_destroy(lighting);
        frame.device.bind_group_layout_destroy(fill_layout);
        frame.device.sampler_destroy(sampler);
        return Status::Device;
    };
    let written = frame.device.texture_write(
        table.texture,
        &TextureWrite {
            mip: 0,
            origin: [0; 3],
            size: [brdf::WIDTH, brdf::HEIGHT, 1],
            bytes_per_row: brdf::BYTES_PER_ROW,
            rows_per_image: brdf::HEIGHT,
        },
        brdf::DATA,
    );
    if written.is_err() {
        frame.gpu.texture_release(table);
        frame.device.bind_group_layout_destroy(lighting);
        frame.device.bind_group_layout_destroy(fill_layout);
        frame.device.sampler_destroy(sampler);
        return Status::Device;
    }
    let Some((fallback, compare, depth_sampler)) = attach_shadows(frame) else {
        frame.gpu.texture_release(table);
        frame.device.bind_group_layout_destroy(lighting);
        frame.device.bind_group_layout_destroy(fill_layout);
        frame.device.sampler_destroy(sampler);
        return Status::Device;
    };
    state.epoch = epoch;
    state.layouts[3] = lighting;
    state.fill_layout = fill_layout;
    state.sampler = sampler;
    state.brdf = Some(table);
    state.uniform = None;
    state.uniform_bytes = 0;
    state.shadow_fallback = Some(fallback);
    state.shadow_compare = compare;
    state.shadow_depth_sampler = depth_sampler;
    state.shadows_uniform = None;
    state.shadows_dirty = true;
    Status::Ok
}

/// The shadow receiver's device objects (the module's notes): the fallback depth array, written once, PCF's
/// comparison sampler (less, linear, clamped: Babylon's shadow map sampler with its comparison on) and PCSS's
/// non-filtering one (nearest, clamped). `None` when the device refused one; nothing it made is kept.
fn attach_shadows<D: Device>(
    frame: &mut CoreFrame<'_, D>,
) -> Option<(PooledTexture, SamplerId, SamplerId)> {
    let spec = TextureSpec {
        width: 1,
        height: 1,
        depth_or_layers: SHADOW_FALLBACK_LAYERS,
        format: TextureFormat::Depth16Unorm,
        usage: texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
        ..TextureSpec::default()
    };
    let label = Label::new(keys::Pass::Colour.name(), "shadows", "none");
    let fallback = frame.gpu.texture(frame.device, label, &spec).ok()?;
    let written = frame.device.texture_write(
        fallback.texture,
        &TextureWrite {
            mip: 0,
            origin: [0; 3],
            size: [1, 1, SHADOW_FALLBACK_LAYERS],
            bytes_per_row: 2,
            rows_per_image: 1,
        },
        &SHADOW_FALLBACK_TEXELS,
    );
    let sampler = |device: &mut D, label, filter, compare| {
        device
            .sampler_create(&SamplerDesc {
                label,
                address: [AddressMode::ClampToEdge; 3],
                mag: filter,
                min: filter,
                mip: FilterMode::Nearest,
                compare,
                lod_min: 0.0,
                lod_max: 0.0,
                anisotropy: 1,
            })
            .ok()
    };
    let compare = written.ok().and_then(|()| {
        sampler(
            frame.device,
            "colour/shadows/compare",
            FilterMode::Linear,
            Some(CompareFunction::Less),
        )
    });
    let Some(compare) = compare else {
        frame.gpu.texture_release(fallback);
        return None;
    };
    let Some(depth_sampler) = sampler(
        frame.device,
        "colour/shadows/depth",
        FilterMode::Nearest,
        None,
    ) else {
        frame.gpu.texture_release(fallback);
        frame.device.sampler_destroy(compare);
        return None;
    };
    Some((fallback, compare, depth_sampler))
}

/// The uniform at the size [`reserve`] asked for, this frame's bytes in it, group 3 and the fill's group. `None` when
/// the device refused one.
fn upload<D: Device>(
    state: &mut ColourState,
    frame: &mut CoreFrame<'_, D>,
) -> Option<(BindGroupId, BindGroupId)> {
    let bytes = state.scratch.len() as u64;
    let uniform = match state.uniform {
        Some(held) if state.uniform_bytes >= bytes => held,
        held => {
            if let Some(held) = held {
                frame.gpu.buffer_release(held);
            }
            let label = Label::new(keys::Pass::Colour.name(), "lighting", "scene");
            let made = frame
                .gpu
                .buffer(
                    frame.device,
                    label,
                    bytes,
                    buffer_usage::UNIFORM | buffer_usage::COPY_DST,
                )
                .ok()?;
            state.uniform = Some(made);
            state.uniform_bytes = bytes;
            made
        }
    };
    frame
        .device
        .buffer_write(
            uniform.id,
            0,
            &state.scratch[..state.used.max(LIGHTING_BYTES)],
        )
        .ok()?;
    let shadows = match state.shadows_uniform {
        Some(held) => held,
        None => {
            let label = Label::new(keys::Pass::Colour.name(), "shadows", "scene");
            let made = frame
                .gpu
                .buffer(
                    frame.device,
                    label,
                    SHADOWS_BYTES as u64,
                    buffer_usage::UNIFORM | buffer_usage::COPY_DST,
                )
                .ok()?;
            state.shadows_uniform = Some(made);
            state.shadows_dirty = true;
            made
        }
    };
    if state.shadows_dirty {
        frame
            .device
            .buffer_write(shadows.id, 0, &state.shadows_bytes)
            .ok()?;
        state.shadows_dirty = false;
    }
    // the frame graph's cascades where a pass of this one reads them (each reads the same array), else the fallback
    let cascades = [state.pass]
        .iter()
        .chain(&state.own)
        .find_map(|&pass| frame.graph.targets(pass)?.read(names::SHADOW_CASCADES))
        .or(state.shadow_fallback)?;
    let table = state.brdf?;
    let lighting = frame
        .gpu
        .bind_group(
            frame.device,
            Label::new(keys::Pass::Colour.name(), "lighting", "scene"),
            state.layouts[3],
            &[
                BindEntry {
                    binding: lighting_bind::LIGHTING,
                    resource: BindingResource::Buffer {
                        buffer: uniform.id,
                        offset: 0,
                        size: LIGHTING_BYTES as u64,
                    },
                    generation: uniform.generation,
                },
                BindEntry {
                    binding: lighting_bind::ENVIRONMENT_BRDF,
                    resource: BindingResource::TextureView(table.view),
                    generation: table.generation,
                },
                // made once a device: the epoch steps with the device
                BindEntry {
                    binding: lighting_bind::ENVIRONMENT_BRDF_SAMPLER,
                    resource: BindingResource::Sampler(state.sampler),
                    generation: state.epoch,
                },
                BindEntry {
                    binding: lighting_bind::SHADOWS,
                    resource: BindingResource::Buffer {
                        buffer: shadows.id,
                        offset: 0,
                        size: SHADOWS_BYTES as u64,
                    },
                    generation: shadows.generation,
                },
                BindEntry {
                    binding: lighting_bind::SHADOW_CASCADES,
                    resource: BindingResource::TextureView(cascades.view),
                    generation: cascades.generation,
                },
                BindEntry {
                    binding: lighting_bind::SHADOW_COMPARE,
                    resource: BindingResource::Sampler(state.shadow_compare),
                    generation: state.epoch,
                },
                BindEntry {
                    binding: lighting_bind::SHADOW_DEPTH_SAMPLER,
                    resource: BindingResource::Sampler(state.shadow_depth_sampler),
                    generation: state.epoch,
                },
            ],
        )
        .ok()?;
    let fill_group = if state.fills.iter().any(Option::is_some) {
        frame
            .gpu
            .bind_group(
                frame.device,
                Label::new(keys::Pass::Colour.name(), "fill", "scene"),
                state.fill_layout,
                &[BindEntry {
                    binding: 0,
                    resource: BindingResource::Buffer {
                        buffer: uniform.id,
                        offset: 0,
                        size: FILL_BYTES,
                    },
                    generation: uniform.generation,
                }],
            )
            .ok()?
    } else {
        BindGroupId::NULL
    };
    Some((lighting, fill_group))
}

/// The graph passes [`setup`] declares at most on a frame with `sets` own target sets: the shared targets' and one
/// each own set (what the shadow passes leave of the graph's room, `passes::passes_after`).
pub(super) fn passes_wanted(sets: usize) -> usize {
    1 + sets
}

/// Draws every view's lit opaque colour: one render pass (more when the commands outgrow their room), `scene_colour`
/// cleared once, each view's background filled in its rectangle, then its draws with the lit fragment, depth tested
/// equal against the geometry pass's. A draw whose pipeline is not ready is skipped and counted, never waited for.
/// Allocates nothing on the core's heap. A pass the graph culled draws and counts nothing.
pub fn execute<D: Device>(
    state: &mut ColourState,
    scene: &mut SceneState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    // a key the table had no room for is a draw skipped: said once (`KeyTable`'s notes)
    state
        .keys
        .say_refused(keys::Pass::Colour.id(), &mut frame.frame.results);
    // the shared targets' pass first, then each own set's: the passes the graph kept
    let mut passes = [PassId::NONE; 1 + MAX_OWN];
    passes[0] = state.pass;
    passes[1..].copy_from_slice(&state.own);
    // of them, the ones of this run (`passes::schedule`: the passes the graph's order puts here)
    for pass in &mut passes {
        if !run.has(*pass) {
            *pass = PassId::NONE;
        }
    }
    if passes
        .iter()
        .all(|&pass| frame.graph.targets(pass).is_none())
    {
        return Status::Ok;
    }
    // a frame with no view is the clear alone: nothing is made or written for it
    let (lighting, fill_group) = if scene.view_draws().is_empty() {
        (BindGroupId::NULL, BindGroupId::NULL)
    } else {
        // the shared records and groups, whichever scene pass draws first
        if scene::prepare(scene, frame) != Status::Ok || attach(state, frame) != Status::Ok {
            return Status::Device;
        }
        state.made_for = scene.generation();
        let Some(groups) = upload(state, frame) else {
            return Status::Device;
        };
        groups
    };
    let scene_groups = scene.groups();
    let generation = state.generation;
    {
        let (pipelines, epoch) = (&mut *frame.pipelines, state.epoch);
        let ColourState { slots, keys, .. } = &mut *state;
        scene::follow_bindings(scene, generation, slots, |draw, local, planned| {
            key_slot(
                keys,
                generation,
                epoch,
                pipelines,
                local,
                Of::record(draw),
                planned,
            )
        });
    }
    let timing = super::timing_tag(frame.frame.settings.frame, pass_name::COLOUR);
    let Ok(encoder) = frame.device.encoder_begin(PASS_LABEL) else {
        return Status::Device;
    };
    let mut result = Ok(());
    for (set, pass) in passes.into_iter().enumerate() {
        // each set's first device pass is timed under the pass's one name, which the host sums (V1b)
        let mut timed = Some(timing);
        let groups = (lighting, fill_group, scene_groups);
        result = draw_set(state, scene, frame, encoder, groups, set, pass, &mut timed);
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

/// Records the views of set `set` (0: the shared targets, each view filled and drawn in its rectangle; `k`: own set
/// `k`, its view over the whole of its targets, its background the pass's clear) into `pass`'s targets, in one device
/// pass or more. `groups` are the lights', the fill's and the scene's. The set's first device pass carries `timed`
/// (taken).
#[allow(clippy::too_many_arguments)]
fn draw_set<D: Device>(
    state: &mut ColourState,
    scene: &SceneState,
    frame: &mut CoreFrame<'_, D>,
    encoder: render_device::EncoderId,
    groups: (BindGroupId, BindGroupId, Option<[BindGroupId; 2]>),
    set: usize,
    pass: PassId,
    timed: &mut Option<u32>,
) -> render_device::DeviceResult<()> {
    let (lighting, fill_group, scene_groups) = groups;
    let Some(targets) = frame.graph.targets(pass) else {
        return Ok(());
    };
    let Some(&first) = targets.colour.first() else {
        return Ok(());
    };
    let mut colour = [first];
    let mut depth = targets.depth;
    let own = state.targets;
    let place = |view: &ViewDraws| -> Option<[u32; 4]> {
        if own.of(view.view) != set {
            None
        } else if set == 0 {
            Some(view.rect)
        } else {
            let [width, height] = own.size(set);
            Some([0, 0, width, height])
        }
    };
    let ColourState {
        commands,
        slots,
        fills,
        fill_slot,
        ..
    } = state;
    let fill_slot = *fill_slot;
    let offsets = scene.offsets();
    let draws = scene.draws();
    let mut result = Ok(());
    // Sends the commands recorded so far as one device pass; the next one loads what it drew.
    // the triangles the indirect draws recorded since the last device pass state
    let mut stated = 0u32;
    let mut flush = |device: &mut D,
                     drawn: &mut super::Drawn,
                     commands: &mut Vec<PassCommand>,
                     colour: &mut [ColorAttachment; 1],
                     depth: &mut Option<render_device::DepthAttachment>,
                     stated: &mut u32| {
        let sent = super::render_pass(
            device,
            drawn,
            encoder,
            &RenderPassDesc {
                label: PASS_LABEL,
                color: colour,
                depth: *depth,
                timestamp: timed.take(),
            },
            commands,
            offsets,
        );
        if sent.is_ok() {
            drawn.indirect(*stated);
        }
        *stated = 0;
        commands.clear();
        colour[0].load = ColorLoad::Load;
        if let Some(depth) = depth {
            depth.load = DepthLoad::Load;
        }
        sent
    };
    commands.clear();
    // the scene's groups for a view's draws: the instances', the view's and the lights'
    let scene_groups_of =
        |commands: &mut Vec<PassCommand>, view: &ViewDraws, groups: [BindGroupId; 2]| {
            commands.push(PassCommand::SetBindGroup {
                index: bind::GROUP_INSTANCES,
                group: groups[1],
                offset_first: 0,
                offset_count: 0,
            });
            commands.push(PassCommand::SetBindGroup {
                index: bind::GROUP_VIEW,
                group: groups[0],
                offset_first: view.view,
                offset_count: 1,
            });
            commands.push(PassCommand::SetBindGroup {
                index: lighting_bind::GROUP_LIGHTING,
                group: lighting,
                offset_first: 0,
                offset_count: 0,
            });
        };
    let rect_of = |commands: &mut Vec<PassCommand>, rect: [u32; 4]| {
        let [x, y, width, height] = rect;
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
    };
    'views: for (at, view) in scene.view_draws().iter().enumerate() {
        let Some(rect) = place(view) else {
            continue;
        };
        if commands.len() + VIEW_COMMANDS + DRAW_COMMANDS > commands.capacity() {
            result = flush(
                frame.device,
                &mut frame.drawn,
                commands,
                &mut colour,
                &mut depth,
                &mut stated,
            );
            if result.is_err() {
                break;
            }
        }
        rect_of(commands, rect);
        if fills.get(at).copied().flatten().is_some() {
            // resolved once a fill, so a fill skipped is counted
            let pipeline = frame.pipelines.resolve(fill_slot);
            if !pipeline.is_null() && fill_group != BindGroupId::NULL {
                commands.push(PassCommand::SetPipeline(pipeline));
                commands.push(PassCommand::SetBindGroup {
                    index: 0,
                    group: fill_group,
                    offset_first: 1 + at as u32,
                    offset_count: 1,
                });
                commands.push(PassCommand::Draw {
                    first_vertex: 0,
                    vertex_count: 3,
                    first_instance: 0,
                    instance_count: 1,
                });
            }
        }
        // a view the geometry pass did not draw has no depth of its own to test against: filled, nothing drawn
        let (true, true, Some(groups)) = (view.geometry, depth.is_some(), scene_groups) else {
            continue;
        };
        if view.count == 0 {
            continue;
        }
        scene_groups_of(commands, view, groups);
        // what the device pass has set: a draw sets only what differs
        let mut bound = scene::Bound::new(groups[1]);
        for at in view.first as usize..(view.first + view.count) as usize {
            let draw = &draws[at];
            // in the plan for its keys alone: nothing to draw, and nothing skipped to count
            if scene::warms(draw) {
                continue;
            }
            // resolved once a draw, so each draw skipped is counted
            let pipeline = frame
                .pipelines
                .resolve(slots.get(at).copied().unwrap_or(NO_SLOT));
            if pipeline.is_null() {
                continue;
            }
            let Some(ready) = scene::ready(scene, frame, pass, groups[1], at, draw) else {
                continue;
            };
            if commands.len() + ready.commands(&bound) > commands.capacity() {
                result = flush(
                    frame.device,
                    &mut frame.drawn,
                    commands,
                    &mut colour,
                    &mut depth,
                    &mut stated,
                );
                if result.is_err() {
                    break 'views;
                }
                rect_of(commands, rect);
                scene_groups_of(commands, view, groups);
                bound = scene::Bound::new(groups[1]);
            }
            stated = stated.saturating_add(scene::draw(commands, &mut bound, pipeline, draw, &ready));
        }
    }
    if result.is_ok() {
        // the last device pass, or the set's only one (which clears the target with nothing drawn)
        result = flush(
            frame.device,
            &mut frame.drawn,
            commands,
            &mut colour,
            &mut depth,
            &mut stated,
        );
    }
    result
}

/// The pass's pipelines: the keys of [`keys::Pass::Colour`]'s range whose generation the shared layouts have: a draw's
/// the colour twin of the template's variant of its low bits ([`render_shader::colour::compose`]), the fill's
/// [`FILL_SOURCE`]. Any other key answers "no such pipeline" (`module_text` false), which fails it in the manager.
///
/// The kinds are the frame's (`passes::CorePipelines` hands them in: a draw's module is composed with the chunks of
/// its key's kind, and reads the kind's stream as vertex buffer 1); [`PipelineSource`] for the state alone knows none.
impl ColourState {
    pub(super) fn module_key_with<K: Kinds>(&self, key: u32, kinds: &K) -> u64 {
        match parts(&self.keys, key) {
            Some((_, extra, _, _)) if extra & KEY_FILL != 0 => FILL_MODULE,
            // the variant, the kind's chunks and the key's shader (the composer's link, `shader_key`): the
            // handedness and the generation choose an entry point and a layout, not a module
            Some(_) => self.keys.full(key).map_or(0, |full| shader_key::scene_module(full, kinds)),
            None => u64::from(keys::local(key)),
        }
    }

    pub(super) fn module_text_with<K: Kinds>(
        &self,
        key: u32,
        text: &mut String,
        kinds: &K,
    ) -> bool {
        let Some((generation, extra, _, _)) = parts(&self.keys, key) else {
            return false;
        };
        if generation == 0 || generation > self.generation {
            return false;
        }
        if extra & KEY_FILL != 0 {
            text.push_str(FILL_SOURCE);
            return true;
        }
        // the colour template composed for the whole key (`shader_key`, the composer's link)
        self.keys.full(key).is_some_and(|full| {
            shader_key::scene_text(&render_shader::frame::COLOUR, full, kinds, text)
        })
    }

    pub(super) fn label_of(&self, key: u32) -> Label<'_> {
        let extra = parts(&self.keys, key).map_or(0, |parts| parts.1);
        let feature = if extra & KEY_FILL != 0 {
            "fill"
        } else {
            feature(extra)
        };
        Label::new(keys::Pass::Colour.name(), feature, "scene")
    }

    pub(super) fn describe_with<K: Kinds, R>(
        &self,
        key: u32,
        shader: ShaderId,
        kinds: &K,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let Some((_, extra, variant, of)) = parts(&self.keys, key) else {
            return make(&keys::unmade(shader));
        };
        let target = [ColorTarget {
            format: names::format(names::SCENE_COLOUR).unwrap_or(TextureFormat::Rgba16Float),
            blend: None,
            write_mask: 0xf,
        }];
        let depth_format = names::format(names::DEPTH).unwrap_or(TextureFormat::Depth32Float);
        if extra & KEY_FILL != 0 {
            if self.fill_layout.is_null() {
                return make(&keys::unmade(shader));
            }
            let layouts = [self.fill_layout];
            return make(&RenderPipelineDesc {
                label: "",
                shader,
                vertex_entry: "fill_vertex",
                fragment_entry: Some("fill_fragment"),
                layouts: &layouts,
                vertex_buffers: &[],
                topology: Topology::TriangleList,
                cull: CullMode::None,
                front_face: FrontFace::Ccw,
                // over whatever the depth holds, and leaving it
                depth: (extra & KEY_NO_DEPTH == 0).then_some(DepthState {
                    format: depth_format,
                    write: false,
                    compare: CompareFunction::Always,
                    bias: 0,
                    bias_slope_scale: 0.0,
                    bias_clamp: 0.0,
                }),
                color_targets: &target,
                samples: 1,
            });
        }
        if self.layouts.iter().any(|layout| layout.is_null()) {
            return make(&keys::unmade(shader));
        }
        // group 2 as the key's kind has it: the instances, then the kind's own data (`kinds::data`)
        let Some((instances, _)) = self.kind_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        // group 1 likewise: the material's, with the kind's own textures as arrays where it states them
        // (`kinds::arrays`)
        let Some(material) = self.array_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        let layouts = [self.layouts[0], material, instances, self.layouts[3]];
        let mut attributes = [VertexAttribute {
            location: 0,
            offset: 0,
            format: VertexFormat::Float32x3,
        }; 4];
        let (stride, count) =
            vertex_layout(variant, extra & KEY_COLOUR_BYTES != 0, &mut attributes);
        // the vertex buffers: slot 0, the mesh's streams the key names, the kind's own (`kinds::streams`)
        let stream = kinds.stream_layout(of.kind, of.streams);
        let first = VertexBufferLayout {
            stride,
            step: VertexStep::Vertex,
            attributes: &attributes[..count],
        };
        let (buffers, slots) = super::kinds::streams::layouts(of.streams, first, &stream);
        let buffers = &buffers[..slots];
        // the geometry pass's cull, front face and vertex entry for the same variant and handedness
        let (front_face, cull, vertex_entry) = raster(extra, variant);
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry,
            fragment_entry: Some(colour_entry::FRAGMENT),
            layouts: &layouts,
            vertex_buffers: buffers,
            topology: Topology::TriangleList,
            cull,
            front_face,
            // the geometry pass's depth, tested equal (the module's notes), never written
            depth: Some(DepthState {
                format: depth_format,
                write: false,
                compare: CompareFunction::Equal,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &target,
            samples: 1,
        })
    }
}

impl PipelineSource for ColourState {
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
    use super::super::scene::{KEY_MIRRORED, KEY_SPLIT};
    use super::{background_of, default_sun_direction, key, parts, Of, KEY_FILL, KEY_NO_DEPTH};
    use crate::pipeline::keys::KeyTable;
    use render_shader::geometry::GeometryVariant;

    #[test]
    fn a_key_keeps_its_generation_its_bits_its_variant_and_its_kind() {
        let mut table = KeyTable::default();
        let variant = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::CUTOUT);
        let local = u32::from(variant.bits()) | KEY_SPLIT | KEY_MIRRORED;
        let mesh = Of::default();
        let draw = key(&mut table, 5, local, mesh).unwrap();
        assert_eq!(
            parts(&table, draw),
            Some((5, KEY_SPLIT | KEY_MIRRORED, variant, mesh))
        );
        let fill = key(&mut table, 511, KEY_FILL | KEY_NO_DEPTH, mesh).unwrap();
        let (generation, extra, _, _) = parts(&table, fill).unwrap();
        assert_eq!((generation, extra), (511, KEY_FILL | KEY_NO_DEPTH));
        // a kind's draw of the same variant is another key
        let kind = Of {
            kind: 2,
            streams: 1,
            ..Of::default()
        };
        let other = key(&mut table, 5, local, kind).unwrap();
        assert!(other != draw);
        assert_eq!(parts(&table, other).unwrap().3, kind);
    }

    #[test]
    fn the_default_sun_is_babylons_normalised_vector() {
        // (-4, -10, 6) / √152: √152 = 12.328828005937952
        let d = default_sun_direction();
        assert_eq!(
            d,
            [
                (-4.0 / 12.328828005937952f64) as f32,
                (-10.0 / 12.328828005937952f64) as f32,
                (6.0 / 12.328828005937952f64) as f32
            ]
        );
    }

    #[test]
    fn a_view_fills_with_its_clear_or_transparent_under_a_backdrop_or_not_at_all() {
        // each channel's 2.2 power: 0.5^2.2 = 0.217637640824031, 0.25^2.2 = 0.04736614270344993, 0^2.2 = 0; alpha 1
        let linear = background_of([0.5, 0.25, 0.0, 1.0], [0.0; 4]).expect("a fill");
        for (got, want) in linear
            .iter()
            .zip([0.217637640824031, 0.04736614270344993, 0.0, 1.0])
        {
            assert!((got - want).abs() < 1e-12, "{linear:?}");
        }
        let white = background_of([1.0, 1.0, 1.0, 1.0], [0.0; 4]);
        assert_eq!(white, Some([1.0; 4]));
        assert_eq!(
            background_of([0.2, 0.3, 0.4, 1.0], [0.5, 0.5, 0.5, 1.0]),
            Some([0.0; 4])
        );
        assert_eq!(background_of([0.2, 0.3, 0.4, 0.0], [0.0; 4]), None);
        // what has no power to raise to is black, and the largest channel's is a number
        let odd = background_of([-0.5, f32::NAN, f32::INFINITY, 1.0], [0.0; 4]).expect("a fill");
        assert_eq!(odd[..2], [0.0; 2]);
        assert!(odd[2].is_finite(), "{odd:?}");
    }
}
