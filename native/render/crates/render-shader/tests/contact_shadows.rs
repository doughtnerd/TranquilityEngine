//! The contact shadows' march (`shaders/occlusion/contact.wgsl`; CM4, task D11c), run by naga's evaluator over the scene
//! `contactShadowMarch.test.ts` casts: a floor at y = -1 with a box on it, seen by a camera at the origin that looks down
//! +z. The cases are that file's. The view stands in a rectangle of a larger target, and a read outside it fails the test.

mod kernel_eval;

use std::cell::Cell;
use std::rc::Rc;

use kernel_eval::{word, Evaluator};

const TEXT: &str = include_str!("../../../shaders/occlusion/contact.wgsl");
const NEAR: f32 = 0.1;
const FAR: f32 = 100.0;
const SIZE: u32 = 512;
/// The rectangle's corner in the target, from the top left.
const CORNER: [u32; 2] = [130, 70];
const BOX: [[f32; 2]; 3] = [[-0.2, 0.2], [-1.0, -0.6], [4.8, 5.2]];
/// The half height of what the orthographic camera sees.
const HALF: f32 = 2.0;

/// The depth of the first surface at a place of the picture, -1 to 1 each way, y up; `FAR` for the sky.
fn cast(nx: f32, ny: f32, orthographic: bool) -> f32 {
    let (from, way) = if orthographic { ([nx * HALF, ny * HALF, 0.0], [0.0, 0.0, 1.0]) } else { ([0.0; 3], [nx, ny, 1.0]) };
    let mut best = if way[1] < 0.0 { FAR.min((-1.0 - from[1]) / way[1]) } else { FAR };
    let (mut near, mut far) = (0.0f32, f32::INFINITY);
    for axis in 0..3 {
        if way[axis] == 0.0 {
            if from[axis] < BOX[axis][0] || from[axis] > BOX[axis][1] {
                far = -1.0;
            }
            continue;
        }
        let ends = BOX[axis].map(|side| (side - from[axis]) / way[axis]);
        near = near.max(ends[0].min(ends[1]));
        far = far.min(ends[0].max(ends[1]));
    }
    if near <= far {
        best = best.min(near);
    }
    best
}

/// A light: 1 a sun (the way to it), 2 one with a place; and its shadow's length.
type Light = ([f32; 4], f32);

struct March {
    evaluator: Evaluator,
    reads: Rc<Cell<u32>>,
}

fn march(lights: &[Light], orthographic: bool) -> March {
    let mut evaluator = Evaluator::new(TEXT);
    let one = 1.0 / SIZE as f32;
    // as `packContactShadowView` writes them
    let mut floats = if orthographic {
        let scale = 1.0 / HALF;
        vec![[0.0, 0.0, 0.0, HALF], [0.0, 0.0, 0.0, HALF], [scale, 0.0, 0.0, 0.0], [scale, 0.0, 0.0, 0.0], [0.0, 1.0, NEAR, FAR]]
    } else {
        vec![[0.0, 1.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0], [1.0, 0.0, NEAR, FAR]]
    };
    floats.push([one, one, 0.0, 0.0]);
    floats.extend((0..4).map(|i| lights.get(i).map_or([0.0; 4], |light| light.0)));
    floats.push([0, 1, 2, 3].map(|i| lights.get(i).map_or(0.0, |light: &Light| light.1)));
    let words = floats.iter().flatten().map(|v| v.to_bits()).chain([CORNER[0], CORNER[1], SIZE, SIZE]).collect();
    evaluator.bind("uniforms", words);
    let reads = Rc::new(Cell::new(0));
    let counted = Rc::clone(&reads);
    evaluator.textures(move |read| {
        let at = [read.at[0].wrapping_sub(CORNER[0]), read.at[1].wrapping_sub(CORNER[1])];
        assert!(at[0] < SIZE && at[1] < SIZE, "a read past the view: {read:?}");
        counted.set(counted.get() + 1);
        let [x, y] = at.map(|v| (v as f32 + 0.5) / SIZE as f32 * 2.0 - 1.0);
        [cast(x, -y, orthographic).to_bits(), 0, 0, 0]
    });
    March { evaluator, reads }
}

impl March {
    /// The mask where a point of the scene shows.
    fn at(&mut self, [x, y, z]: [f32; 3]) -> [f32; 4] {
        self.mask([(x / z + 1.0) / 2.0, (y / z + 1.0) / 2.0])
    }

