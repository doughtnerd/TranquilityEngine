//! Who lights a surface by a light of the many lights' table (`shaders/lighting/lights.wgsl` and `screen.wgsl`; task D8c2):
//! the pass or the loop, never both and never neither, for every kind of surface, light and pixel. The lit fragment's own
//! functions run on the CPU, and the pass's texels hold exactly a share of what the loop gives the light: so what the
//! surface gets, over what the loop alone gives it, says who lit it. And what the pass lays into those texels
//! (`many_lights.wgsl`).

mod kernel_eval;

use kernel_eval::{word, Evaluator, Read};
use render_shader::colour::LIBRARY;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Plugin, Request, Shaders, COLOUR};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::lighting::{bind, flag, LightRecord, LightingRow, Sun};
use render_shader::{compose, Define, COLOUR_SOURCE};

const POINT: u8 = 1;
const RECEIVES_SHADOWS: u32 = 1;
/// The layers of `screen_light` the pass's two lobes are in.
const LAYERS: [i32; 2] = [2, 3];
/// How much of the lights reaches the pixel, by the pass's rays.
const SHARE: f32 = 0.25;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Surface {
    Opaque,
    /// With code in its lighting, which the pass does not know.
    Coded,
    Blended,
}

/// What `screen_light` holds at the pixel.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Pixel {
    /// No pass made a layer.
    None,
    /// It is as the pass cleared it.
    Unlit,
    Lit,
}

fn text(surface: Surface) -> String {
    let variant = GeometryVariant::new(GeometryVariant::NORMAL).defines();
    let defines = match surface {
        Surface::Blended => [&variant[..], &[Define::on("BLENDED")]].concat(),
        _ => variant.to_vec(),
    };
    if surface != Surface::Coded {
        return compose("colour", COLOUR_SOURCE, &defines, &LIBRARY[..]).unwrap().into_text();
    }
    let code = [Code::new(Contribution::new("coat", "directSpecular", "    totals.specular = totals.specular * 1.0;\n", &["specular"]))];
    let shaders = Shaders { shaders: &[], features: &[], plugins: &[Plugin { feature: None, code: &code }] };
    let request = Request { template: &COLOUR, defines: &defines, hooks: &Hooks::NONE, key: &ShaderKey::new(0) };
    shaders.compose(&request).unwrap().into_text()
}

fn words(row: &LightingRow) -> Vec<u32> {
    row.bytes().chunks(4).map(|word| u32::from_le_bytes(word.try_into().unwrap())).collect()
}

fn floats(values: &[f32]) -> Vec<u32> {
    values.iter().map(|value| value.to_bits()).collect()
}

/// A smooth grey surface 5 m ahead of the camera that faces it, at pixel (7, 5); `LitPoint`'s words.
fn point(lit: u32) -> Vec<u32> {
    let mut out = floats(&[0.0, 0.0, 5.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0]);
    // albedo, metal, roughness, F0, F90, emitted, occlusion
    out.extend(floats(&[0.5, 0.5, 0.5, 0.0, 0.3, 0.04, 0.04, 0.04, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0]));
    out.extend([1, lit]);
    out.extend(floats(&[7.5, 5.5, 0.5, 1.0]));
    out
}

/// The one lamp's record, a metre and a half from the surface.
fn lamp(marks: u32) -> Vec<u32> {
    LightRecord {
        position: [0.5, 0.5, 4.0],
        range: 10.0,
        colour: [9.0, 6.0, 3.0],
        layers: 1,
        radius: Sun::RADIUS,
        kind: LightRecord::kind(POINT, 0, 1) | marks,
        ..LightRecord::default()
    }
    .words()
    .to_vec()
}

fn row(pixel: Pixel, foggy: bool) -> LightingRow {
    let mut row = LightingRow::NONE;
    row.counts[0] |= flag::CLUSTERED | flag::SPECULAR;
    row.clusters = [1, 1, 1, 0];
    row.cluster_refs = [4, 0, 1, 0];
    row.rect = [0.0, 0.0, 16.0, 12.0];
    if pixel != Pixel::None {
        [row.screen_indirect[0], row.screen_indirect[1]] = LAYERS;
    }
    if foggy {
        row.counts[0] |= flag::FROXELS;
        // 32 slices: 1 plus the scale times the depth past the start doubles once
        row.froxels = [0.0, 0.1, 10.0, 4.0];
    }
    row
}

