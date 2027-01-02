//! Global illumination (CM4, task D8c3; ADR 0784, Unreal's Lumen): the light that reaches a surface from the World round
//! it, traced through the distance field. The kernels are generated from `src/engine/render/gi/`
//! (`crate::kernels::gi`); this module runs them.
//!
//! **Two halves.** The **World's** ([`world`]): voxels round the eye that hold the light on the surfaces in them, and
//! world probes that gather it from everywhere, both over clipmaps that move with the eye. And a **view's**
//! ([`views`], [`turn`]): probes on the screen whose rays find the lit voxels, the light of the frame before or the
//! world's probes, and rays for what a smooth surface mirrors; both are held over frames. A tier may have the first
//! alone ([`rules`]).
//!
//! **Which surface is lit by what.** An opaque surface takes the two layers [`lay`] leaves, where a texel says that its
//! pixel was gathered: the light from everywhere in place of the environment's, the probe volumes' and the lightmap's,
//! and the mirrored light in place of the environment's and the reflection probes'. What no view's half lights (a
//! blended surface, a mirror's picture, a probe's face, the fog, a tier without that half) reads the world's probes as
//! probe volumes ([`GlobalIllumination::volumes`]), and the environment past the last of them. Until the world's probes
//! have all been traced once ([`GlobalIllumination::shown`]) every surface is lit as one without the module is.
//!
//! **A frame** ([`prepare`], [`setup`] in the colour pass's place in `CORE_FRAME`, [`setup_keep`] in the tone map's):
//!
//! | Pass | When it runs | What |
//! |---|---|---|
//! | `giWorld` | as `PassKind::Gi`, after the field's merge | the voxels' light and the world's probes |
//! | `giVolumes` | then | their copy into the texture the surfaces read probe volumes of |
//! | `giGather` | as `PassKind::GiReflections` | the views' light |
//! | `giLay` | then, a target set | the two layers a lit surface reads |
//! | `giColour` | over the finished light, before the fog | what the next frame's rays find on the screen |
//!
//! **It follows the field.** What a voxel's faces are of is found as its brick merges, so a merge nobody followed leaves
//! them wrong: where the module begins over a field that has run, or misses a merge, it has every brick merged again
//! ([`Told::anew`]), once.
//!
//! A World whose tier has it off declares nothing and is told nothing. Light is in the core's units and not exposed, in
//! and out. In a frame where nothing moves it writes its schedule and the parameters that hold the frame's number, and
//! nothing else.
//!
//! The picture waits for none of its pipelines: they are made once no other is waited for.
//!
//! **The key** (`keys::Pass::GlobalIllumination`'s range): the kernels' numbers in [`chains`], then [`lay`]'s.

mod chains;
mod lay;
mod rows;
pub mod rules;
pub mod turn;
mod views;
pub mod world;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::{Capacities, Status, View};
use render_device::{
    texture_usage, ComputePipelineDesc, Device, DeviceResult, RenderPipelineDesc, ShaderId, TextureFormat,
    TextureRegion, TextureRegionCopy, TextureViewDimension,
};

use super::distance_field::clipmap::CLIPMAPS;
use super::distance_field::{Merge, Told};
use super::kinds::{Run, Setup};
use super::lighting::{self, LightingState, Sent};
use super::kinds::screen_pass::{block, BLOCK_WORDS};
use super::scene::{bytes_of, room, OwnTargets};
use super::CoreFrame;
use crate::gpu::{GpuContext, Label, PooledTexture, TextureSpec, ViewSpec};
use crate::graph::spec::{ChainArgs, ChainRoom, ChainRun, GivenTexture, PassSpec, Repeat, GIVEN_TEXTURES_MOST};
use crate::graph::{names, Access, PassId, PassKind, PassWork, Subresource};
use crate::kernels::gi as kernels;
use crate::lights::probe::{Place, Volume};
use crate::lights::volumes::eye;
use crate::pipeline::keys;
use crate::FrameContext;

