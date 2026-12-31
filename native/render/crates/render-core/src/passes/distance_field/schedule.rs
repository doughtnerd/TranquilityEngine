//! The merge's work of a frame (`src/engine/render/distanceField/mergeSchedule.ts`, ADR 0784 §2): which bricks of which
//! clipmap the kernel writes, how, and which instances each brick's list holds. The decisions, their order and every
//! list are the TypeScript's (held by `native/render/testdata/distance_field/`); how the lists are found is not.
//!
//! A brick is known by its **texel brick**, which holds one world brick until the clipmap scrolls past it. It may be
//! *pending* (stale: its content must merge again; invalid: it holds another place's content, and the valid box leaves
//! it out), and holds a slot of the **stash** while moving instances touch it: the still content kept under them.
//!
//! # A frame ([`Schedule::plan`])
//!
//! 1. Each clipmap snaps to the eye. Bricks that came in are invalid (after a cut: all), their stash slots free.
//! 2. The instances' dirty boxes, and those of [`Schedule::soil`], make the bricks within a brick of them stale.
//! 3. Bricks near a moving instance are made this frame, outside the budget: over their stash, or merged whole while
//!    their still content goes to a new slot. Those the movers left come back from the stash, or merge whole when stale.
//! 4. Pending bricks merge, the nearest clipmap first, at most a budget a frame. A clipmap with no invalid brick left is
//!    valid whole again.
//! 5. Each brick's list: the instances whose box is within a brick of it (over a stash, the moving ones alone).
//!
//! # What step 5 costs
//!
//! The TypeScript tests every instance against every clipmap with work, each frame that has any. Here a clipmap's still
//! instances are looked for only when it has a brick merged **whole**, and only near those bricks
//! ([`Instances::still_near`]); over a stash the moving list is all there is to test. [`Stats::tests`] counts what was
//! looked at.

use alloc::vec::Vec;

use super::clipmap::{rebase_cells, snap_origin, voxel_of, Clipmap, BRICK_VOXELS, CLIPMAPS};
use super::instances::{extent_of, shift_bounds, skipped, Bounds, Instances};
use crate::kernels::field::layout::{self, brick_coord};

/// Voxels around a brick within which an instance is in its list: a brick (`mergeRules.ts`).
const MARGIN: f64 = 8.0;
const NONE: u32 = layout::NONE;
/// The mark of a work record without a flag.
const WHOLE: u32 = 0;
/// Bricks that take nothing of the still instances.
const OVER: u32 = brick_coord::FROM_STASH | brick_coord::RESTORE;

/// What a clipmap's field size allows a frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Budget {
    /// Voxels a side of a clipmap.
    pub size: u32,
    /// Pending bricks merged a frame at most.
    pub bricks: u32,
    /// Slots of the stash.
    pub stash: u32,
}

/// What a frame did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    /// Bricks merged with their still content.
    pub merged: u32,
    /// Of those, whose still content went into a new slot of the stash.
    pub stashed: u32,
    /// Of those, touched by movers with no slot free.
    pub without_stash: u32,
    /// Bricks merged over their stash.
    pub over_stash: u32,
    /// Bricks brought back from their stash.
    pub restored: u32,
    /// Bricks left for later frames.
    pub pending: u32,
    /// Slots in use after the frame.
    pub stash_in_use: u32,
    /// The lists' entries.
    pub pairs: u32,
    /// Instances, cells and bricks looked at to make the lists.
    pub tests: u64,
}

/// A brick of the frame's work, as the kernel reads it (`layout::brick`).
pub type Brick = [u32; layout::brick::WORDS as usize];
const COORD: usize = layout::brick::COORD as usize;
const FIRST_PAIR: usize = layout::brick::FIRST_PAIR as usize;
const PAIRS: usize = layout::brick::PAIRS as usize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Pending {
    #[default]
    No,
    Stale,
    Invalid,
}

/// What is known of a texel brick.
#[derive(Clone, Copy, Debug)]
struct State {
    stash: u32,
    /// The frame a mover last touched it, and the frame it was last in the work, with its place there.
    touched: u32,
    worked: u32,
    place: u32,
    pending: Pending,
    stash_stale: bool,
    /// Inside [`Bricks::compact`] alone.
    kept: bool,
}

