//! JavaScript's numbers, operation for operation, where the light stage equals TypeScript: `Math.hypot` as V8 computes
//! it (each term over the largest, Kahan-summed, `src/builtins/math.tq`), `Math.round` for numbers that are not
//! negative, and `Math.log` (V8's `ieee754::log` is fdlibm's `e_log.c`, as `libm::log` is). `Math.max` and `Math.min`
//! for numbers that are neither NaN nor zeros of opposite sign.

/// `Math.hypot(a, b, c)`, V8's algorithm.
pub fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    if a.is_nan() || b.is_nan() || c.is_nan() {
        let inf = a.is_infinite() || b.is_infinite() || c.is_infinite();
        return if inf { f64::INFINITY } else { f64::NAN };
    }
    let abs = [a.abs(), b.abs(), c.abs()];
    let mut max = 0.0f64;
    for &v in &abs {
        if v > max {
            max = v;
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for &v in &abs {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    libm::sqrt(sum) * max
}

/// `Math.round(x)` for `x >= 0`: half up.
pub fn round_non_negative(x: f64) -> f64 {
    let f = libm::floor(x);
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `Math.log(x)`.
#[inline]
pub fn log(x: f64) -> f64 {
    libm::log(x)
}

/// `Math.max(a, b)` (no NaN, no signed zero).
#[inline]
pub fn max(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)`, as [`max`].
#[inline]
pub fn min(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else {
        b
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hypot_is_v8s_on_easy_values() {
        assert_eq!(hypot3(3.0, 4.0, 0.0), 5.0);
        assert_eq!(hypot3(0.0, 0.0, 0.0), 0.0);
        assert_eq!(hypot3(f64::NAN, f64::INFINITY, 1.0), f64::INFINITY);
        assert!(hypot3(f64::NAN, 1.0, 1.0).is_nan());
        assert_eq!(round_non_negative(2.5), 3.0);
        assert_eq!(round_non_negative(2.4999), 2.0);
    }
}
