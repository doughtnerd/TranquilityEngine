//! The map table (`render/vsm/maps.ts`; ADR 0782 sections 1 and 3): a row a virtual map, written again each frame. Rows
//! 0 on are the sun's levels, the finest first; the [`LOCAL_ROWS`] after them are the local lights' maps, one a spot
//! light and six a point light. A light keeps its rows, and so its cached pages, while it is given each frame.
//!
//! **A sun level** keeps the basis it was drawn with until the light has turned past the level's band, then is drawn in
//! the new one, at most one level a frame; a turn of over [`SUN_JUMP_DEGREES`] in a frame, or the sun's first frame,
//! redraws them all. Its light space is anchored in the world, so a floating-origin shift moves no page; past
//! [`ANCHOR_DRIFT`] it takes a new anchor and is drawn again. Its depth range is its casters', with room to move in.
//!
//! **What a row's flags ask of the frame's kernels** stands for one frame: `SCROLLED` frees the pages that left a level's
//! window, `INVALIDATE` draws every page again, `RELEASE` gives back the pages of a light that is gone, whose rows are
//! free from the frame after.

use alloc::vec::Vec;

use super::locals::LocalMap;
use super::page_math::{
    angle, band_level, coarse_level, cross, level_origin, level_texel, unit, up_of, LOCAL_ENTRIES, LOCAL_MIPS,
    LOCAL_RANK_BASE, POINT_FACES, SUN_ENTRIES,
};
use crate::kernels::vsm::layout::{map, map_flags, map_kind, NONE};
use crate::passes::scene::{fill, room};

/// The most sun levels, and the rows of the local maps after them: sixteen point lights'.
pub const SUN_LEVELS_MOST: usize = 14;
pub const LOCAL_ROWS: usize = 16 * POINT_FACES;
/// The rows of the kernels' map buffer.
pub const MAPS: usize = SUN_LEVELS_MOST + LOCAL_ROWS;
/// The words of a row.
pub const ROW: usize = map::WORDS as usize;

/// A sun that turns further than this in a frame has jumped.
pub const SUN_JUMP_DEGREES: f64 = 1.0;
/// How far a level's light space may stand from its anchor, metres (an f32 steps half a millimetre there).
const ANCHOR_DRIFT: f64 = 4096.0;
/// The room of a level's depth range past its casters at either end, metres, and how much more it may have before it is
/// made again, smaller.
const DEPTH_MARGIN: f64 = 64.0;
const DEPTH_SHRINK: f64 = 3.0 * DEPTH_MARGIN;

/// The sun, as its levels are made from it.
#[derive(Clone, Copy, Debug)]
pub struct Sun {
    /// Where its light goes, any length.
    pub direction: [f32; 3],
    /// The box its casters stand in: least x, y, z, then most. Empty (least over most) where nothing says.
    pub casters: [f32; 6],
    /// Draw every level again (its light is not the frame before's in a way the direction does not say).
    pub invalidate: bool,
}

/// Where the frame looks from.
#[derive(Clone, Copy, Debug)]
pub struct Place {
    /// The place of the frame's first camera, which the levels' windows are centred on.
    pub centre: [f32; 3],
    /// The render origin in the world: what every position of the frame is relative to.
    pub origin: [f64; 3],
    pub shadow_distance: f64,
}

/// A local light's rows.
#[derive(Clone, Copy, Debug)]
struct Held {
    id: u32,
    point: bool,
    /// The first of its rows among the local ones.
    row: u32,
    sphere: [f32; 4],
    /// Whether this frame gave it.
    seen: bool,
}

impl Held {
    fn faces(&self) -> usize {
        faces(self.point)
    }
}

fn faces(point: bool) -> usize {
    if point {
        POINT_FACES
    } else {
        1
    }
}

/// The local rows that are free: what a light that comes has of them, as [`MapTable::update`] gives them out.
#[derive(Clone, Copy, Debug)]
pub struct FreeRows {
    taken: u128,
}

impl FreeRows {
    /// Takes the rows of a light, and says whether there were any.
    pub fn take(&mut self, point: bool) -> bool {
        self.first(faces(point)).is_some()
    }

    fn first(&mut self, faces: usize) -> Option<u32> {
        let row = (0..=(LOCAL_ROWS - faces) as u32).find(|&row| self.taken & rows_mask(row, faces) == 0)?;
        self.taken |= rows_mask(row, faces);
        Some(row)
    }
}

