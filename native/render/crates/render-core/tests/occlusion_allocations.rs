//! The occlusion stage allocates nothing in `plan` (class A0), occluding: several views each with its occluders and
//! occludees, groups of several drawables, a view that backs off, a drawable that moves and one made again in a row
//! freed. And while it is off, `frame_begin` reserves nothing for it. The test binary counts its own thread's
//! allocations with its own global allocator, as `plan_allocates_nothing.rs` does.

mod occlusion_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use occlusion_host::{capacities, cube, looking_z, placed, Host};
use render_core::occlusion::{role, Buffer, OcclusionRow, OcclusionTier};

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const DRAWABLES: u32 = 200;

/// A scene of walls and boxes behind them, seen by three views, two of which the tier runs: the first frame begun and
/// written, not planned.
fn scene(on: bool, budget: u32) -> (Host, Vec<u32>) {
    let mut host = Host::new(capacities(DRAWABLES, 4, DRAWABLES), on);
    host.tier(OcclusionTier {
        buffer: Buffer::High,
        budget,
        views: 2,
    });
    let (positions, indices, neighbors) = cube();
    host.geometry(1, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
    host.occluder(1, &[1], UNIT, true);
    host.begin(3);
    let mut handles = Vec::new();
    for k in 0..DRAWABLES - 10 {
        let (at, scale, group) = if k < 8 {
            ([k as f32 * 3.0 - 12.0, 0.0, 6.0], [3.0, 8.0, 0.4], 0)
        } else {
            let x = (k % 20) as f32 - 10.0;
            let y = ((k / 20) % 5) as f32 - 2.0;
            (
                [x, y, 10.0 + (k % 7) as f32],
                [0.5, 0.5, 0.5],
                if k % 3 == 0 { 1 + k % 40 } else { 0 },
            )
        };
        let h = host.drawable(UNIT, placed(at, scale), k, group);
        if on {
            host.row(
                h,
                OcclusionRow {
                    role: if k % 11 == 0 {
                        role::OCCLUDEE
                    } else {
                        role::AUTO
                    },
                    bounds: true,
                    occluder: 1,
                },
            );
        }
        handles.push(h);
    }
    for v in 0..3 {
        let (matrix, planes, input) = looking_z([v as f64 * 0.5 - 0.5, 0.0, 0.0], 16.0 / 9.0);
        host.view(v, v as u32 + 1, 0, matrix, planes, input);
        host.all_drawn(v);
    }
    (host, handles)
}

#[test]
fn occluding_allocates_nothing_in_plan() {
    let (mut host, handles) = scene(true, 60);
    host.plan();
    let first: Vec<usize> = (0..3).map(|v| host.occluded(v).len()).collect();
    assert!(first[0] > 20 && first[1] > 20, "occluded a view: {first:?}");
    assert_eq!(first[2], 0, "the tier's two views");
    // Steady frames: things move (and one row is freed and made again); every view still occludes, none allocates.
    for frame in 0..80u32 {
        host.begin(3);
        let k = 8 + (frame as usize % 100);
        host.set_world(
            handles[k],
            placed([(frame % 9) as f32 - 4.0, 0.5, 12.0], [0.6, 0.6, 0.6]),
        );
        if frame == 10 {
            host.free(handles[150]);
        }
        if frame == 12 {
            let h = host.drawable(UNIT, placed([0.0, 0.0, 14.0], [1.0, 1.0, 1.0]), 150, 0);
            host.row(
                h,
                OcclusionRow {
                    role: role::AUTO,
                    bounds: true,
                    occluder: 1,
                },
            );
        }
        let n = allocations(|| {
            host.plan();
        });
        assert_eq!(n, 0, "frame {frame} allocated");
        assert!(host.occluded(0).len() > 20, "frame {frame}");
    }
}

#[test]
fn a_view_backing_off_and_a_budget_of_everything_allocate_nothing() {
    // a budget of every triangle; views that hide nothing (the boxes in front of the walls) back off after 60 frames
    let (mut host, handles) = scene(true, 200_000);
    for &h in &handles[8..] {
        host.set_world(h, placed([0.0, 0.0, 3.0], [0.2, 0.2, 0.2]));
    }
    host.plan();
    for frame in 0..130u32 {
        host.begin(3);
        let n = allocations(|| {
            host.plan();
        });
        assert_eq!(n, 0, "frame {frame} allocated");
    }
}

#[test]
fn more_occluder_triangles_than_any_frame_before_allocate_nothing() {
    // the first frames draw one wall's triangles; then every wall comes on screen: the rasteriser's own scratch, a
    // byte a triangle, must already hold the whole budget (the stage sizes it in `frame_begin`)
    let (mut host, _) = scene(true, 200_000);
    for v in 0..3 {
        for slot in 1..8 {
            host.input(v, slot, 0, 1);
        }
        for slot in 8..DRAWABLES - 10 {
            host.input(v, slot, 0, 1);
        }
    }
    host.plan();
    assert!(host.occluders(0).len() <= 1);
    host.begin(3);
    for v in 0..3 {
        host.all_drawn(v);
    }
    let n = allocations(|| {
        host.plan();
    });
    assert!(host.occluders(0).len() > 100);
    assert_eq!(n, 0, "a frame with more occluder triangles allocated");
}

#[test]
fn off_it_reserves_nothing() {
    let mut host = Host::new(capacities(DRAWABLES, 4, DRAWABLES), true);
    let mut off = Host::new(capacities(DRAWABLES, 4, DRAWABLES), false);
    for h in [&mut host, &mut off] {
        h.tier(OcclusionTier {
            buffer: Buffer::High,
            budget: 20_000,
            views: 2,
        });
    }
    let on_begin = allocations(|| host.begin(3));
    let off_begin = allocations(|| off.begin(3));
    assert!(
        on_begin > off_begin,
        "on: {on_begin} allocations, off: {off_begin}"
    );
    // the stage's own share: begun again with nothing new, neither allocates; turned on, the off core reserves
    assert_eq!(allocations(|| off.begin(3)), 0);
    render_core::occlusion::set_occluding(&mut off.core.occlusion, true);
    assert!(allocations(|| off.begin(3)) > 0);
}
