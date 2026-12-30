//! What a texture, a view and a copy of a region are held to in every backend (`textures.rs`), each by its rule's name.

use render_device::textures::{
    texture_check, view_check, view_levels, RegionRule, TextureRule, ViewRule,
};
use render_device::{
    texture_usage as usage, AstcBlock, Caps, CopyTarget, TextureDesc, TextureDimension,
    TextureFormat, TextureId, TextureRegion, TextureRegionCopy, TextureViewDesc,
    TextureViewDimension,
};

const LEAST: Caps = Caps {
    timestamps: false,
    max_texture_size: 8192,
    max_array_layers: 256,
    float32_filterable: false,
    max_texture_size_3d: 2048,
    max_sampled_textures: 16,
    max_storage_textures: 4,
    max_storage_buffers: 8,
    texture_formats_tier1: false,
    rg11b10_renderable: false,
    texture_compression_bc: false,
    texture_compression_etc2: false,
    texture_compression_astc: false,
};
const BOTH_WAYS: u32 = usage::COPY_SRC | usage::COPY_DST | usage::TEXTURE_BINDING;

const VOLUME: TextureDesc<'static> = TextureDesc {
    label: "froxels",
    width: 160,
    height: 90,
    depth_or_layers: 64,
    mip_levels: 1,
    samples: 1,
    dimension: TextureDimension::D3,
    format: TextureFormat::Rgba16Float,
    usage: usage::STORAGE_BINDING | usage::TEXTURE_BINDING,
};
const FLAT: TextureDesc<'static> = TextureDesc {
    width: 64,
    height: 64,
    depth_or_layers: 1,
    dimension: TextureDimension::D2,
    ..VOLUME
};

#[test]
fn a_volume_is_as_deep_as_the_device_lets_it_be_and_holds_no_depth() {
    let made = |desc: &TextureDesc<'_>| texture_check(desc, &LEAST);
    assert_eq!(made(&VOLUME), Ok(()));
    let deep = |depth_or_layers| TextureDesc {
        depth_or_layers,
        ..VOLUME
    };
    assert_eq!(made(&deep(2048)), Ok(()));
    assert_eq!(made(&deep(2049)), Err(TextureRule::Size));
    // its levels are those of its largest side, the depth among them
    let chain = |mip_levels| TextureDesc {
        width: 4,
        height: 4,
        mip_levels,
        ..VOLUME
    };
    assert_eq!(made(&chain(7)), Ok(()));
    assert_eq!(made(&chain(8)), Err(TextureRule::Levels));
    let depth = TextureDesc {
        format: TextureFormat::Depth32Float,
        usage: usage::TEXTURE_BINDING,
        ..VOLUME
    };
    assert_eq!(made(&depth), Err(TextureRule::Depth3d));
}

#[test]
fn a_texture_is_used_as_its_format_allows() {
    let made = |format, usage, caps: &Caps| texture_check(&TextureDesc { format, usage, ..FLAT }, caps);
    let able = Caps {
        rg11b10_renderable: true,
        ..LEAST
    };
    use TextureFormat::{Rg11b10Ufloat, Rgb9e5Ufloat, Rgba32Uint};
    let no = Err(TextureRule::Usage);
    assert_eq!(made(Rgba32Uint, usage::STORAGE_BINDING, &LEAST), Ok(()));
    assert_eq!(made(Rg11b10Ufloat, usage::STORAGE_BINDING, &able), no);
    assert_eq!(made(Rg11b10Ufloat, usage::RENDER_ATTACHMENT, &able), Ok(()));
    assert_eq!(made(Rg11b10Ufloat, usage::RENDER_ATTACHMENT, &LEAST), no);
    assert_eq!(made(Rgb9e5Ufloat, usage::TEXTURE_BINDING, &LEAST), Ok(()));
    assert_eq!(made(Rgb9e5Ufloat, usage::RENDER_ATTACHMENT, &able), no);
    assert_eq!(made(Rgba32Uint, 0, &LEAST), no);
    let multisampled = TextureDesc {
        format: Rgba32Uint,
        usage: usage::RENDER_ATTACHMENT,
        samples: 4,
        ..FLAT
    };
    assert_eq!(texture_check(&multisampled, &LEAST), Err(TextureRule::Samples));
}

