//! [`Page`]: what the page-side module holds and answers, as typed calls. The exports in `lib.rs` turn addresses into
//! slices and records and delegate here, as `render-wasm`'s exports delegate to the core; the native tests call these.
//!
//! **The same contract as the core's exports of the same names** (`render-wasm/src/lib.rs`,
//! `render-wasm/src/exports/queries.rs` and `packets.rs`), over the page's own scene instead of the core's:
//!
//! - the scene is the core's scene module itself (`render-core/src/scene`, compiled into this crate): every table of
//!   the family laid out by the same rule, the row tables' handles (first-in-first-out free list, retirement), their
//!   dirty masks and logs, the write window (`frame_open`, R55) and the frees' timing (R41). So the host's writers,
//!   its handle pool and its views serve this module exactly as they serve the core;
//! - `frame_begin` refuses what the core refuses for its records (more view, pass or cascade rows than the capacities
//!   hold), grows the frame arena, the scene and the view planner, and opens the window as the core does (R42);
//! - `packet_pack` is the page's end of frame in place of `plan`: the scene's own stage, then the worker's packet
//!   (`render_core::scene::packet::pack`, the same code), into the frame arena or any span the host gives;
//! - `plan_views` writes view rows into the scene's view table with `render_plan::views::plan_block`;
//! - `mesh_alloc` and `mesh_commit` give the decoder room for a mesh's bytes and, at the commit, keep a copy of its
//!   positions and indices when the mesh row has `mesh_flags::HAS_CPU_COPY` (and drop the copy when it has not), so
//!   the queries test rays against triangles; the room is given back at the commit (there is no device to upload to);
//! - the queries are `render_plan::query`'s, over a `Scene` made of the scene's columns as they are when asked;
//! - `texture_alloc`, `texture_stage`, `texture_write` and `texture_free` hand out and check texture handles as the
//!   core's table does, with no texture behind them (`textures.rs`; the worker's core makes the textures, task W11);
//! - `skin_palette_ptr` is a palette arena laid out as the core's, which the page's host hands to the worker
//!   (`palettes.rs`, task W12b): nothing is skinned here.
//!
//! **World boxes.** `world_bounds` is a column only the core's plan writes, and the page runs no plan: every query
//! recomputes a drawable's box from its matrix and its mesh's local box (the queries' rule for a row written since the
//! last `plan`, here read as true for every mesh row), so the answers are the core's whatever `world_bounds` holds.
//!
//! **What the page does not have:** the core's planning stages (culling, LOD selection, batching, lights, casters),
//! the device, the rings (their addresses are 0, as a core's before its first frame) and the group call's masks. What
//! depends on them is the worker's.

use render_abi::tables::mesh_flags;
use render_abi::{
    Capacities, Diagnostics, Drawable, FrameSettings, Mesh, Status, Submesh, View, WireRecord,
};
use render_plan::query::store::{interleaved_bytes, GeometryStore, INDEX_MASK};
use render_plan::query::{self, DownGrid, QueryRay, QueryRect, RayHit, Scene};
use render_plan::views::{self, ViewPlanner};

use crate::frame::Core;
use crate::palettes::Palettes;
use crate::scene::{self, packet, SceneOut, SceneState};
use crate::textures::Textures;

/// The room `mesh_alloc` gave a mesh row, until its commit.
#[derive(Debug, Default)]
struct Room {
    /// The handle it was given for; 0 for no room.
    mesh: u32,
    vertex_bytes: u32,
    index_bytes: u32,
    /// The `mesh_vertex_layout` (the low 16 bits of `mesh_alloc`'s `layout`).
    layout: u16,
    /// The interleaved vertices' bytes at the start of the vertex bytes: all of them for a mesh of one stream, less
    /// the streams that follow them for a mesh of several (`mesh_alloc`'s notes). What the picking copy keeps.
    interleaved_bytes: u32,
    /// The bytes, in 4-byte words so the vertices and the indices start on 4-byte boundaries.
    words: Vec<u32>,
}

