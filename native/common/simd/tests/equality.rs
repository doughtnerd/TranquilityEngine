//! The backend-equality harness on the host: every operation of the host's SIMD backend against `scalar::F4`, bit for
//! bit, on seeded inputs with the edge values (`harness/cases.rs`): `sse::F4` on x86_64, `neon::F4` on aarch64 (task
//! C14; run on an aarch64 machine or CI job, `cargo test` in this folder). The wasm side of the same harness is
//! `wasm-check/` (`test.mjs`).
//!
//! A case can carry `= "reason"` to be ignored while one backend has no body for it.
#![cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]

#[path = "../harness/cases.rs"]
mod cases;

use myco_simd::scalar;

#[cfg(target_arch = "x86_64")]
type Subject = myco_simd::sse::F4;
#[cfg(target_arch = "x86_64")]
const SUBJECT: &str = myco_simd::sse::BACKEND;

#[cfg(target_arch = "aarch64")]
type Subject = myco_simd::neon::F4;
#[cfg(target_arch = "aarch64")]
const SUBJECT: &str = myco_simd::neon::BACKEND;

fn check(name: &str) {
    let op = cases::op_index(name);
    match cases::equality::<scalar::F4, Subject>(op) {
        Ok(n) => assert!(n > 1000, "{name}: only {n} cases ran"),
        Err(f) => panic!(
            "{name}: {SUBJECT} differs from scalar\n  a {:08x?}\n  b {:08x?}\n  c {:08x?}\n  scalar  {:08x?}\n  subject {:08x?}",
            f.inputs[0], f.inputs[1], f.inputs[2], f.expected, f.got
        ),
    }
}

macro_rules! equality_tests {
    ($($name:ident $(= $tag:literal)?),* $(,)?) => {
        $(
            #[test]
            $(#[ignore = $tag])?
            fn $name() {
                check(stringify!($name));
            }
        )*
    };
}

equality_tests! {
    splat, new, load, store, add, mul, min, max, ge, and, select, any, hmin, to_array,
    sub,
    div,
    abs,
    neg,
    lt,
    le,
    or,
    andnot,
    bitmask,
    all,
    hmax,
    unpack_lo,
    unpack_hi,
    movelh,
    movehl,
    dup0,
    dup1,
    dup2,
    dup3,
    from_f64_pair,
}