#[test]
fn a_compressed_texture_needs_its_feature_and_whole_blocks_and_is_flat() {
    let able = Caps {
        texture_compression_bc: true,
        texture_compression_astc: true,
        ..LEAST
    };
    let bc = TextureDesc {
        format: TextureFormat::Bc7RgbaUnorm,
        usage: usage::TEXTURE_BINDING | usage::COPY_DST,
        ..FLAT
    };
    assert_eq!(texture_check(&bc, &able), Ok(()));
    assert_eq!(texture_check(&bc, &LEAST), Err(TextureRule::Format));
    let blocks = Err(TextureRule::Blocks);
    assert_eq!(texture_check(&TextureDesc { width: 62, ..bc }, &able), blocks);
    let astc = TextureDesc {
        format: TextureFormat::Astc {
            block: AstcBlock::B10x8,
            srgb: false,
        },
        width: 60,
        ..bc
    };
    assert_eq!(texture_check(&astc, &able), Ok(()));
    assert_eq!(texture_check(&TextureDesc { height: 60, ..astc }, &able), blocks);
    let volume = TextureDesc {
        dimension: TextureDimension::D3,
        ..bc
    };
    assert_eq!(texture_check(&volume, &able), blocks);
}

/// A texture of `layers` layers (slices) and 3 levels, 64 to a side.
fn target(dimension: TextureDimension, layers: u32) -> CopyTarget {
    CopyTarget {
        format: TextureFormat::Rgba16Float,
        width: 64,
        height: 64,
        layers,
        mips: 3,
        samples: 1,
        usage: BOTH_WAYS,
        dimension,
    }
}

#[test]
fn cubes_are_viewed_as_an_array_one_at_a_time_and_a_face_at_a_time() {
    let cubes = target(TextureDimension::D2, 24);
    let seen = |desc: &TextureViewDesc<'_>| view_check(desc, &cubes);
    assert_eq!(seen(&TextureViewDesc::cubes("point", 0, 4)), Ok(()));
    assert_eq!(seen(&TextureViewDesc::cubes("point", 1, 3)), Ok(()));
    assert_eq!(seen(&TextureViewDesc::cubes("point", 1, 4)), Err(ViewRule::Range));
    assert_eq!(seen(&TextureViewDesc::cube("point", 3)), Ok(()));
    assert_eq!(seen(&TextureViewDesc::face("point", 3, 5)), Ok(()));
    let short = TextureViewDesc {
        dimension: TextureViewDimension::CubeArray,
        ..TextureViewDesc::layers("point", 0, 10)
    };
    assert_eq!(seen(&short), Err(ViewRule::Shape));
    let wide = CopyTarget { width: 128, ..cubes };
    let whole = TextureViewDesc::cubes("point", 0, 4);
    assert_eq!(view_check(&whole, &wide), Err(ViewRule::Shape));
}

