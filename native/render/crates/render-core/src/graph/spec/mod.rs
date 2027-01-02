//! Passes as data (task D8a; `api-and-models.md` section 2.2 and ruling R20, `architecture.md` section 10): a compute
//! kernel or a full-screen draw declared once as a [`PassSpec`] (what it makes, what it binds, its targets, its
//! steps and how each is sized, what it reads back), and run by [`SpecRun`] on the device's compute seam (CM3's seam
//! S0b: `Device::compute_pass`, buffers as graph resources, `Device::readback_*`). A kernel's file holds its spec and
//! its WGSL; it never makes a layout, a bind group, a pipeline description or a command list.
//!
//! # What a spec says, and which kernel needs it
//!
//! The shapes come from the kernels the core frame runs through it (the kinds' headers in `passes/kinds/`, and the
//! TypeScript kernels they replace):
//!
//! | In the spec | Needed by |
//! |---|---|
//! | Several [`Step`]s of one module, each an entry point with its own size | the depth pyramid (a copy and eight reductions, `visibility/gpuCulling.ts`), the instance cull (`clear`, `main`, `spread`) |
//! | [`Dispatch::Fixed`], [`Dispatch::Count`], [`Dispatch::Size`] | pyramid levels (fixed), instance and cluster counts (a count a frame), a view's pixels |
//! | [`Dispatch::Indirect`], with a stride a repetition | cluster culling: the sizes an earlier pass wrote, one record a view |
//! | Storage buffers read, written, read and written; uniform blocks; a sampled texture, the depth's among them | every kernel; the pyramid samples the depth |
//! | A step a repetition, a dynamic offset a repetition ([`Binding::stride`]), the repetition's own graph view ([`Source::GraphOfView`]) | ruling R112: one pass whatever the view count, a dispatch a view inside it |
//! | [`Source::Given`] | skinning: a mesh's joint and weight streams and the palette are not graph resources; lighting's kernels: an environment's cube, an atlas ([`SpecRun::setup_given`]) |
//! | [`Bind::StorageTexture`], a part of a texture ([`Binding::part`]) | froxels (a volume written a frame), screen-space light (a 2D array), a colour table, a chain's next level |
//! | History and persistent buffers ([`Create`], [`Source::Before`]) | the cull reads the pyramid of the frame before |
//! | Many specs in one pass ([`ChainSpec`]) | the virtual shadow maps' kernels, the field's merge, many lights, global illumination |
//! | [`Readback`], at most a few on their way | cluster and cull counters, a frame or more late |
//! | [`Work::Fullscreen`] with [`Target`]s | post effects and resolves; a draw that reads what a kernel wrote |
//!
//! Not here: a storage texture read (WebGPU's core has none: a kernel samples what it reads), one the graph does not
//! own, and a part of a texture that moves with the repetition (every repetition binds the same level and layers; a
//! chain is a spec a level, or work outside the graph).
//!
//! # A spec's graph passes
//!
//! At most three, whatever the view count (R112): its uploads ([`PassSpec::uploads`]; the graph lets no pass write a
//! buffer from memory and read it), its work, and its readbacks (a readback is of what an earlier pass wrote). All
//! three carry the spec's name. [`PassSpec::passes`] is the count a kind adds to its `passes_wanted`.
//!
//! # Pipelines
//!
//! A step is one pipeline: key [`PassSpec::first_key`] + its index in the kind's own range ([`PassSpec::keys`]), all
//! of one module (the spec's text, with [`FULLSCREEN_VERTEX`] before it for a full-screen spec). The kind forwards
//! its `pipeline_*` methods to the spec ([`PassSpec::module_text`], [`PassSpec::label`], [`PassSpec::is_compute`])
//! and to the run ([`SpecRun::describe_compute`], [`SpecRun::describe`]), which holds the layout.
//!
//! # Dynamic offsets, as a GPU checks them
//!
//! A binding with a stride ([`Binding::each`]) is bound once with a dynamic offset a repetition. WebGPU refuses a
//! `setBindGroup` whose dynamic offset is not a multiple of the device's `minUniformBufferOffsetAlignment` (a uniform
//! block) or `minStorageBufferOffsetAlignment` (a storage buffer), or whose offset plus the binding's size passes the
//! buffer's end, and a refused command loses the frame's whole command buffer. So:
//!
//! - **a stride that is not a multiple of [`DYNAMIC_OFFSET_ALIGNMENT`] is refused when declared**
//!   ([`PassSpec::check`]: [`Refusal::Unaligned`], naming the pass, the binding and the alignment), as any spec that
//!   is not valid: it declares nothing and its `setup` answers `BadArgument`. 256 is both limits' WebGPU default and
//!   the largest value the specification lets a device state for either, so a stride that is a multiple of it is
//!   valid on every device. The number is the device seam's (`render_device::DYNAMIC_OFFSET_ALIGNMENT`, beside
//!   `DISPATCH_GROUPS_MOST`: `render_device::Caps` holds neither limit), and the null device checks offsets by it.
//! - **more storage buffers than the spec says it needs is refused when declared** ([`Refusal::Storage`], naming the
//!   pass and both counts): [`PassSpec::storage_most`], [`STAGE_STORAGE_MOST`] unless the spec states more. WebGPU
//!   guarantees that many a shader stage; the host makes the device with its adapter's limits, which are higher on
//!   every desktop GPU.
//! - **more storage textures than every device has** ([`STAGE_STORAGE_TEXTURES_MOST`]) **is refused when declared**
//!   ([`Refusal::StorageTextures`]) for the same reason, and a storage texture no layout holds (a format shaders cannot
//!   write, a cube) by its binding ([`Refusal::StorageTexture`]).
//! - **a spec that needs more than the device has is refused on that device** (ruling R171; [`PassSpec::check_on`],
//!   [`Refusal::Lacks`], naming the pass and what is missing): storage buffers past
//!   `Caps::max_storage_buffers`, sampled textures past `Caps::max_sampled_textures`, an `r8unorm` storage texture
//!   without `Caps::texture_formats_tier1`. The run finds out before it declares anything, says it once on the error
//!   ring under the spec's label, and declares nothing until another device comes. Nothing is split or drawn
//!   some other way: the frame is drawn without the module.
//! - **a buffer too small for what the frame binds of it is refused for that frame** ([`Refusal::Short`],
//!   [`Stats::buffers_short`]): repetition `n` reads `n × stride + size` bytes. The work does not run (all or
//!   nothing, as with its pipelines). A buffer the kind gives ([`Source::Given`]) is checked like a graph buffer, by
//!   the bytes the kind says it holds ([`Given::size`]): a binding with a stride as above, and a binding of a stated
//!   size (no stride) against that size, which a GPU refuses when the bind group is made. A binding of the whole
//!   buffer (size 0) reads what there is and is not checked.
//!
//! # What a new resource holds
//!
//! A persistent buffer or texture is an object of its own, never one another resource left, so it starts with zeros,
//! as WebGPU makes it. A buffer that must start with something else says it in the spec ([`PassSpec::starts`],
//! [`ChainSpec::starts`]): arithmetic runs of words ([`Words`]: a free list's `0, 1, 2, ..`, a column of `0xFFFFFFFF`),
//! which the run writes in the first `execute` that finds the buffer new, before anything uses it. The run knows a
//! new one by its object, so it writes them again after a lost device, another size, and a frame that did not declare
//! it. A kernel that has work of its own to do on a new resource is told so by its parameters:
//! [`SpecRun::is_new`] and [`ChainRun::is_new`] stay true until work was recorded with the object, however many
//! frames the pipelines took. A history resource's previous object is asked about with [`SpecRun::has_before`].
//!
//! # A chain
//!
//! [`ChainSpec`] and [`ChainRun`] (`chain.rs`): the kernels of one module in one graph pass, one compute pass and one
//! encoder, all or none of them.

