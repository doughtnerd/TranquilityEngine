//! The declaration half of the graph: what a pass's `setup` says ([`PassBuilder`]), and the records it is kept in.
//! Everything here writes into columns [`super::reserve`] made room for; nothing allocates.

use render_device::{ColorLoad, DepthLoad, TextureDimension, TextureFormat, TextureViewDimension};

use super::kinds::{PassKind, PassWork, Phase};
use super::{GraphError, GraphErrorKind, GraphState, MAX_ACCESSES, MAX_PASSES, MAX_RESOURCES};

/// The size of a resource: relative to the surface the frame presents to, or absolute.
///
/// D1 adds sources here (the view's internal size under dynamic resolution, another resource's size); a pass that
/// names one of these keeps its call.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Size {
    /// The surface's size ([`GraphState::set_surface_size`]).
    Surface,
    /// The surface's size times a factor (`0.5`: half in each axis), rounded down, at least 1 pixel. A factor that is
    /// not a positive finite number is a declaration error.
    Scaled(f32),
    /// A fixed size in pixels; 0 in either axis is a declaration error.
    Fixed { width: u32, height: u32 },
    /// The camera's internal size ([`GraphState::set_internal_size`]; the surface's when none is set): what the passes
    /// before an upscaler draw at. Under dynamic resolution it is the largest internal size, and a pass draws the
    /// frame's share of it in a viewport (ADR 0780 §2), so a moving scale makes nothing again (D1).
    Internal,
    /// The internal size times a factor, as [`Size::Scaled`] is the surface's.
    InternalScaled(f32),
    /// The size of resource `name`, created before this one this frame (D1).
    Like(&'static str),
}

/// How long a resource's contents live ([`TextureDecl::lifetime`]).
///
/// - [`Lifetime::Frame`], the default: from its first write to its last read in one frame. Its contents before its
///   first write are undefined (its texture may be another resource's, earlier in the frame, whose uses ended:
///   aliasing), and a read before this frame's first write is a declaration error.
/// - [`Lifetime::History`]: two textures, swapped each frame. A read before this frame's first write, and a read in
///   the pass that first writes it, see what the frame before wrote (TAA's history, the previous frame's depth or
///   exposure); writes go to the other texture, which later reads in the frame see. A load before the frame's first
///   write is an error (it would begin from two frames ago). [`super::GraphState::history_valid`] says whether the
///   previous frame's contents are there (not on the first frame, after a resize or a new device, or after a frame
///   that did not write it).
/// - [`Lifetime::Persistent`]: one texture whose contents survive from frame to frame (a cache, an accumulation): a
///   read or a load before this frame's first write sees the last write. [`super::GraphState::history_valid`] says
///   whether it was ever written since it was made.
///
/// A pass that writes a history or persistent resource is a root of the frame (a later frame reads it), never culled.
/// A history or persistent resource no longer declared is given back as a frame one is, and its contents are lost.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Lifetime {
    #[default]
    Frame,
    History,
    Persistent,
}

/// A texture a pass makes ([`PassBuilder::create`]): format, size, samples, mips and layers, or a volume's slices.
/// The graph adds the usages its accesses need (render attachment for an attachment, texture binding for a sampled
/// read, storage binding for a storage write); `usage` is for bits beyond those (`render_device::texture_usage`).
/// Built with `const fn`s, so a pass can keep its declarations as constants:
///
/// ```
/// use render_core::graph::{Size, TextureDecl};
/// use render_device::TextureFormat;
///
/// const ALBEDO: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm);
/// const HALF: TextureDecl = TextureDecl::new(TextureFormat::Rgba16Float, Size::Scaled(0.5)).mips(4);
/// // the froxels of a view, 64 slices deep; the depth of four point lights, six faces each
/// const FROXELS: TextureDecl = TextureDecl::fixed(TextureFormat::Rgba16Float, 160, 90).volume(64);
/// const POINTS: TextureDecl = TextureDecl::fixed(TextureFormat::Depth32Float, 512, 512).cubes(4);
/// assert_eq!(HALF.mips, 4);
/// assert_eq!(ALBEDO.samples, 1);
/// assert_eq!([FROXELS.layers, POINTS.layers], [64, 24]);
/// ```
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextureDecl {
    pub format: TextureFormat,
    pub size: Size,
    /// 1, or the sample count of a multisampled target.
    pub samples: u32,
    pub mips: u32,
    /// Array layers (a 2D texture of more than one is an array); a volume's slices at level 0 ([`Self::volume`]).
    pub layers: u32,
    /// `D2`, or `D3` for a volume.
    pub dimension: TextureDimension,
    /// Usage bits beyond those the accesses imply.
    pub usage: u32,
    /// How long its contents live: [`Lifetime::Frame`] unless [`Self::history`] or [`Self::persistent`] says.
    pub lifetime: Lifetime,
}

impl TextureDecl {
    /// A single-sampled 2D texture of one mip and one layer.
    pub const fn new(format: TextureFormat, size: Size) -> Self {
        TextureDecl {
            format,
            size,
            samples: 1,
            mips: 1,
            layers: 1,
            dimension: TextureDimension::D2,
            usage: 0,
            lifetime: Lifetime::Frame,
        }
    }

    /// [`Self::new`] at the surface's size.
    pub const fn surface(format: TextureFormat) -> Self {
        TextureDecl::new(format, Size::Surface)
    }

    /// [`Self::new`] at a fixed size.
    pub const fn fixed(format: TextureFormat, width: u32, height: u32) -> Self {
        TextureDecl::new(format, Size::Fixed { width, height })
    }

    pub const fn samples(self, samples: u32) -> Self {
        TextureDecl { samples, ..self }
    }

    pub const fn mips(self, mips: u32) -> Self {
        TextureDecl { mips, ..self }
    }

    pub const fn layers(self, layers: u32) -> Self {
        TextureDecl { layers, ..self }
    }

