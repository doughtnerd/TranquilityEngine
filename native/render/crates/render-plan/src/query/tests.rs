//! The queries over small scenes written by hand, and a seeded property test of the ray against a brute force in
//! world space.

use super::alloc::vec;
use super::alloc::vec::Vec;
use super::*;
use render_abi::tables::{mesh_index_format, mesh_vertex_layout};

const ALL: u16 = LIVE | VISIBLE;
const TRANSFORM: u8 = group_of(Drawable::world.index());

/// A scene's columns, owned.
#[derive(Default)]
struct Rows {
    dirty: Vec<u8>,
    gen: Vec<u16>,
    flags: Vec<u16>,
    layer_mask: Vec<u32>,
    world: Vec<[f32; 16]>,
    world_bounds: Vec<[f32; 8]>,
    mesh: Vec<u32>,
    mesh_dirty: Vec<u8>,
    mesh_gen: Vec<u16>,
    local_bounds: Vec<[f32; 6]>,
    submesh_first: Vec<u32>,
    submesh_count: Vec<u16>,
    index_start: Vec<u32>,
    index_count: Vec<u32>,
    view_projection: Vec<[f32; 16]>,
}

fn translate(x: f32, y: f32, z: f32) -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, x, y, z, 1.0,
    ]
}

/// A unit cube's corners (-0.5 to 0.5) and its twelve triangles, wound outwards as Babylon's box.
fn cube() -> (Vec<u8>, Vec<u8>) {
    let mut v = Vec::new();
    for i in 0..8 {
        for (axis, bit) in [1, 2, 4].iter().enumerate() {
            let _ = axis;
            let c: f32 = if i & bit != 0 { 0.5 } else { -0.5 };
            v.extend_from_slice(&c.to_le_bytes());
        }
    }
    // faces: -x (0,2,6,4), +x (1,5,7,3), -y (0,4,5,1), +y (2,3,7,6), -z (0,1,3,2), +z (4,6,7,5)
    let quads: [[u32; 4]; 6] = [
        [0, 2, 6, 4],
        [1, 5, 7, 3],
        [0, 4, 5, 1],
        [2, 3, 7, 6],
        [0, 1, 3, 2],
        [4, 6, 7, 5],
    ];
    let mut idx = Vec::new();
    for q in quads {
        for i in [q[0], q[1], q[2], q[0], q[2], q[3]] {
            idx.extend_from_slice(&i.to_le_bytes());
        }
    }
    (v, idx)
}

impl Rows {
    fn new() -> Self {
        let mut r = Rows::default();
        // row 0 of each table: the null handle's
        r.push_drawable(0, [0.0; 16], 0);
        r.flags[0] = 0;
        r.mesh_dirty.push(0);
        r.mesh_gen.push(0);
        r.local_bounds.push([0.0; 6]);
        r.submesh_first.push(0);
        r.submesh_count.push(0);
        r
    }

    /// A mesh row with the local box of a unit cube, its submeshes the given index ranges; returns its row.
    fn push_mesh(&mut self, submeshes: &[(u32, u32)]) -> u32 {
        let row = self.mesh_gen.len() as u32;
        self.mesh_dirty.push(0);
        self.mesh_gen.push(0);
        self.local_bounds.push([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]);
        self.submesh_first.push(self.index_start.len() as u32);
        self.submesh_count.push(submeshes.len() as u16);
        for &(s, c) in submeshes {
            self.index_start.push(s);
            self.index_count.push(c);
        }
        row
    }

    /// A drawable row, clean, with its world box as `plan` would have written it; returns its handle.
    fn push_drawable(&mut self, mesh: u32, world: [f32; 16], layer: u32) -> u32 {
        let row = self.gen.len() as u32;
        self.dirty.push(0);
        self.gen.push(3);
        self.flags.push(ALL);
        self.layer_mask.push(layer);
        self.world.push(world);
        let local = self
            .local_bounds
            .get(mesh as usize)
            .copied()
            .unwrap_or([0.0; 6]);
        let [lo, hi] = maths::world_box(if mesh == 0 { &NO_BOX } else { &local }, &world);
        self.world_bounds
            .push([lo[0], lo[1], lo[2], lo[3], hi[0], hi[1], hi[2], hi[3]]);
        self.mesh.push(mesh);
        (3 << INDEX_BITS) | row
    }

