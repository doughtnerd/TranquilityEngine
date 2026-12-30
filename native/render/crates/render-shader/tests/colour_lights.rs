//! The lit fragment under many lights (task D9a), run whole by naga's own evaluator (`kernel_eval`): what a pixel gets is
//! the sum over every light that reaches it, worked out here from Babylon's formulas with no cluster, whatever the view,
//! the pixel's place in it and the light's place about the pixel.
//!
//! The buffer of clusters is the test's own, by the layout `render_shader::lighting::bind` states: the pixel's cluster,
//! by its place and its depth in 64-bit arithmetic, names the lights that reach the pixel and some that do not, and
//! every other cluster near it names a light so bright that a pixel that read it would show it. (That the lists the
//! core makes name every light that reaches a pixel of a cluster: `render-core/tests/lights_core_frame.rs`, and that
//! they are on the device in this layout: `lights_on_the_device.rs` there.)

mod kernel_eval;

use kernel_eval::{Evaluator, SLOPE};
use naga::Literal;
use render_shader::geometry::{GeometryVariant, MaterialValues, ViewValues, MATERIAL_BYTES, VIEW_RECORD_BYTES};
use render_shader::lighting::{
    bind, flag, pack_shadows, LightRecord, LightingRow, ShadowLightInputs, ShadowsInputs, Sun, SHADOWS_BYTES,
};

/// `Light.kind` (`render_abi::tables::light_kind`).
const POINT: u8 = 1;
const SPOT: u8 = 2;
const AMBIENT: u8 = 3;
/// `LIT_RECEIVES_SHADOWS` (`geometry.wgsl`).
const RECEIVES_SHADOWS: u32 = 1;
/// The grid: tiles across and up, slices.
const GRID: [usize; 3] = [64, 64, 16];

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
fn unit(a: V3) -> V3 {
    let length = dot(a, a).sqrt();
    a.map(|v| v / length)
}
fn single(v: V3) -> [f32; 3] {
    v.map(|v| v as f32)
}

/// A generator with a fixed sequence for a seed (xorshift64*).
struct Rng(u64);

impl Rng {
    fn within(&mut self, from: f64, to: f64) -> f64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        from + (to - from) * ((self.0.wrapping_mul(0x2545_f491_4f6c_dd1d) >> 11) as f64 / (1u64 << 53) as f64)
    }
    fn way(&mut self) -> V3 {
        loop {
            let v = [0; 3].map(|_| self.within(-1.0, 1.0));
            if (0.01..1.0).contains(&dot(v, v)) {
                return unit(v);
            }
        }
    }
}

/// A pixel, the view it is in and the surface seen there.
#[derive(Clone, Copy, Debug)]
struct Pixel {
    /// The view's rectangle of its target, pixels from the top left.
    rect: [f64; 4],
    /// The pixel's middle in the target.
    frag: [f64; 2],
    eye: V3,
    /// Right, up, ahead.
    axes: [V3; 3],
    /// Near and far.
    range: [f64; 2],
    position: V3,
    normal: V3,
    layers: u32,
    lit: u32,
}

