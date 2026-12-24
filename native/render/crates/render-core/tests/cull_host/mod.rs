//! A host for the cull's tests: it reserves a frame, writes mesh, drawable and view rows the way the TypeScript
//! writer does (in place through `table_column_ptr`, with the dirty bit and the log, ruling R40), runs `plan`, and
//! reads `world_bounds` and `vis_mask` back from the same columns. Nothing here reaches inside the core.

#![allow(dead_code)]

#[path = "../common/mod.rs"]
pub mod common;

use render_abi::{drawable_flags, Drawable, Mesh, View};
use render_core::{frame, scene, Capacities, Core, FrameSettings, PlanSummary, Status};

pub const DRAWABLE: u32 = 1;
pub const MESH: u32 = 3;
pub const VIEW: u32 = 7;

/// The mesh table's one dirty group, `ALL`.
const MESH_ALL: u8 = 1;

/// A drawable that is drawn: `live` and `visible`.
pub const DRAWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE;

/// Capacities for `drawables` objects, `meshes` meshes and `views` views; each row table has its null row besides.
pub fn capacities(drawables: u32, meshes: u32, views: u32) -> Capacities {
    Capacities {
        drawables: drawables + 1,
        meshes: meshes + 1,
        views,
        log_rows: drawables + 1,
        ..Capacities::default()
    }
}

pub struct Host {
    pub core: Core,
    pub capacities: Capacities,
    frame: u32,
}

impl Host {
    pub fn new(capacities: Capacities) -> Host {
        Host {
            core: common::core(),
            capacities,
            frame: 0,
        }
    }

    /// `frame_begin` for a frame that culls `views` views, with the frame flags `flags`.
    pub fn begin_with(&mut self, views: u16, flags: u32) -> Status {
        self.frame += 1;
        let settings = FrameSettings {
            frame: self.frame,
            flags,
            view_count: views,
            ..FrameSettings::default()
        };
        frame::frame_begin(&mut self.core, &self.capacities, &settings)
    }

    /// `frame_begin` for a frame that culls `views` views.
    pub fn begin(&mut self, views: u16) {
        assert_eq!(self.begin_with(views, 0), Status::Ok);
    }

    pub fn plan(&mut self) -> PlanSummary {
        *frame::plan(&mut self.core)
    }

    fn write<T>(&mut self, table: u32, column: usize, handle: u32, value: T, group: u8) {
        let log_rows = self.capacities.log_rows;
        common::write(
            &mut self.core,
            table,
            column,
            common::row(handle),
            value,
            group,
            log_rows,
        );
    }