/// `bytes` up to the next multiple of 4, in 4-byte words.
const fn words(bytes: u32) -> usize {
    (bytes as usize).div_ceil(4)
}

/// 64 bytes on a 64-byte boundary: the frame arena's unit, as the core's (a matrix column's alignment).
#[derive(Clone, Copy, Debug)]
#[repr(C, align(64))]
struct Line([u8; 64]);

/// The page-side module's state. See the module's documentation.
#[derive(Debug, Default)]
pub struct Page {
    core: Core,
    /// The frame arena (`arena_ptr`): where the host has `packet_pack` write the packet.
    arena: Vec<Line>,
    planner: ViewPlanner,
    picking: GeometryStore,
    /// Each mesh row's room, by row.
    rooms: Vec<Room>,
    /// A non-zero byte for each mesh row: the queries read every mesh row as written since the last plan, so they
    /// recompute every world box (see the module's doc).
    recompute: Vec<u8>,
    /// The texture handles the page's material texture source is given (`textures.rs`, task W11).
    pub(crate) textures: Textures,
    /// The skin palettes the host writes for the worker (`palettes.rs`, task W12b).
    palettes: Palettes,
}

/// Column `column` of table `table` in `scene` as a slice of its rows (empty before the table has any).
fn column<'a, T>(scene: &'a mut SceneState, table: u32, column: usize) -> &'a [T] {
    let rows = scene::capacity(scene, table) as usize;
    let at = scene::column_ptr(scene, table, column as u32);
    if at.is_null() || rows == 0 {
        return &[];
    }
    debug_assert!(at.cast::<T>().is_aligned());
    // SAFETY: the column holds `capacity` rows of its row type from an address on the column's alignment, at least
    // `T`'s for the columns the callers name; the host writes between calls, never during one, and nothing in the
    // page writes the column while the slice lives (one call).
    unsafe { core::slice::from_raw_parts(at.cast::<T>(), rows) }
}

impl Page {
    /// A page with no rows reserved; allocates nothing.
    pub fn new() -> Self {
        Self::default()
    }

    /// `scene_reserve(table, rows)`: grows table `table` (any of the family) to at least `rows` rows.
    pub fn reserve(&mut self, table: u32, rows: u32) -> Status {
        let status = scene::reserve_rows(&mut self.core.scene, table, rows);
        if status.is_ok() && table == Mesh::DESC.id {
            return self.grow_recompute();
        }
        status
    }

    /// `table_capacity(table)`: the rows reserved for `table`, 0 for a table that does not exist.
    pub fn capacity(&self, table: u32) -> u32 {
        scene::capacity(&self.core.scene, table)
    }

    /// `table_column_ptr(table, column)`: a column's first byte, null for one that does not exist and before the
    /// table has rows.
    pub fn column_ptr(&mut self, table: u32, column: u32) -> *mut u8 {
        scene::column_ptr(&mut self.core.scene, table, column)
    }

    /// `log_ptr(table)`: a row table's log of written rows (`u32 count, u32 rows[]`), null for any other table and
    /// before the table has a row.
    pub fn log_ptr(&mut self, table: u32) -> *mut u8 {
        scene::log_ptr(&mut self.core.scene, table)
    }

    /// `frame_begin`: latches the records, then grows the frame arena, the scene and the view planner; opens the write
    /// window when every reserve succeeded (R42). A refusal leaves every row as it was.
    pub fn frame_begin(&mut self, capacities: &Capacities, settings: &FrameSettings) -> Status {
        self.frame_begin_records(capacities, settings, &[])
    }

