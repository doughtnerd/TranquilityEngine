//! NEON outside the contract (task C14): `min`, `max`, `hmin` and `hmax` exclude NaN inputs, but `neon.rs` uses
//! `FMINNM`/`FMAXNM` so that a quiet NaN gives what the scalar reference gives (`f32::min` and `f32::max` return the
//! other input, a documented Rust guarantee), not the NaN that `vminq_f32` would. This pins that choice: a change back to
//! `FMIN`/`FMAX` fails here. Signalling NaNs and opposite-sign zero pairs stay unspecified and are not checked.
//! aarch64 only: run on an aarch64 machine or CI job (`cargo test` in this folder).
#![cfg(target_arch = "aarch64")]

use myco_simd::{neon, scalar};

fn bits(a: [f32; 4]) -> [u32; 4] {
    a.map(f32::to_bits)
}

const N: f32 = f32::NAN;

#[test]
fn min_and_max_with_a_quiet_nan_return_the_number_as_scalar_does() {
    let a = [N, 2.0, -3.0, N];
    let b = [1.0, N, f32::NEG_INFINITY, 5.0];
    let (na, nb) = (
        neon::F4::new(a[0], a[1], a[2], a[3]),
        neon::F4::new(b[0], b[1], b[2], b[3]),
    );
    let (sa, sb) = (
        scalar::F4::new(a[0], a[1], a[2], a[3]),
        scalar::F4::new(b[0], b[1], b[2], b[3]),
    );
    assert_eq!(bits(na.min(nb).to_array()), bits(sa.min(sb).to_array()));
    assert_eq!(bits(na.max(nb).to_array()), bits(sa.max(sb).to_array()));
    assert_eq!(
        bits(na.min(nb).to_array()),
        bits([1.0, 2.0, f32::NEG_INFINITY, 5.0])
    );
}

#[test]
fn the_horizontals_skip_a_quiet_nan_lane_as_scalar_does() {
    let v = [3.0, N, -1.5, 7.0];
    let n = neon::F4::new(v[0], v[1], v[2], v[3]);
    let s = scalar::F4::new(v[0], v[1], v[2], v[3]);
    assert_eq!(n.hmin().to_bits(), s.hmin().to_bits());
    assert_eq!(n.hmax().to_bits(), s.hmax().to_bits());
    assert_eq!(n.hmin(), -1.5);
    assert_eq!(n.hmax(), 7.0);
}
