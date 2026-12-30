//! What a texture, a view of one and a copy of a region between two are held to when they are made, by name
//! ([`TextureRule`], [`ViewRule`], [`RegionRule`]): WebGPU's `createTexture`, `createView` and `copyTextureToTexture`.
//! Every backend asks them before the platform is asked. A browser answers an invalid texture as if it were one and says
//! so in its log alone, and one of a format whose feature the device lacks it answers with an exception, which ends the
//! module instance.
//!
//! What a texture is, is said by a [`CopyTarget`], which each backend already keeps of its own.

use crate::{
    sample_count_valid, texture_usage, Caps, CopyTarget, TextureAspect, TextureDesc,
    TextureDimension, TextureFormat, TextureId, TextureViewDesc, TextureViewDimension,
};

macro_rules! rules {
    ($(#[doc = $doc:literal])* $of:ident { $($name:ident => $says:literal,)* }) => {
        $(#[doc = $doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum $of {
            $(#[doc = $says] $name,)*
        }

        impl $of {
            /// The rule in words: what must hold, and did not.
            pub const fn says(self) -> &'static str {
                match self {
                    $($of::$name => $says,)*
                }
            }
        }
    };
}
pub(crate) use rules;

rules! {
    /// The rule a texture's descriptor broke.
    TextureRule {
        Format => "a texture has a format its device has (a compressed one needs its texture-compression feature)",
        Size => "a texture has a width, a height and a depth or layers, within the device's limits",
        Blocks => "a compressed texture is 2D, its sides multiples of its format's block",
        Levels => "a texture has from one mip level to as many as its largest side has",
        Usage => "a texture has a usage, which its format allows",
        Depth3d => "a 3D texture has no depth format",
        Samples => "a texture has 1 sample, or 4 with one level, one layer, RENDER_ATTACHMENT, no STORAGE_BINDING and a format that multisamples",
    }
}

rules! {
    /// The rule a view's descriptor broke.
    ViewRule {
        Range => "a view's levels and layers are inside its texture",
        Shape => "a view's dimension is one its texture and layers have (a cube: six layers, square)",
        Aspect => "a view's aspect is one its texture's format has",
    }
}

rules! {
    /// The rule a copy of a region broke ([`TextureRegionCopy`]).
    RegionRule {
        Format => "a region is copied between two textures of one colour format (a depth texture is copied by whole levels)",
        Samples => "a region is copied between textures of one sample",
        Usage => "a region is copied from a texture with COPY_SRC to one with COPY_DST",
        Range => "a copied region is not empty and inside one level of each texture",
        Blocks => "a copied region's corners and size are multiples of its format's block",
        Overlap => "a region is not copied into a layer and level it is copied from (a 3D texture's level is one, whatever the slices)",
    }
}

fn must<R>(holds: bool, rule: R) -> Result<(), R> {
    if holds {
        Ok(())
    } else {
        Err(rule)
    }
}

/// Whether WebGPU makes the texture `desc` describes on a device of `caps`, a sample count of 0 taken as 1.
pub fn texture_check(desc: &TextureDesc<'_>, caps: &Caps) -> Result<(), TextureRule> {
    must(desc.format.supported(caps), TextureRule::Format)?;
    let flat = desc.dimension == TextureDimension::D2;
    let sizes = [desc.width, desc.height, desc.depth_or_layers];
    let most = if flat {
        [
            caps.max_texture_size,
            caps.max_texture_size,
            caps.max_array_layers,
        ]
    } else {
        [caps.max_texture_size_3d; 3]
    };
    must(
        sizes
            .iter()
            .zip(most)
            .all(|(&size, most)| size > 0 && size <= most),
        TextureRule::Size,
    )?;
    let [block_width, block_height] = desc.format.block();
    must(
        desc.width.is_multiple_of(block_width)
            && desc.height.is_multiple_of(block_height)
            // the "sliced 3D" features, which no cap says
            && (flat || desc.format.feature().is_none()),
        TextureRule::Blocks,
    )?;
    let side = desc.width.max(desc.height);
    let side = if flat {
        side
    } else {
        side.max(desc.depth_or_layers)
    };
    must(
        desc.mip_levels > 0 && desc.mip_levels <= side.ilog2() + 1,
        TextureRule::Levels,
    )?;
    must(
        desc.usage != 0 && desc.usage & !desc.format.usages(caps) == 0,
        TextureRule::Usage,
    )?;
    must(flat || !desc.format.is_depth(), TextureRule::Depth3d)?;
    let samples = desc.samples.max(1);
    must(
        sample_count_valid(samples)
            && (samples == 1
                || (flat
                    && desc.mip_levels == 1
                    && desc.depth_or_layers == 1
                    && desc.format.multisamples()
                    && desc.usage & texture_usage::STORAGE_BINDING == 0
                    && desc.usage & texture_usage::RENDER_ATTACHMENT != 0)),
        TextureRule::Samples,
    )
}

/// How many levels a view of `of` shows: what is left from its first, where it says 0.
pub fn view_levels(desc: &TextureViewDesc<'_>, of: &CopyTarget) -> u32 {
    shown(desc.base_mip, desc.mip_count, of.mips.max(1))
}

const fn shown(base: u32, count: u32, whole: u32) -> u32 {
    if count == 0 {
        whole.saturating_sub(base)
    } else {
        count
    }
}

/// Whether WebGPU makes the view `desc` asks for of the texture `of`. A 3D texture has one layer, whatever its depth,
/// and one view: `D3`.
pub fn view_check(desc: &TextureViewDesc<'_>, of: &CopyTarget) -> Result<(), ViewRule> {
    let held = |base: u32, count: u32, whole: u32| {
        count > 0 && base.checked_add(count).is_some_and(|end| end <= whole)
    };
    let flat = of.dimension == TextureDimension::D2;
    let layers = if flat { of.layers.max(1) } else { 1 };
    let count = shown(desc.base_layer, desc.layer_count, layers);
    must(
        held(desc.base_mip, view_levels(desc, of), of.mips.max(1))
            && held(desc.base_layer, count, layers),
        ViewRule::Range,
    )?;
    let square = of.width == of.height;
    let shape = match desc.dimension {
        TextureViewDimension::D2 => flat && count == 1,
        TextureViewDimension::D2Array => flat && of.samples <= 1,
        TextureViewDimension::Cube => flat && square && count == 6,
        TextureViewDimension::CubeArray => flat && square && count.is_multiple_of(6),
        TextureViewDimension::D3 => !flat && count == 1,
    };
    must(shape, ViewRule::Shape)?;
    let aspect = match desc.aspect {
        TextureAspect::All => true,
        TextureAspect::DepthOnly => of.format.is_depth(),
        TextureAspect::StencilOnly => of.format == TextureFormat::Depth24PlusStencil8,
    };
    must(aspect, ViewRule::Aspect)
}

/// One end of a copy of a region: a corner in one level of a texture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureRegion {
    pub texture: TextureId,
    pub mip: u32,
    /// x and y, in the level's texels, and the layer of a `D2` texture or the slice of a `D3` one.
    pub origin: [u32; 3],
}

