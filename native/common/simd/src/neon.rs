//! The NEON backend (`aarch64`): `float32x4_t` and the Advanced SIMD intrinsics of `core::arch::aarch64` (NEON is part
//! of the `aarch64` baseline, so no runtime detection). The contract of every operation is the doc comment on it, the
//! same text as in `scalar.rs`, which is the reference this file is tested against (`tests/equality.rs` and
//! `tests/known.rs` on an aarch64 host; task C14).
//!
//! # Where NEON's own behaviour is not the scalar one, and what this file does instead
//!
//! - **No fused multiply-add.** NEON has `vfmaq_f32`/`vmlaq_f32`; neither is used. `mul` then `add` round twice, as
//!   in every backend (and LLVM does not contract separate `fmul`/`fadd` intrinsics without fast-math).
//! - **`min`, `max`, `hmin`, `hmax`: `FMINNM`/`FMAXNM`, not `FMIN`/`FMAX`.** `vminq_f32` (`FMIN`) returns a NaN when
//!   either input is a NaN; `f32::min` (the scalar reference) returns the other input. `vminnmq_f32` (`FMINNM`, IEEE
//!   754-2008 `minNum`) returns the number for a quiet NaN, as `f32::min` does, and it is what LLVM lowers `f32::min` to
//!   on aarch64. The contract still excludes NaN inputs (SSE's `minps` differs from both); this only makes NEON agree
//!   with scalar outside it too, for quiet NaNs. The same holds for opposite-sign zero pairs (`FMINNM` returns `-0.0`,
//!   `FMAXNM` `+0.0`), which the contract also excludes.
//! - **`abs` and `neg` are bit operations, not `FABS`/`FNEG`.** With `FPCR.AH = 1` (Armv8.7's alternate floating-point
//!   behaviour) `FABS` and `FNEG` leave a NaN's sign bit alone; the contract says they clear or flip bit 31 of every
//!   lane, NaN or not. `vbicq_u32`/`veorq_u32` on the bits do that whatever `FPCR` holds.
//! - **`bitmask` has no single instruction.** NEON has no `movemask`: each lane's bit 31 is shifted down to bit 0
//!   (`vshrq_n_u32::<31>`), shifted up to its lane index (`vshlq_u32` by the constant `[0, 1, 2, 3]`, so never a
//!   variable count that could be negative or 32) and summed across (`vaddvq_u32`).
//! - **`any`** is `vmaxvq_u32(mask) != 0`: true when any bit of any lane is set, exactly the scalar test (which also
//!   reads any non-zero lane as set), so it agrees even for masks that are not canonical.
//! - **`select`** is `vbslq_f32`, a bitwise select: like SSE and wasm it agrees with scalar only for canonical masks,
//!   which the contract requires.
//! - **Denormals and rounding.** On aarch64 the Advanced SIMD unit honours `FPCR` like the scalar unit (unlike 32-bit
//!   ARM NEON, which always flushes denormals to zero), and `FPCR` defaults to round-to-nearest-even with flush-to-zero
//!   off on Linux, Android, Windows and macOS. The scalar reference runs under the same `FPCR`, so both agree whatever
//!   it holds; the contract's numbers assume the default.
//! - **`from_f64_pair`** is `FCVTN` (`vcvt_f32_f64`), which rounds by `FPCR` (to nearest, ties to even by default), as
//!   Rust's `as` does on aarch64; lanes 2 and 3 are `vdup_n_f32(0.0)`, all bits zero.
//! - **`div`** is `FDIV` (`vdivq_f32`), correctly rounded; aarch64 has it, so there is no reciprocal estimate.
//!
//! `F4` has no float-to-int conversion and no shift by a variable count, the operations where wasm's `simd128` and
//! NEON differ most (saturation, out-of-range counts), so nothing here has to reconcile them.
// `add`, `mul`, `sub`, `div`, `and` and `or` mirror the intrinsics (no operator traits: nothing here is generic over them).
#![allow(clippy::missing_safety_doc, clippy::should_implement_trait)]

use core::arch::aarch64::*;

/// Four `f32` lanes in a NEON register, lane 0 first.
#[derive(Clone, Copy)]
pub struct F4(pub float32x4_t);

/// Names this backend in logs and benches.
pub const BACKEND: &str = "aarch64-neon";

