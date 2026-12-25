//! `myco-simd`: a 4-wide `f32` vector, [`F4`], for the per-frame loops of the visibility core and the render core
//! (ADR 0827 section 1.2; moved here from `vis-raster`'s `f4.rs`).
//!
//! One file per backend, each a complete `F4` with the same operations and the same contract (the doc comments are the
//! contract; `scalar.rs` heads with what all backends share):
//!
//! - [`scalar`]: four `f32` in an array. Compiled on every target: it is the reference the other backends are tested
//!   against.
//! - `wasm`: `simd128` intrinsics, compiled on `wasm32` when the `simd128` target feature is on.
//! - `sse`: SSE, compiled on `x86_64`.
//! - `neon`: NEON (Advanced SIMD), compiled on `aarch64` (task C14).
//!
//! [`F4`] is the selected backend: the target's SIMD backend, or [`scalar`]'s when the `scalar` feature is on or the
//! target has no SIMD backend here. No fused multiply-add anywhere, so every backend gives the same bits for every
//! input the contract allows. `no_std`, no dependencies.
#![no_std]

#[cfg(target_arch = "aarch64")]
pub mod neon;
pub mod scalar;
#[cfg(target_arch = "x86_64")]
pub mod sse;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub mod wasm;

#[cfg(all(
    not(feature = "scalar"),
    target_arch = "wasm32",
    target_feature = "simd128"
))]
pub use wasm::{BACKEND, F4};

#[cfg(all(not(feature = "scalar"), target_arch = "x86_64"))]
pub use sse::{BACKEND, F4};

#[cfg(all(not(feature = "scalar"), target_arch = "aarch64"))]
pub use neon::{BACKEND, F4};

#[cfg(any(
    feature = "scalar",
    not(any(
        all(target_arch = "wasm32", target_feature = "simd128"),
        target_arch = "x86_64",
        target_arch = "aarch64"
    ))
))]
pub use scalar::{BACKEND, F4};