use alloc::string::String;
use core::fmt;

use render_device::{
    AddressMode, Blend, Caps, ColorLoad, CompareFunction, FilterMode, TextureFormat, TextureSampleType,
    TextureViewDimension,
};

use super::{BufferDecl, BufferRange, Lifetime, PassKind, Phase, Subresource, TextureDecl};
use crate::gpu::Label;
use crate::pipeline::keys;

pub mod host;
mod chain;
mod objects;
mod run;
mod starts;

pub use chain::{ChainArgs, ChainRoom, ChainRun, ChainSpec, Link};
pub use objects::{Given, GivenTexture};
pub use run::{Args, Repeat, SpecRun, Stats};

/// The bindings a spec has at most (the generated kernels' most is 23; the bind-group cache's entries are 32).
pub const BINDINGS_MOST: usize = 24;
/// The steps a spec has at most.
pub const STEPS_MOST: usize = 16;
/// The colour targets a full-screen spec has at most.
pub const TARGETS_MOST: usize = 4;
/// The readbacks a spec has at most, and the requests of one on their way at most.
pub const READBACKS_MOST: usize = 4;
pub const IN_FLIGHT_MOST: usize = 4;
/// The buffers a kind gives a spec or a chain at most, and the textures beside them ([`Source::Given`]; each a list of
/// its own): the textures are the distance field's pages, the cookies' atlas and the sky's cube, which one chain takes.
pub const GIVEN_MOST: usize = 8;
pub const GIVEN_TEXTURES_MOST: usize = 10;
/// The counters of a repetition ([`Repeat::counts`]) and the row counts of a frame ([`Args::rows`]).
pub const COUNTERS: usize = 4;
pub const ROWS: usize = 4;
/// What a binding's stride ([`Binding::stride`]) is a multiple of: the device seam's constant (WebGPU's default
/// `minUniformBufferOffsetAlignment` and `minStorageBufferOffsetAlignment`, the largest a device may state; [the
/// module's notes](self)). The recording device refuses an offset by the same number.
pub use render_device::DYNAMIC_OFFSET_ALIGNMENT;
/// The storage buffers a spec binds at most unless it states more ([`PassSpec::storage_most`]): WebGPU's default
/// `maxStorageBuffersPerShaderStage`, which is also the least a device may have, so a spec inside it runs on every
/// adapter. A spec's bindings are all one stage's (the
/// compute stage, or the fragment stage of a full-screen spec), and a buffer bound at two bindings counts twice, as
/// a GPU counts it. `passes::kinds::data::STAGE_STORAGE` is this number for the draws' stages.
pub const STAGE_STORAGE_MOST: usize = 8;
/// The storage textures a spec binds at most: WebGPU's default `maxStorageTexturesPerShaderStage`, the least a device
/// may have, as [`STAGE_STORAGE_MOST`] is for buffers.
pub const STAGE_STORAGE_TEXTURES_MOST: usize = 4;

