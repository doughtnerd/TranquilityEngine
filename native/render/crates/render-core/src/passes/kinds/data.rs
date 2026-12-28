//! **A kind's own data** (CM3's task S0f; ruling R111): the buffers a kind's chunks read beside what the templates
//! bind (a skin kernel's matrices, a terrain's patches, a crowd's agents), for every pass that draws records. Nothing
//! else in `passes/` numbers a binding of a kind's.
//!
//! # Where they are
//!
//! **Bindings [`FIRST`] to 11 of group 2**, the instances' group, in all four templates: up to [`MOST`] read-only
//! storage buffers, in the order the kind states them ([`DataLayout`], [`super::Kind::data_layout`]) and its records
//! name them ([`super::DrawRecord::data`]). The kind's module-scope chunk declares them
//! (`@group(2) @binding(8) var<storage, read> ...`, in its `Vertex` chunk for the scene passes and its `CasterVertex`
//! chunk for the casters); the templates declare nothing there, so a kind with no data composes to the bytes it did
//! before. Group 2 is already a record's own to choose (a kind's instance buffer is bound there in place of the
//! pass's), so a draw with data sets no group more than a draw without: its group 2 holds the instances and the data.
//! A fifth group does not exist (WebGPU's default is four), and one group shared by every kind would count every
//! kind's buffers against one stage.
//!
//! **The layout is chosen by the key's kind.** A pipeline's group 2 is its family's own entries (the scene passes':
//! the instance records; the casters': the worlds and the fades) and then the data of the kind its key names
//! ([`Groups::of`]). Two kinds that state the same data share a layout object; a kind with none has the family's own
//! layout, the one every draw had before. The key already holds the kind, so the layout adds nothing to it.
//!
//! # The limit
//!
//! WebGPU's default is [`STAGE_STORAGE`] storage buffers a shader stage, counted over every group of a pipeline.
//! What the templates bind themselves:
//!
//! | Family | Vertex stage | Fragment stage |
//! |---|---|---|
//! | the scene passes (geometry, colour) | 1 (the instance records) | 0 |
//! | the casters (cascades, spot and point maps) | 2 (the worlds, the fades) | 0 |
//!
//! Every buffer of a kind is read by the vertex stage, and by the fragment stage too when the kind says so
//! ([`DataLayout::fragment`]), so a kind's four leave the vertex stage at 5 (scene) or 6 (casters) of 8 and the
//! fragment stage at 4 of 8 at most. **A template that adds a storage buffer keeps `STAGE_STORAGE - MOST` as its own
//! most** in each stage (the families assert theirs where they make their layouts).
//!
//! **Past it: a named refusal.** A kind that states more than [`MOST`] buffers, or a fragment bit for a buffer it
//! does not have, fails the frame with the graph's error `TooMany` naming the kind ([`super::Kind::NAME`]) and
//! `data_layout` (the dispatcher's check, as for `passes_wanted`); nothing of that kind is drawn.
//!
//! **Two kinds of one key kind: a named refusal too.** The layout goes by the key's kind, so of two kinds with one
//! [`super::Kind::KEY`] the first in the table states the layout. When a later one states other data, its records
//! would name a different number of buffers than the layout and be left out with nothing said; so the dispatcher
//! fails the frame with the graph's error `UsedTwice` naming the first kind and `data_layout` (the same place, the
//! same way as `TooMany`: a table that cannot be drawn as written is said of whose it is, every frame). Kinds of one
//! key kind that state the same data (the meshes' two, which state none) draw as before.
//!
//! # A record's buffers
//!
//! A record names its data in the order of the kind's layout ([`super::DrawRecord::with_data`]): buffers the kind
//! holds or buffers of the graph by name. A pass that draws the record declares its read of a graph buffer
//! ([`super::Buffers::declare`]), so the draw is ordered after the pass that wrote it and that pass is kept. A record
//! that leaves a buffer of its kind's layout unnamed is left out, as a record whose buffer the pass does not have.
//!
//! # When the layouts are made
//!
//! Each family notes the frame's kinds before any pass draws ([`Groups::note`]: the scene's plan, a shadow pass's
//! `setup`) and makes the layouts its kinds want where it makes its own, the first time it draws on a device
//! ([`Groups::attach`], [`Groups::make`]): before any key of that device's generation is asked for, so a key is never
//! described without its layout. The frame's kinds are a static table (`passes/kinds`).

use render_device::{
    shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingType,
    Device,
};

use super::Kinds;

