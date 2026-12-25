//! The live queries (`api-and-models.md` section 5.1, ruling R10; task B10): a ray's hits, a drawable's world box, a
//! box select and the editor's `castRaysDown`, each over the scene's rows **as they are when it is asked**.
//!
//! **Live.** A query sees every write made before it, inside the write window too: it reads the drawable rows the
//! host wrote (`world`, `mesh`, `flags`, `layer_mask`), and the world box of a row written since the last `plan`
//! (its `dirty` mask has the transform or mesh group, or its mesh row is dirty) is **recomputed now** from its
//! matrix and its mesh's local box, by the core's own arithmetic ([`maths::world_box`], bit for bit the `bounds`
//! loop's), instead of read from `world_bounds`, which the next `plan` writes. So a selection moved in a frame picks
//! at its new place in that frame. Nothing is written: a query takes the rows by shared reference.
//!
//! **Which rows.** A live drawable (`drawable_flags::LIVE`) on a layer of the query's mask. A ray and a box select
//! take the rows that are `VISIBLE` and `PICKABLE` (picking may return them); `castRaysDown` takes the `VISIBLE`
//! ones (the bake asks for surfaces, not for what a click may select). A row's handle is its index and the row's
//! generation (`gen`), as the host holds it.
//!
//! **Geometry.** A ray is tested against the triangles of the drawable's level-0 mesh (its `mesh` column) where the
//! [`store::GeometryStore`] keeps a copy for that mesh's current handle, one hit per submesh (the nearest), and
//! against the mesh's local box where it keeps none ([`RAY_HIT_BOX`] marks such a hit, so the caller can resolve it
//! some other way). Both tests are the editor's TypeScript picker's (`editorViewport.ts`, `nearestHit` and
//! `rayBoxDistance`): the ray goes into the mesh's own space through the matrix's inverse, and the distance is
//! measured along the world ray. `castRaysDown` uses the kept geometry only (a mesh without a copy casts nothing,
//! as a Babylon mesh without vertex data casts nothing there).
//!
//! **Units.** Everything is relative to the frame's render origin, in metres, as the columns are (ADR 0786); the
//! caller subtracts the origin from what it asks and adds it to what it reads.
//!
//! **The records.** The exports read and write the `repr(C)` records below, which layout revision 7 does not
//! declare (the coordinator moves them into the layout at revision 8); each has its stride as a constant, and
//! `Queries.ts` writes and reads the same offsets. They are passed in the host's argument block (`args_ptr`).
//!
//! **Class A0.** No query allocates or grows memory; the store allocates only in [`store::GeometryStore::keep`],
//! which runs from `mesh_commit` (class A2).

// `lib.rs` (the coordinator's) declares no `alloc`; the store is the crate's first allocation.
extern crate alloc;

pub mod store;

pub(crate) mod maths;

use render_abi::tables::drawable_flags;
use render_abi::Drawable;

use maths::{
    affine_inverse, inverse_point, inverse_vector, ray_box, ray_triangle, slab, world_box, L4,
};
use store::{GeometryStore, INDEX_BITS, INDEX_MASK};

/// A ray (`query_ray`'s `ray_ptr`): from `origin` along `direction` (any length but 0) for `length` metres
/// (`+∞`: no limit). 32 bytes.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct QueryRay {
    pub origin: [f32; 3],
    pub length: f32,
    pub direction: [f32; 3],
    pub pad: u32,
}

/// The stride of [`QueryRay`].
pub const QUERY_RAY_STRIDE: u32 = 32;

/// One hit (`query_ray`'s records at `out_ptr`): drawable `drawable` (its handle), its submesh `submesh` (from 0, in
/// its mesh's order), `distance` metres along the ray, and `flags` ([`RAY_HIT_BOX`]). 16 bytes.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RayHit {
    pub drawable: u32,
    pub submesh: u32,
    pub distance: f32,
    pub flags: u32,
}

/// The stride of [`RayHit`].
pub const RAY_HIT_STRIDE: u32 = 16;

/// [`RayHit::flags`]: the hit is on the mesh's local box, because the store keeps no geometry for the mesh (its
/// submesh is 0).
pub const RAY_HIT_BOX: u32 = 1;

