//! The frame's lighting group (task S3 of milestone CM4; ruling R160; `layouts.md` section 27): group 3 of every lit
//! pipeline, one layout for every material and kind ([`render_shader::lighting::GROUP_LIGHTING_ENTRIES`]), and the
//! blocks its uniforms hold. A pass that draws lit surfaces reads what this module makes and knows no input of it.
//!
//! In a frame, by the dispatcher (`super::execute_core_frame`): [`setup`] writes a `Lighting` row a planned view from
//! the frame's tables, before the first pass that lights: each input's part by that input's packer ([`lights`],
//! [`clusters`], [`environment`], [`captures`], [`fog`], [`screen`], [`volumes`]). A lit pass then [`declare`]s the frame's textures into its
//! own graph pass, and in its `execute` asks for the layout ([`attach`]) and the group ([`group`]), whose row for the
//! view at place `k` of the plan is dynamic offset [`offset_index`]`(k)`.
//!
//! **The local lights** are this module's own graph pass ([`LISTS_PASS`]): [`setup`] declares it, in a frame that has any,
//! before the first pass that lights, and [`execute`] writes what changed of their records and clusters.
//!
//! **An absent input costs no read.** Every binding is always bound. A texture no pass made this frame is a fallback
//! of one texel, made once a device ([`Absent`]: black, white, the far plane, clear air, as the binding's note says),
//! and a records' buffer nobody wrote is one buffer of zeros; the row's flags, counts and layers (0, or −1) keep the
//! shader from them. So a lighting input appearing or going makes one bind group and no pipeline.
//!
//! **Where an input comes from** ([`TEXTURES`], [`RECORDS`]): a texture or a buffer the graph made under the binding's
//! name ([`crate::graph::names`]), a texture read through the view the shader declares, in the lit pass's own graph view when it has
//! an instance there; else what a module outside the graph handed the dispatcher ([`Given`]); else the fallback. A
//! task that makes one creates it under its name, before the lit passes, and touches nothing here.
//!
//! **A steady frame makes no bind group** (the GPU context's cache answers while no generation in the group changed)
//! **and allocates nothing**: [`reserve`], in `frame_begin`, is the only place this module allocates.

mod captures;
mod clouds;
mod clusters;
mod environment;
mod fog;
mod lights;
mod room;
mod screen;
mod sent;
mod volumes;

pub(super) use room::{wanted as captures_wanted, POOL_TEXTURES as KERNEL_TEXTURES};

pub use captures::Records;
pub use clouds::CloudShadow;
pub use environment::Sky;
pub(in crate::passes) use lights::{Local, WorldLight};
pub(in crate::passes) use sent::Sent;
pub(in crate::passes) use screen::{also_light, light_pass};
pub use screen::{BitsLayer, LightLayer, ScreenLayers};

use alloc::vec::Vec;
use core::fmt;

use render_abi::{Capacities, Status};
use render_device::{
    buffer_usage, texture_usage, AddressMode, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindGroupLayoutId, BindingResource, BindingType, CompareFunction, Device,
    DeviceError, DeviceResult, FilterMode, SamplerBinding, SamplerDesc, SamplerId, TextureDimension,
    TextureFormat, TextureSampleType, TextureViewDimension, TextureWrite,
};
use render_shader::lighting::{
    area_tables, bind, brdf, flag, pack_shadows, pages, table, BindingKind, Dimension, LightingRow, ShadowsInputs, Texel,
    GROUP_LIGHTING_BINDINGS, GROUP_LIGHTING_ENTRIES, LIGHTING_BYTES, LIGHT_BYTES, SHADOWS_BYTES, SUNS, ABSENT_LAYER,
};

use super::global_illumination;
use super::kinds::contact_shadows::Channels;
use super::kinds::{decals, Run};
use super::local_shadows::LocalShadowsState;
use super::scene::{fill, OwnTargets, ViewDraws, UNIFORM_STRIDE};
use super::virtual_shadows;
use super::CoreFrame;
use crate::gpu::{BindEntry, Label, PooledBuffer, PooledTexture, TextureSpec, ViewSpec};
use crate::graph::{names, BufferDecl, GraphState, PassBuilder, PassId, Subresource};
use crate::lights::fog_values;
use crate::pipeline::keys::Pass;
use crate::FrameContext;

/// The rows of the shared dynamic offsets (`scene::offsets`: every 256 bytes) a view's `Lighting` row takes.
pub(super) const ROW_OFFSETS: u32 = (LIGHTING_BYTES as u32).div_ceil(UNIFORM_STRIDE as u32);
/// Bytes from a view's row to the next.
const ROW_STRIDE: usize = ROW_OFFSETS as usize * UNIFORM_STRIDE as usize;
/// The labels' first part (`<pass>/<feature>/<view>`): the group is the lit passes', which today is the colour pass.
const PASS: &str = Pass::Colour.name();

/// The graph pass that writes the lights' records and the clusters.
const LISTS_PASS: &str = "lightLists";
/// The graph passes [`setup`] declares at most.
pub(super) const PASSES: usize = 2;

/// What a texture binding holds in a frame that has no texture for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Absent {
    /// The BRDF table: always there.
    Table,
    /// The far plane: nothing in front of anything, no shadow.
    Far,
    Black,
    White,
    /// The packed texel of a pixel no decal is on.
    NoDecals,
    /// A volume of (0, 0, 0, 1): no light, everything let through.
    Clear,
}

