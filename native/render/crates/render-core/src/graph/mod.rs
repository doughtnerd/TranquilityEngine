//! The frame graph, v0 (task C6; design row C6 of `docs/design/0827-render-core/core-frame.md` §5,
//! `architecture.md` §4 and §10 "Frame-graph passes as data"): the core frame's passes declare, each frame, the
//! textures they make, write and read, by name ([`names`]); the graph checks the declarations, takes the textures from
//! the GPU context's pool, and gives each pass its attachments and the views of what it reads.
//!
//! # A frame of the graph, as the dispatcher drives it (`render_core::passes::execute_core_frame`)
//!
//! 1. [`begin`]: forget the last frame's declarations (the textures stay held);
//! 2. each pass's `setup(&mut State, &mut GraphState, &FrameContext)`, in frame order, declares itself with
//!    [`GraphState::add_pass`] and keeps the [`PassId`] it gets;
//! 3. [`compile`]: check the declarations, size and take the textures, lay out each pass's targets;
//! 4. each pass's `execute`, in the same order, asks [`GraphState::targets`] for its [`PassTargets`].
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
//! **Order.** Passes run in the order they were added; v0 adds no reordering. **Textures** live across frames: a
//! resource declared again with the same description, by the same pass, keeps its texture (a steady frame makes
//! nothing); a changed description (a resize) gives the old one back to the pool and takes a new one; a resource no
//! longer declared is given back, and the context destroys it after its keep-frames ([`crate::gpu::KEEP_FRAMES`])
//! unless a frame asks for it again. Each texture and its view are labelled `<creating pass>/target/<name>`.
//!
//! **What D1 adds without changing a call a pass makes** (`architecture.md` §10): a phase and `after` on the builder
//! (passes that make neither keep declaration order), pass kinds (compute, copy, full-screen: raster stays the
//! default), more [`Access`] kinds (storage, copy), more [`Size`] sources (the view's internal size), history and
//! persistent lifetimes on [`TextureDecl`] (frame stays the default), aliasing of textures whose lifetimes do not
//! overlap, and culling of a pass nothing reads. **The culling rule is fixed here**: a pass that writes no graph
//! resource (present, which draws to the surface; a readback) is a root of the frame and never culled.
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
use render_device::{ColorAttachment, DepthAttachment, Device, DeviceError};

use crate::gpu::{GpuContext, PooledTexture, TextureSpec};
use crate::FrameContext;

mod compile;
mod declare;
pub mod names;

pub use compile::TARGET_FEATURE;
pub use declare::{Access, PassBuilder, PassId, Size, TextureDecl};

use compile::Compiled;
use declare::{AccessDecl, PassDecl, ResourceDecl};

/// The passes a frame declares at most.
pub const MAX_PASSES: usize = 64;
/// The resources a frame declares at most (the GPU context's texture pool holds as many without growing).
pub const MAX_RESOURCES: usize = crate::gpu::TEXTURE_SLOTS;
/// The accesses (attachments and reads) a frame declares at most, over every pass.
pub const MAX_ACCESSES: usize = 512;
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
    /// A pass whose attachments differ in size or sample count.
    AttachmentsDiffer,
    /// A pass with more than [`MAX_COLOUR_ATTACHMENTS`] colour attachments.
    TooManyColourAttachments,
    /// A size relative to the surface, and no surface size.
    NoSurfaceSize,
    /// A description that is not whole: a fixed size, sample count, mip count or layer count of 0, a scale that is
    /// not positive, an empty name, a pass name with a `/`.
    BadDescription,
    /// The device refused a texture.
    Device(DeviceError),
}

/// The first error of a frame's declarations: what, in which pass, of which resource (empty for none).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GraphError {
    pub kind: GraphErrorKind,
    pub pass: &'static str,
    pub resource: &'static str,
}

impl GraphError {
    /// The status [`compile`] answers for it: [`Status::Device`] for a device's refusal, else
    /// [`Status::BadArgument`].
    pub const fn status(&self) -> Status {
        match self.kind {
            GraphErrorKind::Device(_) => Status::Device,
            _ => Status::BadArgument,
        }
    }
}

/// A texture the graph holds across frames.
#[derive(Clone, Copy, Debug)]
struct Held {
    name: &'static str,
    creator: &'static str,
    spec: TextureSpec,
    texture: PooledTexture,
    used: bool,
}

/// What a pass samples: the resource's name and its texture (`view` for a bind group, `generation` for the
/// context's bind-group cache).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReadView {
    pub name: &'static str,
    pub texture: PooledTexture,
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
    /// The attachments' size in pixels and sample count; zero for a pass without one.
    pub size: [u32; 2],
    pub samples: u32,
}

impl PassTargets<'_> {
    /// The texture of `name`, if the pass samples it.
    pub fn read(&self, name: &str) -> Option<PooledTexture> {
        self.reads
            .iter()
            .find(|read| read.name == name)
            .map(|read| read.texture)
    }
}

/// The graph's state across frames: the declarations, the textures held, the compiled targets.
#[derive(Debug, Default)]
pub struct GraphState {
    /// The surface's size in pixels: what [`Size::Surface`] resolves to.
    surface: [u32; 2],
    passes: Vec<PassDecl>,
    resources: Vec<ResourceDecl>,
    accesses: Vec<AccessDecl>,
    /// The frame's first declaration error.
    error: Option<GraphError>,
    /// Whether this frame's declarations compiled.
    ok: bool,
    // compile's columns
    /// A spec a resource.
    specs: Vec<TextureSpec>,
    /// A resource's first writer (pass index), or `u16::MAX`.
    written: Vec<u16>,
    /// An access's resource index.
    resolved: Vec<u16>,
    /// A resource's index in `held`.
    slots: Vec<u16>,
    held: Vec<Held>,
    /// The epoch of the device `held` is of.
    epoch: u32,
    compiled: Vec<Compiled>,
    colour: Vec<ColorAttachment>,
    reads: Vec<ReadView>,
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

    /// `pass`'s targets for this frame: `None` before [`compile`], after a compile that failed, and for
    /// [`PassId::NONE`] or a pass not declared this frame.
    pub fn targets(&self, pass: PassId) -> Option<PassTargets<'_>> {
        if !self.ok {
            return None;
        }
        self.targets_of(usize::from(pass.0))
    }

    /// The passes that run this frame, in order, with their names; none before [`compile`] or after it failed.
    pub fn order(&self) -> impl Iterator<Item = (PassId, &'static str)> + '_ {
        let count = if self.ok { self.passes.len() } else { 0 };
        self.passes[..count]
            .iter()
            .enumerate()
            .map(|(at, pass)| (PassId(at as u16), pass.name))
    }

    /// The texture of resource `name` this frame, after [`compile`].
    pub fn texture(&self, name: &str) -> Option<PooledTexture> {
        if !self.ok {
            return None;
        }
        let at = self.resources.iter().position(|r| r.name == name)?;
        Some(self.held[usize::from(self.slots[at])].texture)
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
}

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
        && room(&mut state.written, MAX_RESOURCES)
        && room(&mut state.slots, MAX_RESOURCES)
        && room(&mut state.held, MAX_RESOURCES)
        && room(&mut state.accesses, MAX_ACCESSES)
        && room(&mut state.resolved, MAX_ACCESSES)
        && room(&mut state.reads, MAX_ACCESSES)
        && room(&mut state.colour, MAX_PASSES * MAX_COLOUR_ATTACHMENTS);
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