impl Pixel {
    /// A pixel of a view of `kind`: perspective, or (odd) orthographic; at a border of its tile and of its slice, or
    /// anywhere.
    fn random(rng: &mut Rng, kind: usize, border: bool) -> Pixel {
        let rect = [[0.0, 0.0, 1280.0, 720.0], [640.0, 0.0, 640.0, 360.0], [64.0, 100.0, 333.0, 517.0]][kind % 3];
        let ahead = rng.way();
        let right = unit(cross([0.1, 1.0, 0.0], ahead));
        let axes = [right, cross(ahead, right), ahead];
        let eye = [0; 3].map(|_| rng.within(-10.0, 10.0));
        let (near, far) = (0.1, 200.0);
        let mut depth = near * (far / near as f64).powf(rng.within(0.2, 1.0));
        let mut frag = [0, 1].map(|k| rect[k] + rng.within(0.0, rect[2 + k]).floor() + 0.5);
        if border {
            // the pixel on one side of a tile's edge, the depth a hair off a slice's
            let side = if rng.within(0.0, 1.0) < 0.5 { 0.5 } else { -0.5 };
            frag = [0, 1].map(|k| {
                let edge = (rng.within(1.0, 63.0).floor() * rect[2 + k] / 64.0).round();
                rect[k] + edge + side
            });
            let slice = rng.within(4.0, 15.99).floor();
            depth = near * (far / near as f64).powf(slice / 16.0) * (1.0 + side * 2e-4);
        }
        // by the picture's place to a point of the world: a field of view of 90 degrees up, or 20 metres
        let size = if kind % 2 == 1 { 10.0 } else { depth };
        let ndc = [2.0 * (frag[0] - rect[0]) / rect[2] - 1.0, 1.0 - 2.0 * (frag[1] - rect[1]) / rect[3]];
        let mut position = add(eye, ahead, depth);
        position = add(position, axes[0], ndc[0] * size * rect[2] / rect[3]);
        position = add(position, axes[1], ndc[1] * size);
        let to_eye = unit(add(eye, position, -1.0));
        let normal = unit(add(to_eye, rng.way(), 0.8));
        Pixel { rect, frag, eye, axes, range: [near, far], position, normal, layers: 0b0101, lit: RECEIVES_SHADOWS }
    }

    fn depth(&self) -> f64 {
        dot(add(self.position, self.eye, -1.0), self.axes[2])
    }

    /// The slices' scale and bias (`render-core/src/lights/list.rs`' `slice_data`).
    fn cut(&self) -> [f64; 2] {
        let [near, far] = self.range;
        let scale = GRID[2] as f64 / (far / near).ln();
        [scale, -scale * near.ln()]
    }

    /// The tile across and up, and the slice.
    fn cluster(&self) -> [usize; 3] {
        let across = (self.frag[0] - self.rect[0]) / self.rect[2];
        let up = 1.0 - (self.frag[1] - self.rect[1]) / self.rect[3];
        let [scale, bias] = self.cut();
        let slice = (self.depth().ln() * scale + bias).floor().clamp(0.0, 15.0);
        [(across * 64.0) as usize, (up * 64.0) as usize, slice as usize]
    }
}

/// A light, as its row has it.
#[derive(Clone, Copy, Debug)]
struct Lamp {
    kind: u8,
    at: V3,
    range: f64,
    colour: V3,
    layers: u32,
    direction: V3,
    /// The whole angles, outer and inner, radians.
    angles: [f64; 2],
}

impl Lamp {
    /// Its record, as `render-core/src/passes/lighting/lights.rs` makes it.
    fn record(&self) -> LightRecord {
        let [scale, bias] = self.cone();
        LightRecord {
            position: single(self.at),
            range: self.range as f32,
            colour: single(self.colour),
            layers: self.layers,
            direction: single(self.direction),
            radius: Sun::RADIUS,
            kind: LightRecord::kind(self.kind, 0, 9),
            size: [scale as f32, bias as f32],
            ..LightRecord::default()
        }
    }

    /// Babylon's `lightAngleScale` and `lightAngleOffset` (spotLight.pure.js 331-332).
    fn cone(&self) -> [f64; 2] {
        let edge = (self.angles[0] * 0.5).cos();
        let scale = 1.0 / ((self.angles[1] * 0.5).cos() - edge).max(0.001);
        [scale, -edge * scale]
    }

