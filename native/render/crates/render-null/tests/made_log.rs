//! The recording device's log of what it made (task C12): every object a `*_create` or `*_request` makes is logged
//! with its kind, its id and its label, in call order; a refused call logs nothing; and every draw reads back with its
//! pass's label and its pipeline's (`NullDevice::draws`, what `RenderDiagnostics.draws` reports).

use render_device::{
    buffer_usage, shader_stage, texture_usage, AddressMode, BindGroupDesc, BindGroupEntry,
    BindGroupLayoutDesc, BindGroupLayoutEntry, BindingResource, BindingType, BufferDesc, BufferId,
    ColorAttachment, ColorLoad, ColorTarget, CullMode, Device, FilterMode, FrontFace, PassCommand,
    RenderPassDesc, RenderPipelineDesc, SamplerBinding, SamplerDesc, ShaderDesc, TextureDesc,
    TextureDimension, TextureFormat, TextureSampleType, TextureViewDesc, TextureViewDimension,
    Topology,
};
use render_null::{MadeKind, MadeRecord, NullDevice};

fn texture(label: &str) -> TextureDesc<'_> {
    TextureDesc {
        label,
        width: 64,
        height: 64,
        depth_or_layers: 1,
        mip_levels: 1,
        samples: 1,
        dimension: TextureDimension::D2,
        format: TextureFormat::Rgba8Unorm,
        usage: texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING,
    }
}

fn pipeline_desc(label: &str, shader: render_device::ShaderId) -> RenderPipelineDesc<'_> {
    RenderPipelineDesc {
        label,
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
            write_mask: 0xF,
        }],
        samples: 1,
    }
}

fn made(kind: MadeKind, id: u32, label: &str) -> MadeRecord {
    MadeRecord {
        kind,
        id,
        label: String::from(label),
    }
}

#[test]
fn every_object_made_is_logged_with_its_kind_id_and_label_in_call_order() {
    let mut device = NullDevice::new();
    let buffer = device
        .buffer_create(&BufferDesc {
            label: "geometry/meshes/rock.glb",
            size: 256,
            usage: buffer_usage::VERTEX,
        })
        .unwrap();
    let tex = device.texture_create(&texture("post/bloom/mip0")).unwrap();
    let view = device
        .texture_view_create(tex, &TextureViewDesc::layer("post/bloom/mip0-view", 0))
        .unwrap();
    let sampler = device
        .sampler_create(&SamplerDesc {
            label: "post/bloom/linear",
            address: [AddressMode::ClampToEdge; 3],
            mag: FilterMode::Linear,
            min: FilterMode::Linear,
            mip: FilterMode::Linear,
            compare: None,
            lod_min: 0.0,
            lod_max: 32.0,
            anisotropy: 1,
        })
        .unwrap();
    let shader = device
        .shader_create(&ShaderDesc {
            label: "post/bloom/shader",
            wgsl: "// bloom",
        })
        .unwrap();
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "post/bloom/layout",
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: shader_stage::FRAGMENT,
                    ty: BindingType::Texture {
                        sample: TextureSampleType::Float { filterable: true },
                        dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: shader_stage::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBinding::Filtering),
                },
            ],
        })
        .unwrap();
    let group = device
        .bind_group_create(&BindGroupDesc {
            label: "post/bloom/group",
            layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: BindingResource::TextureView(view),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: BindingResource::Sampler(sampler),
                },
            ],
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&pipeline_desc("post/bloom/down", shader))
        .unwrap();
    // an encoder is a frame's recording, not an object kept: its passes carry their own labels
    device.encoder_begin("post").unwrap();

    assert_eq!(
        device.log().made,
        [
            made(MadeKind::Buffer, buffer.0, "geometry/meshes/rock.glb"),
            made(MadeKind::Texture, tex.0, "post/bloom/mip0"),
            made(MadeKind::View, view.0, "post/bloom/mip0-view"),
            made(MadeKind::Sampler, sampler.0, "post/bloom/linear"),
            made(MadeKind::Shader, shader.0, "post/bloom/shader"),
            made(MadeKind::BindGroupLayout, layout.0, "post/bloom/layout"),
            made(MadeKind::BindGroup, group.0, "post/bloom/group"),
            made(MadeKind::Pipeline, pipeline.0, "post/bloom/down"),
        ]
    );
    let textures: Vec<_> = device
        .log()
        .made_of(MadeKind::Texture)
        .map(|m| m.label.as_str())
        .collect();
    assert_eq!(textures, ["post/bloom/mip0"]);

    // the log is handed over with the rest, and the next one starts empty
    assert_eq!(device.take_log().made.len(), 8);
    assert!(device.log().made.is_empty());
}

