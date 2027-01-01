//! The lit fragment run whole (`colour.wgsl`'s `colour`, its chunks and the geometry template it includes), on inputs
//! chosen here, against the words the fragment gave before the lighting was split into chunks (seam S3 of milestone
//! CM4): **the same inputs give the same colour, bit for bit.**
//!
//! `kernel_eval` runs it: naga's own evaluator does the arithmetic, a texture answers a number made from exactly what
//! was asked of it (so a coordinate that moved by one bit gives another colour), and a derivative is a fraction of its
//! value. What this cannot see is what a GPU adds: its rounding, a real texture, a real neighbour.
//!
//! The cases are every setup of the lights in [`setups`] over every surface in [`SURFACES`]. `colour_fragment.txt`
//! was written from the shader text at commit c8e003f67, before any line of it was moved.
//!
//! **The colours moved once, for ruling R159** (task D9a): the ambient light lost its highlight. The cases with no
//! specular light show that nothing else did: they gave the same colour to the last bit or the one before it, the
//! ambient light being added to the irradiance now and not to the lights' sum.
//!
//! **And for finding K126**: a sun's shadow is read with the bias of the pixel's own plane, so the cases whose sun has a
//! map (13 of a surface's 20) compare it with another depth. The others gave the same colour to the last bit.

mod kernel_eval;

use std::cell::RefCell;
use std::fmt::Write;
use std::rc::Rc;

use kernel_eval::{word, Evaluator, Read, SLOPE};
use render_shader::fill::Contribution;
use render_shader::fnv1a64;
use render_shader::frame::{Code, Plugin, Request, Shaders, COLOUR};
use render_shader::geometry::{GeometryVariant, MaterialValues, ViewValues, MATERIAL_BYTES, VIEW_RECORD_BYTES};
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::lighting::{
    bind, flag, pack_shadows, LightingRow, ShadowLightInputs, ShadowsInputs, Sun, SHADOWS_BYTES, SUNS,
    table,
};

const GOLDEN: &str = include_str!("colour_fragment.txt");

/// A number in [0, 1) made of `words`.
fn hashed(words: &[u32]) -> f32 {
    let bytes: Vec<u8> = words.iter().flat_map(|word| word.to_le_bytes()).collect();
    (fnv1a64(&bytes) >> 41) as f32 / (1u32 << 23) as f32
}

/// What a texture answers: from everything asked of it. Within [0.25, 0.75): a normal map's normal is never zero, and
/// a blocker search finds texels on both sides of a depth in the middle.
fn texel(read: &Read) -> [u32; 4] {
    // (the BRDF table was level 0 of a texture of its own when the colours were kept)
    let level = if (read.group, read.binding) == (3, bind::LUTS) {
        assert_eq!(read.level, Some((table::BRDF as f32).to_bits()));
        Some(0)
    } else {
        read.level
    };
    let mut asked = vec![read.group, read.binding, read.layer.unwrap_or(99), level.unwrap_or(99)];
    asked.push(read.compared.unwrap_or(99));
    asked.extend(&read.at);
    core::array::from_fn(|channel| {
        asked.push(channel as u32);
        (0.25 + 0.5 * hashed(&asked)).to_bits()
    })
}

/// One surface: its variant, whether its front is seen, and which side the sun is on (1: above), so that it is lit.
const SURFACES: [(&str, u16, bool, f32); 5] = {
    use GeometryVariant as V;
    [
        ("bare", 0, true, -1.0),
        ("normals", V::NORMAL, true, 1.0),
        (
            "maps",
            V::NORMAL | V::UV | V::BASE_COLOUR_MAP | V::METAL_ROUGHNESS_MAP | V::EMISSIVE_MAP | V::NORMAL_MAP,
            true,
            1.0,
        ),
        ("back", V::NORMAL | V::VERTEX_COLOR | V::TWO_SIDED, false, -1.0),
        ("tangents", V::NORMAL | V::UV | V::UV2 | V::TANGENT | V::NORMAL_MAP, true, 1.0),
    ]
};

