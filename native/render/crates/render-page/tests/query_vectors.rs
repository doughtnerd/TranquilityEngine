//! Design row B18's second acceptance, on the page's side: the page-side module's queries answer B10's seeded cases
//! (`native/render/testdata/query/query.vectors.txt`, written by the editor's TypeScript picker; `render-plan`'s
//! `tests/query_vectors.rs` checks the same file against `render_plan::query` directly) **through the calls a host
//! makes**: the scene is written into the page's columns at `column_ptr` (as the host's typed-array views write
//! them), the meshes' bytes through `mesh_alloc` and `mesh_commit` with `HAS_CPU_COPY`, and the answers come from the
//! page's queries. The module against the core module, export for export, is `tests/parity.test.mjs`.

use render_abi::tables::{drawable_flags, mesh_flags, mesh_index_format, mesh_vertex_layout};
use render_abi::{Capacities, Drawable, FrameSettings, Mesh, Status};
use render_page::Page;
use render_plan::query::{self, DownGrid, QueryRay, RayHit, DOWN_BYTES_PER_RAY, RAY_HIT_BOX};

const TEXT: &str = include_str!("../../../testdata/query/query.vectors.txt");

fn f(hex: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(hex, 16).unwrap())
}

/// A seeded case: meshes (local box, positions, indices), drawables (mesh, world matrix), rays with the hits the
/// picker found (drawable, distance), and down grids with their heights and inside flags.
type MeshCase = ([f32; 6], Option<Vec<f32>>, Option<Vec<u32>>);

#[derive(Default)]
struct Case {
    name: String,
    meshes: Vec<MeshCase>,
    draws: Vec<(usize, [f32; 16])>,
    rays: Vec<([f32; 3], [f32; 3], Vec<(usize, f32)>)>,
    grids: Vec<(DownGrid, Vec<f32>, Vec<u8>)>,
}

fn parse() -> Vec<Case> {
    let mut cases = Vec::new();
    let mut c = Case::default();
    for line in TEXT.lines() {
        let w: Vec<&str> = line.split_whitespace().collect();
        match w.first().copied() {
            Some("case") => c.name = w[1].to_string(),
            Some("mesh") => {
                let b: Vec<f32> = w[4..10].iter().map(|h| f(h)).collect();
                c.meshes.push((b.try_into().unwrap(), None, None));
            }
            Some("pos") => {
                let m: usize = w[1].parse().unwrap();
                c.meshes[m].1 = Some(w[2..].iter().map(|h| f(h)).collect());
            }
            Some("idx") => {
                let m: usize = w[1].parse().unwrap();
                c.meshes[m].2 = Some(w[2..].iter().map(|i| i.parse().unwrap()).collect());
            }
            Some("draw") => {
                let m: Vec<f32> = w[3..19].iter().map(|h| f(h)).collect();
                c.draws.push((w[2].parse().unwrap(), m.try_into().unwrap()));
            }
            Some("ray") => {
                let v: Vec<f32> = w[2..8].iter().map(|h| f(h)).collect();
                c.rays
                    .push(([v[0], v[1], v[2]], [v[3], v[4], v[5]], Vec::new()));
            }
            Some("hit") => {
                let r: usize = w[1].parse().unwrap();
                c.rays[r].2.push((w[2].parse().unwrap(), f(w[3])));
            }
            Some("grid") => {
                let v: Vec<f32> = w[2..8].iter().map(|h| f(h)).collect();
                c.grids.push((
                    DownGrid {
                        origin_x: v[0],
                        origin_z: v[1],
                        i_step: [v[2], v[3]],
                        j_step: [v[4], v[5]],
                        columns: w[8].parse().unwrap(),
                        row_start: w[9].parse().unwrap(),
                        row_end: w[10].parse().unwrap(),
                        top: f(w[11]),
                        bottom: f(w[12]),
                        mask: 1,
                    },
                    Vec::new(),
                    Vec::new(),
                ));
            }
            Some("down") => {
                let g: usize = w[1].parse().unwrap();
                let n = query::down_rays(&c.grids[g].0) as usize;
                c.grids[g].1 = w[2..2 + n].iter().map(|h| f(h)).collect();
                c.grids[g].2 = w[2 + n..2 + 2 * n]
                    .iter()
                    .map(|v| v.parse().unwrap())
                    .collect();
            }
            Some("end") => cases.push(core::mem::take(&mut c)),
            _ => {}
        }
    }
    cases
}

