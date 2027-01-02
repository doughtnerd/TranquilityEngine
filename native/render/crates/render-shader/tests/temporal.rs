//! The temporal anti-aliasing's text (CM4, task D10′; `shaders/temporal/resolve.wgsl`), run on this machine by naga's
//! evaluator (`kernel_eval`) over small pictures, a frame after another: what it makes of an edge and of a thin line, what
//! it keeps of what moved, went or was uncovered, and that it changes nothing of what has nothing to smooth; and what it
//! makes of a picture that is drawn smaller than it is shown.

mod kernel_eval;

use std::rc::Rc;

use kernel_eval::{of_half, to_half, word, Evaluator, Read};
use render_shader::temporal::{COPY, RESOLVE, SOURCE, VIEW_BYTES};

const SIDE: usize = 9;
const MIDDLE: usize = SIDE / 2;
/// The view's corner in its target.
const CORNER: [usize; 2] = [3, 1];
const FAR: f32 = 1000.0;
/// The frames' moves, in pixels: `render_plan::views::jitter_of`'s, y down.
const MOVES: [[f32; 2]; 8] = [
    [0.0, 0.166_667],
    [-0.25, -0.166_667],
    [0.25, 0.388_889],
    [-0.375, 0.055_556],
    [0.125, -0.277_778],
    [-0.125, 0.277_778],
    [0.375, -0.055_556],
    [-0.4375, -0.388_889],
];

/// What a frame's passes left of the view, by its own pixels.
#[derive(Clone)]
struct Frame {
    light: Vec<[f32; 4]>,
    depth: Vec<f32>,
    velocity: Vec<[f32; 2]>,
}

/// What is kept of it, by the pixels shown: the picture, and the depth and the count.
#[derive(Clone)]
struct Kept {
    light: Vec<[f32; 4]>,
    beside: Vec<[f32; 2]>,
    /// How long a thin thing is still kept.
    thin: Vec<f32>,
}

/// The place in a view `side` pixels wide of a pixel of its target, if it is in it.
fn in_view(at: [i64; 2], side: usize) -> Option<usize> {
    let [x, y] = [at[0] - CORNER[0] as i64, at[1] - CORNER[1] as i64];
    let side = side as i64;
    ((0..side).contains(&x) && (0..side).contains(&y)).then(|| (y * side + x) as usize)
}

/// A view's block: a lens of a right angle that stood still, in the frame moved by `by` pixels.
fn block(by: [f32; 2], exposure: f32, goes_on: bool) -> Vec<u32> {
    block_shown(SIDE, by, exposure, goes_on)
}

/// The same, shown `shown` pixels wide.
fn block_shown(shown: usize, by: [f32; 2], exposure: f32, goes_on: bool) -> Vec<u32> {
    let side = SIDE as f32;
    let [x, y] = CORNER.map(|v| v as f32);
    let (across, down) = (2.0 / side, -2.0 / side);
    let first = [-1.0 - x * across, 1.0 - y * down];
    let shown = shown as f32;
    let (across_shown, down_shown) = (2.0 / shown, -2.0 / shown);
    let first_shown = [-1.0 - x * across_shown, 1.0 - y * down_shown];
    let words = [
        [x, y, side, side],
        [by[0], by[1], exposure, f32::from(u8::from(goes_on))],
        [across, down, first[0] - by[0] * across, first[1] - by[1] * down],
        [0.0, 0.0, 1.0, 0.0],
        [across_shown, 0.0, 0.0, 0.0],
        [0.0, down_shown, 0.0, 0.0],
        [first_shown[0], first_shown[1], 1.0, FAR * 0.999],
        [0.0; 4],
        [x, y, shown, shown],
    ];
    words.as_flattened().iter().map(|v| v.to_bits()).collect()
}

/// The size of a target that holds a view `side` pixels wide.
fn size_of(side: usize) -> [u32; 2] {
    [side as u32 + 5, side as u32 + 2]
}

struct Runs {
    module: Evaluator,
    /// How many pixels wide the view is shown.
    shown: usize,
}

impl Runs {
    fn new() -> Runs {
        Runs::shown(SIDE)
    }

    fn shown(shown: usize) -> Runs {
        Runs { module: Evaluator::new(SOURCE), shown }
    }

