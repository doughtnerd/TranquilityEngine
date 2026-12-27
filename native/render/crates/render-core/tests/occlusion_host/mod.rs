//! A host for the occlusion stage's tests: it reserves a frame, writes mesh, drawable, view and view-input rows the
//! way the TypeScript writer does (in place through `table_column_ptr`, with the dirty bit and the log), gives the
//! stage its occlusion inputs through the functions the exports will call, runs `plan`, and reads `OcclusionOut`
//! back. Nothing here reaches inside the core.

#![allow(dead_code)]

#[path = "../common/mod.rs"]
pub mod common;

use render_abi::{drawable_flags, Drawable, Mesh, View, ViewInputs};
use render_core::occlusion::{self, OcclusionRow, OcclusionTier, OcclusionView};
use render_core::{frame, scene, Capacities, Core, FrameSettings, PlanSummary, Status};

pub const DRAWABLE: u32 = 1;
pub const MESH: u32 = 3;
pub const VIEW_INPUTS: u32 = 6;
pub const VIEW: u32 = 7;

/// The mesh table's one dirty group, `ALL`.
const MESH_ALL: u8 = 1;

/// A drawable that is drawn: `live` and `visible`.
pub const DRAWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE;

/// Capacities for `drawables` objects (each with a mesh of its own, and as many LOD groups; twice as many meshes, for
/// drawables made again), `views` views and `slots` visibility slots.
pub fn capacities(drawables: u32, views: u32, slots: u32) -> Capacities {
    Capacities {
        drawables: drawables + 1,
        meshes: 2 * drawables + 1,
        views,
        vis_slots: slots,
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
    /// A core that occludes (`occlude`) or leaves occlusion to the host.
    pub fn new(capacities: Capacities, occlude: bool) -> Host {
        let mut core = common::core();
        occlusion::set_occluding(&mut core.occlusion, occlude);
        Host {
            core,
            capacities,
            frame: 0,
        }
    }

    /// `frame_begin` for a frame of `views` views with the frame flags `flags`.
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

    /// A new drawn drawable with a mesh of its own whose model-space box is `local`, at `world`, in visibility slot
    /// `slot` and LOD group row `group` (0: none).
    pub fn drawable(&mut self, local: [f32; 6], world: [f32; 16], slot: u32, group: u32) -> u32 {
        let mesh = scene::try_alloc(&mut self.core.scene, MESH);
        assert_ne!(mesh, 0, "no mesh row left");
        self.write(MESH, Mesh::local_bounds.index(), mesh, local, MESH_ALL);
        let handle = scene::try_alloc(&mut self.core.scene, DRAWABLE);
        assert_ne!(handle, 0, "no drawable row left");
        self.set_flags(handle, DRAWN);
        self.write(
            DRAWABLE,
            Drawable::mesh.index(),
            handle,
            mesh,
            common::group("MESH"),
        );
        self.write(
            DRAWABLE,
            Drawable::lod_group.index(),
            handle,
            group,
            common::group("MESH"),
        );
        self.write(
            DRAWABLE,
            Drawable::vis_slot.index(),
            handle,
            slot,
            common::group("FLAGS"),
        );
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

    pub fn set_world(&mut self, handle: u32, world: [f32; 16]) {
        self.write(
            DRAWABLE,
            Drawable::world.index(),
            handle,
            world,
            common::group("TRANSFORM"),
        );
    }

    pub fn free(&mut self, handle: u32) {
        scene::free(&mut self.core.scene, DRAWABLE, handle);
    }

    /// View row `view`: its key, kind, matrix and planes in the view table, and its occlusion input.
    pub fn view(
        &mut self,
        view: usize,
        key: u32,
        kind: u8,
        matrix: [f32; 16],
        planes: [f32; 24],
        input: OcclusionView,
    ) {
        let core = &mut self.core;
        // SAFETY (each write): `cell` checked the row.
        unsafe {
            common::cell::<u32>(core, VIEW, View::key_hash.index(), view).write(key);
            common::cell::<u8>(core, VIEW, View::kind.index(), view).write(kind);
            common::cell::<[f32; 16]>(core, VIEW, View::view_projection.index(), view)
                .write(matrix);
            common::cell::<[f32; 24]>(core, VIEW, View::planes.index(), view).write(planes);
        }
        assert_eq!(
            occlusion::set_view(&mut core.occlusion, view as u32, input),
            Status::Ok
        );
    }

    /// Slot `slot` of view `view`'s inputs: its level and `hidden` (the other columns as drawn).
    pub fn input(&mut self, view: usize, slot: u32, level: u8, hidden: u8) {
        let at = view * self.capacities.vis_slots as usize + slot as usize;
        let core = &mut self.core;
        // SAFETY (each write): `cell` checked the row.
        unsafe {
            common::cell::<u8>(core, VIEW_INPUTS, ViewInputs::levels.index(), at).write(level);
            common::cell::<u8>(core, VIEW_INPUTS, ViewInputs::hidden.index(), at).write(hidden);
        }
    }

    /// Slot `slot` of view `view`'s crossfade: the level it leaves (255: none, or a culled one) and its value.
    pub fn crossfade(&mut self, view: usize, slot: u32, from: u8, fade: f32) {
        let at = view * self.capacities.vis_slots as usize + slot as usize;
        let core = &mut self.core;
        // SAFETY (each write): `cell` checked the row.
        unsafe {
            common::cell::<u8>(core, VIEW_INPUTS, ViewInputs::fade_levels.index(), at).write(from);
            common::cell::<f32>(core, VIEW_INPUTS, ViewInputs::fade.index(), at).write(fade);
        }
    }

    /// Every slot of view `view` drawn at level 0, none fading.
    pub fn all_drawn(&mut self, view: usize) {
        for slot in 0..self.capacities.vis_slots {
            self.input(view, slot, 0, 0);
            self.crossfade(view, slot, 255, 0.0);
        }
    }

    pub fn tier(&mut self, tier: OcclusionTier) {
        occlusion::set_tier(&mut self.core.occlusion, tier);
    }

    pub fn row(&mut self, handle: u32, input: OcclusionRow) {
        assert_eq!(
            occlusion::set_row(&mut self.core.occlusion, handle, input),
            Status::Ok
        );
    }

    pub fn geometry(
        &mut self,
        id: u32,
        positions: &[f32],
        indices: &[u32],
        errors: &[f32],
        neighbors: &[u32],
        diagonal: f64,
    ) {
        assert_eq!(
            occlusion::set_geometry(
                &mut self.core.occlusion,
                id,
                positions,
                indices,
                errors,
                neighbors,
                diagonal
            ),
            Status::Ok
        );
    }

    pub fn occluder(&mut self, id: u32, geometries: &[u32], local: [f32; 6], opaque: bool) {
        assert_eq!(
            occlusion::set_occluder(&mut self.core.occlusion, id, geometries, local, opaque),
            Status::Ok
        );
    }

    /// The drawable rows the last plan found occluded in view `view`, ascending.
    pub fn occluded(&self, view: u32) -> Vec<u32> {
        let out = &self.core.frame.occlusion;
        // SAFETY: read after the plan that published it, before the next frame_begin.
        (0..out.rows)
            .filter(|&row| unsafe { out.is_occluded(view, row) })
            .collect()
    }

    /// The drawable rows view `view` rasterised, in order.
    pub fn occluders(&self, view: u32) -> Vec<u32> {
        // SAFETY: as `occluded`.
        unsafe { self.core.frame.occlusion.view_occluders(view).to_vec() }
    }
}

/// The 12 triangles of a unit cube around the origin (the built-in cube's corners), with their edge neighbours as
/// `edgeNeighbors` makes them: positions, indices, neighbours.
pub fn cube() -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let mut positions = Vec::new();
    for k in 0..8u32 {
        positions.extend_from_slice(&[
            if k & 1 != 0 { 0.5 } else { -0.5 },
            if k & 2 != 0 { 0.5 } else { -0.5 },
            if k & 4 != 0 { 0.5 } else { -0.5 },
        ]);
    }
    // outward, counter-clockwise seen from outside
    let quads: [[u32; 4]; 6] = [
        [0, 2, 3, 1], // -z
        [4, 5, 7, 6], // +z
        [0, 1, 5, 4], // -y
        [2, 6, 7, 3], // +y
        [0, 4, 6, 2], // -x
        [1, 3, 7, 5], // +x
    ];
    let mut indices = Vec::new();
    for q in quads {
        indices.extend_from_slice(&[q[0], q[1], q[2], q[0], q[2], q[3]]);
    }
    let neighbors = edge_neighbors(&indices);
    (positions, indices, neighbors)
}

/// Each triangle's neighbour across edge a to b, b to c and c to a: the triangle that has the same edge the other way
/// round, or `u32::MAX`.
pub fn edge_neighbors(indices: &[u32]) -> Vec<u32> {
    let n = indices.len() / 3;
    let mut out = vec![u32::MAX; n * 3];
    for t in 0..n {
        for e in 0..3 {
            let (a, b) = (indices[t * 3 + e], indices[t * 3 + (e + 1) % 3]);
            for u in 0..n {
                if u == t {
                    continue;
                }
                for f in 0..3 {
                    if indices[u * 3 + f] == b && indices[u * 3 + (f + 1) % 3] == a {
                        out[t * 3 + e] = u as u32;
                    }
                }
            }
        }
    }
    out
}

/// The column-major matrix of a scale by `s` then a move by `t`.
pub fn placed(t: [f32; 3], s: [f32; 3]) -> [f32; 16] {
    let mut m = [0.0; 16];
    m[0] = s[0];
    m[5] = s[1];
    m[10] = s[2];
    m[15] = 1.0;
    m[12] = t[0];
    m[13] = t[1];
    m[14] = t[2];
    m
}

/// A perspective view at `eye` looking along +z with a vertical field of view of 90° and aspect `aspect`, near 0.1
/// and far 100 (depth 0 to 1): its matrix, its planes and its occlusion input.
pub fn looking_z(eye: [f64; 3], aspect: f64) -> ([f32; 16], [f32; 24], OcclusionView) {
    let (n, f) = (0.1f64, 100.0f64);
    let sy = 1.0f64; // cot(45°)
    let sx = sy / aspect;
    // clip = P · (p − eye): x' = sx·x, y' = sy·y, z' = f/(f−n)·z − f·n/(f−n), w = z
    let a = f / (f - n);
    let b = -f * n / (f - n);
    let (ex, ey, ez) = (eye[0], eye[1], eye[2]);
    let m64 = [
        sx,
        0.0,
        0.0,
        0.0,
        0.0,
        sy,
        0.0,
        0.0,
        0.0,
        0.0,
        a,
        1.0,
        -sx * ex,
        -sy * ey,
        -a * ez + b,
        -ez,
    ];
    let matrix = m64.map(|v| v as f32);
    // rows of the matrix: r0 x, r1 y, r2 z, r3 w; planes: near r2, far r3−r2, left r3+r0, right r3−r0, bottom
    // r3+r1, top r3−r1 (a point inside where each is at least 0), normalised
    let row = |i: usize| [m64[i], m64[4 + i], m64[8 + i], m64[12 + i]];
    let (r0, r1, r2, r3) = (row(0), row(1), row(2), row(3));
    let combos = [
        r2,
        sub(r3, r2),
        add(r3, r0),
        sub(r3, r0),
        add(r3, r1),
        sub(r3, r1),
    ];
    let mut planes = [0f32; 24];
    for (k, p) in combos.iter().enumerate() {
        let l = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
        for j in 0..4 {
            planes[k * 4 + j] = (p[j] / l) as f32;
        }
    }
    (
        matrix,
        planes,
        OcclusionView {
            occlude: true,
            eye,
            near: n,
            far: f,
            sx,
            sy,
        },
    )
}

/// A fixed sequence of numbers in 0..1 (the Park-Miller generator the core's seeded tests use).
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

fn add(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]]
}

fn sub(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]]
}
