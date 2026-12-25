//! Hand-computed answers, one backend at a time (`harness/cases.rs`), so a leaf can check its own backend alone:
//! `scalar_known` for `scalar.rs` (P2b-L1), `sse_known` for `sse.rs` (P2b-L3) and `neon_known` for `neon.rs` (C14,
//! aarch64 only). The wasm backend's are run by
//! `wasm-check/`. A case can carry `= "reason"` to be ignored while its operation has no body.

#[path = "../harness/cases.rs"]
mod cases;

macro_rules! known_tests {
    ($backend:ty; $($name:ident $(= $tag:literal)?),* $(,)?) => {
        $(
            #[test]
            $(#[ignore = $tag])?
            fn $name() {
                match cases::known::<$backend>(stringify!($name)) {
                    Ok(_) => {}
                    Err(f) => panic!(
                        "{}: wrong answer\n  a {:08x?}\n  b {:08x?}\n  c {:08x?}\n  expected {:08x?}\n  got      {:08x?}",
                        stringify!($name), f.inputs[0], f.inputs[1], f.inputs[2], f.expected, f.got
                    ),
                }
            }
        )*
    };
}

macro_rules! all_ops {
    ($backend:ty) => {
        known_tests! {
            $backend;
            splat, new, load, store, add, mul, min, max, ge, and, select, any, hmin, to_array,
            sub, div, abs, neg, lt, le, or,
            andnot, bitmask, all, hmax, unpack_lo,
            unpack_hi, movelh, movehl, dup0, dup1, dup2,
            dup3, from_f64_pair,
        }
    };
}

mod scalar_known {
    use super::*;
    all_ops!(myco_simd::scalar::F4);
}

#[cfg(target_arch = "x86_64")]
mod sse_known {
    use super::*;
    all_ops!(myco_simd::sse::F4);
}

/// `neon.rs` (task C14), on an aarch64 host.
#[cfg(target_arch = "aarch64")]
mod neon_known {
    use super::*;
    all_ops!(myco_simd::neon::F4);
}