use chains::{Creates, RUNS};
use lay::Lay;
use rules::{Gather, Rules};
use turn::{Step, COLOUR_LEVELS, STEPS};
use views::{Lit, Views};
pub(super) use views::VIEWS;
use world::{Groups, Sky, World};

/// The graph passes a frame declares beside one a target set.
pub(super) const PASSES: usize = 4;
/// A view's textures grow by this many pixels a side, so that a window that is dragged wider makes no new ones a pixel.
const STEP: u32 = 64;
/// The frames the views need less than half of the textures' pixels before smaller ones are made.
const PATIENCE: u32 = 120;
/// The least rows of the colours' and of the lights' buffers, which hold a power of two of them.
const COLOUR_ROWS: u32 = 256;
const LIGHT_ROWS: u32 = 64;
/// The views whose sides say which probes are read; with more every probe may be.
const READERS: usize = kernels::layout::GI_READER_VIEWS as usize;
/// The kernels of the World, in the order of their groups.
const OF_WORLD: usize = chains::WORLD.len();
const LEVELS: usize = COLOUR_LEVELS as usize;
/// The levels of the sky's cube past the one a probe's ray reads (`gi/world.ts`): eight texels a side.
const SKY_LEVELS: f32 = 3.0;
/// How far off its surface the probes are asked for it, of the way between two.
const BIAS: f32 = 0.3;

/// Each clipmap's first probe, metres from the render origin, and the way between two.
type Probes = [([f32; 3], f32); CLIPMAPS];

/// Whether the frame has the module, whatever of it runs.
pub(super) fn on(frame: &FrameContext) -> bool {
    rules::of(frame).is_some()
}

/// Whether the frame's views are gathered: they have the layers a surface reads, whatever they hold.
pub(super) fn asked(frame: &FrameContext) -> bool {
    rules::of(frame).is_some_and(|rules| rules.gather.is_some())
}

/// The graph passes the module adds at most in a frame with `sets` own target sets.
pub(super) fn passes_wanted(frame: &FrameContext, sets: usize) -> usize {
    if on(frame) { PASSES + 1 + sets } else { 0 }
}

/// What the frame does for the World.
#[derive(Clone, Copy, Debug)]
struct Plan {
    merge: Merge,
    /// The merges that ran before it.
    before: u32,
}

/// The state across frames.
#[derive(Debug, Default)]
pub(super) struct GlobalIllumination {
    /// The frame's rules; none: it is off.
    rules: Option<Rules>,
    epoch: u32,
    /// The render origin what it keeps is of, and the main view's eye.
    origin: [f64; 3],
    eye: Option<[f64; 3]>,
    /// A frame's number, from 1: the phase of everything that takes turns.
    number: u32,
    world: World,
    colours: rows::Colours,
    lights: rows::Lights,
    views: Views,
    /// Nothing of the frame before holds: each probe is traced from nothing.
    begin: bool,
    /// Every colour is read from the table again.
    anew: bool,
    /// The merges that ran by the last one whose surfaces it found.
    followed: Option<u32>,
    /// Every probe was traced once since it began, and where those that were last copied stand.
    shown: bool,
    published: Option<Probes>,
    plan: Option<Plan>,
    /// What the frame's chains make; none in a frame without any.
    creates: Option<Creates>,
    /// The rows the colours' and the lights' buffers have, and the pixels a view's textures have room for; and for how
    /// many frames the views needed much less.
    rows: [u32; 2],
    size: [u32; 2],
    small: u32,
    /// A cube of nothing, for a World without a sky.
    no_sky: Option<(PooledTexture, PooledTexture)>,
    of_world: ChainRun,
    copies: PassId,
    of_views: ChainRun,
    of_colour: ChainRun,
    /// The blocks of the colours' levels, and what of them is on the device.
    levels: Vec<u32>,
    levels_sent: Sent,
    lay: Lay,
}

