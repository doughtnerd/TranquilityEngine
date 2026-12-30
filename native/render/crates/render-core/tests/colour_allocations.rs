//! The colour pass allocates nothing in a steady frame (task F5): `execute_frame` of a frame that draws two views of
//! an opaque and a cutout batch, both passes' pipelines ready, the second view filled with its background and the
//! World lit by light rows (more suns than light a view, an ambient light of every layer and one of some, two local
//! lights), touches no heap of the core's; nor does a frame in which every light moved. Counted as
//! `gbuffer_allocations.rs` counts: the test thread's allocations outside the device (`gbuffer_host::Watched` marks
//! its calls; the null device's log allocates for each pass and draw it records, which a GPU device does not).

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{at_x, common, Host, ViewRow, Watched, IN_DEVICE};
use render_abi::tables::{frame_flags, light_flags, light_kind, material_surface};
use render_abi::{Light, View};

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

/// The light table's id.
const LIGHTS: u32 = 14;

/// `frame_begin`, then the views' backgrounds: the first clears, the second (the right half) fills with a red.
fn begin(host: &mut Host) {
    host.begin();
    let clears = [[0.1f32, 0.2, 0.4, 1.0], [0.5, 0.0, 0.0, 1.0]];
    for (row, clear) in clears.into_iter().enumerate() {
        // SAFETY: `cell` checks the row; the column is the view's clear, four floats.
        unsafe {
            common::cell::<[f32; 4]>(
                &mut host.core,
                gbuffer_host::VIEWS,
                View::clear.index(),
                row,
            )
            .write(clear)
        };
    }
}

fn light(host: &mut Host, flags: u16, kind: u8, direction: [f32; 4], intensity: f32, layers: u32) {
    let handle = render_core::scene::try_alloc(&mut host.core.scene, LIGHTS);
    assert_ne!(handle, 0);
    let row = common::row(handle);
    let core = &mut host.core;
    // SAFETY: `cell` checks the row; each column is written with its own row type.
    unsafe {
        common::cell::<u16>(core, LIGHTS, Light::flags.index(), row).write(flags);
        common::cell::<u8>(core, LIGHTS, Light::kind.index(), row).write(kind);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::direction.index(), row).write(direction);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::color.index(), row).write([1.0; 4]);
        common::cell::<f32>(core, LIGHTS, Light::intensity.index(), row).write(intensity);
        common::cell::<u32>(core, LIGHTS, Light::layer_mask.index(), row).write(layers);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::position_range.index(), row).write([0.0, 0.0, 10.0, 4.0]);
        common::cell::<[f32; 2]>(core, LIGHTS, Light::spot_angles.index(), row).write([1.0, 0.5]);
    }
}

#[test]
fn a_steady_frame_of_the_colour_pass_allocates_nothing() {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.present_on(&mut device);
    host.capacities.lights = 16;
    host.settings.flags = frame_flags::LIGHTS;
    host.views = vec![
        ViewRow::camera([0.0, 0.0, 1.0, 1.0]),
        ViewRow::camera([0.5, 0.0, 0.5, 1.0]),
    ];
    begin(&mut host);
    let on = light_flags::LIVE | light_flags::ENABLED;
    let ahead = [0.0, -1.0, 0.0, 0.0];
    light(&mut host, on | light_flags::MAIN, light_kind::DIRECTIONAL, ahead, 2.0, u32::MAX);
    for _ in 0..4 {
        light(&mut host, on, light_kind::DIRECTIONAL, ahead, 0.25, u32::MAX);
    }
    for (kind, layers) in
        [(light_kind::AMBIENT, u32::MAX), (light_kind::AMBIENT, 1), (light_kind::POINT, 1), (light_kind::SPOT, 1)]
    {
        light(&mut host, on, kind, ahead, 0.5, layers);
    }
    let mesh = host.cube(&mut device);
    for (at, surface) in [material_surface::OPAQUE, material_surface::CUTOUT]
        .into_iter()
        .enumerate()
    {
        let material = host.material(surface, 0);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(at as f32 - 0.5));
    }
    host.plan();
    host.execute(&mut device);
    for _ in 0..4 {
        begin(&mut host);
        host.plan();
        host.execute(&mut device);
    }
    device.inner.take_log();

    begin(&mut host);
    host.plan();
    let counted = allocations(|| host.execute(&mut device));
    let log = device.inner.log();
    // the second view is over the first: it draws into targets of its own (task V1), its background its own pass's
    // clear, so the steady frame covers the own targets' path too
    let colour: Vec<_> = log
        .passes
        .iter()
        .filter(|pass| pass.label == "colour/draw/scene")
        .collect();
    assert_eq!(
        colour.len(),
        2,
        "the shared targets' pass and the own set's"
    );
    let drawn: Vec<usize> = colour
        .iter()
        .map(|pass| {
            pass.draws
                .iter()
                .filter(|draw| draw.index_format.is_some())
                .count()
        })
        .collect();
    let filled = colour
        .iter()
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| draw.index_format.is_none())
        .count();
    assert_eq!(drawn, [2, 2], "two batches in each of two views");
    assert_eq!(
        filled, 0,
        "the first view's background is the clear, the second's its own pass's"
    );
    assert!(matches!(
        colour[1].color_load.first(),
        Some(render_device::ColorLoad::Clear(_))
    ));
    assert_eq!(counted, 0, "allocations in a steady frame");

    // every light somewhere else each frame, the clusters and the records with them (the first makes the upload's
    // room, as a frame that writes more than any before does)
    for (turn, wanted) in [None, Some(0), Some(0)].into_iter().enumerate() {
        begin(&mut host);
        for row in 1..=9 {
            let at = [0.1 * turn as f32, 0.1, 10.0 + turn as f32, 4.0];
            // SAFETY: `cell` checks the row; the column is a light's place and range.
            unsafe {
                common::cell::<[f32; 4]>(&mut host.core, LIGHTS, Light::position_range.index(), row).write(at)
            };
        }
        host.plan();
        let made = host.core.frame.lights.clusters_made;
        let counted = allocations(|| host.execute(&mut device));
        assert!(made as usize == turn + 2, "{made}: the clusters were made again");
        assert_eq!(wanted.unwrap_or(counted), counted, "allocations in a frame in which every light moved");
    }
}
