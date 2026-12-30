//! Each view's light list and its cluster grid: `clusteredLightCulling.ts` (the list, its order and the depth slices'
//! light ranges, operation for operation) and Babylon's light proxy shader (`lightProxy.vertex`, the tiles each
//! listed light marks in the tile mask, transcribed into doubles).
//!
//! **Spaces and units.** Light positions and ranges are origin-relative metres (the light table's `position_range`);
//! the view matrix is the view row's `view_matrix` (world to view, left-handed, +Z forward), its projection the row's
//! `projection` (depth 0 to 1), its planes the row's `planes` (inside where `a·x + b·y + c·z + d >= 0`), its near and
//! far planes the row's `near` and `far` in metres of view depth. A light's **depth** is its centre's view z.
//!
//! **The list** (`cullClusteredLights`' `_updateLightData`): a clustered light is in a view when its sphere reaches
//! inside every plane (`n·p + d < -r` puts it out) and `depth - r <= far` and `depth + r >= near`; the view's lights
//! are ordered by their depth rounded to 32 bits (the TypeScript keeps depths in a `Float32Array`), ties by row (its
//! sort is stable over the container's insertion order, which is the rows'). A light with no range limit (0) has
//! Babylon's container `maxRange`, 16,383 m; a longer range is clipped to it.
//!
//! **The depth slices** (DOOM 2016's, as Babylon's): [`SLICES`] slices from `near` to `far`, logarithmic: slice
//! `floor(ln(depth) · scale + bias)` with `scale = SLICES / ln(far / near)` and `bias = -(SLICES · ln(near)) /
//! ln(far / near)`. Slice `s`'s range is `[first, last]`: the first and last place in the list of a light whose
//! `[depth - r, depth + r]` meets the slice, a place below `near` giving slice -1. An untouched slice keeps `[0, 0]`,
//! as the TypeScript's `fill(0)` leaves it; the shader then walks light 0 there, so the grid does too.
//!
//! **The tiles** ([`TILES`] × [`TILES`] over the view's normalised device coordinates; x from the left, **y from the
//! bottom**): a light marks the tiles between the two edges the proxy's vertex shader snaps its quad to: each axis
//! takes the sphere's two tangents in the view's xz (yz) plane, projected (a tangent whose `cos²` is at most 0.01,
//! a camera inside or at the sphere, takes the whole axis), snapped outward to whole tiles (`floor` below, `ceil`
//! above). The shader runs in 32 bits on the GPU; here it is doubles, so a light whose edge falls within a 32-bit
//! rounding of a tile's boundary can mark one tile more or less than the GPU's mask (each tile it marks is still one
//! its sphere's projection reaches).
//!
//! **A cluster** `(x, y, z)` holds the lights the shader walks there: the places `j` in slice `z`'s range whose tiles
//! hold `(x, y)`, ascending. No cap per cluster (Babylon has none). Its entries are `u16`: a view's clustered lights
//! past 65,535 (in depth order) are left out of its list.
//!
//! **A core frame's own rule** ([`Cut`], [`Tiles`], [`bound`], [`fill_placed`]). The above is Babylon's, kept while
//! Babylon draws from these lists. It leaves lights out of clusters they reach (a light behind and beside the camera
//! whose sphere comes round into the picture: a tangent behind the eye is taken for the other side's), it cuts no
//! orthographic view that begins at its camera, and it lists in a slice every light between the first and the last that
//! reach it. A core frame holds a light in every cluster its reach meets, whatever the projection, and in a slice only
//! if it reaches that slice:
//! - a spot is bounded by the sphere around its cone, not by the one around its reach ([`bound`]);
//! - a light without end reaches every cluster, so none names it: it is listed once, before them all; and no range is
//!   clipped to `MAX_RANGE`;
//! - a tile is met when the sphere reaches past the two planes through its edges, taken from the projection itself
//!   ([`Tiles`]), so nothing is assumed of it but that a point's `x / w` and `y / w` are where it is drawn;
//! - the first slice holds what is nearer than its beginning and the last what is farther than its end ([`Cut`]);
//! - in each slice a light has the tiles of what of it is in that slice ([`Slab::part`]), not those of the whole of it.

