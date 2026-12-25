//! Which backend `myco_simd::F4` is: the target's SIMD backend, or the scalar one with the `scalar` feature.
use core::any::TypeId;

#[cfg(feature = "scalar")]
#[test]
fn the_scalar_feature_makes_f4_the_scalar_backend() {
    assert_eq!(
        TypeId::of::<myco_simd::F4>(),
        TypeId::of::<myco_simd::scalar::F4>()
    );
    assert_eq!(myco_simd::BACKEND, "scalar-array");
}

#[cfg(all(not(feature = "scalar"), target_arch = "x86_64"))]
#[test]
fn without_the_scalar_feature_f4_is_the_sse_backend_on_x86_64() {
    assert_eq!(
        TypeId::of::<myco_simd::F4>(),
        TypeId::of::<myco_simd::sse::F4>()
    );
    assert_ne!(
        TypeId::of::<myco_simd::F4>(),
        TypeId::of::<myco_simd::scalar::F4>()
    );
    assert_eq!(myco_simd::BACKEND, "x86-sse");
}

#[cfg(all(not(feature = "scalar"), target_arch = "aarch64"))]
#[test]
fn without_the_scalar_feature_f4_is_the_neon_backend_on_aarch64() {
    assert_eq!(
        TypeId::of::<myco_simd::F4>(),
        TypeId::of::<myco_simd::neon::F4>()
    );
    assert_ne!(
        TypeId::of::<myco_simd::F4>(),
        TypeId::of::<myco_simd::scalar::F4>()
    );
    assert_eq!(myco_simd::BACKEND, "aarch64-neon");
}