/// A box select (`query_rect`'s `rect_ptr`): planned view `view` (its row in the view table), the rectangle `x`,
/// `y`, `width`, `height` in fractions of the view's target from the bottom left (ADR 0056), and the drawable row
/// to start at (`first_row`; 0 or 1 for the first), so a caller whose list filled asks again from the row after the
/// last handle it got. 32 bytes.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct QueryRect {
    pub view: u32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub first_row: u32,
    pub pad: [u32; 2],
}

/// The stride of [`QueryRect`].
pub const QUERY_RECT_STRIDE: u32 = 32;

/// `castRaysDown`'s grid (`query_probe_ray_down`'s `grid_ptr`; `downRays.ts`'s `DownRayGrid` with a layer mask):
/// ray (i, j) starts at `(origin_x + i·i_step[0] + j·j_step[0], top, origin_z + i·i_step[1] + j·j_step[1])` and ends
/// at `bottom`, for `i` in `0..columns` and `j` in `row_start..row_end`; the drawables cast against are those on a
/// layer of `mask`. 48 bytes.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DownGrid {
    pub origin_x: f32,
    pub origin_z: f32,
    pub i_step: [f32; 2],
    pub j_step: [f32; 2],
    pub columns: u32,
    pub row_start: i32,
    pub row_end: i32,
    pub top: f32,
    pub bottom: f32,
    pub mask: u32,
}

/// The stride of [`DownGrid`].
pub const DOWN_GRID_STRIDE: u32 = 48;

/// The bytes `query_probe_ray_down`'s `out_ptr` must hold a ray (on an 8-byte boundary): it works there (two `f64`
/// and two `i8` a ray), and leaves the answer at the start: ray `k`'s height as an `f32` at byte `4k` (NaN where
/// nothing is hit) and its `inside` byte (1 or 0) at byte `16n + k`, for `n` rays.
pub const DOWN_BYTES_PER_RAY: u32 = 18;

/// The scene's rows a query reads, as slices of the columns (a row of each is one row of its table). The glue makes
/// them from the core's tables; a test from arrays of its own. Rows past a slice's end are not there.
#[derive(Clone, Copy, Debug, Default)]
pub struct Scene<'a> {
    /// Drawable table (1): the hidden `dirty` and `gen` columns, and `flags`, `layer_mask`, `world`,
    /// `world_bounds`, `mesh`.
    pub dirty: &'a [u8],
    pub gen: &'a [u16],
    pub flags: &'a [u16],
    pub layer_mask: &'a [u32],
    pub world: &'a [[f32; 16]],
    pub world_bounds: &'a [[f32; 8]],
    pub mesh: &'a [u32],
    /// Mesh table (3): `dirty`, `gen`, `local_bounds`, `submesh_first`, `submesh_count`.
    pub mesh_dirty: &'a [u8],
    pub mesh_gen: &'a [u16],
    pub local_bounds: &'a [[f32; 6]],
    pub submesh_first: &'a [u32],
    pub submesh_count: &'a [u16],
    /// Submesh table (4): `index_start`, `index_count`.
    pub index_start: &'a [u32],
    pub index_count: &'a [u32],
    /// View table (7): `view_projection`.
    pub view_projection: &'a [[f32; 16]],
}

/// The mask bit of the dirty group a write of the drawable's column `column` sets (the core's `group_of`).
const fn group_of(column: usize) -> u8 {
    let groups = Drawable::DESC.groups;
    let Some(group) = Drawable::DESC.columns[column].group else {
        panic!("the column has no dirty group")
    };
    let mut bit = 0;
    while bit < groups.len() {
        let (a, b) = (groups[bit].as_bytes(), group.as_bytes());
        let mut same = a.len() == b.len();
        let mut i = 0;
        while same && i < a.len() {
            same = a[i] == b[i];
            i += 1;
        }
        if same {
            return 1 << bit;
        }
        bit += 1;
    }
    panic!("the column's dirty group is not declared")
}

/// The groups whose write moves a row's bounds (the core's `MOVES_BOUNDS`): its matrix, and which mesh it draws.
const MOVES_BOUNDS: u8 = group_of(Drawable::world.index()) | group_of(Drawable::mesh.index());