    /// A volume of `depth` slices (a 3D texture), seen whole through a `D3` view. Its slices are no layers: a part of
    /// it ([`Subresource`]) is of levels alone, and no slice is an attachment.
    pub const fn volume(self, depth: u32) -> Self {
        TextureDecl {
            layers: depth,
            dimension: TextureDimension::D3,
            ..self
        }
    }

    /// `count` cubes: `6 * count` layers, whose sides must be equal to be seen as cubes ([`Subresource::cube`],
    /// [`Subresource::cubes`]) and which a pass draws a face at a time ([`Subresource::face`]).
    pub const fn cubes(self, count: u32) -> Self {
        TextureDecl {
            layers: count.saturating_mul(6),
            ..self
        }
    }

    /// Adds usage bits (`render_device::texture_usage`).
    pub const fn usage(self, usage: u32) -> Self {
        TextureDecl {
            usage: self.usage | usage,
            ..self
        }
    }

    /// A history resource: what the frame before wrote is readable this frame ([`Lifetime::History`]).
    pub const fn history(self) -> Self {
        TextureDecl {
            lifetime: Lifetime::History,
            ..self
        }
    }

    /// A persistent resource: its contents survive from frame to frame ([`Lifetime::Persistent`]).
    pub const fn persistent(self) -> Self {
        TextureDecl {
            lifetime: Lifetime::Persistent,
            ..self
        }
    }
}

/// A buffer a pass makes ([`PassBuilder::create_buffer`]; D1b): its size in bytes, usage bits beyond those its
/// accesses need (`render_device::buffer_usage`; the graph adds `UNIFORM` for a uniform read, `STORAGE` for a storage
/// access, `VERTEX`, `INDEX`, `INDIRECT`, and `COPY_DST` for an upload), and its lifetime, which works as a
/// texture's does ([`Lifetime`]): a frame buffer is lent to another of the same size whose uses do not overlap its
/// own, a history buffer is two swapped each frame (last frame's GPU-driven visibility), a persistent one keeps its
/// contents across frames. A new device makes each again, with nothing to read.
///
/// ```
/// use render_core::graph::BufferDecl;
///
/// // the indirect arguments of 1024 draws, written by a compute pass and read by a draw
/// const ARGS: BufferDecl = BufferDecl::new(1024 * 20);
/// const VISIBLE: BufferDecl = BufferDecl::new(4096).history();
/// assert_eq!(ARGS.size, 20480);
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BufferDecl {
    /// Bytes; 0 is a declaration error.
    pub size: u64,
    /// Usage bits beyond those the accesses imply.
    pub usage: u32,
    pub lifetime: Lifetime,
}

impl BufferDecl {
    /// A frame buffer of `size` bytes.
    pub const fn new(size: u64) -> Self {
        BufferDecl {
            size,
            usage: 0,
            lifetime: Lifetime::Frame,
        }
    }

    /// `count` elements of `stride` bytes: a list of structs (a light per entry, a draw's arguments per entry).
    pub const fn array(stride: u64, count: u64) -> Self {
        BufferDecl::new(stride.saturating_mul(count))
    }

    /// Adds usage bits (`render_device::buffer_usage`).
    pub const fn usage(self, usage: u32) -> Self {
        BufferDecl {
            usage: self.usage | usage,
            ..self
        }
    }

    /// Two buffers swapped each frame ([`Lifetime::History`]).
    pub const fn history(self) -> Self {
        BufferDecl {
            lifetime: Lifetime::History,
            ..self
        }
    }

    /// One buffer whose contents survive from frame to frame ([`Lifetime::Persistent`]).
    pub const fn persistent(self) -> Self {
        BufferDecl {
            lifetime: Lifetime::Persistent,
            ..self
        }
    }
}

/// A part of a buffer, in bytes (CM3, seam S0b): what a buffer copy reads or writes and what a readback reads
/// ([`PassBuilder::copy_buffer`], [`PassBuilder::readback_at`]). The offset and the size are multiples of 4 (WebGPU's
/// rule for a copy) and inside the buffer, or the access is a declaration error
/// ([`GraphErrorKind::BadSubresource`]). [`BufferRange::WHOLE`] is the whole buffer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BufferRange {
    /// The first byte.
    pub offset: u64,
    /// Bytes; 0: every byte from `offset` to the buffer's end.
    pub size: u64,
}

impl BufferRange {
    /// Every byte of the buffer.
    pub const WHOLE: BufferRange = BufferRange { offset: 0, size: 0 };

    /// `size` bytes from `offset` (a size of 0: to the buffer's end).
    pub const fn new(offset: u64, size: u64) -> Self {
        BufferRange { offset, size }
    }

    /// The bytes from `offset` to the buffer's end.
    pub const fn from(offset: u64) -> Self {
        BufferRange { offset, size: 0 }
    }

    /// Whether this is [`Self::WHOLE`].
    pub(crate) const fn is_whole(&self) -> bool {
        self.offset == 0 && self.size == 0
    }

    /// The range inside a buffer of `whole` bytes, `[offset, size]`, or `None` when it is not inside it, is empty,
    /// or is not on 4-byte boundaries.
    pub(crate) fn resolve(&self, whole: u64) -> Option<[u64; 2]> {
        let size = if self.size == 0 {
            whole.checked_sub(self.offset)?
        } else {
            self.size
        };
        let inside = self.offset.checked_add(size).is_some_and(|end| end <= whole);
        (size > 0 && inside && self.offset.is_multiple_of(4) && size.is_multiple_of(4))
            .then_some([self.offset, size])
    }

    /// Whether two ranges share a byte (a size of 0 reaching to the end).
    pub(crate) fn overlaps(&self, other: &BufferRange) -> bool {
        let end = |range: &BufferRange| {
            if range.size == 0 {
                u64::MAX
            } else {
                range.offset.saturating_add(range.size)
            }
        };
        self.offset < end(other) && other.offset < end(self)
    }
}

