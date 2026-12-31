//! What a pixel makes of the reflection probes and the volumes of irradiance probes about it
//! (`shaders/lighting/captures.wgsl`; task D13b): the functions are the composed fragment's, run on the CPU over records
//! written here by hand, as `render-core/src/lights/probe.rs` writes them (its tests hold the same words).

mod kernel_eval;

use std::cell::RefCell;
use std::f32::consts::FRAC_1_SQRT_2;
use std::rc::Rc;

use kernel_eval::{word, Evaluator, Read};
use render_shader::colour::LIBRARY;
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::{bind, flag, LightingRow, ABSENT_LAYER};
use render_shader::{compose, COLOUR_SOURCE};

type Rgb = [f32; 3];

const LEVEL: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
/// An eighth of a turn about y, from the box's axes to the world's.
const EIGHTH: [f32; 4] = [0.0, 0.382_683_43, 0.0, 0.923_879_5];

#[derive(Clone, Copy)]
struct Probe {
    centre: Rgb,
    slot: u32,
    half: Rgb,
    blend: f32,
    turn: [f32; 4],
    intensity: f32,
    projected: bool,
    first_level: u32,
}

const PROBE: Probe = Probe {
    centre: [0.0; 3],
    slot: 0,
    half: [2.0; 3],
    blend: 1.0,
    turn: LEVEL,
    intensity: 1.0,
    projected: false,
    first_level: 0,
};

#[derive(Clone, Copy)]
struct Volume {
    corner: Rgb,
    blend: f32,
    size: Rgb,
    bias: f32,
    probes: Rgb,
    intensity: f32,
    slice: u32,
}

const VOLUME: Volume = Volume {
    corner: [-2.0; 3],
    blend: 1.0,
    size: [4.0; 3],
    bias: 0.0,
    probes: [3.0, 5.0, 4.0],
    intensity: 1.0,
    slice: 1,
};
/// The texture the volumes are in.
const TEXTURE: Rgb = [16.0, 32.0, 9.0];

/// The view's row, and that of the view that draws a probe's face.
const CAMERA: u32 = 1;
const FACE: u32 = 4;

fn bits(values: &[f32]) -> impl Iterator<Item = u32> + '_ {
    values.iter().map(|v| v.to_bits())
}

/// The composed fragment of a surface with a normal, whose view reads `probes` and `volumes`, and whose environment gives
/// `sky` from every direction. Every read of the captures' cubes and volumes is kept, and answered by `texel`.
fn world(
    probes: &[Probe],
    volumes: &[Volume],
    sky: f32,
    row: LightingRow,
    texel: impl Fn(&Read) -> [f32; 4] + 'static,
) -> (Evaluator, Rc<RefCell<Vec<Read>>>) {
    let mut row = row;
    let mut captures = Vec::new();
    for probe in probes {
        captures.extend(bits(&probe.centre));
        captures.push(probe.slot);
        captures.extend(bits(&probe.half).chain(bits(&[probe.blend])).chain(bits(&probe.turn)));
        captures.extend([probe.intensity.to_bits(), u32::from(probe.projected) | probe.first_level << 8, FACE + 1, 256f32.to_bits()]);
    }
    for volume in volumes {
        captures.extend(bits(&volume.corner).chain(bits(&[volume.blend])));
        captures.extend(bits(&volume.size).chain(bits(&[volume.bias])));
        captures.extend(bits(&volume.probes).chain(bits(&[volume.intensity])));
        captures.push(volume.slice);
        captures.extend(bits(&TEXTURE.map(|side| 1.0 / side)));
    }
    row.captures = [probes.len() as u32, 0, volumes.len() as u32, 0];
    row.capture_first = [0, 0, 4 * probes.len() as u32, 0];
    row.counts[0] |= flag::ENVIRONMENT;
    row.counts[0] |= if probes.is_empty() { 0 } else { flag::CAPTURES };
    row.counts[0] |= if volumes.is_empty() { 0 } else { flag::PROBE_VOLUMES };
    row.environment.harmonics[0] = [sky, sky, sky, 0.0];
    if row.environment.turn[2] == 0.0 {
        row.environment.turn[2] = 1.0;
    }
    if captures.is_empty() {
        captures = vec![0; 4];
    }
    let variant = GeometryVariant::new(GeometryVariant::NORMAL).defines();
    let text = compose("colour", COLOUR_SOURCE, &variant, &LIBRARY[..]).unwrap().into_text();
    let mut module = Evaluator::new(&text);
    module.bind("lighting", row.bytes().chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect());
    module.bind("captures", captures);
    let reads = Rc::new(RefCell::new(Vec::new()));
    let seen = Rc::clone(&reads);
    module.textures(move |read| {
        match (read.group, read.binding) {
            (3, bind::CAPTURE_CUBES | bind::IRRADIANCE_VOLUME) => {
                seen.borrow_mut().push(read.clone());
                texel(read)
            }
            _ => [0.5; 4],
        }
        .map(f32::to_bits)
    });
    (module, reads)
}

