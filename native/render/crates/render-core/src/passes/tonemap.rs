//! The core frame's tone map and the finish's sRGB encode (task D11a′; design row D11a′ of
//! `docs/design/0827-render-core/core-frame.md` §5, from post chain A): reads `scene_colour`, writes `finish`
//! ([`crate::graph::names`]), as Babylon's finish pass does with post otherwise off: the exposure, the tone curve, the
//! exact sRGB encode, no dither. The maths and the Babylon lines it follows are in the shader,
//! `native/render/shaders/tonemap.wgsl`; its oracle test is `render-shader/tests/tonemap_oracle.rs`.
//!
//! **A frame.** [`setup`] declares the read of `scene_colour` and makes `finish` at the surface's size, cleared to
//! opaque black, and asks the pipeline manager for the pass's one key. [`execute`] draws, in one render pass, one
//! full-screen triangle a view that ends on a canvas (a camera, the scene view, a preview; not a render texture's or a
//! probe's view), in the view's rectangle (`View.rect`), in view-row order; outside every view the finish keeps the
//! clear. A draw whose pipeline is not ready is skipped and counted by the manager ([`Pipelines::resolve`]), never
//! waited for: the finish is then the clear. The pass is timed under `PASS_NAME_TONEMAP`.
//!
//! **What the frame carries and what it does not.** The exposure is `FrameSettings.exposure` (a value that is not
//! finite and above zero, as a writer that has not filled it leaves it, reads as 1: Babylon's exposure with no
//! PostProcessing component, `postEffects.ts:306`). Nothing carries the curve: it is Babylon's default for a camera
//! with a PostProcessing component, AgX (`components.ts:366`), until a view column names it (Babylon's curve and
//! exposure are a camera's, `postChain.ts:307`).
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

use render_abi::tables::pass_name;
use render_abi::{Capacities, FrameSettings, Status, View};
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, ColorLoad, ColorTarget, CullMode, Device, FrontFace, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension, Topology,
};

use super::CoreFrame;
use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer};
use crate::graph::{names, GraphState, PassId, TextureDecl};
use crate::pipeline::{keys, PipelineSource, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The shader (`native/render/shaders/tonemap.wgsl`), as the file has it.
const SOURCE: &str = include_str!("../../../../shaders/tonemap.wgsl");
/// The line of [`SOURCE`] the module's text replaces with the key's curve.
const CURVE_LINE: &str = "const TONE_CURVE: u32 = 0u;";

/// Babylon's tone curves by `TONE_MAPPING_CODE` (`finishShader.ts:48`), as the labels name them.
const CURVES: [&str; 4] = ["none", "aces", "agx", "neutral"];
/// The curve the frame draws with: AgX, the PostProcessing component's default (`components.ts:366`). No field of the
/// frame carries a curve yet.
const CURVE: u32 = 2;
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
const VALUES_BYTES: u64 = 16;
/// Commands besides two a view: the pipeline and the bind group.
const FIXED_COMMANDS: usize = 2;

/// The pass's state across frames.
#[derive(Debug)]
pub struct TonemapState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
    /// This frame's pipeline slot, [`NO_SLOT`] before the pass has a layout on the device.
    slot: u32,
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
}

impl Default for TonemapState {
    fn default() -> Self {
        TonemapState {
            pass: PassId::NONE,
            slot: NO_SLOT,
            epoch: 0,
            generation: 0,
            layout: BindGroupLayoutId::NULL,
            values: None,
            commands: Vec::new(),
        }
    }
}

/// The pass's pipeline key of `generation` and `curve`.
fn key(generation: u32, curve: u32) -> Option<u32> {
    keys::key(keys::Pass::Tonemap, generation << CURVE_BITS | curve)
}

/// A key's generation and curve.
fn parts(key: u32) -> (u32, u32) {
    let local = keys::local(key);
    (local >> CURVE_BITS, local & ((1 << CURVE_BITS) - 1))
}

/// The uniform's values this frame (`ToneValues`): the exposure, `settings.exposure` when it is finite and above
/// zero, else 1.
fn tone_values(settings: &FrameSettings) -> [u8; VALUES_BYTES as usize] {
    let exposure = if settings.exposure.is_finite() && settings.exposure > 0.0 {
        settings.exposure
    } else {
        1.0
    };
    let mut bytes = [0; VALUES_BYTES as usize];
    bytes[..4].copy_from_slice(&exposure.to_le_bytes());
    bytes
}

