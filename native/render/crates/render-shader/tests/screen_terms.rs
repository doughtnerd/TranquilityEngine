//! What a lit surface makes of the layers of `screen_light` (`shaders/lighting/screen.wgsl`; task D11c): the contact
//! shadows of a light by its channel, the occlusion in what it mirrors and between surfaces that light each other, and
//! that a blended surface reads neither. The functions are the composed fragment's, run on the CPU; that the occlusion
//! darkens the indirect light alone is `colour_fragment.rs`'.

mod kernel_eval;

use std::cell::Cell;
use std::rc::Rc;

use kernel_eval::{word, Evaluator};
use render_shader::colour::LIBRARY;
use render_shader::geometry::GeometryVariant;
use render_shader::lighting::{bind, LightingRow};
use render_shader::{compose, Define, COLOUR_SOURCE};

fn row_words(row: &LightingRow) -> Vec<u32> {
    row.bytes().chunks(4).map(|word| u32::from_le_bytes(word.try_into().unwrap())).collect()
}

/// The fragment of a surface with a normal, opaque or blended, under `row`. A texel of `screen_light` answers with its
/// layer in tens and its channel in ones, where the pixel is (7, 5); the count is of the texels read.
fn fragment(blended: bool, row: &LightingRow) -> (Evaluator, Rc<Cell<u32>>) {
    let variant = GeometryVariant::new(GeometryVariant::NORMAL).defines();
    let defines = if blended { [&variant[..], &[Define::on("BLENDED")]].concat() } else { variant.to_vec() };
    let text = compose("colour", COLOUR_SOURCE, &defines, &LIBRARY[..]).unwrap().into_text();
    let mut module = Evaluator::new(&text);
    module.bind("lighting", row_words(row));
    let reads = Rc::new(Cell::new(0));
    let seen = Rc::clone(&reads);
    module.textures(move |read| {
        assert_eq!((read.group, read.binding), (3, bind::SCREEN_LIGHT));
        assert_eq!((&read.at[..2], read.level), (&[7, 5][..], Some(0)));
        seen.set(seen.get() + 1);
        core::array::from_fn(|channel| (10.0 * read.layer.unwrap() as f32 + channel as f32).to_bits())
    });
    (module, reads)
}

/// A pixel's words, as `LitPoint` holds them: only what these functions read is not 0.
fn point(n_dot_v: f32, roughness: f32, albedo: [f32; 3]) -> Vec<u32> {
    let mut floats = vec![0.0; 12];
    floats.push(n_dot_v);
    floats.extend([0.0; 2]);
    floats.extend(albedo);
    floats.extend([0.0, roughness]);
    floats.extend([0.0; 9]);
    floats.push(1.0);
    let mut words: Vec<u32> = floats.into_iter().map(f32::to_bits).collect();
    words.extend([1, 1]);
    words.extend([7.5f32, 5.5, 0.5, 1.0].map(f32::to_bits));
    words
}

/// A light's words, as `Light` holds them: all 0 but its channel plus one.
fn light(contact: u32) -> Vec<u32> {
    // kind, row, layers; colour, direction, tangent, position; range, radius, cone; shape, size; shadow
    let mut words = vec![0; 3 + 12 + 4 + 3 + 1];
    words.push(contact);
    // cookie, profile, marks
    words.extend([0; 3]);
    words
}

fn one(module: &mut Evaluator, name: &str, arguments: &[u32]) -> f32 {
    let answer = module.call(name, arguments);
    assert_eq!(answer.len(), 1);
    f32::from_bits(word(answer[0]))
}

#[test]
fn a_light_takes_its_own_channel_of_the_contact_shadows_and_one_with_none_is_lit() {
    let mut row = LightingRow::NONE;
    row.screen_shadow[1] = 2;
    let (mut module, reads) = fragment(false, &row);
    let mut seen_by = |contact: u32| one(&mut module, "contact_shadow", &[point(0.5, 0.5, [0.5; 3]), light(contact)].concat());
    assert_eq!([1, 2, 3, 4].map(&mut seen_by), [20.0, 21.0, 22.0, 23.0]);
    assert_eq!(reads.get(), 4);
    assert_eq!((seen_by(0), reads.get()), (1.0, 4), "no channel, no read");

    // a frame with none: whatever the light's record holds
    let (mut module, reads) = fragment(false, &LightingRow::NONE);
    let lit = one(&mut module, "contact_shadow", &[point(0.5, 0.5, [0.5; 3]), light(3)].concat());
    assert_eq!((lit, reads.get()), (1.0, 0));
}

