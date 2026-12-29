//! A mesh of several streams on the page-side module (CM3 task W12a; layout revision 11, ruling R108): `mesh_alloc`'s
//! `layout` carries the `mesh_streams` bits above its low 16 (and in the top 8 the count of morph targets), and the
//! vertex bytes are the interleaved vertices then each stream's entries. The page takes such a mesh as the core's
//! geometry does (so the worker's core is handed its bytes, `CoreMemory.tap`), refuses what the core refuses, and picks
//! it on its interleaved positions, exactly as the same mesh of one stream. Through the calls a host makes: the columns
//! at `column_ptr`, then `mesh_alloc`, `mesh_commit` and `query_ray`.

use render_abi::tables::{
    drawable_flags, mesh_flags, mesh_index_format, mesh_streams, mesh_vertex_layout,
};
use render_abi::{Capacities, Drawable, FrameSettings, Mesh, Status};
use render_page::Page;
use render_plan::query::{QueryRay, RayHit, RAY_HIT_BOX};

/// Column `column` of table `table` as the host sees it: `capacity` rows at `column_ptr`.
fn column<'a, T>(page: &mut Page, table: u32, column: usize) -> &'a mut [T] {
    let at = page.column_ptr(table, column as u32);
    assert!(!at.is_null(), "table {table} column {column}");
    // SAFETY: the column holds `capacity` rows of its type, and nothing else touches it until the next call.
    unsafe { std::slice::from_raw_parts_mut(at.cast::<T>(), page.capacity(table) as usize) }
}

/// A unit quad in the plane y = 0 (x and z from -1 to 1), as two triangles: four positions and six u32 indices.
const QUAD: [[f32; 3]; 4] = [
    [-1.0, 0.0, -1.0],
    [1.0, 0.0, -1.0],
    [1.0, 0.0, 1.0],
    [-1.0, 0.0, 1.0],
];
const INDICES: [u32; 6] = [0, 1, 2, 0, 2, 3];