/// Column `column` of table `table` as the host sees it: `capacity` rows at `column_ptr`.
fn column<'a, T>(page: &mut Page, table: u32, column: usize) -> &'a mut [T] {
    let at = page.column_ptr(table, column as u32);
    assert!(!at.is_null(), "table {table} column {column}");
    // SAFETY: the column holds `capacity` rows of its type, and nothing else touches it until the next call.
    unsafe { std::slice::from_raw_parts_mut(at.cast::<T>(), page.capacity(table) as usize) }
}

/// A page holding case `c`: drawable d is row d + 1 and mesh m row m + 1, every generation 0, every drawable written
/// since the table was made (its `dirty` has the transform group), a mesh with vertex data kept for picking.
fn page_of(c: &Case) -> Page {
    let mut page = Page::new();
    let capacities = Capacities {
        drawables: c.draws.len() as u32 + 1,
        meshes: c.meshes.len() as u32 + 1,
        submeshes: 1,
        views: 1,
        ..Capacities::default()
    };
    assert_eq!(
        page.frame_begin(&capacities, &FrameSettings::default()),
        Status::Ok
    );
    let (d, m) = (Drawable::DESC.id, Mesh::DESC.id);
    for (k, (b, ..)) in c.meshes.iter().enumerate() {
        column::<[f32; 6]>(&mut page, m, Mesh::local_bounds.index())[k + 1] = *b;
    }
    for (k, (mesh, world)) in c.draws.iter().enumerate() {
        let row = k + 1;
        column::<u8>(&mut page, d, Drawable::dirty.index())[row] = 1;
        column::<u16>(&mut page, d, Drawable::flags.index())[row] =
            drawable_flags::LIVE | drawable_flags::VISIBLE;
        column::<u32>(&mut page, d, Drawable::layer_mask.index())[row] = 1;
        column::<[f32; 16]>(&mut page, d, Drawable::world.index())[row] = *world;
        column::<u32>(&mut page, d, Drawable::mesh.index())[row] = *mesh as u32 + 1;
    }
    for (k, (_, positions, indices)) in c.meshes.iter().enumerate() {
        let (Some(positions), Some(indices)) = (positions, indices) else {
            continue;
        };
        let mesh = k as u32 + 1;
        column::<u16>(&mut page, m, Mesh::flags.index())[k + 1] = mesh_flags::HAS_CPU_COPY;
        column::<u8>(&mut page, m, Mesh::index_format.index())[k + 1] = mesh_index_format::U32;
        let (vertex_bytes, index_bytes) = (positions.len() as u32 * 4, indices.len() as u32 * 4);
        let room = page
            .mesh_alloc(
                mesh,
                vertex_bytes,
                index_bytes,
                u32::from(mesh_vertex_layout::POSITION),
            )
            .expect("room for the mesh");
        let bytes: Vec<u8> = positions
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .chain(indices.iter().flat_map(|i| i.to_le_bytes()))
            .collect();
        room[..bytes.len()].copy_from_slice(&bytes);
        page.mesh_commit(mesh);
    }
    page
}

