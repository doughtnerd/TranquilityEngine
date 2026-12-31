//! Area lights (task D9b): `lighting/area.wgsl` run by naga's own evaluator against the lobes integrated numerically over
//! every surface element of the light, in 64 bits: the oracle of `src/engine/render/lights/areaShapes.test.ts`. First the
//! shape integrals by themselves under fitted transforms, then the whole lit fragment with the real tables.

mod kernel_eval;

use std::f64::consts::{PI, TAU};

use kernel_eval::{Evaluator, SLOPE};
use naga::Literal;
use render_shader::geometry::{GeometryVariant, MaterialValues, ViewValues, MATERIAL_BYTES, VIEW_RECORD_BYTES};
use render_shader::lighting::{area_tables, bind, flag, LightRecord, LightingRow};

const AREA: u8 = 4;
const RECTANGLE: u8 = 0;
const DISC: u8 = 1;
const TUBE: u8 = 2;

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn add(a: V3, b: V3, by: f64) -> V3 {
    [0, 1, 2].map(|k| a[k] + b[k] * by)
}
fn times(a: V3, by: f64) -> V3 {
    a.map(|v| v * by)
}
fn unit(a: V3) -> V3 {
    times(a, 1.0 / dot(a, a).sqrt())
}
fn single(v: V3) -> [f32; 3] {
    v.map(|v| v as f32)
}
fn bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|v| v.to_bits()).collect()
}
fn float(value: &Literal) -> f64 {
    match value {
        Literal::F32(v) => f64::from(*v),
        other => panic!("{other:?}"),
    }
}

/// A light's shape about its centre: the unit axes, and its half sizes along them (a tube: half its length, its radius).
#[derive(Clone, Copy, Debug)]
struct Shape {
    kind: u8,
    centre: V3,
    x: V3,
    y: V3,
    half: [f64; 2],
}

/// One that faces the origin, turned by `spin` about the way there.
fn facing(kind: u8, centre: V3, half: [f64; 2], spin: f64) -> Shape {
    let n = unit(times(centre, -1.0));
    let helper = if n[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] };
    let x0 = unit(cross(helper, n));
    let x = add(times(x0, spin.cos()), cross(n, x0), spin.sin());
    Shape { kind, centre, x, y: cross(n, x), half }
}

fn tube(centre: V3, along: V3, half: [f64; 2]) -> Shape {
    let x = unit(along);
    let helper = if x[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] };
    Shape { kind: TUBE, centre, x, y: unit(cross(helper, x)), half }
}

/// An inverse transform's four numbers as `area_transform` takes them: rows (m0, 0, m2), (0, 1, 0), (m1, 0, m3).
type Transform = [f64; 4];
const PLAIN: Transform = [1.0, 0.0, 0.0, 1.0];

/// A clamped cosine squeezed to `alpha`, turned to the mirror direction of a view `degrees` from the normal and sheared, as
/// the fitted ones look; scaled so that its middle row is (0, 1, 0).
fn lobe(alpha: f64, degrees: f64) -> Transform {
    let (s, c) = degrees.to_radians().sin_cos();
    let skew = 0.15;
    [c / alpha - skew * s, s, -s / alpha - skew * c, c].map(|v| v * alpha)
}

/// What the lobe `m` sends of light of colour 1 from the surface element at `p` of normal `n` and area `da`.
fn element(m: Transform, p: V3, n: V3, da: f64) -> f64 {
    let squared = dot(p, p);
    let r = squared.sqrt();
    let facing = -dot(n, p) / r;
    if facing <= 0.0 {
        return 0.0;
    }
    let w = times(p, 1.0 / r);
    let t = [m[0] * w[0] + m[2] * w[2], w[1], m[1] * w[0] + m[3] * w[2]];
    if t[2] <= 0.0 {
        return 0.0;
    }
    let length = dot(t, t).sqrt();
    let det = (m[0] * m[3] - m[2] * m[1]).abs();
    t[2] / length / PI * det / length.powi(3) * facing * da / squared
}