fn none() -> LightingRow {
    let mut row = LightingRow::NONE;
    row.counts[3] = CAMERA;
    row
}

/// A pixel's words, as `LitPoint` holds them: only what these functions read is not 0.
fn pixel(position: Rgb, normal: Rgb) -> Vec<u32> {
    let mut floats = [position, normal, normal, [0.0, 1.0, 0.0]].concat();
    floats.extend([0.0; 17]);
    floats.push(1.0);
    let mut words: Vec<u32> = bits(&floats).collect();
    words.extend([1, 1]);
    words.extend(bits(&[0.5, 0.5, 0.5, 1.0]));
    words
}

fn floats(module: &mut Evaluator, name: &str, arguments: &[u32]) -> Vec<f32> {
    module.call(name, arguments).into_iter().map(|value| f32::from_bits(word(value))).collect()
}

/// What the pixel at `at` mirrors along `ray`, over an environment of (0, 0, 1).
fn mirrored(module: &mut Evaluator, at: Rgb, ray: Rgb, roughness: f32) -> Rgb {
    let mut words = pixel(at, [0.0, 1.0, 0.0]);
    words.extend(bits(&ray));
    words.push(roughness.to_bits());
    words.extend(bits(&[0.0, 0.0, 1.0]));
    floats(module, "probe_radiance", &words).try_into().unwrap()
}

fn close(what: &str, got: &[f32], wanted: &[f32]) {
    let near = got.len() == wanted.len() && got.iter().zip(wanted).all(|(a, b)| (a - b).abs() < 2e-5);
    assert!(near, "{what}: {got:?}, not {wanted:?}");
}

/// Slot 0 is red, slot 1 green, both drawn whole: as a cube and as its harmonics.
fn red_and_green(read: &Read) -> [f32; 4] {
    let (slot, first) = match read.binding {
        bind::CAPTURE_CUBES => (read.layer.unwrap(), true),
        _ => (read.at[1], read.at[0] == 0),
    };
    if !first {
        return [0.0; 4];
    }
    if slot == 0 { [1.0, 0.0, 0.0, 1.0] } else { [0.0, 1.0, 0.0, 1.0] }
}

