//! The device interface (ADR 0540: one interface, pluggable GPU backends; `api-and-models.md` section 7.1,
//! `architecture.md` sections 2.2, 2.3 and 3.2): what the render core asks of a GPU. `render-wgpu` implements it for
//! the web, `render-null` records calls for tests, and a console backend is written behind the same trait without
//! this crate knowing.
//!
//! Rules of the shape:
//! - **Handles, not objects.** Every resource is a `u32` id the backend hands out; 0 is never a live id. The core keeps
//!   ids in columns and never holds a backend type, so this crate names no GPU library and no browser type.
//! - **Nothing blocks and nothing is a promise.** A render pipeline is asked for and then polled
//!   ([`Device::render_pipeline_request`], [`Device::render_pipeline_state`]); timings are read back when they have
//!   arrived ([`Device::timestamps_take`]). [`Device::poll`] is where a backend moves its asynchronous work along.
//! - **A pass is data.** The core fills a slice of [`PassCommand`] and gives the whole pass to the backend in one
//!   call ([`Device::render_pass`]), so the per-draw path has no call across this trait and a recording device stores
//!   exactly what it was given.
//! - **Static dispatch.** The core's functions are generic over `D: Device`; nothing on the per-frame path is a trait
//!   object.
//!
//! **Proof stage.** `render-wgpu` implements this on the web (task P7a), with a surface on a canvas and presenting
//! (task P8: [`Device::surface_create`] to [`Device::frame_end`]). Task P7b's cascade pass (a depth-only instanced
//! pass into one layer of an imported array texture) found everything it draws with already here, and added what
//! keeps ids honest around it: [`Device::epoch`], [`Device::pipeline_error`], and the rule that a pass naming a bind
//! group or a view of a texture that is gone is refused ([`Device::render_pass`]).
//!
//! **Ids and attaches.** An id is the device's that made it. When the GPU device is lost and another is attached,
//! every id of the old one is dead, and a new device's ids may be the same numbers. Ids do not carry the attach: an
//! id is 32 bits, and bits spent on an attach count would either wrap after a few attaches or shrink every pool. The
//! attach is the device's instead ([`Device::epoch`]): whoever keeps ids keeps the epoch they were made in beside
//! them and drops them all when the device it is handed answers another.
//!
//! **The first frame (task F28)** added what the core frame draws with: the half-float targets Babylon's geometry
//! pass uses ([`TextureFormat::R16Float`], [`TextureFormat::Rg16Float`]) and pass timings ([`Device::timestamps_take`],
//! with the bookkeeping every backend shares in [`timing`]).
//!
//! **Layered textures (CM2, seam S0b, ruling R80)** added what the shadow maps draw with: views of one layer and mip,
//! of a range of layers, of a cube and of a cube's face ([`TextureViewDesc::layer_mip`], [`TextureViewDesc::layers`],
//! [`TextureViewDesc::cube`], [`TextureViewDesc::face`]), a copy of whole layers between textures
//! ([`Device::texture_copy`], whose rules are [`TextureCopy::extent`], shared by every backend), and
//! [`Caps::float32_filterable`].
//!
//! **Resolve targets (CM2, task D1b)** added what anti-aliasing will draw with: a render pass whose multisampled
//! colour attachments are resolved into single-sampled views at its end ([`Device::render_pass_resolved`]), with the
//! rules every backend checks before it records ([`resolve_check`], [`sample_count_valid`],
//! [`TextureFormat::resolves`]). The resolve is a slice beside [`RenderPassDesc`], not a field of
//! [`ColorAttachment`], so a pass that resolves nothing keeps its calls.
//!
//! **Compute, indirect draws, buffer copies and readbacks (CM3, seam S0b, ruling R94)** added what the GPU-driven
//! kinds run with, and nothing of any kind's own:
//! - **Compute pipelines** are asked for and polled as render pipelines are ([`Device::compute_pipeline_request`],
//!   [`Device::compute_pipeline_state`]); their ids are a type of their own ([`ComputePipelineId`]), so a compute
//!   pipeline cannot be set in a render pass.
//! - **A compute pass is data** as a render pass is: a slice of [`ComputeCommand`] given whole
//!   ([`Device::compute_pass`]): bind groups, dispatches, and dispatches whose size the GPU reads from a buffer.
//! - **Indirect draws** are two commands of a render pass ([`PassCommand::DrawIndirect`],
//!   [`PassCommand::DrawIndexedIndirect`]). There is no multi-draw form: WebGPU has none without a feature (wgpu's
//!   `multi_draw_indirect` on the web is a loop of `drawIndirect`, `wgpu/src/backend/webgpu.rs`), so a caller that
//!   draws several writes several commands, which is the same work. An indirect draw whose arguments name a first
//!   instance other than 0 needs WebGPU's optional `indirect-first-instance`, which this interface does not ask for:
//!   **an indirect draw's first instance is 0**, and a draw finds its instances through a buffer it binds.
//! - **Buffer copies** ([`Device::buffer_copy`]; the rules are [`BufferCopy::check`], shared by every backend). There
//!   is no texture-to-buffer copy: nothing the frame reads back is a texture (the depth pyramid is one `f32` buffer
//!   a compute kernel writes, `src/engine/render/visibility/pyramid.ts`; the clusters' counters and marks are
//!   buffers), and a capture of a target is the harness's, through the browser.
//! - **Readbacks** ([`Device::readback_request`], [`Device::readback_next_in`], [`Device::readback_take`]): the bytes of
//!   a range of a buffer, asked for while a frame is recorded and answered at a later [`Device::poll`]. The staging
//!   buffer is the backend's; the bookkeeping every backend shares is [`readback`].
//! - **Storage and indirect buffers** were already nameable ([`buffer_usage::STORAGE`], [`buffer_usage::INDIRECT`],
//!   [`BindingType::StorageBuffer`]); [`storage_binding_valid`] says which stages WebGPU lets each kind be seen from.
//!
//! Every method this seam added has a provided body that refuses ([`DeviceError::NotImplemented`]), as
//! [`Device::render_pass_resolved`] has, so a recording wrapper that forwards the older calls keeps compiling; a
//! wrapper that a compute pass runs through forwards these too.
//!
//! **Memory scopes (CM3, task Q34)** added the device's word on an allocation. A browser answers a buffer or a texture
//! it has no memory for as if it had made it, and says so only later: [`Device::scope_open`] and
//! [`Device::scope_close`] around the allocations of one thing, then [`Device::scope_take`] once a frame until it says
//! [`ScopeAnswer::Made`] or [`ScopeAnswer::NoMemory`]; [`Device::scope_forget`] where the thing went first. The
//! bookkeeping every backend shares is [`scopes`]. The provided bodies are a device that says at the call all it has to
//! say: a scope of its is the null id, and made.
//!
//! **Lighting's resources (CM4, task S1)** added what the frame is lit with:
//! - **Storage textures** ([`BindingType::StorageTexture`]): a kernel, or a fragment, writes a texture. Write-only, one
//!   level at a time ([`TextureViewDesc::level`]), as 2D, 2D array or 3D; a cube is written as the array of its faces.
//! - **Volumes and cube arrays**: views of a 3D texture ([`TextureViewDesc::volume`]) and of many cubes
//!   ([`TextureViewDesc::cubes`]), which a pass draws a face at a time ([`TextureViewDesc::face`]). A slice of a volume
//!   is no attachment: a volume is written by a kernel, or filled by copies.
//! - **Formats**: small floats, integers and the compressed families, and one table of what each may do
//!   ([`mod@format`]).
//! - **A copy of a region** between colour textures ([`Device::texture_copy_region`]).
//! - **The rules by name** a texture, a view and a region ([`textures`]) and a layout ([`layouts`]) are held to by every
//!   backend, as a bind group is ([`groups`]): a stage that sees more textures than the device allows is refused
//!   ([`layouts::LayoutRule::StageTextures`]), never drawn with one missing.

#![no_std]

use core::any::Any;

pub mod format;
pub mod groups;
pub mod layouts;
pub mod readback;
pub mod scopes;
pub mod textures;
pub mod timing;