/// The sign bit of every lane.
const SIGN: u32 = 0x8000_0000;

#[inline(always)]
fn bits(v: float32x4_t) -> uint32x4_t {
    unsafe { vreinterpretq_u32_f32(v) }
}

#[inline(always)]
fn float(v: uint32x4_t) -> float32x4_t {
    unsafe { vreinterpretq_f32_u32(v) }
}

impl F4 {
    /// All four lanes `x`.
    #[inline(always)]
    pub fn splat(x: f32) -> F4 {
        unsafe { F4(vdupq_n_f32(x)) }
    }
    /// Lane 0 is `a`, lane 1 `b`, lane 2 `c`, lane 3 `d`.
    #[inline(always)]
    pub fn new(a: f32, b: f32, c: f32, d: f32) -> F4 {
        let lanes = [a, b, c, d];
        unsafe { F4(vld1q_f32(lanes.as_ptr())) }
    }
    /// Loads four consecutive `f32` from `p` (no alignment needed).
    #[inline(always)]
    pub unsafe fn load(p: *const f32) -> F4 {
        F4(vld1q_f32(p))
    }
    /// Stores the four lanes to four consecutive `f32` at `p` (no alignment needed).
    #[inline(always)]
    pub unsafe fn store(self, p: *mut f32) {
        vst1q_f32(p, self.0)
    }
    /// Lane-wise `self + o`.
    #[inline(always)]
    pub fn add(self, o: F4) -> F4 {
        unsafe { F4(vaddq_f32(self.0, o.0)) }
    }
    /// Lane-wise `self * o`.
    #[inline(always)]
    pub fn mul(self, o: F4) -> F4 {
        unsafe { F4(vmulq_f32(self.0, o.0)) }
    }
    /// Lane-wise minimum. Inputs must not be NaN and a lane must not pair `+0.0` with `-0.0` (see `scalar.rs`).
    // FMINNM, not FMIN: see the module docs.
    #[inline(always)]
    pub fn min(self, o: F4) -> F4 {
        unsafe { F4(vminnmq_f32(self.0, o.0)) }
    }
    /// Lane-wise maximum. Inputs must not be NaN and a lane must not pair `+0.0` with `-0.0` (see `scalar.rs`).
    // FMAXNM, not FMAX: see the module docs.
    #[inline(always)]
    pub fn max(self, o: F4) -> F4 {
        unsafe { F4(vmaxnmq_f32(self.0, o.0)) }
    }
    /// All-ones lanes where self >= o (false for a lane with a NaN; `+0.0 >= -0.0` is true).
    #[inline(always)]
    pub fn ge(self, o: F4) -> F4 {
        unsafe { F4(float(vcgeq_f32(self.0, o.0))) }
    }
    /// Bitwise AND of the 128 bits.
    #[inline(always)]
    pub fn and(self, o: F4) -> F4 {
        unsafe { F4(float(vandq_u32(bits(self.0), bits(o.0)))) }
    }
    /// mask ? a : b, per lane (`mask` canonical: all-ones takes `a`, all-zero takes `b`; the chosen lane's bits are
    /// copied, NaN or not).
    #[inline(always)]
    pub fn select(mask: F4, a: F4, b: F4) -> F4 {
        unsafe { F4(vbslq_f32(bits(mask.0), a.0, b.0)) }
    }
    /// True when any lane of a canonical mask is set.
    #[inline(always)]
    pub fn any(self) -> bool {
        unsafe { vmaxvq_u32(bits(self.0)) != 0 }
    }
    /// The smallest of the four lanes. No NaN lane; not both zero signs (see `scalar.rs`).
    // FMINNMV: the across-lanes FMINNM (see the module docs); without NaN and mixed zeros the order of the reduction
    // cannot change the answer.
    #[inline(always)]
    pub fn hmin(self) -> f32 {
        unsafe { vminnmvq_f32(self.0) }
    }
    /// The four lanes, lane 0 first.
    #[inline(always)]
    pub fn to_array(self) -> [f32; 4] {
        let mut o = [0f32; 4];
        unsafe { vst1q_f32(o.as_mut_ptr(), self.0) };
        o
    }

