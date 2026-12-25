//! The live queries' glue (`api-and-models.md` section 5.1, R10; task B10): `query_ray`, `query_bounds`,
//! `query_rect` and `query_probe_ray_down`, which `lib.rs` declares and delegates here, and the CPU geometry store
//! they read (section 5.4, `keptForPicking`).
//!
//! **The scene.** Each export makes a `render_plan::query::Scene` of the core's own columns as they are now (the
//! drawable, mesh, submesh and view tables, through `scene::column_ptr` and `scene::capacity`), so a query sees every
//! write the host made before it, and hands it to `render_plan::query`. The records the exports read and write are
//! `render_plan::query`'s (`QueryRay`, `RayHit`, `QueryRect`, `DownGrid`), in the host's argument block.
//!
//! **The store.** A mesh whose row has `mesh_flags::HAS_CPU_COPY` keeps a copy of its positions and indices when its
//! bytes are committed: [`mesh_allocated`] remembers where `mesh_alloc` put a mesh's room, and [`mesh_committing`],
//! called by `mesh_commit` before the passes take the bytes (and with no device too), copies them into the store. A
//! mesh committed without the flag drops what the store held for it. **Both are called from `lib.rs`** (the
//! coordinator's file; the lines are in task B10's report), as is [`disposed`] from `core_dispose`.
//!
//! The store lives beside the instance, not in it, because `Instance` is `lib.rs`'s: it belongs in
//! `Instance` (`pub(crate) picking: GeometryStore`), and moves there with the hooks. Until then [`disposed`] clears
//! it, so a core made again never reads a copy kept for the one before.

// The hooks and the store they feed are dead code until `lib.rs` calls them (task B10's report).
#![allow(dead_code)]

use std::cell::RefCell;

use render_abi::tables::mesh_flags;
use render_abi::{Drawable, Mesh, Submesh, View};
use render_core::scene::{self, SceneState};
use render_plan::query::store::GeometryStore;
use render_plan::query::{self, DownGrid, QueryRay, QueryRect, RayHit, Scene, DOWN_BYTES_PER_RAY};

use crate::{with, Instance};

/// Where `mesh_alloc` put a mesh's room: its handle, the address, the vertex and index bytes, the vertex layout.
#[derive(Clone, Copy, Debug, Default)]
struct Room {
    mesh: u32,
    at: usize,
    vertex_bytes: u32,
    index_bytes: u32,
    layout: u16,
}

#[derive(Default)]
struct Picking {
    store: GeometryStore,
    /// The room of each mesh row allocated and not yet committed, by row.
    rooms: Vec<Room>,
}

thread_local! {
    static PICKING: RefCell<Picking> = RefCell::new(Picking::default());
}

/// `bytes` up to the next multiple of 4.
const fn padded(bytes: u32) -> usize {
    (bytes as usize).div_ceil(4) * 4
}

/// Called by `mesh_alloc` with what it returned (`at`, null when refused): remembers mesh `mesh`'s room until its
/// commit.
pub(crate) fn mesh_allocated(
    mesh: u32,
    at: *mut u8,
    vertex_bytes: u32,
    index_bytes: u32,
    layout: u32,
) {
    let row = (mesh & query::store::INDEX_MASK) as usize;
    PICKING.with(|p| {
        let rooms = &mut p.borrow_mut().rooms;
        if row >= rooms.len() {
            if at.is_null() || rooms.try_reserve(row + 1 - rooms.len()).is_err() {
                return;
            }
            rooms.resize(row + 1, Room::default());
        }
        rooms[row] = if at.is_null() {
            Room::default()
        } else {
            Room {
                mesh,
                at: at as usize,
                vertex_bytes,
                index_bytes,
                layout: layout as u16,
            }
        };
    });
}

/// Called by `mesh_commit` before the passes take mesh `mesh`'s bytes: keeps a copy when the mesh row has
/// `HAS_CPU_COPY`, drops the copy when it has not. Nothing for a mesh with no room allocated under that handle.
pub(crate) fn mesh_committing(instance: &mut Instance, mesh: u32) {
    let row = (mesh & query::store::INDEX_MASK) as usize;
    let s = &mut instance.core.scene;
    let (flags, format) = (
        column::<u16>(s, Mesh::DESC.id, Mesh::flags.index()),
        column::<u8>(s, Mesh::DESC.id, Mesh::index_format.index()),
    );
    let (Some(&flags), Some(&format)) = (flags.get(row), format.get(row)) else {
        return;
    };
    PICKING.with(|p| {
        let p = &mut *p.borrow_mut();
        let Some(room) = p.rooms.get_mut(row) else {
            return;
        };
        let taken = core::mem::take(room);
        if taken.mesh != mesh || taken.at == 0 {
            return;
        }
        if flags & mesh_flags::HAS_CPU_COPY == 0 {
            p.store.forget(mesh);
            return;
        }
        // SAFETY: `mesh_alloc` returned this room for this handle and nothing has given it back (the passes do so
        // at the commit this runs before): `vertex_bytes`, then `index_bytes` from the next 4-byte boundary.
        let (vertex, index) = unsafe {
            let at = taken.at as *const u8;
            (
                core::slice::from_raw_parts(at, taken.vertex_bytes as usize),
                core::slice::from_raw_parts(
                    at.add(padded(taken.vertex_bytes)),
                    taken.index_bytes as usize,
                ),
            )
        };
        let _ = p.store.keep(mesh, taken.layout, vertex, format, index);
    });
}

/// Called by `core_dispose`: drops every kept copy and every remembered room.
pub(crate) fn disposed() {
    PICKING.with(|p| *p.borrow_mut() = Picking::default());
}

