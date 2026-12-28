//! Textures, their views and writes, and samplers.

use render_device::{
    texture_usage, AddressMode, Device, FilterMode, SamplerDesc, TextureAspect, TextureCopy,
    TextureDesc, TextureDimension, TextureFormat, TextureId, TextureViewDesc, TextureViewDimension,
    TextureWrite,
};
use render_null::Rule;

use crate::{refused, texture_desc, Stage, SIDE};

/// Each of `descs` is refused by `rule`.
fn none_made(rule: Rule, descs: &[TextureDesc<'_>]) {
    let mut stage = Stage::new();
    for desc in descs {
        refused!(stage.device, rule, stage.device.texture_create(desc));
    }
}

fn made(desc: &TextureDesc<'_>) {
    Stage::new().device.texture_create(desc).unwrap();
}

fn volume(side: u32) -> TextureDesc<'static> {
    TextureDesc {
        width: side,
        depth_or_layers: 4,
        dimension: TextureDimension::D3,
        ..texture_desc()
    }
}

#[test]
fn a_texture_of_no_size_or_past_the_device_s_limits_is_refused() {
    let desc = texture_desc();
    let sized = |width, depth_or_layers| TextureDesc {
        width,
        depth_or_layers,
        ..desc
    };
    none_made(
        Rule::TextureSize,
        &[
            sized(0, 1),
            sized(8193, 1),
            sized(64, 0),
            sized(64, 257),
            volume(2049),
        ],
    );
    made(&sized(8192, 256));
    made(&volume(2048));
}

#[test]
fn a_texture_of_no_levels_or_more_than_its_side_has_is_refused() {
    let levels = |mip_levels| TextureDesc {
        mip_levels,
        ..texture_desc()
    };
    none_made(Rule::TextureLevels, &[levels(0), levels(8)]);
    made(&levels(7)); // 64, 32, 16, 8, 4, 2, 1
}

#[test]
fn a_texture_of_no_usage_or_of_one_its_format_has_not_is_refused() {
    let usage = |usage, format| TextureDesc {
        usage,
        format,
        ..texture_desc()
    };
    let storage = texture_usage::STORAGE_BINDING;
    none_made(
        Rule::TextureUsage,
        &[
            usage(0, TextureFormat::Rgba8Unorm),
            usage(storage, TextureFormat::Depth32Float),
            usage(storage, TextureFormat::Rgba8UnormSrgb),
        ],
    );
    made(&usage(storage, TextureFormat::Rgba16Float));
}

#[test]
fn a_multisampled_texture_of_levels_of_layers_or_of_other_than_4_samples_is_refused() {
    let four = TextureDesc {
        samples: 4,
        ..texture_desc()
    };
    none_made(
        Rule::TextureSamples,
        &[
            TextureDesc { samples: 2, ..four },
            TextureDesc {
                mip_levels: 2,
                ..four
            },
            TextureDesc {
                depth_or_layers: 2,
                ..four
            },
            TextureDesc {
                usage: texture_usage::TEXTURE_BINDING,
                ..four
            },
        ],
    );
    made(&four);
}

#[test]
fn a_volume_of_depth_is_refused() {
    none_made(
        Rule::TextureDepthFormat3d,
        &[TextureDesc {
            format: TextureFormat::Depth16Unorm,
            ..volume(64)
        }],
    );
}

impl Stage {
    fn texture_of(&mut self, desc: &TextureDesc<'_>) -> TextureId {
        self.device.texture_create(desc).unwrap()
    }
}

#[test]
fn a_view_of_levels_or_layers_its_texture_has_not_is_refused() {
    let mut stage = Stage::new();
    let texture = stage.texture_of(&TextureDesc {
        depth_or_layers: 4,
        ..texture_desc()
    });
    for desc in [
        TextureViewDesc::layer("view", 4),
        TextureViewDesc::layers("view", 2, 3),
        TextureViewDesc::layer_mip("view", 0, 1),
    ] {
        refused!(
            stage.device,
            Rule::ViewRange,
            stage.device.texture_view_create(texture, &desc)
        );
    }
}

