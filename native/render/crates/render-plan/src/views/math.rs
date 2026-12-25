//! The two functions of `f64` view planning needs that `core` does not have (`render-plan` is `no_std` and depends on
//! `render-abi` alone, so it has no `libm`): a square root and a tangent, each giving **the bits the engine's
//! TypeScript gets** from `Math.sqrt` and `Math.tan`, so the view rows equal `planFrame()`'s and `cameraView()`'s to the
//! bit (`testdata/views/`).
//!
//! - [`sqrt`] is correctly rounded (round to nearest, ties to even), as IEEE 754 requires of `Math.sqrt` and of every
//!   hardware square root: an integer square root of the significand, then one comparison to round. Its unit tests
//!   compare it with `std`'s over many inputs.
//! - [`tan`] is fdlibm's (`s_tan.c`, `k_tan.c`, and the medium case of `e_rem_pio2.c`), which V8 ports in
//!   `src/base/ieee754.cc` and runs for `Math.tan`. Every operation is a plain `f64` one in fdlibm's order; Rust never
//!   contracts `a * b + c` into a fused multiply-add, so the bits are V8's. The vectors' `tan` lines (written by Node)
//!   check it. Only `|x| < 3π/4` is reduced: half a camera's field of view is below π/2; past that it answers NaN.

/// A word of `x`: the high 32 bits as a signed integer (fdlibm's `GET_HIGH_WORD`).
fn high(x: f64) -> i32 {
    (x.to_bits() >> 32) as u32 as i32
}

/// The low 32 bits (`GET_LOW_WORD`).
fn low(x: f64) -> u32 {
    x.to_bits() as u32
}

/// `x` with its low word cleared (`SET_LOW_WORD(x, 0)`).
fn clear_low(x: f64) -> f64 {
    f64::from_bits(x.to_bits() & 0xffff_ffff_0000_0000)
}

/// `|x|`.
fn abs(x: f64) -> f64 {
    f64::from_bits(x.to_bits() & !(1u64 << 63))
}

/// The square root of `x`, correctly rounded: `Math.sqrt(x)`'s bits. NaN for a negative `x` or NaN; `-0` for `-0`.
pub fn sqrt(x: f64) -> f64 {
    let bits = x.to_bits();
    if x.is_nan() || (x < 0.0) {
        return f64::NAN;
    }
    if x == 0.0 || x.is_infinite() {
        return x;
    }
    // x = m × 2^e with m a 53-bit integer (normalised for a subnormal x).
    let field = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1u64 << 52) - 1);
    let (mut m, mut e) = if field == 0 {
        (fraction, -1074)
    } else {
        (fraction | (1u64 << 52), field - 1075)
    };
    while m < (1u64 << 52) {
        m <<= 1;
        e -= 1;
    }
    // An even exponent, so sqrt(x) = sqrt(m) × 2^(e/2).
    if e & 1 != 0 {
        m <<= 1;
        e -= 1;
    }
    // sqrt(m × 2^52) has 53 bits: 2^52 ≤ s < 2^53 for 2^52 ≤ m < 2^54.
    let wide = (m as u128) << 52;
    let mut s = isqrt(wide);
    // Round to nearest: up when wide > (s + ½)², i.e. wide - s² > s (an exact half is impossible).
    if wide - (s as u128) * (s as u128) > s as u128 {
        s += 1;
    }
    let mut exponent = e / 2 - 26;
    if s == (1u64 << 53) {
        s >>= 1;
        exponent += 1;
    }
    // s × 2^exponent, s in [2^52, 2^53): a normal number.
    let field = (exponent + 52 + 1023) as u64;
    f64::from_bits((field << 52) | (s & ((1u64 << 52) - 1)))
}

/// `floor(sqrt(n))` for `n < 2^106`, bit by bit.
fn isqrt(n: u128) -> u64 {
    let mut rem = n;
    let mut root: u128 = 0;
    let mut bit: u128 = 1u128 << 106;
    while bit > n {
        bit >>= 2;
    }
    while bit != 0 {
        if rem >= root + bit {
            rem -= root + bit;
            root = (root >> 1) + bit;
        } else {
            root >>= 1;
        }
        bit >>= 2;
    }
    root as u64
}

