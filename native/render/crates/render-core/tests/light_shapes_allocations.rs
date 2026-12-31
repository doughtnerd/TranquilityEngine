//! Lights with cookies, profiles and areas allocate nothing in a steady frame (task D9b), nor in one in which every light
//! moved and a cookie's texels are new, drawn again. Counted as `colour_allocations.rs` counts: the test thread's
//! allocations outside the device.

mod gbuffer_host;
mod light_shapes_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::IN_DEVICE;
use light_shapes_host::{put, rect, Lamp, World, LAMP};
use render_abi::tables::light_kind;
use render_abi::{CookieRect, IesProfile};
use render_core::frame;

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

#[test]
fn a_frame_of_cookies_profiles_and_area_lights_allocates_nothing() {
    let lamps = [
        Lamp { cookie: 1, ies: 1, ..LAMP },
        Lamp { kind: light_kind::POINT, cookie: 2, ..LAMP },
        Lamp { kind: light_kind::AREA, size: [1.0, 1.0], cookie: 1, ..LAMP },
        Lamp { kind: light_kind::DIRECTIONAL, cookie: 2, ..LAMP },
    ];
    let mut world = World::new(&lamps);
    let image = world.image(true);
    let (first, second) = (rect(0, image, [4, 4], 32), rect(1, image, [60, 4], 32));
    let profile = IesProfile { row: 0, samples: [9; 180] };
    world.carry(&[&first, &second, &profile]);
    for _ in 0..8 {
        world.frame(|_| {});
    }
    assert_eq!(world.row(0).captures[3], 4);
    let mut version = 1;
    let mut counted = |moved: f32, drawn: usize| {
        if drawn != 0 {
            version += 1;
            world.carry(&[&first, &CookieRect { version, ..second }, &profile]);
        }
        world.device.inner.take_log();
        let host = &mut world.host;
        let before = ALLOCATIONS.with(Cell::get);
        host.begin();
        for (row, lamp) in (1..).zip(lamps) {
            put(host, row, &Lamp { at: [moved, 0.0, 10.0, 3.0], ..lamp });
        }
        frame::plan(&mut host.core);
        host.execute(&mut world.device);
        let made = ALLOCATIONS.with(Cell::get) - before;
        let log = world.device.inner.take_log();
        assert_eq!(log.passes.iter().filter(|pass| pass.label == "lighting/atlas/level").count(), drawn);
        made
    };
    // (the host's own list of its views is one of the test's)
    let steady = counted(0.0, 0);
    assert!(steady <= 1, "{steady}");
    assert_eq!([counted(0.1, 0), counted(0.2, 4), counted(0.3, 4), counted(0.3, 0)], [steady; 4]);
}