/// A light's maps as its shadow is looked up in them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Maps {
    /// Its first row of the table, and one of `map_kind`.
    pub first: u32,
    pub kind: u32,
    /// Where it is, and its range.
    pub sphere: [f32; 4],
}

/// The table. `f32`s and `i32`s are words by their bits.
#[derive(Debug, Default)]
pub struct MapTable {
    words: Vec<u32>,
    /// The sun's levels in the table, and the first one's number.
    levels: usize,
    first_level: u32,
    locals: Vec<Held>,
    /// The lights that went last frame, whose rows are free from now.
    leaving: Vec<Held>,
    /// The local rows taken, a bit each.
    taken: u128,
    sun_live: bool,
    /// The levels of a sun that went last frame are still to be emptied.
    sun_leaving: bool,
    /// The light each level was drawn with, the frame before's, and each level's anchor: the render origin through its
    /// basis when it took the one or the other.
    drawn_with: [[f64; 3]; SUN_LEVELS_MOST],
    before: [f64; 3],
    anchors: [[f64; 3]; SUN_LEVELS_MOST],
    coarse: Option<u32>,
}

impl MapTable {
    /// Makes the table's room, the only place it allocates.
    pub fn reserve(&mut self) -> bool {
        fill(&mut self.words, MAPS * ROW, 0) && room(&mut self.locals, LOCAL_ROWS) && room(&mut self.leaving, LOCAL_ROWS)
    }

    /// An empty table of the sun's levels `first` to `last`.
    pub fn reset(&mut self, first: u32, last: u32) {
        self.words.fill(0);
        self.levels = ((last.max(first) - first) as usize + 1).min(SUN_LEVELS_MOST);
        self.first_level = first;
        self.locals.clear();
        self.leaving.clear();
        self.taken = 0;
        self.sun_live = false;
        self.sun_leaving = false;
        self.coarse = None;
    }

    pub fn words(&self) -> &[u32] {
        &self.words
    }

    /// The sun's levels, and the rows the kernels walk.
    pub fn sun_levels(&self) -> usize {
        self.levels
    }

    pub fn rows(&self) -> usize {
        self.levels + LOCAL_ROWS
    }

    /// The level whose pages every frame asks for around the camera; `None` without a sun.
    pub fn coarse(&self) -> Option<u32> {
        self.coarse
    }

    /// Light `id`'s maps this frame; `None` when the table had no room for them.
    pub fn of(&self, id: u32) -> Option<Maps> {
        let held = self.locals.iter().find(|held| held.id == id && held.seen)?;
        Some(Maps {
            first: self.levels as u32 + held.row,
            kind: if held.point { map_kind::POINT } else { map_kind::SPOT },
            sphere: held.sphere,
        })
    }

    /// Every map's pages are drawn again this frame. After [`Self::update`].
    pub fn invalidate_all(&mut self) {
        for row in self.words.chunks_exact_mut(ROW) {
            let flags = &mut row[map::FLAGS as usize];
            if *flags & map_flags::LIVE != 0 {
                *flags |= map_flags::INVALIDATE;
            }
        }
    }

    /// The rows the next frame has for lights that have none in this one.
    pub fn free_next(&self) -> FreeRows {
        let gone = self.leaving.iter().fold(0, |rows, gone| rows | rows_mask(gone.row, gone.faces()));
        FreeRows { taken: self.taken & !gone }
    }