    fn scene(&self) -> Scene<'_> {
        Scene {
            dirty: &self.dirty,
            gen: &self.gen,
            flags: &self.flags,
            layer_mask: &self.layer_mask,
            world: &self.world,
            world_bounds: &self.world_bounds,
            mesh: &self.mesh,
            mesh_dirty: &self.mesh_dirty,
            mesh_gen: &self.mesh_gen,
            local_bounds: &self.local_bounds,
            submesh_first: &self.submesh_first,
            submesh_count: &self.submesh_count,
            index_start: &self.index_start,
            index_count: &self.index_count,
            view_projection: &self.view_projection,
        }
    }
}

fn keep_cube(store: &mut GeometryStore, mesh: u32) {
    let (v, i) = cube();
    let status = store.keep(
        mesh,
        mesh_vertex_layout::POSITION,
        &v,
        mesh_index_format::U32,
        &i,
    );
    assert_eq!(status, render_abi::Status::Ok);
}

fn ray_x(from: f32) -> QueryRay {
    QueryRay {
        origin: [from, 0.0, 0.0],
        length: f32::INFINITY,
        direction: [2.0, 0.0, 0.0],
        pad: 0,
    }
}

const ROW: u32 = INDEX_MASK;

#[test]
fn a_ray_hits_kept_triangles_nearest_first() {
    let mut r = Rows::new();
    let m = r.push_mesh(&[]);
    let far = r.push_drawable(m, translate(10.0, 0.0, 0.0), 1);
    let near = r.push_drawable(m, translate(4.0, 0.0, 0.0), 1);
    let mut store = GeometryStore::new();
    keep_cube(&mut store, m);
    let mut out = [RayHit::default(); 4];
    let n = ray(&r.scene(), &store, &ray_x(0.0), u32::MAX, &mut out);
    assert_eq!(n, 2);
    assert_eq!(
        (out[0].drawable, out[0].distance, out[0].flags),
        (near, 3.5, 0)
    );
    assert_eq!(
        (out[1].drawable, out[1].distance, out[1].flags),
        (far, 9.5, 0)
    );
    // a list of one keeps the nearest
    let mut one = [RayHit::default(); 1];
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), u32::MAX, &mut one), 1);
    assert_eq!(one[0].drawable, near);
    // the length cuts the far one off
    let short = QueryRay {
        length: 5.0,
        ..ray_x(0.0)
    };
    assert_eq!(ray(&r.scene(), &store, &short, u32::MAX, &mut out), 1);
}

#[test]
fn a_mesh_without_a_copy_is_hit_on_its_box_and_marked() {
    let mut r = Rows::new();
    let m = r.push_mesh(&[]);
    let d = r.push_drawable(m, translate(4.0, 0.0, 0.0), 1);
    let mut out = [RayHit::default(); 2];
    assert_eq!(
        ray(&r.scene(), &GeometryStore::new(), &ray_x(0.0), 1, &mut out),
        1
    );
    assert_eq!(
        out[0],
        RayHit {
            drawable: d,
            submesh: 0,
            distance: 3.5,
            flags: RAY_HIT_BOX
        }
    );
    // a copy kept for another handle of the row is not this mesh's
    let mut store = GeometryStore::new();
    keep_cube(&mut store, (1 << INDEX_BITS) | m);
    ray(&r.scene(), &store, &ray_x(0.0), 1, &mut out);
    assert_eq!(out[0].flags, RAY_HIT_BOX);
}

#[test]
fn layers_flags_and_liveness_choose_the_rows() {
    let mut r = Rows::new();
    let m = r.push_mesh(&[]);
    let a = r.push_drawable(m, translate(4.0, 0.0, 0.0), 0b01);
    let b = r.push_drawable(m, translate(8.0, 0.0, 0.0), 0b10);
    let store = GeometryStore::new();
    let mut out = [RayHit::default(); 4];
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), 0b10, &mut out), 1);
    assert_eq!(out[0].drawable, b);
    // `PICKABLE` is not read (the page writes none): a row without it is hit
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), u32::MAX, &mut out), 2);
    r.flags[(a & ROW) as usize] = LIVE; // hidden
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), u32::MAX, &mut out), 1);
    r.flags[(b & ROW) as usize] = LIVE | drawable_flags::PICKABLE; // hidden
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), u32::MAX, &mut out), 0);
    // bounds: a live handle answers, a stale one does not
    assert!(bounds(&r.scene(), a).is_some());
    assert!(bounds(&r.scene(), a + (1 << INDEX_BITS)).is_none());
    r.flags[(a & ROW) as usize] = 0;
    assert!(bounds(&r.scene(), a).is_none());
}