const UNTOUCHED: State = State {
    stash: NONE,
    touched: 0,
    worked: 0,
    place: 0,
    pending: Pending::No,
    stash_stale: false,
    kept: false,
};

/// Bricks from a minimum to a maximum, both inside, in whole bricks of the world.
type Span = [i32; 6];
const NO_SPAN: Span = [i32::MAX, i32::MAX, i32::MAX, i32::MIN, i32::MIN, i32::MIN];

#[derive(Clone, Copy, Debug)]
struct Work {
    coord: u32,
    stash: u32,
    world: [i32; 3],
}

/// A clipmap's bricks and their queue.
#[derive(Debug, Default)]
struct Bricks {
    states: Vec<State>,
    /// A ring of texel bricks to merge; one merged meanwhile stays in it and is passed over.
    queue: Vec<u32>,
    head: u32,
    length: u32,
    invalid: u32,
    /// A move of the render origin left its texels elsewhere: its next scroll is a cut.
    cut: bool,
}

impl Bricks {
    /// Drops from a full ring what waits no longer: a brick merged after it was queued, and a brick's second place. In
    /// the order they would be reached, so nothing merges sooner or later for it. Whether `brick` has a place. The
    /// TypeScript's ring runs over instead: the brick at its head is lost, and its clipmap is never valid whole again
    /// until it scrolls.
    fn compact(&mut self, brick: u32) -> bool {
        let size = self.queue.len();
        self.queue.rotate_left(self.head as usize);
        self.head = 0;
        let mut kept = 0;
        for at in 0..size {
            let index = self.queue[at];
            let state = &mut self.states[index as usize];
            if state.pending != Pending::No && !state.kept {
                state.kept = true;
                self.queue[kept] = index;
                kept += 1;
            }
        }
        let has = self.states[brick as usize].kept;
        for &index in &self.queue[..kept] {
            self.states[index as usize].kept = false;
        }
        self.length = kept as u32;
        has
    }
}

/// The schedule.
#[derive(Debug, Default)]
pub struct Schedule {
    budget: Budget,
    /// Bricks a side.
    side: i32,
    clipmaps: [Clipmap; CLIPMAPS],
    voxels: [f64; CLIPMAPS],
    bricks: [Bricks; CLIPMAPS],
    free: Vec<u32>,
    to_free: Vec<u32>,
    /// The bricks movers touched last frame and this one: the clipmap and the texel brick.
    touched_before: Vec<(u8, u32)>,
    touched: Vec<(u8, u32)>,
    soiled: Vec<Bounds>,
    frame: u32,
    work: Vec<Work>,
    list: Vec<Brick>,
    worlds: Vec<[i32; 3]>,
    first: [u32; CLIPMAPS],
    counts: [u32; CLIPMAPS],
    /// What the work spans, and what its bricks merged whole span.
    spans: [Span; CLIPMAPS],
    whole: [Span; CLIPMAPS],
    pairs: Vec<u32>,
    /// The pairs as they are found: a brick's place and a row.
    found: Vec<(u32, u32)>,
    filled: Vec<u32>,
    near: Vec<u32>,
    stats: Stats,
}

impl Schedule {
    /// Starts anew with `budget`: nothing placed, nothing merged. The only call that allocates by the field's size.
    pub fn start(&mut self, budget: Budget) {
        let side = budget.size as i32 / BRICK_VOXELS;
        let total = (side * side * side) as usize;
        self.budget = budget;
        self.side = side;
        self.clipmaps = Default::default();
        self.voxels = core::array::from_fn(|k| voxel_of(k, budget.size));
        for bricks in &mut self.bricks {
            bricks.states.clear();
            bricks.states.resize(total, UNTOUCHED);
            bricks.queue.clear();
            bricks.queue.resize(total, 0);
            (bricks.head, bricks.length, bricks.invalid, bricks.cut) = (0, 0, 0, false);
        }
        self.free.clear();
        self.free.extend((0..budget.stash).rev());
        for list in [&mut self.touched_before, &mut self.touched] {
            list.clear();
        }
        self.to_free.clear();
        self.soiled.clear();
        self.frame = 0;
        self.nothing();
    }

