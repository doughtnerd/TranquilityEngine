//! The virtual shadow maps (ADR 0782; CM4, tasks D8b2, D8b3a and D8b3b; `render/vsm/`): which pages of the sun's levels and of the
//! local lights' maps the picture reads, which of them hold a drawing that still counts, which are drawn this frame, and what
//! of each light they let through to a pixel.
//! The kernels are generated ([`crate::kernels::vsm`]); this is their schedule.
//!
//! | File | What it holds |
//! |---|---|
//! | `page_math.rs` | the rules of levels, windows and frustums |
//! | `maps.rs` | the map rows: the sun's levels, the local lights' maps |
//! | `locals.rs` | the local lights: their maps, where a view sees them, a view's sixteen slots |
//! | `pressure.rs` | the bias a full pool adds |
//! | `rows.rs` | the parameters, the light rows, the tier |
//! | `schedule.rs` | a frame of all of it |
//! | `froxels.rs` | the volumetric fog's columns |
//! | `chains.rs` | the kernels as three chains |
//! | `casters.rs` | the caster rows, the bins, the boxes that call pages again |
//! | `clusters.rs` | the casters drawn by their clusters, cut to each page |
//! | `terrain.rs` | the terrains' patches, by the texel of the page's map |
//! | `crowds.rs`, `virtual_shadows/crowds.wgsl` | the crowds' agents, a row each, written on the GPU |
//! | `details.rs`, `virtual_shadows/details*.wgsl` | a terrain's grass and scattered meshes, cut to the pages on the GPU |
//! | `raster.rs`, `paged.rs` | the pages drawn, with every kind's chunks |
//! | `masks.rs`, `virtual_shadows/masks.wgsl` | a view's masks, worked out and packed into `screen_light` |
//! | `receivers.rs`, `lighting/pages.wgsl` | what a lookup of the pages themselves reads, and who does |
//! | `served.rs` | which lights the pages serve, so which have no map of their own |
//!
//! # A frame
//!
//! With `tier_flags::VIRTUAL_SHADOWS`, a record `VirtualShadows` and a view that has a geometry pass, after the geometry
//! pass:
//!
//! 1. **marking** (uploads the rows and the parameters): each of the first [`rows::VIEWS`] views asks for the pages its
//!    pixels read, by the depth the geometry pass left;
//! 2. **pages**: gives the pages asked for a place in the pool, lists those to draw and the casters in each, and reads
//!    the counters back, whose failures raise the bias some frames later;
//! 3. **the raster** draws them into `vsm.static_pool` and `vsm.composite_pool`, two render passes whatever the views;
//! 4. **bounds**: the depth bounds of what was drawn, and then **the projection** of each view: what the pages let through of
//!    the sun and of the view's sixteen lights to each pixel, hard or by rays as the tier says;
//! 5. **the masks**: a full-screen pass a set of targets packs the projection's two textures into layers of `screen_light`,
//!    which the lit passes have bound already.
//!
//! The first two frames and any in which a pipeline is made have no 5: `served.rs` says when the lights change over.
//!
//! **The casters** are planned before the chains are declared, through the frame's whole table of kinds
//! ([`VirtualShadows::paged`]): the rows, the bins and the boxes whose pages are drawn or composed again are uploads of
//! the pages' chain. A frame drawn without that table marks and allocates pages and draws none.
//!
//! **The views** are cameras' own, the World's main camera first, on which the sun's levels are centred
//! ([`marked_views`]). A probe's face and a mirror's picture mark nothing and read what is there (`receivers.rs`).
//!
//! # What starts again
//!
//! The page table is one the graph keeps. When it is new (the first frame, another device, another tier, a frame that did
//! not ask) the kernels find it empty and [`schedule::Schedule::reset`] forgets what it was of.
//!
//! # A device that lacks something
//!
//! The kernels need what every WebGPU device has. A device with less runs none of them, and the error ring names the
//! kernel and what it needs (ruling R171).
//!
//! # Which casters
//!
//! What casts in a cascade casts here, with the same record and the same chunks (`casters.rs`), and a triangle is drawn
//! by a pair of a caster and a page.
//!
//! | Casters | Their rows | Their detail |
//! |---|---|---|
//! | meshes: plain, cut out, hashed, crossfading, of a graph; blocks; impostors | the casters stage's | the stage's level of detail; a block's proxy in the sun levels whose texel is no finer than its own |
//! | skinned, morphed | the casters stage's | as meshes, deformed by the skins' tables |
//! | clustered | the casters stage's, one a surface | clusters, to a texel of the page (`clusters.rs`) |
//! | terrains | a patch each (`terrain.rs`) | the quadtree's level, by the texel of the page's map |
//! | crowds | an agent each, written on the GPU (`crowds.rs`) | the slot its first camera shows |
//! | a terrain's details: grass cards, scattered meshes | none: the GPU pairs each instance with its pages (`details.rs`) | the tier's distance and thinning, as in a view; what sways is drawn each frame near the camera and stands still past the tier's `shadow_moves_distance` |
//!
//! **No depth is biased here.** The receiver is moved off its surface by the page's texel where the page is read
//! (`render/vsm/project.ts`), so a bias of the raster's would be counted twice.
//!
//! **A page that is read has been filled.** One is `VALID` once it was cleared and all its pairs had room; a caster whose
//! pipeline or textures are not there is left out of the cull, and its pages are drawn again when they are
//! (`raster.rs`). Under pressure a page is not `VALID` and a coarser level is read in its place. **Its bounds are worked
//! out in the frame that draws it, and in no other**: what a frame drew without them (their kernels are made after the
//! pages') is drawn again, for bounds never written say that all of the page is in shadow.