/// The pixels of a view's rectangle (`View.rect`: x, y, width, height as fractions from the bottom left) on a target of
/// `size`, as a viewport from the top left (x, y, width, height), kept inside the target; `None` when it covers no
/// pixel.
fn viewport(rect: [f32; 4], size: [u32; 2]) -> Option<[f32; 4]> {
    let [x, y, w, h] = rect;
    let (width, height) = (size[0] as f32, size[1] as f32);
    let x0 = (x * width).clamp(0.0, width);
    let x1 = ((x + w) * width).clamp(0.0, width);
    let y0 = ((1.0 - y - h) * height).clamp(0.0, height);
    let y1 = ((1.0 - y) * height).clamp(0.0, height);
    // `>` is false for NaN: a rectangle that is not finite covers nothing
    if x1 - x0 > 0.0 && y1 - y0 > 0.0 {
        Some([x0, y0, x1 - x0, y1 - y0])
    } else {
        None
    }
}

/// Grows the render pass's commands to two a view of `capacities`. The only place the pass allocates.
pub fn reserve(state: &mut TonemapState, capacities: &Capacities) -> Status {
    let want = FIXED_COMMANDS + 2 * capacities.views as usize;
    match state
        .commands
        .try_reserve_exact(want.saturating_sub(state.commands.len()))
    {
        Ok(()) => Status::Ok,
        Err(_) => Status::MemoryRefused,
    }
}

/// Declares what the pass reads (`scene_colour`) and writes (`finish`, made at the surface's size and cleared) this
/// frame, and asks `pipelines` for the key of the layout [`begin`] made or kept ([`Pipelines::request`]), before the manager is
/// serviced, so the device is asked for it this frame. Allocates nothing. A frame with no surface size declares and
/// asks nothing.
pub fn setup(
    state: &mut TonemapState,
    graph: &mut GraphState,
    _frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    state.slot = NO_SLOT;
    if graph.surface_size().contains(&0) {
        return;
    }
    let format = names::format(names::FINISH).unwrap_or(TextureFormat::Rgba8Unorm);
    state.pass = graph
        .add_pass(keys::Pass::Tonemap.name())
        .sample(names::SCENE_COLOUR)
        .create(names::FINISH, TextureDecl::surface(format))
        .colour(names::FINISH, ColorLoad::Clear(CLEAR), true)
        .id();
    if state.generation != 0 {
        if let Some(key) = key(state.generation, CURVE) {
            state.slot = pipelines.request(key, NO_SLOT);
        }
    }
}

/// Before any pass's `setup` and before the pipeline manager is serviced (the dispatcher's call, after
/// `present::begin` has set the graph's surface size; class A2): brings the pass's device objects, the layout and the
/// uniform buffer, onto `device`'s epoch. They are first made in a frame with a surface size (one the pass declares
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
        return;
    }
    if state.epoch != epoch {
        // the ids before were the old device's: dead with it, nothing to destroy, never given to this one
        state.layout = BindGroupLayoutId::NULL;
        state.values = None;
        state.slot = NO_SLOT;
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
                dynamic_offset: false,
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
    let Ok(values) = gpu.buffer(
        device,
        Label::new(keys::Pass::Tonemap.name(), "values", "finish"),
        VALUES_BYTES,
        buffer_usage::UNIFORM | buffer_usage::COPY_DST,
    ) else {
        device.bind_group_layout_destroy(layout);
        return Status::Device;
    };
    state.epoch = epoch;
    state.layout = layout;
    state.values = Some(values);
    state.generation = if state.generation + 1 >= GENERATIONS {
        1
    } else {
        state.generation + 1
    };
    Status::Ok
}