/// A sun with a map of `count` cascades (0: a plain map), filtered by `filter` (1: PCSS) with `kernel`. The splits are
/// in the way that the surfaces' depth is in cascade `at`, `blend` of the way to its end.
fn mapped(filter: u32, kernel: u32, plain: bool, at: usize) -> ShadowsInputs {
    let mut light = ShadowLightInputs {
        filter,
        kernel,
        cascade_count: if plain { 1 } else { 4 },
        plain: u32::from(plain),
        first_layer: 2,
        light: 3,
        info: if filter == 1 { [0.125, 1.0 / 1024.0, 48.0, 0.0] } else { [0.125, 1024.0, 1.0 / 1024.0, 0.0] },
        depth_values: [0.0, 1.0],
        cascade_blend_factor: 10.0,
        penumbra_darkness: 0.75,
        ..ShadowLightInputs::default()
    };
    for (cascade, matrix) in light.matrices.iter_mut().enumerate() {
        let scale = 0.0625 / (1.0 + cascade as f32 * 0.5);
        *matrix = [
            scale, 0.0, 0.0, 0.0, //
            0.0, scale * 0.75, scale * 0.25, 0.0, //
            0.0, scale * 0.5, scale * 0.25, 0.0, //
            0.0625, -0.125, 0.5, 1.0,
        ];
        // the surfaces are 9.5 metres off: the last split below is short of it, or the chosen one just beyond
        light.view_frustum_z[cascade] = match cascade {
            _ if at == 4 => cascade as f32 + 1.0,
            _ if cascade < at => 2.0 + cascade as f32,
            _ => 9.625 + 8.0 * (cascade - at) as f32,
        };
        light.frustum_lengths[cascade] = 4.0 + 4.0 * cascade as f32;
        light.light_size_uv_correction[cascade] = [1.0 / (1.0 + cascade as f32), 0.875 / (1.0 + cascade as f32)];
        light.depth_correction[cascade] = 1.0 + 0.25 * cascade as f32;
    }
    let mut out = ShadowsInputs::default();
    out.count = 2;
    out.lights[1] = light;
    out
}

/// The lights of a case.
#[derive(Clone, Copy)]
struct Lights {
    radiance: [f32; 3],
    specular: bool,
    ambient: [f32; 3],
    /// The sun's slot in the shadows' block plus one.
    shadow: u32,
}

impl Lights {
    /// The view's row, the sun above or below by `above`.
    fn row(&self, above: f32) -> LightingRow {
        let mut row = LightingRow::NONE;
        let three = |[x, y, z]: [f32; 3], w: f32| [x, y, z, w];
        row.suns[0] = Sun {
            direction: three([-0.4, -1.0, 0.6].map(|v| v * above), Sun::RADIUS),
            radiance: three(self.radiance, 0.0),
            which: [3, self.shadow, u32::MAX, 0],
        };
        row.ambient_radiance = three(self.ambient, 0.0);
        row.counts = [if self.specular { flag::SPECULAR } else { 0 }, 1, 0, 0];
        row
    }
}

fn setups() -> Vec<(String, Lights, ShadowsInputs)> {
    let sunny = Lights { radiance: [2.5, 2.25, 1.75], specular: true, ambient: [0.3, 0.35, 0.45], shadow: 0 };
    let none = ShadowsInputs::default();
    let dark = Lights { radiance: [0.0; 3], ambient: [0.0; 3], ..sunny };
    let mut out = vec![
        ("no map".to_string(), sunny, none),
        ("no specular".into(), Lights { specular: false, ..sunny }, none),
        ("ambient alone".into(), Lights { radiance: [0.0; 3], specular: false, ..sunny }, none),
        ("dark".into(), dark, none),
        // brighter than the target holds: the bound of the sum
        ("blinding".into(), Lights { radiance: [4.0e6; 3], ..sunny }, none),
    ];
    let shadowed = Lights { shadow: 2, ..sunny };
    for (filter, name) in [(0, "PCF"), (1, "PCSS")] {
        for kernel in 0..3 {
            for plain in [false, true] {
                let kind = if plain { "plain" } else { "cascades" };
                out.push((format!("{kind} {name} {kernel}"), shadowed, mapped(filter, kernel, plain, 1)));
            }
        }
    }
    // the last cascade (no blend), past them all, and a slot the block does not have
    out.push(("the last cascade".into(), shadowed, mapped(0, 1, false, 3)));
    out.push(("past the cascades".into(), shadowed, mapped(0, 1, false, 4)));
    out.push(("no such slot".into(), Lights { shadow: 3, ..sunny }, mapped(0, 1, false, 1)));
    out
}

fn words(bytes: &[u8]) -> Vec<u32> {
    bytes.chunks(4).map(|word| u32::from_le_bytes(word.try_into().unwrap())).collect()
}

fn view_words() -> Vec<u32> {
    let mut values = ViewValues {
        eye: [1.0, 2.0, -9.0],
        eye_w: -1.0,
        ..ViewValues::default()
    };
    values.view = [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1.0, -2.0, 9.0, 1.0,
    ];
    let mut out = [0.0; VIEW_RECORD_BYTES / 4];
    values.write(&mut out);
    out.map(f32::to_bits).to_vec()
}

fn material() -> MaterialValues {
    MaterialValues {
        base_colour: [0.75, 0.5, 0.25, 1.0],
        emissive: [0.0625, 0.03125, 0.125],
        metal: 0.375,
        roughness: 0.4375,
        normal_scale: 0.75,
        alpha_cutoff: 0.5,
        reactive: 0.0,
        dielectric_f0: MaterialValues::DIELECTRIC_F0,
        uv_transform: [1.0, 1.0, 0.0, 0.0],
        uv_turn: [0.0, 0.0],
    }
}