/// The binding of a kind's first buffer in group 2; the others follow it.
pub const FIRST: u32 = 8;
/// The buffers a kind has at most: bindings 8 to 11.
pub const MOST: usize = 4;
/// The storage buffers a shader stage may read (WebGPU's default `maxStorageBuffersPerShaderStage`): the number a
/// pass spec's stage is held to as well (`graph::spec::PassSpec::check`).
pub const STAGE_STORAGE: usize = crate::graph::spec::STAGE_STORAGE_MOST;
/// The storage buffers a family's own layouts may show one stage, so that a kind's [`MOST`] still fit beside them.
pub const OWN_STORAGE_MOST: usize = STAGE_STORAGE - MOST;

/// The entries a family's own group 2 has at most (the casters' two).
const OWN_ENTRIES_MOST: usize = 2;

/// The data a kind's chunks read ([the module's notes](self)): how many buffers, and which of them the fragment
/// stage reads too. What a kind states never changes while it draws (its pipelines are built with it).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DataLayout {
    /// The buffers, at bindings [`FIRST`] on: [`MOST`] at most.
    pub count: u8,
    /// Bit `i`: buffer `i` is read by the fragment stage as well as the vertex stage.
    pub fragment: u8,
}

impl DataLayout {
    /// No data: the family's own group 2.
    pub const NONE: DataLayout = DataLayout {
        count: 0,
        fragment: 0,
    };

    /// `count` buffers, each read by the vertex stage.
    pub const fn buffers(count: u8) -> DataLayout {
        DataLayout { count, fragment: 0 }
    }

    /// This layout with buffer `buffer` read by the fragment stage too (a buffer the layout does not have: it no
    /// longer fits).
    pub const fn with_fragment(self, buffer: u8) -> DataLayout {
        let bit = if buffer < 8 { 1 << buffer } else { u8::MAX };
        DataLayout {
            count: self.count,
            fragment: self.fragment | bit,
        }
    }

    /// Whether the layout is inside the limit: [`MOST`] buffers at most, and no fragment bit beyond them.
    pub const fn fits(&self) -> bool {
        self.count as usize <= MOST && self.fragment >> self.count == 0
    }

    /// The layout's place among the [`SHAPES`] (0: no data); `None` when it does not fit.
    const fn shape(&self) -> Option<u8> {
        if self.fits() {
            Some((1 << self.count) - 1 + self.fragment)
        } else {
            None
        }
    }
}

/// The layouts a family has at most: its own, and one for each count of buffers and each set of them the fragment
/// stage reads.
const SHAPES: usize = (1 << (MOST + 1)) - 1;

/// A key kind whose layout does not fit: never bound.
const REFUSED: u8 = u8::MAX;

/// How many buffers shape `shape` has.
const fn count_of(shape: u8) -> usize {
    (shape as u32 + 1).ilog2() as usize
}

/// The entries of the group 2 of shape `shape` in a family whose own entries are `own`, written into `out`; returns
/// how many. `None` for more own entries than [`OWN_ENTRIES_MOST`].
fn entries(
    own: &[BindGroupLayoutEntry],
    shape: u8,
    out: &mut [BindGroupLayoutEntry; OWN_ENTRIES_MOST + MOST],
) -> Option<usize> {
    if own.len() > OWN_ENTRIES_MOST {
        return None;
    }
    out[..own.len()].copy_from_slice(own);
    let count = count_of(shape);
    let fragment = shape + 1 - (1 << count);
    for buffer in 0..count {
        let mut visibility = shader_stage::VERTEX;
        if fragment & (1 << buffer) != 0 {
            visibility |= shader_stage::FRAGMENT;
        }
        out[own.len() + buffer] = BindGroupLayoutEntry {
            binding: FIRST + buffer as u32,
            visibility,
            // the size a kind's chunk reads is its own: the device holds a bound buffer to it when it draws
            ty: BindingType::StorageBuffer {
                read_only: true,
                dynamic_offset: false,
                min_size: 0,
            },
        };
    }
    Some(own.len() + count)
}

/// One family's group 2 layouts ([the module's notes](self)): which each key kind draws with, and those on the
/// device. Plain data: a pass that describes pipelines without the family's state keeps a copy.
#[derive(Clone, Copy, Debug)]
pub(in crate::passes) struct Groups {
    /// Each key kind's shape (0: no data; [`REFUSED`]).
    shapes: [u8; 256],
    /// Bit `s`: a kind noted so far has shape `s`.
    wanted: u32,
    /// Bit `s`: shape `s`'s layout is on the device.
    made: u32,
    /// The layouts on the device, by shape; shape 0 is the family's own.
    layouts: [BindGroupLayoutId; SHAPES],
}