/// The local box of a row that names no mesh: a point (the core's `NO_BOX`).
const NO_BOX: [f32; 6] = [0.0; 6];

const LIVE: u16 = drawable_flags::LIVE;
const VISIBLE: u16 = drawable_flags::VISIBLE;
const PICKABLE: u16 = drawable_flags::PICKABLE;

impl<'a> Scene<'a> {
    /// The drawable rows there are (row 0, the null handle's, included).
    fn rows(&self) -> usize {
        self.flags
            .len()
            .min(self.gen.len())
            .min(self.layer_mask.len())
            .min(self.world.len())
            .min(self.world_bounds.len())
            .min(self.mesh.len())
            .min(self.dirty.len())
    }

    /// Row `row`'s handle.
    fn handle(&self, row: usize) -> u32 {
        (u32::from(self.gen[row]) << INDEX_BITS) | (row as u32 & INDEX_MASK)
    }

    /// The row of a live drawable's handle, or `None`.
    fn live_row(&self, handle: u32) -> Option<usize> {
        let row = (handle & INDEX_MASK) as usize;
        if row == 0 || row >= self.rows() {
            return None;
        }
        let live = self.gen[row] == (handle >> INDEX_BITS) as u16 && self.flags[row] & LIVE != 0;
        live.then_some(row)
    }

    /// Whether row `row` has all of `flags` and a layer of `mask`.
    #[inline]
    fn takes(&self, row: usize, flags: u16, mask: u32) -> bool {
        self.flags[row] & flags == flags && self.layer_mask[row] & mask != 0
    }

    /// The mesh row a drawable's `mesh` names, while its generation is the row's (the core's rule), or `None`.
    fn mesh_row(&self, row: usize) -> Option<usize> {
        let handle = self.mesh[row];
        let at = (handle & INDEX_MASK) as usize;
        match self.mesh_gen.get(at) {
            Some(&generation) if at != 0 && generation == (handle >> INDEX_BITS) as u16 => Some(at),
            _ => None,
        }
    }

    /// The local box of row `row`'s mesh ([`NO_BOX`] for none).
    fn local_of(&self, row: usize) -> &[f32; 6] {
        self.mesh_row(row)
            .and_then(|m| self.local_bounds.get(m))
            .unwrap_or(&NO_BOX)
    }

    /// Row `row`'s world box, live: recomputed when the row was written since the last `plan` in a way that moves
    /// it, or its mesh row was; else what the last `plan` wrote.
    fn world_box(&self, row: usize) -> [L4; 2] {
        let mesh_dirty = self
            .mesh_row(row)
            .and_then(|m| self.mesh_dirty.get(m))
            .is_some_and(|&d| d != 0);
        if self.dirty[row] & MOVES_BOUNDS != 0 || mesh_dirty {
            world_box(self.local_of(row), &self.world[row])
        } else {
            let b = &self.world_bounds[row];
            [[b[0], b[1], b[2], b[3]], [b[4], b[5], b[6], b[7]]]
        }
    }

    /// The index ranges of row `row`'s mesh's submeshes within `indices` (each a whole number of triangles, cut to
    /// the indices there are): one for the whole list when the mesh names no submesh.
    fn submeshes<'s>(
        &'s self,
        mesh: Option<usize>,
        indices: usize,
    ) -> impl Iterator<Item = (u32, usize, usize)> + 's {
        let (first, count) = match mesh {
            Some(m) => (
                self.submesh_first.get(m).copied().unwrap_or(0) as usize,
                self.submesh_count.get(m).copied().unwrap_or(0) as usize,
            ),
            None => (0, 0),
        };
        let whole = count == 0;
        (0..count.max(1)).map(move |k| {
            if whole {
                return (0, 0, indices - indices % 3);
            }
            let s = (first & INDEX_MASK as usize) + k;
            let start = (self.index_start.get(s).copied().unwrap_or(0) as usize).min(indices);
            let len = (self.index_count.get(s).copied().unwrap_or(0) as usize).min(indices - start);
            (k as u32, start, start + len - len % 3)
        })
    }
}