    /// What it gives a surface at `p` before the surface has a say: glTF's falloff and cone (`manyLights/lightEval.ts`,
    /// `mlDistanceFalloff`, `mlConeFalloff`), and the way to it.
    fn reaching(&self, p: V3) -> (f64, V3) {
        let offset = add(self.at, p, -1.0);
        let squared = dot(offset, offset);
        let l = unit(offset);
        let window = if self.range > 0.0 {
            (1.0 - (squared / (self.range * self.range)).powi(2)).clamp(0.0, 1.0)
        } else {
            1.0
        };
        let mut share = window * window / squared.max(1e-7);
        if self.kind == SPOT {
            let [scale, bias] = self.cone();
            share *= (-dot(self.direction, l) * scale + bias).clamp(0.0, 1.0).powi(2);
        }
        (share, l)
    }
}

/// The surface: `material()` as the fragment evaluates it (`surface_*`), and the BRDF table's second number.
const ALBEDO: V3 = [0.75 * 0.625 * 0.96, 0.5 * 0.625 * 0.96, 0.25 * 0.625 * 0.96];
const F0: V3 = [0.04 * 0.625 + 0.75 * 0.375, 0.04 * 0.625 + 0.5 * 0.375, 0.04 * 0.625 + 0.25 * 0.375];
const ROUGHNESS: f64 = 0.4375;
const BRDF_Y: f64 = 0.8;

fn material() -> MaterialValues {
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
}

/// What the surface sends to the eye of light of colour 1 that comes from `l`, before the falloff, a channel each:
/// Lambert's diffuse and Trowbridge-Reitz's highlight as `lightEval.ts`'s `mlPunctualTerms` has them, the highlight
/// with the energy conservation and the anti-aliasing roughness of the forward pass.
fn reflected(pixel: &Pixel, l: V3) -> V3 {
    let (n, v) = (pixel.normal, unit(add(pixel.eye, pixel.position, -1.0)));
    let h = unit(add(v, l, 1.0));
    let n_dot_l = dot(n, l).clamp(1e-7, 1.0);
    let n_dot_v = dot(n, v).abs() + 1e-7;
    let n_dot_h = dot(n, h).clamp(1e-7, 1.0);
    let v_dot_h = dot(v, h).clamp(0.0, 1.0);
    // the evaluator's derivatives of the normal: a share of each component, one a direction
    let slopes = SLOPE.map(|slope| {
        let d = [0, 1, 2].map(|k| n[k] * f64::from(slope[k]));
        dot(d, d)
    });
    let roughness = ROUGHNESS.max(slopes[0].max(slopes[1]).clamp(0.0, 1.0).powf(0.333));
    let alpha = roughness * roughness + 0.0005;
    let a2 = alpha * alpha;
    let d = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
    let distribution = a2 / (std::f64::consts::PI * d * d);
    let gv = n_dot_l * (n_dot_v * (n_dot_v - a2 * n_dot_v) + a2).sqrt();
    let gl = n_dot_v * (n_dot_l * (n_dot_l - a2 * n_dot_l) + a2).sqrt();
    let highlight = distribution * 0.5 / (gv + gl) * n_dot_l;
    [0, 1, 2].map(|k| {
        let fresnel = F0[k] + (1.0 - F0[k]) * (1.0 - v_dot_h).powi(5);
        let energy = 1.0 + F0[k] * (1.0 / BRDF_Y - 1.0);
        ALBEDO[k] * n_dot_l / std::f64::consts::PI + fresnel * highlight * energy
    })
}

/// The pixel's colour by every one of `lamps`.
fn by_hand(pixel: &Pixel, lamps: &[Lamp]) -> V3 {
    let mut sum = [0.0; 3];
    for lamp in lamps.iter().filter(|lamp| lamp.layers & pixel.layers != 0) {
        let (share, l) = lamp.reaching(pixel.position);
        let to_eye = reflected(pixel, l);
        sum = [0, 1, 2].map(|k| sum[k] + lamp.colour[k] * share * to_eye[k]);
    }
    sum
}