/// The views a frame's resources are kept apart by at most ([`PassBuilder::view`]): a camera's own targets beside
/// another's (CM2, task V1: overlapping rectangles). View 0 is the frame's own: the one every pass uses unless it
/// says.
pub const MAX_VIEWS: u16 = 16;

/// An access's view: the pass's ([`PassBuilder::view`]), or the frame's (view 0) where the pass's view has no
/// instance of the name.
pub(crate) const PASS_VIEW: u16 = u16::MAX;

/// Which part of a resource an access uses (CM2, seam S0b): its layers and mip levels, and for a sampled read how
/// the layers are seen. [`Subresource::WHOLE`], what [`PassBuilder::access`] and the calls built on it use, is the
/// view the pool makes of the whole texture (`gpu::TextureSpec::whole_view`), as every access was before.
///
/// A render pass attaches one layer of one level ([`Subresource::layer`], [`Subresource::layer_mip`],
/// [`Subresource::face`]); a shader samples a range ([`Subresource::layers`]: a `D2Array`) or a cube
/// ([`Subresource::cube`], [`Subresource::cubes`]); a storage write writes one level of any of these but a cube
/// ([`Subresource::at_mip`]); a copy copies whole layers of one level. Two accesses of one name in a pass are allowed
/// when their parts do not overlap (a copy from layer 0 into layer 4, a level sampled into the next). A volume has
/// one layer, whatever its depth.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Subresource {
    pub base_layer: u32,
    /// 0: every layer from `base_layer`.
    pub layer_count: u32,
    pub base_mip: u32,
    /// 0: every level from `base_mip`.
    pub mip_count: u32,
    /// How the view reads the layers; `None`: as the pool's whole view does (`D2Array` of a layered texture, `D2` of
    /// one layer).
    pub dimension: Option<TextureViewDimension>,
}

impl Subresource {
    /// Every layer and level, through the pool's whole view.
    pub const WHOLE: Subresource = Subresource {
        base_layer: 0,
        layer_count: 0,
        base_mip: 0,
        mip_count: 0,
        dimension: None,
    };

    /// Layer `layer` of level 0, as a `D2` view: what a pass draws one cascade into.
    pub const fn layer(layer: u32) -> Self {
        Subresource::layer_mip(layer, 0)
    }

    /// Layer `layer` of level `mip`, as a `D2` view.
    pub const fn layer_mip(layer: u32, mip: u32) -> Self {
        Subresource {
            base_layer: layer,
            layer_count: 1,
            base_mip: mip,
            mip_count: 1,
            dimension: Some(TextureViewDimension::D2),
        }
    }

    /// Level `mip` of layer 0, as a `D2` view: one level of a chain.
    pub const fn mip(mip: u32) -> Self {
        Subresource::layer_mip(0, mip)
    }

    /// `count` layers from `first`, every level, as a `D2Array` view: what a shader samples an array's range through.
    pub const fn layers(first: u32, count: u32) -> Self {
        Subresource {
            base_layer: first,
            layer_count: count,
            base_mip: 0,
            mip_count: 0,
            dimension: Some(TextureViewDimension::D2Array),
        }
    }

    /// Face `face` (0 to 5, WebGPU's order +X, -X, +Y, -Y, +Z, -Z) of cube `cube`: layer `6 * cube + face`.
    pub const fn face(cube: u32, face: u32) -> Self {
        Subresource::layer(cube * 6 + face)
    }

    /// Cube `cube` (layers `6 * cube` to `6 * cube + 5`), every level, as a `Cube` view.
    pub const fn cube(cube: u32) -> Self {
        Subresource {
            base_layer: cube * 6,
            layer_count: 6,
            base_mip: 0,
            mip_count: 0,
            dimension: Some(TextureViewDimension::Cube),
        }
    }

    /// `count` cubes from `first`, every level, as a `CubeArray` view.
    pub const fn cubes(first: u32, count: u32) -> Self {
        Subresource {
            base_layer: first * 6,
            layer_count: count * 6,
            base_mip: 0,
            mip_count: 0,
            dimension: Some(TextureViewDimension::CubeArray),
        }
    }

    /// Level `mip` alone of this part, the same layers seen the same way: `Subresource::WHOLE.at_mip(2)` is every
    /// layer of level 2 (or the whole of a volume's level 2), what a storage write writes of a chain.
    pub const fn at_mip(self, mip: u32) -> Self {
        Subresource {
            base_mip: mip,
            mip_count: 1,
            ..self
        }
    }

    /// Whether this is [`Self::WHOLE`].
    pub(crate) fn is_whole(&self) -> bool {
        *self == Subresource::WHOLE
    }

    /// The layers and levels it covers of a texture of `layers` layers and `mips` levels, `[first layer, layers,
    /// first level, levels]`, or `None` when they are not inside it (or are none).
    pub(crate) fn resolve(&self, layers: u32, mips: u32) -> Option<[u32; 4]> {
        let rest = |base: u32, count: u32, whole: u32| {
            let count = if count == 0 {
                whole.saturating_sub(base)
            } else {
                count
            };
            (count > 0 && base.checked_add(count).is_some_and(|end| end <= whole)).then_some(count)
        };
        let layer_count = rest(self.base_layer, self.layer_count, layers.max(1))?;
        let mip_count = rest(self.base_mip, self.mip_count, mips.max(1))?;
        Some([self.base_layer, layer_count, self.base_mip, mip_count])
    }

    /// Whether it covers every layer and level of a texture of `layers` layers and `mips` levels.
    pub(crate) fn covers(&self, layers: u32, mips: u32) -> bool {
        self.resolve(layers, mips) == Some([0, layers.max(1), 0, mips.max(1)])
    }

