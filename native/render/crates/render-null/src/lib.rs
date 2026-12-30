//! The headless device (ADR 0827; `api-and-models.md` sections 7.1 and 10.3): a [`render_device::Device`] with no GPU
//! behind it, which records every pass and draw it is given into a [`DrawLog`]. The core's native tests draw through
//! it and read the log, where the engine's tests read Babylon's NullEngine today.
//!
//! What it models, because the core's logic depends on it:
//! - ids: each `*_create` returns a fresh, non-null id (one counter for every kind, so an id of the wrong kind never
//!   matches by accident);
//! - pipelines: a requested pipeline is `Pending` until the next [`Device::poll`], then `Ready`, so a test sees the
//!   frame in which draws are skipped. One made of a shader module with no text is `Failed` instead, as a shader
//!   the platform cannot compile fails the pipelines made of it, and [`Device::pipeline_error`] says so;
//! - passes: a pass that sets a pipeline which is not `Ready`, or records into an encoder that is not open, or
//!   names a dead id, is refused and logs nothing. Dead as the interface says: a buffer, a bind group or a view
//!   this device did not make or has destroyed, a view of a texture that is gone, a bind group made with one; and a
//!   pipeline or a bind group naming a bind-group layout this device did not make or has destroyed is refused
//!   ([`DeviceError::BadHandle`], as WebGPU refuses one of another device);
//! - imports: the texture a slot holds. A second import into a slot replaces it, and the first texture is gone;
//! - what a pass was begun with: the depth target's view and whether it was loaded or cleared (and to what), and
//!   for a view the texture and the layer it shows ([`NullDevice::view`]);
//! - every object made, with its label ([`DrawLog::made`]), and every draw with its pass's and pipeline's labels
//!   ([`NullDevice::draws`]): the log is this device's purpose, as a GPU's picture is a GPU's, so it is the device's
//!   own interface and not a test hook (task C12);
//! - what was made: a pipeline's raster state and entry points ([`NullDevice::pipeline`]), a bind group's entries
//!   ([`NullDevice::bind_group`]), and each buffer write's place and length ([`DrawLog::writes`]);
//! - attaches: every device has its own [`Device::epoch`], while its ids start from 1 again, as a real backend's
//!   pools do: an id kept from another device may name something else here;
//! - surfaces: a surface has a frame's view only once it is configured, the same view until the frame ends, and
//!   [`Device::frame_end`] presents what was acquired and kills its view, as does a configure in the middle of a
//!   frame. A pass that names a surface's view of a frame that is over is refused.
//!
//! - textures: what each live texture was made as, its format, size, layers, mips and samples
//!   ([`NullDevice::texture`]), so a frame's targets can be checked against what its passes declared (task F28);
//! - colour passes as depth passes: each colour target's view, load and store ([`PassRecord::color`],
//!   [`PassRecord::color_load`], [`PassRecord::color_store`]) and the draws (task F28). A pass whose pipeline's
//!   targets do not match its attachments (the count, a format, a depth target, the samples) is refused with
//!   [`DeviceError::BadDescriptor`], as WebGPU refuses it; a format this device cannot know (a texture imported without
//!   a descriptor) matches anything;
//! - timings, on a clock of its own (task F28): a timed pass whose encoder is submitted before the frame ends takes
//!   [`PASS_NANOS`] plus [`DRAW_NANOS`] a draw, and its [`Timestamp`] is readable at the [`TIMESTAMP_LATENCY`]th
//!   [`Device::poll`] after the frame ended, as a GPU's arrive frames late; through the ring every backend shares
//!   ([`render_device::timing::TimingRing`]), so a frame with every slot on its way back is not timed here either. A
//!   device made [`NullDevice::with_caps`] without [`Caps::timestamps`] times nothing.
//!
//! - texture writes and levels (C15's texture half): each write's texture, level and size
//!   ([`DrawLog::texture_writes`]), refused for a level the texture has not, a region past the level or too few bytes;
//!   a view's levels ([`ViewRecord::base_mip`], [`ViewRecord::mip_count`]), refused past the texture's.
//!
//! - layered textures (CM2, seam S0b): a view's dimension and layers ([`ViewRecord`]), refused past the texture's
//!   layers or for a cube of other than six; what each attachment of a pass showed ([`PassRecord::color_views`],
//!   [`PassRecord::depth_view`]: the layer or face a shadow pass drew); every texture-to-texture copy, checked as
//!   WebGPU checks it, with where it falls among the passes ([`DrawLog::copies`]: a cache's save and restore).
//!
//! - lighting's resources (CM4, task S1): storage textures, volumes, cube arrays and the compressed formats, each held
//!   to the rules every backend shares (`render_device::{format, textures, layouts, groups}`) under this device's names
//!   for them, and to those of a pass: no layer and level both written and sampled in one render pass or dispatch, nor
//!   written through two bindings; every copy of a region, checked as WebGPU checks it, with where it falls among the
//!   passes ([`DrawLog::region_copies`]).
//!
//! - resolve targets (CM2, task D1b): a pass's resolves ([`Device::render_pass_resolved`]) are checked as WebGPU
//!   checks them ([`render_device::resolve_check`]: format, samples, size, one level and layer) where this device
//!   knows both textures, and logged ([`PassRecord::color_resolve`]).
//!
//! - compute, indirect draws, buffer copies and readbacks (CM3, seam S0b):
//!   - compute pipelines are `Pending` until the next [`Device::poll`] and `Failed` for a module with no text, as
//!     render pipelines are ([`NullDevice::compute_pipeline`]);
//!   - a compute pass is checked as a render pass is (its encoder open, its pipeline `Ready`, its bind groups and
//!     indirect buffers alive, an indirect call's arguments inside a buffer with the `INDIRECT` usage, a dispatch
//!     within WebGPU's default workgroups a dimension) and logged
//!     with its dispatches and where it falls among the render passes ([`DrawLog::computes`]). **No shader runs:**
//!     a compute pass writes nothing into any buffer here;
//!   - an indirect draw is a [`DrawRecord`] with its arguments' buffer and offset ([`DrawRecord::indirect`]) and no
//!     counts, which only a GPU knows;
//!   - every buffer-to-buffer copy, checked as WebGPU checks it, with where it falls among the passes
//!     ([`DrawLog::buffer_copies`]);
//!   - **the bytes of a buffer made with `COPY_SRC`**, which is every buffer a copy or a readback can read
//!     ([`NullDevice::buffer_bytes`]): zeros when it is made, then what [`Device::buffer_write`] put there (at the
//!     call, as a queue write lands before the commands submitted after it) and what the copies of submitted
//!     encoders moved (at the submit, in the order they were recorded). A buffer without `COPY_SRC` keeps no bytes,
//!     as before;
//!   - readbacks, through the ring every backend shares ([`render_device::readback::ReadbackRing`]): the bytes are
//!     read when the request's encoder is submitted, and the answer is readable at the [`READBACK_LATENCY`]th
//!     [`Device::poll`] after that submit, as a GPU's map arrives frames late. A test steps the device by polling,
//!     and gives it another latency, or none at all, with [`NullDevice::set_readback_latency`];
//!   - a bind-group layout with a read-write storage buffer seen from the vertex stage is refused, as WebGPU
//!     refuses it ([`render_device::storage_binding_valid`]).
//!
//! - dynamic offsets (CM3 wave 1's review): a `SetBindGroup` in a render or a compute pass is refused
//!   ([`DeviceError::BadDescriptor`]) as WebGPU refuses it: a number of offsets other than the group's layout has
//!   bindings with a dynamic offset, an offset that is not a multiple of [`DYNAMIC_OFFSET_ALIGNMENT`] (WebGPU's
//!   default `minUniformBufferOffsetAlignment` and `minStorageBufferOffsetAlignment`, the device seam's constant
//!   `render_device::DYNAMIC_OFFSET_ALIGNMENT`), or a binding's offset plus its size past its buffer's end. The offsets go to the bindings in binding
//!   order, as WebGPU gives them.
//!
//! - **what WebGPU refuses** (CM3, FX11): each call is held to the rules WebGPU validates it by, so that what a browser
//!   would refuse fails a native test. A rule has a name and a sentence ([`Rule`]), and a refused call logs it with
//!   what it was about ([`NullDevice::refusals`]). A resource is checked when it is made; a bind group against its
//!   layout when it is made, and against its pipeline's when it is drawn or dispatched with; a pass whole, before
//!   anything of it is logged; the bind groups a submit runs, for what was destroyed since they were set. A render or
//!   compute pipeline asked for with a descriptor WebGPU refuses is made, and `Failed` at the next [`Device::poll`]
//!   with the rule as its error, as a browser answers. The limits are WebGPU's defaults ([`limits`]).
//!
//! - **a shader against its pipeline** (CM3, FX18): naga reads and validates a module's text when it is made, as a
//!   browser compiles it on a device with no optional feature of the language (`shader-f16`, subgroups: [`Caps`] says
//!   none, so a shader that uses one fails here as on a GPU without it), and a pipeline is refused where a stage's
//!   bindings do not match its layouts (the binding there and visible to the stage; a uniform buffer, a storage buffer
//!   of the same access, a texture of the same dimension, sample type and multisampling, a
//!   storage texture of the same dimension and format, only written, a sampler that compares or not; a stated minimum size no smaller than
//!   the variable; a filtering sampler on filterable floats alone), where its vertex inputs do not match the vertex
//!   buffers' locations and kinds of number, where its stages do not match each other, and where its outputs do not
//!   match its targets. A layout may hold what no stage uses. A buffer whose layout states no minimum is held to the
//!   shader's variable at each draw and dispatch. [`Refusal::at`] and [`Device::pipeline_error`] name the variable,
//!   its group and its binding.
//!
//! - **memory** (CM3, task Q34): a device given a memory ([`NullDevice::set_memory`]) makes what no longer fits as a
//!   browser does: the call answers an id, the scope it was made in answers [`ScopeAnswer::NoMemory`] from the next
//!   [`Device::poll`] on, a write to it is taken and goes nowhere that a pass can read, and a pass that uses it, or a
//!   group or a view of it, is refused ([`Rule::NoMemory`]; a browser drops the whole submit).
//!
//! What it does not: it keeps no texture contents, and no buffer's but those above. A module with no entry point at
//! all (a comment, where a test is not about its shader) is taken as right, and no shader runs. A
//! surface here always has a frame: nothing makes it lost or outdated.
//!
//! **Surfaces without a canvas.** [`Device::surface_create`] takes any target (`&()`, or the `undefined` the null
//! build's `present_surface_attach` is given), [`Device::surface_format`] answers `Bgra8Unorm`, and
//! [`Device::surface_acquire`] answers a fresh view id each frame (once configured), which a pass can draw into and
//! [`Device::frame_end`] presents into [`DrawLog::presents`].