impl TextureRegion {
    /// The corner of layer `layer` (or slice) of level `mip`.
    pub const fn layer(texture: TextureId, mip: u32, layer: u32) -> Self {
        TextureRegion {
            texture,
            mip,
            origin: [0, 0, layer],
        }
    }
}

/// A copy of a box of texels of one level of a colour texture into another texture, or into another layer or level of
/// the same one ([`crate::Device::texture_copy_region`]): a probe's face into its atlas, a captured face into a cube, a
/// prefiltered level into a chain. The two levels need not be of one size, and layers of a `D2` texture may be copied
/// into slices of a `D3` one. A depth texture's levels are copied whole, by [`crate::TextureCopy`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureRegionCopy {
    pub source: TextureRegion,
    pub destination: TextureRegion,
    /// Width, height, and layers or slices, each at least 1.
    pub size: [u32; 3],
}

impl TextureRegionCopy {
    /// Whether WebGPU copies the region: the first rule it breaks. Two ends of one texture id are one texture.
    pub fn check(&self, source: &CopyTarget, destination: &CopyTarget) -> Result<(), RegionRule> {
        must(
            source.format == destination.format && !source.format.is_depth(),
            RegionRule::Format,
        )?;
        must(
            source.samples <= 1 && destination.samples <= 1,
            RegionRule::Samples,
        )?;
        must(
            source.usage & texture_usage::COPY_SRC != 0
                && destination.usage & texture_usage::COPY_DST != 0,
            RegionRule::Usage,
        )?;
        must(
            self.size.iter().all(|&side| side > 0)
                && self.inside(&self.source, source)
                && self.inside(&self.destination, destination),
            RegionRule::Range,
        )?;
        let [block_width, block_height] = source.format.block();
        let aligned = |at: [u32; 3]| {
            at[0].is_multiple_of(block_width) && at[1].is_multiple_of(block_height)
        };
        must(
            aligned(self.source.origin) && aligned(self.destination.origin) && aligned(self.size),
            RegionRule::Blocks,
        )?;
        let (from, to, layers) = (self.source.origin[2], self.destination.origin[2], self.size[2]);
        // layers are subresources of their own; the slices of a 3D texture are not
        let layers_meet = source.dimension == TextureDimension::D3
            || (from < to + layers && to < from + layers);
        must(
            self.source.texture != self.destination.texture
                || self.source.mip != self.destination.mip
                || !layers_meet,
            RegionRule::Overlap,
        )
    }

    /// Whether the box from `at`'s corner is inside its level of `of`. A compressed level's sides are those of its
    /// whole blocks, so its last block is copied whole.
    fn inside(&self, at: &TextureRegion, of: &CopyTarget) -> bool {
        if at.mip >= of.mips.max(1) {
            return false;
        }
        let level = |side: u32| side.checked_shr(at.mip).unwrap_or(0).max(1);
        let [block_width, block_height] = of.format.block();
        let sides = [
            level(of.width).next_multiple_of(block_width),
            level(of.height).next_multiple_of(block_height),
            match of.dimension {
                TextureDimension::D2 => of.layers.max(1),
                TextureDimension::D3 => level(of.layers),
            },
        ];
        (0..3).all(|axis| {
            at.origin[axis]
                .checked_add(self.size[axis])
                .is_some_and(|end| end <= sides[axis])
        })
    }
}