#[test]
fn a_refused_call_makes_nothing_and_logs_nothing() {
    let mut device = NullDevice::new();
    // a buffer of no bytes
    assert!(device
        .buffer_create(&BufferDesc {
            label: "test/refused/empty",
            size: 0,
            usage: buffer_usage::UNIFORM,
        })
        .is_err());
    // a view of a texture this device did not make
    assert!(device
        .texture_view_create(
            render_device::TextureId(99),
            &TextureViewDesc::layer("test/refused/view", 0)
        )
        .is_err());
    // a group naming a dead buffer
    let layout = device
        .bind_group_layout_create(&BindGroupLayoutDesc {
            label: "test/refused/layout",
            entries: &[],
        })
        .unwrap();
    assert!(device
        .bind_group_create(&BindGroupDesc {
            label: "test/refused/group",
            layout,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer {
                    buffer: BufferId(77),
                    offset: 0,
                    size: 0,
                },
            }],
        })
        .is_err());
    // a pipeline of a shader that does not exist
    assert!(device
        .render_pipeline_request(&pipeline_desc(
            "test/refused/pipeline",
            render_device::ShaderId(55)
        ))
        .is_err());

    let kinds: Vec<_> = device.log().made.iter().map(|m| m.kind).collect();
    assert_eq!(kinds, [MadeKind::BindGroupLayout]);
}

#[test]
fn every_draw_reads_back_with_its_pass_and_its_pipeline_label() {
    let mut device = NullDevice::new();
    let shader = device
        .shader_create(&ShaderDesc {
            label: "geometry/opaque/shader",
            wgsl: "// opaque",
        })
        .unwrap();
    let opaque = device
        .render_pipeline_request(&pipeline_desc("geometry/opaque/lit", shader))
        .unwrap();
    let unlit = device
        .render_pipeline_request(&pipeline_desc("geometry/opaque/unlit", shader))
        .unwrap();
    device.poll();
    let target = device.texture_create(&texture("geometry/target")).unwrap();
    let color = [ColorAttachment {
        view: device
            .texture_view_create(target, &TextureViewDesc::layer("geometry/target", 0))
            .unwrap(),
        load: ColorLoad::Clear([0.0; 4]),
        store: true,
    }];
    let encoder = device.encoder_begin("geometry").unwrap();
    let draw = |first_instance, instance_count| PassCommand::Draw {
        first_vertex: 0,
        vertex_count: 3,
        first_instance,
        instance_count,
    };
    let pass = |label| RenderPassDesc {
        label,
        color: &color,
        depth: None,
        timestamp: None,
    };
    device
        .render_pass(
            encoder,
            &pass("geometry/main/camera0"),
            &[
                PassCommand::SetPipeline(opaque),
                draw(0, 10),
                PassCommand::SetPipeline(unlit),
                draw(10, 3),
            ],
            &[],
        )
        .unwrap();
    device
        .render_pass(
            encoder,
            &pass("geometry/main/camera1"),
            &[PassCommand::SetPipeline(opaque), draw(13, 1)],
            &[],
        )
        .unwrap();

    let draws: Vec<_> = device
        .draws()
        .map(|d| {
            (
                d.pass,
                d.pipeline,
                d.draw.first_instance,
                d.draw.instance_count,
            )
        })
        .collect();
    assert_eq!(
        draws,
        [
            ("geometry/main/camera0", "geometry/opaque/lit", 0, 10),
            ("geometry/main/camera0", "geometry/opaque/unlit", 10, 3),
            ("geometry/main/camera1", "geometry/opaque/lit", 13, 1),
        ]
    );

    // a pipeline destroyed since: its draws stay, with no label
    device.render_pipeline_destroy(unlit);
    let labels: Vec<_> = device.draws().map(|d| d.pipeline).collect();
    assert_eq!(labels, ["geometry/opaque/lit", "", "geometry/opaque/lit"]);
}
