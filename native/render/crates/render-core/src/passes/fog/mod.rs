//! The fog over the opaque surfaces and the sky (CM4, task D12b; ruling R165): one pass a target set after everything
//! that lights what it covers, the reflections among it, and before the tone map. It lays the World's distance fog, its
//! height fog, its fog volumes and the view's froxels over `scene_colour`, from the depth. The shader is
//! `shaders/fog/over.wgsl`, whose fog is the lighting's own (`shaders/lighting/{fog,volumes}.wgsl`): a blended surface,
//! which the pass does not reach, calls the same functions for itself.
//!
//! **A view that has none of them has no draw, and a frame of such views no pass.** What each view's fog is stands in its
//! row of the lighting (`lighting/fog.rs`), which the pass binds as group 3; of its own it has a view's block and the
//! depth.
//!
//! **The place of the background.** Where the depth holds nothing there is the sky, or the view's own background, which
//! the fog covers as far as `Fog.skyboxFog` says; or nothing (an editor's view over a backdrop, a probe's face without a
//! sky), which stays as it is.
//!
//! **A mirror's picture** (`passes/planar`) is fogged before it is taken, from the mirror on: what lies between the camera
//! and the mirror is the fog of the picture the mirror is seen in, which is laid over it there (as Unreal leaves it out of
//! a planar reflection). Its lens has the mirror for its near plane, so its depth is not a plain one: `View.bend`.
//!
//! **The key** (`keys::Pass::Fog`'s range): `local = generation`.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{fog_flags, pass_name};
use render_abi::{Capacities, FogVolume, FrameSettings, Status, View};
use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingType, Blend,
    BlendFactor, ColorLoad, ColorTarget, CullMode, Device, DeviceError, DeviceResult, FrontFace, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureSampleType, TextureViewDimension, Topology,
};
use render_shader::fog::{compose, Module, OVER_BYTES, OVER_FRAGMENT, OVER_VERTEX};

use super::kinds::screen_pass::{
    bind_block, bind_texture, block, block_entry, blocks_bytes, draw_view, view_of, Lens, BLOCK_WORDS, VIEW_COMMANDS,
};
use super::kinds::Run;
use super::lighting::{self, LightingState};
use super::scene::{bytes_of, fill, room, OwnTargets, ViewDraws, MAX_OWN, UNIFORM_STRIDE};
use super::{render_pass, timing_tag, CoreFrame};
use crate::gpu::Label;
use crate::graph::{names, BufferDecl, GraphState, PassId, PassKind};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{Pipelines, NO_SLOT};
use crate::FrameContext;

/// The graph's name of the views' blocks, the pass that sends them, and the fog's own.
const VIEWS: &str = "fog.over.views";
const UPLOAD_PASS: &str = "fogOverViews";
const PASS_NAME: &str = "fogOver";
/// The device pass's label.
const LABEL: &str = "fogOver/draw/scene";
const WORDS: usize = OVER_BYTES / 4;
const _: () = assert!(WORDS <= BLOCK_WORDS);
const GENERATIONS: u32 = 1 << keys::LOCAL_BITS;

/// `light + colour * through`, the picture's own alpha as it was.
const OVER: Blend = Blend {
    color_src: BlendFactor::One,
    color_dst: BlendFactor::SrcAlpha,
    alpha_src: BlendFactor::Zero,
    alpha_dst: BlendFactor::One,
};

/// A view that is fogged.
#[derive(Clone, Copy, Debug)]
struct Fogged {
    /// Its place in the scene pass's plan: its row of the lighting.
    at: usize,
    set: usize,
    /// Where it draws in its set's targets, in pixels.
    rect: [u32; 4],
}

