//! The baked light in the lit fragment (`lighting/lightmap.wgsl`; task LM of milestone CM4): the decode against the
//! engine's own (`src/engine/render/lightmaps/{rgbd,directional}.ts`, whose answers `coreDecodeCases.test.ts` writes to
//! `lightmap_cases.txt`), and the fragment that takes it, whole. `kernel_eval` runs the text.

mod kernel_eval;

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use kernel_eval::{cases, word, Evaluator};
use render_shader::colour;
use render_shader::geometry::{lit, GeometryVariant, MaterialValues, ViewValues, MATERIAL_BYTES, VIEW_RECORD_BYTES};
use render_shader::lighting::{bind, flag, LightingRow, Sun, SHADOWS_BYTES};

/// The bindings of group 1 the two atlases are at.
const LIGHT: u32 = 22;
const DIRECTION: u32 = 24;

const NORMAL: [f32; 3] = [0.375, 0.75, -0.5];
/// Where the pixel is in the atlas.
const PLACE: [f32; 2] = [0.3125, 0.6875];
/// What stands where the lightmap's light goes, for the function alone.
const OTHERWISE: [f32; 3] = [7.0, 8.0, 9.0];

fn text_of(bits: u16) -> String {
    colour::compose(GeometryVariant::new(bits)).unwrap().into_text()
}

fn lightmapped() -> String {
    use GeometryVariant as V;
    text_of(V::NORMAL | V::UV2 | V::LIGHTMAP)
}

fn unorm(bytes: [u32; 4]) -> [u32; 4] {
    bytes.map(|byte| (byte as f32 / 255.0).to_bits())
}

fn floats(words: Vec<naga::Literal>) -> [f32; 3] {
    [0, 1, 2].map(|at| f32::from_bits(word(words[at])))
}

/// The chunk's functions, as a pixel of `normal` with the bits `lit` calls them.
fn chunk() -> String {
    let at = "var p: LitPoint; p.normal = normal; p.lit = lit; p.lightmap = place;";
    format!(
        "{}
fn irradiance_of(normal: vec3f, lit: u32, place: vec2f, otherwise: vec3f) -> vec3f {{
    {at} return lightmap_irradiance(p, otherwise);
}}
fn alone_of(normal: vec3f, lit: u32, place: vec2f, light: vec3f) -> vec3f {{
    {at} return lightmap_alone(p, light);
}}
",
        lightmapped()
    )
}

/// The evaluator of [`chunk`] in a World whose lighting row has the flags `flags`.
fn calls(flags: u32) -> Evaluator {
    let mut module = Evaluator::new(&chunk());
    let mut row = LightingRow::NONE;
    row.counts[0] = flags;
    module.bind("lighting", row.bytes().chunks(4).map(|b| u32::from_le_bytes(b.try_into().unwrap())).collect());
    module
}

/// The three scalars `function` of [`chunk`] gives.
fn asked(module: &mut Evaluator, function: &str, normal: [u32; 3], bits: u32) -> [f32; 3] {
    let mut arguments = normal.to_vec();
    arguments.push(bits);
    arguments.extend(PLACE.map(f32::to_bits));
    arguments.extend(OTHERWISE.map(f32::to_bits));
    floats(module.call(function, &arguments))
}

#[test]
fn the_decode_is_the_engines_over_every_byte() {
    let mut module = calls(0);
    let held = Rc::new(Cell::new([[0u32; 4]; 2]));
    let seen = held.clone();
    module.textures(move |read| {
        assert_eq!((read.group, &read.at[..]), (1, &PLACE.map(f32::to_bits)[..]), "read where the pixel is");
        assert_eq!(read.level, Some(0), "at level 0");
        unorm(seen.get()[usize::from(read.binding == DIRECTION)])
    });
    let mut compared = 0;
    for case in cases(include_str!("lightmap_cases.txt")) {
        for asked_of in &case.asked {
            let [light, direction] = [0, 5].map(|at| core::array::from_fn(|n| asked_of.arguments[at + n]));
            let (power, directional) = (asked_of.arguments[4], asked_of.arguments[9]);
            held.set([light, direction]);
            let bits = lit::LIGHTMAP
                | lit::lightmap_scale((1u64 << power) as f32)
                | if directional != 0 { lit::LIGHTMAP_DIRECTIONS } else { 0 };
            let normal = core::array::from_fn(|n| asked_of.arguments[10 + n]);
            let got = asked(&mut module, "irradiance_of", normal, bits);
            // a share of the light near zero is a difference of two larger numbers: within so much of the light itself
            let whole = asked(&mut module, "irradiance_of", normal, bits & !lit::LIGHTMAP_DIRECTIONS);
            let weight = f32::max(direction[3] as f32 / 255.0, 1e-4);
            for n in 0..3 {
                let want = f32::from_bits(asked_of.answer[n]);
                let near = 2e-6 * if directional != 0 { whole[n] / weight } else { want };
                assert!((got[n] - want).abs() <= near, "{}: {:x?}: {got:?}, not {want}", case.name, asked_of.arguments);
            }
            compared += 1;
        }
    }
    assert_eq!(compared, 256 + 32 + 256);
}

