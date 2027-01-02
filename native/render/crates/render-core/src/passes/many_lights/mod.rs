//! Many lights (CM4, task D8c2; ADR 0783, Unreal's MegaLights): the point, spot and area lights of a World lit at a cost
//! that does not grow with their number. A few lights are chosen for a pixel by what they would add there, a ray to each
//! says whether it reaches the pixel, and a filter over the frames and the pixels makes their light whole. The kernels
//! are generated from `src/engine/render/manyLights/` (`crate::kernels::lights`); this module runs them.
//!
//! **Which light is lit by what.** One rule says which lights the table holds ([`rules::holds`]), and a light's record says
//! it to the shaders (`LightRecord::SAMPLED`). One texel says whether the pass lit a pixel ([`resolve`]). A surface leaves
//! a light of the table to the pass where the pass lit its pixel, and lights it in the loop everywhere else: while a
//! kernel compiles, in a view the pass does not light ([`views`]), on a device that lacks what the kernels need, and
//! where a surface has more lobes than the pass lights or is blended (`shaders/lighting/lights.wgsl`).
//!
//! **A frame** ([`setup`], in the colour pass's place in `CORE_FRAME`):
//!
//! | Pass | When it runs | What |
//! |---|---|---|
//! | `manyLightsChoose` | as `PassKind::ManyLights`, after the geometry | the depth chain, the grid of lights, a sample's lights |
//! | `manyLightsAsk` | then, where the rays read the virtual shadow maps | the samples ask for the pages they will read |
//! | `manyLights` | as `PassKind::Volumetric`, after the maps' pages | the rays, their light, the filter |
//! | `manyLightsVolume` | then | the light of the fog's froxels ([`volume`]), where the fog takes it |
//! | `manyLightsLay` | then, a target set | the two layers a lit surface reads |
//! | `manyLights` | then | the main view's counts, read back |
//!
//! A World whose tier has it off declares nothing and is told nothing. Radiance is in the core's units and not exposed,
//! in and out: the colour pass exposes the sum.
//!
//! **What the rays go on into** ([`Rays`]): the pages of a light's virtual shadow map and the distance field, where the frame
//! has them and the device the storage buffers (nine with the maps, ten with both). A light's row names its maps while the
//! frame reads its shadow of them (`kinds::Served`). Rays that could go on further go on as they did while the longer
//! kernels compile, so nothing of a picture waits for them.
//!
//! **The key** (`keys::Pass::ManyLights`' range): the kernels' numbers in [`chains`], then [`resolve`]'s.

mod chains;
mod changes;
mod resolve;
mod rules;
mod table;
mod views;
mod volume;

use alloc::string::String;

use render_abi::tables::counters_kind;
use render_abi::{Capacities, Counters, Status, View};
use render_device::{ComputePipelineDesc, Device, DeviceError, ReadbackId, ReadbackState, RenderPipelineDesc, ShaderId};

pub(super) use rules::holds;
pub(super) use volume::{Air, Froxels};

use super::distance_field;
use super::kinds::{Run, Setup};
use super::lighting::{self, LightingState};
use super::scene::{bytes_of, OwnTargets};
use super::{virtual_shadows, CoreFrame};
use crate::gpu::Label;
use crate::graph::spec::{ChainArgs, ChainRoom, ChainRun, ChainSpec, Link, PassSpec, Repeat};
use crate::graph::{self, PassId, PassKind, PassWork};
use crate::kernels::lights as kernels;
use crate::kernels::lights::layout;
use crate::pipeline::keys;
use crate::FrameContext;

use chains::{Creates, Rays, VolumeRoom, ASK, CHOOSE, FOG, LEVELS, LIGHT, RUNS};
use resolve::Resolve;
use rules::Tier;
use table::Table;
use views::{Grids, Lit, Views};
pub(super) use views::VIEWS;

