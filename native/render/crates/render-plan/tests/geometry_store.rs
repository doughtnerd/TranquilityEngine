//! Tests of the CPU geometry store through its public interface.

use render_abi::tables::{mesh_index_format, mesh_vertex_layout};
use render_abi::Status;
use render_plan::query::store::{GeometryStore, INDEX_BITS, INDEX_MASK};

const LAYOUTS: [(u16, usize); 4] = [
    (mesh_vertex_layout::POSITION, 12),
    (mesh_vertex_layout::POSITION_UV, 20),
    (mesh_vertex_layout::POSITION_NORMAL, 24),
    (mesh_vertex_layout::POSITION_NORMAL_UV, 32),
];

/// A handle for `row` at generation `generation`.
fn handle(row: u32, generation: u32) -> u32 {
    (generation << INDEX_BITS) | row
}

/// The position floats of vertex `v`, distinct per vertex and per component.
fn position(v: usize) -> [f32; 3] {
    let b = v as f32 * 10.0;
    [b + 1.0, b + 2.25, b + 3.5]
}

/// Vertex bytes of `count` vertices in `layout`; every non-position float differs from every position float.
fn vertex_bytes(layout: u16, count: usize) -> Vec<u8> {
    let stride = mesh_vertex_layout::stride(layout).unwrap() as usize;
    let mut out = Vec::new();
    for v in 0..count {
        let mut floats: Vec<f32> = position(v).to_vec();
        let extra = (stride / 4) - 3;
        for k in 0..extra {
            floats.push(-1000.0 - (v * 100 + k) as f32 - 0.5);
        }
        for f in floats {
            out.extend_from_slice(&f.to_le_bytes());
        }
    }
    assert_eq!(out.len(), count * stride);
    out
}

fn expected_positions(count: usize) -> Vec<f32> {
    (0..count).flat_map(position).collect()
}

fn index16(values: &[u32]) -> Vec<u8> {
    values
        .iter()
        .flat_map(|&i| (i as u16).to_le_bytes())
        .collect()
}

fn index32(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|&i| i.to_le_bytes()).collect()
}

const U16: u8 = mesh_index_format::U16;
const U32: u8 = mesh_index_format::U32;

/// A simple valid mesh (3 vertices, one triangle) kept for `mesh`.
fn keep_triangle(store: &mut GeometryStore, mesh: u32) -> Status {
    store.keep(
        mesh,
        mesh_vertex_layout::POSITION,
        &vertex_bytes(mesh_vertex_layout::POSITION, 3),
        U16,
        &index16(&[0, 1, 2]),
    )
}

// Every layout keeps exactly the first three floats of each vertex, in order.
#[test]
fn keeps_positions_of_every_layout() {
    for (layout, _) in LAYOUTS {
        let mut store = GeometryStore::new();
        let h = handle(3, 1);
        let status = store.keep(
            h,
            layout,
            &vertex_bytes(layout, 5),
            U32,
            &index32(&[0, 1, 2, 2, 3, 4]),
        );
        assert_eq!(status, Status::Ok, "layout {layout}");
        let g = store.get(h).expect("kept");
        assert_eq!(
            g.positions,
            expected_positions(5).as_slice(),
            "layout {layout}"
        );
    }
}

// 16-bit indices are widened with the same values; 32-bit indices are kept as they are.
#[test]
fn widens_16_bit_and_keeps_32_bit_indices() {
    let mut store = GeometryStore::new();
    let layout = mesh_vertex_layout::POSITION;
    let wanted = [0u32, 1, 2, 3, 2, 1, 4, 0, 3];
    let a = handle(1, 1);
    let b = handle(2, 1);
    assert_eq!(
        store.keep(a, layout, &vertex_bytes(layout, 5), U16, &index16(&wanted)),
        Status::Ok
    );
    assert_eq!(
        store.keep(b, layout, &vertex_bytes(layout, 5), U32, &index32(&wanted)),
        Status::Ok
    );
    assert_eq!(store.get(a).unwrap().indices, &wanted);
    assert_eq!(store.get(b).unwrap().indices, &wanted);
}

// `get` answers only for the exact handle; `at_row` gives the kept handle; an empty row answers nothing.
#[test]
fn get_needs_the_exact_handle() {
    let mut store = GeometryStore::new();
    let h = handle(5, 2);
    assert_eq!(keep_triangle(&mut store, h), Status::Ok);
    assert!(store.get(h).is_some());
    assert!(store.get(handle(5, 3)).is_none());
    assert!(store.get(handle(5, 0)).is_none());
    assert!(store.get(handle(5, 1)).is_none());

    let (kept, g) = store.at_row(5).expect("row kept");
    assert_eq!(kept, h);
    assert_eq!(g.indices, &[0, 1, 2]);
    assert_eq!(g.positions, expected_positions(3).as_slice());
    // at_row takes the low bits of what it is given
    assert_eq!(store.at_row(handle(5, 9)).map(|(k, _)| k), Some(h));

    // empty rows: below, beyond the table, and the null row
    assert!(store.get(handle(4, 2)).is_none());
    assert!(store.at_row(4).is_none());
    assert!(store.get(handle(100, 2)).is_none());
    assert!(store.at_row(100).is_none());
    assert!(store.get(0).is_none());
    assert!(store.at_row(0).is_none());
}

