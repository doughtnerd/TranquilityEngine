//! Compute passes, indirect draws, buffer copies and readbacks through the frame graph (CM3, seam S0b), on the null
//! device, with passes that stand for the kinds that will use them (no kind's logic is here: the kernel is one line
//! and the null device runs no shader):
//!
//! - a compute pass writes a buffer a later render pass draws from indirectly: the graph orders the two, makes the
//!   buffer with the usages of both, culls the kernel when nothing reads what the draw draws, and lends the buffer to
//!   a second pair whose uses come after;
//! - an indirect draw is one draw call, and its triangles are the ones its pass states (`passes::Drawn`);
//! - a copy pass copies bytes between two buffers, at the submit;
//! - a readback asked for in one frame is answered in a later one, and one whose buffer the graph gave back and the
//!   pool destroyed is dropped;
//! - a frame declares 64, 65 and 256 resources (the cull's set of resources was the bits of one `u64`), and the 257th
//!   is refused.

mod graph_host;

use std::collections::HashSet;

use graph_host::Host;
use render_core::gpu::KEEP_FRAMES;
use render_core::graph::{
    self, BufferDecl, BufferRange, GraphErrorKind, GraphState, PassId, PassWork, TextureDecl,
    MAX_RESOURCES,
};
use render_core::passes::{self, Drawn};
use render_core::Status;
use render_device::readback::READBACK_KEEP_FRAMES;
use render_device::{
    buffer_usage, shader_stage, BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindGroupLayoutId, BindingResource, BindingType, BufferCopy, BufferId,
    ColorLoad, ColorTarget, ComputeCommand, ComputePassDesc, ComputePipelineDesc,
    ComputePipelineId, CullMode, Device, DeviceError, FrontFace, PassCommand, PipelineId,
    PipelineState, ReadbackState, RenderPassDesc, RenderPipelineDesc, ShaderDesc, TextureFormat,
    Topology, DRAW_INDIRECT_BYTES,
};
use render_null::{MadeKind, NullDevice, READBACK_LATENCY};

/// The indirect arguments of 64 draws.
const ARGS: BufferDecl = BufferDecl::array(DRAW_INDIRECT_BYTES, 64);

fn buffers_made(device: &NullDevice) -> usize {
    device.log().made_of(MadeKind::Buffer).count()
}

/// What a kind's passes would keep across frames: a kernel, the layout of its one storage buffer, and a pipeline that
/// draws into an `Rgba8Unorm` target. Both pipelines are ready.
struct Kit {
    kernel: ComputePipelineId,
    layout: BindGroupLayoutId,
    draw: PipelineId,
}

impl Kit {
    fn new(device: &mut NullDevice) -> Self {
        let layout = device
            .bind_group_layout_create(&BindGroupLayoutDesc {
                label: "cull/args",
                entries: &[BindGroupLayoutEntry {
                    binding: 0,
                    visibility: shader_stage::COMPUTE,
                    ty: BindingType::StorageBuffer {
                        read_only: false,
                        dynamic_offset: false,
                        min_size: 0,
                    },
                }],
            })
            .unwrap();
        let module = device
            .shader_create(&ShaderDesc {
                label: "cull",
                wgsl: "@compute @workgroup_size(64) fn main() {}",
            })
            .unwrap();
        let kernel = device
            .compute_pipeline_request(&ComputePipelineDesc {
                label: "cull/kernel/args",
                shader: module,
                entry: "main",
                layouts: &[layout],
            })
            .unwrap();
        let shader = device
            .shader_create(&ShaderDesc {
                label: "draw",
                wgsl: "// draw",
            })
            .unwrap();
        let draw = device
            .render_pipeline_request(&RenderPipelineDesc {
                label: "draw/opaque/args",
                shader,
                vertex_entry: "vs",
                fragment_entry: Some("fs"),
                layouts: &[],
                vertex_buffers: &[],
                topology: Topology::TriangleList,
                cull: CullMode::Back,
                front_face: FrontFace::Ccw,
                depth: None,
                color_targets: &[ColorTarget {
                    format: TextureFormat::Rgba8Unorm,
                    blend: None,
                    write_mask: 0xf,
                }],
                samples: 1,
            })
            .unwrap();
        device.poll();
        assert_eq!(device.compute_pipeline_state(kernel), PipelineState::Ready);
        assert_eq!(device.render_pipeline_state(draw), PipelineState::Ready);
        Kit {
            kernel,
            layout,
            draw,
        }
    }