    /// The textures hold nothing of what was merged into them (a device that was lost, a texture made anew): the next
    /// frame is a cut of every clipmap.
    pub fn forget(&mut self) {
        for bricks in &mut self.bricks {
            bricks.cut = true;
        }
        self.nothing();
    }

    fn nothing(&mut self) {
        self.work.clear();
        self.list.clear();
        self.pairs.clear();
        self.first = [0; CLIPMAPS];
        self.counts = [0; CLIPMAPS];
        self.stats = Stats::default();
    }

    pub fn budget(&self) -> Budget {
        self.budget
    }
    pub fn clipmaps(&self) -> &[Clipmap; CLIPMAPS] {
        &self.clipmaps
    }
    /// Each clipmap's voxel, metres.
    pub fn voxels(&self) -> &[f64; CLIPMAPS] {
        &self.voxels
    }
    /// The frame's bricks, clipmap after clipmap ([`Self::range`]).
    pub fn bricks(&self) -> &[Brick] {
        &self.list
    }
    /// Clipmap `k`'s bricks of the frame: the first and how many.
    pub fn range(&self, k: usize) -> (u32, u32) {
        (self.first[k], self.counts[k])
    }
    /// The bricks' lists: instance rows, a brick's in ascending order.
    pub fn pairs(&self) -> &[u32] {
        &self.pairs
    }
    pub fn stats(&self) -> Stats {
        self.stats
    }

    /// A box whose bricks must merge again (a mesh's field came or left).
    pub fn soil(&mut self, bounds: Bounds) {
        self.soiled.push(bounds);
    }

    /// The render origin moved by `by` m (new − old). A clipmap whose voxels keep their texels moves with the space and
    /// merges nothing; one whose period does not divide the move holds its voxels at other texels now, so its next
    /// scroll is a cut.
    pub fn rebase(&mut self, by: [f64; 3]) {
        if by == [0.0; 3] {
            return;
        }
        for bounds in &mut self.soiled {
            shift_bounds(bounds, by);
        }
        let size = self.budget.size as i32;
        for k in 0..CLIPMAPS {
            if !self.clipmaps[k].placed {
                continue;
            }
            match shift_of(by, self.voxels[k], size) {
                Some(cells) => self.clipmaps[k].shift(cells),
                None => self.bricks[k].cut = true,
            }
        }
    }

    /// The frame's work around `eye` (a `cut` voids every clipmap), from the instances' dirty boxes, which it takes, and
    /// movers. Whether there is any.
    pub fn plan(&mut self, eye: [f64; 3], cut: bool, instances: &mut Instances) -> bool {
        self.frame = self.frame.wrapping_add(1).max(1);
        self.work.clear();
        self.to_free.clear();
        self.stats = Stats::default();
        for k in 0..CLIPMAPS {
            let own = core::mem::replace(&mut self.bricks[k].cut, false);
            self.scroll(k, eye, cut || own);
        }
        for bounds in instances.dirty() {
            self.stale(bounds);
        }
        instances.dirty_taken();
        for at in 0..self.soiled.len() {
            let bounds = self.soiled[at];
            self.stale(&bounds);
        }
        self.soiled.clear();
        self.movers(instances);
        self.merge_pending();
        self.free.append(&mut self.to_free);
        for k in 0..CLIPMAPS {
            self.stats.pending += self.bricks[k].length;
            if self.bricks[k].invalid == 0 {
                self.clipmaps[k].complete(self.budget.size as i32);
            }
        }
        self.stats.stash_in_use = self.budget.stash - self.free.len() as u32;
        self.group();
        self.cull(instances);
        self.stats.pairs = self.pairs.len() as u32;
        !self.list.is_empty()
    }

    fn index(&self, world: [i32; 3]) -> usize {
        let [x, y, z] = world.map(|w| w.rem_euclid(self.side) as usize);
        x + (y + z * self.side as usize) * self.side as usize
    }

