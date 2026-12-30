//! F5's shader half, the lighting: Babylon's metallic-roughness BRDF as `colour.wgsl` draws it, for three chosen
//! inputs, against a CPU oracle computed by hand from Babylon's formulas (the numbers and their steps are in each
//! case's comments; Babylon 9.32.0's WGSL shader text, cited as `colour.wgsl`'s header cites it).
//!
//! Three things are compared for each case:
//! - the hand oracle's numbers (literals below);
//! - the same terms written in Rust from Babylon's formulas ([`twin`], f64, written from the Babylon lines, not from
//!   the shader);
//! - the shader's own expressions: each pure function of `colour.wgsl` (and the template's surface functions it
//!   builds on) evaluated by naga's constant evaluator, as `geometry_outputs.rs` evaluates the template ([`eval`]),
//!   then wired together here as `colour`'s body wires them ([`shader_lit`]).
//!
//! What this cannot do: run the WGSL. The texture read (the BRDF table, given here as its `y` value), the screen
//! derivatives (given as the normal's `dpdx` and `dpdy`) and `colour`'s own wiring (checked by text in
//! `colour_variants.rs`) are not evaluated; the WGSL is first run on a GPU by F5's pass (wave 4) and F6's harness.

use render_shader::colour::compose;
use render_shader::geometry::GeometryVariant;

// ---------------------------------------------------------------------------------------------------------------------
// The evaluator (as `geometry_outputs.rs`'s).

/// The colour module with every variant bit on, the template included: the text the functions are taken from.
fn module_text() -> String {
    compose(GeometryVariant::new(GeometryVariant::ALL_BITS))
    .unwrap()
    .into_text()
}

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

/// `text` split at `at` outside brackets. Angle brackets are not counted: the functions compare with `>` and name
/// their types without generics (`vec3f`).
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