    /// Writes the rows of the frame of `sun` and `locals` seen from `place`.
    pub fn update<'a>(&mut self, sun: Option<&Sun>, locals: impl Iterator<Item = &'a LocalMap>, place: &Place) {
        while let Some(gone) = self.leaving.pop() {
            let first = (self.levels + gone.row as usize) * ROW;
            self.words[first..first + gone.faces() * ROW].fill(0);
            self.taken &= !rows_mask(gone.row, gone.faces());
        }
        match sun {
            Some(sun) => self.write_sun(sun, place),
            None => self.drop_sun(),
        }
        for held in &mut self.locals {
            held.seen = false;
        }
        for light in locals {
            self.write_local(light);
        }
        let mut at = 0;
        while at < self.locals.len() {
            if self.locals[at].seen {
                at += 1;
            } else {
                self.release(at);
            }
        }
    }

    fn drop_sun(&mut self) {
        self.coarse = None;
        let rows = &mut self.words[..self.levels * ROW];
        if self.sun_live {
            for row in rows.chunks_exact_mut(ROW) {
                row[map::FLAGS as usize] = map_flags::RELEASE;
            }
        } else if self.sun_leaving {
            rows.fill(0);
        }
        self.sun_leaving = core::mem::take(&mut self.sun_live);
    }

    fn write_sun(&mut self, sun: &Sun, place: &Place) {
        let first = !core::mem::replace(&mut self.sun_live, true);
        self.sun_leaving = false;
        let light = unit(sun.direction.map(f64::from));
        let jumped = !first && angle(light, self.before) > SUN_JUMP_DEGREES.to_radians();
        self.before = light;
        let everything = first || jumped || sun.invalidate;
        let mut turned = [0.0; SUN_LEVELS_MOST];
        if !everything {
            for (turn, drawn) in turned.iter_mut().zip(&self.drawn_with) {
                *turn = angle(light, *drawn);
            }
        }
        let rebased = band_level(&turned[..self.levels]);
        self.coarse = Some(coarse_level(place.shadow_distance, self.first_level, self.first_level + self.levels as u32 - 1));
        for at in 0..self.levels {
            let new_basis = everything || rebased == Some(at);
            if new_basis {
                self.drawn_with[at] = light;
            }
            self.write_level(at, new_basis, first, sun, place);
        }
    }

    /// Level `at`'s row. `first`: there is no window of the frame before.
    fn write_level(&mut self, at: usize, new_basis: bool, first: bool, sun: &Sun, place: &Place) {
        let row = &mut self.words[at * ROW..(at + 1) * ROW];
        let level = self.first_level + at as u32;
        let mut invalidate = new_basis;
        if new_basis {
            write_basis(row, self.drawn_with[at]);
            self.anchors[at] = turned_by(row, place.origin);
        }
        let mut shift = moved(row, place.origin, self.anchors[at]);
        if shift.iter().any(|along| along.abs() > ANCHOR_DRIFT) {
            self.anchors[at] = turned_by(row, place.origin);
            shift = moved(row, place.origin, self.anchors[at]);
            invalidate = true;
        }
        for (axis, along) in shift.into_iter().enumerate() {
            row[12 + axis] = (along as f32).to_bits();
        }

        let float = |row: &[u32], at: u32| f64::from(f32::from_bits(row[at as usize]));
        let [least, most] = depth_range(row, sun.casters);
        let (near, far) = (float(row, map::DEPTH_NEAR), float(row, map::DEPTH_FAR));
        let outgrown = least < near || most > far;
        let loose = least - DEPTH_MARGIN - near > DEPTH_SHRINK || far - (most + DEPTH_MARGIN) > DEPTH_SHRINK;
        if invalidate || outgrown || loose {
            row[map::DEPTH_NEAR as usize] = ((least - DEPTH_MARGIN) as f32).to_bits();
            row[map::DEPTH_FAR as usize] = ((most + DEPTH_MARGIN) as f32).to_bits();
            invalidate = true;
        }
        row[map::CASTERS_NEAR as usize] = (least as f32).to_bits();

        let centre = place.centre.map(f64::from);
        let origin = [0, 1].map(|axis| {
            let across = turned_by(row, centre)[axis] + float(row, map::TO_LIGHT + 12 + axis as u32);
            level_origin(across, level) as u32
        });
        let window = [map::ORIGIN_X as usize, map::ORIGIN_Y as usize];
        let before = if first { origin } else { window.map(|word| row[word]) };
        let mut flags = map_flags::LIVE;
        if before != origin {
            flags |= map_flags::SCROLLED;
        }
        if invalidate {
            flags |= map_flags::INVALIDATE;
        }
        for (word, value) in [
            (map::KIND, map_kind::SUN),
            (map::LEVEL, level),
            (map::TABLE, at as u32 * SUN_ENTRIES),
            (map::FLAGS, flags),
            (map::ORIGIN_X, origin[0]),
            (map::ORIGIN_Y, origin[1]),
            (map::PREVIOUS_X, before[0]),
            (map::PREVIOUS_Y, before[1]),
            (map::TEXEL, (level_texel(level) as f32).to_bits()),
            (map::LIGHT, NONE),
            (map::MIPS, 1),
            (map::RANK_BASE, level),
        ] {
            row[word as usize] = value;
        }
    }

    /// Takes the first run of free rows for `light`; `None` when no run is long enough.
    fn take_rows(&mut self, light: &LocalMap) -> Option<usize> {
        let faces = faces(light.point);
        if self.locals.len() == self.locals.capacity() {
            return None;
        }
        let mut free = FreeRows { taken: self.taken };
        let row = free.first(faces)?;
        self.taken = free.taken;
        self.locals.push(Held { id: light.id, point: light.point, row, sphere: [0.0; 4], seen: true });
        Some(self.locals.len() - 1)
    }

    fn write_local(&mut self, light: &LocalMap) {
        let mut held = self.locals.iter().position(|held| held.id == light.id);
        if let Some(at) = held.filter(|&at| self.locals[at].point != light.point) {
            self.release(at);
            held = None;
        }
        // no room: the light reads no virtual map this frame
        let Some(at) = held.or_else(|| self.take_rows(light)) else {
            return;
        };
        let held = &mut self.locals[at];
        held.seen = true;
        held.sphere = light.sphere();
        let held = *held;
        for (face, clip) in light.clips[..held.faces()].iter().enumerate() {
            let local = held.row as usize + face;
            let row = &mut self.words[(self.levels + local) * ROW..][..ROW];
            for (word, value) in row.iter_mut().zip(clip) {
                *word = value.to_bits();
            }
            let invalidate = if light.changed { map_flags::INVALIDATE } else { 0 };
            for (word, value) in [
                (map::KIND, if held.point { map_kind::POINT } else { map_kind::SPOT }),
                (map::LEVEL, 0),
                (map::TABLE, self.levels as u32 * SUN_ENTRIES + local as u32 * LOCAL_ENTRIES),
                (map::FLAGS, map_flags::LIVE | invalidate),
                (map::ORIGIN_X, 0),
                (map::ORIGIN_Y, 0),
                (map::PREVIOUS_X, 0),
                (map::PREVIOUS_Y, 0),
                (map::TEXEL, (light.texel as f32).to_bits()),
                (map::LIGHT, light.id),
                (map::MIPS, LOCAL_MIPS),
                (map::RANK_BASE, LOCAL_RANK_BASE),
                (map::DEPTH_NEAR, 0),
                (map::DEPTH_FAR, held.sphere[3].to_bits()),
            ] {
                row[word as usize] = value;
            }
        }
    }

    /// Gives the pages of the `at`th light back this frame, and its rows the next.
    fn release(&mut self, at: usize) {
        let gone = self.locals.swap_remove(at);
        for face in 0..gone.faces() {
            self.words[(self.levels + gone.row as usize + face) * ROW + map::FLAGS as usize] = map_flags::RELEASE;
        }
        self.leaving.push(gone);
    }
}