/// The lobe integrated over the whole shape.
fn numeric(shape: &Shape, m: Transform, steps: usize) -> f64 {
    let Shape { kind, centre, x, y, half: [hx, hy] } = *shape;
    let z = cross(x, y);
    let at = |a: f64, b: f64, w: f64| add(add(add(centre, x, a), y, b), z, w);
    let middle = |i: usize| (i as f64 + 0.5) / steps as f64;
    let cells = (steps * steps) as f64;
    let mut sum = 0.0;
    let disc = |place: &dyn Fn(f64, f64) -> V3, n: V3, ra: f64, rb: f64| {
        let mut sum = 0.0;
        for i in 0..steps {
            let r = middle(i).sqrt();
            for j in 0..steps {
                let (s, c) = (middle(j) * TAU).sin_cos();
                sum += element(m, place(r * c * ra, r * s * rb), n, PI * ra * rb / cells);
            }
        }
        sum
    };
    match kind {
        RECTANGLE => {
            for i in 0..steps {
                for j in 0..steps {
                    let p = at((middle(i) * 2.0 - 1.0) * hx, (middle(j) * 2.0 - 1.0) * hy, 0.0);
                    sum += element(m, p, z, 4.0 * hx * hy / cells);
                }
            }
        }
        DISC => sum = disc(&|a, b| at(a, b, 0.0), z, hx, hy),
        _ => {
            for i in 0..steps {
                for j in 0..steps {
                    let (s, c) = (middle(j) * TAU).sin_cos();
                    let p = at((middle(i) * 2.0 - 1.0) * hx, hy * c, hy * s);
                    sum += element(m, p, add(times(y, c), z, s), 2.0 * hx * TAU * hy / cells);
                }
            }
            sum += disc(&|b, w| at(hx, b, w), x, hy, hy);
            sum += disc(&|b, w| at(-hx, b, w), times(x, -1.0), hy, hy);
        }
    }
    sum
}

fn text() -> String {
    render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text()
}

/// `area_shape` of the text.
fn shaded(module: &mut Evaluator, shape: &Shape, m: Transform) -> f64 {
    let mut words = vec![u32::from(shape.kind)];
    words.extend(bits(&m.map(|v| v as f32)));
    for v in [shape.centre, times(shape.x, shape.half[0]), times(shape.y, shape.half[1])] {
        words.extend(bits(&single(v)));
    }
    float(&module.call("area_shape", &words)[0])
}

/// Within `share` of what is wanted, or within `least`.
#[track_caller]
fn near(got: f64, wanted: f64, share: f64, least: f64, what: &dyn std::fmt::Debug) {
    assert!((got - wanted).abs() <= (share * wanted).max(least), "{got}, not {wanted}: {what:?}");
}

#[test]
fn a_shapes_diffuse_and_fitted_lobes_are_their_integrals_over_it() {
    let mut module = Evaluator::new(&text());
    let shapes = [
        facing(RECTANGLE, [0.0, 0.0, 3.0], [1.0, 0.5], 0.0),
        facing(RECTANGLE, [1.5, -0.5, 2.0], [0.6, 0.4], 0.7),
        facing(DISC, [0.0, 0.0, 2.0], [1.0, 1.0], 0.0),
        facing(DISC, [1.0, 0.5, 2.5], [0.8, 0.4], 0.3),
        facing(DISC, [-1.0, 0.0, 1.5], [0.5, 0.5], 0.0),
        tube([0.0, 0.0, 2.0], [1.0, 0.0, 0.0], [1.0, 0.05]),
        tube([0.5, 0.3, 1.5], [1.0, 0.2, 0.4], [0.8, 0.04]),
        tube([0.0, 0.0, 3.0], [0.0, 1.0, 1.0], [1.0, 0.3]),
    ];
    // rectangles and discs are exact; a tube's side is a thin one's, some percent off where it is thick
    for shape in shapes {
        let share = if shape.kind == TUBE { 0.04 } else { 0.005 };
        near(shaded(&mut module, &shape, PLAIN), numeric(&shape, PLAIN, 240), share, 5e-4, &shape);
    }
    for alpha in [0.3, 0.6, 1.0] {
        for degrees in [0.0, 35.0, 65.0_f64] {
            let (s, c) = degrees.to_radians().sin_cos();
            let at = |d: f64, off: f64| [s * d + off, 0.2, c * d];
            for shape in [
                facing(RECTANGLE, at(2.5, 0.0), [0.6, 0.4], 0.0),
                facing(DISC, at(2.5, 0.3), [0.5, 0.3], 0.4),
                tube(at(2.0, -0.2), [0.0, 1.0, 0.3], [0.7, 0.04]),
            ] {
                let m = lobe(alpha, degrees);
                let share = if shape.kind == TUBE { 0.02 } else { 0.005 };
                near(shaded(&mut module, &shape, m), numeric(&shape, m, 240), share, 5e-4, &(shape, alpha, degrees));
            }
        }
    }
}