/// Tone-maps and encodes every shown view's colour into the finish: one render pass, cleared, with one full-screen
/// draw a view in its rectangle. A draw whose pipeline is not ready is skipped and counted. Allocates nothing on the
/// core's heap.
pub fn execute<D: Device>(state: &mut TonemapState, frame: &mut CoreFrame<'_, D>) -> Status {
    let Some(targets) = frame.graph.targets(state.pass) else {
        return Status::Ok;
    };
    // copied out of the graph's borrow: the attachment, the size and the scene colour's texture
    let (size, scene) = (targets.size, targets.read(names::SCENE_COLOUR));
    let Some(&attachment) = targets.colour.first() else {
        return Status::Ok;
    };
    let attachment = [attachment];
    // [`begin`] brought the layout and the uniform onto this device, or the device refused them
    if state.epoch != frame.device.epoch() || state.layout.is_null() {
        return Status::Device;
    }
    let (Some(values), Some(scene)) = (state.values, scene) else {
        return Status::Device;
    };
    if frame
        .device
        .buffer_write(values.id, 0, &tone_values(&frame.frame.settings))
        .is_err()
    {
        return Status::Device;
    }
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
    let views = frame.frame.scene.views();
    let rows =
        u32::from(frame.frame.settings.view_count).min(frame.frame.scene.rows(VIEWS)) as usize;
    // SAFETY: inside `execute_frame`, after the `plan` that published the scene's tables; the view rows are the host's
    // and nothing writes them before the next `frame_begin`.
    let (kinds, rects) = unsafe { (views.column(View::kind), views.column(View::rect)) };
    for (&kind, &rect) in kinds.iter().zip(rects).take(rows) {
        if !SHOWN_KINDS.contains(&kind) {
            continue;
        }
        let Some([x, y, width, height]) = viewport(rect, size) else {
            continue;
        };
        // resolved once a draw, so each draw skipped is counted
        let pipeline = frame.pipelines.resolve(state.slot);
        if pipeline.is_null()
            || state.commands.capacity() - state.commands.len() < FIXED_COMMANDS + 2
        {
            continue;
        }
        if state.commands.is_empty() {
            state.commands.push(PassCommand::SetPipeline(pipeline));
            state.commands.push(PassCommand::SetBindGroup {
                index: 0,
                group,
                offset_first: 0,
                offset_count: 0,
            });
        }
        state.commands.push(PassCommand::SetViewport {
            x,
            y,
            width,
            height,
            min_depth: 0.0,
            max_depth: 1.0,
        });
        state.commands.push(PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: 0,
            instance_count: 1,
        });
    }

    let Ok(encoder) = frame.device.encoder_begin(PASS_LABEL) else {
        return Status::Device;
    };
    let desc = RenderPassDesc {
        label: PASS_LABEL,
        color: &attachment,
        depth: None,
        timestamp: Some(super::timing_tag(
            frame.frame.settings.frame,
            pass_name::TONEMAP,
        )),
    };
    let drawn = frame
        .device
        .render_pass(encoder, &desc, &state.commands, &[]);
    let sent = frame.device.submit(encoder);
    if drawn.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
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
    use super::{tone_values, viewport};
    use crate::FrameSettings;

    fn exposure(value: f32) -> f32 {
        let settings = FrameSettings {
            exposure: value,
            ..FrameSettings::default()
        };
        f32::from_le_bytes(tone_values(&settings)[..4].try_into().unwrap())
    }

    #[test]
    fn the_exposure_is_the_frames_and_one_where_the_frame_has_none() {
        assert_eq!(exposure(1.3), 1.3);
        assert_eq!(exposure(0.25), 0.25);
        // a writer that has not filled it leaves 0: Babylon's exposure with no PostProcessing component, 1
        assert_eq!(exposure(0.0), 1.0);
        assert_eq!(exposure(-2.0), 1.0);
        assert_eq!(exposure(f32::NAN), 1.0);
        assert_eq!(exposure(f32::INFINITY), 1.0);
    }

    #[test]
    fn a_views_rectangle_from_the_bottom_left_is_a_viewport_from_the_top_left_inside_the_target() {
        assert_eq!(
            viewport([0.0, 0.0, 1.0, 1.0], [640, 360]),
            Some([0.0, 0.0, 640.0, 360.0])
        );
        // the left half, bottom quarter
        assert_eq!(
            viewport([0.0, 0.0, 0.5, 0.25], [640, 360]),
            Some([0.0, 270.0, 320.0, 90.0])
        );
        // the right half, top half
        assert_eq!(
            viewport([0.5, 0.5, 0.5, 0.5], [640, 360]),
            Some([320.0, 0.0, 320.0, 180.0])
        );
        // past the edge: kept inside
        assert_eq!(
            viewport([0.75, -0.5, 0.5, 1.0], [400, 200]),
            Some([300.0, 100.0, 100.0, 100.0])
        );
        assert_eq!(viewport([0.0, 0.0, 0.0, 1.0], [640, 360]), None);
        assert_eq!(viewport([f32::NAN, 0.0, 1.0, 1.0], [640, 360]), None);
    }
}
