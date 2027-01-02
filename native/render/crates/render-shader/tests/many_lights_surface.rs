//! Who lights a surface by a light of the many lights' table (`shaders/lighting/lights.wgsl` and `screen.wgsl`; task D8c2):
//! the pass or the loop, never both and never neither, for every kind of surface, light and pixel. The lit fragment's own
//! functions run on the CPU, and the pass's texels hold exactly a share of what the loop gives the light: so what the
//! surface gets, over what the loop alone gives it, says who lit it. And what the pass lays into those texels
//! (`many_lights.wgsl`).

mod kernel_eval;

use std::f32::consts::{FRAC_1_SQRT_2, FRAC_PI_4};

use kernel_eval::{kernel_text, of_half, word, Evaluator, Read};
use render_shader::colour::LIBRARY;
use render_shader::fill::Contribution;
use render_shader::frame::{Code, Plugin, Request, Shaders, COLOUR};
use render_shader::geometry::GeometryVariant;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::lighting::{area_tables, bind, flag, LightRecord, LightingRow, Sun};
use render_shader::{compose, Define, COLOUR_SOURCE};

const POINT: u8 = 1;
const SPOT: u8 = 2;
const AREA: u8 = 4;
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
    surface([0.0, 0.0, 5.0], [0.0, 0.0, -1.0], [0.0, 0.0, -1.0], lit)
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The surface's F0 and roughness.
const F0: [f32; 3] = [0.3, 0.2, 0.1];
const ROUGHNESS: f32 = 0.3;

