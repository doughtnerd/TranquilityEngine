//! The shadowed spot and point lights (`render/vsm/locals.ts`, `render/lights/virtualShadowRules.ts`; ADR 0782 sections
//! 1, 2 and 7): the maps of the lights in any view's slots ([`LocalMaps`]), where a view sees a light ([`screen_rect`]),
//! and which lights hold a view's sixteen slots ([`ViewSlots`]).

use alloc::vec::Vec;

use super::page_math::{local_texel, point_clips, spot_clip, Pose, FACE_ANGLE, LOCAL_NEAR, POINT_FACES};
use crate::kernels::vsm::layout::MAX_SLOTS;
use crate::passes::scene::room;

/// The slots of a view.
pub const SLOTS: usize = MAX_SLOTS as usize;
/// The farthest a local map reaches, metres: a light with no range still has a far plane.
pub const RANGE_MOST: f64 = 1000.0;
/// A light keeps its slot until it is this much farther than the last of the nearest.
const HYSTERESIS: f64 = 1.25;
/// How far a light may stand from where a floating-origin shift puts it and be where it was, metres.
const SAME_PLACE: f64 = 1e-3;

/// How a light stands in line for a slot (`Light.shadowMethod` while many lights samples it, else automatic).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InLine {
    /// The nearest first.
    #[default]
    Auto,
    /// Before every automatic light, the nearest first among them.
    First,
    /// Never: its shadow is traced.
    Never,
}

/// A shadowed local light of the frame.
#[derive(Clone, Copy, Debug, Default)]
pub struct Light {
    /// Its row of the light table.
    pub id: u32,
    pub point: bool,
    pub pose: Pose,
    /// The radius its shadow is softened by, metres; 0: hard.
    pub softness: f32,
    pub normal_bias: f32,
    pub in_line: InLine,
    /// Many lights' samples ask for its pages: no pixel of a view does.
    pub sampled: bool,
}

/// A light's maps.
#[derive(Clone, Copy, Debug)]
pub struct LocalMap {
    pub id: u32,
    pub point: bool,
    /// What the maps were made from: the light's, its range and angle in bounds.
    pose: Pose,
    /// The world to each map's clip space: a spot light's first, a point light's six.
    pub clips: [[f32; 16]; POINT_FACES],
    /// The finest texel for a metre of distance.
    pub texel: f64,
    /// Its pages are of another pose: they are drawn again.
    pub changed: bool,
    pub normal_bias: f32,
    given: bool,
}

impl LocalMap {
    /// Where the light is, and its range.
    pub fn sphere(&self) -> [f32; 4] {
        let [x, y, z] = self.pose.position;
        [x, y, z, self.pose.range].map(|value| value as f32)
    }

    fn make(&mut self) {
        self.clips = [[0.0; 16]; POINT_FACES];
        if self.point {
            self.clips = point_clips(&self.pose);
        } else {
            self.clips[0] = spot_clip(&self.pose);
        }
    }
}

/// The maps of the lights that have any this frame, kept while a light is given.
#[derive(Debug, Default)]
pub struct LocalMaps {
    /// In the order the lights were first given.
    kept: Vec<LocalMap>,
    /// This frame's, in the order they were given, by place in `kept`.
    order: Vec<u16>,
    /// The render origin moved this frame.
    shifted: bool,
}

impl LocalMaps {
    pub fn reserve(&mut self, lights: usize) -> bool {
        room(&mut self.kept, lights) && room(&mut self.order, lights)
    }

    pub fn reset(&mut self) {
        self.kept.clear();
        self.order.clear();
        self.shifted = false;
    }

    /// The render origin moved by `by`: every light and its maps move the other way, and its casters with them, so its
    /// pages stay. Before [`Self::begin`].
    pub fn shift(&mut self, by: [f64; 3]) {
        if by == [0.0; 3] {
            return;
        }
        self.shifted = true;
        for kept in &mut self.kept {
            for (axis, moved) in by.iter().enumerate() {
                kept.pose.position[axis] -= moved;
            }
            kept.make();
        }
    }

    /// Starts a frame's lights.
    pub fn begin(&mut self) {
        self.order.clear();
        for kept in &mut self.kept {
            kept.given = false;
        }
    }

