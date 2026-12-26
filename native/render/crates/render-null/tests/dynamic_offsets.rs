//! Dynamic offsets on the recording device (CM3 wave 1's review): a `SetBindGroup` is refused as WebGPU refuses it,
//! in a compute pass and in a render pass, so a mistake fails in `cargo test` and not on a GPU, where it loses the
//! frame's whole command buffer:
//!
//! - an offset that is not a multiple of [`DYNAMIC_OFFSET_ALIGNMENT`] (WebGPU's default
//!   `minUniformBufferOffsetAlignment` and `minStorageBufferOffsetAlignment`);
//! - a binding's offset plus its size past its buffer's end (one byte short is refused);
//! - a number of offsets other than the layout's dynamic bindings;
//! - offsets given to the bindings in binding order, whatever order the layout listed them in.

use render_device::{
    buffer_usage, shader_stage, BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutEntry, BindingResource, BindingType, BufferDesc, BufferId, ColorAttachment,
    ColorLoad, ColorTarget, ComputeCommand, ComputePassDesc, ComputePipelineDesc,
    ComputePipelineId, CullMode, Device, DeviceError, FrontFace, PassCommand, PipelineId,
    RenderPassDesc, RenderPipelineDesc, ShaderDesc, TextureDesc, TextureDimension, TextureFormat,
    TextureViewDesc, TextureViewId, Topology,
};
use render_null::NullDevice;

/// WebGPU's default alignment of both kinds of dynamic offset (`render_null::DYNAMIC_OFFSET_ALIGNMENT`), written out
/// so the test states the platform's number and not the device's.
const ALIGN: u32 = 256;

fn buffer(device: &mut NullDevice, size: u64, usage: u32) -> BufferId {
    device
        .buffer_create(&BufferDesc {
            label: "spec/buffer",
            size,
            usage,
        })
        .unwrap()
}

/// A ready compute pipeline.
fn kernel(device: &mut NullDevice) -> ComputePipelineId {
    let shader = device
        .shader_create(&ShaderDesc {
            label: "spec",
            wgsl: "@compute @workgroup_size(1) fn main() {}",
        })
        .unwrap();
    let pipeline = device
        .compute_pipeline_request(&ComputePipelineDesc {
            label: "spec",
            shader,
            entry: "main",
            layouts: &[],
        })
        .unwrap();
    device.poll();
    pipeline
}

fn uniform(binding: u32) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::COMPUTE | shader_stage::FRAGMENT,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: 0,
        },
    }
}

fn storage(binding: u32) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: shader_stage::COMPUTE,
        ty: BindingType::StorageBuffer {
            read_only: true,
            dynamic_offset: true,
            min_size: 0,
        },
    }
}

/// A group of a new layout of `layout`, binding each `(binding, buffer, size)`: `size` bytes from the buffer's start
/// (0: to its end).
fn group(
    device: &mut NullDevice,
    layout: &[BindGroupLayoutEntry],
    bound: &[(u32, BufferId, u64)],
) -> BindGroupId {
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "spec/layout",
            entries: layout,
        })
        .unwrap();
    let entries: Vec<BindGroupEntry> = bound
        .iter()
        .map(|&(binding, buffer, size)| BindGroupEntry {
            binding,
            resource: BindingResource::Buffer {
                buffer,
                offset: 0,
                size,
            },
        })
        .collect();
    device
        .bind_group_create(&BindGroupDesc {
            label: "spec/group",
            layout,
            entries: &entries,
        })
        .unwrap()
}

/// A compute pass that sets `group` with `offsets` and dispatches once, in an encoder submitted after it.
fn dispatch(
    device: &mut NullDevice,
    pipeline: ComputePipelineId,
    group: BindGroupId,
    offsets: &[u32],
) -> Result<(), DeviceError> {
    let encoder = device.encoder_begin("frame").unwrap();
    let result = device.compute_pass(
        encoder,
        &ComputePassDesc {
            label: "spec",
            timestamp: None,
        },
        &[
            ComputeCommand::SetPipeline(pipeline),
            ComputeCommand::SetBindGroup {
                index: 0,
                group,
                offset_first: 0,
                offset_count: offsets.len() as u32,
            },
            ComputeCommand::Dispatch { x: 1, y: 1, z: 1 },
        ],
        offsets,
    );
    device.submit(encoder).unwrap();
    result
}

