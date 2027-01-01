//! The kernels of the engine's own GPU modules as pass specs (CM4, seam S4): the virtual shadow maps ([`vsm`]), the
//! distance field ([`field`]), many lights ([`lights`]) and global illumination ([`gi`]). **Everything but this file
//! is generated from the TypeScript** in `src/engine/render/` by `native/render/testdata/kernels/`; a test in
//! `npm test` (`src/engine/render/core/generatedKernels.test.ts`) fails when a text, a binding, a size or a table
//! there is no longer the one here, names the file and the line, and says the command that writes them again.
//!
//! # What a module has
//!
//! | Item | What it is |
//! |---|---|
//! | `TEXT` | every declaration of every text of the module, once; in the browser's module a marker ([`texts`]) |
//! | a [`Kernel`] a constant | a text as ranges of `TEXT`, an entry point, its bindings, the buffer that sizes it |
//! | `KERNELS`, `ORDER` | all of them; the order a frame of one camera runs them in, a list a compute pass |
//! | `DRAW_*`, `PROGRAMS` | the page raster's programs (`vsm` alone): not pass specs, a text and its bindings each |
//! | `TIERS` | what each quality makes: every [`Buffer`] and [`Texture`], and what a new buffer holds |
//! | `layout` | the TypeScript's record tables: word offsets, strides (`WORDS`), flags, capacities |
//!
//! # Making a pass of them
//!
//! ```
//! use render_core::graph::spec::{ChainSpec, Dispatch, PassSpec, Step};
//! use render_core::kernels::vsm;
//!
//! const KEYS: u8 = 0x71;
//! const KERNELS: &[PassSpec<'static>] = &[
//!     vsm::RESET.spec(KEYS, 1, &[Step { entry: vsm::RESET.entry, dispatch: Dispatch::Fixed([1, 1, 1]) }]),
//!     vsm::ARM.spec(KEYS, 2, &[Step { entry: vsm::ARM.entry, dispatch: Dispatch::Fixed([1, 1, 1]) }]),
//!     vsm::ALLOCATE.spec(KEYS, 3, &[Step { entry: vsm::ALLOCATE.entry, dispatch: vsm::ALLOCATE.sized() }]),
//! ];
//! assert!(KERNELS.iter().all(|kernel| kernel.is_valid()));
//! assert_eq!(vsm::RESET.workgroup, [64, 1, 1]);
//! ```
//!
//! The kind says how a kernel that no buffer sizes is dispatched ([`crate::graph::spec::Dispatch`]), and which views
//! and repetitions it runs for (`ChainSpec`, `chain.rs`). What it makes is the quality's:
//! `Tier::of(vsm::TIERS, "high")`, then [`Buffer::create`] and [`Texture::create`] for a camera's size, and
//! [`Buffer::start`].
//!
//! # The rules
//!
//! - **One bind group.** The TypeScript's group `g`, binding `b` is binding `100 g + b` of group 0.
//! - **Names.** A resource is `vsm.*`, `field.*`, `many_lights.*` or `gi.*`; the geometry pass's targets go by
//!   [`crate::graph::names`]. `Source::GraphOfView`: a camera's own. Two textures or buffers the TypeScript swaps each
//!   frame are one history resource: this frame's half is `Source::Graph*`, the other `Source::Before`.
//! - **`Source::Given(n)`** is what no pass makes and the kind gives, one list of textures for every module: 0 to 7 are
//!   the pages of the distance field's atlas (a texture of one voxel while there is no such page), 8 the cookies'
//!   atlas, 9 the sky's cube. The buffers are the clusters' (`vsm`), 0 to 4: arguments, instances, clusters, visible,
//!   pool. A page raster program has one texture, 0: a material's alpha or a terrain's heights.
//! - **A binding of a stride** ([`crate::graph::spec::Binding::each`]) is a slot a repetition: `vsm.params` is 512
//!   bytes a slot, slot 0 the frame's and slot `1 + view` a view's; `field.merge_params` a slot a clipmap;
//!   `gi.color_history_levels` a slot a level (`COLOR_COPY` level 0, `COLOR_DOWN_n` level `n + 1`).
//! - **Every `StorageReadWrite`** is what the text says (`read_write`), whether the kernel reads it first or not; but
//!   this frame's half of a history buffer is `StorageWrite` in the kernel that makes it from the half before, so the
//!   frame's first kernel over it is no read of what nothing wrote.
//! - Kernels of one text have one [`Kernel::module`], so a kind that keeps a module's number apart from another
//!   module's compiles it once.
//!
//! **Not here:** the debug views, many lights' reference and energy kernels. **Not in the page's download** as text:
//! the browser's module loads a module's file when a pass of it is first asked for ([`texts`]). What composes a
//! module of its own from these parts reads the text through [`texts::read`].

use crate::graph::spec::{Binding, Create, Dispatch, Made, PassSpec, Source, Start, Step, Words, STAGE_STORAGE_MOST};
use crate::graph::{BufferDecl, Lifetime, TextureDecl};
use render_device::TextureFormat;

