//! `interleaved_bytes` (CM3 task F-A; ruling R108): the interleaved block at the start of a mesh's vertex bytes, from
//! `mesh_alloc`'s `layout` word, which the core's glue and the page's module both give `GeometryStore::keep`.

use render_abi::tables::{mesh_index_format, mesh_streams, mesh_vertex_layout};
use render_abi::Status;
use render_plan::query::store::{interleaved_bytes, GeometryStore};

fn word(layout: u16, streams: u16) -> u32 {
    u32::from(layout) | (u32::from(streams) << 16)
}

#[test]
fn the_interleaved_block_of_every_layout_and_vertex_buffer_stream() {
    let (t, u, c) = (mesh_streams::TANGENT, mesh_streams::UV2, mesh_streams::COLOR);
    let layouts = [
        (mesh_vertex_layout::POSITION, 12),
        (mesh_vertex_layout::POSITION_UV, 20),
        (mesh_vertex_layout::POSITION_NORMAL, 24),
        (mesh_vertex_layout::POSITION_NORMAL_UV, 32),
    ];
    let masks = [(0, 0), (t, 16), (u, 8), (c, 16), (t | u, 24), (t | c, 32), (u | c, 24), (t | u | c, 40)];
    for (layout, stride) in layouts {
        for (mask, extra) in masks {
            for vertices in [1u32, 7, 8] {
                let bytes = vertices * (stride + extra);
                assert_eq!(
                    interleaved_bytes(word(layout, mask), bytes),
                    Some(vertices * stride),
                    "layout {layout} streams {mask:#x} vertices {vertices}"
                );
            }
        }
    }
}

#[test]
fn a_word_no_mesh_has_or_bytes_that_are_not_whole_vertices_have_none() {
    let pnu = mesh_vertex_layout::POSITION_NORMAL_UV;
    // 7 × 48 bytes are whole vertices of POSITION_NORMAL_UV with COLOR, not of the layout alone
    assert_eq!(interleaved_bytes(word(pnu, mesh_streams::COLOR), 7 * 48), Some(7 * 32));
    assert_eq!(interleaved_bytes(word(pnu, mesh_streams::COLOR), 7 * 48 + 32), None);
    assert_eq!(interleaved_bytes(word(pnu, 0), 7 * 48), None);
    // storage reads are never a mesh's vertex bytes (the core's geometry refuses them)
    for bit in [mesh_streams::JOINTS, mesh_streams::JOINTS_8, mesh_streams::MORPHS] {
        assert_eq!(interleaved_bytes(word(pnu, bit), 48 * 8), None, "{bit:#x}");
    }
    assert_eq!(interleaved_bytes(word(0xFFFF, 0), 64), None, "no layout");
}

#[test]
fn the_store_keeps_an_odd_count_of_a_streamed_mesh_from_its_interleaved_block_and_forget_gives_it_back() {
    let pnu = mesh_vertex_layout::POSITION_NORMAL_UV;
    let vertices = 7usize;
    let mut bytes = Vec::new();
    for v in 0..vertices {
        let mut f = [0f32; 8];
        f[0] = v as f32;
        bytes.extend(f.iter().flat_map(|x| x.to_le_bytes()));
    }
    for _ in 0..vertices * 4 {
        bytes.extend(9f32.to_le_bytes());
    }
    let index: Vec<u8> = [0u32, 1, 6].iter().flat_map(|i| i.to_le_bytes()).collect();
    let mut store = GeometryStore::new();
    let mesh = 3 | (2 << 22);
    // the whole vertex bytes: 336 bytes are not whole 32-byte vertices
    assert_eq!(
        store.keep(mesh, pnu, &bytes, mesh_index_format::U32, &index),
        Status::BadArgument
    );
    let n = interleaved_bytes(word(pnu, mesh_streams::COLOR), bytes.len() as u32).unwrap() as usize;
    assert_eq!(
        store.keep(mesh, pnu, &bytes[..n], mesh_index_format::U32, &index),
        Status::Ok
    );
    let g = store.get(mesh).unwrap();
    assert_eq!(g.positions.len(), vertices * 3);
    assert!(g.positions.chunks(3).enumerate().all(|(v, p)| p == [v as f32, 0.0, 0.0]));
    assert_eq!(store.bytes(), (vertices * 3 + 3) * 4);
    store.forget(mesh);
    assert!(store.get(mesh).is_none());
    assert_eq!(store.bytes(), 0);
}