/// `query_bounds`: drawable `drawable`'s world box, min `x, y, z` then max, recomputed now if the row was written
/// since the last `plan`. `None` for a handle that is not live.
pub fn bounds(scene: &Scene, drawable: u32) -> Option<[f32; 6]> {
    let row = scene.live_row(drawable)?;
    let [lo, hi] = scene.world_box(row);
    Some([lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]])
}

/// Puts `hit` among the nearest `out[..*count]` (sorted by distance, then drawable, then submesh), keeping at most
/// `out.len()`.
fn insert(out: &mut [RayHit], count: &mut usize, hit: RayHit) {
    let key = |h: &RayHit| (h.distance, h.drawable & INDEX_MASK, h.submesh);
    let before = |a: &RayHit, b: &RayHit| {
        let (x, y) = (key(a), key(b));
        x.0 < y.0 || (x.0 == y.0 && (x.1, x.2) < (y.1, y.2))
    };
    let n = *count;
    if n == out.len() {
        match out.last() {
            Some(last) if before(&hit, last) => {}
            _ => return,
        }
    }
    let mut at = n.min(out.len().saturating_sub(1));
    if n < out.len() {
        *count += 1;
    }
    while at > 0 && before(&hit, &out[at - 1]) {
        out[at] = out[at - 1];
        at -= 1;
    }
    out[at] = hit;
}

/// `query_ray`: the hits of `ray` among the visible, pickable drawables on a layer of `mask`, nearest first, into
/// `out` (at most its length, the nearest kept). Returns how many it wrote. A ray with a zero or non-finite direction
/// hits nothing.
pub fn ray(
    scene: &Scene,
    store: &GeometryStore,
    ray: &QueryRay,
    mask: u32,
    out: &mut [RayHit],
) -> u32 {
    let d = ray.direction.map(f64::from);
    let len = maths::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    if !(len > 0.0 && len.is_finite()) || out.is_empty() {
        return 0;
    }
    let dir = [d[0] / len, d[1] / len, d[2] / len];
    let origin = ray.origin.map(f64::from);
    let far = if ray.length.is_nan() { 0.0 } else { ray.length };
    let o4: L4 = [ray.origin[0], ray.origin[1], ray.origin[2], 0.0];
    let inv4: L4 = [
        1.0 / dir[0] as f32,
        1.0 / dir[1] as f32,
        1.0 / dir[2] as f32,
        1.0,
    ];
    let mut count = 0usize;
    for row in 1..scene.rows() {
        if !scene.takes(row, LIVE | VISIBLE | PICKABLE, mask) {
            continue;
        }
        let [lo, hi] = scene.world_box(row);
        if slab(o4, inv4, lo, hi, far).is_none() {
            continue;
        }
        let Some(inverse) = affine_inverse(&scene.world[row]) else {
            continue;
        };
        let (o, dl) = (
            inverse_point(&inverse, origin),
            inverse_vector(&inverse, dir),
        );
        let handle = scene.handle(row);
        let mesh = scene.mesh_row(row);
        let geometry = mesh.and_then(|m| {
            let (kept, g) = store.at_row(m as u32)?;
            (scene.mesh_gen.get(m) == Some(&((kept >> INDEX_BITS) as u16))).then_some(g)
        });
        let far = f64::from(far);
        match geometry {
            Some(g) => {
                let p = g.positions;
                let vertex = |i: u32| {
                    let at = i as usize * 3;
                    [f64::from(p[at]), f64::from(p[at + 1]), f64::from(p[at + 2])]
                };
                for (submesh, start, end) in scene.submeshes(mesh, g.indices.len()) {
                    let mut nearest = f64::INFINITY;
                    for t in g.indices[start..end].chunks_exact(3) {
                        if let Some(at) =
                            ray_triangle(o, dl, vertex(t[0]), vertex(t[1]), vertex(t[2]))
                        {
                            if at < nearest {
                                nearest = at;
                            }
                        }
                    }
                    if nearest.is_finite() && nearest <= far {
                        let hit = RayHit {
                            drawable: handle,
                            submesh,
                            distance: nearest as f32,
                            flags: 0,
                        };
                        insert(out, &mut count, hit);
                    }
                }
            }
            None => {
                let b = scene.local_of(row).map(f64::from);
                if let Some(at) = ray_box(o, dl, [b[0], b[1], b[2]], [b[3], b[4], b[5]], far) {
                    let hit = RayHit {
                        drawable: handle,
                        submesh: 0,
                        distance: at as f32,
                        flags: RAY_HIT_BOX,
                    };
                    insert(out, &mut count, hit);
                }
            }
        }
    }
    count as u32
}