/// The graph passes a frame declares beside one a target set.
pub(super) const PASSES: usize = 5;
/// A view's textures grow by this many pixels a side, so that a window that is dragged wider makes no new ones a pixel.
const STEP: u32 = 64;
/// The frames the views need less than half of the textures' pixels before smaller ones are made.
const PATIENCE: u32 = 120;
/// The table's rows are a power of two of them, and this many at least.
const ROWS: u32 = 64;
/// The bytes a view counts into.
const COUNTED: usize = layout::counters::WORDS as usize * 4;
/// The channel the counts are read back on: its pass's range of keys.
const CHANNEL: u32 = (chains::KEYS as u32) << keys::LOCAL_BITS;

/// The kinds of rays, and the words the maps' kernels are told.
const KINDS: usize = Rays::ALL.len();
const VSM_WORDS: usize = layout::vsm_trace_params::WORDS as usize;

/// Whether the frame's tier samples lights: its views have the layers a surface reads, whatever they hold.
pub(super) fn asked(frame: &FrameContext) -> bool {
    rules::tier(frame).is_some()
}

/// The graph passes [`setup`] adds at most in a frame with `sets` own target sets.
pub(super) fn passes_wanted(frame: &FrameContext, sets: usize) -> usize {
    if asked(frame) { PASSES + 1 + sets } else { 0 }
}

/// What the frame runs.
#[derive(Clone, Copy, Debug)]
struct Plan {
    tier: &'static Tier,
    creates: Creates,
    rays: Rays,
    /// The volume is made.
    volume: bool,
}

/// The many lights' state across frames.
#[derive(Debug, Default)]
pub(super) struct ManyLights {
    table: Table,
    views: Views,
    /// The pixels a view's textures have room for, the rows of the table and the volume's; and for how many frames the
    /// views needed much less.
    size: [u32; 2],
    rows: u32,
    volume_room: VolumeRoom,
    small: u32,
    plan: Option<Plan>,
    /// The volume of each slot's view.
    air: [Option<Air>; VIEWS],
    choose: ChainRun,
    ask: ChainRun,
    /// By [`Rays::at`].
    light: [ChainRun; KINDS],
    volume: [ChainRun; KINDS],
    /// What the rays of the frame before went on into, where they lit its views; and what they will go on into once its
    /// kernels are made.
    went: Option<Rays>,
    /// Whether the frame draws surfaces with lobes of their own.
    lobes: bool,
    ahead: Option<(Rays, &'static Tier)>,
    /// What `many_lights.vsm_params` holds.
    vsm: [u32; VSM_WORDS],
    resolve: Resolve,
    /// The pass that reads the main view's counts back, that view, the request on its way and the lights it had.
    counted: PassId,
    main: u16,
    counting: Option<(ReadbackId, u32)>,
}

/// Room for the frame's most. The only place the module allocates.
pub(super) fn reserve(state: &mut ManyLights, capacities: &Capacities) -> Status {
    let runs = |kernels: usize| ChainRoom { repeats: VIEWS * kernels, runs: VIEWS * kernels, views: VIEWS };
    let creates = Creates::of(0, [1; 2], 1, VolumeRoom::default());
    let mut whole = state.table.reserve(capacities.lights as usize)
        && state.resolve.reserve()
        && state.choose.reserve(&chains::choose(Some(&creates)), &runs(CHOOSE.len()), 0)
        && state.ask.reserve(&chains::ask(Some(&creates)), &runs(ASK.len()), 0);
    for rays in Rays::ALL {
        let at = rays.at();
        whole = whole
            && state.light[at].reserve(&chains::light(rays, 0, Some(&creates)), &runs(LIGHT[at][0].len()), 0)
            && state.volume[at].reserve(&chains::volume(rays, Some(&creates)), &runs(FOG[at].len()), 0);
    }
    if whole { Status::Ok } else { Status::MemoryRefused }
}

/// Which local lights the table holds, for their records; none in a frame that samples no lights.
pub(super) fn sampled(frame: &FrameContext) -> Option<fn(&lighting::Local) -> bool> {
    asked(frame).then_some(holds)
}

impl ManyLights {
    fn idle(&mut self) {
        self.went = self.plan.map(|plan| plan.rays).filter(|rays| self.light[rays.at()].ran());
        self.ahead = None;
        self.plan = None;
        self.air = [None; VIEWS];
        self.counted = PassId::NONE;
        self.choose.idle();
        self.ask.idle();
        self.light.iter_mut().chain(&mut self.volume).for_each(ChainRun::idle);
        self.resolve.idle();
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

/// Declares the frame's passes, after the lights' atlas and before the first surface that is lit. `lights`: the frame's
/// local lights. `air`: the volumetric fog of each lit view that has it. `lobes`: surfaces are drawn whose shader shapes the
/// light, which the pass does not light. Allocates nothing.
pub(super) fn setup<'a>(
    state: &mut ManyLights,
    lights: &LightingState,
    air: impl Iterator<Item = Air> + 'a,
    lobes: bool,
    targets: &OwnTargets,
    setup: &mut Setup<'_>,
) {
    state.idle();
    state.lobes = lobes;
    let Some(tier) = rules::tier(setup.frame) else {
        state.views.clear();
        state.size = [0; 2];
        return;
    };
    state.views.plan(setup.frame, setup.graph, targets);
    state.table.clear();
    lighting::each_local(lights, setup.frame, |light| state.table.add(light));
    let lit = state.views.lit().next().is_some() && state.table.count() != 0;
    if lit {
        state.size();
        state.rows = state.rows.max(state.table.count().next_power_of_two()).max(ROWS);
        state.declare(tier, air, setup);
    }
    let (pictures, volume) = (state.lights_views(), state.plan.is_some_and(|plan| plan.volume));
    let ready = state.resolve.ready(setup.frame, setup.pipelines);
    state.resolve.declare(&state.views, (pictures && ready, volume), targets, setup.graph, setup.frame);
    if pictures {
        state.count(setup);
    }
}

impl ManyLights {
    /// Whether the frame's views are to be lit.
    fn lights_views(&self) -> bool {
        self.plan.is_some()
    }

