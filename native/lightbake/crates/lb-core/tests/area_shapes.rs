//! Area light shapes (ADR 0785 §3.4): rectangles, discs and tubes emit their analytic power (radiance × π × area), and a
//! disc and a tube light a plane as a numeric integration of their form factors says.
mod common;
use common::{ground_texel, material, Builder};
use lb_core::{AtlasBake, AtlasResult, AtlasSettings, Scene, LIGHT_FLOATS};
use std::f32::consts::PI;
use std::sync::atomic::AtomicBool;

/// Light type codes (`lights[i * LIGHT_FLOATS]`): 3 rectangle, 4 disc, 5 tube.
const RECT: f32 = 3.0;
const DISC: f32 = 4.0;
const TUBE: f32 = 5.0;

fn bake(scene: &Scene, atlas: u32, n: u32, samples: u32) -> AtlasResult {
    let settings = AtlasSettings {
        atlas,
        width: n,
        height: n,
        samples,
        bounces: 0,
        directional: false,
        denoise: false,
        seed: 7,
    };
    let mut b = AtlasBake::new(scene, settings).unwrap();
    assert!(b.bake_all(scene, &|_, _| {}, &AtomicBool::new(false)));
    b.finish(scene)
}

/// An area light record: `kind`, radiance `radiance`, centre `pos`, facing `dir` (the node's +Z), width axis `x_axis`
/// (the node's +X), `width` and `height` (a disc's axes; a tube's length and diameter).
fn area_light(
    kind: f32,
    radiance: f32,
    pos: [f32; 3],
    dir: [f32; 3],
    x_axis: [f32; 3],
    width: f32,
    height: f32,
) -> [f32; LIGHT_FLOATS] {
    let mut f = [0.0; LIGHT_FLOATS];
    f[0] = kind;
    f[1..4].copy_from_slice(&[radiance; 3]);
    f[4..7].copy_from_slice(&pos);
    f[7..10].copy_from_slice(&dir);
    f[10..13].copy_from_slice(&x_axis);
    f[17] = width;
    f[18] = height;
    f
}

