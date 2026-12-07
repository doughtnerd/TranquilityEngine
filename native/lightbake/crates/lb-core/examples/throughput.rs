//! Measures bake throughput (rays per second) on a room with a few thousand triangles: a lightmapped floor and walls,
//! 64 boxes and a tessellated ground cloth as occluders, a sun, a point light and a sky.
//!
//! `cargo run --release -p lb-core --example throughput [--features threads] -- [size] [samples] [bounces]`
use lb_core::{AtlasBake, AtlasSettings, Scene, SceneInput, LIGHT_FLOATS, NOT_LIGHTMAPPED};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

struct B {
    p: Vec<f32>,
    n: Vec<f32>,
    uv: Vec<f32>,
    i: Vec<u32>,
    t: Vec<u32>,
}

impl B {
    #[allow(clippy::too_many_arguments)]
    fn quad(
        &mut self,
        c: [f32; 3],
        a: [f32; 3],
        b: [f32; 3],
        n: [f32; 3],
        uv0: [f32; 2],
        uv1: [f32; 2],
        atlas: u32,
    ) {
        let base = (self.p.len() / 3) as u32;
        for (s, t) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
            for k in 0..3 {
                self.p.push(c[k] + a[k] * s + b[k] * t);
            }
            self.n.extend_from_slice(&n);
            self.uv.extend_from_slice(&[
                uv0[0] + (uv1[0] - uv0[0]) * s,
                uv0[1] + (uv1[1] - uv0[1]) * t,
            ]);
        }
        self.i
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        self.t.extend_from_slice(&[0, atlas, 0, atlas]);
    }
    fn cube(&mut self, c: [f32; 3], h: f32) {
        let f: [([f32; 3], [f32; 3], [f32; 3]); 6] = [
            ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
            ([-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
            ([0.0, 0.0, -1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
        ];
        for (n, u, v) in f {
            let corner = [0, 1, 2].map(|k| c[k] + n[k] * h - u[k] * h - v[k] * h);
            self.quad(
                corner,
                u.map(|x| x * 2.0 * h),
                v.map(|x| x * 2.0 * h),
                n,
                [0.0; 2],
                [1.0; 2],
                NOT_LIGHTMAPPED,
            );
        }
    }
}

fn main() {
    let args: Vec<u32> = std::env::args()
        .skip(1)
        .filter_map(|a| a.parse().ok())
        .collect();
    let size = *args.first().unwrap_or(&256);
    let samples = *args.get(1).unwrap_or(&64);
    let bounces = *args.get(2).unwrap_or(&3);
    let mut b = B {
        p: vec![],
        n: vec![],
        uv: vec![],
        i: vec![],
        t: vec![],
    };
    // Floor (left half of the atlas) and the back wall (right half), lightmapped.
    b.quad(
        [-5.0, 0.0, -5.0],
        [10.0, 0.0, 0.0],
        [0.0, 0.0, 10.0],
        [0.0, 1.0, 0.0],
        [0.01, 0.01],
        [0.49, 0.99],
        0,
    );
    b.quad(
        [-5.0, 0.0, 5.0],
        [10.0, 0.0, 0.0],
        [0.0, 4.0, 0.0],
        [0.0, 0.0, -1.0],
        [0.51, 0.01],
        [0.99, 0.99],
        0,
    );
    // Side walls, occluders only.
    b.quad(
        [-5.0, 0.0, -5.0],
        [0.0, 0.0, 10.0],
        [0.0, 4.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0; 2],
        [1.0; 2],
        NOT_LIGHTMAPPED,
    );
    b.quad(
        [5.0, 0.0, -5.0],
        [0.0, 0.0, 10.0],
        [0.0, 4.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0; 2],
        [1.0; 2],
        NOT_LIGHTMAPPED,
    );
    for gx in 0..8 {
        for gz in 0..8 {
            b.cube([-4.0 + gx as f32 * 1.1, 0.3, -4.0 + gz as f32 * 1.1], 0.25);
        }
    }
    // A tessellated cloth hovering at 3 m with holes (3200 triangles).
    for gx in 0..40 {
        for gz in 0..40 {
            if (gx + gz) % 3 != 0 {
                let (x, z) = (-5.0 + gx as f32 * 0.25, -5.0 + gz as f32 * 0.25);
                b.quad(
                    [x, 3.0 + 0.1 * (x * 0.7).sin(), z],
                    [0.2, 0.0, 0.0],
                    [0.0, 0.0, 0.2],
                    [0.0, -1.0, 0.0],
                    [0.0; 2],
                    [1.0; 2],
                    NOT_LIGHTMAPPED,
                );
            }
        }
    }
    let materials = [
        0.6f32, 0.6, 0.6, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
    ];
    let mut lights = vec![0.0f32; LIGHT_FLOATS * 2];
    lights[1..4].copy_from_slice(&[3.0, 2.8, 2.5]);
    lights[7..10].copy_from_slice(&[0.4, -1.0, 0.3]);
    lights[14] = 0.0046;
    lights[LIGHT_FLOATS] = 1.0;
    lights[LIGHT_FLOATS + 1..LIGHT_FLOATS + 4].copy_from_slice(&[5.0, 4.0, 3.0]);
    lights[LIGHT_FLOATS + 4..LIGHT_FLOATS + 7].copy_from_slice(&[0.0, 2.0, 0.0]);
    lights[LIGHT_FLOATS + 13] = 12.0;
    lights[LIGHT_FLOATS + 14] = 0.1;
    let env = [0.4f32, 0.5, 0.7];
    let scene = Scene::new(&SceneInput {
        positions: &b.p,
        normals: &b.n,
        uv2: &b.uv,
        indices: &b.i,
        triangles: &b.t,
        vertex_colors: &[],
        materials: &materials,
        lights: &lights,
        env_width: 1,
        env_height: 1,
        environment: &env,
    })
    .expect("scene");
    let settings = AtlasSettings {
        atlas: 0,
        width: size,
        height: size,
        samples,
        bounces,
        directional: true,
        denoise: true,
        seed: 1,
    };
    let mut bake = AtlasBake::new(&scene, settings).expect("bake");
    let texels = bake.covered_count();
    let start = Instant::now();
    bake.bake_all(&scene, &|_, _| {}, &AtomicBool::new(false));
    let traced = start.elapsed().as_secs_f64();
    let finish = Instant::now();
    let r = bake.finish(&scene);
    let post = finish.elapsed().as_secs_f64();
    println!(
        "{} triangles, {size}² atlas, {texels} texels, {samples} samples, {bounces} bounces, threads: {}",
        scene.triangle_count(),
        cfg!(feature = "threads")
    );
    println!(
        "traced {} rays in {traced:.2} s: {:.2} Mrays/s; denoise + seams + dilation {post:.2} s",
        r.rays,
        r.rays as f64 / traced / 1e6
    );
}
