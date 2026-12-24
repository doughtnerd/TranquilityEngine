//! The scalar backend: four `f32` in an array, one lane at a time. Compiled on every target, because it is the
//! reference every other backend is tested against (`tests/equality.rs`, `wasm-check/`), and it is `myco_simd::F4`
//! where no SIMD backend exists or the `scalar` feature is on.
//!
//! # The contract every backend keeps
//!
//! The doc comment on each operation is the contract; the same text sits on the same operation in `wasm.rs` and
//! `sse.rs`. Common to all of them:
//!
//! - **No fused multiply-add anywhere.** `a.mul(b).add(c)` rounds twice, in every backend.
//! - **Identical bits.** For inputs the contract allows, every backend returns the same 32 bits per lane. Where the
//!   result is a NaN, only "is a NaN" is promised (the payload and sign of a NaN made by an operation differ between
//!   hardware); a NaN that is only copied or masked (`and`, `or`, `andnot`, `select`, `abs`, `neg`, `splat`, `load`,
//!   `store`, the shuffles) keeps its bits.
//! - **Masks.** A comparison returns a *mask*: per lane `0xFFFF_FFFF` (true) or `0` (false), held in the `f32` lane's
//!   bits (all-ones is a NaN, so never use a mask as a number). `and`, `or`, `andnot`, `select`, `any`, `all` and
//!   `bitmask` expect canonical masks (every lane all-ones or all-zero); with another bit pattern the backends differ.
//! - **Rounding** is the default IEEE mode (to nearest, ties to even), including denormals (no flush to zero).
//! - **`min`, `max`, `hmin`, `hmax` exclude NaN inputs** (the contract SSE's `minps` already imposes; debug builds may
//!   assert it) and, because `minps`, `f32x4_min` and `f32::min` disagree on which zero to return, **also exclude a
//!   pair of zeros of opposite sign** (`+0.0` with `-0.0`): there the sign of the zero returned is unspecified.
// `add`, `mul`, `sub`, `div`, `and` and `or` mirror the intrinsics (no operator traits: nothing here is generic over them).
#![allow(
    clippy::missing_safety_doc,
    clippy::should_implement_trait,
    clippy::needless_range_loop
)]
// The stubs of P2b's leaves take arguments they don't read yet; the leaf that fills one removes it from here.
#![allow(unused_variables)]

/// Four `f32` lanes, lane 0 first.
#[derive(Clone, Copy)]
pub struct F4(pub [f32; 4]);

/// Names this backend in logs and benches.
pub const BACKEND: &str = "scalar-array";

#[inline(always)]
fn m(b: bool) -> f32 {
    f32::from_bits(if b { u32::MAX } else { 0 })
}

impl F4 {
    /// All four lanes `x`.
    #[inline(always)]
    pub fn splat(x: f32) -> F4 {
        F4([x; 4])
    }
    /// Lane 0 is `a`, lane 1 `b`, lane 2 `c`, lane 3 `d`.
    #[inline(always)]
    pub fn new(a: f32, b: f32, c: f32, d: f32) -> F4 {
        F4([a, b, c, d])
    }
    /// Loads four consecutive `f32` from `p` (no alignment needed).
    #[inline(always)]
    pub unsafe fn load(p: *const f32) -> F4 {
        F4([*p, *p.add(1), *p.add(2), *p.add(3)])
    }
    /// Stores the four lanes to four consecutive `f32` at `p` (no alignment needed).
    #[inline(always)]
    pub unsafe fn store(self, p: *mut f32) {
        for i in 0..4 {
            *p.add(i) = self.0[i];
        }
    }
    /// Lane-wise `self + o`.
    #[inline(always)]
    pub fn add(self, o: F4) -> F4 {
        F4([
            self.0[0] + o.0[0],
            self.0[1] + o.0[1],
            self.0[2] + o.0[2],
            self.0[3] + o.0[3],
        ])
    }
    /// Lane-wise `self * o`.
    #[inline(always)]
    pub fn mul(self, o: F4) -> F4 {
        F4([
            self.0[0] * o.0[0],
            self.0[1] * o.0[1],
            self.0[2] * o.0[2],
            self.0[3] * o.0[3],
        ])
    }
    /// Lane-wise minimum. Inputs must not be NaN and a lane must not pair `+0.0` with `-0.0` (see the module docs).
    #[inline(always)]
    pub fn min(self, o: F4) -> F4 {
        F4([
            self.0[0].min(o.0[0]),
            self.0[1].min(o.0[1]),
            self.0[2].min(o.0[2]),
            self.0[3].min(o.0[3]),
        ])
    }
    /// Lane-wise maximum. Inputs must not be NaN and a lane must not pair `+0.0` with `-0.0` (see the module docs).
    #[inline(always)]
    pub fn max(self, o: F4) -> F4 {
        F4([
            self.0[0].max(o.0[0]),
            self.0[1].max(o.0[1]),
            self.0[2].max(o.0[2]),
            self.0[3].max(o.0[3]),
        ])
    }
    /// All-ones lanes where self >= o (false for a lane with a NaN; `+0.0 >= -0.0` is true).
    #[inline(always)]
    pub fn ge(self, o: F4) -> F4 {
        F4([
            m(self.0[0] >= o.0[0]),
            m(self.0[1] >= o.0[1]),
            m(self.0[2] >= o.0[2]),
            m(self.0[3] >= o.0[3]),
        ])
    }
    /// Bitwise AND of the 128 bits.
    #[inline(always)]
    pub fn and(self, o: F4) -> F4 {
        let mut r = [0f32; 4];
        for i in 0..4 {
            r[i] = f32::from_bits(self.0[i].to_bits() & o.0[i].to_bits());
        }
        F4(r)
    }
    /// mask ? a : b, per lane (`mask` canonical: all-ones takes `a`, all-zero takes `b`; the chosen lane's bits are
    /// copied, NaN or not).
    #[inline(always)]
    pub fn select(mask: F4, a: F4, b: F4) -> F4 {
        let mut r = [0f32; 4];
        for i in 0..4 {
            r[i] = if mask.0[i].to_bits() != 0 {
                a.0[i]
            } else {
                b.0[i]
            };
        }
        F4(r)
    }
    /// True when any lane of a canonical mask is set.
    #[inline(always)]
    pub fn any(self) -> bool {
        self.0.iter().any(|v| v.to_bits() != 0)
    }
    /// The smallest of the four lanes. No NaN lane; not both zero signs (see the module docs).
    #[inline(always)]
    pub fn hmin(self) -> f32 {
        self.0[0].min(self.0[1]).min(self.0[2].min(self.0[3]))
    }
    /// The four lanes, lane 0 first.
    #[inline(always)]
    pub fn to_array(self) -> [f32; 4] {
        self.0
    }