/// fdlibm's `__kernel_tan` coefficients `T[0..12]`, then one, π/4 and π/4's low part, by their bits.
const T: [u64; 13] = [
    0x3FD5_5555_5555_5563,
    0x3FC1_1111_1110_FE7A,
    0x3FAB_A1BA_1BB3_41FE,
    0x3F96_64F4_8406_D637,
    0x3F82_26E3_E96E_8493,
    0x3F6D_6D22_C956_0328,
    0x3F57_DBC8_FEE0_8315,
    0x3F43_44D8_F2F2_6501,
    0x3F30_26F7_1A8D_1068,
    0x3F14_7E88_A037_92A6,
    0x3F12_B80F_32F0_A7E9,
    0xBEF3_75CB_DB60_5373,
    0x3EFB_2A70_74BF_7AD4,
];
const PIO4: u64 = 0x3FE9_21FB_5444_2D18;
const PIO4_LO: u64 = 0x3C81_A626_3314_5C07;

/// `e_rem_pio2.c`'s first two parts of π/2.
const PIO2_1: u64 = 0x3FF9_21FB_5440_0000;
const PIO2_1T: u64 = 0x3DD0_B461_1A62_6331;
const PIO2_2: u64 = 0x3DD0_B461_1A60_0000;
const PIO2_2T: u64 = 0x3BA3_198A_2E03_7073;

fn t(i: usize) -> f64 {
    f64::from_bits(T[i])
}

/// `Math.tan(x)`'s bits for `|x| < 3π/4` (fdlibm, as V8 runs it); NaN past that, and for NaN or an infinity.
pub fn tan(x: f64) -> f64 {
    let ix = high(x) & 0x7fff_ffff;
    if ix <= 0x3fe9_21fb {
        return kernel_tan(x, 0.0, 1);
    }
    if ix >= 0x7ff0_0000 || ix >= 0x4002_d97c {
        return f64::NAN;
    }
    // e_rem_pio2's case |x| < 3π/4: n = ±1, y = x ∓ π/2 in two parts.
    let (y0, y1, n) = if high(x) > 0 {
        let mut z = x - f64::from_bits(PIO2_1);
        if ix != 0x3ff9_21fb {
            let y0 = z - f64::from_bits(PIO2_1T);
            (y0, (z - y0) - f64::from_bits(PIO2_1T), 1)
        } else {
            z -= f64::from_bits(PIO2_2);
            let y0 = z - f64::from_bits(PIO2_2T);
            (y0, (z - y0) - f64::from_bits(PIO2_2T), 1)
        }
    } else {
        let mut z = x + f64::from_bits(PIO2_1);
        if ix != 0x3ff9_21fb {
            let y0 = z + f64::from_bits(PIO2_1T);
            (y0, (z - y0) + f64::from_bits(PIO2_1T), -1)
        } else {
            z += f64::from_bits(PIO2_2);
            let y0 = z + f64::from_bits(PIO2_2T);
            (y0, (z - y0) + f64::from_bits(PIO2_2T), -1)
        }
    };
    kernel_tan(y0, y1, 1 - ((n & 1) << 1))
}

