//! [`Page`]: what the page-side module holds and answers, as typed calls. The exports in `lib.rs` turn addresses into
//! slices and records and delegate here, as `render-wasm`'s exports delegate to the core; the native tests call these.
//!
//! **The same contract as the core's exports of the same names** (`render-wasm/src/lib.rs` and
//! `render-wasm/src/exports/queries.rs`), over the page's own tables instead of the core's scene:
//!
//! - `frame_begin` latches the `FrameSettings` view planning reads and grows the four tables to the `Capacities`;
//! - `plan_views` writes view rows into the page's view table with `render_plan::views::plan_block`;
//! - `mesh_alloc` and `mesh_commit` give the decoder room for a mesh's bytes and, at the commit, keep a copy of its
//!   positions and indices when the mesh row has `mesh_flags::HAS_CPU_COPY` (and drop the copy when it has not), so
//!   the queries test rays against triangles; the room is given back at the commit (there is no device to upload to);
//! - the queries are `render_plan::query`'s, over a `Scene` made of the page's columns as they are when asked.
//!
//! **What the page does not do (stage (w)'s staging store).** It hands out no handles and keeps no written-row log:
//! the writer writes `gen`, `flags` and the hidden `dirty` mask itself. Nothing clears `dirty`, because the page runs
//! no `plan`: a row written since the table was made is recomputed by every query that reads its box (the queries'
//! rule for a row written since the last `plan`), so the answers are the core's whatever `world_bounds` holds.

use render_abi::tables::mesh_flags;
use render_abi::{Capacities, Drawable, FrameSettings, Mesh, Status, Submesh, View};
use render_plan::query::store::{GeometryStore, INDEX_MASK};
use render_plan::query::{self, DownGrid, QueryRay, QueryRect, RayHit, Scene};
use render_plan::views::{self, ViewPlanner};

use crate::store::Tables;

/// The room `mesh_alloc` gave a mesh row, until its commit.
#[derive(Debug, Default)]
struct Room {
    /// The handle it was given for; 0 for no room.
    mesh: u32,
    vertex_bytes: u32,
    index_bytes: u32,
    layout: u16,
    /// The bytes, in 4-byte words so the vertices and the indices start on 4-byte boundaries.
    words: Vec<u32>,
}

/// `bytes` up to the next multiple of 4, in 4-byte words.
const fn words(bytes: u32) -> usize {
    (bytes as usize).div_ceil(4)
}

/// The page-side module's state. See the module's documentation.
#[derive(Debug, Default)]
pub struct Page {
    tables: Tables,
    settings: FrameSettings,
    planner: ViewPlanner,
    picking: GeometryStore,
    /// Each mesh row's room, by row.
    rooms: Vec<Room>,
}

impl Page {
    /// A page with no rows reserved; allocates nothing.
    pub fn new() -> Self {
        Self::default()
    }

    /// `scene_reserve(table, rows)`: grows table `table` (1, 3, 4 or 7) to `rows` rows.
    pub fn reserve(&mut self, table: u32, rows: u32) -> Status {
        self.tables.reserve(table, rows)
    }

    /// `table_capacity(table)`: the rows reserved for `table`, 0 for a table the page does not hold.
    pub fn capacity(&self, table: u32) -> u32 {
        self.tables.capacity(table)
    }

    /// `table_column_ptr(table, column)`: a column's first byte, null for one the page does not hold.
    pub fn column_ptr(&self, table: u32, column: u32) -> *mut u8 {
        self.tables.column_ptr(table, column)
    }

    /// `frame_begin`: latches `settings` and grows the drawable, mesh, submesh and view tables to `capacities`.
    pub fn frame_begin(&mut self, capacities: &Capacities, settings: &FrameSettings) -> Status {
        self.settings = *settings;
        let wanted = [
            (Drawable::DESC.id, capacities.drawables),
            (Mesh::DESC.id, capacities.meshes),
            (Submesh::DESC.id, capacities.submeshes),
            (View::DESC.id, capacities.views),
        ];
        for (table, rows) in wanted {
            let status = self.tables.reserve(table, rows);
            if status != Status::Ok {
                return status;
            }
        }
        views::reserve(&mut self.planner, capacities)
    }

    /// `plan_views`: the view rows of the `count` requests at the start of `block`, with the outcome after them.
    pub fn plan_views(&mut self, block: &mut [u8], count: u32) -> Status {
        let views = self.tables.views();
        views::plan_block(&mut self.planner, block, count, &self.settings, &[], &views)
    }

