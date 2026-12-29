//! The bind-group cache: one group a set of entries. A group is asked for by its layout and entries, each entry
//! with the **generation** of what it binds ([`super::PooledBuffer::generation`], [`super::PooledTexture::generation`],
//! or the caller's own count for a resource the context did not make); the same layout, entries and generations
//! answer the same group, and a generation that changed answers a new one. A group not asked for in a while is
//! destroyed by [`super::GpuContext::collect`], unless it was asked for as one to keep
//! ([`super::GpuContext::bind_group_kept`]: a group over a part of a buffer that the frames come back to); one that
//! binds a pool object the pool destroys goes with it, kept or not.
//!
//! Kept in columns: a key hash a slot, the layout, the frame last asked for, and the entries in a flat column of
//! [`MAX_ENTRIES`] a slot. A lookup goes through [`Index`], an open-addressed table from the key hash to the slots
//! that hold it, kept up to date where a slot is filled and emptied: O(1) expected, with no allocation and no walk
//! of the slots, then the entries of a slot whose hash matches are compared. An empty slot is found on a stack of
//! them, not by a walk; only when no slot is empty or new does [`Groups::room`] look for the one asked for longest
//! ago, on a miss that makes a device group anyway.

use alloc::vec::Vec;

use render_device::{BindGroupId, BindGroupLayoutId, BindingResource};

use super::label::Fnv;

