//! Which lights read their shadows of the pages in a frame (CM4, task D8b3b): the one answer the shadow plan, the lights'
//! rows, the masks and the lookups all go by, so that no light has two shadows or none.
//!
//! **A frame ends with an offer, and the next one takes it.** The shadow maps a light has of its own are planned before
//! anything is drawn; whether the pages can be read is known when they are drawn. So the frame that filled the pages, with
//! every pipeline of theirs and of the masks ready, offers its sun and the lights that have maps ([`Served::offer`]); the
//! next [`Served::plan`] takes the offer and leaves those lights out of the plan of cascades and local maps. Until then each
//! light keeps the map it had: in the first frames, while pipelines compile, on a new device, after another tier or another
//! page, on a device that lacks what a kernel needs (ruling R171), and in the first frame of a light. The maps' schedule
//! keeps the rows of every light it finds here for the whole of the frame (`schedule.rs`).
//!
//! **Which local lights**, of those that cast: all of them while there are no more than a view has slots, sixteen, whether a
//! view sees them or not. Of more, those that hold a slot in every view that sees them; the others keep a map of their own.
//! Unreal's virtual maps hold every light and drop none; here a view's pixels ask for the pages of sixteen lights at most.
//!
//! **Where many lights' rays read the pages** ([`Served::traced`]; K120) a light of their table needs no slot: its samples ask
//! for its pages, and the rays shadow it. Then every casting light is served, as many as there are rows for maps, and no light
//! of the frame has a map of its own ([`Way::Traced`]). That is what makes it safe: with no map of its own in the frame, every
//! view binds the pages (`receivers::pages_of`), so whatever reads a light that no mask holds looks its pages up:
//!
//! | Who reads a light of the table | How, in such a frame |
//! |---|---|
//! | an opaque surface the rays lit | the rays |
//! | one they did not: a kernel is made again, a view they do not light, many lights turned off this frame | a lookup |
//! | a blended surface, a probe's face, a mirror | a lookup, as of any light |
//! | the fog | the rays of its volume, else a lookup |
//! | a surface with lobes of its own | its mask: while one is drawn the table's lights take the slots the others leave |
//!
//! So a light that leaves the table, or a view that joins, is shadowed in that very frame, and the next one gives out slots.
//! **The change to it waits for the pages.** The lights that are not served yet are given maps beside their own
//! ([`Served::mapped`]) until a frame has come back that had no page left to draw ([`Offer::settled`]). **The change from it
//! does not**: a second sun, more lights than there are rows, more lights past the table than slots. Then the plan of that
//! frame gives every light its own map again that has no slot in the masks.
//!
//! Unreal's MegaLights do the same where a light's shadow method is its virtual shadow map: the sampling marks the pages, and
//! nothing else of the light is drawn.

use alloc::vec::Vec;

use render_abi::tables::{light_flags, light_kind, pass_kind};
use render_abi::{Light, Pass, View};
use render_shader::lighting::pages::PAGED;

use super::locals::SLOTS;
use super::maps::{FreeRows, LOCAL_ROWS};
use super::rows::Settings;
use crate::kernels::vsm::layout::NONE;
use crate::passes::scene::{room, CANVAS_KINDS};
use crate::FrameContext;

/// Lights with maps at most: a row a spot light.
pub const LIGHTS: usize = LOCAL_ROWS;
/// The slots a texel of one layer of the local lights' mask has bits for.
pub const NARROW: usize = SLOTS / 2;

/// What a frame that filled the pages offers the next one, beside its lights.
#[derive(Clone, Copy, Debug)]
pub(super) struct Offer {
    pub epoch: u32,
    pub settings: Settings,
    /// The sun's row; 0: none.
    pub sun: u32,
    /// The rows the next frame has for lights that have none.
    pub free: FreeRows,
    /// No page waits to be drawn of any light that has maps.
    pub settled: bool,
}

/// A light with maps in the frame that offers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Offered {
    pub light: u32,
    pub point: bool,
    /// The masks hold it wherever it is seen ([`super::schedule::Schedule::readable`]).
    pub masked: bool,
}

/// How the frame's local lights are read of the pages. The module's notes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Way {
    /// By a slot of the masks each.
    #[default]
    Masked,
    /// Every casting light is served, those of the many lights' table by their rays.
    Traced,
}

/// How a light stands in line for a slot of the masks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Line {
    /// As any other.
    Any,
    /// Before the lights the rays shadow.
    First,
    /// It takes none.
    Out,
}

/// What a kernel is told that reads the local lights' pages where the masks do not (the many lights' rays and the pages
/// their samples ask for).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    /// How many pages wide the pool of the still pages is, and the composed ones'.
    pub columns: [u32; 2],
    /// What is added to the mips of the local lights' maps, a float's bits.
    pub bias: u32,
}