/// A lamp of 20 cm seen from 4 to 400 metres: Babylon's form of the integrals loses the light among the rounding.
#[test]
fn a_far_light_is_as_exact_as_a_near_one_in_32_bits() {
    let mut module = Evaluator::new(&text());
    for kind in [RECTANGLE, DISC, TUBE] {
        for far in [4.0, 40.0, 400.0] {
            for way in [[0.0, 0.0, 1.0], [0.48, 0.6, 0.64], [-0.7, 0.1, 0.7]] {
                let centre = times(unit(way), far);
                let shape = if kind == TUBE {
                    tube(centre, [1.0, 0.2, -0.3], [0.1, 0.001])
                } else {
                    facing(kind, centre, [0.1, 0.07], 0.4)
                };
                for m in [PLAIN, lobe(0.5, 40.0)] {
                    // (a thin tube's ends are left out)
                    let share = if kind == TUBE { 0.02 } else { 0.005 };
                    near(shaded(&mut module, &shape, m), numeric(&shape, m, 60), share, 0.0, &(shape, m));
                }
            }
        }
    }
}

#[test]
fn a_light_that_the_surface_cuts_is_cut_and_one_below_it_or_turned_away_is_nothing() {
    let mut module = Evaluator::new(&text());
    let mut lit = 0;
    for kind in [RECTANGLE, DISC] {
        for centre in [[2.0, 0.0, 0.2], [1.5, 0.5, -0.1], [1.0, 0.0, 0.4]] {
            let shape = facing(kind, centre, [0.7, 0.7], 0.0);
            let wanted = numeric(&shape, PLAIN, 240);
            lit += usize::from(wanted > 0.005);
            near(shaded(&mut module, &shape, PLAIN), wanted, 0.05, 2e-3, &shape);
        }
        assert_eq!(shaded(&mut module, &facing(kind, [0.0, 2.0, -1.0], [0.5, 0.5], 0.0), PLAIN), 0.0);
    }
    assert_eq!(lit, 6);
    // a surface that cuts a tube
    let cut = tube([1.0, 0.0, 0.2], [0.0, 0.3, 1.0], [0.8, 0.03]);
    near(shaded(&mut module, &cut, PLAIN), numeric(&cut, PLAIN, 240), 0.03, 0.0, &cut);
    // seen end on, a thick tube shows its end and a thin one nothing
    let end = |radius: f64| tube([0.0, 0.0, 3.0], [0.0, 0.0, 1.0], [0.5, radius]);
    near(shaded(&mut module, &end(0.2), PLAIN), 0.04 / (2.5 * 2.5 + 0.04), 1e-4, 0.0, &"an end");
    assert_eq!(shaded(&mut module, &end(0.04), PLAIN), 0.0);
}

/// The half float of two bytes.
fn half(low: u8, high: u8) -> f64 {
    let bits = u16::from_le_bytes([low, high]);
    let (exponent, mantissa) = (i32::from(bits >> 10 & 31), f64::from(bits & 1023) / 1024.0);
    let size = if exponent == 0 { mantissa * 2f64.powi(-14) } else { (1.0 + mantissa) * 2f64.powi(exponent - 15) };
    if bits >> 15 == 1 { -size } else { size }
}

/// Level 1 of the tables at `u`, `v` of its 128 texels a side, bilinear.
fn table(u: f64, v: f64) -> [f64; 4] {
    let at = [u * 128.0 - 0.5, v * 128.0 - 0.5];
    let texel = |x: f64, y: f64| {
        let row = y as usize * area_tables::BYTES_PER_ROW as usize;
        let from = row + x as usize * area_tables::BYTES_PER_TEXEL as usize;
        [0, 2, 4, 6].map(|k| half(area_tables::DATA[from + k], area_tables::DATA[from + k + 1]))
    };
    let [x, y] = at.map(f64::floor);
    let [fx, fy] = [at[0] - x, at[1] - y];
    let mut out = [0.0; 4];
    for (dx, dy, share) in [(0.0, 0.0, (1.0 - fx) * (1.0 - fy)), (1.0, 0.0, fx * (1.0 - fy)), (0.0, 1.0, (1.0 - fx) * fy), (1.0, 1.0, fx * fy)] {
        if share > 1e-9 {
            let read = texel(x + dx, y + dy);
            out = [0, 1, 2, 3].map(|k| out[k] + share * read[k]);
        }
    }
    out
}