    fn give(&mut self, frame: &Frame, before: Option<&Kept>, block: Vec<u32>) {
        assert_eq!(block.len() * 4, VIEW_BYTES);
        self.module.bind("view", block);
        let frame = Rc::new(frame.clone());
        // (before the first frame a texture holds anything)
        let side = self.shown;
        let nothing = Kept { light: vec![[f32::MAX; 4]; side * side], beside: vec![[1.0, 16.0]; side * side], thin: vec![0.0; side * side] };
        let before = Rc::new(before.cloned().unwrap_or(nothing));
        self.module.textures(move |read: &Read| {
            let texel = [0, 1].map(|k| i64::from(read.at[k] as i32));
            let wide = if read.binding == 6 { side } else { SIDE };
            let inside = || in_view(texel, wide).unwrap_or_else(|| panic!("read out of the view: {texel:?}"));
            match read.binding {
                2 => frame.light[inside()].map(f32::to_bits),
                3 => [frame.depth[inside()].to_bits(), 0, 0, 0],
                4 => {
                    let [x, y] = frame.velocity[inside()];
                    [x.to_bits(), y.to_bits(), 0, 0]
                }
                5 => {
                    let size = size_of(side);
                    let place = [0, 1].map(|k| f32::from_bits(read.at[k]) * size[k] as f32 - 0.5);
                    let base = place.map(|v| (v + 1e-4).floor());
                    let part = [0, 1].map(|k| (place[k] - base[k]).max(0.0));
                    let mut sum = [0.0; 4];
                    for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                        let share = |k: usize, d: i64| if d == 0 { 1.0 - part[k] } else { part[k] };
                        let weight = share(0, dx) * share(1, dy);
                        if weight > 1e-3 {
                            let at = [base[0] as i64 + dx, base[1] as i64 + dy];
                            let texel = before.light[in_view(at, side).unwrap_or_else(|| panic!("a read past the edge: {at:?}"))];
                            (0..4).for_each(|k| sum[k] += weight * texel[k]);
                        }
                    }
                    sum.map(f32::to_bits)
                }
                6 => {
                    let [depth, frames] = before.beside[inside()];
                    let thin = (before.thin[inside()] * 31.5 + 0.5) as u32;
                    [u32::from(to_half(depth)) | ((frames * 63.0 + 0.5) as u32) << 16 | thin << 26, 0, 0, 0]
                }
                other => panic!("texture {other}"),
            }
        });
        self.module.texture_sizes(move |_, _| size_of(side));
    }

    /// One pixel of the view: its light, and how many frames are in it.
    fn made(&mut self, at: [usize; 2]) -> ([f32; 4], f32) {
        let (light, [frames, _]) = self.made_thin(at);
        (light, frames)
    }

    /// The same, and how long a thin thing there is still kept.
    fn made_thin(&mut self, at: [usize; 2]) -> ([f32; 4], [f32; 2]) {
        let words: Vec<f32> = self
            .module
            .call("made_at", &[(CORNER[0] + at[0]) as u32, (CORNER[1] + at[1]) as u32])
            .iter()
            .map(|&v| f32::from_bits(word(v)))
            .collect();
        ([words[0], words[1], words[2], words[3]], [words[4], words[5]])
    }

    /// The view after `frame`.
    fn resolve(&mut self, frame: &Frame, before: Option<&Kept>, by: [f32; 2], exposure: f32) -> Kept {
        let side = self.shown;
        self.give(frame, before, block_shown(side, by, exposure, before.is_some()));
        let mut kept = Kept { light: Vec::new(), beside: Vec::new(), thin: Vec::new() };
        for at in 0..side * side {
            let (light, [frames, thin]) = self.made_thin([at % side, at / side]);
            kept.thin.push(thin);
            kept.light.push(light);
            let drawn = [at % side, at / side].map(|v| (v as f32 + 0.5) * SIDE as f32 / side as f32);
            let [x, y] = [0, 1].map(|k| ((drawn[k] + by[k]).floor().max(0.0) as usize).min(SIDE - 1));
            let depth = frame.depth[y * SIDE + x];
            kept.beside.push([if depth >= FAR * 0.999 { 60_000.0 } else { depth }, frames]);
        }
        kept
    }
}

