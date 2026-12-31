//! Light cookies and profiles (task D9b), run by naga's own evaluator.
//!
//! 1. The pictures as `shaders/cookies/atlas.wgsl` draws them, held to what they stand for: an image that is a function of
//!    the place, or of the direction, must come out as that function of the place its texel is read for.
//! 2. The reads of `lighting/cookies.wgsl` in the whole lit fragment. The atlas's answer is where it was read (its place and
//!    its level), so what a light's cookie does to the pixel says where the light looked, which is worked out here in 64 bits,
//!    the level by the pixels beside it.

mod kernel_eval;

use std::f64::consts::{PI, TAU};

use kernel_eval::Evaluator;
use naga::Literal;
use render_shader::geometry::{GeometryVariant, MaterialValues, ViewValues, MATERIAL_BYTES, VIEW_RECORD_BYTES};
use render_shader::lighting::{bind, flag, table, LightRecord, LightingRow, Sun};

const ATLAS: &str = include_str!("../../../shaders/cookies/atlas.wgsl");
/// `render_abi::tables::cookie_projection`, which are `light_kind` numbers but for one.
const TO_SPOT: u32 = 1;
const TO_POINT: u32 = 2;
const TO_SUN: u32 = 3;
const TO_AREA: u32 = 4;
/// `render_abi::tables::light_kind`.
const POINT: u8 = 1;
const SPOT: u8 = 2;
const AREA: u8 = 4;
const BORDER: i32 = 4;

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn add(a: V3, b: V3, by: f64) -> V3 {
    [0, 1, 2].map(|k| a[k] + b[k] * by)
}
fn unit(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    a.map(|v| v / length)
}
fn single(v: V3) -> [f32; 3] {
    v.map(|v| v as f32)
}
fn bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|v| v.to_bits()).collect()
}
fn floats(values: &[Literal]) -> Vec<f64> {
    values
        .iter()
        .map(|value| match value {
            Literal::F32(v) => f64::from(*v),
            other => panic!("{other:?}"),
        })
        .collect()
}
fn colour(values: &[Literal]) -> V3 {
    let v = floats(values);
    [v[0], v[1], v[2]]
}
#[track_caller]
fn near(got: V3, wanted: V3, by: f64, what: &dyn std::fmt::Debug) {
    assert!((0..3).all(|k| (got[k] - wanted[k]).abs() <= by), "{got:?}, not {wanted:?}: {what:?}");
}

/// The direction a place of the octahedral square stands for (Cigolle and others 2014, +Z in the middle).
fn way_of(u: f64, v: f64) -> V3 {
    let (x, y) = (u * 2.0 - 1.0, v * 2.0 - 1.0);
    let z = 1.0 - x.abs() - y.abs();
    if z >= 0.0 {
        return unit([x, y, z]);
    }
    unit([(1.0 - y.abs()).copysign(x), (1.0 - x.abs()).copysign(y), z])
}

// ---------------------------------------------------------------------------------------------------------------------
// The pictures.

/// A cookie of `rect` for `projects`, whose source is `size` texels of `texel`; linear light, straight alpha, its bottom row
/// first.
fn drawing(projects: u32, rect: [i32; 4], size: [i32; 2], texel: impl Fn(i32, i32) -> [f32; 4] + 'static) -> Evaluator {
    let mut module = Evaluator::new(ATLAS);
    let mut block = vec![0; 64 * 8];
    let one: Vec<u32> = rect.iter().map(|&v| v as u32).chain([projects, 5, 1024, 1088]).collect();
    block[3 * 8..][..8].copy_from_slice(&one);
    module.bind("cookies", block);
    module.texture_sizes(move |_, _| size.map(|v| v as u32));
    module.textures(move |read| {
        let [x, y] = [read.at[0] as i32, read.at[1] as i32];
        assert!(x >= 0 && y >= 0 && x < size[0] && y < size[1], "a read off the source: {x} {y}");
        texel(x, y).map(f32::to_bits)
    });
    module
}

/// The texel `at` of level `level` of cookie 3.
fn drawn(module: &mut Evaluator, at: [i32; 2], level: u32) -> V3 {
    let entry = if level == 0 { "fs_picture" } else { "fs_level" };
    let mut words = bits(&[at[0] as f32 + 0.5, at[1] as f32 + 0.5, 0.0, 1.0]);
    words.extend([3, level]);
    let out = module.call(entry, &words);
    assert_eq!(floats(&out)[3], 1.0);
    colour(&out)
}