mod casters;
mod chains;
mod clusters;
mod crowds;
mod details;
mod froxels;
mod locals;
mod maps;
mod masks;
mod page_math;
mod paged;
mod pressure;
mod raster;
mod receivers;
mod rows;
mod schedule;
mod served;
mod terrain;
#[cfg(test)]
mod vectors;
#[cfg(test)]
mod what_moves;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::{light_kind, pass_name, shadow_filter, tier_flags, view_flags};
use render_abi::{Capacities, Light as LightTable, View as ViewTable, VirtualShadows as Record};
use render_device::{ComputePipelineDesc, Device, RenderPipelineDesc, ShaderId};

use super::kinds::screen_pass::{geometry_views, size_of, view_of, Lens, Seen};
use super::kinds::{key, Kind, Kinds, Run, Setup};
use super::scene::{bytes_of, fill, own_targets, room, OwnTargets, MAX_OWN};
use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::spec::{ChainArgs, ChainRoom, ChainRun, ChainSpec, Link, Place, Repeat, ROWS};
use crate::graph::{GraphState, PassKind, Size};
use crate::kernels::{texts, vsm};
use crate::pipeline::keys::Pass;
use crate::{FrameContext, Status};

use casters::Table;
use chains::{BOUNDS, MARK, MARK_FROXELS, PROJECT_VIEW};
use locals::{InLine, Light, RANGE_MOST};
use maps::MAPS;
use masks::{Masks, SunLook};
use page_math::Pose;
use paged::{Holds, Paged};
use raster::Raster;
use receivers::Receivers;
pub use served::Served;
pub(super) use served::Reading;
use served::{Line, Offer};
pub(super) use chains::{PAGE_TABLE, POOLS};
pub(super) use receivers::{pages_of, NAME as RECEIVERS};
pub(super) use rows::VIEWS;
use rows::{tiles, Settings, LIGHT, LIGHT_ROWS, PARAM_SLOTS};
use schedule::{Input, Schedule, View};

const MARKING: &str = "virtualShadows/compute/marking";
const PAGES: &str = "virtualShadows/compute/pages";
const MIN_MAX: &str = "virtualShadows/compute/minMax";

/// The name its passes' times are reported under.
const PASS_NAME: u32 = pass_name::VIRTUAL_SHADOWS;

/// The softness a light's radius counts as it is at (`lightRules.ts`' `PHYSICAL_SOFTNESS`).
const PHYSICAL_SOFTNESS: f64 = 0.3;

/// The virtual shadow maps.
#[derive(Debug, Default)]
pub struct VirtualShadows {
    marking: ChainRun,
    pages: ChainRun,
    bounds: ChainRun,
    /// This frame's tier; none in a frame that has no maps.
    settings: Option<Settings>,
    schedule: Schedule,
    views: Vec<View>,
    /// The graph view each is in, and whether its picture is another each frame (a temporal pass gathers it).
    graph_views: [u16; VIEWS],
    turning: [bool; VIEWS],
    lights: Vec<Light>,
    sun: SunLook,
    casters: Table,
    raster: Raster,
    masks: Masks,
    receivers: Receivers,
    /// Whether every caster of a frame of these settings on this device has been in the pages.
    whole: Option<(u32, Settings)>,
    /// The frame whose casters were planned ([`Paged`]).
    planned: Option<u32>,
    /// Whether the pages' work ran in the frame before, whole: what it drew has its bounds too.
    ran_before: bool,
    /// What `vsm.maps` and `vsm.lights` hold.
    sent_maps: Vec<u32>,
    sent_lights: Vec<u32>,
}