#![no_std]

extern crate alloc;

mod bind;
mod pass;
mod rules;
mod wgsl;

pub use rules::{limits, Rule};

use alloc::format;
use alloc::string::String;
use alloc::sync::Arc;
use alloc::vec::Vec;
use core::any::Any;
use core::cell::Cell;
use core::fmt;
use core::sync::atomic::{AtomicU32, Ordering};

use render_device::groups::SamplerKind;
use render_device::readback::{ReadbackRing, READBACK_SLOTS};
use render_device::scopes::ScopeRing;
use render_device::textures::{texture_check, view_check};
use render_device::timing::{TimingRing, QUERIES_PER_FRAME, QUERY_BYTES, TIMING_FRAMES};
use render_device::{
    buffer_usage, texture_usage, BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc,
    BindGroupLayoutId, Blend, BufferCopy, BufferDesc, BufferId, BufferShape, Caps, ColorLoad,
    ComputeCommand, ComputePassDesc, ComputePipelineDesc, ComputePipelineId, CopyTarget, CullMode,
    DepthLoad, DepthState, Device, DeviceError, DeviceResult, EncoderId, FrontFace, IndexFormat,
    PassCommand, PipelineId, PipelineState, Readback, ReadbackDesc, ReadbackId, ReadbackState,
    RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId, ScopeAnswer, ScopeId, ShaderDesc,
    ShaderId, SurfaceDesc, SurfaceId, TextureAspect, TextureCopy, TextureDesc, TextureDimension, TextureFormat, TextureId,
    TextureRegionCopy, TextureViewDesc, TextureViewDimension, TextureViewId, TextureWrite, Timestamp,
};

use bind::{Group, HeldCompute, HeldPipeline, Layout, SharedLayout, VertexNeed};
use pass::{Region, Target};
use rules::{must, Checked};

/// What a timed pass takes on this device's clock before its draws.
pub const PASS_NANOS: u64 = 10_000;
/// What each draw of a timed pass adds to its time.
pub const DRAW_NANOS: u64 = 1_000;
/// The [`Device::poll`] after a frame's end, counting from 1, at which its timings are readable.
pub const TIMESTAMP_LATENCY: u32 = 2;
/// The [`Device::poll`] after a readback's encoder was submitted, counting from 1, at which its answer is readable.
/// As the device is made; [`NullDevice::set_readback_latency`] gives it another.
pub const READBACK_LATENCY: u32 = 2;
/// A slot's polls left when its answer never arrives.
const READBACK_NEVER: u32 = u32::MAX;
/// Where this device's clock starts, so a pass's begin is never 0 (which reads as "never ran").
const CLOCK_START: u64 = 1_000_000;
/// What a dynamic offset is a multiple of: the device seam's constant (WebGPU's default
/// `minUniformBufferOffsetAlignment` and `minStorageBufferOffsetAlignment`, the largest a device may state).
pub use render_device::DYNAMIC_OFFSET_ALIGNMENT;

/// How many devices have been made: the next one's [`Device::epoch`] is one more.
static EPOCHS: AtomicU32 = AtomicU32::new(0);

/// The bind group indices a [`DrawRecord`] keeps (WebGPU's default `maxBindGroups`).
pub const SLOTS: usize = 4;
/// The vertex buffer slots a [`DrawRecord`] keeps (WebGPU's default `maxVertexBuffers`): a mesh's layout, its three
/// streams and a kind's own stream are five (render-core's `kinds::streams::BUFFERS_MOST`).
pub const VERTEX_SLOTS: usize = 8;

/// One draw, with the state that was set when it ran. A slot nothing was set in holds the null id.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DrawRecord {
    pub pipeline: PipelineId,
    pub bind_groups: [BindGroupId; SLOTS],
    pub vertex_buffers: [BufferId; VERTEX_SLOTS],
    /// Null for a draw that is not indexed.
    pub index_buffer: BufferId,
    /// `Some` for an indexed draw.
    pub index_format: Option<IndexFormat>,
    /// The first vertex, or the first index of an indexed draw.
    pub first: u32,
    /// Vertices, or indices of an indexed draw.
    pub count: u32,
    pub base_vertex: i32,
    pub first_instance: u32,
    pub instance_count: u32,
    /// The viewport in force at the draw (`PassCommand::SetViewport`: x, y, width, height, min depth, max depth);
    /// `None` when the pass set none before it (the whole target, as WebGPU begins a pass).
    pub viewport: Option<[f32; 6]>,
    /// The scissor in force at the draw (`PassCommand::SetScissor`: x, y, width, height); `None` when the pass set
    /// none before it.
    pub scissor: Option<[u32; 4]>,
    /// For an indirect draw (`PassCommand::DrawIndirect`, `DrawIndexedIndirect`), the buffer its arguments are
    /// read from and their byte offset; `first`, `count`, `base_vertex`, `first_instance` and `instance_count` are
    /// then 0, since only the GPU knows them. `None` for a direct draw.
    pub indirect: Option<(BufferId, u64)>,
}

/// One dispatch of a compute pass, with the state that was set when it ran.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DispatchRecord {
    pub pipeline: ComputePipelineId,
    pub bind_groups: [BindGroupId; SLOTS],
    /// The workgroup counts of a direct dispatch (x, y, z); zeros for an indirect one.
    pub groups: [u32; 3],
    /// For an indirect dispatch, the buffer its counts are read from and their byte offset.
    pub indirect: Option<(BufferId, u64)>,
    /// The dynamic offsets the bind group at index 0 was set with (the first [`SLOTS`] of them, zeros after), and how
    /// many it was given.
    pub offsets: [u32; SLOTS],
    pub offset_count: u32,
}

/// One recorded compute pass.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComputeRecord {
    pub label: String,
    pub encoder: EncoderId,
    pub timestamp: Option<u32>,
    pub dispatches: Vec<DispatchRecord>,
    /// How many render passes the log held when the pass was recorded: it runs after `log.passes[..passes]` of its
    /// encoder and before the rest.
    pub passes: usize,
    /// Whether the pass's encoder has been submitted.
    pub submitted: bool,
}

/// One [`Device::buffer_copy`]: the copy as it was asked for, and where it falls among the passes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BufferCopyRecord {
    pub encoder: EncoderId,
    pub copy: BufferCopy,
    /// How many render passes the log held when the copy was recorded ([`CopyRecord::passes`]).
    pub passes: usize,
    /// How many compute passes the log held when the copy was recorded: it runs after `log.computes[..computes]`.
    pub computes: usize,
}

/// One [`Device::readback_request`], as it was asked for and where it falls among the passes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReadbackRecord {
    pub encoder: EncoderId,
    pub id: ReadbackId,
    pub desc: ReadbackDesc,
    /// How many render passes and compute passes the log held when it was recorded.
    pub passes: usize,
    pub computes: usize,
}

/// What a compute pipeline was asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComputePipelineRecord {
    pub label: String,
    pub shader: ShaderId,
    pub entry: String,
    pub layouts: Vec<BindGroupLayoutId>,
    pub state: PipelineState,
}

/// One recorded render pass.
#[derive(Clone, Debug, PartialEq)]
pub struct PassRecord {
    pub label: String,
    pub encoder: EncoderId,
    /// Each colour target's view, in attachment order.
    pub color: Vec<TextureViewId>,
    /// How each colour target was begun: loaded, or cleared to a colour.
    pub color_load: Vec<ColorLoad>,
    /// Whether each colour target was stored at the pass's end (or discarded).
    pub color_store: Vec<bool>,
    pub depth: Option<TextureViewId>,
    /// What each colour target's view showed when the pass was recorded (which texture, layer or cube face, and
    /// level), in attachment order; `None` for a surface's frame (CM2, seam S0b: a shadow pass draws one layer).
    pub color_views: Vec<Option<ViewRecord>>,
    /// What the depth target's view showed when the pass was recorded; `None` without a depth target.
    pub depth_view: Option<ViewRecord>,
    /// How the depth target was begun: loaded, or cleared to a depth. `None` without a depth target.
    pub depth_load: Option<DepthLoad>,
    /// Whether the depth target was stored. `None` without a depth target.
    pub depth_store: Option<bool>,
    pub timestamp: Option<u32>,
    pub draws: Vec<DrawRecord>,
    /// Whether the pass's encoder has been submitted.
    pub submitted: bool,
    /// The view each colour target was resolved into at the pass's end, in attachment order; the null id for one
    /// not resolved (every one, for a pass recorded with [`Device::render_pass`]; D1b).
    pub color_resolve: Vec<TextureViewId>,
}

/// One presented frame of a surface.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PresentRecord {
    pub surface: SurfaceId,
    /// The view [`Device::surface_acquire`] gave for the frame: what its passes drew into.
    pub view: TextureViewId,
    /// How the surface was configured when the frame was acquired.
    pub desc: SurfaceDesc,
}

/// One [`Device::buffer_write`]: where, and how much. The bytes are not kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WriteRecord {
    pub buffer: BufferId,
    pub offset: u64,
    pub bytes: u64,
}

/// What a view shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewRecord {
    pub texture: TextureId,
    /// How it reads the texture: `D2` for one layer (an attachment, a cube's face), `D2Array` for a range of layers,
    /// `Cube` for six.
    pub dimension: TextureViewDimension,
    pub base_layer: u32,
    /// 0: every layer from `base_layer` on.
    pub layer_count: u32,
    /// The first level it shows (C15's texture half: a mip pass draws one level from the one above).
    pub base_mip: u32,
    /// 0: every level from `base_mip` on.
    pub mip_count: u32,
}

/// One [`Device::texture_write`] (C15's texture half): the texture, its level and the size written. The bytes are
/// not kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureWriteRecord {
    pub texture: TextureId,
    pub mip: u32,
    pub size: [u32; 3],
    pub bytes: u64,
}