/// The lights whose shadows the frame reads of the pages.
#[derive(Debug, Default)]
pub struct Served {
    /// The frame's.
    sun: u32,
    way: Way,
    /// The lights, then the ones that are given maps and read by the rays alone ([`Self::mapped`]): `count` of them are
    /// served.
    lights: Vec<u32>,
    count: usize,
    /// The first row of each of `lights`' maps, `NONE` for one without; empty until the maps' rows are made.
    maps: Vec<u32>,
    reading: Option<Reading>,
    /// More lights may be in the masks than [`NARROW`].
    wide: bool,
    /// Any light casts.
    asked: bool,
    /// The frame before's, which [`Self::plan`] takes.
    offer: Option<Offer>,
    offered: Vec<Offered>,
    /// The frame before's rays read the pages ([`Self::traced`]).
    traced: bool,
    /// The lights of the many lights' table then, and whether a surface with lobes of its own is drawn.
    sampled: Vec<u32>,
    lobes: bool,
    /// The lights that cast, this frame's once it is planned; empty while there are more than can have maps.
    casting: Vec<u32>,
}

/// Whether the row of `flags`, `kind` and `layers` is a spot or point light that casts shadows.
pub fn casts(flags: u16, layers: u32) -> bool {
    const ON: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
    flags & ON == ON && layers != 0
}

/// Whether some view that is a camera's own draws a geometry pass, so that the maps have a view to mark for.
fn is_seen(frame: &FrameContext) -> bool {
    if frame.scene.rows(View::DESC.id) == 0 || frame.scene.rows(Pass::DESC.id) == 0 {
        return false;
    }
    let (passes, views) = (frame.scene.passes(), frame.scene.views());
    // SAFETY: read after the scene stage published the tables, and nothing writes them inside a call into the core.
    let (kinds, of, wants, view_kinds) = unsafe {
        (
            passes.column(Pass::kind),
            passes.column(Pass::view),
            views.column(View::geometry_targets),
            views.column(View::kind),
        )
    };
    let rows = usize::from(frame.settings.view_count).min(wants.len());
    (0..usize::from(frame.settings.pass_count).min(kinds.len())).any(|pass| {
        let view = usize::from(of[pass]);
        kinds[pass] == pass_kind::GEOMETRY && view < rows && wants[view] != 0 && CANVAS_KINDS.contains(&view_kinds[view])
    })
}

impl Served {
    pub(crate) fn reserve(&mut self) -> bool {
        room(&mut self.lights, LIGHTS)
            && room(&mut self.maps, LIGHTS)
            && room(&mut self.offered, LIGHTS)
            && room(&mut self.sampled, LIGHTS)
            && room(&mut self.casting, LIGHTS)
    }

    /// Decides the frame's, after the lights stage chose the sun and before the shadow maps are planned.
    pub(crate) fn plan(&mut self, frame: &FrameContext) {
        let before = core::mem::take(&mut self.way);
        (self.sun, self.count, self.wide, self.asked) = (0, 0, false, false);
        self.lights.clear();
        self.maps.clear();
        self.reading = None;
        // (they are of the frame before alone)
        let (offer, traced) = (self.offer.take(), core::mem::take(&mut self.traced));
        let Some(settings) = super::asked(frame) else {
            return;
        };
        let table = frame.scene.lights();
        // SAFETY: as `is_seen`'s.
        let (flags, kinds, layers) = unsafe {
            (table.column(Light::flags), table.column(Light::kind), table.column(Light::layer_mask))
        };
        let rows = (frame.scene.rows(Light::DESC.id) as usize).min(flags.len());
        let local = |row: usize| {
            row != 0
                && row < rows
                && matches!(kinds[row], light_kind::SPOT | light_kind::POINT)
                && casts(flags[row], layers[row])
        };
        let casting = || (1..rows).filter(|&row| local(row));
        let count = casting().count();
        // (one that is new this frame may yet be the table's)
        let plain = casting().take(LIGHTS + 1).map(|row| row as u32);
        let plain = plain.filter(|row| self.casting.contains(row) && !self.sampled.contains(row)).count();
        self.casting.clear();
        if count <= LIGHTS {
            self.casting.extend(casting().map(|row| row as u32));
        }
        self.wide = count > NARROW;
        let sun = frame.lights.main as usize;
        let shines = sun != 0 && sun < rows && casts(flags[sun], layers[sun]);
        self.asked = shines || count != 0;
        // (another page's rows are other lights)
        let made = (frame.device_epoch, settings);
        let Some(offer) = offer.filter(|offer| (offer.epoch, offer.settings) == made) else {
            return;
        };
        if frame.scene.new_page || !is_seen(frame) {
            return;
        }
        if shines && offer.sun == frame.lights.main {
            self.sun = offer.sun;
        }
        // whether every shadow of the frame can be of the pages
        let others = (1..rows).any(|row| row != sun && kinds[row] == light_kind::DIRECTIONAL && casts(flags[row], layers[row]));
        let point = |row: usize| kinds[row] == light_kind::POINT;
        let of = |row: usize| self.offered.iter().find(|offered| offered.light as usize == row);
        let mut free = offer.free;
        // (the schedule gives them rows in this order)
        let fits = count <= LIGHTS
            && casting().all(|row| of(row).is_some_and(|offered| offered.point == point(row)) || free.take(point(row)));
        let may = traced && !others && shines == (self.sun != 0) && fits && plain <= SLOTS;
        let here = |offered: &&Offered| local(offered.light as usize);
        if may && (before == Way::Traced || (offer.settled && casting().all(|row| of(row).is_some()))) {
            self.way = Way::Traced;
            self.lights.extend(self.offered.iter().filter(here).map(|offered| offered.light));
            self.add();
            self.count = self.lights.len();
            let masked = self.lights.iter().filter(|&&light| self.line(light) != Line::Out).count();
            self.wide = masked > NARROW;
            return;
        }
        self.lights.extend(self.offered.iter().filter(here).filter(|offered| offered.masked).map(|offered| offered.light));
        self.count = self.lights.len();
        if may {
            self.add();
        }
    }