// Keeping again for the same row replaces the copy; the old handle then gets nothing.
#[test]
fn keeping_again_replaces_the_copy() {
    let mut store = GeometryStore::new();
    let old = handle(7, 1);
    let new = handle(7, 2);
    assert_eq!(keep_triangle(&mut store, old), Status::Ok);
    let layout = mesh_vertex_layout::POSITION_NORMAL;
    assert_eq!(
        store.keep(
            new,
            layout,
            &vertex_bytes(layout, 4),
            U32,
            &index32(&[3, 2, 1])
        ),
        Status::Ok
    );
    assert!(store.get(old).is_none());
    let g = store.get(new).unwrap();
    assert_eq!(g.positions, expected_positions(4).as_slice());
    assert_eq!(g.indices, &[3, 2, 1]);
    assert_eq!(store.at_row(7).unwrap().0, new);
}

// Refusals return BadArgument and leave the row empty, even when it held a copy.
#[test]
fn refusals_are_bad_argument_and_empty_the_row() {
    let pos = mesh_vertex_layout::POSITION;
    let v3 = vertex_bytes(pos, 3);
    let tri16 = index16(&[0, 1, 2]);

    // the null handle (row 0) keeps nothing
    let mut store = GeometryStore::new();
    assert_eq!(store.keep(0, pos, &v3, U16, &tri16), Status::BadArgument);
    assert!(store.at_row(0).is_none());
    // a handle with row 0 but a generation is still row 0
    assert_eq!(
        store.keep(handle(0, 3), pos, &v3, U16, &tri16),
        Status::BadArgument
    );
    assert!(store.at_row(0).is_none());
    assert_eq!(store.bytes(), 0);

    type Case = (&'static str, u16, Vec<u8>, u8, Vec<u8>);
    let cases: Vec<Case> = vec![
        ("layout 7", 7, v3.clone(), U16, tri16.clone()),
        ("index format 2", pos, v3.clone(), 2, tri16.clone()),
        (
            "vertex bytes not a stride multiple",
            pos,
            v3[..v3.len() - 1].to_vec(),
            U16,
            tri16.clone(),
        ),
        (
            "index bytes not a size multiple (u16)",
            pos,
            v3.clone(),
            U16,
            tri16[..5].to_vec(),
        ),
        (
            "index bytes not a size multiple (u32)",
            pos,
            v3.clone(),
            U32,
            index32(&[0, 1, 2])[..11].to_vec(),
        ),
        (
            "index count not whole triangles",
            pos,
            vertex_bytes(pos, 4),
            U16,
            index16(&[0, 1, 2, 3]),
        ),
        (
            "index equal to vertex count",
            pos,
            v3.clone(),
            U16,
            index16(&[0, 1, 3]),
        ),
        (
            "32-bit index out of range",
            pos,
            v3.clone(),
            U32,
            index32(&[0, 1, 99]),
        ),
    ];
    for (name, layout, vertex, format, index) in cases {
        // on a fresh row
        let mut store = GeometryStore::new();
        let h = handle(2, 1);
        assert_eq!(
            store.keep(h, layout, &vertex, format, &index),
            Status::BadArgument,
            "{name}"
        );
        assert!(store.get(h).is_none(), "{name}");
        assert!(store.at_row(2).is_none(), "{name}");

        // on a row that held a copy
        let mut store = GeometryStore::new();
        assert_eq!(keep_triangle(&mut store, handle(2, 1)), Status::Ok);
        assert!(store.get(handle(2, 1)).is_some());
        assert_eq!(
            store.keep(handle(2, 2), layout, &vertex, format, &index),
            Status::BadArgument,
            "{name}"
        );
        assert!(store.get(handle(2, 1)).is_none(), "{name}");
        assert!(store.get(handle(2, 2)).is_none(), "{name}");
        assert!(store.at_row(2).is_none(), "{name}");
        assert_eq!(store.bytes(), 0, "{name}");
    }
}

// `forget` drops the copy only for the exact handle; `clear` drops everything.
#[test]
fn forget_and_clear() {
    let mut store = GeometryStore::new();
    let a = handle(1, 1);
    let b = handle(2, 4);
    assert_eq!(keep_triangle(&mut store, a), Status::Ok);
    assert_eq!(keep_triangle(&mut store, b), Status::Ok);

    store.forget(handle(2, 5));
    assert!(store.get(b).is_some(), "another generation leaves it");
    store.forget(handle(3, 4));
    store.forget(0);
    store.forget(handle(900, 1));
    assert!(store.get(a).is_some() && store.get(b).is_some());

    store.forget(b);
    assert!(store.get(b).is_none());
    assert!(store.at_row(2).is_none());
    assert!(store.get(a).is_some());

    assert_eq!(keep_triangle(&mut store, b), Status::Ok);
    store.clear();
    assert!(store.get(a).is_none());
    assert!(store.get(b).is_none());
    assert!(store.at_row(1).is_none());
    assert_eq!(store.bytes(), 0);
    // usable again after a clear
    assert_eq!(keep_triangle(&mut store, a), Status::Ok);
    assert!(store.get(a).is_some());
}

// `bytes` is (3 x vertices + indices) x 4 over the kept meshes, and drops after forget.
#[test]
fn bytes_counts_positions_and_indices() {
    let mut store = GeometryStore::new();
    assert_eq!(store.bytes(), 0);
    let l = mesh_vertex_layout::POSITION_NORMAL_UV;
    let a = handle(1, 1);
    let b = handle(9, 2);
    assert_eq!(keep_triangle(&mut store, a), Status::Ok);
    assert_eq!(store.bytes(), (3 * 3 + 3) * 4);
    assert_eq!(
        store.keep(
            b,
            l,
            &vertex_bytes(l, 6),
            U16,
            &index16(&[0, 1, 2, 3, 4, 5, 5, 4, 3])
        ),
        Status::Ok
    );
    assert_eq!(store.bytes(), (3 * 3 + 3) * 4 + (3 * 6 + 9) * 4);
    store.forget(a);
    assert_eq!(store.bytes(), (3 * 6 + 9) * 4);
    store.forget(b);
    assert_eq!(store.bytes(), 0);
}

/// Park-Miller generator.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0 * 16807 % 2147483647;
        self.0 as f64 / 2147483647.0
    }
    /// An integer in `lo..hi`.
    fn range(&mut self, lo: usize, hi: usize) -> usize {
        lo + ((self.next() * (hi - lo) as f64) as usize).min(hi - lo - 1)
    }
}