/// The casters' plan while it is made through the table the maps are in ([`Paged`]).
#[derive(Debug)]
struct Plan {
    casters: Table,
    raster: Raster,
    planned: Option<u32>,
}

impl Plan {
    fn make<T: Kinds + Holds>(&mut self, kinds: &mut T, frame: &FrameContext, graph: &GraphState) {
        self.planned = None;
        if asked(frame).is_none() {
            self.casters.idle();
            return;
        }
        self.raster.note(kinds);
        self.casters.update(kinds, frame, graph, &mut self.raster.buffers);
        self.planned = Some(frame.settings.frame);
    }
}

/// What a frame that has the maps asks for.
fn asked(frame: &FrameContext) -> Option<Settings> {
    if frame.settings.tier_flags & tier_flags::VIRTUAL_SHADOWS == 0 {
        return None;
    }
    Settings::of(&frame.records.one::<Record>()?)
}

/// The chain each run is of, of `tier`.
fn all(tier: usize) -> [ChainSpec<'static>; 3] {
    [chains::marking(tier), chains::pages(tier), chains::min_max(tier)]
}

impl VirtualShadows {
    /// The module of the core frame its passes are declared before.
    const BEFORE: Pass = Pass::Colour;

    /// `kinds` with the casters of all of them drawn into the maps' pages: what a frame is drawn with
    /// (`execute_core_frame_with`).
    pub fn paged<T: Kinds + Holds>(kinds: &mut T) -> Paged<'_, T> {
        Paged(kinds)
    }

    fn take_plan(&mut self) -> Plan {
        Plan {
            casters: core::mem::take(&mut self.casters),
            raster: core::mem::take(&mut self.raster),
            planned: None,
        }
    }

    fn give_plan(&mut self, plan: Plan) {
        Plan { casters: self.casters, raster: self.raster, planned: self.planned } = plan;
    }

    /// Whether the frame's casters are planned, so that the pages are drawn.
    fn draws(&self, frame: &FrameContext) -> bool {
        self.planned == Some(frame.settings.frame)
    }

    fn runs(&mut self) -> [&mut ChainRun; 3] {
        [&mut self.marking, &mut self.pages, &mut self.bounds]
    }

    /// The first views the geometry pass draws, and the graph view and the size each marks with.
    fn see(&mut self, setup: &Setup<'_>, repeats: &mut [Repeat; PARAM_SLOTS]) {
        let (frame, graph) = (setup.frame, &*setup.graph);
        let targets = own_targets(frame, graph.surface_size());
        self.views.clear();
        marked_views(frame, graph, &targets, |place, seen| {
            let [_, _, width, height] = seen.rect;
            repeats[1 + place] = Repeat {
                view: view_of(seen.set),
                size: [width, height.min(tiles([width, height])[1] * crate::kernels::vsm::layout::TILE)],
                ..Repeat::ONCE
            };
            self.graph_views[place] = view_of(seen.set);
            let lens = Lens::of(frame, seen.view);
            let table = frame.scene.views();
            // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
            let (id, scale, view_projection, jitter, before) = unsafe {
                (
                    table.column(ViewTable::view_id)[seen.view],
                    table.column(ViewTable::dr_scale)[seen.view],
                    table.column(ViewTable::view_projection)[seen.view],
                    table.column(ViewTable::jitter)[seen.view],
                    table.column(ViewTable::prev_jitter)[seen.view],
                )
            };
            self.turning[place] = [jitter, before] != [[0.0; 2]; 2];
            let scale = if scale > 0.0 { scale } else { 1.0 };
            self.views.push(View {
                id,
                lens,
                view_projection,
                rect: seen.rect,
                targets: match size_of(&targets, seen.set) {
                    Size::Fixed { width, height } => [width, height],
                    _ => graph.surface_size(),
                },
                height: height as f32 / scale,
                froxels: froxels::of(&frame.settings, &lens, [width, height]),
            });
        });
    }

    /// Declares the marking and the pages of the views seen, and the bounds where there are pools to read.
    fn declare(&mut self, setup: &mut Setup<'_>, settings: &Settings, repeats: &[Repeat; PARAM_SLOTS]) {
        let [marking, pages, bounds] = all(settings.tier);
        let place = pages_place(setup.frame);
        let views = self.views.len();
        let caps = setup.caps;
        let lacks = |chain: &ChainSpec<'_>| chain.kernels.iter().any(|kernel| kernel.check_on(&caps).is_err());
        // a device that lacks what one of them needs runs neither: the one that needs it says so
        let [no_marking, no_pages] = [lacks(&marking), lacks(&pages)];

        let mut links = [Link { kernels: &[], repeat: 0 }; VIEWS];
        for (place, (link, view)) in links.iter_mut().zip(&self.views).enumerate() {
            let kernels: &'static [u8] = if view.froxels.is_some() { &[MARK, MARK_FROXELS] } else { &[MARK] };
            *link = Link { kernels, repeat: 1 + place as u16 };
        }
        let mut rows = [0; ROWS];
        rows[0] = 1 + views as u64;
        rows[1] = self.casters.terrain_bytes().div_ceil(chains::TERRAIN_STEP).next_power_of_two();
        rows[2] = self.casters.detail_bytes().div_ceil(details::WORK_STEP).next_power_of_two();
        let none = ChainArgs { repeats: &[], links: &[], views: &[], rows, given: &[], textures: &[] };
        if no_pages && !no_marking {
            self.marking.idle();
        } else {
            let args = ChainArgs { repeats: &repeats[..1 + views], links: &links[..views], ..none };
            // (what it refuses it says itself, in its pass)
            let _ = self.marking.setup(&marking, setup, &args);
        }
        if no_marking {
            self.pages.idle();
        } else {
            let dirty = self.casters.casters.dirty;
            let [mark, cull] = self.casters.detail_groups();
            let frame = Repeat {
                counts: [u32::from(settings.record.static_pages), self.casters.agents(), mark, cull],
                size: [dirty, if dirty == 0 { 0 } else { MAPS as u32 }],
                ..Repeat::ONCE
            };
            let order = chains::pages_order(chains::Work {
                crowds: self.casters.agents() != 0,
                clustered: self.casters.clustered,
                streamed: self.casters.streamed,
                details: cull != 0,
            });
            let links = order.map(|kernels| Link { kernels, repeat: 0 });
            let pages = ChainSpec { place: Place::Kind(place), ..pages };
            let _ = self.pages.setup(&pages, setup, &ChainArgs { repeats: &[frame], links: &links, ..none });
        }
        if no_marking || no_pages || !self.draws(setup.frame) {
            self.raster.idle();
        } else {
            self.raster.declare(setup, settings, &self.casters, place);
        }
        if no_marking || no_pages || !chains::POOLS.iter().all(|pool| setup.graph.created(pool)) {
            self.bounds.idle();
        } else {
            let most = settings.record.pages_per_frame.max(settings.record.composite_pages);
            let mut repeats = *repeats;
            repeats[0] = Repeat { size: [most.into(), 2], ..Repeat::ONCE };
            let mut links = [Link { kernels: &[PROJECT_VIEW], repeat: 0 }; PARAM_SLOTS];
            links[0].kernels = &[BOUNDS];
            for (place, (link, repeat)) in links.iter_mut().zip(&mut repeats).enumerate().skip(1).take(views) {
                link.repeat = place as u16;
                // (marking stops where a view has no more tiles; its masks do not)
                let [_, _, width, height] = self.views[place - 1].rect;
                repeat.size = [width, height];
            }
            // views that share a set of targets share its masks
            let mut own = [0; VIEWS];
            let mut count = 0;
            for &view in &self.graph_views[..views] {
                if !own[..count].contains(&view) {
                    own[count] = view;
                    count += 1;
                }
            }
            let args = ChainArgs {
                repeats: &repeats[..1 + views],
                links: if setup.frame.served.asked() { &links[..1 + views] } else { &links[..1] },
                views: &own[..count],
                ..none
            };
            let bounds = ChainSpec { place: Place::Kind(place), ..bounds };
            let _ = self.bounds.setup(&bounds, setup, &args);
        }
        self.masks.ask(setup);
        if setup.frame.served.any() {
            self.masks.declare(setup);
            self.receivers.declare(setup.graph, settings, place);
        } else {
            self.receivers.idle();
        }
    }

    /// Reads the frame's lights: the sun's way when it casts shadows, how its shadow is read, and the shadowed spot and
    /// point lights.
    fn light(&mut self, frame: &FrameContext) -> Option<[f32; 3]> {
        self.lights.clear();
        let table = frame.scene.lights();
        let rows = (frame.scene.rows(LightTable::DESC.id) as usize).min(table.capacity() as usize);
        // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
        let (flags, kind, layers, position, direction, angles, size, filter, params) = unsafe {
            (
                table.column(LightTable::flags),
                table.column(LightTable::kind),
                table.column(LightTable::layer_mask),
                table.column(LightTable::position_range),
                table.column(LightTable::direction),
                table.column(LightTable::spot_angles),
                table.column(LightTable::source_size),
                table.column(LightTable::shadow_filter),
                table.column(LightTable::shadow_params),
            )
        };
        let casts = |row: usize| served::casts(flags[row], layers[row]);
        let soft = frame.settings.tier_flags & tier_flags::SOFT_SHADOWS != 0;
        for row in 1..rows {
            let point = kind[row] == light_kind::POINT;
            if !(point || kind[row] == light_kind::SPOT) || !casts(row) || self.lights.len() == self.lights.capacity() {
                continue;
            }
            let [x, y, z, range] = position[row].map(f64::from);
            let [_, normal_bias, softness, _] = params[row];
            let radius = if soft && filter[row] == shadow_filter::PCSS {
                f64::from(size[row]) * f64::from(softness).clamp(0.0, 1.0) / PHYSICAL_SOFTNESS
            } else {
                0.0
            };
            let [dx, dy, dz, _] = direction[row].map(f64::from);
            self.lights.push(Light {
                id: row as u32,
                point,
                pose: Pose {
                    position: [x, y, z],
                    direction: [dx, dy, dz],
                    angle: f64::from(angles[row][0]),
                    // 0: no limit
                    range: if range > 0.0 { range.min(RANGE_MOST) } else { RANGE_MOST },
                },
                softness: radius as f32,
                normal_bias,
                in_line: match frame.served.line(row as u32) {
                    Line::Any => InLine::Auto,
                    Line::First => InLine::First,
                    Line::Out => InLine::Never,
                },
                sampled: false,
            });
        }
        let sun = frame.lights.main as usize;
        self.sun = SunLook::default();
        let [x, y, z, _] = *direction.get(sun).filter(|_| sun != 0 && sun < rows && casts(sun))?;
        let [_, normal_bias, softness, _] = params[sun];
        let disc = if soft && filter[sun] == shadow_filter::PCSS { f64::from(size[sun]).to_degrees() } else { 0.0 };
        self.sun = SunLook { normal_bias, cone: disc * f64::from(softness) };
        Some([x, y, z])
    }

    /// Works out the frame's rows and sends what changed of them, with the parameters.
    fn prepare<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, settings: &Settings) -> Status {
        let [marking, pages, _] = all(settings.tier);
        if self.draws(frame.frame) {
            self.casters.say(&mut frame.frame.results);
            // what cannot be drawn yet is out of the casters before they are sent
            self.raster.prepare(frame, settings, &mut self.casters);
            let new = [casters::CASTER_ROWS, terrain::FRAME, crowds::PARAMS].map(|name| self.pages.is_new(frame.graph, name, 0));
            let there = frame.graph.targets(self.pages.pass()).is_some();
            let streams = frame.frame.scene.instances(frame.frame.casters.instances);
            let run = &self.pages;
            let status = self.casters.send(streams.as_ref(), new, |name, at, bytes| {
                if there {
                    run.write(&pages, frame, name, at, bytes)
                } else {
                    Status::Device
                }
            });
            if there && status != Status::Ok {
                return status;
            }
        }
        let number = frame.frame.settings.frame;
        let schedule = &mut self.schedule;
        self.pages.answers(&pages, frame.device, |_, frame, bytes| {
            let mut words = [0; chains::COUNTERS_BYTES / 4];
            for (word, bytes) in words.iter_mut().zip(bytes.as_chunks::<4>().0) {
                *word = u32::from_le_bytes(*bytes);
            }
            schedule.counted(frame, &words);
        });
        let new = self.pages.is_new(frame.graph, chains::PAGE_TABLE, 0);
        if new {
            self.schedule.reset(settings, number);
        }
        let sun = self.light(frame.frame);
        // As many lights as a view has slots all have their pages, seen or not: what a view turns to has them before it is
        // looked at. Of more, those that have no map of their own.
        let mut every = [0; locals::SLOTS];
        let kept = match every.get_mut(..self.lights.len()) {
            Some(every) => {
                every.iter_mut().zip(&self.lights).for_each(|(id, light)| *id = light.id);
                &*every
            }
            None => frame.frame.served.mapped(),
        };
        self.schedule.update(&Input {
            number,
            settings,
            sun,
            lights: &self.lights,
            views: &self.views,
            origin: frame.frame.settings.render_origin,
            shadow_distance: f64::from(frame.frame.settings.shadow_distance),
            casters: &self.casters.casters,
            missed: !new && !(self.ran_before && drawn_kept(frame.graph)),
            kept,
            wide: frame.frame.served.wide(),
        });
        if self.draws(frame.frame) && frame.graph.targets(self.pages.pass()).is_some() {
            let new = [casters::CASTER_ROWS, details::WORK].map(|name| self.pages.is_new(frame.graph, name, 0));
            let (run, maps) = (&self.pages, self.schedule.maps());
            let lights = self.lights.iter().filter_map(|light| maps.of(light.id));
            let write = |name: &str, at, bytes: &[u8]| run.write(&pages, frame, name, at, bytes);
            let status = self.casters.send_details(maps.sun_levels(), lights, new, write);
            if status != Status::Ok {
                return status;
            }
        }
        let (maps, record) = (self.schedule.maps(), &settings.record);
        let reading = Reading {
            columns: [record.static_pool_width, record.composite_pool_width].map(|side| u32::from(side) / chains::PAGE_TEXELS),
            bias: self.schedule.view_params(0)[vsm::layout::params::LOCAL_BIAS as usize],
        };
        frame.frame.served.laid_out(reading, |light| maps.of(light).map(|maps| maps.first));
        let params = bytes_of(self.schedule.param_words(self.views.len()));
        let mut status = self.marking.write(&marking, frame, chains::PARAMS, 0, params);
        for (name, words, sent) in [
            (chains::MAP_ROWS, self.schedule.map_words(), &mut self.sent_maps),
            (chains::LIGHT_ROWS, self.schedule.light_words(), &mut self.sent_lights),
        ] {
            if self.marking.is_new(frame.graph, name, 0) {
                sent.fill(0);
            }
            let differs = |(now, was): (&u32, &u32)| now != was;
            let Some(first) = words.iter().zip(&*sent).position(differs) else {
                continue;
            };
            let end = words.iter().zip(&*sent).rposition(differs).map_or(first, |last| last + 1);
            let bytes = bytes_of(&words[first..end]);
            let wrote = self.marking.write(&marking, frame, name, first as u64 * 4, bytes);
            if wrote == Status::Ok {
                sent[first..end].copy_from_slice(&words[first..end]);
            } else {
                status = wrote;
            }
        }
        status
    }

    fn perform<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        let Some(settings) = self.settings else {
            return Status::Ok;
        };
        let marks = run.has(self.marking.pass()) && frame.graph.targets(self.marking.pass()).is_some();
        if marks && self.marking.refusal().is_none() {
            let status = self.prepare(frame, &settings);
            if status != Status::Ok {
                return status;
            }
        }
        let chains = all(settings.tier);
        // (the marking ran before it, in this run of the kind's passes or in one before)
        if run.has(self.bounds.pass()) && frame.graph.targets(self.marking.pass()).is_some() {
            let status = self.write_reading(&chains[2], frame, &settings);
            if status != Status::Ok {
                return status;
            }
        }
        if self.masks.attach(frame.device).is_err() {
            return Status::Device;
        }
        let [marking, pages, bounds] = &chains;
        let mut status = self.marking.execute(marking, run, frame);
        // while the pages cannot be filled none is given out or counted as drawn
        if self.draws(frame.frame) && !self.raster.fills() {
            return status;
        }
        if status == Status::Ok {
            status = self.pages.execute(pages, run, frame);
        }
        if status == Status::Ok && self.pages.ran() {
            status = self.raster.execute(run, frame, &self.casters);
        }
        if status == Status::Ok {
            status = self.receivers.execute(run, frame, &self.schedule, &settings, self.sun);
        }
        if status == Status::Ok {
            status = self.bounds.execute(bounds, run, frame);
        }
        if status == Status::Ok && run.has(self.bounds.pass()) {
            self.offer(frame, &settings);
        }
        if status == Status::Ok && self.masks.execute(run, frame, &self.views, &self.graph_views).is_err() {
            status = Status::Device;
        }
        status
    }

    /// Writes what the bounds and each view's projection are told, a slot of `vsm.project` each.
    fn write_reading<D: Device>(
        &mut self,
        bounds: &ChainSpec<'_>,
        frame: &mut CoreFrame<'_, D>,
        settings: &Settings,
    ) -> Status {
        const SLOT: usize = masks::STRIDE / 4;
        let mut words = [0; PARAM_SLOTS * SLOT];
        let (record, slots) = (&settings.record, 1 + self.views.len());
        let columns = [record.static_pool_width, record.composite_pool_width];
        words[chains::POOL_COLUMNS_AT as usize / 4..][..2]
            .copy_from_slice(&columns.map(|width| u32::from(width) / chains::PAGE_TEXELS));
        for (place, out) in words.chunks_exact_mut(SLOT).take(slots).enumerate().skip(1) {
            let turn = if self.turning[place - 1] { frame.frame.settings.frame } else { 0 };
            masks::words(&mut out[..masks::WORDS], self.schedule.view_params(place - 1), record, self.sun, turn);
        }
        self.bounds.write(bounds, frame, chains::PROJECT, 0, bytes_of(&words[..slots * SLOT]))
    }

    /// Once the frame filled the pages and all that reads them is ready, its lights may read them in the next
    /// ([`Served`]).
    fn offer<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>, settings: &Settings) {
        let made = (frame.frame.device_epoch, *settings);
        self.whole = self.whole.filter(|&whole| whole == made);
        let read = self.pages.ran() && self.raster.filled() && self.bounds.ran() && self.masks.ready();
        if !read || (self.whole.is_none() && self.raster.waits(frame.pipelines)) {
            return;
        }
        self.whole = Some(made);
        let sun = if self.schedule.has_sun() { frame.frame.lights.main } else { 0 };
        let offer = Offer {
            epoch: made.0,
            settings: made.1,
            sun,
            free: self.schedule.maps().free_next(),
            settled: self.schedule.settled(),
        };
        frame.frame.served.offer(offer, self.schedule.readable(&self.lights));
    }
}

