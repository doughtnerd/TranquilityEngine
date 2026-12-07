//! Scene builders shared by the integration tests.
#![allow(dead_code, clippy::too_many_arguments)]
use lb_core::{Scene, SceneInput, LIGHT_FLOATS, MATERIAL_FLOATS, NOT_LIGHTMAPPED};

/// Flat buffers under construction.
#[derive(Default, Clone)]
pub struct Builder {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub uv2: Vec<f32>,
    pub indices: Vec<u32>,
    pub triangles: Vec<u32>,
    pub materials: Vec<f32>,
    pub lights: Vec<f32>,
    pub env: (u32, u32, Vec<f32>),
}

pub fn material(albedo: [f32; 3], emission: [f32; 3], two_sided: bool) -> [f32; MATERIAL_FLOATS] {
    [
        albedo[0],
        albedo[1],
        albedo[2],
        1.0,
        emission[0],
        emission[1],
        emission[2],
        0.0,
        two_sided as u32 as f32,
        0.0,
        0.0,
        0.0,
    ]
}

impl Builder {
    pub fn new() -> Self {
        Builder {
            env: (0, 0, Vec::new()),
            ..Default::default()
        }
    }

    pub fn add_material(&mut self, m: [f32; MATERIAL_FLOATS]) -> u32 {
        self.materials.extend_from_slice(&m);
        (self.materials.len() / MATERIAL_FLOATS - 1) as u32
    }

    /// A quad `corner, corner + a, corner + a + b, corner + b` with normal `n`, UV2 spanning `uv0..uv1`, two triangles.
    pub fn quad(
        &mut self,
        corner: [f32; 3],
        a: [f32; 3],
        b: [f32; 3],
        n: [f32; 3],
        uv0: [f32; 2],
        uv1: [f32; 2],
        material: u32,
        atlas: u32,
    ) {
        let base = (self.positions.len() / 3) as u32;
        let corners = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)];
        for (s, t) in corners {
            for k in 0..3 {
                self.positions.push(corner[k] + a[k] * s + b[k] * t);
            }
            self.normals.extend_from_slice(&n);
            self.uv2.push(uv0[0] + (uv1[0] - uv0[0]) * s);
            self.uv2.push(uv0[1] + (uv1[1] - uv0[1]) * t);
        }
        self.indices
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        self.triangles
            .extend_from_slice(&[material, atlas, material, atlas]);
    }

    /// The plane y = 0 from (-h, -h) to (h, h) in x, z, facing +Y, UV2 = ((x + h) / 2h, (z + h) / 2h), in atlas 0.
    pub fn ground(&mut self, h: f32, material: u32) {
        self.quad(
            [-h, 0.0, -h],
            [2.0 * h, 0.0, 0.0],
            [0.0, 0.0, 2.0 * h],
            [0.0, 1.0, 0.0],
            [0.0, 0.0],
            [1.0, 1.0],
            material,
            0,
        );
    }

    /// A cube of half-size `h` centred on `c`, faces facing inward (`inward`) or outward, not lightmapped unless
    /// `atlas` is given (each face then takes a sixth of the atlas's width).
    pub fn cube(&mut self, c: [f32; 3], h: f32, inward: bool, material: u32, atlas: Option<u32>) {
        let s = if inward { -1.0 } else { 1.0 };
        let faces: [([f32; 3], [f32; 3], [f32; 3]); 6] = [
            ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
            ([-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
            ([0.0, 0.0, -1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
        ];
        for (f, (n, u, v)) in faces.iter().enumerate() {
            let corner = [0, 1, 2].map(|k| c[k] + n[k] * h - u[k] * h - v[k] * h);
            let a = u.map(|x| x * 2.0 * h);
            let b = v.map(|x| x * 2.0 * h);
            let nn = n.map(|x| x * s);
            let (uv0, uv1, at) = match atlas {
                Some(at) => (
                    [f as f32 / 6.0 + 0.01, 0.02],
                    [(f + 1) as f32 / 6.0 - 0.01, 0.98],
                    at,
                ),
                None => ([0.0, 0.0], [1.0, 1.0], NOT_LIGHTMAPPED),
            };
            self.quad(corner, a, b, nn, uv0, uv1, material, at);
        }
    }

    pub fn light(&mut self, f: [f32; LIGHT_FLOATS]) {
        self.lights.extend_from_slice(&f);
    }

    pub fn point_light(&mut self, pos: [f32; 3], color: [f32; 3], radius: f32, range: f32) {
        let mut f = [0.0; LIGHT_FLOATS];
        f[0] = 1.0;
        f[1..4].copy_from_slice(&color);
        f[4..7].copy_from_slice(&pos);
        f[13] = range;
        f[14] = radius;
        self.light(f);
    }

    pub fn directional_light(&mut self, dir: [f32; 3], color: [f32; 3], angular_radius: f32) {
        let mut f = [0.0; LIGHT_FLOATS];
        f[0] = 0.0;
        f[1..4].copy_from_slice(&color);
        f[7..10].copy_from_slice(&dir);
        f[14] = angular_radius;
        self.light(f);
    }

    pub fn uniform_env(&mut self, c: [f32; 3]) {
        self.env = (1, 1, c.to_vec());
    }

    pub fn input(&self) -> SceneInput<'_> {
        SceneInput {
            positions: &self.positions,
            normals: &self.normals,
            uv2: &self.uv2,
            indices: &self.indices,
            triangles: &self.triangles,
            vertex_colors: &[],
            materials: &self.materials,
            lights: &self.lights,
            env_width: self.env.0,
            env_height: self.env.1,
            environment: &self.env.2,
        }
    }

    pub fn scene(&self) -> Scene {
        Scene::new(&self.input()).expect("valid scene")
    }
}

/// Texel `(x, y)`'s centre on `ground(h)`'s plane at atlas size `n × n`, as (x, z).
pub fn ground_texel(h: f32, n: usize, x: usize, y: usize) -> (f32, f32) {
    let u = (x as f32 + 0.5) / n as f32;
    let v = (y as f32 + 0.5) / n as f32;
    (-h + 2.0 * h * u, -h + 2.0 * h * v)
}