/// Why a spec does not run: when declared ([`PassSpec::check`]) or in a frame ([`SpecRun::refusal`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The spec breaks a rule of [`PassSpec::is_valid`] other than the ones below.
    Invalid { pass: &'static str },
    /// Binding `binding` of pass `pass` has a stride that is not a multiple of `alignment`
    /// ([`DYNAMIC_OFFSET_ALIGNMENT`]): a GPU would refuse its dynamic offsets.
    Unaligned {
        pass: &'static str,
        binding: u32,
        alignment: u64,
    },
    /// Pass `pass` binds `bindings` storage buffers in its stage, more than the `most` it states
    /// ([`PassSpec::storage_most`]; [`STAGE_STORAGE_MOST`] unless it states more).
    Storage {
        pass: &'static str,
        bindings: usize,
        most: usize,
    },
    /// Pass `pass` binds `bindings` storage textures in its stage, more than `most`
    /// ([`STAGE_STORAGE_TEXTURES_MOST`]).
    StorageTextures {
        pass: &'static str,
        bindings: usize,
        most: usize,
    },
    /// Binding `binding` of pass `pass` is a storage texture no layout holds: of a format shaders cannot write
    /// (`TextureFormat::stores`, `TextureFormat::stores_with_tier1`), or seen as a cube.
    StorageTexture { pass: &'static str, binding: u32 },
    /// Kernel `pass` of a chain binds a buffer, or a part of a texture, that it writes at binding `binding` a second
    /// time, or is sized by it: no one dispatch may (WebGPU's usage scope).
    Scope { pass: &'static str, binding: u32 },
    /// A frame of chain `pass` asks for more kernel runs, repetitions or views than [`ChainRun::reserve`] made room
    /// for: none of it runs.
    Room { pass: &'static str },
    /// The attached device has not what pass `pass` needs (R171): it runs on no frame of this device.
    Lacks { pass: &'static str, needs: Need },
    /// This frame, the buffer bound at binding `binding` of pass `pass` holds `size` bytes and its last repetition
    /// reads to byte `needed`.
    Short {
        pass: &'static str,
        binding: u32,
        needed: u64,
        size: u64,
    },
}

/// What a spec needs of a device that this one has not ([`Refusal::Lacks`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Need {
    /// More storage buffers a stage than `Caps::max_storage_buffers`.
    StorageBuffers { needed: u32, has: u32 },
    /// More sampled textures a stage than `Caps::max_sampled_textures`.
    SampledTextures { needed: u32, has: u32 },
    /// Binding `binding` stores into a texture of `format`, which takes `Caps::texture_formats_tier1`.
    StorageFormat { binding: u32, format: TextureFormat },
}

impl fmt::Display for Need {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Need::StorageBuffers { needed, has } => {
                write!(f, "{needed} storage buffers a stage, and the device allows {has}")
            }
            Need::SampledTextures { needed, has } => {
                write!(f, "{needed} sampled textures a stage, and the device allows {has}")
            }
            Need::StorageFormat { format, .. } => write!(
                f,
                "a storage texture of {format:?}, and the device has no texture-formats-tier1"
            ),
        }
    }
}

/// Whether each of `starts` is of one persistent buffer of `creates` that is no upload, and fits it.
fn starts_sound(creates: &[Create], uploads: &[&'static str], starts: &[Start<'_>]) -> bool {
    starts.iter().all(|start| {
        let bytes = start.words.iter().map(|words| words.len() * 4).sum::<u64>();
        let fits = |create: &Create| {
            let (decl, room) = match create.made {
                Made::Buffer(decl) => (decl, decl.size),
                Made::Rows { each, .. } => (each, each.size),
                Made::Texture(_) => return false,
            };
            decl.lifetime == Lifetime::Persistent && bytes <= room
        };
        creates.iter().any(|create| create.name == start.name && fits(create))
            && !uploads.contains(&start.name)
    })
}

/// The vertex stage of a full-screen spec, which the runner puts before the spec's text: one triangle over the whole
/// target, `uv` 0 to 1 from the top left.
pub const FULLSCREEN_VERTEX: &str = "struct FullscreenOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn vs_fullscreen(@builtin(vertex_index) index: u32) -> FullscreenOut {
    let x = f32((index << 1u) & 2u);
    let y = f32(index & 2u);
    var out: FullscreenOut;
    out.position = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
    out.uv = vec2f(x, y);
    return out;
}
";

