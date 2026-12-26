//! Layered textures on the recording device (CM2, seam S0b): a pass draws into one layer of a depth array and the log
//! says which; views of a range, a cube and a face are checked against the texture; a copy of a layer is checked as
//! WebGPU checks it and logged where it falls among the passes; `float32_filterable` is what the device was made with.

use render_device::{
    texture_usage, Caps, CompareFunction, CullMode, DepthAttachment, DepthLoad, DepthState, Device,
    DeviceError, FrontFace, PassCommand, RenderPassDesc, RenderPipelineDesc, ShaderDesc,
    TextureCopy, TextureDesc, TextureDimension, TextureFormat, TextureId, TextureViewDesc,
    TextureViewDimension, Topology,
};
use render_null::{NullDevice, ViewRecord, DEFAULT_CAPS};

/// A depth array of `layers` layers at 1024, drawn into, sampled and copied.
fn depth_array(device: &mut NullDevice, label: &str, layers: u32) -> TextureId {
    device
        .texture_create(&TextureDesc {
            label,
            width: 1024,
            height: 1024,
            depth_or_layers: layers,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Depth32Float,
            usage: texture_usage::RENDER_ATTACHMENT
                | texture_usage::TEXTURE_BINDING
                | texture_usage::COPY_SRC
                | texture_usage::COPY_DST,
        })
        .unwrap()
}

/// A ready depth-only pipeline into `Depth32Float`.
fn depth_pipeline(device: &mut NullDevice) -> render_device::PipelineId {
    let shader = device
        .shader_create(&ShaderDesc {
            label: "shadow/caster",
            wgsl: "// the caster shader",
        })
        .unwrap();
    let pipeline = device
        .render_pipeline_request(&RenderPipelineDesc {
            label: "shadow/caster/opaque",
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
                compare: CompareFunction::LessEqual,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &[],
            samples: 1,
        })
        .unwrap();
    device.poll();
    pipeline
}

#[test]
fn a_pass_drawing_into_layer_two_of_a_depth_array_logs_the_layer_it_drew() {
    let mut device = NullDevice::new();
    let map = depth_array(&mut device, "shadow/target/cascades", 4);
    let pipeline = depth_pipeline(&mut device);
    let layer = device
        .texture_view_create(map, &TextureViewDesc::layer("shadow/layer", 2))
        .unwrap();
    let encoder = device.encoder_begin("frame").unwrap();
    device
        .render_pass(
            encoder,
            &RenderPassDesc {
                label: "shadow",
                color: &[],
                depth: Some(DepthAttachment {
                    view: layer,
                    load: DepthLoad::Clear(1.0),
                    store: true,
                }),
                timestamp: None,
            },
            &[
                PassCommand::SetPipeline(pipeline),
                PassCommand::Draw {
                    first_vertex: 0,
                    vertex_count: 3,
                    first_instance: 0,
                    instance_count: 1,
                },
            ],
            &[],
        )
        .unwrap();
    // destroyed after the pass: the log still says what the pass drew into
    device.texture_view_destroy(layer);
    let pass = &device.log().passes[0];
    assert_eq!(
        pass.depth_view,
        Some(ViewRecord {
            texture: map,
            dimension: TextureViewDimension::D2,
            base_layer: 2,
            layer_count: 1,
            base_mip: 0,
            mip_count: 1,
        })
    );
    assert!(pass.color_views.is_empty());
    assert_eq!(pass.draws.len(), 1);
}

#[test]
fn views_of_a_range_a_cube_and_a_face_are_made_inside_the_texture_and_refused_past_it() {
    let mut device = NullDevice::new();
    let cascades = depth_array(&mut device, "shadow/target/cascades", 4);
    let range = device
        .texture_view_create(cascades, &TextureViewDesc::layers("shadow/sampled", 0, 4))
        .unwrap();
    assert_eq!(
        device
            .view(range)
            .map(|v| (v.dimension, v.base_layer, v.layer_count)),
        Some((TextureViewDimension::D2Array, 0, 4))
    );
    for refused in [
        TextureViewDesc::layer("past", 4),
        TextureViewDesc::layers("past", 2, 3),
        TextureViewDesc::cube("four layers", 0),
        // inside the texture, of a shape its dimension cannot have
        TextureViewDesc {
            layer_count: 2,
            ..TextureViewDesc::layer("a 2D view of two layers", 0)
        },
        TextureViewDesc {
            dimension: TextureViewDimension::Cube,
            ..TextureViewDesc::layers("a cube of four layers", 0, 4)
        },
    ] {
        assert_eq!(
            device.texture_view_create(cascades, &refused),
            Err(DeviceError::BadDescriptor),
            "{}",
            refused.label
        );
    }
    let points = depth_array(&mut device, "shadow/target/point", 12);
    let cube = device
        .texture_view_create(points, &TextureViewDesc::cube("shadow/point", 1))
        .unwrap();
    assert_eq!(
        device
            .view(cube)
            .map(|v| (v.dimension, v.base_layer, v.layer_count)),
        Some((TextureViewDimension::Cube, 6, 6))
    );
    let face = device
        .texture_view_create(points, &TextureViewDesc::face("shadow/point/face", 1, 4))
        .unwrap();
    assert_eq!(
        device
            .view(face)
            .map(|v| (v.dimension, v.base_layer, v.layer_count)),
        Some((TextureViewDimension::D2, 10, 1))
    );
}

