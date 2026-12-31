//! Following a scene allocates nothing (CM4, task D8c1): a still frame, a frame in which a hundred instances move, and
//! a camera that walks. Counted as `kinds_allocations.rs` counts: the test thread's allocations outside the device.

mod distance_field_host;
mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use distance_field_host::{at, World};
use gbuffer_host::IN_DEVICE;
use render_abi::tables::field_shape;
use render_core::Status;

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    if !IN_DEVICE.try_with(Cell::get).unwrap_or(true) {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
    }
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

/// The allocations of drawing the frame begun.
fn drawn(world: &mut World) -> u64 {
    world.host.plan();
    let before = ALLOCATIONS.with(Cell::get);
    let status = world.execute();
    let counted = ALLOCATIONS.with(Cell::get) - before;
    assert_eq!(status, Status::Ok);
    counted
}

#[test]
fn a_frame_that_follows_the_scene_allocates_nothing() {
    let mut world = World::new();
    let (cube, rock) = (world.mesh(field_shape::BOX), world.baked());
    assert_eq!(world.send(rock, 24, 90), Status::Ok);
    let place = |n: usize, t: f32| at([(n % 8) as f32 * 3.0 - 12.0 + t, 0.0, (n / 8) as f32 * 3.0 - 9.0], 1.0);
    let boxes: Vec<_> = (0..48).map(|n| world.put([cube, rock][n % 2], place(n, 0.0))).collect();
    world.end();
    world.settle();

    world.begin();
    assert_eq!(drawn(&mut world), 0, "a still frame");

    let mut merged = 0;
    let mut counted = Vec::new();
    for frame in 1..=40 {
        world.begin();
        for (n, [drawable, _]) in boxes.iter().enumerate().skip(16) {
            world.place(*drawable, place(n, frame as f32 * 0.05));
        }
        // (the camera walks through a brick of the finest clipmap, and on)
        world.eye[2] += 0.5;
        counted.push(drawn(&mut world));
        merged += world.field().stats().merge.over_stash;
    }
    assert!(merged > 1000, "{merged} bricks under movers");
    // The lists have grown to what such a scene takes in the first of them.
    assert_eq!(counted[20..], [0; 20], "{counted:?}");
}