/// Room for the frame's most of what is known of it here.
pub(super) fn reserve(state: &mut GlobalIllumination, capacities: &Capacities) -> Status {
    let creates = Creates::of(&kernels::TIERS[0], 1, 1, [1; 2], true);
    let most = |repeats: usize, views: usize| ChainRoom { repeats, runs: repeats, views };
    let whole = state.lights.reserve(capacities.lights as usize)
        && state.lay.reserve()
        && room(&mut state.levels, VIEWS * LEVELS * BLOCK_WORDS)
        && state.levels_sent.reserve(VIEWS * LEVELS * BLOCK_WORDS)
        && state.of_world.reserve(&chains::world(Some(&creates)), &most(OF_WORLD, 0), 0)
        && state.of_views.reserve(&chains::view(Some(&creates)), &most(RUNS, VIEWS), 0)
        && state.of_colour.reserve(&chains::keep(), &most(VIEWS * LEVELS, 0), 0);
    if whole { Status::Ok } else { Status::MemoryRefused }
}

/// What the frame has of it and what of the frame before holds: once a frame, before the captures' `prepare`.
pub(super) fn prepare<D: Device>(
    state: &mut GlobalIllumination,
    frame: &FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) {
    if core::mem::replace(&mut state.epoch, device.epoch()) != device.epoch() {
        // (the pool forgot the old device's textures itself)
        state.no_sky = None;
        state.restart();
    }
    let Some(rules) = rules::of(frame) else {
        return state.stop(gpu);
    };
    let before = state.rules.replace(rules);
    if before.map(|before| before.world) != Some(rules.world) {
        if !state.world.start(rules.world) {
            return state.stop(gpu);
        }
        state.restart();
    } else if before.map(|before| before.gather) != Some(rules.gather) {
        state.views.forget();
    }
    let by: [f64; 3] = core::array::from_fn(|a| frame.settings.render_origin[a] - state.origin[a]);
    state.origin = frame.settings.render_origin;
    if frame.scene.new_page {
        state.restart();
    } else if by != [0.0; 3] {
        state.world.rebase(by);
        for (first, _) in state.published.iter_mut().flatten() {
            *first = core::array::from_fn(|a| (f64::from(first[a]) - by[a]) as f32);
        }
    }
    let views = frame.scene.views();
    // SAFETY: after the plan nothing writes the views until the next frame begins.
    let (flags, matrices) = unsafe { (views.column(View::flags), views.column(View::view_matrix)) };
    let count = usize::from(frame.settings.view_count).min(flags.len());
    let main = crate::lod::main_view(&flags[..count]).map(|main| eye(&matrices[main]));
    state.eye = main.filter(|eye| eye.iter().all(|metres| metres.is_finite()));
    if state.no_sky.is_none() {
        // (a refusal is the device's to say; the chains wait)
        state.no_sky = no_sky(gpu, device).ok();
    }
}

/// A cube of one black texel a face: the texture, and it as a cube.
fn no_sky<D: Device>(gpu: &mut GpuContext, device: &mut D) -> DeviceResult<(PooledTexture, PooledTexture)> {
    let label = Label::new("globalIllumination", "sky", "none");
    let spec = TextureSpec {
        width: 1,
        height: 1,
        depth_or_layers: 6,
        format: TextureFormat::Rgba16Float,
        usage: texture_usage::TEXTURE_BINDING,
        ..TextureSpec::default()
    };
    let texture = gpu.texture_new(device, label, &spec)?;
    let cube = ViewSpec {
        dimension: TextureViewDimension::Cube,
        base_layer: 0,
        layer_count: 6,
        base_mip: 0,
        mip_count: 1,
    };
    Ok((texture, gpu.texture_view(device, &texture, label, &cube)?))
}

impl GlobalIllumination {
    /// Nothing that it keeps holds from here on.
    fn restart(&mut self) {
        (self.begin, self.anew, self.shown) = (true, true, false);
        (self.followed, self.published) = (None, None);
        self.views.forget();
    }

    fn stop(&mut self, gpu: &mut GpuContext) {
        if self.rules.take().is_some() {
            self.restart();
            self.views.clear();
            (self.size, self.small, self.rows) = ([0; 2], 0, [0; 2]);
        }
        if let Some((texture, _)) = self.no_sky.take() {
            gpu.texture_release(texture);
        }
    }