    /// Lane-wise `self - o`, correctly rounded; `x - x` is `+0.0` for finite `x`; `inf - inf` is NaN.
    #[inline(always)]
    pub fn sub(self, o: F4) -> F4 {
        unsafe { F4(vsubq_f32(self.0, o.0)) }
    }
    /// Lane-wise `self / o`, correctly rounded (not a reciprocal estimate): `x / 0.0` is a signed infinity for non-zero
    /// finite `x` (sign = sign of `x` times sign of the zero), `0.0 / 0.0` and `inf / inf` are NaN, no trap.
    #[inline(always)]
    pub fn div(self, o: F4) -> F4 {
        unsafe { F4(vdivq_f32(self.0, o.0)) }
    }
    /// Lane-wise absolute value by clearing bit 31 of each lane: exact for every input, `-0.0` becomes `+0.0`,
    /// `-inf` becomes `+inf`, a NaN keeps its payload and loses its sign.
    // A bit clear, not FABS: see the module docs.
    #[inline(always)]
    pub fn abs(self) -> F4 {
        unsafe { F4(float(vbicq_u32(bits(self.0), vdupq_n_u32(SIGN)))) }
    }
    /// Lane-wise negation by flipping bit 31 of each lane: exact for every input, `0.0` becomes `-0.0` and back, and
    /// a NaN keeps its payload and has its sign flipped.
    // A bit flip, not FNEG: see the module docs.
    #[inline(always)]
    pub fn neg(self) -> F4 {
        unsafe { F4(float(veorq_u32(bits(self.0), vdupq_n_u32(SIGN)))) }
    }
    /// All-ones lanes where `self < o`, all-zero elsewhere (so false for a lane with a NaN, and for `-0.0 < +0.0`).
    /// The ordered, quiet comparison: a NaN raises no exception.
    #[inline(always)]
    pub fn lt(self, o: F4) -> F4 {
        unsafe { F4(float(vcltq_f32(self.0, o.0))) }
    }
    /// All-ones lanes where `self <= o`, all-zero elsewhere (false for a lane with a NaN; `-0.0 <= +0.0` is true).
    #[inline(always)]
    pub fn le(self, o: F4) -> F4 {
        unsafe { F4(float(vcleq_f32(self.0, o.0))) }
    }
    /// Bitwise OR of the 128 bits (any bit patterns, NaN included).
    #[inline(always)]
    pub fn or(self, o: F4) -> F4 {
        unsafe { F4(float(vorrq_u32(bits(self.0), bits(o.0)))) }
    }
    /// Bitwise `!self & o` of the 128 bits (the *first* operand is the one inverted, as SSE's `andnot`; any bit
    /// patterns). With a canonical mask, `mask.andnot(x)` keeps `x` where the mask is false.
    // NEON's BIC is `a & !b`, the inverted operand second.
    #[inline(always)]
    pub fn andnot(self, o: F4) -> F4 {
        unsafe { F4(float(vbicq_u32(bits(o.0), bits(self.0)))) }
    }
    /// Bit `i` (0 to 3) of the result is bit 31 of lane `i`; bits 4 and up are 0. Defined for every bit pattern (it
    /// reads sign bits, so `-0.0`, `-1.0` and a negative NaN set their bit, and a canonical mask gives its lanes).
    // No movemask in NEON: see the module docs.
    #[inline(always)]
    pub fn bitmask(self) -> u32 {
        const PLACES: [i32; 4] = [0, 1, 2, 3];
        unsafe {
            let signs = vshrq_n_u32::<31>(bits(self.0));
            let placed = vshlq_u32(signs, vld1q_s32(PLACES.as_ptr()));
            vaddvq_u32(placed)
        }
    }
    /// True when all four lanes of a canonical mask are set: `self.bitmask() == 0b1111`.
    #[inline(always)]
    pub fn all(self) -> bool {
        self.bitmask() == 0b1111
    }
    /// The largest of the four lanes, the mirror of `hmin`. No NaN lane; not both zero signs (see the module docs).
    // FMAXNMV, as `hmin`.
    #[inline(always)]
    pub fn hmax(self) -> f32 {
        unsafe { vmaxnmvq_f32(self.0) }
    }
    /// Interleaves the low halves: `[self[0], o[0], self[1], o[1]]`. A bit copy: NaN and zero signs are kept.
    /// (SSE `unpacklo_ps`, wasm `i32x4_shuffle::<0, 4, 1, 5>`.)
    #[inline(always)]
    pub fn unpack_lo(self, o: F4) -> F4 {
        unsafe { F4(vzip1q_f32(self.0, o.0)) }
    }
    /// Interleaves the high halves: `[self[2], o[2], self[3], o[3]]`. A bit copy.
    /// (SSE `unpackhi_ps`, wasm `i32x4_shuffle::<2, 6, 3, 7>`.)
    #[inline(always)]
    pub fn unpack_hi(self, o: F4) -> F4 {
        unsafe { F4(vzip2q_f32(self.0, o.0)) }
    }
    /// The two low lanes of each: `[self[0], self[1], o[0], o[1]]`. A bit copy.
    /// (SSE `movelh_ps`, wasm `i32x4_shuffle::<0, 1, 4, 5>`.)
    #[inline(always)]
    pub fn movelh(self, o: F4) -> F4 {
        unsafe { F4(vcombine_f32(vget_low_f32(self.0), vget_low_f32(o.0))) }
    }
    /// The two high lanes, `o`'s first: `[o[2], o[3], self[2], self[3]]`. A bit copy.
    /// (SSE `movehl_ps(self, o)`, wasm `i32x4_shuffle::<6, 7, 2, 3>`.)
    ///
    /// With `unpack_lo`, `unpack_hi` and `movelh`, a 4x4 transpose of rows `r0..r3`:
    /// `t0 = r0.unpack_lo(r1)`, `t1 = r2.unpack_lo(r3)`, `t2 = r0.unpack_hi(r1)`, `t3 = r2.unpack_hi(r3)`, then
    /// column 0 is `t0.movelh(t1)`, column 1 is `t1.movehl(t0)`, column 2 is `t2.movelh(t3)`, column 3 is
    /// `t3.movehl(t2)`.
    #[inline(always)]
    pub fn movehl(self, o: F4) -> F4 {
        unsafe { F4(vcombine_f32(vget_high_f32(o.0), vget_high_f32(self.0))) }
    }
    /// Broadcasts lane `I` to all four lanes (`I` is 0 to 3; anything else is a compile error). A bit copy. The
    /// building block of a column-major 4x4 product: column `j` of `A * B` is
    /// `a0.mul(b_j.dup::<0>()).add(a1.mul(b_j.dup::<1>())).add(a2.mul(b_j.dup::<2>())).add(a3.mul(b_j.dup::<3>()))`
    /// with `a0..a3` the columns of `A` (summed in that order, so every backend rounds alike).
    /// (SSE `shuffle_ps` with immediate `I * 0x55`, wasm `i32x4_shuffle::<I, I, I, I>`.)
    #[inline(always)]
    pub fn dup<const I: usize>(self) -> F4 {
        const { assert!(I < 4) };
        unsafe {
            F4(match I {
                0 => vdupq_laneq_f32::<0>(self.0),
                1 => vdupq_laneq_f32::<1>(self.0),
                2 => vdupq_laneq_f32::<2>(self.0),
                _ => vdupq_laneq_f32::<3>(self.0),
            })
        }
    }
    /// Converts two `f64` to `f32` for a moved row: `[lo as f32, hi as f32, 0.0, 0.0]`, each conversion correctly
    /// rounded to nearest, ties to even (Rust's `as`), overflow to a signed infinity, an `f64` NaN to an `f32` NaN
    /// (payload unspecified), and **lanes 2 and 3 are `+0.0` (all bits zero)**. Two of these joined with `movelh`
    /// make a row of four converted values: `from_f64_pair(a, b).movelh(from_f64_pair(c, d))`.
    /// (SSE `_mm_cvtpd_ps(_mm_set_pd(hi, lo))`, wasm `f32x4_demote_f64x2_zero(f64x2(lo, hi))`, NEON `vcvt_f32_f64`.)
    #[inline(always)]
    pub fn from_f64_pair(lo: f64, hi: f64) -> F4 {
        let pair = [lo, hi];
        unsafe {
            let narrowed = vcvt_f32_f64(vld1q_f64(pair.as_ptr()));
            F4(vcombine_f32(narrowed, vdup_n_f32(0.0)))
        }
    }
}
