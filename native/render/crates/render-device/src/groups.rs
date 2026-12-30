//! What a bind group is held to when it is made (`createBindGroup`'s validation, W3C WebGPU): its entries against its
//! layout's, by name ([`GroupRule`]). Every backend asks it before the platform is asked: a browser answers an invalid
//! group as if it were one and says so in its log alone, and each submit that uses the group is then dropped whole.
//!
//! It needs no shader. What only a pipeline or a pass can say of a group (that its layout is the pipeline's, that a
//! binding whose layout states no minimum size holds the shader's variable) is not here.

use crate::format::FormatKind;
use crate::{
    buffer_usage, texture_usage, BindGroupLayoutEntry, BindingType, FilterMode, SamplerBinding,
    SamplerDesc, TextureAspect, TextureFormat, TextureSampleType, TextureViewDimension,
};

/// The rule a bind group broke. A backend answers it with [`crate::DeviceError::BadDescriptor`] and says it through
/// [`crate::Device::refusal`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum GroupRule {
    Entries,
    ResourceKind,
    BufferUsage,
    BufferRange,
    BufferAlignment,
    BufferMinSize,
    UniformSize,
    StorageSize,
    TextureUsage,
    ViewDimension,
    Aspect,
    SampleType,
    Samples,
    StorageTextureUsage,
    StorageTextureFormat,
    StorageTextureLevels,
    Sampler,
}

impl GroupRule {
    /// The rule in words: what must hold, and did not.
    pub const fn says(self) -> &'static str {
        match self {
            GroupRule::Entries => "a bind group has exactly the bindings of its layout",
            GroupRule::ResourceKind => {
                "a bind group's resource is of the kind its layout's binding holds"
            }
            GroupRule::BufferUsage => {
                "a bound buffer has the UNIFORM or STORAGE usage its binding asks for"
            }
            GroupRule::BufferRange => "a buffer binding is inside its buffer and not empty",
            GroupRule::BufferAlignment => {
                "a buffer binding's offset is a multiple of the device's least alignment (256 by default)"
            }
            GroupRule::BufferMinSize => {
                "a buffer binding is no smaller than its layout's minimum size"
            }
            GroupRule::UniformSize => {
                "a uniform buffer binding is within maxUniformBufferBindingSize"
            }
            GroupRule::StorageSize => {
                "a storage buffer binding is a multiple of 4 within maxStorageBufferBindingSize"
            }
            GroupRule::TextureUsage => "a bound texture has the TEXTURE_BINDING usage",
            GroupRule::ViewDimension => "a bound view's dimension is its binding's",
            GroupRule::Aspect => {
                "a bound view of a format of both depth and stencil shows one of the two"
            }
            GroupRule::SampleType => "a bound view's format gives its binding's sample type",
            GroupRule::Samples => "a bound texture is multisampled exactly when its binding is",
            GroupRule::StorageTextureUsage => {
                "a texture bound as a storage texture has the STORAGE_BINDING usage"
            }
            GroupRule::StorageTextureFormat => {
                "a texture bound as a storage texture has its binding's format"
            }
            GroupRule::StorageTextureLevels => {
                "a view bound as a storage texture shows one mip level"
            }
            GroupRule::Sampler => {
                "a bound sampler is of its binding's kind: comparison, filtering or not"
            }
        }
    }
}

/// What a device lets a group bind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupLimits {
    /// `maxUniformBufferBindingSize`.
    pub uniform_size: u64,
    /// `maxStorageBufferBindingSize`.
    pub storage_size: u64,
    /// `minUniformBufferOffsetAlignment`.
    pub uniform_alignment: u64,
    /// `minStorageBufferOffsetAlignment`.
    pub storage_alignment: u64,
    /// [`crate::Caps::float32_filterable`].
    pub float32_filterable: bool,
}

/// What a sampler binding checks of a sampler.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SamplerKind {
    comparison: bool,
    filtering: bool,
}

impl SamplerKind {
    pub fn of(desc: &SamplerDesc<'_>) -> Self {
        SamplerKind {
            comparison: desc.compare.is_some(),
            filtering: [desc.mag, desc.min, desc.mip].contains(&FilterMode::Linear),
        }
    }

    fn fits(self, binding: SamplerBinding) -> bool {
        match binding {
            SamplerBinding::Filtering => !self.comparison,
            SamplerBinding::NonFiltering => !self.comparison && !self.filtering,
            SamplerBinding::Comparison => self.comparison,
        }
    }
}

/// The texture of a bound view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoundTexture {
    pub format: TextureFormat,
    /// Bits of [`texture_usage`].
    pub usage: u32,
    pub samples: u32,
    /// The levels the view shows ([`crate::textures::view_levels`]).
    pub levels: u32,
}

/// What a group binds, as its backend knows the live object.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bound {
    Buffer {
        /// Bits of [`buffer_usage`].
        usage: u32,
        /// The buffer's bytes.
        whole: u64,
        offset: u64,
        /// 0: to the buffer's end.
        size: u64,
    },
    View {
        dimension: TextureViewDimension,
        aspect: TextureAspect,
        /// `None`: a texture the backend cannot describe, which only its view is checked of.
        texture: Option<BoundTexture>,
    },
    Sampler(SamplerKind),
}