pub mod field;
pub mod gi;
pub mod lights;
pub mod texts;
pub mod vsm;

/// One compute kernel, generated.
#[derive(Clone, Copy, Debug)]
pub struct Kernel {
    /// Its spec's name, `<module>.<kernel>`.
    pub name: &'static str,
    pub label: &'static str,
    pub entry: &'static str,
    /// What its entry point says of `@workgroup_size`.
    pub workgroup: [u32; 3],
    /// The buffer that holds its group counts and the byte they are at, when a kernel before it writes them.
    pub sized_by: Option<(&'static str, u64)>,
    /// The module's `TEXT`, and the parts of it that are this kernel's.
    pub text: &'static str,
    pub parts: &'static [[u32; 2]],
    /// Its text's number in the module, from 1.
    pub module: u32,
    /// In the order of their numbers.
    pub bindings: &'static [Binding],
}

impl Kernel {
    /// The kernel as a pass spec that runs `steps` (one, of [`Self::entry`]), its pipeline key `first_key` of the
    /// range `keys`. What it creates, uploads and reads back is the caller's to add, or its chain's.
    pub const fn spec<'a>(&self, keys: u8, first_key: u32, steps: &'a [Step<'a>]) -> PassSpec<'a> {
        let mut spec = PassSpec::compute(self.name, self.label, keys);
        spec.first_key = first_key;
        spec.steps = steps;
        spec.bindings = self.bindings;
        spec.module = self.text;
        spec.parts = self.parts;
        spec.shared = self.module;
        let mut storage = 0;
        let mut at = 0;
        while at < self.bindings.len() {
            storage += self.bindings[at].bind.is_storage() as usize;
            at += 1;
        }
        if storage > STAGE_STORAGE_MOST {
            spec.storage_most = storage;
        }
        spec
    }

    /// The dispatch of a kernel a buffer sizes ([`Self::sized_by`]); none of the groups of one that no buffer does.
    pub const fn sized(&self) -> Dispatch {
        match self.sized_by {
            Some((name, offset)) => Dispatch::Indirect {
                source: Source::Graph(name),
                offset,
                stride: 0,
            },
            None => Dispatch::Fixed([0; 3]),
        }
    }
}

/// One program of the page raster, generated: what a render pipeline is made of besides its vertex streams.
#[derive(Clone, Copy, Debug)]
pub struct Program {
    pub name: &'static str,
    pub label: &'static str,
    /// The vertex entry point, and the fragment one where the program has it (it draws depth alone).
    pub entry: &'static str,
    pub fragment: Option<&'static str>,
    pub text: &'static str,
    pub parts: &'static [[u32; 2]],
    pub module: u32,
    pub bindings: &'static [Binding],
}

/// A buffer a quality makes: `base + each * ceil(width / tile) * ceil(height / tile)` bytes for a camera of
/// `width * height` (the largest it may draw, not what it draws this frame); `tile` 0: `base`, whatever the camera.
#[derive(Clone, Copy, Debug)]
pub struct Buffer {
    pub name: &'static str,
    /// Whether each camera has its own.
    pub of_view: bool,
    pub lifetime: Lifetime,
    pub base: u64,
    pub each: u64,
    pub tile: u32,
    /// What a new one holds, zeros after it ([`Self::start`]).
    pub start: &'static [Words],
    /// Constant words no runs say (the blue noise): the kind uploads them when the buffer is new
    /// (`ChainSpec::uploads`, `ChainRun::is_new`). Empty for every other buffer.
    pub data: &'static [u32],
}

impl Buffer {
    /// Its bytes for a camera of `size` pixels.
    pub const fn bytes(&self, size: [u32; 2]) -> u64 {
        if self.tile == 0 {
            return self.base;
        }
        let tiles = size[0].div_ceil(self.tile) as u64 * size[1].div_ceil(self.tile) as u64;
        self.base + self.each * tiles
    }

    pub const fn create(&self, size: [u32; 2]) -> Create {
        let decl = BufferDecl::new(self.bytes(size));
        Create {
            name: self.name,
            made: Made::Buffer(match self.lifetime {
                Lifetime::Frame => decl,
                Lifetime::History => decl.history(),
                Lifetime::Persistent => decl.persistent(),
            }),
        }
    }

