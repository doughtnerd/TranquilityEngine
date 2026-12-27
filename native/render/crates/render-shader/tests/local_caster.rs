//! Task C7a: the local lights' caster shader (`native/render/shaders/local_caster.wgsl`), as the composer reads it and
//! as naga validates it, in every variant the local shadow pass asks for; and the distance a point light's face holds,
//! evaluated from the shader's own text by naga's constant evaluator (the method of `geometry_outputs.rs`), against
//! Babylon's formula written here.
//!
//! Babylon.js 9.32, `ShadersWGSL/ShadersInclude/shadowMapFragment.js` with `SM_USEDISTANCE` 1 (a point light's
//! generator, `needCube`): `depthSM = (length(vPositionWSM - uniforms.lightDataSM) + uniforms.depthValuesSM.x) /
//! uniforms.depthValuesSM.y + uniforms.biasAndScaleSM.x`, unclamped; `depthValuesSM` is `(minZ, minZ + maxZ)` of the
//! light's shadow depth range (`Lights/Shadows/shadowGenerator.js` 956), `lightDataSM` the light's position (953).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::{compose, Define, NoIncludes};

fn source() -> String {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../shaders/local_caster.wgsl"
    );
    std::fs::read_to_string(path).expect("native/render/shaders/local_caster.wgsl")
}

/// The names the pass defines for each variant (`passes/local_shadows/key.rs` `defines`): FRAGMENT with CUTOUT, FADE
/// or POINT; OVER only with POINT.
const NAMES: [&str; 7] = ["NORMAL", "CUTOUT", "FADE", "TURN", "HASHED", "POINT", "OVER"];

fn variants() -> Vec<Vec<&'static str>> {
    let mut out = Vec::new();
    for mask in 0..(1u32 << NAMES.len()) {
        let on = |name: &str| mask & (1 << NAMES.iter().position(|n| *n == name).unwrap()) != 0;
        if on("OVER") && !on("POINT") {
            continue;
        }
        let mut names: Vec<&str> = NAMES
            .iter()
            .enumerate()
            .filter(|(at, _)| mask & (1 << at) != 0)
            .map(|(_, name)| *name)
            .collect();
        if on("CUTOUT") || on("FADE") || on("POINT") {
            names.push("FRAGMENT");
        }
        out.push(names);
    }
    out
}

fn composed(names: &[&str]) -> String {
    let defines: Vec<Define<'_>> = names.iter().map(|name| Define::on(name)).collect();
    compose("local_caster", &source(), &defines, &NoIncludes)
        .unwrap_or_else(|e| panic!("{names:?}: {e}"))
        .text()
        .to_owned()
}

#[test]
fn every_variant_composes_and_naga_validates_it() {
    let mut seen = 0;
    for names in variants() {
        let text = composed(&names);
        let module = naga::front::wgsl::parse_str(&text)
            .unwrap_or_else(|e| panic!("{names:?}: {}", e.emit_to_string(&text)));
        Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(&module)
            .unwrap_or_else(|e| panic!("{names:?}: {e:?}"));
        let point = names.contains(&"POINT");
        let fragment = names.contains(&"FRAGMENT");
        assert_eq!(text.contains("@fragment"), fragment, "{names:?}");
        // a spot map is depth only; a point face writes the distance into its colour target
        assert_eq!(text.contains("@location(0) vec4f"), point, "{names:?}");
        // the clip depth bias is the spot map's (`SM_DEPTHTEXTURE`), never a point face's
        assert_eq!(
            text.contains("out.position.z += local_view.bias.x"),
            !point,
            "{names:?}"
        );
        seen += 1;
    }
    assert_eq!(seen, 96);
}

// ---------------------------------------------------------------------------------------------------------------------
// The evaluator: a function of `let` statements and one `return`, its parameters made constants.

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

