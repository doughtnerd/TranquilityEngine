//! The frame graph, v0 (task C6; design row C6 of `docs/design/0827-render-core/core-frame.md` §5,
//! `architecture.md` §4 and §10 "Frame-graph passes as data"): the core frame's passes declare, each frame, the
//! textures they make, write and read, by name ([`names`]); the graph checks the declarations, takes the textures from
//! the GPU context's pool, and gives each pass its attachments and the views of what it reads.
//!
//! # A frame of the graph, as the dispatcher drives it (`render_core::passes::execute_core_frame`)
//!
//! 1. [`begin`]: forget the last frame's declarations (the textures stay held);
//! 2. each pass module's `setup(&mut State, &mut GraphState, &FrameContext)`, in `CORE_FRAME`'s order (the order
//!    passes declare in, nothing more), declares its passes with [`GraphState::add_pass`] and keeps the [`PassId`]s
//!    it gets; the dispatcher brackets each module's setup with [`GraphState::mark`] and [`GraphState::since`], so it
//!    knows which passes ([`PassSpan`]) are whose;
//! 3. [`compile`]: check the declarations, size and take the textures and buffers, lay out each pass's targets;
//! 4. **the modules run in the graph's order** (D1b): walking [`GraphState::order`], a module's `execute` runs once,
//!    at the first of its passes that runs; a module whose passes were all culled, or that declared none (a stub),
//!    does not run. Within `execute` a module asks [`GraphState::targets`] for each pass's [`PassTargets`] and
//!    performs its passes, its copy passes included ([`copy`]). A running copy pass no module declared is the
//!    dispatcher's own: it records it ([`copy`]) in an encoder of its own at its place in the order (none is declared
//!    today).
//!
//! # The declaration API (frozen at C6's merge, seam T17)
//!
//! A pass is declared by name (the first part of the labels of what it makes, and its `passMs` key) with calls that
//! chain on a [`PassBuilder`]:
//!
//! - [`PassBuilder::create`]`(name, `[`TextureDecl`]`)`: the pass makes this texture this frame: format, size
//!   ([`Size`]: the surface's, scaled, or fixed), samples, mips, layers, usage bits beyond those the accesses need.
//!   Exactly one pass creates a name, before or in the first pass that uses it.
//! - [`PassBuilder::colour`]`(name, load, store)`: a colour attachment, in `@location` order;
//!   [`PassBuilder::depth`]`(name, load, store)`: the depth attachment. A load (`ColorLoad::Load`, `DepthLoad::Load`)
//!   needs an earlier pass's write; a clear does not. `store` false drops the contents after the pass.
//! - [`PassBuilder::sample`]`(name)`: a read in a shader of what an earlier pass wrote.
//! - [`PassBuilder::access`]`(name, `[`Access`]`)`: the general form of the three above.
//!
//! **The rules [`compile`] checks**, each a [`GraphError`] (kind, pass, resource) and a status, never a panic: a name
//! used was created ([`GraphErrorKind::NeverCreated`]), by this pass or an earlier one
//! ([`GraphErrorKind::CreatedAfterUse`]), once ([`GraphErrorKind::CreatedTwice`]); a read or a load follows a write
//! by an earlier pass ([`GraphErrorKind::ReadBeforeWrite`]); a depth attachment has a depth format and a colour one
//! does not; a pass's attachments share their size and sample count; a size relative to the surface has a surface
//! size ([`GraphState::set_surface_size`]). A frame with an error runs no pass ([`Status::BadArgument`]); a device
//! refusal is [`Status::Device`].
//!
//! **Order.** Passes run in the order they were added. **Textures** live across frames: a resource declared again
//! with the same description, by the same pass, keeps its texture (a steady frame makes nothing; a usage it no
//! longer needs keeps it too); a changed description (a resize) gives the old one back to the pool and takes a new
//! one; a resource no longer declared, or used only by culled passes, is given back, and the context destroys it
//! after its keep-frames ([`crate::gpu::KEEP_FRAMES`]) unless a frame asks for it again. Each texture and its view
//! are labelled `<creating pass>/target/<name>`. A new device (another epoch) makes everything again.
//!
//! # What D1 added without changing a call a pass makes (`architecture.md` §10)
//!
//! **Lifetimes** ([`Lifetime`], on [`TextureDecl`]; frame stays the default). [`TextureDecl::history`]: two
//! textures swapped each frame; a read before the frame's first write (and the first writer's own read) sees what
//! the frame before wrote, so TAA declares `.create(h, decl.history()).sample(h).colour(h, Clear, true)` and reads
//! last frame's while drawing this frame's. [`TextureDecl::persistent`]: one texture whose contents survive; it may
//! be loaded or read before the frame writes it. It is made for more than its first frame does with it
//! (`compile.rs`, `KEPT_BUFFER_USES`, `KEPT_TEXTURE_USES`), so that a pass that joins later and reads it another way
//! finds what it holds. [`GraphState::history_valid`] says whether there is anything to
//! read (not on the first frame, after a resize, a new device, or a frame that did not write it);
//! [`GraphState::previous`] is the texture such a read sees.
//!
//! **Culling.** The roots of a frame are the passes that write no graph resource (present, which draws to the
//! surface; a readback; **this rule was fixed by C6**) and the passes that write a history or persistent resource.
//! From the last pass back, a pass runs when it is a root or writes what a running pass after it reads (a cleared
//! attachment ends the need for the writes before it). A culled pass gets no targets ([`GraphState::targets`] is
//! `None`, so its `execute` does nothing), is not in [`GraphState::order`], and what only culled passes use is not
//! made ([`GraphState::culled`], [`GraphState::culled_count`]). **A frame with no root culls nothing**, and keeps
//! every resource to its end: its results are read outside the graph (the core frame with no present surface, as
//! the tone map's tests run it).
//!
//! **Aliasing.** A frame resource lives from its first use to its last by a running pass (to its last write if
//! nothing reads it). One whose texture is not its own yet borrows a held texture of the same description (the
//! same in all but usage, which must cover the borrower's) whose uses this frame do not overlap its own; history and
//! persistent resources never lend or borrow. So a frame resource's contents before its first write are undefined
//! (a cleared attachment, as every f1 pass declares, is always safe). An aliased texture keeps the label of the
//! resource that made it. The lending is the same every frame the declarations are, so a steady frame makes
//! nothing.
//!
//! **Kinds, phases and order.** [`PassBuilder::kind`] declares a pass as one of the 36 kinds of a camera's frame
//! ([`PassKind`], `render/passPlan.ts`'s, whose index is a pipeline key's pass byte); [`PassBuilder::phase`] names a
//! place in ADR 0779's order ([`Phase`]); [`PassBuilder::after`] runs a pass behind another of its phase. Passes run
//! by phase, then the kinds in their order, then the passes naming only a phase; **a pass that names neither runs
//! where the pass declared before it does**, so a frame of passes that name nothing keeps declaration order (the
//! f1 passes today). Reads are checked, culling walks and lifetimes are measured in the order passes run
//! ([`GraphState::order`]), and the core frame's dispatcher (`passes/mod.rs`) runs its modules in it (above).
//!
//! **Work and accesses.** [`PassBuilder::work`] ([`PassWork`]: raster, the default; full-screen; compute; copy) and
//! the storage and copy accesses ([`PassBuilder::storage_read`], [`PassBuilder::storage_write`],
//! [`Access::StorageReadWrite`] through [`PassBuilder::access`], [`PassBuilder::copy_from`],
//! [`PassBuilder::copy_to`]): the graph adds the usages they need, checks a compute pass makes no attachment or
//! copy and a copy pass only copies ([`GraphErrorKind::WrongAccessForWork`]), and gives them in
//! [`PassTargets::bound`]. A pass with no attachment gets the size of the first texture it writes (a dispatch's).
//!
//! **Sizes.** Beside the surface's ([`Size::Surface`], [`Size::Scaled`]) and fixed sizes: the camera's internal
//! size ([`Size::Internal`], [`Size::InternalScaled`]; [`GraphState::set_internal_size`], the upscaler's largest,
//! so dynamic resolution moves a viewport and makes nothing), and another resource's ([`Size::Like`]).
//!
//! **Multisampling.** A multisampled attachment ([`TextureDecl::samples`]) is resolved into a single-sampled
//! texture of its format and size with [`PassBuilder::resolve`] ([`Access::Resolve`], in [`PassTargets::bound`];
//! [`GraphErrorKind::BadResolve`] otherwise), or in one call with [`PassBuilder::colour_resolved_to`]`(name, load,
//! store, into)`. Since D1b the resolve is performed: [`PassTargets::resolve`] holds, beside each colour attachment,
//! the view it resolves into (the null id for one not resolved), which a pass hands to
//! `Device::render_pass_resolved` (wgpu sets `resolve_target`; the null device checks and logs it). What WebGPU
//! asks is checked in the declaration: a texture has 1 or 4 samples, and a multisampled one has one level, one layer
//! and no storage usage ([`GraphErrorKind::BadSamples`]); a resolve's format resolves (not `R32Float`, not depth)
//! and its target is one layer of one level ([`GraphErrorKind::BadResolve`]).
//!
//! **Buffers** (D1b; clustered lights, GPU-driven culling, indirect arguments). [`PassBuilder::create_buffer`]`(name,
//! `[`BufferDecl`]`)` makes a buffer of a size in bytes ([`BufferDecl::new`], [`BufferDecl::array`]) with extra usage
//! bits ([`BufferDecl::usage`]) and a lifetime ([`BufferDecl::history`], [`BufferDecl::persistent`]); a pass writes
//! it with [`PassBuilder::storage_write`] or [`PassBuilder::upload`] (a queue write before the pass) and reads it with
//! [`PassBuilder::uniform`], [`PassBuilder::vertex`], [`PassBuilder::index`], [`PassBuilder::indirect`] or
//! [`PassBuilder::storage_read`]. The graph adds the usages the accesses need and takes the buffer from the GPU
//! context's buffer pool; lifetimes, culling, aliasing (same size and usage, uses not overlapping), the steady frame
//! that makes nothing and a new device's epoch work as for textures. A pass reads its buffers in
//! [`PassTargets::buffers`] ([`BufferUse`]) or [`PassTargets::buffer`]; [`GraphState::buffer`] and
//! [`GraphState::previous_buffer`] answer outside a pass. A buffer is labelled `<creating pass>/buffer/<name>`. A
//! texture access of a buffer, a buffer access of a texture or a size like a buffer's is
//! [`GraphErrorKind::WrongResourceKind`]; a buffer of no bytes is [`GraphErrorKind::BadDescription`]; vertices or
//! indices in a compute pass are [`GraphErrorKind::WrongAccessForWork`]. Two reads of different kinds of one buffer
//! in one pass (indirect arguments and vertices) are allowed.
//!
//! **Buffer copies and readbacks** (CM3, seam S0b). A copy pass ([`PassWork::Copy`]) copies bytes between two
//! buffers with [`PassBuilder::copy_buffer`]`(from, `[`BufferRange`]`, to, to_offset)`, beside its texture copies
//! and paired as they are (its n-th source into its n-th destination): two different buffers, the range and the
//! offset on 4-byte boundaries and inside their buffers ([`GraphErrorKind::BadSubresource`] for a range that is not,
//! [`GraphErrorKind::BadCopy`] for a pair that does not fit, or of a texture and a buffer). [`copy`] records them
//! through `Device::buffer_copy`, after the pass's texture copies. A pass reads a buffer back to the host with
//! [`PassBuilder::readback`] ([`Access::Readback`]): a read of what an earlier pass wrote, which its `execute`
//! asks the device for with [`readback`] after its work; the bytes are the host's a later frame (the device's
//! notes: never the same frame, never waited for). A pass that only reads back writes nothing, so it is a root: the
//! passes that write what it reads run. The graph adds the `COPY_SRC` and `COPY_DST` usages. A readback is of the
//! buffer the frame holds: when a later frame no longer declares it and the pool destroys it before the answer is
//! taken, the device drops the readback.
//!
//! **Room** (CM3, seam S0b; CM4, seam S4). A frame declares up to [`MAX_RESOURCES`] resources, 512, textures and
//! buffers together (it was 64, the bits of the one `u64` the cull kept its set of resources in, and the shared targets, the shadow
//! maps and six cameras' own targets used 62 of them). The set is as wide as the room now (`pass_set.rs`). The GPU
//! context's pools hold 360 textures and 226 buffers without growing ([`crate::gpu::TEXTURE_SLOTS`],
//! [`crate::gpu::BUFFER_SLOTS`]); a frame that holds more grows them once, in the frame that first does, and a
//! steady frame still makes and allocates nothing.
//!
//! **Views** (D1b, for V1's per-camera targets). [`PassBuilder::view`]`(n)` puts a pass in view `n` (below
//! [`MAX_VIEWS`]; view 0, the default, is the frame's). A name a view-`n` pass creates is view `n`'s own instance,
//! beside view 0's and any other view's (created once per view); a name it uses is its view's instance, or view 0's
//! when its view has none (a camera drawing over the frame's picture). [`PassBuilder::access_view`] names a view
//! outright. Each instance has its own texture or buffer, lifetime and history ([`GraphState::texture_in`],
//! [`GraphState::history_valid_in`], [`GraphState::buffer_in`]); a view-`n` instance is labelled
//! `<pass>/target.<n>/<name>` (`buffer.<n>`), and [`PassTargets::view`] says the pass's view.
//!
//! **Parts of a resource** (CM2, seam S0b; ruling R80). An access may name a part of a texture
//! ([`Subresource`]): [`PassBuilder::colour_at`] and [`PassBuilder::depth_at`] draw one layer of one level (a
//! shadow array's cascade, a cube's face), [`PassBuilder::sample_at`] reads a range as a `D2Array`, a cube or a cube
//! array, and a copy pass ([`PassWork::Copy`]) copies whole layers with [`PassBuilder::copy`] (its n-th source into its
//! n-th destination: one level each, as many layers, same format and level size, not overlapping within one texture;
//! [`GraphErrorKind::BadCopy`] otherwise), which [`copy`] records through `Device::texture_copy`. A part outside the
//! texture, a view of the wrong shape or an attachment of more than one layer or level is
//! [`GraphErrorKind::BadSubresource`]. Two uses of one resource in a pass are refused only when their parts overlap.
//! A part's view is made once by the pool and kept with its texture ([`crate::gpu::GpuContext::texture_view`]); a
//! whole access keeps the pool's view. Drawing one layer never ends the need for what earlier passes drew into the
//! others (the cull clears a resource's need only for an overwrite of all of it). A persistent resource still declared
//! keeps its texture in a frame no running pass uses it, so a cache survives frames that do not draw it; a size,
//! format or layer change (a tier change) or a new device makes it again, with nothing to read.
//!
//! **Volumes, cube arrays and storage textures.** [`TextureDecl::volume`]`(depth)` makes a 3D texture (froxels, a
//! colour table), which a pass samples and writes whole through a `D3` view; it has one layer whatever its depth, so
//! its parts are levels, and WebGPU attaches and layer-copies none of it. [`TextureDecl::cubes`]`(count)` makes `6 *
//! count` layers: a pass draws a face at a time ([`Subresource::face`]) and another samples the cube array
//! ([`Subresource::cubes`]). A storage write ([`Access::StorageWrite`]) is of one level, a 2D texture's, an array's or
//! a volume's ([`Subresource::at_mip`] of a chain, through [`PassBuilder::access_at`]), of a format that stores
//! ([`GraphErrorKind::WrongFormatForStorage`]); the pass finds its view in [`PassTargets::bound`]. What the device
//! would refuse of a texture (a limit, a format's feature) is named before it is asked
//! ([`GraphErrorKind::Texture`]).
//!
//! **Still to come.**
//! - A copy of a region ([`Device::texture_copy_region`]): the graph's copies are of whole layers. What is copied into
//!   an atlas today comes from textures the graph does not own, outside it.
//! - A copy between a texture and a buffer (a target's texels read back): the device has none, and nothing the
//!   core reads back needs one (the depth pyramid and the clusters' lists are buffers).
//! - A resolve into a part at a level above 0: refused today (one layer of one level, and the wgpu backend compares
//!   level-0 sizes); a later milestone that resolves into a mip chain lifts it.
//! - Per-view labels in the harness's timings (`passMs` keyed by `target.<n>`): V1/H1 decide how a view's passes
//!   are reported.
//!
//! # Example: a pass that draws to a colour target and depth, and a later pass that samples it
//!
//! ```
//! use render_core::graph::{self, names, GraphState, PassId, TextureDecl};
//! use render_core::gpu::GpuState;
//! use render_core::{Capacities, FrameContext};
//! use render_device::{ColorLoad, DepthLoad, TextureFormat};
//! use render_null::NullDevice;
//!
//! /// The first pass: clears and draws `scene_colour` and `depth`.
//! fn draw_setup(graph: &mut GraphState) -> PassId {
//!     graph
//!         .add_pass("colour")
//!         .create(names::SCENE_COLOUR, TextureDecl::surface(TextureFormat::Rgba16Float))
//!         .create(names::DEPTH, TextureDecl::surface(TextureFormat::Depth32Float))
//!         .colour(names::SCENE_COLOUR, ColorLoad::Clear([0.0; 4]), true)
//!         .depth(names::DEPTH, DepthLoad::Clear(0.0), false)
//!         .id()
//! }
//!
//! /// The later pass: samples `scene_colour` and draws `finish` (which present then draws over the surface).
//! fn finish_setup(graph: &mut GraphState) -> PassId {
//!     graph
//!         .add_pass("tonemap")
//!         .create(names::FINISH, TextureDecl::surface(TextureFormat::Rgba8Unorm))
//!         .sample(names::SCENE_COLOUR)
//!         .colour(names::FINISH, ColorLoad::Clear([0.0; 4]), true)
//!         .id()
//! }
//!
//! let mut graph = GraphState::default();
//! let mut gpu = GpuState::default();
//! let mut frame = FrameContext::new(|| 0);
//! let mut device = NullDevice::new();
//! assert!(graph::reserve(&mut graph, &Capacities::default()).is_ok());
//! gpu.context.reserve();
//! graph.set_surface_size(1280, 720);
//!
//! graph::begin(&mut graph, &frame);
//! let draw = draw_setup(&mut graph);
//! let finish = finish_setup(&mut graph);
//! assert!(graph::compile(&mut graph, &mut frame, &mut gpu.context, &mut device).is_ok());
//!
//! // in the first pass's `execute`: its attachments, for `RenderPassDesc`
//! let targets = graph.targets(draw).unwrap();
//! assert_eq!(targets.colour.len(), 1);
//! assert!(targets.depth.is_some());
//! assert_eq!(targets.size, [1280, 720]);
//! // in the later pass's: the view of what it samples, and its own attachment
//! let targets = graph.targets(finish).unwrap();
//! let colour = targets.read(names::SCENE_COLOUR).unwrap();
//! assert_eq!(graph.texture(names::SCENE_COLOUR).unwrap().view, colour.view);
//! assert_eq!(targets.colour.len(), 1);
//! ```
//!
//! **Memory**, the frame's rule: [`reserve`] (from `frame_begin`) is the only place the graph allocates; [`begin`],
//! the declarations and [`compile`] allocate nothing (a declaration past the graph's room is an error, not a growth).
//!
//! The files of this folder are C6's (wave 1) and then D1's; `lib.rs`, `frame.rs` and `passes/mod.rs` call only what
//! is declared here.

