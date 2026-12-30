//! Group 1 of the two scene passes by what a draw's key declares (CM4's S3, ruling R160): the surface maps its
//! variant reads and the values and textures its code brings, **and none it has not**. The room this leaves is the
//! frame's: the lit colour pass binds the lighting inputs of every light, shadow and probe in group 3 beside it, and
//! WebGPU counts the sampled textures of a stage over all of a pipeline's layouts (16 on the least device).
//!
//! # A shape
//!
//! [`Shape`] is the set of bindings group 1 states, one bit a binding number, and which of a draw's own textures are
//! 2D arrays ([`super::kinds::arrays`]). It is read from the key, so a key holds nothing more for it: the variant
//! gives the surface maps (`GeometryVariant::material_bindings`), the key's code and its kind's chunks the rest
//! (`Shaders::own_bindings`), the kind its arrays. A pipeline is described with the layout of its key's shape, a
//! draw binds a group of the shape **of the pipeline it is drawn with**: a draw whose own pipeline is not ready is
//! drawn with its fallback, of fewer maps, and binds a group of that shape (`scene::ready`).
//!
//! # When the layouts are made
//!
//! The frame's plan names the shapes its draws' keys have ([`Shapes::want`]), the dispatcher makes the layouts that
//! are missing before the pipelines move along ([`Shapes::make`]), and a row whose maps came whole since makes its
//! own as it is bound. A frame that names none new asks the device for nothing and allocates nothing.
//!
//! # Over the device's textures
//!
//! A shape whose textures do not fit beside the frame's ([`Shapes::fits`]: the device's `max_sampled_textures`, less
//! the frame group's) has no layout. Its material is refused by name (`own::Short::Room`), its draws skipped and
//! counted, in both passes: a surface in the depth and not in the picture would be a hole.

use alloc::vec::Vec;

use render_device::{
    BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingType, Device,
    TextureViewDimension,
};
use render_shader::geometry::{bind, GeometryVariant, MATERIAL_TEXTURES};
use render_shader::kind::Hooks;

use super::kinds::{arrays, Kinds};
use super::shader_key::{self, Of};
use crate::gpu::MAX_ENTRIES;

/// The bindings group 1 states and which of a draw's own textures are arrays: see the module's notes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Shape(u32);

/// Bit `ARRAYS + n` of a shape: the draw's own texture `n` is a 2D array. Above every binding of group 1.
const ARRAYS: u32 = 30;
const _: () = assert!(ARRAYS as usize + bind::DRAW_TEXTURES <= 32);
const _: () = assert!(bind::own_sampler(bind::OWN_TEXTURE_FIRST + bind::OWN_TEXTURES as u32 - 1) < ARRAYS);

/// The bindings of group 1 that are textures: the surface's four, then a material's own eight.
const TEXTURES: u32 = {
    let mut set = 0;
    let mut at = 0;
    while at < MATERIAL_TEXTURES.len() {
        set |= 1 << MATERIAL_TEXTURES[at].binding;
        at += 1;
    }
    let mut at = 0;
    while at < bind::OWN_TEXTURES as u32 {
        set |= 1 << bind::own_texture(bind::OWN_TEXTURE_FIRST + at);
        at += 1;
    }
    set
};

impl Shape {
    /// No binding at all: no draw's.
    pub const NONE: Shape = Shape(0);

    /// The shape of a key of `variant` whose code states `own` ([`Shapes::own_of`]).
    pub fn of(variant: GeometryVariant, own: u32) -> Shape {
        Shape(variant.material_bindings() | own)
    }

    /// Whether group 1 states `binding`.
    pub fn has(self, binding: u32) -> bool {
        binding < ARRAYS && self.0 & (1 << binding) != 0
    }

    /// Bit `n`: the draw's own texture `n` is a 2D array.
    pub fn arrays(self) -> u8 {
        (self.0 >> ARRAYS) as u8
    }

    /// The sampled textures it states.
    pub fn textures(self) -> u32 {
        (self.0 & TEXTURES).count_ones()
    }
}

/// What the code of one kind of key states of group 1: found once, kept.
#[derive(Clone, Copy, Debug)]
struct Code {
    of: Of,
    hooks: Hooks,
    own: u32,
}

/// The shapes room is taken for before a frame that names a new one grows the list, and the codes.
const SHAPES_ROOM: usize = 64;

/// The scene passes' group 1 layouts: see the module's notes.
#[derive(Debug)]
pub(super) struct Shapes {
    /// Which of its draws' own textures each key kind states an array (`kinds::arrays`; its layouts are not used).
    arrays: arrays::Groups,
    /// What each code met so far states, and what was registered when they were read: another registration may give
    /// a key that had no code some.
    codes: Vec<Code>,
    registered: [usize; 3],
    /// The shapes asked for on this device, each with its layout (null: not made yet).
    layouts: Vec<(Shape, BindGroupLayoutId)>,
    /// Every entry group 1 may have, in binding order.
    entries: [BindGroupLayoutEntry; MAX_ENTRIES],
    count: usize,
    /// The textures a shape may state at most.
    room: u32,
}

impl Default for Shapes {
    fn default() -> Self {
        Shapes {
            arrays: arrays::Groups::default(),
            codes: Vec::new(),
            registered: [0; 3],
            layouts: Vec::new(),
            entries: [arrays::NO_ENTRY; MAX_ENTRIES],
            count: 0,
            room: u32::MAX,
        }
    }
}