/// The most entries a cached group has. A group of more is refused. 32 since seam S0h (16 before): a material's
/// group is its record, its four textures with their samplers, then its own block and eight more textures with
/// theirs (layout revision 12's columns), 26 entries.
pub const MAX_ENTRIES: usize = 32;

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
    /// The slots that hold a group, by their hash.
    index: Index,
    /// Slots emptied since they were last given out by [`Self::room`], most recent last. One may have been filled
    /// again since (an emptied slot is filled at once when [`Self::room`] chose it to give up): `room` skips it.
    free: Vec<u32>,
    /// Whether the slot is on [`Self::free`], so it is there at most once and the stack never outgrows the slots.
    listed: Vec<bool>,
    /// Whether the slot's group is kept while what it binds lives ([`super::GpuContext::bind_group_kept`]): not
    /// destroyed for not being asked for. Cleared when the slot is emptied.
    pub(crate) kept: Vec<bool>,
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
        self.free.reserve(slots.saturating_sub(self.free.len()));
        self.listed.reserve(more);
        self.kept.reserve(more);
        self.index.reserve(slots);
    }

    pub(crate) fn len(&self) -> usize {
        self.groups.len()
    }

    pub(crate) fn entries_of(&self, slot: usize) -> &[BindEntry] {
        let first = slot * MAX_ENTRIES;
        &self.entries[first..first + usize::from(self.counts[slot])]
    }

    /// The slot holding the group of these entries: the index's slots of `hash`, then their layout and entries.
    pub(crate) fn find(
        &self,
        hash: u64,
        layout: BindGroupLayoutId,
        entries: &[BindEntry],
    ) -> Option<usize> {
        self.index.find(hash, |slot| {
            !self.groups[slot].is_null()
                && self.layouts[slot] == layout
                && self.entries_of(slot) == entries
        })
    }

    /// An empty slot, else a new one while that allocates nothing, else the one asked for longest ago before `frame`
    /// (its group to destroy), else none. The empty slot comes off [`Self::free`]; only the last case walks the
    /// slots, and it comes only on a miss with every slot held.
    pub(crate) fn room(&mut self, frame: u32) -> Option<usize> {
        while let Some(slot) = self.free.pop() {
            let slot = slot as usize;
            self.listed[slot] = false;
            if self.groups[slot].is_null() {
                return Some(slot);
            }
        }
        let len = self.len();
        let has_room = self.hashes.capacity() > len
            && self.layouts.capacity() > len
            && self.groups.capacity() > len
            && self.counts.capacity() > len
            && self.used.capacity() > len
            && self.listed.capacity() > len
            && self.kept.capacity() > len
            && self.entries.capacity() >= (len + 1) * MAX_ENTRIES
            && self.index.fits(len + 1);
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
        self.listed.push(false);
        self.kept.push(false);
        self.entries
            .extend(core::iter::repeat_n(BindEntry::default(), MAX_ENTRIES));
        // the index keeps room for every slot at a load of at most one half
        self.index.reserve(self.len());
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
        if !self.groups[slot].is_null() {
            // filled over a group the caller did not empty: that one is forgotten (the caller destroys it)
            self.index.remove(self.hashes[slot], slot as u32);
            self.held -= 1;
        }
        self.hashes[slot] = hash;
        self.layouts[slot] = layout;
        self.groups[slot] = group;
        self.counts[slot] = entries.len() as u8;
        self.used[slot] = frame;
        let first = slot * MAX_ENTRIES;
        self.entries[first..first + entries.len()].copy_from_slice(entries);
        self.held += 1;
        self.index.insert(hash, slot as u32);
    }

    /// Empties the slot, returning its group (to destroy, unless its device is gone).
    pub(crate) fn empty(&mut self, slot: usize) -> BindGroupId {
        let group = core::mem::replace(&mut self.groups[slot], BindGroupId::NULL);
        if !group.is_null() {
            self.held -= 1;
            self.index.remove(self.hashes[slot], slot as u32);
            if !self.listed[slot] {
                self.listed[slot] = true;
                self.free.push(slot as u32);
            }
        }
        self.counts[slot] = 0;
        self.kept[slot] = false;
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

/// The index's empty entry.
const EMPTY: u32 = u32::MAX;

/// Key hashes to the slots holding them: open addressing over a power-of-two table with linear probing, as the
/// pipeline manager's `pipeline::index` (whose approach this is), with removal by backward shift, since a slot is
/// emptied and filled again. Two slots may hold the same hash (two key sets that collide): a lookup tries each
/// until its caller's test passes. The table keeps a load of at most one half of the slots it was reserved for.
#[derive(Debug, Default)]
struct Index {
    hashes: Vec<u64>,
    slots: Vec<u32>,
    len: usize,
}

/// A 64-bit mix (splitmix64's finaliser, as `pipeline::index`): hashes that differ in a low bit land apart.
fn mix(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

impl Index {
    /// The table's size for `count` entries at a load of at most one half.
    fn size_for(count: usize) -> usize {
        (count.max(4) * 2).next_power_of_two()
    }

    /// Room for `count` entries at a load of at most one half. Allocates only when the table must grow, and then
    /// moves every entry into the new one.
    fn reserve(&mut self, count: usize) {
        let want = Self::size_for(count);
        if self.slots.len() >= want {
            return;
        }
        let hashes = core::mem::replace(&mut self.hashes, alloc::vec![0; want]);
        let slots = core::mem::replace(&mut self.slots, alloc::vec![EMPTY; want]);
        self.len = 0;
        for (hash, slot) in hashes.into_iter().zip(slots) {
            if slot != EMPTY {
                self.insert(hash, slot);
            }
        }
    }

    /// Whether `count` entries fit at a load of at most one half without growing.
    fn fits(&self, count: usize) -> bool {
        self.slots.len() >= Self::size_for(count)
    }

    fn mask(&self) -> usize {
        self.slots.len() - 1
    }

    fn home(&self, hash: u64) -> usize {
        mix(hash) as usize & self.mask()
    }

    /// The first slot of `hash` for which `is` holds.
    fn find(&self, hash: u64, mut is: impl FnMut(usize) -> bool) -> Option<usize> {
        if self.slots.is_empty() {
            return None;
        }
        let mask = self.mask();
        let mut at = self.home(hash);
        loop {
            let slot = self.slots[at];
            if slot == EMPTY {
                return None;
            }
            if self.hashes[at] == hash && is(slot as usize) {
                return Some(slot as usize);
            }
            at = (at + 1) & mask;
        }
    }

    /// Puts `slot` in under `hash`. The table has room ([`Self::reserve`] for every slot).
    fn insert(&mut self, hash: u64, slot: u32) {
        debug_assert!((self.len + 1) * 2 <= self.slots.len());
        let mask = self.mask();
        let mut at = self.home(hash);
        while self.slots[at] != EMPTY {
            at = (at + 1) & mask;
        }
        self.hashes[at] = hash;
        self.slots[at] = slot;
        self.len += 1;
    }

    /// Takes `slot` out from under `hash`; nothing when it is not in. The entries after it in its run move back over
    /// the hole when their home allows, so no lookup ever stops short of an entry (no tombstones).
    fn remove(&mut self, hash: u64, slot: u32) {
        if self.slots.is_empty() {
            return;
        }
        let mask = self.mask();
        let mut hole = self.home(hash);
        loop {
            match self.slots[hole] {
                EMPTY => return,
                held if held == slot && self.hashes[hole] == hash => break,
                _ => hole = (hole + 1) & mask,
            }
        }
        let mut next = (hole + 1) & mask;
        while self.slots[next] != EMPTY {
            // the entry at `next` may fill the hole when the hole is on its probe path: no further from its home
            let distance = next.wrapping_sub(self.home(self.hashes[next])) & mask;
            if next.wrapping_sub(hole) & mask <= distance {
                self.hashes[hole] = self.hashes[next];
                self.slots[hole] = self.slots[next];
                hole = next;
            }
            next = (next + 1) & mask;
        }
        self.slots[hole] = EMPTY;
        self.len -= 1;
    }
}

#[cfg(test)]
mod tests {
    use render_device::{BindGroupId, BindGroupLayoutId, BindingResource, SamplerId};

    use super::{BindEntry, Groups};

    fn entry(n: u32) -> [BindEntry; 1] {
        [BindEntry {
            binding: 0,
            resource: BindingResource::Sampler(SamplerId(n + 1)),
            generation: n,
        }]
    }

    /// Fills group `n` the way the context does: `room`, `empty`, `fill`.
    fn put(groups: &mut Groups, n: u32, hash: u64, frame: u32) -> usize {
        let slot = groups.room(frame).unwrap_or_else(|| groups.push());
        groups.empty(slot);
        groups.fill(
            slot,
            hash,
            BindGroupLayoutId(1),
            &entry(n),
            BindGroupId(n + 1),
            frame,
        );
        slot
    }

    /// A hash with many collisions: only 64 values for every `n`, so most groups share a hash with dozens of others.
    fn colliding(n: u32) -> u64 {
        u64::from(n % 64) << 40
    }

    fn found(groups: &Groups, n: u32) -> Option<BindGroupId> {
        groups
            .find(colliding(n), BindGroupLayoutId(1), &entry(n))
            .map(|slot| groups.groups[slot])
    }

    #[test]
    fn thousands_of_groups_are_found_after_evictions_and_refills_whatever_their_hashes_share() {
        let mut groups = Groups::default();
        groups.reserve(128);
        const N: u32 = 4096;
        for n in 0..N {
            put(&mut groups, n, colliding(n), 1);
        }
        assert_eq!(groups.held, N);
        for n in 0..N {
            assert_eq!(found(&groups, n), Some(BindGroupId(n + 1)), "group {n}");
        }
        // empty every third group, as `collect` and a destroyed pool object do
        for slot in (0..groups.len()).step_by(3) {
            groups.empty(slot);
        }
        let gone: alloc::vec::Vec<u32> = (0..N).filter(|n| found(&groups, *n).is_none()).collect();
        assert_eq!(gone.len(), N.div_ceil(3) as usize);
        for n in 0..N {
            let want = (!gone.contains(&n)).then_some(BindGroupId(n + 1));
            assert_eq!(found(&groups, n), want, "group {n} after the empties");
        }
        // fill the emptied slots again with new groups: no slot is added, and every group is found where it is
        let len = groups.len();
        for n in N..N + gone.len() as u32 {
            put(&mut groups, n, colliding(n), 2);
        }
        assert_eq!(groups.len(), len, "the emptied slots were used");
        for n in (0..N + gone.len() as u32).filter(|n| !gone.contains(n)) {
            let slot = groups
                .find(colliding(n), BindGroupLayoutId(1), &entry(n))
                .expect("found");
            assert_eq!(groups.groups[slot], BindGroupId(n + 1), "group {n}");
            assert_eq!(groups.entries_of(slot), entry(n));
        }
        // evictions, as the context gives up a slot when none is empty: the slot is emptied and filled at once with
        // another group. One slot is emptied for good first: `room` finds it past the evicted slots it skips.
        let kept_empty = 1;
        let lost = groups.groups[kept_empty].0 - 1;
        groups.empty(kept_empty);
        let mut evicted = alloc::vec::Vec::new();
        for (at, slot) in (2..groups.len()).step_by(5).enumerate() {
            let victim = groups.groups[slot].0 - 1;
            assert!(!groups.empty(slot).is_null());
            let n = 100_000 + at as u32;
            groups.fill(
                slot,
                colliding(n),
                BindGroupLayoutId(1),
                &entry(n),
                BindGroupId(n + 1),
                3,
            );
            evicted.push((victim, n));
        }
        for &(victim, n) in &evicted {
            assert_eq!(found(&groups, victim), None, "evicted group {victim}");
            assert_eq!(found(&groups, n), Some(BindGroupId(n + 1)), "group {n}");
        }
        assert_eq!(found(&groups, lost), None);
        assert_eq!(
            groups.room(4),
            Some(kept_empty),
            "the empty slot, not an evicted one"
        );
        // every group still held is found, and only where it is
        for slot in 0..groups.len() {
            let group = groups.groups[slot];
            if group.is_null() {
                continue;
            }
            let entries: alloc::vec::Vec<BindEntry> = groups.entries_of(slot).to_vec();
            assert_eq!(
                groups.find(groups.hashes[slot], BindGroupLayoutId(1), &entries),
                Some(slot)
            );
        }
    }

    #[test]
    fn a_lookup_of_a_reserved_cache_allocates_nothing_and_an_emptied_slot_is_found_without_a_walk()
    {
        let mut groups = Groups::default();
        groups.reserve(128);
        for n in 0..128 {
            put(&mut groups, n, colliding(n), 1);
        }
        let capacity = (groups.index.hashes.capacity(), groups.free.capacity());
        groups.empty(77);
        assert_eq!(groups.room(2), Some(77), "the slot just emptied");
        for n in 0..128 {
            let _ = found(&groups, n);
        }
        assert_eq!(
            (groups.index.hashes.capacity(), groups.free.capacity()),
            capacity
        );
        assert_eq!(groups.len(), 128);
    }
}