use alloc::vec::Vec;

use render_abi::{Capacities, Status};
use render_device::{
    BufferCopy, ColorAttachment, DepthAttachment, Device, DeviceError, EncoderId, ReadbackDesc,
    ReadbackId, TextureCopy, TextureViewId,
};
use render_device::textures::TextureRule;

use crate::gpu::{GpuContext, PooledBuffer, PooledTexture, TextureSpec};
use crate::FrameContext;

mod compile;
mod declare;
mod kinds;
pub mod names;
mod pass_set;
/// Passes as data and their runner (task D8a).
pub mod spec;

pub use compile::{BUFFER_FEATURE, TARGET_FEATURE};
pub use declare::{
    Access, BufferDecl, BufferRange, Lifetime, PassBuilder, PassId, Size, Subresource, TextureDecl,
    MAX_VIEWS,
};
pub use kinds::{PassKind, PassWork, Phase};

use compile::Compiled;
use declare::{AccessDecl, PassDecl, ResourceDecl};
use pass_set::PassSet;

/// The passes a frame declares at most: a tier's first frame on Ultra declares up to 215 (16 cascade layers and 48
/// point-light faces, each a restore, a draw and a save, beside the scene's passes). The compiler keeps sets of passes
/// as the bits of four words (`pass_set.rs`).
pub const MAX_PASSES: usize = 256;
// A pass is a `u16` index ([`PassId`], whose `u16::MAX` is no pass), and so is a resource in the compiler's columns.
const _: () = assert!(MAX_PASSES < u16::MAX as usize && MAX_RESOURCES < u16::MAX as usize);
/// The resources a frame declares at most, textures and buffers together: 256 since CM3's seam S0b, and raised by
/// CM4's S4 for the kernel modules, which make some 210 for four views (`kernels::room`), then by D12a for the sets' fog. The compiler keeps sets of
/// resources as the bits of eight words (`pass_set.rs`); the GPU context's pools hold fewer without growing (the
/// module's notes, "Room").
pub const MAX_RESOURCES: usize = 512;
/// The accesses (attachments and reads) a frame declares at most, over every pass. Sized for a frame of
/// [`MAX_PASSES`] shadow rows: a layer's restore, draw and save declare about seven between them, so a tier's first
/// frame on Ultra (64 layers) and the scene's passes with their own target sets come to several hundred; the kernel
/// modules' chains declare some 260 a view (CM4, seam S4; 1024 before).
pub const MAX_ACCESSES: usize = 2048;
/// The colour attachments of one pass at most (WebGPU's `maxColorAttachments`).
pub const MAX_COLOUR_ATTACHMENTS: usize = 8;

