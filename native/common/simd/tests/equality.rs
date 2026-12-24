//! The backend-equality harness on the host: every operation of `sse::F4` against `scalar::F4`, bit for bit, on seeded
//! inputs with the edge values (`harness/cases.rs`). The wasm side of the same harness is `wasm-check/` (`test.mjs`).
//!
//! The operations P2b added are `#[ignore]`d until both backends have a body: the tag names the leaves that supply
//! them (L1 = scalar, L3 = sse). Remove the tag, and the `ignore`, once both have merged.
#![cfg(target_arch = "x86_64")]

#[path = "../harness/cases.rs"]
mod cases;

use myco_simd::{scalar, sse};

fn check(name: &str) {
    let op = cases::op_index(name);
    match cases::equality::<scalar::F4, sse::F4>(op) {
        Ok(n) => assert!(n > 1000, "{name}: only {n} cases ran"),
        Err(f) => panic!(
            "{name}: sse differs from scalar\n  a {:08x?}\n  b {:08x?}\n  c {:08x?}\n  scalar {:08x?}\n  sse    {:08x?}",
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
    sub = "P2b-L1+L3",
    div = "P2b-L1+L3",
    abs = "P2b-L1+L3",
    neg = "P2b-L1+L3",
    lt = "P2b-L1+L3",
    le = "P2b-L1+L3",
    or = "P2b-L1+L3",
    andnot = "P2b-L1+L3",
    bitmask = "P2b-L1+L3",
    all = "P2b-L1+L3",
    hmax = "P2b-L1+L3",
    unpack_lo = "P2b-L1+L3",
    unpack_hi = "P2b-L1+L3",
    movelh = "P2b-L1+L3",
    movehl = "P2b-L1+L3",
    dup0 = "P2b-L1+L3",
    dup1 = "P2b-L1+L3",
    dup2 = "P2b-L1+L3",
    dup3 = "P2b-L1+L3",
    from_f64_pair = "P2b-L1+L3",
}
