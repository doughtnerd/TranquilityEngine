//! A steady frame of passes run from specs allocates nothing (task D8a; `render_core::graph::spec`): the runner's
//! `setup`, `write`, `answers` and `execute` of a compute spec with uploads and readbacks, an indirect one, a
//! full-screen one and one of several views touch no heap of the core's. A run's repetitions, commands, dynamic
//! offsets and answer bytes live in what `SpecRun::reserve` made room for; its bind groups are the GPU context's.
//!
//! Counted as `kinds_allocations.rs` counts: the test thread's allocations outside the device (`gbuffer_host::Watched`
//! marks its calls; the null device's log allocates for each pass it records, which a GPU device does not).

mod gbuffer_host;
mod kinds_host;
mod pass_spec_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::IN_DEVICE;
use kinds_host::Scene;
use pass_spec_host::{Kernels, Others, FILL_LABEL, OWN_VIEW, PER_VIEW_LABEL, SHOW_LABEL, SPREAD_LABEL};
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

/// Warms the scene with `kinds`, then counts the allocations of three more frames' `execute_frame_with` (a readback
/// is asked for, answered and taken within them); the last frame's log is left in the scene's device.
fn steady<K: Kinds>(scene: &mut Scene, kinds: &mut K) -> u64 {
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(kinds);
    for _ in 0..10 {
        scene.frame(kinds);
    }
    let mut counted = 0;
    for _ in 0..3 {
        scene.device.inner.take_log();
        scene.begin_moved();
        let mut status = Status::NotReady;
        counted += allocations(|| status = scene.execute(kinds));
        assert_eq!(status, Status::Ok);
    }
    counted
}

fn computes(scene: &Scene, label: &str) -> usize {
    let log = scene.device.inner.log();
    log.computes
        .iter()
        .filter(|pass| pass.label == label)
        .map(|pass| pass.dispatches.len())
        .sum()
}

#[test]
fn a_steady_frame_of_compute_indirect_and_full_screen_specs_with_readbacks_allocates_nothing() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Kernels; BuiltIn] = And(
        Kernels {
            views: 3,
            ..Kernels::default()
        },
        BuiltIn::default(),
    );
    let answered = |kinds: &render_core::kinds![Kernels; BuiltIn]| kinds.0.answered;
    let counted = steady(&mut scene, &mut kinds);
    // the counted frames ran every shape: the kernels, the indirect dispatches, the full-screen draws, and answers
    // were taken in them
    assert_eq!(computes(&scene, FILL_LABEL), 6);
    assert_eq!(computes(&scene, SPREAD_LABEL), 3);
    let log = scene.device.inner.log();
    let shown: usize = log
        .passes
        .iter()
        .filter(|pass| pass.label == SHOW_LABEL)
        .map(|pass| pass.draws.len())
        .sum();
    assert_eq!(shown, 3);
    assert!(!log.readbacks.is_empty(), "a readback asked for in the counted frame");
    let before = answered(&kinds);
    assert!(before > 0);
    assert_eq!(counted, 0);
}

#[test]
fn a_steady_frame_of_a_spec_of_several_views_and_a_given_buffer_allocates_nothing() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Others; BuiltIn] = And(
        Others {
            views: [0, OWN_VIEW, 2],
            ..Others::default()
        },
        BuiltIn::default(),
    );
    let counted = steady(&mut scene, &mut kinds);
    assert_eq!(computes(&scene, PER_VIEW_LABEL), 3);
    assert_eq!(counted, 0);
}
