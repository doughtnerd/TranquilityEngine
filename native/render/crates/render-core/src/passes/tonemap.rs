//! The core frame's tone map and the finish's sRGB encode (task D11a′; design row D11a′ of
//! `docs/design/0827-render-core/core-frame.md` §5, from post chain A): reads `scene_colour`, writes `finish`
//! ([`crate::graph::names`]), as Babylon's finish pass does with post otherwise off: the exposure, the tone curve, the
//! exact sRGB encode, no dither. The maths and the Babylon lines it follows are in the shader,
//! `native/render/shaders/tonemap.wgsl`; its oracle test is `render-shader/tests/tonemap_oracle.rs`.
//!
//! **A frame.** [`setup`] declares the read of `scene_colour`, or of what the anti-aliasing made of it over the frames
//! (`passes/temporal.rs`), and makes `finish` at the surface's size, cleared to
//! opaque black, and asks the pipeline manager for the key of each curve a shown view draws with. [`execute`] draws, in
//! one render pass, one full-screen triangle a view that ends on a canvas (a camera, the scene view, a preview; not a
//! render texture's or a probe's view), in the view's rectangle (`View.rect` in whole pixels, a viewport and a scissor,
//! rounded by `passes/rect.rs` as the geometry pass and present round), with the view's own curve and exposure,
//! in view-row order; outside every view the finish keeps the clear. A draw whose pipeline is not ready is skipped and
//! counted by the manager ([`Pipelines::resolve`]), never waited for: the finish is then the clear there. The pass is
//! timed under `PASS_NAME_TONEMAP`.
//!
//! **The curve and the exposure are the view's** (layout revision 9's `View.tone_curve` and `View.exposure`, the
//! camera's as Babylon's finish reads them, `postChain.ts:307`): the curve one of `tone_curve` (a value past the four
//! draws with none), the exposure the view's when it is finite and above zero, else 1 (a row the host left: Babylon's
//! exposure with no PostProcessing component, `postEffects.ts:306`). A camera with no PostProcessing component draws
//! with no curve. Each view has its own slot of the uniform buffer ([`VALUES_STRIDE`] bytes, a dynamic offset a draw),
//! written before the pass; each curve is its own pipeline, bound when the curve changes from the draw before.
//!
//! **Sharpening** (ADR 0780): a picture the anti-aliasing put together is sharpened by the camera's `ViewParams.sharpening`
//! as it is read, before the curve, where Unreal's tone mapper sharpens too; no pass of its own.
//!
//! **The key** (`keys::Pass::Tonemap`'s range): `local = generation << 2 | curve`. The curve (Babylon's
//! `TONE_MAPPING_CODE`) is written into the module's text as its `TONE_CURVE` constant, so the fragment has no branch
//! at run time; the pipeline's label is `tonemap/<curve>/finish`. The generation counts the bind-group layouts the
//! pass made: a layout is the device's, and the pass makes it in [`begin`] (the first frame with a surface size, and
//! again on a device that replaced the one before), before the pipeline manager is serviced, so the key is asked for
//! that same frame and described with the layout it names, of the current device. A key of an older generation is
//! never described (its module has no text: it fails) nor drawn with.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame: [`begin`] (after
//! `present::begin`, before any pass's `setup`), then, third of its passes, [`setup`] (declare into the graph), then,
//! after the graph compiled and the pipelines were serviced, [`execute`]. [`reserve`] is called from `frame_begin`
//! (`super::reserve`): the only place the pass allocates.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{pass_name, tone_curve};
use render_abi::{Capacities, Status, View, ViewParams};
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, ColorLoad, ColorTarget, CullMode, Device, FrontFace, PassCommand,
    PipelineId, RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension, Topology,
};

