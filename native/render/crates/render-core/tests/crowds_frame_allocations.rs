//! A steady frame with a crowd allocates nothing (task D8c′): the boxes told to the shadow plan, the frame's records
//! and the two poses an agent, the uploads, the palettes, both culls, and every tier's draws in the geometry, the
//! colour and the shadow passes. Counted on the thread, outside the null device (`gbuffer_host::IN_DEVICE`).

mod crowds_frame_host;
mod crowds_host;
mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use crowds_frame_host::{agent, World};
use gbuffer_host::IN_DEVICE;
use render_core::passes::kinds::{BuiltIn, Registry};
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

fn registry(kinds: &mut BuiltIn) -> &mut Registry {
    &mut kinds.0
}

#[test]
fn a_steady_frame_with_a_crowd_allocates_nothing() {
    let mut kinds = BuiltIn::default();
    let agents = (0..200).map(|i| agent([(i % 20) as f32 * 0.5 - 5.0, -0.4, (i / 20) as f32], i % 4 + 1)).collect();
    let mut world = World::new(&mut kinds, agents);
    world.warm(&mut kinds, registry);
    let mut counted = 0;
    for step in 0..4 {
        world.scene.device.inner.take_log();
        // the crowd walks
        world.agents.iter_mut().for_each(|a| a.at[0] += 0.01 * step as f32);
        world.begin();
        let before = ALLOCATIONS.with(Cell::get);
        let status = world.end(&mut kinds, registry);
        counted += ALLOCATIONS.with(Cell::get) - before;
        assert_eq!(status, Status::Ok);
    }
    assert_eq!(counted, 0);
    // and the frames counted did cull and draw, shadows too
    let log = world.scene.device.inner.log();
    for label in ["crowdPalettes/kernel/joints", "crowdShadowCull/kernel/agents", "crowdCull/kernel/agents"] {
        assert_eq!(crowds_frame_host::computes(log, label).len(), 1, "{label}");
    }
    for label in [kinds_host::GEOMETRY, kinds_host::COLOUR, kinds_host::CASCADE, kinds_host::SPOT, kinds_host::POINT] {
        assert!(!crowds_frame_host::indirect(log, label).is_empty(), "{label}");
    }
}
