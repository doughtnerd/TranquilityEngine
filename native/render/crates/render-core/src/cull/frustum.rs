//! The frustum cull's loop (`api-and-models.md` section 3.3's `cull` loop): every row's `world_bounds` against the
//! planes of every view, four rows a step, straight from the column and into `vis_mask`.
//!
//! **The test** is the one `visibility/casterCulling.ts` makes for a box and a list of planes (`ScriptCasterCore`):
//! for each plane, the box's corner furthest along the plane's normal (its maximum on an axis where the normal's
//! component is at least 0, its minimum elsewhere) gives `s = a·x + b·y + c·z + d`, summed in that order, and the box
//! is outside when `s` is below minus the slack. A row is in a view when no plane puts it outside. The slack here is
//! [`SLACK`] plus the share of [`REL`] the module's equality rule explains; it only ever keeps more.
//!
//! **Four rows a step.** `world_bounds` holds a row's minimum and maximum as two vectors of `x, y, z, pad`
//! (`proof-layouts.md` section 2.1). A step loads the eight vectors of four rows and transposes them in registers
//! into six vectors of four rows' `x`, `y` and `z`, so a plane costs three products, three sums and a comparison
//! for four rows, and the transposed rows serve every view. Nothing is copied to a side structure.
//!
//! **One answer in every backend.** The loop uses products, sums, differences, comparisons and bit operations: no
//! `min`, no `max` (which differ between backends for zeros of opposite sign and for a NaN). A comparison with a NaN
//! is false in every backend, so a row with a NaN in its bounds, or a plane with one, is outside, as it is in
//! TypeScript. The masks travel as bits through `and`, `or`, `load` and `store`, which copy bits in every backend.

use core::fmt;

use myco_simd::F4;

/// How far outside a plane a box still counts, in world units: `casterCulling.ts`'s slack. The nearest `f32` to a
/// thousandth is just above it (by 4.7e-11), which the module's equality rule uses.
pub const SLACK: f32 = 1e-3;

/// The share of a box's and a plane's size added to the slack (2⁻²¹): twice what the rounding of the three products
/// and three sums of `s` can come to, so a box TypeScript keeps is never lost to the 32-bit arithmetic.
pub const REL: f32 = 1.0 / 2_097_152.0;

/// The planes a view row holds (`View.planes`).
const PLANES: usize = 6;

/// One plane, each number in all four lanes, and which corner of the box it tests.
#[derive(Clone, Copy)]
struct Plane {
    a: F4,
    b: F4,
    c: F4,
    d: F4,
    /// Where the furthest corner's `x`, `y` and `z` are among the six transposed vectors (see [`corners`]).
    x: u8,
    y: u8,
    z: u8,
}

/// One view's planes as the loop reads them, made once a frame from the view's row.
#[derive(Clone, Copy)]
pub struct ViewPlanes {
    planes: [Plane; PLANES],
    /// Minus the slack that does not depend on the box: `-(SLACK + REL·D)`, `D` the largest `|d|` of the planes.
    floor: F4,
    /// `REL·N`, `N` the largest `|a| + |b| + |c|` of the planes: what a box's size adds to the slack.
    grow: F4,
    /// The view's bit of `vis_mask`, as bits in every lane.
    bit: F4,
}

impl fmt::Debug for ViewPlanes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ViewPlanes")
    }
}

impl ViewPlanes {
    /// No planes: nothing is outside. What the scratch holds before a view is written.
    pub fn empty() -> Self {
        Self::new(&[0.0; 4 * PLANES], 0)
    }

    /// The planes of view row `view` (six planes of `a, b, c, d`, inside where `a·x + b·y + c·z + d` is at least 0),
    /// whose bit of `vis_mask` is bit `view`.
    pub fn new(planes: &[f32; 4 * PLANES], view: u32) -> Self {
        let zero = F4::splat(0.0);
        let mut out = [Plane {
            a: zero,
            b: zero,
            c: zero,
            d: zero,
            x: 0,
            y: 1,
            z: 2,
        }; PLANES];
        let (mut normal, mut offset) = (0.0f32, 0.0f32);
        for (plane, p) in out.iter_mut().zip(planes.as_chunks::<4>().0) {
            let (a, b, c, d) = (p[0], p[1], p[2], p[3]);
            *plane = Plane {
                a: F4::splat(a),
                b: F4::splat(b),
                c: F4::splat(c),
                d: F4::splat(d),
                // the maximum where the component is at least 0 (so for -0.0 too), the minimum elsewhere (so for a
                // NaN too): `casterCulling.ts`'s choice
                x: if a >= 0.0 { 3 } else { 0 },
                y: if b >= 0.0 { 4 } else { 1 },
                z: if c >= 0.0 { 5 } else { 2 },
            };
            // a NaN is never the larger: its plane puts every box outside whatever the slack
            let sum = a.abs() + b.abs() + c.abs();
            if sum > normal {
                normal = sum;
            }
            if d.abs() > offset {
                offset = d.abs();
            }
        }
        ViewPlanes {
            planes: out,
            floor: F4::splat(-(SLACK + REL * offset)),
            grow: F4::splat(REL * normal),
            bit: F4::splat(f32::from_bits(1 << (view & 31))),
        }
    }
}

