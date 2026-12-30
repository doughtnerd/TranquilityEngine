//! What a layout's bindings, and those of all a pipeline's layouts together, are held to in every backend
//! (`layouts.rs`), each by its rule's name.

use render_device::layouts::{layout_check, stages_check, LayoutRule};
use render_device::shader_stage::{COMPUTE, FRAGMENT, VERTEX};
use render_device::{
    BindGroupLayoutEntry, BindingType, Caps, SamplerBinding, TextureFormat, TextureSampleType,
    TextureViewDimension,
};

fn caps() -> Caps {
    Caps {
        max_sampled_textures: 16,
        max_storage_textures: 4,
        max_storage_buffers: 8,
        ..Caps::default()
    }
}

const fn written(format: TextureFormat, dimension: TextureViewDimension) -> BindingType {
    BindingType::StorageTexture { format, dimension }
}

const BITS: BindingType = written(TextureFormat::Rgba32Uint, TextureViewDimension::D2Array);
const SAMPLED: BindingType = BindingType::Texture {
    sample: TextureSampleType::Depth,
    dimension: TextureViewDimension::CubeArray,
    multisampled: false,
};

fn entries(count: u32, visibility: u32, ty: BindingType) -> Vec<BindGroupLayoutEntry> {
    let entry = |binding| BindGroupLayoutEntry {
        binding,
        visibility,
        ty,
    };
    (0..count).map(entry).collect()
}

#[test]
fn a_storage_texture_is_written_by_kernels_and_fragments_as_an_array_or_a_volume() {
    let one = |visibility, ty| layout_check(&entries(1, visibility, ty), &caps());
    use TextureViewDimension::{Cube, CubeArray, D2, D2Array, D3};
    for dimension in [D2, D2Array, D3] {
        let light = written(TextureFormat::Rgba16Float, dimension);
        assert_eq!(one(COMPUTE | FRAGMENT, light), Ok(()), "{dimension:?}");
        assert_eq!(one(COMPUTE | VERTEX, light), Err(LayoutRule::StorageVisibility));
    }
    for dimension in [Cube, CubeArray] {
        let light = written(TextureFormat::Rgba16Float, dimension);
        assert_eq!(one(COMPUTE, light), Err(LayoutRule::StorageTextureDimension));
    }
    for format in [
        TextureFormat::Rg11b10Ufloat,
        TextureFormat::Bgra8Unorm,
        TextureFormat::Depth32Float,
    ] {
        let unwritten = one(COMPUTE, written(format, D2));
        assert_eq!(unwritten, Err(LayoutRule::StorageTextureFormat), "{format:?}");
    }
}

#[test]
fn a_kernel_writes_r8unorm_only_where_the_device_has_the_first_tier_of_formats() {
    let mask = entries(1, COMPUTE, written(TextureFormat::R8Unorm, TextureViewDimension::D3));
    let refused = Err(LayoutRule::StorageTextureFormat);
    assert_eq!(layout_check(&mask, &caps()), refused);
    let able = Caps {
        texture_formats_tier1: true,
        ..caps()
    };
    assert_eq!(layout_check(&mask, &able), Ok(()));
    let srgb = written(TextureFormat::Rgba8UnormSrgb, TextureViewDimension::D3);
    assert_eq!(layout_check(&entries(1, COMPUTE, srgb), &able), refused);
}

#[test]
fn a_stage_sees_as_many_storage_buffers_as_the_device_lets_it_read_or_written() {
    let bound = |count: u32, visibility| {
        let kind = |read_only| BindingType::StorageBuffer {
            read_only,
            dynamic_offset: false,
            min_size: 0,
        };
        let mut list = entries(count / 2, visibility, kind(true));
        list.extend(entries(count - count / 2, visibility, kind(false)));
        list
    };
    let over = Err(LayoutRule::StageStorageBuffers);
    assert_eq!(layout_check(&bound(8, COMPUTE), &caps()), Ok(()));
    assert_eq!(layout_check(&bound(9, COMPUTE), &caps()), over);
    let more = Caps {
        max_storage_buffers: 11,
        ..caps()
    };
    assert_eq!(layout_check(&bound(11, COMPUTE), &more), Ok(()));
    assert_eq!(layout_check(&bound(12, COMPUTE), &more), over);
    // over a pipeline's layouts together, and each stage's its own
    let (kernel, draw) = (bound(8, COMPUTE), bound(8, FRAGMENT));
    assert_eq!(stages_check(kernel.iter().chain(&draw), &caps()), Ok(()));
    assert_eq!(stages_check(kernel.iter().chain(&kernel[..1]), &caps()), over);
}

#[test]
fn a_stage_sees_as_many_textures_as_the_device_lets_it_over_all_the_layouts() {
    let sampled = Err(LayoutRule::StageTextures);
    assert_eq!(layout_check(&entries(16, FRAGMENT, SAMPLED), &caps()), Ok(()));
    assert_eq!(layout_check(&entries(17, FRAGMENT, SAMPLED), &caps()), sampled);
    let stored = Err(LayoutRule::StageStorageTextures);
    assert_eq!(layout_check(&entries(4, COMPUTE, BITS), &caps()), Ok(()));
    assert_eq!(layout_check(&entries(5, COMPUTE, BITS), &caps()), stored);
    let more = Caps {
        max_storage_textures: 8,
        ..caps()
    };
    assert_eq!(layout_check(&entries(5, COMPUTE, BITS), &more), Ok(()));

    // the frame's 11 beside a material's: each layout alone is within the limit
    let (frame, material) = (entries(11, FRAGMENT, SAMPLED), entries(6, FRAGMENT, SAMPLED));
    let both = || frame.iter().chain(&material);
    assert_eq!(stages_check(both(), &caps()), sampled);
    assert_eq!(stages_check(both().skip(1), &caps()), Ok(()));
    // another stage's, a sampler and a storage texture are none of them
    let vertex = entries(6, VERTEX, SAMPLED);
    assert_eq!(stages_check(frame.iter().chain(&vertex), &caps()), Ok(()));
    let mut rest = entries(4, FRAGMENT, BITS);
    rest.extend(entries(16, FRAGMENT, BindingType::Sampler(SamplerBinding::Filtering)));
    assert_eq!(stages_check(frame.iter().chain(&rest), &caps()), Ok(()));
}