/// `query_rect`: the visible, pickable drawables on a layer of `mask` whose world box meets the part of view
/// `rect.view`'s volume inside the rectangle (box select), from row `rect.first_row` on, in row order, into `out`.
/// Returns how many it wrote: `out.len()` when it filled, and the caller asks again from the row after the last.
/// Nothing for a view the table does not have or a rectangle with no area.
///
/// The test is the frustum cull's, conservative: the rectangle's four side planes and the view's near and far
/// planes, taken from the view-projection (`clip = VP · p`, depth 0 to 1), each against the box's corner furthest
/// along its normal.
pub fn rect(scene: &Scene, rect: &QueryRect, mask: u32, out: &mut [u32]) -> u32 {
    let Some(vp) = scene.view_projection.get(rect.view as usize) else {
        return 0;
    };
    let (mut x0, mut x1) = (rect.x, rect.x + rect.width);
    let (mut y0, mut y1) = (rect.y, rect.y + rect.height);
    if x1 < x0 {
        core::mem::swap(&mut x0, &mut x1);
    }
    if y1 < y0 {
        core::mem::swap(&mut y0, &mut y1);
    }
    if !(x1 > x0 && y1 > y0) {
        return 0;
    }
    // to clip space's x and y, -1 to 1 from the bottom left
    let (x0, x1, y0, y1) = (
        2.0 * x0 - 1.0,
        2.0 * x1 - 1.0,
        2.0 * y0 - 1.0,
        2.0 * y1 - 1.0,
    );
    let r = |i: usize| -> L4 { [vp[i], vp[4 + i], vp[8 + i], vp[12 + i]] };
    let (r0, r1, r2, r3) = (r(0), r(1), r(2), r(3));
    let comb = |a: L4, s: f32, b: L4| -> L4 {
        [
            a[0] - s * b[0],
            a[1] - s * b[1],
            a[2] - s * b[2],
            a[3] - s * b[3],
        ]
    };
    let neg = |a: L4| -> L4 { [-a[0], -a[1], -a[2], -a[3]] };
    let planes: [L4; 6] = [
        comb(r0, x0, r3),
        neg(comb(r0, x1, r3)),
        comb(r1, y0, r3),
        neg(comb(r1, y1, r3)),
        r2,
        comb(r3, 1.0, r2),
    ];
    let mut n = 0usize;
    for row in (rect.first_row.max(1) as usize)..scene.rows() {
        if n == out.len() {
            break;
        }
        if !scene.takes(row, LIVE | VISIBLE | PICKABLE, mask) {
            continue;
        }
        let [lo, hi] = scene.world_box(row);
        let inside = planes.iter().all(|p| {
            let x = if p[0] > 0.0 { hi[0] } else { lo[0] };
            let y = if p[1] > 0.0 { hi[1] } else { lo[1] };
            let z = if p[2] > 0.0 { hi[2] } else { lo[2] };
            p[0] * x + p[1] * y + p[2] * z + p[3] >= 0.0
        });
        if inside {
            out[n] = scene.handle(row);
            n += 1;
        }
    }
    n as u32
}

/// The rays of a [`DownGrid`] (`columns × (row_end − row_start)`, 0 for an empty grid).
pub fn down_rays(grid: &DownGrid) -> u32 {
    let rows = (i64::from(grid.row_end) - i64::from(grid.row_start)).max(0);
    u32::try_from(i64::from(grid.columns) * rows).unwrap_or(u32::MAX)
}

/// Grid points this little outside a triangle (in barycentric weight) still count as in it (`downRays.ts`).
const EDGE_EPSILON: f64 = 1e-6;