use super::kinds::Run;
use super::rect::view_pixels;
use super::scene::{own_targets, OwnTargets, MAX_OWN};
use super::CoreFrame;
use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer};
use crate::graph::{names, GraphState, PassId, Size, TextureDecl};
use crate::pipeline::{keys, PipelineSource, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The shader (`native/render/shaders/tonemap.wgsl`), as the file has it.
const SOURCE: &str = include_str!("../../../../shaders/tonemap.wgsl");
/// The line of [`SOURCE`] the module's text replaces with the key's curve.
const CURVE_LINE: &str = "const TONE_CURVE: u32 = 0u;";

/// Babylon's tone curves by `TONE_MAPPING_CODE` (`finishShader.ts:48`, the values of `tone_curve`), as the labels
/// name them.
const CURVES: [&str; 4] = ["none", "aces", "agx", "neutral"];
/// Bits of a key's local value that are its curve.
const CURVE_BITS: u32 = 2;
/// The generations a key holds (the local value's bits above the curve's).
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - CURVE_BITS);

/// What the finish is cleared to before the views are drawn: opaque black.
const CLEAR: [f64; 4] = [0.0, 0.0, 0.0, 1.0];
/// The render pass, as the device labels it (`<pass>/<feature>/<view>`).
const PASS_LABEL: &str = "tonemap/draw/finish";
/// The view table's id (`layouts.md`).
const VIEWS: u32 = 7;
/// `View.kind`s whose finish is drawn: camera 0, scene view 2, preview 3 (a texture's view, 1, and a probe's, 4, are
/// not a canvas's).
const SHOWN_KINDS: [u8; 3] = [0, 2, 3];
/// The uniform's bytes: `ToneValues` in the shader.
const VALUES_BYTES: u64 = 32;
/// The bytes between two views' values in the uniform buffer: WebGPU's least `minUniformBufferOffsetAlignment` that
/// every device meets (256), the step a dynamic offset takes.
pub const VALUES_STRIDE: u64 = 256;
/// Commands a view at most: the pipeline (when its curve is not the draw before's), the bind group at the view's
/// offset, the viewport, the scissor and the draw.
const COMMANDS_A_VIEW: usize = 5;

/// The pass's state across frames.
#[derive(Debug)]
pub struct TonemapState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
    /// This frame's pipeline slot of each curve, by `tone_curve`; [`NO_SLOT`] for a curve no shown view draws with,
    /// and for all before the pass has a layout on the device.
    slots: [u32; 4],
    /// The views the capacities latched by [`reserve`] hold: the uniform buffer's room is one slot each.
    views: u32,
    /// The views the uniform buffer held now has room for.
    values_views: u32,
    /// The epoch of the device the layout and the uniform buffer are of; 0 before the first.
    epoch: u32,
    /// The layouts made so far (wrapping inside [`GENERATIONS`], never 0 after the first): the key's generation, the
    /// only one described.
    generation: u32,
    /// The bind-group layout: the scene colour and the uniform.
    layout: BindGroupLayoutId,
    /// The uniform buffer, held from the pool for as long as the device lives.
    values: Option<PooledBuffer>,
    /// The render pass's commands, grown in [`reserve`].
    commands: Vec<PassCommand>,
    /// The render pass's dynamic offsets, one a draw, grown in [`reserve`].
    offsets: Vec<u32>,
    /// This frame's rule (`scene::own_targets`) and each own set's pass ([`PassId::NONE`] for a set whose scene colour
    /// the colour pass did not make: its view is tone-mapped from the shared scene colour), by set − 1.
    targets: OwnTargets,
    own: [PassId; MAX_OWN],
    /// The graph's name of each set's picture, by set.
    pictures: [&'static str; 1 + MAX_OWN],
}

impl Default for TonemapState {
    fn default() -> Self {
        TonemapState {
            pass: PassId::NONE,
            slots: [NO_SLOT; 4],
            views: 0,
            values_views: 0,
            epoch: 0,
            generation: 0,
            layout: BindGroupLayoutId::NULL,
            values: None,
            commands: Vec::new(),
            offsets: Vec::new(),
            targets: OwnTargets::default(),
            own: [PassId::NONE; MAX_OWN],
            pictures: [names::SCENE_COLOUR; 1 + MAX_OWN],
        }
    }
}

