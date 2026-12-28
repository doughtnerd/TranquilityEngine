//! The occlusion stage's store gives room back (the reviews' finding C6): a geometry declared with no triangles, and an
//! occluder declared with no geometries, are the host's way to free them (`core/Occluders.ts`), and what they held is
//! used again. A World that streams HLOD proxies in and out all session ends with the memory it had after the first
//! few; and what stays declared occludes as before, wherever its arrays were moved to. The test binary counts the
//! bytes its own thread holds, with its own global allocator.

mod occlusion_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use occlusion_host::common::row;
use occlusion_host::{capacities, cube, edge_neighbors, looking_z, placed, Host};
use render_core::occlusion::{role, Buffer, OcclusionRow, OcclusionTier};

thread_local! {
    static HELD: Cell<i64> = const { Cell::new(0) };
}

struct Counting;

fn held(bytes: i64) {
    let _ = HELD.try_with(|n| n.set(n.get() + bytes));
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        held(layout.size() as i64);
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        held(layout.size() as i64);
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        held(new_size as i64 - layout.size() as i64);
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        held(-(layout.size() as i64));
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];

/// A strip of `quads` quads far off to the side: a proxy's occluder geometry.
fn strip(quads: u32) -> (Vec<f32>, Vec<u32>, Vec<u32>) {
    let mut positions = Vec::new();
    for k in 0..=quads {
        let x = 500.0 + k as f32;
        positions.extend_from_slice(&[x, 0.0, 0.0, x, 1.0, 0.0]);
    }
    let mut indices = Vec::new();
    for k in 0..quads {
        let a = 2 * k;
        indices.extend_from_slice(&[a, a + 1, a + 3, a, a + 3, a + 2]);
    }
    let neighbors = edge_neighbors(&indices);
    (positions, indices, neighbors)
}

fn declare(host: &mut Host, id: u32, mesh: &(Vec<f32>, Vec<u32>, Vec<u32>)) {
    let errors = vec![0.0; mesh.1.len() / 3];
    host.geometry(id, &mesh.0, &mesh.1, &errors, &mesh.2, 0.0);
    host.occluder(id, &[id], UNIT, true);
}

fn free(host: &mut Host, id: u32) {
    host.occluder(id, &[], UNIT, false);
    host.geometry(id, &[], &[], &[], &[], 0.0);
}

#[test]
fn proxies_streamed_in_and_out_all_session_hold_the_memory_of_the_first_few() {
    let mut host = Host::new(capacities(2, 1, 2), true);
    // sizes that differ, so no freed place fits the next one exactly
    let meshes: Vec<_> = (0..7).map(|k| strip(20 + 13 * (k * 5 % 7))).collect();
    let mut settled = 0;
    for round in 0..600u32 {
        // four proxies live at a time, ids reused
        let id = 1 + round % 4;
        if round >= 4 {
            free(&mut host, id);
        }
        declare(&mut host, id, &meshes[round as usize % meshes.len()]);
        let now = HELD.with(Cell::get);
        if round == 60 {
            settled = now;
        } else if round > 60 {
            assert!(now <= settled, "round {round}: {now} bytes held, {settled} at round 60");
        }
    }
}

#[test]
fn what_stays_declared_occludes_as_before_while_others_come_and_go() {
    let mut host = Host::new(capacities(4, 1, 4), true);
    host.tier(OcclusionTier {
        buffer: Buffer::Low,
        budget: 10_000,
        views: 1,
    });
    let before = strip(40);
    declare(&mut host, 1, &before); // before the wall in the store, freed below
    declare(&mut host, 2, &cube());
    declare(&mut host, 3, &strip(9)); // after it, kept
    host.begin(1);
    let wall = host.drawable(UNIT, placed([0.0, 0.0, 6.0], [14.0, 9.0, 0.5]), 0, 0);
    let behind = host.drawable(UNIT, placed([0.5, 0.3, 12.0], [1.0, 1.0, 1.0]), 1, 0);
    let other = host.drawable(UNIT, placed([0.0, 0.0, 9.0], [1.0, 1.0, 1.0]), 2, 0);
    for (handle, r, occluder) in [(wall, role::AUTO, 2), (behind, role::OCCLUDEE, 0), (other, role::OCCLUDER, 3)] {
        host.row(handle, OcclusionRow { role: r, bounds: true, occluder });
    }
    let (matrix, planes, input) = looking_z([0.0; 3], 16.0 / 9.0);
    host.view(0, 1, 0, matrix, planes, input);
    host.all_drawn(0);
    host.plan();
    let hidden = host.occluded(0);
    assert!(hidden.contains(&(row(behind) as u32)), "the wall hides the box: {hidden:?}");
    let drawn = host.occluders(0);
    for round in 0..60u32 {
        if round % 2 == 0 {
            free(&mut host, 1);
        } else {
            declare(&mut host, 1, &strip(10 + round * 3));
        }
        host.begin(1);
        host.all_drawn(0);
        host.plan();
        assert_eq!(host.occluded(0), hidden, "round {round}");
        assert_eq!(host.occluders(0), drawn, "round {round}");
    }
}
