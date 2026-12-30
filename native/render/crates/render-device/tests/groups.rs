//! The rules of a bind group against its layout every backend shares (`groups::group_check`; task FX22, Q4), each by its
//! name: what the browser would find wrong after it answered a group.

use render_device::groups::{
    group_check, Bound, BoundTexture, GroupLimits, GroupRule, SamplerKind,
};
use render_device::{
    buffer_usage, shader_stage, texture_usage, AddressMode, BindGroupLayoutEntry, BindingType,
    CompareFunction, FilterMode, SamplerBinding, SamplerDesc, TextureAspect, TextureFormat,
    TextureSampleType, TextureViewDimension,
};

const LIMITS: GroupLimits = GroupLimits {
    uniform_size: 65_536,
    storage_size: 1 << 20,
    uniform_alignment: 256,
    storage_alignment: 64,
    float32_filterable: false,
};
const UNIFORM: BindingType = BindingType::UniformBuffer {
    dynamic_offset: false,
    min_size: 16,
};
const STORAGE: BindingType = BindingType::StorageBuffer {
    read_only: true,
    dynamic_offset: false,
    min_size: 0,
};
const FLOAT: BindingType = texture(TextureSampleType::Float { filterable: true });
const DEPTH: BindingType = texture(TextureSampleType::Depth);

const fn texture(sample: TextureSampleType) -> BindingType {
    BindingType::Texture {
        sample,
        dimension: TextureViewDimension::D2,
        multisampled: false,
    }
}

fn layout(types: &[BindingType]) -> Vec<BindGroupLayoutEntry> {
    let entry = |(binding, &ty): (usize, &BindingType)| BindGroupLayoutEntry {
        binding: binding as u32,
        visibility: shader_stage::FRAGMENT,
        ty,
    };
    types.iter().enumerate().map(entry).collect()
}

fn buffer(usage: u32, whole: u64, offset: u64, size: u64) -> Bound {
    Bound::Buffer {
        usage,
        whole,
        offset,
        size,
    }
}

fn view(format: TextureFormat) -> Bound {
    shown(format, texture_usage::TEXTURE_BINDING, 1)
}

fn shown(format: TextureFormat, usage: u32, samples: u32) -> Bound {
    Bound::View {
        dimension: TextureViewDimension::D2,
        aspect: TextureAspect::All,
        texture: Some(BoundTexture {
            format,
            usage,
            samples,
            levels: 1,
        }),
    }
}

fn sampler(mag: FilterMode, compare: Option<CompareFunction>) -> Bound {
    Bound::Sampler(SamplerKind::of(&SamplerDesc {
        label: "sampler",
        address: [AddressMode::ClampToEdge; 3],
        mag,
        min: FilterMode::Nearest,
        mip: FilterMode::Nearest,
        compare,
        anisotropy: 1,
        lod_min: 0.0,
        lod_max: 32.0,
    }))
}

/// What one binding of type `ty` says of `held`.
fn one(ty: BindingType, held: Bound) -> Result<(), GroupRule> {
    group_check(&layout(&[ty]), &[(0, held)], &LIMITS)
}

#[test]
fn a_group_binds_each_of_its_layout_s_bindings_once_in_any_order() {
    let layout = layout(&[UNIFORM, FLOAT]);
    let block = buffer(buffer_usage::UNIFORM, 256, 0, 0);
    let map = view(TextureFormat::Rgba8Unorm);
    let check = |bound: &[(u32, Bound)]| group_check(&layout, bound, &LIMITS);
    assert_eq!(check(&[(0, block), (1, map)]), Ok(()));
    assert_eq!(check(&[(1, map), (0, block)]), Ok(()));
    for bound in [
        &[(0, block)][..],
        &[(0, block), (2, map)],
        &[(0, block), (0, block)],
        &[(0, block), (1, map), (2, map)],
        &[],
    ] {
        assert_eq!(check(bound), Err(GroupRule::Entries), "{bound:?}");
    }
    assert_eq!(
        check(&[(0, map), (1, block)]),
        Err(GroupRule::ResourceKind)
    );
}

