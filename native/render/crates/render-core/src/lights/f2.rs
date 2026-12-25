//! Two `f64` lanes: the light stage's vector, a copy of the LOD stage's (`lod/f2.rs`, which is that module's own; both
//! belong in `myco-simd` once a task edits it). The TypeScript the light stage must equal (`clusteredLightCulling.ts`,
//! `probeBoxes.ts`) tests spheres against planes and points against boxes in doubles, so a 32-bit lane cannot give the
//! same answer at a boundary. Every operation here is one IEEE 754
//! double operation, correctly rounded in every backend and in JavaScript (`+ - * /` and `sqrt`), with no fused
//! multiply-add, so the backends and the TypeScript give the same bits.
//!
//! Backends, as `myco-simd`'s: `simd128` on `wasm32` with the feature on, SSE2 on `x86_64` (part of its baseline), and
//! two `f64` in an array elsewhere. *(A local type because `myco-simd` has no double lanes and no stage task edits it;
//! it belongs there once one does.)*
//!
//! **`max_eps`** is the only operation whose backends could differ: for a NaN lane. The LOD inputs exclude NaN (as
//! the cull's do); with a finite input every backend returns the larger value.
// The intrinsics mirror operators (no operator traits: nothing is generic over them).
#![allow(clippy::should_implement_trait)]

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use core::arch::wasm32::*;

    /// Two `f64` lanes in a `v128`, lane 0 first.
    #[derive(Clone, Copy)]
    pub struct F2(v128);

    impl F2 {
        #[inline(always)]
        pub fn new(a: f64, b: f64) -> F2 {
            F2(f64x2(a, b))
        }
        #[inline(always)]
        pub fn splat(x: f64) -> F2 {
            F2(f64x2_splat(x))
        }
        #[inline(always)]
        pub fn add(self, o: F2) -> F2 {
            F2(f64x2_add(self.0, o.0))
        }
        #[inline(always)]
        pub fn sub(self, o: F2) -> F2 {
            F2(f64x2_sub(self.0, o.0))
        }
        #[inline(always)]
        pub fn mul(self, o: F2) -> F2 {
            F2(f64x2_mul(self.0, o.0))
        }
        #[inline(always)]
        pub fn div(self, o: F2) -> F2 {
            F2(f64x2_div(self.0, o.0))
        }
        #[inline(always)]
        pub fn sqrt(self) -> F2 {
            F2(f64x2_sqrt(self.0))
        }
        /// `o` where `self < o`, else `self` (`Math.max` for numbers that are not NaN).
        #[inline(always)]
        pub fn max_eps(self, o: F2) -> F2 {
            F2(f64x2_pmax(self.0, o.0))
        }
        /// Bit `l` set where lane `l` of `self >= o`.
        #[inline(always)]
        pub fn ge_mask(self, o: F2) -> u32 {
            u32::from(i64x2_bitmask(f64x2_ge(self.0, o.0)))
        }
        #[inline(always)]
        pub fn to_array(self) -> [f64; 2] {
            [
                f64x2_extract_lane::<0>(self.0),
                f64x2_extract_lane::<1>(self.0),
            ]
        }
    }
}

#[cfg(all(
    target_arch = "x86_64",
    not(all(target_arch = "wasm32", target_feature = "simd128"))
))]
mod imp {
    use core::arch::x86_64::*;

    /// Two `f64` lanes in an SSE2 register, lane 0 first.
    #[derive(Clone, Copy)]
    pub struct F2(__m128d);

    // SAFETY (every block below): SSE2 is part of the x86_64 baseline, so the intrinsics are always available.
    #[allow(unused_unsafe)]
    impl F2 {
        #[inline(always)]
        pub fn new(a: f64, b: f64) -> F2 {
            unsafe { F2(_mm_set_pd(b, a)) }
        }
        #[inline(always)]
        pub fn splat(x: f64) -> F2 {
            unsafe { F2(_mm_set1_pd(x)) }
        }
        #[inline(always)]
        pub fn add(self, o: F2) -> F2 {
            unsafe { F2(_mm_add_pd(self.0, o.0)) }
        }
        #[inline(always)]
        pub fn sub(self, o: F2) -> F2 {
            unsafe { F2(_mm_sub_pd(self.0, o.0)) }
        }
        #[inline(always)]
        pub fn mul(self, o: F2) -> F2 {
            unsafe { F2(_mm_mul_pd(self.0, o.0)) }
        }
        #[inline(always)]
        pub fn div(self, o: F2) -> F2 {
            unsafe { F2(_mm_div_pd(self.0, o.0)) }
        }
        #[inline(always)]
        pub fn sqrt(self) -> F2 {
            unsafe { F2(_mm_sqrt_pd(self.0)) }
        }
        /// `o` where `self < o`, else `self` (`Math.max` for numbers that are not NaN).
        #[inline(always)]
        pub fn max_eps(self, o: F2) -> F2 {
            // `_mm_max_pd(a, b)` is `a > b ? a : b`: with `a = o`, `o` where `o > self`.
            unsafe { F2(_mm_max_pd(o.0, self.0)) }
        }
        /// Bit `l` set where lane `l` of `self >= o`.
        #[inline(always)]
        pub fn ge_mask(self, o: F2) -> u32 {
            unsafe { _mm_movemask_pd(_mm_cmpge_pd(self.0, o.0)) as u32 }
        }
        #[inline(always)]
        pub fn to_array(self) -> [f64; 2] {
            let mut out = [0.0; 2];
            unsafe { _mm_storeu_pd(out.as_mut_ptr(), self.0) };
            out
        }
    }
}

