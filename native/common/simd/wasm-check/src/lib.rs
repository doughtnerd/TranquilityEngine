//! Runs the backend-equality harness (`harness/cases.rs`) inside a wasm module. Driven by `../test.mjs`, which builds this
//! crate for `wasm32-unknown-unknown` with `-C target-feature=+simd128`, instantiates the raw module and calls
//! [`run_all`]. Two checks per operation, as in `tests/`:
//!
//! - equality: the subject backend (`wasm::F4`; on a host build `sse::F4`) against `scalar::F4`;
//! - known answers: the subject backend alone against the hand-computed table.
//!
//! The operations P2b added are skipped until their body exists: the lists below name them with the leaves that supply
//! them (L1 = scalar, L2 = wasm). Remove an operation from a list once its leaf has merged.
#![allow(clippy::missing_safety_doc)]

#[path = "../../harness/cases.rs"]
mod cases;

use core::sync::atomic::{AtomicU32, Ordering};
use myco_simd::scalar;

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
type Subject = myco_simd::wasm::F4;
#[cfg(target_arch = "x86_64")]
type Subject = myco_simd::sse::F4;
#[cfg(not(any(
    all(target_arch = "wasm32", target_feature = "simd128"),
    target_arch = "x86_64"
)))]
type Subject = myco_simd::scalar::F4;

/// Operations whose wasm backend has no body yet ("P2b-L2"): their known answers are skipped.
const KNOWN_SKIPPED: &[&str] = &[
    "sub",
    "div",
    "abs",
    "neg",
    "lt",
    "le",
    "or",
    "andnot",
    "bitmask",
    "all",
    "hmax",
    "unpack_lo",
    "unpack_hi",
    "movelh",
    "movehl",
    "dup0",
    "dup1",
    "dup2",
    "dup3",
    "from_f64_pair",
];

/// Operations whose scalar or wasm backend has no body yet ("P2b-L1+L2"): their equality check is skipped.
const EQUALITY_SKIPPED: &[&str] = KNOWN_SKIPPED;

/// The first failure's record: `[kind (1 equality, 2 known), operation index, a x4, b x4, c x4, expected x4, got x4]`,
/// as raw bit patterns. Read it at [`failure_ptr`] after a non-zero [`run_all`].
static FAILURE: [AtomicU32; 22] = [const { AtomicU32::new(0) }; 22];

fn record(kind: u32, op: usize, inputs: [cases::Out; 3], expected: cases::Out, got: cases::Out) {
    if FAILURE[0].load(Ordering::Relaxed) != 0 {
        return;
    }
    let mut words = [0u32; 22];
    words[0] = kind;
    words[1] = op as u32;
    for (k, input) in inputs.iter().enumerate() {
        words[2 + 4 * k..6 + 4 * k].copy_from_slice(input);
    }
    words[14..18].copy_from_slice(&expected);
    words[18..22].copy_from_slice(&got);
    for (slot, w) in FAILURE.iter().zip(words) {
        slot.store(w, Ordering::Relaxed);
    }
}

/// 1 when the subject is a SIMD backend (the build had `+simd128`), 0 when it fell back to scalar.
#[no_mangle]
pub extern "C" fn subject_is_simd() -> u32 {
    cfg!(all(target_arch = "wasm32", target_feature = "simd128")) as u32
}

/// The number of operations in the harness's table.
#[no_mangle]
pub extern "C" fn op_count() -> u32 {
    cases::OPS.len() as u32
}

/// Address of operation `i`'s name (UTF-8, length from [`op_name_len`]).
#[no_mangle]
pub extern "C" fn op_name_ptr(i: u32) -> *const u8 {
    cases::OPS[i as usize].name.as_ptr()
}

#[no_mangle]
pub extern "C" fn op_name_len(i: u32) -> u32 {
    cases::OPS[i as usize].name.len() as u32
}

/// 1 when the equality check of operation `i` is skipped.
#[no_mangle]
pub extern "C" fn equality_skipped(i: u32) -> u32 {
    EQUALITY_SKIPPED.contains(&cases::OPS[i as usize].name) as u32
}

/// 1 when the known-answer check of operation `i` is skipped.
#[no_mangle]
pub extern "C" fn known_skipped(i: u32) -> u32 {
    KNOWN_SKIPPED.contains(&cases::OPS[i as usize].name) as u32
}

/// Runs the equality check of operation `i`: 0 when it passes, 1 when it fails (and records the failure).
#[no_mangle]
pub extern "C" fn run_equality(i: u32) -> u32 {
    match cases::equality::<scalar::F4, Subject>(i as usize) {
        Ok(_) => 0,
        Err(f) => {
            record(1, f.op, f.inputs, f.expected, f.got);
            1
        }
    }
}

/// Runs the known-answer check of operation `i`: 0 when it passes, 1 when it fails (and records the failure).
#[no_mangle]
pub extern "C" fn run_known(i: u32) -> u32 {
    match cases::known::<Subject>(cases::OPS[i as usize].name) {
        Ok(_) => 0,
        Err(f) => {
            record(2, i as usize, f.inputs, f.expected, f.got);
            1
        }
    }
}

/// Runs every check not skipped and returns the number that failed.
#[no_mangle]
pub extern "C" fn run_all() -> u32 {
    let mut failures = 0;
    for i in 0..op_count() {
        if equality_skipped(i) == 0 {
            failures += run_equality(i);
        }
        if known_skipped(i) == 0 {
            failures += run_known(i);
        }
    }
    failures
}

/// Address of the first failure's record ([`FAILURE`]'s 22 words).
#[no_mangle]
pub extern "C" fn failure_ptr() -> *const u32 {
    FAILURE.as_ptr() as *const u32
}