pub use format::AstcBlock;
pub use layouts::storage_binding_valid;
pub use textures::{TextureRegion, TextureRegionCopy};

macro_rules! handle {
    ($(#[doc = $doc:literal])* $name:ident) => {
        $(#[doc = $doc])*
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
        #[repr(transparent)]
        pub struct $name(pub u32);

        impl $name {
            /// The id no resource has.
            pub const NULL: $name = $name(0);

            /// Whether this is [`Self::NULL`].
            #[inline]
            pub const fn is_null(self) -> bool {
                self.0 == 0
            }
        }
    };
}

handle!(
    /// A GPU buffer.
    BufferId
);
handle!(
    /// A texture: made by the device, or imported into a slot.
    TextureId
);
handle!(
    /// A view of a texture: what a pass draws into and a bind group samples.
    TextureViewId
);
handle!(
    /// A sampler.
    SamplerId
);
handle!(
    /// A shader module.
    ShaderId
);
handle!(
    /// The layout of one bind group.
    BindGroupLayoutId
);
handle!(
    /// A bind group.
    BindGroupId
);
handle!(
    /// A render pipeline, ready or not ([`PipelineState`]).
    PipelineId
);
handle!(
    /// A compute pipeline, ready or not ([`PipelineState`]). Not a [`PipelineId`]: a render pass takes no compute
    /// pipeline and a compute pass no render pipeline, and the two types say so.
    ComputePipelineId
);
handle!(
    /// A readback on its way or answered ([`Device::readback_request`]). Dead once taken, dropped or cancelled.
    ReadbackId
);
handle!(
    /// The allocations of one thing, whose memory the device answers for later ([`Device::scope_open`]). Dead once
    /// its answer is taken; the null id is made ([`Device::scope_take`]).
    ScopeId
);
handle!(
    /// A command encoder: passes are recorded into it, then it is submitted.
    EncoderId
);
handle!(
    /// A surface: what a frame is presented on (a canvas on the web, a window elsewhere).
    SurfaceId
);

/// Why a call was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceError {
    /// The backend does not do this yet.
    NotImplemented,
    /// An id that is null, was destroyed, or belongs to another kind.
    BadHandle,
    /// A descriptor the backend cannot honour (a size of zero, a format the use does not allow).
    BadDescriptor,
    /// The device has no memory for it.
    OutOfMemory,
    /// The device is lost; the host attaches a new one (architecture.md section 3.4).
    Lost,
    /// The device lacks the feature (timestamps on an adapter without them, a present mode the surface has not).
    Unsupported,
    /// The surface no longer matches what it presents on (its size changed under it): configure it again
    /// ([`Device::surface_configure`]) and acquire again. This frame is not drawn.
    SurfaceOutdated,
    /// The surface is gone (its last configure was refused, or the platform took it away): destroy it, make it
    /// again on the same target ([`Device::surface_create`]) and configure it. The device itself is not lost.
    SurfaceLost,
    /// The surface has no texture for this frame (it is hidden, or the platform was not ready in time): skip the
    /// frame and acquire again at the next one. Nothing needs to be made again.
    NoFrame,
}

/// What a call returns.
pub type DeviceResult<T> = Result<T, DeviceError>;

/// What the attached device can do.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Caps {
    /// Pass timings can be asked for ([`RenderPassDesc::timestamp`]).
    pub timestamps: bool,
    /// The largest side of a 2D texture.
    pub max_texture_size: u32,
    /// The most layers of a texture array.
    pub max_array_layers: u32,
    /// `R32Float` can be sampled with a filtering sampler (WebGPU's optional `float32-filterable` feature, wgpu's
    /// `FLOAT32_FILTERABLE`). Without it a 32-bit float texture is read only with a non-filtering sampler or
    /// `textureLoad`, and a target that must be filtered falls back to `R16Float` (ADR 0759, `viewDepthType`).
    pub float32_filterable: bool,
    /// The largest side of a 3D texture, its depth among them.
    pub max_texture_size_3d: u32,
    /// The most sampled textures one shader stage sees over all its bind groups (`maxSampledTexturesPerShaderStage`:
    /// 16 at least).
    pub max_sampled_textures: u32,
    /// The most storage textures one shader stage sees (`maxStorageTexturesPerShaderStage`: 4 at least).
    pub max_storage_textures: u32,
    /// The most storage buffers one shader stage sees (`maxStorageBuffersPerShaderStage`: 8 at least). A device made
    /// with its adapter's limits, as the host makes it, has more on every desktop GPU.
    pub max_storage_buffers: u32,
    /// A shader can write `R8Unorm` as a storage texture (WebGPU's optional `texture-formats-tier1`). What else the
    /// feature brings no cap says ([`format`]).
    pub texture_formats_tier1: bool,
    /// `Rg11b10Ufloat` can be drawn into, blended and multisampled (WebGPU's optional `rg11b10ufloat-renderable`).
    /// Without it the format is sampled and copied only.
    pub rg11b10_renderable: bool,
    /// The BC formats can be used (WebGPU's `texture-compression-bc`): desktop GPUs.
    pub texture_compression_bc: bool,
    /// The ETC2 and EAC formats can be used (`texture-compression-etc2`): mobile GPUs and Apple's.
    pub texture_compression_etc2: bool,
    /// The ASTC formats can be used (`texture-compression-astc`): mobile GPUs and Apple's.
    pub texture_compression_astc: bool,
}

/// Buffer uses, as bits of [`BufferDesc::usage`]. The values are WebGPU's `GPUBufferUsage`.
///
/// There is no map bit: the core never maps a buffer. What it reads back it asks the device for
/// ([`Device::readback_request`]), and the buffer the platform maps is the backend's own.
pub mod buffer_usage {
    /// The source of a [`Device::buffer_copy`] or of a [`Device::readback_request`].
    pub const COPY_SRC: u32 = 0x0004;
    /// Written by [`Device::buffer_write`], or the destination of a [`Device::buffer_copy`].
    pub const COPY_DST: u32 = 0x0008;
    pub const INDEX: u32 = 0x0010;
    pub const VERTEX: u32 = 0x0020;
    pub const UNIFORM: u32 = 0x0040;
    /// Bound as a storage buffer ([`BindingType::StorageBuffer`]), read-only or read-write.
    pub const STORAGE: u32 = 0x0080;
    /// Holds the arguments of an indirect draw or dispatch ([`PassCommand::DrawIndirect`],
    /// [`ComputeCommand::DispatchIndirect`]).
    pub const INDIRECT: u32 = 0x0100;
}

/// Bytes of the arguments of a [`PassCommand::DrawIndirect`]: four little-endian `u32` (vertex count, instance
/// count, first vertex, first instance), WebGPU's `drawIndirect` layout.
pub const DRAW_INDIRECT_BYTES: u64 = 16;
/// Bytes of the arguments of a [`PassCommand::DrawIndexedIndirect`]: index count, instance count, first index (three
/// `u32`), base vertex (`i32`), first instance (`u32`), WebGPU's `drawIndexedIndirect` layout.
pub const DRAW_INDEXED_INDIRECT_BYTES: u64 = 20;
/// Bytes of the arguments of a [`ComputeCommand::DispatchIndirect`]: three `u32`, the workgroup counts in x, y, z.
pub const DISPATCH_INDIRECT_BYTES: u64 = 12;

/// The most workgroups a dispatch runs in one dimension where a device says no more: WebGPU's default
/// `maxComputeWorkgroupsPerDimension`, which every device has at least. A backend refuses a
/// [`ComputeCommand::Dispatch`] past its device's limit ([`DeviceError::BadDescriptor`]); a kernel that keeps each
/// dimension within this runs everywhere.
pub const DISPATCH_GROUPS_MOST: u32 = 65_535;