    /// The grid of a clipmap of its probes while it is on: room for [`CLIPMAPS`] probe volumes of as many is to be in
    /// the volumes' texture.
    pub(super) fn grid(&self) -> Option<[u32; 3]> {
        self.rules.map(|rules| rules.world.probe_grid)
    }

    /// The world's probes as probe volumes, the finest first, from [`setup`] on; none until each has been traced.
    pub(super) fn volumes(&self) -> Option<[Volume; CLIPMAPS]> {
        let (grid, probes) = (self.grid()?, self.published.filter(|_| self.shown)?);
        let now = self.plan.and(self.eye).map(|eye| self.probes(eye)).unwrap_or(probes);
        Some(now.map(|(first, spacing)| {
            let extent = grid.map(|probes| (probes - 1) as f32 * spacing / 2.0);
            Volume {
                row: 0,
                place: Place {
                    centre: core::array::from_fn(|a| first[a] + extent[a]),
                    extent,
                    rotation: [0.0, 0.0, 0.0, 1.0],
                },
                // (a clipmap is left for the next over the width of a cell)
                blend: spacing,
                intensity: 1.0,
                bias: BIAS * spacing,
                probes: grid,
            }
        }))
    }

    /// The rows of the views this frame gathers, from [`setup`] on; `u32::MAX` past the last.
    pub(super) fn gathered(&self) -> [u32; VIEWS] {
        let mut rows = [u32::MAX; VIEWS];
        if self.shown && self.of_views.pass() != PassId::NONE && self.of_views.refusal().is_none() {
            rows.iter_mut().zip(self.views.lit()).for_each(|(row, view)| *row = view.row as u32);
        }
        rows
    }

    fn probes(&self, eye: [f64; 3]) -> Probes {
        core::array::from_fn(|k| self.world.probes_about(k, eye))
    }

    fn idle(&mut self) {
        (self.plan, self.creates) = (None, None);
        self.copies = PassId::NONE;
        self.of_world.idle();
        self.of_views.idle();
        self.of_colour.idle();
        self.lay.idle();
    }

    /// Sizes the views' textures for the frame's.
    fn size(&mut self) {
        let need = self.views.lit().map(Lit::size).fold([0; 2], |[a, b], [width, height]| [a.max(width), b.max(height)]);
        let need = need.map(|side| side.next_multiple_of(STEP));
        let pixels = |[width, height]: [u32; 2]| u64::from(width) * u64::from(height);
        let grown = [self.size[0].max(need[0]), self.size[1].max(need[1])];
        self.small = if grown == self.size && pixels(need) * 2 < pixels(self.size) { self.small + 1 } else { 0 };
        self.size = if self.small > PATIENCE { need } else { grown };
    }
}

/// Declares the frame's passes, after the field's and before the first surface that is lit. `sky`: the environment.
/// Allocates nothing unless the field's table grew.
pub(super) fn setup(
    state: &mut GlobalIllumination,
    lights: &LightingState,
    sky: Option<&lighting::Sky>,
    targets: &OwnTargets,
    setup: &mut Setup<'_>,
) {
    state.idle();
    let Some(rules) = state.rules else { return };
    match rules.gather {
        Some(_) => state.views.plan(setup.frame, setup.graph, targets),
        None => state.views.clear(),
    }
    let field = setup.frame.field.get();
    if let (Some(eye), Some(merge)) = (state.eye, field.merge) {
        let sky = sky.filter(|sky| sky.light.turn[2] > 0.0);
        let cube = sky.map(|sky| sky.cube).or(state.no_sky.map(|(_, cube)| (cube.view, cube.generation)));
        let textures = textures(&field, cube);
        let whole = state.take_rows(lights, setup.frame);
        if whole {
            state.plan_world(eye, Plan { merge, before: field.merges }, sky, &textures, &rules, setup);
        }
        let any = state.views.lit().next().is_some();
        if let (Some(gather), Some(_), true) = (rules.gather, state.plan, any) {
            state.plan_views(&gather, &textures, setup);
        }
    }
    let Some(gather) = rules.gather else { return };
    let ready = state.lay.ready(setup.frame, setup.pipelines);
    let lit = ready && state.of_views.pass() != PassId::NONE && state.of_views.refusal().is_none();
    let pictures = |view: &Lit| {
        [
            if view.turn.bilateral { chains::DIFFUSE_FILTERED } else { chains::DIFFUSE },
            if gather.reflections.is_some() { chains::SPECULAR_FILTERED } else { chains::SPECULAR },
        ]
    };
    state.lay.declare(&state.views, lit, pictures, targets, setup.graph, setup.frame);
}