/// What an own set's finish is cleared to: transparent black, so where its tone map does not draw (its pipeline not
/// ready) present shows the views under it.
const OWN_CLEAR: [f64; 4] = [0.0; 4];

/// The pass's pipeline key of `generation` and `curve`.
fn key(generation: u32, curve: u32) -> Option<u32> {
    keys::key(keys::Pass::Tonemap, generation << CURVE_BITS | curve)
}

/// A key's generation and curve.
fn parts(key: u32) -> (u32, u32) {
    let local = keys::local(key);
    (local >> CURVE_BITS, local & ((1 << CURVE_BITS) - 1))
}

/// The curve a view's `tone_curve` draws with, an index of [`CURVES`]: the value, or none for one past the four.
fn curve_of(value: u8) -> usize {
    if usize::from(value) < CURVES.len() {
        usize::from(value)
    } else {
        usize::from(tone_curve::NONE)
    }
}

/// How much of the shader's sharpening a camera's `sharpening` (0 to 1) asks for: two stops of it less than all at 0, as
/// FSR 2 reads its own (`ffx_fsr2.cpp`, `-2 s + 2` stops of `FsrRcasCon`), and none for 0 itself or for no number.
fn sharpness_of(sharpening: f32) -> f32 {
    if sharpening > 0.0 { libm::exp2f(2.0 * sharpening.min(1.0) - 2.0) } else { 0.0 }
}

/// A view's uniform values (`ToneValues`): the exposure, the view's `exposure` when it is finite and above zero, else
/// 1 (a row the host left: Babylon's exposure with no PostProcessing component).
/// `sharpness`: [`sharpness_of`]'s. `scale`: the picture's size over the finish's. `placed`: the view's rectangle.
fn tone_values(exposure: f32, sharpness: f32, scale: [f32; 2], placed: [u32; 4]) -> [u8; VALUES_BYTES as usize] {
    let exposure = if exposure.is_finite() && exposure > 0.0 {
        exposure
    } else {
        1.0
    };
    let mut bytes = [0; VALUES_BYTES as usize];
    // (the last pixel, not the one after it)
    let [x, y, width, height] = placed.map(|pixels| pixels as f32);
    let values = [exposure, sharpness, scale[0], scale[1], x, y, x + width - 1.0, y + height - 1.0];
    for (word, value) in bytes.chunks_exact_mut(4).zip(values) {
        word.copy_from_slice(&value.to_le_bytes());
    }
    bytes
}

/// Grows the render pass's commands to [`COMMANDS_A_VIEW`] a view of `capacities` and its offsets to one a view, and
/// latches the views the uniform buffer must hold ([`begin`] makes it again when it holds fewer). The only place the
/// pass allocates.
pub fn reserve(state: &mut TonemapState, capacities: &Capacities) -> Status {
    let views = capacities.views as usize;
    let commands = state
        .commands
        .try_reserve_exact((COMMANDS_A_VIEW * views).saturating_sub(state.commands.len()));
    let offsets = state
        .offsets
        .try_reserve_exact(views.saturating_sub(state.offsets.len()));
    if commands.is_err() || offsets.is_err() {
        return Status::MemoryRefused;
    }
    state.views = capacities.views;
    Status::Ok
}

/// The shown views this frame: rows `0..rows` of `kinds`, `rects` and the rest, `rows` the frame's view count, at most
/// the table's rows.
fn shown_rows(frame: &FrameContext) -> usize {
    u32::from(frame.settings.view_count).min(frame.scene.rows(VIEWS)) as usize
}

