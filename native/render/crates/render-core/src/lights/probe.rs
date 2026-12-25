//! The probe each drawable reflects: `probeBoxes.ts`' `blendProbes` (with `pickProbe`), as `BabylonProbes.lookup`
//! calls it for a mesh (`meshes.ts`: the point is the drawable's world translation, `world[12..15]`).
//!
//! **The rule.** A probe is a candidate when its row is live and enabled, its kind is a reflection probe, it has a
//! capture (`texture` not 0: `BabylonProbes` looks up only captured probes) and its layer mask meets the drawable's.
//! A box holds a point when on no axis `|p - centre| > extent` (edges inclusive; boxes along the world's axes, as the
//! TypeScript's: a probe's `rotation` is not read). The primary is the candidate holding the point with the highest
//! `priority`, then the smallest volume (`(2·extent)` multiplied over the axes), then the lowest row (the TypeScript's
//! lower id). The secondary is the next by the same order. The primary's weight, 0 to 1 in eighths, is how far inside
//! its faces the point is over its `blend_distance`; a weight of 1, no secondary or no blend distance give the primary
//! alone. The TypeScript has no priority or layer mask: with every priority equal and every mask meeting, this is its
//! rule exactly. Doubles, as the TypeScript.
//!
//! **Two drawables a step** through the boxes ([`F2`]); the order between the boxes that hold a point is scalar.

use super::f2::F2;
use super::math;

/// The most a probe's weight is rounded to: eighths (`BLEND_STEPS`).
pub const BLEND_STEPS: f64 = 8.0;

/// One candidate probe, made once a frame from its row.
#[derive(Clone, Copy, Debug, Default)]
pub struct Candidate {
    pub row: u32,
    pub centre: [f64; 3],
    pub extent: [f64; 3],
    pub volume: f64,
    pub priority: i32,
    pub layers: u32,
    pub blend: f64,
}

impl Candidate {
    /// `a` wins over `b`.
    #[inline]
    fn before(&self, b: &Candidate) -> bool {
        self.priority > b.priority
            || (self.priority == b.priority
                && (self.volume < b.volume || (self.volume == b.volume && self.row < b.row)))
    }
}

/// A drawable's probes: primary row, secondary row (0: none), the primary's weight (0 without a primary).
pub type Pick = (u32, u32, f32);

/// The best two of the candidates holding the points.
fn finish(c: &[Candidate], best: [usize; 2], p: [f64; 3]) -> Pick {
    const NONE: usize = usize::MAX;
    if best[0] == NONE {
        return (0, 0, 0.0);
    }
    let primary = &c[best[0]];
    if best[1] == NONE || primary.blend <= 0.0 {
        return (primary.row, 0, 1.0);
    }
    let inside = math::min(
        math::min(
            primary.extent[0] - (p[0] - primary.centre[0]).abs(),
            primary.extent[1] - (p[1] - primary.centre[1]).abs(),
        ),
        primary.extent[2] - (p[2] - primary.centre[2]).abs(),
    );
    let share = math::min(1.0, math::max(0.0, inside / primary.blend));
    let weight = math::round_non_negative(share * BLEND_STEPS) / BLEND_STEPS;
    if weight >= 1.0 {
        (primary.row, 0, 1.0)
    } else {
        (primary.row, c[best[1]].row, weight as f32)
    }
}

/// Puts candidate `k` among the best two.
#[inline]
fn rank(c: &[Candidate], best: &mut [usize; 2], k: usize) {
    const NONE: usize = usize::MAX;
    if best[0] == NONE || c[k].before(&c[best[0]]) {
        best[1] = best[0];
        best[0] = k;
    } else if best[1] == NONE || c[k].before(&c[best[1]]) {
        best[1] = k;
    }
}

/// The probes of drawables `a` and `b` (points and layer masks); `b` may be absent.
pub fn pick_two(c: &[Candidate], a: ([f64; 3], u32), b: Option<([f64; 3], u32)>) -> (Pick, Pick) {
    const NONE: usize = usize::MAX;
    let (pb, lb) = b.unwrap_or(([0.0; 3], 0));
    let (pa, la) = a;
    let px = F2::new(pa[0], pb[0]);
    let py = F2::new(pa[1], pb[1]);
    let pz = F2::new(pa[2], pb[2]);
    let mut best = [[NONE; 2]; 2];
    let zero = F2::splat(0.0);
    for (k, q) in c.iter().enumerate() {
        let mut inside = 0b11u32;
        for (p, axis) in [(px, 0), (py, 1), (pz, 2)] {
            let d = p.sub(F2::splat(q.centre[axis]));
            let e = F2::splat(q.extent[axis]);
            // `|d| > e` puts the point out: in is `d <= e` and `d >= -e`
            inside &= e.ge_mask(d) & d.ge_mask(zero.sub(e));
        }
        if inside & 1 != 0 && q.layers & la != 0 {
            rank(c, &mut best[0], k);
        }
        if inside & 2 != 0 && q.layers & lb != 0 {
            rank(c, &mut best[1], k);
        }
    }
    (finish(c, best[0], pa), finish(c, best[1], pb))
}