#[test]
fn a_bound_buffer_has_the_use_the_offset_and_the_size_its_binding_asks_for() {
    use buffer_usage::{STORAGE as LIST, UNIFORM as BLOCK, VERTEX};
    let held = |ty, usage, whole, offset, size| one(ty, buffer(usage, whole, offset, size));
    assert_eq!(held(UNIFORM, BLOCK, 512, 256, 256), Ok(()));
    assert_eq!(held(UNIFORM, LIST, 512, 0, 0), Err(GroupRule::BufferUsage));
    assert_eq!(held(STORAGE, VERTEX, 512, 0, 0), Err(GroupRule::BufferUsage));
    // each kind its own alignment, as the device has it
    assert_eq!(held(STORAGE, LIST, 512, 64, 0), Ok(()));
    let unaligned = Err(GroupRule::BufferAlignment);
    assert_eq!(held(UNIFORM, BLOCK, 512, 64, 0), unaligned);
    assert_eq!(held(STORAGE, LIST, 512, 32, 0), unaligned);
    let outside = Err(GroupRule::BufferRange);
    assert_eq!(held(STORAGE, LIST, 512, 512, 0), outside);
    assert_eq!(held(STORAGE, LIST, 512, 256, 260), outside);
    assert_eq!(held(STORAGE, LIST, 512, 64, u64::MAX), outside);
    let short = Err(GroupRule::BufferMinSize);
    assert_eq!(held(UNIFORM, BLOCK, 512, 0, 12), short);
    assert_eq!(held(UNIFORM, BLOCK, 65_536, 0, 0), Ok(()));
    let large = Err(GroupRule::UniformSize);
    assert_eq!(held(UNIFORM, BLOCK, 65_552, 0, 0), large);
    let list = Err(GroupRule::StorageSize);
    assert_eq!(held(STORAGE, LIST, (1 << 20) + 4, 0, 0), list);
    assert_eq!(held(STORAGE, LIST, 512, 0, 6), list);
}

#[test]
fn a_bound_view_is_of_the_shape_the_use_and_the_numbers_its_binding_asks_for() {
    use TextureFormat::{Depth24PlusStencil8, Depth32Float, R32Float, Rgba8Unorm};
    assert_eq!(one(FLOAT, view(Rgba8Unorm)), Ok(()));
    let cube = Bound::View {
        dimension: TextureViewDimension::Cube,
        aspect: TextureAspect::All,
        texture: None,
    };
    assert_eq!(one(FLOAT, cube), Err(GroupRule::ViewDimension));
    let target = shown(Rgba8Unorm, texture_usage::RENDER_ATTACHMENT, 1);
    assert_eq!(one(FLOAT, target), Err(GroupRule::TextureUsage));
    let multisampled = shown(Rgba8Unorm, texture_usage::TEXTURE_BINDING, 4);
    assert_eq!(one(FLOAT, multisampled), Err(GroupRule::Samples));
    // a depth is read as a depth or as floats that are not filtered; a colour is no depth
    assert_eq!(one(DEPTH, view(Depth32Float)), Ok(()));
    let plain = texture(TextureSampleType::Float { filterable: false });
    assert_eq!(one(plain, view(Depth32Float)), Ok(()));
    let other = Err(GroupRule::SampleType);
    assert_eq!(one(FLOAT, view(Depth32Float)), other);
    assert_eq!(one(DEPTH, view(Rgba8Unorm)), other);
    let stencil = Bound::View {
        dimension: TextureViewDimension::D2,
        aspect: TextureAspect::StencilOnly,
        texture: Some(BoundTexture {
            format: Depth24PlusStencil8,
            usage: texture_usage::TEXTURE_BINDING,
            samples: 1,
            levels: 1,
        }),
    };
    assert_eq!(one(texture(TextureSampleType::Uint), stencil), Ok(()));
    assert_eq!(one(DEPTH, stencil), other);
    // of a format of both, a view shows one: its depth, its stencil, not each (Q17)
    let both = |aspect| Bound::View {
        dimension: TextureViewDimension::D2,
        aspect,
        texture: Some(BoundTexture {
            format: Depth24PlusStencil8,
            usage: texture_usage::TEXTURE_BINDING,
            samples: 1,
            levels: 1,
        }),
    };
    for ty in [DEPTH, plain, texture(TextureSampleType::Uint)] {
        assert_eq!(one(ty, both(TextureAspect::All)), Err(GroupRule::Aspect));
    }
    assert_eq!(one(DEPTH, both(TextureAspect::DepthOnly)), Ok(()));
    // 32-bit floats are filtered where the device can
    assert_eq!(one(plain, view(R32Float)), Ok(()));
    assert_eq!(one(FLOAT, view(R32Float)), other);
    let able = GroupLimits {
        float32_filterable: true,
        ..LIMITS
    };
    assert_eq!(
        group_check(&layout(&[FLOAT]), &[(0, view(R32Float))], &able),
        Ok(())
    );
}

