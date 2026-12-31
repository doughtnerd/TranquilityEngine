//! What stands behind the World (CM4, task D12b; ADR 0112, 0689, 0727): the procedural sky with its clouds, or the
//! environment's image. The shaders are `shaders/sky/`.
//!
//! # Outside the graph: [`prepare`]
//!
//! In an encoder of its own before the frame's, and only what is due, so a steady frame records nothing:
//!
//! | What | When |
//! |---|---|
//! | the air's tables: what it lets through, every order of its scattering (Hillaire 2020) | the air or the ground's colour changes |
//! | the sky around a viewer | that, and the sun's height |
//! | the clouds' two noises, a few slabs a frame | once, for the first sky with a shell of cloud |
//! | the cube the sky lights the World by ([`bake`]) | the host asks (`SkyValues.bake_version`) |
//! | the clouds' shadow on the ground about the camera | every [`SHADE_FRAMES`] frames, and when the camera leaves its middle |
//!
//! # In the graph: [`setup`]
//!
//! | Pass | What it writes |
//! |---|---|
//! | `skyViews` (one a frame) | the views' blocks |
//! | `cloudMarch` | a view's clouds at half its size: their light, what they let through, how far they are |
//! | `cloudResolve` | that blended into the frame before's, where the cloud was |
//! | `sky` | the sky, or the environment's image, over what the colour pass left clear |
//!
//! They run after the colour pass and before whatever reflects or fogs the picture ([`declare`]; a mirror's own before its
//! picture is taken, with the disc and the stars, as an eye sees it). A view that clears to a background of
//! its own has the sky in its place; a view drawn over another's (`View.clear` w 0) has none; a probe's face has it, with
//! no disc and no star, for a probe lights the World and the sun is a light of its own. A cloud is behind every surface:
//! the World's own parts are nearer than the lowest of them (Unreal composites by the depth, which a mountain through a
//! cloud needs).
//!
//! **The clouds' shadow is the sun's.** The host gives the World the sky's sun undimmed; [`SkyState::cloud_shadow`] goes
//! to the lighting's row, whose `sun_light` dims it for each surface, each froxel and the analytic fog.
//!
//! **The keys** (`keys::Pass::Sky`'s range and `keys::Pass::Clouds`'): `local = generation << 1 | which`.

mod bake;
mod kernels;
mod look;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{environment_flags, pass_name, sky_flags};
use render_abi::{Capacities, CloudValues, FrameSettings, SkyValues, Status, View};
use render_device::{
    buffer_usage, shader_stage, texture_usage, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, ColorTarget, CompareFunction, ComputeCommand, ComputePassDesc,
    ComputePipelineDesc, CullMode, DepthState, Device, DeviceError, DeviceResult, EncoderId, FrontFace, PassCommand,
    RenderPassDesc, RenderPipelineDesc, SamplerBinding, ShaderId, TextureDimension, TextureFormat, TextureSampleType,
    TextureViewDimension, TextureViewId, Topology,
};
use render_shader::lighting::table;
use render_shader::sky::{compose, entry, Module, AROUND_SIZE, SCATTERING_SIZE, TRANSMITTANCE_SIZE, VIEW_BYTES};

use super::environment::Baked as SkyLight;
use super::kinds::screen_pass::{
    bind_block, bind_texture, block, block_entry, blocks_bytes, draw_view, view_of, Kept, Lens, BLOCK_WORDS,
    VIEW_COMMANDS,
};
use super::kinds::Run;
use super::lighting::{self, CloudShadow, LightingState};
use super::scene::{bytes_of, fill, room, OwnTargets, ViewDraws, MAX_OWN, UNIFORM_STRIDE};
use super::{compute_pass, render_pass, timing_tag, CoreFrame};
use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer, PooledTexture, TextureSpec, ViewSpec};
use crate::graph::{names, BufferDecl, GraphState, PassId, PassKind, PassWork, TextureDecl};
use crate::lights::fog_values;
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, Pipelines, NO_SLOT};
use crate::FrameContext;
use bake::{Ask, Bake};
use kernels::{buffer, texture, Kernel, Kernels, FORMAT, NOISE_FORMAT, PLACES, PLACE_STRIDE, SHADE_BYTES};
use look::{Frame, Look, SkyFog};

/// Texels a side of the clouds' shape noise and of their detail's (`cloudFrame.ts`' `CLOUD_NOISE`).
const SHAPE: u32 = 128;
const DETAIL: u32 = 32;
/// The slices of the shape noise a kernel makes at once, and how many times it does in a frame.
const SLAB: u32 = 8;
const SLABS: u32 = SHAPE / SLAB;
const SLABS_A_FRAME: u32 = 2;
/// The `place` blocks: the slabs' first slices, then the cube's faces.
const FACE_PLACES: u32 = SLABS;
const _: () = assert!(FACE_PLACES + 6 == PLACES);

/// The side of the clouds' shadow map in metres, how many frames it stays, and the metres of a shell on the sun's ray that
/// count (`cloudFrame.ts`; Unreal's `ShadowTracingDistance`).
const SHADE_EXTENT: f64 = 16_000.0;
const SHADE_FRAMES: u32 = 8;
const SHADE_REACH: f32 = 15_000.0;
/// How far the camera goes from the map's middle before it is made about it again.
const SHADE_AWAY: f64 = SHADE_EXTENT / 16.0;
/// The least sine of the sun's height the shadow is worked out for: under it the ray goes on for hundreds of kilometres.
const SHADE_UP: f32 = 0.02;

/// The textures of the GPU context's pool outside the graph at most: the four tables, the two noises and their stand-in,
/// a bake's source and its filtered cube, the one that is shown, and one of each on its way out.
pub(super) const POOL_TEXTURES: usize = 14;
/// The textures of a target set: the clouds as marched and how far they are, and what is kept of them, twice.
pub(super) const SET_TEXTURES: usize = 4;

/// The graph's names of what the passes make.
const VIEWS: &str = "sky.views";
const MARCHED: &str = "sky.cloudsMarched";
const FAR: &str = "sky.cloudsFar";
const KEPT: &str = "sky.clouds";
const UPLOAD_PASS: &str = "skyViews";
const PASSES: [&str; 3] = ["cloudMarch", "cloudResolve", "sky"];
const MARCH: usize = 0;
const RESOLVE: usize = 1;
const DRAW: usize = 2;
const LABELS: [&str; 3] = ["clouds/compute/march", "clouds/compute/resolve", "sky/draw/scene"];
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - 1);
const VIEW_WORDS: usize = VIEW_BYTES / 4;
const _: () = assert!(VIEW_WORDS <= BLOCK_WORDS);
/// The place of `View.marched` in its words.
const MARCHED_WORDS: usize = 60;
/// The cosine of the turn in one frame that is a cut.
const CUT: f32 = 0.906;

