//! The environment's shaders (`shaders/environment/filter.wgsl` and `light.wgsl`; CM4, task D13a) against a CPU twin and
//! a brute-force integral.
//!
//! 1. Every function of the WGSL that reads no texture is run by naga's evaluator (`kernel_eval`) and must answer what
//!    the twin's function of the same name answers, and what a hand says it should.
//! 2. The twin, whose loops are the fragments' loops, then filters `environment3d`'s own map (`env/room.hdr`, the
//!    fixture of the reference harness), sampling it as a trilinear sampler does, and is held to the integral the
//!    prefiltered cube stands for: ∫ L·D(h)·cos ÷ ∫ D(h)·cos over the sphere, summed over the half vectors with no
//!    importance sampling and no smaller level.

mod kernel_eval;

use kernel_eval::{word, Evaluator};
use std::f32::consts::PI;

const FILTER: &str = include_str!("../../../shaders/environment/filter.wgsl");
const LIGHT: &str = include_str!("../../../shaders/environment/light.wgsl");
const MAP: &[u8] = include_bytes!("../../../../../tools/render-core-frame/fixtures/environment3d/env/room.hdr");

type V = [f32; 3];

fn dot(a: V, b: V) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(v: V) -> V {
    let length = dot(v, v).sqrt();
    v.map(|axis| axis / length)
}

