//! What WebGPU lets each [`TextureFormat`] do (the specification's "texture format capabilities" tables, checked against
//! `guaranteed_format_features` of the pinned wgpu's `wgpu-types`): one table, which every backend and every check of
//! this crate asks, so no two of them can say different things of a format.
//!
//! Four things depend on the device and are in [`Caps`]: the compressed families ([`FormatFeature`]), drawing into
//! `Rg11b10Ufloat` ([`Caps::rg11b10_renderable`]), filtering `R32Float` ([`Caps::float32_filterable`]) and writing
//! `R8Unorm` from a shader ([`Caps::texture_formats_tier1`]). What a device may have beyond them (`float32-blendable`,
//! `bgra8unorm-storage`, the rest of the "tier" features) no cap says, so it is refused.

use crate::{texture_usage, Caps, TextureFormat};

/// The texel blocks of an ASTC format, by their size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AstcBlock {
    B4x4,
    B5x4,
    B5x5,
    B6x5,
    B6x6,
    B8x5,
    B8x6,
    B8x8,
    B10x5,
    B10x6,
    B10x8,
    B10x10,
    B12x10,
    B12x12,
}

impl AstcBlock {
    /// Every block size there is, smallest first.
    pub const ALL: [AstcBlock; 14] = [
        AstcBlock::B4x4,
        AstcBlock::B5x4,
        AstcBlock::B5x5,
        AstcBlock::B6x5,
        AstcBlock::B6x6,
        AstcBlock::B8x5,
        AstcBlock::B8x6,
        AstcBlock::B8x8,
        AstcBlock::B10x5,
        AstcBlock::B10x6,
        AstcBlock::B10x8,
        AstcBlock::B10x10,
        AstcBlock::B12x10,
        AstcBlock::B12x12,
    ];

    /// The width and height of a block, in texels.
    pub const fn size(self) -> [u32; 2] {
        match self {
            AstcBlock::B4x4 => [4, 4],
            AstcBlock::B5x4 => [5, 4],
            AstcBlock::B5x5 => [5, 5],
            AstcBlock::B6x5 => [6, 5],
            AstcBlock::B6x6 => [6, 6],
            AstcBlock::B8x5 => [8, 5],
            AstcBlock::B8x6 => [8, 6],
            AstcBlock::B8x8 => [8, 8],
            AstcBlock::B10x5 => [10, 5],
            AstcBlock::B10x6 => [10, 6],
            AstcBlock::B10x8 => [10, 8],
            AstcBlock::B10x10 => [10, 10],
            AstcBlock::B12x10 => [12, 10],
            AstcBlock::B12x12 => [12, 12],
        }
    }
}

/// A family of formats a device may lack: WebGPU's `texture-compression-bc`, `-etc2` and `-astc`. A texture of one on a
/// device without it is not an error the browser logs but an exception it throws, so a backend asks first
/// ([`TextureFormat::supported`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormatFeature {
    Bc,
    Etc2,
    Astc,
}

/// What a texel holds, as a shader reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormatKind {
    Float,
    Uint,
    /// Depth, with a stencil or not.
    Depth,
}

/// What a texture of the format can be used for beyond copies and sampling.
#[derive(Clone, Copy)]
struct Uses {
    /// A colour or depth attachment.
    renders: bool,
    /// Multisampled.
    multisamples: bool,
    /// A multisampled attachment of it resolves.
    resolves: bool,
    /// Written by a shader as a storage texture.
    stores: bool,
}

const COPIED: Uses = Uses {
    renders: false,
    multisamples: false,
    resolves: false,
    stores: false,
};
const DRAWN: Uses = Uses {
    renders: true,
    multisamples: true,
    resolves: true,
    stores: false,
};
const UNRESOLVED: Uses = Uses {
    resolves: false,
    ..DRAWN
};
const DRAWN_AND_STORED: Uses = Uses {
    stores: true,
    ..DRAWN
};

impl TextureFormat {
    const fn uses(self) -> Uses {
        match self {
            TextureFormat::R8Unorm
            | TextureFormat::Rgba8UnormSrgb
            | TextureFormat::Bgra8Unorm
            | TextureFormat::Bgra8UnormSrgb
            | TextureFormat::R16Float
            | TextureFormat::Rg16Float
            // with `rg11b10ufloat-renderable` ([`TextureFormat::usages`])
            | TextureFormat::Rg11b10Ufloat => DRAWN,
            TextureFormat::Rgba8Unorm | TextureFormat::Rgba16Float => DRAWN_AND_STORED,
            TextureFormat::R32Float | TextureFormat::Rgba16Uint => Uses {
                stores: true,
                ..UNRESOLVED
            },
            TextureFormat::R32Uint | TextureFormat::Rg32Uint | TextureFormat::Rgba32Uint => Uses {
                renders: true,
                stores: true,
                ..COPIED
            },
            TextureFormat::Depth16Unorm
            | TextureFormat::Depth24Plus
            | TextureFormat::Depth24PlusStencil8
            | TextureFormat::Depth32Float => UNRESOLVED,
            _ => COPIED,
        }
    }

