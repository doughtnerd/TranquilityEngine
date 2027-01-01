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

use alloc::vec::Vec;

use render_abi::tables::{light_flags, light_kind, pass_kind};
use render_abi::{Light, Pass, View};
use render_shader::lighting::pages::PAGED;

use super::locals::SLOTS;
use super::maps::LOCAL_ROWS;
use super::rows::Settings;
use crate::kernels::vsm::layout::NONE;
use crate::passes::scene::{room, CANVAS_KINDS};
use crate::FrameContext;

/// Lights with maps at most: a row a spot light.
pub const LIGHTS: usize = LOCAL_ROWS;
/// The slots a texel of one layer of the local lights' mask has bits for.
pub const NARROW: usize = SLOTS / 2;

/// What a frame that filled the pages offers the next one.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Offer {
    epoch: u32,
    settings: Settings,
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
    lights: Vec<u32>,
    /// The first row of each of [`Self::lights`]' maps, `NONE` for one without; empty until the maps' rows are made.
    maps: Vec<u32>,
    reading: Option<Reading>,
    /// More lights cast than [`NARROW`].
    wide: bool,
    /// Any light casts.
    asked: bool,
    /// The frame before's, which [`Self::plan`] takes.
    offer: Option<Offer>,
    offered_sun: u32,
    offered: Vec<u32>,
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
        room(&mut self.lights, LIGHTS) && room(&mut self.maps, LIGHTS) && room(&mut self.offered, LIGHTS)
    }

    /// Decides the frame's, after the lights stage chose the sun and before the shadow maps are planned.
    pub(crate) fn plan(&mut self, frame: &FrameContext) {
        (self.sun, self.wide, self.asked) = (0, false, false);
        self.lights.clear();
        self.maps.clear();
        self.reading = None;
        // (it is of the frame before alone)
        let offer = self.offer.take();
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
        let casting = (1..rows).filter(|&row| local(row)).count();
        self.wide = casting > NARROW;
        let sun = frame.lights.main as usize;
        let shines = sun != 0 && sun < rows && casts(flags[sun], layers[sun]);
        self.asked = shines || casting != 0;
        let now = Offer { epoch: frame.device_epoch, settings };
        // (another page's rows are other lights)
        if frame.scene.new_page || offer != Some(now) || !is_seen(frame) {
            return;
        }
        if shines && self.offered_sun == frame.lights.main {
            self.sun = self.offered_sun;
        }
        self.lights.extend(self.offered.iter().copied().filter(|&row| local(row as usize)));
    }

    /// The pages are filled and all that reads them is ready: `sun` (0: none) and `lights` may read them in the next frame.
    pub(super) fn offer(&mut self, epoch: u32, settings: &Settings, sun: u32, lights: impl Iterator<Item = u32>) {
        self.offered_sun = sun;
        self.offered.clear();
        self.offered.extend(lights.take(LIGHTS));
        self.offer = Some(Offer { epoch, settings: *settings });
    }

    /// The maps of the frame are laid out: `first` says the first row of a light's in `vsm.maps`.
    pub(super) fn laid_out(&mut self, reading: Reading, first: impl Fn(u32) -> Option<u32>) {
        self.maps.clear();
        self.maps.extend(self.lights.iter().map(|&light| first(light).unwrap_or(NONE)));
        self.reading = Some(reading);
    }

    /// The first row in `vsm.maps` of the light at row `light` of the light table, one that reads the pages this frame.
    /// Once the marking's pass began; `None` before.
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
        self.lights.iter().position(|&held| held == light).map(|at| PAGED | at as u32)
    }

    /// Whether any light reads the pages, so that the frame has the masks and what the lookups need.
    pub fn any(&self) -> bool {
        self.sun != 0 || !self.lights.is_empty()
    }

    /// The sun's row of the light table; 0: it has cascades, or there is none.
    pub fn sun(&self) -> u32 {
        self.sun
    }

    /// The spot and point lights' rows. A light's place here is its place among the rows the lookups read.
    pub fn lights(&self) -> &[u32] {
        &self.lights
    }

    /// Whether the local lights' mask takes two layers: more cast than one has bits for.
    pub(crate) fn wide(&self) -> bool {
        self.wide
    }

    /// What the plan of the lights' own maps leaves out.
    pub(crate) fn left_out(&self) -> render_plan::shadows::Paged<'_> {
        render_plan::shadows::Paged { sun: self.sun, locals: &self.lights }
    }
}