#[test]
fn a_probe_takes_over_from_the_environment_with_no_seam() {
    let turned = Probe { half: [2.0, 1.5, 3.0], turn: EIGHTH, ..PROBE };
    let (mut module, _) = world(&[turned], &[], 0.0, none(), red_and_green);
    // out along the box's own x, which is the world's (1, 0, -1): by its rotation, not by the world's axes
    let mut share = |along: f32| {
        let at = [along * FRAC_1_SQRT_2, 0.0, -along * FRAC_1_SQRT_2];
        let [red, green, blue] = mirrored(&mut module, at, [0.0, 1.0, 0.0], 0.0);
        assert!(green == 0.0 && (red + blue - 1.0).abs() < 1e-5, "what it leaves is the environment's: {red} {blue}");
        red
    };
    assert_eq!((share(0.0), share(0.99)), (1.0, 1.0), "whole, a blend distance inside");
    assert!((share(1.5) - 0.5).abs() < 1e-3);
    assert_eq!((share(2.001), share(5.0)), (0.0, 0.0));
    // 1 cm at a time: a smooth step's steepest is 1.5 a metre, and it is flat at both ends
    let mut last = share(0.9);
    for step in 0..=120 {
        let now = share(0.9 + 0.01 * step as f32);
        assert!(now <= last + 1e-6 && last - now < 0.0155, "{last} to {now}");
        last = now;
    }
    assert!(share(1.99) < 0.001 && share(1.01) > 0.999);
}

#[test]
fn the_smaller_box_is_over_the_larger_and_each_gives_its_share_of_what_is_left() {
    let small = Probe { half: [1.0; 3], blend: 0.5, ..PROBE };
    let large = Probe { slot: 1, half: [4.0; 3], blend: 2.0, ..PROBE };
    let (mut module, reads) = world(&[small, large], &[], 0.0, none(), red_and_green);
    let up = [0.0, 1.0, 0.0];
    assert_eq!(mirrored(&mut module, [0.0; 3], up, 0.0), [1.0, 0.0, 0.0]);
    assert_eq!(reads.borrow().len(), 1, "a pixel that is covered looks no further");
    close("half of the small one", &mirrored(&mut module, [0.75, 0.0, 0.0], up, 0.0), &[0.5, 0.5, 0.0]);
    assert_eq!(mirrored(&mut module, [1.5, 0.0, 0.0], up, 0.0), [0.0, 1.0, 0.0]);
    close("half of the large one", &mirrored(&mut module, [3.0, 0.0, 0.0], up, 0.0), &[0.0, 0.5, 0.5]);
    assert_eq!(mirrored(&mut module, [4.5, 0.0, 0.0], up, 0.0), [0.0, 0.0, 1.0]);

    // and the diffuse light blends in the same way
    let mut lit = |x: f32| {
        let words = [pixel([x, 0.0, 0.0], up), bits(&[0.0, 0.0, 1.0]).collect()].concat();
        floats(&mut module, "volume_irradiance", &words)
    };
    close("diffuse", &lit(0.0), &[1.0, 0.0, 0.0]);
    close("diffuse", &lit(0.75), &[0.5, 0.5, 0.0]);
    close("diffuse", &lit(3.0), &[0.0, 0.5, 0.5]);
    close("diffuse", &lit(9.0), &[0.0, 0.0, 1.0]);
}

#[test]
fn the_environment_shows_where_a_capture_drew_nothing() {
    // a third of the texel was drawn, and its light is multiplied by that already
    let (mut module, _) = world(&[PROBE], &[], 0.0, none(), |_| [0.2, 0.1, 0.0, 0.25]);
    close("over", &mirrored(&mut module, [0.0; 3], [0.0, 1.0, 0.0], 0.0), &[0.2, 0.1, 0.75]);
}

#[test]
fn a_blend_distance_of_0_is_an_edge() {
    let (mut module, _) = world(&[Probe { blend: 0.0, ..PROBE }], &[], 0.0, none(), red_and_green);
    for (x, red) in [(0.0, 1.0), (1.999, 1.0), (2.001, 0.0)] {
        assert_eq!(mirrored(&mut module, [x, 0.0, 0.0], [0.0, 1.0, 0.0], 0.0)[0], red);
    }
}

