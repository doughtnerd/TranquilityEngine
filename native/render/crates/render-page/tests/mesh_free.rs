//! `mesh_free` on the page-side module (task D24): a mesh row the host frees gives back its room (bytes allocated
//! and not committed) and its picking copy, so a ray answers the drawable's box until bytes come again. Through the
//! calls a host makes: the columns at `column_ptr`, `mesh_alloc`, `mesh_commit`, `mesh_free` and `query_ray`.

use render_abi::tables::{drawable_flags, mesh_flags, mesh_index_format, mesh_vertex_layout};
use render_abi::{Capacities, Drawable, FrameSettings, Mesh, Status};
use render_page::Page;
use render_plan::query::{QueryRay, RayHit, RAY_HIT_BOX};

fn column<'a, T>(page: &mut Page, table: u32, column: usize) -> &'a mut [T] {
    let at = page.column_ptr(table, column as u32);
    assert!(!at.is_null(), "table {table} column {column}");
    // SAFETY: the column holds `capacity` rows of its type, and nothing else touches it until the next call.
    unsafe { std::slice::from_raw_parts_mut(at.cast::<T>(), page.capacity(table) as usize) }
}

/// A page with one drawable (row 1) of mesh row 1 (a unit quad in y = 0, kept for picking), at the origin.
fn page() -> Page {
    let mut page = Page::new();
    let capacities = Capacities {
        drawables: 2,
        meshes: 2,
        submeshes: 1,
        views: 1,
        ..Capacities::default()
    };
    assert_eq!(page.frame_begin(&capacities, &FrameSettings::default()), Status::Ok);
    let (d, m) = (Drawable::DESC.id, Mesh::DESC.id);
    column::<[f32; 6]>(&mut page, m, Mesh::local_bounds.index())[1] = [-1.0, -0.01, -1.0, 1.0, 0.01, 1.0];
    column::<u16>(&mut page, m, Mesh::flags.index())[1] = mesh_flags::HAS_CPU_COPY;
    column::<u8>(&mut page, m, Mesh::index_format.index())[1] = mesh_index_format::U32;
    column::<u8>(&mut page, d, Drawable::dirty.index())[1] = 1;
    column::<u16>(&mut page, d, Drawable::flags.index())[1] = drawable_flags::LIVE | drawable_flags::VISIBLE;
    column::<u32>(&mut page, d, Drawable::layer_mask.index())[1] = 1;
    let mut world = [0.0f32; 16];
    world[0] = 1.0;
    world[5] = 1.0;
    world[10] = 1.0;
    world[15] = 1.0;
    column::<[f32; 16]>(&mut page, d, Drawable::world.index())[1] = world;
    column::<u32>(&mut page, d, Drawable::mesh.index())[1] = 1;
    page
}

/// Allocates the quad's room and writes its bytes; commits them when `commit`.
fn quad(page: &mut Page, commit: bool) {
    let vertex: Vec<u8> = [[-1.0f32, 0.0, -1.0], [1.0, 0.0, -1.0], [1.0, 0.0, 1.0], [-1.0, 0.0, 1.0]]
        .iter()
        .flatten()
        .flat_map(|x| x.to_le_bytes())
        .collect();
    let index: Vec<u8> = [0u32, 1, 2, 0, 2, 3].iter().flat_map(|i| i.to_le_bytes()).collect();
    let layout = u32::from(mesh_vertex_layout::POSITION);
    let room = page.mesh_alloc(1, vertex.len() as u32, index.len() as u32, layout).expect("room");
    room[..vertex.len()].copy_from_slice(&vertex);
    room[vertex.len()..vertex.len() + index.len()].copy_from_slice(&index);
    if commit {
        page.mesh_commit(1);
    }
}

/// The flags of the drawable's hit by a ray straight down onto the quad's middle.
fn hit_flags(page: &mut Page) -> u32 {
    let ray = QueryRay {
        origin: [0.25, 10.0, 0.5],
        length: f32::INFINITY,
        direction: [0.0, -1.0, 0.0],
        pad: 0,
    };
    let mut out = [RayHit::default(); 8];
    let n = page.query_ray(&ray, 1, &mut out) as usize;
    out[..n].iter().find(|h| h.drawable == 1).expect("a hit").flags
}

#[test]
fn a_freed_mesh_gives_back_its_picking_copy_and_its_room() {
    let mut page = page();
    quad(&mut page, true);
    assert_ne!(hit_flags(&mut page), RAY_HIT_BOX, "the copy's triangles answer");
    assert!(page.mesh_free(1));
    assert_eq!(hit_flags(&mut page), RAY_HIT_BOX, "no copy: the box answers");
    assert!(!page.mesh_free(1), "nothing left for the handle");

    quad(&mut page, false);
    assert!(page.mesh_free(1), "a room not committed");
    page.mesh_commit(1); // the room went: nothing to keep
    assert_eq!(hit_flags(&mut page), RAY_HIT_BOX);
}