/// What went wrong with a frame's declarations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GraphErrorKind {
    /// More passes, resources or accesses than the graph's room ([`MAX_PASSES`], [`MAX_RESOURCES`],
    /// [`MAX_ACCESSES`]).
    TooMany,
    /// A second `create` of a name this frame.
    CreatedTwice,
    /// A name used and created by no pass this frame.
    NeverCreated,
    /// A name used by a pass before the pass that creates it.
    CreatedAfterUse,
    /// A read, or an attachment's load, of a resource no earlier pass wrote.
    ReadBeforeWrite,
    /// A pass using one name twice, or with two depth attachments.
    UsedTwice,
    /// A depth attachment of a colour format, or a colour attachment of a depth format.
    WrongFormatForAttachment,
    /// A storage access of a texture whose format no storage texture has (`TextureFormat::stores`).
    WrongFormatForStorage,
    /// A pass whose attachments differ in size or sample count.
    AttachmentsDiffer,
    /// A pass with more than [`MAX_COLOUR_ATTACHMENTS`] colour attachments.
    TooManyColourAttachments,
    /// A size relative to the surface, and no surface size.
    NoSurfaceSize,
    /// A description that is not whole: a fixed size, sample count, mip count or layer count of 0, a scale that is
    /// not positive, an empty name, a pass name with a `/`.
    BadDescription,
    /// A texture WebGPU has none of, or that this device has not (its limits, its formats), by the rule it breaks
    /// (`render_device::textures::TextureRule`): a volume of a depth format or past the device's 3D limit, more layers
    /// than it has, a compressed format whose feature it has not.
    Texture(TextureRule),
    /// The device refused a texture.
    Device(DeviceError),
    /// An access the pass's work cannot make ([`PassWork`]): an attachment or a copy in a compute pass, anything but
    /// a copy in a copy pass, a copy in a render pass.
    WrongAccessForWork,
    /// A pass `after` a pass of a later phase, or passes `after` each other in a cycle.
    BadOrder,
    /// A resolve ([`Access::Resolve`]) from what is not a multisampled colour attachment of the pass, into a
    /// multisampled texture, or between textures of different formats or sizes.
    BadResolve,
    /// A part of a resource ([`Subresource`]) it has not (layers or levels past its own, none), an attachment of more
    /// than one layer or level, a cube view of other than six layers (a cube array's not a multiple of six) or of
    /// faces that are not square, a `D2` view of more than one layer (CM2, seam S0b); a volume seen as layers, layers
    /// seen as a volume or a volume's slice attached; a storage write of more than one level or of a cube. The bytes of a buffer ([`BufferRange`]) a copy or a readback
    /// names that are not inside it, are none, or are not on 4-byte boundaries (CM3, seam S0b).
    BadSubresource,
    /// A copy pass whose sources and destinations do not pair (as many of each, in declaration order), or a pair of
    /// different formats, level sizes or layer counts, of more than one level, or of overlapping layers of one
    /// resource (CM2, seam S0b). A pair of a texture and a buffer, of one buffer with itself, or of more bytes than
    /// the destination has from its offset (CM3, seam S0b).
    BadCopy,
    /// A texture's access of a buffer (sampled, an attachment, a resolve) or a buffer's access of a texture (uniform,
    /// vertex, index, indirect, an upload, a readback); layers or levels of a buffer, bytes of a texture (D1b).
    WrongResourceKind,
    /// A sample count WebGPU does not give (1 or 4), or a multisampled texture of more than one level or layer, of a
    /// format that does not multisample, or with storage usage (D1b).
    BadSamples,
}

