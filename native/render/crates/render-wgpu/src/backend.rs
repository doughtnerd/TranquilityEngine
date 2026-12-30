//! [`WgpuDevice`]: the device interface on wgpu's `webgpu` backend (wasm32).
//!
//! Every object is kept in a [`Pool`] and named by its id. wgpu's web backend frees nothing when one of its objects
//! is dropped (the browser's garbage collector does), so what holds GPU memory is destroyed by name: a buffer or a
//! texture this device made, when it is destroyed through the interface or when the device is dropped. A texture that
//! was imported is never destroyed here; it belongs to whoever made it.
//!
//! Nothing here blocks. A pipeline is made with `createRenderPipelineAsync`; its future is spawned on the page's
//! microtask queue and leaves the result in an inbox that [`Device::poll`] empties.
//!
//! # Surfaces
//!
//! A surface is wgpu's, on a canvas's `webgpu` context. A browser presents a canvas itself: it shows the canvas's
//! current texture when the task that drew into it is over (the end of an animation frame, for a frame drawn in
//! one), and the texture is gone after that. So a frame's texture is acquired, drawn into, submitted and ended
//! ([`Device::frame_end`]) **in one task**: nothing may be awaited between [`Device::surface_acquire`] and
//! `frame_end`. `frame_end` itself has nothing to tell the browser; it ends this device's hold on the texture, so
//! the next frame acquires a new one.
//!
//! # Pass timings (task F28)
//!
//! On a device with `timestamp-query`, a pass given [`RenderPassDesc::timestamp`] writes its begin and end into the
//! query set of its frame's slot ([`Timing`], the bookkeeping in `render_device::timing`). [`Device::frame_end`]
//! resolves the frame's queries, copies them to a mappable buffer and maps it; the map's callback marks the slot, and
//! a later [`Device::poll`] reads it, turns each pair into a time and frees the slot. Times are nanoseconds as WebGPU
//! gives them (wgpu's timestamp period is 1 on the web). Nothing awaits a map: with every slot out, a pass is drawn
//! untimed. Without the feature [`Caps::timestamps`] is false and nothing is made.
//!
//! # Compute, indirect draws, buffer copies and readbacks (CM3, seam S0b)
//!
//! A compute pipeline is made with `createComputePipelineAsync`, as a render pipeline is with its own, and lands in
//! the same inbox. A compute pass, like a render pass, is checked whole before it begins, so a refused pass records
//! nothing: its pipeline ready, its bind groups alive, an indirect call's arguments inside a buffer with the
//! `INDIRECT` usage (`render_device::indirect_check`), a dispatch within the device's
//! `maxComputeWorkgroupsPerDimension`. A buffer copy and a readback are checked by the interface's own rules
//! (`BufferCopy::check`, `ReadbackDesc::check`) before the encoder sees them. Readbacks are in `readback.rs`.
//!
//! A bind group is held to its layout before the browser is asked (`render_device::groups`, the null device's rules;
//! task FX22), and refused by name ([`Device::refusal`]): its bindings, each buffer's use, range and sizes, each view's
//! dimension, use, samples and sample type, each sampler's kind, within this GPU's own limits. So is a buffer to its
//! `maxBufferSize` (task FX25); one there is no memory for is the browser's to say, later:
//! to the scope it was made in ([`Device::scope_open`], task Q34), or, out of one, as an uncaptured error.
//!
//! So are a texture, a view, a bind-group layout and a copy of a region ([`Device::texture_copy_region`]) to the rules
//! `render_device::{textures, layouts}` name (CM4, task S1): a format this GPU has not, a use its format has not, a
//! storage texture's format, dimension and stages, the textures a stage sees. A pipeline whose layouts together show a
//! stage more textures than [`Caps::max_sampled_textures`] or [`Caps::max_storage_textures`] is `Failed`, with the rule
//! as its error.
//!
//! What the browser still validates, at the pass's end or the submit, and reports only as an uncaptured error (the
//! device owner on the host counts those): a bind-group layout's other limits (buffers, samplers, dynamic ones), a draw or dispatch with no pipeline set, a
//! bind group that does not match the pipeline's layout, a binding smaller than its shader's variable where the layout
//! states no minimum, dynamic offsets (how many, their alignment and range), what a pass both writes and reads, and an
//! indirect draw's arguments (their first instance must be 0 without `indirect-first-instance`; WebGPU checks the
//! counts on the GPU and skips a draw that reads out of range).

use core::any::Any;
use core::num::NonZeroU64;
use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use render_device::groups::{group_check, Bound, BoundTexture, GroupLimits, SamplerKind};
use render_device::layouts::{layout_check, stages_check};
use render_device::textures::{texture_check, view_check, view_levels};
use render_device::{
    buffer_usage, indirect_check, shader_stage, texture_usage, AddressMode, AstcBlock,
    BindGroupDesc, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, Blend, BlendFactor, BufferCopy, BufferDesc, BufferId, BufferShape, Caps,
    ColorLoad, CompareFunction, ComputeCommand, ComputePassDesc, ComputePipelineDesc,
    ComputePipelineId, CopyTarget, CullMode, DepthLoad, Device, DeviceError, DeviceResult,
    EncoderId, FilterMode, FrontFace, IndexFormat, PassCommand, PipelineId, PipelineState,
    Readback, ReadbackDesc, ReadbackId, ReadbackState, RenderPassDesc, RenderPipelineDesc,
    SamplerBinding, SamplerDesc, SamplerId, ScopeAnswer, ScopeId, ShaderDesc, ShaderId, SurfaceDesc,
    SurfaceId,
    TextureAspect, TextureCopy, TextureDesc, TextureDimension, TextureFormat, TextureId,
    TextureRegion, TextureRegionCopy, TextureSampleType, TextureViewDesc, TextureViewDimension,
    TextureViewId, TextureWrite, Timestamp, Topology, VertexFormat, VertexStep, DISPATCH_INDIRECT_BYTES,
    DRAW_INDEXED_INDIRECT_BYTES, DRAW_INDIRECT_BYTES,
};
use wasm_bindgen::{JsCast, JsValue};

use render_device::scopes::ScopeRing;
use render_device::timing::{TimingRing, QUERIES_PER_FRAME, QUERY_BYTES, TIMING_FRAMES};

use crate::checks;
use crate::pool::Pool;
use crate::readback::Readbacks;
use crate::slots::ImportSlots;

/// A texture's [`Texture::slot`] when no import slot holds it (one this device made, or a surface's).
const NO_SLOT: u32 = u32::MAX;
/// How many devices have been attached: the next one's [`Device::epoch`] is one more.
static EPOCHS: AtomicU32 = AtomicU32::new(0);
/// The most colour targets of a pass (WebGPU's `maxColorAttachments` is 8 on every device).
const COLOR_TARGETS: usize = 8;

struct Texture {
    texture: wgpu::Texture,
    format: TextureFormat,
    /// Made by something else and imported, or a surface's texture of one frame: never destroyed here.
    imported: bool,
    /// The import slot that holds it ([`NO_SLOT`]: none), so a release empties that slot alone, in constant time.
    slot: u32,
}

struct View {
    view: wgpu::TextureView,
    /// The id of the texture it shows. The view is dead once that id is (the texture was destroyed, or the slot it
    /// was imported into took another).
    texture: u32,
    /// What a bind group's binding is held to ([`group_check`]).
    dimension: TextureViewDimension,
    aspect: TextureAspect,
    /// The mip levels it shows.
    levels: u32,
}

/// A bind-group layout, with the entries its groups are held to ([`group_check`]).
struct Layout {
    layout: wgpu::BindGroupLayout,
    entries: Vec<BindGroupLayoutEntry>,
}

struct Group {
    group: wgpu::BindGroup,
    /// The views it was made with. The group is dead once one of them is (its texture was destroyed, or the slot it
    /// was imported into took another): the browser would refuse the pass at submit, and say so only in its log.
    views: Vec<u32>,
    /// The buffers it was made with: dead with one of them, as with a view.
    buffers: Vec<u32>,
}

enum Pipeline {
    Pending,
    /// With whether it draws a strip, which is made with no index format (the interface has none to give), so it
    /// draws no indices.
    Ready(wgpu::RenderPipeline, bool),
    /// With what the browser said.
    Failed(String),
}

/// The frame of a surface that is under way: its texture, and the ids its texture and view have in the pools
/// until [`Device::frame_end`].
struct SurfaceFrame {
    texture: wgpu::SurfaceTexture,
    texture_id: u32,
    view_id: u32,
}

struct Surface {
    surface: wgpu::Surface<'static>,
    /// What it was last configured with; `None` until the first configure.
    desc: Option<SurfaceDesc>,
    frame: Option<SurfaceFrame>,
}

/// Pipelines whose creation has finished since the last [`Device::poll`]: the id and what became of it.
type Finished = Rc<RefCell<Vec<(u32, Result<(wgpu::RenderPipeline, bool), String>)>>>;

enum Kernel {
    Pending,
    Ready(wgpu::ComputePipeline),
    /// With what the browser said.
    Failed(String),
}

/// Compute pipelines whose creation has finished since the last [`Device::poll`].
type FinishedKernels = Rc<RefCell<Vec<(u32, Result<wgpu::ComputePipeline, String>)>>>;

/// The host's GPU device and its queue behind [`Device`]. Made by [`crate::web::attach`].
pub struct WgpuDevice {
    /// What made the device, kept for what a surface needs of them: the instance makes one, the adapter says its
    /// format.
    instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    device: wgpu::Device,
    queue: wgpu::Queue,
    caps: Caps,
    /// Which attach this is ([`Device::epoch`]).
    epoch: u32,
    /// Set by the browser's `device.lost`.
    lost: Arc<AtomicBool>,
    buffers: Pool<wgpu::Buffer>,
    textures: Pool<Texture>,
    views: Pool<View>,
    /// The texture id each import slot holds, sized from `Capacities.import_slots` ([`Self::reserve_import_slots`]).
    slots: ImportSlots,
    samplers: Pool<(wgpu::Sampler, SamplerKind)>,
    shaders: Pool<wgpu::ShaderModule>,
    layouts: Pool<Layout>,
    groups: Pool<Group>,
    /// What this GPU lets a group bind.
    group_limits: GroupLimits,
    /// WebGPU's `maxBufferSize` of this device: a buffer past it is refused.
    buffer_most: u64,
    /// The rule the last call broke ([`Device::refusal`]); emptied as the next begins ([`Self::alive`]).
    refused: Cell<Option<&'static str>>,
    pipelines: Pool<Pipeline>,
    finished: Finished,
    kernels: Pool<Kernel>,
    finished_kernels: FinishedKernels,
    /// Buffer readbacks (`readback.rs`).
    readbacks: Readbacks,
    /// The memory scopes (task Q34): what is known of each, the one open with its place in the browser's stack, and
    /// the browser's answers since the last [`Device::poll`].
    scopes: ScopeRing,
    scope: Option<(ScopeId, wgpu::ErrorScopeGuard)>,
    answered: Rc<RefCell<Vec<(ScopeId, bool)>>>,
    /// WebGPU's `maxComputeWorkgroupsPerDimension` of this device: a dispatch past it is refused.
    workgroups_most: u32,
    encoders: Pool<wgpu::CommandEncoder>,
    surfaces: Pool<Surface>,
    /// The surface on the canvas the device was attached with.
    attached: Option<SurfaceId>,
    /// Pass timings; `None` on a device without `timestamp-query` ([`Caps::timestamps`] false).
    timing: Option<Timing>,
}