/// Where a texture binding of the group comes from.
struct Source {
    binding: u32,
    /// The graph's name of it and how its layers are read; `None`: no graph texture holds it (yet).
    graph: Option<(&'static str, Subresource)>,
    absent: Absent,
}

const fn source(
    binding: u32,
    graph: Option<(&'static str, Subresource)>,
    absent: Absent,
) -> Source {
    Source {
        binding,
        graph,
        absent,
    }
}

/// Every layer as a 2D array, whatever their count (the pool's whole view of a one-layer texture would be 2D).
pub(super) const LAYERS: Subresource = Subresource::layers(0, 0);

/// The group's textures, by binding.
const TEXTURES: [Source; 11] = [
    source(bind::LUTS, None, Absent::Table),
    source(
        bind::SHADOW_CASCADES,
        Some((names::SHADOW_CASCADES, LAYERS)),
        Absent::Far,
    ),
    // the local maps: an array a kind, a point light's a cube
    source(
        bind::SPOT_SHADOWS,
        Some((names::SHADOW_SPOT, LAYERS)),
        Absent::Far,
    ),
    source(
        bind::POINT_SHADOWS,
        Some((names::SHADOW_POINT, Subresource::cubes(0, 0))),
        Absent::Far,
    ),
    // the environment is filtered outside the graph: `Given::sky`
    source(bind::SKY_CUBE, None, Absent::Black),
    source(
        bind::CAPTURE_CUBES,
        Some((names::CAPTURE_CUBES, Subresource::cubes(0, 0))),
        Absent::Black,
    ),
    source(
        bind::LIGHT_ATLAS,
        Some((names::LIGHT_ATLAS, LAYERS)),
        Absent::White,
    ),
    source(
        bind::SCREEN_LIGHT,
        Some((names::SCREEN_LIGHT, LAYERS)),
        Absent::White,
    ),
    // the decals' resolve makes it
    source(
        bind::SCREEN_BITS,
        Some((decals::PACKED, LAYERS)),
        Absent::NoDecals,
    ),
    source(
        bind::FROXELS,
        Some((names::FROXELS, Subresource::WHOLE)),
        Absent::Clear,
    ),
    source(
        bind::IRRADIANCE_VOLUME,
        Some((names::IRRADIANCE_VOLUME, Subresource::WHOLE)),
        Absent::Clear,
    ),
];

/// The group's records, by binding, and the graph's name of each buffer.
const RECORDS: [(u32, &str); 4] = [
    (bind::LIGHTS, names::LIGHT_RECORDS),
    (bind::CLUSTERS, names::CLUSTERS),
    (bind::LIGHT_SHADOWS, names::LIGHT_SHADOWS),
    (bind::CAPTURES, names::CAPTURES),
];

/// The virtual shadow maps' pools and page table, and the bindings they stand at in a pass that reads the pages
/// ([`Pages`]), in the place of the lights' own maps.
const PAGED: [(u32, &str); 3] = [
    (bind::SHADOW_CASCADES, virtual_shadows::POOLS[0]),
    (bind::SPOT_SHADOWS, virtual_shadows::POOLS[1]),
    (bind::LIGHT_SHADOWS, virtual_shadows::PAGE_TABLE),
];

/// What of the virtual shadow maps' pages a pass reads, in a frame in which a light's shadow is of them ([`made`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pages {
    /// The pages through pools it binds itself, so that the lights with maps of their own keep them (the fog's froxels).
    Apart,
    /// What the masks of its view do not hold, in the places of the maps: the pages in a view that has no masks (a probe's
    /// face, a mirror), and in every view of a frame whose lights have no map of their own.
    Unmasked,
}

/// The bits of [`made`] after the records': the lookups' uniform, and the pools in the maps' places.
const RECEIVERS_BIT: u32 = 1 << (TEXTURES.len() + RECORDS.len());
const PAGES_BIT: u32 = RECEIVERS_BIT << 1;

/// What the modules of the lighting hand the dispatcher for the group and its rows each frame, beside what the graph
/// makes. [`Default`]: none of it.
#[derive(Clone, Copy, Debug, Default)]
pub struct Given<'a> {
    /// The environment, filtered outside the graph.
    pub sky: Option<Sky>,
    /// The records of the reflection probes, the planar probes, the probe volumes and the cookies ([`captures`]), each
    /// kind given by the module that keeps it (tasks D13b, D13c, D13b and D9b): that module's own member of the frame's
    /// state, filled before the colour pass's place in `CORE_FRAME`.
    pub captures: [Records<'a>; captures::KINDS],
    /// Where each lit view's volumetric fog is, by the view's place in the plan ([`volumes`]); shorter: the others
    /// have none.
    pub froxels: &'a [[f32; 4]],
    /// Which channel of the contact shadows' layer is which light's, for the lights' records (`Light.contact`).
    pub contact: Channels,
    /// The clouds' shadow, whose map is a level of [`LightingState::table`]; none: they shade nothing.
    pub clouds: Option<CloudShadow>,
    /// Which local lights the many lights' table holds, in a frame that has it: their records say so, and a pixel the pass
    /// lit leaves them to it (`shaders/lighting/lights.wgsl`).
    pub(super) sampled: Option<fn(&Local) -> bool>,
    /// The views global illumination gathers this frame (none: `u32::MAX`, or no such view): the others' rows have no
    /// layer of it, and their surfaces take the world's probes.
    pub(super) gathered: [u32; global_illumination::VIEWS],
}

/// The textures the group takes of the GPU context's pool (`gpu::TEXTURE_SLOTS`) at most: what it keeps, and one a
/// binding that a pass or a module may fill.
pub(super) const POOL_TEXTURES: usize = 6 + TEXTURES.len();

/// Bytes of the buffer of zeros bound where no records are: at least one record of any of them, and all of `ShadowPages`.
const ZEROS_BYTES: u64 = pages::BYTES as u64;

/// What the group keeps on a device.
#[derive(Clone, Copy, Debug)]
struct Kept {
    epoch: u32,
    layout: BindGroupLayoutId,
    /// `linear_clamp`, `shadow_compare`, `shadow_depth_sampler`.
    samplers: [SamplerId; 3],
    /// By [`TEXTURES`]' place: the table, and each other binding's fallback through the view it declares.
    textures: [PooledTexture; TEXTURES.len()],
    /// Zeros, for the records' bindings.
    zeros: PooledBuffer,
    /// The `Shadows` uniform.
    shadows: PooledBuffer,
}

/// The group's state across frames.
#[derive(Debug)]
pub(super) struct LightingState {
    kept: Option<Kept>,
    /// The rows this frame, [`ROW_STRIDE`] a planned view, and how many bytes of them are used.
    rows: Vec<u8>,
    used: usize,
    /// Their buffer, and its bytes.
    uniform: Option<PooledBuffer>,
    uniform_bytes: u64,
    /// Whether this frame's rows are in the buffer.
    uploaded: bool,
    sky: Option<Sky>,
    /// The pass that writes the local lights and the captures, [`PassId::NONE`] in a frame with neither.
    lists: PassId,
    captures: captures::Captures,
    lights: lights::Lights,
    clusters: clusters::Clusters,
    /// The bytes of the `Shadows` block, and whether they changed since its buffer was written.
    shadows: [u8; SHADOWS_BYTES],
    shadows_dirty: bool,
    /// The light on a lit fog, as the last frame with a view had it ([`LightingState::fog_light`]).
    fog_light: Option<[f32; 3]>,
}

impl Default for LightingState {
    fn default() -> Self {
        LightingState {
            kept: None,
            rows: Vec::new(),
            used: 0,
            uniform: None,
            uniform_bytes: 0,
            uploaded: false,
            sky: None,
            lists: PassId::NONE,
            captures: captures::Captures::default(),
            lights: lights::Lights::default(),
            clusters: clusters::Clusters::default(),
            shadows: [0; SHADOWS_BYTES],
            shadows_dirty: true,
            fog_light: None,
        }
    }
}

impl LightingState {
    /// Group 3's layout on the device last attached; null before the first.
    pub(super) fn layout(&self) -> BindGroupLayoutId {
        self.kept.map_or(BindGroupLayoutId::NULL, |kept| kept.layout)
    }

