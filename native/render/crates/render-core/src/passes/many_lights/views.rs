//! The views the pass lights, and what each is told: the schedule of `src/engine/render/manyLights/create.ts`' `setView`
//! and `encodeView`.
//!
//! **Which.** The views the geometry pass draws that are a picture of the World a player looks at: no probe's face and no
//! mirror (a single frame's samples would stand in them as noise), and none seen along parallel lines or through a lens
//! that looks aside, whose rays the kernels do not know. The first [`VIEWS`] of them; another is lit by the loop.
//!
//! **A view keeps its history, not its place.** A slot is a view's by its `View.view_id` for as long as it is drawn, so a
//! view that leaves takes nothing of another's, and one that comes back begins anew. A view of the shared targets has
//! the slot's own graph view; one of a target set of its own has that set's.

use render_abi::View;

use super::changes::Told;
use super::rules::Tier;
use crate::graph::GraphState;
use crate::kernels::lights::layout::{params, view_flags, GRID_COARSE, GRID_SLICES, GRID_TILE, LIST_TILE};
use crate::passes::kinds::screen_pass::{geometry_views, view_of, Kept, Lens, Seen};
use crate::passes::scene::OwnTargets;
use crate::FrameContext;

/// The most views it lights in a frame.
pub const VIEWS: usize = 4;
/// The graph view of the first slot: after those of the target sets (`scene::MAX_OWN`).
const FIRST: u16 = 8;
const _: () = assert!(
    crate::passes::scene::MAX_OWN < FIRST as usize && FIRST as usize + VIEWS <= crate::graph::MAX_VIEWS as usize
);

/// How far from its middle a lens may look, pixels: a temporal pass's jitter does.
const ASIDE: f32 = 1.5;
/// The far plane of a view without one, metres (`create.ts`' `NO_FAR_PLANE`).
const NO_FAR: f32 = 10_000.0;
/// A light that adds less than this to a white surface does not reach it (`create.ts`' `LIGHT_THRESHOLD`).
const THRESHOLD: f32 = 0.001;
/// The levels of the depth chain (`depthChain.ts`' `CHAIN_LEVELS`).
pub const CHAIN_LEVELS: u32 = 6;
/// A frame's number goes round here.
const FRAMES: u32 = 0x4000_0000;

pub const WORDS: usize = params::WORDS as usize;
/// The words of the depth chain's parameters (`depthChain.ts`' `CHAIN_PARAMS`).
pub const CHAIN_WORDS: usize = 8;

/// A view lit this frame.
#[derive(Clone, Copy, Debug)]
pub struct Lit {
    /// Its slot, its row of the view table, and the graph view its resources are made in.
    pub slot: usize,
    pub row: usize,
    pub view: u16,
    pub now: Kept,
    pub lens: Lens,
    /// The frame before's world to clip space, seen from this frame's origin, y down.
    previous: [f32; 16],
    exposure: f32,
    /// The pass lit this very view, as it is, in the frame before.
    pub goes_on: bool,
    /// The World's origin is where it was then: the lights of that frame stand where its table had them.
    still: bool,
    /// How many frames of it were lit since it last began.
    frame: u32,
}

#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    kept: Option<Kept>,
    frame: u32,
    /// The last frame it had was lit.
    lit: bool,
}

/// The slots, and the frame's views in their order.
#[derive(Debug, Default)]
pub struct Views {
    slots: [Slot; VIEWS],
    lit: [Option<Lit>; VIEWS],
    /// The frame's target sets the geometry pass draws, as bits.
    pub sets: u16,
    whole: bool,
}

/// `at / of`, up.
const fn over(at: u32, of: u32) -> u32 {
    at.div_ceil(of)
}

/// The grids of a view of `size` pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Grids {
    pub tiles: [u32; 2],
    pub coarse: [u32; 2],
    pub lists: [u32; 2],
    pub samples: [u32; 2],
    /// The depth chain's first level.
    pub chain: [u32; 2],
}

impl Grids {
    pub fn of(size: [u32; 2], tier: &Tier) -> Grids {
        let tiles = size.map(|side| over(side, GRID_TILE));
        Grids {
            tiles,
            coarse: tiles.map(|side| over(side, GRID_COARSE)),
            lists: size.map(|side| over(side, LIST_TILE)),
            samples: size.map(|side| over(side, tier.stride)),
            chain: tiles.map(|side| side * GRID_TILE),
        }
    }
}

impl Lit {
    pub fn size(&self) -> [u32; 2] {
        [self.now.rect[2], self.now.rect[3]]
    }