/// A frame of `scene`, which gives the light and the depth at a place of the view in pixels, moved by `by`; `motion`: how
/// far all of it moved since the frame before, in pixels.
fn seen(by: [f32; 2], motion: [f32; 2], scene: impl Fn(f32, f32) -> ([f32; 3], f32)) -> Frame {
    let mut frame = Frame { light: Vec::new(), depth: Vec::new(), velocity: Vec::new() };
    for at in 0..SIDE * SIDE {
        let place = [(at % SIDE) as f32 + 0.5 - by[0], (at / SIDE) as f32 + 0.5 - by[1]];
        let ([r, g, b], depth) = scene(place[0], place[1]);
        frame.light.push([r, g, b, 1.0]);
        frame.depth.push(depth);
        frame.velocity.push([-motion[0] / SIDE as f32, motion[1] / SIDE as f32]);
    }
    frame
}

fn close(got: f32, want: f32, by: f32, what: &str) {
    assert!((got - want).abs() <= by, "{what}: {got}, not {want}");
}

#[test]
fn a_picture_of_one_colour_stays_as_it_is() {
    let mut runs = Runs::new();
    let light = [0.8, 0.3, 0.05];
    let mut kept = None;
    for (number, by) in MOVES.into_iter().cycle().take(10).enumerate() {
        let frame = seen(by, [0.0; 2], |_, _| (light, 5.0));
        let now = runs.resolve(&frame, kept.as_ref(), by, 2.0);
        for (at, made) in now.light.iter().enumerate() {
            (0..3).for_each(|k| close(made[k], light[k], 2e-4, &format!("frame {number}, pixel {at}")));
            close(made[3], 1.0, 1e-5, "its alpha");
            close(now.beside[at][1], (number as f32 + 1.0).min(16.0), 1e-3, "the frames");
        }
        kept = Some(now);
    }
}

#[test]
fn an_edge_becomes_the_share_of_the_pixel_it_covers_and_stands_still() {
    let mut runs = Runs::new();
    let edge = MIDDLE as f32 + 0.3;
    let scene = |x: f32, _: f32| if x < edge { ([0.2; 3], 5.0) } else { ([0.02; 3], 9.0) };
    let mut kept = None;
    let mut shown = Vec::new();
    for by in MOVES.into_iter().cycle().take(32) {
        let now = runs.resolve(&seen(by, [0.0; 2], scene), kept.as_ref(), by, 1.0);
        shown.push(now.light[MIDDLE * SIDE + MIDDLE][0]);
        kept = Some(now);
    }
    let last = &shown[24..];
    let mean = last.iter().sum::<f32>() / 8.0;
    // 0.3 of the pixel at 0.2 and the rest at 0.02, more or less: the filter reaches past the pixel
    close(mean, 0.074, 0.02, "the edge");
    let (least, most) = last.iter().fold((f32::MAX, f32::MIN), |(a, b), &v| (a.min(v), b.max(v)));
    assert!(most - least < 0.012, "it goes from {least} to {most}");
    // (each frame alone shows one or the other)
    let alone: Vec<f32> = MOVES.iter().map(|by| scene(MIDDLE as f32 + 0.5 - by[0], 0.0).0[0]).collect();
    assert!(alone.contains(&0.2) && alone.contains(&0.02));
    // and a pixel beside it is its own colour's
    close(kept.unwrap().light[MIDDLE * SIDE + MIDDLE + 2][0], 0.02, 1e-3, "past the edge");
}

#[test]
fn what_moves_is_found_where_it_was() {
    let mut runs = Runs::new();
    // stripes that go a pixel to the right a frame: the mean of what was there would be grey
    let stripes = |x: f32| ([if (x / 3.0).floor() as i64 % 2 == 0 { 0.5 } else { 0.1 }; 3], 5.0);
    let mut kept = None;
    for (number, by) in MOVES.into_iter().cycle().take(12).enumerate() {
        let frame = seen(by, [1.0, 0.0], |x, _| stripes(x - number as f32 + 30.0));
        kept = Some(runs.resolve(&frame, kept.as_ref(), by, 1.0));
    }
    let kept = kept.unwrap();
    for x in 1..SIDE - 1 {
        // (a stripe's middle pixel: its edges are on the pixels')
        if (x as i64 - 11 + 30).rem_euclid(3) == 1 {
            let at = MIDDLE * SIDE + x;
            close(kept.light[at][0], stripes(x as f32 + 0.5 - 11.0 + 30.0).0[0], 0.02, &format!("pixel {x}"));
            close(kept.beside[at][1], 4.0, 0.01, "as few frames as a pixel a frame leaves");
        }
    }
}