/// The first error of a frame's declarations: what, in which pass, of which resource (empty for none).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GraphError {
    pub kind: GraphErrorKind,
    pub pass: &'static str,
    pub resource: &'static str,
}

impl GraphError {
    /// The status [`compile`] answers for it: [`Status::Device`] for a device's refusal (a texture it would refuse
    /// too), else [`Status::BadArgument`].
    pub const fn status(&self) -> Status {
        match self.kind {
            GraphErrorKind::Texture(_) | GraphErrorKind::Device(_) => Status::Device,
            _ => Status::BadArgument,
        }
    }
}

/// What a buffer resource is made as: its size and usage (bits of `render_device::buffer_usage`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct BufferSpec {
    pub size: u64,
    pub usage: u32,
}

/// The object a [`Held`] entry holds, with what it was made as: `now` is what this frame's writes go to, `previous` a
/// history resource's other object (what a read before this frame's first write sees; `now` otherwise).
#[derive(Clone, Copy, Debug)]
enum Object {
    Texture {
        spec: TextureSpec,
        now: PooledTexture,
        previous: PooledTexture,
    },
    Buffer {
        spec: BufferSpec,
        now: PooledBuffer,
        previous: PooledBuffer,
    },
}

/// A texture or buffer the graph holds across frames: made for one resource (its owner, by name, view and creating
/// pass), and lent this frame to every resource of the same description whose uses do not overlap (aliasing). An
/// entry whose `name` is empty holds nothing.
#[derive(Clone, Copy, Debug)]
struct Held {
    name: &'static str,
    creator: &'static str,
    view: u16,
    lifetime: Lifetime,
    object: Object,
    /// Whether a resource uses it this frame.
    used: bool,
    /// The passes (by position in the order they run) between the first and last use of each resource lent it this
    /// frame.
    busy: PassSet,
    /// The graph's frame in which a pass last wrote it (0: never): history and persistent resources.
    written: u32,
    /// Whether what a read before this frame's first write sees was written by an earlier frame
    /// ([`GraphState::history_valid`]).
    valid: bool,
}