fn surface(position: [f32; 3], normal: [f32; 3], eye: [f32; 3], lit: u32) -> Vec<u32> {
    let mut out = floats(&[position, normal, normal, eye].concat());
    out.extend(floats(&[dot(normal, eye), 0.0, 0.0]));
    // albedo, metal, roughness, F0, F90, emitted, occlusion
    out.extend(floats(&[&[0.5, 0.5, 0.5, 0.0, ROUGHNESS], &F0[..], &[1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0]].concat()));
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

const KERNELS: [&str; 2] = [include_str!("../../render-core/src/kernels/lights.rs"), include_str!("../../render-core/src/kernels/lights.wgsl")];

/// A texel of the area lights' tables' texture.
fn tables(x: usize, y: usize) -> [f32; 4] {
    let from = y * area_tables::BYTES_PER_ROW as usize + x * area_tables::BYTES_PER_TEXEL as usize;
    core::array::from_fn(|k| of_half(u16::from_le_bytes([area_tables::DATA[from + k * 2], area_tables::DATA[from + k * 2 + 1]])))
}

/// Bilinear, as the loop samples them.
fn sampled_tables(u: f32, v: f32) -> [f32; 4] {
    let [x, y] = [u, v].map(|at| at * 128.0 - 0.5);
    let [i, j] = [x, y].map(|at| at.floor().max(0.0) as usize);
    let [fx, fy] = [x - i as f32, y - j as f32];
    let corners = [(i, j, (1.0 - fx) * (1.0 - fy)), (i + 1, j, fx * (1.0 - fy)), (i, j + 1, (1.0 - fx) * fy), (i + 1, j + 1, fx * fy)];
    corners.iter().filter(|corner| corner.2 > 1e-6).fold([0.0; 4], |sum, &(x, y, share)| {
        let texel = tables(x, y);
        core::array::from_fn(|k| sum[k] + share * texel[k])
    })
}

/// One light by the pass is the light it is by the loop, in number: linear radiance, not exposed, no surface colour in it.
/// So a surface the pass begins or stops to light keeps its brightness, and the colour pass exposes both alike. The pass's
/// exposure only weighs which lights it picks.
#[test]
fn one_light_is_as_bright_by_the_pass_as_by_the_loop() {
    const FAR: f32 = 100.0;
    const DEPTH: f32 = 5.0;
    // a pixel off the middle of a picture whose rows run down, a wall that is turned to the side
    let [across, down] = [(7.5 / 16.0) * 2.0 - 1.0, 1.0 - (5.5 / 12.0) * 2.0];
    let position = [across * DEPTH, down * DEPTH, DEPTH];
    let normal = [0.6, 0.0, -0.8];
    let length = dot(position, position).sqrt();
    let eye = position.map(|at| -at / length);

    let common = LightRecord {
        position: [0.5, 0.5, 3.0],
        range: 10.0,
        colour: [9.0, 6.0, 3.0],
        layers: 1,
        direction: [0.0, 0.0, 1.0],
        ..LightRecord::default()
    };
    // (a cone's scale and offset: full within 30 degrees, none past 45)
    let (inner, outer) = ((FRAC_PI_4 / 1.5).cos(), FRAC_1_SQRT_2);
    let scale = 1.0 / (inner - outer);
    let lights = [
        LightRecord { kind: LightRecord::kind(POINT, 0, 0), ..common },
        LightRecord { kind: LightRecord::kind(SPOT, 0, 0), direction: [-0.4, 0.0, 0.916_515_1], size: [scale, -outer * scale], ..common },
        LightRecord {
            kind: LightRecord::kind(AREA, 0, 0),
            range: 0.0,
            tangent: [1.0, 0.0, 0.0],
            size: [1.0, 0.5],
            ..common
        },
        // one whose end is near enough to dim it by half where the pixel is
        LightRecord { kind: LightRecord::kind(AREA, 0, 0), range: 2.7, tangent: [1.0, 0.0, 0.0], size: [1.0, 0.5], ..common },
    ];
    let text = text(Surface::Opaque);
    for (type_of, light) in lights.into_iter().enumerate() {
        let mut row = row(Pixel::None, false);
        row.counts[0] |= flag::AREA;
        if light.range == 0.0 {
            // one without end is in no cluster
            row.cluster_refs = [2, 0, 0, 1];
        }
        let mut module = Evaluator::new(&text);
        module.bind("lighting", words(&row));
        module.bind("lights", light.words().to_vec());
        module.bind("clusters", if light.range > 0.0 { vec![0, 1, 0] } else { vec![0; 4] });
        module.bind("area_lobe_held", floats(&[-1.0; 12]));
        let view = view(&module);
        module.bind("view", view);
        module.textures(|read| {
            assert_eq!((read.group, read.binding), (3, bind::LUTS));
            sampled_tables(f32::from_bits(read.at[0]), f32::from_bits(read.at[1])).map(f32::to_bits)
        });
        let by_loop = lobes(&module.call("direct_light", &surface(position, normal, eye, 1)));
        assert!(by_loop.iter().all(|&light| light > 0.0), "light {type_of}: {by_loop:?}");

        let mut kernel = Evaluator::new(&kernel_text(KERNELS[0], KERNELS[1], "SHADE"));
        let identity = |i: usize| f32::from(i % 5 == 0);
        let mut params: Vec<f32> = (0..48).map(|i| identity(i % 16)).collect();
        // size, one over it, near, far, the projection's scales, no jitter, the exposure, the threshold
        params.extend([16.0, 12.0, 1.0 / 16.0, 1.0 / 12.0, 0.1, FAR, 1.0, -1.0, 0.0, 0.0, 0.125, 0.001]);
        let mut params = floats(&params);
        // one sample a pixel
        params.extend([1, 1, 1, 1, 1, 3, 1, 64, 16, 16, 1, 1, 16, 6, 0, 2, 16, 12, 0, 0, 0, 0, 0, 0]);
        kernel.bind("params", params);
        // (`table.rs`' row; its own test holds it to the same words)
        let range = if light.range > 0.0 { light.range } else { 1.0e6 };
        let [half_x, half_y] = [light.tangent.map(|v| v * light.size[0] * 0.5), [0.0, light.size[1] * 0.5, 0.0]];
        let cone = if type_of == 1 { light.size } else { [0.0, 1.0] };
        let mut table = floats(&[light.position[0], light.position[1], light.position[2], range, 9.0, 6.0, 3.0]);
        table.push(type_of.min(2) as u32);
        table.extend(floats(&[&light.direction[..], &[0.0], &half_x, &[cone[0]], &half_y, &[cone[1]]].concat()));
        table.extend([u32::MAX, u32::MAX, 0, u32::MAX]);
        kernel.bind("lights", table);
        let pixel = 5 * 16 + 7;
        let mut samples = vec![u32::MAX; 16 * 12 * 2];
        [samples[pixel * 2], samples[pixel * 2 + 1]] = [0, 1f32.to_bits()];
        kernel.bind("samples", samples);
        kernel.bind("raw", vec![0; 16 * 12 * 4]);
        let mut ltc: Vec<u32> = [0, 64].iter().flat_map(|side| (0..64 * 64).flat_map(move |i| floats(&tables(side + i % 64, i / 64)))).collect();
        ltc.extend(floats(&[1.0, 0.0, 0.0, 0.0]));
        kernel.bind("ltc", ltc);
        kernel.textures(move |read| {
            match read.binding {
                4 => [DEPTH, 0.0, 0.0, 0.0],
                5 => [normal[0], normal[1], normal[2], 0.0],
                6 => [F0[0], F0[1], F0[2], 1.0 - ROUGHNESS],
                other => panic!("binding {other}"),
            }
            .map(f32::to_bits)
        });
        // (the pixel's own number of the kernel's one row of groups)
        kernel.call("main", &[pixel as u32, 0, 0, 24, 1, 1]);
        let raw: Vec<u32> = kernel.held("raw")[pixel * 4..][..4].iter().map(|&value| word(value)).collect();
        let by_pass: Vec<f32> = raw.iter().flat_map(|&pair| [of_half(pair as u16), of_half((pair >> 16) as u16)]).collect();
        for (pass, one) in by_pass.iter().zip(by_loop) {
            // (half floats, and an atan2 that is a fit in the pass's shapes)
            assert!((pass - one).abs() < 0.004 * one, "light {type_of}: {by_pass:?} by the pass, {by_loop:?} by the loop");
        }
        // the last word (`lightingRecords.ts`): how far off the lamp is, and whole, as nothing is in its way
        let to: [f32; 3] = core::array::from_fn(|k| light.position[k] - position[k]);
        let distance = dot(to, to).sqrt();
        assert!((by_pass[6] - distance).abs() < 0.001 * distance, "{} metres for {distance}", by_pass[6]);
        assert_eq!(raw[3] >> 16 & 0xff, 255);
    }
}

/// What the pass lays for the surfaces of a view: its textures begin at the view's corner, and the layers' alpha says of
/// a pixel and of a froxel whether the pass lit it at all.
#[test]
fn a_views_light_is_laid_where_the_view_is_and_nothing_on_the_sky() {
    let mut module = Evaluator::new(include_str!("../../../shaders/lighting/many_lights.wgsl"));
    // a view at (8, 4), its volume 3 by 2 texels, as it is laid, the sky from 100 m
    let mut view = [8, 4, 16, 12, 3, 2].map(|v: i32| v as u32).to_vec();
    view.extend(floats(&[100.0, 0.0]));
    view.extend([3, 2, 3, 2]);
    module.bind("view", view);
    module.textures(|read| {
        let at = [read.at[0], read.at[1]].map(|v| v as f32);
        match read.binding {
            // the sky is behind the third column, and nothing at all behind the fourth
            4 => [match read.at[0] { 10 => 100.0, 11 => 0.0, _ => 5.0 }, 0.0, 0.0, 0.0],
            binding => [at[0], at[1], binding as f32, 0.5],
        }
        .map(f32::to_bits)
    });
    let mut laid = |x: f32, y: f32| -> Vec<f32> {
        module.call("fragment_layers", &floats(&[x, y, 0.5, 1.0])).into_iter().map(|v| f32::from_bits(word(v))).collect()
    };
    assert_eq!(laid(9.5, 5.5), [1.0, 1.0, 1.0, 1.5, 1.0, 1.0, 2.0, 1.5]);
    // past the volume; on the sky, where the froxels in front of it are lit all the same; where nothing was drawn
    assert_eq!(laid(13.5, 5.5), [5.0, 1.0, 1.0, 1.5, 5.0, 1.0, 2.0, 0.0]);
    assert_eq!(laid(10.5, 5.5), [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.5]);
    assert_eq!(laid(11.5, 5.5), [0.0; 8]);
}

/// A volume whose froxels are finer than those a blended surface reads is laid as the means of the four that stand in one,
/// slice by slice; in a slice with an odd side the last ones stand there alone.
#[test]
fn a_finer_volume_is_laid_as_the_means_of_four() {
    // slices of 5 by 4 froxels, two in a row and two rows of them; laid, 3 by 2
    const WHOLE: [usize; 2] = [5, 4];
    const LAID: [usize; 2] = [3, 2];
    const ROWS: usize = 2;
    let share = |slice: usize, x: usize, y: usize| (slice * 20 + y * 5 + x) as f32 / 128.0;
    let mut module = Evaluator::new(include_str!("../../../shaders/lighting/many_lights.wgsl"));
    let mut view: Vec<u32> = vec![0, 0, 16, 12, (LAID[0] * 2) as u32, (LAID[1] * ROWS) as u32];
    view.extend(floats(&[100.0, 0.0]));
    view.extend([WHOLE, LAID].concat().iter().map(|&side| side as u32));
    module.bind("view", view);
    module.textures(move |read| {
        let at = [read.at[0], read.at[1]].map(|v| v as usize);
        match read.binding {
            3 => {
                assert!(at[0] < WHOLE[0] * 2 && at[1] < WHOLE[1] * ROWS, "{at:?} is in the volume");
                let slice = at[1] / WHOLE[1] * 2 + at[0] / WHOLE[0];
                [0.0, 0.0, 0.0, share(slice, at[0] % WHOLE[0], at[1] % WHOLE[1])]
            }
            _ => [0.0; 4],
        }
        .map(f32::to_bits)
    });
    for (slice, x, y) in (0..4).flat_map(|slice| (0..2).flat_map(move |y| (0..3).map(move |x| (slice, x, y)))) {
        let at = [slice % 2 * LAID[0] + x, slice / 2 * LAID[1] + y].map(|v| v as f32 + 0.5);
        let laid = module.call("fragment_layers", &floats(&[at[0], at[1], 0.5, 1.0]));
        let beside = [0, 1].map(|one| (x * 2 + one).min(WHOLE[0] - 1));
        let mean = beside.iter().flat_map(|&x| [0, 1].map(|one| share(slice, x, y * 2 + one))).sum::<f32>() / 4.0;
        assert_eq!(f32::from_bits(word(laid[7])), 1.0 + mean, "slice {slice}, froxel {x}, {y}");
    }
}