/// What a dynamic offset of a `SetBindGroup` is a multiple of where a device says no other: WebGPU's default
/// `minUniformBufferOffsetAlignment` and `minStorageBufferOffsetAlignment`, which is also the largest value the
/// specification lets a device state for either, so an offset that is a multiple of it is valid on every device.
/// [`Caps`] carries neither limit (as it carries no workgroup limit: [`DISPATCH_GROUPS_MOST`]); this is the seam's one
/// number for both. The spec runner refuses a stride that is not a multiple of it when a pass is declared
/// (`render_core::graph::spec`), and the recording device refuses such an offset as a GPU would (`render_null`).
pub const DYNAMIC_OFFSET_ALIGNMENT: u64 = 256;

/// What a buffer is, as far as a copy, an indirect call or a readback cares: what each backend knows of its buffers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BufferShape {
    /// Bytes.
    pub size: u64,
    /// Bits of [`buffer_usage`].
    pub usage: u32,
}

/// Whether `bytes` at `offset` are inside a buffer of `size` bytes.
const fn range_fits(size: u64, offset: u64, bytes: u64) -> bool {
    match offset.checked_add(bytes) {
        Some(end) => end <= size,
        None => false,
    }
}

/// A copy of bytes of one buffer into another ([`Device::buffer_copy`]). Offsets and the size are bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BufferCopy {
    pub source: BufferId,
    pub source_offset: u64,
    pub destination: BufferId,
    pub destination_offset: u64,
    /// Bytes; a multiple of 4, at least 4.
    pub size: u64,
}

impl BufferCopy {
    /// Whether WebGPU takes the copy (`copyBufferToBuffer`'s validation): two different buffers, `COPY_SRC` on the
    /// source and `COPY_DST` on the destination, the size and both offsets multiples of 4, and both ranges inside
    /// their buffers. [`DeviceError::BadDescriptor`] otherwise; so is a size of 0, which WebGPU takes and which
    /// copies nothing (a caller that asks for it has a size wrong).
    pub fn check(&self, source: &BufferShape, destination: &BufferShape) -> DeviceResult<()> {
        let fits = self.source != self.destination
            && self.size > 0
            && self.size.is_multiple_of(4)
            && self.source_offset.is_multiple_of(4)
            && self.destination_offset.is_multiple_of(4)
            && source.usage & buffer_usage::COPY_SRC != 0
            && destination.usage & buffer_usage::COPY_DST != 0
            && range_fits(source.size, self.source_offset, self.size)
            && range_fits(destination.size, self.destination_offset, self.size);
        if fits {
            Ok(())
        } else {
            Err(DeviceError::BadDescriptor)
        }
    }
}

/// Whether WebGPU reads the `bytes` of an indirect call's arguments at `offset` of `buffer`
/// ([`DRAW_INDIRECT_BYTES`], [`DRAW_INDEXED_INDIRECT_BYTES`], [`DISPATCH_INDIRECT_BYTES`]): a buffer with
/// [`buffer_usage::INDIRECT`], an offset that is a multiple of 4, the arguments inside the buffer.
/// [`DeviceError::BadDescriptor`] otherwise. Every backend checks an indirect command with it before the pass begins.
pub fn indirect_check(buffer: &BufferShape, offset: u64, bytes: u64) -> DeviceResult<()> {
    let fits = buffer.usage & buffer_usage::INDIRECT != 0
        && offset.is_multiple_of(4)
        && range_fits(buffer.size, offset, bytes);
    if fits {
        Ok(())
    } else {
        Err(DeviceError::BadDescriptor)
    }
}

/// The bytes of a range of a buffer to read back ([`Device::readback_request`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReadbackDesc {
    /// The buffer read; it has [`buffer_usage::COPY_SRC`].
    pub source: BufferId,
    /// Bytes from the buffer's start; a multiple of 4.
    pub offset: u64,
    /// Bytes; a multiple of 4, at least 4, at most [`readback::READBACK_BYTES_MOST`].
    pub size: u64,
    /// Whose bytes these are, in the caller's own numbering: carried to the answer untouched ([`Readback::channel`]),
    /// so whoever takes answers can hand each to its reader without having kept the id.
    pub channel: u32,
    /// The caller's frame number at the request, carried to the answer untouched ([`Readback::frame`]).
    pub frame: u32,
}

impl ReadbackDesc {
    /// Whether the range can be read back from `source`: as the copy into the staging buffer WebGPU validates
    /// ([`BufferCopy::check`]: `COPY_SRC`, multiples of 4, inside the buffer), and no more than
    /// [`readback::READBACK_BYTES_MOST`]. [`DeviceError::BadDescriptor`] otherwise.
    pub fn check(&self, source: &BufferShape) -> DeviceResult<()> {
        let fits = self.size > 0
            && self.size <= readback::READBACK_BYTES_MOST
            && self.size.is_multiple_of(4)
            && self.offset.is_multiple_of(4)
            && source.usage & buffer_usage::COPY_SRC != 0
            && range_fits(source.size, self.offset, self.size);
        if fits {
            Ok(())
        } else {
            Err(DeviceError::BadDescriptor)
        }
    }
}

/// Where a readback is ([`Device::readback_state`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadbackState {
    /// Asked for; the platform has not answered yet.
    Pending,
    /// Answered: [`Device::readback_take`] copies its bytes out.
    Ready,
    /// Not a live readback: taken, cancelled, dropped (too old, or its source was destroyed), or never one.
    Gone,
}

/// What a device said of a scope's allocations ([`Device::scope_take`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScopeAnswer {
    /// Nothing yet: ask again after a later [`Device::poll`].
    Waiting,
    /// It had the memory for all of them.
    Made,
    /// It had not for one of them at least: every buffer and texture made in the scope is to be destroyed and used for
    /// nothing. Also the answer of a scope that is over, or another device's.
    NoMemory,
}

/// An answered readback that waits to be taken ([`Device::readback_next`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Readback {
    pub id: ReadbackId,
    /// The request's [`ReadbackDesc::channel`].
    pub channel: u32,
    /// The request's [`ReadbackDesc::frame`].
    pub frame: u32,
    /// Bytes.
    pub size: u32,
}

/// Texture uses, as bits of [`TextureDesc::usage`]. The values are WebGPU's `GPUTextureUsage`, so an imported
/// texture's own `usage` passes through unchanged.
pub mod texture_usage {
    pub const COPY_SRC: u32 = 0x01;
    pub const COPY_DST: u32 = 0x02;
    pub const TEXTURE_BINDING: u32 = 0x04;
    pub const STORAGE_BINDING: u32 = 0x08;
    pub const RENDER_ATTACHMENT: u32 = 0x10;
}

/// Shader stages, as bits of [`BindGroupLayoutEntry::visibility`]. The values are WebGPU's `GPUShaderStage`.
pub mod shader_stage {
    pub const VERTEX: u32 = 0x1;
    pub const FRAGMENT: u32 = 0x2;
    pub const COMPUTE: u32 = 0x4;
}

/// A buffer to make.
#[derive(Clone, Copy, Debug)]
pub struct BufferDesc<'a> {
    /// `<pass>/<feature>/<asset-or-view>` (api-and-models.md section 7.5).
    pub label: &'a str,
    /// Bytes.
    pub size: u64,
    /// Bits of [`buffer_usage`].
    pub usage: u32,
}

