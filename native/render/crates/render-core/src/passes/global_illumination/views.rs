//! The views whose light is gathered, and what each is told: the schedule of `src/engine/render/gi/viewPass.ts`.
//!
//! **Which.** Those the many lights light (`many_lights/views.rs` says why): a picture of the World a player looks at,
//! no probe's face and no mirror, and a lens the kernels know the rays of. The first [`VIEWS`] of them. A surface of
//! another reads the World's probes, as a blended one does.
//!
//! **A view keeps its history, not its place.** A slot is a view's by its `View.view_id` for as long as it is drawn: a
//! view that leaves takes nothing of another's, and one that comes back begins anew.

use render_abi::View;

use super::rules::Gather;
use super::turn::{Turn, WORDS};
use crate::graph::GraphState;
use crate::kernels::gi::layout::gi_view;
use crate::passes::kinds::screen_pass::{geometry_views, times, view_of, Kept, Lens, Seen};
use crate::passes::scene::OwnTargets;
use crate::FrameContext;

/// The most views it gathers the light of in a frame.
pub const VIEWS: usize = 4;
/// The graph view of the first slot: after those of the target sets (`scene::MAX_OWN`).
const FIRST: u16 = 8;
const _: () = assert!(
    crate::passes::scene::MAX_OWN < FIRST as usize && FIRST as usize + VIEWS <= crate::graph::MAX_VIEWS as usize
);

/// How far from its middle a lens may look, pixels: a temporal pass's jitter does.
const ASIDE: f32 = 1.5;
/// The far plane of a view without one, metres.
const NO_FAR: f32 = 10_000.0;
/// A view gathered this frame.
#[derive(Clone, Copy, Debug)]
pub struct Lit {
    /// Its slot, its row of the view table, and the graph view its resources are made in.
    pub slot: usize,
    pub row: usize,
    pub view: u16,
    pub now: Kept,
    lens: Lens,
    /// The frame before's world to clip space, seen from this frame's origin, y down.
    previous: [f32; 16],
    pub turn: Turn,
    /// Its colour of the frame before is there.
    coloured: bool,
}

#[derive(Clone, Copy, Debug, Default)]
struct Slot {
    kept: Option<Kept>,
    turn: Turn,
    /// The last frame it had was gathered, and its colour kept.
    lit: bool,
    coloured: bool,
}

/// The slots, and the frame's views in their order.
#[derive(Debug, Default)]
pub struct Views {
    slots: [Slot; VIEWS],
    lit: [Option<Lit>; VIEWS],
    /// The frame's target sets the geometry pass draws, as bits.
    pub sets: u16,
}

impl Lit {
    pub fn size(&self) -> [u32; 2] {
        [self.now.rect[2], self.now.rect[3]]
    }

    pub fn origin(&self) -> [u32; 2] {
        [self.now.rect[0], self.now.rect[1]]
    }

    /// The depth the sky begins at.
    pub fn far(&self) -> f32 {
        if self.lens.far < 1.0e29 { self.lens.far } else { NO_FAR }
    }

    /// It begins in this frame: its textures hold nothing.
    pub fn begin(&mut self) {
        (self.turn, self.coloured) = (self.turn.begun(), false);
    }

    /// `GiViewParams`.
    pub fn params(&self, gather: &Gather, number: u32) -> [u32; WORDS] {
        let mut words = [0; WORDS];
        let size = self.size();
        self.turn.write(size, gather, self.coloured, number, &mut words);
        let sides = size.map(|side| side as f32);
        let p = &self.lens.projection;
        let mut put = |at: u32, values: &[f32]| {
            for (word, value) in words[at as usize..].iter_mut().zip(values) {
                *word = value.to_bits();
            }
        };
        put(gi_view::CLIP, &self.clip());
        put(gi_view::PREVIOUS_CLIP, &self.previous);
        put(gi_view::VIEW, &self.lens.view);
        put(gi_view::INVERSE_VIEW, &self.lens.world());
        put(gi_view::SIZE, &sides);
        put(gi_view::JITTER, &[p[8] * sides[0] / 2.0, -p[9] * sides[1] / 2.0]);
        // (down is up: a target's rows go down)
        put(gi_view::PROJECT_X, &[1.0 / p[0]]);
        put(gi_view::PROJECT_Y, &[-1.0 / p[5]]);
        put(gi_view::NEAR, &[self.lens.near]);
        put(gi_view::FAR, &[self.far()]);
        put(gi_view::EYE, &self.lens.eye());
        let [x, y] = self.origin();
        words[gi_view::ORIGIN as usize] = x;
        words[gi_view::ORIGIN as usize + 1] = y;
        words
    }