    /// Whether two parts share a layer of a level (a count of 0 reaching to the end).
    pub(crate) fn overlaps(&self, other: &Subresource) -> bool {
        let end = |base: u32, count: u32| {
            if count == 0 {
                u32::MAX
            } else {
                base.saturating_add(count)
            }
        };
        self.base_layer < end(other.base_layer, other.layer_count)
            && other.base_layer < end(self.base_layer, self.layer_count)
            && self.base_mip < end(other.base_mip, other.mip_count)
            && other.base_mip < end(self.base_mip, self.mip_count)
    }
}

/// How a pass uses a resource. A read (sampled, storage read, copy source, a load) needs what an earlier pass wrote
/// (or, for a history or persistent resource, an earlier frame).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Access {
    /// Sampled in a shader: written by an earlier pass.
    Sampled,
    /// A colour attachment, begun with `load` (a load needs an earlier pass's write) and kept after the pass if
    /// `store`.
    Colour { load: ColorLoad, store: bool },
    /// The depth attachment, as [`Access::Colour`]. `DepthLoad::Load` with `store` false is a read-only depth test.
    Depth { load: DepthLoad, store: bool },
    /// Read as a storage texture (D1). The device binds a storage texture for writes alone, as WebGPU's core does: a
    /// pass samples what it reads ([`Access::Sampled`]).
    StorageRead,
    /// Written as a storage texture, one level of it: the texels it does not write keep what they held (undefined for
    /// a frame resource's first write).
    StorageWrite,
    /// Read and written as a storage texture: needs an earlier write.
    StorageReadWrite,
    /// The source of a copy: a texture's layers ([`PassBuilder::copy`]) or a buffer's bytes
    /// ([`PassBuilder::copy_buffer`]).
    CopySource,
    /// The destination of a copy: the texels (or bytes) it does not copy keep what they held.
    CopyDestination,
    /// The single-sampled texture a multisampled colour attachment of the pass, `from`, is resolved into at the
    /// pass's end (a render pass's resolve target; D1).
    Resolve { from: &'static str },
    /// A buffer read as a uniform block (D1b).
    Uniform,
    /// A buffer read as a vertex buffer (D1b).
    Vertex,
    /// A buffer read as an index buffer (D1b).
    Index,
    /// A buffer read as a draw's or a dispatch's indirect arguments (D1b).
    Indirect,
    /// A buffer written from the core's memory before the pass's work (`Device::buffer_write`; D1b): what it does not
    /// write keeps what it held.
    Upload,
    /// A buffer whose bytes the host reads back (CM3, seam S0b): copied out after the pass's work
    /// (`Device::readback_request`, which [`super::readback`] calls) and answered a later frame. A read of what an
    /// earlier pass wrote, in any pass's work; a pass that only reads back writes no resource, so it is a root of the
    /// frame and what it reads is never culled.
    Readback,
}

impl Access {
    /// Whether the access writes the resource.
    pub(crate) const fn writes(&self) -> bool {
        matches!(
            self,
            Access::Colour { .. }
                | Access::Depth { .. }
                | Access::StorageWrite
                | Access::StorageReadWrite
                | Access::CopyDestination
                | Access::Resolve { .. }
                | Access::Upload
        )
    }

    /// Whether the access is a storage binding's (a buffer's or a texture's).
    pub(crate) const fn stores(&self) -> bool {
        matches!(
            self,
            Access::StorageRead | Access::StorageWrite | Access::StorageReadWrite
        )
    }

    /// Whether the access is only a texture's (sampled, an attachment, a resolve).
    pub(crate) const fn texture_only(&self) -> bool {
        matches!(
            self,
            Access::Sampled | Access::Colour { .. } | Access::Depth { .. } | Access::Resolve { .. }
        )
    }

    /// Whether the access is only a buffer's (uniform, vertex, index, indirect, an upload, a readback).
    pub(crate) const fn buffer_only(&self) -> bool {
        matches!(
            self,
            Access::Uniform
                | Access::Vertex
                | Access::Index
                | Access::Indirect
                | Access::Upload
                | Access::Readback
        )
    }

    /// Whether the access is an attachment of a render pass.
    pub(crate) const fn attaches(&self) -> bool {
        matches!(self, Access::Colour { .. } | Access::Depth { .. })
    }

    /// Whether the access is a copy's.
    pub(crate) const fn copies(&self) -> bool {
        matches!(self, Access::CopySource | Access::CopyDestination)
    }

    /// Whether the access reads the resource without writing it (a sampled or storage read, a copy's source).
    pub(crate) const fn reads_only(&self) -> bool {
        matches!(
            self,
            Access::Sampled
                | Access::StorageRead
                | Access::CopySource
                | Access::Uniform
                | Access::Vertex
                | Access::Index
                | Access::Indirect
                | Access::Readback
        )
    }

    /// Whether the access writes every texel without reading any (a cleared attachment): what an earlier pass wrote
    /// is not needed by a reader after it.
    pub(crate) const fn overwrites(&self) -> bool {
        matches!(
            self,
            Access::Colour {
                load: ColorLoad::Clear(_),
                ..
            } | Access::Depth {
                load: DepthLoad::Clear(_),
                ..
            } | Access::Resolve { .. }
        )
    }

    /// Whether the access needs what an earlier pass wrote.
    pub(crate) const fn needs_earlier_write(&self) -> bool {
        matches!(
            self,
            Access::Sampled
                | Access::StorageRead
                | Access::StorageReadWrite
                | Access::CopySource
                | Access::Uniform
                | Access::Vertex
                | Access::Index
                | Access::Indirect
                | Access::Readback
                | Access::Colour {
                    load: ColorLoad::Load,
                    ..
                }
                | Access::Depth {
                    load: DepthLoad::Load,
                    ..
                }
        )
    }
}