    /// The texture of the tables (`render_shader::lighting::table`), whose level of the clouds' shadow is the sky's to
    /// write, on the device of `epoch`; none before a first lit pass attached the group there.
    pub(super) fn table(&self, epoch: u32) -> Option<PooledTexture> {
        self.kept.filter(|kept| kept.epoch == epoch).map(|kept| kept.textures[0])
    }

    /// What lights a fog from everywhere alike in the frame before, by a unit of its colour: the suns', the ambient
    /// light's and the environment's mean, without shadow or place (`sky/look.rs` lights the fog of a sky's cube with it).
    pub(super) fn fog_light(&self) -> Option<[f32; 3]> {
        self.fog_light
    }
}

/// What stands at a binding of a shadow map, and of records, that no pass made: a texel nothing is in front of, and zeros.
/// None before [`attach`].
pub(super) fn stand_ins(state: &LightingState) -> Option<(PooledTexture, PooledBuffer)> {
    let far = TEXTURES.iter().position(|texture| texture.binding == bind::SHADOW_CASCADES)?;
    state.kept.map(|kept| (kept.textures[far], kept.zeros))
}

/// The place in the shared dynamic offsets (`scene::offsets`) of the row of the view at place `at` of the plan.
pub(super) const fn offset_index(at: usize) -> u32 {
    at as u32 * ROW_OFFSETS
}

/// Grows the rows to `capacities`. The only place the module allocates.
pub(super) fn reserve(state: &mut LightingState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1) as usize;
    let lights = capacities.lights as usize;
    if fill(&mut state.rows, views * ROW_STRIDE, 0)
        && state.lights.reserve(lights)
        && (capacities.fog_volumes == 0 || state.captures.reserve(views * fog::VIEW_WORDS))
        && (lights == 0 || state.clusters.reserve())
    {
        Status::Ok
    } else {
        Status::MemoryRefused
    }
}

/// Declares the pass that draws the cookies' and the profiles' pictures: before anything that asks where one is
/// ([`setup`], [`each_local`], [`each_world_light`]).
pub(super) fn setup_atlas(state: &mut LightingState, graph: &mut GraphState, frame: &FrameContext) {
    state.lights.atlas.setup(graph, frame);
}

/// Gives `each` the frame's local lights, in the order of their records.
pub(super) fn each_local(state: &LightingState, frame: &FrameContext, each: impl FnMut(&Local)) {
    state.lights.each_local(frame, each);
}