fn material_words(values: &MaterialValues) -> Vec<u32> {
    let mut out = [0.0; MATERIAL_BYTES / 4];
    values.write(&mut out);
    out.map(f32::to_bits).to_vec()
}

/// The words of the fragment's parameter `name`.
fn varying(name: &str, scalars: usize, front: bool, flags: u32) -> Vec<u32> {
    let floats: &[f32] = match name {
        "position" => &[320.5, 180.5, 0.25, 1.0],
        "world_position" => &[0.5, 1.25, 0.5],
        "view_z" => &[9.5],
        "normal" => &[0.375, 0.75, -0.5],
        "uv" => &[0.3125, 0.6875],
        "uv2" => &[0.125, 0.875],
        "colour" => &[0.875, 0.75, 0.625, 1.0],
        "tangent" => &[0.8, 0.0, 0.6, 1.0],
        "front" => return vec![u32::from(front)],
        "flags" => return vec![flags],
        "lit" => return vec![1, 1],
        other => panic!("{other}: a varying of {scalars} scalars this file has no value for"),
    };
    assert_eq!(floats.len(), scalars, "{name}");
    floats.iter().map(|v| v.to_bits()).collect()
}

/// The words of the colour the fragment of `text` gives with the row `row`, and the bindings of group 3 it sampled.
fn shaded(text: &str, front: bool, row: &LightingRow, shadows: &ShadowsInputs) -> (Vec<u32>, Vec<u32>) {
    shaded_under(text, front, row, shadows, &Under { flags: 0, decals: [0; 4], sky: texel, material: material() })
}

/// The surface's own half of a case.
struct Under {
    /// The instance's geometry flags.
    flags: u32,
    /// The decals' packed texel at the pixel.
    decals: [u32; 4],
    /// What the environment's cube answers.
    sky: fn(&Read) -> [u32; 4],
    material: MaterialValues,
}

fn shaded_under(
    text: &str,
    front: bool,
    row: &LightingRow,
    shadows: &ShadowsInputs,
    under: &Under,
) -> (Vec<u32>, Vec<u32>) {
    // a module of its own a case: the evaluator keeps every value it made
    let mut module = Evaluator::new(text);
    let read = Rc::new(RefCell::new(Vec::new()));
    let seen = read.clone();
    let (decals, sky) = (under.decals, under.sky);
    module.textures(move |read| {
        if read.group == 3 {
            seen.borrow_mut().push(read.binding);
        }
        if (read.group, read.binding) == (3, bind::SCREEN_BITS) {
            return decals;
        }
        if (read.group, read.binding) == (3, bind::SKY_CUBE) {
            return sky(read);
        }
        texel(read)
    });
    for (name, mut value) in [("view", view_words()), ("material", material_words(&under.material))] {
        value.truncate(module.words_of(name).expect("a block of the template"));
        module.bind(name, value);
    }
    module.bind("lighting", words(row.bytes()));
    let mut block = [0; SHADOWS_BYTES];
    pack_shadows(shadows, &mut block);
    module.bind("shadows", words(&block));
    let arguments: Vec<u32> = module
        .parameters("colour")
        .iter()
        .flat_map(|(name, scalars)| varying(name, *scalars, front, under.flags))
        .collect();
    let colour = module.call("colour", &arguments).into_iter().map(word).collect();
    let mut read = read.take();
    read.sort_unstable();
    read.dedup();
    (colour, read)
}

fn text_of(bits: u16) -> String {
    render_shader::colour::compose(GeometryVariant::new(bits)).unwrap().into_text()
}

/// Every case's name and the four words of its colour.
fn run() -> String {
    let mut out = String::new();
    for (surface, bits, front, above) in SURFACES {
        let text = text_of(bits);
        for (setup, lights, shadows) in setups() {
            let (colour, _) = shaded(&text, front, &lights.row(above), &shadows);
            let colour: Vec<String> = colour.into_iter().map(|word| format!("{word:08x}")).collect();
            writeln!(out, "{surface}, {setup}: {}", colour.join(" ")).unwrap();
        }
    }
    out
}

#[test]
fn a_frame_with_no_input_is_the_emitted_light_and_reads_the_brdf_table_alone() {
    let (surface, bits, front, _) = SURFACES[1];
    let text = text_of(bits);
    let nothing = ShadowsInputs::default();
    let (colour, read) = shaded(&text, front, &LightingRow::NONE, &nothing);
    assert_eq!(colour, [0.0625f32, 0.03125, 0.125, 1.0].map(f32::to_bits), "{surface}");
    assert_eq!(read, [bind::LUTS]);

    // no sun is what a sun that gives no light is
    let dim = Lights { radiance: [0.0; 3], specular: true, ambient: [0.3, 0.35, 0.45], shadow: 0 };
    let black = dim.row(1.0);
    let mut none = black;
    none.counts[1] = 0;
    assert_eq!(shaded(&text, front, &none, &nothing), shaded(&text, front, &black, &nothing));
}