use core::ops::Range;

use super::f2::F2;
use super::math;

/// Depth slices (Babylon's `DefaultDepthSlices`).
pub const SLICES: usize = 16;
/// Tiles across each axis (Babylon's container: `horizontalTiles`, `verticalTiles`).
pub const TILES: usize = 64;
/// Clusters a view has.
pub const CLUSTERS: usize = TILES * TILES * SLICES;
/// The longest range a clustered light has (Babylon's container `maxRange`).
pub const MAX_RANGE: f64 = 16383.0;
/// The most clustered lights a view lists: places in its list are `u16`.
pub const MAX_LISTED: usize = 65535;

/// Every tile.
pub const ALL_TILES: [u8; 4] = [0, TILES as u8 - 1, 0, TILES as u8 - 1];
/// An empty tile rectangle.
pub const NO_TILES: [u8; 4] = [1, 0, 1, 0];

/// One view's inputs, from its row.
#[derive(Clone, Copy)]
pub struct ViewIn<'a> {
    pub planes: &'a [f32; 24],
    pub view: &'a [f32; 16],
    pub projection: &'a [f32; 16],
    pub near: f64,
    pub far: f64,
}

/// Whether the sphere `(x, y, z, r)` reaches inside every plane of `planes` (`clusteredLightCulling.ts`' test, in
/// doubles, summed left to right).
pub fn in_planes(planes: &[f32; 24], s: [f64; 4]) -> bool {
    planes.as_chunks::<4>().0.iter().all(|p| {
        let v = f64::from(p[0]) * s[0]
            + f64::from(p[1]) * s[1]
            + f64::from(p[2]) * s[2]
            + f64::from(p[3]);
        !(v < -s[3])
    })
}

/// The view depth of `(x, y, z)` under `m` (`Vector3.TransformCoordinatesFromFloatsToRef`'s z, with its divide).
pub fn depth(m: &[f32; 16], x: f64, y: f64, z: f64) -> f64 {
    let m = m.map(f64::from);
    let rz = x * m[2] + y * m[6] + z * m[10] + m[14];
    let rw = 1.0 / (x * m[3] + y * m[7] + z * m[11] + m[15]);
    rz * rw
}

/// The depth test after the planes: false past the far plane or before the near one.
pub fn in_depth(depth: f64, r: f64, near: f64, far: f64) -> bool {
    !(depth - r > far || depth + r < near)
}

/// The clustered lights of one view, by place: `spheres[i]` is candidate `i`'s `(x, y, z, r)`. Writes each listed
/// candidate's index and depth into `keyed` in list order and returns how many. Two candidates a step through the
/// planes. Allocates nothing.
pub fn cull(view: &ViewIn, spheres: &[[f64; 4]], keyed: &mut [(f32, u32)]) -> usize {
    let mut planes = [[F2::splat(0.0); 4]; 6];
    for (out, p) in planes.iter_mut().zip(view.planes.as_chunks::<4>().0) {
        *out = p.map(|v| F2::splat(f64::from(v)));
    }
    let mut count = 0;
    let mut keep = |i: usize, count: &mut usize| {
        let [x, y, z, r] = spheres[i];
        let d = depth(view.view, x, y, z);
        if in_depth(d, r, view.near, view.far) {
            keyed[*count] = (d as f32, i as u32);
            *count += 1;
        }
    };
    let pairs = spheres.len() / 2;
    for pair in 0..pairs {
        let (a, b) = (spheres[2 * pair], spheres[2 * pair + 1]);
        let (x, y, z, r) = (
            F2::new(a[0], b[0]),
            F2::new(a[1], b[1]),
            F2::new(a[2], b[2]),
            F2::new(a[3], b[3]),
        );
        let minus_r = F2::splat(0.0).sub(r);
        let mut inside = 0b11u32;
        for p in &planes {
            let v = p[0].mul(x).add(p[1].mul(y)).add(p[2].mul(z)).add(p[3]);
            // `v < -r` puts it out; for numbers that are not NaN, kept is `v >= -r`
            inside &= v.ge_mask(minus_r);
        }
        if inside & 1 != 0 {
            keep(2 * pair, &mut count);
        }
        if inside & 2 != 0 {
            keep(2 * pair + 1, &mut count);
        }
    }
    if spheres.len() % 2 == 1 {
        let i = spheres.len() - 1;
        if in_planes(view.planes, spheres[i]) {
            keep(i, &mut count);
        }
    }
    let listed = &mut keyed[..count];
    listed.sort_unstable_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(core::cmp::Ordering::Equal)
            .then(a.1.cmp(&b.1))
    });
    count.min(MAX_LISTED)
}