/// The direction is from the box's middle to where the ray leaves the box, turned as the box is. By hand: the box's x axis
/// is (1, 0, -1)/√2 of the world's and its z axis (1, 0, 1)/√2.
#[test]
fn the_box_projection_is_of_the_box_as_it_stands() {
    let to_world = |[x, y, z]: Rgb| [(x + z) * FRAC_1_SQRT_2, y, (z - x) * FRAC_1_SQRT_2];
    let probe = Probe { centre: [10.0, 1.0, -4.0], half: [2.0, 1.0, 3.0], blend: 0.1, turn: EIGHTH, projected: true, ..PROBE };
    let place = |local: Rgb| {
        let at = to_world(local);
        [0, 1, 2].map(|k| at[k] + probe.centre[k])
    };
    // from (0.5, 0.2, -1) along (1, 0.25, 0.2): x = 2 is reached first, 1.5 on
    let cases = [
        ([0.5, 0.2, -1.0], [1.0, 0.25, 0.2], [2.0, 0.575, -0.7]),
        ([0.5, 0.2, -1.0], [-0.1, -1.0, 0.0], [0.38, -1.0, -1.0]),
        // along a face, two slopes of 0
        ([0.5, 0.2, -1.0], [0.0, 0.0, 1.0], [0.5, 0.2, 3.0]),
        ([0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 1.0, 0.0]),
    ];
    for projected in [true, false] {
        let (mut module, reads) = world(&[Probe { projected, ..probe }], &[], 0.0, none(), red_and_green);
        for (at, ray, leaves) in cases {
            mirrored(&mut module, place(at), to_world(ray), 0.0);
            let read = reads.borrow_mut().pop().expect("one read");
            let asked: Vec<f32> = read.at.iter().map(|&w| f32::from_bits(w)).collect();
            close("asked along", &asked, &to_world(if projected { leaves } else { ray }));
        }
    }
}

/// The whole fragment: the reflection is bent towards the normal by the roughness, and that ray is projected.
#[test]
fn the_ray_is_bent_first_and_projected_after() {
    let unit = |v: Rgb| {
        let long = v.iter().map(|a| a * a).sum::<f32>().sqrt();
        v.map(|a| a / long)
    };
    let (mut module, _) = world(&[], &[], 0.0, none(), red_and_green);
    let (n, r, roughness) = (unit([0.2, 1.0, 0.1]), unit([1.0, 0.3, 0.0]), 0.7f32);
    let words: Vec<u32> = bits(&n).chain(bits(&r)).chain(bits(&[roughness])).collect();
    let bent: Rgb = floats(&mut module, "mirrored_direction", &words).try_into().unwrap();
    assert!((0..3).any(|k| (bent[k] - r[k]).abs() > 0.1), "a rough surface's ray is bent");

    // the fragment's steps 8 in its text: the bend is what the probes are given, and nothing bends the direction after
    let text = COLOUR_SOURCE;
    let bend = text.find("mirrored_direction(p.normal, reflect(").expect("the bend");
    let probes = text.find("probe_radiance(p, reflected, mirrored,").expect("the probes, along the bent ray");
    assert!(bend < probes);

    let probe = Probe { half: [2.0, 1.0, 3.0], blend: 0.0, projected: true, first_level: 1, ..PROBE };
    let (mut module, reads) = world(&[probe], &[], 0.0, none(), red_and_green);
    let at = [0.5, 0.2, -1.0];
    mirrored(&mut module, at, bent, roughness);
    let asked = reads.borrow_mut().pop().unwrap();
    let out = (0..3)
        .map(|k| (probe.half[k] * bent[k].signum() - at[k]) / bent[k])
        .fold(f32::INFINITY, f32::min);
    let hit = [0, 1, 2].map(|k| at[k] + bent[k] * out);
    close("the bent ray's end", &asked.at.iter().map(|&w| f32::from_bits(w)).collect::<Vec<_>>(), &hit);
    // the level of a cube of 256, 0.8 log2(side · roughness²), in an array of 512
    let level = f32::from_bits(asked.level.unwrap()) - 1.0;
    assert!((level - 0.8 * (256.0 * roughness * roughness).log2()).abs() < 1e-3, "{level}");
}

