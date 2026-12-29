//! A steady frame with a terrain allocates nothing (task D17a): the box told to the shadow plan, the frame's
//! records (the terrain's, the camera's patches sorted by stitch mask, each shadow row's own patches), their upload,
//! and the terrain's draws in the geometry, the colour and the shadow passes. Counted on the thread, outside the
//! null device (`gbuffer_host::IN_DEVICE`).
//!
//! The frames counted are ones in which the camera's list changes (the quadtree follows the camera) and the
//! terrain's row is written again (so every shadow map over it is planned and drawn again, the terrain in it).

mod gbuffer_host;
mod kinds_host;
mod terrain_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::IN_DEVICE;
use kinds_host::{CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::terrain_flags;
use render_core::passes::kinds::BuiltIn;
use render_core::Status;
use terrain_host::{draws, patch, World};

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

const LIVE: u16 = terrain_flags::LIVE | terrain_flags::CASTS | terrain_flags::HAS_ALBEDO | terrain_flags::HAS_NORMAL;

/// The camera's list at `step`: every finest patch but one, the stitch masks turning.
fn list(step: u32) -> Vec<terrain_host::Patch> {
    (0..16).filter(|at| *at != step % 16).map(|at| patch(at % 4, at / 4, ((at + step) % 16) as u8)).collect()
}

#[test]
fn a_steady_frame_with_a_terrain_allocates_nothing() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds, list(0));
    world.warm(&mut kinds);
    // every stitch mask's pipeline-independent state and every shadow map's terrain pipeline, before the count
    for step in 0..8 {
        world.patches = list(step);
        world.begin();
        world.flags(LIVE);
        assert_eq!(world.end(&mut kinds), Status::Ok);
    }
    let mut counted = 0;
    let mut drawn = [0usize; 5];
    for step in 8..14 {
        // the list is the host's to write: made before the count
        world.patches = list(step);
        world.scene.device.inner.take_log();
        world.begin();
        // every other frame the terrain's row is written again: the shadow maps over it are drawn again
        if step % 2 == 0 {
            world.flags(LIVE);
        }
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.end(&mut kinds);
        counted += ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
        let log = world.scene.device.inner.take_log();
        for (count, label) in drawn.iter_mut().zip([GEOMETRY, COLOUR, CASCADE, SPOT, POINT]) {
            *count += draws(&world, &log, label).len();
        }
    }
    assert_eq!(counted, 0);
    // and the frames counted did draw the terrain, in the views and in every kind of shadow map
    for (count, label) in drawn.iter().zip([GEOMETRY, COLOUR, CASCADE, SPOT, POINT]) {
        assert_ne!(*count, 0, "{label}");
    }
}