/// One [`Device::texture_copy`]: the copy as it was asked for, and where it falls among the passes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CopyRecord {
    pub encoder: EncoderId,
    pub copy: TextureCopy,
    /// How many passes the log held when the copy was recorded: the copy runs after `log.passes[..passes]` of its
    /// encoder and before the rest (a cache's save before the movers' pass, its restore before the next frame's).
    pub passes: usize,
    /// The width and height of each layer copied.
    pub extent: [u32; 2],
}

/// One [`Device::texture_copy_region`]: the copy as it was asked for, and where it falls among the passes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RegionCopyRecord {
    pub encoder: EncoderId,
    pub copy: TextureRegionCopy,
    /// How many render passes, and how many compute passes, the log held when the copy was recorded: it runs after
    /// those of its encoder and before the rest.
    pub passes: usize,
    pub computes: usize,
}

/// What a pipeline was asked for.
#[derive(Clone, Debug, PartialEq)]
pub struct PipelineRecord {
    pub label: String,
    pub shader: ShaderId,
    pub vertex_entry: String,
    pub fragment_entry: Option<String>,
    pub layouts: Vec<BindGroupLayoutId>,
    /// Each vertex buffer's stride.
    pub vertex_strides: Vec<u32>,
    /// Each vertex buffer's attribute count.
    pub vertex_attributes: Vec<u32>,
    pub cull: CullMode,
    pub front_face: FrontFace,
    pub depth: Option<DepthState>,
    pub color_targets: u32,
    /// Each colour target's format, in order.
    pub color_formats: Vec<TextureFormat>,
    /// How each colour target is blended, in order; `None` for one the fragment replaces.
    pub color_blends: Vec<Option<Blend>>,
    pub samples: u32,
    pub state: PipelineState,
}

/// What a buffer was made as: its size and usage (bits of `render_device::buffer_usage`); the label is in
/// [`DrawLog::made`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BufferRecord {
    pub size: u64,
    pub usage: u32,
}

/// What a texture was made as: its descriptor without the label (the label is in [`DrawLog::made`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureRecord {
    pub format: TextureFormat,
    pub width: u32,
    pub height: u32,
    pub depth_or_layers: u32,
    pub mip_levels: u32,
    pub samples: u32,
    pub dimension: TextureDimension,
    pub usage: u32,
}

impl TextureRecord {
    /// What a copy checks of it.
    fn copy_target(&self) -> CopyTarget {
        CopyTarget {
            format: self.format,
            width: self.width,
            height: self.height,
            layers: self.depth_or_layers,
            mips: self.mip_levels,
            samples: self.samples,
            usage: self.usage,
            dimension: self.dimension,
        }
    }

    fn of(desc: &TextureDesc<'_>) -> Self {
        TextureRecord {
            format: desc.format,
            width: desc.width,
            height: desc.height,
            depth_or_layers: desc.depth_or_layers,
            mip_levels: desc.mip_levels,
            samples: desc.samples.max(1),
            dimension: desc.dimension,
            usage: desc.usage,
        }
    }
}

/// The kinds of object a [`MadeRecord`] names: every `*_create` and `*_request` of [`Device`] that takes a label.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MadeKind {
    Buffer,
    Texture,
    View,
    Sampler,
    Shader,
    BindGroupLayout,
    BindGroup,
    Pipeline,
    ComputePipeline,
}

/// One object the device made, with the label it was asked for under (`<pass>/<feature>/<asset-or-view>`,
/// `api-and-models.md` section 7.5). A refused call makes nothing and logs nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MadeRecord {
    pub kind: MadeKind,
    /// The id the call returned (the handle's number; its kind is `kind`).
    pub id: u32,
    pub label: String,
}

/// One draw as the diagnostics read it (`api-and-models.md` section 10.3, `RenderDiagnostics.draws`): the pass it was
/// drawn in, the pipeline it was drawn with, and the instances it drew.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawEntry<'a> {
    /// The pass's label.
    pub pass: &'a str,
    /// The pipeline's label: the text of its key. Empty for a pipeline destroyed since the draw.
    pub pipeline: &'a str,
    /// The draw as it was recorded.
    pub draw: &'a DrawRecord,
}

/// Everything the device was asked to make and draw, in call order.
#[derive(Clone, Default, PartialEq)]
pub struct DrawLog {
    /// Every object made, with its label, in call order. Encoders are not objects kept (a pass carries its label);
    /// imports and surfaces are not made by the device and have no label.
    pub made: Vec<MadeRecord>,
    pub passes: Vec<PassRecord>,
    /// Every buffer write, in call order.
    pub writes: Vec<WriteRecord>,
    /// Every texture write, in call order.
    pub texture_writes: Vec<TextureWriteRecord>,
    /// Every texture-to-texture copy, in call order (CM2, seam S0b).
    pub copies: Vec<CopyRecord>,
    /// Every copy of a region between textures, in call order (CM4, task S1).
    pub region_copies: Vec<RegionCopyRecord>,
    /// Every compute pass, in call order (CM3, seam S0b).
    pub computes: Vec<ComputeRecord>,
    /// Every buffer-to-buffer copy, in call order.
    pub buffer_copies: Vec<BufferCopyRecord>,
    /// Every readback asked for, in call order.
    pub readbacks: Vec<ReadbackRecord>,
    /// [`Device::poll`] calls.
    pub polls: u32,
    /// Encoders submitted.
    pub submits: u32,
    /// [`Device::frame_end`] calls.
    pub frames: u32,
    /// The frames presented, in the order [`Device::frame_end`] presented them (surfaces in the order they were
    /// made).
    pub presents: Vec<PresentRecord>,
}

/// Prints every field, as a derived one would, but for [`DrawLog::region_copies`], which a log of none leaves out: the text
/// of a frame that copies no region is the text it was before there were any, and so is a digest pinned of it.
impl fmt::Debug for DrawLog {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let DrawLog {
            made,
            passes,
            writes,
            texture_writes,
            copies,
            region_copies,
            computes,
            buffer_copies,
            readbacks,
            polls,
            submits,
            frames,
            presents,
        } = self;
        let mut out = f.debug_struct("DrawLog");
        out.field("made", made)
            .field("passes", passes)
            .field("writes", writes)
            .field("texture_writes", texture_writes)
            .field("copies", copies);
        if !region_copies.is_empty() {
            out.field("region_copies", region_copies);
        }
        out.field("computes", computes)
            .field("buffer_copies", buffer_copies)
            .field("readbacks", readbacks)
            .field("polls", polls)
            .field("submits", submits)
            .field("frames", frames)
            .field("presents", presents)
            .finish()
    }
}

/// One refused call: the rule it broke and what it was about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub rule: Rule,
    /// The label of the pass, or of the object that was not made; empty for a call that has none.
    pub label: String,
    /// The number of the object the call was about (the buffer written, the texture viewed), or of the encoder of a
    /// pass; 0 for an object that was not made.
    pub id: u32,
    /// Where in it the rule was broken, for the rules between a pipeline, its shader and its layouts: the shader's
    /// variable with its group and binding, a location, a target; what naga said of a text that does not compile.
    /// Empty for every other rule.
    pub at: String,
}

impl DrawLog {
    /// Draws over every pass.
    pub fn draw_count(&self) -> usize {
        self.passes.iter().map(|pass| pass.draws.len()).sum()
    }

    /// Indirect draws over every pass (they are counted by [`Self::draw_count`] too).
    pub fn indirect_draw_count(&self) -> usize {
        self.passes
            .iter()
            .flat_map(|pass| pass.draws.iter())
            .filter(|draw| draw.indirect.is_some())
            .count()
    }

    /// Dispatches over every compute pass.
    pub fn dispatch_count(&self) -> usize {
        self.computes.iter().map(|pass| pass.dispatches.len()).sum()
    }

    /// Instances over every draw of every pass (an indirect draw's are not known and count 0).
    pub fn instance_count(&self) -> u64 {
        self.passes
            .iter()
            .flat_map(|pass| pass.draws.iter())
            .map(|draw| u64::from(draw.instance_count))
            .sum()
    }

    /// The objects of `kind` made, in call order.
    pub fn made_of(&self, kind: MadeKind) -> impl Iterator<Item = &MadeRecord> {
        self.made.iter().filter(move |made| made.kind == kind)
    }
}

/// A surface: how it is configured, and the view of the frame under way.
#[derive(Debug)]
struct Surface {
    id: SurfaceId,
    desc: Option<SurfaceDesc>,
    acquired: Option<TextureViewId>,
}