/// The moves of a picture shown at `ratio` times the size it is drawn at, y down: as many more places of the sequence.
fn moves(ratio: f32) -> Vec<[f32; 2]> {
    let halton = |base: u32, mut place: u32| {
        let (mut sum, mut step) = (-0.5, 1.0);
        while place > 0 {
            step /= base as f32;
            sum += step * (place % base) as f32;
            place /= base;
        }
        sum
    };
    (1..=(8.0 * ratio * ratio) as u32).map(|place| [halton(2, place), -halton(3, place)]).collect()
}

#[test]
fn a_picture_drawn_smaller_gets_the_edges_of_one_its_own_size() {
    // (18 shown for 9 drawn, and 14)
    for side in [14, 18] {
        let ratio = side as f32 / SIDE as f32;
        let mut runs = Runs::shown(side);
        // a stripe three pixels shown wide, its edges between pixels: among those drawn, one and a half or two
        let (left, right) = (side as f32 / 2.0 - 1.3, side as f32 / 2.0 + 1.7);
        let scene = |x: f32, _: f32| if (left..right).contains(&(x * ratio)) { ([0.2; 3], 5.0) } else { ([0.02; 3], 9.0) };
        let (mut kept, mut shown) = (None, Vec::new());
        let places = moves(ratio);
        for by in places.iter().cycle().take(3 * places.len()) {
            let now: Kept = runs.resolve(&seen(*by, [0.0; 2], scene), kept.as_ref(), *by, 1.0);
            let row = side / 2 * side;
            shown.push((0..side).map(|x| now.light[row + x][0]).collect::<Vec<f32>>());
            kept = Some(now);
        }
        let last = &shown[2 * places.len()..];
        for x in 1..side - 1 {
            let at = |frame: &Vec<f32>| frame[x];
            let mean = last.iter().map(at).sum::<f32>() / last.len() as f32;
            let covered = ((x as f32 + 1.0).min(right) - (x as f32).max(left)).clamp(0.0, 1.0);
            // the filter reaches past the pixel, as that of a picture of its own size does
            close(mean, 0.02 + 0.18 * covered, 0.035, &format!("{side} wide, pixel {x}"));
            let (least, most) = last.iter().map(at).fold((f32::MAX, f32::MIN), |(a, b), v| (a.min(v), b.max(v)));
            assert!(most - least < 0.03, "{side} wide, pixel {x} goes from {least} to {most}");
        }
        let counts = kept.unwrap().beside;
        assert!(counts.iter().all(|[_, samples]| (15.0..=16.0).contains(samples)), "{counts:?}");
    }
}

#[test]
fn a_pixel_counts_the_samples_that_fell_on_it() {
    // over the places a sample falls on a pixel shown once for each that is shown for one drawn
    for side in [14, 18, 27] {
        let ratio = side as f32 / SIDE as f32;
        let mut runs = Runs::shown(side);
        let (mut all, places) = (0.0, moves(ratio));
        for by in &places {
            runs.give(&seen(*by, [0.0; 2], |_, _| ([0.1; 3], 5.0)), None, block_shown(side, *by, 1.0, false));
            let (light, samples) = runs.made([side / 2, side / 2]);
            close(light[0], 0.1, 1e-4, "its light");
            assert!(samples > 0.0 && samples <= 1.0, "{samples}");
            all += samples;
        }
        close(all / 8.0, 1.0, 0.1, &format!("{side} wide"));
    }
}