/// Where the pages are given out and drawn: where they are marked, or, in a World whose many lights choose their samples
/// there, after them, for the samples ask for pages too (`many_lights`). Before any pass that reads one all the same.
fn pages_place(frame: &FrameContext) -> PassKind {
    if frame.settings.tier_flags & tier_flags::MANY_LIGHTS != 0 { PassKind::GiReflections } else { PassKind::ManyLights }
}

/// Whether a pass declared from here on may ask for pages and read them in kernels of its own: the frame has all of them.
pub(super) fn readable(graph: &GraphState) -> bool {
    chains::SHARED.iter().chain(&chains::POOLS).all(|name| graph.created(name))
}

/// Whether what was drawn of the pages and worked out from it is what the page table counts on: a frame that did not
/// declare them gave them back, and the next one's hold zeros, which read as all shadow.
fn drawn_kept(graph: &GraphState) -> bool {
    let kept = |name: &str| graph.buffer(name).is_none() && graph.texture(name).is_none() || graph.history_valid(name);
    [chains::POOLS[0], chains::STILL_BOUNDS].into_iter().all(kept)
}

/// Whether the views of the graph's view `view` have masks this frame.
pub(super) fn masks_view(graph: &GraphState, view: u16) -> bool {
    graph.created_in(chains::MASKS[0], view)
}