    fn scroll(&mut self, k: usize, eye: [f64; 3], cut: bool) {
        let before = self.clipmaps[k];
        let origin = snap_origin(eye, self.voxels[k], self.budget.size);
        if !self.clipmaps[k].scroll(origin, self.budget.size as i32, cut) {
            return;
        }
        let side = self.side;
        let lo = origin.map(|o| o / BRICK_VOXELS);
        let old = before.origin.map(|o| o / BRICK_VOXELS);
        let all = cut || !before.placed;
        let within = |v: i32, a: usize| !all && v >= old[a] && v < old[a] + side;
        for z in lo[2]..lo[2] + side {
            for y in lo[1]..lo[1] + side {
                let row_within = within(z, 2) && within(y, 1);
                for x in lo[0]..lo[0] + side {
                    if row_within && within(x, 0) {
                        continue;
                    }
                    let index = self.index([x, y, z]);
                    let slot = core::mem::replace(&mut self.bricks[k].states[index].stash, NONE);
                    if slot != NONE {
                        self.free.push(slot);
                    }
                    self.pend(k, index, Pending::Invalid);
                }
            }
        }
    }

    fn pend(&mut self, k: usize, index: usize, to: Pending) {
        let bricks = &mut self.bricks[k];
        let was = bricks.states[index].pending;
        if was >= to {
            return;
        }
        bricks.states[index].pending = to;
        bricks.invalid += u32::from(to == Pending::Invalid);
        if was == Pending::No {
            if bricks.length as usize == bricks.queue.len() && bricks.compact(index as u32) {
                return;
            }
            let size = bricks.queue.len() as u32;
            let end = (bricks.head + bricks.length) % size;
            bricks.queue[end as usize] = index as u32;
            bricks.length += 1;
        }
    }

    fn settle(&mut self, k: usize, index: usize) {
        let bricks = &mut self.bricks[k];
        let was = core::mem::take(&mut bricks.states[index].pending);
        bricks.invalid -= u32::from(was == Pending::Invalid);
    }

    /// The bricks of clipmap `k` within the margin of a box; `None` for none.
    fn span(&self, k: usize, bounds: &Bounds) -> Option<Span> {
        let v = self.voxels[k];
        let brick = f64::from(BRICK_VOXELS);
        let mut span = [0; 6];
        for a in 0..3 {
            let lo = libm::floor((f64::from(bounds[a]) / v - MARGIN) / brick) as i32;
            let hi = libm::floor((f64::from(bounds[a + 3]) / v + MARGIN) / brick) as i32;
            let min = self.clipmaps[k].origin[a] / BRICK_VOXELS;
            span[a] = lo.max(min);
            span[a + 3] = hi.min(min + self.side - 1);
            if span[a] > span[a + 3] {
                return None;
            }
        }
        Some(span)
    }

    fn stale(&mut self, bounds: &Bounds) {
        for k in 0..CLIPMAPS {
            let Some(span) = self.span(k, bounds) else {
                continue;
            };
            each(span, |world| {
                let index = self.index(world);
                let state = &mut self.bricks[k].states[index];
                state.stash_stale |= state.stash != NONE;
                self.pend(k, index, Pending::Stale);
            });
        }
    }

    fn movers(&mut self, instances: &Instances) {
        core::mem::swap(&mut self.touched_before, &mut self.touched);
        self.touched.clear();
        for &row in instances.moving() {
            let bounds = instances.bounds(row as usize);
            let extent = extent_of(&bounds);
            for k in 0..CLIPMAPS {
                if skipped(k, extent, self.voxels[k]) {
                    continue;
                }
                let Some(span) = self.span(k, &bounds) else {
                    continue;
                };
                each(span, |world| {
                    let index = self.index(world);
                    let state = &mut self.bricks[k].states[index];
                    if state.touched != self.frame {
                        state.touched = self.frame;
                        self.touched.push((k as u8, index as u32));
                        self.move_over(k, index);
                    }
                });
            }
        }
        for at in 0..self.touched_before.len() {
            let (k, index) = self.touched_before[at];
            let (k, index) = (usize::from(k), index as usize);
            let state = self.bricks[k].states[index];
            if state.touched == self.frame {
                continue;
            }
            if state.stash == NONE {
                // Merged whole under the movers (no slot, or its slot went when it scrolled away): once more.
                self.pend(k, index, Pending::Stale);
                continue;
            }
            self.bricks[k].states[index].stash = NONE;
            self.bricks[k].states[index].stash_stale = false;
            self.to_free.push(state.stash);
            if state.pending != Pending::No || state.stash_stale {
                self.settle(k, index);
                self.add(k, index, WHOLE, NONE);
                self.stats.merged += 1;
            } else {
                self.add(k, index, brick_coord::RESTORE, state.stash);
                self.stats.restored += 1;
            }
        }
    }

