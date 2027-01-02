//! The decals' WGSL (task D15a; `native/render/shaders/kinds/decals_{draw,resolve,unpack}.wgsl`) run with naga's
//! constant evaluator (`kernel_eval/mod.rs`). The packed texel is held to its TypeScript twin, `decalPacking.ts`,
//! through the cases `src/engine/render/core/frame/decalPackingCases.test.ts` writes from it; the boxes' corners to
//! what a rasteriser makes of them; the fades, the planes a pixel adds, the patched targets and the surface under a
//! decal to the formulas of `src/engine/render/babylon/{decals,decalBuffer,decalSurface}.ts`, written out below.
//!
//! The template a registered shader's decals are drawn with (task K83; `decals_graph.wgsl`) is run as it is composed
//! with no shader's code: its opacities against the planes of the built-in decal, and its normal in the world.
//!
//! Not run: the entry points, which read textures.

mod kernel_eval;

use kernel_eval::{agree, cases, word, Evaluator};
use render_shader::decals::{DECALS, DEFINES};
use render_shader::frame::{Request, Shaders};
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;

const DRAW: &str = include_str!("../../../shaders/kinds/decals_draw.wgsl");
const RESOLVE: &str = include_str!("../../../shaders/kinds/decals_resolve.wgsl");
const UNPACK: &str = include_str!("../../../shaders/lighting/decals.wgsl");

/// [`DRAW`] with `smoothstep` and `mix` written out, which naga's evaluator does not have: the specification's
/// formulas, declared in the module under the built-ins' names (`mix` of vectors under one of its own).
fn draw_module() -> Evaluator {
    evaluator(DRAW)
}

/// The template of a registered shader's decals, composed with no code in its slots.
fn graph_text() -> String {
    let request = Request { template: &DECALS, defines: &DEFINES, hooks: &Hooks::NONE, key: &ShaderKey::new(0) };
    Shaders::BUILTIN.compose(&request).unwrap_or_else(|why| panic!("{why}")).into_text()
}

fn evaluator(text: &str) -> Evaluator {
    let text = text.replace("mix(vec3f(", "mix_vectors(vec3f(");
    Evaluator::new(&format!(
        "{text}
fn smoothstep(low: f32, high: f32, x: f32) -> f32 {{
    let t = clamp((x - low) / (high - low), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}}
fn mix(a: f32, b: f32, t: f32) -> f32 {{
    return a * (1.0 - t) + b * t;
}}
fn mix_vectors(a: vec3f, b: vec3f, t: f32) -> vec3f {{
    return a * (1.0 - t) + b * t;
}}
"
    ))
}

fn call(module: &mut Evaluator, name: &str, arguments: &[f32]) -> Vec<f32> {
    let words: Vec<u32> = arguments.iter().map(|v| v.to_bits()).collect();
    floats(module, name, &words)
}

fn floats(module: &mut Evaluator, name: &str, words: &[u32]) -> Vec<f32> {
    module.call(name, words).into_iter().map(|v| f32::from_bits(word(v))).collect()
}

fn near(got: &[f32], want: &[f32], within: f32, what: &str) {
    assert_eq!(got.len(), want.len(), "{what}");
    for (g, w) in got.iter().zip(want) {
        assert!((g - w).abs() <= within, "{what}: {got:?}, not {want:?}");
    }
}

#[test]
fn the_packed_texel_is_written_and_read_as_the_typescript_twin_does() {
    let text = format!("{RESOLVE}\n{UNPACK}");
    let cases = cases(include_str!("decals_cases.txt"));
    // the words exactly; the read values within a few millionths (the twin works in doubles)
    let tally = agree(&text, &cases, |_| (0.0, 4e-6));
    assert_eq!(tally.len(), 5);
    assert!(tally.values().all(|&asked| asked == 43), "{tally:?}");
}

/// The text of `fn name` in `source`, from its `fn` to the brace that ends it at the start of a line.
fn function<'a>(source: &'a str, name: &str) -> &'a str {
    let start = source.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no {name}"));
    let end = source[start..].find("\n}\n").expect("its end") + 3;
    &source[start..start + end]
}

#[test]
fn the_functions_shared_with_the_geometry_template_are_its_own() {
    let geometry = include_str!("../../../shaders/geometry.wgsl");
    for name in ["transform_uv", "perturb_normal"] {
        assert_eq!(function(DRAW, name), function(geometry, name), "{name}");
    }
}