impl Held {
    const fn is_empty(&self) -> bool {
        self.name.is_empty()
    }

    /// The texture this frame's writes go to; `None` for a buffer.
    fn texture(&self) -> Option<PooledTexture> {
        match self.object {
            Object::Texture { now, .. } => Some(now),
            Object::Buffer { .. } => None,
        }
    }

    /// The texture a read before this frame's first write sees; `None` for a buffer.
    fn previous_texture(&self) -> Option<PooledTexture> {
        match self.object {
            Object::Texture { previous, .. } => Some(previous),
            Object::Buffer { .. } => None,
        }
    }

    /// The buffer this frame's writes go to, and the one a read before them sees; `None` for a texture.
    fn buffers(&self) -> Option<(PooledBuffer, PooledBuffer)> {
        match self.object {
            Object::Buffer { now, previous, .. } => Some((now, previous)),
            Object::Texture { .. } => None,
        }
    }

    /// Gives its objects back to `gpu`'s pools (both of a history resource's).
    fn release(&self, gpu: &mut GpuContext) {
        let history = self.lifetime == Lifetime::History;
        match self.object {
            Object::Texture { now, previous, .. } => {
                gpu.texture_release(now);
                if history {
                    gpu.texture_release(previous);
                }
            }
            Object::Buffer { now, previous, .. } => {
                gpu.buffer_release(now);
                if history {
                    gpu.buffer_release(previous);
                }
            }
        }
    }

    /// Swaps a history resource's two objects (a new frame).
    fn swap(&mut self) {
        match &mut self.object {
            Object::Texture { now, previous, .. } => core::mem::swap(now, previous),
            Object::Buffer { now, previous, .. } => core::mem::swap(now, previous),
        }
    }
}

/// What a pass samples: the resource's name and its texture (`view` for a bind group, `generation` for the
/// context's bind-group cache). For a part of the resource, `texture.view` is the view of that part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReadView {
    pub name: &'static str,
    pub texture: PooledTexture,
    /// The part it samples ([`Subresource::WHOLE`] unless the pass said).
    pub sub: Subresource,
    /// The view of the instance it samples ([`PassBuilder::view`]; 0, the frame's, unless a view has its own).
    pub view: u16,
    /// Whether it is the frame before's object of a history resource, asked for by name
    /// ([`PassBuilder::access_before`]).
    pub before: bool,
}

/// What a pass uses as a storage texture or in a copy: the resource's name, how, its texture (with the view of the
/// part it uses), and the part.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BoundView {
    pub name: &'static str,
    pub access: Access,
    pub texture: PooledTexture,
    /// The part it uses, resolved against the texture: a copy's first layer, layer count and level.
    pub sub: Subresource,
    /// The view of the instance it uses.
    pub view: u16,
}

/// A buffer a pass uses (D1b): the resource's name, how, the buffer (`id` for a bind group's entry or a draw's
/// vertex, index or indirect buffer, `generation` for the bind-group cache), and the view of its instance.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BufferUse {
    pub name: &'static str,
    pub access: Access,
    pub buffer: PooledBuffer,
    /// Its size in bytes, as declared.
    pub size: u64,
    /// The bytes a copy or a readback uses ([`BufferRange`], resolved against the buffer): the first, and how many.
    /// For a copy's destination, `bytes` is its room from `offset` (the copy writes as many as its source has). The
    /// whole buffer for every other access.
    pub offset: u64,
    pub bytes: u64,
    pub view: u16,
    /// As [`ReadView::before`].
    pub before: bool,
}

/// The passes one part of the frame declared ([`GraphState::mark`], [`GraphState::since`]): a pass module's
/// `setup`, so the dispatcher knows which of the frame's passes are a module's own (D1b).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PassSpan {
    first: u16,
    end: u16,
}

impl PassSpan {
    /// Whether the span holds `pass`.
    pub fn contains(&self, pass: PassId) -> bool {
        (self.first..self.end).contains(&pass.0)
    }

    /// Whether the part declared no pass.
    pub fn is_empty(&self) -> bool {
        self.first >= self.end
    }

    /// How many passes the part declared.
    pub(crate) fn len(&self) -> usize {
        usize::from(self.end.saturating_sub(self.first))
    }
}

/// A pass's targets for this frame, after [`compile`]: what its `execute` begins its render pass with and binds.
#[derive(Clone, Copy, Debug)]
pub struct PassTargets<'a> {
    /// The name the pass was declared with.
    pub name: &'static str,
    /// Its colour attachments, in declaration order, with the loads and stores declared: `RenderPassDesc::color`.
    pub colour: &'a [ColorAttachment],
    /// Its depth attachment: `RenderPassDesc::depth`.
    pub depth: Option<DepthAttachment>,
    /// What it samples, in declaration order.
    pub reads: &'a [ReadView],
    /// The attachments' size in pixels and sample count; for a pass without one, the size and sample count of the
    /// first texture it writes (a compute pass's dispatch); zero for a pass that writes nothing.
    pub size: [u32; 2],
    pub samples: u32,
    /// What it uses as a storage texture or in a copy, in declaration order (D1).
    pub bound: &'a [BoundView],
    /// The kind it declared itself as ([`PassBuilder::kind`]), and its work ([`PassBuilder::work`]).
    pub kind: Option<PassKind>,
    pub work: PassWork,
    /// Each colour attachment's resolve target, beside [`Self::colour`]: the view of the texture it is resolved into
    /// ([`PassBuilder::resolve`]), the null id for none. What `Device::render_pass_resolved` takes (D1b).
    pub resolve: &'a [TextureViewId],
    /// The buffers it uses, in declaration order (D1b).
    pub buffers: &'a [BufferUse],
    /// The view it declared itself in ([`PassBuilder::view`]; 0 unless it said).
    pub view: u16,
}