    /// Gives `light` its maps this frame; nothing for one that has them.
    pub fn give(&mut self, light: &Light) {
        let at = self.kept.iter().position(|kept| kept.id == light.id);
        if at.is_some_and(|at| self.kept[at].given) || self.order.len() == self.order.capacity() {
            return;
        }
        let mut pose = light.pose;
        pose.range = pose.range.clamp(LOCAL_NEAR * 2.0, RANGE_MOST);
        if light.point {
            (pose.direction, pose.angle) = ([0.0; 3], 0.0);
        } else {
            pose.angle = angle_in_bounds(pose.angle);
        }
        let changed = match at {
            Some(at) => {
                let kept = &self.kept[at];
                kept.point != light.point || !self.same(&kept.pose, &pose)
            }
            None => true,
        };
        let at = at.unwrap_or(self.kept.len());
        if at == self.kept.len() {
            if at == self.kept.capacity() {
                return;
            }
            self.kept.push(LocalMap {
                id: light.id,
                point: light.point,
                pose,
                clips: [[0.0; 16]; POINT_FACES],
                texel: 0.0,
                changed,
                normal_bias: 0.0,
                given: true,
            });
        }
        let kept = &mut self.kept[at];
        (kept.given, kept.changed, kept.normal_bias) = (true, changed, light.normal_bias);
        if changed {
            (kept.point, kept.pose) = (light.point, pose);
            kept.texel = local_texel(if light.point { FACE_ANGLE } else { pose.angle });
            kept.make();
        }
        self.order.push(at as u16);
    }

    /// Whether a light of `now` is where its maps of `held` were made, to a rounding in a frame whose origin moved.
    fn same(&self, held: &Pose, now: &Pose) -> bool {
        let near = |axis: usize| {
            let apart = (held.position[axis] - now.position[axis]).abs();
            apart == 0.0 || self.shifted && apart <= SAME_PLACE
        };
        let turned = (held.direction, held.angle, held.range) != (now.direction, now.angle, now.range);
        !turned && (0..3).all(near)
    }

    /// Ends the frame's lights: one that was not given is forgotten.
    pub fn end(&mut self) {
        self.shifted = false;
        let mut at = 0;
        while at < self.kept.len() {
            if self.kept[at].given {
                at += 1;
                continue;
            }
            self.kept.remove(at);
            for place in &mut self.order {
                *place -= u16::from(usize::from(*place) > at);
            }
        }
    }

    /// The frame's lights with maps, in the order they were given.
    pub fn given(&self) -> impl Iterator<Item = &LocalMap> + '_ {
        self.order.iter().map(|&at| &self.kept[usize::from(at)])
    }
}

/// A spot light's cone, short of nothing and of everything.
fn angle_in_bounds(angle: f64) -> f64 {
    angle.clamp(1e-3, core::f64::consts::PI - 1e-3)
}

/// What a view sees lights through.
#[derive(Clone, Copy, Debug)]
pub struct Eye {
    /// The world to clip space, column-major.
    pub view_projection: [f64; 16],
    /// A point's depth in the view is `depth[0..3] . point + depth[3]`.
    pub depth: [f64; 4],
    pub near: f64,
    pub far: f64,
    pub place: [f64; 3],
}

/// Where a view sees the sphere of `pose`: least x, y and most x, y in clip space, y up, then its least and most depth;
/// `None` for a sphere it does not see. One that reaches behind the eye takes the whole view.
pub fn screen_rect(eye: &Eye, pose: &Pose) -> Option<[f32; 6]> {
    let ([x, y, z], reach) = (pose.position, pose.range);
    let deep = eye.depth[0] * x + eye.depth[1] * y + eye.depth[2] * z + eye.depth[3];
    let (front, back) = ((deep - reach).max(0.0), deep + reach);
    if back <= eye.near || front >= eye.far {
        return None;
    }
    let m = &eye.view_projection;
    let (mut least, mut most) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for corner in 0..8 {
        let side = |axis: usize| if corner >> axis & 1 == 1 { reach } else { -reach };
        let (x, y, z) = (x + side(0), y + side(1), z + side(2));
        let row = |line: usize| m[line] * x + m[4 + line] * y + m[8 + line] * z + m[12 + line];
        let w = row(3);
        if w.is_nan() || w <= 1e-6 {
            (least, most) = ([-1.0; 2], [1.0; 2]);
            break;
        }
        for axis in 0..2 {
            let at = row(axis) / w;
            least[axis] = least[axis].min(at);
            most[axis] = most[axis].max(at);
        }
    }
    let (least, most) = (least.map(|side| side.max(-1.0)), most.map(|side| side.min(1.0)));
    if least[0] >= most[0] || least[1] >= most[1] {
        return None;
    }
    Some([least[0], least[1], most[0], most[1], front, back].map(|value| value as f32))
}

/// A slot's light, as the view sees it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slot {
    pub light: u32,
    /// [`screen_rect`]'s.
    pub seen: [f32; 6],
    pub softness: f32,
    pub normal_bias: f32,
    pub sampled: bool,
}

/// A light the view sees.
#[derive(Clone, Copy, Debug)]
struct Candidate {
    /// Its place in the frame's lights.
    at: u32,
    id: u32,
    /// The distance from the eye to its sphere.
    distance: f64,
    /// Its place in line: the distance, or a number below 0 for a light that goes before the automatic ones.
    key: f64,
    seen: [f32; 6],
}