/// The normals' surface with code in the slots of `code` (a slot, its text, what it reads).
fn text_with(code: &[(&'static str, &'static str, &'static [&'static str])]) -> String {
    let code: Vec<Code<'_>> = code
        .iter()
        .map(|&(slot, wgsl, reads)| Code::new(Contribution::new("probe", slot, wgsl, reads)))
        .collect();
    let shaders = Shaders { shaders: &[], features: &[], plugins: &[Plugin { feature: None, code: &code }] };
    let defines = GeometryVariant::new(SURFACES[1].1).defines();
    let request =
        Request { template: &COLOUR, defines: &defines, hooks: &Hooks::NONE, key: &ShaderKey::default() };
    shaders.compose(&request).unwrap_or_else(|error| panic!("{error}")).into_text()
}

/// What `occlusion` leaves of the diffuse light on a surface of `albedo`, with what bounces between the surfaces that shut
/// it out (Jimenez and others 2016, "Practical Real-Time Strategies for Accurate Indirect Occlusion", equation 14's fit).
fn bounced(albedo: f32, occlusion: f32) -> f32 {
    let (a, b, c) = (2.0404 * albedo - 0.3324, -4.7951 * albedo + 0.6417, 2.7552 * albedo + 0.6903);
    (((occlusion * a + b) * occlusion + c) * occlusion).clamp(occlusion, 1.0)
}

/// A surface under a decal is lit as the material with the decal's values is; one that takes none, a frame with none
/// and a pixel with none are lit as they were, the first two without a read.
#[test]
fn the_decals_are_mixed_into_the_surface_before_it_is_lit() {
    const TAKES_DECALS: u32 = 1;
    const NEUTRAL: [u32; 4] = [0xff00_0000, 0xffff_ffff, 0, 0xff00_0000];
    // a base colour of (1, 0, 1), no metal, an occlusion of 128 / 255, all rough, all of it the decal's
    const COVERING: [u32; 4] = [0x00ff_00ff, 0xffff_ffff, 0, 0x00ff_8000];
    let (_, bits, front, above) = SURFACES[1];
    let sunny = Lights { radiance: [2.5, 2.25, 1.75], specular: true, ambient: [0.0; 3], shadow: 0 };
    let nothing = ShadowsInputs::default();
    let absent = sunny.row(above);
    let mut held = absent;
    held.screen_other[1] = 0;
    let of = |text: &str, row: &LightingRow, flags, decals, material| {
        shaded_under(text, front, row, &nothing, &Under { flags, decals, sky: texel, material })
    };
    let text = text_of(bits);
    let bare = shaded(&text, front, &absent, &nothing);
    assert_eq!(of(&text, &absent, TAKES_DECALS, COVERING, material()), bare, "a frame with none");
    assert_eq!(of(&text, &held, 0, COVERING, material()), bare, "a surface that takes none");
    let (colour, read) = of(&text, &held, TAKES_DECALS, NEUTRAL, material());
    assert_eq!((colour, read), (bare.0.clone(), vec![bind::LUTS, bind::SCREEN_BITS]), "a pixel with none");

    let painted = MaterialValues { base_colour: [1.0, 0.0, 1.0, 1.0], metal: 0.0, roughness: 1.0, ..material() };
    let floats = |words: Vec<u32>| [0, 1, 2].map(|at| f32::from_bits(words[at]));
    let close = |got: [f32; 3], wanted: [f32; 3]| {
        let near = got.iter().zip(wanted).all(|(got, wanted)| (got - wanted).abs() < 2e-6);
        assert!(near, "{got:?}, not {wanted:?}");
    };
    let covered = floats(of(&text, &held, TAKES_DECALS, COVERING, material()).0);
    let wanted = floats(of(&text, &absent, 0, NEUTRAL, painted).0);
    close(covered, wanted);
    assert!((0..3).any(|at| (covered[at] - f32::from_bits(bare.0[at])).abs() > 0.05), "it shows");

    // its occlusion darkens the indirect light alone: a unit of irradiance, which the albedo makes of it
    let lit_all_round = text_with(&[("irradiance", "env.env_irradiance += vec3f(1.0);", &["env_irradiance"])]);
    let indirect = |decals, material| {
        let with = floats(of(&lit_all_round, &held, TAKES_DECALS, decals, material).0);
        let without = floats(of(&text, &held, TAKES_DECALS, decals, material).0);
        [0, 1, 2].map(|at| with[at] - without[at])
    };
    // (what a unit of irradiance leaves is the albedo)
    let left = indirect(NEUTRAL, painted).map(|albedo| albedo * bounced(albedo, 128.0 / 255.0));
    close(indirect(COVERING, material()), left);
}