#[test]
fn what_is_uncovered_begins_again_and_what_went_leaves_nothing() {
    let mut runs = Runs::new();
    let by = MOVES[0];
    let wall = seen(by, [0.0; 2], |_, _| ([0.05; 3], 9.0));
    let full = |light: f32, depth: f32| Kept {
        light: vec![[light, light, light, 1.0]; SIDE * SIDE],
        beside: vec![[depth, 16.0]; SIDE * SIDE], thin: vec![0.0; SIDE * SIDE],
    };
    // a near thing was there: all of it was nearer than the wall
    runs.give(&wall, Some(&full(0.05, 3.0)), block(by, 1.0, true));
    let (light, frames) = runs.made([MIDDLE, MIDDLE]);
    close(light[0], 0.05, 1e-4, "the wall");
    assert_eq!(frames, 1.0, "its frames were another surface's");
    // the same wall: it goes on. And a wall farther off than it is now, which nothing stood before: so too
    for depth in [9.0, 30.0] {
        runs.give(&wall, Some(&full(0.05, depth)), block(by, 1.0, true));
        assert_eq!(runs.made([MIDDLE, MIDDLE]).1, 16.0, "{depth}");
    }
    // a light that went out on it: gone at once, but for the slack, which is about three levels of 255
    runs.give(&wall, Some(&full(4.0, 9.0)), block(by, 1.0, true));
    let (light, _) = runs.made([MIDDLE, MIDDLE]);
    let level = |v: f32| 255.0 * (1.055 * v.powf(1.0 / 2.4) - 0.055);
    assert!(level(light[0]) - level(0.05) < 3.0, "{}", light[0]);
}

#[test]
fn a_mean_in_halves_arrives_at_the_light_and_stays() {
    let mut runs = Runs::new();
    // as the target keeps it, by a device that rounds down
    let held = |v: f32| f32::from_bits(v.to_bits() & !0x1FFF);
    let sky = [0.2, 0.25, 0.31].map(held);
    for part in [0.97, 1.03] {
        let by = MOVES[0];
        let frame = seen(by, [0.0; 2], |_, _| (sky, FAR));
        let mut light = [sky[0] * part, sky[1] * part, sky[2] * part, 1.0];
        for number in 0..140 {
            let before = Kept { light: vec![light; SIDE * SIDE], beside: vec![[60_000.0, 16.0]; SIDE * SIDE], thin: vec![0.0; SIDE * SIDE] };
            let mut words = block(by, 1.0, true);
            words[28] = (number as f32 * 0.618_034).fract().to_bits();
            runs.give(&frame, Some(&before), words);
            runs.module.call(RESOLVE, &[MIDDLE as u32, MIDDLE as u32, 0]);
            light = runs.module.stored()[0].1.map(|word| held(f32::from_bits(word)));
        }
        for k in 0..3 {
            // a step of a half there is 1.2e-4 or 2.4e-4; without the chance it stops some fifteen short
            close(light[k], sky[k], 2.5e-4, &format!("from {part}, {k}"));
        }
        assert_eq!(light[3], 1.0);
    }
}

#[test]
fn a_line_a_pixel_wide_keeps_its_light_and_a_thinner_one_is_steady() {
    let mut runs = Runs::new();
    for (wide, slope, least_kept, steady) in [(1.0, 0.0, 0.75, 1.1), (0.5, 0.5, 0.75, 1.15), (0.3, 0.0, 0.6, 1.2)] {
        let centre = MIDDLE as f32 + 0.62;
        let (light, wall) = (0.25, 0.02);
        let scene = |x: f32, y: f32| {
            let off = (x - centre - slope * (y - MIDDLE as f32 - 0.5)).abs();
            if off < wide / 2.0 { ([light; 3], 5.0) } else { ([wall; 3], 9.0) }
        };
        let (mut kept, mut shown) = (None, Vec::new());
        for by in MOVES.into_iter().cycle().take(40) {
            let now = runs.resolve(&seen(by, [0.0; 2], scene), kept.as_ref(), by, 1.0);
            // all of the line's light across a row
            shown.push((1..SIDE - 1).map(|x| now.light[MIDDLE * SIDE + x][0] - wall).sum::<f32>());
            kept = Some(now);
        }
        let last = &shown[32..];
        let part = last.iter().sum::<f32>() / 8.0 / (wide * (light - wall));
        let (least, most) = last.iter().fold((f32::MAX, f32::MIN), |(a, b), &v| (a.min(v), b.max(v)));
        assert!(part > least_kept && part < 1.1, "{wide} wide: {part} of its light");
        assert!(most <= steady * least + 0.03, "{wide} wide: from {least} to {most}");
    }
}

