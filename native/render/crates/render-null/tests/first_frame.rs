//! What the core frame draws with on the recording device (task F28): every target format Babylon's frame uses, made
//! and drawn into; a colour pass's draws in the log with its targets' loads and stores; a pipeline whose targets do not
//! match its pass refused, as WebGPU refuses it; and pass timings on the device's own clock, frames late.

use render_device::{
    buffer_usage, texture_usage, Caps, ColorAttachment, ColorLoad, ColorTarget, CompareFunction,
    CullMode, DepthAttachment, DepthLoad, DepthState, Device, DeviceError, FrontFace, IndexFormat,
    PassCommand, PipelineId, PresentMode, RenderPassDesc, RenderPipelineDesc, ShaderDesc,
    SurfaceDesc, TextureDesc, TextureDimension, TextureFormat, TextureViewDesc, TextureViewId,
    Timestamp, Topology,
};
use render_null::{
    NullDevice, TextureRecord, DEFAULT_CAPS, DRAW_NANOS, PASS_NANOS, TIMESTAMP_LATENCY,
};

/// Every format the interface names; the first frame's are the two half floats.
const FORMATS: [TextureFormat; 13] = [
    TextureFormat::R8Unorm,
    TextureFormat::Rgba8Unorm,
    TextureFormat::Rgba8UnormSrgb,
    TextureFormat::Bgra8Unorm,
    TextureFormat::Bgra8UnormSrgb,
    TextureFormat::R16Float,
    TextureFormat::Rg16Float,
    TextureFormat::Rgba16Float,
    TextureFormat::R32Float,
    TextureFormat::Depth16Unorm,
    TextureFormat::Depth24Plus,
    TextureFormat::Depth24PlusStencil8,
    TextureFormat::Depth32Float,
];

fn target(device: &mut NullDevice, label: &str, format: TextureFormat) -> TextureViewId {
    let texture = device
        .texture_create(&TextureDesc {
            label,
            width: 1280,
            height: 720,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format,
            usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
        })
        .unwrap();
    device
        .texture_view_create(texture, &TextureViewDesc::layer(label, 0))
        .unwrap()
}