#[test]
fn a_layer_a_range_and_a_level_are_viewed_inside_their_texture() {
    let array = target(TextureDimension::D2, 4);
    let seen = |desc: &TextureViewDesc<'_>| view_check(desc, &array);
    for layer in 0..4 {
        assert_eq!(seen(&TextureViewDesc::layer("shadow", layer)), Ok(()));
    }
    assert_eq!(seen(&TextureViewDesc::layers("shadow", 1, 3)), Ok(()));
    assert_eq!(seen(&TextureViewDesc::layers("shadow", 0, 0)), Ok(()));
    assert_eq!(seen(&TextureViewDesc::layer_mip("chain", 0, 2)), Ok(()));
    let past = Err(ViewRule::Range);
    assert_eq!(seen(&TextureViewDesc::layer("shadow", 4)), past);
    assert_eq!(seen(&TextureViewDesc::layers("shadow", 2, 3)), past);
    assert_eq!(seen(&TextureViewDesc::layer_mip("chain", 0, 3)), past);
    let wide = TextureViewDesc {
        layer_count: 2,
        ..TextureViewDesc::layer("shadow", 0)
    };
    assert_eq!(seen(&wide), Err(ViewRule::Shape));
    // a multisampled texture is seen as 2D alone
    let many = CopyTarget { samples: 4, ..target(TextureDimension::D2, 1) };
    assert_eq!(view_check(&TextureViewDesc::layer("msaa", 0), &many), Ok(()));
    assert_eq!(view_check(&TextureViewDesc::layers("msaa", 0, 1), &many), Err(ViewRule::Shape));
}

#[test]
fn a_volume_is_viewed_whole_and_as_nothing_else() {
    let volume = target(TextureDimension::D3, 24);
    let seen = |desc: &TextureViewDesc<'_>| view_check(desc, &volume);
    let whole = TextureViewDesc::volume("froxels");
    assert_eq!(seen(&whole), Ok(()));
    assert_eq!(seen(&whole.level(2)), Ok(()));
    assert_eq!(seen(&whole.level(3)), Err(ViewRule::Range));
    // its slices are no layers
    assert_eq!(seen(&TextureViewDesc::layers("froxels", 0, 24)), Err(ViewRule::Range));
    assert_eq!(seen(&TextureViewDesc::layer("froxels", 0)), Err(ViewRule::Shape));
    assert_eq!(seen(&TextureViewDesc::layers("froxels", 0, 1)), Err(ViewRule::Shape));
    let flat = target(TextureDimension::D2, 1);
    assert_eq!(view_check(&whole, &flat), Err(ViewRule::Shape));
    assert_eq!((view_levels(&whole, &volume), view_levels(&whole.level(1), &volume)), (3, 1));
}

const FROM: TextureId = TextureId(1);
const INTO: TextureId = TextureId(2);

fn copy(from: TextureRegion, to: TextureRegion, size: [u32; 3]) -> TextureRegionCopy {
    TextureRegionCopy {
        source: from,
        destination: to,
        size,
    }
}

fn corner(texture: TextureId, mip: u32, origin: [u32; 3]) -> TextureRegion {
    TextureRegion {
        texture,
        mip,
        origin,
    }
}

#[test]
fn a_region_is_copied_between_levels_layers_and_corners_of_different_sizes() {
    let array = target(TextureDimension::D2, 6);
    let volume = target(TextureDimension::D3, 24);
    let part = copy(corner(FROM, 0, [8, 16, 2]), corner(INTO, 1, [0, 4, 0]), [32, 28, 4]);
    assert_eq!(part.check(&array, &array), Ok(()));
    // layers into slices
    assert_eq!(part.check(&array, &volume), Ok(()));
    // a level of a volume has half the slices of the one above, an array's level all its layers
    let deep = copy(corner(FROM, 0, [0; 3]), corner(INTO, 1, [0, 0, 10]), [8, 8, 3]);
    assert_eq!(deep.check(&array, &volume), Err(RegionRule::Range));
    assert_eq!(copy(deep.source, corner(INTO, 1, [0, 0, 9]), [8, 8, 3]).check(&array, &volume), Ok(()));
}

#[test]
fn a_region_outside_its_level_or_of_nothing_is_refused() {
    let array = target(TextureDimension::D2, 6);
    let start = corner(INTO, 0, [0; 3]);
    for (from, size) in [
        (corner(FROM, 3, [0; 3]), [1, 1, 1]),
        (corner(FROM, 1, [1, 0, 0]), [32, 1, 1]),
        (corner(FROM, 0, [0, 0, 5]), [1, 1, 2]),
        (corner(FROM, 0, [u32::MAX, 0, 0]), [2, 1, 1]),
        (corner(FROM, 0, [0; 3]), [1, 0, 1]),
    ] {
        let copied = copy(from, start, size).check(&array, &array);
        assert_eq!(copied, Err(RegionRule::Range), "{from:?} {size:?}");
        if size != [1, 0, 1] {
            let to = TextureRegion { texture: INTO, ..from };
            let into = copy(corner(FROM, 0, [0; 3]), to, size).check(&array, &array);
            assert_eq!(into, Err(RegionRule::Range), "into {from:?} {size:?}");
        }
    }
}