#[test]
fn a_cut_the_pictures_edge_and_what_is_no_light() {
    let mut runs = Runs::new();
    let by = MOVES[2];
    let grey = seen(by, [0.0; 2], |_, _| ([0.3; 3], 5.0));
    let bright = Kept { light: vec![[0.35, 0.35, 0.35, 1.0]; SIDE * SIDE], beside: vec![[5.0, 16.0]; SIDE * SIDE], thin: vec![0.0; SIDE * SIDE] };
    runs.give(&grey, Some(&bright), block(by, 1.0, false));
    let (light, frames) = runs.made([MIDDLE, MIDDLE]);
    close(light[0], 0.3, 1e-4, "after a cut");
    assert_eq!(frames, 1.0);
    // it came in from the left
    let fast = seen(by, [6.0, 0.0], |_, _| ([0.3; 3], 5.0));
    runs.give(&fast, Some(&bright), block(by, 1.0, true));
    assert_eq!(runs.made([4, MIDDLE]).1, 1.0);
    assert_eq!(runs.made([7, MIDDLE]).1, 4.0);
    // light no half holds, or less than none
    let mut wild = grey.clone();
    wild.light[MIDDLE * SIDE + MIDDLE] = [-4.0, 1e9, 0.3, 1.0];
    runs.give(&wild, Some(&bright), block(by, 1.0, true));
    for at in [[MIDDLE, MIDDLE], [MIDDLE + 1, MIDDLE]] {
        let (light, _) = runs.made(at);
        assert!(light.iter().all(|v| (0.0..=65_000.0).contains(v)), "{light:?}");
    }
}

#[test]
fn nothing_drawn_is_found_by_the_cameras_motion_and_a_mean_does_not_depend_on_the_exposure() {
    let mut runs = Runs::new();
    let by = MOVES[1];
    // behind the World a light that grows from left to right, whose velocity says nothing true
    let sky = seen(by, [5.0, 5.0], |x, _| ([0.1 + 0.02 * x; 3], FAR));
    let mut before = Kept { light: Vec::new(), beside: vec![[60_000.0, 7.0]; SIDE * SIDE], thin: vec![0.0; SIDE * SIDE] };
    before.light = (0..SIDE * SIDE).map(|at| [0.1 + 0.02 * ((at % SIDE) as f32 + 0.5); 4]).collect();
    runs.give(&sky, Some(&before), block(by, 1.0, true));
    let (light, frames) = runs.made([MIDDLE, MIDDLE]);
    close(light[0], 0.1 + 0.02 * (MIDDLE as f32 + 0.5), 2e-3, "the sky");
    close(frames, 8.0, 1e-3, "the frames");
    // a hundredth of the light and a hundred times the exposure: a hundredth of the picture
    let dim = |frame: &Frame| Frame { light: frame.light.iter().map(|l| l.map(|v| v / 100.0)).collect(), ..frame.clone() };
    let dim_before = Kept { light: before.light.iter().map(|l| l.map(|v| v / 100.0)).collect(), ..before.clone() };
    runs.give(&dim(&sky), Some(&dim_before), block(by, 100.0, true));
    close(runs.made([MIDDLE, MIDDLE]).0[0], light[0] / 100.0, 1e-6, "exposed");
}