/// Gives `each` the lights the World is lit by, whatever view sees them: the suns, the main one first, then the local lights.
pub(super) fn each_world_light(state: &LightingState, frame: &FrameContext, each: impl FnMut(&WorldLight)) {
    state.lights.each_world_light(frame, each);
}

/// The sides in texels of the lights' atlas, which a cookie's record counts in.
pub(super) fn atlas_size(state: &LightingState) -> [u32; 2] {
    state.lights.atlas_size()
}

/// What the frame's shadow passes give the lights, filled in their own `setup`s, so this frame's.
#[derive(Debug, Clone, Copy)]
pub(super) struct Maps<'a> {
    /// The cascade pass's receiver: the suns' maps.
    pub(super) suns: &'a ShadowsInputs,
    /// The local lights' maps, by light row.
    pub(super) locals: &'a LocalShadowsState,
}

/// Writes the frame's rows, one a view of the plan (`views`, in its order, each drawing where `targets` says), and the
/// `Shadows` block from what the cascade pass gives (`shadows.suns`), and declares the pass that writes the local lights ([`execute`]). Allocates nothing.
pub(super) fn setup(
    state: &mut LightingState,
    views: &[ViewDraws],
    targets: &OwnTargets,
    shadows: Maps<'_>,
    given: Given<'_>,
    graph: &mut GraphState,
    frame: &FrameContext,
) {
    state.sky = given.sky;
    state.uploaded = false;
    let mut block = [0u8; SHADOWS_BYTES];
    pack_shadows(shadows.suns, &mut block);
    if block != state.shadows {
        state.shadows = block;
        state.shadows_dirty = true;
    }
    // what every view shares, then each view's own over it
    let mut row = LightingRow::NONE;
    let settings = &frame.settings;
    let world_fog = fog_values(settings);
    state.lights.pack(&mut row, shadows, &given.contact, given.sampled, frame);
    state.lists = PassId::NONE;
    let [probes, planar, volumes, _] = given.captures;
    state.captures.pack(&mut row, [probes, planar, volumes, state.lights.cookies()]);
    environment::pack(&mut row, given.sky.as_ref());
    clouds::pack(&mut row, given.clouds.as_ref());
    if !views.is_empty() {
        state.fog_light = Some(fog::light(&row));
    }
    fog::pack(&mut row, &world_fog, settings);
    if global_illumination::on(frame) {
        row.counts[0] |= flag::GLOBAL_ILLUMINATION;
    }
    let terms = screen::terms(frame);
    // which of the views the virtual shadow maps' masks were made for, by their places among them
    let mut marked = [u32::MAX; virtual_shadows::VIEWS];
    if frame.served.any() {
        virtual_shadows::marked_views(frame, graph, targets, |place, seen| marked[place] = seen.view as u32);
    }
    state.used = 0;
    for (at, (view, out)) in views.iter().zip(state.rows.chunks_exact_mut(ROW_STRIDE)).enumerate() {
        let mut row = row;
        row.counts[3] = view.view;
        let set = targets.of(view.view);
        let of_set = if set == 0 { 0 } else { OwnTargets::view(set) };
        // the makers were set up before this: a texture is there in the target sets it was made for
        let mut layers = if graph.created_in(names::SCREEN_LIGHT, of_set) { terms } else { ScreenLayers::default() };
        if graph.created_in(decals::PACKED, of_set) {
            layers = layers.bits(BitsLayer::Decals);
        }
        screen::pack(&mut row, layers);
        if !given.gathered.contains(&view.view) {
            [row.screen_indirect[2], row.screen_indirect[3]] = [ABSENT_LAYER; 2];
        }
        if frame.served.any() {
            let place = marked.iter().position(|&marked| marked == view.view);
            let masked = place.filter(|_| virtual_shadows::masks_view(graph, of_set));
            row.screen_shadow[3] = masked.map_or(ABSENT_LAYER, |place| place as i32);
            row.screen_other[3] = virtual_shadows::pixel_width(frame, view.view, view.rect).to_bits() as i32;
            if virtual_shadows::pages_of(graph, of_set) {
                row.counts[0] |= flag::PAGES;
            }
        }
        row.rect = match set {
            0 => view.rect,
            own => {
                let [width, height] = targets.size(own);
                [0, 0, width, height]
            }
        }
        .map(|pixels| pixels as f32);
        clusters::pack(&mut row, view.view, &frame.lights);
        volumes::pack(&mut row, given.froxels.get(at));
        fog::pack_view(&mut row, view.view, frame, &mut state.captures);
        out[..LIGHTING_BYTES].copy_from_slice(row.bytes());
        state.used += ROW_STRIDE;
    }
    // (the views' rows have put their own records behind the captures')
    let (records, clusters) = (state.lights.count(), clusters::bytes(&frame.lights));
    let captures = state.captures.bytes();
    // (no surface: no pass lights anything)
    if (records != 0 || captures != 0) && !graph.surface_size().contains(&0) {
        let mut pass = graph.add_pass(LISTS_PASS);
        for (name, bytes) in [
            (names::LIGHT_RECORDS, records as usize * LIGHT_BYTES),
            (names::CLUSTERS, if records != 0 { clusters } else { 0 }),
            (names::CAPTURES, captures),
        ] {
            if bytes != 0 {
                // of a power of two, so that a light more makes no new buffer
                let size = bytes.next_power_of_two() as u64;
                pass.create_buffer(name, BufferDecl::new(size).persistent()).upload(name);
            }
        }
        state.lists = pass.id();
    }
}