    /// Declares the chains. No plan where the device cannot run what every view needs.
    fn declare(&mut self, tier: &'static Tier, air: impl Iterator<Item = Air>, setup: &mut Setup<'_>) {
        if volume::asked(setup.frame, tier) {
            for air in air {
                if let Some(view) = self.views.lit().find(|view| view.row == air.view as usize) {
                    self.air[view.slot] = Some(air);
                }
            }
        }
        let room = self.air.iter().flatten().map(|air| volume::room(air.grid));
        self.volume_room = room.fold(VolumeRoom::default(), |all, one| VolumeRoom {
            atlas: [all.atlas[0].max(one.atlas[0]), all.atlas[1].max(one.atlas[1])],
            cells: all.cells.max(one.cells),
        });
        let creates = Creates::of(tier.at, self.size, self.rows, self.volume_room);
        let grids = |view: &Lit| Grids::of(view.size(), tier);
        let items = |count: u32| chains::groups(count.div_ceil(64));
        // (a group is 8 by 8 pixels: `sampling.ts`' `tiledItems`)
        let tiled = |[width, height]: [u32; 2]| chains::groups(width.div_ceil(8) * height.div_ceil(8));

        let chain = chains::choose(Some(&creates));
        let whole = self.views.lit().clone();
        let went = declare_chain(&mut self.choose, &chain, whole, setup, |view, kernel| {
            let grids = grids(view);
            let tiles = grids.tiles[0] * grids.tiles[1];
            match kernel {
                level if level < LEVELS => {
                    let [width, height] = grids.chain.map(|side| side >> level);
                    items(width * height)
                }
                6 => chains::groups(grids.coarse[0] * grids.coarse[1] * (layout::GRID_SLICES / layout::GRID_COARSE)),
                7..=10 => chains::groups(tiles * (layout::GRID_SLICES / 4)),
                11 => chains::groups(grids.lists[0] * grids.lists[1]),
                _ => tiled(grids.samples),
            }
        });
        if !went {
            return;
        }
        let light = |view: &Lit, kernel: usize| {
            let [width, height] = view.size();
            match kernel {
                0 => tiled(grids(view).samples),
                1 => items(width * height),
                _ => tiled([width, height]),
            }
        };
        let Some(rays) = self.rays(tier, &creates, setup, light) else { return };
        let mut plan = Plan { tier, creates, rays, volume: false };
        if rays.maps {
            let samples = |view: &Lit, _| tiled(grids(view).samples);
            // (rays whose samples asked for nothing read what other readers asked for, or go on)
            let _ = declare_chain(&mut self.ask, &chains::ask(Some(&creates)), self.views.lit(), setup, samples);
        }
        if self.air.iter().any(Option::is_some) {
            let air = &self.air;
            let views = self.views.lit().filter(|view| air[view.slot].is_some());
            let groups = |view: &Lit, kernel: usize| {
                let grid = air[view.slot].map_or([0; 3], |air| air.grid);
                if kernel == 0 { chains::groups(volume::room(grid).cells) } else { items(volume::froxels(grid)) }
            };
            let chain = chains::volume(rays, Some(&creates));
            plan.volume = declare_chain(&mut self.volume[rays.at()], &chain, views, setup, groups);
        }
        self.plan = Some(plan);
    }

