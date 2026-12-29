//! The crossfade's rule between the two sides of a switch (task D14 part 2 of CM3, the fade twins): a static block
//! and the HLOD proxy that stands for its cell, or a row's two levels, are drawn in their batches' fading twins with
//! fades that are each other's negative, and the scene templates' `fade_keeps` then keeps every pixel in exactly one
//! of the two: the two coverages sum to one at every pixel, for every dither index, at every opacity. No renderer
//! drew a cell's side before, so there is no picture to compare with: this is the reference.
//!
//! `fade_keeps` and its two helpers are taken from `geometry.wgsl`'s own text and run with naga's constant evaluator
//! (`kernel_eval/mod.rs`); the fades are made as the host makes them (`src/engine/render/core/frame/hlodRows.ts` for
//! the proxy's row, `staticBlockRows.ts` for the cell's: both from the proxy's opacity `o`, a single-precision number
//! that moves by `1 / fadeFrames` a frame, `src/engine/render/hlod/selection.ts`). The shadow casters' test is the
//! same rule with the still pattern (`geometry_fade.rs`: "the dither is the one the shadow casters fade with").
//!
//! The pattern is of the pixel, not of the surface: a hash of each mesh's rest position (what a hashed cutout uses,
//! K30) could not make two different meshes complementary at a pixel.

mod kernel_eval;

use kernel_eval::{word, Evaluator};

const GEOMETRY: &str = include_str!("../../../shaders/geometry.wgsl");

/// The text of function `name` in the template, to its closing brace.
fn function(name: &str) -> String {
    let start = GEOMETRY.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in geometry.wgsl"));
    format!("{}\n}}\n", GEOMETRY[start..].split("\n}").next().expect("a function ends"))
}

struct Fade(Evaluator);

impl Fade {
    fn new() -> Self {
        Fade(Evaluator::new(&[function("bayer2"), function("bayer4"), function("fade_keeps")].concat()))
    }

    /// Whether the pixel whose corner is (`x`, `y`) is kept at `fade` with the view's dither index `index`.
    fn keeps(&mut self, x: u32, y: u32, fade: f32, index: u32) -> bool {
        let pixel = [(x as f32 + 0.5).to_bits(), (y as f32 + 0.5).to_bits()];
        word(self.0.call("fade_keeps", &[pixel[0], pixel[1], fade.to_bits(), index])[0]) == 1
    }

    /// How many of the 64 pixels of an 8 x 8 square `fade` keeps, and `other` keeps, and both, and neither.
    fn square(&mut self, fade: f32, other: f32, index: u32) -> [u32; 4] {
        let mut count = [0; 4];
        for y in 0..8 {
            for x in 0..8 {
                let (a, b) = (self.keeps(x, y, fade, index), self.keeps(x, y, other, index));
                count[0] += u32::from(a);
                count[1] += u32::from(b);
                count[2] += u32::from(a && b);
                count[3] += u32::from(!a && !b);
            }
        }
        count
    }
}

/// The opacities a proxy passes through fading over `frames` frames, as the selection steps them (single precision,
/// `min(1, o + 1 / frames)`), without the ends.
fn opacities(frames: u32) -> Vec<f32> {
    let step = 1.0 / f64::from(frames);
    let mut out = Vec::new();
    let mut o = 0f32;
    loop {
        o = (f64::from(o) + step).min(1.0) as f32;
        if o >= 1.0 {
            return out;
        }
        out.push(o);
    }
}

/// The two rows' fades for a proxy at opacity `o`: (the proxy's, the cell's). `out`: the proxy dissolves out over the
/// cell coming in; else it dissolves in over the cell going out.
fn rows(o: f32, out: bool) -> (f32, f32) {
    if out {
        (1.0 - o, -(1.0 - o))
    } else {
        (-o, o)
    }
}

#[test]
fn a_cell_and_the_proxy_over_it_keep_every_pixel_exactly_once_at_every_opacity() {
    let mut fade = Fade::new();
    // the tiers' fade lengths and some that divide nothing evenly; 96 puts opacities beside a threshold's half step
    for frames in [1, 3, 8, 20, 30, 96] {
        for o in opacities(frames) {
            for out in [true, false] {
                let (proxy, cell) = rows(o, out);
                let [proxy_kept, cell_kept, both, neither] = fade.square(proxy, cell, 0);
                assert_eq!((both, neither), (0, 0), "{frames} frames, o {o}, out {out}: a pixel twice, or a hole");
                assert_eq!(proxy_kept + cell_kept, 64, "{frames} frames, o {o}, out {out}");
                // each side's share is its opacity to the pattern's sixteenth
                let share = (o * 16.0 + 0.5).floor() as u32 * 4;
                if !out {
                    assert_eq!(proxy_kept, share, "{frames} frames, o {o}: the proxy coming in");
                }
            }
        }
    }
}