/// Declares what the pass reads (`picture` of each set: its `scene_colour`, or that resolved) and writes (`finish`, made at the surface's size and cleared) this
/// frame, and asks `pipelines` for the key of each curve a shown view draws with, of the layout [`begin`] made or kept
/// ([`Pipelines::request`]), before the manager is serviced, so the device is asked for them this frame. Allocates
/// nothing. A frame with no surface size declares and asks nothing.
pub fn setup(
    state: &mut TonemapState,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
    picture: impl Fn(usize) -> &'static str,
) {
    state.pictures = core::array::from_fn(picture);
    state.pass = PassId::NONE;
    state.own = [PassId::NONE; MAX_OWN];
    state.slots = [NO_SLOT; 4];
    state.targets = OwnTargets::default();
    if graph.surface_size().contains(&0) {
        return;
    }
    let format = names::format(names::FINISH).unwrap_or(TextureFormat::Rgba8Unorm);
    state.pass = graph
        .add_pass(keys::Pass::Tonemap.name())
        .sample(state.pictures[0])
        .create(names::FINISH, TextureDecl::surface(format))
        .colour(names::FINISH, ColorLoad::Clear(CLEAR), true)
        .id();
    // the rule (`scene::own_sets`): each own set the colour pass drew is tone-mapped into a finish of its own, in the
    // set's graph view (V1b): its scene colour and finish are that view's instances
    let targets = own_targets(frame, graph);
    state.targets = targets;
    for k in 1..=targets.count() {
        let view = OwnTargets::view(k);
        if !graph.created_in(names::SCENE_COLOUR, view) || targets.is_face(k) {
            continue;
        }
        let [width, height] = targets.shown(k);
        state.own[k - 1] = graph
            .add_pass(keys::Pass::Tonemap.name())
            .view(view)
            .sample(state.pictures[k])
            .create(
                names::FINISH,
                TextureDecl::new(format, Size::Fixed { width, height }),
            )
            .colour(names::FINISH, ColorLoad::Clear(OWN_CLEAR), true)
            .id();
    }
    if state.generation == 0 {
        return;
    }
    let views = frame.scene.views();
    // SAFETY: the dispatcher sets up after the `plan` that published the scene's tables; the view rows are the host's
    // and nothing writes them before the next `frame_begin`.
    let (kinds, curves) = unsafe { (views.column(View::kind), views.column(View::tone_curve)) };
    for (&kind, &value) in kinds.iter().zip(curves).take(shown_rows(frame)) {
        let curve = curve_of(value);
        if !SHOWN_KINDS.contains(&kind) || state.slots[curve] != NO_SLOT {
            continue;
        }
        if let Some(key) = key(state.generation, curve as u32) {
            state.slots[curve] = pipelines.request(key, NO_SLOT);
        }
    }
}

/// Before any pass's `setup` and before the pipeline manager is serviced (the dispatcher's call, after
/// `present::begin` has set the graph's surface size; class A2): brings the pass's device objects, the layout and the
/// uniform buffer, onto `device`'s epoch, and the buffer to a slot for each view [`reserve`] latched. They are first made in a frame with a surface size (one the pass declares
/// in), and from then on made again on each new device here, whether or not the frame draws: the manager asks again for
/// every key on a new device, and the current generation's key is described with the layout this pass holds then,
/// which must be this device's. Each layout made is a new generation, whose key [`setup`] asks for this same frame.
/// When the device refuses, the pass holds no layout and [`execute`] answers `Device`. Allocates nothing on the
/// core's heap.
pub fn begin<D: Device>(
    state: &mut TonemapState,
    graph: &GraphState,
    gpu: &mut GpuContext,
    device: &mut D,
) {
    let epoch = device.epoch();
    if state.epoch == epoch && !state.layout.is_null() {
        if state.values_views < state.views.max(1) {
            // the capacities grew: a buffer with a slot for each view, the one before given back to the pool
            if let Some(old) = state.values.take() {
                gpu.buffer_release(old);
            }
            let _ = hold_values(state, gpu, device);
        }
        return;
    }
    if state.epoch != epoch {
        // the ids before were the old device's: dead with it, nothing to destroy, never given to this one
        state.layout = BindGroupLayoutId::NULL;
        state.values = None;
        state.values_views = 0;
        state.slots = [NO_SLOT; 4];
    }
    if state.epoch == 0 && graph.surface_size().contains(&0) {
        return;
    }
    let _ = attach(state, gpu, device);
}