    /// Declares the chain of the rays that go on the furthest of those the frame has something for and the device room;
    /// while the kernels of that are made, those of the frame before, if they can still. What they go on into; `None` on a
    /// device that can run none.
    fn rays(
        &mut self,
        tier: &'static Tier,
        creates: &Creates,
        setup: &mut Setup<'_>,
        groups: impl Fn(&Lit, usize) -> [u32; 2] + Copy,
    ) -> Option<Rays> {
        let maps = virtual_shadows::readable(setup.graph);
        let field = distance_field::Rules::of(setup.frame).is_some() && setup.graph.created(distance_field::UNIFORMS);
        let there = |rays: &Rays| (maps || !rays.maps) && (field || !rays.field);
        let went = self.went.filter(there);
        let airy = self.air.iter().any(Option::is_some);
        for rays in Rays::ALL.into_iter().filter(there) {
            let at = rays.at();
            if let Some(went) = went.filter(|went| *went != rays) {
                let light = self.light[at].ask_ahead(&chains::light(rays, tier.at, Some(creates)), setup);
                let volume = match airy {
                    true => self.volume[at].ask_ahead(&chains::volume(rays, Some(creates)), setup),
                    false => Some(true),
                };
                if light == Some(false) || (light.is_some() && volume == Some(false)) {
                    self.ahead = Some((rays, tier));
                    let chain = chains::light(went, tier.at, Some(creates));
                    return declare_chain(&mut self.light[went.at()], &chain, self.views.lit(), setup, groups).then_some(went);
                }
            }
            let chain = chains::light(rays, tier.at, Some(creates));
            if declare_chain(&mut self.light[at], &chain, self.views.lit(), setup, groups) {
                return Some(rays);
            }
        }
        None
    }