/// The textures the kernels are given: the pages of the field's atlas, and the sky.
fn textures(field: &Told, cube: Option<(render_device::TextureViewId, u32)>) -> [GivenTexture; GIVEN_TEXTURES_MOST] {
    let mut out = [GivenTexture::default(); GIVEN_TEXTURES_MOST];
    for (out, page) in out.iter_mut().zip(field.pages) {
        *out = page;
    }
    if let Some((view, generation)) = cube {
        out[chains::SKY] = GivenTexture { view, generation };
    }
    out
}

impl GlobalIllumination {
    /// What the World is made of and lit by this frame. False when there is no memory for it.
    fn take_rows(&mut self, lights: &LightingState, frame: &FrameContext) -> bool {
        if !self.colours.follow(&frame.scene, self.anew) {
            return false;
        }
        self.anew = false;
        self.lights.begin();
        let atlas = lighting::atlas_size(lights);
        lighting::each_world_light(lights, frame, |light| self.lights.add(light, atlas));
        let rows = |held: u32, need: u32, least: u32| held.max(need.next_power_of_two()).max(least);
        self.rows = [
            rows(self.rows[0], self.colours.rows(), COLOUR_ROWS),
            rows(self.rows[1], self.lights.count(), LIGHT_ROWS),
        ];
        true
    }

    fn plan_world(
        &mut self,
        eye: [f64; 3],
        plan: Plan,
        sky: Option<&lighting::Sky>,
        textures: &[GivenTexture],
        rules: &Rules,
        setup: &mut Setup<'_>,
    ) {
        self.size();
        let reflections = rules.gather.is_some_and(|gather| gather.reflections.is_some());
        let creates = Creates::of(rules.tier, self.rows[0], self.rows[1], self.size.map(|side| side.max(1)), reflections);
        self.number = self.number.wrapping_add(1).max(1);
        let (planes, count) = readers(setup.frame);
        let groups = self.world.plan(&world::Frame {
            eye,
            cut: self.begin,
            number: self.number,
            field: Some(&plan.merge.corners),
            bricks: plan.merge.bricks,
            lights: self.lights.count(),
            lights_changed: self.begin || self.lights.changed(),
            sun: self.lights.sun(),
            sky: sky.map_or(Sky::default(), |sky| Sky {
                intensity: sky.light.turn[2],
                mip: (libm::log2f(sky.light.turn[3].max(1.0)) - SKY_LEVELS).max(0.0),
                turn: [sky.light.turn[0], sky.light.turn[1]],
            }),
            readers: (count <= READERS).then(|| &planes[..count.min(READERS)]),
        });
        let Groups { light_grid, voxel_surface, voxel_light, probe_trace, probe_publish } = groups;
        let repeats = [light_grid, voxel_surface, voxel_light, probe_trace, probe_publish]
            .map(|count| Repeat { size: chains::fold(count), ..Repeat::ONCE });
        let args = args(&repeats, &[], textures);
        let mut links = [NO_LINK; RUNS];
        let args = ChainArgs { links: chains::links(&repeats, OF_WORLD, &mut links), ..args };
        if self.of_world.setup(&chains::world(Some(&creates)), setup, &args) != Status::Ok {
            return;
        }
        chains::defer(&chains::WORLD, setup.pipelines);
        (self.plan, self.creates) = (Some(plan), Some(creates));
        if setup.graph.created(names::IRRADIANCE_VOLUME) {
            let mut pass = setup.graph.add_pass("giVolumes");
            // (a copy pass of the graph's copies whole layers, of which a volume has none: this one's copies of regions
            // are its own, and it says what it reads and writes)
            pass.kind(PassKind::Gi).work(PassWork::Compute);
            for name in chains::VOLUMES {
                pass.access(name, Access::Sampled);
            }
            pass.access_at(names::IRRADIANCE_VOLUME, Access::StorageWrite, Subresource::WHOLE);
            self.copies = pass.id();
        }
    }

