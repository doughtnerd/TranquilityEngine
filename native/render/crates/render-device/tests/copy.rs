//! The rules of a texture-to-texture copy every backend shares (`TextureCopy::extent`, CM2 seam S0b): whole levels,
//! one format and sample count, the uses each end needs, inside both textures, and no overlap within one texture.

use render_device::{
    texture_usage, CopyTarget, DeviceError, TextureCopy, TextureDimension, TextureFormat, TextureId,
};

/// A depth array of `layers` layers and `mips` levels at `size`, usable at both ends of a copy.
fn depth_array(size: u32, layers: u32, mips: u32) -> CopyTarget {
    CopyTarget {
        format: TextureFormat::Depth32Float,
        width: size,
        height: size,
        layers,
        mips,
        samples: 1,
        usage: texture_usage::COPY_SRC | texture_usage::COPY_DST | texture_usage::RENDER_ATTACHMENT,
        dimension: TextureDimension::D2,
    }
}

const MAP: TextureId = TextureId(1);
const SAVED: TextureId = TextureId(2);

#[test]
fn a_layer_is_copied_whole_into_a_layer_of_another_array_at_its_full_size() {
    let copy = TextureCopy::layer(MAP, 2, SAVED, 0);
    assert_eq!(
        copy.extent(&depth_array(2048, 4, 1), &depth_array(2048, 1, 1), false),
        Ok([2048, 2048])
    );
}

#[test]
fn every_depth_format_is_copied_texture_to_texture() {
    for format in [
        TextureFormat::Depth16Unorm,
        TextureFormat::Depth24Plus,
        TextureFormat::Depth24PlusStencil8,
        TextureFormat::Depth32Float,
    ] {
        let target = CopyTarget {
            format,
            ..depth_array(512, 2, 1)
        };
        assert_eq!(
            TextureCopy::layer(MAP, 0, SAVED, 1).extent(&target, &target, false),
            Ok([512, 512]),
            "{format:?}"
        );
    }
}

#[test]
fn one_array_copies_a_layer_into_another_of_its_own_but_never_over_itself() {
    let array = depth_array(1024, 8, 1);
    assert_eq!(
        TextureCopy::layer(MAP, 1, MAP, 5).extent(&array, &array, true),
        Ok([1024, 1024])
    );
    assert_eq!(
        TextureCopy::layer(MAP, 3, MAP, 3).extent(&array, &array, true),
        Err(DeviceError::BadDescriptor)
    );
    let two = TextureCopy {
        layers: 2,
        ..TextureCopy::layer(MAP, 2, MAP, 3)
    };
    assert_eq!(
        two.extent(&array, &array, true),
        Err(DeviceError::BadDescriptor)
    );
}

#[test]
fn a_level_copies_at_its_own_size_into_a_level_of_that_size() {
    let chain = depth_array(1024, 1, 3);
    let small = depth_array(256, 1, 1);
    let copy = TextureCopy {
        source_mip: 2,
        ..TextureCopy::layer(MAP, 0, SAVED, 0)
    };
    assert_eq!(copy.extent(&chain, &small, false), Ok([256, 256]));
    let level_one = TextureCopy {
        source_mip: 1,
        ..copy
    };
    assert_eq!(
        level_one.extent(&chain, &small, false),
        Err(DeviceError::BadDescriptor)
    );
}

#[test]
fn a_copy_webgpu_refuses_is_a_bad_descriptor() {
    let map = depth_array(1024, 4, 1);
    let refused = |copy: TextureCopy, source: CopyTarget, destination: CopyTarget| {
        assert_eq!(
            copy.extent(&source, &destination, false),
            Err(DeviceError::BadDescriptor),
            "{copy:?}"
        );
    };
    let one = TextureCopy::layer(MAP, 0, SAVED, 0);
    // another format, size, or sample count
    let colour = CopyTarget {
        format: TextureFormat::R32Float,
        ..map
    };
    refused(one, map, colour);
    refused(one, map, depth_array(512, 4, 1));
    let multisampled = CopyTarget { samples: 4, ..map };
    refused(one, map, multisampled);
    // a use missing at either end
    let unreadable = CopyTarget {
        usage: texture_usage::COPY_DST,
        ..map
    };
    refused(one, unreadable, map);
    let unwritable = CopyTarget {
        usage: texture_usage::COPY_SRC,
        ..map
    };
    refused(one, map, unwritable);
    // past the layers or levels, no layers, a 3D texture
    refused(TextureCopy::layer(MAP, 4, SAVED, 0), map, map);
    refused(TextureCopy::layer(MAP, 0, SAVED, 4), map, map);
    refused(TextureCopy { layers: 0, ..one }, map, map);
    refused(
        TextureCopy {
            source_mip: 1,
            ..one
        },
        map,
        map,
    );
    let volume = CopyTarget {
        dimension: TextureDimension::D3,
        ..map
    };
    refused(one, volume, volume);
}