    /// Declares the read of the main view's counts, where none is on its way.
    fn count(&mut self, setup: &mut Setup<'_>) {
        let table = setup.frame.scene.views();
        // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
        let flags = unsafe { table.column(View::flags) };
        let rows = usize::from(setup.frame.settings.view_count).min(flags.len());
        let main = crate::lod::main_view(&flags[..rows]);
        let of = |view: &&Lit| Some(view.row) == main;
        let Some(view) = self.views.lit().find(of).or_else(|| self.views.lit().next()) else {
            return;
        };
        self.main = view.view;
        if self.counting.is_none() {
            let mut pass = setup.graph.add_pass("manyLights");
            pass.view(view.view).kind(PassKind::Volumetric).work(PassWork::Copy).readback(chains::COUNTERS);
            self.counted = pass.id();
        }
    }
}

/// Declares `chain` for `views`, whose kernel `k` has `groups(view, k)` workgroups. Whether it can run on the device.
fn declare_chain<'a>(
    run: &mut ChainRun,
    chain: &ChainSpec<'_>,
    views: impl Iterator<Item = &'a Lit>,
    setup: &mut Setup<'_>,
    groups: impl Fn(&Lit, usize) -> [u32; 2],
) -> bool {
    let kernels = chain.kernels.len();
    let mut repeats = [Repeat::ONCE; VIEWS * RUNS];
    let (mut of, mut count) = ([0; VIEWS], 0);
    for view in views {
        of[count] = view.view;
        for (kernel, repeat) in repeats[count * kernels..][..kernels].iter_mut().enumerate() {
            *repeat = Repeat { view: view.view, size: groups(view, kernel), ..Repeat::ONCE };
        }
        count += 1;
    }
    let mut links = [Link { kernels: &[], repeat: 0 }; VIEWS * RUNS];
    let args = ChainArgs {
        repeats: &repeats[..count * kernels],
        links: chains::links(kernels, &mut links[..count * kernels]),
        views: &of[..count],
        rows: Default::default(),
        given: &[],
        textures: &[],
    };
    run.setup(chain, setup, &args) == Status::Ok
}

/// Performs the passes of `run` that are the many lights'.
pub(super) fn execute<D: Device>(state: &mut ManyLights, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
    if run.first {
        state.answers(frame);
    }
    let status = state.chains(run, frame);
    if status != Status::Ok {
        return status;
    }
    let lit = state.plan.is_some_and(|plan| state.light[plan.rays.at()].ran());
    let mut volumes = [None; VIEWS];
    for (volume, air) in volumes.iter_mut().zip(&state.air) {
        *volume = air.filter(|_| state.has_volume()).map(|air| Froxels::of(air.grid));
    }
    let drawn = match run.first {
        true if asked(frame.frame) => state.resolve.attach(frame.device),
        _ => Ok(()),
    };
    match drawn.and_then(|()| state.resolve.execute(&state.views, lit, &volumes, run, frame)) {
        Ok(()) => state.ask(run, frame),
        Err(_) => Status::Device,
    }
}

/// The volume of the view at row `view` of the view table, once its chain ran this frame: the graph's view of it, and how
/// its froxels lie.
pub(super) fn volume_of(state: &ManyLights, view: u32) -> Option<(u16, Froxels)> {
    let lit = state.views.lit().find(|lit| lit.row == view as usize).filter(|_| state.has_volume())?;
    state.air[lit.slot].map(|air| (lit.view, Froxels::of(air.grid)))
}

/// The same, planned: what the fog's pass declares that it reads.
pub(super) fn volume_planned(state: &ManyLights, view: u32) -> Option<u16> {
    let lit = state.views.lit().find(|lit| lit.row == view as usize)?;
    (state.plan.is_some_and(|plan| plan.volume) && state.air[lit.slot].is_some()).then_some(lit.view)
}

/// The volumes' name in the graph.
pub(super) const VOLUME: &str = chains::VOLUME;

impl ManyLights {
    /// Whether the frame's volumes were made.
    fn has_volume(&self) -> bool {
        self.plan.is_some_and(|plan| plan.volume && self.volume[plan.rays.at()].ran())
    }

    fn chains<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        // (one that this device cannot run says so, once, from here)
        for rays in Rays::ALL {
            let (light, volume) = (&mut self.light[rays.at()], &mut self.volume[rays.at()]);
            if light.refusal().is_some() {
                let _ = light.execute(&chains::light(rays, 0, None), run, frame);
            }
            if volume.refusal().is_some() {
                let _ = volume.execute(&chains::volume(rays, None), run, frame);
            }
        }
        let Some(plan) = self.plan else {
            return if self.choose.refusal().is_some() {
                self.choose.execute(&chains::choose(None), run, frame)
            } else {
                Status::Ok
            };
        };
        if let Some((rays, tier)) = self.ahead.filter(|_| run.first) {
            let light = self.light[rays.at()].attach_ahead(&chains::light(rays, tier.at, None), frame);
            let volume = self.volume[rays.at()].attach_ahead(&chains::volume(rays, None), frame);
            if (light, volume) != (Status::Ok, Status::Ok) {
                return Status::Device;
            }
        }
        let (choose, ask) = (chains::choose(Some(&plan.creates)), chains::ask(Some(&plan.creates)));
        let light = chains::light(plan.rays, plan.tier.at, Some(&plan.creates));
        let volume = chains::volume(plan.rays, Some(&plan.creates));
        let at = plan.rays.at();
        if run.has(self.choose.pass()) {
            if self.write(frame).is_err() {
                return Status::Device;
            }
            let status = self.choose.execute(&choose, run, frame);
            if status != Status::Ok {
                return status;
            }
        }
        if !self.choose.ran() {
            // nothing is chosen yet: the kernels that would light by it compile beside those that choose
            let _ = self.ask.prepare(&ask, run, frame);
            let _ = self.volume[at].prepare(&volume, run, frame);
            return self.light[at].prepare(&light, run, frame);
        }
        let asked = self.ask.execute(&ask, run, frame);
        if asked != Status::Ok {
            return asked;
        }
        let had = self.light[at].ran();
        let status = self.light[at].execute(&light, run, frame);
        if status != Status::Ok {
            return status;
        }
        if !had && self.light[at].ran() {
            self.views.were_lit();
            if self.ask.ran() && self.views.whole() {
                frame.frame.served.traced(self.lobes, self.table.lights());
            }
        }
        if plan.volume { self.volume[at].execute(&volume, run, frame) } else { Status::Ok }
    }