/// Where a slot's read-back is: [`READ_IDLE`] until its frame ends, [`READ_PENDING`] while `mapAsync` runs, then
/// [`READ_DONE`] or [`READ_FAILED`], which the next [`Device::poll`] reads.
const READ_IDLE: u8 = 0;
const READ_PENDING: u8 = 1;
const READ_DONE: u8 = 2;
const READ_FAILED: u8 = 3;

/// One slot of the timing ring on the GPU: the query set a frame's timed passes write into, the buffer it is resolved
/// into, and the buffer that is copied to and mapped for reading (WebGPU lets `MAP_READ` go only with `COPY_DST`).
struct TimingSlot {
    set: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    read: wgpu::Buffer,
    /// Set by the map's callback.
    state: Rc<Cell<u8>>,
}

/// Pass timings (task F28): a ring of [`TIMING_FRAMES`] query sets, so a frame's timings are resolved at its end and
/// read back asynchronously while later frames record into the other slots. Nothing waits on a read-back: with
/// every slot still out, a frame's passes are not timed ([`TimingRing::begin_pass`]).
struct Timing {
    ring: TimingRing,
    slots: Vec<TimingSlot>,
}

impl Timing {
    fn new(device: &wgpu::Device) -> Self {
        let bytes = u64::from(QUERIES_PER_FRAME) * QUERY_BYTES;
        let slots = (0..TIMING_FRAMES)
            .map(|_| TimingSlot {
                set: device.create_query_set(&wgpu::QuerySetDescriptor {
                    label: Some("device/timings"),
                    ty: wgpu::QueryType::Timestamp,
                    count: QUERIES_PER_FRAME,
                }),
                resolve: device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("device/timings/resolve"),
                    size: bytes,
                    usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                    mapped_at_creation: false,
                }),
                read: device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("device/timings/read"),
                    size: bytes,
                    usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                    mapped_at_creation: false,
                }),
                state: Rc::new(Cell::new(READ_IDLE)),
            })
            .collect();
        Timing {
            ring: TimingRing::new(),
            slots,
        }
    }

    /// Resolves the frame that ends into its slot and starts reading it back. Called by [`Device::frame_end`], after
    /// the frame's last submit.
    fn end_frame(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) {
        let Some((slot, queries)) = self.ring.end_frame() else {
            return;
        };
        let held = &self.slots[slot];
        let bytes = u64::from(queries) * QUERY_BYTES;
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("device/timings"),
        });
        encoder.resolve_query_set(&held.set, 0..queries, &held.resolve, 0);
        encoder.copy_buffer_to_buffer(&held.resolve, 0, &held.read, 0, bytes);
        queue.submit([encoder.finish()]);
        held.state.set(READ_PENDING);
        let state = Rc::clone(&held.state);
        // The map resolves once the copy above has run: a few frames later, never waited for.
        held.read.map_async(wgpu::MapMode::Read, 0..bytes, move |result| {
            state.set(if result.is_ok() { READ_DONE } else { READ_FAILED });
        });
    }

    /// Takes in the read-backs that have arrived. Called by [`Device::poll`].
    fn poll(&mut self) {
        for (slot, held) in self.slots.iter().enumerate() {
            match held.state.get() {
                READ_DONE => {
                    let bytes = u64::from(self.ring.queries(slot)) * QUERY_BYTES;
                    match held.read.get_mapped_range(0..bytes) {
                        Ok(view) => self.ring.resolved(slot, &view),
                        Err(_) => self.ring.failed(slot),
                    }
                    held.read.unmap();
                    held.state.set(READ_IDLE);
                }
                READ_FAILED => {
                    self.ring.failed(slot);
                    held.state.set(READ_IDLE);
                }
                _ => {}
            }
        }
    }

    fn destroy(&mut self) {
        for held in self.slots.drain(..) {
            held.set.destroy();
            held.resolve.destroy();
            held.read.destroy();
        }
    }
}

impl core::fmt::Debug for WgpuDevice {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("WgpuDevice")
            .field("caps", &self.caps)
            .field("lost", &self.is_lost())
            .field("buffers", &self.buffers)
            .field("textures", &self.textures)
            .field("pipelines", &self.pipelines)
            .field("surfaces", &self.surfaces)
            .finish_non_exhaustive()
    }
}

impl WgpuDevice {
    /// The backend on a device and queue wgpu has wrapped, with the instance and the adapter they came through.
    /// `texture_formats_tier1`: whether the device has the feature of that name, which this wgpu has no flag for.
    pub(crate) fn new(
        instance: wgpu::Instance,
        adapter: wgpu::Adapter,
        device: wgpu::Device,
        queue: wgpu::Queue,
        texture_formats_tier1: bool,
    ) -> Self {
        let limits = device.limits();
        // The host asks for every feature the adapter has (`DeviceOwner.ts`, as Babylon's `enableAllFeatures`), so
        // timings are on wherever the adapter can time passes.
        let timing = device
            .features()
            .contains(wgpu::Features::TIMESTAMP_QUERY)
            .then(|| Timing::new(&device));
        // Asked for with every other feature the adapter has: `R32Float` filters where this is set.
        let features = device.features();
        let float32_filterable = features.contains(wgpu::Features::FLOAT32_FILTERABLE);
        let lost = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&lost);
        device
            .set_device_lost_callback(move |_reason, _message| flag.store(true, Ordering::Relaxed));
        WgpuDevice {
            instance,
            adapter,
            device,
            queue,
            caps: Caps {
                timestamps: timing.is_some(),
                max_texture_size: limits.max_texture_dimension_2d,
                max_array_layers: limits.max_texture_array_layers,
                float32_filterable,
                max_texture_size_3d: limits.max_texture_dimension_3d,
                max_sampled_textures: limits.max_sampled_textures_per_shader_stage,
                max_storage_textures: limits.max_storage_textures_per_shader_stage,
                max_storage_buffers: limits.max_storage_buffers_per_shader_stage,
                texture_formats_tier1,
                rg11b10_renderable: features.contains(wgpu::Features::RG11B10UFLOAT_RENDERABLE),
                texture_compression_bc: features.contains(wgpu::Features::TEXTURE_COMPRESSION_BC),
                texture_compression_etc2: features
                    .contains(wgpu::Features::TEXTURE_COMPRESSION_ETC2),
                texture_compression_astc: features
                    .contains(wgpu::Features::TEXTURE_COMPRESSION_ASTC),
            },
            // Never 0, and never a number an earlier device had: the count only goes up.
            epoch: EPOCHS
                .fetch_add(1, Ordering::Relaxed)
                .wrapping_add(1)
                .max(1),
            lost,
            buffers: Pool::default(),
            textures: Pool::default(),
            views: Pool::default(),
            slots: ImportSlots::default(),
            samplers: Pool::default(),
            shaders: Pool::default(),
            layouts: Pool::default(),
            groups: Pool::default(),
            // what the browser says of the device, not wgpu's defaults
            group_limits: GroupLimits {
                uniform_size: limits.max_uniform_buffer_binding_size,
                storage_size: limits.max_storage_buffer_binding_size,
                uniform_alignment: u64::from(limits.min_uniform_buffer_offset_alignment),
                storage_alignment: u64::from(limits.min_storage_buffer_offset_alignment),
                float32_filterable,
            },
            buffer_most: limits.max_buffer_size,
            refused: Cell::new(None),
            pipelines: Pool::default(),
            finished: Rc::default(),
            kernels: Pool::default(),
            finished_kernels: Rc::default(),
            readbacks: Readbacks::new(),
            scopes: ScopeRing::new(),
            scope: None,
            answered: Rc::default(),
            workgroups_most: limits.max_compute_workgroups_per_dimension,
            encoders: Pool::default(),
            surfaces: Pool::default(),
            attached: None,
            timing,
        }
    }

    /// The surface on the canvas the device was attached with ([`crate::web::attach`]), until it is destroyed;
    /// `None` for a device attached without one. It is made and not configured: the host configures it
    /// ([`Device::surface_configure`]) with the size it draws at.
    pub fn attached_surface(&self) -> Option<SurfaceId> {
        self.attached
    }

    /// Makes the surface of the canvas an attach was given.
    pub(crate) fn attach_surface(&mut self, canvas: &JsValue) -> DeviceResult<()> {
        self.attached = Some(self.surface_create(canvas)?);
        Ok(())
    }

    /// Ends this device's hold on the frame of a surface without presenting anything more than the browser will.
    fn end_surface_frame(&mut self, frame: SurfaceFrame, present: bool) {
        self.views.remove(frame.view_id);
        self.textures.remove(frame.texture_id);
        if present {
            // Nothing reaches the browser here (it presents the canvas itself); wgpu marks the texture presented.
            self.queue.present(frame.texture);
        }
    }

    /// Grows the import slots to `capacity` (the host's `Capacities.import_slots` of the last `frame_begin`; 0: the
    /// default, [`crate::DEFAULT_IMPORT_SLOTS`]), so an import never allocates the list. Never shrinks it. Task B20.
    pub fn reserve_import_slots(&mut self, capacity: u32) -> DeviceResult<()> {
        self.slots
            .reserve(capacity)
            .map_err(|()| DeviceError::OutOfMemory)
    }

    /// Whether the browser has said the GPU device is lost. From then on every call that would use it is refused
    /// with [`DeviceError::Lost`], and the host attaches a new device (architecture.md section 3.4).
    pub fn is_lost(&self) -> bool {
        self.lost.load(Ordering::Relaxed)
    }

    /// The error of a call that breaks the rule `says` words ([`Device::refusal`] answers it).
    fn refuse(&self, says: &'static str) -> DeviceError {
        self.refused.set(Some(says));
        DeviceError::BadDescriptor
    }

    /// Begins a call that uses the device: what the last one was refused for is over, and on a lost device it is
    /// refused.
    fn alive(&self) -> DeviceResult<()> {
        self.refused.set(None);
        if self.is_lost() {
            Err(DeviceError::Lost)
        } else {
            Ok(())
        }
    }
}

