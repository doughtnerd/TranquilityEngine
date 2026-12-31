//! The analytic fog's text (CM4, task D12b; `shaders/lighting/fog.wgsl`, `shaders/fog/over.wgsl`), run on this machine by
//! naga's evaluator (`kernel_eval`): the pass over the opaque surfaces and the sky, and a blended surface's own, against
//! numbers worked out beside them: a uniform medium across the seam of the froxels, the height fog's integral summed
//! finely, a volume's, the distance fog's curve and the light of a lit fog.

mod kernel_eval;

use std::f64::consts::PI;

use kernel_eval::{word, Evaluator};
use render_shader::fog::{compose as compose_fog, Module, OVER_BYTES};
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::{bind, flag, LightingRow, Sun};
use render_shader::{compose, Define, COLOUR_SOURCE};

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn add(a: V3, b: V3, by: f64) -> V3 {
    [0, 1, 2].map(|k| a[k] + b[k] * by)
}
fn unit(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    a.map(|v| v / length)
}
fn floats(values: &[f64]) -> Vec<u32> {
    values.iter().map(|&v| (v as f32).to_bits()).collect()
}
fn row_words(row: &LightingRow) -> Vec<u32> {
    row.bytes().as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
}

/// `got` within a share `part` of `want`, or that much of `scale` where it is near nothing.
#[track_caller]
fn near(got: &[f64], want: &[f64], part: f64, scale: f64, what: &str) {
    assert_eq!(got.len(), want.len());
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() <= part * w.abs().max(scale), "{what}: {got:?}, not {want:?}");
    }
}

/// `front` before `back`: rgb the light, a what is let through.
fn before(front: [f64; 4], back: [f64; 4]) -> [f64; 4] {
    [0, 1, 2, 3].map(|k| if k == 3 { front[3] * back[3] } else { front[k] + front[3] * back[k] })
}
/// A fog of the colour `colour` that lets `through`.
fn of(colour: V3, through: f64) -> [f64; 4] {
    let [r, g, b] = colour.map(|c| c * (1.0 - through));
    [r, g, b, through]
}

/// Henyey and Greenstein's phase function.
fn phase(forward: f64, cosine: f64) -> f64 {
    let g2 = forward * forward;
    (1.0 - g2) / (4.0 * PI * (1.0 + g2 - 2.0 * forward * cosine).powf(1.5))
}

const NEAR: f64 = 0.1;
const FAR: f64 = 2000.0;
/// The view's rectangle in its target, pixels.
const RECT: [f64; 4] = [40.0, 20.0, 160.0, 90.0];

/// A camera at `eye` that looks along `forward`, level across: a metre deep it sees two metres across and one up, and an
/// orthographic one that much at any depth.
#[derive(Clone, Copy)]
struct Camera {
    eye: V3,
    forward: V3,
    flat: bool,
    /// Whether there is something behind the World for the fog to cover.
    covers: bool,
    /// What the fog over what is behind the World is worth in the scene's units.
    sky: f64,
}