/// What a spec's work is on the device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Work {
    /// A compute pass: each step a dispatch of its entry point.
    Compute,
    /// A render pass into [`PassSpec::targets`]: each step one triangle over the target, drawn with its fragment
    /// entry point.
    Fullscreen,
}

/// Where a spec's work runs in the frame's order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Place {
    /// Where the pass declared before it does: for a kind, before the module its `setup` was called for.
    Here,
    /// In a phase, after the phase's kinds.
    Phase(Phase),
    /// As one of the frame's pass kinds.
    Kind(PassKind),
    /// After the pass of this name.
    After(&'static str),
}

/// Where a binding's resource comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// The frame's instance of a graph resource (view 0).
    Graph(&'static str),
    /// The instance of a graph resource in the repetition's graph view ([`Repeat::view`]), the frame's where that
    /// view has none: a camera with its own targets has its own depth.
    GraphOfView(&'static str),
    /// [`Source::GraphOfView`] of the first name where the repetition's view has that resource, else of the second: a
    /// target another pass may have made anew, in some of the frame's views alone (the geometry pass's with the decals
    /// in it). A [`Bind::Texture`] of a chain's kernel ([`ChainSpec`]).
    GraphOfViewElse(&'static str, &'static str),
    /// What **the frame before** wrote into a history resource of this name, in the repetition's graph view where that
    /// view has one, wherever the read stands beside this frame's writes. A read ([`Bind::StorageRead`],
    /// [`Bind::Uniform`], [`Bind::Texture`]). In a chain ([`ChainSpec`]) this is the only way to it: there
    /// [`Source::Graph`] is always this frame's.
    Before(&'static str),
    /// A buffer the kind gives each frame ([`Args::given`], by index): one the graph does not hold (a mesh's stream,
    /// a buffer of the host's); for a [`Bind::Texture`], a texture it gives ([`SpecRun::setup_given`], by index in a
    /// list of its own): an environment's cube, an atlas. The kind keeps it alive and ordered; the graph knows nothing
    /// of it.
    Given(u8),
}

/// How a binding is used.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bind {
    /// `var<uniform>`.
    Uniform,
    /// `var<storage, read>`.
    StorageRead,
    /// `var<storage, read_write>`, written without being read first: what it does not write keeps what it held.
    StorageWrite,
    /// `var<storage, read_write>`, read and written: an earlier pass (or frame) wrote it.
    StorageReadWrite,
    /// A sampled texture (`textureLoad`, or `textureSample` with a [`Bind::Sampler`]).
    Texture {
        sample: TextureSampleType,
        dimension: TextureViewDimension,
    },
    /// `texture_storage_*<format, write>`: a graph texture's one level, written without being read. Its format is the
    /// texture's.
    StorageTexture {
        format: TextureFormat,
        dimension: TextureViewDimension,
    },
    /// A sampler the runner makes ([`Binding::sampler`], [`Binding::trilinear`]). It has no source
    /// ([`Binding::source`] is ignored).
    Sampler {
        filter: FilterMode,
        /// How it goes from one mip level to the next.
        mips: FilterMode,
        address: AddressMode,
        compare: Option<CompareFunction>,
    },
}

impl Bind {
    /// Whether it binds a storage buffer, which a device has only so many of a stage.
    pub const fn is_storage(&self) -> bool {
        matches!(self, Bind::StorageRead | Bind::StorageWrite | Bind::StorageReadWrite)
    }

    /// Whether it binds a buffer.
    pub const fn is_buffer(&self) -> bool {
        matches!(
            self,
            Bind::Uniform | Bind::StorageRead | Bind::StorageWrite | Bind::StorageReadWrite
        )
    }
}

/// One binding of the spec's bind group (group 0). In binding order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Binding {
    pub binding: u32,
    pub source: Source,
    pub bind: Bind,
    /// The bytes of a buffer it binds, from the buffer's start (or from the repetition's offset); 0: the whole
    /// buffer, which a binding with a stride cannot say.
    pub size: u64,
    /// Bytes between one repetition's part of the buffer and the next's: repetition `n` binds from byte `n * stride`
    /// (a dynamic offset, so every repetition shares one bind group). 0: every repetition binds the same bytes.
    pub stride: u64,
    /// The part of a graph texture it binds ([`Self::part`]): [`Subresource::WHOLE`], every layer and level, unless
    /// said. A part that names no dimension is seen as the binding's.
    pub part: Subresource,
}

impl Binding {
    /// A binding of the whole of `source`.
    pub const fn new(binding: u32, source: Source, bind: Bind) -> Self {
        Binding {
            binding,
            source,
            bind,
            size: 0,
            stride: 0,
            part: Subresource::WHOLE,
        }
    }