    /// A new mesh whose local box is `local` (min `x, y, z`, then max).
    pub fn mesh(&mut self, local: [f32; 6]) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, MESH);
        assert_ne!(handle, 0, "no mesh row left");
        self.set_local(handle, local);
        handle
    }

    pub fn set_local(&mut self, mesh: u32, local: [f32; 6]) {
        self.write(MESH, Mesh::local_bounds.index(), mesh, local, MESH_ALL);
    }

    /// A new drawn drawable of `mesh` at `world`.
    pub fn drawable(&mut self, mesh: u32, world: [f32; 16]) -> u32 {
        let handle = scene::try_alloc(&mut self.core.scene, DRAWABLE);
        assert_ne!(handle, 0, "no drawable row left");
        self.set_flags(handle, DRAWN);
        self.set_mesh(handle, mesh);
        self.set_world(handle, world);
        handle
    }

    pub fn set_flags(&mut self, handle: u32, flags: u16) {
        self.write(
            DRAWABLE,
            Drawable::flags.index(),
            handle,
            flags,
            common::group("FLAGS"),
        );
    }

    pub fn set_mesh(&mut self, handle: u32, mesh: u32) {
        self.write(
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
    }

    pub fn set_world(&mut self, handle: u32, world: [f32; 16]) {
        self.write(
            DRAWABLE,
            Drawable::world.index(),
            handle,
            world,
            common::group("TRANSFORM"),
        );
    }

    /// `world` in place and nothing else: no dirty bit and no log, so the core is not told the row moved.
    pub fn poke_world(&mut self, handle: u32, world: [f32; 16]) {
        let at = common::cell::<[f32; 16]>(
            &mut self.core,
            DRAWABLE,
            Drawable::world.index(),
            common::row(handle),
        );
        // SAFETY: `cell` checked the row.
        unsafe { at.write(world) };
    }

    pub fn free(&mut self, handle: u32) {
        scene::free(&mut self.core.scene, DRAWABLE, handle);
    }

    /// View row `view`'s six planes.
    pub fn view(&mut self, view: usize, planes: [f32; 24]) {
        let at = common::cell::<[f32; 24]>(&mut self.core, VIEW, View::planes.index(), view);
        // SAFETY: `cell` checked the row.
        unsafe { at.write(planes) };
    }

    /// A row's `world_bounds`: min `x, y, z`, pad, max `x, y, z`, pad.
    pub fn bounds(&mut self, handle: u32) -> [f32; 8] {
        self.bounds_at(common::row(handle))
    }

    pub fn bounds_at(&mut self, row: usize) -> [f32; 8] {
        common::read(
            &mut self.core,
            DRAWABLE,
            Drawable::world_bounds.index(),
            row,
        )
    }

    pub fn vis(&mut self, handle: u32) -> u32 {
        self.vis_at(common::row(handle))
    }

    pub fn vis_at(&mut self, row: usize) -> u32 {
        common::read(&mut self.core, DRAWABLE, Drawable::vis_mask.index(), row)
    }
}

/// A box of half-size `half` around the origin.
pub fn cube(half: f32) -> [f32; 6] {
    [-half, -half, -half, half, half, half]
}

/// The column-major matrix that only moves by `x, y, z`.
pub fn translation(x: f32, y: f32, z: f32) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0;
    m[15] = 1.0;
    m[12] = x;
    m[13] = y;
    m[14] = z;
    m
}

/// A plane nothing is outside of.
pub const EVERYWHERE: [f32; 4] = [0.0, 0.0, 0.0, 1.0];

/// Six planes that keep the points with `lo <= x <= hi` (the other four keep everything).
pub fn slab_x(lo: f32, hi: f32) -> [f32; 24] {
    let mut planes = [0.0; 24];
    planes[..4].copy_from_slice(&[1.0, 0.0, 0.0, -lo]);
    planes[4..8].copy_from_slice(&[-1.0, 0.0, 0.0, hi]);
    for plane in planes[8..].as_chunks_mut::<4>().0 {
        plane.copy_from_slice(&EVERYWHERE);
    }
    planes
}

/// A fixed sequence of numbers in 0..1 (the Park-Miller generator `casterCulling.test.ts` uses).
pub struct Sequence(u64);

impl Sequence {
    pub fn new(seed: u64) -> Sequence {
        Sequence(seed)
    }

    pub fn next(&mut self) -> f32 {
        self.0 = self.0 * 16807 % 2147483647;
        (self.0 as f64 / 2147483647.0) as f32
    }

    /// A number in `lo..hi`.
    pub fn between(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.next()
    }
}

/// A seeded scene's inputs: local boxes, and for each drawable its mesh and its matrix; and views' planes.
pub struct Vectors {
    pub locals: Vec<[f32; 6]>,
    pub mesh_of: Vec<usize>,
    pub worlds: Vec<[f32; 16]>,
    pub views: Vec<[f32; 24]>,
}

