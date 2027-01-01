//! What the frame asks of the pages (`render/vsm/shadows.ts`' `setMaps` and `writeCommon`, and what
//! `babylon/virtualShadowTask.ts` gives it): from the frame's sun, lights and views, the words of `vsm.maps`,
//! `vsm.lights` and `vsm.params`. It remembers what the pages are of; [`Schedule::reset`] is for pages that are new.

use alloc::vec::Vec;

use super::locals::{Eye, Light, LocalMap, LocalMaps, ViewSlots, SLOTS};
use super::maps::{MapTable, Place, Sun, LOCAL_ROWS, MAPS, ROW};
use super::pressure::{Pace, Pressure};
use super::served::{Offered, NARROW};
use super::rows::{
    forward_lights, view_lights, Casters, Common, Froxels, Settings, ViewWords, FORWARD_FIRST, LIGHT, LIGHT_ROWS,
    PARAM_SLOTS, SLOT, VIEWS,
};
use crate::kernels::vsm::layout::counters;
use crate::passes::kinds::screen_pass::Lens;
use crate::passes::scene::fill;

/// A view the pages are marked for.
#[derive(Clone, Copy, Debug)]
pub struct View {
    /// The host's number of it, the same from frame to frame.
    pub id: u32,
    pub lens: Lens,
    pub view_projection: [f32; 16],
    /// Its rectangle of its targets, pixels from the top left, and the targets' size.
    pub rect: [u32; 4],
    pub targets: [u32; 2],
    /// The height it would draw at without dynamic resolution, pixels.
    pub height: f32,
    pub froxels: Option<Froxels>,
}

impl View {
    fn eye(&self) -> Eye {
        let v = self.lens.view.map(f64::from);
        Eye {
            view_projection: self.view_projection.map(f64::from),
            depth: [v[2], v[6], v[10], v[14]],
            near: f64::from(self.lens.near),
            far: f64::from(self.lens.far),
            place: self.lens.eye().map(f64::from),
        }
    }
}

/// A frame, as the schedule takes it.
#[derive(Clone, Copy, Debug)]
pub struct Input<'a> {
    /// The device frame's number.
    pub number: u32,
    pub settings: &'a Settings,
    /// Where the light of the sun that casts shadows goes.
    pub sun: Option<[f32; 3]>,
    /// The shadowed spot and point lights.
    pub lights: &'a [Light],
    /// At most [`VIEWS`]; the sun's levels are centred on the first.
    pub views: &'a [View],
    /// The render origin in the world, metres.
    pub origin: [f64; 3],
    pub shadow_distance: f64,
    pub casters: &'a Casters,
    /// Every page is drawn again: the frame before's flags never reached the kernels.
    pub missed: bool,
    /// The lights that have maps here whether a view sees them or not, and keep their slots for this frame if nearer ones
    /// come: those with no map of their own ([`super::Served::lights`]), and those that are to have none.
    pub kept: &'a [u32],
    /// A view has all its slots, not the first half of them alone ([`super::Served::wide`]).
    pub wide: bool,
}

/// What the schedule reads of the counters.
const COUNTED: [u32; 6] = [
    counters::REQUESTED,
    counters::FAILURES,
    counters::DRAWN,
    counters::PAIRS,
    counters::PAIRS_DROPPED,
    counters::PENDING,
];

/// The slots of the view `id`.
#[derive(Debug, Default)]
struct Kept {
    id: Option<u32>,
    slots: ViewSlots,
}

#[derive(Debug, Default)]
pub struct Schedule {
    maps: MapTable,
    locals: LocalMaps,
    /// By the views' places this frame.
    views: [Kept; VIEWS],
    /// How many there are.
    seen: usize,
    pressure: Pressure,
    pace: Pace,
    /// The frames the maps have lived.
    frame: u32,
    origin: [f64; 3],
    /// The device frame of the last counters taken, and what they were.
    counted: u32,
    counts: [u32; COUNTED.len()],
    /// The device frame a light last got maps in that had none, and whether every page asked for was drawn in the last
    /// frame counted, which is that one or came after it.
    mapped: u32,
    settled: bool,
    params: Vec<u32>,
    lights: Vec<u32>,
}