/// The formats the core names; [`mod@format`] says what each can be used for. A backend refuses one it lacks with
/// [`DeviceError::BadDescriptor`].
///
/// The core frame's targets are Babylon's (task F28), so the two can be compared texel for texel: the scene colour
/// `Rgba16Float` and its depth `Depth32Float` (`src/engine/render/babylon/geometryPasses.ts`, `addViewTargets`); the
/// geometry pass's view depth `R32Float`, or `R16Float` where 32-bit float can't be rendered and filtered (ADR 0759,
/// `viewDepthType`), its normals `Rgba16Float`, its linear velocity `Rg16Float` (`Rgba16Float` with the reactive mask
/// in blue, ADR 0780), the blur velocity `Rgba16Float`, reflectivity and albedo `Rgba8Unorm` (the same file's
/// geometry task, `textureDescriptions`); the surface `Bgra8Unorm` or `Rgba8Unorm`, whichever the browser prefers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum TextureFormat {
    R8Unorm,
    Rgba8Unorm,
    Rgba8UnormSrgb,
    Bgra8Unorm,
    Bgra8UnormSrgb,
    /// One half-float channel: the view depth where 32-bit float can't be rendered and filtered.
    R16Float,
    /// Two half-float channels: the linear velocity.
    Rg16Float,
    Rgba16Float,
    R32Float,
    Depth16Unorm,
    Depth24Plus,
    Depth24PlusStencil8,
    Depth32Float,
    /// Three small unsigned floats in 32 bits: light with no alpha. Sampled everywhere; drawn into only with
    /// [`Caps::rg11b10_renderable`]; never written by a shader as a storage texture.
    Rg11b10Ufloat,
    /// Three floats of one shared exponent in 32 bits: light that is loaded and sampled, never drawn or written by a
    /// shader.
    Rgb9e5Ufloat,
    R32Uint,
    Rg32Uint,
    Rgba16Uint,
    Rgba32Uint,
    // The compressed families: sampled and copied, each family on the devices that have it ([`Caps`]).
    Bc1RgbaUnorm,
    Bc1RgbaUnormSrgb,
    Bc2RgbaUnorm,
    Bc2RgbaUnormSrgb,
    Bc3RgbaUnorm,
    Bc3RgbaUnormSrgb,
    Bc4RUnorm,
    Bc4RSnorm,
    Bc5RgUnorm,
    Bc5RgSnorm,
    Bc6hRgbUfloat,
    Bc6hRgbFloat,
    Bc7RgbaUnorm,
    Bc7RgbaUnormSrgb,
    Etc2Rgb8Unorm,
    Etc2Rgb8UnormSrgb,
    Etc2Rgb8A1Unorm,
    Etc2Rgb8A1UnormSrgb,
    Etc2Rgba8Unorm,
    Etc2Rgba8UnormSrgb,
    EacR11Unorm,
    EacR11Snorm,
    EacRg11Unorm,
    EacRg11Snorm,
    Astc {
        block: AstcBlock,
        srgb: bool,
    },
}

/// A texture's own shape. Arrays and cubes are `D2` with layers; the view says how they are read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextureDimension {
    D2,
    D3,
}

/// A texture to make, or the shape of an imported one whose handle can't say it ([`Device::texture_import`]).
#[derive(Clone, Copy, Debug)]
pub struct TextureDesc<'a> {
    pub label: &'a str,
    pub width: u32,
    pub height: u32,
    /// Depth of a `D3` texture; layers of a `D2` one (6 a cube).
    pub depth_or_layers: u32,
    pub mip_levels: u32,
    pub samples: u32,
    pub dimension: TextureDimension,
    pub format: TextureFormat,
    /// Bits of [`texture_usage`].
    pub usage: u32,
}

/// How a view reads its texture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextureViewDimension {
    D2,
    D2Array,
    Cube,
    CubeArray,
    D3,
}

/// Which part of a depth-stencil texture a view shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextureAspect {
    All,
    DepthOnly,
    StencilOnly,
}

/// A view to make.
#[derive(Clone, Copy, Debug)]
pub struct TextureViewDesc<'a> {
    pub label: &'a str,
    pub dimension: TextureViewDimension,
    pub aspect: TextureAspect,
    pub base_mip: u32,
    /// 0: every level from `base_mip`.
    pub mip_count: u32,
    pub base_layer: u32,
    /// 0: every layer from `base_layer`.
    pub layer_count: u32,
}

impl<'a> TextureViewDesc<'a> {
    /// A 2D view of one layer of a texture array, mip 0: what a pass draws one cascade into.
    pub const fn layer(label: &'a str, layer: u32) -> Self {
        TextureViewDesc::layer_mip(label, layer, 0)
    }

    /// A 2D view of one layer and one mip level: a render pass's attachment (WebGPU attaches one layer of one level).
    pub const fn layer_mip(label: &'a str, layer: u32, mip: u32) -> Self {
        TextureViewDesc {
            label,
            dimension: TextureViewDimension::D2,
            aspect: TextureAspect::All,
            base_mip: mip,
            mip_count: 1,
            base_layer: layer,
            layer_count: 1,
        }
    }

    /// A 2D-array view of `count` layers from `first`, every level: what a shader samples a range of an array
    /// through (`texture_depth_2d_array`, `texture_2d_array`).
    pub const fn layers(label: &'a str, first: u32, count: u32) -> Self {
        TextureViewDesc {
            label,
            dimension: TextureViewDimension::D2Array,
            aspect: TextureAspect::All,
            base_mip: 0,
            mip_count: 0,
            base_layer: first,
            layer_count: count,
        }
    }

    /// A cube view of the six layers of cube `cube` (layers `6 * cube` to `6 * cube + 5`, in WebGPU's face order
    /// +X, -X, +Y, -Y, +Z, -Z), every level.
    pub const fn cube(label: &'a str, cube: u32) -> Self {
        TextureViewDesc {
            label,
            dimension: TextureViewDimension::Cube,
            aspect: TextureAspect::All,
            base_mip: 0,
            mip_count: 0,
            base_layer: cube * 6,
            layer_count: 6,
        }
    }

    /// A cube-array view of `count` cubes from cube `first`, every level: what a shader samples many point lights'
    /// shadows or many probes through (`texture_depth_cube_array`, `texture_cube_array`).
    pub const fn cubes(label: &'a str, first: u32, count: u32) -> Self {
        TextureViewDesc {
            dimension: TextureViewDimension::CubeArray,
            ..TextureViewDesc::layers(label, first * 6, count * 6)
        }
    }

    /// A 2D view of face `face` (0 to 5) of cube `cube`, mip 0: what a pass draws one face of a point light into.
    pub const fn face(label: &'a str, cube: u32, face: u32) -> Self {
        TextureViewDesc::layer(label, cube * 6 + face)
    }

    /// A view of the whole of a 3D texture, every level: what a shader samples a volume through (`texture_3d`).
    pub const fn volume(label: &'a str) -> Self {
        TextureViewDesc {
            dimension: TextureViewDimension::D3,
            ..TextureViewDesc::layers(label, 0, 1)
        }
    }

    /// This view of level `mip` alone: what a shader writes as a storage texture ([`BindingType::StorageTexture`]),
    /// whose view shows one level.
    pub const fn level(self, mip: u32) -> Self {
        TextureViewDesc {
            base_mip: mip,
            mip_count: 1,
            ..self
        }
    }
}

/// What a texture is, as far as a copy or a view of it cares ([`TextureCopy::extent`], [`TextureRegionCopy::check`],
/// [`textures::view_check`]): what each backend knows of its textures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CopyTarget {
    pub format: TextureFormat,
    pub width: u32,
    pub height: u32,
    /// Layers of a `D2` texture, depth of a `D3` one ([`TextureCopy`] copies no slices and refuses it).
    pub layers: u32,
    pub mips: u32,
    pub samples: u32,
    /// Bits of [`texture_usage`].
    pub usage: u32,
    pub dimension: TextureDimension,
}

/// A copy of whole layers of one mip level of a texture into another, or into other layers of the same one
/// ([`Device::texture_copy`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureCopy {
    pub source: TextureId,
    pub source_mip: u32,
    pub source_layer: u32,
    pub destination: TextureId,
    pub destination_mip: u32,
    pub destination_layer: u32,
    /// How many layers, from each first layer; at least 1.
    pub layers: u32,
}

impl TextureCopy {
    /// Layer `from` of `source` into layer `to` of `destination`, mip 0: a cache's save (or restore) of one layer.
    pub const fn layer(source: TextureId, from: u32, destination: TextureId, to: u32) -> Self {
        TextureCopy {
            source,
            source_mip: 0,
            source_layer: from,
            destination,
            destination_mip: 0,
            destination_layer: to,
            layers: 1,
        }
    }

