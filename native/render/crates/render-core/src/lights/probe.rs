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
//!
//! **The core's own frame chooses a pixel** (task D13b, ruling R164): [`Shown`] and [`Volume`] are a probe and a volume
//! as `lighting/captures.wgsl` reads them, in the order it blends them in, which is the order above. The pick above
//! stays the hybrid frame's.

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

/// The words of a probe's record and of a volume's (`CAPTURE_RECORD` in `lighting/captures.wgsl`, in `vec4u`s).
pub const RECORD_WORDS: usize = 16;
/// The volumes a frame reads at most (`probeVolume/selection.ts`' `PROBE_VOLUMES_PER_VIEW`).
pub const VOLUMES_MOST: usize = 4;
/// `PROBE_BOX_PROJECTION` of a probe's record.
const BOX_PROJECTION: u32 = 1;

/// `a` before `b`: the larger priority, then the smaller box, then the lower row.
fn before(a: (i32, f32, u32), b: (i32, f32, u32)) -> core::cmp::Ordering {
    (b.0.cmp(&a.0)).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2))
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// `v` turned by the unit quaternion `q`.
fn turn(q: [f32; 4], v: [f32; 3]) -> [f32; 3] {
    let cross = |a: [f32; 3], b: [f32; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let axis = [q[0], q[1], q[2]];
    let once = cross(axis, v);
    let twice = cross(axis, core::array::from_fn(|k| once[k] + q[3] * v[k]));
    core::array::from_fn(|k| v[k] + 2.0 * twice[k])
}

/// A box somewhere.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Place {
    pub centre: [f32; 3],
    /// Half its size along its own axes.
    pub extent: [f32; 3],
    /// Its own axes to the world's, a unit quaternion.
    pub rotation: [f32; 4],
}

impl Place {
    /// Whether any of the box may be seen by a view of `planes` (`View.planes`: a point is inside where each is at least 0).
    pub fn seen(&self, planes: &[f32; 24]) -> bool {
        let axes: [[f32; 3]; 3] = core::array::from_fn(|axis| {
            turn(self.rotation, core::array::from_fn(|k| if k == axis { self.extent[axis] } else { 0.0 }))
        });
        planes.as_chunks::<4>().0.iter().all(|&[x, y, z, w]| {
            let normal = [x, y, z];
            let reach: f32 = axes.iter().map(|&axis| dot(normal, axis).abs()).sum();
            // (a view with no plane there, and a number that is none, sees it)
            !(dot(normal, self.centre) + w + reach < 0.0)
        })
    }

    fn size(&self) -> f32 {
        let [x, y, z] = self.extent;
        8.0 * x * y * z
    }

    /// The distance from `point` to the box along the world's axes, squared; 0 inside it.
    fn from(&self, point: [f32; 3]) -> f32 {
        (0..3)
            .map(|k| ((point[k] - self.centre[k]).abs() - self.extent[k]).max(0.0))
            .map(|out| out * out)
            .sum()
    }
}

/// A probe with a picture.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Shown {
    pub row: u32,
    /// Its cube of the array, and the texels a face of it has.
    pub slot: u32,
    pub side: u32,
    /// The array's level its cube begins at.
    pub first_level: u32,
    pub place: Place,
    pub blend: f32,
    pub intensity: f32,
    pub priority: i32,
    pub projected: bool,
}

impl Shown {
    /// Puts `probes` in the order a pixel blends them in.
    pub fn sort(probes: &mut [Shown]) {
        let key = |probe: &Shown| (probe.priority, probe.place.size(), probe.row);
        probes.sort_unstable_by(|a, b| before(key(a), key(b)));
    }