    /// What a new one holds, for the spec's `starts`; `None` for zeros.
    pub const fn start(&self) -> Option<Start<'static>> {
        if self.start.is_empty() {
            return None;
        }
        Some(Start {
            name: self.name,
            words: self.start,
        })
    }
}

/// A texture a quality makes.
#[derive(Clone, Copy, Debug)]
pub struct Texture {
    pub name: &'static str,
    pub of_view: bool,
    pub lifetime: Lifetime,
    pub format: TextureFormat,
    /// `None`: the camera's.
    pub size: Option<[u32; 2]>,
    /// The slices of a volume; 0 for a 2D texture.
    pub slices: u32,
    pub mips: u32,
}

impl Texture {
    pub const fn create(&self, size: [u32; 2]) -> Create {
        let [width, height] = match self.size {
            Some(size) => size,
            None => size,
        };
        let mut decl = TextureDecl::fixed(self.format, width, height).mips(self.mips);
        if self.slices != 0 {
            decl = decl.volume(self.slices);
        }
        Create {
            name: self.name,
            made: Made::Texture(match self.lifetime {
                Lifetime::Frame => decl,
                Lifetime::History => decl.history(),
                Lifetime::Persistent => decl.persistent(),
            }),
        }
    }
}

/// What a module makes at one quality.
#[derive(Clone, Copy, Debug)]
pub struct Tier {
    pub quality: &'static str,
    pub buffers: &'static [Buffer],
    pub textures: &'static [Texture],
}

impl Tier {
    /// The tier of `tiers` for `quality` (`low`, `medium`, `high`, `ultra`), or `None`: the module is off at it.
    pub fn of(tiers: &'static [Tier], quality: &str) -> Option<&'static Tier> {
        tiers.iter().find(|tier| tier.quality == quality)
    }

    const fn room(&self, views: usize) -> Room {
        let mut room = Room { resources: 0, buffers: 0, textures: 0 };
        let mut at = 0;
        while at < self.buffers.len() {
            let made = &self.buffers[at];
            let each = if made.of_view { views } else { 1 };
            room.resources += each;
            room.buffers += each * if matches!(made.lifetime, Lifetime::History) { 2 } else { 1 };
            at += 1;
        }
        at = 0;
        while at < self.textures.len() {
            let made = &self.textures[at];
            let each = if made.of_view { views } else { 1 };
            room.resources += each;
            room.textures += each * if matches!(made.lifetime, Lifetime::History) { 2 } else { 1 };
            at += 1;
        }
        room
    }

    pub fn buffer(&self, name: &str) -> Option<&'static Buffer> {
        self.buffers.iter().find(|buffer| buffer.name == name)
    }

    pub fn texture(&self, name: &str) -> Option<&'static Texture> {
        self.textures.iter().find(|texture| texture.name == name)
    }
}

/// What the four modules make ([`room`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Room {
    /// Names of the frame graph, a view's own once a view.
    pub resources: usize,
    /// Buffers and textures of the GPU context's pools: a history resource is two.
    pub buffers: usize,
    pub textures: usize,
}

/// What the four modules make for `views` cameras, each at the quality that makes the most of each kind: what the
/// graph's and the pools' room is held to (`passes/lighting/room.rs`).
pub const fn room(views: usize) -> Room {
    let modules = [vsm::TIERS, field::TIERS, lights::TIERS, gi::TIERS];
    let mut all = Room { resources: 0, buffers: 0, textures: 0 };
    let mut module = 0;
    while module < modules.len() {
        let mut most = Room { resources: 0, buffers: 0, textures: 0 };
        let mut tier = 0;
        while tier < modules[module].len() {
            let made = modules[module][tier].room(views);
            most.resources = larger(most.resources, made.resources);
            most.buffers = larger(most.buffers, made.buffers);
            most.textures = larger(most.textures, made.textures);
            tier += 1;
        }
        all.resources += most.resources;
        all.buffers += most.buffers;
        all.textures += most.textures;
        module += 1;
    }
    all
}

const fn larger(a: usize, b: usize) -> usize {
    if a > b {
        a
    } else {
        b
    }
}

/// What the generated files write their constants with.
mod prelude {
    pub(super) use super::{Buffer, Kernel, Program, Texture, Tier};
    pub(super) use crate::graph::spec::{Bind, Binding, Source, Words};
    pub(super) use crate::graph::{Lifetime, Subresource};
    pub(super) use render_device::{AddressMode, FilterMode, TextureFormat, TextureSampleType, TextureViewDimension};

    /// A float texture read through a filtering sampler, and one read by its texels.
    pub(super) const FILTERED: TextureSampleType = TextureSampleType::Float { filterable: true };
    pub(super) const LOADED: TextureSampleType = TextureSampleType::Float { filterable: false };

    pub(super) const fn sampled(sample: TextureSampleType, dimension: TextureViewDimension) -> Bind {
        Bind::Texture { sample, dimension }
    }

    pub(super) const fn stored(format: TextureFormat, dimension: TextureViewDimension) -> Bind {
        Bind::StorageTexture { format, dimension }
    }

    pub(super) const fn sampler(binding: u32, filter: FilterMode, mips: FilterMode, address: AddressMode) -> Binding {
        let bind = Bind::Sampler {
            filter,
            mips,
            address,
            compare: None,
        };
        Binding::new(binding, Source::Given(0), bind)
    }

    pub(super) const fn run(count: u32, first: u32, step: u32) -> Words {
        Words::run(count, first, step)
    }

    /// A run of every `every`th word, zeros between.
    pub(super) const fn spread(count: u32, first: u32, step: u32, every: u32) -> Words {
        Words { count, first, step, every }
    }
}