    fn plan_views(&mut self, gather: &Gather, textures: &[GivenTexture], setup: &mut Setup<'_>) {
        let (mut repeats, mut of, mut count) = ([Repeat::ONCE; RUNS], [0; VIEWS], 0);
        for view in self.views.lit() {
            of[count] = view.view;
            for (step, repeat) in repeats[count * STEPS..][..STEPS].iter_mut().enumerate() {
                let size = view.turn.groups(Step::ALL[step], view.size(), gather);
                *repeat = Repeat { view: view.view, size, ..Repeat::ONCE };
            }
            count += 1;
        }
        let repeats = &repeats[..count * STEPS];
        let mut links = [NO_LINK; RUNS];
        let links = chains::links(repeats, STEPS, &mut links);
        let args = ChainArgs { links, ..args(repeats, &of[..count], textures) };
        self.of_views.setup(&chains::view(self.creates.as_ref()), setup, &args);
        chains::defer(&chains::OF_VIEW, setup.pipelines);
    }
}

const NO_LINK: crate::graph::spec::Link<'static> = crate::graph::spec::Link { kernels: &[], repeat: 0 };

fn args<'a>(repeats: &'a [Repeat], views: &'a [u16], textures: &'a [GivenTexture]) -> ChainArgs<'a> {
    ChainArgs { repeats, links: &[], views, rows: Default::default(), given: &[], textures }
}

/// The side planes of the frame's views, any of which may read a probe; and how many views there are.
fn readers(frame: &FrameContext) -> ([[[f32; 4]; 4]; READERS], usize) {
    let views = frame.scene.views();
    // SAFETY: after the plan nothing writes the views until the next frame begins.
    let planes = unsafe { views.column(View::planes) };
    let count = usize::from(frame.settings.view_count).min(planes.len());
    let mut out = [[[0.0; 4]; 4]; READERS];
    for (out, planes) in out.iter_mut().zip(&planes[..count]) {
        // (the near and the far plane come first)
        *out = core::array::from_fn(|side| core::array::from_fn(|at| planes[4 * (2 + side) + at]));
    }
    (out, count)
}

/// Declares the keeping of the views' finished light for the next frame, after every pass that lights an opaque surface
/// and before the fog's. Allocates nothing.
pub(super) fn setup_keep(state: &mut GlobalIllumination, setup: &mut Setup<'_>) {
    if state.of_views.pass() == PassId::NONE || state.of_views.refusal().is_some() {
        return;
    }
    let (mut repeats, mut count) = ([Repeat::ONCE; VIEWS * LEVELS], 0);
    state.levels.clear();
    for view in state.views.lit() {
        let [x, y] = view.origin();
        let (mut source, mut size) = (view.size(), view.size());
        for level in 0..LEVELS {
            if level > 0 {
                (source, size) = (size, size.map(|side| side.div_ceil(2)));
            }
            block(&mut state.levels, &[size[0], size[1], source[0], source[1], x, y]);
            repeats[count] = Repeat { view: view.view, size: size.map(|side| side.div_ceil(8)), ..Repeat::ONCE };
            count += 1;
        }
    }
    let mut links = [NO_LINK; RUNS];
    let links = chains::links(&repeats[..count], LEVELS, &mut links);
    let args = ChainArgs { links, ..args(&repeats[..count], &[], &[]) };
    state.of_colour.setup(&chains::keep(), setup, &args);
    chains::defer(&chains::COLOURS, setup.pipelines);
}

