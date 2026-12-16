//! ADR 0784 §1: hand cases of the mesh-field build, checked through `msdf_core::build` against exact distances.
use lb_core::bvh::Bvh;
use lb_core::math::Vec3;
use msdf_core::{
    build, decode_distance, BuildError, MeshField, Settings, BAND_VOXELS, FLAG_OPEN,
    FLAG_TWO_SIDED, RESOLUTION_MAX,
};

/// A triangle mesh: xyz positions and triangles, written with right-hand normals outward; `field` builds it in the
/// engine's winding (ADR 0546: right-hand normals inward), its `flipped` form.
struct Mesh {
    positions: Vec<f32>,
    indices: Vec<u32>,
}

impl Mesh {
    fn quad(&mut self, a: [f32; 3], b: [f32; 3], c: [f32; 3], d: [f32; 3]) {
        let base = (self.positions.len() / 3) as u32;
        for p in [a, b, c, d] {
            self.positions.extend_from_slice(&p);
        }
        self.indices
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    /// The same triangles wound the other way.
    fn flipped(&self) -> Mesh {
        let mut indices = self.indices.clone();
        for t in indices.chunks_exact_mut(3) {
            t.swap(1, 2);
        }
        Mesh {
            positions: self.positions.clone(),
            indices,
        }
    }
}

/// An axis-aligned box of half-extents `h` around the origin, outward; `skip_top` leaves its +Y face open.
fn cuboid(h: [f32; 3], skip_top: bool) -> Mesh {
    let [x, y, z] = h;
    let mut m = Mesh {
        positions: vec![],
        indices: vec![],
    };
    // Each face counter-clockwise seen from outside.
    m.quad([x, -y, -z], [x, y, -z], [x, y, z], [x, -y, z]); // +X
    m.quad([-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]); // -X
    if !skip_top {
        m.quad([-x, y, -z], [-x, y, z], [x, y, z], [x, y, -z]); // +Y
    }
    m.quad([-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]); // -Y
    m.quad([-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]); // +Z
    m.quad([-x, -y, -z], [-x, y, -z], [x, y, -z], [x, -y, -z]); // -Z
    m
}

/// A UV sphere of radius `r` around the origin, outward.
fn sphere(r: f32, segments: u32, rings: u32) -> Mesh {
    let mut positions = vec![];
    for j in 0..=rings {
        let theta = std::f32::consts::PI * j as f32 / rings as f32;
        for i in 0..=segments {
            let phi = 2.0 * std::f32::consts::PI * i as f32 / segments as f32;
            positions.extend_from_slice(&[
                r * theta.sin() * phi.cos(),
                r * theta.cos(),
                r * theta.sin() * phi.sin(),
            ]);
        }
    }
    let row = segments + 1;
    let mut indices = vec![];
    for j in 0..rings {
        for i in 0..segments {
            let a = j * row + i;
            let b = a + row;
            // theta grows downward (y falls), phi turns from +x toward +z: (a, a+1, b) is outward.
            indices.extend_from_slice(&[a, a + 1, b, a + 1, b + 1, b]);
        }
    }
    Mesh { positions, indices }
}

/// A one-sided quad in the plane z = 0, of half-size `h`, facing +Z.
fn quad_z(h: f32) -> Mesh {
    let mut m = Mesh {
        positions: vec![],
        indices: vec![],
    };
    m.quad([-h, -h, 0.0], [h, -h, 0.0], [h, h, 0.0], [-h, h, 0.0]);
    m
}

/// `mesh`'s field, built in the engine's winding.
fn field(mesh: &Mesh, resolution: u32, two_sided: bool) -> MeshField {
    let engine = mesh.flipped();
    build(
        &engine.positions,
        &engine.indices,
        &Settings {
            resolution,
            two_sided,
        },
    )
    .expect("builds")
}

/// Voxel (x, y, z)'s centre and decoded distance in voxels, level 0.
fn at(f: &MeshField, x: u32, y: u32, z: u32) -> (Vec3, f32) {
    let i = (x + f.dims[0] * (y + f.dims[1] * z)) as usize;
    let c = Vec3::new(
        f.min[0] + (x as f32 + 0.5) * f.voxel,
        f.min[1] + (y as f32 + 0.5) * f.voxel,
        f.min[2] + (z as f32 + 0.5) * f.voxel,
    );
    (c, decode_distance(f.voxels[i]))
}

/// Every level-0 voxel's (centre, decoded distance in voxels).
fn voxels(f: &MeshField) -> Vec<(Vec3, f32)> {
    let mut out = vec![];
    for z in 0..f.dims[2] {
        for y in 0..f.dims[1] {
            for x in 0..f.dims[0] {
                out.push(at(f, x, y, z));
            }
        }
    }
    out
}

fn box_sdf(p: Vec3, h: [f32; 3]) -> f32 {
    let q = Vec3::new(p.x.abs() - h[0], p.y.abs() - h[1], p.z.abs() - h[2]);
    let outside = Vec3::new(q.x.max(0.0), q.y.max(0.0), q.z.max(0.0)).length();
    outside + q.x.max(q.y).max(q.z).min(0.0)
}

/// The byte's own error: half a step of 8 voxels over 255 steps, plus float slack.
const QUANTUM: f32 = 2.0 * BAND_VOXELS / 255.0 * 0.5 + 1e-3;

#[test]
fn a_box_is_exact_in_distance_and_sign() {
    let h = [2.0, 1.0, 1.5];
    let f = field(&cuboid(h, false), 32, false);
    // Voxel max(4 / 28, 0.05); the longest axis gets exactly the resolution.
    assert!((f.voxel - 4.0 / 28.0).abs() < 1e-6);
    assert_eq!(f.dims[0], 32);
    assert_eq!(
        f.mip_dims,
        [16, f.dims[1].div_ceil(2), f.dims[2].div_ceil(2)]
    );
    assert_eq!(
        f.flags & FLAG_OPEN,
        0,
        "a closed box makes no virtual surfaces"
    );
    for (c, d) in voxels(&f) {
        let exact = (box_sdf(c, h) / f.voxel).clamp(-BAND_VOXELS, BAND_VOXELS);
        assert!(
            (d - exact).abs() <= QUANTUM,
            "at {c:?}: {d} voxels, exact {exact}"
        );
    }
    // The mip, whose voxel centres fall in the box's face planes here (an on-surface voxel needs no sign).
    let v = f.voxel * 2.0;
    for z in 0..f.mip_dims[2] {
        for y in 0..f.mip_dims[1] {
            for x in 0..f.mip_dims[0] {
                let i = (x + f.mip_dims[0] * (y + f.mip_dims[1] * z)) as usize;
                let c = Vec3::new(
                    f.min[0] + (x as f32 + 0.5) * v,
                    f.min[1] + (y as f32 + 0.5) * v,
                    f.min[2] + (z as f32 + 0.5) * v,
                );
                let exact = (box_sdf(c, h) / v).clamp(-BAND_VOXELS, BAND_VOXELS);
                assert!(
                    (decode_distance(f.mip[i]) - exact).abs() <= QUANTUM,
                    "mip at {c:?}: exact {exact}"
                );
            }
        }
    }
}

#[test]
fn a_sphere_is_close_in_distance_and_sign() {
    let r = 2.0;
    let f = field(&sphere(r, 64, 32), 40, false);
    let mut inside = 0;
    for (c, d) in voxels(&f) {
        let exact = ((c.length() - r) / f.voxel).clamp(-BAND_VOXELS, BAND_VOXELS);
        // The tessellation's own error (under 1 mm at this density) is far below a voxel.
        assert!(
            (d - exact).abs() <= QUANTUM + 0.05,
            "at {c:?}: {d} voxels, exact {exact}"
        );
        if d < 0.0 {
            inside += 1;
        }
    }
    assert!(inside > 0);
    // The centre is deep inside: clamped to the band.
    let mid = f.dims.map(|d| d / 2);
    assert_eq!(at(&f, mid[0], mid[1], mid[2]).1, -BAND_VOXELS);
}

#[test]
fn triangles_are_read_in_the_engine_winding() {
    // The same box wound the other way is inside out: its middle reads as outside (ADR 0546: nothing is flipped).
    let outward = cuboid([1.0, 1.0, 1.0], false);
    let engine = field(&outward, 24, false);
    let other = build(
        &outward.positions,
        &outward.indices,
        &Settings {
            resolution: 24,
            two_sided: false,
        },
    )
    .unwrap();
    let mid = engine.dims.map(|d| d / 2);
    assert_eq!(at(&engine, mid[0], mid[1], mid[2]).1, -BAND_VOXELS);
    assert_eq!(at(&other, mid[0], mid[1], mid[2]).1, BAND_VOXELS);
}

#[test]
fn a_wall_thinner_than_a_voxel_still_stops_a_ray() {
    // 5 cm thick, voxels of 2 / 28 ≈ 7 cm.
    let h = [1.0, 1.0, 0.025];
    let f = field(&cuboid(h, false), 32, false);
    assert!(f.voxel > 2.0 * h[2]);
    let (x, y) = (f.dims[0] / 2, f.dims[1] / 2);
    let line: Vec<f32> = (0..f.dims[2]).map(|z| at(&f, x, y, z).1).collect();
    // A ray along z through the wall meets a voxel within the expand (half a voxel) or inside: it can't step over it.
    let nearest = line.iter().cloned().fold(f32::INFINITY, f32::min);
    assert!(nearest <= 0.5, "the wall's line {line:?}");
    assert!(nearest < 0.0, "the voxel in the wall is inside: {line:?}");
    assert!(
        line[0] > 0.0 && line[line.len() - 1] > 0.0,
        "both sides are outside: {line:?}"
    );
}

#[test]
fn an_open_box_is_still_inside_below_its_opening() {
    let h = [1.0, 1.0, 1.0];
    let f = field(&cuboid(h, true), 32, false);
    let (x, z) = (f.dims[0] / 2, f.dims[2] / 2);
    // Just above the floor, in the middle: most rays hit the walls and floor from inside.
    let (c, d) = (0..f.dims[1])
        .map(|y| at(&f, x, y, z))
        .find(|(c, _)| c.y > -h[1] + 0.5 * f.voxel)
        .unwrap();
    assert!(d < 0.0, "at {c:?}: {d}");
}

#[test]
fn a_one_sided_quad_gets_a_virtual_surface_behind_it() {
    // A 4 m quad facing +Z, and a speck 1 m behind its corner so the field box reaches past the virtual surface.
    let mut mesh = quad_z(2.0);
    let s = 0.02;
    mesh.quad(
        [1.9 - s, 1.9 - s, -1.0],
        [1.9 + s, 1.9 - s, -1.0],
        [1.9 + s, 1.9 + s, -1.0],
        [1.9 - s, 1.9 + s, -1.0],
    );
    let f = field(&mesh, 32, false);
    assert_eq!(f.flags & FLAG_OPEN, FLAG_OPEN);
    let (x, y) = (f.dims[0] / 2, f.dims[1] / 2);
    let mut past_the_virtual_surface = 0;
    for z in 0..f.dims[2] {
        let (c, d) = at(&f, x, y, z);
        let u = c.z.abs() / f.voxel;
        if c.z > 0.0 {
            // In front: plain distance.
            assert!(
                (d - u.min(BAND_VOXELS)).abs() <= QUANTUM,
                "front at {c:?}: {d}"
            );
        } else if u < 2.0 * 4.0 {
            // Behind: a slab 4 voxels thick, then outside again. Past the band of the real face the voxel is far and
            // reads the band's +4: more than the slab's back face is away, but a step of 4 voxels from 4 or more
            // behind still lands in the slab, so no ray steps over it.
            let expected = if u < 4.0 {
                -u.min(4.0 - u)
            } else {
                BAND_VOXELS
            };
            assert!(
                (d - expected).abs() <= QUANTUM,
                "behind at {c:?}: {d}, expected {expected}"
            );
            if u > 2.5 {
                past_the_virtual_surface += 1;
            }
        }
    }
    assert!(
        past_the_virtual_surface > 0,
        "the column reaches past 2.5 voxels behind"
    );
}

#[test]
fn a_two_sided_sheet_is_a_voxel_thick_with_no_back() {
    let f = field(&quad_z(2.0), 32, true);
    assert_eq!(f.flags & FLAG_TWO_SIDED, FLAG_TWO_SIDED);
    assert_eq!(f.flags & FLAG_OPEN, 0);
    let (x, y) = (f.dims[0] / 2, f.dims[1] / 2);
    for z in 0..f.dims[2] {
        let (c, d) = at(&f, x, y, z);
        let expected = (c.z.abs() / f.voxel - 0.5).min(BAND_VOXELS);
        assert!(
            (d - expected).abs() <= QUANTUM,
            "at {c:?}: {d}, expected {expected}"
        );
    }
}

#[test]
fn the_mip_holds_exact_distances_at_twice_the_voxel_and_twice_the_reach() {
    let r = 2.0;
    let f = field(&sphere(r, 64, 32), 40, false);
    let v = f.voxel * 2.0;
    let mut beyond_level0 = 0;
    for z in 0..f.mip_dims[2] {
        for y in 0..f.mip_dims[1] {
            for x in 0..f.mip_dims[0] {
                let i = (x + f.mip_dims[0] * (y + f.mip_dims[1] * z)) as usize;
                let c = Vec3::new(
                    f.min[0] + (x as f32 + 0.5) * v,
                    f.min[1] + (y as f32 + 0.5) * v,
                    f.min[2] + (z as f32 + 0.5) * v,
                );
                let d = decode_distance(f.mip[i]);
                let exact_m = c.length() - r;
                let exact = (exact_m / v).clamp(-BAND_VOXELS, BAND_VOXELS);
                assert!(
                    (d - exact).abs() <= QUANTUM + 0.05,
                    "mip at {c:?}: {d}, exact {exact}"
                );
                // Level 0 clamps past 4 of its voxels; the mip still holds the distance out to 8.
                if exact_m.abs() > BAND_VOXELS * f.voxel && exact.abs() < BAND_VOXELS {
                    beyond_level0 += 1;
                }
            }
        }
    }
    assert!(beyond_level0 > 0);
}

#[test]
fn the_resolution_is_clamped_and_the_voxel_never_under_5_cm() {
    let f = field(&sphere(2.0, 16, 8), 1000, false);
    assert!(f.dims.iter().all(|&d| d <= RESOLUTION_MAX));
    let tiny = field(&cuboid([0.1, 0.1, 0.1], false), 128, false);
    assert!((tiny.voxel - 0.05).abs() < 1e-6, "{}", tiny.voxel);
}

#[test]
fn bad_input_is_refused() {
    let s = Settings::default();
    assert_eq!(
        build(&[0.0; 4], &[0, 0, 0], &s),
        Err(BuildError::BadLengths)
    );
    assert_eq!(build(&[0.0; 9], &[0, 1], &s), Err(BuildError::BadLengths));
    assert_eq!(
        build(&[0.0; 9], &[0, 1, 3], &s),
        Err(BuildError::IndexOutOfRange)
    );
    assert_eq!(build(&[0.0; 9], &[0, 1, 2], &s), Err(BuildError::NoSurface));
    assert_eq!(
        build(
            &[f32::NAN, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            &[0, 1, 2],
            &s
        ),
        Err(BuildError::NoSurface)
    );
}

#[test]
fn the_closest_point_walk_matches_brute_force() {
    let m = sphere(1.5, 24, 12);
    let vertices: Vec<Vec3> = m
        .positions
        .chunks_exact(3)
        .map(|c| Vec3::new(c[0], c[1], c[2]))
        .collect();
    let tris: Vec<[u32; 3]> = m
        .indices
        .chunks_exact(3)
        .map(|t| [t[0], t[1], t[2]])
        .collect();
    let bvh = Bvh::build(&vertices, &tris);
    // Brute force: every triangle's nearest point, by sampling it densely (an independent check of the region logic).
    let brute = |p: Vec3| -> f32 {
        let mut best = f32::INFINITY;
        for t in &tris {
            let [a, b, c] = t.map(|i| vertices[i as usize]);
            let n = 40;
            for i in 0..=n {
                for j in 0..=(n - i) {
                    let (u, v) = (i as f32 / n as f32, j as f32 / n as f32);
                    let q = a + (b - a) * u + (c - a) * v;
                    best = best.min((q - p).length());
                }
            }
        }
        best
    };
    let mut seed = 12345u32;
    let mut next = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / (1u32 << 24) as f32 * 6.0 - 3.0
    };
    for _ in 0..40 {
        let p = Vec3::new(next(), next(), next());
        let found = bvh
            .closest_point(p, 100.0)
            .expect("within reach")
            .distance_squared
            .sqrt();
        let b = brute(p);
        // The sampled brute force overestimates by at most its grid's spacing.
        assert!(
            found <= b + 1e-4 && b - found < 0.02,
            "at {p:?}: walk {found}, brute {b}"
        );
    }
    assert!(
        bvh.closest_point(Vec3::new(10.0, 0.0, 0.0), 1.0).is_none(),
        "nothing within reach"
    );
}
