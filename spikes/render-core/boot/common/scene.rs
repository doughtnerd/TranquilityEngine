// Shared by the wgpu and the raw web-sys renderers: same scene, same bytes.
pub const WGSL: &str = include_str!("scene.wgsl");
pub const GRID: u32 = 64;
pub const INSTANCES: u32 = GRID * GRID;
pub const W: u32 = 1280;
pub const H: u32 = 720;

/// 24 vertices (pos xyz, normal xyz) and 36 indices.
pub fn cube() -> (Vec<f32>, Vec<u16>) {
    let faces: [([f32; 3], [f32; 3], [f32; 3]); 6] = [
        ([1., 0., 0.], [0., 1., 0.], [0., 0., 1.]),
        ([-1., 0., 0.], [0., 0., 1.], [0., 1., 0.]),
        ([0., 1., 0.], [0., 0., 1.], [1., 0., 0.]),
        ([0., -1., 0.], [1., 0., 0.], [0., 0., 1.]),
        ([0., 0., 1.], [1., 0., 0.], [0., 1., 0.]),
        ([0., 0., -1.], [0., 1., 0.], [1., 0., 0.]),
    ];
    let (mut v, mut idx) = (Vec::new(), Vec::new());
    for (fi, (n, a, b)) in faces.iter().enumerate() {
        for (sa, sb) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
            for k in 0..3 {
                v.push(n[k] * 0.5 + a[k] * sa * 0.5 + b[k] * sb * 0.5);
            }
            v.extend_from_slice(n);
        }
        let o = (fi * 4) as u16;
        idx.extend_from_slice(&[o, o + 1, o + 2, o, o + 2, o + 3]);
    }
    (v, idx)
}

/// offset xyz + scale, colour rgba.
pub fn instances() -> Vec<f32> {
    let mut v = Vec::with_capacity(INSTANCES as usize * 8);
    for z in 0..GRID {
        for x in 0..GRID {
            let (fx, fz) = (x as f32 - GRID as f32 / 2., z as f32 - GRID as f32 / 2.);
            let h = ((fx * 0.35).sin() + (fz * 0.27).cos()) * 1.5;
            v.extend_from_slice(&[fx * 1.5, h, fz * 1.5, 0.9]);
            v.extend_from_slice(&[(x as f32) / GRID as f32, 0.5 + 0.5 * h / 3., (z as f32) / GRID as f32, 1.]);
        }
    }
    v
}

fn mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut o = [0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            for k in 0..4 {
                o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
            }
        }
    }
    o
}

/// mvp (column-major) + light direction, padded to 24 floats.
pub fn uniforms(t: f64, aspect: f32) -> [f32; 24] {
    let (f, n, fa) = (1.0 / (0.5f32 * 1.0).tan(), 0.1f32, 400.0f32);
    let proj = [
        f / aspect, 0., 0., 0., 0., f, 0., 0., 0., 0., fa / (n - fa), -1., 0., 0., n * fa / (n - fa), 0.,
    ];
    let a = (t * 0.2) as f32;
    let (s, c) = (a.sin(), a.cos());
    // Orbit camera at radius 70, height 40, looking at the origin.
    let eye = [70. * s, 40., 70. * c];
    let fwd = {
        let l = (eye[0] * eye[0] + eye[1] * eye[1] + eye[2] * eye[2]).sqrt();
        [-eye[0] / l, -eye[1] / l, -eye[2] / l]
    };
    let right = {
        let r = [fwd[1] * 0. - fwd[2] * 1., fwd[2] * 0. - fwd[0] * 0., fwd[0] * 1. - fwd[1] * 0.];
        let l = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt();
        [r[0] / l, r[1] / l, r[2] / l]
    };
    let up = [
        right[1] * fwd[2] - right[2] * fwd[1],
        right[2] * fwd[0] - right[0] * fwd[2],
        right[0] * fwd[1] - right[1] * fwd[0],
    ];
    let d = |p: [f32; 3], q: [f32; 3]| p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    let view = [
        right[0], up[0], -fwd[0], 0., right[1], up[1], -fwd[1], 0., right[2], up[2], -fwd[2], 0.,
        -d(right, eye), -d(up, eye), d(fwd, eye), 1.,
    ];
    let m = mul(&proj, &view);
    let mut o = [0f32; 24];
    o[..16].copy_from_slice(&m);
    o[16..20].copy_from_slice(&[-0.4, -0.8, -0.3, 0.]);
    o
}