#[test]
fn a_layer_saved_and_restored_by_copy_is_logged_around_the_pass_between() {
    let mut device = NullDevice::new();
    let map = depth_array(&mut device, "shadow/target/cascades", 4);
    let saved = depth_array(&mut device, "shadow/target/cascades.saved", 1);
    let pipeline = depth_pipeline(&mut device);
    let layer = device
        .texture_view_create(map, &TextureViewDesc::layer("shadow/layer", 2))
        .unwrap();
    let encoder = device.encoder_begin("frame").unwrap();
    // save layer 2, draw the movers over it, restore it
    device
        .texture_copy(encoder, &TextureCopy::layer(map, 2, saved, 0))
        .unwrap();
    device
        .render_pass(
            encoder,
            &RenderPassDesc {
                label: "shadow/movers",
                color: &[],
                depth: Some(DepthAttachment {
                    view: layer,
                    load: DepthLoad::Load,
                    store: true,
                }),
                timestamp: None,
            },
            &[PassCommand::SetPipeline(pipeline)],
            &[],
        )
        .unwrap();
    device
        .texture_copy(encoder, &TextureCopy::layer(saved, 0, map, 2))
        .unwrap();
    device.submit(encoder).unwrap();

    let copies = &device.log().copies;
    assert_eq!(copies.len(), 2);
    assert_eq!(copies[0].copy, TextureCopy::layer(map, 2, saved, 0));
    assert_eq!(copies[0].passes, 0, "saved before the movers' pass");
    assert_eq!(copies[1].copy, TextureCopy::layer(saved, 0, map, 2));
    assert_eq!(copies[1].passes, 1, "restored after it");
    assert_eq!(copies[1].extent, [1024, 1024]);
    assert!(copies.iter().all(|copy| copy.encoder == encoder));
}

#[test]
fn a_copy_webgpu_refuses_or_into_a_closed_encoder_logs_nothing() {
    let mut device = NullDevice::new();
    let map = depth_array(&mut device, "shadow/target/cascades", 4);
    let small = device
        .texture_create(&TextureDesc {
            label: "small",
            width: 512,
            height: 512,
            depth_or_layers: 1,
            mip_levels: 1,
            samples: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Depth32Float,
            usage: texture_usage::COPY_DST,
        })
        .unwrap();
    let encoder = device.encoder_begin("frame").unwrap();
    assert_eq!(
        device.texture_copy(encoder, &TextureCopy::layer(map, 0, small, 0)),
        Err(DeviceError::BadDescriptor)
    );
    assert_eq!(
        device.texture_copy(encoder, &TextureCopy::layer(map, 1, map, 1)),
        Err(DeviceError::BadDescriptor)
    );
    device.submit(encoder).unwrap();
    assert_eq!(
        device.texture_copy(encoder, &TextureCopy::layer(map, 0, map, 1)),
        Err(DeviceError::BadHandle)
    );
    let open = device.encoder_begin("frame").unwrap();
    device.texture_destroy(map);
    assert_eq!(
        device.texture_copy(open, &TextureCopy::layer(map, 0, map, 1)),
        Err(DeviceError::BadHandle)
    );
    assert!(device.log().copies.is_empty());
}

#[test]
fn float32_filterable_is_what_the_device_was_made_with() {
    assert!(NullDevice::new().caps().float32_filterable);
    let without = NullDevice::with_caps(Caps {
        float32_filterable: false,
        ..DEFAULT_CAPS
    });
    assert!(!without.caps().float32_filterable);
}