#[test]
fn a_texture_of_integers_is_read_as_integers_alone() {
    let uint = texture(TextureSampleType::Uint);
    let plain = texture(TextureSampleType::Float { filterable: false });
    for format in [
        TextureFormat::R32Uint,
        TextureFormat::Rg32Uint,
        TextureFormat::Rgba16Uint,
        TextureFormat::Rgba32Uint,
    ] {
        assert_eq!(one(uint, view(format)), Ok(()), "{format:?}");
        for other in [plain, FLOAT, DEPTH, texture(TextureSampleType::Sint)] {
            assert_eq!(one(other, view(format)), Err(GroupRule::SampleType), "{format:?}");
        }
    }
    assert_eq!(one(uint, view(TextureFormat::Rgba16Float)), Err(GroupRule::SampleType));
    // the packed and the compressed colours are filtered floats
    for format in [
        TextureFormat::Rg11b10Ufloat,
        TextureFormat::Rgb9e5Ufloat,
        TextureFormat::Bc6hRgbUfloat,
    ] {
        assert_eq!(one(FLOAT, view(format)), Ok(()), "{format:?}");
    }
}

#[test]
fn a_storage_texture_is_one_level_of_its_binding_s_format_shape_and_use() {
    const WRITTEN: u32 = texture_usage::STORAGE_BINDING;
    let written = |dimension| BindingType::StorageTexture {
        format: TextureFormat::Rgba16Float,
        dimension,
    };
    let held = |dimension, format, usage, levels| Bound::View {
        dimension,
        aspect: TextureAspect::All,
        texture: Some(BoundTexture {
            format,
            usage,
            samples: 1,
            levels,
        }),
    };
    use TextureFormat::{Rgba16Float, Rgba16Uint};
    use TextureViewDimension::{D2, D2Array, D3};
    for dimension in [D2, D2Array, D3] {
        let light = held(dimension, Rgba16Float, WRITTEN, 1);
        assert_eq!(one(written(dimension), light), Ok(()), "{dimension:?}");
    }
    let of = |bound| one(written(D3), bound);
    let flat = held(D2, Rgba16Float, WRITTEN, 1);
    assert_eq!(of(flat), Err(GroupRule::ViewDimension));
    let sampled = held(D3, Rgba16Float, texture_usage::TEXTURE_BINDING, 1);
    assert_eq!(of(sampled), Err(GroupRule::StorageTextureUsage));
    let bits = held(D3, Rgba16Uint, WRITTEN, 1);
    assert_eq!(of(bits), Err(GroupRule::StorageTextureFormat));
    let chain = held(D3, Rgba16Float, WRITTEN, 2);
    assert_eq!(of(chain), Err(GroupRule::StorageTextureLevels));
    // a storage texture is no sampled one, nor a buffer
    assert_eq!(one(FLOAT, flat), Err(GroupRule::TextureUsage));
    let list = buffer(buffer_usage::STORAGE, 256, 0, 0);
    assert_eq!(of(list), Err(GroupRule::ResourceKind));
}

#[test]
fn a_bound_sampler_is_of_its_binding_s_kind() {
    let compare = Some(CompareFunction::Less);
    let of = |kind, held| one(BindingType::Sampler(kind), held);
    let no = Err(GroupRule::Sampler);
    use FilterMode::{Linear, Nearest};
    assert_eq!(of(SamplerBinding::Filtering, sampler(Linear, None)), Ok(()));
    assert_eq!(of(SamplerBinding::Filtering, sampler(Nearest, None)), Ok(()));
    assert_eq!(of(SamplerBinding::Filtering, sampler(Linear, compare)), no);
    assert_eq!(of(SamplerBinding::NonFiltering, sampler(Nearest, None)), Ok(()));
    assert_eq!(of(SamplerBinding::NonFiltering, sampler(Linear, None)), no);
    assert_eq!(of(SamplerBinding::Comparison, sampler(Linear, compare)), Ok(()));
    assert_eq!(of(SamplerBinding::Comparison, sampler(Linear, None)), no);
}