/// What a pass before this one found shut out darkens the indirect light and not the direct (ruling R163): the diffuse by
/// itself and what bounces back at the surface's albedo, the mirrored by what a surface as rough as this one mirrors of it. The layer is the row's; with none the
/// texture is not read.
#[test]
fn the_screens_occlusion_darkens_the_indirect_light_alone() {
    let (_, bits, front, above) = SURFACES[1];
    let nothing = ShadowsInputs::default();
    let mut dark = Lights { radiance: [0.0; 3], specular: true, ambient: [0.0; 3], shadow: 0 }.row(above);
    let mut sunny = Lights { radiance: [2.5, 2.25, 1.75], specular: true, ambient: [0.0; 3], shadow: 0 }.row(above);
    let colour = |text: &str, row: &LightingRow, layer: i32| {
        let mut row = *row;
        row.screen_shadow[0] = layer;
        let (colour, read) = shaded(text, front, &row, &nothing);
        assert_eq!(read.contains(&bind::SCREEN_LIGHT), layer >= 0, "layer {layer}");
        [0, 1, 2].map(|at| f32::from_bits(colour[at]))
    };
    let bare = text_of(bits);
    assert_eq!(colour(&bare, &sunny, 0), colour(&bare, &sunny, -1), "the sun's light");

    // a unit of each indirect light, which the surface makes something of; both rows, for the direct light beside it
    let around = text_with(&[("irradiance", "env.env_irradiance += vec3f(1.0);", &["env_irradiance"])]);
    let mirrored = text_with(&[("probeReflection", "env.env_radiance += vec3f(1.0);", &["env_radiance"])]);
    let n_dot_v = {
        let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let (normal, to_eye) = ([0.375f32, 0.75, -0.5], [0.5f32, 0.75, -9.5]);
        dot(normal, to_eye) / (dot(normal, normal) * dot(to_eye, to_eye)).sqrt()
    };
    for row in [&mut dark, &mut sunny] {
        let mut seen = Vec::new();
        for layer in [0, 3] {
            let asked = Read { group: 3, binding: bind::SCREEN_LIGHT, at: vec![320, 180], layer: Some(layer), level: Some(0), compared: None };
            let occlusion = f32::from_bits(texel(&asked)[0]);
            // Lagarde and de Rousiers 2014, listing 26, for the material's roughness of 0.4375
            let rough = (-16.0 * 0.4375f32 * 0.4375 - 1.0).exp2();
            let left = (n_dot_v + occlusion).powf(rough) - 1.0 + occlusion;
            for (text, diffuse) in [(&around, true), (&mirrored, false)] {
                let without = colour(&bare, row, -1);
                let (whole, darkened) = (colour(text, row, -1), colour(text, row, layer as i32));
                for at in 0..3 {
                    let (unit, kept) = (whole[at] - without[at], darkened[at] - without[at]);
                    // (what a unit of irradiance leaves is the albedo)
                    let share = if diffuse { bounced(unit, occlusion) } else { left };
                    assert!(unit > 0.02 && (kept - unit * share).abs() < 2e-5, "{at}: {kept} of {unit}, not {share}");
                }
            }
            seen.push(occlusion);
        }
        assert!((seen[0] - seen[1]).abs() > 0.01, "the layers tell themselves apart: {seen:?}");
    }
}