fn split_top(text: &str, at: u8) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (i, b) in text.bytes().enumerate() {
        match b {
            b'(' | b'<' | b'[' => depth += 1,
            b')' | b'>' | b']' => depth -= 1,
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

/// `function` of the point face's variant evaluated for `args` (WGSL constant expressions): its scalar result.
fn eval(function: &str, args: &[String]) -> f64 {
    let text = composed(&["NORMAL", "POINT", "FRAGMENT"]);
    let head = format!("fn {function}(");
    let start = text
        .find(&head)
        .unwrap_or_else(|| panic!("no function {function}"));
    let (params, after) = bracketed(&text, start + head.len() - 1);
    let brace = after + text[after..].find('{').unwrap();
    let returns = text[after..brace]
        .trim()
        .strip_prefix("->")
        .expect("a return type")
        .trim()
        .to_owned();
    let (body, _) = bracketed(&text, brace);
    let params = split_top(params, b',');
    assert_eq!(params.len(), args.len(), "{function}'s parameters");
    let mut module = String::new();
    for (param, arg) in params.iter().zip(args) {
        module.push_str(&format!("const {param} = {arg};\n"));
    }
    for statement in split_top(body, b';') {
        if let Some(rest) = statement.strip_prefix("let ") {
            module.push_str(&format!("const {rest};\n"));
        } else if let Some(rest) = statement.strip_prefix("return ") {
            module.push_str(&format!("const result: {returns} = {rest};\n"));
        } else {
            panic!("{function} is not `let` statements and a `return`: {statement}");
        }
    }
    let parsed = naga::front::wgsl::parse_str(&module)
        .unwrap_or_else(|e| panic!("{function}:\n{module}\n{}", e.emit_to_string(&module)));
    let (_, result) = parsed
        .constants
        .iter()
        .find(|(_, c)| c.name.as_deref() == Some("result"))
        .unwrap();
    match parsed.global_expressions[result.init] {
        naga::Expression::Literal(naga::Literal::F32(v)) => f64::from(v),
        ref other => panic!("not evaluated: {other:?}"),
    }
}

fn f(x: f32) -> String {
    format!("f32({:?})", f64::from(x))
}

fn v3(v: [f32; 3]) -> String {
    format!("vec3f({}, {}, {})", f(v[0]), f(v[1]), f(v[2]))
}

fn v2(v: [f32; 2]) -> String {
    format!("vec2f({}, {})", f(v[0]), f(v[1]))
}

/// Babylon's `depthSM` for a point light's face (`shadowMapFragment.js`, `SM_USEDISTANCE`).
fn babylon_depth(world: [f32; 3], light: [f32; 3], min_z: f32, max_z: f32, bias: f32) -> f64 {
    let d = [
        world[0] - light[0],
        world[1] - light[1],
        world[2] - light[2],
    ];
    let length = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    let depth_values = [min_z, min_z + max_z];
    f64::from((length + depth_values[0]) / depth_values[1] + bias)
}

#[test]
fn a_point_face_holds_babylons_distance_over_the_depth_range_plus_the_bias_unclamped() {
    // (world position, light position, near, far = the light's range, depth bias)
    let cases: [([f32; 3], [f32; 3], f32, f32, f32); 5] = [
        ([3.0, 1.0, -2.0], [0.0, 2.0, 0.0], 0.05, 10.0, 0.00005),
        ([0.0, 2.0, 0.5], [0.0, 2.0, 0.0], 0.05, 20.0, 0.0),
        ([-7.5, 0.25, 4.0], [1.0, 3.0, -1.0], 0.05, 12.5, 0.002),
        // past the range: Babylon writes more than 1, no clamp
        ([30.0, 0.0, 0.0], [0.0, 0.0, 0.0], 0.05, 10.0, 0.00005),
        // a negative bias brings it nearer, below 0 too
        ([0.0, 0.0, 0.01], [0.0, 0.0, 0.0], 0.05, 10.0, -0.01),
    ];
    for (world, light, near, far, bias) in cases {
        let got = eval(
            "distance_metric",
            &[v3(world), v3(light), v2([near, near + far]), f(bias)],
        );
        let want = babylon_depth(world, light, near, far, bias);
        assert!(
            (got - want).abs() <= 1e-6 * want.abs().max(1.0),
            "{world:?} from {light:?}: {got} against Babylon's {want}"
        );
    }
    assert!(
        eval(
            "distance_metric",
            &[
                v3([30.0, 0.0, 0.0]),
                v3([0.0; 3]),
                v2([0.05, 10.05]),
                f(0.0)
            ]
        ) > 1.0
    );
}
