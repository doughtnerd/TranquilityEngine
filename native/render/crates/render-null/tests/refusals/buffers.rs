//! Buffers: what is made, written, bound as vertices, indices and indirect arguments.

use render_device::{
    buffer_usage, BufferCopy, BufferDesc, BufferId, ComputeCommand, Device, IndexFormat,
    PassCommand, ReadbackDesc, VertexAttribute, VertexBufferLayout, VertexFormat, VertexStep,
};
use render_null::{limits, Rule};

use crate::{refused, set_compute, storage, whole, Stage, ALL_STAGES, DRAW};

const WRITABLE: u32 = buffer_usage::VERTEX | buffer_usage::COPY_DST;

#[test]
fn a_buffer_of_no_bytes_or_past_the_largest_is_refused() {
    let mut stage = Stage::new();
    for size in [0, limits::MAX_BUFFER_SIZE + 1] {
        let desc = BufferDesc {
            label: "buffer",
            size,
            usage: WRITABLE,
        };
        refused!(
            stage.device,
            Rule::BufferSize,
            stage.device.buffer_create(&desc)
        );
    }
    stage.buffer(limits::MAX_BUFFER_SIZE, WRITABLE);
}

#[test]
fn a_buffer_of_no_usage_is_refused() {
    let mut stage = Stage::new();
    let desc = BufferDesc {
        label: "buffer",
        size: 4,
        usage: 0,
    };
    refused!(
        stage.device,
        Rule::BufferUsage,
        stage.device.buffer_create(&desc)
    );
}

#[test]
fn a_write_into_a_buffer_without_copy_dst_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(16, buffer_usage::VERTEX);
    refused!(
        stage.device,
        Rule::BufferWriteUsage,
        stage.device.buffer_write(buffer, 0, &[0; 4])
    );
    assert!(stage.device.log().writes.is_empty());
}

#[test]
fn a_write_whose_offset_or_length_is_no_multiple_of_4_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(16, WRITABLE);
    for (offset, bytes) in [(2, 4), (0, 6), (4, 1)] {
        refused!(
            stage.device,
            Rule::BufferWriteAlignment,
            stage.device.buffer_write(buffer, offset, &vec![0; bytes])
        );
    }
}

#[test]
fn a_write_past_its_buffer_s_end_is_refused_whether_or_not_its_bytes_are_kept() {
    let mut stage = Stage::new();
    for usage in [WRITABLE, WRITABLE | buffer_usage::COPY_SRC] {
        let buffer = stage.buffer(16, usage);
        for offset in [12, 16, u64::MAX - 3] {
            refused!(
                stage.device,
                Rule::BufferWriteRange,
                stage.device.buffer_write(buffer, offset, &[0; 8])
            );
        }
        stage.device.buffer_write(buffer, 8, &[0; 8]).unwrap();
        // a write of nothing at the very end is one
        stage.device.buffer_write(buffer, 16, &[]).unwrap();
    }
}

#[test]
fn a_write_into_a_dead_buffer_is_refused() {
    let mut stage = Stage::new();
    refused!(
        stage.device,
        Rule::DeadHandle,
        stage.device.buffer_write(BufferId(99), 0, &[0; 4])
    );
}

#[test]
fn a_copy_and_a_readback_webgpu_would_not_take_are_refused() {
    let mut stage = Stage::new();
    let source = stage.buffer(16, buffer_usage::STORAGE);
    let destination = stage.buffer(16, WRITABLE);
    let encoder = stage.device.encoder_begin("encoder").unwrap();
    let copy = BufferCopy {
        source,
        source_offset: 0,
        destination,
        destination_offset: 0,
        size: 16,
    };
    refused!(
        stage.device,
        Rule::CopyBuffers,
        stage.device.buffer_copy(encoder, &copy)
    );
    let readback = ReadbackDesc {
        source,
        offset: 0,
        size: 16,
        channel: 0,
        frame: 0,
    };
    refused!(
        stage.device,
        Rule::ReadbackRange,
        stage.device.readback_request(encoder, &readback)
    );
}

fn vertices(buffer: BufferId, slot: u32, offset: u64, size: u64) -> PassCommand {
    PassCommand::SetVertexBuffer {
        slot,
        buffer,
        offset,
        size,
    }
}

fn indices(buffer: BufferId, format: IndexFormat, offset: u64, size: u64) -> PassCommand {
    PassCommand::SetIndexBuffer {
        buffer,
        format,
        offset,
        size,
    }
}

