//! Many lights' shadow rays (`render-core/src/kernels/lights.wgsl`, made from `src/engine/render/manyLights`) in a light's
//! virtual shadow map: the whole tracing kernel's own text, run by naga's evaluator (`kernel_eval`), for a pixel of a floor
//! under a spot light. A graphics driver can still get the same text wrong (K133), which no evaluator shows.

mod kernel_eval;

use kernel_eval::{kernel_text, word, Evaluator};

const TEXT: &str = include_str!("../../render-core/src/kernels/lights.wgsl");
const KERNELS: &str = include_str!("../../render-core/src/kernels/lights.rs");

/// The light, metres above the floor, and how far it reaches.
const HEIGHT: f32 = 3.4;
const RANGE: f32 = 5.0;
const NEAR: f32 = 0.05;
/// The tangent of half its cone.
const TAN: f32 = 0.43;
/// The entries of a map's page table, and one with a page.
const ENTRIES: usize = 21845;
const VALID: u32 = 3 << 16;
const NONE: u32 = u32::MAX;
/// The picture's side, pixels; a sample for every two by two.
const SIDE: usize = 32;
/// Who answers a ray (`SAMPLE_SOURCE`).
const MAP: u32 = 2;
const FIELD: u32 = 3;

fn depth(away: f32) -> f32 {
    RANGE / (RANGE - NEAR) * (1.0 - NEAR / away)
}

/// `words` zeros, and the floats and the whole numbers put into them.
fn block(words: usize, floats: &[(usize, f32)], whole: &[(usize, u32)]) -> Vec<u32> {
    let mut out = vec![0; words];
    for &(at, value) in floats {
        out[at] = value.to_bits();
    }
    for &(at, value) in whole {
        out[at] = value;
    }
    out
}

/// Who answers the ray from the floor `x` metres beside the light's axis, and whether it is blocked, where the map holds
/// a surface `away` metres from the light (`None`: the light has no map). `radius` is the light's; the distance field's
/// clipmaps hold nothing, or nothing but a surface where it is `solid`.
fn traced(x: f32, away: Option<f32>, radius: f32, solid: bool) -> (u32, bool) {
    let mut kernel = Evaluator::new(&kernel_text(KERNELS, TEXT, "TRACE_MAPS_FIELD"));
    let words = |kernel: &Evaluator, name| kernel.words_of(name).expect("a block of the kernel's");
    // x to the right, the world's z to the map's top, down the light's way
    let (side, a, b) = (1.0 / TAN, RANGE / (RANGE - NEAR), -RANGE * NEAR / (RANGE - NEAR));
    let clip = [(0, side), (6, -a), (7, -1.0), (9, side), (14, a * HEIGHT + b), (15, HEIGHT), (24, 2.0 * TAN / 16384.0)];
    kernel.bind("vsmMaps", block(32, &clip, &[(16, 1), (19, 1)]));
    kernel.bind("vsmPageTable", [VALID, NONE].repeat(ENTRIES));
    kernel.bind("vsmLists", vec![0; 80]);
    kernel.bind("vsmItems", vec![0; 2]);
    kernel.bind("vsmTrace", vec![32, 16, 0, 4]);
    let (flags, map) = if away.is_some() { (3, 0) } else { (1, NONE) };
    let light = [(1, HEIGHT), (3, RANGE), (4, 9.0), (5, 9.0), (6, 9.0), (11, radius)];
    kernel.bind("lights", block(24, &light, &[(7, 1), (20, NONE), (21, NONE), (22, flags), (23, map)]));
    kernel.bind("mlVsmFootprintScale", vec![1.0f32.to_bits()]);
    // a camera 6 m over the floor that looks down, x in the picture's middle
    let view = [(0, 1.0), (6, -1.0), (9, 1.0), (12, -x), (14, 6.0), (15, 1.0)];
    let back = [(16, 1.0), (22, 1.0), (25, -1.0), (28, x), (29, 6.0), (31, 1.0)];
    let lens = [(48, SIDE as f32), (49, SIDE as f32), (52, 0.1), (53, 100.0), (54, 0.01), (55, -0.01)];
    let counts = [(60, 2), (61, 2), (64, 1), (65, 5), (70, 1), (71, 2), (72, 32), (73, 6), (76, 16), (77, 16)];
    kernel.bind("params", block(84, &[&view[..], &back, &lens].concat(), &counts));
    kernel.bind("samples", [0, 1.0f32.to_bits()].repeat(SIDE * SIDE / 4));
    kernel.bind("counters", vec![0; words(&kernel, "counters")]);
    kernel.bind("fieldCounters", vec![0; words(&kernel, "fieldCounters")]);
    // (the picture shows the floor and nothing else)
    kernel.bind("screenChain", [6.0f32.to_bits(); 2].repeat(16384));
    let (least, most) = ([(8, -50.0), (9, -50.0), (10, -50.0)], [(12, 50.0), (13, 50.0), (14, 50.0)]);
    let clipmap = [&[(3, 0.1), (11, 10.0), (66, 1000.0)][..], &least, &most].concat();
    let field = block(words(&kernel, "fieldUniforms"), &clipmap, &[(7, 128), (15, 1), (64, 1), (65, 64)]);
    kernel.bind("fieldUniforms", field);
    let stored = depth(away.unwrap_or(HEIGHT));
    kernel.textures(move |read| {
        let [x, z] = match read.binding {
            4 => [6.0, 0.0],
            5 => [0.0, -1.0],
            11 | 12 => [stored, 0.0],
            _ => [if solid { 0.0 } else { 1.0 }, 0.0],
        };
        [x.to_bits(), 0, z.to_bits(), 0]
    });
    // the sample in the middle
    let at = SIDE / 4 * (SIDE / 2) + SIDE / 4;
    kernel.call("main", &[tiled([SIDE / 4; 2], SIDE / 2), 0, 0, 4, 1, 1]);
    let sample = word(kernel.held("samples")[2 * at]);
    (sample >> 24 & 7, sample >> 27 & 1 == 1)
}

/// The item of a dispatch over pixels `side` across that `pixel` is: groups of 8 by 8 (`mlTiled`).
fn tiled(pixel: [usize; 2], side: usize) -> u32 {
    let [x, y] = pixel;
    ((y / 8 * side.div_ceil(8) + x / 8) * 64 + y % 8 * 8 + x % 8) as u32
}

#[test]
fn a_ray_to_a_lamp_is_blocked_by_what_its_map_holds_between() {
    for radius in [0.0, 0.05] {
        for x in [0.0, 0.3, 0.9] {
            let under = traced(x, Some(2.05), radius, false);
            assert_eq!(under, (MAP, true), "{x} m beside the axis, under a ball, a lamp of {radius} m");
            assert_eq!(traced(x, Some(HEIGHT), radius, false), (MAP, false), "{x} m beside the axis, on the bare floor");
        }
    }
}

#[test]
fn a_ray_to_a_lamp_without_a_map_goes_through_the_distance_field() {
    assert_eq!(traced(0.3, None, 0.0, true), (FIELD, true));
    assert_eq!(traced(0.3, None, 0.0, false), (FIELD, false));
}