#[test]
fn the_page_answers_the_seeded_cases_as_the_typescript_picker() {
    let cases = parse();
    assert_eq!(cases.len(), 4);
    let (mut hits_checked, mut boxes_checked, mut cells_checked) = (0, 0, 0);
    for c in &cases {
        let mut page = page_of(c);
        for (r, (o, d, want)) in c.rays.iter().enumerate() {
            let ray = QueryRay {
                origin: *o,
                length: f32::INFINITY,
                direction: *d,
                pad: 0,
            };
            let mut out = [RayHit::default(); 64];
            let got = page.query_ray(&ray, 1, &mut out) as usize;
            let mut got: Vec<RayHit> = out[..got].to_vec();
            got.sort_by_key(|h| h.drawable);
            let mut want = want.clone();
            want.sort_by_key(|w| w.0);
            let ids: Vec<usize> = got.iter().map(|h| h.drawable as usize - 1).collect();
            assert_eq!(
                ids,
                want.iter().map(|w| w.0).collect::<Vec<_>>(),
                "{} ray {r}",
                c.name
            );
            for (h, (dr, dist)) in got.iter().zip(&want) {
                let tol = 1e-4 * dist.abs().max(1.0);
                assert!(
                    (h.distance - dist).abs() <= tol,
                    "{} ray {r} drawable {dr}: {} against {}",
                    c.name,
                    h.distance,
                    dist
                );
                let boxed = c.meshes[c.draws[*dr].0].1.is_none();
                assert_eq!(
                    h.flags == RAY_HIT_BOX,
                    boxed,
                    "{} ray {r} drawable {dr}",
                    c.name
                );
                boxes_checked += usize::from(boxed);
                hits_checked += 1;
            }
        }
        for (g, (grid, heights, inside)) in c.grids.iter().enumerate() {
            let n = query::down_rays(grid) as usize;
            let mut out = vec![0u64; (n * DOWN_BYTES_PER_RAY as usize).div_ceil(8)];
            page.query_probe_ray_down(grid, &mut out);
            let bytes: Vec<u8> = out.iter().flat_map(|w| w.to_le_bytes()).collect();
            for k in 0..n {
                let h = f32::from_le_bytes(bytes[4 * k..4 * k + 4].try_into().unwrap());
                let want = heights[k];
                assert!(
                    (h.is_nan() && want.is_nan()) || (h - want).abs() <= 1e-5,
                    "{} grid {g} ray {k}: {h} against {want}",
                    c.name
                );
                assert_eq!(
                    bytes[16 * n + k],
                    inside[k],
                    "{} grid {g} ray {k}: inside",
                    c.name
                );
                cells_checked += 1;
            }
        }
    }
    assert!(
        hits_checked > 100 && boxes_checked > 5 && cells_checked > 0,
        "{hits_checked} hits, {boxes_checked} on boxes, {cells_checked} cells"
    );
}

/// A mesh committed without `HAS_CPU_COPY` keeps nothing, so a ray falls back to its box (the core's rule), and a
/// commit with the flag after it keeps the triangles again.
#[test]
fn a_mesh_committed_without_the_flag_is_hit_on_its_box() {
    let cases = parse();
    let c = cases
        .iter()
        .find(|c| c.meshes.iter().any(|m| m.1.is_some()))
        .expect("a case with vertex data");
    let mut page = page_of(c);
    let (k, (_, positions, indices)) = c
        .meshes
        .iter()
        .enumerate()
        .find(|(_, m)| m.1.is_some())
        .unwrap();
    let (positions, indices) = (positions.as_ref().unwrap(), indices.as_ref().unwrap());
    let mesh = k as u32 + 1;
    let commit = |page: &mut Page, flags: u16| {
        column::<u16>(page, Mesh::DESC.id, Mesh::flags.index())[k + 1] = flags;
        let room = page
            .mesh_alloc(
                mesh,
                positions.len() as u32 * 4,
                indices.len() as u32 * 4,
                0,
            )
            .unwrap();
        let bytes: Vec<u8> = positions
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .chain(indices.iter().flat_map(|i| i.to_le_bytes()))
            .collect();
        room[..bytes.len()].copy_from_slice(&bytes);
        page.mesh_commit(mesh);
    };
    // a ray from far above, straight down through a drawable of that mesh
    let d = c
        .draws
        .iter()
        .position(|(m, _)| *m == k)
        .expect("a drawable of the mesh");
    let w = &c.draws[d].1;
    let ray = QueryRay {
        origin: [w[12], w[13] + 1000.0, w[14]],
        length: f32::INFINITY,
        direction: [0.0, -1.0, 0.0],
        pad: 0,
    };
    let flags_of = |page: &mut Page| {
        let mut out = [RayHit::default(); 64];
        let n = page.query_ray(&ray, 1, &mut out) as usize;
        out[..n]
            .iter()
            .find(|h| h.drawable == d as u32 + 1)
            .map(|h| h.flags)
    };
    commit(&mut page, 0);
    assert_eq!(
        flags_of(&mut page),
        Some(RAY_HIT_BOX),
        "without the flag the box answers"
    );
    commit(&mut page, mesh_flags::HAS_CPU_COPY);
    assert_ne!(
        flags_of(&mut page),
        Some(RAY_HIT_BOX),
        "with the flag the triangles answer (or miss)"
    );
}
