//! A steady frame with a terrain's details allocates nothing (task D17a part 2): the boxes told to the shadow plan,
//! the frame's records and their upload, the instances' copy (a range, when a row was written), and the details'
//! draws in the geometry, the colour and the shadow passes. Counted on the thread, outside the null device
//! (`gbuffer_host::IN_DEVICE`).
//!
//! The frames counted are ones in which the time and the wind move, the camera walks, and every other frame the
//! plugin hands a chunk again (its row is written, so its range is copied).

mod gbuffer_host;
mod kinds_host;
mod terrain_details_host;
mod terrain_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::IN_DEVICE;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_core::passes::kinds::BuiltIn;
use render_core::Status;
use terrain_details_host::{details, draws, Details, NEAR};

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

/// One frame's changes, made by the host before the core's part is counted.
fn step(world: &mut Details, at: u32) {
    world.inputs.time += 1.0 / 60.0;
    world.inputs.wind[2] = 0.5 + 0.01 * at as f32;
    world.inputs.eye[0] = 0.05 * at as f32;
    world.begin();
    // every other frame the plugin hands the near chunk again
    if at % 2 == 0 {
        world.chunks[NEAR].kind[0] = 0.5 + 0.01 * at as f32;
        world.fill(NEAR);
        world.upload(1, 4);
        world.write(NEAR);
    }
}

#[test]
fn a_steady_frame_with_details_allocates_nothing() {
    let mut kinds = BuiltIn::default();
    let mut world = Details::new(&mut kinds);
    world.warm(&mut kinds);
    for at in 0..8 {
        step(&mut world, at);
        assert_eq!(world.end(&mut kinds), Status::Ok);
    }
    let copied = details(&kinds).copies();
    let mut counted = 0;
    let mut drawn = [0usize; 5];
    for at in 8..14 {
        world.world.scene.device.inner.take_log();
        step(&mut world, at);
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.end(&mut kinds);
        counted += ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        let log = world.world.scene.device.inner.take_log();
        for (count, label) in drawn.iter_mut().zip([GEOMETRY, COLOUR, CASCADE, SPOT, POINT]) {
            *count += draws(&world, &log, label).len();
        }
    }
    assert_eq!(counted, 0);
    // and the frames counted did draw the details, in the views and in every kind of shadow map, and did copy the
    // chunk's range each time it was handed
    for (count, label) in drawn.iter().zip([GEOMETRY, COLOUR, CASCADE, SPOT, POINT]) {
        assert_ne!(*count, 0, "{label}");
    }
    assert_eq!(details(&kinds).copies(), [copied[0], copied[1] + 3]);
}