    /// What a shader reads of it.
    pub const fn kind(self) -> FormatKind {
        match self {
            TextureFormat::Depth16Unorm
            | TextureFormat::Depth24Plus
            | TextureFormat::Depth24PlusStencil8
            | TextureFormat::Depth32Float => FormatKind::Depth,
            TextureFormat::R32Uint
            | TextureFormat::Rg32Uint
            | TextureFormat::Rgba16Uint
            | TextureFormat::Rgba32Uint => FormatKind::Uint,
            _ => FormatKind::Float,
        }
    }

    /// Whether it is a depth format (with a stencil or not); every other is a colour.
    pub const fn is_depth(self) -> bool {
        matches!(self.kind(), FormatKind::Depth)
    }

    /// The width and height of the block its texels are kept in: 1 by 1, but for the compressed formats. A texture's
    /// sides, and a copy's and a write's origin and size, are multiples of it.
    pub const fn block(self) -> [u32; 2] {
        match self {
            TextureFormat::Astc { block, .. } => block.size(),
            _ if self.feature().is_some() => [4, 4],
            _ => [1, 1],
        }
    }

    /// The bytes of one block (one texel, of a format that is not compressed) as [`crate::Device::texture_write`] takes
    /// them; `None` for a depth format no bytes can be written into (WebGPU leaves the layout of `depth24plus` to the
    /// implementation, and lets `depth32float` be copied out of and never into).
    pub const fn block_bytes(self) -> Option<u32> {
        Some(match self {
            TextureFormat::R8Unorm => 1,
            TextureFormat::R16Float | TextureFormat::Depth16Unorm => 2,
            TextureFormat::Rgba8Unorm
            | TextureFormat::Rgba8UnormSrgb
            | TextureFormat::Bgra8Unorm
            | TextureFormat::Bgra8UnormSrgb
            | TextureFormat::Rg16Float
            | TextureFormat::Rg11b10Ufloat
            | TextureFormat::Rgb9e5Ufloat
            | TextureFormat::R32Float
            | TextureFormat::R32Uint => 4,
            TextureFormat::Rgba16Float
            | TextureFormat::Rgba16Uint
            | TextureFormat::Rg32Uint
            | TextureFormat::Bc1RgbaUnorm
            | TextureFormat::Bc1RgbaUnormSrgb
            | TextureFormat::Bc4RUnorm
            | TextureFormat::Bc4RSnorm
            | TextureFormat::Etc2Rgb8Unorm
            | TextureFormat::Etc2Rgb8UnormSrgb
            | TextureFormat::Etc2Rgb8A1Unorm
            | TextureFormat::Etc2Rgb8A1UnormSrgb
            | TextureFormat::EacR11Unorm
            | TextureFormat::EacR11Snorm => 8,
            TextureFormat::Rgba32Uint
            | TextureFormat::Bc2RgbaUnorm
            | TextureFormat::Bc2RgbaUnormSrgb
            | TextureFormat::Bc3RgbaUnorm
            | TextureFormat::Bc3RgbaUnormSrgb
            | TextureFormat::Bc5RgUnorm
            | TextureFormat::Bc5RgSnorm
            | TextureFormat::Bc6hRgbUfloat
            | TextureFormat::Bc6hRgbFloat
            | TextureFormat::Bc7RgbaUnorm
            | TextureFormat::Bc7RgbaUnormSrgb
            | TextureFormat::Etc2Rgba8Unorm
            | TextureFormat::Etc2Rgba8UnormSrgb
            | TextureFormat::EacRg11Unorm
            | TextureFormat::EacRg11Snorm
            | TextureFormat::Astc { .. } => 16,
            TextureFormat::Depth24Plus
            | TextureFormat::Depth24PlusStencil8
            | TextureFormat::Depth32Float => return None,
        })
    }

    /// The device feature it needs, if it is one of a compressed family.
    pub const fn feature(self) -> Option<FormatFeature> {
        match self {
            TextureFormat::Bc1RgbaUnorm
            | TextureFormat::Bc1RgbaUnormSrgb
            | TextureFormat::Bc2RgbaUnorm
            | TextureFormat::Bc2RgbaUnormSrgb
            | TextureFormat::Bc3RgbaUnorm
            | TextureFormat::Bc3RgbaUnormSrgb
            | TextureFormat::Bc4RUnorm
            | TextureFormat::Bc4RSnorm
            | TextureFormat::Bc5RgUnorm
            | TextureFormat::Bc5RgSnorm
            | TextureFormat::Bc6hRgbUfloat
            | TextureFormat::Bc6hRgbFloat
            | TextureFormat::Bc7RgbaUnorm
            | TextureFormat::Bc7RgbaUnormSrgb => Some(FormatFeature::Bc),
            TextureFormat::Etc2Rgb8Unorm
            | TextureFormat::Etc2Rgb8UnormSrgb
            | TextureFormat::Etc2Rgb8A1Unorm
            | TextureFormat::Etc2Rgb8A1UnormSrgb
            | TextureFormat::Etc2Rgba8Unorm
            | TextureFormat::Etc2Rgba8UnormSrgb
            | TextureFormat::EacR11Unorm
            | TextureFormat::EacR11Snorm
            | TextureFormat::EacRg11Unorm
            | TextureFormat::EacRg11Snorm => Some(FormatFeature::Etc2),
            TextureFormat::Astc { .. } => Some(FormatFeature::Astc),
            _ => None,
        }
    }