#[test]
fn a_view_of_a_shape_its_texture_has_not_is_refused() {
    let mut stage = Stage::new();
    let flat = stage.texture_of(&TextureDesc {
        depth_or_layers: 12,
        ..texture_desc()
    });
    let oblong = stage.texture_of(&TextureDesc {
        width: SIDE * 2,
        depth_or_layers: 6,
        ..texture_desc()
    });
    let deep = stage.texture_of(&volume(SIDE));
    let shape = |dimension, layer_count| TextureViewDesc {
        dimension,
        ..TextureViewDesc::layers("view", 0, layer_count)
    };
    use TextureViewDimension::{Cube, CubeArray, D2, D3};
    for (texture, desc) in [
        (flat, shape(D2, 2)),
        (flat, shape(Cube, 4)),
        (flat, shape(CubeArray, 7)),
        (flat, shape(D3, 1)),
        (oblong, shape(Cube, 6)),
        (deep, shape(D2, 1)),
    ] {
        refused!(
            stage.device,
            Rule::ViewShape,
            stage.device.texture_view_create(texture, &desc)
        );
    }
    for (texture, desc) in [(flat, shape(CubeArray, 12)), (deep, shape(D3, 1))] {
        stage.device.texture_view_create(texture, &desc).unwrap();
    }
}

#[test]
fn a_view_of_an_aspect_its_format_has_not_is_refused() {
    let mut stage = Stage::new();
    let texture = stage.texture;
    let desc = TextureViewDesc {
        aspect: TextureAspect::DepthOnly,
        ..TextureViewDesc::layer("view", 0)
    };
    refused!(
        stage.device,
        Rule::ViewAspect,
        stage.device.texture_view_create(texture, &desc)
    );
}

/// A write of `size` texels at the origin of level 0.
fn write(size: [u32; 3], bytes_per_row: u32, rows_per_image: u32) -> TextureWrite {
    TextureWrite {
        mip: 0,
        origin: [0; 3],
        size,
        bytes_per_row,
        rows_per_image,
    }
}

fn writable(format: TextureFormat) -> TextureDesc<'static> {
    TextureDesc {
        width: 4,
        height: 4,
        format,
        usage: texture_usage::COPY_DST | texture_usage::TEXTURE_BINDING,
        ..texture_desc()
    }
}

#[test]
fn a_write_into_a_texture_without_copy_dst_is_refused() {
    let mut stage = Stage::new();
    let texture = stage.texture;
    refused!(
        stage.device,
        Rule::TextureWriteUsage,
        stage
            .device
            .texture_write(texture, &write([1, 1, 1], 0, 0), &[0; 4])
    );
}

#[test]
fn a_write_into_a_depth_format_that_takes_no_bytes_is_refused() {
    let mut stage = Stage::new();
    for format in [
        TextureFormat::Depth24Plus,
        TextureFormat::Depth24PlusStencil8,
        TextureFormat::Depth32Float,
    ] {
        let texture = stage.texture_of(&writable(format));
        refused!(
            stage.device,
            Rule::TextureWriteFormat,
            stage
                .device
                .texture_write(texture, &write([4, 4, 1], 16, 4), &[0; 64])
        );
    }
}

#[test]
fn a_write_past_its_level_is_refused_and_so_is_a_part_of_a_depth() {
    let mut stage = Stage::new();
    let color = stage.texture_of(&writable(TextureFormat::Rgba8Unorm));
    let depth = stage.texture_of(&writable(TextureFormat::Depth16Unorm));
    let past = TextureWrite {
        origin: [1, 0, 0],
        ..write([4, 4, 1], 16, 4)
    };
    let level = TextureWrite {
        mip: 1,
        ..write([1, 1, 1], 0, 0)
    };
    for (texture, write) in [
        (color, past),
        (color, level),
        (color, write([4, 4, 2], 16, 4)),
        (depth, write([2, 4, 1], 16, 4)),
    ] {
        refused!(
            stage.device,
            Rule::TextureWriteRange,
            stage.device.texture_write(texture, &write, &[0; 256])
        );
    }
    stage
        .device
        .texture_write(depth, &write([4, 4, 1], 8, 4), &[0; 32])
        .unwrap();
}

