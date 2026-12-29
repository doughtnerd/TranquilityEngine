//! The impostor kind's WGSL (task D14 part 2 of CM3; `native/render/shaders/kinds/impostor_*.wgsl`): its chunks
//! compose into the two scene templates and validate with naga there, and its pure functions are run with naga's
//! constant evaluator (`kernel_eval/mod.rs`) against oracles written here from ADR 0770's rules (the octahedral
//! layout, the three frames' weights, a frame's plane, the card's silhouette), not from the text.
//!
//! The parts are joined as render-core's `passes/kinds/impostors.rs` joins them (render-core cannot be named from
//! here). Not run: the atlas reads (`impostor_tap`), which sample; no GPU in the tests.

mod kernel_eval;

use kernel_eval::{word, Evaluator};
use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::geometry::GeometryVariant;
use render_shader::kind::{Hook, Hooks};

const MATHS: &str = include_str!("../../../shaders/kinds/impostor_maths.wgsl");
const SCENE: &str = include_str!("../../../shaders/kinds/impostor_scene.wgsl");
const VARYINGS: &str = include_str!("../../../shaders/kinds/impostor_varyings.wgsl");
const COVERAGE: &str = include_str!("../../../shaders/kinds/impostor_coverage.wgsl");
const SURFACE: &str = include_str!("../../../shaders/kinds/impostor_surface.wgsl");

fn hooks() -> Hooks {
    let vertex: &'static str = Box::leak([MATHS, SCENE].concat().into_boxed_str());
    Hooks::NONE
        .with(Hook::Vertex, vertex)
        .with(Hook::Varyings, VARYINGS)
        .with(Hook::Coverage, COVERAGE)
        .with(Hook::Surface, SURFACE)
}

fn validate(text: &str) -> Result<(), String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map(|_| ())
        .map_err(|e| e.emit_to_string(text))
}

/// The text of function `name`, to the line of its closing brace.
fn function<'a>(text: &'a str, name: &str) -> &'a str {
    let start = text.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("{name} is in the text"));
    text[start..].split("\n}").next().expect("a function ends")
}

#[test]
fn the_chunks_compose_into_both_scene_templates() {
    use GeometryVariant as V;
    let hooks = hooks();
    for bits in [
        // the card as the host makes it: normals, a UV set, no side culled, the batch its own crossfade twin
        V::NORMAL | V::UV | V::TWO_SIDED | V::FADE,
        // a batch without the twin's flag, a card with no UV set, one with no normals
        V::NORMAL | V::UV | V::TWO_SIDED,
        V::NORMAL | V::TWO_SIDED | V::FADE,
        V::UV | V::FADE,
        0,
    ] {
        let variant = V::new(bits);
        let geometry = variant.compose_with(&hooks).unwrap_or_else(|e| panic!("{variant:?}: {e}")).into_text();
        if let Err(error) = validate(&geometry) {
            panic!("geometry {variant:?}: {error}");
        }
        let colour = render_shader::colour::compose_with(variant, &hooks)
            .unwrap_or_else(|e| panic!("{variant:?}: {e}"))
            .into_text();
        if let Err(error) = validate(&colour) {
            panic!("colour {variant:?}: {error}");
        }
        // the card is the kind's vertex, and its varyings are written
        assert!(geometry.contains("    let kind = kind_vertex(&in);"), "{variant:?}");
        assert!(geometry.contains("    kind_varyings(in, instance, &out);"), "{variant:?}");
        // the corner by the UV set where the mesh has one, else by its place about the centre
        let vertex = function(&geometry, "kind_vertex");
        assert_eq!(vertex.contains("let corner = (*in).uv * 2.0 - 1.0;"), bits & V::UV != 0, "{variant:?}");
        assert_eq!(vertex.contains("((*in).position.xy - impostor.sphere.xy) / impostor.sphere.w"), bits & V::UV == 0);
        // the dither's index is the view's where the variant declares it
        let keeps = function(&geometry, "kind_keeps");
        assert_eq!(keeps.contains("let index = view.dither;"), bits & V::FADE != 0, "{variant:?}");
        assert_eq!(keeps.contains("let index = 0u;"), bits & V::FADE == 0, "{variant:?}");
        // the pixel is kept or not before anything of the surface is made, and the frames' surface is the last word
        let surface = geometry.split("fn evaluate_surface(").nth(1).expect("the surface");
        let kept = surface.find("if (!kind_keeps(in)) {").expect("the coverage");
        let made = surface.find("var surface: Surface;").expect("the surface is made");
        let frames = surface.find("kind_surface(in, front, &surface);").expect("the frames' surface");
        assert!(kept < made && made < frames, "{variant:?}");
        // both passes keep the same pixels: one text, the same varyings
        for name in ["kind_keeps", "impostor_sampled", "impostor_tap", "kind_vertex", "kind_varyings"] {
            assert_eq!(function(&geometry, name), function(&colour, name), "{variant:?}: {name}");
        }
    }
}