    /// The kernel's group over `buffer`.
    fn group(&self, device: &mut NullDevice, buffer: BufferId) -> BindGroupId {
        device
            .bind_group_create(&BindGroupDesc {
                label: "cull/args",
                layout: self.layout,
                entries: &[BindGroupEntry {
                    binding: 0,
                    resource: BindingResource::Buffer {
                        buffer,
                        offset: 0,
                        size: 0,
                    },
                }],
            })
            .unwrap()
    }
}

/// Runs the frame's passes in the graph's order, as a kind's `execute` would: a compute pass dispatches the kernel
/// over the first buffer it writes; a pass with an attachment draws once, indirectly, from the first buffer it reads
/// as indirect arguments, and states `stated` triangles for it; a copy pass copies. Each in an encoder of its own,
/// submitted at its place. Then the context's collect and the device's frame end.
fn execute(host: &mut Host, device: &mut NullDevice, kit: &Kit, stated: u32) -> Drawn {
    let mut drawn = Drawn::default();
    let order: Vec<(PassId, &'static str)> = host.graph.order().collect();
    for (pass, name) in order {
        let targets = host.graph.targets(pass).unwrap();
        let encoder = device.encoder_begin(name).unwrap();
        match targets.work {
            PassWork::Compute => {
                let written = targets.buffers[0].buffer.id;
                let group = kit.group(device, written);
                passes::compute_pass(
                    device,
                    &mut drawn,
                    encoder,
                    &ComputePassDesc {
                        label: name,
                        timestamp: None,
                    },
                    &[
                        ComputeCommand::SetPipeline(kit.kernel),
                        ComputeCommand::SetBindGroup {
                            index: 0,
                            group,
                            offset_first: 0,
                            offset_count: 0,
                        },
                        ComputeCommand::Dispatch { x: 1, y: 1, z: 1 },
                    ],
                    &[],
                )
                .unwrap();
            }
            PassWork::Copy => {
                graph::copy(&host.graph, pass, device, encoder).unwrap();
            }
            _ if !targets.colour.is_empty() => {
                let args = targets
                    .buffers
                    .iter()
                    .find(|used| used.access == graph::Access::Indirect)
                    .map(|used| used.buffer.id);
                let mut commands = vec![PassCommand::SetPipeline(kit.draw)];
                commands.extend(args.map(|buffer| PassCommand::DrawIndirect { buffer, offset: 0 }));
                passes::render_pass(
                    device,
                    &mut drawn,
                    encoder,
                    &RenderPassDesc {
                        label: name,
                        color: targets.colour,
                        depth: None,
                        timestamp: None,
                    },
                    &commands,
                    &[],
                )
                .unwrap();
                if args.is_some() {
                    drawn.indirect(stated);
                }
            }
            _ => {}
        }
        device.submit(encoder).unwrap();
    }
    host.gpu.context.collect(device, KEEP_FRAMES);
    device.frame_end().unwrap();
    drawn
}

/// A kernel writes `args`; a render pass draws from them, indirectly, into `picture`; `show` (a root) samples it.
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
        .colour("picture", ColorLoad::Clear([0.0; 4]), true)
        .id();
    graph.add_pass("show").sample("picture");
    (cull, draw)
}