#[test]
fn the_view_that_draws_a_face_reads_no_probe() {
    let light = |view: u32| {
        let mut row = none();
        row.counts[3] = view;
        let (mut module, reads) = world(&[PROBE], &[], 0.0, row, red_and_green);
        let up = [0.0, 1.0, 0.0];
        let words = [pixel([0.0; 3], up), bits(&[0.0, 0.0, 1.0]).collect()].concat();
        let out = (mirrored(&mut module, [0.0; 3], up, 0.0), floats(&mut module, "volume_irradiance", &words));
        let read = reads.borrow().len();
        (out, read)
    };
    let ((radiance, irradiance), _) = light(CAMERA);
    assert_eq!((radiance, &irradiance[..]), ([1.0, 0.0, 0.0], &[1.0, 0.0, 0.0][..]));
    let ((radiance, irradiance), read) = light(FACE);
    assert_eq!((radiance, &irradiance[..], read), ([0.0, 0.0, 1.0], &[0.0, 0.0, 1.0][..], 0));
}

/// A capture holds the light at the strength the environment had: its own intensity alone is over it (review K88).
#[test]
fn the_environments_intensity_is_not_over_a_probe() {
    for strength in [0.25, 1.0, 4.0] {
        let mut row = none();
        row.environment.turn[2] = strength;
        let (mut module, _) = world(&[Probe { intensity: 0.5, ..PROBE }], &[], 1.0, row, red_and_green);
        assert_eq!(mirrored(&mut module, [0.0; 3], [0.0, 1.0, 0.0], 0.0), [0.5, 0.0, 0.0], "{strength}");
    }
}

#[test]
fn a_probes_diffuse_light_is_its_harmonics_along_the_normal() {
    // nine functions, each its own weight
    let weights: [f32; 9] = [1.0, 0.1, 0.2, 0.05, 0.03, 0.07, 0.04, 0.02, 0.06];
    let texel = move |read: &Read| match (read.at[1], read.at[2]) {
        (3, 0) => [weights[read.at[0] as usize], 0.0, 0.0, if read.at[0] == 0 { 1.0 } else { 0.0 }],
        other => panic!("row {other:?}"),
    };
    let (mut module, _) = world(&[Probe { slot: 3, ..PROBE }], &[], 0.0, none(), texel);
    let [x, y, z] = [0.48f32, 0.6, 0.64];
    let functions = [1.0, y, z, x, x * y, y * z, 3.0 * z * z - 1.0, x * z, x * x - y * y];
    let wanted: f32 = functions.iter().zip(weights).map(|(f, w)| f * w).sum();
    let words = [pixel([0.0; 3], [x, y, z]), bits(&[0.0; 3]).collect()].concat();
    close("harmonics", &floats(&mut module, "volume_irradiance", &words), &[wanted, 0.0, 0.0]);
}

/// The three channels of a volume from three places side by side, a lookup in texels' middles; its light by the normal.
#[test]
fn a_volume_is_read_between_its_probes_and_a_little_off_the_surface() {
    let volume = Volume { bias: 0.5, intensity: 2.0, ..VOLUME };
    let texel = |_: &Read| [1.0, 0.0, 0.5, 0.0];
    let (mut module, reads) = world(&[], &[volume], 0.0, none(), texel);
    let words = [pixel([1.0, 0.0, -1.0], [0.0, 1.0, 0.0]), bits(&[0.0; 3]).collect()].concat();
    // 1 + 0.5 y, twice, all of it: a blend distance inside
    close("light", &floats(&mut module, "volume_irradiance", &words), &[3.0; 3]);
    // three quarters across of 3 probes; half of 5 up, and the bias on; a quarter of 4 in depth, from slice 1
    let x = 0.75 * 2.0 + 0.5;
    let wanted = [x, 2.5 / 4.0 * 4.0 + 0.5, 0.25 * 3.0 + 0.5 + 1.0];
    let reads = reads.borrow();
    assert_eq!(reads.len(), 3);
    for (channel, read) in reads.iter().enumerate() {
        let at: Vec<f32> = read.at.iter().zip(TEXTURE).map(|(&w, side)| f32::from_bits(w) * side).collect();
        close("place", &at, &[wanted[0] + 3.0 * channel as f32, wanted[1], wanted[2]]);
    }
}