    // ---- Added by P2b for the render core's loops. Bodies are filled by P2b's leaves (L1 scalar, L2 wasm, L3 sse). ----

    /// Lane-wise `self - o`, correctly rounded; `x - x` is `+0.0` for finite `x`; `inf - inf` is NaN.
    #[inline(always)]
    pub fn sub(self, o: F4) -> F4 {
        F4([self.0[0] - o.0[0], self.0[1] - o.0[1], self.0[2] - o.0[2], self.0[3] - o.0[3]])
    }
    /// Lane-wise `self / o`, correctly rounded (not a reciprocal estimate): `x / 0.0` is a signed infinity for non-zero
    /// finite `x` (sign = sign of `x` times sign of the zero), `0.0 / 0.0` and `inf / inf` are NaN, no trap.
    #[inline(always)]
    pub fn div(self, o: F4) -> F4 {
        F4([self.0[0] / o.0[0], self.0[1] / o.0[1], self.0[2] / o.0[2], self.0[3] / o.0[3]])
    }
    /// Lane-wise absolute value by clearing bit 31 of each lane: exact for every input, `-0.0` becomes `+0.0`,
    /// `-inf` becomes `+inf`, a NaN keeps its payload and loses its sign.
    #[inline(always)]
    pub fn abs(self) -> F4 {
        let mut r = [0f32; 4]; for i in 0..4 { r[i] = f32::from_bits(self.0[i].to_bits() & 0x7FFF_FFFF); } F4(r)
    }
    /// Lane-wise negation by flipping bit 31 of each lane: exact for every input, `0.0` becomes `-0.0` and back, and
    /// a NaN keeps its payload and has its sign flipped.
    #[inline(always)]
    pub fn neg(self) -> F4 {
        let mut r = [0f32; 4]; for i in 0..4 { r[i] = f32::from_bits(self.0[i].to_bits() ^ 0x8000_0000); } F4(r)
    }
    /// All-ones lanes where `self < o`, all-zero elsewhere (so false for a lane with a NaN, and for `-0.0 < +0.0`).
    /// The ordered, quiet comparison: a NaN raises no exception.
    #[inline(always)]
    pub fn lt(self, o: F4) -> F4 {
        F4([m(self.0[0] < o.0[0]), m(self.0[1] < o.0[1]), m(self.0[2] < o.0[2]), m(self.0[3] < o.0[3])])
    }
    /// All-ones lanes where `self <= o`, all-zero elsewhere (false for a lane with a NaN; `-0.0 <= +0.0` is true).
    #[inline(always)]
    pub fn le(self, o: F4) -> F4 {
        F4([m(self.0[0] <= o.0[0]), m(self.0[1] <= o.0[1]), m(self.0[2] <= o.0[2]), m(self.0[3] <= o.0[3])])
    }
    /// Bitwise OR of the 128 bits (any bit patterns, NaN included).
    #[inline(always)]
    pub fn or(self, o: F4) -> F4 {
        let mut r = [0f32; 4]; for i in 0..4 { r[i] = f32::from_bits(self.0[i].to_bits() | o.0[i].to_bits()); } F4(r)
    }
    /// Bitwise `!self & o` of the 128 bits (the *first* operand is the one inverted, as SSE's `andnot`; any bit
    /// patterns). With a canonical mask, `mask.andnot(x)` keeps `x` where the mask is false.
    #[inline(always)]
    pub fn andnot(self, o: F4) -> F4 {
        let mut r = [0f32; 4]; for i in 0..4 { r[i] = f32::from_bits(!self.0[i].to_bits() & o.0[i].to_bits()); } F4(r)
    }
    /// Bit `i` (0 to 3) of the result is bit 31 of lane `i`; bits 4 and up are 0. Defined for every bit pattern (it
    /// reads sign bits, so `-0.0`, `-1.0` and a negative NaN set their bit, and a canonical mask gives its lanes).
    #[inline(always)]
    pub fn bitmask(self) -> u32 {
        let mut r = 0u32; for i in 0..4 { r |= (self.0[i].to_bits() >> 31) << i; } r
    }
    /// True when all four lanes of a canonical mask are set: `self.bitmask() == 0b1111`.
    #[inline(always)]
    pub fn all(self) -> bool {
        self.bitmask() == 0b1111
    }
    /// The largest of the four lanes, the mirror of `hmin`. No NaN lane; not both zero signs (see the module docs).
    #[inline(always)]
    pub fn hmax(self) -> f32 {
        self.0[0].max(self.0[1]).max(self.0[2].max(self.0[3]))
    }
    /// Interleaves the low halves: `[self[0], o[0], self[1], o[1]]`. A bit copy: NaN and zero signs are kept.
    /// (SSE `unpacklo_ps`, wasm `i32x4_shuffle::<0, 4, 1, 5>`.)
    #[inline(always)]
    pub fn unpack_lo(self, o: F4) -> F4 {
        F4([self.0[0], o.0[0], self.0[1], o.0[1]])
    }
    /// Interleaves the high halves: `[self[2], o[2], self[3], o[3]]`. A bit copy.
    /// (SSE `unpackhi_ps`, wasm `i32x4_shuffle::<2, 6, 3, 7>`.)
    #[inline(always)]
    pub fn unpack_hi(self, o: F4) -> F4 {
        F4([self.0[2], o.0[2], self.0[3], o.0[3]])
    }
    /// The two low lanes of each: `[self[0], self[1], o[0], o[1]]`. A bit copy.
    /// (SSE `movelh_ps`, wasm `i32x4_shuffle::<0, 1, 4, 5>`.)
    #[inline(always)]
    pub fn movelh(self, o: F4) -> F4 {
        F4([self.0[0], self.0[1], o.0[0], o.0[1]])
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
        F4([o.0[2], o.0[3], self.0[2], self.0[3]])
    }
    /// Broadcasts lane `I` to all four lanes (`I` is 0 to 3; anything else is a compile error). A bit copy. The
    /// building block of a column-major 4x4 product: column `j` of `A * B` is
    /// `a0.mul(b_j.dup::<0>()).add(a1.mul(b_j.dup::<1>())).add(a2.mul(b_j.dup::<2>())).add(a3.mul(b_j.dup::<3>()))`
    /// with `a0..a3` the columns of `A` (summed in that order, so every backend rounds alike).
    /// (SSE `shuffle_ps` with immediate `I * 0x55`, wasm `i32x4_shuffle::<I, I, I, I>`.)
    #[inline(always)]
    pub fn dup<const I: usize>(self) -> F4 {
        const { assert!(I < 4) };
        F4([self.0[I]; 4])
    }
    /// Converts two `f64` to `f32` for a moved row: `[lo as f32, hi as f32, 0.0, 0.0]`, each conversion correctly
    /// rounded to nearest, ties to even (Rust's `as`), overflow to a signed infinity, an `f64` NaN to an `f32` NaN
    /// (payload unspecified), and **lanes 2 and 3 are `+0.0` (all bits zero)**. Two of these joined with `movelh`
    /// make a row of four converted values: `from_f64_pair(a, b).movelh(from_f64_pair(c, d))`.
    /// (SSE `_mm_cvtpd_ps(_mm_set_pd(hi, lo))`, wasm `f32x4_demote_f64x2_zero(f64x2(lo, hi))`.)
    #[inline(always)]
    pub fn from_f64_pair(lo: f64, hi: f64) -> F4 {
        F4([lo as f32, hi as f32, 0.0, 0.0])
    }
}