/// A ready pipeline drawing into `colors`, with `depth` tested when given.
fn pipeline(
    device: &mut NullDevice,
    label: &str,
    colors: &[TextureFormat],
    depth: Option<TextureFormat>,
) -> PipelineId {
    let shader = device
        .shader_create(&ShaderDesc {
            label: "geometry",
            wgsl: "// the geometry template",
        })
        .unwrap();
    let targets: Vec<ColorTarget> = colors
        .iter()
        .map(|&format| ColorTarget {
            format,
            blend: None,
            write_mask: 0xf,
        })
        .collect();
    let pipeline = device
        .render_pipeline_request(&RenderPipelineDesc {
            label,
            shader,
            vertex_entry: "vs",
            fragment_entry: Some("fs"),
            layouts: &[],
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::Back,
            front_face: FrontFace::Cw,
            depth: depth.map(|format| DepthState {
                format,
                write: true,
                compare: CompareFunction::LessEqual,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &targets,
            samples: 1,
        })
        .unwrap();
    device.poll();
    pipeline
}

fn draws(pipeline: PipelineId, n: u32) -> Vec<PassCommand> {
    let mut commands = vec![PassCommand::SetPipeline(pipeline)];
    for i in 0..n {
        commands.push(PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: i,
            instance_count: 1,
        });
    }
    commands
}

fn color(view: TextureViewId) -> ColorAttachment {
    ColorAttachment {
        view,
        load: ColorLoad::Clear([0.0, 0.0, 0.0, 0.0]),
        store: true,
    }
}

#[test]
fn every_format_is_made_and_kept_as_asked() {
    let mut device = NullDevice::new();
    for format in FORMATS {
        let texture = device
            .texture_create(&TextureDesc {
                label: "graph/target",
                width: 640,
                height: 360,
                depth_or_layers: 2,
                mip_levels: 3,
                samples: 1,
                dimension: TextureDimension::D2,
                format,
                usage: texture_usage::RENDER_ATTACHMENT,
            })
            .unwrap();
        assert_eq!(
            device.texture(texture),
            Some(TextureRecord {
                format,
                width: 640,
                height: 360,
                depth_or_layers: 2,
                mip_levels: 3,
                samples: 1,
                dimension: TextureDimension::D2,
                usage: texture_usage::RENDER_ATTACHMENT,
            })
        );
        device.texture_destroy(texture);
        assert_eq!(device.texture(texture), None);
    }
}

#[test]
fn a_colour_pass_into_the_geometry_targets_logs_its_draws_and_its_targets() {
    let mut device = NullDevice::new();
    // Babylon's geometry targets (geometryPasses.ts 223 to 238): view depth, normals, linear velocity, albedo.
    let formats = [
        TextureFormat::R16Float,
        TextureFormat::Rgba16Float,
        TextureFormat::Rg16Float,
        TextureFormat::Rgba8Unorm,
    ];
    let views: Vec<TextureViewId> = formats
        .iter()
        .map(|&format| target(&mut device, "geometry/target", format))
        .collect();
    let depth = target(&mut device, "geometry/depth", TextureFormat::Depth32Float);
    let pipeline = pipeline(
        &mut device,
        "geometry/basic/opaque",
        &formats,
        Some(TextureFormat::Depth32Float),
    );
    let vertices = device
        .buffer_create(&render_device::BufferDesc {
            label: "mesh/vertices",
            size: 1024,
            usage: buffer_usage::VERTEX,
        })
        .unwrap();
    let indices = device
        .buffer_create(&render_device::BufferDesc {
            label: "mesh/indices",
            size: 1024,
            usage: buffer_usage::INDEX,
        })
        .unwrap();

    let mut attachments: Vec<ColorAttachment> = views.iter().map(|&v| color(v)).collect();
    attachments[3].load = ColorLoad::Load;
    attachments[2].store = false;
    let encoder = device.encoder_begin("frame").unwrap();
    let commands = [
        PassCommand::SetPipeline(pipeline),
        PassCommand::SetVertexBuffer {
            slot: 0,
            buffer: vertices,
            offset: 0,
            size: 0,
        },
        PassCommand::SetIndexBuffer {
            buffer: indices,
            format: IndexFormat::Uint32,
            offset: 0,
            size: 0,
        },
        PassCommand::DrawIndexed {
            first_index: 0,
            index_count: 36,
            base_vertex: 0,
            first_instance: 0,
            instance_count: 8,
        },
        PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 6,
            first_instance: 8,
            instance_count: 2,
        },
    ];
    device
        .render_pass(
            encoder,
            &RenderPassDesc {
                label: "geometry",
                color: &attachments,
                depth: Some(DepthAttachment {
                    view: depth,
                    load: DepthLoad::Clear(1.0),
                    store: true,
                }),
                timestamp: None,
            },
            &commands,
            &[],
        )
        .unwrap();
    device.submit(encoder).unwrap();

    let pass = &device.log().passes[0];
    assert_eq!(pass.color, views);
    assert_eq!(
        pass.color_load,
        vec![
            ColorLoad::Clear([0.0; 4]),
            ColorLoad::Clear([0.0; 4]),
            ColorLoad::Clear([0.0; 4]),
            ColorLoad::Load
        ]
    );
    assert_eq!(pass.color_store, vec![true, true, false, true]);
    assert_eq!(pass.depth_store, Some(true));
    let drawn: Vec<(&str, &str, u32, u32)> = device
        .draws()
        .map(|entry| {
            (
                entry.pass,
                entry.pipeline,
                entry.draw.count,
                entry.draw.instance_count,
            )
        })
        .collect();
    assert_eq!(
        drawn,
        vec![
            ("geometry", "geometry/basic/opaque", 36, 8),
            ("geometry", "geometry/basic/opaque", 6, 2)
        ]
    );
    assert_eq!(
        device.pipeline(pipeline).unwrap().color_formats,
        formats.to_vec()
    );
}

