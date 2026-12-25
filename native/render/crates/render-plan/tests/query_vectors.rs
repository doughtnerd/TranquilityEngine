//! The live queries against the editor's TypeScript picker (task B10's acceptance: "results equal the TypeScript
//! picker's on seeded scenes"). `native/render/testdata/query/query.vectors.txt` holds, for seeded scenes, the
//! nearest hit the picker (`editorViewport.ts`'s `nearestHit` over Babylon's `Mesh.intersects`, or its box test for
//! a mesh without vertex data) finds on each drawable for each ray, and what `castDownRays` finds for each grid; its
//! generator is `query.vectors.ts` beside it. Here the same scenes become rows (every drawable written since the last
//! plan, so its world box is recomputed live) and a geometry store, and `render_plan::query` must find the same
//! drawables at the same distances (to 1e-4 relative: the picker runs in doubles over Babylon's matrix inverse) and the
//! same heights and inside flags.

use render_abi::tables::{drawable_flags, mesh_index_format, mesh_vertex_layout};
use render_plan::query::store::GeometryStore;
use render_plan::query::{
    self, DownGrid, QueryRay, RayHit, Scene, DOWN_BYTES_PER_RAY, RAY_HIT_BOX,
};

const TEXT: &str = include_str!("../../../testdata/query/query.vectors.txt");

fn f(hex: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(hex, 16).unwrap())
}

#[derive(Default)]
struct Case {
    name: String,
    meshes: Vec<([f32; 6], Option<Vec<f32>>, Option<Vec<u32>>)>,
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

#[test]
fn the_queries_equal_the_typescript_picker_on_seeded_scenes() {
    let cases = parse();
    assert_eq!(cases.len(), 4);
    let mut hits_checked = 0;
    let mut boxes_checked = 0;
    for c in &cases {
        // rows: drawable d is row d + 1, mesh m is row m + 1, every generation 0
        let n = c.draws.len() + 1;
        let flags: Vec<u16> = (0..n)
            .map(|r| {
                if r == 0 {
                    0
                } else {
                    drawable_flags::LIVE | drawable_flags::VISIBLE
                }
            })
            .collect();
        // written since the last plan (the transform group): every world box is recomputed by the query
        let dirty = vec![1u8; n];
        let mut world = vec![[0.0f32; 16]; n];
        let mut mesh = vec![0u32; n];
        for (d, (m, w)) in c.draws.iter().enumerate() {
            world[d + 1] = *w;
            mesh[d + 1] = *m as u32 + 1;
        }
        let mut local = vec![[0.0f32; 6]];
        let mut store = GeometryStore::new();
        for (m, (b, p, i)) in c.meshes.iter().enumerate() {
            local.push(*b);
            if let (Some(p), Some(i)) = (p, i) {
                let v: Vec<u8> = p.iter().flat_map(|x| x.to_le_bytes()).collect();
                let x: Vec<u8> = i.iter().flat_map(|x| x.to_le_bytes()).collect();
                let status = store.keep(
                    m as u32 + 1,
                    mesh_vertex_layout::POSITION,
                    &v,
                    mesh_index_format::U32,
                    &x,
                );
                assert_eq!(status, render_abi::Status::Ok);
            }
        }
        let meshes = local.len();
        let scene = Scene {
            dirty: &dirty,
            gen: &vec![0; n],
            flags: &flags,
            layer_mask: &vec![1; n],
            world: &world,
            world_bounds: &vec![[0.0; 8]; n],
            mesh: &mesh,
            mesh_dirty: &vec![0; meshes],
            mesh_gen: &vec![0; meshes],
            local_bounds: &local,
            submesh_first: &vec![0; meshes],
            submesh_count: &vec![0; meshes],
            index_start: &[],
            index_count: &[],
            view_projection: &[],
        };
        for (r, (o, d, want)) in c.rays.iter().enumerate() {
            let ray = QueryRay {
                origin: *o,
                length: f32::INFINITY,
                direction: *d,
                pad: 0,
            };
            let mut out = [RayHit::default(); 64];
            let got = query::ray(&scene, &store, &ray, 1, &mut out) as usize;
            let mut got: Vec<RayHit> = out[..got].to_vec();
            got.sort_by_key(|h| h.drawable);
            let mut want = want.clone();
            want.sort_by_key(|w| w.0);
            let ids = |g: &[RayHit]| {
                g.iter()
                    .map(|h| h.drawable as usize - 1)
                    .collect::<Vec<_>>()
            };
            assert_eq!(
                ids(&got),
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
                assert_eq!(h.flags == RAY_HIT_BOX, boxed);
                boxes_checked += usize::from(boxed);
                hits_checked += 1;
            }
        }
        for (g, (grid, heights, inside)) in c.grids.iter().enumerate() {
            let n = query::down_rays(grid) as usize;
            let mut out = vec![0u64; (n * DOWN_BYTES_PER_RAY as usize).div_ceil(8)];
            query::probe_ray_down(&scene, &store, grid, &mut out);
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
            }
        }
    }
    assert!(
        hits_checked > 100 && boxes_checked > 5,
        "{hits_checked} hits, {boxes_checked} on boxes"
    );
}