#[test]
fn a_flat_picture_is_the_images_colour_times_its_alpha_bottom_row_first() {
    // red across, green up, blue of alpha alone
    let image = |w: i32, h: i32| {
        move |x: i32, y: i32| {
            let [u, v] = [(x as f32 + 0.5) / w as f32, (y as f32 + 0.5) / h as f32];
            [u, v, 1.0, 0.5 + 0.25 * u]
        }
    };
    let rect = [100, 40, 32, 16];
    for (projects, [w, h]) in [(TO_SPOT, [32, 16]), (TO_AREA, [128, 64]), (TO_SUN, [32, 32])] {
        let mut module = drawing(projects, rect, [w, h], image(w, h));
        for [i, j] in [[2, 3], [17, 9], [30, 12]] {
            let [u, v] = [(f64::from(i) + 0.5) / 32.0, (f64::from(j) + 0.5) / 16.0];
            let alpha = 0.5 + 0.25 * u;
            let got = drawn(&mut module, [100 + i, 40 + j], 0);
            near(got, [u * alpha, v * alpha, alpha], 1.0 / f64::from(w * w), &(projects, i, j));
        }
        // the border: a picture that is held by its edge, or that begins again
        let at = |x: i32, y: i32| (100 + x, 40 + y);
        for [x, y] in [[-1, 5], [-BORDER, 20 - 1], [32, 2], [35, -3], [7, 16]] {
            let (from, to) = (at(x, y), if projects == TO_SUN {
                at(x.rem_euclid(32), y.rem_euclid(16))
            } else {
                at(x.clamp(0, 31), y.clamp(0, 15))
            });
            let (from, to) = (drawn(&mut module, [from.0, from.1], 0), drawn(&mut module, [to.0, to.1], 0));
            assert_eq!(from, to, "{projects} {x} {y}");
        }
    }
}

/// An image eight times as large as its cookie gives the mean of all its texels: a fine pattern is grey, not one of its own.
#[test]
fn a_large_image_is_averaged_not_picked() {
    let mut module = drawing(TO_SPOT, [4, 4, 16, 16], [128, 128], |x, y| [((x ^ y) & 1) as f32; 4]);
    for at in [[4, 4], [11, 9], [19, 19]] {
        near(drawn(&mut module, at, 0), [0.5; 3], 1e-6, &at);
    }
}