fn cross(a: V, b: V) -> V {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

// ---------------------------------------------------------------------------------------------------------------------
// The twin, function for function.

fn face_direction(face: u32, [s, t]: [f32; 2]) -> V {
    match face {
        0 => [1.0, -t, -s],
        1 => [-1.0, -t, s],
        2 => [s, 1.0, t],
        3 => [s, -1.0, -t],
        4 => [s, -t, 1.0],
        _ => [-s, -t, -1.0],
    }
}

fn panorama_uv(d: V) -> [f32; 2] {
    [0.5 + d[0].atan2(d[2]) / (2.0 * PI), d[1].clamp(-1.0, 1.0).acos() / PI]
}

fn panorama_level([s, t]: [f32; 2], texel: f32, height: f32) -> f32 {
    let angle = texel / 4.0 * (1.0 + s * s + t * t).powf(-0.75);
    (angle * height / PI).log2().max(0.0)
}

fn ray_at([s, t]: [f32; 2], texel: f32, ray: u32) -> [f32; 2] {
    let at = |cell: u32| ((cell as f32 + 0.5) / 4.0 - 0.5) * texel;
    [s + at(ray % 4), t + at(ray / 4)]
}

fn studio_radiance([x, y, z]: V) -> V {
    let to = [-x, y, z];
    let mut light = 0.18 + 0.32 * y.max(0.0).powi(2) + 0.06 * (-y).max(0.0);
    for (middle, power, width) in [
        ([0.5, 0.75, 0.43], 6.0, 0.08),
        ([-0.8, 0.35, 0.5], 2.5, 0.12),
        ([0.1, 0.5, -0.86], 3.0, 0.1f32),
    ] {
        light += power * ((dot(to, unit(middle)) - 1.0) / width).exp();
    }
    [light, light, light * 0.97]
}

fn filter_alpha(level: u32, side: f32) -> f32 {
    if level == 0 {
        0.0
    } else {
        (level as f32 / 0.8).exp2() / side
    }
}

fn hammersley(index: u32, count: u32) -> [f32; 2] {
    [index as f32 / count as f32, index.reverse_bits() as f32 / 4_294_967_296.0]
}

fn half_vector([u, v]: [f32; 2], alpha: f32) -> V {
    let square = (1.0 - v) / (1.0 + (alpha * alpha - 1.0) * v);
    let across = (1.0 - square).max(0.0).sqrt();
    let around = 2.0 * PI * u;
    [across * around.cos(), across * around.sin(), square.sqrt()]
}

fn ggx(n_dot_h: f32, alpha: f32) -> f32 {
    let square = alpha * alpha;
    let bottom = n_dot_h * n_dot_h * (square - 1.0) + 1.0;
    square / (PI * bottom * bottom)
}

fn sample_level(n_dot_h: f32, alpha: f32, count: f32, side: f32) -> f32 {
    let sample_angle = 4.0 / (count * ggx(n_dot_h, alpha));
    let texel_angle = 4.0 * PI / (6.0 * side * side);
    (0.5 * (sample_angle / texel_angle).log2() + 1.0).max(0.0)
}

/// `environment_direction` for the rotation whose cosine and sine these are.
fn environment_direction([cosine, sine]: [f32; 2], [x, y, z]: V) -> V {
    [x * cosine - z * sine, y, x * sine + z * cosine]
}

fn environment_irradiance(harmonics: &[V; 9], [x, y, z]: V) -> V {
    let basis = [1.0, y, z, x, x * y, y * z, 3.0 * z * z - 1.0, x * z, x * x - y * y];
    [0, 1, 2].map(|c| harmonics.iter().zip(basis).map(|(h, b)| h[c] * b).sum::<f32>().max(0.0))
}

fn environment_level(side: f32, last: f32, alpha: f32) -> f32 {
    (0.8 * (alpha * side).max(1e-6).log2()).clamp(0.0, last)
}

fn mirrored_direction(n: V, r: V, roughness: f32) -> V {
    let alpha = roughness * roughness;
    let share = (1.0 - alpha) * ((1.0 - alpha).sqrt() + alpha);
    unit([0, 1, 2].map(|c| n[c] + (r[c] - n[c]) * share))
}

// ---------------------------------------------------------------------------------------------------------------------
// The shaders' functions are the twin's.

/// Calls `function` of `module` with floats (and words before them) and holds its answer to `want`.
fn same(module: &mut Evaluator, function: &str, words: &[u32], floats: &[f32], want: &[f32]) {
    let arguments: Vec<u32> = words.iter().copied().chain(floats.iter().map(|v| v.to_bits())).collect();
    let got: Vec<f32> = module.call(function, &arguments).into_iter().map(|v| f32::from_bits(word(v))).collect();
    assert_eq!(got.len(), want.len());
    for (got, want) in got.iter().zip(want) {
        assert!((got - want).abs() <= 2e-5 * want.abs().max(1.0), "{function}({words:?}, {floats:?}): {got} for {want}");
    }
}

fn directions() -> Vec<V> {
    let mut out = Vec::new();
    for face in 0..6 {
        for at in [[0.0, 0.0], [0.7, -0.2], [-0.4, 0.9], [-1.0, -1.0]] {
            out.push(unit(face_direction(face, at)));
        }
    }
    out
}

#[test]
fn the_shaders_functions_answer_what_the_twins_do() {
    let mut filter = Evaluator::new(FILTER);
    for face in 0..6 {
        for at in [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [-0.3, 0.8]] {
            same(&mut filter, "face_direction", &[face], &at, &face_direction(face, at));
        }
    }
    for direction in directions() {
        same(&mut filter, "panorama_uv", &[], &direction, &panorama_uv(direction));
        same(&mut filter, "studio_radiance", &[], &direction, &studio_radiance(direction));
    }
    for at in [[0.0, 0.0], [0.9, -0.9]] {
        for height in [96.0, 1024.0] {
            let want = panorama_level(at, 2.0 / 256.0, height);
            same(&mut filter, "panorama_level", &[], &[at[0], at[1], 2.0 / 256.0, height], &[want]);
        }
        for ray in 0..16u32 {
            // (its last parameter is the word)
            let arguments = [at[0].to_bits(), at[1].to_bits(), 0.25f32.to_bits(), ray];
            let got = filter.call("ray_at", &arguments).into_iter().map(|v| f32::from_bits(word(v)));
            for (got, want) in got.zip(ray_at(at, 0.25, ray)) {
                assert!((got - want).abs() < 1e-6);
            }
        }
    }
    for level in 0..9 {
        same(&mut filter, "filter_alpha", &[level], &[256.0], &[filter_alpha(level, 256.0)]);
    }
    for index in [0, 1, 2, 77, 4095] {
        let got: Vec<f32> =
            filter.call("hammersley", &[index, 4096]).into_iter().map(|v| f32::from_bits(word(v))).collect();
        assert_eq!(got, hammersley(index, 4096));
        for alpha in [0.01, 0.3, 1.0, 1.7] {
            let at = hammersley(index, 4096);
            let half = half_vector(at, alpha);
            same(&mut filter, "half_vector", &[], &[at[0], at[1], alpha], &half);
            let want = sample_level(half[2], alpha, 4096.0, 256.0);
            same(&mut filter, "sample_level", &[], &[half[2], alpha, 4096.0, 256.0], &[want]);
        }
    }
    let mut light = Evaluator::new(LIGHT);
    let harmonics: [V; 9] = std::array::from_fn(|at| [at as f32 * 0.1 + 1.0, 0.5 - at as f32 * 0.2, 0.3]);
    let turn = [70f32.to_radians().cos(), 70f32.to_radians().sin()];
    let mut row: Vec<f32> = harmonics.iter().flat_map(|&[r, g, b]| [r, g, b, 0.0]).collect();
    row.extend([turn[0], turn[1], 2.0, 256.0, 8.0, 0.0, 0.0, 0.0]);
    let with = |more: &[f32]| row.iter().chain(more).copied().collect::<Vec<f32>>();
    for direction in directions() {
        same(&mut light, "environment_direction", &[], &with(&direction), &environment_direction(turn, direction));
        same(&mut light, "environment_irradiance", &[], &with(&direction), &environment_irradiance(&harmonics, direction));
    }
    for alpha in [0.0, 0.0005, 0.04, 0.5, 1.0] {
        same(&mut light, "environment_level", &[], &with(&[alpha]), &[environment_level(256.0, 8.0, alpha)]);
    }
    let normal = unit([0.2, 0.9, -0.3]);
    for reflection in directions().into_iter().filter(|&r| dot(normal, r) > 0.0) {
        for roughness in [0.0, 0.3, 0.7, 1.0] {
            let words: Vec<f32> = normal.into_iter().chain(reflection).chain([roughness]).collect();
            same(&mut light, "mirrored_direction", &[], &words, &mirrored_direction(normal, reflection, roughness));
        }
    }
}

/// The conventions by hand: where a panorama has each axis, how a turn of 90° moves the map, and that a level is read
/// back for the alpha it was made for.
#[test]
fn the_conventions_are_the_ones_written_down() {
    for (axis, [u, v]) in [
        ([0.0, 0.0, 1.0], [0.5, 0.5]),
        ([1.0, 0.0, 0.0], [0.75, 0.5]),
        ([-1.0, 0.0, 0.0], [0.25, 0.5]),
        ([0.6, 0.8, 0.0], [0.75, 0.8f32.acos() / PI]),
    ] {
        same(&mut Evaluator::new(FILTER), "panorama_uv", &[], &axis, &[u, v]);
    }
    // the first texel of each face, and the one right of it at the other end of its first row (WebGPU's cube)
    for (face, first, across) in [
        (0, [1.0, 1.0, 1.0], [1.0, 1.0, -1.0]),
        (1, [-1.0, 1.0, -1.0], [-1.0, 1.0, 1.0]),
        (2, [-1.0, 1.0, -1.0], [1.0, 1.0, -1.0]),
        (3, [-1.0, -1.0, 1.0], [1.0, -1.0, 1.0]),
        (4, [-1.0, 1.0, 1.0], [1.0, 1.0, 1.0]),
        (5, [1.0, 1.0, -1.0], [-1.0, 1.0, -1.0]),
    ] {
        let mut filter = Evaluator::new(FILTER);
        same(&mut filter, "face_direction", &[face], &[-1.0, -1.0], &first);
        same(&mut filter, "face_direction", &[face], &[1.0, -1.0], &across);
    }
    let up = panorama_uv([0.0, 1.0, 0.0])[1];
    assert_eq!(up, 0.0);
    // at 90° what the map has forward stands on the right: the world's +X is looked up at the map's +Z
    let [x, y, z] = environment_direction([0.0, 1.0], [1.0, 0.0, 0.0]);
    assert_eq!([x, y, z], [0.0, 0.0, 1.0]);
    for level in 1..7 {
        let read = environment_level(256.0, 8.0, filter_alpha(level, 256.0));
        assert!((read - level as f32).abs() < 1e-4, "{read} for {level}");
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The filter, on the fixture's map.

/// An image with its levels, read as a linear sampler reads it: across an edge it goes round (`round`) or stays.
struct Image {
    levels: Vec<(usize, usize, Vec<V>)>,
    round: bool,
}

impl Image {
    fn new(width: usize, height: usize, texels: Vec<V>, round: bool) -> Image {
        let mut image = Image { levels: vec![(width, height, texels)], round };
        while let Some(&(width, height, _)) = image.levels.last().filter(|(w, h, _)| *w > 1 || *h > 1) {
            let (next_width, next_height) = ((width / 2).max(1), (height / 2).max(1));
            let level = image.levels.len() - 1;
            let texel = |at: usize| {
                let (x, y) = (at % next_width, at / next_width);
                let uv = [(x as f32 + 0.5) / next_width as f32, (y as f32 + 0.5) / next_height as f32];
                image.at(uv, level)
            };
            let made = (0..next_width * next_height).map(texel).collect();
            image.levels.push((next_width, next_height, made));
        }
        image
    }

    fn at(&self, [u, v]: [f32; 2], level: usize) -> V {
        let (width, height, texels) = &self.levels[level];
        let (x, y) = (u * *width as f32 - 0.5, v * *height as f32 - 0.5);
        let (fx, fy) = (x - x.floor(), y - y.floor());
        let column = |x: f32| {
            let x = x as i64;
            if self.round {
                x.rem_euclid(*width as i64) as usize
            } else {
                x.clamp(0, *width as i64 - 1) as usize
            }
        };
        let row = |y: f32| (y as i64).clamp(0, *height as i64 - 1) as usize;
        let mut out = [0.0; 3];
        for (x, y, share) in [
            (x.floor(), y.floor(), (1.0 - fx) * (1.0 - fy)),
            (x.floor() + 1.0, y.floor(), fx * (1.0 - fy)),
            (x.floor(), y.floor() + 1.0, (1.0 - fx) * fy),
            (x.floor() + 1.0, y.floor() + 1.0, fx * fy),
        ] {
            let texel = texels[row(y) * width + column(x)];
            out = [0, 1, 2].map(|c| out[c] + texel[c] * share);
        }
        out
    }

    /// `textureSampleLevel`.
    fn sample(&self, uv: [f32; 2], level: f32) -> V {
        let level = level.clamp(0.0, (self.levels.len() - 1) as f32);
        let (low, share) = (level as usize, level.fract());
        let [a, b] = [low, (low + 1).min(self.levels.len() - 1)].map(|level| self.at(uv, level));
        [0, 1, 2].map(|c| a[c] * (1.0 - share) + b[c] * share)
    }
}

/// The fixture's map: Radiance's run lengths, each row's four channels one after another.
fn map() -> Image {
    let head = MAP.windows(2).position(|pair| pair == b"\n\n").expect("a header") + 2;
    let line = head + MAP[head..].iter().position(|&byte| byte == b'\n').unwrap() + 1;
    let size: Vec<usize> = std::str::from_utf8(&MAP[head..line]).unwrap().split_whitespace().filter_map(|n| n.parse().ok()).collect();
    let (height, width) = (size[0], size[1]);
    let mut at = line;
    let mut texels = Vec::new();
    for _ in 0..height {
        at += 4;
        let mut row = Vec::new();
        while row.len() < width * 4 {
            let count = usize::from(MAP[at]);
            if count > 128 {
                row.extend(std::iter::repeat_n(MAP[at + 1], count - 128));
                at += 2;
            } else {
                row.extend(&MAP[at + 1..=at + count]);
                at += 1 + count;
            }
        }
        texels.extend((0..width).map(|x| {
            let scale = 2f32.powi(i32::from(row[3 * width + x]) - 136);
            [0, 1, 2].map(|c| f32::from(row[c * width + x]) * scale)
        }));
    }
    assert_eq!(at, MAP.len());
    Image::new(width, height, texels, true)
}

struct Cube([Image; 6]);

impl Cube {
    /// `fs_panorama` and `fs_reduce` over every texel: the source cube of `side` texels.
    fn of(map: &Image, side: usize) -> Cube {
        let texel = 2.0 / side as f32;
        Cube(std::array::from_fn(|face| {
            let texels = (0..side * side).map(|at| {
                let st = [at % side, at / side].map(|at| (at as f32 + 0.5) * texel - 1.0);
                let level = panorama_level(st, texel, map.levels[0].1 as f32);
                let mut sum = [0.0; 3];
                for ray in 0..16 {
                    let direction = unit(face_direction(face as u32, ray_at(st, texel, ray)));
                    let light = map.sample(panorama_uv(direction), level);
                    sum = [0, 1, 2].map(|c| sum[c] + light[c] / 16.0);
                }
                sum
            });
            Image::new(side, side, texels.collect(), false)
        }))
    }

    fn sample(&self, d: V, level: f32) -> V {
        let [x, y, z] = d.map(f32::abs);
        let (face, middle, [s, t]) = if x >= y && x >= z {
            if d[0] > 0.0 { (0, x, [-d[2], -d[1]]) } else { (1, x, [d[2], -d[1]]) }
        } else if y >= z {
            if d[1] > 0.0 { (2, y, [d[0], d[2]]) } else { (3, y, [d[0], -d[2]]) }
        } else if d[2] > 0.0 {
            (4, z, [d[0], -d[1]])
        } else {
            (5, z, [-d[0], -d[1]])
        };
        self.0[face].sample([s, t].map(|at| at / middle * 0.5 + 0.5), level)
    }
}

/// `fs_prefilter` at the unit vector `normal`.
fn prefilter(cube: &Cube, normal: V, alpha: f32, count: u32) -> V {
    let side = cube.0[0].levels[0].0 as f32;
    let last = (cube.0[0].levels.len() - 1) as f32;
    let up = if normal[2].abs() > 0.999 { [1.0, 0.0, 0.0] } else { [0.0, 0.0, 1.0] };
    let tangent = unit(cross(up, normal));
    let bitangent = cross(normal, tangent);
    let (mut sum, mut weights) = ([0.0; 3], 0.0);
    for index in 0..count {
        let h = half_vector(hammersley(index, count), alpha);
        let light = [2.0 * h[2] * h[0], 2.0 * h[2] * h[1], 2.0 * h[2] * h[2] - 1.0];
        if light[2] > 0.0 {
            let direction = [0, 1, 2].map(|c| tangent[c] * light[0] + bitangent[c] * light[1] + normal[c] * light[2]);
            let level = sample_level(h[2], alpha, count as f32, side).min(last);
            let texel = cube.sample(direction, level);
            sum = [0, 1, 2].map(|c| sum[c] + texel[c] * light[2]);
            weights += light[2];
        }
    }
    sum.map(|sum| sum / weights)
}

/// The oracle: every half vector about `normal` on a fine grid, closer together near it, each with its own density.
fn integral(map: &Image, normal: V, alpha: f32) -> V {
    let up = if normal[1].abs() > 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let tangent = unit(cross(up, normal));
    let bitangent = cross(normal, tangent);
    let (rings, spokes) = (1200, 240);
    let (mut sum, mut weights) = ([0.0f64; 3], 0.0f64);
    for ring in 0..rings {
        // the half vector's angle, to 45° where the light it mirrors is at the horizon
        let part = (ring as f32 + 0.5) / rings as f32;
        let angle = PI / 4.0 * part.powi(3);
        let width = PI / 4.0 * 3.0 * part * part / rings as f32;
        let (sin, cos) = angle.sin_cos();
        let cosine = 2.0 * cos * cos - 1.0;
        let weight = f64::from(ggx(cos, alpha) * cosine * 4.0 * cos * sin * width);
        for spoke in 0..spokes {
            let (s, c) = ((spoke as f32 + 0.5) / spokes as f32 * 2.0 * PI).sin_cos();
            let across = 2.0 * cos * sin;
            let direction =
                [0, 1, 2].map(|at| tangent[at] * across * c + bitangent[at] * across * s + normal[at] * cosine);
            let light = map.sample(panorama_uv(direction), 0.0);
            for (sum, light) in sum.iter_mut().zip(light) {
                *sum += f64::from(light) * weight;
            }
            weights += weight;
        }
    }
    sum.map(|sum| (sum / weights) as f32)
}

/// Directions into the lamp, beside it, and round the room.
fn looks() -> Vec<V> {
    let way = |azimuth: f32, elevation: f32| {
        let (azimuth, elevation) = ((azimuth - 180.0).to_radians(), elevation.to_radians());
        [elevation.cos() * azimuth.sin(), elevation.sin(), elevation.cos() * azimuth.cos()]
    };
    [(40, 35), (46, 35), (40, 25), (55, 40), (70, 10), (130, 0), (220, 5), (310, -5), (0, 70), (200, -60), (90, 89)]
        .into_iter()
        .map(|(azimuth, elevation)| way(azimuth as f32, elevation as f32))
        .collect()
}

#[test]
fn the_prefiltered_levels_are_the_integral_of_the_fixtures_map() {
    let map = map();
    let cube = Cube::of(&map, 256);
    let mut report = String::new();
    for level in 0..8u32 {
        let alpha = filter_alpha(level, 256.0);
        let (mut worst, mut mean) = (0.0f32, 0.0f32);
        for normal in looks() {
            let (got, want) = if level == 0 {
                (cube.sample(normal, 0.0), map.sample(panorama_uv(normal), 0.0))
            } else {
                (prefilter(&cube, normal, alpha, 4096), integral(&map, normal, alpha))
            };
            for (got, want) in got.into_iter().zip(want) {
                let off = (got - want).abs() / want;
                worst = worst.max(off);
                mean += off / (looks().len() * 3) as f32;
            }
        }
        report += &format!("level {level}, alpha {alpha:.4}: worst {:.2}%, mean {:.2}%\n", worst * 100.0, mean * 100.0);
        // (no surface reads level 7 alone: an alpha of 1 is at level 6.4)
        assert!(worst < if level < 7 { 0.03 } else { 0.06 }, "{report}");
    }
    println!("{report}");
}

/// What a surface of `normal` seen from `view` mirrors of the map, its shadowing with it: ∫ L·D·G2 ÷ ∫ D·G2 over the
/// half vectors (`D·G2 ÷ 4 n·v` times the 4 v·h between the measures). The cube's own filter is this looked at along the
/// normal, without G2.
fn mirrored(map: &Image, normal: V, view: V, alpha: f32) -> V {
    let up = if normal[1].abs() > 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let tangent = unit(cross(up, normal));
    let bitangent = cross(normal, tangent);
    // Heitz 2014, equation 99: Smith's masking and shadowing by height
    let lambda = |cos: f32| ((1.0 + alpha * alpha * (1.0 / (cos * cos) - 1.0)).sqrt() - 1.0) / 2.0;
    let n_dot_v = dot(normal, view);
    let (rings, spokes) = (300, 180);
    let (mut sum, mut weights) = ([0.0f64; 3], 0.0f64);
    for ring in 0..rings {
        let part = (ring as f32 + 0.5) / rings as f32;
        let angle = PI / 2.0 * part * part;
        let (sin, cos) = angle.sin_cos();
        let area = PI * part / rings as f32 * sin;
        for spoke in 0..spokes {
            let (s, c) = ((spoke as f32 + 0.5) / spokes as f32 * 2.0 * PI).sin_cos();
            let half = [0, 1, 2].map(|at| (tangent[at] * c + bitangent[at] * s) * sin + normal[at] * cos);
            let v_dot_h = dot(view, half);
            let light = [0, 1, 2].map(|at| 2.0 * v_dot_h * half[at] - view[at]);
            let n_dot_l = dot(normal, light);
            if v_dot_h <= 0.0 || n_dot_l <= 0.0 {
                continue;
            }
            let shadowed = 1.0 / (1.0 + lambda(n_dot_v) + lambda(n_dot_l));
            let weight = f64::from(ggx(cos, alpha) * shadowed * v_dot_h * area);
            let texel = map.sample(panorama_uv(light), 0.0);
            for (sum, texel) in sum.iter_mut().zip(texel) {
                *sum += f64::from(texel) * weight;
            }
            weights += weight;
        }
    }
    sum.map(|sum| (sum / weights) as f32)
}

/// A rough surface seen aslant is lit by the cube nearer to what it mirrors where the cube is asked along
/// `mirrored_direction` than along the reflection: on the fixture's map, at every roughness, over normals round the
/// room and views 60° and 75° off them.
#[test]
fn the_direction_the_cube_is_asked_in_brings_a_rough_surface_nearer_to_what_it_mirrors() {
    let cube = Cube::of(&map(), 64);
    let map = map();
    let mut report = String::new();
    for (roughness, most) in [(0.4f32, 20.0f32), (0.55, 25.0), (0.7, 20.0), (0.85, 21.0), (1.0, 21.0)] {
        let alpha = roughness * roughness;
        let (mut plain, mut bent, mut count) = (0.0, 0.0, 0.0f32);
        for normal in looks() {
            let aside = unit(cross(if normal[1].abs() > 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }, normal));
            for (off, way) in [(60f32, 1.0f32), (60.0, -1.0), (75.0, 1.0), (75.0, -1.0)] {
                let (sin, cos) = off.to_radians().sin_cos();
                let view = unit([0, 1, 2].map(|c| normal[c] * cos + aside[c] * sin * way));
                let reflection = [0, 1, 2].map(|c| 2.0 * dot(normal, view) * normal[c] - view[c]);
                let want = mirrored(&map, normal, view, alpha);
                let off = |direction: V| {
                    let got = prefilter(&cube, direction, alpha, 512);
                    (0..3).map(|c| (got[c] - want[c]).abs() / want[c]).sum::<f32>() / 3.0
                };
                plain += off(reflection);
                bent += off(mirrored_direction(normal, reflection, roughness));
                count += 1.0;
            }
        }
        let [plain, bent] = [plain, bent].map(|sum| sum / count * 100.0);
        report += &format!("roughness {roughness}: {plain:.1}% along the reflection, {bent:.1}% along the bent one\n");
        assert!(bent < plain && bent < most, "{report}");
    }
    println!("{report}");
}

/// Energy kept: a room of one light is that light at every level, whichever way it is looked at.
#[test]
fn a_room_of_one_light_stays_that_light_at_every_level() {
    let room = Image::new(64, 32, vec![[0.25, 1.0, 7.0]; 64 * 32], true);
    let cube = Cube::of(&room, 64);
    for level in 0..7 {
        for normal in looks() {
            let got = if level == 0 { cube.sample(normal, 0.0) } else { prefilter(&cube, normal, filter_alpha(level, 64.0), 1024) };
            for (got, want) in got.into_iter().zip([0.25, 1.0, 7.0]) {
                assert!((got - want).abs() < 1e-3 * want, "level {level}: {got} for {want}");
            }
        }
    }
}

/// R158: the map is blended between its texels, not read at the nearest, and one far larger than the cube is averaged
/// rather than skipped over: a map of black and white lines a texel wide comes out grey.
#[test]
fn a_map_finer_than_the_cube_is_averaged_and_a_coarser_one_blended() {
    let lines = (0..1024 * 512).map(|at| [f32::from(at / 1024 % 2 == 0) * 2.0; 3]).collect();
    let cube = Cube::of(&Image::new(1024, 512, lines, true), 64);
    for normal in looks() {
        let [light, ..] = cube.sample(normal, 0.0);
        // (a cube's texel holds two and a half pairs of lines: its average is grey to a tenth; the nearest is 0 or 2)
        assert!((light - 1.0).abs() < 0.12, "{normal:?}: {light}");
    }
    let step = (0..8 * 4).map(|at| [f32::from(at % 8 >= 4); 3]).collect();
    let cube = Cube::of(&Image::new(8, 4, step, true), 64);
    // straight ahead is the middle of the image, half way between a black texel and a white one
    let [light, ..] = cube.sample([0.0, 0.0, 1.0], 0.0);
    assert!((light - 0.5).abs() < 0.01, "{light}");
}
