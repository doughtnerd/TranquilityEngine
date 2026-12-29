//! The instance cull's WGSL answers what its CPU twin answers (task K27): the test's functions of
//! `shaders/kinds/instance_cull.wgsl` run with naga's constant evaluator (`kernel_eval/mod.rs`) on the inputs of
//! render-core's `kernel_vectors_instance_cull.rs`, whose file holds the twin's answers.
//!
//! Not run: the two entry points, `cull` and `spread`, which count with atomics.

mod kernel_eval;

use kernel_eval::{agree, cases};

const KERNEL: &str = include_str!("../../../shaders/kinds/instance_cull.wgsl");
const VECTORS: &str = include_str!("../../render-core/tests/kernel_cases/instance_cull.txt");

#[test]
fn the_kernels_functions_answer_what_the_twins_do() {
    // `metres` is one product, one sum and one quotient, in the twin's order and in f32 on both sides: the same bits.
    // The others answer a bool or an integer.
    let asked = agree(KERNEL, &cases(VECTORS), |_| (0.0, 0.0));
    let functions: Vec<&str> = asked.keys().map(String::as_str).collect();
    assert_eq!(
        functions,
        ["hidden", "metres", "pyramid_extent", "pyramid_levels", "pyramid_start", "tests_pyramid"]
    );
    assert!(asked["hidden"] >= 200, "{asked:?}");
}
