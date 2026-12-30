//! What each format can be used for (`format.rs`), against WebGPU's "texture format capabilities" tables as the pinned
//! wgpu holds them (`guaranteed_format_features`, `block_copy_size`, `target_pixel_byte_cost`).

use render_device::format::{FormatFeature, FormatKind};
use render_device::texture_usage::{RENDER_ATTACHMENT, STORAGE_BINDING};
use render_device::{AstcBlock, Caps, TextureFormat};

fn everything() -> Caps {
    Caps {
        rg11b10_renderable: true,
        texture_formats_tier1: true,
        texture_compression_bc: true,
        texture_compression_etc2: true,
        texture_compression_astc: true,
        ..Caps::default()
    }
}

#[test]
fn the_formats_a_shader_writes_on_every_device_are_those_webgpu_guarantees() {
    use TextureFormat::*;
    for format in [
        Rgba8Unorm,
        Rgba16Float,
        R32Float,
        R32Uint,
        Rg32Uint,
        Rgba16Uint,
        Rgba32Uint,
    ] {
        assert!(format.stores(), "{format:?}");
        assert_ne!(format.usages(&Caps::default()) & STORAGE_BINDING, 0);
    }
    for format in [
        R8Unorm,
        Rgba8UnormSrgb,
        Bgra8Unorm,
        R16Float,
        Rg16Float,
        Rg11b10Ufloat,
        Rgb9e5Ufloat,
        Depth32Float,
        Bc7RgbaUnorm,
    ] {
        assert!(!format.stores(), "{format:?}");
        let tier1 = format == R8Unorm;
        assert_eq!(format.stores_with_tier1(), tier1, "{format:?}");
        assert_eq!(format.usages(&everything()) & STORAGE_BINDING != 0, tier1);
        assert_eq!(format.usages(&Caps::default()) & STORAGE_BINDING, 0);
    }
}

#[test]
fn small_floats_are_drawn_into_only_where_the_device_says_so_and_shared_exponents_never() {
    use TextureFormat::{Bc6hRgbUfloat, Rg11b10Ufloat, Rgb9e5Ufloat, Rgba32Uint};
    let least = Caps::default();
    assert_eq!(Rg11b10Ufloat.usages(&least) & RENDER_ATTACHMENT, 0);
    assert_ne!(Rg11b10Ufloat.usages(&everything()) & RENDER_ATTACHMENT, 0);
    assert_eq!(Rgb9e5Ufloat.usages(&everything()) & RENDER_ATTACHMENT, 0);
    assert_eq!(Bc6hRgbUfloat.usages(&everything()) & RENDER_ATTACHMENT, 0);
    assert_ne!(Rgba32Uint.usages(&least) & RENDER_ATTACHMENT, 0);
    assert_eq!(Rg11b10Ufloat.target_cost(), Some((8, 4)));
    assert_eq!(Rgba32Uint.target_cost(), Some((16, 4)));
    assert_eq!(Rgb9e5Ufloat.target_cost(), None);
}

#[test]
fn integers_neither_blend_nor_resolve_and_only_the_16_bit_ones_multisample() {
    use TextureFormat::*;
    for format in [R32Uint, Rg32Uint, Rgba16Uint, Rgba32Uint] {
        assert_eq!(format.kind(), FormatKind::Uint);
        assert!(!format.blends() && !format.resolves(), "{format:?}");
        assert_eq!(format.multisamples(), format == Rgba16Uint, "{format:?}");
    }
    assert!(Rg11b10Ufloat.blends() && Rg11b10Ufloat.resolves());
    assert!(!Rgb9e5Ufloat.blends() && !Rgb9e5Ufloat.multisamples());
    assert!(!Bc7RgbaUnorm.multisamples() && !Bc7RgbaUnorm.blends());
}

#[test]
fn a_compressed_format_is_the_device_s_only_with_its_family_s_feature() {
    let astc = TextureFormat::Astc {
        block: AstcBlock::B6x6,
        srgb: true,
    };
    let with = |feature| Caps {
        texture_compression_bc: feature == FormatFeature::Bc,
        texture_compression_etc2: feature == FormatFeature::Etc2,
        texture_compression_astc: feature == FormatFeature::Astc,
        ..Caps::default()
    };
    let families = [
        (TextureFormat::Bc7RgbaUnorm, FormatFeature::Bc),
        (TextureFormat::EacRg11Snorm, FormatFeature::Etc2),
        (astc, FormatFeature::Astc),
    ];
    for (format, needs) in families {
        assert_eq!(format.feature(), Some(needs));
        for (_, has) in families {
            assert_eq!(format.supported(&with(has)), needs == has, "{format:?}");
        }
    }
    assert!(TextureFormat::Rgb9e5Ufloat.supported(&Caps::default()));
}

#[test]
fn a_block_has_its_format_s_sides_and_bytes() {
    use TextureFormat::*;
    let table = [
        (R8Unorm, [1, 1], Some(1)),
        (Depth16Unorm, [1, 1], Some(2)),
        (Rgba8Unorm, [1, 1], Some(4)),
        (Rgba16Float, [1, 1], Some(8)),
        (Depth24PlusStencil8, [1, 1], None),
        (Rg11b10Ufloat, [1, 1], Some(4)),
        (Rgb9e5Ufloat, [1, 1], Some(4)),
        (Rg32Uint, [1, 1], Some(8)),
        (Rgba16Uint, [1, 1], Some(8)),
        (Rgba32Uint, [1, 1], Some(16)),
        (Depth32Float, [1, 1], None),
        (Bc1RgbaUnormSrgb, [4, 4], Some(8)),
        (Bc4RSnorm, [4, 4], Some(8)),
        (Bc5RgUnorm, [4, 4], Some(16)),
        (Bc6hRgbFloat, [4, 4], Some(16)),
        (Etc2Rgb8A1Unorm, [4, 4], Some(8)),
        (Etc2Rgba8Unorm, [4, 4], Some(16)),
        (EacR11Unorm, [4, 4], Some(8)),
        (EacRg11Unorm, [4, 4], Some(16)),
    ];
    for (format, block, bytes) in table {
        assert_eq!((format.block(), format.block_bytes()), (block, bytes), "{format:?}");
    }
    for block in AstcBlock::ALL {
        let format = Astc { block, srgb: false };
        assert_eq!((format.block(), format.block_bytes()), (block.size(), Some(16)));
    }
}
