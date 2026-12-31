//! What a pixel mirrors (`shaders/planar/mirror.wgsl`; CM4, task D13c) against rays worked out by hand and followed
//! through the scene. The WGSL itself is run, a pixel at a time, by naga's evaluator (`kernel_eval`).
//!
//! The view stands in a corner of a larger target, and a read past its edge fails the test it happens in.

mod kernel_eval;

use std::cell::Cell;
use std::rc::Rc;

use kernel_eval::{word, Evaluator};

const TEXT: &str = include_str!("../../../shaders/planar/mirror.wgsl");

type V = [f32; 3];

fn dot(a: V, b: V) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn add(a: V, b: V, by: f32) -> V {
    [0, 1, 2].map(|i| a[i] + b[i] * by)
}
fn unit(v: V) -> V {
    v.map(|axis| axis / dot(v, v).sqrt())
}

/// Where the view stands in its target, and its pixels each way.
const CORNER: [u32; 2] = [3, 2];
const SIDE: u32 = 4;
const FAR: f32 = 100.0;
/// The eye: a metre over the floor and four before the origin, looking along +Z, 90 degrees each way.
const EYE: V = [0.0, 1.0, -4.0];
/// The pixels of the picture a metre spans at a metre, and its coarsest level.
const SCALE: f32 = 256.0;
const LEVELS: f32 = 6.0;

/// The clip space of the camera mirrored in the floor, by rows: its x is turned too, as the host's is. The rows of x, y
/// and w alone, which are what a place in the picture is.
fn mirrored(p: V) -> [f32; 2] {
    let [x, y, z] = [-p[0], -(p[1] + EYE[1]), p[2] - EYE[2]];
    [0.5 + 0.5 * x / z, 0.5 - 0.5 * y / z]
}

#[derive(Clone, Copy)]
struct Receiver {
    /// The height of its plane, which faces up, and the middle of its rectangle.
    height: f32,
    middle: [f32; 2],
    half: [f32; 2],
    depth: f32,
    strength: f32,
    roughest: f32,
    picture: f32,
    rough: bool,
}

const FLOOR: Receiver = Receiver {
    height: 0.0,
    middle: [0.0; 2],
    half: [50.0; 2],
    depth: 0.5,
    strength: 1.0,
    roughest: 1.0,
    picture: 0.0,
    rough: true,
};

impl Receiver {
    fn words(&self) -> Vec<u32> {
        let [x, z] = self.middle;
        [
            [0.0, 1.0, 0.0, -self.height],
            [1.0, 0.0, 0.0, -x],
            [0.0, 0.0, 1.0, -z],
            [self.half[0], self.half[1], self.depth, self.strength],
            [self.roughest, self.picture, f32::from(u8::from(self.rough)), 0.0],
        ]
        .concat()
        .into_iter()
        .map(f32::to_bits)
        .collect()
    }
}

/// What the geometry pass left at every pixel of the view.
#[derive(Clone, Copy)]
struct Surface {
    /// The height of the level surface the pixels see; the depth is worked out from it.
    height: f32,
    normal: V,
    roughness: f32,
}

const SMOOTH: Surface = Surface { height: 0.0, normal: [0.0, 1.0, 0.0], roughness: 0.0 };

/// The ray of a pixel of the view, a metre along +Z.
fn ray([x, y]: [u32; 2]) -> V {
    [(x as f32 + 0.5) / 2.0 - 1.0, 1.0 - (y as f32 + 0.5) / 2.0, 1.0]
}