/// The pass of the local lights and the captures, where `run` has it: writes what changed of the lights' records, of the
/// clusters and of the captures' records. Says what the
/// frame leaves out of its lights, once a World.
pub(super) fn execute<D: Device>(
    state: &mut LightingState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    let mut say = |left_out: bool, words: fmt::Arguments<'_>| {
        if left_out {
            frame.frame.results.push_refused_as(Status::BadArgument, "lighting/lights", 0, words);
        }
    };
    say(
        state.lights.left_out,
        format_args!("more than {SUNS} directional lights are on: the main one and the {} brightest others light the World", SUNS - 1),
    );
    say(
        frame.frame.lights.cluster_dropped != 0,
        format_args!("too many point and spot lights overlap on screen: some places are lit by fewer of them"),
    );
    let drawn = state.lights.atlas.execute(run, frame);
    if !drawn.is_ok() || !run.has(state.lists) {
        return drawn;
    }
    let Some(targets) = frame.graph.targets(state.lists) else {
        return Status::Ok;
    };
    let buffers = [names::LIGHT_RECORDS, names::CLUSTERS, names::CAPTURES]
        .map(|name| (targets.buffer(name), frame.graph.history_valid(name)));
    let [(records, records_kept), (clusters, clusters_kept), (captures, captures_kept)] = buffers;
    let device = &mut *frame.device;
    let mut written = Ok(());
    if let Some(buffer) = records {
        written = state.lights.write(device, buffer, records_kept);
    }
    if let (Some(buffer), Ok(())) = (clusters, written) {
        written = state.clusters.write(device, buffer, clusters_kept, &frame.frame.lights);
    }
    if let (Some(buffer), Ok(())) = (captures, written) {
        written = state.captures.write(device, buffer, captures_kept);
    }
    match written {
        Ok(()) => Status::Ok,
        Err(_) => Status::Device,
    }
}

/// Which of the group's textures and records the graph makes this frame for a pass in its view `view`, a bit a place
/// of [`TEXTURES`] and then of [`RECORDS`]: asked before the pass is added ([`declare`]). `pages`: what the pass reads of the
/// virtual shadow maps' pages, whose pools then stand in the places of the cascades and of the spot lights' maps.
pub(super) fn made(graph: &GraphState, view: u16, pages: Pages) -> u32 {
    let textures = TEXTURES.iter().map(|texture| texture.graph.map(|(name, _)| name));
    let records = RECORDS.iter().map(|&(_, name)| Some(name));
    let mut bits = 0;
    for (at, name) in textures.chain(records).enumerate() {
        let found = |name| {
            // a term of a pixel, and the fog before it, is its target set's own; everything else is the frame's
            let shared = !matches!(name, names::SCREEN_LIGHT | names::FROXELS | decals::PACKED);
            graph.created_in(name, view) || (shared && graph.created_in(name, 0))
        };
        if name.is_some_and(found) {
            bits |= 1 << at;
        }
    }
    if graph.created(virtual_shadows::RECEIVERS) {
        bits |= RECEIVERS_BIT;
    }
    if pages == Pages::Unmasked && virtual_shadows::pages_of(graph, view) {
        bits |= PAGES_BIT;
    }
    bits
}

/// What of the pages stands at `binding` in a pass of `made`.
fn paged_at(binding: u32, made: u32) -> Option<&'static str> {
    let held = PAGED.iter().find(|&&(at, _)| at == binding);
    held.filter(|_| made & PAGES_BIT != 0).map(|&(_, name)| name)
}

/// Declares into a lit pass that it reads the frame's textures and records `made` ([`made`]): the read orders their
/// makers before it.
pub(super) fn declare(pass: &mut PassBuilder<'_>, made: u32) {
    for (at, texture) in TEXTURES.iter().enumerate() {
        if let Some(pool) = paged_at(texture.binding, made) {
            pass.sample_at(pool, LAYERS);
        } else if let (Some((name, part)), true) = (texture.graph, made & 1 << at != 0) {
            pass.sample_at(name, part);
        }
    }
    if made & RECEIVERS_BIT != 0 {
        pass.uniform(virtual_shadows::RECEIVERS);
    }
    for (at, &(binding, name)) in RECORDS.iter().enumerate() {
        if let Some(table) = paged_at(binding, made) {
            pass.storage_read(table);
        } else if made & 1 << (TEXTURES.len() + at) != 0 {
            pass.storage_read(name);
        }
    }
}

/// Makes what the group keeps on `frame`'s device, the first time on it: the layout, the samplers, the table and the
/// fallbacks, each written once. The ids of the device before died with it: nothing is destroyed here.
pub(super) fn attach<D: Device>(state: &mut LightingState, frame: &mut CoreFrame<'_, D>) -> Status {
    let epoch = frame.device.epoch();
    if state.kept.is_some_and(|kept| kept.epoch == epoch) {
        return Status::Ok;
    }
    match make(frame, epoch) {
        Ok(kept) => {
            state.kept = Some(kept);
            state.uniform = None;
            state.uniform_bytes = 0;
            state.uploaded = false;
            state.shadows_dirty = true;
            Status::Ok
        }
        Err(_) => Status::Device,
    }
}

