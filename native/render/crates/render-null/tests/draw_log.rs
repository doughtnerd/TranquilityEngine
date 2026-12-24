//! The recording device through the interface the core uses (`render_device::Device`): a pass with one draw comes
//! back from the log as it was given, and the two rules the core's logic leans on hold (a pipeline is pending until
//! polled; a pass that sets a pipeline which is not ready is refused).

use render_device::{
    buffer_usage, texture_usage, BufferDesc, CompareFunction, CullMode, DepthAttachment, DepthLoad,
    DepthState, Device, DeviceError, FrontFace, IndexFormat, PassCommand, PipelineState,
    RenderPassDesc, RenderPipelineDesc, ShaderDesc, TextureDesc, TextureDimension, TextureFormat,
    TextureViewDesc, Topology,
};
use render_null::NullDevice;

fn depth_pipeline_desc(shader: render_device::ShaderId) -> RenderPipelineDesc<'static> {
    RenderPipelineDesc {
        label: "cascades/casters/opaque",
        shader,
        vertex_entry: "vs",
        fragment_entry: None,
        layouts: &[],
        vertex_buffers: &[],
        topology: Topology::TriangleList,
        cull: CullMode::Back,
        front_face: FrontFace::Cw,
        depth: Some(DepthState {
            format: TextureFormat::Depth32Float,
            write: true,
            compare: CompareFunction::Less,
            bias: 0,
            bias_slope_scale: 0.0,
            bias_clamp: 0.0,
        }),
        color_targets: &[],
        samples: 1,
    }
}

#[test]
fn a_pass_with_one_draw_reads_back_from_the_log() {
    let mut device = NullDevice::new();
    let shader = device
        .shader_create(&ShaderDesc {
            label: "caster",
            wgsl: "// the caster shader",
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&depth_pipeline_desc(shader))
        .unwrap();
    device.poll();
    assert_eq!(device.render_pipeline_state(pipeline), PipelineState::Ready);

    let vertices = device
        .buffer_create(&BufferDesc {
            label: "mesh/vertices",
            size: 36 * 12,
            usage: buffer_usage::VERTEX | buffer_usage::COPY_DST,
        })
        .unwrap();
    let indices = device
        .buffer_create(&BufferDesc {
            label: "mesh/indices",
            size: 36 * 2,
            usage: buffer_usage::INDEX | buffer_usage::COPY_DST,
        })
        .unwrap();
    let atlas = device
        .texture_create(&TextureDesc {
            label: "cascades/atlas",
            width: 2048,
            height: 2048,
            depth_or_layers: 4,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Depth32Float,
            usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
        })
        .unwrap();
    let layer = device
        .texture_view_create(atlas, &TextureViewDesc::layer("cascades/atlas/2", 2))
        .unwrap();

    let encoder = device.encoder_begin("cascades").unwrap();
    device
        .render_pass(
            encoder,
            &RenderPassDesc {
                label: "cascades/casters/2",
                color: &[],
                depth: Some(DepthAttachment {
                    view: layer,
                    load: DepthLoad::Clear(1.0),
                    store: true,
                }),
                timestamp: Some(7),
            },
            &[
                PassCommand::SetPipeline(pipeline),
                PassCommand::SetVertexBuffer {
                    slot: 0,
                    buffer: vertices,
                    offset: 0,
                    size: 0,
                },
                PassCommand::SetIndexBuffer {
                    buffer: indices,
                    format: IndexFormat::Uint16,
                    offset: 0,
                    size: 0,
                },
                PassCommand::DrawIndexed {
                    first_index: 0,
                    index_count: 36,
                    base_vertex: 0,
                    first_instance: 5,
                    instance_count: 12,
                },
            ],
            &[],
        )
        .unwrap();
    assert!(!device.log().passes[0].submitted);
    device.submit(encoder).unwrap();
    device.frame_end().unwrap();

    let log = device.take_log();
    assert_eq!((log.passes.len(), log.submits, log.frames), (1, 1, 1));
    assert_eq!((log.draw_count(), log.instance_count()), (1, 12));
    let pass = &log.passes[0];
    assert_eq!(pass.label, "cascades/casters/2");
    assert_eq!(pass.depth, Some(layer));
    assert!(pass.color.is_empty());
    assert_eq!(pass.timestamp, Some(7));
    assert!(pass.submitted);
    let draw = pass.draws[0];
    assert_eq!(draw.pipeline, pipeline);
    assert_eq!(draw.vertex_buffers[0], vertices);
    assert_eq!(draw.index_buffer, indices);
    assert_eq!(draw.index_format, Some(IndexFormat::Uint16));
    assert_eq!(
        (
            draw.first,
            draw.count,
            draw.first_instance,
            draw.instance_count
        ),
        (0, 36, 5, 12)
    );
    // the log was handed over: the device starts an empty one
    assert!(device.log().passes.is_empty());
}

#[test]
fn a_pipeline_is_pending_until_polled_and_a_pass_that_sets_it_before_is_refused() {
    let mut device = NullDevice::new();
    let shader = device
        .shader_create(&ShaderDesc {
            label: "caster",
            wgsl: "// the caster shader",
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&depth_pipeline_desc(shader))
        .unwrap();
    assert_eq!(
        device.render_pipeline_state(pipeline),
        PipelineState::Pending
    );

    let encoder = device.encoder_begin("cascades").unwrap();
    let pass = RenderPassDesc {
        label: "cascades/casters/0",
        color: &[],
        depth: None,
        timestamp: None,
    };
    let commands = [
        PassCommand::SetPipeline(pipeline),
        PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: 0,
            instance_count: 1,
        },
    ];
    assert_eq!(
        device.render_pass(encoder, &pass, &commands, &[]),
        Err(DeviceError::BadHandle)
    );
    assert!(device.log().passes.is_empty());

    device.poll();
    assert_eq!(device.render_pass(encoder, &pass, &commands, &[]), Ok(()));
    assert_eq!(device.log().draw_count(), 1);
}

#[test]
fn an_imported_texture_is_found_by_its_slot_and_replaced_by_the_next_import() {
    let mut device = NullDevice::new();
    let desc = TextureDesc {
        label: "cascades/atlas",
        width: 1024,
        height: 1024,
        depth_or_layers: 4,
        mip_levels: 1,
        samples: 1,
        dimension: TextureDimension::D2,
        format: TextureFormat::Depth32Float,
        usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
    };
    assert_eq!(device.texture_imported(3), None);
    let first = device.texture_import(3, &(), Some(&desc)).unwrap();
    assert_eq!(device.texture_imported(3), Some(first));
    // without a descriptor, as the web boundary imports (ruling R37: the handle says what the texture is)
    let second = device.texture_import(3, &(), None).unwrap();
    assert_ne!(first, second);
    assert_eq!(device.texture_imported(3), Some(second));
    // another slot is its own
    let other = device.texture_import(4, &(), None).unwrap();
    assert_eq!(device.texture_imported(3), Some(second));
    assert_eq!(device.texture_imported(4), Some(other));
    device.texture_destroy(second);
    assert_eq!(device.texture_imported(3), None);
    assert_eq!(device.texture_imported(4), Some(other));
}
