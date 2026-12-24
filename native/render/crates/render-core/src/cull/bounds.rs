//! World bounds (`api-and-models.md` section 3.3's `bounds` loop): a mesh's local box through a drawable's `world`,
//! as `visibility/bounds.ts`'s `transformAabb` computes it, written into the row's `world_bounds`.
//!
//! **The arithmetic** is `transformAabb`'s (Arvo): with the local box's centre `c` and half-size `e`, and the
//! matrix's columns `m0, m1, m2` and translation `t`, the world centre is `m0·cx + m1·cy + m2·cz + t` and the world
//! half-size is `|m0|·ex + |m1|·ey + |m2|·ez`, each summed in that order; the box is centre minus and plus
//! half-size. A matrix column is one vector (its lanes are the world's `x`, `y`, `z`), so a row is four loads, the
//! arithmetic on whole columns, and two stores.
//!
//! **Rounded outwards.** TypeScript computes the same sums in doubles and rounds the result to 32 bits; here every
//! step is 32-bit. So each face is moved out by [`INFLATE`] times `S`, where
//! `S = |m0|·(|cx| + ex) + |m1|·(|cy| + ey) + |m2|·(|cz| + ez) + |t|` is the size of the terms that were summed
//! (not of the result: terms that cancel still lose their own digits). That is more than both roundings can come
//! to, so the box written here always contains TypeScript's, with room to spare: the frustum loop's 32-bit plane
//! test counts on that room (the module's equality rule).
//!
//! **One answer in every backend:** products, sums, differences, `abs` and a bit mask; no `min` or `max`.

use myco_simd::F4;

/// The share of the summed terms' size each face moves out by: 2⁻²⁰, sixteen units of 32-bit rounding. The
/// roundings here come to at most seven of them (five in the centre's sums or four in the half-size's, one adding
/// the pad to the half-size, one in the last sum), TypeScript's own to one, and the frustum loop needs three more.
/// The other five are margin.
pub const INFLATE: f32 = 1.0 / 1_048_576.0;

/// Lanes `x`, `y`, `z` kept, the pad lane cleared.
static XYZ: [u32; 4] = [u32::MAX, u32::MAX, u32::MAX, 0];

/// Writes the world box of `local` (min `x, y, z`, then max) through the column-major matrix at `world`: the
/// minimum in lanes 0 to 2 of `out`, the maximum in lanes 4 to 6, and `+0.0` in the two pad lanes.
///
/// # Safety
/// `world` is valid for reads of 16 `f32` and `out` for writes of 8.
#[inline(always)]
pub unsafe fn world_box(local: &[f32; 6], world: *const f32, out: *mut f32) {
    let (cx, cy, cz) = (
        (local[0] + local[3]) * 0.5,
        (local[1] + local[4]) * 0.5,
        (local[2] + local[5]) * 0.5,
    );
    let (ex, ey, ez) = (
        (local[3] - local[0]) * 0.5,
        (local[4] - local[1]) * 0.5,
        (local[5] - local[2]) * 0.5,
    );
    // SAFETY: the caller's.
    let (m0, m1, m2, t) = unsafe {
        (
            F4::load(world),
            F4::load(world.add(4)),
            F4::load(world.add(8)),
            F4::load(world.add(12)),
        )
    };
    let (a0, a1, a2) = (m0.abs(), m1.abs(), m2.abs());
    let centre = m0
        .mul(F4::splat(cx))
        .add(m1.mul(F4::splat(cy)))
        .add(m2.mul(F4::splat(cz)))
        .add(t);
    let half = a0
        .mul(F4::splat(ex))
        .add(a1.mul(F4::splat(ey)))
        .add(a2.mul(F4::splat(ez)));
    // `abs` of the half-size too: a box written inside out still gets a pad that is not negative
    let size = a0
        .mul(F4::splat(cx.abs() + ex.abs()))
        .add(a1.mul(F4::splat(cy.abs() + ey.abs())))
        .add(a2.mul(F4::splat(cz.abs() + ez.abs())))
        .add(t.abs());
    let pad = size.mul(F4::splat(INFLATE));
    // SAFETY: `XYZ` is four lanes, and `out` is the caller's.
    unsafe {
        let xyz = F4::load(XYZ.as_ptr().cast());
        let reach = half.add(pad);
        centre.sub(reach).and(xyz).store(out);
        centre.add(reach).and(xyz).store(out.add(4));
    }
}