struct Expected {
    handle: u32,
    positions: Vec<f32>,
    indices: Vec<u32>,
}

// Random meshes kept under random rows and generations read back exactly; the last write to a row wins.
#[test]
fn random_meshes_read_back_exactly() {
    for seed in [1u64, 7, 42, 1234, 99991] {
        let mut rng = Rng(seed);
        let mut store = GeometryStore::new();
        let rows = 12usize;
        let mut expected: Vec<Option<Expected>> = (0..=rows).map(|_| None).collect();
        let mut stale: Vec<u32> = Vec::new();

        for _ in 0..80 {
            let row = rng.range(1, rows + 1);
            let generation = rng.range(0, 20) as u32;
            let h = handle(row as u32, generation);
            let vertices = rng.range(1, 51);
            let (layout, _) = LAYOUTS[rng.range(0, 4)];
            let wide = rng.range(0, 2) == 1;
            let triangles = rng.range(0, 20);
            let indices: Vec<u32> = (0..triangles * 3)
                .map(|_| rng.range(0, vertices) as u32)
                .collect();
            let index_bytes = if wide {
                index32(&indices)
            } else {
                index16(&indices)
            };
            let format = if wide { U32 } else { U16 };

            assert_eq!(
                store.keep(
                    h,
                    layout,
                    &vertex_bytes(layout, vertices),
                    format,
                    &index_bytes
                ),
                Status::Ok,
                "seed {seed}"
            );
            if let Some(old) = expected[row].take() {
                if old.handle != h {
                    stale.push(old.handle);
                }
            }
            expected[row] = Some(Expected {
                handle: h,
                positions: expected_positions(vertices),
                indices,
            });

            // every row agrees with the model after every write
            for (r, want) in expected.iter().enumerate() {
                match want {
                    Some(e) => {
                        let g = store.get(e.handle).expect("kept");
                        assert_eq!(g.positions, e.positions.as_slice(), "seed {seed}");
                        assert_eq!(g.indices, e.indices.as_slice(), "seed {seed}");
                        let (kept, g) = store.at_row(r as u32).unwrap();
                        assert_eq!(kept, e.handle);
                        assert_eq!(g.indices, e.indices.as_slice());
                    }
                    None => assert!(store.at_row(r as u32).is_none(), "seed {seed}"),
                }
            }
        }

        // replaced handles answer nothing unless the row came back to the same handle
        for h in stale {
            let live = expected[(h & INDEX_MASK) as usize]
                .as_ref()
                .map(|e| e.handle);
            if live != Some(h) {
                assert!(store.get(h).is_none(), "seed {seed}");
            }
        }
        let total: usize = expected
            .iter()
            .flatten()
            .map(|e| (e.positions.len() + e.indices.len()) * 4)
            .sum();
        assert_eq!(store.bytes(), total, "seed {seed}");
    }
}
