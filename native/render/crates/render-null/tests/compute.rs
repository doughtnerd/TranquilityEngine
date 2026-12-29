//! Compute, indirect draws, buffer copies and readbacks on the recording device (CM3, seam S0b): a compute pipeline
//! is pending, then ready; a compute pass is checked and logged where it falls among the render passes; an indirect
//! draw is checked as WebGPU checks it and logged without counts; a buffer copy moves bytes when its encoder is
//! submitted; a readback asked for in one frame is answered at a later poll, never at the request, and is dropped
//! when its buffer is freed, when nobody takes it, and refused when every slot is in use.

use render_device::readback::{READBACK_KEEP_FRAMES, READBACK_SLOTS};
use render_device::{
    buffer_usage, shader_stage, BindGroupDesc, BindGroupEntry, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindingResource, BindingType, BufferCopy, BufferDesc, BufferId,
    ColorAttachment, ColorLoad, ColorTarget, ComputeCommand, ComputePassDesc, ComputePipelineDesc,
    ComputePipelineId, CullMode, Device, DeviceError, EncoderId, FrontFace, IndexFormat,
    PassCommand, PipelineId, PipelineState, ReadbackDesc, ReadbackId, ReadbackState, RenderPassDesc,
    RenderPipelineDesc, ShaderDesc, TextureDesc, TextureDimension, TextureFormat, TextureViewDesc,
    TextureViewId, Topology, DRAW_INDEXED_INDIRECT_BYTES, DRAW_INDIRECT_BYTES,
};
use render_null::{DispatchRecord, MadeKind, NullDevice, READBACK_LATENCY};

fn buffer(device: &mut NullDevice, label: &str, size: u64, usage: u32) -> BufferId {
    device
        .buffer_create(&BufferDesc { label, size, usage })
        .unwrap()
}

/// A compute pipeline of a module with text, asked for and not yet polled.
fn kernel(device: &mut NullDevice, label: &str) -> ComputePipelineId {
    let shader = device
        .shader_create(&ShaderDesc {
            label,
            wgsl: "@compute @workgroup_size(64) fn main() {}",
        })
        .unwrap();
    device
        .compute_pipeline_request(&ComputePipelineDesc {
            label,
            shader,
            entry: "main",
            layouts: &[],
        })
        .unwrap()
}

/// A ready colour pipeline and a view of a target it draws into.
fn colour(device: &mut NullDevice) -> (PipelineId, TextureViewId) {
    let shader = device
        .shader_create(&ShaderDesc {
            label: "colour",
            wgsl: "// colour",
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&RenderPipelineDesc {
            label: "colour/opaque",
            shader,
            vertex_entry: "vs",
            fragment_entry: Some("fs"),
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::Back,
            front_face: FrontFace::Cw,
            depth: None,
            color_targets: &[ColorTarget {
                format: TextureFormat::Rgba8Unorm,
                blend: None,
                write_mask: 0xf,
            }],
            samples: 1,
        })
        .unwrap();
    let texture = device
        .texture_create(&TextureDesc {
            label: "colour/target",
            width: 64,
            height: 64,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: render_device::texture_usage::RENDER_ATTACHMENT,
        })
        .unwrap();
    let view = device
        .texture_view_create(texture, &TextureViewDesc::layer("colour/target", 0))
        .unwrap();
    device.poll();
    (pipeline, view)
}

fn colour_pass(
    device: &mut NullDevice,
    encoder: EncoderId,
    view: TextureViewId,
    commands: &[PassCommand],
) -> Result<(), DeviceError> {
    device.render_pass(
        encoder,
        &RenderPassDesc {
            label: "colour",
            color: &[ColorAttachment {
                view,
                load: ColorLoad::Clear([0.0; 4]),
                store: true,
            }],
            depth: None,
            timestamp: None,
        },
        commands,
        &[],
    )
}

const KERNEL_PASS: ComputePassDesc<'static> = ComputePassDesc {
    label: "cull",
    timestamp: None,
};

