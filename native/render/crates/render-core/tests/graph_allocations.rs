//! The frame graph allocates nothing once reserved (task C6): `begin`, the passes' declarations, `compile` and the
//! targets' reads of a steady frame touch no heap, nor do a resize's re-allocation and a resource given back. The
//! test binary counts its own thread's allocations with its own global allocator, as `gpu_allocations.rs` does. One
//! test in the file.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::gpu::{self, GpuState, KEEP_FRAMES};
use render_core::graph::{self, names, GraphState, PassId, Size, TextureDecl};
use render_core::{Capacities, FrameContext, Status};
use render_device::{ColorLoad, DepthLoad, Device, TextureFormat};
use render_null::NullDevice;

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

fn clock() -> u64 {
    0
}

/// Two passes, as in the module's example; `extra` adds a third with a fixed-size target.
fn setup(graph: &mut GraphState, extra: bool) -> [PassId; 2] {
    let draw = graph
        .add_pass("colour")
        .create(
            names::SCENE_COLOUR,
            TextureDecl::surface(TextureFormat::Rgba16Float),
        )
        .create(
            names::DEPTH,
            TextureDecl::surface(TextureFormat::Depth32Float),
        )
        .colour(names::SCENE_COLOUR, ColorLoad::Clear([0.0; 4]), true)
        .depth(names::DEPTH, DepthLoad::Clear(0.0), false)
        .id();
    let finish = graph
        .add_pass("tonemap")
        .create(
            names::FINISH,
            TextureDecl::new(TextureFormat::Rgba8Unorm, Size::Scaled(1.0)),
        )
        .sample(names::SCENE_COLOUR)
        .colour(names::FINISH, ColorLoad::Clear([0.0; 4]), true)
        .id();
    if extra {
        graph
            .add_pass("lut")
            .create("lut", TextureDecl::fixed(TextureFormat::R32Float, 16, 16))
            .colour("lut", ColorLoad::Clear([0.0; 4]), true);
    }
    [draw, finish]
}

#[test]
fn a_reserved_graph_allocates_nothing_in_a_frame() {
    let mut device = NullDevice::new();
    let mut graph = GraphState::default();
    let mut gpu = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(graph::reserve(&mut graph, &Capacities::default()).is_ok());
    assert!(gpu::reserve(&mut gpu, &Capacities::default()).is_ok());
    graph.set_surface_size(1280, 720);

    let mut one_frame = |graph: &mut GraphState, device: &mut NullDevice, extra: bool| {
        gpu::run(&mut gpu, &mut frame);
        graph::begin(graph, &frame);
        let passes = setup(graph, extra);
        let status = graph::compile(graph, &mut frame, &mut gpu.context, device);
        assert_eq!(status, Status::Ok);
        let mut views = 0;
        for pass in passes {
            let targets = graph.targets(pass).unwrap();
            views += targets.colour.len() + targets.reads.len();
        }
        assert_eq!(views, 3);
        gpu.context.collect(device, KEEP_FRAMES);
        device.frame_end().unwrap();
        // the device's log grows by its own design; this test counts the graph's
        device.take_log();
    };

    // warm: the first frame takes its textures (the null device's records allocate)
    one_frame(&mut graph, &mut device, true);
    let mut steady = 0;
    for _ in 0..100 {
        steady += allocations(|| one_frame(&mut graph, &mut device, true));
    }
    assert_eq!(steady, 0, "a steady frame");

    // the fixed-size target no longer declared: given back, then destroyed after the keep-frames
    let mut released = 0;
    for _ in 0..=KEEP_FRAMES + 1 {
        released += allocations(|| one_frame(&mut graph, &mut device, false));
    }
    assert_eq!(released, 0, "frames that give a texture back");

    // a resize's frame makes textures on the device (whose records allocate); the graph itself allocates nothing,
    // so the frames after are steady again
    graph.set_surface_size(1920, 1080);
    one_frame(&mut graph, &mut device, false);
    let mut after = 0;
    for _ in 0..10 {
        after += allocations(|| one_frame(&mut graph, &mut device, false));
    }
    assert_eq!(after, 0, "the frames after a resize");
}