/// The recording device.
#[derive(Debug)]
pub struct NullDevice {
    caps: Caps,
    epoch: u32,
    last_id: u32,
    // The live objects of each kind, in the order of their ids: an id is one more than the last made and none is used
    // again, so a new one goes last and any is found by a binary search ([`held`]).
    pipelines: Vec<(PipelineId, HeldPipeline)>,
    /// The live buffers, textures (with what each was made as; `None` for one imported without a descriptor) and
    /// shaders (a shader with whether it has text), views, samplers and bind groups.
    buffers: Vec<(BufferId, BufferRecord)>,
    textures: Vec<(TextureId, Option<TextureRecord>)>,
    shaders: Vec<(ShaderId, wgsl::Module)>,
    /// The live bind-group layouts: a pipeline or a bind group naming any other is refused, as a real device refuses
    /// a layout it did not make (one of a device before) or has destroyed.
    layouts: Vec<(BindGroupLayoutId, SharedLayout)>,
    /// The live views, each with the aspect it shows.
    views: Vec<(TextureViewId, (ViewRecord, TextureAspect))>,
    samplers: Vec<(SamplerId, SamplerKind)>,
    groups: Vec<(BindGroupId, Arc<Group>)>,
    /// The open encoders, each with how many objects had been destroyed when it began ([`Self::destroyed`]).
    open: Vec<(EncoderId, u32)>,
    /// The bind groups the passes of the open encoders set, which their submit asks for: whole, though their ids
    /// may be gone by then, as WebGPU's groups live as long as commands name them.
    used: Vec<(EncoderId, Arc<Group>)>,
    /// Buffers and textures destroyed so far: a submit looks at its groups only when this moved since its encoder
    /// began.
    destroyed: u32,
    refusals: Vec<Refusal>,
    /// The rule the last call broke ([`Device::refusal`]); emptied as the next begins ([`Self::begin`]).
    refused: Cell<Option<Rule>>,
    imported: Vec<(u32, TextureId)>,
    /// The surfaces. A surface's view is a target only while its surface holds it as the frame's: ids are never used
    /// again, so a view of a frame that is over is no live view and no surface's, and a pass naming it is refused
    /// with no list of ended views kept (which grew by one a frame, and made each pass cost more each frame).
    surfaces: Vec<Surface>,
    log: DrawLog,
    /// The timing slots, shared with every backend.
    timing: TimingRing,
    /// This device's clock: where the next submitted timed pass begins.
    clock: u64,
    /// The timed passes recorded and not yet submitted: their encoder, slot, begin query and time.
    timed: Vec<TimedPass>,
    /// Every slot's queries, [`QUERIES_PER_FRAME`] a slot: what the GPU would have written into its query set. Held
    /// in the device itself, so making a null device allocates nothing (a test may make one where it counts or
    /// refuses allocations).
    queries: [u64; TIMING_FRAMES * QUERIES_PER_FRAME as usize],
    /// The slots on their way back, with the polls left before they arrive.
    returning: Vec<(usize, u32)>,
    compute_pipelines: Vec<(ComputePipelineId, HeldCompute)>,
    /// The bytes of each live buffer made with `COPY_SRC` (the crate's documentation).
    contents: Vec<(BufferId, Vec<u8>)>,
    /// The copies and readbacks recorded into encoders not yet submitted, in call order: they run at the submit.
    deferred: Vec<(EncoderId, Deferred)>,
    /// The readback slots, shared with every backend; each slot's bytes (read at the submit; the room is kept from
    /// one readback to the next) and the polls left before its answer arrives.
    readbacks: ReadbackRing,
    readback_bytes: [Vec<u8>; READBACK_SLOTS],
    readback_wait: [u32; READBACK_SLOTS],
    /// The poll after its submit at which a readback submitted from now on is answered; `None`: never
    /// ([`Self::set_readback_latency`]).
    readback_latency: Option<u32>,
    /// The bytes of GPU memory there are; `None`: never short ([`Self::set_memory`]).
    memory: Option<u64>,
    /// The live buffers and textures there was no memory for.
    no_memory: Vec<u32>,
    /// The memory scopes, shared with every backend; the one open, with whether there was memory for all made in it so
    /// far; and those closed since the last poll, answered at the next.
    scopes: ScopeRing,
    scope: Option<(ScopeId, bool)>,
    closed: Vec<(ScopeId, bool)>,
}

/// What an encoder does to buffers' bytes when it is submitted.
#[derive(Clone, Copy, Debug)]
enum Deferred {
    Copy(BufferCopy),
    /// Read the readback's range into its slot's bytes, if it is still alive.
    Readback(ReadbackId),
}

/// A timed pass recorded into an encoder not yet submitted.
#[derive(Clone, Copy, Debug)]
struct TimedPass {
    encoder: EncoderId,
    slot: usize,
    query: u32,
    nanos: u64,
}

impl Default for NullDevice {
    fn default() -> Self {
        NullDevice::new()
    }
}

/// What `$list` (a list of live objects, in the order of their ids) holds for `$id`.
macro_rules! held {
    ($list:expr, $id:expr) => {{
        let list = &$list;
        list.binary_search_by_key(&$id.0, |(id, _)| id.0)
            .ok()
            .map(|at| &list[at].1)
    }};
}

/// What [`NullDevice::new`] can do: timings, WebGPU's default limits for textures, layers and the textures and
/// storage buffers a stage sees, and what the desktop browsers the engine targets have: filtering of `R32Float`, drawing into `Rg11b10Ufloat`
/// and the BC formats, without the ETC2 and ASTC ones a phone has (a device made [`NullDevice::with_caps`] otherwise
/// answers otherwise).
pub const DEFAULT_CAPS: Caps = Caps {
    timestamps: true,
    max_texture_size: 8192,
    max_array_layers: 256,
    float32_filterable: true,
    max_texture_size_3d: limits::MAX_TEXTURE_DIMENSION_3D,
    max_sampled_textures: limits::MAX_SAMPLED_TEXTURES_PER_SHADER_STAGE,
    max_storage_textures: limits::MAX_STORAGE_TEXTURES_PER_SHADER_STAGE,
    max_storage_buffers: limits::MAX_STORAGE_BUFFERS_PER_SHADER_STAGE,
    texture_formats_tier1: false,
    rg11b10_renderable: true,
    texture_compression_bc: true,
    texture_compression_etc2: false,
    texture_compression_astc: false,
};

impl NullDevice {
    /// A device of its own epoch, whose ids start from 1, with [`DEFAULT_CAPS`].
    pub fn new() -> Self {
        NullDevice::with_caps(DEFAULT_CAPS)
    }

    /// A device that can do what `caps` says, as GPUs differ: one without [`Caps::timestamps`] times nothing and
    /// its [`Device::timestamps_take`] answers 0, as a backend on an adapter without timestamp queries does.
    pub fn with_caps(caps: Caps) -> Self {
        NullDevice {
            caps,
            timing: TimingRing::new(),
            clock: CLOCK_START,
            timed: Vec::new(),
            queries: [0; TIMING_FRAMES * QUERIES_PER_FRAME as usize],
            returning: Vec::new(),
            compute_pipelines: Vec::new(),
            contents: Vec::new(),
            deferred: Vec::new(),
            readbacks: ReadbackRing::new(),
            readback_bytes: [const { Vec::new() }; READBACK_SLOTS],
            readback_wait: [0; READBACK_SLOTS],
            readback_latency: Some(READBACK_LATENCY),
            memory: None,
            no_memory: Vec::new(),
            scopes: ScopeRing::new(),
            scope: None,
            closed: Vec::new(),
            epoch: EPOCHS
                .fetch_add(1, Ordering::Relaxed)
                .wrapping_add(1)
                .max(1),
            last_id: 0,
            pipelines: Vec::new(),
            buffers: Vec::new(),
            textures: Vec::new(),
            shaders: Vec::new(),
            layouts: Vec::new(),
            views: Vec::new(),
            samplers: Vec::new(),
            groups: Vec::new(),
            open: Vec::new(),
            used: Vec::new(),
            destroyed: 0,
            refusals: Vec::new(),
            refused: Cell::new(None),
            imported: Vec::new(),
            surfaces: Vec::new(),
            log: DrawLog::default(),
        }
    }

    /// What a live view shows; `None` for an id that is no view, and for a view whose texture is gone.
    pub fn view(&self, view: TextureViewId) -> Option<ViewRecord> {
        self.view_aspect(view).map(|(record, _)| record)
    }

    /// The same, with the aspect the view shows.
    fn view_aspect(&self, view: TextureViewId) -> Option<(ViewRecord, TextureAspect)> {
        held!(self.views, view)
            .copied()
            .filter(|(record, _)| self.texture_alive(record.texture))
    }

    /// What a live texture was made as; `None` for an id that is no live texture, and for one imported without a
    /// descriptor (this device can't know what it is).
    pub fn texture(&self, texture: TextureId) -> Option<TextureRecord> {
        held!(self.textures, texture).copied().flatten()
    }

    fn texture_alive(&self, texture: TextureId) -> bool {
        held!(self.textures, texture).is_some()
    }

    fn texture_is_imported(&self, texture: TextureId) -> bool {
        self.imported.iter().any(|&(_, held)| held == texture)
    }

    fn sampler(&self, sampler: SamplerId) -> Option<SamplerKind> {
        held!(self.samplers, sampler).copied()
    }

    fn layout(&self, layout: BindGroupLayoutId) -> Option<SharedLayout> {
        held!(self.layouts, layout).cloned()
    }

    /// The layouts a pipeline names, or that one of them is dead.
    fn pipeline_layouts(&self, layouts: &[BindGroupLayoutId]) -> Checked<Vec<SharedLayout>> {
        layouts
            .iter()
            .map(|&layout| self.layout(layout).ok_or(Rule::DeadHandle))
            .collect()
    }

    /// What a pass knows of a target: a live view's, or a surface's frame's. `None` where this device can't know (an
    /// import without a descriptor).
    fn target(&self, view: TextureViewId) -> Option<Target> {
        if let Some((record, aspect)) = self.view_aspect(view) {
            let texture = self.texture(record.texture)?;
            let flat = texture.dimension == TextureDimension::D2;
            let one = |count: u32, base: u32, whole: u32| {
                count == 1 || (count == 0 && base + 1 == whole.max(1))
            };
            return Some(Target {
                format: texture.format,
                samples: texture.samples,
                size: [
                    (texture.width >> record.base_mip).max(1),
                    (texture.height >> record.base_mip).max(1),
                ],
                attaches: texture.usage & texture_usage::RENDER_ATTACHMENT != 0,
                region: Some(Region {
                    texture: record.texture,
                    mip: record.base_mip,
                    layer: record.base_layer,
                }),
                renderable: flat
                    && aspect == TextureAspect::All
                    && matches!(
                        record.dimension,
                        TextureViewDimension::D2 | TextureViewDimension::D2Array
                    )
                    && one(record.mip_count, record.base_mip, texture.mip_levels)
                    && one(
                        record.layer_count,
                        record.base_layer,
                        texture.depth_or_layers,
                    ),
            });
        }
        self.surfaces
            .iter()
            .find(|surface| surface.acquired == Some(view))
            .and_then(|surface| surface.desc)
            .map(|desc| Target {
                format: desc.format,
                samples: 1,
                size: [desc.width, desc.height],
                attaches: true,
                region: None,
                renderable: true,
            })
    }