impl Default for Groups {
    fn default() -> Self {
        Groups {
            shapes: [0; 256],
            wanted: 0,
            made: 0,
            layouts: [BindGroupLayoutId::NULL; SHAPES],
        }
    }
}

impl Groups {
    /// Notes what the frame's kinds state: of two kinds with one key kind the first in the table, as for its hooks.
    /// Two kinds of one key kind that state different data never draw: the dispatcher fails the frame naming the
    /// first ([the module's notes](self), "Two kinds of one key kind"), so what is noted here is every such kind's.
    /// No device, no allocation.
    pub fn note<K: Kinds>(&mut self, kinds: &K) {
        let Groups { shapes, wanted, .. } = self;
        *shapes = [0; 256];
        let mut seen = [0u32; 8];
        kinds.each_data(&mut |key: u8, layout: DataLayout| {
            let (word, bit) = (usize::from(key) / 32, 1u32 << (key % 32));
            if seen[word] & bit != 0 {
                return;
            }
            seen[word] |= bit;
            match layout.shape() {
                Some(0) => {}
                Some(shape) => {
                    shapes[usize::from(key)] = shape;
                    *wanted |= 1 << shape;
                }
                None => shapes[usize::from(key)] = REFUSED,
            }
        });
    }

    /// A new device, whose layout of the family's own group 2 is `own`: the layouts of the device before are dead
    /// with it.
    pub fn attach(&mut self, own: BindGroupLayoutId) {
        self.layouts = [BindGroupLayoutId::NULL; SHAPES];
        self.layouts[0] = own;
        self.made = 0;
    }

    /// Makes on `device` the layouts the kinds noted want that it does not have yet, each the family's `own` entries
    /// and then the data's, labelled `label`. False when the device refused one. A frame that wants none new calls
    /// no device.
    pub fn make<D: Device>(
        &mut self,
        device: &mut D,
        label: &str,
        own: &[BindGroupLayoutEntry],
    ) -> bool {
        let mut missing = self.wanted & !self.made;
        while missing != 0 {
            let shape = missing.trailing_zeros() as u8;
            missing &= missing - 1;
            let mut list = [BindGroupLayoutEntry {
                binding: 0,
                visibility: 0,
                ty: BindingType::StorageBuffer {
                    read_only: true,
                    dynamic_offset: false,
                    min_size: 0,
                },
            }; OWN_ENTRIES_MOST + MOST];
            let Some(count) = entries(own, shape, &mut list) else {
                return false;
            };
            let Ok(layout) = device.bind_group_layout_create(&BindGroupLayoutDesc {
                label,
                entries: &list[..count],
            }) else {
                return false;
            };
            self.layouts[usize::from(shape)] = layout;
            self.made |= 1 << shape;
        }
        true
    }

    /// The group 2 a draw of key kind `kind` is made with: its layout, and how many buffers of the kind's it binds
    /// from [`FIRST`] on. `None` for a kind whose layout does not fit, and before the layout is on the device.
    pub fn of(&self, kind: u8) -> Option<(BindGroupLayoutId, usize)> {
        let shape = self.shapes[usize::from(kind)];
        let layout = *self.layouts.get(usize::from(shape))?;
        if layout.is_null() {
            None
        } else {
            Some((layout, count_of(shape)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{DataLayout, MOST, OWN_STORAGE_MOST, STAGE_STORAGE};

    #[test]
    fn a_layout_fits_up_to_four_buffers_with_fragment_bits_only_for_those_it_has() {
        for count in 0..=MOST as u8 {
            let mut layout = DataLayout::buffers(count);
            assert!(layout.fits(), "{count} buffers");
            for buffer in 0..count {
                layout = layout.with_fragment(buffer);
                assert!(layout.fits(), "{count} buffers, the fragment stage reads {buffer}");
            }
            assert_eq!(u32::from(layout.fragment), (1u32 << count) - 1);
            // a fragment bit for a buffer the layout does not have
            assert!(!DataLayout::buffers(count).with_fragment(count).fits());
            assert!(!DataLayout::buffers(count).with_fragment(200).fits());
        }
        assert_eq!(DataLayout::NONE, DataLayout::buffers(0));
        // past the limit
        assert!(!DataLayout::buffers(MOST as u8 + 1).fits());
        assert!(!DataLayout::buffers(u8::MAX).fits());
        // a kind's four beside a family's own are inside WebGPU's default
        assert_eq!(OWN_STORAGE_MOST + MOST, STAGE_STORAGE);
    }
}