impl PassTargets<'_> {
    /// The buffer `name` (of the instance the pass uses), if the pass uses it (D1b).
    pub fn buffer(&self, name: &str) -> Option<PooledBuffer> {
        self.buffers
            .iter()
            .find(|used| used.name == name)
            .map(|used| used.buffer)
    }

    /// Whether any colour attachment is resolved ([`Self::resolve`]): the pass begins its render pass with
    /// `Device::render_pass_resolved` (or `render_pass` when not).
    pub fn resolves(&self) -> bool {
        self.resolve.iter().any(|view| !view.is_null())
    }

    /// The texture of `name`, if the pass samples it.
    pub fn read(&self, name: &str) -> Option<PooledTexture> {
        self.reads
            .iter()
            .find(|read| read.name == name)
            .map(|read| read.texture)
    }

    /// The texture of `name`, if the pass uses it as a storage texture or in a copy.
    pub fn bound(&self, name: &str) -> Option<PooledTexture> {
        self.bound
            .iter()
            .find(|bound| bound.name == name)
            .map(|bound| bound.texture)
    }

    /// A copy pass's copies, in declaration order: its n-th copy source into its n-th copy destination, whole layers
    /// of one level each ([`PassBuilder::copy`]; [`compile`] checked that they pair). What [`copy`] performs.
    pub fn copies(&self) -> impl Iterator<Item = TextureCopy> + '_ {
        let of = |wanted: fn(&Access) -> bool| {
            self.bound.iter().filter(move |bound| wanted(&bound.access))
        };
        of(|access| matches!(access, Access::CopySource))
            .zip(of(|access| matches!(access, Access::CopyDestination)))
            .map(|(source, destination)| TextureCopy {
                source: source.texture.texture,
                source_mip: source.sub.base_mip,
                source_layer: source.sub.base_layer,
                destination: destination.texture.texture,
                destination_mip: destination.sub.base_mip,
                destination_layer: destination.sub.base_layer,
                layers: source.sub.layer_count,
            })
    }

    /// A copy pass's buffer copies, in declaration order (CM3, seam S0b): the bytes of its n-th buffer copy source
    /// into its n-th buffer copy destination at its offset ([`PassBuilder::copy_buffer`]; [`compile`] checked that
    /// they pair and fit). What [`copy`] performs, after [`Self::copies`].
    pub fn buffer_copies(&self) -> impl Iterator<Item = BufferCopy> + '_ {
        let of = |wanted: Access| {
            self.buffers
                .iter()
                .filter(move |used| used.access == wanted)
        };
        of(Access::CopySource)
            .zip(of(Access::CopyDestination))
            .map(|(source, destination)| BufferCopy {
                source: source.buffer.id,
                source_offset: source.offset,
                destination: destination.buffer.id,
                destination_offset: destination.offset,
                size: source.bytes,
            })
    }

    /// The bytes of `name` the pass reads back ([`PassBuilder::readback`]), if it does: the buffer, the first byte
    /// and how many (CM3, seam S0b).
    pub fn read_back(&self, name: &str) -> Option<(PooledBuffer, u64, u64)> {
        self.buffers
            .iter()
            .find(|used| used.name == name && used.access == Access::Readback)
            .map(|used| (used.buffer, used.offset, used.bytes))
    }
}

/// Records `pass`'s copies into `encoder`, in declaration order: its texture copies ([`PassTargets::copies`])
/// through [`Device::texture_copy`], then its buffer copies ([`PassTargets::buffer_copies`]; CM3, seam S0b) through
/// [`Device::buffer_copy`]. The work of a copy pass ([`PassWork::Copy`]), which the dispatcher runs where the pass's
/// `execute` would begin a render pass. Returns how many it recorded: 0 for a culled pass, one not declared this
/// frame, or a frame whose compile failed. A device's refusal stops at the copy it refused (the ones before it are
/// recorded).
pub fn copy<D: Device>(
    state: &GraphState,
    pass: PassId,
    device: &mut D,
    encoder: EncoderId,
) -> Result<u32, DeviceError> {
    let Some(targets) = state.targets(pass) else {
        return Ok(0);
    };
    let mut count = 0;
    for copy in targets.copies() {
        device.texture_copy(encoder, &copy)?;
        count += 1;
    }
    for copy in targets.buffer_copies() {
        device.buffer_copy(encoder, &copy)?;
        count += 1;
    }
    Ok(count)
}

/// Asks `device` to read back the bytes of `name` that `pass` declared it reads back ([`PassBuilder::readback`];
/// CM3, seam S0b), recorded into `encoder` after the pass's work: [`Device::readback_request`], whose answer is taken
/// in a later frame, under `channel` (whose bytes these are, in the caller's numbering) and `frame` (the caller's
/// frame number), both carried to the answer untouched. `None` for a culled pass, one not declared this frame, a
/// frame whose compile failed, or a name the pass does not read back: nothing is asked. The device's refusal
/// otherwise (every readback slot in use is `DeviceError::OutOfMemory`: the caller asks again a later frame).
pub fn readback<D: Device>(
    state: &GraphState,
    pass: PassId,
    name: &str,
    device: &mut D,
    encoder: EncoderId,
    channel: u32,
    frame: u32,
) -> Result<Option<ReadbackId>, DeviceError> {
    let Some((buffer, offset, size)) = state
        .targets(pass)
        .and_then(|targets| targets.read_back(name))
    else {
        return Ok(None);
    };
    device
        .readback_request(
            encoder,
            &ReadbackDesc {
                source: buffer.id,
                offset,
                size,
                channel,
                frame,
            },
        )
        .map(Some)
}

