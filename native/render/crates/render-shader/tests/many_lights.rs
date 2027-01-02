//! Many lights' temporal filter (`render-core/src/kernels/lights.wgsl`, made from `src/engine/render/manyLights`) over a
//! still picture (K107). The kernel's own text is run, a pixel at a time, by naga's evaluator (`kernel_eval`), frame after
//! frame, on lighting sampled at random: what it keeps must come to the samples' mean, whatever stands beside the pixel,
//! and must still follow a change; a light the host says went or came does so in its frame (K129). The sampling before it, and whole pictures, are the engine's own tests'
//! (`src/engine/render/manyLights/stillPicture.test.ts`).

mod kernel_eval;

use std::collections::HashMap;

use kernel_eval::{kernel_text, of_half, to_half, word, Evaluator};

const TEXT: &str = include_str!("../../render-core/src/kernels/lights.wgsl");
const KERNELS: &str = include_str!("../../render-core/src/kernels/lights.rs");

fn text_of(name: &str) -> String {
    kernel_text(KERNELS, TEXT, name)
}

const WIDTH: usize = 16;
const HEIGHT: usize = 12;
/// A post one pixel wide stands in front of the wall.
const POST: usize = 8;
const FAR: f32 = 100.0;

fn depth(x: usize) -> f32 {
    if x == POST { 4.0 } else { 5.0 }
}

/// Where a view's picture is: its first pixel in the geometry pass's targets, which way its rows run (1: up the picture;
/// -1: down it, as the render core's do), how many rows down the picture it moved since the frame before, and how many
/// metres to the right its camera went.
#[derive(Clone, Copy)]
struct Placed {
    origin: [u32; 2],
    rows: f32,
    moved: f32,
    slid: f32,
}

const ALONE: Placed = Placed { origin: [0, 0], rows: 1.0, moved: 0.0, slid: 0.0 };

/// The lights that went and those that came since the frame before, by their place and their grey light.
#[derive(Clone, Default)]
struct Changed {
    gone: Vec<([f32; 3], f32)>,
    came: Vec<([f32; 3], f32)>,
    /// They cast shadows.
    casting: bool,
}

/// The range of every light, metres.
const RANGE: f32 = 50.0;
/// `MAX_CHANGES` of `layout.ts`: where the rows of those that came begin.
const CAME: usize = 256;

impl Changed {
    /// Their rows, as `LIGHT` of `layout.ts` has a point light's.
    fn rows(&self) -> Vec<u32> {
        let row = |&([x, y, z], light): &([f32; 3], f32)| -> [u32; 24] {
            let mut row = [x, y, z, RANGE, light, light, light].map(f32::to_bits).to_vec();
            row.resize(24, 0);
            // (a direction nothing is made of: no cone; no profile, no cookie, no map)
            (row[9], row[19]) = ((-1.0f32).to_bits(), 1.0f32.to_bits());
            (row[20], row[21], row[23]) = (u32::MAX, u32::MAX, u32::MAX);
            row[22] = u32::from(self.casting);
            row.try_into().expect("a row's words")
        };
        let mut rows: Vec<u32> = self.gone.iter().flat_map(row).collect();
        rows.resize(CAME * 24, 0);
        rows.extend(self.came.iter().flat_map(row));
        rows.resize(2 * CAME * 24, 0);
        rows
    }
}

/// The diffuse light a light of `grey` at `at` gives pixel (`x`, `y`) of the wall (`mlPunctualTerms`).
fn lit_by((at, grey): ([f32; 3], f32), (x, y): (usize, usize)) -> f32 {
    let across = |at: usize, of: usize| ((at as f32 + 0.5) / of as f32 * 2.0 - 1.0) * depth(x);
    let to = [at[0] - across(x, WIDTH), at[1] - across(y, HEIGHT), at[2] - depth(x)];
    let squared: f32 = to.iter().map(|v| v * v).sum();
    let fades = 1.0 - (squared / (RANGE * RANGE)).powi(2);
    grey * fades * fades / squared * (-to[2] / squared.sqrt()) / std::f32::consts::PI
}