/// A WGSL text that evaluates `function` for `args` into a constant named `result`. Comment lines in the body are
/// dropped; every other line must be a `let` or the `return`.
fn constant_module(text: &str, function: &str, args: &[String]) -> String {
    let head = format!("fn {function}(");
    let start = text
        .find(&head)
        .unwrap_or_else(|| panic!("no function {function}"));
    let (params, after) = bracketed(text, start + head.len() - 1);
    let brace = after + text[after..].find('{').unwrap();
    let returns = text[after..brace]
        .trim()
        .strip_prefix("->")
        .expect("a return type")
        .trim();
    let (body, _) = bracketed(text, brace);
    let params = split_top(params, b',');
    assert_eq!(params.len(), args.len(), "{function}'s parameters");
    let mut out = String::new();
    for (param, arg) in params.iter().zip(args) {
        out.push_str(&format!("const {param} = {arg};\n"));
    }
    let body: String = body
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for line in body.lines() {
        let line = line.trim();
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

/// `function` of the colour module evaluated for `args`, flattened.
fn eval(text: &str, function: &str, args: &[String]) -> Vec<f64> {
    let module_text = constant_module(text, function, args);
    let module = naga::front::wgsl::parse_str(&module_text).unwrap_or_else(|e| {
        panic!(
            "{function}:\n{module_text}\n{}",
            e.emit_to_string(&module_text)
        )
    });
    let (_, result) = module
        .constants
        .iter()
        .find(|(_, c)| c.name.as_deref() == Some("result"))
        .unwrap();
    let mut out = Vec::new();
    flatten(&module, result.init, &mut out);
    out
}

// Inputs as WGSL: each the exact decimal of the f32 the test holds.
fn f(x: f64) -> String {
    format!("f32({:?})", x as f32 as f64)
}
fn v3(v: V3) -> String {
    format!("vec3f({}, {}, {})", f(v[0]), f(v[1]), f(v[2]))
}
fn v4(v: [f64; 4]) -> String {
    format!("vec4f({}, {}, {}, {})", f(v[0]), f(v[1]), f(v[2]), f(v[3]))
}

fn assert_close(got: &[f64], want: &[f64], tolerance: f64, what: &str) {
    assert_eq!(got.len(), want.len(), "{what}: {got:?} against {want:?}");
    for (g, w) in got.iter().zip(want) {
        assert!(
            (g - w).abs() <= tolerance * w.abs().max(1.0),
            "{what}: {got:?} against {want:?}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The cases.

type V3 = [f64; 3];

/// One pixel's inputs: the surface as the material gives it, the geometry, the lights as `Lighting` holds them, and
/// what the shader reads but cannot be evaluated here (the normal's screen derivatives, the BRDF table's `y`).
#[derive(Clone, Copy)]
struct Case {
    // The surface (`Material`: base colour, metal, roughness, the dielectric F0, the emissive colour).
    base: V3,
    metal: f64,
    roughness: f64,
    dielectric_f0: f64,
    emissive: V3,
    // The pixel: its world shading normal, position, the camera's position, the normal's dpdx and dpdy.
    normal: V3,
    position: V3,
    eye: V3,
    normal_dx: V3,
    normal_dy: V3,
    // `Lighting`.
    sun_direction: V3,
    sun_radius: f64,
    sun_radiance: V3,
    specular_on: f64,
    ambient_direction: V3,
    ambient_radiance: V3,
    // The BRDF table's `y` at (NdotV, roughness).
    brdf_bias: f64,
}

/// Case 1: a white-ish dielectric (base 0.8, metal 0, roughness 0.5) lit by a sun straight overhead (radiance 3) and
/// an ambient light of 0.2, seen from straight overhead; a flat surface (no anti-aliasing widening).
///
/// By hand:
/// - surface (pbrBlockReflectivity 93, 112; legacy, F0 factor 1): albedo `0.8 × (1 − 0.04) × 1 = 0.768`; F0 `0.04`;
///   F90 1; roughness `1 − saturate(1 − 0.5) = 0.5`.
/// - V = (0, 1, 0); NdotV = `|1| + 1e-7`. AA: slopes 0, `pow(0, 0.333) = 0`.
/// - sun: L = `normalize(−(0, −1, 0)) = (0, 1, 0)`, distance 1; NdotL = 1; roughness `saturate(0.00001 / 1 + 0.5) =
///   0.50001`.
///   - diffuse (EON at σ = 0): `f_ss = ρ/π`, `AF = 1`, `E_FON = 1` so `f_ms = ρ²/π × 1e-7 × 1e-7 / 1e-7`; over ρ:
///     `1/π + 0.768e-7/π`; × NdotL 1 × 3 = **0.95492973**.
///   - specular: H = (0, 1, 0), VdotH 1, F = F0 = 0.04; NdotH 1; αG = `0.50001² + 0.0005 = 0.25051`; `a2 = 0.062755`;
///     D = `a2 / (π × (a2)²) = 1 / (π a2) = 5.0722423`; Vis = `0.5 / (1 × √(1(1 − a2) + a2) + 1 × √(…)) ≈ 0.25`
///     (0.24999998 with NdotV's epsilon); `0.04 × 5.0722423 × 0.24999998 × 1 × 3` = **0.15216725**.
/// - ambient: NdotL `saturateEps(1 × 0.5 + 0.5) = 1`; diffuse `mix(0.2, 0.2, 1) = 0.2`; specular as the sun's at
///   roughness 0.5 (αG 0.2505, D 5.0726473) with colour 0.2: **0.010145294**.
/// - energy: `1 + 0.04 × (1/0.9 − 1) = 1.0044444`.
/// - final: diffuse `(0.95492973 + 0.2) × 0.768 = 0.88698603`; specular `(0.15216725 + 0.010145294) × 1.0044444 =
///   0.16303394`; emissive 0: **1.0500200** in each channel.
const CASE_1: Case = Case {
    base: [0.8, 0.8, 0.8],
    metal: 0.0,
    roughness: 0.5,
    dielectric_f0: 0.04,
    emissive: [0.0, 0.0, 0.0],
    normal: [0.0, 1.0, 0.0],
    position: [0.0, 0.0, 0.0],
    eye: [0.0, 5.0, 0.0],
    normal_dx: [0.0, 0.0, 0.0],
    normal_dy: [0.0, 0.0, 0.0],
    sun_direction: [0.0, -1.0, 0.0],
    sun_radius: 0.00001,
    sun_radiance: [3.0, 3.0, 3.0],
    specular_on: 1.0,
    ambient_direction: [0.0, 1.0, 0.0],
    ambient_radiance: [0.2, 0.2, 0.2],
    brdf_bias: 0.9,
};
const CASE_1_SUN_DIFFUSE: V3 = [0.9549297318899698; 3];
const CASE_1_SUN_SPECULAR: V3 = [0.1521672547879964; 3];
const CASE_1_AMBIENT_SPECULAR: V3 = [0.010145293615611289; 3];
const CASE_1_FINAL: V3 = [1.0500199715990206; 3];

/// Case 2: a smooth gold-ish metal (base (0.9, 0.6, 0.2), metal 1, roughness 0.2) on a sloped face (N = (0, 0.6,
/// 0.8)), seen along +Z, under a sun whose direction is not of length 1 (`(0, −2, 0)`: its length divides the radius),
/// with a normal that bends across the pixel (the anti-aliasing roughness wins) and an emissive colour.
///
/// By hand:
/// - surface: albedo `base × (1 − 0.04) × (1 − 1) = 0`; F0 `0.04 × 0 + base × 1 = (0.9, 0.6, 0.2)`; roughness 0.2.
/// - V = (0, 0, 1); NdotV `0.8 + 1e-7`. AA: `max(0.1², 0.2²) = 0.04`, `pow(0.04, 0.333) = 0.34236233`.
/// - sun: L = (0, 1, 0), distance 2; NdotL `0.6`; roughness `0.00001/2 + 0.2 = 0.200005`, widened to 0.34236233.
///   - diffuse: albedo 0 clamps to 0.1 for the EON and divides out again: `(1/π) × 0.6 × (2, 1.8, 1.5)` =
///     **(0.38197187, 0.34377468, 0.28647890)** (multiplied by the albedo 0 later).
///   - specular: H = `normalize((0, 1, 1))`, VdotH `0.70710678`, `(1 − VdotH)⁵ = 0.0021555`, F = `F0 + (1 − F0) ×
///     0.0021555 = (0.90021555, 0.60086220, 0.20172439)`; NdotH `0.98994949`; αG `0.34236233² + 0.0005 = 0.11771197`;
///     D `3.9116162`; Vis `0.51666608`; `F × D × Vis × 0.6 × (2, 1.8, 1.5)` = **(2.1832021, 1.3114895, 0.36691639)**.
/// - ambient: NdotL `0.6 × 0.5 + 0.5 = 0.8`; diffuse (0.3, 0.4, 0.5); specular at the same H (the ambient light is
///   up too), Vis `0.38911152` at NdotL 0.8: **(0.32884260, 0.29265448, 0.12281424)**.
/// - energy: `1 + F0 × (1/0.6 − 1) = (1.6, 1.4, 1.1333333)`.
/// - final: diffuse 0; specular `(2.5120447, 1.6041440, 0.48973063) × energy = (4.0192715, 2.2458016, 0.55502805)`;
///   plus emissive (0.1, 0.05, 0): **(4.1192715, 2.2958016, 0.55502805)**.
const CASE_2: Case = Case {
    base: [0.9, 0.6, 0.2],
    metal: 1.0,
    roughness: 0.2,
    dielectric_f0: 0.04,
    emissive: [0.1, 0.05, 0.0],
    normal: [0.0, 0.6, 0.8],
    position: [0.0, 0.0, 0.0],
    eye: [0.0, 0.0, 10.0],
    normal_dx: [0.1, 0.0, 0.0],
    normal_dy: [0.0, 0.2, 0.0],
    sun_direction: [0.0, -2.0, 0.0],
    sun_radius: 0.00001,
    sun_radiance: [2.0, 1.8, 1.5],
    specular_on: 1.0,
    ambient_direction: [0.0, 1.0, 0.0],
    ambient_radiance: [0.3, 0.4, 0.5],
    brdf_bias: 0.6,
};
const CASE_2_SUN_DIFFUSE: V3 = [0.38197186724026744, 0.3437746805162407, 0.2864789004302006];
const CASE_2_SUN_SPECULAR: V3 = [2.1832020822900304, 1.3114894992634305, 0.3669163884999732];
const CASE_2_AMBIENT_SPECULAR: V3 = [0.3288425953221219, 0.29265447887316715, 0.12281424044202223];
const CASE_2_FINAL: V3 = [4.119271484179444, 2.2958015693912365, 0.5550280461342615];

/// Case 3: a rough, part-metal dielectric with skin's F0 factor (base (0.2, 0.5, 0.3), metal 0.25, roughness 0.9,
/// dielectric F0 `0.04 × 0.7 = 0.028`) on a face turned away from the ambient light's direction, with no sun (black,
/// so no light has a specular term: SPECULARTERM off).
///
/// By hand:
/// - surface: albedo `base × (1 − 0.028) × 0.75 = (0.1458, 0.3645, 0.2187)`; F0 `0.028 × 0.75 + base × 0.25 =
///   (0.071, 0.146, 0.096)`; roughness 0.9.
/// - V = `normalize((3, 0, 4)) = (0.6, 0, 0.8)`; NdotV `0.48 + 1e-7`.
/// - sun: black, so both its terms are 0 whatever its direction.
/// - ambient: NdotL `saturateEps((0.8, −0.6, 0)·(0, 1, 0) × 0.5 + 0.5) = 0.2`; diffuse 0.5 (constant); specular
///   (0.0013517, 0.0027374, 0.0018136) but SPECULARTERM is off, so 0.
/// - final: `0.5 × albedo` = **(0.0729, 0.18225, 0.10935)**.
const CASE_3: Case = Case {
    base: [0.2, 0.5, 0.3],
    metal: 0.25,
    roughness: 0.9,
    dielectric_f0: 0.028,
    emissive: [0.0, 0.0, 0.0],
    normal: [0.8, -0.6, 0.0],
    position: [0.0, 0.0, 0.0],
    eye: [3.0, 0.0, 4.0],
    normal_dx: [0.0, 0.0, 0.0],
    normal_dy: [0.0, 0.0, 0.0],
    sun_direction: [0.3, -1.0, 0.2],
    sun_radius: 0.00001,
    sun_radiance: [0.0, 0.0, 0.0],
    specular_on: 0.0,
    ambient_direction: [0.0, 1.0, 0.0],
    ambient_radiance: [0.5, 0.5, 0.5],
    brdf_bias: 0.7,
};
const CASE_3_AMBIENT_SPECULAR: V3 = [
    0.0013516912499502874,
    0.0027373751926322246,
    0.0018135858975109331,
];
const CASE_3_FINAL: V3 = [0.0729, 0.18225, 0.10934999999999999];

// ---------------------------------------------------------------------------------------------------------------------
// The twin: Babylon's terms in Rust, f64, from the Babylon lines (cited), not from `colour.wgsl`.

mod twin {
    use super::{Case, V3};

    const PI: f64 = std::f64::consts::PI;
    /// helperFunctions 2.
    const EPSILON: f64 = 0.0000001;

    pub fn add(a: V3, b: V3) -> V3 {
        [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
    }
    pub fn scale(a: V3, s: f64) -> V3 {
        [a[0] * s, a[1] * s, a[2] * s]
    }
    pub fn dot(a: V3, b: V3) -> f64 {
        a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    }
    pub fn normalize(a: V3) -> V3 {
        scale(a, 1.0 / dot(a, a).sqrt())
    }
    fn saturate_eps(x: f64) -> f64 {
        x.clamp(EPSILON, 1.0)
    }
    /// helperFunctions 65.
    fn pow5(x: f64) -> f64 {
        let sq = x * x;
        sq * sq * x
    }

    /// The surface's terms the lighting reads (pbrBlockReflectivity 88-112 and 156, legacy).
    pub struct Surface {
        pub albedo: V3,
        pub f0: V3,
        pub f90: V3,
        pub roughness: f64,
    }

    pub fn surface(c: &Case) -> Surface {
        let micro = (1.0 - c.roughness).clamp(0.0, 1.0);
        Surface {
            albedo: c
                .base
                .map(|b| b * (1.0 - c.dielectric_f0) * (1.0 - c.metal)),
            f0: c
                .base
                .map(|b| c.dielectric_f0 * (1.0 - c.metal) + b * c.metal),
            f90: [1.0; 3],
            roughness: 1.0 - micro,
        }
    }

    /// pbrDirectLightingFunctions 65-75 with pbrBRDFFunctions 61-62, 98-99, 112 and pbrHelperFunctions 6-7.
    #[allow(clippy::too_many_arguments)]
    pub fn specular(
        n: V3,
        v: V3,
        l: V3,
        n_dot_l: f64,
        n_dot_v: f64,
        roughness: f64,
        aa: f64,
        f0: V3,
        f90: V3,
        colour: V3,
    ) -> V3 {
        let h = normalize(add(v, l));
        let v_dot_h = dot(v, h).clamp(0.0, 1.0);
        let n_dot_h = saturate_eps(dot(n, h));
        let r = roughness.max(aa);
        let alpha_g = r * r + 0.0005;
        let a2 = alpha_g * alpha_g;
        let d = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
        let distribution = a2 / (PI * d * d);
        let visibility = 0.5
            / (n_dot_l * (n_dot_v * (n_dot_v - a2 * n_dot_v) + a2).sqrt()
                + n_dot_v * (n_dot_l * (n_dot_l - a2 * n_dot_l) + a2).sqrt());
        let mut out = [0.0; 3];
        for i in 0..3 {
            let fresnel = f0[i] + (f90[i] - f0[i]) * pow5(1.0 - v_dot_h);
            out[i] = fresnel * distribution * visibility * n_dot_l * colour[i];
        }
        out
    }

    /// pbrBRDFFunctions 147-150 (`E_FON_approx`).
    fn e_fon(mu: f64, sigma: f64) -> f64 {
        let constant1 = 0.5 - 2.0 / (3.0 * PI);
        let mucomp = 1.0 - mu;
        let mucomp2 = mucomp * mucomp;
        // `Gcoeffs * vec2(mucomp, mucomp2)`, Gcoeffs's columns (0.0571085289, −0.332181442) and (0.491881867,
        // 0.0714429953), dotted with (1, mucomp2).
        let g = (0.0571085289 * mucomp + 0.491881867 * mucomp2)
            + (-0.332181442 * mucomp + 0.0714429953 * mucomp2) * mucomp2;
        (1.0 + sigma * g) / (1.0 + constant1 * sigma)
    }

    /// pbrDirectLightingFunctions 29-37 (EON) with pbrBRDFFunctions 151-164.
    pub fn diffuse(
        albedo: V3,
        sigma: f64,
        n_dot_l: f64,
        n_dot_v: f64,
        l_dot_v: f64,
        colour: V3,
    ) -> V3 {
        let constant1 = 0.5 - 2.0 / (3.0 * PI);
        let constant2 = 2.0 / 3.0 - 28.0 / (15.0 * PI);
        let s = l_dot_v - n_dot_l * n_dot_v;
        let s_over_t = if s > 0.0 { s / n_dot_l.max(n_dot_v) } else { s };
        let af = 1.0 / (1.0 + constant1 * sigma);
        let ef_o = e_fon(n_dot_v, sigma);
        let ef_i = e_fon(n_dot_l, sigma);
        let avg_ef = af * (1.0 + constant2 * sigma);
        let mut out = [0.0; 3];
        for i in 0..3 {
            let rho = albedo[i].clamp(0.1, 1.0);
            let f_ss = (rho / PI) * af * (1.0 + sigma * s_over_t);
            let rho_ms = rho * rho * avg_ef / (1.0 - rho * (1.0 - avg_ef));
            let f_ms = (rho_ms / PI) * (1.0 - ef_o).max(1e-7) * (1.0 - ef_i).max(1e-7)
                / (1.0 - avg_ef).max(1e-7);
            out[i] = (f_ss + f_ms) / rho * n_dot_l * colour[i];
        }
        out
    }

    /// The lit colour and the terms on the way (lightFragment, pbrBlockFinal*: `colour.wgsl`'s header).
    pub struct Lit {
        pub sun_diffuse: V3,
        pub sun_specular: V3,
        pub ambient_specular: V3,
        pub colour: V3,
    }

    pub fn lit(c: &Case) -> Lit {
        let s = surface(c);
        let n = c.normal;
        // pbrBlockNormalGeometric 1; pbrBlockGeometryInfo 1.
        let v = normalize([
            c.eye[0] - c.position[0],
            c.eye[1] - c.position[1],
            c.eye[2] - c.position[2],
        ]);
        let n_dot_v = dot(n, v).abs() + EPSILON;
        // pbrHelperFunctions 9-11.
        let slope = dot(c.normal_dx, c.normal_dx).max(dot(c.normal_dy, c.normal_dy));
        let aa = slope.clamp(0.0, 1.0).powf(0.333);
        // The sun: pbrDirectLightingSetupFunctions 28; pbrDirectLightingFunctions 18-24.
        let minus = scale(c.sun_direction, -1.0);
        let l = normalize(minus);
        let distance = dot(minus, minus).sqrt();
        let sun_n_dot_l = saturate_eps(dot(n, l));
        let sun_roughness = (c.sun_radius / distance + s.roughness).clamp(0.0, 1.0);
        let sun_diffuse = diffuse(
            s.albedo,
            0.0,
            sun_n_dot_l,
            n_dot_v,
            dot(l, v),
            c.sun_radiance,
        );
        let sun_specular = specular(
            n,
            v,
            l,
            sun_n_dot_l,
            n_dot_v,
            sun_roughness,
            aa,
            s.f0,
            s.f90,
            c.sun_radiance,
        );
        // The ambient light: pbrDirectLightingSetupFunctions 29-33; pbrDirectLightingFunctions 25; lightFragment 96.
        let a = normalize(c.ambient_direction);
        let ambient_n_dot_l = saturate_eps(dot(n, c.ambient_direction) * 0.5 + 0.5);
        let ambient_diffuse = c.ambient_radiance; // mix(ground, sky, t) with ground = sky
        let ambient_specular = specular(
            n,
            v,
            a,
            ambient_n_dot_l,
            n_dot_v,
            s.roughness,
            aa,
            s.f0,
            s.f90,
            c.ambient_radiance,
        );
        // lightFragment 370, 376; pbrBlockFinalLitComponents 4, 51, 53; pbrBlockFinalUnlitComponents 1, 8;
        // pbrBlockFinalColorComposition 1-30, 40, 42.
        let mut colour = [0.0; 3];
        for i in 0..3 {
            let diffuse_base = sun_diffuse[i] + ambient_diffuse[i];
            let specular_base = (sun_specular[i] + ambient_specular[i]) * c.specular_on;
            let energy = 1.0 + s.f0[i] * (1.0 / c.brdf_bias - 1.0);
            let final_diffuse = (diffuse_base * s.albedo[i]).max(0.0);
            let final_specular = specular_base.max(0.0) * energy;
            colour[i] = (final_specular + final_diffuse + c.emissive[i]).max(0.0);
        }
        Lit {
            sun_diffuse,
            sun_specular,
            ambient_specular,
            colour,
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The shader's expressions, wired as `colour` wires them.

fn first3(v: &[f64]) -> V3 {
    [v[0], v[1], v[2]]
}

/// The f32 arithmetic `colour` does between its calls (a dot, a normalize, the sums), in f32.
fn f32_dot(a: V3, b: V3) -> f64 {
    let a = a.map(|x| x as f32);
    let b = b.map(|x| x as f32);
    (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) as f64
}

struct ShaderLit {
    sun_diffuse: V3,
    sun_specular: V3,
    ambient_specular: V3,
    colour: V3,
}

fn shader_lit(text: &str, c: &Case) -> ShaderLit {
    // The surface, by the template's own functions (`evaluate_surface`'s calls, without textures: texels 1).
    let base = v4([c.base[0], c.base[1], c.base[2], 1.0]);
    let base_colour = first3(&eval(text, "surface_base_colour", &[base, v4([1.0; 4])]));
    let metal_roughness = eval(
        text,
        "surface_metal_roughness",
        &[f(c.metal), f(c.roughness), v4([1.0; 4])],
    );
    let micro = eval(text, "surface_micro_surface", &[f(metal_roughness[1])])[0];
    let roughness = (1.0f32 - micro as f32) as f64;
    let metal = metal_roughness[0];
    let albedo = first3(&eval(
        text,
        "surface_albedo",
        &[v3(base_colour), f(metal), f(c.dielectric_f0)],
    ));
    let f0 = first3(&eval(
        text,
        "surface_f0",
        &[v3(base_colour), f(metal), f(c.dielectric_f0)],
    ));
    let f90 = [1.0; 3];
    let emissive = c.emissive; // `material.emissive.rgb * emissive_texel.rgb`, texel 1

    let n = c.normal;
    let v = first3(&eval(text, "view_direction", &[v3(c.eye), v3(c.position)]));
    let n_dot_v = eval(text, "normal_dot_view", &[v3(n), v3(v)])[0];
    let aa = eval(text, "specular_aa", &[v3(c.normal_dx), v3(c.normal_dy)]);

    let sun = eval(text, "directional_light", &[v3(c.sun_direction)]);
    let l = first3(&sun);
    let sun_n_dot_l = eval(text, "directional_n_dot_l", &[v3(n), v3(l)])[0];
    let sun_roughness = eval(
        text,
        "light_roughness",
        &[f(roughness), f(c.sun_radius), f(sun[3])],
    )[0];
    let sun_diffuse = first3(&eval(
        text,
        "diffuse_lighting",
        &[
            v3(albedo),
            f(0.0),
            f(sun_n_dot_l),
            f(n_dot_v),
            f(f32_dot(l, v)),
            v3(c.sun_radiance),
        ],
    ));
    let specular = |l: V3, n_dot_l: f64, roughness: f64, colour: V3| {
        first3(&eval(
            text,
            "specular_lighting",
            &[
                v3(n),
                v3(v),
                v3(l),
                f(n_dot_l),
                f(n_dot_v),
                f(roughness),
                f(aa[0]),
                v3(f0),
                v3(f90),
                v3(colour),
            ],
        ))
    };
    let sun_specular = specular(l, sun_n_dot_l, sun_roughness, c.sun_radiance);

    let a = c.ambient_direction.map(|x| x as f32);
    let a_len = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
    let ambient = [
        (a[0] / a_len) as f64,
        (a[1] / a_len) as f64,
        (a[2] / a_len) as f64,
    ];
    let ambient_n_dot_l = eval(
        text,
        "hemispheric_n_dot_l",
        &[v3(n), v3(c.ambient_direction)],
    )[0];
    let ambient_diffuse = first3(&eval(
        text,
        "hemispheric_diffuse",
        &[
            v3(c.ambient_radiance),
            v3(c.ambient_radiance),
            f(ambient_n_dot_l),
        ],
    ));
    let ambient_specular = specular(ambient, ambient_n_dot_l, roughness, c.ambient_radiance);

    let mut diffuse_base = [0.0; 3];
    let mut specular_base = [0.0; 3];
    for i in 0..3 {
        diffuse_base[i] = (sun_diffuse[i] as f32 * 1.0 + ambient_diffuse[i] as f32) as f64;
        specular_base[i] = ((sun_specular[i] as f32 * 1.0 + ambient_specular[i] as f32)
            * c.specular_on as f32) as f64;
    }
    let energy = first3(&eval(
        text,
        "energy_conservation",
        &[v3(f0), f(c.brdf_bias)],
    ));
    let colour = composed(text, diffuse_base, specular_base, albedo, energy, emissive);
    ShaderLit {
        sun_diffuse,
        sun_specular,
        ambient_specular,
        colour,
    }
}

/// The final colour with no indirect light, as `colour` makes it of the lights' sums.
fn composed(text: &str, diffuse_base: V3, specular_base: V3, albedo: V3, energy: V3, emissive: V3) -> V3 {
    let diffuse = first3(&eval(text, "final_diffuse", &[v3(diffuse_base), v3(albedo)]));
    let specular = first3(&eval(text, "final_specular", &[v3(specular_base), v3(energy)]));
    let none = v3([0.0; 3]);
    first3(&eval(text, "compose_colour", &[none.clone(), v3(specular), none, v3(diffuse), v3(emissive)]))
}

// ---------------------------------------------------------------------------------------------------------------------
// The tests.

/// The hand oracle's numbers are what Babylon's formulas give: the twin, from the same lines, agrees with them.
#[test]
fn the_twin_agrees_with_the_hand_oracle() {
    let tol = 1e-6;
    let lit = twin::lit(&CASE_1);
    assert_close(&lit.sun_diffuse, &CASE_1_SUN_DIFFUSE, tol, "1 sun diffuse");
    assert_close(
        &lit.sun_specular,
        &CASE_1_SUN_SPECULAR,
        tol,
        "1 sun specular",
    );
    assert_close(
        &lit.ambient_specular,
        &CASE_1_AMBIENT_SPECULAR,
        tol,
        "1 ambient specular",
    );
    assert_close(&lit.colour, &CASE_1_FINAL, tol, "1 final");
    let lit = twin::lit(&CASE_2);
    assert_close(&lit.sun_diffuse, &CASE_2_SUN_DIFFUSE, tol, "2 sun diffuse");
    assert_close(
        &lit.sun_specular,
        &CASE_2_SUN_SPECULAR,
        tol,
        "2 sun specular",
    );
    assert_close(
        &lit.ambient_specular,
        &CASE_2_AMBIENT_SPECULAR,
        tol,
        "2 ambient specular",
    );
    assert_close(&lit.colour, &CASE_2_FINAL, tol, "2 final");
    let lit = twin::lit(&CASE_3);
    assert_close(&lit.sun_diffuse, &[0.0; 3], tol, "3 sun diffuse");
    assert_close(&lit.sun_specular, &[0.0; 3], tol, "3 sun specular");
    assert_close(
        &lit.ambient_specular,
        &CASE_3_AMBIENT_SPECULAR,
        tol,
        "3 ambient specular",
    );
    assert_close(&lit.colour, &CASE_3_FINAL, tol, "3 final");
}

/// The colour pass writes no value its target cannot hold: past 65,504, a half float's largest, `scene_colour` would
/// hold +Inf, and every pass that filters or grades it would spread it or make a value that is not a number of it.
#[test]
fn the_final_colour_is_bounded_by_what_the_scene_colour_holds() {
    let text = module_text();
    let compose = |diffuse: V3, specular: V3, emissive: V3| {
        composed(&text, diffuse, specular, [1.0; 3], [1.5; 3], emissive)
    };
    assert_eq!(compose([1e6, 1.0, 0.0], [0.0; 3], [0.0; 3]), [65504.0, 1.0, 0.0], "a lit surface");
    assert_eq!(compose([0.0; 3], [2.0, 3e5, 1e30], [0.0; 3]), [3.0, 65504.0, 65504.0], "a highlight");
    assert_eq!(compose([0.0; 3], [0.0; 3], [65504.0, 65505.0, 1e38]), [65504.0; 3], "an emissive surface");
}

/// The shader's expressions give the hand oracle's numbers (f32: a relative tolerance of 3e-5).
#[test]
fn the_shaders_terms_give_the_hand_oracles_numbers() {
    let text = module_text();
    let tol = 3e-5;
    let lit = shader_lit(&text, &CASE_1);
    assert_close(&lit.sun_diffuse, &CASE_1_SUN_DIFFUSE, tol, "1 sun diffuse");
    assert_close(
        &lit.sun_specular,
        &CASE_1_SUN_SPECULAR,
        tol,
        "1 sun specular",
    );
    assert_close(
        &lit.ambient_specular,
        &CASE_1_AMBIENT_SPECULAR,
        tol,
        "1 ambient specular",
    );
    assert_close(&lit.colour, &CASE_1_FINAL, tol, "1 final");
    let lit = shader_lit(&text, &CASE_2);
    assert_close(&lit.sun_diffuse, &CASE_2_SUN_DIFFUSE, tol, "2 sun diffuse");
    assert_close(
        &lit.sun_specular,
        &CASE_2_SUN_SPECULAR,
        tol,
        "2 sun specular",
    );
    assert_close(
        &lit.ambient_specular,
        &CASE_2_AMBIENT_SPECULAR,
        tol,
        "2 ambient specular",
    );
    assert_close(&lit.colour, &CASE_2_FINAL, tol, "2 final");
    let lit = shader_lit(&text, &CASE_3);
    assert_close(&lit.sun_diffuse, &[0.0; 3], tol, "3 sun diffuse");
    assert_close(&lit.sun_specular, &[0.0; 3], tol, "3 sun specular");
    assert_close(
        &lit.ambient_specular,
        &CASE_3_AMBIENT_SPECULAR,
        tol,
        "3 ambient specular",
    );
    assert_close(&lit.colour, &CASE_3_FINAL, tol, "3 final");
}

/// The diffuse term away from σ = 0 (a built-in material's diffuse roughness, so the cases above cannot reach the EON's
/// roughness paths): the shader's `diffuse_lighting` against the twin and the hand oracle, both signs of `s`.
///
/// By hand, albedo (0.5, 0.05, 0.9) (0.05 clamps to 0.1), σ 0.5, NdotL 0.7, NdotV 0.4, colour 1 (pbrBRDFFunctions
/// 147-164): `constant1 = 0.5 − 2/(3π) = 0.28779341`, `constant2 = 2/3 − 28/(15π) = 0.07248821`; `A_F = 1/(1 +
/// 0.28779341 × 0.5) = 0.87420481`; `E_FON(0.4) = 0.93926768`, `E_FON(0.7) = 0.89737636`; `avgE_F = A_F × (1 +
/// 0.07248821 × 0.5) = 0.90588958`. With `LdotV` 0.5, `s = 0.5 − 0.28 = 0.22 > 0`, `s/t = 0.22 / max(0.7, 0.4)`; with
/// `LdotV` 0.1, `s = −0.18`, kept. `f_ss = ρ/π × A_F × (1 + σ s/t)`, `ρ_ms = ρ² avgE_F / (1 − ρ(1 − avgE_F))`, `f_ms
/// = ρ_ms/π × (1 − E_FON(0.4))(1 − E_FON(0.7)) / (1 − avgE_F)`; `(f_ss + f_ms)/ρ × NdotL`: **(0.23241094, 0.22674657,
/// 0.23854123)** and **(0.18427057, 0.17860620, 0.19040086)**.
#[test]
fn the_diffuse_term_follows_the_eon_away_from_zero_roughness() {
    let text = module_text();
    let albedo = [0.5, 0.05, 0.9];
    for (l_dot_v, want) in [
        (
            0.5,
            [
                0.23241093759124778,
                0.22674656539290702,
                0.23854123447380918,
            ],
        ),
        (
            0.1,
            [0.1842705678462437, 0.17860619564790295, 0.1904008647288051],
        ),
    ] {
        let twin = twin::diffuse(albedo, 0.5, 0.7, 0.4, l_dot_v, [1.0; 3]);
        assert_close(&twin, &want, 1e-9, &format!("twin, LdotV {l_dot_v}"));
        let shader = first3(&eval(
            &text,
            "diffuse_lighting",
            &[v3(albedo), f(0.5), f(0.7), f(0.4), f(l_dot_v), v3([1.0; 3])],
        ));
        assert_close(&shader, &want, 3e-5, &format!("shader, LdotV {l_dot_v}"));
    }
}

/// The pieces whose effect the cases above are too small to show (a sun's default radius, 0.00001, moves the roughness
/// by 1e-5), and the ambient light's wrap, each against Babylon's formula by hand.
#[test]
fn the_light_roughness_the_wrap_and_the_anti_aliasing_follow_babylon() {
    let text = module_text();
    // pbrDirectLightingFunctions 20: `saturate(lightRadius / lightDistance + roughness)`: 0.3 / 2 + 0.4 = 0.55; 0.5 /
    // 1 + 0.9 = 1.4, saturated to 1.
    let widened = eval(&text, "light_roughness", &[f(0.4), f(0.3), f(2.0)])[0];
    assert_close(&[widened], &[0.55], 1e-6, "light roughness");
    let saturated = eval(&text, "light_roughness", &[f(0.9), f(0.5), f(1.0)])[0];
    assert_eq!(saturated, 1.0);
    // pbrDirectLightingSetupFunctions 29: `saturateEps(dot(N, up) × 0.5 + 0.5)`: a face turned straight down still sees
    // the ambient light at the epsilon, one on its side at a half.
    let down = eval(
        &text,
        "hemispheric_n_dot_l",
        &[v3([0.0, -1.0, 0.0]), v3([0.0, 1.0, 0.0])],
    )[0];
    assert_close(&[down], &[0.0000001], 1e-6, "wrap, down");
    let side = eval(
        &text,
        "hemispheric_n_dot_l",
        &[v3([1.0, 0.0, 0.0]), v3([0.0, 1.0, 0.0])],
    )[0];
    assert_close(&[side], &[0.5], 1e-7, "wrap, side");
    // pbrDirectLightingSetupFunctions 28: a directional light's NdotL is not wrapped: the same face on its side gets
    // the epsilon.
    let directional = eval(
        &text,
        "directional_n_dot_l",
        &[v3([1.0, 0.0, 0.0]), v3([0.0, 1.0, 0.0])],
    )[0];
    assert_close(&[directional], &[0.0000001], 1e-6, "directional");
    // pbrHelperFunctions 11: slopes 0.3² and 0.1²: `pow(0.09, 0.333) = 0.44847`, `sqrt(0.09) × 0.75 = 0.225`; a slope
    // past 1 saturates the roughness at 1.
    let aa = eval(
        &text,
        "specular_aa",
        &[v3([0.3, 0.0, 0.0]), v3([0.0, 0.1, 0.0])],
    );
    assert_close(&aa, &[0.09f64.powf(0.333), 0.225], 1e-5, "aa");
    let steep = eval(
        &text,
        "specular_aa",
        &[v3([2.0, 0.0, 0.0]), v3([0.0, 0.0, 0.0])],
    );
    assert_close(&steep, &[1.0, 1.5], 1e-6, "aa, steep");
}

/// Each light term is the light's colour times a number (no light, no term): the sun at black gives nothing, and a
/// sun's terms scale with its radiance.
#[test]
fn a_lights_terms_scale_with_its_radiance() {
    let text = module_text();
    let one = eval(
        &text,
        "specular_lighting",
        &[
            v3([0.0, 1.0, 0.0]),
            v3([0.0, 0.6, 0.8]),
            v3([0.0, 1.0, 0.0]),
            f(1.0),
            f(0.6),
            f(0.4),
            f(0.0),
            v3([0.04; 3]),
            v3([1.0; 3]),
            v3([1.0, 2.0, 0.0]),
        ],
    );
    assert!(one[0] > 0.0);
    assert!((one[1] - 2.0 * one[0]).abs() <= 1e-6 * one[1]);
    assert_eq!(one[2], 0.0);
    let diffuse = eval(
        &text,
        "diffuse_lighting",
        &[
            v3([0.5; 3]),
            f(0.0),
            f(0.5),
            f(0.6),
            f(0.3),
            v3([0.0, 1.0, 3.0]),
        ],
    );
    assert_eq!(diffuse[0], 0.0);
    assert!((diffuse[2] - 3.0 * diffuse[1]).abs() <= 1e-6 * diffuse[2]);
}