/// Code in each of the lighting's slots moves the term the slot is for, and no other: what each leaves is known from the
/// fragment with no code. (The two slots of an area light have no light to run in yet: the test after this one.)
#[test]
fn code_in_a_lighting_slot_changes_the_term_the_slot_is_for() {
    const EMITTED: [f32; 3] = [0.0625, 0.03125, 0.125];
    let (_, bits, front, above) = SURFACES[1];
    let nothing = ShadowsInputs::default();
    let sunny = Lights { radiance: [2.5, 2.25, 1.75], specular: true, ambient: [0.0; 3], shadow: 0 };
    let row = sunny.row(above);
    let of = |text: &str, row: &LightingRow| -> [f32; 3] {
        let (colour, _) = shaded(text, front, row, &nothing);
        [0, 1, 2].map(|channel| f32::from_bits(colour[channel]))
    };
    let lit = of(&text_of(bits), &row);
    let diffuse = of(&text_of(bits), &Lights { specular: false, ..sunny }.row(above));
    let minus = |a: [f32; 3], b: [f32; 3]| [0, 1, 2].map(|at| a[at] - b[at]);
    let plus = |a: [f32; 3], b: [f32; 3]| [0, 1, 2].map(|at| a[at] + b[at]);
    let (highlight, reflected) = (minus(lit, diffuse), minus(diffuse, EMITTED));
    assert!(highlight.iter().chain(&reflected).all(|&term| term > 0.01), "{highlight:?} {reflected:?}");

    let close = |slot: &str, got: [f32; 3], wanted: [f32; 3]| {
        let near = got.iter().zip(wanted).all(|(got, wanted)| (got - wanted).abs() < 2e-6);
        assert!(near, "{slot}: {got:?}, not {wanted:?}");
    };
    // one unit of irradiance is the albedo, one of radiance the reflectance: each told by its own slot, and held by
    // another's below
    let one = |slot, wgsl, reads| minus(of(&text_with(&[(slot, wgsl, reads)]), &row), lit);
    let albedo = one("irradiance", "env.env_irradiance += vec3f(1.0);", &["env_irradiance"]);
    let reflectance = one("probeReflection", "env.env_radiance += vec3f(1.0);", &["env_radiance"]);
    // 0.75, 0.5, 0.25 with a metalness of 0.375 and an F0 of 0.04
    close("irradiance", albedo, [0.75, 0.5, 0.25].map(|base| base * (1.0 - 0.375) * (1.0 - 0.04)));
    assert!(reflectance[0] > reflectance[1] && reflectance[1] > reflectance[2] && reflectance[2] > 0.04, "{reflectance:?}");

    const NO_DIFFUSE: &str = "totals.diffuse = vec3f(0.0);";
    const DIFFUSE: &[&str] = &["diffuse"];
    let added = ("irradiance", "env.env_irradiance += vec3f(1.0);", &["env_irradiance"] as &[&str]);
    let cases: [(&[(&str, &str, &[&str])], [f32; 3]); 10] = [
        (&[("lightSkip", "light.atten = 0.0;", &["atten"])], EMITTED),
        (&[("lightShadow", "light.shadow = 0.0;", &["shadow"])], EMITTED),
        (&[("directDiffuse", NO_DIFFUSE, DIFFUSE)], plus(highlight, EMITTED)),
        (&[("directSpecular", "totals.specular = vec3f(0.0);", &["specular"])], diffuse),
        (&[("lightTotals", "totals.diffuse += vec3f(1.0);", DIFFUSE)], plus(lit, albedo)),
        (&[("clearcoatRadiance", "coat.coat_radiance = vec3f(1.0);", &["coat_radiance"])], plus(lit, [1.0; 3])),
        (&[added, ("translucencyFront", "translucency.translucency = 0.5;", &["translucency"])],
            plus(lit, albedo.map(|a| a * 0.5))),
        (&[("translucencyIrradiance", "translucency.transmitted = vec3f(1.0);", &["transmitted"])],
            plus(lit, [1.0; 3])),
        (&[("finalDiffuse", NO_DIFFUSE, DIFFUSE)], plus(highlight, EMITTED)),
        (&[added, ("fragment.beforeFinalColor", "env.env_irradiance = vec3f(0.0);", &["env_irradiance"])], lit),
    ];
    for (code, wanted) in cases {
        close(code.last().unwrap().0, of(&text_with(code), &row), wanted);
    }
}

/// The light a slot is shown is the light: its row, the way to it, its colour; and the pixel is the pixel.
#[test]
fn a_light_slot_reads_the_light_the_surface_and_the_pixel() {
    let (_, _, front, above) = SURFACES[1];
    let mut row = Lights { radiance: [2.5, 2.25, 1.75], specular: true, ambient: [0.0; 3], shadow: 0 }.row(above);
    row.suns[1] = Sun { direction: [0.0, -2.0, 0.0, 0.0], radiance: [0.5, 0.25, 0.125, 0.0], which: [7, 0, u32::MAX, 0] };
    row.counts[1] = 2;
    let shown = |wgsl, reads| {
        // written over both lobes of the second sun, the first skipped: what the slot saw is what the pixel gets,
        // times the albedo
        let text = text_with(&[
            ("lightSkip", "light.atten = f32(light.index == 7u);", &["index", "atten"]),
            ("directDiffuse", wgsl, reads),
            ("directSpecular", "totals.specular = vec3f(0.0);", &["specular"]),
            ("finalDiffuse", "totals.diffuse /= gbuffer.albedo;", &["diffuse", "albedo"]),
            ("fragment.beforeFinalColor", "totals.diffuse -= gbuffer.emissive;", &["diffuse", "emissive"]),
        ]);
        let (colour, _) = shaded(&text, front, &row, &ShadowsInputs::default());
        [0, 1, 2].map(|channel| f32::from_bits(colour[channel]))
    };
    let near = |got: [f32; 3], wanted: [f32; 3]| {
        assert!(got.iter().zip(wanted).all(|(got, wanted)| (got - wanted).abs() < 2e-6), "{got:?}, not {wanted:?}");
    };
    near(shown("totals.diffuse = light.color + light.dir;", &["diffuse", "color", "dir"]), [0.5, 1.25, 0.125]);
    // the normal is (0.375, 0.75, -0.5) made unit, the light straight above
    let up = 0.75 / (0.375f32 * 0.375 + 0.75 * 0.75 + 0.5 * 0.5).sqrt();
    near(
        shown("totals.diffuse = vec3f(light.ndl, gbuffer.normal_w.y, light.atten);", &["diffuse", "ndl", "normal_w", "atten"]),
        [up, up, 1.0],
    );
    near(
        shown(
            "totals.diffuse = vec3f(gbuffer.metallic, pixel.frag_coord.x / 1024.0, f32(gbuffer.shading_model == SHADING_MODEL_DEFAULT));",
            &["diffuse", "metallic", "frag_coord", "shading_model"],
        ),
        [0.375, 320.5 / 1024.0, 1.0],
    );
}