/// A view's slots, kept from frame to frame: a light stays in its slot while it holds one.
#[derive(Debug, Default)]
pub struct ViewSlots {
    held: [Option<u32>; SLOTS],
    /// Which of them go to another light in the next frame, a bit each.
    leaving: u32,
    slots: [Option<Slot>; SLOTS],
    candidates: Vec<Candidate>,
}

impl ViewSlots {
    pub fn reserve(&mut self, lights: usize) -> bool {
        room(&mut self.candidates, lights)
    }

    pub fn reset(&mut self) {
        self.held = [None; SLOTS];
        self.leaving = 0;
        self.slots = [None; SLOTS];
    }

    /// The slots by index.
    pub fn slots(&self) -> &[Option<Slot>; SLOTS] {
        &self.slots
    }

    /// The last slot in use, plus one.
    pub fn used(&self) -> usize {
        self.slots.iter().rposition(Option::is_some).map_or(0, |last| last + 1)
    }

    /// Whether the view has a slot for light `id` that it keeps; `None` for one it does not see.
    pub fn reads(&self, id: u32) -> Option<bool> {
        self.candidates.iter().find(|candidate| candidate.id == id)?;
        let at = self.held.iter().position(|held| *held == Some(id));
        Some(at.is_some_and(|at| self.leaving & 1 << at == 0))
    }

    /// The slots of the frame's `lights` seen from `eye`, of the first `most`. A light of `served` that would lose its slot
    /// has it for this frame still: it has no other map.
    pub fn update(&mut self, lights: &[Light], eye: &Eye, served: &[u32], most: usize) {
        self.candidates.clear();
        for (at, light) in lights.iter().enumerate().take(self.candidates.capacity()) {
            if light.in_line == InLine::Never {
                continue;
            }
            let Some(seen) = screen_rect(eye, &light.pose) else {
                continue;
            };
            let away: [f64; 3] = core::array::from_fn(|axis| light.pose.position[axis] - eye.place[axis]);
            let apart = libm::sqrt(away.iter().map(|side| side * side).sum());
            // (an f32, as the TypeScript keeps it)
            let distance = f64::from((apart - light.pose.range).max(0.0) as f32);
            let key = if light.in_line == InLine::First { -1.0 / (1.0 + distance) } else { distance };
            self.candidates.push(Candidate { at: at as u32, id: light.id, distance, key, seen });
        }
        self.take(served, most.min(SLOTS));
        for (slot, held) in self.slots.iter_mut().zip(&self.held) {
            let of = |id: &u32| self.candidates.iter().find(|candidate| candidate.id == *id);
            *slot = held.as_ref().and_then(of).map(|candidate| {
                let light = &lights[candidate.at as usize];
                Slot {
                    light: light.id,
                    seen: candidate.seen,
                    softness: light.softness,
                    normal_bias: light.normal_bias,
                    sampled: light.sampled,
                }
            });
        }
    }

    /// Gives the slots to the candidates: who holds one keeps it while near enough, the first in line take the free ones.
    fn take(&mut self, served: &[u32], most: usize) {
        let (first, count) = nearest(&self.candidates, most);
        let last = (count == most).then(|| self.candidates[first[count - 1] as usize]);
        self.leaving = 0;
        for (at, held) in self.held.iter_mut().enumerate() {
            let candidate = self.candidates.iter().find(|candidate| Some(candidate.id) == *held);
            let stays = candidate.is_some_and(|candidate| match last {
                Some(last) if (candidate.key < 0.0) != (last.key < 0.0) => candidate.key < 0.0,
                Some(last) => candidate.distance <= last.distance * HYSTERESIS,
                None => true,
            });
            if stays && at < most {
                continue;
            }
            if at < most && candidate.is_some_and(|candidate| served.contains(&candidate.id)) {
                self.leaving |= 1 << at;
            } else {
                *held = None;
            }
        }
        for &at in &first[..count] {
            let id = self.candidates[at as usize].id;
            if self.held.contains(&Some(id)) {
                continue;
            }
            let Some(free) = self.held[..most].iter_mut().find(|held| held.is_none()) else {
                break;
            };
            *free = Some(id);
        }
    }
}

/// The first `most` of `candidates` in line, the first first, by index, and how many: of two as far, the earlier.
fn nearest(candidates: &[Candidate], most: usize) -> ([u32; SLOTS], usize) {
    let (mut chosen, mut count) = ([0; SLOTS], 0);
    let key = |at: u32| candidates[at as usize].key;
    for at in 0..candidates.len() as u32 {
        if count == most && key(at) >= key(chosen[most - 1]) {
            continue;
        }
        let mut place = count.min(most - 1);
        count = (count + 1).min(most);
        while place > 0 && key(chosen[place - 1]) > key(at) {
            chosen[place] = chosen[place - 1];
            place -= 1;
        }
        chosen[place] = at;
    }
    (chosen, count)
}
