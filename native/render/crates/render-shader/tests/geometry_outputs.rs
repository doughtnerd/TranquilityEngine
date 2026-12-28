//! Task C15's acceptance, the outputs' half: for each geometry output, the value the template computes for chosen
//! inputs equals the value Babylon's formula gives, computed here (an oracle written in the test, citing the Babylon
//! line it follows; Babylon 9.32.0's WGSL shader text, as the template's header says).
//!
//! **How the template is evaluated.** The crate has no WGSL interpreter, but naga's constant evaluator runs WGSL
//! expressions at parse time. Each encoding in `geometry.wgsl` is a function of `let` statements and one `return` over
//! its parameters (the template's header asks that they stay so); [`eval`] takes the function's own text from the
//! composed module, turns each parameter into a `const` holding the test's input and each statement into a `const`,
//! and reads the result naga evaluated. So what is tested is the shader's expression text itself, not a Rust twin.
//! Screen derivatives and texture reads are not constant: the functions take them as parameters
//! (`evaluate_surface` reads them and passes them on).

use render_shader::geometry::GeometryVariant;

// ---------------------------------------------------------------------------------------------------------------------
// The evaluator.

/// The template with every variant bit on: the text the functions are taken from (what the device is given).
fn template() -> String {
    GeometryVariant::new(GeometryVariant::ALL_BITS)
        .compose()
        .unwrap()
        .into_text()
}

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