impl Camera {
    fn axes(&self) -> [V3; 3] {
        let z = unit(self.forward);
        let x = unit([z[2], 0.0, -z[0]]);
        let y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
        [x, y, z]
    }
    /// The world to the view, by columns.
    fn view(&self) -> Vec<f64> {
        let axes = self.axes();
        let mut out = Vec::new();
        for k in 0..3 {
            out.extend([axes[0][k], axes[1][k], axes[2][k], 0.0]);
        }
        out.extend(axes.map(|axis| -dot(axis, self.eye)));
        out.push(1.0);
        out
    }
    fn world(&self) -> Vec<f64> {
        let mut out: Vec<f64> = self.axes().iter().flat_map(|axis| [axis[0], axis[1], axis[2], 0.0]).collect();
        out.extend([self.eye[0], self.eye[1], self.eye[2], 1.0]);
        out
    }
    fn lens(&self) -> [f64; 2] {
        if self.flat {
            [1.0 / (FAR - NEAR), -NEAR / (FAR - NEAR)]
        } else {
            [FAR / (FAR - NEAR), -FAR * NEAR / (FAR - NEAR)]
        }
    }
    /// What the depth buffer holds of a view depth.
    fn held(&self, depth: f64) -> f64 {
        let [scale, bias] = self.lens();
        if self.flat { scale * depth + bias } else { scale + bias / depth }
    }
    fn block(&self) -> Vec<u32> {
        let mut out = floats(&self.view());
        out.extend(floats(&self.world()));
        let [x, y, z] = self.eye;
        out.extend(floats(&[x, y, z, f64::from(u8::from(self.flat))]));
        let [left, top, width, height] = RECT;
        out.extend(floats(&[2.0 / width, -1.0 / height, -1.0 - 2.0 * left / width, 0.5 + top / height]));
        let [scale, bias] = self.lens();
        out.extend(floats(&[scale, bias, f64::from(u8::from(self.covers)), self.sky]));
        out.extend([0; 4]);
        assert_eq!(out.len() * 4, OVER_BYTES);
        out
    }
    /// Where the way through `pixel` begins and the point at the view depth `depth` on it.
    fn point(&self, pixel: [f64; 2], depth: f64) -> [V3; 2] {
        let [x, y, z] = self.axes();
        let across = [(pixel[0] - RECT[0]) / RECT[2] * 2.0 - 1.0, 0.5 - (pixel[1] - RECT[1]) / RECT[3]];
        let wide = if self.flat { 1.0 } else { depth };
        let point = add(add(add(self.eye, x, across[0] * wide), y, across[1] * wide), z, depth);
        [if self.flat { add(point, z, -depth) } else { self.eye }, point]
    }
}

const CAMERA: Camera = Camera { eye: [3.0, 8.0, -2.0], forward: [0.3, -0.25, 1.0], flat: false, covers: true, sky: 1.0 };

/// The fog pass's module, over `camera` and `row`; no froxels.
fn over(camera: &Camera, row: &LightingRow) -> Evaluator {
    over_block(&camera.block(), row)
}

fn over_block(block: &[u32], row: &LightingRow) -> Evaluator {
    let text = compose_fog(Module::Over).unwrap_or_else(|e| panic!("{e}")).into_text();
    let mut module = Evaluator::new(&text);
    module.bind("view", block.to_vec());
    module.bind("lighting", row_words(row));
    module
}

/// The fog at `pixel` over a surface at the view depth `depth`; over the sky with none.
fn fog_at(module: &mut Evaluator, camera: &Camera, pixel: [f64; 2], depth: Option<f64>) -> Vec<f64> {
    let held = depth.map_or(1.0, |depth| camera.held(depth));
    let answer = module.call("fog_at", &floats(&[pixel[0], pixel[1], held]));
    answer.iter().map(|&v| f64::from(f32::from_bits(word(v)))).collect()
}

const PIXELS: [[f64; 2]; 3] = [[120.5, 64.5], [41.5, 21.5], [190.5, 100.5]];

/// A row whose height fog is `density` up to `base` and thins by `falloff` above, and of the colour `colour`.
fn height(density: f64, base: f64, falloff: f64, colour: V3) -> LightingRow {
    let mut row = LightingRow::NONE;
    row.counts[0] |= flag::FOG_HEIGHT;
    row.height_fog = [density as f32, base as f32, falloff as f32, 0.0];
    let [r, g, b] = colour.map(|c| c as f32);
    row.height_fog_colour = [r, g, b, 0.0];
    row.fog_colour = [r, g, b, 0.0];
    row
}