    /// Adds the lights that cast and are not among them yet.
    fn add(&mut self) {
        for &light in &self.casting {
            if !self.lights.contains(&light) {
                self.lights.push(light);
            }
        }
    }

    /// The pages are filled and all that reads them is ready: the sun and `lights` may read them in the next frame.
    pub(super) fn offer(&mut self, offer: Offer, lights: impl Iterator<Item = Offered>) {
        self.offered.clear();
        self.offered.extend(lights.take(LIGHTS));
        self.offer = Some(offer);
    }

    /// The many lights' rays lit every picture of a camera's this frame, reading the pages their samples asked for:
    /// for `lights`, the rows of the light table theirs holds. `lobes`: surfaces with lobes of their own are drawn, which the
    /// rays do not light.
    pub(crate) fn traced(&mut self, lobes: bool, lights: impl Iterator<Item = u32>) {
        self.sampled.clear();
        self.sampled.extend(lights.filter(|light| self.casting.contains(light)).take(LIGHTS));
        (self.traced, self.lobes) = (true, lobes);
    }

    /// How the light at row `light` stands in line for a slot of the masks.
    pub(super) fn line(&self, light: u32) -> Line {
        match self.way {
            Way::Masked => Line::Any,
            Way::Traced if !self.sampled.contains(&light) => Line::First,
            Way::Traced if self.lobes => Line::Any,
            Way::Traced => Line::Out,
        }
    }

    /// The maps of the frame are laid out: `first` says the first row of a light's in `vsm.maps`.
    pub(super) fn laid_out(&mut self, reading: Reading, first: impl Fn(u32) -> Option<u32>) {
        self.maps.clear();
        self.maps.extend(self.lights.iter().map(|&light| first(light).unwrap_or(NONE)));
        self.reading = Some(reading);
    }

    /// The first row in `vsm.maps` of the light at row `light` of the light table, one of [`Self::mapped`]. Once the
    /// marking's pass began; `None` before.
    pub(crate) fn map_of(&self, light: u32) -> Option<u32> {
        let at = self.lights.iter().position(|&held| held == light)?;
        self.maps.get(at).copied().filter(|&first| first != NONE)
    }

    /// What the kernels are told that read those maps, as [`Self::map_of`].
    pub(crate) fn reading(&self) -> Option<Reading> {
        self.reading
    }

    /// Whether any light of the frame casts, so that the masks have something to say: their kernel runs from the first frame,
    /// before any light reads them.
    pub(crate) fn asked(&self) -> bool {
        self.asked
    }

    /// What `Light.shadow` holds of the light at row `light` when its shadow is read of the pages; `None` for one with maps
    /// of its own, or none.
    pub(crate) fn shadow_of(&self, light: u32) -> Option<u32> {
        if light != 0 && light == self.sun {
            return Some(PAGED);
        }
        self.lights().iter().position(|&held| held == light).map(|at| PAGED | at as u32)
    }

    /// Whether any light reads the pages, so that the frame has the masks and what the lookups need.
    pub fn any(&self) -> bool {
        self.sun != 0 || self.count != 0
    }

    /// The sun's row of the light table; 0: it has cascades, or there is none.
    pub fn sun(&self) -> u32 {
        self.sun
    }

    /// The spot and point lights' rows. A light's place here is its place among the rows the lookups read.
    pub fn lights(&self) -> &[u32] {
        &self.lights[..self.count]
    }

    /// [`Self::lights`], and the lights that have maps of their own still and are given these beside them.
    pub(super) fn mapped(&self) -> &[u32] {
        &self.lights
    }

    /// Whether the local lights' mask takes two layers: more may be in it than one has bits for.
    pub(crate) fn wide(&self) -> bool {
        self.wide
    }

    /// What the plan of the lights' own maps leaves out.
    pub(crate) fn left_out(&self) -> render_plan::shadows::Paged<'_> {
        render_plan::shadows::Paged { sun: self.sun, locals: self.lights() }
    }
}