    /// Binds `part` of its graph texture: a level (`Subresource::WHOLE.at_mip(2)`), a range of layers, a cube.
    pub const fn part(mut self, part: Subresource) -> Self {
        self.part = part;
        self
    }

    /// Binds `size` bytes, repetition `n` from byte `n * stride`.
    pub const fn each(mut self, size: u64, stride: u64) -> Self {
        self.size = size;
        self.stride = stride;
        self
    }

    /// A sampler at `binding`, clamped to the edge, which reads one mip level.
    pub const fn sampler(binding: u32, filter: FilterMode, compare: Option<CompareFunction>) -> Self {
        let bind = Bind::Sampler {
            filter,
            mips: FilterMode::Nearest,
            address: AddressMode::ClampToEdge,
            compare,
        };
        Binding::new(binding, Source::Given(0), bind)
    }

    /// A sampler at `binding` that filters inside a level and between two.
    pub const fn trilinear(binding: u32, address: AddressMode) -> Self {
        let bind = Bind::Sampler {
            filter: FilterMode::Linear,
            mips: FilterMode::Linear,
            address,
            compare: None,
        };
        Binding::new(binding, Source::Given(0), bind)
    }
}

/// How a step is sized.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dispatch {
    /// These workgroups.
    Fixed([u32; 3]),
    /// A workgroup for every `per_group` items of the repetition's counter `counter` ([`Repeat::counts`]), rounded
    /// up, in x. None for a count of 0: the step is left out of that repetition.
    Count { counter: u8, per_group: u32 },
    /// A workgroup for every `divisor` texels of the repetition's size ([`Repeat::size`]) in x and in y, rounded up.
    Size { divisor: [u32; 2] },
    /// The counts an earlier pass wrote into `source`: repetition `n` reads the three words at byte
    /// `offset + n * stride`.
    Indirect {
        source: Source,
        offset: u64,
        stride: u64,
    },
    /// A full-screen spec's step: one triangle.
    Draw,
}

/// One step: an entry point of the spec's module and how it is sized. A compute spec's is `@compute`; a full-screen
/// spec's is `@fragment` and its dispatch is [`Dispatch::Draw`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step<'a> {
    pub entry: &'a str,
    pub dispatch: Dispatch,
}

/// What a spec makes this frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Made {
    /// A buffer of a size known when the spec is written.
    Buffer(BufferDecl),
    /// A buffer of `each.size` bytes a row, for the frame's row count `rows` ([`Args::rows`], by index; at least
    /// one row): its usage and lifetime are `each`'s.
    Rows { each: BufferDecl, rows: u8 },
    Texture(TextureDecl),
}

/// A graph resource the spec makes ([`Made`]): a frame's, a history's or a persistent one, by its declaration.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Create {
    pub name: &'static str,
    pub made: Made,
}

/// `count` words of a [`Start`]: `first`, then each `step` more than the one before (wrapping). A step of 0 repeats
/// the word; a step of `u32::MAX` counts down. Each is followed by `every - 1` zeros, so a run may be of one column of
/// a table of records (`every` 1: words side by side).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Words {
    pub count: u32,
    pub first: u32,
    pub step: u32,
    pub every: u32,
}

impl Words {
    /// `count` words side by side.
    pub const fn run(count: u32, first: u32, step: u32) -> Self {
        Words { count, first, step, every: 1 }
    }

    /// The words it writes, its zeros with them.
    pub const fn len(&self) -> u64 {
        self.count as u64 * if self.every > 1 { self.every as u64 } else { 1 }
    }

    /// Whether it writes nothing.
    pub const fn is_empty(&self) -> bool {
        self.count == 0
    }
}

/// What a persistent buffer the spec creates holds before anything used it: `words` from its first byte, zeros after
/// them. The run writes them whenever the buffer is a new one (the module's notes, "What a new resource holds").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Start<'a> {
    pub name: &'static str,
    pub words: &'a [Words],
}

/// A colour target of a full-screen spec: a graph texture, its format (the pipeline's), and how the pass begins and
/// ends it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Target {
    pub name: &'static str,
    pub format: TextureFormat,
    pub load: ColorLoad,
    pub store: bool,
    pub blend: Option<Blend>,
}

/// Bytes of a graph buffer the spec reads back after its work, when the work ran: answered a later frame
/// ([`SpecRun::answers`]). At most `in_flight` requests of it are on their way at once (1 to [`IN_FLIGHT_MOST`]), so
/// a slow platform never fills the device's ring: a frame that finds them all pending asks nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Readback {
    pub name: &'static str,
    pub range: BufferRange,
    pub in_flight: u8,
}