fn rows_mask(row: u32, faces: usize) -> u128 {
    ((1 << faces) - 1) << row
}

/// Writes the light space of a sun that shines along `forward` into `row`: x and y across the light, z along it.
fn write_basis(row: &mut [u32], forward: [f64; 3]) {
    let right = unit(cross(up_of(forward), forward));
    let axes = [right, cross(forward, right), forward];
    row[..16].fill(0);
    for (line, axis) in axes.iter().enumerate() {
        for (column, value) in axis.iter().enumerate() {
            row[column * 4 + line] = (*value as f32).to_bits();
        }
    }
    row[15] = 1.0f32.to_bits();
}

/// `v` through the turn of `row`'s light space, without its shift.
fn turned_by(row: &[u32], v: [f64; 3]) -> [f64; 3] {
    let at = |word: usize| f64::from(f32::from_bits(row[word]));
    [0, 1, 2].map(|line| at(line) * v[0] + at(4 + line) * v[1] + at(8 + line) * v[2])
}

/// Where the render origin stands from a level's anchor, in its light space.
fn moved(row: &[u32], origin: [f64; 3], anchor: [f64; 3]) -> [f64; 3] {
    let now = turned_by(row, origin);
    [0, 1, 2].map(|axis| now[axis] - anchor[axis])
}

/// The least and most depth of the box `casters` in `row`'s light space; a kilometre each way for an empty one.
fn depth_range(row: &[u32], casters: [f32; 6]) -> [f64; 2] {
    let b = casters.map(f64::from);
    if b[0] > b[3] || b.iter().any(|side| side.is_nan()) {
        return [-1024.0, 1024.0];
    }
    let shift = f64::from(f32::from_bits(row[14]));
    let (mut least, mut most) = (f64::INFINITY, f64::NEG_INFINITY);
    for corner in 0..8 {
        let side = |axis: usize| b[axis + if corner >> axis & 1 == 1 { 3 } else { 0 }];
        let depth = turned_by(row, [side(0), side(1), side(2)])[2] + shift;
        least = least.min(depth);
        most = most.max(depth);
    }
    [least, most]
}