#[test]
fn a_view_that_is_not_moved_is_stretched() {
    let mut runs = Runs::shown(18);
    let frame = seen([0.0; 2], [0.0; 2], |_, _| ([0.3; 3], 5.0));
    runs.give(&frame, None, block_shown(18, [0.0; 2], 1.0, false));
    // (the texture the sampler reads from is the picture's here)
    runs.module.textures(|read: &Read| {
        assert_eq!(read.binding, 2);
        let size = size_of(SIDE);
        [0, 1].map(|k| (f32::from_bits(read.at[k]) * size[k] as f32).to_bits()).into_iter().chain([0, 0]).collect::<Vec<_>>().try_into().unwrap()
    });
    runs.module.texture_sizes(|_, _| size_of(SIDE));
    for (at, place) in [([0, 0], [0.5, 0.5]), ([7, 4], [3.75, 2.25]), ([17, 17], [8.5, 8.5])] {
        runs.module.call(COPY, &[at[0], at[1], 0]);
        let (to, light) = runs.module.stored()[0];
        assert_eq!(to, [at[0] + CORNER[0] as u32, at[1] + CORNER[1] as u32, 0]);
        (0..2).for_each(|k| close(f32::from_bits(light[k]), place[k] + CORNER[k] as f32, 1e-3, &format!("{at:?}")));
    }
}

#[test]
fn the_entries_write_the_view_and_nothing_past_it() {
    let mut runs = Runs::new();
    let by = MOVES[0];
    let frame = seen(by, [0.0; 2], |x, _| ([0.1 * x.max(0.0); 3], if x > 4.0 { 5.0 } else { FAR }));
    runs.give(&frame, None, block(by, 1.0, false));
    for (entry, at, written) in [(RESOLVE, [8, 8], true), (RESOLVE, [9, 0], false), (COPY, [2, 3], true), (COPY, [0, 9], false)] {
        runs.module.call(entry, &[at[0], at[1], 0]);
        let stored = runs.module.stored();
        if !written {
            assert!(stored.is_empty(), "{entry} {at:?}");
            continue;
        }
        let place = [at[0] + CORNER[0] as u32, at[1] + CORNER[1] as u32, 0];
        assert_eq!((stored[0].0, stored[1].0, stored.len()), (place, place, 2));
        let word = stored[1].1[0];
        let beside = [of_half(word as u16), (word >> 16 & 1023) as f32 / 63.0];
        let own = (at[1] as usize) * SIDE + at[0] as usize;
        if entry == COPY {
            assert_eq!(stored[0].1, frame.light[own].map(f32::to_bits));
            assert_eq!(beside, [0.0, 0.0]);
        } else {
            assert_eq!(beside, [5.0, 1.0]);
            // what is stored is what a half holds
            assert!(stored[0].1.iter().all(|word| word & 0x1FFF == 0), "{:?}", stored[0].1);
        }
    }
}

#[test]
fn a_lamp_thinner_than_a_pixel_drawn_stays_until_it_goes_out() {
    let side = 14;
    let ratio = side as f32 / SIDE as f32;
    let mut runs = Runs::shown(side);
    // three pixels shown wide and one high: two thirds of a pixel drawn, which a third of the frames miss
    let centre = [7.2, 7.1];
    let lamp = |light: f32| move |x: f32, y: f32| {
        let on = (x * ratio - centre[0]).abs() < 1.5 && (y * ratio - centre[1]).abs() < 0.5;
        if on { ([light; 3], 5.0) } else { ([0.02; 3], 9.0) }
    };
    let places = moves(ratio);
    let mut kept: Option<Kept> = None;
    let mut step = |kept: &mut Option<Kept>, frame: usize, light: f32| {
        let by = places[frame % places.len()];
        let now = runs.resolve(&seen(by, [0.0; 2], lamp(light)), kept.as_ref(), by, 1.0);
        let most = now.light.iter().map(|light| light[0]).fold(0.0, f32::max);
        *kept = Some(now);
        most
    };
    let lit: Vec<f32> = (0..40).map(|frame| step(&mut kept, frame, 2.0)).collect();
    let (least, most) = lit[24..].iter().fold((f32::MAX, f32::MIN), |(a, b), &v| (a.min(v), b.max(v)));
    assert!(least > 0.35 && most < 1.25 * least, "from {least} to {most}");
    // it goes out: gone after one turn of the places and a few frames
    let out: Vec<f32> = (40..64).map(|frame| step(&mut kept, frame, 0.02)).collect();
    assert!(out[23] < 0.05, "{out:?}");
    // seen in one frame alone, as a stray ray's light is, it isn't kept
    step(&mut kept, 64, 2.0);
    let stray: Vec<f32> = (65..72).map(|frame| step(&mut kept, frame, 0.02)).collect();
    assert!(stray[2] < 0.05, "{stray:?}");
}