/// The frame's parameters: a camera at the world's origin that looks along Z, in the order `MlParams` has them.
fn params(frame: u32, cut: bool, placed: Placed, changed: &Changed) -> Vec<u32> {
    let identity = |i: usize| f32::from(i % 5 == 0);
    // (last frame's clip w is the depth, and its camera was to the left)
    let clip = |i: usize| match i {
        11 => 1.0,
        12 => placed.slid,
        15 => 0.0,
        _ => identity(i),
    };
    let size = [WIDTH as f32, HEIGHT as f32];
    let mut floats: Vec<f32> = (0..16).chain(0..16).map(identity).chain((0..16).map(clip)).collect();
    floats.extend([size[0], size[1], 1.0 / size[0], 1.0 / size[1], 0.1, FAR, 1.0, placed.rows, 0.0, 0.0, 1.0, 0.001]);
    let mut words: Vec<u32> = floats.into_iter().map(f32::to_bits).collect();
    let [w, h] = [WIDTH as u32, HEIGHT as u32];
    words.extend([1, 1, 1, 1, 2, frame, 1, 64, 16, 16, 4, 2, 16, 6, u32::from(cut), 2, w / 2, h / 2]);
    words.extend(size.map(f32::to_bits));
    words.extend([placed.origin[0], placed.origin[1], changed.gone.len() as u32, changed.came.len() as u32]);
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

/// A pixel's words of the shading's output (`mlPackRaw`): grey diffuse light, unshadowed, from lights that were on the list.
fn texel(light: f32) -> [u32; 4] {
    let light = u32::from(to_half(light));
    [light << 16 | light, light, 0, 240 << 24 | 255 << 16]
}

/// The same of a grey highlight, whose lamp is `distance` metres off.
fn shining(light: f32, distance: f32) -> [u32; 4] {
    let [light, distance] = [light, distance].map(|v| u32::from(to_half(v)));
    [0, light << 16, light << 16 | light, 240 << 24 | 255 << 16 | distance]
}

/// The filter over some of the picture's pixels, a frame a call.
struct Filter {
    kernel: Evaluator,
    /// Each pixel's words of the colour and of the geometry history.
    history: HashMap<usize, (Vec<u32>, Vec<u32>)>,
    frame: u32,
    placed: Placed,
    /// The wall's and the post's.
    roughness: f32,
    /// What the next frame is told.
    changed: Changed,
}

impl Filter {
    fn new() -> Self {
        // (the evaluator has no atomics: the count of lost histories is not looked at)
        let text = text_of("DENOISE_MEDIUM_TEMPORAL").replace("atomicAdd(&counters.historyResets, 1u);", "");
        Self { kernel: Evaluator::new(&text), history: HashMap::new(), frame: 0, placed: ALONE, roughness: 1.0, changed: Changed::default() }
    }

    /// The diffuse light the filter keeps at each of `pixels` once it has seen the frame `raw`.
    fn step(&mut self, pixels: &[(usize, usize)], raw: &[u32]) -> Vec<f32> {
        let cut = self.frame == 0;
        let (placed, roughness) = (self.placed, self.roughness);
        let changed = std::mem::take(&mut self.changed);
        let rows = changed.rows();
        let kept = pixels.iter().map(|&(x, y)| {
            let i = y * WIDTH + x;
            // a kernel of its own a pixel: every value a call makes is kept until its evaluator goes
            let mut kernel = self.kernel.again();
            kernel.textures(move |read| {
                // (outside the view's own part of the targets another view's pixels are, which show nothing here)
                let at: [usize; 2] = core::array::from_fn(|a| (read.at[a] as usize).wrapping_sub(placed.origin[a] as usize));
                if at[0] >= WIDTH || at[1] >= HEIGHT {
                    return [0; 4];
                }
                let texel = match read.binding {
                    // (half the clip space, and y is up the picture, as the geometry pass writes it)
                    10 => [placed.slid / depth(at[0]) / 2.0, placed.moved / HEIGHT as f32, 0.0, 0.0],
                    7 => [depth(at[0]), 0.0, 0.0, 0.0],
                    8 => [0.0, 0.0, -1.0, 0.0],
                    9 => [0.04, 0.04, 0.04, 1.0 - roughness],
                    _ => [0.0; 4],
                };
                texel.map(f32::to_bits)
            });
            let mut before = [vec![0; WIDTH * HEIGHT * 4], vec![0; WIDTH * HEIGHT * 2]];
            for (&at, (colour, geometry)) in &self.history {
                before[0][at * 4..][..4].copy_from_slice(colour);
                before[1][at * 2..][..2].copy_from_slice(geometry);
            }
            let [colour, geometry] = before;
            kernel.bind("params", params(self.frame, cut, placed, &changed));
            kernel.bind("changes", rows.clone());
            kernel.bind("raw", raw.to_vec());
            kernel.bind("historyIn", colour.clone());
            kernel.bind("historyOut", colour);
            kernel.bind("geometryIn", geometry.clone());
            kernel.bind("geometryOut", geometry);
            // (the entry, but for its barrier: what the pixel's group shares, then the pixel)
            let corner = [x, y].map(|at| (at / 8 * 8) as u32).map(|at| at.wrapping_sub(2));
            for name in ["nearDiffuse", "nearSpecular", "nearSurface"] {
                kernel.bind(name, vec![0; 144 * 4]);
            }
            for near in 0..144 {
                kernel.call("mlLoadNear", &[corner[0], corner[1], near]);
            }
            let first = [x, y].map(|at| (at / 8 * 8) as u32);
            let (nearest, farthest) = if x / 8 == POST / 8 { (4.0f32, 5.0f32) } else { (5.0, 5.0) };
            let ball = kernel.call("mlGroupBall", &[first[0], first[1], nearest.to_bits(), farthest.to_bits()]);
            let ball: Vec<u32> = ball.into_iter().map(word).collect();
            kernel.bind("changesNear", vec![0; 2 * CAME / 32]);
            for i in 0..(changed.gone.len() + changed.came.len()) as u32 {
                kernel.call("mlMarkChange", &[&[i], &ball[..]].concat());
            }
            kernel.call("temporalAt", &[x as u32, y as u32, corner[0], corner[1]]);
            let words = |name: &str, n: usize| kernel.held(name)[i * n..][..n].iter().map(|&v| word(v)).collect::<Vec<_>>();
            (i, (words("historyOut", 4), words("geometryOut", 2)))
        });
        // (every pixel reads the frame before, whichever was done first)
        let kept: Vec<_> = kept.collect();
        let light = kept.iter().map(|(_, history)| of_half(history.0[0] as u16)).collect();
        self.history.extend(kept);
        self.frame += 1;
        light
    }
}

/// A dispatch's groups of 8 by 8 cover every pixel once, a group's all in its own tile, whatever the picture's sides.
#[test]
fn a_dispatch_covers_every_pixel_once_in_tiles() {
    let mut kernel = Evaluator::new(&text_of("SAMPLING"));
    for [width, height] in [[16usize, 8], [21, 13], [5, 20]] {
        let mut seen = vec![0; width * height];
        for item in 0..width.div_ceil(8) * height.div_ceil(8) * 64 {
            let at: Vec<usize> = kernel.call("mlTiled", &[item as u32, width as u32]).into_iter().map(|v| word(v) as usize).collect();
            assert_eq!([at[0] / 8, at[1] / 8], [item / 64 % width.div_ceil(8), item / 64 / width.div_ceil(8)]);
            if at[0] < width && at[1] < height {
                seen[at[1] * width + at[0]] += 1;
            }
        }
        assert_eq!(seen, vec![1; width * height], "{width} by {height}");
    }
}

/// A light that went or came is looked at by the groups of pixels it reaches, and by no other.
#[test]
fn a_group_looks_at_the_changed_lights_that_reach_it() {
    let mut kernel = Evaluator::new(&text_of("DENOISE_MEDIUM_TEMPORAL").replace("atomicAdd(&counters.historyResets, 1u);", ""));
    // (the wall is 5 m deep, a light's range 50): in reach, just out of it, in reach past the rows of those that went
    let changed = Changed {
        gone: vec![([0.0, 0.0, -44.0], 1.0), ([0.0, 0.0, -56.0], 1.0)],
        came: vec![([0.0, 0.0, -56.0], 1.0), ([3.0, 2.0, 0.0], 1.0)],
        casting: false,
    };
    kernel.bind("params", params(1, false, ALONE, &changed));
    kernel.bind("changes", changed.rows());
    kernel.bind("changesNear", vec![0; 2 * CAME / 32]);
    let ball: Vec<u32> = kernel.call("mlGroupBall", &[8, 0, 4f32.to_bits(), 5f32.to_bits()]).into_iter().map(word).collect();
    let [x, y, z, radius] = [0, 1, 2, 3].map(|at| f32::from_bits(ball[at]));
    for (column, row) in (8..16).flat_map(|column| (0..8).map(move |row| (column, row))) {
        let [u, v] = [(column as f32 + 0.5) / WIDTH as f32, (row as f32 + 0.5) / HEIGHT as f32].map(|at| at * 2.0 - 1.0);
        for depth in [4.0, 4.5, 5.0] {
            let off = [u * depth - x, v * depth - y, depth - z].map(|v| v * v).iter().sum::<f32>().sqrt();
            assert!(off < radius && radius < 4.0, "{off} m off the middle of a ball of {radius}");
        }
    }
    for i in 0..4 {
        kernel.call("mlMarkChange", &[&[i], &ball[..]].concat());
    }
    assert_eq!(word(kernel.held("changesNear")[0]), 0b1001);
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

/// What the filter keeps at `PIXELS` of a wall lit evenly by 1 and by a light before it, as a share of what it should, in
/// the frames after the host said that the light is another.
fn after_one_light_is_another(casting: bool) -> Vec<Vec<f32>> {
    // (far enough off that a pixel's neighbours have its light)
    let (was, is) = (([-4.0, 3.0, -9.0], 900.0), ([6.0, -2.0, -12.0], 1400.0));
    let raw = |light: ([f32; 3], f32)| -> Vec<u32> {
        (0..WIDTH * HEIGHT).flat_map(|i| texel(1.0 + lit_by(light, (i % WIDTH, i / WIDTH)))).collect()
    };
    let mut filter = Filter::new();
    for _ in 0..40 {
        filter.step(&PIXELS, &raw(was));
    }
    filter.changed = Changed { gone: vec![was], came: vec![is], casting };
    let share = |light: Vec<f32>| light.iter().zip(PIXELS).map(|(now, pixel)| now / (1.0 + lit_by(is, pixel))).collect();
    (0..3).map(|_| share(filter.step(&PIXELS, &raw(is)))).collect()
}

#[test]
fn a_light_the_host_took_away_is_gone_and_one_it_brought_is_there_in_that_frame() {
    for casting in [false, true] {
        for (frame, kept) in after_one_light_is_another(casting).into_iter().enumerate() {
            assert!(kept.iter().all(|share| (share - 1.0).abs() < 0.02), "frame {frame}, casting {casting}: {kept:?}");
        }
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

#[test]
fn a_view_that_is_a_part_of_a_target_reads_its_own_pixels_there() {
    // The same frames alone and at the right of another view: the same light, bit for bit.
    let kept = [ALONE, Placed { origin: [40, 7], ..ALONE }].map(|placed| {
        let (mut filter, mut dice) = (Filter::new(), Dice(0x51f1_5eed));
        filter.placed = placed;
        (0..4).map(|_| filter.step(&PIXELS, &lighting(&mut dice, 1.0))).collect::<Vec<_>>()
    });
    assert_eq!(kept[0], kept[1]);
    assert!(kept[0][3].iter().all(|&light| light > 0.0), "{:?}", kept[0][3]);
}

#[test]
fn the_history_of_what_moved_is_found_whichever_way_the_rows_run() {
    // Two rows down the picture: from the rows after where the first row is the bottom, before where it is the top.
    for (rows, was) in [(1.0, 8), (-1.0, 4)] {
        let mut filter = Filter::new();
        filter.placed = Placed { rows, moved: 0.0, ..ALONE };
        let (seen, grey) = ([(3, was)], texel(2.0).repeat(WIDTH * HEIGHT));
        filter.step(&seen, &grey);
        filter.placed.moved = 2.0;
        filter.step(&[(3, 6)], &grey);
        // how many frames the history is of, beside its light
        let frames = (filter.history[&(6 * WIDTH + 3)].0[3] >> 16 & 0xff) as f32 / 7.0;
        assert!((frames - 2.0).abs() < 0.01, "rows {rows}: a history of {frames} frames");
    }
}

/// A small lamp `off` metres before the wall, mirrored in it, over a wall of this roughness while the camera slides to the
/// right (metres a frame) or the wall down the picture (rows a frame) before a still camera.
struct Mirrored {
    roughness: f32,
    off: f32,
    slid: f32,
    moved: f32,
}

impl Mirrored {
    /// Its highlight's light and its lamp's distance at pixel (`x`, `y`), `before` frames before the last.
    fn at(&self, (x, y): (usize, usize), before: u32) -> [f32; 2] {
        let image = depth(0) + self.off;
        // (in the last frame three pixels left of the picture's middle)
        let across = self.slid * before as f32 / image * WIDTH as f32 / 2.0 - 3.0;
        let beside = [x as f32 + 0.5 - WIDTH as f32 / 2.0 - across, y as f32 + 0.5 - HEIGHT as f32 / 2.0];
        let to = [beside[0] * 2.0 / WIDTH as f32 * depth(0), beside[1] * 2.0 / HEIGHT as f32 * depth(0), self.off];
        let squares = |of: &[f32]| of.iter().map(|v| v * v).sum::<f32>();
        [20.0 * (-squares(&beside)).exp(), squares(&to).sqrt()]
    }

    /// How many pixels are over a hundredth of the highlight's brightest: in what the filter keeps of it in the last of
    /// nine frames, and in the highlight itself.
    fn pixels(&self) -> [usize; 2] {
        const FRAMES: u32 = 8;
        // (left of the post)
        let pixels: Vec<_> = (0..HEIGHT).flat_map(|y| (0..POST).map(move |x| (x, y))).collect();
        let mut filter = Filter::new();
        filter.roughness = self.roughness;
        for before in (0..=FRAMES).rev() {
            let light = |i| self.at((i % WIDTH, i / WIDTH), before);
            let raw: Vec<u32> = (0..WIDTH * HEIGHT).flat_map(|i| shining(light(i)[0], light(i)[1])).collect();
            filter.step(&pixels, &raw);
            (filter.placed.slid, filter.placed.moved) = (self.slid, self.moved);
        }
        let over = |light: Vec<f32>| {
            let brightest = light.iter().copied().fold(0.0, f32::max);
            light.iter().filter(|&&light| light > brightest / 100.0).count()
        };
        let kept = |&(x, y): &(usize, usize)| of_half((filter.history[&(y * WIDTH + x)].0[1] >> 16) as u16);
        [over(pixels.iter().map(kept).collect()), over(pixels.iter().map(|&pixel| self.at(pixel, 0)[0]).collect())]
    }
}

#[test]
fn a_highlight_is_where_its_lamps_image_is_and_leaves_no_trail() {
    // The wall goes 1.6 pixels a frame and the image, three metres behind it, a whole one.
    let [kept, shown] = Mirrored { roughness: 0.2, off: 3.0, slid: 1.0, moved: 0.0 }.pixels();
    assert!(kept <= shown, "{kept} pixels of {shown}");
}

#[test]
fn a_highlight_on_a_wall_that_slides_stays_where_it_is() {
    let [kept, shown] = Mirrored { roughness: 0.2, off: 3.0, slid: 0.0, moved: 1.0 }.pixels();
    assert!(kept <= shown, "{kept} pixels of {shown}");
}

#[test]
fn a_small_highlight_is_not_blurred_by_a_history_read_between_pixels() {
    // The image stands all but at the wall, and both go half a pixel a frame.
    let [kept, shown] = Mirrored { roughness: 0.1, off: 0.05, slid: 0.3125, moved: 0.0 }.pixels();
    assert!(kept <= shown, "{kept} pixels of {shown}");
}