/// The depth slices' scale and bias for a view (`_sliceScale`, `_sliceBias`).
pub fn slice_data(near: f64, far: f64) -> (f64, f64) {
    let log_far_near = math::log(far / near);
    let scale = SLICES as f64 / log_far_near;
    let bias = -(SLICES as f64 * math::log(near)) / log_far_near;
    (scale, bias)
}

/// Each slice's `[first, last]` place for the listed lights (`depths[j]`, `ranges[j]` in list order).
pub fn slice_ranges(
    keyed: &[(f32, u32)],
    spheres: &[[f64; 4]],
    near: f64,
    (scale, bias): (f64, f64),
    out: &mut [[u32; 2]; SLICES],
) {
    *out = [[0; 2]; SLICES];
    let mut min_slice: i64 = -1;
    let slice = |d: f64| -> f64 {
        if d < near {
            -1.0
        } else {
            libm::floor(math::log(d) * scale + bias)
        }
    };
    for (j, &(depth, i)) in keyed.iter().enumerate() {
        let depth = f64::from(depth);
        let range = spheres[i as usize][3];
        let (first, last) = (slice(depth - range), slice(depth + range));
        if !(first <= last) {
            continue;
        }
        let first = math::max(first, 0.0);
        let last = math::min(last, (SLICES - 1) as f64);
        let mut s = first;
        while s <= last {
            let si = s as i64;
            if si > min_slice {
                out[si as usize][0] = j as u32;
                min_slice = si;
            }
            out[si as usize][1] = j as u32;
            s += 1.0;
        }
    }
}

/// The tiles light `(x, y, z, r)` marks in a view: `[x0, x1, y0, y1]`, inclusive, [`NO_TILES`] for none. Lane 0 is the
/// x axis, lane 1 the y axis, as the shader's `vec2`s.
pub fn tiles(view: &[f32; 16], projection: &[f32; 16], s: [f64; 4]) -> [u8; 4] {
    let m = view.map(f64::from);
    let p = projection.map(f64::from);
    let [x, y, z, r] = s;
    let vx = x * m[0] + y * m[4] + z * m[8] + m[12];
    let vy = x * m[1] + y * m[5] + z * m[9] + m[13];
    let vz = x * m[2] + y * m[6] + z * m[10] + m[14];
    let a = F2::new(vx, vy);
    let zz = F2::splat(vz);
    let dist_sq = a.mul(a).add(zz.mul(zz));
    let sin_sq = F2::splat(r * r).div(dist_sq);
    let cos_sq = F2::splat(1.0).sub(sin_sq).max_eps(F2::splat(0.01));
    let sc = sin_sq.mul(cos_sq).sqrt();
    let cos = cos_sq.to_array();
    let mut edges = [[0.0f64; 2]; 2];
    for (k, sign) in [-1.0f64, 1.0].into_iter().enumerate() {
        let sin_cos = F2::splat(sign).mul(sc);
        let ra = cos_sq.mul(a).add(sin_cos.mul(zz));
        let rz = F2::splat(0.0).sub(sin_cos).mul(a).add(cos_sq.mul(zz));
        let clip = F2::new(p[0], p[5])
            .mul(ra)
            .add(F2::new(p[8], p[9]).mul(rz))
            .add(F2::new(p[12], p[13]));
        let w = F2::new(p[3], p[7])
            .mul(ra)
            .add(F2::splat(p[11]).mul(rz))
            .add(F2::splat(p[15]));
        let proj = clip.div(w.max_eps(F2::splat(0.01))).to_array();
        for lane in 0..2 {
            let ndc = if cos[lane] > 0.01 { proj[lane] } else { sign };
            let tile = (ndc + 1.0) * (TILES as f64 / 2.0);
            edges[lane][k] = if sign > 0.0 {
                libm::ceil(tile)
            } else {
                libm::floor(tile)
            };
        }
    }
    let mut out = NO_TILES;
    for lane in 0..2 {
        let [a, b] = edges[lane];
        if a.is_nan() || b.is_nan() {
            return NO_TILES;
        }
        let lo = math::max(math::min(a, b), 0.0);
        let hi = math::min(math::max(a, b) - 1.0, (TILES - 1) as f64);
        if lo > hi {
            return NO_TILES;
        }
        out[lane * 2] = lo as u8;
        out[lane * 2 + 1] = hi as u8;
    }
    out
}