#[test]
fn volumes_come_before_the_probes_and_leave_them_the_rest() {
    let texel = |read: &Read| match read.at[2] {
        0 => red_and_green(read),
        _ => [0.25, 0.0, 0.0, 0.0],
    };
    let (mut module, _) = world(&[Probe { half: [3.0; 3], ..PROBE }], &[VOLUME], 0.0, none(), texel);
    let mut lit = |x: f32| {
        let words = [pixel([x, 0.0, 0.0], [0.0, 1.0, 0.0]), bits(&[0.0, 0.0, 1.0]).collect()].concat();
        floats(&mut module, "volume_irradiance", &words)
    };
    close("in the volume", &lit(0.0), &[0.25; 3]);
    close("half out of it", &lit(1.5), &[0.625, 0.125, 0.125]);
    close("in the probe alone", &lit(2.0), &[1.0, 0.0, 0.0]);
    close("in neither", &lit(4.0), &[0.0, 0.0, 1.0]);
}

/// The cube says 1 of light all round, the volume a quarter here: what is mirrored is darkened, by the roughness, and not
/// where global illumination's gather is.
#[test]
fn a_volume_corrects_what_a_rough_surface_mirrors_where_no_gather_does() {
    let texel = |read: &Read| match (read.binding, read.at.get(2)) {
        (bind::CAPTURE_CUBES, _) => [1.0; 4],
        (_, Some(0)) => if read.at[0] == 0 { [1.0; 4] } else { [0.0; 4] },
        _ => [0.25, 0.0, 0.0, 0.0],
    };
    let up = [0.0, 1.0, 0.0];
    let seen = |gather: i32, x: f32, roughness: f32| {
        let mut row = none();
        row.screen_indirect[3] = gather;
        let (mut module, _) = world(&[Probe { half: [9.0; 3], ..PROBE }], &[VOLUME], 0.0, row, texel);
        mirrored(&mut module, [x, 0.0, 0.0], up, roughness)[0]
    };
    let absent = ABSENT_LAYER;
    assert!((seen(absent, 0.0, 1.0) - 0.25).abs() < 1e-5);
    assert_eq!(seen(absent, 0.0, 0.1), 1.0, "a smooth surface mirrors what is there");
    assert!((seen(absent, 0.0, 0.2) - 0.625).abs() < 1e-5, "half way between");
    assert_eq!(seen(3, 0.0, 1.0), 1.0, "the gather has the answer");
    assert_eq!(seen(absent, 3.0, 1.0), 1.0, "outside every volume");
    // at the volume's edge the correction goes as its light does
    assert!((seen(absent, 1.5, 1.0) - 0.625).abs() < 1e-5);
}

#[test]
fn with_neither_there_is_the_environment_alone_and_nothing_read() {
    let (mut module, reads) = world(&[], &[], 0.0, none(), |_| panic!("a read"));
    assert_eq!(mirrored(&mut module, [0.0; 3], [0.0, 1.0, 0.0], 0.8), [0.0, 0.0, 1.0]);
    let words = [pixel([0.0; 3], [0.0, 1.0, 0.0]), bits(&[0.0, 0.0, 1.0]).collect()].concat();
    assert_eq!(floats(&mut module, "volume_irradiance", &words), [0.0, 0.0, 1.0]);
    assert!(reads.borrow().is_empty());
}