/// The graph's state across frames: the declarations, the textures held, the compiled targets.
#[derive(Debug, Default)]
pub struct GraphState {
    /// The surface's size in pixels: what [`Size::Surface`] resolves to.
    surface: [u32; 2],
    /// The camera's internal size, or 0 for the surface's: what [`Size::Internal`] resolves to.
    internal: [u32; 2],
    passes: Vec<PassDecl>,
    resources: Vec<ResourceDecl>,
    accesses: Vec<AccessDecl>,
    /// The frame's first declaration error.
    error: Option<GraphError>,
    /// Whether this frame's declarations compiled.
    ok: bool,
    // compile's columns
    /// A spec a resource (a placeholder for a buffer).
    specs: Vec<TextureSpec>,
    /// A buffer resource's size and usage (empty for a texture).
    buffer_specs: Vec<BufferSpec>,
    /// A resource's first writer (pass index), or `u16::MAX`.
    written: Vec<u16>,
    /// An access's resource index.
    resolved: Vec<u16>,
    /// A resource's index in `held`, or `u16::MAX` for one no pass that runs uses.
    slots: Vec<u16>,
    /// A resource's passes this frame, by position in the order they run, from its first to its last use by a pass
    /// that runs (every pass for a history or persistent resource): what aliasing compares.
    spans: Vec<PassSet>,
    /// The passes that run this frame (by index); the rest are culled.
    live: PassSet,
    held: Vec<Held>,
    /// The epoch of the device `held` is of.
    epoch: u32,
    /// The frames compiled, the first 1: what [`Held::written`] counts in.
    frames: u32,
    compiled: Vec<Compiled>,
    colour: Vec<ColorAttachment>,
    /// Each colour attachment's resolve target, beside `colour`.
    resolve: Vec<TextureViewId>,
    reads: Vec<ReadView>,
    bound: Vec<BoundView>,
    buffer_uses: Vec<BufferUse>,
    /// The passes in the order they run: a pass's index at each position.
    order: Vec<u16>,
    /// A pass's position in `order`, by index.
    rank: Vec<u16>,
}

impl GraphState {
    /// Sets the surface's size, what [`Size::Surface`] and [`Size::Scaled`] resolve to from the next [`compile`]:
    /// the present surface's configured size (`present_surface_configure`, D23). A size of 0 leaves surface-relative
    /// resources undeclarable ([`GraphErrorKind::NoSurfaceSize`]).
    pub fn set_surface_size(&mut self, width: u32, height: u32) {
        self.surface = [width, height];
    }

    /// The surface's size, as last set.
    pub fn surface_size(&self) -> [u32; 2] {
        self.surface
    }

    /// Sets the camera's internal size, what [`Size::Internal`] and [`Size::InternalScaled`] resolve to from the next
    /// [`compile`]: the output size times the upscaler's largest scale (ADR 0780 §1.8 `maxScale`). 0 (the default)
    /// makes it the surface's size.
    pub fn set_internal_size(&mut self, width: u32, height: u32) {
        self.internal = [width, height];
    }

    /// The internal size [`Size::Internal`] resolves to: as set, or the surface's.
    pub fn internal_size(&self) -> [u32; 2] {
        if self.internal.contains(&0) {
            self.surface
        } else {
            self.internal
        }
    }

    /// `pass`'s targets for this frame: `None` before [`compile`], after a compile that failed, for
    /// [`PassId::NONE`] or a pass not declared this frame, and for a pass culled this frame ([`Self::culled`]): its
    /// `execute` then does nothing.
    pub fn targets(&self, pass: PassId) -> Option<PassTargets<'_>> {
        if !self.ok || !self.runs(usize::from(pass.0)) {
            return None;
        }
        self.targets_of(usize::from(pass.0))
    }

    /// The passes that run this frame, in the order they run (their phases, kinds and `after`s; declaration order
    /// for passes that name none), with their names; none before [`compile`] or after it failed. A culled pass is
    /// not among them.
    pub fn order(&self) -> impl Iterator<Item = (PassId, &'static str)> + '_ {
        let count = if self.ok { self.order.len() } else { 0 };
        self.order[..count]
            .iter()
            .map(|&at| usize::from(at))
            .filter(|&at| self.runs(at))
            .map(|at| (PassId(at as u16), self.passes[at].name))
    }

    /// Whether `pass` was declared this frame and culled by its compile: nothing it writes is read by a pass that
    /// runs, and it is not a root (see the module's notes).
    pub fn culled(&self, pass: PassId) -> bool {
        let at = usize::from(pass.0);
        self.ok && at < self.passes.len() && !self.runs(at)
    }

    /// The passes declared this frame that its compile culled.
    pub fn culled_count(&self) -> u32 {
        if !self.ok {
            return 0;
        }
        self.passes.len() as u32 - self.live.len()
    }

    /// Whether the pass at `at` runs this frame.
    fn runs(&self, at: usize) -> bool {
        self.live.contains(at)
    }

    /// The held entry of view `view`'s instance of resource `name` this frame, after [`compile`]; `None` for a
    /// resource no pass that runs uses.
    fn held_of(&self, name: &str, view: u16) -> Option<&Held> {
        if !self.ok {
            return None;
        }
        let at = self
            .resources
            .iter()
            .position(|r| r.name == name && r.view == view)?;
        self.held.get(usize::from(self.slots[at]))
    }

    /// The texture of resource `name` this frame, after [`compile`]: what its writes go to. `None` for a resource
    /// only culled passes use, and for a buffer. The frame's instance (view 0); [`Self::texture_in`] another view's.
    pub fn texture(&self, name: &str) -> Option<PooledTexture> {
        self.texture_in(name, 0)
    }

    /// The texture of view `view`'s instance of `name` ([`PassBuilder::view`]; D1b).
    pub fn texture_in(&self, name: &str, view: u16) -> Option<PooledTexture> {
        self.held_of(name, view).and_then(Held::texture)
    }

    /// The texture a read of resource `name` before this frame's first write sees: for a history resource, what the
    /// frame before wrote ([`Lifetime::History`]); for any other, [`Self::texture`]'s.
    pub fn previous(&self, name: &str) -> Option<PooledTexture> {
        self.previous_in(name, 0)
    }

    /// [`Self::previous`] of view `view`'s instance of `name` (D1b).
    pub fn previous_in(&self, name: &str, view: u16) -> Option<PooledTexture> {
        self.held_of(name, view).and_then(Held::previous_texture)
    }

    /// The buffer of resource `name` this frame, after [`compile`]: what its writes go to (D1b). `None` for a buffer
    /// only culled passes use, and for a texture. The frame's instance; [`Self::buffer_in`] another view's.
    pub fn buffer(&self, name: &str) -> Option<PooledBuffer> {
        self.buffer_in(name, 0)
    }

    /// The buffer of view `view`'s instance of `name` (D1b).
    pub fn buffer_in(&self, name: &str, view: u16) -> Option<PooledBuffer> {
        self.held_of(name, view)
            .and_then(Held::buffers)
            .map(|(now, _)| now)
    }

    /// The buffer a read of `name` before this frame's first write sees: a history buffer's of the frame before, any
    /// other's [`Self::buffer`] (D1b).
    pub fn previous_buffer(&self, name: &str) -> Option<PooledBuffer> {
        self.held_of(name, 0)
            .and_then(Held::buffers)
            .map(|(_, previous)| previous)
    }

    /// Which object of the GPU context view `view`'s instance of `name` is this frame, after [`compile`]: a number that
    /// is another whenever the object is (a new device, a new size, one given back and made again). `None` for a
    /// resource no pass that runs uses.
    pub(crate) fn object_in(&self, name: &str, view: u16) -> Option<(u32, u32)> {
        self.held_of(name, view).map(|held| match held.object {
            Object::Texture { now, .. } => (now.slot, now.generation),
            Object::Buffer { now, .. } => (now.slot, now.generation),
        })
    }

    /// Where the passes declared so far this frame end: what a part of the frame (the dispatcher, around a pass
    /// module's `setup`) keeps before it declares, to ask [`Self::since`] after (D1b).
    pub fn mark(&self) -> u16 {
        self.passes.len() as u16
    }

    /// The passes declared since `mark` ([`Self::mark`]).
    pub fn since(&self, mark: u16) -> PassSpan {
        PassSpan {
            first: mark,
            end: self.passes.len() as u16,
        }
    }

    /// Whether a read of history or persistent resource `name` before this frame's first write sees what an earlier
    /// frame wrote: for a history resource, that the frame before wrote it into a texture of this description, on
    /// this device; for a persistent one, that a frame wrote it since it was made. False on its first frame, after a
    /// resize or a new device, for a frame resource, and before [`compile`]. A pass reading a history that is not
    /// valid starts it again (TAA's reset).
    pub fn history_valid(&self, name: &str) -> bool {
        self.history_valid_in(name, 0)
    }

    /// [`Self::history_valid`] of view `view`'s instance of `name` (D1b): each camera's TAA history is its own.
    pub fn history_valid_in(&self, name: &str, view: u16) -> bool {
        self.held_of(name, view).is_some_and(|held| held.valid)
    }

    /// The frame's first declaration error, or that of its compile; `None` when it compiled.
    pub fn error(&self) -> Option<GraphError> {
        self.error
    }

    /// Records `error` as the frame's, if it is the first.
    fn fail(&mut self, error: GraphError) {
        if self.error.is_none() {
            self.error = Some(error);
        }
    }

    /// Records `error` as the frame's: a declaration error found by who brackets the declarations (the core frame's
    /// dispatcher, of a kind that declared more passes than it said it would: `passes::kinds`). [`compile`] then
    /// answers its status and no pass runs. It is the frame's error when there is none yet, and in place of a
    /// [`GraphErrorKind::TooMany`]: that one names whichever pass found the graph full, and this one says why.
    pub(crate) fn refuse(&mut self, error: GraphError) {
        if matches!(
            self.error,
            None | Some(GraphError {
                kind: GraphErrorKind::TooMany,
                ..
            })
        ) {
            self.error = Some(error);
        }
    }
}