    fn move_over(&mut self, k: usize, index: usize) {
        let State {
            stash,
            pending,
            stash_stale,
            ..
        } = self.bricks[k].states[index];
        self.settle(k, index);
        self.bricks[k].states[index].stash_stale = false;
        if pending == Pending::No && !stash_stale && stash != NONE {
            self.add(k, index, brick_coord::FROM_STASH, stash);
            self.stats.over_stash += 1;
            return;
        }
        let slot = match stash {
            NONE => self.free.pop().unwrap_or(NONE),
            held => held,
        };
        self.bricks[k].states[index].stash = slot;
        self.stats.merged += 1;
        if slot == NONE {
            self.add(k, index, WHOLE, NONE);
            self.stats.without_stash += 1;
        } else {
            self.add(k, index, brick_coord::STASH_STILL, slot);
            self.stats.stashed += 1;
        }
    }

    fn merge_pending(&mut self) {
        let mut budget = self.budget.bricks;
        for k in 0..CLIPMAPS {
            while self.bricks[k].length > 0 {
                let bricks = &self.bricks[k];
                let index = bricks.queue[bricks.head as usize] as usize;
                if bricks.states[index].pending != Pending::No {
                    if budget == 0 {
                        break;
                    }
                    budget -= 1;
                    self.settle(k, index);
                    self.add(k, index, WHOLE, NONE);
                    self.stats.merged += 1;
                }
                let bricks = &mut self.bricks[k];
                bricks.head = (bricks.head + 1) % bricks.queue.len() as u32;
                bricks.length -= 1;
            }
        }
    }

    fn add(&mut self, k: usize, index: usize, mark: u32, stash: u32) {
        let side = self.side;
        let index = index as i32;
        let texel = [index % side, index / side % side, index / (side * side)];
        let bits = brick_coord::AXIS_BITS;
        let coord = texel[0] as u32
            | (texel[1] as u32) << bits
            | (texel[2] as u32) << (2 * bits)
            | (k as u32) << brick_coord::CLIPMAP_SHIFT
            | mark;
        // The world brick this texel brick holds: the one of the clipmap's box that lives there.
        let origin = self.clipmaps[k].origin.map(|o| o / BRICK_VOXELS);
        let world = core::array::from_fn(|a| origin[a] + (texel[a] - origin[a]).rem_euclid(side));
        self.work.push(Work {
            coord,
            stash,
            world,
        });
    }

    /// The work by clipmap, and what each clipmap's spans.
    fn group(&mut self) {
        let clipmap = |coord: u32| (coord >> brick_coord::CLIPMAP_SHIFT & brick_coord::CLIPMAP_MASK) as usize;
        self.counts = [0; CLIPMAPS];
        for work in &self.work {
            self.counts[clipmap(work.coord)] += 1;
        }
        let mut next = [0; CLIPMAPS];
        let mut first = 0;
        for k in 0..CLIPMAPS {
            self.first[k] = first;
            next[k] = first;
            first += self.counts[k];
        }
        self.spans = [NO_SPAN; CLIPMAPS];
        self.whole = [NO_SPAN; CLIPMAPS];
        self.list.clear();
        self.list.resize(self.work.len(), [0; layout::brick::WORDS as usize]);
        self.worlds.clear();
        self.worlds.resize(self.work.len(), [0; 3]);
        for at in 0..self.work.len() {
            let Work {
                coord,
                stash,
                world,
            } = self.work[at];
            let k = clipmap(coord);
            let place = next[k];
            next[k] += 1;
            let brick = &mut self.list[place as usize];
            brick[COORD] = coord;
            brick[layout::brick::STASH as usize] = stash;
            self.worlds[place as usize] = world;
            let index = self.index(world);
            let state = &mut self.bricks[k].states[index];
            state.worked = self.frame;
            state.place = place;
            if coord & brick_coord::RESTORE == 0 {
                widen(&mut self.spans[k], world);
            }
            if coord & OVER == 0 {
                widen(&mut self.whole[k], world);
            }
        }
    }