/// The requirement of ruling R165: a medium that is the same everywhere, held by the froxels up to where they end and in
/// closed form from there, lit by one sun and by the light from all around, is Beer's law and the light it takes at every
/// depth: before the seam, at it, and past it, for a surface and for the sky.
#[test]
fn a_uniform_medium_across_the_seam_is_the_closed_form_at_every_depth() {
    let (taken, albedo, radiance, ambient) = (0.03, [0.9, 0.6, 0.3], [2.0, 3.0, 5.0], [0.05, 0.1, 0.2]);
    let direction = unit([0.4, -0.8, 0.5]);
    let (start, end, slices) = (0.5, 30.0, 64.0f64);
    let scale = ((slices / 32.0).exp2() - 1.0) / (end - start);
    for forward in [0.0, 0.6, -0.4] {
        let camera = CAMERA;
        let mut row = height(taken, 1e6, 0.5, albedo);
        let [x, y, z] = direction.map(|v| v as f32);
        let [r, g, b] = radiance.map(|v| v as f32);
        row.suns[0] = Sun { direction: [x, y, z, Sun::RADIUS], radiance: [r, g, b, 0.0], which: [0, 0, 1, 0] };
        row.counts[1] = 1;
        row.ambient_radiance = [ambient[0] as f32, ambient[1] as f32, ambient[2] as f32, 0.0];
        row.fog_light = [1.0, forward as f32, 0.0, 0.0];
        // (the sky is behind it whole)
        row.fog[3] = 1.0;
        row.counts[0] |= flag::FROXELS;
        row.froxels = [start as f32, scale as f32, end as f32, 16.0];
        row.rect = RECT.map(|v| v as f32);
        for pixel in PIXELS {
            let [_, one] = camera.point(pixel, 1.0);
            let way = add(one, camera.eye, -1.0);
            let slant = dot(way, way).sqrt();
            let turned = phase(forward, -dot(direction, unit(way)));
            let light = [0, 1, 2].map(|k| albedo[k] * (radiance[k] * turned + ambient[k]));
            // (the first metre has none: the froxels begin where the view does)
            let closed = move |depth: f64| of(light, (-taken * (depth - start).max(0.0) * slant).exp());
            let mut module = over(&camera, &row);
            module.volume_sizes(move |group, binding| {
                assert_eq!((group, binding), (3, bind::FROXELS));
                [10, 6, slices as u32]
            });
            // what the walk leaves in a slice is the closed form at its far side (`tests/fog.rs`)
            module.textures(move |read| {
                assert_eq!((read.group, read.binding), (3, bind::FROXELS));
                let slice = f64::from(f32::from_bits(read.at[2])) * slices + 0.5;
                closed(start + ((slice / 32.0).exp2() - 1.0) / scale).map(|v| (v as f32).to_bits())
            });
            for depth in [5.0, 29.0, 29.99, 30.0, 30.01, 31.0, 60.0, 250.0] {
                let got = fog_at(&mut module, &camera, pixel, Some(depth));
                near(&got, &closed(depth), 3e-4, light[2], &format!("{forward} {pixel:?} at {depth} m"));
            }
            let sky = fog_at(&mut module, &camera, pixel, None);
            near(&sky, &closed(end + 1e5), 1e-4, light[2], &format!("{forward} {pixel:?}, the sky"));
        }
    }
}

/// The optical depth between two points, summed in small steps.
fn summed(from: V3, to: V3, density: impl Fn(V3) -> f64) -> f64 {
    let steps = 200_000;
    let step = add(to, from, -1.0).map(|v| v / f64::from(steps));
    let sum: f64 = (0..steps).map(|i| density(add(from, step, f64::from(i) + 0.5))).sum();
    sum * dot(step, step).sqrt()
}

/// The survey's fault 2: exact for a way that crosses the base, from either side, and for one on either side of it.
#[test]
fn the_height_fogs_integral_is_the_sum_of_its_air_whichever_side_of_the_base_a_way_is_on() {
    let mut module = over(&CAMERA, &LightingRow::NONE);
    let mut optical = |from: f64, to: f64, metres: f64| {
        let answer = module.call("height_optical", &floats(&[0.04, 5.0, 0.35, from, to, metres]));
        f64::from(f32::from_bits(word(answer[0])))
    };
    for (from, to) in [
        (12.0, 30.0), // above it, up and down
        (30.0, 7.0),
        (9.0, -20.0), // through it, down and up
        (-20.0, 9.0),
        (5.0, 40.0),
        (5.0, -40.0),
        (5.001, 4.999), // hardly through
        (-3.0, -40.0),  // under it
        (2.0, 2.0),     // level, under and over
        (8.0, 8.0),
        (8.0, 8.000001),
        (60.0, 59.99999),
        (6.0, 6.02), // a slope so small that a difference of exponentials has no digits left
    ] {
        let length: f64 = 100.0;
        let across = (length * length - (to - from) * (to - from)).sqrt();
        let want = summed([0.0, from, 0.0], [across, to, 0.0], |p| 0.04 * (-0.35 * (p[1] - 5.0).max(0.0)).exp());
        near(&[optical(from, to, length)], &[want], 2e-5, 0.0, &format!("from {from} to {to}"));
    }
}