    /// The width and height copied (the source level's whole size), or why WebGPU refuses the copy: a `D2` texture
    /// of each end, the same format and sample count, `COPY_SRC` on the source and `COPY_DST` on the destination,
    /// the levels and layers inside each texture, the two levels of one size, and, when `same_texture`, layer ranges
    /// that do not overlap on the same level ([`DeviceError::BadDescriptor`] for all of them).
    ///
    /// The copy is always of whole levels, which is what WebGPU asks of a depth or stencil format (it copies those
    /// only as whole subresources, origin 0 and the level's full size); so every depth format the interface names is
    /// copied, `Depth24Plus` and `Depth24PlusStencil8` included (texture to texture; it is copies to and from buffers
    /// that WebGPU limits for them). A part of a depth layer can't be copied: a draw that samples a copy restores a
    /// rectangle (`cascadeCopy.ts`).
    pub fn extent(
        &self,
        source: &CopyTarget,
        destination: &CopyTarget,
        same_texture: bool,
    ) -> DeviceResult<[u32; 2]> {
        let level = |target: &CopyTarget, mip: u32| {
            [(target.width >> mip).max(1), (target.height >> mip).max(1)]
        };
        let inside = |target: &CopyTarget, mip: u32, layer: u32| {
            mip < target.mips.max(1)
                && layer
                    .checked_add(self.layers)
                    .is_some_and(|end| end <= target.layers.max(1))
        };
        let overlaps = same_texture
            && self.source_mip == self.destination_mip
            && self.source_layer < self.destination_layer.saturating_add(self.layers)
            && self.destination_layer < self.source_layer.saturating_add(self.layers);
        let fits = self.layers > 0
            && source.dimension == TextureDimension::D2
            && destination.dimension == TextureDimension::D2
            && source.format == destination.format
            && source.samples.max(1) == destination.samples.max(1)
            && source.usage & texture_usage::COPY_SRC != 0
            && destination.usage & texture_usage::COPY_DST != 0
            && inside(source, self.source_mip, self.source_layer)
            && inside(destination, self.destination_mip, self.destination_layer)
            && level(source, self.source_mip) == level(destination, self.destination_mip)
            && !overlaps;
        if fits {
            Ok(level(source, self.source_mip))
        } else {
            Err(DeviceError::BadDescriptor)
        }
    }
}

/// The sample counts WebGPU's core gives a texture and a render pass: 1, or 4 (a multisampled target). Any other is
/// refused, by the device and by the core's frame graph before it.
pub const fn sample_count_valid(samples: u32) -> bool {
    matches!(samples, 1 | 4)
}

/// What a resolve checks of a multisampled colour attachment or of its resolve target ([`resolve_check`]): the view's
/// texture's format and sample count, and the size of the level the view shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResolveShape {
    pub format: TextureFormat,
    pub samples: u32,
    pub size: [u32; 2],
}

/// Whether WebGPU resolves `attachment` into `target` at a render pass's end ([`Device::render_pass_resolved`]): a
/// multisampled attachment of a format that resolves ([`TextureFormat::resolves`]) into a single-sampled target of
/// the same format and size. [`DeviceError::BadDescriptor`] otherwise. Every backend checks a resolve with it before
/// the pass begins, so a refused pass records nothing.
pub fn resolve_check(attachment: &ResolveShape, target: &ResolveShape) -> DeviceResult<()> {
    let fits = attachment.samples > 1
        && sample_count_valid(attachment.samples)
        && target.samples.max(1) == 1
        && attachment.format.resolves()
        && attachment.format == target.format
        && attachment.size == target.size;
    if fits {
        Ok(())
    } else {
        Err(DeviceError::BadDescriptor)
    }
}

/// Where the bytes of a [`Device::texture_write`] go and how they are laid out.
#[derive(Clone, Copy, Debug)]
pub struct TextureWrite {
    pub mip: u32,
    /// x, y, and z or the layer.
    pub origin: [u32; 3],
    /// Width, height, and depth or layers.
    pub size: [u32; 3],
    pub bytes_per_row: u32,
    pub rows_per_image: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddressMode {
    ClampToEdge,
    Repeat,
    MirrorRepeat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FilterMode {
    Nearest,
    Linear,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompareFunction {
    Never,
    Less,
    Equal,
    LessEqual,
    Greater,
    NotEqual,
    GreaterEqual,
    Always,
}

/// A sampler to make.
#[derive(Clone, Copy, Debug)]
pub struct SamplerDesc<'a> {
    pub label: &'a str,
    pub address: [AddressMode; 3],
    pub mag: FilterMode,
    pub min: FilterMode,
    pub mip: FilterMode,
    /// A comparison sampler (shadow lookups) when set.
    pub compare: Option<CompareFunction>,
    pub lod_min: f32,
    pub lod_max: f32,
    /// 1: none.
    pub anisotropy: u16,
}

/// A shader module to make from WGSL text. The backend compiles it (the browser does, on the web).
#[derive(Clone, Copy, Debug)]
pub struct ShaderDesc<'a> {
    pub label: &'a str,
    pub wgsl: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SamplerBinding {
    Filtering,
    NonFiltering,
    Comparison,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextureSampleType {
    Float { filterable: bool },
    Depth,
    Uint,
    Sint,
}

/// What one binding of a layout holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BindingType {
    UniformBuffer {
        dynamic_offset: bool,
        min_size: u64,
    },
    StorageBuffer {
        read_only: bool,
        dynamic_offset: bool,
        min_size: u64,
    },
    Sampler(SamplerBinding),
    Texture {
        sample: TextureSampleType,
        dimension: TextureViewDimension,
        multisampled: bool,
    },
    /// A texture a shader writes and never reads (`texture_storage_2d<format, write>` and its 2D array and 3D
    /// forms): one level of it, by texel, from the fragment and compute stages. Write-only because that is the access
    /// every storage format has ([`TextureFormat::stores`]); what a kernel wrote, a later pass samples.
    StorageTexture {
        format: TextureFormat,
        /// `D2`, `D2Array` or `D3`: a cube is written as the array of its faces.
        dimension: TextureViewDimension,
    },
}

#[derive(Clone, Copy, Debug)]
pub struct BindGroupLayoutEntry {
    pub binding: u32,
    /// Bits of [`shader_stage`].
    pub visibility: u32,
    pub ty: BindingType,
}

/// A bind group layout to make.
#[derive(Clone, Copy, Debug)]
pub struct BindGroupLayoutDesc<'a> {
    pub label: &'a str,
    pub entries: &'a [BindGroupLayoutEntry],
}

/// What one binding of a group is bound to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BindingResource {
    /// `size` 0: to the buffer's end.
    Buffer {
        buffer: BufferId,
        offset: u64,
        size: u64,
    },
    TextureView(TextureViewId),
    Sampler(SamplerId),
}

#[derive(Clone, Copy, Debug)]
pub struct BindGroupEntry {
    pub binding: u32,
    pub resource: BindingResource,
}

/// A bind group to make.
#[derive(Clone, Copy, Debug)]
pub struct BindGroupDesc<'a> {
    pub label: &'a str,
    pub layout: BindGroupLayoutId,
    pub entries: &'a [BindGroupEntry],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VertexFormat {
    Float32,
    Float32x2,
    Float32x3,
    Float32x4,
    Uint32,
    Uint16x2,
    Uint16x4,
    Unorm8x4,
    Snorm16x4,
}

#[derive(Clone, Copy, Debug)]
pub struct VertexAttribute {
    pub location: u32,
    pub offset: u32,
    pub format: VertexFormat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VertexStep {
    Vertex,
    Instance,
}

/// One vertex buffer slot of a pipeline.
#[derive(Clone, Copy, Debug)]
pub struct VertexBufferLayout<'a> {
    pub stride: u32,
    pub step: VertexStep,
    pub attributes: &'a [VertexAttribute],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Topology {
    TriangleList,
    TriangleStrip,
    LineList,
    PointList,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CullMode {
    None,
    Front,
    Back,
}

/// Which winding is the front. The engine is left-handed (ADR 0164); the pass that makes the pipeline says which
/// winding its projection gives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrontFace {
    Ccw,
    Cw,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexFormat {
    Uint16,
    Uint32,
}

/// A pipeline's depth state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DepthState {
    pub format: TextureFormat,
    pub write: bool,
    pub compare: CompareFunction,
    /// The constant depth bias, in the format's smallest steps.
    pub bias: i32,
    pub bias_slope_scale: f32,
    pub bias_clamp: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlendFactor {
    Zero,
    One,
    /// What the target holds, channel by channel (`dst`): with [`BlendFactor::Zero`] for the other, a multiply.
    Dst,
    SrcAlpha,
    OneMinusSrcAlpha,
    DstAlpha,
    OneMinusDstAlpha,
}

/// `source * src + destination * dst`, for colour and for alpha.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Blend {
    pub color_src: BlendFactor,
    pub color_dst: BlendFactor,
    pub alpha_src: BlendFactor,
    pub alpha_dst: BlendFactor,
}

