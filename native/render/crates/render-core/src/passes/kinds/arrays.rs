//! **A draw's own textures as 2D arrays** (CM3's seam S0i): a kind states which of the two textures its draws name
//! ([`super::DrawRecord::with_textures`]; the material's own slots 10 and 11, bindings 22 and 24 of group 1) are 2D
//! arrays, and every pass that draws its records builds its pipelines and binds its draws with them as arrays. An
//! impostor's atlas of views and a terrain's layers are its users; the texture table makes the arrays
//! (`gpu/textures.rs`: `texture_alloc` with a layer count, a write that names its layer).
//!
//! # Where the shape is
//!
//! **In group 1's layout, chosen by the key's kind**, as group 2's is for a kind's data ([`super::data`]): a
//! pipeline's group 1 is its family's own (the scene passes': the surface, then the material's own; the casters': the
//! cutout's, then the material's own) with the texture at each slot the kind states an array as a
//! `texture_2d_array<f32>` in place of a `texture_2d<f32>` ([`Groups::of`]). The key already holds the kind, so the
//! shape adds no bit to a key; a kind that states none has the family's own layout and composes, keys and binds to
//! the bytes it did before. The kind's chunk declares the binding (`@group(1) @binding(22) var …:
//! texture_2d_array<f32>;`, in its `Vertex` chunk for the scene passes and its `CasterVertex` chunk for the
//! casters): the templates declare nothing there, as for a material's own textures, which their owners declare.
//! Of two kinds with one [`super::Kind::KEY`] the first in the table states the shape, as for its hooks.
//!
//! # What a draw binds
//!
//! A record of a kind that states an array **always binds a group of its own** (the row's entries with the kind's
//! shape), never the row's shared group, which is the plain layout's: so the families' memos of a draw's group hold
//! the shape beside the row and the textures (two draws of one row and one pair of textures, one of an array kind
//! and one not, are two groups of two layouts). The context's cache keys a group by its layout, so they never meet.
//!
//! At a slot stated as an array (`registry::own::entries`):
//!
//! - a texture the record names there is bound through its 2D array view (`GpuContext::array_binding`): an array's
//!   whole view, or a one-layer texture's view of its one layer;
//! - a record that names none there binds a one-layer white array (what its material row names in that slot is not
//!   read: a row's textures are plain);
//! - a texture that is not whole is not bound: the record is left out, counted and named, as a plain one is.
//!
//! At a plain slot, **an array is not bound** (WebGPU refuses a view dimension the layout does not state): a record
//! or a row that names one there is left out, counted, and named with the reason (`own::Short::Shape`).
//!
//! # When the layouts are made
//!
//! As [`super::data`]'s: a family notes the frame's kinds before any pass draws ([`Groups::note`]) and makes the
//! layouts they want where it makes its own ([`Groups::attach`], which keeps the family's entries, and
//! [`Groups::make`]), before any key of that device's generation is asked for.

use render_device::{
    BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingType, Device,
    SamplerBinding, TextureViewDimension,
};
use render_shader::geometry::bind;

use super::Kinds;

/// Which of a draw's own textures a kind's draws bind as 2D arrays ([the module's notes](self)).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrawTextures {
    /// Bit `n`: the draw's own texture `n` (`bind::DRAW_TEXTURE_SLOTS[n]`) is a 2D array.
    arrays: u8,
}

impl DrawTextures {
    /// Both plain: what every kind states that says nothing.
    pub const PLAIN: DrawTextures = DrawTextures { arrays: 0 };

    /// This statement with the draw's own texture `n` (0: slot 10; 1: slot 11) a 2D array. `n` past the last is
    /// nothing.
    pub const fn with_array(self, n: usize) -> DrawTextures {
        if n < bind::DRAW_TEXTURES {
            DrawTextures {
                arrays: self.arrays | 1 << n,
            }
        } else {
            self
        }
    }

    /// Bit `n`: the draw's own texture `n` is a 2D array.
    pub const fn arrays(self) -> u8 {
        self.arrays
    }
}

/// The layouts a family has at most: its own, and one for each set of the draw's own textures that are arrays.
const SHAPES: usize = 1 << bind::DRAW_TEXTURES;
/// The most entries a family's group 1 has (the scene passes': 26).
const ENTRIES_MOST: usize = crate::gpu::MAX_ENTRIES;

/// One family's group 1 layouts ([the module's notes](self)): which each key kind draws with, and those on the
/// device. Plain data: a pass that describes pipelines without the family's state keeps a copy.
#[derive(Clone, Copy, Debug)]
pub(in crate::passes) struct Groups {
    /// Each key kind's shape (bit `n`: its draws' own texture `n` is an array; 0: the family's own layout).
    shapes: [u8; 256],
    /// Bit `s`: a kind noted so far has shape `s`.
    wanted: u8,
    /// Bit `s`: shape `s`'s layout is on the device.
    made: u8,
    /// The layouts on the device, by shape; shape 0 is the family's own.
    layouts: [BindGroupLayoutId; SHAPES],
    /// The family's own entries of group 1 (shape 0's), kept from [`Self::attach`] for the layouts made later, and
    /// how many.
    own: [BindGroupLayoutEntry; ENTRIES_MOST],
    own_count: usize,
}