#[test]
fn a_compute_pass_writes_the_buffer_a_later_render_pass_draws_from_in_that_order() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let kit = Kit::new(&mut device);
    let (status, (cull, draw)) = host.compile(&mut device, gpu_driven);
    assert_eq!(status, Status::Ok, "{:?}", host.graph.error());
    let names: Vec<&str> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(names, ["cull", "draw", "show"]);
    // one buffer, with the usages of the kernel's write and the draw's read, the same in both passes
    let args = host.graph.buffer("args").expect("made");
    assert_eq!(
        device.buffer(args.id).expect("alive").usage,
        buffer_usage::STORAGE | buffer_usage::INDIRECT
    );
    assert_eq!(host.graph.targets(cull).unwrap().buffer("args"), Some(args));
    assert_eq!(host.graph.targets(draw).unwrap().buffer("args"), Some(args));
    assert_eq!(buffers_made(&device), 1);

    execute(&mut host, &mut device, &kit, 0);
    let log = device.log();
    // the kernel ran before the draw: no render pass was recorded when the compute pass was, and the draw reads its
    // arguments from the buffer the kernel's group binds
    assert_eq!(log.computes.len(), 1);
    assert_eq!(log.computes[0].label, "cull");
    assert_eq!(log.computes[0].passes, 0);
    assert!(log.computes[0].submitted);
    let dispatch = &log.computes[0].dispatches[0];
    assert_eq!(dispatch.pipeline, kit.kernel);
    assert_eq!(dispatch.groups, [1, 1, 1]);
    assert_eq!(log.passes.len(), 1);
    assert_eq!(log.passes[0].label, "draw");
    assert_eq!(log.passes[0].draws[0].indirect, Some((args.id, 0)));

    // a steady frame makes nothing and keeps the buffer
    let made = device.log().made.len();
    frame_with(&mut host, &mut device, &kit, gpu_driven);
    assert_eq!(host.graph.buffer("args"), Some(args));
    // (the kernel's group is made again each frame by this test's `execute`, as nothing here caches it)
    let new: Vec<_> = device.log().made[made..]
        .iter()
        .filter(|made| made.kind != MadeKind::BindGroup)
        .collect();
    assert!(new.is_empty(), "{new:?}");

    // frames that no longer declare it: given back, then destroyed after the pool's keep-frames
    for _ in 0..=KEEP_FRAMES + 1 {
        frame_with(&mut host, &mut device, &kit, |graph| {
            graph.add_pass("show");
        });
    }
    assert!(device.buffer(args.id).is_none());
}

#[test]
fn a_kernel_whose_buffer_nothing_draws_from_is_culled_and_a_draw_before_its_kernel_is_refused() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    // nothing reads what the draw draws: neither it nor the kernel that feeds it runs, and no buffer is made
    let (status, (cull, draw)) = host.compile(&mut device, |graph| {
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
            .colour("picture", ColorLoad::Clear([0.0; 4]), true)
            .id();
        graph.add_pass("show");
        (cull, draw)
    });
    assert_eq!(status, Status::Ok);
    assert!(host.graph.culled(cull) && host.graph.culled(draw));
    assert!(host.graph.buffer("args").is_none());
    assert_eq!(buffers_made(&device), 0);

    // indirect arguments no earlier pass wrote
    let (status, ()) = host.compile(&mut device, |graph| {
        graph
            .add_pass("draw")
            .create_buffer("args", ARGS)
            .create("picture", TextureDecl::surface(TextureFormat::Rgba8Unorm))
            .indirect("args")
            .colour("picture", ColorLoad::Clear([0.0; 4]), true);
        graph
            .add_pass("cull")
            .work(PassWork::Compute)
            .storage_write("args");
        graph.add_pass("show").sample("picture");
    });
    assert_eq!(status, Status::BadArgument);
    let error = host.graph.error().unwrap();
    assert_eq!(error.kind, GraphErrorKind::ReadBeforeWrite);
    assert_eq!((error.pass, error.resource), ("draw", "args"));
}

#[test]
fn a_frame_buffer_lives_from_its_kernel_to_its_last_draw_and_is_then_lent_to_the_next() {
    // two kernels, each feeding its own draw: the second pair's buffer is the first's, whose uses ended
    fn pairs(graph: &mut GraphState, overlap: bool) {
        graph
            .add_pass("cull")
            .work(PassWork::Compute)
            .create_buffer("args", ARGS)
            .storage_write("args");
        graph
            .add_pass("draw")
            .create("picture", TextureDecl::surface(TextureFormat::Rgba8Unorm))
            .indirect("args")
            .colour("picture", ColorLoad::Clear([0.0; 4]), true);
        graph
            .add_pass("cull_more")
            .work(PassWork::Compute)
            .create_buffer("more_args", ARGS)
            .storage_write("more_args");
        {
            let mut draw = graph.add_pass("draw_more");
            draw.indirect("more_args")
                .colour("picture", ColorLoad::Load, true);
            if overlap {
                // the first pair's arguments are still read here: the two buffers are both in use
                draw.uniform("args");
            }
        }
        graph.add_pass("show").sample("picture");
    }
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let kit = Kit::new(&mut device);
    frame_with(&mut host, &mut device, &kit, |graph| pairs(graph, false));
    assert_eq!(buffers_made(&device), 1);
    assert_eq!(
        host.graph.buffer("args").unwrap().id,
        host.graph.buffer("more_args").unwrap().id
    );
    // each kernel ran before its own draw, the second after the first's draw
    let log = device.log();
    let at: Vec<usize> = log.computes.iter().map(|compute| compute.passes).collect();
    assert_eq!(at, [0, 1]);

    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let kit = Kit::new(&mut device);
    frame_with(&mut host, &mut device, &kit, |graph| pairs(graph, true));
    assert_eq!(buffers_made(&device), 2);
    assert_ne!(
        host.graph.buffer("args").unwrap().id,
        host.graph.buffer("more_args").unwrap().id
    );
}