/// One colour target of a pipeline.
#[derive(Clone, Copy, Debug)]
pub struct ColorTarget {
    pub format: TextureFormat,
    /// `None`: the fragment replaces the target.
    pub blend: Option<Blend>,
    /// Bit 0 red, 1 green, 2 blue, 3 alpha.
    pub write_mask: u32,
}

/// A render pipeline to make.
#[derive(Clone, Copy, Debug)]
pub struct RenderPipelineDesc<'a> {
    pub label: &'a str,
    pub shader: ShaderId,
    pub vertex_entry: &'a str,
    /// `None`: a depth-only pipeline.
    pub fragment_entry: Option<&'a str>,
    /// The layout of each bind group, by index.
    pub layouts: &'a [BindGroupLayoutId],
    pub vertex_buffers: &'a [VertexBufferLayout<'a>],
    pub topology: Topology,
    pub cull: CullMode,
    pub front_face: FrontFace,
    pub depth: Option<DepthState>,
    pub color_targets: &'a [ColorTarget],
    pub samples: u32,
}

/// A compute pipeline to make.
#[derive(Clone, Copy, Debug)]
pub struct ComputePipelineDesc<'a> {
    pub label: &'a str,
    pub shader: ShaderId,
    /// The module's `@compute` entry point.
    pub entry: &'a str,
    /// The layout of each bind group, by index.
    pub layouts: &'a [BindGroupLayoutId],
}

/// Where a requested pipeline is (architecture.md section 2.3). A draw whose pipeline is not `Ready` is skipped and
/// counted by the core, never waited for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PipelineState {
    Pending,
    Ready,
    /// Creation failed; the error ring names the key and the source line.
    Failed,
}

/// What a colour attachment holds when its pass begins.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ColorLoad {
    Load,
    Clear([f64; 4]),
}

#[derive(Clone, Copy, Debug)]
pub struct ColorAttachment {
    pub view: TextureViewId,
    pub load: ColorLoad,
    pub store: bool,
}

/// What a depth attachment holds when its pass begins.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DepthLoad {
    Load,
    Clear(f32),
}

#[derive(Clone, Copy, Debug)]
pub struct DepthAttachment {
    pub view: TextureViewId,
    pub load: DepthLoad,
    pub store: bool,
}

/// A render pass: its targets, and whether it is timed.
#[derive(Clone, Copy, Debug)]
pub struct RenderPassDesc<'a> {
    /// `<pass>/<feature>/<asset-or-view>`.
    pub label: &'a str,
    pub color: &'a [ColorAttachment],
    pub depth: Option<DepthAttachment>,
    /// Time this pass on the GPU and report it under this tag ([`Device::timestamps_take`]). Ignored without
    /// [`Caps::timestamps`].
    pub timestamp: Option<u32>,
}

/// One step of a render pass. A pass is a slice of these, in order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PassCommand {
    SetPipeline(PipelineId),
    /// `offset_count` dynamic offsets starting at `offset_first` of the pass's offsets slice.
    SetBindGroup {
        index: u32,
        group: BindGroupId,
        offset_first: u32,
        offset_count: u32,
    },
    /// `size` 0: to the buffer's end.
    SetVertexBuffer {
        slot: u32,
        buffer: BufferId,
        offset: u64,
        size: u64,
    },
    /// `size` 0: to the buffer's end.
    SetIndexBuffer {
        buffer: BufferId,
        format: IndexFormat,
        offset: u64,
        size: u64,
    },
    SetViewport {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        min_depth: f32,
        max_depth: f32,
    },
    SetScissor {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
    Draw {
        first_vertex: u32,
        vertex_count: u32,
        first_instance: u32,
        instance_count: u32,
    },
    DrawIndexed {
        first_index: u32,
        index_count: u32,
        base_vertex: i32,
        first_instance: u32,
        instance_count: u32,
    },
    /// A draw whose arguments the GPU reads from `buffer` at byte `offset`: [`DRAW_INDIRECT_BYTES`] bytes
    /// ([`indirect_check`]). The first instance they name is 0 (the crate's documentation says why).
    DrawIndirect { buffer: BufferId, offset: u64 },
    /// An indexed draw whose arguments the GPU reads from `buffer` at byte `offset`:
    /// [`DRAW_INDEXED_INDIRECT_BYTES`] bytes ([`indirect_check`]). The first instance they name is 0.
    DrawIndexedIndirect { buffer: BufferId, offset: u64 },
}

/// A compute pass: its label, and whether it is timed.
#[derive(Clone, Copy, Debug)]
pub struct ComputePassDesc<'a> {
    /// `<pass>/<feature>/<asset-or-view>`.
    pub label: &'a str,
    /// Time this pass on the GPU and report it under this tag ([`Device::timestamps_take`]), as
    /// [`RenderPassDesc::timestamp`] does. Ignored without [`Caps::timestamps`].
    pub timestamp: Option<u32>,
}

/// One step of a compute pass. A pass is a slice of these, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ComputeCommand {
    SetPipeline(ComputePipelineId),
    /// `offset_count` dynamic offsets starting at `offset_first` of the pass's offsets slice.
    SetBindGroup {
        index: u32,
        group: BindGroupId,
        offset_first: u32,
        offset_count: u32,
    },
    /// Runs the pipeline's entry point over `x * y * z` workgroups. A count of 0 runs nothing; one past the
    /// device's limit refuses the pass ([`DISPATCH_GROUPS_MOST`]).
    Dispatch { x: u32, y: u32, z: u32 },
    /// A dispatch whose workgroup counts the GPU reads from `buffer` at byte `offset`:
    /// [`DISPATCH_INDIRECT_BYTES`] bytes ([`indirect_check`]).
    DispatchIndirect { buffer: BufferId, offset: u64 },
}

/// When a presented frame replaces the one on screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PresentMode {
    /// At the display's refresh, in the order presented: no tearing. The only mode a browser has (it presents a
    /// canvas with the page).
    Fifo,
    /// At the display's refresh, the newest presented frame replacing one that still waits: no tearing, and a frame
    /// may never be shown.
    Mailbox,
    /// At once, in the middle of a refresh if need be: may tear.
    Immediate,
}

/// How a surface is to present ([`Device::surface_configure`]). A surface is opaque: what the frame's alpha holds is
/// not shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SurfaceDesc {
    /// The size of the frame's texture, in pixels. On the web the backend gives the canvas this size.
    pub width: u32,
    pub height: u32,
    /// The format of the frame's texture: [`Device::surface_format`]'s answer costs the platform no conversion.
    pub format: TextureFormat,
    pub present_mode: PresentMode,
}

/// A timed pass's GPU time, from a frame that has finished.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Timestamp {
    /// The pass's [`RenderPassDesc::timestamp`].
    pub tag: u32,
    pub nanos: u64,
}

/// A GPU device, as the render core uses it.
///
/// Every method takes `&mut self`: one thread owns the device (architecture.md section 4). Destroying a null id does
/// nothing; destroying a resource a submitted pass still uses is safe (the backend keeps it until the GPU is done).
pub trait Device {
    /// What the attached device can do.
    fn caps(&self) -> Caps;

    /// Which attach this device is: a number no other device of the process has had, never 0. Every id this device
    /// hands out is of this epoch; an id kept from a device with another epoch is dead and must not be given to
    /// this one, where the same number may name something else.
    fn epoch(&self) -> u32;