impl Shapes {
    /// Takes room for the shapes and codes a scene has. False when there is no memory.
    pub fn reserve(&mut self) -> bool {
        self.codes.try_reserve(SHAPES_ROOM.saturating_sub(self.codes.len())).is_ok()
            && self.layouts.try_reserve(SHAPES_ROOM.saturating_sub(self.layouts.len())).is_ok()
    }

    /// Notes what the frame's kinds state, once a frame before [`Self::own_of`].
    pub fn note<K: Kinds>(&mut self, kinds: &K) {
        self.arrays.note(kinds);
        let shaders = kinds.shaders();
        let registered = [shaders.shaders.len(), shaders.plugins.len(), shaders.features.len()];
        if registered != self.registered {
            self.registered = registered;
            self.codes.clear();
        }
    }

    /// A new device of `most` sampled textures a stage, `frame` of them the frame's own: the layouts of the device
    /// before are dead with it. `entries` are all group 1 may have.
    pub fn attach(&mut self, entries: &[BindGroupLayoutEntry], most: u32, frame: u32) {
        self.layouts.clear();
        self.count = entries.len().min(MAX_ENTRIES);
        self.entries[..self.count].copy_from_slice(&entries[..self.count]);
        self.room = most.saturating_sub(frame);
    }

    /// What the code of a key of `of` states of group 1 beside the variant's maps, for [`Shape::of`]: read from its
    /// text the first time (which may grow the list), kept after.
    pub fn own_of<K: Kinds>(&mut self, kinds: &K, of: Of) -> u32 {
        let hooks = kinds.hooks(of.kind);
        // (a mesh's streams are the vertex buffers': they say nothing of group 1)
        let of = Of { streams: 0, ..of };
        if let Some(code) = self.codes.iter().find(|code| code.of == of && same(&code.hooks, &hooks)) {
            return code.own;
        }
        let own = self.read(kinds, of);
        self.codes.push(Code { of, hooks, own });
        own
    }

    /// [`Self::own_of`], read again: for a source that describes a pipeline, which holds the shapes unchanged.
    fn read<K: Kinds>(&self, kinds: &K, of: Of) -> u32 {
        let key = shader_key::scene(0, 0, of).shader;
        kinds.shaders().own_bindings(&key, &kinds.hooks(of.kind))
            | u32::from(self.arrays.arrays(of.kind)) << ARRAYS
    }

    /// Whether a group of `shape` fits beside the frame's textures on this device.
    pub fn fits(&self, shape: Shape) -> bool {
        shape.textures() <= self.room
    }

    /// The textures a shape may state at most on this device.
    pub fn room(&self) -> u32 {
        self.room
    }

    /// The device is gone: what the next one has room for is not known until [`Self::attach`].
    pub fn lose(&mut self) {
        self.room = u32::MAX;
    }

    /// Names a shape a key of this frame has. One that does not fit is not kept.
    pub fn want(&mut self, shape: Shape) {
        if self.fits(shape) && !self.layouts.iter().any(|(held, _)| *held == shape) {
            self.layouts.push((shape, BindGroupLayoutId::NULL));
        }
    }

    /// Makes on `device` the layouts named and not there yet. False when the device refused one, or before
    /// [`Self::attach`].
    pub fn make<D: Device>(&mut self, device: &mut D) -> bool {
        let entries = &self.entries[..self.count];
        for (shape, layout) in self.layouts.iter_mut().filter(|(_, layout)| layout.is_null()) {
            if entries.is_empty() {
                return false;
            }
            let mut list = [arrays::NO_ENTRY; MAX_ENTRIES];
            let mut count = 0;
            for entry in entries.iter().filter(|entry| shape.has(entry.binding)) {
                list[count] = *entry;
                for (n, slot) in bind::DRAW_TEXTURE_SLOTS.iter().enumerate() {
                    if shape.arrays() & (1 << n) != 0 && entry.binding == bind::own_texture(*slot) {
                        if let BindingType::Texture { dimension, .. } = &mut list[count].ty {
                            *dimension = TextureViewDimension::D2Array;
                        }
                    }
                }
                count += 1;
            }
            match device.bind_group_layout_create(&BindGroupLayoutDesc {
                label: "gbuffer/layout/material",
                entries: &list[..count],
            }) {
                Ok(made) => *layout = made,
                Err(_) => return false,
            }
        }
        true
    }

    /// `shape`'s layout; `None` when it is not on the device.
    pub fn layout(&self, shape: Shape) -> Option<BindGroupLayoutId> {
        self.layouts
            .iter()
            .find(|(held, layout)| *held == shape && !layout.is_null())
            .map(|(_, layout)| *layout)
    }

    /// The layout a pipeline of `variant` for a draw of `of` is described with; `None` when it is not on the device.
    pub fn of_key<K: Kinds>(
        &self,
        kinds: &K,
        variant: GeometryVariant,
        of: Of,
    ) -> Option<BindGroupLayoutId> {
        self.layout(Shape::of(variant, self.read(kinds, of)))
    }
}

/// Whether two kinds' chunks are the same texts, by where they are: a kind's are constants.
fn same(a: &Hooks, b: &Hooks) -> bool {
    render_shader::kind::Hook::ALL.iter().all(|&hook| match (a.get(hook), b.get(hook)) {
        (None, None) => true,
        (Some(a), Some(b)) => core::ptr::eq(a, b),
        _ => false,
    })
}