    /// World to clip space, y down.
    fn clip(&self) -> [f32; 16] {
        let mut out = times(&self.lens.projection, &self.lens.view);
        (0..4).for_each(|column| out[column * 4 + 1] = -out[column * 4 + 1]);
        out
    }
}

/// Whether the kernels know the rays of `lens` over `size` pixels.
fn knows(lens: &Lens, size: [u32; 2]) -> bool {
    let p = &lens.projection;
    let aside = |offset: f32, side: u32| (offset * side as f32 / 2.0).abs() <= ASIDE;
    !lens.is_orthographic() && p[0] > 0.0 && p[5] > 0.0 && aside(p[8], size[0]) && aside(p[9], size[1])
}

impl Views {
    /// Nothing is gathered, and nothing kept.
    pub fn clear(&mut self) {
        *self = Views::default();
    }

    /// Every view begins at its next frame.
    pub fn forget(&mut self) {
        self.slots.iter_mut().for_each(|slot| slot.lit = false);
    }

    /// Finds the frame's views and the slot of each.
    pub fn plan(&mut self, frame: &FrameContext, graph: &GraphState, targets: &OwnTargets) {
        self.lit = [None; VIEWS];
        self.sets = 0;
        let table = frame.scene.views();
        // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
        let (ids, clips, shifts) = unsafe {
            (table.column(View::view_id), table.column(View::prev_view_projection), table.column(View::origin_shift))
        };
        let (mut found, mut count) = ([None; VIEWS], 0);
        let sets = &mut self.sets;
        geometry_views(frame, graph, targets, |seen: Seen| {
            *sets |= 1 << seen.set;
            let lens = Lens::of(frame, seen.view);
            let shown = seen.set == 0 || !targets.is_face(seen.set);
            if shown && count < VIEWS && knows(&lens, [seen.rect[2], seen.rect[3]]) {
                found[count] = Some((seen, lens));
                count += 1;
            }
        });
        // the slots of the views that are still here, before any other takes one
        let mut taken = [false; VIEWS];
        let mut places = [None; VIEWS];
        for (place, seen) in places.iter_mut().zip(&found) {
            let Some((seen, _)) = seen else { continue };
            let same = |slot: &Slot| slot.kept.is_some_and(|kept| kept.id == ids[seen.view]);
            *place = (0..VIEWS).find(|&at| !taken[at] && same(&self.slots[at]));
            place.iter().for_each(|&at| taken[at] = true);
        }
        for (slot, _) in self.slots.iter_mut().zip(&taken).filter(|(_, taken)| !**taken) {
            *slot = Slot::default();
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
            self.lit[at] = Some(Lit {
                slot,
                row,
                view: if seen.set == 0 { FIRST + slot as u16 } else { view_of(seen.set) },
                now,
                lens,
                previous: previous(&clips[row], shifts[row]),
                turn: held.turn.next(!goes_on),
                coloured: held.coloured,
            });
            *held = Slot { kept: Some(now), turn: held.turn, lit: false, coloured: false };
        }
    }

    /// The frame's views, in the geometry pass's order.
    pub fn lit(&self) -> impl Iterator<Item = &Lit> + Clone {
        self.lit.iter().flatten()
    }

    pub fn lit_mut(&mut self) -> impl Iterator<Item = &mut Lit> {
        self.lit.iter_mut().flatten()
    }

    /// The frame's views were gathered: the next goes on from them.
    pub fn were_lit(&mut self) {
        for lit in self.lit.iter().flatten() {
            let slot = &mut self.slots[lit.slot];
            (slot.lit, slot.turn) = (true, lit.turn);
        }
    }

    /// Their colour is kept.
    pub fn were_coloured(&mut self) {
        for lit in self.lit.iter().flatten() {
            self.slots[lit.slot].coloured = true;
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
    (0..4).for_each(|column| out[column * 4 + 1] = -out[column * 4 + 1]);
    out
}