    /// [`Page::frame_begin`] with the frame records behind the settings (`records`, their bytes; `scene/records.rs`),
    /// which the frame's packet carries; refused where the core refuses them.
    pub fn frame_begin_records(
        &mut self,
        capacities: &Capacities,
        settings: &FrameSettings,
        records: &[u8],
    ) -> Status {
        let frame = &mut self.core.frame;
        // what the last pack published names memory a reserve below may move
        frame.scene = SceneOut::default();
        frame.capacities = *capacities;
        frame.settings = *settings;
        if u32::from(settings.view_count) > capacities.views
            || u32::from(settings.pass_count) > capacities.passes
            || u32::from(settings.cascade_count) > capacities.cascades
            || frame.records.take(settings, records).is_err()
        {
            return Status::BadArgument;
        }
        let lines = (capacities.arena_bytes as usize).div_ceil(64);
        if lines > self.arena.len() {
            if self
                .arena
                .try_reserve_exact(lines - self.arena.len())
                .is_err()
            {
                return Status::MemoryRefused;
            }
            self.arena.resize(lines, Line([0; 64]));
        }
        let status = scene::reserve(&mut self.core.scene, capacities);
        if !status.is_ok() {
            return status;
        }
        let status = views::reserve(&mut self.planner, capacities);
        if !status.is_ok() {
            return status;
        }
        let status = self.palettes.reserve(capacities.palette_joints);
        if !status.is_ok() {
            return status;
        }
        let status = self.grow_recompute();
        if !status.is_ok() {
            return status;
        }
        scene::accept(&mut self.core.scene);
        Status::Ok
    }

    /// The mesh rows' recompute bytes, as many as the mesh table has rows.
    fn grow_recompute(&mut self) -> Status {
        let rows = self.capacity(Mesh::DESC.id) as usize;
        if rows > self.recompute.len() {
            if self
                .recompute
                .try_reserve_exact(rows - self.recompute.len())
                .is_err()
            {
                return Status::MemoryRefused;
            }
            self.recompute.resize(rows, 1);
        }
        Status::Ok
    }

    /// `frame_open`: opens the write window, once a pack (R55): the rows the last pack freed go back to the supply.
    pub fn frame_open(&mut self) {
        scene::open(&mut self.core.scene);
    }

    /// `table_alloc_batch`: fresh handles of row table `table` into `out`; how many.
    pub fn alloc_batch(&mut self, table: u32, out: &mut [u32]) -> u32 {
        scene::alloc_batch(&mut self.core.scene, table, out)
    }

    /// `table_try_alloc`: one handle of row table `table`, 0 when its reserved rows are used up (counted).
    pub fn try_alloc(&mut self, table: u32) -> u32 {
        scene::try_alloc(&mut self.core.scene, table)
    }

    /// `table_free`: queues `handle` of row table `table` to be freed at the next pack (R41).
    pub fn free(&mut self, table: u32, handle: u32) {
        scene::free(&mut self.core.scene, table, handle);
    }

    /// `table_stale`: the host skipped `count` writes through stale handles of `table` (counted).
    pub fn stale(&mut self, table: u32, count: u32) {
        scene::stale(&mut self.core.scene, table, count);
    }

    /// `arena_ptr`: the frame arena's first byte, null while nothing is reserved.
    pub fn arena_ptr(&mut self) -> *mut u8 {
        if self.arena.is_empty() {
            core::ptr::null_mut()
        } else {
            self.arena.as_mut_ptr().cast()
        }
    }

    /// `skin_palette_ptr`: the palette arena's first float, null while no frame asked for a joint.
    pub fn palette_ptr(&mut self) -> *mut f32 {
        self.palettes.as_mut_ptr()
    }

    /// `packet_pack`: the page's end of frame, in place of `plan` (the scene's stage), and the worker's packet into
    /// `out`. Its length, or 0 when `out` is too small (the host then resyncs).
    pub fn pack(&mut self, out: &mut [u8]) -> u32 {
        packet::pack(&mut self.core, out)
    }