    /// Writes what the chains read: the table's changes, the constant tables into new buffers, and each view's words.
    fn write<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> Result<(), DeviceError> {
        let Some(plan) = &self.plan else { return Ok(()) };
        let graph = &*frame.graph;
        // (the maps' rows are made by now: the marking ran before this)
        let served = &frame.frame.served;
        self.table.name_maps(|light| if plan.rays.maps { served.map_of(light) } else { None });
        if let Some(buffer) = graph.buffer(chains::VSM_PARAMS).filter(|_| plan.rays.maps) {
            let words = vsm_words(served.reading());
            if words != self.vsm || !graph.history_valid(chains::VSM_PARAMS) {
                frame.device.buffer_write(buffer.id, 0, bytes_of(&words))?;
                self.vsm = words;
            }
        }
        let new = |name: &str, view: u16| self.choose.is_new(graph, name, view);
        if let Some(table) = graph.buffer(chains::TABLE) {
            self.table.write(frame.device, table, !new(chains::TABLE, 0))?;
        }
        let changed = match graph.buffer(chains::CHANGES) {
            Some(buffer) => self.table.write_changes(frame.device, buffer)?,
            None => Default::default(),
        };
        if let Some(noise) = graph.buffer(chains::BLUE_NOISE).filter(|_| new(chains::BLUE_NOISE, 0)) {
            let made = kernels::TIERS[plan.tier.at].buffer(chains::BLUE_NOISE).expect("in every quality");
            frame.device.buffer_write(noise.id, 0, bytes_of(made.data))?;
        }
        if let Some(tables) = graph.buffer(chains::LTC_TABLES).filter(|_| new(chains::LTC_TABLES, 0)) {
            table::write_area_tables(frame.device, tables)?;
        }
        for view in self.views.lit() {
            let kept = |name: &str| graph.history_valid_in(name, view.view);
            let held = !new(chains::SAMPLES, view.view) && chains::HISTORY.iter().all(|name| kept(name));
            let cut = !(view.goes_on && held);
            let pool = views::pool_places(view.size(), plan.tier);
            let params = view.params(plan.tier, self.table.count(), changed, pool, cut);
            let volume = self.air[view.slot].map(|air| volume::params(&air, plan.tier, frame.frame));
            let words: [(&str, &[u32]); 4] = [
                (chains::PARAMS, &params),
                (chains::CHAIN_PARAMS, &view.chain_params(plan.tier)),
                (chains::COUNTERS, &[0; COUNTED / 4]),
                (chains::VOLUME_PARAMS, volume.as_ref().map_or(&[], |words| words.as_slice())),
            ];
            for (name, words) in words {
                if let Some(buffer) = graph.buffer_in(name, view.view).filter(|_| !words.is_empty()) {
                    frame.device.buffer_write(buffer.id, 0, bytes_of(words))?;
                }
            }
        }
        Ok(())
    }