fn view(receivers: &[Receiver], picture: u32, surface: Surface) -> Evaluator {
    let mut module = Evaluator::new(TEXT);
    let mut words = vec![CORNER[0], CORNER[1], SIDE, SIDE];
    words.extend([0.5f32, -0.5, -1.0, 1.0].map(f32::to_bits));
    // (a receiver before the view's own, which it is not to read)
    words.extend([0, picture, 1, receivers.len() as u32]);
    let world = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [EYE[0], EYE[1], EYE[2], 1.0]];
    let into = [[-1.0, 0.0, 0.0, 0.0], [0.0, -1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0], [0.0, -EYE[1], 0.0, -EYE[2]]];
    words.extend(world.concat().into_iter().chain(into.concat()).map(f32::to_bits));
    words.extend([SCALE, LEVELS, 0.0, FAR].map(f32::to_bits));
    module.bind("view", words);
    let strange = Receiver { strength: 99.0, ..FLOOR };
    module.bind("receivers", [strange].iter().chain(receivers).flat_map(Receiver::words).collect());
    module.textures(move |read| {
        let at = [read.at[0].wrapping_sub(CORNER[0]), read.at[1].wrapping_sub(CORNER[1])];
        assert!(read.group == 0 && read.level == Some(0) && at.iter().all(|&axis| axis < SIDE), "{read:?}");
        let floats = match read.binding {
            2 => {
                let depth = (surface.height - EYE[1]) / ray(at)[1];
                [if depth > 0.0 { depth } else { FAR }, 0.0, 0.0, 0.0]
            }
            3 => [surface.normal[0], surface.normal[1], surface.normal[2], 0.0],
            4 => [0.0, 0.0, 0.0, 1.0 - surface.roughness],
            other => panic!("binding {other}"),
        };
        floats.map(f32::to_bits)
    });
    module
}

/// u, v, the level, the weight and the strength.
fn read_at(module: &mut Evaluator, pixel: [u32; 2]) -> [f32; 5] {
    let answer = module.call("read_at", &pixel);
    core::array::from_fn(|at| f32::from_bits(word(answer[at])))
}

fn near(a: [f32; 2], b: [f32; 2]) {
    assert!((a[0] - b[0]).abs() < 1e-5 && (a[1] - b[1]).abs() < 1e-5, "{a:?} is not {b:?}");
}

/// The pixel (2, 2) sees the floor at (1, 0, 0): its ray is (1, -1, 4).
#[test]
fn a_corner_whose_texel_is_known_by_hand() {
    // Flat, the floor's point is itself in the picture: from the mirrored eye, a metre under the floor, it is 1 to the
    // right, 1 up and 4 ahead, and the picture is turned left for right: a quarter left of the middle and a quarter up,
    // of the mirrored camera's upside-down picture a quarter down.
    let [u, v, level, weight, strength] = read_at(&mut view(&[FLOOR], 0, SMOOTH), [2, 2]);
    near([u, v], [0.375, 0.625]);
    assert_eq!((level, weight, strength), (0.0, 1.0, 1.0));

    // With a normal that turns the ray (1, -1, 4) / sqrt 18 into (0, 1, sqrt 17) / sqrt 18, what lies as far along it as
    // the eye is, sqrt 18, is (1, 1, sqrt 17): from the mirrored eye 1 right, 2 up and 4 + sqrt 17 ahead.
    let ahead = 17f32.sqrt();
    let turned = unit(add([0.0, 1.0, ahead], [1.0, -1.0, 4.0], -1.0));
    let [u, v, ..] = read_at(&mut view(&[FLOOR], 0, Surface { normal: turned, ..SMOOTH }), [2, 2]);
    near([u, v], [0.5 - 0.5 / (4.0 + ahead), 0.5 + 1.0 / (4.0 + ahead)]);
    near([u, v], [0.438_447, 0.623_106]);
}