    /// `diagnostics`: the `Diagnostics` record into `out` (the scene's counters and the packet's; the page has no
    /// pipelines and no rings). The bytes written, 0 when `out` is too small.
    pub fn diagnostics(&self, out: &mut [u8]) -> u32 {
        let counts = scene::counts(&self.core.scene);
        let packets = packet::counts(&self.core.scene);
        let settings = &self.core.frame.settings;
        let [mut rows_live, mut rows_live_high, mut rows_live_top] = [[0u32; 16]; 3];
        for (id, &live) in counts.live.iter().enumerate() {
            match id {
                0..=15 => rows_live[id] = live,
                16..=31 => rows_live_high[id - 16] = live,
                _ => rows_live_top[id - 32] = live,
            }
        }
        rows_live[6] =
            u32::from(settings.view_count).saturating_mul(self.core.frame.capacities.vis_slots);
        rows_live[7] = u32::from(settings.view_count);
        rows_live[8] = u32::from(settings.pass_count);
        rows_live[9] = u32::from(settings.cascade_count);
        let record = Diagnostics {
            stale_writes: counts.stale_writes,
            create_refused: counts.create_refused,
            log_overflows: counts.log_overflows,
            memory_bytes: u32::try_from(counts.bytes).unwrap_or(u32::MAX),
            grow_count: counts.grow_count,
            rows_live,
            rows_live_high,
            rows_live_top,
            packets_dropped: packets.dropped,
            packets_merged: packets.merged,
            ..Diagnostics::default()
        };
        match record.encode_into(out) {
            Ok(()) => Diagnostics::STRIDE,
            Err(_) => 0,
        }
    }

    /// `plan_views`: the view rows of the `count` requests at the start of `block`, with the outcome after them.
    pub fn plan_views(&mut self, block: &mut [u8], count: u32) -> Status {
        let table = View::DESC.id;
        let rows = self.capacity(table);
        let mut bases = [core::ptr::null_mut::<u8>(); View::COLUMNS];
        for (c, base) in bases.iter_mut().enumerate() {
            *base = self.column_ptr(table, c as u32);
        }
        // SAFETY: each address is the scene's column of the view table, holding `rows` rows.
        let views = unsafe { View::from_bases(bases, rows) };
        views::plan_block(
            &mut self.planner,
            block,
            count,
            &self.core.frame.settings,
            &[],
            &views,
        )
    }

