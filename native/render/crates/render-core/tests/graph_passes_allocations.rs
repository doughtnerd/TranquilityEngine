//! A frame of the graph's whole room for passes (256) allocates nothing once reserved: 64 rows of a restore, a draw
//! and a save over one layer each of a persistent array, a chain over one texture, and present. The test binary
//! counts its own thread's allocations with its own global allocator, as `graph_allocations.rs` does. One test in the
//! file.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use render_core::gpu::{self, GpuState, KEEP_FRAMES};
use render_core::graph::{self, GraphState, PassWork, Phase, Subresource, TextureDecl, MAX_PASSES};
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

/// The rows of the frame, and the layers of its array beside as many for their cache.
const ROWS: u32 = 64;

fn setup(graph: &mut GraphState) {
    for layer in 0..ROWS {
        let mut restore = graph.add_pass("restore");
        restore.phase(Phase::Shadows).work(PassWork::Copy);
        if layer == 0 {
            restore.create(
                "shadows",
                TextureDecl::fixed(TextureFormat::Depth32Float, 128, 128)
                    .layers(2 * ROWS)
                    .persistent(),
            );
        }
        restore.copy_layer("shadows", layer + ROWS, layer);
        graph.add_pass("draw").phase(Phase::Shadows).depth_at(
            "shadows",
            Subresource::layer(layer),
            DepthLoad::Load,
            true,
        );
        graph
            .add_pass("save")
            .phase(Phase::Shadows)
            .work(PassWork::Copy)
            .copy_layer("shadows", layer, layer + ROWS);
    }
    graph
        .add_pass("scene")
        .phase(Phase::Opaque)
        .create("scene", TextureDecl::surface(TextureFormat::Rgba16Float))
        .sample("shadows")
        .colour("scene", ColorLoad::Clear([0.0; 4]), true);
    for _ in 3 * ROWS as usize + 1..MAX_PASSES - 1 {
        graph
            .add_pass("over")
            .phase(Phase::Opaque)
            .colour("scene", ColorLoad::Load, true);
    }
    graph.add_pass("present").phase(Phase::Ui).sample("scene");
}

#[test]
fn a_frame_of_256_passes_allocates_nothing() {
    let mut device = NullDevice::new();
    let mut graph = GraphState::default();
    let mut gpu = GpuState::default();
    let mut frame = FrameContext::new(clock);
    assert!(graph::reserve(&mut graph, &Capacities::default()).is_ok());
    assert!(gpu::reserve(&mut gpu, &Capacities::default()).is_ok());
    graph.set_surface_size(320, 180);

    let mut one_frame = |graph: &mut GraphState, device: &mut NullDevice| {
        gpu::run(&mut gpu, &mut frame);
        graph::begin(graph, &frame);
        setup(graph);
        let status = graph::compile(graph, &mut frame, &mut gpu.context, device);
        assert_eq!(status, Status::Ok, "{:?}", graph.error());
        assert_eq!(graph.order().count(), MAX_PASSES);
        assert_eq!(graph.culled_count(), 0);
        gpu.context.collect(device, KEEP_FRAMES);
        device.frame_end().unwrap();
        // the device's log grows by its own design; this test counts the graph's
        device.take_log();
    };

    // warm: the first frame takes its textures and the layers' views (the null device's records allocate)
    one_frame(&mut graph, &mut device);
    let mut steady = 0;
    for _ in 0..20 {
        steady += allocations(|| one_frame(&mut graph, &mut device));
    }
    assert_eq!(steady, 0, "a steady frame of 256 passes");
}