/// Performs the passes of `run` that are the module's, [`setup_keep`]'s apart: the field's own pass has merged by now.
pub(super) fn execute<D: Device>(
    state: &mut GlobalIllumination,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    if state.rules.is_none() {
        return Status::Ok;
    }
    let status = state.light_world(run, frame);
    if status != Status::Ok {
        return status;
    }
    if run.has(state.copies) && state.of_world.ran() && state.publish(frame).is_err() {
        return Status::Device;
    }
    // (asked before the chain runs: what it ran with once is new no more, whoever has yet to write it)
    if state.of_views.is_new(frame.graph, chains::LAY, 0) {
        state.lay.forget();
    }
    if state.of_views.is_new(frame.graph, chains::LEVELS, 0) {
        state.levels_sent.forget();
    }
    let status = state.gather(run, frame);
    if status != Status::Ok {
        return status;
    }
    let attached = if run.first && asked(frame.frame) { state.lay.attach(frame.device) } else { Ok(()) };
    let lit = state.of_views.ran();
    match attached.and_then(|()| state.lay.execute(&state.views, lit, run, frame)) {
        Ok(()) => Status::Ok,
        Err(_) => Status::Device,
    }
}

/// Performs [`setup_keep`]'s pass where `run` has it.
pub(super) fn execute_keep<D: Device>(
    state: &mut GlobalIllumination,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    if !run.has(state.of_colour.pass()) {
        return Status::Ok;
    }
    if let Some(buffer) = frame.graph.buffer(chains::LEVELS) {
        if state.levels_sent.write(frame.device, buffer, true, &state.levels).is_err() {
            return Status::Device;
        }
    }
    let status = state.of_colour.execute(&chains::keep(), run, frame);
    if state.of_colour.ran() {
        state.views.were_coloured();
    }
    status
}

impl GlobalIllumination {
    fn light_world<D: Device>(
        &mut self,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
    ) -> Status {
        let creates = self.creates;
        let chain = chains::world(creates.as_ref());
        if self.of_world.refusal().is_some() {
            // (one this device cannot run says so, once, from here)
            return self.of_world.execute(&chain, run, frame);
        }
        let (Some(plan), true) = (self.plan, run.has(self.of_world.pass())) else {
            return Status::Ok;
        };
        if frame.frame.field.get().merges != plan.merge.ran {
            // the field is not as it was planned: nothing of this plan holds
            self.begin = true;
            return self.of_world.prepare(&chain, run, frame);
        }
        if self.of_world.is_new(frame.graph, chains::SURFACE, 0) {
            (self.followed, self.begin) = (None, true);
            self.published = None;
            if core::mem::take(&mut self.shown) {
                // (what the frame was told of the probes is of those that are gone: they begin with the next)
                return self.of_world.prepare(&chain, run, frame);
            }
        }
        if self.write_world(frame).is_err() {
            return Status::Device;
        }
        let status = self.of_world.execute(&chain, run, frame);
        if !self.of_world.ran() {
            self.begin = true;
            return status;
        }
        if self.followed == Some(plan.before) {
            self.begin &= !plan.merge.whole;
        } else {
            // it saw nothing of what merged until now
            frame.frame.field.get_mut().anew = true;
            self.begin = true;
        }
        self.followed = Some(plan.merge.ran);
        self.shown |= !self.begin && self.world.settled();
        status
    }