    /// Asks for the main view's counts.
    fn ask<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if !run.has(self.counted) || !self.choose.ran() {
            return Status::Ok;
        }
        let Ok(encoder) = frame.device.encoder_begin("manyLights/readback/counters") else {
            return Status::Device;
        };
        let number = frame.frame.settings.frame;
        let asked =
            graph::readback(frame.graph, self.counted, chains::COUNTERS, frame.device, encoder, CHANNEL, number);
        if frame.device.submit(encoder).is_err() {
            return Status::Device;
        }
        match asked {
            Ok(id) => self.counting = id.map(|id| (id, self.table.count())),
            // (every readback slot of the device is in use: a later frame asks)
            Err(DeviceError::OutOfMemory) => {}
            Err(_) => return Status::Device,
        }
        Status::Ok
    }

    /// Hands the counts that came to the host (`counterLanes.ts`' `MANY_LIGHTS_LANE`).
    fn answers<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) {
        let Some((id, lights)) = self.counting else { return };
        match frame.device.readback_state(id) {
            ReadbackState::Pending => return,
            ReadbackState::Ready => {
                let mut bytes = [0; COUNTED];
                if frame.device.readback_take(id, &mut bytes).is_ok() {
                    let word = |at: u32| {
                        let at = at as usize * 4;
                        u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
                    };
                    let (indices, pages) =
                        (word(layout::counters::GRID_INDICES), word(layout::counters::PAGES_REQUESTED));
                    frame.frame.results.push(&Counters {
                        frame: frame.frame.settings.frame,
                        kind: counters_kind::MANY_LIGHTS,
                        values: [lights, indices, pages, 0, 0, 0, 0, 0],
                    });
                } else {
                    frame.device.readback_cancel(id);
                }
            }
            ReadbackState::Gone => {}
        }
        self.counting = None;
    }

    /// The kernel `key` is the pipeline of.
    fn spec(key: u32) -> Option<&'static PassSpec<'static>> {
        let light = LIGHT.iter().flatten().flatten();
        CHOOSE.iter().chain(&ASK).chain(light).chain(FOG.iter().flatten()).find(|spec| spec.step_of(key).is_some())
    }

    // The pipeline source's part (`passes/sources.rs`).

    pub(super) fn module_key(&self, key: u32) -> u64 {
        Self::spec(key).and_then(|spec| spec.module_key(key)).unwrap_or(u64::from(keys::local(key)))
    }

    pub(super) fn module_text(&self, key: u32, text: &mut String) -> bool {
        match Self::spec(key) {
            Some(spec) => spec.module_text(key, text),
            None => self.resolve.module_text(key, text),
        }
    }

    pub(super) fn label(&self, key: u32) -> Label<'_> {
        Self::spec(key).and_then(|spec| spec.label(key)).unwrap_or(Label::new("manyLights", "pipeline", "lay"))
    }

    pub(super) fn is_compute(&self, key: u32) -> bool {
        Self::spec(key).is_some()
    }

    pub(super) fn describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        self.resolve.describe(key, shader, make)
    }

    pub(super) fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let choose = chains::choose(None);
        if choose.is_compute(key) {
            return self.choose.describe_compute(&choose, key, shader, make);
        }
        let ask = chains::ask(None);
        if ask.is_compute(key) {
            return self.ask.describe_compute(&ask, key, shader, make);
        }
        for rays in Rays::ALL {
            let at = rays.at();
            let volume = chains::volume(rays, None);
            if volume.is_compute(key) {
                return self.volume[at].describe_compute(&volume, key, shader, make);
            }
            for tier in 0..rules::TIERS.len() {
                let light = chains::light(rays, tier, None);
                if light.is_compute(key) {
                    return self.light[at].describe_compute(&light, key, shader, make);
                }
            }
        }
        None
    }
}

/// `MlVsmParams`: what the maps' kernels are told; before the maps are laid out, when no row names one, pools a page wide.
fn vsm_words(reading: Option<virtual_shadows::Reading>) -> [u32; VSM_WORDS] {
    use layout::vsm_trace_params as at;
    let mut words = [0; VSM_WORDS];
    let ([still, composed], bias) = reading.map_or(([1; 2], 0), |reading| (reading.columns, reading.bias));
    for (word, value) in [
        (at::STATIC_COLUMNS, still),
        (at::COMPOSITE_COLUMNS, composed),
        (at::LOCAL_BIAS, bias),
        (at::STEPS, layout::VSM_TRACE_STEPS),
    ] {
        words[word as usize] = value;
    }
    words
}
