//! The records of the frame's cookies, one a light that has one, as `lighting/cookies.wgsl` reads them of `captures`:
//! where its picture is in the atlas and how the light projects it.
//!
//! **The axes the picture lies along** are worked out of the light's direction and its node's +X: u along +X and v along
//! +Y, which is their cross product. A sun that the sky moves shines another way than its node: its picture lies square to
//! the light all the same, where Babylon's path lays it square to the node and shears it (ruling R107). A mirrored node's
//! +Y is the other way: `Light.cookie_tiling` y is below 0 then, whatever the kind of the light.
//!
//! **A sun's picture stays on the world** when the render origin moves: its shift is counted from the World's own origin,
//! where Babylon's path counts it from the render origin and the picture jumps with it.

use alloc::vec::Vec;

use render_abi::tables::light_kind;

use super::atlas::Place;
use super::unit;

/// Words of a record: `COOKIE_RECORD` `vec4u`s.
const WORDS: usize = 16;
/// The least metres a repeat covers.
const LEAST_REPEAT: f32 = 1e-3;

/// How a light projects its cookie.
#[derive(Clone, Copy, Debug)]
pub(super) struct Lens {
    /// `render_abi::tables::light_kind`.
    pub(super) kind: u8,
    /// The way it shines and its node's +X, square to it, both of length 1 ([`across`]).
    pub(super) direction: [f32; 3],
    pub(super) tangent: [f32; 3],
    /// `Light.cookie_tiling`.
    pub(super) tiling: [f32; 4],
    /// A spot's whole cone, radians.
    pub(super) cone: f32,
}

/// The frame's records.
#[derive(Debug, Default)]
pub(super) struct CookieLights {
    words: Vec<u32>,
}

impl CookieLights {
    pub(super) fn reserve(&mut self, lights: usize) -> bool {
        let words = lights * WORDS;
        self.words.try_reserve_exact(words.saturating_sub(self.words.len())).is_ok()
    }

    pub(super) fn clear(&mut self) {
        self.words.clear();
    }

    pub(super) fn count(&self) -> u32 {
        (self.words.len() / WORDS) as u32
    }

    pub(super) fn words(&self) -> &[u32] {
        &self.words
    }

    /// Adds the cookie at `place` of a light of `lens`, with the render origin at `origin`. Its place among the records plus
    /// one, 0 where there is no room.
    pub(super) fn push(&mut self, place: &Place, lens: &Lens, origin: [f64; 3]) -> u32 {
        if self.words.capacity() - self.words.len() < WORDS {
            return 0;
        }
        self.words.extend(record(place, lens, origin).as_flattened().iter().map(|v| v.to_bits()));
        self.count()
    }
}

/// The record of the cookie at `place` of a light of `lens`, with the render origin at `origin`: the picture's rectangle
/// in texels, the node's +X and the picture's last level, its +Y, then a spot's half over the tangent of its half cone or
/// a sun's repeats a metre and its shift in repeats.
pub(super) fn record(place: &Place, lens: &Lens, origin: [f64; 3]) -> [[f32; 4]; 4] {
    let ahead = lens.direction;
    let right = lens.tangent;
    let [sx, sy, ox, oy] = lens.tiling;
    let up = if lens.kind == light_kind::DIRECTIONAL { cross(ahead, right) } else { upright(ahead, right, sy) };
    let shape = match lens.kind {
        light_kind::DIRECTIONAL => {
            let repeats = [sx, sy].map(|size| 1.0 / size.abs().max(LEAST_REPEAT).copysign(size));
            let shift = |axis: [f32; 3], offset: f32, repeats: f32| {
                let world: f64 = (0..3).map(|k| f64::from(axis[k]) * origin[k]).sum();
                let turns = (world + f64::from(offset)) * f64::from(repeats);
                (turns - libm::floor(turns)) as f32
            };
            [repeats[0], repeats[1], shift(right, ox, repeats[0]), shift(up, oy, repeats[1])]
        }
        kind => {
            let cone = f64::from(lens.cone).clamp(1f64.to_radians(), 179f64.to_radians());
            let spread = if kind == light_kind::SPOT { 0.5 / libm::tan(cone * 0.5) } else { 0.0 };
            [spread as f32, 0.0, 0.0, 0.0]
        }
    };
    [
        [place.x, place.y, place.width, place.height].map(|texels| f32::from(texels)),
        [right[0], right[1], right[2], f32::from(place.mips.max(1) - 1)],
        [up[0], up[1], up[2], 0.0],
        shape,
    ]
}

/// `x` made square to `ahead` and of length 1; any such way where it has none.
pub(super) fn across(ahead: [f32; 3], x: [f32; 3]) -> [f32; 3] {
    let square = |v: [f32; 3]| {
        let along = v[0] * ahead[0] + v[1] * ahead[1] + v[2] * ahead[2];
        [0, 1, 2].map(|k| v[k] - ahead[k] * along)
    };
    let least = if ahead[0].abs() < 0.8 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let made = square(x);
    let long = made.iter().map(|v| v * v).sum::<f32>() > 1e-6;
    unit(if long { made } else { square(least) }).unwrap_or(least)
}

/// The node's +Y of a light that is no sun, shining along `ahead` with its +X along `right`; the other way of a mirrored
/// node, whose `Light.cookie_tiling` y, `mirrored`, is below 0.
pub(super) fn upright(ahead: [f32; 3], right: [f32; 3], mirrored: f32) -> [f32; 3] {
    let up = cross(ahead, right);
    if mirrored < 0.0 { up.map(|v| -v) } else { up }
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
