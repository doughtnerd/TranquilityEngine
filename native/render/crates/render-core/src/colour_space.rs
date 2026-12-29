//! The core's one colour decode (ruling R131): an sRGB-encoded component as linear light, by the curve itself, as the
//! GPU decodes a texel of an sRGB format and as the host decodes a colour (`src/engine/core/colorSpace.ts`'
//! `srgbToLinear`). The two functions are held to one table, `native/render/testdata/colour_space/srgb_to_linear.txt`.

/// An sRGB-encoded component as linear light (IEC 61966-2-1): `c / 12.92` up to 0.04045, `((c + 0.055) / 1.055)^2.4`
/// above. The two pieces go on outside 0 to 1 (a negative stays negative, a value over 1 stays over 1) and a NaN stays
/// one: a caller that must have none of that clamps first.
pub(crate) fn srgb_to_linear(c: f64) -> f64 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        libm::pow((c + 0.055) / 1.055, 2.4)
    }
}

#[cfg(test)]
mod tests {
    use super::srgb_to_linear;

    #[test]
    fn decodes_by_the_table_the_host_is_held_to() {
        let table = include_str!("../../../testdata/colour_space/srgb_to_linear.txt");
        let mut pairs = 0;
        for line in table
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
        {
            let (encoded, linear) = line.split_once(' ').expect("a pair");
            let (encoded, linear): (f64, f64) = (encoded.parse().unwrap(), linear.parse().unwrap());
            let got = srgb_to_linear(encoded);
            assert!(
                (got - linear).abs() <= 1e-14 * linear.abs(),
                "{encoded} is {got}, not {linear}"
            );
            pairs += 1;
        }
        assert_eq!(pairs, 15);
        assert!(srgb_to_linear(f64::NAN).is_nan());
    }
}