    /// Whether a device of `caps` has the format at all.
    pub const fn supported(self, caps: &Caps) -> bool {
        match self.feature() {
            None => true,
            Some(FormatFeature::Bc) => caps.texture_compression_bc,
            Some(FormatFeature::Etc2) => caps.texture_compression_etc2,
            Some(FormatFeature::Astc) => caps.texture_compression_astc,
        }
    }

    /// The uses a texture of it can have on a device of `caps` that [supports](Self::supported) it, as bits of
    /// [`texture_usage`]: copied and sampled always, the rest as the format allows.
    pub const fn usages(self, caps: &Caps) -> u32 {
        let uses = self.uses();
        let mut usages =
            texture_usage::COPY_SRC | texture_usage::COPY_DST | texture_usage::TEXTURE_BINDING;
        if self.stores_on(caps) {
            usages |= texture_usage::STORAGE_BINDING;
        }
        if uses.renders && (caps.rg11b10_renderable || !matches!(self, TextureFormat::Rg11b10Ufloat))
        {
            usages |= texture_usage::RENDER_ATTACHMENT;
        }
        usages
    }

    /// Whether a shader can write it as a storage texture, on every device ([`crate::BindingType::StorageTexture`]).
    /// Never `Bgra8Unorm`, which takes an optional feature, nor an sRGB format: a kernel writes `Rgba8Unorm` and
    /// encodes.
    pub const fn stores(self) -> bool {
        self.uses().stores
    }

    /// Whether a shader writes it as a storage texture only on a device with [`Caps::texture_formats_tier1`].
    pub const fn stores_with_tier1(self) -> bool {
        matches!(self, TextureFormat::R8Unorm)
    }

    /// Whether a shader of a device of `caps` can write it as a storage texture: [`Self::stores`], or
    /// [`Self::stores_with_tier1`] where the device has it.
    pub const fn stores_on(self, caps: &Caps) -> bool {
        self.stores() || (self.stores_with_tier1() && caps.texture_formats_tier1)
    }

    /// Whether a texture of this format can be multisampled.
    pub const fn multisamples(self) -> bool {
        self.uses().multisamples
    }

    /// Whether a multisampled attachment of this format can be resolved into a texture of it (WebGPU's core table: not
    /// `R32Float`, not a format of integers, not a depth format).
    pub const fn resolves(self) -> bool {
        self.uses().resolves
    }

    /// Whether a colour target of it can be blended: one drawn into that holds floats, but `R32Float`, which takes the
    /// optional `float32-blendable` that no cap says.
    pub const fn blends(self) -> bool {
        self.uses().renders
            && matches!(self.kind(), FormatKind::Float)
            && !matches!(self, TextureFormat::R32Float)
    }

    /// The components a fragment stage must give a target of it, at least.
    pub const fn components(self) -> u32 {
        match self {
            TextureFormat::R8Unorm
            | TextureFormat::R16Float
            | TextureFormat::R32Float
            | TextureFormat::R32Uint => 1,
            TextureFormat::Rg16Float | TextureFormat::Rg32Uint => 2,
            TextureFormat::Rg11b10Ufloat | TextureFormat::Rgb9e5Ufloat => 3,
            _ => 4,
        }
    }

    /// A colour target's "render target pixel byte cost" and "render target component alignment", of which a pass's
    /// targets are summed; `None` for a format that is no colour target.
    pub const fn target_cost(self) -> Option<(u32, u32)> {
        Some(match self {
            TextureFormat::R8Unorm => (1, 1),
            TextureFormat::Rgba8Unorm
            | TextureFormat::Rgba8UnormSrgb
            | TextureFormat::Bgra8Unorm
            | TextureFormat::Bgra8UnormSrgb => (8, 1),
            TextureFormat::R16Float => (2, 2),
            TextureFormat::Rg16Float => (4, 2),
            TextureFormat::Rgba16Float | TextureFormat::Rgba16Uint => (8, 2),
            TextureFormat::R32Float | TextureFormat::R32Uint => (4, 4),
            TextureFormat::Rg32Uint | TextureFormat::Rg11b10Ufloat => (8, 4),
            TextureFormat::Rgba32Uint => (16, 4),
            _ => return None,
        })
    }
}