/// Two `f64` in an array: the backend of targets with neither SIMD backend, compiled on every target as the
/// reference the others are tested against.
#[allow(dead_code)]
mod scalar {
    /// Two `f64` lanes in an array, lane 0 first.
    #[derive(Clone, Copy)]
    pub struct F2([f64; 2]);

    impl F2 {
        #[inline(always)]
        pub fn new(a: f64, b: f64) -> F2 {
            F2([a, b])
        }
        #[inline(always)]
        pub fn splat(x: f64) -> F2 {
            F2([x, x])
        }
        #[inline(always)]
        pub fn add(self, o: F2) -> F2 {
            F2([self.0[0] + o.0[0], self.0[1] + o.0[1]])
        }
        #[inline(always)]
        pub fn sub(self, o: F2) -> F2 {
            F2([self.0[0] - o.0[0], self.0[1] - o.0[1]])
        }
        #[inline(always)]
        pub fn mul(self, o: F2) -> F2 {
            F2([self.0[0] * o.0[0], self.0[1] * o.0[1]])
        }
        #[inline(always)]
        pub fn div(self, o: F2) -> F2 {
            F2([self.0[0] / o.0[0], self.0[1] / o.0[1]])
        }
        #[inline(always)]
        pub fn sqrt(self) -> F2 {
            F2([libm::sqrt(self.0[0]), libm::sqrt(self.0[1])])
        }
        /// `o` where `self < o`, else `self` (`Math.max` for numbers that are not NaN).
        #[inline(always)]
        pub fn max_eps(self, o: F2) -> F2 {
            let pick = |a: f64, b: f64| if a < b { b } else { a };
            F2([pick(self.0[0], o.0[0]), pick(self.0[1], o.0[1])])
        }
        /// Bit `l` set where lane `l` of `self >= o`.
        #[inline(always)]
        pub fn ge_mask(self, o: F2) -> u32 {
            u32::from(self.0[0] >= o.0[0]) | u32::from(self.0[1] >= o.0[1]) << 1
        }
        #[inline(always)]
        pub fn to_array(self) -> [f64; 2] {
            self.0
        }
    }
}

#[cfg(not(any(
    all(target_arch = "wasm32", target_feature = "simd128"),
    target_arch = "x86_64"
)))]
use scalar as imp;

pub use imp::F2;

#[cfg(test)]
mod tests {
    use super::scalar::F2 as Reference;
    use super::F2;

    /// Pairs of finite numbers over many magnitudes, with zeros and exact ties.
    fn numbers() -> impl Iterator<Item = (f64, f64)> {
        let mut s = 0x2545_f491_4f6c_dd1du64;
        (0..20_000).map(move |i| {
            let mut next = || {
                s ^= s << 13;
                s ^= s >> 7;
                s ^= s << 17;
                let unit = (s >> 11) as f64 / (1u64 << 53) as f64;
                (unit * 2.0 - 1.0) * libm::exp2((s % 40) as f64 - 20.0)
            };
            let a = next();
            let b = match i % 5 {
                0 => a,
                1 => 0.0,
                _ => next(),
            };
            (a, b)
        })
    }

    #[test]
    fn the_backend_gives_the_reference_bits() {
        let bits = |v: [f64; 2]| v.map(f64::to_bits);
        for (a, b) in numbers() {
            let (x, y) = (F2::new(a, b), F2::new(b, a));
            let (rx, ry) = (Reference::new(a, b), Reference::new(b, a));
            assert_eq!(bits(x.add(y).to_array()), bits(rx.add(ry).to_array()));
            assert_eq!(bits(x.sub(y).to_array()), bits(rx.sub(ry).to_array()));
            assert_eq!(bits(x.mul(y).to_array()), bits(rx.mul(ry).to_array()));
            if a != 0.0 && b != 0.0 {
                assert_eq!(bits(x.div(y).to_array()), bits(rx.div(ry).to_array()));
            }
            let (ax, rax) = (F2::new(a.abs(), b.abs()), Reference::new(a.abs(), b.abs()));
            assert_eq!(bits(ax.sqrt().to_array()), bits(rax.sqrt().to_array()));
            assert_eq!(
                bits(x.max_eps(y).to_array()),
                bits(rx.max_eps(ry).to_array())
            );
            assert_eq!(
                bits(F2::splat(a).to_array()),
                bits(Reference::splat(a).to_array())
            );
            assert_eq!(x.ge_mask(y), rx.ge_mask(ry));
        }
    }
}