/// Makes the layout and holds the uniform buffer on `device`: a new generation.
fn attach<D: Device>(state: &mut TonemapState, gpu: &mut GpuContext, device: &mut D) -> Status {
    let epoch = device.epoch();
    let entries = [
        BindGroupLayoutEntry {
            binding: 0,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::Texture {
                sample: TextureSampleType::Float { filterable: false },
                dimension: TextureViewDimension::D2,
                multisampled: false,
            },
        },
        BindGroupLayoutEntry {
            binding: 1,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::UniformBuffer {
                dynamic_offset: true,
                min_size: VALUES_BYTES,
            },
        },
    ];
    let Ok(layout) = device.bind_group_layout_create(&BindGroupLayoutDesc {
        label: "tonemap/layout/finish",
        entries: &entries,
    }) else {
        return Status::Device;
    };
    if hold_values(state, gpu, device) != Status::Ok {
        device.bind_group_layout_destroy(layout);
        return Status::Device;
    }
    state.epoch = epoch;
    state.layout = layout;
    state.generation = if state.generation + 1 >= GENERATIONS {
        1
    } else {
        state.generation + 1
    };
    Status::Ok
}

/// Holds a uniform buffer from the pool with a [`VALUES_STRIDE`] slot for each view [`reserve`] latched (one at
/// least), or none when the device refuses.
fn hold_values<D: Device>(
    state: &mut TonemapState,
    gpu: &mut GpuContext,
    device: &mut D,
) -> Status {
    let views = state.views.max(1);
    match gpu.buffer(
        device,
        Label::new(keys::Pass::Tonemap.name(), "values", "finish"),
        VALUES_STRIDE * u64::from(views),
        buffer_usage::UNIFORM | buffer_usage::COPY_DST,
    ) {
        Ok(values) => {
            state.values = Some(values);
            state.values_views = views;
            Status::Ok
        }
        Err(_) => {
            state.values = None;
            state.values_views = 0;
            Status::Device
        }
    }
}

/// The graph passes [`setup`] declares at most on a frame with `sets` own target sets: the shared targets' and one
/// each own set (what the shadow passes leave of the graph's room, `passes::passes_after`).
pub(super) fn passes_wanted(sets: usize) -> usize {
    1 + sets
}