#[test]
fn a_lightmap_that_is_not_there_leaves_the_light_that_was() {
    let mut module = calls(0);
    module.textures(|read| panic!("{read:?}"));
    let rest = lit::RECEIVES_SHADOWS | lit::LIGHTMAP_DIRECTIONS | lit::LIGHTMAP_POINT | 3 << lit::LIGHTMAP_SCALE_SHIFT;
    let normal = NORMAL.map(f32::to_bits);
    assert_eq!(asked(&mut module, "irradiance_of", normal, rest), OTHERWISE);
    // shown alone, it is black until it is there
    assert_eq!(asked(&mut module, "alone_of", normal, rest | lit::LIGHTMAP_ALONE), [0.0; 3]);
    assert_eq!(asked(&mut module, "alone_of", normal, rest), OTHERWISE);
}

#[test]
fn a_lightmap_shown_alone_is_its_light_and_nothing_of_the_surface() {
    let mut module = calls(0);
    module.textures(|read| unorm(if read.binding == LIGHT { [200, 100, 50, 128] } else { [128, 255, 128, 255] }));
    let bits = lit::LIGHTMAP | lit::LIGHTMAP_DIRECTIONS | lit::lightmap_scale(4.0);
    let normal = [0.0f32, 1.0, 0.0].map(f32::to_bits);
    let baked = asked(&mut module, "irradiance_of", normal, bits);
    assert!(baked.iter().all(|&light| light > 0.05), "{baked:?}");
    assert_eq!(asked(&mut module, "alone_of", normal, bits | lit::LIGHTMAP_ALONE), baked);
    assert_eq!(asked(&mut module, "alone_of", normal, bits), OTHERWISE);
}

/// Global illumination's rays find the same light: the surface takes none of its lightmap, and the debug view that
/// shows the lightmap alone still shows it.
#[test]
fn a_lightmap_is_left_to_global_illumination_but_shown_alone_all_the_same() {
    let bits = lit::LIGHTMAP | lit::lightmap_scale(4.0);
    let normal = NORMAL.map(f32::to_bits);
    let [without, with] = [0, flag::GLOBAL_ILLUMINATION].map(|flags| {
        let mut module = calls(flags);
        module.textures(|_| unorm([200, 100, 50, 128]));
        ["irradiance_of", "alone_of"].map(|function| asked(&mut module, function, normal, bits | lit::LIGHTMAP_ALONE))
    });
    assert!(without[0] != OTHERWISE && without[0] == without[1], "{without:?}");
    assert_eq!(with, [OTHERWISE, without[1]]);
}

/// `lightmapping.filtering: "point"`: both atlases at the centre of the texel the pixel is in, each by its own size.
#[test]
fn a_point_filtered_lightmap_is_read_at_the_centre_of_a_texel() {
    let mut module = calls(0);
    let at = Rc::new(RefCell::new(Vec::new()));
    let seen = at.clone();
    module.textures(move |read| {
        seen.borrow_mut().push((read.binding, [read.at[0], read.at[1]].map(f32::from_bits)));
        unorm([128, 128, 128, 255])
    });
    module.texture_sizes(|group, binding| {
        assert_eq!(group, 1);
        if binding == LIGHT { [8, 4] } else { [16, 16] }
    });
    let bits = lit::LIGHTMAP | lit::LIGHTMAP_DIRECTIONS;
    asked(&mut module, "irradiance_of", NORMAL.map(f32::to_bits), bits);
    assert_eq!(at.take(), [(LIGHT, PLACE), (DIRECTION, PLACE)]);
    asked(&mut module, "irradiance_of", NORMAL.map(f32::to_bits), bits | lit::LIGHTMAP_POINT);
    assert_eq!(at.take(), [(LIGHT, [2.5 / 8.0, 2.5 / 4.0]), (DIRECTION, [5.5 / 16.0, 11.5 / 16.0])]);
}

// ---------------------------------------------------------------------------------------------------------------------
// The whole fragment.

const ALBEDO: [f32; 3] = [0.75, 0.5, 0.25];
const EMITTED: [f32; 3] = [0.0625, 0.03125, 0.125];