/// How wide a pixel of view row `view` is that draws in `rect`, as its pages are asked for: a metre from the camera, metres;
/// below 0 for a view without a perspective, whose pixels are that wide at any distance.
pub(super) fn pixel_width(frame: &FrameContext, view: u32, rect: [u32; 4]) -> f32 {
    let lens = Lens::of(frame, view as usize);
    // SAFETY: as `see`'s.
    let scale = unsafe { frame.scene.views().column(ViewTable::dr_scale)[view as usize] };
    let height = rect[3].max(1) as f32 / if scale > 0.0 { scale } else { 1.0 };
    let pixel = 2.0 / (lens.projection[5].abs() * height);
    if lens.is_orthographic() { -pixel } else { pixel }
}

/// Calls `each` for every view the pages are marked for, with its place among them: the first [`VIEWS`] the geometry
/// pass draws, of a camera's own. **The first place is the World's main camera's**, whatever is drawn before it: the sun's
/// levels are centred on that one. A probe's face and a mirror's picture ask for no pages: they would centre the levels on
/// themselves, or take a camera's place.
pub(super) fn marked_views(frame: &FrameContext, graph: &GraphState, targets: &OwnTargets, mut each: impl FnMut(usize, Seen)) {
    let cameras = |found: &mut dyn FnMut(Seen)| {
        geometry_views(frame, graph, targets, |seen: Seen| {
            if seen.rect[2] != 0 && seen.rect[3] != 0 && !targets.is_face(seen.set) {
                found(seen);
            }
        });
    };
    let table = frame.scene.views();
    // SAFETY: as `see`'s.
    let flags = unsafe { table.column(ViewTable::flags) };
    let mut main = None;
    cameras(&mut |seen| {
        if main.is_none() && flags[seen.view] & view_flags::MAIN != 0 {
            main = Some(seen.view);
            each(0, seen);
        }
    });
    let mut place = usize::from(main.is_some());
    cameras(&mut |seen| {
        if place < VIEWS && main != Some(seen.view) {
            each(place, seen);
            place += 1;
        }
    });
}