    pub fn origin(&self) -> [u32; 2] {
        [self.now.rect[0], self.now.rect[1]]
    }

    /// Where the far plane is for the kernels, whose sky begins there.
    pub fn far(&self) -> f32 {
        if self.lens.far < 1.0e29 { self.lens.far } else { NO_FAR }
    }

    /// The scale of a pixel's place to its ray a metre away: down is up.
    fn project(&self) -> [f32; 2] {
        let p = &self.lens.projection;
        [1.0 / p[0], -1.0 / p[5]]
    }

    /// `MlParams`. `cut`: nothing of the frame before is this view's. Radiance is linear and not exposed, in and out; the
    /// view's exposure only weighs what of it is seen. `changed`: the lights that went and came since the frame before.
    pub fn params(&self, tier: &Tier, lights: u32, changed: Told, pool: u32, cut: bool) -> [u32; WORDS] {
        let mut words = [0; WORDS];
        // (after a cut nothing of them is in the view's history; as the origin moves the filter finds the change itself)
        let changed = if cut || !self.still { Told::default() } else { changed };
        let size = self.size();
        let grids = Grids::of(size, tier);
        let sides = size.map(|side| side as f32);
        let p = &self.lens.projection;
        let mut put = |at: u32, values: &[f32]| {
            for (word, value) in words[at as usize..].iter_mut().zip(values) {
                *word = value.to_bits();
            }
        };
        put(params::VIEW, &self.lens.view);
        put(params::INVERSE_VIEW, &self.lens.world());
        put(params::PREVIOUS_CLIP, &self.previous);
        put(params::SIZE, &sides);
        put(params::INVERSE_SIZE, &sides.map(|side| 1.0 / side));
        put(params::NEAR, &[self.lens.near]);
        put(params::FAR, &[self.far()]);
        let [across, down] = self.project();
        put(params::PROJECT_X, &[across]);
        put(params::PROJECT_Y, &[down]);
        put(params::JITTER, &[p[8] * sides[0] / 2.0, -p[9] * sides[1] / 2.0]);
        put(params::EXPOSURE, &[self.exposure]);
        put(params::THRESHOLD, &[THRESHOLD]);
        // a view that goes on has the size it had: another size is another history
        put(params::PREVIOUS_SIZE, &sides);
        for (at, value) in [
            (params::TILES_X, grids.tiles[0]),
            (params::TILES_Y, grids.tiles[1]),
            (params::COARSE_X, grids.coarse[0]),
            (params::COARSE_Y, grids.coarse[1]),
            (params::LIGHT_COUNT, lights),
            (params::FRAME, self.frame),
            (params::POOL_CAPACITY, pool),
            (params::CELL_LIGHTS, tier.cell_lights),
            (params::GRID_LIGHTS, tier.grid_lights),
            (params::LIST_LIGHTS, tier.list_lights),
            (params::SAMPLES, tier.samples),
            (params::SAMPLE_STRIDE, tier.stride),
            (params::SCREEN_STEPS, tier.steps),
            (params::DEPTH_LEVELS, CHAIN_LEVELS),
            (params::FLAGS, view_flags::DEPTH_SKIP | if cut { view_flags::CUT } else { 0 }),
            (params::LIST_TILES_X, grids.lists[0]),
            (params::SAMPLE_WIDTH, grids.samples[0]),
            (params::SAMPLE_HEIGHT, grids.samples[1]),
            (params::ORIGIN, self.now.rect[0]),
            (params::ORIGIN + 1, self.now.rect[1]),
            (params::GONE, changed.gone),
            (params::CAME, changed.came),
        ] {
            words[at as usize] = value;
        }
        words
    }

    pub fn chain_params(&self, tier: &Tier) -> [u32; CHAIN_WORDS] {
        let [width, height] = self.size();
        let [chain_width, chain_height] = Grids::of([width, height], tier).chain;
        let [x, y] = self.origin();
        [chain_width, chain_height, width, height, self.far().to_bits(), x, y, 0]
    }
}

/// The pool's places in the grid of a view of `size` pixels.
pub fn pool_places(size: [u32; 2], tier: &Tier) -> u32 {
    let [across, down] = size.map(|side| over(side, GRID_TILE));
    across * down * GRID_SLICES * tier.pool_per_cell
}