#[test]
fn a_compute_pass_is_refused_for_an_offset_off_the_alignment_or_past_the_buffer_s_end() {
    let mut device = NullDevice::new();
    let pipeline = kernel(&mut device);
    // the review's scenario: 64 bytes a repetition, two repetitions, 64 bytes apart
    let packed = buffer(&mut device, 128, buffer_usage::UNIFORM);
    let packed = group(&mut device, &[uniform(0)], &[(0, packed, 64)]);
    assert_eq!(dispatch(&mut device, pipeline, packed, &[0]), Ok(()));
    assert_eq!(
        dispatch(&mut device, pipeline, packed, &[64]),
        Err(DeviceError::BadDescriptor),
        "an offset of 64: not a multiple of {ALIGN}"
    );

    // aligned: two repetitions 256 bytes apart in a buffer of 256 + 64 bytes; one byte short is refused
    let whole = buffer(&mut device, u64::from(ALIGN) + 64, buffer_usage::UNIFORM);
    let whole = group(&mut device, &[uniform(0)], &[(0, whole, 64)]);
    assert_eq!(dispatch(&mut device, pipeline, whole, &[0]), Ok(()));
    assert_eq!(dispatch(&mut device, pipeline, whole, &[ALIGN]), Ok(()));
    assert_eq!(
        dispatch(&mut device, pipeline, whole, &[2 * ALIGN]),
        Err(DeviceError::BadDescriptor),
        "past the end"
    );
    let short = buffer(&mut device, u64::from(ALIGN) + 63, buffer_usage::UNIFORM);
    let short = group(&mut device, &[uniform(0)], &[(0, short, 64)]);
    assert_eq!(dispatch(&mut device, pipeline, short, &[0]), Ok(()));
    assert_eq!(
        dispatch(&mut device, pipeline, short, &[ALIGN]),
        Err(DeviceError::BadDescriptor),
        "one byte short"
    );

    // a binding to the buffer's end has no room for any offset but 0
    let rest = buffer(&mut device, 1024, buffer_usage::STORAGE);
    let rest = group(&mut device, &[storage(0)], &[(0, rest, 0)]);
    assert_eq!(dispatch(&mut device, pipeline, rest, &[0]), Ok(()));
    assert_eq!(
        dispatch(&mut device, pipeline, rest, &[ALIGN]),
        Err(DeviceError::BadDescriptor)
    );

    // as many offsets as the layout has dynamic bindings
    assert_eq!(
        dispatch(&mut device, pipeline, whole, &[]),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(
        dispatch(&mut device, pipeline, whole, &[0, 0]),
        Err(DeviceError::BadDescriptor)
    );

    // what was refused logged nothing: the passes that were accepted, one dispatch each
    let accepted = device.log().computes.len();
    assert_eq!(accepted, 5);
    assert!(device.log().computes.iter().all(|pass| pass.dispatches.len() == 1));
}

#[test]
fn the_offsets_go_to_the_dynamic_bindings_in_binding_order() {
    let mut device = NullDevice::new();
    let pipeline = kernel(&mut device);
    // binding 0: a 64-byte block with no room past it; binding 2: room for a second repetition. Listed 2 first.
    let small = buffer(&mut device, 64, buffer_usage::UNIFORM);
    let large = buffer(&mut device, u64::from(ALIGN) + 32, buffer_usage::STORAGE);
    let both = group(
        &mut device,
        &[storage(2), uniform(0)],
        &[(2, large, 32), (0, small, 64)],
    );
    assert_eq!(dispatch(&mut device, pipeline, both, &[0, ALIGN]), Ok(()));
    assert_eq!(
        dispatch(&mut device, pipeline, both, &[ALIGN, 0]),
        Err(DeviceError::BadDescriptor),
        "256 is binding 0's offset, past its buffer"
    );
    // a group of a layout with no dynamic binding takes none
    let plain = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "spec/plain",
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: shader_stage::COMPUTE,
                ty: BindingType::UniformBuffer {
                    dynamic_offset: false,
                    min_size: 0,
                },
            }],
        })
        .unwrap();
    let plain = device
        .bind_group_create(&BindGroupDesc {
            label: "spec/plain",
            layout: plain,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: small,
                    offset: 0,
                    size: 0,
                },
            }],
        })
        .unwrap();
    assert_eq!(dispatch(&mut device, pipeline, plain, &[]), Ok(()));
    assert_eq!(
        dispatch(&mut device, pipeline, plain, &[0]),
        Err(DeviceError::BadDescriptor)
    );
}

/// A ready full-screen pipeline and a view of a target it draws into.
fn fullscreen(device: &mut NullDevice) -> (PipelineId, TextureViewId) {
    let shader = device
        .shader_create(&ShaderDesc {
            label: "spec/draw",
            wgsl: "// draw",
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&RenderPipelineDesc {
            label: "spec/draw",
            shader,
            vertex_entry: "vs",
            fragment_entry: Some("fs"),
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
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
    let texture = device
        .texture_create(&TextureDesc {
            label: "spec/target",
            width: 16,
            height: 16,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: render_device::texture_usage::RENDER_ATTACHMENT,
        })
        .unwrap();
    let view = device
        .texture_view_create(texture, &TextureViewDesc::layer("spec/target", 0))
        .unwrap();
    device.poll();
    (pipeline, view)
}

#[test]
fn a_render_pass_is_refused_for_the_same_offsets() {
    let mut device = NullDevice::new();
    let (pipeline, view) = fullscreen(&mut device);
    let block = buffer(&mut device, u64::from(ALIGN) + 64, buffer_usage::UNIFORM);
    let group = group(&mut device, &[uniform(0)], &[(0, block, 64)]);
    let mut draw = |offsets: &[u32]| {
        let encoder = device.encoder_begin("frame").unwrap();
        let result = device.render_pass(
            encoder,
            &RenderPassDesc {
                label: "spec",
                color: &[ColorAttachment {
                    view,
                    load: ColorLoad::Clear([0.0; 4]),
                    store: true,
                }],
                depth: None,
                timestamp: None,
            },
            &[
                PassCommand::SetPipeline(pipeline),
                PassCommand::SetBindGroup {
                    index: 0,
                    group,
                    offset_first: 0,
                    offset_count: 1,
                },
                PassCommand::Draw {
                    first_vertex: 0,
                    vertex_count: 3,
                    first_instance: 0,
                    instance_count: 1,
                },
            ],
            offsets,
        );
        device.submit(encoder).unwrap();
        result
    };
    assert_eq!(draw(&[0]), Ok(()));
    assert_eq!(draw(&[ALIGN]), Ok(()));
    assert_eq!(draw(&[64]), Err(DeviceError::BadDescriptor), "off the alignment");
    assert_eq!(draw(&[2 * ALIGN]), Err(DeviceError::BadDescriptor), "past the end");
    assert_eq!(draw(&[]), Err(DeviceError::BadDescriptor), "an offset short of the slice");
    assert_eq!(device.log().passes.len(), 2);
}