fn layout_type(kind: BindingKind) -> BindingType {
    match kind {
        BindingKind::Uniform { min_size, per_view } => BindingType::UniformBuffer {
            dynamic_offset: per_view,
            min_size,
        },
        BindingKind::Records => BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: false,
            min_size: 0,
        },
        BindingKind::Texture { texel, dimension } => BindingType::Texture {
            sample: match texel {
                Texel::Float => TextureSampleType::Float { filterable: true },
                Texel::Depth => TextureSampleType::Depth,
                Texel::Uint => TextureSampleType::Uint,
            },
            dimension: view_dimension(dimension),
            multisampled: false,
        },
        BindingKind::FilteringSampler => BindingType::Sampler(SamplerBinding::Filtering),
        BindingKind::ComparisonSampler => BindingType::Sampler(SamplerBinding::Comparison),
        BindingKind::NonFilteringSampler => BindingType::Sampler(SamplerBinding::NonFiltering),
    }
}

const fn view_dimension(dimension: Dimension) -> TextureViewDimension {
    match dimension {
        Dimension::D2 => TextureViewDimension::D2,
        Dimension::D2Array => TextureViewDimension::D2Array,
        Dimension::Cube => TextureViewDimension::Cube,
        Dimension::CubeArray => TextureViewDimension::CubeArray,
        Dimension::D3 => TextureViewDimension::D3,
    }
}

/// The device's objects, all or none: what was made before a refusal is given back.
fn make<D: Device>(frame: &mut CoreFrame<'_, D>, epoch: u32) -> DeviceResult<Kept> {
    let mut entries = [BindGroupLayoutEntry {
        binding: 0,
        visibility: 0,
        ty: BindingType::Sampler(SamplerBinding::Filtering),
    }; GROUP_LIGHTING_BINDINGS];
    for (out, held) in entries.iter_mut().zip(GROUP_LIGHTING_ENTRIES) {
        *out = BindGroupLayoutEntry {
            binding: held.binding,
            visibility: held.visibility,
            ty: layout_type(held.kind),
        };
    }
    let layout = frame
        .device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "colour/layout/lighting",
            entries: &entries,
        })?;
    let mut samplers = [SamplerId::NULL; 3];
    let mut made = Made::default();
    let result = make_samplers(frame.device, &mut samplers).and_then(|()| made.fill(frame));
    match result {
        Ok((textures, zeros, shadows)) => Ok(Kept {
            epoch,
            layout,
            samplers,
            textures,
            zeros,
            shadows,
        }),
        Err(error) => {
            frame.device.bind_group_layout_destroy(layout);
            for sampler in samplers {
                if !sampler.is_null() {
                    frame.device.sampler_destroy(sampler);
                }
            }
            made.release(frame);
            Err(error)
        }
    }
}

fn make_samplers<D: Device>(device: &mut D, out: &mut [SamplerId; 3]) -> DeviceResult<()> {
    let desc = |label, filter, compare| SamplerDesc {
        label,
        address: [AddressMode::ClampToEdge; 3],
        mag: filter,
        min: filter,
        mip: FilterMode::Nearest,
        compare,
        lod_min: 0.0,
        lod_max: 0.0,
        anisotropy: 1,
    };
    // the one filtering sampler of the group: a cube's roughness and a cookie's distance choose between levels, so it
    // is trilinear over every level; the tables are read at whole levels, Babylon's bilinear
    out[0] = device.sampler_create(&SamplerDesc {
        mip: FilterMode::Linear,
        lod_max: 32.0,
        ..desc("colour/lighting/linear", FilterMode::Linear, None)
    })?;
    // Babylon's shadow map sampler with its comparison on
    out[1] = device.sampler_create(&desc(
        "colour/shadows/compare",
        FilterMode::Linear,
        Some(CompareFunction::Less),
    ))?;
    out[2] = device.sampler_create(&desc("colour/shadows/depth", FilterMode::Nearest, None))?;
    Ok(())
}

/// The textures and buffers made so far on a device, to be given back when a later one is refused.
#[derive(Default)]
struct Made {
    textures: [Option<PooledTexture>; 6],
    buffers: [Option<PooledBuffer>; 2],
}

/// The places of [`Made::textures`].
const TABLE: usize = 0;
const FAR: usize = 1;
const BLACK: usize = 2;
const WHITE: usize = 3;
const NO_DECALS: usize = 4;
const CLEAR: usize = 5;

