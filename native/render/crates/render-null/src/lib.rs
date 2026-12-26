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
//! - resolve targets (CM2, task D1b): a pass's resolves ([`Device::render_pass_resolved`]) are checked as WebGPU
//!   checks them ([`render_device::resolve_check`]: format, samples, size, one level and layer) where this device
//!   knows both textures, and logged ([`PassRecord::color_resolve`]).
//!
//! What it does not: it keeps no buffer or texture contents and checks no descriptor but a surface's size, the levels
//! of a texture write or view, and the match of a pass's pipelines and targets. A surface here always has a frame:
//! nothing makes it lost or outdated.
//!
//! **Surfaces without a canvas.** [`Device::surface_create`] takes any target (`&()`, or the `undefined` the null
//! build's `present_surface_attach` is given), [`Device::surface_format`] answers `Bgra8Unorm`, and
//! [`Device::surface_acquire`] answers a fresh view id each frame (once configured), which a pass can draw into and
//! [`Device::frame_end`] presents into [`DrawLog::presents`].

#![no_std]

extern crate alloc;

use alloc::string::String;
use alloc::vec::Vec;
use core::any::Any;
use core::sync::atomic::{AtomicU32, Ordering};

use render_device::timing::{TimingRing, QUERIES_PER_FRAME, QUERY_BYTES, TIMING_FRAMES};
use render_device::{
    BindGroupDesc, BindGroupEntry, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutId,
    BindingResource, BufferDesc, BufferId, Caps, ColorLoad, CopyTarget, CullMode, DepthLoad,
    DepthState, Device, DeviceError, DeviceResult, EncoderId, FrontFace, IndexFormat, PassCommand,
    PipelineId, PipelineState, RenderPassDesc, RenderPipelineDesc, SamplerDesc, SamplerId,
    ShaderDesc, ShaderId, SurfaceDesc, SurfaceId, TextureCopy, TextureDesc, TextureDimension,
    TextureFormat, TextureId, TextureViewDesc, TextureViewDimension, TextureViewId, TextureWrite,
    Timestamp,
};

/// What a timed pass takes on this device's clock before its draws.
pub const PASS_NANOS: u64 = 10_000;
/// What each draw of a timed pass adds to its time.
pub const DRAW_NANOS: u64 = 1_000;
/// The [`Device::poll`] after a frame's end, counting from 1, at which its timings are readable.
pub const TIMESTAMP_LATENCY: u32 = 2;
/// Where this device's clock starts, so a pass's begin is never 0 (which reads as "never ran").
const CLOCK_START: u64 = 1_000_000;

/// How many devices have been made: the next one's [`Device::epoch`] is one more.
static EPOCHS: AtomicU32 = AtomicU32::new(0);

/// The bind group indices and vertex buffer slots a [`DrawRecord`] keeps.
pub const SLOTS: usize = 4;

/// One draw, with the state that was set when it ran. A slot nothing was set in holds the null id.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DrawRecord {
    pub pipeline: PipelineId,
    pub bind_groups: [BindGroupId; SLOTS],
    pub vertex_buffers: [BufferId; SLOTS],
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
#[derive(Clone, Debug, Default, PartialEq)]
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

impl DrawLog {
    /// Draws over every pass.
    pub fn draw_count(&self) -> usize {
        self.passes.iter().map(|pass| pass.draws.len()).sum()
    }