    /// Whether `pipeline` can draw into a pass begun with `desc`, as WebGPU asks: as many colour targets, each of the
    /// same format, a depth target exactly when the pipeline tests depth and of its format, and the same samples. What
    /// this device can't know matches.
    fn pipeline_fits(&self, pipeline: &PipelineRecord, desc: &RenderPassDesc<'_>) -> bool {
        // the backend gives a pipeline of no fragment stage no colour targets
        let formats = match pipeline.fragment_entry {
            Some(_) => pipeline.color_formats.as_slice(),
            None => &[],
        };
        if formats.len() != desc.color.len() || pipeline.depth.is_some() != desc.depth.is_some() {
            return false;
        }
        let samples = pipeline.samples.max(1);
        let fits = |view: TextureViewId, format: TextureFormat| {
            self.target(view)
                .is_none_or(|held| held.format == format && held.samples == samples)
        };
        let colors = desc
            .color
            .iter()
            .zip(formats)
            .all(|(target, &format)| fits(target.view, format));
        let depth = match (desc.depth, pipeline.depth) {
            (Some(target), Some(state)) => fits(target.view, state.format),
            _ => true,
        };
        colors && depth
    }

    /// What a pipeline was asked for, and its state.
    pub fn pipeline(&self, pipeline: PipelineId) -> Option<&PipelineRecord> {
        self.held_pipeline(pipeline).map(|held| &held.record)
    }

    fn held_pipeline(&self, pipeline: PipelineId) -> Option<&HeldPipeline> {
        held!(self.pipelines, pipeline)
    }

    fn held_compute(&self, pipeline: ComputePipelineId) -> Option<&HeldCompute> {
        held!(self.compute_pipelines, pipeline)
    }

    /// The entries a live bind group was made with.
    pub fn bind_group(&self, group: BindGroupId) -> Option<&[BindGroupEntry]> {
        held!(self.groups, group).map(|held| held.entries.as_slice())
    }

    /// A bind group that can be set: it is alive, and so is every buffer and view it was made with.
    fn live_group(&self, group: BindGroupId) -> Option<&Group> {
        held!(self.groups, group)
            .map(|held| &**held)
            .filter(|held| held.usable(self))
    }

    /// Whether `buffer` is one this device made and has not destroyed.
    pub fn buffer_alive(&self, buffer: BufferId) -> bool {
        held!(self.buffers, buffer).is_some()
    }

    /// What a live buffer was made as (D1b: a frame graph's buffer is checked against what its passes declared);
    /// `None` for an id that is no live buffer.
    pub fn buffer(&self, buffer: BufferId) -> Option<BufferRecord> {
        held!(self.buffers, buffer).copied()
    }

    /// What a copy, an indirect call or a readback checks of a live buffer.
    fn buffer_shape(&self, buffer: BufferId) -> Option<BufferShape> {
        self.buffer(buffer).map(|record| BufferShape {
            size: record.size,
            usage: record.usage,
        })
    }

    /// This device with a GPU memory of `bytes` in all, or `None` (as it is made) for one that never runs out. The
    /// live buffers and textures it made count towards it, by their own bytes; imported ones and surfaces do not. What
    /// a later `buffer_create` or `texture_create` has no room for is made as a browser makes it: an id no pass can
    /// use ([`Rule::NoMemory`]) and no room taken, said to the scope it was made in ([`Device::scope_take`]), or, out
    /// of one, only in [`Self::refusals`].
    pub fn set_memory(&mut self, bytes: Option<u64>) {
        self.memory = bytes;
    }

    /// This device with a readback latency of `polls`: a readback whose encoder is submitted from now on is answered
    /// at the `polls`th [`Device::poll`] after that submit (1 at least: never inside the frame that asked), as GPUs
    /// differ in how many frames a map takes; `None` for a device that **never answers**, whose readbacks stay on
    /// their way until the ring gives them up (`READBACK_KEEP_FRAMES`) and whose slots are then held for good, as a
    /// staging buffer whose map never arrives is. As it is made: [`READBACK_LATENCY`]. Those submitted before keep
    /// the latency they were submitted with. What reads a GPU's count back a frame or more late is held to its rules
    /// at every latency with it (the review's K64).
    pub fn set_readback_latency(&mut self, polls: Option<u32>) {
        self.readback_latency = polls.map(|polls| polls.clamp(1, READBACK_NEVER - 1));
    }

    /// The readback latency in effect ([`Self::set_readback_latency`]).
    pub fn readback_latency(&self) -> Option<u32> {
        self.readback_latency
    }

    /// The bytes the live buffers and textures this device made take of its memory.
    fn memory_used(&self) -> u64 {
        let made = |id: u32| !self.no_memory.contains(&id);
        let buffers = self.buffers.iter().filter(|(id, _)| made(id.0));
        let textures = self
            .textures
            .iter()
            .filter(|&&(id, _)| made(id.0) && !self.texture_is_imported(id));
        let buffers: u64 = buffers.map(|(_, record)| record.size).sum();
        let textures: u64 = textures
            .filter_map(|(_, record)| record.as_ref())
            .map(rules::texture_bytes)
            .sum();
        buffers + textures
    }

    /// Takes `bytes` for object `id`, about to be listed; without the room, the object is one there was no memory for.
    fn take_memory(&mut self, id: u32, label: &str, bytes: u64) {
        let Some(memory) = self.memory else {
            return;
        };
        if self.memory_used().saturating_add(bytes) <= memory {
            return;
        }
        self.no_memory.push(id);
        match &mut self.scope {
            Some((_, made)) => *made = false,
            None => {
                self.refuse(Rule::NoMemory, label, id);
                self.begin(); // (the call is taken)
            }
        }
    }

    /// Whether object `id`, a buffer or a texture, is one there was memory for.
    fn has_memory(&self, id: u32) -> bool {
        !self.no_memory.contains(&id)
    }

    /// The bytes of a live buffer made with `COPY_SRC` (the crate's documentation says what they hold); `None` for
    /// any other buffer, whose bytes this device does not keep.
    pub fn buffer_bytes(&self, buffer: BufferId) -> Option<&[u8]> {
        held!(self.contents, buffer).map(Vec::as_slice)
    }

    /// What a compute pipeline was asked for, and its state.
    pub fn compute_pipeline(&self, pipeline: ComputePipelineId) -> Option<&ComputePipelineRecord> {
        self.held_compute(pipeline).map(|held| &held.record)
    }

    /// Whether a pass can draw into `view`: a surface's view of the frame under way, or a live view of a live
    /// texture.
    fn target_alive(&self, view: TextureViewId) -> bool {
        self.view(view).is_some()
            || self
                .surfaces
                .iter()
                .any(|surface| surface.acquired == Some(view))
    }

    /// What has been recorded so far.
    pub fn log(&self) -> &DrawLog {
        &self.log
    }

    /// Every call refused so far, in call order: what a browser writes to its console. A [`DeviceError`] says that a
    /// call was refused; this says by which rule. [`Self::take_log`] leaves them.
    pub fn refusals(&self) -> &[Refusal] {
        &self.refusals
    }

    /// Hands the log over and starts an empty one (a test reads one frame at a time).
    pub fn take_log(&mut self) -> DrawLog {
        core::mem::take(&mut self.log)
    }

    /// Every draw of the log, in call order, with its pass's label and its pipeline's: what
    /// `RenderDiagnostics.draws` reports (pass, pipeline key, the batch's instances).
    pub fn draws(&self) -> impl Iterator<Item = DrawEntry<'_>> {
        self.log.passes.iter().flat_map(move |pass| {
            pass.draws.iter().map(move |draw| DrawEntry {
                pass: pass.label.as_str(),
                pipeline: self
                    .pipeline(draw.pipeline)
                    .map_or("", |record| record.label.as_str()),
                draw,
            })
        })
    }

    /// Begins a call that may be refused: what the last one was refused for is over.
    fn begin(&self) {
        self.refused.set(None);
    }

    /// Logs a refusal and answers its error.
    fn refuse(&mut self, rule: Rule, label: &str, id: u32) -> DeviceError {
        self.refused.set(Some(rule));
        self.refusals.push(Refusal {
            rule,
            label: String::from(label),
            id,
            at: String::new(),
        });
        rule.error()
    }

    /// Logs what broke a pipeline that will fail, and gives its error in words. The call that asks for it is taken.
    fn refuse_pipeline(&mut self, label: &str, fault: wgsl::Fault) -> String {
        self.refuse(fault.rule, label, 0);
        self.begin();
        let says = fault.rule.says();
        let words = if fault.at.is_empty() {
            String::from(says)
        } else {
            format!("{says}: {}", fault.at)
        };
        if let Some(refusal) = self.refusals.last_mut() {
            refusal.at = fault.at;
        }
        words
    }

    /// What `check` finds of a pipeline's shader.
    fn shader_check<T>(
        &self,
        shader: ShaderId,
        check: impl FnOnce(&wgsl::Module) -> Result<T, wgsl::Fault>,
    ) -> Result<T, wgsl::Fault> {
        held!(self.shaders, shader)
            .ok_or_else(|| Rule::DeadHandle.into())
            .and_then(check)
    }

    /// Whether `encoder` is open.
    fn recording(&self, encoder: EncoderId) -> Checked {
        must(
            self.open.iter().any(|&(open, _)| open == encoder),
            Rule::ClosedEncoder,
        )
    }

    /// Keeps the bind groups a recorded pass set, for its encoder's submit.
    fn keep_groups(&mut self, encoder: EncoderId, groups: impl Iterator<Item = BindGroupId>) {
        for group in groups {
            if let Some(held) = held!(self.groups, group) {
                self.used.push((encoder, Arc::clone(held)));
            }
        }
    }

    fn next_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }

    /// A fresh id, logged as made of `kind` under `label`.
    fn make(&mut self, kind: MadeKind, label: &str) -> u32 {
        let id = self.next_id();
        self.log.made.push(MadeRecord {
            kind,
            id,
            label: String::from(label),
        });
        id
    }
}

impl Device for NullDevice {
    fn caps(&self) -> Caps {
        self.caps
    }

    fn epoch(&self) -> u32 {
        self.epoch
    }