/// Tone-maps and encodes every shown view's colour into the finish: one render pass, cleared, with one full-screen
/// draw a view in its rectangle, with the view's curve's pipeline and the view's slot of the uniform (its exposure,
/// written here). A draw whose pipeline is not ready is skipped and counted. Allocates nothing on the core's heap.
pub fn execute<D: Device>(
    state: &mut TonemapState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    // the shared finish's pass first, then each own set's: the passes the graph kept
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
    // [`begin`] brought the layout and the uniform onto this device, or the device refused them
    if state.epoch != frame.device.epoch() || state.layout.is_null() {
        return Status::Device;
    }
    let Ok(encoder) = frame.device.encoder_begin(PASS_LABEL) else {
        return Status::Device;
    };
    let timing = super::timing_tag(frame.frame.settings.frame, pass_name::TONEMAP);
    let mut status = Status::Ok;
    for (set, pass) in passes.into_iter().enumerate() {
        // each set's device pass is timed under the pass's one name, which the host sums (V1b)
        let mut timed = Some(timing);
        status = draw_set(state, frame, encoder, set, pass, &mut timed);
        if status != Status::Ok {
            break;
        }
    }
    let sent = frame.device.submit(encoder);
    if status == Status::Ok && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// Tone-maps the views of set `set` into `pass`'s finish: 0, the shared finish, each shown view of no own set in its
/// rectangle; `k`, own set `k`'s finish (its graph view's), its view over the whole of it. The set's device pass
/// carries `timed` (taken).
fn draw_set<D: Device>(
    state: &mut TonemapState,
    frame: &mut CoreFrame<'_, D>,
    encoder: render_device::EncoderId,
    set: usize,
    pass: PassId,
    timed: &mut Option<u32>,
) -> Status {
    let Some(targets) = frame.graph.targets(pass) else {
        return Status::Ok;
    };
    // copied out of the graph's borrow: the attachment, the size and the scene colour's texture (the set's pass reads
    // its graph view's instance)
    let (size, scene) = (targets.size, targets.read(state.pictures[set]));
    // (a picture that is not put together over the frames yet, its pipelines still being made, has the size it was drawn
    // at)
    let scale = if state.pictures[set] == names::SCENE_COLOUR {
        let drawn = if set == 0 { frame.graph.internal_size() } else { state.targets.size(set) };
        [0, 1].map(|axis| drawn[axis] as f32 / size[axis].max(1) as f32)
    } else {
        [1.0; 2]
    };
    let Some(&attachment) = targets.colour.first() else {
        return Status::Ok;
    };
    let attachment = [attachment];
    let (Some(values), Some(scene)) = (state.values, scene) else {
        return Status::Device;
    };
    let group = frame.gpu.bind_group(
        frame.device,
        Label::new(keys::Pass::Tonemap.name(), "group", "finish"),
        state.layout,
        &[
            BindEntry {
                binding: 0,
                resource: BindingResource::TextureView(scene.view),
                generation: scene.generation,
            },
            BindEntry {
                binding: 1,
                resource: BindingResource::Buffer {
                    buffer: values.id,
                    offset: 0,
                    size: VALUES_BYTES,
                },
                generation: values.generation,
            },
        ],
    );
    let Ok(group) = group else {
        return Status::Device;
    };

    state.commands.clear();
    state.offsets.clear();
    let rows = shown_rows(frame.frame);
    let views = frame.frame.scene.views();
    // SAFETY: inside `execute_frame`, after the `plan` that published the scene's tables; the view rows are the host's
    // and nothing writes them before the next `frame_begin`.
    let (kinds, rects, curves, exposures, jitters) = unsafe {
        (
            views.column(View::kind),
            views.column(View::rect),
            views.column(View::tone_curve),
            views.column(View::exposure),
            views.column(View::jitter),
        )
    };
    // SAFETY: as above
    let together = state.pictures[set] != names::SCENE_COLOUR;
    let params = frame.frame.scene.view_params();
    let sharpenings = unsafe { params.column(ViewParams::sharpening) };
    let mut bound = PipelineId::NULL;
    for row in 0..rows.min(kinds.len()) {
        if !SHOWN_KINDS.contains(&kinds[row]) {
            continue;
        }
        // the row's set: its own, when the colour pass drew one for it, else the shared finish's
        let of = state.targets.of(row as u32);
        let of = if of != 0 && state.own[of - 1] == PassId::NONE {
            0
        } else {
            of
        };
        if of != set {
            continue;
        }
        // the view's rectangle in whole pixels, a viewport and a scissor (the ruling on where a view draws); an own
        // set's finish is the view's rectangle
        let placed = if set == 0 {
            view_pixels(rects[row], size)
        } else {
            Some([0, 0, size[0], size[1]])
        };
        let Some([x, y, width, height]) = placed else {
            continue;
        };
        // resolved once a draw, so each draw skipped is counted
        let pipeline = frame.pipelines.resolve(state.slots[curve_of(curves[row])]);
        // room for this view's commands, whichever view it is (the first binds the pipeline as any other may), and
        // its slot of the uniform
        if pipeline.is_null()
            || state.commands.capacity() - state.commands.len() < COMMANDS_A_VIEW
            || state.offsets.len() == state.offsets.capacity()
            || row as u32 >= state.values_views
        {
            continue;
        }
        let offset = VALUES_STRIDE * row as u64;
        // a view that is not put together over the frames (its picture is not moved) is not sharpened: nothing softened it
        let sharpness = if together && jitters[row] != [0.0; 2] { sharpness_of(sharpenings.get(row).copied().unwrap_or(0.0)) } else { 0.0 };
        if frame
            .device
            .buffer_write(values.id, offset, &tone_values(exposures[row], sharpness, scale, [x, y, width, height]))
            .is_err()
        {
            return Status::Device;
        }
        if pipeline != bound {
            state.commands.push(PassCommand::SetPipeline(pipeline));
            bound = pipeline;
        }
        state.commands.push(PassCommand::SetBindGroup {
            index: 0,
            group,
            offset_first: state.offsets.len() as u32,
            offset_count: 1,
        });
        state.offsets.push(offset as u32);
        state.commands.push(PassCommand::SetViewport {
            x: x as f32,
            y: y as f32,
            width: width as f32,
            height: height as f32,
            min_depth: 0.0,
            max_depth: 1.0,
        });
        state.commands.push(PassCommand::SetScissor {
            x,
            y,
            width,
            height,
        });
        state.commands.push(PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: 0,
            instance_count: 1,
        });
    }

    let desc = RenderPassDesc {
        label: PASS_LABEL,
        color: &attachment,
        depth: None,
        timestamp: timed.take(),
    };
    match super::render_pass(
        frame.device,
        &mut frame.drawn,
        encoder,
        &desc,
        &state.commands,
        &state.offsets,
    ) {
        Ok(()) => Status::Ok,
        Err(_) => Status::Device,
    }
}