impl Kind for VirtualShadows {
    const NAME: &'static str = Pass::VirtualShadows.name();
    const KEY: u8 = key::VIRTUAL_SHADOWS;
    const PASS_NAME: u32 = PASS_NAME;
    const KEYS: Option<u8> = Some(Pass::VirtualShadows.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        let lights = capacities.lights as usize;
        let most = ChainRoom { repeats: chains::REPEATS, runs: chains::RUNS, views: VIEWS };
        // (the tiers' chains have the same kernels and make as much)
        let reserved = all(0)
            .iter()
            .zip(self.runs())
            .all(|(chain, own)| own.reserve(chain, &most, chains::COUNTERS_BYTES));
        reserved
            && self.schedule.reserve(lights)
            && self.casters.reserve(capacities)
            && self.raster.reserve(capacities)
            && self.masks.reserve()
            && self.receivers.reserve()
            && room(&mut self.views, VIEWS)
            && room(&mut self.lights, lights)
            && fill(&mut self.sent_maps, MAPS * maps::ROW, 0)
            && fill(&mut self.sent_lights, LIGHT_ROWS * LIGHT, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before != Self::BEFORE || asked(frame).is_none() {
            return 0;
        }
        let sets = usize::from(frame.settings.view_count).clamp(1, 1 + MAX_OWN);
        let reads = if frame.served.any() { sets + receivers::PASSES } else { 0 };
        all(0).iter().map(ChainSpec::passes).sum::<usize>() + raster::PASSES + reads
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        if before != Self::BEFORE {
            return;
        }
        // (pages drawn without their bounds would read as all shadow for as long as they are kept; on a device that
        // cannot work the bounds out no light ever reads them)
        let bounded = self.bounds.ran() || self.bounds.refusal().is_some();
        self.ran_before = self.pages.ran() && (!self.raster.declared() || (self.raster.filled() && bounded));
        // (parts of the kernels' text are in modules of the kind's own, whose keys no spec holds back while it is a file
        // that is not there yet: the whole kind waits for it, and each light keeps the map it has)
        self.settings = asked(setup.frame).filter(|_| texts::there(vsm::TEXT));
        let mut repeats = [Repeat::ONCE; PARAM_SLOTS];
        if self.settings.is_some() {
            self.see(setup, &mut repeats);
            self.settings = self.settings.filter(|_| !self.views.is_empty());
        }
        match self.settings {
            Some(settings) => self.declare(setup, &settings, &repeats),
            None => {
                self.runs().into_iter().for_each(ChainRun::idle);
                self.raster.idle();
                self.masks.idle();
                self.receivers.idle();
            }
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.perform(run, frame)
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        if Masks::owns(key) {
            return Masks::MODULE;
        }
        all(0).iter().find_map(|chain| chain.module_key(key)).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        if Masks::owns(key) {
            text.push_str(Masks::TEXT);
            return true;
        }
        clusters::module_text(key, text) || all(0).iter().any(|chain| chain.module_text(key, text))
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        if Masks::owns(key) {
            return Label::new(Self::NAME, "pipeline", "masks");
        }
        let label = all(0).iter().find_map(|chain| chain.label_of(key));
        label.unwrap_or_else(|| Label::new(Self::NAME, "pipeline", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        all(0).iter().any(|chain| chain.is_compute(key))
    }

    fn pipeline_describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        self.masks.describe(key, shader, make)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let chains = all(0);
        let at = chains.iter().position(|chain| chain.is_compute(key))?;
        [&self.marking, &self.pages, &self.bounds][at].describe_compute(&chains[at], key, shader, make)
    }
}