#[test]
fn the_structs_are_the_records_the_core_writes() {
    // `render-core/src/passes/kinds/decals/{record,plan}.rs`: offsets in bytes, and the whole size
    let view = [("view_projection", 0), ("view", 64), ("inverse_view", 128), ("kind", 192), ("bias", 208)];
    let module = naga::front::wgsl::parse_str(DRAW).expect("the module");
    let of = |module: &naga::Module, name: &str| {
        let (_, ty) = module.types.iter().find(|(_, ty)| ty.name.as_deref() == Some(name)).expect("a struct");
        let naga::TypeInner::Struct { members, span } = &ty.inner else {
            panic!("{name} is no struct")
        };
        let places: Vec<(String, u32)> =
            members.iter().map(|m| (m.name.clone().unwrap(), m.offset)).filter(|(m, _)| !m.starts_with("pad")).collect();
        (places, *span)
    };
    let named = |places: &[(&str, u32)]| places.iter().map(|&(n, o)| (n.to_string(), o)).collect::<Vec<_>>();
    assert_eq!(of(&module, "DecalView"), (named(&view), 224));
    let resolve = naga::front::wgsl::parse_str(RESOLVE).expect("the module");
    assert_eq!(of(&resolve, "DecalView"), (named(&view[..4]), 208), "as much as it reads");
    let decal = [
        ("world", 0),
        ("to_box_x", 64),
        ("to_box_y", 80),
        ("to_box_z", 96),
        ("colour", 112),
        ("uv", 128),
        ("angle", 144),
        ("edge", 160),
        ("flags", 176),
    ];
    assert_eq!(of(&module, "Decal"), (named(&decal), 192));
    assert_eq!(of(&module, "Shown"), (named(&[("decal", 0), ("fade", 4)]), 8));
    let graph = naga::front::wgsl::parse_str(&graph_text()).expect("the module");
    let view = [
        ("view_projection", 0),
        ("view", 64),
        ("inverse_x", 128),
        ("inverse_y", 144),
        ("inverse_z", 160),
        ("eye", 176),
        ("orthographic", 192),
        ("time", 196),
        ("size", 200),
        ("mip_bias", 208),
    ];
    assert_eq!(of(&graph, "GraphView"), (named(&view), 224), "the same record");
    let material = [("base_colour", 0), ("emissive", 16), ("surface", 32), ("extra", 48), ("uv_transform", 64), ("maps", 80)];
    assert_eq!(of(&module, "DecalMaterial"), (named(&material), 96));
}

// --- The boxes ----------------------------------------------------------------------------------------------------

type Matrix = [f32; 16];

fn point(m: &Matrix, p: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|r| m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r])
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|i| a[i] - b[i])
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A camera at `eye` that looks at `at`: world to clip, left-handed, x right and y up on the screen, depth 0 to 1.
fn camera(eye: [f32; 3], at: [f32; 3]) -> Matrix {
    let unit = |v: [f32; 3]| v.map(|x| x / dot(v, v).sqrt());
    let z = unit(sub(at, eye));
    let x = unit(cross([0.0, 1.0, 0.0], z));
    let y = cross(z, x);
    let (near, far) = (0.1, 100.0);
    let depth = far / (far - near);
    let mut m = [0.0; 16];
    for c in 0..3 {
        m[4 * c] = x[c];
        m[4 * c + 1] = y[c];
        m[4 * c + 2] = z[c] * depth;
        m[4 * c + 3] = z[c];
    }
    m[12] = -dot(x, eye);
    m[13] = -dot(y, eye);
    m[14] = -dot(z, eye) * depth - near * depth;
    m[15] = -dot(z, eye);
    m
}