/// Whether the kernels know the rays of `lens` over `size` pixels.
fn knows(lens: &Lens, size: [u32; 2]) -> bool {
    let p = &lens.projection;
    let aside = |offset: f32, side: u32| (offset * side as f32 / 2.0).abs() <= ASIDE;
    !lens.is_orthographic() && p[0] > 0.0 && p[5] > 0.0 && aside(p[8], size[0]) && aside(p[9], size[1])
}

impl Views {
    /// Nothing is lit, and nothing kept.
    pub fn clear(&mut self) {
        *self = Views::default();
    }

    /// Finds the frame's views and the slot of each.
    pub fn plan(&mut self, frame: &FrameContext, graph: &GraphState, targets: &OwnTargets) {
        self.lit = [None; VIEWS];
        self.sets = 0;
        self.whole = true;
        let table = frame.scene.views();
        // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
        let (ids, clips, shifts, exposures) = unsafe {
            (
                table.column(View::view_id),
                table.column(View::prev_view_projection),
                table.column(View::origin_shift),
                table.column(View::exposure),
            )
        };
        let (mut found, mut count) = ([None; VIEWS], 0);
        let (sets, whole) = (&mut self.sets, &mut self.whole);
        geometry_views(frame, graph, targets, |seen: Seen| {
            *sets |= 1 << seen.set;
            let lens = Lens::of(frame, seen.view);
            let shown = seen.set == 0 || !targets.is_face(seen.set);
            if shown && count < VIEWS && knows(&lens, [seen.rect[2], seen.rect[3]]) {
                found[count] = Some((seen, lens));
                count += 1;
            } else if shown {
                *whole = false;
            }
        });
        // the slots of the views that are still here, before any other takes one
        let mut taken = [false; VIEWS];
        let mut places = [None; VIEWS];
        for (place, seen) in places.iter_mut().zip(&found) {
            let Some((seen, _)) = seen else { continue };
            let id = ids[seen.view];
            let same = |slot: &Slot| slot.kept.is_some_and(|kept| kept.id == id);
            *place = (0..VIEWS).find(|&at| !taken[at] && same(&self.slots[at]));
            if let Some(at) = *place {
                taken[at] = true;
            }
        }
        for (at, taken) in taken.iter().enumerate() {
            if !taken {
                self.slots[at] = Slot::default();
            }
        }
        for (at, seen) in found.into_iter().enumerate() {
            let Some((seen, lens)) = seen else { continue };
            let free = || (0..VIEWS).find(|&at| !taken[at]);
            let Some(slot) = places[at].or_else(free) else { continue };
            taken[slot] = true;
            let row = seen.view;
            let now = Kept {
                id: ids[row],
                set: seen.set,
                rect: seen.rect,
                eye: lens.eye(),
                projection: lens.projection,
            };
            let held = &mut self.slots[slot];
            let goes_on = held.lit && held.kept.is_some_and(|before| before.goes_on(&now, shifts[row]));
            if !goes_on {
                held.frame = 0;
            }
            held.kept = Some(now);
            held.lit = false;
            let exposure = exposures[row];
            self.lit[at] = Some(Lit {
                slot,
                row,
                view: if seen.set == 0 { FIRST + slot as u16 } else { view_of(seen.set) },
                now,
                lens,
                previous: previous(&clips[row], shifts[row]),
                exposure: if exposure.is_finite() && exposure > 0.0 { exposure } else { 1.0 },
                goes_on,
                still: shifts[row][..3] == [0.0; 3],
                frame: held.frame,
            });
        }
    }

    /// Whether every picture of a camera's the frame draws is one of them.
    pub fn whole(&self) -> bool {
        self.whole
    }

    /// The frame's views, in the geometry pass's order.
    pub fn lit(&self) -> impl Iterator<Item = &Lit> + Clone {
        self.lit.iter().flatten()
    }

    /// The frame's views were lit: the next goes on from them.
    pub fn were_lit(&mut self) {
        for lit in self.lit.iter().flatten() {
            let slot = &mut self.slots[lit.slot];
            slot.lit = true;
            slot.frame = (lit.frame + 1) % FRAMES;
        }
    }
}

/// `clip`, the frame before's world to clip space, for places seen from this frame's origin, `shift` past that frame's;
/// with its y down, as a target's rows go.
fn previous(clip: &[f32; 16], shift: [f32; 4]) -> [f32; 16] {
    let mut out = *clip;
    for row in 0..4 {
        out[12 + row] = clip[12 + row] + (0..3).map(|axis| clip[axis * 4 + row] * shift[axis]).sum::<f32>();
    }
    for column in 0..4 {
        out[column * 4 + 1] = -out[column * 4 + 1];
    }
    out
}