/// `query_probe_ray_down`: the editor's `castRaysDown` (ADR 0663 §2) over the visible drawables on a layer of
/// `grid.mask` that have kept geometry, **`downRays.ts`'s `castDownRays` step for step**: each triangle's world
/// vertices (through the drawable's matrix in doubles, rounded to `f32` as the TypeScript's `Float32Array` rounds)
/// rasterised onto the grid, the highest surface at or below `top` and above `bottom` kept, and whether the ray
/// starts inside a mesh from the facing of the surfaces around the start. Facing comes from the triangle's winding
/// (`cross(p1 − p2, p3 − p2)`, Babylon's): the store keeps no normals, so a mesh whose normals disagree with its
/// winding faces as its winding says here.
///
/// `out` holds [`DOWN_BYTES_PER_RAY`] bytes a ray (see there for where the answer is left); returns how many rays
/// hit, 0 when `out` is too short.
pub fn probe_ray_down(
    scene: &Scene,
    store: &GeometryStore,
    grid: &DownGrid,
    out: &mut [u64],
) -> u32 {
    let n = down_rays(grid) as usize;
    let words = (n * DOWN_BYTES_PER_RAY as usize).div_ceil(8);
    if n == 0 || out.len() < words {
        return 0;
    }
    let out = &mut out[..words];
    // the work: below (f64) at word k, above (f64) at word n + k, facings (i8) from byte 16n
    for k in 0..n {
        out[k] = f64::NEG_INFINITY.to_bits();
        out[n + k] = f64::INFINITY.to_bits();
    }
    {
        let bytes = bytes_of(out);
        bytes[16 * n..18 * n].fill(0);
    }
    let columns = grid.columns as i64;
    let (row_start, row_end) = (i64::from(grid.row_start), i64::from(grid.row_end));
    let (top, bottom) = (f64::from(grid.top), f64::from(grid.bottom));
    let (ox, oz) = (f64::from(grid.origin_x), f64::from(grid.origin_z));
    let (ix, iz) = (f64::from(grid.i_step[0]), f64::from(grid.i_step[1]));
    let (jx, jz) = (f64::from(grid.j_step[0]), f64::from(grid.j_step[1]));
    let det = ix * jz - jx * iz;
    if det.abs() > 0.0 {
        let to_u = |x: f64, z: f64| (jz * x - jx * z) / det;
        let to_v = |x: f64, z: f64| (-iz * x + ix * z) / det;
        for row in 1..scene.rows() {
            if !scene.takes(row, LIVE | VISIBLE, grid.mask) {
                continue;
            }
            let mesh = scene.mesh_row(row);
            let Some(g) = mesh.and_then(|m| {
                let (kept, g) = store.at_row(m as u32)?;
                (scene.mesh_gen.get(m) == Some(&((kept >> INDEX_BITS) as u16))).then_some(g)
            }) else {
                continue;
            };
            let m = &scene.world[row];
            let p = g.positions;
            // a vertex in world space, as `worldTriangles` stores it (doubles, then a Float32Array's rounding)
            let world = |i: u32| -> [f64; 3] {
                let at = i as usize * 3;
                let (x, y, z) = (f64::from(p[at]), f64::from(p[at + 1]), f64::from(p[at + 2]));
                let c = |r: usize| {
                    (x * f64::from(m[r])
                        + y * f64::from(m[4 + r])
                        + z * f64::from(m[8 + r])
                        + f64::from(m[12 + r])) as f32 as f64
                };
                [c(0), c(1), c(2)]
            };
            let indices = &g.indices[..g.indices.len() - g.indices.len() % 3];
            for t in indices.chunks_exact(3) {
                let (a, b, c) = (world(t[0]), world(t[1]), world(t[2]));
                let (ax, ay, az) = (a[0] - ox, a[1], a[2] - oz);
                let (bx, by, bz) = (b[0] - ox, b[1], b[2] - oz);
                let (cx, cy, cz) = (c[0] - ox, c[1], c[2] - oz);
                if ay.max(by).max(cy) < bottom {
                    continue;
                }
                let (au, av, bu, bv, cu, cv) = (
                    to_u(ax, az),
                    to_v(ax, az),
                    to_u(bx, bz),
                    to_v(bx, bz),
                    to_u(cx, cz),
                    to_v(cx, cz),
                );
                let area = (bu - au) * (cv - av) - (cu - au) * (bv - av);
                if !(area.abs() > 1e-12) {
                    continue;
                }
                let i0 = ceil(au.min(bu).min(cu) - EDGE_EPSILON).max(0.0);
                let i1 = floor(au.max(bu).max(cu) + EDGE_EPSILON).min((columns - 1) as f64);
                let j0 = ceil(av.min(bv).min(cv) - EDGE_EPSILON).max(row_start as f64);
                let j1 = floor(av.max(bv).max(cv) + EDGE_EPSILON).min((row_end - 1) as f64);
                if !(i0 <= i1 && j0 <= j1) {
                    continue;
                }
                let winding_up: i8 = if (az - bz) * (cx - bx) - (ax - bx) * (cz - bz) > 0.0 {
                    1
                } else {
                    -1
                };
                let (i0, i1, j0, j1) = (i0 as i64, i1 as i64, j0 as i64, j1 as i64);
                for j in j0..=j1 {
                    for i in i0..=i1 {
                        let (fi, fj) = (i as f64, j as f64);
                        let wa = ((bu - fi) * (cv - fj) - (cu - fi) * (bv - fj)) / area;
                        let wb = ((cu - fi) * (av - fj) - (au - fi) * (cv - fj)) / area;
                        let wc = 1.0 - wa - wb;
                        if wa < -EDGE_EPSILON || wb < -EDGE_EPSILON || wc < -EDGE_EPSILON {
                            continue;
                        }
                        let y = wa * ay + wb * by + wc * cy;
                        if y < bottom {
                            continue;
                        }
                        let k = ((j - row_start) * columns + i) as usize;
                        let facing = winding_up;
                        if y <= top {
                            let below = f64::from_bits(out[k]);
                            let below_facing = bytes_of(out)[16 * n + k] as i8;
                            if y > below || (y == below && facing > below_facing) {
                                out[k] = y.to_bits();
                                bytes_of(out)[16 * n + k] = facing as u8;
                            }
                        } else {
                            let above = f64::from_bits(out[n + k]);
                            let above_facing = bytes_of(out)[17 * n + k] as i8;
                            if y < above || (y == above && facing > above_facing) {
                                out[n + k] = y.to_bits();
                                bytes_of(out)[17 * n + k] = facing as u8;
                            }
                        }
                    }
                }
            }
        }
    }
    // the answer over the work, in order: height k (4 bytes at 4k) never reaches below k + 1 (8 bytes at 8k + 8),
    // and inside k replaces below's facing k after it is read
    let mut hit = 0u32;
    for k in 0..n {
        let below = f64::from_bits(out[k]);
        let above = f64::from_bits(out[n + k]);
        let bytes = bytes_of(out);
        let (below_facing, above_facing) = (bytes[16 * n + k] as i8, bytes[17 * n + k] as i8);
        let found = below != f64::NEG_INFINITY;
        hit += u32::from(found);
        let height = if found { below as f32 } else { f32::NAN };
        let inside = (found && below_facing < 0) || (above != f64::INFINITY && above_facing > 0);
        bytes[4 * k..4 * k + 4].copy_from_slice(&height.to_le_bytes());
        bytes[16 * n + k] = u8::from(inside);
    }
    hit
}

/// The bytes of `words`.
fn bytes_of(words: &mut [u64]) -> &mut [u8] {
    // SAFETY: a `u64` is eight bytes with no padding, `u8` has no alignment, and the slice covers the same memory.
    unsafe { core::slice::from_raw_parts_mut(words.as_mut_ptr().cast(), words.len() * 8) }
}

/// `Math.floor` of a finite double (no `std`): toward minus infinity.
fn floor(x: f64) -> f64 {
    if !x.is_finite() || x.abs() >= 4_503_599_627_370_496.0 {
        return x;
    }
    let t = x as i64 as f64;
    if t > x {
        t - 1.0
    } else {
        t
    }
}

/// `Math.ceil` of a finite double.
fn ceil(x: f64) -> f64 {
    -floor(-x)
}

#[cfg(test)]
mod tests;