    /// The rule the call just refused broke, in words, for a log: asked right after a call that answered an error.
    /// `None` where the device has nothing to say beyond the [`DeviceError`]: never the rule of a call before.
    fn refusal(&self) -> Option<&'static str> {
        None
    }

    /// Moves asynchronous work along: pipelines that have finished become [`PipelineState::Ready`] or `Failed`,
    /// timings and readbacks that have arrived become readable. Called once a frame, before any pass. Never blocks.
    fn poll(&mut self);

    // Memory scopes.

    /// Opens a scope around the allocations that follow, until [`Device::scope_close`]: the device says of them
    /// together whether it had the memory ([`Device::scope_take`]), and nothing else says it (no uncaptured error).
    /// One scope is open at a time ([`DeviceError::BadDescriptor`] for a second). [`DeviceError::OutOfMemory`]: too
    /// many wait for their answer ([`scopes::SCOPES`]); the caller allocates without one, and is told nothing.
    fn scope_open(&mut self) -> DeviceResult<ScopeId> {
        Ok(ScopeId::NULL)
    }
    /// Closes the open scope. Never waits: the answer comes at a later [`Device::poll`].
    fn scope_close(&mut self) {}
    /// What the device has said of `scope`. [`ScopeAnswer::Made`] and [`ScopeAnswer::NoMemory`] are answered once and
    /// end it. The null id is made.
    fn scope_take(&mut self, scope: ScopeId) -> ScopeAnswer {
        if scope.is_null() {
            ScopeAnswer::Made
        } else {
            ScopeAnswer::NoMemory
        }
    }
    /// Gives `scope` up: what was made in it is gone. One that is over, or the null id, does nothing.
    fn scope_forget(&mut self, _scope: ScopeId) {}

    // Buffers.

    fn buffer_create(&mut self, desc: &BufferDesc<'_>) -> DeviceResult<BufferId>;
    /// Queues `data` to be in `buffer` at `offset` before the next submitted pass reads it.
    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()>;
    /// Destroys `buffer`. A readback of it that was not taken is dropped ([`readback`]).
    fn buffer_destroy(&mut self, buffer: BufferId);

    // Textures.

    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId>;
    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &TextureWrite,
        data: &[u8],
    ) -> DeviceResult<()>;
    /// A view of `texture`; [`TextureViewDesc::layer`] is the view of one array layer. A render pass attaches a view
    /// of one layer of one level (a `D2` view); a bind group takes any view its layout's dimension matches (a
    /// `D2Array` range of layers, a `Cube` of six). Refused with [`DeviceError::BadDescriptor`] for levels or layers
    /// past the texture's, and a cube view whose layers are not six (a cube array's not a multiple of six).
    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId>;
    /// Makes `slot` hold a texture that something else created on the same GPU device (architecture.md section 3.2:
    /// the atlas Babylon samples and the core draws into). `source` is the backend's own handle type: the web
    /// backends take a `GPUTexture` as a `JsValue`, a native backend its platform's texture.
    ///
    /// `desc` says what the texture is where the handle can't (ruling R37): `None` on the web, where the backend
    /// reads the size, format and usage from the `GPUTexture` itself; `Some` at a native boundary, where it is
    /// trusted. A backend that needs the one it was not given refuses with [`DeviceError::BadDescriptor`], as it
    /// does for a format the core has no name for.
    ///
    /// Importing into a slot that holds a texture replaces it: the old id and the views made of it are dead. The
    /// backend never destroys an imported texture; it belongs to whoever made it. The host imports only when the
    /// texture's identity changed.
    fn texture_import(
        &mut self,
        slot: u32,
        source: &dyn Any,
        desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId>;
    /// The texture `slot` holds, or `None`.
    fn texture_imported(&self, slot: u32) -> Option<TextureId>;
    fn texture_view_destroy(&mut self, view: TextureViewId);
    /// Destroys a texture the device made. For an imported one, only the slot's hold on it ends.
    fn texture_destroy(&mut self, texture: TextureId);

    // Samplers.

    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId>;
    fn sampler_destroy(&mut self, sampler: SamplerId);

    // Shader modules and bind groups.

    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId>;
    fn shader_destroy(&mut self, shader: ShaderId);
    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId>;
    fn bind_group_layout_destroy(&mut self, layout: BindGroupLayoutId);
    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId>;
    fn bind_group_destroy(&mut self, group: BindGroupId);

    // Render pipelines: asked for, then polled.

    /// Starts making a pipeline and returns at once. Its state is `Pending` until a later [`Device::poll`] finds it
    /// done.
    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId>;
    /// `Failed` for an id that is not a pipeline.
    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState;
    /// What the platform said when `pipeline` failed (a shader that does not compile, a layout that does not
    /// match), for a log. `None` for a pipeline that has not failed, or where nothing was said.
    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str>;
    fn render_pipeline_destroy(&mut self, pipeline: PipelineId);

    // Compute pipelines: asked for, then polled, as render pipelines are.

    /// Starts making a compute pipeline and returns at once. Its state is `Pending` until a later [`Device::poll`]
    /// finds it done.
    fn compute_pipeline_request(
        &mut self,
        _desc: &ComputePipelineDesc<'_>,
    ) -> DeviceResult<ComputePipelineId> {
        Err(DeviceError::NotImplemented)
    }
    /// `Failed` for an id that is not a compute pipeline.
    fn compute_pipeline_state(&self, _pipeline: ComputePipelineId) -> PipelineState {
        PipelineState::Failed
    }
    /// What the platform said when `pipeline` failed, as [`Device::pipeline_error`] says of a render pipeline.
    fn compute_pipeline_error(&self, _pipeline: ComputePipelineId) -> Option<&str> {
        None
    }
    fn compute_pipeline_destroy(&mut self, _pipeline: ComputePipelineId) {}

    // Encoders, passes, submit.

    /// A new command encoder. Passes are recorded into it in call order.
    fn encoder_begin(&mut self, label: &str) -> DeviceResult<EncoderId>;
    /// Records one whole render pass into `encoder`: begin with `desc`, run `commands` in order, end.
    /// `dynamic_offsets` is what [`PassCommand::SetBindGroup`] indexes. A command that names a pipeline which is not
    /// `Ready`, or a dead id, refuses the pass and records nothing. Dead means more than destroyed: a view of a
    /// texture that was destroyed, or that its import slot no longer holds ([`Device::texture_import`]), is dead,
    /// and so is a bind group made with such a view. Whoever imports a texture again makes its views and bind
    /// groups again.
    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()>;
    /// [`Device::render_pass`] with resolve targets (D1b): `resolve[n]` is the single-sampled view colour attachment
    /// `n` is resolved into at the pass's end, [`TextureViewId::NULL`] for none (an attachment past the slice's end
    /// has none). Each resolve is checked as WebGPU checks it ([`resolve_check`]: a multisampled attachment of a
    /// format that resolves, into a live view of one level and layer of a single-sampled texture of its format and
    /// size), before anything is recorded; a slice longer than the attachments is refused
    /// ([`DeviceError::BadDescriptor`]), a dead resolve view too ([`DeviceError::BadHandle`]).
    ///
    /// The provided body records a pass with no resolve through [`Device::render_pass`] and refuses one with a
    /// resolve ([`DeviceError::NotImplemented`]): a backend that resolves (`render-wgpu`, `render-null`) implements
    /// it, so a recording wrapper that forwards `render_pass` alone keeps working.
    fn render_pass_resolved(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        resolve: &[TextureViewId],
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        if resolve.len() > desc.color.len() {
            return Err(DeviceError::BadDescriptor);
        }
        if resolve.iter().any(|view| !view.is_null()) {
            return Err(DeviceError::NotImplemented);
        }
        self.render_pass(encoder, desc, commands, dynamic_offsets)
    }
    /// Records into `encoder`, in call order with its passes, a copy of whole layers of one mip level of a texture
    /// into another texture or into other layers of the same one (R80: a cascade cache saves and restores a layer
    /// this way). Refused, recording nothing, for an encoder that is not open, a dead texture
    /// ([`DeviceError::BadHandle`]), and anything [`TextureCopy::extent`] refuses ([`DeviceError::BadDescriptor`]).
    ///
    /// **Depth formats** are copied too: WebGPU copies a depth or stencil format only as a whole subresource (origin
    /// 0, the level's full size, every aspect), which is all this call ever copies. A part of a layer is not a copy
    /// (draw it from a sampled copy instead).
    fn texture_copy(&mut self, encoder: EncoderId, copy: &TextureCopy) -> DeviceResult<()>;
    /// Records into `encoder`, in call order with its passes, a copy of a region of one colour texture into another
    /// (CM4: a corner and a size in one level, over layers of an array or slices of a volume). Refused, recording
    /// nothing, for an encoder that is not open, a dead texture ([`DeviceError::BadHandle`]), and anything
    /// [`TextureRegionCopy::check`] refuses ([`DeviceError::BadDescriptor`], its rule in [`Device::refusal`]).
    fn texture_copy_region(
        &mut self,
        _encoder: EncoderId,
        _copy: &TextureRegionCopy,
    ) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }
    /// Records one whole compute pass into `encoder`: begin with `desc`, run `commands` in order, end.
    /// `dynamic_offsets` is what [`ComputeCommand::SetBindGroup`] indexes. As [`Device::render_pass`], a command that
    /// names a pipeline which is not `Ready`, or a dead id, refuses the pass and records nothing
    /// ([`DeviceError::BadHandle`]); so does a dispatch with no pipeline set, and a dispatch past the device's
    /// workgroups a dimension or an indirect one [`indirect_check`] refuses ([`DeviceError::BadDescriptor`]).
    fn compute_pass(
        &mut self,
        _encoder: EncoderId,
        _desc: &ComputePassDesc<'_>,
        _commands: &[ComputeCommand],
        _dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }
    /// Records into `encoder`, in call order with its passes, a copy of bytes of one buffer into another. Refused,
    /// recording nothing, for an encoder that is not open, a dead buffer ([`DeviceError::BadHandle`]), and anything
    /// [`BufferCopy::check`] refuses ([`DeviceError::BadDescriptor`]).
    fn buffer_copy(&mut self, _encoder: EncoderId, _copy: &BufferCopy) -> DeviceResult<()> {
        Err(DeviceError::NotImplemented)
    }

    // Readbacks: asked for while a frame is recorded, answered at a later poll.

    /// Asks for the bytes `desc` names as they are where `encoder`'s commands stand now: after every pass and copy
    /// recorded into it so far, before those recorded later. Returns at once; the answer arrives at a
    /// [`Device::poll`] after `encoder` was submitted, a frame or a few later, and **nothing waits for it**
    /// ([`readback`] has the whole life, and its bounds).
    ///
    /// Refused, recording nothing: an encoder that is not open or a dead buffer ([`DeviceError::BadHandle`]); a
    /// range [`ReadbackDesc::check`] refuses ([`DeviceError::BadDescriptor`]); every slot in use
    /// ([`DeviceError::OutOfMemory`]: [`readback::READBACK_SLOTS`] readbacks are alive, and the caller asks again
    /// another frame).
    fn readback_request(
        &mut self,
        _encoder: EncoderId,
        _desc: &ReadbackDesc,
    ) -> DeviceResult<ReadbackId> {
        Err(DeviceError::NotImplemented)
    }
    /// Where `readback` is.
    fn readback_state(&self, _readback: ReadbackId) -> ReadbackState {
        ReadbackState::Gone
    }
    /// The answered readback that was asked for first and has not been taken, for whoever hands answers on without
    /// having kept their ids. `None` when no answer waits.
    fn readback_next(&self) -> Option<Readback> {
        self.readback_next_in(0, u32::MAX)
    }
    /// As [`Device::readback_next`], among the readbacks whose [`ReadbackDesc::channel`] is in `first..=last`: the
    /// core's passes and the host each number their channels in a range of their own and take only their own
    /// answers, so neither waits behind an answer the other has not taken.
    fn readback_next_in(&self, _first: u32, _last: u32) -> Option<Readback> {
        None
    }
    /// Copies an answered readback's bytes into `out` and ends it; returns how many bytes (its
    /// [`ReadbackDesc::size`]). Refused, and the readback kept: one that is not answered or not a readback
    /// ([`DeviceError::BadHandle`]); an `out` shorter than its bytes ([`DeviceError::BadDescriptor`]).
    fn readback_take(&mut self, _readback: ReadbackId, _out: &mut [u8]) -> DeviceResult<usize> {
        Err(DeviceError::BadHandle)
    }
    /// Gives a readback up, answered or not. Giving up one that is gone does nothing.
    fn readback_cancel(&mut self, _readback: ReadbackId) {}
    /// Readbacks the device dropped since it was made: not taken within [`readback::READBACK_KEEP_FRAMES`] frames,
    /// their source destroyed, or refused by the platform.
    fn readbacks_dropped(&self) -> u32 {
        0
    }
    /// Finishes `encoder` and submits it to the queue. The id is dead afterwards. Queue order is submit order.
    /// The readbacks asked for on it are on their way from here ([`Device::readback_request`]).
    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()>;
    /// Ends the frame on the device, after its last submit: every surface whose texture was acquired this frame
    /// ([`Device::surface_acquire`]) is presented, and the view that call returned is dead. With nothing acquired
    /// it presents nothing.
    fn frame_end(&mut self) -> DeviceResult<()>;

    // Surfaces: what a frame is presented on (architecture.md section 2.5: one device, several surfaces).

    /// A surface on `target`, the backend's own handle type as [`Device::texture_import`]'s `source` is: the web
    /// backend takes a `JsValue` holding an `OffscreenCanvas` (a worker's, or a page's) or an `HTMLCanvasElement`;
    /// a native backend its platform's window. Anything else is refused with [`DeviceError::BadDescriptor`].
    ///
    /// The surface presents nothing until it is configured. A target carries one surface at a time: making a second
    /// on it, on this device or (after a loss) on its replacement, takes the target over from the first.
    fn surface_create(&mut self, target: &dyn Any) -> DeviceResult<SurfaceId>;
    /// The format `surface` presents without a conversion: the one to configure it with.
    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat>;
    /// Sets the size, the format and the present mode of `surface`'s frames; called once before the first frame and
    /// again whenever the size changes (a resize is a configure). A size of zero and a format a surface can't have
    /// are refused with [`DeviceError::BadDescriptor`], a present mode the platform lacks with
    /// [`DeviceError::Unsupported`]; a refused configure leaves the surface as it was.
    ///
    /// A texture acquired and not yet presented is given up: its view is dead and that frame is not shown.
    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()>;
    /// The view of this frame's texture of `surface`, to draw into as a pass's colour target: one mip, one layer,
    /// the configured size and format. Asking again in the same frame answers the same view. The view is alive
    /// until [`Device::frame_end`], which presents the texture; a pass recorded with it must be submitted before
    /// then.
    ///
    /// Refusals: [`DeviceError::BadHandle`] for a surface that is not configured, [`DeviceError::NoFrame`] when
    /// there is no texture this frame (skip the frame), [`DeviceError::SurfaceOutdated`] (configure again) and
    /// [`DeviceError::SurfaceLost`] (make the surface again).
    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId>;
    /// Ends `surface`: a texture acquired and not presented is given up, and the target is free for another
    /// surface. What the target shows afterwards is the platform's (a canvas keeps its last picture).
    fn surface_destroy(&mut self, surface: SurfaceId);

    // Timestamps.

    /// Moves the timings that have arrived since the last call into `out`, oldest first, and returns how many. What
    /// does not fit stays for the next call.
    ///
    /// A timed pass ([`RenderPassDesc::timestamp`]) is timed when its encoder is submitted before the frame ends
    /// ([`Device::frame_end`]); its timing arrives a few frames later, at a [`Device::poll`], and never holds a frame
    /// back (the ring of query sets is [`timing::TimingRing`]). Without [`Caps::timestamps`] nothing is timed and this
    /// returns 0.
    fn timestamps_take(&mut self, out: &mut [Timestamp]) -> usize;
}
