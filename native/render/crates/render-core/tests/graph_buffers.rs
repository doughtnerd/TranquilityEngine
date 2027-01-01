//! Buffers as frame graph resources (task D1b; `core-frame.md` §3, the later milestones' needs: buffers for clustered
//! lights and GPU-driven data, indirect arguments): a pass declares a buffer it makes (`PassBuilder::create_buffer`,
//! its size a `BufferDecl` parameter), writes it (storage, an upload) and reads it (uniform, vertex, index, indirect);
//! the graph makes it from the GPU context's buffer pool with the usages its accesses need, keeps it across frames,
//! lends it within a frame, swaps a history buffer, keeps a persistent one, and makes each again on a new device. No
//! pass needs one yet: these passes on the null device stand for them.

mod graph_host;

use graph_host::Host;
use render_core::gpu::KEEP_FRAMES;
use render_core::graph::{
    Access, BufferDecl, GraphErrorKind, GraphState, PassId, PassWork, TextureDecl, BUFFER_FEATURE,
};
use render_core::Status;
use render_device::{buffer_usage, ColorLoad, TextureFormat};
use render_null::{MadeKind, NullDevice};

const ARGS: BufferDecl = BufferDecl::array(20, 64);

fn buffers_made(device: &NullDevice) -> usize {
    device.log().made_of(MadeKind::Buffer).count()
}

/// A compute pass writes `args` (indirect arguments and vertices); a raster pass draws with them into `picture`,
/// which a root samples.
fn gpu_driven(graph: &mut GraphState) -> (PassId, PassId) {
    let cull = graph
        .add_pass("cull")
        .work(PassWork::Compute)
        .create_buffer("args", ARGS)
        .storage_write("args")
        .id();
    let draw = graph
        .add_pass("draw")
        .create("picture", TextureDecl::surface(TextureFormat::Rgba8Unorm))
        .indirect("args")
        .vertex("args")
        .colour("picture", ColorLoad::Clear([0.0; 4]), true)
        .id();
    graph.add_pass("show").sample("picture");
    (cull, draw)
}

#[test]
fn a_buffer_a_pass_writes_and_a_later_pass_reads_is_made_with_the_usages_of_both() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (cull, draw) = host.frame(&mut device, gpu_driven);
    let buffer = host.graph.buffer("args").expect("made");
    let record = device.buffer(buffer.id).expect("alive");
    assert_eq!(record.size, 20 * 64);
    assert_eq!(
        record.usage,
        buffer_usage::STORAGE | buffer_usage::INDIRECT | buffer_usage::VERTEX
    );
    let label = format!("cull/{BUFFER_FEATURE}/args");
    assert!(device
        .log()
        .made_of(MadeKind::Buffer)
        .any(|made| made.label == label && made.id == buffer.id.0));
    let writer = host.graph.targets(cull).unwrap();
    assert_eq!(writer.buffers.len(), 1);
    assert_eq!(writer.buffers[0].access, Access::StorageWrite);
    assert_eq!(writer.buffers[0].size, 20 * 64);
    assert_eq!(writer.buffer("args"), Some(buffer));
    let reader = host.graph.targets(draw).unwrap();
    let accesses: Vec<_> = reader.buffers.iter().map(|used| used.access).collect();
    assert_eq!(accesses, [Access::Indirect, Access::Vertex]);
    assert!(reader.buffers.iter().all(|used| used.buffer == buffer));
    // a buffer is neither a read view nor bound as a texture
    assert!(reader.bound.is_empty() && reader.reads.is_empty());
    // the texture API answers nothing for a buffer, and the buffer API nothing for a texture
    assert!(host.graph.texture("args").is_none());
    assert!(host.graph.buffer("picture").is_none());
}

#[test]
fn a_steady_frame_makes_no_buffer_and_one_no_longer_declared_is_given_back() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, gpu_driven);
    let buffer = host.graph.buffer("args").unwrap();
    let made = buffers_made(&device);
    for _ in 0..3 {
        host.frame(&mut device, gpu_driven);
        assert_eq!(host.graph.buffer("args"), Some(buffer));
    }
    assert_eq!(buffers_made(&device), made, "a steady frame makes nothing");
    // undeclared: given back, and destroyed after the keep-frames
    for _ in 0..=KEEP_FRAMES + 1 {
        host.frame(&mut device, |graph| {
            graph
                .add_pass("draw")
                .create("picture", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                .colour("picture", ColorLoad::Clear([0.0; 4]), true);
            graph.add_pass("show").sample("picture");
        });
    }
    assert!(!device.buffer_alive(buffer.id));
}