/// The view: its depth is z.
fn view(module: &Evaluator) -> Vec<u32> {
    let size = module.words_of("view").unwrap();
    let mut words = vec![0; size];
    for at in [0, 5, 10, 15] {
        words[at] = 1f32.to_bits();
    }
    words
}

fn lobes(answer: &[naga::Literal]) -> [f32; 6] {
    core::array::from_fn(|at| f32::from_bits(word(answer[at])))
}

/// What a surface gets of a lamp with `marks`: the loop's light and the pass's together. `texels`: what `screen_light`
/// answers.
fn lit(text: &str, row: &LightingRow, marks: u32, receives: u32, texels: impl Fn(&Read) -> [u32; 4] + 'static) -> [f32; 6] {
    let mut module = Evaluator::new(text);
    module.bind("lighting", words(row));
    module.bind("lights", lamp(marks));
    module.bind("clusters", vec![0, 1, 0]);
    let view = view(&module);
    module.bind("view", view);
    module.texture_sizes(|_, _| [16, 12]);
    module.textures(texels);
    let at = point(receives);
    let [by_loop, by_pass] = ["direct_light", "many_lights"].map(|name| lobes(&module.call(name, &at)));
    core::array::from_fn(|k| by_loop[k] + by_pass[k])
}

#[test]
fn every_light_of_the_table_is_lit_by_the_pass_or_by_the_loop_never_by_both_and_never_by_neither() {
    const PLAIN: u32 = 0;
    const HELD: u32 = LightRecord::SAMPLED;
    const UNMAPPED: u32 = LightRecord::SAMPLED | LightRecord::UNMAPPED;
    for surface in [Surface::Opaque, Surface::Coded, Surface::Blended] {
        let text = text(surface);
        let none = |_: &Read| -> [u32; 4] { panic!("a light no pass lit reads no layer") };
        let alone = lit(&text, &row(Pixel::None, false), PLAIN, RECEIVES_SHADOWS, none);
        assert!(alone.iter().all(|&light| light > 0.0), "{alone:?}");
        for pixel in [Pixel::None, Pixel::Unlit, Pixel::Lit] {
            for foggy in [false, true] {
                for (marks, receives) in [(PLAIN, 1), (HELD, 1), (UNMAPPED, 1), (HELD, 0), (UNMAPPED, 0)] {
                    let texels = move |read: &Read| -> [u32; 4] {
                        assert_eq!((read.group, read.binding), (3, bind::SCREEN_LIGHT));
                        if pixel == Pixel::Unlit {
                            return [0; 4];
                        }
                        let first = if read.layer == Some(LAYERS[0] as u32) { 0 } else { 3 };
                        // (what the pass lit the pixel by: of a light that is not in its table nothing)
                        let share = if marks == PLAIN { 0.0 } else { SHARE };
                        let [r, g, b] = [0, 1, 2].map(|at| (alone[first + at] * share).to_bits());
                        [r, g, b, (1.0 + SHARE).to_bits()]
                    };
                    let got = lit(&text, &row(pixel, foggy), marks, receives, texels);
                    let is_told = pixel == Pixel::Lit && receives == 1;
                    let share = match surface {
                        Surface::Opaque if is_told && marks != PLAIN => SHARE,
                        Surface::Coded if is_told && marks == UNMAPPED => SHARE,
                        Surface::Blended if is_told && marks == UNMAPPED && foggy => SHARE,
                        _ => 1.0,
                    };
                    for (got, alone) in got.iter().zip(alone) {
                        let case = format!("{surface:?} {pixel:?} foggy {foggy} marks {marks} receives {receives}");
                        assert!((got - alone * share).abs() < 1e-5 * alone, "{case}: {got} of {alone}, not {share}");
                    }
                }
            }
        }
    }
}

/// A view that draws no highlights has none of the pass's.
#[test]
fn a_view_without_highlights_takes_the_diffuse_light_alone() {
    let mut row = row(Pixel::Lit, false);
    row.counts[0] &= !flag::SPECULAR;
    let mut module = Evaluator::new(&text(Surface::Opaque));
    module.bind("lighting", words(&row));
    module.textures(|_| [2.0f32; 4].map(f32::to_bits));
    assert_eq!(lobes(&module.call("many_lights", &point(1))), [2.0, 2.0, 2.0, 0.0, 0.0, 0.0]);
}