/// An area light's two slots stand between its form and its lobes, in the light's own branch.
#[test]
fn an_area_lights_slots_stand_between_its_form_and_its_lobes() {
    let text = text_with(&[
        ("areaLighting", "area.area_diffuse *= 0.5;", &["area_diffuse"]),
        ("areaSpecularFresnel", "area.area_fresnel = vec2f(1.0, 0.0);", &["area_fresnel"]),
    ]);
    naga::front::wgsl::parse_str(&text).unwrap_or_else(|error| panic!("{}", error.emit_to_string(&text)));
    let mut rest = &text[text.find("fn add_light(").unwrap()..];
    for next in [
        "if (source.kind == LIGHT_AREA) {",
        "area_form(p, source)",
        "probe__areaLighting(&gbuffer, &pixel, &light, &area);",
        "probe__areaSpecularFresnel(&gbuffer, &pixel, &light, &area);",
        "form = AreaForm(area.area_diffuse, area.area_specular, area.area_fresnel);",
        "area_lobes(p, form, colour)",
        "} else {",
    ] {
        let at = rest.find(next).unwrap_or_else(|| panic!("{next} is not after what comes before it"));
        rest = &rest[at + next.len()..];
    }
}

/// The environment lights by its harmonics along the normal and mirrors its cube along the reflection, both turned, the
/// cube at the level its roughness was filtered for, and both by its intensity; with the flag clear neither is read.
/// Every direction here is by hand: +X is read at (cos, 0, sin).
#[test]
fn the_environment_lights_along_the_turned_normal_and_mirrors_along_the_turned_reflection() {
    const INTENSITY: f32 = 0.5;
    const TURN: [f32; 2] = [0.6, 0.8];
    let (_, bits, front, _) = SURFACES[1];
    let text = text_of(bits);
    let of = |text: &str, row: &LightingRow, sky, roughness| -> ([f32; 3], Vec<u32>) {
        let material = MaterialValues { roughness, ..material() };
        let under = Under { flags: 0, decals: [0; 4], sky, material };
        let (colour, read) = shaded_under(text, front, row, &ShadowsInputs::default(), &under);
        ([0, 1, 2].map(|at| f32::from_bits(colour[at])), read)
    };
    let close = |what: &str, got: [f32; 3], wanted: [f32; 3]| {
        let near = got.iter().zip(wanted).all(|(got, wanted)| (got - wanted).abs() < 2e-5);
        assert!(near, "{what}: {got:?}, not {wanted:?}");
    };
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let unit = |v: [f32; 3]| v.map(|axis| axis / dot(v, v).sqrt());
    let turned = |[x, y, z]: [f32; 3]| [x * TURN[0] - z * TURN[1], y, x * TURN[1] + z * TURN[0]];
    // the varyings' normal, the way from their position to the view's eye, and that mirrored
    let (normal, to_eye) = (unit([0.375, 0.75, -0.5]), unit([0.5, 0.75, -9.5]));
    let mirrored: [f32; 3] = [0, 1, 2].map(|at| 2.0 * dot(normal, to_eye) * normal[at] - to_eye[at]);
    // (what the pixel's normals span widens the slope: three quarters of its longest derivative)
    let spans = SLOPE.map(|of| {
        let along = [0, 1, 2].map(|axis| normal[axis] * of[axis]);
        dot(along, along).sqrt()
    });

    let mut row = LightingRow::NONE;
    row.counts[0] = flag::ENVIRONMENT;
    row.environment.harmonics[0] = [0.5, 0.4, 0.3, 0.0];
    row.environment.harmonics[1] = [0.1, 0.0, 0.0, 0.0]; // y
    row.environment.harmonics[2] = [0.0, 0.2, 0.0, 0.0]; // z
    row.environment.harmonics[3] = [0.0, 0.0, 0.1, 0.0]; // x
    row.environment.turn = [TURN[0], TURN[1], INTENSITY, 256.0];
    row.environment.levels[0] = 8.0;
    let mut clear = row;
    clear.counts[0] = 0;

    for roughness in [0.4375, 1.0] {
        let (bare, read) = of(&text, &clear, texel, roughness);
        assert!(!read.contains(&bind::SKY_CUBE), "with the flag clear the cube is not read");
        let unit_of = |slot, wgsl, reads| {
            let (more, _) = of(&text_with(&[(slot, wgsl, reads)]), &clear, texel, roughness);
            [0, 1, 2].map(|at| more[at] - bare[at])
        };
        let albedo = unit_of("irradiance", "env.env_irradiance += vec3f(1.0);", &["env_irradiance"]);
        let reflectance = unit_of("probeReflection", "env.env_radiance += vec3f(1.0);", &["env_radiance"]);

        let (black, read) = of(&text, &row, |_| [0; 4], roughness);
        assert!(read.contains(&bind::SKY_CUBE));
        let [x, y, z] = turned(normal);
        let light = [0.5 + 0.1 * y, 0.4 + 0.2 * z, 0.3 + 0.1 * x];
        close("irradiance", black, [0, 1, 2].map(|at| bare[at] + albedo[at] * light[at] * INTENSITY));

        let mirrors = |row: &LightingRow, sky| {
            let (lit, _) = of(&text, row, sky, roughness);
            [0, 1, 2].map(|at| (lit[at] - black[at]) / (reflectance[at] * INTENSITY))
        };
        // a cube that answers where it is asked, half way up from black
        let direction = mirrors(&row, |read| {
            let at = |axis: usize| (0.5 + 0.5 * f32::from_bits(read.at[axis])).to_bits();
            [at(0), at(1), at(2), 0]
        });
        let alpha = (roughness * roughness + 0.75 * spans[0].max(spans[1])).min(1.0);
        // a rough surface mirrors most from nearer its normal, the roughest along it
        let share = (1.0 - alpha) * ((1.0 - alpha).sqrt() + alpha);
        let bent = unit([0, 1, 2].map(|at| normal[at] + (mirrored[at] - normal[at]) * share));
        close("direction", direction.map(|v| 2.0 * v - 1.0).map(|v| v / 10.0), turned(bent).map(|v| v / 10.0));
        // ... and one that answers with its level: that of its slope, and never past the last
        let level = |read: &Read| [read.level.expect("a stated level"); 4];
        let [got, ..] = mirrors(&row, level);
        let wanted = 0.8 * (256.0 * alpha).log2();
        assert!((got - wanted).abs() < 1e-3, "{got}, not {wanted}");
        let mut short = row;
        short.environment.levels[0] = 3.0;
        assert!((mirrors(&short, level)[0] - 3.0).abs() < 1e-3);
    }
}