/// The colour a rough surface with no highlight has under a sun of `radiance`, with the instance's `lit` bits.
fn shaded(text: &str, bits: u32, radiance: [f32; 3]) -> [f32; 3] {
    let mut module = Evaluator::new(text);
    module.textures(|read| match (read.group, read.binding) {
        (1, LIGHT) => unorm([200, 100, 50, 128]),
        (1, DIRECTION) => unorm([230, 200, 60, 190]),
        // the BRDF table: the directional albedo 1, so nothing is made up for energy lost
        (3, bind::LUTS) => [0.0f32, 1.0, 0.0, 1.0].map(f32::to_bits),
        _ => panic!("{read:?}"),
    });
    let mut view = [0.0; VIEW_RECORD_BYTES / 4];
    ViewValues { eye: [1.0, 2.0, -9.0], eye_w: -1.0, ..ViewValues::default() }.write(&mut view);
    let mut material = [0.0; MATERIAL_BYTES / 4];
    MaterialValues {
        base_colour: [ALBEDO[0], ALBEDO[1], ALBEDO[2], 1.0],
        emissive: EMITTED,
        metal: 0.0,
        roughness: 1.0,
        normal_scale: 1.0,
        alpha_cutoff: 0.5,
        reactive: 0.0,
        dielectric_f0: 0.0,
        uv_transform: [1.0, 1.0, 0.0, 0.0],
        uv_turn: [0.0, 0.0],
    }
    .write(&mut material);
    for (name, values) in [("view", &view[..]), ("material", &material[..])] {
        let words = module.words_of(name).expect("a block of the template");
        module.bind(name, values[..words].iter().map(|v| v.to_bits()).collect());
    }
    let mut row = LightingRow::NONE;
    row.suns[0] = Sun {
        direction: [-0.4, -1.0, 0.6, Sun::RADIUS],
        radiance: [radiance[0], radiance[1], radiance[2], 0.0],
        which: [3, 0, u32::MAX, 0],
    };
    row.counts = [flag::SPECULAR, 1, 0, 0];
    let of_bytes = |bytes: &[u8]| bytes.chunks(4).map(|b| u32::from_le_bytes(b.try_into().unwrap())).collect::<Vec<_>>();
    module.bind("lighting", of_bytes(row.bytes()));
    module.bind("shadows", vec![0; SHADOWS_BYTES / 4]);
    let arguments: Vec<u32> = module
        .parameters("colour")
        .iter()
        .flat_map(|(name, scalars)| match name.as_str() {
            "position" => [320.5, 180.5, 0.25, 1.0].map(f32::to_bits).to_vec(),
            "world_position" => [0.5, 1.25, 0.5].map(f32::to_bits).to_vec(),
            "view_z" => vec![9.5f32.to_bits()],
            "normal" => NORMAL.map(f32::to_bits).to_vec(),
            "lightmap" => PLACE.map(f32::to_bits).to_vec(),
            "lit" => vec![u32::MAX, bits],
            "front" => vec![1],
            "flags" => vec![0],
            "uv2" => [0.125, 0.875].map(f32::to_bits).to_vec(),
            other => panic!("{other}: {scalars} scalars this file has no value for"),
        })
        .collect();
    floats(module.call("colour", &arguments))
}

#[test]
fn a_lightmapped_surface_has_its_direct_light_and_the_baked_irradiance_times_its_albedo() {
    let text = lightmapped();
    let sun = [2.5, 2.25, 1.75];
    let there = lit::RECEIVES_SHADOWS | lit::LIGHTMAP | lit::LIGHTMAP_DIRECTIONS | lit::lightmap_scale(2.0);
    let direct = shaded(&text, lit::RECEIVES_SHADOWS, sun);
    // with no lightmap there it is the surface of a draw that never had one
    use GeometryVariant as V;
    assert_eq!(direct, shaded(&text_of(V::NORMAL | V::UV2), lit::RECEIVES_SHADOWS, sun));
    assert!((0..3).all(|n| direct[n] > EMITTED[n] + 0.05), "{direct:?}");

    // the irradiance worked out here from the bytes, for the surface's own normal
    let length = NORMAL.iter().map(|v| v * v).sum::<f32>().sqrt();
    let towards: f32 = [230.0, 200.0, 60.0].iter().zip(NORMAL).map(|(b, n)| (b / 127.5 - 1.0) * n / length).sum();
    let share = (towards * 0.5 + 0.5) / (190.0 / 255.0);
    let baked = [200.0f32, 100.0, 50.0].map(|b| (b / 255.0).powf(2.2) / (128.0 / 255.0) * 2.0 * share);
    for radiance in [sun, [0.0; 3]] {
        let (with, without) = (shaded(&text, there, radiance), shaded(&text, lit::RECEIVES_SHADOWS, radiance));
        for n in 0..3 {
            let want = without[n] + baked[n] * ALBEDO[n];
            assert!((with[n] - want).abs() < 2e-6 && baked[n] > 0.02, "{with:?}: channel {n} is not {want}");
        }
    }
    // shown alone (a debug view): the lightmap's light on white, whatever the surface and its lights are
    let alone = shaded(&text, there | lit::LIGHTMAP_ALONE, sun);
    assert!((0..3).all(|n| (alone[n] - baked[n]).abs() < 2e-6), "{alone:?}, not {baked:?}");
}