/// `rows` drawables of `meshes` meshes spread over a cube of side `2 × extent`, turned and scaled each its own way,
/// and `views` views of six planes that each keep roughly the middle of the scene. Finite numbers only.
pub fn vectors(seed: u64, rows: usize, meshes: usize, views: usize, extent: f32) -> Vectors {
    let mut r = Sequence::new(seed);
    let locals = (0..meshes)
        .map(|_| {
            let (cx, cy, cz) = (
                r.between(-2.0, 2.0),
                r.between(-2.0, 2.0),
                r.between(-2.0, 2.0),
            );
            let (hx, hy, hz) = (
                r.between(0.1, 3.0),
                r.between(0.1, 3.0),
                r.between(0.1, 3.0),
            );
            [cx - hx, cy - hy, cz - hz, cx + hx, cy + hy, cz + hz]
        })
        .collect();
    let mut mesh_of = Vec::with_capacity(rows);
    let mut worlds = Vec::with_capacity(rows);
    for _ in 0..rows {
        mesh_of.push(((r.next() * meshes as f32) as usize).min(meshes - 1));
        worlds.push(matrix(&mut r, extent));
    }
    let views = (0..views)
        .map(|_| {
            let mut planes = [0.0; 24];
            for plane in planes.as_chunks_mut::<4>().0 {
                let (a, b, c) = (
                    r.between(-0.5, 0.5),
                    r.between(-0.5, 0.5),
                    r.between(-0.5, 0.5),
                );
                let length = (a * a + b * b + c * c).sqrt().max(1e-3);
                plane.copy_from_slice(&[
                    a / length,
                    b / length,
                    c / length,
                    extent * r.between(0.1, 0.6),
                ]);
            }
            planes
        })
        .collect();
    Vectors {
        locals,
        mesh_of,
        worlds,
        views,
    }
}

/// A rotation (from a unit quaternion: square roots only, so every platform makes the same bits) times a scale of
/// 0.25 to 4 an axis, at a place within `extent` of the origin on each axis.
fn matrix(r: &mut Sequence, extent: f32) -> [f32; 16] {
    let (mut x, mut y, mut z, mut w) = (
        r.between(-1.0, 1.0),
        r.between(-1.0, 1.0),
        r.between(-1.0, 1.0),
        r.between(-1.0, 1.0),
    );
    let length = (x * x + y * y + z * z + w * w).sqrt().max(1e-3);
    x /= length;
    y /= length;
    z /= length;
    w /= length;
    let (sx, sy, sz) = (
        r.between(0.25, 4.0),
        r.between(0.25, 4.0),
        r.between(0.25, 4.0),
    );
    [
        (1.0 - 2.0 * (y * y + z * z)) * sx,
        2.0 * (x * y + z * w) * sx,
        2.0 * (x * z - y * w) * sx,
        0.0,
        2.0 * (x * y - z * w) * sy,
        (1.0 - 2.0 * (x * x + z * z)) * sy,
        2.0 * (y * z + x * w) * sy,
        0.0,
        2.0 * (x * z + y * w) * sz,
        2.0 * (y * z - x * w) * sz,
        (1.0 - 2.0 * (x * x + y * y)) * sz,
        0.0,
        r.between(-extent, extent),
        r.between(-extent, extent),
        r.between(-extent, extent),
        1.0,
    ]
}

/// A host holding `vectors`, its first frame begun and every row written; `plan` has not run. Returns the host,
/// each drawable's handle and each mesh's.
pub fn host_of(vectors: &Vectors) -> (Host, Vec<u32>, Vec<u32>) {
    let mut host = Host::new(capacities(
        vectors.worlds.len() as u32,
        vectors.locals.len() as u32,
        vectors.views.len() as u32,
    ));
    host.begin(vectors.views.len() as u16);
    let meshes: Vec<u32> = vectors
        .locals
        .iter()
        .map(|local| host.mesh(*local))
        .collect();
    let handles = vectors
        .worlds
        .iter()
        .zip(&vectors.mesh_of)
        .map(|(world, &mesh)| host.drawable(meshes[mesh], *world))
        .collect();
    for (view, planes) in vectors.views.iter().enumerate() {
        host.view(view, *planes);
    }
    (host, handles, meshes)
}