#[test]
fn the_height_fog_over_a_surface_and_the_sky_is_of_the_way_from_the_camera() {
    let colour = [0.5, 0.7, 0.9];
    // (the camera is 8 m up, 3 above the base, and looks down)
    for flat in [false, true] {
        let camera = Camera { flat, ..CAMERA };
        let mut row = height(0.02, 5.0, 0.2, colour);
        row.height_fog[3] = f32::from(u8::from(flat));
        row.fog[3] = 0.75;
        let air = |p: V3| 0.02 * (-0.2 * (p[1] - 5.0).max(0.0)).exp();
        let mut module = over(&camera, &row);
        for pixel in PIXELS {
            for depth in [2.0, 40.0, 700.0] {
                let [begin, point] = camera.point(pixel, depth);
                let want = of(colour, (-summed(begin, point, air)).exp());
                let got = fog_at(&mut module, &camera, pixel, Some(depth));
                near(&got, &want, 2e-3, 0.1, &format!("{flat} {pixel:?} at {depth} m"));
            }
            // the sky has the share the Fog says, of what is met on 20 km
            let [begin, one] = camera.point(pixel, 1.0);
            let far = add(begin, unit(add(one, begin, -1.0)), 20_000.0);
            let covered = 0.75 * (1.0 - (-summed(begin, far, air)).exp());
            let got = fog_at(&mut module, &camera, pixel, None);
            near(&got, &of(colour, 1.0 - covered), 2e-3, 0.1, &format!("{flat} {pixel:?}, the sky"));
        }
        // and a view with nothing behind the World is left as it is there
        let clear = Camera { covers: false, ..camera };
        let got = fog_at(&mut over(&clear, &row), &clear, PIXELS[0], None);
        assert_eq!(got, [0.0, 0.0, 0.0, 1.0]);
    }
}

/// What a mirror on the ground shows is seen from under it, by a lens whose near plane is the mirror: its fog is that of
/// the way from the mirror on, and with the fog before the mirror laid over it, that of the whole way.
#[test]
fn a_mirrors_picture_has_the_fog_from_the_mirror_on() {
    let colour = [0.5, 0.7, 0.9];
    let camera = Camera { eye: [3.0, -6.0, -2.0], forward: [0.3, 0.6, 1.0], ..CAMERA };
    let row = height(0.02, 2.0, 0.2, colour);
    let air = |p: V3| 0.02 * (-0.2 * (p[1] - 2.0).max(0.0)).exp();
    // the ground (y = 0) by the view's axes: a point's height over it is its depth in the buffer times its view depth
    let [x, y, z] = camera.axes();
    let share = 0.5;
    let mut block = camera.block();
    block[40..42].copy_from_slice(&floats(&[share * z[1], share * camera.eye[1]]));
    block[44..47].copy_from_slice(&floats(&[share * x[1], share * y[1], 1.0]));
    let mut module = over_block(&block, &row);
    for pixel in PIXELS {
        let [eye, one] = camera.point(pixel, 1.0);
        let mirror = -eye[1] / (one[1] - eye[1]);
        assert!(mirror > 0.0, "{pixel:?} sees the mirror");
        let [_, on] = camera.point(pixel, mirror);
        for past in [0.5, 30.0, 400.0] {
            let [_, point] = camera.point(pixel, mirror + past);
            let held = share * point[1] / (mirror + past);
            let answer = module.call("fog_shown", &floats(&[pixel[0], pixel[1], held]));
            let got: Vec<f64> = answer.iter().map(|&v| f64::from(f32::from_bits(word(v)))).collect();
            let want = of(colour, (-summed(on, point, air)).exp());
            near(&got, &want, 4e-3, 0.1, &format!("{pixel:?}, {past} m past the mirror"));
            let whole = of(colour, (-summed(eye, point, air)).exp());
            let front = of(colour, (-summed(eye, on, air)).exp());
            near(&before(front, got.try_into().unwrap()), &whole, 4e-3, 0.1, "the whole way");
        }
    }
}