#[test]
fn an_indirect_draw_is_one_draw_call_and_its_triangles_are_the_ones_its_pass_states() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let kit = Kit::new(&mut device);
    let (status, (_, draw)) = host.compile(&mut device, gpu_driven);
    assert_eq!(status, Status::Ok);
    let drawn = execute(&mut host, &mut device, &kit, 1234);
    assert_eq!(
        drawn,
        Drawn {
            calls: 1,
            triangles: 1234,
            indirect_calls: 1,
            dispatches: 1,
        }
    );
    assert_eq!(device.log().indirect_draw_count(), 1);
    assert_eq!(device.log().dispatch_count(), 1);

    // beside direct draws: each indirect draw one more call, the direct draws' triangles their own
    let mut drawn = Drawn::default();
    let args = BufferId(7);
    drawn.add(&[
        PassCommand::SetPipeline(kit.draw),
        PassCommand::Draw {
            vertex_count: 6,
            instance_count: 10,
            first_vertex: 0,
            first_instance: 0,
        },
        PassCommand::DrawIndirect {
            buffer: args,
            offset: 0,
        },
        PassCommand::DrawIndexedIndirect {
            buffer: args,
            offset: 20,
        },
    ]);
    assert_eq!(
        (drawn.calls, drawn.indirect_calls, drawn.triangles),
        (3, 2, 20)
    );
    drawn.indirect(u32::MAX);
    assert_eq!(drawn.triangles, u32::MAX);

    // a pass the device refuses counts nothing: indirect arguments from a buffer that is not one
    let (status, _) = host.compile(&mut device, gpu_driven);
    assert_eq!(status, Status::Ok);
    let targets = host.graph.targets(draw).unwrap();
    let not_args = device
        .buffer_create(&render_device::BufferDesc {
            label: "not/indirect/args",
            size: 64,
            usage: buffer_usage::STORAGE,
        })
        .unwrap();
    let encoder = device.encoder_begin("draw").unwrap();
    let mut drawn = Drawn::default();
    let refused = passes::render_pass(
        &mut device,
        &mut drawn,
        encoder,
        &RenderPassDesc {
            label: "draw",
            color: targets.colour,
            depth: None,
            timestamp: None,
        },
        &[
            PassCommand::SetPipeline(kit.draw),
            PassCommand::DrawIndirect {
                buffer: not_args,
                offset: 0,
            },
        ],
        &[],
    );
    assert_eq!(refused, Err(DeviceError::BadDescriptor));
    assert_eq!(drawn, Drawn::default());
}

/// `source` is uploaded; a copy pass copies bytes 8..24 of it to byte 4 of `kept`, a persistent buffer; a later pass
/// reads `kept` back.
fn copied(graph: &mut GraphState) -> (PassId, PassId) {
    graph
        .add_pass("fill")
        .create_buffer("source", BufferDecl::new(32))
        .upload("source");
    let save = graph
        .add_pass("save")
        .work(PassWork::Copy)
        .create_buffer("kept", BufferDecl::new(24).persistent())
        .copy_buffer("source", BufferRange::new(8, 16), "kept", 4)
        .id();
    let read = graph
        .add_pass("read")
        .work(PassWork::Copy)
        .readback("kept")
        .id();
    (save, read)
}

const SOURCE: [u8; 32] = {
    let mut bytes = [0; 32];
    let mut at = 0;
    while at < 32 {
        bytes[at] = at as u8 + 1;
        at += 1;
    }
    bytes
};

