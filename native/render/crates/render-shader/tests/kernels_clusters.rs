//! The clusters' WGSL answers what its CPU twin answers (task K27): the functions of `shaders/kinds/clusters_*.wgsl`
//! and `pyramid.wgsl` run with naga's constant evaluator (`kernel_eval/mod.rs`) on the inputs of render-core's
//! `kernel_vectors_clusters.rs`, whose files hold the twin's answers. The texts are joined as render-core's
//! `clusters::kernels` joins them (`clusters_wgsl.rs` there holds them to the layout's constants).
//!
//! **Every float is held to the twin's bits**: each function is written from the twin's line for line, both work in
//! f32, and naga adds a dot product's and a matrix product's terms in the twin's order. A kernel whose terms are
//! put in another order on purpose may differ in the last place: give its function a few units there, never more.
//!
//! Not run: the entry points that count with `atomicAdd` (`walk`, `cut`, `scatter` and the late phase's) with what
//! they call (`reserve`, `push_group`, `walk_from`, `cut_item`), and the pyramid's first level, which reads a texture.

mod kernel_eval;

use kernel_eval::{agree, cases, Case, Tally};
use render_shader::{compose, Define};

const RECORDS: &str = include_str!("../../../shaders/kinds/clusters_records.wgsl");
const TESTS: &str = include_str!("../../../shaders/kinds/clusters_tests.wgsl");
const WALK: &str = include_str!("../../../shaders/kinds/clusters_walk.wgsl");
const CUT: &str = include_str!("../../../shaders/kinds/clusters_cut.wgsl");
const BIN: &str = include_str!("../../../shaders/kinds/clusters_bin.wgsl");
const PYRAMID: &str = include_str!("../../../shaders/kinds/pyramid.wgsl");
const PULL: &str = include_str!("../../../shaders/kinds/clusters_pull.wgsl");

macro_rules! vectors {
    ($file:literal) => {
        cases(include_str!(concat!("../../render-core/tests/kernel_cases/", $file)))
    };
}

fn exact(_: &str) -> (f64, f32) {
    (0.0, 0.0)
}

fn functions(asked: &Tally) -> Vec<&str> {
    asked.keys().map(String::as_str).collect()
}

/// `cases` with only what they ask of the functions `keep` takes, and only the buffers `binds` names.
fn only(cases: &[Case], keep: impl Fn(&str) -> bool, binds: &[&str]) -> Vec<Case> {
    let mut cases = cases.to_vec();
    for case in &mut cases {
        case.asked.retain(|asked| keep(&asked.function));
        case.bound.retain(|(name, _)| binds.contains(&name.as_str()));
    }
    cases
}

#[test]
fn the_tests_of_planes_size_and_error_answer_what_the_twins_do() {
    let vectors = vectors!("clusters_cut.txt");
    let asked = agree(&[RECORDS, TESTS, CUT].concat(), &vectors, exact);
    assert_eq!(
        functions(&asked),
        [
            "big_enough",
            "bin_of",
            "error_pixels",
            "imperceptible",
            "in_planes",
            "local_distance",
            "metres",
            "to_world",
            "wants_finer"
        ]
    );
    // the scatter's module has a `bin_of` of its own
    let asked = agree(&[RECORDS, BIN].concat(), &only(&vectors, |f| f == "bin_of", &["view", "instances", "bin_map"]), exact);
    assert_eq!(functions(&asked), ["bin_of"]);
}

#[test]
fn the_test_against_the_pyramid_answers_what_the_twins_does() {
    let vectors = vectors!("clusters_occlusion.txt");
    let asked = agree(&[RECORDS, TESTS, CUT].concat(), &vectors, exact);
    assert_eq!(
        functions(&asked),
        [
            "is_late",
            "occluded",
            "pyramid_extent",
            "pyramid_levels",
            "pyramid_start",
            "seen_world",
            "tests_occlusion"
        ]
    );
    assert!(asked["occluded"] >= 300, "{asked:?}");
}

#[test]
fn a_view_takes_the_instances_the_twin_says_it_does() {
    let vectors = vectors!("clusters_takes.txt");
    let asked = agree(&[RECORDS, TESTS, WALK].concat(), &vectors, exact);
    assert_eq!(functions(&asked), ["takes"]);
    assert_eq!(asked["takes"], 384);
}

#[test]
fn an_instance_is_still_when_the_twin_says_so() {
    let mut vectors = vectors!("clusters_still.txt");
    vectors.retain(|case| !case.name.starts_with("differs"));
    assert_eq!(vectors.len(), 17);
    agree(&[RECORDS, TESTS, WALK].concat(), &vectors, exact);
}

#[test]
fn a_zero_that_changed_its_sign_is_the_same_place_to_both() {
    let mut vectors = vectors!("clusters_still.txt");
    vectors.retain(|case| case.name.starts_with("differs"));
    assert_eq!(vectors.len(), 1);
    agree(&[RECORDS, TESTS, WALK].concat(), &vectors, exact);
}

#[test]
fn the_bins_get_the_twins_starts_and_arguments() {
    let vectors = vectors!("clusters_bin.txt");
    let asked = agree(&[RECORDS, BIN].concat(), &vectors, exact);
    assert_eq!(asked["prefix"], 3);
    assert!(vectors.iter().all(|case| case.asked[0].after.len() == 3));
}

#[test]
fn the_pyramids_levels_above_the_first_are_the_twins() {
    let vectors = vectors!("pyramid.txt");
    let asked = agree(PYRAMID, &vectors, exact);
    assert_eq!(functions(&asked), ["level1", "level2", "level3", "level4", "level5"]);
    assert!(vectors.iter().all(|case| case.asked.last().is_some_and(|last| last.after.len() == 1)));
    // the kind's module has its own three functions of a pyramid's levels
    let levels = only(&vectors!("clusters_occlusion.txt"), |f| f.starts_with("pyramid_"), &[]);
    let asked = agree(PYRAMID, &levels, exact);
    assert_eq!(functions(&asked), ["pyramid_extent", "pyramid_levels", "pyramid_start"]);
}

#[test]
fn a_corner_is_pulled_as_the_twin_pulls_it() {
    let vectors = vectors!("clusters_pull.txt");
    for (which, defines) in [
        ("plain", &[][..]),
        ("coloured", &[Define::on("VERTEX_COLOR")][..]),
        ("lightmapped", &[Define::on("UV2")][..]),
    ] {
        let text = compose("clusters_pull.wgsl", PULL, defines, &render_shader::NoIncludes)
            .unwrap_or_else(|e| panic!("{e}"))
            .into_text();
        let mut vectors = vectors.clone();
        vectors.retain(|case| case.name.starts_with(which));
        let asked = agree(&text, &vectors, exact);
        assert_eq!(asked["cluster_pull"], 70, "{which}: {asked:?}");
        assert_eq!(asked.contains_key("cluster_octahedral"), which == "plain");
    }
}