#[test]
fn a_vertex_buffer_without_the_vertex_usage_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::STORAGE);
    refused!(
        stage.device,
        Rule::VertexBufferUsage,
        stage.draw(&[vertices(buffer, 0, 0, 0)])
    );
}

#[test]
fn a_vertex_buffer_past_the_last_slot_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::VERTEX);
    refused!(
        stage.device,
        Rule::VertexBufferSlot,
        stage.draw(&[vertices(buffer, 8, 0, 0)])
    );
    stage.draw(&[vertices(buffer, 7, 0, 0)]).unwrap();
}

#[test]
fn a_vertex_buffer_at_an_offset_no_multiple_of_4_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::VERTEX);
    refused!(
        stage.device,
        Rule::VertexBufferAlignment,
        stage.draw(&[vertices(buffer, 0, 2, 4)])
    );
}

#[test]
fn a_vertex_range_past_its_buffer_is_refused_and_an_empty_one_at_the_end_is_not() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::VERTEX);
    for (offset, size) in [(0, 68), (64, 4), (68, 0), (4, u64::MAX)] {
        refused!(
            stage.device,
            Rule::VertexBufferRange,
            stage.draw(&[vertices(buffer, 0, offset, size)])
        );
    }
    stage.draw(&[vertices(buffer, 0, 64, 0)]).unwrap();
}

#[test]
fn an_index_buffer_without_the_index_usage_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::VERTEX);
    refused!(
        stage.device,
        Rule::IndexBufferUsage,
        stage.draw(&[indices(buffer, IndexFormat::Uint32, 0, 0)])
    );
}

#[test]
fn an_index_buffer_at_an_offset_no_multiple_of_its_index_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::INDEX);
    refused!(
        stage.device,
        Rule::IndexBufferAlignment,
        stage.draw(&[indices(buffer, IndexFormat::Uint32, 2, 4)])
    );
    stage
        .draw(&[indices(buffer, IndexFormat::Uint16, 2, 4)])
        .unwrap();
}

#[test]
fn an_index_range_past_its_buffer_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(64, buffer_usage::INDEX);
    refused!(
        stage.device,
        Rule::IndexBufferRange,
        stage.draw(&[indices(buffer, IndexFormat::Uint16, 32, 34)])
    );
}

/// A pipeline's two buffers: 16 bytes a vertex, 12 of the last read; 8 bytes an instance, all read.
const STREAMS: [VertexBufferLayout<'static>; 2] = [
    VertexBufferLayout {
        stride: 16,
        step: VertexStep::Vertex,
        attributes: &[VertexAttribute {
            location: 0,
            offset: 0,
            format: VertexFormat::Float32x3,
        }],
    },
    VertexBufferLayout {
        stride: 8,
        step: VertexStep::Instance,
        attributes: &[VertexAttribute {
            location: 1,
            offset: 0,
            format: VertexFormat::Float32x2,
        }],
    },
];

fn draw(first_vertex: u32, vertex_count: u32, first: u32, count: u32) -> PassCommand {
    PassCommand::Draw {
        first_vertex,
        vertex_count,
        first_instance: first,
        instance_count: count,
    }
}

#[test]
fn a_draw_without_one_of_its_pipeline_s_vertex_buffers_is_refused() {
    let mut stage = Stage::new();
    let pipeline = stage.pipeline(&[], &STREAMS);
    let buffer = stage.buffer(64, buffer_usage::VERTEX);
    refused!(
        stage.device,
        Rule::VertexBufferMissing,
        stage.draw(&[
            PassCommand::SetPipeline(pipeline),
            vertices(buffer, 0, 0, 0),
            DRAW,
        ])
    );
}

#[test]
fn a_draw_past_the_end_of_a_vertex_buffer_is_refused() {
    let mut stage = Stage::new();
    let pipeline = stage.pipeline(&[], &STREAMS);
    let buffer = stage.buffer(64, buffer_usage::VERTEX);
    // 44 bytes: three vertices, the last of 12 bytes; 16 bytes: two instances
    let bound = |last| {
        [
            PassCommand::SetPipeline(pipeline),
            vertices(buffer, 0, 0, 44),
            vertices(buffer, 1, 48, 0),
            last,
        ]
    };
    stage.draw(&bound(draw(0, 3, 0, 2))).unwrap();
    stage.draw(&bound(draw(1, 2, 1, 1))).unwrap();
    for past in [draw(0, 4, 0, 2), draw(1, 3, 0, 1), draw(0, 3, 1, 2)] {
        refused!(
            stage.device,
            Rule::VertexBufferTooSmall,
            stage.draw(&bound(past))
        );
    }
}

