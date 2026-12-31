//! Many lights' temporal filter (`render-core/src/kernels/lights.wgsl`, made from `src/engine/render/manyLights`) over a
//! still picture (K107). The kernel's own text is run, a pixel at a time, by naga's evaluator (`kernel_eval`), frame after
//! frame, on lighting sampled at random: what it keeps must come to the samples' mean, whatever stands beside the pixel,
//! and must still follow a change. The sampling before it, and whole pictures, are the engine's own tests'
//! (`src/engine/render/manyLights/stillPicture.test.ts`).

mod kernel_eval;

use std::collections::HashMap;

use kernel_eval::{of_half, to_half, word, Evaluator};

const TEXT: &str = include_str!("../../render-core/src/kernels/lights.wgsl");
const KERNELS: &str = include_str!("../../render-core/src/kernels/lights.rs");

/// The text of the kernel the constant `name` is: the parts of the module's text that it lists.
fn text_of(name: &str) -> String {
    let (_, kernel) = KERNELS.split_once(&format!("pub const {name}: Kernel")).expect("the kernel");
    let (_, parts) = kernel.split_once("parts: &[").expect("its parts");
    let (parts, _) = parts.split_once("]],").expect("their end");
    let mut ends = parts.split(|c: char| !c.is_ascii_digit()).filter(|n| !n.is_empty()).map(|n| n.parse().unwrap());
    let mut text = String::new();
    while let Some(from) = ends.next() {
        text.push_str(&TEXT[from..ends.next().expect("a part's end")]);
    }
    text
}

const WIDTH: usize = 16;
const HEIGHT: usize = 12;
/// A post one pixel wide stands in front of the wall.
const POST: usize = 8;
const FAR: f32 = 100.0;

fn depth(x: usize) -> f32 {
    if x == POST { 4.0 } else { 5.0 }
}

/// The frame's parameters: a camera at the world's origin that looks along Z, in the order `MlParams` has them.
fn params(frame: u32, cut: bool) -> Vec<u32> {
    let identity = |i: usize| f32::from(i % 5 == 0);
    // (last frame's clip w is the depth)
    let clip = |i: usize| if i == 11 { 1.0 } else if i == 15 { 0.0 } else { identity(i) };
    let size = [WIDTH as f32, HEIGHT as f32];
    let mut floats: Vec<f32> = (0..16).chain(0..16).map(identity).chain((0..16).map(clip)).collect();
    floats.extend([size[0], size[1], 1.0 / size[0], 1.0 / size[1], 0.1, FAR, 1.0, 1.0, 0.0, 0.0, 1.0, 0.001]);
    let mut words: Vec<u32> = floats.into_iter().map(f32::to_bits).collect();
    let [w, h] = [WIDTH as u32, HEIGHT as u32];
    words.extend([1, 1, 1, 1, 2, frame, 1, 64, 16, 16, 4, 2, 16, 6, u32::from(cut), 2, w / 2, h / 2]);
    words.extend(size.map(f32::to_bits));
    words
}

/// Numbers in [0, 1), the same each run.
struct Dice(u32);
impl Dice {
    fn roll(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        (self.0 >> 8) as f32 / 16_777_216.0
    }
}

/// A frame's lighting as the shading writes it. On the wall two equal lights are sampled, and the samples of a 2 × 2 cell
/// are shared by whichever of the pixels round it take that cell's: a cell gives a pixel more or less than the light it
/// has, 1 in the mean, by up to 1.5 times `spread` (0.87 of it is one frame's deviation). The post is lit by one light,
/// which sampling gives exactly.
fn lighting(dice: &mut Dice, spread: f32) -> Vec<u32> {
    let mut cell = || 1.0 + spread * if dice.roll() < 0.25 { 1.5 } else { -0.5 };
    let cells: Vec<f32> = (0..(WIDTH / 2 + 2) * (HEIGHT / 2 + 2)).map(|_| cell()).collect();
    let mut raw = Vec::new();
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            let mut cell = |at: usize| (at + 1) / 2 + usize::from(dice.roll() < if at % 2 == 0 { 0.75 } else { 0.25 });
            let sampled = cells[cell(y) * (WIDTH / 2 + 2) + cell(x)];
            raw.extend(texel(if x == POST { 6.0 } else { sampled }));
        }
    }
    raw
}

/// A pixel's words of the shading's output: grey diffuse light, unshadowed, from lights that were on the list.
fn texel(light: f32) -> [u32; 4] {
    let [light, one] = [light, 1.0].map(|v| u32::from(to_half(v)));
    [light << 16 | light, light, 0, one << 16 | one]
}

/// The filter over some of the picture's pixels, a frame a call.
struct Filter {
    kernel: Evaluator,
    /// Each pixel's words of the colour and of the geometry history.
    history: HashMap<usize, (Vec<u32>, Vec<u32>)>,
    frame: u32,
}

impl Filter {
    fn new() -> Self {
        // (the evaluator has no atomics: the count of lost histories is not looked at)
        let text = text_of("DENOISE_MEDIUM_TEMPORAL").replace("atomicAdd(&counters.historyResets, 1u);", "");
        Self { kernel: Evaluator::new(&text), history: HashMap::new(), frame: 0 }
    }