/// A light of a core frame in one slice of a view: the name its clusters list it by, and where its reach is.
#[derive(Clone, Copy, Debug, Default)]
pub struct Placed {
    /// Its place among the frame's records.
    pub name: u16,
    pub slice: u8,
    /// `[x0, x1, y0, y1]`, inclusive.
    pub tiles: [u8; 4],
}

/// The sphere `(x, y, z, r)` a core frame bounds a point or spot light by: `at` with its reach in `w` (0 or less:
/// without end), and for a spot the way it shines (`direction`, any length but 0) and its cone's whole angle in radians.
///
/// A cone of half-angle `a` and reach `r` with its round end fits in the sphere through its apex and its rim, whose
/// radius is `r / (2 cos a)`, while `a` is at most 45 degrees, and past that in the one around its rim, `r sin a`.
pub fn bound(at: [f32; 4], cone: Option<([f32; 4], f32)>) -> [f64; 4] {
    let [x, y, z, r] = at.map(f64::from);
    if !(r > 0.0) {
        return [x, y, z, f64::INFINITY];
    }
    let whole = [x, y, z, r];
    let Some((direction, angle)) = cone else {
        return whole;
    };
    let [dx, dy, dz, _] = direction.map(f64::from);
    let length = libm::sqrt(dx * dx + dy * dy + dz * dz);
    let (sin, cos) = libm::sincos(f64::from(angle) * 0.5);
    if !(length > 0.0 && cos > 0.0 && sin > 0.0) {
        return whole;
    }
    let (along, radius) = if cos >= core::f64::consts::FRAC_1_SQRT_2 {
        (r / (2.0 * cos), r / (2.0 * cos))
    } else {
        (r * cos, r * sin)
    };
    let step = along / length;
    [x + dx * step, y + dy * step, z + dz * step, radius]
}

/// How a core frame cuts a view in depth: a depth is in slice `floor(ln(depth) · scale + bias)`, the nearest and the
/// farthest slice holding what is before and past them. The numbers are the shader's own.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cut {
    pub scale: f32,
    pub bias: f32,
}

/// The share of its far plane from which a view with no near plane in front of it (an orthographic one) is cut.
const FIRST_SHARE: f64 = 1.0 / 1024.0;

impl Cut {
    /// [`slice_data`]'s logarithmic slices from `near` to `far`; one slice for a view of no depth.
    pub fn of(near: f64, far: f64) -> Cut {
        let near = if near > 0.0 { near } else { far * FIRST_SHARE };
        if !(near > 0.0 && far > near && far.is_finite()) {
            return Cut { scale: 0.0, bias: 0.0 };
        }
        let (scale, bias) = slice_data(near, far);
        Cut { scale: scale as f32, bias: bias as f32 }
    }

    /// The slice of `depth`.
    pub fn slice(&self, depth: f64) -> u8 {
        if !(depth > 0.0) {
            return 0;
        }
        let slice = libm::floor(math::log(depth) * f64::from(self.scale) + f64::from(self.bias));
        // (not a number: the logarithm of an endless depth in a view of one slice)
        if !(slice > 0.0) {
            0
        } else if slice < SLICES as f64 {
            slice as u8
        } else {
            (SLICES - 1) as u8
        }
    }
}