/// Flux over π through a closed box of half-size `b` around the light: each inward face is its own `n × n` atlas, and
/// the sum of its texels' irradiance over π times their area is the power the faces receive, over π.
fn flux_over_pi(light: [f32; LIGHT_FLOATS], b: f32, n: u32, samples: u32) -> f32 {
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    let faces: [([f32; 3], [f32; 3], [f32; 3]); 6] = [
        ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
        ([-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
        ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
        ([0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
        ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
        ([0.0, 0.0, -1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
    ];
    for (f, (nrm, u, v)) in faces.iter().enumerate() {
        let corner = [0, 1, 2].map(|k| nrm[k] * b - u[k] * b - v[k] * b);
        s.quad(
            corner,
            u.map(|x| x * 2.0 * b),
            v.map(|x| x * 2.0 * b),
            nrm.map(|x| -x),
            [0.0, 0.0],
            [1.0, 1.0],
            m,
            f as u32,
        );
    }
    s.light(light);
    let scene = s.scene();
    let texel_area = (2.0 * b / n as f32).powi(2);
    let mut sum = 0.0f64;
    for atlas in 0..6 {
        let r = bake(&scene, atlas, n, samples);
        for t in r.irradiance.chunks_exact(3) {
            sum += t[0] as f64;
        }
    }
    (sum * texel_area as f64) as f32
}

#[test]
fn each_shape_emits_its_analytic_power() {
    let radiance = 2.0;
    let (w, h) = (1.2f32, 0.8f32);
    let r = h / 2.0;
    // (kind, emitting area): a one-sided Lambertian emitter of radiance L and area A sends out π·L·A.
    let cases = [
        (RECT, w * h),
        (DISC, PI * w * h / 4.0),
        (TUBE, 2.0 * PI * r * w + 2.0 * PI * r * r),
    ];
    for (kind, area) in cases {
        let light = area_light(
            kind,
            radiance,
            [0.2, -0.1, 0.15],
            [0.0, -1.0, 0.0],
            [0.6, 0.0, 0.8],
            w,
            h,
        );
        let got = flux_over_pi(light, 3.0, 16, 512);
        let expect = radiance * area;
        assert!(
            (got - expect).abs() <= 0.02 * expect,
            "shape {kind}: flux / π {got} vs {expect}"
        );
    }
}

/// The form factor (irradiance over π per unit radiance) at `p` (normal +Y) from an emitter, by the midpoint rule over
/// `patches`: each `(point, unit normal, area)`. Only the emitter's front faces the receiver: cosines on both sides.
fn form_factor(p: [f32; 3], patches: &[([f32; 3], [f32; 3], f32)]) -> f32 {
    let mut f = 0.0f64;
    for &(q, n, da) in patches {
        let w = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        let d2 = w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
        let d = d2.sqrt();
        let cos_r = w[1] / d;
        let cos_e = -(n[0] * w[0] + n[1] * w[1] + n[2] * w[2]) / d;
        if cos_r > 0.0 && cos_e > 0.0 {
            f += (cos_r * cos_e * da / (PI * d2)) as f64;
        }
    }
    f as f32
}

/// A disc (ellipse with half-axes `a` along `ex`, `b` along `ey`) centred on `c`, normal `n`, as polar patches.
fn disc_patches(
    c: [f32; 3],
    ex: [f32; 3],
    ey: [f32; 3],
    n: [f32; 3],
    a: f32,
    b: f32,
    out: &mut Vec<([f32; 3], [f32; 3], f32)>,
) {
    let (nr, nt) = (120, 240);
    for i in 0..nr {
        let rho = (i as f32 + 0.5) / nr as f32;
        for j in 0..nt {
            let th = 2.0 * PI * (j as f32 + 0.5) / nt as f32;
            let (x, y) = (a * rho * th.cos(), b * rho * th.sin());
            let q = [0, 1, 2].map(|k| c[k] + ex[k] * x + ey[k] * y);
            let da = a * b * rho * (1.0 / nr as f32) * (2.0 * PI / nt as f32);
            out.push((q, n, da));
        }
    }
}

/// Bakes `light` onto `ground(2)` at 8 × 8 with `samples` per texel and checks every texel against the form factor of
/// `patches`.
fn check_plane(
    light: [f32; LIGHT_FLOATS],
    radiance: f32,
    patches: &[([f32; 3], [f32; 3], f32)],
    samples: u32,
) {
    let (h, n) = (2.0, 8usize);
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(h, m);
    s.light(light);
    let r = bake(&s.scene(), 0, n as u32, samples);
    for y in 0..n {
        for x in 0..n {
            let (px, pz) = ground_texel(h, n, x, y);
            let expect = radiance * form_factor([px, 0.0, pz], patches);
            let got = r.irradiance[(y * n + x) * 3];
            assert!(
                (got - expect).abs() <= 0.04 * expect + 2e-3,
                "texel ({x}, {y}): {got} vs {expect}"
            );
        }
    }
}

#[test]
fn a_disc_light_matches_the_integrated_form_factor() {
    // An ellipse 1.4 × 0.8 m, 1 m above the plane, facing down, its width axis turned 30° about Y.
    let radiance = 2.0;
    let (w, hgt, c) = (1.4f32, 0.8f32, [0.3f32, 1.0, -0.2]);
    let (s30, c30) = (0.5f32, 0.75f32.sqrt());
    let ex = [c30, 0.0, s30];
    let dir = [0.0, -1.0, 0.0];
    // The height axis completes the frame as the baker's does: dir × ex.
    let ey = [
        dir[1] * ex[2] - dir[2] * ex[1],
        dir[2] * ex[0] - dir[0] * ex[2],
        dir[0] * ex[1] - dir[1] * ex[0],
    ];
    let mut patches = Vec::new();
    disc_patches(c, ex, ey, dir, w / 2.0, hgt / 2.0, &mut patches);
    // On the axis of a circular disc the form factor is r² / (h² + r²): the quadrature's sanity check.
    let mut circle = Vec::new();
    disc_patches([0.0, 1.0, 0.0], ex, ey, dir, 0.5, 0.5, &mut circle);
    let on_axis = form_factor([0.0, 0.0, 0.0], &circle);
    assert!((on_axis - 0.25 / 1.25).abs() < 1e-4, "{on_axis}");
    check_plane(
        area_light(DISC, radiance, c, dir, ex, w, hgt),
        radiance,
        &patches,
        4096,
    );
}

#[test]
fn a_tube_light_matches_the_integrated_form_factor() {
    // A tube 1.5 m long and 0.4 m across along (cos 30°, 0, sin 30°), its axis 1 m above the plane; it emits all round,
    // its flat ends included.
    let radiance = 2.0;
    let (len, diam, c) = (1.5f32, 0.4f32, [-0.2f32, 1.0, 0.1]);
    let r = diam / 2.0;
    let (s30, c30) = (0.5f32, 0.75f32.sqrt());
    let t = [c30, 0.0, s30];
    let (u, v) = ([0.0f32, 1.0, 0.0], [-s30, 0.0, c30]);
    let mut patches = Vec::new();
    let (nl, nphi) = (300, 360);
    for i in 0..nl {
        let x = len * ((i as f32 + 0.5) / nl as f32 - 0.5);
        for j in 0..nphi {
            let phi = 2.0 * PI * (j as f32 + 0.5) / nphi as f32;
            let n = [0, 1, 2].map(|k| u[k] * phi.cos() + v[k] * phi.sin());
            let q = [0, 1, 2].map(|k| c[k] + t[k] * x + n[k] * r);
            patches.push((q, n, r * (len / nl as f32) * (2.0 * PI / nphi as f32)));
        }
    }
    for side in [-1.0f32, 1.0] {
        let end = [0, 1, 2].map(|k| c[k] + t[k] * side * len / 2.0);
        disc_patches(end, u, v, t.map(|k| k * side), r, r, &mut patches);
    }
    check_plane(
        area_light(TUBE, radiance, c, v, t, len, diam),
        radiance,
        &patches,
        // Uniform area sampling sends about half the tube's samples to its far side: more of them for the same noise.
        16384,
    );
}