    fn refusal(&self) -> Option<&'static str> {
        self.refused.get().map(Rule::says)
    }

    fn poll(&mut self) {
        self.log.polls += 1;
        // The slots whose read-back arrives at this poll.
        let mut at = 0;
        while at < self.returning.len() {
            let (slot, left) = &mut self.returning[at];
            *left -= 1;
            if *left > 0 {
                at += 1;
                continue;
            }
            let slot = *slot;
            self.returning.swap_remove(at);
            let mut bytes = [0u8; QUERIES_PER_FRAME as usize * QUERY_BYTES as usize];
            let first = slot * QUERIES_PER_FRAME as usize;
            let written = self.timing.queries(slot) as usize;
            for (query, value) in self.queries[first..first + written].iter().enumerate() {
                let at = query * QUERY_BYTES as usize;
                bytes[at..at + QUERY_BYTES as usize].copy_from_slice(&value.to_le_bytes());
            }
            self.timing
                .resolved(slot, &bytes[..written * QUERY_BYTES as usize]);
        }
        // The readbacks whose answer arrives at this poll.
        for slot in 0..READBACK_SLOTS {
            if !self.readbacks.in_flight(slot) {
                continue;
            }
            // (a map that never arrives: the slot stays on its way, or given up and held, for good)
            if self.readback_wait[slot] == READBACK_NEVER {
                continue;
            }
            self.readback_wait[slot] = self.readback_wait[slot].saturating_sub(1);
            if self.readback_wait[slot] == 0 {
                self.readbacks.answered(slot);
            }
        }
        for (scope, made) in self.closed.drain(..) {
            self.scopes.answered(scope, made);
        }
        let answer = |state: &mut PipelineState, broken: &Option<String>| {
            if *state == PipelineState::Pending {
                *state = if broken.is_none() {
                    PipelineState::Ready
                } else {
                    PipelineState::Failed
                };
            }
        };
        for (_, held) in &mut self.compute_pipelines {
            answer(&mut held.record.state, &held.broken);
        }
        for (_, held) in &mut self.pipelines {
            answer(&mut held.record.state, &held.broken);
        }
    }

    fn scope_open(&mut self) -> DeviceResult<ScopeId> {
        self.begin();
        must(self.scope.is_none(), Rule::ScopeOpen).map_err(|rule| self.refuse(rule, "", 0))?;
        let scope = self.scopes.open().ok_or(DeviceError::OutOfMemory)?;
        self.scope = Some((scope, true));
        Ok(scope)
    }

    fn scope_close(&mut self) {
        self.closed.extend(self.scope.take());
    }

    fn scope_take(&mut self, scope: ScopeId) -> ScopeAnswer {
        if scope.is_null() {
            return ScopeAnswer::Made;
        }
        self.scopes.take(scope)
    }

    fn scope_forget(&mut self, scope: ScopeId) {
        self.scopes.forget(scope);
    }

    fn buffer_create(&mut self, desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        self.begin();
        // as the real backend: a buffer of no bytes is not one
        must(
            desc.size > 0 && desc.size <= limits::MAX_BUFFER_SIZE,
            Rule::BufferSize,
        )
        .and_then(|()| must(desc.usage != 0, Rule::BufferUsage))
        .map_err(|rule| self.refuse(rule, desc.label, 0))?;
        let buffer = BufferId(self.make(MadeKind::Buffer, desc.label));
        self.take_memory(buffer.0, desc.label, desc.size);
        self.buffers.push((
            buffer,
            BufferRecord {
                size: desc.size,
                usage: desc.usage,
            },
        ));
        if desc.usage & buffer_usage::COPY_SRC != 0 {
            let mut bytes = Vec::new();
            bytes.resize(desc.size as usize, 0);
            self.contents.push((buffer, bytes));
        }
        Ok(buffer)
    }

    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        self.begin();
        self.buffer_write_check(buffer, offset, data.len() as u64)
            .map_err(|rule| self.refuse(rule, "", buffer.0))?;
        if let Ok(at) = self
            .contents
            .binary_search_by_key(&buffer.0, |(id, _)| id.0)
        {
            self.contents[at].1[offset as usize..][..data.len()].copy_from_slice(data);
        }
        self.log.writes.push(WriteRecord {
            buffer,
            offset,
            bytes: data.len() as u64,
        });
        Ok(())
    }

    fn buffer_destroy(&mut self, buffer: BufferId) {
        self.buffers.retain(|&(held, _)| held != buffer);
        self.contents.retain(|(held, _)| *held != buffer);
        self.no_memory.retain(|&held| held != buffer.0);
        self.destroyed = self.destroyed.wrapping_add(1);
        self.readbacks.source_destroyed(buffer);
    }

    /// What it was made as is [`NullDevice::texture`].
    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        self.begin();
        texture_check(desc, &self.caps)
            .map_err(|rule| self.refuse(rule.into(), desc.label, 0))?;
        let texture = TextureId(self.make(MadeKind::Texture, desc.label));
        let record = TextureRecord::of(desc);
        self.take_memory(texture.0, desc.label, rules::texture_bytes(&record));
        self.textures.push((texture, Some(record)));
        Ok(texture)
    }

    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &TextureWrite,
        data: &[u8],
    ) -> DeviceResult<()> {
        self.begin();
        must(self.texture_alive(texture), Rule::DeadHandle)
            .and_then(|()| match self.texture(texture) {
                Some(record) => rules::texture_write_check(write, data.len(), &record),
                None => Ok(()),
            })
            .map_err(|rule| self.refuse(rule, "", texture.0))?;
        self.log.texture_writes.push(TextureWriteRecord {
            texture,
            mip: write.mip,
            size: write.size,
            bytes: data.len() as u64,
        });
        Ok(())
    }

    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        self.begin();
        must(self.texture_alive(texture), Rule::DeadHandle)
            .and_then(|()| match self.texture(texture) {
                Some(record) => Ok(view_check(desc, &record.copy_target())?),
                None => Ok(()),
            })
            .map_err(|rule| self.refuse(rule, desc.label, texture.0))?;
        let view = TextureViewId(self.make(MadeKind::View, desc.label));
        let record = ViewRecord {
            texture,
            dimension: desc.dimension,
            base_layer: desc.base_layer,
            layer_count: desc.layer_count,
            base_mip: desc.base_mip,
            mip_count: desc.mip_count,
        };
        self.views.push((view, (record, desc.aspect)));
        Ok(view)
    }

    fn texture_import(
        &mut self,
        slot: u32,
        _source: &dyn Any,
        desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
        self.begin();
        let texture = TextureId(self.next_id());
        self.textures.push((texture, desc.map(TextureRecord::of)));
        match self.imported.iter_mut().find(|(s, _)| *s == slot) {
            Some(entry) => {
                // The texture the slot held is gone, and its views with it.
                let old = core::mem::replace(&mut entry.1, texture);
                self.textures.retain(|&(held, _)| held != old);
            }
            None => self.imported.push((slot, texture)),
        }
        Ok(texture)
    }

    fn texture_imported(&self, slot: u32) -> Option<TextureId> {
        self.imported
            .iter()
            .find(|(s, _)| *s == slot)
            .map(|&(_, texture)| texture)
    }

    fn texture_view_destroy(&mut self, view: TextureViewId) {
        self.views.retain(|&(held, _)| held != view);
    }

    fn texture_destroy(&mut self, texture: TextureId) {
        self.textures.retain(|&(held, _)| held != texture);
        self.imported.retain(|&(_, held)| held != texture);
        self.no_memory.retain(|&held| held != texture.0);
        self.destroyed = self.destroyed.wrapping_add(1);
    }

    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        self.begin();
        rules::sampler_check(desc).map_err(|rule| self.refuse(rule, desc.label, 0))?;
        let sampler = SamplerId(self.make(MadeKind::Sampler, desc.label));
        self.samplers.push((sampler, SamplerKind::of(desc)));
        Ok(sampler)
    }

    fn sampler_destroy(&mut self, sampler: SamplerId) {
        self.samplers.retain(|&(held, _)| held != sampler);
    }

    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        self.begin();
        let shader = ShaderId(self.make(MadeKind::Shader, desc.label));
        self.shaders.push((shader, wgsl::Module::of(desc.wgsl)));
        Ok(shader)
    }

    fn shader_destroy(&mut self, shader: ShaderId) {
        self.shaders.retain(|&(held, _)| held != shader);
    }

    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        let mut entries = desc.entries.to_vec();
        entries.sort_by_key(|entry| entry.binding);
        self.begin();
        rules::layout_check(&entries, &self.caps).map_err(|rule| self.refuse(rule, desc.label, 0))?;
        let layout = BindGroupLayoutId(self.make(MadeKind::BindGroupLayout, desc.label));
        self.layouts.push((layout, Layout::of(entries)));
        Ok(layout)
    }

    fn bind_group_layout_destroy(&mut self, layout: BindGroupLayoutId) {
        self.layouts.retain(|(held, _)| *held != layout);
    }

    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        self.begin();
        let made = bind::group(self, desc).map_err(|rule| self.refuse(rule, desc.label, 0))?;
        let group = BindGroupId(self.make(MadeKind::BindGroup, desc.label));
        self.groups.push((group, Arc::new(made)));
        Ok(group)
    }

    fn bind_group_destroy(&mut self, group: BindGroupId) {
        self.groups.retain(|(held, _)| *held != group);
    }

    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        self.begin();
        let layouts = must(held!(self.shaders, desc.shader).is_some(), Rule::DeadHandle)
            .and_then(|()| self.pipeline_layouts(desc.layouts))
            .map_err(|rule| self.refuse(rule, desc.label, 0))?;
        let entries = layouts.iter().flat_map(|layout| &layout.entries);
        let checked = rules::layouts_check(layouts.len(), entries, &self.caps)
            .and_then(|()| rules::pipeline_check(desc, &self.caps))
            .map_err(wgsl::Fault::from)
            .and_then(|()| {
                self.shader_check(desc.shader, |module| module.render_check(desc, &layouts))
            });
        let (least, broken) = match checked {
            Ok(least) => (least, None),
            Err(fault) => (Vec::new(), Some(self.refuse_pipeline(desc.label, fault))),
        };
        let pipeline = PipelineId(self.make(MadeKind::Pipeline, desc.label));
        let held = HeldPipeline {
            layouts,
            least,
            vertex: desc.vertex_buffers.iter().map(VertexNeed::of).collect(),
            strip: bind::is_strip(desc.topology),
            broken,
            record: PipelineRecord {
                label: String::from(desc.label),
                shader: desc.shader,
                vertex_entry: String::from(desc.vertex_entry),
                fragment_entry: desc.fragment_entry.map(String::from),
                layouts: desc.layouts.to_vec(),
                vertex_strides: desc.vertex_buffers.iter().map(|b| b.stride).collect(),
                vertex_attributes: desc
                    .vertex_buffers
                    .iter()
                    .map(|b| b.attributes.len() as u32)
                    .collect(),
                cull: desc.cull,
                front_face: desc.front_face,
                depth: desc.depth,
                color_targets: desc.color_targets.len() as u32,
                color_formats: desc.color_targets.iter().map(|t| t.format).collect(),
                color_blends: desc.color_targets.iter().map(|t| t.blend).collect(),
                samples: desc.samples,
                state: PipelineState::Pending,
            },
        };
        self.pipelines.push((pipeline, held));
        Ok(pipeline)
    }

    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        self.pipeline(pipeline)
            .map_or(PipelineState::Failed, |record| record.state)
    }

    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str> {
        self.held_pipeline(pipeline)
            .filter(|held| held.record.state == PipelineState::Failed)
            .and_then(|held| held.broken.as_deref())
    }

    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        self.pipelines.retain(|(id, _)| *id != pipeline);
    }

    fn compute_pipeline_request(
        &mut self,
        desc: &ComputePipelineDesc<'_>,
    ) -> DeviceResult<ComputePipelineId> {
        self.begin();
        let layouts = must(held!(self.shaders, desc.shader).is_some(), Rule::DeadHandle)
            .and_then(|()| self.pipeline_layouts(desc.layouts))
            .map_err(|rule| self.refuse(rule, desc.label, 0))?;
        let entries = layouts.iter().flat_map(|layout| &layout.entries);
        let checked = rules::layouts_check(layouts.len(), entries, &self.caps)
            .map_err(wgsl::Fault::from)
            .and_then(|()| {
                self.shader_check(desc.shader, |module| module.compute_check(desc, &layouts))
            });
        let (least, broken) = match checked {
            Ok(least) => (least, None),
            Err(fault) => (Vec::new(), Some(self.refuse_pipeline(desc.label, fault))),
        };
        let pipeline = ComputePipelineId(self.make(MadeKind::ComputePipeline, desc.label));
        let held = HeldCompute {
            layouts,
            least,
            broken,
            record: ComputePipelineRecord {
                label: String::from(desc.label),
                shader: desc.shader,
                entry: String::from(desc.entry),
                layouts: desc.layouts.to_vec(),
                state: PipelineState::Pending,
            },
        };
        self.compute_pipelines.push((pipeline, held));
        Ok(pipeline)
    }

    fn compute_pipeline_state(&self, pipeline: ComputePipelineId) -> PipelineState {
        self.compute_pipeline(pipeline)
            .map_or(PipelineState::Failed, |record| record.state)
    }

    fn compute_pipeline_error(&self, pipeline: ComputePipelineId) -> Option<&str> {
        self.held_compute(pipeline)
            .filter(|held| held.record.state == PipelineState::Failed)
            .and_then(|held| held.broken.as_deref())
    }

    fn compute_pipeline_destroy(&mut self, pipeline: ComputePipelineId) {
        self.compute_pipelines.retain(|(id, _)| *id != pipeline);
    }

    fn encoder_begin(&mut self, _label: &str) -> DeviceResult<EncoderId> {
        self.begin();
        let encoder = EncoderId(self.next_id());
        self.open.push((encoder, self.destroyed));
        Ok(encoder)
    }

    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.pass(encoder, desc, &[], commands, dynamic_offsets)
    }

    /// Checks each resolve as WebGPU does ([`render_device::resolve_check`]) where this device knows both textures,
    /// and logs it ([`PassRecord::color_resolve`]).
    fn render_pass_resolved(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        resolve: &[TextureViewId],
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.pass(encoder, desc, resolve, commands, dynamic_offsets)
    }

    /// Checks the copy as WebGPU would ([`TextureCopy::extent`]) where this device knows both textures (an import
    /// without a descriptor is taken as it is), and logs it ([`DrawLog::copies`]).
    fn texture_copy(&mut self, encoder: EncoderId, copy: &TextureCopy) -> DeviceResult<()> {
        self.begin();
        self.recording(encoder)
            .map_err(|rule| self.refuse(rule, "", encoder.0))?;
        for texture in [copy.source, copy.destination] {
            must(self.texture_alive(texture), Rule::DeadHandle)
                .map_err(|rule| self.refuse(rule, "", texture.0))?;
        }
        let extent = match (self.texture(copy.source), self.texture(copy.destination)) {
            (Some(source), Some(destination)) => copy
                .extent(
                    &source.copy_target(),
                    &destination.copy_target(),
                    copy.source == copy.destination,
                )
                .map_err(|_| self.refuse(Rule::CopyTextures, "", copy.destination.0))?,
            (Some(source), None) => [
                (source.width >> copy.source_mip).max(1),
                (source.height >> copy.source_mip).max(1),
            ],
            _ => [0, 0],
        };
        self.log.copies.push(CopyRecord {
            encoder,
            copy: *copy,
            passes: self.log.passes.len(),
            extent,
        });
        Ok(())
    }

    /// Checks the copy as WebGPU would ([`TextureRegionCopy::check`]) where this device knows both textures (an import
    /// without a descriptor is taken as it is), and logs it ([`DrawLog::region_copies`]).
    fn texture_copy_region(
        &mut self,
        encoder: EncoderId,
        copy: &TextureRegionCopy,
    ) -> DeviceResult<()> {
        self.begin();
        self.recording(encoder)
            .map_err(|rule| self.refuse(rule, "", encoder.0))?;
        let (source, destination) = (copy.source.texture, copy.destination.texture);
        for texture in [source, destination] {
            must(self.texture_alive(texture), Rule::DeadHandle)
                .and_then(|()| must(self.has_memory(texture.0), Rule::NoMemory))
                .map_err(|rule| self.refuse(rule, "", texture.0))?;
        }
        if let (Some(from), Some(into)) = (self.texture(source), self.texture(destination)) {
            copy.check(&from.copy_target(), &into.copy_target())
                .map_err(|rule| self.refuse(rule.into(), "", destination.0))?;
        }
        self.log.region_copies.push(RegionCopyRecord {
            encoder,
            copy: *copy,
            passes: self.log.passes.len(),
            computes: self.log.computes.len(),
        });
        Ok(())
    }

    /// Checked as a render pass is, and logged ([`DrawLog::computes`]). No shader runs: nothing is written.
    fn compute_pass(
        &mut self,
        encoder: EncoderId,
        desc: &ComputePassDesc<'_>,
        commands: &[ComputeCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.begin();
        let dispatches = self
            .recording(encoder)
            .and_then(|()| pass::compute(self, commands, dynamic_offsets))
            .map_err(|rule| self.refuse(rule, desc.label, encoder.0))?;
        self.keep_groups(
            encoder,
            commands.iter().filter_map(|command| match *command {
                ComputeCommand::SetBindGroup { group, .. } => Some(group),
                _ => None,
            }),
        );
        if let (Some(tag), true) = (desc.timestamp, self.caps.timestamps) {
            if let Some((slot, query)) = self.timing.begin_pass(tag) {
                let first = slot * QUERIES_PER_FRAME as usize + query as usize;
                self.queries[first] = 0;
                self.queries[first + 1] = 0;
                self.timed.push(TimedPass {
                    encoder,
                    slot,
                    query,
                    nanos: PASS_NANOS + DRAW_NANOS * dispatches.len() as u64,
                });
            }
        }
        self.log.computes.push(ComputeRecord {
            label: String::from(desc.label),
            encoder,
            timestamp: desc.timestamp,
            dispatches,
            passes: self.log.passes.len(),
            submitted: false,
        });
        Ok(())
    }

    /// Checks the copy as WebGPU would ([`BufferCopy::check`]) and logs it ([`DrawLog::buffer_copies`]); the bytes
    /// move when the encoder is submitted.
    fn buffer_copy(&mut self, encoder: EncoderId, copy: &BufferCopy) -> DeviceResult<()> {
        self.begin();
        self.recording(encoder)
            .and_then(|()| {
                let source = self.buffer_shape(copy.source).ok_or(Rule::DeadHandle)?;
                let into = self
                    .buffer_shape(copy.destination)
                    .ok_or(Rule::DeadHandle)?;
                copy.check(&source, &into).map_err(|_| Rule::CopyBuffers)
            })
            .map_err(|rule| self.refuse(rule, "", copy.destination.0))?;
        self.deferred.push((encoder, Deferred::Copy(*copy)));
        self.log.buffer_copies.push(BufferCopyRecord {
            encoder,
            copy: *copy,
            passes: self.log.passes.len(),
            computes: self.log.computes.len(),
        });
        Ok(())
    }

    fn readback_request(
        &mut self,
        encoder: EncoderId,
        desc: &ReadbackDesc,
    ) -> DeviceResult<ReadbackId> {
        self.begin();
        self.recording(encoder)
            .and_then(|()| {
                let source = self.buffer_shape(desc.source).ok_or(Rule::DeadHandle)?;
                desc.check(&source).map_err(|_| Rule::ReadbackRange)
            })
            .map_err(|rule| self.refuse(rule, "", desc.source.0))?;
        let slot = self.readbacks.free_slot().ok_or(DeviceError::OutOfMemory)?;
        let id = self.readbacks.request(slot, encoder, desc);
        self.deferred.push((encoder, Deferred::Readback(id)));
        self.log.readbacks.push(ReadbackRecord {
            encoder,
            id,
            desc: *desc,
            passes: self.log.passes.len(),
            computes: self.log.computes.len(),
        });
        Ok(id)
    }

    fn readback_state(&self, readback: ReadbackId) -> ReadbackState {
        self.readbacks.state(readback)
    }

    fn readback_next_in(&self, first: u32, last: u32) -> Option<Readback> {
        self.readbacks.next_in(first, last)
    }

    fn readback_take(&mut self, readback: ReadbackId, out: &mut [u8]) -> DeviceResult<usize> {
        self.begin();
        let slot = self
            .readbacks
            .slot_of(readback)
            .filter(|_| self.readbacks.state(readback) == ReadbackState::Ready)
            .ok_or(DeviceError::BadHandle)?;
        let bytes = &self.readback_bytes[slot];
        let into = out
            .get_mut(..bytes.len())
            .ok_or(DeviceError::BadDescriptor)?;
        into.copy_from_slice(bytes);
        self.readbacks.take(readback);
        Ok(bytes.len())
    }

    fn readback_cancel(&mut self, readback: ReadbackId) {
        self.readbacks.cancel(readback);
    }

    fn readbacks_dropped(&self) -> u32 {
        self.readbacks.dropped()
    }

    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()> {
        self.begin();
        let Some(at) = self.open.iter().position(|&(open, _)| open == encoder) else {
            return Err(self.refuse(Rule::ClosedEncoder, "", encoder.0));
        };
        let (_, destroyed) = self.open.swap_remove(at);
        let intact = destroyed == self.destroyed
            || self
                .used
                .iter()
                .all(|(held, group)| *held != encoder || group.intact(self));
        self.used.retain(|(held, _)| *held != encoder);
        if !intact {
            // Nothing of it runs: as on a queue, the encoder is spent and what it recorded never happens.
            self.deferred.retain(|(held, _)| *held != encoder);
            self.timed.retain(|pass| pass.encoder != encoder);
            self.readbacks.discarded(encoder);
            return Err(self.refuse(Rule::SubmitDestroyed, "", encoder.0));
        }
        for pass in &mut self.log.passes {
            if pass.encoder == encoder {
                pass.submitted = true;
            }
        }
        for pass in &mut self.log.computes {
            if pass.encoder == encoder {
                pass.submitted = true;
            }
        }
        // The encoder's copies and readbacks run, in the order they were recorded.
        let mut at = 0;
        while at < self.deferred.len() {
            let (held, deferred) = self.deferred[at];
            if held != encoder {
                at += 1;
                continue;
            }
            self.deferred.remove(at);
            match deferred {
                Deferred::Copy(copy) => self.run_copy(&copy),
                Deferred::Readback(id) => {
                    // One dropped since it was recorded (its source destroyed) reads nothing.
                    if let Some(slot) = self.readbacks.slot_of(id) {
                        self.run_readback(slot);
                    }
                }
            }
        }
        let wait = &mut self.readback_wait;
        let latency = self.readback_latency.map_or(READBACK_NEVER, |polls| polls.clamp(1, READBACK_NEVER - 1));
        self.readbacks
            .submitted(encoder, |slot, _| wait[slot] = latency);
        // The encoder's timed passes run, in the order they were recorded, on this device's clock.
        let (queries, clock) = (&mut self.queries, &mut self.clock);
        self.timed.retain(|pass| {
            if pass.encoder != encoder {
                return true;
            }
            let first = pass.slot * QUERIES_PER_FRAME as usize + pass.query as usize;
            queries[first] = *clock;
            *clock += pass.nanos;
            queries[first + 1] = *clock;
            false
        });
        self.log.submits += 1;
        Ok(())
    }

    fn frame_end(&mut self) -> DeviceResult<()> {
        self.begin();
        self.log.frames += 1;
        // The frame's slot is resolved now: a pass of it whose encoder runs later writes nothing it reads.
        if let Some((slot, _)) = self.timing.end_frame() {
            self.timed.retain(|pass| pass.slot != slot);
            self.returning.push((slot, TIMESTAMP_LATENCY));
        }
        self.readbacks.frame_end();
        for surface in &mut self.surfaces {
            let (Some(view), Some(desc)) = (surface.acquired.take(), surface.desc) else {
                continue;
            };
            self.log.presents.push(PresentRecord {
                surface: surface.id,
                view,
                desc,
            });
        }
        Ok(())
    }

    /// Any `target` is taken: there is nothing behind a surface here.
    fn surface_create(&mut self, _target: &dyn Any) -> DeviceResult<SurfaceId> {
        self.begin();
        let id = SurfaceId(self.next_id());
        self.surfaces.push(Surface {
            id,
            desc: None,
            acquired: None,
        });
        Ok(id)
    }

    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat> {
        self.begin();
        if self.surfaces.iter().any(|held| held.id == surface) {
            Ok(TextureFormat::Bgra8Unorm)
        } else {
            Err(DeviceError::BadHandle)
        }
    }

    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()> {
        self.begin();
        let Some(at) = self.surfaces.iter().position(|held| held.id == surface) else {
            return Err(self.refuse(Rule::DeadHandle, "", surface.0));
        };
        must(desc.width > 0 && desc.height > 0, Rule::SurfaceSize)
            .map_err(|rule| self.refuse(rule, "", surface.0))?;
        let held = &mut self.surfaces[at];
        held.desc = Some(*desc);
        // The frame under way is given up: it is not presented, and its view is dead.
        held.acquired = None;
        Ok(())
    }

    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId> {
        self.begin();
        let at = self
            .surfaces
            .iter()
            .position(|held| held.id == surface && held.desc.is_some())
            .ok_or(DeviceError::BadHandle)?;
        if let Some(view) = self.surfaces[at].acquired {
            return Ok(view);
        }
        let view = TextureViewId(self.next_id());
        self.surfaces[at].acquired = Some(view);
        Ok(view)
    }

    fn surface_destroy(&mut self, surface: SurfaceId) {
        if let Some(at) = self.surfaces.iter().position(|held| held.id == surface) {
            self.surfaces.remove(at);
        }
    }

    fn timestamps_take(&mut self, out: &mut [Timestamp]) -> usize {
        self.timing.take(out)
    }
}

