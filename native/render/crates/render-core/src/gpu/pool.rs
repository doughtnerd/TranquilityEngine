//! The slots of a pool, in columns: what the buffer pool and the texture pool share. A slot is empty (no object),
//! live (handed out) or free (its object kept for the next asker of the same key). A free object is handed out again
//! only from the frame after it was freed, so a pass already recorded this frame never sees its buffer written by
//! the next holder.
//!
//! Two counters a slot: the **generation** steps whenever the slot's object changes (made, destroyed, dropped with
//! its device), and is what the bind-group cache keys on; the **lease** steps whenever the object is handed out, so
//! a holder's handle releases it once and a handle kept past its release does nothing.

use alloc::vec::Vec;

/// A slot holds no object.
pub(crate) const EMPTY: u8 = 0;
/// A slot's object is handed out.
pub(crate) const LIVE: u8 = 1;
/// A slot's object waits for the next asker of its key.
pub(crate) const FREE: u8 = 2;

/// The slots of one pool. `K` is what an object must match to be handed out again (its description and label).
#[derive(Debug, Default)]
pub(crate) struct Slots<K> {
    pub(crate) keys: Vec<K>,
    /// The device's id of the slot's object; 0 when empty.
    pub(crate) ids: Vec<u32>,
    /// A second id the slot owns with its object (a texture's whole view); 0 if none.
    pub(crate) extras: Vec<u32>,
    pub(crate) states: Vec<u8>,
    /// The frame a free object was freed in.
    pub(crate) freed: Vec<u32>,
    pub(crate) generations: Vec<u32>,
    pub(crate) leases: Vec<u32>,
    /// How many slots are live.
    pub(crate) live: u32,
}

impl<K: Copy + PartialEq + Default> Slots<K> {
    /// Room for `slots` without allocating.
    pub(crate) fn reserve(&mut self, slots: usize) {
        let more = slots.saturating_sub(self.ids.len());
        self.keys.reserve(more);
        self.ids.reserve(more);
        self.extras.reserve(more);
        self.states.reserve(more);
        self.freed.reserve(more);
        self.generations.reserve(more);
        self.leases.reserve(more);
    }

    pub(crate) fn len(&self) -> usize {
        self.ids.len()
    }

    /// A free slot of `key` freed before `frame`.
    pub(crate) fn find_free(&self, key: &K, frame: u32) -> Option<usize> {
        (0..self.len()).find(|&slot| {
            self.states[slot] == FREE && self.freed[slot] != frame && self.keys[slot] == *key
        })
    }

    /// An empty slot, or a new one at the end while that allocates nothing.
    pub(crate) fn find_empty(&mut self) -> Option<usize> {
        match self.states.iter().position(|&state| state == EMPTY) {
            Some(slot) => Some(slot),
            None if self.has_room() => Some(self.push()),
            None => None,
        }
    }

    /// Whether every column has room for one more slot.
    fn has_room(&self) -> bool {
        let len = self.len();
        self.keys.capacity() > len
            && self.ids.capacity() > len
            && self.extras.capacity() > len
            && self.states.capacity() > len
            && self.freed.capacity() > len
            && self.generations.capacity() > len
            && self.leases.capacity() > len
    }

    /// The free slot freed longest ago, before `frame`: the one to give up when no slot is empty.
    pub(crate) fn oldest_free(&self, frame: u32) -> Option<usize> {
        (0..self.len())
            .filter(|&slot| self.states[slot] == FREE && self.freed[slot] != frame)
            .max_by_key(|&slot| frame.wrapping_sub(self.freed[slot]))
    }

    /// A new empty slot at the end. Allocates only past what [`Self::reserve`] made room for.
    pub(crate) fn push(&mut self) -> usize {
        self.keys.push(K::default());
        self.ids.push(0);
        self.extras.push(0);
        self.states.push(EMPTY);
        self.freed.push(0);
        self.generations.push(0);
        self.leases.push(0);
        self.len() - 1
    }

    /// Puts a new object in an empty slot and hands it out.
    pub(crate) fn fill(&mut self, slot: usize, key: K, id: u32, extra: u32) {
        self.keys[slot] = key;
        self.ids[slot] = id;
        self.extras[slot] = extra;
        self.generations[slot] = self.generations[slot].wrapping_add(1);
        self.hand_out(slot);
    }

    /// Hands out the slot's object.
    pub(crate) fn hand_out(&mut self, slot: usize) {
        self.states[slot] = LIVE;
        self.leases[slot] = self.leases[slot].wrapping_add(1);
        self.live += 1;
    }

    /// Takes the object back from the holder of `lease`, to be handed out again from the frame after `frame`.
    /// Whether the lease was the slot's live one.
    pub(crate) fn take_back(&mut self, slot: usize, lease: u32, frame: u32) -> bool {
        if slot >= self.len() || self.states[slot] != LIVE || self.leases[slot] != lease {
            return false;
        }
        self.states[slot] = FREE;
        self.freed[slot] = frame;
        self.live -= 1;
        true
    }

    /// Empties the slot, returning the ids it held (to destroy, unless their device is gone).
    pub(crate) fn empty(&mut self, slot: usize) -> (u32, u32) {
        if self.states[slot] == LIVE {
            self.live -= 1;
        }
        let ids = (self.ids[slot], self.extras[slot]);
        self.ids[slot] = 0;
        self.extras[slot] = 0;
        self.states[slot] = EMPTY;
        if ids.0 != 0 {
            self.generations[slot] = self.generations[slot].wrapping_add(1);
        }
        ids
    }

    /// Whether the slot is free and was freed more than `keep` frames before `frame`.
    pub(crate) fn stale(&self, slot: usize, frame: u32, keep: u32) -> bool {
        self.states[slot] == FREE && frame.wrapping_sub(self.freed[slot]) > keep
    }
}