    /// The diffuse light the filter keeps at each of `pixels` once it has seen the frame `raw`.
    fn step(&mut self, pixels: &[(usize, usize)], raw: &[u32]) -> Vec<f32> {
        let cut = self.frame == 0;
        let kept = pixels.iter().map(|&(x, y)| {
            let i = y * WIDTH + x;
            // a kernel of its own a pixel: every value a call makes is kept until its evaluator goes
            let mut kernel = self.kernel.again();
            kernel.textures(|read| {
                let texel = match read.binding {
                    7 => [depth(read.at[0] as usize), 0.0, 0.0, 0.0],
                    8 => [0.0, 0.0, -1.0, 0.0],
                    9 => [0.04, 0.04, 0.04, 0.0],
                    _ => [0.0; 4],
                };
                texel.map(f32::to_bits)
            });
            let mut before = [vec![0; WIDTH * HEIGHT * 4], vec![0; WIDTH * HEIGHT * 2]];
            if let Some((colour, geometry)) = self.history.get(&i) {
                before[0][i * 4..][..4].copy_from_slice(colour);
                before[1][i * 2..][..2].copy_from_slice(geometry);
            }
            let [colour, geometry] = before;
            kernel.bind("params", params(self.frame, cut));
            kernel.bind("raw", raw.to_vec());
            kernel.bind("historyIn", colour.clone());
            kernel.bind("historyOut", colour);
            kernel.bind("geometryIn", geometry.clone());
            kernel.bind("geometryOut", geometry);
            kernel.call("temporal", &[i as u32, 0, 0, 3, 1, 1]);
            let words = |name: &str, n: usize| kernel.held(name)[i * n..][..n].iter().map(|&v| word(v)).collect::<Vec<_>>();
            let history = (words("historyOut", 4), words("geometryOut", 2));
            let light = of_half(history.0[0] as u16);
            self.history.insert(i, history);
            light
        });
        let kept = kept.collect();
        self.frame += 1;
        kept
    }
}

/// Pixels of open wall, of the wall on both sides of the post, and of the post.
const PIXELS: [(usize, usize); 6] = [(3, 5), (12, 6), (7, 5), (9, 6), (POST, 4), (POST, 7)];

#[test]
fn a_still_pictures_history_comes_to_the_samples_mean() {
    let (mut filter, mut dice) = (Filter::new(), Dice(0x2545_f491));
    const WARM: usize = 60;
    const FRAMES: usize = 300;
    let mut sampled = [0.0; PIXELS.len()];
    let mut kept = [0.0; PIXELS.len()];
    for frame in 0..WARM + FRAMES {
        let raw = lighting(&mut dice, 1.0);
        let light = filter.step(&PIXELS, &raw);
        if frame >= WARM {
            for (i, (x, y)) in PIXELS.into_iter().enumerate() {
                sampled[i] += of_half(raw[(y * WIDTH + x) * 4] as u16) / FRAMES as f32;
                kept[i] += light[i] / FRAMES as f32;
            }
        }
    }
    for (i, pixel) in PIXELS.into_iter().enumerate() {
        let light = if pixel.0 == POST { 6.0 } else { 1.0 };
        // one frame's deviation is 0.87 of the wall's light: 0.05 over the frames, and three of those
        assert!((kept[i] / light - 1.0).abs() < 0.15, "{pixel:?}: {} of {light}", kept[i]);
        // and what the filter keeps is what the samples gave, but for the history it began and ended with
        assert!((kept[i] - sampled[i]).abs() < 0.06 * light, "{pixel:?}: kept {}, sampled {}", kept[i], sampled[i]);
    }
}

/// What the filter keeps at `PIXELS`, as a share of what it kept before, in the frames after the lights went out.
fn after_the_lights_go_out(spread: f32) -> Vec<Vec<f32>> {
    let (mut filter, mut dice) = (Filter::new(), Dice(0x9e37_79b9));
    let mut lit = Vec::new();
    for _ in 0..40 {
        lit = filter.step(&PIXELS, &lighting(&mut dice, spread));
    }
    let dark = texel(0.0).repeat(WIDTH * HEIGHT);
    let share = |light: Vec<f32>| light.iter().zip(&lit).map(|(now, before)| now / before).collect();
    (0..24).map(|_| share(filter.step(&PIXELS, &dark))).collect()
}

#[test]
fn the_history_follows_lights_that_go_out() {
    // The noise four samples a pixel leave between lights in the open, some 8 % of the light: gone at once.
    let after = after_the_lights_go_out(0.1);
    for (i, pixel) in PIXELS.into_iter().enumerate() {
        assert!(after[0][i] < 0.2, "{pixel:?}: {} left in the first frame", after[0][i]);
        // (the average of 32 frames alone would leave 47 %)
        assert!(after[23][i] < 0.1, "{pixel:?}: {} left after 24 frames", after[23][i]);
    }
}

#[test]
fn the_history_of_the_noisiest_pixel_fades_as_fast_as_the_longest_average() {
    // Noise as large as the light hides that it went out; the average of 32 frames forgets it all the same.
    let after = after_the_lights_go_out(1.0);
    for (i, pixel) in PIXELS.into_iter().enumerate() {
        for (frame, left) in after.iter().enumerate() {
            let most = (31.0f32 / 32.0).powi(frame as i32 + 1);
            assert!(left[i] < most + 0.01, "{pixel:?}: {} left in frame {frame}, {most} of the average", left[i]);
        }
    }
}