    /// `mesh_alloc`: room for mesh `mesh`'s bytes (`vertex_bytes` of vertices, then `index_bytes` of indices from the
    /// next 4-byte boundary), or `None`: the core's refusals (the null handle, a layout that is none, streams that
    /// do not go together, a size of 0, bytes that are not whole vertices or 16-bit indices) and a refused
    /// allocation.
    ///
    /// **A mesh of several streams** (layout revision 11, ruling R108; the core's `passes/geometry.rs`): `layout`'s
    /// low 16 bits are the `mesh_vertex_layout`, the 8 above the `mesh_streams` bits of the streams that follow the
    /// interleaved vertices in the vertex bytes, in bit order, one entry a vertex each (a morph target's delta once a
    /// target), and the top 8 the count of morph targets (task D14). The page takes the bytes as the
    /// core does (the worker's core is handed them whole, `CoreMemory.tap`); its picking copy keeps the interleaved
    /// vertices only, which is where the positions are.
    pub fn mesh_alloc(
        &mut self,
        mesh: u32,
        vertex_bytes: u32,
        index_bytes: u32,
        layout: u32,
    ) -> Option<&mut [u8]> {
        let row = (mesh & INDEX_MASK) as usize;
        // the streams the core takes, whole vertices of them (`interleaved_bytes`, shared with the core's glue)
        let interleaved = interleaved_bytes(layout, vertex_bytes)?;
        if row == 0
            || vertex_bytes == 0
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
        room.interleaved_bytes = interleaved;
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
        let scene = &mut self.core.scene;
        let flags = column::<u16>(scene, Mesh::DESC.id, Mesh::flags.index())
            .get(row)
            .copied();
        let format = column::<u8>(scene, Mesh::DESC.id, Mesh::index_format.index())
            .get(row)
            .copied();
        let (Some(flags), Some(format)) = (flags, format) else {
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
        // the interleaved vertices only: a mesh's streams after them hold no position
        let vertex = &bytes[..room.interleaved_bytes as usize];
        let index_at = words(room.vertex_bytes) * 4;
        let index = &bytes[index_at..index_at + room.index_bytes as usize];
        let _ = self.picking.keep(mesh, room.layout, vertex, format, index);
    }

    /// `mesh_free` (task D24): mesh `mesh`'s room (bytes allocated and not committed) and its picking copy given
    /// back, for a mesh row the host frees. Whether the page held either for that handle.
    pub fn mesh_free(&mut self, mesh: u32) -> bool {
        let row = (mesh & INDEX_MASK) as usize;
        let mut held = false;
        if let Some(room) = self.rooms.get_mut(row) {
            if room.mesh == mesh && mesh != 0 {
                *room = Room::default();
                held = true;
            }
        }
        held |= self.picking.get(mesh).is_some();
        self.picking.forget(mesh);
        held
    }

    /// `query_ray`: the hits of `ray` among visible drawables on a layer of `mask`, nearest first, into `out`.
    pub fn query_ray(&mut self, ray: &QueryRay, mask: u32, out: &mut [RayHit]) -> u32 {
        let scene = scene_of(&mut self.core.scene, &self.recompute);
        query::ray(&scene, &self.picking, ray, mask, out)
    }

    /// `query_bounds`: a live drawable's world box (min x, y, z, max x, y, z), or `None`.
    pub fn query_bounds(&mut self, drawable: u32) -> Option<[f32; 6]> {
        query::bounds(&scene_of(&mut self.core.scene, &self.recompute), drawable)
    }

    /// `query_rect`: the visible drawables on a layer of `mask` inside `rect`, into `out`.
    pub fn query_rect(&mut self, rect: &QueryRect, mask: u32, out: &mut [u32]) -> u32 {
        query::rect(
            &scene_of(&mut self.core.scene, &self.recompute),
            rect,
            mask,
            out,
        )
    }

    /// `query_probe_ray_down`: one downward ray a cell of `grid`, answered in `out` (`render_plan::query`'s layout).
    pub fn query_probe_ray_down(&mut self, grid: &DownGrid, out: &mut [u64]) -> u32 {
        let scene = scene_of(&mut self.core.scene, &self.recompute);
        query::probe_ray_down(&scene, &self.picking, grid, out)
    }
}

/// The scene's rows the queries read, as they are now, with every mesh row read as written (`recompute`).
fn scene_of<'a>(scene: &mut SceneState, recompute: &'a [u8]) -> Scene<'a> {
    let (d, m, s, v) = (
        Drawable::DESC.id,
        Mesh::DESC.id,
        Submesh::DESC.id,
        View::DESC.id,
    );
    let mesh_rows = scene::capacity(scene, m) as usize;
    // SAFETY (each `rows`): the slices only read, during the one call that made them, the scene's columns, which
    // live in blocks of their own (not in `SceneState`) and which nothing writes meanwhile (see `column`).
    unsafe {
        Scene {
            dirty: rows(scene, d, Drawable::dirty.index()),
            gen: rows(scene, d, Drawable::gen.index()),
            flags: rows(scene, d, Drawable::flags.index()),
            layer_mask: rows(scene, d, Drawable::layer_mask.index()),
            world: rows(scene, d, Drawable::world.index()),
            world_bounds: rows(scene, d, Drawable::world_bounds.index()),
            mesh: rows(scene, d, Drawable::mesh.index()),
            mesh_dirty: &recompute[..mesh_rows.min(recompute.len())],
            mesh_gen: rows(scene, m, Mesh::gen.index()),
            local_bounds: rows(scene, m, Mesh::local_bounds.index()),
            submesh_first: rows(scene, m, Mesh::submesh_first.index()),
            submesh_count: rows(scene, m, Mesh::submesh_count.index()),
            index_start: rows(scene, s, Submesh::index_start.index()),
            index_count: rows(scene, s, Submesh::index_count.index()),
            view_projection: rows(scene, v, View::view_projection.index()),
        }
    }
}

/// [`column`] with a lifetime of the caller's choosing: the slice names the column's block, not the scene.
///
/// # Safety
/// The slice is read only while nothing reserves the scene (no call into the module grows a table) and nothing writes
/// the column.
unsafe fn rows<'a, T>(scene: &mut SceneState, table: u32, c: usize) -> &'a [T] {
    let rows = column::<T>(scene, table, c);
    core::slice::from_raw_parts(rows.as_ptr(), rows.len())
}
