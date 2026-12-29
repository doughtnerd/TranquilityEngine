//! A steady frame drawn with kinds of another crate's allocates nothing (CM3's seam S0c): `execute_frame_with` of a
//! frame whose draws come from the pilot's kinds (`kinds_host`: records that name another mesh and a stream of the
//! kind's own, an indirect draw with instances a compute pass wrote, casters added to every shadow row, and the
//! kinds' own passes before the shadow maps, before the geometry pass and after it) touches no heap of the core's.
//! The kinds' records, the buffers they name and the dispatcher's runs live in what `frame_begin` reserved.
//!
//! Counted as `gbuffer_allocations.rs` counts: the test thread's allocations outside the device
//! (`gbuffer_host::Watched` marks its calls; the null device's log allocates for each pass and draw it records, which
//! a GPU device does not). The shadow maps are drawn in the counted frame (a caster moved), so the caster records
//! are in it.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::IN_DEVICE;
use kinds_host::{cube_at, Blocks, Culled, Extra, Scene, CASCADE, COLOUR, GEOMETRY, POINT, SPOT};
use render_abi::tables::{material_flags, material_surface};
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

/// Warms the scene with `kinds`, then counts the allocations of one more frame's `execute_frame_with`; the frame's
/// log is left in the scene's device.
fn steady<K: Kinds>(scene: &mut Scene, kinds: &mut K) -> u64 {
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(kinds);
    for _ in 0..8 {
        scene.frame(kinds);
    }
    scene.device.inner.take_log();
    scene.begin_moved();
    let mut status = Status::NotReady;
    let counted = allocations(|| status = scene.execute(kinds));
    assert_eq!(status, Status::Ok);
    counted
}

/// The counted frame drew what the test says it covers: every scene pass, every kind of shadow map, the kinds'
/// kernels.
fn assert_covered(scene: &Scene, dispatches: usize) {
    let log = scene.device.inner.log();
    for label in [CASCADE, SPOT, POINT, GEOMETRY, COLOUR] {
        assert!(
            log.passes
                .iter()
                .any(|pass| pass.label == label && !pass.draws.is_empty()),
            "{label} drew"
        );
    }
    assert_eq!(log.dispatch_count(), dispatches);
}

#[test]
fn a_steady_frame_of_a_stream_kind_and_added_casters_allocates_nothing() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Blocks; render_core::kinds![Extra; BuiltIn]] = And(
        Blocks {
            made: scene.made,
            ..Blocks::default()
        },
        And(
            Extra {
                made: scene.made,
                ..Extra::default()
            },
            BuiltIn::default(),
        ),
    );
    let counted = steady(&mut scene, &mut kinds);
    assert_covered(&scene, 2);
    assert_eq!(counted, 0);
}

/// A batch with a crossfade twin, drawn whole in every view and shadow map, has the twin's pipelines asked for in
/// each frame beside its own (the register's K60).
#[test]
fn a_steady_frame_that_asks_for_a_crossfade_twins_pipelines_allocates_nothing() {
    let drawn = |twin: bool| {
        let mut scene = Scene::new();
        let material = scene.host.material(material_surface::OPAQUE, material_flags::CASTS);
        let batch = scene.host.batch(scene.made.first.1, material);
        if twin {
            scene.host.twin(batch);
        }
        scene.made.mover = scene.cast(batch, cube_at([0.0, 0.0, 0.0], 1.0));
        let counted = steady(&mut scene, &mut BuiltIn::default());
        assert_covered(&scene, 0);
        assert_eq!(counted, 0);
        let [pending, ready, failed] = *scene.host.core.pipeline.pipelines.stats();
        assert_eq!((pending, failed), (0, 0), "every pipeline is made");
        ready
    };
    let (whole, both) = (drawn(false), drawn(true));
    assert!(both > whole, "the twin's keys were asked for: {both} against {whole}");
}

#[test]
fn a_steady_frame_of_an_indirect_kind_with_passes_around_the_geometry_allocates_nothing() {
    let mut scene = Scene::new();
    let mut kinds: render_core::kinds![Culled; render_core::kinds![Extra; BuiltIn]] = And(
        Culled {
            made: scene.made,
            ..Culled::default()
        },
        And(
            Extra {
                made: scene.made,
                ..Extra::default()
            },
            BuiltIn::default(),
        ),
    );
    let counted = steady(&mut scene, &mut kinds);
    assert_covered(&scene, 3);
    assert_eq!(scene.device.inner.log().indirect_draw_count(), 2);
    assert_eq!(counted, 0);
}