    /// `mesh_alloc`: room for mesh `mesh`'s bytes (`vertex_bytes` of vertices in `layout`, then `index_bytes` of
    /// indices from the next 4-byte boundary), or `None`: the core's refusals (the null handle, a layout that is none,
    /// a size of 0, bytes that are not whole vertices or 16-bit indices) and a refused allocation.
    pub fn mesh_alloc(
        &mut self,
        mesh: u32,
        vertex_bytes: u32,
        index_bytes: u32,
        layout: u32,
    ) -> Option<&mut [u8]> {
        let row = (mesh & INDEX_MASK) as usize;
        let stride = u16::try_from(layout)
            .ok()
            .and_then(render_abi::tables::mesh_vertex_layout::stride)?;
        if row == 0
            || vertex_bytes == 0
            || !vertex_bytes.is_multiple_of(u32::from(stride))
            || index_bytes == 0
            || !index_bytes.is_multiple_of(2)
        {
            return None;
        }
        if row >= self.rooms.len() {
            self.rooms.try_reserve(row + 1 - self.rooms.len()).ok()?;
            self.rooms.resize_with(row + 1, Room::default);
        }
        let room = &mut self.rooms[row];
        let total = words(vertex_bytes) + words(index_bytes);
        room.mesh = 0;
        room.words.clear();
        room.words.try_reserve_exact(total).ok()?;
        room.words.resize(total, 0);
        room.mesh = mesh;
        room.vertex_bytes = vertex_bytes;
        room.index_bytes = index_bytes;
        room.layout = layout as u16;
        // SAFETY: `total` words of the vector, seen as their bytes.
        Some(unsafe {
            core::slice::from_raw_parts_mut(room.words.as_mut_ptr().cast::<u8>(), total * 4)
        })
    }

    /// `mesh_commit`: keeps a copy of mesh `mesh`'s geometry when its row has `HAS_CPU_COPY`, drops the copy when it
    /// has not, and gives the room back. Nothing for a mesh with no room under that handle.
    pub fn mesh_commit(&mut self, mesh: u32) {
        let row = (mesh & INDEX_MASK) as usize;
        let Some(room) = self.rooms.get_mut(row) else {
            return;
        };
        let room = core::mem::take(room);
        if room.mesh != mesh || mesh == 0 {
            return;
        }
        let flags = self
            .tables
            .column::<u16>(Mesh::DESC.id, Mesh::flags.index());
        let format = self
            .tables
            .column::<u8>(Mesh::DESC.id, Mesh::index_format.index());
        let (Some(&flags), Some(&format)) = (flags.get(row), format.get(row)) else {
            return;
        };
        if flags & mesh_flags::HAS_CPU_COPY == 0 {
            self.picking.forget(mesh);
            return;
        }
        // SAFETY: the room's words as bytes.
        let bytes = unsafe {
            core::slice::from_raw_parts(room.words.as_ptr().cast::<u8>(), room.words.len() * 4)
        };
        let vertex = &bytes[..room.vertex_bytes as usize];
        let index_at = words(room.vertex_bytes) * 4;
        let index = &bytes[index_at..index_at + room.index_bytes as usize];
        let _ = self.picking.keep(mesh, room.layout, vertex, format, index);
    }

    /// The scene's rows the queries read, as they are now.
    fn scene(&self) -> Scene<'_> {
        let t = &self.tables;
        let (d, m, s, v) = (
            Drawable::DESC.id,
            Mesh::DESC.id,
            Submesh::DESC.id,
            View::DESC.id,
        );
        Scene {
            dirty: t.column(d, Drawable::dirty.index()),
            gen: t.column(d, Drawable::gen.index()),
            flags: t.column(d, Drawable::flags.index()),
            layer_mask: t.column(d, Drawable::layer_mask.index()),
            world: t.column(d, Drawable::world.index()),
            world_bounds: t.column(d, Drawable::world_bounds.index()),
            mesh: t.column(d, Drawable::mesh.index()),
            mesh_dirty: t.column(m, Mesh::dirty.index()),
            mesh_gen: t.column(m, Mesh::gen.index()),
            local_bounds: t.column(m, Mesh::local_bounds.index()),
            submesh_first: t.column(m, Mesh::submesh_first.index()),
            submesh_count: t.column(m, Mesh::submesh_count.index()),
            index_start: t.column(s, Submesh::index_start.index()),
            index_count: t.column(s, Submesh::index_count.index()),
            view_projection: t.column(v, View::view_projection.index()),
        }
    }

    /// `query_ray`: the hits of `ray` among visible drawables on a layer of `mask`, nearest first, into `out`.
    pub fn query_ray(&self, ray: &QueryRay, mask: u32, out: &mut [RayHit]) -> u32 {
        query::ray(&self.scene(), &self.picking, ray, mask, out)
    }

    /// `query_bounds`: a live drawable's world box (min x, y, z, max x, y, z), or `None`.
    pub fn query_bounds(&self, drawable: u32) -> Option<[f32; 6]> {
        query::bounds(&self.scene(), drawable)
    }

    /// `query_rect`: the visible drawables on a layer of `mask` inside `rect`, into `out`.
    pub fn query_rect(&self, rect: &QueryRect, mask: u32, out: &mut [u32]) -> u32 {
        query::rect(&self.scene(), rect, mask, out)
    }

    /// `query_probe_ray_down`: one downward ray a cell of `grid`, answered in `out` (`render_plan::query`'s layout).
    pub fn query_probe_ray_down(&self, grid: &DownGrid, out: &mut [u64]) -> u32 {
        query::probe_ray_down(&self.scene(), &self.picking, grid, out)
    }
}