impl Drop for WgpuDevice {
    fn drop(&mut self) {
        if let Some(timing) = &mut self.timing {
            timing.destroy();
        }
        self.readbacks.destroy();
        for buffer in self.buffers.drain() {
            buffer.destroy();
        }
        for texture in self.textures.drain() {
            if !texture.imported {
                texture.texture.destroy();
            }
        }
    }
}

/// `None` for an empty label, so the browser's own default shows.
fn label(text: &str) -> Option<&str> {
    (!text.is_empty()).then_some(text)
}

/// `$value` of `$from` as the variant of `$into` with the same name, or `$other`.
macro_rules! same_name {
    ($value:expr, $from:ident => $into:path { $($name:ident),* $(,)? }, $($rest:tt)*) => {{
        use $into as Into;
        match $value {
            $($from::$name => Into::$name,)*
            $($rest)*
        }
    }};
}

fn astc_block(block: AstcBlock) -> wgpu::AstcBlock {
    same_name!(block, AstcBlock => wgpu::AstcBlock {
        B4x4, B5x4, B5x5, B6x5, B6x6, B8x5, B8x6,
        B8x8, B10x5, B10x6, B10x8, B10x10, B12x10, B12x12,
    },)
}

fn format(format: TextureFormat) -> DeviceResult<wgpu::TextureFormat> {
    Ok(same_name!(format, TextureFormat => wgpu::TextureFormat {
        R8Unorm, Rgba8Unorm, Rgba8UnormSrgb,
        Bgra8Unorm, Bgra8UnormSrgb, R16Float,
        Rg16Float, Rgba16Float, R32Float,
        Depth16Unorm, Depth24Plus, Depth24PlusStencil8,
        Depth32Float, Rg11b10Ufloat, Rgb9e5Ufloat,
        R32Uint, Rg32Uint, Rgba16Uint,
        Rgba32Uint, Bc1RgbaUnorm, Bc1RgbaUnormSrgb,
        Bc2RgbaUnorm, Bc2RgbaUnormSrgb, Bc3RgbaUnorm,
        Bc3RgbaUnormSrgb, Bc4RUnorm, Bc4RSnorm,
        Bc5RgUnorm, Bc5RgSnorm, Bc6hRgbUfloat,
        Bc6hRgbFloat, Bc7RgbaUnorm, Bc7RgbaUnormSrgb,
        Etc2Rgb8Unorm, Etc2Rgb8UnormSrgb, Etc2Rgb8A1Unorm,
        Etc2Rgb8A1UnormSrgb, Etc2Rgba8Unorm, Etc2Rgba8UnormSrgb,
        EacR11Unorm, EacR11Snorm, EacRg11Unorm,
        EacRg11Snorm,
    },
        TextureFormat::Astc { block, srgb } => wgpu::TextureFormat::Astc {
            block: astc_block(block),
            channel: if srgb {
                wgpu::AstcChannel::UnormSrgb
            } else {
                wgpu::AstcChannel::Unorm
            },
        },
        // `TextureFormat` is non-exhaustive: a format added to the interface is refused until it is mapped here.
        _ => return Err(DeviceError::BadDescriptor),
    ))
}

/// The interface's texture uses are WebGPU's bits, and so are wgpu's for these five.
fn texture_usages(bits: u32) -> wgpu::TextureUsages {
    const KNOWN: u32 = texture_usage::COPY_SRC
        | texture_usage::COPY_DST
        | texture_usage::TEXTURE_BINDING
        | texture_usage::STORAGE_BINDING
        | texture_usage::RENDER_ATTACHMENT;
    wgpu::TextureUsages::from_bits_truncate(bits & KNOWN)
}

fn buffer_usages(bits: u32) -> wgpu::BufferUsages {
    let mut usages = wgpu::BufferUsages::empty();
    for (bit, usage) in [
        (buffer_usage::COPY_SRC, wgpu::BufferUsages::COPY_SRC),
        (buffer_usage::COPY_DST, wgpu::BufferUsages::COPY_DST),
        (buffer_usage::INDEX, wgpu::BufferUsages::INDEX),
        (buffer_usage::VERTEX, wgpu::BufferUsages::VERTEX),
        (buffer_usage::UNIFORM, wgpu::BufferUsages::UNIFORM),
        (buffer_usage::STORAGE, wgpu::BufferUsages::STORAGE),
        (buffer_usage::INDIRECT, wgpu::BufferUsages::INDIRECT),
    ] {
        if bits & bit != 0 {
            usages.insert(usage);
        }
    }
    usages
}

/// What a copy, an indirect call or a readback checks of `buffer`: its size, and its uses as the interface's bits.
fn buffer_shape(buffer: &wgpu::Buffer) -> BufferShape {
    let held = buffer.usage();
    let mut usage = 0;
    for (bit, wgpu_bit) in [
        (buffer_usage::COPY_SRC, wgpu::BufferUsages::COPY_SRC),
        (buffer_usage::COPY_DST, wgpu::BufferUsages::COPY_DST),
        (buffer_usage::INDEX, wgpu::BufferUsages::INDEX),
        (buffer_usage::VERTEX, wgpu::BufferUsages::VERTEX),
        (buffer_usage::UNIFORM, wgpu::BufferUsages::UNIFORM),
        (buffer_usage::STORAGE, wgpu::BufferUsages::STORAGE),
        (buffer_usage::INDIRECT, wgpu::BufferUsages::INDIRECT),
    ] {
        if held.contains(wgpu_bit) {
            usage |= bit;
        }
    }
    BufferShape {
        size: buffer.size(),
        usage,
    }
}

fn shader_stages(bits: u32) -> wgpu::ShaderStages {
    let mut stages = wgpu::ShaderStages::empty();
    for (bit, stage) in [
        (shader_stage::VERTEX, wgpu::ShaderStages::VERTEX),
        (shader_stage::FRAGMENT, wgpu::ShaderStages::FRAGMENT),
        (shader_stage::COMPUTE, wgpu::ShaderStages::COMPUTE),
    ] {
        if bits & bit != 0 {
            stages.insert(stage);
        }
    }
    stages
}

fn view_dimension(dimension: TextureViewDimension) -> wgpu::TextureViewDimension {
    match dimension {
        TextureViewDimension::D2 => wgpu::TextureViewDimension::D2,
        TextureViewDimension::D2Array => wgpu::TextureViewDimension::D2Array,
        TextureViewDimension::Cube => wgpu::TextureViewDimension::Cube,
        TextureViewDimension::CubeArray => wgpu::TextureViewDimension::CubeArray,
        TextureViewDimension::D3 => wgpu::TextureViewDimension::D3,
    }
}

fn aspect(aspect: TextureAspect) -> wgpu::TextureAspect {
    match aspect {
        TextureAspect::All => wgpu::TextureAspect::All,
        TextureAspect::DepthOnly => wgpu::TextureAspect::DepthOnly,
        TextureAspect::StencilOnly => wgpu::TextureAspect::StencilOnly,
    }
}

fn address(mode: AddressMode) -> wgpu::AddressMode {
    match mode {
        AddressMode::ClampToEdge => wgpu::AddressMode::ClampToEdge,
        AddressMode::Repeat => wgpu::AddressMode::Repeat,
        AddressMode::MirrorRepeat => wgpu::AddressMode::MirrorRepeat,
    }
}

fn filter(mode: FilterMode) -> wgpu::FilterMode {
    match mode {
        FilterMode::Nearest => wgpu::FilterMode::Nearest,
        FilterMode::Linear => wgpu::FilterMode::Linear,
    }
}

fn mip_filter(mode: FilterMode) -> wgpu::MipmapFilterMode {
    match mode {
        FilterMode::Nearest => wgpu::MipmapFilterMode::Nearest,
        FilterMode::Linear => wgpu::MipmapFilterMode::Linear,
    }
}

fn compare(function: CompareFunction) -> wgpu::CompareFunction {
    match function {
        CompareFunction::Never => wgpu::CompareFunction::Never,
        CompareFunction::Less => wgpu::CompareFunction::Less,
        CompareFunction::Equal => wgpu::CompareFunction::Equal,
        CompareFunction::LessEqual => wgpu::CompareFunction::LessEqual,
        CompareFunction::Greater => wgpu::CompareFunction::Greater,
        CompareFunction::NotEqual => wgpu::CompareFunction::NotEqual,
        CompareFunction::GreaterEqual => wgpu::CompareFunction::GreaterEqual,
        CompareFunction::Always => wgpu::CompareFunction::Always,
    }
}

fn binding_type(ty: BindingType) -> DeviceResult<wgpu::BindingType> {
    Ok(match ty {
        BindingType::UniformBuffer {
            dynamic_offset,
            min_size,
        } => wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Uniform,
            has_dynamic_offset: dynamic_offset,
            min_binding_size: NonZeroU64::new(min_size),
        },
        BindingType::StorageBuffer {
            read_only,
            dynamic_offset,
            min_size,
        } => wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Storage { read_only },
            has_dynamic_offset: dynamic_offset,
            min_binding_size: NonZeroU64::new(min_size),
        },
        BindingType::Sampler(kind) => wgpu::BindingType::Sampler(match kind {
            SamplerBinding::Filtering => wgpu::SamplerBindingType::Filtering,
            SamplerBinding::NonFiltering => wgpu::SamplerBindingType::NonFiltering,
            SamplerBinding::Comparison => wgpu::SamplerBindingType::Comparison,
        }),
        BindingType::Texture {
            sample,
            dimension,
            multisampled,
        } => wgpu::BindingType::Texture {
            sample_type: match sample {
                TextureSampleType::Float { filterable } => {
                    wgpu::TextureSampleType::Float { filterable }
                }
                TextureSampleType::Depth => wgpu::TextureSampleType::Depth,
                TextureSampleType::Uint => wgpu::TextureSampleType::Uint,
                TextureSampleType::Sint => wgpu::TextureSampleType::Sint,
            },
            view_dimension: view_dimension(dimension),
            multisampled,
        },
        BindingType::StorageTexture {
            format: stored,
            dimension,
        } => wgpu::BindingType::StorageTexture {
            access: wgpu::StorageTextureAccess::WriteOnly,
            format: format(stored)?,
            view_dimension: view_dimension(dimension),
        },
    })
}