/// A pass of this frame's graph: what [`GraphState::add_pass`] answers and [`GraphState::targets`] takes. Valid for
/// the frame it was declared in; a pass keeps it in its state from `setup` to `execute`. The default is no pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PassId(pub(crate) u16);

impl PassId {
    /// No pass: what [`GraphState::targets`] answers `None` for.
    pub const NONE: PassId = PassId(u16::MAX);
}

impl Default for PassId {
    fn default() -> Self {
        PassId::NONE
    }
}

/// A pass as declared.
#[derive(Clone, Copy, Debug)]
pub(crate) struct PassDecl {
    pub name: &'static str,
    /// Its accesses: `accesses[first..first + count]`.
    pub first: u32,
    pub count: u32,
    /// What it declared itself as ([`PassBuilder::kind`]), and the phase it named ([`PassBuilder::phase`]).
    pub kind: Option<PassKind>,
    pub phase: Option<Phase>,
    pub work: PassWork,
    /// The pass it runs after ([`PassBuilder::after`]); empty for none.
    pub after: &'static str,
    /// The view its creates and accesses are of ([`PassBuilder::view`]); 0, the frame's, unless it said.
    pub view: u16,
    /// Whether it is a chain of dispatches ([`PassBuilder::chained`]).
    pub chained: bool,
}

/// A resource as declared: its name and view, description and the pass that made it.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ResourceDecl {
    pub name: &'static str,
    /// The texture's description; for a buffer, a placeholder of its lifetime (one layer, one level).
    pub decl: TextureDecl,
    /// `Some` for a buffer ([`PassBuilder::create_buffer`]).
    pub buffer: Option<BufferDecl>,
    /// The view it is an instance for (0: the frame's).
    pub view: u16,
    /// The index of the pass that created it.
    pub creator: u16,
}

impl ResourceDecl {
    pub(crate) fn lifetime(&self) -> Lifetime {
        match self.buffer {
            Some(buffer) => buffer.lifetime,
            None => self.decl.lifetime,
        }
    }
}

/// One access of a pass: the resource by name (and view), resolved to its index by `compile`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AccessDecl {
    pub name: &'static str,
    pub access: Access,
    /// The part of the resource it uses.
    pub sub: Subresource,
    /// The bytes of a buffer it uses ([`BufferRange::WHOLE`] for every access but a buffer copy's and a readback's).
    pub range: BufferRange,
    /// The view of the instance it uses, or [`PASS_VIEW`].
    pub view: u16,
    /// Whether it reads the frame before's object of a history resource, wherever it stands
    /// ([`PassBuilder::access_before`]).
    pub before: bool,
}

/// The texture description a buffer's resource carries in its place: of its lifetime alone.
fn buffer_placeholder(decl: BufferDecl) -> TextureDecl {
    TextureDecl {
        lifetime: decl.lifetime,
        ..TextureDecl::fixed(TextureFormat::R8Unorm, 1, 1)
    }
}

/// Declares one pass into the graph: what it makes, writes and reads, in calls that chain. Dropping it ends the pass's
/// declaration; [`Self::id`] is what the pass keeps for `execute`. Every call allocates nothing; a mistake (a name
/// made twice, more than the graph's room) is recorded as the frame's [`GraphError`] and makes `compile` answer a
/// status, so `setup` never fails on its own.
///
/// D1 adds calls here (a phase, `after` another pass by name, the pass's kind, the queues it draws); a pass that
/// does not make them keeps its declaration as it is.
pub struct PassBuilder<'a> {
    pub(crate) graph: &'a mut GraphState,
    pub(crate) pass: PassId,
}