/// The view depths of a slice.
#[derive(Clone, Copy, Debug, Default)]
pub struct Slab {
    pub from: f64,
    pub to: f64,
}

/// What a slab is widened by, a share of its ends: the shader finds a depth's slice in 32 bits, whose logarithm takes
/// one at a border for the next slice's.
const HAIR: f64 = 1e-5;

impl Cut {
    /// Every slice's depths, a hair more at each end.
    pub fn slabs(&self) -> [Slab; SLICES] {
        let (scale, bias) = (f64::from(self.scale), f64::from(self.bias));
        let begins = |slice: usize| libm::exp((slice as f64 - bias) / scale);
        core::array::from_fn(|slice| {
            let one = scale == 0.0;
            Slab {
                from: if one || slice == 0 { f64::NEG_INFINITY } else { begins(slice) * (1.0 - HAIR) },
                to: if one || slice == SLICES - 1 { f64::INFINITY } else { begins(slice + 1) * (1.0 + HAIR) },
            }
        })
    }
}

impl Slab {
    /// A sphere around all of the sphere `(x, y, z, r)` (view space) that is in the slab: about the place in it nearest to
    /// the sphere's middle, straight ahead or behind. (A point of both is at least `gap` from the middle in depth, and
    /// what it is past that it is from the new middle, so the squares leave it `r² − gap²`.)
    pub fn part(&self, [x, y, z, r]: [f64; 4]) -> [f64; 4] {
        let nearest = z.clamp(self.from, self.to);
        let gap = z - nearest;
        [x, y, nearest, libm::sqrt(math::max(r * r - gap * gap, 0.0))]
    }
}

/// The planes through a view's tiles' edges, in view space: across, then up.
///
/// A point drawn at or right of `x / w = t` has `(X − t·W) · p >= 0`, `X` and `W` the projection's rows, and one drawn
/// at or left of it has the opposite; so a tile holds something of a sphere only if the sphere reaches the inner side of
/// both its planes. That says too much for a sphere around a corner and never too little, behind the eye or before it.
pub struct Tiles {
    /// By axis and tile: the plane every point in the tile or past it is inside of, and the one of the points in the
    /// tile or before it. Of length 1.
    edges: [[[[f64; 4]; 2]; TILES]; 2],
}

impl Tiles {
    /// The tiles of `projection`.
    pub fn of(projection: &[f32; 16]) -> Tiles {
        let p = projection.map(f64::from);
        let row = |k: usize| [p[k], p[4 + k], p[8 + k], p[12 + k]];
        let w = row(3);
        let mut edges = [[[[0.0; 4]; 2]; TILES]; 2];
        for (axis, edges) in edges.iter_mut().enumerate() {
            let along = row(axis);
            let plane = |t: f64, sign: f64| {
                let n: [f64; 4] = core::array::from_fn(|k| sign * (along[k] - t * w[k]));
                let length = libm::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
                n.map(|v| v / length)
            };
            for (tile, edges) in edges.iter_mut().enumerate() {
                let at = |edge: usize| edge as f64 * (2.0 / TILES as f64) - 1.0;
                *edges = [plane(at(tile), 1.0), plane(at(tile + 1), -1.0)];
            }
        }
        Tiles { edges }
    }

    /// The tiles of `within` the sphere `(x, y, z, r)` (view space) meets: `[x0, x1, y0, y1]`, inclusive, [`NO_TILES`]
    /// for none.
    pub fn met(&self, [x, y, z, r]: [f64; 4], within: [u8; 4]) -> [u8; 4] {
        let mut out = NO_TILES;
        for (axis, edges) in self.edges.iter().enumerate() {
            let meets = |tile: &u8| {
                // (a comparison with what is not a number: met)
                edges[usize::from(*tile)].iter().all(|n| !(n[0] * x + n[1] * y + n[2] * z + n[3] < -r))
            };
            let mut tiles = within[axis * 2]..=within[axis * 2 + 1];
            let Some(first) = tiles.find(meets) else {
                return NO_TILES;
            };
            out[axis * 2] = first;
            out[axis * 2 + 1] = tiles.rfind(meets).unwrap_or(first);
        }
        out
    }
}