#[test]
fn the_draw_reads_its_material_rows_own_block_and_first_two_own_textures() {
    // layout revision 12's own bindings: the block at 9, own texture slots 4 and 5 at 10 to 13
    for line in [
        "@group(1) @binding(9) var<uniform> impostor: ImpostorValues;",
        "@group(1) @binding(10) var impostor_colour: texture_2d<f32>;",
        "@group(1) @binding(11) var impostor_colour_sampler: sampler;",
        "@group(1) @binding(12) var impostor_normal: texture_2d<f32>;",
        "@group(1) @binding(13) var impostor_normal_sampler: sampler;",
    ] {
        assert!(SCENE.contains(line), "{line}");
    }
    assert_eq!(render_shader::geometry::bind::MATERIAL_VALUES, 9);
    assert_eq!(render_shader::geometry::bind::own_texture(4), 10);
    assert_eq!(render_shader::geometry::bind::own_sampler(5), 13);
    // a kind's three locations, flat
    for location in [13, 14, 15] {
        assert!(VARYINGS.contains(&format!("@location({location}) @interpolate(flat) impostor_")), "{location}");
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The pure functions, run.

type V3 = [f64; 3];

fn f(v: f64) -> u32 {
    (v as f32).to_bits()
}

fn words(values: &[f64]) -> Vec<u32> {
    values.iter().map(|&v| f(v)).collect()
}

struct Maths(Evaluator);

impl Maths {
    fn new() -> Maths {
        Maths(Evaluator::new(MATHS))
    }

    fn call(&mut self, name: &str, arguments: &[u32]) -> Vec<f64> {
        let got = self.0.call(name, arguments);
        got.iter().map(|&v| f64::from(f32::from_bits(word(v)))).collect()
    }

    fn floats(&mut self, name: &str, arguments: &[f64]) -> Vec<f64> {
        self.call(name, &words(arguments))
    }
}

fn unit(v: V3) -> V3 {
    let length = dot(v, v).sqrt();
    [v[0] / length, v[1] / length, v[2] / length]
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Directions all round the sphere, none on an axis.
fn directions() -> Vec<V3> {
    let mut out = Vec::new();
    for i in 0..9 {
        for j in 0..14 {
            let tilt = 0.17 + f64::from(i) * 0.34;
            let turn = 0.11 + f64::from(j) * 0.45;
            out.push([tilt.sin() * turn.cos(), tilt.cos(), tilt.sin() * turn.sin()]);
        }
    }
    out
}

#[test]
fn a_direction_comes_back_from_its_point_of_the_square() {
    let mut maths = Maths::new();
    for d in directions() {
        for hemi in [0.0, 1.0] {
            if hemi > 0.5 && d[1] < 0.0 {
                continue;
            }
            let uv = maths.floats("impostor_oct_encode", &[d[0], d[1], d[2], hemi]);
            assert!(uv[0].abs() <= 1.0 + 1e-6 && uv[1].abs() <= 1.0 + 1e-6, "{d:?}: {uv:?} is in the square");
            let back = maths.floats("impostor_oct_decode", &[uv[0], uv[1], hemi]);
            for k in 0..3 {
                assert!((back[k] - d[k]).abs() < 1e-5, "{d:?} hemi {hemi}: {back:?}");
            }
        }
    }
    // the hemisphere's layout holds nothing below: a direction under the horizon reads the horizon's frame
    let under = maths.floats("impostor_oct_encode", &[0.6, -0.8, 0.0, 1.0]);
    let level = maths.floats("impostor_oct_encode", &[1.0, 0.0, 0.0, 1.0]);
    assert!((under[0] - level[0]).abs() < 1e-6 && (under[1] - level[1]).abs() < 1e-6, "{under:?} {level:?}");
}

#[test]
fn three_frames_hold_a_view_direction_and_their_weights_sum_to_one() {
    let mut maths = Maths::new();
    for frames in [4.0, 16.0, 32.0] {
        for hemi in [0.0, 1.0] {
            for d in directions() {
                if hemi > 0.5 && d[1] < 0.0 {
                    continue;
                }
                let grid = maths.floats("impostor_grid", &[d[0], d[1], d[2], frames, hemi]);
                let uv = maths.floats("impostor_oct_encode", &[d[0], d[1], d[2], hemi]);
                let place = [(uv[0] * 0.5 + 0.5) * (frames - 1.0), (uv[1] * 0.5 + 0.5) * (frames - 1.0)];
                let (mut sum, mut at) = (0.0, [0.0, 0.0]);
                for k in 0..3u32 {
                    let mut arguments = words(&grid);
                    arguments.push(k);
                    let frame = maths.call("impostor_frame", &arguments);
                    // a frame of the atlas, with a weight that is no less than nothing
                    assert!(frame[0] >= 0.0 && frame[0] <= frames - 1.0 && frame[0].fract() == 0.0, "{frame:?}");
                    assert!(frame[1] >= 0.0 && frame[1] <= frames - 1.0 && frame[1].fract() == 0.0, "{frame:?}");
                    assert!(frame[2] >= -1e-6, "{frame:?}");
                    sum += frame[2];
                    at[0] += frame[0] * frame[2];
                    at[1] += frame[1] * frame[2];
                }
                assert!((sum - 1.0).abs() < 1e-5, "{d:?}: the weights sum to {sum}");
                // barycentric: the frames, by their weights, are the direction's place on the grid
                assert!((at[0] - place[0]).abs() < 1e-3 && (at[1] - place[1]).abs() < 1e-3, "{d:?}: {at:?} {place:?}");
            }
        }
    }
    // looking along a baked frame's own direction, that frame is the whole picture
    for (ij, frames, hemi) in [([3.0, 5.0], 16.0, 0.0), ([7.0, 2.0], 16.0, 1.0), ([1.0, 1.0], 4.0, 0.0)] {
        let d = maths.floats("impostor_frame_dir", &[ij[0], ij[1], frames, hemi]);
        let grid = maths.floats("impostor_grid", &[d[0], d[1], d[2], frames, hemi]);
        let mut whole = 0;
        for k in 0..3u32 {
            let mut arguments = words(&grid);
            arguments.push(k);
            let frame = maths.call("impostor_frame", &arguments);
            if frame[2] > 0.999 {
                assert_eq!([frame[0], frame[1]], ij, "{frame:?}");
                whole += 1;
            } else {
                assert!(frame[2] < 1e-3, "{frame:?}");
            }
        }
        assert_eq!(whole, 1, "{ij:?}");
    }
}

#[test]
fn a_frames_plane_is_read_where_the_ray_meets_it_and_moved_by_its_depth() {
    let mut maths = Maths::new();
    let radius = 2.0;
    for d in directions() {
        let d = unit(d);
        // the frame's axes, as a left-handed look-at from `d` gives them
        let up = if d[1].abs() > 0.999 { [0.0, 0.0, -1.0] } else { [0.0, 1.0, 0.0] };
        let right = unit(cross(up, [-d[0], -d[1], -d[2]]));
        let above = cross([-d[0], -d[1], -d[2]], right);
        let got = maths.floats("impostor_right", &d);
        for k in 0..3 {
            assert!((got[k] - right[k]).abs() < 1e-5, "{d:?}");
        }
        // a point of the plane, a quarter of the way right and an eighth down, seen from a camera off the axis
        let p: V3 = core::array::from_fn(|k| right[k] * 0.5 * radius - above[k] * 0.25 * radius);
        let cam: V3 = core::array::from_fn(|k| d[k] * 9.0 + right[k] * 1.5 + above[k] * 0.7);
        let ray = unit(core::array::from_fn(|k| p[k] - cam[k]));
        let q = maths.floats("impostor_ray_plane", &[cam[0], cam[1], cam[2], ray[0], ray[1], ray[2], d[0], d[1], d[2]]);
        for k in 0..3 {
            assert!((q[k] - p[k]).abs() < 1e-3, "{d:?}: {q:?} {p:?}");
        }
        let local = maths.floats("impostor_local", &[d[0], d[1], d[2], p[0], p[1], p[2], radius]);
        assert!((local[0] - 0.75).abs() < 1e-4 && (local[1] - 0.375).abs() < 1e-4, "{d:?}: {local:?}");
        // the plane's own depth (0.5) leaves the point; a surface nearer the frame's viewer is met earlier on the ray
        let mut moved = |depth: f64| {
            maths.floats("impostor_parallax", &[p[0], p[1], p[2], ray[0], ray[1], ray[2], d[0], d[1], d[2], depth, radius])
        };
        let same = moved(0.5);
        let nearer = moved(0.75);
        for k in 0..3 {
            assert!((same[k] - p[k]).abs() < 1e-5, "{d:?}");
        }
        let step: V3 = core::array::from_fn(|k| nearer[k] - p[k]);
        // a quarter of the depth's range is half a radius towards the viewer of the frame
        assert!((dot(step, d) - 0.5 * radius).abs() < 1e-3, "{d:?}: {step:?}");
        // ... and it is on the ray
        let along = dot(step, ray);
        for k in 0..3 {
            assert!((step[k] - ray[k] * along).abs() < 1e-4, "{d:?}");
        }
    }
    // the atlas: frame (3, 5) of 16 covers its sixteenth, and a place is kept half a texel inside it
    let uv = maths.floats("impostor_atlas_uv", &[3.0, 5.0, 0.25, 0.5, 16.0, 128.0]);
    assert!((uv[0] - 3.25 / 16.0).abs() < 1e-6 && (uv[1] - 5.5 / 16.0).abs() < 1e-6, "{uv:?}");
    let edge = maths.floats("impostor_atlas_uv", &[3.0, 5.0, -0.5, 1.5, 16.0, 128.0]);
    let inset = 0.5 / 128.0;
    assert!((edge[0] - (3.0 + inset) / 16.0).abs() < 1e-6 && (edge[1] - (6.0 - inset) / 16.0).abs() < 1e-6, "{edge:?}");
}

#[test]
fn the_inverse_is_one_for_a_sheared_and_a_mirrored_matrix_and_nothing_for_a_flat_one() {
    let mut maths = Maths::new();
    for m in [
        [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        // turned, scaled unevenly
        [0.0, 2.0, 0.0, -0.5, 0.0, 0.0, 0.0, 0.0, 3.0],
        // sheared (a turned child of a stretched parent)
        [1.2, 0.3, -0.1, 0.4, 0.9, 0.2, -0.3, 0.5, 2.0],
        // mirrored
        [-1.0, 0.0, 0.0, 0.0, 1.5, 0.0, 0.2, 0.0, 1.0],
    ] {
        let inverse = maths.floats("impostor_inverse", &m);
        for row in 0..3 {
            for column in 0..3 {
                // (column-major: element [column][row] is at column * 3 + row)
                let product: f64 = (0..3).map(|k| m[k * 3 + row] * inverse[column * 3 + k]).sum();
                let want = if row == column { 1.0 } else { 0.0 };
                assert!((product - want).abs() < 1e-5, "{m:?}: {inverse:?}");
            }
        }
        // the card's sphere holds the model: by the longest axis
        let longest = (0..3)
            .map(|c| (m[c * 3] * m[c * 3] + m[c * 3 + 1] * m[c * 3 + 1] + m[c * 3 + 2] * m[c * 3 + 2]).sqrt())
            .fold(0.0, f64::max);
        let mut arguments = m.to_vec();
        arguments.push(0.5);
        let radius = maths.floats("impostor_world_radius", &arguments);
        assert!((radius[0] - 0.5 * longest).abs() < 1e-5, "{m:?}");
    }
    let flat = maths.floats("impostor_inverse", &[1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
    assert!(flat.iter().all(|&v| v == 0.0), "{flat:?}");
}

#[test]
fn the_card_faces_what_the_view_looks_from_and_holds_the_spheres_silhouette() {
    let mut maths = Maths::new();
    let centre = [3.0, 1.0, -2.0];
    let radius = 1.5;
    let mut card = |eye: V3, forward: V3, orthographic: bool| -> Vec<f64> {
        let mut arguments = words(&[centre[0], centre[1], centre[2], radius, eye[0], eye[1], eye[2]]);
        arguments.extend(words(&forward));
        arguments.push(u32::from(orthographic));
        maths.call("impostor_card", &arguments)
    };
    for d in directions() {
        for distance in [2.0, 6.0, 40.0] {
            let eye: V3 = core::array::from_fn(|k| centre[k] + d[k] * distance);
            let got = card(eye, [0.0, 0.0, 1.0], false);
            let (to_eye, right, up, grow) = ([got[0], got[1], got[2]], [got[3], got[4], got[5]], [got[6], got[7], got[8]], got[9]);
            for k in 0..3 {
                assert!((to_eye[k] - d[k]).abs() < 1e-5, "{d:?}");
            }
            // an orthonormal frame, upright: right is level, up is not below it
            assert!(dot(right, to_eye).abs() < 1e-5 && dot(up, to_eye).abs() < 1e-5 && dot(right, up).abs() < 1e-5);
            assert!((dot(right, right) - 1.0).abs() < 1e-5 && (dot(up, up) - 1.0).abs() < 1e-5);
            assert!(right[1].abs() < 1e-5 && up[1] >= -1e-6, "{d:?}: {right:?} {up:?}");
            // the card's half side is seen under the angle of the sphere's tangent cone: tan = r / sqrt(D² - r²)
            let tangent = radius / (distance * distance - radius * radius).sqrt();
            assert!((radius * grow / distance - tangent).abs() < 1e-4, "{d:?} at {distance}: {grow}");
        }
    }
    // the eye inside the sphere: the card is four times the sphere at most
    let inside = card([3.2, 1.0, -2.0], [0.0, 0.0, 1.0], false);
    assert!((inside[9] - 4.0).abs() < 1e-5, "{inside:?}");
    // straight above: right is +X
    let above = card([3.0, 9.0, -2.0], [0.0, 0.0, 1.0], false);
    assert_eq!([above[3], above[4], above[5]], [1.0, 0.0, 0.0]);
    // an orthographic view: against its axis wherever it stands, as large as the sphere
    let forward = unit([0.3, -0.5, 0.8]);
    let flat = card([100.0, 50.0, 7.0], forward, true);
    for k in 0..3 {
        assert!((flat[k] + forward[k]).abs() < 1e-6, "{flat:?}");
    }
    assert_eq!(flat[9], 1.0);
}

#[test]
fn a_view_is_orthographic_when_its_clip_w_does_not_follow_the_position() {
    let mut maths = Maths::new();
    // column-major; a perspective view's last row is the view's forward axis and its place along it
    let forward = unit([0.2, -0.4, 0.9]);
    let mut perspective = [0.0; 16];
    let mut orthographic = [0.0; 16];
    for c in 0..3 {
        perspective[c * 4] = 1.3 * (c as f64 + 1.0);
        perspective[c * 4 + 3] = forward[c];
        orthographic[c * 4] = 0.05;
    }
    perspective[15] = 12.0;
    orthographic[15] = 1.0;
    assert_eq!(maths.0.call("impostor_orthographic", &words(&perspective)).iter().map(|&v| word(v)).collect::<Vec<_>>(), [0]);
    assert_eq!(maths.0.call("impostor_orthographic", &words(&orthographic)).iter().map(|&v| word(v)).collect::<Vec<_>>(), [1]);
}

#[test]
fn the_dither_keeps_a_pixel_as_often_as_its_frames_cover_it() {
    let mut maths = Maths::new();
    let keeps = |maths: &mut Maths, coverage: f64, threshold: f64| -> bool {
        word(maths.0.call("impostor_keeps", &[f(coverage), f(threshold)])[0]) == 1
    };
    for index in [0u32, 5, 15] {
        let mut kept = [0u32; 3];
        let coverages = [0.25, 0.6, 0.9];
        let side = 48;
        for y in 0..side {
            for x in 0..side {
                let noise = maths.call("impostor_noise", &[f(f64::from(x) + 0.5), f(f64::from(y) + 0.5), index])[0];
                assert!((0.0..1.0).contains(&noise), "{noise}");
                // none of it never, all of it always
                assert!(!keeps(&mut maths, 0.0, noise) && keeps(&mut maths, 1.0, noise));
                for (at, &coverage) in coverages.iter().enumerate() {
                    kept[at] += u32::from(keeps(&mut maths, coverage, noise));
                }
            }
        }
        for (at, &coverage) in coverages.iter().enumerate() {
            let share = f64::from(kept[at]) / f64::from(side * side);
            assert!((share - coverage).abs() < 0.03, "index {index}: {share} of the pixels at {coverage}");
        }
    }
    // the pattern moves with the view's index, and is the same for the same index
    let at = |maths: &mut Maths, index: u32| maths.call("impostor_noise", &[f(10.5), f(20.5), index])[0];
    assert_eq!(at(&mut maths, 3), at(&mut maths, 3));
    assert_ne!(at(&mut maths, 3), at(&mut maths, 4));
}