/// A texture of the material table's, or what stands for it.
#[derive(Clone, Copy, Debug, Default)]
struct Image {
    view: TextureViewId,
    generation: u32,
}

impl Image {
    fn entry(self, binding: u32) -> BindEntry {
        BindEntry { binding, resource: BindingResource::TextureView(self.view), generation: self.generation }
    }
}

/// What the sky's shaders sample besides the tables.
#[derive(Clone, Copy, Debug)]
struct Images {
    shape: PooledTexture,
    detail: PooledTexture,
    moon: Image,
    milky_way: Image,
}

/// What a sky is drawn with on a device.
#[derive(Clone, Copy, Debug)]
struct Made {
    /// The frame's look, a bake's, the kernels' `place` blocks, the shadow map's block and the skybox's.
    look: PooledBuffer,
    bake_look: PooledBuffer,
    places: PooledBuffer,
    shade: PooledBuffer,
    transmittance: PooledTexture,
    scattering: PooledTexture,
    around: PooledTexture,
    bake_around: PooledTexture,
    /// What stands for a noise that is not made.
    still: PooledTexture,
}

/// The clouds' noises: how many slabs of the larger are made; the smaller is made with the last.
#[derive(Clone, Copy, Debug)]
struct Noises {
    shape: PooledTexture,
    detail: PooledTexture,
    slabs: u32,
}

#[derive(Clone, Copy, Debug)]
struct Shade {
    /// Its middle, metres of the World, and the frame it was made in.
    middle: [f64; 2],
    frame: u32,
}

/// A view that has a sky.
#[derive(Clone, Copy, Debug)]
struct Seen {
    /// Its place in the scene pass's plan: its row of the lighting.
    at: usize,
    set: usize,
    /// Where it draws in its set's targets, and where its clouds do in theirs.
    rect: [u32; 4],
    clouds: [u32; 4],
    /// Whether the frame before saw it so.
    goes_on: bool,
}

#[derive(Clone, Copy, Debug)]
struct Before {
    seen: Kept,
    forward: [f32; 3],
}

/// What is drawn behind the World this frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Behind {
    Nothing,
    Sky,
    Skybox,
}

#[derive(Clone, Copy, Debug)]
struct Layouts {
    march: BindGroupLayoutId,
    resolve: BindGroupLayoutId,
    sky: BindGroupLayoutId,
    skybox: BindGroupLayoutId,
    empty: BindGroupLayoutId,
}

/// The sky's state across frames.
#[derive(Debug)]
pub(super) struct SkyState {
    epoch: u32,
    /// The device refused something: there is no sky on it.
    refused: bool,
    kernels: Kernels,
    made: Option<Made>,
    /// The air, and the sun's height, the tables are of.
    air: Option<[f32; 7]>,
    sun_up: Option<f32>,
    noises: Option<Noises>,
    images: Option<Images>,
    /// The frame's look, none in a frame without a sky, and what of it the device has.
    look: Option<Look>,
    sent: Option<Look>,
    unit_scale: f32,
    bake: Bake,
    /// A bake's texels on their way to the harmonics.
    texels: Vec<u8>,
    /// The frames a bake has waited for the light on the fog, and that light as the frame before had it.
    waited: u32,
    shade: Option<Shade>,

