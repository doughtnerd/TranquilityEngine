//! Hand-computed answers, one backend at a time (`harness/cases.rs`), so a leaf can check its own backend alone:
//! `scalar_known` for `scalar.rs` (P2b-L1) and `sse_known` for `sse.rs` (P2b-L3). The wasm backend's are run by
//! `wasm-check/` (P2b-L2). The operations P2b added are `#[ignore]`d until their body exists: the leaf that fills a
//! backend removes the tags from its module here.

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
    ($backend:ty, $tag:literal) => {
        known_tests! {
            $backend;
            splat, new, load, store, add, mul, min, max, ge, and, select, any, hmin, to_array,
            sub = $tag, div = $tag, abs = $tag, neg = $tag, lt = $tag, le = $tag, or = $tag,
            andnot = $tag, bitmask = $tag, all = $tag, hmax = $tag, unpack_lo = $tag,
            unpack_hi = $tag, movelh = $tag, movehl = $tag, dup0 = $tag, dup1 = $tag, dup2 = $tag,
            dup3 = $tag, from_f64_pair = $tag,
        }
    };
}

mod scalar_known {
    use super::*;
    all_ops!(myco_simd::scalar::F4, "P2b-L1");
}

#[cfg(target_arch = "x86_64")]
mod sse_known {
    use super::*;
    all_ops!(myco_simd::sse::F4, "P2b-L3");
}