/// The light a flat mirror sends to the eye is what the mirrored ray meets: a wall across the World, followed there.
#[test]
fn every_pixel_reads_what_its_mirrored_ray_meets() {
    let mut module = view(&[FLOOR], 0, SMOOTH);
    let mut answered = 0;
    for pixel in (0..SIDE * SIDE).map(|at| [at % SIDE, at / SIDE]) {
        let way = ray(pixel);
        let [u, v, _, weight, _] = read_at(&mut module, pixel);
        if way[1] >= 0.0 {
            assert_eq!(weight, 0.0, "nothing is drawn there");
            continue;
        }
        let there = add(EYE, way, -EYE[1] / way[1]);
        let up = [way[0], -way[1], way[2]];
        for wall in [12.0, 60.0] {
            near([u, v], mirrored(add(there, up, (wall - there[2]) / up[2])));
        }
        answered += 1;
        assert_eq!(weight, 1.0);
    }
    assert_eq!(answered, 8);
}

#[test]
fn of_several_mirrors_the_nearest_plane_wins_and_of_two_as_near_the_first() {
    let weight = |receivers: &[Receiver], picture: u32, height: f32| {
        let [_, _, _, weight, strength] = read_at(&mut view(receivers, picture, Surface { height, ..SMOOTH }), [2, 2]);
        (weight, strength)
    };
    let step = Receiver { height: 0.25, picture: 1.0, strength: 2.0, ..FLOOR };
    // the surface lies a centimetre off the one and then off the other: a draw of the other's picture leaves it alone
    for both in [[FLOOR, step], [step, FLOOR]] {
        assert_eq!([0, 1].map(|picture| weight(&both, picture, 0.01)), [(1.0, 1.0), (0.0, 0.0)]);
        assert_eq!([0, 1].map(|picture| weight(&both, picture, 0.24)), [(0.0, 0.0), (1.0, 2.0)]);
    }
    let same = Receiver { height: 0.0, ..step };
    assert_eq!([0, 1].map(|picture| weight(&[FLOOR, same], picture, 0.0).0), [1.0, 0.0]);
    assert_eq!([0, 1].map(|picture| weight(&[same, FLOOR], picture, 0.0).0), [0.0, 1.0]);
    // the nearest that takes the surface at all: a small one does not reach it
    let small = Receiver { half: [0.5; 2], ..FLOOR };
    assert_eq!([0, 1].map(|picture| weight(&[small, step], picture, 0.0).0), [0.0, 1.0]);
}

#[test]
fn a_reflection_fades_at_the_mirrors_ends_and_has_no_answer_past_them() {
    let weight = |receiver: Receiver, surface: Surface| read_at(&mut view(&[receiver], 0, surface), [2, 2])[3];
    /// Falls from 1 to 0 over `ends`, never rising, and is 0 past them.
    fn falls(ends: [f32; 2], weight: impl Fn(f32) -> f32) {
        let [from, to] = ends;
        let seen: Vec<f32> = (0..=10).map(|step| weight(from + (to - from) * step as f32 / 10.0)).collect();
        assert!(seen[0] > 0.99 && seen[10] < 0.01 && seen[5] > 0.2 && seen[5] < 0.8, "{seen:?}");
        assert!(seen.windows(2).all(|pair| pair[1] <= pair[0] + 1e-6), "{seen:?}");
        assert_eq!(weight(to + 0.1 * (to - from)), 0.0);
    }
    // off the plane, over and under it: the last two fifths of the thickness
    falls([0.3, 0.5], |height| weight(FLOOR, Surface { height, ..SMOOTH }));
    falls([-0.3, -0.5], |height| weight(FLOOR, Surface { height, ..SMOOTH }));
    // over the rectangle's edge, its last fortieth: the pixel is a metre to the right of the middle
    falls([1.0 / 0.975, 1.0], |half| weight(Receiver { half: [half, 50.0], ..FLOOR }, SMOOTH));
    // up to the roughest surface that reads it, its last fifth
    falls([0.4, 0.5], |roughness| weight(Receiver { roughest: 0.5, ..FLOOR }, Surface { roughness, ..SMOOTH }));
    // as it turns from the mirror's own way to a right angle with it, the last fifth of the cosine
    falls([0.2, 0.0], |cosine| {
        let normal = [(1.0 - cosine * cosine).max(0.0).sqrt(), cosine, 0.0];
        weight(FLOOR, Surface { normal, ..SMOOTH })
    });
    // one that every surface reads has no such edge
    assert_eq!(weight(FLOOR, Surface { roughness: 1.0, ..SMOOTH }), 1.0);
    // a surface that turns away from the mirror, and one that has no normal
    assert_eq!(weight(FLOOR, Surface { normal: [0.0, -1.0, 0.0], ..SMOOTH }), 0.0);
    assert_eq!(weight(FLOOR, Surface { normal: [0.0, 0.0, 0.0], ..SMOOTH }), 0.0);
}