    /// The mask of the pixel at `u`, `v`, shares of the picture from its lower left.
    fn mask(&mut self, [u, v]: [f32; 2]) -> [f32; 4] {
        self.pixel([(u * SIZE as f32) as u32, SIZE - 1 - (v * SIZE as f32) as u32])
    }

    fn pixel(&mut self, pixel: [u32; 2]) -> [f32; 4] {
        let made: Vec<f32> = self.evaluator.call("mask_at", &pixel).into_iter().map(|v| f32::from_bits(word(v))).collect();
        made.try_into().expect("four channels")
    }
}

const D: f32 = std::f32::consts::FRAC_1_SQRT_2;
/// A sun over the box from beside it, and one away from it.
const OVER: [f32; 4] = [-D, D, 0.0, 1.0];
const AWAY: [f32; 4] = [D, D, 0.0, 1.0];

#[test]
fn a_box_shadows_the_floor_beside_it_from_the_sun_behind_it_alone() {
    let m = march(&[(OVER, 0.3), (AWAY, 0.3)], false).at([0.3, -1.0, 5.0]);
    assert!(m[0] < 0.5, "{m:?}");
    // a channel no light has is lit
    assert_eq!(m[1..], [1.0; 3]);
}

#[test]
fn a_shadow_reaches_no_further_than_its_length() {
    let m = march(&[(OVER, 0.3), (OVER, 0.05)], false).at([0.3, -1.0, 5.0]);
    assert!(m[0] < 0.5 && m[1] == 1.0, "{m:?}");
}

#[test]
fn a_lamps_march_stops_at_the_lamp() {
    let m = march(&[([-0.5, -0.5, 5.0, 2.0], 1.0), ([0.6, -0.5, 5.0, 2.0], 1.0)], false).at([0.3, -1.0, 5.0]);
    assert!(m[0] < 0.5 && m[1] == 1.0, "{m:?}");
}

#[test]
fn the_sky_and_an_open_floor_are_lit_and_a_hit_further_on_is_lighter() {
    let mut march = march(&[(OVER, 0.3)], false);
    assert_eq!(march.mask([0.5, 0.9])[0], 1.0);
    // the sky is not marched from: one read, its own depth
    assert_eq!(march.reads.get(), 1);
    assert_eq!(march.at([2.0, -1.0, 5.0])[0], 1.0);
    let (near, far) = (march.at([0.22, -1.0, 5.0])[0], march.at([0.38, -1.0, 5.0])[0]);
    assert!(near < far, "{near} {far}");
}

#[test]
fn an_open_floor_does_not_shadow_itself_at_a_grazing_angle_under_a_low_sun() {
    let low = 0.15f32;
    let flat = (1.0 - low * low).sqrt();
    let suns = [[flat, low, 0.0, 1.0], [0.0, low, flat, 1.0], [0.0, low, -flat, 1.0], [-flat * D, low, flat * D, 1.0]];
    let suns = suns.map(|sun| (sun, 0.5));
    // rows 4 to 19 under the horizon, left of the box, every fifth pixel of a row and each row another
    for row in 0..16 {
        let mut march = march(&suns, false);
        for column in (row % 5..64).step_by(5) {
            let m = march.pixel([51 + column, SIZE / 2 + 4 + row]);
            assert_eq!(m, [1.0; 4], "{column} {row}");
        }
    }
}

#[test]
fn an_orthographic_view_marches_the_same_scene() {
    // over the box's top, beside its front edge: the floor is edge on, so the wall the lamp hides behind is the box
    let half = |v: f32| (v / HALF + 1.0) / 2.0;
    let mut march = march(&[([0.0, 0.0, -1.0, 1.0], 0.3), ([0.0, 0.0, 1.0, 1.0], 0.3)], true);
    let m = march.mask([half(0.0), half(-0.8)]);
    // towards the eye is open; into the box is not
    assert!(m[0] == 1.0 && m[1] < 0.5, "{m:?}");
    assert_eq!(march.mask([half(0.0), half(0.5)]), [1.0; 4]);
}

#[test]
fn a_march_across_the_edge_of_the_view_ends_there() {
    // every pixel of the picture's right edge, towards the right: `march` refuses a read past it
    let mut march = march(&[(AWAY, 0.5), ([1.0, 0.0, 0.0, 1.0], 0.5)], false);
    for row in 0..4 {
        assert_eq!(march.pixel([SIZE - 1, SIZE - 1 - row * 60]), [1.0; 4], "{row}");
    }
}
