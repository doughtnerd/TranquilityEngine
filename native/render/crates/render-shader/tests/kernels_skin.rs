//! The skin kernel's WGSL answers what its CPU twin answers (task K27): `shaders/kinds/skin.wgsl`'s entry point run a
//! thread at a time with naga's constant evaluator (`kernel_eval/mod.rs`) on the inputs of render-core's
//! `kernel_vectors_skin.rs`, whose file holds what the twin leaves in the two output buffers. The kernel has no atomic
//! and reads no texture, so all of it runs: the morphs, the weights' normalising, the position, the normal and the
//! tangent, the frame before's position, and every early return.

mod kernel_eval;

use kernel_eval::{agree, cases};

const KERNEL: &str = include_str!("../../../shaders/kinds/skin.wgsl");
const VECTORS: &str = include_str!("../../render-core/tests/kernel_cases/skin.txt");

#[test]
fn the_kernel_leaves_what_the_twin_does() {
    // The twin adds and multiplies in the kernel's order, in f32 as the kernel does: the same bits.
    let cases = cases(VECTORS);
    let asked = agree(KERNEL, &cases, |_| (0.0, 0.0));
    assert!(asked["skin"] >= 100, "{asked:?}");
    // what the calls leave is in the file for every case
    assert!(cases.iter().all(|case| case.asked.last().is_some_and(|last| last.after.len() == 2)));
}

/// The kernel's helper a thread calls with whatever a blend came to: a length too small to divide by keeps the
/// vector (a zero normal stays zero, and is not a number divided by zero). Worked by hand.
#[test]
fn a_vector_of_no_length_is_kept_and_any_other_is_a_unit() {
    let mut module = kernel_eval::Evaluator::new(KERNEL);
    for (given, unit) in [
        ([0.0f32, 0.0, 0.0], [0.0f32, 0.0, 0.0]),
        ([1e-30, 0.0, 0.0], [1e-30, 0.0, 0.0]),
        ([3.0, 0.0, -4.0], [0.6, 0.0, -0.8]),
        ([0.0, 1e-10, 0.0], [0.0, 1.0, 0.0]),
    ] {
        let got = module.call("skin_unit", &given.map(f32::to_bits)).into_iter().map(kernel_eval::word);
        for (got, want) in got.map(f32::from_bits).zip(unit) {
            assert!((got - want).abs() <= want.abs() * 1e-6, "{given:?}: {got} for {want}");
        }
    }
}