#[test]
fn a_row_moved_since_the_plan_is_found_at_its_new_place() {
    let mut r = Rows::new();
    let m = r.push_mesh(&[]);
    let d = r.push_drawable(m, translate(4.0, 0.0, 0.0), 1);
    let at = (d & ROW) as usize;
    // written, not planned: `world` new, `world_bounds` still the old place
    r.world[at] = translate(0.0, 0.0, 20.0);
    r.dirty[at] = TRANSFORM;
    let b = bounds(&r.scene(), d).unwrap();
    let [lo, hi] = maths::world_box(&[-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], &r.world[at]);
    assert_eq!(b, [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]);
    let mut out = [RayHit::default(); 2];
    let store = GeometryStore::new();
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), 1, &mut out), 0);
    let down_z = QueryRay {
        origin: [0.0, 0.0, 0.0],
        length: f32::INFINITY,
        direction: [0.0, 0.0, 1.0],
        pad: 0,
    };
    assert_eq!(ray(&r.scene(), &store, &down_z, 1, &mut out), 1);
    assert_eq!(out[0].distance, 19.5);
    // a clean row reads the column (what the plan wrote), whatever `world` says
    r.dirty[at] = 0;
    r.world_bounds[at] = [100.0, 100.0, 100.0, 0.0, 101.0, 101.0, 101.0, 0.0];
    assert_eq!(
        bounds(&r.scene(), d).unwrap(),
        [100.0, 100.0, 100.0, 101.0, 101.0, 101.0]
    );
    // a dirty mesh row recomputes its drawables
    r.mesh_dirty[m as usize] = 1;
    assert_eq!(
        bounds(&r.scene(), d).unwrap(),
        [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]
    );
}

#[test]
fn each_submesh_reports_its_nearest_hit() {
    let mut r = Rows::new();
    // the cube's -x and +x faces as two submeshes (indices 0..6 and 6..12)
    let m = r.push_mesh(&[(0, 6), (6, 6)]);
    let d = r.push_drawable(m, translate(4.0, 0.0, 0.0), 1);
    let mut store = GeometryStore::new();
    keep_cube(&mut store, m);
    let mut out = [RayHit::default(); 4];
    assert_eq!(ray(&r.scene(), &store, &ray_x(0.0), 1, &mut out), 2);
    assert_eq!(
        (out[0].drawable, out[0].submesh, out[0].distance),
        (d, 0, 3.5)
    );
    assert_eq!(
        (out[1].drawable, out[1].submesh, out[1].distance),
        (d, 1, 4.5)
    );
}

#[test]
fn a_rectangle_selects_the_boxes_in_its_part_of_the_view() {
    let mut r = Rows::new();
    // clip = p: x, y from -1 to 1, depth z from 0 to 1
    r.view_projection.push(translate(0.0, 0.0, 0.0));
    let m = r.push_mesh(&[]);
    let small = |r: &mut Rows, x: f32, y: f32| {
        let mut w = translate(x, y, 0.5);
        w[0] = 0.1;
        w[5] = 0.1;
        w[10] = 0.1;
        r.push_drawable(m, w, 1)
    };
    let left = small(&mut r, -0.5, -0.5);
    let right = small(&mut r, 0.5, 0.5);
    let behind = r.push_drawable(m, translate(0.5, 0.5, -5.0), 1);
    let _ = behind;
    let mut out = [0u32; 4];
    let lower_left = QueryRect {
        view: 0,
        x: 0.0,
        y: 0.0,
        width: 0.5,
        height: 0.5,
        ..Default::default()
    };
    assert_eq!(rect(&r.scene(), &lower_left, 1, &mut out), 1);
    assert_eq!(out[0], left);
    let all = QueryRect {
        width: 1.0,
        height: 1.0,
        ..lower_left
    };
    assert_eq!(rect(&r.scene(), &all, 1, &mut out), 2);
    assert_eq!(&out[..2], &[left, right]);
    // a full list stops; the caller asks again from the row after
    let mut one = [0u32; 1];
    assert_eq!(rect(&r.scene(), &all, 1, &mut one), 1);
    let again = QueryRect {
        first_row: (one[0] & ROW) + 1,
        ..all
    };
    assert_eq!(rect(&r.scene(), &again, 1, &mut one), 1);
    assert_eq!(one[0], right);
    // a negative width is the same rectangle; no area, no view: nothing
    let flipped = QueryRect {
        x: 0.5,
        width: -0.5,
        ..lower_left
    };
    assert_eq!(rect(&r.scene(), &flipped, 1, &mut out), 1);
    assert_eq!(
        rect(&r.scene(), &QueryRect { width: 0.0, ..all }, 1, &mut out),
        0
    );
    assert_eq!(
        rect(&r.scene(), &QueryRect { view: 1, ..all }, 1, &mut out),
        0
    );
}