impl Made {
    fn release<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        for texture in self.textures.iter_mut().filter_map(Option::take) {
            frame.gpu.texture_release(texture);
        }
        for buffer in self.buffers.iter_mut().filter_map(Option::take) {
            frame.gpu.buffer_release(buffer);
        }
    }

    /// One fallback, a texel a layer, written once.
    fn texture<D: Device>(
        &mut self,
        frame: &mut CoreFrame<'_, D>,
        at: usize,
        feature: &str,
        spec: TextureSpec,
        texels: &[u8],
    ) -> DeviceResult<()> {
        // (a kernel of the sky's writes the clouds' shadow into the table's first level; the BRDF is another)
        let (mip, kernel) = if at == TABLE { (table::BRDF, texture_usage::STORAGE_BINDING) } else { (0, 0) };
        let spec = TextureSpec {
            usage: texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST | kernel,
            ..spec
        };
        let label = Label::new(PASS, feature, if at == TABLE { "scene" } else { "none" });
        let texture = frame.gpu.texture(frame.device, label, &spec)?;
        self.textures[at] = Some(texture);
        let layers = spec.depth_or_layers.max(1);
        frame.device.texture_write(
            texture.texture,
            &TextureWrite {
                mip,
                origin: [0; 3],
                size: [spec.width >> mip, spec.height >> mip, layers],
                bytes_per_row: texels.len() as u32 / ((spec.height >> mip) * layers),
                rows_per_image: spec.height >> mip,
            },
            texels,
        )
    }

    #[allow(clippy::type_complexity)]
    fn fill<D: Device>(
        &mut self,
        frame: &mut CoreFrame<'_, D>,
    ) -> DeviceResult<([PooledTexture; TEXTURES.len()], PooledBuffer, PooledBuffer)> {
        self.texture(
            frame,
            TABLE,
            "brdf",
            TextureSpec {
                width: table::SIDE,
                height: table::SIDE,
                mip_levels: table::LEVELS,
                format: TextureFormat::Rgba16Float,
                ..TextureSpec::default()
            },
            brdf::DATA,
        )?;
        let made = self.textures[TABLE].ok_or(DeviceError::BadHandle)?;
        let areas = TextureWrite {
            mip: area_tables::MIP,
            origin: [0; 3],
            size: [area_tables::WIDTH, area_tables::HEIGHT, 1],
            bytes_per_row: area_tables::BYTES_PER_ROW,
            rows_per_image: area_tables::HEIGHT,
        };
        frame.device.texture_write(made.texture, &areas, &area_tables::DATA)?;
        let texel = |format, layers| TextureSpec {
            width: 1,
            height: 1,
            depth_or_layers: layers,
            format,
            ..TextureSpec::default()
        };
        let volume = TextureSpec {
            dimension: TextureDimension::D3,
            ..texel(TextureFormat::Rgba16Float, 1)
        };
        // `Depth16Unorm`: the one depth format the queue writes (WebGPU: `depth32float` is no copy destination). Six
        // layers, a cube's faces, which the 2D arrays read as layers.
        let far = texel(TextureFormat::Depth16Unorm, 6);
        self.texture(frame, FAR, "shadows", far, &[0xFF; 12])?;
        let black = texel(TextureFormat::Rgba16Float, 6);
        self.texture(frame, BLACK, "black", black, &[0; 48])?;
        let white = texel(TextureFormat::Rgba8Unorm, 2);
        self.texture(frame, WHITE, "white", white, &[0xFF; 8])?;
        let mut neutral = [0; 32];
        for (out, word) in neutral.chunks_exact_mut(4).zip(decals::NEUTRAL.iter().cycle()) {
            out.copy_from_slice(&word.to_le_bytes());
        }
        let bits = texel(TextureFormat::Rgba32Uint, 2);
        self.texture(frame, NO_DECALS, "bits", bits, &neutral)?;
        // 1 as a half float: 0x3C00
        self.texture(frame, CLEAR, "air", volume, &[0, 0, 0, 0, 0, 0, 0, 0x3C])?;

        let Some(table) = self.textures[TABLE] else {
            return Err(DeviceError::BadHandle);
        };
        let mut textures = [table; TEXTURES.len()];
        for (out, source) in textures.iter_mut().zip(&TEXTURES) {
            let at = match source.absent {
                Absent::Table => TABLE,
                Absent::Far => FAR,
                Absent::Black => BLACK,
                Absent::White => WHITE,
                Absent::NoDecals => NO_DECALS,
                Absent::Clear => CLEAR,
            };
            let texture = self.textures[at].unwrap_or(table);
            *out = seen_as(frame, &texture, source.binding)?;
        }
        let mut buffer = |place: usize, feature, view, bytes, usage| {
            let label = Label::new(PASS, feature, view);
            let made = frame.gpu.buffer(frame.device, label, bytes, usage)?;
            self.buffers[place] = Some(made);
            Ok(made)
        };
        // a buffer is made of zeros (WebGPU's rule): nothing writes this one
        let zeros = buffer(0, "records", "none", ZEROS_BYTES, buffer_usage::STORAGE | buffer_usage::UNIFORM)?;
        let shadows = buffer(
            1,
            "shadows",
            "scene",
            SHADOWS_BYTES as u64,
            buffer_usage::UNIFORM | buffer_usage::COPY_DST,
        )?;
        Ok((textures, zeros, shadows))
    }
}

/// A fallback through the view its binding declares: a cube of its six layers, or its whole view.
fn seen_as<D: Device>(
    frame: &mut CoreFrame<'_, D>,
    texture: &PooledTexture,
    binding: u32,
) -> DeviceResult<PooledTexture> {
    let BindingKind::Texture { dimension, .. } = GROUP_LIGHTING_ENTRIES[binding as usize].kind
    else {
        return Ok(*texture);
    };
    let (Dimension::Cube | Dimension::CubeArray) = dimension else {
        return Ok(*texture);
    };
    frame.gpu.texture_view(
        frame.device,
        texture,
        Label::new(PASS, "lighting", "none"),
        &ViewSpec {
            dimension: view_dimension(dimension),
            base_layer: 0,
            layer_count: 6,
            base_mip: 0,
            mip_count: 1,
        },
    )
}

