//! What the instance cull's twin answers, for render-shader's `kernels_instance_cull.rs` to hold the WGSL to (task K27;
//! `kernel_cases/mod.rs` says how). The boxes, walls and views are those of `instance_cull_twin.rs`, whose tests say
//! what each is for; then a grid of boxes over a pyramid of an odd size with something different in every texel.

mod kernel_cases;

use kernel_cases::{bits, Vectors};
use render_core::clusters::layout::{pyramid_extent, pyramid_levels, pyramid_start, pyramid_texels};
use render_core::clusters::twin::pyramid_build;
use render_core::instance_cull::layout::*;
use render_core::instance_cull::twin;

const NEAR: f32 = 0.1;
const FAR: f32 = 100.0;
type Block = [u32; VIEW_WORDS];

/// A camera at the origin looking along +Z, 90° across both axes, or the same one unit to each edge.
fn clip(orthographic: bool) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    if orthographic {
        m[10] = 1.0 / (FAR - NEAR);
        m[14] = -NEAR / (FAR - NEAR);
        m[15] = 1.0;
    } else {
        m[10] = FAR / (FAR - NEAR);
        m[11] = 1.0;
        m[14] = -FAR * NEAR / (FAR - NEAR);
    }
    m
}

fn depth(clip: &[f32; 16], metres: f32) -> f32 {
    (clip[10] * metres + clip[14]) / (clip[11] * metres + clip[15])
}

/// The block of a view that tests a pyramid of a `size` depth whose first texel is `first`.
fn view(orthographic: bool, size: [u32; 2], first: u32) -> Block {
    let mut block = [0u32; VIEW_WORDS];
    block[VIEW_CLIP..VIEW_CLIP + 16].copy_from_slice(&bits(&clip(orthographic)));
    block[VIEW_FLAGS] = VIEW_TESTS | if orthographic { VIEW_ORTHOGRAPHIC } else { 0 };
    block[VIEW_PYRAMID_WIDTH] = size[0];
    block[VIEW_PYRAMID_HEIGHT] = size[1];
    block[VIEW_PYRAMID_FIRST] = first;
    block[VIEW_PYRAMID_TOP] = first + pyramid_texels(size[0], size[1]) - 1;
    block[VIEW_NEAR] = NEAR.to_bits();
    let (a, b) = if orthographic {
        (FAR - NEAR, NEAR)
    } else {
        (1.0 / FAR - 1.0 / NEAR, 1.0 / NEAR)
    };
    block[VIEW_UNPROJECT_A] = a.to_bits();
    block[VIEW_UNPROJECT_B] = b.to_bits();
    block
}

const SIZE: [u32; 2] = [64, 32];

/// `first` texels of another view, then a wall across the whole picture `metres` away.
fn wall(orthographic: bool, first: u32, metres: f32) -> Vec<f32> {
    let mut pyramid = vec![0.5; first as usize];
    pyramid.resize((first + pyramid_texels(SIZE[0], SIZE[1])) as usize, depth(&clip(orthographic), metres));
    pyramid
}

fn cube(at: [f32; 3], half: f32) -> ([f32; 3], [f32; 3]) {
    (at.map(|v| v - half), at.map(|v| v + half))
}

/// A case: the view and the pyramid bound, whether the view tests, and each box's answer. How many are hidden.
fn boxes(out: &mut Vectors, name: &str, block: &Block, pyramid: &[f32], boxes: &[([f32; 3], [f32; 3])]) -> usize {
    out.case(name);
    out.bind("view", block);
    out.bind("pyramid", &bits(pyramid));
    out.call("tests_pyramid", &[], &[u32::from(twin::tests(block, pyramid))]);
    let mut hidden = 0;
    for &(lo, hi) in boxes {
        let answer = twin::hidden(block, lo, hi, pyramid);
        hidden += usize::from(answer);
        out.call("hidden", &bits(&[lo, hi].concat()), &[u32::from(answer)]);
    }
    hidden
}