impl PassBuilder<'_> {
    /// The pass, for [`GraphState::targets`] in `execute`. [`PassId::NONE`] when the graph had no room for it.
    pub fn id(&self) -> PassId {
        self.pass
    }

    fn fail(&mut self, kind: GraphErrorKind, resource: &'static str) {
        let pass = self.graph.pass_name(self.pass);
        self.graph.fail(GraphError {
            kind,
            pass,
            resource,
        });
    }

    /// Makes `name` with `decl` this frame. The pass that creates a resource comes before every pass that uses it;
    /// it does not write it by creating it (an attachment does).
    pub fn create(&mut self, name: &'static str, decl: TextureDecl) -> &mut Self {
        self.make(name, decl, None)
    }

    /// Makes the buffer `name` with `decl` this frame (D1b): as [`Self::create`] makes a texture. A pass reads it as
    /// a uniform block, a vertex, index or indirect buffer ([`Self::uniform`], [`Self::vertex`], [`Self::index`],
    /// [`Self::indirect`]), reads or writes it as storage ([`Self::storage_read`], [`Self::storage_write`]), or writes
    /// it from the core's memory ([`Self::upload`]); its `execute` finds it in [`super::PassTargets::buffers`].
    pub fn create_buffer(&mut self, name: &'static str, decl: BufferDecl) -> &mut Self {
        self.make(name, buffer_placeholder(decl), Some(decl))
    }

    /// [`Self::create`] of view `view`'s instance, whatever the pass's own view (CM4, seam S4): what a pass that works
    /// for several views at once ([`Self::chained`], ruling R112) makes for each of them.
    pub fn create_in(&mut self, view: u16, name: &'static str, decl: TextureDecl) -> &mut Self {
        self.make_in(view, name, decl, None)
    }

    /// [`Self::create_buffer`] of view `view`'s instance ([`Self::create_in`]).
    pub fn create_buffer_in(&mut self, view: u16, name: &'static str, decl: BufferDecl) -> &mut Self {
        self.make_in(view, name, buffer_placeholder(decl), Some(decl))
    }

    /// Records a resource the pass makes, in the pass's view.
    fn make(
        &mut self,
        name: &'static str,
        decl: TextureDecl,
        buffer: Option<BufferDecl>,
    ) -> &mut Self {
        let view = self.graph.passes.get(usize::from(self.pass.0));
        let view = view.map_or(0, |pass| pass.view);
        self.make_in(view, name, decl, buffer)
    }

    /// Records a resource the pass makes for view `view`.
    fn make_in(
        &mut self,
        view: u16,
        name: &'static str,
        decl: TextureDecl,
        buffer: Option<BufferDecl>,
    ) -> &mut Self {
        if self.pass == PassId::NONE {
            return self;
        }
        if name.is_empty() || view >= MAX_VIEWS {
            self.fail(GraphErrorKind::BadDescription, name);
            return self;
        }
        if self
            .graph
            .resources
            .iter()
            .any(|r| r.name == name && r.view == view)
        {
            self.fail(GraphErrorKind::CreatedTwice, name);
            return self;
        }
        if self.graph.resources.len() >= MAX_RESOURCES
            || self.graph.resources.len() == self.graph.resources.capacity()
        {
            self.fail(GraphErrorKind::TooMany, name);
            return self;
        }
        self.graph.resources.push(ResourceDecl {
            name,
            decl,
            buffer,
            view,
            creator: self.pass.0,
        });
        self
    }

    /// Uses `name` as `access`: the general form of [`Self::colour`], [`Self::depth`] and [`Self::sample`]. The whole
    /// resource ([`Subresource::WHOLE`]); [`Self::access_at`] uses a part of it.
    pub fn access(&mut self, name: &'static str, access: Access) -> &mut Self {
        self.access_at(name, access, Subresource::WHOLE)
    }

    /// Uses part `sub` of `name` as `access` (CM2, seam S0b): one layer of a persistent array drawn while the others
    /// keep what they held, a range of it sampled, a layer copied. Two accesses of one name in a pass are allowed when
    /// their parts do not overlap.
    pub fn access_at(&mut self, name: &'static str, access: Access, sub: Subresource) -> &mut Self {
        self.record(name, PASS_VIEW, access, sub, BufferRange::WHOLE, false)
    }

    /// Reads part `sub` of what the frame before wrote into view `view`'s instance of the **history** resource `name`,
    /// wherever the read stands beside this frame's writes (CM4, seam S4): a chain that writes this frame's object and
    /// then reads both. `access` is a read. Whether an earlier frame wrote it is [`GraphState::history_valid_in`]'s.
    pub fn access_before(
        &mut self,
        name: &'static str,
        view: u16,
        access: Access,
        sub: Subresource,
    ) -> &mut Self {
        if view >= MAX_VIEWS || !access.reads_only() {
            self.fail(GraphErrorKind::BadDescription, name);
            return self;
        }
        self.record(name, view, access, sub, BufferRange::WHOLE, true)
    }

    /// Makes the pass a **chain** (CM4, seam S4): a compute pass of many dispatches, each its own usage scope as
    /// WebGPU's are, declared in the order they run. So the pass may use one name in several ways: a buffer one
    /// dispatch writes is what a later one reads, is sized by or writes again, and a texture stored into is sampled
    /// after. What stays the caller's to keep is that no one dispatch uses a part it writes in a second way. An access
    /// the chain has declared already is not declared again. A read in a chain sees this frame's object, also of a
    /// history resource; the frame before's is [`Self::access_before`]'s. Call it first.
    pub fn chained(&mut self) -> &mut Self {
        if let Some(pass) = self.decl() {
            pass.work = PassWork::Compute;
            pass.chained = true;
        }
        self
    }

    /// Uses part `sub` of view `view`'s instance of `name` as `access`, whatever the pass's own view (D1b): a pass of
    /// one camera reading what another camera's pass made (a composition of camera 1's picture over camera 0's).
    pub fn access_view(
        &mut self,
        name: &'static str,
        view: u16,
        access: Access,
        sub: Subresource,
    ) -> &mut Self {
        if view >= MAX_VIEWS {
            self.fail(GraphErrorKind::BadDescription, name);
            return self;
        }
        self.record(name, view, access, sub, BufferRange::WHOLE, false)
    }

    /// Records one access.
    fn record(
        &mut self,
        name: &'static str,
        view: u16,
        access: Access,
        sub: Subresource,
        range: BufferRange,
        before: bool,
    ) -> &mut Self {
        if self.pass == PassId::NONE {
            return self;
        }
        let at = usize::from(self.pass.0);
        let first = self.graph.passes[at].first as usize;
        let chained = self.graph.passes[at].chained;
        if chained
            && self.graph.accesses[first..].iter().any(|other| {
                other.access == access
                    && other.view == view
                    && other.sub == sub
                    && other.before == before
                    && other.name == name
            })
        {
            return self;
        }
        // a read and a write of one name in a pass is a history resource's previous frame read beside its write;
        // `compile` refuses it for any other resource whose parts overlap. Two reads of different kinds (a buffer's
        // indirect arguments and vertices) are two read-only usages, as WebGPU allows.
        if !chained && self.graph.accesses[first..].iter().any(|other| {
            other.name == name
                && other.view == view
                && other.before == before
                && other.access.reads_only() == access.reads_only()
                && !(access.reads_only() && other.access != access)
                && other.sub.overlaps(&sub)
                && other.range.overlaps(&range)
        }) {
            self.fail(GraphErrorKind::UsedTwice, name);
            return self;
        }
        if self.graph.accesses.len() >= MAX_ACCESSES
            || self.graph.accesses.len() == self.graph.accesses.capacity()
        {
            self.fail(GraphErrorKind::TooMany, name);
            return self;
        }
        self.graph.accesses.push(AccessDecl {
            name,
            access,
            sub,
            range,
            view,
            before,
        });
        self.graph.passes[at].count += 1;
        self
    }

    /// Makes the pass's creates and accesses from here on of view `view` (D1b; [`MAX_VIEWS`]): a camera that needs
    /// its own targets (task V1: its rectangle overlaps an earlier camera's) declares its passes in its own view, and
    /// each name it creates there is an instance of its own, beside view 0's (the frame's), labelled
    /// `<pass>/target.<view>/<name>`. An access of a name the view has no instance of uses view 0's, so a camera's
    /// pass that creates its own `depth` and G-buffer still loads and draws over the frame's `scene_colour`. Call it
    /// first, before the pass creates or uses anything. A view past [`MAX_VIEWS`] is a declaration error.
    pub fn view(&mut self, view: u16) -> &mut Self {
        if view >= MAX_VIEWS {
            let name = self.graph.pass_name(self.pass);
            self.fail(GraphErrorKind::BadDescription, name);
            return self;
        }
        if let Some(pass) = self.decl() {
            pass.view = view;
        }
        self
    }

    /// Draws into `name` as a colour attachment and resolves it into `into` at the pass's end: [`Self::colour`] then
    /// [`Self::resolve`], the multisampled scene colour's usual declaration (`store` false drops the samples).
    pub fn colour_resolved_to(
        &mut self,
        name: &'static str,
        load: ColorLoad,
        store: bool,
        into: &'static str,
    ) -> &mut Self {
        self.colour(name, load, store).resolve(name, into)
    }

    /// Reads the buffer `name` as a uniform block ([`Access::Uniform`]).
    pub fn uniform(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::Uniform)
    }

    /// Reads the buffer `name` as a vertex buffer ([`Access::Vertex`]).
    pub fn vertex(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::Vertex)
    }

    /// Reads the buffer `name` as an index buffer ([`Access::Index`]).
    pub fn index(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::Index)
    }

    /// Reads the buffer `name` as indirect arguments ([`Access::Indirect`]).
    pub fn indirect(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::Indirect)
    }

    /// Writes the buffer `name` from the core's memory ([`Access::Upload`]).
    pub fn upload(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::Upload)
    }

    /// Draws into part `sub` of `name` (one layer of one level) as a colour attachment.
    pub fn colour_at(
        &mut self,
        name: &'static str,
        sub: Subresource,
        load: ColorLoad,
        store: bool,
    ) -> &mut Self {
        self.access_at(name, Access::Colour { load, store }, sub)
    }

    /// Draws with part `sub` of `name` (one layer of one level) as the depth attachment: a shadow pass's
    /// `.depth_at(names::SHADOW_CASCADES, Subresource::layer(2), DepthLoad::Clear(1.0), true)` draws layer 2 and
    /// leaves the others as they were.
    pub fn depth_at(
        &mut self,
        name: &'static str,
        sub: Subresource,
        load: DepthLoad,
        store: bool,
    ) -> &mut Self {
        self.access_at(name, Access::Depth { load, store }, sub)
    }

    /// Samples part `sub` of `name` (a range of layers, a cube) through a view of that part.
    pub fn sample_at(&mut self, name: &'static str, sub: Subresource) -> &mut Self {
        self.access_at(name, Access::Sampled, sub)
    }

    /// Copies part `from_sub` of `from` into part `to_sub` of `to`: whole layers of one level each, as many layers,
    /// of one format and size ([`super::copy`] performs it through `Device::texture_copy`). A copy pass's
    /// ([`PassWork::Copy`]); a pass's copies pair its sources and destinations in declaration order.
    pub fn copy(
        &mut self,
        from: &'static str,
        from_sub: Subresource,
        to: &'static str,
        to_sub: Subresource,
    ) -> &mut Self {
        self.access_at(from, Access::CopySource, from_sub)
            .access_at(to, Access::CopyDestination, to_sub)
    }

    /// Copies layer `from` of `name` into its layer `to` (level 0): a cache's save or restore within one array.
    pub fn copy_layer(&mut self, name: &'static str, from: u32, to: u32) -> &mut Self {
        self.copy(name, Subresource::layer(from), name, Subresource::layer(to))
    }

    /// Copies the bytes `from_range` of the buffer `from` into the buffer `to` at byte `to_offset` (CM3, seam S0b):
    /// [`super::copy`] performs it through `Device::buffer_copy`. A copy pass's ([`PassWork::Copy`]), beside its
    /// texture copies; a pass's copies pair its sources and destinations in declaration order. The two are different
    /// buffers, the range and the offset are on 4-byte boundaries and inside their buffers
    /// ([`GraphErrorKind::BadCopy`], [`GraphErrorKind::BadSubresource`]). The graph adds the `COPY_SRC` and `COPY_DST`
    /// usages. A source read before the frame's first write of a history buffer is the frame before's (a buffer
    /// copied out of a history).
    pub fn copy_buffer(
        &mut self,
        from: &'static str,
        from_range: BufferRange,
        to: &'static str,
        to_offset: u64,
    ) -> &mut Self {
        let whole = Subresource::WHOLE;
        self.record(from, PASS_VIEW, Access::CopySource, whole, from_range, false)
            .record(
                to,
                PASS_VIEW,
                Access::CopyDestination,
                whole,
                BufferRange::from(to_offset),
                false,
            )
    }

    /// Reads the whole buffer `name` back to the host after the pass's work ([`Access::Readback`]; CM3, seam S0b).
    pub fn readback(&mut self, name: &'static str) -> &mut Self {
        self.readback_at(name, BufferRange::WHOLE)
    }

    /// Reads the bytes `range` of the buffer `name` back to the host after the pass's work ([`Access::Readback`]):
    /// the pass's `execute` asks for it with [`super::readback`], and the bytes are the host's a later frame. The
    /// graph adds the `COPY_SRC` usage. In a pass after the one that writes the buffer (a read and a write of one
    /// buffer in one pass is refused, as any is).
    pub fn readback_at(&mut self, name: &'static str, range: BufferRange) -> &mut Self {
        self.record(
            name,
            PASS_VIEW,
            Access::Readback,
            Subresource::WHOLE,
            range,
            false,
        )
    }

    /// Draws into `name` as a colour attachment, in the order of these calls (the shader's `@location`s).
    pub fn colour(&mut self, name: &'static str, load: ColorLoad, store: bool) -> &mut Self {
        self.access(name, Access::Colour { load, store })
    }

    /// Draws with `name` as the depth attachment.
    pub fn depth(&mut self, name: &'static str, load: DepthLoad, store: bool) -> &mut Self {
        self.access(name, Access::Depth { load, store })
    }

    /// Samples `name`, which an earlier pass wrote.
    pub fn sample(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::Sampled)
    }

    /// Reads `name` as a storage texture ([`Access::StorageRead`]).
    pub fn storage_read(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::StorageRead)
    }

    /// Writes `name` as a storage texture ([`Access::StorageWrite`]).
    pub fn storage_write(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::StorageWrite)
    }

    /// Copies from `name` ([`Access::CopySource`]).
    pub fn copy_from(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::CopySource)
    }

    /// Copies into `name` ([`Access::CopyDestination`]).
    pub fn copy_to(&mut self, name: &'static str) -> &mut Self {
        self.access(name, Access::CopyDestination)
    }

    /// Resolves the pass's multisampled colour attachment `from` into the single-sampled `into` at the pass's end
    /// ([`Access::Resolve`]): of `from`'s format and size; `from` may then be dropped (`store` false) and is often
    /// never read. A raster or full-screen pass's.
    pub fn resolve(&mut self, from: &'static str, into: &'static str) -> &mut Self {
        self.access(into, Access::Resolve { from })
    }

    /// Declares the pass as one of the frame's 36 kinds: it runs in the kind's phase, in the kinds' order
    /// ([`PassKind::ALL`]), and its targets say its kind (the pipeline key's pass byte). A pass that names no kind
    /// and no phase runs where the pass declared before it does (so passes that say neither keep declaration order).
    pub fn kind(&mut self, kind: PassKind) -> &mut Self {
        if let Some(pass) = self.decl() {
            pass.kind = Some(kind);
        }
        self
    }

    /// Runs the pass in `phase`: after the kinds of the phase, in declaration order among the passes that name only
    /// the phase. With [`Self::kind`], it moves the kind to another phase.
    pub fn phase(&mut self, phase: Phase) -> &mut Self {
        if let Some(pass) = self.decl() {
            pass.phase = Some(phase);
        }
        self
    }

    /// Runs the pass after the pass named `pass` (within its phase: naming a pass of a later phase, or a cycle, is a
    /// declaration error). A name no pass has this frame (a disabled pass) changes nothing.
    pub fn after(&mut self, pass: &'static str) -> &mut Self {
        if let Some(decl) = self.decl() {
            decl.after = pass;
        }
        self
    }

    /// What the pass does with the device ([`PassWork`]): raster unless said. A compute pass makes no attachment and
    /// no copy; a copy pass only copies (and reads back); a render pass (raster, full-screen) makes no copy.
    pub fn work(&mut self, work: PassWork) -> &mut Self {
        if let Some(pass) = self.decl() {
            pass.work = work;
        }
        self
    }

    /// The pass's record, unless the graph had no room for it.
    fn decl(&mut self) -> Option<&mut PassDecl> {
        self.graph.passes.get_mut(usize::from(self.pass.0))
    }
}