/// A page with one drawable (row 1) of mesh row 1, at the origin, kept for picking.
fn page() -> Page {
    let mut page = Page::new();
    let capacities = Capacities {
        drawables: 2,
        meshes: 2,
        submeshes: 1,
        views: 1,
        ..Capacities::default()
    };
    assert_eq!(
        page.frame_begin(&capacities, &FrameSettings::default()),
        Status::Ok
    );
    let (d, m) = (Drawable::DESC.id, Mesh::DESC.id);
    column::<[f32; 6]>(&mut page, m, Mesh::local_bounds.index())[1] =
        [-1.0, -0.01, -1.0, 1.0, 0.01, 1.0];
    column::<u16>(&mut page, m, Mesh::flags.index())[1] = mesh_flags::HAS_CPU_COPY;
    column::<u8>(&mut page, m, Mesh::index_format.index())[1] = mesh_index_format::U32;
    column::<u8>(&mut page, d, Drawable::dirty.index())[1] = 1;
    column::<u16>(&mut page, d, Drawable::flags.index())[1] =
        drawable_flags::LIVE | drawable_flags::VISIBLE;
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

/// The morph targets of a mesh here that has any.
const MORPHS: u32 = 2;

/// The quad's vertex bytes: its positions, then for each stream of `mask` in bit order an entry a vertex of the
/// stream's size filled with `9.0` (no position is 9, so a picker that read a stream as a position would miss).
fn vertex_bytes(mask: u16) -> Vec<u8> {
    let mut out: Vec<u8> = QUAD.iter().flatten().flat_map(|x| x.to_le_bytes()).collect();
    let wide = mask & mesh_streams::JOINTS_8 != 0;
    for bit in [
        mesh_streams::TANGENT,
        mesh_streams::UV2,
        mesh_streams::COLOR,
        mesh_streams::JOINTS,
        mesh_streams::MORPHS,
    ] {
        if mask & bit == 0 {
            continue;
        }
        let entries = if bit == mesh_streams::MORPHS { MORPHS } else { 1 };
        let floats = render_abi::tables::mesh_stream_bytes(bit, wide) / 4 * entries;
        for _ in 0..QUAD.len() as u32 * floats {
            out.extend_from_slice(&9.0f32.to_le_bytes());
        }
    }
    out
}

/// Commits the quad with the streams `mask`; false when `mesh_alloc` refused it.
fn commit(page: &mut Page, mask: u16) -> bool {
    let vertex = vertex_bytes(mask);
    let index: Vec<u8> = INDICES.iter().flat_map(|i| i.to_le_bytes()).collect();
    let targets = if mask & mesh_streams::MORPHS != 0 { MORPHS } else { 0 };
    let layout = u32::from(mesh_vertex_layout::POSITION) | (u32::from(mask) << 16) | (targets << 24);
    let Some(room) = page.mesh_alloc(1, vertex.len() as u32, index.len() as u32, layout) else {
        return false;
    };
    room[..vertex.len()].copy_from_slice(&vertex);
    let at = vertex.len().div_ceil(4) * 4;
    room[at..at + index.len()].copy_from_slice(&index);
    page.mesh_commit(1);
    true
}

/// A ray straight down from above `(x, z)`: the drawable's hit, its distance and flags; `None` when it misses.
fn hit(page: &mut Page, x: f32, z: f32) -> Option<(f32, u32)> {
    let ray = QueryRay {
        origin: [x, 10.0, z],
        length: f32::INFINITY,
        direction: [0.0, -1.0, 0.0],
        pad: 0,
    };
    let mut out = [RayHit::default(); 8];
    let n = page.query_ray(&ray, 1, &mut out) as usize;
    out[..n]
        .iter()
        .find(|h| h.drawable == 1)
        .map(|h| (h.distance, h.flags))
}

#[test]
fn a_mesh_of_several_streams_is_taken_and_picked_on_its_positions_as_the_same_mesh_of_one() {
    let masks = [
        0,
        mesh_streams::TANGENT,
        mesh_streams::UV2,
        mesh_streams::COLOR,
        mesh_streams::TANGENT | mesh_streams::UV2,
        mesh_streams::TANGENT | mesh_streams::UV2 | mesh_streams::COLOR,
        // a skinned mesh's and a morphed one's (task D14: what the skin kernel of the worker's core reads)
        mesh_streams::JOINTS,
        mesh_streams::JOINTS | mesh_streams::JOINTS_8,
        mesh_streams::TANGENT | mesh_streams::JOINTS | mesh_streams::MORPHS,
    ];
    let probes = [(0.25, 0.5), (-0.9, -0.9), (0.99, 0.0), (1.5, 0.0)];
    let mut plain = None;
    for mask in masks {
        let mut page = page();
        assert!(commit(&mut page, mask), "streams {mask:#x} refused");
        let answers: Vec<_> = probes.iter().map(|&(x, z)| hit(&mut page, x, z)).collect();
        // on the quad: the triangles answer (not the box), 10 m down; past its edge: no hit
        for (k, answer) in answers.iter().enumerate().take(3) {
            let (distance, flags) = answer.unwrap_or_else(|| panic!("streams {mask:#x} probe {k}"));
            assert!((distance - 10.0).abs() < 1e-4, "streams {mask:#x} probe {k}: {distance}");
            assert_ne!(flags, RAY_HIT_BOX, "streams {mask:#x} probe {k}");
        }
        assert_eq!(answers[3], None, "streams {mask:#x}: past the edge");
        match &plain {
            None => plain = Some(answers),
            Some(plain) => assert_eq!(&answers, plain, "streams {mask:#x}"),
        }
    }
}

#[test]
fn what_the_core_refuses_the_page_refuses() {
    let mut page = page();
    let index = INDICES.len() as u32 * 4;
    let position = u32::from(mesh_vertex_layout::POSITION);
    // eight influences without joints, and morphs without a count of targets (the core's `passes/geometry.rs`)
    for bit in [mesh_streams::JOINTS_8, mesh_streams::MORPHS] {
        let bytes = 12 * 36 * 60; // (whole vertices either way)
        assert!(
            page.mesh_alloc(1, bytes, index, position | (u32::from(bit) << 16)).is_none(),
            "stream {bit:#x}"
        );
    }
    // bytes that are not whole vertices of the layout and its streams: 4 positions and 3 tangents
    let short = vertex_bytes(0).len() as u32 + 3 * 16;
    let tangents = position | (u32::from(mesh_streams::TANGENT) << 16);
    assert!(page.mesh_alloc(1, short, index, tangents).is_none());
    // whole vertices of the interleaved layout alone are not whole vertices with the stream: 3 vertices of 12 bytes
    // with a 16-byte tangent each is 84, and 84 is 7 positions
    assert!(page.mesh_alloc(1, 84, index, tangents).is_some());
    assert!(page.mesh_alloc(1, 72, index, tangents).is_none());
}