#[test]
fn a_blended_surface_takes_neither() {
    let mut row = LightingRow::NONE;
    (row.screen_shadow[0], row.screen_shadow[1]) = (0, 1);
    for (blended, wanted) in [(false, [0.0, 10.0]), (true, [1.0, 1.0])] {
        let (mut module, reads) = fragment(blended, &row);
        let at = point(0.5, 0.5, [0.5; 3]);
        let seen = one(&mut module, "screen_occlusion", &at);
        let lit = one(&mut module, "contact_shadow", &[at, light(1)].concat());
        assert_eq!([seen, lit], wanted, "blended {blended}");
        assert_eq!(reads.get(), if blended { 0 } else { 2 });
    }
}

#[test]
fn what_is_mirrored_is_darkened_as_the_surface_is_rough() {
    let (mut module, _) = fragment(false, &LightingRow::NONE);
    let mut left = |n_dot_v: f32, roughness: f32, occlusion: f32| {
        one(&mut module, "specular_occlusion", &[point(n_dot_v, roughness, [0.5; 3]), vec![occlusion.to_bits()]].concat())
    };
    for n_dot_v in [0.0, 0.05, 0.4, 1.0] {
        for roughness in [0.0, 0.3, 1.0] {
            assert_eq!(left(n_dot_v, roughness, 1.0), 1.0, "nothing in the way at {n_dot_v}, {roughness}");
            assert!(left(n_dot_v, roughness, 0.0) < 1e-6, "all shut out at {n_dot_v}, {roughness}");
            let (more, less) = (left(n_dot_v, roughness, 0.7), left(n_dot_v, roughness, 0.4));
            assert!((0.0..=1.0).contains(&less) && less <= more && more <= 1.0, "{less} {more}");
        }
        // all rough, it is the diffuse light's share
        assert!((left(n_dot_v.max(0.4), 1.0, 0.6) - 0.6).abs() < 0.01);
    }
    // smooth and seen from the front, half shut in: most of what it mirrors is still there
    assert!(left(1.0, 0.1, 0.5) > 0.6);
    assert!(left(0.05, 0.1, 0.5) < 0.3);
}

#[test]
fn a_bright_crease_is_lit_by_its_own_walls() {
    let (mut module, _) = fragment(false, &LightingRow::NONE);
    let mut bounced = |albedo: f32, occlusion: f32| {
        let answer = module.call("bounced_occlusion", &[point(0.5, 0.5, [albedo; 3]), vec![occlusion.to_bits()]].concat());
        let [r, g, b] = [0, 1, 2].map(|at| f32::from_bits(word(answer[at])));
        assert!(r == g && g == b);
        r
    };
    for occlusion in [0.0, 0.3, 0.7, 1.0] {
        let mut last = occlusion;
        for albedo in [0.02, 0.2, 0.5, 0.9] {
            let lit = bounced(albedo, occlusion);
            assert!(lit >= last - 1e-6 && lit <= 1.01, "{albedo} {occlusion}: {lit} after {last}");
            last = lit;
        }
    }
    assert!((bounced(0.02, 0.5) - 0.5).abs() < 0.02, "a black one has no light to give");
    assert!(bounced(0.9, 0.5) > 0.65);
}

/// Task D13c: a mirror's light is laid over the probes and the environment by its weight, and a blended surface, whose
/// pixel holds the opaque one's mirror behind it, keeps them.
#[test]
fn a_mirror_covers_the_probes_by_its_weight_and_never_those_of_a_blended_surface() {
    let mut row = LightingRow::NONE;
    let probes = [4.0f32, 5.0, 6.0];
    let mut seen_by = |blended: bool, layer: i32| {
        row.screen_other[0] = layer;
        let (mut module, reads) = fragment(blended, &row);
        let counted = Rc::clone(&reads);
        module.textures(move |read| {
            assert_eq!((read.binding, &read.at[..2], read.layer), (bind::SCREEN_LIGHT, &[7, 5][..], Some(3)));
            counted.set(counted.get() + 1);
            [1.0f32, 2.0, 3.0, 0.25].map(f32::to_bits)
        });
        let answer = module.call("planar_reflection", &[point(0.5, 0.5, [0.5; 3]), probes.map(f32::to_bits).to_vec()].concat());
        ([0, 1, 2].map(|at| f32::from_bits(word(answer[at]))), reads.get())
    };
    // the texel is the light times its weight, and the weight
    assert_eq!(seen_by(false, 3), ([4.0, 5.75, 7.5], 1));
    assert_eq!(seen_by(true, 3), (probes, 0));
    // a frame without a mirror
    assert_eq!(seen_by(false, -1), (probes, 0));
}