/// A pass, declared once. The module's notes say what each part is for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PassSpec<'a> {
    /// Its graph passes' name, and the first part of its objects' labels. No `/`.
    pub name: &'static str,
    /// Its device pass's label, `<pass>/<feature>/<asset-or-view>`.
    pub label: &'a str,
    /// The range of pipeline keys its kind has (`Kind::KEYS`), and its first key in it: step `n` is key
    /// `first_key + n`. At most `0xFFF`.
    pub keys: u8,
    pub first_key: u32,
    /// The name its device pass is timed under (`render_abi::tables::pass_name`, the kind's `PASS_NAME`); 0: not
    /// timed, and a kernel of a chain under the chain's name.
    pub timing: u32,
    pub work: Work,
    pub place: Place,
    pub creates: &'a [Create],
    /// Graph buffers the kind writes from memory before the work ([`SpecRun::write`]).
    pub uploads: &'a [&'static str],
    pub bindings: &'a [Binding],
    pub targets: &'a [Target],
    pub steps: &'a [Step<'a>],
    pub readbacks: &'a [Readback],
    /// The storage buffers its stage may bind: [`STAGE_STORAGE_MOST`], which every device has, unless the spec states
    /// that it needs a device with more.
    pub storage_most: usize,
    /// What the persistent buffers it creates hold when they are new; one with no start holds zeros.
    pub starts: &'a [Start<'a>],
    /// The WGSL of its steps' entry points and their bindings (group 0).
    pub module: &'a str,
    /// The parts of [`Self::module`] that are its text, one after the other, each from a byte to a byte: of a text
    /// several specs share pieces of (the generated kernels, `crate::kernels`). None: the whole of it.
    pub parts: &'a [[u32; 2]],
    /// The number of its text among the texts its kind shares between specs, from 1: specs of one number are of one
    /// device module, compiled once. 0: a module of its own.
    pub shared: u32,
}

impl<'a> PassSpec<'a> {
    /// A compute spec with nothing in it: the base of a spec written as a constant
    /// (`PassSpec { steps: &[..], ..PassSpec::compute(..) }`).
    pub const fn compute(name: &'static str, label: &'a str, keys: u8) -> Self {
        PassSpec {
            name,
            label,
            keys,
            first_key: 1,
            timing: 0,
            work: Work::Compute,
            place: Place::Here,
            creates: &[],
            uploads: &[],
            bindings: &[],
            targets: &[],
            steps: &[],
            readbacks: &[],
            storage_most: STAGE_STORAGE_MOST,
            starts: &[],
            module: "",
            parts: &[],
            shared: 0,
        }
    }

    /// [`Self::compute`] for a full-screen spec.
    pub const fn fullscreen(name: &'static str, label: &'a str, keys: u8) -> Self {
        let mut spec = PassSpec::compute(name, label, keys);
        spec.work = Work::Fullscreen;
        spec
    }

    /// The graph passes the spec declares in a frame: its uploads', its work's, its readbacks'.
    pub const fn passes(&self) -> usize {
        1 + (!self.uploads.is_empty()) as usize + (!self.readbacks.is_empty()) as usize
    }

    /// Whether the spec is one the runner can run: its counts inside the limits, its bindings in binding order, its
    /// steps of its work, its targets a full-screen spec's, its storage buffers [`Self::storage_most`] at most and
    /// its storage textures [`STAGE_STORAGE_TEXTURES_MOST`], each one a layout can hold, its strides multiples of
    /// [`DYNAMIC_OFFSET_ALIGNMENT`]. A spec that is not declares nothing and its `setup` answers `BadArgument` ([`Self::check`] says why).
    pub fn is_valid(&self) -> bool {
        self.check().is_ok()
    }

    /// The storage buffers the spec's stage binds: what a GPU counts against `maxStorageBuffersPerShaderStage`.
    pub fn storage_bindings(&self) -> usize {
        self.bindings.iter().filter(|binding| binding.bind.is_storage()).count()
    }

    /// [`Self::is_valid`], with the reason when it is not: [`Refusal::Storage`] for more storage buffers than it says
    /// it needs ([`Self::storage_most`]), [`Refusal::StorageTexture`] for the first storage texture no layout holds,
    /// [`Refusal::StorageTextures`] for more than every device has, [`Refusal::Unaligned`] for the first binding whose stride a GPU would
    /// refuse ([the module's notes](self)), [`Refusal::Invalid`] for any other rule.
    pub fn check(&self) -> Result<(), Refusal> {
        if !self.is_whole() {
            return Err(Refusal::Invalid { pass: self.name });
        }
        let storage = self.storage_bindings();
        if storage > self.storage_most {
            return Err(Refusal::Storage {
                pass: self.name,
                bindings: storage,
                most: self.storage_most,
            });
        }
        let mut stored = 0;
        for binding in self.bindings {
            let Bind::StorageTexture { format, dimension } = binding.bind else {
                continue;
            };
            let cube = matches!(
                dimension,
                TextureViewDimension::Cube | TextureViewDimension::CubeArray
            );
            if cube || !(format.stores() || format.stores_with_tier1()) {
                return Err(Refusal::StorageTexture {
                    pass: self.name,
                    binding: binding.binding,
                });
            }
            stored += 1;
        }
        if stored > STAGE_STORAGE_TEXTURES_MOST {
            return Err(Refusal::StorageTextures {
                pass: self.name,
                bindings: stored,
                most: STAGE_STORAGE_TEXTURES_MOST,
            });
        }
        match self
            .bindings
            .iter()
            .find(|binding| !binding.stride.is_multiple_of(DYNAMIC_OFFSET_ALIGNMENT))
        {
            Some(binding) => Err(Refusal::Unaligned {
                pass: self.name,
                binding: binding.binding,
                alignment: DYNAMIC_OFFSET_ALIGNMENT,
            }),
            None => Ok(()),
        }
    }