/// The view's row with its clusters, and the words of `clusters`: the first references name `endless`, the pixel's own
/// cluster `named`, and the ones about it `other`. Three slices are held, the pixel's in the middle where it can be.
fn clustered(pixel: &Pixel, endless: &[u16], named: &[u16], other: u16) -> (LightingRow, Vec<u32>) {
    let [x, y, slice] = pixel.cluster();
    let first = slice.saturating_sub(1);
    let held = (slice + 2).min(GRID[2]) - first;
    // some words of another view before this one's, and two references of its clusters
    let base = 5;
    let mut words = vec![0xdead_beef; base];
    let mut references: Vec<u16> = [endless, &[other, other]].concat();
    for z in first..first + held {
        for at in 0..GRID[0] * GRID[1] {
            words.push(references.len() as u32);
            if (at % GRID[0], at / GRID[0], z) == (x, y, slice) {
                references.extend(named);
            } else if (at % GRID[0]).abs_diff(x) <= 1 && (at / GRID[0]).abs_diff(y) <= 1 {
                references.push(other);
            }
        }
    }
    words.push(references.len() as u32);
    let mut row = LightingRow::NONE;
    row.rect = pixel.rect.map(|v| v as f32);
    row.counts = [flag::SPECULAR | flag::CLUSTERED, 0, named.len() as u32, 0];
    row.clusters = [64, 64, 16, base as u32];
    row.cluster_refs = [words.len() as u32 * 2, first as u32, held as u32, endless.len() as u32];
    let [scale, bias] = pixel.cut();
    row.cluster_scale = [scale as f32, bias as f32, 0.0, 0.0];
    if references.len() % 2 == 1 {
        references.push(other);
    }
    words.extend(references.chunks(2).map(|pair| u32::from(pair[0]) | u32::from(pair[1]) << 16));
    (row, words)
}

fn bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|v| v.to_bits()).collect()
}

/// One sun's map, that every place is in the middle of: a sun whose shadow is slot 0's reads it, and the texture's
/// answer is a panic.
fn one_map() -> ShadowsInputs {
    let mut map = ShadowLightInputs {
        cascade_count: 1,
        plain: 1,
        info: [0.125, 1024.0, 1.0 / 1024.0, 0.0],
        depth_values: [0.0, 1.0],
        ..ShadowLightInputs::default()
    };
    map.matrices[0] = [0.0; 16];
    map.matrices[0][12..].copy_from_slice(&[0.0, 0.0, 0.5, 1.0]);
    let mut maps = ShadowsInputs::default();
    maps.count = 1;
    maps.lights[0] = map;
    maps
}

/// What the fragment gives the pixel, and the bindings of group 3 it read a texture of.
fn shaded(text: &str, pixel: &Pixel, row: &LightingRow, records: &[LightRecord], clusters: Vec<u32>) -> V3 {
    let mut module = Evaluator::new(text);
    module.textures(|read| {
        if (read.group, read.binding) == (3, bind::LUTS) {
            return [0.1, BRDF_Y as f32, 0.0, 0.0].map(f32::to_bits);
        }
        panic!("a texture no light of these has: {read:?}")
    });
    let mut view = ViewValues { eye: single(pixel.eye), ..ViewValues::default() };
    for (k, axis) in pixel.axes.iter().enumerate() {
        for c in 0..3 {
            view.view[c * 4 + k] = axis[c] as f32;
        }
        view.view[12 + k] = -dot(*axis, pixel.eye) as f32;
    }
    view.view[15] = 1.0;
    let mut out = [0.0; VIEW_RECORD_BYTES / 4];
    view.write(&mut out);
    let mut values = [0.0; MATERIAL_BYTES / 4];
    material().write(&mut values);
    for (name, mut words) in [("view", bits(&out)), ("material", bits(&values))] {
        words.truncate(module.words_of(name).expect("a block of the template"));
        module.bind(name, words);
    }
    module.bind("lighting", row.bytes().chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect());
    let mut block = [0; SHADOWS_BYTES];
    pack_shadows(&one_map(), &mut block);
    module.bind("shadows", block.chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect());
    module.bind("lights", records.iter().flat_map(|record| *record.words()).collect());
    module.bind("clusters", clusters);
    let arguments: Vec<u32> = module
        .parameters("colour")
        .iter()
        .flat_map(|(name, _)| match name.as_str() {
            "position" => bits(&[pixel.frag[0] as f32, pixel.frag[1] as f32, 0.5, 1.0]),
            "world_position" => bits(&single(pixel.position)),
            "normal" => bits(&single(pixel.normal)),
            "view_z" => bits(&[pixel.depth() as f32]),
            "front" => vec![1],
            "flags" => vec![0],
            "lit" => vec![pixel.layers, pixel.lit],
            other => panic!("{other}"),
        })
        .collect();
    let colour = module.call("colour", &arguments);
    [0, 1, 2].map(|k| match colour[k] {
        Literal::F32(v) => f64::from(v),
        other => panic!("{other:?}"),
    })
}