#[test]
fn a_write_into_a_layer_an_array_has_not_is_refused_and_one_into_its_last_is_taken() {
    // CM3's seam S0i: an array texture's write names its layer
    let mut stage = Stage::new();
    let array = stage.texture_of(&TextureDesc {
        depth_or_layers: 3,
        ..writable(TextureFormat::Rgba8Unorm)
    });
    let layer = |layer: u32| TextureWrite {
        origin: [0, 0, layer],
        ..write([4, 4, 1], 16, 4)
    };
    refused!(
        stage.device,
        Rule::TextureWriteRange,
        stage.device.texture_write(array, &layer(3), &[0; 64])
    );
    stage
        .device
        .texture_write(array, &layer(2), &[0; 64])
        .unwrap();
    let kept = stage.device.log().texture_writes.last().unwrap();
    assert_eq!((kept.texture, kept.size), (array, [4, 4, 1]));
    assert_eq!(stage.device.log().texture_writes.len(), 1, "the refused write is not logged");
}

#[test]
fn a_write_of_short_strides_or_too_few_bytes_is_refused_for_every_format() {
    let mut stage = Stage::new();
    let half = stage.texture_of(&writable(TextureFormat::Rgba16Float));
    for (write, bytes) in [
        (write([4, 4, 1], 32, 4), 127), // 128 needed
        (write([4, 4, 1], 16, 4), 256), // rows of 32 bytes
        (write([4, 4, 1], 0, 0), 256),  // no stride given for four rows
        (write([4, 4, 1], 32, 2), 256), // images of 4 rows
        (write([4, 1, 1], 16, 0), 256), // a stride given, and short
    ] {
        refused!(
            stage.device,
            Rule::TextureWriteBytes,
            stage.device.texture_write(half, &write, &vec![0; bytes])
        );
    }
    // the last row needs only its texels; one row needs no stride
    for (write, bytes) in [
        (write([2, 4, 1], 256, 0), 3 * 256 + 16),
        (write([4, 1, 1], 0, 0), 32),
    ] {
        stage
            .device
            .texture_write(half, &write, &vec![0; bytes])
            .unwrap();
    }
}

#[test]
fn a_texture_copy_webgpu_would_not_take_is_refused() {
    let mut stage = Stage::new();
    let (from, into) = (stage.texture, stage.texture_of(&texture_desc()));
    let encoder = stage.device.encoder_begin("encoder").unwrap();
    refused!(
        stage.device,
        Rule::CopyTextures,
        stage
            .device
            .texture_copy(encoder, &TextureCopy::layer(from, 0, into, 0))
    );
}

fn sampler() -> SamplerDesc<'static> {
    SamplerDesc {
        label: "sampler",
        address: [AddressMode::Repeat; 3],
        mag: FilterMode::Linear,
        min: FilterMode::Linear,
        mip: FilterMode::Linear,
        compare: None,
        lod_min: 0.0,
        lod_max: 32.0,
        anisotropy: 16,
    }
}

#[test]
fn a_sampler_whose_lod_clamp_is_none_is_refused() {
    let mut stage = Stage::new();
    // the last three are numbers a browser throws on as `createSampler` is called (task FX13)
    for (lod_min, lod_max) in [
        (-1.0, 4.0),
        (2.0, 1.0),
        (f32::NAN, 4.0),
        (0.0, f32::NAN),
        (0.0, f32::INFINITY),
    ] {
        let desc = SamplerDesc {
            lod_min,
            lod_max,
            ..sampler()
        };
        refused!(
            stage.device,
            Rule::SamplerLod,
            stage.device.sampler_create(&desc)
        );
    }
}

#[test]
fn an_anisotropic_sampler_that_is_not_linear_throughout_is_refused() {
    let mut stage = Stage::new();
    let desc = SamplerDesc {
        mip: FilterMode::Nearest,
        ..sampler()
    };
    refused!(
        stage.device,
        Rule::SamplerAnisotropy,
        stage.device.sampler_create(&desc)
    );
    stage.device.sampler_create(&sampler()).unwrap();
}

#[test]
fn a_surface_of_no_size_is_refused() {
    let mut stage = Stage::new();
    let surface = stage.device.surface_create(&()).unwrap();
    let desc = render_device::SurfaceDesc {
        width: 0,
        height: 1,
        format: TextureFormat::Bgra8Unorm,
        present_mode: render_device::PresentMode::Fifo,
    };
    refused!(
        stage.device,
        Rule::SurfaceSize,
        stage.device.surface_configure(surface, &desc)
    );
}