    /// Whether a device of `caps` has what the spec needs, or the first thing it has not ([`Refusal::Lacks`]; the
    /// module's notes).
    pub fn check_on(&self, caps: &Caps) -> Result<(), Refusal> {
        let lacks = |needs| Err(Refusal::Lacks { pass: self.name, needs });
        let needed = self.storage_bindings() as u32;
        if needed > caps.max_storage_buffers {
            let has = caps.max_storage_buffers;
            return lacks(Need::StorageBuffers { needed, has });
        }
        let sampled = self.bindings.iter();
        let needed = sampled.filter(|b| matches!(b.bind, Bind::Texture { .. })).count() as u32;
        if needed > caps.max_sampled_textures {
            let has = caps.max_sampled_textures;
            return lacks(Need::SampledTextures { needed, has });
        }
        for binding in self.bindings {
            if let Bind::StorageTexture { format, .. } = binding.bind {
                if !format.stores_on(caps) {
                    let binding = binding.binding;
                    return lacks(Need::StorageFormat { binding, format });
                }
            }
        }
        Ok(())
    }

    /// Every rule of [`Self::is_valid`] but the storage bindings' and the strides' alignment.
    fn is_whole(&self) -> bool {
        let counts = !self.steps.is_empty()
            && self.steps.len() <= STEPS_MOST
            && self.bindings.len() <= BINDINGS_MOST
            && self.targets.len() <= TARGETS_MOST
            && self.readbacks.len() <= READBACKS_MOST
            // every step's key fits the range; a spec that reads back names its channels with twelve bits of it
            && self.first_key <= keys::LOCAL_MASK - STEPS_MOST as u32
            && (self.readbacks.is_empty() || self.first_key <= 0xFFF)
            && !self.name.is_empty()
            && !self.name.contains('/');
        let ordered = self
            .bindings
            .windows(2)
            .all(|pair| pair[0].binding < pair[1].binding);
        let bindings = self.bindings.iter().all(|binding| {
            let given = match binding.source {
                Source::Given(at) if binding.bind.is_buffer() => usize::from(at) < GIVEN_MOST,
                Source::Given(at) => usize::from(at) < GIVEN_TEXTURES_MOST,
                _ => true,
            };
            let ranged = binding.stride == 0 || (binding.size != 0 && binding.bind.is_buffer());
            let from_graph = !matches!(binding.source, Source::Given(_));
            let writes = matches!(
                binding.bind,
                Bind::StorageWrite | Bind::StorageReadWrite | Bind::StorageTexture { .. }
            );
            let sampled = matches!(binding.bind, Bind::Texture { .. });
            let kept = !(writes && matches!(binding.source, Source::Before(_)))
                && (sampled || !matches!(binding.source, Source::GraphOfViewElse(..)));
            let sourced = from_graph || !matches!(binding.bind, Bind::StorageTexture { .. });
            // a part is of a graph texture, seen as the shader sees it
            let parted = match binding.bind {
                Bind::Texture { dimension, .. } | Bind::StorageTexture { dimension, .. } => {
                    binding.part.is_whole()
                        || from_graph && binding.part.dimension.is_none_or(|part| part == dimension)
                }
                _ => binding.part.is_whole(),
            };
            given && ranged && sourced && parted && kept
        });
        let steps = self.steps.iter().all(|step| {
            let fits = match (self.work, step.dispatch) {
                (Work::Fullscreen, Dispatch::Draw) => true,
                (Work::Fullscreen, _) | (Work::Compute, Dispatch::Draw) => false,
                (Work::Compute, Dispatch::Count { counter, per_group }) => {
                    usize::from(counter) < COUNTERS && per_group != 0
                }
                (Work::Compute, Dispatch::Size { divisor }) => !divisor.contains(&0),
                (Work::Compute, Dispatch::Indirect { source, offset, stride }) => {
                    !matches!(source, Source::Given(at) if usize::from(at) >= GIVEN_MOST)
                        && offset.is_multiple_of(4)
                        && stride.is_multiple_of(4)
                }
                (Work::Compute, Dispatch::Fixed(_)) => true,
            };
            fits && !step.entry.is_empty()
        });
        let targets = match self.work {
            Work::Compute => self.targets.is_empty(),
            Work::Fullscreen => !self.targets.is_empty(),
        };
        let readbacks = self
            .readbacks
            .iter()
            .all(|readback| (1..=IN_FLIGHT_MOST).contains(&usize::from(readback.in_flight)));
        let rows = self.creates.iter().all(|create| match create.made {
            Made::Rows { rows, .. } => usize::from(rows) < ROWS,
            _ => true,
        });
        let starts = starts_sound(self.creates, self.uploads, self.starts);
        counts && ordered && bindings && steps && targets && readbacks && rows && starts
    }