fn indexed(first_index: u32, index_count: u32, instance_count: u32) -> PassCommand {
    PassCommand::DrawIndexed {
        first_index,
        index_count,
        base_vertex: 0,
        first_instance: 0,
        instance_count,
    }
}

#[test]
fn an_indexed_draw_past_the_end_of_its_index_buffer_is_refused() {
    let mut stage = Stage::new();
    let pipeline = stage.pipeline(&[], &[]);
    let buffer = stage.buffer(64, buffer_usage::INDEX);
    let bound = |last| {
        [
            PassCommand::SetPipeline(pipeline),
            indices(buffer, IndexFormat::Uint16, 0, 12),
            last,
        ]
    };
    stage.draw(&bound(indexed(3, 3, 1))).unwrap();
    refused!(
        stage.device,
        Rule::IndexBufferTooSmall,
        stage.draw(&bound(indexed(3, 4, 1)))
    );
}

#[test]
fn an_indexed_draw_is_checked_for_its_instances_but_not_for_its_vertices() {
    let mut stage = Stage::new();
    let pipeline = stage.pipeline(&[], &STREAMS);
    let buffer = stage.buffer(64, buffer_usage::INDEX | buffer_usage::VERTEX);
    let bound = |last| {
        [
            PassCommand::SetPipeline(pipeline),
            vertices(buffer, 0, 0, 4),
            vertices(buffer, 1, 0, 16),
            indices(buffer, IndexFormat::Uint16, 0, 0),
            last,
        ]
    };
    stage.draw(&bound(indexed(0, 6, 2))).unwrap();
    refused!(
        stage.device,
        Rule::VertexBufferTooSmall,
        stage.draw(&bound(indexed(0, 6, 3)))
    );
}

#[test]
fn a_draw_without_a_pipeline_and_an_indexed_one_without_indices_are_refused() {
    let mut stage = Stage::new();
    let pipeline = stage.pipeline(&[], &[]);
    refused!(stage.device, Rule::NoPipeline, stage.draw(&[DRAW]));
    refused!(
        stage.device,
        Rule::NoIndexBuffer,
        stage.draw(&[PassCommand::SetPipeline(pipeline), indexed(0, 3, 1)])
    );
}

#[test]
fn indirect_arguments_of_a_buffer_without_the_indirect_usage_are_refused() {
    let mut stage = Stage::new();
    let pipeline = stage.pipeline(&[], &[]);
    let buffer = stage.buffer(64, buffer_usage::STORAGE);
    refused!(
        stage.device,
        Rule::IndirectArguments,
        stage.draw(&[
            PassCommand::SetPipeline(pipeline),
            PassCommand::DrawIndirect { buffer, offset: 0 },
        ])
    );
}

#[test]
fn an_indirect_dispatch_that_writes_its_own_arguments_buffer_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, buffer_usage::STORAGE | buffer_usage::INDIRECT);
    let layout = stage.layout(render_device::shader_stage::COMPUTE, &[storage(false)]);
    let group = stage.group(layout, &[whole(buffer)]);
    let pipeline = stage.compute_pipeline(&[layout]);
    let other = stage.buffer(256, buffer_usage::INDIRECT);
    let commands = |arguments| {
        [
            ComputeCommand::SetPipeline(pipeline),
            set_compute(0, group),
            ComputeCommand::DispatchIndirect {
                buffer: arguments,
                offset: 0,
            },
        ]
    };
    refused!(
        stage.device,
        Rule::IndirectWritten,
        stage.compute(&commands(buffer))
    );
    stage.compute(&commands(other)).unwrap();
}

#[test]
fn a_dispatch_past_the_workgroups_a_dimension_is_refused() {
    let mut stage = Stage::new();
    let pipeline = stage.compute_pipeline(&[]);
    refused!(
        stage.device,
        Rule::DispatchSize,
        stage.compute(&[
            ComputeCommand::SetPipeline(pipeline),
            ComputeCommand::Dispatch {
                x: 1,
                y: 65_536,
                z: 1
            },
        ])
    );
}

#[test]
fn a_buffer_read_twice_in_one_dispatch_is_taken() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, buffer_usage::STORAGE);
    let layout = stage.layout(ALL_STAGES, &[storage(true), storage(true)]);
    let group = stage.group(layout, &[whole(buffer), whole(buffer)]);
    let pipeline = stage.compute_pipeline(&[layout]);
    stage
        .compute(&[
            ComputeCommand::SetPipeline(pipeline),
            set_compute(0, group),
            crate::DISPATCH,
        ])
        .unwrap();
}