/// Whether a group that binds `bound` (each with its binding number, in any order) can be made for a layout of
/// `layout`'s entries, whose binding numbers are unique: the first rule it breaks, in the layout's order.
pub fn group_check(
    layout: &[BindGroupLayoutEntry],
    bound: &[(u32, Bound)],
    limits: &GroupLimits,
) -> Result<(), GroupRule> {
    let of = |binding: u32| bound.iter().find(|(at, _)| *at == binding);
    // as many entries as the layout has, and each of the layout's there: none twice, none it has not
    must(
        bound.len() == layout.len() && layout.iter().all(|asked| of(asked.binding).is_some()),
        GroupRule::Entries,
    )?;
    layout
        .iter()
        .filter_map(|asked| Some((asked, of(asked.binding)?)))
        .try_for_each(|(asked, (_, held))| binding_check(&asked.ty, held, limits))
}

fn must(holds: bool, rule: GroupRule) -> Result<(), GroupRule> {
    if holds {
        Ok(())
    } else {
        Err(rule)
    }
}

fn binding_check(ty: &BindingType, held: &Bound, limits: &GroupLimits) -> Result<(), GroupRule> {
    match (*held, *ty) {
        (
            Bound::Buffer {
                usage,
                whole,
                offset,
                size,
            },
            BindingType::UniformBuffer { min_size, .. }
            | BindingType::StorageBuffer { min_size, .. },
        ) => {
            let uniform = matches!(ty, BindingType::UniformBuffer { .. });
            let (needed, alignment) = if uniform {
                (buffer_usage::UNIFORM, limits.uniform_alignment)
            } else {
                (buffer_usage::STORAGE, limits.storage_alignment)
            };
            must(usage & needed != 0, GroupRule::BufferUsage)?;
            must(offset.is_multiple_of(alignment), GroupRule::BufferAlignment)?;
            let size = if size == 0 {
                whole.saturating_sub(offset)
            } else {
                size
            };
            must(
                size > 0 && offset.checked_add(size).is_some_and(|end| end <= whole),
                GroupRule::BufferRange,
            )?;
            must(size >= min_size, GroupRule::BufferMinSize)?;
            if uniform {
                must(size <= limits.uniform_size, GroupRule::UniformSize)
            } else {
                must(
                    size.is_multiple_of(4) && size <= limits.storage_size,
                    GroupRule::StorageSize,
                )
            }
        }
        (
            Bound::View {
                dimension: shown,
                aspect,
                texture,
            },
            BindingType::Texture {
                sample,
                dimension,
                multisampled,
            },
        ) => {
            must(shown == dimension, GroupRule::ViewDimension)?;
            let Some(of) = texture else {
                return Ok(());
            };
            must(
                of.usage & texture_usage::TEXTURE_BINDING != 0,
                GroupRule::TextureUsage,
            )?;
            must((of.samples > 1) == multisampled, GroupRule::Samples)?;
            must(
                aspect != TextureAspect::All || of.format != TextureFormat::Depth24PlusStencil8,
                GroupRule::Aspect,
            )?;
            must(
                sample_type_fits(of.format, aspect, sample, limits.float32_filterable),
                GroupRule::SampleType,
            )
        }
        (
            Bound::View {
                dimension: shown,
                texture,
                ..
            },
            BindingType::StorageTexture { format, dimension },
        ) => {
            must(shown == dimension, GroupRule::ViewDimension)?;
            let Some(of) = texture else {
                return Ok(());
            };
            must(
                of.usage & texture_usage::STORAGE_BINDING != 0,
                GroupRule::StorageTextureUsage,
            )?;
            must(of.format == format, GroupRule::StorageTextureFormat)?;
            must(of.levels == 1, GroupRule::StorageTextureLevels)
        }
        (Bound::Sampler(sampler), BindingType::Sampler(kind)) => {
            must(sampler.fits(kind), GroupRule::Sampler)
        }
        _ => Err(GroupRule::ResourceKind),
    }
}

/// Whether a view of `format` showing `aspect` can be bound where a layout asks for `sample` (the "texture format
/// capabilities" tables). A format of both depth and stencil is asked of one of them ([`GroupRule::Aspect`]).
fn sample_type_fits(
    format: TextureFormat,
    aspect: TextureAspect,
    sample: TextureSampleType,
    float32_filterable: bool,
) -> bool {
    match format.kind() {
        FormatKind::Depth if aspect == TextureAspect::StencilOnly => {
            sample == TextureSampleType::Uint
        }
        FormatKind::Depth => matches!(
            sample,
            TextureSampleType::Depth | TextureSampleType::Float { filterable: false }
        ),
        FormatKind::Uint => sample == TextureSampleType::Uint,
        FormatKind::Float => match sample {
            TextureSampleType::Float { filterable } => {
                !filterable || format != TextureFormat::R32Float || float32_filterable
            }
            _ => false,
        },
    }
}