#[test]
fn the_file_holds_what_the_twin_answers() {
    let mut out = Vectors::new("the instance cull");

    for orthographic in [false, true] {
        let what = if orthographic { "orthographic" } else { "perspective" };
        let block = view(orthographic, SIZE, 7);
        out.case(&format!("{what}: a texel's metres"));
        out.bind("view", &block);
        for metres in [0.1, 0.5, 3.0, 10.0, 60.0, 100.0] {
            let depth = depth(&clip(orthographic), metres);
            out.call("metres", &bits(&[depth]), &bits(&[twin::metres(&block, depth)]));
        }
        let of_wall = [
            cube([0.0, 0.0, 20.0], 0.5),
            cube([0.0, 0.0, 5.0], 0.5),
            cube([0.0, 0.0, 10.0], 0.5),
            ([-0.5, -0.5, 10.04], [0.5, 0.5, 11.0]),
        ];
        let hidden = boxes(&mut out, &format!("{what}: a wall"), &block, &wall(orthographic, 7, 10.0), &of_wall);
        assert_eq!(hidden, 1);
    }

    let block = view(false, SIZE, 0);
    let mut pyramid = wall(false, 0, 10.0);
    for level in 0..pyramid_levels(SIZE[0], SIZE[1]) {
        let [width, height] = SIZE.map(|size| pyramid_extent(size, level));
        let start = pyramid_start(SIZE[0], SIZE[1], level);
        pyramid[(start + (height / 2) * width + width / 2) as usize] = 1.0;
    }
    let of_hole = [cube([0.3, -0.3, 20.0], 1.0), cube([-12.0, 8.0, 20.0], 0.5)];
    assert_eq!(boxes(&mut out, "a hole in the wall", &block, &pyramid, &of_hole), 1);

    // a deep box over or under the middle, whose near corners alone reach the open row
    for (row, name) in [(8, "above"), (23, "below")] {
        let open = |pixel: u32| if pixel / SIZE[0] == row { 1.0 } else { depth(&clip(false), 10.0) };
        let drawn: Vec<f32> = (0..SIZE[0] * SIZE[1]).map(open).collect();
        let mut pyramid = Vec::new();
        pyramid_build(&drawn, SIZE[0], SIZE[1], &mut pyramid);
        let deep = [([-1.0, 4.0, 20.0], [1.0, 10.0, 60.0]), ([-1.0, -10.0, 20.0], [1.0, -4.0, 60.0])];
        assert_eq!(boxes(&mut out, &format!("an open row {name} the middle"), &block, &pyramid, &deep), 1);
    }

    let pyramid = wall(false, 0, 10.0);
    let edges = [
        ([15.0, -1.0, 19.5], [17.0, 1.0, 20.5]),
        ([18.0, -1.0, 19.5], [21.0, 1.0, 20.5]),
        ([-21.0, -1.0, 19.5], [-18.0, 1.0, 20.5]),
        ([-1.0, 18.0, 19.5], [1.0, 21.0, 20.5]),
        ([-1.0, -21.0, 19.5], [1.0, -18.0, 20.5]),
        ([-1.0, -1.0, -1.0], [1.0, 1.0, 21.0]),
        ([-1.0, -1.0, -21.0], [1.0, 1.0, -19.0]),
    ];
    assert_eq!(boxes(&mut out, "the picture's edges and the camera's plane", &block, &pyramid, &edges), 1);

    let middle = cube([0.0, 0.0, 20.0], 0.5);
    let far = cube([0.0, 0.0, 40.0], 0.5);
    for (metres, grow, hidden) in [(10.0, 0.0, 3), (10.0, 3.0, 2), (30.0, 3.0, 1), (30.0, 9.6, 0)] {
        let mut block = block;
        block[VIEW_GROW] = f32::to_bits(grow);
        let name = format!("the eye moved {grow} m, a wall {metres} m away");
        assert_eq!(boxes(&mut out, &name, &block, &wall(false, 0, metres), &[edges[0], middle, far]), hidden);
    }
    let mut shifted = block;
    shifted[VIEW_SHIFT..VIEW_SHIFT + 3].copy_from_slice(&bits(&[0.0, 0.0, 100.0]));
    let of_shift = [cube([0.0, 0.0, -80.0], 0.5), cube([0.0, 0.0, -95.0], 0.5)];
    assert_eq!(boxes(&mut out, "the origin moved 100 m", &shifted, &pyramid, &of_shift), 1);

    // the views that test nothing
    boxes(&mut out, "a pyramid never written", &block, &vec![0.0; pyramid.len()], &[]);
    let without = |change: &dyn Fn(&mut Block)| {
        let mut block = block;
        change(&mut block);
        assert!(!twin::tests(&block, &pyramid));
        block
    };
    boxes(&mut out, "a view that does not ask", &without(&|b| b[VIEW_FLAGS] &= !VIEW_TESTS), &pyramid, &[]);
    boxes(&mut out, "a view with no width", &without(&|b| b[VIEW_PYRAMID_WIDTH] = 0), &pyramid, &[]);
    boxes(&mut out, "a view with no height", &without(&|b| b[VIEW_PYRAMID_HEIGHT] = 0), &pyramid, &[]);

    // a pyramid of an odd size with its own distance in every pixel, near walls and holes among them; boxes of many
    // sizes over it, grown and shifted, so every level is read and every part of the test decides some of them
    let size = [37u32, 19u32];
    for orthographic in [false, true] {
        let clip = clip(orthographic);
        let metres = |pixel: u32| if pixel % 97 == 0 { 90.0 } else { 6.0 + (pixel * 7 % 23) as f32 * 0.25 };
        let drawn: Vec<f32> = (0..size[0] * size[1]).map(|pixel| depth(&clip, metres(pixel))).collect();
        let mut pyramid = Vec::new();
        pyramid_build(&drawn, size[0], size[1], &mut pyramid);
        let mut block = view(orthographic, size, 0);
        block[VIEW_GROW] = 0.0625f32.to_bits();
        block[VIEW_SHIFT..VIEW_SHIFT + 3].copy_from_slice(&bits(&[0.05, -0.03, 0.5]));
        let mut asked = Vec::new();
        for k in 0..96u32 {
            let away = [6.5, 9.0, 12.5, 14.0, 30.0, 95.0][k as usize % 6];
            let across = if orthographic { 1.0 } else { away };
            let part = |step: u32, of: u32| (k * step % of) as f32 / of as f32 * 1.9 - 0.95;
            let half = [0.01, 0.04, 0.12, 0.4][k as usize / 6 % 4];
            let lo = [(part(5, 17) - half) * across, (part(7, 13) - half) * across, away];
            // (every third one deep: its far corners are elsewhere in the picture)
            let deep = if k % 3 == 0 { 20.0 } else { 0.5 };
            let hi = [(part(5, 17) + half) * across, (part(7, 13) + half) * across, away + deep];
            asked.push((lo, hi));
        }
        let what = if orthographic { "orthographic" } else { "perspective" };
        let hidden = boxes(&mut out, &format!("{what}: a pyramid of an odd size"), &block, &pyramid, &asked);
        assert!((16..=80).contains(&hidden), "{what}: {hidden} of 96 boxes are hidden");
    }

    out.case("a pyramid's levels");
    for (width, height) in [(1, 1), (2, 2), (3, 1), (5, 3), (64, 32), (37, 19), (1920, 1080), (8191, 3)] {
        let levels = pyramid_levels(width, height);
        out.call("pyramid_levels", &[width, height], &[levels]);
        for level in 0..=levels {
            out.call("pyramid_extent", &[width, level], &[pyramid_extent(width, level)]);
            out.call("pyramid_start", &[width, height, level], &[pyramid_start(width, height, level)]);
        }
    }
    out.hold("instance_cull.txt");
}