#[test]
fn a_bent_ray_that_leaves_the_picture_fades_out() {
    let weight = |tilt: f32| {
        // (tipped towards the eye, it throws the ray up and to the side)
        let normal = unit([0.0, 1.0, -tilt]);
        let answer = read_at(&mut view(&[FLOOR], 0, Surface { normal, ..SMOOTH }), [3, 2]);
        assert!(answer[..2].iter().all(|at| (0.0..=1.0).contains(at)));
        answer[3]
    };
    let seen: Vec<f32> = (0..80).map(|step| weight(step as f32 * 0.01)).collect();
    assert_eq!((seen[0], seen[79]), (1.0, 0.0));
    assert!(seen.windows(2).all(|pair| pair[1] <= pair[0] + 1e-6 && pair[0] - pair[1] < 0.35), "{seen:?}");
}

#[test]
fn a_rough_surface_reads_a_coarser_level_and_one_of_a_mirror_without_them_the_first() {
    let level = |rough: bool, roughness: f32| {
        read_at(&mut view(&[Receiver { rough, ..FLOOR }], 0, Surface { roughness, ..SMOOTH }), [2, 2])[2]
    };
    let seen: Vec<f32> = [0.0, 0.1, 0.25, 0.5, 1.0].iter().map(|&roughness| level(true, roughness)).collect();
    assert!(seen[0] == 0.0 && seen.windows(2).all(|pair| pair[1] > pair[0]) && seen[4] <= LEVELS, "{seen:?}");
    // half as rough as can be: 1 + 0.25 * 0.5 * 256 = 33 texels
    assert!((level(true, 0.5) - 33f32.log2()).abs() < 1e-4);
    assert_eq!(level(false, 0.5), 0.0);
}

/// A level's texel is the sixteen above it by the binomial weights: what a bilinear reader answers of one lit texel.
#[test]
fn a_level_is_the_one_above_it_blurred_and_keeps_its_light() {
    const ABOVE: i32 = 16;
    let lit = Rc::new(Cell::new([0i32; 2]));
    let mut module = Evaluator::new(TEXT);
    module.texture_sizes(|_, binding| if binding == 7 { [16; 2] } else { [8; 2] });
    let held = Rc::clone(&lit);
    module.textures(move |read| {
        assert_eq!((read.binding, read.level), (7, Some(0)));
        let share = |axis: usize| {
            let at = f32::from_bits(read.at[axis]) * ABOVE as f32 - 0.5;
            (1.0 - (at - held.get()[axis] as f32).abs()).max(0.0)
        };
        [(share(0) * share(1)).to_bits(); 4]
    });
    let mut sum = 0.0;
    for (y, wy) in [1.0, 3.0, 3.0, 1.0].into_iter().enumerate() {
        for (x, wx) in [1.0, 3.0, 3.0, 1.0].into_iter().enumerate() {
            // the texel (3, 4) covers (6, 8) to (7, 9) above
            lit.set([5 + x as i32, 7 + y as i32]);
            let got = f32::from_bits(word(module.call("blurred", &[3, 4])[0]));
            assert!((got - wx * wy / 64.0).abs() < 1e-5, "{x} {y}: {got}");
            sum += got;
        }
    }
    assert!((sum - 1.0).abs() < 1e-5);
}