#[test]
fn a_compute_pipeline_is_pending_until_the_next_poll_and_fails_for_a_module_with_no_text() {
    let mut device = NullDevice::new();
    let pipeline = kernel(&mut device, "cull/instances");
    assert_eq!(
        device.compute_pipeline_state(pipeline),
        PipelineState::Pending
    );
    assert_eq!(device.compute_pipeline_error(pipeline), None);
    device.poll();
    assert_eq!(device.compute_pipeline_state(pipeline), PipelineState::Ready);
    let made: Vec<_> = device.log().made_of(MadeKind::ComputePipeline).collect();
    assert_eq!(made.len(), 1);
    assert_eq!(made[0].label, "cull/instances");
    assert_eq!(made[0].id, pipeline.0);

    let empty = device
        .shader_create(&ShaderDesc {
            label: "empty",
            wgsl: "  ",
        })
        .unwrap();
    let failing = device
        .compute_pipeline_request(&ComputePipelineDesc {
            label: "cull/empty",
            shader: empty,
            entry: "main",
            layouts: &[],
        })
        .unwrap();
    device.poll();
    assert_eq!(device.compute_pipeline_state(failing), PipelineState::Failed);
    assert!(device.compute_pipeline_error(failing).is_some());

    device.compute_pipeline_destroy(pipeline);
    assert_eq!(
        device.compute_pipeline_state(pipeline),
        PipelineState::Failed
    );
    // A render pipeline's id is no compute pipeline's, and the other way round.
    let (render, _) = colour(&mut device);
    assert_eq!(
        device.compute_pipeline_state(ComputePipelineId(render.0)),
        PipelineState::Failed
    );
    assert_eq!(
        device.render_pipeline_state(PipelineId(failing.0)),
        PipelineState::Failed
    );
}

#[test]
fn a_compute_pass_is_logged_with_its_dispatches_between_the_render_passes_around_it() {
    let mut device = NullDevice::new();
    let pipeline = kernel(&mut device, "cull/instances");
    let (render, view) = colour(&mut device);
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "cull",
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
    let args = buffer(
        &mut device,
        "cull/args",
        64,
        buffer_usage::STORAGE | buffer_usage::INDIRECT,
    );
    let group = device
        .bind_group_create(&BindGroupDesc {
            label: "cull",
            layout,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: args,
                    offset: 0,
                    size: 0,
                },
            }],
        })
        .unwrap();
    let draw = PassCommand::Draw {
        first_vertex: 0,
        vertex_count: 3,
        first_instance: 0,
        instance_count: 1,
    };
    let encoder = device.encoder_begin("frame").unwrap();
    colour_pass(
        &mut device,
        encoder,
        view,
        &[PassCommand::SetPipeline(render), draw],
    )
    .unwrap();
    device
        .compute_pass(
            encoder,
            &KERNEL_PASS,
            &[
                ComputeCommand::SetPipeline(pipeline),
                ComputeCommand::SetBindGroup {
                    index: 0,
                    group,
                    offset_first: 0,
                    offset_count: 0,
                },
                ComputeCommand::Dispatch { x: 4, y: 2, z: 1 },
                ComputeCommand::DispatchIndirect {
                    buffer: args,
                    offset: 12,
                },
            ],
            &[],
        )
        .unwrap();
    colour_pass(
        &mut device,
        encoder,
        view,
        &[PassCommand::SetPipeline(render), draw],
    )
    .unwrap();
    let log = device.log();
    assert_eq!(log.passes.len(), 2);
    assert_eq!(log.computes.len(), 1);
    let pass = &log.computes[0];
    assert_eq!(pass.label, "cull");
    // After the first render pass, before the second.
    assert_eq!(pass.passes, 1);
    assert!(!pass.submitted);
    let mut groups = [Default::default(); render_null::SLOTS];
    groups[0] = group;
    assert_eq!(
        pass.dispatches,
        [
            DispatchRecord {
                pipeline,
                bind_groups: groups,
                groups: [4, 2, 1],
                indirect: None,
                ..DispatchRecord::default()
            },
            DispatchRecord {
                pipeline,
                bind_groups: groups,
                groups: [0; 3],
                indirect: Some((args, 12)),
                ..DispatchRecord::default()
            },
        ]
    );
    assert_eq!(log.dispatch_count(), 2);
    device.submit(encoder).unwrap();
    assert!(device.log().computes[0].submitted);
}