/// The six faces as a cube map has them: the direction each looks in, and what is right and up of it seen from inside.
const FACES: [[V3; 3]; 6] = [
    [[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]],
    [[-1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]],
    [[0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, -1.0]],
    [[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]],
    [[0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
    [[0.0, 0.0, -1.0], [-1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
];

fn sky(way: V3) -> [f32; 4] {
    [way[0], way[1], way[2]].map(|v| (0.5 + 0.5 * v) as f32).into_iter().chain([1.0]).collect::<Vec<_>>().try_into().unwrap()
}

#[test]
fn a_point_lights_picture_is_its_cube_in_every_layout_or_its_panorama_by_direction() {
    let side = 32;
    // where each face is, columns from the left and rows from the top; a vertical cross has its back face upside down
    let layouts: [([i32; 2], [[i32; 2]; 6], bool); 4] = [
        ([6, 1], [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]], false),
        ([1, 6], [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5]], false),
        ([4, 3], [[2, 1], [0, 1], [1, 0], [1, 2], [1, 1], [3, 1]], false),
        ([3, 4], [[2, 1], [0, 1], [1, 0], [1, 2], [1, 1], [1, 3]], true),
    ];
    let check = |module: &mut Evaluator, by: f64, what: &dyn std::fmt::Debug| {
        for i in 0..11 {
            for j in 0..11 {
                let at = [i * 6 + 1, j * 6 + 1];
                let way = way_of((f64::from(at[0]) + 0.5) / 64.0, (f64::from(at[1]) + 0.5) / 64.0);
                near(drawn(module, [4 + at[0], 4 + at[1]], 0), way.map(|v| 0.5 + 0.5 * v), by, &(what, at, way));
            }
        }
    };
    for ([columns, rows], places, turned) in layouts {
        let size = [columns * side, rows * side];
        let mut module = drawing(TO_POINT, [4, 4, 64, 64], size, move |x, y| {
            let top = rows * side - 1 - y;
            let Some(face) = places.iter().position(|&place| place == [x / side, top / side]) else {
                return [9.0; 4];
            };
            let on = |v: i32| (f64::from(v % side) + 0.5) / f64::from(side) * 2.0 - 1.0;
            let sign = if turned && face == 5 { -1.0 } else { 1.0 };
            let [ahead, right, up] = FACES[face];
            sky(unit(add(add(ahead, right, on(x) * sign), up, -on(top) * sign)))
        });
        check(&mut module, 0.03, &(columns, rows));
    }
    // longitude about +Y from +Z in the middle, latitude up
    let mut panorama = drawing(TO_POINT, [4, 4, 64, 64], [128, 64], |x, y| {
        let (around, up) = ((f64::from(x) + 0.5) / 128.0 * TAU - PI, (f64::from(y) + 0.5) / 64.0 * PI - PI / 2.0);
        sky([around.sin() * up.cos(), up.sin(), around.cos() * up.cos()])
    });
    check(&mut panorama, 0.05, &"a panorama");
}

/// Over a side of the octahedral square its map goes on mirrored: a side's two halves are the same directions.
#[test]
fn a_point_lights_border_goes_on_over_the_fold() {
    near(way_of(0.0, 0.2), way_of(0.0, 0.8), 1e-12, &"the fold");
    let mut module = drawing(TO_POINT, [4, 4, 64, 64], [128, 64], |x, y| [x as f32, y as f32, 1.0, 1.0]);
    for along in [0, 9, 31, 50, 63] {
        for past in 1..=BORDER {
            let (near, far) = (past - 1, 64 - past);
            for (outside, inside) in [
                ([-past, along], [near, 63 - along]),
                ([63 + past, along], [far, 63 - along]),
                ([along, -past], [63 - along, near]),
                ([along, 63 + past], [63 - along, far]),
            ] {
                let [a, b] = [outside, inside].map(|[x, y]| drawn(&mut module, [x + 4, y + 4], 0));
                assert_eq!(a, b, "{outside:?}");
            }
        }
    }
}

#[test]
fn a_level_is_the_mean_of_the_four_under_it_and_a_rectangle_lights_a_gaussians() {
    let above = |x: i32, y: i32| [(x * 7 + y * 13) as f32 / 1000.0, (x % 3) as f32, 1.0, 1.0];
    let rect = [20, 12, 32, 16];
    // (the slot's texels 16 to 56 and 8 to 32: at level 1, 8 to 28 and 4 to 16)
    let mut module = drawing(TO_SPOT, rect, [512, 512], above);
    for at in [[8, 4], [13, 9], [27, 15]] {
        let four = [0, 1, 2, 3].map(|k| above(at[0] * 2 + (k & 1), at[1] * 2 + (k >> 1)));
        let mean = [0, 1, 2].map(|c| four.iter().map(|t| f64::from(t[c])).sum::<f64>() / 4.0);
        near(drawn(&mut module, at, 1), mean, 1e-5, &at);
    }
    let mut module = drawing(TO_AREA, rect, [512, 512], above);
    for at in [[8, 4], [13, 9], [27, 15]] {
        let mut wanted = [0.0; 3];
        for (dy, wy) in [(-1, 1.0), (0, 3.0), (1, 3.0), (2, 1.0)] {
            for (dx, wx) in [(-1, 1.0), (0, 3.0), (1, 3.0), (2, 1.0)] {
                // nothing of a neighbour
                let t = above((at[0] * 2 + dx).clamp(16, 55), (at[1] * 2 + dy).clamp(8, 31));
                wanted = [0, 1, 2].map(|c| wanted[c] + f64::from(t[c]) * wx * wy / 64.0);
            }
        }
        near(drawn(&mut module, at, 1), wanted, 1e-5, &at);
    }
}

/// The quad of a level covers the texels that lie whole in the slot, no texel of a neighbour's, whatever the alignment.
#[test]
fn a_levels_quad_is_its_whole_texels_and_no_neighbours() {
    let rect = [21, 12, 32, 16];
    let mut module = drawing(TO_SPOT, rect, [1, 1], |_, _| [0.0; 4]);
    for level in 0..4u32 {
        let texel = f64::from(1 << level);
        let size = [1024 >> level, 1088 >> level].map(f64::from);
        let corners: Vec<[f64; 2]> = (0..6)
            .map(|vertex| {
                let out = module.call("vs_cookie", &[level * 6 + vertex, 3]);
                assert!(matches!(out[4..], [Literal::U32(3), Literal::U32(l)] if l == level), "{out:?}");
                let clip = floats(&out[..4]);
                [(clip[0] + 1.0) / 2.0 * size[0], (1.0 - clip[1]) / 2.0 * size[1]]
            })
            .collect();
        for axis in 0..2 {
            let from = (f64::from(rect[axis] - BORDER) / texel).ceil();
            let end = (f64::from(rect[axis] + rect[axis + 2] + BORDER) / texel).floor();
            let places: Vec<f64> = corners.iter().map(|c| c[axis]).collect();
            let (low, high) = (places.iter().cloned().fold(f64::MAX, f64::min), places.iter().cloned().fold(f64::MIN, f64::max));
            assert!((low - from).abs() < 1e-3 && (high - end).abs() < 1e-3, "{level} {axis}: {low} {high}, not {from} {end}");
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The reads.

const SIDE: f64 = 1024.0;
const HEIGHT: f64 = SIDE + 64.0;
/// The picture's rectangle in the atlas, and its last level.
const RECT: [f64; 4] = [260.0, 132.0, 256.0, 128.0];
const LAST: f64 = 5.0;

/// A pixel of a view of 640 by 360, and the plane it sees.
#[derive(Clone, Copy, Debug)]
struct Pixel {
    eye: V3,
    axes: [V3; 3],
    position: V3,
    normal: V3,
}

impl Pixel {
    fn new(eye: V3, position: V3, normal: V3) -> Pixel {
        // the pixel is off the middle of its view
        let ahead = unit(add(unit(add(position, eye, -1.0)), [0.12, 0.05, -0.08], 1.0));
        let right = unit(cross([0.0, 1.0, 0.0], ahead));
        Pixel { eye, axes: [right, cross(ahead, right), ahead], position, normal: unit(normal) }
    }

    /// The matrix, column by column: half the field of view up is 45 degrees.
    fn view_projection(&self) -> [f32; 16] {
        let (near, far) = (0.1, 200.0);
        let [x, y, z] = self.axes;
        let rows = [
            [x.map(|v| v * 360.0 / 640.0), [-dot(x, self.eye) * 360.0 / 640.0, 0.0, 0.0]],
            [y, [-dot(y, self.eye), 0.0, 0.0]],
            [z.map(|v| v * far / (far - near)), [-dot(z, self.eye) * far / (far - near) - near * far / (far - near), 0.0, 0.0]],
            [z, [-dot(z, self.eye), 0.0, 0.0]],
        ];
        core::array::from_fn(|k| {
            let (column, row) = (k / 4, k % 4);
            (if column < 3 { rows[row][0][column] } else { rows[row][1][0] }) as f32
        })
    }

    /// Where the plane is seen a small part `by` of a pixel to the right and down, less where this pixel sees it, a pixel.
    fn steps(&self) -> [V3; 2] {
        let to = add(self.position, self.eye, -1.0);
        let depth = dot(to, self.axes[2]);
        let by = 1e-4;
        [(self.axes[0], by), (self.axes[1], -by)].map(|(axis, by)| {
            let way = add(to, axis, by * depth / 180.0);
            let far = dot(to, self.normal) / dot(way, self.normal);
            add(way, to, -1.0 / far).map(|v| v * far / by.abs())
        })
    }
}

/// A frame of one light, and the pixel it is seen at.
#[derive(Clone)]
struct Shade {
    pixel: Pixel,
    row: LightingRow,
    records: Vec<LightRecord>,
    captures: Vec<u32>,
}

impl Shade {
    /// The colour the pixel has where the atlas answers `atlas`.
    fn colour(&self, text: &str, atlas: impl Fn(&[u32], Option<f32>) -> [f32; 4] + 'static) -> V3 {
        let mut module = Evaluator::new(text);
        module.texture_sizes(|group, binding| {
            assert_eq!((group, binding), (3, bind::LIGHT_ATLAS));
            [SIDE as u32, HEIGHT as u32]
        });
        module.textures(move |read| match (read.group, read.binding) {
            // (a table with no highlight: the pixel's light is its diffuse alone)
            (3, bind::LUTS) if read.level == Some((table::AREA as f32).to_bits()) => [1.0, 0.0, 0.0, 1.0].map(f32::to_bits),
            (3, bind::LUTS) => [0.1, 0.8, 0.0, 0.0].map(f32::to_bits),
            (3, bind::LIGHT_ATLAS) => {
                assert_eq!(read.layer, Some(0));
                atlas(&read.at, read.level.map(f32::from_bits)).map(f32::to_bits)
            }
            _ => panic!("a texture no light of these has: {read:?}"),
        });
        let mut view = ViewValues { eye: single(self.pixel.eye), view_projection: self.pixel.view_projection(), ..ViewValues::default() };
        for (k, axis) in self.pixel.axes.iter().enumerate() {
            for c in 0..3 {
                view.view[c * 4 + k] = axis[c] as f32;
            }
            view.view[12 + k] = -dot(*axis, self.pixel.eye) as f32;
        }
        view.view[15] = 1.0;
        let mut out = [0.0; VIEW_RECORD_BYTES / 4];
        view.write(&mut out);
        let mut values = [0.0; MATERIAL_BYTES / 4];
        let material = MaterialValues {
            base_colour: [1.0; 4],
            emissive: [0.0; 3],
            metal: 0.0,
            roughness: 1.0,
            normal_scale: 1.0,
            alpha_cutoff: 0.5,
            reactive: 0.0,
            dielectric_f0: 0.0,
            uv_transform: [1.0, 1.0, 0.0, 0.0],
            uv_turn: [0.0, 0.0],
        };
        material.write(&mut values);
        for (name, mut words) in [("view", bits(&out)), ("material", bits(&values))] {
            words.truncate(module.words_of(name).expect("a block of the template"));
            module.bind(name, words);
        }
        module.bind("area_lobe_held", bits(&[-1.0; 12]));
        module.bind("lighting", self.row.bytes().chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect());
        module.bind("lights", self.records.iter().flat_map(|record| *record.words()).collect());
        module.bind("clusters", vec![0; 4]);
        module.bind("captures", self.captures.clone());
        let pixel = &self.pixel;
        let depth = dot(add(pixel.position, pixel.eye, -1.0), pixel.axes[2]);
        let arguments: Vec<u32> = module
            .parameters("colour")
            .iter()
            .flat_map(|(name, _)| match name.as_str() {
                "position" => bits(&[320.5, 180.5, 0.5, 1.0]),
                "world_position" => bits(&single(pixel.position)),
                "normal" => bits(&single(pixel.normal)),
                "view_z" => bits(&[depth as f32]),
                "front" => vec![1],
                "flags" => vec![0],
                "lit" => vec![1, 0],
                other => panic!("{other}"),
            })
            .collect();
        colour(&module.call("colour", &arguments))
    }

    /// Where the light reads its picture: the place in the rectangle, 0 to 1, and the level; `None`: it is dark there.
    fn read(&self, text: &str) -> Option<([f64; 2], f64)> {
        let mut bare = self.clone();
        bare.row.suns[0].which[3] = 0;
        bare.records.iter_mut().for_each(|record| record.cookie_profile = 0);
        let plain = bare.colour(text, |_, _| panic!("a light with no picture reads one"));
        assert!(plain[0] > 1e-4, "{plain:?}: {:?}", self.pixel);
        let got = self.colour(text, |at, level| {
            [f32::from_bits(at[0]), f32::from_bits(at[1]), level.unwrap() / 8.0, 0.0]
        });
        let [x, y, level] = [0, 1, 2].map(|k| got[k] / plain[k]);
        ([x, y, level] != [0.0; 3])
            .then(|| ([(x * SIDE - RECT[0]) / RECT[2], (y * HEIGHT - RECT[1]) / RECT[3]], level * 8.0))
    }
}

/// A frame of one light of `kind` with the picture, the only record of `captures` after some of other kinds.
fn shade(pixel: Pixel, light: &Lens) -> Shade {
    let (right, up) = (light.right, light.up);
    let mut row = LightingRow::NONE;
    row.rect = [0.0, 0.0, 640.0, 360.0];
    row.captures = [3, 0, 0, 2];
    row.capture_first = [0, 3, 3, 3];
    let mut records = Vec::new();
    if light.kind == TO_SUN {
        row.counts = [flag::SPECULAR | flag::COOKIES, 1, 0, 0];
        row.suns[0] = Sun {
            direction: [light.ahead[0] as f32, light.ahead[1] as f32, light.ahead[2] as f32, Sun::RADIUS],
            radiance: [1.0, 1.0, 1.0, 0.0],
            which: [1, 0, u32::MAX, LightRecord::pair(0, 2)],
        };
    } else {
        row.counts = [flag::SPECULAR | flag::COOKIES | flag::CLUSTERED, 0, 1, 0];
        row.clusters = [64, 64, 16, 0];
        row.cluster_refs = [2, 0, 0, 1];
        records.push(LightRecord {
            position: single(light.at),
            colour: [1.0; 3],
            layers: u32::MAX,
            direction: single(light.ahead),
            radius: Sun::RADIUS,
            tangent: single(right),
            kind: LightRecord::kind([0, SPOT, POINT, 0, AREA][light.kind as usize], 0, 0),
            // a cone that lets everything ahead of it through
            size: if light.kind == TO_AREA { [2.0, 1.0] } else { [0.0, 1.0] },
            cookie_profile: LightRecord::pair(2, 0),
            ..LightRecord::default()
        });
    }
    let mut captures = vec![[7u32; 4]; 7];
    captures.extend([
        RECT.map(|v| (v as f32).to_bits()),
        [right[0], right[1], right[2], LAST].map(|v| (v as f32).to_bits()),
        [up[0], up[1], up[2], 0.0].map(|v| (v as f32).to_bits()),
        light.lens.map(|v| (v as f32).to_bits()),
    ]);
    Shade { pixel, row, records, captures: captures.into_flattened() }
}

/// A light's own frame and lens.
#[derive(Clone, Copy, Debug)]
struct Lens {
    kind: u32,
    at: V3,
    right: V3,
    up: V3,
    ahead: V3,
    lens: [f64; 4],
}

impl Lens {
    fn new(kind: u32, at: V3, ahead: V3, turn: V3, lens: [f64; 4]) -> Lens {
        let ahead = unit(ahead);
        let right = unit(add(turn, ahead, -dot(turn, ahead)));
        Lens { kind, at, right, up: cross(ahead, right), ahead, lens }
    }

    /// The picture's place at `p`, unwrapped.
    fn uv(&self, p: V3) -> [f64; 2] {
        let from = if self.kind == TO_SUN { [0.0; 3] } else { self.at };
        let away = add(p, from, -1.0);
        let [x, y, z] = [self.right, self.up, self.ahead].map(|axis| dot(away, axis));
        match self.kind {
            TO_SUN => [x * self.lens[0] + self.lens[2], y * self.lens[1] + self.lens[3]],
            // the edge of the cone is the picture's
            _ => [0.5 + x / z * self.lens[0], 0.5 + y / z * self.lens[0]],
        }
    }
}

fn text() -> String {
    render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text()
}

/// The level whose texel is as large as the pixel on the picture.
fn level(footprint: f64) -> f64 {
    (footprint * RECT[2]).log2().clamp(0.0, LAST)
}

/// Whether the picture was read at `wanted`, held to the middles of the texels its slot has whole at `level`.
#[track_caller]
fn there(got: [f64; 2], wanted: [f64; 2], level: f64) {
    let texel = level.ceil().exp2();
    for c in 0..2 {
        let first = ((RECT[c] - 4.0) / texel).ceil();
        let end = ((RECT[c] + RECT[2 + c] + 4.0) / texel).floor();
        let at = (RECT[c] + wanted[c] * RECT[2 + c]).clamp((first + 0.5) * texel, (end - 0.5) * texel);
        let kept = (at - RECT[c]) / RECT[2 + c];
        assert!((got[c] - kept).abs() < 1e-3, "{got:?}, not {wanted:?}, kept to {kept}, at level {level}");
    }
}

const FLOOR: [f64; 3] = [0.1, 1.0, 0.2];

#[test]
fn a_suns_picture_tiles_its_plane_and_a_spots_fills_its_cone() {
    let text = text();
    let sun = Lens::new(TO_SUN, [0.0; 3], [0.5, -2.0, 0.3], [1.0, 0.2, 0.0], [0.5, -0.25, 0.75, 0.25]);
    let half = 0.4f64;
    let spot = Lens::new(TO_SPOT, [1.0, 6.0, 1.0], [0.05, -1.0, 0.1], [1.0, 0.1, 0.3], [0.5 / half.tan(), 0.0, 0.0, 0.0]);
    let (mut levels, mut dark) = (Vec::new(), 0);
    for (k, light) in [sun, spot, sun, spot].iter().enumerate() {
        for i in 0..6 {
            let position = [-1.0 + f64::from(i) * 0.83, 0.0, 0.4 * f64::from(i)];
            // from beside it to far off
            let eye = add(position, [0.5, 1.0, -0.7], [1.0, 60.0][k / 2] * 1.7f64.powi(i));
            let pixel = Pixel::new(eye, position, FLOOR);
            let uv = light.uv(position);
            let read = shade(pixel, light).read(&text);
            if light.kind == TO_SPOT && uv.iter().any(|v| !(0.0..=1.0).contains(v)) {
                assert_eq!(read, None, "{uv:?}");
                dark += 1;
                continue;
            }
            let (place, got) = read.unwrap();
            let wide = pixel.steps().map(|step| {
                let next = light.uv(add(position, step, 1e-3));
                [0, 1].map(|c| (next[c] - uv[c]) * 1e3).iter().map(|v| v * v).sum::<f64>().sqrt()
            });
            let wanted = level(wide[0].max(wide[1]));
            assert!((got - wanted).abs() < 0.02, "level {got}, not {wanted}: {pixel:?}");
            let held = if light.kind == TO_SUN { uv.map(|v| v - v.floor()) } else { uv };
            there(place, held, got);
            levels.push(got);
        }
    }
    assert!(dark > 1 && levels.iter().any(|&l| l == 0.0) && levels.iter().any(|&l| l > LAST - 1e-4), "{dark} {levels:?}");
    assert!(levels.iter().filter(|&&l| l > 0.0 && l < LAST - 1e-4).count() > 5, "{levels:?}");
}

#[test]
fn a_spots_picture_is_dark_behind_it() {
    let light = Lens::new(TO_SPOT, [0.0, 2.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0]);
    let pixel = Pixel::new([1.0, 2.0, -3.0], [0.2, 0.0, 0.1], [0.0, 1.0, 0.0]);
    assert_eq!(shade(pixel, &light).read(&text()), None);
}

#[test]
fn a_point_lights_picture_is_read_by_the_way_from_it() {
    let text = text();
    let light = Lens::new(TO_POINT, [0.5, 1.0, -0.5], [0.3, -0.4, 1.0], [1.0, 0.0, 0.1], [0.0; 4]);
    for way in [[0.0, -1.0, 0.0], [1.0, -0.4, 0.2], [-0.6, 0.5, 0.7], [0.1, 0.4, -1.0], [-1.0, -1.0, -1.0]] {
        let position = add(light.at, unit(way), 2.5);
        let normal = way.map(|v| -v);
        for far in [2.0, 30.0] {
            let pixel = Pixel::new(add(position, unit(add(unit(normal), [0.3, 0.2, -0.4], 1.0)), far), position, normal);
            let (place, got) = shade(pixel, &light).read(&text).unwrap();
            let turned = pixel.steps().map(|step| dot(step, step).sqrt() / 2.5);
            let wanted = level(turned[0].max(turned[1]) * 0.45);
            assert!((got - wanted).abs() < 0.02 && (got < 1.0) == (far == 2.0), "level {got}, not {wanted}");
            if got < 1.0 {
                // its own direction, by the square's own decode
                let own = [light.right, light.up, light.ahead].map(|axis| dot(unit(way), axis));
                near(way_of(place[0], place[1]), own, 1e-3, &place);
            }
        }
    }
}

/// A rectangle shines its picture as it hangs: seen from in front, u to the right and v up; the nearest point of its plane is
/// where the diffuse lobe looks, as wide as it is far.
#[test]
fn a_rectangles_picture_is_read_where_the_surface_is_nearest_to_it() {
    let text = text();
    // facing +Z, its +X to a viewer's left who looks at it along -Z
    let light = Lens::new(TO_AREA, [0.0, 1.0, 5.0], [0.0, 0.0, -1.0], [1.0, 0.0, 0.0], [0.0; 4]);
    assert_eq!(light.up, [0.0, -1.0, 0.0]);
    for (x, y, far) in [(0.3, 1.2, 1.0), (-0.6, 0.8, 0.5), (0.0, 1.0, 3.0)] {
        let position = [x, y, 5.0 - far];
        let pixel = Pixel::new([0.5, 1.5, 0.0], position, [0.0, 0.0, 1.0]);
        let (place, got) = shade(pixel, &light).read(&text).unwrap();
        // 2 by 1 metres; u along the light's -X, v along its +Y
        let wanted = [0.5 - x / 2.0, 0.5 - (y - 1.0)];
        let share = level(far / 2f64.sqrt());
        assert!((got - share).abs() < 0.02, "level {got}, not {share}");
        there(place, wanted, got);
    }
}

/// Every texel a read mixes was drawn: at any level the four about it are whole in the slot, so no edge is another's.
#[test]
fn a_read_near_an_edge_takes_no_texel_that_was_not_drawn() {
    let text = text();
    let light = Lens::new(TO_SUN, [0.0; 3], [0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0, 0.0]);
    let mut coarse = 0;
    for (k, far) in [3.0, 20.0, 50.0, 90.0, 180.0].into_iter().enumerate() {
        for edge in [1e-3, 0.999] {
            let position = [edge + k as f64, 0.0, 1.0 - edge];
            let pixel = Pixel::new(add(position, [0.1, 1.0, 0.2], far), position, [0.0, 1.0, 0.0]);
            let (place, level) = shade(pixel, &light).read(&text).unwrap();
            coarse += usize::from(level > 2.0);
            for texel in [level.floor().exp2(), level.ceil().exp2()] {
                for c in 0..2 {
                    let at = (RECT[c] + place[c] * RECT[2 + c]) / texel - 0.5;
                    let first = ((RECT[c] - 4.0) / texel).ceil();
                    let last = ((RECT[c] + RECT[2 + c] + 4.0) / texel).floor() - 1.0;
                    assert!(at >= first - 1e-2 && at <= last + 1e-2, "level {level}: {at}, of {first} to {last}");
                }
            }
        }
    }
    assert!(coarse > 2);
}

/// A spot's profile is in the place of its cone: the intensity by the angle from its axis, sample i at i + a half degrees.
#[test]
fn a_spots_profile_is_its_intensity_by_the_angle_in_the_place_of_its_cone() {
    let text = text();
    for (degrees, row) in [(0.2, 1u32), (20.5, 1), (75.25, 9), (140.0, 64), (179.9, 64)] {
        let ahead = [0.0, -1.0, 0.0];
        let turn = f64::to_radians(degrees);
        let way = [turn.sin(), -turn.cos(), 0.0];
        let light = Lens::new(TO_SPOT, [0.0, 3.0, 0.0], ahead, [1.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0]);
        let position = add(light.at, way, 2.0);
        let normal = way.map(|v| -v);
        let pixel = Pixel::new(add(position, unit(add(normal, [0.2, 0.1, -0.3], 1.0)), 4.0), position, normal);
        let mut shade = shade(pixel, &light);
        let with = |shade: &mut Shade, profile: u32| {
            // a cone that lets nothing through
            shade.records[0].size = [0.0, 0.0];
            shade.records[0].cookie_profile = LightRecord::pair(0, profile);
        };
        with(&mut shade, 0);
        assert_eq!(shade.colour(&text, |_, _| [1.0; 4])[0], 0.0);
        with(&mut shade, row);
        let full = shade.colour(&text, |_, _| [1.0; 4])[0];
        let got = shade.colour(&text, move |at, _| {
            assert_eq!(at[1], HEIGHT as u32 - row, "the row from the last up");
            assert!(at[0] < 180);
            [0.0, 0.0, 0.0, at[0] as f32 / 200.0]
        })[0];
        let wanted = (degrees - 0.5).clamp(0.0, 179.0) / 200.0;
        assert!((got / full - wanted).abs() < 2e-4, "{}, not {wanted} at {degrees}", got / full);
    }
}