/// Four rows' `world_bounds`, transposed: the rows' minimum `x`, `y`, `z`, then their maximum `x`, `y`, `z`, one
/// row a lane. Eight entries, so an index of three bits is always inside.
///
/// # Safety
/// `boxes` is valid for reads of four rows of `world_bounds` (32 `f32`).
#[inline(always)]
unsafe fn corners(boxes: *const f32) -> [F4; 8] {
    // SAFETY: the caller's.
    let (min0, max0, min1, max1, min2, max2, min3, max3) = unsafe {
        (
            F4::load(boxes),
            F4::load(boxes.add(4)),
            F4::load(boxes.add(8)),
            F4::load(boxes.add(12)),
            F4::load(boxes.add(16)),
            F4::load(boxes.add(20)),
            F4::load(boxes.add(24)),
            F4::load(boxes.add(28)),
        )
    };
    // `myco-simd`'s transpose, without the fourth column (the pad)
    let (t0, t1) = (min0.unpack_lo(min1), min2.unpack_lo(min3));
    let (t2, t3) = (min0.unpack_hi(min1), min2.unpack_hi(min3));
    let (min_x, min_y, min_z) = (t0.movelh(t1), t1.movehl(t0), t2.movelh(t3));
    let (t0, t1) = (max0.unpack_lo(max1), max2.unpack_lo(max3));
    let (t2, t3) = (max0.unpack_hi(max1), max2.unpack_hi(max3));
    let (max_x, max_y, max_z) = (t0.movelh(t1), t1.movehl(t0), t2.movelh(t3));
    [min_x, min_y, min_z, max_x, max_y, max_z, min_x, min_x]
}

/// The views' bits for four rows: lane `i` holds, as bits, bit `v` for each view `v` that row `i`'s box is in.
///
/// # Safety
/// `boxes` is valid for reads of four rows of `world_bounds` (32 `f32`).
#[inline(always)]
unsafe fn step(boxes: *const f32, views: &[ViewPlanes]) -> F4 {
    // SAFETY: the caller's.
    let at = unsafe { corners(boxes) };
    // An upper bound of every coordinate's size, for the slack's relative part. Sums of absolute values: no `max`.
    let size = at[0]
        .abs()
        .add(at[1].abs())
        .add(at[2].abs())
        .add(at[3].abs())
        .add(at[4].abs())
        .add(at[5].abs());
    let zero = F4::splat(0.0);
    let mut seen = zero;
    for view in views {
        // minus the slack: `-(SLACK + REL·(N·size + D))`
        let floor = view.floor.sub(view.grow.mul(size));
        // all ones
        let mut inside = zero.ge(zero);
        for plane in &view.planes {
            let x = at[(plane.x & 7) as usize];
            let y = at[(plane.y & 7) as usize];
            let z = at[(plane.z & 7) as usize];
            let s = plane
                .a
                .mul(x)
                .add(plane.b.mul(y))
                .add(plane.c.mul(z))
                .add(plane.d);
            inside = inside.and(s.ge(floor));
        }
        seen = seen.or(inside.and(view.bit));
    }
    seen
}

/// All ones for a row whose `flags` say it holds a drawable, else 0.
#[inline(always)]
fn alive(flags: u16, live: u16) -> u32 {
    if flags & live != 0 {
        u32::MAX
    } else {
        0
    }
}

/// Culls rows `0..rows` against `views`: `vis[row]` gets bit `v` for each view `v` of `views` whose planes the row's
/// box is not outside of, and 0 for a row whose `flags` lack `live`. Returns how many rows are live.
///
/// Every slice holds at least `rows` rows (fewer rows are culled where one is shorter).
pub fn run(
    views: &[ViewPlanes],
    boxes: &[[f32; 8]],
    flags: &[u16],
    live: u16,
    vis: &mut [u32],
    rows: usize,
) -> u32 {
    let rows = rows.min(boxes.len()).min(flags.len()).min(vis.len());
    let mut count = 0u32;
    let mut row = 0;
    while row + 4 <= rows {
        let mask = [
            alive(flags[row], live),
            alive(flags[row + 1], live),
            alive(flags[row + 2], live),
            alive(flags[row + 3], live),
        ];
        if mask == [0; 4] {
            // four rows that hold nothing: no arithmetic
            vis[row..row + 4].fill(0);
        } else {
            count += (mask[0] & 1) + (mask[1] & 1) + (mask[2] & 1) + (mask[3] & 1);
            // SAFETY: rows `row..row + 4` are inside `boxes` and `vis`; a row of `world_bounds` is 8 `f32`, and
            // `vis`'s four `u32` are written as the four lanes' bits.
            unsafe {
                let seen = step(boxes.as_ptr().add(row).cast(), views);
                seen.and(F4::load(mask.as_ptr().cast()))
                    .store(vis.as_mut_ptr().add(row).cast());
            }
        }
        row += 4;
    }
    if row < rows {
        // the last one to three rows, beside boxes of zeros: the same step, and only their lanes are kept
        let mut tail = [[0.0f32; 8]; 4];
        let mut mask = [0u32; 4];
        for (lane, at) in (row..rows).enumerate() {
            tail[lane] = boxes[at];
            mask[lane] = alive(flags[at], live);
        }
        let mut seen = [0u32; 4];
        // SAFETY: `tail` is four rows, and `seen` four lanes.
        unsafe {
            step(tail.as_ptr().cast(), views)
                .and(F4::load(mask.as_ptr().cast()))
                .store(seen.as_mut_ptr().cast());
        }
        for (lane, at) in (row..rows).enumerate() {
            vis[at] = seen[lane];
            count += mask[lane] & 1;
        }
    }
    count
}
