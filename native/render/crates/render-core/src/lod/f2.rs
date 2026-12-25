//! Two `f64` lanes: the LOD stage's vector. The selection it must equal (`visibility/select.ts`) computes the
//! distance, the screen height and the threshold tests in doubles, and a level is a comparison of those doubles, so a
//! 32-bit lane (`myco-simd`'s `F4`) cannot give the same level at a threshold. Every operation here is one IEEE 754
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
            [f64x2_extract_lane::<0>(self.0), f64x2_extract_lane::<1>(self.0)]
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

#[cfg(not(any(
    all(target_arch = "wasm32", target_feature = "simd128"),
    target_arch = "x86_64"
)))]
mod imp {
    /// Two `f64` lanes in an array, lane 0 first: the backend for targets with neither SIMD backend.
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

pub use imp::F2;