    /// Writes what the World's kernels read and changed.
    fn write_world<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let graph = &*frame.graph;
        let held = |name: &str| !self.of_world.is_new(graph, name, 0);
        let kept = [chains::MATERIALS, chains::LIGHTS].map(held);
        if let Some(buffer) = graph.buffer(chains::MATERIALS) {
            self.colours.write(frame.device, buffer, kept[0])?;
        }
        if let Some(buffer) = graph.buffer(chains::LIGHTS) {
            self.lights.write(frame.device, buffer, kept[1])?;
        }
        for (name, words) in [(chains::PARAMS, self.world.params()), (chains::SCHEDULE, self.world.schedule())] {
            if let Some(buffer) = graph.buffer(name).filter(|_| !words.is_empty()) {
                frame.device.buffer_write(buffer.id, 0, bytes_of(words))?;
            }
        }
        Ok(())
    }

    /// Copies the world's probes to where a surface reads probe volumes, one clipmap's slices under another's
    /// (`captures::CapturesState::world_probes` says it to the surfaces).
    fn publish<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let (Some([x, y, z]), Some(to)) = (self.grid(), frame.graph.texture(names::IRRADIANCE_VOLUME)) else {
            return Ok(());
        };
        let encoder = frame.device.encoder_begin("globalIllumination/copy/volumes")?;
        let mut copied = Ok(());
        for (name, first) in chains::VOLUMES.iter().zip((1..).step_by(z as usize)) {
            let Some(from) = frame.graph.texture(name) else { continue };
            let copy = TextureRegionCopy {
                source: TextureRegion { texture: from.texture, mip: 0, origin: [0; 3] },
                destination: TextureRegion { texture: to.texture, mip: 0, origin: [0, 0, first] },
                size: [3 * x, y, z],
            };
            copied = copied.and_then(|()| frame.device.texture_copy_region(encoder, &copy));
        }
        copied.and(frame.device.submit(encoder))?;
        self.published = self.eye.map(|eye| self.probes(eye));
        Ok(())
    }

    fn gather<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let creates = self.creates;
        let chain = chains::view(creates.as_ref());
        if self.of_views.refusal().is_some() {
            return self.of_views.execute(&chain, run, frame);
        }
        let Some(gather) = self.rules.and_then(|rules| rules.gather).filter(|_| run.has(self.of_views.pass())) else {
            return Status::Ok;
        };
        if !self.shown {
            return self.of_views.prepare(&chain, run, frame);
        }
        if self.write_views(&gather, frame).is_err() {
            return Status::Device;
        }
        let status = self.of_views.execute(&chain, run, frame);
        if self.of_views.ran() {
            self.views.were_lit();
        }
        status
    }

    /// Writes each view's parameters, and where the levels of its colour are.
    fn write_views<D: Device>(&mut self, gather: &Gather, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let graph = &*frame.graph;
        let run = &self.of_views;
        for view in self.views.lit_mut() {
            let new = |name: &&str| run.is_new(graph, name, view.view);
            if !chains::HISTORY.iter().all(|name| graph.history_valid_in(name, view.view)) || chains::KEPT.iter().any(new) {
                view.begin();
            }
            let words = view.params(gather, self.number);
            if let Some(buffer) = graph.buffer_in(chains::VIEW, view.view) {
                frame.device.buffer_write(buffer.id, 0, bytes_of(&words))?;
            }
        }
        Ok(())
    }

    /// The kernel `key` is the pipeline of.
    fn spec(key: u32) -> Option<&'static PassSpec<'static>> {
        let mut all = chains::WORLD.iter().chain(&chains::OF_VIEW).chain(&chains::COLOURS);
        all.find(|spec| spec.step_of(key).is_some())
    }

    // The pipeline source's part (`passes/sources.rs`).

    pub(super) fn module_key(&self, key: u32) -> u64 {
        Self::spec(key).and_then(|spec| spec.module_key(key)).unwrap_or(u64::from(keys::local(key)))
    }

    pub(super) fn module_text(&self, key: u32, text: &mut String) -> bool {
        match Self::spec(key) {
            Some(spec) => spec.module_text(key, text),
            None => self.lay.module_text(key, text),
        }
    }

    pub(super) fn label(&self, key: u32) -> Label<'_> {
        let lay = Label::new("globalIllumination", "pipeline", "lay");
        Self::spec(key).and_then(|spec| spec.label(key)).unwrap_or(lay)
    }

    pub(super) fn is_compute(&self, key: u32) -> bool {
        Self::spec(key).is_some()
    }

    pub(super) fn describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        self.lay.describe(key, shader, make)
    }

    pub(super) fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let (world, view, keep) = (chains::world(None), chains::view(None), chains::keep());
        if world.is_compute(key) {
            self.of_world.describe_compute(&world, key, shader, make)
        } else if view.is_compute(key) {
            self.of_views.describe_compute(&view, key, shader, make)
        } else {
            self.of_colour.describe_compute(&keep, key, shader, make)
        }
    }
}