#[test]
fn a_buffer_only_culled_passes_use_is_not_made() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (status, ()) = host.compile(&mut device, |graph| {
        graph
            .add_pass("unread")
            .work(PassWork::Compute)
            .create_buffer("lights", BufferDecl::new(256))
            .storage_write("lights");
        graph.add_pass("present");
    });
    assert_eq!(status, Status::Ok);
    assert!(host.graph.buffer("lights").is_none());
    assert_eq!(buffers_made(&device), 0);
}

#[test]
fn frame_buffers_of_one_size_whose_uses_do_not_overlap_share_one_buffer() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let decl = BufferDecl::new(1024);
    host.frame(&mut device, |graph| {
        // a written then read; then b written then read: one buffer serves both
        graph
            .add_pass("a")
            .work(PassWork::Compute)
            .create_buffer("a", decl)
            .storage_write("a");
        graph
            .add_pass("a_read")
            .work(PassWork::Compute)
            .create_buffer("c", BufferDecl::new(512))
            .storage_read("a")
            .storage_write("c");
        graph
            .add_pass("b")
            .work(PassWork::Compute)
            .create_buffer("b", decl)
            .storage_read("c")
            .storage_write("b");
        graph
            .add_pass("present")
            .work(PassWork::Compute)
            .storage_read("b");
    });
    let (a, b, c) = (
        host.graph.buffer("a").unwrap(),
        host.graph.buffer("b").unwrap(),
        host.graph.buffer("c").unwrap(),
    );
    assert_eq!(a, b, "b borrows a's buffer: their uses do not overlap");
    assert_ne!(a, c, "another size is another buffer");
    assert_eq!(buffers_made(&device), 2);
    // a steady frame lends it again and makes nothing
    let made = buffers_made(&device);
    host.frame(&mut device, |graph| {
        graph
            .add_pass("a")
            .work(PassWork::Compute)
            .create_buffer("a", decl)
            .storage_write("a");
        graph
            .add_pass("a_read")
            .work(PassWork::Compute)
            .create_buffer("c", BufferDecl::new(512))
            .storage_read("a")
            .storage_write("c");
        graph
            .add_pass("b")
            .work(PassWork::Compute)
            .create_buffer("b", decl)
            .storage_read("c")
            .storage_write("b");
        graph
            .add_pass("present")
            .work(PassWork::Compute)
            .storage_read("b");
    });
    assert_eq!(buffers_made(&device), made);
    assert_eq!(host.graph.buffer("a"), host.graph.buffer("b"));
}

#[test]
fn a_history_buffer_is_two_swapped_and_its_read_sees_the_frame_befores() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let decl = BufferDecl::new(4096).history();
    let setup = |graph: &mut GraphState| {
        // reads last frame's visibility while writing this frame's
        graph
            .add_pass("visibility")
            .work(PassWork::Compute)
            .create_buffer("visible", decl)
            .storage_read("visible")
            .storage_write("visible")
            .id()
    };
    let pass = host.frame(&mut device, setup);
    assert!(
        !host.graph.history_valid("visible"),
        "nothing before the first frame"
    );
    let first = host.graph.buffer("visible").unwrap();
    let pass_targets = host.graph.targets(pass).unwrap();
    let read = pass_targets.buffers[0];
    assert_eq!(read.access, Access::StorageRead);
    assert_eq!(read.buffer, host.graph.previous_buffer("visible").unwrap());
    assert_ne!(read.buffer, first, "the read is of the other buffer");
    assert_eq!(buffers_made(&device), 2);

    host.frame(&mut device, setup);
    assert!(host.graph.history_valid("visible"));
    assert_eq!(
        host.graph.previous_buffer("visible"),
        Some(first),
        "what the first frame wrote is what the second reads"
    );
    assert_eq!(buffers_made(&device), 2, "swapped, not made again");
}