impl NullDevice {
    /// `writeBuffer`'s validation of a write of `bytes` bytes.
    fn buffer_write_check(&self, buffer: BufferId, offset: u64, bytes: u64) -> Checked {
        let held = self.buffer(buffer).ok_or(Rule::DeadHandle)?;
        must(
            held.usage & buffer_usage::COPY_DST != 0,
            Rule::BufferWriteUsage,
        )?;
        must(
            offset.is_multiple_of(4) && bytes.is_multiple_of(4),
            Rule::BufferWriteAlignment,
        )?;
        must(
            rules::inside(offset, bytes, held.size),
            Rule::BufferWriteRange,
        )
    }

    /// Moves a submitted copy's bytes, where this device keeps both buffers' (a destination without `COPY_SRC` keeps
    /// none; a buffer destroyed since the copy was recorded has none either).
    fn run_copy(&mut self, copy: &BufferCopy) {
        let at = |contents: &[(BufferId, Vec<u8>)], buffer: BufferId| {
            contents.iter().position(|(id, _)| *id == buffer)
        };
        let (Some(source), Some(destination)) = (
            at(&self.contents, copy.source),
            at(&self.contents, copy.destination),
        ) else {
            return;
        };
        if source == destination {
            return;
        }
        // Two different buffers ([`BufferCopy::check`]): split the list between them to borrow both.
        let (low, high) = (source.min(destination), source.max(destination));
        let (head, tail) = self.contents.split_at_mut(high);
        let (first, second) = (&mut head[low].1, &mut tail[0].1);
        let (from, into) = if source < destination {
            (&*first, second)
        } else {
            (&*second, first)
        };
        let size = copy.size as usize;
        let (from_at, into_at) = (
            copy.source_offset as usize,
            copy.destination_offset as usize,
        );
        if let (Some(from), Some(into)) = (
            from.get(from_at..from_at + size),
            into.get_mut(into_at..into_at + size),
        ) {
            into.copy_from_slice(from);
        }
    }