impl Schedule {
    /// Makes room for `lights` light rows, the only place it allocates.
    pub fn reserve(&mut self, lights: usize) -> bool {
        self.maps.reserve()
            && self.locals.reserve(LOCAL_ROWS)
            && self.views.iter_mut().all(|view| view.slots.reserve(lights))
            && fill(&mut self.params, PARAM_SLOTS * SLOT, 0)
            && fill(&mut self.lights, LIGHT_ROWS * LIGHT, 0)
    }

    /// The pages of device frame `frame` are new, and so are their counters: there is nothing before them.
    pub fn reset(&mut self, settings: &Settings, frame: u32) {
        self.maps.reset(settings.record.first_level.into(), settings.record.last_level.into());
        self.locals.reset();
        for view in &mut self.views {
            view.id = None;
        }
        (self.pressure, self.pace) = (Pressure::default(), Pace::default());
        self.counted = frame.wrapping_sub(1);
        self.counts = [0; COUNTED.len()];
        (self.mapped, self.settled) = (frame, false);
    }

    /// The counters as they stood after device frame `frame`. The kernels add to them and nothing clears them, so a
    /// steady frame sends the device its parameters alone: what a frame counted is what they grew by. Those of a frame
    /// before the pages were new are another buffer's.
    pub fn counted(&mut self, frame: u32, words: &[u32]) {
        if words.len() < counters::WORDS as usize || frame.wrapping_sub(self.counted) as i32 <= 0 {
            return;
        }
        let counts = COUNTED.map(|word| words[word as usize]);
        let [requested, failures, drawn, pairs, dropped, pending] =
            core::array::from_fn(|at| counts[at].wrapping_sub(self.counts[at]));
        self.pressure.step(requested, failures);
        self.pace.step(drawn, pairs, dropped);
        (self.counted, self.counts) = (frame, counts);
        let left = failures != 0 || dropped != 0 || pending != 0;
        self.settled = !left && frame.wrapping_sub(self.mapped) as i32 >= 0;
    }

    /// Works out the frame's words.
    pub fn update(&mut self, input: &Input<'_>) {
        self.frame = self.frame.wrapping_add(1);
        self.place_views(input.views);
        self.seen = input.views.len();
        let most = if input.wide { SLOTS } else { NARROW };
        for (kept, view) in self.views.iter_mut().zip(input.views) {
            kept.slots.update(input.lights, &view.eye(), input.kept, most);
        }
        self.locals.shift([0, 1, 2].map(|axis| input.origin[axis] - self.origin[axis]));
        self.origin = input.origin;
        self.locals.begin();
        let of = |id: u32| input.lights.iter().find(|light| light.id == id);
        // the lights with no other map first, then what the views see
        let slots = self.views[..self.seen].iter().flat_map(|kept| kept.slots.slots().iter().flatten());
        for id in input.kept.iter().copied().chain(slots.map(|slot| slot.light)) {
            if let Some(light) = of(id) {
                self.locals.give(light);
            }
        }
        self.locals.end();

        let sun = input.sun.map(|direction| Sun { direction, casters: input.casters.bounds, invalidate: false });
        let place = Place {
            centre: input.views.first().map_or([0.0; 3], |view| view.lens.eye()),
            origin: input.origin,
            shadow_distance: input.shadow_distance,
        };
        let maps = &self.maps;
        if self.locals.given().any(|local| maps.of(local.id).is_none()) {
            (self.mapped, self.settled) = (input.number, false);
        }
        self.maps.update(sun.as_ref(), self.locals.given(), &place);
        if input.casters.overflowed || input.missed {
            self.maps.invalidate_all();
        }
        self.write(input);
    }

    /// Puts each view's slots at its place; a view that had none starts with none.
    fn place_views(&mut self, views: &[View]) {
        for (place, view) in views.iter().enumerate() {
            let rest = &self.views[place..];
            let later = |kept: &Kept| views[place + 1..].iter().any(|view| kept.id == Some(view.id));
            let own = rest.iter().position(|kept| kept.id == Some(view.id));
            // (there are as many as there may be views, so one is not a later view's)
            let Some(at) = own.or_else(|| rest.iter().position(|kept| !later(kept))) else {
                continue;
            };
            self.views.swap(place, place + at);
            if own.is_none() {
                self.views[place].id = Some(view.id);
                self.views[place].slots.reset();
            }
        }
        for kept in &mut self.views[views.len()..] {
            kept.id = None;
        }
    }

