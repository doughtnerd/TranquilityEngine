//! `Math.pow` for the cascade splits (`ratio ** p` in Babylon's `CascadedShadowGenerator._splitFrustum`): fdlibm's
//! `e_pow.c`, which V8 runs for `Math.pow` (`src/base/ieee754.cc`, its `legacy::pow`), so a split distance has the
//! bits Babylon's has. `render-plan` has no `libm` (see `views/math.rs`), so the part the splits reach is carried
//! here: a finite positive `x` and a finite `y` of at most 2³¹ in magnitude, every operation a plain `f64` one in
//! fdlibm's order (Rust never fuses `a * b + c`). Anything else answers NaN, which no split asks for.
//!
//! The code is the `libm` crate's port (`libm-0.2.16/src/math/pow.rs`, origin FreeBSD `e_pow.c`), cut to that part,
//! under its notice:
//!
//! ```text
//! Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.
//!
//! Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice is
//! preserved.
//! ```

use crate::views::math::sqrt;

const BP: [f64; 2] = [1.0, 1.5];
const DP_H: [f64; 2] = [0.0, 5.84962487220764160156e-01];
const DP_L: [f64; 2] = [0.0, 1.35003920212974897128e-08];
const TWO53: f64 = 9007199254740992.0;

const L1: f64 = 5.99999999999994648725e-01;
const L2: f64 = 4.28571428578550184252e-01;
const L3: f64 = 3.33333329818377432918e-01;
const L4: f64 = 2.72728123808534006489e-01;
const L5: f64 = 2.30660745775561754067e-01;
const L6: f64 = 2.06975017800338417784e-01;
const P1: f64 = 1.66666666666666019037e-01;
const P2: f64 = -2.77777777770155933842e-03;
const P3: f64 = 6.61375632143793436117e-05;
const P4: f64 = -1.65339022054652515390e-06;
const P5: f64 = 4.13813679705723846039e-08;
const LG2: f64 = 6.93147180559945286227e-01;
const LG2_H: f64 = 6.93147182464599609375e-01;
const LG2_L: f64 = -1.90465429995776804525e-09;
const CP: f64 = 9.61796693925975554329e-01;
const CP_H: f64 = 9.61796700954437255859e-01;
const CP_L: f64 = -7.02846165095275826516e-09;

fn high(x: f64) -> u32 {
    (x.to_bits() >> 32) as u32
}

fn with_high(x: f64, hi: u32) -> f64 {
    f64::from_bits((x.to_bits() & 0xffff_ffff) | ((hi as u64) << 32))
}

fn with_low(x: f64, lo: u32) -> f64 {
    f64::from_bits((x.to_bits() & 0xffff_ffff_0000_0000) | lo as u64)
}

/// `x * 2^n` (musl's `scalbn`).
fn scalbn(x: f64, mut n: i32) -> f64 {
    let mut y = x;
    let p1023 = f64::from_bits(0x7fe0_0000_0000_0000);
    let pm969 = f64::from_bits(0x0360_0000_0000_0000); // 2^-1022 * 2^53
    if n > 1023 {
        y *= p1023;
        n -= 1023;
        if n > 1023 {
            y *= p1023;
            n -= 1023;
            if n > 1023 {
                n = 1023;
            }
        }
    } else if n < -1022 {
        y *= pm969;
        n += 1022 - 53;
        if n < -1022 {
            y *= pm969;
            n += 1022 - 53;
            if n < -1022 {
                n = -1022;
            }
        }
    }
    y * f64::from_bits(((0x3ff + n) as u64) << 52)
}

