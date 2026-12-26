//! The frame graph's lifetimes allocate nothing once reserved (task D1): a steady frame that swaps a history, keeps a
//! persistent texture, culls a pass, lends one frame texture to another, orders passes by kind, phase and `after`,
//! and declares storage, copy and resolve accesses touches no heap, nor does the frame that culls a pass it ran
//! before and gives its texture back. The binary counts its own thread's allocations, as
//! `graph_allocations.rs` does. One test in the file.

mod graph_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use graph_host::Host;
use render_core::gpu::KEEP_FRAMES;
use render_core::graph::{GraphState, PassKind, PassWork, Phase, Size, TextureDecl};
use render_device::{ColorLoad, Device, TextureFormat};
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

const COLOUR: TextureDecl = TextureDecl::surface(TextureFormat::Rgba16Float);

/// Two blurs lending each other textures, a history resolved, a persistent cache drawn over, and `debug` (read by
/// nobody when `debug_read` is false: culled).
fn setup(graph: &mut GraphState, debug_read: bool) {
    graph
        .add_pass("a")
        .create("a", COLOUR)
        .colour("a", ColorLoad::Clear([0.0; 4]), true);
    graph
        .add_pass("b")
        .create("b", COLOUR)
        .sample("a")
        .colour("b", ColorLoad::Clear([0.0; 4]), true);
    graph
        .add_pass("c")
        .create("c", COLOUR)
        .sample("b")
        .colour("c", ColorLoad::Clear([0.0; 4]), true);
    graph
        .add_pass("taa")
        .kind(PassKind::Taa)
        .create("history", COLOUR.history())
        .sample("c")
        .sample("history")
        .colour("history", ColorLoad::Clear([0.0; 4]), true);
    // a compute pass, a copy and a resolve, ordered by phase and `after`
    graph
        .add_pass("glow")
        .phase(Phase::Post)
        .after("copy")
        .work(PassWork::Compute)
        .create("glow", TextureDecl::new(TextureFormat::Rgba16Float, Size::InternalScaled(0.5)))
        .sample("history")
        .storage_write("glow");
    graph
        .add_pass("copy")
        .phase(Phase::Post)
        .work(PassWork::Copy)
        .create("copy", TextureDecl::new(TextureFormat::Rgba16Float, Size::Like("history")))
        .copy_from("history")
        .copy_to("copy");
    graph
        .add_pass("msaa")
        .phase(Phase::Post)
        .create("msaa", COLOUR.samples(4))
        .create("resolved", COLOUR)
        .sample("glow")
        .sample("copy")
        .colour("msaa", ColorLoad::Clear([0.0; 4]), false)
        .resolve("msaa", "resolved");
    graph
        .add_pass("cache")
        .create(
            "cache",
            TextureDecl::fixed(TextureFormat::Rgba8Unorm, 16, 16).persistent(),
        )
        .colour("cache", ColorLoad::Load, true);
    graph
        .add_pass("debug")
        .create("debug", TextureDecl::surface(TextureFormat::Rgba8Unorm))
        .sample("history")
        .colour("debug", ColorLoad::Clear([0.0; 4]), true);
    let mut present = graph.add_pass("present");
    present.phase(Phase::Ui).sample("history").sample("resolved");
    if debug_read {
        present.sample("debug");
    }
}

#[test]
fn history_culling_and_aliasing_allocate_nothing_in_a_steady_frame() {
    let mut host = Host::new(1280, 720);
    let mut device = NullDevice::new();
    // the graph's half of a frame and each running pass's targets read; no render pass is begun, as the null
    // device's log grows by its own design and this test counts the graph's
    let one_frame = |host: &mut Host, device: &mut NullDevice, debug_read: bool| {
        let (status, ()) = host.compile(device, |graph| setup(graph, debug_read));
        assert!(status.is_ok());
        assert_eq!(host.graph.culled_count(), u32::from(!debug_read));
        let mut views = 0;
        for (pass, _) in host.graph.order() {
            let targets = host.graph.targets(pass).unwrap();
            views += targets.colour.len() + targets.reads.len() + targets.bound.len();
        }
        assert_eq!(views, if debug_read { 22 } else { 19 });
        host.gpu.context.collect(device, KEEP_FRAMES);
        device.frame_end().unwrap();
        device.take_log();
    };
    // warm: the first frame takes its textures (the null device's records allocate)
    one_frame(&mut host, &mut device, true);
    assert_eq!(
        host.graph.texture("a").unwrap(),
        host.graph.texture("c").unwrap(),
        "the frame lends `a`'s texture to `c`"
    );
    let mut steady = 0;
    for _ in 0..100 {
        steady += allocations(|| one_frame(&mut host, &mut device, true));
    }
    assert_eq!(steady, 0, "a steady frame");
    assert!(host.graph.history_valid("history"));

    // `debug` culled: its texture given back, then destroyed after the keep-frames
    let mut culled = 0;
    for _ in 0..=KEEP_FRAMES + 1 {
        culled += allocations(|| one_frame(&mut host, &mut device, false));
    }
    assert_eq!(culled, 0, "frames that cull a pass and give its texture back");
}