/// One frame of [`copied`]: the upload, the copy pass, and the readback asked for under `channel`. The readback's
/// id.
fn copy_frame(
    host: &mut Host,
    device: &mut NullDevice,
    channel: u32,
    frame: u32,
) -> render_device::ReadbackId {
    let (status, (save, read)) = host.compile(device, copied);
    assert_eq!(status, Status::Ok, "{:?}", host.graph.error());
    let source = host.graph.buffer("source").unwrap();
    device.buffer_write(source.id, 0, &SOURCE).unwrap();
    let encoder = device.encoder_begin("save").unwrap();
    assert_eq!(graph::copy(&host.graph, save, device, encoder), Ok(1));
    device.submit(encoder).unwrap();
    let encoder = device.encoder_begin("read").unwrap();
    let asked = graph::readback(&host.graph, read, "kept", device, encoder, channel, frame)
        .unwrap()
        .expect("the pass reads `kept` back");
    // a name the pass does not read back asks for nothing
    assert_eq!(
        graph::readback(&host.graph, read, "source", device, encoder, channel, frame),
        Ok(None)
    );
    device.submit(encoder).unwrap();
    host.gpu.context.collect(device, KEEP_FRAMES);
    device.frame_end().unwrap();
    asked
}

#[test]
fn a_copy_pass_copies_a_buffers_bytes_into_another_at_the_submit() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (status, (save, _)) = host.compile(&mut device, copied);
    assert_eq!(status, Status::Ok, "{:?}", host.graph.error());
    // the graph added the copy's usages (and the readback's, and the upload's)
    let source = host.graph.buffer("source").unwrap();
    let kept = host.graph.buffer("kept").unwrap();
    let usage = |device: &NullDevice, buffer: BufferId| device.buffer(buffer).unwrap().usage;
    assert_eq!(
        usage(&device, source.id),
        buffer_usage::COPY_DST | buffer_usage::COPY_SRC
    );
    // (a persistent buffer has more, for passes that join later)
    let copied_and_read = buffer_usage::COPY_DST | buffer_usage::COPY_SRC;
    assert_eq!(usage(&device, kept.id) & copied_and_read, copied_and_read);
    let copies: Vec<BufferCopy> = host.graph.targets(save).unwrap().buffer_copies().collect();
    assert_eq!(
        copies,
        [BufferCopy {
            source: source.id,
            source_offset: 8,
            destination: kept.id,
            destination_offset: 4,
            size: 16,
        }]
    );

    device.buffer_write(source.id, 0, &SOURCE).unwrap();
    let encoder = device.encoder_begin("save").unwrap();
    assert_eq!(graph::copy(&host.graph, save, &mut device, encoder), Ok(1));
    // recorded, not run: the bytes move when the encoder is submitted
    assert_eq!(device.buffer_bytes(kept.id).unwrap(), &[0; 24]);
    device.submit(encoder).unwrap();
    let mut expected = [0u8; 24];
    expected[4..20].copy_from_slice(&SOURCE[8..24]);
    assert_eq!(device.buffer_bytes(kept.id).unwrap(), &expected);
    assert_eq!(device.log().buffer_copies.len(), 1);
    assert_eq!(device.log().buffer_copies[0].copy, copies[0]);
}