fn text() -> String {
    render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text()
}

fn close(got: V3, wanted: V3) -> bool {
    got.iter().zip(wanted).all(|(got, wanted)| (got - wanted).abs() <= 1e-3 * wanted.abs() + 1e-6)
}

/// A light about `pixel`, that may reach it or not.
fn lamp(rng: &mut Rng, pixel: &Pixel, k: usize) -> Lamp {
    let range = if k == 5 { 0.0 } else { rng.within(0.5, 8.0) };
    // up to a quarter past its reach; a fifth of them on the far side of the surface
    let off = rng.within(0.05, 1.25) * if range > 0.0 { range } else { 12.0 };
    let mut way = rng.way();
    if k % 5 != 0 && dot(way, pixel.normal) < 0.0 {
        way = way.map(|v| -v);
    }
    let outer = rng.within(0.2, 3.0);
    Lamp {
        kind: if k % 2 == 1 { SPOT } else { POINT },
        at: add(pixel.position, way, off),
        range,
        colour: [0; 3].map(|_| rng.within(0.1, 6.0)),
        layers: if k % 7 == 3 { 0b1010 } else { [u32::MAX, 0b0100][k % 2] },
        // about the way to the pixel
        direction: unit(add(way.map(|v| -v), rng.way(), 0.7)),
        angles: [outer, outer * rng.within(0.0, 0.95)],
    }
}

#[test]
fn a_pixels_colour_is_the_sum_over_every_light_that_reaches_it_wherever_it_is() {
    let text = text();
    let mut rng = Rng(0x1234_5678_9abc_def1);
    let (mut several, mut brightest) = (0, 0.0f64);
    for turn in 0..300 {
        let pixel = Pixel::random(&mut rng, turn, turn % 2 == 0 || turn % 3 == 0);
        let mut lamps: Vec<Lamp> = (0..12).map(|k| lamp(&mut rng, &pixel, k)).collect();
        if turn % 4 == 0 {
            // the eye and the pixel inside a light's reach, and the eye almost in the light
            let reach = 2.0 * pixel.depth() + 40.0;
            lamps.push(Lamp { kind: POINT, at: add(pixel.eye, rng.way(), 1e-3), range: reach, ..lamps[0] });
        }
        let reach = |lamp: &Lamp| lamp.layers & pixel.layers != 0 && lamp.reaching(pixel.position).0 > 0.0;
        several += usize::from(lamps.iter().filter(|lamp| reach(lamp)).count() > 3);
        let wanted = by_hand(&pixel, &lamps);
        brightest = brightest.max(wanted[0]);

        let mut records: Vec<LightRecord> = lamps.iter().map(Lamp::record).collect();
        let blinding = Lamp { kind: POINT, at: add(pixel.position, pixel.normal, 0.5), range: 1e3, colour: [1e4; 3], layers: u32::MAX, ..lamps[0] };
        records.push(blinding.record());
        let (endless, named): (Vec<u16>, Vec<u16>) =
            (0..lamps.len() as u16).partition(|&at| lamps[usize::from(at)].range == 0.0);
        let (row, clusters) = clustered(&pixel, &endless, &named, lamps.len() as u16);
        let got = shaded(&text, &pixel, &row, &records, clusters);
        assert!(close(got, wanted), "turn {turn}: {got:?}, not {wanted:?}: {pixel:?}");
    }
    assert!(several > 150 && brightest > 1.0, "{several} {brightest}");
}