#[test]
fn a_persistent_buffer_keeps_its_buffer_and_a_new_device_makes_it_again() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let setup = |graph: &mut GraphState| {
        graph
            .add_pass("upload")
            .create_buffer("cache", BufferDecl::new(64).persistent())
            .upload("cache");
    };
    host.frame(&mut device, setup);
    let cache = host.graph.buffer("cache").unwrap();
    assert_ne!(
        device.buffer(cache.id).unwrap().usage & buffer_usage::COPY_DST,
        0
    );
    assert!(!host.graph.history_valid("cache"));
    host.frame(&mut device, setup);
    assert!(
        host.graph.history_valid("cache"),
        "written by the frame before"
    );
    assert_eq!(host.graph.buffer("cache"), Some(cache));

    let mut new = NullDevice::new();
    host.frame(&mut new, setup);
    let again = host.graph.buffer("cache").unwrap();
    assert!(new.buffer_alive(again.id), "made on the new device");
    assert_eq!(buffers_made(&new), 1);
    assert!(
        !host.graph.history_valid("cache"),
        "nothing to read on a new device"
    );
}

/// An object's uses are fixed when it is made: what a later frame's pass does with a persistent one must not make it
/// anew, empty, under the pass that fills it.
#[test]
fn a_persistent_buffer_read_another_way_by_a_pass_that_joins_later_keeps_its_buffer() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let fill = |graph: &mut GraphState| {
        graph
            .add_pass("fill")
            .work(PassWork::Compute)
            .create_buffer("kept", BufferDecl::new(64).persistent())
            .storage_write("kept");
    };
    host.frame(&mut device, fill);
    let kept = host.graph.buffer("kept").unwrap();
    let joining = [
        (Access::Readback, PassWork::Compute),
        (Access::Indirect, PassWork::Compute),
        (Access::StorageRead, PassWork::Compute),
    ];
    for (joins, work) in joining {
        host.frame(&mut device, |graph: &mut GraphState| {
            fill(graph);
            graph.add_pass("joins").work(work).access("kept", joins);
        });
        assert_eq!(host.graph.buffer("kept"), Some(kept), "{joins:?}");
        assert!(host.graph.history_valid("kept"), "{joins:?}");
    }
    assert_eq!(buffers_made(&device), 1);
}

#[test]
fn a_buffer_used_as_a_texture_a_texture_as_a_buffer_or_a_buffer_ill_declared_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 7] = [
        (
            "a buffer sampled",
            |graph| {
                graph
                    .add_pass("p")
                    .create_buffer("b", BufferDecl::new(16))
                    .upload("b");
                graph.add_pass("q").sample("b");
            },
            GraphErrorKind::WrongResourceKind,
        ),
        (
            "a texture read as a uniform",
            |graph| {
                graph
                    .add_pass("p")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                    .colour("t", ColorLoad::Clear([0.0; 4]), true);
                graph.add_pass("q").uniform("t");
            },
            GraphErrorKind::WrongResourceKind,
        ),
        (
            // (a buffer copied into a buffer was this case until the device had a buffer copy: CM3's seam S0b,
            // `graph_compute.rs`)
            "a texture read back",
            |graph| {
                graph
                    .add_pass("p")
                    .create("t", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                    .colour("t", ColorLoad::Clear([0.0; 4]), true);
                graph.add_pass("q").work(PassWork::Copy).readback("t");
            },
            GraphErrorKind::WrongResourceKind,
        ),
        (
            "a buffer of no bytes",
            |graph| {
                graph
                    .add_pass("p")
                    .create_buffer("b", BufferDecl::new(0))
                    .upload("b");
            },
            GraphErrorKind::BadDescription,
        ),
        (
            "a uniform read nothing wrote",
            |graph| {
                graph
                    .add_pass("p")
                    .create_buffer("b", BufferDecl::new(16))
                    .uniform("b");
            },
            GraphErrorKind::ReadBeforeWrite,
        ),
        (
            "vertices in a compute pass",
            |graph| {
                graph
                    .add_pass("p")
                    .create_buffer("b", BufferDecl::new(16))
                    .upload("b");
                graph.add_pass("q").work(PassWork::Compute).vertex("b");
            },
            GraphErrorKind::WrongAccessForWork,
        ),
        (
            "a texture's size like a buffer's",
            |graph| {
                graph
                    .add_pass("p")
                    .create_buffer("b", BufferDecl::new(16))
                    .create(
                        "t",
                        TextureDecl::new(
                            TextureFormat::Rgba8Unorm,
                            render_core::graph::Size::Like("b"),
                        ),
                    )
                    .upload("b")
                    .colour("t", ColorLoad::Clear([0.0; 4]), true);
            },
            GraphErrorKind::WrongResourceKind,
        ),
    ];
    for (case, setup, kind) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, kind, "{case}");
    }
}