#[test]
fn the_distance_fog_is_on_its_modes_curve_and_lies_behind_the_froxels_whole() {
    let colour = [0.2, 0.4, 0.8];
    let camera = CAMERA;
    let pixel = PIXELS[1];
    let mut row = LightingRow::NONE;
    row.fog_colour = [0.2, 0.4, 0.8, 2.0];
    // 0.01 a metre, with the power that is on Babylon's fog taken out of it
    row.fog = [0.0, 0.0, (0.01 / 2.2f64.sqrt()) as f32, 0.0];
    row.counts[0] |= flag::FOG_DISTANCE;
    let whole = |depth: f64| {
        let [begin, point] = camera.point(pixel, depth);
        let way = add(point, begin, -1.0);
        dot(way, way).sqrt()
    };
    let mut module = over(&camera, &row);
    for depth in [1.0, 50.0, 200.0] {
        let want = of(colour, (-(0.01 * whole(depth)).powi(2)).exp());
        near(&fog_at(&mut module, &camera, pixel, Some(depth)), &want, 1e-3, 0.1, &format!("squared, {depth} m"));
    }
    // the sky has what `skyboxFog` says and no more
    assert_eq!(fog_at(&mut module, &camera, pixel, None), [0.0, 0.0, 0.0, 1.0]);
    // linear
    row.fog_colour[3] = 3.0;
    row.fog = [20.0, 120.0, 0.0, 0.3];
    let mut module = over(&camera, &row);
    for depth in [5.0, 20.0, 60.0, 119.0, 400.0] {
        let want = of(colour, ((120.0 - whole(depth)) / 100.0).clamp(0.0, 1.0).powf(2.2));
        near(&fog_at(&mut module, &camera, pixel, Some(depth)), &want, 1e-3, 0.1, &format!("linear, {depth} m"));
    }
    near(&fog_at(&mut module, &camera, pixel, None), &of(colour, 0.7), 1e-5, 0.1, "the sky");
    // over a sky in the sun's own units an unlit colour is worth that much more light, and hides as much; a surface's stays
    let bright = Camera { sky: 50.0, ..camera };
    let mut module = over(&bright, &row);
    let [r, g, b, clear] = of(colour, 0.7);
    near(&fog_at(&mut module, &bright, pixel, None), &[50.0 * r, 50.0 * g, 50.0 * b, clear], 1e-3, 0.1, "a sky in the sun's units");
    near(&fog_at(&mut module, &bright, pixel, Some(400.0)), &of(colour, 0.0), 1e-3, 0.1, "a surface before it");
    // Froxels in front hold none of it: it is over the whole way behind them.
    row.counts[0] |= flag::FROXELS;
    row.froxels = [0.5, 0.1, 30.0, 16.0];
    row.rect = RECT.map(|v| v as f32);
    let front = [0.1, 0.2, 0.3, 0.5];
    let mut module = over(&camera, &row);
    module.volume_sizes(|_, _| [10, 6, 64]);
    module.textures(move |_| front.map(|v: f64| (v as f32).to_bits()));
    let want = before(front, of(colour, ((120.0 - whole(60.0)) / 100.0).powf(2.2)));
    near(&fog_at(&mut module, &camera, pixel, Some(60.0)), &want, 1e-3, 0.1, "behind the froxels");
}

/// Two balls on the way, one of them stretched and thinning to its edge.
fn volumes(row: &mut LightingRow) -> Vec<u32> {
    let mut words = vec![0; 8]; // what other records are before them
    // a ball of 6 m about `middle`; and one twice as wide as high
    for (scale, middle, look, falloff) in [
        ([6.0, 6.0, 6.0], MIDDLES[0], LOOKS[0], 0.0),
        ([10.0, 5.0, 10.0], MIDDLES[1], LOOKS[1], 0.8),
    ] {
        for axis in 0..3 {
            let mut line = [0.0; 4];
            line[axis] = 1.0 / scale[axis];
            line[3] = -middle[axis] / scale[axis];
            words.extend(floats(&line));
        }
        words.extend(floats(&look));
        words.extend(floats(&[falloff, 0.0, 0.0, 0.0]));
    }
    row.fog_light[2] = 2.0;
    row.fog_light[3] = 2.0;
    words
}
const MIDDLES: [V3; 2] = [[11.5, 1.0, 26.0], [15.0, -1.0, 37.0]];
const LOOKS: [[f64; 4]; 2] = [[1.0, 0.2, 0.1, 0.09], [0.1, 0.3, 1.0, 0.05]];