/// A dispatch is logged with the dynamic offsets its bind group was set with, and a bind group that names offsets
/// outside the pass's slice is refused (a backend slices them there).
#[test]
fn a_dispatch_is_logged_with_its_dynamic_offsets_and_offsets_outside_the_slice_are_refused() {
    let mut device = NullDevice::new();
    let pipeline = kernel(&mut device, "cull/views");
    device.poll();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "views",
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: shader_stage::COMPUTE,
                ty: BindingType::UniformBuffer {
                    dynamic_offset: true,
                    min_size: 32,
                },
            }],
        })
        .unwrap();
    let views = buffer(&mut device, "views", 1024, buffer_usage::UNIFORM);
    let group = device
        .bind_group_create(&BindGroupDesc {
            label: "views",
            layout,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: views,
                    offset: 0,
                    size: 32,
                },
            }],
        })
        .unwrap();
    let set = |offset_first, offset_count| ComputeCommand::SetBindGroup {
        index: 0,
        group,
        offset_first,
        offset_count,
    };
    let dispatch = ComputeCommand::Dispatch { x: 1, y: 1, z: 1 };
    let encoder = device.encoder_begin("frame").unwrap();
    device
        .compute_pass(
            encoder,
            &KERNEL_PASS,
            &[
                ComputeCommand::SetPipeline(pipeline),
                set(0, 1),
                dispatch,
                set(1, 1),
                dispatch,
            ],
            &[0, 256],
        )
        .unwrap();
    let dispatches = &device.log().computes[0].dispatches;
    assert_eq!(dispatches[0].offsets[0], 0);
    assert_eq!(dispatches[1].offsets[0], 256);
    assert_eq!(dispatches[1].offset_count, 1);
    // The second offset is not in a slice of one.
    assert_eq!(
        device.compute_pass(
            encoder,
            &KERNEL_PASS,
            &[ComputeCommand::SetPipeline(pipeline), set(1, 1), dispatch],
            &[0],
        ),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(device.log().computes.len(), 1);
}

#[test]
fn a_compute_pass_that_cannot_run_is_refused_and_logs_nothing() {
    let mut device = NullDevice::new();
    let pending = kernel(&mut device, "cull/pending");
    let encoder = device.encoder_begin("frame").unwrap();
    let run = |device: &mut NullDevice, encoder, commands: &[ComputeCommand]| {
        device.compute_pass(encoder, &KERNEL_PASS, commands, &[])
    };
    // A pipeline that is not ready yet.
    assert_eq!(
        run(
            &mut device,
            encoder,
            &[
                ComputeCommand::SetPipeline(pending),
                ComputeCommand::Dispatch { x: 1, y: 1, z: 1 }
            ]
        ),
        Err(DeviceError::BadHandle)
    );
    device.poll();
    let ready = pending;
    // No pipeline set.
    assert_eq!(
        run(
            &mut device,
            encoder,
            &[ComputeCommand::Dispatch { x: 1, y: 1, z: 1 }]
        ),
        Err(DeviceError::BadHandle)
    );
    // More workgroups in a dimension than a device must run.
    assert_eq!(
        run(
            &mut device,
            encoder,
            &[
                ComputeCommand::SetPipeline(ready),
                ComputeCommand::Dispatch {
                    x: 1,
                    y: render_device::DISPATCH_GROUPS_MOST + 1,
                    z: 1
                }
            ]
        ),
        Err(DeviceError::BadDescriptor)
    );
    // An indirect dispatch from a buffer without the INDIRECT usage, past its end, or off a 4-byte boundary.
    let storage = buffer(&mut device, "storage", 64, buffer_usage::STORAGE);
    let args = buffer(&mut device, "args", 16, buffer_usage::INDIRECT);
    for (buffer, offset) in [(storage, 0), (args, 8), (args, 2)] {
        assert_eq!(
            run(
                &mut device,
                encoder,
                &[
                    ComputeCommand::SetPipeline(ready),
                    ComputeCommand::DispatchIndirect { buffer, offset }
                ]
            ),
            Err(DeviceError::BadDescriptor),
            "buffer {buffer:?} offset {offset}"
        );
    }
    // A dead buffer, and an encoder that is not open.
    device.buffer_destroy(args);
    assert_eq!(
        run(
            &mut device,
            encoder,
            &[
                ComputeCommand::SetPipeline(ready),
                ComputeCommand::DispatchIndirect {
                    buffer: args,
                    offset: 0
                }
            ]
        ),
        Err(DeviceError::BadHandle)
    );
    device.submit(encoder).unwrap();
    assert_eq!(
        run(&mut device, encoder, &[]),
        Err(DeviceError::BadHandle)
    );
    assert!(device.log().computes.is_empty());
}

