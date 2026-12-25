//! The bind-group cache: one group a set of entries. A group is asked for by its layout and entries, each entry
//! with the **generation** of what it binds ([`super::PooledBuffer::generation`], [`super::PooledTexture::generation`],
//! or the caller's own count for a resource the context did not make); the same layout, entries and generations
//! answer the same group, and a generation that changed answers a new one. A group not asked for in a while is
//! destroyed by [`super::GpuContext::collect`]; one that binds a pool object the pool destroys goes with it.
//!
//! Kept in columns: a key hash a slot, the layout, the frame last asked for, and the entries in a flat column of
//! [`MAX_ENTRIES`] a slot. A lookup compares hashes, then the entries of a slot whose hash matches.

use alloc::vec::Vec;

use render_device::{BindGroupId, BindGroupLayoutId, BindingResource};

use super::label::Fnv;

/// The most entries a cached group has. A group of more is refused.
pub const MAX_ENTRIES: usize = 16;

/// One entry of a cached group: the binding, what it binds, and the generation of that resource.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BindEntry {
    pub binding: u32,
    pub resource: BindingResource,
    /// Steps whenever the resource behind `resource`'s id changes. The pools give it for their objects.
    pub generation: u32,
}

impl Default for BindEntry {
    fn default() -> Self {
        BindEntry {
            binding: 0,
            resource: BindingResource::Sampler(render_device::SamplerId::NULL),
            generation: 0,
        }
    }
}

/// The key of a set of entries under a layout.
pub(crate) fn key(layout: BindGroupLayoutId, entries: &[BindEntry]) -> u64 {
    let mut hash = Fnv::new();
    hash.u32(layout.0);
    hash.u32(entries.len() as u32);
    for entry in entries {
        hash.u32(entry.binding);
        hash.u32(entry.generation);
        match entry.resource {
            BindingResource::Buffer {
                buffer,
                offset,
                size,
            } => {
                hash.u32(1);
                hash.u32(buffer.0);
                hash.u64(offset);
                hash.u64(size);
            }
            BindingResource::TextureView(view) => {
                hash.u32(2);
                hash.u32(view.0);
            }
            BindingResource::Sampler(sampler) => {
                hash.u32(3);
                hash.u32(sampler.0);
            }
        }
    }
    hash.finish()
}

/// The cached groups.
#[derive(Debug, Default)]
pub(crate) struct Groups {
    pub(crate) hashes: Vec<u64>,
    pub(crate) layouts: Vec<BindGroupLayoutId>,
    /// The device's group; null when the slot is empty.
    pub(crate) groups: Vec<BindGroupId>,
    pub(crate) counts: Vec<u8>,
    pub(crate) used: Vec<u32>,
    /// [`MAX_ENTRIES`] a slot.
    pub(crate) entries: Vec<BindEntry>,
    /// How many slots hold a group.
    pub(crate) held: u32,
}

impl Groups {
    /// Room for `slots` without allocating.
    pub(crate) fn reserve(&mut self, slots: usize) {
        let more = slots.saturating_sub(self.groups.len());
        self.hashes.reserve(more);
        self.layouts.reserve(more);
        self.groups.reserve(more);
        self.counts.reserve(more);
        self.used.reserve(more);
        self.entries.reserve(more * MAX_ENTRIES);
    }

    pub(crate) fn len(&self) -> usize {
        self.groups.len()
    }

    pub(crate) fn entries_of(&self, slot: usize) -> &[BindEntry] {
        let first = slot * MAX_ENTRIES;
        &self.entries[first..first + usize::from(self.counts[slot])]
    }

    /// The slot holding the group of these entries.
    pub(crate) fn find(
        &self,
        hash: u64,
        layout: BindGroupLayoutId,
        entries: &[BindEntry],
    ) -> Option<usize> {
        (0..self.len()).find(|&slot| {
            self.hashes[slot] == hash
                && !self.groups[slot].is_null()
                && self.layouts[slot] == layout
                && self.entries_of(slot) == entries
        })
    }

    /// An empty slot, else a new one while that allocates nothing, else the one asked for longest ago before `frame`
    /// (its group to destroy), else none.
    pub(crate) fn room(&mut self, frame: u32) -> Option<usize> {
        if let Some(slot) = self.groups.iter().position(|group| group.is_null()) {
            return Some(slot);
        }
        let len = self.len();
        let has_room = self.hashes.capacity() > len
            && self.layouts.capacity() > len
            && self.groups.capacity() > len
            && self.counts.capacity() > len
            && self.used.capacity() > len
            && self.entries.capacity() >= (len + 1) * MAX_ENTRIES;
        if has_room {
            return Some(self.push());
        }
        (0..len)
            .filter(|&slot| self.used[slot] != frame)
            .max_by_key(|&slot| frame.wrapping_sub(self.used[slot]))
    }

    /// A new empty slot at the end. Allocates only past what [`Self::reserve`] made room for.
    pub(crate) fn push(&mut self) -> usize {
        self.hashes.push(0);
        self.layouts.push(BindGroupLayoutId::NULL);
        self.groups.push(BindGroupId::NULL);
        self.counts.push(0);
        self.used.push(0);
        self.entries
            .extend(core::iter::repeat_n(BindEntry::default(), MAX_ENTRIES));
        self.len() - 1
    }

    pub(crate) fn fill(
        &mut self,
        slot: usize,
        hash: u64,
        layout: BindGroupLayoutId,
        entries: &[BindEntry],
        group: BindGroupId,
        frame: u32,
    ) {
        self.hashes[slot] = hash;
        self.layouts[slot] = layout;
        self.groups[slot] = group;
        self.counts[slot] = entries.len() as u8;
        self.used[slot] = frame;
        let first = slot * MAX_ENTRIES;
        self.entries[first..first + entries.len()].copy_from_slice(entries);
        self.held += 1;
    }

    /// Empties the slot, returning its group (to destroy, unless its device is gone).
    pub(crate) fn empty(&mut self, slot: usize) -> BindGroupId {
        let group = core::mem::replace(&mut self.groups[slot], BindGroupId::NULL);
        if !group.is_null() {
            self.held -= 1;
        }
        self.counts[slot] = 0;
        group
    }

    /// Whether the slot's group binds `resource`.
    pub(crate) fn binds(&self, slot: usize, resource: Resource) -> bool {
        !self.groups[slot].is_null()
            && self
                .entries_of(slot)
                .iter()
                .any(|entry| match (entry.resource, resource) {
                    (BindingResource::Buffer { buffer, .. }, Resource::Buffer(id)) => {
                        buffer.0 == id
                    }
                    (BindingResource::TextureView(view), Resource::View(id)) => view.0 == id,
                    _ => false,
                })
    }
}

/// A pool object a group may bind.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Resource {
    Buffer(u32),
    View(u32),
}