    fn write(&mut self, input: &Input<'_>) {
        let common = Common {
            settings: input.settings,
            maps: &self.maps,
            casters: input.casters,
            frame: self.frame,
            bias: self.pressure.bias(),
            pages: self.pace.pages(input.settings.record.pages_per_frame.into()),
        };
        let mut slots = self.params.chunks_exact_mut(SLOT);
        if let Some(frame) = slots.next() {
            common.write(frame, None);
        }
        let (of_views, forward) = self.lights.split_at_mut(FORWARD_FIRST * LIGHT);
        let mut of_views = of_views.chunks_exact_mut(SLOTS * LIGHT);
        for (place, view) in input.views.iter().enumerate() {
            let (Some(slot), Some(rows)) = (slots.next(), of_views.next()) else {
                break;
            };
            let kept = &self.views[place].slots;
            common.write(slot, Some(place));
            ViewWords {
                lens: &view.lens,
                rect: view.rect,
                targets: view.targets,
                height: view.height,
                lights: kept.used(),
                place,
                froxels: view.froxels,
            }
            .write(slot);
            view_lights(rows, kept, &self.maps, view.rect);
        }
        forward_lights(forward, self.locals.given(), &self.maps);
    }

    /// The lights of `lights`, this frame's, that have maps, and whether the masks of the next frame can hold each: it has a
    /// slot in every view that sees it, or there are slots for all.
    pub fn readable<'a>(&'a self, lights: &'a [Light]) -> impl Iterator<Item = Offered> + 'a {
        let all = lights.len() <= SLOTS;
        let slotted = |id: u32| {
            let views = &self.views[..self.seen];
            views.iter().all(|kept| kept.slots.reads(id) != Some(false)) && views.iter().any(|kept| kept.slots.reads(id).is_some())
        };
        let mapped = lights.iter().filter(|light| self.maps.of(light.id).is_some());
        mapped.map(move |light| Offered { light: light.id, point: light.point, masked: all || slotted(light.id) })
    }

    /// Whether every page that was asked for is drawn, of every light that has maps, as far as the counters that came say.
    pub fn settled(&self) -> bool {
        self.settled
    }

    /// Whether the frame's sun has its levels.
    pub fn has_sun(&self) -> bool {
        self.maps.coarse().is_some()
    }

    pub fn maps(&self) -> &MapTable {
        &self.maps
    }

    /// Light `id`'s maps, for what turns a row of the light table into theirs.
    pub fn local(&self, id: u32) -> Option<&LocalMap> {
        self.locals.given().find(|local| local.id == id)
    }

    /// The slot of light `id` in the view at place `view`; `None` where that view asks for no page of it.
    pub fn slot_of(&self, view: usize, id: u32) -> Option<usize> {
        let slots = self.views[..self.seen].get(view)?.slots.slots();
        slots.iter().position(|slot| slot.is_some_and(|slot| slot.light == id))
    }

    /// The parameters of the view at place `view`.
    pub fn view_params(&self, view: usize) -> &[u32] {
        &self.params[(1 + view) * SLOT..][..SLOT]
    }

    /// The rows of `vsm.maps`. Row `m`'s `TEXEL` is how fine the map is that a page's `item.MAP` names.
    pub fn map_words(&self) -> &[u32] {
        self.maps.words()
    }

    /// The rows of `vsm.lights`: each view's sixteen, then the frame's.
    pub fn light_words(&self) -> &[u32] {
        &self.lights
    }

    /// The parameters of the frame and `views` views.
    pub fn param_words(&self, views: usize) -> &[u32] {
        &self.params[..(1 + views) * SLOT]
    }
}

const _: () = assert!(MAPS * ROW * 4 == 14080 && LIGHT_ROWS * LIGHT * 4 == 5120, "the buffers of the generated tiers");