    /// Its record. `capturing` is the row of the view that draws a probe's face this frame plus one, 0 for none: that
    /// view reads no probe.
    pub fn record(&self, capturing: u32) -> [u32; RECORD_WORDS] {
        let ([x, y, z], [a, b, c], [i, j, k, w]) = (self.place.centre, self.place.extent, self.place.rotation);
        let mut out = [0; RECORD_WORDS];
        let floats = [x, y, z, 0.0, a, b, c, self.blend.max(0.0), i, j, k, w, self.intensity.max(0.0), 0.0, 0.0, self.side as f32];
        for (out, value) in out.iter_mut().zip(floats) {
            *out = value.to_bits();
        }
        out[3] = self.slot;
        out[13] = if self.projected { BOX_PROJECTION } else { 0 } | self.first_level << 8;
        out[14] = capturing;
        out
    }
}

/// A volume of irradiance probes whose atlas is on the device. Its box stands along the world's axes.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Volume {
    pub row: u32,
    pub place: Place,
    pub blend: f32,
    pub intensity: f32,
    /// Metres off the surface a pixel is looked up.
    pub bias: f32,
    pub probes: [u32; 3],
}

impl Volume {
    /// Which of `volumes` a frame of cameras at `eyes` reads: the [`VOLUMES_MOST`] nearest to any of them (ties to the
    /// smaller, then the lower row), put first; how many. Those are then in the order a pixel blends them in, the
    /// smallest first (`chooseProbeVolumes`).
    pub fn choose(volumes: &mut [Volume], eyes: &[[f32; 3]]) -> usize {
        let key = |volume: &Volume| (0, volume.place.size(), volume.row);
        if volumes.len() > VOLUMES_MOST {
            let far = |volume: &Volume| eyes.iter().map(|&eye| volume.place.from(eye)).fold(f32::INFINITY, f32::min);
            volumes.sort_unstable_by(|a, b| far(a).total_cmp(&far(b)).then(before(key(a), key(b))));
        }
        let count = volumes.len().min(VOLUMES_MOST);
        volumes[..count].sort_unstable_by(|a, b| before(key(a), key(b)));
        count
    }