fn vertex_format(format: VertexFormat) -> wgpu::VertexFormat {
    match format {
        VertexFormat::Float32 => wgpu::VertexFormat::Float32,
        VertexFormat::Float32x2 => wgpu::VertexFormat::Float32x2,
        VertexFormat::Float32x3 => wgpu::VertexFormat::Float32x3,
        VertexFormat::Float32x4 => wgpu::VertexFormat::Float32x4,
        VertexFormat::Uint32 => wgpu::VertexFormat::Uint32,
        VertexFormat::Uint16x2 => wgpu::VertexFormat::Uint16x2,
        VertexFormat::Uint16x4 => wgpu::VertexFormat::Uint16x4,
        VertexFormat::Unorm8x4 => wgpu::VertexFormat::Unorm8x4,
        VertexFormat::Snorm16x4 => wgpu::VertexFormat::Snorm16x4,
    }
}

fn blend_factor(factor: BlendFactor) -> wgpu::BlendFactor {
    match factor {
        BlendFactor::Zero => wgpu::BlendFactor::Zero,
        BlendFactor::One => wgpu::BlendFactor::One,
        BlendFactor::Dst => wgpu::BlendFactor::Dst,
        BlendFactor::SrcAlpha => wgpu::BlendFactor::SrcAlpha,
        BlendFactor::OneMinusSrcAlpha => wgpu::BlendFactor::OneMinusSrcAlpha,
        BlendFactor::DstAlpha => wgpu::BlendFactor::DstAlpha,
        BlendFactor::OneMinusDstAlpha => wgpu::BlendFactor::OneMinusDstAlpha,
    }
}

fn blend(blend: Blend) -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent {
            src_factor: blend_factor(blend.color_src),
            dst_factor: blend_factor(blend.color_dst),
            operation: wgpu::BlendOperation::Add,
        },
        alpha: wgpu::BlendComponent {
            src_factor: blend_factor(blend.alpha_src),
            dst_factor: blend_factor(blend.alpha_dst),
            operation: wgpu::BlendOperation::Add,
        },
    }
}

fn store(store: bool) -> wgpu::StoreOp {
    if store {
        wgpu::StoreOp::Store
    } else {
        wgpu::StoreOp::Discard
    }
}

/// What a surface can be made on: `value` as wgpu's target, when it is an `OffscreenCanvas` or an
/// `HTMLCanvasElement`. A worker has no `HTMLCanvasElement` at all, which the check takes as "is not one".
pub(crate) fn canvas_target(value: &JsValue) -> Option<wgpu::SurfaceTarget<'static>> {
    if let Some(canvas) = value.dyn_ref::<web_sys::OffscreenCanvas>() {
        return Some(wgpu::SurfaceTarget::OffscreenCanvas(canvas.clone()));
    }
    value
        .dyn_ref::<web_sys::HtmlCanvasElement>()
        .map(|canvas| wgpu::SurfaceTarget::Canvas(canvas.clone()))
}

/// A property of a `GPUTexture` that wgpu's bindings give as an enum this crate can't name: its text.
fn text_of(texture: &JsValue, property: &str) -> Option<String> {
    js_sys::Reflect::get(texture, &JsValue::from_str(property))
        .ok()?
        .as_string()
}

/// What a copy checks of `texture` ([`TextureCopy::extent`]), read from the texture itself (an imported one
/// included).
fn copy_target(texture: &Texture) -> CopyTarget {
    let held = &texture.texture;
    CopyTarget {
        format: texture.format,
        width: held.width(),
        height: held.height(),
        layers: held.depth_or_array_layers(),
        mips: held.mip_level_count(),
        samples: held.sample_count(),
        // WebGPU's `GPUTextureUsage` bits, which wgpu's are
        usage: held.usage().bits(),
        dimension: match held.dimension() {
            wgpu::TextureDimension::D3 => TextureDimension::D3,
            // a 1D texture is none the interface makes; it is no `D2` either, and `extent` refuses it
            wgpu::TextureDimension::D1 => TextureDimension::D3,
            wgpu::TextureDimension::D2 => TextureDimension::D2,
        },
    }
}

/// One end of a copy: level `mip` of `texture` from `origin`, every aspect (what WebGPU asks of a depth format's copy).
fn copy_end(
    texture: &Texture,
    mip: u32,
    [x, y, z]: [u32; 3],
) -> wgpu::TexelCopyTextureInfo<'_> {
    wgpu::TexelCopyTextureInfo {
        texture: &texture.texture,
        mip_level: mip,
        origin: wgpu::Origin3d { x, y, z },
        aspect: wgpu::TextureAspect::All,
    }
}

/// The view `id` names, if it and the texture it shows are alive, with that texture.
fn live_view<'a>(
    views: &'a Pool<View>,
    textures: &'a Pool<Texture>,
    id: TextureViewId,
) -> DeviceResult<(&'a wgpu::TextureView, &'a Texture)> {
    let view = views.get(id.0).ok_or(DeviceError::BadHandle)?;
    let texture = textures.get(view.texture).ok_or(DeviceError::BadHandle)?;
    Ok((&view.view, texture))
}

impl WgpuDevice {
    /// Whether every id `command` names can be used in a pass, and every range it gives is inside its buffer.
    fn check(&self, command: &PassCommand, dynamic_offsets: &[u32]) -> DeviceResult<()> {
        match *command {
            PassCommand::SetPipeline(pipeline) => match self.pipelines.get(pipeline.0) {
                Some(Pipeline::Ready(..)) => Ok(()),
                _ => Err(DeviceError::BadHandle),
            },
            PassCommand::SetBindGroup {
                group,
                offset_first,
                offset_count,
                ..
            } => self.check_group(group, offset_first, offset_count, dynamic_offsets),
            PassCommand::SetVertexBuffer {
                buffer,
                offset,
                size,
                ..
            }
            | PassCommand::SetIndexBuffer {
                buffer,
                offset,
                size,
                ..
            } => {
                let buffer = self.buffers.get(buffer.0).ok_or(DeviceError::BadHandle)?;
                checks::buffer_range(buffer.size(), offset, size)
                    .map(|_| ())
                    .ok_or(DeviceError::BadDescriptor)
            }
            PassCommand::DrawIndirect { buffer, offset } => {
                self.check_indirect(buffer, offset, DRAW_INDIRECT_BYTES)
            }
            PassCommand::DrawIndexedIndirect { buffer, offset } => {
                self.check_indirect(buffer, offset, DRAW_INDEXED_INDIRECT_BYTES)
            }
            PassCommand::SetViewport { .. }
            | PassCommand::SetScissor { .. }
            | PassCommand::Draw { .. }
            | PassCommand::DrawIndexed { .. } => Ok(()),
        }
    }

    /// Whether an indirect call can read `bytes` of arguments at `offset` of `buffer`.
    fn check_indirect(&self, buffer: BufferId, offset: u64, bytes: u64) -> DeviceResult<()> {
        let buffer = self.buffers.get(buffer.0).ok_or(DeviceError::BadHandle)?;
        indirect_check(&buffer_shape(buffer), offset, bytes)
    }

    /// Whether bind group `group` can be set with `offset_count` dynamic offsets from `offset_first`.
    fn check_group(
        &self,
        group: BindGroupId,
        offset_first: u32,
        offset_count: u32,
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        let group = self.groups.get(group.0).ok_or(DeviceError::BadHandle)?;
        for &view in &group.views {
            live_view(&self.views, &self.textures, TextureViewId(view))?;
        }
        for &buffer in &group.buffers {
            self.buffers.get(buffer).ok_or(DeviceError::BadHandle)?;
        }
        checks::dynamic_offsets(offset_first, offset_count, dynamic_offsets.len())
            .map(|_| ())
            .ok_or(DeviceError::BadDescriptor)
    }

    /// Whether every id `command` names can be used in a compute pass, and every range it gives is inside its
    /// buffer.
    fn check_compute(&self, command: &ComputeCommand, dynamic_offsets: &[u32]) -> DeviceResult<()> {
        match *command {
            ComputeCommand::SetPipeline(pipeline) => match self.kernels.get(pipeline.0) {
                Some(Kernel::Ready(_)) => Ok(()),
                _ => Err(DeviceError::BadHandle),
            },
            ComputeCommand::SetBindGroup {
                group,
                offset_first,
                offset_count,
                ..
            } => self.check_group(group, offset_first, offset_count, dynamic_offsets),
            ComputeCommand::Dispatch { x, y, z } => {
                if checks::dispatch_fits([x, y, z], self.workgroups_most) {
                    Ok(())
                } else {
                    Err(DeviceError::BadDescriptor)
                }
            }
            ComputeCommand::DispatchIndirect { buffer, offset } => {
                self.check_indirect(buffer, offset, DISPATCH_INDIRECT_BYTES)
            }
        }
    }
}

impl Device for WgpuDevice {
    fn caps(&self) -> Caps {
        self.caps
    }

    fn epoch(&self) -> u32 {
        self.epoch
    }

