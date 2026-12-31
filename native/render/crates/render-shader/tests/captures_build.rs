//! What becomes of a probe's faces and of a volume's atlas before a pixel reads them (`shaders/captures/build.wgsl`;
//! task D13b): the kernels' functions, run on the CPU, against light whose answer a hand knows.

mod kernel_eval;

use kernel_eval::{word, Evaluator, Read};

const BUILD: &str = include_str!("../../../shaders/captures/build.wgsl");
const FILTER: &str = include_str!("../../../shaders/environment/filter.wgsl");
const ABOVE: u32 = 2;
const SIDE: u32 = 16;

fn floats(module: &mut Evaluator, name: &str, arguments: &[u32]) -> Vec<f32> {
    module.call(name, arguments).into_iter().map(|value| f32::from_bits(word(value))).collect()
}

/// The unit direction texel `at` of a face shows, written out here a third time: a cube as WebGPU lays it out.
fn direction(face: u32, at: [u32; 2]) -> [f32; 3] {
    let [s, t] = at.map(|at| (at as f32 + 0.5) * 2.0 / SIDE as f32 - 1.0);
    let v = match face {
        0 => [1.0, -t, -s],
        1 => [-1.0, -t, s],
        2 => [s, 1.0, t],
        3 => [s, -1.0, -t],
        4 => [s, -t, 1.0],
        _ => [-s, -t, -1.0],
    };
    let long = (1.0 + s * s + t * t).sqrt();
    v.map(|axis| axis / long)
}

/// The kernels over a cube of [`SIDE`] whose texels are `light` of their direction.
fn cube(light: impl Fn([f32; 3]) -> [f32; 4] + 'static) -> Evaluator {
    let mut module = Evaluator::new(BUILD);
    module.texture_sizes(|_, _| [SIDE; 2]);
    module.textures(move |read: &Read| {
        assert_eq!((read.binding, read.level), (ABOVE, Some(0)));
        light(direction(read.layer.unwrap(), [read.at[0], read.at[1]])).map(f32::to_bits)
    });
    module
}

#[test]
fn a_faces_directions_are_the_prefilters() {
    let (mut build, mut filter) = (Evaluator::new(BUILD), Evaluator::new(FILTER));
    for face in 0..6 {
        let asked = [face, 0.25f32.to_bits(), (-0.75f32).to_bits()];
        assert_eq!(floats(&mut build, "face_direction", &asked), floats(&mut filter, "face_direction", &asked));
    }
    // the last texel's middle is half a texel short of the edge
    assert_eq!(floats(&mut build, "texel_place", &[7, 0, 8]), [0.875, -0.875]);
}

/// Irradiance over pi of 1 all round is 1; of `y` it is two thirds of `y`; of `x y` a quarter of it (the cosine lobe's three
/// bands): and the alpha, what was drawn, is projected as the light is.
#[test]
fn the_harmonics_are_the_irradiance_of_the_cube_and_of_its_alpha() {
    let mut module = cube(|[x, y, z]| [1.0, y + 1.0, 4.0 * x * y + 2.0, if z > 0.0 { 1.0 } else { 0.0 }]);
    let nine = floats(&mut module, "harmonics", &[]);
    assert_eq!(nine.len(), 36);
    let wanted = |k: usize, channel: usize| match (k, channel) {
        (0, 0 | 1) => 1.0,
        (1, 1) => 2.0 / 3.0,
        (0, 2) => 2.0,
        (4, 2) => 1.0,
        // half of the sphere: a half, and a half along z
        (0, 3) => 0.5,
        (2, 3) => 0.5,
        _ => 0.0,
    };
    for k in 0..9 {
        for channel in 0..4 {
            let (got, wanted) = (nine[4 * k + channel], wanted(k, channel));
            assert!((got - wanted).abs() < 4e-3, "function {k}, channel {channel}: {got}, not {wanted}");
        }
    }
}

#[test]
fn a_texel_of_the_next_level_is_the_mean_of_its_four() {
    let mut module = Evaluator::new(BUILD);
    module.textures(|read| {
        let [x, y] = [read.at[0], read.at[1]];
        assert!((6..8).contains(&x) && (10..12).contains(&y) && read.layer == Some(4), "{read:?}");
        [(x * 100 + y) as f32, if x == 6 { 1.0 } else { 0.0 }, 0.0, 1.0].map(f32::to_bits)
    });
    assert_eq!(floats(&mut module, "reduced", &[3, 5, 4]), [660.5, 0.5, 0.0, 1.0]);
}

/// The atlas has a slice under another, each of the volume's probes up (`probeVolume/pack.ts`).
#[test]
fn a_volumes_slices_stand_one_under_another() {
    let mut module = Evaluator::new(BUILD);
    module.bind("place", vec![6, 3, 0, 0]);
    let at: Vec<u32> = module.call("atlas_texel", &[11, 2, 4]).into_iter().map(word).collect();
    assert_eq!(at, [11, 14]);
}