    /// Reads a submitted readback's range into its slot's bytes.
    fn run_readback(&mut self, slot: usize) {
        let desc = *self.readbacks.desc(slot);
        let bytes = &mut self.readback_bytes[slot];
        bytes.clear();
        bytes.resize(desc.size as usize, 0);
        let source = held!(self.contents, desc.source)
            .and_then(|held| held.get(desc.offset as usize..(desc.offset + desc.size) as usize));
        if let Some(source) = source {
            bytes.copy_from_slice(source);
        }
    }

    /// What a resolve checks of a pass's target `view` ([`render_device::ResolveShape`]): its texture's format and
    /// samples and the size of the level it shows. `None` where this device can't know (a surface's frame, an import
    /// without a descriptor).
    fn resolve_shape(&self, view: TextureViewId) -> Option<render_device::ResolveShape> {
        let record = self.view(view)?;
        let texture = self.texture(record.texture)?;
        Some(render_device::ResolveShape {
            format: texture.format,
            samples: texture.samples,
            size: [
                (texture.width >> record.base_mip).max(1),
                (texture.height >> record.base_mip).max(1),
            ],
        })
    }

    /// A render pass, with the resolve targets of its colour attachments (`resolve`, empty for none): checked, then
    /// logged.
    fn pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        resolve: &[TextureViewId],
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.begin();
        let draws = self
            .recording(encoder)
            .and_then(|()| pass::attachments(self, desc, resolve))
            .and_then(|targets| pass::render(self, desc, &targets, commands, dynamic_offsets))
            .map_err(|rule| self.refuse(rule, desc.label, encoder.0))?;
        self.keep_groups(
            encoder,
            commands.iter().filter_map(|command| match *command {
                PassCommand::SetBindGroup { group, .. } => Some(group),
                _ => None,
            }),
        );
        let color_resolve = (0..desc.color.len())
            .map(|at| resolve.get(at).copied().unwrap_or(TextureViewId::NULL))
            .collect();
        if let (Some(tag), true) = (desc.timestamp, self.caps.timestamps) {
            if let Some((slot, query)) = self.timing.begin_pass(tag) {
                let first = slot * QUERIES_PER_FRAME as usize + query as usize;
                // Not written until the encoder runs: a pass that never does reads 0 and 0.
                self.queries[first] = 0;
                self.queries[first + 1] = 0;
                self.timed.push(TimedPass {
                    encoder,
                    slot,
                    query,
                    nanos: PASS_NANOS + DRAW_NANOS * draws.len() as u64,
                });
            }
        }
        self.log.passes.push(PassRecord {
            label: String::from(desc.label),
            encoder,
            color: desc.color.iter().map(|a| a.view).collect(),
            color_load: desc.color.iter().map(|a| a.load).collect(),
            color_store: desc.color.iter().map(|a| a.store).collect(),
            depth: desc.depth.map(|a| a.view),
            color_views: desc.color.iter().map(|a| self.view(a.view)).collect(),
            depth_view: desc.depth.and_then(|a| self.view(a.view)),
            depth_load: desc.depth.map(|a| a.load),
            depth_store: desc.depth.map(|a| a.store),
            timestamp: desc.timestamp,
            draws,
            submitted: false,
            color_resolve,
        });
        Ok(())
    }
}