#[test]
fn a_pipeline_whose_targets_do_not_match_the_pass_is_refused() {
    let mut device = NullDevice::new();
    let velocity = target(&mut device, "geometry/velocity", TextureFormat::Rg16Float);
    let depth = target(&mut device, "geometry/depth", TextureFormat::Depth32Float);
    let encoder = device.encoder_begin("frame").unwrap();
    let pass = |depth_view: Option<TextureViewId>| RenderPassDesc {
        label: "geometry",
        color: &[],
        depth: depth_view.map(|view| DepthAttachment {
            view,
            load: DepthLoad::Load,
            store: true,
        }),
        timestamp: None,
    };
    let attachments = [color(velocity)];
    let with_color = |depth_view: Option<TextureViewId>| RenderPassDesc {
        color: &attachments,
        ..pass(depth_view)
    };

    // the format differs
    let wrong = pipeline(&mut device, "wrong", &[TextureFormat::Rgba16Float], None);
    assert_eq!(
        device.render_pass(encoder, &with_color(None), &draws(wrong, 1), &[]),
        Err(DeviceError::BadDescriptor)
    );
    // the count differs
    let two = pipeline(
        &mut device,
        "two",
        &[TextureFormat::Rg16Float, TextureFormat::R16Float],
        None,
    );
    assert_eq!(
        device.render_pass(encoder, &with_color(None), &draws(two, 1), &[]),
        Err(DeviceError::BadDescriptor)
    );
    // a depth test without a depth target, and a depth target of another format
    let tested = pipeline(
        &mut device,
        "tested",
        &[TextureFormat::Rg16Float],
        Some(TextureFormat::Depth24Plus),
    );
    assert_eq!(
        device.render_pass(encoder, &with_color(None), &draws(tested, 1), &[]),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(
        device.render_pass(encoder, &with_color(Some(depth)), &draws(tested, 1), &[]),
        Err(DeviceError::BadDescriptor)
    );
    assert!(device.log().passes.is_empty());
    // the one that matches draws
    let right = pipeline(
        &mut device,
        "right",
        &[TextureFormat::Rg16Float],
        Some(TextureFormat::Depth32Float),
    );
    assert_eq!(
        device.render_pass(encoder, &with_color(Some(depth)), &draws(right, 1), &[]),
        Ok(())
    );
    assert_eq!(device.log().draw_count(), 1);
}

#[test]
fn a_pass_into_the_surface_matches_the_surface_format() {
    let mut device = NullDevice::new();
    // Without a canvas: any target makes a surface here.
    let surface = device.surface_create(&()).unwrap();
    let format = device.surface_format(surface).unwrap();
    device
        .surface_configure(
            surface,
            &SurfaceDesc {
                width: 800,
                height: 600,
                format,
                present_mode: PresentMode::Fifo,
            },
        )
        .unwrap();
    let view = device.surface_acquire(surface).unwrap();
    let present = pipeline(&mut device, "present", &[format], None);
    let other = pipeline(&mut device, "other", &[TextureFormat::Rgba16Float], None);
    let encoder = device.encoder_begin("frame").unwrap();
    let attachments = [color(view)];
    let pass = RenderPassDesc {
        label: "present",
        color: &attachments,
        depth: None,
        timestamp: None,
    };
    assert_eq!(
        device.render_pass(encoder, &pass, &draws(other, 1), &[]),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(
        device.render_pass(encoder, &pass, &draws(present, 1), &[]),
        Ok(())
    );
    device.submit(encoder).unwrap();
    device.frame_end().unwrap();
    assert_eq!(device.log().presents.len(), 1);
}

/// One frame as the core draws it: poll, then a timed pass a tag with `draws[tag]` draws each, submitted, then the
/// frame's end. Returns the timings taken after the poll.
fn frame(
    device: &mut NullDevice,
    view: TextureViewId,
    pipeline: PipelineId,
    counts: &[u32],
) -> Vec<Timestamp> {
    device.poll();
    let mut out = [Timestamp::default(); 16];
    let taken = device.timestamps_take(&mut out);
    let encoder = device.encoder_begin("frame").unwrap();
    let attachments = [color(view)];
    for (tag, &n) in counts.iter().enumerate() {
        device
            .render_pass(
                encoder,
                &RenderPassDesc {
                    label: "colour",
                    color: &attachments,
                    depth: None,
                    timestamp: Some(tag as u32 + 1),
                },
                &draws(pipeline, n),
                &[],
            )
            .unwrap();
    }
    device.submit(encoder).unwrap();
    device.frame_end().unwrap();
    out[..taken].to_vec()
}

#[test]
fn timed_passes_read_back_on_the_device_clock_frames_late() {
    let mut device = NullDevice::new();
    assert!(device.caps().timestamps);
    let view = target(&mut device, "colour", TextureFormat::Rgba16Float);
    let pipeline = pipeline(&mut device, "colour", &[TextureFormat::Rgba16Float], None);

    // Frame 1 times passes of 3 and 0 draws; nothing has arrived at its own poll.
    assert!(frame(&mut device, view, pipeline, &[3, 0]).is_empty());
    // Its timings arrive at the TIMESTAMP_LATENCY-th poll after its end.
    for _ in 1..TIMESTAMP_LATENCY {
        let taken = frame(&mut device, view, pipeline, &[5]);
        assert!(taken.is_empty());
    }
    let taken = frame(&mut device, view, pipeline, &[5]);
    assert_eq!(
        taken,
        vec![
            Timestamp {
                tag: 1,
                nanos: PASS_NANOS + 3 * DRAW_NANOS
            },
            Timestamp {
                tag: 2,
                nanos: PASS_NANOS
            },
        ]
    );
    // and from then on one frame's each frame
    let taken = frame(&mut device, view, pipeline, &[5]);
    assert_eq!(
        taken,
        vec![Timestamp {
            tag: 1,
            nanos: PASS_NANOS + 5 * DRAW_NANOS
        }]
    );
}

#[test]
fn what_does_not_fit_waits_and_a_pass_never_submitted_is_not_timed() {
    let mut device = NullDevice::new();
    let view = target(&mut device, "colour", TextureFormat::Rgba16Float);
    let pipeline = pipeline(&mut device, "colour", &[TextureFormat::Rgba16Float], None);
    let attachments = [color(view)];
    device.poll();
    // one pass submitted, one recorded into an encoder that never is
    let submitted = device.encoder_begin("frame").unwrap();
    let dropped = device.encoder_begin("frame").unwrap();
    for (encoder, tag) in [(submitted, 1), (dropped, 2), (submitted, 3)] {
        device
            .render_pass(
                encoder,
                &RenderPassDesc {
                    label: "colour",
                    color: &attachments,
                    depth: None,
                    timestamp: Some(tag),
                },
                &draws(pipeline, 1),
                &[],
            )
            .unwrap();
    }
    device.submit(submitted).unwrap();
    device.frame_end().unwrap();
    for _ in 0..TIMESTAMP_LATENCY {
        device.poll();
    }
    let mut one = [Timestamp::default(); 1];
    assert_eq!(device.timestamps_take(&mut one), 1);
    assert_eq!(one[0].tag, 1);
    assert_eq!(device.timestamps_take(&mut one), 1);
    assert_eq!(one[0].tag, 3);
    assert_eq!(device.timestamps_take(&mut one), 0);
}

#[test]
fn a_device_without_timestamps_times_nothing() {
    let mut device = NullDevice::with_caps(Caps {
        timestamps: false,
        ..DEFAULT_CAPS
    });
    assert!(!device.caps().timestamps);
    let view = target(&mut device, "colour", TextureFormat::Rgba16Float);
    let pipeline = pipeline(&mut device, "colour", &[TextureFormat::Rgba16Float], None);
    for _ in 0..10 {
        assert!(frame(&mut device, view, pipeline, &[2, 1]).is_empty());
    }
    // the passes were drawn all the same
    assert_eq!(device.log().passes.len(), 20);
}