/// The pass's state across frames.
#[derive(Debug)]
pub(super) struct FogState {
    /// The epoch of the device the layout is of, 0 before the first, and how many were made (the key).
    epoch: u32,
    generation: u32,
    /// Group 0; and groups 1 and 2, which stand empty between it and the lighting's: bound all the same, for not every
    /// implementation of WebGPU lets an empty group be left out.
    layouts: Option<[BindGroupLayoutId; 2]>,
    slot: u32,
    upload: PassId,
    /// Each target set's pass this frame.
    sets: [PassId; 1 + MAX_OWN],
    views: Vec<Fogged>,
    blocks: Vec<u32>,
    commands: Vec<PassCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for FogState {
    fn default() -> Self {
        FogState {
            epoch: 0,
            generation: 0,
            layouts: None,
            slot: NO_SLOT,
            upload: PassId::NONE,
            sets: [PassId::NONE; 1 + MAX_OWN],
            views: Vec::new(),
            blocks: Vec::new(),
            commands: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

/// Whether the World's `Fog` is any that is seen: at a distance, by height, over the sky, in froxels.
pub(super) fn of_the_world(settings: &FrameSettings) -> bool {
    let sky = settings.fog_flags & fog_flags::AFFECTS_SKYBOX != 0 && settings.fog_distance[3] > 0.0;
    settings.fog_mode != 0 || settings.fog_flags & (fog_flags::HEIGHT | fog_flags::VOLUMETRIC) != 0 || sky
}

/// The graph passes [`setup`] declares at most in a frame with `sets` own target sets.
pub(super) fn passes_wanted(frame: &FrameContext, sets: usize) -> usize {
    if of_the_world(&frame.settings) || frame.scene.rows(FogVolume::DESC.id) != 0 {
        2 + sets
    } else {
        0
    }
}

/// Grows the lists to `capacities`. The only place the module allocates.
pub(super) fn reserve(state: &mut FogState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1) as usize;
    let offsets = views * lighting::ROW_OFFSETS as usize;
    let first = state.offsets.len();
    if !(room(&mut state.views, views)
        && room(&mut state.blocks, views * BLOCK_WORDS)
        // the pipeline and the empty groups, then for a view its lights' group and its draw
        && room(&mut state.commands, 3 + views * (1 + VIEW_COMMANDS))
        && fill(&mut state.offsets, offsets, 0))
    {
        return Status::MemoryRefused;
    }
    for (at, offset) in state.offsets.iter_mut().enumerate().skip(first) {
        *offset = at as u32 * UNIFORM_STRIDE;
    }
    Status::Ok
}

/// Settles which views (`views`, in the scene pass's order, drawing where `targets` says) have fog, declares the pass
/// that sends their blocks and asks for the pipeline; the passes that draw are [`declare`]'s. `sky`: what the World's fog is multiplied by over what the sky's passes draw
/// behind the World (`super::sky::SkyState::fog_scale`), 0 where they draw nothing.
/// After the lights' rows are written and the sky's setup, and before the colour pass's. Allocates nothing.
pub(super) fn setup(
    state: &mut FogState,
    views: &[ViewDraws],
    targets: &OwnTargets,
    sky: f32,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.upload = PassId::NONE;
    state.sets = [PassId::NONE; 1 + MAX_OWN];
    state.slot = NO_SLOT;
    state.views.clear();
    state.blocks.clear();
    let world = of_the_world(&frame.settings);
    let table = frame.scene.views();
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
    let (clears, backdrops) = unsafe { (table.column(View::clear), table.column(View::backdrop)) };
    for (at, view) in views.iter().enumerate() {
        let (set, row) = (targets.of(view.view), view.view as usize);
        // SAFETY: as above.
        let has = world || !unsafe { frame.lights.view_fog_volumes(view.view) }.is_empty();
        // (what is nearer than the sky is told by the depth, and a set with a depth has its light too)
        if !has || !graph.created_in(names::DEPTH, view_of(set)) || state.views.len() == state.views.capacity() {
            continue;
        }
        let rect = match set {
            0 => view.rect,
            own => {
                let [width, height] = targets.size(own);
                [0, 0, width, height]
            }
        };
        let filled = clears[row][3] >= 0.5 && backdrops[row][3] < 0.5;
        let behind = if super::sky::has_behind(targets, set, clears[row]) { sky } else { 0.0 };
        let covers = [f32::from(u8::from(filled || behind > 0.0)), if behind > 0.0 { behind } else { 1.0 }];
        block(&mut state.blocks, &words(&Lens::of(frame, row), rect, covers, targets.is_mirror(set)));
        state.views.push(Fogged { at, set, rect });
    }
    if state.views.is_empty() {
        return;
    }
    let mut upload = graph.add_pass(UPLOAD_PASS);
    let blocks = BufferDecl::new(blocks_bytes(state.views.len())).usage(buffer_usage::UNIFORM);
    // (of a kind before the colour passes, which are declared after it and of none: `graph`, "Kinds, phases and order")
    upload.kind(PassKind::Volumetric).create_buffer(VIEWS, blocks).upload(VIEWS);
    state.upload = upload.id();
    if state.layouts.is_some() && state.epoch == frame.device_epoch {
        if let Some(key) = keys::key(Pass::Fog, state.generation) {
            state.slot = pipelines.request_on(key, NO_SLOT, state.epoch);
        }
    }
}

/// Declares the pass of each target set with a view that has fog, over all that lights it: the `mirrors`' before their
/// pictures are taken (`passes/planar`), the others' before the tone map. Allocates nothing.
pub(super) fn declare(state: &mut FogState, targets: &OwnTargets, graph: &mut GraphState, mirrors: bool) {
    let kind = if mirrors { PassKind::Render } else { PassKind::VolumetricApply };
    for set in (0..=MAX_OWN).filter(|&set| targets.is_mirror(set) == mirrors) {
        if !state.views.iter().any(|view| view.set == set) {
            continue;
        }
        let view = view_of(set);
        let made = lighting::made(graph, view, lighting::Pages::Unmasked);
        let mut pass = graph.add_pass(PASS_NAME);
        pass.view(view).kind(kind);
        pass.uniform(VIEWS).sample(names::DEPTH);
        lighting::declare(&mut pass, made);
        pass.colour(names::SCENE_COLOUR, ColorLoad::Load, true);
        state.sets[set] = pass.id();
    }
}

/// A view's block (`View` of `shaders/fog/over.wgsl`): how `lens` sees `rect`, whether the fog `covers` what is
/// behind everything, and what its light is multiplied by there; `mirror`: whether it is what a mirror shows.
fn words(lens: &Lens, rect: [u32; 4], covers: [f32; 2], mirror: bool) -> [u32; WORDS] {
    let one = |yes: bool| f32::from(u8::from(yes));
    let world = lens.world();
    let p = &lens.projection;
    let mut out = [0; WORDS];
    let parts: [&[f32]; 6] = [
        &lens.view,
        &world,
        &[world[12], world[13], world[14], one(lens.is_orthographic())],
        &lens.place(rect),
        &[p[10], p[14], covers[0], covers[1]],
        &[p[2], p[6], one(mirror), 0.0],
    ];
    for (out, value) in out.iter_mut().zip(parts.into_iter().flatten()) {
        *out = value.to_bits();
    }
    out
}

/// Draws the passes of `run` that are the fog's.
pub(super) fn execute<D: Device>(
    state: &mut FogState,
    lights: &mut LightingState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    let sets = state.sets;
    if !run.has(state.upload) && !sets.iter().any(|&pass| run.has(pass)) {
        return Status::Ok;
    }
    if lighting::attach(lights, frame) != Status::Ok || draw(state, lights, sets, run, frame).is_err() {
        return Status::Device;
    }
    Status::Ok
}

fn draw<D: Device>(
    state: &mut FogState,
    lights: &mut LightingState,
    sets: [PassId; 1 + MAX_OWN],
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> DeviceResult<()> {
    if state.layouts.is_none() || state.epoch != frame.device.epoch() {
        attach(state, frame.device)?;
    }
    if run.has(state.upload) {
        let blocks = frame.graph.targets(state.upload).and_then(|targets| targets.buffer(VIEWS));
        if let Some(blocks) = blocks {
            frame.device.buffer_write(blocks.id, 0, bytes_of(&state.blocks))?;
        }
    }
    if !sets.iter().any(|&pass| run.has(pass)) {
        return Ok(());
    }
    let encoder = frame.device.encoder_begin(LABEL)?;
    let mut drawn = Ok(());
    for (set, pass) in sets.into_iter().enumerate().filter(|&(_, pass)| run.has(pass)) {
        drawn = drawn.and_then(|()| draw_set(state, lights, frame, encoder, set, pass));
    }
    // submitted whatever happened: an encoder begun is ended
    let sent = frame.device.submit(encoder);
    drawn.and(sent)
}

/// Makes the layout on `device`, a new generation.
fn attach<D: Device>(state: &mut FogState, device: &mut D) -> DeviceResult<()> {
    state.layouts = None;
    let over = device.bind_group_layout_create(&BindGroupLayoutDesc {
        label: "fogOver/layout/scene",
        entries: &[
            block_entry(shader_stage::FRAGMENT, WORDS),
            BindGroupLayoutEntry {
                binding: 1,
                visibility: shader_stage::FRAGMENT,
                ty: BindingType::Texture {
                    sample: TextureSampleType::Depth,
                    dimension: TextureViewDimension::D2,
                    multisampled: false,
                },
            },
        ],
    })?;
    let empty = device.bind_group_layout_create(&BindGroupLayoutDesc { label: "fogOver/layout/empty", entries: &[] })?;
    state.layouts = Some([over, empty]);
    state.epoch = device.epoch();
    state.generation = if state.generation + 1 >= GENERATIONS { 1 } else { state.generation + 1 };
    Ok(())
}

/// The fog of set `set`'s views, over its scene colour. While its pipeline is made a frame has no fog.
fn draw_set<D: Device>(
    state: &mut FogState,
    lights: &mut LightingState,
    frame: &mut CoreFrame<'_, D>,
    encoder: render_device::EncoderId,
    set: usize,
    pass: PassId,
) -> DeviceResult<()> {
    let pipeline = frame.pipelines.resolve(state.slot);
    let (false, Some([over, empty])) = (pipeline.is_null(), state.layouts) else {
        return Ok(());
    };
    let lighting = lighting::group(lights, frame, pass).ok_or(DeviceError::BadDescriptor)?;
    let Some(targets) = frame.graph.targets(pass) else {
        return Ok(());
    };
    let (Some(blocks), Some(depth), Some(&colour)) =
        (targets.buffer(VIEWS), targets.read(names::DEPTH), targets.colour.first())
    else {
        return Ok(());
    };
    let name = |view| Label::new(Pass::Fog.name(), "group", view);
    let entries = [bind_block(blocks, WORDS), bind_texture(1, depth)];
    let group = frame.gpu.bind_group(frame.device, name("scene"), over, &entries)?;
    let nothing = frame.gpu.bind_group(frame.device, name("empty"), empty, &[])?;
    let commands = &mut state.commands;
    commands.clear();
    commands.push(PassCommand::SetPipeline(pipeline));
    commands.extend([1, 2].map(|index| PassCommand::SetBindGroup {
        index,
        group: nothing,
        offset_first: 0,
        offset_count: 0,
    }));
    for (at, view) in state.views.iter().enumerate().filter(|(_, view)| view.set == set) {
        commands.push(PassCommand::SetBindGroup {
            index: 3,
            group: lighting,
            offset_first: lighting::offset_index(view.at),
            offset_count: 1,
        });
        draw_view(commands, group, at, view.rect);
    }
    let desc = RenderPassDesc {
        label: LABEL,
        color: &[colour],
        depth: None,
        timestamp: Some(timing_tag(frame.frame.settings.frame, pass_name::FOG)),
    };
    render_pass(frame.device, &mut frame.drawn, encoder, &desc, &state.commands, &state.offsets)
}

impl FogState {
    /// Whether a key is of the layout held now.
    fn is_current(&self, key: u32) -> bool {
        self.generation != 0 && keys::local(key) == self.generation
    }

    pub(super) fn module_text(&self, key: u32, text: &mut String) -> bool {
        match compose(Module::Over) {
            Ok(composed) if self.is_current(key) => {
                text.push_str(composed.text());
                true
            }
            _ => false,
        }
    }

    pub(super) fn label(&self) -> Label<'_> {
        Label::new(Pass::Fog.name(), "pipeline", "scene")
    }

    /// The pipeline, `lighting` the layout of group 3.
    pub(super) fn describe<R>(
        &self,
        shader: ShaderId,
        lighting: BindGroupLayoutId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let [over, empty] = self.layouts.unwrap_or_default();
        make(&RenderPipelineDesc {
            label: "ignored",
            shader,
            vertex_entry: OVER_VERTEX,
            fragment_entry: Some(OVER_FRAGMENT),
            layouts: &[over, empty, empty, lighting],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &[ColorTarget {
                format: names::format(names::SCENE_COLOUR).unwrap_or(TextureFormat::Rgba16Float),
                blend: Some(OVER),
                write_mask: 0xF,
            }],
            samples: 1,
        })
    }
}