#[test]
fn a_buffer_copy_that_does_not_fit_is_a_declaration_error() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup, GraphErrorKind); 6] = [
        (
            "more bytes than the destination has from its offset",
            |graph| {
                graph
                    .add_pass("fill")
                    .create_buffer("a", BufferDecl::new(32))
                    .upload("a");
                graph
                    .add_pass("save")
                    .work(PassWork::Copy)
                    .create_buffer("b", BufferDecl::new(16).persistent())
                    .copy_buffer("a", BufferRange::WHOLE, "b", 0);
            },
            GraphErrorKind::BadCopy,
        ),
        (
            "a range past the source's end",
            |graph| {
                graph
                    .add_pass("fill")
                    .create_buffer("a", BufferDecl::new(32))
                    .upload("a");
                graph
                    .add_pass("save")
                    .work(PassWork::Copy)
                    .create_buffer("b", BufferDecl::new(64).persistent())
                    .copy_buffer("a", BufferRange::new(24, 16), "b", 0);
            },
            GraphErrorKind::BadSubresource,
        ),
        (
            "an offset off a 4-byte boundary",
            |graph| {
                graph
                    .add_pass("fill")
                    .create_buffer("a", BufferDecl::new(32))
                    .upload("a");
                graph
                    .add_pass("save")
                    .work(PassWork::Copy)
                    .create_buffer("b", BufferDecl::new(64).persistent())
                    .copy_buffer("a", BufferRange::new(0, 16), "b", 2);
            },
            GraphErrorKind::BadSubresource,
        ),
        (
            "a buffer into itself",
            |graph| {
                graph
                    .add_pass("fill")
                    .create_buffer("a", BufferDecl::new(32).persistent())
                    .upload("a");
                graph.add_pass("save").work(PassWork::Copy).copy_buffer(
                    "a",
                    BufferRange::new(0, 8),
                    "a",
                    16,
                );
            },
            GraphErrorKind::BadCopy,
        ),
        (
            "a buffer into a texture",
            |graph| {
                graph
                    .add_pass("fill")
                    .create_buffer("a", BufferDecl::new(32))
                    .upload("a");
                graph
                    .add_pass("save")
                    .work(PassWork::Copy)
                    .create(
                        "t",
                        TextureDecl::fixed(TextureFormat::Rgba8Unorm, 4, 4).persistent(),
                    )
                    .copy_from("a")
                    .copy_to("t");
            },
            GraphErrorKind::BadCopy,
        ),
        (
            "a buffer copy in a compute pass",
            |graph| {
                graph
                    .add_pass("fill")
                    .create_buffer("a", BufferDecl::new(32))
                    .upload("a");
                graph
                    .add_pass("save")
                    .work(PassWork::Compute)
                    .create_buffer("b", BufferDecl::new(32).persistent())
                    .copy_buffer("a", BufferRange::WHOLE, "b", 0);
            },
            GraphErrorKind::WrongAccessForWork,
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

#[test]
fn a_readback_asked_for_in_one_frame_is_answered_in_a_later_one_with_the_bytes_of_that_frame() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    // frame 7: asked for, and not answered in it (the frame's poll came before its passes; nothing waits)
    device.poll();
    let asked = copy_frame(&mut host, &mut device, 3, 7);
    assert_eq!(device.readback_state(asked), ReadbackState::Pending);
    assert_eq!(device.readback_next(), None);
    let mut out = [0u8; 24];
    assert_eq!(
        device.readback_take(asked, &mut out),
        Err(DeviceError::BadHandle)
    );
    // the frames after: each begins with the device's poll; the answer is there after the device's latency
    let mut frames = 0;
    while device.readback_next().is_none() {
        frames += 1;
        assert!(frames <= READBACK_LATENCY, "answered within the latency");
        device.poll();
        host.frame(&mut device, |graph| {
            graph.add_pass("show");
        });
    }
    assert!(frames >= 1, "never in the frame that asked");
    let answer = device.readback_next().expect("answered");
    assert_eq!(
        (answer.id, answer.channel, answer.frame, answer.size),
        (asked, 3, 7, 24)
    );
    assert_eq!(device.readback_take(asked, &mut out), Ok(24));
    let mut expected = [0u8; 24];
    expected[4..20].copy_from_slice(&SOURCE[8..24]);
    assert_eq!(out, expected);
    // taken once
    assert_eq!(device.readback_state(asked), ReadbackState::Gone);
    assert_eq!(device.readback_next(), None);
    assert_eq!(device.readbacks_dropped(), 0);
}

#[test]
fn a_readback_is_dropped_when_the_graph_gives_its_buffer_back_and_the_pool_destroys_it() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    device.poll();
    let asked = copy_frame(&mut host, &mut device, 3, 1);
    let kept = host.graph.buffer("kept").unwrap();
    // the frames after no longer declare the buffer, and nobody takes the answer: the pool destroys the buffer
    // after its keep-frames, well before the device would give the readback up for age
    assert!(KEEP_FRAMES + 2 < READBACK_KEEP_FRAMES);
    let mut frames = 0;
    while device.buffer(kept.id).is_some() {
        frames += 1;
        assert!(frames <= KEEP_FRAMES + 2, "destroyed after the keep-frames");
        device.poll();
        host.frame(&mut device, |graph| {
            graph.add_pass("show");
        });
    }
    assert_eq!(device.readback_state(asked), ReadbackState::Gone);
    assert_eq!(device.readback_next(), None);
    assert_eq!(device.readbacks_dropped(), 1);
    let mut out = [0u8; 24];
    assert_eq!(
        device.readback_take(asked, &mut out),
        Err(DeviceError::BadHandle)
    );
}