    /// The graph's part: the device the layouts are of, how many were made (the key), the pipelines.
    layouts: Option<Layouts>,
    layouts_epoch: u32,
    generation: u32,
    slots: [u32; 3],
    /// The environment's image: its cube's side and last level; its block, and what of it the device has.
    of_map: Option<[f32; 2]>,
    skybox: Option<PooledBuffer>,
    skybox_sent: [f32; 4],
    behind: Behind,
    /// Whether the frame's clouds are marched.
    marches: bool,
    upload: PassId,
    sets: [[PassId; 3]; 1 + MAX_OWN],
    views: Vec<Seen>,
    before: Vec<Before>,
    now: Vec<Before>,
    blocks: Vec<u32>,
    commands: Vec<PassCommand>,
    dispatches: Vec<ComputeCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for SkyState {
    fn default() -> Self {
        SkyState {
            epoch: 0,
            refused: false,
            kernels: Kernels::default(),
            made: None,
            air: None,
            sun_up: None,
            noises: None,
            images: None,
            look: None,
            sent: None,
            unit_scale: 1.0,
            bake: Bake::default(),
            texels: Vec::new(),
            waited: 0,
            shade: None,
            layouts: None,
            layouts_epoch: 0,
            generation: 0,
            slots: [NO_SLOT; 3],
            of_map: None,
            skybox: None,
            skybox_sent: [0.0; 4],
            behind: Behind::Nothing,
            marches: false,
            upload: PassId::NONE,
            sets: [[PassId::NONE; 3]; 1 + MAX_OWN],
            views: Vec::new(),
            before: Vec::new(),
            now: Vec::new(),
            blocks: Vec::new(),
            commands: Vec::new(),
            dispatches: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

fn label(asset: &'static str) -> Label<'static> {
    Label::new("sky", "table", asset)
}

/// The World's sky of this frame, if it has one that is drawn or that lights it.
fn sky_of(frame: &FrameContext) -> Option<SkyValues> {
    frame.records.one::<SkyValues>().filter(|sky| sky.flags & sky_flags::LIVE != 0)
}

/// Whether something is drawn behind the World if it can be.
fn is_seen(settings: &FrameSettings) -> bool {
    settings.environment_flags & environment_flags::SKYBOX != 0
}

fn fog_of(settings: &FrameSettings) -> SkyFog {
    let fog = fog_values(settings);
    SkyFog {
        is_on: super::fog::of_the_world(settings),
        colour: fog.linear,
        covers: fog.sky,
        height: fog.height_on.then_some(fog.height),
        is_lit: settings.fog_flags & render_abi::tables::fog_flags::LIT != 0,
    }
}

/// Grows the lists to `capacities`. The only place the module allocates, but for a World's first sky, whose kernels'
/// texts are composed.
pub(super) fn reserve(state: &mut SkyState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1) as usize;
    let offsets = views * lighting::ROW_OFFSETS as usize;
    let first = state.offsets.len();
    if !(room(&mut state.views, views)
        && room(&mut state.before, views)
        && room(&mut state.now, views)
        && room(&mut state.blocks, views * BLOCK_WORDS)
        && room(&mut state.commands, 3 + views * (1 + VIEW_COMMANDS))
        && room(&mut state.dispatches, 1 + 2 * views)
        && fill(&mut state.offsets, offsets, 0))
    {
        return Status::MemoryRefused;
    }
    for (at, offset) in state.offsets.iter_mut().enumerate().skip(first) {
        *offset = at as u32 * UNIFORM_STRIDE;
    }
    Status::Ok
}

/// The graph passes [`setup`] declares at most in a frame with `sets` own target sets.
pub(super) fn passes_wanted(frame: &FrameContext, sets: usize) -> usize {
    if !is_seen(&frame.settings) {
        return 0;
    }
    let clouds = frame.records.has::<SkyValues>() && look::has_shells(frame.records.one::<CloudValues>().as_ref());
    1 + (1 + sets) * if clouds { PASSES.len() } else { 1 }
}

/// Makes what the frame's sky needs of what is due (the module's notes), before the environment is asked for the World's
/// light and before anything is declared. `table`: the texture whose first level the clouds' shadow goes to
/// (`lighting::LightingState::table`). `fog_light`: the light on a lit fog as the frame before had it.
pub(super) fn prepare<D: Device>(
    state: &mut SkyState,
    table: Option<PooledTexture>,
    fog_light: Option<[f32; 3]>,
    frame: &FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) {
    if state.epoch != device.epoch() {
        // (the pool forgot its textures and its buffers with their device)
        state.epoch = device.epoch();
        state.refused = false;
        state.bake.forget();
        forget(state);
    }
    let Some(sky) = sky_of(frame).filter(|_| !state.refused) else {
        state.look = None;
        release(state, gpu, device);
        return;
    };
    if make(state, &sky, table, fog_light, frame, gpu, device).is_err() {
        // (said under its label by whoever was refused)
        state.refused = true;
        state.look = None;
    }
}

/// Forgets what is outside the graph.
fn forget(state: &mut SkyState) {
    state.made = None;
    state.air = None;
    state.sun_up = None;
    state.noises = None;
    state.images = None;
    state.sent = None;
    state.shade = None;
    state.skybox = None;
}

/// Gives a sky's memory back: the World has none any more.
fn release<D: Device>(state: &mut SkyState, gpu: &mut GpuContext, device: &mut D) {
    state.bake.release(gpu, device);
    let Some(made) = state.made else {
        return;
    };
    for buffer in [made.look, made.bake_look, made.places, made.shade] {
        gpu.buffer_release(buffer);
    }
    for texture in [made.transmittance, made.scattering, made.around, made.bake_around, made.still] {
        gpu.texture_release(texture);
    }
    if let Some(noises) = state.noises {
        gpu.texture_release(noises.shape);
        gpu.texture_release(noises.detail);
    }
    if let Some(skybox) = state.skybox {
        gpu.buffer_release(skybox);
    }
    forget(state);
}

fn made<D: Device>(state: &mut SkyState, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<Made> {
    if let Some(made) = state.made {
        return Ok(made);
    }
    if state.texels.is_empty() && !fill(&mut state.texels, bake::SCRATCH_BYTES, 0) {
        return Err(DeviceError::OutOfMemory);
    }
    let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
    let mut block = |asset, bytes| gpu.buffer(device, label(asset), bytes, usage);
    let look = block("look", (look::WORDS * 4) as u64)?;
    let bake_look = block("bakeLook", (look::WORDS * 4) as u64)?;
    let places = block("places", u64::from(PLACES * PLACE_STRIDE))?;
    let shade = block("shade", SHADE_BYTES as u64)?;
    let mut firsts = [0u8; (PLACES * PLACE_STRIDE) as usize];
    for (at, place) in firsts.chunks_exact_mut(PLACE_STRIDE as usize).enumerate() {
        let at = at as u32;
        let first = if at < FACE_PLACES { at * SLAB } else { at - FACE_PLACES };
        place[..4].copy_from_slice(&first.to_le_bytes());
    }
    device.buffer_write(places.id, 0, &firsts)?;
    let mut table = |asset, [width, height]: [u32; 2]| {
        let usage = texture_usage::TEXTURE_BINDING | texture_usage::STORAGE_BINDING;
        gpu.texture(device, label(asset), &TextureSpec { width, height, format: FORMAT, usage, ..TextureSpec::default() })
    };
    let made = Made {
        look,
        bake_look,
        places,
        shade,
        transmittance: table("transmittance", TRANSMITTANCE_SIZE)?,
        scattering: table("scattering", SCATTERING_SIZE)?,
        around: table("around", AROUND_SIZE)?,
        bake_around: table("bakeAround", AROUND_SIZE)?,
        still: noise(gpu, device, "still", 1)?,
    };
    state.made = Some(made);
    Ok(made)
}

fn noise<D: Device>(gpu: &mut GpuContext, device: &mut D, asset: &'static str, side: u32) -> DeviceResult<PooledTexture> {
    let spec = TextureSpec {
        width: side,
        height: side,
        depth_or_layers: side,
        dimension: TextureDimension::D3,
        format: NOISE_FORMAT,
        usage: texture_usage::TEXTURE_BINDING | texture_usage::STORAGE_BINDING,
        ..TextureSpec::default()
    };
    gpu.texture(device, label(asset), &spec)
}

fn make<D: Device>(
    state: &mut SkyState,
    sky: &SkyValues,
    table: Option<PooledTexture>,
    fog_light: Option<[f32; 3]>,
    frame: &FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) -> DeviceResult<()> {
    let settings = &frame.settings;
    let clouds = frame.records.one::<CloudValues>();
    let is_ready = state.kernels.ready(gpu, device)?;
    let made = made(state, gpu, device)?;
    let moon = gpu.material_binding(device, 0, sky.moon_texture, 0)?;
    let milky_way = gpu.material_binding(device, 0, sky.milky_way_texture, 0)?;
    let fog = fog_of(settings);
    let of = Frame {
        origin: settings.render_origin,
        intensity: settings.environment[1],
        fog,
        moon_image: moon.textured,
        milky_way_image: milky_way.textured,
        sky_light: state.bake.done().map(|done| done.harmonics.evaluate([0.0, 1.0, 0.0])),
    };
    let look = Look::of(sky, clouds.as_ref(), &of);
    state.unit_scale = sky.unit_scale;
    if state.sent != Some(look) {
        device.buffer_write(made.look.id, 0, look.bytes())?;
        state.sent = Some(look);
    }
    if !is_ready {
        // the kernels are being compiled: no sky yet
        state.look = None;
        return Ok(());
    }

    let shells = look::has_shells(clouds.as_ref());
    if shells && state.noises.is_none() {
        let shape = noise(gpu, device, "shape", SHAPE)?;
        state.noises = Some(Noises { shape, detail: noise(gpu, device, "detail", DETAIL)?, slabs: 0 });
    }
    let growing = shells && state.noises.is_some_and(|noises| noises.slabs < SLABS);
    let whole = state.noises.filter(|noises| noises.slabs == SLABS);
    let image = |view, generation| Image { view, generation };
    let images = Images {
        shape: whole.map_or(made.still, |noises| noises.shape),
        detail: whole.map_or(made.still, |noises| noises.detail),
        moon: image(moon.view, moon.generation),
        milky_way: image(milky_way.view, milky_way.generation),
    };
    state.images = Some(images);

    let air = state.air != Some(look.air());
    let around = air || state.sun_up != Some(look.sun_up());
    // the bake: with the clouds it is to have, and once the light on a lit fog is known (a frame without a lit view has none)
    let bakes = sky.flags & sky_flags::BAKE != 0;
    let ask = ask(sky, &fog, fog_light);
    if !bakes {
        state.bake.release(gpu, device);
    }
    let waits = growing || (fog.is_lit && fog_light.is_none() && state.waited < 4);
    state.waited = if waits { state.waited + 1 } else { 0 };
    if bakes {
        state.bake.advance(&mut state.texels, gpu, device, settings.frame)?;
    }
    let begins = bakes && !waits && state.bake.is_due(&ask);
    if begins {
        state.bake.begin(&ask, gpu, device)?;
        let baked = look.baked(sky, &of, ask.light.unwrap_or([0.0; 3]));
        device.buffer_write(made.bake_look.id, 0, baked.bytes())?;
    }
    let shade = table.filter(|_| shells && whole.is_some()).zip(shade_due(state, sky, frame));
    if let Some((_, shade)) = shade {
        let [x, z] = [0, 1].map(|axis| (shade.middle[axis] - settings.render_origin[2 * axis]) as f32);
        device.buffer_write(made.shade.id, 0, bytes_of(&[x, z, SHADE_EXTENT as f32, SHADE_REACH]))?;
    }
    let draws = bakes && state.bake.is_drawing();
    if air || around || growing || draws || shade.is_some() {
        let encoder = device.encoder_begin("sky/kernel/run")?;
        let mut recorded = Ok(());
        if air {
            recorded = tables(&state.kernels, &made, gpu, device, encoder);
        }
        if around && recorded.is_ok() {
            recorded = look_around(&state.kernels, &made, made.look, &made.around, gpu, device, encoder);
        }
        if let (true, Ok(()), Some(noises)) = (growing, &recorded, state.noises.as_mut()) {
            recorded = grow(&state.kernels, noises, made.places, gpu, device, encoder);
        }
        if begins && recorded.is_ok() {
            recorded = look_around(&state.kernels, &made, made.bake_look, &made.bake_around, gpu, device, encoder);
        }
        if draws && recorded.is_ok() {
            let (kernels, look, around) = (&state.kernels, made.bake_look, &made.bake_around);
            recorded =
                state.bake.draw(kernels, look, made.places, around, &images, gpu, device, encoder, settings.frame);
        }
        if let (Some((table, shade)), Ok(())) = (shade, &recorded) {
            recorded = cast(&state.kernels, &made, &images, &table, gpu, device, encoder);
            state.shade = Some(shade);
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = device.submit(encoder);
        recorded.and(sent)?;
        state.air = Some(look.air());
        state.sun_up = Some(look.sun_up());
    }
    if !shells {
        state.shade = None;
    }
    state.look = Some(look);
    Ok(())
}

fn ask(sky: &SkyValues, fog: &SkyFog, light: Option<[f32; 3]>) -> Ask {
    let light = if fog.is_on && fog.is_lit { Some(light.unwrap_or([0.0; 3])) } else { None };
    Ask { version: sky.bake_version, size: u32::from(sky.bake_size), light }
}

/// The tables of the air itself.
fn tables<D: Device>(
    kernels: &Kernels,
    made: &Made,
    gpu: &mut GpuContext,
    device: &mut D,
    encoder: EncoderId,
) -> DeviceResult<()> {
    let look = buffer(0, made.look, look::WORDS as u64 * 4);
    let entries = [look, texture(8, &made.transmittance)];
    kernels.run(gpu, device, encoder, Kernel::Transmittance, &entries, None, groups(TRANSMITTANCE_SIZE))?;
    let entries = [look, kernels.sampler(1, false), texture(2, &made.transmittance), texture(8, &made.scattering)];
    kernels.run(gpu, device, encoder, Kernel::Scattering, &entries, None, groups(SCATTERING_SIZE))
}

/// The sky around a viewer as `look` has it.
fn look_around<D: Device>(
    kernels: &Kernels,
    made: &Made,
    look: PooledBuffer,
    into: &PooledTexture,
    gpu: &mut GpuContext,
    device: &mut D,
    encoder: EncoderId,
) -> DeviceResult<()> {
    let entries = [
        buffer(0, look, look::WORDS as u64 * 4),
        kernels.sampler(1, false),
        texture(2, &made.transmittance),
        texture(3, &made.scattering),
        texture(8, into),
    ];
    kernels.run(gpu, device, encoder, Kernel::Around, &entries, None, groups(AROUND_SIZE))
}

const fn groups([width, height]: [u32; 2]) -> [u32; 3] {
    [width.div_ceil(8), height.div_ceil(8), 1]
}

/// The next slabs of the clouds' noise.
fn grow<D: Device>(
    kernels: &Kernels,
    noises: &mut Noises,
    places: PooledBuffer,
    gpu: &mut GpuContext,
    device: &mut D,
    encoder: EncoderId,
) -> DeviceResult<()> {
    for _ in 0..SLABS_A_FRAME.min(SLABS - noises.slabs) {
        let entries = [texture(9, &noises.shape), buffer(10, places, 16)];
        let across = SHAPE.div_ceil(4);
        let size = [across, across, SLAB.div_ceil(4)];
        kernels.run(gpu, device, encoder, Kernel::Shape, &entries, Some(noises.slabs), size)?;
        noises.slabs += 1;
    }
    if noises.slabs == SLABS {
        let entries = [texture(9, &noises.detail), buffer(10, places, 16)];
        kernels.run(gpu, device, encoder, Kernel::Detail, &entries, Some(0), [DETAIL.div_ceil(4); 3])?;
    }
    Ok(())
}

/// The clouds' shadow map that is to be made this frame, if one is.
fn shade_due(state: &SkyState, sky: &SkyValues, frame: &FrameContext) -> Option<Shade> {
    if look::cloud_light(sky)[1] < SHADE_UP || frame.settings.view_count == 0 {
        return None;
    }
    let eye = Lens::of(frame, 0).eye();
    let at = [0, 2].map(|axis| frame.settings.render_origin[axis] + f64::from(eye[axis]));
    let now = frame.settings.frame;
    let stays = state.shade.is_some_and(|shade| {
        now.wrapping_sub(shade.frame) < SHADE_FRAMES && (0..2).all(|axis| (at[axis] - shade.middle[axis]).abs() < SHADE_AWAY)
    });
    if stays {
        return None;
    }
    // on its own texels, or the shadows' edges would crawl as the camera goes
    let texel = SHADE_EXTENT / f64::from(table::SIDE);
    Some(Shade { middle: at.map(|v| libm::floor(v / texel) * texel), frame: now })
}

/// The clouds' shadow into its level of the lighting's `table`.
fn cast<D: Device>(
    kernels: &Kernels,
    made: &Made,
    images: &Images,
    table: &PooledTexture,
    gpu: &mut GpuContext,
    device: &mut D,
    encoder: EncoderId,
) -> DeviceResult<()> {
    let level = ViewSpec {
        dimension: TextureViewDimension::D2,
        base_layer: 0,
        layer_count: 1,
        base_mip: table::CLOUD_SHADOW,
        mip_count: 1,
    };
    let into = gpu.texture_view(device, table, label("cloudShadow"), &level)?;
    let entries = [
        buffer(0, made.look, look::WORDS as u64 * 4),
        texture(5, &images.shape),
        texture(6, &images.detail),
        kernels.sampler(7, true),
        texture(8, &into),
        buffer(10, made.shade, SHADE_BYTES as u64),
    ];
    kernels.run(gpu, device, encoder, Kernel::Shade, &entries, None, groups([table::SIDE; 2]))
}

impl SkyState {
    /// What the environment is while the World's sky lights it (`sky_flags::BAKE`); none: it is another's. The light is
    /// none until a first bake is done.
    pub(super) fn light(&self, frame: &FrameContext, fog_light: Option<[f32; 3]>) -> Option<SkyLight> {
        let sky = sky_of(frame).filter(|sky| sky.flags & sky_flags::BAKE != 0)?;
        let settled = if self.refused {
            // (there will be none: whoever waits goes on)
            sky.bake_version
        } else {
            self.bake.settled(&ask(&sky, &fog_of(&frame.settings), fog_light))
        };
        let shown = self.bake.done().map(|done| (done.cube, done.harmonics, done.side));
        Some(SkyLight { shown, settled })
    }

    /// The shadow of the frame's clouds, for the lighting.
    pub(super) fn cloud_shadow(&self, frame: &FrameContext) -> Option<CloudShadow> {
        let (sky, shade) = (sky_of(frame)?, self.shade?);
        self.look.as_ref()?;
        let toward = look::cloud_light(&sky);
        let origin = frame.settings.render_origin;
        (toward[1] >= SHADE_UP).then(|| CloudShadow {
            middle: [(shade.middle[0] - origin[0]) as f32, (shade.middle[1] - origin[2]) as f32],
            extent: SHADE_EXTENT as f32,
            toward,
            ground: origin[1] as f32,
        })
    }

    /// What the World's fog is multiplied by where it covers what is behind the World in the view of row `view`: 0 where
    /// nothing is that the fog has not reached yet. After [`setup`].
    pub(super) fn fog_scale(&self, settings: &FrameSettings) -> f32 {
        match self.behind {
            Behind::Nothing => 0.0,
            // (an unlit fog's colour is what a sky of the unitless kind would have: the same share of this one's light)
            Behind::Sky if settings.fog_flags & render_abi::tables::fog_flags::LIT == 0 => self.unit_scale,
            Behind::Sky | Behind::Skybox => 1.0,
        }
    }
}

/// Whether a view gets what is behind the World: one that clears to a background, or a probe's face.
pub(super) fn has_behind(targets: &OwnTargets, set: usize, clear: [f32; 4]) -> bool {
    targets.is_face(set) || clear[3] >= 0.5
}

/// Settles which views (`views`, in the scene pass's order, drawing where `targets` says) the sky, or the environment's
/// image, stands behind, and declares the pass that sends their blocks. `of_map`: the side and the last level of the
/// environment's cube while that is an image's. After the geometry pass's setup and before the colour pass's; the passes
/// that draw are [`declare`]'s. Allocates nothing.
#[allow(clippy::too_many_arguments)]
pub(super) fn setup(
    state: &mut SkyState,
    views: &[ViewDraws],
    targets: &OwnTargets,
    of_map: Option<[f32; 2]>,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.behind = Behind::Nothing;
    state.of_map = of_map;
    state.upload = PassId::NONE;
    state.sets = [[PassId::NONE; 3]; 1 + MAX_OWN];
    state.slots = [NO_SLOT; 3];
    state.marches = false;
    state.views.clear();
    state.blocks.clear();
    core::mem::swap(&mut state.before, &mut state.now);
    state.now.clear();
    let settings = &frame.settings;
    let behind = match (sky_of(frame), &state.look) {
        _ if !is_seen(settings) || graph.surface_size().contains(&0) => Behind::Nothing,
        (Some(_), Some(_)) => Behind::Sky,
        (None, _) if of_map.is_some() => Behind::Skybox,
        _ => Behind::Nothing,
    };
    if behind == Behind::Nothing {
        return;
    }
    let is_current = state.layouts.is_some() && state.layouts_epoch == frame.device_epoch;
    let mut ask = |pass, which: u32| {
        let key = keys::key(pass, state.generation << 1 | which).filter(|_| is_current);
        key.map_or(NO_SLOT, |key| pipelines.request_on(key, NO_SLOT, state.layouts_epoch))
    };
    let marches = behind == Behind::Sky
        && state.noises.is_some_and(|noises| noises.slabs == SLABS)
        && frame.records.one::<CloudValues>().is_some_and(|c| c.view_steps > 0 && look::has_shells(Some(&c)));
    state.slots[DRAW] = ask(Pass::Sky, u32::from(behind == Behind::Skybox));
    if marches {
        state.slots[MARCH] = ask(Pass::Clouds, MARCH as u32);
        state.slots[RESOLVE] = ask(Pass::Clouds, RESOLVE as u32);
    }
    let [march, resolve, draw] = state.slots.map(|slot| pipelines.state(slot) == Some(KeyState::Ready));
    let marches = marches && march && resolve;

    let table = frame.scene.views();
    // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
    let (clears, ids, previous, shifts) = unsafe {
        (
            table.column(View::clear),
            table.column(View::view_id),
            table.column(View::prev_view_projection),
            table.column(View::origin_shift),
        )
    };
    let jitter = libm::fmodf((settings.frame % 1024) as f32 * 0.618_034, 1.0);
    for (at, view) in views.iter().enumerate() {
        let (set, row) = (targets.of(view.view), view.view as usize);
        // (a set with a depth has its light too: the colour pass draws every set that has a view)
        if !graph.created_in(names::DEPTH, view_of(set)) || !has_behind(targets, set, clears[row]) || state.views.len() == state.views.capacity() {
            continue;
        }
        let rect = match set {
            0 => view.rect,
            own => {
                let [width, height] = targets.size(own);
                [0, 0, width, height]
            }
        };
        let lens = Lens::of(frame, row);
        let world = lens.world();
        let now = Before {
            seen: Kept { id: ids[row], set, rect, eye: lens.eye(), projection: lens.projection },
            forward: [world[8], world[9], world[10]],
        };
        let goes_on = state.before.iter().any(|before| {
            let turn: f32 = before.forward.iter().zip(now.forward).map(|(a, b)| a * b).sum();
            before.seen.goes_on(&now.seen, shifts[row]) && turn > CUT
        });
        let [left, top] = [rect[0] / 2, rect[1] / 2];
        let [right, bottom] = [(rect[0] + rect[2]).div_ceil(2), (rect[1] + rect[3]).div_ceil(2)];
        let seen = Seen { at, set, rect, clouds: [left, top, right - left, bottom - top], goes_on };
        // (a mirror shows the World as an eye sees it: with the sun's disc and the stars)
        let marched = [marches, false, targets.is_face(set) && !targets.is_mirror(set)];
        block(&mut state.blocks, &words(&lens, &seen, &previous[row], shifts[row], marched, jitter));
        state.views.push(seen);
        state.now.push(now);
    }
    if state.views.is_empty() {
        return;
    }
    // Until the device has the layouts the pass is declared all the same: it makes them.
    let mut upload = graph.add_pass(UPLOAD_PASS);
    let blocks = BufferDecl::new(blocks_bytes(state.views.len())).usage(buffer_usage::UNIFORM);
    upload.kind(PassKind::Volumetric).create_buffer(VIEWS, blocks).upload(VIEWS);
    state.upload = upload.id();
    // (what draws nothing is behind nothing: the picture keeps its background, and the fog's share of it)
    if draw {
        state.behind = behind;
    }
    state.marches = marches;
}

/// Declares the passes of each target set with a view that has something behind it. After the colour passes of those sets:
/// the `mirrors`' before their pictures are taken (`passes/planar`), the others' after all of them. Allocates nothing.
pub(super) fn declare(state: &mut SkyState, targets: &OwnTargets, graph: &mut GraphState, mirrors: bool) {
    let marches = state.marches;
    for set in (0..=MAX_OWN).filter(|&set| targets.is_mirror(set) == mirrors) {
        if !state.views.iter().any(|view| view.set == set) {
            continue;
        }
        let view = view_of(set);
        if marches {
            let [width, height] = if set == 0 { graph.surface_size() } else { targets.size(set) };
            let half = |format| TextureDecl::fixed(format, width.div_ceil(2), height.div_ceil(2));
            let mut march = graph.add_pass(PASSES[MARCH]);
            march.view(view).kind(PassKind::Volumetric).work(PassWork::Compute);
            march.create(MARCHED, half(FORMAT)).create(FAR, half(TextureFormat::R32Float));
            march.uniform(VIEWS).storage_write(MARCHED).storage_write(FAR);
            state.sets[set][MARCH] = march.id();
            let mut resolve = graph.add_pass(PASSES[RESOLVE]);
            resolve.view(view).kind(PassKind::Volumetric).work(PassWork::Compute);
            resolve.create(KEPT, half(FORMAT).history());
            resolve.uniform(VIEWS).sample(MARCHED).sample(FAR).sample(KEPT).storage_write(KEPT);
            state.sets[set][RESOLVE] = resolve.id();
        }
        let lit = lighting::made(graph, view, lighting::Pages::Unmasked);
        let mut pass = graph.add_pass(PASSES[DRAW]);
        pass.view(view).kind(PassKind::Render);
        pass.uniform(VIEWS);
        if marches {
            pass.sample(KEPT);
        }
        lighting::declare(&mut pass, lit);
        pass.colour(names::SCENE_COLOUR, render_device::ColorLoad::Load, true).depth(names::DEPTH, render_device::DepthLoad::Load, true);
        state.sets[set][DRAW] = pass.id();
    }
}

/// A view's block (`View` of `shaders/sky/view.wgsl`). `marched`: whether its clouds are, whether the frame before's are
/// its own, whether it lights the World.
fn words(
    lens: &Lens,
    seen: &Seen,
    previous: &[f32; 16],
    shift: [f32; 4],
    marched: [bool; 3],
    jitter: f32,
) -> [u32; VIEW_WORDS] {
    let one = |yes: bool| f32::from(u8::from(yes));
    let world = lens.world();
    // the origin has moved by `shift` since: what stands at `p` stood at `p + shift`
    let mut before = *previous;
    for row in 0..4 {
        before[12 + row] += (0..3).map(|axis| previous[axis * 4 + row] * shift[axis]).sum::<f32>();
    }
    let mut out = [0; VIEW_WORDS];
    let parts: [&[f32]; 7] = [
        &lens.view,
        &world,
        &before,
        &[world[12], world[13], world[14], one(lens.is_orthographic())],
        &lens.place(seen.rect),
        &seen.clouds.map(|texels| texels as f32),
        &[one(marched[0]), one(marched[1]), jitter, one(marched[2])],
    ];
    for (out, value) in out.iter_mut().zip(parts.into_iter().flatten()) {
        *out = value.to_bits();
    }
    out
}

/// Performs the passes of `run` that are the sky's, after `lighting::execute`.
pub(super) fn execute<D: Device>(
    state: &mut SkyState,
    lights: &mut LightingState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    let sets = state.sets;
    if !run.has(state.upload) && !sets.iter().flatten().any(|&pass| run.has(pass)) {
        return Status::Ok;
    }
    if lighting::attach(lights, frame) != Status::Ok || draw(state, lights, sets, run, frame).is_err() {
        return Status::Device;
    }
    Status::Ok
}

fn draw<D: Device>(
    state: &mut SkyState,
    lights: &mut LightingState,
    sets: [[PassId; 3]; 1 + MAX_OWN],
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> DeviceResult<()> {
    if state.layouts.is_none() || state.layouts_epoch != frame.device.epoch() {
        attach(state, frame.device)?;
    }
    if run.has(state.upload) {
        write(state, frame)?;
    }
    if !sets.iter().flatten().any(|&pass| run.has(pass)) {
        return Ok(());
    }
    let encoder = frame.device.encoder_begin(LABELS[DRAW])?;
    let mut drawn = Ok(());
    for (set, passes) in sets.into_iter().enumerate() {
        for which in [MARCH, RESOLVE] {
            if run.has(passes[which]) {
                drawn = drawn.and_then(|()| clouds(state, frame, encoder, set, which, passes[which]));
            }
        }
        if run.has(passes[DRAW]) {
            drawn = drawn.and_then(|()| behind(state, lights, frame, encoder, set, passes[DRAW]));
        }
    }
    // submitted whatever happened: an encoder begun is ended
    let sent = frame.device.submit(encoder);
    drawn.and(sent)
}

/// Makes the layouts on `device`, a new generation.
fn attach<D: Device>(state: &mut SkyState, device: &mut D) -> DeviceResult<()> {
    state.layouts = None;
    let entry = |binding, visibility, ty| BindGroupLayoutEntry { binding, visibility, ty };
    let sampled = |binding, visibility, filterable, dimension| {
        let sample = TextureSampleType::Float { filterable };
        entry(binding, visibility, BindingType::Texture { sample, dimension, multisampled: false })
    };
    let sampler =
        |binding, visibility| entry(binding, visibility, BindingType::Sampler(SamplerBinding::Filtering));
    let uniform = |binding, visibility, min_size| {
        entry(binding, visibility, BindingType::UniformBuffer { dynamic_offset: false, min_size })
    };
    let stored = |binding, format| {
        let dimension = TextureViewDimension::D2;
        entry(binding, shader_stage::COMPUTE, BindingType::StorageTexture { format, dimension })
    };
    let (kernel, fragment) = (shader_stage::COMPUTE, shader_stage::FRAGMENT);
    let (flat, volume) = (TextureViewDimension::D2, TextureViewDimension::D3);
    let look = look::WORDS as u64 * 4;
    let mut make = |label: &str, entries: &[BindGroupLayoutEntry]| {
        device.bind_group_layout_create(&BindGroupLayoutDesc { label, entries })
    };
    state.layouts = Some(Layouts {
        march: make(
            "clouds/layout/march",
            &[
                block_entry(kernel, VIEW_WORDS),
                uniform(1, kernel, look),
                sampled(5, kernel, true, volume),
                sampled(6, kernel, true, volume),
                sampler(7, kernel),
                stored(8, FORMAT),
                stored(9, TextureFormat::R32Float),
            ],
        )?,
        resolve: make(
            "clouds/layout/resolve",
            &[
                block_entry(kernel, VIEW_WORDS),
                sampler(1, kernel),
                sampled(2, kernel, true, flat),
                // (not every device filters 32-bit floats, and nothing filters this)
                sampled(3, kernel, false, flat),
                sampled(4, kernel, true, flat),
                stored(8, FORMAT),
            ],
        )?,
        sky: make(
            "sky/layout/scene",
            &[
                block_entry(fragment, VIEW_WORDS),
                uniform(1, fragment, look),
                sampler(2, fragment),
                sampler(3, fragment),
                sampled(4, fragment, true, flat),
                sampled(5, fragment, true, flat),
                sampled(6, fragment, true, flat),
                sampled(7, fragment, true, flat),
            ],
        )?,
        skybox: make("sky/layout/skybox", &[block_entry(fragment, VIEW_WORDS), uniform(1, fragment, 16)])?,
        empty: make("sky/layout/empty", &[])?,
    });
    state.layouts_epoch = device.epoch();
    state.generation = if state.generation + 1 >= GENERATIONS { 1 } else { state.generation + 1 };
    Ok(())
}

/// Writes the views' blocks, each with whether the clouds of the frame before are its own, and the skybox's.
fn write<D: Device>(state: &mut SkyState, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
    for (at, seen) in state.views.iter().enumerate() {
        let there = seen.goes_on && frame.graph.history_valid_in(KEPT, view_of(seen.set));
        state.blocks[at * BLOCK_WORDS + MARCHED_WORDS + 1] = f32::from(u8::from(there)).to_bits();
    }
    let blocks = frame.graph.targets(state.upload).and_then(|targets| targets.buffer(VIEWS));
    if let Some(blocks) = blocks {
        frame.device.buffer_write(blocks.id, 0, bytes_of(&state.blocks))?;
    }
    if state.behind != Behind::Skybox {
        return Ok(());
    }
    let held = match state.skybox {
        Some(held) => held,
        None => {
            let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
            let made = frame.gpu.buffer(frame.device, Label::new("sky", "skybox", "scene"), 16, usage)?;
            state.skybox = Some(made);
            state.skybox_sent = [f32::NAN; 4];
            made
        }
    };
    let [_, strength, blur, _] = frame.frame.settings.environment;
    let look = [strength.max(0.0), state.skybox_level(blur), 0.0, 0.0];
    if look != state.skybox_sent {
        frame.device.buffer_write(held.id, 0, bytes_of(&look))?;
        state.skybox_sent = look;
    }
    Ok(())
}

fn sampler(binding: u32, kernels: &Kernels, repeats: bool) -> BindEntry {
    kernels.sampler(binding, repeats)
}

/// Kernel `which` of the clouds of set `set`: a dispatch for each of its views.
fn clouds<D: Device>(
    state: &mut SkyState,
    frame: &mut CoreFrame<'_, D>,
    encoder: EncoderId,
    set: usize,
    which: usize,
    pass: PassId,
) -> DeviceResult<()> {
    let (Some(layouts), Some(made), Some(images)) = (state.layouts, state.made, state.images) else {
        return Ok(());
    };
    let pipeline = frame.pipelines.resolve_compute(state.slots[which]);
    let Some(targets) = frame.graph.targets(pass).filter(|_| !pipeline.is_null()) else {
        return Ok(());
    };
    let Some(blocks) = targets.buffer(VIEWS) else {
        return Ok(());
    };
    let group = if which == MARCH {
        let [Some(marched), Some(far)] = [MARCHED, FAR].map(|name| targets.bound(name)) else {
            return Ok(());
        };
        let entries = [
            bind_block(blocks, VIEW_WORDS),
            buffer(1, made.look, look::WORDS as u64 * 4),
            texture(5, &images.shape),
            texture(6, &images.detail),
            sampler(7, &state.kernels, true),
            bind_texture(8, marched),
            bind_texture(9, far),
        ];
        frame.gpu.bind_group(frame.device, Label::new("clouds", "group", "march"), layouts.march, &entries)?
    } else {
        let [Some(marched), Some(far), Some(before)] = [MARCHED, FAR, KEPT].map(|name| targets.read(name)) else {
            return Ok(());
        };
        let Some(kept) = targets.bound(KEPT) else {
            return Ok(());
        };
        let entries = [
            bind_block(blocks, VIEW_WORDS),
            sampler(1, &state.kernels, false),
            bind_texture(2, marched),
            bind_texture(3, far),
            bind_texture(4, before),
            bind_texture(8, kept),
        ];
        frame.gpu.bind_group(frame.device, Label::new("clouds", "group", "resolve"), layouts.resolve, &entries)?
    };
    let commands = &mut state.dispatches;
    commands.clear();
    commands.push(ComputeCommand::SetPipeline(pipeline));
    for (at, view) in state.views.iter().enumerate().filter(|(_, view)| view.set == set) {
        commands.push(ComputeCommand::SetBindGroup { index: 0, group, offset_first: at as u32, offset_count: 1 });
        let [_, _, width, height] = view.clouds;
        commands.push(ComputeCommand::Dispatch { x: width.div_ceil(8), y: height.div_ceil(8), z: 1 });
    }
    let timestamp = Some(timing_tag(frame.frame.settings.frame, pass_name::CLOUDS));
    let desc = ComputePassDesc { label: LABELS[which], timestamp };
    compute_pass(frame.device, &mut frame.drawn, encoder, &desc, &state.dispatches, &state.offsets)
}

/// What is behind the World in set `set`'s views. While its pipeline is made a view keeps its background.
fn behind<D: Device>(
    state: &mut SkyState,
    lights: &mut LightingState,
    frame: &mut CoreFrame<'_, D>,
    encoder: EncoderId,
    set: usize,
    pass: PassId,
) -> DeviceResult<()> {
    let pipeline = frame.pipelines.resolve(state.slots[DRAW]);
    let (false, Some(layouts), true) = (pipeline.is_null(), state.layouts, state.behind != Behind::Nothing) else {
        return Ok(());
    };
    let lighting = lighting::group(lights, frame, pass).ok_or(DeviceError::BadDescriptor)?;
    let Some(targets) = frame.graph.targets(pass) else {
        return Ok(());
    };
    let (Some(blocks), Some(&colour)) = (targets.buffer(VIEWS), targets.colour.first()) else {
        return Ok(());
    };
    let clouds = targets.read(KEPT);
    let depth = targets.depth;
    let name = |view| Label::new(Pass::Sky.name(), "group", view);
    let group: BindGroupId = if state.behind == Behind::Sky {
        let (Some(made), Some(images)) = (state.made, state.images) else {
            return Ok(());
        };
        let entries = [
            bind_block(blocks, VIEW_WORDS),
            buffer(1, made.look, look::WORDS as u64 * 4),
            sampler(2, &state.kernels, false),
            sampler(3, &state.kernels, true),
            bind_texture(4, made.around),
            // (a view with none marched does not read them)
            bind_texture(5, clouds.unwrap_or(made.around)),
            images.moon.entry(6),
            images.milky_way.entry(7),
        ];
        frame.gpu.bind_group(frame.device, name("scene"), layouts.sky, &entries)?
    } else {
        let Some(skybox) = state.skybox else {
            return Ok(());
        };
        let entries = [bind_block(blocks, VIEW_WORDS), buffer(1, skybox, 16)];
        frame.gpu.bind_group(frame.device, name("skybox"), layouts.skybox, &entries)?
    };
    let nothing = frame.gpu.bind_group(frame.device, name("empty"), layouts.empty, &[])?;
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
        label: LABELS[DRAW],
        color: &[colour],
        depth,
        timestamp: Some(timing_tag(frame.frame.settings.frame, pass_name::SKY)),
    };
    render_pass(frame.device, &mut frame.drawn, encoder, &desc, &state.commands, &state.offsets)
}

impl SkyState {
    /// The level of the environment's cube the image is shown at: that of a surface as rough as the `blur`, whose alpha is
    /// its square, as `Environment.skyboxBlur` is taken today (`babylon/environmentRig.ts`' `microSurface`).
    fn skybox_level(&self, blur: f32) -> f32 {
        self.of_map.map_or(0.0, |[side, last]| {
            let alpha = blur * blur;
            (0.8 * libm::log2f((side * alpha).max(1e-6))).clamp(0.0, last)
        })
    }

    /// What a key names, when it is of the layouts held now: a module of the sky's.
    fn module_of(&self, key: u32) -> Option<Module> {
        let local = keys::local(key);
        if self.generation == 0 || local >> 1 != self.generation {
            return None;
        }
        match (keys::pass_of(key)?, local & 1) {
            (Pass::Sky, 0) => Some(Module::Draw),
            (Pass::Sky, _) => Some(Module::Skybox),
            (Pass::Clouds, 0) => Some(Module::March),
            (Pass::Clouds, _) => Some(Module::Resolve),
            _ => None,
        }
    }

    pub(super) fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key) & 1)
    }

    pub(super) fn module_text(&self, key: u32, text: &mut String) -> bool {
        let Some(Ok(composed)) = self.module_of(key).map(compose) else {
            return false;
        };
        text.push_str(composed.text());
        true
    }

    pub(super) fn label(&self, key: u32) -> Label<'_> {
        let (pass, view) = match self.module_of(key) {
            Some(Module::Draw) => (Pass::Sky, "scene"),
            Some(Module::Skybox) => (Pass::Sky, "skybox"),
            Some(Module::March) => (Pass::Clouds, "march"),
            Some(Module::Resolve) => (Pass::Clouds, "resolve"),
            _ => (Pass::Sky, "none"),
        };
        Label::new(pass.name(), "pipeline", view)
    }

    /// The pipeline that draws the sky or the skybox, `lighting` the layout of group 3.
    pub(super) fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        lighting: BindGroupLayoutId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let own = self.layouts.map(|layouts| match self.module_of(key) {
            Some(Module::Skybox) => [layouts.skybox, layouts.empty],
            _ => [layouts.sky, layouts.empty],
        });
        let [own, empty] = own.unwrap_or_default();
        make(&RenderPipelineDesc {
            label: "ignored",
            shader,
            vertex_entry: entry::VERTEX,
            fragment_entry: Some(entry::FRAGMENT),
            layouts: &[own, empty, empty, lighting],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            // where the depth has nothing, which it holds as 1
            depth: Some(DepthState {
                format: names::format(names::DEPTH).unwrap_or(TextureFormat::Depth32Float),
                write: false,
                compare: CompareFunction::LessEqual,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &[ColorTarget {
                format: names::format(names::SCENE_COLOUR).unwrap_or(TextureFormat::Rgba16Float),
                blend: None,
                write_mask: 0xF,
            }],
            samples: 1,
        })
    }

    /// The clouds' kernel of a key.
    pub(super) fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let (module, layouts) = (self.module_of(key)?, self.layouts?);
        let (entry, layout) = match module {
            Module::March => (entry::MARCH, layouts.march),
            Module::Resolve => (entry::RESOLVE, layouts.resolve),
            _ => return None,
        };
        Some(make(&ComputePipelineDesc { label: "ignored", shader, entry, layouts: &[layout] }))
    }
}
