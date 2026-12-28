//! A steady frame of a kind whose draws bind a 2D array allocates nothing (CM3's seam S0i): the group 1 layout of
//! the kind's shape is made once, its draws' groups come from the context's cache with the shape in what tells them
//! apart, and the array's view is the texture table's own. Both with the array the draw names and with a plain
//! texture read through its array view, beside the twin's plain draw of the same texture.
//!
//! Counted as `kinds_allocations.rs` counts: the test thread's allocations outside the device.

mod gbuffer_host;
mod kinds_host;
mod layered_kind;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::IN_DEVICE;
use kinds_host::{Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use layered_kind::{Layered, Twin, CARDS};
use render_abi::tables::texture_format;
use render_core::passes::kinds::{And, BuiltIn, Kinds};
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

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

/// The allocations of one steady frame of the layered kind with a texture of `layers` layers in its slot 10 (and
/// the twin's draws of the same texture when `twin`), after the frames that warm it.
fn steady(layers: u32, twin: bool) -> u64 {
    let mut scene = Scene::new();
    let context = &mut scene.host.core.gpu.context;
    let handle = context.texture_alloc(Some(&mut scene.device), [4, 4, layers], texture_format::RGBA8, 1);
    assert_ne!(handle, 0);
    for layer in 0..layers {
        let status = context.texture_write_layer(&mut scene.device, handle, 0, layer, &[200u8; 64]);
        assert_eq!(status, Status::Ok);
    }
    let mut kinds: And<Layered, And<Twin, BuiltIn>> = And(
        Layered {
            made: scene.made,
            textures: [handle, 0],
            twin,
        },
        And(Twin, BuiltIn::default()),
    );
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);
    for _ in 0..16 {
        scene.frame(&mut kinds);
    }
    scene.device.inner.take_log();
    scene.begin_moved();
    let mut status = Status::NotReady;
    let counted = allocations(|| status = scene.execute(&mut kinds));
    assert_eq!(status, Status::Ok);

    // the counted frame drew every scene pass and every kind of shadow map, the kind's draws among the scene's
    let log = scene.device.inner.log();
    for label in [CASCADE, SPOT, POINT, GEOMETRY, COLOUR] {
        assert!(
            log.passes.iter().any(|pass| pass.label == label && !pass.draws.is_empty()),
            "{label} drew"
        );
    }
    for label in [GEOMETRY, COLOUR] {
        let layered = log
            .passes
            .iter()
            .filter(|pass| pass.label == label)
            .flat_map(|pass| pass.draws.iter())
            .any(|draw| scene.device.module_text(draw.pipeline).contains(CARDS));
        assert!(layered, "{label} drew the kind that states the array");
    }
    assert_eq!(scene.host.core.frame.pipeline.skipped_draws, 0);
    counted
}

#[test]
fn a_steady_frame_of_a_kind_that_draws_with_an_array_allocates_nothing() {
    assert_eq!(steady(3, false), 0);
}

#[test]
fn a_steady_frame_of_a_plain_texture_bound_as_an_array_and_as_itself_allocates_nothing() {
    assert_eq!(steady(1, true), 0);
}