    /// Instances over every draw of every pass.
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
    pipelines: Vec<(PipelineId, PipelineRecord)>,
    /// The live buffers, textures (with what each was made as; `None` for one imported without a descriptor) and
    /// shaders (a shader with whether it has text), views and bind groups.
    buffers: Vec<(BufferId, BufferRecord)>,
    textures: Vec<(TextureId, Option<TextureRecord>)>,
    shaders: Vec<(ShaderId, bool)>,
    /// The live bind-group layouts: a pipeline or a bind group naming any other is refused, as a real device refuses
    /// a layout it did not make (one of a device before) or has destroyed.
    layouts: Vec<BindGroupLayoutId>,
    views: Vec<(TextureViewId, ViewRecord)>,
    groups: Vec<(BindGroupId, Vec<BindGroupEntry>)>,
    open: Vec<EncoderId>,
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

/// What [`NullDevice::new`] can do: timings, WebGPU's default limits for 2D textures and layers, and filtering of
/// `R32Float` (as the desktop browsers the engine targets have `float32-filterable`; a device made
/// [`NullDevice::with_caps`] without it answers false).
pub const DEFAULT_CAPS: Caps = Caps {
    timestamps: true,
    max_texture_size: 8192,
    max_array_layers: 256,
    float32_filterable: true,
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
            groups: Vec::new(),
            open: Vec::new(),
            imported: Vec::new(),
            surfaces: Vec::new(),
            log: DrawLog::default(),
        }
    }

    /// What a live view shows; `None` for an id that is no view, and for a view whose texture is gone.
    pub fn view(&self, view: TextureViewId) -> Option<ViewRecord> {
        self.views
            .iter()
            .find(|(id, record)| *id == view && self.texture_alive(record.texture))
            .map(|&(_, record)| record)
    }

    /// What a live texture was made as; `None` for an id that is no live texture, and for one imported without a
    /// descriptor (this device can't know what it is).
    pub fn texture(&self, texture: TextureId) -> Option<TextureRecord> {
        self.textures
            .iter()
            .find(|(id, _)| *id == texture)
            .and_then(|&(_, record)| record)
    }

    fn texture_alive(&self, texture: TextureId) -> bool {
        self.textures.iter().any(|&(id, _)| id == texture)
    }

    /// The format and samples a pass's target has: a live view's texture's, or a surface's frame's. `None` where
    /// this device can't know (an import without a descriptor).
    fn target_shape(&self, view: TextureViewId) -> Option<(TextureFormat, u32)> {
        if let Some(record) = self.view(view) {
            return self
                .texture(record.texture)
                .map(|texture| (texture.format, texture.samples));
        }
        self.surfaces
            .iter()
            .find(|surface| surface.acquired == Some(view))
            .and_then(|surface| surface.desc)
            .map(|desc| (desc.format, 1))
    }

    /// Whether `pipeline` can draw into a pass begun with `desc`, as WebGPU asks: as many colour targets, each of the
    /// same format, a depth target exactly when the pipeline tests depth and of its format, and the same samples. What
    /// this device can't know matches.
    fn pipeline_fits(&self, pipeline: &PipelineRecord, desc: &RenderPassDesc<'_>) -> bool {
        if pipeline.color_formats.len() != desc.color.len()
            || pipeline.depth.is_some() != desc.depth.is_some()
        {
            return false;
        }
        let samples = pipeline.samples.max(1);
        let fits = |view: TextureViewId, format: TextureFormat| match self.target_shape(view) {
            Some((held, held_samples)) => held == format && held_samples == samples,
            None => true,
        };
        let colors = desc
            .color
            .iter()
            .zip(&pipeline.color_formats)
            .all(|(target, &format)| fits(target.view, format));
        let depth = match (desc.depth, pipeline.depth) {
            (Some(target), Some(state)) => fits(target.view, state.format),
            _ => true,
        };
        colors && depth
    }

    /// What a pipeline was asked for, and its state.
    pub fn pipeline(&self, pipeline: PipelineId) -> Option<&PipelineRecord> {
        self.pipelines
            .iter()
            .find(|(id, _)| *id == pipeline)
            .map(|(_, record)| record)
    }

    /// The entries a live bind group was made with.
    pub fn bind_group(&self, group: BindGroupId) -> Option<&[BindGroupEntry]> {
        self.groups
            .iter()
            .find(|(id, _)| *id == group)
            .map(|(_, entries)| entries.as_slice())
    }

    /// Whether `buffer` is one this device made and has not destroyed.
    pub fn buffer_alive(&self, buffer: BufferId) -> bool {
        self.buffers.iter().any(|&(id, _)| id == buffer)
    }

    /// What a live buffer was made as (D1b: a frame graph's buffer is checked against what its passes declared);
    /// `None` for an id that is no live buffer.
    pub fn buffer(&self, buffer: BufferId) -> Option<BufferRecord> {
        self.buffers
            .iter()
            .find(|&&(id, _)| id == buffer)
            .map(|&(_, record)| record)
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

    /// Whether a bind group can be set: it is alive, and so is every view it was made with.
    fn group_usable(&self, group: BindGroupId) -> bool {
        self.bind_group(group).is_some_and(|entries| {
            entries.iter().all(|entry| match entry.resource {
                BindingResource::TextureView(view) => self.view(view).is_some(),
                _ => true,
            })
        })
    }

    /// What has been recorded so far.
    pub fn log(&self) -> &DrawLog {
        &self.log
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

/// Runs `commands` as a pass would on `device` and returns its draws, or the reason the pass is refused.
fn record(
    device: &NullDevice,
    desc: &RenderPassDesc<'_>,
    commands: &[PassCommand],
) -> DeviceResult<Vec<DrawRecord>> {
    let mut state = DrawRecord::default();
    let mut draws = Vec::new();
    for command in commands {
        match *command {
            PassCommand::SetPipeline(pipeline) => {
                let record = device
                    .pipeline(pipeline)
                    .filter(|record| record.state == PipelineState::Ready)
                    .ok_or(DeviceError::BadHandle)?;
                if !device.pipeline_fits(record, desc) {
                    return Err(DeviceError::BadDescriptor);
                }
                state.pipeline = pipeline;
            }
            PassCommand::SetBindGroup { index, group, .. } => {
                if !device.group_usable(group) {
                    return Err(DeviceError::BadHandle);
                }
                *state
                    .bind_groups
                    .get_mut(index as usize)
                    .ok_or(DeviceError::BadDescriptor)? = group;
            }
            PassCommand::SetVertexBuffer { slot, buffer, .. } => {
                if !device.buffer_alive(buffer) {
                    return Err(DeviceError::BadHandle);
                }
                *state
                    .vertex_buffers
                    .get_mut(slot as usize)
                    .ok_or(DeviceError::BadDescriptor)? = buffer;
            }
            PassCommand::SetIndexBuffer { buffer, format, .. } => {
                if !device.buffer_alive(buffer) {
                    return Err(DeviceError::BadHandle);
                }
                state.index_buffer = buffer;
                state.index_format = Some(format);
            }
            PassCommand::SetViewport {
                x,
                y,
                width,
                height,
                min_depth,
                max_depth,
            } => state.viewport = Some([x, y, width, height, min_depth, max_depth]),
            PassCommand::SetScissor {
                x,
                y,
                width,
                height,
            } => state.scissor = Some([x, y, width, height]),
            PassCommand::Draw {
                first_vertex,
                vertex_count,
                first_instance,
                instance_count,
            } => {
                if state.pipeline.is_null() {
                    return Err(DeviceError::BadHandle);
                }
                draws.push(DrawRecord {
                    index_buffer: BufferId::NULL,
                    index_format: None,
                    first: first_vertex,
                    count: vertex_count,
                    base_vertex: 0,
                    first_instance,
                    instance_count,
                    ..state
                });
            }
            PassCommand::DrawIndexed {
                first_index,
                index_count,
                base_vertex,
                first_instance,
                instance_count,
            } => {
                if state.pipeline.is_null() || state.index_buffer.is_null() {
                    return Err(DeviceError::BadHandle);
                }
                draws.push(DrawRecord {
                    first: first_index,
                    count: index_count,
                    base_vertex,
                    first_instance,
                    instance_count,
                    ..state
                });
            }
        }
    }
    Ok(draws)
}

impl Device for NullDevice {
    fn caps(&self) -> Caps {
        self.caps
    }

    fn epoch(&self) -> u32 {
        self.epoch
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
        let shaders = &self.shaders;
        for (_, record) in &mut self.pipelines {
            if record.state == PipelineState::Pending {
                // A module with no text does not compile, and what is made of it fails.
                let compiles = shaders
                    .iter()
                    .any(|&(id, has_text)| id == record.shader && has_text);
                record.state = if compiles {
                    PipelineState::Ready
                } else {
                    PipelineState::Failed
                };
            }
        }
    }

    fn buffer_create(&mut self, desc: &BufferDesc<'_>) -> DeviceResult<BufferId> {
        // as the real backend: a buffer of no bytes is not one
        if desc.size == 0 {
            return Err(DeviceError::BadDescriptor);
        }
        let buffer = BufferId(self.make(MadeKind::Buffer, desc.label));
        self.buffers.push((
            buffer,
            BufferRecord {
                size: desc.size,
                usage: desc.usage,
            },
        ));
        Ok(buffer)
    }

    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        if !self.buffer_alive(buffer) {
            return Err(DeviceError::BadHandle);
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
    }

    /// Any format is made; what it was made as is [`NullDevice::texture`].
    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        let texture = TextureId(self.make(MadeKind::Texture, desc.label));
        self.textures.push((texture, Some(TextureRecord::of(desc))));
        Ok(texture)
    }

    /// Refused, as WebGPU refuses it, for a level the texture has not, a region past the level's size, or fewer bytes
    /// than the region needs (for the 4-byte and 1-byte formats; other formats' lengths are not checked).
    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &TextureWrite,
        data: &[u8],
    ) -> DeviceResult<()> {
        if !self.texture_alive(texture) {
            return Err(DeviceError::BadHandle);
        }
        if let Some(record) = self.texture(texture) {
            let level = |side: u32| (side >> write.mip).max(1);
            let fits = |origin: u32, size: u32, side: u32| {
                origin.checked_add(size).is_some_and(|end| end <= side)
            };
            if write.mip >= record.mip_levels.max(1)
                || !fits(write.origin[0], write.size[0], level(record.width))
                || !fits(write.origin[1], write.size[1], level(record.height))
                || !fits(
                    write.origin[2],
                    write.size[2],
                    record.depth_or_layers.max(1),
                )
            {
                return Err(DeviceError::BadDescriptor);
            }
            let texel = match record.format {
                TextureFormat::R8Unorm => Some(1u64),
                TextureFormat::Rgba8Unorm
                | TextureFormat::Rgba8UnormSrgb
                | TextureFormat::Bgra8Unorm
                | TextureFormat::Bgra8UnormSrgb => Some(4),
                _ => None,
            };
            let [width, height, depth] = write.size.map(u64::from);
            if let (Some(texel), true) = (texel, width * height * depth != 0) {
                let row = u64::from(write.bytes_per_row).max(width * texel);
                let image = u64::from(write.rows_per_image).max(height) * row;
                if (data.len() as u64) < (depth - 1) * image + (height - 1) * row + width * texel {
                    return Err(DeviceError::BadDescriptor);
                }
            }
        }
        self.log.texture_writes.push(TextureWriteRecord {
            texture,
            mip: write.mip,
            size: write.size,
            bytes: data.len() as u64,
        });
        Ok(())
    }

    /// Refused for levels or layers past the texture's (when this device knows them), and for a cube view whose
    /// layers are not six (a cube array's, a multiple of six).
    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        if !self.texture_alive(texture) {
            return Err(DeviceError::BadHandle);
        }
        if let Some(record) = self.texture(texture) {
            let levels = record.mip_levels.max(1);
            let count = if desc.mip_count == 0 {
                levels.saturating_sub(desc.base_mip)
            } else {
                desc.mip_count
            };
            if count == 0
                || desc
                    .base_mip
                    .checked_add(count)
                    .is_none_or(|end| end > levels)
            {
                return Err(DeviceError::BadDescriptor);
            }
            let layers = match record.dimension {
                TextureDimension::D2 => record.depth_or_layers.max(1),
                TextureDimension::D3 => 1,
            };
            let shown = if desc.layer_count == 0 {
                layers.saturating_sub(desc.base_layer)
            } else {
                desc.layer_count
            };
            let cube_fits = match desc.dimension {
                TextureViewDimension::Cube => shown == 6,
                TextureViewDimension::CubeArray => shown % 6 == 0,
                TextureViewDimension::D2 => shown == 1,
                TextureViewDimension::D2Array | TextureViewDimension::D3 => true,
            };
            if shown == 0
                || !cube_fits
                || desc
                    .base_layer
                    .checked_add(shown)
                    .is_none_or(|end| end > layers)
            {
                return Err(DeviceError::BadDescriptor);
            }
        }
        let view = TextureViewId(self.make(MadeKind::View, desc.label));
        self.views.push((
            view,
            ViewRecord {
                texture,
                dimension: desc.dimension,
                base_layer: desc.base_layer,
                layer_count: desc.layer_count,
                base_mip: desc.base_mip,
                mip_count: desc.mip_count,
            },
        ));
        Ok(view)
    }

    fn texture_import(
        &mut self,
        slot: u32,
        _source: &dyn Any,
        desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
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
    }

    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        Ok(SamplerId(self.make(MadeKind::Sampler, desc.label)))
    }

    fn sampler_destroy(&mut self, _sampler: SamplerId) {}

    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        let shader = ShaderId(self.make(MadeKind::Shader, desc.label));
        self.shaders.push((shader, !desc.wgsl.trim().is_empty()));
        Ok(shader)
    }

    fn shader_destroy(&mut self, shader: ShaderId) {
        self.shaders.retain(|&(held, _)| held != shader);
    }

    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        let layout = BindGroupLayoutId(self.make(MadeKind::BindGroupLayout, desc.label));
        self.layouts.push(layout);
        Ok(layout)
    }

    fn bind_group_layout_destroy(&mut self, layout: BindGroupLayoutId) {
        self.layouts.retain(|&held| held != layout);
    }

    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        if !self.layouts.contains(&desc.layout) {
            return Err(DeviceError::BadHandle);
        }
        for entry in desc.entries {
            let alive = match entry.resource {
                BindingResource::Buffer { buffer, .. } => self.buffer_alive(buffer),
                BindingResource::TextureView(view) => self.view(view).is_some(),
                BindingResource::Sampler(sampler) => !sampler.is_null(),
            };
            if !alive {
                return Err(DeviceError::BadHandle);
            }
        }
        let group = BindGroupId(self.make(MadeKind::BindGroup, desc.label));
        self.groups.push((group, desc.entries.to_vec()));
        Ok(group)
    }

    fn bind_group_destroy(&mut self, group: BindGroupId) {
        self.groups.retain(|(held, _)| *held != group);
    }

    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        if !self.shaders.iter().any(|&(held, _)| held == desc.shader)
            || !desc
                .layouts
                .iter()
                .all(|layout| self.layouts.contains(layout))
        {
            return Err(DeviceError::BadHandle);
        }
        let pipeline = PipelineId(self.make(MadeKind::Pipeline, desc.label));
        self.pipelines.push((
            pipeline,
            PipelineRecord {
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
                samples: desc.samples,
                state: PipelineState::Pending,
            },
        ));
        Ok(pipeline)
    }

    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        self.pipeline(pipeline)
            .map_or(PipelineState::Failed, |record| record.state)
    }

    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str> {
        match self.pipeline(pipeline) {
            Some(record) if record.state == PipelineState::Failed => {
                Some("the shader module has no text")
            }
            _ => None,
        }
    }

    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        self.pipelines.retain(|(id, _)| *id != pipeline);
    }

    fn encoder_begin(&mut self, _label: &str) -> DeviceResult<EncoderId> {
        let encoder = EncoderId(self.next_id());
        self.open.push(encoder);
        Ok(encoder)
    }

    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        _dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.pass(encoder, desc, &[], commands)
    }

    /// Checks each resolve as WebGPU does ([`render_device::resolve_check`]) where this device knows both textures,
    /// and logs it ([`PassRecord::color_resolve`]).
    fn render_pass_resolved(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        resolve: &[TextureViewId],
        commands: &[PassCommand],
        _dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.pass(encoder, desc, resolve, commands)
    }

    /// Checks the copy as WebGPU would ([`TextureCopy::extent`]) where this device knows both textures (an import
    /// without a descriptor is taken as it is), and logs it ([`DrawLog::copies`]).
    fn texture_copy(&mut self, encoder: EncoderId, copy: &TextureCopy) -> DeviceResult<()> {
        if !self.open.contains(&encoder)
            || !self.texture_alive(copy.source)
            || !self.texture_alive(copy.destination)
        {
            return Err(DeviceError::BadHandle);
        }
        let extent = match (self.texture(copy.source), self.texture(copy.destination)) {
            (Some(source), Some(destination)) => copy.extent(
                &source.copy_target(),
                &destination.copy_target(),
                copy.source == copy.destination,
            )?,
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

    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()> {
        let Some(at) = self.open.iter().position(|&open| open == encoder) else {
            return Err(DeviceError::BadHandle);
        };
        self.open.swap_remove(at);
        for pass in &mut self.log.passes {
            if pass.encoder == encoder {
                pass.submitted = true;
            }
        }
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
        self.log.frames += 1;
        // The frame's slot is resolved now: a pass of it whose encoder runs later writes nothing it reads.
        if let Some((slot, _)) = self.timing.end_frame() {
            self.timed.retain(|pass| pass.slot != slot);
            self.returning.push((slot, TIMESTAMP_LATENCY));
        }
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
        let id = SurfaceId(self.next_id());
        self.surfaces.push(Surface {
            id,
            desc: None,
            acquired: None,
        });
        Ok(id)
    }

    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat> {
        if self.surfaces.iter().any(|held| held.id == surface) {
            Ok(TextureFormat::Bgra8Unorm)
        } else {
            Err(DeviceError::BadHandle)
        }
    }

    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()> {
        let held = self
            .surfaces
            .iter_mut()
            .find(|held| held.id == surface)
            .ok_or(DeviceError::BadHandle)?;
        if desc.width == 0 || desc.height == 0 {
            return Err(DeviceError::BadDescriptor);
        }
        held.desc = Some(*desc);
        // The frame under way is given up: it is not presented, and its view is dead.
        held.acquired = None;
        Ok(())
    }

    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId> {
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
    ) -> DeviceResult<()> {
        if !self.open.contains(&encoder) {
            return Err(DeviceError::BadHandle);
        }
        let targets = desc.color.iter().map(|target| target.view);
        if targets
            .chain(desc.depth.map(|target| target.view))
            .chain(resolve.iter().copied().filter(|view| !view.is_null()))
            .any(|view| !self.target_alive(view))
        {
            return Err(DeviceError::BadHandle);
        }
        if resolve.len() > desc.color.len() {
            return Err(DeviceError::BadDescriptor);
        }
        for (attachment, &target) in desc.color.iter().zip(resolve) {
            if target.is_null() {
                continue;
            }
            // a resolve target is one level of one layer, as an attachment is
            let one = match (
                self.view(target),
                self.view(target).and_then(|v| self.texture(v.texture)),
            ) {
                (Some(view), Some(texture)) => {
                    let count = |count: u32, base: u32, whole: u32| {
                        if count == 0 {
                            whole.max(1).saturating_sub(base)
                        } else {
                            count
                        }
                    };
                    count(view.layer_count, view.base_layer, texture.depth_or_layers) == 1
                        && count(view.mip_count, view.base_mip, texture.mip_levels) == 1
                }
                _ => true,
            };
            if !one {
                return Err(DeviceError::BadDescriptor);
            }
            if let (Some(from), Some(into)) = (
                self.resolve_shape(attachment.view),
                self.resolve_shape(target),
            ) {
                render_device::resolve_check(&from, &into)?;
            }
        }
        let draws = record(self, desc, commands)?;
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