const BRDF_Y: f64 = 0.8;
const ROUGHNESS: f64 = 0.4375;
const ALBEDO: V3 = [0.75 * 0.625 * 0.96, 0.5 * 0.625 * 0.96, 0.25 * 0.625 * 0.96];
const F0: V3 = [0.04 * 0.625 + 0.75 * 0.375, 0.04 * 0.625 + 0.5 * 0.375, 0.04 * 0.625 + 0.25 * 0.375];

/// A surface at `position` seen from `eye`.
#[derive(Clone, Copy, Debug)]
struct Seen {
    position: V3,
    normal: V3,
    eye: V3,
}

/// The fragment's colour of `seen` under one light without end.
fn fragment(text: &str, seen: &Seen, light: &LightRecord) -> V3 {
    let mut module = Evaluator::new(text);
    module.textures(|read| {
        assert_eq!((read.group, read.binding), (3, bind::LUTS), "a texture no area light has: {read:?}");
        let [u, v] = [read.at[0], read.at[1]].map(|word| f64::from(f32::from_bits(word)));
        match read.level.map(f32::from_bits) {
            Some(level) if level == area_tables::MIP as f32 => table(u, v).map(|v| (v as f32).to_bits()),
            _ => [0.1, BRDF_Y as f32, 0.0, 0.0].map(f32::to_bits),
        }
    });
    module.bind("area_lobe_held", bits(&[-1.0; 12]));
    let mut view = ViewValues { eye: single(seen.eye), ..ViewValues::default() };
    for k in [0, 5, 10, 15] {
        view.view[k] = 1.0;
    }
    let mut out = [0.0; VIEW_RECORD_BYTES / 4];
    view.write(&mut out);
    let mut values = [0.0; MATERIAL_BYTES / 4];
    MaterialValues {
        base_colour: [0.75, 0.5, 0.25, 1.0],
        emissive: [0.0; 3],
        metal: 0.375,
        roughness: ROUGHNESS as f32,
        normal_scale: 1.0,
        alpha_cutoff: 0.5,
        reactive: 0.0,
        dielectric_f0: 0.04,
        uv_transform: [1.0, 1.0, 0.0, 0.0],
        uv_turn: [0.0, 0.0],
    }
    .write(&mut values);
    for (name, mut words) in [("view", bits(&out)), ("material", bits(&values))] {
        words.truncate(module.words_of(name).expect("a block of the template"));
        module.bind(name, words);
    }
    let mut row = LightingRow::NONE;
    row.rect = [0.0, 0.0, 64.0, 64.0];
    row.counts = [flag::SPECULAR | flag::CLUSTERED | flag::AREA, 0, 1, 0];
    row.clusters = [64, 64, 16, 0];
    // no slice is held: the light is named without end
    row.cluster_refs = [2, 0, 0, 1];
    module.bind("lighting", row.bytes().chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect());
    module.bind("lights", light.words().to_vec());
    module.bind("clusters", vec![0; 4]);
    let arguments: Vec<u32> = module
        .parameters("colour")
        .iter()
        .flat_map(|(name, _)| match name.as_str() {
            "position" => bits(&[32.5, 32.5, 0.5, 1.0]),
            "world_position" => bits(&single(seen.position)),
            "normal" => bits(&single(seen.normal)),
            "view_z" => bits(&[2.0]),
            "front" => vec![1],
            "flags" => vec![0],
            "lit" => vec![1, 0],
            other => panic!("{other}"),
        })
        .collect();
    let colour = module.call("colour", &arguments);
    [0, 1, 2].map(|k| float(&colour[k]))
}

const COLOUR: V3 = [3.0, 2.0, 1.0];

fn record(light: &Shape, range: f64) -> LightRecord {
    let size = if light.kind == TUBE { [light.half[0] * 2.0, light.half[1] * 2.0] } else { light.half.map(|v| v * 2.0) };
    LightRecord {
        position: single(light.centre),
        range: range as f32,
        colour: single(COLOUR),
        layers: u32::MAX,
        direction: single(cross(light.x, light.y)),
        tangent: single(light.x),
        kind: LightRecord::kind(AREA, light.kind, 0),
        size: size.map(|v| v as f32),
        ..LightRecord::default()
    }
}