#[test]
fn a_boxs_far_faces_alone_are_drawn_whatever_its_matrix_and_wherever_the_camera_is() {
    let mut module = draw_module();
    let plain = [2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0, 1.0, 0.5, 4.0, 1.0];
    let mirrored = [-2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0, 1.0, 0.5, 4.0, 1.0];
    let skewed = [2.0, 0.3, 0.0, 0.0, 0.7, 1.0, -0.4, 0.0, 0.2, 0.5, 3.0, 0.0, 1.0, 0.5, 4.0, 1.0];
    let skewed_mirrored = [2.0, 0.3, 0.0, 0.0, -0.7, -1.0, 0.4, 0.0, 0.2, 0.5, 3.0, 0.0, 1.0, 0.5, 4.0, 1.0];
    let eyes = [[6.0, 5.0, -4.0], [-5.0, -3.0, 9.0], [1.1, 0.6, 3.9]]; // the last is inside
    for (name, world, mirrors) in [
        ("plain", plain, false),
        ("mirrored", mirrored, true),
        ("skewed", skewed, false),
        ("skewed and mirrored", skewed_mirrored, true),
    ] {
        let centre = point(&world, [0.0; 3]);
        for (e, eye) in eyes.into_iter().enumerate() {
            let inside = e == 2;
            let clip = camera(eye, if inside { sub(eye, [0.3, -0.2, -1.0]) } else { centre });
            let (mut drawn_faces, mut far_faces) = (Vec::new(), Vec::new());
            for face in 0..12u32 {
                let corners: [[f32; 3]; 3] = std::array::from_fn(|k| {
                    let got = floats(&mut module, "box_corner", &[face * 3 + k as u32, u32::from(mirrors)]);
                    point(&world, [got[0], got[1], got[2]])
                });
                // away from the box's middle, then whether the eye is on the inner side
                let mut out = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
                if dot(out, sub(corners[0], centre)) < 0.0 {
                    out = out.map(|v| -v);
                }
                if dot(out, sub(corners[0], eye)) > 0.0 {
                    far_faces.push(face);
                }
                let mut words: Vec<f32> = clip.to_vec();
                let at: [Vec<f32>; 3] = corners.map(|corner| {
                    words.truncate(16);
                    words.extend(corner);
                    call(&mut module, "box_position", &words)
                });
                for p in &at {
                    assert_eq!(p[2], 0.5 * p[3], "a depth between the planes");
                }
                // The turn a rasteriser sees, by the homogeneous determinant, which holds for corners behind the eye
                // too: above 0 counter-clockwise on a screen whose y is up. The pipeline calls clockwise the front,
                // and culls it.
                let row = |p: &Vec<f32>| [p[0], p[1], p[3]];
                if dot(row(&at[0]), cross(row(&at[1]), row(&at[2]))) > 0.0 {
                    drawn_faces.push(face);
                }
            }
            assert_eq!(drawn_faces, far_faces, "{name}, eye {eye:?}");
            assert_eq!(far_faces.len() == 12, inside, "{name}, eye {eye:?}: {far_faces:?}");
        }
    }
}

#[test]
fn a_boxs_corners_are_the_unit_cubes_two_triangles_a_face() {
    let mut module = draw_module();
    for face in 0..6u32 {
        let mut area = 0.0;
        for triangle in 0..2 {
            let c: [[f32; 3]; 3] = std::array::from_fn(|k| {
                let got = floats(&mut module, "box_corner", &[face * 6 + triangle * 3 + k as u32, 0]);
                [got[0], got[1], got[2]]
            });
            assert!(c.iter().flatten().all(|v| v.abs() == 0.5), "{c:?}");
            let n = cross(sub(c[1], c[0]), sub(c[2], c[0]));
            let axis = (face % 3) as usize;
            let side = if face < 3 { 0.5 } else { -0.5 };
            assert!(c.iter().all(|p| p[axis] == side), "face {face}: {c:?}");
            assert!(n[axis] * side > 0.0, "face {face} turns the other way: {c:?}");
            area += dot(n, n).sqrt() / 2.0;
        }
        assert_eq!(area, 1.0, "face {face}");
    }
}

#[test]
fn the_surface_behind_a_pixel_is_on_its_ray_at_its_depth() {
    let mut module = draw_module();
    let mut at = |p: [f32; 3], depth: f32, orthographic: u32| {
        let words = [p[0].to_bits(), p[1].to_bits(), p[2].to_bits(), depth.to_bits(), orthographic];
        floats(&mut module, "surface_view", &words)
    };
    near(&at([2.0, -1.0, 8.0], 4.0, 0), &[1.0, -0.5, 4.0], 1e-6, "perspective: along the ray");
    near(&at([2.0, -1.0, 8.0], 4.0, 1), &[2.0, -1.0, 4.0], 1e-6, "orthographic: straight in");
}

// --- The fades ----------------------------------------------------------------------------------------------------