fn heights(out: &[u64], n: usize) -> (Vec<f32>, Vec<u8>) {
    let mut words = out.to_vec();
    let bytes = bytes_of(&mut words);
    let h = (0..n)
        .map(|k| f32::from_le_bytes(bytes[4 * k..4 * k + 4].try_into().unwrap()))
        .collect();
    let inside = bytes[16 * n..17 * n].to_vec();
    (h, inside)
}

#[test]
fn rays_down_find_the_top_of_a_cube_and_know_when_they_start_inside() {
    let mut r = Rows::new();
    let m = r.push_mesh(&[]);
    // a cube 2 wide, its top at y = 1, centred at the origin
    let mut w = translate(0.0, 0.0, 0.0);
    w[0] = 2.0;
    w[5] = 2.0;
    w[10] = 2.0;
    r.push_drawable(m, w, 1);
    let mut store = GeometryStore::new();
    keep_cube(&mut store, m);
    // five rays along x from -2 to 2 at z = 0.25, starting at y = 5
    let grid = DownGrid {
        origin_x: -2.0,
        origin_z: 0.25,
        i_step: [1.0, 0.0],
        j_step: [0.0, 1.0],
        columns: 5,
        row_start: 0,
        row_end: 1,
        top: 5.0,
        bottom: -5.0,
        mask: 1,
    };
    let mut out = vec![0u64; (5 * DOWN_BYTES_PER_RAY as usize).div_ceil(8)];
    assert_eq!(probe_ray_down(&r.scene(), &store, &grid, &mut out), 3);
    let (h, inside) = heights(&out, 5);
    assert!(h[0].is_nan() && h[4].is_nan());
    assert_eq!(&h[1..4], &[1.0, 1.0, 1.0]);
    assert_eq!(inside, vec![0, 0, 0, 0, 0]);
    // starting at y = 0, inside the cube: the bottom face below is seen from inside
    let low = DownGrid { top: 0.0, ..grid };
    probe_ray_down(&r.scene(), &store, &low, &mut out);
    let (h, inside) = heights(&out, 5);
    assert_eq!(&h[1..4], &[-1.0, -1.0, -1.0]);
    assert_eq!(&inside[1..4], &[1, 1, 1]);
    // another layer casts nothing; too short a buffer answers 0
    assert_eq!(
        probe_ray_down(&r.scene(), &store, &DownGrid { mask: 2, ..grid }, &mut out),
        0
    );
    assert_eq!(probe_ray_down(&r.scene(), &store, &grid, &mut out[..1]), 0);
}

/// The Park-Miller sequence the vectors' generators use.
struct Sequence(u64);

impl Sequence {
    fn next(&mut self) -> f64 {
        self.0 = self.0 * 16807 % 2147483647;
        self.0 as f64 / 2147483647.0
    }
    fn range(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.next() as f32
    }
}