#[test]
fn a_depth_out_of_the_slices_in_the_buffer_is_lit_by_no_local_light() {
    let text = text();
    let pixel = Pixel::random(&mut Rng(77), 0, false);
    let near = Lamp { kind: POINT, at: add(pixel.position, pixel.normal, 0.5), range: 3.0, colour: [1.0; 3], layers: u32::MAX, direction: [0.0, 0.0, 1.0], angles: [1.0, 0.5] };
    let (row, clusters) = clustered(&pixel, &[], &[0], 0);
    let lit = |row: &LightingRow| shaded(&text, &pixel, row, &[near.record()], clusters.clone());
    assert!(lit(&row)[0] > 0.1);
    let slice = pixel.cluster()[2] as u32;
    for (first, held) in [(slice + 1, 1), (slice - 2, 2), (0, slice)] {
        let mut elsewhere = row;
        elsewhere.cluster_refs[1] = first;
        elsewhere.cluster_refs[2] = held;
        assert_eq!(lit(&elsewhere), [0.0; 3], "slices {first} and {held} on");
    }
    // and none of a view that has no clusters
    let mut without = row;
    without.counts[0] = flag::SPECULAR;
    assert_eq!(lit(&without), [0.0; 3]);
}

#[test]
fn the_ambient_lights_of_the_pixels_layers_are_irradiance_with_no_highlight() {
    let text = text();
    let pixel = Pixel::random(&mut Rng(5), 0, false);
    let ambient = |colour: [f32; 3], layers| LightRecord {
        colour,
        layers,
        kind: LightRecord::kind(AMBIENT, 0, 1),
        ..LightRecord::default()
    };
    let records = [ambient([100.0; 3], u32::MAX), ambient([0.5, 0.0, 0.0], 0b0100), ambient([0.0, 9.0, 9.0], 0b1010)];
    let mut row = LightingRow::NONE;
    row.counts[0] = flag::SPECULAR;
    row.ambient_radiance = [0.25, 0.5, 1.0, 0.0];
    row.ambient_masked = [1, 2, 0, 0];
    let got = shaded(&text, &pixel, &row, &records, vec![0]);
    let wanted = [0.75 * ALBEDO[0], 0.5 * ALBEDO[1], ALBEDO[2]];
    assert!(close(got, wanted), "{got:?}, not {wanted:?}");
}

/// A sun passes over an instance on none of its layers, and with a map lets no shadow fall on one that receives none:
/// neither reads the map.
#[test]
fn a_sun_off_the_pixels_layers_and_a_shadow_on_what_receives_none_are_read_by_nobody() {
    let text = text();
    let pixel = Pixel { lit: 0, ..Pixel::random(&mut Rng(9), 0, false) };
    let mut row = LightingRow::NONE;
    row.counts = [flag::SPECULAR, 2, 0, 0];
    let sun = |direction: V3, layers| Sun {
        direction: { let [x, y, z] = single(direction); [x, y, z, Sun::RADIUS] },
        radiance: [2.0, 1.0, 0.5, 0.0],
        // the map of `one_map`
        which: [3, 1, layers, 0],
    };
    let down = pixel.normal.map(|v| -v);
    row.suns[0] = sun(down, 0b1000);
    row.suns[1] = sun(down, 0b0001);
    let got = shaded(&text, &pixel, &row, &[LightRecord::default()], vec![0]);
    let each = reflected(&pixel, pixel.normal);
    let wanted = [2.0 * each[0], each[1], 0.5 * each[2]];
    assert!(close(got, wanted), "{got:?}, not {wanted:?}");
}