/// Column `column` of table `table` as a slice of its rows (empty before the table has any).
fn column<'a, T>(state: &mut SceneState, table: u32, column: usize) -> &'a [T] {
    let rows = scene::capacity(state, table) as usize;
    let at = scene::column_ptr(state, table, column as u32);
    if at.is_null() || rows == 0 {
        return &[];
    }
    // SAFETY: the column holds `capacity` rows of its row type at `column_ptr`, which nothing moves while a query
    // runs (class A0, one thread), and the host does not write inside a call into the core.
    unsafe { core::slice::from_raw_parts(at.cast::<T>(), rows) }
}

/// The scene's rows a query reads, as they are now.
fn scene_of(state: &mut SceneState) -> Scene<'static> {
    let (d, m, s, v) = (
        Drawable::DESC.id,
        Mesh::DESC.id,
        Submesh::DESC.id,
        View::DESC.id,
    );
    let i = |index: usize| index;
    Scene {
        dirty: column(state, d, i(Drawable::dirty.index())),
        gen: column(state, d, i(Drawable::gen.index())),
        flags: column(state, d, i(Drawable::flags.index())),
        layer_mask: column(state, d, i(Drawable::layer_mask.index())),
        world: column(state, d, i(Drawable::world.index())),
        world_bounds: column(state, d, i(Drawable::world_bounds.index())),
        mesh: column(state, d, i(Drawable::mesh.index())),
        mesh_dirty: column(state, m, i(Mesh::dirty.index())),
        mesh_gen: column(state, m, i(Mesh::gen.index())),
        local_bounds: column(state, m, i(Mesh::local_bounds.index())),
        submesh_first: column(state, m, i(Mesh::submesh_first.index())),
        submesh_count: column(state, m, i(Mesh::submesh_count.index())),
        index_start: column(state, s, i(Submesh::index_start.index())),
        index_count: column(state, s, i(Submesh::index_count.index())),
        view_projection: column(state, v, i(View::view_projection.index())),
    }
}

/// The record at `ptr`, or `None` for the null address.
fn record<T: Copy>(ptr: u32) -> Option<T> {
    // SAFETY: the boundary's contract (`lib.rs`'s `bytes`): the host wrote the record at an address of this module's
    // memory for this call. Read unaligned: the contract does not promise the record's alignment.
    (ptr != 0).then(|| unsafe { core::ptr::read_unaligned(ptr as usize as *const T) })
}

/// `cap` records of `T` at `ptr` to write, or an empty list for the null address or one off `T`'s alignment.
fn records<'a, T>(ptr: u32, cap: u32) -> &'a mut [T] {
    let at = ptr as usize as *mut T;
    if ptr == 0 || cap == 0 || !at.is_aligned() {
        return &mut [];
    }
    // SAFETY: the boundary's contract: `cap` records of room at `ptr`, which nothing else touches during the call.
    unsafe { core::slice::from_raw_parts_mut(at, cap as usize) }
}

/// `query_ray` (class A0): the hits of the `QueryRay` at `ray_ptr` among visible, pickable drawables whose layers meet
/// `mask`, nearest first, into the `cap` `RayHit` records at `out_ptr`. Returns how many it wrote.
pub(crate) fn ray(ray_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    let Some(r) = record::<QueryRay>(ray_ptr) else {
        return 0;
    };
    let out = records::<RayHit>(out_ptr, cap);
    with(0, |i| {
        let scene = scene_of(&mut i.core.scene);
        PICKING.with(|p| query::ray(&scene, &p.borrow().store, &r, mask, out))
    })
}

/// `query_bounds` (class A0): writes `drawable`'s world box (min x, y, z, max x, y, z: six `f32`) at `out_ptr`,
/// recomputed now if the row was written since the last `plan`. Returns 1 when it did, 0 for a handle that is not
/// live.
pub(crate) fn bounds(drawable: u32, out_ptr: u32) -> u32 {
    let out = records::<f32>(out_ptr, 6);
    if out.len() < 6 {
        return 0;
    }
    with(0, |i| {
        match query::bounds(&scene_of(&mut i.core.scene), drawable) {
            Some(b) => {
                out.copy_from_slice(&b);
                1
            }
            None => 0,
        }
    })
}

/// `query_rect` (class A0): the visible, pickable drawables whose layers meet `mask` inside the `QueryRect` at
/// `rect_ptr` (box select), into the `cap` handles (`u32`) at `out_ptr`. Returns how many it wrote.
pub(crate) fn rect(rect_ptr: u32, mask: u32, out_ptr: u32, cap: u32) -> u32 {
    let Some(r) = record::<QueryRect>(rect_ptr) else {
        return 0;
    };
    let out = records::<u32>(out_ptr, cap);
    with(0, |i| {
        query::rect(&scene_of(&mut i.core.scene), &r, mask, out)
    })
}

/// `query_probe_ray_down` (class A0): one downward ray for each cell of the `DownGrid` at `grid_ptr` (its `mask`
/// picks the drawables), worked and answered in the `DOWN_BYTES_PER_RAY` bytes a ray at `out_ptr` (on an 8-byte
/// boundary): the heights as `f32` from `out_ptr`, the `inside` bytes from `out_ptr + 16n`. Returns how many hit.
pub(crate) fn probe_ray_down(grid_ptr: u32, out_ptr: u32) -> u32 {
    let Some(g) = record::<DownGrid>(grid_ptr) else {
        return 0;
    };
    let words = (query::down_rays(&g) as usize * DOWN_BYTES_PER_RAY as usize).div_ceil(8);
    let out = records::<u64>(out_ptr, words as u32);
    with(0, |i| {
        let scene = scene_of(&mut i.core.scene);
        PICKING.with(|p| query::probe_ray_down(&scene, &p.borrow().store, &g, out))
    })
}