    /// Its record: it begins at slice `first` of a texture of `size` texels.
    pub fn record(&self, first: u32, size: [u32; 3]) -> [u32; RECORD_WORDS] {
        let (centre, extent) = (self.place.centre, self.place.extent);
        let [x, y, z]: [f32; 3] = core::array::from_fn(|k| centre[k] - extent[k]);
        let [a, b, c] = extent.map(|half| (2.0 * half).max(1e-6));
        let [i, j, k] = self.probes.map(|count| count as f32);
        let [u, v, w] = size.map(|side| 1.0 / side.max(1) as f32);
        let floats = [x, y, z, self.blend.max(0.0), a, b, c, self.bias, i, j, k, self.intensity.max(0.0), 0.0, u, v, w];
        let mut out = floats.map(f32::to_bits);
        out[12] = first;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    const HALF: f32 = core::f32::consts::FRAC_1_SQRT_2;
    /// An eighth of a turn about y.
    const EIGHTH: [f32; 4] = [0.0, 0.382_683_43, 0.0, 0.923_879_5];

    fn place(centre: [f32; 3], extent: [f32; 3]) -> Place {
        Place { centre, extent, rotation: [0.0, 0.0, 0.0, 1.0] }
    }

    /// The planes of a view that sees what is past `least` along +x.
    fn past(least: f32) -> [f32; 24] {
        let mut planes = [0.0; 24];
        planes[..4].copy_from_slice(&[1.0, 0.0, 0.0, -least]);
        planes
    }

    #[test]
    fn a_box_is_seen_as_far_as_its_turned_corners_reach() {
        let straight = place([10.0, 0.0, 0.0], [1.0, 2.0, 1.0]);
        assert!(straight.seen(&past(10.9)) && !straight.seen(&past(11.1)));
        // turned by an eighth, its corner is the square root of two out
        let turned = Place { rotation: EIGHTH, ..straight };
        assert!(turned.seen(&past(11.4)) && !turned.seen(&past(11.5)));
        assert!(!turned.seen(&past(12.0)) && turned.seen(&[0.0; 24]));
        // a number that is none is seen: the pixel leaves it out
        assert!(place([f32::NAN, 0.0, 0.0], [1.0; 3]).seen(&past(0.0)));
    }

    #[test]
    fn a_vector_turns_as_the_shader_turns_it() {
        let [x, y, z] = turn(EIGHTH, [0.0, 0.0, 1.0]);
        assert!((x - HALF).abs() < 1e-6 && y == 0.0 && (z - HALF).abs() < 1e-6, "left-handed about y: +z to +x");
    }

    #[test]
    fn a_pixel_blends_by_priority_then_size_then_row() {
        let shown = |row: u32, half: f32, priority: i32| Shown {
            row,
            priority,
            place: place([0.0; 3], [half; 3]),
            ..Shown::default()
        };
        let mut probes = [shown(4, 1.0, 0), shown(3, 5.0, 0), shown(2, 1.0, 0), shown(1, 9.0, 1)];
        Shown::sort(&mut probes);
        assert_eq!(probes.map(|probe| probe.row), [1, 2, 4, 3]);
    }

    #[test]
    fn a_probes_record_is_the_shaders() {
        let probe = Shown {
            row: 7,
            slot: 3,
            side: 128,
            first_level: 2,
            place: Place { centre: [1.0, 2.0, 3.0], extent: [4.0, 5.0, 6.0], rotation: EIGHTH },
            blend: -1.0,
            intensity: 0.5,
            priority: 0,
            projected: true,
        };
        let f = f32::to_bits;
        let [i, j, k, w] = EIGHTH.map(f);
        let words = [f(1.0), f(2.0), f(3.0), 3, f(4.0), f(5.0), f(6.0), 0, i, j, k, w, f(0.5), 0x201, 9, f(128.0)];
        assert_eq!(probe.record(9), words, "a blend below none is none");
        assert_eq!(Shown { projected: false, ..probe }.record(0)[13..15], [0x200, 0]);
    }

    fn volume(row: u32, at: f32, half: f32) -> Volume {
        Volume { row, place: place([at, 0.0, 0.0], [half; 3]), ..Volume::default() }
    }

    #[test]
    fn the_nearest_four_volumes_are_read_the_smallest_first() {
        let rows = |volumes: &[Volume], count: usize| volumes[..count].iter().map(|v| v.row).collect::<Vec<_>>();
        // four or fewer are all read, however far
        let mut few = [volume(1, 900.0, 3.0), volume(2, 0.0, 9.0), volume(3, 5.0, 3.0)];
        assert_eq!(Volume::choose(&mut few, &[[0.0; 3]]), 3);
        assert_eq!(rows(&few, 3), [1, 3, 2]);
        let many = [volume(1, 0.0, 5.0), volume(2, 20.0, 1.0), volume(3, 40.0, 2.0), volume(4, 60.0, 1.0), volume(5, 80.0, 4.0)];
        for (eyes, want) in [
            (&[[0.0; 3]][..], [2, 4, 3, 1]),
            (&[[100.0, 0.0, 0.0]], [2, 4, 3, 5]),
            // the nearest to any camera
            (&[[0.0; 3], [80.0, 0.0, 0.0]], [2, 4, 5, 1]),
        ] {
            let mut volumes = many;
            assert_eq!(Volume::choose(&mut volumes, eyes), 4);
            assert_eq!(rows(&volumes, 4), want, "{eyes:?}");
        }
    }

    #[test]
    fn a_volumes_record_is_the_shaders() {
        let volume = Volume {
            row: 1,
            place: place([1.0, 2.0, 3.0], [2.0, 1.0, 0.0]),
            blend: 0.25,
            intensity: 2.0,
            bias: 0.75,
            probes: [4, 3, 5],
        };
        let words = volume.record(6, [12, 4, 16]);
        let floats: Vec<f32> = words.iter().map(|&word| f32::from_bits(word)).collect();
        // a box with no depth is divided by, not by nothing
        assert_eq!(floats[..12], [-1.0, 1.0, 3.0, 0.25, 4.0, 2.0, 1e-6, 0.75, 4.0, 3.0, 5.0, 2.0]);
        assert_eq!((words[12], &floats[13..]), (6, &[1.0 / 12.0, 0.25, 0.0625][..]));
    }
}