    /// The rule a buffer, a texture, a view, a bind-group layout, a bind group or a copy of a region broke: the calls
    /// this device says more of than their error.
    fn refusal(&self) -> Option<&'static str> {
        self.refused.get()
    }

    fn poll(&mut self) {
        // wgpu's own poll does nothing on the web: the browser runs the device. What has finished is in the inbox.
        let finished = core::mem::take(&mut *self.finished.borrow_mut());
        for (id, result) in finished {
            // A pipeline destroyed while it was being made has no entry to fill.
            if let Some(pipeline) = self.pipelines.get_mut(id) {
                *pipeline = match result {
                    Ok((made, strip)) => Pipeline::Ready(made, strip),
                    Err(message) => Pipeline::Failed(message),
                };
            }
        }
        let finished = core::mem::take(&mut *self.finished_kernels.borrow_mut());
        for (id, result) in finished {
            if let Some(kernel) = self.kernels.get_mut(id) {
                *kernel = match result {
                    Ok(made) => Kernel::Ready(made),
                    Err(message) => Kernel::Failed(message),
                };
            }
        }
        if let Some(timing) = &mut self.timing {
            timing.poll();
        }
        self.readbacks.poll();
        // (drained in place: the inbox keeps its room, so frames that hand meshes over make no list each)
        for (scope, made) in self.answered.borrow_mut().drain(..) {
            self.scopes.answered(scope, made);
        }
    }

    /// `pushErrorScope("out-of-memory")`: any other error stays the device owner's to count.
    fn scope_open(&mut self) -> DeviceResult<ScopeId> {
        self.alive()?;
        if self.scope.is_some() {
            return Err(DeviceError::BadDescriptor);
        }
        let id = self.scopes.open().ok_or(DeviceError::OutOfMemory)?;
        let guard = self.device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        self.scope = Some((id, guard));
        Ok(id)
    }

    /// `popErrorScope`, whose promise puts the browser's answer in the inbox. (One rejected, of a device that is lost,
    /// is no error to wgpu: the scope is dropped with the device all the same.)
    fn scope_close(&mut self) {
        let Some((id, guard)) = self.scope.take() else {
            return;
        };
        let error = guard.pop();
        let answered = Rc::clone(&self.answered);
        wasm_bindgen_futures::spawn_local(async move {
            let made = error.await.is_none();
            answered.borrow_mut().push((id, made));
        });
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
        self.alive()?;
        // the browser would answer a buffer all the same, and drop each submit that uses it
        if let Some(rule) = checks::buffer_refusal(desc.size, desc.usage, self.buffer_most) {
            return Err(self.refuse(rule));
        }
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: label(desc.label),
            size: desc.size,
            usage: buffer_usages(desc.usage),
            mapped_at_creation: false,
        });
        match self.buffers.insert(buffer) {
            Some(id) => Ok(BufferId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn buffer_write(&mut self, buffer: BufferId, offset: u64, data: &[u8]) -> DeviceResult<()> {
        self.alive()?;
        let buffer = self.buffers.get(buffer.0).ok_or(DeviceError::BadHandle)?;
        if !checks::buffer_write_fits(buffer.size(), offset, data.len()) {
            return Err(DeviceError::BadDescriptor);
        }
        self.queue.write_buffer(buffer, offset, data);
        Ok(())
    }

    fn buffer_destroy(&mut self, buffer: BufferId) {
        if let Some(held) = self.buffers.remove(buffer.0) {
            held.destroy();
            self.readbacks.source_destroyed(buffer);
        }
    }

    fn texture_create(&mut self, desc: &TextureDesc<'_>) -> DeviceResult<TextureId> {
        self.alive()?;
        // the browser would answer an invalid texture all the same, and throw at a format whose feature it has not
        texture_check(desc, &self.caps).map_err(|rule| self.refuse(rule.says()))?;
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: label(desc.label),
            size: wgpu::Extent3d {
                width: desc.width,
                height: desc.height,
                depth_or_array_layers: desc.depth_or_layers,
            },
            mip_level_count: desc.mip_levels,
            sample_count: desc.samples.max(1),
            dimension: match desc.dimension {
                TextureDimension::D2 => wgpu::TextureDimension::D2,
                TextureDimension::D3 => wgpu::TextureDimension::D3,
            },
            format: format(desc.format)?,
            usage: texture_usages(desc.usage),
            view_formats: &[],
            texture_binding_view_dimension: None,
        });
        let entry = Texture {
            texture,
            format: desc.format,
            imported: false,
            slot: NO_SLOT,
        };
        match self.textures.insert(entry) {
            Some(id) => Ok(TextureId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn texture_write(
        &mut self,
        texture: TextureId,
        write: &TextureWrite,
        data: &[u8],
    ) -> DeviceResult<()> {
        self.alive()?;
        let texture = self.textures.get(texture.0).ok_or(DeviceError::BadHandle)?;
        if !checks::texture_region_fits(&copy_target(texture), write)
            || !checks::texture_write_fits(texture.format, write, data.len())
        {
            return Err(DeviceError::BadDescriptor);
        }
        let [x, y, z] = write.origin;
        let [width, height, depth_or_array_layers] = write.size;
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture.texture,
                mip_level: write.mip,
                origin: wgpu::Origin3d { x, y, z },
                aspect: wgpu::TextureAspect::All,
            },
            data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: (write.bytes_per_row != 0).then_some(write.bytes_per_row),
                rows_per_image: (write.rows_per_image != 0).then_some(write.rows_per_image),
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers,
            },
        );
        Ok(())
    }

    fn texture_view_create(
        &mut self,
        texture: TextureId,
        desc: &TextureViewDesc<'_>,
    ) -> DeviceResult<TextureViewId> {
        self.alive()?;
        let entry = self.textures.get(texture.0).ok_or(DeviceError::BadHandle)?;
        let of = copy_target(entry);
        // the browser would answer a view all the same, and refuse the pass that draws with it
        view_check(desc, &of).map_err(|rule| self.refuse(rule.says()))?;
        let view = entry.texture.create_view(&wgpu::TextureViewDescriptor {
            label: label(desc.label),
            dimension: Some(view_dimension(desc.dimension)),
            aspect: aspect(desc.aspect),
            base_mip_level: desc.base_mip,
            mip_level_count: (desc.mip_count != 0).then_some(desc.mip_count),
            base_array_layer: desc.base_layer,
            array_layer_count: (desc.layer_count != 0).then_some(desc.layer_count),
            ..Default::default()
        });
        let entry = View {
            view,
            texture: texture.0,
            dimension: desc.dimension,
            aspect: desc.aspect,
            levels: view_levels(desc, &of),
        };
        match self.views.insert(entry) {
            Some(id) => Ok(TextureViewId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    /// `source` is a `JsValue` holding a `GPUTexture` of the attached device. What the texture is (its size,
    /// format, mip levels, samples and uses) is read from it; a `desc` gives only a label for it here.
    fn texture_import(
        &mut self,
        slot: u32,
        source: &dyn Any,
        _desc: Option<&TextureDesc<'_>>,
    ) -> DeviceResult<TextureId> {
        self.alive()?;
        if self.slots.capacity() == 0 {
            // imported into before any capacity was given: the default
            self.reserve_import_slots(0)?;
        }
        if slot >= self.slots.capacity() {
            return Err(DeviceError::BadDescriptor);
        }
        let source = source
            .downcast_ref::<JsValue>()
            .ok_or(DeviceError::BadDescriptor)?;
        // An `instanceof GPUTexture` check: anything else is refused before wgpu is given it.
        let handle = source
            .dyn_ref::<wgpu::webgpu::GpuTexture>()
            .ok_or(DeviceError::BadDescriptor)?;
        let named = text_of(source, "format")
            .as_deref()
            .and_then(checks::format_named)
            .ok_or(DeviceError::BadDescriptor)?;
        let dimension = match text_of(source, "dimension").as_deref() {
            Some("2d") => wgpu::TextureDimension::D2,
            Some("3d") => wgpu::TextureDimension::D3,
            _ => return Err(DeviceError::BadDescriptor),
        };
        let desc = wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width: handle.width(),
                height: handle.height(),
                depth_or_array_layers: handle.depth_or_array_layers(),
            },
            mip_level_count: handle.mip_level_count(),
            sample_count: handle.sample_count(),
            dimension,
            format: format(named)?,
            usage: texture_usages(handle.usage()),
            view_formats: &[],
            texture_binding_view_dimension: None,
        };
        let texture = self
            .device
            .create_texture_from_webgpu_handle(handle.clone(), &desc, None);
        let entry = Texture {
            texture,
            format: named,
            imported: true,
            slot,
        };
        let id = self
            .textures
            .insert(entry)
            .ok_or(DeviceError::OutOfMemory)?;
        // Inside the capacity, checked above.
        let held = self
            .slots
            .put(slot, id)
            .map_err(|_| DeviceError::BadDescriptor)?;
        // The texture the slot held is its maker's: only this device's hold on it ends.
        self.textures.remove(held);
        Ok(TextureId(id))
    }

    fn texture_imported(&self, slot: u32) -> Option<TextureId> {
        self.slots.get(slot).map(TextureId)
    }

    fn texture_view_destroy(&mut self, view: TextureViewId) {
        self.views.remove(view.0);
    }

    fn texture_destroy(&mut self, texture: TextureId) {
        let Some(entry) = self.textures.remove(texture.0) else {
            return;
        };
        if entry.imported {
            // Only the slot's hold on it ends (a surface's texture is in no slot).
            self.slots.clear(entry.slot, texture.0);
        } else {
            entry.texture.destroy();
        }
    }

    fn sampler_create(&mut self, desc: &SamplerDesc<'_>) -> DeviceResult<SamplerId> {
        self.alive()?;
        // The browser throws on a clamp that is not finite, and nothing of wgpu is between that throw and the module.
        if !checks::sampler_numbers_finite(desc) {
            return Err(DeviceError::BadDescriptor);
        }
        let [u, v, w] = desc.address;
        let sampler = self.device.create_sampler(&wgpu::SamplerDescriptor {
            label: label(desc.label),
            address_mode_u: address(u),
            address_mode_v: address(v),
            address_mode_w: address(w),
            mag_filter: filter(desc.mag),
            min_filter: filter(desc.min),
            mipmap_filter: mip_filter(desc.mip),
            lod_min_clamp: desc.lod_min,
            lod_max_clamp: desc.lod_max,
            compare: desc.compare.map(compare),
            anisotropy_clamp: desc.anisotropy.max(1),
            border_color: None,
        });
        match self.samplers.insert((sampler, SamplerKind::of(desc))) {
            Some(id) => Ok(SamplerId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn sampler_destroy(&mut self, sampler: SamplerId) {
        self.samplers.remove(sampler.0);
    }

    fn shader_create(&mut self, desc: &ShaderDesc<'_>) -> DeviceResult<ShaderId> {
        self.alive()?;
        // The browser compiles the text; what it finds wrong fails the pipelines made of the module.
        let shader = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: label(desc.label),
                source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(desc.wgsl)),
            });
        match self.shaders.insert(shader) {
            Some(id) => Ok(ShaderId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn shader_destroy(&mut self, shader: ShaderId) {
        self.shaders.remove(shader.0);
    }

    fn bind_group_layout_create(
        &mut self,
        desc: &BindGroupLayoutDesc<'_>,
    ) -> DeviceResult<BindGroupLayoutId> {
        self.alive()?;
        // what the shaders write, and the textures a stage sees: the browser would answer a layout all the same
        layout_check(desc.entries, &self.caps).map_err(|rule| self.refuse(rule.says()))?;
        let mut entries = Vec::with_capacity(desc.entries.len());
        for entry in desc.entries {
            entries.push(wgpu::BindGroupLayoutEntry {
                binding: entry.binding,
                visibility: shader_stages(entry.visibility),
                ty: binding_type(entry.ty)?,
                count: None,
            });
        }
        let layout = self
            .device
            .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: label(desc.label),
                entries: &entries,
            });
        let layout = Layout {
            layout,
            entries: desc.entries.to_vec(),
        };
        match self.layouts.insert(layout) {
            Some(id) => Ok(BindGroupLayoutId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn bind_group_layout_destroy(&mut self, layout: BindGroupLayoutId) {
        self.layouts.remove(layout.0);
    }

    fn bind_group_create(&mut self, desc: &BindGroupDesc<'_>) -> DeviceResult<BindGroupId> {
        self.alive()?;
        let layout = self
            .layouts
            .get(desc.layout.0)
            .ok_or(DeviceError::BadHandle)?;
        let mut entries = Vec::with_capacity(desc.entries.len());
        let mut bound = Vec::with_capacity(desc.entries.len());
        let mut views = Vec::new();
        let mut buffers = Vec::new();
        for entry in desc.entries {
            let (resource, held) = match entry.resource {
                BindingResource::Buffer {
                    buffer,
                    offset,
                    size,
                } => {
                    buffers.push(buffer.0);
                    let buffer = self.buffers.get(buffer.0).ok_or(DeviceError::BadHandle)?;
                    let shape = buffer_shape(buffer);
                    let resource = wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer,
                        offset,
                        // `None`: to the buffer's end, as a size of 0 asks.
                        size: NonZeroU64::new(size),
                    });
                    let held = Bound::Buffer {
                        usage: shape.usage,
                        whole: shape.size,
                        offset,
                        size,
                    };
                    (resource, held)
                }
                BindingResource::TextureView(id) => {
                    views.push(id.0);
                    let view = self.views.get(id.0).ok_or(DeviceError::BadHandle)?;
                    let (resource, texture) = live_view(&self.views, &self.textures, id)?;
                    let of = copy_target(texture);
                    let held = Bound::View {
                        dimension: view.dimension,
                        aspect: view.aspect,
                        texture: Some(BoundTexture {
                            format: of.format,
                            usage: of.usage,
                            samples: of.samples,
                            levels: view.levels,
                        }),
                    };
                    (wgpu::BindingResource::TextureView(resource), held)
                }
                BindingResource::Sampler(sampler) => {
                    let (sampler, kind) =
                        self.samplers.get(sampler.0).ok_or(DeviceError::BadHandle)?;
                    let held = Bound::Sampler(*kind);
                    (wgpu::BindingResource::Sampler(sampler), held)
                }
            };
            bound.push((entry.binding, held));
            entries.push(wgpu::BindGroupEntry {
                binding: entry.binding,
                resource,
            });
        }
        // the browser would answer a group all the same, and drop each submit that uses it
        group_check(&layout.entries, &bound, &self.group_limits)
            .map_err(|rule| self.refuse(rule.says()))?;
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: label(desc.label),
            layout: &layout.layout,
            entries: &entries,
        });
        let group = Group {
            group,
            views,
            buffers,
        };
        match self.groups.insert(group) {
            Some(id) => Ok(BindGroupId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn bind_group_destroy(&mut self, group: BindGroupId) {
        self.groups.remove(group.0);
    }

    fn render_pipeline_request(
        &mut self,
        desc: &RenderPipelineDesc<'_>,
    ) -> DeviceResult<PipelineId> {
        self.alive()?;
        let shader = self
            .shaders
            .get(desc.shader.0)
            .ok_or(DeviceError::BadHandle)?;
        let mut group_layouts = Vec::with_capacity(desc.layouts.len());
        for layout in desc.layouts {
            let held = self.layouts.get(layout.0).ok_or(DeviceError::BadHandle)?;
            group_layouts.push(Some(&held.layout));
        }
        // more textures than a stage may see, over all the layouts: failed by the rule's name, as the null device's is,
        // and never asked for (the browser answers an invalid pipeline layout as if it were one)
        let entries = desc.layouts.iter().filter_map(|layout| self.layouts.get(layout.0));
        let entries = entries.flat_map(|layout| &layout.entries);
        if let Err(rule) = stages_check(entries, &self.caps) {
            let id = self.pipelines.insert(Pipeline::Failed(rule.says().to_string()));
            return id.map(PipelineId).ok_or(DeviceError::OutOfMemory);
        }
        let layout = self
            .device
            .create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: label(desc.label),
                bind_group_layouts: &group_layouts,
                immediate_size: 0,
            });

        let attributes: Vec<Vec<wgpu::VertexAttribute>> = desc
            .vertex_buffers
            .iter()
            .map(|buffer| {
                buffer
                    .attributes
                    .iter()
                    .map(|attribute| wgpu::VertexAttribute {
                        format: vertex_format(attribute.format),
                        offset: u64::from(attribute.offset),
                        shader_location: attribute.location,
                    })
                    .collect()
            })
            .collect();
        let vertex_buffers: Vec<Option<wgpu::VertexBufferLayout<'_>>> = desc
            .vertex_buffers
            .iter()
            .zip(&attributes)
            .map(|(buffer, attributes)| {
                Some(wgpu::VertexBufferLayout {
                    array_stride: u64::from(buffer.stride),
                    step_mode: match buffer.step {
                        VertexStep::Vertex => wgpu::VertexStepMode::Vertex,
                        VertexStep::Instance => wgpu::VertexStepMode::Instance,
                    },
                    attributes,
                })
            })
            .collect();
        let mut targets = Vec::with_capacity(desc.color_targets.len());
        for target in desc.color_targets {
            targets.push(Some(wgpu::ColorTargetState {
                format: format(target.format)?,
                blend: target.blend.map(blend),
                write_mask: wgpu::ColorWrites::from_bits_truncate(target.write_mask),
            }));
        }
        let depth_stencil = match desc.depth {
            Some(depth) => Some(wgpu::DepthStencilState {
                format: format(depth.format)?,
                depth_write_enabled: Some(depth.write),
                depth_compare: Some(compare(depth.compare)),
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState {
                    constant: depth.bias,
                    slope_scale: depth.bias_slope_scale,
                    clamp: depth.bias_clamp,
                },
            }),
            None => None,
        };

        // The request is made here (the browser starts on it at once); the future only waits for the answer.
        let making = self
            .device
            .create_render_pipeline_async(&wgpu::RenderPipelineDescriptor {
                label: label(desc.label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: shader,
                    entry_point: Some(desc.vertex_entry),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    buffers: &vertex_buffers,
                },
                primitive: wgpu::PrimitiveState {
                    topology: match desc.topology {
                        Topology::TriangleList => wgpu::PrimitiveTopology::TriangleList,
                        Topology::TriangleStrip => wgpu::PrimitiveTopology::TriangleStrip,
                        Topology::LineList => wgpu::PrimitiveTopology::LineList,
                        Topology::PointList => wgpu::PrimitiveTopology::PointList,
                    },
                    strip_index_format: None,
                    front_face: match desc.front_face {
                        FrontFace::Ccw => wgpu::FrontFace::Ccw,
                        FrontFace::Cw => wgpu::FrontFace::Cw,
                    },
                    cull_mode: match desc.cull {
                        CullMode::None => None,
                        CullMode::Front => Some(wgpu::Face::Front),
                        CullMode::Back => Some(wgpu::Face::Back),
                    },
                    unclipped_depth: false,
                    polygon_mode: wgpu::PolygonMode::Fill,
                    conservative: false,
                },
                depth_stencil,
                multisample: wgpu::MultisampleState {
                    count: desc.samples.max(1),
                    mask: !0,
                    alpha_to_coverage_enabled: false,
                },
                fragment: desc.fragment_entry.map(|entry| wgpu::FragmentState {
                    module: shader,
                    entry_point: Some(entry),
                    compilation_options: wgpu::PipelineCompilationOptions::default(),
                    targets: &targets,
                }),
                multiview_mask: None,
                cache: None,
            });
        let id = self
            .pipelines
            .insert(Pipeline::Pending)
            .ok_or(DeviceError::OutOfMemory)?;
        let finished = Rc::clone(&self.finished);
        let strip = desc.topology == Topology::TriangleStrip;
        wasm_bindgen_futures::spawn_local(async move {
            let result = making
                .await
                .map(|made| (made, strip))
                .map_err(|error| error.to_string());
            finished.borrow_mut().push((id, result));
        });
        Ok(PipelineId(id))
    }

    fn render_pipeline_state(&self, pipeline: PipelineId) -> PipelineState {
        match self.pipelines.get(pipeline.0) {
            Some(Pipeline::Pending) => PipelineState::Pending,
            Some(Pipeline::Ready(..)) => PipelineState::Ready,
            Some(Pipeline::Failed(_)) | None => PipelineState::Failed,
        }
    }

    /// What the browser said when it rejected the pipeline.
    fn pipeline_error(&self, pipeline: PipelineId) -> Option<&str> {
        match self.pipelines.get(pipeline.0) {
            Some(Pipeline::Failed(message)) => Some(message),
            _ => None,
        }
    }

    fn render_pipeline_destroy(&mut self, pipeline: PipelineId) {
        self.pipelines.remove(pipeline.0);
    }

    fn compute_pipeline_request(
        &mut self,
        desc: &ComputePipelineDesc<'_>,
    ) -> DeviceResult<ComputePipelineId> {
        self.alive()?;
        let shader = self
            .shaders
            .get(desc.shader.0)
            .ok_or(DeviceError::BadHandle)?;
        let mut group_layouts = Vec::with_capacity(desc.layouts.len());
        for layout in desc.layouts {
            let held = self.layouts.get(layout.0).ok_or(DeviceError::BadHandle)?;
            group_layouts.push(Some(&held.layout));
        }
        // as a render pipeline's
        let entries = desc.layouts.iter().filter_map(|layout| self.layouts.get(layout.0));
        let entries = entries.flat_map(|layout| &layout.entries);
        if let Err(rule) = stages_check(entries, &self.caps) {
            let id = self.kernels.insert(Kernel::Failed(rule.says().to_string()));
            return id.map(ComputePipelineId).ok_or(DeviceError::OutOfMemory);
        }
        let layout = self
            .device
            .create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: label(desc.label),
                bind_group_layouts: &group_layouts,
                immediate_size: 0,
            });
        // The request is made here (the browser starts on it at once); the future only waits for the answer.
        let making = self
            .device
            .create_compute_pipeline_async(&wgpu::ComputePipelineDescriptor {
                label: label(desc.label),
                layout: Some(&layout),
                module: shader,
                entry_point: Some(desc.entry),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                cache: None,
            });
        let id = self
            .kernels
            .insert(Kernel::Pending)
            .ok_or(DeviceError::OutOfMemory)?;
        let finished = Rc::clone(&self.finished_kernels);
        wasm_bindgen_futures::spawn_local(async move {
            let result = making.await.map_err(|error| error.to_string());
            finished.borrow_mut().push((id, result));
        });
        Ok(ComputePipelineId(id))
    }

    fn compute_pipeline_state(&self, pipeline: ComputePipelineId) -> PipelineState {
        match self.kernels.get(pipeline.0) {
            Some(Kernel::Pending) => PipelineState::Pending,
            Some(Kernel::Ready(_)) => PipelineState::Ready,
            Some(Kernel::Failed(_)) | None => PipelineState::Failed,
        }
    }

    /// What the browser said when it rejected the compute pipeline.
    fn compute_pipeline_error(&self, pipeline: ComputePipelineId) -> Option<&str> {
        match self.kernels.get(pipeline.0) {
            Some(Kernel::Failed(message)) => Some(message),
            _ => None,
        }
    }

    fn compute_pipeline_destroy(&mut self, pipeline: ComputePipelineId) {
        self.kernels.remove(pipeline.0);
    }

    fn encoder_begin(&mut self, text: &str) -> DeviceResult<EncoderId> {
        self.alive()?;
        let encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: label(text) });
        match self.encoders.insert(encoder) {
            Some(id) => Ok(EncoderId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    fn render_pass(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.render_pass_resolved(encoder, desc, &[], commands, dynamic_offsets)
    }

    /// Each resolve is checked first ([`render_device::resolve_check`], on the textures' formats, sample counts and
    /// level-0 sizes), so the browser never sees a resolve it would refuse.
    fn render_pass_resolved(
        &mut self,
        encoder: EncoderId,
        desc: &RenderPassDesc<'_>,
        resolve: &[TextureViewId],
        commands: &[PassCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.alive()?;
        // Everything is checked before the pass begins: a refused pass records nothing.
        if desc.color.len() > COLOR_TARGETS || resolve.len() > desc.color.len() {
            return Err(DeviceError::BadDescriptor);
        }
        if !checks::pass_numbers_finite(desc, commands) {
            return Err(DeviceError::BadDescriptor);
        }
        for command in commands {
            self.check(command, dynamic_offsets)?;
        }
        let strip =
            |id: PipelineId| matches!(self.pipelines.get(id.0), Some(Pipeline::Ready(_, true)));
        if checks::draws_an_indexed_strip(commands, strip) {
            return Err(DeviceError::BadDescriptor);
        }
        let shape = |texture: &Texture| render_device::ResolveShape {
            format: texture.format,
            samples: texture.texture.sample_count(),
            size: [texture.texture.width(), texture.texture.height()],
        };
        for (target, &into) in desc.color.iter().zip(resolve) {
            if into.is_null() {
                continue;
            }
            let (_, from) = live_view(&self.views, &self.textures, target.view)?;
            let (_, into) = live_view(&self.views, &self.textures, into)?;
            render_device::resolve_check(&shape(from), &shape(into))?;
        }
        let mut color: [Option<wgpu::RenderPassColorAttachment<'_>>; COLOR_TARGETS] =
            Default::default();
        for (at, (attachment, target)) in color.iter_mut().zip(desc.color).enumerate() {
            let (view, _) = live_view(&self.views, &self.textures, target.view)?;
            let resolve_target = match resolve.get(at) {
                Some(&into) if !into.is_null() => {
                    Some(live_view(&self.views, &self.textures, into)?.0)
                }
                _ => None,
            };
            *attachment = Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target,
                ops: wgpu::Operations {
                    load: match target.load {
                        ColorLoad::Load => wgpu::LoadOp::Load,
                        ColorLoad::Clear([r, g, b, a]) => {
                            wgpu::LoadOp::Clear(wgpu::Color { r, g, b, a })
                        }
                    },
                    store: store(target.store),
                },
            });
        }
        let depth_stencil_attachment = match desc.depth {
            Some(target) => {
                let (view, texture) = live_view(&self.views, &self.textures, target.view)?;
                Some(wgpu::RenderPassDepthStencilAttachment {
                    view,
                    depth_ops: Some(wgpu::Operations {
                        load: match target.load {
                            DepthLoad::Load => wgpu::LoadOp::Load,
                            DepthLoad::Clear(depth) => wgpu::LoadOp::Clear(depth),
                        },
                        store: store(target.store),
                    }),
                    // WebGPU wants the stencil part of a target that has one spoken for: the pass keeps it.
                    stencil_ops: checks::has_stencil(texture.format).then_some(wgpu::Operations {
                        load: wgpu::LoadOp::Load,
                        store: wgpu::StoreOp::Store,
                    }),
                })
            }
            None => None,
        };
        let encoder = self
            .encoders
            .get_mut(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        // Asked for last, so a refused pass takes no query. Without room (every slot still being read back, or the
        // frame's share of timed passes used) the pass is drawn untimed.
        let timestamp_writes = match (desc.timestamp, &mut self.timing) {
            (Some(tag), Some(timing)) => {
                timing
                    .ring
                    .begin_pass(tag)
                    .map(|(slot, query)| wgpu::RenderPassTimestampWrites {
                        query_set: &timing.slots[slot].set,
                        beginning_of_pass_write_index: Some(query),
                        end_of_pass_write_index: Some(query + 1),
                    })
            }
            _ => None,
        };

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: label(desc.label),
            color_attachments: &color[..desc.color.len()],
            depth_stencil_attachment,
            timestamp_writes,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        // `check` passed every command, so each lookup below finds what it names.
        for command in commands {
            match *command {
                PassCommand::SetPipeline(pipeline) => {
                    if let Some(Pipeline::Ready(pipeline, _)) = self.pipelines.get(pipeline.0) {
                        pass.set_pipeline(pipeline);
                    }
                }
                PassCommand::SetBindGroup {
                    index,
                    group,
                    offset_first,
                    offset_count,
                } => {
                    let first = offset_first as usize;
                    let offsets = &dynamic_offsets[first..first + offset_count as usize];
                    let group = self.groups.get(group.0).map(|held| &held.group);
                    pass.set_bind_group(index, group, offsets);
                }
                PassCommand::SetVertexBuffer {
                    slot,
                    buffer,
                    offset,
                    size,
                } => {
                    if let Some(buffer) = self.buffers.get(buffer.0) {
                        if let Some((offset, size)) =
                            checks::buffer_range(buffer.size(), offset, size)
                        {
                            pass.set_vertex_buffer(slot, buffer.slice(offset..offset + size));
                        }
                    }
                }
                PassCommand::SetIndexBuffer {
                    buffer,
                    format,
                    offset,
                    size,
                } => {
                    if let Some(buffer) = self.buffers.get(buffer.0) {
                        if let Some((offset, size)) =
                            checks::buffer_range(buffer.size(), offset, size)
                        {
                            pass.set_index_buffer(
                                buffer.slice(offset..offset + size),
                                match format {
                                    IndexFormat::Uint16 => wgpu::IndexFormat::Uint16,
                                    IndexFormat::Uint32 => wgpu::IndexFormat::Uint32,
                                },
                            );
                        }
                    }
                }
                PassCommand::SetViewport {
                    x,
                    y,
                    width,
                    height,
                    min_depth,
                    max_depth,
                } => pass.set_viewport(x, y, width, height, min_depth, max_depth),
                PassCommand::SetScissor {
                    x,
                    y,
                    width,
                    height,
                } => pass.set_scissor_rect(x, y, width, height),
                PassCommand::Draw {
                    first_vertex,
                    vertex_count,
                    first_instance,
                    instance_count,
                } => pass.draw(
                    first_vertex..first_vertex.saturating_add(vertex_count),
                    first_instance..first_instance.saturating_add(instance_count),
                ),
                PassCommand::DrawIndexed {
                    first_index,
                    index_count,
                    base_vertex,
                    first_instance,
                    instance_count,
                } => pass.draw_indexed(
                    first_index..first_index.saturating_add(index_count),
                    base_vertex,
                    first_instance..first_instance.saturating_add(instance_count),
                ),
                PassCommand::DrawIndirect { buffer, offset } => {
                    if let Some(buffer) = self.buffers.get(buffer.0) {
                        pass.draw_indirect(buffer, offset);
                    }
                }
                PassCommand::DrawIndexedIndirect { buffer, offset } => {
                    if let Some(buffer) = self.buffers.get(buffer.0) {
                        pass.draw_indexed_indirect(buffer, offset);
                    }
                }
            }
        }
        Ok(())
    }

    /// Checked whole first ([`Self::check_compute`]), so the browser never sees a pass this device would refuse.
    fn compute_pass(
        &mut self,
        encoder: EncoderId,
        desc: &ComputePassDesc<'_>,
        commands: &[ComputeCommand],
        dynamic_offsets: &[u32],
    ) -> DeviceResult<()> {
        self.alive()?;
        for command in commands {
            self.check_compute(command, dynamic_offsets)?;
        }
        let encoder = self
            .encoders
            .get_mut(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        // Asked for last, so a refused pass takes no query (as a render pass's).
        let timestamp_writes = match (desc.timestamp, &mut self.timing) {
            (Some(tag), Some(timing)) => {
                timing
                    .ring
                    .begin_pass(tag)
                    .map(|(slot, query)| wgpu::ComputePassTimestampWrites {
                        query_set: &timing.slots[slot].set,
                        beginning_of_pass_write_index: Some(query),
                        end_of_pass_write_index: Some(query + 1),
                    })
            }
            _ => None,
        };
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: label(desc.label),
            timestamp_writes,
        });
        // `check_compute` passed every command, so each lookup below finds what it names.
        for command in commands {
            match *command {
                ComputeCommand::SetPipeline(pipeline) => {
                    if let Some(Kernel::Ready(pipeline)) = self.kernels.get(pipeline.0) {
                        pass.set_pipeline(pipeline);
                    }
                }
                ComputeCommand::SetBindGroup {
                    index,
                    group,
                    offset_first,
                    offset_count,
                } => {
                    let first = offset_first as usize;
                    let offsets = &dynamic_offsets[first..first + offset_count as usize];
                    let group = self.groups.get(group.0).map(|held| &held.group);
                    pass.set_bind_group(index, group, offsets);
                }
                ComputeCommand::Dispatch { x, y, z } => pass.dispatch_workgroups(x, y, z),
                ComputeCommand::DispatchIndirect { buffer, offset } => {
                    if let Some(buffer) = self.buffers.get(buffer.0) {
                        pass.dispatch_workgroups_indirect(buffer, offset);
                    }
                }
            }
        }
        Ok(())
    }

    /// `copyBufferToBuffer`: checked first ([`BufferCopy::check`]), so the browser never sees a copy it would
    /// refuse.
    fn buffer_copy(&mut self, encoder: EncoderId, copy: &BufferCopy) -> DeviceResult<()> {
        self.alive()?;
        let source = self
            .buffers
            .get(copy.source.0)
            .ok_or(DeviceError::BadHandle)?;
        let destination = self
            .buffers
            .get(copy.destination.0)
            .ok_or(DeviceError::BadHandle)?;
        copy.check(&buffer_shape(source), &buffer_shape(destination))?;
        let encoder = self
            .encoders
            .get_mut(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        encoder.copy_buffer_to_buffer(
            source,
            copy.source_offset,
            destination,
            copy.destination_offset,
            copy.size,
        );
        Ok(())
    }

    /// Copies the range into a staging buffer of this device's on `encoder`; the staging buffer is mapped once the
    /// encoder is submitted (`readback.rs`).
    fn readback_request(
        &mut self,
        encoder: EncoderId,
        desc: &ReadbackDesc,
    ) -> DeviceResult<ReadbackId> {
        self.alive()?;
        let source = self
            .buffers
            .get(desc.source.0)
            .ok_or(DeviceError::BadHandle)?;
        desc.check(&buffer_shape(source))?;
        let held = self
            .encoders
            .get_mut(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        self.readbacks
            .request(&self.device, held, encoder, source, desc)
    }

    fn readback_state(&self, readback: ReadbackId) -> ReadbackState {
        self.readbacks.state(readback)
    }

    fn readback_next_in(&self, first: u32, last: u32) -> Option<Readback> {
        self.readbacks.next_in(first, last)
    }

    fn readback_take(&mut self, readback: ReadbackId, out: &mut [u8]) -> DeviceResult<usize> {
        self.refused.set(None);
        self.readbacks.take(readback, out)
    }

    fn readback_cancel(&mut self, readback: ReadbackId) {
        self.readbacks.cancel(readback);
    }

    fn readbacks_dropped(&self) -> u32 {
        self.readbacks.dropped()
    }

    /// `copyTextureToTexture` of whole levels: checked first ([`TextureCopy::extent`]), so the browser never sees a
    /// copy it would refuse. WebGPU copies a depth format only as a whole subresource, which this always is.
    fn texture_copy(&mut self, encoder: EncoderId, copy: &TextureCopy) -> DeviceResult<()> {
        self.alive()?;
        let source = self
            .textures
            .get(copy.source.0)
            .ok_or(DeviceError::BadHandle)?;
        let destination = self
            .textures
            .get(copy.destination.0)
            .ok_or(DeviceError::BadHandle)?;
        let [width, height] = copy.extent(
            &copy_target(source),
            &copy_target(destination),
            copy.source == copy.destination,
        )?;
        let encoder = self
            .encoders
            .get_mut(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        encoder.copy_texture_to_texture(
            copy_end(source, copy.source_mip, [0, 0, copy.source_layer]),
            copy_end(
                destination,
                copy.destination_mip,
                [0, 0, copy.destination_layer],
            ),
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: copy.layers,
            },
        );
        Ok(())
    }

    fn texture_copy_region(
        &mut self,
        encoder: EncoderId,
        copy: &TextureRegionCopy,
    ) -> DeviceResult<()> {
        self.alive()?;
        let end = |region: &TextureRegion| self.textures.get(region.texture.0);
        let source = end(&copy.source).ok_or(DeviceError::BadHandle)?;
        let destination = end(&copy.destination).ok_or(DeviceError::BadHandle)?;
        // the browser would drop the whole encoder at its finish
        copy.check(&copy_target(source), &copy_target(destination))
            .map_err(|rule| self.refuse(rule.says()))?;
        let encoder = self
            .encoders
            .get_mut(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        let [width, height, depth_or_array_layers] = copy.size;
        encoder.copy_texture_to_texture(
            copy_end(source, copy.source.mip, copy.source.origin),
            copy_end(destination, copy.destination.mip, copy.destination.origin),
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers,
            },
        );
        Ok(())
    }

    fn submit(&mut self, encoder: EncoderId) -> DeviceResult<()> {
        self.refused.set(None);
        let held = self
            .encoders
            .remove(encoder.0)
            .ok_or(DeviceError::BadHandle)?;
        if let Err(lost) = self.alive() {
            // Never submitted: what was asked to be read back on it never will be.
            self.readbacks.discarded(encoder);
            return Err(lost);
        }
        self.queue.submit([held.finish()]);
        // The copies into the staging buffers are queued: their maps resolve once the GPU has run them.
        self.readbacks.submitted(encoder);
        Ok(())
    }

    fn frame_end(&mut self) -> DeviceResult<()> {
        // With nothing acquired there is nothing to present: while Babylon is the host of the frame, it presents.
        let frames: Vec<SurfaceFrame> = self
            .surfaces
            .values_mut()
            .filter_map(|surface| surface.frame.take())
            .collect();
        for frame in frames {
            self.end_surface_frame(frame, true);
        }
        self.readbacks.frame_end();
        self.alive()?;
        if let Some(timing) = &mut self.timing {
            timing.end_frame(&self.device, &self.queue);
        }
        Ok(())
    }

    /// `target` is a `JsValue` holding an `OffscreenCanvas` or an `HTMLCanvasElement`. The surface is the canvas's
    /// `webgpu` context: a canvas that already has a context of another kind is refused with
    /// [`DeviceError::Unsupported`].
    fn surface_create(&mut self, target: &dyn Any) -> DeviceResult<SurfaceId> {
        self.alive()?;
        let target = target
            .downcast_ref::<JsValue>()
            .and_then(canvas_target)
            .ok_or(DeviceError::BadDescriptor)?;
        let surface = self
            .instance
            .create_surface(target)
            .map_err(|_| DeviceError::Unsupported)?;
        let entry = Surface {
            surface,
            desc: None,
            frame: None,
        };
        match self.surfaces.insert(entry) {
            Some(id) => Ok(SurfaceId(id)),
            None => Err(DeviceError::OutOfMemory),
        }
    }

    /// The browser's preferred canvas format (`navigator.gpu.getPreferredCanvasFormat()`).
    fn surface_format(&self, surface: SurfaceId) -> DeviceResult<TextureFormat> {
        self.refused.set(None);
        let held = self.surfaces.get(surface.0).ok_or(DeviceError::BadHandle)?;
        match held.surface.get_capabilities(&self.adapter).formats.first() {
            Some(wgpu::TextureFormat::Bgra8Unorm) => Ok(TextureFormat::Bgra8Unorm),
            Some(wgpu::TextureFormat::Rgba8Unorm) => Ok(TextureFormat::Rgba8Unorm),
            Some(wgpu::TextureFormat::Rgba16Float) => Ok(TextureFormat::Rgba16Float),
            _ => Err(DeviceError::Unsupported),
        }
    }

    /// Gives the canvas the size asked for and configures its context for this device. If the browser refuses the
    /// configuration all the same, the surface reports [`DeviceError::SurfaceLost`] at the next acquire.
    fn surface_configure(&mut self, surface: SurfaceId, desc: &SurfaceDesc) -> DeviceResult<()> {
        self.alive()?;
        checks::web_surface(desc, self.caps.max_texture_size)?;
        let format = format(desc.format)?;
        let held = self
            .surfaces
            .get_mut(surface.0)
            .ok_or(DeviceError::BadHandle)?;
        let given_up = held.frame.take();
        held.surface.configure(
            &self.device,
            &wgpu::SurfaceConfiguration {
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                format,
                color_space: wgpu::SurfaceColorSpace::Auto,
                width: desc.width,
                height: desc.height,
                desired_maximum_frame_latency: 2,
                present_mode: wgpu::PresentMode::Fifo,
                alpha_mode: wgpu::CompositeAlphaMode::Opaque,
                view_formats: Vec::new(),
            },
        );
        held.desc = Some(*desc);
        if let Some(frame) = given_up {
            self.end_surface_frame(frame, false);
        }
        Ok(())
    }

    fn surface_acquire(&mut self, surface: SurfaceId) -> DeviceResult<TextureViewId> {
        self.alive()?;
        let held = self
            .surfaces
            .get_mut(surface.0)
            .ok_or(DeviceError::BadHandle)?;
        let desc = held.desc.ok_or(DeviceError::BadHandle)?;
        if let Some(frame) = &held.frame {
            return Ok(TextureViewId(frame.view_id));
        }
        let texture = match held.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(texture)
            | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => texture,
            wgpu::CurrentSurfaceTexture::Timeout | wgpu::CurrentSurfaceTexture::Occluded => {
                return Err(DeviceError::NoFrame)
            }
            wgpu::CurrentSurfaceTexture::Outdated => return Err(DeviceError::SurfaceOutdated),
            wgpu::CurrentSurfaceTexture::Lost => return Err(DeviceError::SurfaceLost),
            wgpu::CurrentSurfaceTexture::Validation => return Err(DeviceError::BadDescriptor),
        };
        let view = texture
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let entry = Texture {
            texture: texture.texture.clone(),
            format: desc.format,
            imported: true,
            slot: NO_SLOT,
        };
        let texture_id = self
            .textures
            .insert(entry)
            .ok_or(DeviceError::OutOfMemory)?;
        let entry = View {
            view,
            texture: texture_id,
            dimension: TextureViewDimension::D2,
            aspect: TextureAspect::All,
            levels: 1,
        };
        let Some(view_id) = self.views.insert(entry) else {
            self.textures.remove(texture_id);
            return Err(DeviceError::OutOfMemory);
        };
        held.frame = Some(SurfaceFrame {
            texture,
            texture_id,
            view_id,
        });
        Ok(TextureViewId(view_id))
    }

    fn surface_destroy(&mut self, surface: SurfaceId) {
        let Some(held) = self.surfaces.remove(surface.0) else {
            return;
        };
        if self.attached == Some(surface) {
            self.attached = None;
        }
        if let Some(frame) = held.frame {
            self.end_surface_frame(frame, false);
        }
    }

    /// The timings read back so far ([`Timing`]); 0 on a device without `timestamp-query`. A frame's timings
    /// arrive at a [`Device::poll`] one to a few frames after its [`Device::frame_end`].
    fn timestamps_take(&mut self, out: &mut [Timestamp]) -> usize {
        match &mut self.timing {
            Some(timing) => timing.ring.take(out),
            None => 0,
        }
    }
}