/// `text` split at the commas outside brackets.
fn split_top(text: &str, at: u8) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (i, b) in text.bytes().enumerate() {
        match b {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            // a type's, among parameters; in statements they compare and shift
            b'<' if at == b',' => depth += 1,
            b'>' if at == b',' => depth -= 1,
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

/// A WGSL text that evaluates `function` of the template for `args` (WGSL constant expressions, one a parameter) into
/// a constant named `result`.
fn constant_module(function: &str, args: &[String]) -> String {
    let text = template();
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
        .trim();
    let (body, _) = bracketed(&text, brace);
    let params = split_top(params, b',');
    assert_eq!(params.len(), args.len(), "{function}'s parameters");
    let mut out = String::new();
    for (param, arg) in params.iter().zip(args) {
        out.push_str(&format!("const {param} = {arg};\n"));
    }
    for line in body.lines() {
        let line = line.trim();
        assert!(
            line.is_empty() || line.starts_with("let ") || line.starts_with("return "),
            "{function} is not `let` statements and a `return`: {line}"
        );
    }
    for statement in split_top(body, b';') {
        let statement = statement.trim();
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

/// The scalars of the constant expression `handle` of `module`, flattened (a matrix column by column).
fn flatten(module: &naga::Module, handle: naga::Handle<naga::Expression>, out: &mut Vec<f64>) {
    use naga::{Expression, Literal, TypeInner};
    match module.global_expressions[handle] {
        Expression::Literal(Literal::F32(v)) => out.push(v as f64),
        Expression::Literal(Literal::Bool(b)) => out.push(if b { 1.0 } else { 0.0 }),
        Expression::Literal(Literal::U32(v)) => out.push(v as f64),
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

/// `function` of the template evaluated for `args`, flattened.
fn eval(function: &str, args: &[String]) -> Vec<f64> {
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
    out
}

// Inputs as WGSL: each f32 written as the exact decimal of its value, so the shader sees the f32 the test holds.
fn f(x: f32) -> String {
    format!("f32({:?})", x as f64)
}
fn v2(v: [f32; 2]) -> String {
    format!("vec2f({}, {})", f(v[0]), f(v[1]))
}
fn v3(v: [f32; 3]) -> String {
    format!("vec3f({}, {}, {})", f(v[0]), f(v[1]), f(v[2]))
}
fn v4(v: [f32; 4]) -> String {
    format!("vec4f({}, {}, {}, {})", f(v[0]), f(v[1]), f(v[2]), f(v[3]))
}
fn m4(m: &[f64; 16]) -> String {
    let parts: Vec<String> = m.iter().map(|&x| f(x as f32)).collect();
    format!("mat4x4f({})", parts.join(", "))
}
fn b(x: bool) -> String {
    format!("{x}")
}
fn u(x: u32) -> String {
    format!("{x}u")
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
// The oracles' arithmetic, in f64, written from the formulas (not from the template).

type M4 = [f64; 16];

/// Column-major `a * b`.
fn mul(a: &M4, b: &M4) -> M4 {
    let mut out = [0.0; 16];
    for c in 0..4 {
        for r in 0..4 {
            out[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    out
}

fn transform(m: &M4, v: [f64; 4]) -> [f64; 4] {
    let mut out = [0.0; 4];
    for (r, o) in out.iter_mut().enumerate() {
        *o = (0..4).map(|k| m[k * 4 + r] * v[k]).sum();
    }
    out
}

fn translation(t: [f64; 3]) -> M4 {
    let mut m = identity();
    m[12] = t[0];
    m[13] = t[1];
    m[14] = t[2];
    m
}

fn identity() -> M4 {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0;
    m[15] = 1.0;
    m
}

/// A rotation about +Y by `angle` (left-handed, as Babylon's `Matrix.RotationY`), times a scale, then a translation.
fn trs(angle: f64, scale: [f64; 3], t: [f64; 3]) -> M4 {
    let (s, c) = angle.sin_cos();
    let rotation = [
        c, 0.0, -s, 0.0, //
        0.0, 1.0, 0.0, 0.0, //
        s, 0.0, c, 0.0, //
        0.0, 0.0, 0.0, 1.0,
    ];
    let mut scaled = identity();
    scaled[0] = scale[0];
    scaled[5] = scale[1];
    scaled[10] = scale[2];
    mul(&translation(t), &mul(&rotation, &scaled))
}

/// Babylon's `Matrix.PerspectiveFovLH` (depth 0 to 1, as WebGPU's): column-major.
fn perspective_lh(fov_y: f64, aspect: f64, near: f64, far: f64) -> M4 {
    let t = 1.0 / (fov_y * 0.5).tan();
    let mut m = [0.0; 16];
    m[0] = t / aspect;
    m[5] = t;
    m[10] = far / (far - near);
    m[11] = 1.0;
    m[14] = -near * far / (far - near);
    m
}

/// A projection whose clip position has `jitter` (NDC) added: `clip.xy += jitter * clip.w` (taaMaterialManager.js 80).
fn jittered(projection: &M4, jitter: [f64; 2]) -> M4 {
    // clip' = S * clip, S's column 3 (column-major indices 12, 13) holding the jitter: x' = x + jx * w.
    let mut s = identity();
    s[12] = jitter[0];
    s[13] = jitter[1];
    mul(&s, projection)
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn normalize(a: [f64; 3]) -> [f64; 3] {
    let l = dot(a, a).sqrt();
    [a[0] / l, a[1] / l, a[2] / l]
}
fn scale(a: [f64; 3], s: f64) -> [f64; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn to32(a: [f64; 3]) -> [f32; 3] {
    [a[0] as f32, a[1] as f32, a[2] as f32]
}

// ---------------------------------------------------------------------------------------------------------------------
// View depth (location 0).

#[test]
fn view_depth_is_the_view_space_z() {
    // Babylon: prePassVertex 2 `vViewPos = (scene.view * worldPos).rgb`; pbrBlockPrePass 65 writes
    // `vec4f(vViewPos.z, 0, 0, writeGeometryInfo)`. A left-handed view: z is the distance along the camera's forward.
    // The camera at `eye`, turned 30 degrees about +Y: its forward is (sin 30, 0, cos 30).
    let eye = [1.0, 2.0, -10.0];
    let camera = trs(30f64.to_radians(), [1.0; 3], eye);
    let view = invert_rigid(&camera);
    let point = [3.0, -1.0, 4.0];
    let forward = [30f64.to_radians().sin(), 0.0, 30f64.to_radians().cos()];
    let want = dot(
        forward,
        [point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]],
    );

    let got = eval("view_depth", &[m4(&view), v3(to32(point))]);
    assert_close(&got, &[want], 1e-6, "view depth");
    let texel = eval("encode_view_depth", &[f(got[0] as f32), f(1.0)]);
    assert_close(&texel, &[want, 0.0, 0.0, 1.0], 1e-6, "view depth texel");
}

/// The inverse of a rotation-and-translation.
fn invert_rigid(m: &M4) -> M4 {
    let mut out = identity();
    for r in 0..3 {
        for c in 0..3 {
            out[c * 4 + r] = m[r * 4 + c];
        }
    }
    let t = [m[12], m[13], m[14]];
    for r in 0..3 {
        out[12 + r] = -(0..3).map(|k| out[k * 4 + r] * t[k]).sum::<f64>();
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// The normal target (location 1): the shading normal, in view space, and the geometry flags.

/// The direction a surface's normal has after `world` moves the surface, from the definition and not from a normal
/// matrix: the cross product of two moved tangents, on the side the moved normal is on (a mirror turns the cross
/// product round). `None` where the moved surface has no area.
fn carried_normal(world: &M4, normal: [f64; 3]) -> Option<[f64; 3]> {
    let normal = normalize(normal);
    let aside = if normal[0].abs() < 0.6 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let t = normalize(cross(normal, aside));
    let b = cross(normal, t); // t, b, normal: right-handed as x, y, z
    let along = |v: [f64; 3]| {
        let moved = transform(world, [v[0], v[1], v[2], 0.0]);
        [moved[0], moved[1], moved[2]]
    };
    let n = cross(along(t), along(b));
    let mirrors = dot(along([1.0, 0.0, 0.0]), cross(along([0.0, 1.0, 0.0]), along([0.0, 0.0, 1.0]))) < 0.0;
    let area = dot(n, n).sqrt();
    (area > 1e-12).then(|| normalize(if mirrors { scale(n, -1.0) } else { n }))
}

/// Instance matrices whose axes are orthogonal: a rotation times a scale, mirrored ones too.
fn orthogonal_worlds() -> Vec<(&'static str, M4)> {
    let turn = |angle| trs(angle, [1.0; 3], [0.0; 3]);
    vec![
        ("a scale", trs(30f64.to_radians(), [2.0, 1.0, 0.5], [5.0, 6.0, 7.0])),
        ("small", trs(1.1, [0.001, 0.002, 0.0005], [5.0, 6.0, 7.0])),
        ("large", trs(-2.0, [4000.0, 1000.0, 90.0], [0.0; 3])),
        ("one axis turned round", trs(0.6, [-1.0, 1.0, 2.0], [0.0; 3])),
        ("all three turned round", trs(0.6, [-2.0, -3.0, -0.25], [0.0; 3])),
        ("two turned round", mul(&turn(0.3), &trs(0.9, [-1.0, 1.0, -1.0], [0.0; 3]))),
    ]
}

/// Instance matrices whose axes are not orthogonal: a child turned under a parent that stretches it (sheared).
fn sheared_worlds() -> Vec<(&'static str, M4)> {
    let under = |parent: [f64; 3], angle: f64, child: [f64; 3]| {
        mul(&trs(0.4, parent, [5.0, 6.0, 7.0]), &trs(angle, child, [1.0, 0.0, 0.0]))
    };
    let turned = std::f64::consts::FRAC_PI_4;
    vec![
        // the register's: the exact normal of the child's +Z face is 62 degrees from each axis over its squared length
        ("a parent stretched along x", under([4.0, 1.0, 1.0], turned, [1.0; 3])),
        ("both stretched", under([1.0, 3.0, 0.2], -0.7, [2.0, 0.5, 1.0])),
        ("the parent mirrors", under([-4.0, 1.0, 1.0], turned, [1.0; 3])),
        ("the child mirrors", under([4.0, 1.0, 1.0], turned, [1.0, 1.0, -1.0])),
        ("both mirror", under([4.0, 1.0, -1.0], turned, [-1.0, 1.0, 1.0])),
        ("small", under([0.004, 0.001, 0.001], turned, [1.0; 3])),
    ]
}

const LOCAL_NORMALS: [[f64; 3]; 7] = [
    [1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
    [1.0, 1.0, 0.0],
    [0.6, 0.0, 0.8],
    [-0.48, 0.64, 0.6],
];

#[test]
fn the_world_normal_is_the_moved_surfaces_for_every_matrix() {
    // Babylon (pbr.vertex 160, an instance's normal) divides each axis by its squared length, which is the inverse
    // transpose only where the axes are orthogonal: under a stretched parent and a turned child it is up to 62 degrees
    // off. The surface's own normal is right (ruling R107), so the oracle is the moved surface.
    for (what, world) in orthogonal_worlds().into_iter().chain(sheared_worlds()) {
        for normal in LOCAL_NORMALS {
            let normal = normalize(normal);
            let want = carried_normal(&world, normal).unwrap();
            let got = eval("world_normal", &[m4(&world), v3(to32(normal))]);
            assert_close(&got, &want, 1e-6, &format!("{what}: the normal {normal:?}"));
        }
    }
}

#[test]
fn an_axis_of_no_scale_gives_the_flattened_surfaces_normal_and_never_a_nan() {
    // A mesh flattened onto a plane: whatever faces the plane keeps its side of it; what lay along the flattened axis
    // alone has no area and its normal is 0 (never not a number: one reaches every filter over the frame).
    let flat = trs(0.6, [1.0, 0.0, 1.0], [5.0, 6.0, 7.0]);
    let up = [0.0, 1.0, 0.0];
    for (normal, want) in [
        (up, up),
        ([0.0, -1.0, 0.0], [0.0, -1.0, 0.0]),
        (normalize([0.6, 0.3, -0.5]), up),
        ([1.0, 0.0, 0.0], [0.0; 3]),
    ] {
        let got = eval("world_normal", &[m4(&flat), v3(to32(normal))]);
        assert_close(&got, &want, 1e-6, &format!("{normal:?} on a flat mesh"));
        let frame = eval("object_frame", &[m4(&flat)]);
        let texel = normal.map(|x| x * 0.5 + 0.5);
        let got = eval("object_space_normal", &object_space_args(texel, &frame));
        assert_close(&got, &want, 1e-6, &format!("{normal:?} of a map on a flat mesh"));
    }
    for scales in [[0.0, 1.0, 0.0], [0.0; 3]] {
        for normal in LOCAL_NORMALS {
            let got = eval("world_normal", &[m4(&trs(0.6, scales, [0.0; 3])), v3(to32(normal))]);
            assert_eq!(got, [0.0; 3], "{normal:?} under {scales:?}: no surface");
        }
    }
    // and a mesh's own normal of 0
    assert_eq!(eval("world_normal", &[m4(&trs(0.6, [1.0; 3], [0.0; 3])), v3([0.0; 3])]), [0.0; 3]);
}

/// `object_space_normal`'s arguments for a texel and the frame `object_frame` gave (its three columns).
fn object_space_args(texel: [f64; 3], frame: &[f64]) -> Vec<String> {
    let mut args = vec![v3(to32(texel))];
    for column in frame.chunks(3) {
        args.push(v3(to32([column[0], column[1], column[2]])));
    }
    args
}

#[test]
fn the_normal_texel_is_the_view_space_normal_with_the_flags_in_alpha() {
    // Babylon: pbrBlockPrePass 77 `vec4f(normalize((scene.view * vec4f(normalW, 0.0)).rgb), writeGeometryInfo)`, alpha
    // made `writeGeometryInfo * flags` by the engine (geometryFlags.ts 116). The camera is turned 90 degrees about +Y
    // (it looks along world +X); the view matrix is its inverse.
    let camera = trs(90f64.to_radians(), [1.0; 3], [3.0, 4.0, 5.0]);
    let view = invert_rigid(&camera);
    let normal = normalize([1.0, 2.0, 0.0]);
    // The inverse of a +90 degree turn about Y takes world (x, y, z) to view (-z, y, x) for Babylon's RotationY:
    // its columns are (c, 0, -s), (0, 1, 0), (s, 0, c); the transpose takes (x, y, z) to (c x - s z, y, s x + c z).
    let want_direction = normalize([-normal[2], normal[1], normal[0]]);
    let got = eval("view_normal", &[m4(&view), v3(to32(normal))]);
    assert_close(&got, &want_direction, 1e-6, "view normal");

    for (flags, alpha) in [(0u32, 0.0), (1, 1.0), (2, 2.0), (3, 3.0)] {
        let texel = eval(
            "encode_normal",
            &[v3(to32(want_direction)), u(flags), f(1.0)],
        );
        assert_close(
            &texel,
            &[
                want_direction[0],
                want_direction[1],
                want_direction[2],
                alpha,
            ],
            1e-6,
            "normal texel",
        );
    }
}

#[test]
fn a_normal_map_tilts_the_normal_through_babylons_cotangent_frame() {
    // Babylon: bumpFragment 13, 40; bumpFragmentMainFunctions 34-43 (NORMALXYSCALE). The oracle does not run the
    // cotangent frame's formula: it takes the surface's tangent T = dP/du and bitangent B = dP/dv (the mapping below
    // is made from them), and uses what that formula gives on a flat surface, which follows from it in a few lines of
    // algebra: its columns are D J grad(u) and D J grad(v), D = det(duv1, duv2), J = (T x B) . N, grad(u) =
    // (B x N) / J and grad(v) = (N x T) / J the dual basis; both divided by the longer of the two; then
    // `vTangentSpaceParams` (-1, -1) for the engine's maps (enginePbr.ts 58-59) turns both round.
    //
    // A floor facing +Y, u along world +X (2 m a unit), v along (1, 0, 3): P = u T + v B, so v = z / 3 and
    // u = (x - z / 3) / 2.
    let normal = [0.0, 1.0, 0.0];
    let tangent = [2.0, 0.0, 0.0];
    let bitangent = [1.0, 0.0, 3.0];
    let uv_of = |d: [f64; 3]| [(d[0] - d[2] / 3.0) / 2.0, d[2] / 3.0];
    // Screen derivatives of the position, and the UV's that follow.
    let dp1 = [0.02, 0.0, 0.01];
    let dp2 = [-0.005, 0.0, 0.03];
    let duv1 = uv_of(dp1);
    let duv2 = uv_of(dp2);
    let det_uv: f64 = duv1[0] * duv2[1] - duv2[0] * duv1[1];
    let j = dot(cross(tangent, bitangent), normal);
    let grad_u = scale(cross(bitangent, normal), 1.0 / j);
    let grad_v = scale(cross(normal, tangent), 1.0 / j);
    let s = -(det_uv.signum() * j.signum());
    let m = dot(grad_u, grad_u).sqrt().max(dot(grad_v, grad_v).sqrt());

    for (texel, strength) in [
        ([0.6, 0.5, 0.9], 1.0),
        ([0.6, 0.5, 0.9], 0.5),
        ([0.3, 0.8, 0.7], 2.0),
    ] {
        let mapped = normalize([
            (texel[0] * 2.0 - 1.0) * strength,
            (texel[1] * 2.0 - 1.0) * strength,
            texel[2] * 2.0 - 1.0,
        ]);
        let want = normalize(add(
            add(
                scale(grad_u, s * mapped[0] / m),
                scale(grad_v, s * mapped[1] / m),
            ),
            scale(normal, mapped[2]),
        ));
        let got = eval(
            "perturb_normal",
            &[
                v3(to32(normal)),
                v3(to32(texel)),
                f(strength as f32),
                v3(to32(dp1)),
                v3(to32(dp2)),
                v2([duv1[0] as f32, duv1[1] as f32]),
                v2([duv2[0] as f32, duv2[1] as f32]),
                v2([-1.0, -1.0]),
            ],
        );
        assert_close(&got, &want, 1e-5, "perturbed normal");
    }
    // The engine's convention, which the turn above keeps: a map whose texel leans to +x tilts the normal towards +u.
    let got = eval(
        "perturb_normal",
        &[
            v3(to32(normal)),
            v3([0.75, 0.5, 0.9]),
            f(1.0),
            v3(to32(dp1)),
            v3(to32(dp2)),
            v2([duv1[0] as f32, duv1[1] as f32]),
            v2([duv2[0] as f32, duv2[1] as f32]),
            v2([-1.0, -1.0]),
        ],
    );
    assert!(
        dot([got[0], got[1], got[2]], grad_u) > 0.0 && got[1] > 0.0,
        "{got:?}"
    );
    // A flat texel leaves the normal as it was.
    let got = eval(
        "perturb_normal",
        &[
            v3(to32(normal)),
            v3([0.5, 0.5, 1.0]),
            f(1.0),
            v3(to32(dp1)),
            v3(to32(dp2)),
            v2([duv1[0] as f32, duv1[1] as f32]),
            v2([duv2[0] as f32, duv2[1] as f32]),
            v2([-1.0, -1.0]),
        ],
    );
    assert_close(&got, &normal, 1e-6, "flat texel");
}

#[test]
fn the_meshs_own_frame_tilts_the_normal_as_mikktspace_does_and_as_the_derivatives_frame_does() {
    // A wall facing the viewer at -Z in the left-handed world, u along +X and v along +Y (up). MikkTSpace's frame of
    // it: the bitangent is cross(normal, tangent) times the handedness and runs along +v, so the handedness is -1
    // (a file's +1, turned round by the import's mirror: `models/rig.ts`, `meshTangents`).
    let normal = [0.0, 0.0, -1.0];
    let tangent = [1.0, 0.0, 0.0];
    let handedness = -1.0;
    let bitangent = scale(cross(normal, tangent), handedness);
    assert_eq!(bitangent, [0.0, 1.0, 0.0]);
    // what each side's viewer sees of a step right and a step up, and the UV's (turned round on the back face, as
    // `evaluate_surface` turns it)
    let sides = [
        ([0.01, 0.0, 0.0], [0.01, 0.0], [0.0, 0.01]),
        ([-0.01, 0.0, 0.0], [0.01, 0.0], [0.0, -0.01]),
    ];
    for (texel, strength) in [([0.6, 0.5, 0.9], 1.0), ([0.5, 0.8, 0.9], 0.5), ([0.3, 0.7, 0.8], 2.0)] {
        let mapped = [
            (texel[0] * 2.0 - 1.0) * strength,
            (texel[1] * 2.0 - 1.0) * strength,
            texel[2] * 2.0 - 1.0,
        ];
        let want = normalize(add(
            add(scale(tangent, mapped[0]), scale(bitangent, mapped[1])),
            scale(normal, mapped[2]),
        ));
        let got = eval(
            "perturb_normal_mesh",
            &[
                v3(to32(normal)),
                v4([1.0, 0.0, 0.0, handedness as f32]),
                v3(to32(texel)),
                f(strength as f32),
            ],
        );
        assert_close(&got, &want, 1e-6, "the mesh's frame");
        for (dp1, duv1, duv2) in sides {
            let derived = eval(
                "perturb_normal",
                &[
                    v3(to32(normal)),
                    v3(to32(texel)),
                    f(strength as f32),
                    v3(to32(dp1)),
                    v3([0.0, 0.01, 0.0]),
                    v2(duv1),
                    v2(duv2),
                    v2([-1.0, -1.0]),
                ],
            );
            assert_close(&derived, &want, 1e-5, "the derivatives' frame, from either side");
        }
    }
    // interpolated vectors are used as they come: shorter ones weigh less against the map's z of the vertex normal
    let (short_n, short_t) = ([0.0, 0.3, -0.8], [0.7, 0.1, 0.0]);
    let b = scale(cross(short_n, short_t), 1.0);
    let want = normalize(add(add(scale(short_t, 0.2), scale(b, -0.4)), scale(short_n, 0.6)));
    let got = eval(
        "perturb_normal_mesh",
        &[v3(to32(short_n)), v4([0.7, 0.1, 0.0, 1.0]), v3([0.6, 0.3, 0.8]), f(1.0)],
    );
    assert_close(&got, &want, 1e-6, "MikkTSpace's interpolated frame");
    // a zero tangent leaves the vertex normal
    let got = eval(
        "perturb_normal_mesh",
        &[v3(to32(normal)), v4([0.0, 0.0, 0.0, 1.0]), v3([0.9, 0.2, 0.7]), f(1.0)],
    );
    assert_close(&got, &normal, 1e-6, "a zero tangent");
}

#[test]
fn a_mirroring_instance_turns_the_tangents_handedness_so_the_bitangent_still_runs_along_v() {
    // P = u T + v B on the surface; the instance's matrix takes the bitangent as any vector of the surface.
    let normal = [0.0, 0.0, -1.0];
    let tangent = [1.0, 0.0, 0.0, -1.0f32];
    for scales in [[2.0, 3.0, 0.5], [-2.0, 3.0, 0.5], [1.0, 1.0, -1.0], [-1.0, -1.0, 1.0]] {
        let world = trs(0.7, scales, [1.0, 2.0, 3.0]);
        let along = |v: [f64; 3]| {
            let t = transform(&world, [v[0], v[1], v[2], 0.0]);
            normalize([t[0], t[1], t[2]])
        };
        let t = eval("world_tangent", &[m4(&world), v4(tangent)]);
        assert_close(&t[..3], &along([1.0, 0.0, 0.0]), 1e-6, "the tangent's direction");
        let n = eval("world_normal", &[m4(&world), v3(to32(normal))]);
        let b = scale(cross([n[0], n[1], n[2]], [t[0], t[1], t[2]]), t[3]);
        assert_close(&b, &along([0.0, 1.0, 0.0]), 1e-6, &format!("+v under {scales:?}"));
    }
}

#[test]
fn an_object_space_normal_map_is_turned_to_the_world_as_a_vertex_normal_is() {
    // Babylon: bumpFragment's OBJECTSPACE_NORMALMAP, `normalize(mat3(normalMatrix) * (texel * 2 - 1))`; the oracle is
    // the moved surface's normal, as the vertex normal's.
    for (what, world) in orthogonal_worlds().into_iter().chain(sheared_worlds()) {
        let frame = eval("object_frame", &[m4(&world)]);
        for held in LOCAL_NORMALS {
            let held = normalize(held);
            let texel = held.map(|x: f64| x * 0.5 + 0.5);
            let got = eval("object_space_normal", &object_space_args(texel, &frame));
            let want = carried_normal(&world, held).unwrap();
            assert_close(&got, &want, 1e-5, &format!("{what}: {held:?}"));
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The hashed cutout (ALPHA_HASHED).

/// The oracle of `hashed_cell`: PCG3D as its paper writes it (Jarzynski and Olano, JCGT 9(3), 2020: a multiply-add of
/// each word, two rounds of each word taking the product of the others, a fold between them), of the cell of a grid
/// of 2^level cells a unit, moved by the template's part of a cell.
fn pcg3d_cell(position: [f32; 3], level: i32, salt: u32) -> f64 {
    let offset = [0.3711f32, 0.5693, 0.2207];
    let mut v = [0u32; 3];
    for i in 0..3 {
        let cell = (position[i] * 2f32.powi(level) + offset[i]).floor() as i32 as u32;
        v[i] = cell.wrapping_add(salt.wrapping_mul(0x9E37_79B9));
        v[i] = v[i].wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    }
    for round in 0..2 {
        for i in 0..3 {
            v[i] = v[i].wrapping_add(v[(i + 1) % 3].wrapping_mul(v[(i + 2) % 3]));
        }
        if round == 0 {
            v = v.map(|w| w ^ (w >> 16));
        }
    }
    f64::from(v[0] >> 8) / 16_777_216.0
}

/// The oracle of `hashed_threshold`: the share of blends no greater than this one, for two uniform values blended by
/// `t` (the area under x of the sum of two uniforms of widths `1 - t` and `t`).
fn uniform_blend(coarse: f64, fine: f64, t: f64) -> f64 {
    let x = coarse * (1.0 - t) + fine * t;
    let a = t.min(1.0 - t).max(0.0001);
    let area = |d: f64| if d > 0.0 { d * d / 2.0 } else { 0.0 };
    ((area(x) - area(x - a) - area(x - (1.0 - a)) + area(x - 1.0)) / (a * (1.0 - a))).clamp(0.000001, 1.0)
}

#[test]
fn the_hashed_threshold_is_a_hash_of_the_object_space_cell_and_uniform() {
    let mut points = Vec::new();
    for i in 0..12u32 {
        let at = |k: u32| (pcg3d_cell([i as f32, k as f32, 0.5], 0, 7) as f32 - 0.5) * 40.0;
        points.push([at(1), at(2), at(3)]);
    }
    // round coordinates and negative ones: a card at z = 0, a cube's faces
    points.extend([[0.0, 0.0, 0.0], [0.25, -0.5, 0.0], [-1.0, -1.0, 0.5], [0.123, 0.5, -0.5]]);
    for &p in &points {
        for (level, salt) in [(-2, 0), (0, 0), (7, 0), (7, 5), (10, 15)] {
            let got = eval("hashed_cell", &[v3(p), f(level as f32), u(salt)]);
            assert_eq!(got, [pcg3d_cell(p, level, salt)], "{p:?} level {level} salt {salt}: to the bit");
        }
    }
    for (coarse, fine) in [(0.1f32, 0.9f32), (0.5, 0.5), (0.02, 0.01), (0.97, 0.99), (0.0, 0.0)] {
        for blend in [0.0f32, 0.1, 0.5, 0.75, 0.999] {
            let got = eval("hashed_threshold", &[f(coarse), f(fine), f(blend)]);
            let want = uniform_blend(coarse.into(), fine.into(), blend.into());
            assert_close(&got, &[want], 2e-3, &format!("{coarse} and {fine} by {blend}"));
        }
    }
    // the values the shader's functions were just shown to give, over many cells: uniform at every blend, so a pixel
    // of alpha a stays with chance a (a tenth of them in each tenth, within 1%)
    for blend in [0.0, 0.3, 0.5, 0.9] {
        let mut tenths = [0u32; 10];
        let side = 200;
        for x in 0..side {
            for y in 0..side {
                let p = [x as f32 / 64.0, y as f32 / 64.0, 0.0];
                let h = uniform_blend(pcg3d_cell(p, 6, 0), pcg3d_cell([p[0] * 2.0, p[1] * 2.0, 0.0], 7, 0), blend);
                tenths[((h * 10.0) as usize).min(9)] += 1;
            }
        }
        for count in tenths {
            let share = f64::from(count) / f64::from(side * side);
            assert!((share - 0.1).abs() < 0.01, "blend {blend}: {tenths:?}");
        }
    }
}

#[test]
fn the_hash_holds_still_on_the_surface_and_across_a_levels_change() {
    // Within a cell the value is one value: what a pixel reads does not change as the surface moves under it by less
    // than a cell, or the object moves in the world (the position is the object's own).
    let p = [0.5f32, 0.25, 0.0];
    let near = [p[0] + 0.0005, p[1] - 0.0004, p[2]];
    let at = |p: [f32; 3], level: f32, salt: u32| eval("hashed_cell", &[v3(p), f(level), u(salt)])[0];
    assert_eq!(at(p, 7.0, 0), at(near, 7.0, 0));
    assert_ne!(at(p, 7.0, 0), at([p[0] + 1.0 / 128.0, p[1], p[2]], 7.0, 0), "the next cell");
    assert_ne!(at(p, 7.0, 0), at(p, 7.0, 1), "the view's dither index salts it");
    // the last bit of a flat card's interpolated coordinate does not choose its cell, at any level
    for z in [0.0f32, 0.5, 1.0] {
        for level in 0..12 {
            for off in [-6e-8f32, 6e-8] {
                assert_eq!(at([0.3, 0.2, z], level as f32, 0), at([0.3, 0.2, z + off], level as f32, 0), "z {z} level {level}");
            }
        }
    }
    // coming nearer, the blend's end at one level is its start at the next: no pop
    let levels = [at(p, 6.0, 0), at(p, 7.0, 0), at(p, 8.0, 0)].map(|x| x as f32);
    let end = eval("hashed_threshold", &[f(levels[0]), f(levels[1]), f(0.9999)]);
    let start = eval("hashed_threshold", &[f(levels[1]), f(levels[2]), f(0.0001)]);
    assert_close(&end, &start, 1e-3, "across a level");
}

#[test]
fn a_hashed_cutout_is_centred_on_the_cutoff() {
    // `render/hashedAlpha.ts`, `mycoHashedCut`: half the thresholds below the cutoff, half above; alpha 1 always
    // stays, alpha 0 never
    for cutoff in [0.1f32, 0.4, 0.5, 0.9] {
        let cut = |h: f32| eval("hashed_cut", &[f(h), f(cutoff)])[0];
        assert_close(&[cut(0.5)], &[cutoff.into()], 1e-6, "the middle");
        assert_close(&[cut(0.25)], &[f64::from(cutoff) / 2.0], 1e-6, "a quarter");
        assert_close(&[cut(0.75)], &[(1.0 + f64::from(cutoff)) / 2.0], 1e-6, "three quarters");
        let keeps = |alpha: f32, h: f32| eval("cutout_keeps", &[f(alpha), f(cut(h) as f32)]) == [1.0];
        for h in [0.000001f32, 0.3, 0.5, 0.8, 1.0] {
            assert!(keeps(1.0, h), "a solid pixel, {h}");
            assert!(!keeps(0.0, h), "an empty one, {h}");
            assert_eq!(keeps(cutoff, h), h <= 0.5, "one at the cutoff, {h}");
        }
    }
}

#[test]
fn a_back_face_of_a_two_sided_material_turns_its_normal_round() {
    // Babylon: pbrBlockNormalFinal 12 `normalW = select(-normalW, normalW, frontFacing)`.
    let n = [0.0f32, 0.6, 0.8];
    assert_close(
        &eval("two_sided_normal", &[v3(n), b(true)]),
        &[0.0, 0.6, 0.8],
        1e-7,
        "front",
    );
    assert_close(
        &eval("two_sided_normal", &[v3(n), b(false)]),
        &[0.0, -0.6, -0.8],
        1e-7,
        "back",
    );
}

#[test]
fn a_mesh_without_normals_takes_its_faces_normal() {
    // Babylon: pbrBlockNormalGeometric 5 `normalize(cross(dpdx(p), dpdy(p))) * vEyePosition.w`; w is -1 for a
    // left-handed scene that is not a mirror (scene.pure.js 401-403: `useRightHandedSystem === (mirror != null)`).
    let dp1 = [0.02, 0.0, 0.01];
    let dp2 = [-0.005, 0.0, 0.03];
    let want = scale(normalize(cross(dp1, dp2)), -1.0);
    let got = eval("face_normal", &[v3(to32(dp1)), v3(to32(dp2)), f(-1.0)]);
    assert_close(&got, &want, 1e-6, "face normal");
}

// ---------------------------------------------------------------------------------------------------------------------
// Albedo (location 4), reflectivity (location 3), cutout.

#[test]
fn the_albedo_texel_is_the_base_colour_less_its_reflectance() {
    // Babylon: pbrBlockAlbedoOpacity 29, 37 (`surfaceAlbedo = vAlbedoColor.rgb * albedoTexture.rgb`), then the legacy
    // energy conservation, pbrBlockReflectivity 93: `baseColor * (1 - dielectricF0 * reflectanceColour) * (1 - metal)`,
    // dielectricF0 = 0.04 (IOR 1.5) times the F0 factor (1), the reflectance colour white; pbrBlockPrePass 27 writes
    // `vec4f(surfaceAlbedo, writeGeometryInfo)`.
    let colour = [0.8f32, 0.6, 0.4, 1.0];
    let texel = [0.5f32, 1.0, 0.25, 1.0];
    let base = eval("surface_base_colour", &[v4(colour), v4(texel)]);
    let want_base = [0.8 * 0.5, 0.6 * 1.0, 0.4 * 0.25];
    assert_close(&base, &want_base, 1e-6, "base colour");
    // Without a texture the texel is 1: the material's colour.
    assert_close(
        &eval("surface_base_colour", &[v4(colour), v4([1.0; 4])]),
        &[0.8, 0.6, 0.4],
        1e-7,
        "untextured",
    );

    for metal in [0.0f64, 0.3, 1.0] {
        let want: Vec<f64> = want_base
            .iter()
            .map(|c| c * (1.0 - 0.04) * (1.0 - metal))
            .collect();
        let base32 = [base[0] as f32, base[1] as f32, base[2] as f32];
        let albedo = eval("surface_albedo", &[v3(base32), f(metal as f32), f(0.04)]);
        assert_close(&albedo, &want, 1e-6, "albedo");
        let texel = eval(
            "encode_albedo",
            &[
                v3([albedo[0] as f32, albedo[1] as f32, albedo[2] as f32]),
                f(1.0),
            ],
        );
        assert_close(
            &texel,
            &[want[0], want[1], want[2], 1.0],
            1e-6,
            "albedo texel",
        );
    }
}

#[test]
fn the_reflectivity_texel_is_f0_and_the_microsurface() {
    // Babylon: metal and roughness (pbrBlockReflectivity 60, 69, 77: times the map's blue and green), the microsurface
    // `saturate(1 - roughness)` (88, 156), F0 `mix(0.04 * white, baseColour, metal)` (112), and pbrBlockPrePass 88
    // `vec4f(specularEnvironmentR0, microSurface) * writeGeometryInfo`.
    let base = [0.9f32, 0.5, 0.2];
    for (metal, roughness, texel) in [
        (0.0f32, 0.5f32, [1.0f32; 4]),
        (1.0, 0.25, [1.0; 4]),
        (0.7, 0.9, [0.1, 0.5, 0.8, 1.0]),
        (0.5, 1.2, [1.0; 4]),
    ] {
        let want_metal = metal as f64 * texel[2] as f64;
        let want_roughness = roughness as f64 * texel[1] as f64;
        let mr = eval(
            "surface_metal_roughness",
            &[f(metal), f(roughness), v4(texel)],
        );
        assert_close(
            &mr,
            &[want_metal, want_roughness],
            1e-7,
            "metal and roughness",
        );

        let want_micro = (1.0 - want_roughness).clamp(0.0, 1.0);
        let micro = eval("surface_micro_surface", &[f(mr[1] as f32)]);
        assert_close(&micro, &[want_micro], 1e-6, "microsurface");

        let want_f0: Vec<f64> = base
            .iter()
            .map(|&c| 0.04 * (1.0 - want_metal) + c as f64 * want_metal)
            .collect();
        let f0 = eval("surface_f0", &[v3(base), f(mr[0] as f32), f(0.04)]);
        assert_close(&f0, &want_f0, 1e-6, "F0");

        let texel = eval(
            "encode_reflectivity",
            &[
                v3([f0[0] as f32, f0[1] as f32, f0[2] as f32]),
                f(micro[0] as f32),
                f(1.0),
            ],
        );
        assert_close(
            &texel,
            &[want_f0[0], want_f0[1], want_f0[2], want_micro],
            1e-6,
            "reflectivity texel",
        );
    }
}

#[test]
fn a_cutout_keeps_what_reaches_its_cutoff() {
    // Babylon: pbrBlockAlbedoOpacity 32 (`alpha *= albedoTexture.a`) and 72 (`if (alpha < ALPHATESTVALUE) discard`).
    let alpha = eval(
        "surface_alpha",
        &[v4([1.0, 1.0, 1.0, 0.8]), v4([0.2, 0.2, 0.2, 0.5])],
    );
    assert_close(&alpha, &[0.4], 1e-7, "alpha");
    for (alpha, cutoff, keeps) in [
        (0.39f32, 0.4f32, false),
        (0.4, 0.4, true),
        (0.41, 0.4, true),
        (0.0, 0.0, true),
        (1.0, 1.0, true),
        (0.99, 1.0, false),
    ] {
        let got = eval("cutout_keeps", &[f(alpha), f(cutoff)]);
        assert_eq!(
            got,
            [if keeps { 1.0 } else { 0.0 }],
            "alpha {alpha} at {cutoff}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Velocity (location 2) and the reactive value.

/// This frame's and the previous frame's clip positions of the local point `position`, as the vertex stage makes
/// them (`clip_position`), evaluated by the template.
fn clips(
    view_projection: &M4,
    world: &M4,
    prev_view_projection: &M4,
    prev_world: &M4,
    position: [f32; 3],
) -> (Vec<f64>, Vec<f64>) {
    let current = eval(
        "clip_position",
        &[m4(view_projection), m4(world), v3(position)],
    );
    let previous = eval(
        "clip_position",
        &[m4(prev_view_projection), m4(prev_world), v3(position)],
    );
    (current, previous)
}

fn velocity(
    current: &[f64],
    previous: &[f64],
    jitter: [f32; 2],
    prev_jitter: [f32; 2],
) -> Vec<f64> {
    let c = [
        current[0] as f32,
        current[1] as f32,
        current[2] as f32,
        current[3] as f32,
    ];
    let p = [
        previous[0] as f32,
        previous[1] as f32,
        previous[2] as f32,
        previous[3] as f32,
    ];
    eval(
        "linear_velocity",
        &[
            v4(c),
            v4(p),
            v4([jitter[0], jitter[1], prev_jitter[0], prev_jitter[1]]),
        ],
    )
}

#[test]
fn a_still_object_seen_by_a_still_camera_has_no_velocity_whatever_the_jitter() {
    // Babylon's clip positions hold no jitter (taaMaterialManager.js 80 adds it after them; temporalAA.ts 9), so
    // `0.5 * (previous - current)` (pbrBlockPrePass 23-24) is 0 for a still object and camera. The core's matrices hold
    // each frame's jitter: the template takes it out, so the answer is 0 here too.
    let projection = perspective_lh(60f64.to_radians(), 16.0 / 9.0, 0.1, 500.0);
    let view = invert_rigid(&trs(20f64.to_radians(), [1.0; 3], [0.0, 1.5, -6.0]));
    let world = trs(10f64.to_radians(), [1.0, 2.0, 1.0], [1.0, 0.0, 3.0]);
    let jitter = [0.0011f32, -0.0023];
    let prev_jitter = [-0.0031f32, 0.0007];
    let vp = mul(
        &jittered(&projection, [jitter[0] as f64, jitter[1] as f64]),
        &view,
    );
    let prev_vp = mul(
        &jittered(&projection, [prev_jitter[0] as f64, prev_jitter[1] as f64]),
        &view,
    );
    let (current, previous) = clips(&vp, &world, &prev_vp, &world, [0.3, 0.7, -0.2]);
    let got = velocity(&current, &previous, jitter, prev_jitter);
    assert_close(&got, &[0.0, 0.0], 1e-6, "still");
    // And without jitter, exactly.
    let vp = mul(&projection, &view);
    let (current, previous) = clips(&vp, &world, &vp, &world, [0.3, 0.7, -0.2]);
    assert_eq!(
        velocity(&current, &previous, [0.0; 2], [0.0; 2]),
        [0.0, 0.0]
    );
}

#[test]
fn a_moved_object_has_the_velocity_worked_by_hand() {
    // A 90-degree, square projection (x/w = x/z) and a camera at the origin looking down +Z. The object's origin was at
    // (0.5, 0, 10) and is now at (1, 0, 10): x/w went from 0.05 to 0.1, so the velocity is 0.5 * (0.05 - 0.1) =
    // -0.025 along x (Babylon's sign, pbrBlockPrePass 23-24: towards where it was), 0 along y. With jitter in both
    // frames, the same.
    let projection = perspective_lh(90f64.to_radians(), 1.0, 0.1, 100.0);
    let view = identity();
    let world = translation([1.0, 0.0, 10.0]);
    let prev_world = translation([0.5, 0.0, 10.0]);
    for (jitter, prev_jitter) in [
        ([0.0f32, 0.0], [0.0f32, 0.0]),
        ([0.002, -0.001], [-0.0015, 0.0025]),
    ] {
        let vp = mul(
            &jittered(&projection, [jitter[0] as f64, jitter[1] as f64]),
            &view,
        );
        let prev_vp = mul(
            &jittered(&projection, [prev_jitter[0] as f64, prev_jitter[1] as f64]),
            &view,
        );
        let (current, previous) = clips(&vp, &world, &prev_vp, &prev_world, [0.0, 0.0, 0.0]);
        let got = velocity(&current, &previous, jitter, prev_jitter);
        assert_close(&got, &[-0.025, 0.0], 1e-6, "moved object");
    }
}

#[test]
fn a_moved_camera_gives_a_still_object_velocity() {
    // The camera moved from x = -1 to x = 1 between the frames: a still point at (2, 1, 8) was at view x 3 and is at
    // view x 1. x/w: 3/8 then 1/8, y/w 1/8 both; velocity 0.5 * (3/8 - 1/8) = 0.125 along x, 0 along y.
    let projection = perspective_lh(90f64.to_radians(), 1.0, 0.1, 100.0);
    let view = translation([-1.0, 0.0, 0.0]);
    let prev_view = translation([1.0, 0.0, 0.0]);
    let world = translation([2.0, 1.0, 8.0]);
    let vp = mul(&projection, &view);
    let prev_vp = mul(&projection, &prev_view);
    let (current, previous) = clips(&vp, &world, &prev_vp, &world, [0.0, 0.0, 0.0]);
    let got = velocity(&current, &previous, [0.0; 2], [0.0; 2]);
    assert_close(&got, &[0.125, 0.0], 1e-6, "moved camera");
    // The oracle's own arithmetic agrees with the hand-worked value.
    let c = transform(&vp, [2.0, 1.0, 8.0, 1.0]);
    let p = transform(&prev_vp, [2.0, 1.0, 8.0, 1.0]);
    assert!((0.5 * (p[0] / p[3] - c[0] / c[3]) - 0.125).abs() < 1e-12);
}

#[test]
fn the_velocity_texel_carries_the_reactive_value_in_blue() {
    // Babylon: pbrBlockPrePass 24 `vec4f(velocity, 0.0, writeGeometryInfo)`, blue made `writeGeometryInfo * reactive` by
    // the engine (geometryFlags.ts 117).
    for reactive in [0.0f32, 0.35, 1.0] {
        let texel = eval(
            "encode_velocity",
            &[v2([-0.025, 0.125]), f(reactive), f(1.0)],
        );
        assert_close(
            &texel,
            &[-0.025, 0.125, reactive as f64, 1.0],
            1e-7,
            "velocity texel",
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The UV transform, vertex colour, the green-down normal map, the F0 factor.

/// Babylon's texture matrix for a texture with no rotation (`texture.pure.js`, `getTextureMatrix`'s default branch,
/// 482-487, from `_prepareRowForTextureGeneration`, 420-430, the rotation centre at its default 0.5), applied as the
/// vertex stage applies it (samplerVertexImplementation 3: `(matrix * vec4f(uv, 1, 0)).xy`). Written from those lines
/// with the rotation matrix the identity.
fn babylon_texture_uv(
    u_scale: f64,
    v_scale: f64,
    u_offset: f64,
    v_offset: f64,
    uv: [f64; 2],
) -> [f64; 2] {
    let centre = 0.5;
    let row = |x: f64, y: f64| {
        let x = x * u_scale - centre * u_scale;
        let y = y * v_scale - centre * v_scale;
        [
            x + centre * u_scale + u_offset,
            y + centre * v_scale + v_offset,
        ]
    };
    let t0 = row(0.0, 0.0);
    let t1 = row(1.0, 0.0);
    let t2 = row(0.0, 1.0);
    let t1 = [t1[0] - t0[0], t1[1] - t0[1]];
    let t2 = [t2[0] - t0[0], t2[1] - t0[1]];
    // Matrix.FromValues' rows t1, t2, t0: `vec4(uv, 1, 0)` times it is u * t1 + v * t2 + t0.
    [
        uv[0] * t1[0] + uv[1] * t2[0] + t0[0],
        uv[0] * t1[1] + uv[1] * t2[1] + t0[1],
    ]
}

#[test]
fn the_uv_is_tiled_and_offset_as_babylons_texture_matrix_does() {
    // A material tiled 3 by 2 and offset (0.25, -0.5) (`uScale`, `vScale`, `uOffset`, `vOffset`); a mirrored tiling;
    // the identity. No rotation: `turn` zero (none), or the cosine and sine of 0.
    for (transform, uv) in [
        ([3.0f32, 2.0, 0.25, -0.5], [0.3f32, 0.8]),
        ([3.0, 2.0, 0.25, -0.5], [1.7, -0.4]),
        ([-1.0, 4.0, 1.0, 0.125], [0.6, 0.35]),
        ([1.0, 1.0, 0.0, 0.0], [0.42, 0.13]),
    ] {
        let want = babylon_texture_uv(
            transform[0] as f64,
            transform[1] as f64,
            transform[2] as f64,
            transform[3] as f64,
            [uv[0] as f64, uv[1] as f64],
        );
        let got = eval("transform_uv", &[v2(uv), v4(transform), v2([0.0, 0.0])]);
        assert_close(&got, &want, 1e-6, "transformed uv");
        // a rotation of 0 is the unrotated UV bit for bit: `uv * scale + offset` in f32, as before the rotation
        let before = [
            (uv[0] * transform[0] + transform[2]) as f64,
            (uv[1] * transform[1] + transform[3]) as f64,
        ];
        assert_eq!(got, before, "no rotation");
        let turned_by_zero = eval("transform_uv", &[v2(uv), v4(transform), v2([1.0, 0.0])]);
        assert_eq!(turned_by_zero, before, "a rotation of 0");
    }
    // The column's zero (a row the host has not given it) reads as scale 1, offset 0: the UV as it was.
    let got = eval(
        "transform_uv",
        &[v2([0.42, 0.13]), v4([0.0; 4]), v2([0.0, 0.0])],
    );
    assert_close(
        &got,
        &[0.42f32 as f64, 0.13f32 as f64],
        1e-7,
        "zero transform",
    );
}

/// A 4 × 4 matrix in Babylon's layout (`m[row * 4 + column]`, a row vector times it), and its product `a × b`.
fn babylon_multiply(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0; 16];
    for row in 0..4 {
        for column in 0..4 {
            out[row * 4 + column] = (0..4).map(|k| a[row * 4 + k] * b[k * 4 + column]).sum();
        }
    }
    out
}

/// Babylon's texture matrix for a texture the engine gives a live transform (`babylon/liveTextureTransforms.ts`:
/// `homogeneousRotationInUVTransform`, the rotation centres 0): `getTextureMatrix`'s homogeneous branch
/// (texture.pure.js 468-479): `RotationYawPitchRoll(vAng 0, uAng 0, wAng)` (a quaternion of a roll about Z, made a
/// matrix), between the translations by minus and plus the centre, then `Scaling(uScale, vScale, 0)`, then
/// `Translation(uOffset, vOffset, 0)`, the translation row copied to row 2; applied as the vertex stage applies it
/// (samplerVertexImplementation 3: `(matrix * vec4f(uv, 1, 0)).xy`, which with the matrix's rows uploaded as WGSL's
/// columns is the row vector `(u, v, 1, 0)` times Babylon's matrix).
fn babylon_rotated_texture_uv(w_ang: f64, transform: [f64; 4], uv: [f64; 2]) -> [f64; 2] {
    let identity = |m: &mut [f64; 16]| {
        for i in 0..4 {
            m[i * 5] = 1.0;
        }
    };
    // the quaternion of a roll (x 0, y 0, z sin(w/2), w cos(w/2)) as Babylon's `Matrix.FromQuaternionToRef`
    let (z, w) = ((w_ang / 2.0).sin(), (w_ang / 2.0).cos());
    let mut rotation = [0.0; 16];
    identity(&mut rotation);
    rotation[0] = 1.0 - 2.0 * z * z;
    rotation[1] = 2.0 * z * w;
    rotation[4] = -2.0 * z * w;
    rotation[5] = 1.0 - 2.0 * z * z;
    let mut centre_out = [0.0; 16];
    identity(&mut centre_out);
    let centre_back = centre_out; // the centres are 0: translations by nothing
    let mut scaling = [0.0; 16];
    scaling[0] = transform[0];
    scaling[5] = transform[1];
    scaling[15] = 1.0;
    let mut translation = [0.0; 16];
    identity(&mut translation);
    translation[12] = transform[2];
    translation[13] = transform[3];
    let mut m = babylon_multiply(&centre_out, &rotation);
    m = babylon_multiply(&m, &centre_back);
    m = babylon_multiply(&m, &scaling);
    m = babylon_multiply(&m, &translation);
    let (m12, m13, m14) = (m[12], m[13], m[14]);
    m[8] = m12;
    m[9] = m13;
    m[10] = m14;
    m[11] = 1.0;
    let row = [uv[0], uv[1], 1.0, 0.0];
    [
        (0..4).map(|k| row[k] * m[k * 4]).sum(),
        (0..4).map(|k| row[k] * m[k * 4 + 1]).sum(),
    ]
}

#[test]
fn a_rotated_uv_is_babylons_texture_matrix_of_wang_with_the_centre_at_the_origin() {
    // A model surface's animated transform (`frame/materialRows.ts`): Babylon's `wAng` and the scale and offsets the
    // host writes for it (`babylon/textureTransform.ts`'s `babylonUv`: rotation 0.6 rad, scale (2, 3), offset
    // (0.1, 0.2) in the file's space).
    let (rotation, sx, sy, ox, oy) = (0.6f64, 2.0f64, 3.0f64, 0.1f64, 0.2f64);
    let transform = [
        sx,
        sy,
        sx * rotation.sin() + ox,
        1.0 - sy * rotation.cos() - oy,
    ];
    let turn = [rotation.cos() as f32, rotation.sin() as f32];
    for (w_ang, transform, uv) in [
        (rotation, transform, [0.3, 0.8]),
        (rotation, transform, [1.7, -0.4]),
        (-1.2, [1.0, 1.0, 0.0, 0.0], [0.6, 0.35]),
        (
            core::f64::consts::FRAC_PI_2,
            [1.5, 0.5, 0.25, -0.75],
            [0.2, 0.9],
        ),
    ] {
        let want = babylon_rotated_texture_uv(w_ang, transform, uv);
        let turn = if w_ang == rotation {
            turn
        } else {
            [w_ang.cos() as f32, w_ang.sin() as f32]
        };
        let got = eval(
            "transform_uv",
            &[
                v2([uv[0] as f32, uv[1] as f32]),
                v4(transform.map(|x| x as f32)),
                v2(turn),
            ],
        );
        assert_close(&got, &want, 2e-6, "rotated uv");
    }
}

#[test]
fn a_vertex_colour_multiplies_the_base_colour() {
    // Babylon: pbrBlockAlbedoOpacity 44-45 `surfaceAlbedo *= vColor.rgb` (no decode: the colour is linear);
    // vertexColorMixing 7 keeps vColor's alpha 1 without VERTEXALPHA, so the alpha is not touched.
    let base = [0.8f32, 0.6, 0.4];
    let colour = [0.5f32, 0.25, 1.0, 0.3];
    let got = eval("vertex_coloured", &[v3(base), v4(colour)]);
    assert_close(&got, &[0.8 * 0.5, 0.6 * 0.25, 0.4], 1e-6, "vertex coloured");
}

#[test]
fn a_green_down_normal_map_tilts_the_other_way_along_v() {
    // DirectX's convention stores the tangent-space y negated: `green_up` turns the texel's green round, so the normal
    // it gives is the one the same map stored green-up gives, `y` negated (`g * 2 - 1` -> `-(g * 2 - 1)`).
    let texel = [0.6f32, 0.8, 0.9];
    let got = eval("green_up", &[v3(texel)]);
    assert_close(
        &got,
        &[0.6f32 as f64, 1.0 - 0.8f32 as f64, 0.9f32 as f64],
        1e-7,
        "green up",
    );
    let y = |g: f64| g * 2.0 - 1.0;
    assert!((y(got[1]) + y(texel[1] as f64)).abs() < 1e-6);
    // Through the cotangent frame: a green-down texel leaning to -v tilts the normal as a green-up one leaning to +v.
    let normal = [0.0, 1.0, 0.0];
    let dp1 = [0.02f32, 0.0, 0.01];
    let dp2 = [-0.005f32, 0.0, 0.03];
    let duv1 = [0.0083f32, 0.0033];
    let duv2 = [-0.0075f32, 0.01];
    let perturbed = |texel: [f32; 3]| {
        eval(
            "perturb_normal",
            &[
                v3(normal),
                v3(texel),
                f(1.0),
                v3(dp1),
                v3(dp2),
                v2(duv1),
                v2(duv2),
                v2([-1.0, -1.0]),
            ],
        )
    };
    let down = [0.5f32, 0.3, 0.9];
    let flipped = eval("green_up", &[v3(down)]);
    let from_down = perturbed([flipped[0] as f32, flipped[1] as f32, flipped[2] as f32]);
    let from_up = perturbed([0.5, 0.7, 0.9]);
    assert_close(&from_down, &from_up, 1e-6, "green down read as green up");
    // And not as the texel read without the turn.
    let unturned = perturbed(down);
    assert!((unturned[0] - from_up[0]).abs() + (unturned[2] - from_up[2]).abs() > 1e-3);
}

#[test]
fn the_dielectric_f0_follows_the_materials_f0_factor() {
    // Babylon: the dielectric F0 is 0.04 (IOR 1.5) times `metallicF0Factor`, the material's specular intensity
    // (builtinMaterials.ts 115; pbrBaseMaterial.pure.js 1653-1662); skin's 0.7 gives 0.028. F0 (pbrBlockReflectivity
    // 112) and the albedo (93) take it.
    let factor = 0.7f64;
    let dielectric = render_shader::geometry::MaterialValues::dielectric_f0_of(factor as f32);
    assert_close(
        &[dielectric as f64],
        &[0.04 * factor],
        1e-6,
        "dielectric F0",
    );
    let base = [0.9f32, 0.5, 0.2];
    let metal = 0.25f64;
    let want_f0: Vec<f64> = base
        .iter()
        .map(|&c| 0.04 * factor * (1.0 - metal) + c as f64 * metal)
        .collect();
    let f0 = eval("surface_f0", &[v3(base), f(metal as f32), f(dielectric)]);
    assert_close(&f0, &want_f0, 1e-6, "F0 with the factor");
    let want_albedo: Vec<f64> = base
        .iter()
        .map(|&c| c as f64 * (1.0 - 0.04 * factor) * (1.0 - metal))
        .collect();
    let albedo = eval(
        "surface_albedo",
        &[v3(base), f(metal as f32), f(dielectric)],
    );
    assert_close(&albedo, &want_albedo, 1e-6, "albedo with the factor");
    // The reflectance at grazing angles is the factor itself, of metal and dielectric alike (`specularWeight`,
    // pbrBlockReflectivity 110 and its `colorReflectanceF90`): exactly 1 for a basic material, and nothing at all for
    // an authored specular intensity of 0, whose F0 is 0 too.
    for factor in [0.0f32, 0.5, 0.7, 1.0, 2.0] {
        let dielectric = render_shader::geometry::MaterialValues::dielectric_f0_of(factor);
        let f90 = eval("surface_f90", &[f(dielectric)]);
        assert_close(&f90, &[factor as f64; 3], 1e-6, "F90 with the factor");
        if factor == 0.0 || factor == 1.0 {
            assert_eq!(f90, [factor as f64; 3], "F90 of a factor of {factor}, exactly");
        }
    }
}