/// `count` distinct names that live as long as the test's process.
fn names(prefix: &str, count: usize) -> Vec<&'static str> {
    (0..count)
        .map(|at| &*Box::leak(format!("{prefix}{at}").into_boxed_str()))
        .collect()
}

/// A frame of `count` resources in which the first and the last decide what runs: `first` writes resource 0, which
/// nothing reads; `fill` creates the ones between; `last` writes the last, which `show` (a root) samples.
fn chain(graph: &mut GraphState, names: &[&'static str]) -> (PassId, PassId) {
    let small = TextureDecl::fixed(TextureFormat::Rgba8Unorm, 4, 4);
    let (head, rest) = names.split_first().unwrap();
    let (tail, between) = rest.split_last().unwrap();
    let first = graph
        .add_pass("first")
        .create(head, small)
        .colour(head, ColorLoad::Clear([0.0; 4]), true)
        .id();
    let mut fill = graph.add_pass("fill");
    for name in between {
        fill.create(name, small);
    }
    let last = graph
        .add_pass("last")
        .create(tail, small)
        .colour(tail, ColorLoad::Clear([0.0; 4]), true)
        .id();
    graph.add_pass("show").sample(tail);
    (first, last)
}

#[test]
fn a_frame_declares_64_65_and_512_resources_and_the_cull_tells_the_first_from_the_65th() {
    // (CM4: 256 before the kernel modules, 448 before each target set had its fog)
    assert_eq!(MAX_RESOURCES, 512);
    for count in [64, 65, MAX_RESOURCES] {
        let names = names("r", count);
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, (first, last)) = host.compile(&mut device, |graph| chain(graph, &names));
        assert_eq!(status, Status::Ok, "{count}: {:?}", host.graph.error());
        // the last resource (index `count - 1`) is read, so its writer runs; the first (index 0) is not, so its
        // writer is culled: in a set of one word, the 65th's bit was the first's
        assert!(!host.graph.culled(last), "{count}");
        assert!(host.graph.culled(first), "{count}");
        assert!(host.graph.texture(names[count - 1]).is_some(), "{count}");
        assert!(host.graph.texture(names[0]).is_none(), "{count}");
    }
}

#[test]
fn the_resource_past_the_graphs_room_is_refused_by_name() {
    let names = names("r", MAX_RESOURCES + 1);
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let (status, _) = host.compile(&mut device, |graph| chain(graph, &names));
    assert_eq!(status, Status::BadArgument);
    let error = host.graph.error().unwrap();
    assert_eq!(error.kind, GraphErrorKind::TooMany);
    assert_eq!(error.resource, names[MAX_RESOURCES]);
}

#[test]
fn every_one_of_256_buffers_in_use_at_once_has_a_buffer_of_its_own_and_a_steady_frame_makes_none() {
    // the GPU context's pool holds 64 without growing: a frame that holds more grows it once
    let names = names("b", MAX_RESOURCES);
    let all = |graph: &mut GraphState| {
        let mut upload = graph.add_pass("upload");
        for name in &names {
            upload
                .create_buffer(name, BufferDecl::new(16))
                .upload(name);
        }
        let mut read = graph.add_pass("read");
        for name in &names {
            read.uniform(name);
        }
    };
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, all);
    assert_eq!(buffers_made(&device), MAX_RESOURCES);
    let ids: HashSet<u32> = names
        .iter()
        .map(|name| host.graph.buffer(name).expect("made").id.0)
        .collect();
    assert_eq!(ids.len(), MAX_RESOURCES);
    let made = device.log().made.len();
    host.frame(&mut device, all);
    assert_eq!(device.log().made.len(), made);
}

/// A whole frame of `setup`'s passes with this file's [`execute`]; its compile must succeed.
fn frame_with<R>(
    host: &mut Host,
    device: &mut NullDevice,
    kit: &Kit,
    setup: impl FnOnce(&mut GraphState) -> R,
) -> R {
    let (status, passes) = host.compile(device, setup);
    assert_eq!(status, Status::Ok, "{:?}", host.graph.error());
    execute(host, device, kit, 0);
    passes
}