impl GraphState {
    /// Starts the declaration of a pass named `name` (the first part of its objects' labels, and its `passMs` key).
    /// Passes run in the order they are added. A name that is empty or holds a `/` is a declaration error.
    pub fn add_pass(&mut self, name: &'static str) -> PassBuilder<'_> {
        if name.is_empty() || name.contains('/') {
            self.fail(GraphError {
                kind: GraphErrorKind::BadDescription,
                pass: name,
                resource: "",
            });
            return PassBuilder {
                graph: self,
                pass: PassId::NONE,
            };
        }
        if self.passes.len() >= MAX_PASSES || self.passes.len() == self.passes.capacity() {
            self.fail(GraphError {
                kind: GraphErrorKind::TooMany,
                pass: name,
                resource: "",
            });
            return PassBuilder {
                graph: self,
                pass: PassId::NONE,
            };
        }
        let pass = PassId(self.passes.len() as u16);
        self.passes.push(PassDecl {
            name,
            first: self.accesses.len() as u32,
            count: 0,
            kind: None,
            phase: None,
            work: PassWork::Raster,
            after: "",
            view: 0,
            chained: false,
        });
        PassBuilder { graph: self, pass }
    }

    /// Whether a pass declared so far this frame creates `name` ([`PassBuilder::create`]), in any view. A later pass
    /// that uses a resource only when its maker is in the frame asks this before declaring the use: a use of a name no
    /// pass created is a declaration error.
    pub fn created(&self, name: &str) -> bool {
        self.resources.iter().any(|r| r.name == name)
    }

    /// Whether a pass declared so far this frame creates view `view`'s instance of `name` (D1b).
    pub fn created_in(&self, name: &str, view: u16) -> bool {
        self.resources
            .iter()
            .any(|r| r.name == name && r.view == view)
    }

    /// The index of the resource an access of `name` in `view` ([`PASS_VIEW`]: the pass's, else the frame's) by a
    /// pass of view `pass_view` uses, among the frame's declarations.
    pub(crate) fn find(&self, name: &str, view: u16, pass_view: u16) -> Option<usize> {
        let exact = |view: u16| {
            self.resources
                .iter()
                .position(|r| r.name == name && r.view == view)
        };
        if view == PASS_VIEW {
            exact(pass_view).or_else(|| exact(0))
        } else {
            exact(view)
        }
    }

    /// The name `pass` was declared with; empty for none.
    pub(crate) fn pass_name(&self, pass: PassId) -> &'static str {
        self.passes
            .get(usize::from(pass.0))
            .map_or("", |decl| decl.name)
    }
}