#[test]
fn the_two_sides_are_complementary_with_every_dither_index() {
    let mut fade = Fade::new();
    for o in [0.25f32, 0.4, 0.5, 0.8125] {
        for out in [true, false] {
            let (proxy, cell) = rows(o, out);
            let mut kept = [[0u32; 8]; 8];
            for index in 0..16 {
                let [_, _, both, neither] = fade.square(proxy, cell, index);
                assert_eq!((both, neither), (0, 0), "o {o}, out {out}, index {index}");
                for (y, row) in kept.iter_mut().enumerate() {
                    for (x, count) in row.iter_mut().enumerate() {
                        *count += u32::from(fade.keeps(x as u32, y as u32, proxy, index));
                    }
                }
            }
            // over the sixteen indices a temporal resolve averages, every pixel has the proxy its share of the frames
            let share = if out { 16 - ((1.0 - o) * 16.0 + 0.5).floor() as u32 } else { (o * 16.0 + 0.5).floor() as u32 };
            assert!(kept.iter().flatten().all(|&count| count == share), "o {o}, out {out}: {kept:?}");
        }
    }
}

#[test]
fn nothing_pops_at_either_end() {
    let mut fade = Fade::new();
    for frames in [3, 8, 20, 30, 96] {
        let steps = opacities(frames);
        let (first, last) = (steps[0], steps[steps.len() - 1]);
        for index in [0, 5, 15] {
            // The proxy goes out over a cell coming in. Before: the proxy whole (fade 0) and the cell listed with no
            // pixel kept (the host's HIDDEN, -1e-6). After: the proxy hidden and the cell whole (fade 0).
            assert_eq!(fade.square(0.0, -1e-6, index), [64, 0, 0, 0], "before, index {index}");
            // its last step, the opacity `first`, differs from what follows (the cell alone, whole) by at most the
            // pixels of one sixteenth, and from the frame before it by no more
            let (proxy, cell) = rows(first, true);
            let [proxy_kept, cell_kept, ..] = fade.square(proxy, cell, index);
            assert!(proxy_kept <= 4 * (16 / frames).max(1), "{frames} frames: the proxy's last step keeps {proxy_kept}");
            assert_eq!(proxy_kept + cell_kept, 64);
            // and its first step, the opacity `last`, from the proxy whole
            let (proxy, cell) = rows(last, true);
            let [proxy_kept, cell_kept, ..] = fade.square(proxy, cell, index);
            assert!(cell_kept <= 4 * (16 / frames).max(1), "{frames} frames: the cell's first step keeps {cell_kept}");
            assert_eq!(proxy_kept + cell_kept, 64);
            // The proxy comes in over a cell going out: the same two ends, the other way round.
            let (proxy, cell) = rows(first, false);
            let [proxy_kept, cell_kept, ..] = fade.square(proxy, cell, index);
            assert!(proxy_kept <= 4 * (16 / frames).max(1), "{frames} frames: the proxy's first step keeps {proxy_kept}");
            assert_eq!(proxy_kept + cell_kept, 64);
            let (proxy, cell) = rows(last, false);
            let [proxy_kept, cell_kept, ..] = fade.square(proxy, cell, index);
            assert!(cell_kept <= 4 * (16 / frames).max(1), "{frames} frames: the cell's last step keeps {cell_kept}");
            assert_eq!(proxy_kept + cell_kept, 64);
        }
    }
    // a fade of 0 is whole on either side
    assert_eq!(fade.square(0.0, -0.0, 0), [64, 64, 64, 0]);
}

#[test]
fn a_cells_share_made_from_its_own_number_would_not_always_be_the_proxys_complement() {
    // Why the host negates the proxy's row and does not use the selection's `cellFade` (1 - o, single precision) for
    // the side going out: `1 - (1 - o)` is not `o` in every bit, and beside a threshold's half step the two round
    // apart, which would draw a sixteenth of the pixels twice or not at all for a frame.
    let mut apart = None;
    for frames in [96u32, 160, 224] {
        for o in opacities(frames) {
            let cell_fade = 1.0 - o;
            let from_cell = 1.0 - cell_fade;
            let threshold = |fade: f32| (fade.abs() * 16.0 + 0.5).floor();
            if threshold(from_cell) != threshold(o) {
                apart = Some((frames, o, from_cell));
            }
        }
    }
    let (frames, o, from_cell) = apart.expect("an opacity whose two forms round apart");
    let mut fade = Fade::new();
    let [_, _, both, neither] = fade.square(-o, from_cell, 0);
    assert_ne!((both, neither), (0, 0), "{frames} frames, o {o}: the two forms differ in the picture");
    // the host's form, at the same opacity
    let (proxy, cell) = rows(o, false);
    let [_, _, both, neither] = fade.square(proxy, cell, 0);
    assert_eq!((both, neither), (0, 0));
}