fn smoothstep(low: f32, high: f32, x: f32) -> f32 {
    let t = ((x - low) / (high - low)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// `decals.ts`' `mycoDecalHash`, `mycoDecalNoise` and `mycoDecalEdge`.
fn edge(t: f32, band: f32, along: f32) -> f32 {
    if band < 1e-4 {
        return 1.0;
    }
    let hash = |i: f32| {
        let v = (i * 12.9898).sin() * 43758.5453;
        v - v.floor()
    };
    let noise = |x: f32| {
        let (i, f) = (x.floor(), x - x.floor());
        let f = f * f * (3.0 - 2.0 * f);
        hash(i) * (1.0 - f) + hash(i + 1.0) * f
    };
    let n = 0.65 * noise(along) + 0.35 * noise(along * 2.7 + 5.3);
    smoothstep(0.0, band, t * (1.0 + n))
}

#[test]
fn a_decal_fades_with_the_angle_and_at_its_edges_as_babylons_does() {
    let mut module = draw_module();
    let mut fade = |at: [f32; 2], uv: [f32; 2], facing: f32, angle: [f32; 2], edges: [f32; 3]| {
        let mut words = vec![at[0], at[1], uv[0], uv[1], facing, angle[0], angle[1]];
        words.extend(edges);
        call(&mut module, "decal_fade", &words)[0]
    };
    let (angle, hard) = ([0.8, 0.3], [0.0; 3]);
    assert_eq!(fade([0.4, -0.4], [0.9, 0.1], 0.9, angle, hard), 1.0, "square on, hard edges");
    assert_eq!(fade([0.0, 0.0], [0.5, 0.5], 0.3, angle, hard), 0.0, "past the angle");
    near(&[fade([0.0, 0.0], [0.5, 0.5], 0.55, angle, hard)], &[0.5], 1e-6, "half way through it");
    // each edge has its own band, and the noise along it
    let soft = [0.2, 0.3, 0.4];
    let mut some = 0;
    for x in [-0.49f32, -0.4, 0.0, 0.37, 0.48] {
        for y in [-0.48f32, -0.3, 0.1, 0.33, 0.49] {
            let uv = [(x + 0.5) * 2.0 + 0.1, (y + 0.5) * 3.0 - 0.7];
            let t = [x + 0.5, y + 0.5];
            let want = smoothstep(angle[1], angle[0], 0.7)
                * edge(t[0], soft[0], uv[1] * 5.0)
                * edge(1.0 - t[0], soft[0], uv[1] * 5.0 + 17.0)
                * edge(t[1], soft[1], uv[0] * 5.0)
                * edge(1.0 - t[1], soft[2], uv[0] * 5.0 + 31.0);
            // the hash multiplies a sine's last bits by 43,758
            near(&[fade([x, y], uv, 0.7, angle, soft)], &[want], 6e-3, &format!("at {x}, {y}"));
            some += usize::from(want > 0.01 && want < 0.5);
        }
    }
    assert!(some >= 5, "points inside the bands");
}

// --- The planes ---------------------------------------------------------------------------------------------------

/// `dbufferOutputs`: what a pixel gives the four planes, one after another.
fn planes(module: &mut Evaluator, flags: u32, strength: f32, share: f32) -> Vec<f32> {
    let mut words = vec![flags];
    words.extend([strength, 0.8, 0.4, 0.2, 0.6, 0.0, -0.8, share, 1.0, 0.9, 0.3].map(f32::to_bits));
    floats(module, "decal_out", &words)
}

#[test]
fn a_pixel_gives_each_plane_what_the_decal_affects() {
    let mut module = draw_module();
    let a = 0.5;
    let whole = [
        [0.8 * a, 0.4 * a, 0.2 * a, a],
        [0.8 * a * 0.6, 0.5 * a * 0.6, 0.1 * a * 0.6, a * 0.6],
        [1.0 * a, 0.9 * a, 0.3 * a, a],
        [1.0; 4],
    ];
    near(&planes(&mut module, 7, a, 0.6), &whole.concat(), 1e-6, "all of it");
    for (bit, plane) in [(1, 0), (2, 1), (4, 2)] {
        let mut want = [[0.0; 4], [0.0; 4], [0.0; 4], [1.0; 4]];
        want[plane] = whole[plane];
        near(&planes(&mut module, bit, a, 0.6), &want.concat(), 1e-6, &format!("bit {bit} alone"));
    }
    // no normal map: the normal plane is left as it was, though the decal affects normals
    near(&planes(&mut module, 7, a, 0.0)[4..8], &[0.0; 4], 0.0, "no normal of its own");
    let multiplied = [[0.0; 4], [0.0; 4], [0.0; 4], [0.9, 0.7, 0.6, 1.0]];
    near(&planes(&mut module, 8, a, 0.6), &multiplied.concat(), 1e-6, "multiply");
}

/// `graph_out`: [`planes`]' pixel, by a shader with opacities of its own.
fn graph_planes(module: &mut Evaluator, flags: u32, strength: f32, share: f32, opacity: [f32; 3]) -> Vec<f32> {
    let mut words = vec![flags];
    words.extend([strength, 0.8, 0.4, 0.2, 0.6, 0.0, -0.8, share, 1.0, 0.9, 0.3].map(f32::to_bits));
    words.extend(opacity.map(f32::to_bits));
    floats(module, "graph_out", &words)
}

#[test]
fn a_shaders_opacities_each_weaken_their_own_plane_and_the_rest_is_the_built_in_decals() {
    let (mut built_in, mut graph) = (draw_module(), evaluator(&graph_text()));
    for flags in [7, 1, 2, 4, 3, 8] {
        for (strength, share) in [(0.5, 0.6), (1.0, 0.0), (1.0, 1.0)] {
            let whole = planes(&mut built_in, flags, strength, share);
            let of = |graph: &mut Evaluator, opacity| graph_planes(graph, flags, strength, share, opacity);
            assert_eq!(of(&mut graph, [1.0; 3]), whole, "flags {flags}: nothing held back");
            for at in 0..3 {
                let mut opacity = [1.0; 3];
                opacity[at] = 0.25;
                let mut want = whole.clone();
                // premultiplied: the plane's colour and its share alike
                want[at * 4..at * 4 + 4].iter_mut().for_each(|v| *v *= 0.25);
                if at == 0 && flags == 8 {
                    // a multiply decal's product is its base colour's: as much nearer to 1
                    want[12..15].iter_mut().for_each(|v| *v = 1.0 - (1.0 - *v) * 0.25);
                }
                near(&of(&mut graph, opacity), &want, 1e-6, &format!("flags {flags}, opacity {at}"));
            }
            let none = of(&mut graph, [0.0; 3]);
            assert_eq!(none, [&[0.0; 12][..], &[1.0; 4]].concat(), "flags {flags}: a decal that shows nothing");
        }
    }
}

#[test]
fn a_shaders_decal_reads_the_surfaces_normal_in_the_world() {
    let mut module = evaluator(&graph_text());
    // the camera looks along -X: its right is Z, its up Y
    let turn = [0.0, 0.0, 1.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0];
    let mut of = |normal: [f32; 3]| call(&mut module, "graph_normal_w", &[&turn[..], &normal].concat());
    near(&of([1.0, 0.0, 0.0]), &[0.0, 0.0, 1.0], 1e-6, "right");
    near(&of([0.0, 0.0, -2.0]), &[1.0, 0.0, 0.0], 1e-6, "to the eye, and unit length");
    assert_eq!(of([0.0; 3]), [0.0; 3], "no surface");
}

#[test]
fn an_opaque_material_covers_its_box_and_red_is_occlusion_only_where_the_decal_says_so() {
    let mut module = draw_module();
    near(&call(&mut module, "decal_coverage", &[0.5, 0.25, 0.0, 0.5]), &[0.0625], 1e-7, "read from the texture");
    near(&call(&mut module, "decal_coverage", &[1.0, 0.25, 1.0, 0.5]), &[0.5], 1e-7, "an opaque material");
    let mut factors = |flags: u32| {
        let mut words = vec![flags];
        words.extend([0.5f32, 0.8, 0.3, 0.5, 0.6].map(f32::to_bits));
        floats(&mut module, "decal_factors", &words)
    };
    // glTF's channels: roughness in green, metal in blue; `useAmbientOcclusionFromMetallicTextureRed`
    near(&factors(7), &[0.3, 1.0, 0.4], 1e-6, "a material asset's map");
    near(&factors(7 | 32), &[0.3, 0.3, 0.4], 1e-6, "the built-in material's mask map");
}

/// A decal's planes over the cleared ones: `out` of a pixel, blended (`PLANES` of the kind).
fn blended(out: &[f32]) -> [f32; 16] {
    let clear = [0.0f32, 0.0, 0.0, 1.0];
    std::array::from_fn(|i| {
        let (plane, channel) = (i / 4, i % 4);
        let alpha = out[plane * 4 + 3];
        match (plane, channel) {
            (3, 3) => 1.0,
            (3, _) => out[i],
            (_, 3) => clear[3] * (1.0 - alpha),
            _ => out[i] + clear[channel] * (1.0 - alpha),
        }
    })
}

const VIEW_FROM_WORLD: Matrix = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 3.0, -2.0, 5.0, 1.0];

#[test]
fn the_patched_targets_are_the_geometry_passs_where_no_decal_is() {
    let mut module = Evaluator::new(RESOLVE);
    let clear = [0.0, 0.0, 0.0, 1.0];
    let texel = [0.3, -0.2, 0.93, 1.0];
    let normal = call(&mut module, "patch_normal", &[&texel[..], &clear, &VIEW_FROM_WORLD].concat());
    assert_eq!(normal, texel, "bit for bit, its flags too");
    let texel = [0.04, 0.5, 0.9, 0.7];
    let reflectivity = call(&mut module, "patch_reflectivity", &[texel, clear, clear].concat());
    near(&reflectivity, &texel, 1e-7, "reflectivity");
    let albedo = call(&mut module, "patch_albedo", &[texel, clear, [1.0; 4]].concat());
    assert_eq!(albedo, texel);
}

#[test]
fn a_decal_that_covers_a_pixel_gives_the_patched_targets_its_own_values() {
    let mut draw = draw_module();
    let mut module = Evaluator::new(RESOLVE);
    // whole, metal 1, roughness 0.3, normal (0.6, 0, -0.8) in the world
    let p = blended(&planes(&mut draw, 7, 1.0, 1.0));
    let (d0, d1, d2, d3) = (&p[0..4], &p[4..8], &p[8..12], &p[12..16]);
    let normal = call(&mut module, "patch_normal", &[&[0.0, 1.0, 0.0, 3.0], d1, &VIEW_FROM_WORLD].concat());
    near(&normal, &[0.8, 0.0, 0.6, 3.0], 1e-6, "the decal's normal in the view, the surface's flags");
    let reflectivity = call(&mut module, "patch_reflectivity", &[&[0.1, 0.1, 0.1, 0.2], d0, d2].concat());
    near(&reflectivity, &[0.8, 0.4, 0.2, 0.7], 1e-6, "a metal's F0 is its albedo; glossiness");
    let albedo = call(&mut module, "patch_albedo", &[&[0.5, 0.5, 0.5, 1.0], d0, d3].concat());
    near(&albedo, &[0.8, 0.4, 0.2, 1.0], 1e-6, "albedo");
    // half of one that is no metal: 0.04 for its half
    let half = [0.0, 0.45, 0.15, 0.5];
    let mixed = call(&mut module, "patch_reflectivity", &[&[0.2, 0.2, 0.2, 0.6][..], &[0.4, 0.2, 0.1, 0.5], &half].concat());
    near(&mixed, &[0.12, 0.12, 0.12, 0.65], 1e-6, "half a dielectric");
}

#[test]
fn a_surface_under_a_decal_is_mixed_as_babylons_material_mixes_it() {
    let mut draw = draw_module();
    let mut module = Evaluator::new(&format!("{RESOLVE}\n{UNPACK}"));
    // base colour, normal, metal, occlusion, roughness
    let surface = [0.5, 0.25, 0.75, 0.0, 1.0, 0.0, 0.0, 0.8, 0.6];
    let mut over = |texel: &[u32]| {
        let words: Vec<u32> = texel.iter().copied().chain(surface.map(f32::to_bits)).collect();
        floats(&mut module, "decals_over", &words)
    };
    assert_eq!(over(&[0xff00_0000, 0xffff_ffff, 0, 0xff00_0000]), surface, "the neutral texel changes nothing");
    let multiply = [0xff00_0000, 0xff00_80ff, 0, 0xff00_0000];
    let mut want = surface;
    (want[1], want[2]) = (0.25 * 128.0 / 255.0, 0.0);
    near(&over(&multiply), &want, 1e-6, "a multiply decal tints the colour alone");
    let p = blended(&planes(&mut draw, 7, 0.5, 1.0));
    let words: Vec<u32> = p.map(f32::to_bits).to_vec();
    let mut pack = Evaluator::new(RESOLVE);
    let texel: Vec<u32> = pack.call("pack_planes", &words).into_iter().map(word).collect();
    let length = (0.3f32 * 0.3 + 0.5 * 0.5 + 0.4 * 0.4).sqrt();
    let want = [0.65, 0.325, 0.475, 0.3 / length, 0.5 / length, -0.4 / length, 0.5, 0.85, 0.45];
    // a byte's step, half of one a weight and half a value
    near(&over(&texel), &want, 0.006, "half a decal");
}