    /// Step 5: every pair of a brick and an instance, then the bricks' lists.
    fn cull(&mut self, instances: &Instances) {
        self.pairs.clear();
        self.found.clear();
        if self.list.is_empty() {
            return;
        }
        for k in 0..CLIPMAPS {
            if self.spans[k][0] > self.spans[k][3] {
                continue;
            }
            self.near.clear();
            self.near.extend_from_slice(instances.moving());
            self.stats.tests += self.near.len() as u64;
            let whole = self.whole[k];
            if whole[0] <= whole[3] {
                let v = self.voxels[k];
                // A voxel more than the margin: `span` rounds, and it alone decides.
                let reach = MARGIN + 1.0;
                let edge = |b: i32| f64::from(b) * f64::from(BRICK_VOXELS);
                let region = core::array::from_fn(|i| match i < 3 {
                    true => (edge(whole[i]) - reach) * v,
                    false => (edge(whole[i] + 1) + reach) * v,
                });
                self.stats.tests += instances.still_near(&region, &mut self.near);
            }
            self.near.sort_unstable();
            for at in 0..self.near.len() {
                self.pair(k, self.near[at], instances);
            }
        }
        // Counted, then listed: a brick's rows stay in the order they were found, which is the rows'.
        for &(place, _) in &self.found {
            self.list[place as usize][PAIRS] += 1;
        }
        self.filled.clear();
        let mut first = 0;
        for brick in &mut self.list {
            brick[FIRST_PAIR] = first;
            self.filled.push(first);
            first += brick[PAIRS];
        }
        self.pairs.resize(self.found.len(), 0);
        for &(place, row) in &self.found {
            let at = &mut self.filled[place as usize];
            self.pairs[*at as usize] = row;
            *at += 1;
        }
    }

    /// The pairs of instance `row` in clipmap `k`: the cells its box covers of what the work spans are looked up, or the
    /// clipmap's bricks of the frame tested against the box, whichever is fewer.
    fn pair(&mut self, k: usize, row: u32, instances: &Instances) {
        let bounds = instances.bounds(row as usize);
        if skipped(k, extent_of(&bounds), self.voxels[k]) {
            return;
        }
        let Some(own) = self.span(k, &bounds) else {
            return;
        };
        let moving = instances.is_moving(row as usize);
        let of = if moving { self.spans[k] } else { self.whole[k] };
        let span: Span =
            core::array::from_fn(|i| if i < 3 { own[i].max(of[i]) } else { own[i].min(of[i]) });
        let sides: [i64; 3] =
            core::array::from_fn(|a| (i64::from(span[a + 3]) - i64::from(span[a]) + 1).max(0));
        let cells = sides[0] * sides[1] * sides[2];
        if cells == 0 {
            return;
        }
        let leaves_out = if moving { brick_coord::RESTORE } else { OVER };
        let count = self.counts[k];
        if cells <= i64::from(count) {
            self.stats.tests += cells as u64;
            each(span, |world| {
                let state = &self.bricks[k].states[self.index(world)];
                if state.worked == self.frame && self.list[state.place as usize][COORD] & leaves_out == 0 {
                    self.found.push((state.place, row));
                }
            });
            return;
        }
        self.stats.tests += u64::from(count);
        for place in self.first[k]..self.first[k] + count {
            let world = self.worlds[place as usize];
            let within = (0..3).all(|a| world[a] >= span[a] && world[a] <= span[a + 3]);
            if within && self.list[place as usize][COORD] & leaves_out == 0 {
                self.found.push((place, row));
            }
        }
    }
}

/// The whole voxels a clipmap moves by with the space, when that keeps every voxel at its texel.
pub(super) fn shift_of(by: [f64; 3], voxel: f64, size: i32) -> Option<[i32; 3]> {
    let mut cells = [0; 3];
    for a in 0..3 {
        cells[a] = rebase_cells(by[a], voxel).filter(|n| n % size == 0)?;
    }
    Some(cells)
}

fn widen(span: &mut Span, world: [i32; 3]) {
    for a in 0..3 {
        span[a] = span[a].min(world[a]);
        span[a + 3] = span[a + 3].max(world[a]);
    }
}

fn each(span: Span, mut visit: impl FnMut([i32; 3])) {
    for z in span[2]..=span[5] {
        for y in span[1]..=span[4] {
            for x in span[0]..=span[3] {
                visit([x, y, z]);
            }
        }
    }
}