/// The density of each volume at `p`.
fn volume_air(p: V3) -> [f64; 2] {
    let share = |scale: V3, middle: V3| {
        let place = [0, 1, 2].map(|k| (p[k] - middle[k]) / scale[k]);
        dot(place, place)
    };
    let first = share([6.0; 3], MIDDLES[0]);
    let second = share([10.0, 5.0, 10.0], MIDDLES[1]);
    [
        if first < 1.0 { LOOKS[0][3] } else { 0.0 },
        if second < 1.0 { LOOKS[1][3] * (1.0 - 0.8 * second) } else { 0.0 },
    ]
}

#[test]
fn a_volume_is_the_sum_of_its_air_on_the_way_past_the_froxels_and_a_blended_surface_has_the_same() {
    let camera = CAMERA;
    let colour = [0.5, 0.7, 0.9];
    let mut row = height(0.004, 5.0, 0.2, colour);
    row.fog[3] = 1.0;
    let captures = volumes(&mut row);
    // the froxels, if there are any, end inside the first
    for end in [0.0, 27.0] {
        if end > 0.0 {
            row.counts[0] |= flag::FROXELS;
            row.froxels = [0.5, 0.1, end as f32, 16.0];
            row.rect = RECT.map(|v| v as f32);
        }
        let front = [0.0, 0.0, 0.0, 1.0f32].map(f32::to_bits);
        let mut module = over(&camera, &row);
        module.bind("captures", captures.clone());
        module.volume_sizes(|_, _| [10, 6, 64]);
        module.textures(move |_| front);
        let variant = GeometryVariant::new(GeometryVariant::NORMAL).defines();
        let defines = [&variant[..], &[Define::on("BLENDED")]].concat();
        let text = compose("colour", COLOUR_SOURCE, &defines, &render_shader::colour::LIBRARY[..]).unwrap().into_text();
        let mut surface = Evaluator::new(&text);
        surface.bind("lighting", row_words(&row));
        surface.bind("captures", captures.clone());
        let mut block = vec![0; surface.words_of("view").expect("the view's block")];
        block[32..48].copy_from_slice(&floats(&camera.view()));
        block[52..55].copy_from_slice(&floats(&camera.eye));
        surface.bind("view", block);
        let mut met = 0;
        for pixel in [[120.5, 64.5], [125.5, 62.5], [114.5, 68.5], [60.5, 40.5]] {
            for depth in [26.0, 31.0, 60.0, 300.0] {
                let [eye, point] = camera.point(pixel, depth);
                let begin = add(eye, add(point, eye, -1.0), (end / depth).min(1.0));
                let thick = [0, 1].map(|at| summed(begin, point, |p| volume_air(p)[at]));
                let whole: f64 = thick.iter().sum();
                let mean = [0, 1, 2].map(|k| (LOOKS[0][k] * thick[0] + LOOKS[1][k] * thick[1]) / whole.max(1e-9));
                let air = |p: V3| 0.004 * (-0.2 * (p[1] - 5.0).max(0.0)).exp();
                let want = before(of(mean, (-whole).exp()), of(colour, (-summed(begin, point, air)).exp()));
                let what = format!("froxels to {end}, {pixel:?} at {depth} m");
                near(&fog_at(&mut module, &camera, pixel, Some(depth)), &want, 2e-3, 0.1, &what);
                met += i32::from(whole > 0.0);
                // `height_fog` of a pixel of the light 2 there, by the colour pass's module
                let mut arguments = floats(&[2.0; 3]);
                let mut p = vec![0; surface_point_words()];
                p[..3].copy_from_slice(&floats(&point));
                arguments.extend(p);
                let got: Vec<f64> = surface
                    .call("height_fog", &arguments)
                    .iter()
                    .map(|&v| f64::from(f32::from_bits(word(v))))
                    .collect();
                near(&got, &[0, 1, 2].map(|k| want[k] + 2.0 * want[3]), 2e-3, 0.1, &format!("blended, {what}"));
            }
        }
        assert!(met >= 6, "{met} ways through a volume");
    }
}

/// `LitPoint`'s words.
fn surface_point_words() -> usize {
    36
}