/// The pass's pipelines: the keys of [`keys::Pass::Tonemap`]'s range whose generation the pass has made, one text a
/// curve. Any other key answers "no such pipeline" (`module_text` false), which fails it in the manager.
impl PipelineSource for TonemapState {
    fn module_key(&self, key: u32) -> u64 {
        // the local value; the generations of one curve resolve to one text, which the manager makes one module
        u64::from(keys::local(key))
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        let (generation, curve) = parts(key);
        let Some((before, after)) = SOURCE.split_once(CURVE_LINE) else {
            return false;
        };
        // a key of an older generation was described with a dead device's layout: it fails, never made again
        if generation == 0 || generation != self.generation || curve as usize >= CURVES.len() {
            return false;
        }
        text.push_str(before);
        text.push_str("const TONE_CURVE: u32 = ");
        text.push(char::from(b'0' + curve as u8));
        text.push_str("u;");
        text.push_str(after);
        true
    }

    fn label(&self, key: u32) -> Label<'_> {
        let curve = CURVES.get(parts(key).1 as usize).copied().unwrap_or("none");
        Label::new(keys::Pass::Tonemap.name(), curve, names::FINISH)
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        // only the current generation's key names the layout this pass holds (the current device's, by `begin`)
        if self.layout.is_null() || parts(key).0 != self.generation {
            return make(&keys::unmade(shader));
        }
        let layouts = [self.layout];
        let targets = [ColorTarget {
            format: names::format(names::FINISH).unwrap_or(TextureFormat::Rgba8Unorm),
            blend: None,
            write_mask: 0xf,
        }];
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry: "vs_fullscreen",
            fragment_entry: Some("fs_tonemap"),
            layouts: &layouts,
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &targets,
            samples: 1,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{curve_of, tone_values};

    fn exposure(value: f32) -> f32 {
        f32::from_le_bytes(tone_values(value, 0.0, [1.0; 2], [0, 0, 1, 1])[..4].try_into().unwrap())
    }

    #[test]
    fn a_views_curve_is_its_column_and_none_past_the_four() {
        assert_eq!([0u8, 1, 2, 3, 4, 255].map(curve_of), [0, 1, 2, 3, 0, 0]);
    }

    #[test]
    fn the_exposure_is_the_views_and_one_where_the_view_has_none() {
        assert_eq!(exposure(1.3), 1.3);
        assert_eq!(exposure(0.25), 0.25);
        // a host that has not filled it leaves 0: Babylon's exposure with no PostProcessing component, 1
        assert_eq!(exposure(0.0), 1.0);
        assert_eq!(exposure(-2.0), 1.0);
        assert_eq!(exposure(f32::NAN), 1.0);
        assert_eq!(exposure(f32::INFINITY), 1.0);
    }
}