/// An entry of no meaning: what the unused places of a list hold.
pub(in crate::passes) const NO_ENTRY: BindGroupLayoutEntry = BindGroupLayoutEntry {
    binding: 0,
    visibility: 0,
    ty: BindingType::Sampler(SamplerBinding::Filtering),
};

impl Default for Groups {
    fn default() -> Self {
        Groups {
            shapes: [0; 256],
            wanted: 0,
            made: 0,
            layouts: [BindGroupLayoutId::NULL; SHAPES],
            own: [NO_ENTRY; ENTRIES_MOST],
            own_count: 0,
        }
    }
}

impl Groups {
    /// Notes what the frame's kinds state: of two kinds with one key kind the first in the table, as for its hooks.
    /// No device, no allocation.
    pub fn note<K: Kinds>(&mut self, kinds: &K) {
        let Groups { shapes, wanted, .. } = self;
        *shapes = [0; 256];
        let mut seen = [0u32; 8];
        kinds.each_draw_textures(&mut |key: u8, stated: DrawTextures| {
            let (word, bit) = (usize::from(key) / 32, 1u32 << (key % 32));
            if seen[word] & bit != 0 {
                return;
            }
            seen[word] |= bit;
            let shape = stated.arrays() & (SHAPES as u8 - 1);
            shapes[usize::from(key)] = shape;
            *wanted |= 1 << shape;
        });
    }

    /// A new device, whose layout of the family's own group 1 is `layout`, made of `entries` (kept: an array
    /// kind's layout is these with its slots' textures as arrays): the layouts of the device before are dead with
    /// it. More entries than a group has are not kept, and no array layout is then made.
    pub fn attach(&mut self, layout: BindGroupLayoutId, entries: &[BindGroupLayoutEntry]) {
        self.layouts = [BindGroupLayoutId::NULL; SHAPES];
        self.layouts[0] = layout;
        self.made = 1;
        self.own_count = if entries.len() <= ENTRIES_MOST {
            self.own[..entries.len()].copy_from_slice(entries);
            entries.len()
        } else {
            0
        };
    }

    /// Makes on `device` the layouts the kinds noted want that it does not have yet, each the family's own entries
    /// with the textures of the shape's slots as 2D arrays, labelled `label`. False when the device refused one. A
    /// frame that wants none new calls no device.
    pub fn make<D: Device>(&mut self, device: &mut D, label: &str) -> bool {
        let mut missing = self.wanted & !self.made;
        while missing != 0 {
            let shape = missing.trailing_zeros() as u8;
            missing &= missing - 1;
            if self.own_count == 0 {
                return false;
            }
            let mut list = self.own;
            for (n, slot) in bind::DRAW_TEXTURE_SLOTS.iter().enumerate() {
                if shape & (1 << n) == 0 {
                    continue;
                }
                let binding = bind::own_texture(*slot);
                for entry in list[..self.own_count]
                    .iter_mut()
                    .filter(|entry| entry.binding == binding)
                {
                    if let BindingType::Texture { dimension, .. } = &mut entry.ty {
                        *dimension = TextureViewDimension::D2Array;
                    }
                }
            }
            let Ok(layout) = device.bind_group_layout_create(&BindGroupLayoutDesc {
                label,
                entries: &list[..self.own_count],
            }) else {
                return false;
            };
            self.layouts[usize::from(shape)] = layout;
            self.made |= 1 << shape;
        }
        true
    }

    /// The shape of key kind `kind`'s draws: bit `n`, their own texture `n` is a 2D array.
    pub fn arrays(&self, kind: u8) -> u8 {
        self.shapes[usize::from(kind)]
    }

    /// The layout of shape `arrays` ([`Self::arrays`]); `None` before it is on the device.
    pub fn layout(&self, arrays: u8) -> Option<BindGroupLayoutId> {
        let layout = *self.layouts.get(usize::from(arrays))?;
        (!layout.is_null()).then_some(layout)
    }

    /// The group 1 a draw of key kind `kind` is made with; `None` before its layout is on the device.
    pub fn of(&self, kind: u8) -> Option<BindGroupLayoutId> {
        self.layout(self.arrays(kind))
    }
}

#[cfg(test)]
mod tests {
    use super::DrawTextures;

    #[test]
    fn a_statement_names_the_draws_two_textures_and_no_other() {
        assert_eq!(DrawTextures::PLAIN.arrays(), 0);
        assert_eq!(DrawTextures::default(), DrawTextures::PLAIN);
        assert_eq!(DrawTextures::PLAIN.with_array(0).arrays(), 1);
        assert_eq!(DrawTextures::PLAIN.with_array(1).arrays(), 2);
        assert_eq!(DrawTextures::PLAIN.with_array(0).with_array(1).arrays(), 3);
        assert_eq!(DrawTextures::PLAIN.with_array(2), DrawTextures::PLAIN);
    }
}
