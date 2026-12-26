//! The occlusion stage's output read by the batching stage in a whole `plan` (tasks B5 and B6a): a pass of a view
//! that occludes lists no drawable the stage found occluded there; a pass of a view that does not, and every pass
//! while the stage is off, lists them all.

mod batch_host;

use batch_host::common;
use batch_host::{capacities, row, Host, Input, DRAWN, KIND_VIEW, SEEN_ONLY};
use render_abi::{Drawable, Mesh, View};
use render_core::occlusion::{self, role, Buffer, OcclusionRow, OcclusionTier, OcclusionView};

const ALL_LAYERS: u32 = 0xFFFF_FFFF;
const MESH: u32 = 3;
const VIEW: u32 = 7;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];

fn placed(t: [f32; 3], s: [f32; 3]) -> [f32; 16] {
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

/// The 12 triangles of a unit cube around the origin, with their edge neighbours.
fn cube() -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let mut positions = Vec::new();
    for k in 0..8u32 {
        for bit in [1, 2, 4] {
            positions.push(if k & bit != 0 { 0.5 } else { -0.5 });
        }
    }
    let quads: [[u32; 4]; 6] = [
        [0, 2, 3, 1],
        [4, 5, 7, 6],
        [0, 1, 5, 4],
        [2, 6, 7, 3],
        [0, 4, 6, 2],
        [1, 3, 7, 5],
    ];
    let mut indices = Vec::new();
    for q in quads {
        indices.extend_from_slice(&[q[0], q[1], q[2], q[0], q[2], q[3]]);
    }
    let n = indices.len() / 3;
    let mut neighbors = vec![u32::MAX; n * 3];
    for t in 0..n {
        for e in 0..3 {
            let (a, b) = (indices[t * 3 + e], indices[t * 3 + (e + 1) % 3]);
            for u in (0..n).filter(|&u| u != t) {
                for f in 0..3 {
                    if indices[u * 3 + f] == b && indices[u * 3 + (f + 1) % 3] == a {
                        neighbors[t * 3 + e] = u as u32;
                    }
                }
            }
        }
    }
    (positions, indices, neighbors)
}

/// View `view` at `eye` looking along +z, 90° high, square: its matrix and planes in the view table, its occlusion
/// input (asking or not).
fn view(host: &mut Host, view: usize, eye: f32, occlude: bool) {
    let (n, f) = (0.1f32, 100.0f32);
    let (a, b) = (f / (f - n), -f * n / (f - n));
    let matrix = [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, a, 1.0, -eye, 0.0, b, 0.0,
    ];
    let s = 0.5f32.sqrt();
    // near, far, left, right, bottom, top: inside where at least 0
    let planes = [
        0.0,
        0.0,
        1.0,
        -n,
        0.0,
        0.0,
        -1.0,
        f,
        s,
        0.0,
        s,
        s * eye,
        -s,
        0.0,
        s,
        -s * eye,
        0.0,
        s,
        s,
        0.0,
        0.0,
        -s,
        s,
        0.0,
    ];
    // SAFETY (each write): `cell` checked the row.
    unsafe {
        common::cell::<u32>(&mut host.core, VIEW, View::key_hash.index(), view)
            .write(view as u32 + 1);
        common::cell::<[f32; 16]>(&mut host.core, VIEW, View::view_projection.index(), view)
            .write(matrix);
        common::cell::<[f32; 24]>(&mut host.core, VIEW, View::planes.index(), view).write(planes);
    }
    let input = OcclusionView {
        occlude,
        eye: [f64::from(eye), 0.0, 0.0],
        near: f64::from(n),
        far: f64::from(f),
        sx: 1.0,
        sy: 1.0,
    };
    assert_eq!(
        occlusion::set_view(&mut host.core.occlusion, view as u32, input),
        render_core::Status::Ok
    );
}

/// A drawable of batch `batch` with a mesh of its own (a unit box) at `world`, at slot `slot`.
fn drawable(host: &mut Host, batch: u32, world: [f32; 16], slot: u32) -> u32 {
    let handle = host.drawable(DRAWN, batch, world);
    host.set_slot(handle, slot);
    let mesh = render_core::scene::try_alloc(&mut host.core.scene, MESH);
    assert_ne!(mesh, 0);
    let log_rows = host.capacities.log_rows;
    common::write(
        &mut host.core,
        MESH,
        Mesh::local_bounds.index(),
        common::row(mesh),
        UNIT,
        1,
        log_rows,
    );
    common::write(
        &mut host.core,
        1,
        Drawable::mesh.index(),
        common::row(handle),
        mesh,
        common::group("MESH"),
        log_rows,
    );
    handle
}

#[test]
fn a_view_that_occludes_lists_no_occluded_drawable() {
    let mut host = Host::new(capacities(8, 4, 2, 2, 8, 64, 16), 2, 2);
    host.capacities.meshes = 9;
    host.begin(); // the mesh table reserved
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_VIEW, SEEN_ONLY, 1, ALL_LAYERS);
    let b = host.batch(0);
    let wall = drawable(&mut host, b, placed([0.0, 0.0, 5.0], [20.0, 20.0, 0.5]), 0);
    let behind = drawable(&mut host, b, placed([0.5, 0.0, 10.0], [1.0, 1.0, 1.0]), 1);
    let front = drawable(&mut host, b, placed([0.0, 0.5, 2.0], [0.5, 0.5, 0.5]), 2);
    for v in 0..2 {
        for slot in 0..3 {
            host.input(v, slot, Input::at(0));
        }
    }
    view(&mut host, 0, 0.0, true);
    view(&mut host, 1, 0.2, false);

    // off: every pass lists all three
    host.plan();
    let all = vec![row(wall), row(behind), row(front)];
    assert_eq!(host.rows_of(0, b), all);
    assert_eq!(host.rows_of(1, b), all);

    // on (reserved at the next frame_begin), with the cube as everyone's occluder
    occlusion::set_occluding(&mut host.core.occlusion, true);
    occlusion::set_tier(
        &mut host.core.occlusion,
        OcclusionTier {
            buffer: Buffer::Low,
            budget: 1000,
            views: 2,
        },
    );
    let (positions, indices, neighbors) = cube();
    assert_eq!(
        occlusion::set_geometry(
            &mut host.core.occlusion,
            1,
            &positions,
            &indices,
            &[0.0; 12],
            &neighbors,
            0.0
        ),
        render_core::Status::Ok
    );
    assert_eq!(
        occlusion::set_occluder(&mut host.core.occlusion, 1, &[1], UNIT, true),
        render_core::Status::Ok
    );
    host.begin();
    for h in [wall, behind, front] {
        let input = OcclusionRow {
            role: role::AUTO,
            bounds: true,
            occluder: 1,
        };
        assert_eq!(
            occlusion::set_row(&mut host.core.occlusion, h, input),
            render_core::Status::Ok
        );
    }
    host.plan();
    // SAFETY: read after the plan that published it.
    assert!(unsafe { host.core.frame.occlusion.is_occluded(0, row(behind)) });
    assert_eq!(host.rows_of(0, b), vec![row(wall), row(front)]);
    assert_eq!(host.rows_of(1, b), all, "the second view does not occlude");
}
