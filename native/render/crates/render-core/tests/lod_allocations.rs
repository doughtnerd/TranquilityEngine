//! The LOD stage allocates nothing in `plan` (class A0), selecting: groups that fade, several views, a view key that
//! is new (a slot reset), a row a new drawable takes. The test binary counts its own thread's allocations with its
//! own global allocator, as `plan_allocates_nothing.rs` does. One test in the file.

mod lod_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use lod_host::{camera, capacities, group, Host};
use render_core::lod::{LevelSource, LodGroup, LodTier, LodView};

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

#[test]
fn selecting_allocates_nothing_in_plan() {
    let mut host = Host::new(capacities(300, 4), true);
    host.tier(LodTier {
        crossfade: true,
        shadow_distance: 30.0,
        ..LodTier::default()
    });
    host.begin(1, 3, 0.0);
    for g in 1..=100u32 {
        let x = g as f32 * 0.7 - 35.0;
        host.group(
            g,
            LodGroup {
                fade_duration: if g % 3 == 0 { 0.0 } else { 0.2 },
                ..group([x, 0.0, 10.0], 1.0, 2.0, &[0.5, 0.25, 0.1, 0.02])
            },
        );
    }
    let handles: Vec<u32> = (0..250u32)
        .map(|i| host.drawable(i % 101, i % 2 == 0))
        .collect();
    let view = |z: f64, key_parent: u8| LodView {
        parent: key_parent,
        level_offset: u8::from(key_parent != 255),
        ..camera([0.0, 0.0, z])
    };
    host.view(0, 1, true, view(-5.0, 255));
    host.view(1, 2, false, view(5.0, 255));
    host.view(2, 3, false, view(0.0, 0));
    host.plan();
    assert_eq!(host.core.frame.lod.source, LevelSource::Core);

    let (mut total, mut fades) = (0, 0);
    for frame in 2..40u32 {
        let time = f64::from(frame) / 60.0;
        let z = -5.0 - f64::from(frame);
        total += allocations(|| host.begin(frame, 3, time));
        if frame == 20 {
            host.free(handles[7]);
        }
        if frame == 21 {
            host.drawable(4, true);
        }
        // a new key every tenth frame: its slot is reset in plan
        let key = if frame % 10 == 0 { 100 + frame } else { 2 };
        host.view(0, 1, true, view(z, 255));
        host.view(1, key, false, view(-z, 255));
        host.view(2, 3, false, view(0.0, 0));
        total += allocations(|| host.plan());
        fades += host.core.frame.lod.fades;
    }
    assert!(fades > 0, "the frames fade");
    assert_eq!(
        total, 0,
        "frame_begin at the same capacities and plan allocate nothing"
    );
}