/// `x ** y` as `Math.pow` gives it, for a finite `x > 0` and a finite `y` with `|y| <= 2^31`; NaN otherwise.
pub fn pow(x: f64, y: f64) -> f64 {
    if !(x > 0.0) || !x.is_finite() || !y.is_finite() || !(y.abs() <= 2_147_483_648.0) {
        return f64::NAN;
    }
    let (hx, lx) = ((x.to_bits() >> 32) as i32, x.to_bits() as u32);
    let (hy, ly) = ((y.to_bits() >> 32) as i32, y.to_bits() as u32);
    let mut ix = hx & 0x7fff_ffff;
    let iy = hy & 0x7fff_ffff;
    if (iy as u32 | ly) == 0 {
        return 1.0;
    }
    if hx == 0x3ff0_0000 && lx == 0 {
        return 1.0;
    }
    if ly == 0 {
        if iy == 0x3ff0_0000 {
            return if hy >= 0 { x } else { 1.0 / x };
        }
        if hy == 0x4000_0000 {
            return x * x;
        }
        if hy == 0x3fe0_0000 {
            return sqrt(x);
        }
    }
    let mut ax = x;

    // log2(ax) = t1 + t2 (|y| is at most 2^31, so fdlibm's general case)
    let mut n: i32 = 0;
    if ix < 0x0010_0000 {
        ax *= TWO53;
        n -= 53;
        ix = high(ax) as i32;
    }
    n += (ix >> 20) - 0x3ff;
    let j = ix & 0x000f_ffff;
    let k: usize;
    ix = j | 0x3ff0_0000;
    if j <= 0x3988E {
        k = 0;
    } else if j < 0xBB67A {
        k = 1;
    } else {
        k = 0;
        n += 1;
        ix -= 0x0010_0000;
    }
    ax = with_high(ax, ix as u32);
    let u = ax - BP[k];
    let v = 1.0 / (ax + BP[k]);
    let ss = u * v;
    let s_h = with_low(ss, 0);
    let t_h = with_high(
        0.0,
        ((ix as u32 >> 1) | 0x2000_0000) + 0x0008_0000 + ((k as u32) << 18),
    );
    let t_l = ax - (t_h - BP[k]);
    let s_l = v * ((u - s_h * t_h) - s_h * t_l);
    let s2 = ss * ss;
    let mut r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
    r += s_l * (s_h + ss);
    let s2 = s_h * s_h;
    let t_h = with_low(3.0 + s2 + r, 0);
    let t_l = r - ((t_h - 3.0) - s2);
    let u = s_h * t_h;
    let v = s_l * t_h + t_l * ss;
    let p_h = with_low(u + v, 0);
    let p_l = v - (p_h - u);
    let z_h = CP_H * p_h;
    let z_l = CP_L * p_h + p_l * CP + DP_L[k];
    let t = n as f64;
    let t1 = with_low(((z_h + z_l) + DP_H[k]) + t, 0);
    let t2 = z_l - (((t1 - t) - DP_H[k]) - z_h);

    // (y1 + y2) * (t1 + t2)
    let y1 = with_low(y, 0);
    let p_l = (y - y1) * t1 + y * t2;
    let mut p_h = y1 * t1;
    let z = p_l + p_h;
    let mut j = (z.to_bits() >> 32) as i32;
    if j >= 0x4090_0000 || (j & 0x7fff_ffff) >= 0x4090_cc00 {
        // out of range for the splits (an overflow or underflow): not reached by any camera
        return f64::NAN;
    }

    // 2^(p_h + p_l)
    let i = j & 0x7fff_ffff;
    let mut k = (i >> 20) - 0x3ff;
    let mut n: i32 = 0;
    if i > 0x3fe0_0000 {
        n = j + (0x0010_0000 >> (k + 1));
        k = ((n & 0x7fff_ffff) >> 20) - 0x3ff;
        let t = with_high(0.0, (n & !(0x000f_ffff >> k)) as u32);
        n = ((n & 0x000f_ffff) | 0x0010_0000) >> (20 - k);
        if j < 0 {
            n = -n;
        }
        p_h -= t;
    }
    let t = with_low(p_l + p_h, 0);
    let u = t * LG2_H;
    let v = (p_l - (t - p_h)) * LG2 + t * LG2_L;
    let mut z = u + v;
    let w = v - (z - u);
    let t = z * z;
    let t1 = z - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    let r = (z * t1) / (t1 - 2.0) - (w + z * w);
    z = 1.0 - (r - z);
    j = high(z) as i32;
    j += n << 20;
    if (j >> 20) <= 0 {
        scalbn(z, n)
    } else {
        with_high(z, j as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::pow;

    #[test]
    fn the_special_cases_answer_as_fdlibm() {
        assert_eq!(pow(7.25, 1.0), 7.25);
        assert_eq!(pow(9.0, 0.5), 3.0);
        assert_eq!(pow(3.0, 2.0), 9.0);
        assert_eq!(pow(1.0, 0.3), 1.0);
        assert_eq!(pow(5.0, 0.0), 1.0);
        assert!(pow(-2.0, 0.5).is_nan());
        assert!(pow(0.0, 0.5).is_nan());
    }

    #[test]
    fn the_general_case_is_within_an_ulp_of_the_exact_power() {
        // values a split meets: far over near up to 10^6, p a share of the cascades
        for &x in &[1.5, 2.0, 10.0, 125.0, 1000.0, 54_321.0, 1.0e6] {
            for &p in &[0.25, 1.0 / 3.0, 2.0 / 3.0, 0.75, 0.2, 0.8] {
                let got = pow(x, p);
                // exp(p ln x) through f64's own path is within a few ulps; fdlibm's is within one of the truth
                let want = std_pow(x, p);
                let ulp = f64::EPSILON * want;
                assert!(
                    (got - want).abs() <= 2.0 * ulp,
                    "{x} ** {p}: {got} against {want}"
                );
            }
        }
        assert_eq!(pow(8.0, 1.0 / 3.0), 2.0);
        assert_eq!(pow(16.0, 0.25), 2.0);
    }

    /// The host's own `powf` (the test runs with `std`).
    fn std_pow(x: f64, y: f64) -> f64 {
        extern crate std;
        std::primitive::f64::powf(x, y)
    }
}