/// What the surface sends to the eye of the light: Lambert's over the whole shape, and the table's lobe with LTC2's two
/// Fresnel terms and the energy conservation of every highlight.
fn by_hand(seen: &Seen, light: &Shape) -> V3 {
    let v = unit(add(seen.eye, seen.position, -1.0));
    let n = seen.normal;
    let across = unit(add(v, n, -dot(v, n)));
    let frame = [across, cross(n, across), n];
    let turned = |v: V3| frame.map(|axis| dot(v, axis));
    let here = Shape { centre: turned(add(light.centre, seen.position, -1.0)), x: turned(light.x), y: turned(light.y), ..*light };
    let steepest = SLOPE.map(|slope| {
        let d = [0, 1, 2].map(|k| n[k] * f64::from(slope[k]));
        dot(d, d)
    });
    let roughness = ROUGHNESS.max(steepest[0].max(steepest[1]).clamp(0.0, 1.0).powf(0.333));
    let uv = [roughness, (1.0 - dot(n, v)).sqrt()].map(|v| (v * 63.0 + 0.5) / 128.0);
    let m = table(uv[0], uv[1]);
    let fresnel = table(uv[0] + 0.5, uv[1]);
    let (diffuse, specular) = (numeric(&here, PLAIN, 200), numeric(&here, m, 400));
    [0, 1, 2].map(|k| {
        let energy = 1.0 + F0[k] * (1.0 / BRDF_Y - 1.0);
        let weight = F0[k] * fresnel[0] + (1.0 - F0[k]) * fresnel[1];
        COLOUR[k] * (ALBEDO[k] * diffuse + weight * specular * energy)
    })
}

#[test]
fn a_fragment_gets_of_an_area_light_what_the_lobes_get_of_its_whole_shape() {
    let text = text();
    let seen = Seen { position: [1.0, -2.0, 0.5], normal: unit([0.2, 1.0, -0.1]), eye: [3.0, 1.0, -2.0] };
    let away = |v: V3| add(seen.position, v, 1.0);
    let at_surface = |shape: Shape| Shape { centre: away(shape.centre), ..shape };
    // up the mirror direction of the eye, where the highlight is, and off it
    for centre in [[-1.4, 2.6, 2.3], [0.7, 1.9, -0.4]] {
        for light in [
            facing(RECTANGLE, centre, [0.7, 0.4], 0.5),
            facing(DISC, centre, [0.5, 0.3], 0.2),
            tube(centre, [0.3, 0.1, 1.0], [0.8, 0.03]),
        ] {
            let light = at_surface(light);
            let (got, wanted) = (fragment(&text, &seen, &record(&light, 0.0)), by_hand(&seen, &light));
            let share = if light.kind == TUBE { 0.02 } else { 0.01 };
            (0..3).for_each(|k| near(got[k], wanted[k], share, 0.0, &(light, got, wanted)));
            assert!(wanted[0] > 1e-3, "{wanted:?}");
            // glTF's window about its centre, no inverse square with it
            let distance = dot(add(light.centre, seen.position, -1.0), add(light.centre, seen.position, -1.0)).sqrt();
            let window = (1.0 - (distance / 5.0).powi(4)).powi(2);
            let windowed = fragment(&text, &seen, &record(&light, 5.0));
            (0..3).for_each(|k| near(windowed[k], got[k] * window, 1e-3, 0.0, &(light, windowed)));
            assert_eq!(fragment(&text, &seen, &record(&light, distance * 0.99)), [0.0; 3]);
            // from behind, a flat one shines on nothing and a tube as before
            let turned = Shape { y: times(light.y, -1.0), ..light };
            let behind = fragment(&text, &seen, &record(&turned, 0.0));
            if light.kind == TUBE {
                (0..3).for_each(|k| near(behind[k], got[k], 1e-4, 0.0, &light));
            } else {
                assert_eq!(behind, [0.0; 3], "{light:?}");
            }
        }
    }
    // under the surface: nothing
    let below = at_surface(facing(RECTANGLE, times(seen.normal, -1.0), [0.5, 0.5], 0.0));
    assert_eq!(fragment(&text, &seen, &record(&below, 0.0)), [0.0; 3]);
}

#[test]
fn a_surface_seen_along_its_normal_is_lit() {
    let text = text();
    for normal in [[0.0, 1.0, 0.0], [1.0, 0.0, 0.0], unit([1.0, 1.0, -1.0])] {
        let seen = Seen { position: [0.0; 3], normal, eye: times(normal, 3.0) };
        let light = facing(DISC, times(normal, 2.0), [0.5, 0.5], 0.0);
        let got = fragment(&text, &seen, &record(&light, 0.0));
        let diffuse = 0.25 / (4.0 + 0.25);
        assert!(got.iter().zip([0, 1, 2]).all(|(v, k)| v.is_finite() && *v > COLOUR[k] * ALBEDO[k] * diffuse), "{got:?}");
    }
}