#[test]
fn a_region_has_one_colour_format_one_sample_and_the_uses_of_a_copy() {
    let array = target(TextureDimension::D2, 6);
    let part = copy(corner(FROM, 0, [0; 3]), corner(INTO, 0, [0; 3]), [8, 8, 1]);
    let other = CopyTarget {
        format: TextureFormat::Rgba16Uint,
        ..array
    };
    assert_eq!(part.check(&array, &other), Err(RegionRule::Format));
    let depth = CopyTarget {
        format: TextureFormat::Depth32Float,
        ..array
    };
    assert_eq!(part.check(&depth, &depth), Err(RegionRule::Format));
    let many = CopyTarget {
        samples: 4,
        ..array
    };
    assert_eq!(part.check(&many, &many), Err(RegionRule::Samples));
    let unread = CopyTarget {
        usage: usage::COPY_DST,
        ..array
    };
    let unwritten = CopyTarget {
        usage: usage::COPY_SRC,
        ..array
    };
    assert_eq!(part.check(&unwritten, &unread), Ok(()));
    assert_eq!(part.check(&unread, &array), Err(RegionRule::Usage));
    assert_eq!(part.check(&array, &unwritten), Err(RegionRule::Usage));
}

#[test]
fn a_compressed_region_is_of_whole_blocks_the_last_one_past_a_small_level() {
    let bc = CopyTarget {
        format: TextureFormat::Bc7RgbaUnorm,
        width: 20,
        height: 20,
        ..target(TextureDimension::D2, 1)
    };
    let of = |mip, origin, size| copy(corner(FROM, mip, origin), corner(INTO, mip, [0; 3]), size).check(&bc, &bc);
    assert_eq!(of(0, [4, 8, 0], [8, 4, 1]), Ok(()));
    assert_eq!(of(0, [2, 8, 0], [8, 4, 1]), Err(RegionRule::Blocks));
    assert_eq!(of(0, [4, 8, 0], [8, 6, 1]), Err(RegionRule::Blocks));
    // level 1 is 10 texels, kept in 3 blocks of 4
    assert_eq!(of(1, [0, 0, 0], [12, 12, 1]), Ok(()));
    assert_eq!(of(1, [0, 0, 0], [16, 12, 1]), Err(RegionRule::Range));
}

#[test]
fn a_texture_copies_into_another_layer_or_level_of_itself_and_never_into_the_same() {
    let array = target(TextureDimension::D2, 6);
    let within = |from, to, size| copy(from, to, size).check(&array, &array);
    let at = |mip, origin| corner(FROM, mip, origin);
    assert_eq!(within(at(0, [0; 3]), at(0, [0, 0, 1]), [8, 8, 1]), Ok(()));
    assert_eq!(within(at(0, [0; 3]), at(1, [0; 3]), [8, 8, 1]), Ok(()));
    // apart within one layer is still one layer
    let same = Err(RegionRule::Overlap);
    assert_eq!(within(at(0, [0; 3]), at(0, [32, 32, 0]), [8, 8, 1]), same);
    assert_eq!(within(at(0, [0, 0, 1]), at(0, [0; 3]), [8, 8, 2]), same);
    // the slices of a volume's level are one subresource
    let volume = target(TextureDimension::D3, 24);
    let slices = copy(at(0, [0; 3]), at(0, [0, 0, 12]), [8, 8, 1]);
    assert_eq!(slices.check(&volume, &volume), same);
}