/// Each sun of the row lights the surface: with four of them it has their diffuse light four times.
#[test]
fn every_sun_of_the_row_adds_its_light() {
    let (_, bits, front, above) = SURFACES[1];
    let text = text_of(bits);
    let one = Lights { radiance: [0.25; 3], specular: false, ambient: [0.0; 3], shadow: 0 }.row(above);
    let lit = |suns: usize| {
        let mut row = one;
        row.suns = [one.suns[0]; SUNS];
        row.counts[1] = suns as u32;
        f32::from_bits(shaded(&text, front, &row, &ShadowsInputs::default()).0[0]) - 0.0625
    };
    let each = lit(1);
    assert!(each > 0.01, "{each}");
    for suns in 2..=SUNS {
        assert!((lit(suns) - each * suns as f32).abs() < 1e-6, "{suns} suns");
    }
}

/// The surface and the colour of a line of [`run`].
fn colour_of(line: &str) -> (&str, &str) {
    let (case, colour) = line.split_once(": ").expect("a case and its colour");
    (case.split_once(", ").expect("a surface and a setup").0, colour)
}

#[test]
fn the_fragment_gives_the_colours_it_gave_before_its_lighting_was_split_into_chunks() {
    let now = run();
    // the cases tell the setups apart: a map, its filter and its kernel each change every surface's colour. Two do not:
    // past the cascades and with a slot the block has not, the sun has no shadow.
    let mut told: Vec<(&str, &str)> = now.lines().map(colour_of).collect();
    told.sort_unstable();
    told.dedup();
    assert_eq!((now.lines().count(), told.len()), (SURFACES.len() * 20, SURFACES.len() * 18), "{now}");
    if now != GOLDEN {
        let path = std::env::temp_dir().join(format!("colour_fragment-{}.txt", std::process::id()));
        std::fs::write(&path, &now).unwrap();
        let moved: Vec<_> = now.lines().zip(GOLDEN.lines()).filter(|(now, was)| now != was).take(8).collect();
        panic!("the fragment's colours moved (all of them now in {}): {moved:#?}", path.display());
    }
}