/// The colour attachments of a frame at most, over every pass (and their resolve targets beside them): each is an
/// access, so never more than [`MAX_ACCESSES`], however many passes.
const COLOUR_ROOM: usize = if MAX_ACCESSES < MAX_PASSES * MAX_COLOUR_ATTACHMENTS {
    MAX_ACCESSES
} else {
    MAX_PASSES * MAX_COLOUR_ATTACHMENTS
};

/// Grows `columns` to hold `room` without allocating again; `false` when refused.
fn room<T>(columns: &mut Vec<T>, room: usize) -> bool {
    columns
        .try_reserve(room.saturating_sub(columns.len()))
        .is_ok()
}

/// Grows the graph's declarations and compiled columns to their fixed room ([`MAX_PASSES`], [`MAX_RESOURCES`],
/// [`MAX_ACCESSES`]), from `frame_begin`. The only place the graph allocates; once grown, nothing.
pub fn reserve(state: &mut GraphState, _capacities: &Capacities) -> Status {
    let grown = room(&mut state.passes, MAX_PASSES)
        && room(&mut state.compiled, MAX_PASSES)
        && room(&mut state.resources, MAX_RESOURCES)
        && room(&mut state.specs, MAX_RESOURCES)
        && room(&mut state.buffer_specs, MAX_RESOURCES)
        && room(&mut state.buffer_uses, MAX_ACCESSES)
        && room(&mut state.resolve, COLOUR_ROOM)
        && room(&mut state.written, MAX_RESOURCES)
        && room(&mut state.slots, MAX_RESOURCES)
        && room(&mut state.spans, MAX_RESOURCES)
        && room(&mut state.held, MAX_RESOURCES)
        && room(&mut state.accesses, MAX_ACCESSES)
        && room(&mut state.resolved, MAX_ACCESSES)
        && room(&mut state.reads, MAX_ACCESSES)
        && room(&mut state.bound, MAX_ACCESSES)
        && room(&mut state.order, MAX_PASSES)
        && room(&mut state.rank, MAX_PASSES)
        && room(&mut state.colour, COLOUR_ROOM);
    if grown {
        Status::Ok
    } else {
        Status::MemoryRefused
    }
}

/// Starts the frame's declarations (the dispatcher's first call): forgets the last frame's passes, resources and
/// error; the textures stay held until [`compile`] finds them undeclared. Allocates nothing.
pub fn begin(state: &mut GraphState, _frame: &FrameContext) {
    state.passes.clear();
    state.resources.clear();
    state.accesses.clear();
    state.error = None;
    state.ok = false;
    state.live = PassSet::EMPTY;
}

/// Compiles the frame's declarations, after every pass's `setup`: checks them (the rules in the module's notes),
/// resolves each texture's size against the surface, keeps the textures still declared as they were, gives back
/// those no longer declared and takes the new or changed ones from `gpu`'s pool on `device` (labelled
/// `<pass>/target/<name>`), and lays out each pass's attachments and reads. Allocates nothing on the core's heap.
///
/// Returns `Ok`, or the error's status ([`GraphError::status`]), kept as [`GraphState::error`]: then no pass has
/// targets and the dispatcher runs none this frame. Nothing declared is `Ok`.
pub fn compile<D: Device>(
    state: &mut GraphState,
    _frame: &mut FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) -> Status {
    match state.compile_frame(gpu, device) {
        Ok(()) => {
            state.ok = true;
            Status::Ok
        }
        Err(error) => {
            state.fail(error);
            state.ok = false;
            error.status()
        }
    }
}