#[test]
fn an_indirect_draw_is_logged_with_its_arguments_buffer_and_no_counts() {
    let mut device = NullDevice::new();
    let (render, view) = colour(&mut device);
    let args = buffer(
        &mut device,
        "draw/args",
        DRAW_INDIRECT_BYTES + DRAW_INDEXED_INDIRECT_BYTES,
        buffer_usage::INDIRECT | buffer_usage::STORAGE,
    );
    let indices = buffer(&mut device, "indices", 64, buffer_usage::INDEX);
    let encoder = device.encoder_begin("frame").unwrap();
    colour_pass(
        &mut device,
        encoder,
        view,
        &[
            PassCommand::SetPipeline(render),
            PassCommand::DrawIndirect {
                buffer: args,
                offset: 0,
            },
            PassCommand::SetIndexBuffer {
                buffer: indices,
                format: IndexFormat::Uint16,
                offset: 0,
                size: 0,
            },
            PassCommand::DrawIndexedIndirect {
                buffer: args,
                offset: DRAW_INDIRECT_BYTES,
            },
        ],
    )
    .unwrap();
    let log = device.log();
    let draws = &log.passes[0].draws;
    assert_eq!(draws.len(), 2);
    assert_eq!(draws[0].indirect, Some((args, 0)));
    assert_eq!(draws[0].index_format, None);
    assert_eq!((draws[0].count, draws[0].instance_count), (0, 0));
    assert_eq!(draws[1].indirect, Some((args, DRAW_INDIRECT_BYTES)));
    assert_eq!(draws[1].index_buffer, indices);
    assert_eq!(log.draw_count(), 2);
    assert_eq!(log.indirect_draw_count(), 2);
    assert_eq!(log.instance_count(), 0);

    // Refused as WebGPU refuses it: the arguments past the buffer's end, a buffer without INDIRECT, an indexed
    // draw with no index buffer.
    let refused = |device: &mut NullDevice, commands: &[PassCommand]| {
        colour_pass(device, encoder, view, commands)
    };
    assert_eq!(
        refused(
            &mut device,
            &[
                PassCommand::SetPipeline(render),
                PassCommand::DrawIndexedIndirect {
                    buffer: args,
                    offset: 0
                }
            ]
        ),
        Err(DeviceError::BadHandle)
    );
    assert_eq!(
        refused(
            &mut device,
            &[
                PassCommand::SetPipeline(render),
                PassCommand::DrawIndirect {
                    buffer: args,
                    offset: 24
                }
            ]
        ),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(
        refused(
            &mut device,
            &[
                PassCommand::SetPipeline(render),
                PassCommand::DrawIndirect {
                    buffer: indices,
                    offset: 0
                }
            ]
        ),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(device.log().passes.len(), 1);
}

#[test]
fn a_buffer_copy_moves_bytes_when_its_encoder_is_submitted_in_the_order_recorded() {
    let mut device = NullDevice::new();
    let both = buffer_usage::COPY_SRC | buffer_usage::COPY_DST;
    let a = buffer(&mut device, "a", 16, both);
    let b = buffer(&mut device, "b", 16, both);
    let c = buffer(&mut device, "c", 16, both);
    device.buffer_write(a, 0, &[1, 2, 3, 4, 5, 6, 7, 8]).unwrap();
    assert_eq!(device.buffer_bytes(a).unwrap()[..8], [1, 2, 3, 4, 5, 6, 7, 8]);
    let encoder = device.encoder_begin("frame").unwrap();
    let copy = |source, source_offset, destination, destination_offset, size| BufferCopy {
        source,
        source_offset,
        destination,
        destination_offset,
        size,
    };
    // a[4..8] into b[8..12], then b[8..12] into c[0..4]: the second sees the first.
    device.buffer_copy(encoder, &copy(a, 4, b, 8, 4)).unwrap();
    device.buffer_copy(encoder, &copy(b, 8, c, 0, 4)).unwrap();
    // Nothing moves until the submit; a write made before it lands before the copies run.
    assert_eq!(device.buffer_bytes(b).unwrap(), [0; 16]);
    device.buffer_write(a, 4, &[9, 9, 9, 9]).unwrap();
    device.submit(encoder).unwrap();
    assert_eq!(device.buffer_bytes(b).unwrap()[8..12], [9, 9, 9, 9]);
    assert_eq!(device.buffer_bytes(c).unwrap()[..4], [9, 9, 9, 9]);
    let log = device.log();
    assert_eq!(log.buffer_copies.len(), 2);
    assert_eq!(log.buffer_copies[0].copy, copy(a, 4, b, 8, 4));
    assert_eq!((log.buffer_copies[0].passes, log.buffer_copies[0].computes), (0, 0));

    // Refused as WebGPU refuses it, logging nothing.
    let encoder = device.encoder_begin("frame").unwrap();
    let plain = buffer(&mut device, "plain", 16, buffer_usage::VERTEX);
    for (refused, why) in [
        (copy(a, 0, a, 8, 4), "onto itself"),
        (copy(a, 0, b, 0, 6), "a size that is no multiple of 4"),
        (copy(a, 2, b, 0, 4), "an offset that is no multiple of 4"),
        (copy(a, 16, b, 0, 4), "past the source's end"),
        (copy(a, 0, b, 16, 4), "past the destination's end"),
        (copy(plain, 0, b, 0, 4), "a source without COPY_SRC"),
        (copy(a, 0, plain, 0, 4), "a destination without COPY_DST"),
        (copy(a, 0, b, 0, 0), "no bytes"),
    ] {
        assert_eq!(
            device.buffer_copy(encoder, &refused),
            Err(DeviceError::BadDescriptor),
            "{why}"
        );
    }
    device.buffer_destroy(c);
    assert_eq!(
        device.buffer_copy(encoder, &copy(a, 0, c, 0, 4)),
        Err(DeviceError::BadHandle)
    );
    assert_eq!(device.log().buffer_copies.len(), 2);
}

/// A readback of `size` bytes from the start of `source`, on channel 7, in frame `frame`.
fn readback(source: BufferId, size: u64, frame: u32) -> ReadbackDesc {
    ReadbackDesc {
        source,
        offset: 0,
        size,
        channel: 7,
        frame,
    }
}

#[test]
fn a_readback_asked_for_in_one_frame_is_answered_at_a_later_poll_with_the_bytes_at_the_submit() {
    let mut device = NullDevice::new();
    let source = buffer(&mut device, "counters", 8, buffer_usage::COPY_SRC | buffer_usage::COPY_DST);
    device.buffer_write(source, 0, &[1, 2, 3, 4, 5, 6, 7, 8]).unwrap();

    // Frame N: asked for, submitted. Not answered inside the frame.
    device.poll();
    let encoder = device.encoder_begin("frame").unwrap();
    let id = device.readback_request(encoder, &readback(source, 8, 40)).unwrap();
    assert!(!id.is_null());
    assert_eq!(device.readback_state(id), ReadbackState::Pending);
    device.submit(encoder).unwrap();
    device.frame_end().unwrap();
    assert_eq!(device.readback_state(id), ReadbackState::Pending);
    assert_eq!(device.readback_next(), None);
    let mut out = [0u8; 8];
    assert_eq!(device.readback_take(id, &mut out), Err(DeviceError::BadHandle));

    // Written after the submit: the answer holds what the buffer held at the submit.
    device.buffer_write(source, 0, &[0; 8]).unwrap();

    // The polls before the latency's: still on its way.
    for _ in 1..READBACK_LATENCY {
        device.poll();
        assert_eq!(device.readback_state(id), ReadbackState::Pending);
        device.frame_end().unwrap();
    }
    device.poll();
    assert_eq!(device.readback_state(id), ReadbackState::Ready);
    let next = device.readback_next().unwrap();
    assert_eq!((next.id, next.channel, next.frame, next.size), (id, 7, 40, 8));

    // Too little room keeps it; enough takes it, once.
    assert_eq!(
        device.readback_take(id, &mut out[..4]),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(device.readback_take(id, &mut out), Ok(8));
    assert_eq!(out, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert_eq!(device.readback_state(id), ReadbackState::Gone);
    assert_eq!(device.readback_take(id, &mut out), Err(DeviceError::BadHandle));
    assert_eq!(device.readback_next(), None);
    assert_eq!(device.readbacks_dropped(), 0);
    assert_eq!(device.log().readbacks.len(), 1);
}

#[test]
fn answers_are_handed_out_oldest_request_first() {
    let mut device = NullDevice::new();
    let source = buffer(&mut device, "counters", 16, buffer_usage::COPY_SRC | buffer_usage::COPY_DST);
    device.buffer_write(source, 0, &[1; 16]).unwrap();
    let mut ids = Vec::new();
    for frame in 0..3 {
        device.poll();
        let encoder = device.encoder_begin("frame").unwrap();
        ids.push(device.readback_request(encoder, &readback(source, 4, frame)).unwrap());
        device.submit(encoder).unwrap();
        device.frame_end().unwrap();
    }
    device.poll();
    device.poll();
    let mut out = [0u8; 4];
    for (frame, &id) in ids.iter().enumerate() {
        let next = device.readback_next().unwrap();
        assert_eq!((next.id, next.frame), (id, frame as u32));
        device.readback_take(next.id, &mut out).unwrap();
    }
    assert_eq!(device.readback_next(), None);
}

#[test]
fn a_readback_is_dropped_when_its_buffer_is_freed() {
    let mut device = NullDevice::new();
    let usage = buffer_usage::COPY_SRC | buffer_usage::COPY_DST;
    let source = buffer(&mut device, "counters", 8, usage);
    let other = buffer(&mut device, "marks", 8, usage);
    let encoder = device.encoder_begin("frame").unwrap();
    let dropped = device.readback_request(encoder, &readback(source, 8, 1)).unwrap();
    let kept = device.readback_request(encoder, &readback(other, 8, 1)).unwrap();
    device.submit(encoder).unwrap();
    device.buffer_destroy(source);
    assert_eq!(device.readback_state(dropped), ReadbackState::Gone);
    assert_eq!(device.readback_state(kept), ReadbackState::Pending);
    assert_eq!(device.readbacks_dropped(), 1);
    for _ in 0..READBACK_LATENCY {
        device.poll();
    }
    // The other's answer arrives; the dropped one never does.
    assert_eq!(device.readback_next().map(|next| next.id), Some(kept));
    let mut out = [0u8; 8];
    assert_eq!(device.readback_take(dropped, &mut out), Err(DeviceError::BadHandle));

    // Freed between the request and the submit: dropped too, and the submit still runs.
    let encoder = device.encoder_begin("frame").unwrap();
    let early = device.readback_request(encoder, &readback(other, 8, 2)).unwrap();
    device.buffer_destroy(other);
    assert_eq!(device.readback_state(early), ReadbackState::Gone);
    device.submit(encoder).unwrap();
    for _ in 0..READBACK_LATENCY {
        device.poll();
    }
    assert_eq!(device.readback_state(early), ReadbackState::Gone);
    // `kept` was answered before its buffer was freed, and is dropped with it.
    assert_eq!(device.readback_next(), None);
    assert_eq!(device.readbacks_dropped(), 3);
}

#[test]
fn a_readback_nobody_takes_is_dropped_after_the_keep_frames_and_its_slot_is_used_again() {
    let mut device = NullDevice::new();
    let source = buffer(&mut device, "counters", 8, buffer_usage::COPY_SRC);
    // Every slot asked for in one frame: the next request is refused, not queued.
    let encoder = device.encoder_begin("frame").unwrap();
    let ids: Vec<_> = (0..READBACK_SLOTS)
        .map(|_| device.readback_request(encoder, &readback(source, 8, 0)).unwrap())
        .collect();
    assert_eq!(
        device.readback_request(encoder, &readback(source, 8, 0)),
        Err(DeviceError::OutOfMemory)
    );
    device.submit(encoder).unwrap();
    for frame in 1..=READBACK_KEEP_FRAMES {
        assert_eq!(device.readbacks_dropped(), 0, "frame {frame}");
        device.poll();
        device.frame_end().unwrap();
    }
    assert_eq!(device.readbacks_dropped(), READBACK_SLOTS as u32);
    assert!(ids
        .iter()
        .all(|&id| device.readback_state(id) == ReadbackState::Gone));
    assert_eq!(device.readback_next(), None);
    // The slots are free again, and a new readback's id is none of the old ones.
    let encoder = device.encoder_begin("frame").unwrap();
    let again = device.readback_request(encoder, &readback(source, 8, 9)).unwrap();
    assert!(!ids.contains(&again));
    device.readback_cancel(again);
    assert_eq!(device.readback_state(again), ReadbackState::Gone);
    // Cancelling is the caller's choice, not a drop.
    assert_eq!(device.readbacks_dropped(), READBACK_SLOTS as u32);
}

/// Asks for `source`'s first 4 bytes in an encoder of its own, submitted, and ends the frame.
fn ask_in_a_frame(device: &mut NullDevice, source: BufferId, frame: u32) -> ReadbackId {
    let encoder = device.encoder_begin("frame").unwrap();
    let id = device.readback_request(encoder, &readback(source, 4, frame)).unwrap();
    device.submit(encoder).unwrap();
    device.frame_end().unwrap();
    id
}

#[test]
fn a_devices_readback_latency_is_the_one_it_was_set_and_applies_to_what_is_submitted_after() {
    // (the review's K64: a GPU's map arrives a frame late or five, and a kind's rules must hold at each)
    let mut device = NullDevice::new();
    assert_eq!(device.readback_latency(), Some(READBACK_LATENCY), "as it is made");
    let source = buffer(&mut device, "counters", 8, buffer_usage::COPY_SRC | buffer_usage::COPY_DST);
    let before = ask_in_a_frame(&mut device, source, 1);
    device.set_readback_latency(Some(5));
    assert_eq!(device.readback_latency(), Some(5));
    let late = ask_in_a_frame(&mut device, source, 2);
    // the one submitted before keeps the latency it was submitted with
    for poll in 1..=5 {
        device.poll();
        let ready = |id| device.readback_state(id) == ReadbackState::Ready;
        assert_eq!(ready(before), poll >= READBACK_LATENCY, "poll {poll}");
        assert_eq!(ready(late), poll >= 5, "poll {poll}");
    }
    let mut out = [0u8; 4];
    assert_eq!(device.readback_take(before, &mut out), Ok(4));
    assert_eq!(device.readback_take(late, &mut out), Ok(4));
    // at the first poll after its submit, the least there is: never inside the frame that asked
    device.set_readback_latency(Some(0));
    assert_eq!(device.readback_latency(), Some(1));
    let soon = ask_in_a_frame(&mut device, source, 3);
    assert_eq!(device.readback_state(soon), ReadbackState::Pending);
    device.poll();
    assert_eq!(device.readback_state(soon), ReadbackState::Ready);
    assert_eq!(device.readbacks_dropped(), 0);
}

#[test]
fn a_device_set_never_to_answer_holds_each_readback_until_the_ring_gives_it_up_and_its_slot_for_good() {
    let mut device = NullDevice::new();
    device.set_readback_latency(None);
    assert_eq!(device.readback_latency(), None);
    let source = buffer(&mut device, "counters", 8, buffer_usage::COPY_SRC);
    let first = ask_in_a_frame(&mut device, source, 1);
    // the frame that asked ended once; the ring gives a readback up at its keep frames
    for frame in 2..=READBACK_KEEP_FRAMES {
        device.poll();
        assert_eq!(device.readback_state(first), ReadbackState::Pending, "frame {frame}");
        assert_eq!(device.readback_next(), None);
        device.frame_end().unwrap();
    }
    assert_eq!(device.readback_state(first), ReadbackState::Gone);
    assert_eq!(device.readbacks_dropped(), 1);
    // a map that never arrives keeps its staging buffer: the slot is not used again, so a device that never answers
    // refuses the request after its last slot's
    for _ in 1..READBACK_SLOTS {
        ask_in_a_frame(&mut device, source, 2);
    }
    let encoder = device.encoder_begin("frame").unwrap();
    assert_eq!(
        device.readback_request(encoder, &readback(source, 4, 3)),
        Err(DeviceError::OutOfMemory)
    );
    // answering again is for what is submitted from then on: the slots held stay held
    device.set_readback_latency(Some(1));
    assert_eq!(
        device.readback_request(encoder, &readback(source, 4, 3)),
        Err(DeviceError::OutOfMemory)
    );
}

#[test]
fn a_readback_the_device_cannot_make_is_refused() {
    let mut device = NullDevice::new();
    let source = buffer(&mut device, "counters", 16, buffer_usage::COPY_SRC);
    let plain = buffer(&mut device, "plain", 16, buffer_usage::STORAGE);
    let encoder = device.encoder_begin("frame").unwrap();
    let ask = |device: &mut NullDevice, source, offset, size| {
        device.readback_request(
            encoder,
            &ReadbackDesc {
                source,
                offset,
                size,
                channel: 0,
                frame: 0,
            },
        )
    };
    assert_eq!(ask(&mut device, plain, 0, 16), Err(DeviceError::BadDescriptor));
    assert_eq!(ask(&mut device, source, 0, 0), Err(DeviceError::BadDescriptor));
    assert_eq!(ask(&mut device, source, 0, 6), Err(DeviceError::BadDescriptor));
    assert_eq!(ask(&mut device, source, 2, 4), Err(DeviceError::BadDescriptor));
    assert_eq!(ask(&mut device, source, 8, 12), Err(DeviceError::BadDescriptor));
    assert_eq!(ask(&mut device, BufferId(999), 0, 4), Err(DeviceError::BadHandle));
    device.submit(encoder).unwrap();
    assert_eq!(ask(&mut device, source, 0, 4), Err(DeviceError::BadHandle));
    assert!(device.log().readbacks.is_empty());
}

#[test]
fn a_read_write_storage_buffer_seen_from_the_vertex_stage_is_refused() {
    let mut device = NullDevice::new();
    let layout = |device: &mut NullDevice, visibility, read_only| {
        device.bind_group_layout_create(&BindGroupLayoutDesc {
            label: "storage",
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility,
                ty: BindingType::StorageBuffer {
                    read_only,
                    dynamic_offset: false,
                    min_size: 0,
                },
            }],
        })
    };
    let all = shader_stage::VERTEX | shader_stage::FRAGMENT | shader_stage::COMPUTE;
    assert!(layout(&mut device, all, true).is_ok());
    assert!(layout(&mut device, shader_stage::FRAGMENT | shader_stage::COMPUTE, false).is_ok());
    assert_eq!(
        layout(&mut device, shader_stage::VERTEX, false),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(layout(&mut device, all, false), Err(DeviceError::BadDescriptor));
}