/// The sphere `(x, y, z, r)` of the world in the space of the view `view`.
pub fn seen(view: &[f32; 16], [x, y, z, r]: [f64; 4]) -> [f64; 4] {
    let m = view.map(f64::from);
    let at = |k: usize| x * m[k] + y * m[4 + k] + z * m[8 + k] + m[12 + k];
    [at(0), at(1), at(2), r]
}

/// Whether `rect` holds no tile.
#[inline]
pub fn empty(rect: [u8; 4]) -> bool {
    rect[0] > rect[1] || rect[2] > rect[3]
}

/// One view's clusters: counts the entries of each cluster (view-major from `ranges[0]`), then gives each its
/// `[first, count]` in `refs` from `base`, at most `budget` entries in all, and fills them. `cursor` is scratch of
/// [`CLUSTERS`] entries. Returns the entries written and the entries the budget left out.
pub fn fill_clusters(
    count: usize,
    slices: &[[u32; 2]; SLICES],
    rects: &[[u8; 4]],
    ranges: &mut [[u32; 2]],
    cursor: &mut [u32],
    refs: &mut [u16],
    base: u32,
) -> (u32, u32) {
    if count == 0 {
        ranges.fill([0, 0]);
        return (0, 0);
    }
    let walk = |f: &mut dyn FnMut(Range<usize>, u16)| {
        for (z, &[first, last]) in slices.iter().enumerate() {
            let last = (last as usize).min(count - 1);
            for (j, rect) in rects.iter().enumerate().take(last + 1).skip(first as usize) {
                in_tiles(z, *rect, |run| f(run, j as u16));
            }
        }
    };
    assign(&walk, ranges, cursor, refs, base)
}

/// [`fill_clusters`] of a core frame: each light in the slices and the tiles it was placed in, under its own name, in
/// the order of `placed`. (`base`: the entries before the clusters'.)
pub fn fill_placed(
    placed: &[Placed],
    ranges: &mut [[u32; 2]],
    cursor: &mut [u32],
    refs: &mut [u16],
    base: u32,
) -> (u32, u32) {
    if placed.is_empty() {
        ranges.fill([0, 0]);
        return (0, 0);
    }
    let walk = |f: &mut dyn FnMut(Range<usize>, u16)| {
        for light in placed {
            in_tiles(usize::from(light.slice), light.tiles, |run| f(run, light.name));
        }
    };
    assign(&walk, ranges, cursor, refs, base)
}

/// The clusters of slice `z` whose tiles are in `rect`, a run of them a row of tiles.
fn in_tiles(z: usize, rect: [u8; 4], mut f: impl FnMut(Range<usize>)) {
    if empty(rect) {
        return;
    }
    for y in rect[2] as usize..=rect[3] as usize {
        let row = (z * TILES + y) * TILES;
        f(row + rect[0] as usize..row + rect[1] as usize + 1);
    }
}

/// The body of [`fill_clusters`] and [`fill_placed`]: `walk` calls its argument with each entry's name and the run of
/// clusters it is in, the same each time and a cluster's in the order they are to be listed.
fn assign(
    walk: &dyn Fn(&mut dyn FnMut(Range<usize>, u16)),
    ranges: &mut [[u32; 2]],
    cursor: &mut [u32],
    refs: &mut [u16],
    base: u32,
) -> (u32, u32) {
    ranges.fill([0, 0]);
    walk(&mut |run, _| {
        for range in &mut ranges[run] {
            range[1] += 1;
        }
    });
    let budget = refs.len() as u32;
    let (mut at, mut dropped) = (base, 0u32);
    for r in ranges.iter_mut() {
        let wanted = r[1];
        let fits = wanted.min(budget.saturating_sub(at));
        *r = [at, fits];
        at += fits;
        dropped += wanted - fits;
    }
    cursor[..CLUSTERS].fill(0);
    walk(&mut |run, name| {
        for (&[first, count], written) in ranges[run.clone()].iter().zip(&mut cursor[run]) {
            if *written < count {
                refs[(first + *written) as usize] = name;
                *written += 1;
            }
        }
    });
    (at - base, dropped)
}