    /// The key of step `step`; `None` for a step the spec has not.
    pub fn key(&self, step: usize) -> Option<u32> {
        if step >= self.steps.len() {
            return None;
        }
        keys::key_in(self.keys, self.first_key + step as u32)
    }

    /// The step `key` is the pipeline of; `None` for a key that is not one of the spec's (another spec's of the
    /// kind, another range's).
    pub fn step_of(&self, key: u32) -> Option<usize> {
        if keys::range_of(key) != self.keys {
            return None;
        }
        let step = keys::local(key).checked_sub(self.first_key)? as usize;
        (step < self.steps.len()).then_some(step)
    }

    /// `Kind::pipeline_module_key` for the spec's keys: every step is of the one module, the spec's own or the one it
    /// shares ([`Self::shared`]).
    pub fn module_key(&self, key: u32) -> Option<u64> {
        self.step_of(key).map(|_| match self.shared {
            0 => u64::from(self.first_key),
            shared => 1 << 32 | u64::from(shared),
        })
    }

    /// `Kind::pipeline_module_text`: the spec's text into `text` when `key` is one of its steps' (a full-screen
    /// spec's after [`FULLSCREEN_VERTEX`]); false, and nothing written, for any other key.
    pub fn module_text(&self, key: u32, text: &mut String) -> bool {
        if self.step_of(key).is_none() || self.module.is_empty() {
            return false;
        }
        // a generated kernel's text may be a file that is not there yet (its keys are not asked for meanwhile)
        let Some(module) = crate::kernels::texts::read(self.module) else {
            return false;
        };
        if self.work == Work::Fullscreen {
            text.push_str(FULLSCREEN_VERTEX);
        }
        if self.parts.is_empty() {
            text.push_str(module);
            return true;
        }
        for &[from, to] in self.parts {
            let Some(part) = module.get(from as usize..to as usize) else {
                return false;
            };
            text.push_str(part);
        }
        true
    }

    /// The first binding of the spec, by its number, that no one dispatch may have beside its others: a buffer (or a
    /// part of a texture) it writes and binds again, or whose sizes its own indirect dispatch reads. WebGPU's rule of
    /// a usage scope, which a dispatch is. A spec run alone is told so by the graph; [`ChainSpec::check`] asks here.
    fn scope_broken(&self) -> Option<u32> {
        let same = |a: Source, b: Source| match (a, b) {
            (Source::Given(a), Source::Given(b)) => a == b,
            (Source::Before(a), Source::Before(b)) => a == b,
            (
                Source::Graph(a) | Source::GraphOfView(a) | Source::GraphOfViewElse(a, _),
                Source::Graph(b) | Source::GraphOfView(b) | Source::GraphOfViewElse(b, _),
            ) => a == b,
            _ => false,
        };
        for (at, binding) in self.bindings.iter().enumerate() {
            let storage = matches!(binding.bind, Bind::StorageWrite | Bind::StorageReadWrite);
            if !storage && !matches!(binding.bind, Bind::StorageTexture { .. }) {
                continue;
            }
            let mut others = self.bindings.iter().enumerate();
            let again = others.any(|(other_at, other)| {
                other_at != at
                    && !matches!(other.bind, Bind::Sampler { .. })
                    && same(binding.source, other.source)
                    && binding.bind.is_buffer() == other.bind.is_buffer()
                    && binding.part.overlaps(&other.part)
            });
            let sizes = storage
                && self.steps.iter().any(|step| {
                    matches!(step.dispatch, Dispatch::Indirect { source, .. } if same(source, binding.source))
                });
            if again || sizes {
                return Some(binding.binding);
            }
        }
        None
    }

    /// `Kind::pipeline_label`: `<name>/kernel/<entry>` (`<name>/draw/<entry>` for a full-screen spec); `None` for a
    /// key that is not the spec's.
    pub fn label(&self, key: u32) -> Option<Label<'a>> {
        let step = self.step_of(key)?;
        let feature = match self.work {
            Work::Compute => "kernel",
            Work::Fullscreen => "draw",
        };
        Some(Label::new(self.name, feature, self.steps[step].entry))
    }

    /// `Kind::pipeline_is_compute`: whether `key` is a step of this spec and the spec is a compute one.
    pub fn is_compute(&self, key: u32) -> bool {
        self.work == Work::Compute && self.step_of(key).is_some()
    }

    /// The channel readback `index` of the spec is asked under: the kind's range, the spec's first key and the
    /// index, below 2^31 (the passes' half of the channels; the host's are above).
    pub const fn channel(&self, index: usize) -> u32 {
        ((self.keys as u32) << 16) | ((self.first_key & 0xFFF) << 4) | (index as u32 & 0xF)
    }
}
