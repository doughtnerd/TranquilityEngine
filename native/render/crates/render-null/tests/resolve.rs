//! The null device's resolve targets (task D1b): a render pass whose multisampled colour attachments are resolved at
//! its end (`Device::render_pass_resolved`) is checked as WebGPU checks it and logged (`PassRecord::color_resolve`); a
//! refused one logs nothing.

use render_device::{
    texture_usage, ColorAttachment, ColorLoad, Device, DeviceError, RenderPassDesc, TextureAspect,
    TextureDesc, TextureDimension, TextureFormat, TextureViewDesc, TextureViewDimension,
    TextureViewId,
};
use render_null::NullDevice;

/// A texture of `format`, `samples` and `layers`, `size` square, and the view of its first layer.
fn target(
    device: &mut NullDevice,
    format: TextureFormat,
    samples: u32,
    size: u32,
    layers: u32,
) -> TextureViewId {
    let texture = device
        .texture_create(&TextureDesc {
            label: "test/target/t",
            width: size,
            height: size,
            depth_or_layers: layers,
            mip_levels: 1,
            samples,
            dimension: TextureDimension::D2,
            format,
            usage: texture_usage::RENDER_ATTACHMENT,
        })
        .unwrap();
    device
        .texture_view_create(
            texture,
            &TextureViewDesc {
                label: "test/target/t",
                dimension: if layers == 1 {
                    TextureViewDimension::D2
                } else {
                    TextureViewDimension::D2Array
                },
                aspect: TextureAspect::All,
                base_mip: 0,
                mip_count: 0,
                base_layer: 0,
                layer_count: 0,
            },
        )
        .unwrap()
}

fn attachment(view: TextureViewId) -> ColorAttachment {
    ColorAttachment {
        view,
        load: ColorLoad::Clear([0.0; 4]),
        store: false,
    }
}

/// Records a pass of `colour` resolved into `resolve`.
fn pass(
    device: &mut NullDevice,
    colour: &[ColorAttachment],
    resolve: &[TextureViewId],
) -> Result<(), DeviceError> {
    let encoder = device.encoder_begin("test").unwrap();
    let result = device.render_pass_resolved(
        encoder,
        &RenderPassDesc {
            label: "test/pass/resolve",
            color: colour,
            depth: None,
            timestamp: None,
        },
        resolve,
        &[],
        &[],
    );
    device.submit(encoder).unwrap();
    result
}

#[test]
fn a_resolved_pass_logs_each_attachments_resolve_target_and_an_unresolved_one_none() {
    let mut device = NullDevice::new();
    let msaa = target(&mut device, TextureFormat::Rgba16Float, 4, 64, 1);
    let other = target(&mut device, TextureFormat::Rgba8Unorm, 4, 64, 1);
    let into = target(&mut device, TextureFormat::Rgba16Float, 1, 64, 1);
    pass(
        &mut device,
        &[attachment(other), attachment(msaa)],
        &[TextureViewId::NULL, into],
    )
    .unwrap();
    // a shorter slice: the attachments past it resolve nothing
    pass(&mut device, &[attachment(msaa), attachment(other)], &[into]).unwrap();
    let plain = target(&mut device, TextureFormat::Rgba16Float, 1, 64, 1);
    let encoder = device.encoder_begin("test").unwrap();
    device
        .render_pass(
            encoder,
            &RenderPassDesc {
                label: "test/pass/plain",
                color: &[attachment(plain)],
                depth: None,
                timestamp: None,
            },
            &[],
            &[],
        )
        .unwrap();
    device.submit(encoder).unwrap();
    let passes = &device.log().passes;
    assert_eq!(passes[0].color_resolve, [TextureViewId::NULL, into]);
    assert_eq!(passes[1].color_resolve, [into, TextureViewId::NULL]);
    assert_eq!(passes[2].color_resolve, [TextureViewId::NULL]);
}

#[test]
fn a_resolve_webgpu_refuses_is_refused_and_logs_nothing() {
    let mut device = NullDevice::new();
    let msaa = target(&mut device, TextureFormat::Rgba16Float, 4, 64, 1);
    let single = target(&mut device, TextureFormat::Rgba16Float, 1, 64, 1);
    let cases = [
        (
            "into a multisampled texture",
            msaa,
            target(&mut device, TextureFormat::Rgba16Float, 4, 64, 1),
        ),
        (
            "into another format",
            msaa,
            target(&mut device, TextureFormat::Rgba8Unorm, 1, 64, 1),
        ),
        (
            "into another size",
            msaa,
            target(&mut device, TextureFormat::Rgba16Float, 1, 32, 1),
        ),
        (
            "from a single-sampled attachment",
            single,
            target(&mut device, TextureFormat::Rgba16Float, 1, 64, 1),
        ),
        (
            "of a format that does not resolve",
            target(&mut device, TextureFormat::R32Float, 4, 64, 1),
            target(&mut device, TextureFormat::R32Float, 1, 64, 1),
        ),
        (
            "into a view of two layers",
            msaa,
            target(&mut device, TextureFormat::Rgba16Float, 1, 64, 2),
        ),
    ];
    for (case, from, into) in cases {
        assert_eq!(
            pass(&mut device, &[attachment(from)], &[into]),
            Err(DeviceError::BadDescriptor),
            "{case}"
        );
    }
    let into = target(&mut device, TextureFormat::Rgba16Float, 1, 64, 1);
    assert_eq!(
        pass(&mut device, &[attachment(msaa)], &[into, into]),
        Err(DeviceError::BadDescriptor),
        "more resolves than attachments"
    );
    assert_eq!(
        pass(&mut device, &[attachment(msaa)], &[TextureViewId(9999)]),
        Err(DeviceError::BadHandle),
        "a dead resolve view"
    );
    assert!(device.log().passes.is_empty());
}
