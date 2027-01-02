//! Task D11a′'s acceptance, the shader's half: `native/render/shaders/tonemap.wgsl` validates, and its maths gives what
//! Babylon's finish pass gives with post otherwise off, for black, mid grey, white, an over-range value and a
//! saturated colour, under each of Babylon's four curves and two exposures. The oracle is written here, in f64, from
//! Babylon's lines (`src/engine/render/babylon/finishShader.ts` and `src/engine/render/colorGrading.ts`, cited at each
//! function), never from the shader.
//!
//! **How the shader is evaluated** (the method of `geometry_outputs.rs`): naga's constant evaluator runs WGSL at parse
//! time. Each maths function of `tonemap.wgsl` is `let` statements and one `return` over its parameters; [`eval`] takes
//! the function's own text, makes each parameter a `const` holding the test's input and each statement a `const`,
//! beside the file's own module-scope constants, and reads the result naga evaluated. What is tested is the shader's
//! text. The fragment's glue (the texel load, the curve's `switch` on the module's constant, the alpha) is checked by
//! naga's validation and read in review; the pass's half is `render-core/tests/tonemap_pass.rs`.

use naga::valid::{Capabilities, ValidationFlags, Validator};

/// The shader as the pass gives it to the device, but for the curve constant the pass writes.
const SOURCE: &str = include_str!("../../../shaders/tonemap.wgsl");
/// The curve's line in the file, which the pass writes with the key's curve.
const CURVE_LINE: &str = "const TONE_CURVE: u32 = 0u;";

// ---------------------------------------------------------------------------------------------------------------------
// The evaluator.

/// The text between the bracket at `open` and its partner (exclusive), and the index after the partner.
fn bracketed(text: &str, open: usize) -> (&str, usize) {
    let bytes = text.as_bytes();
    let (opener, closer) = match bytes[open] {
        b'(' => (b'(', b')'),
        b'{' => (b'{', b'}'),
        _ => panic!("not a bracket"),
    };
    let mut depth = 0;
    for (i, &b) in bytes.iter().enumerate().skip(open) {
        if b == opener {
            depth += 1;
        } else if b == closer {
            depth -= 1;
            if depth == 0 {
                return (&text[open + 1..i], i + 1);
            }
        }
    }
    panic!("unclosed bracket")
}