/// The frame's rows and `Shadows` block on the device, once a frame.
fn upload<D: Device>(
    state: &mut LightingState,
    kept: &Kept,
    frame: &mut CoreFrame<'_, D>,
) -> Option<PooledBuffer> {
    let bytes = state.rows.len() as u64;
    let uniform = match state.uniform {
        Some(held) if state.uniform_bytes >= bytes => held,
        held => {
            if let Some(held) = held {
                frame.gpu.buffer_release(held);
            }
            state.uniform = None;
            let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
            let label = Label::new(PASS, "lighting", "scene");
            let made = frame.gpu.buffer(frame.device, label, bytes, usage).ok()?;
            state.uniform = Some(made);
            state.uniform_bytes = bytes;
            state.uploaded = false;
            made
        }
    };
    if !state.uploaded {
        let rows = &state.rows[..state.used];
        frame.device.buffer_write(uniform.id, 0, rows).ok()?;
        state.uploaded = true;
    }
    if state.shadows_dirty {
        let block = &state.shadows;
        frame.device.buffer_write(kept.shadows.id, 0, block).ok()?;
        state.shadows_dirty = false;
    }
    Some(uniform)
}

/// Group 3 for the lit pass `pass`: this frame's rows, and every texture and buffer the pass read ([`declare`]) or its
/// stand-in. `None` when the device refused something, or before [`attach`]. The same frame's passes share one group
/// where they sample the same textures.
pub(super) fn group<D: Device>(
    state: &mut LightingState,
    frame: &mut CoreFrame<'_, D>,
    pass: PassId,
) -> Option<BindGroupId> {
    let kept = state.kept?;
    let uniform = upload(state, &kept, frame)?;
    // a texture as an entry holds it: its view, and the generation that steps when the view is another's
    let seen = |texture: PooledTexture| (texture.view, texture.generation);
    let mut textures = kept.textures.map(seen);
    for (out, source) in textures.iter_mut().zip(&TEXTURES) {
        // (a pass that has a pool in a map's place declared no read of that map: `declare`)
        let names = source.graph.map(|(name, _)| name).into_iter().chain(paged_at(source.binding, PAGES_BIT));
        let graph = frame.graph.targets(pass).and_then(|targets| names.into_iter().find_map(|name| targets.read(name)));
        let given = match source.binding {
            bind::SKY_CUBE => state.sky.map(|sky| sky.cube),
            _ => None,
        };
        if let Some(texture) = graph.map(seen).or(given) {
            *out = texture;
        }
    }
    let [linear, compare, depth] = kept.samplers;
    let buffer = |held: PooledBuffer, size: u64| {
        let resource = BindingResource::Buffer {
            buffer: held.id,
            offset: 0,
            size,
        };
        (resource, held.generation)
    };
    // (the samplers are made once a device: the epoch steps with the device)
    let sampler = |sampler| (BindingResource::Sampler(sampler), kept.epoch);
    let zeros = buffer(kept.zeros, ZEROS_BYTES);
    let targets = frame.graph.targets(pass);
    let mut records = RECORDS.iter().map(|&(binding, name)| {
        // whole: 0 is to the buffer's end
        let mut names = [name].into_iter().chain(paged_at(binding, PAGES_BIT));
        let made = targets.as_ref().and_then(|targets| names.find_map(|name| targets.buffer(name)));
        made.map_or(zeros, |made| buffer(made, 0))
    });
    let mut entries = [BindEntry {
        binding: 0,
        resource: zeros.0,
        generation: zeros.1,
    }; GROUP_LIGHTING_BINDINGS];
    let mut texture = textures.iter();
    for (entry, held) in entries.iter_mut().zip(GROUP_LIGHTING_ENTRIES) {
        let (resource, generation) = match held.binding {
            bind::LIGHTING => buffer(uniform, LIGHTING_BYTES as u64),
            bind::SHADOWS => buffer(kept.shadows, SHADOWS_BYTES as u64),
            bind::LINEAR_CLAMP => sampler(linear),
            bind::SHADOW_COMPARE => sampler(compare),
            bind::SHADOW_DEPTH_SAMPLER => sampler(depth),
            bind::LIGHTS | bind::CLUSTERS | bind::LIGHT_SHADOWS | bind::CAPTURES => records.next()?,
            bind::SHADOW_PAGES => {
                let made = targets.as_ref().and_then(|targets| targets.buffer(virtual_shadows::RECEIVERS));
                buffer(made.unwrap_or(kept.zeros), pages::BYTES as u64)
            }
            _ => {
                let &(view, generation) = texture.next()?;
                (BindingResource::TextureView(view), generation)
            }
        };
        *entry = BindEntry {
            binding: held.binding,
            resource,
            generation,
        };
    }
    let label = Label::new(PASS, "lighting", "scene");
    frame
        .gpu
        .bind_group(frame.device, label, kept.layout, &entries)
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_textures_are_the_layouts_in_its_order_each_seen_as_its_binding_declares() {
        let mut textures = TEXTURES.iter();
        for entry in GROUP_LIGHTING_ENTRIES {
            let BindingKind::Texture { dimension, .. } = entry.kind else {
                continue;
            };
            let source = textures.next().expect("a source a texture");
            assert_eq!(source.binding, entry.binding);
            let Some((name, part)) = source.graph else {
                continue;
            };
            // a whole view is a volume's: a layered texture says how its layers are read, whatever their count
            let read = part.dimension.unwrap_or(TextureViewDimension::D3);
            assert_eq!(read, view_dimension(dimension), "{name}");
        }
        assert!(textures.next().is_none());
        let records = GROUP_LIGHTING_ENTRIES.iter().filter(|entry| entry.kind == BindingKind::Records);
        assert!(records.map(|entry| entry.binding).eq(RECORDS.map(|(binding, _)| binding)));
    }
}