/// fdlibm's `__kernel_tan(x, y, iy)`: tan(x + y) for |x + y| ≤ π/4 when `iy` is 1, -1/tan when it is -1.
fn kernel_tan(x: f64, y: f64, iy: i32) -> f64 {
    let (mut x, mut y) = (x, y);
    let hx = high(x);
    let ix = hx & 0x7fff_ffff;
    if ix < 0x3e30_0000 {
        // |x| < 2^-28 (`(int) x == 0` always holds here)
        if ((ix as u32 | low(x)) | (iy + 1) as u32) == 0 {
            return 1.0 / abs(x);
        } else if iy == 1 {
            return x;
        } else {
            let w = x + y;
            let z = clear_low(w);
            let v = y - (z - x);
            let a = -1.0 / w;
            let t = clear_low(a);
            let s = 1.0 + t * z;
            return t + a * (s + t * v);
        }
    }
    if ix >= 0x3fe5_9428 {
        // |x| ≥ 0.6744
        if hx < 0 {
            x = -x;
            y = -y;
        }
        let z = f64::from_bits(PIO4) - x;
        let w = f64::from_bits(PIO4_LO) - y;
        x = z + w;
        y = 0.0;
    }
    let z = x * x;
    let w = z * z;
    let mut r = t(1) + w * (t(3) + w * (t(5) + w * (t(7) + w * (t(9) + w * t(11)))));
    let mut v = z * (t(2) + w * (t(4) + w * (t(6) + w * (t(8) + w * (t(10) + w * t(12))))));
    let s = z * x;
    r = y + z * (s * (r + v) + y);
    r += t(0) * s;
    let w = x + r;
    if ix >= 0x3fe5_9428 {
        v = iy as f64;
        return (1 - ((hx >> 30) & 2)) as f64 * (v - 2.0 * (x - (w * w / (w + v) - r)));
    }
    if iy == 1 {
        w
    } else {
        let z = clear_low(w);
        let v = r - (z - x);
        let a = -1.0 / w;
        let t = clear_low(a);
        let s = 1.0 + t * z;
        t + a * (s + t * v)
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;

    /// A simple generator of bit patterns, so the test needs no dependency.
    fn next(state: &mut u64) -> u64 {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        *state
    }

    #[test]
    fn sqrt_is_correctly_rounded_over_every_kind_of_input() {
        let mut state = 0x9e37_79b9_7f4a_7c15;
        for _ in 0..200_000 {
            let x = f64::from_bits(next(&mut state) & !(1u64 << 63));
            let want = std::primitive::f64::sqrt(x);
            let got = sqrt(x);
            assert!(
                want.to_bits() == got.to_bits() || (want.is_nan() && got.is_nan()),
                "sqrt({x:e}) = {got:e}, want {want:e}"
            );
        }
        for x in [
            0.0,
            -0.0,
            1.0,
            2.0,
            4.0,
            0.25,
            f64::MIN_POSITIVE,
            5e-324,
            f64::MAX,
            f64::INFINITY,
            1e-310,
            3.0,
            0.1,
        ] {
            assert_eq!(
                sqrt(x).to_bits(),
                std::primitive::f64::sqrt(x).to_bits(),
                "sqrt({x:e})"
            );
        }
        assert!(sqrt(-1.0).is_nan() && sqrt(f64::NAN).is_nan());
    }

    #[test]
    fn tan_gives_v8s_bits() {
        // The `tan` lines of the views' vectors: x and Node's Math.tan(x), as f64 bits.
        let vectors = include_str!("../../../../testdata/views/vectors.txt");
        let mut checked = 0;
        for line in vectors.lines().filter(|l| l.starts_with("tan ")) {
            let mut t = line
                .split_whitespace()
                .skip(1)
                .map(|h| f64::from_bits(u64::from_str_radix(h, 16).unwrap()));
            let (x, want) = (t.next().unwrap(), t.next().unwrap());
            assert_eq!(
                tan(x).to_bits(),
                want.to_bits(),
                "tan({x:e}) = {:e}, V8 {want:e}",
                tan(x)
            );
            checked += 1;
        }
        assert!(checked > 4000, "{checked} tan lines");
    }

    #[test]
    fn tan_is_close_to_std_over_a_cameras_range() {
        // The bits are checked against V8 by the vectors; this only shows the port is the tangent.
        let mut x = -2.3;
        while x < 2.3 {
            let (got, want) = (tan(x), std::primitive::f64::tan(x));
            assert!(
                (got - want).abs() <= want.abs() * 4e-16 + 1e-300,
                "tan({x}) = {got}, want {want}"
            );
            x += 0.000_731;
        }
        assert!(tan(3.0).is_nan() && tan(f64::INFINITY).is_nan());
        assert_eq!(tan(1e-30), 1e-30);
    }
}