/// `text` split at `at` outside brackets, trimmed, empty parts dropped. Angle brackets are not counted: the file's
/// comparisons use them, and its types are written without them (`vec3f`).
fn split_top(text: &str, at: u8) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (i, b) in text.bytes().enumerate() {
        match b {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            _ if b == at && depth == 0 => {
                out.push(&text[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&text[start..]);
    out.into_iter()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}

/// The file's module-scope constants (one a line), which the functions read.
fn module_constants() -> String {
    SOURCE
        .lines()
        .filter(|line| line.starts_with("const "))
        .map(|line| format!("{line}\n"))
        .collect()
}

/// A WGSL text that evaluates `function` of the shader for `args` (WGSL constant expressions, one a parameter) into a
/// constant named `result`.
fn constant_module(function: &str, args: &[String]) -> String {
    let head = format!("fn {function}(");
    let start = SOURCE
        .find(&head)
        .unwrap_or_else(|| panic!("no function {function}"));
    let (params, after) = bracketed(SOURCE, start + head.len() - 1);
    let brace = after + SOURCE[after..].find('{').unwrap();
    let returns = SOURCE[after..brace]
        .trim()
        .strip_prefix("->")
        .expect("a return type")
        .trim();
    let (body, _) = bracketed(SOURCE, brace);
    let params = split_top(params, b',');
    assert_eq!(params.len(), args.len(), "{function}'s parameters");
    let mut out = module_constants();
    for (param, arg) in params.iter().zip(args) {
        out.push_str(&format!("const {param} = {arg};\n"));
    }
    // comment lines dropped
    let body: String = body
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with("//"))
        .map(|line| format!("{line}\n"))
        .collect();
    for line in body.lines() {
        assert!(
            line.is_empty() || line.starts_with("let ") || line.starts_with("return "),
            "{function} is not `let` statements and a `return`: {line}"
        );
    }
    for statement in split_top(&body, b';') {
        if let Some(rest) = statement.strip_prefix("let ") {
            out.push_str(&format!("const {rest};\n"));
        } else if let Some(rest) = statement.strip_prefix("return ") {
            out.push_str(&format!("const result: {returns} = {rest};\n"));
        } else {
            panic!("{function}: {statement}");
        }
    }
    out
}

/// The scalars of the constant expression `handle` of `module`, flattened.
fn flatten(module: &naga::Module, handle: naga::Handle<naga::Expression>, out: &mut Vec<f64>) {
    use naga::{Expression, Literal, TypeInner};
    match module.global_expressions[handle] {
        Expression::Literal(Literal::F32(v)) => out.push(v as f64),
        Expression::Literal(other) => panic!("a literal of {other:?}"),
        Expression::Compose { ref components, .. } => {
            for &c in components {
                flatten(module, c, out);
            }
        }
        Expression::Splat { size, value } => {
            for _ in 0..size as usize {
                flatten(module, value, out);
            }
        }
        Expression::ZeroValue(ty) => {
            let n = match module.types[ty].inner {
                TypeInner::Scalar(_) => 1,
                TypeInner::Vector { size, .. } => size as usize,
                ref other => panic!("a zero {other:?}"),
            };
            out.extend(std::iter::repeat_n(0.0, n));
        }
        ref other => panic!("not evaluated: {other:?}"),
    }
}

/// `function` of the shader evaluated for `args`, flattened.
fn eval(function: &str, args: &[String]) -> [f32; 3] {
    let text = constant_module(function, args);
    let module = naga::front::wgsl::parse_str(&text)
        .unwrap_or_else(|e| panic!("{function}:\n{text}\n{}", e.emit_to_string(&text)));
    let (_, result) = module
        .constants
        .iter()
        .find(|(_, c)| c.name.as_deref() == Some("result"))
        .unwrap();
    let mut out = Vec::new();
    flatten(&module, result.init, &mut out);
    assert_eq!(out.len(), 3, "{function}: {out:?}");
    [out[0] as f32, out[1] as f32, out[2] as f32]
}

/// Each f32 written as the exact decimal of its value, so the shader sees the f32 the test holds.
fn f(x: f32) -> String {
    format!("f32({:?})", x as f64)
}
fn v3(v: [f32; 3]) -> String {
    format!("vec3f({}, {}, {})", f(v[0]), f(v[1]), f(v[2]))
}

/// What the shader makes of a scene-colour texel: [`exposed`], the curve's function, [`srgb_encode`], each evaluated
/// by naga and handed on as the f32 the GPU would hold, in the fragment's order (`fs_tonemap`).
fn shader_finish(source: [f32; 3], exposure: f32, curve: Curve) -> [f32; 3] {
    let c = eval("exposed", &[v3(source), f(exposure)]);
    let mapped = eval(curve.function(), &[v3(c)]);
    eval("srgb_encode", &[v3(mapped)])
}

// ---------------------------------------------------------------------------------------------------------------------
// The oracle, in f64, from Babylon's lines.

type V3 = [f64; 3];

/// Column-major `m * v`, as KSL's `KM3(a, …, i)` (columns `a b c`, `d e f`, `g h i`).
fn mul(m: &[f64; 9], v: V3) -> V3 {
    [
        m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
        m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
        m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
    ]
}
fn map(v: V3, f: impl Fn(f64) -> f64) -> V3 {
    [f(v[0]), f(v[1]), f(v[2])]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn clamp01(v: V3) -> V3 {
    map(v, |x| x.clamp(0.0, 1.0))
}

/// `gradeColor` with post otherwise off (`finishShader.ts:154-169`): `c = max(source, 0)`; `colorGrade(c * exposure,
/// grade 0, balance 1)` (`colorGrading.ts:38-46`): `max(gradeWhiteBalance(c0 * exp2(0), 1), 0)` (lines 26-29), then
/// contrast 0 returns its input (line 33), the hue's rotation by 0 and the saturation's `mix(luma, c, 1)` leave it.
fn babylon_exposed(source: V3, exposure: f64) -> V3 {
    let c = map(source, |x| x.max(0.0) * exposure);
    let lms = [
        dot([0.390405, 0.549941, 0.00892632], c),
        dot([0.0708416, 0.963172, 0.00135775], c),
        dot([0.0231082, 0.128021, 0.936245], c),
    ];
    let back = [
        dot([2.85847, -1.62879, -0.024891], lms),
        dot([-0.210182, 1.1582, 0.000324281], lms),
        dot([-0.041812, -0.118169, 1.06867], lms),
    ];
    map(back, |x| x.max(0.0))
}

/// `aces` (`finishShader.ts:102-109`).
fn babylon_aces(c0: V3) -> V3 {
    let input = [
        0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777,
    ];
    let output = [
        1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602,
    ];
    let c = mul(&input, map(c0, |x| x / 0.6));
    let ratio = map(c, |x| {
        (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081)
    });
    clamp01(mul(&output, ratio))
}

/// `agx` and `agxContrast` (`finishShader.ts:111-128`).
fn babylon_agx(c0: V3) -> V3 {
    let to = [
        0.6274, 0.0691, 0.0164, 0.3293, 0.9195, 0.0880, 0.0433, 0.0113, 0.8956,
    ];
    let from = [
        1.6605, -0.1246, -0.0182, -0.5876, 1.1329, -0.1006, -0.0728, -0.0083, 1.1187,
    ];
    let inset = [
        0.856627153315983,
        0.137318972929847,
        0.11189821299995,
        0.0951212405381588,
        0.761241990602591,
        0.0767994186031903,
        0.0482516061458583,
        0.101439036467562,
        0.811302368396859,
    ];
    let outset = [
        1.1271005818144368,
        -0.1413297634984383,
        -0.14132976349843826,
        -0.11060664309660323,
        1.157823702216272,
        -0.11060664309660294,
        -0.016493938717834573,
        -0.016493938717834257,
        1.2519364065950405,
    ];
    let c = mul(&inset, mul(&to, c0));
    let c = map(c, |x| {
        ((x.max(1e-10).log2() + 12.47393) / (4.026069 + 12.47393)).clamp(0.0, 1.0)
    });
    let contrast = map(c, |x| {
        let (x2, x4) = (x * x, x * x * x * x);
        15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x
            - 0.00232
    });
    let c = map(mul(&outset, contrast), |x| x.max(0.0).powf(2.2));
    clamp01(mul(&from, c))
}

/// `neutral` (`finishShader.ts:130-143`), clamped as `displayColor` clamps it (line 187).
fn babylon_neutral(c0: V3) -> V3 {
    let x = c0[0].min(c0[1]).min(c0[2]);
    let offset = if x < 0.08 { x - 6.25 * x * x } else { 0.04 };
    let c = map(c0, |v| v - offset);
    let peak = c[0].max(c[1]).max(c[2]);
    let start = 0.76;
    if peak < start {
        return clamp01(c);
    }
    let d = 1.0 - start;
    let new_peak = 1.0 - d * d / (peak + d - start);
    let c = map(c, |v| v * (new_peak / peak));
    let g = 1.0 - 1.0 / (0.15 * (peak - new_peak) + 1.0);
    clamp01(map(c, |v| v + (new_peak - v) * g))
}

/// `srgb1` (`finishShader.ts:145-147`): the exact piecewise curve.
fn babylon_srgb(c: V3) -> V3 {
    map(c, |x| {
        if x <= 0.0031308 {
            x * 12.92
        } else {
            1.055 * x.max(0.0).powf(1.0 / 2.4) - 0.055
        }
    })
}

/// Babylon's four curves, by `TONE_MAPPING_CODE` (`finishShader.ts:48`).
#[derive(Clone, Copy, Debug)]
enum Curve {
    None,
    Aces,
    Agx,
    Neutral,
}

impl Curve {
    const ALL: [Curve; 4] = [Curve::None, Curve::Aces, Curve::Agx, Curve::Neutral];

    fn function(self) -> &'static str {
        match self {
            Curve::None => "curve_none",
            Curve::Aces => "curve_aces",
            Curve::Agx => "curve_agx",
            Curve::Neutral => "curve_neutral",
        }
    }

    /// `displayColor`'s branch (`finishShader.ts:187`).
    fn babylon(self, c: V3) -> V3 {
        match self {
            Curve::None => clamp01(c),
            Curve::Aces => babylon_aces(c),
            Curve::Agx => babylon_agx(c),
            Curve::Neutral => babylon_neutral(c),
        }
    }
}

/// Babylon's finish of a scene-colour texel with post otherwise off (`finishShader.ts:201-220`).
fn babylon_finish(source: [f32; 3], exposure: f32, curve: Curve) -> V3 {
    let source = map(
        [source[0] as f64, source[1] as f64, source[2] as f64],
        |x| x,
    );
    babylon_srgb(curve.babylon(babylon_exposed(source, exposure as f64)))
}

/// The inputs the acceptance names: black, mid grey, white, an over-range value and a saturated colour; and a dark
/// colour, whose smallest channel is inside Neutral's toe (under 0.08: `finishShader.ts:133`).
const INPUTS: [(&str, [f32; 3]); 6] = [
    ("black", [0.0, 0.0, 0.0]),
    ("mid grey", [0.18, 0.18, 0.18]),
    ("white", [1.0, 1.0, 1.0]),
    ("over range", [6.0, 3.5, 12.0]),
    ("saturated", [1.0, 0.04, 0.0]),
    ("dark", [0.05, 0.06, 0.07]),
];

/// The f32 maths of the GPU against the oracle's f64: far inside one level of the 8-bit finish (1/255 ≈ 0.0039); AgX's
/// `log2` and `pow` in f32 differ from f64 by about 3e-6.
const TOLERANCE: f64 = 2e-5;

fn assert_close(got: [f32; 3], want: V3, what: &str) {
    for (g, w) in got.iter().zip(want) {
        assert!(
            (*g as f64 - w).abs() <= TOLERANCE,
            "{what}: {got:?} against {want:?}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The tests.

#[test]
fn the_shader_parses_and_validates_for_every_curve_the_pass_writes() {
    // the line the pass replaces (`tonemap.rs`, `module_text`), once
    assert_eq!(SOURCE.matches(CURVE_LINE).count(), 1);
    for curve in 0..4u32 {
        let text = SOURCE.replace(CURVE_LINE, &format!("const TONE_CURVE: u32 = {curve}u;"));
        let module = naga::front::wgsl::parse_str(&text)
            .unwrap_or_else(|e| panic!("{}", e.emit_to_string(&text)));
        let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module);
        if let Err(e) = info {
            panic!("curve {curve}: {}", e.emit_to_string(&text));
        }
        for entry in ["vs_fullscreen", "fs_tonemap"] {
            assert!(
                module.entry_points.iter().any(|point| point.name == entry),
                "{entry}"
            );
        }
    }
}

#[test]
fn the_finish_of_each_input_is_babylons_under_every_curve_and_exposure() {
    for curve in Curve::ALL {
        for exposure in [1.0f32, 1.3] {
            for (name, source) in INPUTS {
                let got = shader_finish(source, exposure, curve);
                let want = babylon_finish(source, exposure, curve);
                assert_close(
                    got,
                    want,
                    &format!("{curve:?}, exposure {exposure}, {name}"),
                );
            }
        }
    }
}

#[test]
fn black_stays_black_and_white_in_and_over_range_is_white_without_a_curve() {
    // Worked by hand, beside the oracle: no curve clamps, and the encode takes 1 to 1 and 0 to 0.
    for exposure in [1.0f32, 1.3] {
        assert_eq!(shader_finish([0.0; 3], exposure, Curve::None), [0.0; 3]);
        for curve in Curve::ALL {
            assert_eq!(
                shader_finish([0.0; 3], exposure, curve),
                [0.0; 3],
                "{curve:?}: black"
            );
        }
    }
    assert_close(
        shader_finish([6.0, 3.5, 12.0], 1.0, Curve::None),
        [1.0; 3],
        "over range, no curve",
    );
}

/// The largest finite value of the scene colour's half floats.
const HALF_MAX: f32 = 65504.0;

#[test]
fn a_channel_past_the_scene_colours_range_is_the_brightest_it_holds_under_every_curve() {
    // A pixel brighter than a half float holds is +Inf in `scene_colour`, and the white balance's negative terms made
    // `Inf - Inf` of it: not a number, a black pixel in the middle of the highlight. It is read as the brightest value
    // the target holds. naga's evaluator refuses a literal of +Inf, so the largest f32 stands for it here: both are over
    // the bound the same `min` puts on them, and without the bound the first product already leaves f32's range.
    for curve in Curve::ALL {
        for exposure in [1e-4f32, 1.0, 1.3, 65536.0] {
            for lit in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 1.0, 0.0], [1.0; 3]] {
                let brightest = lit.map(|x: f32| x * HALF_MAX);
                let want = shader_finish(brightest, exposure, curve);
                assert!(
                    want.iter().all(|x| (0.0..=1.0).contains(x)) && want.iter().any(|x| *x > 0.0),
                    "{curve:?}, exposure {exposure}: {brightest:?} gives {want:?}"
                );
                for over in [f32::MAX, 1e10, 65520.0] {
                    let got = shader_finish(lit.map(|x: f32| x * over), exposure, curve);
                    assert_eq!(got, want, "{curve:?}, exposure {exposure}, {lit:?} at {over}");
                }
            }
        }
        // the bound takes nothing from what the target holds: the brightest texel is still Babylon's
        assert_close(
            shader_finish([HALF_MAX, HALF_MAX / 2.0, 0.0], 1e-4, curve),
            babylon_finish([HALF_MAX, HALF_MAX / 2.0, 0.0], 1e-4, curve),
            &format!("{curve:?}: the brightest texel, exposed down"),
        );
    }
}

#[test]
fn mid_grey_encodes_by_the_exact_srgb_curve_not_a_gamma() {
    // 0.18 linear is 0.4613561 by the piecewise curve (`finishShader.ts:146`); a 2.2 gamma would give 0.4587.
    let grey = shader_finish([0.18; 3], 1.0, Curve::None);
    assert_close(grey, [0.461356; 3], "mid grey");
    // the linear toe: below 0.0031308 the curve is 12.92 x
    assert_close(
        eval("srgb_encode", &[v3([0.002, 0.0, 0.003])]),
        [0.02584, 0.0, 0.03876],
        "the toe",
    );
}

#[test]
fn the_exposure_multiplies_the_linear_colour_before_the_curve() {
    // exposure 2 on 0.09 is the finish of 0.18 at exposure 1 (`finishShader.ts:162`), for a curve that bends
    for curve in [Curve::Agx, Curve::Aces, Curve::Neutral] {
        let doubled = shader_finish([0.09; 3], 2.0, curve);
        assert_close(
            doubled,
            babylon_finish([0.18; 3], 1.0, curve),
            &format!("{curve:?}"),
        );
    }
    // a negative texel is black before the exposure (`finishShader.ts:156`)
    assert_eq!(shader_finish([-1.0, -0.5, 0.0], 1.3, Curve::None), [0.0; 3]);
}

/// What the shader's sharpening makes of a pixel `e` with `b` above it, `d` left, `f` right and `h` below.
fn sharpened([b, d, e, f_, h]: [[f32; 3]; 5], strength: f32) -> [f32; 3] {
    eval("sharpened", &[v3(b), v3(d), v3(e), v3(f_), v3(h), f(strength)])
}

#[test]
fn sharpening_steepens_an_edge_and_leaves_a_flat_place_and_a_bright_one_alone() {
    // a flat place, whatever its light, and no strength: the pixel it was
    for lit in [0.0f32, 0.18, 1.0, 40.0] {
        assert_close(sharpened([[lit; 3]; 5], 1.0), [f64::from(lit); 3], "a flat place");
    }
    let edge = [[0.4; 3], [0.2; 3], [0.4; 3], [0.6; 3], [0.4; 3]];
    assert_close(sharpened(edge, 0.0), [0.4; 3], "no strength");

    // the soft side of an edge, by hand: the lobe is the least of 0.2 / (4 * 0.5), 0.5 / 3.2 and the limit 0.1875, which
    // is 0.1, and half the pixel's stray of 0.1 from the mean 0.3 over the range 0.3 is taken from it
    let side = [[0.2; 3], [0.2; 3], [0.2; 3], [0.5; 3], [0.2; 3]];
    let lobe = -0.1f64 * (1.0 - 0.5 * (0.075 / 0.3));
    assert_close(sharpened(side, 1.0), [(1.1 * lobe + 0.2) / (4.0 * lobe + 1.0); 3], "an edge's dark side");
    assert!(sharpened(side, 1.0)[0] < sharpened(side, 0.5)[0] && sharpened(side, 0.5)[0] < 0.2);

    // never under 0 nor over 1: black beside white
    for own in [0.0, 0.05, 0.95, 1.0] {
        let [r, g, b] = sharpened([[0.0; 3], [1.0; 3], [own; 3], [0.5; 3], [0.0, 1.0, 0.5]], 1.0);
        assert!([r, g, b].iter().all(|x| (0.0..=1.0).contains(x)), "{own}: {r} {g} {b}");
    }
    // a pixel beside one brighter than white (a lamp) keeps what it has
    assert_close(sharpened([[0.4; 3], [30.0; 3], [0.4; 3], [0.4; 3], [0.4; 3]], 1.0), [0.4; 3], "beside a lamp");
}