#[test]
fn rays_equal_a_brute_force_in_world_space_over_seeds() {
    for seed in [1u64, 7, 42, 1234, 99991, 31337] {
        let mut s = Sequence(seed);
        let mut r = Rows::new();
        let mut store = GeometryStore::new();
        let mut meshes = Vec::new();
        for _ in 0..3 {
            let mut v = Vec::new();
            let mut pos = Vec::new();
            for _ in 0..12 {
                let p = [s.range(-1.0, 1.0), s.range(-1.0, 1.0), s.range(-1.0, 1.0)];
                pos.push(p);
                for c in p {
                    v.extend_from_slice(&c.to_le_bytes());
                }
            }
            let tris: Vec<u32> = (0..18).map(|_| (s.next() * 12.0) as u32 % 12).collect();
            let idx: Vec<u8> = tris.iter().flat_map(|i| i.to_le_bytes()).collect();
            let m = r.push_mesh(&[]);
            r.local_bounds[m as usize] = [-1.0, -1.0, -1.0, 1.0, 1.0, 1.0];
            store.keep(
                m,
                mesh_vertex_layout::POSITION,
                &v,
                mesh_index_format::U32,
                &idx,
            );
            meshes.push((m, pos, tris));
        }
        let mut drawables = Vec::new();
        for _ in 0..20 {
            let k = (s.next() * 3.0) as usize % 3;
            // turned about y, scaled unevenly, moved
            let (a, sx, sy, sz) = (
                s.range(0.0, 6.28),
                s.range(0.5, 2.0),
                s.range(0.5, 2.0),
                s.range(0.5, 2.0),
            );
            let (c, sn) = (libm_cos(a), libm_sin(a));
            let w = [
                c * sx,
                0.0,
                -sn * sx,
                0.0,
                0.0,
                sy,
                0.0,
                0.0,
                sn * sz,
                0.0,
                c * sz,
                0.0,
                s.range(-6.0, 6.0),
                s.range(-6.0, 6.0),
                s.range(-6.0, 6.0),
                1.0,
            ];
            drawables.push((r.push_drawable(meshes[k].0, w, 1), k, w));
        }
        for _ in 0..40 {
            let q = QueryRay {
                origin: [s.range(-10.0, 10.0), s.range(-10.0, 10.0), -12.0],
                length: f32::INFINITY,
                direction: [s.range(-0.3, 0.3), s.range(-0.3, 0.3), 1.0],
                pad: 0,
            };
            let mut out = [RayHit::default(); 32];
            let n = ray(&r.scene(), &store, &q, 1, &mut out) as usize;
            // brute force: every triangle through its matrix, the world ray normalised
            let d = q.direction.map(f64::from);
            let l = maths::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
            let d = [d[0] / l, d[1] / l, d[2] / l];
            let o = q.origin.map(f64::from);
            let mut want: Vec<(u32, f64)> = Vec::new();
            for &(h, k, w) in &drawables {
                let (_, pos, tris) = &meshes[k];
                let tw = |p: [f32; 3]| -> [f64; 3] {
                    let c = |i: usize| {
                        f64::from(w[i]) * f64::from(p[0])
                            + f64::from(w[4 + i]) * f64::from(p[1])
                            + f64::from(w[8 + i]) * f64::from(p[2])
                            + f64::from(w[12 + i])
                    };
                    [c(0), c(1), c(2)]
                };
                let best = tris
                    .chunks_exact(3)
                    .filter_map(|t| {
                        maths::ray_triangle(
                            o,
                            d,
                            tw(pos[t[0] as usize]),
                            tw(pos[t[1] as usize]),
                            tw(pos[t[2] as usize]),
                        )
                    })
                    .fold(f64::INFINITY, f64::min);
                if best.is_finite() {
                    want.push((h, best));
                }
            }
            want.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap());
            assert_eq!(n, want.len(), "seed {seed} {:?} {:?}", &out[..n], want);
            for (got, (h, dist)) in out[..n].iter().zip(&want) {
                assert_eq!(got.drawable, *h, "seed {seed}");
                assert!(
                    (f64::from(got.distance) - dist).abs() <= 1e-4 * dist.max(1.0),
                    "seed {seed}"
                );
                assert_eq!(got.flags, 0);
            }
        }
    }
}

/// `cos` and `sin` by their series, enough for a test's matrices (`core` has neither).
fn libm_cos(x: f32) -> f32 {
    libm_sin(x + core::f32::consts::FRAC_PI_2)
}

fn libm_sin(x: f32) -> f32 {
    let tau = core::f32::consts::TAU;
    let mut x = f64::from(x % tau);
    if x > core::f64::consts::PI {
        x -= core::f64::consts::TAU;
    }
    let (mut term, mut sum) = (x, x);
    for n in 1..12 {
        term *= -x * x / f64::from((2 * n) * (2 * n + 1));
        sum += term;
    }
    sum as f32
}
